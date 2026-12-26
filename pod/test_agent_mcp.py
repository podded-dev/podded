"""Codex's and OpenCode's MCP servers in the base image (#350, ADR 19): the MCP relay only, as for Claude Code
(test_claude_settings.py). Each has the relay as a server in the configuration root owns, with the pod's token
from the file the agent mounts, and the rule of its own that refuses any other server.

Run: python3 -m unittest discover -s pod   (from the repository root)
"""
import json
import tomllib
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
DOCKERFILE = HERE / "base" / "Dockerfile"
CODEX_CONFIG = HERE / "base" / "codex-config.toml"
CODEX_REQUIREMENTS = HERE / "base" / "codex-requirements.toml"
OPENCODE = HERE / "base" / "opencode-managed.json"
RELAY = "http://mcp-relay.private-ai-mcp.svc.cluster.local:8000/mcp"


def installed(dockerfile, source, target):
    """Whether the image copies `source` to `target` and leaves it readable by all, writable by root only."""
    modes = dockerfile.split("chmod 0644", 1)[1].split("\n\n")[0]
    return f"COPY {source} {target}" in dockerfile and target in modes


class CodexTest(unittest.TestCase):
    def setUp(self):
        self.config = tomllib.loads(CODEX_CONFIG.read_text())
        self.requirements = tomllib.loads(CODEX_REQUIREMENTS.read_text())

    def test_the_image_installs_both_where_codex_reads_the_systems(self):
        dockerfile = DOCKERFILE.read_text()
        self.assertTrue(installed(dockerfile, "codex-config.toml", "/etc/codex/config.toml"))
        self.assertTrue(installed(dockerfile, "codex-requirements.toml", "/etc/codex/requirements.toml"))

    def test_its_one_server_is_the_relay_with_the_pods_token_from_the_helper(self):
        # The same server as Claude Code's, under the same name, with the same helper: the token is read from
        # the file the agent mounts at each connection, never from the session's environment.
        self.assertEqual(self.config, {"mcp_servers": {"podded": {
            "url": RELAY, "http_headers_helper": "/usr/local/bin/podded-mcp-headers"}}})

    def test_the_requirements_allow_that_server_only(self):
        # A server is enabled only when its name and its address are both the relay's: any other, wherever it
        # is configured, is disabled. The address is compared as text, so it is the configuration's exactly.
        self.assertEqual(self.requirements["mcp_servers"], {"podded": {"identity": {"url": RELAY}}})

    def test_the_requirements_switch_off_what_the_allowlist_does_not_cover(self):
        # A plugin's own MCP servers and the connectors' server are not held by `mcp_servers`.
        self.assertEqual(self.requirements["features"], {"plugins": False, "apps": False})

    def test_the_requirements_say_nothing_else(self):
        self.assertEqual(set(self.requirements), {"mcp_servers", "features"})


class OpenCodeTest(unittest.TestCase):
    def setUp(self):
        self.managed = json.loads(OPENCODE.read_text())

    def test_the_image_installs_it_where_opencode_reads_its_managed_configuration(self):
        self.assertTrue(installed(DOCKERFILE.read_text(), "opencode-managed.json", "/etc/opencode/opencode.json"))

    def test_its_one_server_is_the_relay_with_the_pods_token_from_its_file(self):
        # An absolute path: `{env:…}` and a path under the home would be the developer's to change. Without
        # `oauth: false` OpenCode would try to log in to the relay on a refusal.
        self.assertEqual(self.managed["mcp"], {"servers": {"podded": {
            "type": "remote", "url": RELAY, "oauth": False,
            "headers": {"Authorization": "Bearer {file:/etc/pod-mcp/token}"}}}})

    def test_the_policies_refuse_every_other_server(self):
        # The last statement that matches wins, so the order is part of the rule.
        self.assertEqual(self.managed["policies"], [
            {"action": "mcp.use", "resource": "*", "effect": "deny"},
            {"action": "mcp.use", "resource": "podded", "effect": "allow"}])

    def test_it_sets_nothing_else(self):
        # Managed settings win over every other configuration: what is not about MCP stays the agent's
        # (the model gateway, ADR 11) and the developer's.
        self.assertEqual(set(self.managed), {"mcp", "policies"})


if __name__ == "__main__":
    unittest.main()
