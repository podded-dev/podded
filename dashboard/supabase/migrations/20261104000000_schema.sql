-- Dashboard schema and row level security.
--
-- Security model (see shared context, hard rule 4):
--   * Logged-in users can only READ rows of their own organization.
--   * Users never write to a table from the browser. Every write goes through server code that
--     checks the caller's role, then uses the service role (which bypasses RLS).
--   * The privileges below are revoked as well as the policies left out, so a missing policy is
--     never the only thing standing between a user and a write.

-- ---------------------------------------------------------------- tables

create table organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 2 and 60),
  created_at timestamptz not null default now()
);

create table memberships (
  org_id uuid not null references organizations (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role text not null check (role in ('owner', 'admin')),
  created_at timestamptz not null default now(),
  primary key (org_id, user_id)
);
create index memberships_user_id_idx on memberships (user_id);

create table installations (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  -- Stored state. 'offline' is never stored: it is derived from last_seen_at.
  state text not null default 'pending' check (state in ('pending', 'connected', 'applying', 'ok', 'error')),
  applied_version integer check (applied_version >= 1),
  agent_version text,
  chart_version text,
  last_seen_at timestamptz,
  created_at timestamptz not null default now()
);
create index installations_org_id_created_at_idx on installations (org_id, created_at desc);

create table enrollment_tokens (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations (id) on delete cascade,
  installation_id uuid not null references installations (id) on delete cascade,
  token_hash text not null unique,
  expires_at timestamptz not null,
  used_at timestamptz
);
create index enrollment_tokens_org_id_idx on enrollment_tokens (org_id);
create index enrollment_tokens_installation_id_idx on enrollment_tokens (installation_id);

create table agent_credentials (
  installation_id uuid not null references installations (id) on delete cascade,
  key_hash text primary key,
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);
create index agent_credentials_installation_id_idx on agent_credentials (installation_id);

create table settings_versions (
  installation_id uuid not null references installations (id) on delete cascade,
  version integer not null check (version >= 1),
  settings jsonb not null,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (installation_id, version)
);
create index settings_versions_created_by_idx on settings_versions (created_by);

create table status_reports (
  id bigint generated always as identity primary key,
  installation_id uuid not null references installations (id) on delete cascade,
  reported_at timestamptz not null default now(),
  applied_version integer check (applied_version >= 1),
  state text not null check (state in ('applying', 'ok', 'error')),
  error jsonb,
  selfcheck jsonb
);
create index status_reports_installation_id_reported_at_idx
  on status_reports (installation_id, reported_at desc);

create table audit_log (
  id bigint generated always as identity primary key,
  org_id uuid not null references organizations (id) on delete cascade,
  actor_user_id uuid references auth.users (id) on delete set null,
  action text not null,
  details jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index audit_log_org_id_created_at_idx on audit_log (org_id, created_at desc);
create index audit_log_actor_user_id_idx on audit_log (actor_user_id);

create table model_catalog (
  id uuid primary key default gen_random_uuid(),
  alias text not null unique,
  ollama_name text not null,
  display_name text not null,
  kind text not null check (kind in ('chat', 'embedding')),
  license text,
  commercial_use text not null default 'unknown' check (commercial_use in ('yes', 'restricted', 'unknown')),
  license_verified boolean not null default false,
  min_ram_gb numeric check (min_ram_gb > 0),
  size_gb numeric check (size_gb > 0)
);

-- ---------------------------------------------------------------- membership helpers
-- SECURITY DEFINER so the policies can look at `memberships` without recursing into its own policy.

create function is_org_member(target_org uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.memberships m
    where m.org_id = target_org and m.user_id = (select auth.uid())
  )
$$;

create function is_installation_member(target_installation uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
    from public.installations i
    join public.memberships m on m.org_id = i.org_id
    where i.id = target_installation and m.user_id = (select auth.uid())
  )
$$;

revoke all on function is_org_member(uuid), is_installation_member(uuid) from public, anon;
grant execute on function is_org_member(uuid), is_installation_member(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------- org_id is immutable
-- Shared context: "Writes are never allowed to change org_id". Enforced here too (triggers fire for
-- the service role as well), so a bug in server code cannot move a row to another organization.

create function prevent_org_id_change() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.org_id is distinct from old.org_id then
    raise exception 'org_id cannot be changed' using errcode = 'integrity_constraint_violation';
  end if;
  return new;
end $$;

create trigger memberships_org_id_immutable before update on memberships
  for each row execute function prevent_org_id_change();
create trigger installations_org_id_immutable before update on installations
  for each row execute function prevent_org_id_change();
create trigger enrollment_tokens_org_id_immutable before update on enrollment_tokens
  for each row execute function prevent_org_id_change();
create trigger audit_log_org_id_immutable before update on audit_log
  for each row execute function prevent_org_id_change();

revoke all on function prevent_org_id_change() from public, anon, authenticated;

-- ---------------------------------------------------------------- privileges
-- Start from nothing for browser roles, then grant read access where the policies allow it.

revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
-- Tables created by later migrations also start without browser access and must be granted explicitly.
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;

grant select on organizations, memberships, installations, settings_versions, status_reports,
  audit_log, model_catalog to authenticated;
grant select, insert, update, delete on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to service_role;

-- ---------------------------------------------------------------- row level security

alter table organizations enable row level security;
alter table memberships enable row level security;
alter table installations enable row level security;
alter table enrollment_tokens enable row level security;
alter table agent_credentials enable row level security;
alter table settings_versions enable row level security;
alter table status_reports enable row level security;
alter table audit_log enable row level security;
alter table model_catalog enable row level security;

-- Read-only, members of the owning organization. There are deliberately no insert, update or
-- delete policies anywhere.

create policy "members read their organization" on organizations
  for select to authenticated using (is_org_member(id));

create policy "members read their organization's memberships" on memberships
  for select to authenticated using (is_org_member(org_id));

create policy "members read their organization's installations" on installations
  for select to authenticated using (is_org_member(org_id));

create policy "members read their installations' settings versions" on settings_versions
  for select to authenticated using (is_installation_member(installation_id));

create policy "members read their installations' status reports" on status_reports
  for select to authenticated using (is_installation_member(installation_id));

create policy "members read their organization's audit log" on audit_log
  for select to authenticated using (is_org_member(org_id));

create policy "any logged-in user reads the model catalog" on model_catalog
  for select to authenticated using (true);

-- enrollment_tokens and agent_credentials: RLS on, no policies, no privileges for browser roles.
-- Only the service role (which bypasses RLS) can touch them.
