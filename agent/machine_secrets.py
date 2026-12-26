"""Secrets set on the machine (#289, ADR 16 §11): what an administrator gives the agent with
`secret set <kind> <name> --destination <host>`, read on stdin, instead of entering it in the dashboard.
An application secret (#299, ADR 17 §7) has one `--destination` per bound host.

It never passes through a browser or the dashboard, so neither can read it, and neither can replace
it: the machine key is public, so a compromised dashboard could seal a value of its own, and a secret
set here wins over one with the same kind and name from the dashboard (sealed_secrets.py decides).

Each is one file, /etc/private-ai/machine-secrets/<kind>/<name>.json, root only, holding its value and
its destination: like a sealed secret, its value goes only to that host, or for an application secret
to those hosts (a sorted list, as ADR 17 §7 seals it). Written whole or not at all, so the agent reading
it on every poll sees the old one or the new one.
"""
import json
import urllib.parse
from pathlib import Path

from sealed_secrets import (ANY_VALUE, APPLICATION_SECRET, APPLICATION_SECRET_NAME_PATTERN, DESTINATION_PATTERN,
                            HOSTNAME_PATTERN, KIND_PATTERN, MAX_BOUND_HOSTS, MCP_TOKEN, NAME_PATTERN,
                            VALUE_PATTERNS, SealedSecretsError, matches, write_atomic)

DIRECTORY = "machine-secrets"
FIELDS = {"destination", "value"}
# Each kind a secret set here may be: the ones the agent uses. The provider key has one name; an
# application secret is named as the settings name it (`applicationSecrets`); an MCP token is one
# developer's, for one pod, kept under its server's name in the tool catalog (`mcpServers`), "_" and the
# pod's id (mcp_relay.token_name), which `secret set mcp_token <server> --pod <pod id>` puts together.
KINDS = ("provider_key", APPLICATION_SECRET, MCP_TOKEN)
PROVIDER_KEY_NAMES = ("gateway",)


class MachineSecretsError(SealedSecretsError):
    """A secret set on the machine could not be read or kept. The message is ours, never a value."""


def naming_refusal(kind, name):
    """Why `kind` and `name` cannot name a secret, or None. Both are words, never a path: root runs
    the command, and a name such as ../../secret-versions would reach the agent's own files."""
    if not (matches(kind, KIND_PATTERN) and matches(name, NAME_PATTERN)):
        return "a kind and a name are words, such as provider_key gateway"
    return None


def _path(etc_dir, kind, name):
    why = naming_refusal(kind, name)
    if why is not None:
        raise MachineSecretsError(why)
    return Path(etc_dir) / DIRECTORY / kind / f"{name}.json"


def refusal(kind, name, destinations, mcp_servers=None):
    """Why a secret of `kind` and `name` cannot be set on the machine for `destinations` (the hosts given,
    lowercase), or None. `mcp_servers` is {name: host} of the tool catalog's MCP servers, for an MCP token,
    whose `name` here is its server's: the pod it is for is the command's to check."""
    if kind not in KINDS:
        return f"the kind is one of: {', '.join(KINDS)}"
    if kind == MCP_TOKEN:
        return _mcp_token_refusal(name, destinations, mcp_servers or {})
    if kind == APPLICATION_SECRET:
        if not matches(name, APPLICATION_SECRET_NAME_PATTERN):
            return ("an application_secret is named as the environment variable the pods get, as in the "
                    "settings: letters, digits and _, such as STRIPE_KEY")
        return _bound_hosts_refusal(destinations)
    if name not in PROVIDER_KEY_NAMES:
        return f"a {kind} is named {' or '.join(PROVIDER_KEY_NAMES)}"
    if len(destinations) != 1:
        return f"a {kind} has one destination: the host of the gateway's address"
    destination = destinations[0]
    if not matches(destination, DESTINATION_PATTERN):
        host = urllib.parse.urlsplit(destination if "//" in destination else f"//{destination}").hostname
        meant = f": {host}?" if host and matches(host, DESTINATION_PATTERN) else ""
        return f"the destination is a host, with no scheme, port or path, as in the gateway's address{meant}"
    return None


def _mcp_token_refusal(name, destinations, servers):
    if name not in servers:
        known = ", ".join(sorted(servers)) or "none in this release's catalog"
        return f"an {MCP_TOKEN} is named after an MCP server of the tool catalog: {known}"
    if destinations != [servers[name]]:
        return f"an {MCP_TOKEN} {name} has one destination, its server's host: --destination {servers[name]}"
    return None


def _bound_hosts_refusal(hosts):
    if not 1 <= len(hosts) <= MAX_BOUND_HOSTS:
        return f"an application_secret has 1 to {MAX_BOUND_HOSTS} bound hosts: give each with --destination"
    if len(set(hosts)) != len(hosts):
        return "a bound host is given twice"
    for host in hosts:
        if not matches(host, HOSTNAME_PATTERN):
            return (f"a bound host is an exact hostname, with no wildcard, scheme, port or path, and never an IP "
                    f"address, as in a role's allowed hosts: not {host}")
    return None


def destination(kind, hosts):
    """What is kept as the destination of a secret `refusal` accepted: the one host of a provider key, the
    sorted bound hosts of an application secret."""
    return sorted(hosts) if kind == APPLICATION_SECRET else hosts[0]


def _valid_destination(kind, kept):
    if kind == APPLICATION_SECRET:
        return (isinstance(kept, list) and kept == sorted(kept)
                and _bound_hosts_refusal(kept) is None)
    return matches(kept, DESTINATION_PATTERN)


def value_refusal(kind, value):
    """Why `value` cannot be a secret of `kind`, or None. Never the value itself."""
    if not matches(value, VALUE_PATTERNS.get(kind, ANY_VALUE)):
        return "give the value on stdin: 1 to 4096 printable characters, with no space"
    return None


def put(etc_dir, kind, name, destination, value):
    """Keep `value` for `kind` and `name`, to be sent only to `destination` (as `destination()` gives
    it), replacing the one kept before. Raises MachineSecretsError when it cannot be kept."""
    path = _path(etc_dir, kind, name)
    try:
        for directory in (path.parent.parent, path.parent):
            directory.mkdir(mode=0o700, exist_ok=True)
        write_atomic(path, json.dumps({"destination": destination, "value": value}))
    except OSError as error:
        raise MachineSecretsError(f"could not keep it: {error.__class__.__name__}") from None


def remove(etc_dir, kind, name):
    """Forget the secret set on the machine for `kind` and `name`. False when none was set."""
    try:
        _path(etc_dir, kind, name).unlink()
    except FileNotFoundError:
        return False
    except OSError as error:
        raise MachineSecretsError(f"could not remove it: {error.__class__.__name__}") from None
    return True


def kept(etc_dir):
    """(kind, name, destination) of each secret set on the machine, never its value. An application
    secret's destination is its list of bound hosts."""
    found = []
    for path in sorted((Path(etc_dir) / DIRECTORY).glob("*/*.json")):
        secret = get(etc_dir, path.parent.name, path.stem)
        if secret is not None:  # removed meanwhile
            found.append((path.parent.name, path.stem, secret["destination"]))
    return found


def get(etc_dir, kind, name):
    """The secret set on the machine for `kind` and `name`, as {"destination", "value"}, or None when
    none is. Raises MachineSecretsError when one is there but cannot be read or is not what `put`
    writes: whether it should win is then unknown."""
    try:
        text = _path(etc_dir, kind, name).read_text()
    except FileNotFoundError:
        return None
    except OSError as error:
        raise MachineSecretsError(
            f"cannot read the {kind} {name} set on the machine: {error.__class__.__name__}") from None
    try:
        secret = json.loads(text)
    except ValueError:
        secret = None
    if not (isinstance(secret, dict) and set(secret) == FIELDS
            and _valid_destination(kind, secret["destination"])
            and value_refusal(kind, secret["value"]) is None):
        raise MachineSecretsError(f"the {kind} {name} set on the machine is not what `secret set` writes")
    return secret
