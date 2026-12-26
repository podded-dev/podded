"""The machine's audit log (#154): what entered and left each pod, and when pods came and went.

Standard library only, used by private_ai_agent.py. Written by the agent, as root, outside the cluster:
JSON lines, one file per UTC day (`YYYY-MM-DD.jsonl`), in a folder only root can read
(`/var/log/private-ai/audit/`, 0700, files 0600). No pod can reach it: pods have no access to the
machine's files. Each record has its `time` (UTC, microseconds) and its `kind`:

- `connection`, from the egress proxy's log (ADR 6): `pod`, `method`, `host`, `port`, `outcome`
  (`allowed` or `refused`). The time is when the proxy logged it, which for a tunnel is when it closed.
- `git`, from the git relay's log (ADR 8): `pod`, `repo`, `operation` (`fetch` or `push`), `outcome`, and
  for a refusal the relay's fixed `reason`.
- `pod`, from the agent itself: `pod`, `event` (`created`, `started`, `stopped`, `failed`, `deleted`),
  `role`, `version` (the settings version that asked), and for a failure its fixed `reason`. Who saved that
  version is in the dashboard's history: the machine never needs to know people.
- `action`, from the agent actions collector's log (#316, ADR 18): what a pod's AI agent reported of one
  tool call. `pod` (from the token the pod sent, never from what the agent said), `agent` (`claude-code`,
  None when the exporter was not one the collector knows),
  `tool` (its name, None when it was not one), and for a shell command its `command` (truncated, long
  random-looking strings masked), for a file its `path`. Never a file's content or a tool's output.
- `mcp`, from the MCP relay's log (#349, ADR 19): one call a pod's AI agent made to a tool of one of its
  role's MCP servers. `pod` (from the token the pod sent), `server`, `tool` (its name at that server, None
  when what the agent asked for was not a name), `outcome` (`allowed`: sent and answered; `blocked`: by the
  role's rule; `no_token`: the pod's developer gave none; `failed`: the service refused or was not reached)
  and `status`, the service's HTTP status (None when it was not asked or did not answer). Never the call's
  arguments or its result: the relay logs neither.
- `gap`: a stretch of a `source`'s log (`egress-proxy`, `git-relay`, `agent-actions` or `mcp-relay`) gone
  before it was read, after the line of time `since` (None: from its start) and before the one of time `until` (None: up
  to now).

A preview's identity (`pv.<id>`) is recorded as `preview`, its id, instead of `pod`. `pod` is None when
the proxy or the relay could not tell which pod it was (no or wrong credentials or token): the name a
client gives is only its word, and is not recorded. Never content: a CONNECT carries no path, the relay's
lines carry none, the client's address is not kept, an action carries a command line or a path only, and
an MCP call carries names only.

The proxy's, the relays' and the collector's lines are read from the kubelet's files on the machine (pod_logs.py), where
the last read stopped, so a restart of the agent or of a container loses nothing still on disk. A record
is written before the reader's place is saved: a crash in between writes it again, never loses it.
"""
import collections
import datetime
import json
import logging
import os
import re

import pod_logs

log = logging.getLogger("private-ai-agent")

DEFAULT_FOLDER = "/var/log/private-ai/audit"
DEFAULT_RETENTION_DAYS = 90
POD_LOGS = "/var/log/pods"

_POD_ID = re.compile(r"[a-z](?:[a-z0-9-]{0,38}[a-z0-9])?")  # private_ai_agent.POD_ID_PATTERN
_PREVIEW = re.compile(r"pv\.([a-z0-9]{10})")  # previews.identity
_DAY_FILE = re.compile(r"(\d{4}-\d\d-\d\d)\.jsonl")
# `logformat podded` in installer/chart/files/egress-proxy/squid.conf.
_CONNECTION = re.compile(r"\S+ pod=(?P<pod>\S+) client=\S+ (?P<method>[A-Z]+) (?P<host>\[[0-9A-Fa-f:.]+\]|[^\s:\[\]]+):(?P<port>\d{1,5}|-) "
                         r"(?P<result>[A-Z_]+)/(?P<status>\d{3})")
# The relay's request lines (pod/git-relay/relay.py, Relay.handle), after logging's time.
_GIT = re.compile(r"\d{4}-\d\d-\d\d \d\d:\d\d:\d\d,\d{3} pod=(?P<pod>\S+) repo=(?P<repo>https://\S+) "
                  r"(?P<command>git-upload-pack|git-receive-pack) (?:(?P<allowed>allowed)|refused: (?P<reason>.+))")
_OPERATIONS = {"git-upload-pack": "fetch", "git-receive-pack": "push"}
UNKNOWN_POD = "unknown pod or wrong token"  # relay.UNKNOWN_POD: the pod's id is only the client's word
# The collector's lines (pod/agent-actions/collector.py, Collector.receive): the pod its token proved.
_ACTION = re.compile(r"action pod=(?P<pod>\S+) (?P<record>\{.*\})")
_ACTION_REQUIRED = ("agent", "tool")  # each a string or None
_ACTION_OPTIONAL = ("command", "path")  # each a string, when there
# The MCP relay's call lines (pod/mcp-relay/relay.go, Relay.logCall): the pod its token proved, and a server
# of its role (mcp_relay.SERVER_NAME_PATTERN), the tool as the relay's `field` keeps it. Its other lines (a
# list, a refusal, an unknown tool) are not calls to a service's tool.
_MCP = re.compile(r"call pod=(?P<pod>\S+) server=(?P<server>[a-z][a-z0-9-]{0,22}) tool=(?P<tool>[A-Za-z0-9._:-]{1,128}) "
                  r"outcome=(?P<outcome>allowed|blocked|failed|no_token) status=(?P<status>\d{3}|-)")


Collected = collections.namedtuple("Collected", "records found")
Collected.__doc__ = """`records`: the records written by one collect. `found`: the sources whose log was found
(none when nothing could be written: then nothing was read either)."""


_EPOCH = datetime.datetime(1970, 1, 1, tzinfo=datetime.timezone.utc)


def _time(kubelet_time):
    """A kubelet time (up to nanoseconds) as the log's: UTC, microseconds."""
    moment = _EPOCH + datetime.timedelta(microseconds=pod_logs.nanoseconds(kubelet_time) // 1000)
    return moment.strftime("%Y-%m-%dT%H:%M:%S.%fZ")


def _now(clock):
    return datetime.datetime.fromtimestamp(clock(), datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ")


def _who(name, proven=True):
    """{"pod": id} or {"preview": id} of a name the proxy or the relay logged; {"pod": None} when it is
    not a proven identity."""
    preview = _PREVIEW.fullmatch(name)
    if proven and preview:
        return {"preview": "pv" + preview[1]}
    return {"pod": name if proven and _POD_ID.fullmatch(name) else None}


def _connection(text):
    found = _CONNECTION.fullmatch(text)
    if not found:
        return None
    refused = found["result"].startswith("TCP_DENIED") or found["status"] in ("403", "407")
    return {"kind": "connection", **_who(found["pod"], proven=found["status"] != "407"),
            "method": found["method"], "host": found["host"].lower(),
            "port": None if found["port"] == "-" else int(found["port"]),
            "outcome": "refused" if refused else "allowed"}


def _git(text):
    found = _GIT.fullmatch(text)
    if not found:
        return None
    record = {"kind": "git", **_who(found["pod"], proven=found["reason"] != UNKNOWN_POD),
              "repo": found["repo"], "operation": _OPERATIONS[found["command"]],
              "outcome": "allowed" if found["allowed"] else "refused"}
    if found["reason"]:
        record["reason"] = found["reason"]
    return record


def _action(text):
    found = _ACTION.fullmatch(text)
    if not found or not _POD_ID.fullmatch(found["pod"]):
        return None
    try:
        fields = json.loads(found["record"])
    except ValueError:
        return None
    if not (isinstance(fields, dict) and set(fields) <= {*_ACTION_REQUIRED, *_ACTION_OPTIONAL}
            and all(name in fields and (fields[name] is None or isinstance(fields[name], str))
                    for name in _ACTION_REQUIRED)
            and all(isinstance(fields[name], str) for name in _ACTION_OPTIONAL if name in fields)):
        return None
    return {"kind": "action", "pod": found["pod"],
            **{name: fields[name] for name in (*_ACTION_REQUIRED, *_ACTION_OPTIONAL) if name in fields}}


def _mcp(text):
    found = _MCP.fullmatch(text)
    if not found or not _POD_ID.fullmatch(found["pod"]):
        return None
    return {"kind": "mcp", "pod": found["pod"], "server": found["server"],
            "tool": None if found["tool"] == "-" else found["tool"],  # the relay's word for what is not a name
            "outcome": found["outcome"], "status": None if found["status"] == "-" else int(found["status"])}


# What a pod's state, as the reconciler last said it, records when it becomes it.
_EVENTS = {"ready": "started", "stopped": "stopped", "failed": "failed"}

# The logs read: (source, namespace, container) and the parser of its lines.
SOURCES = (("egress-proxy", "private-ai-egress", "squid", _connection),
           ("git-relay", "private-ai-git", "relay", _git),
           ("agent-actions", "private-ai-actions", "collector", _action),
           ("mcp-relay", "private-ai-mcp", "relay", _mcp))


class AuditLog:
    def __init__(self, folder, state_path, pod_logs_root, clock, retention_days=DEFAULT_RETENTION_DAYS):
        self.folder = folder
        self.state_path = state_path
        self.pod_logs_root = pod_logs_root
        self.clock = clock
        self.retention_days = retention_days
        self.state = self._load()

    def _load(self):
        try:
            state = json.loads(self.state_path.read_text())
            if isinstance(state, dict):
                return state
        except FileNotFoundError:
            return {}
        except (OSError, ValueError):
            pass
        # Read from the start again: records may be written twice, none is lost.
        log.warning("could not read where the audit log was read up to (%s): reading again", self.state_path)
        return {}

    def _save(self):
        self.state_path.parent.mkdir(parents=True, exist_ok=True)
        temporary = self.state_path.with_name(self.state_path.name + ".tmp")
        fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w") as handle:
            json.dump(self.state, handle)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, self.state_path)

    def _write(self, records):
        """Append `records` to the files of their days, on disk before this returns. Raises OSError."""
        if not records:
            return
        self.folder.mkdir(mode=0o700, parents=True, exist_ok=True)
        os.chmod(self.folder, 0o700)
        days = collections.defaultdict(list)
        for record in records:
            days[record["time"][:10]].append(json.dumps(record) + "\n")
        for day, lines in days.items():
            fd = os.open(self.folder / f"{day}.jsonl", os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
            with os.fdopen(fd, "w") as handle:
                handle.write("".join(lines))
                handle.flush()
                os.fsync(handle.fileno())

    def _commit(self, records, key, value):
        """Write `records`, then keep `value` as the state's `key`; False (logged) when either failed."""
        try:
            self._write(records)
            self.state[key] = value
            self._save()
            return True
        except OSError as error:
            log.error("could not write the audit log in %s: %s", self.folder, error.__class__.__name__)
            return False

    def collect(self):
        """Record what the proxy, the git relay, the agent actions collector and the MCP relay logged since
        the last collect, and any gap. A log that cannot be written keeps the readers where they were: tried again on the next
        collect."""
        records, found = [], set()
        sources = dict(self.state.get("sources") or {})
        for name, namespace, container, parse in SOURCES:
            result = pod_logs.Reader(self.pod_logs_root, namespace, container).read(sources.get(name))
            if result.containers:
                found.add(name)
            for gap in result.gaps:
                records.append({"time": _now(self.clock), "kind": "gap", "source": name,
                                "since": _time(gap["since"]) if gap["since"] else None,
                                "until": _time(gap["until"]) if gap["until"] else None})
            for time, text in result.lines:
                record = parse(text)
                if record:
                    records.append({"time": _time(time), **record})
            sources[name] = result.state
        if not self._commit(records, "sources", sources):
            return Collected([], set())
        return Collected(records, found)

    def observe_pods(self, statuses, roles, version, existed, deleted):
        """Record what changed for the pods since the last call. `statuses` are the reconciler's (one per
        pod of the settings), `roles` each one's role, `version` the settings version applied, `existed`
        the pods that had their Deployment before this reconcile and `deleted` those it deleted. A pod that was
        there before the audit log knew of it is not recorded as created: when it was is not known."""
        known = dict(self.state.get("pods") or {})
        records = []

        def event(pod_id, name, role, reason=None):
            records.append({"time": _now(self.clock), "kind": "pod", "pod": pod_id, "event": name, "role": role,
                            "version": version, **({"reason": reason} if reason else {})})

        for status in statuses:
            pod_id, state, role = status["id"], status["state"], roles[status["id"]]
            before = known.get(pod_id)
            known[pod_id] = {"state": state, "role": role}
            if before is None:
                if pod_id in existed:
                    continue  # older than the audit log: its state now is where it starts
                event(pod_id, "created", role)
            if state in _EVENTS and (before or {}).get("state") != state:
                event(pod_id, _EVENTS[state], role, status["reason"] if state == "failed" else None)
        for pod_id in sorted(set(known) - {status["id"] for status in statuses}):
            if pod_id in deleted or pod_id not in existed:
                event(pod_id, "deleted", known.pop(pod_id)["role"])
        self._commit(records, "pods", known)

    def prune(self):
        """Delete the days past the retention limit: what is kept is today and the days before it, as
        many as the limit in all."""
        oldest = (datetime.datetime.fromtimestamp(self.clock(), datetime.timezone.utc).date()
                  - datetime.timedelta(days=self.retention_days - 1)).isoformat()
        try:
            paths = list(self.folder.iterdir())
        except FileNotFoundError:
            return
        except OSError as error:
            log.warning("could not list the audit log in %s: %s", self.folder, error.__class__.__name__)
            return
        for path in paths:
            day = _DAY_FILE.fullmatch(path.name)
            if day and _is_date(day[1]) and day[1] < oldest:
                try:
                    path.unlink()
                    log.info("audit log: deleted %s (older than %s days)", path.name, self.retention_days)
                except OSError as error:
                    log.warning("could not delete %s: %s", path, error.__class__.__name__)



def export(folder, since, until=None):
    """The records in `folder` of the days `since` to `until` (dates, both included; None: up to the
    last), as JSON lines, in time order. Raises OSError (FileNotFoundError: no audit log there)."""
    days = sorted(day[1] for day in map(_DAY_FILE.fullmatch, os.listdir(folder))
                  if day and since <= day[1] and (until is None or day[1] <= until))
    for day in days:
        lines = (folder / f"{day}.jsonl").read_text().splitlines()
        # A record read late (the agent was down) is in its own day's file, after later ones.
        yield from sorted((line for line in lines if line.strip()), key=_time_of)


def _time_of(line):
    try:
        return str(json.loads(line).get("time"))
    except (ValueError, AttributeError):
        return ""


def _is_date(text):
    try:
        datetime.date.fromisoformat(text)
        return True
    except ValueError:
        return False
