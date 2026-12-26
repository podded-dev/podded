-- The client's sealed secrets per installation (migration 20261119000000_installation_credentials.sql):
-- today the model gateway's provider key (#186, ADR 11). Ciphertext only, one row per kind.

begin;

insert into organizations (id, name) values ('a0a0a0a0-0000-0000-0000-00000000000a', 'Org A');
insert into installations (id, org_id, name) values
  ('a1a1a1a1-0000-0000-0000-000000000001', 'a0a0a0a0-0000-0000-0000-00000000000a', 'Machine 1'),
  ('a1a1a1a1-0000-0000-0000-000000000002', 'a0a0a0a0-0000-0000-0000-00000000000a', 'Machine 2');

set local role service_role;

-- ------------------------------------------------- one row per kind per installation
do $$
declare
  one uuid := 'a1a1a1a1-0000-0000-0000-000000000001';
  two uuid := 'a1a1a1a1-0000-0000-0000-000000000002';
  sealed text := 'v1:QUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUE=';
begin
  insert into installation_credentials (installation_id, kind, sealed)
    values (one, 'gateway_provider_key', sealed), (two, 'gateway_provider_key', sealed);

  begin
    insert into installation_credentials (installation_id, kind, sealed)
      values (one, 'gateway_provider_key', sealed);
    raise exception 'FAIL: the same kind was stored twice for one installation';
  exception when unique_violation then null; end;

  -- Replacing the secret is an update of that one row.
  update installation_credentials set sealed = 'v2:QkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkI='
    where installation_id = one and kind = 'gateway_provider_key';
  if (select count(*) from installation_credentials where installation_id = one) <> 1 then
    raise exception 'FAIL: replacing the secret did not leave exactly one row';
  end if;
end $$;

-- ------------------------------------------------- only a sealed record is accepted
do $$
declare
  one uuid := 'a1a1a1a1-0000-0000-0000-000000000001';
  bad text;
begin
  foreach bad in array array[
    'tok-0123456789abcdef',                        -- the key itself, unsealed
    'QUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFB',            -- base64 with no version in front
    'v0:QUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFB',         -- v0 is not a version
    'v1:not base64!',
    'v1:'                                          -- a version and nothing sealed
  ] loop
    begin
      insert into installation_credentials (installation_id, kind, sealed)
        values (one, 'other_kind_' || md5(bad), bad);
      raise exception 'FAIL: % was accepted as a sealed secret', bad;
    exception when check_violation then null; end;
  end loop;
end $$;

-- ------------------------------------------------- an unknown kind is refused
do $$ begin
  begin
    insert into installation_credentials (installation_id, kind, sealed)
      values ('a1a1a1a1-0000-0000-0000-000000000002', 'ssh_deploy_key',
              'v1:QUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUE=');
    raise exception 'FAIL: an unknown kind of secret was accepted';
  exception when check_violation then null; end;
end $$;

-- ------------------------------------------------- the secret goes with its installation
do $$
declare two uuid := 'a1a1a1a1-0000-0000-0000-000000000002';
begin
  delete from installations where id = two;
  if exists (select 1 from installation_credentials where installation_id = two) then
    raise exception 'FAIL: the secret outlived the installation it belongs to';
  end if;
end $$;

reset role;
rollback;
