import type { FormState } from "../form-state";

/**
 * A message about the whole form. Errors use role="alert" and successes role="status", so screen
 * readers announce them when they appear.
 */
export function FormMessage({ state }: { state: Pick<FormState, "status" | "message"> }) {
  if (!state.message || state.status === "idle") return null;
  const isError = state.status === "error";

  return (
    <p
      role={isError ? "alert" : "status"}
      className={
        isError
          ? "border-destructive/30 bg-destructive/10 text-destructive rounded-lg border px-3 py-2 text-sm"
          : "bg-muted text-foreground rounded-lg border px-3 py-2 text-sm"
      }
    >
      {state.message}
    </p>
  );
}
