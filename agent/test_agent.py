"""Tests for private_ai_agent against a fake dashboard (a local HTTP server) and temp dirs.

Run: python3 -m unittest discover -s agent   (from the repository root)
"""
import io
import base64
import copy
import json
import logging
import os
import re
import shutil
import socket
import stat
import tempfile
import threading
import unittest
import urllib.parse
from contextlib import redirect_stderr, redirect_stdout
from unittest import mock
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

import agent_actions
import mcp_relay
import git_access
import machine_secrets
import private_ai_agent as agent

CONTRACT = Path(__file__).resolve().parent.parent / "contract"
API = CONTRACT / "api"


def names_a_secret_could_take(kube):
    """The variables the agent gives the containers of the pods and previews in the fake cluster that
    an application secret could still be named (ADR 17 §6): a secret must never replace one of them."""
    objects = json.loads((kube / "objects.json").read_text())
    labels = ("podded/pod-id", "podded/preview-id")
    names = {entry["name"]
             for o in objects if o["kind"] == "Deployment" and set(labels) & set(o["metadata"].get("labels") or {})
             for container in [*o["spec"]["template"]["spec"]["containers"],
                               *o["spec"]["template"]["spec"].get("initContainers", [])]
             for entry in container.get("env", [])}
    assert names, "no pod variables found"
    return {name for name in names
            if name.upper() not in agent.RESERVED_SECRET_NAMES and not name.upper().startswith(agent.RESERVED_SECRET_PREFIX)}


def fixture(name):
    return json.loads((API / name).read_text())


HARDWARE = fixture("status-request-ok-with-hardware.json")["hardware"]
# An unencrypted OpenSSH private key's header is all git_access checks; GitHub's ed25519 host key.
API_URL = "https://github.com/acme/api.git"
SHARED_URL = "https://github.com/acme/shared-lib"
OPENSSH_KEY = ("-----BEGIN OPENSSH PRIVATE KEY-----\n"
               "b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQ==\n-----END OPENSSH PRIVATE KEY-----\n")
GITHUB_HOST_KEY = "AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl"


class FakeDashboard:
    """Records every request; answers with whatever `responses[(method, path)]` holds, or `default`.
    A payload of bytes is sent as it is."""

    def __init__(self):
        self.requests = []
        self.responses = {}
        self.default = (204, None)
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def handle_any(self):
                length = int(self.headers.get("Content-Length") or 0)
                body = json.loads(self.rfile.read(length)) if length else None
                path = self.path.split("?")[0]
                outer.requests.append({
                    "method": self.command, "path": path, "query": self.path[len(path):],
                    "auth": self.headers.get("Authorization"), "body": body,
                    "user_agent": self.headers.get("User-Agent"),
                })
                status, payload = outer.responses.get((self.command, path), outer.default)
                if payload == "TRUNCATED":  # promise 100 bytes, send 5, hang up
                    self.send_response(status)
                    self.send_header("Content-Length", "100")
                    self.end_headers()
                    self.wfile.write(b"12345")
                    self.close_connection = True
                    return
                if status == 302:
                    self.send_response(302)
                    self.send_header("Location", payload)
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                self.send_response(status)
                data = (payload if isinstance(payload, bytes)
                        else json.dumps(payload).encode() if payload is not None else b"")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            do_GET = do_POST = handle_any

        self.server = HTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_port}"
        threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True).start()

    def close(self):
        self.server.shutdown()
        self.server.server_close()


class AgentTestCase(unittest.TestCase):
    def setUp(self):
        self.dashboard = FakeDashboard()
        self.addCleanup(self.dashboard.close)
        self.tmp = Path(tempfile.mkdtemp())
        self.cfg = agent.Config(
            dashboard_url=self.dashboard.url,
            key_path=self.tmp / "etc" / "agent.key",
            state_path=self.tmp / "var" / "agent-state.json",
            kubectl=self.fake_kubectl(lockdown=True),
            etc_dir=self.tmp / "etc",
            installer_dir=self.tmp / "installer",
            agent_version="0.1.0",
            chart_version="0.1.0",
            audit_dir=self.tmp / "log" / "audit",
            pod_logs=self.tmp / "pods",
        )
        # The tests must not depend on the machine they run on: report the fixture's hardware.
        patcher = mock.patch.object(agent.Agent, "hardware", return_value=dict(HARDWARE))
        patcher.start()
        self.addCleanup(patcher.stop)
        # Same for the chat address: it depends on the network of the machine the tests run on.
        patcher = mock.patch.object(agent.Agent, "chat_url", return_value=None)
        patcher.start()
        self.addCleanup(patcher.stop)
        patcher = mock.patch.object(agent.Agent, "ssh_host", return_value=None)
        patcher.start()
        self.addCleanup(patcher.stop)
        # And the machine key, which needs age-keygen: test_machine_key.py covers it.
        patcher = mock.patch.object(agent.Agent, "machine_key", return_value=None)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.logs = []
        handler = logging.Handler()
        handler.emit = lambda record: self.logs.append(record.getMessage())
        logging.getLogger("private-ai-agent").addHandler(handler)
        logging.getLogger("private-ai-agent").setLevel(logging.INFO)
        self.addCleanup(logging.getLogger("private-ai-agent").removeHandler, handler)

    def fake_kubectl(self, lockdown):
        path = self.tmp / f"kubectl-{lockdown}"
        path.write_text(f"#!/bin/sh\nexit {0 if lockdown else 1}\n")
        path.chmod(0o755)
        return str(path)

    def seed_key(self, key="agk_example0123456789"):
        self.cfg.key_path.parent.mkdir(parents=True, exist_ok=True)
        self.cfg.key_path.write_text(key)

    def seed_state(self, version):
        self.cfg.state_path.parent.mkdir(parents=True, exist_ok=True)
        self.cfg.state_path.write_text(json.dumps({"applied_version": version}))


class EnrollTest(AgentTestCase):
    def test_enroll_stores_the_key_with_mode_0600_and_posts_the_fixture_shape(self):
        self.dashboard.responses[("POST", "/api/agent/enroll")] = (200, fixture("enroll-response.json"))
        agent.enroll(self.cfg, "enr_example0123456789")

        self.assertEqual(self.dashboard.requests[0]["body"], fixture("enroll-request.json"))
        self.assertEqual(self.cfg.key_path.read_text(), "agk_example0123456789")
        self.assertEqual(stat.S_IMODE(os.stat(self.cfg.key_path).st_mode), 0o600)

    def test_enroll_keeps_which_installation_the_machine_now_is_replacing_the_one_before(self):
        # Sealed secrets for another installation are refused (#287): a new enrollment is a new one.
        installation = self.cfg.etc_dir / "installation-id"
        installation.parent.mkdir(parents=True)
        installation.write_text("5d0c1a2b-3e4f-4a5b-8c6d-7e8f9a0b1c2d")
        self.dashboard.responses[("POST", "/api/agent/enroll")] = (200, fixture("enroll-response.json"))
        agent.enroll(self.cfg, "enr_example0123456789")
        self.assertEqual(installation.read_text(), fixture("enroll-response.json")["installation_id"])
        self.assertEqual(stat.S_IMODE(installation.stat().st_mode), 0o600)

    def test_enroll_replaces_an_existing_key(self):
        self.seed_key("agk_old")
        self.dashboard.responses[("POST", "/api/agent/enroll")] = (200, fixture("enroll-response.json"))
        agent.enroll(self.cfg, "enr_example0123456789")
        self.assertEqual(self.cfg.key_path.read_text(), "agk_example0123456789")

    def test_enroll_never_logs_the_token_or_the_key(self):
        self.dashboard.responses[("POST", "/api/agent/enroll")] = (200, fixture("enroll-response.json"))
        agent.enroll(self.cfg, "enr_example0123456789")
        self.assertTrue(self.logs)
        for line in self.logs:
            self.assertNotIn("enr_example", line)
            self.assertNotIn("agk_example", line)

    def test_refused_token_raises_and_keeps_the_old_key(self):
        self.seed_key("agk_old")
        self.dashboard.responses[("POST", "/api/agent/enroll")] = (401, None)
        with self.assertRaises(agent.EnrollmentError) as ctx:
            agent.enroll(self.cfg, "enr_expired")
        self.assertNotIn("enr_expired", str(ctx.exception))
        self.assertEqual(self.cfg.key_path.read_text(), "agk_old")

    def test_token_without_enr_prefix_is_refused_before_any_request(self):
        with self.assertRaises(agent.EnrollmentError):
            agent.enroll(self.cfg, "agk_example0123456789")
        self.assertEqual(self.dashboard.requests, [])


class PollTest(AgentTestCase):
    def setUp(self):
        super().setUp()
        self.seed_key()
        self.rolls = [0.0]
        self.agent = agent.Agent(self.cfg, rand=lambda: self.rolls[0])
        self.seen = []
        self.agent.on_settings = lambda version, settings: self.seen.append((version, settings))

    def settings_request(self):
        return [r for r in self.dashboard.requests if r["path"] == "/api/agent/settings"][-1]

    def test_new_version_is_handed_over_and_the_request_carries_key_and_known_version(self):
        self.seed_state(2)
        self.agent = agent.Agent(self.cfg, rand=lambda: 0.0)
        self.agent.on_settings = lambda v, s: self.seen.append((v, s))
        body = fixture("settings-response.json")
        self.dashboard.responses[("GET", "/api/agent/settings")] = (200, body)

        wait = self.agent.poll_once()

        req = self.settings_request()
        self.assertEqual(req["auth"], "Bearer agk_example0123456789")
        self.assertEqual(req["query"], "?known_version=2")
        self.assertEqual(self.seen, [(3, body["settings"])])
        self.assertEqual(wait, 30)

    def test_without_state_known_version_is_zero(self):
        self.agent.poll_once()
        self.assertEqual(self.settings_request()["query"], "?known_version=0")

    def test_304_and_204_do_nothing(self):
        for status in (304, 204):
            self.dashboard.responses[("GET", "/api/agent/settings")] = (status, None)
            self.agent.poll_once()
        self.assertEqual(self.seen, [])
        self.assertFalse(self.cfg.state_path.exists())

    def test_wait_is_30_to_60_seconds_with_jitter(self):
        waits = []
        for roll in (0.0, 0.5, 0.999):
            self.rolls[0] = roll
            waits.append(self.agent.poll_once())
        self.assertEqual(waits[0], 30)
        self.assertEqual(waits[1], 45)
        self.assertTrue(30 <= waits[2] < 60)

    def test_mark_applied_persists_atomically_and_the_next_poll_uses_it(self):
        self.agent.mark_applied(4)
        self.assertEqual(json.loads(self.cfg.state_path.read_text()), {"applied_version": 4})
        self.assertEqual([p.name for p in self.cfg.state_path.parent.iterdir()], ["agent-state.json"])
        self.agent.poll_once()
        self.assertEqual(self.settings_request()["query"], "?known_version=4")

    def test_401_stops_applying_waits_ten_minutes_and_does_not_exit(self):
        self.dashboard.responses[("GET", "/api/agent/settings")] = (401, None)
        self.assertEqual(self.agent.poll_once(), 600)
        self.assertTrue(any("revoked" in line for line in self.logs))

        # Even if the dashboard now offers settings, a revoked agent does not apply them.
        self.dashboard.responses[("GET", "/api/agent/settings")] = (200, fixture("settings-response.json"))
        self.assertEqual(self.agent.poll_once(), 600)
        self.assertEqual(self.seen, [])

    def test_network_error_is_survived_and_retried_at_the_normal_pace(self):
        self.cfg.dashboard_url = "http://127.0.0.1:1"
        self.assertEqual(self.agent.poll_once(), 30)

    def test_garbage_settings_are_ignored(self):
        self.dashboard.responses[("GET", "/api/agent/settings")] = (200, fixture("invalid-settings-response-version-zero.json"))
        self.agent.poll_once()
        self.assertEqual(self.seen, [])

    def test_the_key_is_never_logged(self):
        self.dashboard.responses[("GET", "/api/agent/settings")] = (401, None)
        self.agent.poll_once()
        for line in self.logs:
            self.assertNotIn("agk_example", line)


class RobustnessTest(AgentTestCase):
    def setUp(self):
        super().setUp()
        self.seed_key()
        self.agent = agent.Agent(self.cfg, rand=lambda: 0.0)

    def test_a_truncated_answer_does_not_kill_the_poll_or_the_report(self):
        self.dashboard.responses[("GET", "/api/agent/settings")] = (200, "TRUNCATED")
        self.dashboard.responses[("POST", "/api/agent/status")] = (200, "TRUNCATED")
        self.assertEqual(self.agent.poll_once(), 30)
        self.agent.report_status("ok")

    def test_redirects_are_not_followed_so_the_key_never_leaves_for_another_host(self):
        elsewhere = FakeDashboard()
        self.addCleanup(elsewhere.close)
        self.dashboard.responses[("GET", "/api/agent/settings")] = (302, elsewhere.url + "/api/agent/settings")
        self.assertEqual(self.agent.poll_once(), 30)
        self.assertEqual(elsewhere.requests, [])

    def test_plain_http_is_refused_except_for_a_local_dashboard(self):
        with self.assertRaises(ValueError):
            agent.Config(dashboard_url="http://dashboard.example.com")
        agent.Config(dashboard_url="https://dashboard.example.com")
        agent.Config(dashboard_url="http://localhost:3000")

    def test_a_missing_key_file_is_logged_as_such_and_the_agent_keeps_running(self):
        self.cfg.key_path.unlink()
        self.assertEqual(self.agent.poll_once(), 30)
        self.assertTrue(any("agent key" in line for line in self.logs))
        self.assertEqual(self.dashboard.requests, [])


class ApplyTestCase(AgentTestCase):
    """A fake installer dir: install.sh and selfcheck.sh log their arguments, and behave as told."""

    def setUp(self):
        super().setUp()
        self.seed_key()
        # The host's keys come from a stub, never the network: a repository without a key gets one made.
        keyscan = self.tmp / "ssh-keyscan"
        keyscan.write_text(f'#!/bin/sh\necho "github.com ssh-ed25519 {GITHUB_HOST_KEY}"\n')
        keyscan.chmod(0o755)
        patcher = mock.patch.dict(os.environ, {"PRIVATE_AI_SSH_KEYSCAN": str(keyscan)})
        patcher.start()
        self.addCleanup(patcher.stop)
        self.dashboard.responses[("POST", "/api/agent/status")] = (204, None)
        self.now = [1000.0]
        self.agent = agent.Agent(self.cfg, rand=lambda: 0.0, clock=lambda: self.now[0])
        installer = self.cfg.installer_dir
        installer.mkdir()
        self.calls = installer / "calls.log"
        self.install_exit = installer / "install.exit"
        self.install_exit.write_text("0")
        self.selfcheck_out = installer / "selfcheck.out"
        self.selfcheck_out.write_text(json.dumps(fixture("status-request-ok.json")["selfcheck"]))
        (installer / "install.sh").write_text(
            f'#!/bin/sh\necho "install.sh $*" >> {self.calls}\nexit "$(cat {self.install_exit})"\n')
        (installer / "selfcheck.sh").write_text(
            f'#!/bin/sh\necho "selfcheck.sh $*" >> {self.calls}\ncat {self.selfcheck_out}\n')
        for script in ("install.sh", "selfcheck.sh"):
            (installer / script).chmod(0o755)

    def offer(self, version, settings):
        self.dashboard.responses[("GET", "/api/agent/settings")] = (
            200, {"version": version, "settings": settings})
        return self.agent.poll_once()

    def install_runs(self):
        return self.calls.read_text().count("install.sh") if self.calls.exists() else 0

    def statuses(self):
        return [r["body"] for r in self.dashboard.requests if r["path"] == "/api/agent/status"]

    def applied(self):
        return json.loads(self.cfg.state_path.read_text())["applied_version"] \
            if self.cfg.state_path.exists() else None


class ApplyVersionTest(ApplyTestCase):
    def test_applies_a_version_runs_the_installer_with_fixed_arguments_and_reports(self):
        body = fixture("settings-response.json")
        self.offer(body["version"], body["settings"])

        etc = self.cfg.etc_dir
        self.assertEqual((etc / "groups.txt").read_text(), (CONTRACT / "render/example/groups.txt").read_text())
        self.assertEqual((etc / "models.values.yaml").read_text(),
                         (CONTRACT / "render/example/models.values.yaml").read_text())
        self.assertEqual(
            self.calls.read_text().splitlines()[0],
            f"install.sh --groups {etc}/groups.txt --values {etc}/models.values.yaml --no-check")
        self.assertEqual(self.calls.read_text().splitlines()[1], f"selfcheck.sh --groups {etc}/groups.txt --json")
        applying, ok = self.statuses()
        self.assertEqual(applying["state"], "applying")
        self.assertEqual(applying["applied_version"], None)
        self.assertEqual(ok, fixture("status-request-ok-with-hardware.json"))
        self.assertEqual(self.applied(), 3)

    def test_renders_every_shared_fixture_byte_for_byte(self):
        for case in sorted((CONTRACT / "render").iterdir()):
            with self.subTest(case=case.name):
                settings = json.loads((case / "settings.json").read_text())
                self.offer(1, settings)
                self.assertEqual((self.cfg.etc_dir / "groups.txt").read_text(), (case / "groups.txt").read_text())
                self.assertEqual((self.cfg.etc_dir / "models.values.yaml").read_text(),
                                 (case / "models.values.yaml").read_text())
                self.agent.mark_applied(0)

    def test_a_next_poll_asks_for_the_applied_version(self):
        body = fixture("settings-response.json")
        self.offer(body["version"], body["settings"])
        self.agent.poll_once()
        self.assertEqual([r for r in self.dashboard.requests if r["path"].endswith("settings")][-1]["query"],
                         "?known_version=3")

    def test_unusable_selfcheck_output_still_reports_ok_with_zero_counts(self):
        self.selfcheck_out.write_text("not json")
        body = fixture("settings-response.json")
        self.offer(body["version"], body["settings"])
        final = self.statuses()[-1]
        self.assertEqual(final["state"], "ok")
        self.assertEqual(final["selfcheck"], {"passed": 0, "failed": 0, "skipped": 0,
                                              "lockdown_enabled": True, "checks": []})
        self.assertEqual(self.applied(), 3)

    def test_nothing_the_dashboard_sends_reaches_the_command_line(self):
        settings = json.loads((CONTRACT / "settings/valid/example.json").read_text())
        settings["groups"][0]["alias"] = "g; rm -rf"
        self.offer(1, settings)
        self.assertEqual(self.install_runs(), 0)  # refused: not a valid alias


class ValidationTest(ApplyTestCase):
    def test_every_invalid_settings_fixture_is_refused_and_reported(self):
        for path in sorted((CONTRACT / "settings/invalid").iterdir()):
            with self.subTest(fixture=path.name):
                before = len(self.statuses())
                self.offer(1, json.loads(path.read_text()))
                new = self.statuses()[before:]
                self.assertEqual([r["state"] for r in new], ["error"])
                self.assertEqual(new[0]["error"]["code"], "invalid_settings")
                self.assertLessEqual(len(new[0]["error"]["message"]), 200)
                self.assertEqual(self.install_runs(), 0)
                self.assertIsNone(self.applied())
                self.assertFalse((self.cfg.etc_dir / "groups.txt").exists())
                self.now[0] += 100000  # skip any backoff

    def test_every_valid_settings_fixture_is_accepted(self):
        for path in sorted((CONTRACT / "settings/valid").iterdir()):
            with self.subTest(fixture=path.name):
                self.offer(1, json.loads(path.read_text()))
                self.assertEqual(self.statuses()[-1]["state"], "ok")
                self.agent.mark_applied(0)


class FailureAndBackoffTest(ApplyTestCase):
    def setUp(self):
        super().setUp()
        self.settings = fixture("settings-response.json")["settings"]
        self.install_exit.write_text("1")

    def test_a_failed_install_reports_error_and_keeps_the_old_version(self):
        self.agent.mark_applied(2)
        self.offer(3, self.settings)
        applying, error = self.statuses()
        self.assertEqual(applying["state"], "applying")
        self.assertEqual(error["state"], "error")
        self.assertEqual(error["applied_version"], 2)
        self.assertEqual(error["error"]["code"], "install_failed")
        self.assertIn("status 1", error["error"]["message"])
        self.assertLessEqual(len(error["error"]["message"]), 200)
        self.assertEqual(self.applied(), 2)
        self.assertEqual(self.calls.read_text().count("selfcheck.sh"), 0)

    def fail_with_output(self, text):
        (self.cfg.installer_dir / "install.sh").write_text(
            f"#!/bin/sh\ncat <<'EOF'\n{text}\nEOF\nexit 1\n")
        with self.assertLogs("private-ai-agent", level="ERROR") as logs:
            self.offer(3, self.settings)
        return self.statuses()[-1]["error"], "\n".join(logs.output)

    def test_a_secret_in_the_installer_output_reaches_neither_the_log_nor_the_report(self):
        secrets = ["sk-abcdef1234567890", "agk_Zm9vYmFyYmF6cXV4", "enr_0123456789abcdef0123",
                   "MASTER_KEY=hunter2hunter2", "Authorization: Bearer abc.def"]
        error, logged = self.fail_with_output("Failed to create the key for 'x'\n" + "\n".join(secrets))
        self.assertEqual(error["code"], "key_setup_failed")
        for secret in ("sk-abcdef", "agk_Zm9v", "enr_0123", "hunter2", "abc.def"):
            self.assertNotIn(secret, logged)
            self.assertNotIn(secret, json.dumps(error))
        self.assertIn("exited with status 1", logged)
        self.assertIn("version 3", logged)
        self.assertLessEqual(len(error["message"]), 200)

    def test_the_logged_tail_is_short(self):
        _, logged = self.fail_with_output("\n".join(f"line {i} " + "x" * 50 for i in range(200)))
        self.assertIn("line 199", logged)
        self.assertNotIn("line 100 ", logged)
        self.assertLess(len(logged), 700)

    def test_known_failures_map_to_their_codes(self):
        for output, code in [("ERROR: Could not download model 'qwen'", "model_download_failed"),
                             ("write /root: no space left on device", "storage_problem"),
                             ("ERROR: Failed to create the key for 'a'", "key_setup_failed"),
                             ("Error: UPGRADE FAILED: timed out", "helm_upgrade_failed"),
                             ("ERROR: deployment 'x' did not become ready", "helm_upgrade_failed")]:
            self.agent.failure = None
            error, _ = self.fail_with_output(output)
            self.assertEqual(error["code"], code, output)
            self.assertLessEqual(len(error["message"]), 200)

    def test_an_unknown_failure_still_reports_install_failed(self):
        error, _ = self.fail_with_output("something odd happened")
        self.assertEqual(error["code"], "install_failed")
        self.assertNotIn("odd", error["message"])

    def test_the_same_version_is_retried_with_exponential_backoff_capped_at_one_hour(self):
        self.offer(3, self.settings)
        self.assertEqual(self.install_runs(), 1)
        for waited, runs in [(0, 1), (59, 1), (1, 2),       # 1st retry after 60 s
                             (119, 2), (1, 3),               # then 120 s
                             (239, 3), (1, 4)]:              # then 240 s
            self.now[0] += waited
            self.offer(3, self.settings)
            self.assertEqual(self.install_runs(), runs, f"after waiting {waited}")
        for _ in range(10):  # keep failing: the delay must stop growing at 3600
            self.now[0] += 100000
            self.offer(3, self.settings)
        runs = self.install_runs()
        self.now[0] += 3599
        self.offer(3, self.settings)
        self.assertEqual(self.install_runs(), runs)
        self.now[0] += 1
        self.offer(3, self.settings)
        self.assertEqual(self.install_runs(), runs + 1)

    def test_a_poll_during_backoff_sends_no_report(self):
        self.offer(3, self.settings)
        reports = len(self.statuses())
        self.now[0] += 10
        self.offer(3, self.settings)
        self.assertEqual(len(self.statuses()), reports)

    def test_a_newer_version_is_applied_at_once_despite_the_backoff(self):
        self.offer(3, self.settings)
        self.offer(4, self.settings)
        self.assertEqual(self.install_runs(), 2)

    def test_a_retry_that_succeeds_moves_the_state_and_clears_the_backoff(self):
        self.offer(3, self.settings)
        self.install_exit.write_text("0")
        self.now[0] += 60
        self.offer(3, self.settings)
        self.assertEqual(self.statuses()[-1]["state"], "ok")
        self.assertEqual(self.applied(), 3)
        # A later failing version starts again at the shortest delay.
        self.install_exit.write_text("1")
        self.offer(4, self.settings)
        self.now[0] += 60
        self.offer(4, self.settings)
        self.assertEqual(self.install_runs(), 4)

    def test_an_installer_that_cannot_start_is_an_error_not_a_crash(self):
        (self.cfg.installer_dir / "install.sh").unlink()
        self.offer(3, self.settings)
        self.assertEqual(self.statuses()[-1]["error"]["code"], "install_failed")

    def test_the_backoff_survives_a_restart(self):
        self.offer(3, self.settings)
        self.now[0] += 60
        self.offer(3, self.settings)  # second failure: next delay is 120 s
        self.assertEqual(self.install_runs(), 2)

        self.agent = agent.Agent(self.cfg, rand=lambda: 0.0, clock=lambda: self.now[0])  # restart
        self.now[0] += 119
        self.offer(3, self.settings)
        self.assertEqual(self.install_runs(), 2)
        self.now[0] += 1
        self.offer(3, self.settings)
        self.assertEqual(self.install_runs(), 3)

    def test_a_failure_keeps_the_applied_version_in_the_state_file_and_success_clears_it(self):
        self.agent.mark_applied(2)
        self.offer(3, self.settings)
        state = json.loads(self.cfg.state_path.read_text())
        self.assertEqual(state["applied_version"], 2)
        self.assertEqual(state["failure"]["version"], 3)
        self.install_exit.write_text("0")
        self.now[0] += 60
        self.offer(3, self.settings)
        self.assertEqual(json.loads(self.cfg.state_path.read_text()), {"applied_version": 3})

    def test_a_state_file_that_cannot_be_written_is_an_error_not_a_crash(self):
        self.install_exit.write_text("0")
        self.cfg.state_path.mkdir(parents=True)  # makes every write to it fail
        self.offer(3, self.settings)
        self.assertEqual(self.statuses()[-1]["error"]["code"], "state_write_failed")

    def test_a_revoked_agent_applies_nothing(self):
        self.dashboard.responses[("GET", "/api/agent/settings")] = (401, None)
        self.agent.poll_once()
        self.offer(3, self.settings)
        self.assertEqual(self.install_runs(), 0)


class StatusReportTest(AgentTestCase):
    def setUp(self):
        super().setUp()
        self.seed_key()
        self.dashboard.responses[("POST", "/api/agent/status")] = (204, None)

    def last_status(self):
        return [r for r in self.dashboard.requests if r["path"] == "/api/agent/status"][-1]

    def test_report_before_any_check_matches_the_applying_fixture_shape(self):
        self.seed_state(2)
        agent.Agent(self.cfg).report_status("applying")
        req = self.last_status()
        self.assertEqual(req["auth"], "Bearer agk_example0123456789")
        self.assertEqual(req["body"], {**fixture("status-request-applying.json"), "mode": "chat", "hardware": HARDWARE})

    def test_lockdown_enabled_is_read_from_the_cluster(self):
        self.cfg.kubectl = self.fake_kubectl(lockdown=False)
        agent.Agent(self.cfg).report_status("ok")
        selfcheck = self.last_status()["body"]["selfcheck"]
        self.assertEqual(selfcheck, {"passed": 0, "failed": 0, "skipped": 0, "lockdown_enabled": False, "checks": []})

    def test_unreadable_cluster_reports_lockdown_disabled_rather_than_guessing_true(self):
        self.cfg.kubectl = str(self.tmp / "no-such-kubectl")
        agent.Agent(self.cfg).report_status("ok")
        self.assertIs(self.last_status()["body"]["selfcheck"]["lockdown_enabled"], False)

    def test_error_report_carries_code_and_message_capped_at_200_chars(self):
        self.seed_state(2)
        agent.Agent(self.cfg).report_status("error", error=("install_failed", "x" * 500))
        body = self.last_status()["body"]
        self.assertEqual(body["state"], "error")
        self.assertEqual(body["error"]["code"], "install_failed")
        self.assertEqual(len(body["error"]["message"]), 200)

    def test_no_state_file_reports_applied_version_null(self):
        agent.Agent(self.cfg).report_status("ok")
        self.assertIsNone(self.last_status()["body"]["applied_version"])

    def test_a_revoked_agent_stops_reporting(self):
        a = agent.Agent(self.cfg)
        self.dashboard.responses[("GET", "/api/agent/settings")] = (401, None)
        a.poll_once()
        a.report_status("ok")
        self.assertEqual([r for r in self.dashboard.requests if r["path"] == "/api/agent/status"], [])


class HardwareTest(AgentTestCase):
    """What the agent reports about the machine (Contract 2 `hardware`): facts, no content."""

    def last_status(self):
        return [r for r in self.dashboard.requests if r["path"] == "/api/agent/status"][-1]

    def seed_reporting(self):
        self.seed_key()
        self.dashboard.responses[("POST", "/api/agent/status")] = (204, None)

    def machine(self, meminfo="MemTotal:       16777216 kB\nMemFree: 1 kB\n", nvidia=0, amd_vram=()):
        root = Path(tempfile.mkdtemp(dir=self.tmp))
        proc, sys_ = root / "proc", root / "sys"
        proc.mkdir()
        (proc / "meminfo").write_text(meminfo)
        for i in range(nvidia):
            (proc / "driver" / "nvidia" / "gpus" / f"0000:0{i}:00.0").mkdir(parents=True)
        for i, vram in enumerate(amd_vram):
            device = sys_ / "class" / "drm" / f"card{i}" / "device"
            device.mkdir(parents=True)
            (device / "mem_info_vram_total").write_text(f"{vram}\n")
        return proc, sys_

    def collect(self, proc, sys_, cores=8, free=120000 * 1024 * 1024):
        return agent.collect_hardware(
            disk_path=str(self.tmp), proc_dir=proc, sys_dir=sys_, cpu_count=lambda: cores,
            disk_usage=lambda path: mock.Mock(free=free))

    def test_a_machine_without_a_gpu_reports_none(self):
        self.assertEqual(self.collect(*self.machine()), fixture("status-request-ok-with-hardware.json")["hardware"])

    def test_counts_nvidia_gpus_and_sums_the_memory_of_amd_ones(self):
        hw = self.collect(*self.machine(nvidia=2))
        self.assertEqual((hw["gpu_count"], hw["gpu_memory_mb"]), (2, 0))  # memory needs a vendor tool
        hw = self.collect(*self.machine(amd_vram=(8 * 1024**3, 8 * 1024**3)))
        self.assertEqual((hw["gpu_count"], hw["gpu_memory_mb"]), (2, 16384))

    def test_unreadable_memory_gives_nothing_rather_than_a_partial_object(self):
        self.assertIsNone(self.collect(*self.machine(meminfo="garbage")))
        self.assertIsNone(self.collect(self.tmp / "missing", self.tmp / "sys"))

    def test_reads_the_real_machine_with_nothing_but_whole_numbers(self):
        hw = agent.collect_hardware(self.tmp)
        if hw is None:  # not Linux: no /proc/meminfo
            self.skipTest("no /proc/meminfo here")
        self.assertEqual(set(hw), set(HARDWARE))
        self.assertTrue(all(type(v) is int and v >= 0 for v in hw.values()))

    def test_every_status_report_carries_the_hardware_and_nothing_else_new(self):
        self.seed_reporting()
        agent.Agent(self.cfg).report_status("ok")
        body = self.last_status()["body"]
        self.assertEqual(body["hardware"], HARDWARE)
        self.assertEqual(set(body), set(fixture("status-request-ok-with-hardware.json")))

    def test_a_report_still_goes_out_when_the_hardware_cannot_be_read(self):
        self.seed_reporting()
        with mock.patch.object(agent.Agent, "hardware", return_value=None):
            agent.Agent(self.cfg).report_status("ok")
        self.assertNotIn("hardware", self.last_status()["body"])


class ChatAddressTest(AgentTestCase):
    """What the agent reports about where the chat app is (Contract 2 `chat_url`): an address."""

    last_status = HardwareTest.last_status
    seed_reporting = HardwareTest.seed_reporting

    CHAT_URL = fixture("status-request-ok-with-chat-url.json")["chat_url"]

    def test_builds_the_address_from_the_default_route_and_the_chat_port(self):
        self.assertEqual(agent.collect_chat_url(30080, lambda: "192.168.252.19"), self.CHAT_URL)
        self.assertEqual(agent.collect_chat_url(8443, lambda: "10.0.0.5"), "http://10.0.0.5:8443")

    def test_reports_nothing_for_an_address_nobody_else_can_reach_or_that_cannot_be_read(self):
        for address in ("127.0.0.1", "0.0.0.0", "169.254.7.7", "not an address", "", "::1"):
            self.assertIsNone(agent.collect_chat_url(30080, lambda a=address: a), address)

        def no_route():
            raise OSError("Network is unreachable")

        self.assertIsNone(agent.collect_chat_url(30080, no_route))

    def test_finds_the_address_without_sending_a_single_packet(self):
        with mock.patch.object(agent.socket, "socket") as make:
            sock = make.return_value.__enter__.return_value
            sock.getsockname.return_value = ("192.168.252.19", 51000)
            self.assertEqual(agent.default_route_address(), "192.168.252.19")
        # A UDP connect only picks the route: nothing is sent, and nothing is read.
        used = {call[0] for call in sock.method_calls}
        self.assertEqual(used, {"connect", "getsockname"})

    def test_the_pods_ssh_host_is_the_same_address_and_follows_the_same_rules(self):
        self.assertEqual(agent.collect_machine_address(lambda: "192.168.252.19"), "192.168.252.19")
        for address in ("127.0.0.1", "0.0.0.0", "169.254.7.7", "not an address"):
            self.assertIsNone(agent.collect_machine_address(lambda a=address: a), address)

    def test_reads_the_real_machine_with_nothing_but_an_address(self):
        url = agent.collect_chat_url(30080)
        self.assertTrue(url is None or re.fullmatch(r"http://\d{1,3}(\.\d{1,3}){3}:30080", url), url)

    def test_the_chat_port_can_be_changed_and_a_bad_one_is_ignored(self):
        env = {"PRIVATE_AI_DASHBOARD_URL": "https://dashboard.example.com"}
        with mock.patch.dict(os.environ, {**env, "PRIVATE_AI_CHAT_PORT": "8443"}):
            self.assertEqual(agent.Config.from_env().chat_port, 8443)
        for bad in ("0", "65536", "http", "-1", ""):
            with mock.patch.dict(os.environ, {**env, "PRIVATE_AI_CHAT_PORT": bad}):
                self.assertEqual(agent.Config.from_env().chat_port, 30080, bad)

    def test_every_status_report_carries_the_address_and_nothing_else_new(self):
        self.seed_reporting()
        with mock.patch.object(agent.Agent, "chat_url", return_value=self.CHAT_URL):
            agent.Agent(self.cfg).report_status("ok")
        body = self.last_status()["body"]
        self.assertEqual(body["chat_url"], self.CHAT_URL)
        self.assertEqual(set(body), set(fixture("status-request-ok-with-chat-url.json")))

    def test_a_report_still_goes_out_when_the_address_cannot_be_found(self):
        self.seed_reporting()
        agent.Agent(self.cfg).report_status("ok")  # setUp: no address
        self.assertNotIn("chat_url", self.last_status()["body"])


class ModeTest(ApplyTestCase):
    """Chat or workspace mode (Contract 2 `mode`): set by the installer, reported in every status."""

    last_status = HardwareTest.last_status

    def workspaces(self):
        self.cfg.mode = "workspaces"
        self.agent = agent.Agent(self.cfg, rand=lambda: 0.0, clock=lambda: self.now[0])

    def test_the_mode_comes_from_the_installer_and_defaults_to_chat(self):
        env = {"PRIVATE_AI_DASHBOARD_URL": "https://dashboard.example.com"}
        with mock.patch.dict(os.environ, {**env, "PRIVATE_AI_MODE": "workspaces"}):
            self.assertEqual(agent.Config.from_env().mode, "workspaces")
        with mock.patch.dict(os.environ, env):
            os.environ.pop("PRIVATE_AI_MODE", None)
            self.assertEqual(agent.Config.from_env().mode, "chat")  # an agent.env from before modes
        with mock.patch.dict(os.environ, {**env, "PRIVATE_AI_MODE": "other"}):
            with self.assertRaises(SystemExit):
                agent.Config.from_env()

    def test_a_chat_installation_reports_chat(self):
        self.agent.report_status("ok")
        self.assertEqual(self.last_status()["body"]["mode"], "chat")

    def test_a_workspace_installation_reports_its_mode_and_no_chat_address(self):
        self.workspaces()
        self.seed_state(4)
        with mock.patch.object(agent.Agent, "chat_url", return_value="http://192.168.252.19:30080"):
            self.agent.report_status("ok")
        self.assertEqual(self.last_status()["body"], fixture("status-request-ok-workspaces.json"))

    def test_a_workspace_installation_reads_the_lockdown_of_the_pods_namespace(self):
        self.workspaces()
        log = self.tmp / "kubectl.log"
        kubectl = self.tmp / "kubectl-log"
        kubectl.write_text(f'#!/bin/sh\necho "$*" >> {log}\n')
        kubectl.chmod(0o755)
        self.cfg.kubectl = str(kubectl)
        self.agent.report_status("ok")
        self.assertEqual(log.read_text(), "-n private-ai-pods get networkpolicy default-deny-egress\n")

    def test_a_workspace_installation_never_runs_the_chat_installer(self):
        self.workspaces()
        self.offer(3, fixture("settings-response.json")["settings"])  # chat settings: refused
        self.assertEqual(self.install_runs(), 0)
        self.assertFalse((self.cfg.etc_dir / "models.values.yaml").exists())
        self.assertIsNone(self.applied())
        self.assertEqual(self.statuses()[-1]["error"]["code"], "invalid_settings")


class WorkspacePodsTest(ApplyTestCase):
    """Workspace mode: each poll keeps the pods as the last version says (pods.py, fake kubectl) and
    reports how each one is (Contract 2 `pods`)."""

    last_status = HardwareTest.last_status

    def setUp(self):
        super().setUp()
        self.use_fake_cluster()
        self.settings = json.loads((CONTRACT / "workspace/valid/example.json").read_text())

    def use_fake_cluster(self):
        """A workspace machine whose cluster is tests/fake-kubectl's folder, and a pinned catalog."""
        self.kube = self.tmp / "kube"
        self.kube.mkdir()
        patcher = mock.patch.dict(os.environ, {"FAKE_KUBE": str(self.kube)})
        patcher.start()
        self.addCleanup(patcher.stop)
        catalog = json.loads((CONTRACT.parent / "dashboard/lib/tool-catalog.data.json").read_text())
        for image in [catalog["base"], catalog["gitRelay"], catalog["previewLogs"], catalog["agentActions"],
                      catalog["mcpRelay"], *catalog["tools"]]:
            image["digest"] = "sha256:" + "ab" * 32
        self.cfg.tool_catalog = self.tmp / "tool-catalog.json"
        self.cfg.tool_catalog.write_text(json.dumps(catalog))
        self.cfg.mode = "workspaces"
        self.cfg.kubectl = str(Path(__file__).resolve().parent / "tests" / "fake-kubectl")
        self.agent = agent.Agent(self.cfg, rand=lambda: 0.0, clock=lambda: self.now[0])

    def cluster(self):
        path = self.kube / "objects.json"
        objects = json.loads(path.read_text()) if path.exists() else []
        return sorted({o["metadata"]["labels"]["podded/pod-id"] for o in objects
                       if "podded/pod-id" in (o["metadata"].get("labels") or {})})

    def relay_pods(self):
        objects = json.loads((self.kube / "objects.json").read_text())
        secret = next(o for o in objects if o["metadata"]["name"] == "git-relay-pods")
        return json.loads(secret["stringData"]["pods.json"])["pods"]

    def nothing_new(self):
        self.dashboard.responses[("GET", "/api/agent/settings")] = (304, None)
        return self.agent.poll_once()

    def reported_extra(self):
        """What a report carries besides the pods and repositories: nothing, in chat-less workspace mode."""
        return {}

    def test_a_new_version_creates_the_pods_and_reports_each_one(self):
        self.offer(4, self.settings)
        self.assertEqual(self.cluster(), ["alice-backend", "bob-data"])
        self.assertEqual(self.applied(), 4)
        self.assertEqual(self.last_status()["body"], {
            **fixture("status-request-ok-workspaces-with-pods.json"),  # every state; the example has two pods
            "selfcheck": fixture("status-request-ok.json")["selfcheck"],  # what the checks just said
            "pods": [{"id": "alice-backend", "state": "creating", "reason": None, "ssh": None},
                     {"id": "bob-data", "state": "stopped", "reason": None, "ssh": None}],
            "repos": [{"url": "https://github.com/acme/api.git", "key_present": True, "access": "ok",
                       "public_key": self.public_key("https://github.com/acme/api.git")},
                      {"url": "https://github.com/acme/shared-lib", "key_present": True, "access": "ok",
                       "public_key": self.public_key("https://github.com/acme/shared-lib")}],
            **self.reported_extra()})
        self.assertEqual(self.install_runs(), 0)

    def public_key(self, url):
        return next(r["public_key"] for r in self.last_status()["body"]["repos"] if r["url"] == url)

    def test_a_repository_without_a_key_gets_one_made_here_and_only_its_public_half_is_reported(self):
        self.offer(4, self.settings)
        report = self.last_status()
        keys = {r["url"]: r["public_key"] for r in report["body"]["repos"]}
        self.assertEqual(len(set(keys.values())), 2)
        self.assertTrue(all(k.startswith("ssh-ed25519 ") for k in keys.values()))
        secret = next(o for o in json.loads((self.kube / "objects.json").read_text())
                      if o["metadata"]["name"] == "git-keys")
        private = base64.b64decode(secret["data"][git_access.key_name("https://github.com/acme/api.git")]).decode()
        self.assertIn("PRIVATE KEY", private)
        # The private half is in the Secret and nowhere else: not in the report, not in the log.
        body = json.dumps(report["body"])
        self.assertNotIn("PRIVATE KEY", body)
        self.assertNotIn(private.splitlines()[1], body + "\n".join(self.logs))
        # Applying again keeps the same key.
        self.offer(5, self.settings)
        self.assertEqual({r["url"]: r["public_key"] for r in self.last_status()["body"]["repos"]}, keys)

    def test_a_host_whose_keys_cannot_be_read_gets_no_key_and_is_tried_again(self):
        (self.tmp / "ssh-keyscan").write_text("#!/bin/sh\nexit 1\n")
        self.offer(4, self.settings)
        self.assertEqual(self.last_status()["body"]["repos"],
                         [{"url": "https://github.com/acme/api.git", "key_present": False, "access": "none"},
                          {"url": "https://github.com/acme/shared-lib", "key_present": False, "access": "none"}])
        self.assertTrue(any("could not read the host keys" in line for line in self.logs))

    def test_the_repository_entries_stay_within_the_contract_shape(self):
        # #196, #197, #198: the agent sends url, key_present and access, and public_key when it made
        # the key. The fixtures show every shape a dashboard may receive.
        self.offer(4, self.settings)
        allowed = {"url", "key_present", "public_key", "access"}
        for entry in (fixture("status-request-ok-workspaces-with-pods.json")["repos"]
                      + fixture("status-request-ok-workspaces-with-repo-access.json")["repos"]
                      + self.last_status()["body"]["repos"]):
            self.assertLessEqual(set(entry), allowed)
            self.assertIn("key_present", entry)
        for entry in self.last_status()["body"]["repos"]:
            self.assertEqual(set(entry), {"url", "key_present", "access", "public_key"})

    # ------------------------------------------------------------------ verify (#198)
    def access(self):
        return {r["url"]: r["access"] for r in self.last_status()["body"]["repos"]}

    def verified(self, url=API_URL):
        """The relay's verify calls so far, for one repository (all of them with None)."""
        log = self.kube / "verify.log"
        lines = log.read_text().splitlines() if log.exists() else []
        return [line for line in lines if url in (None, line)]

    def add_key(self, url=API_URL):
        git_access.GitAccess(self.cfg.kubectl).add_key(
            url, OPENSSH_KEY, ["github.com ssh-ed25519 " + GITHUB_HOST_KEY])

    def keyscan_fails(self):
        (self.tmp / "ssh-keyscan").write_text("#!/bin/sh\nexit 1\n")

    def test_a_repository_without_a_key_reads_none_and_is_not_verified(self):
        self.keyscan_fails()
        self.offer(4, self.settings)
        self.assertEqual(self.access(), {API_URL: "none", SHARED_URL: "none"})
        self.assertEqual(self.verified(), [])

    def test_each_state_the_relay_finds_is_reported(self):
        (self.kube / "verify.json").write_text(json.dumps({API_URL: "unauthorized", SHARED_URL: "unreachable"}))
        self.offer(4, self.settings)
        self.assertEqual(self.access(), {API_URL: "unauthorized", SHARED_URL: "unreachable"})
        (self.kube / "verify.json").write_text(json.dumps({API_URL: "ok"}))
        self.now[0] += 100000
        self.nothing_new()
        self.assertEqual(self.access()[API_URL], "ok")

    def test_a_key_is_verified_once_and_not_on_every_poll(self):
        self.offer(4, self.settings)
        for _ in range(3):
            self.now[0] += 60
            self.nothing_new()
        self.assertEqual(self.verified(), [API_URL])

    def test_a_key_brought_with_git_key_add_is_verified_at_once(self):
        self.keyscan_fails()
        self.offer(4, self.settings)
        self.assertEqual(self.verified(), [])
        self.add_key()
        self.nothing_new()
        self.assertEqual(self.verified(), [API_URL])
        self.assertEqual(self.access()[API_URL], "ok")

    def test_a_replaced_key_is_verified_again(self):
        self.offer(4, self.settings)
        (self.kube / "verify.json").write_text(json.dumps({API_URL: "unauthorized"}))
        self.add_key()  # pasted again, this time the right one
        self.nothing_new()
        self.assertEqual(self.verified(), [API_URL, API_URL])
        self.assertEqual(self.access()[API_URL], "unauthorized")

    def test_a_repository_added_to_a_role_is_verified(self):
        roles = copy.deepcopy(self.settings)
        roles["roles"][0]["repos"] = [r for r in roles["roles"][0]["repos"] if r["url"] == API_URL]
        for role in roles["roles"][1:]:
            role["repos"] = [r for r in role["repos"] if r["url"] == API_URL]
        self.offer(4, roles)
        self.assertEqual(self.verified(None), [API_URL])
        self.offer(5, self.settings)
        self.assertEqual(self.verified(SHARED_URL), [SHARED_URL])  # its key is new; the first is checked again too

    def test_verification_is_repeated_on_a_schedule(self):
        self.offer(4, self.settings)
        self.now[0] += agent.VERIFY_EVERY_SECONDS - 1
        self.nothing_new()
        self.assertEqual(self.verified(), [API_URL])
        self.now[0] += 2
        self.nothing_new()
        self.assertEqual(self.verified(), [API_URL, API_URL])

    def test_a_key_the_relay_cannot_see_yet_is_asked_again_on_the_next_poll(self):
        # The relay reads keys from a mounted Secret, which Kubernetes updates within about a minute:
        # its "none" for a key the agent just wrote is not a verdict on the host.
        (self.kube / "verify.json").write_text(json.dumps({API_URL: "none"}))
        self.offer(4, self.settings)
        self.assertEqual(self.access()[API_URL], "unreachable")
        (self.kube / "verify.json").write_text(json.dumps({API_URL: "ok"}))
        self.now[0] += 60
        self.nothing_new()
        self.assertEqual(self.access()[API_URL], "ok")

    def test_an_unreachable_host_is_tried_again_sooner(self):
        (self.kube / "verify.json").write_text(json.dumps({API_URL: "unreachable"}))
        self.offer(4, self.settings)
        (self.kube / "verify.json").write_text(json.dumps({API_URL: "ok"}))
        self.now[0] += agent.VERIFY_RETRY_SECONDS + 1
        self.nothing_new()
        self.assertEqual(self.access()[API_URL], "ok")

    def test_an_applied_pod_carries_the_egress_proxy_in_its_environment(self):
        # The proxy's objects, the pod's token Secret and the policy to reach it were all applied
        # while the pod itself was never told the proxy existed: it then reaches nothing, and says
        # so only as ECONNREFUSED inside the pod. Asserted here, on what `kubectl apply` received.
        self.offer(4, self.settings)
        objects = json.loads((self.kube / "objects.json").read_text())
        deployment = next(o for o in objects if o["kind"] == "Deployment"
                          and o["metadata"]["name"] == "pod-alice-backend")
        env = deployment["spec"]["template"]["spec"]["containers"][0]["env"]
        # The agent actions collector (#316) is reached directly, never through the proxy.
        for entry in mcp_relay.bypass_proxy(agent_actions.bypass_proxy(agent.egress_proxy_env("alice-backend"))):
            self.assertIn(entry, env)

    def test_the_egress_objects_are_applied_with_the_pods(self):
        # render_egress existed and was never applied, so a pod had no token Secret (it then does
        # not start at all) and no policy to the proxy. Asserted on what the cluster received.
        self.offer(4, self.settings)
        objects = json.loads((self.kube / "objects.json").read_text())
        names = {(o["kind"], o["metadata"]["name"]) for o in objects}
        self.assertIn(("Secret", "pod-alice-backend-proxy"), names)
        self.assertIn(("NetworkPolicy", "pod-alice-backend-egress"), names)
        self.assertIn(("ConfigMap", "egress-proxy-roles"), names)
        self.assertIn(("Secret", "egress-proxy-tokens"), names)

    def test_the_egress_policy_selects_the_pod_it_is_written_for(self):
        # The selector and the pod's own labels were written apart and disagreed: the policy covered
        # nothing, leaving the namespace's default deny. Compared here against the real pod template.
        self.offer(4, self.settings)
        objects = json.loads((self.kube / "objects.json").read_text())
        deployment = next(o for o in objects if o["kind"] == "Deployment"
                          and o["metadata"]["name"] == "pod-alice-backend")
        policy = next(o for o in objects if o["kind"] == "NetworkPolicy"
                      and o["metadata"]["name"] == "pod-alice-backend-egress")
        labels = deployment["spec"]["template"]["metadata"]["labels"]
        selector = policy["spec"]["podSelector"]["matchLabels"]
        self.assertTrue(selector.items() <= labels.items(),
                        f"the policy selects {selector}, the pod carries {labels}")

    def test_every_poll_follows_the_pods_and_reports_only_a_change(self):
        self.offer(4, self.settings)
        self.nothing_new()  # the pods' SSH ports are known from the second poll on
        reports = len(self.statuses())
        self.nothing_new()
        self.assertEqual(len(self.statuses()), reports)  # nothing changed: no report
        (self.kube / "status.json").write_text(json.dumps({"alice-backend": {"available": True}}))
        self.nothing_new()
        self.assertEqual(self.last_status()["body"]["pods"][0]["state"], "ready")

    def test_each_pod_reports_how_to_reach_it_over_ssh(self):
        self.offer(4, self.settings)
        with mock.patch.object(agent.Agent, "ssh_host", return_value="192.168.1.20"):
            self.nothing_new()
        alice, bob = (pod["ssh"] for pod in self.last_status()["body"]["pods"])
        self.assertEqual((alice["host"], alice["port"], bob["port"]), ("192.168.1.20", 30100, 30101))
        self.assertRegex(alice["fingerprint"], r"^SHA256:[A-Za-z0-9+/]{43}$")
        self.assertEqual(set(alice), set(fixture("status-request-ok-workspaces-with-pods.json")["pods"][3]["ssh"]))

    def test_no_ssh_is_reported_while_the_machine_has_no_address_others_can_reach(self):
        self.offer(4, self.settings)
        self.nothing_new()  # setUp: no address
        self.assertEqual([pod["ssh"] for pod in self.last_status()["body"]["pods"]], [None, None])

    def test_a_pod_removed_from_the_settings_is_deleted_and_the_other_kept(self):
        self.offer(4, self.settings)
        self.settings["pods"] = self.settings["pods"][1:]
        self.offer(5, self.settings)
        self.assertEqual(self.cluster(), ["bob-data"])
        self.assertEqual([p["id"] for p in self.last_status()["body"]["pods"]], ["bob-data"])

    def test_the_last_version_survives_a_restart(self):
        self.offer(4, self.settings)
        (self.kube / "objects.json").unlink()  # someone deleted everything by hand
        self.agent = agent.Agent(self.cfg, rand=lambda: 0.0, clock=lambda: self.now[0])
        self.nothing_new()
        self.assertEqual(self.cluster(), ["alice-backend", "bob-data"])

    def test_application_secrets_without_a_value_on_the_machine_route_nothing_through_the_proxy(self):
        # #299: the pods get the placeholders (WorkspaceApplicationSecretsTest), but with no value applied
        # nothing is decrypted: the egress proxy is configured exactly as without them.
        with_secrets = json.loads((CONTRACT / "workspace/valid/application-secrets.json").read_text())
        without = {key: value for key, value in with_secrets.items() if key != "applicationSecrets"}

        def proxy():
            return [o for o in json.loads((self.kube / "objects.json").read_text())
                    if o["metadata"].get("namespace") == "private-ai-egress"]

        self.offer(4, without)
        before = proxy()
        self.offer(5, with_secrets)
        self.assertEqual(self.applied(), 5)
        self.assertEqual(proxy(), before)

    def test_settings_whose_secret_would_widen_a_role_are_refused_and_change_nothing(self):
        with_secrets = json.loads((CONTRACT / "workspace/valid/application-secrets.json").read_text())
        self.offer(4, with_secrets)
        widening = copy.deepcopy(with_secrets)
        widening["applicationSecrets"][0]["boundHosts"].append("files.stripe.com")
        self.offer(5, widening)
        self.assertEqual(self.applied(), 4)
        error = self.statuses()[-1]["error"]
        self.assertEqual(error["code"], "invalid_settings")
        self.assertIn("does not allow files.stripe.com", error["message"])

    def test_invalid_workspace_settings_are_refused_and_change_nothing(self):
        self.offer(4, self.settings)
        bad = dict(self.settings, pods=[dict(self.settings["pods"][0], id="Alice")])
        self.offer(5, bad)
        self.assertEqual(self.applied(), 4)
        error = [s for s in self.statuses() if s["state"] == "error"][-1]["error"]
        self.assertEqual(error["code"], "invalid_settings")
        self.assertEqual(self.cluster(), ["alice-backend", "bob-data"])

    def test_an_unreachable_cluster_is_reported_once_and_retried_on_every_poll(self):
        (self.kube / "down").touch()
        self.offer(4, self.settings)
        self.nothing_new()
        errors = [s for s in self.statuses() if s["state"] == "error"]
        self.assertEqual([e["error"]["code"] for e in errors], ["kubectl_failed"])
        (self.kube / "down").unlink()
        self.nothing_new()
        self.assertEqual(self.cluster(), ["alice-backend", "bob-data"])
        self.assertEqual(self.last_status()["body"]["state"], "ok")

    def test_an_unreadable_tool_catalog_is_an_error_not_a_crash(self):
        self.cfg.tool_catalog.unlink()
        self.offer(4, self.settings)
        self.assertEqual(self.last_status()["body"]["error"]["code"], "tool_catalog_unreadable")
        self.assertEqual(self.cluster(), [])

    def test_the_git_relay_follows_the_pods_and_forgets_a_deleted_one(self):
        self.offer(4, self.settings)
        self.assertEqual(sorted(self.relay_pods()), ["alice-backend", "bob-data"])
        self.settings["pods"] = self.settings["pods"][1:]
        self.offer(5, self.settings)
        self.assertEqual(sorted(self.relay_pods()), ["bob-data"])

    def test_the_relay_forgets_a_deleted_pod_before_its_objects_go(self):
        self.offer(4, self.settings)
        (self.kube / "calls.log").unlink()
        self.settings["pods"] = self.settings["pods"][1:]
        self.offer(5, self.settings)
        calls = (self.kube / "calls.log").read_text().splitlines()
        self.assertLess(calls.index("apply Secret/git-relay-pods"),
                        next(i for i, c in enumerate(calls) if c.startswith("delete") and "alice-backend" in c))

    def collector_objects(self):
        objects = json.loads((self.kube / "objects.json").read_text())
        return {o["metadata"]["name"]: o for o in objects if o["metadata"].get("namespace") == "private-ai-actions"}

    def test_the_agent_actions_collector_follows_the_pods_and_forgets_a_deleted_one(self):
        self.offer(4, self.settings)
        objects = self.collector_objects()
        self.assertEqual(sorted(objects), ["agent-actions", "agent-actions-pods"])
        self.assertIn("pod-agent-actions:", objects["agent-actions"]["spec"]["template"]["spec"]["containers"][0]["image"])
        pods = json.loads(objects["agent-actions-pods"]["stringData"]["pods.json"])["pods"]
        self.assertEqual(sorted(pods), ["alice-backend", "bob-data"])
        self.settings["pods"] = self.settings["pods"][1:]
        self.offer(5, self.settings)
        pods = json.loads(self.collector_objects()["agent-actions-pods"]["stringData"]["pods.json"])["pods"]
        self.assertEqual(sorted(pods), ["bob-data"])

    def test_the_collector_knows_a_pod_before_the_pod_starts(self):
        self.offer(4, self.settings)
        calls = (self.kube / "calls.log").read_text().splitlines()
        self.assertLess(calls.index("apply Secret/agent-actions-pods"), calls.index("apply Deployment/pod-alice-backend"))

    def test_a_collector_that_cannot_be_applied_leaves_the_pods_running(self):
        # The pods matter more than their records: the collector is tried again on the next poll.
        (self.kube / "refuse-actions").touch()
        self.offer(4, self.settings)
        self.assertEqual(self.cluster(), ["alice-backend", "bob-data"])
        self.assertEqual(self.last_status()["body"]["state"], "ok")
        (self.kube / "refuse-actions").unlink()
        self.nothing_new()
        self.assertIn("agent-actions-pods", self.collector_objects())

    def mcp_relay_objects(self):
        objects = json.loads((self.kube / "objects.json").read_text())
        return {o["metadata"]["name"]: o for o in objects if o["metadata"].get("namespace") == "private-ai-mcp"}

    def test_the_mcp_relay_follows_the_pods_and_knows_a_pod_before_it_starts(self):
        self.offer(4, self.settings)
        objects = self.mcp_relay_objects()
        # No role names an MCP server: the relay runs, and calls none (test_mcp_tokens.py has the tokens).
        self.assertEqual(sorted(objects), ["mcp-relay", "mcp-relay-pods"])
        self.assertIn("pod-mcp-relay:", objects["mcp-relay"]["spec"]["template"]["spec"]["containers"][0]["image"])
        calls = (self.kube / "calls.log").read_text().splitlines()
        self.assertLess(calls.index("apply Secret/mcp-relay-pods"), calls.index("apply Deployment/pod-alice-backend"))
        self.settings["pods"] = self.settings["pods"][1:]
        self.offer(5, self.settings)
        pods = json.loads(self.mcp_relay_objects()["mcp-relay-pods"]["stringData"]["pods.json"])["pods"]
        self.assertEqual(sorted(pods), ["bob-data"])

    def test_a_relay_that_cannot_be_applied_leaves_the_pods_running(self):
        (self.kube / "refuse-mcp").touch()
        self.offer(4, self.settings)
        self.assertEqual(self.cluster(), ["alice-backend", "bob-data"])
        self.assertEqual(self.last_status()["body"]["state"], "ok")
        (self.kube / "refuse-mcp").unlink()
        self.nothing_new()
        self.assertIn("mcp-relay-pods", self.mcp_relay_objects())

    def test_a_broken_git_relay_is_reported_and_the_pods_still_follow(self):
        (self.kube / "refuse-relay").touch()
        self.offer(4, self.settings)
        self.assertEqual(self.cluster(), ["alice-backend", "bob-data"])
        self.assertEqual(self.last_status()["body"]["error"]["code"], "git_relay_failed")

    def test_a_new_deploy_key_is_reported_on_the_next_poll(self):
        self.offer(4, self.settings)
        git_access.GitAccess(self.cfg.kubectl).add_key(
            "https://github.com/acme/api.git", OPENSSH_KEY, ["github.com ssh-ed25519 " + GITHUB_HOST_KEY])
        self.nothing_new()
        self.assertEqual(self.last_status()["body"]["repos"][0],
                         {"url": "https://github.com/acme/api.git", "key_present": True, "access": "ok"})

    def test_the_pod_key_is_made_once_kept_private_and_survives_a_restart(self):
        self.offer(4, self.settings)
        key_file = self.cfg.etc_dir / "pod-tokens.key"
        self.assertEqual(stat.S_IMODE(key_file.stat().st_mode), 0o600)
        tokens = self.relay_pods()
        self.agent = agent.Agent(self.cfg, rand=lambda: 0.0, clock=lambda: self.now[0])
        self.nothing_new()
        self.assertEqual(self.relay_pods(), tokens)  # a running pod's token keeps working

    def test_a_new_version_runs_the_self_checks_and_reports_what_they_say(self):
        self.offer(4, self.settings)
        # No groups file in workspace mode: the checks read the mode from the installed chart.
        self.assertEqual(self.calls.read_text().splitlines(), ["selfcheck.sh --json"])
        self.assertEqual(self.last_status()["body"]["selfcheck"],
                         fixture("status-request-ok.json")["selfcheck"])

    def test_the_last_result_is_reported_again_until_the_checks_run_anew(self):
        self.offer(4, self.settings)
        self.nothing_new()  # the pods' SSH ports are known now: another report, same result
        self.assertEqual(self.last_status()["body"]["selfcheck"],
                         fixture("status-request-ok.json")["selfcheck"])
        self.assertEqual(self.calls.read_text().count("selfcheck.sh"), 1)

    def test_a_refused_version_runs_no_check(self):
        bad = dict(self.settings, pods=[dict(self.settings["pods"][0], id="Alice")])
        self.offer(4, bad)
        self.assertFalse(self.calls.exists())
        self.assertEqual(self.last_status()["body"]["selfcheck"]["passed"], 0)

    def test_an_unusable_result_is_not_reported_as_the_last_one(self):
        self.offer(4, self.settings)
        self.selfcheck_out.write_text("not json")
        self.offer(5, self.settings)
        self.assertEqual(self.last_status()["body"]["selfcheck"],
                         {"passed": 0, "failed": 0, "skipped": 0, "lockdown_enabled": True, "checks": []})

    def test_a_revoked_agent_leaves_the_pods_as_they_are(self):
        self.offer(4, self.settings)
        self.dashboard.responses[("GET", "/api/agent/settings")] = (401, None)
        self.agent.poll_once()
        (self.kube / "objects.json").unlink()
        self.agent.poll_once()
        self.assertEqual(self.cluster(), [])


class BlockedHostsTest(ApplyTestCase):
    """Hosts the egress proxy refused a pod (#315): the agent counts them from the connections the audit log
    (#154) read from the proxy's log files on each poll, keeps per pod and host how often and when over 7
    days, in a file on the machine, and reports them (Contract 2 `blocked`). Host names, pod ids, counts and
    times only."""

    last_status = HardwareTest.last_status
    use_fake_cluster = WorkspacePodsTest.use_fake_cluster
    nothing_new = WorkspacePodsTest.nothing_new
    NOW = 1797760800.0  # 2026-12-20T10:00:00Z
    PROXY = "private-ai-egress_egress-proxy-7d9f-abcde_0b1c"

    def setUp(self):
        super().setUp()
        self.use_fake_cluster()
        self.now = [self.NOW]
        self.settings = json.loads((CONTRACT / "workspace/valid/example.json").read_text())

    def proxy_logs(self, *lines, log="0.log"):
        """Lines of the proxy's log (ADR 6 §6), in the kubelet's file of its container, each after the
        kubelet's own time."""
        folder = self.cfg.pod_logs / self.PROXY / "squid"
        folder.mkdir(parents=True, exist_ok=True)
        with open(folder / log, "a") as handle:
            for line in lines:
                handle.write(f"{line[:19]}.{len(line):09d}Z stdout F {line}\n")

    def refused(self, when, pod, host, port=443, status="TCP_DENIED/403"):
        return f"{when} pod={pod} client=10.42.0.15 CONNECT {host}:{port} {status}"

    def blocked(self):
        return self.last_status()["body"].get("blocked")

    def test_each_host_a_pod_was_refused_is_reported_with_how_often_and_when(self):
        self.proxy_logs(
            self.refused("2026-12-18T14:02:10Z", "bob-data", "conda.anaconda.org"),
            self.refused("2026-12-19T08:00:00Z", "alice-backend", "crates.io"),
            # What reaches its host, or is not a host the role could allow, is not a request.
            "2026-12-19T08:00:01Z pod=alice-backend client=10.42.0.15 CONNECT github.com:443 TCP_TUNNEL/200",
            self.refused("2026-12-19T08:00:02Z", "alice-backend", "crates.io", port=22),
            self.refused("2026-12-19T08:00:03Z", "alice-backend", "203.0.113.7"),
            "2026-12-19T08:00:04Z pod=alice-backend client=10.42.0.15 GET http://crates.io/ TCP_DENIED/403",
            # No valid credentials: the name is the client's word, not a pod's.
            self.refused("2026-12-19T08:00:05Z", "-", "evil.example.com", status="TCP_DENIED/407"),
            self.refused("2026-12-19T08:00:06Z", "alice-backend", "evil.example.com", status="TCP_DENIED/407"),
            # A pod the settings do not have: the self-check's, or one deleted since.
            self.refused("2026-12-19T08:00:07Z", "egress-proxy-selfcheck", "example.com"),
            self.refused("2026-12-19T09:00:00Z", "alice-backend", "CRATES.IO"),
            *[self.refused(f"2026-12-20T08:{m:02d}:00Z", "bob-data", "conda.anaconda.org") for m in range(40, 46)],
            self.refused("2026-12-20T09:12:41Z", "alice-backend", "pastebin.com"),
            self.refused("2026-12-20T09:30:00Z", "alice-backend", "crates.io"),
            "not a line of the proxy's",
        )
        self.offer(4, self.settings)
        self.assertEqual(self.blocked(), fixture("status-request-ok-workspaces-with-blocked.json")["blocked"])
        body = json.dumps(self.last_status()["body"])
        self.assertNotIn("10.42.0.15", body)
        self.assertNotIn("selfcheck", json.dumps(self.blocked()))

    def test_each_line_is_counted_once_and_later_ones_add_up(self):
        self.proxy_logs(self.refused("2026-12-20T09:00:00Z", "alice-backend", "crates.io"))
        self.offer(4, self.settings)
        self.nothing_new()
        self.assertEqual(self.blocked(), [{"pod": "alice-backend", "host": "crates.io", "count": 1,
                                           "first": "2026-12-20T09:00:00Z", "last": "2026-12-20T09:00:00Z"}])
        # A line of the same second written after the last read is new.
        self.proxy_logs(self.refused("2026-12-20T09:00:00Z", "alice-backend", "static.crates.io"),
                        self.refused("2026-12-20T09:05:00Z", "alice-backend", "crates.io"))
        self.nothing_new()
        self.assertEqual(self.blocked(), [
            {"pod": "alice-backend", "host": "crates.io", "count": 2,
             "first": "2026-12-20T09:00:00Z", "last": "2026-12-20T09:05:00Z"},
            {"pod": "alice-backend", "host": "static.crates.io", "count": 1,
             "first": "2026-12-20T09:00:00Z", "last": "2026-12-20T09:00:00Z"}])
        self.proxy_logs("2026-12-20T09:07:00Z pod=alice-backend client=10.42.0.15 CONNECT github.com:443 TCP_TUNNEL/200")
        self.nothing_new()
        self.nothing_new()
        self.assertEqual(self.blocked()[0]["count"], 2)

    def test_what_was_refused_is_kept_across_a_restart_and_forgotten_after_7_days(self):
        self.proxy_logs(self.refused("2026-12-20T09:00:00Z", "alice-backend", "crates.io"))
        self.offer(4, self.settings)
        reported = self.blocked()
        # A new agent (the service restarted): the file says what was refused and where the log was read.
        self.agent = agent.Agent(self.cfg, rand=lambda: 0.0, clock=lambda: self.now[0])
        self.nothing_new()
        self.assertEqual(self.blocked(), reported)
        self.assertEqual(oct((self.cfg.state_path.parent / "blocked-hosts.json").stat().st_mode & 0o777), "0o600")
        self.now[0] += 7 * 24 * 3600 + 3600
        self.nothing_new()
        self.assertEqual(self.blocked(), [])

    def test_what_the_proxy_logged_before_it_restarted_is_counted_once(self):
        self.proxy_logs(self.refused("2026-12-20T09:00:00Z", "alice-backend", "crates.io"))
        self.offer(4, self.settings)
        # The container restarts in place: its log so far stays, with a line written after the last read;
        # the new container logs in a file of its own.
        self.proxy_logs(self.refused("2026-12-20T09:01:00Z", "alice-backend", "crates.io"))
        self.proxy_logs(self.refused("2026-12-20T09:03:00Z", "alice-backend", "crates.io"), log="1.log")
        self.nothing_new()
        self.assertEqual(self.blocked(), [{"pod": "alice-backend", "host": "crates.io", "count": 3,
                                           "first": "2026-12-20T09:00:00Z", "last": "2026-12-20T09:03:00Z"}])

    def test_a_log_gone_keeps_what_was_kept_and_nothing_is_said_before_the_first_read(self):
        self.offer(4, self.settings)  # no proxy running yet
        self.assertNotIn("blocked", self.last_status()["body"])
        self.proxy_logs(self.refused("2026-12-20T09:00:00Z", "alice-backend", "crates.io"))
        self.nothing_new()
        reported = self.blocked()
        self.assertEqual(len(reported), 1)
        shutil.rmtree(self.cfg.pod_logs / self.PROXY)
        self.nothing_new()
        self.assertEqual(self.blocked(), reported)

    def test_refusals_counted_before_the_audit_log_are_not_counted_again(self):
        """An agent from before #154, updated in place: it counted from `kubectl logs` up to `read_until`,
        and the audit log reads the proxy's files from their start."""
        (self.cfg.state_path.parent).mkdir(parents=True, exist_ok=True)
        (self.cfg.state_path.parent / "blocked-hosts.json").write_text(json.dumps({
            "read_until": "2026-12-20T09:00:00.000000062Z",
            "entries": [{"pod": "alice-backend", "host": "crates.io", "count": 1,
                         "first": "2026-12-20T09:00:00Z", "last": "2026-12-20T09:00:00Z"}]}))
        self.agent = agent.Agent(self.cfg, rand=lambda: 0.0, clock=lambda: self.now[0])
        self.proxy_logs(self.refused("2026-12-20T09:00:00Z", "alice-backend", "crates.io"),
                        self.refused("2026-12-20T09:05:00Z", "alice-backend", "crates.io"))
        self.offer(4, self.settings)
        self.assertEqual(self.blocked(), [{"pod": "alice-backend", "host": "crates.io", "count": 2,
                                           "first": "2026-12-20T09:00:00Z", "last": "2026-12-20T09:05:00Z"}])

    def test_a_pod_trying_hosts_in_a_loop_gets_the_most_recent_reported(self):
        self.proxy_logs(*[self.refused(f"2026-12-20T09:{i // 60:02d}:{i % 60:02d}Z", "alice-backend",
                                       f"h{i}.example.com") for i in range(350)])
        self.offer(4, self.settings)
        hosts = {entry["host"] for entry in self.blocked()}
        self.assertEqual(len(hosts), 300)
        self.assertIn("h349.example.com", hosts)
        self.assertNotIn("h49.example.com", hosts)


class MachineAuditLogTest(ApplyTestCase):
    """The machine's audit log (#154): on each poll the agent records what the egress proxy and the git
    relay logged (read from the kubelet's files) and what happened to each pod, in a root-only folder."""

    last_status = HardwareTest.last_status
    use_fake_cluster = WorkspacePodsTest.use_fake_cluster
    nothing_new = WorkspacePodsTest.nothing_new

    def setUp(self):
        super().setUp()
        self.use_fake_cluster()
        self.now = [1798538400.0]  # 2026-12-29T10:00:00Z
        self.agent = agent.Agent(self.cfg, rand=lambda: 0.0, clock=lambda: self.now[0])
        self.settings = json.loads((CONTRACT / "workspace/valid/example.json").read_text())

    def records(self, kind=None):
        found = [json.loads(line) for path in sorted(self.cfg.audit_dir.glob("*.jsonl"))
                 for line in path.read_text().splitlines()]
        return [r for r in found if kind is None or r["kind"] == kind]

    def container_log(self, folder, container, time, text):
        path = self.cfg.pod_logs / folder / container
        path.mkdir(parents=True, exist_ok=True)
        with open(path / "0.log", "a") as handle:
            handle.write(f"{time} stdout F {text}\n")

    def test_each_pod_is_recorded_as_it_is_created_started_stopped_and_deleted_with_role_and_version(self):
        self.offer(4, self.settings)
        (self.kube / "status.json").write_text(json.dumps({"alice-backend": {"available": True}}))
        self.nothing_new()
        self.nothing_new()
        without_bob = copy.deepcopy(self.settings)
        without_bob["pods"] = [p for p in without_bob["pods"] if p["id"] != "bob-data"]
        self.offer(5, without_bob)
        self.assertEqual([{k: v for k, v in r.items() if k != "time"} for r in self.records("pod")], [
            {"kind": "pod", "pod": "alice-backend", "event": "created", "role": "backend", "version": 4},
            {"kind": "pod", "pod": "bob-data", "event": "created", "role": "data", "version": 4},
            {"kind": "pod", "pod": "bob-data", "event": "stopped", "role": "data", "version": 4},
            {"kind": "pod", "pod": "alice-backend", "event": "started", "role": "backend", "version": 4},
            {"kind": "pod", "pod": "bob-data", "event": "deleted", "role": "data", "version": 5},
        ])
        self.assertEqual(self.records("pod")[0]["time"], "2026-12-29T10:00:00.000000Z")
        self.assertEqual(oct(self.cfg.audit_dir.stat().st_mode & 0o777), "0o700")

    def test_the_proxy_and_the_relay_are_recorded_even_with_a_revoked_key(self):
        self.offer(4, self.settings)
        self.container_log("private-ai-egress_egress-proxy-1_u1", "squid", "2026-12-29T09:00:00.5Z",
                           "2026-12-29T09:00:00Z pod=alice-backend client=10.42.0.15 CONNECT github.com:443 TCP_TUNNEL/200")
        self.container_log("private-ai-git_git-relay-1_u2", "relay", "2026-12-29T09:00:01.5Z",
                           "2026-12-29 09:00:01,500 pod=alice-backend repo=https://github.com/acme/api.git "
                           "git-receive-pack allowed")
        self.dashboard.responses[("GET", "/api/agent/settings")] = (401, None)
        self.agent.poll_once()
        self.assertEqual([(r["kind"], r["pod"], r["outcome"]) for r in self.records() if r["kind"] != "pod"],
                         [("connection", "alice-backend", "allowed"), ("git", "alice-backend", "allowed")])

    def test_the_retention_is_set_in_agent_env_and_a_wrong_one_stops_the_agent(self):
        env = {"PRIVATE_AI_DASHBOARD_URL": "https://dashboard.example.com"}
        with mock.patch.dict(os.environ, env, clear=True):
            self.assertEqual(agent.Config.from_env().audit_retention_days, 90)
        with mock.patch.dict(os.environ, {**env, "PRIVATE_AI_AUDIT_RETENTION_DAYS": "30"}, clear=True):
            self.assertEqual(agent.Config.from_env().audit_retention_days, 30)
        for wrong in ("0", "30d", "-1", "3651"):
            with mock.patch.dict(os.environ, {**env, "PRIVATE_AI_AUDIT_RETENTION_DAYS": wrong}, clear=True), \
                    self.assertRaises(SystemExit):
                agent.Config.from_env()

    def test_days_past_the_retention_limit_are_deleted(self):
        self.cfg.audit_dir.mkdir(parents=True)
        (self.cfg.audit_dir / "2026-09-01.jsonl").write_text("")
        self.nothing_new()
        self.assertFalse((self.cfg.audit_dir / "2026-09-01.jsonl").exists())


class AgentActionsTest(ApplyTestCase):
    """Agent actions (#316): each tool call a pod's AI agent reported to the collector is in the machine's
    audit log, and the status report carries, per pod, how many over 7 days and when the last one was, with
    its tool. Never the command or the path: those stay on the machine."""

    last_status = HardwareTest.last_status
    use_fake_cluster = WorkspacePodsTest.use_fake_cluster
    nothing_new = WorkspacePodsTest.nothing_new
    container_log = MachineAuditLogTest.container_log
    records = MachineAuditLogTest.records

    def setUp(self):
        super().setUp()
        self.use_fake_cluster()
        self.now = [1798538400.0]  # 2026-12-29T10:00:00Z
        self.agent = agent.Agent(self.cfg, rand=lambda: 0.0, clock=lambda: self.now[0])
        self.settings = json.loads((CONTRACT / "workspace/valid/example.json").read_text())

    def action(self, time, pod, tool, **fields):
        self.container_log("private-ai-actions_agent-actions-1_u3", "collector", time,
                           f"action pod={pod} " + json.dumps({"agent": "claude-code", "tool": tool, **fields}))

    def reported(self):
        return {pod["id"]: pod.get("actions") for pod in self.last_status()["body"]["pods"]}

    def test_each_tool_call_is_recorded_and_counted_per_pod_with_the_last_one(self):
        self.offer(4, self.settings)
        self.action("2026-12-29T09:00:00.5Z", "alice-backend", "Bash", command="npm test")
        self.action("2026-12-29T09:00:01.5Z", "alice-backend", "Write", path="/home/dev/app/a.ts")
        self.nothing_new()
        self.assertEqual([(r["pod"], r["tool"]) for r in self.records("action")],
                         [("alice-backend", "Bash"), ("alice-backend", "Write")])
        self.assertEqual(self.reported(), {
            # The shape the dashboard accepts (Contract 2 pod `actions`).
            "alice-backend": fixture("status-request-ok-workspaces-with-actions.json")["pods"][3]["actions"],
            "bob-data": None})
        # What the agent ran and which file it wrote stay on the machine.
        body = json.dumps(self.last_status()["body"])
        self.assertNotIn("npm test", body)
        self.assertNotIn("/home/dev/app/a.ts", body)

    def test_the_count_covers_the_last_seven_days_and_survives_a_restart(self):
        self.offer(4, self.settings)
        self.action("2026-12-22T09:00:00.5Z", "alice-backend", "Bash", command="ls")  # 7 days ago: gone
        self.action("2026-12-23T09:00:00.5Z", "alice-backend", "Bash", command="ls")
        self.action("2026-12-28T09:00:00.5Z", "alice-backend", "Edit", path="/home/dev/a")
        self.nothing_new()
        self.assertEqual(self.reported()["alice-backend"]["count"], 2)
        self.agent = agent.Agent(self.cfg, rand=lambda: 0.0, clock=lambda: self.now[0])
        self.now[0] += 2 * 86400  # 2026-12-31: the 23rd is gone too
        self.nothing_new()
        self.assertEqual(self.reported()["alice-backend"], {"count": 1, "last": "2026-12-28T09:00:00Z", "tool": "Edit"})
        self.now[0] += 7 * 86400
        self.nothing_new()
        self.assertIsNone(self.reported()["alice-backend"])

    def test_a_new_action_is_reported_on_the_next_poll(self):
        self.offer(4, self.settings)
        def reports():
            return len([r for r in self.dashboard.requests if r["path"] == "/api/agent/status"])
        before = reports()
        self.nothing_new()
        self.assertEqual(reports(), before)  # nothing changed: no report
        self.action("2026-12-29T09:30:00.5Z", "bob-data", "Bash", command="make")
        self.nothing_new()
        self.assertEqual(self.reported()["bob-data"], {"count": 1, "last": "2026-12-29T09:30:00Z", "tool": "Bash"})


class McpCallsTest(ApplyTestCase):
    """MCP tool calls (#349): each call a pod's AI agent made through the MCP relay is in the machine's audit
    log, and the status report carries, per pod, how many over 7 days, how many of them blocked, and when the
    last one was, with its server and tool. Never an argument or a result: the relay logs neither."""

    last_status = HardwareTest.last_status
    use_fake_cluster = WorkspacePodsTest.use_fake_cluster
    nothing_new = WorkspacePodsTest.nothing_new
    container_log = MachineAuditLogTest.container_log
    records = MachineAuditLogTest.records

    def setUp(self):
        super().setUp()
        self.use_fake_cluster()
        self.now = [1798538400.0]  # 2026-12-29T10:00:00Z
        self.agent = agent.Agent(self.cfg, rand=lambda: 0.0, clock=lambda: self.now[0])
        self.settings = json.loads((CONTRACT / "workspace/valid/example.json").read_text())

    def call(self, time, pod, tool, outcome="allowed", status="200"):
        self.container_log("private-ai-mcp_mcp-relay-1_u4", "relay", time,
                           f"call pod={pod} server=linear tool={tool} outcome={outcome} status={status}")

    def reported(self):
        return {pod["id"]: pod.get("mcp") for pod in self.last_status()["body"]["pods"]}

    def test_each_call_is_recorded_and_counted_per_pod_with_the_blocked_ones_and_the_last_one(self):
        self.offer(4, self.settings)
        self.call("2026-12-29T09:00:00.5Z", "alice-backend", "list_issues")
        self.call("2026-12-29T09:00:01.5Z", "alice-backend", "list_issues", "failed", "401")
        self.call("2026-12-29T09:00:02.5Z", "alice-backend", "list_issues", "no_token", "-")
        self.call("2026-12-29T09:00:03.5Z", "alice-backend", "delete_issue", "blocked", "-")
        self.nothing_new()
        self.assertEqual([(r["pod"], r["server"], r["tool"], r["outcome"], r["status"]) for r in self.records("mcp")], [
            ("alice-backend", "linear", "list_issues", "allowed", 200),
            ("alice-backend", "linear", "list_issues", "failed", 401),
            ("alice-backend", "linear", "list_issues", "no_token", None),
            ("alice-backend", "linear", "delete_issue", "blocked", None)])
        self.assertEqual(self.reported(), {
            # The shape the dashboard accepts (Contract 2 pod `mcp`).
            "alice-backend": fixture("status-request-ok-workspaces-with-mcp-calls.json")["pods"][3]["mcp"],
            "bob-data": None})

    def test_the_counts_cover_the_last_seven_days_and_survive_a_restart(self):
        self.offer(4, self.settings)
        self.call("2026-12-22T09:00:00.5Z", "alice-backend", "delete_issue", "blocked", "-")  # 7 days ago: gone
        self.call("2026-12-23T09:00:00.5Z", "alice-backend", "delete_issue", "blocked", "-")
        self.call("2026-12-28T09:00:00.5Z", "alice-backend", "list_issues")
        self.nothing_new()
        self.assertEqual(self.reported()["alice-backend"], {"count": 2, "blocked": 1, "last": "2026-12-28T09:00:00Z",
                                                            "server": "linear", "tool": "list_issues"})
        self.agent = agent.Agent(self.cfg, rand=lambda: 0.0, clock=lambda: self.now[0])
        self.now[0] += 2 * 86400  # 2026-12-31: the 23rd is gone too
        self.nothing_new()
        self.assertEqual(self.reported()["alice-backend"], {"count": 1, "blocked": 0, "last": "2026-12-28T09:00:00Z",
                                                            "server": "linear", "tool": "list_issues"})
        self.now[0] += 7 * 86400
        self.nothing_new()
        self.assertIsNone(self.reported()["alice-backend"])

    def test_counts_kept_that_are_not_what_the_agent_writes_are_not_reported(self):
        self.cfg.state_path.parent.mkdir(parents=True, exist_ok=True)
        (self.cfg.state_path.parent / "mcp-calls.json").write_text(json.dumps({"pods": {
            "alice-backend": {"days": {"zzzz": [1, 5]}, "last": "garbage", "server": "linear", "tool": None},
            "bob-data": {"days": {"2026-12-29": [1, 0]}, "last": "soon", "server": "linear", "tool": None}}}))
        self.agent = agent.Agent(self.cfg, rand=lambda: 0.0, clock=lambda: self.now[0])
        self.offer(4, self.settings)
        self.call("2026-12-29T09:00:00.5Z", "alice-backend", "list_issues")
        self.nothing_new()
        self.assertEqual(self.reported(), {
            "alice-backend": {"count": 1, "blocked": 0, "last": "2026-12-29T09:00:00Z", "server": "linear",
                              "tool": "list_issues"},
            "bob-data": None})

    def test_a_new_call_is_reported_on_the_next_poll_beside_the_pods_agent_actions(self):
        self.offer(4, self.settings)
        self.container_log("private-ai-actions_agent-actions-1_u3", "collector", "2026-12-29T09:30:00.5Z",
                           'action pod=bob-data {"agent": "claude-code", "tool": "mcp__podded__linear__list_issues"}')
        self.call("2026-12-29T09:30:00.6Z", "bob-data", "list_issues")
        self.nothing_new()
        bob = next(pod for pod in self.last_status()["body"]["pods"] if pod["id"] == "bob-data")
        self.assertEqual(bob["mcp"], {"count": 1, "blocked": 0, "last": "2026-12-29T09:30:00Z", "server": "linear",
                                      "tool": "list_issues"})
        self.assertEqual(bob["actions"]["count"], 1)


class WorkspacePreviewsTest(ApplyTestCase):
    """Previews (#237): each poll asks for the wanted previews (Contract 2, GET /api/agent/previews),
    gives the relay and the proxy their entries, runs them (previews.py, fake kubectl) and reports them."""

    last_status = HardwareTest.last_status
    relay_pods = WorkspacePodsTest.relay_pods
    nothing_new = WorkspacePodsTest.nothing_new
    use_fake_cluster = WorkspacePodsTest.use_fake_cluster

    def setUp(self):
        super().setUp()
        self.use_fake_cluster()
        self.settings = json.loads((CONTRACT / "workspace/valid/previews.json").read_text())
        self.wanted = fixture("previews-response.json")

    def previews_answer(self, status, body=None):
        self.dashboard.responses[("GET", "/api/agent/previews")] = (status, body)

    def preview_ids(self):
        path = self.kube / "objects.json"
        objects = json.loads(path.read_text()) if path.exists() else []
        return sorted({o["metadata"]["labels"]["podded/preview-id"] for o in objects
                       if "podded/preview-id" in (o["metadata"].get("labels") or {})})

    def role_file(self, alias):
        objects = json.loads((self.kube / "objects.json").read_text())
        return next(o for o in objects if o["metadata"]["name"] == "egress-proxy-roles")["data"][f"{alias}.conf"]

    def test_wanted_previews_run_with_their_relay_and_proxy_entries_and_are_reported(self):
        self.previews_answer(200, self.wanted)
        self.offer(4, self.settings)
        self.assertEqual(self.preview_ids(), ["pv3k9q2m7x0a"])  # one starts at a time
        self.assertEqual(self.relay_pods()["pv.3k9q2m7x0a"]["repos"], {API_URL: "read"})
        self.assertEqual(self.relay_pods()["pv.0b1c2d3e4f"]["repos"], {"https://github.com/acme/web.git": "read"})
        self.assertIn("proxy_auth pv.3k9q2m7x0a\n", self.role_file("backend"))
        self.assertIn("proxy_auth pv.0b1c2d3e4f\n", self.role_file("web"))
        self.assertEqual(self.last_status()["body"]["previews"], [
            {"id": "pv3k9q2m7x0a", "generation": 3, "state": "starting", "reason": "tunnel_missing"},
            {"id": "pv0b1c2d3e4f", "generation": 1, "state": "starting", "reason": "tunnel_missing"}])

    def test_no_variable_a_preview_gets_could_be_an_application_secret_s_name(self):
        # As for the pods (WorkspaceGatewayTest): a secret never replaces a variable Podded sets.
        self.previews_answer(200, self.wanted)
        self.offer(4, self.settings)
        self.assertEqual(self.preview_ids(), ["pv3k9q2m7x0a"])
        self.assertEqual(names_a_secret_could_take(self.kube), set())

    def test_unknown_is_not_none(self):
        self.previews_answer(200, self.wanted)
        self.offer(4, self.settings)
        for status, body in ((404, None), (500, None), (200, {"previews": [{"id": "garbage"}]}), (204, None)):
            with self.subTest(status=status, body=body):
                self.previews_answer(status, body)
                self.nothing_new()
                self.assertEqual(self.preview_ids(), ["pv3k9q2m7x0a"])
                self.assertIn("pv.3k9q2m7x0a", self.relay_pods())
        # An agent that restarts while the dashboard fails keeps the list it last had.
        self.agent = agent.Agent(self.cfg, rand=lambda: 0.0, clock=lambda: self.now[0])
        self.nothing_new()
        self.assertEqual(self.preview_ids(), ["pv3k9q2m7x0a"])
        self.assertIn("pv.3k9q2m7x0a", self.relay_pods())
        # Only an empty list removes them: relay and proxy entries first, then the objects.
        self.previews_answer(200, {"previews": []})
        (self.kube / "argv.log").unlink()
        self.nothing_new()
        self.assertEqual(self.preview_ids(), [])
        self.assertNotIn("pv.3k9q2m7x0a", self.relay_pods())
        self.assertNotIn("pv.", self.role_file("backend"))
        calls = [json.loads(line) for line in (self.kube / "argv.log").read_text().splitlines()]
        changes = [c for c in calls if c[2] in ("apply", "delete")]
        self.assertEqual(changes[-1][2], "delete")
        self.assertEqual(self.last_status()["body"]["previews"], [])

    def test_a_dashboard_without_previews_sends_no_previews_and_makes_none(self):
        self.previews_answer(404)
        self.offer(4, self.settings)
        self.assertNotIn("previews", self.last_status()["body"])
        self.assertEqual(self.preview_ids(), [])

    def test_a_change_of_state_is_reported_and_no_change_is_not(self):
        self.previews_answer(200, self.wanted)
        self.offer(4, self.settings)
        sent = len(self.statuses())
        self.nothing_new()
        self.assertEqual(len(self.statuses()), sent)
        (self.kube / "status.json").write_text(json.dumps({"pv3k9q2m7x0a": {"pod": {"initContainerStatuses": [
            {"name": "checkout", "state": {"terminated": {"exitCode": 1, "message": '{"reason": "no_config"}'}}}]}}}))
        self.nothing_new()
        self.assertEqual(self.last_status()["body"]["previews"][0],
                         {"id": "pv3k9q2m7x0a", "generation": 3, "state": "failed", "reason": "no_config"})


class GitKeyCommandTest(unittest.TestCase):
    """`private_ai_agent.py git-key add|remove|list`: deploy keys supplied on the server (ADR 8)."""

    URL = "https://github.com/acme/api.git"

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.kube = self.tmp / "kube"
        self.kube.mkdir()
        keyscan = self.tmp / "ssh-keyscan"
        keyscan.write_text(f'#!/bin/sh\necho "# $*" >> {self.tmp}/keyscan.log\n'
                           f'echo "github.com ssh-ed25519 {GITHUB_HOST_KEY}"\n')
        keyscan.chmod(0o755)
        patcher = mock.patch.dict(os.environ, {
            "FAKE_KUBE": str(self.kube), "PRIVATE_AI_SSH_KEYSCAN": str(keyscan),
            "PRIVATE_AI_KUBECTL": str(Path(__file__).resolve().parent / "tests" / "fake-kubectl")})
        patcher.start()
        self.addCleanup(patcher.stop)
        os.environ.pop("PRIVATE_AI_DASHBOARD_URL", None)  # not needed to manage keys

    def git_key(self, *args, stdin=""):
        out, err = io.StringIO(), io.StringIO()
        with mock.patch("sys.stdin", io.StringIO(stdin)), redirect_stdout(out), redirect_stderr(err):
            code = agent.main(["git-key", *args])
        return code, out.getvalue(), err.getvalue()

    def test_add_reads_the_key_on_stdin_and_shows_the_hosts_fingerprints_to_compare(self):
        code, out, err = self.git_key("add", self.URL, stdin=OPENSSH_KEY)
        self.assertEqual(code, 0, err)
        self.assertIn("SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU", out)
        self.assertNotIn("PRIVATE KEY", out + err)
        self.assertIn("github.com", (self.tmp / "keyscan.log").read_text())
        self.assertEqual(self.git_key("list")[1], f"{self.URL}\n")

    def test_add_takes_the_host_keys_from_a_file_instead(self):
        known_hosts = self.tmp / "known_hosts"
        known_hosts.write_text(f"github.com ssh-ed25519 {GITHUB_HOST_KEY}\n")
        code, _, err = self.git_key("add", self.URL, "--known-hosts", str(known_hosts), stdin=OPENSSH_KEY)
        self.assertEqual(code, 0, err)
        self.assertFalse((self.tmp / "keyscan.log").exists())

    def test_generate_makes_the_pair_here_and_prints_only_the_public_half(self):
        code, out, err = self.git_key("generate", self.URL)
        self.assertEqual(code, 0, err)
        public = next(l for l in out.splitlines() if l.startswith("ssh-ed25519 "))
        self.assertNotIn("PRIVATE KEY", out + err)
        self.assertEqual(self.git_key("list")[1], f"{self.URL}\n")
        # Asking again keeps the first key and shows the same public half.
        code, again, _ = self.git_key("generate", self.URL)
        self.assertEqual(code, 0)
        self.assertIn(public, again.splitlines())
        self.assertIn("kept", again)

    def test_generate_replaces_a_key_only_when_asked(self):
        public = next(l for l in self.git_key("generate", self.URL)[1].splitlines() if l.startswith("ssh-"))
        replaced = next(l for l in self.git_key("generate", self.URL, "--replace")[1].splitlines()
                        if l.startswith("ssh-"))
        self.assertNotEqual(public, replaced)

    def test_generate_leaves_a_key_added_by_hand_in_place(self):
        self.git_key("add", self.URL, stdin=OPENSSH_KEY)
        code, out, _ = self.git_key("generate", self.URL)
        self.assertEqual(code, 0)
        self.assertNotIn("ssh-ed25519 ", out)
        self.assertEqual(self.git_key("list")[1], f"{self.URL}\n")

    def test_remove_forgets_the_key(self):
        self.git_key("add", self.URL, stdin=OPENSSH_KEY)
        self.assertEqual(self.git_key("remove", self.URL)[0], 0)
        self.assertEqual(self.git_key("list")[1], "")
        code, _, err = self.git_key("remove", self.URL)
        self.assertEqual(code, 1)
        self.assertIn("no deploy key", err)

    def test_a_public_key_by_mistake_is_refused_with_a_reason(self):
        code, _, err = self.git_key("add", self.URL, stdin="ssh-ed25519 AAAA alice@laptop\n")
        self.assertEqual(code, 1)
        self.assertIn("not an OpenSSH private key", err)
        self.assertFalse((self.kube / "objects.json").exists())


class AuditCommandTest(unittest.TestCase):
    """`audit export`: the machine's audit log (#154) for a period, as JSON lines, for an auditor."""

    def setUp(self):
        self.folder = Path(tempfile.mkdtemp()) / "audit"
        self.folder.mkdir()
        self.addCleanup(shutil.rmtree, self.folder.parent)
        (self.folder / "2026-11-30.jsonl").write_text('{"time": "2026-11-30T23:00:00.000000Z", "kind": "pod"}\n')
        (self.folder / "2026-12-01.jsonl").write_text(
            '{"time": "2026-12-01T10:00:00.000000Z", "kind": "git"}\n'
            '{"time": "2026-12-01T09:00:00.000000Z", "kind": "connection"}\n')
        (self.folder / "2026-12-02.jsonl").write_text('{"time": "2026-12-02T08:00:00.000000Z", "kind": "gap"}\n')

    def run_command(self, *args):
        out, err = io.StringIO(), io.StringIO()
        with redirect_stdout(out), redirect_stderr(err), \
                mock.patch.dict(os.environ, {"PRIVATE_AI_AUDIT_DIR": str(self.folder)}):
            try:
                code = agent.main(["audit", "export", *args])
            except SystemExit as exit_:
                code = exit_.code
        return code, out.getvalue(), err.getvalue()

    def test_a_period_is_printed_as_json_lines_in_time_order(self):
        code, out, _ = self.run_command("--since", "2026-12-01")
        self.assertEqual(code, 0)
        self.assertEqual([json.loads(line)["kind"] for line in out.splitlines()], ["connection", "git", "gap"])
        code, out, _ = self.run_command("--since", "2026-11-30", "--until", "2026-12-01")
        self.assertEqual([json.loads(line)["kind"] for line in out.splitlines()], ["pod", "connection", "git"])

    def test_a_date_that_is_not_one_is_refused(self):
        for args in (["--since", "2026-13-01"], ["--since", "yesterday"], ["--since", "2026-12-02", "--until", "2026-12-01"]):
            code, out, err = self.run_command(*args)
            self.assertNotEqual(code, 0, args)
            self.assertEqual(out, "")

    def test_no_audit_log_says_so(self):
        shutil.rmtree(self.folder)
        code, out, err = self.run_command("--since", "2026-12-01")
        self.assertEqual((code, out), (1, ""))
        self.assertIn("no audit log", err)


class TunnelCommandTest(unittest.TestCase):
    """`private_ai_agent.py tunnel set-token < token`: the Cloudflare tunnel's token for previews
    (#236). Like a deploy key, it goes from stdin to kubectl's stdin and nowhere else."""

    TOKEN = "eyJhIjoiYWNjb3VudCIsInQiOiJ0dW5uZWwiLCJzIjoic2VjcmV0LXNlY3JldC1zZWNyZXQifQ=="

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.kube = self.tmp / "kube"
        self.kube.mkdir()
        patcher = mock.patch.dict(os.environ, {
            "FAKE_KUBE": str(self.kube),
            "PRIVATE_AI_KUBECTL": str(Path(__file__).resolve().parent / "tests" / "fake-kubectl")})
        patcher.start()
        self.addCleanup(patcher.stop)
        os.environ.pop("PRIVATE_AI_DASHBOARD_URL", None)  # not needed to set the token

    def tunnel(self, *args, stdin=""):
        out, err = io.StringIO(), io.StringIO()
        with mock.patch("sys.stdin", io.StringIO(stdin)), redirect_stdout(out), redirect_stderr(err), \
                self.assertNoLogs(level=logging.DEBUG):
            code = agent.main(["tunnel", *args])
        return code, out.getvalue(), err.getvalue()

    def secret(self):
        objects = json.loads((self.kube / "objects.json").read_text())
        return next(o for o in objects if o["kind"] == "Secret" and o["metadata"]["name"] == "cloudflare-tunnel")

    def calls(self):
        return (self.kube / "calls.log").read_text().splitlines()

    def test_the_token_is_read_on_stdin_and_kept_in_the_tunnels_secret(self):
        code, out, err = self.tunnel("set-token", stdin=self.TOKEN + "\n")
        self.assertEqual(code, 0, err)
        secret = self.secret()
        self.assertEqual(secret["metadata"]["namespace"], "private-ai-tunnel")
        self.assertEqual(base64.b64decode(secret["data"]["token"]).decode(), self.TOKEN)
        self.assertIn("saved", out)

    def test_the_token_is_never_in_an_argument_an_output_or_an_annotation(self):
        code, out, err = self.tunnel("set-token", stdin=self.TOKEN)
        self.assertEqual(code, 0, err)
        self.tunnel("set-token", stdin=self.TOKEN)   # the second time replaces it
        self.assertNotIn(self.TOKEN, (self.kube / "argv.log").read_text())
        self.assertNotIn(self.TOKEN, out + err)
        self.assertNotIn("annotations", self.secret()["metadata"])
        # create or replace, never apply: apply would copy the token into an annotation.
        self.assertFalse(any(json.loads(line)[2:3] == ["apply"]
                             for line in (self.kube / "argv.log").read_text().splitlines()))
        self.assertEqual([c for c in self.calls() if "Secret" in c],
                         ["create Secret/cloudflare-tunnel", "replace Secret/cloudflare-tunnel"])

    def test_a_new_token_starts_the_tunnel_and_the_router(self):
        self.tunnel("set-token", stdin=self.TOKEN)
        # The chart's replica counts once the token exists (chart/templates/previews.yaml).
        self.assertIn("scale Deployment/cloudflared 2", self.calls())
        self.assertIn("scale Deployment/preview-router 1", self.calls())

    def test_a_replaced_token_restarts_the_tunnel_which_reads_it_only_when_it_starts(self):
        self.tunnel("set-token", stdin=self.TOKEN)
        self.assertNotIn("restart Deployment/cloudflared", self.calls())
        self.tunnel("set-token", stdin="eyJhIjoibmV3In0=")
        self.assertIn("restart Deployment/cloudflared", self.calls())

    def test_an_empty_token_or_one_with_spaces_is_refused_before_kubectl(self):
        for token in ("", "\n", "two words", "x" * 5000):
            code, _, err = self.tunnel("set-token", stdin=token)
            self.assertEqual(code, 2, token)
            self.assertIn("tunnel token", err)
        self.assertFalse((self.kube / "argv.log").exists())

    def test_a_machine_without_the_tunnels_namespace_says_so(self):
        (self.kube / "no-tunnel-namespace").touch()
        code, _, err = self.tunnel("set-token", stdin=self.TOKEN)
        self.assertEqual(code, 1)
        self.assertIn("private-ai-tunnel", err)
        self.assertNotIn(self.TOKEN, err)
        self.assertFalse((self.kube / "objects.json").exists())


class SecretCommandTest(unittest.TestCase):
    """`private_ai_agent.py secret set|remove|list`: a secret set on the machine (#289, ADR 16 §11). The
    value comes on stdin and stays in /etc/private-ai; WorkspaceGatewayTest has what the agent does
    with it."""

    VALUE = "tok-0123456789abcdef"

    def setUp(self):
        self.etc = Path(tempfile.mkdtemp())
        patcher = mock.patch.dict(os.environ, {"PRIVATE_AI_ETC": str(self.etc)})
        patcher.start()
        self.addCleanup(patcher.stop)

    def secret(self, *args, stdin=""):
        out, err = io.StringIO(), io.StringIO()
        stdin = io.StringIO(stdin) if isinstance(stdin, str) else stdin
        with mock.patch("sys.stdin", stdin), redirect_stdout(out), redirect_stderr(err), \
                self.assertNoLogs(level=logging.DEBUG):
            try:
                code = agent.main(["secret", *args])
            except SystemExit as exit:  # argparse's own refusals
                code = exit.code
        return code, out.getvalue(), err.getvalue()

    def kept(self):
        """Every file under /etc/private-ai, with what it holds."""
        return {str(path.relative_to(self.etc)): path.read_text()
                for path in self.etc.rglob("*") if path.is_file()}

    def test_what_set_refuses_is_refused_before_anything_is_kept(self):
        for args, stdin, why in [
            (["ssh_key", "STRIPE"], self.VALUE, "provider_key, application_secret"),
            (["provider_key", "other"], self.VALUE, "gateway"),
            (["provider_key", "gateway", "--destination", "api.together.xyz", "--destination", "together.ai"],
             self.VALUE, "one destination"),
            (["provider_key", "gateway", "--destination", "https://api.together.xyz/v1"], self.VALUE,
             "api.together.xyz"),
            (["provider_key", "gateway", "--destination", "api.together.xyz:443"], self.VALUE, "host"),
            (["provider_key", "gateway"], "", "stdin"),
            (["provider_key", "gateway"], "tok two words", "stdin"),
            (["provider_key", "gateway"], "x" * 5000, "stdin"),
        ]:
            with self.subTest(args=args, stdin=stdin[:20]):
                if "--destination" not in args:
                    args = [*args, "--destination", "api.together.xyz"]
                code, out, err = self.secret("set", *args, stdin=stdin)
                self.assertEqual(code, 2, err)
                self.assertIn(why, err)
                self.assertNotIn(stdin or "\0", out + err)
                self.assertEqual(self.kept(), {})

    CATALOG = str(Path(__file__).resolve().parent.parent / "dashboard/lib/tool-catalog.data.json")

    def with_pods(self, *pod_ids):
        """The settings the agent last applied have these pods (/etc/private-ai/workspace.json)."""
        settings = json.loads((CONTRACT / "workspace/valid/mcp-servers.json").read_text())
        settings["pods"] = [{**settings["pods"][0], "id": pod_id} for pod_id in pod_ids]
        (self.etc / "workspace.json").write_text(json.dumps({"version": 4, "settings": settings}))
        return {"workspace.json": (self.etc / "workspace.json").read_text()}

    def test_an_mcp_token_is_set_for_one_pod_a_catalog_server_and_its_host_only(self):
        # #347: a token is one developer's, for their pod. Never one for the installation (#346's).
        kept = self.with_pods("alice-backend")
        with mock.patch.dict(os.environ, {"PRIVATE_AI_TOOL_CATALOG": self.CATALOG}):
            for args, why in [
                (["mcp_token", "linear", "--destination", "mcp.linear.app"], "--pod"),
                (["mcp_token", "github", "--pod", "alice-backend", "--destination", "api.githubcopilot.com"],
                 "tool catalog: linear"),
                (["mcp_token", "linear", "--pod", "alice-backend", "--destination", "linear.app"],
                 "--destination mcp.linear.app"),
                (["mcp_token", "linear", "--pod", "alice-backend"], "--destination mcp.linear.app"),
                (["mcp_token", "linear", "--pod", "Alice", "--destination", "mcp.linear.app"], "pod's id"),
                (["mcp_token", "linear", "--pod", "bob-data", "--destination", "mcp.linear.app"], "no pod bob-data"),
                (["provider_key", "gateway", "--pod", "alice-backend", "--destination", "api.together.xyz"],
                 "--pod"),
            ]:
                with self.subTest(args=args):
                    code, out, err = self.secret("set", *args, stdin=self.VALUE)
                    self.assertEqual(code, 2, err)
                    self.assertIn(why, err)
                    self.assertEqual(self.kept(), kept)
            code, out, err = self.secret("set", "mcp_token", "linear", "--pod", "alice-backend",
                                         "--destination", "mcp.linear.app", stdin=self.VALUE)
        self.assertEqual(code, 0, err)
        self.assertIn("alice-backend", out)
        self.assertNotIn(self.VALUE, out + err)
        self.assertEqual(machine_secrets.get(self.etc, "mcp_token", "linear_alice-backend"),
                         {"destination": "mcp.linear.app", "value": self.VALUE})

    def test_an_mcp_token_is_removed_for_its_pod(self):
        machine_secrets.put(self.etc, "mcp_token", "linear_alice-backend", "mcp.linear.app", self.VALUE)
        code, out, err = self.secret("remove", "mcp_token", "linear", "--pod", "alice-backend")
        self.assertEqual(code, 0, err)
        self.assertEqual(self.kept(), {})

    def test_the_installations_mcp_token_of_before_can_still_be_removed(self):
        machine_secrets.put(self.etc, "mcp_token", "linear", "mcp.linear.app", self.VALUE)
        code, out, err = self.secret("remove", "mcp_token", "linear")
        self.assertEqual(code, 0, err)
        self.assertEqual(self.kept(), {})

    def test_without_the_tool_catalog_no_mcp_token_is_set(self):
        kept = self.with_pods("alice-backend")
        with mock.patch.dict(os.environ, {"PRIVATE_AI_TOOL_CATALOG": str(self.etc / "missing.json")}):
            code, out, err = self.secret("set", "mcp_token", "linear", "--pod", "alice-backend",
                                         "--destination", "mcp.linear.app", stdin=self.VALUE)
        self.assertEqual(code, 1, err)
        self.assertIn("tool catalog", err)
        self.assertEqual(self.kept(), kept)

    def set_gateway_key(self, stdin=VALUE + "\n", destination="api.together.xyz"):
        code, out, err = self.secret("set", "provider_key", "gateway", "--destination", destination, stdin=stdin)
        self.assertEqual(code, 0, err)
        return out

    def test_set_keeps_the_value_for_root_only_and_never_prints_it(self):
        out = self.set_gateway_key(destination="API.Together.xyz")
        self.assertIn("api.together.xyz", out)
        self.assertNotIn(self.VALUE, out)
        self.assertIn(self.VALUE, "".join(self.kept().values()))
        for path in self.etc.rglob("*"):
            self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o700 if path.is_dir() else 0o600, path)

    def test_on_a_terminal_the_value_is_asked_for_without_echo(self):
        terminal = io.StringIO("")
        terminal.isatty = lambda: True
        with mock.patch("getpass.getpass", return_value=self.VALUE) as ask:
            self.set_gateway_key(stdin=terminal)
        ask.assert_called_once()
        self.assertNotIn(self.VALUE, str(ask.call_args))
        self.assertIn(self.VALUE, "".join(self.kept().values()))

    def test_list_names_each_secret_and_where_it_goes_never_its_value(self):
        self.assertEqual(self.secret("list")[1], "No secret is set on the machine or given by the dashboard.\n")
        self.set_gateway_key()
        code, out, err = self.secret("list")
        self.assertEqual(code, 0, err)
        self.assertEqual(out.splitlines(), ["KIND          NAME     SOURCE   DESTINATION",
                                            "provider_key  gateway  machine  api.together.xyz"])
        self.assertNotIn(self.VALUE, out + err)

    def test_set_again_replaces_it_and_remove_takes_it_off(self):
        self.set_gateway_key()
        self.set_gateway_key(stdin="tok-replaced")
        self.assertNotIn(self.VALUE, "".join(self.kept().values()))
        code, out, _ = self.secret("remove", "provider_key", "gateway")
        self.assertEqual(code, 0)
        self.assertIn("removed", out)
        self.assertEqual(self.kept(), {})
        code, _, err = self.secret("remove", "provider_key", "gateway")
        self.assertEqual(code, 1)
        self.assertIn("no provider_key gateway", err)

    def test_remove_takes_only_a_kind_and_name_never_a_path(self):
        # Root runs it: a name that walks out of the folder must not remove the agent's own files.
        versions = self.etc / "secret-versions.json"
        versions.write_text("{}")
        for kind, name in [("..", "secret-versions"), ("provider_key", "../../secret-versions")]:
            with self.subTest(kind=kind, name=name):
                code, _, err = self.secret("remove", kind, name)
                self.assertEqual(code, 2, err)
        self.assertTrue(versions.exists())

    # ------------------------------------------------------------------ application secrets (#299)
    STRIPE = "sk_test_0123456789abcdef"

    def set_stripe_key(self, *hosts, stdin=STRIPE + "\n"):
        return self.secret("set", "application_secret", "STRIPE_KEY",
                           *(arg for host in hosts for arg in ("--destination", host)), stdin=stdin)

    def test_an_application_secret_is_kept_with_its_bound_hosts_never_printed(self):
        code, out, err = self.set_stripe_key("files.stripe.com", "API.Stripe.com")
        self.assertEqual(code, 0, err)
        self.assertIn("api.stripe.com and files.stripe.com", out)
        self.assertNotIn(self.STRIPE, out + err)
        # Its bound hosts sorted, as ADR 17 §7 seals them.
        self.assertEqual(json.loads(self.kept()["machine-secrets/application_secret/STRIPE_KEY.json"]),
                         {"destination": ["api.stripe.com", "files.stripe.com"], "value": self.STRIPE})
        code, out, err = self.secret("list")
        self.assertEqual(out.splitlines(), ["KIND                NAME        SOURCE   DESTINATION",
                                            "application_secret  STRIPE_KEY  machine  api.stripe.com,files.stripe.com"])
        self.assertNotIn(self.STRIPE, out + err)
        code, out, _ = self.secret("remove", "application_secret", "STRIPE_KEY")
        self.assertEqual(code, 0)
        self.assertEqual(self.kept(), {})

    def test_what_an_application_secret_cannot_be_is_refused_before_anything_is_kept(self):
        for name, hosts, stdin, why in [
            ("STRIPE-KEY", ["api.stripe.com"], self.STRIPE, "environment variable"),
            ("STRIPE_KEY", [], self.STRIPE, "1 to 10"),
            ("STRIPE_KEY", [f"h{i}.stripe.com" for i in range(11)], self.STRIPE, "1 to 10"),
            ("STRIPE_KEY", ["api.stripe.com", "API.stripe.com"], self.STRIPE, "twice"),
            ("STRIPE_KEY", ["*.stripe.com"], self.STRIPE, "exact"),
            ("STRIPE_KEY", ["10.0.0.1"], self.STRIPE, "exact"),
            ("STRIPE_KEY", ["api.stripe.com:443"], self.STRIPE, "exact"),
            ("STRIPE_KEY", ["api.stripe.com"], "sk test", "stdin"),
        ]:
            with self.subTest(name=name, hosts=hosts, stdin=stdin):
                code, out, err = self.secret("set", "application_secret", name,
                                             *(a for h in hosts for a in ("--destination", h)), stdin=stdin)
                self.assertEqual(code, 2, err)
                self.assertIn(why, err)
                self.assertNotIn(stdin, out + err)
                self.assertEqual(self.kept(), {})


if __name__ == "__main__":
    unittest.main()


# This machine's key, as the fixtures know it: its public half, and a key file whose private half the
# fake age below never prints.
MACHINE_KEY = fixture("status-request-ok-workspaces-with-machine-key.json")["machine_key"]
ENVELOPE = fixture("sealed-envelope.json")
SEALED_TO_US = fixture("secrets-response.json")["secrets"][0]["fingerprint"]
FAKE_AGE_PRIVATE = "FAKE-AGE-PRIVATE-HALF"

# Behaves like `age -d -i FILE` where the agent relies on it: the armored ciphertext on stdin, the
# plaintext on stdout, and a failure for a ciphertext sealed to another key than the one in FILE. Its
# "ciphertext" is `seal()`'s: the recipient and the plaintext, base64 in age's armor. Each call's
# arguments are logged, so a test can see that age ran, and that no secret was ever an argument.
FAKE_AGE = """#!/usr/bin/env python3
import base64, os, sys
here = os.path.dirname(os.path.abspath(__file__))
with open(os.path.join(here, "age-calls.log"), "a") as log:
    log.write(" ".join(sys.argv[1:]) + "\\n")
if sys.argv[1:3] != ["-d", "-i"]:
    sys.exit("age: error: unexpected arguments")
ours = next(line.split(": ")[1].strip() for line in open(sys.argv[3]) if line.startswith("# public key: "))
lines = sys.stdin.read().strip().splitlines()
to, plaintext = base64.b64decode("".join(lines[1:-1])).decode().split("\\n", 1)
if to != ours:
    sys.exit("age: error: no identity matched any of the recipients")
sys.stdout.write(plaintext)
"""


def seal(envelope, recipient=MACHINE_KEY["recipient"]):
    """`envelope` as the fake age's ciphertext, in age's armor, sealed to `recipient`."""
    data = base64.b64encode(f"{recipient}\n{json.dumps(envelope)}".encode()).decode()
    return ("-----BEGIN AGE ENCRYPTED FILE-----\n"
            + "".join(data[i:i + 64] + "\n" for i in range(0, len(data), 64))
            + "-----END AGE ENCRYPTED FILE-----\n")


class FakeProvider(FakeDashboard):
    """The model provider (#288): answers the model list by default, as a provider answers a key it
    accepts."""

    def __init__(self):
        super().__init__()
        self.default = (200, {"object": "list", "data": []})


MODELS = ("GET", "/v1/models")


class ProviderNetwork:
    """The machine's way to the provider, in these tests: each request goes to `to` (the fake provider)
    with its path, through the agent's own opener, so whatever that opener refuses (following a
    redirect) it still refuses. Keeps the hosts the agent asked for."""

    def __init__(self, opener, to):
        self.opener = opener
        self.to = to
        self.hosts = []

    def open(self, request, timeout):
        address = urllib.parse.urlsplit(request.full_url)
        self.hosts.append(address.netloc)
        request.full_url = self.to + address.path
        return self.opener.open(request, timeout=timeout)


class WorkspaceGatewayTest(WorkspacePodsTest):
    """Workspace mode with a model gateway (#186, ADR 11): the client's provider key, sealed in the
    browser to the machine key (#287, ADR 16), is collected on every poll and opened here; the gateway
    is kept as the settings say, and each pod gets its own virtual key."""

    def setUp(self):
        super().setUp()
        import gateway as gateway_module
        self.gateway_module = gateway_module
        # The provider the key is tested at (#288), reached through the machine's network.
        self.provider = FakeProvider()
        self.addCleanup(self.provider.close)
        self.network = ProviderNetwork(gateway_module.PROVIDER_OPENER, self.provider.url)
        patcher = mock.patch.object(gateway_module, "PROVIDER_OPENER", self.network)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.settings = json.loads((CONTRACT / "workspace/valid/gateway.json").read_text())
        # The machine key: its file, and the public half the agent reports.
        self.cfg.etc_dir.mkdir(parents=True, exist_ok=True)
        (self.cfg.etc_dir / "machine.key").write_text(
            f"# public key: {MACHINE_KEY['recipient']}\n{FAKE_AGE_PRIVATE}\n")
        patcher = mock.patch.object(agent.Agent, "machine_key", return_value=dict(MACHINE_KEY))
        patcher.start()
        self.addCleanup(patcher.stop)
        age = self.tmp / "age-bin" / "age"
        age.parent.mkdir()
        age.write_text(FAKE_AGE)
        age.chmod(0o755)
        patcher = mock.patch.dict(os.environ, {"PRIVATE_AI_AGE": str(age)})
        patcher.start()
        self.addCleanup(patcher.stop)
        self.serve(ENVELOPE)
        # The gateway's own secrets and Deployment: made on the machine and by the chart.
        self.put({"apiVersion": "v1", "kind": "Secret",
                  "metadata": {"name": "gateway-secrets", "namespace": "private-ai-gateway"},
                  "data": {"LITELLM_MASTER_KEY": base64.b64encode(b"sk-master").decode()}})
        self.put({"apiVersion": "apps/v1", "kind": "Deployment",
                  "metadata": {"name": "gateway", "namespace": "private-ai-gateway"},
                  "spec": {"template": {"metadata": {}}}})
        self.keyed = []
        patcher = mock.patch.object(self.gateway_module.Gateway, "reconcile_keys",
                                    lambda inner, settings, pod_key: self.keyed.append(settings))
        patcher.start()
        self.addCleanup(patcher.stop)
        # What the gateway's spending says: no tunnel to a gateway in these tests.
        self.spent = [{"day": "2026-11-18", "pod": "alice-backend", "role": "backend",
                       "model": "qwen3-coder", "requests": 3, "input_tokens": 1200, "output_tokens": 300}]
        self.usage_reads = 0

        def read_usage(inner, settings, today=None):
            self.usage_reads += 1
            return self.spent
        patcher = mock.patch.object(self.gateway_module.Gateway, "usage", read_usage)
        patcher.start()
        self.addCleanup(patcher.stop)

    def reported_extra(self):
        return {"usage": self.spent, "machine_key": dict(MACHINE_KEY),
                "secrets": [{"kind": "provider_key", "name": "gateway", "source": "dashboard",
                             "version": ENVELOPE["version"], "state": "applied",
                             "test": {"result": "valid"}}]}

    def serve(self, *envelopes, installation=ENVELOPE["installation"], fingerprint=SEALED_TO_US, **entry):
        """What GET /api/agent/secrets answers from now on: each envelope sealed to this machine's key,
        listed as the entry for its kind and name (`entry` overrides what the list says)."""
        self.dashboard.responses[("GET", "/api/agent/secrets")] = (200, {
            "installation_id": installation,
            "secrets": [{"kind": envelope["kind"], "name": envelope["name"], "fingerprint": fingerprint,
                         "ciphertext": seal(envelope), **entry} for envelope in envelopes]})

    def provider_key(self):
        """The provider key the gateway holds, or None."""
        secret = self.gateway_objects().get("gateway-provider")
        return secret["stringData"]["GATEWAY_PROVIDER_KEY"] if secret else None

    def reported_secrets(self):
        return self.statuses()[-1].get("secrets")

    def age_calls(self):
        log = self.tmp / "age-bin" / "age-calls.log"
        return log.read_text().splitlines() if log.exists() else []

    def put(self, obj):
        path = self.kube / "objects.json"
        objects = json.loads(path.read_text()) if path.exists() else []
        objects.append(obj)
        path.write_text(json.dumps(objects))

    def gateway_objects(self):
        objects = json.loads((self.kube / "objects.json").read_text())
        return {o["metadata"]["name"]: o for o in objects
                if o["metadata"].get("namespace") == "private-ai-gateway"}

    def test_what_the_pods_spent_is_reported_as_counts(self):
        self.offer(4, self.settings)
        self.assertEqual(self.statuses()[-1]["usage"], self.spent)

    def test_a_pod_that_reached_its_role_s_budget_is_reported_as_such(self):
        limited = {**self.settings, "roles": [
            {**self.settings["roles"][0], "budget": {"usd": 5, "period": "day"}},
            *self.settings["roles"][1:]]}
        seen = []

        def over(inner, settings, pod_key):
            seen.append(settings)
            return {self.settings["pods"][0]["id"]}
        with mock.patch.object(self.gateway_module.Gateway, "pods_over_budget", over):
            self.offer(4, limited)
        pods = self.statuses()[-1].get("pods") or self.fail(self.statuses()[-1])
        self.assertTrue(pods[0]["budget_reached"])
        self.assertTrue(all("budget_reached" not in p for p in pods[1:]))

    def test_no_pod_is_reported_over_budget_when_no_role_has_one(self):
        self.offer(4, self.settings)
        self.assertTrue(all("budget_reached" not in p for p in self.statuses()[-1]["pods"]))

    def test_the_spending_is_read_at_most_every_fifteen_minutes(self):
        now = [1000.0]
        self.agent.clock = lambda: now[0]
        self.offer(4, self.settings)
        self.nothing_new()
        self.assertEqual(self.usage_reads, 1)
        now[0] += agent.USAGE_INTERVAL_SECONDS + 1
        self.nothing_new()
        self.assertEqual(self.usage_reads, 2)

    def test_spending_that_changed_is_reported_without_a_new_version(self):
        self.offer(4, self.settings)
        before = len(self.statuses())
        self.spent = [{**self.spent[0], "requests": 4}]
        self.agent.usage_read_at = None
        self.nothing_new()
        self.assertEqual(len(self.statuses()), before + 1)
        self.assertEqual(self.statuses()[-1]["usage"][0]["requests"], 4)

    def test_a_gateway_that_cannot_be_asked_for_its_spending_is_not_an_error_state(self):
        def refuse(inner, settings, today=None):
            raise self.gateway_module.GatewayError("the gateway could not be reached (OSError)")
        with mock.patch.object(self.gateway_module.Gateway, "usage", refuse):
            self.offer(4, self.settings)
        self.assertEqual(self.statuses()[-1]["state"], "ok")
        self.assertNotIn("usage", self.statuses()[-1])

    def test_an_installation_without_a_gateway_reports_no_spending(self):
        self.settings = json.loads((CONTRACT / "workspace/valid/example.json").read_text())
        self.offer(4, self.settings)
        self.assertEqual(self.usage_reads, 0)
        self.assertNotIn("usage", self.statuses()[-1])

    def test_the_gateway_is_configured_from_the_settings(self):
        self.offer(4, self.settings)
        config = self.gateway_objects()["gateway-config"]["data"]["config.yaml"]
        self.assertIn("qwen3-coder", config)
        self.assertIn("https://api.together.xyz/v1", config)

    # ------------------------------------------------------- the sealed provider key (#287)
    def test_the_sealed_provider_key_is_opened_here_and_reaches_the_gateway_and_nothing_else(self):
        self.offer(4, self.settings)
        self.assertEqual(self.provider_key(), ENVELOPE["value"])
        self.assertEqual(self.reported_secrets(),
                         fixture("status-request-ok-workspaces-with-secret-tested-valid.json")["secrets"])
        # Not in a pod, not in what was reported, not in the log, not in a command's arguments.
        pods_namespace = [o for o in json.loads((self.kube / "objects.json").read_text())
                          if o["metadata"].get("namespace") == "private-ai-pods"]
        self.assertNotIn(ENVELOPE["value"], json.dumps(pods_namespace))
        self.assertNotIn(ENVELOPE["value"], json.dumps(self.statuses()))
        self.assertNotIn(ENVELOPE["value"], "\n".join(self.logs))
        self.assertEqual(self.age_calls(), [f"-d -i {self.cfg.etc_dir / 'machine.key'}"])
        self.assertNotIn(FAKE_AGE_PRIVATE, json.dumps(self.statuses()) + "\n".join(self.logs))

    def test_the_agent_asks_only_for_the_sealed_secrets(self):
        self.offer(4, self.settings)
        paths = {r["path"] for r in self.dashboard.requests}
        self.assertIn("/api/agent/secrets", paths)
        self.assertNotIn("/api/agent/credentials", paths)

    def test_a_key_the_client_took_back_is_removed_on_the_next_poll(self):
        self.offer(4, self.settings)
        self.serve()
        self.nothing_new()
        self.assertIsNone(self.provider_key())
        self.assertEqual(self.reported_secrets(), [])

    def test_a_key_from_before_sealed_keys_is_removed_once_the_machine_is_updated(self):
        # The rollout (#287): the gateway has the key an older agent wrote; the dashboard has no sealed
        # one yet, so the gateway has none until the key is entered again on Keys & access.
        self.put(self.gateway_module.render_provider_secret("tok-from-the-old-endpoint"))
        self.serve()
        self.offer(4, self.settings)
        self.assertIsNone(self.provider_key())

    def restart(self):
        self.agent = agent.Agent(self.cfg, rand=lambda: 0.0, clock=lambda: self.now[0])

    def versions_file(self):
        return self.cfg.etc_dir / "secret-versions.json"

    def test_a_newer_version_replaces_the_key_and_its_number_is_kept_for_root_only(self):
        self.offer(4, self.settings)
        self.serve({**ENVELOPE, "version": 4, "value": "tok-replaced"})
        self.nothing_new()
        self.assertEqual(self.provider_key(), "tok-replaced")
        self.assertEqual(self.reported_secrets()[0]["version"], 4)
        self.assertEqual(stat.S_IMODE(self.versions_file().stat().st_mode), 0o600)
        self.assertIn("4", self.versions_file().read_text())
        self.assertNotIn("tok-", self.versions_file().read_text())

    def test_an_older_version_is_refused_and_the_gateway_keeps_the_newer_key(self):
        self.offer(4, self.settings)
        self.serve({**ENVELOPE, "version": 2, "value": "tok-older"})
        self.nothing_new()
        self.assertEqual(self.provider_key(), ENVELOPE["value"])
        self.assertEqual(self.reported_secrets(),
                         [{"kind": "provider_key", "name": "gateway", "source": "dashboard", "version": 2,
                           "state": "older_version_refused"}])

    def test_an_older_version_is_refused_also_after_a_restart(self):
        self.offer(4, self.settings)
        self.restart()
        self.serve({**ENVELOPE, "version": 2, "value": "tok-older"})
        self.nothing_new()
        self.assertEqual(self.provider_key(), ENVELOPE["value"])
        self.assertEqual(self.reported_secrets()[0]["state"], "older_version_refused")

    def test_the_same_version_after_a_restart_is_the_key_the_gateway_has(self):
        self.offer(4, self.settings)
        self.restart()
        self.nothing_new()
        self.assertEqual(self.provider_key(), ENVELOPE["value"])
        self.assertEqual(self.reported_secrets()[0]["state"], "applied")

    def test_a_removed_key_cannot_be_served_back_also_after_a_restart(self):
        self.offer(4, self.settings)
        self.serve()
        self.nothing_new()
        for restarted in (False, True):
            with self.subTest(restarted=restarted):
                if restarted:
                    self.restart()
                self.serve(ENVELOPE)
                self.nothing_new()
                self.assertIsNone(self.provider_key())
                self.assertEqual(self.reported_secrets()[0]["state"], "older_version_refused")
        # A key entered again after the removal is a newer version: it is used.
        self.serve({**ENVELOPE, "version": 4})
        self.nothing_new()
        self.assertEqual(self.provider_key(), ENVELOPE["value"])

    def test_versions_that_cannot_be_read_give_the_gateway_nothing_new(self):
        self.cfg.etc_dir.mkdir(parents=True, exist_ok=True)
        self.versions_file().write_text("not json")
        self.offer(4, self.settings)
        self.assertIsNone(self.provider_key())
        self.assertEqual(self.last_status()["body"]["error"]["code"], "gateway_failed")
        self.assertEqual(self.versions_file().read_text(), "not json")

    def test_a_gateway_pointed_elsewhere_never_gets_the_key_until_it_points_back(self):
        self.offer(4, self.settings)
        elsewhere = {**self.settings, "gateway": {**self.settings["gateway"],
                                                  "baseUrl": "https://api.fireworks.ai/inference/v1"}}
        self.offer(5, elsewhere)
        self.assertIsNone(self.provider_key())
        self.assertEqual(self.reported_secrets(),
                         [{"kind": "provider_key", "name": "gateway", "source": "dashboard", "version": 3,
                           "state": "destination_changed"}])
        self.offer(6, self.settings)
        self.assertEqual(self.provider_key(), ENVELOPE["value"])

    def elsewhere(self):
        """The settings with the gateway pointed at another provider's host."""
        return {**self.settings, "gateway": {**self.settings["gateway"],
                                             "baseUrl": "https://api.fireworks.ai/inference/v1"}}

    def test_a_gateway_moved_while_the_dashboard_is_down_loses_the_key_it_had(self):
        # Keeping what the gateway has would send the key to the new host with its new configuration.
        self.offer(4, self.settings)
        self.restart()
        self.dashboard.responses[("GET", "/api/agent/secrets")] = (500, None)
        self.offer(5, self.elsewhere())
        self.assertIsNone(self.provider_key())

    def test_a_gateway_moved_while_its_key_cannot_be_used_loses_the_key_it_had(self):
        self.offer(4, self.settings)
        for unusable in ({"fingerprint": "54fa 1757 4a45 eec0 713a ade2 33ce e992"},
                         {"version": 2}):
            with self.subTest(unusable=unusable):
                self.offer(4, self.settings)
                self.serve({**ENVELOPE, "version": unusable.get("version", 4)},
                           **{k: v for k, v in unusable.items() if k == "fingerprint"})
                self.nothing_new()
                self.assertEqual(self.provider_key(), ENVELOPE["value"])  # still pointed there
                self.offer(5 if unusable.get("version") is None else 6, self.elsewhere())
                self.assertIsNone(self.provider_key())
                self.serve(ENVELOPE)

    def test_a_gateway_switched_off_before_the_secrets_are_listed_holds_no_key(self):
        self.offer(4, self.settings)
        self.restart()
        self.dashboard.responses[("GET", "/api/agent/secrets")] = (500, None)
        self.offer(5, {key: value for key, value in self.settings.items() if key != "gateway"})
        self.assertIsNone(self.provider_key())

    def test_the_destination_is_the_host_whatever_the_port_or_path(self):
        here = {**self.settings, "gateway": {**self.settings["gateway"],
                                             "baseUrl": "https://api.together.xyz:443/other"}}
        self.offer(4, here)
        self.assertEqual(self.provider_key(), ENVELOPE["value"])

    def test_an_envelope_for_another_installation_kind_or_name_is_refused(self):
        for field, value in [("installation", "5d0c1a2b-3e4f-4a5b-8c6d-7e8f9a0b1c2d"),
                             ("kind", "application_secret"), ("name", "other")]:
            with self.subTest(field=field):
                # Listed as the provider key, but sealed as something else.
                self.serve({**ENVELOPE, field: value}, kind="provider_key", name="gateway")
                self.offer(4, self.settings)
                self.assertIsNone(self.provider_key())
                self.assertEqual(self.reported_secrets(),
                                 [{"kind": "provider_key", "name": "gateway", "source": "dashboard", "version": None,
                                   "state": "invalid"}])

    def test_an_envelope_that_breaks_the_contract_is_refused_and_the_gateway_keeps_its_key(self):
        self.offer(4, self.settings)
        self.serve({**ENVELOPE, "version": 4, "value": "two words"})
        self.nothing_new()
        self.assertEqual(self.provider_key(), ENVELOPE["value"])
        self.assertEqual(self.reported_secrets()[0]["state"], "invalid")
        self.assertNotIn("two words", "\n".join(self.logs) + json.dumps(self.statuses()))

    def test_a_secret_sealed_to_another_machine_key_is_not_even_tried(self):
        self.serve(ENVELOPE, fingerprint="54fa 1757 4a45 eec0 713a ade2 33ce e992")
        self.offer(4, self.settings)
        self.assertIsNone(self.provider_key())
        self.assertEqual(self.age_calls(), [])
        self.assertEqual(self.reported_secrets(),
                         [{"kind": "provider_key", "name": "gateway", "source": "dashboard", "version": None,
                           "state": "cannot_be_opened"}])

    def test_a_ciphertext_the_machine_key_does_not_open_cannot_be_opened(self):
        self.offer(4, self.settings)
        self.dashboard.responses[("GET", "/api/agent/secrets")] = (200, {
            "installation_id": ENVELOPE["installation"],
            "secrets": [{"kind": "provider_key", "name": "gateway", "fingerprint": SEALED_TO_US,
                         "ciphertext": seal({**ENVELOPE, "version": 4, "value": "tok-not-ours"},
                                            recipient="age1vgeer9f7gneyklx8hwhxrq3fxurcg5zhm4nzxrvt6ct54xdhy55sjjyp0x")}]})
        self.nothing_new()
        self.assertEqual(self.provider_key(), ENVELOPE["value"])
        self.assertEqual(self.reported_secrets()[0]["state"], "cannot_be_opened")

    def test_age_runs_only_when_a_ciphertext_changes(self):
        self.offer(4, self.settings)
        self.nothing_new()
        self.nothing_new()
        self.assertEqual(len(self.age_calls()), 1)
        self.serve({**ENVELOPE, "version": 4})
        self.nothing_new()
        self.assertEqual(len(self.age_calls()), 2)

    def test_an_application_secret_the_settings_do_not_have_is_not_even_opened(self):
        self.serve(ENVELOPE, {**ENVELOPE, "kind": "application_secret", "name": "STRIPE_KEY"})
        self.offer(4, self.settings)
        self.assertEqual(self.provider_key(), ENVELOPE["value"])
        self.assertEqual(self.reported_secrets(),
                         fixture("status-request-ok-workspaces-with-secret-tested-valid.json")["secrets"])
        self.assertEqual(len(self.age_calls()), 1)

    def installation_file(self):
        return self.cfg.etc_dir / "installation-id"

    def test_the_first_list_names_the_installation_and_one_for_another_is_ignored(self):
        self.offer(4, self.settings)
        self.assertEqual(self.installation_file().read_text(), ENVELOPE["installation"])
        self.assertEqual(stat.S_IMODE(self.installation_file().stat().st_mode), 0o600)
        other = "5d0c1a2b-3e4f-4a5b-8c6d-7e8f9a0b1c2d"
        self.serve(installation=other)  # nothing listed, for another installation: not a removal
        self.nothing_new()
        self.assertEqual(self.provider_key(), ENVELOPE["value"])
        self.serve({**ENVELOPE, "installation": other, "version": 4, "value": "tok-other"},
                   installation=other)
        self.nothing_new()
        self.assertEqual(self.provider_key(), ENVELOPE["value"])
        self.assertEqual(self.installation_file().read_text(), ENVELOPE["installation"])

    def test_the_installation_the_machine_enrolled_as_is_the_one_it_takes_secrets_for(self):
        self.cfg.etc_dir.mkdir(parents=True, exist_ok=True)
        self.installation_file().write_text("5d0c1a2b-3e4f-4a5b-8c6d-7e8f9a0b1c2d")
        self.offer(4, self.settings)
        self.assertIsNone(self.provider_key())
        self.assertNotIn("secrets", self.statuses()[-1])

    def enroll_again(self, installation="5d0c1a2b-3e4f-4a5b-8c6d-7e8f9a0b1c2d"):
        """The machine enrolled again as a new installation (ADR 16 §4: the way back from a stolen agent
        key), then its agent restarted."""
        self.installation_file().write_text(installation)
        self.restart()
        return installation

    def test_a_machine_enrolled_again_as_a_new_installation_starts_its_versions_again(self):
        self.offer(4, self.settings)
        new = self.enroll_again()
        self.serve({**ENVELOPE, "installation": new, "version": 1, "value": "tok-new-installation"},
                   installation=new)
        self.nothing_new()
        self.assertEqual(self.provider_key(), "tok-new-installation")
        self.assertEqual(self.reported_secrets()[0], {"kind": "provider_key", "name": "gateway",
                                                      "source": "dashboard", "version": 1,
                                                      "state": "applied", "test": {"result": "valid"}})

    def test_the_key_of_the_installation_before_is_not_kept_for_the_new_one(self):
        self.offer(4, self.settings)
        self.enroll_again()
        self.dashboard.responses[("GET", "/api/agent/secrets")] = (500, None)
        self.nothing_new()
        self.assertIsNone(self.provider_key())

    def test_a_poll_that_cannot_collect_the_key_keeps_the_one_it_has(self):
        self.offer(4, self.settings)
        for answer in [(404, None), (500, None), (200, None), (200, {"secrets": []}), (204, None),
                       (200, "TRUNCATED")]:
            with self.subTest(answer=answer):
                self.dashboard.responses[("GET", "/api/agent/secrets")] = answer
                self.nothing_new()
                self.assertEqual(self.provider_key(), ENVELOPE["value"])

    def test_every_pod_is_told_where_the_gateway_is_and_which_key_is_its_own(self):
        self.offer(4, self.settings)
        objects = json.loads((self.kube / "objects.json").read_text())
        deployment = next(o for o in objects if o["kind"] == "Deployment"
                          and o["metadata"]["name"] == "pod-alice-backend")
        env = deployment["spec"]["template"]["spec"]["containers"][0]["env"]
        for entry in self.gateway_module.pod_env("alice-backend"):
            self.assertIn(entry, env)
        names = {(o["kind"], o["metadata"]["name"]) for o in objects}
        self.assertIn(("Secret", "pod-alice-backend-gateway"), names)
        self.assertIn(("ConfigMap", "pod-alice-backend-codex"), names)

    def test_no_variable_the_pods_get_could_be_an_application_secret_s_name(self):
        # Contract 1: a secret never replaces a variable Podded sets in pods. One the agent starts
        # setting must join the list (RESERVED_SECRET_NAMES, and the dashboard's copy).
        self.settings["roles"][0]["tools"].append("opencode")
        self.offer(4, self.settings)
        self.assertEqual(names_a_secret_could_take(self.kube), set())

    def test_the_pods_keys_are_made_at_the_gateway_while_a_deleted_pod_still_has_its_secret(self):
        self.offer(4, self.settings)
        self.assertEqual(self.keyed, [self.settings])

    def test_an_installation_without_a_gateway_offers_no_model_and_holds_no_key(self):
        self.settings = json.loads((CONTRACT / "workspace/valid/example.json").read_text())
        self.offer(4, self.settings)
        objects = self.gateway_objects()
        self.assertIn("model_list: []", objects["gateway-config"]["data"]["config.yaml"])
        self.assertNotIn("gateway-provider", objects)
        self.assertEqual(self.reported_secrets(), [])  # listed, but nothing uses it
        self.assertEqual(self.age_calls(), [])
        # And no pod is told about it.
        pods = json.loads((self.kube / "objects.json").read_text())
        names = {o["metadata"]["name"] for o in pods}
        self.assertNotIn("pod-alice-backend-gateway", names)
        self.assertNotIn("pod-alice-backend-codex", names)

    def test_a_gateway_that_cannot_be_reached_is_reported_without_stopping_the_pods(self):
        self.put({"apiVersion": "v1", "kind": "ConfigMap",
                  "metadata": {"name": "gateway-config", "namespace": "private-ai-gateway"}})
        with mock.patch.object(self.gateway_module.Gateway, "apply",
                               side_effect=self.gateway_module.GatewayError("no")):
            self.offer(4, self.settings)
        self.assertEqual(self.cluster(), ["alice-backend", "bob-data"])
        self.assertEqual(self.last_status()["body"]["error"]["code"], "gateway_failed")

    def test_an_applied_pod_carries_the_egress_proxy_in_its_environment(self):
        # As for any pod, except that the gateway is reached directly: it is inside the cluster and
        # plain HTTP, which the egress proxy would refuse.
        self.offer(4, self.settings)
        objects = json.loads((self.kube / "objects.json").read_text())
        deployment = next(o for o in objects if o["kind"] == "Deployment"
                          and o["metadata"]["name"] == "pod-alice-backend")
        env = deployment["spec"]["template"]["spec"]["containers"][0]["env"]
        for entry in self.gateway_module.bypass_proxy(
                mcp_relay.bypass_proxy(agent_actions.bypass_proxy(agent.egress_proxy_env("alice-backend")))):
            self.assertIn(entry, env)

    # ------------------------------------------------------- the key tested at the provider (#288)
    def test_a_key_the_provider_accepts_is_reported_tested_valid(self):
        self.offer(4, self.settings)
        self.assertEqual(self.reported_secrets(),
                         fixture("status-request-ok-workspaces-with-secret-tested-valid.json")["secrets"])
        # Asked from the machine, at the gateway's address, with the key.
        self.assertEqual(self.network.hosts, ["api.together.xyz"])
        self.assertEqual(self.provider_requests(), [("/v1/models", f"Bearer {ENVELOPE['value']}")])

    def test_the_key_is_tested_as_the_agent_never_as_a_generic_python_client(self):
        # Cloudflare in front of a provider (Together) answers urllib's own User-Agent HTTP 403
        # (error 1010, a banned browser signature) whatever the key, and the dashboard read that as
        # the provider refusing a key it accepts.
        self.offer(4, self.settings)
        self.assertEqual(self.provider.requests[0]["user_agent"], "podded-agent")

    def test_a_key_the_provider_refuses_is_reported_with_its_status_and_code_never_its_answer(self):
        # Together's answer to an organization key or a key id (#257).
        self.provider.responses[MODELS] = (401, {"id": "o-1", "error": {
            "message": "Invalid API key provided. You can find your API key at api.together.xyz.",
            "type": "invalid_request_error", "param": None, "code": "invalid_api_key"}})
        self.offer(4, self.settings)
        self.assertEqual(self.reported_secrets(),
                         fixture("status-request-ok-workspaces-with-secret-tested-refused.json")["secrets"])
        told = json.dumps(self.statuses()) + "\n".join(self.logs)
        self.assertNotIn("Invalid API key provided", told)
        self.assertNotIn(ENVELOPE["value"], told)
        # Telling is all the test does: the gateway keeps the key the client gave.
        self.assertEqual(self.provider_key(), ENVELOPE["value"])

    def test_only_an_identifier_is_kept_as_the_code_never_text_or_the_key(self):
        for answer in [{"error": {"code": "Invalid API key provided"}},
                       {"error": {"code": ENVELOPE["value"]}},
                       {"error": {"code": 401}}, {"error": "invalid_api_key"}, "invalid_api_key", None]:
            with self.subTest(answer=answer):
                self.provider.responses[MODELS] = (401, answer)
                self.restart()  # tested again
                self.offer(4, self.settings)
                self.assertEqual(self.reported_secrets()[0]["test"],
                                 {"result": "refused", "http_status": 401, "code": None})
                self.assertNotIn(ENVELOPE["value"], json.dumps(self.statuses()) + "\n".join(self.logs))

    def test_a_refusal_the_machine_cannot_read_is_still_a_refusal(self):
        for answer in ["TRUNCATED", b"[" * 100000]:
            with self.subTest(answer=answer[:10]):
                self.provider.responses[MODELS] = (401, answer)
                self.restart()  # tested again
                self.offer(4, self.settings)
                self.assertEqual(self.reported_secrets()[0]["test"],
                                 {"result": "refused", "http_status": 401, "code": None})

    def provider_requests(self):
        """(path, Authorization) of each request the provider got."""
        return [(request["path"], request["auth"]) for request in self.provider.requests]

    def provider_down(self):
        """The provider's address answers nothing: a port nobody listens on."""
        with socket.socket() as closed:
            closed.bind(("127.0.0.1", 0))
            self.network.to = f"http://127.0.0.1:{closed.getsockname()[1]}"

    def test_a_provider_the_machine_cannot_reach_is_reported_unreachable(self):
        self.provider_down()
        self.offer(4, self.settings)
        self.assertEqual(self.reported_secrets(),
                         fixture("status-request-ok-workspaces-with-secret-tested-unreachable.json")["secrets"])
        self.assertIsNone(self.last_status()["body"]["error"])  # the machine itself is fine

    def test_a_key_is_tested_once_at_each_address(self):
        self.offer(4, self.settings)
        self.nothing_new()
        self.nothing_new()
        self.assertEqual(self.reported_secrets()[0]["test"], {"result": "valid"})
        self.serve({**ENVELOPE, "version": 4, "value": "tok-replaced"})
        self.nothing_new()
        self.offer(5, {**self.settings, "gateway": {**self.settings["gateway"],
                                                    "baseUrl": "https://api.together.xyz/v2"}})
        self.nothing_new()
        self.assertEqual(self.provider_requests(), [
            ("/v1/models", f"Bearer {ENVELOPE['value']}"),
            ("/v1/models", "Bearer tok-replaced"),
            ("/v2/models", "Bearer tok-replaced")])

    def test_a_key_entered_again_is_tested_again_even_the_same_one(self):
        # Say after fixing the account at the provider: the page shows what the machine said of the
        # version it stores, so that version is tried.
        self.provider.responses[MODELS] = (401, None)
        self.offer(4, self.settings)
        del self.provider.responses[MODELS]
        self.serve({**ENVELOPE, "version": 4})
        self.nothing_new()
        self.assertEqual(self.reported_secrets()[0],
                         {"kind": "provider_key", "name": "gateway", "source": "dashboard", "version": 4,
                          "state": "applied", "test": {"result": "valid"}})

    def test_an_answer_that_says_nothing_of_the_key_is_asked_again_ten_minutes_later(self):
        self.provider_down()
        self.offer(4, self.settings)
        self.network.to = self.provider.url
        for answer, then in [((503, None), {"result": "refused", "http_status": 503, "code": None}),
                             ((429, None), {"result": "refused", "http_status": 429, "code": None}),
                             (None, {"result": "valid"})]:
            with self.subTest(answer=answer):
                if answer:
                    self.provider.responses[MODELS] = answer
                else:
                    del self.provider.responses[MODELS]
                self.now[0] += agent.KEY_RETEST_SECONDS - 1
                self.nothing_new()
                self.assertNotEqual(self.reported_secrets()[0]["test"], then)
                self.now[0] += 1
                self.nothing_new()
                self.assertEqual(self.reported_secrets()[0]["test"], then)
        # The provider's verdict on the key stands until the key or the address changes.
        self.provider.responses[MODELS] = (401, None)
        self.now[0] += agent.KEY_RETEST_SECONDS * 10
        self.nothing_new()
        self.assertEqual(self.reported_secrets()[0]["test"], {"result": "valid"})
        self.assertEqual(len(self.provider.requests), 3)

    def test_a_redirect_is_not_followed_so_the_key_goes_nowhere_else(self):
        self.provider.responses[MODELS] = (302, "/elsewhere/models")
        self.offer(4, self.settings)
        self.assertEqual(self.reported_secrets()[0]["test"],
                         {"result": "refused", "http_status": 302, "code": None})
        self.assertEqual([path for path, _ in self.provider_requests()], ["/v1/models"])

    def test_only_a_key_the_gateway_was_given_is_tested(self):
        # Sealed for api.together.xyz, while the gateway points elsewhere: never sent there.
        self.offer(4, self.elsewhere())
        self.assertEqual(self.reported_secrets()[0]["state"], "destination_changed")
        # One that cannot be opened, and one kept while the dashboard is down: nothing to test with.
        self.offer(5, self.settings)
        self.restart()
        self.dashboard.responses[("GET", "/api/agent/secrets")] = (500, None)
        self.nothing_new()
        self.serve(ENVELOPE, fingerprint="54fa 1757 4a45 eec0 713a ade2 33ce e992")
        self.nothing_new()
        self.assertEqual(self.reported_secrets(), [{"kind": "provider_key", "name": "gateway",
                                                    "source": "dashboard", "version": None,
                                                    "state": "cannot_be_opened"}])
        self.assertEqual(self.network.hosts, ["api.together.xyz"])  # the one test, at version 5

    # ------------------------------------------------------------- what review found
    def test_a_machine_with_the_gateway_switched_off_says_nothing_about_it(self):
        # workspaces.gateway.enabled=false: no namespace. A machine that asks for no gateway must
        # not be reported as broken on every poll.
        (self.kube / "no-gateway-namespace").touch()
        self.settings = json.loads((CONTRACT / "workspace/valid/example.json").read_text())
        self.offer(4, self.settings)
        self.assertEqual(self.cluster(), ["alice-backend", "bob-data"])
        self.assertNotEqual(self.last_status()["body"].get("error"), {"code": "gateway_failed"})
        self.assertIsNone(self.last_status()["body"]["error"])

    def test_a_machine_with_the_gateway_switched_off_is_told_when_the_settings_want_one(self):
        (self.kube / "no-gateway-namespace").touch()
        self.offer(4, self.settings)
        self.assertEqual(self.last_status()["body"]["error"]["code"], "gateway_failed")

    def test_a_removed_pod_is_kept_until_its_key_can_be_revoked(self):
        # Its Secret is the only trace of which key to revoke: deleting the pod while the gateway
        # was unreachable would leave a key that works for good.
        self.offer(4, self.settings)
        fewer = {**self.settings, "pods": [p for p in self.settings["pods"] if p["id"] != "bob-data"]}
        with mock.patch.object(self.gateway_module.Gateway, "apply",
                               side_effect=self.gateway_module.GatewayError("no")):
            self.offer(5, fewer)
        self.assertEqual(self.cluster(), ["alice-backend", "bob-data"])
        self.nothing_new()   # the gateway is back
        self.assertEqual(self.cluster(), ["alice-backend"])

    def test_a_restart_while_the_dashboard_is_down_keeps_the_provider_key(self):
        self.offer(4, self.settings)
        self.assertEqual(self.provider_key(), ENVELOPE["value"])
        # A fresh agent: it has not heard from the dashboard, which now does not answer.
        self.agent = agent.Agent(self.cfg, rand=lambda: 0.0, clock=lambda: self.now[0])
        self.dashboard.responses[("GET", "/api/agent/secrets")] = (500, None)
        self.nothing_new()
        self.assertEqual(self.provider_key(), ENVELOPE["value"])
        self.assertNotIn("secrets", self.statuses()[-1])  # nothing listed yet: nothing to say

    def test_a_dashboard_from_before_sealed_secrets_is_not_a_problem(self):
        self.dashboard.responses[("GET", "/api/agent/secrets")] = (404, None)
        self.offer(4, self.settings)
        self.assertEqual(self.cluster(), ["alice-backend", "bob-data"])
        self.assertIsNone(self.last_status()["body"]["error"])

    # --------------------------------------------------- a key set on the machine (#289)
    MACHINE_VALUE = "tok-set-on-the-machine"

    def secret(self, *args, stdin=""):
        """`private_ai_agent.py secret ...` as root on this machine, the value (if any) on stdin."""
        out, err = io.StringIO(), io.StringIO()
        with mock.patch.dict(os.environ, {"PRIVATE_AI_ETC": str(self.cfg.etc_dir)}), \
                mock.patch("sys.stdin", io.StringIO(stdin)), redirect_stdout(out), redirect_stderr(err):
            code = agent.main(["secret", *args])
        self.assertEqual(code, 0, err.getvalue())
        return out.getvalue()

    def set_on_machine(self, value=MACHINE_VALUE, destination="api.together.xyz"):
        self.secret("set", "provider_key", "gateway", "--destination", destination, stdin=value + "\n")

    def test_a_key_set_on_the_machine_reaches_the_gateway_and_only_its_source_is_reported(self):
        self.serve()
        self.set_on_machine()
        self.offer(4, self.settings)
        self.assertEqual(self.provider_key(), self.MACHINE_VALUE)
        self.assertEqual(self.reported_secrets(), fixture(
            "status-request-ok-workspaces-with-secret-set-on-the-machine.json")["secrets"])
        self.assertNotIn(self.MACHINE_VALUE, json.dumps(self.dashboard.requests) + "\n".join(self.logs))
        self.assertNotIn(self.MACHINE_VALUE, (self.kube / "argv.log").read_text())

    def test_the_key_set_on_the_machine_wins_over_the_dashboard_s_which_is_not_even_opened(self):
        self.offer(4, self.settings)
        self.set_on_machine()
        self.serve({**ENVELOPE, "version": 4, "value": "tok-from-the-dashboard"})
        self.nothing_new()
        self.assertEqual(self.provider_key(), self.MACHINE_VALUE)
        self.assertEqual([s["source"] for s in self.reported_secrets()], ["machine"])
        self.assertEqual(len(self.age_calls()), 1)  # the dashboard's version 3, before

    def test_after_the_machine_s_key_is_removed_the_dashboard_s_applies_again_at_the_next_poll(self):
        self.set_on_machine()
        self.offer(4, self.settings)
        self.secret("remove", "provider_key", "gateway")
        self.nothing_new()
        self.assertEqual(self.provider_key(), ENVELOPE["value"])
        self.assertEqual(self.reported_secrets(),
                         fixture("status-request-ok-workspaces-with-secret-tested-valid.json")["secrets"])

    def test_a_key_removed_from_the_machine_is_not_kept_while_nothing_can_replace_it(self):
        # Unknown is not none keeps what the gateway has, but what it has was taken off on purpose.
        for restarted, unknown in [(True, (500, None)),
                                   (False, None),  # listed, sealed to another machine key
                                   (False, (200, {"installation_id": ENVELOPE["installation"],
                                                  "secrets": []}))]:
            with self.subTest(restarted=restarted, unknown=unknown):
                self.set_on_machine()
                self.serve(ENVELOPE)
                self.offer(4, self.settings)
                self.assertEqual(self.provider_key(), self.MACHINE_VALUE)
                if restarted:
                    self.restart()
                if unknown:
                    self.dashboard.responses[("GET", "/api/agent/secrets")] = unknown
                else:
                    self.serve(ENVELOPE, fingerprint="54fa 1757 4a45 eec0 713a ade2 33ce e992")
                self.secret("remove", "provider_key", "gateway")
                self.nothing_new()
                self.assertIsNone(self.provider_key())

    def test_a_key_set_on_the_machine_needs_no_answer_from_the_dashboard(self):
        self.dashboard.responses[("GET", "/api/agent/secrets")] = (500, None)
        self.set_on_machine()
        self.offer(4, self.settings)
        self.assertEqual(self.provider_key(), self.MACHINE_VALUE)
        self.assertEqual([s["source"] for s in self.reported_secrets()], ["machine"])
        self.secret("remove", "provider_key", "gateway")
        self.nothing_new()
        self.assertIsNone(self.provider_key())
        self.assertEqual(self.reported_secrets(), [])

    def test_secret_list_says_where_each_key_comes_from_and_which_one_wins(self):
        self.offer(4, self.settings)
        self.set_on_machine()
        self.nothing_new()
        self.assertEqual(self.secret("list").splitlines(), [
            "KIND          NAME     SOURCE     DESTINATION",
            "provider_key  gateway  machine    api.together.xyz",
            "provider_key  gateway  dashboard  api.together.xyz  version 3, not used while one is set on the machine"])

    def test_a_key_set_on_the_machine_for_another_host_never_reaches_the_gateway(self):
        # Nor does the dashboard's take its place: the machine's wins, even unused.
        self.set_on_machine(destination="api.fireworks.ai")
        self.offer(4, self.settings)
        self.assertIsNone(self.provider_key())
        self.assertEqual(self.reported_secrets(), [{"kind": "provider_key", "name": "gateway", "source": "machine",
                                                    "version": None, "state": "destination_changed"}])


from test_authorities import OPENSSL  # noqa: E402  (OpenSSL 3, or None)


@unittest.skipUnless(OPENSSL, "needs OpenSSL 3")
class ApplicationSecretsTestCase(ApplyTestCase):
    """A workspace machine with the secret broker's image pinned (fake kubectl, real openssl), and the
    settings of contract/workspace/valid/application-secrets.json."""

    last_status = HardwareTest.last_status
    nothing_new = WorkspacePodsTest.nothing_new
    use_fake_cluster = WorkspacePodsTest.use_fake_cluster
    STRIPE = "sk_test_0123456789abcdef"
    STRIPE_PLACEHOLDER = "podded_placeholder_k3q7wz2n5x4m6pa2hb7ve5ty4rc3dj6s"

    def setUp(self):
        super().setUp()
        patcher = mock.patch.dict(os.environ, {"PRIVATE_AI_OPENSSL": OPENSSL})
        patcher.start()
        self.addCleanup(patcher.stop)
        self.use_fake_cluster()
        catalog = json.loads(self.cfg.tool_catalog.read_text())
        catalog["secretBroker"]["digest"] = "sha256:" + "cd" * 32
        self.cfg.tool_catalog.write_text(json.dumps(catalog))
        # backend holds STRIPE_KEY (api.stripe.com); backend and data hold SENTRY_AUTH_TOKEN (sentry.io).
        self.settings = json.loads((CONTRACT / "workspace/valid/application-secrets.json").read_text())

    def set_on_machine(self, value=STRIPE, hosts=("api.stripe.com",), name="STRIPE_KEY"):
        machine_secrets.put(self.cfg.etc_dir, "application_secret", name, sorted(hosts), value)

    def objects(self):
        return json.loads((self.kube / "objects.json").read_text())

    def get(self, kind, name):
        found = [o for o in self.objects() if o["kind"] == kind and o["metadata"]["name"] == name]
        return found[0] if found else None

    def broker_file(self, secret, field):
        obj = self.get("Secret", secret)
        return obj["stringData"][field] if "stringData" in obj else base64.b64decode(obj["data"][field]).decode()

    def authorities(self):
        secret = self.get("Secret", "secret-broker-authorities")
        return {name: base64.b64decode(data).decode() for name, data in (secret or {}).get("data", {}).items()}

    def role_file(self, alias):
        return self.get("ConfigMap", "egress-proxy-roles")["data"][f"{alias}.conf"]

    def pod_template(self, pod_id):
        return self.get("Deployment", f"pod-{pod_id}")["spec"]["template"]

    def kubectl_calls(self):
        return (self.kube / "calls.log").read_text().splitlines()



class WorkspaceApplicationSecretsTest(ApplicationSecretsTestCase):
    """Application secrets (#299, ADR 17): a value set on the machine reaches the secret broker, the
    pods of the secret's roles get its placeholder and trust the broker, and their role's bound hosts are
    routed to it."""

    def test_a_value_set_on_the_machine_reaches_the_broker_and_the_pods_get_only_its_placeholder(self):
        self.set_on_machine()
        self.offer(4, self.settings)
        self.assertIsNone(self.last_status()["body"]["error"])
        # The broker: one replica, the value with the hosts it applies to, the routed pods.
        self.assertEqual(self.get("Deployment", "secret-broker")["spec"]["replicas"], 1)
        self.assertEqual(json.loads(self.broker_file("secret-broker-values", "values.json")), {"secrets": {
            "STRIPE_KEY": {"placeholder": self.STRIPE_PLACEHOLDER, "value": self.STRIPE, "hosts": ["api.stripe.com"]}}})
        self.assertEqual(list(json.loads(self.broker_file("secret-broker-pods", "pods.json"))["pods"]), ["alice-backend"])
        # One authority, for the one host a value applies to, which the pods trust.
        authorities = self.authorities()
        self.assertEqual(sorted(authorities), ["api.stripe.com.crt", "api.stripe.com.key"])
        self.assertEqual(self.get("ConfigMap", "secret-broker-trust")["data"]["authorities.pem"],
                         authorities["api.stripe.com.crt"])
        # The proxy sends backend's pods there for that host; data's secret has no value: not routed.
        self.assertIn("never_direct allow role_backend_secret_pods role_backend_bound\n", self.role_file("backend"))
        self.assertNotIn("broker", self.role_file("data"))
        self.assertIsNotNone(self.get("NetworkPolicy", "egress-proxy-to-secret-broker"))
        # The pod: the placeholder, never the value, and the trust bundle.
        alice = self.pod_template("alice-backend")
        env = {e["name"]: e.get("value") for e in alice["spec"]["containers"][0]["env"]}
        self.assertEqual(env["STRIPE_KEY"], self.STRIPE_PLACEHOLDER)
        self.assertIn("/etc/pod-trust", json.dumps(alice))
        self.assertNotIn("/etc/pod-trust", json.dumps(self.pod_template("bob-data")))
        # The status report says what the machine did with each, never a value.
        self.assertEqual(self.last_status()["body"]["secrets"],
                         fixture("status-request-ok-workspaces-with-application-secrets.json")["secrets"])
        # The value and the authority's private half went to kubectl on stdin, with create or replace
        # (never apply, which copies an object into an annotation): never an argument or a log line.
        self.assertIn("create Secret/secret-broker-values", self.kubectl_calls())
        self.assertIn("create Secret/secret-broker-authorities", self.kubectl_calls())
        self.assertFalse([c for c in self.kubectl_calls() if re.match(r"apply Secret/secret-broker-(values|authorities)", c)])
        private = "".join(authorities["api.stripe.com.key"].splitlines()[1:-1])
        said = (self.kube / "argv.log").read_text() + "\n".join(self.logs) + json.dumps(self.statuses())
        for secret in (self.STRIPE, private):
            self.assertNotIn(secret, said)

    def test_without_an_application_secret_the_broker_runs_nothing_and_holds_nothing(self):
        self.offer(4, json.loads((CONTRACT / "workspace/valid/example.json").read_text()))
        self.assertEqual(self.get("Deployment", "secret-broker")["spec"]["replicas"], 0)
        self.assertEqual([o["metadata"]["name"] for o in self.objects()
                          if o["metadata"]["name"].startswith(("secret-broker-", "egress-proxy-to-secret-broker"))], [])
        self.assertNotIn("broker", json.dumps(self.get("ConfigMap", "egress-proxy-roles")))
        self.assertNotIn("secrets", self.last_status()["body"])

    def test_a_secret_with_no_value_on_the_machine_is_reported_missing_and_routes_nothing(self):
        self.offer(4, self.settings)
        self.assertEqual([s["state"] for s in self.last_status()["body"]["secrets"]], ["value_missing"] * 2)
        self.assertEqual(self.get("Deployment", "secret-broker")["spec"]["replicas"], 0)
        self.assertEqual(self.authorities(), {})
        # The placeholders are the settings': the pods have them, and trust nothing new.
        self.assertIn(self.STRIPE_PLACEHOLDER, json.dumps(self.pod_template("alice-backend")))
        self.assertNotIn("/etc/pod-trust", json.dumps(self.pod_template("alice-backend")))

    def test_a_replaced_value_reaches_the_broker_and_restarts_no_pod(self):
        self.set_on_machine()
        self.offer(4, self.settings)
        before = len(self.kubectl_calls())
        self.set_on_machine(value="sk_test_replaced")
        self.nothing_new()
        self.assertEqual(self.kubectl_calls()[before:], ["replace Secret/secret-broker-values"])
        self.assertIn("sk_test_replaced", self.broker_file("secret-broker-values", "values.json"))

    def test_a_host_bound_no_longer_loses_its_authority_and_the_others_keep_theirs(self):
        self.settings["roles"][0]["egressHosts"].append("files.stripe.com")
        self.settings["applicationSecrets"][0]["boundHosts"].append("files.stripe.com")
        self.set_on_machine(hosts=("api.stripe.com", "files.stripe.com"))
        self.offer(4, self.settings)
        kept = self.authorities()["api.stripe.com.crt"]
        self.assertIn("files.stripe.com.key", self.authorities())
        self.settings["applicationSecrets"][0]["boundHosts"].remove("files.stripe.com")
        self.offer(5, self.settings)
        self.assertEqual(sorted(self.authorities()), ["api.stripe.com.crt", "api.stripe.com.key"])
        self.assertEqual(self.authorities()["api.stripe.com.crt"], kept)
        self.assertEqual(self.get("ConfigMap", "secret-broker-trust")["data"]["authorities.pem"], kept)
        self.assertIn("dstdomain -n api.stripe.com\n", self.role_file("backend"))

    def test_a_host_the_settings_add_without_a_value_sealed_for_it_is_not_routed(self):
        self.settings["roles"][0]["egressHosts"].append("files.stripe.com")
        self.settings["applicationSecrets"][0]["boundHosts"].append("files.stripe.com")
        self.set_on_machine()
        self.offer(4, self.settings)
        self.assertEqual(self.last_status()["body"]["secrets"][0]["state"], "bound_hosts_changed")
        self.assertIn("dstdomain -n api.stripe.com\n", self.role_file("backend"))
        self.assertNotIn("files.stripe.com.crt", self.authorities())

    def test_lost_authorities_are_made_again_and_the_pods_that_trust_them_restart(self):
        self.set_on_machine()
        self.offer(4, self.settings)
        before = self.pod_template("alice-backend")["metadata"]["annotations"]
        (self.kube / "objects.json").write_text(json.dumps(
            [o for o in self.objects() if o["metadata"]["name"] != "secret-broker-authorities"]))
        self.nothing_new()
        self.assertIn("api.stripe.com.key", self.authorities())
        self.assertNotEqual(self.pod_template("alice-backend")["metadata"]["annotations"], before)

    def test_when_the_last_value_goes_everything_of_the_broker_goes_with_it(self):
        self.set_on_machine()
        self.offer(4, self.settings)
        machine_secrets.remove(self.cfg.etc_dir, "application_secret", "STRIPE_KEY")
        self.nothing_new()
        self.assertEqual(self.get("Deployment", "secret-broker")["spec"]["replicas"], 0)
        for kind, name in [("Secret", "secret-broker-values"), ("Secret", "secret-broker-authorities"),
                           ("Secret", "secret-broker-pods"), ("ConfigMap", "secret-broker-trust"),
                           ("NetworkPolicy", "egress-proxy-to-secret-broker")]:
            self.assertIsNone(self.get(kind, name), name)
        self.assertNotIn("broker", self.role_file("backend"))
        self.assertNotIn("/etc/pod-trust", json.dumps(self.pod_template("alice-backend")))

    def test_each_secret_s_state_is_logged_when_it_changes_never_its_value(self):
        self.set_on_machine()
        self.offer(4, self.settings)
        self.assertIn("application secret STRIPE_KEY: applied", self.logs)
        self.assertIn("application secret SENTRY_AUTH_TOKEN: value_missing", self.logs)
        count = len(self.logs)
        self.nothing_new()
        self.assertFalse([line for line in self.logs[count:] if line.startswith("application secret ")])

    def test_without_the_broker_s_image_nothing_is_routed_and_the_report_says_so(self):
        # A broker that cannot run must not be routed to: the pods would get 503 on their bound hosts.
        catalog = json.loads(self.cfg.tool_catalog.read_text())
        catalog["secretBroker"]["digest"] = None
        self.cfg.tool_catalog.write_text(json.dumps(catalog))
        self.set_on_machine()
        self.offer(4, self.settings)
        self.assertNotIn("broker", self.role_file("backend"))
        self.assertIsNone(self.get("Secret", "secret-broker-values"))
        self.assertEqual(self.authorities(), {})
        alice = json.dumps(self.pod_template("alice-backend"))
        self.assertIn(self.STRIPE_PLACEHOLDER, alice)
        self.assertNotIn("/etc/pod-trust", alice)
        self.assertEqual(self.last_status()["body"]["error"]["code"], "secret_broker_failed")
        self.assertEqual(self.agent.pod_statuses[0]["id"], "alice-backend")  # the pods were still kept

    def test_a_trust_bundle_deleted_by_hand_is_made_again(self):
        # The pods mount it, not optionally: without it a restarting pod would never start.
        self.set_on_machine()
        self.offer(4, self.settings)
        (self.kube / "objects.json").write_text(json.dumps(
            [o for o in self.objects() if o["metadata"]["name"] != "secret-broker-trust"]))
        self.nothing_new()
        self.assertIsNotNone(self.get("ConfigMap", "secret-broker-trust"))

    def test_a_value_that_cannot_be_read_changes_nothing(self):
        self.set_on_machine()
        self.offer(4, self.settings)
        before = self.objects()
        (self.cfg.etc_dir / "machine-secrets/application_secret/STRIPE_KEY.json").write_text("{not json")
        self.nothing_new()
        self.assertEqual(self.objects(), before)
        self.assertEqual(self.last_status()["body"]["error"]["code"], "secret_broker_failed")


class ApplicationSecretUseTest(ApplicationSecretsTestCase):
    """Which pods used which secret, and when (#302, ADR 17 §8): the agent reads the broker's counts with
    `secret-broker stats` and reports them with each secret the broker has. Names, counts and times
    only."""

    STATS_COMMAND = ["-n", "private-ai-broker", "exec", "deploy/secret-broker", "-c", "broker", "--",
                     "secret-broker", "stats"]

    def broker_counts(self, stats):
        (self.kube / "broker-stats.json").write_text(json.dumps(stats))

    def stats_reads(self):
        return [line for line in (self.kube / "argv.log").read_text().splitlines()
                if json.loads(line) == self.STATS_COMMAND]

    def test_the_status_report_says_which_pods_used_each_secret_and_when(self):
        self.set_on_machine()
        # The broker also counted a pod the settings no longer have and a secret they no longer name.
        self.broker_counts({"since": "2026-12-20T08:00:00Z", "secrets": {
            "STRIPE_KEY": [{"pod": "alice-backend", "injected": 12, "refused": 1, "last_used": "2026-12-20T09:30:00Z"},
                           {"pod": "gone-pod", "injected": 3, "refused": 0, "last_used": "2026-12-20T08:10:00Z"}],
            "OLD_KEY": [{"pod": "alice-backend", "injected": 1, "refused": 0, "last_used": "2026-12-20T08:05:00Z"}]}})
        self.offer(4, self.settings)
        self.assertEqual(self.last_status()["body"]["secrets"],
                         fixture("status-request-ok-workspaces-with-application-secret-use.json")["secrets"])
        self.assertEqual(len(self.stats_reads()), 1)

    def test_a_secret_the_broker_has_and_nobody_used_is_reported_unused_since_the_broker_started(self):
        self.set_on_machine()
        self.broker_counts({"since": "2026-12-20T08:00:00Z", "secrets": {}})
        self.offer(4, self.settings)
        self.assertEqual(self.reported()["STRIPE_KEY"]["use"], {"since": "2026-12-20T08:00:00Z", "pods": []})
        # A secret the broker does not have was never sent anywhere: nothing is said of its use.
        self.assertNotIn("use", self.reported()["SENTRY_AUTH_TOKEN"])

    def test_counts_that_cannot_be_read_keep_the_last_ones_and_new_ones_replace_them(self):
        self.set_on_machine()
        first = {"since": "2026-12-20T08:00:00Z", "secrets": {"STRIPE_KEY": [
            {"pod": "alice-backend", "injected": 2, "refused": 0, "last_used": "2026-12-20T08:30:00Z"}]}}
        self.broker_counts(first)
        self.offer(4, self.settings)
        # The broker restarts: no answer for a while (unknown is not none), then counts from zero.
        (self.kube / "broker-stats.json").unlink()
        self.agent.poll_once()
        self.assertEqual(self.reported()["STRIPE_KEY"]["use"]["pods"], first["secrets"]["STRIPE_KEY"])
        for broken in ("not json", {"since": "yesterday", "secrets": {}},
                       {"since": "2026-12-20T08:00:00Z", "secrets": {"STRIPE_KEY": [{"pod": "alice-backend",
                        "injected": -1, "refused": 0, "last_used": None}]}}):
            (self.kube / "broker-stats.json").write_text(broken if isinstance(broken, str) else json.dumps(broken))
            self.agent.poll_once()
            self.assertEqual(self.reported()["STRIPE_KEY"]["use"]["pods"], first["secrets"]["STRIPE_KEY"])
        self.broker_counts({"since": "2026-12-20T10:00:00Z", "secrets": {}})
        self.agent.poll_once()
        self.assertEqual(self.reported()["STRIPE_KEY"]["use"], {"since": "2026-12-20T10:00:00Z", "pods": []})

    def test_without_a_value_applied_the_broker_is_not_asked(self):
        self.broker_counts({"since": "2026-12-20T08:00:00Z", "secrets": {}})
        self.offer(4, self.settings)
        self.assertEqual(self.stats_reads(), [])
        self.assertFalse([s for s in self.last_status()["body"]["secrets"] if "use" in s])

    def reported(self):
        return {s["name"]: s for s in self.last_status()["body"]["secrets"]}


class DashboardApplicationSecretsTest(ApplicationSecretsTestCase):
    """Application secrets entered on the Keys & access page (#301, ADR 17 §7): the value sealed in the
    browser with its bound hosts, listed by GET /api/agent/secrets and opened here (fake age), reaches the
    broker for the hosts both the sealed list and the settings name. The machine's value wins."""

    def setUp(self):
        super().setUp()
        self.cfg.etc_dir.mkdir(parents=True, exist_ok=True)
        (self.cfg.etc_dir / "machine.key").write_text(
            f"# public key: {MACHINE_KEY['recipient']}\n{FAKE_AGE_PRIVATE}\n")
        patcher = mock.patch.object(agent.Agent, "machine_key", return_value=dict(MACHINE_KEY))
        patcher.start()
        self.addCleanup(patcher.stop)
        age = self.tmp / "age-bin" / "age"
        age.parent.mkdir()
        age.write_text(FAKE_AGE)
        age.chmod(0o755)
        patcher = mock.patch.dict(os.environ, {"PRIVATE_AI_AGE": str(age)})
        patcher.start()
        self.addCleanup(patcher.stop)

    def envelope(self, value=ApplicationSecretsTestCase.STRIPE, version=1, hosts=("api.stripe.com",),
                 name="STRIPE_KEY"):
        return {"v": 1, "installation": ENVELOPE["installation"], "kind": "application_secret", "name": name,
                "destination": sorted(hosts), "value": value, "version": version}

    def serve(self, *envelopes, fingerprint=SEALED_TO_US):
        self.dashboard.responses[("GET", "/api/agent/secrets")] = (200, {
            "installation_id": ENVELOPE["installation"],
            "secrets": [{"kind": e["kind"], "name": e["name"], "fingerprint": fingerprint, "ciphertext": seal(e)}
                        for e in envelopes]})

    def values(self):
        obj = self.get("Secret", "secret-broker-values")
        return json.loads(self.broker_file("secret-broker-values", "values.json"))["secrets"] if obj else {}

    def reported(self):
        return {s["name"]: s for s in self.last_status()["body"]["secrets"]}

    def restart(self):
        """The agent restarts: nothing it held in memory is left."""
        self.agent = agent.Agent(self.cfg, rand=lambda: 0.0, clock=lambda: self.now[0])

    def test_a_secret_sealed_in_the_dashboard_reaches_the_broker_and_the_pods_get_only_its_placeholder(self):
        self.serve(self.envelope(version=2),
                   {**self.envelope(name="SENTRY_AUTH_TOKEN", hosts=("sentry.io",)), "installation": "0" * 8
                    + ENVELOPE["installation"][8:]})
        self.offer(4, self.settings)
        self.assertIsNone(self.last_status()["body"]["error"])
        self.assertEqual(self.values(), {"STRIPE_KEY": {
            "placeholder": self.STRIPE_PLACEHOLDER, "value": self.STRIPE, "hosts": ["api.stripe.com"]}})
        self.assertIn("never_direct allow role_backend_secret_pods role_backend_bound\n", self.role_file("backend"))
        env = {e["name"]: e.get("value") for e in self.pod_template("alice-backend")["spec"]["containers"][0]["env"]}
        self.assertEqual(env["STRIPE_KEY"], self.STRIPE_PLACEHOLDER)
        # The second envelope names another installation: it is not used, and says so without a version.
        self.assertEqual(self.reported(), {
            "STRIPE_KEY": {"kind": "application_secret", "name": "STRIPE_KEY", "source": "dashboard",
                           "version": 2, "state": "applied"},
            "SENTRY_AUTH_TOKEN": {"kind": "application_secret", "name": "SENTRY_AUTH_TOKEN",
                                  "source": "dashboard", "version": None, "state": "invalid"}})
        said = (self.kube / "argv.log").read_text() + "\n".join(self.logs) + json.dumps(self.statuses())
        self.assertNotIn(self.STRIPE, said)
        self.assertNotIn(self.STRIPE, json.dumps([o for o in self.objects()
                                                  if o["metadata"].get("namespace") == "private-ai-pods"]))

    def test_the_status_report_matches_the_contract(self):
        self.serve(self.envelope(version=2), self.envelope(name="SENTRY_AUTH_TOKEN", hosts=("sentry.io",)),
                   fingerprint="0000 0000 0000 0000 0000 0000 0000 0000")
        self.dashboard.responses[("GET", "/api/agent/secrets")][1]["secrets"][0]["fingerprint"] = SEALED_TO_US
        self.offer(4, self.settings)
        self.assertEqual(self.last_status()["body"]["secrets"], fixture(
            "status-request-ok-workspaces-with-application-secrets-from-the-dashboard.json")["secrets"])

    def test_a_host_added_in_the_settings_only_is_never_routed_and_says_enter_it_again(self):
        self.settings["roles"][0]["egressHosts"].append("files.stripe.com")
        self.settings["applicationSecrets"][0]["boundHosts"].append("files.stripe.com")
        self.serve(self.envelope())
        self.offer(4, self.settings)
        self.assertEqual(self.reported()["STRIPE_KEY"]["state"], "bound_hosts_changed")
        self.assertEqual(self.reported()["STRIPE_KEY"]["version"], 1)
        self.assertEqual(self.values()["STRIPE_KEY"]["hosts"], ["api.stripe.com"])
        self.assertIn("dstdomain -n api.stripe.com\n", self.role_file("backend"))
        self.assertNotIn("files.stripe.com.crt", self.authorities())
        # Sealed again with both hosts: both are routed.
        self.serve(self.envelope(version=2, hosts=("api.stripe.com", "files.stripe.com")))
        self.nothing_new()
        self.assertEqual(self.reported()["STRIPE_KEY"]["state"], "applied")
        self.assertIn("dstdomain -n api.stripe.com files.stripe.com\n", self.role_file("backend"))

    def test_the_settings_can_narrow_where_a_value_goes_without_entering_it_again(self):
        self.serve(self.envelope(hosts=("api.stripe.com", "files.stripe.com")))
        self.offer(4, self.settings)
        self.assertEqual(self.reported()["STRIPE_KEY"]["state"], "applied")
        self.assertEqual(self.values()["STRIPE_KEY"]["hosts"], ["api.stripe.com"])

    def test_a_replaced_value_keeps_the_placeholder_and_restarts_no_pod(self):
        self.serve(self.envelope())
        self.offer(4, self.settings)
        template = self.pod_template("alice-backend")
        before = len(self.kubectl_calls())
        self.serve(self.envelope(value="sk_test_replaced", version=2))
        self.nothing_new()
        self.assertEqual(self.kubectl_calls()[before:], ["replace Secret/secret-broker-values"])
        self.assertEqual(self.values()["STRIPE_KEY"]["value"], "sk_test_replaced")
        self.assertEqual(self.values()["STRIPE_KEY"]["placeholder"], self.STRIPE_PLACEHOLDER)
        self.assertEqual(self.pod_template("alice-backend"), template)

    def test_a_removed_secret_stops_at_the_next_poll_and_its_version_is_never_used_again(self):
        self.serve(self.envelope(version=3))
        self.offer(4, self.settings)
        self.serve()
        self.nothing_new()
        self.assertEqual(self.values(), {})
        self.assertEqual(self.get("Deployment", "secret-broker")["spec"]["replicas"], 0)
        self.assertNotIn("broker", self.role_file("backend"))
        self.assertEqual(self.reported()["STRIPE_KEY"]["state"], "value_missing")
        # The same version served back is refused; a later one applies.
        self.serve(self.envelope(version=3))
        self.nothing_new()
        self.assertEqual(self.reported()["STRIPE_KEY"]["state"], "older_version_refused")
        self.assertEqual(self.values(), {})
        self.serve(self.envelope(version=4))
        self.nothing_new()
        self.assertEqual(self.reported()["STRIPE_KEY"]["state"], "applied")

    def test_an_older_version_is_refused_and_the_broker_keeps_the_newer_one(self):
        self.serve(self.envelope(value="sk_test_newer", version=5))
        self.offer(4, self.settings)
        self.serve(self.envelope(value="sk_test_older", version=4))
        self.nothing_new()
        self.assertEqual(self.reported()["STRIPE_KEY"]["state"], "older_version_refused")
        self.assertEqual(self.reported()["STRIPE_KEY"]["version"], 4)
        self.assertEqual(self.values()["STRIPE_KEY"]["value"], "sk_test_newer")

    def test_while_the_dashboard_cannot_be_read_after_a_restart_the_broker_keeps_what_it_has(self):
        self.serve(self.envelope(hosts=("api.stripe.com", "files.stripe.com")))
        self.offer(4, self.settings)
        self.dashboard.responses[("GET", "/api/agent/secrets")] = (500, None)
        self.restart()
        self.offer(4, self.settings)
        self.assertEqual(self.values()["STRIPE_KEY"], {
            "placeholder": self.STRIPE_PLACEHOLDER, "value": self.STRIPE, "hosts": ["api.stripe.com"]})
        self.assertIn("dstdomain -n api.stripe.com\n", self.role_file("backend"))
        # Keeping never widens: a host the settings add is not routed without the sealed list naming it.
        self.settings["roles"][0]["egressHosts"].append("sentry.example.com")
        self.settings["applicationSecrets"][0]["boundHosts"].append("sentry.example.com")
        self.offer(5, self.settings)
        self.assertEqual(self.values()["STRIPE_KEY"]["hosts"], ["api.stripe.com"])

    def test_a_secret_sealed_to_another_machine_key_is_not_opened_and_says_enter_it_again(self):
        self.serve(self.envelope(), fingerprint="0000 0000 0000 0000 0000 0000 0000 0000")
        self.offer(4, self.settings)
        self.assertEqual(self.reported()["STRIPE_KEY"], {"kind": "application_secret", "name": "STRIPE_KEY",
                                                         "source": "dashboard", "version": None,
                                                         "state": "cannot_be_opened"})
        self.assertEqual(self.values(), {})
        self.assertFalse((self.tmp / "age-bin" / "age-calls.log").exists())

    def test_the_value_set_on_the_machine_wins_and_the_dashboard_s_is_not_even_opened(self):
        self.set_on_machine(value="sk_test_machine")
        self.serve(self.envelope())
        self.offer(4, self.settings)
        self.assertEqual(self.values()["STRIPE_KEY"]["value"], "sk_test_machine")
        self.assertEqual(self.reported()["STRIPE_KEY"]["source"], "machine")
        self.assertFalse((self.tmp / "age-bin" / "age-calls.log").exists())
        # Taken off the machine: the dashboard's applies at the next poll.
        machine_secrets.remove(self.cfg.etc_dir, "application_secret", "STRIPE_KEY")
        self.nothing_new()
        self.assertEqual(self.values()["STRIPE_KEY"]["value"], self.STRIPE)
        self.assertEqual(self.reported()["STRIPE_KEY"]["source"], "dashboard")

    def test_a_value_taken_off_the_machine_is_not_kept_while_the_dashboard_cannot_be_read(self):
        self.set_on_machine(value="sk_test_machine")
        self.offer(4, self.settings)
        machine_secrets.remove(self.cfg.etc_dir, "application_secret", "STRIPE_KEY")
        self.restart()
        self.dashboard.responses[("GET", "/api/agent/secrets")] = (500, None)
        self.offer(4, self.settings)
        self.assertEqual(self.values(), {})

    def test_secret_list_shows_the_bound_hosts_the_dashboard_s_value_was_given_for(self):
        self.serve(self.envelope(version=2, hosts=("api.stripe.com", "files.stripe.com")))
        self.offer(4, self.settings)
        out = io.StringIO()
        with mock.patch.dict(os.environ, {"PRIVATE_AI_ETC": str(self.cfg.etc_dir)}), redirect_stdout(out):
            self.assertEqual(agent.main(["secret", "list"]), 0)
        self.assertIn("application_secret  STRIPE_KEY  dashboard  api.stripe.com,files.stripe.com  version 2",
                      out.getvalue())
        self.assertNotIn(self.STRIPE, out.getvalue())
