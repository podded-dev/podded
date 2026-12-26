-- Secrets sealed in an administrator's browser to the machine key (#287, ADR 16).
--
-- The browser encrypts a small envelope {v, installation, kind, name, destination, value, version}
-- with age to the installation's confirmed machine key, so only the machine can open it. What reaches
-- the dashboard, and what is stored here, is the ciphertext and what the page shows about it: the
-- kind and name, the fingerprint of the key it was sealed to, the destination and the version, who
-- saved it and when. Never the value: a copy of this table, its backups and the dashboard's
-- environment together open nothing.
--
-- The version is sealed inside the envelope, so the machine can refuse an older one: the dashboard
-- gives the browser the stored version, the browser seals that plus one, and save_sealed_secret stores
-- it only if it is exactly that (two admins saving at once: the second is refused). A removed secret
-- keeps its row and its version, without its ciphertext, so the next one is sealed at the next version:
-- the counter is never reset, and the machine, which keeps the highest version it applied, never
-- refuses a key saved after a removal.
--
-- Written by the service role only, through the two functions below. Members read their installations'
-- rows, every column but the ciphertext, which only the machine has a use for.

create table public.sealed_secrets (
  installation_id uuid not null references public.installations (id) on delete cascade,
  -- What the secret is for. Kinds are added as they are sealed (#283: application secrets).
  kind text not null constraint sealed_secrets_kind_check check (kind in ('provider_key')),
  -- Tells two secrets of one kind apart: the model gateway's provider key is `gateway`.
  name text not null constraint sealed_secrets_name_check check (name ~ '^[A-Za-z_][A-Za-z0-9_-]{0,63}$'),
  version integer not null constraint sealed_secrets_version_check check (version >= 1),
  -- age's ASCII armor; null once removed.
  ciphertext text
    constraint sealed_secrets_ciphertext_check check (
      char_length(ciphertext) <= 16384
      and ciphertext ~ '^-----BEGIN AGE ENCRYPTED FILE-----\n(?:[A-Za-z0-9+/]{64}\n)*(?:[A-Za-z0-9+/]{4}){0,15}(?:[A-Za-z0-9+/]{4}|[A-Za-z0-9+/]{3}=|[A-Za-z0-9+/]{2}==)\n-----END AGE ENCRYPTED FILE-----\n$'),
  -- The fingerprint of the machine key it was sealed to: a later confirmed key cannot open it.
  fingerprint text not null
    constraint sealed_secrets_fingerprint_check check (fingerprint ~ '^[0-9a-f]{4}( [0-9a-f]{4}){7}$'),
  -- Where the machine may send it, as sealed: the host of the gateway's address for the provider key.
  destination text not null
    constraint sealed_secrets_destination_check check (
      char_length(destination) <= 253
      and destination ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$'),
  -- Who saved the current version and when; who removed it and when. A person is null once their
  -- account is deleted.
  saved_at timestamptz not null default now(),
  saved_by uuid references auth.users (id) on delete set null,
  removed_at timestamptz,
  removed_by uuid references auth.users (id) on delete set null,
  primary key (installation_id, kind, name),
  constraint sealed_secrets_removed_check check ((ciphertext is null) = (removed_at is not null)),
  constraint sealed_secrets_removed_by_check check (removed_by is null or removed_at is not null)
);
create index sealed_secrets_saved_by_idx on public.sealed_secrets (saved_by);
create index sealed_secrets_removed_by_idx on public.sealed_secrets (removed_by);

comment on table public.sealed_secrets is
  'Secrets sealed in the browser to the installation''s machine key: ciphertext and what the page shows, never a value.';

grant select, insert, update, delete on public.sealed_secrets to service_role;
-- Members read what the page shows, column by column: never the ciphertext.
grant select (installation_id, kind, name, version, fingerprint, destination, saved_at, saved_by,
              removed_at, removed_by)
  on public.sealed_secrets to authenticated;
alter table public.sealed_secrets enable row level security;
create policy "members read their installations' sealed secrets" on public.sealed_secrets
  for select to authenticated using (public.is_installation_member(installation_id));

-- What the agent last reported it did with each sealed secret (Contract 2, `secrets`): kinds, names,
-- versions and words from a fixed list, never a value. Null until an agent from #287 on reports.
alter table public.installations
  add column secrets jsonb,
  add column secrets_reported_at timestamptz;

-- ---------------------------------------------------------------- record_agent_status
-- Gains `p_secrets`: the list the agent reports, replacing the stored one, with when. Null (an agent
-- from before #287, or one that has not read its secrets yet) leaves both as they are.
-- A new last argument changes the signature: replace the function (see 20261107000000).
drop function public.record_agent_status(uuid, integer, text, jsonb, text, text, jsonb, integer, jsonb, text, text, jsonb, text, jsonb, jsonb, jsonb, jsonb);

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

revoke all on function public.record_agent_status(uuid, integer, text, jsonb, text, text, jsonb, integer, jsonb, text, text, jsonb, text, jsonb, jsonb, jsonb, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.record_agent_status(uuid, integer, text, jsonb, text, text, jsonb, integer, jsonb, text, text, jsonb, text, jsonb, jsonb, jsonb, jsonb, jsonb)
  to service_role;

-- ---------------------------------------------------------------- save_sealed_secret
-- Stores a secret the browser sealed (owner or admin, checked by the caller), and says why not:
--   saved        stored, replacing the one before (and a removal);
--   changed      the version is not the stored one plus one (1 for the first): someone saved meanwhile;
--   key_changed  it is not sealed to the installation's confirmed machine key;
--   key_pending  a machine key waits for a decision: nothing is sealed until an admin makes it.
-- The installation row is locked first, as confirm_machine_key and dismiss_machine_key do, so the
-- confirmed key cannot change between the check and the write.
create function public.save_sealed_secret(
  p_installation_id uuid,
  p_kind text,
  p_name text,
  p_version integer,
  p_ciphertext text,
  p_fingerprint text,
  p_destination text,
  p_user_id uuid
) returns text
language plpgsql set search_path = '' as $$
declare
  stored integer;
begin
  perform 1 from public.installations i where i.id = p_installation_id for no key update;
  if not found then
    raise exception 'Unknown installation.' using errcode = 'foreign_key_violation';
  end if;
  if exists (
    select 1 from public.machine_keys k
    where k.installation_id = p_installation_id and k.confirmed_at is null and k.dismissed_at is null
  ) then
    return 'key_pending';
  end if;
  if not exists (
    select 1 from public.machine_keys k
    where k.installation_id = p_installation_id and k.fingerprint = p_fingerprint
      and k.confirmed_at is not null and k.superseded_at is null
  ) then
    return 'key_changed';
  end if;

  select s.version into stored from public.sealed_secrets s
   where s.installation_id = p_installation_id and s.kind = p_kind and s.name = p_name;
  if p_version is distinct from coalesce(stored, 0) + 1 then
    return 'changed';
  end if;

  insert into public.sealed_secrets
      (installation_id, kind, name, version, ciphertext, fingerprint, destination, saved_by)
    values (p_installation_id, p_kind, p_name, p_version, p_ciphertext, p_fingerprint, p_destination, p_user_id)
  on conflict (installation_id, kind, name) do update
    set version = excluded.version, ciphertext = excluded.ciphertext, fingerprint = excluded.fingerprint,
        destination = excluded.destination, saved_at = now(), saved_by = excluded.saved_by,
        removed_at = null, removed_by = null;
  return 'saved';
end $$;

revoke all on function public.save_sealed_secret(uuid, text, text, integer, text, text, text, uuid)
  from public, anon, authenticated;
grant execute on function public.save_sealed_secret(uuid, text, text, integer, text, text, text, uuid)
  to service_role;

-- ---------------------------------------------------------------- remove_sealed_secret
-- Removal (owner or admin, checked by the caller): the ciphertext goes, the version stays, so a removed
-- key cannot be served back and the next one continues the versions. The machine takes the key off at
-- its next poll. Returns whether a secret was removed: false when there was none, or it was removed
-- already.
create function public.remove_sealed_secret(p_installation_id uuid, p_kind text, p_name text, p_user_id uuid)
returns boolean
language plpgsql set search_path = '' as $$
begin
  perform 1 from public.installations i where i.id = p_installation_id for no key update;
  update public.sealed_secrets s
     set ciphertext = null, removed_at = now(), removed_by = p_user_id
   where s.installation_id = p_installation_id and s.kind = p_kind and s.name = p_name
     and s.ciphertext is not null;
  return found;
end $$;

revoke all on function public.remove_sealed_secret(uuid, text, text, uuid) from public, anon, authenticated;
grant execute on function public.remove_sealed_secret(uuid, text, text, uuid) to service_role;
