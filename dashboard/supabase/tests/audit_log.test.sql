-- writeAudit (lib/server/audit.ts) inserts with the service role. This checks that the row it
-- builds is accepted by the table, and that a signed-in user cannot do the same.
-- Keep the column names in step with lib/server/audit.ts.

begin;

insert into auth.users (id, email) values ('aaaaaaaa-0000-0000-0000-000000000001', 'a@example.test');
insert into organizations (id, name) values ('a0a0a0a0-0000-0000-0000-00000000000a', 'Org A');
insert into memberships (org_id, user_id, role) values
  ('a0a0a0a0-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-000000000001', 'owner');

set local role service_role;
insert into audit_log (org_id, actor_user_id, action, details) values
  ('a0a0a0a0-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-000000000001',
   'installation.created', '{"installation_id": "abc"}'),
  ('a0a0a0a0-0000-0000-0000-00000000000a', null, 'installation.revoked', '{}');
reset role;

do $$ begin
  if (select count(*) from audit_log) <> 2 then raise exception 'FAIL: the service role could not write audit rows'; end if;
end $$;

-- a signed-in user can read their organization's audit log but not add to it
select set_config('request.jwt.claims', json_build_object('sub', 'aaaaaaaa-0000-0000-0000-000000000001')::text, true);
set local role authenticated;
do $$ begin
  if (select count(*) from audit_log) <> 2 then raise exception 'FAIL: a member cannot read the audit log'; end if;
  begin
    insert into audit_log (org_id, action) values ('a0a0a0a0-0000-0000-0000-00000000000a', 'settings.saved');
    raise exception 'FAIL: a signed-in user wrote to the audit log';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

rollback;
