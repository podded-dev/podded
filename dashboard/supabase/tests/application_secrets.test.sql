-- Application secrets sealed in the browser (migration 20261220000000_application_secrets.sql, #301,
-- ADR 17 §7): stored like the provider key, with their sealed list of bound hosts in place of one
-- destination.

begin;

insert into auth.users (id, email) values ('aaaaaaaa-0000-0000-0000-000000000001', 'a@example.test');
insert into organizations (id, name) values ('a0a0a0a0-0000-0000-0000-00000000000a', 'Org A');
insert into memberships (org_id, user_id, role) values
  ('a0a0a0a0-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-000000000001', 'admin');
insert into installations (id, org_id, name) values
  ('a1a1a1a1-0000-0000-0000-000000000001', 'a0a0a0a0-0000-0000-0000-00000000000a', 'Machine 1');
insert into machine_keys (installation_id, recipient, fingerprint, confirmed_at) values
  ('a1a1a1a1-0000-0000-0000-000000000001', 'age17skzq8ksmgm688agygthln8657rsne7m3cn8dau4gmnaxy4ytuzq6mvg9a',
   '1621 f426 e5da ea78 8939 9243 1d76 9033', now());

create function pg_temp.box() returns text language sql as $$
  select E'-----BEGIN AGE ENCRYPTED FILE-----\n' || repeat('Q', 64) || E'\nAAAA\n-----END AGE ENCRYPTED FILE-----\n' $$;

-- Machine 1's application secret `name` at `version`, sealed for `hosts` (and `destination`).
create function pg_temp.save(name text, version integer, hosts text[], destination text default null,
                             kind text default 'application_secret') returns text language sql as $$
  select public.save_sealed_secret(
    'a1a1a1a1-0000-0000-0000-000000000001', kind, name, version, pg_temp.box(),
    '1621 f426 e5da ea78 8939 9243 1d76 9033', destination, 'aaaaaaaa-0000-0000-0000-000000000001', hosts) $$;

create function pg_temp.refused(name text, version integer, hosts text[], destination text default null,
                                kind text default 'application_secret') returns boolean
language plpgsql as $$
begin
  perform pg_temp.save(name, version, hosts, destination, kind);
  return false;
exception when check_violation then
  return true;
end $$;

grant execute on all functions in schema pg_temp to public;

set local role service_role;

-- ---------------------------------------------------------------- stored with its bound hosts
do $$ begin
  if pg_temp.save('STRIPE_KEY', 1, array['api.stripe.com', 'files.stripe.com']) <> 'saved' then
    raise exception 'FAIL: an application secret could not be saved';
  end if;
  if (select bound_hosts from sealed_secrets where name = 'STRIPE_KEY')
       <> array['api.stripe.com', 'files.stripe.com']
     or (select destination from sealed_secrets where name = 'STRIPE_KEY') is not null then
    raise exception 'FAIL: the bound hosts were not stored as sealed';
  end if;
  -- Replaced at the next version, with other hosts; a removal keeps the version. (Each call is its own
  -- statement: the operands of `or` are evaluated in no set order.)
  if pg_temp.save('STRIPE_KEY', 2, array['api.stripe.com']) <> 'saved' then
    raise exception 'FAIL: a replaced value was not saved';
  end if;
  if (select bound_hosts from sealed_secrets where name = 'STRIPE_KEY') <> array['api.stripe.com'] then
    raise exception 'FAIL: a replaced value did not replace the bound hosts';
  end if;
  if not public.remove_sealed_secret('a1a1a1a1-0000-0000-0000-000000000001', 'application_secret',
                                     'STRIPE_KEY', 'aaaaaaaa-0000-0000-0000-000000000001') then
    raise exception 'FAIL: an application secret could not be removed';
  end if;
  if pg_temp.save('STRIPE_KEY', 2, array['api.stripe.com']) <> 'changed' then
    raise exception 'FAIL: a removed version was saved again';
  end if;
  if pg_temp.save('STRIPE_KEY', 3, array['api.stripe.com']) <> 'saved' then
    raise exception 'FAIL: the version after a removal was refused';
  end if;
end $$;

-- ---------------------------------------------------------------- each kind has exactly its own
do $$
declare
  bad text;
begin
  -- Each list's hosts, separated by spaces.
  foreach bad in array array[
    'api.stripe.com api.stripe.com',    -- twice
    'files.stripe.com api.stripe.com',  -- not sorted
    '*.stripe.com',                     -- a wildcard
    'api.stripe.com:443',               -- a port
    '10.0.0.1',                         -- an IP address
    'API.STRIPE.COM',                   -- uppercase
    'h00.x.io h01.x.io h02.x.io h03.x.io h04.x.io h05.x.io h06.x.io h07.x.io h08.x.io h09.x.io h10.x.io'
  ] loop
    if not pg_temp.refused('SENTRY_DSN', 1, string_to_array(bad, ' ')) then
      raise exception 'FAIL: bound hosts % were stored', bad;
    end if;
  end loop;
  if not pg_temp.refused('SENTRY_DSN', 1, array[]::text[]) then
    raise exception 'FAIL: an application secret without a bound host was stored';
  end if;
  if not pg_temp.refused('SENTRY_DSN', 1, null) then
    raise exception 'FAIL: an application secret without its bound hosts was stored';
  end if;
  if not pg_temp.refused('SENTRY_DSN', 1, array['sentry.io'], 'sentry.io') then
    raise exception 'FAIL: an application secret with a destination was stored';
  end if;
  if not pg_temp.refused('SENTRY-DSN', 1, array['sentry.io']) then
    raise exception 'FAIL: an application secret named as no environment variable was stored';
  end if;
  if not pg_temp.refused('gateway', 1, array['api.together.xyz'], 'api.together.xyz', 'provider_key') then
    raise exception 'FAIL: a provider key with bound hosts was stored';
  end if;
  if not pg_temp.refused('SENTRY_DSN', 1, array['sentry.io'], null, 'another_kind') then
    raise exception 'FAIL: a kind nobody seals was stored';
  end if;
  if exists (select 1 from sealed_secrets where name in ('SENTRY_DSN', 'SENTRY-DSN')) then
    raise exception 'FAIL: a refused secret left a row';
  end if;
end $$;
reset role;

-- ---------------------------------------------------------------- members read the bound hosts
select set_config('request.jwt.claims', '{"sub":"aaaaaaaa-0000-0000-0000-000000000001"}', true);
set local role authenticated;
do $$ begin
  if (select bound_hosts from sealed_secrets where name = 'STRIPE_KEY') <> array['api.stripe.com'] then
    raise exception 'FAIL: a member does not read the bound hosts';
  end if;
end $$;
reset role;

rollback;
