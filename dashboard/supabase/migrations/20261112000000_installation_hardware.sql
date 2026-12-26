-- The machine's own facts (Contract 2, `hardware`): memory, free disk, CPU cores, GPUs. Only the
-- latest report is kept, with the installation: the model library uses it to say which models fit.
-- Facts about the machine, never client content: the application validates every number before it
-- gets here (whole numbers within limits, no free text).
--
-- An agent from before the model library sends no hardware: then the stored value stays as it is
-- (null until a machine has reported it, which the dashboard shows as "unknown").

alter table public.installations add column hardware jsonb;

comment on column public.installations.hardware is
  'Latest hardware facts reported by the agent: ram_mb, disk_free_mb, cpu_cores, gpu_count, gpu_memory_mb. Null until reported.';

-- A new last argument changes the signature: replace the function (see 20261107000000 for why it is
-- written this way).
drop function public.record_agent_status(uuid, integer, text, jsonb, text, text, jsonb, integer);

create function public.record_agent_status(
  p_installation_id uuid,
  p_applied_version integer,
  p_state text,
  p_error jsonb,
  p_agent_version text,
  p_chart_version text,
  p_selfcheck jsonb,
  p_keep integer,
  p_hardware jsonb default null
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

revoke all on function public.record_agent_status(uuid, integer, text, jsonb, text, text, jsonb, integer, jsonb)
  from public, anon, authenticated;
grant execute on function public.record_agent_status(uuid, integer, text, jsonb, text, text, jsonb, integer, jsonb)
  to service_role;
