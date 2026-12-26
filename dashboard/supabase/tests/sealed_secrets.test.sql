-- sealed_secrets (migration 20261218000000_sealed_secrets.sql): secrets sealed in an administrator's
-- browser to the machine key (#287, ADR 16), stored as ciphertext with the version sealed inside, and
-- what the agent reports it did with each.

begin;

insert into auth.users (id, email) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'a@example.test'),
  ('bbbbbbbb-0000-0000-0000-000000000001', 'b@example.test');
insert into organizations (id, name) values
  ('a0a0a0a0-0000-0000-0000-00000000000a', 'Org A'),
  ('b0b0b0b0-0000-0000-0000-00000000000b', 'Org B');
insert into memberships (org_id, user_id, role) values
  ('a0a0a0a0-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-000000000001', 'owner'),
  ('b0b0b0b0-0000-0000-0000-00000000000b', 'bbbbbbbb-0000-0000-0000-000000000001', 'owner');
insert into installations (id, org_id, name) values
  ('a1a1a1a1-0000-0000-0000-000000000001', 'a0a0a0a0-0000-0000-0000-00000000000a', 'Machine 1'),
  ('b1b1b1b1-0000-0000-0000-000000000001', 'b0b0b0b0-0000-0000-0000-00000000000b', 'B machine');

-- Machine 1 has a confirmed key (fingerprint 1621 …); B machine has one too.
insert into machine_keys (installation_id, recipient, fingerprint, confirmed_at) values
  ('a1a1a1a1-0000-0000-0000-000000000001', 'age17skzq8ksmgm688agygthln8657rsne7m3cn8dau4gmnaxy4ytuzq6mvg9a',
   '1621 f426 e5da ea78 8939 9243 1d76 9033', now()),
  ('b1b1b1b1-0000-0000-0000-000000000001', 'age17skzq8ksmgm688agygthln8657rsne7m3cn8dau4gmnaxy4ytuzq6mvg9a',
   '1621 f426 e5da ea78 8939 9243 1d76 9033', now());

-- A ciphertext of the right shape (age's armor), and the confirmed key's fingerprint.
create function pg_temp.box(n integer default 1) returns text language sql as $$
  select E'-----BEGIN AGE ENCRYPTED FILE-----\n' || repeat('Q', 64) || E'\n' || repeat('A', n * 4)
         || E'\n-----END AGE ENCRYPTED FILE-----\n' $$;
create function pg_temp.confirmed() returns text language sql as $$
  select '1621 f426 e5da ea78 8939 9243 1d76 9033' $$;

-- Machine 1's provider key, at `version`, sealed to `fingerprint`.
create function pg_temp.save(version integer, fingerprint text default null, inst uuid default null,
                             box text default null) returns text language sql as $$
  select public.save_sealed_secret(
    coalesce(inst, 'a1a1a1a1-0000-0000-0000-000000000001'), 'provider_key', 'gateway', version,
    coalesce(box, pg_temp.box(version)), coalesce(fingerprint, pg_temp.confirmed()), 'api.together.xyz',
    'aaaaaaaa-0000-0000-0000-000000000001') $$;
create function pg_temp.remove(inst uuid default null) returns boolean language sql as $$
  select public.remove_sealed_secret(coalesce(inst, 'a1a1a1a1-0000-0000-0000-000000000001'),
                                     'provider_key', 'gateway', 'aaaaaaaa-0000-0000-0000-000000000001') $$;

create function pg_temp.act_as(uid text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', uid)::text, true);
  set local role authenticated;
end $$;

grant execute on all functions in schema pg_temp to public;

-- ---------------------------------------------------------------- who may call the functions
do $$
declare
  fn text;
begin
  foreach fn in array array[
    'public.save_sealed_secret(uuid, text, text, integer, text, text, text, uuid, text[])',
    'public.remove_sealed_secret(uuid, text, text, uuid)'
  ] loop
    if has_function_privilege('anon', fn, 'execute') or has_function_privilege('authenticated', fn, 'execute') then
      raise exception 'FAIL: anon or a logged-in user can execute %', fn;
    end if;
    if not has_function_privilege('service_role', fn, 'execute') then
      raise exception 'FAIL: the service role cannot execute %', fn;
    end if;
  end loop;
end $$;

set local role service_role;

-- ---------------------------------------------------------------- versions: the stored one plus one
do $$
declare
  one uuid := 'a1a1a1a1-0000-0000-0000-000000000001';
begin
  if pg_temp.save(2) <> 'changed' then
    raise exception 'FAIL: a first secret was saved at version 2';
  end if;
  if pg_temp.save(1) <> 'saved' then
    raise exception 'FAIL: a first secret could not be saved at version 1';
  end if;
  if not exists (
    select 1 from sealed_secrets
    where installation_id = one and kind = 'provider_key' and name = 'gateway' and version = 1
      and ciphertext = pg_temp.box(1) and fingerprint = pg_temp.confirmed()
      and destination = 'api.together.xyz' and saved_by = 'aaaaaaaa-0000-0000-0000-000000000001'
      and saved_at > now() - interval '1 minute' and removed_at is null and removed_by is null
  ) then
    raise exception 'FAIL: the secret was not stored with its version, key, destination, who and when';
  end if;
  -- Two admins saving at once: the second, sealed at the same version, is refused.
  if pg_temp.save(1) <> 'changed' or pg_temp.save(3) <> 'changed' then
    raise exception 'FAIL: a version other than the stored one plus one was saved';
  end if;
  if pg_temp.save(2) <> 'saved' then
    raise exception 'FAIL: the next version could not be saved';
  end if;
  if (select version from sealed_secrets where installation_id = one) <> 2
     or (select ciphertext from sealed_secrets where installation_id = one) <> pg_temp.box(2) then
    raise exception 'FAIL: the next version did not replace the stored one';
  end if;
end $$;

-- ---------------------------------------------------------------- only to the confirmed key
do $$
declare
  one uuid := 'a1a1a1a1-0000-0000-0000-000000000001';
begin
  if pg_temp.save(3, '54fa 1757 4a45 eec0 713a ade2 33ce e992') <> 'key_changed' then
    raise exception 'FAIL: a secret sealed to a key that is not the confirmed one was saved';
  end if;
  -- A pending key: nothing is sealed until an admin decides about it.
  insert into machine_keys (installation_id, recipient, fingerprint) values
    (one, 'age1vgeer9f7gneyklx8hwhxrq3fxurcg5zhm4nzxrvt6ct54xdhy55sjjyp0x', '54fa 1757 4a45 eec0 713a ade2 33ce e992');
  if pg_temp.save(3) <> 'key_pending' then
    raise exception 'FAIL: a secret was saved while a machine key waits for a decision';
  end if;
  update machine_keys set dismissed_at = now() where installation_id = one and confirmed_at is null;
  if pg_temp.save(3) <> 'saved' then
    raise exception 'FAIL: a dismissed key still stops secrets from being saved';
  end if;
  if (select version from sealed_secrets where installation_id = one) <> 3 then
    raise exception 'FAIL: a refused save changed the stored version';
  end if;
end $$;

-- ---------------------------------------------------------------- removing keeps the version
do $$
declare
  one uuid := 'a1a1a1a1-0000-0000-0000-000000000001';
begin
  if pg_temp.remove() is not true then
    raise exception 'FAIL: a saved secret could not be removed';
  end if;
  if not exists (
    select 1 from sealed_secrets where installation_id = one and version = 3 and ciphertext is null
      and removed_by = 'aaaaaaaa-0000-0000-0000-000000000001' and removed_at > now() - interval '1 minute'
  ) then
    raise exception 'FAIL: a removed secret lost its version, or kept its ciphertext';
  end if;
  if pg_temp.remove() is not false then
    raise exception 'FAIL: a secret was removed twice';
  end if;
  -- The counter is never reset: a key saved after a removal is the next version, never 1.
  if pg_temp.save(1) <> 'changed' or pg_temp.save(3) <> 'changed' or pg_temp.save(4) <> 'saved' then
    raise exception 'FAIL: a secret saved after a removal did not continue the versions';
  end if;
  if exists (select 1 from sealed_secrets where installation_id = one and removed_at is not null) then
    raise exception 'FAIL: a secret saved again is still marked removed';
  end if;
  if pg_temp.remove('b1b1b1b1-0000-0000-0000-000000000001') is not false then
    raise exception 'FAIL: an installation with no secret had one removed';
  end if;
end $$;

-- ---------------------------------------------------------------- only ciphertext of the right shape
do $$
declare
  bad text;
begin
  foreach bad in array array[
    'tok-0123456789abcdef0123456789abcdef',
    E'-----BEGIN AGE ENCRYPTED FILE-----\nnot base64!\n-----END AGE ENCRYPTED FILE-----\n',
    E'-----BEGIN AGE ENCRYPTED FILE-----\n' || repeat(repeat('Q', 64) || E'\n', 300) || E'QQ==\n-----END AGE ENCRYPTED FILE-----\n'
  ] loop
    begin
      perform pg_temp.save(5, null, null, bad);
      raise exception 'FAIL: a ciphertext of the wrong shape was stored: %', left(bad, 40);
    exception when check_violation then null;
    end;
  end loop;
  begin
    perform public.save_sealed_secret('a1a1a1a1-0000-0000-0000-000000000001', 'provider_key', 'gateway', 5,
      pg_temp.box(), pg_temp.confirmed(), 'https://api.together.xyz', null);
    raise exception 'FAIL: a destination with a scheme was stored';
  exception when check_violation then null;
  end;
  begin
    perform public.save_sealed_secret('a1a1a1a1-0000-0000-0000-000000000001', 'application_secret', 'gateway', 1,
      pg_temp.box(), pg_temp.confirmed(), 'api.together.xyz', null);
    raise exception 'FAIL: a kind this dashboard does not seal was stored';
  exception when check_violation then null;
  end;
end $$;

-- ---------------------------------------------------------------- what the agent reports
do $$
declare
  one uuid := 'a1a1a1a1-0000-0000-0000-000000000001';
  reported jsonb := '[{"kind": "provider_key", "name": "gateway", "version": 4, "state": "applied"}]';
begin
  perform public.record_agent_status(one, null, 'ok', null, 'v', 'c', '{}', 500, p_secrets => reported);
  if (select secrets from installations where id = one) <> reported
     or (select secrets_reported_at from installations where id = one) < now() - interval '1 minute' then
    raise exception 'FAIL: the reported secrets were not stored with when';
  end if;
  update installations set secrets_reported_at = '2026-12-01T00:00:00Z' where id = one;
  -- An older agent sends none: what was reported stays.
  perform public.record_agent_status(one, null, 'ok', null, 'v', 'c', '{}', 500);
  if (select secrets from installations where id = one) <> reported
     or (select secrets_reported_at from installations where id = one) <> '2026-12-01T00:00:00Z' then
    raise exception 'FAIL: a report without secrets changed the reported ones';
  end if;
  perform public.record_agent_status(one, null, 'ok', null, 'v', 'c', '{}', 500, p_secrets => '[]');
  if (select secrets from installations where id = one) <> '[]' then
    raise exception 'FAIL: an empty list did not replace the reported secrets';
  end if;
  begin
    perform public.record_agent_status(one, null, 'ok', null, 'v', 'c', '{}', 500, p_secrets => '{}');
    raise exception 'FAIL: secrets that are not a list were stored';
  exception when check_violation then null;
  end;
end $$;
reset role;

-- ---------------------------------------------------------------- who reads it
set local role service_role;
do $$ begin
  if pg_temp.save(1, null, 'b1b1b1b1-0000-0000-0000-000000000001') <> 'saved' then
    raise exception 'FAIL: B machine''s secret could not be saved';
  end if;
end $$;
reset role;

select pg_temp.act_as('aaaaaaaa-0000-0000-0000-000000000001');
do $$ begin
  -- A member reads what the page shows about their own installations' secrets, never another's.
  if (select count(*) from sealed_secrets) <> 1
     or (select version from sealed_secrets where installation_id = 'a1a1a1a1-0000-0000-0000-000000000001') <> 4
     or exists (select 1 from sealed_secrets where installation_id = 'b1b1b1b1-0000-0000-0000-000000000001') then
    raise exception 'FAIL: a member does not read exactly their own installations'' secrets';
  end if;
  -- Never the ciphertext: only the machine has a use for it.
  begin
    perform ciphertext from sealed_secrets;
    raise exception 'FAIL: a member reads the ciphertext';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

rollback;
