import { Plus, Server } from "lucide-react";
import Link from "next/link";

import { InstallationsTable } from "@/components/installations/installations-table";
import { buttonVariants } from "@/components/ui/button";
import { EmptyState } from "@/components/shell/empty-state";
import { listInstallations } from "@/lib/installations/list";

export const ADD_INSTALLATION_HREF = "/installations/new";

/** Request-time data (session, then the database), so the page renders it inside Suspense. */
export async function InstallationsContent() {
  const rows = await listInstallations();
  // After the data: reading the clock before it would make the page time-dependent while
  // prerendering. The state of each row is worked out against this one moment.
  const now = new Date();

  if (rows.length === 0) {
    return (
      <EmptyState
        icon={<Server className="size-8" />}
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
  return <InstallationsTable rows={rows} now={now} />;
}
