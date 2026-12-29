-- The installations list page (app/(app)/installations) runs two queries of its own as the logged-in
-- user, and one for what needs attention (#23), which the menu and the Overview run too. None has an
-- organization filter, so row level security is the only thing keeping organizations apart. This runs
-- those queries as a user of each organization.
-- Keep the column lists below in step with lib/installations/list.ts and load-attention.ts.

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
insert into installations (id, org_id, name, created_at) values
  ('a1a1a1a1-0000-0000-0000-000000000001', 'a0a0a0a0-0000-0000-0000-00000000000a', 'A older', now() - interval '2 days'),
  ('a1a1a1a1-0000-0000-0000-000000000002', 'a0a0a0a0-0000-0000-0000-00000000000a', 'A newer', now() - interval '1 day'),
  ('b1b1b1b1-0000-0000-0000-000000000001', 'b0b0b0b0-0000-0000-0000-00000000000b', 'B only', now());
insert into settings_versions (installation_id, version, settings) values
  ('a1a1a1a1-0000-0000-0000-000000000002', 1, '{}'),
  ('a1a1a1a1-0000-0000-0000-000000000002', 2, '{}'),
  ('b1b1b1b1-0000-0000-0000-000000000001', 7, '{}');

-- What needs attention, one of each per organization. The names say whose they are.
insert into status_reports (installation_id, state, error) values
  ('a1a1a1a1-0000-0000-0000-000000000002', 'error', '{"code": "a"}'),
  ('b1b1b1b1-0000-0000-0000-000000000001', 'error', '{"code": "b"}');
insert into machine_keys (installation_id, recipient, fingerprint) values
  ('a1a1a1a1-0000-0000-0000-000000000002', 'age17skzq8ksmgm688agygthln8657rsne7m3cn8dau4gmnaxy4ytuzq6mvg9a',
   '1621 f426 e5da ea78 8939 9243 1d76 9033'),
  ('b1b1b1b1-0000-0000-0000-000000000001', 'age1vgeer9f7gneyklx8hwhxrq3fxurcg5zhm4nzxrvt6ct54xdhy55sjjyp0x',
   '54fa 1757 4a45 eec0 713a ade2 33ce e992');
insert into blocked_host_dismissals (installation_id, role, host, dismissed_through) values
  ('a1a1a1a1-0000-0000-0000-000000000002', 'a', 'a.example.com', now()),
  ('b1b1b1b1-0000-0000-0000-000000000001', 'b', 'b.example.com', now());

-- The rows the attention query embeds, as one text: every installation, with the newest report of each.
create function pg_temp.attention() returns text language sql as $$
  select string_agg(concat_ws('/', r.error ->> 'code', left(k.fingerprint, 4), d.role, s.version), ',')
    from (select id, state, last_seen_at, applied_version, pods, repos, secrets, secrets_reported_at,
                 blocked_hosts, release_version, target_release_version, target_release_at, revoked_at
            from public.installations) i
    join lateral (select error, selfcheck from public.status_reports
                   where installation_id = i.id order by reported_at desc, id desc limit 1) r on true
    left join lateral (select recipient, fingerprint, reported_at, last_reported_at, confirmed_at,
                              confirmed_by, superseded_at, dismissed_at
                         from public.machine_keys where installation_id = i.id) k on true
    left join lateral (select role, host, dismissed_through
                         from public.blocked_host_dismissals where installation_id = i.id) d on true
    left join lateral (select version, fingerprint, destination, saved_at, removed_at
                         from public.sealed_secrets
                        where installation_id = i.id and kind = 'provider_key' and name = 'gateway') s on true
$$;

create function pg_temp.act_as(uid text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', uid)::text, true);
  set local role authenticated;
end $$;

-- ---------------------------------------------------------------- user A
select pg_temp.act_as('aaaaaaaa-0000-0000-0000-000000000001');
do $$
declare
  names text[];
  versions int[];
begin
  -- query 1: the list, newest first
  select array_agg(name order by created_at desc) into names
    from (select id, name, state, last_seen_at, applied_version, agent_version, created_at from installations) i;
  if names is distinct from array['A newer', 'A older'] then
    raise exception 'FAIL: user A sees installations %, expected [A newer, A older]', names;
  end if;

  -- query 2: versions for the ids the page asks about. Asking for org B's id as well must add nothing.
  select array_agg(version order by version) into versions
    from (select installation_id, version from settings_versions
          where installation_id in ('a1a1a1a1-0000-0000-0000-000000000001',
                                    'a1a1a1a1-0000-0000-0000-000000000002',
                                    'b1b1b1b1-0000-0000-0000-000000000001')) v;
  if versions is distinct from array[1, 2] then
    raise exception 'FAIL: user A sees settings versions %, expected [1, 2]', versions;
  end if;

  -- query 3: what needs attention
  if pg_temp.attention() is distinct from 'a/1621/a' then
    raise exception 'FAIL: user A sees attention rows %, expected a/1621/a', pg_temp.attention();
  end if;
end $$;
reset role;

-- ---------------------------------------------------------------- user B
select pg_temp.act_as('bbbbbbbb-0000-0000-0000-000000000001');
do $$
declare
  names text[];
  versions int[];
begin
  select array_agg(name order by created_at desc) into names
    from (select id, name, state, last_seen_at, applied_version, agent_version, created_at from installations) i;
  if names is distinct from array['B only'] then
    raise exception 'FAIL: user B sees installations %, expected [B only]', names;
  end if;

  select array_agg(version order by version) into versions
    from (select installation_id, version from settings_versions
          where installation_id in ('a1a1a1a1-0000-0000-0000-000000000001',
                                    'a1a1a1a1-0000-0000-0000-000000000002',
                                    'b1b1b1b1-0000-0000-0000-000000000001')) v;
  if versions is distinct from array[7] then
    raise exception 'FAIL: user B sees settings versions %, expected [7]', versions;
  end if;

  -- query 3: what needs attention
  if pg_temp.attention() is distinct from 'b/54fa/b' then
    raise exception 'FAIL: user B sees attention rows %, expected b/54fa/b', pg_temp.attention();
  end if;
end $$;
reset role;

rollback;
