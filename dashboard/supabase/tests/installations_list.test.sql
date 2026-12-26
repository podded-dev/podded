-- The installations list page (app/(app)/installations) runs exactly two queries as the logged-in
-- user and has no organization filter of its own, so row level security is the only thing keeping
-- organizations apart. This runs those queries as a user of each organization.
-- Keep the column lists below in step with lib/installations/list.ts.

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
end $$;
reset role;

rollback;
