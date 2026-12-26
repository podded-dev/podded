# Releases

Tagging a version builds the installer package and publishes it, with its checksum, to the
public repo `jeremy-marcillaud/private-ai-releases`. Nobody builds or uploads by hand.

## What is in the package

`private-ai-<version>.tar.gz` has one top-level folder `private-ai-<version>/` with
`installer/` and `agent/` side by side (`install.sh` looks for `../agent/private_ai_agent.py`),
plus `LICENSE` and `VERSION`. Only git-tracked files are packaged, without tests
(`installer/tests/`, `agent/test_*.py`), `__pycache__`, `installer/test-small/`, `.env*` files
or `*.example.yaml`. The build is deterministic: the same source gives the same checksum.
`private-ai-<version>.tar.gz.sha256` is in `sha256sum` format.

The build fails, and no release is created, if `LICENSE` is missing or the package contains
a private key, a `.env` file, or a string shaped like `sk-`, `agk_`, `enr_` (followed by token
characters) or `-----BEGIN`.

## The releases repo's own README

`release/releases-repo/README.md` is what `private-ai-releases` shows on its front page. That
repo holds downloads and no source, so its README had nothing keeping it honest and it drifted:
it claimed x86_64 only, long after `install.sh` and the pod images handled arm64 as well (#157).
It is kept here instead, pushed by the Release workflow on each tag, and
`release/test_releases_readme.py` fails if it names fewer architectures than `install.sh` accepts.
Editing it on `private-ai-releases` is pointless: the next tag overwrites it.

## Why the pod images are not published by the tag

The **Pod images** workflow publishes on `push: main`, not on the tag, and the catalog it pins
is what the tag packages. That is deliberate: see ADR 10.

## Cut a release

1. Make sure `main` is green and `LICENSE` is up to date.
2. Tag and push: `git tag v0.1.0 && git push origin v0.1.0`.
3. Wait for the **Release** workflow. It appears as a release on `private-ai-releases` with
   the two files, and that repo's README is brought in step with this one.
4. Add the release to the release catalog, `dashboard/lib/releases.ts`: its version, newest first,
   and what changed, written for the person deciding whether to update their machine. The dashboard
   shows these notes under the Update button (ADR 9); a release missing from the catalog still
   installs, it just has nothing to say for itself.
5. Set the new version and the checksum (the content of the `.sha256` file) in the dashboard's
   environment, so the dashboard `/install.sh` fetches that pinned version (see the dashboard
   `/install.sh` ticket, #102). This is also the release the dashboard offers installed machines.

## One-time setup

Create a fine-grained personal access token limited to the `private-ai-releases` repo with
**Contents: read and write**, and store it as the repository secret `RELEASES_REPO_TOKEN` in
this repo. The workflow never prints it.

## Try it locally

```
python3 -m unittest discover -s release
python3 release/build_release.py 0.0.0-local /tmp/out
```
