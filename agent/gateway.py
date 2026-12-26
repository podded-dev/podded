"""Workspace mode: the model gateway (#186, ADR 11).

Standard library only, used by private_ai_agent.py and pods.py. A client may point their pods at an
open model served by a provider of their own (Together, Fireworks, any OpenAI-compatible service).
The pods never reach that provider: they reach LiteLLM in its own namespace, which holds the
client's provider key and talks to the provider itself.

Who makes what, as for the egress proxy (ADR 6): the chart deploys LiteLLM and its database and
writes the lockdown; the agent writes what comes from the settings — the gateway's configuration,
the provider's key, and one virtual key per pod. The provider key only ever exists in the gateway's
namespace, never in a pod, a log or a status report.

A pod's virtual key is derived from the agent's pod key, as the proxy and relay tokens are, so it
is the same each time the settings are applied; the gateway is told to use that exact value
(`/key/generate` takes the key to use), so the agent never has to read one back.
"""

import base64
import binascii
import contextlib
import datetime
import hashlib
import hmac
import http.client
import json
import logging
import re
import socket
import subprocess
import time
import urllib.error
import urllib.parse
import urllib.request

log = logging.getLogger("private-ai-agent")

GATEWAY_NAMESPACE = "private-ai-gateway"  # workspaces.gateway.namespace in the chart
GATEWAY_SERVICE = "gateway"
GATEWAY_PORT = 4000
GATEWAY_LABELS = {"app": "gateway"}
GATEWAY_URL = f"http://{GATEWAY_SERVICE}.{GATEWAY_NAMESPACE}.svc.cluster.local:{GATEWAY_PORT}"
# What the chart's Deployment mounts and reads, and what the agent writes into it.
CONFIG_MAP = "gateway-config"
CONFIG_FILE = "config.yaml"
PROVIDER_SECRET = "gateway-provider"
PROVIDER_KEY_FIELD = "GATEWAY_PROVIDER_KEY"
# Made on the machine by installer/scripts/create-secrets.sh, never by the dashboard.
SECRETS_SECRET = "gateway-secrets"
MASTER_KEY_FIELD = "LITELLM_MASTER_KEY"
COMPONENT_LABELS = {"app.kubernetes.io/managed-by": "podded-agent", "podded/component": "gateway"}
SPEC_HASH_ANNOTATION = "podded/spec-hash"  # as in pods.py: equal hashes mean nothing to do
# LiteLLM reads its configuration when it starts, so a changed configuration means a new pod. The
# annotation on the pod template is what makes Kubernetes replace it (as for a pod's host key).
CONFIG_HASH_ANNOTATION = "podded/config-hash"
KUBECTL_TIMEOUT_SECONDS = 120

# Codex in the pod (the ticket's three constraints): `model_providers` only takes effect in the
# user-level configuration, so CODEX_HOME points at a folder the agent owns rather than the
# developer's home; that folder is writable, because Codex also writes auth.json and history.jsonl,
# and the pod's entrypoint seeds it from the mounted ConfigMap at every start.
CODEX_PROVIDER = "podded"  # openai, ollama and lmstudio are reserved
CODEX_HOME = "/var/lib/podded/codex"
CODEX_SEED_MOUNT = "/etc/pod-codex"  # read by pod/base/entrypoint.sh
CODEX_FILE = "config.toml"
POD_SECRET_FIELD = "PODDED_API_KEY"
# OpenCode in the pod (#258): unlike Codex it reads its configuration from wherever OPENCODE_CONFIG
# says and never writes there, so the ConfigMap is mounted read-only and read in place.
OPENCODE_TOOLS = {"opencode", "opencode-previous"}  # its aliases in the tool catalog (#357)
OPENCODE_PROVIDER = "podded"
OPENCODE_MOUNT = "/etc/pod-opencode"
OPENCODE_FILE = "opencode.json"
# How long the agent waits for its own tunnel to the gateway. Short: a poll must not hang on it.
TUNNEL_TIMEOUT_SECONDS = 25
HTTP_TIMEOUT_SECONDS = 15


# What the dashboard is told about spending (#187): counts per day, pod and model, for this many days
# back. LiteLLM's own spend log is the source; only numbers and model names leave this module.
USAGE_DAYS = 31
MAX_USAGE_ENTRIES = 5000  # Contract 2's limit on `usage`
_DAY = re.compile(r"\d{4}-\d{2}-\d{2}")
_MODEL_ALIAS = re.compile(r"[a-z0-9][a-z0-9.-]{0,39}")  # Contract 1's model alias


class _Keep:
    """What the provider key is until the dashboard has listed the secrets, or while what it listed
    cannot be used (#287): not "none". An agent that has just restarted while the dashboard is down
    must leave the key the machine already holds alone, rather than read its own ignorance as the
    client taking the key back."""

    def __repr__(self):
        return "KEEP"


KEEP = _Keep()


def pod_secret_name(pod_id):
    """The Secret holding a pod's virtual key."""
    return f"pod-{pod_id}-gateway"


def pod_codex_name(pod_id):
    """The ConfigMap holding a pod's Codex configuration."""
    return f"pod-{pod_id}-codex"


def pod_opencode_name(pod_id):
    """The ConfigMap holding a pod's OpenCode configuration."""
    return f"pod-{pod_id}-opencode"


def pod_id_of_secret(name):
    """The pod a Secret named by pod_secret_name belongs to, or None for any other Secret."""
    if name.startswith("pod-") and name.endswith("-gateway") and len(name) > len("pod--gateway"):
        return name[len("pod-"):-len("-gateway")]
    return None


BUDGET_PERIODS = {"day": "1d", "week": "7d", "month": "30d"}  # LiteLLM's budget_duration


def role_limits(gateway, role):
    """What a role limits its pods to (#189): {"models": [aliases], "budget": {...} or None}. A role
    with no `allowedModels` (or an empty list) may use every model the gateway offers; a role with no
    `budget` has no spend limit. Nothing set means exactly what it meant before this existed."""
    offered = [model["alias"] for model in gateway["models"]]
    allowed = role.get("allowedModels") or []
    return {"models": [alias for alias in offered if alias in allowed] if allowed else offered,
            "budget": role.get("budget")}


def pod_limits(settings):
    """{pod id: role_limits} for every pod of settings that configure a gateway."""
    gateway = settings.get("gateway")
    if not gateway:
        return {}
    roles = {role["alias"]: role for role in settings["roles"]}
    return {pod["id"]: role_limits(gateway, roles[pod["role"]]) for pod in settings["pods"]}


def pod_id_of_alias(alias):
    """The pod a key alias made by key_alias belongs to, or None for any other key."""
    if isinstance(alias, str) and alias.startswith("pod-") and len(alias) > len("pod-"):
        return alias[len("pod-"):]
    return None


def _count(value):
    """A token count from the spend log: a whole number of at least 0, else 0."""
    return value if isinstance(value, int) and not isinstance(value, bool) and value > 0 else 0


def rollup_usage(rows, roles):
    """What the model gateway's spend log says, as counts per day, pod and model (#187).

    `rows` is LiteLLM's answer, `roles` {pod id: role alias} from the settings. Only a request made
    with a pod's key counts, and only four things are read from it: its day, the pod (from the key's
    alias), the model's name in the settings and its two token counts. Everything else in a row, which
    may be a good deal, is never looked at, so there is nothing of a prompt or a completion to leak.
    A pod the settings no longer have keeps its spending with no role: the dashboard keeps the role
    it already knew. Newest days first when there are too many."""
    totals = {}
    for row in rows if isinstance(rows, list) else []:
        if not isinstance(row, dict):
            continue
        metadata = row.get("metadata")
        pod = pod_id_of_alias(metadata.get("user_api_key_alias") if isinstance(metadata, dict) else None)
        model = row.get("model_group")
        day = str(row.get("startTime") or "")[:10]
        if not (pod and isinstance(model, str) and _MODEL_ALIAS.fullmatch(model) and _DAY.fullmatch(day)):
            continue
        entry = totals.setdefault((day, pod, model), [0, 0, 0])
        entry[0] += 1
        entry[1] += _count(row.get("prompt_tokens"))
        entry[2] += _count(row.get("completion_tokens"))
    usage = [{"day": day, "pod": pod, "role": roles.get(pod), "model": model, "requests": n,
              "input_tokens": inp, "output_tokens": out}
             for (day, pod, model), (n, inp, out) in sorted(totals.items(), reverse=True)]
    return usage[:MAX_USAGE_ENTRIES]


class GatewayError(Exception):
    """The gateway could not be reached or did not do what it was asked. The message is ours and
    never carries a key."""


# ------------------------------------------------------------------ what the gateway runs on
# Anything written into the configuration is checked against what Contract 1 allows, then quoted,
# so a model name can never turn into another YAML field.
_SAFE_SCALAR = re.compile(r"[A-Za-z0-9][A-Za-z0-9._/:-]*")


def _quoted(value):
    """`value` as a quoted YAML scalar. Refuses anything Contract 1 would not have accepted."""
    if not isinstance(value, str) or not _SAFE_SCALAR.fullmatch(value):
        raise GatewayError("a gateway name is not one the settings allow")
    return f'"{value}"'


def render_config(gateway):
    """LiteLLM's config.yaml: one entry per model of the settings, all served by the client's
    provider. `gateway` is the settings' gateway, or None when the installation has none (the
    gateway then runs with nothing to offer). The provider's key is never written here: LiteLLM
    reads it from its environment, which comes from the Secret the agent writes."""
    lines = ["# The model gateway's models. Generated by the agent from the settings, do not edit."]
    models = (gateway or {}).get("models") or []
    lines.append("model_list:" if models else "model_list: []")
    for model in models:
        lines += [
            f"  - model_name: {_quoted(model['alias'])}",
            "    litellm_params:",
            # custom_openai/<name>: the provider speaks the OpenAI API, whoever it is. Not openai/,
            # which LiteLLM sends /v1/responses to as is: Together and most providers have no such
            # endpoint (404). custom_openai/ has none either, so LiteLLM turns Codex's Responses
            # calls into chat completions.
            f"      model: {_quoted('custom_openai/' + model['model'])}",
            f"      api_base: {_quoted(gateway['baseUrl'])}",
            f"      api_key: os.environ/{PROVIDER_KEY_FIELD}",
        ]
    lines += ["litellm_settings:",
              "  telemetry: False",
              "general_settings:",
              f"  master_key: os.environ/{MASTER_KEY_FIELD}",
              "  database_url: os.environ/DATABASE_URL"]
    return "\n".join(lines) + "\n"


def render_config_map(gateway):
    """The gateway's configuration as a ConfigMap of the gateway's namespace."""
    return {
        "apiVersion": "v1",
        "kind": "ConfigMap",
        "metadata": {"name": CONFIG_MAP, "namespace": GATEWAY_NAMESPACE, "labels": dict(COMPONENT_LABELS)},
        "data": {CONFIG_FILE: render_config(gateway)},
    }


def render_provider_secret(provider_key):
    """The client's provider key as a Secret of the gateway's namespace, and nowhere else."""
    return {
        "apiVersion": "v1",
        "kind": "Secret",
        "metadata": {"name": PROVIDER_SECRET, "namespace": GATEWAY_NAMESPACE,
                     "labels": dict(COMPONENT_LABELS)},
        "stringData": {PROVIDER_KEY_FIELD: provider_key},
    }


def render_objects(gateway, provider_key):
    """What the agent keeps in the gateway's namespace: its configuration, and the client's
    provider key when there is one."""
    objects = [render_config_map(gateway)]
    if provider_key is not None:
        objects.append(render_provider_secret(provider_key))
    return objects


# ------------------------------------------------------------------ what a pod gets
def virtual_key(key, pod_id):
    """The pod's key for the gateway. Derived from the agent's pod key, as the proxy and relay
    tokens are, so it stays the same each time the settings are applied (a running pod keeps the
    environment it started with). Its own label: a token for another use never opens the gateway."""
    return "sk-podded-" + hmac.new(key, f"gateway:{pod_id}".encode(), hashlib.sha256).hexdigest()


def key_alias(pod_id):
    """What the gateway knows a pod's key by, so its spending is attributable and it can be
    revoked with the pod."""
    return f"pod-{pod_id}"


def render_codex_config(gateway):
    """The user-level Codex configuration of a pod: the gateway as a provider of its own, and the
    first model it may use as the one Codex uses (`gateway` is already narrowed to the pod's role,
    see pod_gateway). `requires_openai_auth = false` means the
    only credential in the pod is the gateway's virtual key, so a developer needs no OpenAI account
    and never signs in."""
    model = gateway["models"][0]["alias"]
    return (
        "# Codex, pointed at the model gateway (ADR 11). Written by the agent, copied here at every\n"
        "# start: edits are lost when the pod restarts.\n"
        f'model = {_quoted(model)}\n'
        f'model_provider = "{CODEX_PROVIDER}"\n'
        "\n"
        f"[model_providers.{CODEX_PROVIDER}]\n"
        'name = "Podded gateway"\n'
        f'base_url = "{GATEWAY_URL}/v1"\n'
        f'env_key = "{POD_SECRET_FIELD}"\n'
        'wire_api = "responses"\n'
        "requires_openai_auth = false\n")


def render_opencode_config(gateway):
    """A pod's opencode.json (#258): the gateway as an OpenAI-compatible provider of its own. The
    key is named, `{env:...}`, never written: OpenCode reads it from the pod's environment. The
    models are the pod's (`gateway` is already narrowed to its role, see pod_gateway), by alias, and
    the first is the one OpenCode uses.

    What would reach outside is off. The pinned 2.5.1 no longer has session sharing, and it reads
    `autoupdate` from the developer's own configuration only, so the pod's environment is what
    actually turns these off (OPENCODE_DISABLE_AUTOUPDATE, OPENCODE_DISABLE_MODELS_FETCH): both are
    said here anyway, for a version that reads them. Each model says it calls tools; its context
    size is left to OpenCode's default (200k), since the settings do not know it."""
    aliases = [model["alias"] for model in gateway["models"]]
    return json.dumps({
        "model": f"{OPENCODE_PROVIDER}/{aliases[0]}",
        "enabled_providers": [OPENCODE_PROVIDER],
        "share": "disabled",
        "autoupdate": False,
        "websearch": False,
        "provider": {
            OPENCODE_PROVIDER: {
                "npm": "@ai-sdk/openai-compatible",
                "name": "Podded gateway",
                "options": {"baseURL": f"{GATEWAY_URL}/v1", "apiKey": f"{{env:{POD_SECRET_FIELD}}}"},
                "models": {alias: {"name": alias, "tool_call": True} for alias in aliases},
            },
        },
    }, indent=2) + "\n"


def pod_gateway(gateway, limits):
    """`gateway` with only the models a pod's role allows, so its Codex and OpenCode start on a model
    its key may ask for. None when the role allows none of them (a pod then has nothing to point
    them at)."""
    models = [m for m in gateway["models"] if m["alias"] in limits["models"]]
    return {**gateway, "models": models} if models else None


def render_pod_objects(pod_id, namespace, key, gateway, tools=()):
    """One pod's own gateway objects: its virtual key, the Codex configuration seeded into it, and
    OpenCode's when `tools` (the pod's) has it. All carry the pod's labels, so they are deleted with
    the rest of the pod."""
    def meta(name):
        return {"name": name, "namespace": namespace,
                "labels": {"app.kubernetes.io/managed-by": "podded-agent", "podded/pod-id": pod_id}}
    return [{
        "apiVersion": "v1",
        "kind": "Secret",
        "metadata": meta(pod_secret_name(pod_id)),
        "stringData": {POD_SECRET_FIELD: key},
    }, {
        "apiVersion": "v1",
        "kind": "ConfigMap",
        "metadata": meta(pod_codex_name(pod_id)),
        "data": {CODEX_FILE: render_codex_config(gateway)},
    }, *([{
        "apiVersion": "v1",
        "kind": "ConfigMap",
        "metadata": meta(pod_opencode_name(pod_id)),
        "data": {OPENCODE_FILE: render_opencode_config(gateway)},
    }] if OPENCODE_TOOLS.intersection(tools) else [])]


GATEWAY_HOST = f"{GATEWAY_SERVICE}.{GATEWAY_NAMESPACE}.svc.cluster.local"


def bypass_proxy(proxy_env):
    """`proxy_env` (the egress proxy's variables, ADR 6) with the gateway added to NO_PROXY. The
    proxy variables send everything to Squid, which only opens HTTPS to the role's hosts; the
    gateway is inside the cluster and plain HTTP, so without this Codex's requests would go to Squid
    and be refused, and the pod's own policy to the gateway would never be used."""
    return [{**entry, "value": f"{entry['value']},{GATEWAY_HOST}"}
            if entry["name"] in ("NO_PROXY", "no_proxy") and "value" in entry else entry
            for entry in proxy_env]


def pod_env(pod_id):
    """The gateway part of a pod container's environment. The key is `optional`: a pod whose key has
    not been written yet starts anyway, and Codex says it has no credential rather than the pod
    never running at all."""
    return [
        {"name": POD_SECRET_FIELD,
         "valueFrom": {"secretKeyRef": {"name": pod_secret_name(pod_id), "key": POD_SECRET_FIELD,
                                        "optional": True}}},
        {"name": "CODEX_HOME", "value": CODEX_HOME},
    ]


# ------------------------------------------------------------------ the provider key's test (#288)
class _NoRedirects(urllib.request.HTTPRedirectHandler):
    """A redirect would carry the key to whatever host it names: it comes back as its own status."""

    def redirect_request(self, *args, **kwargs):
        return None


# How the machine reaches a provider to test its key (ADR 16 §10 and §15): from the machine, never from
# a pod, and never following a redirect.
PROVIDER_OPENER = urllib.request.build_opener(_NoRedirects)
# How much of a refusal is read, only to find the provider's error code in it.
MAX_REFUSAL_BYTES = 65536
# A provider's error code (`invalid_api_key`): an identifier, never text (Contract 2, `test`).
_KEY_TEST_CODE = re.compile(r"[A-Za-z][A-Za-z0-9_.-]{0,63}")


def try_provider_key(base_url, provider_key):
    """What the provider at `base_url` (the settings' validated gateway address) answers its key, as
    Contract 2's `test`: the provider's model list, `GET {base_url}/models`, asked with the key.

    `valid` for a 2xx; `refused` for any other answer, with its HTTP status and the provider's error
    code; `unreachable` when no answer came (no such host, no connection, a certificate that does not
    verify, a timeout). Nothing else of an answer is kept: it is the provider's text, and may quote
    what was sent."""
    # Named, as podded-check is: Cloudflare in front of a provider (Together) answers urllib's own
    # User-Agent HTTP 403 whatever the key (error 1010, a banned browser signature), which would be
    # read as the provider's verdict on a key it accepts.
    request = urllib.request.Request(base_url + "/models",
                                     headers={"Authorization": f"Bearer {provider_key}",
                                              "User-Agent": "podded-agent"})
    try:
        with PROVIDER_OPENER.open(request, timeout=HTTP_TIMEOUT_SECONDS):
            return {"result": "valid"}
    except urllib.error.HTTPError as error:  # 3xx, 4xx and 5xx arrive here
        try:
            with error:
                answer = error.read(MAX_REFUSAL_BYTES)
        except (OSError, http.client.HTTPException):
            answer = b""  # a refusal all the same, with no code to read
        code = _error_code(answer, provider_key)
        if 300 <= error.code <= 599:
            return {"result": "refused", "http_status": error.code, "code": code}
        return {"result": "unreachable"}  # not an HTTP status: not an answer
    except (OSError, http.client.HTTPException):
        return {"result": "unreachable"}


def conclusive(test):
    """Whether what try_provider_key said is the provider's verdict on the key: it accepts it, or
    refuses it for itself. Not when no answer came, or the provider was limiting requests (429) or
    failing (5xx): that says nothing of the key."""
    return test["result"] == "valid" or (
        test["result"] == "refused" and test["http_status"] != 429 and test["http_status"] < 500)


def _error_code(answer, provider_key):
    """The error code of an OpenAI-style refusal (`{"error": {"code": "invalid_api_key"}}`), or None.
    Only an identifier, and never one that holds the key."""
    try:
        code = json.loads(answer)["error"]["code"]
    except (ValueError, TypeError, KeyError, RecursionError):  # RecursionError: nested too deep
        return None
    if isinstance(code, str) and _KEY_TEST_CODE.fullmatch(code) and provider_key not in code:
        return code
    return None


# ------------------------------------------------------------------ the pods' virtual keys
class KeyClient:
    """The gateway's key endpoints, over a connection the caller opened (a tunnel from the machine:
    the gateway is never on the network). The master key is only ever a header, never in an address
    that could end up in a log.

    Trust rule: every value sent is one the agent derived or read from validated settings, and
    nothing of an answer is logged or reported."""

    def __init__(self, base_url, master_key, opener=urllib.request.urlopen):
        self.base_url = base_url.rstrip("/")
        self.master_key = master_key
        self.opener = opener

    def _call(self, method, path, body=None, query=None):
        """(status, answer). Raises GatewayError when the gateway cannot be reached or answers
        with something that is not JSON."""
        url = self.base_url + path
        if query:
            url += "?" + urllib.parse.urlencode(query)
        data = json.dumps(body).encode() if body is not None else None
        request = urllib.request.Request(url, data=data, method=method, headers={
            "Authorization": f"Bearer {self.master_key}",
            "Content-Type": "application/json",
        })
        try:
            with self.opener(request, timeout=HTTP_TIMEOUT_SECONDS) as response:
                return response.status, json.loads(response.read() or b"null")
        except urllib.error.HTTPError as error:
            # Close it without keeping anything: an error body can quote what was sent.
            with error:
                error.read()
            return error.code, None
        except (OSError, ValueError) as error:
            raise GatewayError(f"the gateway could not be reached ({error.__class__.__name__})") from None

    def _must(self, method, path, body=None, what=""):
        status, answer = self._call(method, path, body)
        if status != 200:
            raise GatewayError(f"the gateway answered {status} while {what}")
        return answer

    def _delete(self, aliases, what):
        """Delete the keys named `aliases`, one at a time. A 404 is LiteLLM saying it had no such
        key, which is what deleting wants: only another status is an error."""
        for alias in aliases:
            status, _ = self._call("POST", "/key/delete", {"key_aliases": [alias]})
            if status not in (200, 404):
                raise GatewayError(f"the gateway answered {status} while {what}")

    def info(self, key):
        """What the gateway knows about a key, or None when it knows nothing. A deleted key is
        nothing: LiteLLM keeps deleted keys apart and still answers 200 for one, with `deleted_at`
        set, while refusing every request made with it. Taken for a live key, a pod's key revoked
        once would never be made again, and the pod would lose the gateway for good."""
        status, answer = self._call("GET", "/key/info", query={"key": key})
        if status == 404:
            return None
        if status != 200:
            raise GatewayError(f"the gateway answered {status} while checking a key")
        info = (answer or {}).get("info") or {}
        if isinstance(info, dict) and info.get("deleted_at"):
            return None
        return info

    def spend_logs(self, start_day, end_day):
        """LiteLLM's per-request spend rows from `start_day` to `end_day` (YYYY-MM-DD, inclusive)."""
        status, answer = self._call("GET", "/spend/logs", query={
            "start_date": start_day, "end_date": end_day, "summarize": "false"})
        if status != 200 or not isinstance(answer, list):
            raise GatewayError(f"the gateway answered {status} while reading its spending")
        return answer

    def reconcile(self, keys, models, gone, limits=None):
        """Make the gateway's keys what the settings say: `keys` is {pod id: its derived key},
        `models` the model names a key may ask for, `gone` the pods that no longer exist. `limits`
        ({pod id: role_limits}) narrows a pod's models and gives it a spend limit (#189); a pod
        without an entry gets `models` and no limit.

        A pod that is gone loses its key first, so a deleted pod stops spending before anything
        else happens. A key the gateway does not know is made with the value the agent derived; one
        it knows is left alone unless its models or budget changed. Running it twice changes nothing."""
        if gone:
            self._delete([key_alias(p) for p in sorted(gone)], "revoking the keys of deleted pods")
            log.info("gateway: revoked the key of %s pod(s)", len(gone))
        limits = limits or {}
        for pod_id, key in sorted(keys.items()):
            pod_models = list((limits.get(pod_id) or {}).get("models", models))
            budget = (limits.get(pod_id) or {}).get("budget")
            known = self.info(key)
            if known is not None and not budget and known.get("max_budget") is not None:
                # A limit taken away: update cannot be trusted to clear one, and a key made again has
                # the same value, so the pod notices nothing.
                self._delete([key_alias(pod_id)], "removing a key whose limit was lifted")
                known = None
            if known is None:
                # A key with this alias but another value (the pod key changed, or an older agent
                # let the gateway choose): it is replaced, never left spending.
                self._delete([key_alias(pod_id)], "removing a key that is being replaced")
                created = self._must("POST", "/key/generate", {
                    "key": key,
                    "key_alias": key_alias(pod_id),
                    "models": pod_models,
                    **_budget_fields(budget),
                }, "creating a key")
                if (created or {}).get("key") != key:
                    raise GatewayError("the gateway did not keep the key it was given")
                log.info("gateway: made the key of pod %s", pod_id)
            elif (sorted(known.get("models") or []) != sorted(pod_models)
                  or _budget_fields(budget) != {k: known.get(k) for k in _budget_fields(budget)}):
                self._must("POST", "/key/update", {"key": key, "models": pod_models,
                                                   **_budget_fields(budget)},
                           "updating a key's limits")
                log.info("gateway: updated the limits of pod %s", pod_id)

    def budgets_reached(self, keys, limits):
        """The pods whose key has spent its budget: {pod id}. Only pods with a budget are asked.
        Counts a pod as stopped when what its key spent is at least what it may (LiteLLM refuses
        its requests from then until the period renews)."""
        reached = set()
        for pod_id, key in sorted(keys.items()):
            if not (limits.get(pod_id) or {}).get("budget"):
                continue
            known = self.info(key) or {}
            spend, cap = known.get("spend"), known.get("max_budget")
            if isinstance(spend, (int, float)) and isinstance(cap, (int, float)) and spend >= cap:
                reached.add(pod_id)
        return reached


def _budget_fields(budget):
    """The key fields LiteLLM keeps a spend limit in; none for a role with no budget."""
    if not budget:
        return {}
    return {"max_budget": budget["usd"], "budget_duration": BUDGET_PERIODS[budget["period"]]}


# ------------------------------------------------------------------ the agent's half
def _hashed(obj):
    digest = hashlib.sha256(json.dumps(obj, sort_keys=True).encode()).hexdigest()[:16]
    obj["metadata"]["annotations"] = {SPEC_HASH_ANNOTATION: digest}
    return obj


def _free_port():
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


class Gateway:
    """What the agent keeps up to date for the model gateway: its configuration, the client's
    provider key, and one virtual key per pod.

    The chart deploys LiteLLM and its database (installer/chart/templates/gateway.yaml) and writes
    the lockdown; nothing here creates them, so a helm upgrade never resets what the settings say.
    Trust rule: the only command run is kubectl, with fixed arguments and objects generated from
    validated settings, and the only thing talked to is the gateway, through a tunnel of our own.
    """

    def __init__(self, kubectl, pods_namespace, namespace=GATEWAY_NAMESPACE, run=subprocess.run,
                 popen=subprocess.Popen, tunnel=None):
        self.kubectl = kubectl
        self.namespace = namespace
        self.pods_namespace = pods_namespace
        self.run = run
        self.popen = popen
        self._tunnel = tunnel or self._port_forward
        self._warned_no_deployment = False

    def _kubectl(self, *args, namespace=None, stdin=None):
        try:
            return self.run([self.kubectl, "-n", namespace or self.namespace, *args], input=stdin,
                            capture_output=True, timeout=KUBECTL_TIMEOUT_SECONDS)
        except (OSError, subprocess.TimeoutExpired) as error:
            raise GatewayError(f"could not run kubectl: {error.__class__.__name__}") from None

    def deployed(self):
        """Whether the chart made the gateway's namespace: false on a machine installed with
        workspaces.gateway.enabled=false, where there is nothing to configure and nothing to say."""
        result = self._kubectl("get", "namespace", self.namespace)
        if result.returncode == 0:
            return True
        if b"NotFound" in result.stderr:
            return False
        raise GatewayError("could not read the gateway's namespace")

    # ------------------------------------------------------------- configuration and provider key
    def _get_json(self, *args, what):
        result = self._kubectl("get", *args, "-o", "json")
        if result.returncode != 0:
            if b"NotFound" in result.stderr:
                return None
            raise GatewayError(f"could not read {what}")
        try:
            return json.loads(result.stdout)
        except ValueError:
            raise GatewayError(f"could not read {what}") from None

    def apply(self, gateway, provider_key):
        """Keep the gateway's namespace as the settings say. `gateway` is the settings' gateway or
        None. `provider_key` is the client's key, None when there is none, or KEEP while the agent
        has not heard from the dashboard (the key the machine has is then left exactly as it is).

        A gateway with no key to authenticate with offers no model: the configuration would name a
        key that does not resolve, and every request would fail in a way nobody can read.

        The key goes in with `create` or `replace`, never `apply`, which would copy it into the
        object's last-applied-configuration annotation (ADR 8). LiteLLM reads its configuration and
        its environment when it starts, so what the Deployment runs is checked on every call, not
        only when something changed: a restart that failed once is tried again."""
        keep = provider_key is KEEP
        key = None if keep else provider_key
        usable = gateway if (keep or key) else None
        config = _hashed(render_config_map(usable))
        secret = _hashed(render_provider_secret(key)) if key else None

        selector = ",".join(f"{k}={v}" for k, v in COMPONENT_LABELS.items())
        listed = self._get_json("configmap,secret", "-l", selector, what="the gateway's namespace")
        items = (listed or {}).get("items")
        if not isinstance(items, list):
            raise GatewayError("could not read the gateway's namespace")
        applied = {(o.get("kind"), o.get("metadata", {}).get("name")):
                   (o.get("metadata", {}).get("annotations") or {}).get(SPEC_HASH_ANNOTATION)
                   for o in items}

        if applied.get(("ConfigMap", CONFIG_MAP)) != config["metadata"]["annotations"][SPEC_HASH_ANNOTATION]:
            document = json.dumps({"apiVersion": "v1", "kind": "List", "items": [config]}).encode()
            result = self._kubectl("apply", "-f", "-", stdin=document)
            if result.returncode != 0:
                raise GatewayError("kubectl apply failed: "
                                   + result.stderr.decode("utf-8", "replace").strip()[-400:])
            log.info("gateway: applied the configuration")
        exists = ("Secret", PROVIDER_SECRET) in applied
        if secret is not None:
            if applied.get(("Secret", PROVIDER_SECRET)) != secret["metadata"]["annotations"][SPEC_HASH_ANNOTATION]:
                result = self._kubectl("replace" if exists else "create", "-f", "-",
                                       stdin=json.dumps(secret).encode())
                if result.returncode != 0:
                    raise GatewayError("could not save the provider key in the gateway's namespace")
                log.info("gateway: saved the provider key")
        elif not keep and exists:
            result = self._kubectl("delete", "secret", PROVIDER_SECRET, "--ignore-not-found")
            if result.returncode != 0:
                raise GatewayError("could not remove the provider key from the gateway")
            log.info("gateway: removed the provider key")
        if not keep:
            self._ensure_rolled(usable, key)

    def _ensure_rolled(self, gateway, provider_key):
        """Make the Deployment run the configuration and key just written, by putting a hash of
        them on its pod template, which is what makes Kubernetes replace the pod. The hash covers
        the key through a digest of it, never the key. Compared with what the Deployment carries now,
        so a patch that failed is made again, and one already made is not."""
        digest = hashlib.sha256(render_config(gateway).encode())
        digest.update(hashlib.sha256((provider_key or "").encode()).digest())
        wanted = digest.hexdigest()[:16]
        deployment = self._get_json("deployment", GATEWAY_SERVICE, what="the gateway")
        if deployment is None:
            # The chart did not deploy it (switched off at install): nothing to restart.
            if not self._warned_no_deployment:
                log.warning("gateway: no deployment to restart (is it switched off in the chart?)")
                self._warned_no_deployment = True
            return
        annotations = ((deployment.get("spec") or {}).get("template") or {}).get("metadata", {}).get("annotations") or {}
        if annotations.get(CONFIG_HASH_ANNOTATION) == wanted:
            return
        patch = {"spec": {"template": {"metadata": {"annotations": {CONFIG_HASH_ANNOTATION: wanted}}}}}
        result = self._kubectl("patch", "deployment", GATEWAY_SERVICE, "--type=merge", "-p",
                               json.dumps(patch))
        if result.returncode != 0:
            raise GatewayError("could not restart the gateway")
        log.info("gateway: restarting to read its new configuration")

    # ------------------------------------------------------------- the pods' keys
    def reconcile_keys(self, settings, pod_key):
        """Make the gateway's virtual keys what the settings say: one per pod, revoked for the pods
        that are gone. With no gateway in the settings, every key it ever gave a pod is revoked and
        what it gave them removed, once: after that there is nothing left to find, so a machine
        that never had a gateway never opens a connection to it."""
        gateway = settings.get("gateway")
        keys = {pod["id"]: virtual_key(pod_key, pod["id"]) for pod in settings["pods"]} if gateway else {}
        have = self._pods_with_keys()
        gone = sorted(set(have) - set(keys))
        if not keys and not gone:
            return
        models = [model["alias"] for model in gateway["models"]] if gateway else []
        master_key = self._master_key()
        with self._tunnel() as base_url:
            KeyClient(base_url, master_key).reconcile(keys, models, gone, limits=pod_limits(settings))
        if not gateway:
            # Revoked, so what carried the key can go. Left until now, a failed revocation would
            # have lost the only trace of which keys there are to revoke.
            for pod_id in gone:
                self._kubectl("delete", "secret", pod_secret_name(pod_id), "--ignore-not-found",
                              namespace=self.pods_namespace)
                for config_map in (pod_codex_name(pod_id), pod_opencode_name(pod_id)):
                    self._kubectl("delete", "configmap", config_map, "--ignore-not-found",
                                  namespace=self.pods_namespace)

    def usage(self, settings, today=None):
        """Tokens per day, pod and model over the last USAGE_DAYS days, as rollup_usage makes them.
        Opens a tunnel like reconcile_keys does. Raises GatewayError when it cannot."""
        today = today or datetime.datetime.now(datetime.timezone.utc).date()
        first = today - datetime.timedelta(days=USAGE_DAYS - 1)
        # One day past today, so a request made just now is inside the window whichever way LiteLLM
        # treats the end date.
        last = today + datetime.timedelta(days=1)
        roles = {pod["id"]: pod["role"] for pod in settings["pods"]}
        master_key = self._master_key()
        with self._tunnel() as base_url:
            rows = KeyClient(base_url, master_key).spend_logs(first.isoformat(), last.isoformat())
        return rollup_usage(rows, roles)

    def pods_over_budget(self, settings, pod_key):
        """The pods whose role's spend limit has been reached (#189), for the dashboard to say so.
        Opens a tunnel; asks nothing when no role has a budget. Raises GatewayError when it cannot."""
        limits = pod_limits(settings)
        if not any(entry["budget"] for entry in limits.values()):
            return set()
        keys = {pod_id: virtual_key(pod_key, pod_id) for pod_id in limits}
        master_key = self._master_key()
        with self._tunnel() as base_url:
            return KeyClient(base_url, master_key).budgets_reached(keys, limits)

    def _pods_with_keys(self):
        """The pods that have a key Secret in the pods namespace. A pod the settings no longer have
        still has one at this point: the reconciler deletes a pod's objects after this runs, so its
        key is revoked before its Secret goes."""
        result = self._kubectl("get", "secret", "-l", "app.kubernetes.io/managed-by=podded-agent",
                               "-o", "json", namespace=self.pods_namespace)
        try:
            items = json.loads(result.stdout)["items"] if result.returncode == 0 else None
        except (ValueError, KeyError, TypeError):
            items = None
        if not isinstance(items, list):
            raise GatewayError("could not read the pods' keys")
        names = ((item.get("metadata") or {}).get("name") or "" for item in items)
        return [pod_id for pod_id in map(pod_id_of_secret, names) if pod_id]

    def _master_key(self):
        """The gateway's admin key, made on the machine by create-secrets.sh. Read, never logged,
        and only ever sent to the gateway as a header."""
        result = self._kubectl("get", "secret", SECRETS_SECRET, "-o",
                               "go-template={{index .data \"%s\"}}" % MASTER_KEY_FIELD)
        if result.returncode != 0:
            raise GatewayError("the gateway's own secrets are missing (run install.sh again)")
        try:
            key = base64.b64decode(result.stdout.strip(), validate=True).decode()
        except (ValueError, UnicodeDecodeError, binascii.Error):
            raise GatewayError("the gateway's admin key could not be read") from None
        if not key:
            raise GatewayError("the gateway's admin key is empty")
        return key

    @contextlib.contextmanager
    def _port_forward(self):
        """A tunnel to the gateway, on 127.0.0.1 only. The gateway is not on the machine's network
        and the agent is not in the cluster, so this is how the two meet (as the installer's
        scripts do it, installer/scripts/lib.sh)."""
        port = _free_port()
        base_url = f"http://127.0.0.1:{port}"
        try:
            process = self.popen([self.kubectl, "-n", self.namespace, "port-forward",
                                  f"svc/{GATEWAY_SERVICE}", f"{port}:{GATEWAY_PORT}"],
                                 stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                 stderr=subprocess.DEVNULL)
        except OSError as error:
            raise GatewayError(f"could not open a tunnel to the gateway ({error.__class__.__name__})") from None
        try:
            if not _wait_for(base_url, process):
                raise GatewayError("the gateway did not answer")
            yield base_url
        finally:
            process.terminate()
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()


def _wait_for(base_url, process, timeout=TUNNEL_TIMEOUT_SECONDS):
    """True once the gateway answers through the tunnel."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if process.poll() is not None:
            return False
        try:
            with urllib.request.urlopen(f"{base_url}/health/liveliness", timeout=3) as answer:
                if answer.status == 200:
                    return True
        except (OSError, urllib.error.HTTPError):
            pass
        time.sleep(0.5)
    return False
