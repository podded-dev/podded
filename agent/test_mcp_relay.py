"""Tests for mcp_relay.py: the MCP relay's objects (#346, ADR 19), outside every pod, and each pod's own tokens
(#347, ADR 20).

Run: python3 -m unittest discover -s agent   (from the repository root)
"""
import hashlib
import json
import os
import shutil
import tempfile
import unittest
from pathlib import Path

import agent_actions
import git_access
import mcp_relay
import sealed_secrets

ROOT = Path(__file__).resolve().parent.parent
EXAMPLE = json.loads((ROOT / "contract" / "workspace" / "valid" / "example.json").read_text())
CATALOG = json.loads((ROOT / "dashboard" / "lib" / "tool-catalog.data.json").read_text())
FAKE_KUBECTL = Path(__file__).resolve().parent / "tests" / "fake-kubectl"
POD_KEY = b"k" * 32
IMAGE = "ghcr.io/jeremy-marcillaud/ai-setup-vm/pod-mcp-relay:trixie-0123456789ab@sha256:" + "ab" * 32
SERVERS = {"linear": {"url": "https://mcp.linear.app/mcp", "host": "mcp.linear.app"}}
# What connect() gives: each pod's MCP servers, with the token its developer gave, if any.
PODS = {"alice-backend": {"linear": {"token": "lin_api_alice0token"}}, "bob-data": {"linear": {}}}
SERVERS_FILE = {"servers": {"linear": {"url": "https://mcp.linear.app/mcp"}}, "pods": PODS}


class AddressTest(unittest.TestCase):
    def test_the_base_image_gives_every_agent_the_relays_address(self):
        # Claude Code, Codex and OpenCode (#350) each read it from a file of the image, and Codex's requirements
        # compare it as text: a changed address must change in all four.
        self.assertEqual(mcp_relay.URL, "http://mcp-relay.private-ai-mcp.svc.cluster.local:8000/mcp")
        for name in ("managed-mcp.json", "codex-config.toml", "codex-requirements.toml", "opencode-managed.json"):
            with self.subTest(file=name):
                self.assertEqual((ROOT / "pod" / "base" / name).read_text().count(f'"{mcp_relay.URL}"'), 1)


class CatalogTest(unittest.TestCase):
    def test_the_catalog_has_linears_mcp_server(self):
        self.assertEqual(mcp_relay.catalog_servers(CATALOG), SERVERS)

    def test_what_the_connect_page_shows_of_a_server_is_not_the_agents(self):
        entry = {"name": "linear", "url": "https://mcp.linear.app/mcp", "host": "mcp.linear.app",
                 "title": "Linear", "token": {"label": "Personal API key"}}
        self.assertEqual(mcp_relay.catalog_servers({"mcpServers": [entry]}), SERVERS)
        with self.assertRaises(mcp_relay.McpRelayError):
            mcp_relay.catalog_servers({"mcpServers": [{**entry, "secret": "x"}]})

    def test_a_server_and_a_pod_name_the_pods_token(self):
        self.assertEqual(mcp_relay.token_name("linear", "alice-backend"), "linear_alice-backend")
        self.assertEqual(mcp_relay.token_pod("linear_alice-backend"), ("linear", "alice-backend"))
        self.assertIsNone(mcp_relay.token_pod("linear"))

    def test_an_entry_the_relay_could_not_reach_safely_is_refused(self):
        for entry in ({"name": "linear", "url": "http://mcp.linear.app/mcp", "host": "mcp.linear.app"},
                      {"name": "linear", "url": "https://mcp.linear.app:8443/mcp", "host": "mcp.linear.app"},
                      {"name": "linear", "url": "https://mcp.linear.app/mcp", "host": "linear.app"},
                      {"name": "linear", "url": "https://10.0.0.1/mcp", "host": "10.0.0.1"},
                      {"name": "lin__ear", "url": "https://mcp.linear.app/mcp", "host": "mcp.linear.app"},
                      {"name": "linear", "url": "https://mcp.linear.app/mcp"}):
            with self.subTest(entry=entry):
                with self.assertRaises(mcp_relay.McpRelayError):
                    mcp_relay.catalog_servers({**CATALOG, "mcpServers": [entry]})

    def test_a_catalog_without_mcp_servers_has_none(self):
        self.assertEqual(mcp_relay.catalog_servers({"tools": []}), {})


class ConnectTest(unittest.TestCase):
    """Each pod's own token for each MCP server of its role (#347, ADR 20): `use(name, host)` is what the
    sealed secrets give for the token named after the server and the pod."""

    def settings(self, servers=("linear",)):
        settings = json.loads(json.dumps(EXAMPLE))
        settings["roles"][0]["mcpServers"] = list(servers)  # backend: alice-backend's role
        return settings

    def test_a_pod_gets_its_own_token_for_each_server_of_its_role(self):
        asked = []

        def use(name, host):
            asked.append((name, host))
            return "lin_api_alice", {"kind": "mcp_token", "name": name, "source": "dashboard", "version": 2,
                                     "state": "applied"}
        pods, statuses = mcp_relay.connect(self.settings(), SERVERS, use)
        self.assertEqual(asked, [("linear_alice-backend", "mcp.linear.app")])
        self.assertEqual(pods, {"alice-backend": {"linear": {"token": "lin_api_alice"}}})
        self.assertEqual(statuses, [{"kind": "mcp_token", "name": "linear_alice-backend", "source": "dashboard",
                                     "version": 2, "state": "applied"}])

    def test_two_pods_of_one_role_use_two_peoples_tokens(self):
        settings = self.settings()
        settings["pods"][1]["role"] = "backend"
        tokens = {"linear_alice-backend": "lin_api_alice", "linear_bob-data": "lin_api_bob"}
        pods, _ = mcp_relay.connect(settings, SERVERS, lambda name, host: (tokens[name], None))
        self.assertEqual(pods, {"alice-backend": {"linear": {"token": "lin_api_alice"}},
                                "bob-data": {"linear": {"token": "lin_api_bob"}}})

    def test_a_pod_whose_developer_gave_no_token_is_known_as_not_connected(self):
        pods, statuses = mcp_relay.connect(self.settings(), SERVERS, lambda name, host: (None, None))
        self.assertEqual(pods, {"alice-backend": {"linear": {}}})
        self.assertEqual(statuses, [])

    def test_a_pod_whose_role_has_no_mcp_server_is_asked_nothing(self):
        def use(name, host):
            self.fail("no token is opened for a role without MCP servers")
        self.assertEqual(mcp_relay.connect(EXAMPLE, SERVERS, use), ({}, []))
        self.assertEqual(mcp_relay.connect(self.settings(servers=()), SERVERS, use), ({}, []))

    def test_a_server_the_catalog_does_not_have_is_left_out(self):
        pods, _ = mcp_relay.connect(self.settings(servers=("github", "linear")), SERVERS,
                                    lambda name, host: ("lin_api_alice", None))
        self.assertEqual(pods, {"alice-backend": {"linear": {"token": "lin_api_alice"}}})

    def test_a_token_to_keep_is_the_one_the_relay_holds_for_that_pod(self):
        keep = lambda name, host: (sealed_secrets.KEEP, None)
        held = lambda: {"alice-backend": {"linear": "lin_api_held"}, "bob-data": {"linear": "lin_api_bob"}}
        self.assertEqual(mcp_relay.connect(self.settings(), SERVERS, keep, held)[0],
                         {"alice-backend": {"linear": {"token": "lin_api_held"}}})
        # Nothing held (the relay's Secret was lost): not connected, never another pod's token.
        self.assertEqual(mcp_relay.connect(self.settings(), SERVERS, keep, lambda: {"bob-data": {"linear": "x"}})[0],
                         {"alice-backend": {"linear": {}}})

    def test_a_pod_gets_its_roles_rule_for_a_servers_tools_with_or_without_a_token(self):
        settings = self.settings()
        settings["roles"][0]["mcpTools"] = {"linear": {"default": "allow", "except": ["delete_issue", "create_comment"]}}
        rule = {"default": "allow", "except": ["create_comment", "delete_issue"]}  # sorted: the same Secret each time
        pods, _ = mcp_relay.connect(settings, SERVERS, lambda name, host: ("lin_api_alice", None))
        self.assertEqual(pods, {"alice-backend": {"linear": {"token": "lin_api_alice", "tools": rule}}})
        pods, _ = mcp_relay.connect(settings, SERVERS, lambda name, host: (None, None))
        self.assertEqual(pods, {"alice-backend": {"linear": {"tools": rule}}})

    def test_a_rule_without_exceptions_is_its_default(self):
        settings = self.settings()
        settings["roles"][0]["mcpTools"] = {"linear": {"default": "block"}}
        pods, _ = mcp_relay.connect(settings, SERVERS, lambda name, host: (None, None))
        self.assertEqual(pods, {"alice-backend": {"linear": {"tools": {"default": "block", "except": []}}}})

    def test_a_rule_is_its_own_roles(self):
        settings = self.settings()
        settings["roles"][0]["mcpTools"] = {"linear": {"default": "block"}}
        settings["roles"][1]["mcpServers"] = ["linear"]  # data: bob-data's role, with no rule
        pods, _ = mcp_relay.connect(settings, SERVERS, lambda name, host: (None, None))
        self.assertEqual(pods["bob-data"], {"linear": {}})

    def test_what_the_relay_holds_is_read_only_when_a_token_is_kept(self):
        def held():
            self.fail("the relay's Secret is read only for a token to keep")
        mcp_relay.connect(self.settings(), SERVERS, lambda name, host: ("lin_api_alice", None), held)


class RenderRelayTest(unittest.TestCase):
    def render(self, image=IMAGE, pods=PODS):
        return {o["metadata"]["name"]: o for o in mcp_relay.render(EXAMPLE, POD_KEY, image, SERVERS, pods)}

    def test_the_relay_knows_each_pods_token_hash_only(self):
        secret = self.render()["mcp-relay-pods"]
        self.assertEqual(secret["metadata"]["namespace"], "private-ai-mcp")
        pods = json.loads(secret["stringData"]["pods.json"])["pods"]
        token = mcp_relay.pod_token(POD_KEY, "alice-backend")
        self.assertEqual(sorted(pods), ["alice-backend", "bob-data"])
        self.assertEqual(pods["alice-backend"], {"token_sha256": hashlib.sha256(token.encode()).hexdigest()})
        self.assertNotIn(token, json.dumps(secret))

    def test_a_pods_token_is_its_own(self):
        tokens = {mcp_relay.pod_token(POD_KEY, "alice-backend"), mcp_relay.pod_token(POD_KEY, "bob-data"),
                  git_access.pod_token(POD_KEY, "alice-backend"), agent_actions.pod_token(POD_KEY, "alice-backend")}
        self.assertEqual(len(tokens), 4)
        self.assertRegex(mcp_relay.pod_token(POD_KEY, "alice-backend"), r"^[0-9a-f]{64}$")

    def test_each_pods_tokens_are_in_the_servers_secret_keyed_by_pod(self):
        secret = self.render()["mcp-relay-servers"]
        self.assertEqual(json.loads(secret["stringData"]["servers.json"]), SERVERS_FILE)

    def test_only_the_servers_a_pod_uses_are_named(self):
        servers = {**SERVERS, "sentry": {"url": "https://mcp.sentry.dev/mcp", "host": "mcp.sentry.dev"}}
        [_, secret, _] = mcp_relay.render(EXAMPLE, POD_KEY, IMAGE, servers, PODS)
        self.assertEqual(sorted(json.loads(secret["stringData"]["servers.json"])["servers"]), ["linear"])

    def test_with_no_pod_using_an_mcp_server_there_is_no_servers_secret(self):
        self.assertNotIn("mcp-relay-servers", self.render(pods={}))

    def test_the_relay_runs_restricted_with_no_rights_and_its_configuration_read_only(self):
        deployment = self.render()["mcp-relay"]
        self.assertEqual(deployment["spec"]["template"]["metadata"]["labels"], {"app": "mcp-relay"})
        spec = deployment["spec"]["template"]["spec"]
        self.assertIs(spec["automountServiceAccountToken"], False)
        self.assertIs(spec["securityContext"]["runAsNonRoot"], True)
        self.assertEqual(spec["securityContext"]["runAsUser"], 10003)
        [container] = spec["containers"]
        self.assertEqual(container["image"], IMAGE)
        self.assertEqual(container["ports"], [{"name": "mcp", "containerPort": 8000}])
        context = container["securityContext"]
        self.assertEqual((context["allowPrivilegeEscalation"], context["readOnlyRootFilesystem"],
                          context["capabilities"]), (False, True, {"drop": ["ALL"]}))
        self.assertEqual(container["volumeMounts"], [
            {"name": "pods", "mountPath": "/etc/mcp-relay/pods", "readOnly": True},
            {"name": "servers", "mountPath": "/etc/mcp-relay/servers", "readOnly": True}])
        self.assertEqual({v["name"]: v["secret"]["secretName"] for v in spec["volumes"]},
                         {"pods": "mcp-relay-pods", "servers": "mcp-relay-servers"})
        # Its environment names no token: it reads them from the mounted Secret only.
        self.assertNotIn("env", container)

    def test_an_unpublished_relay_image_still_gives_it_its_pods(self):
        self.assertEqual(sorted(self.render(image=None)), ["mcp-relay-pods", "mcp-relay-servers"])

    def test_a_pod_reaches_the_relay_directly_never_through_the_proxy(self):
        env = mcp_relay.bypass_proxy([{"name": "NO_PROXY", "value": "localhost"},
                                      {"name": "HTTPS_PROXY", "value": "http://proxy"}])
        self.assertEqual(env, [{"name": "NO_PROXY", "value": "localhost,mcp-relay.private-ai-mcp.svc.cluster.local"},
                               {"name": "HTTPS_PROXY", "value": "http://proxy"}])


class ApplyRelayTest(unittest.TestCase):
    def setUp(self):
        self.kube = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.kube)
        os.environ["FAKE_KUBE"] = str(self.kube)
        self.addCleanup(os.environ.pop, "FAKE_KUBE")
        self.relay = mcp_relay.McpRelay(str(FAKE_KUBECTL))

    def calls(self):
        log = self.kube / "calls.log"
        lines = log.read_text().splitlines() if log.exists() else []
        log.unlink(missing_ok=True)
        return lines

    def objects(self):
        return {o["metadata"]["name"]: o for o in json.loads((self.kube / "objects.json").read_text())}

    def test_applies_the_relay_once_and_again_only_when_it_changes(self):
        self.relay.apply(EXAMPLE, POD_KEY, IMAGE, SERVERS, PODS)
        self.assertEqual(sorted(self.calls()), ["apply Deployment/mcp-relay", "apply Secret/mcp-relay-pods",
                                                "create Secret/mcp-relay-servers"])
        self.relay.apply(EXAMPLE, POD_KEY, IMAGE, SERVERS, PODS)
        self.assertEqual(self.calls(), [])
        self.relay.apply(EXAMPLE, POD_KEY, IMAGE, SERVERS, {**PODS, "bob-data": {"linear": {"token": "lin_api_bob"}}})
        self.assertEqual(self.calls(), ["replace Secret/mcp-relay-servers"])

    def test_the_token_is_never_applied_nor_a_commands_argument(self):
        # `kubectl apply` would copy it into an annotation, readable by anyone who can read the object.
        self.relay.apply(EXAMPLE, POD_KEY, IMAGE, SERVERS, PODS)
        argv = (self.kube / "argv.log").read_text()
        self.assertNotIn("lin_api_alice0token", argv)
        self.assertEqual(json.loads(self.objects()["mcp-relay-servers"]["stringData"]["servers.json"]), SERVERS_FILE)

    def test_the_tokens_the_relay_holds_can_be_read_back_per_pod(self):
        self.assertEqual(self.relay.held(), {})
        self.relay.apply(EXAMPLE, POD_KEY, IMAGE, SERVERS, PODS)
        self.assertEqual(self.relay.held(), {"alice-backend": {"linear": "lin_api_alice0token"}, "bob-data": {}})

    def test_no_pod_using_an_mcp_server_any_more_leaves_the_relay_none(self):
        self.relay.apply(EXAMPLE, POD_KEY, IMAGE, SERVERS, PODS)
        self.calls()
        self.relay.apply(EXAMPLE, POD_KEY, IMAGE, SERVERS, {})
        self.assertEqual(self.calls(), ["delete Secret/mcp-relay-servers"])
        self.assertNotIn("mcp-relay-servers", self.objects())

    def test_a_cluster_that_cannot_be_read_raises(self):
        (self.kube / "down").touch()
        with self.assertRaises(mcp_relay.McpRelayError):
            self.relay.apply(EXAMPLE, POD_KEY, IMAGE, SERVERS, PODS)


if __name__ == "__main__":
    unittest.main()
