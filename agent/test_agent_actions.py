"""Tests for agent_actions.py: the agent actions collector's objects (#316, ADR 18), outside every pod.

Run: python3 -m unittest discover -s agent   (from the repository root)
"""
import copy
import hashlib
import json
import os
import shutil
import tempfile
import unittest
from pathlib import Path

import agent_actions
import git_access

ROOT = Path(__file__).resolve().parent.parent
EXAMPLE = json.loads((ROOT / "contract" / "workspace" / "valid" / "example.json").read_text())
FAKE_KUBECTL = Path(__file__).resolve().parent / "tests" / "fake-kubectl"
POD_KEY = b"k" * 32
IMAGE = "ghcr.io/jeremy-marcillaud/ai-setup-vm/pod-agent-actions:trixie-0123456789ab@sha256:" + "ab" * 32


class RenderCollectorTest(unittest.TestCase):
    def render(self, image=IMAGE):
        return {o["kind"]: o for o in agent_actions.render_collector(EXAMPLE, POD_KEY, image)}

    def test_the_collector_knows_each_pods_token_hash_only(self):
        secret = self.render()["Secret"]
        self.assertEqual((secret["metadata"]["name"], secret["metadata"]["namespace"]),
                         ("agent-actions-pods", "private-ai-actions"))
        pods = json.loads(secret["stringData"]["pods.json"])["pods"]
        token = agent_actions.pod_token(POD_KEY, "alice-backend")
        self.assertEqual(sorted(pods), ["alice-backend", "bob-data"])
        self.assertEqual(pods["alice-backend"], {"token_sha256": hashlib.sha256(token.encode()).hexdigest()})
        self.assertNotIn(token, json.dumps(secret))

    def test_a_pods_token_is_its_own_never_its_git_relay_token(self):
        tokens = {agent_actions.pod_token(POD_KEY, "alice-backend"), agent_actions.pod_token(POD_KEY, "bob-data"),
                  git_access.pod_token(POD_KEY, "alice-backend")}
        self.assertEqual(len(tokens), 3)
        self.assertRegex(agent_actions.pod_token(POD_KEY, "alice-backend"), r"^[0-9a-f]{64}$")

    def test_the_collector_runs_restricted_with_no_rights_and_its_pods_read_only(self):
        deployment = self.render()["Deployment"]
        self.assertEqual(deployment["metadata"]["namespace"], "private-ai-actions")
        self.assertEqual(deployment["spec"]["template"]["metadata"]["labels"], {"app": "agent-actions"})
        spec = deployment["spec"]["template"]["spec"]
        self.assertIs(spec["automountServiceAccountToken"], False)
        self.assertIs(spec["securityContext"]["runAsNonRoot"], True)
        [container] = spec["containers"]
        self.assertEqual(container["image"], IMAGE)
        self.assertEqual(container["ports"], [{"name": "otlp", "containerPort": 4318}])
        context = container["securityContext"]
        self.assertEqual((context["allowPrivilegeEscalation"], context["readOnlyRootFilesystem"],
                          context["capabilities"]), (False, True, {"drop": ["ALL"]}))
        self.assertEqual(container["volumeMounts"], [
            {"name": "pods", "mountPath": "/etc/agent-actions/pods", "readOnly": True}])
        self.assertEqual(spec["volumes"][0]["secret"]["secretName"], "agent-actions-pods")

    def test_an_unpublished_collector_image_still_gives_it_its_pods(self):
        self.assertEqual(sorted(self.render(image=None)), ["Secret"])


class ApplyCollectorTest(unittest.TestCase):
    def setUp(self):
        self.kube = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.kube)
        os.environ["FAKE_KUBE"] = str(self.kube)
        self.addCleanup(os.environ.pop, "FAKE_KUBE")
        self.collector = agent_actions.AgentActions(str(FAKE_KUBECTL))

    def calls(self):
        log = self.kube / "calls.log"
        lines = log.read_text().splitlines() if log.exists() else []
        log.unlink(missing_ok=True)
        return lines

    def test_applies_the_collector_once_and_again_only_when_it_changes(self):
        self.collector.apply(EXAMPLE, POD_KEY, IMAGE)
        self.assertEqual(self.calls(), ["apply Secret/agent-actions-pods", "apply Deployment/agent-actions"])
        self.collector.apply(EXAMPLE, POD_KEY, IMAGE)
        self.assertEqual(self.calls(), [])
        settings = copy.deepcopy(EXAMPLE)
        settings["pods"] = settings["pods"][1:]  # a deleted pod: its records are refused at once
        self.collector.apply(settings, POD_KEY, IMAGE)
        self.assertEqual(self.calls(), ["apply Secret/agent-actions-pods"])

    def test_an_unreachable_cluster_raises(self):
        (self.kube / "down").touch()
        with self.assertRaises(agent_actions.AgentActionsError):
            self.collector.apply(EXAMPLE, POD_KEY, IMAGE)


if __name__ == "__main__":
    unittest.main()
