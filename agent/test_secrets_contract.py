"""Sealed secrets (#287): the agent's validators for GET /api/agent/secrets and the sealed envelope
against the shared fixtures in contract/api/, which the dashboard's zod schemas read too. The status
report's `secrets` is the dashboard's to check, since the agent writes it (test_agent.py)."""

import json
import unittest
from pathlib import Path

import sealed_secrets

API = Path(__file__).resolve().parent.parent / "contract" / "api"


def fixtures(pattern):
    return sorted(API.glob(pattern))


class SecretsResponseContractTest(unittest.TestCase):
    def test_every_valid_fixture_is_accepted_as_it_is(self):
        paths = fixtures("secrets-response*.json")
        self.assertTrue(paths)
        for path in paths:
            with self.subTest(fixture=path.name):
                body = json.loads(path.read_text())
                self.assertEqual(sealed_secrets.valid_answer(body), body)

    def test_every_invalid_fixture_is_refused(self):
        paths = fixtures("invalid-secrets-response-*.json")
        self.assertTrue(paths)
        for path in paths:
            with self.subTest(fixture=path.name):
                self.assertIsNone(sealed_secrets.valid_answer(json.loads(path.read_text())))

    def test_an_answer_that_is_not_an_object_is_refused(self):
        for body in (None, [], "secrets", {"installation_id": None, "secrets": []}):
            with self.subTest(body=body):
                self.assertIsNone(sealed_secrets.valid_answer(body))


class SealedEnvelopeContractTest(unittest.TestCase):
    def test_every_valid_fixture_is_accepted_as_it_is(self):
        paths = fixtures("sealed-envelope*.json")
        self.assertTrue(paths)
        for path in paths:
            with self.subTest(fixture=path.name):
                envelope = json.loads(path.read_text())
                self.assertEqual(sealed_secrets.valid_envelope(envelope), envelope)

    def test_every_invalid_fixture_is_refused(self):
        paths = fixtures("invalid-sealed-envelope-*.json")
        self.assertTrue(paths)
        for path in paths:
            with self.subTest(fixture=path.name):
                self.assertIsNone(sealed_secrets.valid_envelope(json.loads(path.read_text())))

    def test_a_version_or_format_that_is_a_boolean_is_refused(self):
        # JSON's true is Python's True, which is also the integer 1.
        envelope = json.loads((API / "sealed-envelope.json").read_text())
        for field in ("v", "version"):
            with self.subTest(field=field):
                self.assertIsNone(sealed_secrets.valid_envelope({**envelope, field: True}))


if __name__ == "__main__":
    unittest.main()
