import { ScrollText } from "lucide-react";
import Link from "next/link";

import { EmptyState } from "@/components/shell/empty-state";
import { Button, buttonVariants } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import type { AuditAction } from "@/lib/server/audit";

import type { AuditPage } from "./load-audit";

const ACTION_LABELS = {
  "installation.created": "Installation added",
  "installation.revoked": "Installation revoked",
  "installation.archived": "Installation archived",
  "installation.restored": "Installation restored",
  "installation.update_requested": "Update requested",
  "settings.saved": "Settings saved",
  "settings.restored": "Settings restored",
  "gateway.key_saved": "Gateway key saved",
  "gateway.key_removed": "Gateway key removed",
  "application_secret.saved": "Application secret saved",
  "application_secret.removed": "Application secret removed",
  "mcp_link.created": "Connect link made",
  "mcp_token.connected": "MCP server connected",
  "mcp_token.removed": "MCP token removed",
  "cost_inputs.saved": "Cost inputs saved",
  "member.invited": "Member invited",
  "member.removed": "Member removed",
  "github.connected": "GitHub connected",
  "preview.rebuilt": "Preview rebuilt",
  "preview.stopped": "Preview stopped",
  "machine_key.reported": "Machine key reported",
  "machine_key.confirmed": "Machine key confirmed",
  "machine_key.dismissed": "Machine key dismissed",
  "blocked_host.dismissed": "Blocked host dismissed",
} satisfies Record<AuditAction, string>;

/** "2 Nov 2026, 14:05 UTC": in UTC on purpose, so the server and the browser render the same text. */
function formatTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Unknown date";
  const text = date.toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "UTC",
  });
  return `${text} UTC`;
}

function pageHref(page: number, action: AuditAction | null): string {
  const params = new URLSearchParams();
  if (action) params.set("action", action);
  if (page > 1) params.set("page", String(page));
  const query = params.toString();
  return query ? `/audit?${query}` : "/audit";
}

/**
 * One page of the audit log: a filter by action type (a plain GET form, so it works without
 * JavaScript and the filter lives in the address), the entries, and Previous/Next links that keep
 * the filter. Read-only: nothing here changes an entry.
 */
export function AuditList({ audit }: { audit: AuditPage }) {
  const { entries, page, pageCount, total, action } = audit;
  return (
    <div className="space-y-4">
      <form method="get" action="/audit" className="flex flex-wrap items-end gap-2">
        <div className="space-y-1">
          <Label htmlFor="audit-action" className="text-muted-foreground text-xs font-normal">
            Action type
          </Label>
          <NativeSelect id="audit-action" name="action" defaultValue={action ?? ""} size="sm">
            <NativeSelectOption value="">All actions</NativeSelectOption>
            {Object.entries(ACTION_LABELS).map(([value, label]) => (
              <NativeSelectOption key={value} value={value}>
                {label}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
        <Button type="submit" variant="outline">
          Filter
        </Button>
        {action ? (
          <Link href="/audit" className={buttonVariants({ variant: "ghost" })}>
            Clear filter
          </Link>
        ) : null}
      </form>

      {entries.length === 0 ? (
        <EmptyState
          icon={<ScrollText className="size-8" />}
          title={action || page > 1 ? "No entries here" : "Nothing in the audit log yet"}
          description={
            action || page > 1
              ? "No entries match this page or filter."
              : "Changes to installations and settings appear here."
          }
          action={
            action || page > 1 ? (
              <Link href="/audit" className={buttonVariants({ variant: "outline" })}>
                Back to the full log
              </Link>
            ) : undefined
          }
        />
      ) : (
        <div className="overflow-x-auto rounded-xl border">
          <table className="w-full text-left text-sm">
            <thead className="text-muted-foreground border-b text-xs">
              <tr>
                <th scope="col" className="px-4 py-2.5 font-medium">
                  When
                </th>
                <th scope="col" className="px-4 py-2.5 font-medium">
                  Who
                </th>
                <th scope="col" className="px-4 py-2.5 font-medium">
                  What
                </th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {entries.map((entry) => (
                <tr key={entry.id}>
                  <td className="text-muted-foreground px-4 py-3 whitespace-nowrap">
                    <time dateTime={entry.createdAt}>{formatTime(entry.createdAt)}</time>
                  </td>
                  <td className="px-4 py-3">{entry.actor ?? "Unknown"}</td>
                  <td className="px-4 py-3">{entry.description}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <nav aria-label="Pagination" className="flex items-center justify-between gap-2 text-sm">
        <p className="text-muted-foreground">
          {total} {total === 1 ? "entry" : "entries"}, page {page} of {pageCount}
        </p>
        <div className="flex gap-2">
          {page > 1 ? (
            <Link
              href={pageHref(page - 1, action)}
              className={buttonVariants({ variant: "outline", size: "sm" })}
            >
              Previous
            </Link>
          ) : null}
          {page < pageCount ? (
            <Link
              href={pageHref(page + 1, action)}
              className={buttonVariants({ variant: "outline", size: "sm" })}
            >
              Next
            </Link>
          ) : null}
        </div>
      </nav>
    </div>
  );
}
