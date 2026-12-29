# Domain glossary

Terms shared by the installer, the dashboard and the agent. Use these words in code, tickets and docs.

- **Installation**: one machine registered in the dashboard. It runs the private AI stack (**chat mode**) or developers' pods (**workspace mode**).
- **Revoked installation**: one whose access an owner or admin ended: its agent key no longer works, for
  good. Connecting the machine again means adding a new installation. _Avoid_: disabled, disconnected.
- **Archived installation**: a revoked installation an owner or admin took out of the installations list,
  the switcher and any organization-wide total. Nothing of it is deleted: its pages stay readable, and
  refuse every change until it is **restored** to the list, still revoked. _Avoid_: deleted, removed.
- **Organization**: a client account. Has members (`owner` or `admin`) and many installations.
- **Dashboard**: the web control plane. Stores settings and status, never client content.
- **Agent**: small process on the machine. Polls the dashboard for settings and reports status.
- **Enrollment token** (`enr_…`): single-use, 24 h, lets one agent register. Stored hashed.
- **Agent key** (`agk_…`): long-lived credential an enrolled agent uses. Stored hashed, shown once.
- **Settings**: what a client chooses: in chat mode the model list and the groups, in workspace mode the roles and pods. Saved as numbered **versions**; history is never edited.
- **Model alias**: the short name (`qwen-1.5b`) clients and groups use, mapped to an Ollama model name.
- **Group**: a named set of model aliases (for example `hr`, `it`). Each group gets its own gateway key.
- **`webui`**: reserved group created automatically with access to every model. Cannot be defined by users.
- **Catalog** (the model library): the dashboard's versioned list of models a client may pick, kept in the repository (`dashboard/lib/catalog.ts`), with use, memory and disk needs, speed hint and license. Shows whether each model fits the machine.
- **Hardware**: the machine's RAM, free disk, CPU cores and GPUs, reported by the agent in its status report. Facts only, never content.
- **Lockdown**: network policy that blocks everything except what is needed. In chat mode that is the stack's internal traffic, fixed. In workspace mode each pod's allowed traffic is generated from its role's egress allowlist. The default deny itself is never configurable.
- **Release**: one published version of the installer package (`private-ai-<version>.tar.gz`), with its checksum. The dashboard offers one (the same one `/install.sh` serves); what each release changed is the **release catalog** in the repository (`dashboard/lib/releases.ts`).
- **Target release**: the release a client chose for one installation in the dashboard. Recorded per installation, never fleet-wide; nothing applies until that machine's agent reads it and installs it (ADR 9).
- **Needs your attention**: the list at the top of an installation's Overview of what waits for someone, from
  what the machine reported and the dashboard stores (#23). The numbers in the menu and in the installations
  list come from the same function (`dashboard/lib/installations/attention.ts`). An available update is
  listed last and never counted: it is not a problem. _Avoid_: alerts, notifications (nothing is sent).
- **Self-check**: tests run on the machine (`selfcheck.sh`). Results are reported by the agent and are not proof.

## Workspace mode

- **Chat mode / workspace mode**: the two things an installation can run. Chat mode is the private chat app with its models. Workspace mode is pods for developers, with no models hosted on the machine. An installation has one mode.
- **Pod**: one developer's sealed environment on an installation, where AI coding agents run under the rules of a role. A developer may have several. _Avoid_: workspace (reserved for the mode), container, VM, sandbox.
- **Role**: what an admin defines once: the repositories, tools, allowed hosts and folders that pods created from it get, and the memory limit of each of those pods (4Gi unless set). _Avoid_: template, profile. A role is not a group (a group is a set of models, chat mode only).
- **Tool**: a program a pod can have, such as an AI coding agent, a language runtime or a headless browser. Chosen per role and adjustable per pod. _Avoid_: plugin, package.
- **Tool catalog**: the versioned list of tools a pod may have, kept in the repository, each pinned to an exact version.
- **Language version**: the version of Node.js, Python or Go a command runs in a pod. The catalog's by
  default, with no download; the one the project's own files ask for (`.nvmrc`, `.python-version`,
  `mise.toml`…) when they name one, installed by mise through the egress proxy if the role allows its
  hosts (#356). _Avoid_: runtime version (the catalog's tool), toolchain.
- **Previous version** (of a tool): an earlier version of an AI coding agent, normally the one its last update replaced, kept in the
  tool catalog as `<alias>-previous` so a role can step back to it. A pod has one version of a tool, not both.
- **Egress allowlist**: the hostnames a pod may reach. Everything else is blocked.
- **Host anyone can write to**: an allowed host where anyone can open an account and put data, such as
  `github.com`, a package registry that accepts uploads or a paste site. The roles editor warns before
  saving a version that adds one to a role; the list is kept in the repository
  (`dashboard/lib/settings/risky-hosts.ts`). _Avoid_: unsafe host, blocked host (one the proxy
  refused; this one it lets through).
- **Blocked host**: a host the egress proxy refused a pod (a CONNECT to port 443 the role does not
  allow). The agent reports each one with the pod, how often and when over 7 days, and the Roles page
  lists them per role: a request, which an owner or admin allows for the role (a new settings version,
  through the usual review) or dismisses until it is blocked again. Never allowed by the machine.
  _Avoid_: denied request, allowlist request.
- **Machine audit log**: what entered and left each pod and when pods came and went, kept on the machine
  by the agent, as root, outside the cluster (`/var/log/private-ai/audit/`, one file of JSON lines per
  day, #154): each connection through the egress proxy, each fetch and push through the git relay, each
  pod event (with its role and settings version), each agent action (#316), each MCP call (#349), and a `gap` where a stretch
  of a log was lost before it was read. Never content, never sent to the dashboard, deleted after a
  retention limit (90 days unless set in `agent.env`), exported with `audit export`. _Avoid_: audit log alone where the dashboard's audit
  log (who changed settings, secrets and keys) could be meant.
- **Agent action**: one tool call an AI coding agent made in a pod (a command it ran, a file it wrote or
  edited), as the agent reported it (#316, ADR 18). Recorded in the machine audit log as kind `action`: the
  pod (from its token), the agent, the tool, and the command line (truncated, long random-looking strings
  masked) or the path. Never a file's content or a tool's output. The dashboard gets only how many per pod
  over 7 days and the last one's time and tool. Claude Code only for now. _Avoid_: command log, activity
  (too vague), trace.
- **MCP call**: one call an AI coding agent in a pod made through the MCP relay to a tool of one of its
  role's MCP servers (#349, ADR 19). Recorded in the machine audit log as kind `mcp`: the pod (from its
  token), the server, the tool, the outcome (`allowed`, `blocked`, `failed`, `no_token`) and the service's
  HTTP status. Never its arguments or its result. The dashboard gets only how many per pod over 7 days,
  how many of them blocked, and the last one's time, server and tool. _Avoid_: MCP request (the relay also
  answers lists and pings, which are not recorded), tool call alone (an agent action is one too).
- **Agent actions collector**: the machine component, in its own namespace and with no Kubernetes rights,
  that receives what Claude Code in each pod exports over OpenTelemetry, knows the pod by its own token and
  keeps one line per tool call for the audit log (ADR 18). It reaches nothing. _Avoid_: OTel collector
  (the stock product, which this is not), telemetry server.
- **MCP relay**: the one MCP server of every pod (`podded`), the machine component in its own namespace and
  with no Kubernetes rights that gathers the tools of the MCP servers of the pod's role, each named after its
  server (`linear__list_issues`), and calls them with the MCP token of that pod's own developer, which never
  enters a pod (ADRs 19 and 20, #327). It leaves out and refuses the tools the role blocks (ADR 21). It knows the pod by its own token. Claude Code, Codex and OpenCode in a pod load no other MCP server
  (`/etc/claude-code/managed-mcp.json`, `/etc/codex/requirements.toml`, `/etc/opencode/opencode.json`). _Avoid_: MCP gateway, MCP proxy (the egress proxy is another thing).
- **MCP tool rule**: what a role says of the tools of one of its MCP servers (`mcpTools` in its settings,
  ADR 21): each tool **allowed** or **blocked**, by a default and its exceptions; a tool the service adds
  later follows the default. The MCP relay applies it: a blocked tool is not listed to the agent and a call
  to it is refused. It narrows what the developer's own MCP token allows, never widens it. A server without
  one has every tool allowed. _Avoid_: permission (the key's own rights at the service), denied, tool
  allowlist (the tool catalog is about pod tools, another thing).
- **MCP server catalog**: the MCP servers a role may name (`mcpServers` in its settings) and the relay may
  call, kept in the repository with the tool catalog (`mcpServers`): each its name, MCP address and host, and
  what the connect page shows of it (how the service is called, the key to paste, where it is made), and
  the tools it is known to have, each with the setting the role form suggests (ADR 21).
  Linear's only for now. _Avoid_: connector, integration.
- **MCP token**: a developer's own key for a service's MCP server (their Linear API key), for one pod: a
  sealed secret of kind `mcp_token`, named `<server>_<pod id>`, destination the server's host (ADR 20). Sealed
  in the developer's browser through a connect link, or set on the machine for that pod, which wins. Held
  only by the MCP relay, under its pod; never one for the whole installation, never in a pod, a log or a
  report. Removed with its pod. _Avoid_: MCP key, service account, the pod's token (which only names the pod
  to the relay).
- **Connect link**: the one-time link an owner or admin makes for a pod and sends to its developer, who has
  no account (ADR 20). The page it opens asks for the developer's own key for each MCP server of the pod's
  role and seals it in their browser to the machine key. Its token is in the address's fragment, stored
  hashed, valid 24 hours, spent when it stores tokens; one works per pod, the last one made. _Avoid_:
  invitation, magic link (it logs nobody in).
- **Egress proxy**: the one way out of a pod (ADR 6). It lets each pod, known by its own credentials, reach its role's egress allowlist, and logs every connection with the pod's id. _Avoid_: gateway (the chat mode's LiteLLM).
- **Developer key**: the developer's SSH public key. The only way into their pod.
- **Pod host key**: the SSH host key the agent makes once for each pod (ADR 7). Its fingerprint, shown in the dashboard, proves the pod to the developer and stays the same across restarts.
- **Deploy key**: a repository's own SSH key, registered on its host (read-only, or with write access
  for a `write` repository). Made by the agent on the machine, so the private half exists nowhere else
  (`git-key generate`, and on its own for a repository without a key); the public half is reported, for
  the administrator to register on the host. A key brought along is supplied with `git-key add`, and has
  no public half to report. The private half never goes through the dashboard, and never into a pod.
  _Avoid_: git credential (too vague), token.
- **Repository access**: what the host answers to a repository's deploy key, reported per repository
  (ADR 8): `none` (no key yet), `unauthorized` (the host refused the key), `ok`, or `unreachable` (the
  host could not be reached). Holding a key is not access: only `ok` says the repository works.
  _Avoid_: `access` alone (a role's repository has an `access` too, `read` or `write`: that is what the
  pod may do, this is what the host allows), key present (the weaker thing it replaces), connected.
- **Git relay**: the one way from a pod to its role's repositories (ADR 8). It holds the deploy keys,
  checks each pod's request (its own token, the role's repositories, `write` for a push) and talks to the
  repository's host itself. It also verifies each key against its host, and the agent reports the result
  as the repository's access. _Avoid_: git proxy (the egress proxy is another thing).
- **Model gateway**: LiteLLM in workspace mode (ADR 11), in its own namespace. Pods reach it and it
  reaches the client's provider (Together, Fireworks, any OpenAI-compatible service) with the client's
  key; a pod never does. Opt-in per installation through the settings' `gateway`. _Avoid_: gateway
  alone for the egress proxy, or for chat mode's LiteLLM (the same component, another job).
- **Provider key**: the client's own key for their model provider. A credential, not a setting: a
  sealed secret (kind `provider_key`, name `gateway`) entered on the Keys & access page, whose
  destination is the host of the gateway's `baseUrl`. Held only by the gateway, and only while the
  settings point at that host. Never in a pod, a log or a status report. Once the gateway has it, the
  machine **tests** it at that host (the provider's `/models`) and reports what the provider answered:
  `valid`, `refused` (its HTTP status and error code) or `unreachable` (#288). A key saved before #287
  was sealed with `CREDENTIAL_KEYS` instead, which the dashboard could open: it is asked for again.
- **Sealed secret**: a secret an owner or admin enters in the dashboard, sealed in their browser to the
  installation's confirmed machine key (ADR 16), so the dashboard stores it but cannot read it. What is
  sealed is an envelope: the value with its installation, kind, name, **destination** (where the
  machine may send it) and **version** (the stored one plus one; the machine refuses an older one).
  The dashboard keeps the ciphertext and what it shows; the machine opens it with `age -d` and reports
  what it did with it (`applied`, `destination_changed`, …). _Avoid_: encrypted secret (what was
  stored before was encrypted too, by the dashboard, which could open it: who can open it is the point).
- **Secret set on the machine**: a secret an administrator gives the agent on the machine itself, as root,
  with `secret set <kind> <name> --destination <host>` (an application secret: the option once per bound
  host), the value read on stdin (ADR 16 §11). It never
  passes through a browser or the dashboard, so neither can read or replace it, and it wins over a sealed
  secret of the same kind and name. Kept in `/etc/private-ai/machine-secrets/`, root only; `secret
  remove` takes it off and the sealed one, if any, applies again. Its **source** in the status report is
  `machine`, a sealed secret's `dashboard`; the Keys & access page shows it as "set on the machine".
- **Machine key**: the machine's own [age](https://age-encryption.org) key pair (ADR 16), which
  secrets entered in the dashboard are sealed to, so only the machine can open them. Made by the agent
  on the machine (`age-keygen`), kept in `/etc/private-ai/machine.key` (root only) and never replaced.
  Only its public half (the age recipient) and its **fingerprint** leave the machine. An owner or admin
  confirms the fingerprint once on the Keys & access page, after comparing it with the machine's
  (`machine-key`); a different key reported later is **pending** until an owner or admin confirms it or
  dismisses it as not this machine's key, and nothing is sealed to it. _Avoid_: agent key (the dashboard credential), installation key.
- **Application secret**: a credential an owner or admin gives a role's pods to use without holding it
  (ADR 17), such as a Stripe test key: a name (the environment variable the pods get), a value sealed in
  the browser (kind `application_secret`), its bound hosts and the roles that receive it. The pods only
  ever have its placeholder. _Avoid_: env secret, `.env` (what it replaces), credential alone (deploy
  keys and the provider key are credentials too).
- **Placeholder**: the stand-in a pod has under an application secret's name instead of its value:
  `podded_placeholder_` and 32 random characters, unrelated to the value, made by the dashboard and kept
  when the value is replaced. Worth nothing outside the secret broker. _Avoid_: fake key, dummy value,
  token.
- **Bound host**: an exact host an application secret's value may be sent to, sealed with the value;
  the settings keep a copy that can narrow the list but never widen it. Always in each receiving role's
  egress allowlist. _Avoid_: allowed host (that is the egress allowlist), destination alone (the sealed
  envelope's field, which for an application secret holds its bound hosts).
- **Secret broker**: the machine component, in its own namespace and with no Kubernetes rights, that
  swaps placeholders for application secrets' values in requests to bound hosts (ADR 17). The only
  place HTTPS is decrypted. _Avoid_: MITM proxy, vault, the egress proxy (which never decrypts).
- **Trust bundle**: the file a pod of a role holding an application secret trusts certificates with,
  `~/.pod/trust.pem`: the system's authorities plus each bound host's Podded authority, written at every
  start. The **trust variables** (`SSL_CERT_FILE`, `CURL_CA_BUNDLE`, `NODE_EXTRA_CA_CERTS`,
  `REQUESTS_CA_BUNDLE`, `PIP_CERT`, `GIT_SSL_CAINFO`) point tools at it. `podded-check <host>` says
  whether a host works through the secret broker (#308). _Avoid_: CA bundle alone (the system's is one too).
- **Virtual key**: a pod's own key for the model gateway, derived from the agent's pod key, so its
  usage is attributable and it is revoked with the pod. The only credential Codex and OpenCode have in a pod.
- **Usage**: what a pod used of the model gateway: requests and input and output tokens per day, pod and
  model, read by the agent from LiteLLM's own spend log and reported as counts (ADR 12). Never a prompt or
  a completion. _Avoid_: spend (that is money, which the dashboard works out).
- **Cost inputs**: what only the client knows and enters on the Cost page: their Claude seats and the
  price per seat per month, and what their provider charges per million tokens for each gateway model.
  The open model's cost is usage times those prices; the Claude seats' cost is seats times the price,
  prorated by days. Shown side by side, never as a saving.
- **Role limits**: what a role's `allowedModels` and `budget` set for its pods on the model gateway
  (ADR 13): the models the pods' keys may ask for, and what each pod may spend per day, week or month.
  Limits a company places on its own developers, enforced by the gateway on each pod's virtual key. A
  pod that reached its budget is marked in the dashboard (`budget_reached`). Not a role's memory
  limit, which Kubernetes enforces on the pod. _Avoid_: quota, cap.
