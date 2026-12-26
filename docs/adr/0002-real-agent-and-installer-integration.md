# 2. The real agent runs on the host and applies settings by re-running the installer

Status: accepted

## Context

The dashboard is only useful once a real **agent** runs on the client's machine and the installer can
use it (issue #37). The dashboard side of Contract 2 and the two renderers (`renderGroupsTxt`,
`renderValuesYaml`, TypeScript, 68 lines in total) exist. The agent does not, and the mock agent
(`dashboard/tools/mock-agent`) is empty. This ADR changes no contract.

What the installer does today, and what constrains the design:

- The **lockdown** is `default-deny-egress` on every pod of the `private-ai` namespace
  (`chart/templates/lockdown.yaml`). A pod cannot reach the dashboard, and the lockdown must stay
  non-configurable.
- `install.sh` is safe to re-run and already accepts `--groups FILE`. It lifts the lockdown while a new
  model downloads. But if a download fails it exits with the lockdown still off.
- `scripts/setup-keys.sh` creates a gateway key only for a group that has none. It never updates the
  models of an existing group's key and never removes the key of a deleted group.
- `selfcheck.sh` hard-codes the groups `hr` and `it` and the models `qwen-1.5b` and `qwen-0.5b`.
- The dashboard already shows administrators `sudo ./install.sh --agent-token <token>`
  (`dashboard/app/(app)/installations/new/install-command.ts`). An **enrollment token** lives 24 hours
  and install can take a long time (model downloads).
- The machine has `bash` and `python3` (required by `install.sh`), and probably no Node.

## Decision

**Where it runs.** The agent is a systemd service on the host (`private-ai-agent`), not a pod: a pod would
need an egress hole in the lockdown to call the dashboard. It runs as root in V1, because it runs the
installer.

**What it is.** One Python 3 file using only the standard library, in `agent/`. No runtime to install and
no build or release pipeline. The renderers are reimplemented in it, and shared fixtures keep them
identical (below).

**Enrollment.** `install.sh --agent-token enr_...` enrolls right after the preflight checks, because the
token expires before a long install could finish, and starts the service at the very end, once the stack
is up. The token may also come from `PRIVATE_AI_ENROLLMENT_TOKEN`, so it can stay out of shell history; it
is never written to disk or logged. The flag stays as the dashboard shows it, so the dashboard needs no
change. When a token is given, the installer enrolls and replaces any agent key already on the machine, so a
machine whose key was revoked can be enrolled again with a new token. Without a token, an existing key is
kept and enrollment is skipped.

**Agent key.** `/etc/private-ai/agent.key`, mode `0600`, owned by root. Not a Kubernetes secret: no pod needs
it. Never printed or logged. A lost key means revoking the installation in the dashboard and enrolling
again.

**Polling.** `GET /api/agent/settings?known_version=N` every 30 to 60 seconds with jitter. `N` is the last
version applied successfully, kept in `/var/lib/private-ai/agent-state.json` (written to a temporary file
and renamed, so a crash never leaves it half written). 304 and 204 mean do nothing. After a 401 (the key was
revoked) the agent stops applying settings, polls every 10 minutes and logs it locally; it does not exit,
so systemd does not restart it in a loop. A revoked key never works again: the machine reconnects only
through a new enrollment. Contract 2 gets this documented (ticket 10).

**Applying a version.**
1. Validate with the agent's own copy of the Contract 1 rules. Refuse an invalid version and report
   `error`.
2. Render `groups.txt` and a **models override file** (the `models:` block only) with the same output as
   the dashboard renderers, into `/etc/private-ai/`.
3. Run `install.sh --groups /etc/private-ai/groups.txt --values /etc/private-ai/models.values.yaml
   --no-check`. `chart/values.yaml` is never edited in place: the shipped file also carries sizes, image
   versions and the lockdown switch, and an override file (`helm -f`) keeps upgrades simple. When these
   two files exist, a plain `./install.sh` run by a person uses them too, so a manual re-run never reverts
   the machine to the shipped models.
4. Report `applying` before and `ok` or `error` after, with a `code` and a message of at most 200
   characters. The state file moves to the new version only on `ok`. After an `error` the same version is
   retried with exponential backoff capped at one hour, never on every poll.
5. Contract 2 requires a `selfcheck` object in every status report. Before any check has run, the agent
   sends zero counts, no checks, and `lockdown_enabled` read from the cluster. After applying a version it
   runs `selfcheck.sh --json` (in workspace mode too, since #156, where a report also follows a change to
   the pods: every report carries what the checks last said). As the glossary says, this is reported by
   the machine and is not proof.

**Trust.** The dashboard is trusted to decide settings, but not to run commands. The agent runs as root,
so it only ever runs the installer with fixed arguments and with files it validated and rendered itself;
it never executes anything the dashboard sends.

**The installer must change first.** Applying settings does not work with today's scripts, so these are
decisions about the installer, not about the agent:
- `setup-keys.sh` reconciles keys: it updates the models of an existing group's key and removes the key of
  a group that is gone.
- `install.sh` re-applies the lockdown when a model download fails, and the agent reports
  `lockdown_enabled` truthfully.
- `install.sh` takes `--values FILE` and passes it to `helm template` (which models to download) and to
  `helm upgrade` (what is applied).
- `selfcheck.sh` reads the groups and models from the groups file and the chart values instead of
  hard-coding them, and gets a `--json` mode that prints the Contract 2 `selfcheck` object.
- `install.sh` copies the agent next to a small config file recording where the installer and chart live,
  and `uninstall.sh` removes the service, `/etc/private-ai/` and `/var/lib/private-ai/`.

**No drift.** Shared **fixtures** at the repository root (`contract/`) hold: Contract 1 example and invalid
settings, the expected `groups.txt` and models override output (including the quoting edge cases of
`renderValuesYaml`: names starting with a digit, `yes`, `no`, `true`, `null`), and sample Contract 2
requests and responses. The dashboard (zod schemas and renderers), the mock agent and the real agent all
test against them. The golden files that live in `dashboard/lib/render/golden/` move there. A final
live test runs the real agent against a running dashboard.

## Alternatives considered

- **Agent as a pod in the chart.** Needs an egress exception in the lockdown. Rejected.
- **The dashboard sends the rendered files.** No duplicated renderer, but it changes Contract 2, couples
  the installer's file format to dashboard deploys, and the agent would apply files it did not validate.
  Revisit if the fixtures prove too weak to keep two renderers in step.
- **Agent in TypeScript** sharing `lib/contracts` and `lib/render`. One source of truth, but a Node runtime
  on every client machine.
- **Agent in Go.** A static binary, but it needs a build and release pipeline and signing for little gain at
  this size.
- **Editing `chart/values.yaml` in place**, as #37 sketches. Rejected for the reason above.

## Consequences

- The renderers exist twice. The fixtures are what keep them identical, so that test is a first-class
  deliverable.
- Settings reach a machine within one polling interval plus install time. Model downloads can take long;
  the dashboard already shows `applying`.
- Every change that adds a model lifts the lockdown for the whole namespace while it downloads. That is
  already how the installer works and is documented in its README. It is now triggered remotely, so the
  window is worth narrowing later.
- Settings change only through the installer, so there is one code path: the one an administrator could
  run by hand.
- The agent needs the internet permanently, not only once, to reach the dashboard.

## Decisions on the open questions

1. **Language:** Python.
2. **After a 401 (key revoked):** stop applying, keep polling every 10 minutes, log it locally.
