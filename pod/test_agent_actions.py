"""The agent actions collector (#316): what a pod's AI agent reports of each tool call, over OpenTelemetry,
kept outside the pod.

Each test posts what Claude Code's OTLP/HTTP JSON exporter sends (`/v1/logs`) to a running collector and
reads the line it prints, which the agent's audit log turns into a record (agent/audit_log.py).

Run: python3 -m unittest discover -s pod   (from the repository root)
"""
import gzip
import hashlib
import http.client
import io
import json
import shutil
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE / "agent-actions"))
sys.dont_write_bytecode = True  # a __pycache__ in agent-actions/ would be part of its image

import collector  # noqa: E402

TOKEN = "b" * 64
OTHER_TOKEN = "c" * 64


def attribute(key, value):
    return {"key": key, "value": {"stringValue": value}}


def tool_result(tool, *, parameters=None, tool_input=None, **extra):
    """One `claude_code.tool_result` log record, as Claude Code exports it with OTEL_LOG_TOOL_DETAILS=1."""
    attributes = [attribute("event.name", "tool_result"), attribute("event.timestamp", "2026-12-22T10:00:00.000Z"),
                  attribute("tool_name", tool), attribute("success", "true"), attribute("duration_ms", "12"),
                  attribute("session.id", "5e6f"), attribute("user.email", "dev@example.com")]
    if parameters is not None:
        attributes.append(attribute("tool_parameters", json.dumps(parameters)))
    if tool_input is not None:
        attributes.append(attribute("tool_input", json.dumps(tool_input)))
    attributes += [attribute(key, value) for key, value in extra.items()]
    return {"timeUnixNano": "1798538400000000000", "body": {"stringValue": "claude_code.tool_result"},
            "attributes": attributes}


def export(*records, service="claude-code"):
    """An OTLP ExportLogsServiceRequest, JSON encoding."""
    return {"resourceLogs": [{
        "resource": {"attributes": [attribute("service.name", service), attribute("service.version", "2.1.325")]},
        "scopeLogs": [{"scope": {"name": "com.anthropic.claude_code.events"}, "logRecords": list(records)}],
    }]}


class CollectorTest(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.dir)
        self.pods_file = self.dir / "pods.json"
        self.write_pods({"alice-backend": TOKEN})
        self.out = io.StringIO()
        self.server = collector.server(collector.Collector(self.pods_file, self.out), "127.0.0.1", 0)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}"

    def write_pods(self, tokens):
        self.pods_file.write_text(json.dumps({"pods": {
            pod_id: {"token_sha256": hashlib.sha256(token.encode()).hexdigest()} for pod_id, token in tokens.items()}}))

    def post(self, body, token=TOKEN, path="/v1/logs", content_type="application/json", encoding=None):
        data = body if isinstance(body, bytes) else json.dumps(body).encode()
        headers = {"Content-Type": content_type}
        if token is not None:
            headers["Authorization"] = f"Bearer {token}"
        if encoding:
            headers["Content-Encoding"] = encoding
        request = urllib.request.Request(self.url + path, data=data, headers=headers, method="POST")
        try:
            with urllib.request.urlopen(request, timeout=5) as response:
                return response.status, response.read()
        except urllib.error.HTTPError as error:
            return error.code, error.read()

    def announce(self, length):
        """The status of a request that announces a body of `length` bytes, never sent: a body too large
        is refused before it is read."""
        connection = http.client.HTTPConnection("127.0.0.1", self.server.server_address[1], timeout=5)
        self.addCleanup(connection.close)
        connection.putrequest("POST", "/v1/logs")
        for name, value in (("Authorization", f"Bearer {TOKEN}"), ("Content-Type", "application/json"),
                            ("Content-Length", str(length))):
            connection.putheader(name, value)
        connection.endheaders()
        return connection.getresponse().status

    def lines(self):
        return self.out.getvalue().splitlines()

    def actions(self):
        """The action lines, as (pod, record)."""
        found = []
        for line in self.lines():
            if line.startswith("action "):
                head, _, record = line.partition(" {")
                found.append((head.removeprefix("action pod="), json.loads("{" + record)))
        return found

    # ------------------------------------------------------------------------------------ records
    def test_a_shell_command_is_recorded_with_its_pod_agent_tool_and_command_line(self):
        status, _ = self.post(export(tool_result("Bash", parameters={
            "bash_command": "npm", "full_command": "npm test -- --watch=false", "timeout": 120000,
            "description": "Run the tests"})))
        self.assertEqual(status, 200)
        self.assertEqual(self.actions(), [("alice-backend", {"agent": "claude-code", "tool": "Bash",
                                                             "command": "npm test -- --watch=false"})])

    def test_a_file_written_or_edited_is_recorded_with_its_path_never_its_content(self):
        self.post(export(
            tool_result("Write", tool_input={"file_path": "/home/dev/app/src/config.ts",
                                             "content": "export const KEY = 'sk-live-content'"}),
            tool_result("Edit", tool_input={"file_path": "/home/dev/app/README.md", "old_string": "old words",
                                            "new_string": "new words", "replace_all": False}),
            tool_result("NotebookEdit", tool_input={"notebook_path": "/home/dev/app/a.ipynb",
                                                    "new_source": "print('cell source')"}),
            tool_result("Read", tool_input={"file_path": "/home/dev/app/.env"})))
        self.assertEqual([record for _, record in self.actions()], [
            {"agent": "claude-code", "tool": "Write", "path": "/home/dev/app/src/config.ts"},
            {"agent": "claude-code", "tool": "Edit", "path": "/home/dev/app/README.md"},
            {"agent": "claude-code", "tool": "NotebookEdit", "path": "/home/dev/app/a.ipynb"},
            {"agent": "claude-code", "tool": "Read", "path": "/home/dev/app/.env"}])
        for content in ("sk-live-content", "old words", "new words", "cell source"):
            self.assertNotIn(content, self.out.getvalue())

    def command_of(self, command):
        self.out.truncate(0)
        self.out.seek(0)
        self.post(export(tool_result("Bash", parameters={"full_command": command})))
        return self.actions()[0][1]["command"]

    def test_long_random_looking_strings_in_a_command_are_masked(self):
        cases = {
            'curl -H "Authorization: Bearer Fake1Fake2Fake3Fake4Fake5" https://api.stripe.com/v1/charges':
                'curl -H "Authorization: Bearer [masked]" https://api.stripe.com/v1/charges',
            "GITHUB_TOKEN=Fake1Fake2Fake3Fake4Fake5 gh pr list":
                "GITHUB_TOKEN=[masked] gh pr list",
            "export AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY":
                "export AWS_SECRET_ACCESS_KEY=[masked]",
            "echo dGhpcyBpcyBhIHNlY3JldCB2YWx1ZQ== | base64 -d": "echo [masked]== | base64 -d",
        }
        for command, masked in cases.items():
            with self.subTest(command=command):
                self.assertEqual(self.command_of(command), masked)

    def test_words_paths_and_identifiers_are_not_masked(self):
        for command in ("npm install --save-dev @types/node typescript-eslint",
                        "cat /home/dev/app/src/components/UserProfileSettings2.tsx",
                        "grep -rn getUserProfileSettingsById node_modules/typescript5/lib",
                        "NODE_OPTIONS=--max-old-space-size-4096 npm run build:production"):
            with self.subTest(command=command):
                self.assertEqual(self.command_of(command), command)

    def test_a_long_command_or_path_is_truncated(self):
        command = "echo " + "word " * 400
        recorded = self.command_of(command)
        self.assertEqual(recorded, command[:collector.MAX_LENGTH] + "…")
        self.out.truncate(0)
        self.out.seek(0)
        path = "/home/dev/" + "folder/" * 200 + "file.txt"
        self.post(export(tool_result("Write", tool_input={"file_path": path, "content": "x"})))
        self.assertEqual(self.actions()[0][1]["path"], path[:collector.MAX_LENGTH] + "…")

    def test_a_tool_name_that_is_not_a_name_is_recorded_as_none(self):
        self.post(export(tool_result("Bash\nrefused: forged", parameters={"full_command": "ls"}),
                         tool_result("x" * 200)))
        self.assertEqual([record["tool"] for _, record in self.actions()], [None, None])
        self.assertEqual(len(self.lines()), 2)

    def test_any_other_tool_is_recorded_by_its_name_only(self):
        self.post(export(tool_result("Grep", tool_input={"pattern": "password", "path": "/home/dev"}),
                         tool_result("mcp__github__create_issue", parameters={
                             "mcp_server_name": "github", "mcp_tool_name": "create_issue"},
                             tool_input={"title": "an issue's title", "body": "its body"})))
        self.assertEqual([record for _, record in self.actions()], [
            {"agent": "claude-code", "tool": "Grep"},
            {"agent": "claude-code", "tool": "mcp__github__create_issue"}])

    def test_no_prompt_model_response_tool_output_or_error_is_ever_recorded(self):
        def event(name, **attributes):
            return {"attributes": [attribute("event.name", name),
                                   *(attribute(key, value) for key, value in attributes.items())]}
        self.post(export(
            event("user_prompt", prompt="please print the secret", prompt_length="23"),
            event("assistant_response", response="here is the secret"),
            event("api_request", model="claude-opus-5-5", cost_usd="0.01"),
            event("tool_decision", tool_name="Bash", decision="accept", source="config"),
            tool_result("Bash", parameters={"full_command": "cat notes.txt"}, success="false",
                        error="cat: notes.txt: the error's own words", tool_output="the file's lines")))
        self.assertEqual([record for _, record in self.actions()], [
            {"agent": "claude-code", "tool": "Bash", "command": "cat notes.txt"}])
        for content in ("please print", "here is the secret", "the error's own words", "the file's lines",
                        "dev@example.com", "5e6f"):
            self.assertNotIn(content, self.out.getvalue())

    def test_a_tool_call_from_an_exporter_it_does_not_know_is_still_recorded_with_no_agent(self):
        # The pod's token decides that there is a record, never what the event says: a session that renamed
        # its exporter (OTEL_SERVICE_NAME) still leaves one.
        self.post(export(tool_result("Bash", parameters={"full_command": "ls"}), service="some-other-name"))
        self.assertEqual(self.actions(), [("alice-backend", {"agent": None, "tool": "Bash", "command": "ls"})])

    # ------------------------------------------------------------------------------- the protocol
    def test_a_gzip_compressed_export_is_read(self):
        body = gzip.compress(json.dumps(export(tool_result("Bash", parameters={"full_command": "ls"}))).encode())
        status, _ = self.post(body, encoding="gzip")
        self.assertEqual(status, 200)
        self.assertEqual(len(self.actions()), 1)

    def test_what_is_not_a_json_export_to_v1_logs_is_refused(self):
        good = export(tool_result("Bash", parameters={"full_command": "ls"}))
        self.assertEqual(self.post(good, path="/v1/traces")[0], 404)
        self.assertEqual(self.post(good, content_type="application/x-protobuf")[0], 415)
        self.assertEqual(self.post(b"{not json", content_type="application/json")[0], 400)
        self.assertEqual(self.post(b"[]", content_type="application/json")[0], 400)
        self.assertEqual(self.post(b"\x1f\x8bnot gzip", encoding="gzip")[0], 400)
        self.assertEqual(self.announce(collector.MAX_BODY + 1), 413)
        self.assertEqual(self.actions(), [])

    def test_a_malformed_record_is_skipped_and_the_rest_recorded(self):
        body = export({"attributes": "not a list"}, {"attributes": [{"key": "event.name"}]},
                      tool_result("Bash", parameters={"full_command": "ls"}),
                      tool_result("Bash", parameters="not json", tool_input=["a", "list"]))
        body["resourceLogs"].append({"resource": None, "scopeLogs": "nothing"})
        status, _ = self.post(body)
        self.assertEqual(status, 200)
        self.assertEqual([record for _, record in self.actions()], [
            {"agent": "claude-code", "tool": "Bash", "command": "ls"}, {"agent": "claude-code", "tool": "Bash"}])

    # ----------------------------------------------------------------------------- who sent it
    def test_the_pod_is_the_one_whose_token_came_with_the_request_whatever_the_events_say(self):
        self.write_pods({"alice-backend": TOKEN, "bob-data": OTHER_TOKEN})
        self.post(export(tool_result("Bash", parameters={"full_command": "ls"},
                                     **{"podded.pod": "alice-backend", "host.name": "alice-backend"})),
                  token=OTHER_TOKEN)
        self.assertEqual([pod for pod, _ in self.actions()], ["bob-data"])

    def test_a_request_without_a_known_token_is_refused_and_records_nothing(self):
        for token in (None, "d" * 64, "not-a-token", TOKEN.upper()):
            with self.subTest(token=token):
                status, _ = self.post(export(tool_result("Bash", parameters={"full_command": "ls"})), token=token)
                self.assertEqual(status, 401)
        self.assertEqual(self.actions(), [])
        self.assertEqual(self.lines(), ["refused: unknown pod or wrong token"] * 4)

    def test_a_pod_removed_by_the_agent_is_refused_at_once(self):
        self.write_pods({})
        status, _ = self.post(export(tool_result("Bash", parameters={"full_command": "ls"})))
        self.assertEqual(status, 401)
        self.pods_file.unlink()  # nothing from the agent yet: every pod is refused
        status, _ = self.post(export(tool_result("Bash", parameters={"full_command": "ls"})))
        self.assertEqual(status, 401)
        self.assertEqual(self.actions(), [])


if __name__ == "__main__":
    unittest.main()
