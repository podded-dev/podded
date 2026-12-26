"""Tests for git_access.py: the git relay's objects, and the deploy keys kept on the server (ADR 8).

Run: python3 -m unittest discover -s agent   (from the repository root)
"""
import base64
import copy
import hashlib
import json
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

import git_access

ROOT = Path(__file__).resolve().parent.parent
EXAMPLE = json.loads((ROOT / "contract" / "workspace" / "valid" / "example.json").read_text())
FAKE_KUBECTL = Path(__file__).resolve().parent / "tests" / "fake-kubectl"
POD_KEY = b"k" * 32
IMAGE = "ghcr.io/jeremy-marcillaud/ai-setup-vm/pod-git-relay:trixie-0123456789ab@sha256:" + "ab" * 32
API = "https://github.com/acme/api.git"
SHARED = "https://github.com/acme/shared-lib"
# A deploy key's file name: "repo-" and the start of the URL's sha256. The relay reads the same names
# (pod/test_git_relay.py writes them down too).
API_KEY_NAME = "repo-353c27154559f72ea6d928d93bf3fe91"


def openssh_key(cipher=b"none"):
    """An OpenSSH private key file: only its header matters here (encrypted or not)."""
    def string(data):
        return len(data).to_bytes(4, "big") + data
    body = b"openssh-key-v1\0" + string(cipher) + string(b"none" if cipher == b"none" else b"bcrypt")
    text = base64.b64encode(body + b"\0" * 64).decode()
    return f"-----BEGIN OPENSSH PRIVATE KEY-----\n{text}\n-----END OPENSSH PRIVATE KEY-----\n"


HOST_KEY = "AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl"


class RenderRelayTest(unittest.TestCase):
    def render(self, image=IMAGE):
        return {o["kind"]: o for o in git_access.render_relay(EXAMPLE, POD_KEY, image)}

    def test_the_relay_knows_each_pods_token_hash_and_its_roles_repositories_only(self):
        secret = self.render()["Secret"]
        self.assertEqual(secret["metadata"]["name"], "git-relay-pods")
        self.assertEqual(secret["metadata"]["namespace"], "private-ai-git")
        pods = json.loads(secret["stringData"]["pods.json"])["pods"]
        token = git_access.pod_token(POD_KEY, "alice-backend")
        self.assertEqual(pods["alice-backend"], {
            "token_sha256": hashlib.sha256(token.encode()).hexdigest(),
            "repos": {API: "read", SHARED: "write"}})
        self.assertEqual(pods["bob-data"]["repos"], {})
        # Only hashes: the relay can check a token, not use one.
        self.assertNotIn(token, json.dumps(secret))

    def test_a_preview_reads_its_one_repository_as_pv_id(self):
        # Previews (#237, docs/specs/previews.md §6.4): even from a role that may push.
        secret = {o["kind"]: o for o in git_access.render_relay(
            EXAMPLE, POD_KEY, None, previews=[("pv.3k9q2m7x0a", "https://github.com/acme/api.git")])}["Secret"]
        entry = json.loads(secret["stringData"]["pods.json"])["pods"]["pv.3k9q2m7x0a"]
        token = git_access.pod_token(POD_KEY, "pv.3k9q2m7x0a")
        self.assertEqual(entry, {"token_sha256": hashlib.sha256(token.encode()).hexdigest(),
                                 "repos": {"https://github.com/acme/api.git": "read"}})

    def test_the_relay_runs_restricted_with_the_keys_mounted_read_only(self):
        deployment = self.render()["Deployment"]
        self.assertEqual(deployment["metadata"]["namespace"], "private-ai-git")
        spec = deployment["spec"]["template"]["spec"]
        self.assertEqual(deployment["spec"]["template"]["metadata"]["labels"]["app"], "git-relay")
        self.assertIs(spec["automountServiceAccountToken"], False)
        self.assertIs(spec["securityContext"]["runAsNonRoot"], True)
        [container] = spec["containers"]
        self.assertEqual(container["image"], IMAGE)
        context = container["securityContext"]
        self.assertEqual((context["allowPrivilegeEscalation"], context["readOnlyRootFilesystem"],
                          context["capabilities"]), (False, True, {"drop": ["ALL"]}))
        mounts = {m["mountPath"]: m for m in container["volumeMounts"]}
        self.assertTrue(mounts["/etc/git-relay/keys"]["readOnly"])
        self.assertTrue(mounts["/etc/git-relay/pods"]["readOnly"])
        volumes = {v["name"]: v for v in spec["volumes"]}
        self.assertEqual(volumes["keys"]["secret"]["secretName"], "git-keys")
        self.assertIs(volumes["keys"]["secret"]["optional"], True)  # no key yet: the relay still runs

    def test_an_unpublished_relay_image_still_gives_the_relay_its_pods(self):
        self.assertEqual(sorted(self.render(image=None)), ["Secret"])


class KubeTestCase(unittest.TestCase):
    def setUp(self):
        self.kube = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.kube)
        os.environ["FAKE_KUBE"] = str(self.kube)
        self.addCleanup(os.environ.pop, "FAKE_KUBE")
        self.git = git_access.GitAccess(str(FAKE_KUBECTL))

    def calls(self):
        log = self.kube / "calls.log"
        lines = log.read_text().splitlines() if log.exists() else []
        log.unlink(missing_ok=True)
        return lines

    def secret(self, name):
        objects = json.loads((self.kube / "objects.json").read_text())
        return next(o for o in objects if o["kind"] == "Secret" and o["metadata"]["name"] == name)

    def argv(self):
        return (self.kube / "argv.log").read_text()


class ApplyRelayTest(KubeTestCase):
    def test_applies_the_relay_once_and_again_only_when_it_changes(self):
        self.git.apply_relay(EXAMPLE, POD_KEY, IMAGE)
        self.assertEqual(self.calls(), ["apply Secret/git-relay-pods", "apply Deployment/git-relay"])
        self.git.apply_relay(EXAMPLE, POD_KEY, IMAGE)
        self.assertEqual(self.calls(), [])
        settings = copy.deepcopy(EXAMPLE)
        settings["pods"] = settings["pods"][1:]  # a deleted pod: the relay forgets its token at once
        self.git.apply_relay(settings, POD_KEY, IMAGE)
        self.assertEqual(self.calls(), ["apply Secret/git-relay-pods"])
        pods = json.loads(self.secret("git-relay-pods")["stringData"]["pods.json"])["pods"]
        self.assertEqual(sorted(pods), ["bob-data"])

    def test_an_unreachable_cluster_raises(self):
        (self.kube / "down").touch()
        with self.assertRaises(git_access.GitAccessError):
            self.git.apply_relay(EXAMPLE, POD_KEY, IMAGE)


class DeployKeysTest(KubeTestCase):
    def test_a_key_is_kept_in_the_relays_namespace_and_never_passed_as_an_argument(self):
        key = openssh_key()
        self.git.add_key(API, key, [f"github.com ssh-ed25519 {HOST_KEY}"])
        secret = self.secret("git-keys")
        self.assertEqual(secret["metadata"]["namespace"], "private-ai-git")
        self.assertEqual(base64.b64decode(secret["data"][API_KEY_NAME]).decode(), key)
        self.assertEqual(base64.b64decode(secret["data"]["known_hosts"]).decode(),
                         f"github.com ssh-ed25519 {HOST_KEY}\n")
        self.assertNotIn("PRIVATE KEY", self.argv())
        self.assertNotIn(base64.b64encode(key.encode()).decode()[:40], self.argv())

    def test_says_which_repositories_have_a_key(self):
        self.assertEqual(self.git.key_status([API, SHARED]), {API: False, SHARED: False})
        self.git.add_key(API, openssh_key(), [f"github.com ssh-ed25519 {HOST_KEY}"])
        self.assertEqual(self.git.list_keys(), [API])
        self.assertEqual(self.git.key_status([API, SHARED]), {API: True, SHARED: False})
        # The agent never reads a key to report it.
        self.assertIn("go-template", self.argv().splitlines()[-1])

    def verify_calls(self):
        log = self.kube / "verify.log"
        return log.read_text().splitlines() if log.exists() else []

    def test_verify_asks_the_relay_and_returns_only_its_word(self):
        for word in ("ok", "unauthorized", "unreachable", "none"):
            with self.subTest(word=word):
                (self.kube / "verify.json").write_text(json.dumps({API: word}))
                self.assertEqual(self.git.verify(API), word)
        exec_call = [a for a in map(json.loads, self.argv().splitlines()) if "exec" in a][-1]
        self.assertEqual(exec_call, ["-n", "private-ai-git", "exec", "deploy/git-relay", "-c", "relay", "--",
                                     "python3", "/usr/local/bin/git-relay", "verify", API])

    def test_verify_takes_anything_but_a_known_word_for_unreachable_and_never_logs_it(self):
        (self.kube / "verify.json").write_text(json.dumps({API: "refs/heads/main 0a1b2c\n"}))
        with self.assertLogs("private-ai-agent") as logs:
            self.assertEqual(self.git.verify(API), "unreachable")
        self.assertNotIn("refs/heads", "\n".join(logs.output))
        (self.kube / "down").touch()
        self.assertEqual(self.git.verify(API), "unreachable")

    def test_the_keys_version_changes_with_a_key(self):
        self.assertEqual(self.git.key_state([API]), (None, {API: False}))
        self.git.add_key(API, openssh_key(), [f"github.com ssh-ed25519 {HOST_KEY}"])
        first, present = self.git.key_state([API])
        self.assertEqual(present, {API: True})
        self.git.add_key(SHARED, openssh_key(), [f"github.com ssh-ed25519 {HOST_KEY}"])
        self.assertNotEqual(self.git.key_state([API])[0], first)

    def test_keeping_the_relay_up_to_date_never_reads_a_key(self):
        self.git.add_key(API, openssh_key(), [f"github.com ssh-ed25519 {HOST_KEY}"])
        self.git.apply_relay(EXAMPLE, POD_KEY, IMAGE)
        listing = [args for args in map(json.loads, self.argv().splitlines()) if "-l" in args][-1]
        result = subprocess.run([str(FAKE_KUBECTL), *listing], capture_output=True, check=True)
        names = [o["metadata"]["name"] for o in json.loads(result.stdout)["items"]]
        self.assertEqual(sorted(names), ["git-relay", "git-relay-pods"])

    def test_a_second_key_keeps_the_first_and_replacing_one_keeps_one_host_line(self):
        self.git.add_key(API, openssh_key(), [f"github.com ssh-ed25519 {HOST_KEY}"])
        self.git.add_key(SHARED, openssh_key(), [f"github.com ssh-ed25519 {HOST_KEY}"])
        self.git.add_key(API, openssh_key(), [f"github.com ssh-ed25519 {HOST_KEY}"])
        self.assertEqual(sorted(self.git.list_keys()), [API, SHARED])
        known_hosts = base64.b64decode(self.secret("git-keys")["data"]["known_hosts"]).decode()
        self.assertEqual(known_hosts.splitlines(), [f"github.com ssh-ed25519 {HOST_KEY}"])

    def test_a_generated_key_is_a_real_pair_kept_with_its_public_half(self):
        public, made = self.git.generate_key(API, [f"github.com ssh-ed25519 {HOST_KEY}"])
        self.assertTrue(made)
        private = base64.b64decode(self.secret("git-keys")["data"][API_KEY_NAME]).decode()
        with tempfile.NamedTemporaryFile("w") as handle:
            os.chmod(handle.name, 0o600)
            handle.write(private)
            handle.flush()
            shown = subprocess.run(["ssh-keygen", "-y", "-f", handle.name], capture_output=True,
                                   text=True, check=True).stdout
        self.assertEqual(shown.split()[:2], public.split()[:2])
        self.assertEqual(self.git.public_keys(), {API: public})
        self.assertEqual(self.git.key_status([API]), {API: True})
        self.assertNotIn("PRIVATE KEY", self.argv())

    def test_generating_twice_keeps_the_first_key_and_returns_the_same_public_half(self):
        first, _ = self.git.generate_key(API, [f"github.com ssh-ed25519 {HOST_KEY}"])
        private = self.secret("git-keys")["data"][API_KEY_NAME]
        self.calls()
        again, made = self.git.generate_key(API, [f"github.com ssh-ed25519 {HOST_KEY}"])
        self.assertEqual((again, made), (first, False))
        self.assertEqual(self.secret("git-keys")["data"][API_KEY_NAME], private)
        self.assertEqual(self.calls(), [])

    def test_a_key_is_replaced_only_on_request(self):
        first, _ = self.git.generate_key(API, [f"github.com ssh-ed25519 {HOST_KEY}"])
        second, made = self.git.generate_key(API, [f"github.com ssh-ed25519 {HOST_KEY}"], replace=True)
        self.assertTrue(made)
        self.assertNotEqual(first, second)
        self.assertEqual(self.git.public_keys(), {API: second})

    def test_a_key_added_by_hand_is_not_replaced_by_generating_and_has_no_public_half(self):
        self.git.add_key(API, openssh_key(), [f"github.com ssh-ed25519 {HOST_KEY}"])
        before = self.secret("git-keys")["data"][API_KEY_NAME]
        self.assertEqual(self.git.generate_key(API, [f"github.com ssh-ed25519 {HOST_KEY}"]), (None, False))
        self.assertEqual(self.secret("git-keys")["data"][API_KEY_NAME], before)
        self.assertEqual(self.git.public_keys(), {})

    def test_removing_a_key_leaves_nothing_of_it(self):
        self.git.add_key(API, openssh_key(), [f"github.com ssh-ed25519 {HOST_KEY}"])
        self.git.add_key(SHARED, openssh_key(), [f"github.com ssh-ed25519 {HOST_KEY}"])
        self.assertTrue(self.git.remove_key(API))
        self.assertNotIn(API_KEY_NAME, self.secret("git-keys")["data"])
        self.assertEqual(self.git.list_keys(), [SHARED])
        self.assertFalse(self.git.remove_key(API))
        self.git.generate_key(API, [f"github.com ssh-ed25519 {HOST_KEY}"])
        self.git.remove_key(API)
        self.assertEqual(self.git.public_keys(), {})

    def test_refuses_what_is_not_an_unencrypted_private_key(self):
        for text, why in [("ssh-ed25519 AAAA alice", "not an OpenSSH private key"),
                          (openssh_key(cipher=b"aes256-ctr"), "protected by a passphrase"),
                          ("-----BEGIN RSA PRIVATE KEY-----\nProc-Type: 4,ENCRYPTED\n", "protected by a passphrase")]:
            with self.subTest(why=why), self.assertRaisesRegex(git_access.DeployKeyError, why):
                self.git.add_key(API, text, [f"github.com ssh-ed25519 {HOST_KEY}"])
        self.assertFalse((self.kube / "objects.json").exists())

    def test_refuses_an_address_that_cannot_use_a_deploy_key(self):
        for url in ("https://git.example.com:8443/acme/api.git", "http://github.com/acme/api.git",
                    "https://github.com/acme/../api.git"):
            with self.subTest(url=url), self.assertRaises(git_access.DeployKeyError):
                self.git.add_key(url, openssh_key(), [f"github.com ssh-ed25519 {HOST_KEY}"])

    def test_refuses_host_keys_for_another_host(self):
        with self.assertRaisesRegex(git_access.DeployKeyError, "host keys"):
            self.git.add_key(API, openssh_key(), [f"gitlab.com ssh-ed25519 {HOST_KEY}"])

    def test_a_host_keys_fingerprint_is_the_one_ssh_shows(self):
        # GitHub's published fingerprint of this key (docs.github.com, "GitHub's SSH key fingerprints").
        self.assertEqual(git_access.fingerprint(f"github.com ssh-ed25519 {HOST_KEY}"),
                         "SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU")


if __name__ == "__main__":
    unittest.main()
