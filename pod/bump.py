#!/usr/bin/env python3
"""Proposes the latest version of an AI coding agent in the tool catalog (#357). See pod/README.md.

Usage: pod/bump.py list | <alias>

  list     the tools it follows, as a JSON list (the workflow runs one job for each)
  <alias>  if upstream has a newer version than the catalog: write it and its checksums into the
           tool's Dockerfile, keep the version it replaces as `<alias>-previous`, give the catalog
           the new tag (as `images.py retag`), and print what changed as JSON. Otherwise print nothing.

The Tool catalog bump workflow runs it every day and opens a pull request with the result; a person merges
it. Nothing here builds or publishes an image: the pull request's CI does.
"""
import base64
import binascii
import json
import os
import re
import sys
import urllib.request

import images

NPM = "https://registry.npmjs.org"
# Plain numbers only: no pre-release, and nothing that could be more than a version once written into a
# Dockerfile or a branch name.
VERSION = re.compile(r"^\d+(\.\d+){1,3}$")
ARCHITECTURES = {"amd64": "x64", "arm64": "arm64"}  # Docker's name: upstream's


class BumpError(Exception):
    """The bump cannot be made. The message says why, for the workflow's log."""


def http_get(url):
    headers = {"User-Agent": "catalog-bump"}
    # The GitHub API gives a runner's shared address very few anonymous requests.
    if url.startswith("https://api.github.com/") and os.environ.get("GITHUB_TOKEN"):
        headers["Authorization"] = f"Bearer {os.environ['GITHUB_TOKEN']}"
    with urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=60) as response:
        return response.read()


def npm_latest(package):
    return lambda fetch: json.loads(fetch(f"{NPM}/{package}/latest"))["version"]


def npm_checksums(package, version_template):
    """Each architecture's sha512, in hex as the Dockerfile checks it, from npm's dist.integrity.
    `package` and `version_template` name the platform build ({arch} and {version} filled in)."""
    def checksums(fetch, new):
        found = {}
        for docker_arch, arch in ARCHITECTURES.items():
            url = f"{NPM}/{package.format(arch=arch)}/{version_template.format(version=new, arch=arch)}"
            integrity = json.loads(fetch(url))["dist"]["integrity"]
            if not integrity.startswith("sha512-"):
                raise BumpError(f"{url}: its integrity is not a sha512")
            try:
                found[docker_arch] = base64.b64decode(integrity[len("sha512-"):], validate=True).hex()
            except binascii.Error:
                raise BumpError(f"{url}: its integrity is not base64") from None
        return found
    return checksums


def github_latest(repo):
    """The latest release that is neither a draft nor a pre-release, by its tag `v<version>`."""
    def latest(fetch):
        tag = json.loads(fetch(f"https://api.github.com/repos/{repo}/releases/latest"))["tag_name"]
        return tag[1:] if tag.startswith("v") else tag
    return latest


def github_checksums(repo, asset):
    """Each architecture's sha256 from the release's own SHA256SUMS file."""
    def checksums(fetch, new):
        text = fetch(f"https://github.com/{repo}/releases/download/v{new}/SHA256SUMS").decode()
        sums = {name.lstrip("*"): value for value, name in
                (line.split() for line in text.splitlines() if len(line.split()) == 2)}
        found = {}
        for docker_arch, arch in ARCHITECTURES.items():
            name = asset.format(arch=arch)
            if name not in sums:
                raise BumpError(f"release v{new} of {repo} has no {name} in its SHA256SUMS")
            found[docker_arch] = sums[name]
        return found
    return checksums


# The tools followed: where the latest version is read, where its checksums are, and its release notes.
CODING_AGENTS = {
    "claude-code": {
        "latest": npm_latest("@anthropic-ai/claude-code"),
        "checksums": npm_checksums("@anthropic-ai/claude-code-linux-{arch}", "{version}"),
        "notes": "https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md",
    },
    "codex": {
        "latest": npm_latest("@openai/codex"),
        "checksums": npm_checksums("@openai/codex", "{version}-linux-{arch}"),
        "notes": "https://github.com/openai/codex/releases/tag/rust-v{version}",
    },
    "opencode": {
        "latest": github_latest("anomalyco/opencode"),
        "checksums": github_checksums("anomalyco/opencode", "opencode-linux-{arch}.tar.gz"),
        "notes": "https://github.com/anomalyco/opencode/releases/tag/v{version}",
    },
}


def numbers(version):
    return tuple(int(part) for part in version.split("."))


def rewrite(dockerfile, version, checksums):
    """The Dockerfile building `version`: its ARG VERSION, and the `sha=` of each architecture's line."""
    def replace(pattern, value, what):
        nonlocal dockerfile
        dockerfile, count = re.subn(pattern, lambda found: found.group(1) + value, dockerfile, flags=re.MULTILINE)
        if count != 1:
            raise BumpError(f"the Dockerfile has {count} {what}, expected one")
    replace(r"^(ARG VERSION=)\S+$", version, "ARG VERSION lines")
    for arch, checksum in checksums.items():
        replace(rf"^(\s*{arch}\).*\bsha=)[0-9a-f]+", checksum, f"`sha=` for {arch}")
    return dockerfile


def bump(root, alias, fetch=http_get):
    """Writes the latest version of one tool. Returns what changed, or None when the catalog is up to date."""
    if alias not in CODING_AGENTS:
        raise BumpError(f"{alias} is not followed: one of {', '.join(CODING_AGENTS)}")
    upstream = CODING_AGENTS[alias]
    catalog = images.load(root)
    entry = next(t for t in catalog["tools"] if t["alias"] == alias)
    old = entry["version"]
    new = upstream["latest"](fetch)
    if not isinstance(new, str) or not VERSION.fullmatch(new):
        raise BumpError(f"{alias}: upstream's latest version is {new!r}, not plain numbers")
    if numbers(new) <= numbers(old):
        return None
    checksums = upstream["checksums"](fetch, new)
    for arch, checksum in checksums.items():
        if not re.fullmatch(r"[0-9a-f]{64}|[0-9a-f]{128}", checksum):
            raise BumpError(f"{alias} {new}: the {arch} checksum is not a sha256 or a sha512")

    path = os.path.join(root, images.TOOLS_DIR, alias, "Dockerfile")
    with open(path) as f:
        dockerfile = rewrite(f.read(), new, checksums)
    with open(path, "w") as f:
        f.write(dockerfile)

    kept = next((t for t in catalog["tools"] if t.get("previousOf") == alias), None)
    if entry["digest"]:  # a version never published (its build failed on main) is no version to step back to
        kept = {**entry, "alias": f"{alias}-previous", "previousOf": alias}
        tools = [t for t in catalog["tools"] if t.get("previousOf") != alias]
        tools.insert(tools.index(entry) + 1, kept)
        catalog["tools"] = tools
    entry["version"] = new
    images.save(root, catalog)
    images.retag(root)
    return {"alias": alias, "name": entry.get("name", alias), "from": old, "to": new,
            "previous": kept["version"] if kept else None,
            "notes": upstream["notes"].format(version=new)}


def main(argv, root, fetch=http_get):
    command = argv[1] if len(argv) == 2 else None
    if command == "list":
        print(json.dumps(list(CODING_AGENTS)))
        return 0
    if command is None or command.startswith("-"):
        print(__doc__, file=sys.stderr)
        return 2
    try:
        found = bump(root, command, fetch)
    except BumpError as error:
        print(error, file=sys.stderr)
        return 1
    if found:
        print(json.dumps(found))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv, os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))))
