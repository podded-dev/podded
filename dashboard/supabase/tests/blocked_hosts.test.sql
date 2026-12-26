-- Blocked hosts (migration 20261222000000_blocked_hosts.sql, #315): record_agent_status keeps the hosts
-- the egress proxy refused each pod as the agent last reported them, and dismiss_blocked_host hides one
-- for a role until it is blocked again.

begin;

insert into auth.users (id, email) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'a@example.test'),
  ('bbbbbbbb-0000-0000-0000-000000000001', 'b@example.test');
insert into organizations (id, name) values
  ('a0a0a0a0-0000-0000-0000-00000000000a', 'Org A'),
  ('b0b0b0b0-0000-0000-0000-00000000000b', 'Org B');
insert into memberships (org_id, user_id, role) values
  ('a0a0a0a0-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-000000000001', 'admin'),
  ('b0b0b0b0-0000-0000-0000-00000000000b', 'bbbbbbbb-0000-0000-0000-000000000001', 'owner');
insert into installations (id, org_id, name) values
  ('a1a1a1a1-0000-0000-0000-000000000001', 'a0a0a0a0-0000-0000-0000-00000000000a', 'Machine 1'),
  ('b1b1b1b1-0000-0000-0000-000000000001', 'b0b0b0b0-0000-0000-0000-00000000000b', 'B machine');

-- Machine 1 reports `blocked` (null: a report without it).
create function pg_temp.report(blocked jsonb) returns void language sql as $$
  select public.record_agent_status('a1a1a1a1-0000-0000-0000-000000000001', null, 'ok', null, 'v', 'c', '{}',
                                    500, p_blocked => blocked) $$;
create function pg_temp.stored() returns jsonb language sql as $$
  select blocked_hosts from public.installations where id = 'a1a1a1a1-0000-0000-0000-000000000001' $$;
create function pg_temp.dismiss(role text, host text, through text,
                                installation uuid default 'a1a1a1a1-0000-0000-0000-000000000001') returns void
language sql as $$
  select public.dismiss_blocked_host(installation, role, host, through::timestamptz,
                                     'aaaaaaaa-0000-0000-0000-000000000001') $$;
create function pg_temp.through(role text, host text) returns timestamptz language sql as $$
  select dismissed_through from public.blocked_host_dismissals
   where installation_id = 'a1a1a1a1-0000-0000-0000-000000000001' and role = $1 and host = $2 $$;

create function pg_temp.act_as(uid text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', uid)::text, true);
  set local role authenticated;
end $$;

grant execute on all functions in schema pg_temp to public;

-- ---------------------------------------------------------------- what the agent reported
set local role service_role;
do $$
declare
  crates constant jsonb := '{"pod": "alice-backend", "host": "crates.io", "count": 3,
                              "first": "2026-12-19T08:00:00Z", "last": "2026-12-20T09:30:00Z"}';
begin
  if pg_temp.stored() is not null then
    raise exception 'FAIL: an installation that never reported blocked hosts has some';
  end if;
  perform pg_temp.report(jsonb_build_array(crates));
  if pg_temp.stored() <> jsonb_build_array(crates) then
    raise exception 'FAIL: the reported list was not kept';
  end if;
  -- An older agent, or a log not read yet: the list stays as it is.
  perform pg_temp.report(null);
  if pg_temp.stored() <> jsonb_build_array(crates) then
    raise exception 'FAIL: a report without blocked hosts changed them';
  end if;
  -- The agent sends the whole window each time: the list is replaced, and empty means none.
  perform pg_temp.report('[]');
  if pg_temp.stored() <> '[]' then
    raise exception 'FAIL: the reported list did not replace the stored one';
  end if;
  begin
    perform pg_temp.report('{}');
    raise exception 'FAIL: blocked hosts that are not a list were kept';
  exception when check_violation then null;
  end;
end $$;

-- ---------------------------------------------------------------- dismiss_blocked_host
do $$
begin
  perform pg_temp.dismiss('backend', 'crates.io', '2026-12-20T09:30:00Z');
  if pg_temp.through('backend', 'crates.io') <> '2026-12-20T09:30:00Z'
     or (select dismissed_by from public.blocked_host_dismissals where host = 'crates.io')
        <> 'aaaaaaaa-0000-0000-0000-000000000001' then
    raise exception 'FAIL: the dismissal was not kept, with who';
  end if;
  -- Blocked again, dismissed again: it moves forward, never back (a page still showing an older time).
  perform pg_temp.dismiss('backend', 'crates.io', '2026-12-20T11:00:00Z');
  perform pg_temp.dismiss('backend', 'crates.io', '2026-12-20T10:00:00Z');
  if pg_temp.through('backend', 'crates.io') <> '2026-12-20T11:00:00Z' then
    raise exception 'FAIL: a dismissal moved back';
  end if;
  -- Per role: the same host for another role is its own.
  perform pg_temp.dismiss('data', 'crates.io', '2026-12-20T09:00:00Z');
  if pg_temp.through('data', 'crates.io') <> '2026-12-20T09:00:00Z' then
    raise exception 'FAIL: a dismissal for another role was not its own';
  end if;
  begin
    perform pg_temp.dismiss('backend', 'crates.io:443', '2026-12-20T09:00:00Z');
    raise exception 'FAIL: a host that is not a host name was kept';
  exception when check_violation then null;
  end;
  begin
    perform pg_temp.dismiss('Backend!', 'crates.io', '2026-12-20T09:00:00Z');
    raise exception 'FAIL: a role that is not an alias was kept';
  exception when check_violation then null;
  end;
end $$;

-- ---------------------------------------------------------------- rename_blocked_host_dismissals
do $$
begin
  -- backend has crates.io (through 11:00); "api" already had one for crates.io (through 12:00, kept as the
  -- later) and none for pastebin.com.
  perform pg_temp.dismiss('backend', 'pastebin.com', '2026-12-20T09:00:00Z');
  perform pg_temp.dismiss('api', 'crates.io', '2026-12-20T12:00:00Z');
  perform public.rename_blocked_host_dismissals('a1a1a1a1-0000-0000-0000-000000000001', 'backend', 'api');
  if pg_temp.through('backend', 'crates.io') is not null or pg_temp.through('backend', 'pastebin.com') is not null then
    raise exception 'FAIL: a renamed role kept dismissals under its old name';
  end if;
  if pg_temp.through('api', 'pastebin.com') <> '2026-12-20T09:00:00Z'
     or pg_temp.through('api', 'crates.io') <> '2026-12-20T12:00:00Z' then
    raise exception 'FAIL: a renamed role''s dismissals did not follow it, keeping the later one';
  end if;
  if pg_temp.through('data', 'crates.io') <> '2026-12-20T09:00:00Z' then
    raise exception 'FAIL: renaming a role moved another role''s dismissals';
  end if;
  -- Back as the test below expects: backend's two.
  perform public.rename_blocked_host_dismissals('a1a1a1a1-0000-0000-0000-000000000001', 'api', 'backend');
  delete from public.blocked_host_dismissals where role = 'backend' and host = 'pastebin.com';
end $$;

-- ---------------------------------------------------------------- who may
reset role;
select pg_temp.act_as('aaaaaaaa-0000-0000-0000-000000000001');
do $$
begin
  begin
    perform public.dismiss_blocked_host('a1a1a1a1-0000-0000-0000-000000000001', 'backend', 'pastebin.com',
                                        now(), 'aaaaaaaa-0000-0000-0000-000000000001');
    raise exception 'FAIL: a signed-in user called dismiss_blocked_host directly';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.rename_blocked_host_dismissals('a1a1a1a1-0000-0000-0000-000000000001', 'backend', 'x');
    raise exception 'FAIL: a signed-in user called rename_blocked_host_dismissals directly';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.blocked_host_dismissals (installation_id, role, host, dismissed_through)
      values ('a1a1a1a1-0000-0000-0000-000000000001', 'backend', 'pastebin.com', now());
    raise exception 'FAIL: a signed-in user wrote a dismissal';
  exception when insufficient_privilege then null;
  end;
  if (select count(*) from public.blocked_host_dismissals) <> 2 then
    raise exception 'FAIL: a member does not read their installation''s dismissals';
  end if;
  if (select blocked_hosts from public.installations where id = 'a1a1a1a1-0000-0000-0000-000000000001') <> '[]' then
    raise exception 'FAIL: a member does not read their installation''s blocked hosts';
  end if;
end $$;

reset role;
select pg_temp.act_as('bbbbbbbb-0000-0000-0000-000000000001');
do $$
begin
  if (select count(*) from public.blocked_host_dismissals) <> 0 then
    raise exception 'FAIL: a member of another organization reads the dismissals';
  end if;
end $$;

reset role;
rollback;
