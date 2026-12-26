"""Workspace settings (roles and pods): the agent's validator against the shared fixtures in
contract/workspace/, which the dashboard's zod schema reads too."""

import json
import unittest
from pathlib import Path

import private_ai_agent as agent

WORKSPACE = Path(__file__).resolve().parent.parent / "contract" / "workspace"


def fixtures(kind):
    return sorted((WORKSPACE / kind).iterdir())


class WorkspaceContractTest(unittest.TestCase):
    def test_every_valid_fixture_is_accepted(self):
        for path in fixtures("valid"):
            with self.subTest(fixture=path.name):
                agent.validate_workspace_settings(json.loads(path.read_text()))

    def test_every_invalid_fixture_is_refused(self):
        for path in fixtures("invalid"):
            with self.subTest(fixture=path.name):
                with self.assertRaises(agent.SettingsError):
                    agent.validate_workspace_settings(json.loads(path.read_text()))


if __name__ == "__main__":
    unittest.main()
