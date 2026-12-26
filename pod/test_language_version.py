"""podded-language-version (pod/base/podded-language-version, #356): which node, python or go a command
runs, from what mise says the project asks for. Run here as a plain process with a fake `mise` and
`curl`; the real ones, through the egress proxy, run in pod/tests/smoke.py.

Run: python3 -m unittest discover -s pod   (from the repository root)
"""
import json
import os
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
SHIM = HERE / "base" / "podded-language-version"

# The fake mise. `ls --current --json <tool>` prints $FAKE/asked.json (with MISE_NODE_VERSION set,
# $FAKE/asked-<it>.json), and $FAKE/ls-warnings on stderr; `ls-remote` prints $FAKE/released.json, the
# versions at least 14 days old; `install <tool>@<version>` exits with
# $FAKE/install-status, after which the version counts as installed when that is 0; run under a
# command's name (a shim), it says so. Every call is written to $FAKE/calls.
FAKE_MISE = r"""#!/bin/bash
fake=$FAKE
name=${0##*/}
if [ "$name" != mise ]; then
  echo "mise-shim $name $*"
  exit 0
fi
echo "$*" >> "$fake/calls"
case $1 in
  ls-remote) cat "$fake/released.json"; if [ -f "$fake/listed.json" ]; then mv "$fake/listed.json" "$fake/asked.json"; rm "$fake/ls-warnings"; fi ;;
  ls)
    if [ -n "${MISE_NODE_VERSION:-}" ]; then
      echo "MISE_NODE_VERSION=$MISE_NODE_VERSION" >> "$fake/calls"
      cat "$fake/asked-$MISE_NODE_VERSION.json"
    else
      cat "$fake/asked.json"
    fi
    if [ -f "$fake/ls-warnings" ]; then cat "$fake/ls-warnings" >&2; fi ;;
  install)
    echo "mise: installing $2" >&2
    echo "mise: noise on stdout"
    status=$(cat "$fake/install-status")
    if [ "$status" = 0 ]; then
      sed -i.bak 's/"installed": false/"installed": true/' "$fake"/asked*.json
    else
      echo "mise ERROR Failed to install core:$2" >&2
      if [ -f "$fake/install-error" ]; then cat "$fake/install-error" >&2; fi
    fi
    exit "$status" ;;
esac
"""

# The fake curl: the proxy's answer to CONNECT for the host, from $FAKE/refused (one host per line).
FAKE_CURL = r"""#!/bin/bash
for last; do :; done
host=${last#https://}; host=${host%%/*}
echo "$host" >> "$FAKE/probed"
if grep -qx "$host" "$FAKE/refused" 2>/dev/null; then printf 403; exit 56; fi
printf 200
"""


AGE_CHECK = "ls-remote --json --minimum-release-age 14d node"


def asked(version, requested, installed, source="/home/dev/app/.nvmrc"):
    return [{"version": version, "requested_version": requested, "installed": installed, "active": installed,
             "install_path": f"/home/dev/.local/share/mise/installs/node/{version}",
             "source": {"type": "idiomatic-version-file", "path": source}}]


class LanguageVersionTest(unittest.TestCase):
    def setUp(self):
        self.root = Path(tempfile.mkdtemp(prefix="pod-language-version-")).resolve()
        self.addCleanup(shutil.rmtree, self.root)
        self.fake = self.root / "fake"
        self.shims = self.root / "shims"       # /usr/local/lib/podded/shims in the image
        self.catalog = self.root / "tools"     # /opt/tools/bin
        self.bin = self.root / "bin"           # mise and curl
        self.as_shim = self.root / "mise"      # /usr/local/lib/podded/mise: mise under each command's name
        # Only what the script needs of this machine: its own python3 or go must not pass for the catalog's.
        self.utils = self.root / "utils"
        for folder in (self.fake, self.shims, self.catalog, self.bin, self.as_shim, self.utils, self.root / "home"):
            folder.mkdir()
        for name in ("sed", "head", "tail", "grep", "find", "cat", "rm", "mv", "mkdir", "dirname", "sort", "tr", "tee"):
            (self.utils / name).symlink_to(shutil.which(name))
        for name, text in (("mise", FAKE_MISE), ("curl", FAKE_CURL)):
            self.executable(self.bin / name, text)
        for name in ("node", "npm", "python3", "go"):
            (self.shims / name).symlink_to(SHIM)
            (self.as_shim / name).symlink_to(self.bin / "mise")
        self.executable(self.catalog / "node", '#!/bin/sh\necho "catalog node $*"\n')
        self.ask([])
        self.released("20.20.2", "22.24.0", "1.2.3", "1.25.14")
        (self.fake / "install-status").write_text("0")

    def released(self, *versions, dated=True):
        """The versions mise says were released at least 14 days ago, with their dates or without."""
        date = {"created_at": "2026-03-24T00:00:00.0Z"} if dated else {}
        (self.fake / "released.json").write_text(json.dumps([{"version": v, **date} for v in versions], indent=2))

    def executable(self, path, text):
        path.write_text(text)
        path.chmod(path.stat().st_mode | stat.S_IXUSR)

    def ask(self, entries):
        (self.fake / "asked.json").write_text(json.dumps(entries, indent=2))

    def engines(self, wanted, requested, version, installed=False):
        """A project whose package.json has `engines.node`: `wanted`, for which mise is asked `requested`."""
        app = self.root / "home" / "app"
        (app / "src").mkdir(parents=True, exist_ok=True)
        (app / "package.json").write_text(json.dumps({"engines": {"node": wanted}}))
        entry = {**asked(version, requested, installed)[0], "source": {"type": "environment"}}
        # A version's own files, which run without mise: its settings must not reach the command.
        entry["install_path"] = str(self.root / "installed")
        (self.root / "installed" / "bin").mkdir(parents=True, exist_ok=True)
        self.executable(self.root / "installed" / "bin" / "node",
                        '#!/bin/sh\necho "installed node $* ${MISE_NODE_VERSION:-}"\n')
        (self.fake / f"asked-{requested}.json").write_text(json.dumps([entry], indent=2))
        return app

    def run_shim(self, name="node", *args, proxy=True, cwd=None):
        env = {"PATH": f"{self.shims}:{self.catalog}:{self.bin}:{self.utils}", "HOME": str(self.root / "home"),
               **self.settings()}
        if proxy:
            env["HTTPS_PROXY"] = "http://pod:token@egress-proxy:3128"
        return subprocess.run([str(self.shims / name), *args], env=env, cwd=cwd, text=True, capture_output=True,
                              stdin=subprocess.DEVNULL, timeout=30)

    def settings(self):
        return {"FAKE": str(self.fake), "PODDED_MISE": str(self.bin / "mise"),
                "PODDED_MISE_SHIMS": str(self.as_shim), "PODDED_PYTHON": sys.executable}

    def calls(self):
        path = self.fake / "calls"
        return path.read_text().splitlines() if path.exists() else []

    def test_a_project_that_asks_for_nothing_runs_the_catalogs_version_and_installs_nothing(self):
        out = self.run_shim("node", "--version")
        self.assertEqual((out.returncode, out.stdout, out.stderr), (0, "catalog node --version\n", ""))
        self.assertEqual(self.calls(), ["ls --current --json node"])

    def test_an_installed_version_runs_through_mise(self):
        self.ask(asked("20.20.2", "20", True))
        out = self.run_shim("node", "app.js")
        self.assertEqual((out.returncode, out.stdout, out.stderr), (0, "mise-shim node app.js\n", ""))
        self.assertEqual(self.calls(), ["ls --current --json node"])

    def test_a_command_of_the_language_asks_for_its_tool(self):
        self.ask(asked("20.20.2", "20", True))
        out = self.run_shim("npm", "test")
        self.assertEqual(out.stdout, "mise-shim npm test\n")
        self.assertEqual(self.calls(), ["ls --current --json node"])

    def test_a_missing_version_is_installed_first_and_only_the_command_writes_to_stdout(self):
        self.ask(asked("20.20.2", "20", False))
        out = self.run_shim("node", "--version")
        self.assertEqual((out.returncode, out.stdout), (0, "mise-shim node --version\n"))
        self.assertIn("mise: installing node", out.stderr)
        self.assertIn("mise: noise on stdout", out.stderr)
        self.assertEqual(self.calls(), ["ls --current --json node", AGE_CHECK, "install node@20.20.2"])

    def test_a_refused_download_runs_the_catalogs_version_and_names_the_hosts_to_allow(self):
        self.ask(asked("20.20.2", "20", False))
        (self.fake / "install-status").write_text("1")
        (self.fake / "refused").write_text("nodejs.org\nmise-versions.jdx.dev\n")
        out = self.run_shim("node", "--version")
        self.assertEqual((out.returncode, out.stdout), (0, "catalog node --version\n"))
        self.assertIn("podded: Node.js 20, which /home/dev/app/.nvmrc asks for, is not installed: this pod's role "
                      "does not allow nodejs.org.", out.stderr)
        self.assertIn("An owner or admin can change the role's allowed hosts in the dashboard", out.stderr)
        self.assertIn("https://docs.podded.dev/guides/language-versions", out.stderr)
        self.assertIn(f"podded: running the catalog's node instead ({self.catalog}/node).", out.stderr)

    def test_a_file_in_the_home_is_named_as_mise_names_it(self):
        home = self.root / "home"
        self.ask(asked("20.20.2", "20", False, source=f"{home}/app/.nvmrc"))
        (self.fake / "install-status").write_text("1")
        out = self.run_shim("node", "--version")
        self.assertIn("podded: Node.js 20, which ~/app/.nvmrc asks for, is not installed", out.stderr)

    def test_a_failure_the_proxy_did_not_cause_points_at_mises_message(self):
        self.ask(asked("20.20.2", "20", False))
        (self.fake / "install-status").write_text("1")
        out = self.run_shim("node", "--version")
        self.assertEqual(out.stdout, "catalog node --version\n")
        self.assertIn("mise ERROR Failed to install core:node", out.stderr)
        self.assertIn("podded: Node.js 20, which /home/dev/app/.nvmrc asks for, is not installed: mise could not "
                      "install it", out.stderr)
        self.assertNotIn("does not allow", out.stderr)

    def test_a_failed_install_is_not_tried_again_at_once_but_still_says_why(self):
        self.ask(asked("20.20.2", "20", False))
        (self.fake / "install-status").write_text("1")
        (self.fake / "refused").write_text("nodejs.org\n")
        self.run_shim("node", "--version")
        (self.fake / "probed").unlink()
        out = self.run_shim("node", "--version")
        self.assertEqual(out.stdout, "catalog node --version\n")
        self.assertIn("this pod's role does not allow nodejs.org.", out.stderr)
        self.assertIn("podded: running the catalog's node instead", out.stderr)
        self.assertEqual(self.calls().count("install node@20.20.2"), 1)
        self.assertFalse((self.fake / "probed").exists())

    def test_another_version_asked_for_is_tried_at_once(self):
        self.ask(asked("20.20.2", "20", False))
        (self.fake / "install-status").write_text("1")
        self.run_shim("node", "--version")
        self.ask(asked("22.24.0", "22", False))
        self.run_shim("node", "--version")
        self.assertIn("install node@22.24.0", self.calls())

    def test_a_version_installed_since_runs_and_the_failure_is_forgotten(self):
        self.ask(asked("20.20.2", "20", False))
        (self.fake / "install-status").write_text("1")
        self.run_shim("node", "--version")
        self.ask(asked("20.20.2", "20", True))  # `mise install` by hand, once the host is allowed
        out = self.run_shim("node", "--version")
        self.assertEqual((out.stdout, out.stderr), ("mise-shim node --version\n", ""))
        self.ask(asked("20.20.2", "20", False))
        self.run_shim("node", "--version")
        self.assertEqual(self.calls().count("install node@20.20.2"), 2)

    def test_a_version_mise_cannot_look_up_runs_the_catalogs_version_and_names_the_hosts(self):
        # Without the host that lists the versions, mise only warns and lists nothing.
        (self.fake / "ls-warnings").write_text(
            "mise WARN  Failed to resolve tool version list for node: [~/app/.nvmrc] node@20: error sending "
            "request: client error (Connect)\n")
        (self.fake / "refused").write_text("nodejs.org\nmise-versions.jdx.dev\n")
        out = self.run_shim("node", "--version")
        self.assertEqual((out.returncode, out.stdout), (0, "catalog node --version\n"))
        self.assertIn("mise WARN  Failed to resolve tool version list for node", out.stderr)
        self.assertIn("podded: Node.js 20, which ~/app/.nvmrc asks for, is not installed: this pod's role does not "
                      "allow nodejs.org.", out.stderr)
        self.assertEqual(self.calls(), ["ls --current --json node", AGE_CHECK, "ls --current --json node"])
        again = self.run_shim("node", "--version")
        self.assertIn("this pod's role does not allow nodejs.org.", again.stderr)
        self.assertNotIn("mise WARN", again.stderr)

    def test_a_version_mise_can_look_up_once_it_has_the_list_is_installed(self):
        # `mise ls` asks github.com for Go's versions, `mise ls-remote` mise-versions.jdx.dev, and
        # keeps the list for `mise ls`: github.com is not needed.
        (self.fake / "ls-warnings").write_text(
            "mise WARN  Failed to resolve tool version list for go: [~/app/.go-version] go@1.25: git ls-remote failed\n")
        (self.fake / "listed.json").write_text(json.dumps(asked("1.25.14", "1.25", False), indent=2))
        out = self.run_shim("go", "version")
        self.assertEqual((out.returncode, out.stdout), (0, "mise-shim go version\n"))
        self.assertNotIn("mise WARN", out.stderr)

    def test_other_warnings_of_mise_are_not_shown(self):
        (self.fake / "ls-warnings").write_text("mise WARN  something else\n")
        out = self.run_shim("node", "--version")
        self.assertEqual((out.stdout, out.stderr), ("catalog node --version\n", ""))

    def test_each_language_names_its_own_hosts(self):
        (self.fake / "install-status").write_text("1")
        (self.fake / "refused").write_text("mise-versions.jdx.dev\ngithub.com\nrelease-assets.githubusercontent.com\n"
                                           "dl.google.com\nnodejs.org\n")
        for name, tool, hosts in (("python3", "python", "mise-versions.jdx.dev, github.com, "
                                                        "release-assets.githubusercontent.com"),
                                  ("go", "go", "mise-versions.jdx.dev, dl.google.com")):
            self.ask(asked("1.2.3", "1.2", False))
            out = self.run_shim(name)
            self.assertIn(f"this pod's role does not allow {hosts}.", out.stderr)
            self.assertIn(f"install {tool}@1.2.3", self.calls())

    def test_without_a_proxy_no_host_is_probed(self):
        self.ask(asked("20.20.2", "20", False))
        (self.fake / "install-status").write_text("1")
        out = self.run_shim("node", "--version", proxy=False)
        self.assertIn("mise could not install it", out.stderr)
        self.assertFalse((self.fake / "probed").exists())

    def test_a_pod_without_the_tool_says_so_when_nothing_is_asked_for(self):
        out = self.run_shim("go", "version")
        self.assertEqual((out.returncode, out.stdout), (127, ""))
        self.assertIn("podded: go: this pod's role has no Go, and this folder asks for no version of it", out.stderr)

    def test_a_pod_without_the_tool_fails_when_the_version_asked_for_cannot_be_installed(self):
        self.ask(asked("1.25.14", "1.25", False, source="/home/dev/app/.go-version"))
        (self.fake / "install-status").write_text("1")
        (self.fake / "refused").write_text("dl.google.com\n")
        out = self.run_shim("go", "version")
        self.assertEqual((out.returncode, out.stdout), (127, ""))
        self.assertIn("podded: Go 1.25, which /home/dev/app/.go-version asks for, is not installed: this pod's role "
                      "does not allow dl.google.com.", out.stderr)
        self.assertIn("podded: go: this pod's role has no Go to run instead", out.stderr)

    def test_the_version_called_system_is_the_catalogs(self):
        self.ask([{"version": "system", "requested_version": "system", "installed": True, "active": True,
                   "source": {"type": "mise.toml", "path": "/home/dev/app/mise.toml"}}])
        out = self.run_shim("node", "--version")
        self.assertEqual((out.stdout, out.stderr), ("catalog node --version\n", ""))

    def test_mises_own_shims_are_never_the_catalogs_version(self):
        # After a first install mise has its own `node` shim, on PATH after Podded's.
        own = self.root / "home" / ".local" / "share" / "mise" / "shims"
        own.mkdir(parents=True)
        self.executable(own / "node", "#!/bin/sh\necho mise-own-shim\n")
        env_path = f"{self.shims}:{own}:{self.catalog}:{self.bin}:{self.utils}"
        out = subprocess.run([str(self.shims / "node")], text=True, capture_output=True, stdin=subprocess.DEVNULL,
                             env={"PATH": env_path, "HOME": str(self.root / "home"), **self.settings()})
        self.assertEqual(out.stdout, "catalog node \n")

    def test_when_mise_cannot_say_the_catalogs_version_runs_with_its_message(self):
        self.executable(self.bin / "mise", '#!/bin/sh\necho "mise ERROR invalid TOML" >&2\nexit 1\n')
        out = self.run_shim("node", "--version")
        self.assertEqual((out.returncode, out.stdout), (0, "catalog node --version\n"))
        self.assertIn("mise ERROR invalid TOML", out.stderr)
        self.assertIn("podded: mise could not read which Node.js this folder asks for", out.stderr)

    def test_a_version_younger_than_14_days_is_not_installed_even_when_named_exactly(self):
        # mise itself would install it: its rule covers only the versions it chooses, and a project's
        # mise.toml can switch it off.
        self.ask(asked("26.15.1", "26.15.1", False))
        out = self.run_shim("node", "--version")
        self.assertEqual((out.returncode, out.stdout), (0, "catalog node --version\n"))
        self.assertIn("podded: Node.js 26.15.1, which /home/dev/app/.nvmrc asks for, is not installed: 26.15.1 is not "
                      "among the versions released at least 14 days ago: it is too recent, or does not exist",
                      out.stderr)
        self.assertFalse([call for call in self.calls() if call.startswith("install")])

    def test_a_build_without_an_attestation_is_not_installed_and_the_reason_says_so(self):
        # Older Python builds: mise refuses them, whatever the hosts allowed.
        self.ask(asked("3.11.9", "3.11.9", False))
        self.released("3.11.9")
        (self.fake / "install-status").write_text("1")
        for error in ("No GitHub artifact attestations found for python@3.11.9",
                      "error sending request for url (https://api.github.com/repos/astral-sh/x/attestations/sha256:0)"):
            with self.subTest(error):
                shutil.rmtree(self.root / "home" / ".cache", ignore_errors=True)
                (self.fake / "install-error").write_text(error + "\n")
                out = self.run_shim("python3")
                self.assertIn("is not installed: the build of 3.11.9 has no attestation of its origin", out.stderr)

    def test_a_failure_of_one_version_does_not_forget_anothers(self):
        (self.fake / "install-status").write_text("1")
        for _ in range(2):
            for version, requested in (("20.20.2", "20"), ("22.24.0", "22")):
                self.ask(asked(version, requested, False))
                self.run_shim("node", "--version")
        self.assertEqual(len([call for call in self.calls() if call.startswith("install")]), 2)

    def test_without_a_home_in_the_environment_the_command_still_runs(self):
        out = subprocess.run([str(self.shims / "node")], text=True, capture_output=True, stdin=subprocess.DEVNULL,
                             env={"PATH": f"{self.shims}:{self.catalog}:{self.bin}:{self.utils}", **self.settings()})
        self.assertEqual((out.returncode, out.stdout), (0, "catalog node \n"))

    def test_a_version_whose_age_is_unknown_is_not_installed(self):
        # Without mise-versions.jdx.dev, mise lists Go's versions from elsewhere, without their dates.
        self.ask(asked("1.25.14", "1.25", False))
        self.released("1.25.14", dated=False)
        (self.fake / "refused").write_text("mise-versions.jdx.dev\n")
        out = self.run_shim("go", "version")
        self.assertIn("this pod's role does not allow mise-versions.jdx.dev.", out.stderr)
        self.assertFalse([call for call in self.calls() if call.startswith("install")])

    def test_the_first_of_several_versions_is_the_one_that_runs(self):
        self.ask(asked("20.20.2", "20", True) + asked("22.24.0", "22", False))
        self.assertEqual(self.run_shim("node", "app.js").stdout, "mise-shim node app.js\n")

    def test_engines_in_package_json_chooses_node_when_no_other_file_does(self):
        app = self.engines("^20.1.0", "20", "20.20.2")
        out = self.run_shim("node", "app.js", cwd=app / "src")
        self.assertEqual((out.returncode, out.stdout), (0, "installed node app.js \n"))
        self.assertIn("install node@20.20.2", self.calls())

    def test_a_dependencys_engines_do_not_choose_the_version_its_install_script_runs_on(self):
        app = self.engines("20.x", "20", "20.20.2", installed=True)
        dependency = app / "node_modules" / "old"
        dependency.mkdir(parents=True)
        (dependency / "package.json").write_text('{"engines": {"node": "14.x"}}')
        self.assertEqual(self.run_shim("node", "install.js", cwd=dependency).stdout, "installed node install.js \n")

    def test_another_file_comes_before_engines(self):
        app = self.engines("^22", "22", "22.24.0")
        self.ask(asked("20.20.2", "20", True))
        self.assertEqual(self.run_shim("node", "app.js", cwd=app).stdout, "mise-shim node app.js\n")

    def test_an_engines_range_is_read_as_railpack_reads_it(self):
        for wanted, requested in ((">=20 <21", "20"), (">= 20.4 < 23", "20"), ("20.x", "20"), ("~20.11.1", "20.11.1"),
                                  ("v20.11", "20.11"), ("20", "20"), ("^18 || ^20.9", "20"), ("lts/*", "lts")):
            with self.subTest(wanted):
                app = self.engines(wanted, requested, "20.20.2", installed=True)
                self.assertEqual(self.run_shim("node", "app.js", cwd=app).stdout, "installed node app.js \n")

    def test_a_minimum_the_catalogs_version_meets_runs_it_without_asking_mise_for_another(self):
        self.executable(self.catalog / "node", "#!/bin/sh\necho v26.13.1\n")
        for wanted in (">=18", ">=18.x", ">=26.13.0", "^18 || >=20.5", "*"):
            with self.subTest(wanted):
                app = self.engines(wanted, "18", "18.20.8")
                out = self.run_shim("node", "--version", cwd=app)
                self.assertEqual((out.stdout, out.stderr), ("v26.13.1\n", ""))
        self.assertEqual(set(self.calls()), {"ls --current --json node"})

    def test_a_minimum_the_catalogs_version_does_not_meet_is_installed(self):
        self.executable(self.catalog / "node", "#!/bin/sh\necho v18.20.8\n")
        self.released("20.20.2")
        app = self.engines(">=20.5", "20", "20.20.2")
        self.assertEqual(self.run_shim("node", "app.js", cwd=app).stdout, "installed node app.js \n")

    def test_an_engines_version_that_cannot_be_installed_names_package_json(self):
        app = self.engines("20.x", "20", "20.20.2")
        (self.fake / "install-status").write_text("1")
        (self.fake / "refused").write_text("nodejs.org\n")
        out = self.run_shim("node", "app.js", cwd=app)
        self.assertEqual(out.stdout, "catalog node app.js\n")
        self.assertIn("podded: Node.js 20, which ~/app/package.json asks for, is not installed: this pod's role "
                      "does not allow nodejs.org.", out.stderr)

    def test_an_engines_range_podded_cannot_read_runs_the_catalogs_version_and_says_so(self):
        app = self.engines("<21", "20", "20.20.2")
        out = self.run_shim("node", "app.js", cwd=app)
        self.assertEqual(out.stdout, "catalog node app.js\n")
        self.assertIn("podded: `engines` in ~/app/package.json asks for Node.js `<21`, which names no version to "
                      "install", out.stderr)

    def test_a_package_json_without_a_node_engine_or_not_json_asks_for_nothing(self):
        app = self.engines("20", "20", "20.20.2")
        for text in ('{"engines": {"npm": ">=9"}}', '{"engines": ["node"]}', '{"engines": ', '"engines"'):
            with self.subTest(text):
                (app / "package.json").write_text(text)
                out = self.run_shim("node", "app.js", cwd=app)
                self.assertEqual((out.stdout, out.stderr), ("catalog node app.js\n", ""))

    def test_a_folder_mise_does_not_trust_runs_the_catalogs_version_and_says_so_in_one_line(self):
        self.executable(self.bin / "mise", '#!/bin/sh\necho "mise ERROR Config files in /tmp/x/package.json are not '
                                           'trusted." >&2\nexit 1\n')
        out = self.run_shim("node", "app.js")
        self.assertEqual(out.stdout, "catalog node app.js\n")
        self.assertEqual(out.stderr.count("\n"), 1)
        self.assertIn("podded: only projects under /home choose their versions", out.stderr)

    def test_a_command_it_does_not_know_is_refused(self):
        (self.shims / "ruby").symlink_to(SHIM)
        out = self.run_shim("ruby")
        self.assertEqual(out.returncode, 127)
        self.assertIn("podded: ruby is not a command", out.stderr)


if __name__ == "__main__":
    unittest.main()
