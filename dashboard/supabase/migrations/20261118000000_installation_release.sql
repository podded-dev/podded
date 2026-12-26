-- Updating an installed machine (#179, ADR 9).
--
-- Two unrelated facts, both per installation:
--
--   release_version          the release package the machine runs, as its agent reports it
--                            (Contract 2, `release_version`). Null until an agent reports one.
--   target_release_*         the release a client chose for this machine in the dashboard. The
--                            agent reads it on its next poll (GET /api/agent/release), downloads
--                            that package, checks it against target_release_sha256 and runs its
--                            installer. Null until someone presses Update.
--
-- The checksum is stored, not looked up when the agent asks: it is what the dashboard offered at
-- the moment the client chose, so moving the dashboard's own PRIVATE_AI_RELEASE_* on to a newer
-- release never changes what a machine already mid-update was told to install. The agent runs
-- install.sh as root from the package, so a wrong checksum here is broken root code on a client's
-- machine: the checks below are the last line of defence for the shape, and the application only
-- ever copies these two values together from its own configuration (lib/server/release-target.ts).
--
-- Per installation, never fleet-wide: one machine moves first and is confirmed before the next.

alter table public.installations
  add column release_version text
    constraint installations_release_version_check
      check (release_version is null or char_length(release_version) between 1 and 50),
  add column target_release_version text
    constraint installations_target_release_version_check
      check (target_release_version is null
             or target_release_version ~ '^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z]+(\.[0-9A-Za-z]+)*)?$'),
  add column target_release_sha256 text
    constraint installations_target_release_sha256_check
      check (target_release_sha256 is null or target_release_sha256 ~ '^[0-9a-f]{64}$'),
  add column target_release_at timestamptz,
  -- A release is never named without the checksum it must match, in either direction.
  add constraint installations_target_release_complete
    check ((target_release_version is null) = (target_release_sha256 is null)
           and (target_release_version is null) = (target_release_at is null));

comment on column public.installations.release_version is
  'The release package the machine runs, as the agent reports it. Null until reported.';
comment on column public.installations.target_release_version is
  'The release a client chose for this machine. Null until someone pressed Update.';
comment on column public.installations.target_release_sha256 is
  'The checksum that release must have, as the dashboard offered it. Never null with a version.';
comment on column public.installations.target_release_at is
  'When the release was chosen. Never null with a version.';

-- A new last argument changes the signature: replace the function (see 20261107000000 for why it is
-- written this way).
drop function public.record_agent_status(uuid, integer, text, jsonb, text, text, jsonb, integer, jsonb, text, text, jsonb);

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
  p_release_version text default null
) returns boolean
language plpgsql set search_path = '' as $$
begin
  if p_keep is null or p_keep < 1 then
    raise exception 'The number of reports to keep must be at least 1.' using errcode = 'check_violation';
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

revoke all on function public.record_agent_status(uuid, integer, text, jsonb, text, text, jsonb, integer, jsonb, text, text, jsonb, text)
  from public, anon, authenticated;
grant execute on function public.record_agent_status(uuid, integer, text, jsonb, text, text, jsonb, integer, jsonb, text, text, jsonb, text)
  to service_role;
