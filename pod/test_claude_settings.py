"""Claude Code's managed settings in the base image (#316): every tool call a session makes is exported to the
agent actions collector, and nothing more. And its managed MCP servers (#346): the MCP relay only.

Run: python3 -m unittest discover -s pod   (from the repository root)
"""
import json
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
SETTINGS = HERE / "base" / "claude-managed-settings.json"
HELPER = HERE / "base" / "podded-otel-headers"
DOCKERFILE = HERE / "base" / "Dockerfile"
MANAGED_MCP = HERE / "base" / "managed-mcp.json"
MCP_HELPER = HERE / "base" / "podded-mcp-headers"


class ManagedSettingsTest(unittest.TestCase):
    def setUp(self):
        self.settings = json.loads(SETTINGS.read_text())
        self.env = self.settings["env"]

    def test_the_image_installs_them_where_claude_code_reads_its_managed_settings(self):
        dockerfile = DOCKERFILE.read_text()
        self.assertIn("COPY claude-managed-settings.json /etc/claude-code/managed-settings.json", dockerfile)
        self.assertIn("COPY podded-otel-headers /usr/local/bin/podded-otel-headers", dockerfile)

    def test_tool_events_are_exported_over_otlp_json_to_the_collector(self):
        self.assertEqual(self.env["CLAUDE_CODE_ENABLE_TELEMETRY"], "1")
        self.assertEqual(self.env["OTEL_LOGS_EXPORTER"], "otlp")
        self.assertEqual(self.env["OTEL_EXPORTER_OTLP_PROTOCOL"], "http/json")
        self.assertEqual(self.env["OTEL_EXPORTER_OTLP_LOGS_PROTOCOL"], "http/json")
        collector = "http://agent-actions.private-ai-actions.svc.cluster.local:4318"
        self.assertEqual(self.env["OTEL_EXPORTER_OTLP_ENDPOINT"], collector)
        self.assertEqual(self.env["OTEL_EXPORTER_OTLP_LOGS_ENDPOINT"], collector + "/v1/logs")
        # The command line of a shell command and the path of a file are only in the events with it.
        self.assertEqual(self.env["OTEL_LOG_TOOL_DETAILS"], "1")
        # The agent the collector records: a session cannot rename it.
        self.assertEqual(self.env["OTEL_SERVICE_NAME"], "claude-code")
        # The pod's token, from a file the developer cannot change, at every export's refresh.
        self.assertEqual(self.settings["otelHeadersHelper"], "/usr/local/bin/podded-otel-headers")

    def test_no_prompt_response_tool_content_api_body_metric_or_trace_is_exported(self):
        for name in ("OTEL_LOG_USER_PROMPTS", "OTEL_LOG_ASSISTANT_RESPONSES", "OTEL_LOG_TOOL_CONTENT",
                     "OTEL_LOG_RAW_API_BODIES", "CLAUDE_CODE_ENHANCED_TELEMETRY_BETA"):
            self.assertEqual(self.env[name], "0", name)
        self.assertEqual(self.env["OTEL_METRICS_EXPORTER"], "none")
        self.assertEqual(self.env["OTEL_TRACES_EXPORTER"], "none")

    def test_nothing_else_is_set(self):
        self.assertEqual(set(self.settings), {"otelHeadersHelper", "env"})


class HeadersHelperTest(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.dir)

    def run_helper(self, *args):
        return subprocess.run(["sh", str(HELPER), *args], capture_output=True, text=True, timeout=10)

    def test_it_prints_the_pods_token_as_a_bearer_header(self):
        token = self.dir / "token"
        token.write_text("ab" * 32)
        result = self.run_helper(str(token))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout), {"Authorization": "Bearer " + "ab" * 32})

    def test_without_a_token_it_fails_and_prints_no_header(self):
        bad = self.dir / "bad"
        bad.write_text('x" , "Other": "y')
        for path in (self.dir / "missing", bad):
            with self.subTest(path=path.name):
                result = self.run_helper(str(path))
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(result.stdout, "")

    def test_by_default_it_reads_the_token_the_agent_mounts(self):
        self.assertIn("/etc/pod-actions/token", HELPER.read_text())


class ManagedMcpTest(unittest.TestCase):
    """#346, ADR 19: with /etc/claude-code/managed-mcp.json, Claude Code loads the MCP servers it defines and no
    other (the developer's, a project's .mcp.json, a plugin's): here the relay, which holds the services' tokens."""

    def test_the_image_installs_it_where_claude_code_reads_its_managed_mcp_servers(self):
        dockerfile = DOCKERFILE.read_text()
        self.assertIn("COPY managed-mcp.json /etc/claude-code/managed-mcp.json", dockerfile)
        self.assertIn("COPY podded-mcp-headers /usr/local/bin/podded-mcp-headers", dockerfile)
        self.assertIn("/etc/claude-code/managed-mcp.json", dockerfile.split("chmod 0644", 1)[1].split("\n\n")[0])

    def test_its_one_server_is_the_relay_with_the_pods_token(self):
        self.assertEqual(json.loads(MANAGED_MCP.read_text()), {"mcpServers": {"podded": {
            "type": "http",
            "url": "http://mcp-relay.private-ai-mcp.svc.cluster.local:8000/mcp",
            "headersHelper": "/usr/local/bin/podded-mcp-headers",
        }}})

    def test_the_helper_prints_the_pods_relay_token_as_a_bearer_header(self):
        folder = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, folder)
        token = folder / "token"
        token.write_text("cd" * 32)
        result = subprocess.run(["sh", str(MCP_HELPER), str(token)], capture_output=True, text=True, timeout=10)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout), {"Authorization": "Bearer " + "cd" * 32})
        missing = subprocess.run(["sh", str(MCP_HELPER), str(folder / "missing")], capture_output=True, text=True,
                                 timeout=10)
        self.assertNotEqual(missing.returncode, 0)
        self.assertEqual(missing.stdout, "")

    def test_by_default_the_helper_reads_the_token_the_agent_mounts_for_the_relay(self):
        self.assertIn("/etc/pod-mcp/token", MCP_HELPER.read_text())


if __name__ == "__main__":
    unittest.main()
