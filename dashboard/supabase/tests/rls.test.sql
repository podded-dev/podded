-- Row level security tests. Run by run.sh after all migrations; any failed assertion aborts.
-- Two organizations (A and B). User A belongs to A, user B to B, and a second user (A2) is an
-- admin of A. Nobody can write directly from the browser: every write goes through the service role.

begin;

-- ---------------------------------------------------------------- seed (as superuser)
insert into auth.users (id, email) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'a@example.test'),
  ('aaaaaaaa-0000-0000-0000-000000000002', 'a2@example.test'),
  ('bbbbbbbb-0000-0000-0000-000000000001', 'b@example.test'),
  ('cccccccc-0000-0000-0000-000000000001', 'nobody@example.test');

insert into organizations (id, name) values
  ('a0a0a0a0-0000-0000-0000-00000000000a', 'Org A'),
  ('b0b0b0b0-0000-0000-0000-00000000000b', 'Org B');

insert into memberships (org_id, user_id, role) values
  ('a0a0a0a0-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-000000000001', 'owner'),
  ('a0a0a0a0-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-000000000002', 'admin'),
  ('b0b0b0b0-0000-0000-0000-00000000000b', 'bbbbbbbb-0000-0000-0000-000000000001', 'owner');

insert into installations (id, org_id, name) values
  ('a1a1a1a1-0000-0000-0000-000000000001', 'a0a0a0a0-0000-0000-0000-00000000000a', 'A machine'),
  ('b1b1b1b1-0000-0000-0000-000000000001', 'b0b0b0b0-0000-0000-0000-00000000000b', 'B machine');

insert into enrollment_tokens (org_id, installation_id, token_hash, expires_at) values
  ('a0a0a0a0-0000-0000-0000-00000000000a', 'a1a1a1a1-0000-0000-0000-000000000001', 'hash-a', now() + interval '1 day'),
  ('b0b0b0b0-0000-0000-0000-00000000000b', 'b1b1b1b1-0000-0000-0000-000000000001', 'hash-b', now() + interval '1 day');

insert into agent_credentials (installation_id, key_hash) values
  ('a1a1a1a1-0000-0000-0000-000000000001', 'key-a'),
  ('b1b1b1b1-0000-0000-0000-000000000001', 'key-b');

insert into installation_credentials (installation_id, kind, sealed) values
  ('a1a1a1a1-0000-0000-0000-000000000001', 'gateway_provider_key', 'v1:QUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUE='),
  ('b1b1b1b1-0000-0000-0000-000000000001', 'gateway_provider_key', 'v1:QkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkI=');

insert into gateway_usage (installation_id, day, pod_id, model, role, requests, input_tokens, output_tokens) values
  ('a1a1a1a1-0000-0000-0000-000000000001', '2026-11-18', 'alice', 'qwen3-coder', 'backend', 1, 10, 2),
  ('b1b1b1b1-0000-0000-0000-000000000001', '2026-11-18', 'bob', 'qwen3-coder', 'backend', 1, 10, 2);
insert into installation_cost_inputs (installation_id, claude_seats, claude_seat_price_usd) values
  ('a1a1a1a1-0000-0000-0000-000000000001', 3, 100),
  ('b1b1b1b1-0000-0000-0000-000000000001', 5, 100);

insert into machine_keys (installation_id, recipient, fingerprint) values
  ('a1a1a1a1-0000-0000-0000-000000000001', 'age17skzq8ksmgm688agygthln8657rsne7m3cn8dau4gmnaxy4ytuzq6mvg9a', '1621 f426 e5da ea78 8939 9243 1d76 9033'),
  ('b1b1b1b1-0000-0000-0000-000000000001', 'age1vgeer9f7gneyklx8hwhxrq3fxurcg5zhm4nzxrvt6ct54xdhy55sjjyp0x', '54fa 1757 4a45 eec0 713a ade2 33ce e992');

insert into sealed_secrets (installation_id, kind, name, version, ciphertext, fingerprint, destination) values
  ('a1a1a1a1-0000-0000-0000-000000000001', 'provider_key', 'gateway', 1,
   E'-----BEGIN AGE ENCRYPTED FILE-----\nQUFB\n-----END AGE ENCRYPTED FILE-----\n', '1621 f426 e5da ea78 8939 9243 1d76 9033', 'api.together.xyz'),
  ('b1b1b1b1-0000-0000-0000-000000000001', 'provider_key', 'gateway', 1,
   E'-----BEGIN AGE ENCRYPTED FILE-----\nQkJC\n-----END AGE ENCRYPTED FILE-----\n', '54fa 1757 4a45 eec0 713a ade2 33ce e992', 'api.together.xyz');

insert into application_secret_use (installation_id, name, pod_id, last_used) values
  ('a1a1a1a1-0000-0000-0000-000000000001', 'STRIPE_KEY', 'alice', '2026-12-20T09:00:00Z'),
  ('b1b1b1b1-0000-0000-0000-000000000001', 'STRIPE_KEY', 'bob', '2026-12-20T09:00:00Z');

insert into blocked_host_dismissals (installation_id, role, host, dismissed_through) values
  ('a1a1a1a1-0000-0000-0000-000000000001', 'backend', 'crates.io', '2026-12-20T09:00:00Z'),
  ('b1b1b1b1-0000-0000-0000-000000000001', 'backend', 'crates.io', '2026-12-20T09:00:00Z');

insert into github_installations (org_id, installation_id, account_login, account_type) values
  ('a0a0a0a0-0000-0000-0000-00000000000a', 101, 'org-a', 'Organization'),
  ('b0b0b0b0-0000-0000-0000-00000000000b', 202, 'org-b', 'Organization');
insert into github_connect_states (state_hash, org_id, user_id, expires_at) values
  (repeat('a', 64), 'a0a0a0a0-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-000000000001', now() + interval '10 minutes'),
  (repeat('b', 64), 'b0b0b0b0-0000-0000-0000-00000000000b', 'bbbbbbbb-0000-0000-0000-000000000001', now() + interval '10 minutes');
insert into github_deliveries (delivery_id) values ('delivery-a'), ('delivery-b');
insert into previews (id, installation_id, repo_url, pr_number, pr_title, head_branch, head_sha, hostname, pr_state, opened_at, last_push_at, pr_updated_at) values
  ('pvaaaaaaaaaa', 'a1a1a1a1-0000-0000-0000-000000000001', 'https://github.com/org-a/api.git', 1, 't', 'b', repeat('a', 40), 'pr-1-api.a-previews.com', 'open', now(), now(), now()),
  ('pvbbbbbbbbbb', 'b1b1b1b1-0000-0000-0000-000000000001', 'https://github.com/org-b/api.git', 1, 't', 'b', repeat('b', 40), 'pr-1-api.b-previews.com', 'open', now(), now(), now());

insert into settings_versions (installation_id, version, settings, created_by) values
  ('a1a1a1a1-0000-0000-0000-000000000001', 1, '{}', 'aaaaaaaa-0000-0000-0000-000000000001'),
  ('b1b1b1b1-0000-0000-0000-000000000001', 1, '{}', 'bbbbbbbb-0000-0000-0000-000000000001');

insert into status_reports (installation_id, applied_version, state) values
  ('a1a1a1a1-0000-0000-0000-000000000001', 1, 'ok'),
  ('b1b1b1b1-0000-0000-0000-000000000001', 1, 'ok');

insert into audit_log (org_id, actor_user_id, action) values
  ('a0a0a0a0-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-000000000001', 'settings.saved'),
  ('b0b0b0b0-0000-0000-0000-00000000000b', 'bbbbbbbb-0000-0000-0000-000000000001', 'settings.saved');

-- ---------------------------------------------------------------- helpers
create function pg_temp.act_as(uid text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', uid)::text, true);
  set local role authenticated;
end $$;

-- Number of rows the current role can see in a table (0 when it has no read privilege at all).
create function pg_temp.visible(tbl text) returns bigint language plpgsql as $$
declare n bigint;
begin
  execute format('select count(*) from public.%I', tbl) into n;
  return n;
exception when insufficient_privilege then
  return 0;
end $$;

-- Asserts that a statement is refused with "insufficient privilege" (SQLSTATE 42501).
create function pg_temp.assert_denied(stmt text, label text) returns void language plpgsql as $$
begin
  execute stmt;
  raise exception 'FAIL: % was allowed', label;
exception when insufficient_privilege then
  null;
end $$;

-- Asserts that a statement changes no rows (RLS filtered them out) or is refused by RLS.
create function pg_temp.assert_no_effect(stmt text, label text) returns void language plpgsql as $$
declare n bigint;
begin
  execute stmt;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL: % affected % rows', label, n; end if;
exception when insufficient_privilege then
  null;
end $$;

grant execute on all functions in schema pg_temp to public;

-- ---------------------------------------------------------------- 1. every table has RLS on
do $$
declare t record;
begin
  for t in select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity loop
    raise exception 'FAIL: row level security is off for public.%', t.relname;
  end loop;
  if (select count(*) from pg_tables where schemaname = 'public') <> 20 then
    raise exception 'FAIL: expected 20 tables, found %', (select count(*) from pg_tables where schemaname = 'public');
  end if;
end $$;

-- ---------------------------------------------------------------- 2. user A reads only org A
select pg_temp.act_as('aaaaaaaa-0000-0000-0000-000000000001');
do $$
declare
  expected jsonb :=
    '{"organizations":1,"memberships":2,"installations":1,"enrollment_tokens":0,
      "agent_credentials":0,"settings_versions":1,"status_reports":1,"audit_log":1,
      "installation_credentials":0,"gateway_usage":1,"installation_cost_inputs":1,
      "github_installations":1,"github_connect_states":0,
      "github_deliveries":0,"previews":1,"machine_keys":1,"sealed_secrets":1,
      "application_secret_use":1,"blocked_host_dismissals":1}'::jsonb;
  t text;
begin
  for t in select jsonb_object_keys(expected) loop
    if pg_temp.visible(t) <> (expected ->> t)::bigint then
      raise exception 'FAIL: user A sees % rows in %, expected %', pg_temp.visible(t), t, expected ->> t;
    end if;
  end loop;
  -- Nothing at all from org B.
  if exists (select 1 from organizations where id = 'b0b0b0b0-0000-0000-0000-00000000000b')
     or exists (select 1 from installations where org_id = 'b0b0b0b0-0000-0000-0000-00000000000b')
     or exists (select 1 from memberships where org_id = 'b0b0b0b0-0000-0000-0000-00000000000b')
     or exists (select 1 from audit_log where org_id = 'b0b0b0b0-0000-0000-0000-00000000000b')
     or exists (select 1 from settings_versions where installation_id = 'b1b1b1b1-0000-0000-0000-000000000001')
     or exists (select 1 from status_reports where installation_id = 'b1b1b1b1-0000-0000-0000-000000000001')
     or exists (select 1 from gateway_usage where installation_id = 'b1b1b1b1-0000-0000-0000-000000000001')
     or exists (select 1 from installation_cost_inputs where installation_id = 'b1b1b1b1-0000-0000-0000-000000000001')
     or exists (select 1 from github_installations where org_id = 'b0b0b0b0-0000-0000-0000-00000000000b')
     or exists (select 1 from previews where installation_id = 'b1b1b1b1-0000-0000-0000-000000000001')
     or exists (select 1 from machine_keys where installation_id = 'b1b1b1b1-0000-0000-0000-000000000001')
     or exists (select 1 from sealed_secrets where installation_id = 'b1b1b1b1-0000-0000-0000-000000000001')
     or exists (select 1 from application_secret_use where installation_id = 'b1b1b1b1-0000-0000-0000-000000000001')
     or exists (select 1 from blocked_host_dismissals where installation_id = 'b1b1b1b1-0000-0000-0000-000000000001')
  then raise exception 'FAIL: user A can read org B data'; end if;
  -- A member reads what the page shows about a sealed secret, never its ciphertext.
  perform pg_temp.assert_denied('select ciphertext from public.sealed_secrets', 'select of a sealed ciphertext');
end $$;
reset role;

-- an admin of the same org reads the same rows; user B sees only org B; a non-member sees nothing
select pg_temp.act_as('aaaaaaaa-0000-0000-0000-000000000002');
do $$ begin
  if pg_temp.visible('installations') <> 1 or pg_temp.visible('audit_log') <> 1 then
    raise exception 'FAIL: admin of org A cannot read org A'; end if;
end $$;
reset role;

select pg_temp.act_as('bbbbbbbb-0000-0000-0000-000000000001');
do $$ begin
  if (select count(*) from installations where org_id = 'a0a0a0a0-0000-0000-0000-00000000000a') <> 0
     or pg_temp.visible('installations') <> 1 or pg_temp.visible('settings_versions') <> 1 then
    raise exception 'FAIL: user B does not see exactly org B'; end if;
end $$;
reset role;

select pg_temp.act_as('cccccccc-0000-0000-0000-000000000001');
do $$
declare t text;
begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    if pg_temp.visible(t) <> 0 then raise exception 'FAIL: non-member sees rows in %', t; end if;
  end loop;
end $$;
reset role;

-- logged-out visitors (anon) can read nothing
set local role anon;
do $$
declare t text;
begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    perform pg_temp.assert_denied(format('select * from public.%I', t), 'anon select on ' || t);
  end loop;
end $$;
reset role;

set local role anon;
do $$
declare t text; col text;
begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    select attname into col from pg_attribute
      where attrelid = format('public.%I', t)::regclass and attnum > 0 and not attisdropped
        and attidentity = '' order by attnum limit 1;
    perform pg_temp.assert_denied(format('insert into public.%I default values', t), 'anon insert into ' || t);
    perform pg_temp.assert_denied(format('update public.%I set %I = %I', t, col, col), 'anon update of ' || t);
    perform pg_temp.assert_denied(format('delete from public.%I', t), 'anon delete from ' || t);
  end loop;
end $$;
reset role;

-- ---------------------------------------------------------------- 3. no direct writes (privileges)
select pg_temp.act_as('aaaaaaaa-0000-0000-0000-000000000001');
do $$
declare t text; col text;
begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    -- pg_attribute, not information_schema: the latter hides columns the current role cannot access.
    select attname into col from pg_attribute
      where attrelid = format('public.%I', t)::regclass and attnum > 0 and not attisdropped
        and attidentity = '' order by attnum limit 1;
    perform pg_temp.assert_denied(format('insert into public.%I default values', t), 'insert into ' || t);
    perform pg_temp.assert_denied(format('update public.%I set %I = %I', t, col, col), 'update of ' || t);
    perform pg_temp.assert_denied(format('delete from public.%I', t), 'delete from ' || t);
  end loop;
  perform pg_temp.assert_denied('select * from public.enrollment_tokens', 'select on enrollment_tokens');
  perform pg_temp.assert_denied('select * from public.agent_credentials', 'select on agent_credentials');
  perform pg_temp.assert_denied('select * from public.installation_credentials', 'select on installation_credentials');
  perform pg_temp.assert_denied('select * from public.github_connect_states', 'select on github_connect_states');
  perform pg_temp.assert_denied('select * from public.github_deliveries', 'select on github_deliveries');
end $$;
reset role;

-- ---------------------------------------------------------------- 4. no direct writes (policies)
-- Defence in depth: even if a table privilege were granted by mistake, RLS must still block writes.
grant insert, update, delete on all tables in schema public to authenticated;
select pg_temp.act_as('aaaaaaaa-0000-0000-0000-000000000001');
do $$
declare t text; col text;
begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    -- pg_attribute, not information_schema: the latter hides columns the current role cannot access.
    select attname into col from pg_attribute
      where attrelid = format('public.%I', t)::regclass and attnum > 0 and not attisdropped
        and attidentity = '' order by attnum limit 1;
    perform pg_temp.assert_no_effect(format('update public.%I set %I = %I', t, col, col), 'RLS update of ' || t);
    perform pg_temp.assert_no_effect(format('delete from public.%I', t), 'RLS delete from ' || t);
    begin
      execute format('insert into public.%I default values', t);
      raise exception 'FAIL: RLS allowed insert into %', t;
    exception
      when insufficient_privilege then null;   -- row-level security violation
      when others then
        raise exception 'FAIL: insert into % failed for the wrong reason: %', t, sqlerrm;
    end;
  end loop;
end $$;
reset role;

-- targeted attempts by user A against org B's rows, and against their own org, with privileges granted
select pg_temp.act_as('aaaaaaaa-0000-0000-0000-000000000001');
do $$ begin
  begin
    insert into installations (org_id, name) values ('b0b0b0b0-0000-0000-0000-00000000000b', 'planted');
    raise exception 'FAIL: user A inserted an installation into org B';
  exception when insufficient_privilege then null; end;
  begin
    insert into installations (org_id, name) values ('a0a0a0a0-0000-0000-0000-00000000000a', 'own');
    raise exception 'FAIL: user A inserted an installation directly into their own org';
  exception when insufficient_privilege then null; end;
  begin
    insert into memberships (org_id, user_id, role)
    values ('b0b0b0b0-0000-0000-0000-00000000000b', 'aaaaaaaa-0000-0000-0000-000000000001', 'owner');
    raise exception 'FAIL: user A made themselves owner of org B';
  exception when insufficient_privilege then null; end;
  perform pg_temp.assert_no_effect(
    'update installations set name = ''hijacked'' where org_id = ''b0b0b0b0-0000-0000-0000-00000000000b''', 'update of org B installation');
  perform pg_temp.assert_no_effect(
    'update installations set name = ''renamed'' where org_id = ''a0a0a0a0-0000-0000-0000-00000000000a''', 'update of own org installation');
  perform pg_temp.assert_no_effect(
    'delete from audit_log where org_id = ''a0a0a0a0-0000-0000-0000-00000000000a''', 'delete of own audit log');
  perform pg_temp.assert_no_effect(
    'update audit_log set action = ''x'' where org_id = ''a0a0a0a0-0000-0000-0000-00000000000a''', 'update of own audit log');
end $$;
reset role;

-- the secret tables are unreadable even if select were granted by mistake (no policies)
grant select on all tables in schema public to authenticated;
select pg_temp.act_as('aaaaaaaa-0000-0000-0000-000000000001');
do $$ begin
  if pg_temp.visible('enrollment_tokens') <> 0 or pg_temp.visible('agent_credentials') <> 0
     or pg_temp.visible('installation_credentials') <> 0 or pg_temp.visible('github_connect_states') <> 0
     or pg_temp.visible('github_deliveries') <> 0 then
    raise exception 'FAIL: secret tables are readable through RLS'; end if;
end $$;
reset role;

-- ---------------------------------------------------------------- 5. service role
set local role service_role;
do $$ begin
  update audit_log set action = 'settings.restored' where org_id = 'a0a0a0a0-0000-0000-0000-00000000000a';
  delete from audit_log where org_id = 'a0a0a0a0-0000-0000-0000-00000000000a';
  if exists (select 1 from audit_log where org_id = 'a0a0a0a0-0000-0000-0000-00000000000a') then
    raise exception 'FAIL: service role could not delete audit rows'; end if;
  if pg_temp.visible('enrollment_tokens') <> 2 or pg_temp.visible('agent_credentials') <> 2
     or pg_temp.visible('installation_credentials') <> 2 or pg_temp.visible('github_connect_states') <> 2
     or pg_temp.visible('github_deliveries') <> 2 then
    raise exception 'FAIL: service role cannot read the secret tables'; end if;
end $$;
reset role;

-- ---------------------------------------------------------------- 6. constraints
do $$ begin
  begin
    insert into settings_versions (installation_id, version, settings)
    values ('a1a1a1a1-0000-0000-0000-000000000001', 1, '{}');
    raise exception 'FAIL: duplicate (installation_id, version) was accepted';
  exception when unique_violation then null; end;

  begin
    insert into memberships (org_id, user_id, role)
    values ('a0a0a0a0-0000-0000-0000-00000000000a', 'cccccccc-0000-0000-0000-000000000001', 'viewer');
    raise exception 'FAIL: unknown role was accepted';
  exception when check_violation then null; end;

  begin
    insert into installations (org_id, name) values ('00000000-0000-0000-0000-000000000000', 'orphan');
    raise exception 'FAIL: installation without an organization was accepted';
  exception when foreign_key_violation then null; end;

  begin
    insert into enrollment_tokens (org_id, installation_id, token_hash, expires_at)
    values ('a0a0a0a0-0000-0000-0000-00000000000a', 'a1a1a1a1-0000-0000-0000-000000000001', 'hash-a', now());
    raise exception 'FAIL: duplicate token hash was accepted';
  exception when unique_violation then null; end;
end $$;

-- org_id can never be changed, even by the service role (a bug in server code must not move a row)
set local role service_role;
do $$
declare t text;
begin
  foreach t in array array['memberships', 'installations', 'enrollment_tokens', 'audit_log'] loop
    begin
      -- the trigger fires before the foreign key is checked, so the target org need not exist
      execute format('update public.%I set org_id = %L', t, '00000000-0000-0000-0000-000000000001');
      raise exception 'FAIL: org_id of % was changed', t;
    exception when others then
      -- must be our trigger, not a foreign key or other error
      if sqlerrm <> 'org_id cannot be changed' then
        raise exception 'FAIL: % rejected the change for the wrong reason: %', t, sqlerrm;
      end if;
    end;
  end loop;
end $$;
reset role;

-- every foreign key column is indexed (first column of some index)
do $$
declare r record;
begin
  for r in
    select c.conrelid::regclass as tbl, a.attname as col
    from pg_constraint c
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
    where c.contype = 'f' and c.connamespace = 'public'::regnamespace
      and not exists (select 1 from pg_index i where i.indrelid = c.conrelid and i.indkey[0] = c.conkey[1])
  loop
    raise exception 'FAIL: foreign key column %.% has no index', r.tbl, r.col;
  end loop;
end $$;

rollback;
