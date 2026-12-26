-- enroll_installation (migration 20261106120000_enroll_installation_fn.sql): the agent's first call.
-- The simultaneous-calls case is in enroll_installation_concurrency.test.sh and the race with a
-- revoke in enrollment_revoke_race.test.sh.

begin;

insert into organizations (id, name) values
  ('a0a0a0a0-0000-0000-0000-00000000000a', 'Org A');

-- ---------------------------------------------------------------- who may call it
do $$ begin
  if has_function_privilege('anon', 'public.enroll_installation(text, text, text, text)', 'execute')
     or has_function_privilege('authenticated', 'public.enroll_installation(text, text, text, text)', 'execute') then
    raise exception 'FAIL: anon or a logged-in user can execute enroll_installation';
  end if;
  if not has_function_privilege('service_role', 'public.enroll_installation(text, text, text, text)', 'execute') then
    raise exception 'FAIL: the service role cannot execute enroll_installation';
  end if;
end $$;

set local role service_role;

-- ---------------------------------------------------------------- the good path
do $$
declare
  inst uuid;
  got uuid;
begin
  select c.installation_id into inst
    from public.create_installation('a0a0a0a0-0000-0000-0000-00000000000a', 'Server 1', 'tok-1', 86400) c;

  select e.installation_id into got from public.enroll_installation('tok-1', 'key-1', '0.3.1', '1.2.0') e;
  if got is distinct from inst then
    raise exception 'FAIL: enrolling returned %, expected %', got, inst;
  end if;

  if not exists (select 1 from agent_credentials where installation_id = inst and key_hash = 'key-1' and revoked_at is null) then
    raise exception 'FAIL: no live agent key was created';
  end if;
  if not exists (
    select 1 from installations
    where id = inst and state = 'connected' and agent_version = '0.3.1' and chart_version = '1.2.0'
      and last_seen_at is not null and last_seen_at > now() - interval '1 minute'
  ) then
    raise exception 'FAIL: the installation is not connected with the reported versions';
  end if;
  if (select used_at from enrollment_tokens where token_hash = 'tok-1') is null then
    raise exception 'FAIL: the token was not spent';
  end if;

  -- replay: nothing is returned, nothing is created
  if exists (select 1 from public.enroll_installation('tok-1', 'key-2', '9.9.9', '9.9.9')) then
    raise exception 'FAIL: a token enrolled twice';
  end if;
  if (select count(*) from agent_credentials where installation_id = inst) <> 1 then
    raise exception 'FAIL: a replay created a second key';
  end if;
  if (select agent_version from installations where id = inst) <> '0.3.1' then
    raise exception 'FAIL: a replay changed the reported versions';
  end if;
end $$;

-- ---------------------------------------------------------------- tokens that must not work
do $$
declare
  keys_before bigint := (select count(*) from agent_credentials);
  inst uuid;
begin
  if exists (select 1 from public.enroll_installation('no-such-token', 'key-x', 'v', 'v')) then
    raise exception 'FAIL: an unknown token enrolled';
  end if;

  select c.installation_id into inst
    from public.create_installation('a0a0a0a0-0000-0000-0000-00000000000a', 'Old', 'tok-old', 60) c;
  reset role;
  update enrollment_tokens set expires_at = now() - interval '1 second' where token_hash = 'tok-old';
  set local role service_role;
  if exists (select 1 from public.enroll_installation('tok-old', 'key-old', 'v', 'v')) then
    raise exception 'FAIL: an expired token enrolled';
  end if;
  if (select state from installations where id = inst) <> 'pending' then
    raise exception 'FAIL: a refused enrollment changed the installation';
  end if;

  -- revoked before it ever enrolled: the revoke spent its token
  select c.installation_id into inst
    from public.create_installation('a0a0a0a0-0000-0000-0000-00000000000a', 'Revoked', 'tok-rev', 86400) c;
  perform public.revoke_installation(inst, 'a0a0a0a0-0000-0000-0000-00000000000a');
  if exists (select 1 from public.enroll_installation('tok-rev', 'key-rev', 'v', 'v')) then
    raise exception 'FAIL: a revoked installation enrolled';
  end if;

  if (select count(*) from agent_credentials) <> keys_before then
    raise exception 'FAIL: a refused enrollment created a key';
  end if;
end $$;

-- ---------------------------------------------------------------- all or nothing
do $$
declare
  inst uuid;
begin
  select c.installation_id into inst
    from public.create_installation('a0a0a0a0-0000-0000-0000-00000000000a', 'Atomic', 'tok-atomic', 86400) c;
  begin
    -- 'key-1' already exists, so creating the key fails AFTER the token was spent in this call
    perform public.enroll_installation('tok-atomic', 'key-1', 'v', 'v');
    raise exception 'FAIL: a duplicate key hash was accepted';
  exception when unique_violation then null;
  end;
  if (select used_at from enrollment_tokens where token_hash = 'tok-atomic') is not null then
    raise exception 'FAIL: a failed enrollment still spent the token';
  end if;
  if (select state from installations where id = inst) <> 'pending' then
    raise exception 'FAIL: a failed enrollment changed the installation';
  end if;
  -- and the token still works afterwards
  if not exists (select 1 from public.enroll_installation('tok-atomic', 'key-fresh', 'v', 'v')) then
    raise exception 'FAIL: the token no longer works after a failed attempt';
  end if;
end $$;

reset role;
rollback;
