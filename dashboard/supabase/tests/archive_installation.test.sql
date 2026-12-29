-- Archiving a revoked installation and restoring it (#14): who may, only once revoked, what each records,
-- and that nothing of the installation's history is touched.

begin;

insert into auth.users (id, email) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'owner@example.test'),
  ('aaaaaaaa-0000-0000-0000-000000000002', 'admin@example.test'),
  ('bbbbbbbb-0000-0000-0000-000000000001', 'other@example.test');
insert into organizations (id, name) values
  ('a0a0a0a0-0000-0000-0000-00000000000a', 'Org A'),
  ('b0b0b0b0-0000-0000-0000-00000000000b', 'Org B');
insert into memberships (org_id, user_id, role) values
  ('a0a0a0a0-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-000000000001', 'owner'),
  ('a0a0a0a0-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-000000000002', 'admin'),
  ('b0b0b0b0-0000-0000-0000-00000000000b', 'bbbbbbbb-0000-0000-0000-000000000001', 'owner');
insert into installations (id, org_id, name, state) values
  ('a1a1a1a1-0000-0000-0000-000000000001', 'a0a0a0a0-0000-0000-0000-00000000000a', 'Old server', 'ok'),
  ('a1a1a1a1-0000-0000-0000-000000000002', 'a0a0a0a0-0000-0000-0000-00000000000a', 'Live server', 'ok');
insert into agent_credentials (installation_id, key_hash) values
  ('a1a1a1a1-0000-0000-0000-000000000001', 'hash-old'),
  ('a1a1a1a1-0000-0000-0000-000000000002', 'hash-live');
insert into settings_versions (installation_id, version, settings) values
  ('a1a1a1a1-0000-0000-0000-000000000001', 1, '{"n": 1}'),
  ('a1a1a1a1-0000-0000-0000-000000000001', 2, '{"n": 2}');
insert into audit_log (org_id, actor_user_id, action, details) values
  ('a0a0a0a0-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-000000000001', 'settings.saved',
   '{"installation_id": "a1a1a1a1-0000-0000-0000-000000000001", "version": 2}');
insert into mcp_connect_links (installation_id, pod_id, token_hash, expires_at) values
  ('a1a1a1a1-0000-0000-0000-000000000001', 'bob', repeat('a', 64), now() + interval '1 day'),
  ('a1a1a1a1-0000-0000-0000-000000000002', 'bob', repeat('b', 64), now() + interval '1 day');

create function pg_temp.expect(what text, actual text, expected text) returns void language plpgsql as $$
begin
  if actual is distinct from expected then
    raise exception 'FAIL: %: got %, expected %', what, actual, expected;
  end if;
end $$;

-- ---------------------------------------------------------------- only the server may call them
do $$
declare
  fn text;
  who text;
begin
  foreach fn in array array['archive_installation(uuid, uuid)', 'restore_installation(uuid, uuid)'] loop
    foreach who in array array['anon', 'authenticated'] loop
      if has_function_privilege(who, 'public.' || fn, 'execute') then
        raise exception 'FAIL: % may execute %', who, fn;
      end if;
    end loop;
    if not has_function_privilege('service_role', 'public.' || fn, 'execute') then
      raise exception 'FAIL: the service role may not execute %', fn;
    end if;
  end loop;
end $$;

set local role service_role;

-- ---------------------------------------------------------------- not before it is revoked
select pg_temp.expect('archive of a live installation',
  archive_installation('a1a1a1a1-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001'),
  'not_revoked');
select pg_temp.expect('a live installation stays unarchived',
  (select archived_at::text from installations where id = 'a1a1a1a1-0000-0000-0000-000000000001'), null);
select pg_temp.expect('a refused archive records nothing',
  (select count(*)::text from audit_log where action like 'installation.%'), '0');

-- the database itself refuses an archived installation that is not revoked
do $$ begin
  update installations set archived_at = now() where id = 'a1a1a1a1-0000-0000-0000-000000000002';
  raise exception 'FAIL: a live installation was archived by a plain update';
exception when check_violation then null;
end $$;

-- ---------------------------------------------------------------- revoking says so on the installation
select pg_temp.expect('revoke',
  revoke_installation('a1a1a1a1-0000-0000-0000-000000000001', 'a0a0a0a0-0000-0000-0000-00000000000a')::text, 'true');
select pg_temp.expect('the installation is revoked',
  (select (revoked_at is not null)::text from installations where id = 'a1a1a1a1-0000-0000-0000-000000000001'), 'true');
select pg_temp.expect('the other one is not',
  (select (revoked_at is not null)::text from installations where id = 'a1a1a1a1-0000-0000-0000-000000000002'), 'false');

-- revoking again keeps the first date
update installations set revoked_at = '2026-01-01T00:00:00Z' where id = 'a1a1a1a1-0000-0000-0000-000000000001';
select revoke_installation('a1a1a1a1-0000-0000-0000-000000000001', 'a0a0a0a0-0000-0000-0000-00000000000a');
select pg_temp.expect('the first revocation date is kept',
  (select (revoked_at = '2026-01-01T00:00:00Z')::text from installations where id = 'a1a1a1a1-0000-0000-0000-000000000001'),
  'true');

-- ---------------------------------------------------------------- only an owner or admin of its organization
select pg_temp.expect('archive by another organization''s owner',
  archive_installation('a1a1a1a1-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000001'), 'forbidden');
select pg_temp.expect('archive by nobody',
  archive_installation('a1a1a1a1-0000-0000-0000-000000000001', null), 'forbidden');
select pg_temp.expect('archive of an unknown installation',
  archive_installation('ffffffff-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001'), 'forbidden');
-- whether it is revoked is not for an outsider to learn
select pg_temp.expect('archive of a live installation by an outsider',
  archive_installation('a1a1a1a1-0000-0000-0000-000000000002', 'bbbbbbbb-0000-0000-0000-000000000001'), 'forbidden');
select pg_temp.expect('refusals archive nothing',
  (select count(*)::text from installations where archived_at is not null), '0');

-- ---------------------------------------------------------------- archive
select pg_temp.expect('archive by an admin',
  archive_installation('a1a1a1a1-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000002'), 'archived');
select pg_temp.expect('it is archived',
  (select (archived_at is not null)::text from installations where id = 'a1a1a1a1-0000-0000-0000-000000000001'), 'true');
select pg_temp.expect('archiving twice',
  archive_installation('a1a1a1a1-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001'), 'unchanged');
select pg_temp.expect('one audit entry, with who and which',
  (select string_agg(actor_user_id || ' ' || (details ->> 'installation_id') || ' ' || (details ->> 'name'), ',')
     from audit_log where action = 'installation.archived'),
  'aaaaaaaa-0000-0000-0000-000000000002 a1a1a1a1-0000-0000-0000-000000000001 Old server');
select pg_temp.expect('its unused connect links are ended',
  (select (used_at is not null)::text from mcp_connect_links where token_hash = repeat('a', 64)), 'true');
select pg_temp.expect('another installation''s are not',
  (select (used_at is not null)::text from mcp_connect_links where token_hash = repeat('b', 64)), 'false');

-- history is untouched, and a member still reads all of it
reset role;
select set_config('request.jwt.claims', '{"sub": "aaaaaaaa-0000-0000-0000-000000000001"}', true);
set local role authenticated;
select pg_temp.expect('a member reads the archived installation',
  (select name from installations where archived_at is not null), 'Old server');
select pg_temp.expect('its settings versions',
  (select string_agg(version || ':' || (settings ->> 'n'), ',' order by version) from settings_versions
    where installation_id = 'a1a1a1a1-0000-0000-0000-000000000001'), '1:1,2:2');
select pg_temp.expect('its audit entries',
  (select count(*)::text from audit_log where action = 'settings.saved'), '1');
reset role;
set local role service_role;

-- ---------------------------------------------------------------- restore
select pg_temp.expect('restore by another organization''s owner',
  restore_installation('a1a1a1a1-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000001'), 'forbidden');
select pg_temp.expect('a refused restore leaves it archived',
  (select (archived_at is not null)::text from installations where id = 'a1a1a1a1-0000-0000-0000-000000000001'), 'true');
select pg_temp.expect('restore by an owner',
  restore_installation('a1a1a1a1-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001'), 'restored');
select pg_temp.expect('it is back, and still revoked',
  (select (archived_at is null)::text || ' ' || (revoked_at is not null)::text from installations
    where id = 'a1a1a1a1-0000-0000-0000-000000000001'), 'true true');
select pg_temp.expect('its agent key still does not work',
  (select count(*)::text from agent_credentials
    where installation_id = 'a1a1a1a1-0000-0000-0000-000000000001' and revoked_at is null), '0');
select pg_temp.expect('restoring twice',
  restore_installation('a1a1a1a1-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001'), 'unchanged');
select pg_temp.expect('one audit entry for the restore',
  (select string_agg(actor_user_id || ' ' || (details ->> 'name'), ',') from audit_log
    where action = 'installation.restored'),
  'aaaaaaaa-0000-0000-0000-000000000001 Old server');

reset role;
rollback;
