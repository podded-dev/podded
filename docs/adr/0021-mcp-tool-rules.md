# 21. Each MCP tool allowed or blocked per role, by the MCP relay

Status: accepted (ticket #348, the third slice of #327)

## Context

ADRs 19 and 20 put each developer's MCP token in the MCP relay, outside the pod, and left every tool of a
service allowed. An agent then does in the service whatever its developer's key may: delete an issue, post
a comment, change a project. An agent can be manipulated through what it reads (an issue, a README, a web
page), so "the developer could do it" is not enough. A key's own rights are too coarse (Linear's: read,
write, per team) and are each developer's to set, not the company's. #327 decided that an owner or admin
says, per role, which tools the agents may use, and that the relay applies it, since the relay is the one
place every call passes and a pod holds nothing that reaches the service around it.

## Decision

1. **A rule per MCP server of a role**, in the settings (Contract 1): `mcpTools`, an object keyed by the
   server's name, each `{"default": "allow" | "block", "except": [tool names]}`. Every tool gets the
   default, but for the ones in `except`, which get the opposite. So a rule is "allow all but these" or
   "block all but these", and nothing else: one list, whose meaning the default gives. Two lists (allowed
   and blocked) were rejected: a tool in neither would still need a default, and a tool in both a tiebreak.
   - A tool is named as its server names it (`delete_issue`), never with the server's prefix.
   - A rule is only for a server the role's `mcpServers` names; another is refused, here and by the agent.
   - **A server without a rule has every tool allowed**, as before this ADR: a settings version saved
     before it means what it meant.
   - It is part of the settings, so it is validated, versioned, reviewed before saving and in the audit
     log like any other change. The review says a rule in words ("blocked: delete_issue; every other tool
     allowed").
2. **A tool the service adds later follows the default.** With `block`, it is not usable until an
   administrator allows it; with `allow`, it is usable at once. The role form suggests `block`.
3. **The relay applies the rule, on both paths:**
   - `tools/list`: a blocked tool is left out of the answer, so the agent never sees it;
   - `tools/call`: a call to a blocked tool is answered with a tool error (`isError`) the model reads,
     saying the tool is blocked for the pod's role and to tell the developer, and **the service is not
     asked**, whether or not it has such a tool. Logged as `outcome=blocked`.
   A pod without a token still gets `connect_account` and "not connected" (ADR 20 §7): nothing reaches
   the service either way.
4. **The agent gives the relay each pod's rule** in the Secret it already writes, next to the token:
   `{"pods": {"<pod id>": {"linear": {"token": "…", "tools": {"default": "block", "except": […]}}}}}`,
   the exceptions sorted so that the same rule is the same Secret. Keyed by pod, as the tokens are: the
   relay knows pods, not roles. No `tools` means every tool allowed.
5. **A changed rule needs no restart, of the relay or of a pod.** The relay reads its configuration on
   every request (ADR 19 §7), and a pod's own objects hold nothing of the rule, so the agent writes the
   relay's Secret and nothing else. A call is refused from the first request after Kubernetes updates the
   mount, within about a minute of the agent applying the version. Claude Code lists a server's tools when
   a session starts: a tool blocked meanwhile stays in a running session's list and is refused when
   called; a tool allowed meanwhile shows from the next session.
6. **A rule the relay cannot read allows nothing.** A default that is neither `allow` nor `block`, a name
   that is not a tool's, or an unknown field makes the whole servers file unused, as any other mistake in
   it does (ADR 19 §5): the relay then calls no server. Never "every tool allowed". The same holds for a
   relay from before this ADR given a rule: its strict reading refuses the field. That can only happen
   between the agent's update and the relay's, and only once a role has a rule, which an agent from before
   cannot apply.
7. **The dashboard lists each server's known tools with their setting.** The tool catalog gains, per MCP
   server, `tools`: the tools its server lists, each with a suggested setting, and the setting suggested
   for every other tool. Ticking a server in the role form gives the role the suggested rule; each tool
   and "every other tool" then has its own Allowed or Blocked, and a tool the catalog does not know is
   added by name. The catalog is a suggestion and a list to tick: **the rule in the settings is what
   applies**, and it names tools by text, so it works for a tool the catalog has never heard of.
   The dashboard does not ask the machine which tools a service has: the dashboard never connects to a
   machine, and the relay only learns them with a developer's token.
8. **Suggested for Linear**: reading (lists, gets, searching the documentation) and the everyday writes
   (creating and updating an issue, commenting) allowed; changing the team's set-up (labels, projects)
   blocked; every other tool blocked, deleting among them.

## What it protects, and what it does not

- **It narrows what the developer's own token allows, never widens it.** An allowed tool still runs with
  that developer's rights, and the service refuses what their key may not do. A rule cannot give a pod a
  tool its developer's key does not have.
- **It holds against the pod.** The rule is applied outside the pod, by the one component that holds the
  token. A manipulated agent, or the developer, cannot unblock a tool from inside: `managed-mcp.json`
  gives Claude Code the relay and no other server (Codex and OpenCode the same, ADR 19, #350), and the pod's own token names the pod and nothing more.
- **It is by name.** A service that renames a tool, or offers the same action under another tool, is not
  followed: with `allow` as default the new name is usable. Hence `block` as the suggested default.
- **It does not look at arguments.** `update_issue` allowed means any update the key may make, to any
  issue. A rule on what a call says (this team, this status) is not there.
- **It is not "ask an admin".** A blocked tool is refused; approval of one call by a person is later in
  #327.
- **A compromised dashboard can change a rule**, as it can any setting (ADR 20): the agent applies valid
  settings. It still cannot read a token.
- **The catalog's names must be the live server's.** Linear publishes no list, and reading it needs a key.
  The first list was a guess (`list_issues`, `get_issue`…) and matched nothing: Linear's server names its
  tools `ListIssues`, `RetrieveEntities`… So with `block` as default the suggested rule hid every tool, and
  a pod showed `podded` connected with no tool, with nothing in the relay's log. Corrected on 2026-12-29
  after listing the tools with a developer's key. With `block` a wrong name still errs on the closed side,
  but silently: check a server's names against its own `tools/list` before adding it to the catalog. A role
  saved with the old names keeps them until someone edits it ("Use the suggested settings"). The examples
  in this ADR and ADR 19 keep the old names.

## Consequences

- A role that named a server before this ADR keeps every tool allowed until someone edits it: the role
  form says "No rule yet: every tool is allowed" and offers the suggested settings.
- The machine is updated before a role gets a rule: an agent from before refuses a role with `mcpTools`
  and keeps the settings it had.
- The catalog's known tools age: a new tool of the service is "every other tool" until a release lists
  it. Reporting the tool names the relay saw to the dashboard would keep the list current; not done here.
- Blocked calls are in the machine audit log, as every call is (#349, ADR 19 §10), and counted per pod on
  the Overview page.

The automated tests: the contract fixtures (`contract/workspace/*mcp-tools*`), read by the agent's
validator and the dashboard's schema; `pod/mcp-relay/relay_test.go` (a blocked tool neither listed nor
called and the service not reached, a later tool under each default, a rule changed during a session, one
pod's rule not another's, a rule that cannot be read); `agent/test_mcp_relay.py` and
`agent/test_mcp_tokens.py` (the rule in the relay's Secret, with or without a token, and no pod object
changed by it); and the dashboard's `mcp-tool-rules`, role form and settings diff tests.
