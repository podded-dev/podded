# Pod images

The images a pod is made of (workspace mode, ADR 5): one **base image** and one **tool image** per
tool in the **tool catalog** (`CONTEXT.md`). A pod reaches only the hosts its role allows
(lockdown), so every tool is built in advance, pinned to an exact version and published by digest. Only
another version of a language is downloaded in the pod, when the role allows it ("Language versions").

| Path | What it is |
| --- | --- |
| `base/` | Debian 13 slim, sshd (key only, run as the developer `dev`, uid 1001, port 2222, host key from the agent: ADR 7), git, a shell, tmux. From spike #144. git reaches the role's repositories through the git relay (`git-relay-ssh`, `gitconfig`, ADR 8). Also runs previews (`preview-checkout`, `preview-run`, below), for which it has Python 3 and PyYAML. `podded-check <host>` says whether a host works through the secret broker, and if not why (below). Claude Code's managed settings (`claude-managed-settings.json`, installed as `/etc/claude-code/managed-settings.json`, root's) export each tool call to the agent actions collector, with the pod's token from `podded-otel-headers`; prompts and responses stay off (ADR 18). Its managed MCP servers (`managed-mcp.json`, installed as `/etc/claude-code/managed-mcp.json`, root's) are the MCP relay only, with the pod's token from `podded-mcp-headers`: Claude Code then loads no other MCP server (ADR 19). Codex and OpenCode the same (#350): `codex-config.toml` (`/etc/codex/config.toml`) gives Codex the relay with the same helper and `codex-requirements.toml` (`/etc/codex/requirements.toml`) disables any other server, plugins and connectors; `opencode-managed.json` (`/etc/opencode/opencode.json`, OpenCode's managed configuration) gives it the relay with the token read from its file, and the policy that removes any other server. Has mise, its configuration for every pod (`mise.toml`, installed as `/etc/mise/config.toml`, root's) and `podded-language-version`, which give a project the language versions it asks for (below, #356). |
| `git-relay/` | The git relay (ADR 8): holds the deploy keys, checks each pod's git request and talks to the repository's host. Not a tool: the agent deploys it in `private-ai-git`. Tested by `test_git_relay.py`. |
| `agent-actions/` | `pod-agent-actions`: the agent actions collector (ADR 18). Receives what Claude Code in a pod exports over OpenTelemetry (OTLP/HTTP JSON), knows the pod by its token and prints one line per tool call for the machine's audit log. Not a tool: the agent deploys it in `private-ai-actions`. Tested by `test_agent_actions.py`. |
| `mcp-relay/` | `pod-mcp-relay`: the MCP relay (ADR 19), in Go with the standard library only. The one MCP server of every pod (`podded`): gathers the tools of the catalog's MCP servers a pod's role names, named after their server (`linear__list_issues`), and calls them with the token that pod's own developer gave (ADR 20), which never enters a pod; a pod without one is told to ask for a connect link. A tool the pod's role blocks (ADR 21) is neither listed nor called. Prints one line per call (pod, server, tool, outcome, the service's status, never an argument or a result) for the machine's audit log. Not a tool: the agent deploys it in `private-ai-mcp`. Tested by its own `go test`, against a fake MCP server (`fakemcp_test.go`). |
| `preview-logs/` | `pod-preview-logs`: a preview's log, read only, over HTTP on 8081 (below). Not a tool: the `logs` container of each preview. |
| `secret-broker/` | `pod-secret-broker`: the secret broker (ADR 17), in Go with the standard library only. Swaps application secrets' placeholders for their values in requests to bound hosts (below). Not a tool: the agent deploys it in `private-ai-broker`. Tested by its own `go test`. |
| `tools/<alias>/Dockerfile` | One tool: downloads the pinned upstream build, checks its published checksum, ships it under `/tools/<alias>` on busybox. |
| `tools/install-tool.sh` | The entry point of every tool image (see below). |
| `images.py` | Keeps the catalog (`base`, `gitRelay`, `previewLogs`, `secretBroker`, `agentActions`, `mcpRelay`, `tools`) in step with the images: `check`, `retag`, `matrix`, `pin`. |
| `bump.py` | Writes an AI coding agent's latest version into its Dockerfile and the catalog, and keeps the one it replaces ("New versions of the AI coding agents" below). Tested by `test_bump.py`. |
| `build-local.sh` | Builds every image into the local Docker (`pod-base:dev`, `pod-tool-<alias>:dev`). |
| `tests/smoke.py` | Starts a pod with Docker and no internet but for one step (below, "Language versions"), logs in over SSH (checking the host key, refusing another key, across a restart) and runs each tool; for `postgres` it starts two servers and connects to them. Runs the chart's egress proxy with the agent's files for one role, and checks from an SSH session that the role's host answers in a tunnel, and only through the proxy, while another host and wrong credentials are refused; the proxy logs the allowed and the refused connection with the pod's id. Gives the role two application secrets and runs the secret broker as the proxy's parent for their bound hosts, with the compatibility matrix of tools and SDKs (below). For `chromium`, drives the browser on a page served in the pod and through the proxy ("The headless browser"). Then runs pull requests as previews through a git relay, read-only, and checks the sample app answers and each failure's reason. |
| `test_preview.py` | podded.yaml's validation, `preview-checkout`, `preview-run` and the logs server, as plain processes. |
| `test_podded_check.py` | What `podded-check` says from what it found, for each way a bound host can fail. |
| `test_language_version.py` | Which `node`, `python` or `go` `podded-language-version` runs and what it says, with a fake mise and proxy. |

The catalog itself (with `base`, `gitRelay`, `previewLogs`, `secretBroker`, `agentActions`, `mcpRelay`, and `mcpServers`, the MCP servers a role may name and the relay may call: each its name, MCP address and host, for the connect page its title and the key a developer pastes, and for the role form the tools it is known to have, each with a suggested setting) is `dashboard/lib/tool-catalog.data.json` (typed by `dashboard/lib/tool-catalog.ts`),
in the dashboard because the dashboard image is built from that folder alone.

## How a pod gets its tools

Each chosen tool's image runs as an init container with the pod's shared `emptyDir` at `/opt/tools`.
`install-tool` copies `/tools/<alias>` to `/opt/tools/<alias>` and links its commands into
`/opt/tools/bin`, refusing a command another tool already provides. No network is needed. The
developer's container then mounts the volume **read-only** at `/opt/tools`; `/opt/tools/bin` is on
the PATH of SSH sessions (`base/entrypoint.sh`), login shells (`base/profile.sh`) and `kubectl exec`,
after the language versions' shims (below).
The shape the agent generates (`agent/pods.py`, #149), for tools `claude-code` and `node`:

```yaml
initContainers:
  - name: tool-claude-code
    image: ghcr.io/podded-dev/podded/pod-tool-claude-code:<tag>@<digest>
    securityContext: {allowPrivilegeEscalation: false, capabilities: {drop: [ALL]}}
    volumeMounts: [{name: tools, mountPath: /opt/tools}]
  - name: tool-node
    image: ghcr.io/podded-dev/podded/pod-tool-node:<tag>@<digest>
    securityContext: {allowPrivilegeEscalation: false, capabilities: {drop: [ALL]}}
    volumeMounts: [{name: tools, mountPath: /opt/tools}]
containers:
  - name: pod
    image: ghcr.io/podded-dev/podded/pod-base:<tag>@<digest>
    volumeMounts: [{name: tools, mountPath: /opt/tools, readOnly: true}, ...]
volumes:
  - {name: tools, emptyDir: {}}
```

The pod runs as uid/gid 1001 with `fsGroup: 1001`, as in the spike. `imageReference()` in
`dashboard/lib/tool-catalog.ts` gives the pinned reference, and nothing while a tool is unpublished:
a pod never runs an unpinned image.

Tools bring their files, not their libraries: a tool runs against the base image's glibc and
packages (Node.js needs `libatomic1`, installed there).
The exception is `postgres`: its build stage (on the target architecture, so under emulation for the
other one) installs PostgreSQL **15** from the PGDG apt repository (Debian 13 ships 17), runs `ldd` on
every binary and module, and copies the libraries it finds, except glibc's, into `/tools/postgres/lib`.
The list is produced by the build, never written. Each command in `/tools/postgres/bin` is a wrapper that
puts that `lib` on `LD_LIBRARY_PATH`. `VERSION` is the exact release (15.20): the package is checked by apt's
signature chain (and the PGDG key by checksum), not by a per-architecture checksum. PGDG keeps only the
latest release of a major, so the build fails once the pinned one is replaced: bump `VERSION` then.
Its `pg` command (`tools/postgres/pg`: `start`, `stop`, `status`, `logs`) runs clusters in `~/.postgres/<name>`
on 127.0.0.1, configured like the official image at creation only (`POSTGRES_USER`, `POSTGRES_PASSWORD`,
`POSTGRES_DB`, `POSTGRES_HOST_AUTH_METHOD=trust`). The major shipped is **15** (15.20); a cluster made by
one major cannot be opened by another, so a new major is a new tool entry, not an upgrade. Data
directories are `~/.postgres/<name>` (logs in `~/.postgres/<name>.log`), on the pod's home volume, so
they survive a pod restart. **Nothing restarts automatically** after a pod restart: the servers are
gone and each one is brought back by hand with `pg start <name>` (its port is the `--port` of the first
start, not remembered: pass it again). `tests/smoke.py` starts two named instances on different ports,
connects to each as uid 1001 in the restricted pod, and checks this restart behaviour.

The base sets `DISABLE_AUTOUPDATER=1` (Claude
Code), `OPENCODE_DISABLE_AUTOUPDATE=1` (OpenCode) and `GOTOOLCHAIN=local` (Go) so pinned tools stay pinned, and `NPM_CONFIG_PREFIX=~/.local` so
`npm install -g` works without writing to the read-only tools.

SSH sessions get none of the container's environment, so the entrypoint hands sshd what they need
(`SetEnv`), including the egress proxy's variables when the pod has them. The agent sets those per pod
(`egress_proxy_env` in `agent/private_ai_agent.py`, ADR 6): the proxy URL carries the pod's own
credentials, so it cannot be fixed in the image.

## The headless browser

The `chromium` tool (#358) lets an agent test the web app it builds: Playwright (the npm packages
`playwright` and `playwright-core`, in `/tools/chromium/lib/node_modules`) and the one build of Chromium
that version drives, Chrome for Testing's headless shell, where Playwright looks for it
(`/tools/chromium/browsers/chromium_headless_shell-<revision>/`). `VERSION` is Playwright's;
`CHROMIUM_VERSION` and `CHROMIUM_REVISION` are what its `browsers.json` names, and the build fails when
they differ. No window, no Firefox or WebKit, no ffmpeg (so no video). The docs' "Testing in a browser"
guide is what developers read.

- **It needs the `node` tool**: Playwright is a Node.js program. Without it `playwright` says so (exit 127).
  The catalog has no notion of one tool needing another, so the role form does not say it; the docs do.
- **Libraries and fonts come with the tool**, like `postgres`: the build stage installs the packages
  Playwright lists for Chromium on Debian 13, runs `ldd` on the browser and copies what it finds, except
  glibc's, into `/tools/chromium/lib`, with NSS's own modules, which it loads by name. Fonts are Liberation
  (`share/fonts`) under Debian's fontconfig configuration (`etc/fonts`), which also reads `~/.fonts`.
- **`chrome-headless-shell` is a wrapper** (`tools/chromium/chrome-headless-shell`), in the browser's place,
  the browser itself being `chrome-headless-shell-bin` beside it. Whatever starts the browser (the tool's
  Playwright, a project's own copy, a developer) therefore gets `LD_LIBRARY_PATH`, `FONTCONFIG_PATH` and
  the two flags below. Playwright checks a browser's libraries with `ldd` before it starts one; the
  wrapper is a script, which that check skips.
- **`--no-sandbox`, always.** Chromium's sandbox needs user namespaces or a setuid helper; a pod has no
  capability and cannot gain privileges, so with the sandbox on Chromium does not start. The pod's
  isolation is what holds a page that exploits the browser: uid 1001, no capability, the role's hosts
  only. `--disable-dev-shm-usage` too: a container's `/dev/shm` is 64 MiB.
- **Commands**: `playwright` (`tools/chromium/playwright`: the tool's `cli.js` with
  `PLAYWRIGHT_BROWSERS_PATH`) and `chromium-headless-shell` (the wrapper, under a name that does not
  change with the revision or the architecture).
- **Sessions** get `PLAYWRIGHT_BROWSERS_PATH=/opt/tools/chromium/browsers` and
  `NODE_PATH=/opt/tools/chromium/lib/node_modules` from the entrypoint, only when the pod has the tool:
  a project's own Playwright of the same version finds the browser, and `require("playwright")` works
  in a script anywhere (CommonJS only: `import` does not read `NODE_PATH`).

**The network.** The pod's NetworkPolicy leaves the egress proxy as the only way out, for Chromium as
for anything. Chromium reads the proxy's address from `HTTPS_PROXY` but drops the credentials in it
("proxy authentication parameters ignored"), so by itself it gets a 407 for every outside host, which
it leaves unanswered (Playwright's navigation then times out), and reaches `localhost` only, which it
never sends to a proxy. With the credentials (Playwright's `proxy`
option, which answers the proxy's challenge), it reaches the role's hosts and is refused the others
(403), each logged with the pod's id like any connection. Playwright sends `localhost` through a proxy
it was given unless `bypass` names it: the pod's `NO_PROXY` does. For `playwright cli` and
`playwright mcp` the `playwright` command sets all of this (`PLAYWRIGHT_MCP_PROXY_SERVER` and
`_PROXY_BYPASS`, with `PLAYWRIGHT_MCP_EXECUTABLE_PATH` and `PLAYWRIGHT_MCP_HEADLESS`, since they look
for Google Chrome with a window), each unless the developer set it. A script passes `proxy` itself.
Chromium does not read the pod's trust variables, so a host bound to an application secret shows a
certificate error in the browser.

**The Playwright MCP server** (`playwright mcp`) works in a pod, but the catalog's agents cannot load
it: their one MCP server is the relay (ADR 19). They use `playwright cli` or a script.

`tests/smoke.py`, from an SSH session of the pod with `chromium` and `node`: a script
(`tests/clients/browser.cjs`) opens a page that the base image's Python serves on localhost, with the
proxy set, clicks its button and saves a screenshot before and after; with the pod's credentials it
opens the host the role allows, through the proxy, and is refused the one it does not; without them
it reaches neither. `playwright cli` does the same with nothing set. This runs on the machine's own
architecture only: under emulation (arm64 in CI) the tool's `check` runs and Chromium is not started.

## Language versions

The catalog has one version of each language. A project that needs another gets it from **mise**
(#356), which the base image ships pinned and checked (`MISE_VERSION` in `base/Dockerfile`, with the
checksum of each architecture from the release's `SHASUMS256.txt`; pin a release at least 14 days old).
Its configuration for every pod is `base/mise.toml`, like Railpack's: the version files projects already
have, `paranoid` with only `/home` trusted, and `minimum_release_age = "14d"`.

`/usr/local/lib/podded/shims` is first on PATH and has `node`, `npm`, `npx`, `python`, `python3`, `pip`,
`pip3`, `go` and `gofmt`, each a link to `base/podded-language-version`. It asks mise what the current
folder wants (`mise ls --current --json <tool>`, which downloads nothing
when no file names a version) and then:

| The folder asks for | What runs |
| --- | --- |
| nothing | The catalog's command, the next of that name on PATH. No download: it works with the internet blocked. |
| a version mise has installed | That version, through mise (`/usr/local/lib/podded/mise/<command>`, mise under the command's name). |
| a version not installed | `mise install <tool>@<version>` first, if it was released at least 14 days ago, into `~/.local/share/mise` (the home volume, so it is kept), through the egress proxy. |
| a version mise cannot install, or cannot look up | The catalog's command, after saying why on stderr: the hosts the role does not allow, found by asking the proxy for each (`curl`, a 403 on CONNECT). Tried again after 10 minutes (`~/.cache/podded/language-versions/<tool>@<version>`), the same reason repeated until then. |

Only the command writes to stdout. mise's own shims (`~/.local/share/mise/shims`, last on PATH, so
that they hide no command) serve whatever else a project installs with `mise install`. They install
nothing by themselves: `MISE_AUTO_INSTALL=false` in every session, since that would skip the 14 days. mise's own fallback to the next command on PATH is
not used, because it would find Podded's shim again and stop on the loop.

What mise downloads from, found with the smoke test's proxy (Node.js) and a filtering proxy (the others);
the docs' "Language versions" guide gives owners and admins the same list:

| Language | Hosts |
| --- | --- |
| Node.js | `nodejs.org` |
| Python | `mise-versions.jdx.dev`, `github.com`, `release-assets.githubusercontent.com`; `tuf-repo-cdn.sigstore.dev` to check the build's attestation (without it mise warns and goes on) |
| Go | `mise-versions.jdx.dev` (the list of versions, with their dates), `dl.google.com`. Without the first, mise lists them from `github.com`, without dates, and Podded installs none. mise asks `github.com` once in any case: refused, it shows as a blocked host and costs nothing. |

**The 14 days** are checked by `podded-language-version`, on the version about to be installed, against
`mise ls-remote --json --minimum-release-age 14d`; a version without a date is not installed. mise's own
`minimum_release_age` is not enough: it covers only the versions mise chooses (`20`, `lts`), not an exact
one, and a project's `mise.toml` can shorten it or exclude a tool. The check covers these commands only:
`mise install`, run by hand, follows mise's rule.

**Older Python builds** have no attestation of their origin (3.11.9 and 3.13.1, for example), and mise
refuses them whatever the hosts allowed (`paranoid`): the catalog's Python runs, with that reason.

**`engines.node` in `package.json`** is read by `podded-language-version`, since mise reads
`devEngines.runtime` only. As in Railpack it comes last, after every file mise reads, and a range means
the major version it starts from (`>=20 <23` is `20`). Unlike Railpack, a minimum alone (`>=18`) that the
catalog's version meets runs the catalog's: the project accepts it, and most of them say no more.

**Previews** run the catalog's versions: their checkout is in `/workspace`, which mise does not trust.

`tests/smoke.py` gives a fourth role `nodejs.org` and the egress proxy a way to the internet, the one
part of the test that needs it besides installing the clients. From SSH sessions: a folder that asks
for nothing runs the catalog's Node.js and the proxy logs no connection; a project whose `.nvmrc` says
`20` runs Node.js 20, in a session, a login shell and an npm script; what mise chooses for `20` and for
`latest` is at least 14 days old by nodejs.org's own dates; a younger release (when there is one) is not
installed, named exactly or with mise's rule switched off; `engines` chooses a version; and in the first role's pod, which does not
allow the host, the same project runs the catalog's Node.js and is told to allow `nodejs.org`.

## Application secrets

The secret broker (`secret-broker/`, ADR 17) gets a routed pod's CONNECT to a bound host from the egress
proxy, with the pod's own credentials (§2). It decrypts the tunnel with a leaf from that host's own
authority, swaps each placeholder in the request's header values for its value (§4), and sends the
request on in its own TLS connection to the real host, verified against the public authorities of its
image (`ca-certificates`); the answer comes back as it arrives. It listens on 3129, runs as uid 10002
and writes nothing. What it refuses, and its log line on stdout, are §4 and §8; why its configuration
is not used goes to stderr. It counts each secret's use by pod in memory (the requests it sent with
the value and those it refused for its placeholder, and when it last sent it, #302): `secret-broker
stats`, which the agent runs with `kubectl exec`, prints them as JSON, asking the running broker on
`127.0.0.1:3130`, its pod's loopback only. `cd pod/secret-broker && go test ./...` drives it as the
proxy and a pod do; CI runs it with the race detector.

What the agent writes for it (`agent/secret_broker.py`, #299), each a Secret mounted under `/etc/secret-broker/`. It reads them
again for every tunnel and request, so a replaced value applies at once, without a restart:

| Mount | File | What |
| --- | --- | --- |
| `pods/` | `pods.json` | `{"pods": {"<pod id>": {"token_sha256": "<hex>", "secrets": ["STRIPE_KEY"]}}}`: each routed pod, the sha256 of its proxy token and the secrets its role holds. |
| `values/` | `values.json` | `{"secrets": {"STRIPE_KEY": {"placeholder": "podded_placeholder_…", "value": "…", "hosts": ["api.stripe.com"]}}}`: each secret the machine applied, with the hosts it applies to (in both its sealed list and the settings). |
| `authorities/` | `<host>.crt`, `<host>.key` | Each bound host's authority, in PEM, made as §3 says. |

A configuration that cannot be read, or breaks a rule (a value that is not 1 to 4096 printable
characters without space, a placeholder of another form, a host that is not a lowercase hostname), is
not used at all: the broker then knows no pod and decrypts nothing.

What a pod of a role holding a secret gets from the agent (`agent/pods.py`, #299), which the entrypoint
passes to SSH sessions. Without them, nothing changes:

- each secret's placeholder, under the secret's name, and `PODDED_APPLICATION_SECRETS`: the names,
  comma-separated, since the image cannot know them. The settings never name a variable Podded sets
  (contract/README.md); should one come anyway, the entrypoint leaves it out. Sessions get the names it
  passed on in `PODDED_APPLICATION_SECRETS`, for `podded-check`;
- while its role is routed to the broker (it holds a secret whose value applies to at least one host),
  the ConfigMap `secret-broker-trust` (every bound host's authority, in one PEM file), read-only at
  `/etc/pod-trust/authorities.pem`. At every start the entrypoint writes `~/.pod/trust.pem` from the
  system's authorities and these, and points `SSL_CERT_FILE`, `CURL_CA_BUNDLE`, `NODE_EXTRA_CA_CERTS`,
  `REQUESTS_CA_BUNDLE`, `PIP_CERT` and `GIT_SSL_CAINFO` at it.

`tests/smoke.py` writes these in the ADR's format, adds §2's lines to the role's file (the agent's
`render_egress` with its routes) and runs the
broker's image as the egress proxy's parent. From the pod's SSH session: `curl` with the placeholder in
`Authorization` reaches the bound host, which receives the value, and a server-sent event arrives as it
is sent; the value is in none of the pod's files, processes or sessions; a host whose certificate does
not verify gets a 502 that says so, and nothing; a role without a secret is tunnelled to the same host
as before, placeholder unswapped; a tool that trusts the system's authorities only gets a certificate
error, which the broker logs as `broker_untrusted`; and the broker's log has one line per request,
without a header, path, query string or body.

**The compatibility matrix** (#300) runs from the same session, each client used as a developer would,
with the placeholder in `Authorization` and nothing but the pod's trust variables: curl, a git clone over HTTPS
(`http.extraHeader`), Node's `fetch`, axios, Python's requests and httpx, Go's `net/http`, and the
Stripe and OpenAI SDKs for Node and Python (OpenAI's streamed). The bound host must receive the real
value, and OpenAI's two pieces, sent 3 seconds apart, must arrive apart. The Stripe SDKs need one
setting each (Node: its fetch client, since its own agent ignores the proxy variables; Python: the pod's
certificates, since it has its own list), and the matrix also checks that without it they still fail,
as the docs say. The clients are `tests/clients/`, their packages pinned there (`package-lock.json`,
`requirements.txt`); the harness installs them from the registries, the one step that needs internet,
in a container of the base image with the pod's tools, and mounts them read-only at
`/opt/smoke-clients`. A client whose tool `--tools` leaves out is skipped.

`podded-check <host>` (`base/podded-check`, #308) tells a developer, from a session, whether a host works
through the broker and, if not, why. It opens a tunnel to the host through the egress proxy as tools do,
and reads who signed the certificate it gets: the host's own Podded authority (`CN=Podded secret broker
<host>`, as the agent makes it) means the broker decrypts it, so the host is bound to a secret the pod
holds; anything else is tunnelled, so it is not. For a bound host it then checks each trust variable's file
with a verified handshake (sending nothing, which the broker does not log), and sends one `GET /` without
any credential or placeholder, to see that the broker reaches the host and verifies it. It prints names,
never a value, a placeholder or the proxy's token; exit 0 when the host works, 1 otherwise. Its messages
match the docs' Troubleshooting entry "Certificate errors on a bound host". `tests/smoke.py` runs it on a
working bound host, a host without a secret, a pod without a secret, the trust bundle removed (and written
again with the command it gives), a trust variable unset, and a host whose certificate does not verify.

## Previews

A preview (`docs/specs/previews.md`, ADR 14) is a pod without SSH that runs a pull request. It uses the
same images: the role's tools as init containers, then the base image twice, then `pod-preview-logs`.
Every container runs as uid 1001 with the restricted security context and a **read-only root
filesystem**; what they write goes to `emptyDir`s: `/workspace`, `/home/dev`, `/var/log/podded`,
`/run/podded`, and `/tmp` (Python, git, `pg` and most package managers need one). `tests/smoke.py` runs
them that way.

| Container | Image, command | What it does |
| --- | --- | --- |
| `tool-<alias>` | the tool's image | As in a pod. |
| `checkout` (init) | base, command `/usr/local/bin/preview-checkout` | Fetches `refs/pull/<n>/head` at depth 1 through the git relay into `/workspace`, checks out the commit asked for, reads and checks `podded.yaml`, and leaves the config in `/run/podded/preview.json`. |
| `app` | base, `PODDED_MODE=preview` | The entrypoint runs `preview-run` instead of sshd: `pg start preview --port 5432` when `postgres: true`, each `setup` command in order (`bash -c`, in `/workspace`), then `start`, polling the healthcheck on `127.0.0.1:<port>` (2xx or 3xx, never through the proxy) for up to 5 minutes. Then it touches `/run/podded/ready`, which the readiness probe checks, and stays with the application. A stopped container stops the application's whole process group. |
| `logs` | `pod-preview-logs` | Answers GET and HEAD on `/` with `/var/log/podded/preview.log`, as `text/plain` with `nosniff` and a sandboxing CSP, on port 8081. Nothing else, no Kubernetes rights. |

What the agent sets:

- `checkout`: `PODDED_PREVIEW_REPO` (the role's `https://` address; `/etc/pod-git/gitconfig` sends it to the
  relay, as in a pod), `PODDED_PREVIEW_PR`, `PODDED_PREVIEW_SHA`, and the relay identity `PODDED_POD_ID=pv.<id>`
  with its `GIT_RELAY_TOKEN`. The relay accepts `pv.` and 10 of `a-z0-9` as well as a pod id; a pod id
  cannot have a dot, so the two never collide. A preview's entry in `git-relay-pods` lists its one
  repository, `read`.
- `app`: `PODDED_MODE=preview`, `PODDED_PREVIEW_URL` (the link), the proxy variables as in a pod. `preview-run`
  adds `PORT`, `PODDED_PREVIEW=1`, the PATH
  and pinning variables a pod's SSH session gets, and with
  `postgres: true`, `DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/preview`.
- Both: `terminationMessagePolicy: File` (the default). **Never `FallbackToLogsOnError`**: that would copy the
  application's output into the termination message.

Each writes its result, and only that, to its termination message, as JSON the agent reads:

| From | Message |
| --- | --- |
| `checkout` | `{"port": 3000, "postgres": true, "steps": 3}`, or `{"reason": "no_config"}` (no `podded.yaml`), `invalid_config`, `clone_failed` (fetch failed, or the pull request moved on to another commit: a new generation is coming), `not_in_role` (the relay says the repository is not the role's). |
| `app` | `{"reason": "setup_failed", "step": 2}`, `tool_missing` (`postgres: true` without the `postgres` tool), `start_failed` (`start` ended, or nothing listened on the port in time, or the application ended after it was ready), `healthcheck_failed` (it answered, never 2xx or 3xx), `unknown` (PostgreSQL did not start). |

Nothing the repository holds or the application prints goes into a termination message: only these words
and numbers. Why it failed, and every command's output, goes to the container's output and to
`/var/log/podded/preview.log` (at most 64 MiB, then the container's output only), which reviewers read
through the logs server.

The fetch through the relay is tested against a fake host in `test_git_relay.py`, and against GitHub itself
when asked: `GIT_RELAY_GITHUB_PR=<owner>/<repo>#<n> python3 -m unittest pod.test_git_relay` (uses your SSH
agent in place of a deploy key). GitHub answers a shallow fetch of `refs/pull/<n>/head` over protocol
version 0 through the relay unchanged.

The agent makes each preview (`agent/previews.py`, #237) in `private-ai-previews`, from the role its
repository has in the settings' `previews.repos`: a Deployment `preview-<id>` (one replica, `Recreate`,
priority class `podded-preview`, the role's `runtimeClassName`, the pull request's generation and commit
on the pod template), the relay token and gitconfig (`preview-<id>-git`), the proxy token
(`preview-<id>-proxy`) and a NetworkPolicy. Every container, init containers included, asks for the role's
memory limit as both request and limit (the previews' quota counts it; `logs` asks for 64Mi). Once
`checkout` has said the port, the agent adds the Service `preview-<id>` (`app` and `logs`) and the
preview's two routes to the router's `preview-routes`. One preview starts at a time. A failed `app` is
restarted by Kubernetes, so its log stays readable; a failed `checkout` is retried too, but the `logs`
server starts only after it, so its log cannot be read until the pull request changes. A preview's relay
and proxy identity is `pv.` and the 10 characters after its id's own `pv` (`pv3k9q2m7x0a` is
`pv.3k9q2m7x0a`), what the relay accepts; proxy log lines read `pod=pv.3k9q2m7x0a`.

`podded.yaml` is parsed by `preview-checkout` (PyYAML, then our own checks on the document's nodes): only
`preview` with `setup` (0 to 20 one-line commands), `start`, `port` (1024 to 65535, not 2222, 5432 or
8081), `healthcheck` (a plain path) and `postgres` (a boolean); an unknown field, a key given twice, an
anchor, alias, tag or merge key, more than one document, more than 64 KiB, or a link instead of a file is
`invalid_config`.

The base image's Python 3 is on a pod's PATH too, after the tools: a role with the `python` tool still gets
the catalog's Python first.

## Memory and CPU

The developer's container asks for 250m CPU and 512Mi of memory and may use up to 3 CPUs and 4Gi
(`RESOURCES` in `agent/pods.py`, from spike #144). A role may raise or lower the memory limit with
`resources.memory` (Contract 1, `contract/README.md`, #225): a whole number of `Mi` or `Gi` from 1Gi
to 64Gi. Changing it restarts that role's pods after the next settings update, and no other pod. CPU
is the same for every pod.

Only the **limit** follows the role; the **request** stays 512Mi for every pod. Kubernetes places a
pod by its request, so the machine keeps fitting many pods, most of which sit idle. The risk: the
limits of the pods on a machine can add up to more than its RAM, and when busy pods together use
more than the machine has, the kernel kills a process of its choosing, not necessarily one of the pod
that asked for the most. A pod that goes over its own limit is killed alone (`OOMKilled`) and
restarts, which drops its SSH sessions.

## Tags and digests

An image's tag is `<version>-<hash>`, the hash covering every file it is built from (its folder, plus
`install-tool.sh` for a tool). A changed image always gets a new tag, and a published tag is never
pushed again, so its digest never changes. `python3 pod/images.py check` (run by CI and by
`pod/test_images.py`) fails when the catalog's tag or version does not match the files.

## Change or add a tool

1. Edit `tools/<alias>/Dockerfile`: the new `ARG VERSION` and the checksums for **both** amd64 and
   arm64, from the upstream's own checksum file (each Dockerfile says where). A new tool also needs
   its entry in the catalog: name, kind, commands, check, licence (read on the project's own page),
   and `"tag": "", "digest": null`.
   For `chromium`, `VERSION` is Playwright's: take `CHROMIUM_VERSION` and `CHROMIUM_REVISION` from the new
   `playwright-core`'s `browsers.json` (`chromium-headless-shell`), npm's integrity of both packages, and
   the sha256 of each architecture's archive, which nobody publishes: download it from both addresses
   the Dockerfile names and check they give the same file. Then, in the docs' guide ("Testing in a browser"), Playwright's
   version, Chromium's major version and the size.
2. `pod/build-local.sh && python3 pod/tests/smoke.py` (add `--tools a,b` for a subset). Update
   `sizeMb` from `docker run --rm --entrypoint du pod-tool-<alias>:dev -sm /tools/<alias>`.
3. `python3 pod/images.py retag`: the new tag, and `digest: null` for every changed image.
4. Open a pull request. CI builds amd64 and runs the smoke test (arm64 too, once merged to main).
5. After the merge, the **Pod images** workflow publishes the new tags to `ghcr.io/podded-dev/podded/`,
   then runs `python3 pod/images.py pin` itself and commits the digests to main. Nothing to do by
   hand: an unpinned catalog makes every pod fail to render, so it is never left to a follow-up.

## New versions of the AI coding agents

Claude Code, Codex and OpenCode release often and cannot update themselves in a pod, so the **Tool
catalog bump** workflow (`.github/workflows/catalog-bump.yml`) looks every day for each one's latest version:
npm's `latest` for Claude Code and Codex, the latest GitHub release (never a pre-release) for OpenCode.
A newer one becomes a pull request on `catalog-bump/<alias>`, made by `python3 pod/bump.py <alias>`: the
new `ARG VERSION`, upstream's checksums for both architectures and the new tag. There is no waiting
period: the person who merges decides when. The runtimes (Node.js, Python...) are still changed by hand.

- **Tested like any other change.** GitHub holds the workflows of a pull request opened with the
  workflow's own token until someone approves them, so it starts CI on the branch itself. Merge once
  `ci-ok` is green; nothing merges by itself.
- **One pull request per AI coding agent.** A newer version replaces the one proposed. A closed pull request skips
  that version. A branch someone else committed to is left alone until it is merged or closed.
- **The previous version stays**, as `<alias>-previous` (`previousOf` in the catalog), with the tag and
  digest it was published with: it is never built again, and `images.py check` refuses one without a
  digest. There is one per AI coding agent, and the next bump replaces it.
  A version that was never published (its build failed on main) is replaced without being kept.
- **When the version being replaced is a broken one**, `<alias>-previous` would become that broken version.
  Commit main's `<alias>-previous` entry to the pull request's branch to keep the older one.
- `sizeMb` is carried over from the version before: correct it now and then (step 2 above).

A role steps back by ticking "Claude Code (previous version)" in its tools, which unticks the current one:
both give the same commands, so the machine's agent refuses a pod with the two. A machine has the versions of the
release it runs, so a new version reaches it with the next Podded release, and a role can name
`<alias>-previous` only once its machine runs a release that has it.

Set up once: **Settings > Actions > General > Allow GitHub Actions to create and approve pull requests**.
Without it the workflow pushes the branch, then fails to open the pull request.

## The key that pushes the pin commit

The ruleset on `main` requires a pull request, and the **Pod images** workflow commits the digests to
`main` without one. It pushes with a deploy key, which the ruleset lets through. Set up once:

1. `ssh-keygen -t ed25519 -f pin_key -N '' -C ci-pin`
2. **Settings > Deploy keys > Add deploy key**: the content of `pin_key.pub`, with **Allow write access**.
3. **Settings > Secrets and variables > Actions > New repository secret**: `PIN_DEPLOY_KEY`, the content of
   `pin_key`, whole. Then delete both local files.
4. In the ruleset's bypass list: **Deploy keys**, always allowed. This is for every deploy key of the
   repository that can write, so give no other one write access.

Without the secret the workflow pushes with its own token, which the ruleset refuses: the images are
published, but the catalog stays unpinned.

## Open points

- **The packages are public**: a machine pulls them without credentials. A new package on
  `ghcr.io/podded-dev/podded` may start private: make it public in its settings after its first publish.
- **Images of releases up to 0.9.0** are at `ghcr.io/jeremy-marcillaud/ai-setup-vm`, where the project was
  before. A machine uses the address of the release it runs: keep those packages, public, until no machine
  runs one of these releases.
- **Claude Code's licence** is proprietary ("all rights reserved", use under Anthropic's terms), so
  its catalog entry has `licenseVerified: false`. Whether we may redistribute it in an image
  is not settled, and its package is already public.
- Codex's sandbox (`bwrap`) is shipped but not tested: it needs user namespaces, which the restricted
  pod does not give.
- The release (#157) will pin these digests into what the installer ships.
