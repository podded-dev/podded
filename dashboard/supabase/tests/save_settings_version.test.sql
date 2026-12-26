-- save_settings_version (migration 20261108000000_save_settings_version_fn.sql): a new settings
-- version, numbered max + 1, saved on top of the version the caller saw (the base version).
-- The simultaneous-saves cases are in save_settings_version_concurrency.test.sh.

begin;

insert into organizations (id, name) values
  ('a0a0a0a0-0000-0000-0000-00000000000a', 'Org A'),
  ('b0b0b0b0-0000-0000-0000-00000000000b', 'Org B');
insert into installations (id, org_id, name) values
  ('a1a1a1a1-0000-0000-0000-000000000001', 'a0a0a0a0-0000-0000-0000-00000000000a', 'Machine 1'),
  ('a1a1a1a1-0000-0000-0000-000000000002', 'a0a0a0a0-0000-0000-0000-00000000000a', 'Machine 2');

-- ---------------------------------------------------------------- who may call it
do $$
declare
  fn text := 'public.save_settings_version(uuid, uuid, jsonb, uuid, integer)';
begin
  if has_function_privilege('anon', fn, 'execute') or has_function_privilege('authenticated', fn, 'execute') then
    raise exception 'FAIL: anon or a logged-in user can execute save_settings_version';
  end if;
  if not has_function_privilege('service_role', fn, 'execute') then
    raise exception 'FAIL: the service role cannot execute save_settings_version';
  end if;
end $$;

set local role service_role;

-- ---------------------------------------------------------------- numbering
do $$
declare
  inst1 uuid := 'a1a1a1a1-0000-0000-0000-000000000001';
  inst2 uuid := 'a1a1a1a1-0000-0000-0000-000000000002';
  org uuid := 'a0a0a0a0-0000-0000-0000-00000000000a';
  r record;
begin
  select * into r from public.save_settings_version(inst1, org, '{"n": 1}', null, null);
  if r.out_status <> 'saved' or r.out_version <> 1 or r.out_previous is not null then
    raise exception 'FAIL: the first save answered % / % / %', r.out_status, r.out_version, r.out_previous;
  end if;

  select * into r from public.save_settings_version(inst1, org, '{"n": 2}', null, 1);
  if r.out_status <> 'saved' or r.out_version <> 2 or r.out_previous ->> 'n' <> '1' then
    raise exception 'FAIL: the second save answered % / % / %', r.out_status, r.out_version, r.out_previous;
  end if;

  -- another installation counts on its own
  select * into r from public.save_settings_version(inst2, org, '{"n": 1}', null, null);
  if r.out_status <> 'saved' or r.out_version <> 1 then
    raise exception 'FAIL: another installation answered % / %', r.out_status, r.out_version;
  end if;

  if not exists (select 1 from settings_versions where installation_id = inst1 and version = 2 and settings ->> 'n' = '2') then
    raise exception 'FAIL: the version was not stored with its settings';
  end if;
end $$;

-- ---------------------------------------------------------------- a stale base version is a conflict
do $$
declare
  inst1 uuid := 'a1a1a1a1-0000-0000-0000-000000000001';
  org uuid := 'a0a0a0a0-0000-0000-0000-00000000000a';
  r record;
begin
  -- the editor was opened at version 1, but version 2 exists now
  select * into r from public.save_settings_version(inst1, org, '{"n": 3}', null, 1);
  if r.out_status <> 'conflict' or r.out_version <> 2 then
    raise exception 'FAIL: a stale base answered % / %', r.out_status, r.out_version;
  end if;

  -- "no version yet" is stale as well once one exists
  select * into r from public.save_settings_version(inst1, org, '{"n": 3}', null, null);
  if r.out_status <> 'conflict' then
    raise exception 'FAIL: a missing base on an installation with versions answered %', r.out_status;
  end if;

  -- a base that is ahead of what exists is not accepted either
  select * into r from public.save_settings_version(inst1, org, '{"n": 3}', null, 9);
  if r.out_status <> 'conflict' then
    raise exception 'FAIL: a base ahead of the latest answered %', r.out_status;
  end if;

  if (select count(*) from settings_versions where installation_id = inst1) <> 2 then
    raise exception 'FAIL: a conflict left a row behind';
  end if;
end $$;

-- ---------------------------------------------------------------- identical settings are refused
do $$
declare
  inst1 uuid := 'a1a1a1a1-0000-0000-0000-000000000001';
  org uuid := 'a0a0a0a0-0000-0000-0000-00000000000a';
  r record;
begin
  select * into r from public.save_settings_version(inst1, org, '{"n": 2}', null, 2);
  if r.out_status <> 'unchanged' or r.out_version <> 2 then
    raise exception 'FAIL: identical settings answered % / %', r.out_status, r.out_version;
  end if;

  -- the order of keys inside an object is not a change; the order of a list is
  select * into r from public.save_settings_version(inst1, org, '{"b": 1, "a": 2}', null, 2);
  select * into r from public.save_settings_version(inst1, org, '{"a": 2, "b": 1}', null, 3);
  if r.out_status <> 'unchanged' then
    raise exception 'FAIL: the same object with keys in another order answered %', r.out_status;
  end if;

  if (select count(*) from settings_versions where installation_id = inst1) <> 3 then
    raise exception 'FAIL: an unchanged save left a row behind';
  end if;
end $$;

-- ---------------------------------------------------------------- the organization must match
do $$
declare
  r record;
begin
  select * into r from public.save_settings_version(
    'a1a1a1a1-0000-0000-0000-000000000002', 'b0b0b0b0-0000-0000-0000-00000000000b', '{}', null, 1);
  if r.out_status <> 'not_found' then raise exception 'FAIL: saved for an installation of another organization'; end if;

  select * into r from public.save_settings_version(
    '99999999-0000-0000-0000-000000000000', 'a0a0a0a0-0000-0000-0000-00000000000a', '{}', null, null);
  if r.out_status <> 'not_found' then raise exception 'FAIL: saved for an unknown installation'; end if;

  if (select count(*) from settings_versions where installation_id = 'a1a1a1a1-0000-0000-0000-000000000002') <> 1 then
    raise exception 'FAIL: a refused save left a row behind';
  end if;
end $$;

rollback;
