import { Plus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { PageHeader } from "@/components/shell/page-header";
import { buttonVariants } from "@/components/ui/button";
import { ContentSkeleton } from "@/components/shell/page-skeleton";

import { ADD_INSTALLATION_HREF, InstallationsContent } from "./installations-content";

export const metadata: Metadata = { title: "Installations" };

// The query string is request-time data, so it is read inside Suspense (cacheComponents).
async function FilteredInstallations({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { archived } = await searchParams;
  return <InstallationsContent showArchived={archived === "1"} />;
}

export default function InstallationsPage({ searchParams }: PageProps<"/installations">) {
  return (
    <>
      <PageHeader
        title="Installations"
        description="The machines running Podded, and whether they have your latest settings."
        actions={
          <Link href={ADD_INSTALLATION_HREF} className={buttonVariants()}>
            <Plus aria-hidden="true" />
            Add installation
          </Link>
        }
      />
      <Suspense fallback={<ContentSkeleton />}>
        <FilteredInstallations searchParams={searchParams} />
      </Suspense>
    </>
  );
}
