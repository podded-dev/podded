import { Alert, AlertDescription } from "@/components/ui/alert";

import type { FormState } from "../form-state";

/**
 * A message about the whole form. Errors use role="alert" and successes role="status", so screen
 * readers announce them when they appear.
 */
export function FormMessage({ state }: { state: Pick<FormState, "status" | "message"> }) {
  if (!state.message || state.status === "idle") return null;
  const isError = state.status === "error";

  return (
    <Alert
      role={isError ? "alert" : "status"}
      variant={isError ? "destructive" : "default"}
      className={isError ? "border-destructive/30 bg-destructive/10" : "bg-muted"}
    >
      <AlertDescription className={isError ? undefined : "text-foreground"}>
        {state.message}
      </AlertDescription>
    </Alert>
  );
}
