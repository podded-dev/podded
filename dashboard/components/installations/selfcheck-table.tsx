import { CircleCheck, CircleMinus, CircleX, ShieldAlert, type LucideIcon } from "lucide-react";

import type { CheckResult } from "@/lib/contracts";
import type { Selfcheck } from "@/lib/installations/summarize-selfcheck";
import { cn } from "@/lib/utils";

const RESULT: Record<CheckResult, { label: string; icon: LucideIcon; iconClassName?: string }> = {
  pass: { label: "Pass", icon: CircleCheck },
  fail: { label: "Fail", icon: CircleX, iconClassName: "text-destructive" },
  skip: { label: "Skip", icon: CircleMinus },
};

/**
 * The self-check of the latest status report. Everything here is what the agent SAID: the client's
 * machine could report anything, so the wording never presents it as verified. Each result has an
 * icon and a word, so none depends on colour. `selfcheck` is null when no report has one.
 */
export function SelfcheckTable({ selfcheck }: { selfcheck: Selfcheck | null }) {
  return (
    <section aria-labelledby="selfcheck-heading" className="space-y-3">
      <div>
        <h2 id="selfcheck-heading" className="text-lg font-semibold">
          Self-check
        </h2>
        <p className="text-muted-foreground text-sm">
          Reported by the agent. The dashboard cannot verify these results.
        </p>
      </div>

      {selfcheck === null ? (
        <p className="text-muted-foreground text-sm">No self-check reported yet.</p>
      ) : (
        <>
          {selfcheck.lockdown_enabled ? null : (
            <div
              role="alert"
              data-testid="lockdown-banner"
              className="border-destructive/40 bg-destructive/10 flex items-start gap-2 rounded-lg border p-3 text-sm"
            >
              <ShieldAlert aria-hidden="true" className="text-destructive mt-0.5 size-4 shrink-0" />
              <p>
                <strong>Network lockdown is OFF</strong> (reported by the agent).
              </p>
            </div>
          )}
          <p className="text-sm tabular-nums">
            {selfcheck.passed} passed, {selfcheck.failed} failed, {selfcheck.skipped} skipped
          </p>
          {selfcheck.checks.length > 0 ? (
            <div className="overflow-x-auto rounded-xl border">
              <table className="w-full text-left text-sm">
                <thead className="text-muted-foreground border-b text-xs">
                  <tr>
                    <th scope="col" className="px-4 py-2.5 font-medium">
                      Check
                    </th>
                    <th scope="col" className="px-4 py-2.5 font-medium">
                      Result
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {selfcheck.checks.map((check, index) => {
                    const { label, icon: Icon, iconClassName } = RESULT[check.result];
                    return (
                      <tr key={index} data-result={check.result}>
                        <td className="px-4 py-2.5">{check.name}</td>
                        <td className="px-4 py-2.5 whitespace-nowrap">
                          <span className="inline-flex items-center gap-1.5">
                            <Icon aria-hidden="true" className={cn("size-4", iconClassName)} />
                            {label}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
