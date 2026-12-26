#!/usr/bin/env python3
"""Keeps the tool catalog in step with the pod images. See pod/README.md.

Usage: pod/images.py check | retag | matrix | pin

  check   fail if the catalog and the image sources disagree (CI runs it)
  retag   after changing an image: write its new tag in the catalog and clear its digest
  matrix  the images to build, as JSON for the CI workflow
  pin     write the registry digest of every image tag into the catalog (after CI published them)

An image's tag is `<version>-<hash>`, the hash covering every file it is built from. Changing a
Dockerfile therefore gives a new tag, which CI publishes once, and the old tag never changes.
"""
import hashlib
import json
import os
import re
import subprocess
import sys

CATALOG = "dashboard/lib/tool-catalog.data.json"
BASE_DIR = "pod/base"
GIT_RELAY_DIR = "pod/git-relay"
PREVIEW_LOGS_DIR = "pod/preview-logs"
SECRET_BROKER_DIR = "pod/secret-broker"
AGENT_ACTIONS_DIR = "pod/agent-actions"
MCP_RELAY_DIR = "pod/mcp-relay"
TOOLS_DIR = "pod/tools"
INSTALL_SCRIPT = "pod/tools/install-tool.sh"
VERSION_ARG = re.compile(r"^ARG VERSION=(\S+)$", re.MULTILINE)


def load(root):
    with open(os.path.join(root, CATALOG)) as f:
        return json.load(f)


def save(root, catalog):
    with open(os.path.join(root, CATALOG), "w") as f:
        f.write(json.dumps(catalog, indent=2, ensure_ascii=False) + "\n")


def files_under(root, rel):
    found = []
    for dirpath, dirnames, filenames in os.walk(os.path.join(root, rel)):
        # Bytecode from running the tests (git-relay/relay.py, preview-logs/server.py, agent-actions/collector.py) is not built into an image.
        dirnames[:] = sorted(d for d in dirnames if d != "__pycache__")
        for name in sorted(filenames):
            found.append(os.path.relpath(os.path.join(dirpath, name), root).replace(os.sep, "/"))
    return found


# The images that are not tools, each built from its own folder: (name, catalog key, folder).
SERVICES = [("base", "base", BASE_DIR), ("git-relay", "gitRelay", GIT_RELAY_DIR),
            ("preview-logs", "previewLogs", PREVIEW_LOGS_DIR), ("secret-broker", "secretBroker", SECRET_BROKER_DIR),
            ("agent-actions", "agentActions", AGENT_ACTIONS_DIR), ("mcp-relay", "mcpRelay", MCP_RELAY_DIR)]


def sources(root, name, is_tool):
    """The files an image is built from: its folder, plus the shared install script for a tool."""
    if not is_tool:
        return files_under(root, {n: folder for n, _, folder in SERVICES}[name])
    return files_under(root, f"{TOOLS_DIR}/{name}") + [INSTALL_SCRIPT]


def source_hash(root, name, is_tool):
    digest = hashlib.sha256()
    for rel in sources(root, name, is_tool):
        with open(os.path.join(root, rel), "rb") as f:
            content = f.read()
        digest.update(rel.encode() + b"\0" + hashlib.sha256(content).digest())
    return digest.hexdigest()[:12]


def is_previous(tool):
    """Whether a tool is a previous version (#357): a role names it as `<alias>-previous` to step back from a
    broken version. It keeps the tag and digest it was published with, since its Dockerfile has moved on: it is
    never built, tagged or pinned again."""
    return "previousOf" in tool


def entries(catalog):
    """(name, entry, is_tool) for each image built from this repository: the base image, the git relay, the
    logs server, the secret broker, the agent actions collector and the MCP relay, then each tool. Not the
    previous versions."""
    return ([(name, catalog[key], False) for name, key, _ in SERVICES]
            + [(t["alias"], t, True) for t in catalog["tools"] if not is_previous(t)])


def check_previous(catalog):
    errors = []
    current = {t["alias"]: t for t in catalog["tools"] if not is_previous(t)}
    seen = set()
    for entry in filter(is_previous, catalog["tools"]):
        alias, of = entry["alias"], entry["previousOf"]
        if of not in current:
            errors.append(f"{alias}: the previous version of {of}, which is not a tool of the catalog")
            continue
        if of in seen:
            errors.append(f"{of}: its previous version is listed twice")
        seen.add(of)
        if alias != f"{of}-previous":
            errors.append(f"{alias}: the previous version of {of} is named {of}-previous")
        if entry["image"] != current[of]["image"]:
            errors.append(f"{alias}: its image is {of}'s, {current[of]['image']}")
        if not entry["tag"].startswith(f"{entry['version']}-"):
            errors.append(f"{alias}: the tag {entry['tag']} is not of version {entry['version']}")
        if not entry["digest"]:
            errors.append(f"{alias}: a previous version is never published again, so it needs its digest")
    return errors


def tag_for(root, name, entry, is_tool):
    return f"{entry['version']}-{source_hash(root, name, is_tool)}"


def check(root):
    catalog = load(root)
    errors = []
    folders = {
        name for name in os.listdir(os.path.join(root, TOOLS_DIR))
        if os.path.isdir(os.path.join(root, TOOLS_DIR, name))
    }
    aliases = {t["alias"] for t in catalog["tools"]}
    for name in sorted(folders - aliases):
        errors.append(f"{TOOLS_DIR}/{name}/ has no entry in {CATALOG}")
    errors += check_previous(catalog)
    for name, entry, is_tool in entries(catalog):
        if is_tool:
            if name not in folders:
                errors.append(f"{name}: in the catalog but {TOOLS_DIR}/{name}/ does not exist")
                continue
            with open(os.path.join(root, TOOLS_DIR, name, "Dockerfile")) as f:
                found = VERSION_ARG.search(f.read())
            built = found.group(1) if found else None
            if built != entry["version"]:
                errors.append(f"{name}: the catalog says version {entry['version']}, "
                              f"the Dockerfile builds {built} (ARG VERSION)")
                continue
        if entry["tag"] != tag_for(root, name, entry, is_tool):
            errors.append(f"{name}: its files changed since tag {entry['tag']}; "
                          f"run `python3 pod/images.py retag` and commit the catalog")
    return errors


def retag(root):
    catalog = load(root)
    for name, entry, is_tool in entries(catalog):
        if is_tool and not os.path.isdir(os.path.join(root, TOOLS_DIR, name)):
            continue
        tag = tag_for(root, name, entry, is_tool)
        if entry["tag"] != tag:
            entry["tag"] = tag
            entry["digest"] = None
    save(root, catalog)


def ref(catalog, entry):
    return f"{catalog['registry']}/{entry['image']}:{entry['tag']}"


def matrix(root):
    catalog = load(root)
    found = []
    folders = {name: folder for name, _, folder in SERVICES}
    for name, entry, is_tool in entries(catalog):
        if is_tool:
            found.append({"name": name, "context": "pod", "dockerfile": f"{TOOLS_DIR}/{name}/Dockerfile"})
        else:
            found.append({"name": name, "context": folders[name], "dockerfile": f"{folders[name]}/Dockerfile"})
        found[-1]["image"] = entry["image"]
        found[-1]["ref"] = ref(catalog, entry)
    return found


def registry_digest(image_ref):
    """The multi-architecture index digest of a published tag, or None if the registry has no such tag."""
    result = subprocess.run(
        ["docker", "buildx", "imagetools", "inspect", image_ref, "--format", "{{json .Manifest}}"],
        capture_output=True, text=True)
    if result.returncode != 0:
        return None
    return json.loads(result.stdout)["digest"]


def pin(root, resolve=registry_digest):
    """Writes the digest of every published tag. Returns the references not published yet."""
    catalog = load(root)
    missing = []
    for _, entry, _ in entries(catalog):
        digest = resolve(ref(catalog, entry))
        if digest is None:
            # Kept as it is: a registry that cannot be reached must not unpin a published image.
            missing.append(ref(catalog, entry))
        else:
            entry["digest"] = digest
    save(root, catalog)
    return missing


def main(argv, root):
    command = argv[1] if len(argv) == 2 else None
    if command == "check":
        errors = check(root)
        for error in errors:
            print(error, file=sys.stderr)
        return 1 if errors else 0
    if command == "matrix":
        print(json.dumps(matrix(root)))
        return 0
    if command == "pin":
        missing = pin(root)
        for image_ref in missing:
            print(f"not published yet (no digest): {image_ref}", file=sys.stderr)
        return 1 if missing else 0
    if command == "retag":
        retag(root)
        return 0
    print(__doc__, file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv, os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))))
