import io
import json
import os
import tempfile
import unittest
from contextlib import redirect_stdout

import images

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))


def write(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as f:
        f.write(text)


class FakeRepo:
    """A repository with a base image, two tools and a catalog that matches them."""

    def __init__(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = self.tmp.name
        self.catalog = os.path.join(self.root, images.CATALOG)
        write(self.path("pod/base/Dockerfile"), "FROM debian\n")
        write(self.path("pod/git-relay/Dockerfile"), "FROM debian\n")
        write(self.path("pod/preview-logs/Dockerfile"), "FROM debian\n")
        write(self.path("pod/secret-broker/Dockerfile"), "FROM debian\n")
        write(self.path("pod/agent-actions/Dockerfile"), "FROM debian\n")
        write(self.path("pod/mcp-relay/Dockerfile"), "FROM debian\n")
        write(self.path("pod/tools/install-tool.sh"), "#!/bin/sh\n")
        write(self.path("pod/tools/node/Dockerfile"), "FROM busybox\nARG VERSION=26.13.1\n")
        write(self.path("pod/tools/go/Dockerfile"), "FROM busybox\nARG VERSION=1.27.4\n")
        self.save({
            "version": "2026-11-16",
            "registry": "ghcr.io/acme/repo",
            "base": {"image": "pod-base", "version": "trixie", "tag": "", "digest": None},
            "gitRelay": {"image": "pod-git-relay", "version": "trixie", "tag": "", "digest": None},
            "previewLogs": {"image": "pod-preview-logs", "version": "trixie", "tag": "", "digest": None},
            "secretBroker": {"image": "pod-secret-broker", "version": "trixie", "tag": "", "digest": None},
            "agentActions": {"image": "pod-agent-actions", "version": "trixie", "tag": "", "digest": None},
            "mcpRelay": {"image": "pod-mcp-relay", "version": "trixie", "tag": "", "digest": None},
            "tools": [
                {"alias": "node", "version": "26.13.1", "image": "pod-tool-node", "tag": "", "digest": None},
                {"alias": "go", "version": "1.27.4", "image": "pod-tool-go", "tag": "", "digest": None},
            ],
        })
        images.retag(self.root)

    def path(self, rel):
        return os.path.join(self.root, rel)

    def load(self):
        with open(self.catalog) as f:
            return json.load(f)

    def save(self, catalog):
        write(self.catalog, json.dumps(catalog, indent=2) + "\n")

    def tool(self, alias):
        return next(t for t in self.load()["tools"] if t["alias"] == alias)

    def cleanup(self):
        self.tmp.cleanup()


class Check(unittest.TestCase):
    def setUp(self):
        self.repo = FakeRepo()
        self.addCleanup(self.repo.cleanup)

    def test_a_catalog_in_step_with_its_images_passes(self):
        self.assertEqual(images.check(self.repo.root), [])

    def test_a_changed_dockerfile_without_a_new_tag_is_refused(self):
        write(self.repo.path("pod/tools/node/Dockerfile"), "FROM busybox\nARG VERSION=26.13.1\nRUN true\n")
        errors = images.check(self.repo.root)
        self.assertEqual(len(errors), 1)
        self.assertIn("node", errors[0])
        self.assertIn("retag", errors[0])

    def test_the_shared_install_script_belongs_to_every_tool_image(self):
        write(self.repo.path("pod/tools/install-tool.sh"), "#!/bin/sh\necho changed\n")
        errors = images.check(self.repo.root)
        self.assertEqual(len(errors), 2)

    def test_a_changed_base_image_is_refused(self):
        write(self.repo.path("pod/base/sshd_config"), "Port 2222\n")
        self.assertEqual(len(images.check(self.repo.root)), 1)

    def test_python_bytecode_left_by_the_tests_is_not_part_of_an_image(self):
        write(self.repo.path("pod/git-relay/__pycache__/relay.cpython-314.pyc"), "bytecode")
        self.assertEqual(images.check(self.repo.root), [])

    def test_a_changed_git_relay_image_is_refused(self):
        write(self.repo.path("pod/git-relay/relay.py"), "print('changed')\n")
        errors = images.check(self.repo.root)
        self.assertEqual(len(errors), 1)
        self.assertIn("git-relay", errors[0])

    def test_the_catalog_version_must_be_the_dockerfile_version(self):
        catalog = self.repo.load()
        catalog["tools"][0]["version"] = "26.14.0"
        self.repo.save(catalog)
        images.retag(self.repo.root)
        errors = images.check(self.repo.root)
        self.assertEqual(len(errors), 1)
        self.assertIn("26.14.0", errors[0])
        self.assertIn("26.13.1", errors[0])

    def test_a_tool_folder_missing_from_the_catalog_is_refused(self):
        write(self.repo.path("pod/tools/python/Dockerfile"), "FROM busybox\nARG VERSION=3.14.10\n")
        errors = images.check(self.repo.root)
        self.assertEqual(len(errors), 1)
        self.assertIn("python", errors[0])

    def test_a_catalog_tool_without_a_folder_is_refused(self):
        catalog = self.repo.load()
        catalog["tools"].append({"alias": "rust", "version": "1.0", "image": "pod-tool-rust",
                                 "tag": "1.0-0", "digest": None})
        self.repo.save(catalog)
        errors = images.check(self.repo.root)
        self.assertEqual(len(errors), 1)
        self.assertIn("rust", errors[0])


class Matrix(unittest.TestCase):
    def setUp(self):
        self.repo = FakeRepo()
        self.addCleanup(self.repo.cleanup)

    def test_lists_the_base_the_git_relay_the_logs_server_the_broker_the_collector_the_mcp_relay_and_every_tool_with_its_registry_reference(self):
        node_tag = self.repo.tool("node")["tag"]
        self.assertRegex(node_tag, r"^26\.13\.1-[0-9a-f]{12}$")
        matrix = images.matrix(self.repo.root)
        self.assertEqual([m["name"] for m in matrix], ["base", "git-relay", "preview-logs", "secret-broker",
                                                         "agent-actions", "mcp-relay", "node", "go"])
        node = matrix[6]
        self.assertEqual(node["ref"], f"ghcr.io/acme/repo/pod-tool-node:{node_tag}")
        self.assertEqual(node["dockerfile"], "pod/tools/node/Dockerfile")
        self.assertEqual(node["context"], "pod")
        self.assertEqual(node["image"], "pod-tool-node")
        self.assertEqual(matrix[0]["dockerfile"], "pod/base/Dockerfile")
        self.assertEqual(matrix[0]["context"], "pod/base")
        relay_tag = self.repo.load()["gitRelay"]["tag"]
        self.assertEqual(matrix[1], {"name": "git-relay", "context": "pod/git-relay",
                                     "dockerfile": "pod/git-relay/Dockerfile", "image": "pod-git-relay",
                                     "ref": f"ghcr.io/acme/repo/pod-git-relay:{relay_tag}"})
        logs_tag = self.repo.load()["previewLogs"]["tag"]
        self.assertEqual(matrix[2], {"name": "preview-logs", "context": "pod/preview-logs",
                                     "dockerfile": "pod/preview-logs/Dockerfile", "image": "pod-preview-logs",
                                     "ref": f"ghcr.io/acme/repo/pod-preview-logs:{logs_tag}"})
        broker_tag = self.repo.load()["secretBroker"]["tag"]
        self.assertEqual(matrix[3], {"name": "secret-broker", "context": "pod/secret-broker",
                                     "dockerfile": "pod/secret-broker/Dockerfile", "image": "pod-secret-broker",
                                     "ref": f"ghcr.io/acme/repo/pod-secret-broker:{broker_tag}"})
        mcp_tag = self.repo.load()["mcpRelay"]["tag"]
        self.assertEqual(matrix[5], {"name": "mcp-relay", "context": "pod/mcp-relay",
                                     "dockerfile": "pod/mcp-relay/Dockerfile", "image": "pod-mcp-relay",
                                     "ref": f"ghcr.io/acme/repo/pod-mcp-relay:{mcp_tag}"})

    def test_the_command_prints_json(self):
        out = io.StringIO()
        with redirect_stdout(out):
            self.assertEqual(images.main(["images.py", "matrix"], self.repo.root), 0)
        self.assertEqual(json.loads(out.getvalue()), images.matrix(self.repo.root))


class Pin(unittest.TestCase):
    def setUp(self):
        self.repo = FakeRepo()
        self.addCleanup(self.repo.cleanup)

    def test_writes_the_digest_of_each_published_tag(self):
        node_ref = f"ghcr.io/acme/repo/pod-tool-node:{self.repo.tool('node')['tag']}"
        published = {node_ref: "sha256:" + "a" * 64}
        missing = images.pin(self.repo.root, published.get)
        self.assertEqual(self.repo.tool("node")["digest"], "sha256:" + "a" * 64)
        self.assertIsNone(self.repo.tool("go")["digest"])
        # base, the git relay, the logs server, the broker, the collector, the MCP relay and go are not published
        self.assertEqual(len(missing), 7)
        self.assertTrue(any("pod-tool-go" in m for m in missing))
        self.assertEqual(images.check(self.repo.root), [])

    def test_a_new_tag_forgets_the_old_digest(self):
        images.pin(self.repo.root, lambda ref: "sha256:" + "b" * 64)
        write(self.repo.path("pod/tools/go/Dockerfile"), "FROM busybox\nARG VERSION=1.27.4\nRUN true\n")
        images.retag(self.repo.root)
        self.assertIsNone(self.repo.tool("go")["digest"])
        self.assertEqual(self.repo.tool("node")["digest"], "sha256:" + "b" * 64)


class PreviousVersion(unittest.TestCase):
    """A tool's previous version (#357): an entry of its own, kept as it was published."""

    def setUp(self):
        self.repo = FakeRepo()
        self.addCleanup(self.repo.cleanup)
        catalog = self.repo.load()
        self.previous = {"alias": "node-previous", "previousOf": "node", "version": "26.12.0",
                         "image": "pod-tool-node", "tag": "26.12.0-0123456789ab", "digest": "sha256:" + "c" * 64}
        catalog["tools"].insert(1, dict(self.previous))
        self.repo.save(catalog)

    def change(self, **fields):
        catalog = self.repo.load()
        catalog["tools"][1].update(fields)
        self.repo.save(catalog)

    def test_it_needs_no_folder_and_keeps_the_tag_it_was_published_with(self):
        self.assertEqual(images.check(self.repo.root), [])
        images.retag(self.repo.root)
        self.assertEqual(self.repo.tool("node-previous"), self.previous)

    def test_it_is_not_built_again(self):
        self.assertNotIn("node-previous", [image["name"] for image in images.matrix(self.repo.root)])

    def test_pinning_leaves_it_alone(self):
        missing = images.pin(self.repo.root, lambda ref: "sha256:" + "d" * 64)
        self.assertEqual(missing, [])
        self.assertEqual(self.repo.tool("node-previous"), self.previous)

    def test_it_must_be_published(self):
        self.change(digest=None)
        errors = images.check(self.repo.root)
        self.assertEqual(len(errors), 1)
        self.assertIn("node-previous", errors[0])
        self.assertIn("digest", errors[0])

    def test_it_must_be_the_previous_version_of_a_tool_of_the_catalog(self):
        self.change(previousOf="rust")
        self.assertIn("rust", images.check(self.repo.root)[0])

    def test_it_is_named_after_its_tool_and_shares_its_image(self):
        self.change(alias="old-node")
        self.assertIn("node-previous", images.check(self.repo.root)[0])
        self.change(alias="node-previous", image="pod-tool-go")
        self.assertIn("pod-tool-node", images.check(self.repo.root)[0])

    def test_its_tag_is_of_its_version(self):
        self.change(version="26.11.0")
        self.assertIn("26.11.0", images.check(self.repo.root)[0])

    def test_a_tool_has_one_previous_version(self):
        catalog = self.repo.load()
        catalog["tools"].append(dict(self.previous))
        self.repo.save(catalog)
        self.assertIn("twice", images.check(self.repo.root)[0])


class RealRepo(unittest.TestCase):
    def test_the_repository_catalog_is_in_step_with_its_images(self):
        self.assertEqual(images.check(REPO), [])


if __name__ == "__main__":
    unittest.main()
