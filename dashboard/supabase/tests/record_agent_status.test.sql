-- record_agent_status (migration 20261107000000_record_agent_status_fn.sql): an agent's report.
-- The simultaneous-reports case is in record_agent_status_concurrency.test.sh.

begin;

insert into organizations (id, name) values ('a0a0a0a0-0000-0000-0000-00000000000a', 'Org A');
insert into installations (id, org_id, name) values
  ('a1a1a1a1-0000-0000-0000-000000000001', 'a0a0a0a0-0000-0000-0000-00000000000a', 'Machine 1'),
  ('a1a1a1a1-0000-0000-0000-000000000002', 'a0a0a0a0-0000-0000-0000-00000000000a', 'Machine 2');
insert into settings_versions (installation_id, version, settings) values
  ('a1a1a1a1-0000-0000-0000-000000000001', 1, '{}'),
  ('a1a1a1a1-0000-0000-0000-000000000001', 2, '{}'),
  ('a1a1a1a1-0000-0000-0000-000000000002', 7, '{}');

-- ---------------------------------------------------------------- who may call it
do $$
declare
  fn text := 'public.record_agent_status(uuid, integer, text, jsonb, text, text, jsonb, integer, jsonb, text, text, jsonb, text, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb)';
begin
  if has_function_privilege('anon', fn, 'execute') or has_function_privilege('authenticated', fn, 'execute') then
    raise exception 'FAIL: anon or a logged-in user can execute record_agent_status';
  end if;
  if not has_function_privilege('service_role', fn, 'execute') then
    raise exception 'FAIL: the service role cannot execute record_agent_status';
  end if;
end $$;

set local role service_role;

-- ---------------------------------------------------------------- a normal report
do $$
declare
  ok boolean;
  inst uuid := 'a1a1a1a1-0000-0000-0000-000000000001';
begin
  ok := public.record_agent_status(inst, 2, 'ok', null, '0.3.1', '1.2.0',
    '{"passed": 12, "failed": 0, "skipped": 1, "lockdown_enabled": true, "checks": []}', 500);
  if ok is not true then raise exception 'FAIL: a good report was refused'; end if;

  if not exists (
    select 1 from installations
    where id = inst and state = 'ok' and applied_version = 2 and agent_version = '0.3.1'
      and chart_version = '1.2.0' and last_seen_at > now() - interval '1 minute'
  ) then
    raise exception 'FAIL: the installation was not updated from the report';
  end if;

  if not exists (
    select 1 from status_reports
    where installation_id = inst and applied_version = 2 and state = 'ok' and error is null
      and selfcheck ->> 'passed' = '12'
  ) then
    raise exception 'FAIL: the report was not stored';
  end if;

  -- another installation is untouched
  if exists (select 1 from installations where id = 'a1a1a1a1-0000-0000-0000-000000000002' and state <> 'pending') then
    raise exception 'FAIL: a report changed another installation';
  end if;
end $$;

-- an error report keeps its error; "applying" and a null applied version are fine
do $$
declare
  inst uuid := 'a1a1a1a1-0000-0000-0000-000000000001';
begin
  perform public.record_agent_status(inst, 2, 'error', '{"code": "model_download_failed", "message": "disk full"}', '0.3.1', '1.2.0', '{}', 500);
  if not exists (select 1 from installations where id = inst and state = 'error') then
    raise exception 'FAIL: the error state was not stored on the installation';
  end if;
  if not exists (select 1 from status_reports where installation_id = inst and error ->> 'code' = 'model_download_failed') then
    raise exception 'FAIL: the error was not stored with the report';
  end if;

  perform public.record_agent_status(inst, null, 'applying', null, '0.3.2', '1.2.1', '{}', 500);
  if not exists (select 1 from installations where id = inst and state = 'applying' and applied_version is null and agent_version = '0.3.2') then
    raise exception 'FAIL: a report with no applied version was not stored';
  end if;
end $$;

-- ---------------------------------------------------------------- hardware: the latest report wins
insert into installations (id, org_id, name) values
  ('a1a1a1a1-0000-0000-0000-000000000003', 'a0a0a0a0-0000-0000-0000-00000000000a', 'Machine 3');
do $$
declare
  inst uuid := 'a1a1a1a1-0000-0000-0000-000000000003';
begin
  if (select hardware from installations where id = inst) is not null then
    raise exception 'FAIL: hardware is not null before any report';
  end if;

  perform public.record_agent_status(inst, null, 'ok', null, 'v', 'c', '{}', 500,
    '{"ram_mb": 16384, "disk_free_mb": 1000, "cpu_cores": 4, "gpu_count": 0, "gpu_memory_mb": 0}');
  if (select hardware ->> 'ram_mb' from installations where id = inst) <> '16384' then
    raise exception 'FAIL: the hardware was not stored';
  end if;

  -- a report without hardware (an older agent) keeps the last value
  perform public.record_agent_status(inst, null, 'ok', null, 'v', 'c', '{}', 500);
  if (select hardware ->> 'ram_mb' from installations where id = inst) <> '16384' then
    raise exception 'FAIL: a report without hardware erased the stored hardware';
  end if;

  -- a newer value replaces it
  perform public.record_agent_status(inst, null, 'ok', null, 'v', 'c', '{}', 500,
    '{"ram_mb": 8192, "disk_free_mb": 900, "cpu_cores": 4, "gpu_count": 0, "gpu_memory_mb": 0}');
  if (select hardware ->> 'ram_mb' from installations where id = inst) <> '8192' then
    raise exception 'FAIL: the latest hardware did not replace the old one';
  end if;
end $$;

-- ---------------------------------------------------------------- chat address: the latest report wins
insert into installations (id, org_id, name) values
  ('a1a1a1a1-0000-0000-0000-000000000004', 'a0a0a0a0-0000-0000-0000-00000000000a', 'Machine 4');
do $$
declare
  inst uuid := 'a1a1a1a1-0000-0000-0000-000000000004';
begin
  if (select chat_url from installations where id = inst) is not null then
    raise exception 'FAIL: chat_url is not null before any report';
  end if;

  perform public.record_agent_status(inst, null, 'ok', null, 'v', 'c', '{}', 500, null,
    'http://192.168.252.12:30080');
  if (select chat_url from installations where id = inst) <> 'http://192.168.252.12:30080' then
    raise exception 'FAIL: the chat address was not stored';
  end if;

  -- a report without it (an older agent) keeps the last value
  perform public.record_agent_status(inst, null, 'ok', null, 'v', 'c', '{}', 500);
  if (select chat_url from installations where id = inst) <> 'http://192.168.252.12:30080' then
    raise exception 'FAIL: a report without a chat address erased the stored one';
  end if;

  -- the machine got a new IP: the newer value replaces it
  perform public.record_agent_status(inst, null, 'ok', null, 'v', 'c', '{}', 500, null,
    'http://192.168.252.19:30080');
  if (select chat_url from installations where id = inst) <> 'http://192.168.252.19:30080' then
    raise exception 'FAIL: the new chat address did not replace the old one';
  end if;

  -- the column's check is the last line of defence: another scheme refuses the whole report
  begin
    perform public.record_agent_status(inst, null, 'ok', null, 'v', 'c', '{}', 500, null, 'javascript:alert(1)');
    raise exception 'FAIL: a javascript: address was stored';
  exception when check_violation then
    null;
  end;
  if (select chat_url from installations where id = inst) <> 'http://192.168.252.19:30080' then
    raise exception 'FAIL: a refused address changed the stored one';
  end if;
end $$;

-- ---------------------------------------------------------------- mode: the latest report wins
insert into installations (id, org_id, name) values
  ('a1a1a1a1-0000-0000-0000-000000000005', 'a0a0a0a0-0000-0000-0000-00000000000a', 'Machine 5');
do $$
declare
  inst uuid := 'a1a1a1a1-0000-0000-0000-000000000005';
begin
  if (select mode from installations where id = inst) is not null then
    raise exception 'FAIL: mode is not null before any report';
  end if;

  perform public.record_agent_status(inst, null, 'ok', null, 'v', 'c', '{}', 500, null, null, 'workspaces');
  if (select mode from installations where id = inst) <> 'workspaces' then
    raise exception 'FAIL: the mode was not stored';
  end if;

  -- a report without it (an older agent) keeps the last value
  perform public.record_agent_status(inst, null, 'ok', null, 'v', 'c', '{}', 500);
  if (select mode from installations where id = inst) <> 'workspaces' then
    raise exception 'FAIL: a report without a mode erased the stored one';
  end if;

  -- the column's check: another word refuses the whole report
  begin
    perform public.record_agent_status(inst, null, 'ok', null, 'v', 'c', '{}', 500, null, null, 'pods');
    raise exception 'FAIL: an unknown mode was stored';
  exception when check_violation then
    null;
  end;
  if (select mode from installations where id = inst) <> 'workspaces' then
    raise exception 'FAIL: a refused mode changed the stored one';
  end if;
end $$;

-- ---------------------------------------------------------------- pods: the latest list wins
insert into installations (id, org_id, name) values
  ('a1a1a1a1-0000-0000-0000-000000000006', 'a0a0a0a0-0000-0000-0000-00000000000a', 'Machine 6');
do $$
declare
  inst uuid := 'a1a1a1a1-0000-0000-0000-000000000006';
  pods jsonb := '[{"id": "alice-backend", "state": "ready", "reason": null,
                   "ssh": {"host": "192.168.1.20", "port": 30100,
                           "fingerprint": "SHA256:uNiVztksCsDhcc0u9e8BujQXVUpKZIDTMczCvj3tD2s"}}]';
begin
  if (select i.pods from installations i where i.id = inst) is not null then
    raise exception 'FAIL: pods are not null before any report';
  end if;

  perform public.record_agent_status(inst, null, 'ok', null, 'v', 'c', '{}', 500, null, null, 'workspaces', pods);
  if (select i.pods from installations i where i.id = inst) is distinct from pods then
    raise exception 'FAIL: the pods were not stored';
  end if;

  -- a report without them (an error that stops every pod, or an older agent) keeps the last list
  perform public.record_agent_status(inst, null, 'ok', null, 'v', 'c', '{}', 500);
  if (select i.pods from installations i where i.id = inst) is distinct from pods then
    raise exception 'FAIL: a report without pods erased the stored ones';
  end if;

  -- an empty list replaces it: every pod was deleted
  perform public.record_agent_status(inst, null, 'ok', null, 'v', 'c', '{}', 500, null, null, null, '[]');
  if (select i.pods from installations i where i.id = inst) <> '[]'::jsonb then
    raise exception 'FAIL: an empty list of pods was not stored';
  end if;

  -- the column's check: anything but a list refuses the whole report
  begin
    perform public.record_agent_status(inst, null, 'ok', null, 'v', 'c', '{}', 500, null, null, null, '{"id": "a"}');
    raise exception 'FAIL: pods that are not a list were stored';
  exception when check_violation then
    null;
  end;
end $$;

-- ---------------------------------------------------------------- a version that does not exist
do $$
declare
  inst uuid := 'a1a1a1a1-0000-0000-0000-000000000001';
  reports_before bigint := (select count(*) from status_reports);
  snapshot record;
begin
  select state, applied_version, agent_version, last_seen_at into snapshot from installations where id = inst;

  -- never saved
  if public.record_agent_status(inst, 99, 'ok', null, '9.9.9', '9.9.9', '{}', 500) is not false then
    raise exception 'FAIL: a version that does not exist was accepted';
  end if;
  -- a version that exists, but for ANOTHER installation
  if public.record_agent_status(inst, 7, 'ok', null, '9.9.9', '9.9.9', '{}', 500) is not false then
    raise exception 'FAIL: a version of another installation was accepted';
  end if;

  if (select count(*) from status_reports) <> reports_before then
    raise exception 'FAIL: a refused report was stored';
  end if;
  if exists (
    select 1 from installations
    where id = inst and (state, applied_version, agent_version, last_seen_at) is distinct from
      (snapshot.state, snapshot.applied_version, snapshot.agent_version, snapshot.last_seen_at)
  ) then
    raise exception 'FAIL: a refused report changed the installation';
  end if;
end $$;

-- ---------------------------------------------------------------- bad calls
do $$
begin
  begin
    perform public.record_agent_status('a1a1a1a1-0000-0000-0000-000000000001', 1, 'ok', null, 'v', 'v', '{}', 0);
    raise exception 'FAIL: keeping 0 reports was accepted';
  exception when check_violation then null;
  end;
  begin
    perform public.record_agent_status(gen_random_uuid(), 1, 'ok', null, 'v', 'v', '{}', 500);
    raise exception 'FAIL: a report for an unknown installation was accepted';
  exception when foreign_key_violation then null;
  end;
  begin
    perform public.record_agent_status('a1a1a1a1-0000-0000-0000-000000000001', 1, 'pending', null, 'v', 'v', '{}', 500);
    raise exception 'FAIL: a state the agent may not report was accepted';
  exception when check_violation then null;
  end;
end $$;

-- ---------------------------------------------------------------- only the newest reports are kept
do $$
declare
  inst uuid := 'a1a1a1a1-0000-0000-0000-000000000002';
  i int;
  kept bigint;
begin
  for i in 1..12 loop
    -- each report carries its number, so we can tell which ones survive
    perform public.record_agent_status(inst, 7, 'ok', null, 'v', 'c', jsonb_build_object('n', i), 5);
  end loop;

  select count(*) into kept from status_reports where installation_id = inst;
  if kept <> 5 then raise exception 'FAIL: kept % reports, expected 5', kept; end if;

  -- the five kept are the NEWEST five: reports 8 to 12
  if (select array_agg((selfcheck ->> 'n')::int order by (selfcheck ->> 'n')::int)
        from status_reports where installation_id = inst) is distinct from array[8, 9, 10, 11, 12] then
    raise exception 'FAIL: the reports kept are %, expected 8 to 12',
      (select array_agg((selfcheck ->> 'n')::int order by (selfcheck ->> 'n')::int)
         from status_reports where installation_id = inst);
  end if;

  -- another installation's reports are never pruned by this one
  if (select count(*) from status_reports where installation_id = 'a1a1a1a1-0000-0000-0000-000000000001') < 3 then
    raise exception 'FAIL: pruning one installation deleted another one''s reports';
  end if;
end $$;

-- the real limit: 505 reports leave 500
do $$
declare
  inst uuid := 'a1a1a1a1-0000-0000-0000-000000000001';
  i int;
  kept bigint;
begin
  for i in 1..505 loop
    perform public.record_agent_status(inst, 1, 'ok', null, 'v', 'c', '{}', 500);
  end loop;
  select count(*) into kept from status_reports where installation_id = inst;
  if kept <> 500 then raise exception 'FAIL: kept % reports, expected 500', kept; end if;
end $$;

reset role;
rollback;
