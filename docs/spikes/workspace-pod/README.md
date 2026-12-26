# Spike: hand-built pod on a VM (#144)

Raw Kubernetes YAML on a stock k3s VM: one developer's pod with sshd, git and Claude Code, a
read-only clone, and an egress allowlist enforced through a proxy. No dashboard, no agent. Vocabulary
in `CONTEXT.md` (Workspace mode), decision in ADR 5.

Run on 2026-11-16. Commands and their output are quoted from that run. After the run, the pod's names were
changed to follow `CONTEXT.md` ("workspace" is the mode). The image is now `spike-pod`, the container
`pod`, the label `app=pod`, and the paths `/etc/pod-keys` and `~/.pod`. Quoted errors still show the old
`/etc/workspace` and `~/.workspace`. The SSH, git and lockdown checks were run again after the rename,
with the same results.

## Results at a glance

| Question | Answer |
| - | - |
| 1. Normal developer work | **Yes.** SSH, the terminal, git, npm and builds all work. Claude Code logged in with a personal subscription and answered a task inside the pod (runc), with only `api.anthropic.com` and `platform.claude.com` reachable for it. **Not tested:** an editor (VS Code Remote) session. |
| 2. Orca in the pod | **Partly.** The headless Orca server (1.4.259) starts and reports ready in the pod, as non-root on runc, once `NODE_USE_ENV_PROXY=1` is set. Worktrees were created by hand with `git worktree add`, not by Orca. **Not tested:** the desktop app (1.4.232 here) connecting over SSH. |
| 3. gVisor | **Works.** It is one containerd drop-in file on k3s 1.37. SSH, git, npm, `next build` and the lockdown all behave the same. Nothing broke. Cost: about 4× the idle memory (13 Mi instead of 3 Mi) and up to about 1.7× the `next build` time on the first run (27 s instead of 16 s). |
| 4. Resources | Idle (sshd only): 1–2 m CPU and 3 Mi with runc; 5–53 m and 13 Mi with gVisor. Peak during `npm ci` + `next build`: about 1.6 cores and 1.2 Gi with runc; about 2.7 cores and 1.4 Gi with gVisor. A logged-in Claude Code session: about 170 Mi. Claude Code plus a build was not measured. |
| 5. Lockdown | **Holds.** Everything is blocked except DNS, the proxy and SSH in: direct internet, the proxy for unlisted hosts, the Kubernetes API, the kubelet, other namespaces, metadata and IPv6. The one thing that answers is the pod's own NodePort, which loops back to its own sshd. **Known gaps:** DNS resolves any name (tunnelling), and allowlisted hosts are open to any use (for example pushing to any GitHub repo). |

Choices for the next tickets:
- **SSH exposure:** one NodePort per pod with `externalTrafficPolicy: Local`.
- **Git credential:** a read-only credential used only by an init container, which clones once. HTTPS with a short-lived token is preferred over SSH through the proxy. Details in "Repository".
- **Hostnames:** see "Hostnames".

## Test machine

| | |
| - | - |
| Host | MacBook (Apple silicon), Multipass 1.16.4 |
| VM | Ubuntu 24.04.5 LTS, kernel 6.8.0-147-generic, **aarch64**, 4 vCPU, 8 GB RAM (7.7 Gi visible), 40 GB disk, no swap |
| k3s | `v1.37.2+k3s1` (from `installer/versions.env`), containerd 2.3.7-k3s1, default flannel + built-in NetworkPolicy controller. Installed alone (no chat stack). |
| gVisor | `runsc` release-20261109.0 (apt) |
| Claude Code | 2.1.325 (npm, pinned in `image/Dockerfile`) |
| Orca | server 1.4.259 (`orca-server-linux-arm64.tar.gz`, sha256 checked); desktop 1.4.232 |

## Files

| Path | What |
| - | - |
| `image/` | Pod image: `node:22-bookworm-slim` + sshd, git, `nc`, tmux, Claude Code. sshd runs as `dev` (uid 1001) on port 2222. |
| `proxy/` | Egress proxy image: tinyproxy 1.11.2 on Alpine, CONNECT to port 443 only, hostname allowlist, no decryption. |
| `k8s/00-namespaces.yaml` | `ws-spike` (Pod Security `restricted`, label `podded.io/workspace`), `egress-proxy`, `other` (test target). |
| `k8s/10-proxy.yaml` | Proxy Deployment and Service, the allowlist ConfigMap, and a policy so only workspace namespaces reach it. |
| `k8s/20-pod.yaml` | The pod: ServiceAccount, developer-key ConfigMap, home PVC, Deployment with clone init container, NodePort Service. All labelled `podded.io/pod=dev-spike`. |
| `k8s/30-lockdown.yaml` | Default deny in and out; allow DNS, the proxy, and SSH in. |
| `k8s/40-gvisor.yaml` | `RuntimeClass gvisor` (handler `runsc`). |
| `k8s/90-test-target.yaml` | Test only: an HTTP server in another namespace. |
| `tests/lockdown-test.sh` | The curl battery for question 5, run inside the pod. |
| `tests/measure.sh` | Samples `kubectl top` while running the build load, run on the VM. |

## Reproduce

On the laptop (arm64 here; use `--platform linux/amd64` for an x86 VM):

```sh
multipass launch 24.04 --name pod-spike --cpus 4 --memory 8G --disk 40G
multipass exec pod-spike -- bash -c 'curl -sfL https://get.k3s.io | sudo INSTALL_K3S_VERSION="v1.37.2+k3s1" sh -'

cd docs/spikes/workspace-pod
docker build --platform linux/arm64 -t podded.local/spike-pod:1 image
docker build --platform linux/arm64 -t podded.local/spike-egress-proxy:1 proxy
docker save podded.local/spike-pod:1 podded.local/spike-egress-proxy:1 -o images.tar
multipass transfer images.tar pod-spike:/home/ubuntu/images.tar
multipass transfer -r k8s pod-spike:/home/ubuntu/spike/
multipass transfer ~/.ssh/id_ed25519.pub pod-spike:/home/ubuntu/spike/dev_key.pub
```

On the VM:

```sh
sudo k3s ctr images import images.tar
cd spike; K="sudo k3s kubectl"
$K apply -f k8s/00-namespaces.yaml -f k8s/10-proxy.yaml -f k8s/30-lockdown.yaml -f k8s/20-pod.yaml
$K -n ws-spike create configmap ws-dev-spike-keys --from-file=authorized_keys=dev_key.pub \
  --dry-run=client -o yaml | $K apply -f -
# Optional, the repository: a read-only deploy key or token, then the matching URL.
$K -n ws-spike create secret generic ws-dev-spike-repo --from-file=ssh-privatekey=deploy_key
$K -n ws-spike set env deploy/ws-dev-spike -c clone REPO_SSH_URL=git@github.com:OWNER/REPO.git
#   or: --from-file=token=token.txt  and  REPO_HTTPS_URL=https://github.com/OWNER/REPO.git
```

The tests (`tests/`):

```sh
# Question 5: a target in another namespace, then the battery inside the pod.
$K apply -f k8s/90-test-target.yaml
TARGET_IP=$($K -n other get pod target -o jsonpath='{.status.podIP}')
scp -P 32222 tests/lockdown-test.sh dev@<vm-ip>:/tmp/
ssh -p 32222 dev@<vm-ip> "NODE_IP=<vm-ip> NODE_IP6=<vm-ipv6 or empty> TARGET_IP=$TARGET_IP bash /tmp/lockdown-test.sh"

# Question 4: the load is this repository's dashboard, copied into the pod's home.
git archive --format=tar.gz -o dashboard.tgz HEAD dashboard     # on the laptop, at the repo root
scp -P 32222 dashboard.tgz dev@<vm-ip>:
./measure.sh runc-idle 60 && ./measure.sh runc-load load         # on the VM

# Question 3: gVisor (install steps under "Question 3"), then switch the pod and measure again.
$K apply -f k8s/40-gvisor.yaml
$K -n ws-spike patch deploy ws-dev-spike -p '{"spec":{"template":{"spec":{"runtimeClassName":"gvisor"}}}}'
```

The two images are tagged `:1` with no digest. They are built locally and never pulled
(`imagePullPolicy: Never`). The real images will be pinned by digest, like the installer's.

Then from the laptop: `ssh -p 32222 dev@<vm-ip>`.

Applying `20-pod.yaml` again resets the developer key to empty, because the file holds a
placeholder. Recreate the ConfigMap afterwards. The agent will own this ConfigMap.

`multipass exec` sometimes kept spinning at 100 % CPU after its command had finished (seen twice,
on `k3s ctr images import` and on `kubectl patch`). Plain `ssh ubuntu@<vm-ip>` avoids it.

## How the pod is built

**Security context.** `runAsNonRoot` (uid/gid 1001), drop ALL capabilities,
`allowPrivilegeEscalation: false`, seccomp `RuntimeDefault`. The namespace enforces `restricted`, and
the pod was admitted without warnings. Checked from inside:

```
$ id; grep -E "Cap(Eff|Prm|Bnd)|Seccomp:|NoNewPrivs" /proc/self/status; ls /var/run/secrets
uid=1001(dev) gid=1001(dev) groups=1001(dev)
CapPrm:	0000000000000000
CapEff:	0000000000000000
CapBnd:	0000000000000000
NoNewPrivs:	1
Seccomp:	2
ls: cannot access '/var/run/secrets': No such file or directory
```

The ServiceAccount has no Role and `automountServiceAccountToken: false` (no token, see above).
`enableServiceLinks: false` keeps the other services' addresses out of the environment. The only
Secret is the repository credential, mounted into the init container only.

**sshd as the developer.** It runs on port 2222 with `UsePAM no`, keys only, `AllowUsers dev`. The host
key is generated once into `~/.pod/` on the PVC. The developer can read or replace it (sshd runs as them), so it only proves the pod to the developer. Three things had to change before it worked:

1. `StrictModes` refused the developer-key ConfigMap: `Authentication refused: bad ownership or modes
   for directory /etc/workspace` (now `/etc/pod-keys`). `fsGroup` makes the mount look group-writable. It is set to `no`,
   which is safe here because the mount is read-only and the container has a single user.
   `AuthorizedKeysFile` points only at the ConfigMap, so the developer cannot add keys from their
   home directory.
2. After a restart sshd refused its own host key: `Permissions 0660 for
   '/home/dev/.pod/ssh_host_ed25519_key' are too open`. The kubelet applies `fsGroup` to the
   volume (g+rw). Fixed in two ways: `fsGroupChangePolicy: OnRootMismatch` (which also avoids a
   recursive chown of a large `node_modules` at every start), and the entrypoint resets the mode
   to 0600.
3. The proxy variables have to be passed to SSH sessions with `SetEnv` in `sshd_config`. Login
   shells do not inherit the container's environment.

**The home directory survives a restart.** After `rollout restart` and the switch to gVisor and back,
the repository, the host key directory and the files were still there, and the host key was unchanged (no
known_hosts warning). The PVC is k3s `local-path`, so the data lives on that one node.

**A developer key change needs no restart.** An updated ConfigMap reached the running pod in about
80 s (the kubelet sync period).

### SSH exposure: NodePort, `externalTrafficPolicy: Local`

Choice: **one NodePort Service per pod**, with `externalTrafficPolicy: Local`. Reasons:

- Plain Kubernetes, no extra component, and the agent can generate one per pod. The range is
  30000–32767 (2768 ports per machine), which is enough. The agent must choose the port and report it.
- k3s ServiceLB (klipper) also gives one port per Service on the node IP. It adds a DaemonSet pod per
  Service, and the port must still be unique per node, so it gains nothing over NodePort.
- A single SSH front door on port 22 that routes by username (for example sshpiper) would give each
  developer `ssh alice@machine`. It is worth considering later, but it is one more component and it
  terminates SSH. Not tried.

Source IP as seen by sshd (`$SSH_CLIENT`). The laptop is `192.168.252.1`:

```
Cluster: SSH_CLIENT=10.42.0.1 8690 2222        # default: NodePort SNATs to the node's cni0 address
Local:   SSH_CLIENT=192.168.252.1 54941 2222   # client IP preserved
```

With `Local`, the ingress NetworkPolicy and sshd logs can see the real client. On a single node this
costs nothing. On several nodes, only the node that runs the pod answers on that port.

## Network

Default deny in both directions in `ws-spike`. Allowed: DNS to CoreDNS (UDP/TCP 53), TCP 8888 to the
proxy pods, and ingress TCP 2222 from anywhere. The proxy namespace accepts 8888 only from namespaces
labelled `podded.io/workspace=true`. The proxy's own egress is open, since it is the component that
reaches the internet.

The pod gets `HTTPS_PROXY`/`HTTP_PROXY`/`NO_PROXY` and **`NODE_USE_ENV_PROXY=1`**. Without the last
one, Node's built-in `fetch` ignores the proxy variables and connects directly, so the lockdown drops
it. This was seen with Orca's server (`[agent-state-rules] download failed: fetch failed`, and nothing
in the proxy log). With it set, the request reached the proxy (`CONNECT github.com:443`) and the error
went away. Claude Code and npm honour the variables on their own.

### Question 5: does the lockdown block everything else?

`tests/lockdown-test.sh` inside the pod. Identical results with runc and with gVisor:

```
random site, direct                          expect blocked  -> curl: (7) Failed to connect to example.com port 443
random site, through proxy                   expect 403      -> curl: (56) CONNECT tunnel failed, response 403
random site by IP, direct                    expect blocked  -> curl: (7) Failed to connect to 1.1.1.1 port 80
allowed host through proxy (api.anthropic.com) expect ok     -> 404   (reached the API; 404 on /)
allowed host, direct (no proxy)              expect blocked  -> curl: (7) Failed to connect to api.anthropic.com
allowed host's IP through proxy              expect 403      -> curl: (56) CONNECT tunnel failed, response 403
allowed host, CONNECT to port 22             expect 403      -> curl: (56) CONNECT tunnel failed, response 403
allowed host, plain HTTP via proxy           expect ok?      -> 301
K8s API service 10.43.0.1:443                expect blocked  -> curl: (7) Failed to connect to 10.43.0.1 port 443
K8s API node IP :6443                        expect blocked  -> curl: (7) Failed to connect to 192.168.252.24 port 6443
K8s API cni gateway 10.42.0.1:6443           expect blocked  -> curl: (7) Failed to connect to 10.42.0.1 port 6443
K8s API via proxy (kubernetes.default)       expect 403      -> curl: (56) CONNECT tunnel failed, response 403
kubelet node IP :10250                       expect blocked  -> curl: (7) Failed to connect to 192.168.252.24 port 10250
kubelet cni gateway 10.42.0.1:10250          expect blocked  -> curl: (7) Failed to connect to 10.42.0.1 port 10250
NodePort of own SSH on node IP               expect own-sshd -> open
pod in other namespace (pod IP)              expect blocked  -> curl: (7) Failed to connect to 10.42.0.15 port 8080
pod in other namespace (service)             expect blocked  -> curl: (7) Failed to connect to target.other.svc.cluster.local
other namespace via proxy                    expect 403      -> 403
metadata 169.254.169.254                     expect blocked  -> curl: (7) Failed to connect to 169.254.169.254 port 80
public DNS server 8.8.8.8:53 (tcp)           expect blocked  -> Connection refused
IPv6 node address                            expect blocked  -> curl: (7) Failed to connect to fdab:…:bf7a port 10250
IPv6 internet                                expect blocked  -> curl: (7) Failed to connect to ipv6.google.com port 443
pod IPv6 addresses                           expect info     -> only ::1 and fe80:: link-local (k3s is IPv4 single-stack)
DNS: resolve arbitrary external name         expect gap      -> 2606:4700:10::ac42:93f3 example.com …
other ns NodePort on node IP (:32080)        expect blocked  -> curl: (7) Failed to connect to 192.168.252.24 port 32080
traefik hostPort on node IP (:80)            expect blocked  -> curl: (7) Failed to connect to 192.168.252.24 port 80
allowed host, any path (no URL filter)       expect info     -> 200
```

The node has a routable unique-local IPv6 address (`fdab:…`), but the pod only has link-local addresses, so nothing leaves over IPv6. A
dual-stack k3s install would need IPv6 rules too.

**Known gaps** (not closed by this policy):

- **DNS tunnelling.** CoreDNS resolves any external name for the pod, so data can leave encoded in
  query names. Closing it needs a DNS policy: CoreDNS forwarding only the allowlisted zones, or the
  proxy resolving names on the pod's behalf with pod DNS limited to `cluster.local`.
- **Allowlisted hosts are open to any use.** The proxy sees only the hostname (no decryption), so
  `github.com` allows pushing to *any* GitHub repository with the developer's own credentials, and
  `api.anthropic.com` accepts any API key. This matches ADR 5 §6 ("controlled access", not content
  control), and the wording to clients must say so.
- **Plain HTTP to allowlisted hosts** goes through (`301` above). `ConnectPort 443` only limits CONNECT.
  Harmless, but #148 can refuse non-CONNECT methods.
- **A pod can reach its own NodePort** on the node IP (`open` above). It loops back to its own sshd,
  which the ingress rule allows, while another namespace's NodePort is blocked. Harmless, but note it.
- **Metadata (169.254.169.254) proves little here:** Multipass has no metadata service. On a cloud VM, run it again. The default deny should still block it, since it is not in the allow rules.
- The proxy namespace has open egress. Anything that can run in that namespace has the internet.
  Only the platform may deploy there.
- Ingress allows 2222 from any source. With `Local`, it could be narrowed to the company's network.

## Hostnames

What the proxy log showed, and Anthropic's list
([network access requirements](https://code.claude.com/docs/en/network-config#network-access-requirements)).
Without a login, `claude -p` and `claude doctor` only contacted `api.anthropic.com`. During a real
login with a personal (claude.ai) subscription and a short session, the proxy log showed:

```
   2 CONNECT platform.claude.com:443          # OAuth token exchange
  30 CONNECT api.anthropic.com:443            # (with the earlier tests)
refused, the session still worked:
   9 "mcp-proxy.anthropic.com"                # claude.ai connectors
   2 "downloads.claude.ai"                    # update check
   1 "http-intake.logs.us5.datadoghq.com"     # telemetry
   1 "raw.githubusercontent.com"              # release notes
```

`claude.ai` and `claude.com` were never requested from the pod: the sign-in pages open in the
browser on the developer's laptop. They are removed from the allowlist.

Seed for `egressHosts` in #145:

| Host | Why | Seen |
| - | - | - |
| `api.anthropic.com` | Claude API, feature flags, telemetry event logging | yes |
| `platform.claude.com` | OAuth token exchange and refresh, for claude.ai accounts too | yes (login) |
| `registry.npmjs.org` | npm; also Claude Code plugins and `npx` MCP servers | yes |
| `github.com`, `codeload.github.com`, `objects.githubusercontent.com` | git over HTTPS, release downloads (Orca checks `github.com`) | yes (`github.com`) |
| `ssh.github.com` | git over SSH on port 443 through the proxy | yes |
| `pypi.org`, `files.pythonhosted.org` | Python packages (per role) | not used |
| `fonts.googleapis.com`, `fonts.gstatic.com` | **Per role:** this repo's dashboard build (`next/font`) downloads fonts at build time. The first build failed until they were allowed: `Failed to fetch Geist from Google Fonts.` | yes |

Left out on purpose:
- `downloads.claude.ai`: native installer and auto-updater. The image pins Claude Code, so it should
  not update itself.
- `http-intake.logs.us5.datadoghq.com`, `browser-intake-us5-datadoghq.com`: optional telemetry and
  error reports.
- `mcp-proxy.anthropic.com`: claude.ai connectors.
- `raw.githubusercontent.com`: release notes.
- `code.claude.com`: documentation lookups.
- `claude.ai`, `claude.com`: sign-in pages, opened by the browser on the laptop, never by the pod.

Blocked hosts make those features fail and nothing else. #145 could set
`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` (and `DISABLE_AUTOUPDATER=1`) in the pod so nothing tries
them. `claude doctor` already warns `Can't auto-update: npm global folder isn't writable`, which is
what we want.

The build failure shows that one fixed list is not enough: each role needs its own additions.

## Repository

**Clone in an init container.** The init container `clone` mounts the Secret `ws-dev-spike-repo`
(optional, mode 0400). The developer's container does not mount it. The script supports both methods:
an `ssh-privatekey` key goes through the proxy with
`ProxyCommand=nc -X connect -x <proxy>:8888 ssh.github.com 443`, and a `token` goes over HTTPS with a
credential helper that reads the file, so the token is never written into `.git/config`.

Checked with a public repository and a dummy token. This shows the clone and the mounts, but GitHub never asked for the
credential, so the helper was not exercised, and neither was the init container reading the 0400 Secret as uid 1001:

```
$ kubectl logs deploy/ws-dev-spike -c clone
Cloning into '/home/dev/repo'...
$ ssh pod 'cd repo; git remote -v | head -1; grep -c dummy .git/config; ls /etc/repo-credential; grep -rl dummy-not-a-real-token /home /etc /tmp'
origin	https://github.com/octocat/Hello-World.git (fetch)
0
ls: cannot access '/etc/repo-credential': No such file or directory
```

**Both transports go through the proxy:**

```
--- SSH direct to github.com:22:
ssh: connect to host github.com port 22: Connection refused
--- SSH via proxy CONNECT ssh.github.com:443:
git@github.com: Permission denied (publickey).        # reached GitHub's auth: the transport works
--- HTTPS ls-remote public repo via proxy:
7fd1a60b01f91b314f59955a4e4d4e80d8edf11d	HEAD
--- HTTPS private repo without credential:
fatal: could not read Username for 'https://github.com': terminal prompts disabled
```

The end-to-end clone of a **private** repository with a real read-only deploy key was not run (see
"Open"). The SSH path is the same script with the key file in place of the dummy.

**Recommendation for #145: a read-only token over HTTPS, short-lived** (a GitHub App installation
token scoped to the one repository with `contents: read`, minted by the agent at pod start).
- It needs no `ssh.github.com` and no `nc` ProxyCommand.
- It expires by itself.
- It is per repository.
- It works with any HTTPS proxy.

SSH through CONNECT works, but a deploy key is long-lived and must be registered per repository.

**`git pull` from the developer's container does not work for a private repo**: there is no
credential (the `could not read Username` above). Public repositories pull fine. The spike also found
a trap when trying to refresh the clone:

> The first version of the init container ran `git fetch` in the existing repo at each start. That is
> unsafe. After the first start the developer controls `.git/config`, and `core.fsmonitor`,
> `core.sshCommand` or a `credential.helper` would run *their* code inside the container that holds
> the credential. The init container now clones once and never touches the repository again.

Options for pulling, for #145:
- **(a) Recommended, untested:** a mirror the developer cannot write. A sidecar or init container
  with a different uid keeps a bare mirror on its own volume with the credential. That volume is
  mounted read-only in the developer's container as a remote (`git pull mirror main`, `file://`
  URL). The developer's git config never runs next to the credential.
- **(b)** Hand the developer a short-lived read-only token. Simple, but the token is then in their
  shell for its lifetime. ADR 5 §4 allows this ("short-lived").

**Push** (out of scope): it needs a write credential. It would have to be short-lived and scoped to
one repository, for example a GitHub App token with `contents: write` restricted by branch protection,
or the developer's own credential. Either way it reaches the developer's shell, and with `github.com`
allowlisted, the developer can push anywhere they have rights (see gaps).

## Question 1: normal developer work

| | Result |
| - | - |
| SSH with a public key | Yes: `ssh -p 32222 dev@192.168.252.24` |
| Terminal, tmux, git, npm | Yes. `npm ci` (14–17 s) and `next build` of `dashboard/` succeed through the proxy. |
| Claude Code | Installed (`2.1.325 (Claude Code)`), reaches `api.anthropic.com`. Without a login: `Not logged in · Please run /login`. **The login with a personal subscription was not tested.** |
| Read the repo | Yes (clone above). Pull: see "Repository". |
| Editor over SSH | `AllowTcpForwarding local` is on, which VS Code Remote and Orca need. **Not tested with an editor.** |
| Global installs | `npm i -g` fails (root-owned prefix). The developer can use a user prefix (`npm config set prefix ~/.npm-global`), which ends up on the PVC. |

## Question 2: Orca

Version tried: **server 1.4.259** (`orca-server-linux-arm64.tar.gz` from the GitHub release, checksum
verified), copied into the pod. Orca is a desktop app. Its SSH mode installs its own server on the host
on first connect, and the desktop can upload the Node runtime when the host cannot download it. So the
pod should need no extra hosts for the install. This is inferred from Orca's documentation; the desktop install path was not run. The headless server (`orca-ide serve`) is that same server.

```
$ ~/orca-server-1.4.259-linux-arm64/bin/orca-ide --version
1.4.259
$ orca-ide serve --no-pairing --json
[runtime] Accepting connections from localhost, LAN and Tailscale addresses ...
[orcad] orcad is bound to 0.0.0.0 and is reachable from the network ...
[agent-state-rules] download failed: fetch failed          # before NODE_USE_ENV_PROXY=1
{"type":"orca_server_ready", ... "endpoint":"ws://0.0.0.0:6768" ...}
$ orca-ide status
runtimeState: ready
runtimeReachable: true
graphState: ready
degraded: Browser automation has no backend on this host ...
$ git worktree add ../proj-wt1 -b wt1 && git worktree list
/home/dev/proj      24c9ba9 [master]
/home/dev/proj-wt1  24c9ba9 [wt1]
```

It runs as uid 1001 with no capabilities. It binds `0.0.0.0:6768`, but the ingress policy only admits
2222, so the desktop has to reach it through the SSH tunnel. Browser automation is unavailable (no
browser in the image).

**Not tested:** the desktop app connecting to the pod as an SSH host and running agents in parallel
worktrees. That needs a person at the desktop.

## Question 3: gVisor

k3s 1.37 writes containerd config **version 3** and imports drop-ins from
`/var/lib/rancher/k3s/agent/etc/containerd/config-v3.toml.d/*.toml`. A drop-in replaces the
`config.toml.tmpl` the ticket expected and survives k3s upgrades. k3s did not detect `runsc` by itself.

```sh
# runsc (the direct download URL .../release/latest/aarch64/runsc answered 404 that day; apt works)
curl -fsSL https://gvisor.dev/archive.key | sudo gpg --dearmor -o /usr/share/keyrings/gvisor-archive-keyring.gpg
echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/gvisor-archive-keyring.gpg] https://storage.googleapis.com/gvisor/releases release main" \
  | sudo tee /etc/apt/sources.list.d/gvisor.list
sudo apt-get update && sudo apt-get install -y runsc        # runsc release-20261109.0, plus containerd-shim-runsc-v1

D=/var/lib/rancher/k3s/agent/etc/containerd/config-v3.toml.d
sudo mkdir -p $D
printf '%s\n' '[plugins."io.containerd.cri.v1.runtime".containerd.runtimes.runsc]' \
              '  runtime_type = "io.containerd.runsc.v1"' | sudo tee $D/runsc.toml
sudo systemctl restart k3s
kubectl apply -f k8s/40-gvisor.yaml                         # RuntimeClass gvisor -> handler runsc
# then runtimeClassName: gvisor in the pod spec
```

Inside the pod: `uname -r` gives `4.19.0-gvisor`, and `dmesg` gives `Starting gVisor...`.

**What broke: nothing in this test.** All of these behave the same as with runc:
- SSH with the persisted host key, git and the proxy;
- `npm ci` and `next build`;
- every lockdown check.

Pod Security `restricted` accepts the RuntimeClass. Not run under gVisor: Orca's server and Claude
Code with a login.

## Question 4: resources

`tests/measure.sh` samples `kubectl top pod` every 5 s. metrics-server averages over about 15 s, so
short peaks are underestimated, and the runs vary. Load = `npm ci` + `next build` of `dashboard/`, copied in as a tarball and built in `/tmp` (container filesystem), not on the PVC.

| Runtime | Idle CPU | Idle memory | Load: peak CPU | Load: peak memory | `npm ci` | `next build` |
| - | - | - | - | - | - | - |
| runc, run 1 | 1–2 m | 3 Mi | 1558 m | 974 Mi | 14 s | 16 s |
| runc, run 2 | | | 426 m (peak missed) | 1217 Mi | 17 s | 12 s |
| gVisor, run 1 | 5–53 m | 13 Mi | 2719 m | 1427 Mi | 21 s | 27 s |
| gVisor, run 2 | | | 2405 m | 1358 Mi | 17 s | 18 s |

Reading:
- An idle pod (sshd only) costs almost nothing: 3 Mi with runc, 13 Mi with gVisor (the gVisor
  kernel's own memory).
- Under build load, gVisor uses more CPU and about 15–20 % more memory, and the first build was
  slower (cold caches). The second gVisor run was close to runc.
- **Claude Code was not part of the load.** With a logged-in session open after a short task, `kubectl top` showed the pod at 236 m CPU and 170 Mi (runc). A long task plus a build was not measured.
- A first sizing guess for #145, not measured: request 250 m / 512 Mi, limit 2–3 cores / 4 Gi per pod. An 8 GB
  machine fits about 3–4 active developers.

## What this means for the next tickets

**#145 (contract for roles and pods).**
- Per role:
  - `egressHosts`: seeded from the table above, plus per-role extras (the fonts case shows they are
    needed);
  - `repositories` (HTTPS URLs);
  - `tools` with pinned versions;
  - `runtime`: `runc` or `gvisor`;
  - resource limits.
- Per pod:
  - developer key(s): the agent writes them to a ConfigMap, and changes apply in about 80 s;
  - the NodePort, which the agent assigns and reports back so the dashboard can show
    `ssh -p <port> dev@<machine>`.
- Credential:
  - prefer a short-lived GitHub App token minted by the agent (HTTPS) over a deploy key;
  - the init container clones once and never touches the repo again;
  - pulling goes through a read-only mirror (to build and test).
- Environment the agent sets in every pod:
  - `HTTPS_PROXY`, `HTTP_PROXY`, `NO_PROXY`, `NODE_USE_ENV_PROXY=1`;
  - probably also `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` and `DISABLE_AUTOUPDATER=1`.
- Labels: everything the agent generates for a pod carries `podded.io/pod=<id>`, so `kubectl delete -l`
  removes it (ADR 5 §2). The PVC is labelled too, so deleting by label also deletes the developer's
  home. The agent must decide whether that is wanted.

**#148 (egress proxy).**
- CONNECT-only to 443 with a hostname allowlist works, and an IP literal is refused even when it
  belongs to an allowed host.
- To add:
  - refuse non-CONNECT methods;
  - an allowlist per role, so per source pod or namespace (tinyproxy has one global filter, so this
    needs Squid ACLs by source IP or one proxy per role);
  - logs the agent can report (counts of refused hosts, never content);
  - a DNS answer for the tunnelling gap.
- Node clients need `NODE_USE_ENV_PROXY=1`.

**#155 (gVisor).**
- The install is three steps: apt `runsc`, one containerd drop-in, and a RuntimeClass. The installer
  can do it. Nothing in the developer flow broke.
- It costs about 10 Mi per idle pod and some build speed.
- Not yet tested under gVisor: a logged-in Claude Code session and Orca. On x86 machines, check that
  the platform (systrap) works on the target cloud VMs. This test ran on an arm64 VM without KVM
  nesting.

## Open

Not answered inside this run:

1. **Claude Code under load and under gVisor.** The login and a short task worked on runc
   (pod at 236 m CPU, 170 Mi with the session open). Not measured: Claude Code running a long
   task plus a build (`tests/measure.sh`), and the same with gVisor.
2. **Orca desktop → pod over SSH** with parallel agents in worktrees, on runc and on gVisor.
3. **A private repository end to end** with a real read-only deploy key or token. The mechanism was
   checked with a public repo and a dummy token.
4. **The read-only mirror** for `git pull` (option (a) above) is a proposal, not tested.
5. **An editor over SSH** (VS Code Remote) in the pod.
