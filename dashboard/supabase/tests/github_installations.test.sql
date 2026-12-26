-- GitHub App installations and the connect flow's state (migration 20261201000000_github_installations.sql,
-- #243). Access by role is in rls.test.sql; this is about what the tables accept.

begin;

insert into auth.users (id, email) values ('aaaaaaaa-0000-0000-0000-000000000001', 'a@example.test');
insert into organizations (id, name) values
  ('a0a0a0a0-0000-0000-0000-00000000000a', 'Org A'),
  ('b0b0b0b0-0000-0000-0000-00000000000b', 'Org B');

set local role service_role;

-- ------------------------------------------------- one organization per installation
do $$ begin
  insert into github_installations (org_id, installation_id, account_login, account_type)
    values ('a0a0a0a0-0000-0000-0000-00000000000a', 42, 'acme', 'Organization');
  begin
    insert into github_installations (org_id, installation_id, account_login, account_type)
      values ('b0b0b0b0-0000-0000-0000-00000000000b', 42, 'acme', 'Organization');
    raise exception 'FAIL: a second organization claimed the same installation';
  exception when unique_violation then null; end;

  -- One organization may connect several GitHub accounts.
  insert into github_installations (org_id, installation_id, account_login, account_type)
    values ('a0a0a0a0-0000-0000-0000-00000000000a', 43, 'jane', 'User');
end $$;

-- ------------------------------------------------- what is refused
do $$
declare stmt text;
begin
  foreach stmt in array array[
    $q$insert into github_installations (org_id, installation_id, account_login, account_type)
       values ('a0a0a0a0-0000-0000-0000-00000000000a', 0, 'acme', 'Organization')$q$,
    $q$insert into github_installations (org_id, installation_id, account_login, account_type)
       values ('a0a0a0a0-0000-0000-0000-00000000000a', 44, 'acme', 'Bot')$q$,
    $q$insert into github_installations (org_id, installation_id, account_login, account_type)
       values ('a0a0a0a0-0000-0000-0000-00000000000a', 45, '', 'User')$q$,
    $q$insert into github_installations (org_id, installation_id, app, account_login, account_type)
       values ('a0a0a0a0-0000-0000-0000-00000000000a', 46, 'other', 'acme', 'User')$q$,
    -- The state is stored hashed: anything but a SHA-256 in hex is refused.
    $q$insert into github_connect_states (state_hash, org_id, user_id, expires_at)
       values ('plain-state', 'a0a0a0a0-0000-0000-0000-00000000000a',
               'aaaaaaaa-0000-0000-0000-000000000001', now())$q$
  ] loop
    begin
      execute stmt;
      raise exception 'FAIL: accepted: %', stmt;
    exception when check_violation then null; end;
  end loop;
end $$;

-- ------------------------------------------------- both go with their organization
do $$ begin
  insert into github_connect_states (state_hash, org_id, user_id, expires_at)
    values (repeat('c', 64), 'a0a0a0a0-0000-0000-0000-00000000000a',
            'aaaaaaaa-0000-0000-0000-000000000001', now() + interval '10 minutes');
  delete from organizations where id = 'a0a0a0a0-0000-0000-0000-00000000000a';
  if exists (select 1 from github_installations) or exists (select 1 from github_connect_states) then
    raise exception 'FAIL: GitHub rows outlived their organization';
  end if;
end $$;

reset role;
rollback;
