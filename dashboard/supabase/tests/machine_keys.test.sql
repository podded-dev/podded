-- machine_keys (migration 20261217000000_machine_keys.sql): the machine keys an agent reports (#286,
-- ADR 16), one row per key, and what an owner or admin decides about each.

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
  ('a1a1a1a1-0000-0000-0000-000000000002', 'a0a0a0a0-0000-0000-0000-00000000000a', 'Machine 2'),
  ('b1b1b1b1-0000-0000-0000-000000000001', 'b0b0b0b0-0000-0000-0000-00000000000b', 'B machine');

-- Real age recipients and their fingerprints (contract/README.md, "Contract 2: `machine_key`").
create function pg_temp.key_one() returns jsonb language sql as $$
  select '{"recipient": "age17skzq8ksmgm688agygthln8657rsne7m3cn8dau4gmnaxy4ytuzq6mvg9a",
           "fingerprint": "1621 f426 e5da ea78 8939 9243 1d76 9033"}'::jsonb $$;
create function pg_temp.key_two() returns jsonb language sql as $$
  select '{"recipient": "age1vgeer9f7gneyklx8hwhxrq3fxurcg5zhm4nzxrvt6ct54xdhy55sjjyp0x",
           "fingerprint": "54fa 1757 4a45 eec0 713a ade2 33ce e992"}'::jsonb $$;
create function pg_temp.key_three() returns jsonb language sql as $$
  select '{"recipient": "age1lfs6vna3qn7kyyj6436nqpf3l2qvd3c05dhn6tcuaqhz6q0cm4vsrvw9cy",
           "fingerprint": "6af8 bc86 2f94 269f a88a 826f 4d0f 9772"}'::jsonb $$;

-- A report from `inst` carrying `machine_key` (null: an agent that sends none).
create function pg_temp.report(inst uuid, machine_key jsonb, applied integer default null) returns boolean
language sql as $$
  select public.record_agent_status(inst, applied, 'ok', null, 'v', 'c', '{}', 500, p_machine_key => machine_key)
$$;

-- The audit entries saying `inst` reported a new key.
create function pg_temp.reported_entries(inst uuid) returns bigint language sql as $$
  select count(*) from public.audit_log
  where action = 'machine_key.reported' and details ->> 'installation_id' = inst::text
$$;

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
  foreach fn in array array['public.confirm_machine_key(uuid, text, uuid)', 'public.dismiss_machine_key(uuid, text, uuid)'] loop
    if has_function_privilege('anon', fn, 'execute') or has_function_privilege('authenticated', fn, 'execute') then
      raise exception 'FAIL: anon or a logged-in user can execute %', fn;
    end if;
    if not has_function_privilege('service_role', fn, 'execute') then
      raise exception 'FAIL: the service role cannot execute %', fn;
    end if;
  end loop;
end $$;

set local role service_role;

-- ---------------------------------------------------------------- a new key: stored, and said once
do $$
declare
  one uuid := 'a1a1a1a1-0000-0000-0000-000000000001';
begin
  if pg_temp.report(one, pg_temp.key_one()) is not true then
    raise exception 'FAIL: a report with a machine key was refused';
  end if;
  if not exists (
    select 1 from machine_keys
    where installation_id = one and recipient = pg_temp.key_one() ->> 'recipient'
      and fingerprint = pg_temp.key_one() ->> 'fingerprint'
      and reported_at > now() - interval '1 minute' and last_reported_at = reported_at
      and confirmed_at is null and confirmed_by is null and superseded_at is null
      and dismissed_at is null and dismissed_by is null
  ) then
    raise exception 'FAIL: the first key was not stored as a pending key';
  end if;
  if not exists (
    select 1 from audit_log
    where org_id = 'a0a0a0a0-0000-0000-0000-00000000000a' and actor_user_id is null
      and action = 'machine_key.reported'
      and details = jsonb_build_object('installation_id', one::text, 'name', 'Machine 1',
                                       'fingerprint', pg_temp.key_one() ->> 'fingerprint')
  ) or pg_temp.reported_entries(one) <> 1 then
    raise exception 'FAIL: a new key was not recorded once in the audit log, by the machine';
  end if;

  -- The same key again: when it was last reported moves, nothing else, and nothing more is logged.
  update machine_keys set reported_at = '2026-12-01T00:00:00Z', last_reported_at = '2026-12-01T00:00:00Z'
   where installation_id = one;
  perform pg_temp.report(one, pg_temp.key_one());
  if not exists (select 1 from machine_keys where installation_id = one
                 and reported_at = '2026-12-01T00:00:00Z' and last_reported_at > now() - interval '1 minute') then
    raise exception 'FAIL: the same key reported again did not move only when it was last reported';
  end if;
  if pg_temp.reported_entries(one) <> 1 then
    raise exception 'FAIL: the same key reported again was logged again';
  end if;

  -- A report without a key, or a refused report, leaves the keys alone.
  perform pg_temp.report(one, null);
  if pg_temp.report('a1a1a1a1-0000-0000-0000-000000000002', pg_temp.key_two(), 99) is not false then
    raise exception 'FAIL: a report for an unknown version was accepted';
  end if;
  if (select count(*) from machine_keys) <> 1 or pg_temp.reported_entries('a1a1a1a1-0000-0000-0000-000000000002') <> 0 then
    raise exception 'FAIL: a report without a key, or a refused one, changed the keys';
  end if;
end $$;

-- ---------------------------------------------------------------- confirming, and a second key
do $$
declare
  one uuid := 'a1a1a1a1-0000-0000-0000-000000000001';
  owner uuid := 'aaaaaaaa-0000-0000-0000-000000000001';
begin
  if public.confirm_machine_key(one, pg_temp.key_two() ->> 'recipient', owner) is not false then
    raise exception 'FAIL: a key the machine never reported was confirmed';
  end if;
  if public.confirm_machine_key(one, pg_temp.key_one() ->> 'recipient', owner) is not true then
    raise exception 'FAIL: a pending key could not be confirmed';
  end if;
  if not exists (select 1 from machine_keys where installation_id = one
                 and recipient = pg_temp.key_one() ->> 'recipient' and confirmed_by = owner
                 and confirmed_at > now() - interval '1 minute' and superseded_at is null) then
    raise exception 'FAIL: the confirmation was not stored with who confirmed it and when';
  end if;
  if public.confirm_machine_key(one, pg_temp.key_one() ->> 'recipient', owner) is not false then
    raise exception 'FAIL: a key that is already confirmed was confirmed again';
  end if;

  -- A second key is kept as pending next to the confirmed one, and said once.
  perform pg_temp.report(one, pg_temp.key_two());
  if not exists (select 1 from machine_keys where installation_id = one
                 and recipient = pg_temp.key_two() ->> 'recipient'
                 and confirmed_at is null and dismissed_at is null)
     or not exists (select 1 from machine_keys where installation_id = one
                    and recipient = pg_temp.key_one() ->> 'recipient' and confirmed_at is not null
                    and superseded_at is null) then
    raise exception 'FAIL: a second key replaced the confirmed one, or was not kept';
  end if;
  if pg_temp.reported_entries(one) <> 2 then
    raise exception 'FAIL: the second key was not recorded once in the audit log';
  end if;

  -- The confirmed key reported again (a stolen agent key: both machines report) loses nothing.
  perform pg_temp.report(one, pg_temp.key_one());
  if not exists (select 1 from machine_keys where installation_id = one
                 and recipient = pg_temp.key_two() ->> 'recipient'
                 and confirmed_at is null and dismissed_at is null) then
    raise exception 'FAIL: a pending key was lost when the confirmed key was reported again';
  end if;

  -- Confirming the second key supersedes the first: at most one confirmed key.
  if public.confirm_machine_key(one, pg_temp.key_two() ->> 'recipient', owner) is not true then
    raise exception 'FAIL: the second key could not be confirmed';
  end if;
  if (select count(*) from machine_keys where installation_id = one
      and confirmed_at is not null and superseded_at is null) <> 1
     or not exists (select 1 from machine_keys where installation_id = one
                    and recipient = pg_temp.key_one() ->> 'recipient'
                    and superseded_at > now() - interval '1 minute') then
    raise exception 'FAIL: confirming a key did not supersede the one confirmed before';
  end if;
  if public.confirm_machine_key(one, pg_temp.key_one() ->> 'recipient', owner) is not false then
    raise exception 'FAIL: a superseded key was confirmed again';
  end if;
end $$;

-- ---------------------------------------------------------------- dismissing
do $$
declare
  one uuid := 'a1a1a1a1-0000-0000-0000-000000000001';
  owner uuid := 'aaaaaaaa-0000-0000-0000-000000000001';
begin
  perform pg_temp.report(one, pg_temp.key_three());
  if public.dismiss_machine_key(one, pg_temp.key_two() ->> 'recipient', owner) is not false then
    raise exception 'FAIL: the confirmed key was dismissed';
  end if;
  if public.dismiss_machine_key(one, pg_temp.key_three() ->> 'recipient', owner) is not true then
    raise exception 'FAIL: a pending key could not be dismissed';
  end if;
  if not exists (select 1 from machine_keys where installation_id = one
                 and recipient = pg_temp.key_three() ->> 'recipient' and dismissed_by = owner
                 and dismissed_at > now() - interval '1 minute' and confirmed_at is null) then
    raise exception 'FAIL: the dismissal was not stored with who dismissed it and when';
  end if;
  if public.dismiss_machine_key(one, pg_temp.key_three() ->> 'recipient', owner) is not false
     or public.confirm_machine_key(one, pg_temp.key_three() ->> 'recipient', owner) is not false then
    raise exception 'FAIL: a dismissed key was dismissed or confirmed again';
  end if;
  -- Reported again, a dismissed key stays dismissed and is not logged as new.
  perform pg_temp.report(one, pg_temp.key_three());
  if not exists (select 1 from machine_keys where installation_id = one
                 and recipient = pg_temp.key_three() ->> 'recipient' and dismissed_at is not null)
     or pg_temp.reported_entries(one) <> 3 then
    raise exception 'FAIL: a dismissed key reported again came back or was logged again';
  end if;

  begin
    update machine_keys set confirmed_at = now() where installation_id = one
      and recipient = pg_temp.key_three() ->> 'recipient';
    raise exception 'FAIL: a key was both confirmed and dismissed';
  exception when check_violation then null;
  end;
  begin
    update machine_keys set superseded_at = now() where installation_id = one
      and recipient = pg_temp.key_three() ->> 'recipient';
    raise exception 'FAIL: a key never confirmed was superseded';
  exception when check_violation then null;
  end;
  begin
    update machine_keys set superseded_at = null where installation_id = one;
    raise exception 'FAIL: two keys were confirmed at once';
  exception when unique_violation then null;
  end;
end $$;

-- ---------------------------------------------------------------- at most 20 pending keys
-- A stolen agent key could report made-up keys on every poll: past 20 waiting, new ones are dropped.
do $$
declare
  two uuid := 'a1a1a1a1-0000-0000-0000-000000000002';
  i integer;
begin
  for i in 1..25 loop
    if pg_temp.report(two, jsonb_build_object(
         'recipient', 'age1' || repeat('q', 57) || substr('023456789acdefghjklmnpqrstuvwxyz', i, 1),
         'fingerprint', '0000 0000 0000 0000 0000 0000 0000 ' || lpad(to_hex(i), 4, '0'))) is not true then
      raise exception 'FAIL: a report past the cap was refused';
    end if;
  end loop;
  if (select count(*) from machine_keys where installation_id = two) <> 20
     or pg_temp.reported_entries(two) <> 20 then
    raise exception 'FAIL: more than 20 pending keys were stored or logged';
  end if;
  -- One decided frees a place.
  perform public.dismiss_machine_key(two, 'age1' || repeat('q', 57) || '0', null);
  perform pg_temp.report(two, pg_temp.key_one());
  if (select count(*) from machine_keys where installation_id = two) <> 21 then
    raise exception 'FAIL: a key decided on did not free a place for a new one';
  end if;
end $$;

-- ---------------------------------------------------------------- only keys of the right shape
do $$
declare
  bad jsonb;
begin
  foreach bad in array array[
    pg_temp.key_one() || '{"recipient": "AGE17SKZQ8KSMGM688AGYGTHLN8657RSNE7M3CN8DAU4GMNAXY4YTUZQ6MVG9A"}',
    pg_temp.key_one() || '{"recipient": "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl"}',
    pg_temp.key_one() || '{"fingerprint": "1621f426e5daea78893992431d769033"}',
    pg_temp.key_one() - 'fingerprint'
  ] loop
    begin
      perform pg_temp.report('b1b1b1b1-0000-0000-0000-000000000001', bad);
      raise exception 'FAIL: a machine key of the wrong shape was stored: %', bad;
    exception when check_violation or not_null_violation then null;
    end;
  end loop;
end $$;
reset role;

-- ---------------------------------------------------------------- who reads it
set local role service_role;
do $$ begin perform pg_temp.report('b1b1b1b1-0000-0000-0000-000000000001', pg_temp.key_one()); end $$;
reset role;

select pg_temp.act_as('aaaaaaaa-0000-0000-0000-000000000001');
do $$ begin
  if exists (select 1 from machine_keys where installation_id = 'b1b1b1b1-0000-0000-0000-000000000001')
     or (select count(*) from machine_keys where installation_id = 'a1a1a1a1-0000-0000-0000-000000000001') <> 3 then
    raise exception 'FAIL: a member does not read exactly their own installations'' machine keys';
  end if;
end $$;
reset role;

select pg_temp.act_as('bbbbbbbb-0000-0000-0000-000000000001');
do $$ begin
  if exists (select 1 from machine_keys where installation_id::text like 'a1a1a1a1%') then
    raise exception 'FAIL: a member of another organization reads a machine key';
  end if;
end $$;
reset role;

rollback;
