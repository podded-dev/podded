# 5. Workspace mode: controlled pods for AI coding agents

Status: accepted (ticket #143)

## Context

Hosting models on the client's machine costs too much, and the strongest thing already built is the
machine control: the lockdown, the agent, the dashboard and the signed releases. A second product
mode reuses it to give each developer a sealed environment (a **pod**) where AI coding agents such as
Claude Code or Codex run under rules the company sets. The vocabulary is in `CONTEXT.md`
(Workspace mode). The chat stack stays in the repository and stays the default.

## Decision

1. **Shape.** Organization > installation > role > pod. One pod per developer; a developer may have
   several. A role is defined once and pods are created from it.
2. **The agent applies pods with `kubectl apply`** of generated YAML labelled with the pod's id, and
   deletes by label. Not a Helm release per pod (slow, one release per pod, and `install.sh` would
   run per developer), and not the Kubernetes Python client (a dependency the agent does not have
   today). The installer still sets up k3s, the base namespace and the agent.
3. **Version 1 uses the developer's own AI subscription inside the pod.** No gateway. The role
   schema carries an optional `allowedModels` field that version 1 ignores, so a gateway mode can be
   added later without redoing roles.
4. **Secrets stay on the server with the agent.** Git credentials are never stored in the dashboard
   and never in the pod beyond a read-only or short-lived credential.
5. **The dashboard never sees code or conversations.** It sends intent (which pod, which role, which
   key). The agent fetches it, as in ADR 1, and reports status. The dashboard never connects to the
   machine.
6. **Wording of the promise.** "Controlled access and isolation", not "full control of the AI". The
   pod's network and files are enforced by the system; the content of what the agent sends to its
   model provider is not.

## Consequences

- With the developer's own subscription, the traffic to the model provider is encrypted end to end:
  the model used and the prompts cannot be seen or blocked. Model approval and spend limits need a
  later gateway mode with company API keys, which changes who pays.
- The agent holds the git credentials and runs `kubectl`, so it becomes a more sensitive process than
  before.
- Contracts 1 and 2 are strict. Roles and pods need their own contract (ticket #145), and the
  existing model settings keep working unchanged.
- The lockdown is no longer a single fixed template: in workspace mode each pod's network rules are
  generated from its role.
- Isolation stronger than a standard container (gVisor) is a separate, optional step (#155).
