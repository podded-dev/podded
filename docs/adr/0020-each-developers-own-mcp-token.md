# 20. Each developer's own MCP token, given through a connect link and sealed in their browser

Status: accepted (ticket #347, the second slice of #327)

## Context

ADR 19 built the MCP relay with one token for the whole installation, the shared key #327 decided against:
every action shows in the service as one person, the key carries the widest rights anyone needs, and a
developer who leaves still acts through it. #327 decided that each pod's developer gives **their own
token**, so the service shows the real person with their own rights. Two constraints shape how:

- the dashboard is hosted, so it must never be able to read a token (as for every sealed secret, ADR 16);
- a pod's developer has **no dashboard account**: only owners and admins do.

## Decision

1. **A token is one developer's, for one pod and one MCP server.** It is a sealed secret of kind `mcp_token`
   (ADR 16), named `<server>_<pod id>` (`linear_alice-backend`), its destination the server's host. A
   server's name holds no underscore and neither does a pod's id, so the name is cut in one place; a server's
   name is at most 23 characters, so that with a pod's id (40) it fits a secret's name (64). The pod is part
   of what the browser seals: the dashboard cannot hand one pod's token to another, and the machine refuses an
   envelope whose name is not the one it was listed under (`invalid`). Not a new field next to the name: the
   answer of `GET /api/agent/secrets` and the envelope are strict, and an agent from before would refuse
   them whole.
2. **A role names its MCP servers** (`mcpServers` in the settings, Contract 1): names of the tool catalog's
   `mcpServers`, never an address or a token. The catalog also says what the connect page shows of each: how
   the service is called, what its key is called, where it is made and the rights it should have.
3. **A connect link per pod.** An owner or admin makes it on the Keys & access page and sends it to the pod's
   developer. It is `https://<dashboard>/connect#mcl_<32 random bytes>`:
   - **the token is in the address's fragment**, which a browser sends to no server and puts in no `Referer`:
     it reaches the dashboard only in the body of the page's two requests, never in an access log;
   - **stored hashed** (SHA-256), shown once to whoever made it;
   - **expires after 24 hours**, like an enrollment token, by the database's clock;
   - **single use, spent when it stores tokens**, not when the page is opened: a reload, or a chat application
     fetching the link to preview it, does not spend it. Storing the tokens and spending the link are one
     transaction (`connect_mcp_tokens`): of two simultaneous attempts, one stores;
   - **one link works per pod**, the last one made: making another ends the one before; a deleted pod's ends
     with it.
4. **The connect page needs no account** (`/connect`, with `POST /api/connect/open` and `/api/connect/save`,
   limited by address). It shows the pod, and for each MCP server of the pod's role where to make a personal
   key and the rights it should have. **The developer's browser seals each key** to the installation's
   confirmed machine key with age (ADR 16 §5), at the stored version plus one, and sends ciphertext only: the
   API's schema is strict, so a plain key in any field is refused before anything is stored. The page works
   out the fingerprint it shows from the key it seals to. Nothing is sealed while no machine key is
   confirmed or one waits for a decision (ADR 16 §4).
5. **The dashboard stores the ciphertext and what it shows** (the pod, the server, the version, when), in
   `sealed_secrets` like every sealed secret, with no author: the developer has no account. Where a token may
   go is the catalog's word (its server's host), set by the server, never the browser's. The audit log
   records each link made and each token removed with who did it, and each connection with "the pod's
   developer" as its actor; never a link's token or a key.
6. **The machine gives each token to the relay for its pod only.** The agent opens the dashboard's list as it
   does every sealed secret (`sealed_secrets.use`: this installation, this kind and name, the catalog's host
   as its destination, never an older version) and writes the relay's Secret `mcp-relay-servers` keyed by
   pod: `{"servers": {"linear": {"url"}}, "pods": {"<pod id>": {"linear": {"token": "…"}}}}`. A pod has the
   servers of its role, each with its own developer's MCP token or with none. The relay calls a server for a
   pod with that developer's token and no other: there is no token for the installation any more, and a pod without
   one is never called for with someone else's.
7. **A pod without a token gets a clear error.** For a server of its role it has no token for, the relay
   lists one tool, `<server>__connect_account`, whose description says what to do, and answers any call to
   that server with a tool error the model reads: ask an administrator for a connect link for this pod. (A
   server's own tools need a token to be listed, so without the tool Claude Code would show nothing at all.)
   Logged as `outcome=no_token`. A token the service refuses says the same, with "a new connect link",
   and is logged as `outcome=failed` with the service's status (401 or 403), as ADR 19 §9 says.
8. **Replace and remove.** A developer replaces their key through a new link (the next version). An owner or
   admin removes a pod's token on the Keys & access page: as for every removed secret, the row and its
   version stay without the ciphertext. **Deleting a pod deletes its tokens**, twice:
   - in the dashboard, a trigger on every saved settings version removes the tokens of the pods it no longer
     has, and ends their links, whichever page saved it;
   - on the machine, the agent marks as removed every token it gave for a pod the settings no longer have
     (`sealed_secrets.retire`), and removes the one set on the machine for it. A removed version is never
     given again (ADR 16 §9), so a later pod with the same id, for someone else, never gets the token the
     first person sealed, whatever the dashboard lists; their own continues the versions. A removed
     secret is also no longer kept "while unknown" (ADR 16 §7): what its user holds was to be taken off,
     for every kind.
   - A token **set on the machine** goes with its pod only once the agent has applied settings without
     that pod: a pod deleted and made again with the same id between two polls keeps it. Root set it by
     hand, and removes it by hand when the pod changes hands.
9. **Or set on the machine, for one pod** (ADR 16 §11): `secret set mcp_token linear --pod <pod id>
   --destination mcp.linear.app`, read on stdin. It never passes through a browser, wins over the one sealed
   for that pod, and is refused for a pod the machine's settings do not have. The form of ADR 19 without
   `--pod` is refused, and a token kept from it (`mcp_token linear`) is used for no pod: `secret remove
   mcp_token linear` takes it off.
10. **The dashboard shows, per pod and service**, connected or not and since when (when the stored token was
    saved, once the machine reports it gave that version to the relay), "saved, waiting for the machine"
    before that, what the machine could not do with it otherwise, or "set on the machine". Never a key. The
    machine reports each token it uses in the status report's `secrets` (kinds, names, versions and states).
11. **Up to 1000 secrets** in `GET /api/agent/secrets` and in the status report (100 before): tokens are one
    per pod and server. An agent from before this ADR refuses a longer answer and keeps what it has; it
    cannot apply a role's `mcpServers` either, so the machine is updated before a role names one.

## What it protects, and what it does not

As ADR 16, with the developer in the administrator's place:

- **Reading the dashboard's database, its backups or its environment** yields no token: nothing stored opens
  them.
- **A pod** never holds a token: not in its environment, its files or Claude Code's configuration. A
  manipulated agent can use the service through the relay, as its developer, and cannot take the token away.
- **Another pod**, also of the same role, never uses it: the relay knows each pod by its own token (ADR 19)
  and holds each service token under its pod.
- **The web page itself is a risk, as with any password manager's web version**: the browser runs code the
  dashboard serves, so whoever controls the dashboard while a developer types a key could serve a page that
  reads it before it is sealed. And whoever can write to the dashboard's data could mark a key of their own
  as the machine's: the page shows the fingerprint it seals to, which an administrator sees on the Keys &
  access page and the machine prints, but a developer with only a link has to ask to compare it. A client
  who does not accept this sets the token on the machine (§9), where it never passes through a browser.
- **A link stores once**: with several servers, a developer pastes every key they want to connect in one go
  (the page says so), and needs a new link for one they left out.
- **Whoever holds a link** before its developer uses it can store a token of their own for that pod: the
  agent would then act in the service as them, never the reverse. A link gives nothing to read. Send it to
  the developer only; a link made by mistake is ended by making another.
- **A compromised dashboard** still decides which pods exist and which roles name a server, and can make
  links. It can remove or replace a pod's token with one of its own (the machine key is public), never read
  it, send it to another host or give it to another pod.
- **Root on the machine** reads every token: the machine is where they are used.
- **Removing a token does not revoke it at the service.** If it leaked, its owner revokes it there.
- **Every tool of the service is still allowed** in this slice. Since ADR 21 (#348) a role allows or blocks
  each tool; a developer still limits what their agent may do with the rights of the key they make.

## Consequences

- The MCP relay's first slice is superseded where it said "one token for the installation" (ADR 19 §4, §7,
  §8): the relay's configuration is keyed by pod, and a machine that set `mcp_token linear` gives it to no
  pod after this release.
- A developer who gets a new pod connects again: a token is a pod's, not a person's across pods.
- A role that stops naming a server takes its pods' tokens off the relay without removing them: named
  again, they are used again. Meanwhile the page shows them as "saved, not used", with Remove.
- A removed token keeps its row, for its version. The agent's list leaves those out in the query and is
  answered whole or not at all: a list the database cut short would read as secrets removed.
- A reinstalled machine, or a changed machine key, makes every stored token unreadable (`cannot_be_opened`):
  each developer connects again through a new link, as an administrator enters the provider key again.
- The connect page is the dashboard's first page for people without an account. It shares nothing with a
  session: its API takes no cookie, and the proxy that refreshes sessions does not run for it.
- Logging in with the service instead of pasting a key (OAuth, #351) reuses the link, the page and the
  sealing; what changes is what is sealed (tokens the relay renews).

The automated tests: the contract fixtures (`contract/workspace/*mcp-server*`, `contract/api/*mcp-token*`),
read by the agent's validators and the dashboard's schemas; `agent/test_mcp_tokens.py` (the whole agent
against a fake dashboard, age and cluster: two pods and two people's tokens, a token listed as another
pod's, a removed one, a deleted pod's, the machine's winning); `pod/mcp-relay/relay_test.go` (each pod's own
token on the wire, a pod without one, a replaced one); `dashboard/supabase/tests/mcp_connect.test.sql` (a
used, expired or replaced link, another pod's token, a deleted pod); and the dashboard's server, route and
page tests, which open what the page sealed with a real age identity.
