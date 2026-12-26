"""Hosts the egress proxy refused a pod (#315, ADR 6 §6): a blocked attempt is a request.

On each poll the agent hands over the connections the machine's audit log just recorded from the proxy's
log (audit_log.py, which reads the kubelet's files), and this keeps, per pod and host, how many times the
pod was refused and the first and last time, over a rolling window, in a file on the machine. The status
report carries them (Contract 2 `blocked`) for the pods the settings have, for an administrator to allow
the host for the pod's role in the dashboard, or not. Nothing is ever allowed here.

Only a refusal a role's allowlist could lift is kept: a CONNECT to port 443 of a host name, refused after
the pod proved who it is (`TCP_DENIED/403`). Not a wrong port, plain HTTP, an IP address, a preview, or a
client with no or wrong credentials (407), whose pod name is only the client's word (the audit log records
no pod for it). Host names, pod ids, counts and times only: a CONNECT carries no path, and the client's
address is not kept.
"""
import datetime
import json
import logging
import os
import re

from pod_logs import nanoseconds
from sealed_secrets import HOSTNAME_PATTERN

log = logging.getLogger("private-ai-agent")

WINDOW_SECONDS = 7 * 24 * 3600
MAX_REPORTED = 300  # Contract 2's limit
MAX_KEPT = 2000  # the file's: the most recent ones, so a pod trying hosts in a loop cannot fill the disk
MAX_COUNT = 10 ** 12

POD_ID_PATTERN = re.compile(r"[a-z](?:[a-z0-9-]{0,38}[a-z0-9])?")  # private_ai_agent.POD_ID_PATTERN
_UTC_SECOND = "%Y-%m-%dT%H:%M:%SZ"


def _utc_second(epoch):
    return datetime.datetime.fromtimestamp(epoch, datetime.timezone.utc).strftime(_UTC_SECOND)


class BlockedHosts:
    """The hosts refused per pod, kept in `path` (root only) across restarts of the agent."""

    def __init__(self, path, clock):
        self.path = path
        self.clock = clock
        # Where an agent from before the audit log (#154) had read the proxy's log up to with `kubectl logs`
        # (the kubelet's time of the last line), so what it counted is not counted again when the audit log
        # reads the proxy's files from their start; None once that is done. And {(pod, host): {"count",
        # "first", "last"}}, None until the log was read once, here or before a restart.
        self.read_until = None
        self.entries = None
        self._load()

    def _load(self):
        try:
            saved = json.loads(self.path.read_text())
            self.entries = {(e["pod"], e["host"]): {"count": e["count"], "first": e["first"], "last": e["last"]}
                            for e in saved["entries"]}
            self.read_until = saved["read_until"]
            if self.read_until is not None:
                nanoseconds(self.read_until)
        except FileNotFoundError:
            pass
        except (OSError, ValueError, KeyError, TypeError):
            log.warning("could not read the blocked hosts kept in %s: starting again", self.path)
            self.entries = self.read_until = None

    def _save(self):
        entries = [{"pod": pod, "host": host, **entry} for (pod, host), entry in self.entries.items()]
        temporary = self.path.with_name(self.path.name + ".tmp")
        self.path.parent.mkdir(parents=True, exist_ok=True)
        fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w") as handle:
            json.dump({"read_until": self.read_until, "entries": entries}, handle)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, self.path)

    def add(self, records, proxy_found):
        """Count the refusals among `records` (the audit log's, just written) and forget what is older than
        the window. `proxy_found` is whether the proxy's log was found and recorded: until it was once,
        nothing is known (unknown is not none), and the list is kept as it was."""
        if not proxy_found and self.entries is None:
            return
        now = self.clock()
        entries = dict(self.entries or {})
        after = nanoseconds(self.read_until) if self.read_until else None
        for record in records:
            if record.get("kind") != "connection":
                continue
            if after is not None and nanoseconds(record["time"]) <= after:
                continue  # counted by the agent before the audit log
            pod, host = record.get("pod"), record["host"]
            if not (record["outcome"] == "refused" and record["method"] == "CONNECT" and record["port"] == 443
                    and pod and POD_ID_PATTERN.fullmatch(pod) and HOSTNAME_PATTERN.fullmatch(host)):
                continue
            when = record["time"][:19] + "Z"
            entry = entries.get((pod, host))
            if entry is None:
                entries[(pod, host)] = {"count": 1, "first": when, "last": when}
            else:
                entries[(pod, host)] = {"count": min(entry["count"] + 1, MAX_COUNT),
                                        "first": min(entry["first"], when), "last": max(entry["last"], when)}
        oldest = _utc_second(now - WINDOW_SECONDS)
        kept = sorted(((key, entry) for key, entry in entries.items() if entry["last"] >= oldest),
                      key=lambda item: item[1]["last"], reverse=True)[:MAX_KEPT]
        self.entries = dict(kept)
        if proxy_found:
            self.read_until = None  # the audit log read the proxy's files: from now on each line comes once
        try:
            self._save()
        except OSError as error:
            log.warning("could not keep the blocked hosts in %s: %s", self.path, error.__class__.__name__)

    def report(self, pod_ids):
        """Contract 2 `blocked`: the pods in `pod_ids` (the settings'), the most recent MAX_REPORTED, by
        pod and host. None while the log was never read."""
        if self.entries is None:
            return None
        oldest = _utc_second(self.clock() - WINDOW_SECONDS)
        wanted = sorted(((key, entry) for key, entry in self.entries.items()
                         if key[0] in pod_ids and entry["last"] >= oldest),
                        key=lambda item: item[1]["last"], reverse=True)[:MAX_REPORTED]
        return [{"pod": pod, "host": host, **entry} for (pod, host), entry in sorted(wanted)]
