"""The secret broker's authorities (#299, ADR 17 §3), made by the agent with a real OpenSSL 3: one per
bound host, which can vouch for that host and nothing else. Skipped without OpenSSL 3 (macOS ships
LibreSSL: set PRIVATE_AI_OPENSSL to Homebrew's openssl@3).

Run: python3 -m unittest discover -s agent   (from the repository root)
"""
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

import secret_broker


def find_openssl():
    for candidate in (os.environ.get("PRIVATE_AI_OPENSSL"), "openssl", "/opt/homebrew/opt/openssl@3/bin/openssl"):
        path = candidate and shutil.which(candidate)
        if path:
            version = subprocess.run([path, "version"], capture_output=True, text=True).stdout
            if version.startswith("OpenSSL 3"):
                return path
    return None


OPENSSL = find_openssl()


@unittest.skipUnless(OPENSSL, "needs OpenSSL 3")
class AuthorityTest(unittest.TestCase):
    HOST = "api.stripe.com"

    def setUp(self):
        self.calls = []

        def run(args, **kwargs):
            self.calls.append((args, kwargs.get("input")))
            return subprocess.run(args, **kwargs)

        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp)
        self.certificate, self.key = secret_broker.make_authority(self.HOST, openssl=OPENSSL, run=run)
        (self.tmp / "ca.pem").write_text(self.certificate)
        (self.tmp / "ca.key").write_text(self.key)

    def accepted(self, name):
        """Whether a leaf this authority signs for `name` (a DNS name, or IP:<address>) verifies."""
        san = name if name.startswith("IP:") else f"DNS:{name}"
        leaf, key = self.tmp / "leaf.pem", self.tmp / "leaf.key"
        subprocess.run([OPENSSL, "req", "-x509", "-new", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1",
                        "-nodes", "-days", "1", "-subj", "/CN=leaf", "-addext", f"subjectAltName={san}",
                        "-addext", "extendedKeyUsage=serverAuth", "-addext", "basicConstraints=critical,CA:FALSE",
                        "-CA", self.tmp / "ca.pem", "-CAkey", self.tmp / "ca.key", "-keyout", key, "-out", leaf],
                       check=True, capture_output=True)
        result = subprocess.run([OPENSSL, "verify", "-x509_strict", "-purpose", "sslserver",
                                 "-CAfile", self.tmp / "ca.pem", leaf], capture_output=True, text=True)
        return result.returncode == 0

    def test_it_vouches_for_its_host_and_no_other_name(self):
        self.assertTrue(self.accepted(self.HOST))
        for name in (f"www.{self.HOST}", "stripe.com", "api.example.com", "IP:93.184.216.34", "IP:::1"):
            with self.subTest(name=name):
                self.assertFalse(self.accepted(name))

    def test_it_is_an_authority_for_ten_years_that_signs_servers_only(self):
        text = subprocess.run([OPENSSL, "x509", "-noout", "-text", "-in", self.tmp / "ca.pem"],
                              capture_output=True, text=True, check=True).stdout
        self.assertIn("CA:TRUE, pathlen:0", text)
        self.assertIn("Certificate Sign, CRL Sign", text)
        self.assertIn("TLS Web Server Authentication", text)
        self.assertIn("ASN1 OID: prime256v1", text)
        self.assertIn(f"Name Constraints: critical Permitted: DNS:{self.HOST} Excluded: DNS:.{self.HOST} "
                      "IP:0.0.0.0/0.0.0.0 IP:0:0:0:0:0:0:0:0/0:0:0:0:0:0:0:0", " ".join(text.split()))
        end = subprocess.run([OPENSSL, "x509", "-noout", "-checkend", str(9 * 365 * 86400), "-in", self.tmp / "ca.pem"],
                             capture_output=True)
        self.assertEqual(end.returncode, 0)

    def test_its_private_half_goes_from_one_openssl_to_the_next_on_stdin_never_in_an_argument(self):
        body = "".join(self.key.splitlines()[1:-1])
        for args, _ in self.calls:
            self.assertNotIn(body, " ".join(map(str, args)))
            self.assertNotIn("-keyout", args)
        self.assertTrue(any(stdin and body.encode() in stdin.replace(b"\n", b"") for _, stdin in self.calls))

    def test_two_hosts_get_two_unrelated_authorities(self):
        other, _ = secret_broker.make_authority("sentry.io", openssl=OPENSSL)
        self.assertNotEqual(secret_broker.fingerprint(other), secret_broker.fingerprint(self.certificate))


if __name__ == "__main__":
    unittest.main()
