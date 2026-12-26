"""The preview mode of the base image (docs/specs/previews.md §6.2, §7): podded.yaml's validation, the
`checkout` step and `preview-run`, run here as plain processes with their paths moved into a temporary
folder. pod/tests/smoke.py runs the same scripts in the real images.

Run: python3 -m unittest discover -s pod   (from the repository root)
"""
import importlib.machinery
import importlib.util
import json
import os
import re
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.dont_write_bytecode = True  # a __pycache__ in base/ would be part of its image
CHECKOUT = HERE / "base" / "preview-checkout"
RUN = HERE / "base" / "preview-run"


def load(path, name):
    loader = importlib.machinery.SourceFileLoader(name, str(path))
    module = importlib.util.module_from_spec(importlib.util.spec_from_loader(name, loader))
    loader.exec_module(module)
    return module


checkout = load(CHECKOUT, "preview_checkout")
logs_server = load(HERE / "preview-logs" / "server.py", "preview_logs_server")

VALID = b"""\
# How to run this repository as a preview.
preview:
  setup:
    - npm ci
    - npm run db:migrate
  start: npm start
  port: 3000
  healthcheck: /health
  postgres: true
"""


class PoddedYamlTest(unittest.TestCase):
    def assertInvalid(self, text, why=None):
        config, message = checkout.validate(text if isinstance(text, bytes) else text.encode())
        self.assertIsNone(config, f"accepted: {config}")
        if why:
            self.assertIn(why, message)
        return message

    def test_a_full_file_is_read(self):
        config, message = checkout.validate(VALID)
        self.assertIsNone(message)
        self.assertEqual(config, {"setup": ["npm ci", "npm run db:migrate"], "start": "npm start", "port": 3000,
                                  "healthcheck": "/health", "postgres": True})

    def test_only_start_and_port_are_required(self):
        config, _ = checkout.validate(b"preview:\n  start: python3 -m http.server $PORT\n  port: 8000\n")
        self.assertEqual(config, {"setup": [], "start": "python3 -m http.server $PORT", "port": 8000,
                                  "healthcheck": "/", "postgres": False})

    def test_an_empty_setup_is_no_setup(self):
        for setup in ("setup:", "setup: []", "setup: ~"):
            with self.subTest(setup=setup):
                config, _ = checkout.validate(f"preview:\n  {setup}\n  start: x\n  port: 3000\n".encode())
                self.assertEqual(config["setup"], [])

    def test_flow_style_and_quotes_are_plain_yaml(self):
        config, _ = checkout.validate(b'{preview: {setup: ["make", \'make seed\'], start: "./run", port: 1024}}')
        self.assertEqual(config["setup"], ["make", "make seed"])
        self.assertEqual(config["port"], 1024)

    def test_an_unknown_field_is_refused_so_a_typo_is_not_ignored(self):
        self.assertInvalid("preview:\n  start: x\n  port: 3000\n  healtcheck: /\n", "healtcheck")
        self.assertInvalid("preview:\n  start: x\n  port: 3000\nimage: node\n", "image")

    def test_start_and_port_are_required(self):
        self.assertInvalid("preview:\n  port: 3000\n", "start")
        self.assertInvalid("preview:\n  start: x\n", "port")
        self.assertInvalid("other: 1\n", "other")
        self.assertInvalid("", "preview")
        self.assertInvalid("- preview\n")

    def test_a_port_out_of_range_or_reserved_is_refused(self):
        for port in ("80", "1023", "65536", "2222", "5432", "8081", "3000.0", "'3000'", "true", "0x0BB8", "-1",
                     "03000", "3_000"):
            with self.subTest(port=port):
                self.assertInvalid(f"preview:\n  start: x\n  port: {port}\n", "port")
        for port in ("1024", "65535", "8080"):
            with self.subTest(port=port):
                self.assertIsNotNone(checkout.validate(f"preview:\n  start: x\n  port: {port}\n".encode())[0])

    def test_commands_are_strings_of_one_line(self):
        base = "preview:\n  port: 3000\n"
        self.assertInvalid(base + "  start: ''\n", "start")
        self.assertInvalid(base + "  start: 3000\n", "start")
        self.assertInvalid(base + '  start: "a\\nb"\n', "start")
        self.assertInvalid(base + '  start: "a\\0b"\n', "start")
        self.assertInvalid(base + "  start: " + "x" * 1001 + "\n", "start")
        self.assertInvalid(base + "  start: x\n  setup: npm ci\n", "setup")
        self.assertInvalid(base + "  start: x\n  setup: [npm ci, [nested]]\n", "setup")
        self.assertInvalid(base + "  start: x\n  setup: |\n    a\n    b\n", "setup")
        self.assertInvalid(base + "  start: x\n  setup: [" + ", ".join(["a"] * 21) + "]\n", "setup")
        self.assertIsNotNone(checkout.validate((base + "  start: x\n  setup: [" + ", ".join(["a"] * 20) + "]\n").encode())[0])

    def test_healthcheck_is_a_plain_path(self):
        base = "preview:\n  start: x\n  port: 3000\n"
        for path in ("health", "/a?b=1", "http://x/", "/a b", "/" + "a" * 200, "''"):
            with self.subTest(path=path):
                self.assertInvalid(base + f"  healthcheck: {path}\n", "healthcheck")
        self.assertEqual(checkout.validate((base + "  healthcheck: /api/v1/health_check.json~-\n").encode())[0]
                         ["healthcheck"], "/api/v1/health_check.json~-")

    def test_postgres_is_a_boolean(self):
        self.assertInvalid("preview:\n  start: x\n  port: 3000\n  postgres: 'yes please'\n", "postgres")
        self.assertInvalid("preview:\n  start: x\n  port: 3000\n  postgres: 1\n", "postgres")

    def test_anchors_aliases_tags_and_merge_keys_are_refused(self):
        self.assertInvalid("x: &a npm ci\npreview:\n  start: *a\n  port: 3000\n")
        self.assertInvalid("preview:\n  start: !!str x\n  port: 3000\n")
        self.assertInvalid("preview:\n  start: !custom x\n  port: 3000\n")
        self.assertInvalid("base: &b {port: 3000}\npreview:\n  <<: *b\n  start: x\n")
        self.assertInvalid("preview:\n  <<: {port: 3000}\n  start: x\n")
        self.assertInvalid("preview: !!python/object:os.system {start: x, port: 3000}\n")

    def test_a_key_given_twice_is_refused(self):
        self.assertInvalid("preview:\n  start: x\n  port: 3000\n  port: 4000\n", "twice")

    def test_one_document_only(self):
        self.assertInvalid("preview:\n  start: x\n  port: 3000\n---\npreview: {}\n")

    def test_a_file_over_64_kib_is_refused_before_parsing(self):
        text = b"preview:\n  start: x\n  port: 3000\n" + b"#" * (64 * 1024)
        self.assertInvalid(text, "64 KiB")
        self.assertIsNotNone(checkout.validate(text[:64 * 1024])[0])

    def test_text_that_is_not_utf8_or_not_yaml_is_refused(self):
        self.assertInvalid(b"preview:\n  start: \xff\n  port: 3000\n", "UTF-8")
        self.assertInvalid("preview: [unclosed\n")


def git(*args, cwd=None, env=None):
    return subprocess.run(["git", *args], cwd=cwd, env=env, capture_output=True, text=True, check=True,
                          timeout=60).stdout.strip()


# Stands in for git-relay-ssh when the relay refuses: the relay's own error packet (pod/git-relay/relay.py).
REFUSING_RELAY = """#!/bin/sh
printf '002cERR not a repository of this pod'"'"'s role\\n'
"""


class PreviewTestCase(unittest.TestCase):
    """A temporary machine: the preview's volumes and termination message, as env-moved paths."""

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp)
        for name in ("workspace", "run", "log", "home"):
            (self.tmp / name).mkdir()
        self.termination = self.tmp / "termination-log"
        self.log = self.tmp / "log" / "preview.log"
        self.env = {
            "PATH": os.environ["PATH"], "HOME": str(self.tmp / "home"),
            "GIT_CONFIG_GLOBAL": "/dev/null", "GIT_CONFIG_NOSYSTEM": "1",
            "PODDED_WORKSPACE": str(self.tmp / "workspace"), "PODDED_RUN_DIR": str(self.tmp / "run"),
            "PODDED_LOG": str(self.log), "PODDED_TERMINATION_MESSAGE": str(self.termination),
        }

    def message(self):
        return json.loads(self.termination.read_text())


class CheckoutTest(PreviewTestCase):
    def setUp(self):
        super().setUp()
        self.upstream = self.tmp / "upstream.git"
        git("init", "-q", "--bare", str(self.upstream))
        self.commit({"README": "main\n"}, "refs/heads/main")

    def commit(self, files, ref):
        """A commit with these files pushed to `ref` upstream; its sha."""
        work = self.tmp / "seed"
        git("init", "-q", str(work))
        for name, content in files.items():
            (work / name).write_bytes(content if isinstance(content, bytes) else content.encode())
            git("add", name, cwd=work)
        git("-c", "user.name=seed", "-c", "user.email=seed@example.com", "commit", "-q", "-m", "seed", cwd=work)
        git("push", "-q", "-f", str(self.upstream), f"HEAD:{ref}", cwd=work)
        sha = git("rev-parse", "HEAD", cwd=work)
        shutil.rmtree(work)
        return sha

    def checkout(self, pr=42, sha=None, repo=None):
        env = {**self.env, "PODDED_PREVIEW_REPO": repo or str(self.upstream), "PODDED_PREVIEW_PR": str(pr),
               "PODDED_PREVIEW_SHA": sha or "0" * 40}
        return subprocess.run([sys.executable, str(CHECKOUT)], env=env, capture_output=True, text=True, timeout=60)

    def test_the_pull_requests_commit_is_checked_out_and_its_config_handed_on(self):
        sha = self.commit({"podded.yaml": VALID, "app.js": "listen()\n"}, "refs/pull/42/head")
        result = self.checkout(sha=sha)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.message(), {"port": 3000, "postgres": True, "steps": 2})
        self.assertEqual((self.tmp / "workspace" / "app.js").read_text(), "listen()\n")
        self.assertEqual(git("rev-parse", "HEAD", cwd=self.tmp / "workspace"), sha)
        self.assertEqual(git("rev-list", "--count", "HEAD", cwd=self.tmp / "workspace"), "1")
        # For preview-run, in the run folder: the whole config, commands included.
        self.assertEqual(json.loads((self.tmp / "run" / "preview.json").read_text())["setup"],
                         ["npm ci", "npm run db:migrate"])

    def test_a_workspace_owned_by_another_user_is_still_checked_out(self):
        # In the cluster /workspace is an emptyDir owned by root while the checkout runs as dev, and
        # git refuses a repository owned by someone else ("dubious ownership"). The image's own git
        # config must trust it; git's test switch makes every folder look owned by someone else.
        sha = self.commit({"podded.yaml": VALID}, "refs/pull/42/head")
        # The image's config, with its /workspace pointed at this test's workspace.
        image_config = (HERE / "base" / "gitconfig").read_text()
        self.assertIn("directory = /workspace\n", image_config)
        system = self.tmp / "gitconfig"
        system.write_text(image_config.replace("= /workspace\n", f"= {self.tmp / 'workspace'}\n"))
        del self.env["GIT_CONFIG_NOSYSTEM"]
        self.env["GIT_CONFIG_SYSTEM"] = str(system)
        self.env["GIT_TEST_ASSUME_DIFFERENT_OWNER"] = "1"
        result = self.checkout(sha=sha)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(git("rev-parse", "HEAD", cwd=self.tmp / "workspace"), sha)

    def test_a_restarted_checkout_starts_from_an_empty_workspace(self):
        sha = self.commit({"podded.yaml": VALID}, "refs/pull/42/head")
        (self.tmp / "workspace" / "left-over").write_text("x")
        (self.tmp / "workspace" / ".hidden").mkdir()
        self.assertEqual(self.checkout(sha=sha).returncode, 0)
        self.assertEqual(self.checkout(sha=sha).returncode, 0)
        self.assertEqual(sorted(p.name for p in (self.tmp / "workspace").iterdir()), [".git", "podded.yaml"])

    def test_no_podded_yaml_is_no_config(self):
        sha = self.commit({"README": "x\n"}, "refs/pull/42/head")
        result = self.checkout(sha=sha)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.message(), {"reason": "no_config"})
        self.assertFalse((self.tmp / "run" / "preview.json").exists())

    def test_an_invalid_podded_yaml_is_invalid_config_and_why_goes_to_the_log_only(self):
        sha = self.commit({"podded.yaml": "preview:\n  start: x\n  port: 3000\n  secret_field: 1\n"},
                          "refs/pull/42/head")
        result = self.checkout(sha=sha)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.message(), {"reason": "invalid_config"})
        self.assertIn("unknown field 'secret_field' in preview", self.log.read_text())
        self.assertIn("unknown field 'secret_field' in preview", result.stdout)

    def test_an_oversized_podded_yaml_is_invalid_config(self):
        sha = self.commit({"podded.yaml": b"preview: {start: x, port: 3000}\n" + b"#" * 70000},
                          "refs/pull/42/head")
        self.checkout(sha=sha)
        self.assertEqual(self.message(), {"reason": "invalid_config"})

    def test_a_podded_yaml_that_is_a_link_or_a_folder_is_invalid_config(self):
        work = self.tmp / "seed"
        git("init", "-q", str(work))
        (work / "podded.yaml").symlink_to("/etc/passwd")
        git("add", "podded.yaml", cwd=work)
        git("-c", "user.name=s", "-c", "user.email=s@e", "commit", "-q", "-m", "s", cwd=work)
        git("push", "-q", str(self.upstream), "HEAD:refs/pull/7/head", cwd=work)
        self.checkout(pr=7, sha=git("rev-parse", "HEAD", cwd=work))
        self.assertEqual(self.message(), {"reason": "invalid_config"})
        work2 = self.tmp / "seed2"
        git("init", "-q", str(work2))
        (work2 / "podded.yaml").mkdir()
        (work2 / "podded.yaml" / "x").write_text("x")
        git("add", ".", cwd=work2)
        git("-c", "user.name=s", "-c", "user.email=s@e", "commit", "-q", "-m", "s", cwd=work2)
        git("push", "-q", str(self.upstream), "HEAD:refs/pull/8/head", cwd=work2)
        self.checkout(pr=8, sha=git("rev-parse", "HEAD", cwd=work2))
        self.assertEqual(self.message(), {"reason": "invalid_config"})

    def test_a_missing_pull_request_is_clone_failed(self):
        self.checkout(pr=99)
        self.assertEqual(self.message(), {"reason": "clone_failed"})

    def test_a_head_that_moved_on_is_clone_failed(self):
        old = self.commit({"podded.yaml": VALID}, "refs/pull/42/head")
        self.commit({"podded.yaml": VALID, "more": "x"}, "refs/pull/42/head")
        self.checkout(sha=old)
        self.assertEqual(self.message(), {"reason": "clone_failed"})
        self.assertIn("moved on", self.log.read_text())

    def test_a_repository_the_relay_refuses_for_the_role_is_not_in_role(self):
        relay = self.tmp / "refusing-relay"
        relay.write_text(REFUSING_RELAY)
        relay.chmod(0o755)
        self.env["GIT_SSH_COMMAND"] = str(relay)
        self.env["GIT_SSH_VARIANT"] = "simple"
        self.checkout(repo="ssh://git-relay/github.com/acme/api.git")
        self.assertEqual(self.message(), {"reason": "not_in_role"})

    def test_what_the_repository_holds_never_reaches_the_termination_message(self):
        sha = self.commit({"podded.yaml": "preview:\n  start: echo LEAK\n  port: 3000\n  LEAK: 1\n"},
                          "refs/pull/42/head")
        self.checkout(sha=sha)
        self.assertNotIn("LEAK", self.termination.read_text())


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


# A tiny application: answers 200 on / and /health, 404 elsewhere, and says when it is asked to stop.
APP = """
import http.server, os, signal, sys
signal.signal(signal.SIGTERM, lambda *_: (open("stopped", "w").close(), sys.exit(0)))
class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200 if self.path in ("/", "/health") else 404)
        self.end_headers()
    def log_message(self, *args):
        pass
print("app listening", flush=True)
# Loopback only: macOS's firewall holds the first connection to a new server on all addresses.
http.server.HTTPServer(("127.0.0.1", int(os.environ["PORT"])), Handler).serve_forever()
"""


class RunTest(PreviewTestCase):
    def setUp(self):
        super().setUp()
        (self.tmp / "workspace" / "app.py").write_text(APP)
        # Only these commands: no `pg` unless a test adds one.
        self.bin = self.tmp / "bin"
        self.bin.mkdir()
        for command in ("bash", "sh", "env", "sleep", "touch", "cat"):
            (self.bin / command).symlink_to(shutil.which(command))
        (self.bin / "python3").symlink_to(sys.executable)
        self.env.update({"PATH": str(self.bin), "PODDED_PREVIEW_TIMEOUT": "4",
                         "PODDED_PREVIEW_URL": "https://pr-42-api.acme-previews.com"})
        self.port = free_port()
        self.process = None

    def config(self, **fields):
        config = {"setup": [], "start": "python3 app.py", "port": self.port, "healthcheck": "/", "postgres": False}
        config.update(fields)
        (self.tmp / "run" / "preview.json").write_text(json.dumps(config))

    def start(self):
        self.process = subprocess.Popen([sys.executable, str(RUN)], env=self.env, stdout=subprocess.PIPE,
                                        stderr=subprocess.STDOUT, text=True)
        self.addCleanup(self.stop)

    def stop(self):
        if self.process.poll() is None:
            self.process.kill()
            self.process.wait()

    def run_until_exit(self):
        self.start()
        out, _ = self.process.communicate(timeout=30)
        return self.process.returncode, out

    def wait_ready(self):
        ready = self.tmp / "run" / "ready"
        deadline = time.monotonic() + 15
        while not ready.exists():
            if self.process.poll() is not None or time.monotonic() > deadline:
                self.fail(f"never ready: {self.process.poll()}\n{self.log.read_text() if self.log.exists() else ''}")
            time.sleep(0.1)

    def test_setup_runs_in_order_in_the_workspace_then_the_app_starts_and_is_ready(self):
        self.config(setup=["echo $PORT $PODDED_PREVIEW $PODDED_PREVIEW_URL > env.txt", "touch second"],
                    healthcheck="/health")
        self.start()
        self.wait_ready()
        workspace = self.tmp / "workspace"
        self.assertEqual((workspace / "env.txt").read_text().split(),
                         [str(self.port), "1", "https://pr-42-api.acme-previews.com"])
        self.assertTrue((workspace / "second").exists())
        log = self.log.read_text()
        self.assertIn("app listening", log)
        self.assertLess(log.index("> env.txt"), log.index("touch second"))
        self.assertFalse(self.termination.exists())

    def test_a_stopped_preview_stops_its_app(self):
        self.config()
        self.start()
        self.wait_ready()
        self.process.send_signal(signal.SIGTERM)
        self.process.wait(timeout=15)
        self.assertTrue((self.tmp / "workspace" / "stopped").exists())

    def test_the_output_goes_to_stdout_and_the_log(self):
        self.config(setup=["echo from-setup"], start="echo from-start; exec python3 app.py")
        self.start()
        self.wait_ready()
        self.process.terminate()
        out, _ = self.process.communicate(timeout=15)
        for text in ("from-setup", "from-start", "app listening"):
            self.assertIn(text, out)
            self.assertIn(text, self.log.read_text())

    def test_a_failing_setup_command_is_setup_failed_with_its_step_and_stops_there(self):
        self.config(setup=["true", "echo LEAK-setup; exit 3", "touch never"])
        code, out = self.run_until_exit()
        self.assertNotEqual(code, 0)
        self.assertEqual(self.message(), {"reason": "setup_failed", "step": 2})
        self.assertFalse((self.tmp / "workspace" / "never").exists())
        self.assertIn("LEAK-setup", self.log.read_text())

    def test_an_app_that_exits_is_start_failed(self):
        self.config(start="echo LEAK-start; exit 1")
        self.run_until_exit()
        self.assertEqual(self.message(), {"reason": "start_failed"})

    def test_an_app_that_never_listens_is_start_failed(self):
        self.config(start="sleep 600")
        self.run_until_exit()
        self.assertEqual(self.message(), {"reason": "start_failed"})

    def test_an_app_whose_healthcheck_never_answers_2xx_or_3xx_is_healthcheck_failed(self):
        self.config(healthcheck="/missing")
        self.run_until_exit()
        self.assertEqual(self.message(), {"reason": "healthcheck_failed"})

    def test_an_app_that_stops_after_it_was_ready_is_start_failed(self):
        self.config(start="python3 app.py & sleep 3; kill $!; wait")
        self.start()
        self.wait_ready()
        self.process.wait(timeout=15)
        self.assertEqual(self.message(), {"reason": "start_failed"})
        self.assertFalse((self.tmp / "run" / "ready").exists())

    def test_the_commands_get_the_language_versions_shims_first_as_in_a_pod(self):
        # #356: one PATH for both; mise does not trust /workspace, so a preview runs the catalog's versions.
        self.config(setup=["echo PATH=$PATH; exit 1"])
        _, out = self.run_until_exit()
        home = self.env["HOME"]
        path = re.search(r"^PATH=(.*)$", out, re.M).group(1).split(":")
        self.assertEqual(path, ["/usr/local/lib/podded/shims", "/opt/tools/bin", f"{home}/.local/bin", str(self.bin),
                                f"{home}/.local/share/mise/shims"])

    def test_postgres_without_the_tool_is_tool_missing(self):
        self.config(postgres=True, setup=["touch never"])
        self.run_until_exit()
        self.assertEqual(self.message(), {"reason": "tool_missing"})
        self.assertFalse((self.tmp / "workspace" / "never").exists())

    def test_postgres_is_started_and_its_address_given_to_the_commands(self):
        pg = self.bin / "pg"
        pg.write_text(f"#!/bin/sh\necho $POSTGRES_PASSWORD $POSTGRES_DB > {self.tmp}/pg-env\n"
                      f"echo \"$@\" > {self.tmp}/pg-args\n")
        pg.chmod(0o755)
        self.config(postgres=True, setup=["echo $DATABASE_URL > url"])
        self.start()
        self.wait_ready()
        self.assertEqual((self.tmp / "pg-args").read_text().strip(), "start preview --port 5432")
        self.assertEqual((self.tmp / "pg-env").read_text().split(), ["postgres", "preview"])
        self.assertEqual((self.tmp / "workspace" / "url").read_text().strip(),
                         "postgresql://postgres:postgres@127.0.0.1:5432/preview")

    def test_postgres_that_does_not_start_is_unknown(self):
        pg = self.bin / "pg"
        pg.write_text("#!/bin/sh\necho 'pg: could not start' >&2\nexit 1\n")
        pg.chmod(0o755)
        self.config(postgres=True)
        self.run_until_exit()
        self.assertEqual(self.message(), {"reason": "unknown"})

    def test_nothing_the_app_prints_reaches_the_termination_message(self):
        for config in ({"setup": ["echo LEAK; exit 1"]}, {"start": "echo LEAK >&2; exit 1"},
                       {"healthcheck": "/LEAK"}):
            with self.subTest(config=config):
                self.config(**config)
                self.run_until_exit()
                self.assertNotIn("LEAK", self.termination.read_text())
                self.assertIn("LEAK", self.log.read_text())


class LogsServerTest(unittest.TestCase):
    """pod-preview-logs: the preview's log, read only, over HTTP on 8081 (behind Cloudflare Access)."""

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp)
        self.log = self.tmp / "preview.log"
        self.server = logs_server.make_server(("127.0.0.1", 0), self.log)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.base = f"http://127.0.0.1:{self.server.server_address[1]}"
        # Straight to the server, whatever proxy this machine has.
        self.opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def get(self, path="/", method="GET"):
        try:
            with self.opener.open(urllib.request.Request(self.base + path, method=method), timeout=10) as answer:
                return answer.status, answer.headers, answer.read()
        except urllib.error.HTTPError as error:
            with error:
                return error.code, error.headers, error.read()

    def test_the_log_is_served_as_plain_text_that_a_browser_will_not_run(self):
        self.log.write_bytes("checkout: fetching\n<script>alert(1)</script>\né\n".encode())
        status, headers, body = self.get()
        self.assertEqual(status, 200)
        self.assertEqual(body, "checkout: fetching\n<script>alert(1)</script>\né\n".encode())
        self.assertEqual(headers["Content-Type"], "text/plain; charset=utf-8")
        self.assertEqual(headers["X-Content-Type-Options"], "nosniff")
        self.assertEqual(headers["Content-Security-Policy"], "default-src 'none'; sandbox")
        self.assertEqual(headers["Cache-Control"], "no-store")

    def test_the_log_grows_between_two_reads(self):
        self.log.write_text("one\n")
        self.assertEqual(self.get()[2], b"one\n")
        with self.log.open("a") as file:
            file.write("two\n")
        self.assertEqual(self.get()[2], b"one\ntwo\n")

    def test_before_the_preview_wrote_anything(self):
        status, _, body = self.get()
        self.assertEqual(status, 200)
        self.assertIn(b"nothing yet", body)

    def test_head_and_a_query_string_are_fine(self):
        self.log.write_text("x\n")
        self.assertEqual(self.get("/?refresh=1")[2], b"x\n")
        status, headers, body = self.get(method="HEAD")
        self.assertEqual((status, body, headers["Content-Length"]), (200, b"", "2"))

    def test_nothing_but_the_log_is_served(self):
        (self.tmp / "other").write_text("secret\n")
        for path in ("/other", "/preview.log", "/../other", "//other", "/%2e%2e/other"):
            with self.subTest(path=path):
                status, _, body = self.get(path)
                self.assertEqual(status, 404)
                self.assertNotIn(b"secret", body)

    def test_nothing_can_be_written(self):
        for method in ("POST", "PUT", "DELETE", "PATCH"):
            with self.subTest(method=method):
                status, _, _ = self.get(method=method)
                self.assertGreaterEqual(status, 400)
        self.assertEqual(sorted(p.name for p in self.tmp.iterdir()), [])


if __name__ == "__main__":
    unittest.main()
