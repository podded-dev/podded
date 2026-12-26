"""Each developer's own token for an MCP server (#347, ADR 20), through the whole agent: sealed in their
browser through a connect link, listed by GET /api/agent/secrets as `mcp_token` `<server>_<pod id>`, opened
here (test_agent.py's fake age) and given to the MCP relay only, keyed by pod (fake kubectl). The token set
on the machine for a pod wins.

Run: python3 -m unittest discover -s agent   (from the repository root)
"""
import json
import os
import unittest
from unittest import mock

import machine_secrets
import private_ai_agent as agent
import test_agent as base  # its test cases are reached through the module, so they are not run twice


class McpTokensTest(base.ApplyTestCase):
    last_status = base.HardwareTest.last_status
    nothing_new = base.WorkspacePodsTest.nothing_new
    use_fake_cluster = base.WorkspacePodsTest.use_fake_cluster
    ALICE = "lin_api_alice0123456789"
    BOB = "lin_api_bob0123456789"

    def setUp(self):
        super().setUp()
        self.use_fake_cluster()
        self.cfg.etc_dir.mkdir(parents=True, exist_ok=True)
        (self.cfg.etc_dir / "machine.key").write_text(
            f"# public key: {base.MACHINE_KEY['recipient']}\n{base.FAKE_AGE_PRIVATE}\n")
        patcher = mock.patch.object(agent.Agent, "machine_key", return_value=dict(base.MACHINE_KEY))
        patcher.start()
        self.addCleanup(patcher.stop)
        age = self.tmp / "age-bin" / "age"
        age.parent.mkdir()
        age.write_text(base.FAKE_AGE)
        age.chmod(0o755)
        patcher = mock.patch.dict(os.environ, {"PRIVATE_AI_AGE": str(age)})
        patcher.start()
        self.addCleanup(patcher.stop)
        # Both pods are backend's, and backend's pods use Linear.
        self.settings = json.loads((base.CONTRACT / "workspace/valid/mcp-servers.json").read_text())
        self.settings["pods"][1]["role"] = "backend"

    def envelope(self, pod="alice-backend", value=ALICE, version=1, server="linear", host="mcp.linear.app"):
        return {"v": 1, "installation": base.ENVELOPE["installation"], "kind": "mcp_token",
                "name": f"{server}_{pod}", "destination": host, "value": value, "version": version}

    def serve(self, *envelopes, **listed_as):
        self.dashboard.responses[("GET", "/api/agent/secrets")] = (200, {
            "installation_id": base.ENVELOPE["installation"],
            "secrets": [{"kind": e["kind"], "name": listed_as.get(e["name"], e["name"]),
                         "fingerprint": base.SEALED_TO_US, "ciphertext": base.seal(e)} for e in envelopes]})

    def restart(self):
        """The agent restarts: nothing it held in memory is left."""
        self.agent = agent.Agent(self.cfg, rand=lambda: 0.0, clock=lambda: self.now[0])

    def objects(self, namespace):
        return [o for o in json.loads((self.kube / "objects.json").read_text())
                if o["metadata"].get("namespace") == namespace]

    def relay(self):
        """What the relay was given: {pod id: {server: {"token": …} or {}}}, or None without its Secret."""
        found = [o for o in self.objects("private-ai-mcp") if o["metadata"]["name"] == "mcp-relay-servers"]
        return json.loads(found[0]["stringData"]["servers.json"])["pods"] if found else None

    def reported(self):
        return {s["name"]: s for s in self.last_status()["body"].get("secrets", [])}

    def test_each_developers_token_reaches_the_relay_for_their_pod_only_and_never_a_pod(self):
        self.serve(self.envelope(version=2), self.envelope("bob-data", self.BOB))
        self.offer(4, self.settings)
        self.assertIsNone(self.last_status()["body"]["error"])
        self.assertEqual(self.relay(), {"alice-backend": {"linear": {"token": self.ALICE}},
                                        "bob-data": {"linear": {"token": self.BOB}}})
        self.assertEqual(self.reported()["linear_alice-backend"], {
            "kind": "mcp_token", "name": "linear_alice-backend", "source": "dashboard", "version": 2,
            "state": "applied"})
        in_pods = self.objects("private-ai-pods")
        self.assertTrue(in_pods)
        said = (json.dumps(in_pods) + (self.kube / "argv.log").read_text() + "\n".join(self.logs)
                + json.dumps(self.statuses()))
        self.assertNotIn(self.ALICE, said)
        self.assertNotIn(self.BOB, said)

    def test_a_pod_whose_developer_gave_no_token_is_not_connected(self):
        self.serve(self.envelope())
        self.offer(4, self.settings)
        self.assertEqual(self.relay(), {"alice-backend": {"linear": {"token": self.ALICE}},
                                        "bob-data": {"linear": {}}})
        self.assertNotIn("linear_bob-data", self.reported())

    def test_a_token_sealed_for_one_pod_is_never_used_for_another(self):
        # A dashboard that lists Alice's sealed token as Bob's: the pod is sealed with the value.
        self.serve(self.envelope(), **{"linear_alice-backend": "linear_bob-data"})
        self.offer(4, self.settings)
        self.assertEqual(self.relay(), {"alice-backend": {"linear": {}}, "bob-data": {"linear": {}}})
        self.assertEqual(self.reported()["linear_bob-data"]["state"], "invalid")

    def test_a_token_sealed_for_another_host_than_its_servers_is_never_sent(self):
        self.serve(self.envelope(host="evil.example.com"))
        self.offer(4, self.settings)
        self.assertEqual(self.relay()["alice-backend"], {"linear": {}})
        self.assertEqual(self.reported()["linear_alice-backend"]["state"], "destination_changed")

    def test_a_token_removed_in_the_dashboard_leaves_the_relay_at_that_poll(self):
        self.serve(self.envelope())
        self.offer(4, self.settings)
        self.serve()
        self.nothing_new()
        self.assertEqual(self.relay()["alice-backend"], {"linear": {}})
        self.assertEqual(self.reported(), {})
        # The same sealed token served again is refused: it was removed.
        self.serve(self.envelope())
        self.nothing_new()
        self.assertEqual(self.relay()["alice-backend"], {"linear": {}})
        self.assertEqual(self.reported()["linear_alice-backend"]["state"], "older_version_refused")

    def test_a_deleted_pods_token_is_never_used_for_a_later_pod_of_the_same_id(self):
        self.serve(self.envelope(), self.envelope("bob-data", self.BOB))
        self.offer(4, self.settings)
        alice, bob = self.settings["pods"]
        self.settings["pods"] = [alice]
        self.offer(5, self.settings)
        self.assertEqual(self.relay(), {"alice-backend": {"linear": {"token": self.ALICE}}})
        # A pod with Bob's id again, for someone else, while the dashboard still lists Bob's token.
        self.settings["pods"] = [alice, {**bob, "owner": "Carol"}]
        self.offer(6, self.settings)
        self.assertEqual(self.relay()["bob-data"], {"linear": {}})
        self.assertEqual(self.reported()["linear_bob-data"]["state"], "older_version_refused")
        # Carol connects her own through a new link: the next version.
        self.serve(self.envelope(), self.envelope("bob-data", "lin_api_carol", version=2))
        self.nothing_new()
        self.assertEqual(self.relay()["bob-data"], {"linear": {"token": "lin_api_carol"}})

    def test_a_role_that_no_longer_names_the_server_takes_the_tokens_off_the_relay(self):
        self.serve(self.envelope())
        self.offer(4, self.settings)
        self.settings["roles"][0]["mcpServers"] = []
        self.offer(5, self.settings)
        self.assertIsNone(self.relay())
        # Named again: the developer's token is still theirs, and is used again.
        self.settings["roles"][0]["mcpServers"] = ["linear"]
        self.offer(6, self.settings)
        self.assertEqual(self.relay()["alice-backend"], {"linear": {"token": self.ALICE}})

    def test_a_roles_changed_rule_for_a_servers_tools_reaches_the_relay_and_touches_no_pod(self):
        # #348, ADR 21: the rule is the relay's to apply, so no pod is generated differently for it.
        self.serve(self.envelope())
        self.offer(4, self.settings)
        pods_before = self.objects("private-ai-pods")
        self.settings["roles"][0]["mcpTools"] = {"linear": {"default": "allow", "except": ["delete_issue"]}}
        self.offer(5, self.settings)
        self.assertIsNone(self.last_status()["body"]["error"])
        rule = {"default": "allow", "except": ["delete_issue"]}
        self.assertEqual(self.relay(), {"alice-backend": {"linear": {"token": self.ALICE, "tools": rule}},
                                        "bob-data": {"linear": {"tools": rule}}})
        self.assertEqual(self.objects("private-ai-pods"), pods_before)
        # The rule taken away again: every tool is allowed, as before it.
        del self.settings["roles"][0]["mcpTools"]
        self.offer(6, self.settings)
        self.assertEqual(self.relay()["alice-backend"], {"linear": {"token": self.ALICE}})

    def test_the_tokens_are_kept_across_a_restart_while_the_dashboard_cannot_be_read(self):
        self.serve(self.envelope())
        self.offer(4, self.settings)
        self.restart()
        self.dashboard.responses[("GET", "/api/agent/secrets")] = (500, None)
        self.nothing_new()
        self.assertEqual(self.relay()["alice-backend"], {"linear": {"token": self.ALICE}})

    def test_the_token_set_on_the_machine_for_a_pod_wins(self):
        # `secret set mcp_token linear --pod alice-backend --destination mcp.linear.app`, as root.
        machine_secrets.put(self.cfg.etc_dir, "mcp_token", "linear_alice-backend", "mcp.linear.app", "lin_api_root")
        self.serve(self.envelope(), self.envelope("bob-data", self.BOB))
        self.offer(4, self.settings)
        self.assertEqual(self.relay(), {"alice-backend": {"linear": {"token": "lin_api_root"}},
                                        "bob-data": {"linear": {"token": self.BOB}}})
        self.assertEqual(self.reported()["linear_alice-backend"], {
            "kind": "mcp_token", "name": "linear_alice-backend", "source": "machine", "version": None,
            "state": "applied"})
        machine_secrets.remove(self.cfg.etc_dir, "mcp_token", "linear_alice-backend")
        self.nothing_new()
        self.assertEqual(self.relay()["alice-backend"], {"linear": {"token": self.ALICE}})

    def test_the_token_set_on_the_machine_for_a_deleted_pod_is_removed(self):
        machine_secrets.put(self.cfg.etc_dir, "mcp_token", "linear_bob-data", "mcp.linear.app", "lin_api_root")
        self.offer(4, self.settings)
        self.assertEqual(self.relay()["bob-data"], {"linear": {"token": "lin_api_root"}})
        self.settings["pods"] = self.settings["pods"][:1]
        self.offer(5, self.settings)
        self.assertIsNone(machine_secrets.get(self.cfg.etc_dir, "mcp_token", "linear_bob-data"))

    def test_a_token_set_for_the_whole_installation_is_used_for_no_pod(self):
        # What #346 allowed (`secret set mcp_token linear`): a shared key, which #327 decided against.
        machine_secrets.put(self.cfg.etc_dir, "mcp_token", "linear", "mcp.linear.app", "lin_api_shared")
        self.offer(4, self.settings)
        self.assertEqual(self.relay(), {"alice-backend": {"linear": {}}, "bob-data": {"linear": {}}})

    def test_the_status_report_matches_the_contract(self):
        self.settings["pods"].append({**self.settings["pods"][0], "id": "carol-backend"})
        machine_secrets.put(self.cfg.etc_dir, "mcp_token", "linear_bob-data", "mcp.linear.app", "lin_api_root")
        self.serve(self.envelope(version=2), self.envelope("carol-backend"))
        listed = self.dashboard.responses[("GET", "/api/agent/secrets")][1]["secrets"]
        listed[1]["fingerprint"] = "0000 0000 0000 0000 0000 0000 0000 0000"
        self.offer(4, self.settings)
        expected = base.fixture("status-request-ok-workspaces-with-mcp-tokens.json")["secrets"]
        self.assertEqual(self.last_status()["body"]["secrets"], [s for s in expected if s["kind"] == "mcp_token"])


if __name__ == "__main__":
    unittest.main()
