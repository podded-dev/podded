-- Previews and GitHub deliveries (migration 20261202000000_previews.sql, #245). Access by role is in
-- rls.test.sql; this is about what the tables accept, upsert_preview and the status report.

begin;

insert into organizations (id, name) values
  ('a0a0a0a0-0000-0000-0000-00000000000a', 'Org A');
insert into installations (id, org_id, name) values
  ('a1a1a1a1-0000-0000-0000-000000000001', 'a0a0a0a0-0000-0000-0000-00000000000a', 'A machine'),
  ('a1a1a1a1-0000-0000-0000-000000000002', 'a0a0a0a0-0000-0000-0000-00000000000a', 'A other');
insert into github_installations (id, org_id, installation_id, account_login, account_type) values
  ('a2a2a2a2-0000-0000-0000-000000000001', 'a0a0a0a0-0000-0000-0000-00000000000a', 42, 'acme', 'Organization');

set local role service_role;

-- ------------------------------------------------- upsert_preview
do $$
declare r record;
begin
  -- A new pull request: a row, generation 1.
  select * into r from upsert_preview(
    'pvaaaaaaaaaa', 'a1a1a1a1-0000-0000-0000-000000000001', 'a2a2a2a2-0000-0000-0000-000000000001',
    'https://github.com/acme/api.git', 42, 'Add login', 'login', repeat('a', 40),
    'pr-42-api.acme-previews.com', '2026-12-01T10:00:00Z', '2026-12-01T10:00:00Z', '2026-12-01T10:00:00Z');
  if r.id <> 'pvaaaaaaaaaa' or r.generation <> 1 then
    raise exception 'FAIL: new preview: %', r;
  end if;

  -- The same commit again (a redelivery, an edited title): same generation, the title follows.
  select * into r from upsert_preview(
    'pvbbbbbbbbbb', 'a1a1a1a1-0000-0000-0000-000000000001', 'a2a2a2a2-0000-0000-0000-000000000001',
    'https://github.com/acme/api.git', 42, 'Add login page', 'login', repeat('a', 40),
    'pr-42-api-1f.acme-previews.com', '2026-12-01T10:00:00Z', '2026-12-01T10:05:00Z', '2026-12-01T10:05:00Z');
  if r.id <> 'pvaaaaaaaaaa' or r.generation <> 1 then
    raise exception 'FAIL: same commit changed the preview: %', r;
  end if;
  if (select pr_title from previews where id = 'pvaaaaaaaaaa') <> 'Add login page'
     or (select hostname from previews where id = 'pvaaaaaaaaaa') <> 'pr-42-api.acme-previews.com'
     or (select last_push_at from previews where id = 'pvaaaaaaaaaa') <> '2026-12-01T10:00:00Z' then
    raise exception 'FAIL: title not updated, or hostname or push time changed';
  end if;

  -- A push: generation 2, and a stop by a user lasts only until then.
  update previews set stopped_by_user = true where id = 'pvaaaaaaaaaa';
  select * into r from upsert_preview(
    'pvcccccccccc', 'a1a1a1a1-0000-0000-0000-000000000001', 'a2a2a2a2-0000-0000-0000-000000000001',
    'https://github.com/acme/api.git', 42, 'Add login page', 'login', repeat('b', 40),
    'pr-42-api.acme-previews.com', '2026-12-01T10:00:00Z', '2026-12-01T11:00:00Z', '2026-12-01T11:00:00Z');
  if r.generation <> 2 or (select stopped_by_user from previews where id = 'pvaaaaaaaaaa')
     or (select last_push_at from previews where id = 'pvaaaaaaaaaa') <> '2026-12-01T11:00:00Z' then
    raise exception 'FAIL: a push did not make a new generation: %', r;
  end if;

  -- Reopened (or ready for review again): wanted again, a new generation.
  update previews set pr_state = 'closed', closed_at = now() where id = 'pvaaaaaaaaaa';
  select * into r from upsert_preview(
    'pvdddddddddd', 'a1a1a1a1-0000-0000-0000-000000000001', 'a2a2a2a2-0000-0000-0000-000000000001',
    'https://github.com/acme/api.git', 42, 'Add login page', 'login', repeat('b', 40),
    'pr-42-api.acme-previews.com', '2026-12-01T10:00:00Z', '2026-12-01T12:00:00Z', '2026-12-01T12:00:00Z');
  if r.generation <> 3 or (select pr_state from previews where id = 'pvaaaaaaaaaa') <> 'open'
     or (select closed_at from previews where id = 'pvaaaaaaaaaa') is not null then
    raise exception 'FAIL: reopening did not bring the preview back: %', r;
  end if;

  -- An older event, delivered late (here the push before the reopening): changes nothing.
  select * into r from upsert_preview(
    'pvdddddddddd', 'a1a1a1a1-0000-0000-0000-000000000001', 'a2a2a2a2-0000-0000-0000-000000000001',
    'https://github.com/acme/api.git', 42, 'Old title', 'login', repeat('a', 40),
    'pr-42-api.acme-previews.com', '2026-12-01T10:00:00Z', '2026-12-01T10:30:00Z', '2026-12-01T10:30:00Z');
  if r.id is not null or (select row(head_sha, generation, pr_title)::text from previews where id = 'pvaaaaaaaaaa')
     <> row(repeat('b', 40), 3, 'Add login page')::text then
    raise exception 'FAIL: a late event rolled the preview back';
  end if;

  -- Another pull request whose hostname is taken: refused, so the caller picks another.
  begin
    perform upsert_preview(
      'pveeeeeeeeee', 'a1a1a1a1-0000-0000-0000-000000000001', 'a2a2a2a2-0000-0000-0000-000000000001',
      'https://github.com/acme/api-v2.git', 42, 'Other', 'other', repeat('c', 40),
      'pr-42-api.acme-previews.com', now(), now(), now());
    raise exception 'FAIL: two previews of an installation share a hostname';
  exception when unique_violation then null; end;
end $$;

-- ------------------------------------------------- what is refused
do $$
declare stmt text;
begin
  foreach stmt in array array[
    $q$insert into previews (id, installation_id, repo_url, pr_number, pr_title, head_branch, head_sha, hostname, pr_state, opened_at, last_push_at, pr_updated_at)
       values ('pv-bad', 'a1a1a1a1-0000-0000-0000-000000000001', 'https://github.com/acme/x.git', 1, 't', 'b', repeat('a', 40), 'h.example.com', 'open', now(), now(), now())$q$,
    $q$insert into previews (id, installation_id, repo_url, pr_number, pr_title, head_branch, head_sha, hostname, pr_state, opened_at, last_push_at, pr_updated_at)
       values ('pvffffffffff', 'a1a1a1a1-0000-0000-0000-000000000001', 'https://github.com/acme/x.git', 1, 't', 'b', 'ABC', 'h.example.com', 'open', now(), now(), now())$q$,
    $q$insert into previews (id, installation_id, repo_url, pr_number, pr_title, head_branch, head_sha, hostname, pr_state, opened_at, last_push_at, pr_updated_at)
       values ('pvffffffffff', 'a1a1a1a1-0000-0000-0000-000000000001', 'https://github.com/acme/x.git', 1, repeat('t', 301), 'b', repeat('a', 40), 'h.example.com', 'open', now(), now(), now())$q$,
    $q$insert into previews (id, installation_id, repo_url, pr_number, pr_title, head_branch, head_sha, hostname, pr_state, opened_at, last_push_at, pr_updated_at)
       values ('pvffffffffff', 'a1a1a1a1-0000-0000-0000-000000000001', 'https://github.com/acme/x.git', 1, 't', 'b', repeat('a', 40), 'h.example.com', 'merged', now(), now(), now())$q$,
    $q$update previews set agent_reason = 'my app said hello' where id = 'pvaaaaaaaaaa'$q$
  ] loop
    begin
      execute stmt;
      raise exception 'FAIL: accepted: %', stmt;
    exception when check_violation then null; end;
  end loop;
end $$;

-- ------------------------------------------------- deliveries: a redelivery is a conflict
do $$ begin
  insert into github_deliveries (delivery_id) values ('72d3162e-cc78-11e3-81ab-4c9367dc0958');
  begin
    insert into github_deliveries (delivery_id) values ('72d3162e-cc78-11e3-81ab-4c9367dc0958');
    raise exception 'FAIL: a delivery was stored twice';
  exception when unique_violation then null; end;
end $$;

-- ------------------------------------------------- previews in the status report
do $$ begin
  insert into previews (id, installation_id, repo_url, pr_number, pr_title, head_branch, head_sha, hostname, pr_state, opened_at, last_push_at, pr_updated_at, agent_state, agent_generation)
    values ('pvgggggggggg', 'a1a1a1a1-0000-0000-0000-000000000001', 'https://github.com/acme/web.git', 7, 't', 'b', repeat('a', 40), 'pr-7-web.acme-previews.com', 'open', now(), now(), now(), 'running', 1),
           ('pvhhhhhhhhhh', 'a1a1a1a1-0000-0000-0000-000000000002', 'https://github.com/acme/web.git', 8, 't', 'b', repeat('a', 40), 'pr-8-web.acme-previews.com', 'open', now(), now(), now(), 'running', 1);

  perform record_agent_status(
    'a1a1a1a1-0000-0000-0000-000000000001', null, 'ok', null, '0.1.0', '0.1.0', '[]'::jsonb, 10,
    p_previews => '[
      {"id": "pvaaaaaaaaaa", "generation": 3, "state": "failed", "reason": "setup_failed", "step": 2,
       "config": {"port": 3000, "postgres": true, "steps": 3}},
      {"id": "pvhhhhhhhhhh", "generation": 1, "state": "failed", "reason": "unknown"}
    ]'::jsonb);

  if (select row(agent_state, agent_reason, agent_step, agent_generation, agent_config)::text
        from previews where id = 'pvaaaaaaaaaa')
     <> row('failed', 'setup_failed', 2, 3, '{"port": 3000, "steps": 3, "postgres": true}'::jsonb)::text
     or (select agent_updated_at from previews where id = 'pvaaaaaaaaaa') is null then
    raise exception 'FAIL: the reported preview was not stored';
  end if;
  -- Not listed: the agent no longer runs it.
  if (select agent_state from previews where id = 'pvgggggggggg') is not null then
    raise exception 'FAIL: a preview the agent no longer lists kept its state';
  end if;
  -- Another installation's preview is never written by this one's report.
  if (select agent_state from previews where id = 'pvhhhhhhhhhh') <> 'running' then
    raise exception 'FAIL: a report wrote another installation''s preview';
  end if;

  -- A report without previews (an agent from before them) leaves them as they are.
  perform record_agent_status(
    'a1a1a1a1-0000-0000-0000-000000000001', null, 'ok', null, '0.1.0', '0.1.0', '[]'::jsonb, 10);
  if (select agent_state from previews where id = 'pvaaaaaaaaaa') <> 'failed' then
    raise exception 'FAIL: a report without previews cleared them';
  end if;
end $$;

-- ------------------------------------------------- they go with their installations
do $$ begin
  delete from github_installations where id = 'a2a2a2a2-0000-0000-0000-000000000001';
  if exists (select 1 from previews where id = 'pvaaaaaaaaaa') then
    raise exception 'FAIL: a preview outlived its GitHub installation';
  end if;
  delete from installations where id = 'a1a1a1a1-0000-0000-0000-000000000002';
  if exists (select 1 from previews where id = 'pvhhhhhhhhhh') then
    raise exception 'FAIL: a preview outlived its installation';
  end if;
end $$;

reset role;
rollback;
