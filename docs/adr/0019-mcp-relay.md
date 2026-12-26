# 19. The MCP relay: an agent in a pod uses the team's MCP servers without holding their tokens

Status: accepted (ticket #346, the first slice of #327). The one token for the installation (§4, and where
§2, §7 and §8 speak of "the machine's token") is superseded by ADR 20 (#347): each pod's developer gives
their own MCP token, and the relay calls a server for a pod with that developer's token only. "Every tool
allowed" is superseded by ADR 21 (#348): each tool is allowed or blocked per role. Codex and OpenCode use the relay
too, each locked onto it (#350, the section "Codex and OpenCode" below).

## Context

Coding agents reach the team's tools through MCP servers (Linear, GitHub, Sentry…). An MCP server set up in
a pod holds its token in the pod: the agent can read it, and call the service's API directly (`curl`),
around any rule placed on the MCP server. #327 decided that tokens are held outside the pod, by a relay, as
the git relay holds the deploy keys (ADR 8) and the model gateway the provider key (ADR 11), and that each
developer gives their own (#347). This first slice builds the relay itself, for one remote MCP server,
Linear's (`https://mcp.linear.app/mcp`), with one token for the installation and every tool allowed. That is
the shared key #327 decided against: **it is not offered to clients until #347 (each developer's own token)
and #348 (rules per tool) land.** No dashboard page sets it, and the documentation for clients does not
mention it; only root on the machine can turn it on.

What Claude Code does, from its documentation (code.claude.com/docs/en/managed-mcp and /mcp, read on
2026-12-22 for this ticket):

- **`/etc/claude-code/managed-mcp.json`** (Linux), in the format of a project's `.mcp.json`
  (`{"mcpServers": {name: entry}}`), takes "exclusive control" of MCP servers: from their next launch, users
  cannot use the servers of `.mcp.json`, `~/.claude.json` or plugins, nor add any with `--mcp-config`;
  `claude mcp add` fails ("enterprise MCP configuration is active and has exclusive control over MCP
  servers"). claude.ai's connectors are not loaded either unless managed settings say
  `allowAllClaudeAiMcps`, which ours do not. The servers it defines skip `allowedMcpServers` (unless they
  use `${VAR}` outside `env`, which ours does not).
- **`headersHelper`**, on an `http` server's entry: a command Claude Code runs in a shell, which must print
  "a JSON object of string key-value pairs" on stdout, the headers to send; they override static `headers`
  of the same name. It is run on each connection (session start, reconnection), not cached, within 10
  seconds, with `CLAUDE_CODE_MCP_SERVER_NAME` and `CLAUDE_CODE_MCP_SERVER_URL` in its environment. On a
  401 or 403 to a tool call, Claude Code runs it again, reconnects and retries once. What it does when the
  helper fails or prints nothing is not documented: the pod's server is then not connected, which is what we
  want.
- A remote server's **401 or 403** marks it as needing authentication, and Claude Code then tries OAuth
  discovery on it. So the relay must never pass the service's own 401 on to Claude Code.
- `"type": "http"` is MCP's Streamable HTTP transport (`streamable-http` is its alias).

## Decision

1. **A relay outside the pod** (`pod/mcp-relay/`, Go, standard library only, image `pod-mcp-relay` built and
   pinned in the tool catalog like the other pod images). It runs in its own namespace, `private-ai-mcp`
   (Pod Security `restricted`, non-root uid 10003, read-only root, no Kubernetes rights, no service account
   token), on port 8000. It speaks the **Streamable HTTP transport** to the pod and to each service:
   `POST /mcp` with JSON or a server-sent event stream back, `DELETE /mcp` to end a session, no `GET` stream
   (405: the relay starts no message of its own).
2. **One endpoint, `podded`, for every service.** The relay is an MCP server to the pod, with sessions of its
   own (`Mcp-Session-Id`), and an MCP client to each service, with one session per pod session and service,
   opened on first use and opened again, once, when the service no longer knows it (404). It gathers the
   tools of every service it holds a token for, each named after its server: `linear__list_issues` (a server's
   name never holds `__`, so a call is always cut at its first). A call goes to its server under the tool's
   own name, with the pod's JSON-RPC id and arguments unchanged, and the server's answer, JSON or an event
   stream, goes back to the pod as it comes, event by event (progress notifications included). So
   `managed-mcp.json` is the same file in every pod, and stays in the base image next to the managed settings
   of ADR 18:

   ```json
   {"mcpServers": {"podded": {"type": "http",
     "url": "http://mcp-relay.private-ai-mcp.svc.cluster.local:8000/mcp",
     "headersHelper": "/usr/local/bin/podded-mcp-headers"}}}
   ```

   One endpoint per service was rejected: the file would differ per pod and per role, and the agent would
   have to mount a folder over `/etc/claude-code`, hiding ADR 18's settings. The relay answers `ping`,
   `tools/list` and `tools/call`; any other method is "not found" (it declares the `tools` capability only).
   Towards the services it declares no client capability (no sampling, elicitation or roots), so a service
   asks nothing back. A service that cannot be listed (unreachable, its token refused) is left out of the
   list, and the others are still listed. It negotiates the protocol version Claude Code asks for when it is
   one of `2025-11-25`, `2025-06-18`, `2025-03-26`, and the same with each service. Sessions live in the
   relay's memory: at most 64 per pod (a pod opening more forgets its own oldest, never another pod's) and
   4096 in all, forgotten after 24 hours unused; a restart forgets them all, and Claude Code opens a new one
   on the 404 it then gets. A session forgotten this way is not ended at the service, which expires its own.
3. **A pod is known by its own token**, as for the agent actions collector (ADR 18): an HMAC of
   `mcp-relay:<pod id>` under the agent's pod key, in the Secret `pod-<id>-mcp`, mounted read-only at
   `/etc/pod-mcp/token`, a file a session cannot unset or change. `podded-mcp-headers` (the base image) prints
   `{"Authorization": "Bearer <token>"}`, with the collector's helper's checks. The relay holds only the
   tokens' sha256 (Secret `mcp-relay-pods`, compared in constant time) and refuses an unknown or wrong token
   with 401 before anything else; a session is the pod's that opened it, and another pod using it gets 404.
   This token is not a service's: copied elsewhere, it only lets someone call the relay as that pod, from
   the pods namespace, which the lockdown alone lets in.
4. **The services' tokens, set on the machine by root** (ADR 16 §11): a new kind, `mcp_token`, named after the
   catalog's server, its one destination that server's host: `secret set mcp_token linear --destination
   mcp.linear.app`. The command refuses a name the catalog does not have and any other destination, and says
   that the token serves every pod. The agent gives it to the relay only, in the Secret `mcp-relay-servers`
   (`{"servers": {"linear": {"url", "token"}}}`), written with `kubectl create|replace` on stdin, never
   `apply` (which copies an object into an annotation), never a command's argument. A token set for another
   host is never sent. One for the installation in this slice; per-developer tokens are #347.
5. **A small catalog of MCP servers in the repository**: the tool catalog's `mcpServers`, each its name, MCP
   address and host (Linear only). Only `https://` addresses to a hostname on port 443, with no credentials,
   query or fragment, are accepted, by the agent and again by the relay, which then calls no server at all (but
   still knows the pods: a pod refused with 401 would have Claude Code try to log in to the relay). The
   relay's allowed hosts are its servers'.
6. **Lockdown.** The chart makes the namespace, the Service (`mcp-relay:8000`) and three policies: deny all;
   the relay accepts the agent's pods on 8000 only; it may resolve names and open TCP 443 only, never to
   `workspaces.egressProxy.blockedCidrs`. A NetworkPolicy cannot name a host, so which hosts is the relay's
   own rule: it calls its servers' addresses only, and dials public addresses only (whatever a name
   resolves to), uses no proxy, follows no redirect (the token goes to its server's address only), and sends
   a service the machine's token and nothing of the pod's request but the message. Each pod gets a
   NetworkPolicy egress rule to the relay and `NO_PROXY` naming it (plain HTTP inside the cluster, which the
   egress proxy would refuse), as for the collector.
7. **Who makes what.** The agent deploys the relay and its two Secrets before the pods (a new pod is known
   before it calls, a deleted one forgotten before its objects go), and without a token runs it all the same:
   Claude Code then sees `podded` connected, with no tool, rather than a server that fails. A relay that
   cannot be applied stops no pod: tried again next poll. The relay reads its configuration on every request,
   so a new pod, a deleted one or a replaced token applies within about a minute, without a restart.
8. **Errors the model can read.** A call whose service refuses the machine's token, cannot be reached or does
   not answer in MCP gets a tool result with `isError` and a sentence saying why (and, for a refused token,
   the command that sets it), never the service's 401, which Claude Code would take for the relay's.
9. **One log line per call or refusal**, never an argument, a result or a token. A call to a tool of a
   server of the pod's role is `call pod=… server=… tool=… outcome=allowed|blocked|no_token|failed
   status=<the service's HTTP status, or ->`; the others are `call … outcome=unknown_tool` (no such server
   for the pod: nothing was asked), `list … outcome=token_refused|server_error|unreachable` and `refused
   pod=- … outcome=unknown_pod`.
10. **Every call is in the machine's audit log** (#349). The agent reads the relay's `call … status=…` lines
    from the kubelet's files, as it reads the proxy's, the git relay's and the collector's (#154, ADR 18),
    into records of kind `mcp`: time, pod (the one its token proved), server, tool, outcome and status,
    with the same folder, retention, export and `gap` records (`source: mcp-relay`). The outcomes are four,
    so an auditor reads them without the relay's source: `allowed` (sent and answered), `blocked` (the
    role's rule, ADR 21), `no_token` (ADR 20 §7), `failed` (refused by the service or not reached; the
    status tells which, 401 or 403 being a token it no longer accepts). `allowed` does not say the tool
    succeeded: that is in the answer, which the relay streams without reading. The relay never logs an
    argument or a result, so the machine has none to record. A call to a tool of no server of the pod's
    role is not recorded: it reached no service, and its server's name is only the agent's word. The
    agent counts the records per pod over 7 days (`mcp_relay.McpCalls`,
    `/var/lib/private-ai/mcp-calls.json`) and reports, per pod, the calls, the blocked ones and the last
    one's time, server and tool (Contract 2 pod `mcp`), which the Overview page shows next to the pod's
    agent actions. With Claude Code a call is in the audit log twice, as the agent reported it (`action`)
    and as the relay made it (`mcp`): the second cannot be left out or rewritten by the pod.

## Codex and OpenCode (#350)

The relay is the same for every agent; what differs is how each is pointed at it, and kept from any other
MCP server. Both can be locked, from files root owns in the base image, the same in every pod, as
`managed-mcp.json` is for Claude Code. So the agent writes nothing more: the entry is not in the Codex and
OpenCode configurations it writes for the model gateway (ADR 11), which a pod without a gateway does not get
and which, for Codex, sits where the developer can edit it.

Checked on 2026-12-23 with the versions the tool catalog pins, **Codex 0.169.0** and **OpenCode 2.5.1**,
their real binaries in the base image, against the relay's image and a scripted model that asks for the tool
it is shown (their documentation, learn.chatgpt.com/docs/enterprise/managed-configuration and
opencode.ai/docs/policies, read the same day, says the same).

**Codex**

- `/etc/codex/config.toml` (the system's configuration, below the developer's) gives it the relay:
  `[mcp_servers.podded]`, its `url`, and `http_headers_helper = "/usr/local/bin/podded-mcp-headers"`, the
  helper Claude Code uses: a command that prints the headers as JSON, run at each connection. So the pod's
  token is read from its file, not from the session's environment (`bearer_token_env_var` and
  `env_http_headers` would need it there). A plain `http://` address is accepted, and `NO_PROXY` is honoured.
- `/etc/codex/requirements.toml` (admin-enforced, which no configuration overrides) locks it:
  `[mcp_servers.podded] identity = { url = "…" }`. With that list a server is enabled only when its name and
  its address are both the relay's. One the developer adds in `~/.codex/config.toml` or `$CODEX_HOME`, with
  `codex mcp add`, with `-c mcp_servers.…` or in a project's `.codex/config.toml` is disabled
  (`codex mcp list`: "disabled: requirements (/etc/codex/requirements.toml)") and its tools are not given to
  the model. `podded` set to another address is disabled too. The address is compared as text. `CODEX_HOME` does not
  move the file, and by Codex's source no flag does.
- The list does not hold a plugin's own MCP servers nor the connectors' server (`codex_apps`), so the
  requirements also say `features.plugins = false` and `features.apps = false`: **Codex in a pod has no
  plugins and no connectors.** That part is from Codex's documentation and source, not tested here.
- What the developer can still do: switch `podded` off or give it other headers for themselves (the relay
  then refuses them), and no more.
- The model is given the tools as the namespace `mcp__podded` holding `linear__list_issues`: a name with
  `__` is called as it is. A result marked `isError` is shown as a failed call and its text goes to the
  model. Without a token the helper fails and Codex starts with no MCP tool; it never tries to log in.
- An MCP tool call needs the developer's approval in Codex: `codex exec`, whose approval policy is `never`,
  refuses it ("MCP tool call requires approval") unless the developer lifts that. Codex's own rule, left as
  it is.

**OpenCode**

- `/etc/opencode/opencode.json` is its managed configuration: it is loaded last and wins over the
  developer's, a project's, `OPENCODE_CONFIG` (where the agent's gateway configuration stays),
  `OPENCODE_CONFIG_CONTENT` and `OPENCODE_CONFIG_DIR`. It gives the relay as `mcp.servers.podded`, a
  `remote` server, with `"Authorization": "Bearer {file:/etc/pod-mcp/token}"`: the token is read from its
  file, by an absolute path (`{env:…}` and a path under the home would be the developer's to change), and
  `"oauth": false`, without which OpenCode would try to log in to the relay on a refusal.
- Settings alone do not stop the developer adding a server (they are merged by name), so the same file holds
  **policies**, which broader configuration decides: `mcp.use` denied for `*`, then allowed for `podded`
  (the last statement that matches wins). A denied server is removed however it was configured. Tried, each
  with a second server that would have answered: the developer's `~/.config/opencode/opencode.json`, a
  project's `opencode.json` and `.opencode/`, the three variables above, each also with a policy of its own
  allowing it, and `opencode mcp add`. None was connected; without the managed file every one was. `podded`
  redefined by the developer with another address stays the relay's.
- Not closed: OpenCode's server has an experimental call that adds an MCP server to a running session
  (`PUT /api/experimental/mcp/<name>`), and by its source a server added that way under an allowed name is
  kept. Not tested. It is the developer's own program acting on their own session, as below.
- OpenCode does not give the model MCP tools directly: it shows `podded` in its "Code Mode" catalog and the
  model calls `tools.podded.linear__list_issues(…)` in a script. A name with `__` works. A result marked
  `isError` becomes an error of that script, its text given to the model. Without a token the relay answers
  401 and OpenCode shows the server as failed, with no tool.

**For both**, the session and event streams of the relay work as with Claude Code, and the limit is the same
(Consequences): a program the developer runs in the pod, another agent or an older binary of the same one,
is bound by none of these files. It holds no service token, which only the relay has.

Not checked with a real provider: Codex sends the MCP tools to the model as a `namespace` tool of the
Responses API. Whether each provider behind the model gateway accepts that form is the gateway's matter
(ADR 11), to be seen with the manual check below.

`pod/test_agent_mcp.py` holds what the three files say; `pod/tests/smoke.py` runs the real Codex and OpenCode
in the base image against the relay's image, without a model: Codex's `mcp list` has the relay enabled and a
server the developer adds disabled (it does not connect there: its helper and a call were checked by hand,
above); OpenCode connects to the relay with the pod's token, and not to a server the developer adds, which it
does connect to once the managed file is taken away.

## Manual check with real Claude Code and real Linear

Pending: it needs the test Linear workspace the maintainer provides. To run on a machine with this release:
`secret set mcp_token linear --destination mcp.linear.app` with a Linear API key of the test workspace, then in
a pod `claude`, `/mcp` (expected: `podded` connected, Linear's tools as `linear__…`), a read
(`linear__list_issues`) and a write (`linear__create_issue`, then seen in Linear as the key's owner);
`grep -r <the key> / --exclude-dir=proc` and `env` in the pod (expected: nothing); a server added with
`claude mcp add` (expected: refused) and in `~/.claude.json` (expected: not loaded). Its result goes here. Then the
same with `codex` and `opencode` in a pod that has them: the tools listed, a read and a write, and a server
added with `codex mcp add` and `opencode mcp add` (expected: disabled, not loaded).

The automated tests (`pod/mcp-relay/relay_test.go`, against `fakemcp_test.go`, a Streamable HTTP server
with a few tools that records what it receives) cover listing across pages and services, calling, the
session header (the relay's to the pod, the service's kept in the relay, reopened after a 404, one per pod),
event streams, a refused or another pod's token, the service's token added and the pod's never sent, a
refused token at the service, redirects, addresses refused and the log. `pod/tests/smoke.py` runs the
relay's image hardened, as the chart does, with the base image's helper.

## Consequences

- **An MCP server a developer adds is not loaded by Claude Code**, nor by Codex and OpenCode since #350, from
  this release, whether or not a token is set: every pod's agent has `podded` only. A developer who used their own MCP server loses it; the
  services they need are added to the catalog, through the relay.
- **One token serves every pod** in this slice: every call shows in Linear as the token's owner, with that
  person's rights, and every tool is allowed. Hence off for clients until #347 and #348.
- **A program the developer runs in the pod is not bound by `managed-mcp.json`**: an MCP server run by hand
  (`stdio`) or another agent. It holds no service token, which only the relay has, so it cannot act on the
  service as the team; reaching the service's API directly needs a token and an allowed host.
- **The token can be read inside the pod** (the helper runs as the developer). Copied elsewhere, it lets only
  the pods namespace call the relay as that pod: the same tools, the same token. Rules per role (#348) apply
  to it as to the pod.
- Server-initiated requests (sampling, elicitation) and resources or prompts of the services are not relayed:
  only tools. `notifications/cancelled` is accepted and not forwarded: a cancelled call runs to its end.
- A service's tool list is read when Claude Code lists tools, not watched: a token set while a session runs
  shows its tools from the next session.
- Changing the pod key changes every token, so every running pod must restart (as for ADRs 6, 8 and 18).
