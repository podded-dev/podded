-- The address of an installation's chat app, entered by an administrator and shown on the Overview
-- page with an "Open chat" button. It is only for the dashboard: the agent never receives it, and
-- it is not part of the settings (saving it makes no settings version).
--
-- Only an http:// or https:// address of at most 200 characters, without spaces, never another
-- scheme such as javascript:. The application validates it too; this is the last line of defence.
-- Written by the service role like the other writes (users only read, see the policies).

alter table public.installations add column chat_url text
  constraint installations_chat_url_check check (
    chat_url is null
    or (char_length(chat_url) <= 200 and chat_url ~* '^https?://[^[:space:]]+$')
  );

comment on column public.installations.chat_url is
  'Address of the chat app (http:// or https://, at most 200 characters), for the dashboard only. Null until entered.';
