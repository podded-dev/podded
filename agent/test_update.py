"""Updating the machine to a release the client chose (#179, ADR 9).

The agent asks the dashboard which release this installation should run, fetches the package,
refuses it unless it matches the checksum the dashboard gave, runs its installer and then stops so
systemd starts it again on the new code.

Run: python3 -m unittest discover -s agent   (from the repository root)
"""
import hashlib
import io
import json
import os
import sys
import tarfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

import private_ai_agent as agent
from test_agent import AgentTestCase, fixture

RELEASE_PATH = "/api/agent/release"


def build_package(version, extra=None, complete=True):
    """A release package shaped like the real one: private-ai-<version>/installer/install.sh and
    agent/private_ai_agent.py. `extra` is {path inside the top folder: text}."""
    files = dict(extra or {})
    files.setdefault("installer/install.sh", "#!/bin/sh\nexit 0\n")
    if complete:
        files.setdefault("agent/private_ai_agent.py", "# the new agent\n")
    files.setdefault("VERSION", f"{version}\n")
    raw = io.BytesIO()
    with tarfile.open(fileobj=raw, mode="w:gz") as tar:
        for name, text in sorted(files.items()):
            data = text.encode()
            info = tarfile.TarInfo(f"private-ai-{version}/{name}")
            info.size = len(data)
            info.mode = 0o755 if name.endswith(".sh") else 0o644
            tar.addfile(info, io.BytesIO(data))
    return raw.getvalue()


class FakeReleases:
    """Serves release packages over HTTP, and records what was asked for."""

    def __init__(self):
        self.packages = {}  # path -> bytes, or "TRUNCATED"
        self.requests = []
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                outer.requests.append(self.path)
                body = outer.packages.get(self.path)
                if body is None:
                    self.send_response(404)
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                if body == "TRUNCATED":  # promise the whole package, hang up half way
                    self.send_response(200)
                    self.send_header("Content-Length", "4096")
                    self.end_headers()
                    self.wfile.write(b"not the whole thing")
                    self.close_connection = True
                    return
                self.send_response(200)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        self.server = HTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_port}"
        threading.Thread(target=self.server.serve_forever,
                         kwargs={"poll_interval": 0.01}, daemon=True).start()

    def close(self):
        self.server.shutdown()
        self.server.server_close()


class UpdateTestCase(AgentTestCase):
    def setUp(self):
        super().setUp()
        self.seed_key()
        self.releases = FakeReleases()
        self.addCleanup(self.releases.close)
        self.cfg.release_version = "0.5.0"
        self.cfg.release_root = self.tmp / "release"
        # The release the machine already runs, so its own installer is where agent.env says.
        self.here = self.cfg.release_root / "0.5.0"
        (self.here / "installer").mkdir(parents=True)
        (self.here / "installer" / "install.sh").write_text("#!/bin/sh\nexit 0\n")
        self.cfg.installer_dir = self.here / "installer"
        self.agent = agent.Agent(self.cfg, rand=lambda: 0.0)

    def publish(self, version, body=None):
        """Put a package where the dashboard will point the agent, and return what to answer with."""
        path = f"/v{version}/private-ai-{version}.tar.gz"
        package = build_package(version) if body is None else body
        self.releases.packages[path] = package
        digest = (hashlib.sha256(package).hexdigest() if isinstance(package, bytes)
                  else hashlib.sha256(build_package(version)).hexdigest())
        return {"version": version, "sha256": digest, "url": self.releases.url + path}

    def offer(self, release):
        self.dashboard.responses[("GET", RELEASE_PATH)] = (200, release)

    def installer_records_its_run(self, version):
        """Replace the published package's install.sh with one that leaves a trace when it runs."""
        marker = self.tmp / f"installed-{version}"
        script = f"#!/bin/sh\nprintf '%s\\n' \"$@\" > '{marker}'\nexit 0\n"
        path = f"/v{version}/private-ai-{version}.tar.gz"
        package = build_package(version, extra={"installer/install.sh": script})
        self.releases.packages[path] = package
        return marker, {"version": version, "sha256": hashlib.sha256(package).hexdigest(),
                        "url": self.releases.url + path}

    def release_dir(self, version):
        return self.cfg.release_root / version


class FetchAndVerifyTest(UpdateTestCase):
    def test_a_release_the_machine_does_not_run_is_fetched_verified_and_installed(self):
        marker, release = self.installer_records_its_run("0.6.0")
        self.offer(release)

        self.agent.poll_once()

        self.assertTrue(marker.exists(), "the new release's install.sh was not run")
        self.assertTrue((self.release_dir("0.6.0") / "installer" / "install.sh").exists())
        self.assertTrue((self.release_dir("0.6.0") / "agent" / "private_ai_agent.py").exists())

    def test_the_installer_is_run_from_the_new_release_with_fixed_arguments(self):
        marker, release = self.installer_records_its_run("0.6.0")
        self.offer(release)
        self.agent.poll_once()
        self.assertEqual(marker.read_text().split(), ["--no-check"])

    def test_a_release_the_machine_already_runs_is_not_fetched(self):
        self.offer(self.publish("0.5.0"))
        self.agent.poll_once()
        self.assertEqual(self.releases.requests, [])

    def test_no_release_chosen_means_nothing_happens(self):
        self.dashboard.responses[("GET", RELEASE_PATH)] = (204, None)
        self.agent.poll_once()
        self.assertEqual(self.releases.requests, [])

    def test_a_download_that_does_not_match_its_checksum_is_never_unpacked_or_run(self):
        release = self.publish("0.6.0")
        release["sha256"] = "0" * 64
        self.offer(release)

        self.agent.poll_once()

        self.assertFalse(self.release_dir("0.6.0").exists(),
                         "a package that failed its checksum was unpacked")
        self.assertEqual(self.reported_error()["code"], "update_checksum_mismatch")

    def test_a_body_cut_short_is_refused_even_when_it_hashes_to_what_was_asked(self):
        """The checksum alone would pass a prefix if someone ever asked for a prefix's hash. The
        download must refuse a body shorter than the server said it would send, on its own."""
        self.releases.packages["/short.tar.gz"] = "TRUNCATED"
        destination = self.tmp / "short.tar.gz"
        with self.assertRaises(agent.UpdateError) as caught:
            agent.download_release(self.releases.url + "/short.tar.gz",
                                   hashlib.sha256(b"not the whole thing").hexdigest(), destination)
        self.assertEqual(caught.exception.code, "update_download_failed")
        self.assertFalse(destination.exists(), "a body cut short was left on disk")

    def test_a_truncated_download_is_refused(self):
        release = self.publish("0.6.0", body="TRUNCATED")
        self.offer(release)

        self.agent.poll_once()

        self.assertFalse(self.release_dir("0.6.0").exists())
        self.assertIn(self.reported_error()["code"],
                      ("update_download_failed", "update_checksum_mismatch"))

    def test_a_download_that_is_not_there_is_refused(self):
        self.offer({"version": "0.6.0", "sha256": "a" * 64,
                    "url": self.releases.url + "/v0.6.0/private-ai-0.6.0.tar.gz"})
        self.agent.poll_once()
        self.assertEqual(self.reported_error()["code"], "update_download_failed")

    def test_a_package_without_an_installer_is_refused(self):
        version = "0.6.0"
        path = f"/v{version}/private-ai-{version}.tar.gz"
        package = build_package(version, complete=False)
        self.releases.packages[path] = package
        self.offer({"version": version, "sha256": hashlib.sha256(package).hexdigest(),
                    "url": self.releases.url + path})

        self.agent.poll_once()

        self.assertFalse(self.release_dir(version).exists())
        self.assertEqual(self.reported_error()["code"], "update_package_invalid")

    def test_a_half_made_release_folder_is_not_reused(self):
        """Only a folder that matched its checksum and holds a whole release gets the final name.
        One somebody left half made is fetched again, not run."""
        half = self.release_dir("0.6.0") / "installer"
        half.mkdir(parents=True)
        (half / "install.sh").write_text("#!/bin/sh\nexit 0\n")  # no agent/ beside it
        marker, release = self.installer_records_its_run("0.6.0")
        self.offer(release)

        self.agent.poll_once()

        self.assertTrue(self.releases.requests, "a half-made release folder was run as it was")
        self.assertTrue((self.release_dir("0.6.0") / "agent" / "private_ai_agent.py").is_file())

    def test_a_release_already_unpacked_is_reused_without_downloading_it_again(self):
        marker, release = self.installer_records_its_run("0.6.0")
        self.offer(release)
        self.agent.poll_once()
        self.releases.requests.clear()
        marker.unlink()

        # A second agent on the same machine (this one restarted, say) finds the folder in place.
        again = agent.Agent(self.cfg, rand=lambda: 0.0)
        again.poll_once()

        self.assertEqual(self.releases.requests, [], "an unpacked release was downloaded again")
        self.assertTrue(marker.exists(), "the unpacked release's installer was not run")

    def reported_error(self):
        errors = [r["body"]["error"] for r in self.dashboard.requests
                  if r["path"] == "/api/agent/status" and r["body"]["state"] == "error"]
        self.assertTrue(errors, "no error was reported")
        return errors[-1]


class RefusedAnswersTest(UpdateTestCase):
    def test_an_answer_that_is_not_a_release_is_ignored(self):
        for body in [
            {"version": "0.6.0", "sha256": "a" * 64},                      # no url
            {"version": "v0.6.0", "sha256": "a" * 64, "url": "https://x.example/p.tar.gz"},
            {"version": "0.6.0", "sha256": "A" * 64, "url": "https://x.example/p.tar.gz"},
            {"version": "0.6.0", "sha256": "a" * 64, "url": "ftp://x.example/p.tar.gz"},
            {"version": "0.6.0", "sha256": "a" * 64, "url": "https://x.example/p.tar.gz",
             "run": "rm -rf /"},                                            # unknown field
            {"version": "0.6.0; id", "sha256": "a" * 64, "url": "https://x.example/p.tar.gz"},
            "a release, honest",
            None,
        ]:
            with self.subTest(body=body):
                self.releases.requests.clear()
                self.dashboard.requests.clear()
                self.dashboard.responses[("GET", RELEASE_PATH)] = (200, body)
                agent.Agent(self.cfg, rand=lambda: 0.0).poll_once()
                self.assertEqual(self.releases.requests, [])
                self.assertFalse(any(r["path"] == "/api/agent/status" and r["body"]["state"] == "error"
                                     for r in self.dashboard.requests),
                                 "a malformed answer was reported as a failure of the machine")

    def test_a_release_whose_download_is_not_https_is_refused(self):
        self.dashboard.responses[("GET", RELEASE_PATH)] = (200, {
            "version": "0.6.0", "sha256": "a" * 64,
            "url": "http://releases.example.com/v0.6.0/private-ai-0.6.0.tar.gz"})
        self.agent.poll_once()
        self.assertEqual(self.releases.requests, [])

    def test_the_signed_address_a_release_redirects_to_is_followed(self):
        # Every release asset on GitHub redirects to a signed address whose query carries sp, sig and
        # a jwt. A rule without a query refuses all of them, and no machine can update itself: the
        # agent reports update_download_failed with nothing but "HTTPError" to go on.
        signed = ("https://release-assets.githubusercontent.com/github-production-release-asset/"
                  "1451168283/6e80c788?sp=r&sv=2018-11-09&se=2026-11-18T23%3A10%3A01Z"
                  "&sig=3gyGuteHrrh%2FJoksmqBMBbuTGnRCLJKT%3D&jwt=eyJ0eXAi.OiJKV1Qi.LCJhbGci")
        self.assertTrue(agent._release_url_allowed(signed))

    def test_an_address_this_agent_would_not_have_fetched_from_is_refused(self):
        for url in ("http://evil.example.com/private-ai-0.6.0.tar.gz",  # not https, not this machine
                    "file:///etc/passwd",
                    "https://exa mple.com/x.tar.gz",
                    "https://example.com/x.tar.gz\nhttps://evil.example.com/x"):
            self.assertFalse(agent._release_url_allowed(url), url)

    def test_a_failed_download_says_what_the_server_answered(self):
        # "HTTPError" on its own does not say whether the release is missing, refused, or a redirect
        # the agent would not follow.
        import urllib.error
        self.assertEqual(agent._why_download_failed(
            urllib.error.HTTPError("https://x/y", 404, "Not Found", {}, None)), "HTTPError 404")
        self.assertEqual(agent._why_download_failed(OSError("no route")), "OSError")

    def test_a_revoked_key_stops_updates(self):
        self.dashboard.responses[("GET", RELEASE_PATH)] = (401, None)
        self.agent.poll_once()
        self.assertTrue(self.agent.revoked)

        self.offer(self.publish("0.6.0"))
        self.agent.poll_once()
        self.assertEqual(self.releases.requests, [], "a revoked agent still updated itself")


class AfterTheUpdateTest(UpdateTestCase):
    def test_the_agent_stops_after_a_successful_update_so_systemd_starts_the_new_code(self):
        self.offer(self.installer_records_its_run("0.6.0")[1])
        self.agent.poll_once()
        self.assertTrue(self.agent.replaced_itself)

    def test_run_returns_instead_of_polling_on_with_the_code_it_just_replaced(self):
        self.offer(self.installer_records_its_run("0.6.0")[1])
        self.agent.run()  # returns: without the update it would loop for ever
        self.assertTrue(self.agent.replaced_itself)

    def test_an_update_that_fails_leaves_the_agent_running(self):
        version = "0.6.0"
        path = f"/v{version}/private-ai-{version}.tar.gz"
        package = build_package(version, extra={"installer/install.sh": "#!/bin/sh\nexit 3\n"})
        self.releases.packages[path] = package
        self.offer({"version": version, "sha256": hashlib.sha256(package).hexdigest(),
                    "url": self.releases.url + path})

        self.agent.poll_once()

        self.assertFalse(self.agent.replaced_itself)
        errors = [r["body"]["error"] for r in self.dashboard.requests
                  if r["path"] == "/api/agent/status" and r["body"]["state"] == "error"]
        self.assertEqual(errors[-1]["code"], "update_install_failed")

    def test_a_failed_update_is_tried_again_later_not_on_every_poll(self):
        version = "0.6.0"
        path = f"/v{version}/private-ai-{version}.tar.gz"
        package = build_package(version, extra={"installer/install.sh": "#!/bin/sh\nexit 3\n"})
        self.releases.packages[path] = package
        self.offer({"version": version, "sha256": hashlib.sha256(package).hexdigest(),
                    "url": self.releases.url + path})
        now = [1000.0]
        self.agent.clock = lambda: now[0]

        self.agent.poll_once()
        runs = len([r for r in self.dashboard.requests
                    if r["path"] == "/api/agent/status" and r["body"]["state"] == "error"])
        self.agent.poll_once()
        self.assertEqual(
            len([r for r in self.dashboard.requests
                 if r["path"] == "/api/agent/status" and r["body"]["state"] == "error"]),
            runs, "a failed update was tried again on the very next poll")

        now[0] += agent.RETRY_MAX_SECONDS
        self.agent.poll_once()
        self.assertGreater(
            len([r for r in self.dashboard.requests
                 if r["path"] == "/api/agent/status" and r["body"]["state"] == "error"]),
            runs, "a failed update was never tried again")


class ReportedReleaseTest(UpdateTestCase):
    def test_every_report_says_which_release_the_machine_runs(self):
        self.agent.report_status("ok")
        report = [r for r in self.dashboard.requests if r["path"] == "/api/agent/status"][-1]
        self.assertEqual(report["body"]["release_version"], "0.5.0")

    def test_a_machine_installed_from_a_checkout_reports_no_release(self):
        self.cfg.release_version = ""
        agent.Agent(self.cfg, rand=lambda: 0.0).report_status("ok")
        report = [r for r in self.dashboard.requests if r["path"] == "/api/agent/status"][-1]
        self.assertNotIn("release_version", report["body"])

    def test_the_report_matches_the_contract_fixture(self):
        self.assertEqual(fixture("status-request-ok-with-release.json")["release_version"], "0.6.0")


class RealPackageTest(UpdateTestCase):
    """Against a package built the way a release really is, not one shaped by hand: if the builder
    and the agent ever disagree about the layout, an update would fail on a client's machine."""

    def test_a_package_from_the_release_builder_unpacks_into_a_runnable_release(self):
        repo = Path(__file__).resolve().parent.parent
        sys.path.insert(0, str(repo / "release"))
        try:
            import build_release
        finally:
            sys.path.pop(0)
        out = self.tmp / "built"
        archive = Path(build_release.build("9.9.9-test", str(out), str(repo)))

        release_dir = self.tmp / "unpacked"
        agent.unpack_release(archive, release_dir)

        # What install.sh and the agent each reach for afterwards.
        self.assertTrue((release_dir / "installer" / "install.sh").is_file())
        self.assertTrue((release_dir / "agent" / "private_ai_agent.py").is_file())
        self.assertTrue((release_dir / "agent" / "pods.py").is_file())
        self.assertTrue((release_dir / "agent" / "git_access.py").is_file())
        self.assertTrue((release_dir / "dashboard" / "lib" / "tool-catalog.data.json").is_file())
        # The version install.sh writes into agent.env: $HERE/../VERSION, next to installer/.
        self.assertEqual((release_dir / "VERSION").read_text().strip(), "9.9.9-test")

    def test_the_checksum_the_builder_publishes_is_the_one_the_agent_checks(self):
        repo = Path(__file__).resolve().parent.parent
        sys.path.insert(0, str(repo / "release"))
        try:
            import build_release
        finally:
            sys.path.pop(0)
        out = self.tmp / "built-sha"
        archive = Path(build_release.build("9.9.9-test", str(out), str(repo)))
        published = Path(str(archive) + ".sha256").read_text().split()[0]

        self.releases.packages["/p.tar.gz"] = archive.read_bytes()
        # The published checksum verifies; one character out does not.
        agent.download_release(self.releases.url + "/p.tar.gz", published, self.tmp / "ok.tar.gz")
        with self.assertRaises(agent.UpdateError) as caught:
            agent.download_release(self.releases.url + "/p.tar.gz", "0" * 64, self.tmp / "no.tar.gz")
        self.assertEqual(caught.exception.code, "update_checksum_mismatch")
        self.assertFalse((self.tmp / "no.tar.gz").exists())


class SettingsComeAfterTheUpdateTest(UpdateTestCase):
    def test_no_settings_are_applied_on_the_poll_that_replaced_the_agent(self):
        self.offer(self.installer_records_its_run("0.6.0")[1])
        self.dashboard.responses[("GET", "/api/agent/settings")] = (
            200, fixture("settings-response.json"))
        seen = []
        self.agent.on_settings = lambda version, settings: seen.append(version)

        self.agent.poll_once()

        self.assertEqual(seen, [], "settings were applied with code that was being replaced")


if __name__ == "__main__":
    unittest.main()
