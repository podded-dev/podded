# 12. Show what the open model costs: measured tokens, entered prices, a flat Claude number

Status: accepted (ticket #187, part of #159)

## Context

A client who runs Codex on an open model through the model gateway (ADR 11) wants to compare it with
what their Claude seats cost. The first idea was to route Claude Code through a gateway as well and
estimate what the same work would cost on an open model. That needs a bespoke pass-through (LiteLLM
replaces `Authorization`, which breaks subscription auth) and produces an estimate that overstates the
saving, since open models use more tokens for the same task. Real open-model usage is a smaller number
that is true. The Claude side is a flat figure the client knows: seats times the subscription price.

## Decision

1. **Tokens are measured, on the machine.** The agent reads LiteLLM's spend log through its own tunnel
   (the one it already opens for keys), at most every 15 minutes, for the last 31 days, and rolls it up
   into requests, input tokens and output tokens per day, pod and model. A request counts for the pod
   named by its key's alias (`pod-<id>`, ADR 11 §5). Only four things are read from a row — its day, the
   key alias, the model name and the two token counts — so the prompts and completions LiteLLM may keep
   in a row are never looked at.
2. **Reported as counts, replacing, not adding.** `usage` in the status report (Contract 2) is the last 31
   days; each entry replaces the stored row for its day, pod and model (`gateway_usage`), so a restarted
   agent or a late request changes nothing twice, and days older than the window stay. The agent sends
   the pod's role when it knows it; for a deleted pod it sends none and the dashboard keeps the role
   already stored, so a month's cost per role survives the pod. A failed read is a line in the log, not
   an error state: the page is behind, nothing is broken.
3. **Money is worked out when the page is shown.** The agent sends no cost, and LiteLLM's own is not
   used: a custom model on a custom address is often unknown to its price list and would read as free.
   The client enters the provider's price per million input and output tokens for each model
   (`installation_cost_inputs`), and the page multiplies. A corrected price corrects every past day. A
   used model with no price is named in a warning and its tokens are counted separately, never shown as
   zero cost.
4. **The Claude side is an input.** Seats and price per seat per month, entered by an owner or admin,
   never inferred. A period is worth seats times price times the months it covers: a rolling period is
   days/30, last month is one, this month is the share that has passed.
5. **Shown side by side, with the assumptions on the page.** The page says what the team did on the open
   model and what the seats cost, and says they are not a saving: the seats cover everything else Claude
   does. The prices, the proration and the UTC day boundary are listed under the figures.
6. **The dashboard still never sees content.** The contract's `usage` entries are strict: counts, pod
   ids, role and model aliases, days. Nothing else can be stored.

## Consequences

- The window is 31 days: "last month" is only complete from a month after the gateway was switched on,
  and a machine that was offline for more than the window loses the days it missed.
- LiteLLM's spend log is read with `summarize=false`, which returns every row in the window in one answer.
  Fine at the size of a team's pods; a very large installation would need the log read in pages.
- Not verified on a live cluster, as in ADR 11: the spend log's shape (`metadata.user_api_key_alias`,
  `model_group`, `prompt_tokens`, `completion_tokens`, `startTime`) is tested against a fake gateway.
  A live check belongs with #185.
- Money is in US dollars only.
