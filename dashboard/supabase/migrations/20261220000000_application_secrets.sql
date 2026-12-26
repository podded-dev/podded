-- Application secrets sealed in the browser (#301, ADR 17 §7).
--
-- An owner or admin enters an application secret's value on the Keys & access page; the browser seals
-- it to the machine key with its bound hosts as the envelope's destination, as it seals the provider
-- key (20261218000000_sealed_secrets.sql). Stored the same way: ciphertext, and what the page shows
-- about it. The provider key's destination is one host; an application secret's is the sorted list of
-- its bound hosts, kept in its own column, so each kind's check stays exact.

alter table public.sealed_secrets
  drop constraint sealed_secrets_kind_check,
  add constraint sealed_secrets_kind_check check (kind in ('provider_key', 'application_secret'));

-- An application secret is named as the environment variable the pods get (Contract 1).
alter table public.sealed_secrets
  add constraint sealed_secrets_application_secret_name_check
    check (kind <> 'application_secret' or name ~ '^[A-Za-z_][A-Za-z0-9_]{0,63}$');

-- Whether `hosts` is an application secret's sealed destination: 1 to 10 hosts by the `egressHosts`
-- rule (exact, lowercase, at least one dot, a last label starting with a letter: never an IP address),
-- sorted byte by byte as the browser sorts them, none twice.
create function public.valid_bound_hosts(hosts text[]) returns boolean
language sql immutable set search_path = '' as $$
  select cardinality(hosts) between 1 and 10
     and array_position(hosts, null) is null
     and not exists (
       select 1 from unnest(hosts) with ordinality as h(host, i)
       where char_length(h.host) > 253
          or h.host !~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$'
          or (h.i > 1 and hosts[h.i - 1] collate "C" >= h.host collate "C"))
$$;

-- Where the machine may send it, as sealed: one host for the provider key, the list of bound hosts for
-- an application secret. Each kind has exactly its own.
alter table public.sealed_secrets
  alter column destination drop not null,
  add column bound_hosts text[]
    constraint sealed_secrets_bound_hosts_check check (bound_hosts is null or public.valid_bound_hosts(bound_hosts)),
  add constraint sealed_secrets_destination_kind_check check (
    case kind when 'application_secret' then destination is null and bound_hosts is not null
              else destination is not null and bound_hosts is null end);

comment on column public.sealed_secrets.bound_hosts is
  'An application secret''s bound hosts as sealed (ADR 17 §7): the settings can narrow them, never widen them.';

-- Members read what the page shows: the bound hosts too, never the ciphertext.
grant select (bound_hosts) on public.sealed_secrets to authenticated;

-- ---------------------------------------------------------------- save_sealed_secret
-- Gains `p_bound_hosts`, an application secret's destination (and `p_destination` null). The rules are
-- the provider key's: the confirmed machine key, no key waiting, the stored version plus one.
-- A new argument changes the signature: replace the function.
drop function public.save_sealed_secret(uuid, text, text, integer, text, text, text, uuid);

create function public.save_sealed_secret(
  p_installation_id uuid,
  p_kind text,
  p_name text,
  p_version integer,
  p_ciphertext text,
  p_fingerprint text,
  p_destination text,
  p_user_id uuid,
  p_bound_hosts text[] default null
) returns text
language plpgsql set search_path = '' as $$
declare
  stored integer;
begin
  perform 1 from public.installations i where i.id = p_installation_id for no key update;
  if not found then
    raise exception 'Unknown installation.' using errcode = 'foreign_key_violation';
  end if;
  if exists (
    select 1 from public.machine_keys k
    where k.installation_id = p_installation_id and k.confirmed_at is null and k.dismissed_at is null
  ) then
    return 'key_pending';
  end if;
  if not exists (
    select 1 from public.machine_keys k
    where k.installation_id = p_installation_id and k.fingerprint = p_fingerprint
      and k.confirmed_at is not null and k.superseded_at is null
  ) then
    return 'key_changed';
  end if;

  select s.version into stored from public.sealed_secrets s
   where s.installation_id = p_installation_id and s.kind = p_kind and s.name = p_name;
  if p_version is distinct from coalesce(stored, 0) + 1 then
    return 'changed';
  end if;

  insert into public.sealed_secrets
      (installation_id, kind, name, version, ciphertext, fingerprint, destination, bound_hosts, saved_by)
    values (p_installation_id, p_kind, p_name, p_version, p_ciphertext, p_fingerprint, p_destination,
            p_bound_hosts, p_user_id)
  on conflict (installation_id, kind, name) do update
    set version = excluded.version, ciphertext = excluded.ciphertext, fingerprint = excluded.fingerprint,
        destination = excluded.destination, bound_hosts = excluded.bound_hosts, saved_at = now(),
        saved_by = excluded.saved_by, removed_at = null, removed_by = null;
  return 'saved';
end $$;

revoke all on function public.save_sealed_secret(uuid, text, text, integer, text, text, text, uuid, text[])
  from public, anon, authenticated;
grant execute on function public.save_sealed_secret(uuid, text, text, integer, text, text, text, uuid, text[])
  to service_role;
