# 11. A model gateway: Codex in the pod on an open model, the provider's key never in a pod

Status: accepted (ticket #186, part of #159); §3 and §4 replaced by ADR 16 (#287: the provider key
sealed in the browser to the machine's own key, delivered by `GET /api/agent/secrets`). What they
describe stays only for agents from before #287, until #290 removes it.

## Context

A client may want a second tool in their pods that runs on an open model they pay for directly
(Together, Fireworks, any OpenAI-compatible service), next to Claude Code, which is unchanged and
still goes straight to `api.anthropic.com` on the developer's own subscription. The client owns the
provider account, so the provider's key is theirs to give and ours to protect. Three things must stay
true: a pod never holds that key, a pod reaches the gateway and nothing else, and a breach of the
dashboard yields ciphertext, not keys.

## Decision

1. **LiteLLM, as the gateway, in its own namespace.** `private-ai-gateway`, with its own database and
   its own lockdown. It is the same component chat mode already ships, with a second job. It follows
   the egress proxy's split (ADR 6), not the git relay's (ADR 8): LiteLLM and Postgres are third-party
   images, so their digests live in the chart's `values.yaml` with the other third-party pins, not in the
   tool catalog. The chart deploys the workloads, the volume and the policies; the agent writes what
   comes from the settings. The database volume belongs to the chart so that switching the gateway
   off and on again never erases the spending it recorded (#187).
2. **Opt-in per installation, twice.** The chart runs the gateway by default in workspace mode
   (`workspaces.gateway.enabled`); until a client configures a provider it has no model in its
   configuration and answers nothing. What is opt-in is whether any pod hears about it: the settings'
   optional `gateway` (`baseUrl` and `models`) decides that. An installation with no `gateway` renders
   byte for byte the pods it did before.
3. **The provider key is a credential, not a setting.** Settings are numbered versions kept for good
   and readable by every member; a secret has neither property. It is stored in
   `installation_credentials`, one sealed value per kind per installation, unreadable by any browser
   role. Sealed with AES-256-GCM: a fresh 12-byte IV per record, the authentication tag stored with
   it, and a `v<n>:` prefix naming the key that sealed it, so a key can be rotated by listing the new
   one first. The keys are `CREDENTIAL_KEYS` in `dashboard.env`, never in Postgres. **Losing them loses
   every stored provider key**, so they are backed up off the VPS (`dashboard/docs/deploy.md`).
4. **Delivered on its own endpoint, opaque.** `GET /api/agent/credentials` (Contract 2), asked on every
   poll: `200 {gateway_provider_key}` or `204`. Not a field of the settings answer, because that answer
   is a `304` while the version is unchanged, which would strand a key the client just replaced. The
   dashboard only answers with a key when the settings configure a gateway. The agent checks the shape
   and writes it into the Secret `gateway-provider` without reading it, so the delivery can later
   become client-side encryption (the browser sealing it to the installation's public key, as GitHub
   does for Actions secrets) without redesigning anything. A failed or malformed answer keeps the key
   the agent has; only a `204` takes it back. It exists in the agent's memory and that one Secret,
   never in a file, a log, a status report or a pod.
5. **A virtual key per pod, derived.** `sk-podded-` plus an HMAC of `gateway:<pod id>` under the agent's
   pod key, with its own label so a proxy or relay token never opens the gateway. LiteLLM's
   `/key/generate` accepts the key to use, so the agent never reads a key back. The key is named
   `pod-<id>`, limited to the settings' models, revoked while the pod's Secret still exists (before
   the reconciler deletes it) and made again if the gateway's database was lost. It reaches the pod
   as `PODDED_API_KEY`, from the Secret `pod-<id>-gateway`.
6. **Codex through `CODEX_HOME`.** `model_providers` only takes effect in the user-level
   configuration, and the developer's home is their own volume, so `CODEX_HOME` is
   `/var/lib/podded/codex`, an `emptyDir`, and the agent's `config.toml` (ConfigMap
   `pod-<id>-codex`) is mounted read-only and copied into it by the entrypoint at every start, since
   Codex also writes `auth.json` and `history.jsonl` there. The provider id is `podded`, because
   `openai`, `ollama` and `lmstudio` are reserved. `requires_openai_auth = false`: the only
   credential in the pod is its virtual key, and the developer needs no OpenAI account.
7. **Egress.** A pod's own NetworkPolicy gains the gateway, port 4000, and nothing else; the provider
   is not in it and not in the role's allowlist. The gateway's policy admits the agent's pods on 4000,
   its database on 5432, and opens only DNS and HTTPS, never into the cluster or to metadata (the same
   blocked ranges as the proxy). `api.anthropic.com` stays allowed for Claude Code.
8. **LiteLLM reads its configuration and environment at start.** Its own reload is an interval poll
   with documented caching caveats, so the agent patches a hash of the configuration (and of a digest
   of the key, never the key) onto the Deployment's pod template, which makes Kubernetes replace the
   pod. The Deployment's annotation is compared with the wanted hash on every poll, not only when
   something changed, so a restart that failed once is made again.
9. **The provider key is never applied.** `kubectl apply` copies the whole object, key included, into
   its last-applied-configuration annotation (the reason ADR 8 stores deploy keys with `create` and
   `replace`), so the `gateway-provider` Secret is written the same way. A gateway with models and no
   key offers no model, rather than a configuration naming a key that does not resolve.
10. **Unknown is not none.** Until the dashboard has answered once, the agent does not know whether the
    client has a key, and leaves the Secret as it is. Only a `204` takes a key back.
11. **A pod's key is revoked before its Secret goes.** The Secret `pod-<id>-gateway` is the only trace
    of which key to revoke, so while the gateway cannot be reached a removed pod is kept (tried again
    on the next poll). Switching the gateway off in the settings revokes every pod's key and removes
    the Secret and the Codex and OpenCode ConfigMaps it gave them, once.
12. **The gateway is reached directly.** The pod's proxy variables send everything to Squid, which only
    opens HTTPS to the role's hosts; the gateway is in-cluster HTTP, so its host is added to
    `NO_PROXY` in a pod that has one. Without it Codex's requests would go to Squid and be refused.
13. **OpenCode through `OPENCODE_CONFIG`** (#258). A pod with the `opencode` tool and a gateway gets
    an `opencode.json` (ConfigMap `pod-<id>-opencode`) naming the gateway as an OpenAI-compatible
    provider `podded`, the key as `{env:PODDED_API_KEY}` and the role's models by alias, the first as
    the default. OpenCode speaks chat completions and never writes to that file, so it is mounted
    read-only at `/etc/pod-opencode` and read in place, with no copy. It would otherwise reach
    `opencode.ai` (update check) and `models.opencode.ai` (model metadata), so the base image sets
    `OPENCODE_DISABLE_AUTOUPDATE=1` for every pod and the agent sets `OPENCODE_DISABLE_MODELS_FETCH=1`
    next to `OPENCODE_CONFIG`: 2.5.1 reads `autoupdate` only from the developer's own configuration.
    Web search is off; its providers are not the role's hosts.

## Consequences

- A role offers Claude Code and Codex together by listing both tools; the developer picks per task.
- The gateway holds the provider key and the pods' virtual keys. A pod can spend only through its own
  key, which is attributable and dies with the pod.
- The master key, salt and database password are made on the machine (`create-secrets.sh workspaces`)
  and never leave it.
- The agent reaches the gateway through a `kubectl port-forward` of its own (the gateway is not on the
  machine's network), opened only when there is a key to make or revoke.
- Not verified on a live cluster in #186: LiteLLM's key endpoints were tested against a fake
  gateway, the chart with `helm template`, the pods with a fake `kubectl`. A live check that a pod
  reaches the model and nothing else belongs with #185.
- A dashboard breach yields ciphertext, unless `dashboard.env` is breached too. A breach of a client's
  machine yields that client's provider key, whose worst case is a bill, revocable in one click.
- **The developer can read their own pod's virtual key**: Codex needs it in its environment, and
  their SSH session is where Codex runs (as for the proxy and relay tokens, ADRs 6 and 8). What the
  developer never has is the *provider* key. A virtual key works only against the gateway, only for
  the models the settings offer, is attributable to its pod and dies with it.
- A machine installed with `workspaces.gateway.enabled=false` runs no gateway: an installation whose
  settings configure one is reported as `gateway_failed`, and one that does not is left alone.
- The base image changed (the entrypoint seeds `CODEX_HOME`), so it has a new tag and no digest until
  CI publishes it on main and pins it (`pod-images.yml`): the same two-step as #171.
- Out of scope: pointing Claude Code at a non-Claude model, a model allowlist and spend limit per
  role (#189), and showing what the open model costs (#187).
