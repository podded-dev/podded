"""Live contract test: the real agent against a running dashboard. Skipped unless configured.

Needs a dashboard whose installation already has a saved settings version, and a fresh enrollment
token for that installation (tokens are single use and live 24 hours):

    PRIVATE_AI_LIVE_DASHBOARD_URL=http://localhost:3131 \\
    PRIVATE_AI_LIVE_ENROLLMENT_TOKEN=enr_... \\
    python3 -m unittest discover -s agent -p test_live.py -v   (from the repository root)

Only the dashboard is real. The installer and kubectl are fakes, so nothing touches a cluster, and
every file goes to a temporary directory. See docs/clean-vm-runbook.md for the full machine run.
"""
import logging
import os
import stat
import tempfile
import unittest
from pathlib import Path

import private_ai_agent as agent

URL = os.environ.get("PRIVATE_AI_LIVE_DASHBOARD_URL")
TOKEN = os.environ.get("PRIVATE_AI_LIVE_ENROLLMENT_TOKEN")


@unittest.skipUnless(URL and TOKEN, "set PRIVATE_AI_LIVE_DASHBOARD_URL and PRIVATE_AI_LIVE_ENROLLMENT_TOKEN")
class LiveContractTest(unittest.TestCase):
    def setUp(self):
        tmp = Path(tempfile.mkdtemp())
        installer = tmp / "installer"
        installer.mkdir()
        (installer / "install.sh").write_text("#!/bin/sh\nexit 0\n")
        (installer / "selfcheck.sh").write_text("#!/bin/sh\nexit 0\n")  # no usable output: zero counts
        kubectl = tmp / "kubectl"
        kubectl.write_text("#!/bin/sh\nexit 0\n")
        for script in (installer / "install.sh", installer / "selfcheck.sh", kubectl):
            script.chmod(0o755)
        self.cfg = agent.Config(
            dashboard_url=URL, key_path=tmp / "etc" / "agent.key", state_path=tmp / "var" / "state.json",
            kubectl=str(kubectl), etc_dir=tmp / "etc", installer_dir=installer)

    def test_enroll_apply_and_report_against_the_real_dashboard(self):
        agent.enroll(self.cfg, TOKEN)
        self.assertTrue(self.cfg.key_path.read_text().startswith("agk_"))
        self.assertEqual(stat.S_IMODE(self.cfg.key_path.stat().st_mode), 0o600)

        live = agent.Agent(self.cfg, rand=lambda: 0.0)
        warnings = []
        handler = logging.Handler(level=logging.WARNING)
        handler.emit = lambda record: warnings.append(record.getMessage())
        logging.getLogger("private-ai-agent").addHandler(handler)
        self.addCleanup(logging.getLogger("private-ai-agent").removeHandler, handler)

        # A 200 with a version the agent validates and applies, then an accepted status report.
        # An unexpected answer to either call is logged as a warning.
        live.poll_once()
        self.assertEqual(warnings, [])
        self.assertFalse(live.revoked)
        version = live.applied_version()
        self.assertIsInstance(version, int, "the installation has no saved settings version to apply")

        settings = fetch_latest_settings(live)
        self.assertEqual(settings["version"], version, "a newer version was saved during the test")
        settings = settings["settings"]
        agent.validate_settings(settings)
        etc = self.cfg.etc_dir
        self.assertEqual((etc / "groups.txt").read_text(), agent.render_groups_txt(settings))
        self.assertEqual((etc / "models.values.yaml").read_text(), agent.render_models_values_yaml(settings))

        # Up to date now: the dashboard answers 304 or 204.
        status, _ = agent._request(self.cfg, "GET", f"/api/agent/settings?known_version={version}",
                                   key=live._key())
        self.assertIn(status, (204, 304))


def fetch_latest_settings(live):
    """The `{version, settings}` body the dashboard serves for known_version=0."""
    status, body = agent._request(live.cfg, "GET", "/api/agent/settings?known_version=0", key=live._key())
    if status != 200:
        raise AssertionError(f"expected 200 for known_version=0, got {status}")
    return body


if __name__ == "__main__":
    unittest.main()
