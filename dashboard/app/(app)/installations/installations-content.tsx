import { Archive, Plus, Server } from "lucide-react";
import Link from "next/link";

import { InstallationsTable } from "@/components/installations/installations-table";
import { buttonVariants } from "@/components/ui/button";
import { Agent } from "@/components/shell/agent";
import { EmptyState } from "@/components/shell/empty-state";
import { MenuInStep } from "@/components/shell/menu-in-step";
import { attentionCounts } from "@/lib/installations/attention";
import { listInstallations } from "@/lib/installations/list";
import { loadAttention } from "@/lib/installations/load-attention";

export const ADD_INSTALLATION_HREF = "/installations/new";
const LIST_HREF = "/installations";
const WITH_ARCHIVED_HREF = `${LIST_HREF}?archived=1`;

/**
 * The installations, without the archived ones unless `showArchived`: they are then listed among the
 * others, marked. Request-time data (session, then the database), so the page renders it inside
 * Suspense.
 */
export async function InstallationsContent({
  showArchived = false,
}: { showArchived?: boolean } = {}) {
  const [all, items] = await Promise.all([listInstallations(), loadAttention()]);
  // After the data: reading the clock before it would make the page time-dependent while
  // prerendering. The state of each row is worked out against this one moment.
  const now = new Date();

  if (all.length === 0) {
    return (
      <EmptyState
        icon={<Agent mood="asleep" />}
        title="No installations yet"
        description="Add your first installation to get the install command for the machine that will run Podded."
        action={
          <Link href={ADD_INSTALLATION_HREF} className={buttonVariants()}>
            <Plus aria-hidden="true" />
            Add your first installation
          </Link>
        }
      />
    );
  }

  const notArchived = all.filter((row) => row.archived_at === null);
  const archivedCount = all.length - notArchived.length;
  const rows = showArchived ? all : notArchived;
  // A link, so the filter lives in the address and works without JavaScript, like the audit log's.
  const filter =
    archivedCount === 0 ? null : (
      <Link
        href={showArchived ? LIST_HREF : WITH_ARCHIVED_HREF}
        className={buttonVariants({ variant: "outline", size: "sm" })}
      >
        <Archive aria-hidden="true" />
        {showArchived ? "Hide archived" : `Show archived (${archivedCount})`}
      </Link>
    );

  if (rows.length === 0) {
    return (
      <EmptyState
        icon={<Server className="size-8" />}
        title="No installations in the list"
        description="Every installation of your organization is archived."
        action={filter}
      />
    );
  }
  const attention = Object.fromEntries(
    rows.map(({ id }) => [id, attentionCounts(items.get(id) ?? [])]),
  );
  return (
    <div className="space-y-4">
      <MenuInStep attention={attention} />
      {filter ? <div className="flex justify-end">{filter}</div> : null}
      <InstallationsTable rows={rows} attention={attention} now={now} />
    </div>
  );
}
