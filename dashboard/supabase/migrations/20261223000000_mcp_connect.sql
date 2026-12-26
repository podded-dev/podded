-- Each developer's own token for an MCP server, given through a connect link (#347, ADR 20).
--
-- An owner or admin makes a link for a pod and sends it to the pod's developer, who has no account. The
-- page it opens asks for their personal key for each MCP server of the pod's role (a Linear API key…);
-- their browser seals it to the installation's confirmed machine key, like every sealed secret
-- (20261218000000_sealed_secrets.sql), and only the ciphertext is stored: kind `mcp_token`, named
-- `<server>_<pod id>`, its destination the server's host. The machine gives it to the MCP relay for
-- that pod only (ADR 19).
--
-- A link is a random token in the page's address. Only its SHA-256 is stored, it works once, and it
-- expires (24 hours, like an enrollment token): the time is the database's clock. It is spent when it
-- stores tokens, not when the page is opened, so a reload or a chat application previewing the link
-- does not spend it.

-- ---------------------------------------------------------------- sealed_secrets: the new kind
alter table public.sealed_secrets
  drop constraint sealed_secrets_kind_check,
  add constraint sealed_secrets_kind_check
    check (kind in ('provider_key', 'application_secret', 'mcp_token'));

-- Named after its server and its pod. Neither holds an underscore, so the name is cut in one place; a
-- server's name is at most 23 characters, so that with a pod's id (40) it fits a secret's name (64).
-- Its destination is its server's host: a hostname, never an IP address (the `egressHosts` rule).
alter table public.sealed_secrets
  add constraint sealed_secrets_mcp_token_check check (
    kind <> 'mcp_token' or (
      name ~ '^[a-z][a-z0-9-]{0,22}_[a-z]([a-z0-9-]{0,38}[a-z0-9])?$'
      and destination ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$'));

-- ---------------------------------------------------------------- mcp_connect_links
create table public.mcp_connect_links (
  id uuid primary key default gen_random_uuid(),
  installation_id uuid not null references public.installations (id) on delete cascade,
  -- The pod whose developer the link is for, as the settings name it.
  pod_id text not null
    constraint mcp_connect_links_pod_id_check check (pod_id ~ '^[a-z]([a-z0-9-]{0,38}[a-z0-9])?$'),
  -- SHA-256 of the link's token, hex: the token itself is shown once, to whoever made the link.
  token_hash text not null unique
    constraint mcp_connect_links_token_hash_check check (token_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  created_by uuid references auth.users (id) on delete set null,
  expires_at timestamptz not null,
  -- When it stored tokens, or was ended: by a newer link for its pod, or with its pod.
  used_at timestamptz
);
create index mcp_connect_links_installation_pod_idx on public.mcp_connect_links (installation_id, pod_id);
create index mcp_connect_links_created_by_idx on public.mcp_connect_links (created_by);

comment on table public.mcp_connect_links is
  'One-time links through which a pod''s developer gives their own MCP tokens: hashes only, never a token.';

revoke all on public.mcp_connect_links from anon, authenticated;
grant select, insert, update, delete on public.mcp_connect_links to service_role;
-- Members see that a link waits, and until when: never its hash.
grant select (id, installation_id, pod_id, created_at, created_by, expires_at, used_at)
  on public.mcp_connect_links to authenticated;
alter table public.mcp_connect_links enable row level security;
create policy "members read their installations' connect links" on public.mcp_connect_links
  for select to authenticated using (public.is_installation_member(installation_id));

-- ---------------------------------------------------------------- create_mcp_connect_link
-- A new link for a pod (owner or admin, and that the pod exists, checked by the caller). The links made
-- before for that pod and not used yet are ended: one link works per pod, the last one made. Returns
-- when it expires.
create function public.create_mcp_connect_link(
  p_installation_id uuid,
  p_pod_id text,
  p_token_hash text,
  p_ttl_seconds integer,
  p_user_id uuid
) returns timestamptz
language plpgsql set search_path = '' as $$
declare
  expires timestamptz;
begin
  if p_ttl_seconds is null or p_ttl_seconds <= 0 then
    raise exception 'The link lifetime must be positive.' using errcode = 'check_violation';
  end if;
  perform 1 from public.installations i where i.id = p_installation_id for no key update;
  if not found then
    raise exception 'Unknown installation.' using errcode = 'foreign_key_violation';
  end if;
  update public.mcp_connect_links l
     set used_at = now()
   where l.installation_id = p_installation_id and l.pod_id = p_pod_id and l.used_at is null;
  insert into public.mcp_connect_links (installation_id, pod_id, token_hash, created_by, expires_at)
    values (p_installation_id, p_pod_id, p_token_hash, p_user_id, now() + make_interval(secs => p_ttl_seconds))
    returning expires_at into expires;
  return expires;
end $$;

-- ---------------------------------------------------------------- open_mcp_connect_link
-- What a link is for, while it works: unknown, used and expired links return no row, and the caller
-- cannot tell which. It does not spend the link.
create function public.open_mcp_connect_link(p_token_hash text)
returns table (installation_id uuid, pod_id text, expires_at timestamptz)
language sql stable set search_path = '' as $$
  select l.installation_id, l.pod_id, l.expires_at
    from public.mcp_connect_links l
   where l.token_hash = p_token_hash and l.used_at is null and l.expires_at > now()
$$;

-- ---------------------------------------------------------------- connect_mcp_tokens
-- Stores the tokens a developer's browser sealed through a link, and spends the link, together or not at
-- all. `p_tokens` is a list of {name, version, ciphertext, fingerprint, destination}; that each server
-- is one of the pod's role and each destination its host is checked by the caller, against the settings
-- and the catalog. Says why not, without spending the link (the developer can try again):
--   saved         stored, replacing the ones before; the link no longer works;
--   link_invalid  the link is unknown, used or expired;
--   wrong_pod     a token is not named for the link's pod;
--   changed       a version is not the stored one plus one (1 for the first);
--   key_changed   a token is not sealed to the installation's confirmed machine key;
--   key_pending   a machine key waits for a decision: nothing is sealed until an admin makes it.
-- The installation row is locked first, then the link's: of two simultaneous calls with one link, one
-- stores and the other finds it used. In that order because saving a settings version locks the
-- installation and then ends the links of the pods it deletes (the trigger below): the other order
-- would deadlock a developer connecting against an admin deleting their pod.
create function public.connect_mcp_tokens(p_token_hash text, p_tokens jsonb)
returns text
language plpgsql set search_path = '' as $$
declare
  link public.mcp_connect_links%rowtype;
  token record;
  stored integer;
begin
  if jsonb_typeof(p_tokens) is distinct from 'array' or jsonb_array_length(p_tokens) not between 1 and 20 then
    raise exception 'The tokens must be a list of 1 to 20.' using errcode = 'check_violation';
  end if;

  -- A link's installation never changes, so it is read without a lock, to know which row to lock.
  perform 1 from public.installations i
   where i.id = (select l.installation_id from public.mcp_connect_links l where l.token_hash = p_token_hash)
     for no key update;
  select * into link from public.mcp_connect_links l
   where l.token_hash = p_token_hash and l.used_at is null and l.expires_at > now()
     for update;
  if not found then
    return 'link_invalid';
  end if;

  if exists (
    select 1 from public.machine_keys k
    where k.installation_id = link.installation_id and k.confirmed_at is null and k.dismissed_at is null
  ) then
    return 'key_pending';
  end if;

  -- Every check before any write: a refusal stores nothing.
  for token in
    select * from jsonb_to_recordset(p_tokens)
      as t(name text, version integer, ciphertext text, fingerprint text, destination text)
  loop
    -- The link's pod, whole: `linear_x-bob-data` is not `bob-data`'s.
    if token.name is null or split_part(token.name, '_', 2) <> link.pod_id
       or token.name <> split_part(token.name, '_', 1) || '_' || link.pod_id then
      return 'wrong_pod';
    end if;
    if not exists (
      select 1 from public.machine_keys k
      where k.installation_id = link.installation_id and k.fingerprint = token.fingerprint
        and k.confirmed_at is not null and k.superseded_at is null
    ) then
      return 'key_changed';
    end if;
    select s.version into stored from public.sealed_secrets s
     where s.installation_id = link.installation_id and s.kind = 'mcp_token' and s.name = token.name;
    if token.version is distinct from coalesce(stored, 0) + 1 then
      return 'changed';
    end if;
  end loop;

  -- A name listed twice fails here, on the second insert of one statement.
  insert into public.sealed_secrets
      (installation_id, kind, name, version, ciphertext, fingerprint, destination, saved_by)
    select link.installation_id, 'mcp_token', t.name, t.version, t.ciphertext, t.fingerprint, t.destination, null
      from jsonb_to_recordset(p_tokens)
        as t(name text, version integer, ciphertext text, fingerprint text, destination text)
  on conflict (installation_id, kind, name) do update
    set version = excluded.version, ciphertext = excluded.ciphertext, fingerprint = excluded.fingerprint,
        destination = excluded.destination, saved_at = now(), saved_by = null,
        removed_at = null, removed_by = null;

  update public.mcp_connect_links l set used_at = now() where l.id = link.id;

  -- The developer has no account: recorded with no actor, as what the machine itself does.
  insert into public.audit_log (org_id, actor_user_id, action, details)
    select i.org_id, null, 'mcp_token.connected',
           jsonb_build_object(
             'installation_id', i.id, 'name', i.name, 'pod_id', link.pod_id,
             'servers', (select jsonb_agg(split_part(t.name, '_', 1) order by t.name)
                           from jsonb_to_recordset(p_tokens) as t(name text)))
      from public.installations i
     where i.id = link.installation_id;
  return 'saved';
end $$;

-- All three are for the server only, as the enrollment functions are: the dashboard checks who asks in
-- code, then calls them with the service role.
revoke all on function
  public.create_mcp_connect_link(uuid, text, text, integer, uuid),
  public.open_mcp_connect_link(text),
  public.connect_mcp_tokens(text, jsonb)
from public, anon, authenticated;
grant execute on function
  public.create_mcp_connect_link(uuid, text, text, integer, uuid),
  public.open_mcp_connect_link(text),
  public.connect_mcp_tokens(text, jsonb)
to service_role;

-- ---------------------------------------------------------------- deleting a pod deletes its tokens
-- Whenever a settings version is saved (by any path: the pods page, a restored version, a role change),
-- the tokens of the pods it no longer has are removed, and their unused links ended. As for every
-- removed secret, the row and its version stay without the ciphertext, so a pod made later with the
-- same id starts with no token, and its developer's first one continues the versions: the machine,
-- which never gives a removed version again, accepts it. Chat-mode settings (no `pods`) touch nothing.
create function public.forget_mcp_tokens_of_removed_pods() returns trigger
language plpgsql set search_path = '' as $$
begin
  if jsonb_typeof(new.settings -> 'pods') is distinct from 'array' then
    return new;
  end if;
  update public.sealed_secrets s
     set ciphertext = null, removed_at = now(), removed_by = new.created_by
   where s.installation_id = new.installation_id and s.kind = 'mcp_token' and s.ciphertext is not null
     and not exists (
       select 1 from jsonb_array_elements(new.settings -> 'pods') p
       where p ->> 'id' = split_part(s.name, '_', 2));
  update public.mcp_connect_links l
     set used_at = now()
   where l.installation_id = new.installation_id and l.used_at is null
     and not exists (
       select 1 from jsonb_array_elements(new.settings -> 'pods') p where p ->> 'id' = l.pod_id);
  return new;
end $$;

create trigger settings_versions_forget_mcp_tokens after insert on public.settings_versions
  for each row execute function public.forget_mcp_tokens_of_removed_pods();
