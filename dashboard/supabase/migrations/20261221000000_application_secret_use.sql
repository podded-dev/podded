-- Which pods used which application secret, and when (#302, ADR 17 §8).
--
-- The agent reports, with each application secret the secret broker has, its use by pod since the
-- broker started counting (Contract 2, `secrets[].use`): counts, and when the value was last sent. The
-- installation's `secrets` keeps the latest report as it is. The broker counts from zero again when it
-- restarts, so the latest `last_used` per installation, secret and pod is kept here, and only ever moves
-- forward: when a secret was last used, and by which pods, survives a restart of the broker or the
-- machine. Names, pod ids and times only. The broker's log lines on the machine are the full record.

create table public.application_secret_use (
  installation_id uuid not null references public.installations (id) on delete cascade,
  -- The application secret's name (Contract 1), as the settings and sealed_secrets name it.
  name text not null check (name ~ '^[A-Za-z_][A-Za-z0-9_]{0,63}$'),
  pod_id text not null check (pod_id ~ '^[a-z]([a-z0-9-]{0,38}[a-z0-9])?$'),
  last_used timestamptz not null,
  primary key (installation_id, name, pod_id)
);

comment on table public.application_secret_use is
  'When each pod last had an application secret sent by the secret broker, as the agent reported it. No content.';

-- Browser roles read what their organization's members may see; nothing is written by them. A removed
-- secret's last uses stay, for an auditor: they go only with the installation.
grant select, insert, update on public.application_secret_use to service_role;
grant select on public.application_secret_use to authenticated;
alter table public.application_secret_use enable row level security;
create policy "members read their installations' application secret use" on public.application_secret_use
  for select to authenticated using (public.is_installation_member(installation_id));

-- ---------------------------------------------------------------- record_agent_status
-- Keeps each reported last use. Same arguments as in 20261218000000_sealed_secrets.sql: replaced in
-- place, with its grants.
create or replace function public.record_agent_status(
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
  p_secrets jsonb default null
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

