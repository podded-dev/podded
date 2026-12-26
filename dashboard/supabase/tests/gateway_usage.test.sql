-- gateway_usage and installation_cost_inputs (migration 20261119120000_gateway_usage.sql), and the
-- usage an agent's report carries (#187).

begin;

insert into organizations (id, name) values ('a0a0a0a0-0000-0000-0000-00000000000a', 'Org A');
insert into installations (id, org_id, name) values
  ('a1a1a1a1-0000-0000-0000-000000000001', 'a0a0a0a0-0000-0000-0000-00000000000a', 'Machine 1'),
  ('a1a1a1a1-0000-0000-0000-000000000002', 'a0a0a0a0-0000-0000-0000-00000000000a', 'Machine 2');

set local role service_role;

-- ------------------------------------------------- a report's usage is stored, and replaced, not added
do $$
declare
  one uuid := 'a1a1a1a1-0000-0000-0000-000000000001';
  two uuid := 'a1a1a1a1-0000-0000-0000-000000000002';
begin
  perform public.record_agent_status(one, null, 'ok', null, 'v', 'c', '{}', 500, null, null, null, null, null,
    '[{"day":"2026-11-18","pod":"alice","role":"backend","model":"qwen3-coder","requests":3,"input_tokens":100,"output_tokens":20},
      {"day":"2026-11-18","pod":"bob","role":"data","model":"qwen3-coder","requests":1,"input_tokens":5,"output_tokens":1}]');
  if (select count(*) from gateway_usage where installation_id = one) <> 2 then
    raise exception 'FAIL: the usage of a report was not stored';
  end if;

  -- The same day again, later in the day: it replaces, it does not add up.
  perform public.record_agent_status(one, null, 'ok', null, 'v', 'c', '{}', 500, null, null, null, null, null,
    '[{"day":"2026-11-18","pod":"alice","role":null,"model":"qwen3-coder","requests":4,"input_tokens":150,"output_tokens":30}]');
  if not exists (select 1 from gateway_usage where installation_id = one and pod_id = 'alice'
                 and requests = 4 and input_tokens = 150 and output_tokens = 30) then
    raise exception 'FAIL: a later report did not replace the day''s counts';
  end if;
  -- A role the agent no longer knows leaves the stored one alone; a pod not mentioned is untouched.
  if (select role from gateway_usage where installation_id = one and pod_id = 'alice') <> 'backend' then
    raise exception 'FAIL: a report without a role erased the one stored';
  end if;
  if (select count(*) from gateway_usage where installation_id = one) <> 2 then
    raise exception 'FAIL: a report removed a row it did not mention';
  end if;

  -- A report with no usage leaves it all as it is; another installation's rows are its own.
  perform public.record_agent_status(one, null, 'ok', null, 'v', 'c', '{}', 500);
  perform public.record_agent_status(two, null, 'ok', null, 'v', 'c', '{}', 500, null, null, null, null, null,
    '[{"day":"2026-11-18","pod":"alice","role":"backend","model":"qwen3-coder","requests":9,"input_tokens":1,"output_tokens":1}]');
  if (select sum(requests) from gateway_usage where installation_id = one) <> 5
     or (select requests from gateway_usage where installation_id = two) <> 9 then
    raise exception 'FAIL: usage leaked between reports or installations';
  end if;
end $$;

-- ------------------------------------------------- only counts of the right shape are stored
do $$
declare
  one uuid := 'a1a1a1a1-0000-0000-0000-000000000001';
  bad jsonb;
begin
  foreach bad in array array[
    '[{"day":"2026-11-18","pod":"Alice","role":null,"model":"m","requests":1,"input_tokens":1,"output_tokens":1}]'::jsonb,
    '[{"day":"2026-11-18","pod":"alice","role":null,"model":"Qwen/Qwen3","requests":1,"input_tokens":1,"output_tokens":1}]'::jsonb,
    '[{"day":"2026-11-18","pod":"alice","role":null,"model":"m","requests":-1,"input_tokens":1,"output_tokens":1}]'::jsonb,
    '{"not":"a list"}'::jsonb
  ] loop
    begin
      perform public.record_agent_status(one, null, 'ok', null, 'v', 'c', '{}', 500, null, null, null, null, null, bad);
      raise exception 'FAIL: usage of the wrong shape was accepted: %', bad;
    exception when check_violation then null; end;
  end loop;
end $$;

-- ------------------------------------------------- the cost inputs
do $$
declare one uuid := 'a1a1a1a1-0000-0000-0000-000000000001';
begin
  insert into installation_cost_inputs (installation_id) values (one);
  if not exists (select 1 from installation_cost_inputs where installation_id = one
                 and claude_seats = 0 and claude_seat_price_usd = 0 and model_prices = '{}') then
    raise exception 'FAIL: the cost inputs do not start empty';
  end if;
  begin
    update installation_cost_inputs set claude_seats = -1 where installation_id = one;
    raise exception 'FAIL: a negative number of seats was accepted';
  exception when check_violation then null; end;
  begin
    update installation_cost_inputs set model_prices = '[]' where installation_id = one;
    raise exception 'FAIL: prices that are not an object were accepted';
  exception when check_violation then null; end;
end $$;

-- ------------------------------------------------- both go with their installation
do $$
declare two uuid := 'a1a1a1a1-0000-0000-0000-000000000002';
begin
  insert into installation_cost_inputs (installation_id) values (two);
  delete from installations where id = two;
  if exists (select 1 from gateway_usage where installation_id = two)
     or exists (select 1 from installation_cost_inputs where installation_id = two) then
    raise exception 'FAIL: usage or cost inputs outlived their installation';
  end if;
end $$;

reset role;
rollback;
