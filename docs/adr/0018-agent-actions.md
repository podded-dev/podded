# 18. Agent actions: each tool call an AI agent makes in a pod, recorded outside the pod

Status: accepted (ticket #316), builds on the machine's audit log (#154)

## Context

The audit log (#154) records what entered and left a pod: connections, git operations, pod events. It does
not say what the AI agent did inside the pod. When a client asks "what did the agent run, which files did
it change?", the only answer was the shell history, which is in the pod, where the agent itself can rewrite
it.

The ticket asks for every tool call an agent makes in a pod (a command it runs, a file it writes or edits)
to be recorded **outside the pod**, where neither the agent nor the developer can change it, without file
contents or tool output. Two ways exist: hooks, code we would maintain for each agent, or the agents' own
OpenTelemetry export, built in and maintained by their vendors.

What Claude Code's events carry (its monitoring documentation, read for #316): a `claude_code.tool_result`
event per tool call that ran, with `tool_name`, and, only when `OTEL_LOG_TOOL_DETAILS=1`, `tool_parameters`
(for Bash `bash_command` and `full_command`, the full command line) and `tool_input` (the tool's arguments,
values over 512 characters truncated, about 4 K in all: a file's path, and also the text Write writes and
Edit replaces). With the same switch, `error` carries a failed tool's message. Prompts (`OTEL_LOG_USER_PROMPTS`),
responses (`OTEL_LOG_ASSISTANT_RESPONSES`) and tool output (`OTEL_LOG_TOOL_CONTENT`, traces only) each have
their own switch, off by default. So the command line and the path are there, behind one setting, with
content beside them that the collector has to drop.

## Decision

1. **Claude Code first, through its OpenTelemetry export, not hooks.** The base image installs Claude Code's
   managed settings, `/etc/claude-code/managed-settings.json` (`pod/base/claude-managed-settings.json`):
   telemetry on, the logs exporter `otlp` over `http/json` to the collector, `OTEL_LOG_TOOL_DETAILS=1`, and
   prompts, responses, tool content, raw API bodies, metrics, traces and enhanced telemetry off. The file is
   root's (0644, its folder 0755): the developer cannot edit it or add a drop-in next to it. Managed settings
   win over user and project settings and over the session's own environment: verified with Claude Code
   2.1.325 against a stub collector, with `CLAUDE_CODE_ENABLE_TELEMETRY=0`, `OTEL_LOGS_EXPORTER=none`,
   `OTEL_LOG_USER_PROMPTS=1` and another endpoint set in the shell, then in `~/.claude/settings.json` with
   another `otelHeadersHelper`: the events still went to the collector with the pod's token, the prompt
   `<REDACTED>`. Then end to end, with real tool calls (a stand-in Messages API asking Claude Code to run a
   Bash command, then to write a file) and the collector's image: one record each, with the command line
   and the path, never the file's text, and `DISABLE_TELEMETRY`, `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`,
   `OTEL_SERVICE_NAME` and `OTEL_RESOURCE_ATTRIBUTES` set in the shell changed nothing.
2. **A collector outside the pod.** `pod/agent-actions/collector.py` (Python standard library, image
   `pod-agent-actions`, built and pinned like the other pod images) runs in its own namespace,
   `private-ai-actions` (Pod Security `restricted`, non-root, read-only root, no Kubernetes rights). It
   accepts `POST /v1/logs`, JSON only (415 otherwise), gzip or not, at most 4 MiB. The agent deploys it and
   writes the pods it accepts (Secret `agent-actions-pods`, token hashes only), as for the git relay
   (ADR 8).
3. **A record names the pod from its token, never from the event.** Each pod's token is an HMAC of
   `agent-actions:<pod id>` under the agent's pod key, its own label so it opens nothing else. It is in the
   Secret `pod-<id>-actions`, mounted read-only at `/etc/pod-actions/token`: a file, not a variable, so a
   session cannot unset or change it. Claude Code's `otelHeadersHelper`, `/usr/local/bin/podded-otel-headers`,
   sends it as `Authorization: Bearer`. The collector refuses an unknown or wrong token (401) and records
   nothing from it; whatever the events say about a pod or a host is never read.
4. **What a record holds.** Of each `tool_result` event the collector keeps the agent (`claude-code`, from
   the exporter's `service.name`, which the managed settings pin with `OTEL_SERVICE_NAME`; none when it is
   another name: the event never decides whether there is a record, the token did), the tool's name (or
   none when it is not a name), for a shell command its command line (`full_command`, else
   `bash_command`), for a file its path (`file_path` or `notebook_path` of `tool_input`). Read's path is
   kept too, on purpose: which files the agent looked at is part of what it did, and costs nothing more. The command line is masked, then truncated to 500 characters: a word of 20 characters
   or more of what keys and tokens are made of (letters, digits, `+/_-`) is replaced by `[masked]` when its
   letters and digits change case or kind often (a key, a token, a hash, base64), not when it reads like a
   word, a path or a camelCase name. Everything else of the event is dropped: never a prompt, a response, a
   file's content, the text of an edit, a tool's output or its error. It prints one line per call,
   `action pod=<id> {"agent", "tool", "command"|"path"}`, and answers the pod nothing but a status.
5. **Into the audit log of #154.** The agent reads the collector's lines from the kubelet's files like the
   proxy's and the relay's (`audit_log.py`, source `agent-actions`, container `collector`), as records of
   kind `action`: `time` (when the collector printed it, a few seconds after the call: Claude Code exports
   every 5 seconds), `pod`, `agent`, `tool`, `command` or `path`. Same folder, format, retention, export and
   `gap` records. A pod can send records, as itself only, and never read or change them: the log is on the
   machine, root only.
6. **Who makes what.** The chart makes the namespace, the Service (`agent-actions:4318`) and the lockdown:
   deny all; the collector accepts the agent's pods on 4318 only; it opens no connection. The agent deploys
   the collector, writes its pods' list before the pods (a new pod is known before it sends anything, a
   deleted one forgotten before its objects go), and per pod the token's Secret, its mount, a NetworkPolicy
   egress rule to the collector and `NO_PROXY` naming it (it is plain HTTP inside the cluster, which the
   egress proxy would refuse). A collector that cannot be applied stops no pod: tried again next poll.
7. **The dashboard gets counts.** The agent counts each pod's actions per UTC day over the last 7 days, and
   keeps the last one's time and tool (`agent_actions.ActionCounts`, `/var/lib/private-ai/agent-actions.json`).
   The status report's pod entry carries `actions: {count, last, tool}` (Contract 2); the Overview page shows
   them, with the command to export the audit log. The command lines and paths stay on the machine.

## Consequences

- **It records the agent's tool calls, as the agent reports them**, not every process those calls start: a
  command that runs a script records the command, not what the script does. Events Claude Code fails to
  send (the collector down for longer than its retries) are lost and leave no `gap`.
- **Only Claude Code is covered.** Codex can export OpenTelemetry, but its documented `codex.tool_result`
  carries the tool's output and possibly not its arguments, and only a protobuf exporter is documented: it
  needs checking, and a protobuf decoder, before it is switched on. OpenCode documents no OpenTelemetry
  export; its plugins could fill the gap. Both are for a later ticket.
- **A developer can still run an agent that does not report.** Managed settings bind the Claude Code the
  pod's tool image installs. A program the developer brings in themselves (through an allowed host) is not
  bound by them: the egress proxy and the role's allowlist are what limit that. Podded seals the agents,
  not the people (CONTEXT.md, developer key).
- **The token can be read inside the pod** (the helper runs as the developer). Copied elsewhere, it only lets
  someone add records under that pod's name: the collector accepts the pods namespace only, and records
  carry no authority.
- Claude Code sends the tool's arguments, Write's text included, to the collector, which drops them: they
  cross the machine's cluster network, never leave the machine, and are never written.
- Records name pods, and a pod is usually one developer: this is data about people, with the audit log's
  retention (90 days by default).
- Blocking or approving an action before it runs needs hooks; out of scope (#316).
- Changing the pod key changes every token, so every running pod must restart (as for ADRs 6 and 8).
