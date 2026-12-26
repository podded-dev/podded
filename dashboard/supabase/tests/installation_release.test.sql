-- The release columns of installations (migration 20261118000000_installation_release.sql):
-- what the machine runs, and the release a client chose for it (#179, ADR 9).

begin;

insert into organizations (id, name) values ('a0a0a0a0-0000-0000-0000-00000000000a', 'Org A');
insert into installations (id, org_id, name) values
  ('a1a1a1a1-0000-0000-0000-000000000001', 'a0a0a0a0-0000-0000-0000-00000000000a', 'Machine 1');
insert into settings_versions (installation_id, version, settings) values
  ('a1a1a1a1-0000-0000-0000-000000000001', 1, '{}');

set local role service_role;

-- ------------------------------------------------- the agent's report carries the running release
do $$
declare
  inst uuid := 'a1a1a1a1-0000-0000-0000-000000000001';
begin
  perform public.record_agent_status(inst, 1, 'ok', null, '0.2.0', '0.2.0', '{}', 500,
    null, null, 'workspaces', null, '0.5.0');
  if not exists (select 1 from installations where id = inst and release_version = '0.5.0') then
    raise exception 'FAIL: the reported release version was not stored';
  end if;

  -- A report without one (an agent from before updates) leaves the stored value as it is.
  perform public.record_agent_status(inst, 1, 'ok', null, '0.2.0', '0.2.0', '{}', 500);
  if not exists (select 1 from installations where id = inst and release_version = '0.5.0') then
    raise exception 'FAIL: a report without a release version cleared the stored one';
  end if;

  perform public.record_agent_status(inst, 1, 'ok', null, '0.2.0', '0.2.0', '{}', 500,
    null, null, null, null, '0.6.0');
  if not exists (select 1 from installations where id = inst and release_version = '0.6.0') then
    raise exception 'FAIL: a later report did not replace the release version';
  end if;
end $$;

-- ------------------------------------------------- a target release is a version and its checksum
do $$
declare
  inst uuid := 'a1a1a1a1-0000-0000-0000-000000000001';
  sha text := repeat('0123456789abcdef', 4);
begin
  update installations set target_release_version = '0.6.0', target_release_sha256 = sha,
    target_release_at = now() where id = inst;
  if not exists (select 1 from installations where id = inst and target_release_version = '0.6.0') then
    raise exception 'FAIL: a complete target release was not stored';
  end if;

  -- and clearing it clears all three
  update installations set target_release_version = null, target_release_sha256 = null,
    target_release_at = null where id = inst;
end $$;

-- ------------------------------------------------- a version without its checksum is refused
do $$
declare
  inst uuid := 'a1a1a1a1-0000-0000-0000-000000000001';
begin
  begin
    update installations set target_release_version = '0.6.0', target_release_at = now() where id = inst;
    raise exception 'FAIL: a target release without a checksum was accepted';
  exception when check_violation then null;
  end;

  begin
    update installations set target_release_sha256 = repeat('ab', 32), target_release_at = now()
      where id = inst;
    raise exception 'FAIL: a checksum without a target release was accepted';
  exception when check_violation then null;
  end;

  begin
    update installations set target_release_version = '0.6.0',
      target_release_sha256 = repeat('ab', 32) where id = inst;
    raise exception 'FAIL: a target release without a time was accepted';
  exception when check_violation then null;
  end;
end $$;

-- ------------------------------------------------- malformed values are refused
do $$
declare
  inst uuid := 'a1a1a1a1-0000-0000-0000-000000000001';
  sha text := repeat('0123456789abcdef', 4);
  bad text;
begin
  foreach bad in array array['v0.6.0', '0.6', '0.6.0; id', '0.6.0 ', 'latest', ''] loop
    begin
      update installations set target_release_version = bad, target_release_sha256 = sha,
        target_release_at = now() where id = inst;
      raise exception 'FAIL: the target release version % was accepted', bad;
    exception when check_violation then null;
    end;
  end loop;

  foreach bad in array array[upper(sha), 'abc', sha || 'a', repeat('g', 64)] loop
    begin
      update installations set target_release_version = '0.6.0', target_release_sha256 = bad,
        target_release_at = now() where id = inst;
      raise exception 'FAIL: the checksum % was accepted', bad;
    exception when check_violation then null;
    end;
  end loop;
end $$;

reset role;
rollback;
