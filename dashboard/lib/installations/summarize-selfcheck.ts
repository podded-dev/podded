import { z } from "zod";

import { statusRequestSchema } from "@/lib/contracts";

/** The self-check part of a status report, as the agent sent it (and as we validated it). */
const selfcheckSchema = statusRequestSchema.shape.selfcheck;
export type Selfcheck = z.infer<typeof selfcheckSchema>;

/** The stored jsonb, or null when it is missing or no longer matches the contract (never guessed at). */
export function parseSelfcheck(value: unknown): Selfcheck | null {
  const parsed = selfcheckSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
