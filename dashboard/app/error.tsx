"use client";

import { LostPage } from "@/components/shell/lost-page";
import { Button } from "@/components/ui/button";

/** A page that failed. The message stays in the server's logs; the reference finds it there. */
export default function ErrorPage({ error, retry }: { error: unknown; retry: () => void }) {
  const digest =
    error instanceof Error && "digest" in error && typeof error.digest === "string"
      ? error.digest
      : null;
  return (
    <LostPage
      title="This page could not be loaded"
      description="Something failed in the dashboard. Your pods are not affected: they run on your own machine."
    >
      <Button onClick={() => retry()}>Try again</Button>
      {digest ? (
        <p className="text-muted-foreground w-full pt-2 text-xs">
          Reference: <code className="select-all">{digest}</code>
        </p>
      ) : null}
    </LostPage>
  );
}
