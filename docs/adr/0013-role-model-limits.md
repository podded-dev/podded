# 13. A model allowlist and a spend limit per role, enforced by the gateway

Status: accepted (ticket #189, part of #159)

## Context

With the model gateway (ADR 11) and its cost page (ADR 12), a client can see what their pods spend. This
is the first slice where the client chooses policy rather than gaining visibility: limits a company
places on its own developers. Both the admin who sets them and the developer who meets them read the
wording, so it says whose limit it is.

## Decision

1. **Enforced where the key is, not in the pod.** Each pod's virtual key (ADR 11 §5) is made with the
   models its role allows and the role's budget, using LiteLLM's own per-key `models`, `max_budget` and
   `budget_duration`. LiteLLM refuses a model outside the list, and a request once the budget is spent,
   so nothing about this is enforced by code that a developer could change in their pod.
2. **`allowedModels` is now live; `budget` is new.** Both are optional fields of a role (Contract 1).
   `allowedModels` is narrowed to the models the gateway offers: naming another one is refused when the
   settings are saved, by the dashboard and again by the agent. An empty list means the same as no
   list: every model the gateway offers. A role with neither field behaves exactly as before. Without a
   `gateway` in the settings both are ignored, as `allowedModels` was.
3. **A budget is per pod, per period.** `{usd, period}`, period `day`, `week` or `month` (LiteLLM's
   `1d`, `7d`, `30d`), in whole US dollars-and-cents, at most 100000. It limits each pod of the role, not
   the role's pods together, because the key is the unit LiteLLM counts against. LiteLLM renews the
   period itself.
4. **Reconciled like the models were.** The agent compares what the gateway knows about a key with what
   the role says and updates it in place. Lifting a budget replaces the key (same value, same alias): an
   update that omits a limit is not trusted to clear one. A key made again starts its period's spend at
   zero (so lifting a limit and putting it back resets the pod's spend for the period; there is a moment with
   no key, in which a request fails); the cost page is unaffected, it reads the spend log (ADR 12).
5. **Codex starts on an allowed model.** A pod's Codex configuration names the first model its role
   allows, not the gateway's first, so it does not open on a model its own key refuses.
6. **The dashboard says when a limit stopped a pod, as a fact about the pod.** The agent asks the gateway
   about the keys of pods whose role has a budget (at the same interval as the usage) and adds
   `budget_reached: true` to those pods' status entries (Contract 2). Nothing else is added: not the amount
   spent, not a request, not a prompt. The installation page shows it on the pod, and the role form
   describes the limits as ones the company sets for its developers.
7. **What the developer sees is LiteLLM's refusal.** A model outside the role is refused with LiteLLM's
   message naming the models the key may use, and a spent budget with its budget message; Codex shows
   the gateway's error as it gets it.

## Consequences

- Not verified on a live cluster, as in ADR 11 and 12: the key fields and the refusals were tested against
  a fake gateway. That a refused request reads clearly in Codex, and that a budget stops it, belong with the
  live test in #185.
- The budget is per pod, not for the role as a whole: the key is the unit LiteLLM counts against.
- A failed read of the keys leaves the flag as it was, and absence of the flag means "not reached" and
  also "not known yet". LiteLLM batches its spend writes, so a pod can pass its limit slightly before the
  flag says so. The key's `budget_duration` is compared as the agent wrote it; if LiteLLM reports it in
  another form the agent updates the key on every poll, which is harmless but noisy (check in #185).
- The "limit reached" flag is as fresh as the usage read (at most every 15 minutes), and it clears when
  LiteLLM renews the period.
- Changing a role's limits changes the key at the next poll; a running pod keeps its key, so the new limit
  applies to its very next request without a restart.
- Out of scope: pointing Claude Code at the gateway (#188), a budget for the role as a whole, and money
  in the status report.
