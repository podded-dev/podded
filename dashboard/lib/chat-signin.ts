/**
 * What a tester needs to sign in to the chat app, as the installer sets it up. The password is
 * never here: the dashboard does not know it and never stores, receives or shows it. The tester
 * reads it on the machine with CHAT_PASSWORD_COMMAND.
 *
 * Shared with installer/install.sh (WEBUI_ADMIN_EMAIL) and installer/README.md ("Chat app login"):
 * lib/chat-signin.test.ts fails when they drift apart.
 */
export const CHAT_ADMIN_LOGIN = "admin@private-ai.local";

/** Prints the first password, on the machine. The secret is not updated when the password is changed in the chat app. */
export const CHAT_PASSWORD_COMMAND =
  "kubectl -n private-ai get secret webui-admin -o jsonpath='{.data.password}' | base64 -d";
