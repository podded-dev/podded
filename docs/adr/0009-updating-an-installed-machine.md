# 9. Updating an installed machine: the client chooses the release, the agent fetches it

Status: accepted (ticket #179)

## Context

Nothing updated an installed machine. A release was a tarball on GitHub, every machine kept running
whatever it was installed with, and the only way forward was someone re-running `install.sh` by hand
on each one.

That cost real time: a machine on v0.4.0 failed every pod because its catalog predated digest
pinning, and neither the machine nor the dashboard said which version it ran.

Updating re-renders the pods, so Kubernetes replaces them and any running SSH or agent session is
lost. That is not something to do to a developer without them picking the moment, and a machine that
replaces its own software silently sits badly with "runs entirely on your own machine".

## Decision

**Manual, per installation, and the client chooses.** The dashboard offers an Update button on one
installation at a time; nothing applies on its own. The dashboard never connects to a machine, so
the button only records an intent, which the agent picks up on its next poll, exactly like settings
(ADR 1).

1. **The machine says which release it runs.** `install.sh` reads the release package's `VERSION`
   file (`$HERE/../VERSION`, written by `release/build_release.py`) and writes
   `PRIVATE_AI_RELEASE_VERSION` into `agent.env`. The agent sends it as Contract 2
   `release_version`, optional: an agent from before this, or one installed from a checkout, sends
   none, and the dashboard shows "not reported" rather than guessing.

2. **The dashboard records a target release per installation**, never fleet-wide:
   `installations.target_release_version` and `target_release_sha256`, written together with
   `target_release_at`. Both values are copied from the dashboard's own
   `PRIVATE_AI_RELEASE_VERSION` / `PRIVATE_AI_RELEASE_SHA256` — the same release `/install.sh`
   serves. `setTargetRelease` takes no version parameter: a caller only names the machine, so
   nothing a browser sends can decide what a machine installs as root.

   The checksum is stored rather than looked up when the agent asks, so moving the dashboard on to a
   newer release never changes what a machine already told to update was told to install.

3. **Contract 2 gets `GET /api/agent/release`**: `200 {version, sha256, url}` with the release this
   installation was told to run, or `204` when nobody chose one. The agent asks on every poll, with
   its key, and the answer is for the installation that key belongs to and no other. `url` is built
   from `PRIVATE_AI_RELEASE_BASE_URL` in one place (`releasePackageUrl`), the same layout the
   bootstrap script reads.

4. **The agent verifies the checksum before anything in the package is unpacked or run.** It
   downloads the package to a temporary file, hashes it as it reads, refuses a body shorter than
   the server said it would send, and deletes the file unless the hash matches. Only then is it
   unpacked, and only a complete folder (with both `installer/install.sh` and
   `agent/private_ai_agent.py`) ever gets its final name under `/opt/private-ai/release/<version>/`,
   so the folder existing means "this package matched its checksum" — the same rule the bootstrap
   script follows, which also lets an interrupted update be retried without downloading again. A
   folder that is there but incomplete is not one of ours, so it is removed and fetched again
   rather than left to block every later update.

   Past that point the guarantee is the root-owned folder under `/opt/private-ai`, as it already is
   for the installer this very agent was started from: an attacker who can write there has the
   machine regardless.

5. **It runs the new release's own installer**, `install.sh --no-check`, with the files the agent
   rendered from validated settings in chat mode. `install.sh` keeps the machine's mode, replaces
   the agent on disk and rewrites `agent.env`. The agent then **stops**; systemd (`Restart=always`)
   starts it again on the new code, and the new agent reports in with its own version.

6. **A failed update is reported and retried with backoff**, not on every poll:
   `update_download_failed`, `update_checksum_mismatch`, `update_package_invalid`,
   `update_unpack_failed`, `update_install_failed`, `update_install_timeout`. The machine keeps
   running what it had.

7. **The dashboard shows what a client needs to decide**: the version running, the version
   available, and what changed — the notes of every release in between, from the release catalog
   (`dashboard/lib/releases.ts`, in the repository like the model and tool catalogs). Without that,
   manual becomes never, and every stale machine turns into a support case on a version long since
   fixed.

## Why the checksum matters most

The agent runs `install.sh` as root, and the agent is the only way into the machine. A truncated or
swapped download that was run would be broken root code on a client's machine, and recovery would be
manual, because the thing that just broke is the only way in. With the check, a bad fetch is a
refused update and a failed status, and the machine keeps running.

The agent checks the three values again itself (version, checksum, download address) even though the
dashboard already validated them: what they guard is a root install on someone else's machine.
Redirects are followed, because release packages are published behind a CDN, but only to an address
the agent would have fetched from in the first place. That is `https`, or `http` to the machine
itself — the same loopback exception the agent already makes for the dashboard URL, which is what
lets it be tested and run against a local mirror. The dashboard itself only ever sends `https`.

## Why per installation

v0.5.0 shipped a bug where pods got no egress proxy environment and could reach nothing (#178). It
reached one machine because updates were manual. A fleet-wide switch would have taken every client
out at once. Per-installation targets let one machine move first and be confirmed before the next.

## What the button must say

> Pods will restart. Work in `/home` is kept; running sessions and anything installed outside
> `/home` are lost.

`/home` is a PVC and survives. The SSH host key is a Secret made once, so a pod's fingerprint does
not change (ADR 7). `/opt/tools` is an EmptyDir rebuilt by the init containers.

## Two things left as they are, on purpose

- **The download address is rebuilt when the agent asks**, from the dashboard's current
  `PRIVATE_AI_RELEASE_BASE_URL`, while the version and checksum come from the stored row. Moving
  the base address while a machine is mid-update therefore points it somewhere else — but the
  stored checksum still has to match, so it fails closed, as a refused update, never a wrong
  install. Storing the address too would pin a host that may legitimately have moved.
- **A target that is behind what the machine runs is installed anyway.** The ticket says "if they
  differ", and a deliberate rollback to a known-good release is exactly what a client wants the
  morning after a bad one.

## Consequences

- A machine whose agent predates this never asks for a release, so it never updates itself. It shows
  "Not reported" and needs one manual `install.sh` (see the runbook for moving installed machines).
- The release catalog must gain an entry when a version is tagged, or the dashboard offers an update
  it can say nothing about. It still installs; there are simply no notes.
- `Release.security` exists and is unused: a privilege-escalation fix can be made to stand out
  later, and perhaps applied without asking, without redesigning this.
- Fixtures: `contract/api/release-response.json`, `invalid-release-response-*.json` and
  `status-request-ok-with-release.json`.
