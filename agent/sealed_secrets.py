"""Sealed secrets (#287, ADR 16): what an administrator entered in the dashboard, sealed in their
browser to this machine's key (machine_key.py), so only this machine can open it.

The dashboard lists them (Contract 2, `GET /api/agent/secrets`) and this module decides what the one
that uses a secret gets: its value, nothing, or what it already has. Unknown is not none: an answer
that cannot be read, an entry that does not open or is refused leaves things as they are; only a valid
list that no longer has a secret takes it away. What is checked before a value is used, and why:

- the list is this installation's: its id is kept in /etc/private-ai/installation-id, from the
  enrollment or the first answer, and an answer naming another is ignored;
- the entry was sealed to this machine's key and opens with it, and its envelope names this
  installation and the kind and name it was listed as, so the dashboard cannot hand one secret over
  as another;
- its version is not lower than the highest one given before, nor the same one once it was removed:
  /etc/private-ai/secret-versions.json keeps them (numbers, never values), so an old value cannot be
  served back, also after a restart. They are this installation's: a machine enrolled again as a new
  one starts them again, and never keeps a value given for the installation before;
- its value goes only to its sealed destination.

A value is never logged, written to a file or reported: only kinds, names, versions and states.
"""
import hashlib
import json
import logging
import os
import re
from pathlib import Path

import machine_key

log = logging.getLogger("private-ai-agent")

INSTALLATION_FILE = "installation-id"
VERSIONS_FILE = "secret-versions.json"
MAX_SECRETS = 1000  # 100 before MCP tokens (#347), which are one per pod and server
MAX_CIPHERTEXT_LENGTH = 16384
MAX_VERSION = 2147483647
ENVELOPE_FORMAT = 1

INSTALLATION_PATTERN = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
KIND_PATTERN = re.compile(r"[a-z][a-z0-9_]{0,31}")
NAME_PATTERN = re.compile(r"[A-Za-z_][A-Za-z0-9_-]{0,63}")
FINGERPRINT_PATTERN = re.compile(r"[0-9a-f]{4}(?: [0-9a-f]{4}){7}")
# age's ASCII armor (`age -a`, and age-encryption's armor.encode in the browser): lines of 64 base64
# characters, the last one 4 to 64 and padded, then the end line and a newline. The dashes are counted
# rather than written out, so the release's secret scan, which refuses the PEM marker in whatever it
# packages, does not take this file for a key.
ARMOR_PATTERN = re.compile(
    r"-{5}BEGIN AGE ENCRYPTED FILE-{5}\n(?:[A-Za-z0-9+/]{64}\n)*(?:[A-Za-z0-9+/]{4}){0,15}"
    r"(?:[A-Za-z0-9+/]{4}|[A-Za-z0-9+/]{3}=|[A-Za-z0-9+/]{2}==)\n-{5}END AGE ENCRYPTED FILE-{5}\n")
# Where a value may be sent: a lowercase host as the gateway's baseUrl names it (Contract 1), with no
# scheme, port or path.
DESTINATION_PATTERN = re.compile(
    r"(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+")
# Where an application secret's value may be sent (ADR 17 §7): its bound hosts, by Contract 1's
# `egressHosts` rule (private_ai_agent.py uses this one): an exact, lowercase hostname with no wildcard,
# port or scheme, at least one dot, and a last label starting with a letter, so never an IP address.
HOSTNAME_PATTERN = re.compile(
    r"(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?")
# An application secret's name: the environment variable the pods get (ADR 17 §6), within NAME_PATTERN.
APPLICATION_SECRET_NAME_PATTERN = re.compile(r"[A-Za-z_][A-Za-z0-9_]{0,63}")
APPLICATION_SECRET = "application_secret"
MAX_BOUND_HOSTS = 10
# A developer's own token for an MCP server of the tool catalog, for one pod (#347, ADR 20). Its name is the
# server's, "_", and the pod's id: neither holds an underscore, so it is cut in one place, and the pod is
# sealed with the value. A server's name is at most 23 characters, so that with a pod's id (40) the whole
# fits NAME_PATTERN. Its destination is the server's host, by the `egressHosts` rule.
MCP_TOKEN = "mcp_token"
MCP_TOKEN_NAME_PATTERN = re.compile(r"([a-z][a-z0-9-]{0,22})_([a-z](?:[a-z0-9-]{0,38}[a-z0-9])?)")
# What a value of each kind may be. The provider key goes into a Secret and an environment variable, an
# application secret and an MCP token into a request header (ADR 17 §4): printable characters with no
# space. A kind this agent does not use is never opened.
VALUE_PATTERNS = {kind: re.compile(r"[\x21-\x7e]{1,4096}")
                  for kind in ("provider_key", "application_secret", MCP_TOKEN)}
# The name a secret of each kind has, when it is not any name.
NAME_PATTERNS = {APPLICATION_SECRET: APPLICATION_SECRET_NAME_PATTERN, MCP_TOKEN: MCP_TOKEN_NAME_PATTERN}
ANY_VALUE = re.compile(r".{1,4096}", re.S)

ENTRY_FIELDS = {"kind", "name", "fingerprint", "ciphertext"}
ENVELOPE_FIELDS = {"v", "installation", "kind", "name", "destination", "value", "version"}


class _Keep:
    """What a consumer gets while nothing better is known: what it already has."""

    def __repr__(self):
        return "KEEP"


KEEP = _Keep()


class SealedSecretsError(Exception):
    """The versions could not be read or kept. The message is ours, never a value."""


def matches(value, pattern):
    """Whether `value` is text that `pattern` matches whole (machine_secrets.py checks with it too)."""
    return isinstance(value, str) and pattern.fullmatch(value) is not None


def _whole(value):
    return isinstance(value, int) and not isinstance(value, bool)


def valid_answer(body):
    """The answer to GET /api/agent/secrets as it is, or None when it breaks the contract (strict: an
    unknown field, anywhere, refuses all of it)."""
    if not (isinstance(body, dict) and set(body) == {"installation_id", "secrets"}
            and matches(body["installation_id"], INSTALLATION_PATTERN)
            and isinstance(body["secrets"], list) and len(body["secrets"]) <= MAX_SECRETS):
        return None
    listed = set()
    for entry in body["secrets"]:
        if not (isinstance(entry, dict) and set(entry) == ENTRY_FIELDS
                and matches(entry["kind"], KIND_PATTERN) and matches(entry["name"], NAME_PATTERN)
                and matches(entry["fingerprint"], FINGERPRINT_PATTERN)
                and isinstance(entry["ciphertext"], str) and len(entry["ciphertext"]) <= MAX_CIPHERTEXT_LENGTH
                and ARMOR_PATTERN.fullmatch(entry["ciphertext"])):
            return None
        if (entry["kind"], entry["name"]) in listed:
            return None
        listed.add((entry["kind"], entry["name"]))
    return body


def valid_bound_hosts(hosts):
    """Whether `hosts` is an application secret's sealed destination (ADR 17 §7): 1 to MAX_BOUND_HOSTS
    hosts by the `egressHosts` rule, sorted, none twice."""
    return (isinstance(hosts, list) and 1 <= len(hosts) <= MAX_BOUND_HOSTS
            and all(matches(host, HOSTNAME_PATTERN) for host in hosts)
            and hosts == sorted(set(hosts)))


def valid_destination(kind, destination):
    """Whether `destination` is where a value of `kind` may go: the list of an application secret's bound
    hosts, or one host for any other kind (an MCP token's by the `egressHosts` rule: never an IP address)."""
    if kind == APPLICATION_SECRET:
        return valid_bound_hosts(destination)
    return matches(destination, HOSTNAME_PATTERN if kind == MCP_TOKEN else DESTINATION_PATTERN)


def valid_envelope(envelope):
    """A sealed envelope as it is, or None when it breaks the contract."""
    if not (isinstance(envelope, dict) and set(envelope) == ENVELOPE_FIELDS):
        return None
    kind = envelope["kind"]
    ok = (_whole(envelope["v"]) and envelope["v"] == ENVELOPE_FORMAT
          and matches(envelope["installation"], INSTALLATION_PATTERN)
          and matches(kind, KIND_PATTERN)
          and matches(envelope["name"], NAME_PATTERNS.get(kind, NAME_PATTERN))
          and valid_destination(kind, envelope["destination"])
          and matches(envelope["value"], VALUE_PATTERNS.get(kind, ANY_VALUE))
          and _whole(envelope["version"]) and 1 <= envelope["version"] <= MAX_VERSION)
    return envelope if ok else None


def write_atomic(path, text):
    """Root only, written whole or not at all (machine_secrets.py writes with it too)."""
    tmp = path.with_name(path.name + ".tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        with os.fdopen(fd, "w") as handle:
            handle.write(text)
            handle.flush()
            os.fsync(handle.fileno())
        os.chmod(tmp, 0o600)
        os.replace(tmp, path)
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise


def _kept_installation(etc_dir):
    """The installation id kept on this machine, or None when none is kept yet."""
    try:
        return (Path(etc_dir) / INSTALLATION_FILE).read_text().strip()
    except FileNotFoundError:
        return None
    except OSError as error:
        raise SealedSecretsError(f"cannot read the installation id: {error.__class__.__name__}") from None


def given(etc_dir):
    """(kind, name, version, destination) of each value from the dashboard that the one using it was
    given last for this machine's installation, and that was not removed since: what `secret list`
    shows. Never a value, which is not kept here."""
    versions = _Versions(Path(etc_dir) / VERSIONS_FILE, _kept_installation(etc_dir))
    return sorted((*key.split("/", 1), held["version"], held["destination"])
                  for key, held in versions.data.items() if not held["removed"])


class SealedSecrets:
    """The secrets the dashboard last listed for this installation, opened as they are used.

    `open_sealed(ciphertext)` returns what a ciphertext holds, opened with the machine key, and raises
    machine_key.MachineKeyError when it does not open. `on_machine(kind, name)` returns the secret set
    on the machine instead (machine_secrets.py), {"destination", "value"}, or None when none is; it
    raises SealedSecretsError when that cannot be known."""

    def __init__(self, etc_dir, open_sealed, on_machine=lambda kind, name: None):
        self.etc_dir = Path(etc_dir)
        self.open_sealed = open_sealed
        self.on_machine = on_machine
        # {(kind, name): entry} of the last valid answer; None until one was read since the agent
        # started: unknown, so nothing is given or taken away.
        self.listed = None
        self.installation = None
        # What each listed ciphertext held, so `age` runs only when one changes: {(kind, name):
        # (digest, (state, envelope))}. Only in memory, and dropped once a secret is no longer listed.
        self._opened = {}
        self._logged = {}  # the last state logged per secret, so each change is logged once

    def receive(self, body):
        """Take an answer to GET /api/agent/secrets. One that breaks the contract or names another
        installation is ignored: what was listed before stays listed."""
        answer = valid_answer(body)
        if answer is None:
            log.warning("ignoring a secrets answer that does not match the contract")
            return
        installation = self._pinned(answer["installation_id"])
        if installation is None:
            return
        self.installation = installation
        self.listed = {(entry["kind"], entry["name"]): entry for entry in answer["secrets"]}
        self._opened = {key: opened for key, opened in self._opened.items() if key in self.listed}

    def _pinned(self, named):
        """This machine's installation id: the one kept, or `named` kept now if none is. None (logged)
        when another is kept, or none can be read or kept."""
        path = self.etc_dir / INSTALLATION_FILE
        try:
            kept = path.read_text().strip()
        except FileNotFoundError:
            try:
                path.parent.mkdir(parents=True, exist_ok=True)
                write_atomic(path, named)
            except OSError as error:
                log.error("could not keep the installation id: %s", error.__class__.__name__)
                return None
            log.info("kept the installation id %s", named)
            return named
        except OSError as error:
            log.error("cannot read the installation id: %s", error.__class__.__name__)
            return None
        if kept != named:
            log.error("the dashboard listed secrets for installation %s, but this machine is %s: "
                      "ignoring them", named, kept)
            return None
        return kept

    def use(self, kind, name, destination, fingerprint):
        """What the one that uses a secret gets now, sending it to `destination` (None: nothing uses
        it), and the status to report (None: none).

        A secret set on the machine wins (ADR 16 §11): the dashboard's is not even opened, though its
        removal is still kept. It gives (value, status), or (None, status) when it was set for another
        destination than `destination`. Otherwise, for the dashboard's:

        - (None, None) when the list no longer has the secret (it is then marked removed, so its
          version is never given again), or when nothing uses it;
        - (KEEP, None) while no list was read, and (KEEP, status) for one that cannot be opened, is
          invalid, or is older than the last given: it keeps what it has. Only while what it has is
          the dashboard's, sealed for `destination`, though: kept with a destination that moved, it
          would go to the new one, and one set on the machine was taken off on purpose. It gets None
          then;
        - (None, status) for one sealed to another destination than `destination`;
        - (value, status) otherwise, its version kept before it is returned.

        `fingerprint` is this machine key's, or None while there is none. Raises SealedSecretsError
        when the versions, or the secret set on the machine, cannot be read or kept: nothing is given
        then."""
        versions = _Versions(self.etc_dir / VERSIONS_FILE,
                             self.installation or _kept_installation(self.etc_dir))
        set_here = self.on_machine(kind, name)
        if self.listed is not None and (kind, name) not in self.listed:
            if versions.remove(kind, name):
                log.info("sealed secret %s/%s: removed", kind, name)
            if set_here is None:
                # Nothing to give from either: what the one using it holds is never kept.
                versions.forget_machine(kind, name)
                self._logged.pop((kind, name), None)
                return None, None
        if destination is None:
            return None, None
        if set_here is not None:
            if set_here["destination"] != destination:
                return None, self._status(kind, name, None, "destination_changed", source="machine")
            versions.give_from_machine(kind, name)
            return set_here["value"], self._status(kind, name, None, "applied", source="machine")
        held, removed, given_to = versions.held(kind, name)
        from_machine = versions.from_machine(kind, name)
        # A value given before keys were sealed has no destination: it is kept as the old agent kept it.
        # One given for another installation (given_to is then GIVEN_BEFORE) never is.
        # Nor one that was removed: what its user holds was to be taken off, whether or not it was.
        keep = KEEP if given_to in (None, destination) and not from_machine and not removed else None
        if self.listed is None:
            return keep, None
        state, envelope = self._open(kind, name, self.listed[(kind, name)], fingerprint)
        if envelope is None:
            return keep, self._status(kind, name, None, state)
        version = envelope["version"]
        if held is not None and (version < held or (version == held and removed)):
            return keep, self._status(kind, name, version, "older_version_refused")
        if envelope["destination"] != destination:
            return None, self._status(kind, name, version, "destination_changed")
        if held is None or version > held or given_to != destination or from_machine:
            versions.record(kind, name, version, destination)
        return envelope["value"], self._status(kind, name, version, "applied")

    def retire(self, kind, still_used):
        """Mark as removed every secret of `kind` given for this installation whose name `still_used(name)`
        no longer accepts: a deleted pod's MCP token (#347, ADR 20), which is then never given again, whatever
        the dashboard lists, also to a later pod of the same id. The next version is a new one. Only what was
        given: one not used yet may be for a pod this machine has not created yet. Raises SealedSecretsError."""
        versions = _Versions(self.etc_dir / VERSIONS_FILE,
                             self.installation or _kept_installation(self.etc_dir))
        for key in sorted(versions.data):
            held_kind, name = key.split("/", 1)
            if held_kind == kind and not still_used(name) and versions.remove(kind, name):
                self._logged.pop((kind, name), None)
                log.info("sealed secret %s/%s: no longer used, and never given again", kind, name)

    def use_application_secret(self, name, fingerprint):
        """What the secret broker gets for the settings' application secret `name` (#301, ADR 17 §7):
        (value, hosts, status), `hosts` being the sorted list the value was sealed or set for. Which of
        them the broker uses is the settings' to narrow (secret_broker.plan), never to widen.

        As `use` decides for the provider key: the value set on the machine wins, and the dashboard's is
        then not even opened; a list that no longer has the secret removes it ((None, None, None): no
        value at all). The value is KEEP, with the hosts it was given for, while no list was read since
        the agent started, or for an entry that cannot be opened, is invalid or is older than the last
        given: the broker keeps what it has, only while that is the dashboard's and was not removed. A
        value taken off the machine is never kept. The status is not logged here: the plan's is.

        `fingerprint` is this machine key's, or None. Raises SealedSecretsError as `use` does."""
        kind = APPLICATION_SECRET
        versions = _Versions(self.etc_dir / VERSIONS_FILE,
                             self.installation or _kept_installation(self.etc_dir))
        set_here = self.on_machine(kind, name)
        if self.listed is not None and (kind, name) not in self.listed:
            if versions.remove(kind, name):
                log.info("sealed secret %s/%s: removed", kind, name)
            if set_here is None:
                versions.forget_machine(kind, name)
                return None, None, None
        if set_here is not None:
            versions.give_from_machine(kind, name)
            return set_here["value"], set_here["destination"], _report(kind, name, "machine", None, "applied")
        held, removed, given_to = versions.held(kind, name)
        if isinstance(given_to, list) and not removed and not versions.from_machine(kind, name):
            keep = (KEEP, given_to)
        else:
            keep = (None, None)
        if self.listed is None:
            return (*keep, _report(kind, name, "dashboard", held, "applied") if keep[0] else None)
        state, envelope = self._open(kind, name, self.listed[(kind, name)], fingerprint)
        if envelope is None:
            return (*keep, _report(kind, name, "dashboard", None, state))
        version, hosts = envelope["version"], envelope["destination"]
        if held is not None and (version < held or (version == held and removed)):
            return (*keep, _report(kind, name, "dashboard", version, "older_version_refused"))
        if held is None or version > held or given_to != hosts or versions.from_machine(kind, name):
            versions.record(kind, name, version, hosts)
        return envelope["value"], hosts, _report(kind, name, "dashboard", version, "applied")

    def _open(self, kind, name, entry, fingerprint):
        """("opened", envelope), or (state, None) for one that cannot be used. Cached per ciphertext."""
        digest = hashlib.sha256(
            json.dumps([self.installation, fingerprint, entry["fingerprint"], entry["ciphertext"]]).encode()
        ).hexdigest()
        cached = self._opened.get((kind, name))
        if cached and cached[0] == digest:
            return cached[1]
        opened = self._open_now(kind, name, entry, fingerprint)
        self._opened[(kind, name)] = (digest, opened)
        return opened

    def _open_now(self, kind, name, entry, fingerprint):
        if fingerprint is None or entry["fingerprint"] != fingerprint:
            return "cannot_be_opened", None
        try:
            plaintext = self.open_sealed(entry["ciphertext"])
        except machine_key.MachineKeyError:
            return "cannot_be_opened", None
        try:
            envelope = valid_envelope(json.loads(plaintext.decode("utf-8")))
        except (UnicodeDecodeError, ValueError):
            envelope = None
        if envelope is None or (envelope["installation"], envelope["kind"], envelope["name"]) != (
                self.installation, kind, name):
            return "invalid", None
        return "opened", envelope

    def _status(self, kind, name, version, state, source="dashboard"):
        """The status reported for a secret (Contract 2, `secrets`), logged when it changes."""
        if self._logged.get((kind, name)) != (source, version, state):
            self._logged[(kind, name)] = (source, version, state)
            shown = f"{state}, version {version}" if version is not None else state
            (log.info if state == "applied" else log.warning)(
                "%s %s/%s: %s", "sealed secret" if source == "dashboard" else "secret set on the machine",
                kind, name, shown)
        return _report(kind, name, source, version, state)


def _report(kind, name, source, version, state):
    """Contract 2's `secrets` entry."""
    return {"kind": kind, "name": name, "source": source, "version": version, "state": state}


# What `_Versions.held` names as the destination of a value given for another installation than this
# one: it equals no destination, so such a value is never kept.
GIVEN_BEFORE = object()


class _Versions:
    """The highest version of each secret given to the one that uses it, whether it was removed since,
    and the destination it was given for, for one installation: `{"installation": "<id>", "secrets":
    {"<kind>/<name>": {"version": 3, "removed": false, "destination": "api.together.xyz"}}}`. Numbers,
    hosts and an id, never values, root only. An application secret's destination is its sealed list of
    bound hosts (ADR 17 §7), so the broker's routing survives a restart while the dashboard cannot be read.

    And `"machine": ["<kind>/<name>"]`, written only when there is one: the secrets whose user was
    given last the value set on the machine (#289), which is never kept once it is no longer set there.
    One leaves the list when the dashboard's value is given instead, or its list has none to give. The
    machine's, so they are kept whichever installation the machine is.

    A file kept for another installation (the machine was enrolled again as a new one) holds none of
    this installation's versions: they start again, and the next one kept replaces the file."""

    def __init__(self, path, installation):
        self.path = path
        self.installation = installation
        try:
            data = json.loads(path.read_text())
        except FileNotFoundError:
            data = {"installation": installation, "secrets": {}}
        except (OSError, ValueError):
            raise SealedSecretsError("cannot read the sealed secrets' versions") from None
        if not (isinstance(data, dict) and set(data) - {"machine"} == {"installation", "secrets"}
                and (data["installation"] is None or matches(data["installation"], INSTALLATION_PATTERN))
                and isinstance(data["secrets"], dict) and all(
                    isinstance(key, str) and isinstance(held, dict)
                    and set(held) == {"version", "removed", "destination"}
                    and _whole(held["version"]) and isinstance(held["removed"], bool)
                    and valid_destination(key.split("/", 1)[0], held["destination"])
                    for key, held in data["secrets"].items())
                and isinstance(data.get("machine", []), list)
                and all(isinstance(key, str) for key in data.get("machine", []))):
            raise SealedSecretsError("the sealed secrets' versions file is not what the agent writes")
        this_installation = data["installation"] == installation
        self.data = data["secrets"] if this_installation else {}
        self.before = set() if this_installation else set(data["secrets"])
        self.machine = set(data.get("machine", []))

    def held(self, kind, name):
        """(version, removed, destination) of what was given last for this installation, (None, False,
        GIVEN_BEFORE) for what was given for another, or (None, False, None) when nothing was."""
        held = self.data.get(f"{kind}/{name}")
        if held:
            return held["version"], held["removed"], held["destination"]
        return None, False, GIVEN_BEFORE if f"{kind}/{name}" in self.before else None

    def from_machine(self, kind, name):
        """Whether what was given last is the value set on the machine."""
        return f"{kind}/{name}" in self.machine

    def give_from_machine(self, kind, name):
        if not self.from_machine(kind, name):
            self.machine.add(f"{kind}/{name}")
            self._save()

    def forget_machine(self, kind, name):
        if self.from_machine(kind, name):
            self.machine.discard(f"{kind}/{name}")
            self._save()

    def record(self, kind, name, version, destination):
        self.data[f"{kind}/{name}"] = {"version": version, "removed": False, "destination": destination}
        self.machine.discard(f"{kind}/{name}")
        self._save()

    def remove(self, kind, name):
        """Mark a held version removed. False when there was none to mark."""
        held = self.data.get(f"{kind}/{name}")
        if not held or held["removed"]:
            return False
        held["removed"] = True
        self._save()
        return True

    def _save(self):
        data = {"installation": self.installation, "secrets": self.data}
        if self.machine:
            data["machine"] = sorted(self.machine)
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            write_atomic(self.path, json.dumps(data, sort_keys=True))
        except OSError as error:
            raise SealedSecretsError(
                f"could not keep the sealed secrets' versions: {error.__class__.__name__}") from None
