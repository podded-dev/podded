import { ExternalLink } from "lucide-react";

import { InstallCommandBox } from "@/app/(app)/installations/new/install-command-box";
import { buttonVariants } from "@/components/ui/button";
import { CHAT_ADMIN_LOGIN, CHAT_PASSWORD_COMMAND } from "@/lib/chat-signin";

/**
 * Where the chat is and how to sign in, at the top of an installation's Overview page. The address
 * is the one the machine's agent reports (a local address that follows the machine when its IP
 * changes). The password is never here: the dashboard does not know it, so a tester is sent to the
 * machine for it.
 */
export function ChatAppBlock({
  chatUrl,
}: {
  /** The address the machine's agent reported, or null when it has not reported one. */
  chatUrl: string | null;
}) {
  return (
    <section aria-labelledby="chat-app-heading" className="max-w-2xl space-y-4">
      <h2 id="chat-app-heading" className="text-lg font-semibold tracking-tight">
        Chat app
      </h2>

      {chatUrl ? (
        <div className="space-y-3">
          <a
            href={chatUrl}
            target="_blank"
            rel="noopener noreferrer"
            className={buttonVariants({ variant: "default" })}
          >
            Open chat
            <ExternalLink aria-hidden="true" />
            <span className="sr-only">(opens in a new tab)</span>
          </a>
          <InstallCommandBox command={chatUrl} label="Copy chat address" />
        </div>
      ) : (
        <p className="text-muted-foreground text-sm">
          The machine has not reported its chat address yet. It appears here once the machine is
          connected and runs an up-to-date agent.
        </p>
      )}

      <div className="space-y-2 text-sm">
        <p>
          Sign in as <code className="bg-muted rounded px-1.5 py-0.5">{CHAT_ADMIN_LOGIN}</code>.
        </p>
        <p className="text-muted-foreground">The first password is on the machine. Read it with:</p>
        <InstallCommandBox command={CHAT_PASSWORD_COMMAND} label="Copy password command" />
        <p className="text-muted-foreground text-xs">
          The password may have been changed in the chat app since: the machine keeps the first one.
        </p>
      </div>
    </section>
  );
}
