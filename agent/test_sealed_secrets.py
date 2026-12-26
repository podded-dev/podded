"""Sealed secrets (#287, ADR 16) with the real `age` (Ubuntu's package, which the agent's CI installs;
skipped where it is not installed): what age seals opens through the machine key's own code, and so
does what the browser's library (age-encryption) sealed. The rest of the behaviour is in
test_agent.py, against a fake age.

Run: python3 -m unittest discover -s agent   (from the repository root)
"""
import json
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

import machine_key
import sealed_secrets

API = Path(__file__).resolve().parent.parent / "contract" / "api"
ENVELOPE = json.loads((API / "sealed-envelope.json").read_text())

# A throwaway identity made with age-encryption 0.3.1 for this test only (never a machine's), and what
# that library sealed to it in the browser's way (Encrypter, then armor.encode): the envelope of
# contract/api/sealed-envelope.json. Test files are not packaged in a release.
BROWSER_IDENTITY = "AGE-SECRET-KEY-1YSV9UCS3XM6YD8NHEK493XY392ECX9D0KLYC6C5DHFAXDUAXRNJQFNMSYS"
BROWSER_RECIPIENT = "age1cvufmjwzle9sezlps4mg37fzcajycjfkk0y8gr64em3ywfjds49qzu7cp5"
SEALED_BY_THE_BROWSER = (
    "-----BEGIN AGE ENCRYPTED FILE-----\n"
    "YWdlLWVuY3J5cHRpb24ub3JnL3YxCi0+IFgyNTUxOSBQTktkaGxwS215MjVyM05w\n"
    "cVJ5bzBzcFYxeVppclJVak9RWVgyejVtZEZFCjdrdWRTWlFaSHRIeU84WGJoTzAy\n"
    "NkdkK1VhQVhyNVFoTjJlQnNkYW1qTWcKLS0tIGhzR0ZBTkdDYis0YnpYaFdPblpJ\n"
    "YW5EM05iT3AxTkpmMHI4aFlCRjF2R2sKEIFbqsq0V8IxKcWovyeCSRTJNKQ4yFM0\n"
    "o9MjUu8GzegWixjS7JgNWCI+Q0y2EVTvYG2pMZO0qo5qe+i1DncYbATqAP9uQ9NF\n"
    "M+W3tkgePDkE7JuW16C/H75dZ/5nySQ3gchAi73qD8ZP4vIKQ30iEvcMAJ0JR7X0\n"
    "W0LUzXVzrCAc9gpGtrmCk0Tk+IyQbeJ2I3XMQLKszqxzikYfRYW/w4ndE/glcE1s\n"
    "JKYTJJux3MrJTTSzdHiEOwQ4RHcmBUZNYu7Nn7/+1q4JYyx3z7AaLXMahJFp8qFR\n"
    "Bo/vAS8NO7g=\n"
    "-----END AGE ENCRYPTED FILE-----\n")


@unittest.skipUnless(shutil.which("age") and shutil.which("age-keygen"),
                     "age is not installed here (the agent's CI installs it)")
class RealAgeTest(unittest.TestCase):
    def setUp(self):
        self.etc = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.etc)

    def test_what_age_seals_to_the_machine_key_opens_with_it_and_nothing_else(self):
        recipient = machine_key.ensure(self.etc)
        sealed = subprocess.run(["age", "-a", "-r", recipient], input=json.dumps(ENVELOPE).encode(),
                                capture_output=True, check=True).stdout.decode()
        self.assertIsNotNone(sealed_secrets.valid_answer({
            "installation_id": ENVELOPE["installation"],
            "secrets": [{"kind": "provider_key", "name": "gateway",
                         "fingerprint": machine_key.fingerprint(recipient), "ciphertext": sealed}]}))
        self.assertEqual(json.loads(machine_key.open_sealed(self.etc, sealed)), ENVELOPE)
        # Another machine's key does not open it.
        other = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, other)
        machine_key.ensure(other)
        with self.assertRaises(machine_key.MachineKeyError):
            machine_key.open_sealed(other, sealed)

    def test_what_the_browser_s_library_sealed_opens_with_age(self):
        key = self.etc / machine_key.KEY_FILE
        key.write_text(f"# public key: {BROWSER_RECIPIENT}\n{BROWSER_IDENTITY}\n")
        key.chmod(0o600)
        self.assertEqual(machine_key.ensure(self.etc), BROWSER_RECIPIENT)
        self.assertEqual(json.loads(machine_key.open_sealed(self.etc, SEALED_BY_THE_BROWSER)), ENVELOPE)

    def test_a_changed_ciphertext_does_not_open(self):
        key = self.etc / machine_key.KEY_FILE
        key.write_text(f"{BROWSER_IDENTITY}\n")
        key.chmod(0o600)
        lines = SEALED_BY_THE_BROWSER.splitlines(keepends=True)
        body = lines[-3]
        lines[-3] = ("A" if body[0] != "A" else "B") + body[1:]
        with self.assertRaises(machine_key.MachineKeyError):
            machine_key.open_sealed(self.etc, "".join(lines))


if __name__ == "__main__":
    unittest.main()
