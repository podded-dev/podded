import hashlib
import os
import re
import subprocess
import tarfile
import tempfile
import unittest

import build_release

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))


def names(archive):
    with tarfile.open(archive) as tar:
        return tar.getnames()


class RealRepoBuild(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.archive = build_release.build("0.1.0", cls.tmp.name, REPO)
        cls.names = names(cls.archive)

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def test_single_top_level_folder_with_expected_content(self):
        self.assertEqual({n.split("/")[0] for n in self.names}, {"private-ai-0.1.0"})
        for expected in (
            "installer/install.sh",
            "installer/chart/Chart.yaml",
            "agent/private_ai_agent.py",
            "agent/pods.py",
            "agent/git_access.py",
            "agent/previews.py",
            "agent/machine_key.py",
            "agent/sealed_secrets.py",
            "agent/machine_secrets.py",
            "agent/secret_broker.py",
            "agent/blocked_hosts.py",
            "agent/audit_log.py",
            "agent/pod_logs.py",
            "dashboard/lib/tool-catalog.data.json",
            "LICENSE",
            "VERSION",
        ):
            self.assertIn(f"private-ai-0.1.0/{expected}", self.names)

    def test_excludes_tests_caches_local_folders_and_env_files(self):
        for n in self.names:
            self.assertNotRegex(n, r"/installer/tests/|/test_[^/]*\.py$|__pycache__|test-small|/\.env")

    def test_no_architecture_specific_files(self):
        # Native binaries: ELF, Mach-O (32/64-bit, either byte order, fat), PE
        magics = (b"\x7fELF", b"\xfe\xed\xfa\xce", b"\xfe\xed\xfa\xcf", b"\xce\xfa\xed\xfe",
                  b"\xcf\xfa\xed\xfe", b"\xca\xfe\xba\xbe", b"MZ")
        with tarfile.open(self.archive) as tar:
            for m in tar.getmembers():
                if m.isfile():
                    head = tar.extractfile(m).read(4)
                    self.assertFalse(head.startswith(magics), m.name)
                self.assertNotRegex(m.name, r"\.(so|dylib|dll|exe|a|o|whl)$")

    def test_extracted_installer_finds_the_agent(self):
        with tempfile.TemporaryDirectory() as d:
            with tarfile.open(self.archive) as tar:
                tar.extractall(d)
            top = os.path.join(d, "private-ai-0.1.0")
            self.assertTrue(os.path.isfile(os.path.join(top, "installer", "..", "agent", "private_ai_agent.py")))
            self.assertTrue(os.access(os.path.join(top, "installer", "install.sh"), os.X_OK))
            with open(os.path.join(top, "VERSION")) as f:
                self.assertEqual(f.read(), "0.1.0\n")

    def test_installer_copies_every_agent_module_the_package_ships(self):
        # install.sh copies the agent's modules from a list. A module missing from it is in the
        # package but not on the machine, and the updated agent cannot start (0.7.0, sealed_secrets).
        shipped = {os.path.basename(n) for n in self.names
                   if re.fullmatch(r"private-ai-0\.1\.0/agent/[^/]+\.py", n)}
        shipped.discard("private_ai_agent.py")
        with open(os.path.join(REPO, "installer", "install.sh")) as f:
            listed = re.search(r"^  for module in ([^;]+); do$", f.read(), re.M)
        self.assertIsNotNone(listed, "install.sh's list of agent modules was not found")
        self.assertEqual(shipped, set(listed.group(1).split()))

    def test_checksum_file_is_sha256sum_format_and_matches(self):
        with open(self.archive + ".sha256") as f:
            line = f.read()
        m = re.fullmatch(r"([0-9a-f]{64})  (private-ai-0\.1\.0\.tar\.gz)\n", line)
        self.assertIsNotNone(m)
        with open(self.archive, "rb") as f:
            self.assertEqual(m.group(1), hashlib.sha256(f.read()).hexdigest())

    def test_build_is_deterministic(self):
        with tempfile.TemporaryDirectory() as d:
            again = build_release.build("0.1.0", d, REPO)
            with open(again, "rb") as a, open(self.archive, "rb") as b:
                self.assertEqual(a.read(), b.read())

    def test_entries_are_sorted_with_root_ownership(self):
        self.assertEqual(self.names, sorted(self.names))
        with tarfile.open(self.archive) as tar:
            for m in tar.getmembers():
                self.assertEqual((m.uid, m.gid, m.mtime), (0, 0, 0))


class SyntheticRepoBuild(unittest.TestCase):
    def make_repo(self, license_text="All rights reserved.\n", extra=None):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = tmp.name
        files = {"installer/install.sh": "echo hi\n", "agent/private_ai_agent.py": "print(1)\n"}
        if license_text is not None:
            files["LICENSE"] = license_text
        files.update(extra or {})
        for rel, text in files.items():
            os.makedirs(os.path.dirname(os.path.join(root, rel)) or root, exist_ok=True)
            with open(os.path.join(root, rel), "w") as f:
                f.write(text)
        subprocess.run(["git", "init", "-q"], cwd=root, check=True)
        subprocess.run(["git", "add", "-A"], cwd=root, check=True)
        return root

    def build(self, root):
        out = tempfile.TemporaryDirectory()
        self.addCleanup(out.cleanup)
        return out.name, lambda: build_release.build("1.0.0", out.name, root)

    def test_builds_a_minimal_repo(self):
        out, run = self.build(self.make_repo())
        self.assertTrue(os.path.isfile(run()))

    def test_fails_without_license(self):
        out, run = self.build(self.make_repo(license_text=None))
        with self.assertRaisesRegex(build_release.BuildError, "LICENSE"):
            run()
        self.assertEqual(os.listdir(out), [])

    def test_scan_catches_planted_fake_secrets(self):
        planted = {
            "key": "OPENAI=sk-abcdefgh12345678\n",
            "agent": "agk_abcdefgh12345678\n",
            "enroll": "enr_abcdefgh12345678\n",
            "pem": "-----BEGIN PRIVATE KEY-----\n",
            "age": "AGE-SECRET-KEY-1" + "QQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQ\n",
        }
        for label, text in planted.items():
            with self.subTest(label):
                out, run = self.build(self.make_repo(extra={"installer/conf.txt": text}))
                with self.assertRaisesRegex(build_release.BuildError, "secret"):
                    run()
                self.assertEqual(os.listdir(out), [])

    def test_error_does_not_echo_the_secret(self):
        out, run = self.build(self.make_repo(extra={"installer/conf.txt": "sk-abcdefgh12345678\n"}))
        with self.assertRaises(build_release.BuildError) as ctx:
            run()
        self.assertNotIn("abcdefgh12345678", str(ctx.exception))

    def test_untracked_files_are_not_packaged(self):
        root = self.make_repo()
        os.makedirs(os.path.join(root, "installer", "test-small"))
        with open(os.path.join(root, "installer", "test-small", "x.yaml"), "w") as f:
            f.write("a: 1\n")
        with open(os.path.join(root, "installer", ".env"), "w") as f:
            f.write("sk-abcdefgh12345678\n")
        out, run = self.build(root)
        self.assertNotIn("private-ai-1.0.0/installer/.env", names(run()))


if __name__ == "__main__":
    unittest.main()
