"""Workspace mode: the Kubernetes objects of each preview, and the loop that keeps them as the wanted list
says (docs/specs/previews.md §6.2 to §6.5, §6.10).

Standard library only, used by private_ai_agent.py, beside pods.py and following it: the agent applies
generated objects with `kubectl apply`, each annotated with the hash of its content, finds them again by
label, and deletes by label what is no longer wanted. A preview is a pod without SSH that runs a pull
request (pod/README.md, "Previews"): the role's tools as init containers, then `checkout` (the pull
request through the git relay, and podded.yaml), then `app` (preview-run) and `logs`.

Two phases: everything but the Service first; the Service, and the preview's route in the router, once
`checkout` has said which port the application listens on. Nothing a preview's pod prints is ever
reported: its termination messages are read as a few fixed words and numbers, anything else is `unknown`.
"""

import hashlib
import json
import logging
import subprocess

import git_access
import pods

log = logging.getLogger("private-ai-agent")

NAMESPACE = "private-ai-previews"  # workspaces.previews.namespace in the chart
TUNNEL_NAMESPACE = "private-ai-tunnel"  # workspaces.previews.tunnelNamespace in the chart
TUNNEL_SECRET = "cloudflare-tunnel"  # written by `private_ai_agent.py tunnel set-token`
PREVIEW_ID_LABEL = "podded/preview-id"
MANAGED = {pods.MANAGED_BY_LABEL: pods.MANAGED_BY}
# Every kind the agent makes for a preview: `get` lists them (and the preview's Kubernetes Pods),
# `delete` removes them.
KINDS = "deployment,service,networkpolicy,configmap,secret"
# On the pod template: a new generation or commit changes the template, so Kubernetes replaces the pod.
GENERATION_ANNOTATION = "podded/generation"
SHA_ANNOTATION = "podded/sha"
# On the Service: what checkout read from podded.yaml for that generation, so it outlives the pod.
CONFIG_ANNOTATION = "podded/config"
# The routes the router reads (chart templates/previews.yaml): hostname -> preview Service. One file for
# every preview, in the tunnel's namespace.
ROUTES = "preview-routes"
ROUTES_FILE = "routes.yaml"
ROUTES_LABELS = {**MANAGED, "podded/component": "preview-routes"}
PRIORITY_CLASS = "podded-preview"  # chart templates/previews.yaml
LOGS_PORT = 8081  # pod-preview-logs
EGRESS_NAMESPACE, EGRESS_PROXY_PORT = "private-ai-egress", 3128  # as private_ai_agent.py
# CPU as a pod's (pods.RESOURCES) but a lower limit; memory is the role's, as request and limit.
CPU = {"requests": "250m", "limits": "2"}
# The logs server is a small Python process. Its memory is counted against the previews' quota too.
LOGS_RESOURCES = {"requests": {"cpu": "10m", "memory": "64Mi"}, "limits": {"cpu": "200m", "memory": "64Mi"}}

# Every container: no way to gain privileges, no capability (as pods.py). Pod Security `restricted`.
_RESTRICTED = {"allowPrivilegeEscalation": False, "capabilities": {"drop": ["ALL"]}}
# What a preview's runner may write (pod/README.md, "Previews"), and what the agent reports.
REASONS = ("no_config", "invalid_config", "clone_failed", "not_in_role", "tool_missing", "setup_failed",
           "start_failed", "healthcheck_failed", "out_of_memory", "no_capacity", "tunnel_missing", "unknown")
CHECKOUT_REASONS = {"no_config", "invalid_config", "clone_failed", "not_in_role"}
APP_REASONS = {"tool_missing", "setup_failed", "start_failed", "healthcheck_failed", "unknown"}
MAX_STEPS = 20
RESERVED_PORTS = {2222, 5432, LOGS_PORT}
# Waiting reasons that mean the pod will not start without a change: never reported as they are.
_STUCK = {"ErrImagePull", "ImagePullBackOff", "InvalidImageName", "CreateContainerConfigError",
          "CreateContainerError", "RunContainerError"}


def identity(preview_id):
    """A preview's name for the git relay and the egress proxy: `pv.` and the 10 characters after its
    id's own `pv`, so pv3k9q2m7x0a is pv.3k9q2m7x0a, with a dot no pod id can have. That is what the
    relay accepts (pod/git-relay/relay.py) and what proxy log lines show."""
    return f"pv.{preview_id.removeprefix('pv')}"


def object_name(preview_id):
    return f"preview-{preview_id}"


def logs_hostname(hostname):
    """Where reviewers read a preview's log: `logs-<hostname label>.<domain>`, under the same wildcard."""
    label, _, domain = hostname.partition(".")
    return f"logs-{label}.{domain}"


class RenderError(Exception):
    """A preview cannot be generated. `reason` is the word reported for it."""

    def __init__(self, reason):
        super().__init__(reason)
        self.reason = reason


class KubectlError(Exception):
    """The cluster could not be read. Nothing was changed."""


def plan(wanted, settings):
    """(the previews to run, as [(preview, role)] in the wanted order; the status of every other one,
    {id: status}). A preview runs under the role the settings' `previews.repos` give its repository, and
    only the first `previews.maxRunning` of them run: the dashboard sends no more, this checks again."""
    config = settings.get("previews")
    roles = {role["alias"]: role for role in settings["roles"]}
    role_of = {repo["url"]: roles[repo["role"]] for repo in config["repos"]} if config else {}
    limit = config["maxRunning"] if config else 0
    admitted, others = [], {}
    for preview in wanted:
        role = role_of.get(preview["repo"])
        if role is None:
            others[preview["id"]] = _status(preview, "failed", "not_in_role")
        elif preview["hostname"].partition(".")[2] != config["domain"]:
            # The router would send another domain's name here: not ours to route.
            others[preview["id"]] = _status(preview, "failed", "unknown")
        elif len(admitted) >= limit:
            others[preview["id"]] = _status(preview, "starting", "no_capacity")
        else:
            admitted.append((preview, role))
    return admitted, others


def render_preview(preview, role, catalog, namespace=NAMESPACE, allow_unpinned=False, config=None, *,
                   git_token, proxy_token, proxy_env):
    """The objects of one preview, as dicts ready for `kubectl apply`. `config` is what checkout read from
    podded.yaml ({port, postgres, steps}) once known: then the Service too, and the policy admits the
    router on the application's port. `git_token` and `proxy_token` are the preview's tokens for the relay
    and the proxy; `proxy_env(identity, secret)` the proxy's environment (private_ai_agent.egress_proxy_env).
    Raises RenderError: tool_missing for a tool the catalog does not have, unknown otherwise."""
    try:
        return _render(preview, role, catalog, namespace, allow_unpinned, config, git_token, proxy_token,
                       proxy_env)
    except pods.RenderError:
        raise RenderError("unknown") from None  # an image that is not published
    except (KeyError, TypeError, AttributeError):
        raise RenderError("unknown") from None  # a malformed catalog


def _render(preview, role, catalog, namespace, allow_unpinned, config, git_token, proxy_token, proxy_env):
    preview_id = preview["id"]
    name = object_name(preview_id)
    labels = {**MANAGED, PREVIEW_ID_LABEL: preview_id}
    tools = {tool["alias"]: tool for tool in catalog["tools"]}
    base = pods.image_reference(catalog, catalog["base"], allow_unpinned)
    memory = (role.get("resources") or {}).get("memory", pods.RESOURCES["limits"]["memory"])
    # Request = limit: the previews' quota counts what each preview may use, never more.
    resources = {"requests": {"cpu": CPU["requests"], "memory": memory},
                 "limits": {"cpu": CPU["limits"], "memory": memory}}
    # Read-only root everywhere: what a container writes goes to its emptyDirs.
    context = {**_RESTRICTED, "readOnlyRootFilesystem": True}
    home = {"name": "HOME", "value": "/home/dev"}

    def meta(object_name_):
        return {"name": object_name_, "namespace": namespace, "labels": dict(labels)}

    def mounts(*names, read_only=()):
        paths = {"workspace": "/workspace", "run": "/run/podded", "log": "/var/log/podded", "home": "/home/dev",
                 "tmp": "/tmp", "tools": "/opt/tools", "git": "/etc/pod-git"}
        return [{"name": n, "mountPath": paths[n], **({"readOnly": True} if n in read_only else {})}
                for n in names]

    init_containers = []
    for alias in role["tools"]:
        if alias not in tools:
            raise RenderError("tool_missing")
        init_containers.append({
            "name": f"tool-{alias}",
            "image": pods.image_reference(catalog, tools[alias], allow_unpinned),
            "securityContext": context,
            "resources": resources,  # init containers run one at a time: the app's size costs nothing more
            "volumeMounts": mounts("tools"),
        })
    # terminationMessagePolicy File, never FallbackToLogsOnError: that would copy the application's
    # output into the message the agent reads.
    init_containers.append({
        "name": "checkout",
        "image": base,
        "command": ["/usr/local/bin/preview-checkout"],
        "env": [home,
                {"name": "PODDED_PREVIEW_REPO", "value": preview["repo"]},
                {"name": "PODDED_PREVIEW_PR", "value": str(preview["pr"])},
                {"name": "PODDED_PREVIEW_SHA", "value": preview["sha"]},
                {"name": "PODDED_POD_ID", "value": identity(preview_id)},
                {"name": "GIT_RELAY_TOKEN",
                 "valueFrom": {"secretKeyRef": {"name": f"{name}-git", "key": "token"}}}],
        "securityContext": context,
        "resources": resources,
        "terminationMessagePolicy": "File",
        "volumeMounts": mounts("workspace", "run", "log", "home", "tmp", "git", read_only=("git",)),
    })
    deployment = {
        "apiVersion": "apps/v1",
        "kind": "Deployment",
        "metadata": meta(name),
        "spec": {
            "replicas": 1,
            "strategy": {"type": "Recreate"},
            "selector": {"matchLabels": dict(labels)},
            "template": {
                "metadata": {"labels": dict(labels),
                             "annotations": {GENERATION_ANNOTATION: str(preview["generation"]),
                                             SHA_ANNOTATION: preview["sha"]}},
                "spec": {
                    "automountServiceAccountToken": False,
                    "enableServiceLinks": False,
                    "priorityClassName": PRIORITY_CLASS,
                    "securityContext": {
                        "runAsNonRoot": True,
                        "runAsUser": pods.DEV_UID,
                        "runAsGroup": pods.DEV_UID,
                        "fsGroup": pods.DEV_UID,
                        "seccompProfile": {"type": "RuntimeDefault"},
                    },
                    "initContainers": init_containers,
                    "containers": [{
                        "name": "app",
                        "image": base,
                        # The entrypoint runs preview-run instead of sshd.
                        "env": [home,
                                {"name": "PODDED_MODE", "value": "preview"},
                                {"name": "PODDED_PREVIEW_URL", "value": f"https://{preview['hostname']}"},
                                *proxy_env(identity(preview_id), secret=f"{name}-proxy")],
                        "securityContext": context,
                        "resources": resources,
                        "terminationMessagePolicy": "File",
                        # preview-run touches it once the healthcheck answers.
                        "readinessProbe": {"exec": {"command": ["test", "-f", "/run/podded/ready"]},
                                           "periodSeconds": 5},
                        "volumeMounts": mounts("workspace", "run", "log", "home", "tmp", "tools",
                                               read_only=("tools",)),
                    }, {
                        "name": "logs",
                        "image": pods.image_reference(catalog, catalog["previewLogs"], allow_unpinned),
                        "ports": [{"name": "logs", "containerPort": LOGS_PORT}],
                        "securityContext": context,
                        "resources": LOGS_RESOURCES,
                        "volumeMounts": mounts("log", read_only=("log",)),
                    }],
                    "volumes": [*({"name": n, "emptyDir": {}}
                                  for n in ("tools", "workspace", "run", "log", "home", "tmp")),
                                {"name": "git", "configMap": {"name": f"{name}-git"}}],
                },
            },
        },
    }
    if role.get("runtime") == "gvisor":
        deployment["spec"]["template"]["spec"]["runtimeClassName"] = "gvisor"

    # One repository, through the relay (as a pod's gitconfig, for this repository only), read only:
    # the relay's list gives the preview `read` (git_access.render_relay).
    git_config = {"apiVersion": "v1", "kind": "ConfigMap", "metadata": meta(f"{name}-git"),
                  "data": {"gitconfig": git_access.render_gitconfig({"repos": [{"url": preview["repo"]}]})}}
    git_secret = {"apiVersion": "v1", "kind": "Secret", "metadata": meta(f"{name}-git"),
                  "stringData": {"token": git_token}}
    proxy_secret = {"apiVersion": "v1", "kind": "Secret", "metadata": meta(f"{name}-proxy"),
                    "stringData": {"token": proxy_token}}

    def to(namespace_, selector, *ports):
        return {"to": [{"namespaceSelector": {"matchLabels": {"kubernetes.io/metadata.name": namespace_}},
                        "podSelector": {"matchLabels": selector}}],
                "ports": [{"protocol": protocol, "port": port} for protocol, port in ports]}

    # On top of the namespace's default deny, which denies everything, DNS included (§6.6): out, names,
    # the proxy and the relay; in, the router only, on the preview's two ports.
    app_ports = [{"protocol": "TCP", "port": config["port"]}] if config else []
    network = {
        "apiVersion": "networking.k8s.io/v1",
        "kind": "NetworkPolicy",
        "metadata": meta(name),
        "spec": {
            "podSelector": {"matchLabels": {PREVIEW_ID_LABEL: preview_id}},
            "policyTypes": ["Ingress", "Egress"],
            "ingress": [{
                "from": [{"namespaceSelector": {"matchLabels": {"kubernetes.io/metadata.name": TUNNEL_NAMESPACE}},
                          "podSelector": {"matchLabels": {"app": "preview-router"}}}],
                "ports": [*app_ports, {"protocol": "TCP", "port": LOGS_PORT}],
            }],
            "egress": [
                to("kube-system", {"k8s-app": "kube-dns"}, ("UDP", 53), ("TCP", 53)),
                to(EGRESS_NAMESPACE, {"app": "egress-proxy"}, ("TCP", EGRESS_PROXY_PORT)),
                to(git_access.GIT_NAMESPACE, dict(git_access.RELAY_LABELS), ("TCP", git_access.RELAY_PORT)),
            ],
        },
    }
    objects = [git_config, git_secret, proxy_secret, network, deployment]
    if config:
        service = {
            "apiVersion": "v1",
            "kind": "Service",
            "metadata": {**meta(name), "annotations": {
                GENERATION_ANNOTATION: str(preview["generation"]),
                CONFIG_ANNOTATION: json.dumps(config, sort_keys=True)}},
            "spec": {
                "type": "ClusterIP",
                "selector": {PREVIEW_ID_LABEL: preview_id},
                "ports": [{"name": "app", "port": config["port"], "targetPort": config["port"]},
                          {"name": "logs", "port": LOGS_PORT, "targetPort": "logs"}],
            },
        }
        objects.append(service)
    return objects


def render_routes(routed, namespace=NAMESPACE, tunnel_namespace=TUNNEL_NAMESPACE):
    """The router's routes (Traefik's file provider): for each (preview, config), its hostname to its
    application and `logs-<label>.<domain>` to its log. Hostnames are validated (Contract 2), so they go
    into the file as they are."""
    lines = ["# The previews' routes: generated by the agent, do not edit.", "http:"]
    if not routed:
        lines += ["  routers: {}", "  services: {}"]
    else:
        routers, services = ["  routers:"], ["  services:"]
        for preview, config in routed:
            host = f"{object_name(preview['id'])}.{namespace}.svc.cluster.local"
            for key, hostname, port in ((preview["id"], preview["hostname"], config["port"]),
                                        (f"{preview['id']}-logs", logs_hostname(preview["hostname"]), LOGS_PORT)):
                routers += [f"    {key}:", "      entryPoints: [web]",
                            f'      rule: "Host(`{hostname}`)"', f"      service: {key}"]
                services += [f"    {key}:", "      loadBalancer:", "        servers:",
                             f'          - url: "http://{host}:{port}"']
        lines += routers + services
    return {"apiVersion": "v1", "kind": "ConfigMap",
            "metadata": {"name": ROUTES, "namespace": tunnel_namespace, "labels": dict(ROUTES_LABELS)},
            "data": {ROUTES_FILE: "\n".join(lines) + "\n"}}


def _hashed(obj):
    """`obj`, annotated with the hash of its own content (its other annotations kept)."""
    digest = hashlib.sha256(json.dumps(obj, sort_keys=True).encode()).hexdigest()[:16]
    obj["metadata"]["annotations"] = {**obj["metadata"].get("annotations", {}), pods.SPEC_HASH_ANNOTATION: digest}
    return obj


def _identity(obj):
    return obj["kind"], obj["metadata"]["name"]


def _hash(obj):
    return (obj.get("metadata", {}).get("annotations") or {}).get(pods.SPEC_HASH_ANNOTATION)


def _status(preview, state, reason=None, step=None, config=None):
    status = {"id": preview["id"], "generation": preview["generation"], "state": state, "reason": reason}
    if step is not None:
        status["step"] = step
    if config is not None:
        status["config"] = config
    return status


def _whole(value, low, high):
    return isinstance(value, int) and not isinstance(value, bool) and low <= value <= high


def read_config(text):
    """checkout's result ({port, postgres, steps}) from its termination message, or None."""
    try:
        config = json.loads(text)
    except (TypeError, ValueError):
        return None
    if not (isinstance(config, dict) and set(config) == {"port", "postgres", "steps"}
            and _whole(config["port"], 1024, 65535) and config["port"] not in RESERVED_PORTS
            and isinstance(config["postgres"], bool) and _whole(config["steps"], 0, MAX_STEPS)):
        return None
    return config


def read_failure(text, allowed):
    """(reason, step) from a container's termination message: one of `allowed`, and the step with
    setup_failed. Anything else is unknown: what the preview wrote is never reported as it is."""
    try:
        message = json.loads(text)
    except (TypeError, ValueError):
        return "unknown", None
    if not isinstance(message, dict) or message.get("reason") not in allowed:
        return "unknown", None
    if message["reason"] == "setup_failed":
        step = message.get("step")
        return ("setup_failed", step) if set(message) == {"reason", "step"} and _whole(step, 1, MAX_STEPS) \
            else ("unknown", None)
    return (message["reason"], None) if set(message) == {"reason"} else ("unknown", None)


def _terminated(container):
    """The container's last failed run, from its state or, once restarted, its last state. None once it
    has since succeeded (an init container that finished): an old failure says nothing any more."""
    if ((container.get("state") or {}).get("terminated") or {}).get("exitCode") == 0:
        return None
    for key in ("state", "lastState"):
        terminated = (container.get(key) or {}).get("terminated")
        if terminated and terminated.get("exitCode") != 0:
            return terminated
    return None


def _checkout_config(k8s_pod):
    for container in (k8s_pod.get("status") or {}).get("initContainerStatuses") or []:
        terminated = (container.get("state") or {}).get("terminated") or {}
        if container.get("name") == "checkout" and terminated.get("exitCode") == 0:
            return read_config(terminated.get("message"))
    return None


def _pod_state(k8s_pod):
    """(state, reason, step) of one of a preview's Kubernetes pods."""
    status = k8s_pod.get("status") or {}
    init = status.get("initContainerStatuses") or []
    containers = status.get("containerStatuses") or []
    # Ready first: a container that failed once and came back keeps that run in its lastState.
    for condition in status.get("conditions") or []:
        if condition.get("type") == "Ready" and condition.get("status") == "True":
            return "running", None, None
    for container in init + containers:
        for key in ("state", "lastState"):
            if ((container.get(key) or {}).get("terminated") or {}).get("reason") == "OOMKilled":
                return "failed", "out_of_memory", None
    for container in init + containers:
        terminated = _terminated(container)
        if terminated:
            name = container.get("name")
            allowed = CHECKOUT_REASONS if name == "checkout" else APP_REASONS if name == "app" else set()
            return ("failed", *read_failure(terminated.get("message"), allowed))
        if ((container.get("state") or {}).get("waiting") or {}).get("reason") in _STUCK:
            return "failed", "unknown", None
    for condition in status.get("conditions") or []:
        if condition.get("type") == "PodScheduled" and condition.get("reason") == "Unschedulable":
            return "starting", "no_capacity", None
    return "starting", None, None


def _state(preview, found):
    """(state, reason, step) of a preview whose Deployment is the one wanted."""
    current = [p for p in found["k8s_pods"] if _template_matches(p.get("metadata") or {}, preview)]
    for k8s_pod in current:
        state = _pod_state(k8s_pod)
        if state != ("starting", None, None):
            return state
    for condition in ((found["deployment"] or {}).get("status") or {}).get("conditions") or []:
        if condition.get("type") == "ReplicaFailure" and condition.get("status") == "True":
            # The previews' quota is full; anything else Kubernetes refuses is not ours to word.
            if "exceeded quota" in (condition.get("message") or ""):
                return "starting", "no_capacity", None
            return "failed", "unknown", None
    return "starting", None, None


def _template_matches(metadata, preview):
    annotations = metadata.get("annotations") or {}
    return (annotations.get(GENERATION_ANNOTATION) == str(preview["generation"])
            and annotations.get(SHA_ANNOTATION) == preview["sha"])


def _config(preview, found):
    """What checkout read for this generation: from its pod, else from the Service made with it."""
    for k8s_pod in found["k8s_pods"]:
        if _template_matches(k8s_pod.get("metadata") or {}, preview):
            config = _checkout_config(k8s_pod)
            if config:
                return config
    annotations = ((found["service"] or {}).get("metadata") or {}).get("annotations") or {}
    if annotations.get(GENERATION_ANNOTATION) == str(preview["generation"]):
        return read_config(annotations.get(CONFIG_ANNOTATION))
    return None


def _nothing():
    return {"hashes": {}, "deployment": None, "service": None, "k8s_pods": []}


class Reconciler:
    """Makes the previews in the cluster what the wanted list says, and tells how each one is.

    Each call lists what the agent made (by label), applies the objects of a preview that are missing or
    were generated differently, and deletes by label the previews no longer wanted. At most one preview
    starts at a time: the others wait, reported `starting`. Running it twice changes nothing. Trust rule:
    the only command run is kubectl, with fixed arguments and objects generated here from validated
    settings and a validated wanted list.
    """

    def __init__(self, kubectl, namespace=NAMESPACE, tunnel_namespace=TUNNEL_NAMESPACE, run=subprocess.run):
        self.kubectl = kubectl
        self.namespace = namespace
        self.tunnel_namespace = tunnel_namespace
        self.run = run

    def _kubectl(self, namespace, *args, stdin=None):
        return self.run([self.kubectl, "-n", namespace, *args], input=stdin, capture_output=True,
                        timeout=pods.KUBECTL_TIMEOUT_SECONDS)

    def _get(self, namespace, kinds, selector):
        try:
            result = self._kubectl(namespace, "get", kinds, "-l", selector, "-o", "json")
            items = json.loads(result.stdout)["items"] if result.returncode == 0 else None
        except (OSError, subprocess.TimeoutExpired, ValueError, KeyError, TypeError):
            items = None
        if not isinstance(items, list):
            raise KubectlError("could not list the previews")
        return [item for item in items if isinstance(item, dict) and isinstance(item.get("metadata"), dict)]

    def _existing(self):
        """{preview id: {"hashes": {(kind, name): hash}, "deployment", "service", "k8s_pods"}}. Objects
        already being deleted are left out."""
        existing = {}
        for obj in self._get(self.namespace, f"{KINDS},pod", f"{pods.MANAGED_BY_LABEL}={pods.MANAGED_BY}"):
            preview_id = (obj["metadata"].get("labels") or {}).get(PREVIEW_ID_LABEL)
            if not preview_id or obj["metadata"].get("deletionTimestamp"):
                continue
            found = existing.setdefault(preview_id, _nothing())
            if obj.get("kind") == "Pod":
                found["k8s_pods"].append(obj)
                continue
            if obj.get("kind") == "Deployment":
                found["deployment"] = obj
            if obj.get("kind") == "Service":
                found["service"] = obj
            found["hashes"][_identity(obj)] = _hash(obj)
        return existing

    def _tunnel_ready(self):
        """False only when the tunnel's token is known to be missing: previews then run unreachable."""
        try:
            result = self._kubectl(self.tunnel_namespace, "get", "secret", TUNNEL_SECRET,
                                   "-o", "go-template={{.metadata.resourceVersion}}")
        except (OSError, subprocess.TimeoutExpired):
            return True
        return result.returncode == 0 or b"NotFound" not in result.stderr

    def reconcile(self, wanted, settings, catalog, allow_unpinned=False, *, pod_key, proxy_token, proxy_env,
                  delete_gone=True):
        """Apply `wanted` (a valid wanted list, Contract 2) with valid workspace `settings`. Returns one
        status per wanted preview, in its order: {"id", "generation", "state": starting | running | failed,
        "reason", and "step" and "config" when known}.

        `pod_key` is the agent's key each preview's relay token is derived from; `proxy_token(identity)` its
        proxy password and `proxy_env(identity, secret=...)` its proxy environment. The caller has already
        given the relay and the proxy the previews this runs (`plan`), and removed the others: so
        `delete_gone` False, when it could not, leaves the previews no longer wanted where they are. Raises
        KubectlError when the cluster cannot be read."""
        existing = self._existing()
        admitted, others = plan(wanted, settings)
        rendered = {}  # id: (objects, the Deployment's hash, config) or a status
        for preview, role in admitted:
            found = existing.get(preview["id"], _nothing())
            config = _config(preview, found)
            try:
                objects = [_hashed(obj) for obj in render_preview(
                    preview, role, catalog, self.namespace, allow_unpinned, config,
                    git_token=git_access.pod_token(pod_key, identity(preview["id"])),
                    proxy_token=proxy_token(identity(preview["id"])), proxy_env=proxy_env)]
            except RenderError as error:
                rendered[preview["id"]] = _status(preview, "failed", error.reason)
                continue
            rendered[preview["id"]] = (objects, config)

        def deployment_current(preview):
            objects, _ = rendered[preview["id"]]
            deployment = next(o for o in objects if o["kind"] == "Deployment")
            found = existing.get(preview["id"], _nothing())
            return found["hashes"].get(_identity(deployment)) == _hash(deployment)

        # One start at a time: a preview whose pod is the one wanted and still starting holds the turn.
        states = {preview["id"]: _state(preview, existing[preview["id"]])
                  for preview, _ in admitted if isinstance(rendered[preview["id"]], tuple)
                  and deployment_current(preview)}
        starting = any(state[0] == "starting" for state in states.values())
        statuses, routed = {}, []
        for preview, _ in admitted:
            entry = rendered[preview["id"]]
            if isinstance(entry, dict):
                statuses[preview["id"]] = entry
                continue
            objects, config = entry
            found = existing.get(preview["id"], _nothing())
            changed = [o for o in objects if found["hashes"].get(_identity(o)) != _hash(o)]
            if preview["id"] in states:
                state, reason, step = states[preview["id"]]
                # The second phase: the Service, and the policy with the application's port.
                if changed and not self._apply(self.namespace, preview["id"], changed):
                    state, reason, step = "failed", "unknown", None
            elif starting:
                statuses[preview["id"]] = _status(preview, "starting")  # waits for its turn
                continue
            else:
                starting = True
                state, reason, step = ("starting", None, None) if self._apply(
                    self.namespace, preview["id"], changed) else ("failed", "unknown", None)
            if config:
                routed.append((preview, config))
            statuses[preview["id"]] = _status(preview, state, reason, step, config)
        self._apply_routes(routed)
        if delete_gone:
            for preview_id in sorted(set(existing) - {preview["id"] for preview, _ in admitted}):
                self._delete(preview_id)
        if admitted and not self._tunnel_ready():
            for status in statuses.values():
                if status["state"] != "failed" and status["reason"] is None:
                    status["reason"] = "tunnel_missing"
        return [statuses.get(preview["id"]) or others[preview["id"]] for preview in wanted]

    def _apply_routes(self, routed):
        """The router's routes, when they changed. None at all is written only over earlier ones: a machine
        that never ran a preview may have no tunnel's namespace."""
        routes = _hashed(render_routes(routed, self.namespace, self.tunnel_namespace))
        selector = ",".join(f"{key}={value}" for key, value in ROUTES_LABELS.items())
        try:
            found = self._get(self.tunnel_namespace, "configmap", selector)
        except KubectlError:
            log.warning("previews: could not read the router's routes")
            return
        if not routed and not found:
            return
        if any(_identity(o) == _identity(routes) and _hash(o) == _hash(routes) for o in found):
            return
        self._apply(self.tunnel_namespace, "routes", [routes])

    def _apply(self, namespace, what, objects):
        if not objects:
            return True
        document = json.dumps({"apiVersion": "v1", "kind": "List", "items": objects}).encode()
        try:
            result = self._kubectl(namespace, "apply", "-f", "-", stdin=document)
        except (OSError, subprocess.TimeoutExpired) as error:
            log.error("preview %s: could not run kubectl apply: %s", what, error.__class__.__name__)
            return False
        if result.returncode != 0:
            log.error("preview %s: kubectl apply failed: %s", what,
                      result.stderr.decode("utf-8", "replace").strip()[-400:])
            return False
        log.info("preview %s: applied %s", what, ", ".join(f"{o['kind']}/{o['metadata']['name']}" for o in objects))
        return True

    def _delete(self, preview_id):
        """Delete everything of a preview. Tried again on the next call if it fails."""
        selector = f"{pods.MANAGED_BY_LABEL}={pods.MANAGED_BY},{PREVIEW_ID_LABEL}={preview_id}"
        try:
            result = self._kubectl(self.namespace, "delete", KINDS, "-l", selector, "--wait=false")
            if result.returncode == 0:
                log.info("preview %s: deleted", preview_id)
                return
            log.error("preview %s: kubectl delete failed: %s", preview_id,
                      result.stderr.decode("utf-8", "replace").strip()[-400:])
        except (OSError, subprocess.TimeoutExpired) as error:
            log.error("preview %s: could not run kubectl delete: %s", preview_id, error.__class__.__name__)
