-- Onboarding: a new user creates their organization and becomes its owner, atomically.
--
-- This is the only place where a user-triggered write bypasses the "writes go through server code
-- with the service role" rule (shared context, hard rule 4), so it is as small as it can be:
--   * SECURITY DEFINER with a pinned search_path (nothing resolves to a look-alike object);
--   * the user is always auth.uid() and the role is always 'owner': there is no argument that
--     could name another user, another organization, or another role, so the function cannot be
--     used to join an existing organization;
--   * callable by logged-in users only: not by anon, and not by the service role either (it has no
--     session, so auth.uid() would be null and every call would raise; keeping it out of the grant
--     list keeps the surface as small as the amendment asks).
--
-- One organization per user in V1. Calls from the same user are serialized by an advisory lock, so a
-- double submit (two fast clicks, a retry, a second tab) creates exactly one organization: the
-- second call waits, finds the membership the first one created, and returns that organization.

create function public.create_organization(org_name text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := (select auth.uid());
  clean_name text := btrim(org_name, E' \t\r\n');
  existing uuid;
  new_org uuid;
begin
  if caller is null then
    raise exception 'You must be logged in to create an organization.'
      using errcode = 'invalid_authorization_specification';
  end if;

  -- Same rule as the check on organizations.name, with a message a form can show.
  if clean_name is null or char_length(clean_name) not between 2 and 60 then
    raise exception 'The organization name must be 2 to 60 characters.'
      using errcode = 'check_violation';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('create_organization:' || caller::text, 0));

  select m.org_id into existing
    from public.memberships m
    where m.user_id = caller
    order by m.created_at
    limit 1;
  if existing is not null then
    return existing;
  end if;

  insert into public.organizations (name) values (clean_name) returning id into new_org;
  insert into public.memberships (org_id, user_id, role) values (new_org, caller, 'owner');
  return new_org;
end $$;

revoke all on function public.create_organization(text) from public, anon, service_role;
grant execute on function public.create_organization(text) to authenticated;
