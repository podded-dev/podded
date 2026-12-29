import { PageHeader } from "@/components/shell/page-header";

/** In place of what depends on an installation's mode, until its machine has reported. */
export function NotReportedNotice() {
  return (
    <p className="text-muted-foreground text-sm">
      The machine has not reported yet. What it runs appears here once it does.
    </p>
  );
}

/** A page that only one mode has, until the machine has reported which one it runs. */
export function NotReportedPage({ title }: { title: string }) {
  return (
    <>
      <PageHeader title={title} />
      <NotReportedNotice />
    </>
  );
}
