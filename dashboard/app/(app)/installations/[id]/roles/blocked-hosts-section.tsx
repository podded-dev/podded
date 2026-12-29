"use client";

import { useId } from "react";

import { Button } from "@/components/ui/button";
import type { BlockedHostRequest } from "@/lib/installations/blocked-hosts";
import { formatDateTime } from "@/lib/installations/format";

/**
 * The hosts the egress proxy refused each role's pods over the last 7 days (#315), per role: a request
 * for an owner or admin to allow the host for the role (through the usual review) or dismiss it. The
 * page says which pods asked, since a manipulated AI coding agent can ask for an attacker's host on purpose.
 */
export function BlockedHostsSection({
  byRole,
  roles,
  busy,
  onAllow,
  onDismiss,
}: {
  byRole: Record<string, BlockedHostRequest[]>;
  /** The roles' aliases, in the settings' order. */
  roles: readonly string[];
  /** A dismissal is on its way: the buttons wait. */
  busy: boolean;
  onAllow: (role: string, request: BlockedHostRequest) => void;
  onDismiss: (role: string, request: BlockedHostRequest) => void;
}) {
  const id = useId();
  const shown = roles.filter((role) => byRole[role]);
  return (
    <section aria-labelledby={`${id}-title`} className="space-y-3">
      <div className="space-y-1">
        <h2 id={`${id}-title`} className="text-lg font-semibold">
          Blocked hosts
        </h2>
        <p className="text-muted-foreground max-w-2xl text-sm">
          Hosts the egress proxy refused these roles&apos; pods over the last 7 days. Nothing is
          allowed without you: an AI coding agent in a pod can ask for an attacker&apos;s host on
          purpose, so allow a host only when you know why its pods need it.
        </p>
      </div>
      {shown.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          No pod was refused a host in the last 7 days.
        </p>
      ) : (
        shown.map((role) => (
          <div key={role} id={`blocked-${role}`} className="overflow-x-auto rounded-xl border">
            <table aria-label={`Blocked for ${role}`} className="w-full text-left text-sm">
              <caption className="px-4 pt-3 text-left font-medium">{role}</caption>
              <thead className="text-muted-foreground border-b text-xs">
                <tr>
                  <th scope="col" className="px-4 py-2.5 font-medium">
                    Host
                  </th>
                  <th scope="col" className="px-4 py-2.5 font-medium">
                    Asked for by
                  </th>
                  <th scope="col" className="px-4 py-2.5 font-medium">
                    Times refused
                  </th>
                  <th scope="col" className="px-4 py-2.5 font-medium">
                    Last refused
                  </th>
                  <th scope="col" className="px-4 py-2.5 font-medium">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {byRole[role].map((request) => (
                  <tr key={request.host}>
                    <th scope="row" className="px-4 py-3 font-mono font-medium break-all">
                      {request.host}
                    </th>
                    <td className="px-4 py-3">{request.pods.join(", ")}</td>
                    <td className="px-4 py-3 tabular-nums">{request.count}</td>
                    <td className="px-4 py-3 whitespace-nowrap">{formatDateTime(request.last)}</td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      {request.allowedNotApplied ? (
                        <span className="text-muted-foreground">Allowed, not applied yet</span>
                      ) : (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={busy}
                          aria-label={`Allow ${request.host} for ${role}`}
                          onClick={() => onAllow(role, request)}
                        >
                          Allow for this role
                        </Button>
                      )}{" "}
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={busy}
                        aria-label={`Dismiss ${request.host} for ${role}`}
                        onClick={() => onDismiss(role, request)}
                      >
                        Dismiss
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))
      )}
    </section>
  );
}
