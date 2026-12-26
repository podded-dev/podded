"""The checks of `pg` that need no server: its refusals and its messages. Starting real clusters is
exercised against the built image (see pod/README.md)."""
import os
import shutil
import subprocess
import tempfile
import unittest

PG = os.path.join(os.path.dirname(os.path.abspath(__file__)), "tools", "postgres", "pg")


class PgTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.dir)
        self.bin = os.path.join(self.dir, "bin")
        os.makedirs(self.bin)
        shutil.copy(PG, self.bin)
        # PostgreSQL's commands, replaced by stubs that record that they ran and succeed (a cluster is never running).
        for name in ("initdb", "pg_ctl", "createdb"):
            path = os.path.join(self.bin, name)
            with open(path, "w") as f:
                f.write(f'#!/bin/sh\necho {name} >> "$HOME/calls"\n[ "$1" = status ] && exit 3\nexit 0\n')
            os.chmod(path, 0o755)
        self.home = os.path.join(self.dir, "home")
        os.makedirs(self.home)

    def pg(self, *args, **env):
        base = {"PATH": os.environ["PATH"], "HOME": self.home}
        return subprocess.run([os.path.join(self.bin, "pg"), *args], capture_output=True, text=True,
                              env={**base, **env})

    def test_a_cluster_is_not_created_without_a_password(self):
        result = self.pg("start")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("POSTGRES_PASSWORD", result.stderr)
        self.assertIn("POSTGRES_HOST_AUTH_METHOD=trust", result.stderr)
        self.assertFalse(os.path.exists(os.path.join(self.home, "calls")))
        self.assertFalse(os.path.exists(os.path.join(self.home, ".postgres", "main")))

    def test_an_empty_password_is_no_password(self):
        self.assertNotEqual(self.pg("start", POSTGRES_PASSWORD="").returncode, 0)

    def test_trust_allows_creation_without_a_password(self):
        result = self.pg("start", POSTGRES_HOST_AUTH_METHOD="trust")
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_an_existing_cluster_says_the_environment_is_ignored(self):
        data = os.path.join(self.home, ".postgres", "main")
        os.makedirs(data)
        open(os.path.join(data, "PG_VERSION"), "w").close()
        result = self.pg("start", POSTGRES_PASSWORD="x")
        self.assertIn("ignored", result.stderr)
        with open(os.path.join(self.home, "calls")) as f:
            self.assertNotIn("initdb", f.read())

    def test_an_existing_cluster_says_nothing_when_the_environment_is_empty(self):
        data = os.path.join(self.home, ".postgres", "main")
        os.makedirs(data)
        open(os.path.join(data, "PG_VERSION"), "w").close()
        self.assertNotIn("ignored", self.pg("start").stderr)

    def test_a_directory_that_is_not_a_cluster_is_left_alone(self):
        data = os.path.join(self.home, ".postgres", "main")
        os.makedirs(data)
        keep = os.path.join(data, "keep")
        open(keep, "w").close()
        self.assertNotEqual(self.pg("start", POSTGRES_PASSWORD="x").returncode, 0)
        self.assertTrue(os.path.exists(keep))

    def test_a_name_that_is_not_a_plain_word_is_refused(self):
        for name in ("a b", "../x", "a/b"):
            self.assertNotEqual(self.pg("start", name, POSTGRES_PASSWORD="x").returncode, 0, name)

    def test_a_port_that_is_not_a_number_is_refused(self):
        result = self.pg("start", "--port", "abc", POSTGRES_PASSWORD="x")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("port", result.stderr)

    def test_stopping_a_cluster_that_does_not_exist_is_an_error(self):
        self.assertNotEqual(self.pg("stop", "nope").returncode, 0)

    def test_status_with_no_cluster_says_so(self):
        result = self.pg("status")
        self.assertEqual(result.returncode, 0)
        self.assertIn("no cluster", result.stdout)


if __name__ == "__main__":
    unittest.main()
