import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { NotConnectedNotice } from "@/components/installations/not-connected-notice";
import { PageHeader } from "@/components/shell/page-header";
import { PageSkeleton } from "@/components/shell/page-skeleton";
import { parsePeriod, periodRange, summarize } from "@/lib/cost";
import { loadCost } from "@/lib/server/cost-inputs";
import { loadInstallationSettings } from "@/lib/settings/load";
import { isWorkspaceSettings } from "@/lib/settings/stored";
import { requireUser } from "@/lib/supabase/require-user";

import { CostInputsForm } from "./cost-inputs-form";
import { CostView } from "./cost-view";

export const metadata: Metadata = { title: "Cost" };

// Route params, search params and the session are request-time data, so they are read inside Suspense
// (cacheComponents).
async function CostContent({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ period?: string | string[] }>;
}) {
  const { id } = await params;
  const { period: periodParam } = await searchParams;
  await requireUser();

  const loaded = await loadInstallationSettings(id);
  if (!loaded) notFound();
  const { installation, latest } = loaded;

  if (installation.mode === null) {
    return (
      <>
        <PageHeader title="Cost" />
        <NotConnectedNotice />
      </>
    );
  }

  if (installation.mode !== "workspaces") {
    return (
      <>
        <PageHeader title="Cost" />
        <p className="text-muted-foreground text-sm">
          This installation runs chat mode: it has no pods and no model gateway to cost.
        </p>
      </>
    );
  }

  const period = parsePeriod(periodParam);
  const range = periodRange(period, new Date());
  const { rows, inputs } = await loadCost(installation.id, range);
  const summary = summarize(rows, inputs.modelPrices);

  // The models to price: the gateway's, then any that were used or priced before and are gone.
  const settings = latest && isWorkspaceSettings(latest.settings) ? latest.settings : null;
  const models = [
    ...new Set([
      ...(settings?.gateway?.models.map((model) => model.alias) ?? []),
      ...rows.map((row) => row.model),
      ...Object.keys(inputs.modelPrices),
    ]),
  ];

  return (
    <>
      <PageHeader
        title="Cost"
        description="What your team's work on the open model costs, next to what your Claude seats cost."
      />
      <div className="space-y-10">
        <CostView
          installationId={installation.id}
          period={period}
          range={range}
          summary={summary}
          inputs={inputs}
        />
        {/* Remounted when what it starts from changes, so it never shows a stale price. */}
        <CostInputsForm
          key={JSON.stringify([inputs, models])}
          installationId={installation.id}
          initial={inputs}
          models={models}
        />
      </div>
    </>
  );
}

export default function CostPage({ params, searchParams }: PageProps<"/installations/[id]/cost">) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <CostContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}
