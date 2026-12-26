-- An agent's status report, in one transaction: store the report, update what the installation
-- shows (state, applied version, versions, last seen), and keep only the newest reports.
--
-- Atomic on purpose:
--   * the version check and the writes see the same data, so a report never lands for a version
--     that is not there;
--   * the installation row is locked first (FOR NO KEY UPDATE: reports wait for each other but do not
--     block the foreign-key checks of inserts into tables that point at the installation, such as a
--     settings save), so two reports for one installation run one after the other: each prunes after the other's insert, and the table never keeps more than the limit
--     (without the lock, two simultaneous prunes could each leave the other's newest row alone);
--   * a report is either fully recorded or not at all.
--
-- Returns false, and changes nothing, when applied_version names a settings version this
-- installation does not have (including one that belongs to another installation). The kept count
-- is an argument, so the application owns the number; it must be at least 1.
-- Service role only, like the other agent functions.

create function public.record_agent_status(
  p_installation_id uuid,
  p_applied_version integer,
  p_state text,
  p_error jsonb,
  p_agent_version text,
  p_chart_version text,
  p_selfcheck jsonb,
  p_keep integer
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
         last_seen_at = now()
   where id = p_installation_id;

  -- Newest first by id (it only grows), skip the ones to keep, delete the rest.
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

revoke all on function public.record_agent_status(uuid, integer, text, jsonb, text, text, jsonb, integer)
  from public, anon, authenticated;
grant execute on function public.record_agent_status(uuid, integer, text, jsonb, text, text, jsonb, integer)
  to service_role;
