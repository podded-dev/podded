-- Archiving a revoked installation (#14): it leaves the installations list and the switcher, and nothing
-- of it is deleted. Its settings versions and its audit entries are history, which is never edited, so an
-- archived installation stays readable (row level security is unchanged) and can be restored to the list.
--
-- Only a revoked installation can be archived: a machine that still works must never be hidden. Until now
-- "revoked" was only written on the agent's credentials and the enrollment token, which no browser role
-- may read, so it becomes a fact of the installation too, for the page to know what to offer.

alter table public.installations
  add column revoked_at timestamptz,
  add column archived_at timestamptz;

comment on column public.installations.revoked_at is
  'When its access was revoked (revoke_installation). Null while it was not. Never undone.';
comment on column public.installations.archived_at is
  'When an owner or admin archived it (archive_installation). Null when it is in the list.';

-- The installations revoked before this column: every agent key revoked, or, for one revoked before its
-- agent ever enrolled, its token spent with no key made (enrolling does both in one transaction). A token
-- that only expired is not a revocation.
update public.installations i
   set revoked_at = coalesce(
     (select max(c.revoked_at) from public.agent_credentials c where c.installation_id = i.id),
     (select max(t.used_at) from public.enrollment_tokens t where t.installation_id = i.id))
 where not exists (
         select 1 from public.agent_credentials c where c.installation_id = i.id and c.revoked_at is null)
   and not exists (
         select 1 from public.enrollment_tokens t where t.installation_id = i.id and t.used_at is null);

alter table public.installations
  add constraint installations_archived_only_when_revoked
    check (archived_at is null or revoked_at is not null);

-- ---------------------------------------------------------------- revoke_installation
-- As before (20261106000000, which says why the token is spent first), and it now says so on the
-- installation. Revoking again keeps the first date.
create or replace function public.revoke_installation(p_installation_id uuid, p_org_id uuid)
returns boolean
language plpgsql set search_path = '' as $$
begin
  if not exists (
    select 1 from public.installations i where i.id = p_installation_id and i.org_id = p_org_id
  ) then
    return false;
  end if;

  update public.enrollment_tokens set used_at = now()
    where installation_id = p_installation_id and used_at is null;
  update public.agent_credentials set revoked_at = now()
    where installation_id = p_installation_id and revoked_at is null;
  update public.installations set revoked_at = now()
    where id = p_installation_id and revoked_at is null;
  return true;
end $$;

-- ---------------------------------------------------------------- archive_installation
-- Archives an installation for `p_user_id` (verified by the caller), and records it in the audit log, in
-- one transaction. The role is checked here, not only by the caller. Says what happened:
--   archived     it left the list;
--   unchanged    it already was archived: nothing is written;
--   not_revoked  its access must be revoked first;
--   forbidden    the user is not an owner or admin of its organization, or it does not exist: the same
--                answer, before any other, so an outsider learns nothing about it.
-- Its unused connect links are ended: nothing is added to an archived installation.
create function public.archive_installation(p_installation_id uuid, p_user_id uuid)
returns text
language plpgsql set search_path = '' as $$
declare
  installation public.installations%rowtype;
begin
  select i.* into installation
    from public.installations i
    join public.memberships m on m.org_id = i.org_id
   where i.id = p_installation_id and m.user_id = p_user_id and m.role in ('owner', 'admin')
     for no key update of i;
  if not found then
    return 'forbidden';
  end if;
  if installation.archived_at is not null then
    return 'unchanged';
  end if;
  if installation.revoked_at is null then
    return 'not_revoked';
  end if;

  update public.installations set archived_at = now() where id = p_installation_id;
  update public.mcp_connect_links l set used_at = now()
   where l.installation_id = p_installation_id and l.used_at is null;
  insert into public.audit_log (org_id, actor_user_id, action, details)
    values (installation.org_id, p_user_id, 'installation.archived',
            jsonb_build_object('installation_id', installation.id, 'name', installation.name));
  return 'archived';
end $$;

-- ---------------------------------------------------------------- restore_installation
-- Brings an archived installation back to the list, with the same rules and answers ('restored' when it
-- did). It stays revoked: connecting the machine again means adding a new installation.
create function public.restore_installation(p_installation_id uuid, p_user_id uuid)
returns text
language plpgsql set search_path = '' as $$
declare
  installation public.installations%rowtype;
begin
  select i.* into installation
    from public.installations i
    join public.memberships m on m.org_id = i.org_id
   where i.id = p_installation_id and m.user_id = p_user_id and m.role in ('owner', 'admin')
     for no key update of i;
  if not found then
    return 'forbidden';
  end if;
  if installation.archived_at is null then
    return 'unchanged';
  end if;

  update public.installations set archived_at = null where id = p_installation_id;
  insert into public.audit_log (org_id, actor_user_id, action, details)
    values (installation.org_id, p_user_id, 'installation.restored',
            jsonb_build_object('installation_id', installation.id, 'name', installation.name));
  return 'restored';
end $$;

-- For the server only, as the other installation functions are. (`create or replace` above keeps the
-- privileges revoke_installation had.)
revoke all on function
  public.archive_installation(uuid, uuid),
  public.restore_installation(uuid, uuid)
from public, anon, authenticated;
grant execute on function
  public.archive_installation(uuid, uuid),
  public.restore_installation(uuid, uuid)
to service_role;
