-- installations.chat_url: null or an http:// / https:// address of at most 200 characters without
-- spaces. Never another scheme (javascript:, data:, ...).

begin;

insert into organizations (id, name) values ('a0a0a0a0-0000-0000-0000-00000000000a', 'Org A');
insert into installations (id, org_id, name) values
  ('a1a1a1a1-0000-0000-0000-000000000001', 'a0a0a0a0-0000-0000-0000-00000000000a', 'A');

do $$
declare
  good text;
  bad text;
  refused boolean;
begin
  foreach good in array array[
    'http://192.168.1.20:30080', 'https://chat.example.com/', 'HTTP://Example.com',
    'http://example.com/' || repeat('a', 181)
  ] loop
    update installations set chat_url = good;
  end loop;
  update installations set chat_url = null;

  foreach bad in array array[
    'javascript:alert(1)', 'data:text/html,hi', 'ftp://example.com', '192.168.1.20:30080',
    'http://', 'http://exa mple.com', '', 'http://example.com/' || repeat('a', 182)
  ] loop
    refused := false;
    begin
      update installations set chat_url = bad;
    exception when check_violation then
      refused := true;
    end;
    if not refused then
      raise exception 'FAIL: chat_url % was accepted', left(bad, 40);
    end if;
  end loop;
end $$;

rollback;
