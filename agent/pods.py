"""Workspace mode: the Kubernetes objects of each pod, and the loop that keeps them as the settings say.

Standard library only, used by private_ai_agent.py. The agent applies generated objects with
`kubectl apply` and deletes them by label (ADR 5 §2). Every object carries the labels below, so the
agent finds what it made without keeping a list of its own. The objects of one pod come from
pod/README.md (tools as init containers) and spike #144 (docs/spikes/workspace-pod/k8s/20-pod.yaml).
"""

import base64
import binascii
import hashlib
import json
import logging
import subprocess
import tempfile
from pathlib import Path, PurePosixPath

import agent_actions
import gateway as gateway_module
import mcp_relay
import git_access
import secret_broker

log = logging.getLogger("private-ai-agent")

MANAGED_BY = "podded-agent"
MANAGED_BY_LABEL = "app.kubernetes.io/managed-by"
POD_ID_LABEL = "podded/pod-id"
# The hash of what the agent applied, on every object: equal hashes mean nothing to do.
SPEC_HASH_ANNOTATION = "podded/spec-hash"
# Every kind the agent makes for a pod: `get` lists them (and the pod's Kubernetes Pods), `delete`
# removes them.
KINDS = "deployment,service,networkpolicy,configmap,persistentvolumeclaim,secret"
KUBECTL_TIMEOUT_SECONDS = 120
KEYGEN_TIMEOUT_SECONDS = 30
# The pod's SSH host key (ADR 7), in a Secret the reconciler makes once and never regenerates: the
# fingerprint the dashboard shows stays the same across restarts and applies.
HOST_KEY_FILE = "ssh_host_ed25519_key"
HOST_KEY_MOUNT = "/etc/pod-host-key"  # read by pod/base/entrypoint.sh
# On the pod template: a new host key changes the template, so Kubernetes replaces the running pod,
# which read the old key when it started.
HOST_KEY_ANNOTATION = "podded/host-key-fingerprint"

DEV_UID = 1001  # the developer user of the base image (pod/base/Dockerfile)
SSH_PORT = 2222
HOME_SIZE = "10Gi"
# Spike #144: enough for an AI agent plus a build, without one pod taking the whole machine. A role
# may set its own memory limit (`resources.memory`, #225); the request stays 512Mi for every pod, so
# the machine keeps fitting many mostly idle pods (pod/README.md says what that risks).
RESOURCES = {"requests": {"cpu": "250m", "memory": "512Mi"}, "limits": {"cpu": "3", "memory": "4Gi"}}
# k3s's pod network (its default cluster-cidr): SSH comes from the developers' network, never from
# another pod.
POD_NETWORK = "10.42.0.0/16"

# Every container: no way to gain privileges, no capability. Pod Security `restricted` refuses less.
_RESTRICTED = {"allowPrivilegeEscalation": False, "capabilities": {"drop": ["ALL"]}}


class RenderError(Exception):
    """A pod cannot be generated (for example a tool missing from the catalog). The message is ours
    and short: it is reported to the dashboard as the pod's failure reason."""


def image_reference(catalog, entry, allow_unpinned):
    """The pinned reference of a catalog image (dashboard/lib/tool-catalog.ts imageReference). An
    unpublished image has no digest: the pod fails, unless the machine allows unpinned images for a
    test (PRIVATE_AI_ALLOW_UNPINNED_IMAGES)."""
    reference = f"{catalog['registry']}/{entry['image']}:{entry['tag']}"
    if entry.get("digest"):
        return f"{reference}@{entry['digest']}"
    if allow_unpinned:
        return reference
    raise RenderError(f"The image {entry['image']} is not published yet.")


def host_key_name(pod_id):
    """The Secret holding a pod's SSH host key."""
    return f"pod-{pod_id}-host-key"


def render_pod(pod, role, catalog, namespace, allow_unpinned=False, fingerprint=None, *, git_token,
               actions_token, mcp_relay_token, proxy_env=(), gateway=None, gateway_key=None, application_secrets=None):
    """The objects of one pod; see _render. `fingerprint` is its host key's, `git_token` its git
    relay token, `actions_token` its token for the agent actions collector, `mcp_relay_token` its token for
    the MCP relay, `proxy_env` the egress proxy's environment, and `gateway` with `gateway_key` the model
    gateway of the installation and this pod's virtual key for it (both None when the installation has no
    gateway). `application_secrets` is what its role's application secrets give it
    (secret_broker.pod_secrets), None when the role holds none. Raises RenderError, also for a malformed
    catalog."""
    try:
        return _render(pod, role, catalog, namespace, allow_unpinned, fingerprint, git_token,
                       actions_token, mcp_relay_token, proxy_env, gateway, gateway_key, application_secrets)
    except (KeyError, TypeError, AttributeError):
        raise RenderError("The tool catalog is malformed.") from None


def _render(pod, role, catalog, namespace, allow_unpinned, fingerprint, git_token, actions_token, mcp_relay_token,
            proxy_env=(), gateway=None, gateway_key=None, application_secrets=None):
    """The objects of one pod (Contract 1 pod and its role), as dicts ready for `kubectl apply`.

    `git_token` is the pod's token for the git relay (git_access.pod_token): kept in its own Secret and
    read into the pod's environment, never mounted. No repository is cloned for the developer and no
    git credential enters the pod (ADR 8).

    `actions_token` is the pod's token for the agent actions collector (agent_actions.pod_token, #316):
    kept in its own Secret and mounted read-only, as a file a session cannot unset or change, for the
    base image's helper to send with Claude Code's events. The collector is reached directly, never
    through the proxy.

    `mcp_relay_token` is the pod's token for the MCP relay (mcp_relay.pod_token, #346, ADR 19), the same way: a
    file the base image's headersHelper sends to the relay, which Claude Code's managed-mcp.json names as
    its only MCP server. The relay is reached directly, never through the proxy. It is not a service's
    token: those stay in the relay.

    With a gateway (ADR 11) the pod also gets its virtual key, read from its own Secret, and the
    Codex configuration pointing at the gateway, seeded at every start into a folder the agent owns
    (CODEX_HOME must be writable and must not be the developer's home, where their own
    configuration would win). A pod with the `opencode` tool also gets OpenCode's configuration,
    mounted read-only and named by OPENCODE_CONFIG (#258). The client's provider key is never part of
    any of this.

    With application secrets (ADR 17) the pod gets each one's placeholder, never its value, and, when
    its role is routed to the secret broker, the broker's authorities, which pod/base/entrypoint.sh adds
    to what its sessions trust.

    Not generated yet: the egress allowlist through the proxy (#148; until then a pod reaches DNS, by
    the namespace lockdown, and the git relay, by its own NetworkPolicy) and the role's mounts (a host
    folder needs a decision: Pod Security `restricted` refuses hostPath)."""
    pod_id = pod["id"]
    name = f"pod-{pod_id}"
    with_gateway = bool(gateway and gateway_key)
    pod_tools = pod.get("tools", role["tools"])
    # OpenCode reads the agent's configuration in place: it never writes there (#258).
    with_opencode = with_gateway and not gateway_module.OPENCODE_TOOLS.isdisjoint(pod_tools)
    secrets = application_secrets
    with_trust = bool(secrets and secrets["trust"])
    opencode_config = f"{gateway_module.OPENCODE_MOUNT}/{gateway_module.OPENCODE_FILE}"
    labels = {MANAGED_BY_LABEL: MANAGED_BY, POD_ID_LABEL: pod_id}
    tools = {tool["alias"]: tool for tool in catalog["tools"]}
    direct_env = mcp_relay.bypass_proxy(agent_actions.bypass_proxy(proxy_env))

    def meta(object_name):
        return {"name": object_name, "namespace": namespace, "labels": dict(labels)}

    init_containers = []
    for alias in pod_tools:
        if alias not in tools:
            raise RenderError(f"The tool {alias} is not in the tool catalog.")
        # A tool's previous version (#357) gives the same commands: the second one could not install.
        if tools[alias].get("previousOf") in pod_tools:
            raise RenderError(f"The pod has two versions of {tools[alias]['previousOf']}: keep one.")
        init_containers.append({
            "name": f"tool-{alias}",
            "image": image_reference(catalog, tools[alias], allow_unpinned),
            "securityContext": {**_RESTRICTED, "readOnlyRootFilesystem": True},
            "volumeMounts": [{"name": "tools", "mountPath": "/opt/tools"}],
        })

    deployment = {
        "apiVersion": "apps/v1",
        "kind": "Deployment",
        "metadata": meta(name),
        "spec": {
            "replicas": 1 if pod["state"] == "running" else 0,
            "strategy": {"type": "Recreate"},  # one ReadWriteOnce home: never two pods at once
            "selector": {"matchLabels": dict(labels)},
            "template": {
                "metadata": {"labels": dict(labels)},
                "spec": {
                    "automountServiceAccountToken": False,
                    "enableServiceLinks": False,  # no variables describing the other services
                    "securityContext": {
                        "runAsNonRoot": True,
                        "runAsUser": DEV_UID,
                        "runAsGroup": DEV_UID,
                        "fsGroup": DEV_UID,
                        # Without it the kubelet re-chowns the whole home at every start (spike #144).
                        "fsGroupChangePolicy": "OnRootMismatch",
                        "seccompProfile": {"type": "RuntimeDefault"},
                    },
                    "initContainers": init_containers,
                    "containers": [{
                        "name": "pod",
                        "image": image_reference(catalog, catalog["base"], allow_unpinned),
                        "ports": [{"name": "ssh", "containerPort": SSH_PORT}],
                        # sshd, git and the tools write outside the home (/tmp, caches): a read-only
                        # root is not proven to work yet.
                        "securityContext": {**_RESTRICTED, "readOnlyRootFilesystem": False},
                        "resources": _resources(role),
                        # Ready means the developer can log in.
                        "readinessProbe": {"tcpSocket": {"port": "ssh"}, "periodSeconds": 10},
                        # git-relay-ssh sends these with each git request, and `proxy_env` is the
                        # pod's only way out (ADR 6); pod/base/entrypoint.sh passes both on to SSH
                        # sessions. Without the proxy variables a pod reaches nothing: the namespace
                        # denies every direct connection.
                        "env": [
                            {"name": "PODDED_POD_ID", "value": pod_id},
                            {"name": "GIT_RELAY_TOKEN",
                             "valueFrom": {"secretKeyRef": {"name": f"{name}-git", "key": "token"}}},
                            *(gateway_module.bypass_proxy(direct_env) if with_gateway else direct_env),
                            *(gateway_module.pod_env(pod_id) if with_gateway else []),
                            *([{"name": "OPENCODE_CONFIG", "value": opencode_config},
                               # It declares the gateway's models: nothing to fetch from
                               # models.opencode.ai, which the egress proxy would refuse anyway.
                               {"name": "OPENCODE_DISABLE_MODELS_FETCH", "value": "1"}]
                              if with_opencode else []),
                            *(secrets["env"] if secrets else []),
                        ],
                        "volumeMounts": [
                            {"name": "home", "mountPath": "/home"},
                            {"name": "tools", "mountPath": "/opt/tools", "readOnly": True},
                            {"name": "keys", "mountPath": "/etc/pod-keys", "readOnly": True},
                            {"name": "host-key", "mountPath": HOST_KEY_MOUNT, "readOnly": True},
                            # The pod's token for the agent actions collector (#316): read by the base
                            # image's otelHeadersHelper, never by a session's environment.
                            {"name": "actions", "mountPath": agent_actions.TOKEN_MOUNT, "readOnly": True},
                            # Its token for the MCP relay (#346): read by the base image's headersHelper.
                            {"name": "mcp", "mountPath": mcp_relay.TOKEN_MOUNT, "readOnly": True},
                            # Included by /etc/gitconfig. A directory, not one file, so a change to the
                            # role's repositories reaches a running pod.
                            {"name": "git", "mountPath": "/etc/pod-git", "readOnly": True},
                            # Codex: the agent's configuration to copy in, and the writable folder
                            # it is copied to (CODEX_HOME), which is not the developer's home.
                            *([{"name": "codex", "mountPath": gateway_module.CODEX_SEED_MOUNT,
                                "readOnly": True},
                               {"name": "codex-home",
                                "mountPath": str(PurePosixPath(gateway_module.CODEX_HOME).parent)}]
                              if with_gateway else []),
                            *([{"name": "opencode", "mountPath": gateway_module.OPENCODE_MOUNT,
                                "readOnly": True}] if with_opencode else []),
                            *([{"name": secret_broker.TRUST_VOLUME, "mountPath": secret_broker.TRUST_MOUNT,
                                "readOnly": True}] if with_trust else []),
                        ],
                    }],
                    "volumes": [
                        {"name": "home", "persistentVolumeClaim": {"claimName": f"{name}-home"}},
                        {"name": "tools", "emptyDir": {}},
                        {"name": "keys", "configMap": {"name": f"{name}-keys"}},
                        # The kubelet adds group read for fsGroup anyway; the entrypoint copies the
                        # key to a 0600 file, as sshd asks.
                        {"name": "host-key", "secret": {"secretName": host_key_name(pod_id), "defaultMode": 0o440}},
                        {"name": "actions", "secret": {"secretName": agent_actions.token_secret_name(pod_id),
                                                       "defaultMode": 0o440}},
                        {"name": "mcp", "secret": {"secretName": mcp_relay.token_secret_name(pod_id),
                                                   "defaultMode": 0o440}},
                        {"name": "git", "configMap": {"name": f"{name}-git"}},
                        *([{"name": "codex", "configMap": {"name": f"{name}-codex"}},
                           {"name": "codex-home", "emptyDir": {}}] if with_gateway else []),
                        *([{"name": "opencode",
                            "configMap": {"name": gateway_module.pod_opencode_name(pod_id)}}]
                          if with_opencode else []),
                        # Not optional: the agent writes it before the pod, and a pod that is routed to
                        # the broker but does not trust it would fail on its bound hosts.
                        *([{"name": secret_broker.TRUST_VOLUME,
                            "configMap": {"name": secret_broker.TRUST_CONFIG_MAP}}] if with_trust else []),
                    ],
                },
            },
        },
    }
    annotations = {}
    if fingerprint:
        annotations[HOST_KEY_ANNOTATION] = fingerprint
    if secrets:
        # A process reads its environment and its trust when it starts (ADR 17 §3).
        annotations[secret_broker.SECRETS_ANNOTATION] = secrets["digest"]
    if annotations:
        deployment["spec"]["template"]["metadata"]["annotations"] = annotations
    if role.get("runtime") == "gvisor":
        # Needs the RuntimeClass of #155: until it is installed the pod fails, never runs weaker.
        deployment["spec"]["template"]["spec"]["runtimeClassName"] = "gvisor"

    keys = {
        "apiVersion": "v1",
        "kind": "ConfigMap",
        "metadata": meta(f"{name}-keys"),
        # sshd reads only this file (AuthorizedKeysFile in pod/base/sshd_config), never the home.
        "data": {"authorized_keys": "".join(f"{key}\n" for key in pod["developerKeys"])},
    }
    # Kept while the pod is stopped; deleted with the pod (by label).
    home = {
        "apiVersion": "v1",
        "kind": "PersistentVolumeClaim",
        "metadata": meta(f"{name}-home"),
        "spec": {"accessModes": ["ReadWriteOnce"], "resources": {"requests": {"storage": HOME_SIZE}}},
    }
    # One NodePort per pod (spike #144). No nodePort here: Kubernetes picks a free one, and a later
    # apply keeps it. `Local` keeps the developer's address visible to the pod.
    ssh = {
        "apiVersion": "v1",
        "kind": "Service",
        "metadata": meta(name),
        "spec": {
            "type": "NodePort",
            "externalTrafficPolicy": "Local",
            "selector": {POD_ID_LABEL: pod_id},
            "ports": [{"name": "ssh", "port": SSH_PORT, "targetPort": "ssh"}],
        },
    }
    # Which repositories git sends to the relay, and the pod's token for it. Deleted with the pod (by
    # label), and the relay forgets the token at once (git_access.render_relay).
    git_config = {
        "apiVersion": "v1",
        "kind": "ConfigMap",
        "metadata": meta(f"{name}-git"),
        "data": {"gitconfig": git_access.render_gitconfig(role)},
    }
    git_token_secret = {
        "apiVersion": "v1",
        "kind": "Secret",
        "metadata": meta(f"{name}-git"),
        "stringData": {"token": git_token},
    }
    actions_token_secret = {
        "apiVersion": "v1",
        "kind": "Secret",
        "metadata": meta(agent_actions.token_secret_name(pod_id)),
        "stringData": {"token": actions_token},
    }
    mcp_relay_token_secret = {
        "apiVersion": "v1",
        "kind": "Secret",
        "metadata": meta(mcp_relay.token_secret_name(pod_id)),
        "stringData": {"token": mcp_relay_token},
    }
    # The namespace denies everything in and out but DNS (chart lockdown.yaml). This adds SSH in, and the
    # git relay, the agent actions collector and the MCP relay out, for this pod only. The egress to the proxy
    # is its own policy (private_ai_agent._pod_egress_policy).
    network = {
        "apiVersion": "networking.k8s.io/v1",
        "kind": "NetworkPolicy",
        "metadata": meta(name),
        "spec": {
            "podSelector": {"matchLabels": {POD_ID_LABEL: pod_id}},
            "policyTypes": ["Ingress", "Egress"],
            "ingress": [{
                "from": [{"ipBlock": {"cidr": "0.0.0.0/0", "except": [POD_NETWORK]}}],
                "ports": [{"port": SSH_PORT, "protocol": "TCP"}],
            }],
            "egress": [{
                "to": [{"namespaceSelector": {"matchLabels": {
                            "kubernetes.io/metadata.name": git_access.GIT_NAMESPACE}},
                        "podSelector": {"matchLabels": dict(git_access.RELAY_LABELS)}}],
                "ports": [{"port": git_access.RELAY_PORT, "protocol": "TCP"}],
            }, {
                "to": [{"namespaceSelector": {"matchLabels": {
                            "kubernetes.io/metadata.name": agent_actions.NAMESPACE}},
                        "podSelector": {"matchLabels": dict(agent_actions.LABELS)}}],
                "ports": [{"port": agent_actions.PORT, "protocol": "TCP"}],
            }, {
                "to": [{"namespaceSelector": {"matchLabels": {
                            "kubernetes.io/metadata.name": mcp_relay.NAMESPACE}},
                        "podSelector": {"matchLabels": dict(mcp_relay.LABELS)}}],
                "ports": [{"port": mcp_relay.PORT, "protocol": "TCP"}],
            }],
        },
    }
    gateway_objects = (gateway_module.render_pod_objects(pod_id, namespace, gateway_key, gateway,
                                                         tools=pod_tools)
                       if with_gateway else [])
    return [keys, git_config, git_token_secret, actions_token_secret, mcp_relay_token_secret, *gateway_objects,
            home, ssh, network, deployment]


def _resources(role):
    """The pod container's resources: RESOURCES, with the role's memory limit when it has one."""
    memory = (role.get("resources") or {}).get("memory", RESOURCES["limits"]["memory"])
    return {"requests": dict(RESOURCES["requests"]), "limits": {**RESOURCES["limits"], "memory": memory}}


def render_host_key(pod_id, namespace, private_key, public_key):
    """The Secret holding a pod's SSH host key (both halves, as bytes)."""
    return {
        "apiVersion": "v1",
        "kind": "Secret",
        "type": "Opaque",
        "metadata": {"name": host_key_name(pod_id), "namespace": namespace,
                     "labels": {MANAGED_BY_LABEL: MANAGED_BY, POD_ID_LABEL: pod_id}},
        "data": {HOST_KEY_FILE: base64.b64encode(private_key).decode(),
                 f"{HOST_KEY_FILE}.pub": base64.b64encode(public_key).decode()},
    }


def host_key_fingerprint(public_key):
    """The SHA256 fingerprint of an OpenSSH public key line, as `ssh` prints it, or None."""
    try:
        blob = base64.b64decode(public_key.split()[1], validate=True)
    except (IndexError, ValueError, binascii.Error):
        return None
    return "SHA256:" + base64.b64encode(hashlib.sha256(blob).digest()).decode().rstrip("=")


class HostKeyError(Exception):
    """ssh-keygen could not make a host key."""


class KubectlError(Exception):
    """The cluster could not be read. Nothing was changed."""


# Why a pod failed, from what Kubernetes says. Fixed messages: nothing from the cluster is reported.
_WAITING_FAILURES = {
    "ErrImagePull": "An image could not be pulled.",
    "ImagePullBackOff": "An image could not be pulled.",
    "InvalidImageName": "An image could not be pulled.",
    "CrashLoopBackOff": "The pod keeps stopping (crash loop).",
    "CreateContainerConfigError": "The pod's container could not be created.",
    "CreateContainerError": "The pod's container could not be created.",
    "RunContainerError": "The pod's container could not be started.",
}
APPLY_FAILED = "Kubernetes refused the pod's objects."
CREATE_REFUSED = "Kubernetes refused to create the pod."
UNSCHEDULABLE = "The pod cannot be placed: not enough free resources, or its home volume is not ready."
HOST_KEY_FAILED = "The pod's SSH host key could not be made."


def _hashed(objects):
    """`objects`, each annotated with the hash of its own content."""
    for obj in objects:
        digest = hashlib.sha256(json.dumps(obj, sort_keys=True).encode()).hexdigest()[:16]
        obj["metadata"]["annotations"] = {SPEC_HASH_ANNOTATION: digest}
    return objects


def _identity(obj):
    return obj["kind"], obj["metadata"]["name"]


class Reconciler:
    """Makes the pods in the cluster what the workspace settings say, and tells how each one is.

    Each call lists what the agent made (by label), applies the objects of a pod when one is missing or
    was generated differently (a hash annotation on each object), and deletes by label the pods the
    settings no longer have, home included. Running it twice changes nothing. A hand edit of an object
    that keeps its annotation is not undone. Trust rule: the only commands run are kubectl, with fixed
    arguments and objects generated here from validated settings, and ssh-keygen to make a pod's host key.
    """

    def __init__(self, kubectl, namespace, run=subprocess.run, keygen="ssh-keygen"):
        self.kubectl = kubectl
        self.namespace = namespace
        self.run = run
        self.keygen = keygen

    def _kubectl(self, *args, stdin=None):
        return self.run([self.kubectl, "-n", self.namespace, *args], input=stdin, capture_output=True,
                        timeout=KUBECTL_TIMEOUT_SECONDS)

    def _new_host_key(self, pod_id):
        """A new ed25519 host key for a pod, as its Secret. Raises HostKeyError."""
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / HOST_KEY_FILE
            try:
                result = self.run([self.keygen, "-q", "-t", "ed25519", "-N", "", "-C", f"pod-{pod_id}",
                                   "-f", str(path)], stdin=subprocess.DEVNULL, capture_output=True,
                                  timeout=KEYGEN_TIMEOUT_SECONDS)
                if result.returncode != 0:
                    raise HostKeyError(result.stderr.decode("utf-8", "replace").strip()[-400:])
                private_key, public_key = path.read_bytes(), path.with_suffix(".pub").read_bytes()
            except (OSError, subprocess.TimeoutExpired) as error:
                raise HostKeyError(error.__class__.__name__) from None
        return render_host_key(pod_id, self.namespace, private_key, public_key)

    def _existing(self):
        """{pod id: {"hashes": {(kind, name): hash}, "deployment": obj, "k8s_pods": [obj],
        "host_key": public key line or None, "ssh_port": node port or None}}. Objects already being
        deleted (a home held by its finalizer) are left out: they are on their way."""
        try:
            result = self._kubectl("get", f"{KINDS},pod", "-l", f"{MANAGED_BY_LABEL}={MANAGED_BY}",
                                   "-o", "json")
            items = json.loads(result.stdout)["items"] if result.returncode == 0 else None
        except (OSError, subprocess.TimeoutExpired, ValueError, KeyError, TypeError):
            items = None
        if not isinstance(items, list):
            raise KubectlError("could not list the pods")
        existing = {}
        for obj in items:
            pod_id = obj.get("metadata", {}).get("labels", {}).get(POD_ID_LABEL)
            if not pod_id or obj["metadata"].get("deletionTimestamp"):
                continue
            found = existing.setdefault(pod_id, _nothing())
            if obj.get("kind") == "Pod":
                found["k8s_pods"].append(obj)
                continue
            if obj.get("kind") == "Deployment":
                found["deployment"] = obj
            if obj.get("kind") == "Secret" and obj["metadata"].get("name") == host_key_name(pod_id):
                found["host_key"] = _public_host_key(obj)
            if obj.get("kind") == "Service":
                found["ssh_port"] = _node_port(obj)
            annotations = obj["metadata"].get("annotations") or {}
            found["hashes"][_identity(obj)] = annotations.get(SPEC_HASH_ANNOTATION)
        return existing

    def reconcile(self, settings, catalog, allow_unpinned=False, *, pod_key, proxy_env,
                  delete_gone=True, application_secrets=None):
        """Apply `settings` (valid workspace settings). Returns one status per pod, in the settings'
        order: {"id", "state": creating | ready | failed | stopped, "reason": text or None,
        "ssh": {"port", "fingerprint"} once both are known, else None}.
        `pod_key` is the agent's key each pod's git relay token and gateway key are derived from. `proxy_env` gives a
        pod id the egress proxy environment of its container (private_ai_agent.egress_proxy_env):
        the agent injects it, so this module stays free of the proxy's own addresses. Both are
        required: a pod rendered without them starts and reaches nothing, which no caller wants.
        `delete_gone` False leaves the pods the settings no longer have exactly where they are: the
        caller could not revoke their model gateway keys, and the pod's Secret is the only trace of
        which keys there are to revoke, so it must survive until it can be done (it is tried again
        on the next call). `application_secrets` {role alias: ...} is what the pods of a role holding
        application secrets get (secret_broker.pod_secrets). Raises KubectlError when the cluster
        cannot be read. Afterwards `existed` holds the pods that had their Deployment before this call
        (their other objects, such as the egress proxy's token, are made before it), and `deleted` those it
        deleted, for the machine's audit log."""
        existing = self._existing()
        self.existed = {pod_id for pod_id, found in existing.items() if found["deployment"] is not None}
        self.deleted = set()
        roles = {role["alias"]: role for role in settings["roles"]}
        # The model gateway of this installation, or None: a pod only ever hears about one when the
        # settings configure one (ADR 11).
        model_gateway = settings.get("gateway")
        limits = gateway_module.pod_limits(settings)
        statuses = []
        for pod in settings["pods"]:
            pod_id = pod["id"]
            # Codex starts on a model the pod's role allows (#189).
            pod_gateway = (gateway_module.pod_gateway(model_gateway, limits[pod_id])
                           if model_gateway else None)
            found = existing.get(pod_id, _nothing())
            host_key, public_key = [], found["host_key"]
            if public_key is None:
                try:
                    host_key = _hashed([self._new_host_key(pod_id)])
                except HostKeyError as error:
                    log.error("pod %s: could not make its host key: %s", pod_id, error)
                    statuses.append(_status(pod_id, "failed", HOST_KEY_FAILED))
                    continue
                public_key = _public_host_key(host_key[0])
            try:
                objects = _hashed(render_pod(pod, roles[pod["role"]], catalog, self.namespace,
                                             allow_unpinned, host_key_fingerprint(public_key),
                                             git_token=git_access.pod_token(pod_key, pod_id),
                                             actions_token=agent_actions.pod_token(pod_key, pod_id),
                                             mcp_relay_token=mcp_relay.pod_token(pod_key, pod_id),
                                             proxy_env=proxy_env(pod_id),
                                             gateway=pod_gateway,
                                             gateway_key=gateway_module.virtual_key(pod_key, pod_id)
                                             if pod_gateway else None,
                                             application_secrets=(application_secrets or {}).get(pod["role"])))
            except RenderError as error:
                statuses.append(_status(pod_id, "failed", str(error)))
                continue
            wanted = {_identity(o): o["metadata"]["annotations"][SPEC_HASH_ANNOTATION] for o in objects}
            if host_key or any(found["hashes"].get(key) != digest for key, digest in wanted.items()):
                # The host key first: the Deployment mounts it.
                if not self._apply(pod_id, host_key + objects):
                    statuses.append(_status(pod_id, "failed", APPLY_FAILED))
                    continue
                found = {**_nothing(), "hashes": wanted}  # just changed: read it later
            statuses.append(_status(pod_id, *_state(pod, found), ssh=_ssh(found)))
        if delete_gone:
            for pod_id in sorted(set(existing) - {pod["id"] for pod in settings["pods"]}):
                if self._delete(pod_id):
                    self.deleted.add(pod_id)
        return statuses

    def _apply(self, pod_id, objects):
        document = json.dumps({"apiVersion": "v1", "kind": "List", "items": objects}).encode()
        try:
            result = self._kubectl("apply", "-f", "-", stdin=document)
        except (OSError, subprocess.TimeoutExpired) as error:
            log.error("pod %s: could not run kubectl apply: %s", pod_id, error.__class__.__name__)
            return False
        if result.returncode != 0:
            log.error("pod %s: kubectl apply failed: %s", pod_id,
                      result.stderr.decode("utf-8", "replace").strip()[-400:])
            return False
        log.info("pod %s: applied", pod_id)
        return True

    def _delete(self, pod_id):
        """Delete everything of a pod, its home included; True when it was. Tried again on the next call
        if it fails."""
        selector = f"{MANAGED_BY_LABEL}={MANAGED_BY},{POD_ID_LABEL}={pod_id}"
        try:
            result = self._kubectl("delete", KINDS, "-l", selector, "--wait=false")
            if result.returncode == 0:
                log.info("pod %s: deleted", pod_id)
                return True
            log.error("pod %s: kubectl delete failed: %s", pod_id,
                      result.stderr.decode("utf-8", "replace").strip()[-400:])
        except (OSError, subprocess.TimeoutExpired) as error:
            log.error("pod %s: could not run kubectl delete: %s", pod_id, error.__class__.__name__)
        return False


def _nothing():
    """What _existing knows of a pod that has no object yet."""
    return {"hashes": {}, "deployment": None, "k8s_pods": [], "host_key": None, "ssh_port": None}


def _status(pod_id, state, reason=None, ssh=None):
    return {"id": pod_id, "state": state, "reason": reason, "ssh": ssh}


def _public_host_key(secret):
    """The public key line in a host key Secret, or None when it is missing or unreadable (then a new
    key is made)."""
    try:
        line = base64.b64decode((secret.get("data") or {})[f"{HOST_KEY_FILE}.pub"], validate=True).decode()
    except (KeyError, TypeError, ValueError, binascii.Error):
        return None
    return line if host_key_fingerprint(line) else None


def _node_port(service):
    """The SSH node port Kubernetes gave a pod's Service, or None."""
    try:
        port = service["spec"]["ports"][0]["nodePort"]
    except (KeyError, IndexError, TypeError):
        return None
    return port if isinstance(port, int) and not isinstance(port, bool) and 1 <= port <= 65535 else None


def _ssh(found):
    """How to reach a pod over SSH, once its port and host key are both known."""
    if found["ssh_port"] is None or found["host_key"] is None:
        return None
    return {"port": found["ssh_port"], "fingerprint": host_key_fingerprint(found["host_key"])}


def _state(pod, found):
    """(state, reason) of a pod from its Deployment and running pods."""
    if pod["state"] == "stopped":
        return "stopped", None
    deployment = found["deployment"] or {}
    status = deployment.get("status") or {}
    if (status.get("availableReplicas") or 0) >= 1:
        return "ready", None
    for condition in status.get("conditions") or []:
        if condition.get("type") == "ReplicaFailure" and condition.get("status") == "True":
            return "failed", CREATE_REFUSED
    for running in found["k8s_pods"]:
        pod_status = running.get("status") or {}
        for condition in pod_status.get("conditions") or []:
            if condition.get("type") == "PodScheduled" and condition.get("reason") == "Unschedulable":
                return "failed", UNSCHEDULABLE
        containers = (pod_status.get("initContainerStatuses") or []) + (pod_status.get("containerStatuses") or [])
        for container in containers:
            reason = ((container.get("state") or {}).get("waiting") or {}).get("reason")
            if reason in _WAITING_FAILURES:
                return "failed", _WAITING_FAILURES[reason]
    return "creating", None
