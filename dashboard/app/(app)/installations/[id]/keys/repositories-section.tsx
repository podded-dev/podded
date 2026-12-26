import { InstallCommandBox } from "@/app/(app)/installations/new/install-command-box";
import { formatLastSeen } from "@/lib/installations/format";
import {
  deployKeyLink,
  KEY_HOSTS,
  type RepoKeyRow,
  type RepoKeyStatus,
} from "@/lib/installations/repo-keys";
import { isSilent } from "@/lib/installation-state";

import { KeyStatusBadge } from "./key-status-badge";
import { Procedure } from "./procedure";
import type { ChainState } from "./trust-chain";

const STATUS: Record<RepoKeyStatus, string> = {
  ok: "Working",
  unauthorized: "Refused by the host",
  unreachable: "Host unreachable",
  none: "No key yet",
  "older-agent-key": "Key on the machine, status unknown",
  "older-agent-no-key": "No key yet",
  waiting: "Waiting for the machine",
};

/** How each status stands, for its badge: working, someone has to act, or the machine's turn. */
const STATE: Record<RepoKeyStatus, ChainState> = {
  ok: "ok",
  unauthorized: "action",
  unreachable: "action",
  none: "waiting",
  "older-agent-key": "waiting",
  "older-agent-no-key": "action",
  waiting: "waiting",
};

const PROVIDED_ON_MACHINE =
  "Key provided on the machine (git-key add): its public half is not kept there, so register it on the repository from where the key was made.";

/** The host part of a repository URL, for the sentence on a host we cannot link to. */
function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "the host";
  }
}

/** How to register the key's public half on the repository, step by step. */
function RegisterSteps({ row, publicKey }: { row: RepoKeyRow; publicKey: string }) {
  const link = deployKeyLink(row.url);
  return (
    <Procedure kicker="On the host">
      <ol className="list-decimal space-y-2 pl-5 text-sm">
        <li>
          Copy the public key:
          <InstallCommandBox command={publicKey} label={`Copy the public key of ${row.url}`} />
        </li>
        <li>
          {link ? (
            <>
              Add it as a deploy key on {KEY_HOSTS[link.host].name}:{" "}
              <a
                href={link.href}
                target="_blank"
                rel="noreferrer"
                className="underline underline-offset-2"
              >
                {KEY_HOSTS[link.host].linkText}
              </a>
              .
            </>
          ) : (
            <>
              On {hostOf(row.url)}, add it as a deploy key (sometimes called an access key) in the
              repository&apos;s settings.
            </>
          )}
        </li>
        {row.access === "write" ? (
          <li>
            {link ? (
              <>
                Tick <strong>{KEY_HOSTS[link.host].writeCheckbox}</strong>: a role writes to this
                repository.
              </>
            ) : (
              <>Give the key write access: a role writes to this repository.</>
            )}
          </li>
        ) : null}
        <li>The status updates after the machine&apos;s next check.</li>
      </ol>
    </Procedure>
  );
}

/** What to do about a repository's key, under its status. */
function NextStep({ row }: { row: RepoKeyRow }) {
  const note = (text: React.ReactNode) => <p className="text-muted-foreground text-sm">{text}</p>;
  switch (row.status) {
    case "waiting":
    case "older-agent-key": // An older agent does not send the public half: nothing more is known.
      return null;
    case "none":
      return note("The machine makes the key on its next check, then shows its public half here.");
    case "older-agent-no-key":
      return note(
        <>
          This machine&apos;s agent is too old to make keys itself: update the machine and it makes
          one on its next check, or bring your own with <code>git-key add</code>.
        </>,
      );
    case "ok":
      return row.publicKey ? null : note(PROVIDED_ON_MACHINE);
    case "unauthorized":
    case "unreachable":
      return row.publicKey ? (
        <RegisterSteps row={row} publicKey={row.publicKey} />
      ) : (
        note(PROVIDED_ON_MACHINE)
      );
  }
}

/**
 * Each repository of the roles with its deploy key's status and, until the host accepts the key,
 * how to register it. `now` is when the page was read, to tell a stale report from a current one.
 */
export function RepositoriesSection({
  rows,
  lastSeenAt,
  now,
}: {
  rows: readonly RepoKeyRow[];
  lastSeenAt: string | null;
  now: Date;
}) {
  return (
    <section aria-labelledby="keys-repositories" className="space-y-4">
      <h2 id="keys-repositories" className="text-lg font-semibold">
        Repositories
      </h2>
      <p className="text-muted-foreground text-sm">
        The machine makes a deploy key for each repository and keeps its private half. Only the
        public half reaches Podded, for you to register on the repository&apos;s host.
      </p>
      {isSilent(lastSeenAt, now) ? (
        <p className="text-muted-foreground text-sm">
          {lastSeenAt === null
            ? "The machine has not reported yet: these statuses are not known."
            : `The machine last reported ${formatLastSeen(lastSeenAt, now).toLowerCase()}: these statuses may be out of date.`}
        </p>
      ) : null}
      {rows.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          No role uses a repository yet. Add one to a role and its deploy key shows here.
        </p>
      ) : (
        <ul className="space-y-4">
          {rows.map((row) => (
            <li
              key={row.url}
              aria-label={row.url}
              className="bg-card space-y-3 rounded-xl border p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <code className="text-sm break-all">{row.url}</code>
                <KeyStatusBadge state={STATE[row.status]} data-status={row.status}>
                  {STATUS[row.status]}
                </KeyStatusBadge>
              </div>
              <p className="text-muted-foreground text-sm">
                Used by {row.roles.join(", ")}, to {row.access}.
              </p>
              <NextStep row={row} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
