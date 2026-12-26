-- Agent enrollment, in one transaction: spend the enrollment token, create the agent key, and mark
-- the installation connected with the versions the agent reported. All three happen or none does.
--
-- Atomic on purpose. revoke_installation() spends an installation's unused token first and then
-- revokes its keys; that leaves no live key on a revoked installation only if the key is created in
-- the same transaction that spends the token. Spending the token and inserting the key in two
-- separate calls would leave a gap in which a revoke finds no key to revoke.
--
-- One request, one key: if the response to a successful call is lost, a retry with the same token
-- finds it spent and gets no row. The key cannot be handed out twice, so the administrator adds the
-- installation again (a new token).
--
-- Both secrets arrive hashed (SHA-256, computed in code). Returns no row when the token is unknown,
-- expired or already used (the caller cannot tell which). Service role only, like the other
-- enrollment functions.

create function public.enroll_installation(
  p_token_hash text,
  p_key_hash text,
  p_agent_version text,
  p_chart_version text
) returns table (installation_id uuid)
language plpgsql set search_path = '' as $$
#variable_conflict use_column
declare
  spent record;
begin
  select * into spent from public.consume_enrollment_token(p_token_hash);
  if not found then
    return;
  end if;

  insert into public.agent_credentials (installation_id, key_hash)
    values (spent.installation_id, p_key_hash);
  update public.installations
     set state = 'connected',
         agent_version = p_agent_version,
         chart_version = p_chart_version,
         last_seen_at = now()
   where id = spent.installation_id;

  installation_id := spent.installation_id;
  return next;
end $$;

revoke all on function public.enroll_installation(text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.enroll_installation(text, text, text, text) to service_role;
