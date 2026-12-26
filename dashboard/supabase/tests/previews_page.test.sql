-- The Previews page (migration 20261204000000_previews_page.sql, #239): the repositories an agent
-- reported, kept with the installation by record_agent_status, and rebuild_preview.

begin;

insert into organizations (id, name) values
  ('b0b0b0b0-0000-0000-0000-00000000000b', 'Org B');
insert into installations (id, org_id, name) values
  ('b1b1b1b1-0000-0000-0000-000000000001', 'b0b0b0b0-0000-0000-0000-00000000000b', 'B machine'),
  ('b1b1b1b1-0000-0000-0000-000000000002', 'b0b0b0b0-0000-0000-0000-00000000000b', 'B other');
insert into previews (id, installation_id, repo_url, pr_number, pr_title, head_branch, head_sha,
    hostname, generation, pr_state, stopped_by_user, opened_at, last_push_at, pr_updated_at) values
  ('pvbbbbbbbbb1', 'b1b1b1b1-0000-0000-0000-000000000001', 'https://github.com/acme/api.git', 1,
    'One', 'one', repeat('a', 40), 'pr-1-api.p.dev', 2, 'open', true, now(), now(), now()),
  ('pvbbbbbbbbb2', 'b1b1b1b1-0000-0000-0000-000000000001', 'https://github.com/acme/api.git', 2,
    'Two', 'two', repeat('a', 40), 'pr-2-api.p.dev', 1, 'closed', false, now(), now(), now());

set local role service_role;

-- ------------------------------------------------- the reported repositories
do $$
declare inst uuid := 'b1b1b1b1-0000-0000-0000-000000000001';
begin
  perform record_agent_status(inst, null, 'ok', null, 'v', 'c', '{}', 500,
    p_repos => '[{"url": "https://github.com/acme/api.git", "key_present": true, "access": "ok"}]');
  if (select repos -> 0 ->> 'access' from installations where id = inst) <> 'ok' then
    raise exception 'FAIL: the reported repositories were not kept';
  end if;

  -- A report without them leaves them as they are.
  perform record_agent_status(inst, null, 'ok', null, 'v', 'c', '{}', 500);
  if (select jsonb_array_length(repos) from installations where id = inst) <> 1 then
    raise exception 'FAIL: a report without repositories dropped them';
  end if;

  begin
    perform record_agent_status(inst, null, 'ok', null, 'v', 'c', '{}', 500, p_repos => '{"url": "x"}');
    raise exception 'FAIL: repositories accepted something other than a list';
  exception when check_violation then null;
  end;
end $$;

-- ------------------------------------------------- rebuild_preview
do $$
declare g integer;
begin
  -- An open preview: a new generation, and a stop by a user ends.
  select rebuild_preview('b1b1b1b1-0000-0000-0000-000000000001', 'pvbbbbbbbbb1') into g;
  if g <> 3 or (select stopped_by_user from previews where id = 'pvbbbbbbbbb1') then
    raise exception 'FAIL: rebuild did not make a new generation: %', g;
  end if;

  -- A closed pull request is not rebuilt.
  select rebuild_preview('b1b1b1b1-0000-0000-0000-000000000001', 'pvbbbbbbbbb2') into g;
  if g is not null or (select generation from previews where id = 'pvbbbbbbbbb2') <> 1 then
    raise exception 'FAIL: a closed preview was rebuilt';
  end if;

  -- Another installation's preview is not touched.
  select rebuild_preview('b1b1b1b1-0000-0000-0000-000000000002', 'pvbbbbbbbbb1') into g;
  if g is not null or (select generation from previews where id = 'pvbbbbbbbbb1') <> 3 then
    raise exception 'FAIL: a preview was rebuilt through another installation';
  end if;
end $$;

reset role;

-- Browser roles cannot call it.
do $$ begin
  if has_function_privilege('authenticated', 'public.rebuild_preview(uuid, text)', 'execute') then
    raise exception 'FAIL: authenticated may rebuild a preview';
  end if;
end $$;

rollback;
