"""Workspace mode: the MCP relay (#346, ADR 19), through which an AI agent in a pod uses the team's services'
MCP servers (Linear's) without the pod ever holding their tokens, each pod with its own developer's (#347,
ADR 20).

Standard library only, used by private_ai_agent.py and pods.py. Claude Code in a pod sees one MCP server,
`podded`, the relay (pod/base/managed-mcp.json), and so do Codex and OpenCode (#350, pod/base/codex-*.toml and
opencode-managed.json). Each reaches it with the pod's own token from a file the agent mounts. The relay (pod/mcp-relay/, in its own namespace) holds only the tokens' hashes, gathers the
tools of the MCP servers of the pod's role, named after their server (linear__list_issues), and calls them
with the token that pod's developer gave. The catalog of MCP servers is the tool catalog's `mcpServers`; a
role names the ones its pods use (`mcpServers` in the settings), and may allow or block each of their tools
(`mcpTools`, #348, ADR 21): the relay neither lists nor calls a blocked one.

A token is one developer's, for one pod and one server: kind `mcp_token`, named `<server>_<pod id>`
(token_name), its destination the server's host. The developer seals it in their browser to the machine key
through a connect link (ADR 20), or root sets it on the machine (`secret set mcp_token linear --pod <id>
--destination mcp.linear.app`, ADR 16 §11), which wins. There is no token for the whole installation.

Who makes what, as for the agent actions collector (ADR 18): the chart makes the relay's namespace, its
Service and its lockdown; the agent deploys the relay (its image is pinned in the tool catalog) and writes the
Secrets `mcp-relay-pods` (each pod's token hash) and `mcp-relay-servers` (each server's address, and each
pod's tokens). The tokens are only ever written with `kubectl create|replace` on stdin, never `apply`, which
copies the object into an annotation, never a command's argument, a file, a log or a report.
"""

import base64
import binascii
import datetime
import hashlib
import hmac
import json
import logging
import os
import re
import subprocess
import urllib.parse

from sealed_secrets import HOSTNAME_PATTERN, KEEP, MCP_TOKEN_NAME_PATTERN, matches

log = logging.getLogger("private-ai-agent")

NAMESPACE = "private-ai-mcp"  # workspaces.mcpRelay.namespace in the chart
PORT = 8000
LABELS = {"app": "mcp-relay"}
HOST = f"mcp-relay.{NAMESPACE}.svc.cluster.local"
# pod/base names it for each agent: managed-mcp.json, codex-config.toml and codex-requirements.toml (which
# compares it as text), opencode-managed.json.
URL = f"http://{HOST}:{PORT}/mcp"
# Where a pod's token is mounted (pod/base/podded-mcp-headers reads `token` there).
TOKEN_MOUNT = "/etc/pod-mcp"
COMPONENT = {"app.kubernetes.io/managed-by": "podded-agent", "podded/component": "mcp-relay"}
PODS_SECRET = "mcp-relay-pods"
SERVERS_SECRET = "mcp-relay-servers"
CONFIG_DIR = "/etc/mcp-relay"  # where the relay reads its configuration (pod/mcp-relay/config.go)
UID = 10003  # the relay's user (pod/mcp-relay/Dockerfile)
SPEC_HASH_ANNOTATION = "podded/spec-hash"  # as in pods.py: equal hashes mean nothing to do
KUBECTL_TIMEOUT_SECONDS = 120
_RESTRICTED = {"allowPrivilegeEscalation": False, "capabilities": {"drop": ["ALL"]}}
# A server's name prefixes its tools' (linear__list_issues): never an underscore (pod/mcp-relay/config.go).
# At most 23 characters: with "_" and a pod's id (40 at most) it names that pod's token for the server
# (token_name), within a sealed secret's name (64).
SERVER_NAME_PATTERN = re.compile(r"[a-z][a-z0-9-]{0,22}")
CATALOG_FIELDS = {"name", "url", "host", "title", "token", "tools"}
# A tool's name as its server gives it, in a role's rule (`mcpTools`, pod/mcp-relay/config.go).
TOOL_NAME_PATTERN = re.compile(r"[A-Za-z0-9_.-]{1,128}")
MAX_TOOL_EXCEPTIONS = 200


class McpRelayError(Exception):
    """The catalog's MCP servers are malformed, or the cluster could not be read or written. Never a token."""


def pod_token(key, pod_id):
    """The pod's token for the relay. Derived from the agent's pod key, so it stays the same each time the
    settings are applied; its own label, so it opens nothing else (the git relay, the collector)."""
    return hmac.new(key, f"mcp-relay:{pod_id}".encode(), hashlib.sha256).hexdigest()


def token_secret_name(pod_id):
    return f"pod-{pod_id}-mcp"


def token_name(server, pod_id):
    """The name of the token of the pod `pod_id` for the MCP server `server` (kind `mcp_token`). Neither holds
    an underscore, so it is cut in one place; the pod is part of what the developer's browser seals."""
    return f"{server}_{pod_id}"


def token_pod(name):
    """(server, pod id) of a token's name, or None when it is not one (the installation's token of #346)."""
    match = MCP_TOKEN_NAME_PATTERN.fullmatch(name) if isinstance(name, str) else None
    return match.groups() if match else None


def bypass_proxy(proxy_env):
    """`proxy_env` (the egress proxy's variables, ADR 6) with the relay added to NO_PROXY: it is inside the
    cluster and plain HTTP, and the proxy would refuse it."""
    return [{**entry, "value": f"{entry['value']},{HOST}"}
            if entry["name"] in ("NO_PROXY", "no_proxy") and "value" in entry else entry
            for entry in proxy_env]


def catalog_servers(catalog):
    """{name: {"url", "host"}} of the catalog's MCP servers (`mcpServers`, each its name, its MCP address and
    the host of that address; `title` and `token` are what the connect page shows of it and `tools` what the
    role form suggests for its tools, the dashboard's).
    Raises McpRelayError when one is not an address the relay may reach: HTTPS on its own port, to a
    hostname, with nothing else in it, the relay refusing the rest (config.go)."""
    servers = {}
    for entry in catalog.get("mcpServers") or []:
        if not (isinstance(entry, dict) and {"name", "url", "host"} <= set(entry) <= CATALOG_FIELDS):
            raise McpRelayError("an MCP server of the tool catalog is not {name, url, host}")
        name, url, host = entry["name"], entry["url"], entry["host"]
        try:
            parts = urllib.parse.urlsplit(url) if isinstance(url, str) else None
            port = parts.port if parts else None
        except ValueError:
            parts = None
        if not (matches(name, SERVER_NAME_PATTERN) and name not in servers and matches(host, HOSTNAME_PATTERN)
                and parts is not None and parts.scheme == "https" and parts.netloc == host and port is None
                and not parts.query and not parts.fragment):
            raise McpRelayError(f"the tool catalog's MCP server {name!r} is not one the relay may reach")
        servers[name] = {"url": url, "host": host}
    return servers


def pod_servers(settings, servers):
    """{pod id: [server names]} of the pods whose role names MCP servers the catalog has (`servers`,
    catalog_servers), in the role's order. A name the catalog does not have is logged and left out."""
    roles = {role["alias"]: role.get("mcpServers") or [] for role in settings["roles"]}
    for alias, names in roles.items():
        for name in names:
            if name not in servers:
                log.error("MCP relay: the role %s names the MCP server %s, which this release's tool catalog "
                          "does not have: it is not used", alias, name)
    found = {pod["id"]: [name for name in roles[pod["role"]] if name in servers] for pod in settings["pods"]}
    return {pod_id: names for pod_id, names in found.items() if names}


def tool_rules(settings):
    """{role alias: {server: {"default", "except"}}} of the roles' rules for their MCP servers' tools
    (`mcpTools`, #348, ADR 21), as the relay reads them: the tools in `except`, sorted, are the opposite of
    `default`. A server without a rule has every tool allowed."""
    return {role["alias"]: {name: {"default": rule["default"], "except": sorted(rule.get("except") or [])}
                            for name, rule in (role.get("mcpTools") or {}).items()}
            for role in settings["roles"]}


def connect(settings, servers, use, held=lambda: {}):
    """What the relay gets for valid workspace `settings`: ({pod id: {server: {"token": …, "tools": …}}}, the
    statuses to report). A pod is there when its role names an MCP server of the catalog, each with the token
    that pod's developer gave, or without one while they gave none (the relay then says to connect it), and
    with its role's rule for the server's tools when it has one (tool_rules).

    `use(name, host)` gives (value, status) for the token named `name` (token_name), to be sent to `host` only:
    the Agent's, over the sealed secrets (sealed_secrets.SealedSecrets.use), so the token set on the machine
    wins, an older version is refused and a removed one is never used again. A value that is KEEP is what the
    relay holds for that pod and server now: `held()` gives {pod id: {server: token}}, read only then."""
    pods, statuses, kept = {}, [], None
    rules, role_of = tool_rules(settings), {pod["id"]: pod["role"] for pod in settings["pods"]}
    for pod_id, names in pod_servers(settings, servers).items():
        pods[pod_id] = {}
        for name in names:
            value, status = use(token_name(name, pod_id), servers[name]["host"])
            if status is not None:
                statuses.append(status)
            if value is KEEP:
                if kept is None:
                    kept = held()
                value = (kept.get(pod_id) or {}).get(name)
            pods[pod_id][name] = {"token": value} if value else {}
            if name in rules[role_of[pod_id]]:
                pods[pod_id][name]["tools"] = rules[role_of[pod_id]][name]
    return pods, statuses


def render(settings, pod_key, image, servers, connected):
    """The relay's objects for valid workspace `settings`: the pods it accepts (token hashes only), the
    catalog's `servers` its pods use with each pod's tokens (`connected`, from connect(); no Secret when no
    pod uses an MCP server), and the relay itself when its `image` is known (None while it is not published:
    its Secrets are still kept up to date)."""
    pods = {pod["id"]: {"token_sha256": hashlib.sha256(pod_token(pod_key, pod["id"]).encode()).hexdigest()}
            for pod in settings["pods"]}
    meta = {"namespace": NAMESPACE, "labels": dict(COMPONENT)}
    objects = [{
        "apiVersion": "v1",
        "kind": "Secret",
        "metadata": {"name": PODS_SECRET, **meta},
        "stringData": {"pods.json": json.dumps({"pods": pods}, sort_keys=True)},
    }]
    if connected:
        used = sorted({name for names in connected.values() for name in names})
        objects.append({
            "apiVersion": "v1",
            "kind": "Secret",
            "metadata": {"name": SERVERS_SECRET, **meta},
            "stringData": {"servers.json": json.dumps(
                {"servers": {name: {"url": servers[name]["url"]} for name in used}, "pods": connected},
                sort_keys=True)},
        })
    if image is None:
        return objects
    objects.append({
        "apiVersion": "apps/v1",
        "kind": "Deployment",
        "metadata": {"name": "mcp-relay", **meta},
        "spec": {
            "replicas": 1,
            "selector": {"matchLabels": dict(LABELS)},
            "template": {
                "metadata": {"labels": dict(LABELS)},
                "spec": {
                    "automountServiceAccountToken": False,
                    "enableServiceLinks": False,
                    "securityContext": {
                        "runAsNonRoot": True,
                        "runAsUser": UID,
                        "runAsGroup": UID,
                        "fsGroup": UID,  # its Secrets are readable by the group (defaultMode below)
                        "seccompProfile": {"type": "RuntimeDefault"},
                    },
                    "containers": [{
                        "name": "relay",  # audit_log.SOURCES reads this container's log
                        "image": image,
                        "ports": [{"name": "mcp", "containerPort": PORT}],
                        "securityContext": {**_RESTRICTED, "readOnlyRootFilesystem": True},
                        "readinessProbe": {"tcpSocket": {"port": "mcp"}, "periodSeconds": 10},
                        "resources": {"requests": {"cpu": "10m", "memory": "32Mi"},
                                      "limits": {"memory": "256Mi"}},
                        "volumeMounts": [
                            {"name": "pods", "mountPath": f"{CONFIG_DIR}/pods", "readOnly": True},
                            {"name": "servers", "mountPath": f"{CONFIG_DIR}/servers", "readOnly": True},
                        ],
                    }],
                    # Secret volumes: a new or deleted pod, a replaced token or a role's changed rule for
                    # a server's tools reaches the relay without a restart, within about a minute. No servers Secret: the relay knows no server.
                    "volumes": [
                        {"name": "pods", "secret": {"secretName": PODS_SECRET, "optional": True,
                                                    "defaultMode": 0o440}},
                        {"name": "servers", "secret": {"secretName": SERVERS_SECRET, "optional": True,
                                                       "defaultMode": 0o440}},
                    ],
                },
            },
        },
    })
    return objects


def _hashed(obj):
    digest = hashlib.sha256(json.dumps(obj, sort_keys=True).encode()).hexdigest()[:16]
    obj["metadata"]["annotations"] = {SPEC_HASH_ANNOTATION: digest}
    return obj


class McpRelay:
    """The relay's objects, in its namespace. The only command run is kubectl, with fixed arguments."""

    def __init__(self, kubectl, run=subprocess.run):
        self.kubectl = kubectl
        self.run = run

    def _kubectl(self, *args, stdin=None):
        try:
            return self.run([self.kubectl, "-n", NAMESPACE, *args], input=stdin, capture_output=True,
                            timeout=KUBECTL_TIMEOUT_SECONDS)
        except (OSError, subprocess.TimeoutExpired) as error:
            raise McpRelayError(f"could not run kubectl: {error.__class__.__name__}") from None

    def _listed(self):
        """The relay's Secrets and Deployment as the cluster has them. Raises McpRelayError."""
        selector = ",".join(f"{k}={v}" for k, v in COMPONENT.items())
        result = self._kubectl("get", "secret,deployment", "-l", selector, "-o", "json")
        try:
            items = json.loads(result.stdout)["items"] if result.returncode == 0 else None
        except (ValueError, KeyError, TypeError):
            items = None
        if not isinstance(items, list):
            raise McpRelayError("could not read the MCP relay's namespace")
        return items

    def held(self):
        """{pod id: {server: token}} of the tokens the relay holds now, for one to keep while what should
        replace it is unknown (connect): read from its servers Secret, never logged. Raises McpRelayError."""
        secret = next((item for item in self._listed() if item.get("kind") == "Secret"
                       and (item.get("metadata") or {}).get("name") == SERVERS_SECRET), None)
        if secret is None:
            return {}
        try:
            # The cluster answers `data`; tests/fake-kubectl keeps the `stringData` it was given.
            text = (secret["stringData"]["servers.json"] if "stringData" in secret
                    else base64.b64decode(secret["data"]["servers.json"], validate=True).decode())
            return {pod_id: {name: entry["token"] for name, entry in names.items()
                             if isinstance(entry.get("token"), str)}
                    for pod_id, names in json.loads(text)["pods"].items()}
        except (KeyError, TypeError, AttributeError, ValueError, binascii.Error):
            return {}

    def apply(self, settings, pod_key, image, servers, connected):
        """Make the relay's objects what `render` says, writing only those missing or generated differently.
        Raises McpRelayError."""
        objects = [_hashed(obj) for obj in render(settings, pod_key, image, servers, connected)]
        items = self._listed()
        applied = {(o.get("kind"), (o.get("metadata") or {}).get("name")):
                   ((o.get("metadata") or {}).get("annotations") or {}).get(SPEC_HASH_ANNOTATION) for o in items}
        changed = [o for o in objects if applied.get((o["kind"], o["metadata"]["name"]), False)
                   != o["metadata"]["annotations"][SPEC_HASH_ANNOTATION]]
        for obj in changed:
            if obj["metadata"]["name"] == SERVERS_SECRET:
                existed = ("Secret", SERVERS_SECRET) in applied
                result = self._kubectl("replace" if existed else "create", "-f", "-", stdin=json.dumps(obj).encode())
                if result.returncode != 0:
                    raise McpRelayError(f"could not save {SERVERS_SECRET}")  # kubectl's message could quote it
                log.info("MCP relay: saved the tokens of %s pod(s)",
                         sum(1 for names in connected.values() if any("token" in entry for entry in names.values())))
        public = [o for o in changed if o["metadata"]["name"] != SERVERS_SECRET]
        if public:
            document = json.dumps({"apiVersion": "v1", "kind": "List", "items": public}).encode()
            result = self._kubectl("apply", "-f", "-", stdin=document)
            if result.returncode != 0:
                raise McpRelayError("kubectl apply failed: " + result.stderr.decode("utf-8", "replace").strip()[-400:])
            log.info("MCP relay: applied %s", ", ".join(o["kind"] for o in public))
        if not connected and ("Secret", SERVERS_SECRET) in applied:
            result = self._kubectl("delete", "secret", SERVERS_SECRET, "--ignore-not-found")
            if result.returncode != 0:
                raise McpRelayError(f"could not remove {SERVERS_SECRET}")
            log.info("MCP relay: no pod uses an MCP server any more, so it calls none")


# ------------------------------------------------------------------------- counts for the dashboard
WINDOW_DAYS = 7
MAX_COUNT = 10 ** 12
_REPORTED_TOOL = re.compile(r"[A-Za-z0-9_.:-]{1,128}")  # what the relay logs of a tool's name; Contract 2's
_DAY = re.compile(r"\d{4}-\d\d-\d\d")
_SECOND = re.compile(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ")  # Contract 2's `last`


class McpCalls:
    """Per pod, how many calls its AI agent made through the relay over the last WINDOW_DAYS days (UTC, today
    included), how many of them the role's rule blocked, and the time, server and tool of the last one: what
    the dashboard shows (Contract 2 pod `mcp`, #349). Counted from the audit log's records of kind `mcp`,
    kept in `path` (root only) across restarts of the agent. Never an argument or a result: the relay logs
    neither, so the machine does not have them."""

    def __init__(self, path, clock):
        self.path = path
        self.clock = clock
        # {pod id: {"days": {YYYY-MM-DD: [calls, blocked]}, "last": UTC second, "server": name, "tool": name or None}}
        self.pods = {}
        try:
            saved = json.loads(self.path.read_text())
            if isinstance(saved, dict) and isinstance(saved.get("pods"), dict):
                self.pods = {pod: entry for pod, entry in saved["pods"].items() if _valid_calls(entry)}
        except FileNotFoundError:
            pass
        except (OSError, ValueError):
            log.warning("could not read the MCP calls counted in %s: starting again", self.path)

    def _oldest_day(self):
        today = datetime.datetime.fromtimestamp(self.clock(), datetime.timezone.utc).date()
        return (today - datetime.timedelta(days=WINDOW_DAYS - 1)).isoformat()

    def add(self, records):
        """Count the MCP calls among `records` (the audit log's, just written) and forget days past the
        window."""
        changed = False
        for record in records:
            pod, server = record.get("pod"), record.get("server")
            if record.get("kind") != "mcp" or not isinstance(pod, str) or not matches(server, SERVER_NAME_PATTERN):
                continue
            when = record["time"][:19] + "Z"
            entry = self.pods.setdefault(pod, {"days": {}, "last": when, "server": server, "tool": None})
            calls, blocked = entry["days"].get(when[:10], [0, 0])
            entry["days"][when[:10]] = [min(calls + 1, MAX_COUNT),
                                        min(blocked + (record.get("outcome") == "blocked"), MAX_COUNT)]
            if when >= entry["last"]:
                tool = record.get("tool")
                entry["last"], entry["server"] = when, server
                entry["tool"] = tool if matches(tool, _REPORTED_TOOL) else None
            changed = True
        oldest = self._oldest_day()
        for pod in list(self.pods):
            days = {day: counts for day, counts in self.pods[pod]["days"].items() if day >= oldest}
            if days != self.pods[pod]["days"]:
                changed = True
            if days:
                self.pods[pod]["days"] = days
            else:
                del self.pods[pod]
        if changed:
            self._save()

    def _save(self):
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            temporary = self.path.with_name(self.path.name + ".tmp")
            fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            with os.fdopen(fd, "w") as handle:
                json.dump({"pods": self.pods}, handle)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(temporary, self.path)
        except OSError as error:
            log.warning("could not keep the MCP calls counted in %s: %s", self.path, error.__class__.__name__)

    def report(self, pod_ids):
        """{pod id: {"count", "blocked", "last", "server", "tool"}} for the pods in `pod_ids` with a call in
        the window."""
        oldest = self._oldest_day()
        found = {}
        for pod in pod_ids:
            entry = self.pods.get(pod)
            kept = [counts for day, counts in entry["days"].items() if day >= oldest] if entry else []
            count = min(sum(calls for calls, _ in kept), MAX_COUNT)
            if count:
                found[pod] = {"count": count, "blocked": min(sum(blocked for _, blocked in kept), count),
                              "last": entry["last"], "server": entry["server"], "tool": entry["tool"]}
        return found


def _valid_calls(entry):
    return (isinstance(entry, dict) and isinstance(entry.get("days"), dict)
            and all(matches(day, _DAY) and isinstance(counts, list) and len(counts) == 2
                    and all(type(n) is int and n >= 0 for n in counts) for day, counts in entry["days"].items())
            and matches(entry.get("last"), _SECOND) and matches(entry.get("server"), SERVER_NAME_PATTERN)
            and (entry.get("tool") is None or matches(entry["tool"], _REPORTED_TOOL)))
