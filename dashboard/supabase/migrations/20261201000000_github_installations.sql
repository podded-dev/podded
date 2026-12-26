-- The organization's GitHub App installations (#243, docs/specs/previews.md §4.3, §8.1), and the
-- single-use `state` of the connect flow that creates them.
--
-- An installation is linked to one Podded organization only: `installation_id` is unique, so a
-- second organization trying to claim one that is already connected is refused. The row holds no
-- token: the App's private key stays in the dashboard's environment, and the user token of the
-- connect flow is only used to check who installed the App, then dropped.

create table public.github_installations (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  installation_id bigint not null unique check (installation_id > 0),
  -- 'client' is a client's own App (strict mode, §4.7): designed for, not built.
  app text not null default 'podded' check (app in ('podded', 'client')),
  account_login text not null check (char_length(account_login) between 1 and 100),
  account_type text not null check (account_type in ('Organization', 'User')),
  suspended_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid references auth.users (id) on delete set null
);
create index github_installations_org_id_idx on public.github_installations (org_id);
create index github_installations_created_by_idx on public.github_installations (created_by);

comment on table public.github_installations is
  'GitHub App installations connected to an organization. One organization per installation. No token.';

-- The `state` of a connect in progress: random, tied to the user and the organization, ten minutes,
-- stored hashed. It is deleted when the callback uses it, so it works once.
create table public.github_connect_states (
  state_hash text primary key check (state_hash ~ '^[0-9a-f]{64}$'),
  org_id uuid not null references public.organizations (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index github_connect_states_org_id_idx on public.github_connect_states (org_id);
create index github_connect_states_user_id_idx on public.github_connect_states (user_id);
create index github_connect_states_expires_at_idx on public.github_connect_states (expires_at);

comment on table public.github_connect_states is
  'Single-use state of the GitHub connect flow, hashed. Deleted when used.';

revoke all on public.github_installations, public.github_connect_states from anon, authenticated;
grant select, insert, update, delete on public.github_installations, public.github_connect_states
  to service_role;
-- Members see which GitHub account is connected; only the service role writes.
grant select on public.github_installations to authenticated;

alter table public.github_installations enable row level security;
alter table public.github_connect_states enable row level security;

create policy "members read their organization's GitHub installations" on public.github_installations
  for select to authenticated using (public.is_org_member(org_id));

-- github_connect_states: RLS on, no policy, no grant to browser roles.
