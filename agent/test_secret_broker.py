"""The secret broker's half on the machine (#299, ADR 17): what the agent makes of the settings'
application secrets and the values set on the machine, as Kubernetes objects, Squid lines and what each
pod gets. Pure renders; test_agent.py runs them through a poll, test_authorities.py makes real authorities.

Run: python3 -m unittest discover -s agent   (from the repository root)
"""
import copy
import hashlib
import json
import unittest
from pathlib import Path

import pods
import private_ai_agent as agent
import secret_broker

CONTRACT = Path(__file__).resolve().parent.parent / "contract"
EXAMPLE = json.loads((CONTRACT / "workspace/valid/example.json").read_text())
# backend holds STRIPE_KEY (api.stripe.com); backend and data hold SENTRY_AUTH_TOKEN (sentry.io).
SETTINGS = json.loads((CONTRACT / "workspace/valid/application-secrets.json").read_text())
STRIPE_PLACEHOLDER = "podded_placeholder_k3q7wz2n5x4m6pa2hb7ve5ty4rc3dj6s"
SENTRY_PLACEHOLDER = "podded_placeholder_a2b3c4d5e6f7g2h3i4j5k6l7m2n3o4p5"
STRIPE = {"destination": ["api.stripe.com"], "value": "sk_test_0123456789"}
KEY = b"k" * 32
CATALOG = json.loads((CONTRACT.parent / "dashboard/lib/tool-catalog.data.json").read_text())
IMAGE = "ghcr.io/example/pod-secret-broker:trixie@sha256:" + "ab" * 32
# Stand-ins for the authorities' certificates: only their bytes count here.
AUTHORITIES = {"api.stripe.com": "PEM api.stripe.com\n", "sentry.io": "PEM sentry.io\n"}


def token(pod_id):
    return f"token-{pod_id}"


def find(objects, kind, name):
    found = [o for o in objects if o["kind"] == kind and o["metadata"]["name"] == name]
    assert len(found) == 1, f"{kind}/{name}: found {len(found)}"
    return found[0]


def with_secrets(*secrets):
    settings = copy.deepcopy(SETTINGS)
    settings["applicationSecrets"] = list(secrets)
    agent.validate_workspace_settings(settings)
    return settings


# What resolve() finds for values set on the machine ({name: {destination, value}}).
on_machine = secret_broker.from_machine

STRIPE_FOR_BACKEND = {"name": "STRIPE_KEY", "placeholder": STRIPE_PLACEHOLDER, "boundHosts": ["api.stripe.com"],
                      "roles": ["backend"]}


class StatesTest(unittest.TestCase):
    def test_each_secret_of_the_settings_says_what_the_machine_did_with_it_never_its_value(self):
        plan = secret_broker.plan(SETTINGS, on_machine({"STRIPE_KEY": STRIPE}))
        self.assertEqual(plan.statuses, [
            {"kind": "application_secret", "name": "STRIPE_KEY", "source": "machine", "version": None,
             "state": "applied"},
            {"kind": "application_secret", "name": "SENTRY_AUTH_TOKEN", "source": None, "version": None,
             "state": "value_missing"}])
        self.assertNotIn(STRIPE["value"], json.dumps(plan.statuses))

    def test_a_value_goes_only_to_the_hosts_both_the_machine_and_the_settings_name(self):
        # The settings may narrow where a value goes, never widen it (ADR 17 §7).
        wider = {**STRIPE, "destination": ["api.stripe.com", "files.stripe.com"]}
        plan = secret_broker.plan(with_secrets(STRIPE_FOR_BACKEND), on_machine({"STRIPE_KEY": wider}))
        self.assertEqual(plan.statuses[0]["state"], "applied")
        self.assertEqual(plan.values["STRIPE_KEY"]["hosts"], ["api.stripe.com"])

        settings = copy.deepcopy(SETTINGS)
        settings["roles"][0]["egressHosts"].append("files.stripe.com")
        settings["applicationSecrets"] = [{**STRIPE_FOR_BACKEND, "boundHosts": ["api.stripe.com", "files.stripe.com"]}]
        plan = secret_broker.plan(settings, on_machine({"STRIPE_KEY": STRIPE}))
        self.assertEqual(plan.statuses[0]["state"], "bound_hosts_changed")
        self.assertEqual(plan.values["STRIPE_KEY"]["hosts"], ["api.stripe.com"])
        self.assertEqual(plan.routes, {"backend": ["api.stripe.com"]})

    def test_a_value_for_hosts_the_settings_no_longer_name_goes_nowhere(self):
        plan = secret_broker.plan(with_secrets(STRIPE_FOR_BACKEND),
                                  on_machine({"STRIPE_KEY": {**STRIPE, "destination": ["files.stripe.com"]}}))
        self.assertEqual(plan.statuses[0]["state"], "bound_hosts_changed")
        self.assertEqual((plan.values, plan.routes), ({}, {}))

    def test_a_kept_value_goes_only_to_the_hosts_the_broker_already_applies_it_to(self):
        # The versions file names the newer sealed list; the broker could not be written since, and
        # holds the value given before, for fewer hosts. Keeping never widens where it goes.
        settings = copy.deepcopy(SETTINGS)
        settings["roles"][0]["egressHosts"].append("files.stripe.com")
        settings["applicationSecrets"] = [{**STRIPE_FOR_BACKEND, "boundHosts": ["api.stripe.com", "files.stripe.com"]}]
        status = {"kind": "application_secret", "name": "STRIPE_KEY", "source": "dashboard", "version": 2,
                  "state": "applied"}
        resolved = {"STRIPE_KEY": (secret_broker.KEEP, ["api.stripe.com", "files.stripe.com"], status)}
        plan = secret_broker.plan(settings, resolved,
                                  {"STRIPE_KEY": {"value": "sk_test_before", "hosts": ["api.stripe.com"]}})
        self.assertEqual(plan.values["STRIPE_KEY"], {"placeholder": STRIPE_PLACEHOLDER, "value": "sk_test_before",
                                                     "hosts": ["api.stripe.com"]})
        self.assertEqual(plan.statuses[0]["state"], "bound_hosts_changed")
        # Nothing held: nothing kept, and the secret has no value.
        plan = secret_broker.plan(settings, resolved, {})
        self.assertEqual((plan.values, plan.statuses[0]["state"]), ({}, "value_missing"))

    def test_a_value_the_settings_have_no_secret_for_is_not_used(self):
        plan = secret_broker.plan(EXAMPLE, on_machine({"STRIPE_KEY": STRIPE}))
        self.assertEqual((plan.statuses, plan.values, plan.routes), ([], {}, {}))


class RoutingTest(unittest.TestCase):
    def test_the_proxy_routes_only_the_bound_hosts_of_the_pods_of_a_role_holding_the_secret(self):
        plan = secret_broker.plan(SETTINGS, on_machine({"STRIPE_KEY": STRIPE}))
        roles = find(agent.render_egress(SETTINGS, KEY, routes=plan.routes, previews=[("pv3k9q2m7x0a", "backend")]),
                     "ConfigMap", "egress-proxy-roles")["data"]
        before = find(agent.render_egress(SETTINGS, KEY, previews=[("pv3k9q2m7x0a", "backend")]),
                      "ConfigMap", "egress-proxy-roles")["data"]
        # ADR 17 §2's lines, after the role's own, for its pods only (never its previews).
        self.assertEqual(roles["backend.conf"], before["backend.conf"] + (
            "cache_peer secret-broker.private-ai-broker.svc.cluster.local parent 3129 0 no-query no-digest "
            "no-netdb-exchange login=PASSTHRU name=broker_backend\n"
            "acl role_backend_secret_pods proxy_auth alice-backend\n"
            "acl role_backend_bound dstdomain -n api.stripe.com\n"
            "cache_peer_access broker_backend allow role_backend_secret_pods role_backend_bound\n"
            "cache_peer_access broker_backend deny all\n"
            "never_direct allow role_backend_secret_pods role_backend_bound\n"))
        # data holds SENTRY_AUTH_TOKEN, whose value the machine does not have: nothing to route.
        self.assertEqual(roles["data.conf"], before["data.conf"])

    def test_a_role_with_no_pod_is_not_routed(self):
        settings = {**SETTINGS, "pods": [p for p in SETTINGS["pods"] if p["role"] != "backend"]}
        self.assertEqual(secret_broker.plan(settings, on_machine({"STRIPE_KEY": STRIPE})).routes, {})

    def test_without_an_application_secret_the_proxy_and_the_broker_are_as_before(self):
        for settings, held in [(EXAMPLE, {}), (SETTINGS, {})]:
            with self.subTest(secrets=bool(settings.get("applicationSecrets"))):
                plan = secret_broker.plan(settings, on_machine(held))
                self.assertEqual(agent.render_egress(settings, KEY, routes=plan.routes),
                                 agent.render_egress(settings, KEY))
                objects = secret_broker.render(plan, settings, proxy_token=token, image=IMAGE, authorities={},
                                               pods_namespace="private-ai-pods")
                # The broker runs no replica, and nothing of it holds anything.
                self.assertEqual([(o["kind"], o["metadata"]["name"]) for o in objects],
                                 [("Deployment", "secret-broker")])
                self.assertEqual(objects[0]["spec"]["replicas"], 0)


class BrokerObjectsTest(unittest.TestCase):
    def setUp(self):
        self.plan = secret_broker.plan(SETTINGS, on_machine({"STRIPE_KEY": STRIPE}))
        self.objects = secret_broker.render(self.plan, SETTINGS, proxy_token=token, image=IMAGE,
                                            authorities={"api.stripe.com": AUTHORITIES["api.stripe.com"]},
                                            pods_namespace="private-ai-pods")

    def test_the_broker_knows_the_routed_pods_by_their_token_s_hash_and_the_secrets_their_role_holds(self):
        pods_secret = find(self.objects, "Secret", "secret-broker-pods")
        self.assertEqual(pods_secret["metadata"]["namespace"], "private-ai-broker")
        self.assertEqual(json.loads(pods_secret["stringData"]["pods.json"]), {"pods": {"alice-backend": {
            "token_sha256": hashlib.sha256(b"token-alice-backend").hexdigest(),
            "secrets": ["SENTRY_AUTH_TOKEN", "STRIPE_KEY"]}}})

    def test_the_broker_gets_each_applied_value_with_the_hosts_it_applies_to(self):
        values = find(self.objects, "Secret", "secret-broker-values")
        self.assertEqual(json.loads(values["stringData"]["values.json"]), {"secrets": {"STRIPE_KEY": {
            "placeholder": STRIPE_PLACEHOLDER, "value": STRIPE["value"], "hosts": ["api.stripe.com"]}}})
        self.assertNotIn(STRIPE["value"], json.dumps([o for o in self.objects if o is not values]))

    def test_the_pods_trust_the_authorities_public_halves_only(self):
        trust = find(self.objects, "ConfigMap", "secret-broker-trust")
        self.assertEqual(trust["metadata"]["namespace"], "private-ai-pods")
        self.assertEqual(trust["data"], {"authorities.pem": AUTHORITIES["api.stripe.com"]})

    def test_the_broker_runs_locked_down_and_reads_its_three_secrets(self):
        deployment = find(self.objects, "Deployment", "secret-broker")
        spec = deployment["spec"]["template"]["spec"]
        self.assertEqual(deployment["spec"]["replicas"], 1)
        self.assertEqual(deployment["metadata"]["namespace"], "private-ai-broker")
        self.assertFalse(spec["automountServiceAccountToken"])
        self.assertEqual(spec["securityContext"]["runAsUser"], 10002)
        container = spec["containers"][0]
        self.assertEqual(container["image"], IMAGE)
        self.assertTrue(container["securityContext"]["readOnlyRootFilesystem"])
        self.assertEqual({m["mountPath"]: m["readOnly"] for m in container["volumeMounts"]}, {
            "/etc/secret-broker/pods": True, "/etc/secret-broker/values": True,
            "/etc/secret-broker/authorities": True})
        self.assertEqual(sorted(v["secret"]["secretName"] for v in spec["volumes"]),
                         ["secret-broker-authorities", "secret-broker-pods", "secret-broker-values"])

    def test_the_egress_proxy_gains_the_broker_and_nothing_else(self):
        policy = find(self.objects, "NetworkPolicy", "egress-proxy-to-secret-broker")
        self.assertEqual(policy["metadata"]["namespace"], "private-ai-egress")
        self.assertEqual(policy["spec"], {
            "podSelector": {"matchLabels": {"app": "egress-proxy"}},
            "policyTypes": ["Egress"],
            "egress": [{"to": [{"namespaceSelector": {"matchLabels": {
                                    "kubernetes.io/metadata.name": "private-ai-broker"}},
                                "podSelector": {"matchLabels": {"app": "secret-broker"}}}],
                        "ports": [{"protocol": "TCP", "port": 3129}]}]})


class PodTest(unittest.TestCase):
    """What a pod of a role holding a secret gets (pod/README.md, Application secrets)."""

    def render(self, settings, held, pod_id, authorities=AUTHORITIES):
        plan = secret_broker.plan(settings, on_machine(held))
        pod = next(p for p in settings["pods"] if p["id"] == pod_id)
        given = secret_broker.pod_secrets(plan, authorities).get(pod["role"])
        catalog = copy.deepcopy(CATALOG)
        for image in [catalog["base"], *catalog["tools"]]:
            image["digest"] = "sha256:" + "ab" * 32
        objects = pods.render_pod(pod, next(r for r in settings["roles"] if r["alias"] == pod["role"]), catalog,
                                  "private-ai-pods", git_token="t", actions_token="a", mcp_relay_token="m", application_secrets=given)
        return find(objects, "Deployment", f"pod-{pod_id}")["spec"]["template"]

    def test_a_pod_of_a_role_holding_a_secret_gets_its_placeholder_and_the_trust_bundle(self):
        template = self.render(SETTINGS, {"STRIPE_KEY": STRIPE}, "alice-backend")
        container = template["spec"]["containers"][0]
        env = {e["name"]: e.get("value") for e in container["env"]}
        self.assertEqual(env["STRIPE_KEY"], STRIPE_PLACEHOLDER)
        self.assertEqual(env["SENTRY_AUTH_TOKEN"], SENTRY_PLACEHOLDER)
        self.assertEqual(env["PODDED_APPLICATION_SECRETS"], "STRIPE_KEY,SENTRY_AUTH_TOKEN")
        self.assertNotIn(STRIPE["value"], json.dumps(template))
        self.assertIn({"name": "pod-trust", "mountPath": "/etc/pod-trust", "readOnly": True},
                      container["volumeMounts"])
        self.assertIn({"name": "pod-trust", "configMap": {"name": "secret-broker-trust"}}, template["spec"]["volumes"])

    def test_a_pod_of_a_role_holding_no_secret_gets_neither(self):
        settings = with_secrets(STRIPE_FOR_BACKEND)
        self.assertEqual(self.render(settings, {"STRIPE_KEY": STRIPE}, "bob-data"),
                         self.render(EXAMPLE, {}, "bob-data"))

    def test_a_role_whose_secrets_have_no_value_yet_gets_their_placeholders_but_no_trust(self):
        # Nothing of its traffic is decrypted, so it trusts nothing new.
        template = self.render(SETTINGS, {"STRIPE_KEY": STRIPE}, "bob-data")
        container = template["spec"]["containers"][0]
        self.assertIn({"name": "SENTRY_AUTH_TOKEN", "value": SENTRY_PLACEHOLDER}, container["env"])
        self.assertNotIn("pod-trust", json.dumps(template))

    def test_a_pod_restarts_when_its_secrets_hosts_or_authorities_change_never_for_a_new_value(self):
        settings = with_secrets(STRIPE_FOR_BACKEND)
        first = self.render(settings, {"STRIPE_KEY": STRIPE}, "alice-backend")
        self.assertEqual(self.render(settings, {"STRIPE_KEY": {**STRIPE, "value": "sk_test_new"}}, "alice-backend"),
                         first)
        renewed = self.render(settings, {"STRIPE_KEY": STRIPE}, "alice-backend",
                              authorities={**AUTHORITIES, "api.stripe.com": "PEM made again\n"})
        self.assertNotEqual(renewed["metadata"], first["metadata"])
        unrouted = self.render(settings, {"STRIPE_KEY": {**STRIPE, "destination": ["files.stripe.com"]}},
                               "alice-backend")
        self.assertNotEqual(unrouted["metadata"], first["metadata"])


if __name__ == "__main__":
    unittest.main()
