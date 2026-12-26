-- application_secret_use (migration 20261221000000_application_secret_use.sql): which pods used which
-- application secret, and when (#302, ADR 17 §8). record_agent_status keeps the latest `last_used` the
-- agent reported per installation, secret and pod, so a restart of the broker, whose counts start again
-- from zero, never loses it.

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

-- Machine 1 reports `secrets`.
create function pg_temp.report(secrets jsonb) returns void language sql as $$
  select public.record_agent_status('a1a1a1a1-0000-0000-0000-000000000001', null, 'ok', null, 'v', 'c', '{}',
                                    500, p_secrets => secrets) $$;
-- STRIPE_KEY as reported, used by `pods` since `since`.
create function pg_temp.stripe(since text, pods jsonb) returns jsonb language sql as $$
  select jsonb_build_object('kind', 'application_secret', 'name', 'STRIPE_KEY', 'source', 'dashboard',
                            'version', 1, 'state', 'applied',
                            'use', jsonb_build_object('since', since, 'pods', pods)) $$;
create function pg_temp.used(pod text, injected integer, last_used text) returns jsonb language sql as $$
  select jsonb_build_object('pod', pod, 'injected', injected, 'refused', 0, 'last_used', last_used) $$;
-- When Machine 1's STRIPE_KEY was last used by `pod`, as kept.
create function pg_temp.last_used(pod text, name text default 'STRIPE_KEY') returns timestamptz language sql as $$
  select last_used from public.application_secret_use
   where installation_id = 'a1a1a1a1-0000-0000-0000-000000000001' and name = $2 and pod_id = $1 $$;

create function pg_temp.act_as(uid text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', uid)::text, true);
  set local role authenticated;
end $$;

grant execute on all functions in schema pg_temp to public;

-- ---------------------------------------------------------------- what is kept
set local role service_role;
do $$
begin
  -- Two pods used it; a pod whose placeholder was only refused has no last use, and is not kept.
  perform pg_temp.report(jsonb_build_array(
    pg_temp.stripe('2026-12-20T08:00:00Z', jsonb_build_array(
      pg_temp.used('alice-backend', 12, '2026-12-20T09:30:00Z'),
      pg_temp.used('carol-backend', 1, '2026-12-20T08:15:00Z'),
      jsonb_build_object('pod', 'eve-backend', 'injected', 0, 'refused', 3, 'last_used', null))),
    '{"kind": "application_secret", "name": "SENTRY_AUTH_TOKEN", "source": null, "version": null,
      "state": "value_missing"}'::jsonb,
    '{"kind": "provider_key", "name": "gateway", "source": "dashboard", "version": 2, "state": "applied"}'::jsonb));
  if pg_temp.last_used('alice-backend') <> '2026-12-20T09:30:00Z'
     or pg_temp.last_used('carol-backend') <> '2026-12-20T08:15:00Z' then
    raise exception 'FAIL: the last uses reported were not kept';
  end if;
  if (select count(*) from public.application_secret_use) <> 2 then
    raise exception 'FAIL: a pod that never sent the value, or a secret with no use, was kept';
  end if;

  -- The broker restarted: its counts start from zero. carol has not used it since: her last use stays.
  perform pg_temp.report(jsonb_build_array(
    pg_temp.stripe('2026-12-20T10:00:00Z', jsonb_build_array(
      pg_temp.used('alice-backend', 1, '2026-12-20T10:05:00Z')))));
  if pg_temp.last_used('alice-backend') <> '2026-12-20T10:05:00Z'
     or pg_temp.last_used('carol-backend') <> '2026-12-20T08:15:00Z' then
    raise exception 'FAIL: a restarted broker''s counts lost or did not replace a last use';
  end if;

  -- An older time never replaces a newer one (a report sent late, a clock set back).
  perform pg_temp.report(jsonb_build_array(
    pg_temp.stripe('2026-12-20T08:00:00Z', jsonb_build_array(
      pg_temp.used('alice-backend', 12, '2026-12-20T09:30:00Z')))));
  if pg_temp.last_used('alice-backend') <> '2026-12-20T10:05:00Z' then
    raise exception 'FAIL: an older last use replaced a newer one';
  end if;

  -- A report without secrets, or without use, changes nothing.
  perform public.record_agent_status('a1a1a1a1-0000-0000-0000-000000000001', null, 'ok', null, 'v', 'c', '{}', 500);
  perform pg_temp.report('[]');
  if (select count(*) from public.application_secret_use) <> 2 then
    raise exception 'FAIL: a report without use changed the last uses';
  end if;
end $$;
reset role;

-- ---------------------------------------------------------------- who reads it
insert into public.application_secret_use (installation_id, name, pod_id, last_used) values
  ('b1b1b1b1-0000-0000-0000-000000000001', 'STRIPE_KEY', 'bob', '2026-12-20T09:00:00Z');

select pg_temp.act_as('aaaaaaaa-0000-0000-0000-000000000001');
do $$
begin
  if (select count(*) from public.application_secret_use) <> 2
     or exists (select 1 from public.application_secret_use
                where installation_id = 'b1b1b1b1-0000-0000-0000-000000000001') then
    raise exception 'FAIL: a member does not read exactly their installations'' last uses';
  end if;
  begin
    delete from public.application_secret_use;
    raise exception 'FAIL: a member could delete last uses';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

-- ---------------------------------------------------------------- what may be stored
do $$
begin
  begin
    insert into public.application_secret_use (installation_id, name, pod_id, last_used) values
      ('a1a1a1a1-0000-0000-0000-000000000001', 'STRIPE-KEY', 'alice-backend', now());
    raise exception 'FAIL: a name that is not an environment variable was stored';
  exception when check_violation then null;
  end;
  begin
    insert into public.application_secret_use (installation_id, name, pod_id, last_used) values
      ('a1a1a1a1-0000-0000-0000-000000000001', 'STRIPE_KEY', 'Alice Backend', now());
    raise exception 'FAIL: a pod id that is not one was stored';
  exception when check_violation then null;
  end;
  -- An installation's last uses go with it.
  delete from public.installations where id = 'b1b1b1b1-0000-0000-0000-000000000001';
  if exists (select 1 from public.application_secret_use
             where installation_id = 'b1b1b1b1-0000-0000-0000-000000000001') then
    raise exception 'FAIL: a deleted installation''s last uses were kept';
  end if;
end $$;

rollback;
