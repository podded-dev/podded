-- The machine keys of each workspace installation (#286, ADR 16).
--
-- The agent makes an age key pair on the machine the first time it runs and reports its public half
-- (the recipient) and that key's fingerprint in its status reports (Contract 2, `machine_key`). The
-- private half never leaves the machine, so nothing here could open what is sealed to a key: a copy
-- of this table is public keys, fingerprints, times and user ids.
--
-- What the machine reports is not trusted on its own: anyone holding the agent key could report a key
-- of their own. So every distinct key an installation reports gets its own row, and stays there until
-- an owner or admin decides about it, after comparing its fingerprint with the one the machine prints:
--   pending     confirmed_at and dismissed_at null: reported, nobody has decided yet;
--   confirmed   confirmed_at set, superseded_at null: the one key secrets are sealed to (at most one);
--   superseded  confirmed once, then another key was confirmed in its place;
--   dismissed   "not this machine's key": never used, never confirmed later.
-- A pending key stays pending whatever the machine reports next: with a stolen agent key, two machines
-- report one after the other, and the key that came second must not vanish when the first comes back.
--
-- Written by the service role only: the keys and when they were reported by record_agent_status, the
-- decisions by confirm_machine_key and dismiss_machine_key. Members read their installations' rows.

create table public.machine_keys (
  installation_id uuid not null references public.installations (id) on delete cascade,
  recipient text not null
    constraint machine_keys_recipient_check check (recipient ~ '^age1[02-9ac-hj-np-z]{58}$'),
  fingerprint text not null
    constraint machine_keys_fingerprint_check check (fingerprint ~ '^[0-9a-f]{4}( [0-9a-f]{4}){7}$'),
  -- When the machine first reported this key, and when it last did.
  reported_at timestamptz not null default now(),
  last_reported_at timestamptz not null default now(),
  -- Who confirmed it and when; when another key was confirmed in its place. The person is null once
  -- their account is deleted: the decision stands, its author is unknown.
  confirmed_at timestamptz,
  confirmed_by uuid references auth.users (id) on delete set null,
  superseded_at timestamptz,
  -- Who dismissed it as not this machine's key, and when.
  dismissed_at timestamptz,
  dismissed_by uuid references auth.users (id) on delete set null,
  primary key (installation_id, recipient),
  constraint machine_keys_decided_once_check check (confirmed_at is null or dismissed_at is null),
  constraint machine_keys_superseded_check check (superseded_at is null or confirmed_at is not null),
  constraint machine_keys_confirmed_by_check check (confirmed_by is null or confirmed_at is not null),
  constraint machine_keys_dismissed_by_check check (dismissed_by is null or dismissed_at is not null)
);
-- At most one confirmed key per installation: the one secrets are sealed to.
create unique index machine_keys_one_confirmed_idx on public.machine_keys (installation_id)
  where confirmed_at is not null and superseded_at is null;
create index machine_keys_confirmed_by_idx on public.machine_keys (confirmed_by);
create index machine_keys_dismissed_by_idx on public.machine_keys (dismissed_by);

comment on table public.machine_keys is
  'The public halves of the machine keys each installation reported, and what an owner or admin decided about each. Never a private key.';

-- Browser roles read what their organization's members may see; nothing is written by them.
grant select on public.machine_keys to authenticated;
alter table public.machine_keys enable row level security;
create policy "members read their installations' machine keys" on public.machine_keys
  for select to authenticated using (public.is_installation_member(installation_id));

-- ---------------------------------------------------------------- record_agent_status
-- Gains `p_machine_key`: {recipient, fingerprint}, the key the agent reports (the route checked that
-- the fingerprint is the recipient's). A key the installation already has only gets a new
-- last_reported_at, whatever was decided about it. A new one is stored as pending, with one audit entry
-- whose actor is the machine (no user): one per new key, never one per report, since with a stolen
-- agent key two machines report every 30 to 60 seconds each. New keys stop being stored, and logged,
-- while the installation has 20 pending ones: a stolen agent key could otherwise fill the table and the
-- log with made-up keys. The report itself is still accepted. The installation row is locked at the
-- start, so the reports of one installation are recorded one at a time. Null (an agent from before
-- #286, or a chat installation) leaves the keys as they are.
-- A new last argument changes the signature: replace the function (see 20261107000000).
drop function public.record_agent_status(uuid, integer, text, jsonb, text, text, jsonb, integer, jsonb, text, text, jsonb, text, jsonb, jsonb, jsonb);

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
  p_machine_key jsonb default null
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

revoke all on function public.record_agent_status(uuid, integer, text, jsonb, text, text, jsonb, integer, jsonb, text, text, jsonb, text, jsonb, jsonb, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.record_agent_status(uuid, integer, text, jsonb, text, text, jsonb, integer, jsonb, text, text, jsonb, text, jsonb, jsonb, jsonb, jsonb)
  to service_role;

-- ---------------------------------------------------------------- confirm_machine_key
-- Confirmation (owner or admin, checked by the caller): a pending key of the installation becomes its
-- confirmed key, with who and when, and the key confirmed before is superseded. Not only the latest
-- key reported: the person compares the fingerprint with what the machine prints. Returns whether a
-- key was confirmed: false for a key the installation does not have, or one already decided on.
create function public.confirm_machine_key(p_installation_id uuid, p_recipient text, p_user_id uuid)
returns boolean
language plpgsql set search_path = '' as $$
begin
  -- One decision at a time per installation, and none while one of its reports is being recorded.
  perform 1 from public.installations i where i.id = p_installation_id for no key update;
  if not exists (
    select 1 from public.machine_keys k
    where k.installation_id = p_installation_id and k.recipient = p_recipient
      and k.confirmed_at is null and k.dismissed_at is null
  ) then
    return false;
  end if;

  update public.machine_keys k
     set superseded_at = now()
   where k.installation_id = p_installation_id and k.confirmed_at is not null and k.superseded_at is null;
  update public.machine_keys k
     set confirmed_at = now(), confirmed_by = p_user_id
   where k.installation_id = p_installation_id and k.recipient = p_recipient;
  return true;
end $$;

revoke all on function public.confirm_machine_key(uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.confirm_machine_key(uuid, text, uuid) to service_role;

-- ---------------------------------------------------------------- dismiss_machine_key
-- Dismissal (owner or admin, checked by the caller): a pending key is not this machine's key. It is
-- never used and can never be confirmed; the machine reporting it again changes nothing. Returns
-- whether a key was dismissed: false for a key the installation does not have, or one already decided
-- on.
create function public.dismiss_machine_key(p_installation_id uuid, p_recipient text, p_user_id uuid)
returns boolean
language plpgsql set search_path = '' as $$
begin
  perform 1 from public.installations i where i.id = p_installation_id for no key update;
  update public.machine_keys k
     set dismissed_at = now(), dismissed_by = p_user_id
   where k.installation_id = p_installation_id and k.recipient = p_recipient
     and k.confirmed_at is null and k.dismissed_at is null;
  return found;
end $$;

revoke all on function public.dismiss_machine_key(uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.dismiss_machine_key(uuid, text, uuid) to service_role;
