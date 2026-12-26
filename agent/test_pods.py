"""Tests for pods.py: the Kubernetes objects of a pod, and the reconcile loop against a fake kubectl.

Run: python3 -m unittest discover -s agent   (from the repository root)
"""
import base64
import copy
import json
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

import agent_actions
import mcp_relay
import git_access
import pods
import private_ai_agent as agent

ROOT = Path(__file__).resolve().parent.parent
EXAMPLE = json.loads((ROOT / "contract" / "workspace" / "valid" / "example.json").read_text())
CATALOG = json.loads((ROOT / "dashboard" / "lib" / "tool-catalog.data.json").read_text())


def pinned(catalog=CATALOG):
    """The catalog with a digest of this test's own for every image, so what CI last published
    cannot change what these tests render."""
    catalog = copy.deepcopy(catalog)
    for image in [catalog["base"], *catalog["tools"]]:
        image["digest"] = "sha256:" + "ab" * 32
    return catalog


def unpinned(catalog=CATALOG):
    """The catalog as it is for an image CI has not published yet: a tag, no digest."""
    catalog = copy.deepcopy(catalog)
    for image in [catalog["base"], *catalog["tools"]]:
        image.pop("digest", None)
    return catalog


def with_previous(catalog, alias):
    """The catalog with a previous version of a tool, as pod/bump.py keeps it (#357)."""
    tool = next(t for t in catalog["tools"] if t["alias"] == alias)
    catalog["tools"] = [t for t in catalog["tools"] if t.get("previousOf") != alias]
    catalog["tools"].append({**tool, "alias": f"{alias}-previous", "previousOf": alias, "version": "1.0.0",
                             "tag": "1.0.0-0123456789ab", "digest": "sha256:" + "cd" * 32})
    return catalog


def pod_and_role(pod_id):
    pod = next(p for p in EXAMPLE["pods"] if p["id"] == pod_id)
    role = next(r for r in EXAMPLE["roles"] if r["alias"] == pod["role"])
    return copy.deepcopy(pod), copy.deepcopy(role)


GIT_TOKEN = "f" * 64
ACTIONS_TOKEN = "e" * 64
MCP_RELAY_TOKEN = "f" * 64


def render(pod_id="alice-backend", catalog=None, proxy_env=(), role_changes=None, **changes):
    pod, role = pod_and_role(pod_id)
    pod.update(changes)
    role.update(role_changes or {})
    return pods.render_pod(pod, role, catalog or pinned(), "private-ai-pods", git_token=GIT_TOKEN,
                           actions_token=ACTIONS_TOKEN, mcp_relay_token=MCP_RELAY_TOKEN, proxy_env=proxy_env)


def by_kind(objects):
    return {o["kind"]: o for o in objects}


def config_maps(objects):
    return {o["metadata"]["name"]: o["data"] for o in objects if o["kind"] == "ConfigMap"}


class RenderPodTest(unittest.TestCase):
    def test_every_container_runs_without_root_capabilities_or_a_token(self):
        spec = by_kind(render())["Deployment"]["spec"]["template"]["spec"]
        self.assertIs(spec["automountServiceAccountToken"], False)
        self.assertIs(spec["enableServiceLinks"], False)
        self.assertEqual(spec["securityContext"]["runAsNonRoot"], True)
        self.assertEqual(spec["securityContext"]["runAsUser"], 1001)
        self.assertEqual(spec["securityContext"]["seccompProfile"], {"type": "RuntimeDefault"})
        containers = spec["initContainers"] + spec["containers"]
        for container in containers:
            context = container["securityContext"]
            self.assertIs(context["allowPrivilegeEscalation"], False, container["name"])
            self.assertEqual(context["capabilities"], {"drop": ["ALL"]}, container["name"])
        # The tool containers only copy into their volume; the developer's container runs sshd.
        for container in spec["initContainers"]:
            self.assertIs(container["securityContext"]["readOnlyRootFilesystem"], True)
        # The Secrets mounted are the pod's SSH host key, made by the reconciler, not here: it must
        # survive every apply; and its tokens for the agent actions collector and the MCP relay, files a
        # session cannot change. The pod's git relay token is read into its environment, never mounted.
        self.assertEqual([v["secret"]["secretName"] for v in spec["volumes"] if "secret" in v],
                         ["pod-alice-backend-host-key", "pod-alice-backend-actions", "pod-alice-backend-mcp"])
        self.assertFalse([v for v in spec["volumes"] if "projected" in v])

    def test_sshd_gets_the_host_key_from_its_secret_read_only(self):
        container = by_kind(render())["Deployment"]["spec"]["template"]["spec"]["containers"][0]
        self.assertIn({"name": "host-key", "mountPath": "/etc/pod-host-key", "readOnly": True},
                      container["volumeMounts"])

    def test_a_pod_is_a_deployment_with_its_keys_home_ssh_service_and_network_policy(self):
        objects = by_kind(render())
        self.assertEqual(sorted(objects), ["ConfigMap", "Deployment", "NetworkPolicy",
                                           "PersistentVolumeClaim", "Secret", "Service"])
        for obj in render():
            self.assertEqual(obj["metadata"]["namespace"], "private-ai-pods")
            self.assertEqual(obj["metadata"]["labels"], {"app.kubernetes.io/managed-by": "podded-agent",
                                                          "podded/pod-id": "alice-backend"})
        keys = config_maps(render())["pod-alice-backend-keys"]["authorized_keys"].splitlines()
        self.assertEqual(keys, pod_and_role("alice-backend")[0]["developerKeys"])
        self.assertEqual(objects["PersistentVolumeClaim"]["spec"]["accessModes"], ["ReadWriteOnce"])
        service = objects["Service"]["spec"]
        self.assertEqual((service["type"], service["externalTrafficPolicy"]), ("NodePort", "Local"))
        self.assertEqual(service["selector"], {"podded/pod-id": "alice-backend"})
        self.assertEqual(service["ports"], [{"name": "ssh", "port": 2222, "targetPort": "ssh"}])
        self.assertNotIn("nodePort", service["ports"][0])  # Kubernetes picks one, apply keeps it
        policy = objects["NetworkPolicy"]["spec"]
        self.assertEqual(policy["podSelector"], {"matchLabels": {"podded/pod-id": "alice-backend"}})
        self.assertEqual(policy["policyTypes"], ["Ingress", "Egress"])
        self.assertEqual(policy["ingress"], [{
            # From the developers' network, never from another pod (k3s pod network).
            "from": [{"ipBlock": {"cidr": "0.0.0.0/0", "except": ["10.42.0.0/16"]}}],
            "ports": [{"port": 2222, "protocol": "TCP"}]}])
        # Out: the git relay, the agent actions collector and the MCP relay only (added to the namespace's
        # default deny, which allows DNS).
        self.assertEqual(policy["egress"], [{
            "to": [{"namespaceSelector": {"matchLabels": {"kubernetes.io/metadata.name": "private-ai-git"}},
                    "podSelector": {"matchLabels": {"app": "git-relay"}}}],
            "ports": [{"port": 9419, "protocol": "TCP"}]}, {
            "to": [{"namespaceSelector": {"matchLabels": {"kubernetes.io/metadata.name": "private-ai-actions"}},
                    "podSelector": {"matchLabels": {"app": "agent-actions"}}}],
            "ports": [{"port": 4318, "protocol": "TCP"}]}, {
            "to": [{"namespaceSelector": {"matchLabels": {"kubernetes.io/metadata.name": "private-ai-mcp"}},
                    "podSelector": {"matchLabels": {"app": "mcp-relay"}}}],
            "ports": [{"port": 8000, "protocol": "TCP"}]}])

    def test_git_reaches_the_roles_repositories_through_the_relay_with_the_pods_token_only(self):
        objects = render()
        gitconfig = config_maps(objects)["pod-alice-backend-git"]["gitconfig"]
        self.assertEqual([line.strip() for line in gitconfig.splitlines() if not line.startswith("#")], [
            '[url "ssh://git-relay/github.com/acme/api.git"]', "insteadOf = https://github.com/acme/api.git",
            '[url "ssh://git-relay/github.com/acme/shared-lib"]', "insteadOf = https://github.com/acme/shared-lib",
        ])
        [secret] = [o for o in objects if o["kind"] == "Secret" and o["metadata"]["name"].endswith("-git")]
        self.assertEqual(secret["metadata"]["name"], "pod-alice-backend-git")
        self.assertEqual(secret["stringData"], {"token": GIT_TOKEN})
        container = by_kind(objects)["Deployment"]["spec"]["template"]["spec"]["containers"][0]
        self.assertIn({"name": "PODDED_POD_ID", "value": "alice-backend"}, container["env"])
        self.assertIn({"name": "GIT_RELAY_TOKEN", "valueFrom": {"secretKeyRef": {
            "name": "pod-alice-backend-git", "key": "token"}}}, container["env"])
        self.assertIn({"name": "git", "mountPath": "/etc/pod-git", "readOnly": True}, container["volumeMounts"])
        # Nothing else that could be a credential: no value but the pod's id and fixed settings.
        self.assertNotIn(GIT_TOKEN, json.dumps(by_kind(objects)["Deployment"]))

    def test_the_pod_carries_the_egress_proxy_environment(self):
        # ADR 6: the proxy is a pod's only way out, so what the agent gives here is what a pod can
        # reach. Rendered without it, a pod reaches nothing and says so only as ECONNREFUSED.
        env = agent.egress_proxy_env("alice-backend")
        container = by_kind(render(proxy_env=env))["Deployment"]["spec"]["template"]["spec"]["containers"][0]
        for entry in env:
            if entry["name"] not in ("NO_PROXY", "no_proxy"):  # which gains the collector (#316)
                self.assertIn(entry, container["env"])
        names = [entry["name"] for entry in container["env"]]
        self.assertIn("HTTPS_PROXY", names)
        # The token is defined before the URLs that expand $(EGRESS_PROXY_TOKEN) in their value.
        self.assertLess(names.index("EGRESS_PROXY_TOKEN"), names.index("HTTPS_PROXY"))

    def test_claude_code_sends_its_tool_calls_to_the_collector_with_the_pods_own_token(self):
        # #316, ADR 18: the base image's managed settings send the events; the pod's token is a file
        # mounted read-only, so a session cannot unset or change it, and the collector is reached
        # directly, never through the proxy.
        objects = render(proxy_env=agent.egress_proxy_env("alice-backend"))
        [secret] = [o for o in objects if o["kind"] == "Secret" and o["metadata"]["name"].endswith("-actions")]
        self.assertEqual(secret["metadata"]["name"], "pod-alice-backend-actions")
        self.assertEqual(secret["stringData"], {"token": ACTIONS_TOKEN})
        spec = by_kind(objects)["Deployment"]["spec"]["template"]["spec"]
        self.assertIn({"name": "actions", "secret": {"secretName": "pod-alice-backend-actions", "defaultMode": 0o440}},
                      spec["volumes"])
        container = spec["containers"][0]
        self.assertIn({"name": "actions", "mountPath": "/etc/pod-actions", "readOnly": True}, container["volumeMounts"])
        env = {e["name"]: e.get("value") for e in container["env"]}
        for name in ("NO_PROXY", "no_proxy"):
            self.assertTrue(env[name].startswith("localhost,127.0.0.1,agent-actions.private-ai-actions.svc.cluster.local"))
        self.assertNotIn(ACTIONS_TOKEN, json.dumps(by_kind(objects)["Deployment"]))

    def test_claude_code_reaches_the_mcp_relay_directly_with_the_pods_own_token(self):
        # #346, ADR 19: the base image's managed-mcp.json names the relay; the pod's token is a file mounted
        # read-only, which the helper sends, and the relay is reached directly, never through the proxy.
        objects = render(proxy_env=agent.egress_proxy_env("alice-backend"))
        [secret] = [o for o in objects if o["kind"] == "Secret" and o["metadata"]["name"].endswith("-mcp")]
        self.assertEqual(secret["metadata"]["name"], "pod-alice-backend-mcp")
        self.assertEqual(secret["stringData"], {"token": MCP_RELAY_TOKEN})
        spec = by_kind(objects)["Deployment"]["spec"]["template"]["spec"]
        self.assertIn({"name": "mcp", "secret": {"secretName": "pod-alice-backend-mcp", "defaultMode": 0o440}},
                      spec["volumes"])
        container = spec["containers"][0]
        self.assertIn({"name": "mcp", "mountPath": "/etc/pod-mcp", "readOnly": True}, container["volumeMounts"])
        env = {e["name"]: e.get("value") for e in container["env"]}
        for name in ("NO_PROXY", "no_proxy"):
            self.assertEqual(env[name], "localhost,127.0.0.1,agent-actions.private-ai-actions.svc.cluster.local,"
                                        "mcp-relay.private-ai-mcp.svc.cluster.local")
        self.assertNotIn(MCP_RELAY_TOKEN, json.dumps(by_kind(objects)["Deployment"]))

    def test_a_role_without_repositories_gives_git_nothing_to_rewrite(self):
        gitconfig = config_maps(render("bob-data"))["pod-bob-data-git"]["gitconfig"]
        self.assertNotIn("[url", gitconfig)

    def test_the_pod_is_ready_only_once_ssh_answers_and_cannot_take_the_whole_machine(self):
        container = by_kind(render())["Deployment"]["spec"]["template"]["spec"]["containers"][0]
        self.assertEqual(container["readinessProbe"]["tcpSocket"], {"port": "ssh"})
        self.assertEqual(container["resources"], {"requests": {"cpu": "250m", "memory": "512Mi"},
                                                  "limits": {"cpu": "3", "memory": "4Gi"}})

    def test_the_memory_limit_is_the_role_s_and_the_request_stays_low(self):
        objects = render(role_changes={"resources": {"memory": "16Gi"}})
        container = by_kind(objects)["Deployment"]["spec"]["template"]["spec"]["containers"][0]
        # Only the limit follows the role (#225): most pods idle, so the machine keeps fitting many.
        self.assertEqual(container["resources"], {"requests": {"cpu": "250m", "memory": "512Mi"},
                                                  "limits": {"cpu": "3", "memory": "16Gi"}})
        self.assertEqual(pods.RESOURCES["limits"]["memory"], "4Gi")  # untouched for the next pod

    def test_the_tools_are_init_containers_in_order_from_the_pod_or_else_its_role(self):
        def tools(pod_id, **changes):
            spec = by_kind(render(pod_id, **changes))["Deployment"]["spec"]["template"]["spec"]
            return [c["name"] for c in spec["initContainers"]]
        self.assertEqual(tools("alice-backend"), ["tool-claude-code", "tool-node"])  # the role's
        self.assertEqual(tools("bob-data"), ["tool-python", "tool-claude-code"])     # the pod's own
        self.assertEqual(tools("alice-backend", tools=[]), [])
        node = by_kind(render())["Deployment"]["spec"]["template"]["spec"]["initContainers"][1]
        self.assertEqual(node["image"], "ghcr.io/jeremy-marcillaud/ai-setup-vm/pod-tool-node:"
                         + next(t["tag"] for t in CATALOG["tools"] if t["alias"] == "node")
                         + "@sha256:" + "ab" * 32)

    def test_a_role_may_step_back_to_a_tool_s_previous_version_but_not_have_both(self):
        catalog = with_previous(pinned(), "claude-code")
        spec = by_kind(render(catalog=catalog, tools=["claude-code-previous", "node"]))["Deployment"]["spec"]["template"]["spec"]
        self.assertEqual([c["name"] for c in spec["initContainers"]], ["tool-claude-code-previous", "tool-node"])
        self.assertEqual(spec["initContainers"][0]["image"],
                         "ghcr.io/jeremy-marcillaud/ai-setup-vm/pod-tool-claude-code:1.0.0-0123456789ab@sha256:" + "cd" * 32)
        # Both would install the same commands, and the second init container would fail.
        with self.assertRaisesRegex(pods.RenderError, "two versions of claude-code"):
            render(catalog=catalog, tools=["claude-code", "claude-code-previous"])

    def test_a_stopped_pod_keeps_everything_but_runs_nothing(self):
        stopped = by_kind(render(state="stopped"))
        self.assertEqual(stopped["Deployment"]["spec"]["replicas"], 0)
        self.assertEqual(by_kind(render())["Deployment"]["spec"]["replicas"], 1)
        self.assertIn("PersistentVolumeClaim", stopped)

    def test_a_gvisor_role_asks_for_the_gvisor_runtime(self):
        def runtime(pod_id):
            return by_kind(render(pod_id))["Deployment"]["spec"]["template"]["spec"].get("runtimeClassName")
        self.assertEqual(runtime("alice-backend"), "gvisor")
        self.assertIsNone(runtime("bob-data"))

    def test_a_pod_never_runs_an_unpinned_or_unknown_image(self):
        with self.assertRaisesRegex(pods.RenderError, "The image pod-tool-claude-code is not published"):
            render(catalog=unpinned())
        with self.assertRaisesRegex(pods.RenderError, "The tool rust is not in the tool catalog"):
            render(tools=["rust"])
        broken = pinned()
        del broken["tools"][0]["tag"]
        with self.assertRaisesRegex(pods.RenderError, "The tool catalog is malformed"):
            render(catalog=broken)

    def test_the_machine_may_allow_unpinned_images_for_testing(self):
        pod, role = pod_and_role("alice-backend")
        objects = pods.render_pod(pod, role, unpinned(), "private-ai-pods", allow_unpinned=True,
                                  git_token=GIT_TOKEN, actions_token=ACTIONS_TOKEN, mcp_relay_token=MCP_RELAY_TOKEN)
        image = by_kind(objects)["Deployment"]["spec"]["template"]["spec"]["containers"][0]["image"]
        self.assertEqual(image, f"ghcr.io/jeremy-marcillaud/ai-setup-vm/pod-base:{CATALOG['base']['tag']}")

    def test_a_published_image_keeps_its_digest_even_where_unpinned_ones_are_allowed(self):
        pod, role = pod_and_role("alice-backend")
        # The test's own digests (pinned()), not the committed catalog's: an image that was just
        # changed has none until CI publishes it, and this is about what a published one does.
        catalog = pinned()
        objects = pods.render_pod(pod, role, catalog, "private-ai-pods", allow_unpinned=True,
                                  git_token=GIT_TOKEN, actions_token=ACTIONS_TOKEN, mcp_relay_token=MCP_RELAY_TOKEN)
        image = by_kind(objects)["Deployment"]["spec"]["template"]["spec"]["containers"][0]["image"]
        self.assertEqual(image, "ghcr.io/jeremy-marcillaud/ai-setup-vm/pod-base:"
                                f"{catalog['base']['tag']}@{catalog['base']['digest']}")


FAKE_KUBECTL = Path(__file__).resolve().parent / "tests" / "fake-kubectl"
POD_KEY = b"k" * 32


class OpenCodeTest(unittest.TestCase):
    """OpenCode pointed at the model gateway (#258): only in a pod that has the tool, and only with a
    gateway."""

    GATEWAY = json.loads((ROOT / "contract" / "workspace" / "valid" / "gateway.json").read_text())["gateway"]

    def render(self, tools, gateway=GATEWAY):
        pod, role = pod_and_role("alice-backend")
        pod["tools"] = tools
        return pods.render_pod(pod, role, with_previous(pinned(), "opencode"), "private-ai-pods", git_token=GIT_TOKEN,
                               actions_token=ACTIONS_TOKEN, mcp_relay_token=MCP_RELAY_TOKEN, gateway=gateway, gateway_key="sk-podded-" + "0" * 64 if gateway else None)

    def container(self, objects):
        return by_kind(objects)["Deployment"]["spec"]["template"]["spec"]

    def test_opencode_reads_the_agent_s_configuration_read_only_from_its_own_configmap(self):
        objects = self.render(["opencode"])
        self.assertIn("opencode.json", config_maps(objects)["pod-alice-backend-opencode"])
        spec = self.container(objects)
        container = spec["containers"][0]
        env = {entry["name"]: entry.get("value") for entry in container["env"]}
        self.assertEqual(env["OPENCODE_CONFIG"], "/etc/pod-opencode/opencode.json")
        # The configuration declares the gateway's models: nothing to fetch from models.opencode.ai,
        # which the egress proxy would refuse anyway.
        self.assertEqual(env["OPENCODE_DISABLE_MODELS_FETCH"], "1")
        mounts = {mount["mountPath"]: mount for mount in container["volumeMounts"]}
        self.assertEqual(mounts["/etc/pod-opencode"], {"name": "opencode", "mountPath": "/etc/pod-opencode",
                                                       "readOnly": True})
        volumes = {volume["name"]: volume for volume in spec["volumes"]}
        self.assertEqual(volumes["opencode"], {"name": "opencode",
                                               "configMap": {"name": "pod-alice-backend-opencode"}})

    def test_the_previous_opencode_is_configured_the_same(self):
        objects = self.render(["opencode-previous"])
        self.assertIn("opencode.json", config_maps(objects)["pod-alice-backend-opencode"])
        self.assertIn("OPENCODE_CONFIG", json.dumps(self.container(objects)))

    def test_a_pod_without_opencode_hears_nothing_of_it(self):
        objects = self.render(["claude-code", "codex"])
        self.assertNotIn("pod-alice-backend-opencode", config_maps(objects))
        self.assertNotIn("opencode", json.dumps(self.container(objects)))

    def test_without_a_gateway_opencode_is_installed_but_not_configured(self):
        objects = self.render(["opencode"], gateway=None)
        self.assertNotIn("pod-alice-backend-opencode", config_maps(objects))
        self.assertNotIn("OPENCODE_CONFIG", json.dumps(self.container(objects)))
        self.assertEqual([c["name"] for c in self.container(objects)["initContainers"]], ["tool-opencode"])


class ReconcileTest(unittest.TestCase):
    """The reconcile loop against a fake kubectl whose cluster is a folder (tests/fake-kubectl)."""

    def setUp(self):
        self.kube = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.kube)
        os.environ["FAKE_KUBE"] = str(self.kube)
        self.addCleanup(os.environ.pop, "FAKE_KUBE")
        self.reconciler = pods.Reconciler(str(FAKE_KUBECTL), "private-ai-pods")
        self.settings = copy.deepcopy(EXAMPLE)

    def reconcile(self, catalog=None):
        return self.reconciler.reconcile(self.settings, catalog or pinned(), pod_key=POD_KEY,
                                         proxy_env=agent.egress_proxy_env)

    def calls(self):
        log = self.kube / "calls.log"
        lines = log.read_text().splitlines() if log.exists() else []
        log.unlink(missing_ok=True)
        return lines

    def objects(self, pod_id=None):
        objects = json.loads((self.kube / "objects.json").read_text())
        return sorted(f"{o['kind']}/{o['metadata']['name']}" for o in objects
                      if pod_id in (None, o["metadata"]["labels"]["podded/pod-id"]))

    def host_key(self, pod_id):
        """The public host key line in the pod's Secret."""
        objects = json.loads((self.kube / "objects.json").read_text())
        secret = next(o for o in objects if o["kind"] == "Secret"
                      and o["metadata"]["name"] == f"pod-{pod_id}-host-key")
        return base64.b64decode(secret["data"]["ssh_host_ed25519_key.pub"]).decode()

    def private_host_key(self, pod_id):
        objects = json.loads((self.kube / "objects.json").read_text())
        secret = next(o for o in objects if o["kind"] == "Secret"
                      and o["metadata"]["name"] == f"pod-{pod_id}-host-key")
        return base64.b64decode(secret["data"]["ssh_host_ed25519_key"])

    def set_status(self, **status):
        (self.kube / "status.json").write_text(json.dumps({k.replace("_", "-"): v for k, v in status.items()}))

    def test_creates_every_pod_and_reports_it(self):
        statuses = self.reconcile()
        self.assertEqual(self.objects("alice-backend"), [
            "ConfigMap/pod-alice-backend-git", "ConfigMap/pod-alice-backend-keys", "Deployment/pod-alice-backend",
            "NetworkPolicy/pod-alice-backend", "PersistentVolumeClaim/pod-alice-backend-home",
            "Secret/pod-alice-backend-actions", "Secret/pod-alice-backend-git", "Secret/pod-alice-backend-host-key",
            "Secret/pod-alice-backend-mcp", "Service/pod-alice-backend"])
        self.assertEqual(len(self.objects("bob-data")), 10)
        # Kubernetes has not given the SSH ports yet: read on the next call.
        self.assertEqual(statuses, [{"id": "alice-backend", "state": "creating", "reason": None, "ssh": None},
                                    {"id": "bob-data", "state": "stopped", "reason": None, "ssh": None}])

    def test_each_pod_gets_its_own_host_key_once_and_keeps_it(self):
        self.reconcile()
        alice, bob = self.host_key("alice-backend"), self.host_key("bob-data")
        self.assertTrue(alice.startswith("ssh-ed25519 "))
        self.assertNotEqual(alice, bob)
        # The private key is a real OpenSSH key whose public half is the one in the Secret.
        with tempfile.NamedTemporaryFile() as handle:
            handle.write(self.private_host_key("alice-backend"))
            handle.flush()
            public = subprocess.run(["ssh-keygen", "-y", "-f", handle.name], capture_output=True,
                                    text=True, check=True).stdout
        self.assertEqual(public.split()[:2], alice.split()[:2])
        # Changing the pod applies it again, and the key stays.
        self.settings["pods"][0]["developerKeys"] = self.settings["pods"][0]["developerKeys"][:1]
        self.reconcile()
        self.reconcile()
        self.assertEqual(self.host_key("alice-backend"), alice)

    def test_a_remade_host_key_restarts_the_pod_so_it_serves_the_key_reported(self):
        def template():
            objects = json.loads((self.kube / "objects.json").read_text())
            return next(o for o in objects if o["kind"] == "Deployment"
                        and o["metadata"]["name"] == "pod-alice-backend")["spec"]["template"]

        self.reconcile()
        old_key, old_template = self.host_key("alice-backend"), template()
        objects = json.loads((self.kube / "objects.json").read_text())
        (self.kube / "objects.json").write_text(json.dumps(  # someone deleted the Secret by hand
            [o for o in objects if o["metadata"]["name"] != "pod-alice-backend-host-key"]))
        self.reconcile()
        self.assertNotEqual(self.host_key("alice-backend"), old_key)
        # The pod template changes too (an apply of the same one changes nothing), so Kubernetes
        # replaces the running pod, which still has the old key.
        self.assertNotEqual(template(), old_template)
        self.calls()
        self.reconcile()
        self.assertEqual(self.calls(), [])

    def test_each_pod_reports_its_ssh_port_and_host_key_fingerprint(self):
        self.reconcile()
        statuses = self.reconcile()
        fingerprint = subprocess.run(["ssh-keygen", "-l", "-f", "-"], input=self.host_key("alice-backend"),
                                     capture_output=True, text=True, check=True).stdout.split()[1]
        self.assertRegex(fingerprint, r"^SHA256:[A-Za-z0-9+/]{43}$")
        self.assertEqual(statuses[0]["ssh"], {"port": 30100, "fingerprint": fingerprint})
        self.assertEqual(statuses[1]["ssh"]["port"], 30101)

    def test_a_host_key_that_cannot_be_made_fails_the_pod_and_applies_nothing(self):
        self.reconciler = pods.Reconciler(str(FAKE_KUBECTL), "private-ai-pods", keygen="/nonexistent/ssh-keygen")
        statuses = self.reconcile()
        self.assertEqual(statuses[0], {"id": "alice-backend", "state": "failed", "ssh": None,
                                       "reason": "The pod's SSH host key could not be made."})
        self.assertFalse((self.kube / "objects.json").exists())

    def test_running_twice_changes_nothing(self):
        self.reconcile()
        self.calls()
        self.reconcile()
        self.assertEqual(self.calls(), [])

    def test_a_changed_pod_is_applied_again_and_the_others_are_left_alone(self):
        self.reconcile()
        self.calls()
        self.settings["pods"][0]["developerKeys"] = self.settings["pods"][0]["developerKeys"][:1]
        self.reconcile()
        calls = self.calls()
        self.assertIn("apply ConfigMap/pod-alice-backend-keys", calls)
        self.assertFalse([c for c in calls if "bob-data" in c])

    def test_a_role_s_new_memory_limit_restarts_its_pods_only(self):
        self.settings["pods"][1]["state"] = "running"
        self.reconcile()
        self.calls()
        self.settings["roles"][0]["resources"] = {"memory": "8Gi"}
        self.reconcile()
        calls = self.calls()
        self.assertIn("apply Deployment/pod-alice-backend", calls)
        self.assertFalse([c for c in calls if "bob-data" in c])  # another role's pod, running too

    def test_deleting_one_pod_removes_all_of_it_and_leaves_the_other_untouched(self):
        self.reconcile()
        self.calls()
        bob = self.objects("bob-data")
        self.settings["pods"] = [p for p in self.settings["pods"] if p["id"] != "alice-backend"]
        statuses = self.reconcile()
        self.assertEqual(self.calls(), ["delete app.kubernetes.io/managed-by=podded-agent,podded/pod-id=alice-backend"])
        self.assertEqual(self.objects("alice-backend"), [])  # its home too
        self.assertEqual(self.objects("bob-data"), bob)
        self.assertEqual([s["id"] for s in statuses], ["bob-data"])

    def test_a_home_still_being_deleted_is_not_deleted_again(self):
        self.reconcile()
        objects = json.loads((self.kube / "objects.json").read_text())
        home = next(o for o in objects if o["kind"] == "PersistentVolumeClaim" and "alice" in o["metadata"]["name"])
        home["metadata"]["deletionTimestamp"] = "2026-11-16T12:00:00Z"  # held by its finalizer
        (self.kube / "objects.json").write_text(json.dumps(
            [o for o in objects if "alice" not in o["metadata"]["name"]] + [home]))
        self.settings["pods"] = self.settings["pods"][1:]
        self.calls()
        self.reconcile()
        self.assertEqual(self.calls(), [])

    def test_each_pod_gets_its_own_relay_token_from_the_pod_key(self):
        self.reconcile()
        objects = json.loads((self.kube / "objects.json").read_text())
        tokens = {o["metadata"]["name"]: o["stringData"]["token"] for o in objects
                  if o["kind"] == "Secret" and o["metadata"]["name"].endswith("-git")}
        self.assertEqual(tokens, {"pod-alice-backend-git": git_access.pod_token(POD_KEY, "alice-backend"),
                                  "pod-bob-data-git": git_access.pod_token(POD_KEY, "bob-data")})
        self.assertNotEqual(tokens["pod-alice-backend-git"], tokens["pod-bob-data-git"])

    def test_each_pod_gets_its_own_agent_actions_token_from_the_pod_key(self):
        self.reconcile()
        objects = json.loads((self.kube / "objects.json").read_text())
        tokens = {o["metadata"]["name"]: o["stringData"]["token"] for o in objects
                  if o["kind"] == "Secret" and o["metadata"]["name"].endswith("-actions")}
        self.assertEqual(tokens, {"pod-alice-backend-actions": agent_actions.pod_token(POD_KEY, "alice-backend"),
                                  "pod-bob-data-actions": agent_actions.pod_token(POD_KEY, "bob-data")})

    def test_each_pod_gets_its_own_mcp_relay_token_from_the_pod_key(self):
        self.reconcile()
        objects = json.loads((self.kube / "objects.json").read_text())
        tokens = {o["metadata"]["name"]: o["stringData"]["token"] for o in objects
                  if o["kind"] == "Secret" and o["metadata"]["name"].endswith("-mcp")}
        self.assertEqual(tokens, {"pod-alice-backend-mcp": mcp_relay.pod_token(POD_KEY, "alice-backend"),
                                  "pod-bob-data-mcp": mcp_relay.pod_token(POD_KEY, "bob-data")})

    def test_stopping_a_pod_keeps_its_home(self):
        self.reconcile()
        self.settings["pods"][0]["state"] = "stopped"
        statuses = self.reconcile()
        self.assertIn("PersistentVolumeClaim/pod-alice-backend-home", self.objects("alice-backend"))
        self.assertEqual(statuses[0]["state"], "stopped")

    def test_a_pod_is_ready_once_kubernetes_says_it_is_available(self):
        self.reconcile()
        self.set_status(alice_backend={"available": True})
        self.assertEqual(self.reconcile()[0]["state"], "ready")

    def test_a_pod_that_cannot_start_is_failed_with_a_short_reason(self):
        self.reconcile()
        for status, reason in [({"waiting": "ImagePullBackOff"}, "An image could not be pulled."),
                               ({"waiting": "CrashLoopBackOff"}, "The pod keeps stopping (crash loop)."),
                               ({"replica_failure": True}, "Kubernetes refused to create the pod."),
                               ({"waiting": "ContainerCreating"}, None)]:
            self.set_status(alice_backend=status)
            status = self.reconcile()[0]
            self.assertEqual((status["state"], status["reason"]), ("failed" if reason else "creating", reason))

    def test_a_pod_that_cannot_be_generated_fails_and_the_others_still_apply(self):
        self.settings["pods"][1]["tools"] = ["rust"]
        statuses = self.reconcile()
        self.assertEqual(statuses[1], {"id": "bob-data", "state": "failed", "ssh": None,
                                       "reason": "The tool rust is not in the tool catalog."})
        self.assertEqual(self.objects("bob-data"), [])
        self.assertEqual(len(self.objects("alice-backend")), 10)

    def test_a_refused_apply_fails_that_pod_and_is_tried_again_next_time(self):
        (self.kube / "refuse").write_text("alice-backend\n")
        statuses = self.reconcile()
        self.assertEqual(statuses[0], {"id": "alice-backend", "state": "failed", "ssh": None,
                                       "reason": "Kubernetes refused the pod's objects."})
        self.assertEqual(statuses[1]["state"], "stopped")
        (self.kube / "refuse").unlink()
        self.assertEqual(self.reconcile()[0]["state"], "creating")

    def test_an_unreachable_cluster_changes_nothing_and_says_so(self):
        self.reconcile()
        self.calls()
        (self.kube / "down").touch()
        self.settings["pods"] = []
        with self.assertRaises(pods.KubectlError):
            self.reconcile()
        (self.kube / "down").unlink()
        self.assertEqual(len(self.objects()), 20)


if __name__ == "__main__":
    unittest.main()
