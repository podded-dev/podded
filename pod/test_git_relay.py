"""The git relay end to end: real `git clone` and `git push` from a pod's point of view.

git runs the pod's helper (base/git-relay-ssh) as its SSH command; the helper talks to the relay
(git-relay/relay.py) over TCP; the relay checks the pod and runs `ssh` with the repository's deploy key.
Here `ssh` is a fake that serves bare repositories from a folder, so no network is needed.

Run: python3 -m unittest discover -s pod   (from the repository root)
"""
import hashlib
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE / "git-relay"))
sys.dont_write_bytecode = True  # a __pycache__ in git-relay/ would be part of its image

import relay  # noqa: E402

HELPER = HERE / "base" / "git-relay-ssh"
TOKEN = "a" * 64
READ_URL = "https://github.com/acme/api.git"
WRITE_URL = "https://gitlab.com/acme/group/web.git"
NO_KEY_URL = "https://github.com/acme/no-key.git"
OTHER_URL = "https://github.com/acme/other.git"

# The fake ssh: logs its arguments and the key it was given, then serves the repository from
# $FAKE_GIT_ROOT/<host>/<path> with git's own upload-pack or receive-pack.
FAKE_SSH = r'''#!/usr/bin/env python3
import json, os, re, stat, subprocess, sys
args = sys.argv[1:]
key = args[args.index("-i") + 1]
mode = stat.S_IMODE(os.stat(key).st_mode)
target, command = args[args.index("--") + 1:]
with open(os.environ["FAKE_SSH_LOG"], "a") as log:
    log.write(json.dumps({"args": args, "key": open(key).read(), "key_mode": mode}) + "\n")
user, host = target.split("@")
mode = os.environ.get("FAKE_SSH_MODE")
if mode == "denied":
    print(f"{user}@{host}: Permission denied (publickey).", file=sys.stderr)
    sys.exit(255)
if mode == "down":
    print(f"ssh: connect to host {host} port 22: Connection timed out", file=sys.stderr)
    sys.exit(255)
service, path = re.fullmatch(r"(git-upload-pack|git-receive-pack) '([^']+)'", command).groups()
repo = os.path.join(os.environ["FAKE_GIT_ROOT"], host, path)
if not os.path.isdir(repo):
    print("ERROR: Repository not found.", file=sys.stderr)
    sys.exit(1)
os.execvp("git", ["git", service[4:], repo])
'''


def git(*args, cwd=None, env=None, check=True):
    return subprocess.run(["git", *args], cwd=cwd, env=env, capture_output=True, text=True, check=check,
                          timeout=60)


# The file name of each repository's deploy key ("repo-" and the start of the URL's sha256), written
# down rather than computed: the agent stores the keys under these names (agent/git_access.py).
KEY_FILES = {
    READ_URL: "repo-353c27154559f72ea6d928d93bf3fe91",
    WRITE_URL: "repo-10add390c8d765cf5d42cdee43888e85",
    OTHER_URL: "repo-d4ba07badda2b885b7baf952024dda5b",
}


class GitRelayTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp)
        upstream = self.tmp / "upstream"
        for url in (READ_URL, WRITE_URL, OTHER_URL, NO_KEY_URL):
            self.make_upstream(upstream / url.removeprefix("https://"))

        self.pods_file = self.tmp / "pods" / "pods.json"
        self.pods_file.parent.mkdir()
        self.write_pods({"alice-backend": {
            "token_sha256": hashlib.sha256(TOKEN.encode()).hexdigest(),
            "repos": {READ_URL: "read", WRITE_URL: "write", NO_KEY_URL: "read"},
        }})
        keys = self.tmp / "keys"
        keys.mkdir()
        for url in (READ_URL, WRITE_URL, OTHER_URL):
            (keys / KEY_FILES[url]).write_text(f"PRIVATE KEY OF {url}\n")
        (keys / "known_hosts").write_text("github.com ssh-ed25519 AAAA\n")

        fake_ssh = self.tmp / "fake-ssh"
        fake_ssh.write_text(FAKE_SSH)
        fake_ssh.chmod(0o755)
        self.ssh_log = self.tmp / "ssh.log"
        os.environ["FAKE_SSH_LOG"] = str(self.ssh_log)
        os.environ["FAKE_GIT_ROOT"] = str(upstream)

        self.relay = relay.Relay(
            pods_file=self.pods_file, keys_dir=keys, ssh=str(fake_ssh), tmp_dir=self.tmp / "relay-tmp")
        self.server = relay.make_server(("127.0.0.1", 0), self.relay)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

        # What a pod's git sees: its helper as the SSH command, and the role's repositories sent to
        # the relay (the agent writes these lines, see agent/git_access.py).
        gitconfig = self.tmp / "gitconfig"
        lines = ["[core]", f"\tsshCommand = {HELPER}", "[ssh]", "\tvariant = simple"]
        for url in (READ_URL, WRITE_URL, NO_KEY_URL, OTHER_URL):
            lines += [f'[url "ssh://git-relay/{url.removeprefix("https://")}"]', f"\tinsteadOf = {url}"]
        gitconfig.write_text("\n".join(lines) + "\n")
        self.env = {
            "PATH": os.environ["PATH"], "HOME": str(self.tmp),
            "GIT_CONFIG_GLOBAL": str(gitconfig), "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_AUTHOR_NAME": "Alice", "GIT_AUTHOR_EMAIL": "alice@example.com",
            "GIT_COMMITTER_NAME": "Alice", "GIT_COMMITTER_EMAIL": "alice@example.com",
            "PODDED_POD_ID": "alice-backend", "GIT_RELAY_TOKEN": TOKEN,
            "GIT_RELAY_ADDRESS": f"127.0.0.1:{self.server.server_address[1]}",
        }

    def make_upstream(self, path):
        work = self.tmp / "seed"
        git("init", "-q", "-b", "main", str(work))
        (work / "README").write_text(f"{path.name}\n")
        git("add", "README", cwd=work)
        git("-c", "user.name=seed", "-c", "user.email=seed@example.com", "commit", "-q", "-m", "seed",
            cwd=work)
        git("clone", "-q", "--bare", str(work), str(path))
        shutil.rmtree(work)

    def write_pods(self, pods):
        self.pods_file.write_text(json.dumps({"pods": pods}))

    def clone(self, url, name="work", check=False):
        return git("clone", "-q", url, str(self.tmp / name), env=self.env, check=check)

    def ssh_calls(self):
        if not self.ssh_log.exists():
            return []
        return [json.loads(line) for line in self.ssh_log.read_text().splitlines()]

    def commit_and_push(self, name):
        work = self.tmp / name
        (work / "change").write_text("change\n")
        git("add", "change", cwd=work, env=self.env)
        git("commit", "-q", "-m", "change", cwd=work, env=self.env)
        return git("push", "-q", "origin", "main", cwd=work, env=self.env, check=False)

    # ------------------------------------------------------------------ allowed
    def test_a_pod_clones_a_repository_of_its_role(self):
        self.clone(READ_URL, check=True)
        self.assertEqual((self.tmp / "work" / "README").read_text(), "api.git\n")
        # The remote stays the https:// address the role gives.
        self.assertEqual(git("remote", "get-url", "origin", cwd=self.tmp / "work").stdout.strip(), READ_URL)

    def test_the_relay_connects_with_the_repositorys_deploy_key_and_checks_the_host_key(self):
        self.clone(READ_URL, check=True)
        [call] = self.ssh_calls()
        self.assertEqual(call["key"], f"PRIVATE KEY OF {READ_URL}\n")
        self.assertEqual(call["key_mode"], 0o600)
        args = call["args"]
        self.assertEqual(args[-3:], ["--", "git@github.com", "git-upload-pack 'acme/api.git'"])
        for option in ("BatchMode=yes", "IdentitiesOnly=yes", "StrictHostKeyChecking=yes"):
            self.assertIn(option, args)
        self.assertIn(f"UserKnownHostsFile={self.tmp / 'keys' / 'known_hosts'}", args)
        self.assertEqual(args[:2], ["-F", "/dev/null"])  # no ssh_config of anyone's
        # The key was a temporary copy, gone once the clone ended.
        self.assertEqual(list((self.tmp / "relay-tmp").iterdir()), [])

    def test_a_pod_pulls_again(self):
        self.clone(READ_URL, check=True)
        result = git("pull", "-q", cwd=self.tmp / "work", env=self.env, check=False)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_a_pod_pushes_to_a_repository_its_role_may_write(self):
        self.clone(WRITE_URL, check=True)
        result = self.commit_and_push("work")
        self.assertEqual(result.returncode, 0, result.stderr)
        upstream = self.tmp / "upstream" / "gitlab.com" / "acme" / "group" / "web.git"
        self.assertEqual(git("log", "-1", "--format=%s", "main", cwd=upstream).stdout.strip(), "change")

    # ------------------------------------------------------------------ previews (#235)
    def add_pull_request(self, url, number):
        """refs/pull/<number>/head on the upstream, as GitHub keeps it: a commit on no branch."""
        upstream = self.tmp / "upstream" / url.removeprefix("https://")
        work = self.tmp / f"pr-{number}"
        git("clone", "-q", str(upstream), str(work))
        (work / "feature").write_text(f"pull request {number}\n")
        git("add", "feature", cwd=work)
        git("-c", "user.name=seed", "-c", "user.email=seed@example.com", "commit", "-q", "-m", "feature",
            cwd=work)
        sha = git("rev-parse", "HEAD", cwd=work).stdout.strip()
        git("push", "-q", str(upstream), f"HEAD:refs/pull/{number}/head", cwd=work)
        shutil.rmtree(work)
        return sha

    def fetch_pull_request(self, url, number):
        """What a preview's checkout does: one commit, the pull request's head, no branch."""
        work = self.tmp / "preview"
        git("init", "-q", str(work), env=self.env)
        return git("fetch", "-q", "--depth", "1", "--no-tags", url, f"refs/pull/{number}/head",
                   cwd=work, env=self.env, check=False), work

    def test_a_preview_fetches_its_pull_request_at_depth_one(self):
        sha = self.add_pull_request(READ_URL, 42)
        self.write_pods({"pv.k3q9m2x7a0": {"token_sha256": hashlib.sha256(TOKEN.encode()).hexdigest(),
                                           "repos": {READ_URL: "read"}}})
        self.env["PODDED_POD_ID"] = "pv.k3q9m2x7a0"
        result, work = self.fetch_pull_request(READ_URL, 42)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(git("rev-parse", "FETCH_HEAD", cwd=work).stdout.strip(), sha)
        self.assertEqual(git("rev-list", "--count", "FETCH_HEAD", cwd=work).stdout.strip(), "1")
        [call] = self.ssh_calls()
        self.assertEqual(call["args"][-1], "git-upload-pack 'acme/api.git'")

    def test_a_preview_identity_is_parsed_and_a_pod_id_cannot_take_its_shape(self):
        line = b"podded-git-relay 1 pv.k3q9m2x7a0 " + TOKEN.encode() + b" git-upload-pack '/github.com/acme/api.git'\n"
        self.assertEqual(relay.Relay.parse(line)[0], "pv.k3q9m2x7a0")
        for pod_id in (b"pv.short", b"pv.K3Q9M2X7A0", b"pv.k3q9m2x7a0x", b"alice.backend", b"pv-k3q9m2x7a0."):
            with self.subTest(pod_id=pod_id):
                self.assertIsNone(relay.Relay.parse(
                    b"podded-git-relay 1 " + pod_id + b" " + TOKEN.encode() + b" git-upload-pack '/github.com/acme/api.git'\n"))

    def test_a_preview_cannot_push(self):
        self.write_pods({"pv.k3q9m2x7a0": {"token_sha256": hashlib.sha256(TOKEN.encode()).hexdigest(),
                                           "repos": {READ_URL: "read"}}})
        self.env["PODDED_POD_ID"] = "pv.k3q9m2x7a0"
        self.clone(READ_URL, check=True)
        result = self.commit_and_push("work")
        self.assertIn("read-only for this pod", result.stderr)

    # ------------------------------------------------------------------ refused
    def test_a_push_to_a_read_only_repository_is_refused_before_reaching_the_host(self):
        self.clone(READ_URL, check=True)
        result = self.commit_and_push("work")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("read-only for this pod", result.stderr)
        self.assertEqual([c["args"][-1] for c in self.ssh_calls()], ["git-upload-pack 'acme/api.git'"])

    def test_a_repository_outside_the_role_is_refused(self):
        result = self.clone(OTHER_URL)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("not a repository of this pod's role", result.stderr)
        self.assertEqual(self.ssh_calls(), [])

    def test_a_wrong_token_is_refused(self):
        self.env["GIT_RELAY_TOKEN"] = "b" * 64
        result = self.clone(READ_URL)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("unknown pod or wrong token", result.stderr)
        self.assertEqual(self.ssh_calls(), [])

    def test_another_pods_name_with_this_token_is_refused(self):
        self.write_pods({"alice-backend": json.loads(self.pods_file.read_text())["pods"]["alice-backend"],
                         "bob-data": {"token_sha256": hashlib.sha256(b"c" * 64).hexdigest(),
                                      "repos": {OTHER_URL: "write"}}})
        self.env["PODDED_POD_ID"] = "bob-data"
        result = self.clone(OTHER_URL)
        self.assertIn("unknown pod or wrong token", result.stderr)

    def test_a_deleted_pod_is_refused_at_once(self):
        self.write_pods({})
        result = self.clone(READ_URL)
        self.assertIn("unknown pod or wrong token", result.stderr)

    def test_a_repository_without_a_deploy_key_says_so(self):
        result = self.clone(NO_KEY_URL)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("no deploy key for this repository on the server", result.stderr)
        self.assertEqual(self.ssh_calls(), [])

    def test_a_host_that_refuses_the_relay_is_reported_to_git(self):
        shutil.rmtree(self.tmp / "upstream" / "github.com" / "acme" / "api.git")
        result = self.clone(READ_URL)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("the repository's host refused the relay", result.stderr)

    def test_a_repository_address_with_a_port_is_refused(self):
        url = "https://git.example.com:8443/acme/api.git"
        self.write_pods({"alice-backend": {"token_sha256": hashlib.sha256(TOKEN.encode()).hexdigest(),
                                           "repos": {url: "read"}}})
        self.env["GIT_CONFIG_GLOBAL"] = str(self.tmp / "port-gitconfig")
        Path(self.env["GIT_CONFIG_GLOBAL"]).write_text(
            f"[core]\n\tsshCommand = {HELPER}\n[ssh]\n\tvariant = simple\n"
            f'[url "ssh://git-relay/git.example.com:8443/acme/api.git"]\n\tinsteadOf = {url}\n')
        result = self.clone(url)
        self.assertIn("a repository address with a port cannot use a deploy key", result.stderr)

    def test_a_connection_that_sends_nothing_is_not_logged(self):
        # Kubernetes' readiness probe opens a connection and closes it.
        with self.assertNoLogs("git-relay"):
            socket.create_connection(self.server.server_address[:2], timeout=5).close()
            time.sleep(0.3)

    def test_each_request_is_logged_with_the_pod_and_the_repository(self):
        with self.assertLogs("git-relay") as logs:
            self.clone(READ_URL, check=True)
            self.clone(OTHER_URL, name="other")
        self.assertIn(f"pod=alice-backend repo={READ_URL} git-upload-pack allowed", logs.output[0])
        self.assertIn(f"pod=alice-backend repo={OTHER_URL} git-upload-pack refused: "
                      "not a repository of this pod's role", logs.output[1])

    def test_a_request_that_is_not_git_is_refused(self):
        for line in (b"hello\n", b"podded-git-relay 1 alice-backend " + TOKEN.encode() +
                     b" sh -c 'id'\n", b"podded-git-relay 1 alice-backend " + TOKEN.encode() +
                     b" git-upload-pack '/github.com/acme/../acme/api.git'\n"):
            with self.subTest(line=line):
                self.assertTrue(relay.Relay.parse(line) is None)


    # ------------------------------------------------------------------ verify (#198)
    def verify(self, url):
        return self.relay.verify(url)

    def test_verify_says_ok_for_a_key_the_host_accepts(self):
        self.assertEqual(self.verify(READ_URL), "ok")
        [call] = self.ssh_calls()
        self.assertEqual(call["key"], f"PRIVATE KEY OF {READ_URL}\n")
        self.assertIn("StrictHostKeyChecking=yes", call["args"])
        self.assertEqual(list((self.tmp / "relay-tmp").iterdir()), [])

    def test_verify_says_none_without_a_key_and_does_not_connect(self):
        self.assertEqual(self.verify(NO_KEY_URL), "none")
        self.assertEqual(self.ssh_calls(), [])

    def test_verify_says_unauthorized_when_the_host_refuses_the_key(self):
        os.environ["FAKE_SSH_MODE"] = "denied"
        self.addCleanup(os.environ.pop, "FAKE_SSH_MODE")
        self.assertEqual(self.verify(READ_URL), "unauthorized")

    def test_verify_says_unauthorized_when_the_key_cannot_see_the_repository(self):
        shutil.rmtree(self.tmp / "upstream" / "github.com" / "acme" / "api.git")  # "Repository not found"
        self.assertEqual(self.verify(READ_URL), "unauthorized")

    def test_verify_says_unreachable_when_the_host_cannot_be_reached(self):
        os.environ["FAKE_SSH_MODE"] = "down"
        self.addCleanup(os.environ.pop, "FAKE_SSH_MODE")
        self.assertEqual(self.verify(READ_URL), "unreachable")

    def test_verify_never_logs_or_returns_what_ls_remote_printed(self):
        sha = git("rev-parse", "HEAD", cwd=self.tmp / "upstream" / "github.com" / "acme" / "api.git").stdout.strip()
        with self.assertLogs("git-relay") as logs:
            outcome = self.verify(READ_URL)
            os.environ["FAKE_SSH_MODE"] = "denied"
            self.addCleanup(os.environ.pop, "FAKE_SSH_MODE")
            self.verify(READ_URL)
        text = "\n".join(logs.output) + outcome
        for secret in ("refs/heads", "main", sha):
            self.assertNotIn(secret, text)
        self.assertIn(f"verify repo={READ_URL}: ok", text)


# The relay against GitHub itself, for what a fake cannot prove: GitHub answers a shallow fetch of a pull
# request's ref over protocol version 0. Opt in with the address of an open pull request your SSH agent can
# read (the relay's ssh is swapped for one that uses the agent instead of a deploy key):
#   GIT_RELAY_GITHUB_PR=jeremy-marcillaud/ai-setup-vm#241 python3 -m unittest pod.test_git_relay
GITHUB_PR = os.environ.get("GIT_RELAY_GITHUB_PR", "")

AGENT_SSH = r'''#!/bin/sh
# Drops the relay's -F, -i and -o options (the deploy key and its known_hosts) and uses the SSH agent.
while [ $# -gt 0 ] && [ "$1" != -- ]; do
  case $1 in -F|-i|-o) shift 2 ;; *) shift ;; esac
done
shift
exec ssh -o BatchMode=yes "$@"
'''


@unittest.skipUnless(GITHUB_PR, "set GIT_RELAY_GITHUB_PR=<owner>/<repo>#<number> to run against GitHub")
class GitHubPullRequestTest(unittest.TestCase):
    def test_a_shallow_fetch_of_a_pull_request_through_the_relay_works_against_github(self):
        repo, number = GITHUB_PR.split("#")
        url = f"https://github.com/{repo}.git"
        tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, tmp)
        (tmp / "pods.json").write_text(json.dumps({"pods": {"pv.k3q9m2x7a0": {
            "token_sha256": hashlib.sha256(TOKEN.encode()).hexdigest(), "repos": {url: "read"}}}}))
        keys = tmp / "keys"
        keys.mkdir()
        (keys / relay.key_name(url)).write_text("unused: the agent's key is used\n")
        ssh = tmp / "agent-ssh"
        ssh.write_text(AGENT_SSH)
        ssh.chmod(0o755)
        server = relay.make_server(("127.0.0.1", 0), relay.Relay(
            pods_file=tmp / "pods.json", keys_dir=keys, ssh=str(ssh), tmp_dir=tmp / "relay-tmp"))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        gitconfig = tmp / "gitconfig"
        gitconfig.write_text(f"[core]\n\tsshCommand = {HELPER}\n[ssh]\n\tvariant = simple\n"
                             f'[url "ssh://git-relay/{url.removeprefix("https://")}"]\n\tinsteadOf = {url}\n')
        env = {"PATH": os.environ["PATH"], "HOME": str(tmp), "GIT_CONFIG_GLOBAL": str(gitconfig),
               "GIT_CONFIG_NOSYSTEM": "1", "SSH_AUTH_SOCK": os.environ.get("SSH_AUTH_SOCK", ""),
               "PODDED_POD_ID": "pv.k3q9m2x7a0", "GIT_RELAY_TOKEN": TOKEN,
               "GIT_RELAY_ADDRESS": f"127.0.0.1:{server.server_address[1]}"}
        git("init", "-q", str(tmp / "work"), env=env)
        result = git("fetch", "--depth", "1", "--no-tags", url, f"refs/pull/{number}/head",
                     cwd=tmp / "work", env=env, check=False)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(git("rev-list", "--count", "FETCH_HEAD", cwd=tmp / "work").stdout.strip(), "1")
        sha = git("rev-parse", "FETCH_HEAD", cwd=tmp / "work").stdout.strip()
        git("-c", "advice.detachedHead=false", "checkout", "-q", sha, cwd=tmp / "work", env=env)


if __name__ == "__main__":
    unittest.main()
