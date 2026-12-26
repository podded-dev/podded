import { UpdateButton } from "@/app/(app)/installations/[id]/update-button";
import { formatLastSeen } from "@/lib/installations/format";
import type { InstallationReleaseView } from "@/lib/installations/release";

/**
 * The release block of an installation's Overview page (ADR 9): what the machine runs, what this
 * dashboard offers, what changed in between, and the one button that asks the machine to update.
 *
 * Nothing here applies anything. Pressing Update records the choice; the machine's own agent reads
 * it on its next poll. "Manual" only means something if a client can see they are behind and what
 * they would get, so this block is shown whether or not there is an update to make.
 */
export function ReleaseBlock({
  installationId,
  name,
  release,
  now,
}: {
  installationId: string;
  name: string;
  release: InstallationReleaseView;
  now: Date;
}) {
  const { running, offered, behind, changes, pending } = release;
  return (
    <section aria-labelledby="release-heading" className="max-w-2xl space-y-4">
      <h2 id="release-heading" className="text-lg font-semibold tracking-tight">
        Release
      </h2>

      <dl className="grid grid-cols-[max-content_1fr] items-center gap-x-6 gap-y-2 text-sm">
        <dt className="text-muted-foreground">Running</dt>
        <dd>{running ?? "Not reported (an agent from before updates)"}</dd>
        <dt className="text-muted-foreground">Available</dt>
        <dd>{offered ?? "None configured"}</dd>
      </dl>

      {pending ? (
        <p role="status" className="text-sm">
          Update to {pending.version} requested{" "}
          <time dateTime={pending.at}>{formatLastSeen(pending.at, now).toLowerCase()}</time>. The
          machine applies it at its next check; this page shows the new version once it has.
        </p>
      ) : null}

      {behind && offered ? (
        <div className="space-y-3">
          {changes.length > 0 ? (
            <div className="space-y-2">
              <h3 className="text-sm font-medium">What changes</h3>
              {changes.map((change) => (
                <div key={change.version} className="text-sm">
                  <p className="text-muted-foreground">{change.version}</p>
                  <ul className="list-disc space-y-1 pl-5">
                    {change.notes.map((note) => (
                      <li key={note}>{note}</li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          ) : null}
          <UpdateButton installationId={installationId} name={name} version={offered} />
          {running === null ? (
            <p className="text-muted-foreground text-sm">
              This machine has never said which release it runs. An agent old enough not to say
              never asks for one either, so it will not update itself: if nothing changes here, run
              the install command on the machine once by hand, and the button works from then on.
            </p>
          ) : null}
        </div>
      ) : (
        <p className="text-muted-foreground text-sm">
          {offered === null
            ? "This dashboard is not configured with a release to offer."
            : "This machine runs the release this dashboard offers."}
        </p>
      )}
    </section>
  );
}
