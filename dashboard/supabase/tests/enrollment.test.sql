-- create_installation, consume_enrollment_token and revoke_installation (migration
-- 20261106000000_enrollment_functions.sql). The simultaneous-calls case is in
-- enrollment_concurrency.test.sh.

begin;

insert into auth.users (id, email) values ('aaaaaaaa-0000-0000-0000-000000000001', 'a@example.test');
insert into organizations (id, name) values
  ('a0a0a0a0-0000-0000-0000-00000000000a', 'Org A'),
  ('b0b0b0b0-0000-0000-0000-00000000000b', 'Org B');

-- ---------------------------------------------------------------- who may call them
do $$
declare
  fn text;
  who text;
begin
  foreach fn in array array[
    'public.create_installation(uuid, text, text, integer)',
    'public.consume_enrollment_token(text)',
    'public.revoke_installation(uuid, uuid)'
  ] loop
    foreach who in array array['anon', 'authenticated'] loop
      if has_function_privilege(who, fn, 'execute') then
        raise exception 'FAIL: % can execute %', who, fn;
      end if;
    end loop;
    if not has_function_privilege('service_role', fn, 'execute') then
      raise exception 'FAIL: the service role cannot execute %', fn;
    end if;
  end loop;
end $$;

set local role service_role;

-- ---------------------------------------------------------------- create_installation
do $$
declare
  inst uuid;
  returned_expiry timestamptz;
begin
  select c.installation_id, c.expires_at into inst, returned_expiry
    from public.create_installation('a0a0a0a0-0000-0000-0000-00000000000a', 'Server 1', 'hash-1', 86400) c;
  if returned_expiry not between now() + interval '86399 seconds' and now() + interval '86401 seconds' then
    raise exception 'FAIL: create_installation returned the expiry %, expected 24 hours from now', returned_expiry;
  end if;
  if returned_expiry is distinct from (select expires_at from enrollment_tokens where token_hash = 'hash-1') then
    raise exception 'FAIL: the returned expiry is not the stored one';
  end if;

  if (select state from installations where id = inst) <> 'pending' then
    raise exception 'FAIL: a new installation is not pending';
  end if;
  if (select org_id from installations where id = inst) <> 'a0a0a0a0-0000-0000-0000-00000000000a' then
    raise exception 'FAIL: the installation is in the wrong organization';
  end if;
  if not exists (
    select 1 from enrollment_tokens
    where installation_id = inst and token_hash = 'hash-1' and used_at is null
      and org_id = 'a0a0a0a0-0000-0000-0000-00000000000a'
      and expires_at between now() + interval '86399 seconds' and now() + interval '86401 seconds'
  ) then
    raise exception 'FAIL: the token row is missing, used, or does not expire in 24 hours';
  end if;
end $$;

-- a bad name or lifetime leaves nothing behind (installation and token are all or nothing)
do $$
declare
  installations_before bigint := (select count(*) from installations);
  tokens_before bigint := (select count(*) from enrollment_tokens);
begin
  begin
    perform public.create_installation('a0a0a0a0-0000-0000-0000-00000000000a', '', 'hash-x', 86400);
    raise exception 'FAIL: an empty name was accepted';
  exception when check_violation then null;
  end;
  begin
    perform public.create_installation('a0a0a0a0-0000-0000-0000-00000000000a', 'ok', 'hash-y', 0);
    raise exception 'FAIL: a zero lifetime was accepted';
  exception when check_violation then null;
  end;
  begin
    -- the token insert fails (duplicate hash) after the installation insert succeeded
    perform public.create_installation('a0a0a0a0-0000-0000-0000-00000000000a', 'dup', 'hash-1', 86400);
    raise exception 'FAIL: a duplicate token hash was accepted';
  exception when unique_violation then null;
  end;
  if (select count(*) from installations) <> installations_before
     or (select count(*) from enrollment_tokens) <> tokens_before then
    raise exception 'FAIL: a failed create left rows behind';
  end if;
end $$;

-- ---------------------------------------------------------------- consume_enrollment_token
do $$
declare
  inst uuid := (select installation_id from enrollment_tokens where token_hash = 'hash-1');
  got record;
begin
  -- unknown
  if exists (select 1 from public.consume_enrollment_token('no-such-hash')) then
    raise exception 'FAIL: an unknown token was accepted';
  end if;

  -- good, once
  select * into got from public.consume_enrollment_token('hash-1');
  if got.installation_id is distinct from inst
     or got.org_id is distinct from 'a0a0a0a0-0000-0000-0000-00000000000a' then
    raise exception 'FAIL: consuming returned %, expected installation % in org A', got, inst;
  end if;
  if (select used_at from enrollment_tokens where token_hash = 'hash-1') is null then
    raise exception 'FAIL: a consumed token is not marked used';
  end if;

  -- second time
  if exists (select 1 from public.consume_enrollment_token('hash-1')) then
    raise exception 'FAIL: a token was accepted twice';
  end if;
end $$;

do $$
declare
  inst uuid := (select c.installation_id from public.create_installation('a0a0a0a0-0000-0000-0000-00000000000a', 'Old', 'hash-old', 60) c);
begin
  -- expired: move its expiry into the past (as the superuser would; nothing in the app can)
  reset role;
  update enrollment_tokens set expires_at = now() - interval '1 second' where token_hash = 'hash-old';
  set local role service_role;

  if exists (select 1 from public.consume_enrollment_token('hash-old')) then
    raise exception 'FAIL: an expired token was accepted';
  end if;
  if (select used_at from enrollment_tokens where token_hash = 'hash-old') is not null then
    raise exception 'FAIL: refusing an expired token still marked it used';
  end if;
end $$;

-- ---------------------------------------------------------------- revoke_installation
do $$
declare
  inst uuid := (select c.installation_id from public.create_installation('a0a0a0a0-0000-0000-0000-00000000000a', 'Revoke me', 'hash-rev', 86400) c);
  other uuid := (select c.installation_id from public.create_installation('a0a0a0a0-0000-0000-0000-00000000000a', 'Keep me', 'hash-keep', 86400) c);
begin
  insert into agent_credentials (installation_id, key_hash) values (inst, 'key-rev'), (other, 'key-keep');

  -- wrong organization: refused, nothing changes
  if public.revoke_installation(inst, 'b0b0b0b0-0000-0000-0000-00000000000b') then
    raise exception 'FAIL: revoked an installation through another organization';
  end if;
  if exists (select 1 from agent_credentials where key_hash = 'key-rev' and revoked_at is not null) then
    raise exception 'FAIL: a refused revoke still changed the key';
  end if;

  -- unknown installation
  if public.revoke_installation(gen_random_uuid(), 'a0a0a0a0-0000-0000-0000-00000000000a') then
    raise exception 'FAIL: revoked an installation that does not exist';
  end if;

  -- the real thing
  if not public.revoke_installation(inst, 'a0a0a0a0-0000-0000-0000-00000000000a') then
    raise exception 'FAIL: revoke returned false for a real installation';
  end if;
  if (select revoked_at from agent_credentials where key_hash = 'key-rev') is null then
    raise exception 'FAIL: the key was not revoked';
  end if;
  if (select revoked_at from agent_credentials where key_hash = 'key-keep') is not null then
    raise exception 'FAIL: revoking one installation revoked another one''s key';
  end if;
  -- its unused enrollment token no longer works, the other installation's still does
  if exists (select 1 from public.consume_enrollment_token('hash-rev')) then
    raise exception 'FAIL: a revoked installation could still enroll';
  end if;
  if not exists (select 1 from public.consume_enrollment_token('hash-keep')) then
    raise exception 'FAIL: revoking one installation spent another one''s token';
  end if;

  -- revoking twice keeps the first revocation time
  declare first_time timestamptz := (select revoked_at from agent_credentials where key_hash = 'key-rev');
  begin
    perform public.revoke_installation(inst, 'a0a0a0a0-0000-0000-0000-00000000000a');
    if (select revoked_at from agent_credentials where key_hash = 'key-rev') <> first_time then
      raise exception 'FAIL: a second revoke moved revoked_at';
    end if;
  end;
end $$;

reset role;
rollback;
