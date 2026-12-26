# 4. The status report carries the chat app's address

Status: accepted (ticket #141, after #135)

## Context

The dashboard's Overview page has an Open chat button (#135). The chat app's address is a local one
(for example `http://192.168.252.19:30080`) that only the machine knows, and it changes when the
machine gets a new IP. Typing it in by hand left the button stale after every change.

## Decision

Contract 2 `POST /api/agent/status` gets an optional `chat_url`, a string, strict like the rest:

- an `http://` or `https://` address of at most 200 characters, with no spaces and no login in it.
  Nothing else: no other scheme (`javascript:`, `data:`), no extra field next to it.
- Optional, so an agent from before this change keeps working. A report without it leaves the stored
  value as it is.
- The agent builds it from the IPv4 address of its default route and the chat app's node port
  (30080, or `PRIVATE_AI_CHAT_PORT`). It reads it from the kernel with a UDP "connect", which sends
  no packet, and runs no command. A loopback, link-local or unreadable address is not reported.
- The dashboard stores it in `installations.chat_url` **only when the host is on a local network**
  (private, loopback or link-local IP address, or a name ending in `.local` or `.lan`). A report with
  another host is accepted and changes nothing, so a stolen agent key cannot point the Open chat
  button at a site outside the client's network. The dashboard only shows and links the address: it
  never connects to it.
- The dashboard never sends it back: Contract 2's settings answer does not carry it.
- The manual input of #135 (Settings page) is removed: the agent's value is the only source. An
  optional override belongs with the domain and HTTPS work (#117), when the machine's IP is no longer
  what testers use.

## Consequences

- A machine with an older agent shows "has not reported its chat address yet" until it runs one that
  reports it (see the runbook for moving installed machines).
- The address follows the machine when its IP changes, at the next status report.
- Fixtures: `contract/api/status-request-ok-with-chat-url.json` and
  `invalid-status-request-chat-url-*.json`.
