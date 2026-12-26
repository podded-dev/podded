# 1. The agent pulls from the dashboard; the dashboard never calls a machine

Status: accepted

## Context

Client machines sit behind their own firewalls and run under a network lockdown. A control plane that
had to reach into them would need inbound access and stored machine addresses.

## Decision

The agent always opens the connection: it enrolls, polls for settings and posts status. No dashboard
feature opens a connection to a client's machine. The agent API schemas are strict and carry no client
content (prompts, documents, employee identities or gateway keys).

## Consequences

- Settings reach a machine within one polling interval (30 to 60 seconds), not instantly.
- "Offline" is inferred from `last_seen_at`, not probed.
- The agent API is the single contract between dashboard and agent; changes need an ADR.
