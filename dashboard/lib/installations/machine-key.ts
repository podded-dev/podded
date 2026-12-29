import { z } from "zod";

import { type MachineKey, machineKeySchema } from "@/lib/contracts";

// The machine keys of a workspace installation (#286, ADR 16) as the Keys & access page shows them:
// every key the machine reported, what an owner or admin decided about each, and how they stand.

/** The columns of machine_keys that storedMachineKeys reads. */
export const MACHINE_KEY_COLUMNS =
  "recipient, fingerprint, reported_at, last_reported_at, confirmed_at, confirmed_by, superseded_at, dismissed_at";
/** Far more keys than one machine reports (the database keeps at most 20 waiting at once). */
export const MACHINE_KEYS_READ = 100;

const rowSchema = z.object({
  ...machineKeySchema.shape,
  reported_at: z.string(),
  last_reported_at: z.string(),
  confirmed_at: z.string().nullable(),
  confirmed_by: z.string().nullable(),
  superseded_at: z.string().nullable(),
  dismissed_at: z.string().nullable(),
});

/**
 * What was decided about a key: nothing yet, it is the one secrets are sealed to, another key was
 * confirmed in its place, or it is not this machine's key.
 */
export type MachineKeyDecision = "pending" | "confirmed" | "superseded" | "dismissed";

/** Who confirmed a key and when, as stored: a user id, or null once their account is gone. */
export type StoredConfirmation = { at: string; byUserId: string | null };

/** One key the machine reported, as stored: when it first and last reported it, and the decision. */
export type StoredMachineKey = MachineKey & {
  reportedAt: string;
  lastReportedAt: string;
  state: MachineKeyDecision;
  /** Set for a key that is or was confirmed. */
  confirmation: StoredConfirmation | null;
};

/** A key nobody decided about yet, and when the machine first reported it. */
export type PendingMachineKey = MachineKey & { reportedAt: string };

/** The key an owner or admin confirmed, as shown: when, and who (their email, or null if unknown). */
export type ConfirmedMachineKey = MachineKey & { at: string; by: string | null };

function decision(row: z.infer<typeof rowSchema>): MachineKeyDecision {
  if (row.dismissed_at !== null) return "dismissed";
  if (row.confirmed_at === null) return "pending";
  return row.superseded_at === null ? "confirmed" : "superseded";
}

/**
 * What a loader reads from machine_keys: every key that still reads as one. A row that does not is
 * skipped, and anything but a list is no key at all, never an error.
 */
export function storedMachineKeys(value: unknown): StoredMachineKey[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const parsed = rowSchema.safeParse(item);
    if (!parsed.success) return [];
    const row = parsed.data;
    return [
      {
        recipient: row.recipient,
        fingerprint: row.fingerprint,
        reportedAt: row.reported_at,
        lastReportedAt: row.last_reported_at,
        state: decision(row),
        confirmation:
          row.confirmed_at === null ? null : { at: row.confirmed_at, byUserId: row.confirmed_by },
      },
    ];
  });
}

/**
 * How the machine keys stand, for the page:
 * - `waiting`: the machine has never reported;
 * - `not-reported`: it reports, but never sent a key (an agent from before #286, or one that could
 *   not make it);
 * - `reported`: the confirmed key, if any, and the keys waiting for a decision, newest first (a
 *   dismissed or superseded key is not listed: the audit log has it). `alternating` says two keys are
 *   being reported one after the other, which a reinstalled machine never does and a stolen agent key
 *   does; `lastReportHadNoKey` that the machine's last report carried no key.
 */
export type MachineKeyState =
  | { status: "waiting" }
  | { status: "not-reported" }
  | {
      status: "reported";
      confirmed: ConfirmedMachineKey | null;
      pending: PendingMachineKey[];
      alternating: boolean;
      lastReportHadNoKey: boolean;
    };

const time = (value: string) => Date.parse(value);

/**
 * The state of the machine keys from what is stored, when the machine last reported (null: never),
 * and the email of whoever confirmed the confirmed key (null when not known).
 */
export function machineKeyState(
  keys: readonly StoredMachineKey[],
  lastSeenAt: string | null,
  confirmedByEmail: string | null,
): MachineKeyState {
  if (keys.length === 0) {
    return lastSeenAt === null ? { status: "waiting" } : { status: "not-reported" };
  }
  const current = keys.find((key) => key.state === "confirmed");
  const confirmed: ConfirmedMachineKey | null =
    current && current.confirmation
      ? {
          recipient: current.recipient,
          fingerprint: current.fingerprint,
          at: current.confirmation.at,
          by: confirmedByEmail,
        }
      : null;
  const pending = keys
    .filter((key) => key.state === "pending")
    .sort((a, b) => time(b.reportedAt) - time(a.reportedAt))
    .map(({ recipient, fingerprint, reportedAt }) => ({ recipient, fingerprint, reportedAt }));

  // Whatever was decided about them: the newest key, and any other reported again since it appeared.
  const newest = Math.max(...keys.map((key) => time(key.reportedAt)));
  const alternating = keys.filter((key) => time(key.lastReportedAt) >= newest).length >= 2;
  // A report carrying a key sets the key's last report and the machine's to the same time.
  const lastReportHadNoKey =
    lastSeenAt !== null && keys.every((key) => time(lastSeenAt) > time(key.lastReportedAt));

  return { status: "reported", confirmed, pending, alternating, lastReportHadNoKey };
}
