"""Workspace mode: the secret broker's half on the machine (#299, ADR 17).

Standard library only, used by private_ai_agent.py and pods.py. An application secret's public part
(its name, placeholder, bound hosts and roles) comes in the settings; its value is set on the machine
(`secret set application_secret`, machine_secrets.py). Pods only ever have the placeholder: the broker
(pod/secret-broker/, in its own namespace) swaps it for the value in requests to a bound host, which the
egress proxy sends it as a parent proxy.

Who makes what, as for the git relay (ADR 8): the chart makes the broker's namespace, its Service and
its lockdown; the agent deploys the broker (its image is pinned in the tool catalog) and writes what
comes from the settings and the machine:

- in the broker's namespace, the Secrets `secret-broker-pods` (each routed pod's token hash and the
  secrets its role holds), `secret-broker-values` (each applied value, with the hosts it applies to) and
  `secret-broker-authorities` (one certificate authority per bound host, made here with openssl);
- in the pods namespace, the ConfigMap `secret-broker-trust`: the authorities' public halves, which the
  pods of a role holding a secret mount;
- in the egress proxy's namespace, the policy letting the proxy reach the broker;
- in the proxy's role files, the lines routing a role's pods to the broker for its bound hosts.

A value or an authority's private half is only ever written with `kubectl create|replace` on stdin:
never `apply`, which copies the object into an annotation, never a command's argument, a file, a log or a
report. With no value applied, none of it exists and the broker runs no replica (ADR 17 §10).
"""

import base64
import binascii
import dataclasses
import hashlib
import json
import logging
import re
import ssl
import subprocess
import tempfile
from pathlib import Path

import machine_secrets
from sealed_secrets import KEEP, SealedSecretsError

log = logging.getLogger("private-ai-agent")

KIND = machine_secrets.APPLICATION_SECRET
BROKER_NAMESPACE = "private-ai-broker"  # workspaces.secretBroker.namespace in the chart
BROKER_SERVICE = "secret-broker"
BROKER_PORT = 3129
BROKER_LABELS = {"app": "secret-broker"}
BROKER_ADDRESS = f"{BROKER_SERVICE}.{BROKER_NAMESPACE}.svc.cluster.local"
BROKER_UID = 10002  # the broker's user in pod/secret-broker/Dockerfile
CONFIG_DIR = "/etc/secret-broker"  # where the broker reads its configuration (pod/secret-broker/config.go)
PODS_SECRET = "secret-broker-pods"
VALUES_SECRET = "secret-broker-values"
AUTHORITIES_SECRET = "secret-broker-authorities"
# In the pods namespace: the authorities' public halves, one PEM file (pod/base/entrypoint.sh reads it).
TRUST_CONFIG_MAP = "secret-broker-trust"
TRUST_FILE = "authorities.pem"
TRUST_MOUNT = "/etc/pod-trust"
TRUST_VOLUME = "pod-trust"
# In the egress proxy's namespace, while the broker runs: the proxy may reach it, and nothing else.
EGRESS_NAMESPACE = "private-ai-egress"
PROXY_POLICY = "egress-proxy-to-secret-broker"
COMPONENT_LABELS = {"app.kubernetes.io/managed-by": "podded-agent", "podded/component": "secret-broker"}
SPEC_HASH_ANNOTATION = "podded/spec-hash"  # as in pods.py: equal hashes mean nothing to do
# On a pod's template: what its role's secrets give it (ADR 17 §3, "When pods restart").
SECRETS_ANNOTATION = "podded/application-secrets"
NAMES_VARIABLE = "PODDED_APPLICATION_SECRETS"  # read by pod/base/entrypoint.sh
# `secret-broker stats` in the broker's container (pod/secret-broker/stats.go): each secret's use by pod.
STATS_COMMAND = ("exec", f"deploy/{BROKER_SERVICE}", "-c", "broker", "--", "secret-broker", "stats")
_UTC_SECOND = re.compile(r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$")
_MAX_COUNT = 10 ** 12  # Contract 2's bound on a count
KUBECTL_TIMEOUT_SECONDS = 120
OPENSSL_TIMEOUT_SECONDS = 30
AUTHORITY_DAYS = 3650
_RESTRICTED = {"allowPrivilegeEscalation": False, "capabilities": {"drop": ["ALL"]}}


class BrokerError(Exception):
    """The broker could not be kept as the plan says. The message is ours, never a value."""


class ClusterError(BrokerError):
    """kubectl could not read or write the broker's objects."""


# ------------------------------------------------------------------ what applies
@dataclasses.dataclass
class Plan:
    """What the settings and the machine's values make of the application secrets.

    `statuses` is what the status report says of each secret of the settings, in their order (Contract
    2, `secrets`); `values` {name: {placeholder, value, hosts}} each value the broker uses, with the hosts
    it applies to (in both the machine's list and the settings'); `routes` {role alias: hosts} the bound
    hosts each role's pods are routed to the broker for: a role holding an applied secret, with a pod."""
    statuses: list
    values: dict
    routes: dict
    role_secrets: dict  # {role alias: [names of the secrets it holds, in the settings' order]}
    placeholders: dict  # {name: placeholder}

    @property
    def hosts(self):
        """Every host a value applies to: each has its own authority."""
        return sorted({host for secret in self.values.values() for host in secret["hosts"]})

    def unrouted(self):
        """The same plan with no value used and nothing routed, for a broker that cannot run: the pods
        keep their placeholders, which then reach their hosts unswapped, never a broker that is not
        there."""
        return dataclasses.replace(self, values={}, routes={})


def resolve(settings, sealed, fingerprint):
    """What each of the settings' application secrets has for a value: {name: (value, hosts, status)} as
    sealed_secrets.SealedSecrets.use_application_secret gives it (the machine's wins over the dashboard's;
    the value may be KEEP). `fingerprint` is the machine key's, or None. Raises BrokerError when a value
    cannot be read: whether it should apply is then unknown."""
    found = {}
    for secret in settings.get("applicationSecrets", []):
        try:
            found[secret["name"]] = sealed.use_application_secret(secret["name"], fingerprint)
        except SealedSecretsError as error:
            raise BrokerError(str(error)) from None
    return found


def from_machine(values):
    """What resolve() finds when each value is set on the machine: `values` is {name: {"destination":
    [hosts], "value"}}, as machine_secrets.get gives it. For the smoke harness and the live tests, which
    set values as `secret set` would."""
    return {name: (value["value"], value["destination"],
                   {"kind": KIND, "name": name, "source": "machine", "version": None, "state": "applied"})
            for name, value in values.items()}


def keeps(resolved):
    """Whether a value is KEEP: what the broker holds must then be read (SecretBroker.held_values)."""
    return any(value is KEEP for value, _, _ in resolved.values())


def plan(settings, resolved, held=None):
    """The Plan for valid workspace `settings`, `resolved` being what resolve() found for their secrets
    and `held` {name: {value, hosts}} what the broker holds, for a value that is KEEP. A value is used only for the
    hosts both its own list and the settings name: the settings can narrow where it goes, never widen it
    (ADR 17 §7). A value the settings have no secret for is not used at all."""
    statuses, values = [], {}
    secrets = settings.get("applicationSecrets", [])
    for secret in secrets:
        name = secret["name"]
        value, own_hosts, status = resolved.get(name, (None, None, None))
        if value is KEEP:
            # Only for the hosts the broker already applies it to: the versions file may name a newer
            # list than the value it holds, when the broker could not be written since.
            kept = (held or {}).get(name)
            value = kept["value"] if kept else None
            own_hosts = [host for host in own_hosts if kept and host in kept["hosts"]]
        if value is None:
            # A value that could not be used, and none kept: what went wrong, or that none came at all.
            statuses.append(status if status and status["state"] != "applied"
                            else _missing(name))
            continue
        hosts = [host for host in secret["boundHosts"] if host in own_hosts]
        if status["state"] == "applied" and len(hosts) < len(secret["boundHosts"]):
            status = {**status, "state": "bound_hosts_changed"}
        statuses.append(status)
        if hosts:
            values[name] = {"placeholder": secret["placeholder"], "value": value, "hosts": sorted(hosts)}
    roles = {role["alias"]: [secret["name"] for secret in secrets if role["alias"] in secret["roles"]]
             for role in settings["roles"]}
    with_pods = {pod["role"] for pod in settings["pods"]}
    routes = {}
    for alias, names in roles.items():
        hosts = sorted({host for name in names if name in values for host in values[name]["hosts"]})
        if hosts and alias in with_pods:
            routes[alias] = hosts
    return Plan(statuses, values, routes, {alias: names for alias, names in roles.items() if names},
                {secret["name"]: secret["placeholder"] for secret in secrets})


def _missing(name):
    """Contract 2's `secrets` entry of a secret no value came for, from anywhere: no source, no version."""
    return {"kind": KIND, "name": name, "source": None, "version": None, "state": "value_missing"}


def read_use(text, names, pod_ids):
    """Each secret's use as Contract 2's `use` says it, {name: {since, pods: [{pod, injected, refused,
    last_used}]}}, from what `secret-broker stats` printed: for each of `names` (the secrets the broker
    has), by the pods of `pod_ids` only (a deleted pod's counts are left out). Names, counts and times
    only. None when the text is not what the broker prints: the counts are then unknown."""
    def when(value):
        return isinstance(value, str) and bool(_UTC_SECOND.match(value))

    def count(value):
        return type(value) is int and 0 <= value <= _MAX_COUNT

    try:
        stats = json.loads(text)
        since, secrets = stats["since"], stats["secrets"]
        if not when(since) or not isinstance(secrets, dict):
            return None
        use = {}
        for name in names:
            pods = []
            for entry in secrets.get(name, []):
                pod, injected, refused, last_used = (entry["pod"], entry["injected"], entry["refused"],
                                                     entry["last_used"])
                if not (count(injected) and count(refused) and (last_used is None or when(last_used))
                        and (last_used is None) == (injected == 0)):
                    return None
                if pod in pod_ids and all(seen["pod"] != pod for seen in pods):
                    pods.append({"pod": pod, "injected": injected, "refused": refused, "last_used": last_used})
            use[name] = {"since": since, "pods": sorted(pods, key=lambda seen: seen["pod"])}
        return use
    except (ValueError, KeyError, TypeError, AttributeError):
        return None


# ------------------------------------------------------------------ the egress proxy's routing
def route_lines(alias, pod_ids, hosts):
    """ADR 17 §2's lines for a role holding a secret: its pods (never its previews) go to the broker for
    `hosts`, with their own credentials, and never directly. Each role declares its own peer, so a role
    file stays independent of the others."""
    return [
        f"cache_peer {BROKER_ADDRESS} parent {BROKER_PORT} 0 no-query no-digest no-netdb-exchange "
        f"login=PASSTHRU name=broker_{alias}",
        f"acl role_{alias}_secret_pods proxy_auth {' '.join(pod_ids)}",
        f"acl role_{alias}_bound dstdomain -n {' '.join(hosts)}",
        f"cache_peer_access broker_{alias} allow role_{alias}_secret_pods role_{alias}_bound",
        f"cache_peer_access broker_{alias} deny all",
        f"never_direct allow role_{alias}_secret_pods role_{alias}_bound",
    ]


# ------------------------------------------------------------------ what a pod gets
def fingerprint(certificate):
    """The SHA-256 of an authority's certificate (PEM), as hex."""
    try:
        der = ssl.PEM_cert_to_DER_cert(certificate)
    except ValueError:
        der = certificate.encode()
    return hashlib.sha256(der).hexdigest()


def pod_secrets(plan, authorities):
    """{role alias: what each pod of that role gets} for the roles holding a secret, pods.render_pod's
    `application_secrets`: `env`, each secret's placeholder under its name and their names in
    PODDED_APPLICATION_SECRETS; `trust`, whether it mounts the authorities (only when it is routed: a
    role whose secrets have no value applied trusts nothing new); `digest`, for its template, of what a
    process reads when it starts: the names, placeholders, routed hosts and their authorities'
    fingerprints. A replaced value changes none of it, so it restarts nothing. `authorities` is {host:
    certificate}."""
    given = {}
    for alias, names in plan.role_secrets.items():
        hosts = plan.routes.get(alias, [])
        env = [{"name": name, "value": plan.placeholders[name]} for name in names]
        env.append({"name": NAMES_VARIABLE, "value": ",".join(names)})
        digest = hashlib.sha256(json.dumps(
            [env, [(host, fingerprint(authorities.get(host, ""))) for host in hosts]]).encode()).hexdigest()[:16]
        given[alias] = {"env": env, "trust": bool(hosts), "digest": digest}
    return given


# ------------------------------------------------------------------ the broker's objects
def _meta(name, namespace=BROKER_NAMESPACE):
    return {"name": name, "namespace": namespace, "labels": dict(COMPONENT_LABELS)}


def render(plan, settings, *, proxy_token, image, authorities, pods_namespace):
    """The broker's objects but its authorities (render_authorities): its Deployment when its `image` is
    known (None while it is not published), one replica while a value is applied and none otherwise;
    and while one is, its pods and values Secrets, the pods' trust bundle and the proxy's policy.
    `proxy_token` gives a pod's egress proxy token; `authorities` is {host: certificate}."""
    active = bool(plan.values)
    objects = [_deployment(image, active)] if image else []
    if not active:
        return objects
    routed = {pod["id"]: pod["role"] for pod in settings["pods"] if pod["role"] in plan.routes}
    pods = {pod_id: {"token_sha256": hashlib.sha256(proxy_token(pod_id).encode()).hexdigest(),
                     "secrets": sorted(plan.role_secrets[role])}
            for pod_id, role in routed.items()}
    objects += [
        {"apiVersion": "v1", "kind": "Secret", "metadata": _meta(PODS_SECRET),
         "stringData": {"pods.json": json.dumps({"pods": pods}, sort_keys=True)}},
        {"apiVersion": "v1", "kind": "Secret", "metadata": _meta(VALUES_SECRET),
         "stringData": {"values.json": json.dumps({"secrets": plan.values}, sort_keys=True)}},
        {"apiVersion": "v1", "kind": "ConfigMap", "metadata": _meta(TRUST_CONFIG_MAP, pods_namespace),
         "data": {TRUST_FILE: "".join(authorities[host] for host in sorted(authorities))}},
        {"apiVersion": "networking.k8s.io/v1", "kind": "NetworkPolicy", "metadata": _meta(PROXY_POLICY, EGRESS_NAMESPACE),
         "spec": {
             "podSelector": {"matchLabels": {"app": "egress-proxy"}},
             "policyTypes": ["Egress"],
             "egress": [{"to": [{"namespaceSelector": {"matchLabels": {
                                     "kubernetes.io/metadata.name": BROKER_NAMESPACE}},
                                 "podSelector": {"matchLabels": dict(BROKER_LABELS)}}],
                         "ports": [{"protocol": "TCP", "port": BROKER_PORT}]}]}},
    ]
    return objects


def _deployment(image, active):
    volumes = (("pods", PODS_SECRET), ("values", VALUES_SECRET), ("authorities", AUTHORITIES_SECRET))
    return {
        "apiVersion": "apps/v1",
        "kind": "Deployment",
        "metadata": _meta(BROKER_SERVICE),
        "spec": {
            "replicas": 1 if active else 0,
            "selector": {"matchLabels": dict(BROKER_LABELS)},
            "template": {
                "metadata": {"labels": dict(BROKER_LABELS)},
                "spec": {
                    "automountServiceAccountToken": False,
                    "enableServiceLinks": False,
                    "securityContext": {
                        "runAsNonRoot": True,
                        "runAsUser": BROKER_UID,
                        "runAsGroup": BROKER_UID,
                        "fsGroup": BROKER_UID,  # the mounted Secrets are readable by the group
                        "seccompProfile": {"type": "RuntimeDefault"},
                    },
                    "containers": [{
                        "name": "broker",
                        "image": image,
                        "ports": [{"name": "broker", "containerPort": BROKER_PORT}],
                        "securityContext": {**_RESTRICTED, "readOnlyRootFilesystem": True},
                        # The broker logs nothing for a connection that sends nothing (ADR 17 §8).
                        "readinessProbe": {"tcpSocket": {"port": "broker"}, "periodSeconds": 10},
                        "resources": {"requests": {"cpu": "20m", "memory": "32Mi"},
                                      "limits": {"memory": "256Mi"}},
                        "volumeMounts": [{"name": name, "mountPath": f"{CONFIG_DIR}/{name}", "readOnly": True}
                                         for name, _ in volumes],
                    }],
                    # Secret volumes, not files under subPath: a replaced value or a new pod reaches the
                    # broker without a restart, within about a minute.
                    "volumes": [{"name": name, "secret": {"secretName": secret, "optional": True,
                                                          "defaultMode": 0o440}}
                                for name, secret in volumes],
                },
            },
        },
    }


# ------------------------------------------------------------------ the authorities (ADR 17 §3)
def _authority_config(host):
    """openssl's configuration for `host`'s authority: that host only, none of its subdomains and no
    IP address, for servers only. `host` is a validated hostname (the egressHosts rule)."""
    return "\n".join([
        "[req]", "distinguished_name = dn", "x509_extensions = ext", "prompt = no",
        "[dn]", f"CN = Podded secret broker {host}",
        "[ext]",
        "basicConstraints = critical,CA:true,pathlen:0",
        "keyUsage = critical,keyCertSign,cRLSign",
        "extendedKeyUsage = serverAuth",
        "subjectKeyIdentifier = hash",
        f"nameConstraints = critical,permitted;DNS:{host},excluded;DNS:.{host},excluded;IP:0.0.0.0/0.0.0.0,"
        "excluded;IP:0:0:0:0:0:0:0:0/0:0:0:0:0:0:0:0",
        ""])


def make_authority(host, openssl="openssl", run=subprocess.run):
    """A new authority for `host`: (certificate, private key), both PEM. An ECDSA P-256 key and a
    self-signed certificate valid AUTHORITY_DAYS. The key goes from one openssl to the next on stdin and
    is returned: never an argument or a file. Raises BrokerError."""
    def call(args, stdin=None):
        try:
            result = run([openssl, *args], input=stdin, capture_output=True, timeout=OPENSSL_TIMEOUT_SECONDS)
        except (OSError, subprocess.TimeoutExpired) as error:
            raise BrokerError(f"could not run openssl: {error.__class__.__name__}") from None
        if result.returncode != 0:
            raise BrokerError(f"openssl could not make the authority of {host}")
        return result.stdout

    key = call(["genpkey", "-algorithm", "EC", "-pkeyopt", "ec_paramgen_curve:P-256"])
    with tempfile.TemporaryDirectory() as folder:
        config = Path(folder) / "authority.cnf"  # the host and the extensions: nothing secret
        config.write_text(_authority_config(host))
        certificate = call(["req", "-x509", "-new", "-key", "/dev/stdin", "-config", str(config),
                            "-days", str(AUTHORITY_DAYS), "-sha256"], stdin=key)
    return certificate.decode(), key.decode()


def render_authorities(authorities):
    """The authorities as the Secret of the broker's namespace, and nowhere else: {host: (certificate,
    private key)}, both PEM, as <host>.crt and <host>.key."""
    data = {}
    for host, (certificate, key) in sorted(authorities.items()):
        data[f"{host}.crt"] = base64.b64encode(certificate.encode()).decode()
        data[f"{host}.key"] = base64.b64encode(key.encode()).decode()
    return {"apiVersion": "v1", "kind": "Secret", "type": "Opaque", "metadata": _meta(AUTHORITIES_SECRET),
            "data": data}


# ------------------------------------------------------------------ the agent's half
def _hashed(obj):
    digest = hashlib.sha256(json.dumps(obj, sort_keys=True).encode()).hexdigest()[:16]
    obj["metadata"]["annotations"] = {SPEC_HASH_ANNOTATION: digest}
    return obj


class SecretBroker:
    """Keeps the broker's objects as the plan says. Trust rule: the only commands run are kubectl, with
    fixed arguments and objects generated from validated settings and values, and openssl to make an
    authority."""

    def __init__(self, kubectl, pods_namespace, run=subprocess.run, openssl="openssl"):
        self.kubectl = kubectl
        self.pods_namespace = pods_namespace
        self.run = run
        self.openssl = openssl
        # What was last applied in one document (the Deployment, the trust bundle, the proxy's policy,
        # none of them secret), so an unchanged poll costs no kubectl call; and whether everything of a
        # broker with nothing to do was removed. Only in memory: a restart does both once more.
        self._last_applied = None
        self._cleared = False

    def _kubectl(self, *args, namespace=BROKER_NAMESPACE, stdin=None):
        """kubectl in `namespace`, or in those its objects name when None."""
        try:
            return self.run([self.kubectl, *(("-n", namespace) if namespace else ()), *args], input=stdin,
                            capture_output=True, timeout=KUBECTL_TIMEOUT_SECONDS)
        except (OSError, subprocess.TimeoutExpired) as error:
            raise ClusterError(f"could not run kubectl: {error.__class__.__name__}") from None

    def apply(self, plan, settings, *, proxy_token, image):
        """Make the broker what `plan` says, and return what each role's pods get (pod_secrets). The
        authorities first, then the broker's Secrets, then what reads them. Raises BrokerError: then the
        pods and the proxy must be left as they are, since what they would get is not known."""
        if not plan.values and self._cleared:
            self._apply_public(render(plan, settings, proxy_token=proxy_token, image=image, authorities={},
                                      pods_namespace=self.pods_namespace))
            return pod_secrets(plan, {})
        listed = self._listed()
        authorities = self._authorities(listed.get(AUTHORITIES_SECRET), plan.hosts)
        public = {host: certificate for host, (certificate, _) in authorities.items()}
        objects = render(plan, settings, proxy_token=proxy_token, image=image, authorities=public,
                         pods_namespace=self.pods_namespace)
        if plan.values:
            self._save(render_authorities(authorities), listed)
            if not self._trust_present():
                self._last_applied = None  # deleted by hand: the pods mount it, so it is made again
        for obj in objects:
            if obj["kind"] == "Secret":
                self._save(obj, listed)
        self._apply_public([obj for obj in objects if obj["kind"] != "Secret"])
        if plan.values:
            self._cleared = False
        else:
            self._clear(listed)
        return pod_secrets(plan, public)

    def use(self, plan, settings):
        """Each applied secret's use by the settings' pods, as the running broker counted it
        (read_use), or None when it cannot be read: not running yet, or an answer that is not its own.
        Asked with `kubectl exec`, as the git relay's verify is (ADR 8)."""
        try:
            result = self._kubectl(*STATS_COMMAND)
        except ClusterError:
            return None
        if result.returncode != 0:
            return None
        return read_use(result.stdout.decode("utf-8", "replace"), list(plan.values),
                        {pod["id"] for pod in settings["pods"]})

    def held_values(self):
        """{name: {value, hosts}} of the values the broker holds now, with the hosts it applies each to,
        for a value kept while what should replace it is unknown (KEEP): read from its values Secret,
        never logged. Raises ClusterError."""
        secret = self._listed().get(VALUES_SECRET)
        if secret is None:
            return {}
        try:
            # The cluster answers `data`; tests/fake-kubectl keeps the `stringData` it was given.
            text = (secret["stringData"]["values.json"] if "stringData" in secret
                    else base64.b64decode(secret["data"]["values.json"], validate=True).decode())
            held = json.loads(text)["secrets"]
            return {name: {"value": entry["value"], "hosts": entry["hosts"]} for name, entry in held.items()
                    if isinstance(entry["value"], str) and isinstance(entry["hosts"], list)}
        except (KeyError, TypeError, AttributeError, ValueError, binascii.Error):
            return {}

    def _listed(self):
        """The broker's Secrets as the cluster has them: {name: object}."""
        selector = ",".join(f"{k}={v}" for k, v in COMPONENT_LABELS.items())
        result = self._kubectl("get", "secret", "-l", selector, "-o", "json")
        try:
            items = json.loads(result.stdout)["items"] if result.returncode == 0 else None
        except (ValueError, KeyError, TypeError):
            items = None
        if not isinstance(items, list):
            raise ClusterError("could not read the secret broker's namespace")
        return {(item.get("metadata") or {}).get("name"): item for item in items}

    def _trust_present(self):
        """Whether the pods' trust bundle is in the pods namespace."""
        selector = ",".join(f"{k}={v}" for k, v in COMPONENT_LABELS.items())
        result = self._kubectl("get", "configmap", "-l", selector, "-o", "json", namespace=self.pods_namespace)
        try:
            items = json.loads(result.stdout)["items"] if result.returncode == 0 else None
        except (ValueError, KeyError, TypeError):
            items = None
        if not isinstance(items, list):
            raise ClusterError("could not read the pods' trust bundle")
        return any((item.get("metadata") or {}).get("name") == TRUST_CONFIG_MAP for item in items)

    def _authorities(self, secret, hosts):
        """{host: (certificate, key)} for exactly `hosts`: each one's authority as the Secret has it, or a
        new one when it has none (or the Secret was lost). An authority in use never changes, so binding
        a host never breaks the others; one no longer bound is left out, and exists nowhere once the
        Secret is replaced."""
        data = (secret or {}).get("data") or {}
        authorities = {}
        for host in hosts:
            try:
                pair = tuple(base64.b64decode(data[f"{host}.{part}"], validate=True).decode() for part in ("crt", "key"))
            except (KeyError, ValueError, binascii.Error, UnicodeDecodeError):
                pair = None
            if pair is None:
                pair = make_authority(host, self.openssl, self.run)
                log.info("secret broker: made the authority of %s", host)
            authorities[host] = pair
        for gone in sorted({name.rsplit(".", 1)[0] for name in data} - set(hosts)):
            log.info("secret broker: removed the authority of %s", gone)
        return authorities

    def _save(self, obj, listed):
        """Write a Secret with create or replace, on stdin, when it differs from what the cluster has:
        never apply, which would copy what it holds into an annotation."""
        obj = _hashed(obj)
        name = obj["metadata"]["name"]
        current = listed.get(name)
        if current is not None and ((current.get("metadata") or {}).get("annotations") or {}).get(
                SPEC_HASH_ANNOTATION) == obj["metadata"]["annotations"][SPEC_HASH_ANNOTATION]:
            return
        result = self._kubectl("replace" if current is not None else "create", "-f", "-",
                               stdin=json.dumps(obj).encode())
        if result.returncode != 0:
            raise ClusterError(f"could not save {name}")  # kubectl's message could quote the object
        log.info("secret broker: saved %s", name)

    def _apply_public(self, objects):
        document = json.dumps({"apiVersion": "v1", "kind": "List", "items": objects}, sort_keys=True).encode()
        if not objects or document == self._last_applied:
            return
        result = self._kubectl("apply", "-f", "-", namespace=None, stdin=document)
        if result.returncode != 0:
            raise ClusterError("kubectl apply failed: " + result.stderr.decode("utf-8", "replace").strip()[-400:])
        self._last_applied = document

    def _clear(self, listed):
        """With no value applied, nothing of the broker holds anything (ADR 17 §10): its Secrets, the
        pods' trust bundle and the proxy's way to it go, the authorities' private halves with them."""
        present = [name for name in (VALUES_SECRET, AUTHORITIES_SECRET, PODS_SECRET) if name in listed]
        for name in present:
            self._delete("secret", name, BROKER_NAMESPACE)
        self._delete("configmap", TRUST_CONFIG_MAP, self.pods_namespace)
        self._delete("networkpolicy", PROXY_POLICY, EGRESS_NAMESPACE)
        if present:
            log.info("secret broker: no value applied any more, so it holds nothing")
        self._cleared = True

    def _delete(self, kind, name, namespace):
        result = self._kubectl("delete", kind, name, "--ignore-not-found", namespace=namespace)
        if result.returncode != 0:
            raise ClusterError(f"could not remove {name}")
