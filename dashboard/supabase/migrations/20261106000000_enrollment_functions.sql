-- Enrollment: creating an installation with its one-time token, spending that token, and revoking
-- an installation. Each is one statement (or one transaction) so it cannot be half done or raced.
--
-- All three are for the server only: the dashboard checks the caller's role in code, then calls
-- these with the service role. Nobody else may execute them (not anon, not logged-in users), so
-- they are not a back door around "users never write to tables".
--
-- Tokens arrive here already hashed (SHA-256, computed in code): the plain token never reaches the
-- database. Time is the database's clock, so a wrong clock on the web server cannot extend a token.

-- A new installation (state 'pending') and its enrollment token, together or not at all. Returns the
-- installation and the moment the token expires (the database's clock, so the page can show it).
create function public.create_installation(
  p_org_id uuid,
  p_name text,
  p_token_hash text,
  p_ttl_seconds integer
) returns table (installation_id uuid, expires_at timestamptz)
language plpgsql set search_path = '' as $$
#variable_conflict use_column
begin
  if p_ttl_seconds is null or p_ttl_seconds <= 0 then
    raise exception 'The token lifetime must be positive.' using errcode = 'check_violation';
  end if;

  -- The name check on the table decides what is a valid name (1 to 80 characters).
  insert into public.installations (org_id, name) values (p_org_id, p_name)
    returning id into installation_id;
  insert into public.enrollment_tokens (org_id, installation_id, token_hash, expires_at)
    values (p_org_id, installation_id, p_token_hash, now() + make_interval(secs => p_ttl_seconds))
    returning enrollment_tokens.expires_at into expires_at;
  return next;
end $$;

-- Spends an enrollment token. One UPDATE decides: of any number of simultaneous calls with the same
-- token, exactly one finds it unused (the others wait on the row lock, then see it used) and gets
-- the installation back. Unknown, expired and already used tokens return no row, and the caller
-- cannot tell which.
create function public.consume_enrollment_token(p_token_hash text)
returns table (installation_id uuid, org_id uuid)
language sql set search_path = '' as $$
  update public.enrollment_tokens t
     set used_at = now()
   where t.token_hash = p_token_hash
     and t.used_at is null
     and t.expires_at > now()
  returning t.installation_id, t.org_id
$$;

-- Revokes an installation: its agent keys stop working, and any enrollment token it has not used
-- yet is spent, so a revoked installation cannot enroll afterwards. Returns false when the
-- installation does not exist in that organization (nothing is changed then).
--
-- The order matters. The token is spent FIRST: if an enrollment is in flight (it holds that token
-- row), this waits for it to commit and then revokes the key it just created; if this goes first,
-- the enrollment finds the token spent. Either way no live key is left on a revoked installation,
-- provided enrollment spends the token and creates the key in one transaction.
create function public.revoke_installation(p_installation_id uuid, p_org_id uuid)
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
  return true;
end $$;

-- Default privileges would let anon and logged-in users call these. Only the service role may.
revoke all on function
  public.create_installation(uuid, text, text, integer),
  public.consume_enrollment_token(text),
  public.revoke_installation(uuid, uuid)
from public, anon, authenticated;
grant execute on function
  public.create_installation(uuid, text, text, integer),
  public.consume_enrollment_token(text),
  public.revoke_installation(uuid, uuid)
to service_role;
