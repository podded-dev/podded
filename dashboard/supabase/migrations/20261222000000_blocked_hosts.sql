-- Blocked hosts (#315): a blocked attempt is a request.
--
-- The agent reports the hosts the egress proxy refused each pod over the last 7 days (Contract 2,
-- `blocked`): pod ids, host names, counts and times, never a path or an address. Each report carries the
-- whole window, so the installation keeps the latest list as it is, like its pods. The Roles page shows
-- them per role, for an owner or admin to allow the host for the role through the usual settings review,
-- or to dismiss it: hidden for that role until it is blocked again, after the time it was dismissed
-- through, and under its new name when the role is renamed. Nothing here allows anything.

alter table public.installations
  add column blocked_hosts jsonb
    constraint installations_blocked_hosts_check check (blocked_hosts is null or jsonb_typeof(blocked_hosts) = 'array');

comment on column public.installations.blocked_hosts is
  'The hosts the egress proxy refused each pod, as the agent last reported them (workspace mode). Null until reported.';

create table public.blocked_host_dismissals (
  installation_id uuid not null references public.installations (id) on delete cascade,
  -- The role's alias (Contract 1) and the host, by the egressHosts rule.
  role text not null check (role ~ '^[a-z0-9][a-z0-9.-]{0,39}$'),
  host text not null check (
    char_length(host) <= 253
    and host ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$'),
  -- The last time the page showed when it was dismissed: refused after that, it shows again.
  dismissed_through timestamptz not null,
  dismissed_at timestamptz not null default now(),
  -- Null once the person's account is deleted: the dismissal stands, its author is unknown.
  dismissed_by uuid references auth.users (id) on delete set null,
  primary key (installation_id, role, host)
);
create index blocked_host_dismissals_dismissed_by_idx on public.blocked_host_dismissals (dismissed_by);

comment on table public.blocked_host_dismissals is
  'Blocked hosts an owner or admin dismissed for a role, until the host is blocked again.';

-- Browser roles read what their organization's members may see; nothing is written by them.
grant select, insert, update, delete on public.blocked_host_dismissals to service_role;
grant select on public.blocked_host_dismissals to authenticated;
alter table public.blocked_host_dismissals enable row level security;
create policy "members read their installations' blocked host dismissals" on public.blocked_host_dismissals
  for select to authenticated using (public.is_installation_member(installation_id));

-- ---------------------------------------------------------------- dismiss_blocked_host
-- Dismissal (owner or admin, checked by the caller): `p_host` is hidden for `p_role` until it is
-- refused after `p_through`. Only ever moves forward, so a page showing an older time changes nothing.
create function public.dismiss_blocked_host(
  p_installation_id uuid,
  p_role text,
  p_host text,
  p_through timestamptz,
  p_user_id uuid
) returns void
language plpgsql set search_path = '' as $$
begin
  insert into public.blocked_host_dismissals (installation_id, role, host, dismissed_through, dismissed_by)
    values (p_installation_id, p_role, p_host, p_through, p_user_id)
  on conflict (installation_id, role, host) do update
    set dismissed_through = excluded.dismissed_through,
        dismissed_at = now(),
        dismissed_by = excluded.dismissed_by
    where public.blocked_host_dismissals.dismissed_through < excluded.dismissed_through;
end $$;

revoke all on function public.dismiss_blocked_host(uuid, text, text, timestamptz, uuid) from public, anon, authenticated;
grant execute on function public.dismiss_blocked_host(uuid, text, text, timestamptz, uuid) to service_role;

-- ---------------------------------------------------------------- rename_blocked_host_dismissals
-- A role renamed in a saved version (owner or admin, checked by the caller) keeps the hosts dismissed
-- for it. Where the new name already had one for a host, the later time is kept.
create function public.rename_blocked_host_dismissals(p_installation_id uuid, p_from text, p_to text)
returns void
language plpgsql set search_path = '' as $$
begin
  insert into public.blocked_host_dismissals (installation_id, role, host, dismissed_through, dismissed_at, dismissed_by)
    select d.installation_id, p_to, d.host, d.dismissed_through, d.dismissed_at, d.dismissed_by
      from public.blocked_host_dismissals d
     where d.installation_id = p_installation_id and d.role = p_from
  on conflict (installation_id, role, host) do update
    set dismissed_through = excluded.dismissed_through,
        dismissed_at = excluded.dismissed_at,
        dismissed_by = excluded.dismissed_by
    where public.blocked_host_dismissals.dismissed_through < excluded.dismissed_through;
  delete from public.blocked_host_dismissals d
   where d.installation_id = p_installation_id and d.role = p_from;
end $$;

revoke all on function public.rename_blocked_host_dismissals(uuid, text, text) from public, anon, authenticated;
grant execute on function public.rename_blocked_host_dismissals(uuid, text, text) to service_role;

-- ---------------------------------------------------------------- record_agent_status
-- Gains `p_blocked`: the list replaces the stored one; null leaves it. A new last argument
-- changes the signature: replace the function (see 20261107000000 for why it is written this way).
drop function public.record_agent_status(uuid, integer, text, jsonb, text, text, jsonb, integer, jsonb, text, text, jsonb, text, jsonb, jsonb, jsonb, jsonb, jsonb);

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
  p_previews jsonb default null,
  p_repos jsonb default null,
  p_machine_key jsonb default null,
  p_secrets jsonb default null,
  p_blocked jsonb default null
) returns boolean
language plpgsql set search_path = '' as $$
begin
  if p_keep is null or p_keep < 1 then
    raise exception 'The number of reports to keep must be at least 1.' using errcode = 'check_violation';
  end if;
  if p_usage is not null and jsonb_typeof(p_usage) <> 'array' then
    raise exception 'The usage must be a list.' using errcode = 'check_violation';
  end if;
  if p_repos is not null and jsonb_typeof(p_repos) <> 'array' then
    raise exception 'The repositories must be a list.' using errcode = 'check_violation';
  end if;
  if p_previews is not null and jsonb_typeof(p_previews) <> 'array' then
    raise exception 'The previews must be a list.' using errcode = 'check_violation';
  end if;
  if p_machine_key is not null and jsonb_typeof(p_machine_key) <> 'object' then
    raise exception 'The machine key must be an object.' using errcode = 'check_violation';
  end if;
  if p_secrets is not null and jsonb_typeof(p_secrets) <> 'array' then
    raise exception 'The secrets must be a list.' using errcode = 'check_violation';
  end if;
  if p_blocked is not null and jsonb_typeof(p_blocked) <> 'array' then
    raise exception 'The blocked hosts must be a list.' using errcode = 'check_violation';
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
         repos = coalesce(p_repos, repos),
         secrets = coalesce(p_secrets, secrets),
         secrets_reported_at = case when p_secrets is null then secrets_reported_at else now() end,
         blocked_hosts = coalesce(p_blocked, blocked_hosts),
         last_seen_at = now()
   where id = p_installation_id;

  -- What was decided about a key is an owner's or admin's word, never the machine's: not touched here.
  if p_machine_key is not null then
    update public.machine_keys k
       set last_reported_at = now()
     where k.installation_id = p_installation_id and k.recipient = p_machine_key ->> 'recipient';
    if not found and (
      select count(*) from public.machine_keys k
      where k.installation_id = p_installation_id and k.confirmed_at is null and k.dismissed_at is null
    ) < 20 then
      insert into public.machine_keys (installation_id, recipient, fingerprint)
        values (p_installation_id, p_machine_key ->> 'recipient', p_machine_key ->> 'fingerprint');
      insert into public.audit_log (org_id, actor_user_id, action, details)
        select i.org_id, null, 'machine_key.reported',
               jsonb_build_object('installation_id', i.id, 'name', i.name,
                                  'fingerprint', p_machine_key ->> 'fingerprint')
          from public.installations i
         where i.id = p_installation_id;
    end if;
  end if;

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

  -- Each application secret's last use by pod (#302): the latest time kept, never an older one, so a
  -- broker that restarted and counts from zero again loses nothing. A pod that never had the value sent
  -- (its placeholder only refused) has no last use.
  if p_secrets is not null then
    insert into public.application_secret_use (installation_id, name, pod_id, last_used)
      select p_installation_id, s ->> 'name', u ->> 'pod', max((u ->> 'last_used')::timestamptz)
        from jsonb_array_elements(p_secrets) s
       cross join jsonb_array_elements(case jsonb_typeof(s -> 'use' -> 'pods')
                                         when 'array' then s -> 'use' -> 'pods' else '[]' end) u
       where s ->> 'kind' = 'application_secret' and u ->> 'last_used' is not null
       group by s ->> 'name', u ->> 'pod'
    on conflict (installation_id, name, pod_id) do update
      set last_used = greatest(public.application_secret_use.last_used, excluded.last_used);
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

revoke all on function public.record_agent_status(uuid, integer, text, jsonb, text, text, jsonb, integer, jsonb, text, text, jsonb, text, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.record_agent_status(uuid, integer, text, jsonb, text, text, jsonb, integer, jsonb, text, text, jsonb, text, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb)
  to service_role;
