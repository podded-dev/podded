-- Connect links and each developer's own MCP token (migration 20261223000000_mcp_connect.sql, #347,
-- ADR 20): a link is single use and expires, stored hashed; what it stores is sealed for its pod only;
-- deleting a pod removes its tokens.

begin;

insert into auth.users (id, email) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'a@example.test'),
  ('bbbbbbbb-0000-0000-0000-000000000002', 'b@example.test');
insert into organizations (id, name) values
  ('a0a0a0a0-0000-0000-0000-00000000000a', 'Org A'),
  ('b0b0b0b0-0000-0000-0000-00000000000b', 'Org B');
insert into memberships (org_id, user_id, role) values
  ('a0a0a0a0-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-000000000001', 'admin'),
  ('b0b0b0b0-0000-0000-0000-00000000000b', 'bbbbbbbb-0000-0000-0000-000000000002', 'owner');
insert into installations (id, org_id, name) values
  ('a1a1a1a1-0000-0000-0000-000000000001', 'a0a0a0a0-0000-0000-0000-00000000000a', 'Machine 1');
insert into machine_keys (installation_id, recipient, fingerprint, confirmed_at) values
  ('a1a1a1a1-0000-0000-0000-000000000001', 'age17skzq8ksmgm688agygthln8657rsne7m3cn8dau4gmnaxy4ytuzq6mvg9a',
   '1621 f426 e5da ea78 8939 9243 1d76 9033', now());
insert into settings_versions (installation_id, version, settings) values
  ('a1a1a1a1-0000-0000-0000-000000000001', 1,
   '{"roles": [], "pods": [{"id": "alice-backend"}, {"id": "bob-data"}]}');

create function pg_temp.box() returns text language sql as $$
  select E'-----BEGIN AGE ENCRYPTED FILE-----\n' || repeat('Q', 64) || E'\nAAAA\n-----END AGE ENCRYPTED FILE-----\n' $$;

-- A link for `pod` of Machine 1, whose token hashes to `hash` (64 hex characters).
create function pg_temp.link(pod text, hash text, ttl integer default 86400) returns timestamptz language sql as $$
  select public.create_mcp_connect_link('a1a1a1a1-0000-0000-0000-000000000001', pod, hash, ttl,
                                        'aaaaaaaa-0000-0000-0000-000000000001') $$;

-- What a developer's browser sends through the link `hash`: the token `name` at `version`.
create function pg_temp.connect(hash text, name text, version integer default 1,
                                fingerprint text default '1621 f426 e5da ea78 8939 9243 1d76 9033')
returns text language sql as $$
  select public.connect_mcp_tokens(hash, jsonb_build_array(jsonb_build_object(
    'name', name, 'version', version, 'ciphertext', pg_temp.box(), 'fingerprint', fingerprint,
    'destination', 'mcp.linear.app'))) $$;

create function pg_temp.usable(hash text) returns boolean language sql as $$
  select exists (select 1 from public.open_mcp_connect_link(hash)) $$;

grant execute on all functions in schema pg_temp to public;

set local role service_role;

-- ---------------------------------------------------------------- a link opens, stores, and is spent
do $$
declare
  expires timestamptz;
  opened record;
begin
  expires := pg_temp.link('alice-backend', repeat('a', 64));
  if expires not between now() + interval '23 hours 59 minutes' and now() + interval '24 hours 1 minute' then
    raise exception 'FAIL: the link does not expire in 24 hours: %', expires;
  end if;
  select * into opened from public.open_mcp_connect_link(repeat('a', 64));
  if opened.installation_id <> 'a1a1a1a1-0000-0000-0000-000000000001' or opened.pod_id <> 'alice-backend' then
    raise exception 'FAIL: the link did not open its installation and pod';
  end if;
  if pg_temp.usable(repeat('f', 64)) then
    raise exception 'FAIL: an unknown link opened';
  end if;
  -- Opening it does not spend it: a developer may reload the page.
  if not pg_temp.usable(repeat('a', 64)) then
    raise exception 'FAIL: opening a link spent it';
  end if;

  if pg_temp.connect(repeat('a', 64), 'linear_alice-backend') <> 'saved' then
    raise exception 'FAIL: the token was not saved';
  end if;
  if (select (version, destination, saved_by is null, ciphertext is not null) from sealed_secrets
       where kind = 'mcp_token' and name = 'linear_alice-backend')
     is distinct from (1, 'mcp.linear.app'::text, true, true) then
    raise exception 'FAIL: the token was not stored as sealed, with no account as its author';
  end if;
  -- Single use.
  if pg_temp.usable(repeat('a', 64)) then
    raise exception 'FAIL: a used link still opens';
  end if;
  if pg_temp.connect(repeat('a', 64), 'linear_alice-backend', 2) <> 'link_invalid' then
    raise exception 'FAIL: a used link stored a token again';
  end if;
  if (select version from sealed_secrets where name = 'linear_alice-backend') <> 1 then
    raise exception 'FAIL: a used link changed the token';
  end if;
  -- Recorded, with no actor: the developer has no account.
  if not exists (select 1 from audit_log where action = 'mcp_token.connected' and actor_user_id is null
                   and details ->> 'pod_id' = 'alice-backend' and details -> 'servers' = '["linear"]'
                   and details ->> 'name' = 'Machine 1') then
    raise exception 'FAIL: the connection was not recorded in the audit log';
  end if;
end $$;

-- ---------------------------------------------------------------- only its own pod, unspent when refused
do $$ begin
  perform pg_temp.link('bob-data', repeat('b', 64));
  if pg_temp.connect(repeat('b', 64), 'linear_alice-backend', 2) <> 'wrong_pod' then
    raise exception 'FAIL: a link for one pod stored a token for another';
  end if;
  -- A pod whose id ends like the link's is still another pod.
  if pg_temp.connect(repeat('b', 64), 'linear_x-bob-data') <> 'wrong_pod' then
    raise exception 'FAIL: a link stored a token for a pod whose id only ends like its own';
  end if;
  if (select version from sealed_secrets where name = 'linear_alice-backend') <> 1 then
    raise exception 'FAIL: a refused token was stored';
  end if;
  if pg_temp.connect(repeat('b', 64), 'linear_bob-data', 2) <> 'changed' then
    raise exception 'FAIL: a version that is not the stored one plus one was saved';
  end if;
  if pg_temp.connect(repeat('b', 64), 'linear_bob-data', 1, '0000 0000 0000 0000 0000 0000 0000 0000') <> 'key_changed' then
    raise exception 'FAIL: a token sealed to another key than the confirmed one was saved';
  end if;
  if not pg_temp.usable(repeat('b', 64)) then
    raise exception 'FAIL: a refused attempt spent the link';
  end if;
  if pg_temp.connect(repeat('b', 64), 'linear_bob-data') <> 'saved' then
    raise exception 'FAIL: the link did not work after refused attempts';
  end if;
end $$;

-- ---------------------------------------------------------------- expired, and replaced by a newer link
do $$ begin
  perform pg_temp.link('alice-backend', repeat('c', 64));
  update mcp_connect_links set expires_at = now() - interval '1 second' where token_hash = repeat('c', 64);
  if pg_temp.usable(repeat('c', 64)) or pg_temp.connect(repeat('c', 64), 'linear_alice-backend', 2) <> 'link_invalid' then
    raise exception 'FAIL: an expired link was accepted';
  end if;

  -- A new link for a pod ends the one made before for it, and only that pod's.
  perform pg_temp.link('alice-backend', repeat('d', 64));
  perform pg_temp.link('bob-data', repeat('1', 64));
  perform pg_temp.link('alice-backend', repeat('e', 64));
  if pg_temp.usable(repeat('d', 64)) then
    raise exception 'FAIL: an earlier link still opens after a new one was made for its pod';
  end if;
  if not pg_temp.usable(repeat('1', 64)) or not pg_temp.usable(repeat('e', 64)) then
    raise exception 'FAIL: making a link ended another pod''s, or itself';
  end if;
  -- The developer replaces their token through the new link: the next version.
  if pg_temp.connect(repeat('e', 64), 'linear_alice-backend', 2) <> 'saved' then
    raise exception 'FAIL: a token could not be replaced through a new link';
  end if;
end $$;

-- ---------------------------------------------------------------- nothing while a machine key waits
do $$ begin
  insert into machine_keys (installation_id, recipient, fingerprint) values
    ('a1a1a1a1-0000-0000-0000-000000000001', 'age1' || repeat('q', 58), '2222 2222 2222 2222 2222 2222 2222 2222');
  if pg_temp.connect(repeat('1', 64), 'linear_bob-data', 2) <> 'key_pending' then
    raise exception 'FAIL: a token was saved while a machine key waits for a decision';
  end if;
  delete from machine_keys where fingerprint = '2222 2222 2222 2222 2222 2222 2222 2222';
end $$;

-- ---------------------------------------------------------------- what is not a pod's token is refused
do $$ begin
  begin
    perform public.save_sealed_secret('a1a1a1a1-0000-0000-0000-000000000001', 'mcp_token', 'linear', 1,
      pg_temp.box(), '1621 f426 e5da ea78 8939 9243 1d76 9033', 'mcp.linear.app', null);
    raise exception 'FAIL: an MCP token for no pod was stored';
  exception when check_violation then null;
  end;
  begin
    perform pg_temp.link('Alice', repeat('2', 64));
    raise exception 'FAIL: a link was made for something that is not a pod id';
  exception when check_violation then null;
  end;
  begin
    perform pg_temp.link('alice-backend', 'not-a-hash');
    raise exception 'FAIL: a link was stored with something that is not a hash';
  exception when check_violation then null;
  end;
end $$;

-- ---------------------------------------------------------------- deleting a pod deletes its tokens
do $$ begin
  insert into settings_versions (installation_id, version, settings) values
    ('a1a1a1a1-0000-0000-0000-000000000001', 2, '{"roles": [], "pods": [{"id": "alice-backend"}]}');
  if (select (ciphertext is null, removed_at is not null, version) from sealed_secrets
       where name = 'linear_bob-data') is distinct from (true, true, 1) then
    raise exception 'FAIL: a deleted pod''s token was kept, or its version lost';
  end if;
  if (select ciphertext is null from sealed_secrets where name = 'linear_alice-backend') then
    raise exception 'FAIL: deleting a pod removed another pod''s token';
  end if;
  if pg_temp.usable(repeat('1', 64)) then
    raise exception 'FAIL: a deleted pod''s link still opens';
  end if;
  -- A pod of the same id later, for someone else: their token continues the versions.
  insert into settings_versions (installation_id, version, settings) values
    ('a1a1a1a1-0000-0000-0000-000000000001', 3,
     '{"roles": [], "pods": [{"id": "alice-backend"}, {"id": "bob-data"}]}');
  if (select ciphertext is not null from sealed_secrets where name = 'linear_bob-data') then
    raise exception 'FAIL: a deleted pod''s token came back with a pod of the same id';
  end if;
  perform pg_temp.link('bob-data', repeat('3', 64));
  if pg_temp.connect(repeat('3', 64), 'linear_bob-data', 2) <> 'saved' then
    raise exception 'FAIL: the next developer could not connect at the next version';
  end if;
  -- Chat-mode settings have no pods: nothing is touched.
  insert into settings_versions (installation_id, version, settings) values
    ('a1a1a1a1-0000-0000-0000-000000000001', 4, '{"models": [], "groups": []}');
  if (select count(*) from sealed_secrets where kind = 'mcp_token' and ciphertext is not null) <> 2 then
    raise exception 'FAIL: settings without pods removed tokens';
  end if;
end $$;

-- ---------------------------------------------------------------- who may read and call what
reset role;
set local role authenticated;
set local request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
do $$ begin
  if (select count(*) from (select pod_id, expires_at, used_at from mcp_connect_links) l) = 0 then
    raise exception 'FAIL: a member cannot see their installation''s links';
  end if;
  begin
    perform token_hash from mcp_connect_links;
    raise exception 'FAIL: a member read a link''s hash';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.open_mcp_connect_link(repeat('3', 64));
    raise exception 'FAIL: a logged-in user called open_mcp_connect_link';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.connect_mcp_tokens(repeat('3', 64), '[]');
    raise exception 'FAIL: a logged-in user called connect_mcp_tokens';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.create_mcp_connect_link('a1a1a1a1-0000-0000-0000-000000000001', 'alice-backend',
                                           repeat('4', 64), 86400, 'aaaaaaaa-0000-0000-0000-000000000001');
    raise exception 'FAIL: a logged-in user called create_mcp_connect_link';
  exception when insufficient_privilege then null;
  end;
end $$;

set local request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-000000000002';
do $$ begin
  if (select count(*) from (select pod_id from mcp_connect_links) l) <> 0 then
    raise exception 'FAIL: a member of another organization sees the links';
  end if;
end $$;

rollback;
