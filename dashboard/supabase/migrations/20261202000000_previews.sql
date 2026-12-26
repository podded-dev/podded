-- Previews of pull requests (#245, docs/specs/previews.md §4.2, §4.4, §5.4, §8.1): the webhook's
-- deliveries, one row per pull request an installation previews, and what the agent reports of them.
--
-- Only the fields of §4.2 are kept from GitHub: the repository, number, title, head branch, head
-- commit, state and timestamps of a pull request. Never its description, comments, author, diff or
-- file names.

-- ---------------------------------------------------------------- github_deliveries
-- One row per webhook delivery (X-GitHub-Delivery), so a redelivery does nothing. `payload` holds the
-- fields extracted from the event (never the event itself) until it is processed, then null. The
-- sweep retries deliveries whose processing failed, and deletes those older than 7 days.
create table public.github_deliveries (
  delivery_id text primary key check (char_length(delivery_id) between 1 and 100),
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  failed_attempts integer not null default 0 check (failed_attempts >= 0),
  payload jsonb
);
create index github_deliveries_received_at_idx on public.github_deliveries (received_at);

comment on table public.github_deliveries is
  'GitHub webhook deliveries, for dedupe and retries. Extracted fields only, until processed.';

-- ---------------------------------------------------------------- previews
create table public.previews (
  id text primary key check (id ~ '^pv[a-z0-9]{10}$'),
  installation_id uuid not null references public.installations (id) on delete cascade,
  -- The GitHub installation the events come from. Disconnecting or uninstalling removes its previews.
  github_installation_id uuid references public.github_installations (id) on delete cascade,
  repo_url text not null check (char_length(repo_url) between 1 and 200),
  pr_number integer not null check (pr_number > 0),
  pr_title text not null check (char_length(pr_title) <= 300),
  head_branch text not null check (char_length(head_branch) <= 255),
  head_sha text not null check (head_sha ~ '^[0-9a-f]{40}$'),
  -- Kept, so a pull request's link never changes.
  hostname text not null check (char_length(hostname) between 1 and 253),
  generation integer not null default 1 check (generation >= 1),
  pr_state text not null check (pr_state in ('open', 'draft', 'closed')),
  stopped_by_user boolean not null default false,
  opened_at timestamptz not null,
  last_push_at timestamptz not null,
  closed_at timestamptz,
  -- The pull request's updated_at in the newest event applied: an older event, delivered late or
  -- retried by the sweep, never undoes a newer one.
  pr_updated_at timestamptz not null,
  -- For GitHub Deployments (#244).
  github_deployment_id bigint,
  github_status_posted text,
  -- What the agent last reported (Contract 2, `previews` in the status report). Fixed words and
  -- numbers only: nothing from inside a preview.
  agent_state text check (agent_state in ('starting', 'running', 'failed')),
  agent_reason text check (agent_reason in ('no_config', 'invalid_config', 'clone_failed',
    'not_in_role', 'tool_missing', 'setup_failed', 'start_failed', 'healthcheck_failed',
    'out_of_memory', 'no_capacity', 'tunnel_missing', 'unknown')),
  agent_step integer check (agent_step between 1 and 20),
  agent_generation integer check (agent_generation >= 1),
  agent_config jsonb,
  agent_updated_at timestamptz,
  unique (installation_id, repo_url, pr_number),
  unique (installation_id, hostname)
);
create index previews_github_installation_id_idx on public.previews (github_installation_id);

comment on table public.previews is
  'One row per pull request an installation previews. Pull request metadata only (spec §4.2).';

revoke all on public.github_deliveries, public.previews from anon, authenticated;
grant select, insert, update, delete on public.github_deliveries, public.previews to service_role;
-- Members see their installations' previews; only the service role writes.
grant select on public.previews to authenticated;

alter table public.github_deliveries enable row level security;
alter table public.previews enable row level security;

create policy "members read their installations' previews" on public.previews
  for select to authenticated using (public.is_installation_member(installation_id));

-- github_deliveries: RLS on, no policy, no grant to browser roles.

-- ---------------------------------------------------------------- upsert_preview
-- An open, ready pull request seen in an event: its row, created or brought up to date, in one
-- statement so two deliveries for the same pull request cannot both create it.
--
-- A new head commit is a push: `generation + 1`, a new push time, and a stop by a user ends. A pull
-- request that was closed or a draft is wanted again: `generation + 1` too. Anything else (a
-- redelivery, an edited title) keeps the generation. An event older than the newest one applied
-- (GitHub does not keep delivery order, and the sweep retries late) changes nothing and returns no row. The id and hostname given are used only for a
-- new row: a pull request's link never changes. A hostname another pull request of the installation
-- already has raises unique_violation, and the caller tries another.
create function public.upsert_preview(
  p_id text,
  p_installation_id uuid,
  p_github_installation_id uuid,
  p_repo_url text,
  p_pr_number integer,
  p_pr_title text,
  p_head_branch text,
  p_head_sha text,
  p_hostname text,
  p_opened_at timestamptz,
  p_pushed_at timestamptz,
  p_updated_at timestamptz
) returns table (id text, generation integer)
language sql set search_path = '' as $$
  insert into public.previews as p (id, installation_id, github_installation_id, repo_url, pr_number,
    pr_title, head_branch, head_sha, hostname, pr_state, opened_at, last_push_at, pr_updated_at)
  values (p_id, p_installation_id, p_github_installation_id, p_repo_url, p_pr_number, p_pr_title,
    p_head_branch, p_head_sha, p_hostname, 'open', p_opened_at, p_pushed_at, p_updated_at)
  on conflict (installation_id, repo_url, pr_number) do update set
    github_installation_id = excluded.github_installation_id,
    pr_title = excluded.pr_title,
    head_branch = excluded.head_branch,
    head_sha = excluded.head_sha,
    generation = case when p.head_sha <> excluded.head_sha or p.pr_state <> 'open'
                      then p.generation + 1 else p.generation end,
    last_push_at = case when p.head_sha <> excluded.head_sha or p.pr_state <> 'open'
                        then excluded.last_push_at else p.last_push_at end,
    stopped_by_user = case when p.head_sha <> excluded.head_sha then false else p.stopped_by_user end,
    pr_state = 'open',
    closed_at = null,
    pr_updated_at = excluded.pr_updated_at
  where p.pr_updated_at <= excluded.pr_updated_at
  returning p.id, p.generation
$$;

revoke all on function public.upsert_preview(text, uuid, uuid, text, integer, text, text, text, text, timestamptz, timestamptz, timestamptz)
  from public, anon, authenticated;
grant execute on function public.upsert_preview(text, uuid, uuid, text, integer, text, text, text, text, timestamptz, timestamptz, timestamptz)
  to service_role;

-- ---------------------------------------------------------------- fail_github_delivery
-- Counts a failed attempt at processing a delivery, in one statement: the webhook's own attempt and
-- the sweep's retry can fail at the same time.
create function public.fail_github_delivery(p_delivery_id text) returns void
language sql set search_path = '' as $$
  update public.github_deliveries set failed_attempts = failed_attempts + 1
   where delivery_id = p_delivery_id
$$;

revoke all on function public.fail_github_delivery(text) from public, anon, authenticated;
grant execute on function public.fail_github_delivery(text) to service_role;

-- ---------------------------------------------------------------- record_agent_status
-- Gains `p_previews`: the previews the agent knows and how each is. A listed preview of this
-- installation takes the reported state; one no longer listed is no longer run, so its state is
-- cleared. Null (an agent from before previews) leaves them as they are.
-- A new last argument changes the signature: replace the function (see 20261107000000).
drop function public.record_agent_status(uuid, integer, text, jsonb, text, text, jsonb, integer, jsonb, text, text, jsonb, text, jsonb);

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
  p_usage jsonb default null,
  p_previews jsonb default null
) returns boolean
language plpgsql set search_path = '' as $$
begin
  if p_keep is null or p_keep < 1 then
    raise exception 'The number of reports to keep must be at least 1.' using errcode = 'check_violation';
  end if;
  if p_usage is not null and jsonb_typeof(p_usage) <> 'array' then
    raise exception 'The usage must be a list.' using errcode = 'check_violation';
  end if;
  if p_previews is not null and jsonb_typeof(p_previews) <> 'array' then
    raise exception 'The previews must be a list.' using errcode = 'check_violation';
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

  -- Only this installation's previews: an id of another one is ignored.
  if p_previews is not null then
    update public.previews p
       set agent_state = null, agent_reason = null, agent_step = null, agent_generation = null,
           agent_config = null, agent_updated_at = now()
     where p.installation_id = p_installation_id
       and p.agent_state is not null
       and not exists (select 1 from jsonb_array_elements(p_previews) e where e ->> 'id' = p.id);

    update public.previews p
       set agent_state = e.state, agent_reason = e.reason, agent_step = e.step,
           agent_generation = e.generation, agent_config = e.config, agent_updated_at = now()
      from jsonb_to_recordset(p_previews) as e(
        id text, generation integer, state text, reason text, step integer, config jsonb)
     where p.id = e.id and p.installation_id = p_installation_id;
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

revoke all on function public.record_agent_status(uuid, integer, text, jsonb, text, text, jsonb, integer, jsonb, text, text, jsonb, text, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.record_agent_status(uuid, integer, text, jsonb, text, text, jsonb, integer, jsonb, text, text, jsonb, text, jsonb, jsonb)
  to service_role;
