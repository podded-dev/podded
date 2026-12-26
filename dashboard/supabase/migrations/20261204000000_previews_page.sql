-- The Previews page (#239, docs/specs/previews.md §8.2, §8.3).
--
-- The repositories of a workspace installation as its agent last reported them (Contract 2,
-- `repos`): each one's URL, whether it has a deploy key, its public half and the host's answer to
-- it (ADR 8). Only a repository whose access is `ok` can be picked for previews. Only the latest
-- list is kept, with the installation; a report without it leaves the stored list as it is.

alter table public.installations add column repos jsonb
  constraint installations_repos_check check (repos is null or jsonb_typeof(repos) = 'array');

comment on column public.installations.repos is
  'The repositories and their deploy key access as the agent last reported them. Null until reported.';

-- ---------------------------------------------------------------- rebuild_preview
-- Rebuild (owner or admin, checked by the caller): a new generation of an open pull request's
-- preview, in one statement so two rebuilds at once make two. A stop by a user ends, as with a push.
-- Returns the new generation, or null when there is no open preview with that id in that
-- installation.
create function public.rebuild_preview(p_installation_id uuid, p_id text) returns integer
language sql set search_path = '' as $$
  update public.previews
     set generation = generation + 1, stopped_by_user = false
   where id = p_id and installation_id = p_installation_id and pr_state = 'open'
  returning generation
$$;

revoke all on function public.rebuild_preview(uuid, text) from public, anon, authenticated;
grant execute on function public.rebuild_preview(uuid, text) to service_role;

-- ---------------------------------------------------------------- record_agent_status
-- Gains `p_repos`: the repositories the agent reported, replacing the stored list. Null (an agent
-- from before deploy keys, or a chat installation) leaves it as it is.
-- A new last argument changes the signature: replace the function (see 20261107000000).
drop function public.record_agent_status(uuid, integer, text, jsonb, text, text, jsonb, integer, jsonb, text, text, jsonb, text, jsonb, jsonb);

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
  p_repos jsonb default null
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

revoke all on function public.record_agent_status(uuid, integer, text, jsonb, text, text, jsonb, integer, jsonb, text, text, jsonb, text, jsonb, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.record_agent_status(uuid, integer, text, jsonb, text, text, jsonb, integer, jsonb, text, text, jsonb, text, jsonb, jsonb, jsonb)
  to service_role;
