"""Workspace mode: agent actions (#316, ADR 18), each tool call a pod's AI agent makes, recorded outside the pod.

Standard library only, used by private_ai_agent.py and pods.py. Claude Code in a pod exports its events
over OpenTelemetry, as the base image's managed settings say (pod/base/claude-managed-settings.json), to
the collector (pod/agent-actions/collector.py), which the agent deploys in its own namespace. Each pod
sends its own token, from a file the agent mounts (a session cannot change it); the collector holds only
the tokens' hashes and knows the pod from the token. It prints one line per tool call, which the audit log
reads from the kubelet's files (audit_log.py, kind `action`).
"""

import datetime
import hashlib
import hmac
import json
import logging
import os
import re
import subprocess

log = logging.getLogger("private-ai-agent")

NAMESPACE = "private-ai-actions"  # workspaces.agentActions.namespace in the chart
PORT = 4318
LABELS = {"app": "agent-actions"}
# Where Claude Code's managed settings send the events (pod/base/claude-managed-settings.json).
HOST = f"agent-actions.{NAMESPACE}.svc.cluster.local"
# Where a pod's token is mounted (pod/base/podded-otel-headers reads `token` there).
TOKEN_MOUNT = "/etc/pod-actions"
COMPONENT = {"app.kubernetes.io/managed-by": "podded-agent", "podded/component": "agent-actions"}
PODS_SECRET = "agent-actions-pods"
UID = 10001  # the collector's user (pod/agent-actions/Dockerfile)
SPEC_HASH_ANNOTATION = "podded/spec-hash"  # as in pods.py: equal hashes mean nothing to do
KUBECTL_TIMEOUT_SECONDS = 120
_RESTRICTED = {"allowPrivilegeEscalation": False, "capabilities": {"drop": ["ALL"]}}


def pod_token(key, pod_id):
    """The pod's token for the collector. Derived from the agent's pod key, so it stays the same each time
    the settings are applied; its own label, so it opens nothing else (the git relay, the proxy)."""
    return hmac.new(key, f"agent-actions:{pod_id}".encode(), hashlib.sha256).hexdigest()


def token_secret_name(pod_id):
    return f"pod-{pod_id}-actions"


def bypass_proxy(proxy_env):
    """`proxy_env` (the egress proxy's variables, ADR 6) with the collector added to NO_PROXY: it is inside
    the cluster and plain HTTP, and the proxy would refuse it."""
    return [{**entry, "value": f"{entry['value']},{HOST}"}
            if entry["name"] in ("NO_PROXY", "no_proxy") and "value" in entry else entry
            for entry in proxy_env]


def render_collector(settings, pod_key, image):
    """The collector's objects for valid workspace `settings`: the pods it accepts (token hashes only),
    and the collector itself when its `image` is known (None while it is not published: the pods' list
    is still kept up to date)."""
    pods = {pod["id"]: {"token_sha256": hashlib.sha256(pod_token(pod_key, pod["id"]).encode()).hexdigest()}
            for pod in settings["pods"]}
    meta = {"namespace": NAMESPACE, "labels": dict(COMPONENT)}
    objects = [{
        "apiVersion": "v1",
        "kind": "Secret",
        "metadata": {"name": PODS_SECRET, **meta},
        "stringData": {"pods.json": json.dumps({"pods": pods}, sort_keys=True)},
    }]
    if image is None:
        return objects
    objects.append({
        "apiVersion": "apps/v1",
        "kind": "Deployment",
        "metadata": {"name": "agent-actions", **meta},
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
                        "fsGroup": UID,  # the pods' list is readable by the group (defaultMode below)
                        "seccompProfile": {"type": "RuntimeDefault"},
                    },
                    "containers": [{
                        "name": "collector",  # audit_log.SOURCES reads this container's log
                        "image": image,
                        "ports": [{"name": "otlp", "containerPort": PORT}],
                        "securityContext": {**_RESTRICTED, "readOnlyRootFilesystem": True},
                        "readinessProbe": {"tcpSocket": {"port": "otlp"}, "periodSeconds": 10},
                        "resources": {"requests": {"cpu": "10m", "memory": "32Mi"},
                                      "limits": {"memory": "256Mi"}},
                        "volumeMounts": [{"name": "pods", "mountPath": "/etc/agent-actions/pods",
                                          "readOnly": True}],
                    }],
                    # A Secret volume: a new or deleted pod reaches the collector without a restart,
                    # within about a minute.
                    "volumes": [{"name": "pods", "secret": {"secretName": PODS_SECRET, "optional": True,
                                                            "defaultMode": 0o440}}],
                },
            },
        },
    })
    return objects


class AgentActionsError(Exception):
    """The cluster could not be read or written."""


def _hashed(obj):
    digest = hashlib.sha256(json.dumps(obj, sort_keys=True).encode()).hexdigest()[:16]
    obj["metadata"]["annotations"] = {SPEC_HASH_ANNOTATION: digest}
    return obj


class AgentActions:
    """The collector's objects, in its namespace. The only command run is kubectl, with fixed arguments."""

    def __init__(self, kubectl, run=subprocess.run):
        self.kubectl = kubectl
        self.run = run

    def _kubectl(self, *args, stdin=None):
        try:
            return self.run([self.kubectl, "-n", NAMESPACE, *args], input=stdin, capture_output=True,
                            timeout=KUBECTL_TIMEOUT_SECONDS)
        except (OSError, subprocess.TimeoutExpired) as error:
            raise AgentActionsError(f"could not run kubectl: {error.__class__.__name__}") from None

    def apply(self, settings, pod_key, image):
        """Apply the collector's objects that are missing or were generated differently."""
        objects = [_hashed(obj) for obj in render_collector(settings, pod_key, image)]
        selector = ",".join(f"{k}={v}" for k, v in COMPONENT.items())
        result = self._kubectl("get", "secret,deployment", "-l", selector, "-o", "json")
        try:
            items = json.loads(result.stdout)["items"] if result.returncode == 0 else None
        except (ValueError, KeyError, TypeError):
            items = None
        if not isinstance(items, list):
            raise AgentActionsError("could not read the agent actions collector")
        applied = {(o.get("kind"), o.get("metadata", {}).get("name")):
                   (o.get("metadata", {}).get("annotations") or {}).get(SPEC_HASH_ANNOTATION) for o in items}
        changed = [o for o in objects if applied.get((o["kind"], o["metadata"]["name"]))
                   != o["metadata"]["annotations"][SPEC_HASH_ANNOTATION]]
        if not changed:
            return
        document = json.dumps({"apiVersion": "v1", "kind": "List", "items": changed}).encode()
        result = self._kubectl("apply", "-f", "-", stdin=document)
        if result.returncode != 0:
            raise AgentActionsError("kubectl apply failed: " + result.stderr.decode("utf-8", "replace").strip()[-400:])
        log.info("agent actions collector: applied %s", ", ".join(o["kind"] for o in changed))


# ------------------------------------------------------------------------- counts for the dashboard
WINDOW_DAYS = 7
MAX_COUNT = 10 ** 12
_TOOL = re.compile(r"[A-Za-z0-9_.:-]{1,128}")  # pod/agent-actions/collector.py _TOOL; Contract 2's


class ActionCounts:
    """Per pod, how many tool calls its agent reported over the last WINDOW_DAYS days (UTC, today
    included), and the time and tool of the last one: what the dashboard shows (Contract 2 pod
    `actions`). Kept in `path` (root only) across restarts of the agent. Never a command line or a path:
    those stay in the machine's audit log."""

    def __init__(self, path, clock):
        self.path = path
        self.clock = clock
        self.pods = {}  # {pod id: {"days": {YYYY-MM-DD: count}, "last": UTC second, "tool": name or None}}
        try:
            saved = json.loads(self.path.read_text())
            if isinstance(saved, dict) and isinstance(saved.get("pods"), dict):
                self.pods = {pod: entry for pod, entry in saved["pods"].items() if _valid(entry)}
        except FileNotFoundError:
            pass
        except (OSError, ValueError):
            log.warning("could not read the agent actions counted in %s: starting again", self.path)

    def _oldest_day(self):
        today = datetime.datetime.fromtimestamp(self.clock(), datetime.timezone.utc).date()
        return (today - datetime.timedelta(days=WINDOW_DAYS - 1)).isoformat()

    def add(self, records):
        """Count the actions among `records` (the audit log's, just written) and forget days past the
        window."""
        changed = False
        for record in records:
            pod = record.get("pod")
            if record.get("kind") != "action" or not isinstance(pod, str):
                continue
            when = record["time"][:19] + "Z"
            entry = self.pods.setdefault(pod, {"days": {}, "last": when, "tool": None})
            day = when[:10]
            entry["days"][day] = min(entry["days"].get(day, 0) + 1, MAX_COUNT)
            if when >= entry["last"]:
                tool = record.get("tool")
                entry["last"], entry["tool"] = when, tool if isinstance(tool, str) and _TOOL.fullmatch(tool) else None
            changed = True
        oldest = self._oldest_day()
        for pod in list(self.pods):
            days = {day: count for day, count in self.pods[pod]["days"].items() if day >= oldest}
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
            log.warning("could not keep the agent actions counted in %s: %s", self.path, error.__class__.__name__)

    def report(self, pod_ids):
        """{pod id: {"count", "last", "tool"}} for the pods in `pod_ids` with an action in the window."""
        oldest = self._oldest_day()
        found = {}
        for pod in pod_ids:
            entry = self.pods.get(pod)
            count = sum(n for day, n in entry["days"].items() if day >= oldest) if entry else 0
            if count:
                found[pod] = {"count": min(count, MAX_COUNT), "last": entry["last"], "tool": entry["tool"]}
        return found


def _valid(entry):
    return (isinstance(entry, dict) and isinstance(entry.get("days"), dict)
            and all(isinstance(day, str) and isinstance(n, int) for day, n in entry["days"].items())
            and isinstance(entry.get("last"), str) and (entry.get("tool") is None or isinstance(entry["tool"], str)))
