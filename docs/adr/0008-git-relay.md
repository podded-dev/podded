# 8. Git access for pods: deploy keys held by a git relay, never by the pod

Status: accepted (ticket #150), amended by #197 (the key is made on the machine) and #198 (verified)

## Context

A pod must clone, pull and (when its role says `write`) push its role's repositories. ADR 5 §4 keeps
git credentials out of the dashboard, and out of the pod beyond a read-only or short-lived one. The
ticket goes further: `env` and the pod's files hold no long-lived credential, and deleting a pod leaves
no credential behind. Version 1 uses **deploy keys** (one SSH key per repository, registered on the
repository's host). Deploy keys work over SSH only, and a key the pod can read for one moment can be
copied for good. So the key may never enter the pod, not even for one command. The spike (#144) also
found that git running next to a credential is unsafe: the developer controls `.git/config`
(`core.sshCommand`, `core.fsmonitor`, credential helpers), so their code would run beside the key.

## Decision

1. **A git relay holds the keys and talks to the hosts.** A small service (`pod/git-relay/relay.py`,
   Python standard library, its own image `pod-git-relay` built and pinned like the pod images) runs in
   its own namespace, `private-ai-git` (Pod Security `restricted`, non-root, read-only root). The keys
   are the Secret `git-keys` there, never in the pods namespace. For each request the relay runs
   `ssh -F /dev/null -i <copy of the key> -o StrictHostKeyChecking=yes ... git@<host>
   "git-upload-pack|git-receive-pack '<path>'"` and passes the git stream both ways. The command line
   is fixed; the only thing from the pod in it is a repository path checked against the role. Nothing of the
   developer's git configuration ever runs next to a key.
2. **The pod's git asks the relay on demand.** The base image's `/etc/gitconfig` makes
   `git-relay-ssh` git's SSH command, and includes `/etc/pod-git/gitconfig`, which the agent writes per
   pod: one `url."ssh://git-relay/<host>/<path>".insteadOf = https://<host>/<path>` per repository of the
   role. The developer clones the role's `https://` address. Git runs the helper, which sends
   `podded-git-relay 1 <pod id> <token> <command> '/<host>/<path>'` to the relay, then the stream. The
   helper is bash (`/dev/tcp`), with no extra tool. The relay speaks git protocol version 0, where the
   server always closes first, so the pod's side never needs to half-close the connection.
3. **A pod proves who it is with its own token**, as for the egress proxy (ADR 6): an HMAC of
   `git-relay:<pod id>` under the agent's pod key (`/etc/private-ai/pod-tokens.key`, made once, 0600).
   It is in the pod's environment (`GIT_RELAY_TOKEN`, from the Secret `pod-<id>-git`) and the relay
   holds only its sha256 (Secret `git-relay-pods`, written by the agent with each pod's repositories
   and access). The relay refuses an unknown pod or a wrong token, a repository outside the role, and
   a push (`git-receive-pack`) unless the role says `write`. Each refusal goes back to git as an error
   packet, so git prints the reason.
4. **The token is not a git credential.** It reaches nothing outside the machine: the relay accepts only
   the pods namespace's pods (NetworkPolicy), and only for that pod's own role. It dies with the pod:
   the agent removes the pod from `git-relay-pods` at once, and deletes its Secret with its other objects
   (by label). The deploy key itself never leaves the relay's namespace.
5. **The keys are made on the server, never through the dashboard.** Since #197 the agent makes a
   repository's pair itself when it has none (`ssh-keygen`, ed25519), so the private half exists nowhere
   else; `git-key generate <url>` does the same by hand, keeps an existing key, and makes a new pair only
   with `--replace`. Only the public half leaves the machine: it is kept in the Secret's
   `public-keys.json` and reported (`public_key`), for the administrator to register on the repository's
   host. A key the client already has is brought along instead with
   `sudo python3 /opt/private-ai/agent/private_ai_agent.py git-key add <url> < key`, which stores it
   (read on stdin, passed to `kubectl create|replace` on stdin, never as an argument, never with
   `kubectl apply`, which would copy it into an annotation), refuses a public key and a key with a
   passphrase, and records no public half (its owner has it). Either way the host's SSH keys are stored
   too: `ssh-keyscan` by default, with the fingerprints printed for the administrator to compare with the
   host's published ones, or `--known-hosts FILE`. `git-key remove <url>` and `git-key list` complete it.
   The dashboard stores only which repositories a role may use. The agent reports, per repository,
   whether its key is present and what the host answers to it (Contract 2 `repos`; see Verifying a key
   below). It lists the Secret's key names with a go-template, so the agent never reads a key to report
   it.
6. **Who makes what.** The chart makes the namespace, the Service (`git-relay:9419`) and the lockdown:
   deny all; the relay accepts the agent's pods on 9419 only; the relay may open TCP 22 only, never to
   `workspaces.egressProxy.blockedCidrs`. The agent deploys the relay itself, because its image is pinned in
   the tool catalog the agent already reads. It also writes `git-relay-pods`, and per pod its token,
   its gitconfig and a NetworkPolicy egress rule to the relay.

## Consequences

- The role's repositories need no allowlisted git host: `github.com` can leave a role's
  `egressHosts`. That closes, for git, ADR 6's gap of pushing to any repository on an allowlisted host.
- A deploy key is long-lived and registered per repository on the host. Write access is enforced twice:
  by the relay (the role's `access`) and by the host (a read-only key cannot push). A `write` repository
  needs a key with write access.
- Only `https://` addresses without a port work. The key is used over SSH on port 22 with the user
  `git` (GitHub, GitLab, Bitbucket). A host whose SSH runs elsewhere is not supported yet.
- Protocol version 0 sends every ref at the start: slower for repositories with very many refs.
- `insteadOf` matches by prefix: an address that starts with a role's repository (`.../api.git2`) is
  sent to the relay too, which refuses it (not in the role). A shorter spelling (without `.git`) is not
  rewritten, and goes out as plain HTTPS through the proxy, if at all: clone the address the role gives.
- The relay knows a pod by its token, not by where the connection comes from: a token copied into
  another pod of the machine opens the first pod's repositories from there (as for the egress proxy).
  The token is the same for a pod id each time it is applied, so a pod deleted and created again
  with the same id gets the same token back.
- A deleted pod's token is refused once the relay's Secret volume is updated (about a minute). The agent
  updates the relay before it deletes the pod's objects.
- Contract 1 still accepts a repository address with a port; such a repository cannot have a deploy
  key (`git-key add`, `git-key generate` and the relay refuse it).
- Changing the pod key changes every token, so every running pod must restart (as for ADR 6).
- Not verified on a live cluster in #150: the relay, the helper and git were tested end to end
  locally (`pod/test_git_relay.py`, a fake `ssh` serving bare repositories), the images built.

## Verifying a key (#198)

`key_present` only says the relay holds a key. The relay therefore also verifies it: `git-relay verify
<url>` runs an authenticated `git ls-remote` with the repository's key and prints one word, `ok`,
`unauthorized` (the host refused the key, or GitHub's "Repository not found"), `unreachable`, or `none`
(no key). The agent runs it with `kubectl exec` and reports it as `access`. The relay's image gains `git`.

- It runs when the deploy keys' Secret changes (its resource version: any key added, replaced or
  removed) or a repository enters a role, and again every hour, or every five minutes while the host
  was unreachable. Never on a poll that changes nothing.
- `ls-remote` prints ref names, which are client content: its output is dropped, and only the word is
  logged and reported.
- The agent keeps the answers in memory: a restarted agent verifies each key once.
- The agent reports `none` from its own knowledge, when it holds no key. A `none` from the relay means
  its mounted Secret has not caught up with a key just made: no verdict, asked again next poll.

## Version 2: a GitHub App per company (not built)

Deploy keys are long-lived and one per repository. Version 2 replaces them, for GitHub, with a
**GitHub App** installed once per company:

- The App's private key is supplied on the server like a deploy key today, and kept in the relay's
  namespace. The dashboard still stores only which repositories a role may use.
- For each request the relay mints an **installation access token** (one hour, at most) limited to
  the role's repositories (`repositories` in the token request) with `contents: read`, or `contents:
  write` for a `write` repository. It uses that token over HTTPS. The relay would talk HTTPS to the
  host instead of SSH, and the pod's side stays the same.
- No deploy key to register per repository. Tokens expire by themselves, and branch protection
  applies to the App.
- The relay would need TCP 443 to `api.github.com` and `github.com` instead of TCP 22.
