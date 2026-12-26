"""Previews (#234): the agent's validator for GET /api/agent/previews against the shared fixtures in
contract/api/, which the dashboard's zod schema reads too. Settings with `previews` are covered by
test_workspace_contract.py."""

import json
import unittest
from pathlib import Path

import private_ai_agent as agent

API = Path(__file__).resolve().parent.parent / "contract" / "api"


def fixtures(pattern):
    return sorted(API.glob(pattern))


class PreviewsResponseContractTest(unittest.TestCase):
    def test_every_valid_fixture_is_accepted_as_it_is(self):
        paths = fixtures("previews-response*.json")
        self.assertTrue(paths)
        for path in paths:
            with self.subTest(fixture=path.name):
                body = json.loads(path.read_text())
                self.assertEqual(agent.valid_previews(body), body["previews"])

    def test_every_invalid_fixture_is_refused(self):
        paths = fixtures("invalid-previews-response-*.json")
        self.assertTrue(paths)
        for path in paths:
            with self.subTest(fixture=path.name):
                self.assertIsNone(agent.valid_previews(json.loads(path.read_text())))

    def test_an_answer_that_is_not_an_object_is_refused(self):
        for body in (None, [], "previews", {"previews": None}):
            with self.subTest(body=body):
                self.assertIsNone(agent.valid_previews(body))


if __name__ == "__main__":
    unittest.main()
