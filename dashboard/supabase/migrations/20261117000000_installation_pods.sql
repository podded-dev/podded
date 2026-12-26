-- The pods of a workspace installation as its agent last reported them (Contract 2, `pods`): each
-- pod's id, state, failure reason, and how to reach it over SSH (ADR 7: the machine's address, the
-- pod's node port and its host key's fingerprint). The dashboard shows them; it never connects.
--
-- Only the latest list is kept, with the installation. A report without it (an older agent, or an
-- error that stops every pod) leaves the stored list as it is; an empty list means no pod. The
-- application only passes an SSH host of a local network (see lib/server/agent-status.ts); the check
-- is the last line of defence for the shape.

alter table public.installations add column pods jsonb
  constraint installations_pods_check check (pods is null or jsonb_typeof(pods) = 'array');

comment on column public.installations.pods is
  'The pods as the agent last reported them (workspace mode). Null until reported.';

-- A new last argument changes the signature: replace the function (see 20261107000000 for why it is
-- written this way).
drop function public.record_agent_status(uuid, integer, text, jsonb, text, text, jsonb, integer, jsonb, text, text);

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
  p_pods jsonb default null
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

revoke all on function public.record_agent_status(uuid, integer, text, jsonb, text, text, jsonb, integer, jsonb, text, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.record_agent_status(uuid, integer, text, jsonb, text, text, jsonb, integer, jsonb, text, text, jsonb)
  to service_role;
