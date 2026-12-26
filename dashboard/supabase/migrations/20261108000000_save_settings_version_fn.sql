-- A new settings version for an installation, numbered max + 1, saved on top of the version the
-- caller saw, in one transaction.
--
-- Atomic on purpose: the installation row is locked first (FOR NO KEY UPDATE, like
-- record_agent_status: saves wait for each other but do not block the foreign-key checks of inserts
-- into tables that point at the installation), so two simultaneous saves run one after the other and
-- never read the same latest version. Everything below sees the data as the lock left it:
--   * a save is stored only when p_base_version is the latest version (null means "none yet"). The
--     person edited from that version; if someone saved in between, the answer is 'conflict' and
--     nothing changes, so a newer version is never overwritten without being seen, and two identical
--     simultaneous saves cannot both be stored;
--   * settings equal to the latest version are 'unchanged' and not stored (jsonb equality: the order
--     of keys in an object does not matter, the order of a list does).
-- The primary key (installation_id, version) is the last line of defense: a duplicate would fail
-- loudly instead of overwriting.
--
-- Answers one row: out_status ('saved', 'conflict', 'unchanged' or 'not_found'), out_version (the new
-- version when saved, the latest one otherwise, null when there is none) and out_previous (the
-- settings of the latest version before this call, for the caller's audit entry; null when there was
-- none). 'not_found' means the installation does not exist or does not belong to p_org_id (the caller
-- has checked the user's role in that organization, so the installation must be one of its own).
-- Settings are stored as given: the caller validates them against the contract first. Service role only.

create function public.save_settings_version(
  p_installation_id uuid,
  p_org_id uuid,
  p_settings jsonb,
  p_created_by uuid,
  p_base_version integer
) returns table (out_status text, out_version integer, out_previous jsonb)
language plpgsql set search_path = '' as $$
declare
  v_latest integer;
  v_previous jsonb;
begin
  perform 1 from public.installations i
   where i.id = p_installation_id and i.org_id = p_org_id
     for no key update;
  if not found then
    return query select 'not_found'::text, null::integer, null::jsonb;
    return;
  end if;

  select v.version, v.settings into v_latest, v_previous
    from public.settings_versions v
   where v.installation_id = p_installation_id
   order by v.version desc
   limit 1;

  if coalesce(v_latest, 0) <> coalesce(p_base_version, 0) then
    return query select 'conflict'::text, v_latest, v_previous;
    return;
  end if;

  if v_previous = p_settings then
    return query select 'unchanged'::text, v_latest, v_previous;
    return;
  end if;

  insert into public.settings_versions (installation_id, version, settings, created_by)
    values (p_installation_id, coalesce(v_latest, 0) + 1, p_settings, p_created_by);

  return query select 'saved'::text, coalesce(v_latest, 0) + 1, v_previous;
end $$;

revoke all on function public.save_settings_version(uuid, uuid, jsonb, uuid, integer)
  from public, anon, authenticated;
grant execute on function public.save_settings_version(uuid, uuid, jsonb, uuid, integer)
  to service_role;
