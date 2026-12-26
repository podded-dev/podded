#!/usr/bin/env python3
"""The agent actions collector (#316, ADR 18): what a pod's AI agent did, one line per tool call, kept
outside the pod.

Claude Code in a pod exports its events over OpenTelemetry (OTLP/HTTP, JSON encoding) to this collector,
as the base image's managed settings tell it to (pod/base/claude-managed-settings.json). Each request
names its pod with the pod's own token (`Authorization: Bearer <token>`); the collector knows the pod
from the token, never from what the events say. Of each `tool_result` event it keeps the agent, the tool,
and for a shell command its command line, for a file its path. Nothing else: never a prompt, a model
response, a file's content or a tool's output, which the events may carry and which are dropped here.

It prints one line per tool call on stdout,

    action pod=<pod id> {"agent": ..., "tool": ..., "command": ...}

which the agent reads from the kubelet's files into the machine's audit log (agent/audit_log.py). A pod
can send records, as itself only, and never read or change them: the collector answers nothing but a
status.

What the agent gives it (agent/agent_actions.py), read at every request so a change needs no restart:
  /etc/agent-actions/pods/pods.json   {"pods": {<pod id>: {"token_sha256": ...}}}

Standard library only.
"""
import hashlib
import hmac
import http.server
import json
import re
import sys
import threading
import zlib
from pathlib import Path

PORT = 4318  # OTLP/HTTP's own port
MAX_BODY = 4 * 1024 * 1024  # what Claude Code sends every 5 seconds is far smaller
MAX_DECODED = 4 * MAX_BODY
REQUEST_TIMEOUT_SECONDS = 30

KNOWN_AGENTS = {"claude-code"}  # the exporter's service.name, pinned by the managed settings
UNKNOWN_POD = "unknown pod or wrong token"  # agent/audit_log.py records no such line
_BEARER = re.compile(r"Bearer ([0-9a-f]{64})")
_TOOL = re.compile(r"[A-Za-z0-9_.:-]{1,128}")
MAX_LENGTH = 500  # of a command line or a path, in characters; then "…"
MASK = "[masked]"
# A candidate for masking: 20 characters or more of what keys and tokens are made of (base64 included),
# not a dot or `=`, so `API_KEY=` and a file's extension stay readable.
_WORD = re.compile(r"[A-Za-z0-9+/_-]{20,}")


def _random_looking(word):
    """Whether a long word looks random rather than written: how often its letters and digits change
    between lowercase, uppercase and digit. A word, a path or a camelCase name rarely does; a key, a
    token, a hash or base64 does all the time."""
    kinds = ["d" if c.isdigit() else "u" if c.isupper() else "l" for c in word if c.isalnum()]
    if len(kinds) < 16:
        return False
    switches = sum(a != b for a, b in zip(kinds, kinds[1:])) / len(kinds)
    return switches >= 0.45 or (switches >= 0.3 and "d" in kinds)


def _mask(text):
    return _WORD.sub(lambda found: MASK if _random_looking(found[0]) else found[0], text)


def _truncate(text):
    return text if len(text) <= MAX_LENGTH else text[:MAX_LENGTH] + "…"


def _attributes(entries):
    """{key: value} of OTLP attributes, the string values only."""
    found = {}
    for entry in entries if isinstance(entries, list) else ():
        if isinstance(entry, dict) and isinstance(entry.get("key"), str):
            value = (entry.get("value") or {}).get("stringValue") if isinstance(entry.get("value"), dict) else None
            if isinstance(value, str):
                found[entry["key"]] = value
    return found


def _json_object(text):
    try:
        value = json.loads(text) if isinstance(text, str) else None
    except ValueError:
        return {}
    return value if isinstance(value, dict) else {}


def _list(value):
    return [item for item in value if isinstance(item, dict)] if isinstance(value, list) else []


def _action(agent, attributes):
    """What is kept of one tool call: the agent, the tool, and the command line or the path, when the
    event has one. Every other attribute is dropped, the tool's other arguments (a file's content, the
    text of an edit) and its error included."""
    tool = attributes.get("tool_name")
    action = {"agent": agent, "tool": tool if tool and _TOOL.fullmatch(tool) else None}
    # Claude Code's Bash tool (tool_parameters, with OTEL_LOG_TOOL_DETAILS).
    parameters = _json_object(attributes.get("tool_parameters"))
    command = parameters.get("full_command") or parameters.get("bash_command")
    if isinstance(command, str) and command:
        action["command"] = _truncate(_mask(command))
    # Write, Edit, NotebookEdit and Read (tool_input, with OTEL_LOG_TOOL_DETAILS): only the path.
    arguments = _json_object(attributes.get("tool_input"))
    path = arguments.get("file_path") or arguments.get("notebook_path")
    if isinstance(path, str) and path:
        action["path"] = _truncate(path)
    return action


def actions(body):
    """The actions in an OTLP export request (a decoded JSON object), in its order: one per
    `tool_result` event, with its agent when the exporter is one it knows, else None. Anything malformed
    is skipped."""
    found = []
    for resource_logs in _list(body.get("resourceLogs")):
        resource = resource_logs.get("resource")
        name = _attributes(resource.get("attributes") if isinstance(resource, dict) else None).get("service.name")
        agent = name if name in KNOWN_AGENTS else None  # never a reason to drop: the token decided already
        for scope_logs in _list(resource_logs.get("scopeLogs")):
            for record in _list(scope_logs.get("logRecords")):
                attributes = _attributes(record.get("attributes"))
                if attributes.get("event.name") == "tool_result":
                    found.append(_action(agent, attributes))
    return found


class Collector:
    def __init__(self, pods_file, out=sys.stdout):
        self.pods_file = Path(pods_file)
        self.out = out
        self.lock = threading.Lock()

    def _pods(self):
        try:
            pods = json.loads(self.pods_file.read_text())["pods"]
            return pods if isinstance(pods, dict) else {}
        except (OSError, ValueError, KeyError, TypeError):
            return {}  # nothing from the agent yet: every pod is refused

    def pod(self, authorization):
        """The pod whose token `authorization` (the request's header) carries, or None."""
        found = _BEARER.fullmatch(authorization or "")
        if not found:
            return None
        digest = hashlib.sha256(found[1].encode()).hexdigest()
        for pod_id, pod in self._pods().items():
            expected = pod.get("token_sha256") if isinstance(pod, dict) else None
            if isinstance(expected, str) and hmac.compare_digest(digest, expected):
                return pod_id
        return None

    def write_lines(self, text):
        """Print lines, whole: one request's lines are never mixed with another's."""
        if text:
            with self.lock:
                self.out.write(text)
                self.out.flush()

    def receive(self, pod_id, body):
        self.write_lines("".join(f"action pod={pod_id} {json.dumps(action)}\n" for action in actions(body)))


class BadRequest(Exception):
    def __init__(self, status):
        super().__init__(status)
        self.status = status


def _decode(data, encoding):
    """The JSON object a request's body holds, gzip or not. Raises BadRequest."""
    if encoding == "gzip":
        inflater = zlib.decompressobj(wbits=31)
        try:
            data = inflater.decompress(data, MAX_DECODED + 1)
        except zlib.error:
            raise BadRequest(400) from None
        if len(data) > MAX_DECODED or inflater.unconsumed_tail:
            raise BadRequest(413)
    elif encoding not in (None, "", "identity"):
        raise BadRequest(415)
    try:
        body = json.loads(data)
    except ValueError:  # UnicodeDecodeError included
        raise BadRequest(400) from None
    if not isinstance(body, dict):
        raise BadRequest(400)
    return body


def server(collector, host="0.0.0.0", port=PORT):
    class Handler(http.server.BaseHTTPRequestHandler):
        timeout = REQUEST_TIMEOUT_SECONDS

        def answer(self, status):
            data = b"{}"  # an OTLP success with nothing rejected; an error's body says nothing more
            if status != 200:
                self.close_connection = True  # the body may be unread
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_POST(self):
            if self.path != "/v1/logs":
                return self.answer(404)
            pod_id = collector.pod(self.headers.get("Authorization"))
            if pod_id is None:
                collector.write_lines(f"refused: {UNKNOWN_POD}\n")
                return self.answer(401)
            if (self.headers.get("Content-Type") or "").split(";")[0].strip().lower() != "application/json":
                return self.answer(415)
            try:
                length = int(self.headers.get("Content-Length") or "")
            except ValueError:
                return self.answer(411)
            if not 0 <= length <= MAX_BODY:
                return self.answer(413)
            try:
                body = _decode(self.rfile.read(length), (self.headers.get("Content-Encoding") or "").lower())
            except BadRequest as error:
                return self.answer(error.status)
            collector.receive(pod_id, body)
            self.answer(200)

        def log_message(self, *args):
            pass  # a request's line names no pod: the action lines say what matters

    return http.server.ThreadingHTTPServer((host, port), Handler)


def main():
    collector = Collector("/etc/agent-actions/pods/pods.json")
    print(f"agent actions collector: listening on {PORT}", file=sys.stderr, flush=True)
    server(collector).serve_forever()


if __name__ == "__main__":
    main()
