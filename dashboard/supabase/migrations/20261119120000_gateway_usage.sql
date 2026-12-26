-- What the model gateway's pods used, and what the client compares it with (#187, ADR 12).
--
-- `gateway_usage` is the agent's report of requests and tokens per day, pod and model (Contract 2,
-- `usage`), read from LiteLLM's own spend log on the machine. Counts, ids and model names only: never
-- a prompt, a completion or a money amount. The cost is worked out when the page is shown, from prices
-- the client enters, so changing a price corrects every past day instead of freezing a guess.
--
-- The agent reports the last 31 days on every report; each entry replaces the stored row for its day,
-- pod and model, so a late request or a restarted agent changes nothing twice. Older days stay.
-- `role` is the pod's role when the agent knew it: for a pod since deleted the agent sends none and the
-- role already stored is kept, so a month's cost per role survives the pod.
--
-- `installation_cost_inputs` is what only the client knows: how many Claude seats they pay for and at
-- what price, and what their provider charges per million tokens for each model. One row per
-- installation, written by an owner or admin through the dashboard, readable by members.

create table public.gateway_usage (
  installation_id uuid not null references public.installations (id) on delete cascade,
  day date not null,
  pod_id text not null check (pod_id ~ '^[a-z]([a-z0-9-]{0,38}[a-z0-9])?$'),
  model text not null check (model ~ '^[a-z0-9][a-z0-9.-]{0,39}$'),
  role text check (role is null or role ~ '^[a-z0-9][a-z0-9.-]{0,39}$'),
  requests bigint not null check (requests >= 0),
  input_tokens bigint not null check (input_tokens >= 0),
  output_tokens bigint not null check (output_tokens >= 0),
  updated_at timestamptz not null default now(),
  primary key (installation_id, day, pod_id, model)
);

comment on table public.gateway_usage is
  'Requests and tokens per day, pod and model, as the agent read them from the model gateway. No content, no money.';

create table public.installation_cost_inputs (
  installation_id uuid primary key references public.installations (id) on delete cascade,
  claude_seats integer not null default 0 check (claude_seats between 0 and 100000),
  -- US dollars per seat per month, as the client pays it.
  claude_seat_price_usd numeric(10, 2) not null default 0 check (claude_seat_price_usd between 0 and 100000),
  -- {"<model alias>": {"input": <usd per million tokens>, "output": <usd per million tokens>}}
  model_prices jsonb not null default '{}'
    constraint installation_cost_inputs_prices_check check (jsonb_typeof(model_prices) = 'object'),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users (id) on delete set null
);
create index installation_cost_inputs_updated_by_idx on public.installation_cost_inputs (updated_by);

-- Browser roles read what their organization's members may see; nothing is written by them.
grant select on public.gateway_usage, public.installation_cost_inputs to authenticated;
alter table public.gateway_usage enable row level security;
alter table public.installation_cost_inputs enable row level security;

create policy "members read their installations' gateway usage" on public.gateway_usage
  for select to authenticated using (public.is_installation_member(installation_id));
create policy "members read their installations' cost inputs" on public.installation_cost_inputs
  for select to authenticated using (public.is_installation_member(installation_id));

-- A new last argument changes the signature: replace the function (see 20261107000000 for why it is
-- written this way).
drop function public.record_agent_status(uuid, integer, text, jsonb, text, text, jsonb, integer, jsonb, text, text, jsonb, text);

create function public.record_agent_status(
  p_installation_id uuid,
  p_applied_version integer,
  p_state text,
  p_error jsonb,
  p_agent_version text,
  p_chart_version text,
  p_selfcheck jsonb,
  p_keep integer,
  p_hardware jsonb default null,
  p_chat_url text default null,
  p_mode text default null,
  p_pods jsonb default null,
  p_release_version text default null,
  p_usage jsonb default null
) returns boolean
language plpgsql set search_path = '' as $$
begin
  if p_keep is null or p_keep < 1 then
    raise exception 'The number of reports to keep must be at least 1.' using errcode = 'check_violation';
  end if;
  if p_usage is not null and jsonb_typeof(p_usage) <> 'array' then
    raise exception 'The usage must be a list.' using errcode = 'check_violation';
  end if;

  perform 1 from public.installations i where i.id = p_installation_id for no key update;
  if not found then
    raise exception 'Unknown installation.' using errcode = 'foreign_key_violation';
  end if;

  if p_applied_version is not null and not exists (
    select 1 from public.settings_versions v
    where v.installation_id = p_installation_id and v.version = p_applied_version
  ) then
    return false;
  end if;

  insert into public.status_reports (installation_id, applied_version, state, error, selfcheck)
    values (p_installation_id, p_applied_version, p_state, p_error, p_selfcheck);

  update public.installations
     set state = p_state,
         applied_version = p_applied_version,
         agent_version = p_agent_version,
         chart_version = p_chart_version,
         hardware = coalesce(p_hardware, hardware),
         chat_url = coalesce(p_chat_url, chat_url),
         mode = coalesce(p_mode, mode),
         pods = coalesce(p_pods, pods),
         release_version = coalesce(p_release_version, release_version),
         last_seen_at = now()
   where id = p_installation_id;

  -- Each entry replaces the row of its day, pod and model. A role the agent no longer knows (null)
  -- leaves the stored one alone.
  if p_usage is not null then
    insert into public.gateway_usage (installation_id, day, pod_id, model, role, requests, input_tokens, output_tokens)
      select p_installation_id, u.day, u.pod, u.model, u.role, u.requests, u.input_tokens, u.output_tokens
      from jsonb_to_recordset(p_usage) as u(
        day date, pod text, model text, role text, requests bigint, input_tokens bigint, output_tokens bigint)
    on conflict (installation_id, day, pod_id, model) do update
      set role = coalesce(excluded.role, public.gateway_usage.role),
          requests = excluded.requests,
          input_tokens = excluded.input_tokens,
          output_tokens = excluded.output_tokens,
          updated_at = now();
  end if;

  delete from public.status_reports r
   where r.installation_id = p_installation_id
     and r.id in (
       select o.id from public.status_reports o
       where o.installation_id = p_installation_id
       order by o.id desc
       offset p_keep
     );

  return true;
end $$;

revoke all on function public.record_agent_status(uuid, integer, text, jsonb, text, text, jsonb, integer, jsonb, text, text, jsonb, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.record_agent_status(uuid, integer, text, jsonb, text, text, jsonb, integer, jsonb, text, text, jsonb, text, jsonb)
  to service_role;
