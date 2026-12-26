#!/usr/bin/env python3
"""Builds the installer package private-ai-<version>.tar.gz and its .sha256.

Usage: release/build_release.py <version> <output-dir> [source-root]

The package holds installer/ and agent/ side by side (install.sh looks for
../agent/private_ai_agent.py), the tool catalog at its repository path (install.sh copies it
next to the agent), plus LICENSE and VERSION. Only git-tracked files are
packaged, minus tests. The build is deterministic: sorted entries, fixed timestamp,
root ownership. It fails, writing nothing, if LICENSE is missing or a secret is found.
"""
import gzip
import hashlib
import io
import os
import re
import subprocess
import sys
import tarfile

INCLUDED_DIRS = ("installer/", "agent/")
INCLUDED_FILES = ("dashboard/lib/tool-catalog.data.json",)
EXCLUDED_PARTS = {"tests", "__pycache__", "test-small"}
SECRET_PATTERNS = [
    re.compile(rb"sk-[A-Za-z0-9_-]{8,}"),
    re.compile(rb"agk_[A-Za-z0-9_-]{8,}"),
    re.compile(rb"enr_[A-Za-z0-9_-]{8,}"),
    re.compile(rb"-----BEGIN"),
    re.compile(rb"AGE-SECRET-KEY-1"),  # an age identity, such as a machine key (ADR 16)
]
MTIME = 0


class BuildError(Exception):
    pass


def is_packaged(path):
    if path in INCLUDED_FILES:
        return True
    if not path.startswith(INCLUDED_DIRS):
        return False
    parts = path.split("/")
    name = parts[-1]
    if EXCLUDED_PARTS.intersection(parts[:-1]):
        return False
    if name.startswith(".env"):
        return False
    if re.fullmatch(r"test_.*\.py", name):
        return False
    if name.endswith(".example.yaml"):  # documentation of a secret's shape, not used on a machine
        return False
    return True


def tracked_files(root):
    out = subprocess.run(
        ["git", "-C", root, "ls-files", "-s", "-z"], check=True, capture_output=True
    ).stdout
    # Each entry is "<mode> <object> <stage>\t<path>"; the git mode keeps the build independent of the machine.
    entries = (e.split("\t", 1) for e in out.decode().split("\0") if e)
    return {path: 0o755 if meta.startswith("100755") else 0o644 for meta, path in entries}


def collect(root):
    license_path = os.path.join(root, "LICENSE")
    if not os.path.isfile(license_path):
        raise BuildError("LICENSE is missing")
    files = {p: mode for p, mode in tracked_files(root).items() if is_packaged(p)}
    files["LICENSE"] = 0o644
    return files


def scan(name, data):
    for pattern in SECRET_PATTERNS:
        if pattern.search(data):
            # Never echo the matched text.
            raise BuildError(f"{name} matches the secret pattern {pattern.pattern.decode()}")


def build(version, out_dir, root="."):
    root = os.path.abspath(root)
    prefix = f"private-ai-{version}"
    files = collect(root)
    contents = {}
    modes = {}
    for rel, mode in files.items():
        with open(os.path.join(root, rel), "rb") as f:
            contents[rel] = f.read()
        modes[rel] = mode
        scan(rel, contents[rel])
    contents["VERSION"] = f"{version}\n".encode()
    modes["VERSION"] = 0o644

    raw = io.BytesIO()
    with tarfile.open(fileobj=raw, mode="w", format=tarfile.PAX_FORMAT) as tar:
        for rel in sorted(contents):
            info = tarfile.TarInfo(f"{prefix}/{rel}")
            info.size = len(contents[rel])
            info.mode = modes[rel]
            info.mtime = MTIME
            info.uid = info.gid = 0
            info.uname = info.gname = "root"
            tar.addfile(info, io.BytesIO(contents[rel]))

    os.makedirs(out_dir, exist_ok=True)
    archive = os.path.join(out_dir, f"{prefix}.tar.gz")
    with open(archive, "wb") as f:
        with gzip.GzipFile(filename="", mode="wb", fileobj=f, mtime=MTIME) as gz:
            gz.write(raw.getvalue())
    with open(archive, "rb") as f:
        digest = hashlib.sha256(f.read()).hexdigest()
    with open(archive + ".sha256", "w") as f:
        f.write(f"{digest}  {os.path.basename(archive)}\n")
    return archive


def main(argv):
    if len(argv) not in (3, 4):
        print(__doc__, file=sys.stderr)
        return 2
    version = argv[1].removeprefix("v")
    if not re.fullmatch(r"[0-9A-Za-z][0-9A-Za-z.+-]*", version):
        print(f"invalid version: {argv[1]}", file=sys.stderr)
        return 2
    try:
        archive = build(version, argv[2], argv[3] if len(argv) == 4 else ".")
    except BuildError as e:
        print(f"release build failed: {e}", file=sys.stderr)
        return 1
    print(archive)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
