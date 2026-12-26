# Contract fixtures

Shared examples that keep the dashboard and the agent in step. Files here are data only: every
consumer reads them, none generates them. Change a fixture only together with the contract.

| Path | What it is |
| --- | --- |
| `settings/valid/` | Contract 1 settings that must be accepted. |
| `settings/invalid/` | Settings that must be refused (the file name says why). |
| `render/<case>/` | `settings.json` and the exact output it renders to: `groups.txt` and `models.values.yaml` (the `models:` override only). `quoting` holds the YAML edge cases: names starting with a digit, `yes`, `no`, `true`, `null`. |
| `api/` | Sample Contract 2 requests and responses. Files starting with `invalid-` must be refused. |
| `workspace/valid/` | Contract 1 settings in workspace mode (roles and pods) that must be accepted. |
| `workspace/invalid/` | Workspace settings that must be refused (the file name says why). |

## Who consumes them

- **Dashboard**: the zod schema tests (`dashboard/lib/contracts/fixtures.test.ts`) and the renderer
  tests (`dashboard/lib/render/*.test.ts`, via `golden.test-helper.ts`).
- **Mock agent** (`dashboard/tools/mock-agent`): enrolls, polls and reports using `api/`.
- **Real agent** (`agent/`): validates `settings/`, and must render `render/*` byte for byte.
- **Workspace mode**: `workspace/` is read by the dashboard's zod schema
  (`dashboard/lib/contracts/workspace-fixtures.test.ts`) and the agent's validator
  (`agent/test_workspace_contract.py`).
- **Previews**: `api/*previews-response*.json` is read by the dashboard's zod schema
  (`dashboard/lib/contracts/fixtures.test.ts`) and the agent's validator
  (`agent/test_previews_contract.py`); the status report's `previews` by the dashboard only, since the
  agent writes it.
- **Machine key**: `api/*machine-key*.json` is read by the dashboard's zod schema
  (`dashboard/lib/contracts/fixtures.test.ts`); the valid one also by the agent's tests
  (`agent/test_machine_key.py`), which check the fingerprint the agent computes and the report it
  sends against it. The invalid ones by the dashboard only, since the agent writes the field.
- **Sealed secrets**: `api/*secrets-response*.json` and `api/*sealed-envelope*.json` are read by the
  dashboard's zod schema (`dashboard/lib/contracts/fixtures.test.ts`) and the agent's validator
  (`agent/test_secrets_contract.py`); the status report's `secrets` by the dashboard's schema, and the
  valid ones also by the agent's tests (`agent/test_agent.py`), which compare what it reports with them.
- **Blocked hosts**: the status report's `blocked` (`api/*blocked*.json`) is read by the dashboard's zod
  schema (`dashboard/lib/contracts/fixtures.test.ts`); the valid one also by the agent's tests (`agent/test_agent.py`), which compare what it reports
  from a proxy log with it.

See `docs/adr/0002-real-agent-and-installer-integration.md`.

## Contract 1, workspace mode: roles and pods

What a client chooses for an installation in workspace mode (ADR 5): the roles, and the pods created
from them. Chat-mode settings (`models` and `groups`) are unchanged; an installation uses one or the
other. Strict like chat mode: an unknown field anywhere is refused. Example:
`workspace/valid/example.json`. Where a rule comes from spike #144, see
`docs/spikes/workspace-pod/README.md`.

```json
{
  "roles": [{ "alias": "backend", "repos": [{ "url": "https://github.com/acme/api.git", "access": "read" }],
              "tools": ["claude-code"], "egressHosts": ["api.anthropic.com"],
              "mounts": [{ "path": "/data/fixtures", "access": "read-only" }], "runtime": "gvisor" }],
  "pods": [{ "id": "alice-backend", "role": "backend", "owner": "Alice Martin",
             "developerKeys": ["ssh-ed25519 AAAA... alice@laptop"], "state": "running" }]
}
```

**Settings**: `roles` (at least one), `pods` (may be empty), an optional `gateway`, optional
`previews` and optional `applicationSecrets`.

**Role**

| Field | Rule |
| --- | --- |
| `alias` | Same format as a model alias (1 to 40 of `a-z 0-9 . -`, starting with a letter or digit). Unique among roles. |
| `repos` | List, may be empty. Each is `{url, access}`. `url`: `https://` only (what the developer clones; the git relay reaches it with its deploy key, ADR 8), lowercase host, optional port, at least one path segment of `A-Za-z0-9 . _ ~ -`, no `.` or `..` segment, no user, password, query or fragment, at most 200 characters. `access`: `read` or `write`. No URL twice in a role. |
| `tools` | Aliases from the tool catalog (`dashboard/lib/tool-catalog.data.json`, see `pod/README.md`), in the alias format, none twice. The catalog itself is not checked yet. |
| `egressHosts` | The hostnames the role's pods may reach through the egress proxy (ADR 6). Exact lowercase hostnames: at least one dot, labels of 1 to 63 characters, the last one starting with a letter (so never an IP address), at most 253 characters. No wildcard, port or scheme. None twice. |
| `mounts` | List, may be empty. Each is `{path, access}`. `path`: a folder inside the pod under `/data/` (so it cannot cover `/etc` or `/home`), segments of `A-Za-z0-9 . _ -`, no `.` or `..` segment, at most 200 characters. `access`: `read-only` or `read-write`. No path twice in a role. |
| `runtime` | Optional: `standard` (the default) or `gvisor` (#155). |
| `allowedModels` | Optional list of model names in the alias format, none twice. With a `gateway`, each must be one of its `models` and the role's pods can ask the gateway for those only; an empty list or none means every model the gateway offers. Without a `gateway` it is ignored (#189, ADR 13). |
| `budget` | Optional `{usd, period}`: what each of the role's pods may spend on the gateway per `period` (`day`, `week` or `month`; rolling windows of 1, 7 and 30 days, not calendar periods). `usd` is more than 0 and at most 100000, in whole cents. No `budget` means no limit. Ignored without a `gateway` (#189, ADR 13). Examples: `workspace/valid/allowlist-and-budget.json`. |
| `mcpServers` | Optional list of the MCP servers the role's pods reach through the MCP relay (#347, ADRs 19 and 20), by their name in the tool catalog's `mcpServers` (`linear`): a lowercase letter, then up to 22 of `a-z 0-9 -` (no underscore: the name prefixes its tools', `linear__list_issues`, and with `_` and a pod's id it names that pod's token, below). None twice. Never an address or a token: each pod's developer gives their own token, sealed in their browser (Contract 2, `GET /api/agent/secrets`, kind `mcp_token`). The catalog itself is not checked: a name this release's catalog does not have is not used. Absent or empty, the pods reach no MCP server. Examples: `workspace/valid/mcp-servers*.json`, and `workspace/invalid/mcp-server*.json` for what is refused. |
| `mcpTools` | Optional object: per MCP server of the role, which of its tools the pods may use (#348, ADR 21). Each key is one of the role's `mcpServers` (any other is refused), each value `{default, except}`, strict: `default` is `allow` or `block`, what every tool of the server gets; `except` is an optional list of the tools that get the opposite, each named as its server names it (`delete_issue`, never `linear__delete_issue`): 1 to 128 of `A-Z a-z 0-9 _ . -`, none twice, at most 200. So `{"default": "allow", "except": ["delete_issue"]}` blocks one tool, and `{"default": "block", "except": ["list_issues"]}` allows one. A tool the service adds later gets the default. A server without a rule has every tool allowed. The MCP relay applies it: a blocked tool is not listed and a call to it is refused; it narrows what the developer's own token allows, never widens it. Tool names are not checked against anything: a name the server does not have changes nothing. Examples: `workspace/valid/mcp-tools*.json`, and `workspace/invalid/mcp-tools*.json` for what is refused. |
| `resources` | Optional `{memory}`, memory only (#225). `memory` is the pods' container memory limit, a Kubernetes quantity in a restricted form: a whole number with `Mi` or `Gi` (`2048Mi`, `16Gi`; never `4G`, `1.5Gi` or bytes), from 1Gi to 64Gi so a typo cannot ask for the machine. No `resources` means 4Gi. The memory request stays 512Mi for every pod (`pod/README.md`). Examples: `workspace/valid/memory-limits.json`. |

**Gateway** (optional, #186, ADR 11)

Where the open model is served, and which models the pods may ask for. Without it no pod gets a
gateway and everything works as before. Strict: an unknown field is refused, in particular the
provider's key, which is never a setting (it is sealed in the browser and has its own answer,
`GET /api/agent/secrets`; the host of `baseUrl` is where the agent may send it).
Examples: `workspace/valid/gateway.json`.

| Field | Rule |
| --- | --- |
| `baseUrl` | The provider's `https://` address: lowercase host, optional port, optional path segments of `A-Za-z0-9 . _ ~ -`, no `.` or `..` segment, no user, password, query, fragment or trailing slash, at most 200 characters. |
| `models` | 1 to 20 entries `{alias, model}`. `alias`: the name pods see, in the alias format, unique. `model`: the provider's name for it (`Qwen/Qwen3-Coder-480B-A35B-Instruct`), 1 to 200 characters of `A-Za-z0-9 . _ / : -`, starting with a letter or digit. The first is the one Codex and OpenCode use. |

**Pod**

| Field | Rule |
| --- | --- |
| `id` | 1 to 40 of `a-z 0-9 -`, starting with a letter, not ending with a dash. No dot: it becomes part of Kubernetes names and labels. Unique among pods. |
| `role` | The alias of a role in the same settings. |
| `owner` | The developer's display name: 1 to 100 characters (Unicode code points), no control character (C0 or C1) or line separator (U+2028, U+2029), no space at either end. |
| `developerKeys` | 1 to 10 OpenSSH public key lines: `ssh-ed25519`, `ssh-rsa`, `ecdsa-sha2-nistp256/384/521`, `sk-ssh-ed25519@openssh.com` or `sk-ecdsa-sha2-nistp256@openssh.com`, then the base64 data, then an optional comment of printable ASCII (at most 100 characters). No options such as `command=`: each line goes into `authorized_keys` as is. The same key twice is refused, even with another comment. |
| `tools` | Optional. When present, the pod's tools instead of the role's (a subset or an override), same rules as the role's `tools`. |
| `state` | `running` or `stopped`. |

**Previews** (optional, #234, `docs/specs/previews.md` §5.3)

Previews of pull requests: a pull request on one of these repositories runs on the machine for review,
under the role named here. Without `previews` no preview runs, and settings work exactly as before.
Strict: an unknown field is refused. Examples: `workspace/valid/previews*.json`, and
`workspace/invalid/previews-*.json` for what is refused.

```json
"previews": { "domain": "acme-previews.com", "maxRunning": 3, "ttlDays": 7,
              "repos": [{ "url": "https://github.com/acme/api.git", "role": "backend" }] }
```

| Field | Rule |
| --- | --- |
| `domain` | The domain kept for previews: a lowercase hostname (the `egressHosts` rule), at most 200 characters. Each preview's hostname is one label under it. |
| `maxRunning` | How many previews may run at once: a whole number from 1 to 20. |
| `ttlDays` | How many days without a push a preview lasts: a whole number from 1 to 30. |
| `repos` | 0 to 50 entries `{url, role}`. `role` is a role alias of the same settings, and `url` one of that role's `repos` (a preview clones through the git relay, which serves a role's own repositories only). No URL twice. |

**Application secrets** (optional, #303, ADR 17 §6)

The public part of each application secret: what the pods of its roles get instead of its value, and
where the value may go. Never the value itself, which is sealed in the browser to the machine key and
delivered on its own (Contract 2, `GET /api/agent/secrets`, kind `application_secret`). Absent or empty,
everything works exactly as before. Strict: an unknown field is refused, a `value` in particular.
Examples: `workspace/valid/application-secret*.json`, and `workspace/invalid/application-secret*.json`
for what is refused.

```json
"applicationSecrets": [{ "name": "STRIPE_KEY",
                         "placeholder": "podded_placeholder_k3q7wz2n5x4m6pa2hb7ve5ty4rc3dj6s",
                         "boundHosts": ["api.stripe.com"], "roles": ["backend"] }]
```

| Field | Rule |
| --- | --- |
| `name` | The environment variable the pods get: `[A-Za-z_][A-Za-z0-9_]{0,63}` (within the sealed envelope's `name` rule, Contract 2). None twice, even ignoring case. Not a name Podded sets in pods (below), in any case, and not starting with `PODDED_`, in any case. |
| `placeholder` | What that variable holds: `podded_placeholder_` and 32 characters of `a-z 2-7` (20 random bytes in lowercase base32, ADR 17 §5). Made by the dashboard when the secret is created and kept when its value, bound hosts or roles change. None twice. |
| `boundHosts` | 1 to 10 hosts the value may be sent to, by the `egressHosts` rule. None twice. A copy, for display and validation: where the value may go is decided by the list sealed with it, which these can only narrow (ADR 17 §7). |
| `roles` | Role aliases of the same settings, none twice. May be empty: the secret is kept, and no pod gets it. |

At most 50 secrets. **Every bound host must be in each receiving role's `egressHosts`**, so binding a
secret never widens what a role may reach without anyone noticing; a version that breaks this is
refused (the agent's `invalid_settings`).

The names Podded sets in pods, which a secret never replaces: the egress proxy's `HTTPS_PROXY`,
`HTTP_PROXY`, `NO_PROXY` (and their lowercase forms), `NODE_USE_ENV_PROXY` and `EGRESS_PROXY_TOKEN`; the
trust bundle's `SSL_CERT_FILE`, `NODE_EXTRA_CA_CERTS`, `REQUESTS_CA_BUNDLE`, `PIP_CERT`, `GIT_SSL_CAINFO`
and `CURL_CA_BUNDLE`; the git relay's `GIT_RELAY_TOKEN`; the model gateway's `CODEX_HOME`,
`OPENCODE_CONFIG` and `OPENCODE_DISABLE_MODELS_FETCH`; those `pod/base/entrypoint.sh` gives SSH sessions,
`DISABLE_AUTOUPDATER`, `OPENCODE_DISABLE_AUTOUPDATE`, `GOTOOLCHAIN`, `NPM_CONFIG_PREFIX` and `MISE_AUTO_INSTALL`; and `PATH`,
`HOME`, `USER`, `SHELL` and `TERM`. The agent's tests check that every variable it sets in a pod is on
this list or starts with `PODDED_`.

What the agent does with it (#299, ADR 17): each pod of a receiving role gets the placeholder under the
secret's name. The value comes from the machine (`secret set application_secret <name> --destination
<host>`, one option per bound host; the dashboard's sealed values come with #301) and is used only for
the hosts both lists name. While a role holds a secret with a value for at least one host, its pods
trust the secret broker's authorities and the egress proxy sends those hosts to the broker. Without any
value applied, the pods and the egress proxy are made exactly as without the field.

The dashboard stores these settings like chat-mode settings: as numbered versions in
`settings_versions`, one numbering per installation, history never edited (#152). An installation
holds the settings of its mode only; saving or restoring the other mode's settings is refused. The
`settings` of the Contract 2 settings response are those of the installation's mode
(`api/settings-response-workspaces.json`). On a workspace installation the agent reads them as
workspace settings (refusing anything else as `invalid_settings`) and follows the last valid version
on every poll (`agent/pods.py`).

## Contract 2: `hardware`

Status reports may carry a `hardware` object (RAM, free disk, CPU cores, GPUs, as whole numbers):
see `docs/adr/0003-hardware-in-the-status-report.md`. The fixtures `status-request-ok-with-*.json`
and `invalid-status-request-hardware-*.json` cover it for the dashboard, the mock agent and the
real agent.

## Contract 2: `chat_url`

Status reports may carry a `chat_url` (an http:// or https:// address of at most 200 characters)
saying where the chat app can be reached: see `docs/adr/0004-chat-address-in-the-status-report.md`.
The fixtures `status-request-ok-with-chat-url.json` and `invalid-status-request-chat-url-*.json`
cover it. The dashboard keeps it only for a local-network host and never sends it back.

## Contract 2: `mode`

Status reports may carry a `mode`, `"chat"` or `"workspaces"` and nothing else: what the machine was
installed to run (`install.sh --mode`, see `CONTEXT.md`). The agent reads it from
`PRIVATE_AI_MODE` in `agent.env` and sends it in every report. Optional, so an agent from before
workspace mode keeps working: the dashboard then shows chat, the only thing such a machine runs. A
report without it leaves the stored value as it is. In workspace mode the agent sends no `chat_url`,
and `lockdown_enabled` is read in the pods namespace. The fixtures `status-request-ok-workspaces.json`
and `invalid-status-request-mode-*.json` cover it; the other `status-request-ok-with-*.json` show a
chat machine's report.

## Contract 2: `pods`

A workspace installation's status reports carry `pods` once the agent has read them: one entry per pod
of the version it follows, in the settings' order. Each is `{id, state, reason}`: `id` in the pod id
format, `state` one of `creating`, `ready`, `failed` or `stopped`, and `reason` a short sentence
(at most 200 characters) when the pod failed, `null` otherwise. The agent picks the reason from a
fixed list (an image could not be pulled, a crash loop, Kubernetes refused the pod, not enough
resources, a tool missing from the catalog...): nothing from the cluster or the pod is sent. At most
500 entries. A deleted pod is no longer listed. The agent reports again only when a state changes.
Each entry may also carry `ssh` (ADR 7): `{host, port, fingerprint}`, how a developer reaches the pod,
or `null` while it is not known. `host` is an IPv4 address or a lowercase hostname (no user, port or
leading dash: it goes into an `ssh` command line), `port` the pod's node port (1 to 65535), and
`fingerprint` its host key's SHA256 fingerprint as `ssh` prints it (`SHA256:` and 43 base64
characters). An agent from before SSH access leaves it out.
Optional. The dashboard stores the latest list with the installation (`installations.pods`), keeping
`ssh` only for a host of a local network, as for `chat_url`. The fixtures
`status-request-ok-workspaces-with-pods.json` and `invalid-status-request-pod-*.json` cover it.

A pod entry may also carry `budget_reached: true` (#189, ADR 13): its role has a spend limit on the model
gateway and the pod has reached it, so the gateway refuses its requests until the period renews. Absent
means no limit or not reached. A boolean and nothing more: never the amount spent. The fixture
`status-request-ok-workspaces-with-budget-reached.json` covers it.

A pod entry may also carry `actions` (#316, ADR 18): what the pod's AI agent did over the last 7 days (UTC
days, today included), `{count, last, tool}`. `count` is how many tool calls it reported (a whole number,
1 to 10^12), `last` the time of the last one (`YYYY-MM-DDTHH:MM:SSZ`, UTC) and `tool` that one's tool name
(1 to 128 of `A-Z a-z 0-9 _ . : -`), or `null` when the agent named none the collector could keep. Absent
means none in 7 days, or an agent from before agent actions. Never the command line or the path: those
stay in the machine's audit log. The dashboard stores it with the pod. The fixtures
`status-request-ok-workspaces-with-actions.json` and `invalid-status-request-pod-actions-*.json` cover it.

A pod entry may also carry `mcp` (#349, ADR 19): the calls the pod's AI agent made through the MCP relay
over the last 7 days (UTC days, today included), `{count, blocked, last, server, tool}`. `count` is how
many calls to a tool of one of its role's MCP servers (a whole number, 1 to 10^12: allowed, blocked, failed
or without a token), `blocked` how many of them its role's rule blocked (0 to `count`), `last` the time of
the last one (`YYYY-MM-DDTHH:MM:SSZ`, UTC), `server` that one's MCP server (its name in the tool catalog)
and `tool` its tool at that server (1 to 128 of `A-Z a-z 0-9 _ . : -`), or `null` when what the agent asked
for was not a name. Absent means none in 7 days, or an agent from before they were counted. Never a
call's arguments or its result: the relay records neither, and each call's outcome stays in the machine's
audit log. The dashboard stores it with the pod. The fixtures
`status-request-ok-workspaces-with-mcp-calls.json` and `invalid-status-request-pod-mcp-calls-*.json` cover
it.

## Contract 2: `usage`

A workspace installation with a model gateway sends `usage` in its status reports: what the pods used
of it over the last 31 days (#187, ADR 12). One entry per day, pod and model, each listed once, at most
5000: `{day, pod, role, model, requests, input_tokens, output_tokens}`. `day` is `YYYY-MM-DD` in UTC,
`pod` a pod id, `model` a model alias of the settings, the three counts whole numbers of at least 0.
`role` is the pod's role alias, or `null` for a pod the settings no longer have: the dashboard then
keeps the role it stored. Counts, ids and names only: no prompt, no completion and no money, since the
cost is worked out in the dashboard from the prices the client enters. Each entry replaces the stored
row for its day, pod and model; days the report does not carry are left alone, and a report with no
`usage` changes nothing. Fixtures: `status-request-ok-workspaces-with-usage.json` and
`invalid-status-request-usage-*.json`.

## Contract 2: `repos`

A workspace installation's status reports carry `repos` once the agent has read its deploy keys: one
entry per repository of the roles of the version it follows, in the roles' order, each listed once.
Each is `{url, key_present}`: `url` in the role's repository format, and `key_present` `true` when the
machine has the repository's deploy key (ADR 8). The key itself never leaves the machine: the agent
only lists the names of the keys it holds. At most 500 entries. Optional; the dashboard accepts it and
does not store it yet (#153), the new fields included.

An entry may also carry two optional fields beside `key_present`, which stays and stays required
(#196, ADR 8): `public_key`, the public half of the deploy key as one line of text (1 to 1000
characters), and `access`, whether the host accepts the key: `none` (no key), `unauthorized` (the host
refused it), `ok` or `unreachable` (the host could not be reached). A reader shows `access` when it is
there and falls back to `key_present` when it is not, so an agent and a dashboard on different versions
keep working. The agent makes the deploy key itself (#197) and sends `public_key` for a key it made;
a key brought with `git-key add` has none. It sends `access` for every key (#198, the relay verifies
it). The fixtures `status-request-ok-workspaces-with-pods.json` (only `key_present`),
`status-request-ok-workspaces-with-repo-access.json` (all three) and `invalid-status-request-repo-*.json`
cover it.

## Contract 2: `machine_key`

A workspace installation's status reports carry `machine_key` (#286, ADR 16): the public half of the
machine's own [age](https://age-encryption.org) key pair, which secrets entered in the dashboard will be
sealed to. The agent makes the pair with `age-keygen` the first time it runs and keeps the private half
in `/etc/private-ai/machine.key` (root only, never replaced); the private half is never sent.

```json
"machine_key": { "recipient": "age17skzq8ksmgm688agygthln8657rsne7m3cn8dau4gmnaxy4ytuzq6mvg9a",
                 "fingerprint": "1621 f426 e5da ea78 8939 9243 1d76 9033" }
```

| Field | Rule |
| --- | --- |
| `recipient` | The public half as `age-keygen` prints it: `age1` and 58 lowercase bech32 characters (`0 2-9 a c-h j-n p-z`). |
| `fingerprint` | What a person compares: the first 32 hex characters of the SHA-256 of the recipient's text, lowercase, in 8 groups of 4 separated by one space. |

Strict: an unknown field is refused. The schema checks the shape; the dashboard also refuses (`400`) a
report whose `fingerprint` is not its `recipient`'s. Optional, so an agent from before #286 keeps working
(the dashboard then says to update the machine); a report without it leaves the stored key as it is.
The dashboard keeps every key the machine reported. An owner or admin confirms one once after
comparing the fingerprint with the machine's (`machine-key` command, or the end of `install.sh`), or
dismisses it as not this machine's key. A different key reported later stays pending until an admin
confirms or dismisses it, even when the machine reports the confirmed key again, and is never treated as
confirmed. Fixtures:
`status-request-ok-workspaces-with-machine-key.json` (the agent's tests check that its fingerprint of
that recipient is the fixture's) and `invalid-status-request-machine-key-*.json`.

## Contract 2: `release_version`, and `GET /api/agent/release`

Updating an installed machine (#179, ADR 9). Two halves, both optional for an older agent:

**What the machine runs.** Status reports may carry a `release_version`: the release package the
machine was installed from, as `install.sh` read it from the package's `VERSION` file and wrote it
into `agent.env`. Same shape as the other version labels (1 to 50 characters). An agent from before
updates, or one installed from a checkout rather than a release, sends none, and the dashboard shows
"not reported". A report without it leaves the stored value as it is. Fixtures:
`status-request-ok-with-release.json` and `invalid-status-request-release-version-empty.json`.

**What the machine should run.** `GET /api/agent/release`, with the agent key, answers:

| Status | Meaning |
| --- | --- |
| `200 {version, sha256, url}` | the release a client chose for this installation |
| `204` | nobody chose one: keep running what is installed |
| `401` | bad or revoked key (`429` over the rate limit) |
| `500` | our failure; the agent asks again at its next poll |

`version` is a release version with no leading `v` (`0.6.0`, `1.0.0-rc.1`), `sha256` the package's
checksum as 64 lowercase hex characters, and `url` an `https://` address of the package. Strict: an
unknown field means the answer is refused. The agent asks on every settings poll and ignores an
answer it does not understand rather than reporting the machine as broken.

The agent then **checks the download against `sha256` before anything in it is unpacked or run**
(and refuses a body shorter than the server promised),
runs the new release's `install.sh`, and stops so systemd starts it again on the new code. A failed
update is reported as an error with one of `update_download_failed`, `update_checksum_mismatch`,
`update_package_invalid`, `update_unpack_failed`, `update_install_failed` or
`update_install_timeout`, and the machine keeps running what it had. Fixtures:
`release-response.json` and `invalid-release-response-*.json`.

## Contract 2: `GET /api/agent/secrets`, and the sealed envelope

The secrets a machine needs and its settings cannot carry, each sealed in an administrator's browser to
the machine key (#287, ADR 16), so only the machine can open them: the model gateway's provider key, and
the application secrets entered on the Keys & access page (#301, ADR 17 §7). Asked on every poll, with
the agent key, because saving or removing a secret changes no settings version. An agent from #287 on
asks only this, never `GET /api/agent/credentials`.

| Status | Meaning |
| --- | --- |
| `200 {installation_id, secrets}` | the sealed secrets of this installation. May be empty. |
| `401` | bad or revoked key (`429` over the rate limit) |
| `500` | our failure: the agent keeps what it has and asks again at its next poll |

```json
{ "installation_id": "0b8f6a3e-2c1d-4f7a-9e55-3d2a1c4b6e70",
  "secrets": [{ "kind": "provider_key", "name": "gateway",
                "fingerprint": "1621 f426 e5da ea78 8939 9243 1d76 9033",
                "ciphertext": "-----BEGIN AGE ENCRYPTED FILE-----\n…\n-----END AGE ENCRYPTED FILE-----\n" }] }
```

| Field | Rule |
| --- | --- |
| `installation_id` | The installation the agent key belongs to, a lowercase UUID. The agent keeps the first one it learns (from enrollment, or this answer for a machine enrolled before #287) in `/etc/private-ai/installation-id` and refuses an answer naming another. |
| `kind` | A lowercase word (`[a-z][a-z0-9_]{0,31}`): `provider_key`, `application_secret` or `mcp_token`. A later dashboard may add others, which an agent that does not know them ignores. |
| `name` | Tells two secrets of one kind apart: a letter or `_`, then up to 63 of `A-Z a-z 0-9 _ -`. The model gateway's provider key is `gateway`; an application secret is named as in the settings' `applicationSecrets`; an MCP token is named after its server and its pod, `<server>_<pod id>` (`linear_alice-backend`, #347, ADR 20). |
| `fingerprint` | The fingerprint of the machine key it was sealed to (Contract 2, `machine_key`). An agent whose own key has another fingerprint does not try to open it. |
| `ciphertext` | The sealed envelope, as age's ASCII armor (`age -a`): the `BEGIN AGE ENCRYPTED FILE` line, base64 lines of 64 characters (the last one shorter), the `END` line. At most 16384 characters. |

Strict: an unknown field, here or in an entry, means the answer is refused; at most 1000 entries (100
before MCP tokens, #347, which are one per pod and server: an agent from before them refuses a longer
answer and keeps what it has), no kind and name twice. There is no plain value anywhere in it: the dashboard never has one.

**The sealed envelope** is what the browser encrypts, with `age-encryption`, to the confirmed machine
key, and what the agent reads from `age -d -i /etc/private-ai/machine.key` (the ciphertext on stdin,
the envelope on stdout, never a secret in a command's arguments). Fixtures: `api/sealed-envelope.json`
and `api/invalid-sealed-envelope-*.json`, read by the dashboard's schema (which the browser checks
before sealing) and the agent's validator.

```json
{ "v": 1, "installation": "0b8f6a3e-2c1d-4f7a-9e55-3d2a1c4b6e70", "kind": "provider_key",
  "name": "gateway", "destination": "api.together.xyz", "value": "tok-…", "version": 3 }
{ "v": 1, "installation": "0b8f6a3e-2c1d-4f7a-9e55-3d2a1c4b6e70", "kind": "application_secret",
  "name": "STRIPE_KEY", "destination": ["api.stripe.com", "files.stripe.com"], "value": "sk_test_…", "version": 2 }
{ "v": 1, "installation": "0b8f6a3e-2c1d-4f7a-9e55-3d2a1c4b6e70", "kind": "mcp_token",
  "name": "linear_alice-backend", "destination": "mcp.linear.app", "value": "lin_api_…", "version": 1 }
```

| Field | Rule |
| --- | --- |
| `v` | `1`. |
| `installation`, `kind`, `name` | As above. The agent uses the value only when they are the ones it was delivered as: its own installation, and the entry's kind and name. |
| `destination` | Where the value may be sent: for the provider key, the host of the gateway's `baseUrl` (no scheme, port or path), lowercase; for an application secret, the list of its bound hosts (1 to 10, by the `egressHosts` rule), sorted, none twice; for an MCP token, its server's host, by the `egressHosts` rule (never an IP address). Each kind has only its own shape. |
| `value` | The secret: 1 to 4096 printable characters with no space. An application secret's `name` is an environment variable's (`[A-Za-z_][A-Za-z0-9_]{0,63}`). An MCP token's `name` is its server's (a role's `mcpServers` rule), `_`, and its pod's id (the pod `id` rule): neither holds an underscore, so it is cut in one place. |
| `version` | A whole number from 1 to 2147483647: the version the dashboard stored, plus one, chosen by the browser before sealing. |

Strict, like everything else here. What the agent does with an entry:

- It **opens** it only if the fingerprint is its machine key's; one sealed to another key, or that
  `age` does not open, is `cannot_be_opened`. One that opens but breaks the envelope's rules, or is for
  another installation, kind or name, is `invalid`.
- It keeps the **highest version it gave the gateway** per kind and name, and the host it gave it for,
  in `/etc/private-ai/secret-versions.json` (root only; numbers and hosts, never values), also after a
  restart and after a removal. They are its installation's: a machine enrolled again as a new
  installation starts them again, and never keeps the key given for the one before. A higher version is applied. The same version is the one applied: nothing changes.
  A lower one, or the same one once the secret was removed, is refused (`older_version_refused`) and the
  gateway keeps what it has.
- It gives the provider key to the gateway only while the settings' `baseUrl` host equals the sealed
  `destination`; otherwise the gateway gets no key (`destination_changed`).
- It gives an application secret's value to the secret broker for the hosts both its sealed list and
  the settings' `boundHosts` name, and only while the settings have a secret of that name: the settings
  can narrow where a value goes, never widen it. A host only the settings name is never routed, and is
  reported `bound_hosts_changed`. `secret-versions.json` keeps the sealed list as the secret's
  destination, so after a restart while the dashboard cannot be read the broker keeps the value it
  holds, for those hosts only.
- It gives an MCP token (kind `mcp_token`, #347, ADR 20) to the MCP relay for the pod its name ends with,
  and for no other, only while the settings have that pod, its role names that server (`mcpServers`) and
  the tool catalog's host for the server equals the sealed `destination` (otherwise `destination_changed`).
  The browser that seals it is the pod's developer's, through a connect link, not an administrator's. Once
  the settings no longer have the pod, the version it gave is marked removed in `secret-versions.json`, so
  it is never given again, also to a later pod of the same id; the next version is.
- **Unknown is not none** (ADR 11 §10): a `404` (a dashboard from before #287), a `500`, a failed request
  or an answer that breaks the contract keeps what the gateway has, as does an entry that cannot be
  opened or is refused. Only a `200` whose list no longer has the secret removes it, at that poll.
  Keeping is never sending elsewhere: once the settings point the gateway at another host than the one
  the kept key was given for, the gateway loses it, whatever the dashboard answers.

Fixtures: `api/secrets-response*.json`, `api/invalid-secrets-response-*.json`, `api/sealed-envelope*.json`
and `api/invalid-sealed-envelope-*.json`, read by the dashboard's schema and the agent's validator.

## Contract 2: `secrets` in the status report

A workspace installation's agent from #287 on reports what it did with each secret it uses, once it has
read `GET /api/agent/secrets` or used a secret set on the machine, on every report. Never a value.
Optional, so an older agent keeps working.

```json
"secrets": [{ "kind": "provider_key", "name": "gateway", "source": "dashboard", "version": 3, "state": "applied" }]
```

| Field | Rule |
| --- | --- |
| `kind`, `name` | As in `GET /api/agent/secrets`. |
| `source` | Where the value came from (#289): `dashboard` (sealed in the browser, listed by `GET /api/agent/secrets`) or `machine` (set on the machine with `secret set`, below). `null` with `value_missing` only: there is no value. Optional: an agent from #287 sends none, and its secrets are all the dashboard's. |
| `state` | `applied` (the gateway, or the secret broker, has it), `destination_changed` (the settings send it elsewhere: enter it again), `older_version_refused`, `cannot_be_opened` or `invalid` (see above). For an application secret (kind `application_secret`, #299, ADR 17 §7), also `bound_hosts_changed` (the settings name a bound host the value was not given for: it is applied for the hosts both name; enter it again) and `value_missing` (the settings have the secret and the machine has no value for it). A secret set on the machine is only ever `applied`, `destination_changed` or `bound_hosts_changed`. |
| `version` | The envelope's version, for `applied`, `destination_changed`, `bound_hosts_changed` and `older_version_refused`; `null` for `cannot_be_opened` and `invalid`, whose envelope the agent does not trust, for a secret set on the machine, which has no envelope, and for `value_missing`. |
| `test` | Optional, and only with `applied`: what the provider answered when the machine tried the provider key it gave the gateway (#288, below). Absent while not tested, and from an agent before #288. |
| `use` | Optional, and only for an application secret the secret broker has (`applied` or `bound_hosts_changed`): which pods used it, and when (#302, below). Absent while the broker's counts were never read, and from an agent before #302. |

**The key test** (#288, ADR 16 §10). After giving the provider key to the gateway, the agent asks the
provider's model list with it, from the machine: `GET {baseUrl}/models` with `Authorization: Bearer
<key>`, at the address the settings give, whose host is the sealed `destination`. It follows no
redirect: that would carry the key to another address.

```json
"test": { "result": "refused", "http_status": 401, "code": "invalid_api_key" }
```

| `result` | Meaning |
| --- | --- |
| `valid` | The provider answered a 2xx: it accepts the key. |
| `refused` | Any other answer, with `http_status` (300 to 599) and `code`: the provider's error code as an OpenAI-compatible answer names it (`error.code`), `[A-Za-z][A-Za-z0-9_.-]{0,63}`, or `null` when it names none, names something else, or names the key itself. Nothing else of the answer is kept. |
| `unreachable` | No answer: the host does not resolve, no connection, a certificate that does not verify, a timeout. |

`http_status` and `code` come with `refused` only; strict otherwise. The provider's verdict on the key
(`valid`, or a refusal other than `429` and `5xx`) is asked once per key, version and address, so again
when one changes (the same key entered again is a new version) or the agent restarts. An answer that says nothing of the key (`unreachable`, `429`,
`5xx`) is asked again 10 minutes later. Telling is all it does: the gateway keeps a refused key.

**Which pods used an application secret** (#302, ADR 17 §8). The secret broker counts, per secret and
pod, the requests it sent with the value (`injected`), those it refused for the secret's placeholder
(`refused`), and when it last sent the value (`last_used`). The agent reads them on each poll with
`secret-broker stats` and reports them for the pods the settings have:

```json
"use": { "since": "2026-12-20T08:00:00Z",
         "pods": [{ "pod": "alice-backend", "injected": 12, "refused": 1, "last_used": "2026-12-20T09:30:00Z" }] }
```

| Field | Rule |
| --- | --- |
| `since` | When the broker started counting, UTC to the second (`YYYY-MM-DDTHH:MM:SSZ`). The counts start again from zero when the broker restarts. |
| `pods` | Each pod that used the secret or had its placeholder refused since then, by pod id, none twice, at most 500. Empty: nobody used it since `since`. |
| `injected`, `refused` | Whole numbers from 0 to 10¹². |
| `last_used` | When the value was last sent for that pod, UTC to the second; `null` when, and only when, `injected` is 0. |

Names, counts and times only: never a header, a path, a query string or a body. Counts the agent
cannot read keep the last ones it read. The dashboard keeps the latest `last_used` it was told per
installation, secret and pod, so a restart of the broker never loses when a secret was last used; the
broker's log lines (ADR 17 §8) are the full record.

Strict, at most 1000 entries (100 before #347), no kind and name twice. A secret the dashboard no longer
lists is no longer reported; a provider key is not reported while the settings configure no gateway. An
application secret is reported, after the provider key, for each one the settings have, in their order,
and no longer once they do not. An MCP token (#347) is reported last, for each pod and server of its role
the machine has a token for, with the states of a provider key (`applied` once the relay was given it); a
pod whose developer gave none has no entry. Fixtures:
`api/status-request-ok-workspaces-with-secret*.json`, `api/status-request-ok-workspaces-with-application-secret*.json`,
`api/status-request-ok-workspaces-with-mcp-tokens.json`
and `api/invalid-status-request-secret-*.json`, read
by the dashboard's schema; the agent writes the field, and its tests compare what it reports with the
valid ones.

**A secret set on the machine** (#289, ADR 16 §11) is one an administrator gives the agent as root with
`private_ai_agent.py secret set <kind> <name> --destination <host>`, the value on stdin (not echoed on a
terminal, never an argument). The agent keeps it in `/etc/private-ai/machine-secrets/` (root only) and
it never reaches the dashboard: only its kind, name, source and state are reported, and once it is
applied the key test's answer (`test`, above), asked again whenever another key is set.

- **The machine wins.** While one is set, the dashboard's secret of the same kind and name is not even
  opened, and the dashboard can neither replace nor remove it: removing the dashboard's own takes off
  only that one. Its removal is still kept, so it cannot be served back later.
- **Its destination is checked** as a sealed secret's: the gateway gets it only while the settings'
  `baseUrl` host is the one it was set for; otherwise it gets no key (`destination_changed`), and the
  dashboard's does not take its place.
- `secret remove <kind> <name>` takes it off: at the next poll the gateway gets the dashboard's, if one is
  listed and usable, and otherwise no key. Unknown is not none only for what came from the dashboard: a
  value taken off the machine is never kept while the dashboard's answer is unknown.
  `/etc/private-ai/secret-versions.json` names the secrets whose value came from the machine for that
  (`"machine": ["provider_key/gateway"]`), until the dashboard's value replaces it or the dashboard lists
  none; the field is left out when it names none.
- `secret list` prints each one's kind, name, source and destination, never a value: the secrets set on
  the machine, and the dashboard's the gateway was given (with their version).
- **An application secret** (#299, ADR 17 §7) is set with `secret set application_secret <name>
  --destination <host>`, the option once per bound host (1 to 10, by the `egressHosts` rule); its name is
  the one the settings give it, and its placeholder and roles come from there. Its value goes to the
  secret broker only for the hosts both its list and the settings name, and to none while the settings
  have no secret of that name.
- **An MCP token** (#347, ADR 20) is set for one pod with `secret set mcp_token <server> --pod <pod id>
  --destination <host>`: `<server>` a server of the tool catalog, `<host>` its host, and the pod one the
  settings the machine applied have. It is kept as `mcp_token` `<server>_<pod id>`, wins over the one that
  pod's developer sealed, and is removed with `secret remove mcp_token <server> --pod <pod id>`, or by the
  agent once the settings no longer have the pod. Without `--pod` it is refused: there is no token for the
  whole installation.

## Contract 2: `GET /api/agent/credentials`

**Frozen** (#287): an agent from #287 on no longer asks it, and nothing new is saved to it. It keeps
answering as below for older agents until the values sealed with `CREDENTIAL_KEYS` are gone (#290); it
will then answer `404`, never `204` (ADR 16 §7).

The secrets a machine needs and its settings cannot carry (#186, ADR 11). Today one: the client's key
for the model gateway's provider. Asked on every poll, with the agent key, because replacing or
taking back a key changes no settings version and the settings answer is a `304` for as long as the
version is the same one.

| Status | Meaning |
| --- | --- |
| `200 {gateway_provider_key}` | the key, for an installation whose settings configure a gateway |
| `204` | nothing to collect (no gateway, or no key saved): the agent removes the key it holds |
| `401` | bad or revoked key (`429` over the rate limit) |
| `500` | our failure (a key that cannot be opened is one): the agent keeps what it has and asks again |

The key is 1 to 4096 printable characters with no space. Strict: an unknown field means the answer is
refused. It is **opaque** to the agent, which checks the shape and writes it into the Secret
`gateway-provider` of the gateway's namespace without reading it: that is what lets the delivery become
client-side encryption later without changing anything else. The agent treats a `404` (a dashboard
from before the gateway) as nothing to collect, and an answer it cannot make sense of as "keep what I
have". It never logs the key or sends it back in a status report. Fixtures: `api/credentials-response.json`
and `api/invalid-credentials-response-*.json`; `api/settings-response-workspaces-with-gateway.json`
shows the settings that go with it.

## Contract 2: `GET /api/agent/previews`

The previews an installation should run now (#234, `docs/specs/previews.md` §5.1). Asked on every poll
with the agent key, like the credentials, because a push or a closed pull request changes them without a
new settings version.

| Status | Meaning |
| --- | --- |
| `200 {previews}` | the wanted previews, with an `ETag`. May be empty. |
| `304` | `If-None-Match` matched the `ETag`: nothing changed |
| `401` | bad or revoked key (`429` over the rate limit) |
| `500` | our failure: the agent keeps what runs and asks again at its next poll |

```json
{ "previews": [{ "id": "pv3k9q2m7x0a", "repo": "https://github.com/acme/api.git", "pr": 42,
                 "sha": "4f1c0e2a9b7d6c5e4f3a2b1c0d9e8f7a6b5c4d3e", "generation": 3,
                 "hostname": "pr-42-api.acme-previews.com" }] }
```

Strict: an unknown field, here or in an entry, means the answer is refused. At most 20 entries, no id
or hostname twice. The dashboard sends at most `previews.maxRunning`; the schemas cannot see the settings,
so they check the shape and the absolute limit only.

| Field | Rule |
| --- | --- |
| `id` | `pv` and 10 of `a-z 0-9`, made by the dashboard. Its proxy and relay identity is `pv.<id>`, with a dot no pod id can have. |
| `repo` | A repository URL in the Contract 1 format. The dashboard lists only repositories of the settings' `previews.repos`. |
| `pr` | The pull request's number, a whole number from 1 to 10⁹. |
| `sha` | The commit to run: 40 lowercase hex characters. |
| `generation` | A whole number from 1 to 10⁹, raised by a push or a rebuild. A status for an older generation never counts for a newer one. |
| `hostname` | Where reviewers open the preview: a lowercase hostname. The dashboard makes it one label under `previews.domain`. |

**Unknown is not none** (as for the credentials): a `404` (a dashboard from before previews), a `500`, a
failed request or an answer the agent cannot read leaves the running previews as they are. Only a `200`
with an empty list removes them. Fixtures: `api/previews-response*.json` and
`api/invalid-previews-response-*.json`.

## Contract 2: `previews` in the status report

A workspace installation with previews sends `previews` in its status reports: one entry per preview the
agent knows, at most 50, no id twice. A removed preview is no longer listed. Reported when a state
changes, like `pods`. Optional, so an agent from before previews keeps working.

```json
"previews": [{ "id": "pv3k9q2m7x0a", "generation": 3, "state": "running", "reason": null,
               "config": { "port": 3000, "postgres": true, "steps": 3 } }]
```

| Field | Rule |
| --- | --- |
| `id` | A preview id, as in `GET /api/agent/previews`. |
| `generation` | The generation this state is about, a whole number from 1 to 10⁹. |
| `state` | `starting`, `running` or `failed`. |
| `reason` | `null`, or one word from a fixed list: `no_config`, `invalid_config`, `clone_failed`, `not_in_role`, `tool_missing`, `setup_failed`, `start_failed`, `healthcheck_failed`, `out_of_memory`, `no_capacity`, `tunnel_missing`, `unknown`. Required when the preview failed. A preview that is not failed may carry one too, for example `tunnel_missing` on a running preview (it runs, but cannot be reached) or `no_capacity` on a starting one. |
| `step` | Optional, only with `setup_failed`: which `setup` command failed, from 1 to 20. |
| `config` | Optional, once `podded.yaml` was read: `{port, postgres, steps}`. `port` 1024 to 65535 and not 2222, 5432 or 8081; `postgres` a boolean; `steps` the number of `setup` commands, 0 to 20. Never the commands: they are the client's code. Strict. |

Nothing from the preview's output is ever reported: the agent maps what the preview's runner writes to
the list above, and anything else to `unknown`. Fixtures: `api/status-request-ok-workspaces-with-previews.json`
and `api/invalid-status-request-preview-*.json`.

## Contract 2: `blocked` in the status report

A workspace installation's agent from #315 on reports the hosts the egress proxy refused each pod
(ADR 6 §6), over the last 7 days, once it has read the proxy's log: a blocked attempt is a request, for
an administrator to allow the host for the pod's role in the dashboard, or not. Nothing is ever allowed
by the machine. Optional, so an older agent keeps working; absent while the log was never read.

```json
"blocked": [{ "pod": "alice-backend", "host": "crates.io", "count": 3,
              "first": "2026-12-19T08:00:00Z", "last": "2026-12-20T09:30:00Z" }]
```

| Field | Rule |
| --- | --- |
| `pod` | A pod id the settings have. |
| `host` | The host the pod asked for, by the `egressHosts` rule (lowercase, no port, no IP address). |
| `count` | How many times it was refused in the window, a whole number from 1 to 10¹². |
| `first`, `last` | The first and last time, UTC to the second (`YYYY-MM-DDTHH:MM:SSZ`), `first` never after `last`. |

On each poll the agent reads the proxy's lines since the last ones it read (`kubectl logs --timestamps
--since-time`, the kubelet's time on each line saying where it got to), from every proxy pod and from the
container before a restart (`--previous`), and keeps the counts per pod and
host in `/var/lib/private-ai/blocked-hosts.json` (root only), so a restart neither loses nor counts a
line twice. It keeps only a refusal a role's allowlist could lift: a CONNECT to port 443 of a host name,
refused after the pod proved who it is (`TCP_DENIED/403`). Not another port, plain HTTP, an IP address
or a client without valid credentials (`407`, whose pod name is only the client's word). Host names, pod
ids, counts and times only: a CONNECT carries no path, and the client's address is not kept. A log that
cannot be read keeps the last counts.

Strict, at most 300 entries (the most recent), no pod and host twice. Each report replaces the stored
list. Fixtures: `api/status-request-ok-workspaces-with-blocked.json` and
`api/invalid-status-request-blocked-*.json`.

## Contract 2: behaviour after a 401

`GET /api/agent/settings` and `POST /api/agent/status` answer `401` when the agent key is unknown or
revoked. A revoked key never works again. What the agent does, and what the dashboard can rely on:

- **Stop applying.** The agent applies no settings from then on, even if the dashboard would send some.
  The machine keeps running the last version it applied.
- **Poll every 10 minutes.** The agent does not exit (systemd would restart it in a loop) and does not
  back off further. It keeps calling the dashboard with the same key at the slow rate. A 401 is the only
  thing that triggers this.
- **Log locally.** The agent writes one error line to its own log (journal of `private-ai-agent`)
  saying the key was revoked and that it must enroll again. It sends nothing to the dashboard, which
  would refuse it anyway.
- **Never recovers on its own.** The key stays revoked for good: no later answer, not even a `200`, makes
  the running agent apply settings again. The agent keeps this only in memory, so a restart of the
  service clears it, but the old key is still refused.
- **Re-enroll with a new token.** An owner or admin creates a new enrollment token in the dashboard and
  runs `sudo ./install.sh --agent-token <token>` on the installation. The installer replaces the old key.
  Then restart the service (`sudo systemctl restart private-ai-agent`): the installer only runs
  `systemctl start`, which leaves an agent that is already running as it is, so it would keep ignoring
  settings. The agent then applies settings again.

The poll interval is `REVOKED_POLL_SECONDS` in `agent/private_ai_agent.py`.
