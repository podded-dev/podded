-- The client's secrets for one installation (#186, ADR 11). Today there is one: the key for the
-- model gateway's provider (Together, Fireworks, any OpenAI-compatible service). The agent reads it
-- with its settings and writes it into a Secret on the machine; it never enters a pod.
--
-- What is stored is ciphertext, never the key: AES-256-GCM with a fresh IV per record and the
-- authentication tag kept with it (lib/server/secret-box.ts). The keys that open it are in the
-- dashboard's environment (CREDENTIAL_KEYS) and never in Postgres, so a copy of this database is
-- ciphertext and nothing else. The `v<n>:` in front names the key that sealed the record, so a key
-- can be rotated without rewriting everything at once.
--
-- Not a settings version: a secret is not a setting. Versions are history that is never edited and
-- that members can read; this table holds one current value per kind, and no browser role can read
-- it at all (row level security with no policy, and no grant below).

create table public.installation_credentials (
  installation_id uuid not null references public.installations (id) on delete cascade,
  -- What the secret is for. One row per kind per installation.
  kind text not null check (kind in ('gateway_provider_key')),
  -- `v<n>:<base64 of IV | tag | ciphertext>`. The shape is checked here too, so a plain key cannot
  -- be written by mistake and later handed to a machine as if it were sealed.
  sealed text not null
    constraint installation_credentials_sealed_check
      check (sealed ~ '^v[1-9][0-9]*:[A-Za-z0-9+/]+={0,2}$' and char_length(sealed) between 29 and 16384),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users (id) on delete set null,
  primary key (installation_id, kind)
);
create index installation_credentials_updated_by_idx
  on public.installation_credentials (updated_by);

comment on table public.installation_credentials is
  'One sealed secret per kind per installation. Ciphertext only; the keys live in the dashboard''s environment.';
comment on column public.installation_credentials.sealed is
  'v<n>:<base64 of IV | tag | ciphertext>, AES-256-GCM. v<n> names the key that sealed it.';

-- Browser roles get nothing: not a policy away from reading it, a grant away.
revoke all on public.installation_credentials from anon, authenticated;
grant select, insert, update, delete on public.installation_credentials to service_role;

-- Row level security with no policy at all: even with a grant, nothing but the service role reads
-- or writes this table.
alter table public.installation_credentials enable row level security;
