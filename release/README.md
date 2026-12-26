# Releases

Tagging a version builds the installer package and publishes it, with its checksum, as a release of
this repository. Nobody builds or uploads by hand.

Releases up to 0.9.0 are in `jeremy-marcillaud/private-ai-releases`, from before this repository was
public. That repository stays: it is where those versions are downloaded.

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

## Why the pod images are not published by the tag

The **Pod images** workflow publishes on `push: main`, not on the tag, and the catalog it pins
is what the tag packages. That is deliberate: see ADR 10.

## Cut a release

1. Make sure `main` is green and `LICENSE` is up to date.
2. Tag and push: `git tag v0.1.0 && git push origin v0.1.0`.
3. Wait for the **Release** workflow. The release appears on this repository with the two files.
4. Add the release to the release catalog, `dashboard/lib/releases.ts`: its version, newest first,
   and what changed, written for the person deciding whether to update their machine. The dashboard
   shows these notes under the Update button (ADR 9); a release missing from the catalog still
   installs, it just has nothing to say for itself.
5. Set the new version and the checksum (the content of the `.sha256` file) in the dashboard's
   environment, so the dashboard `/install.sh` fetches that pinned version (see the dashboard
   `/install.sh` ticket, #102). This is also the release the dashboard offers installed machines.

## Try it locally

```
python3 -m unittest discover -s release
python3 release/build_release.py 0.0.0-local /tmp/out
```
