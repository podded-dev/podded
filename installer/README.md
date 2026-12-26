# Podded installer (MVP)

One command installs a private AI assistant (Podded) on a single machine:

```
chat app (Open WebUI)  ->  gateway (LiteLLM)  ->  model server (Ollama)
                                  |
                            its database (Postgres)
```

All traffic between these stays inside the machine, and a network lockdown blocks
everything else, including the internet.

## Install

Supported platform: Ubuntu 24.04 on `x86_64` and `aarch64` (arm64). Use a fresh VM (16 GB RAM or more, 80 GB disk, internet access once).

To enroll in a dashboard, copy the command from its "Add installation" page:

```
curl -fsSL https://<dashboard>/install.sh | sudo bash -s -- --agent-token enr_...
```

To read the script first, download it with `curl -fsSL https://<dashboard>/install.sh -o install.sh`, then run `sudo bash install.sh --agent-token enr_...`. From a checkout of this package:

```
sudo ./install.sh --mode chat
```

Without `--mode` it installs [workspace mode](#workspace-mode) instead. In chat mode it installs
k3s and helm, creates random secrets, downloads the models, creates one
gateway key per line of `groups.txt`, turns the lockdown on, and runs the self-checks.
The first run downloads several GB, so expect it to take a while.

Open the chat app at `http://<machine-ip>:30080` and log in with the administrator
account the installer prints at the end (see [Chat app login](#chat-app-login)).

### Workspace mode

`sudo ./install.sh` (the default, same as `--mode workspaces`) installs developers' pods instead of
the chat app: k3s, the
base namespace, the agent, and the chart's workspaces stack (`stack: workspaces`). That is only
the pods namespace (`private-ai-pods`, Pod Security `restricted`), the egress proxy, the git relay's
namespace and their lockdown: everything in and out of the pods namespace is denied except name
lookups, and what each pod's own policy adds (the egress proxy, the git relay). No model is downloaded and none of the four chat
services (Ollama, LiteLLM, Open WebUI, Postgres) is installed, so the machine needs no more than
4 GB of RAM and 20 GB of disk. The self-checks run in this mode too, from a test pod of their own
(see [What the self-checks prove](#what-the-self-checks-prove)).

The pods are made by the agent, not by the installer: on every poll it applies each pod of the
last settings version with `kubectl apply` (a Deployment, its home volume, developer keys, SSH
NodePort Service and NetworkPolicy, all labelled `podded/pod-id`) and deletes by label the pods that
are gone, home included; a stopped pod keeps its home. See `agent/pods.py`. The images come from the
tool catalog, copied next to the agent (`/opt/private-ai/agent/tool-catalog.json`); a pod whose
images are not pinned to a digest yet fails, unless `PRIVATE_AI_ALLOW_UNPINNED_IMAGES=1` is set in
`/etc/private-ai/agent.env` (test machines only).

The mode is saved in `/etc/private-ai/mode`, so a re-run without `--mode` (by hand or by the agent)
keeps it; `workspaces` is the default when nothing is saved. The agent reports it to the dashboard.
`--mode` with the other mode is refused on an installed machine, since helm would delete the other
stack's data: run `sudo ./uninstall.sh` first (it removes the saved mode too).
Test: `tests/install-mode.test.sh` and `tests/chart-mode.test.sh`.

**Machine key** (ADR 16, `agent/machine_key.py`). In workspace mode the installer installs `age`
(Ubuntu's `age` package, in the `universe` component that Ubuntu's server images enable) and the agent
makes the machine's own age key pair the first time it runs: `/etc/private-ai/machine.key`, root only,
never replaced by a restart or an update. Secrets entered in the dashboard will be sealed to its
public half in the browser (#287), so only this machine can open them. Only the public half and its
fingerprint are reported. The install ends with the fingerprint: compare it with the one on the
dashboard's Keys & access page before confirming it there. To print it again (it makes the key if there
is none yet):

```sh
sudo python3 /opt/private-ai/agent/private_ai_agent.py machine-key
```

A reinstalled machine (`uninstall.sh` removes `/etc/private-ai`) or a lost key file gets a new key, which
the dashboard holds as pending until an owner or admin confirms it. Test: `tests/install-agent.test.sh`.

**Secrets set on the machine** (ADR 16 §11, `agent/machine_secrets.py`). For the strictest setups, the
model gateway's provider key can be set on the machine instead of the dashboard's Keys & access page: it
then never passes through a browser or the dashboard, which can neither read nor replace it. It wins
over a key entered in the dashboard. The command reads the key on stdin: typed on a terminal it is not
shown, and it is never an argument, so never in the shell's history. `--destination` is the host of the
gateway's provider address, the only one the key is ever sent to:

```sh
sudo python3 /opt/private-ai/agent/private_ai_agent.py secret set provider_key gateway --destination api.together.xyz
sudo python3 /opt/private-ai/agent/private_ai_agent.py secret list
sudo python3 /opt/private-ai/agent/private_ai_agent.py secret remove provider_key gateway
```

The agent gives it to the gateway at its next poll (within about a minute) and reports only that it is
set on the machine, never the key; the Keys & access page shows "set on the machine". Running `set` again
replaces it. `remove` takes it off: the key entered in the dashboard, if any, applies at the next poll,
and otherwise the gateway has none. `list` shows each secret's kind, name, source and destination, never
its value. Kept in `/etc/private-ai/machine-secrets/`, root only; `uninstall.sh` removes it.

**Application secrets** (ADR 17, `agent/secret_broker.py`, `chart/templates/secret-broker.yaml`). A
credential a role's pods use without ever holding it, such as a Stripe test key. Its public part comes
in the settings (`applicationSecrets`: its name, placeholder, bound hosts and roles); until the Keys &
access page can take its value (#301), the value is set on the machine, one `--destination` per bound
host, as the value is read: on stdin, never an argument:

```sh
sudo python3 /opt/private-ai/agent/private_ai_agent.py secret set application_secret STRIPE_KEY --destination api.stripe.com
```

At its next poll the agent gives the value to the secret broker (namespace `private-ai-broker`), for the
bound hosts both the command and the settings name, and nowhere else. Each pod of the secret's roles
gets the placeholder under the secret's name and trusts the broker's authorities; the egress proxy
sends that role's pods to the broker for those hosts, and the broker swaps the placeholder for the value
in each request's headers. The agent makes one certificate authority per bound host (`openssl`, ECDSA
P-256, name-constrained to that host), kept only in the broker's Secret `secret-broker-authorities`, and
removes it with the host. The broker reaches nothing but HTTPS outside `blockedCidrs`, and only the
egress proxy reaches it. With no value applied it runs no replica and holds nothing, and the proxy and
the pods are exactly as without application secrets. The status report says, per secret, `applied`,
`bound_hosts_changed` (the settings name a host the value was not set for) or `value_missing`, never a
value. Replacing a value restarts no pod; giving a secret to a role, or changing its hosts, restarts
that role's pods. The pods report `secret_broker_failed` while a value set on the machine cannot be read
(nothing changes until it can) or the catalog's broker image is not published (nothing is routed to it:
the placeholders reach their hosts unswapped). Test on a machine: `tests/live-egress-proxy.sh`.

**MCP relay** (ADR 19, `agent/mcp_relay.py`, `chart/templates/mcp-relay.yaml`, `pod/mcp-relay/`). Claude
Code, Codex and OpenCode in a pod each have one MCP server, the relay in the `private-ai-mcp` namespace (the
base image's `/etc/claude-code/managed-mcp.json`, `/etc/codex/config.toml` with `requirements.toml`, and
`/etc/opencode/opencode.json`), and load no other. The relay knows each pod by its own token and calls
the MCP servers of the tool catalog (`mcpServers`, Linear's for now) that the pod's role names, with the
token that pod's own developer gave (ADR 20), which never enters a pod. Each of a service's tools is allowed
or blocked per role (`mcpTools` in the settings, ADR 21): the relay leaves a blocked tool out of what it
lists and refuses a call to it, and a role's changed rule reaches it without restarting a pod. A server
without a rule has every tool allowed. A developer gives their token through a connect link an owner or admin
makes on the dashboard's Keys & access page: their browser seals it to the machine key, and the agent opens
it here. Or root sets it on the machine for one pod, where it never passes through a browser and wins over
the sealed one:

```sh
sudo python3 /opt/private-ai/agent/private_ai_agent.py secret set mcp_token linear --pod alice-backend --destination mcp.linear.app
```

At its next poll the agent gives each pod's token to the relay (Secret `mcp-relay-servers`, keyed by pod,
written with `kubectl create|replace`, never `apply`), and Claude Code in that pod lists Linear's tools as
`linear__…` from its next session. A pod without a token for a server of its role sees one tool,
`linear__connect_account`, that says to ask for a connect link. The relay accepts only the pods, opens HTTPS
only, never to `blockedCidrs`, and refuses any address but its servers'. It logs one line per call (pod,
server, tool, outcome, the service's HTTP status), never an argument or a result, and the agent keeps each
one in the machine's audit log as a record of kind `mcp` (below). `secret remove mcp_token linear --pod alice-backend`
takes the machine's token off; a pod deleted in the settings takes its tokens with it. There is no token for
the whole installation: one set by an earlier release (`secret set mcp_token linear`) is used for no pod,
and `secret remove mcp_token linear` takes it off.

**Git relay** (ADR 8, `chart/templates/git-relay.yaml`, `pod/git-relay/`). Pods reach their role's
repositories only through the relay in the `private-ai-git` namespace, which holds the deploy keys
(Secret `git-keys`) and talks to the hosts over SSH (TCP 22, never to `blockedCidrs`). The agent deploys
it from the tool catalog's `gitRelay` image and writes which pod may use which repository (Secret
`git-relay-pods`: token hashes, repositories, access). The developer clones the role's `https://` address;
a push is refused unless the role says `write`.

*Deploy keys: the usual way.* Nothing to paste in. A repository added to a role in the dashboard
arrives without a key, so on the next poll the agent makes the pair on the machine (`ssh-keygen`,
ed25519) and keeps it in `git-keys`. The private half exists nowhere else: it never goes to the
dashboard, and never into a pod. Only the public half is reported, and the administrator registers it
on the repository's deploy key settings on the host (with write access for a `write` repository). To do
it by hand, or to read the public half again:

```sh
# Makes the pair here if the repository has none, and prints the public key to register on the host.
# A repository that already has a key keeps it; --replace makes a new pair.
sudo python3 /opt/private-ai/agent/private_ai_agent.py git-key generate https://github.com/acme/api.git
```

*Deploy keys: a key made elsewhere.* A key the client already has is brought along instead. The agent
keeps it the same way, and reports no public half for it (its owner has it):

```sh
# The repository's private deploy key (no passphrase), on stdin. The host's SSH keys are read with
# ssh-keyscan and their fingerprints printed: compare them with the host's published ones
# (or give --known-hosts FILE). `git-key generate` reads the host keys the same way.
sudo python3 /opt/private-ai/agent/private_ai_agent.py git-key add https://github.com/acme/api.git < deploy_key
sudo python3 /opt/private-ai/agent/private_ai_agent.py git-key list
sudo python3 /opt/private-ai/agent/private_ai_agent.py git-key remove https://github.com/acme/api.git
```

*Whether the key works.* Holding a key is not the same as being allowed in, so the relay asks the host
(`git ls-remote` with that key) and the agent reports one of four states per repository (Contract 2
`repos`, `access`). The state goes to the dashboard in the status report; the dashboard does not show
it yet, so for now read the relay's answer in the agent's log: `journalctl -u private-ai-agent | grep
'git relay: verified'`.

| State | What it means | What to do |
|---|---|---|
| `none` | The repository has no deploy key yet | Usually nothing: the agent makes one on the next poll. If it keeps saying `none`, the host's SSH keys could not be read: `git-key generate --known-hosts FILE` |
| `unauthorized` | The host refused the key: it was never registered, or it is on the wrong repository | Register the public key on this repository. For a key brought with `git-key add` the public half is not kept here: register the one its owner has, or `git-key generate --replace` to make a new pair |
| `ok` | The host accepts the key | Nothing |
| `unreachable` | The host could not be reached, or the relay could not be asked | Check the machine's internet access and the host, then that the relay is running (`kubectl -n private-ai-git get pods`) |

When the check runs, and why `ls-remote`'s output never leaves the relay: see ADR 8.

Each request is one line of the relay's log, with the pod's id: `kubectl -n private-ai-git logs
deploy/git-relay`, kept in the machine's audit log (below). The pods' tokens derive from `/etc/private-ai/pod-tokens.key` (made by the agent).

**Egress proxy** (ADR 6, `chart/templates/egress-proxy.yaml`, config in `chart/files/egress-proxy/`).
Pods reach the internet only through Squid in the `private-ai-egress` namespace. Each pod uses its own
credentials (its id and a token), and may reach only its role's hosts: CONNECT to port 443, hostname
checked, never decrypted. The agent writes the per-role files (ConfigMap `egress-proxy-roles`), the
token hashes (Secret `egress-proxy-tokens`), and per pod its token and a NetworkPolicy that allows only
DNS and the proxy. The chart never creates those, so an upgrade keeps them. The proxy itself may only
open HTTPS connections, never to a private network (the cluster, the machine, its local network) or to
metadata addresses (`workspaces.egressProxy.blockedCidrs`). Each connection is one line of its log, with the pod's id:
`kubectl -n private-ai-egress logs deploy/egress-proxy`, kept in the machine's audit log (below). For example:

```
2026-11-16T21:21:41Z pod=alice-backend client=10.42.0.30 CONNECT github.com:443 TCP_TUNNEL/200
2026-11-16T21:21:41Z pod=alice-backend client=10.42.0.30 CONNECT example.com:443 TCP_DENIED/403
```

Test: `tests/chart-mode.test.sh`; `pod/tests/smoke.py`, in CI, runs this image and these files with the
agent's role files and tokens in Docker, and reaches a fake upstream through them from a pod's SSH
session, tunnelled or, for a role's bound hosts, through the secret broker (ADR 17); and on a test k3s
machine `tests/live-egress-proxy.sh` (it creates and deletes the two namespaces).

**Previews** (#236, `docs/specs/previews.md` on the previews branch, `chart/templates/previews.yaml`).
A preview is a pull request running on this machine for review, made from a role like a pod. The chart
makes:

- the `private-ai-previews` namespace (Pod Security `restricted`, everything denied by default; the agent
  gives each preview a policy allowing DNS, the egress proxy, the git relay, and the router to reach it);
  the proxy and the relay admit it, the pods namespace gains nothing;
- the `podded-preview` priority class, below the pods (a developer's pod can preempt a preview, never the
  reverse), and a memory quota on the previews namespace: a quarter of the machine's memory, set by
  `install.sh` (`workspaces.previews.quota`);
- the `private-ai-tunnel` namespace with `cloudflared`, the connector of the client's Cloudflare tunnel
  (it opens the tunnel from the machine: HTTPS and port 7844 out, never to `blockedCidrs`), and the
  preview router, a Traefik of our own that sends each preview's hostname to it. The router's Service is
  ClusterIP only: nothing listens on the machine's ports, unlike k3s's bundled Traefik. It reads only the
  routes the agent writes (ConfigMap `preview-routes`), so it gets no Kubernetes token and no right.

Both run no replica until the tunnel's token is set, once, on the machine (Cloudflare Zero Trust →
Networks → Tunnels shows it). It is read on stdin and only ever goes to kubectl on stdin, with
`create` or `replace` (never `apply`, which would copy it into an annotation); the dashboard never sees it:

```bash
sudo python3 /opt/private-ai/agent/private_ai_agent.py tunnel set-token < token
```

Running it again replaces the token. A machine that should have none of this:
`HELM_ARGS="--set workspaces.previews.enabled=false"`. Uninstalling removes both namespaces, the token
with them.

### The machine's audit log

Workspace mode (#154, `agent/audit_log.py`). The evidence for an auditor or a client's security team:
what entered and left each pod, and when pods came and went. The agent writes it, as root, outside the
cluster, in **`/var/log/private-ai/audit/`**: one file of JSON lines per UTC day (`2026-12-22.jsonl`), the
folder readable by root only (0700, files 0600). No pod can read or change it: a pod has no access to the
machine's files (Pod Security `restricted` refuses host folders). Root on the machine can: see the
security model.

Each record has its `time` (UTC, microseconds) and its `kind`:

```
{"time": "2026-12-22T09:00:00.250000Z", "kind": "connection", "pod": "alice-backend", "method": "CONNECT", "host": "github.com", "port": 443, "outcome": "allowed"}
{"time": "2026-12-22T09:00:01.100000Z", "kind": "git", "pod": "alice-backend", "repo": "https://github.com/acme/api.git", "operation": "push", "outcome": "refused", "reason": "this repository is read-only for this pod"}
{"time": "2026-12-22T09:02:00.000000Z", "kind": "pod", "pod": "alice-backend", "event": "stopped", "role": "backend", "version": 12}
{"time": "2026-12-22T09:03:05.120000Z", "kind": "action", "pod": "alice-backend", "agent": "claude-code", "tool": "Bash", "command": "npm test -- --watch=false"}
{"time": "2026-12-22T09:03:05.120000Z", "kind": "action", "pod": "alice-backend", "agent": "claude-code", "tool": "Edit", "path": "/home/dev/api/src/routes.ts"}
{"time": "2026-12-22T09:04:10.300000Z", "kind": "mcp", "pod": "alice-backend", "server": "linear", "tool": "list_issues", "outcome": "allowed", "status": 200}
{"time": "2026-12-22T09:04:12.800000Z", "kind": "mcp", "pod": "alice-backend", "server": "linear", "tool": "delete_issue", "outcome": "blocked", "status": null}
{"time": "2026-12-22T10:00:00.000000Z", "kind": "gap", "source": "egress-proxy", "since": "2026-12-22T09:00:00.250000Z", "until": null}
```

- `connection`: every connection the egress proxy allowed or refused: `method`, `host`, `port`
  (`null` when the proxy logged none), `outcome`. The time is when the proxy logged it, which for a tunnel is when it closed.
- `git`: every fetch and push through the git relay: `repo`, `operation` (`fetch` or `push`), `outcome`,
  and for a refusal the relay's fixed `reason`.
- `pod`: the agent's own events: `created`, `started`, `stopped`, `failed` (with its fixed `reason`) or
  `deleted`, with the pod's `role` and the settings `version` that asked. Who saved that version is in
  the dashboard's history: the machine never knows people. A pod that already ran when the audit log
  started is not recorded as created.
- `action`: each tool call an AI agent made in the pod, as the agent reported it (#316, ADR 18): `agent`
  (`claude-code`, `null` when the exporter gave another name), `tool` (its name, `null` when it was none), and for a shell command its `command`
  (masked, then truncated to 500 characters: a long random-looking word, such as a key or a token, becomes
  `[masked]`), for a file its `path`. `pod` is the pod whose own token came with the event, never what the
  event says. The time is when the collector received it, a few seconds after the call. It records the
  agent's tool calls, not every process they start; Codex and OpenCode are not covered yet. **Never** a
  prompt, a model response, a file's content or a tool's output.
- `mcp`: each call an AI agent in the pod made through the MCP relay to a tool of one of its role's MCP
  servers (#349, ADR 19): `server` (its name in the tool catalog), `tool` (its name at that server, `null`
  when what the agent asked for was not a name), `outcome` and `status`, the service's HTTP status (`null`
  when the service was not asked or did not answer). `outcome` is `allowed` (sent, and the service
  answered), `blocked` (the role's rule blocks the tool: the service was not asked), `no_token` (the pod's
  developer gave no token for that server: not asked either) or `failed` (the service refused, `status`
  401 or 403 for a token it no longer accepts, or was not reached). `pod` is the pod whose own token came
  with the call. `allowed` says the service answered, not that the tool succeeded: that is in the answer,
  which is not read. **Never** a call's arguments or its result: the relay logs neither. A call to a tool
  of no server of the pod's role reaches no service and is not recorded. With Claude Code the same call is
  also an `action` record, as the agent reported it (`mcp__podded__linear__list_issues`).
- `gap`: a stretch of the proxy's, a relay's or the collector's log (`source`: `egress-proxy`,
  `git-relay`, `agent-actions` or `mcp-relay`) that was gone before the agent read it:
  after the record of time `since`, before the one of time `until` (`null`: the container's log was
  removed with its pod, so up to then). Records may be missing there; nothing is hidden.

`pod` is the pod's id; a preview's records have `preview` (its id) instead. `pod` is `null` when the
proxy or the relay could not tell which pod it was (no or wrong credentials or token): the name a client
gives is only its word and is not recorded. **Never content**: a CONNECT carries no path, the relay's
lines carry none, the pod's address is not kept, an action keeps a command line or a path, nothing
of what a file holds, and an MCP call keeps names, an outcome and a status.

*How it is read.* On each poll the agent reads the proxy's, the git relay's, the agent actions collector's
and the MCP relay's lines from the kubelet's files
on the machine (`/var/log/pods/`, `agent/pod_logs.py`), not with `kubectl logs`, from where it stopped
in each file (kept in `/var/lib/private-ai/audit-state.json`). A restart of the agent, the proxy or the
relay loses nothing still on disk. The kubelet keeps 5 files of 10 MiB per container: if the agent is
down long enough for a file to be rotated away before it was read, a `gap` record says so. When a proxy
or relay pod is removed (an update), its log goes with it: the agent cannot tell whether it wrote
anything after the last read, so a `gap` record with `until: null` follows every such removal, even
when nothing was lost. A record is written before the
agent saves where it stopped, so a crash in between may write a record twice, never lose one. The
hosts the proxy refused (#315) are counted from these same records, and so are each pod's agent actions
(#316) and MCP calls (#349) over 7 days, which the dashboard's Overview page shows: counts, the blocked
MCP calls among them, and the last one's time and names, nothing else.

*Retention.* The last **90 days** are kept (today and the 89 days before it); older files are deleted. Set another number of days (1 to 3650) as
`PRIVATE_AI_AUDIT_RETENTION_DAYS` in `/etc/private-ai/agent.env`, then `sudo systemctl restart
private-ai-agent`; the installer keeps the value when it writes the file again. The records name pods,
and a pod is usually one developer: this is **data about people** (under the GDPR, for example). Keep it
no longer than your audits need, and tell your developers it exists. That is why the default is short.

*Export* a period (UTC days, both included; `--until` defaults to the last day recorded), as JSON lines
in time order, to hand to an auditor:

```bash
sudo python3 /opt/private-ai/agent/private_ai_agent.py audit export --since 2026-12-01 --until 2026-12-31 > audit-december.jsonl
```

*Uninstalling* keeps the audit log: it is evidence, and it is the only copy. Export what you need, then
`sudo ./uninstall.sh --delete-audit-log` removes it (or delete the folder yourself).

## Files

| File | Purpose |
|---|---|
| `install.sh` | The one-command installer. Safe to re-run |
| `uninstall.sh` | Removes the stack and the agent (service, `/etc/private-ai/`, `/var/lib/private-ai/`). Keeps downloaded models unless `--delete-models`, and the machine's audit log (`/var/log/private-ai/audit/`) unless `--delete-audit-log` |
| `selfcheck.sh` | Re-runs the checks of the mode the chart is installed with: chat mode the services, model access, embeddings and lockdown for the groups and models actually installed; workspace mode the proxy and what a pod can reach (`scripts/selfcheck-workspaces.sh`). `--json` prints the Contract 2 `selfcheck` object |
| `groups.txt` | One gateway key per line: `alias  model1,model2`. No secrets in it |
| `chart/values.yaml` | The settings: stack (chat or workspaces), models, sizes, image versions (pinned), lockdown on/off |
| `versions.env` | Pinned k3s and helm versions (and helm's checksums). With the `images:` block of `values.yaml` it is the list of versions a release installs; both are inside the package |
| `scripts/` | Helpers used by the installer (secrets, keys) and by the self-checks (workspace mode) |

## Common tasks

- **Add or change a model:** edit `models` in `chart/values.yaml`, then re-run
  `sudo ./install.sh`. The lockdown is lifted only while the new model downloads.
  If `/etc/private-ai/models.values.yaml` exists, it wins over `chart/values.yaml`: edit that file instead.
- **Use a different set of models without editing the chart:** `sudo ./install.sh --values FILE`. The file is a helm values file (for example a `models:` block); it is given to both `helm template` (which models to download) and `helm upgrade` (what is applied). `chart/values.yaml` is never edited in place.
- **Default files:** when `/etc/private-ai/groups.txt` and `/etc/private-ai/models.values.yaml` exist, a plain `sudo ./install.sh` uses them, so a manual re-run never reverts to the shipped models. `--groups` and `--values` take priority. Test: `tests/install-values.test.sh`.
- **Default model:** `qwen3.5:9b` (Qwen 3.5 9B, Apache 2.0), plus `nomic-embed-text` for documents. It is a 7.6 GB download at most and needs about 10 GB of RAM (our estimate, not measured); everything runs on the CPU, the installer cannot use a GPU yet. The dashboard's model library lists bigger ones and says which fit the machine. The first install downloads about 8 GB: the time and disk used on a clean VM are still to be measured and written here.
- **Add a group:** add a line to `groups.txt`, then re-run `sudo ./install.sh`.
- **Enroll the agent:** `sudo ./install.sh --agent-token enr_... --dashboard-url https://...` (or `PRIVATE_AI_ENROLLMENT_TOKEN`, to keep the token out of shell history). It enrolls right after the preflight checks, because the token expires after 24 hours, and starts the `private-ai-agent` service at the very end. The token is passed on stdin: it is never written to disk or logged. A given token replaces any agent key already on the machine; without one, an existing key is kept and enrollment is skipped. The agent key is `/etc/private-ai/agent.key`; the dashboard address and installer location are saved in `/etc/private-ai/agent.env`. Test: `tests/install-agent.test.sh`.
- **Model disk size:** `OLLAMA_STORAGE` (default `60Gi`) sets the size of the model disk at first install only. Kubernetes cannot resize it, so a re-run (including one by the agent) leaves an existing disk alone whatever `OLLAMA_STORAGE` says. To change the size, `sudo ./uninstall.sh --delete-models`, then install again. The chat app and gateway database disks are created by the chart (`openWebui.storage`, `litellm.dbStorage`, 5Gi each) and are not affected by `OLLAMA_STORAGE`: a re-run only touches them if you change those two values, in `chart/values.yaml` or in a values file, and Kubernetes would refuse that resize too. Leave them as they are. Test: `tests/install-storage.test.sh`.
- **Start over:** `sudo ./uninstall.sh`, then `sudo ./install.sh`.
- **Updates:** `install.sh` records the release it came from (the package's `VERSION` file) as `PRIVATE_AI_RELEASE_VERSION` in `/etc/private-ai/agent.env`. The agent reports it, compares it with the release the dashboard offers for this installation, and, when a client presses Update there, downloads that package, **checks it against the checksum the dashboard gave before unpacking or running anything**, runs its `install.sh --no-check` and stops so systemd starts it again on the new code. Installed from a checkout there is no `VERSION` file, the value is empty, and the dashboard shows "not reported". See `docs/adr/0009-updating-an-installed-machine.md`.
- **Chat address:** the agent reports `http://<machine-ip>:30080` (the IP of the default route) so the dashboard's Open chat link follows the machine. If the chat app's node port is not 30080 (`openWebui.nodePort`), set `PRIVATE_AI_CHAT_PORT` in `/etc/private-ai/agent.env`. See `docs/adr/0004-chat-address-in-the-status-report.md`.
- **Where the keys live:** in Kubernetes secrets named `key-<alias>` on the machine, never in git.
- **Lockdown survives a failed install:** if the script stops while the lockdown is lifted, it re-applies it before exiting. Test: `tests/install-lockdown.test.sh` (fake helm and kubectl).
- **Keys follow the groups file:** re-running updates the models of an existing key (same key value), leaves unchanged groups alone and removes the key of a deleted group. Test: `tests/setup-keys.test.sh` (fake kubectl and gateway).
- **Gateway admin key:** `kubectl -n private-ai get secret litellm-secrets -o jsonpath='{.data.LITELLM_MASTER_KEY}' | base64 -d`

## Chat app login

The login is on by default (`openWebui.auth: true`). Nobody can claim the administrator
account, because it is created by the installer before anyone can reach the chat app:

- **First administrator.** On a fresh install the installer generates a random password,
  stores it in the Kubernetes secret `webui-admin` (the chat app creates the account from it
  at first start) and prints it **once**, at the end of the run, next to the login
  `admin@private-ai.local`. It is passed to `kubectl` on stdin and is never written to git,
  a log or a process argument. Write it down and change it in the chat app
  (Settings > Account). If you lost it before changing it:
  `kubectl -n private-ai get secret webui-admin -o jsonpath='{.data.password}' | base64 -d`
  (the secret is not updated when you change the password in the chat app). If the first run
  fails after the secret is created, a re-run prints nothing: use this command.
- **Add a person.** Signup is closed (`ENABLE_SIGNUP=False`). Log in as the administrator,
  open Admin Panel > Users and add the person with an email and a password. Hand the
  password over through a channel you trust; they can change it in their settings.
- **Re-running the installer** (including through the agent) keeps the secret and never
  prints a password again; accounts, chats and documents are untouched. The administrator
  is only created while the chat app has no accounts.
- **What the login protects:** access to the chat app, its models and the uploaded
  documents, for people who can reach port 30080. **What it does not:** the traffic is plain
  HTTP (put TLS in front before exposing it beyond a trusted network); every person uses the
  same gateway key, so model rules per group are not applied per person; uploaded documents
  are not isolated between users. Test: `tests/install-webui-auth.test.sh`.

### Machines installed with login off

A machine installed before this change has a chat app with authentication off. The installer
detects it (the release exists but there is no `webui-admin` secret), leaves the login
**off** and warns, so a re-run never changes it silently.

Whether Open WebUI accepts `WEBUI_AUTH` going from `False` to `True` on existing data is
**not verified yet**: it has to be tried on a real VM, and the result written here. The chart
comment has long said the setting only takes effect on a fresh data volume, so expect that
existing data may not carry over. Until it is tested, the safe upgrade is the one that
loses data:

1. Export what you need from the chat app (chats, documents).
2. `sudo ./uninstall.sh` (keeps the downloaded models), then `sudo ./install.sh`.
   **This deletes the chat app's accounts, chats and documents.**

## Chat app branding

The chat app shows **Podded**: its name, logo and icons, for the first testers. It is a setting
of the chart (`openWebui.branding`, **on by default**); the image is not changed, so the pinned
digest and the self-checks are unaffected. A clean install shows the Podded name and logo.

- **Name:** the chart sets `WEBUI_NAME=Podded`. In the pinned version (v0.13.3) the chat app adds
  its own name after any other name, so tabs and titles read **"Podded (Open WebUI)"**. That is
  how the pinned version works, and it keeps Open WebUI credited.
- **Logo and icons:** the files of `chart/branding/` (the website's icon, rendered at the sizes
  the chat app uses) are put in a ConfigMap and mounted over the chat app's own static files
  (`favicon.*`, `logo.png`, `splash*.png`, `apple-touch-icon.png`, `web-app-manifest-*.png`).
  To change the look, replace those files and run the installer again: the chat app restarts
  by itself when they change. After a version bump (see [Bump a version](#bump-a-version)), check
  that the list of files the chat app shows is still the one in `tests/chart-branding.test.sh`.
- **Back to the original look:** `helm upgrade ... --set openWebui.branding.enabled=false`, or
  `branding: {enabled: false}` in the values file given to the installer. No name is set and no
  file is mounted, so the chat app shows its own name and logo.
- **Licence reminder (not a gate).** Open WebUI's licence has a branding condition tied to the size
  of a deployment: as read on 2026-11-09 in #104, about 50 users or fewer in a 30-day period,
  otherwise their permission or an enterprise licence is needed. The owner chose on 2026-11-13 to
  rebrand now, without a separate licence review, and is responsible for the licence conditions
  (#135). **Revisit this before a deployment grows beyond that size.** Open WebUI stays credited in
  [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md). Test: `tests/chart-branding.test.sh`.

## What the self-checks prove

Chat mode:

- Each group's key can use its models and is refused the others.
- Document embeddings work through the gateway.
- With the lockdown on, the chat app, gateway, model server and database cannot open
  outgoing connections, and the chat app cannot reach the model server directly.

Workspace mode (#156):

- The egress proxy is running, and no pod the agent made on this machine mounts a Kubernetes
  service account token (read from the cluster; nobody's pod is entered).
- From a test pod the check makes in the pods namespace, built like a developer's pod in the ways
  these checks are about and deleted when the run ends: the pod cannot open a connection to the
  Kubernetes API or to the internet, it has no Kubernetes service account token and no credential
  in its environment but the ones a pod of this machine is given (its proxy token, its git relay
  token), an allowed host works through the proxy, and a host no role allows is refused (403).
- Previews (#236), when the chart has them: the preview router has no host port, is not on the host's
  network, and its Service is ClusterIP only. From a test preview the check makes in the previews
  namespace, with the policy the agent gives a preview and the test pod's identity for the proxy: the
  preview cannot reach the test pod, the test pod cannot reach the preview (both listen on a port, so a
  failed connection is the policies' doing), and a host outside its role is refused (403).
- A machine with no internet of its own skips the two checks that need it (a connection that fails
  there would prove nothing); the others still run.

For the proxy checks the test pod needs credentials the proxy knows. It is given an id of its own
(`selfcheck.test`: a developer's pod id can never hold a dot) and a token made for the run, in a
ConfigMap and a Secret named `egress-proxy-selfcheck` that the proxy reads next to the agent's own.
Neither writer can touch the other's, and both are removed when the run ends, so the machine keeps
no credential of the check's (a run killed outright leaves them until the next run, which removes
them before making its own; run one check at a time). The proxy reads a new role file within about
a minute, so a run takes that long (`PRIVATE_AI_PROXY_READY_SECONDS` to wait longer, or in a test
not at all).

As the glossary says, these results are reported by the machine and are not proof.
Test: `tests/selfcheck.test.sh` and `tests/selfcheck-workspaces.test.sh` (fake kubectl, helm and
curl; each check is run once with its protection removed, to see it fail).

## Pinned versions

The same release always installs the same software. Images are pinned to `name:version@sha256:digest`
in `chart/values.yaml` (the multi-architecture index digest, so one line works on x86_64 and aarch64);
k3s (`INSTALL_K3S_VERSION`) and helm (release tarball, sha256 checked) are pinned in `versions.env`.
Models already name fixed versions. Test: `tests/pinned-versions.test.sh`.

### Bump a version

1. Change it: for an image, find the new tag and its index digest with
   `docker buildx imagetools inspect <image>:<tag>` (use the top-level `Digest:`); for helm, take the
   checksums from `https://get.helm.sh/helm-<version>-linux-<arch>.tar.gz.sha256sum`; for k3s, edit `K3S_VERSION`.
2. Check the licence of the new version (see #104). Open WebUI's licence has changed between versions.
3. Run `tests/pinned-versions.test.sh`, then the clean-VM runbook (one-line install, admin login, an applied
   settings version, key setup). Do not bump on "newest" alone.
4. Commit and tag a release (see `release/README.md`). Installed machines change only when they install the newer release.

## Known limitations (read before showing this to a client)

- **Machines installed before the login existed keep it off** (see
  [Chat app login](#chat-app-login)). The installer warns when it leaves it off.
- **One key for the whole chat app.** The chat app talks to the gateway with a single key,
  so per-group model rules are enforced for gateway keys, not yet per person in the chat UI.
- **Document isolation is not tested.** Open WebUI keeps all uploads in one store. Whether
  one group can retrieve another group's documents still needs its own test.
- **DNS is still allowed** (pods must resolve internal names). Data could in theory be
  smuggled out through DNS lookups. Restricting the cluster DNS is a later hardening step.
- **CPU only.** No GPU setup yet (`ollama.gpu` in values.yaml is an untested hook).
- **Internet is required once** (k3s, images, models). Offline install is not supported.
- **Not tested on a real machine yet.** Run it on a clean VM and fix what breaks.
