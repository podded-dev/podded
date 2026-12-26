-- The agent reports where the chat app can be reached (Contract 2, `chat_url`), so the Overview
-- page's Open chat link follows the machine when its IP changes. The application only passes an
-- address of a local network (see lib/chat-address.ts); the check on the column
-- (installations_chat_url_check, 20261113000000) is the last line of defence.
--
-- Only the latest value is kept, with the installation. A report without it (an agent from before
-- this change, or a machine that could not find its address) leaves the stored value as it is.
--
-- A new last argument changes the signature: replace the function (see 20261107000000 for why it is
-- written this way).
drop function public.record_agent_status(uuid, integer, text, jsonb, text, text, jsonb, integer, jsonb);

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
  p_chat_url text default null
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

revoke all on function public.record_agent_status(uuid, integer, text, jsonb, text, text, jsonb, integer, jsonb, text)
  from public, anon, authenticated;
grant execute on function public.record_agent_status(uuid, integer, text, jsonb, text, text, jsonb, integer, jsonb, text)
  to service_role;
