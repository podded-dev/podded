-- create_organization(): the one place a user-triggered write bypasses the "server code only" rule.
-- SECURITY DEFINER, owner and user id come from the caller's session, never from an argument.

begin;

insert into auth.users (id, email) values
  ('aaaaaaaa-1111-0000-0000-000000000001', 'a@example.test'),
  ('bbbbbbbb-1111-0000-0000-000000000001', 'b@example.test');

create function pg_temp.act_as(uid text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', uid)::text, true);
  set local role authenticated;
end $$;
grant execute on all functions in schema pg_temp to public;

-- ---------------------------------------------------------------- shape of the function
do $$
declare f record;
begin
  select p.prosecdef, p.pronargs, p.proconfig into f
    from pg_proc p where p.proname = 'create_organization' and p.pronamespace = 'public'::regnamespace;
  if not found then raise exception 'FAIL: create_organization does not exist'; end if;
  if not f.prosecdef then raise exception 'FAIL: create_organization is not SECURITY DEFINER'; end if;
  -- One argument (the name). There is no way to pass an organization id or a user id, so the
  -- function cannot be used to join an existing organization or to make someone else the owner.
  if f.pronargs <> 1 then raise exception 'FAIL: create_organization takes % arguments, expected 1', f.pronargs; end if;
  if not exists (select 1 from unnest(f.proconfig) c where c like 'search_path=%') then
    raise exception 'FAIL: create_organization does not pin its search_path'; end if;
end $$;

-- ---------------------------------------------------------------- who may call it
set local role anon;
do $$ begin
  begin
    perform public.create_organization('Nobody Inc');
    raise exception 'FAIL: anon created an organization';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

-- the service role has no session, so it has no business calling this
set local role service_role;
do $$ begin
  begin
    perform public.create_organization('Service Inc');
    raise exception 'FAIL: the service role could call create_organization';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

-- logged in as a role, but without a user (no JWT subject)
set local role authenticated;
do $$ begin
  begin
    perform public.create_organization('Ghost Inc');
    raise exception 'FAIL: a request without a user created an organization';
  exception when invalid_authorization_specification then null; end;
end $$;
reset role;

-- ---------------------------------------------------------------- creating an organization
select pg_temp.act_as('aaaaaaaa-1111-0000-0000-000000000001');
do $$
declare org uuid; m record;
begin
  org := public.create_organization('  Acme Corp  ');
  if org is null then raise exception 'FAIL: no organization id returned'; end if;

  if (select name from public.organizations where id = org) <> 'Acme Corp' then
    raise exception 'FAIL: the name was not trimmed'; end if;

  select * into m from public.memberships where org_id = org;
  if m.user_id <> 'aaaaaaaa-1111-0000-0000-000000000001' then
    raise exception 'FAIL: the owner is not the caller'; end if;
  if m.role <> 'owner' then raise exception 'FAIL: the caller is % instead of owner', m.role; end if;
  if (select count(*) from public.memberships where org_id = org) <> 1 then
    raise exception 'FAIL: expected exactly one membership'; end if;

  -- the caller can read what they created (read-only RLS still applies)
  if (select count(*) from public.organizations where id = org) <> 1 then
    raise exception 'FAIL: the creator cannot read their organization'; end if;
end $$;
reset role;

-- ---------------------------------------------------------------- names
select pg_temp.act_as('bbbbbbbb-1111-0000-0000-000000000001');
do $$
declare bad text;
begin
  foreach bad in array array['', ' ', 'x', ' x ', repeat('x', 61)] loop
    begin
      perform public.create_organization(bad);
      raise exception 'FAIL: the name % was accepted', quote_literal(bad);
    exception when check_violation then null; end;
  end loop;
  begin
    perform public.create_organization(null);
    raise exception 'FAIL: a null name was accepted';
  exception when check_violation then null; end;
  -- bounds: 2 and 60 characters are fine, counted in characters (not bytes)
  perform public.create_organization('ab');
end $$;
reset role;

do $$ begin
  if (select count(*) from public.organizations where name in ('', ' ', 'x', repeat('x', 61))) <> 0 then
    raise exception 'FAIL: a rejected name left an organization behind'; end if;
end $$;

-- 60 accented letters = 60 characters but 120 bytes: allowed (the limit counts characters)
select pg_temp.act_as('bbbbbbbb-1111-0000-0000-000000000001');
do $$ begin
  perform public.create_organization(repeat('é', 60));
end $$;
reset role;

-- ---------------------------------------------------------------- one organization per user
-- A second call (a double submit, a retry, a stale tab) returns the same organization.
select pg_temp.act_as('aaaaaaaa-1111-0000-0000-000000000001');
do $$
declare first_org uuid; second_org uuid;
begin
  select org_id into first_org from public.memberships
    where user_id = 'aaaaaaaa-1111-0000-0000-000000000001';
  second_org := public.create_organization('Another Name');
  if second_org <> first_org then raise exception 'FAIL: a second call created a second organization'; end if;
  if (select count(*) from public.organizations where name = 'Another Name') <> 0 then
    raise exception 'FAIL: a second organization exists'; end if;
end $$;
reset role;

-- ---------------------------------------------------------------- isolation between users
do $$ begin
  -- user A's organization still has exactly one member, A. B's calls did not touch it.
  if (select count(*) from public.memberships m join public.organizations o on o.id = m.org_id
      where o.name = 'Acme Corp') <> 1 then
    raise exception 'FAIL: Acme Corp does not have exactly one member'; end if;
  if (select count(distinct org_id) from public.memberships
      where user_id = 'bbbbbbbb-1111-0000-0000-000000000001') <> 1 then
    raise exception 'FAIL: user B ended up in more than one organization'; end if;
end $$;

-- the function does not give users any direct write access
select pg_temp.act_as('aaaaaaaa-1111-0000-0000-000000000001');
do $$ begin
  begin
    insert into public.memberships (org_id, user_id, role)
      select id, 'aaaaaaaa-1111-0000-0000-000000000001', 'owner' from public.organizations limit 1;
    raise exception 'FAIL: a direct insert into memberships was allowed';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

rollback;
