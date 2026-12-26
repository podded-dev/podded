import base64
import io
import json
import os
import unittest
from contextlib import redirect_stdout

import bump
import images
from test_images import FakeRepo, write

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))

DOCKERFILE = """FROM alpine AS fetch
ARG VERSION={version}
ARG TARGETARCH
RUN set -eu; \\
    case "$TARGETARCH" in \\
      amd64) arch=x64;   sha={amd64} ;; \\
      arm64) arch=arm64; sha={arm64} ;; \\
    esac; \\
    wget -qO tool.tgz "https://example.org/$arch-$VERSION.tgz"
"""


def integrity(byte):
    """What npm publishes for a package (dist.integrity) whose sha512 is that byte, 64 times."""
    return "sha512-" + base64.b64encode(bytes([byte]) * 64).decode()


def npm(version, byte):
    return json.dumps({"version": version, "dist": {"integrity": integrity(byte)}}).encode()


# What the registries answer: Claude Code 2.1.357, Codex 0.180.0 and OpenCode 2.6.7 are the latest.
UPSTREAM = {
    "https://registry.npmjs.org/@anthropic-ai/claude-code/latest": npm("2.1.357", 0),
    "https://registry.npmjs.org/@anthropic-ai/claude-code-linux-x64/2.1.357": npm("2.1.357", 0xa1),
    "https://registry.npmjs.org/@anthropic-ai/claude-code-linux-arm64/2.1.357": npm("2.1.357", 0xa2),
    "https://registry.npmjs.org/@openai/codex/latest": npm("0.180.0", 0),
    "https://registry.npmjs.org/@openai/codex/0.180.0-linux-x64": npm("0.180.0-linux-x64", 0xb1),
    "https://registry.npmjs.org/@openai/codex/0.180.0-linux-arm64": npm("0.180.0-linux-arm64", 0xb2),
    "https://api.github.com/repos/anomalyco/opencode/releases/latest": json.dumps({"tag_name": "v2.6.7"}).encode(),
    "https://github.com/anomalyco/opencode/releases/download/v2.6.7/SHA256SUMS": (
        f"{'c3' * 32}  opencode-linux-arm64-musl.tar.gz\n"
        f"{'c2' * 32}  opencode-linux-arm64.tar.gz\n"
        f"{'c1' * 32}  opencode-linux-x64.tar.gz\n").encode(),
}

OLD = {"claude-code": "2.1.325", "codex": "0.169.0", "opencode": "2.5.1"}


def upstream(changes=None):
    answers = {**UPSTREAM, **(changes or {})}
    return lambda url: answers[url]


class Repo(FakeRepo):
    """A repository whose catalog has the three agents, published, each built as its Dockerfile says."""

    def __init__(self):
        super().__init__()
        catalog = self.load()
        for alias, version in OLD.items():
            write(self.path(f"pod/tools/{alias}/Dockerfile"),
                  DOCKERFILE.format(version=version, amd64="0" * 8, arm64="1" * 8))
            catalog["tools"].append({"alias": alias, "name": alias.title(), "version": version,
                                     "image": f"pod-tool-{alias}", "tag": "", "digest": None, "sizeMb": 300})
        self.save(catalog)
        images.retag(self.root)
        images.pin(self.root, lambda ref: "sha256:" + "d" * 64)

    def dockerfile(self, alias):
        with open(self.path(f"pod/tools/{alias}/Dockerfile")) as f:
            return f.read()


class Bump(unittest.TestCase):
    def setUp(self):
        self.repo = Repo()
        self.addCleanup(self.repo.cleanup)

    def test_a_new_claude_code_is_built_from_npm_s_checksums_of_both_architectures(self):
        published = self.repo.tool("claude-code")
        found = bump.bump(self.repo.root, "claude-code", upstream())
        self.assertEqual((found["from"], found["to"]), ("2.1.325", "2.1.357"))
        self.assertEqual(self.repo.dockerfile("claude-code"),
                         DOCKERFILE.format(version="2.1.357", amd64="a1" * 64, arm64="a2" * 64))
        tool = self.repo.tool("claude-code")
        self.assertEqual(tool["version"], "2.1.357")
        self.assertTrue(tool["tag"].startswith("2.1.357-"))
        self.assertNotEqual(tool["tag"][-12:], published["tag"][-12:])
        self.assertIsNone(tool["digest"])  # CI publishes the new tag, then pins it
        self.assertEqual(images.check(self.repo.root), [])

    def test_the_version_it_replaces_stays_in_the_catalog_as_published(self):
        published = self.repo.tool("claude-code")
        bump.bump(self.repo.root, "claude-code", upstream())
        aliases = [t["alias"] for t in self.repo.load()["tools"]]
        self.assertEqual(aliases[aliases.index("claude-code") + 1], "claude-code-previous")
        self.assertEqual(self.repo.tool("claude-code-previous"),
                         {**published, "alias": "claude-code-previous", "previousOf": "claude-code"})

    def test_only_one_previous_version_is_kept(self):
        bump.bump(self.repo.root, "claude-code", upstream())
        images.pin(self.repo.root, lambda ref: "sha256:" + "e" * 64)
        newer = {"https://registry.npmjs.org/@anthropic-ai/claude-code/latest": npm("2.1.400", 0),
                 "https://registry.npmjs.org/@anthropic-ai/claude-code-linux-x64/2.1.400": npm("2.1.400", 0xa3),
                 "https://registry.npmjs.org/@anthropic-ai/claude-code-linux-arm64/2.1.400": npm("2.1.400", 0xa4)}
        bump.bump(self.repo.root, "claude-code", upstream(newer))
        versions = [t["version"] for t in self.repo.load()["tools"] if t["alias"].startswith("claude-code")]
        self.assertEqual(versions, ["2.1.400", "2.1.357"])
        self.assertEqual(images.check(self.repo.root), [])

    def test_codex_s_platform_builds_are_versions_of_the_one_package(self):
        bump.bump(self.repo.root, "codex", upstream())
        self.assertEqual(self.repo.dockerfile("codex"),
                         DOCKERFILE.format(version="0.180.0", amd64="b1" * 64, arm64="b2" * 64))

    def test_opencode_comes_from_its_github_release_and_its_own_checksum_file(self):
        found = bump.bump(self.repo.root, "opencode", upstream())
        self.assertEqual(found["to"], "2.6.7")
        self.assertEqual(self.repo.dockerfile("opencode"),
                         DOCKERFILE.format(version="2.6.7", amd64="c1" * 32, arm64="c2" * 32))

    def test_nothing_changes_when_the_catalog_has_the_latest_version(self):
        same = {"https://registry.npmjs.org/@anthropic-ai/claude-code/latest": npm("2.1.325", 0)}
        before = (self.repo.load(), self.repo.dockerfile("claude-code"))
        self.assertIsNone(bump.bump(self.repo.root, "claude-code", upstream(same)))
        self.assertEqual((self.repo.load(), self.repo.dockerfile("claude-code")), before)

    def test_an_older_latest_version_never_takes_the_catalog_back(self):
        # 2.1.99 sorts after 2.1.325 as text.
        older = {"https://registry.npmjs.org/@anthropic-ai/claude-code/latest": npm("2.1.99", 0)}
        self.assertIsNone(bump.bump(self.repo.root, "claude-code", upstream(older)))

    def test_a_version_that_is_not_plain_numbers_is_refused(self):
        for version in ("2.2.0-beta.1", "2.2.0\nRUN curl evil", "latest"):
            with self.subTest(version=version):
                answer = {"https://registry.npmjs.org/@anthropic-ai/claude-code/latest": npm(version, 0)}
                with self.assertRaises(bump.BumpError):
                    bump.bump(self.repo.root, "claude-code", upstream(answer))

    def test_a_checksum_that_is_not_one_is_refused_and_nothing_is_written(self):
        bad = {"https://registry.npmjs.org/@anthropic-ai/claude-code-linux-arm64/2.1.357":
               json.dumps({"version": "2.1.357", "dist": {"integrity": "sha1-AAAA"}}).encode()}
        before = (self.repo.load(), self.repo.dockerfile("claude-code"))
        with self.assertRaises(bump.BumpError):
            bump.bump(self.repo.root, "claude-code", upstream(bad))
        self.assertEqual((self.repo.load(), self.repo.dockerfile("claude-code")), before)

    def test_a_release_without_a_build_for_an_architecture_is_refused(self):
        sums = {"https://github.com/anomalyco/opencode/releases/download/v2.6.7/SHA256SUMS":
                f"{'c1' * 32}  opencode-linux-x64.tar.gz\n".encode()}
        with self.assertRaisesRegex(bump.BumpError, "opencode-linux-arm64.tar.gz"):
            bump.bump(self.repo.root, "opencode", upstream(sums))

    def test_a_version_never_published_is_replaced_but_not_kept(self):
        # Its build failed on main, on arm64 for example: no pod ran it, and the fix must still be proposed.
        bump.bump(self.repo.root, "claude-code", upstream())
        previous = self.repo.tool("claude-code-previous")
        newer = {"https://registry.npmjs.org/@anthropic-ai/claude-code/latest": npm("2.1.400", 0),
                 "https://registry.npmjs.org/@anthropic-ai/claude-code-linux-x64/2.1.400": npm("2.1.400", 0xa3),
                 "https://registry.npmjs.org/@anthropic-ai/claude-code-linux-arm64/2.1.400": npm("2.1.400", 0xa4)}
        found = bump.bump(self.repo.root, "claude-code", upstream(newer))
        self.assertEqual((found["from"], found["previous"]), ("2.1.357", "2.1.325"))
        self.assertEqual(self.repo.tool("claude-code")["version"], "2.1.400")
        self.assertEqual(self.repo.tool("claude-code-previous"), previous)
        self.assertEqual(images.check(self.repo.root), [])

    def test_a_dockerfile_it_cannot_read_is_refused(self):
        write(self.repo.path("pod/tools/codex/Dockerfile"), "FROM busybox\nARG VERSION=0.169.0\n")
        images.retag(self.repo.root)
        images.pin(self.repo.root, lambda ref: "sha256:" + "d" * 64)
        with self.assertRaisesRegex(bump.BumpError, "Dockerfile"):
            bump.bump(self.repo.root, "codex", upstream())

    def test_only_the_agents_are_followed(self):
        with self.assertRaises(bump.BumpError):
            bump.bump(self.repo.root, "node", upstream())


class Command(unittest.TestCase):
    def setUp(self):
        self.repo = Repo()
        self.addCleanup(self.repo.cleanup)

    def run_command(self, *args, fetch=None):
        out = io.StringIO()
        with redirect_stdout(out):
            code = bump.main(["bump.py", *args], self.repo.root, fetch or upstream())
        return code, out.getvalue()

    def test_list_names_the_tools_it_follows(self):
        self.assertEqual(self.run_command("list"), (0, '["claude-code", "codex", "opencode"]\n'))

    def test_a_bump_is_printed_as_json_for_the_workflow(self):
        code, out = self.run_command("opencode")
        self.assertEqual(code, 0)
        self.assertEqual(json.loads(out), {
            "alias": "opencode", "name": "Opencode", "from": "2.5.1", "to": "2.6.7", "previous": "2.5.1",
            "notes": "https://github.com/anomalyco/opencode/releases/tag/v2.6.7"})

    def test_nothing_is_printed_when_there_is_nothing_new(self):
        same = {"https://api.github.com/repos/anomalyco/opencode/releases/latest": b'{"tag_name": "v2.5.1"}'}
        self.assertEqual(self.run_command("opencode", fetch=upstream(same)), (0, ""))


class RealRepo(unittest.TestCase):
    def test_every_followed_tool_has_a_dockerfile_the_bump_can_rewrite(self):
        catalog = images.load(REPO)
        for alias in bump.CODING_AGENTS:
            with self.subTest(alias=alias):
                version = next(t["version"] for t in catalog["tools"] if t["alias"] == alias)
                with open(os.path.join(REPO, images.TOOLS_DIR, alias, "Dockerfile")) as f:
                    text = f.read()
                rewritten = bump.rewrite(text, "9.9.9", {"amd64": "ab" * 32, "arm64": "cd" * 32})
                self.assertIn("ARG VERSION=9.9.9\n", rewritten)
                self.assertNotIn(version, rewritten)
                self.assertIn(f"sha={'ab' * 32} ;;", rewritten)
                self.assertIn(f"sha={'cd' * 32} ;;", rewritten)


if __name__ == "__main__":
    unittest.main()
