"""Tests for previews.py: the objects of each preview, and the reconcile loop against a fake kubectl
(tests/fake-kubectl), as for pods (test_pods.py).

Run: python3 -m unittest discover -s agent   (from the repository root)
"""
import copy
import importlib.util
import json
import os
import shutil
import tempfile
import unittest
from pathlib import Path

import git_access
import previews
import private_ai_agent as agent

ROOT = Path(__file__).resolve().parent.parent
SETTINGS = json.loads((ROOT / "contract" / "workspace" / "valid" / "previews.json").read_text())
WANTED = json.loads((ROOT / "contract" / "api" / "previews-response.json").read_text())["previews"]
CATALOG = json.loads((ROOT / "dashboard" / "lib" / "tool-catalog.data.json").read_text())
FAKE_KUBECTL = Path(__file__).resolve().parent / "tests" / "fake-kubectl"
POD_KEY = b"k" * 32
API, WEB = WANTED  # pv3k9q2m7x0a (role backend), pv0b1c2d3e4f (role web, gVisor)


def pinned():
    catalog = copy.deepcopy(CATALOG)
    for image in [catalog["base"], catalog["previewLogs"], *catalog["tools"]]:
        image["digest"] = "sha256:" + "ab" * 32
    return catalog


def checkout_done(port=3000, postgres=True, steps=3):
    """A preview pod whose checkout finished and whose app is still starting."""
    return {"initContainerStatuses": [
                {"name": "tool-node", "state": {"terminated": {"exitCode": 0}}},
                {"name": "checkout", "state": {"terminated": {"exitCode": 0, "message": json.dumps(
                    {"port": port, "postgres": postgres, "steps": steps})}}}],
            "containerStatuses": [{"name": "app", "state": {"running": {}}},
                                  {"name": "logs", "state": {"running": {}}}]}


class ReconcileTestCase(unittest.TestCase):
    def setUp(self):
        self.kube = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.kube)
        os.environ["FAKE_KUBE"] = str(self.kube)
        self.addCleanup(os.environ.pop, "FAKE_KUBE")
        self.reconciler = previews.Reconciler(str(FAKE_KUBECTL), "private-ai-previews")
        self.settings = copy.deepcopy(SETTINGS)
        self.wanted = copy.deepcopy(WANTED)
        self.tunnel_token()

    def tunnel_token(self):
        """The tunnel's Secret, as `tunnel set-token` makes it."""
        self.add_objects({"apiVersion": "v1", "kind": "Secret", "metadata": {
            "name": "cloudflare-tunnel", "namespace": "private-ai-tunnel", "resourceVersion": "1",
            "labels": {"podded/component": "tunnel"}}, "data": {"token": "dG9rZW4="}})

    def add_objects(self, *objects):
        path = self.kube / "objects.json"
        existing = json.loads(path.read_text()) if path.exists() else []
        path.write_text(json.dumps(existing + list(objects)))

    def reconcile(self, wanted=None, catalog=None, **kwargs):
        return self.reconciler.reconcile(self.wanted if wanted is None else wanted, self.settings,
                                         catalog or pinned(), pod_key=POD_KEY,
                                         proxy_env=agent.egress_proxy_env,
                                         proxy_token=lambda identity: agent._pod_token(POD_KEY, identity),
                                         **kwargs)

    def set_status(self, **by_id):
        (self.kube / "status.json").write_text(json.dumps(by_id))

    def calls(self):
        log = self.kube / "calls.log"
        lines = log.read_text().splitlines() if log.exists() else []
        log.unlink(missing_ok=True)
        return lines

    def cluster(self, preview_id=None):
        objects = json.loads((self.kube / "objects.json").read_text())
        return sorted(f"{o['kind']}/{o['metadata']['name']}" for o in objects
                      if "podded/preview-id" in o["metadata"].get("labels", {})
                      and preview_id in (None, o["metadata"]["labels"]["podded/preview-id"]))

    def find(self, kind, name):
        objects = json.loads((self.kube / "objects.json").read_text())
        return next((o for o in objects if o["kind"] == kind and o["metadata"]["name"] == name), None)


class CreateTest(ReconcileTestCase):
    def test_a_wanted_preview_gets_everything_but_its_service_and_is_starting(self):
        statuses = self.reconcile()
        self.assertEqual(self.cluster(API["id"]), [
            "ConfigMap/preview-pv3k9q2m7x0a-git", "Deployment/preview-pv3k9q2m7x0a",
            "NetworkPolicy/preview-pv3k9q2m7x0a", "Secret/preview-pv3k9q2m7x0a-git",
            "Secret/preview-pv3k9q2m7x0a-proxy"])
        self.assertEqual(statuses[0], {"id": API["id"], "generation": 3, "state": "starting", "reason": None})

    def test_only_one_preview_starts_at_a_time(self):
        statuses = self.reconcile()
        self.assertEqual(self.cluster(WEB["id"]), [])  # waits for its turn
        self.assertEqual(statuses[1], {"id": WEB["id"], "generation": 1, "state": "starting", "reason": None})
        self.reconcile()
        self.assertEqual(self.cluster(WEB["id"]), [])
        # The first one is ready: the second one starts.
        self.set_status(**{API["id"]: {"pod": {**checkout_done(), "conditions": [{"type": "Ready", "status": "True"}]}}})
        statuses = self.reconcile()
        self.assertEqual(statuses[0]["state"], "running")
        self.assertEqual(len(self.cluster(WEB["id"])), 5)

    def test_a_failed_preview_gives_its_turn(self):
        self.reconcile()
        self.set_status(**{API["id"]: {"pod": {"initContainerStatuses": [{"name": "checkout", "state": {
            "terminated": {"exitCode": 1, "message": '{"reason": "no_config"}'}}}]}}})
        statuses = self.reconcile()
        self.assertEqual(statuses[0], {"id": API["id"], "generation": 3, "state": "failed", "reason": "no_config"})
        self.assertEqual(len(self.cluster(WEB["id"])), 5)

    def test_applying_the_same_list_again_changes_nothing(self):
        self.reconcile()
        self.calls()
        self.reconcile()
        self.assertEqual(self.calls(), [])


class TwoPhasesTest(ReconcileTestCase):
    def test_once_checkout_has_read_the_port_the_service_policy_and_routes_follow(self):
        self.reconcile([API])
        self.assertIsNone(self.find("ConfigMap", "preview-routes"))  # nothing to route yet, nothing written
        policy = self.find("NetworkPolicy", "preview-pv3k9q2m7x0a")["spec"]
        self.assertEqual(policy["ingress"][0]["ports"], [{"protocol": "TCP", "port": 8081}])
        self.set_status(**{API["id"]: {"pod": checkout_done(port=4000, postgres=False, steps=2)}})
        statuses = self.reconcile([API])
        self.assertEqual(statuses, [{"id": API["id"], "generation": 3, "state": "starting", "reason": None,
                                     "config": {"port": 4000, "postgres": False, "steps": 2}}])
        service = self.find("Service", "preview-pv3k9q2m7x0a")["spec"]
        self.assertEqual(service["type"], "ClusterIP")
        self.assertEqual(service["selector"], {"podded/preview-id": API["id"]})
        self.assertEqual(service["ports"], [{"name": "app", "port": 4000, "targetPort": 4000},
                                            {"name": "logs", "port": 8081, "targetPort": "logs"}])
        policy = self.find("NetworkPolicy", "preview-pv3k9q2m7x0a")["spec"]
        self.assertEqual(policy["ingress"][0]["ports"], [{"protocol": "TCP", "port": 4000},
                                                         {"protocol": "TCP", "port": 8081}])
        routes = self.find("ConfigMap", "preview-routes")
        self.assertEqual(routes["metadata"]["namespace"], "private-ai-tunnel")
        self.assertEqual(routes["data"]["routes.yaml"], """\
# The previews' routes: generated by the agent, do not edit.
http:
  routers:
    pv3k9q2m7x0a:
      entryPoints: [web]
      rule: "Host(`pr-42-api.acme-previews.com`)"
      service: pv3k9q2m7x0a
    pv3k9q2m7x0a-logs:
      entryPoints: [web]
      rule: "Host(`logs-pr-42-api.acme-previews.com`)"
      service: pv3k9q2m7x0a-logs
  services:
    pv3k9q2m7x0a:
      loadBalancer:
        servers:
          - url: "http://preview-pv3k9q2m7x0a.private-ai-previews.svc.cluster.local:4000"
    pv3k9q2m7x0a-logs:
      loadBalancer:
        servers:
          - url: "http://preview-pv3k9q2m7x0a.private-ai-previews.svc.cluster.local:8081"
""")
        # The Deployment was not touched: the pod is not replaced by the second phase.
        self.assertNotIn("apply Deployment/preview-pv3k9q2m7x0a", self.calls()[-3:])

    def test_the_config_outlives_the_pod_that_read_it(self):
        self.reconcile([API])
        self.set_status(**{API["id"]: {"pod": checkout_done()}})
        self.reconcile([API])
        self.set_status()  # the pod is gone, being replaced
        self.calls()
        statuses = self.reconcile([API])
        self.assertEqual(statuses[0]["config"], {"port": 3000, "postgres": True, "steps": 3})
        self.assertEqual(self.calls(), [])


class NewGenerationTest(ReconcileTestCase):
    def test_a_push_replaces_the_pod_and_reports_the_new_generation(self):
        self.reconcile([API])
        self.set_status(**{API["id"]: {"pod": {**checkout_done(), "conditions": [{"type": "Ready", "status": "True"}]}}})
        self.assertEqual(self.reconcile([API])[0]["state"], "running")
        pushed = {**API, "sha": "a" * 40, "generation": 4}
        self.calls()
        statuses = self.reconcile([pushed])
        self.assertIn("apply Deployment/preview-pv3k9q2m7x0a", self.calls())
        template = self.find("Deployment", "preview-pv3k9q2m7x0a")["spec"]["template"]
        self.assertEqual(template["metadata"]["annotations"], {"podded/generation": "4", "podded/sha": "a" * 40})
        self.assertEqual(statuses, [{"id": API["id"], "generation": 4, "state": "starting", "reason": None}])

    def test_a_pod_of_an_older_generation_says_nothing_about_the_new_one(self):
        self.reconcile([API])
        old = {**checkout_done(), "conditions": [{"type": "Ready", "status": "True"}]}
        self.set_status(**{API["id"]: {"pod": old}})
        pushed = {**API, "sha": "a" * 40, "generation": 4}
        self.reconcile([pushed])
        objects = json.loads((self.kube / "objects.json").read_text())
        deployment = next(o for o in objects if o["kind"] == "Deployment")
        # The fake shows the pod with the template's annotations: make it the old one's, ready and with
        # its config, as a pod being replaced is.
        deployment["spec"]["template"]["metadata"]["annotations"] = {"podded/generation": "3", "podded/sha": API["sha"]}
        (self.kube / "objects.json").write_text(json.dumps(objects))
        self.assertEqual(self.reconcile([pushed]), [{"id": API["id"], "generation": 4, "state": "starting",
                                                     "reason": None}])


class RemovalTest(ReconcileTestCase):
    def test_a_preview_no_longer_wanted_is_deleted_by_label_and_its_route_goes(self):
        self.reconcile([API])
        self.set_status(**{API["id"]: {"pod": checkout_done()}})
        self.reconcile([API])
        self.calls()
        self.assertEqual(self.reconcile([]), [])
        self.assertEqual(self.cluster(), [])
        self.assertEqual(self.calls(), ["apply ConfigMap/preview-routes",
                                        "delete app.kubernetes.io/managed-by=podded-agent,podded/preview-id=pv3k9q2m7x0a"])
        self.assertNotIn("pv3k9q2m7x0a", self.find("ConfigMap", "preview-routes")["data"]["routes.yaml"])

    def test_delete_gone_false_leaves_them(self):
        self.reconcile([API])
        self.reconcile([], delete_gone=False)
        self.assertEqual(len(self.cluster(API["id"])), 5)


def terminated(name, message, exit_code=1, reason="Error", key="state"):
    return {"name": name, key: {"terminated": {"exitCode": exit_code, "reason": reason, "message": message}}}


class ReasonsTest(ReconcileTestCase):
    def state_with(self, pod):
        self.reconcile([API])
        self.set_status(**{API["id"]: {"pod": pod}})
        status = self.reconcile([API])[0]
        return status["state"], status["reason"], status.get("step")

    def test_checkout_reasons_are_reported(self):
        for reason in ("no_config", "invalid_config", "clone_failed", "not_in_role"):
            with self.subTest(reason=reason):
                pod = {"initContainerStatuses": [terminated("checkout", json.dumps({"reason": reason}))]}
                self.assertEqual(self.state_with(pod), ("failed", reason, None))

    def test_app_reasons_are_reported_with_the_step_and_the_config(self):
        pod = checkout_done()
        pod["containerStatuses"] = [terminated("app", '{"reason": "setup_failed", "step": 2}', key="lastState")]
        self.assertEqual(self.state_with(pod), ("failed", "setup_failed", 2))
        self.assertEqual(self.reconcile([API])[0]["config"], {"port": 3000, "postgres": True, "steps": 3})
        for reason in ("tool_missing", "start_failed", "healthcheck_failed", "unknown"):
            with self.subTest(reason=reason):
                pod["containerStatuses"] = [terminated("app", json.dumps({"reason": reason}))]
                self.assertEqual(self.state_with(pod), ("failed", reason, None))

    def test_anything_else_a_preview_writes_is_unknown(self):
        for container, message in (
                ("checkout", "LEAK: the client's code"), ("checkout", '{"reason": "setup_failed"}'),
                ("checkout", '{"reason": "no_config", "detail": "LEAK"}'), ("app", '{"reason": "no_config"}'),
                ("app", '{"reason": "setup_failed", "step": 21}'), ("app", '{"reason": "setup_failed"}'),
                ("app", '{"reason": "start_failed", "step": 1}'), ("app", '["start_failed"]'),
                ("tool-node", '{"reason": "no_config"}')):
            with self.subTest(container=container, message=message):
                key = "initContainerStatuses" if container != "app" else "containerStatuses"
                self.assertEqual(self.state_with({key: [terminated(container, message)]}),
                                 ("failed", "unknown", None))

    def test_a_config_that_breaks_the_contract_is_not_reported(self):
        for message in ('{"port": 5432, "postgres": true, "steps": 1}', '{"port": 3000, "postgres": 1, "steps": 1}',
                        '{"port": 3000, "postgres": true, "steps": 1, "start": "LEAK"}', "LEAK"):
            with self.subTest(message=message):
                pod = {"initContainerStatuses": [terminated("checkout", message, exit_code=0, reason="Completed")]}
                self.reconcile([API])
                self.set_status(**{API["id"]: {"pod": pod}})
                self.assertNotIn("config", self.reconcile([API])[0])
                self.assertIsNone(self.find("Service", "preview-pv3k9q2m7x0a"))

    def test_a_checkout_that_failed_once_then_finished_says_nothing_any_more(self):
        pod = checkout_done()
        pod["initContainerStatuses"][1]["lastState"] = {"terminated": {"exitCode": 1, "message": '{"reason": "clone_failed"}'}}
        pod["containerStatuses"] = [terminated("app", '{"reason": "start_failed"}')]
        self.assertEqual(self.state_with(pod), ("failed", "start_failed", None))

    def test_memory_quota_and_images(self):
        oom = checkout_done()
        oom["containerStatuses"] = [terminated("app", "", exit_code=137, reason="OOMKilled", key="lastState")]
        self.assertEqual(self.state_with(oom), ("failed", "out_of_memory", None))
        # Killed once, and serving again: its last run stays in lastState, the preview runs.
        self.assertEqual(self.state_with({**oom, "conditions": [{"type": "Ready", "status": "True"}]}),
                         ("running", None, None))
        pull = {"initContainerStatuses": [{"name": "tool-node", "state": {"waiting": {"reason": "ImagePullBackOff"}}}]}
        self.assertEqual(self.state_with(pull), ("failed", "unknown", None))
        unschedulable = {"conditions": [{"type": "PodScheduled", "status": "False", "reason": "Unschedulable"}]}
        self.assertEqual(self.state_with(unschedulable), ("starting", "no_capacity", None))

    def test_a_full_quota_is_no_capacity_and_another_refusal_unknown(self):
        self.reconcile([API])
        self.set_status(**{API["id"]: {"replica_failure": 'pods "preview-x" is forbidden: exceeded quota: previews'}})
        self.assertEqual(self.reconcile([API])[0]["reason"], "no_capacity")
        self.set_status(**{API["id"]: {"replica_failure": "violates PodSecurity"}})
        self.assertEqual(self.reconcile([API])[0][("state")], "failed")

    def test_a_refused_apply_fails_the_preview(self):
        (self.kube / "refuse").write_text(API["id"])
        self.assertEqual(self.reconcile([API])[0], {"id": API["id"], "generation": 3, "state": "failed",
                                                    "reason": "unknown"})

    def test_a_tool_missing_from_the_catalog(self):
        self.settings["roles"][0]["tools"].append("cobol")
        self.assertEqual(self.reconcile([API])[0]["reason"], "tool_missing")
        self.assertEqual(self.cluster(), [])

    def test_without_the_tunnel_token_previews_run_but_are_reported_tunnel_missing(self):
        (self.kube / "objects.json").write_text("[]")
        self.reconcile([API])
        self.set_status(**{API["id"]: {"pod": {**checkout_done(), "conditions": [{"type": "Ready", "status": "True"}]}}})
        status = self.reconcile([API])[0]
        self.assertEqual((status["state"], status["reason"]), ("running", "tunnel_missing"))
        self.assertIsNotNone(self.find("Service", "preview-pv3k9q2m7x0a"))


class LimitsTest(ReconcileTestCase):
    def test_max_running_is_enforced_again(self):
        self.settings["previews"]["maxRunning"] = 1
        statuses = self.reconcile()
        self.assertEqual(statuses[1], {"id": WEB["id"], "generation": 1, "state": "starting",
                                       "reason": "no_capacity"})
        self.assertEqual(self.cluster(WEB["id"]), [])

    def test_a_repository_the_settings_do_not_preview_is_not_in_role(self):
        del self.settings["previews"]
        statuses = self.reconcile()
        self.assertEqual([s["reason"] for s in statuses], ["not_in_role", "not_in_role"])
        self.assertEqual(self.cluster(), [])

    def test_a_hostname_outside_the_previews_domain_is_not_routed(self):
        statuses = self.reconcile([{**API, "hostname": "pr-42-api.example.com"}])
        self.assertEqual((statuses[0]["state"], statuses[0]["reason"]), ("failed", "unknown"))
        self.assertEqual(self.cluster(), [])

    def test_a_preview_over_the_limit_is_removed(self):
        self.reconcile([API])
        self.settings["previews"]["maxRunning"] = 1
        self.reconcile([WEB, API])
        self.assertEqual(self.cluster(API["id"]), [])


class RenderTest(unittest.TestCase):
    def render(self, preview=API, role_changes=None, config=None):
        role = {**copy.deepcopy(SETTINGS["roles"][0]), **(role_changes or {})}
        return {f"{o['kind']}/{o['metadata']['name']}": o for o in previews.render_preview(
            preview, role, pinned(), config=config, git_token="g" * 64, proxy_token="p" * 64,
            proxy_env=agent.egress_proxy_env)}

    def spec(self, **kwargs):
        return self.render(**kwargs)["Deployment/preview-pv3k9q2m7x0a"]["spec"]["template"]["spec"]

    def test_every_container_is_locked_down(self):
        objects = self.render()
        deployment = objects["Deployment/preview-pv3k9q2m7x0a"]["spec"]
        self.assertEqual((deployment["replicas"], deployment["strategy"]), (1, {"type": "Recreate"}))
        spec = deployment["template"]["spec"]
        self.assertIs(spec["automountServiceAccountToken"], False)
        self.assertIs(spec["enableServiceLinks"], False)
        self.assertEqual(spec["priorityClassName"], "podded-preview")
        self.assertEqual(spec["securityContext"]["runAsUser"], 1001)
        self.assertNotIn("runtimeClassName", spec)
        containers = spec["initContainers"] + spec["containers"]
        self.assertEqual([c["name"] for c in containers], ["tool-node", "tool-postgres", "checkout", "app", "logs"])
        for container in containers:
            with self.subTest(container=container["name"]):
                self.assertEqual(container["securityContext"], {"allowPrivilegeEscalation": False,
                                                                "capabilities": {"drop": ["ALL"]},
                                                                "readOnlyRootFilesystem": True})
                self.assertNotEqual(container.get("terminationMessagePolicy"), "FallbackToLogsOnError")
                # Request = limit, so the previews' quota counts each container.
                self.assertEqual(container["resources"]["requests"]["memory"], container["resources"]["limits"]["memory"])
        self.assertEqual(spec["containers"][0]["resources"], {"requests": {"cpu": "250m", "memory": "4Gi"},
                                                              "limits": {"cpu": "2", "memory": "4Gi"}})
        self.assertFalse([v for v in spec["volumes"] if "secret" in v or "hostPath" in v or "projected" in v])
        for obj in objects.values():
            self.assertEqual(obj["metadata"]["namespace"], "private-ai-previews")
            self.assertEqual(obj["metadata"]["labels"], {"app.kubernetes.io/managed-by": "podded-agent",
                                                          "podded/preview-id": API["id"]})

    def test_the_role_sets_the_runtime_and_the_memory(self):
        spec = self.spec(role_changes={"runtime": "gvisor", "resources": {"memory": "2Gi"}})
        self.assertEqual(spec["runtimeClassName"], "gvisor")
        self.assertEqual(spec["containers"][0]["resources"]["limits"]["memory"], "2Gi")

    def test_checkout_fetches_the_pull_request_through_the_relay_as_pv_id(self):
        spec = self.spec()
        checkout = spec["initContainers"][-1]
        self.assertEqual(checkout["command"], ["/usr/local/bin/preview-checkout"])
        env = {e["name"]: e.get("value", e.get("valueFrom")) for e in checkout["env"]}
        self.assertEqual(env["PODDED_PREVIEW_REPO"], "https://github.com/acme/api.git")
        self.assertEqual((env["PODDED_PREVIEW_PR"], env["PODDED_PREVIEW_SHA"]), ("42", API["sha"]))
        self.assertEqual(env["PODDED_POD_ID"], "pv.3k9q2m7x0a")
        self.assertEqual(env["GIT_RELAY_TOKEN"], {"secretKeyRef": {"name": "preview-pv3k9q2m7x0a-git", "key": "token"}})
        gitconfig = self.render()["ConfigMap/preview-pv3k9q2m7x0a-git"]["data"]["gitconfig"]
        self.assertIn('[url "ssh://git-relay/github.com/acme/api.git"]\n\tinsteadOf = https://github.com/acme/api.git',
                      gitconfig)
        self.assertNotIn("worker", gitconfig)  # the role's other repository: not this preview's

    def test_the_relay_accepts_the_identity_a_preview_is_given(self):
        # The relay's own parser (pod/git-relay/relay.py): pv. and 10 characters, never pv.pv....
        spec = importlib.util.spec_from_file_location("relay", ROOT / "pod" / "git-relay" / "relay.py")
        relay = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(relay)
        header = (f"podded-git-relay 1 {previews.identity(API['id'])} {'0' * 64} git-upload-pack "
                  "'/github.com/acme/api.git'\n").encode()
        self.assertEqual(relay.Relay.parse(header)[0], "pv.3k9q2m7x0a")

    def test_the_app_runs_preview_run_through_the_proxy_as_pv_id(self):
        app = self.spec()["containers"][0]
        env = {e["name"]: e.get("value", e.get("valueFrom")) for e in app["env"]}
        self.assertEqual(env["PODDED_MODE"], "preview")
        self.assertEqual(env["PODDED_PREVIEW_URL"], "https://pr-42-api.acme-previews.com")
        self.assertEqual(env["EGRESS_PROXY_TOKEN"], {"secretKeyRef": {"name": "preview-pv3k9q2m7x0a-proxy", "key": "token"}})
        self.assertTrue(env["HTTPS_PROXY"].startswith("http://pv.3k9q2m7x0a:$(EGRESS_PROXY_TOKEN)@egress-proxy."))
        self.assertNotIn("GIT_RELAY_TOKEN", env)  # only checkout talks to the relay
        self.assertEqual(app["readinessProbe"]["exec"]["command"], ["test", "-f", "/run/podded/ready"])

    def test_the_policy_reaches_names_the_proxy_and_the_relay_and_admits_the_router_only(self):
        policy = self.render(config={"port": 3000, "postgres": True, "steps": 3})["NetworkPolicy/preview-pv3k9q2m7x0a"]["spec"]
        self.assertEqual(policy["policyTypes"], ["Ingress", "Egress"])
        self.assertEqual([(rule["to"][0]["namespaceSelector"]["matchLabels"]["kubernetes.io/metadata.name"],
                           [p["port"] for p in rule["ports"]]) for rule in policy["egress"]],
                         [("kube-system", [53, 53]), ("private-ai-egress", [3128]), ("private-ai-git", [9419])])
        self.assertEqual(policy["ingress"], [{
            "from": [{"namespaceSelector": {"matchLabels": {"kubernetes.io/metadata.name": "private-ai-tunnel"}},
                      "podSelector": {"matchLabels": {"app": "preview-router"}}}],
            "ports": [{"protocol": "TCP", "port": 3000}, {"protocol": "TCP", "port": 8081}]}])


if __name__ == "__main__":
    unittest.main()
