"""Tests for audit_log: the machine's audit log (#154), from the proxy's and the relay's log files and the
agent's own pod events, kept in a root-only folder, one file of JSON lines per day.

Run: python3 -m unittest discover -s agent   (from the repository root)
"""
import json
import os
import shutil
import tempfile
import unittest
from pathlib import Path

import audit_log

NOW = 1798538400.0  # 2026-12-29T10:00:00Z


def squid(when, pod, host, port=443, method="CONNECT", result="TCP_TUNNEL/200"):
    return f"{when[:19]}Z pod={pod} client=10.42.0.15 {method} {host}:{port} {result}"


def relay(pod, repo, command, outcome):
    return f"2026-12-29 09:00:00,123 pod={pod} repo={repo} {command} {outcome}"


class AuditLogTest(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.dir)
        self.now = [NOW]
        self.folder = self.dir / "log" / "audit"
        self.audit = self.new_audit()

    def new_audit(self, retention_days=90):
        return audit_log.AuditLog(self.folder, self.dir / "state" / "audit-state.json", self.dir / "pods",
                                  clock=lambda: self.now[0], retention_days=retention_days)

    def write_log(self, namespace, container, *lines, pod="p-1", uid="u1", stream="stdout"):
        """Lines of a container's log file, as the kubelet keeps it: (kubelet time, text) pairs."""
        folder = self.dir / "pods" / f"{namespace}_{pod}_{uid}" / container
        folder.mkdir(parents=True, exist_ok=True)
        with open(folder / "0.log", "a") as handle:
            for time, text in lines:
                handle.write(f"{time} {stream} F {text}\n")

    def proxy(self, *lines, **where):
        self.write_log("private-ai-egress", "squid", *[(line[:19] + ".250000001Z", line) for line in lines], **where)

    def git(self, time, *lines):
        self.write_log("private-ai-git", "relay", *[(time, line) for line in lines], stream="stderr")

    def records(self):
        found = []
        for path in sorted(self.folder.glob("*.jsonl")):
            found.extend(json.loads(line) for line in path.read_text().splitlines())
        return found

    # ------------------------------------------------------------ connections and git operations
    def test_every_connection_is_recorded_with_its_time_pod_host_port_and_outcome(self):
        self.proxy(squid("2026-12-29T09:00:00Z", "alice-backend", "github.com"),
                   squid("2026-12-29T09:00:01Z", "alice-backend", "crates.io", result="TCP_DENIED/403"),
                   squid("2026-12-29T09:00:02Z", "alice-backend", "crates.io", port=80, method="GET",
                         result="TCP_DENIED/403"),
                   # No or wrong credentials: the name is the client's word, never recorded as a pod.
                   squid("2026-12-29T09:00:03Z", "bob-data", "evil.example.com", result="TCP_DENIED/407"),
                   squid("2026-12-29T09:00:04Z", "-", "evil.example.com", result="TCP_DENIED/407"),
                   # A preview's identity is recorded as the preview.
                   squid("2026-12-29T09:00:05Z", "pv.3k9q2m7x0a", "registry.npmjs.org"),
                   "squid's own line, not a connection")
        new = self.audit.collect()
        self.assertEqual(self.records(), [
            {"time": "2026-12-29T09:00:00.250000Z", "kind": "connection", "pod": "alice-backend",
             "method": "CONNECT", "host": "github.com", "port": 443, "outcome": "allowed"},
            {"time": "2026-12-29T09:00:01.250000Z", "kind": "connection", "pod": "alice-backend",
             "method": "CONNECT", "host": "crates.io", "port": 443, "outcome": "refused"},
            {"time": "2026-12-29T09:00:02.250000Z", "kind": "connection", "pod": "alice-backend",
             "method": "GET", "host": "crates.io", "port": 80, "outcome": "refused"},
            {"time": "2026-12-29T09:00:03.250000Z", "kind": "connection", "pod": None,
             "method": "CONNECT", "host": "evil.example.com", "port": 443, "outcome": "refused"},
            {"time": "2026-12-29T09:00:04.250000Z", "kind": "connection", "pod": None,
             "method": "CONNECT", "host": "evil.example.com", "port": 443, "outcome": "refused"},
            {"time": "2026-12-29T09:00:05.250000Z", "kind": "connection", "preview": "pv3k9q2m7x0a",
             "method": "CONNECT", "host": "registry.npmjs.org", "port": 443, "outcome": "allowed"},
        ])
        self.assertEqual(new.records, self.records())
        self.assertEqual(new.found, {"egress-proxy"})
        self.assertNotIn("10.42.0.15", "".join(p.read_text() for p in self.folder.iterdir()))

    def test_every_fetch_and_push_is_recorded_with_its_pod_repository_and_outcome(self):
        self.git("2026-12-29T09:00:00.1Z",
                 relay("alice-backend", "https://github.com/acme/api.git", "git-upload-pack", "allowed"))
        self.git("2026-12-29T09:00:01.1Z",
                 relay("alice-backend", "https://github.com/acme/api.git", "git-receive-pack",
                       "refused: this repository is read-only for this pod"),
                 relay("bob-data", "https://github.com/acme/api.git", "git-receive-pack",
                       "refused: unknown pod or wrong token"),
                 relay("pv.3k9q2m7x0a", "https://github.com/acme/api.git", "git-upload-pack", "allowed"),
                 "2026-12-29 09:00:02,000 refused: not a git request",
                 "2026-12-29 09:00:02,000 verify repo=https://github.com/acme/api.git: ok")
        self.audit.collect()
        self.assertEqual(self.records(), [
            {"time": "2026-12-29T09:00:00.100000Z", "kind": "git", "pod": "alice-backend",
             "repo": "https://github.com/acme/api.git", "operation": "fetch", "outcome": "allowed"},
            {"time": "2026-12-29T09:00:01.100000Z", "kind": "git", "pod": "alice-backend",
             "repo": "https://github.com/acme/api.git", "operation": "push", "outcome": "refused",
             "reason": "this repository is read-only for this pod"},
            {"time": "2026-12-29T09:00:01.100000Z", "kind": "git", "pod": None,
             "repo": "https://github.com/acme/api.git", "operation": "push", "outcome": "refused",
             "reason": "unknown pod or wrong token"},
            {"time": "2026-12-29T09:00:01.100000Z", "kind": "git", "preview": "pv3k9q2m7x0a",
             "repo": "https://github.com/acme/api.git", "operation": "fetch", "outcome": "allowed"},
        ])

    def test_every_agent_action_is_recorded_with_its_pod_agent_tool_and_command_or_path(self):
        self.write_log("private-ai-actions", "collector", *[("2026-12-29T09:00:00.5Z", line) for line in (
            'action pod=alice-backend {"agent": "claude-code", "tool": "Bash", "command": "npm test"}',
            'action pod=alice-backend {"agent": "claude-code", "tool": "Write", "path": "/home/dev/app/a.ts"}',
            'action pod=alice-backend {"agent": "claude-code", "tool": null}',
            'action pod=alice-backend {"agent": null, "tool": "Bash", "command": "ls"}',
            "refused: unknown pod or wrong token",
            "agent actions collector: listening on 4318",
            # Only what the collector writes: anything else on the line is not an action.
            'action pod=alice-backend {"agent": "claude-code", "tool": "Bash", "output": "the file"}',
            'action pod=alice-backend {"agent": "claude-code", "tool": "Bash", "command": 42}',
            'action pod=Not_A_Pod {"agent": "claude-code", "tool": "Bash"}',
            "action pod=alice-backend not json",
            'action pod=alice-backend ["a list"]')])
        new = self.audit.collect()
        self.assertEqual(self.records(), [
            {"time": "2026-12-29T09:00:00.500000Z", "kind": "action", "pod": "alice-backend",
             "agent": "claude-code", "tool": "Bash", "command": "npm test"},
            {"time": "2026-12-29T09:00:00.500000Z", "kind": "action", "pod": "alice-backend",
             "agent": "claude-code", "tool": "Write", "path": "/home/dev/app/a.ts"},
            {"time": "2026-12-29T09:00:00.500000Z", "kind": "action", "pod": "alice-backend",
             "agent": "claude-code", "tool": None},
            {"time": "2026-12-29T09:00:00.500000Z", "kind": "action", "pod": "alice-backend",
             "agent": None, "tool": "Bash", "command": "ls"},
        ])
        self.assertEqual(new.found, {"agent-actions"})

    def test_a_lost_stretch_of_the_collectors_log_is_a_gap_of_agent_actions(self):
        line = 'action pod=alice-backend {"agent": "claude-code", "tool": "Bash", "command": "ls"}'
        self.write_log("private-ai-actions", "collector", ("2026-12-29T09:00:00.5Z", line))
        self.audit.collect()
        shutil.rmtree(self.dir / "pods" / "private-ai-actions_p-1_u1")
        self.audit.collect()
        self.assertEqual(self.records()[-1]["kind"], "gap")
        self.assertEqual(self.records()[-1]["source"], "agent-actions")

    def test_every_mcp_tool_call_is_recorded_with_its_pod_server_tool_outcome_and_status(self):
        self.write_log("private-ai-mcp", "relay", *[("2026-12-29T09:00:00.5Z", line) for line in (
            "call pod=alice-backend server=linear tool=list_issues outcome=allowed status=200",
            "call pod=alice-backend server=linear tool=delete_issue outcome=blocked status=-",
            "call pod=bob-data server=linear tool=list_issues outcome=no_token status=-",
            "call pod=alice-backend server=linear tool=list_issues outcome=failed status=401",
            "call pod=alice-backend server=linear tool=list_issues outcome=failed status=-",
            "call pod=alice-backend server=linear tool=- outcome=blocked status=-",  # not a name: not kept
            # Not a call to a tool of one of the pod's servers, or not the relay's line.
            "call pod=alice-backend server=github tool=list_issues outcome=unknown_tool",
            "list pod=alice-backend server=linear tool=- outcome=token_refused",
            "refused pod=- server=- tool=- outcome=unknown_pod",
            "mcp relay: listening on :8000",
            "call pod=Not_A_Pod server=linear tool=list_issues outcome=allowed status=200",
            "call pod=alice-backend server=Not_A_Server tool=list_issues outcome=allowed status=200",
            "call pod=alice-backend server=linear tool=list_issues outcome=allowed status=200 query=secret",
            "call pod=alice-backend server=linear tool=list_issues outcome=ok status=200",
            "call pod=alice-backend server=linear tool=list_issues outcome=allowed status=20")])
        new = self.audit.collect()
        call = {"time": "2026-12-29T09:00:00.500000Z", "kind": "mcp", "pod": "alice-backend", "server": "linear",
                "tool": "list_issues"}
        self.assertEqual(self.records(), [
            {**call, "outcome": "allowed", "status": 200},
            {**call, "tool": "delete_issue", "outcome": "blocked", "status": None},
            {**call, "pod": "bob-data", "outcome": "no_token", "status": None},
            {**call, "outcome": "failed", "status": 401},
            {**call, "outcome": "failed", "status": None},
            {**call, "tool": None, "outcome": "blocked", "status": None},
        ])
        self.assertEqual(new.found, {"mcp-relay"})

    def test_a_lost_stretch_of_the_mcp_relays_log_is_a_gap_of_mcp_relay(self):
        line = "call pod=alice-backend server=linear tool=list_issues outcome=allowed status=200"
        self.write_log("private-ai-mcp", "relay", ("2026-12-29T09:00:00.5Z", line))
        self.audit.collect()
        shutil.rmtree(self.dir / "pods" / "private-ai-mcp_p-1_u1")
        self.audit.collect()
        self.assertEqual(self.records()[-1]["kind"], "gap")
        self.assertEqual(self.records()[-1]["source"], "mcp-relay")

    def test_nothing_is_recorded_twice_across_a_restart_of_the_agent(self):
        self.proxy(squid("2026-12-29T09:00:00Z", "alice-backend", "github.com"))
        self.audit.collect()
        self.audit = self.new_audit()
        self.proxy(squid("2026-12-29T09:00:01Z", "alice-backend", "github.com"))
        self.assertEqual(len(self.audit.collect().records), 1)
        self.assertEqual(len(self.records()), 2)

    def test_a_lost_stretch_is_recorded_as_a_gap_of_its_source(self):
        self.proxy(squid("2026-12-29T09:00:00Z", "alice-backend", "github.com"))
        self.audit.collect()
        shutil.rmtree(self.dir / "pods" / "private-ai-egress_p-1_u1")
        self.audit.collect()
        self.assertEqual(self.records()[-1], {"time": "2026-12-29T10:00:00.000000Z", "kind": "gap",
                                              "source": "egress-proxy", "since": "2026-12-29T09:00:00.250000Z",
                                              "until": None})

    def test_each_record_is_in_the_file_of_its_day_in_a_folder_only_root_can_read(self):
        self.proxy(squid("2026-12-28T23:59:59Z", "alice-backend", "github.com"),
                   squid("2026-12-29T00:00:00Z", "alice-backend", "github.com"))
        self.audit.collect()
        self.assertEqual(sorted(p.name for p in self.folder.iterdir()), ["2026-12-28.jsonl", "2026-12-29.jsonl"])
        self.assertEqual(oct(self.folder.stat().st_mode & 0o777), "0o700")
        for path in self.folder.iterdir():
            self.assertEqual(oct(path.stat().st_mode & 0o777), "0o600")
        self.assertEqual(oct((self.dir / "state" / "audit-state.json").stat().st_mode & 0o777), "0o600")

    def test_a_folder_made_too_open_is_closed_again(self):
        self.folder.mkdir(parents=True)
        os.chmod(self.folder, 0o755)
        self.proxy(squid("2026-12-29T09:00:00Z", "alice-backend", "github.com"))
        self.audit.collect()
        self.assertEqual(oct(self.folder.stat().st_mode & 0o777), "0o700")

    def test_no_log_found_is_no_source_found(self):
        self.assertEqual(self.audit.collect().found, set())

    def test_a_host_given_as_an_ipv6_address_is_recorded_too(self):
        self.proxy(squid("2026-12-29T09:00:00Z", "alice-backend", "[2001:db8::1]", result="TCP_DENIED/403"))
        self.audit.collect()
        self.assertEqual([(r["host"], r["port"]) for r in self.records()], [("[2001:db8::1]", 443)])

    def test_a_log_that_cannot_be_written_records_nothing_and_reads_again_next_time(self):
        self.proxy(squid("2026-12-29T09:00:00Z", "alice-backend", "github.com"))
        self.folder.parent.mkdir(parents=True)
        self.folder.write_text("not a folder")
        self.assertEqual(self.audit.collect(), audit_log.Collected([], set()))
        self.folder.unlink()
        self.assertEqual(len(self.audit.collect().records), 1)

    # ------------------------------------------------------------------------------ pod events
    def observe(self, *statuses, version=4, roles=None, existed=(), deleted=()):
        roles = roles or {}
        self.audit.observe_pods([{"id": pod_id, "state": state, "reason": reason}
                                 for pod_id, state, reason in statuses],
                                {pod_id: roles.get(pod_id, "backend") for pod_id, _, _ in statuses},
                                version, set(existed), set(deleted))

    def events(self):
        return [{k: v for k, v in r.items() if k != "time"} for r in self.records() if r["kind"] == "pod"]

    def test_a_pod_is_recorded_as_it_is_created_started_stopped_failed_and_deleted(self):
        self.observe(("alice-backend", "creating", None))
        self.observe(("alice-backend", "creating", None))
        self.observe(("alice-backend", "ready", None), existed={"alice-backend"})
        self.observe(("alice-backend", "stopped", None), version=5, existed={"alice-backend"})
        self.observe(("alice-backend", "creating", None), version=6, existed={"alice-backend"})
        self.observe(("alice-backend", "failed", "An image could not be pulled."), existed={"alice-backend"},
                     version=6)
        self.observe(version=7, existed={"alice-backend"}, deleted={"alice-backend"})
        self.assertEqual(self.events(), [
            {"kind": "pod", "pod": "alice-backend", "event": "created", "role": "backend", "version": 4},
            {"kind": "pod", "pod": "alice-backend", "event": "started", "role": "backend", "version": 4},
            {"kind": "pod", "pod": "alice-backend", "event": "stopped", "role": "backend", "version": 5},
            {"kind": "pod", "pod": "alice-backend", "event": "failed", "role": "backend", "version": 6,
             "reason": "An image could not be pulled."},
            {"kind": "pod", "pod": "alice-backend", "event": "deleted", "role": "backend", "version": 7},
        ])
        self.assertEqual(self.records()[0]["time"], "2026-12-29T10:00:00.000000Z")

    def test_a_pod_that_was_there_before_the_audit_log_is_not_recorded_as_created(self):
        """An agent from before #154 updated in place: its pods run already."""
        self.observe(("alice-backend", "ready", None), existed={"alice-backend"})
        self.assertEqual(self.events(), [])
        self.observe(("alice-backend", "stopped", None), existed={"alice-backend"})
        self.assertEqual([e["event"] for e in self.events()], ["stopped"])

    def test_a_pod_not_deleted_yet_is_kept_until_it_is(self):
        self.observe(("alice-backend", "ready", None))
        # Its removal waits (its gateway key could not be revoked): still there.
        self.observe(existed={"alice-backend"})
        self.assertEqual([e["event"] for e in self.events()], ["created", "started"])
        # A pod already gone from the cluster (deleted by hand) is deleted too.
        self.audit = self.new_audit()
        self.observe()
        self.assertEqual([e["event"] for e in self.events()], ["created", "started", "deleted"])

    # ------------------------------------------------------------------- retention and export
    def test_files_older_than_the_retention_limit_are_deleted(self):
        self.folder.mkdir(parents=True)
        for day in ("2026-09-29", "2026-09-30", "2026-10-01", "2026-12-29", "notes"):
            (self.folder / f"{day}.jsonl").write_text("")
        self.audit = self.new_audit(retention_days=90)
        self.audit.prune()
        # 90 days: today and the 89 before it.
        self.assertEqual(sorted(p.name for p in self.folder.iterdir()),
                         ["2026-10-01.jsonl", "2026-12-29.jsonl", "notes.jsonl"])

    def test_a_period_is_exported_in_time_order_as_json_lines(self):
        self.folder.mkdir(parents=True)
        (self.folder / "2026-11-30.jsonl").write_text('{"time": "2026-11-30T12:00:00.000000Z", "kind": "gap"}\n')
        (self.folder / "2026-12-01.jsonl").write_text(
            '{"time": "2026-12-01T10:00:00.000000Z", "kind": "pod"}\n'
            '{"time": "2026-12-01T09:00:00.000000Z", "kind": "connection"}\n')
        (self.folder / "2026-12-02.jsonl").write_text('{"time": "2026-12-02T00:00:00.000000Z", "kind": "git"}\n')
        lines = list(audit_log.export(self.folder, "2026-12-01", "2026-12-01"))
        self.assertEqual([json.loads(line)["kind"] for line in lines], ["connection", "pod"])
        self.assertEqual(len(list(audit_log.export(self.folder, "2026-12-01"))), 3)


if __name__ == "__main__":
    unittest.main()
