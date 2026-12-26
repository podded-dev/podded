import { z } from "zod";

import {
  APPLICATION_SECRET_KIND,
  type ApplicationSecret,
  type MachineKey,
  sealedBoundHostsSchema,
} from "@/lib/contracts";

import type { MachineKeyState } from "./machine-key";
import type { ReportedSecrets } from "./provider-key";

// Application secrets as the Keys & access page shows them (#301, ADR 17): their public part comes
// from the settings, their value is sealed in the browser to the machine key with its bound hosts, so
// the dashboard never has it. What it knows of a value is what it stored (the version, the bound hosts
// it was sealed for, the key it was sealed to) and what the machine reports doing with it. Or the
// value was set on the machine instead (#289), which wins.

const PLACEHOLDER_PREFIX = "podded_placeholder_";
const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";

/**
 * A new placeholder (ADR 17 §5): `podded_placeholder_` and 20 random bytes in lowercase base32, so it
 * is unrelated to the value and two never meet. `random` gives the bytes (the browser's generator
 * unless a test says otherwise).
 */
export function makePlaceholder(
  random: (length: number) => Uint8Array = (length) =>
    crypto.getRandomValues(new Uint8Array(length)),
): string {
  const bytes = random(20);
  let bits = 0;
  let buffer = 0;
  let text = "";
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      text += BASE32[(buffer >> bits) & 31];
    }
  }
  return PLACEHOLDER_PREFIX + text;
}

/** A stored application secret, as the page reads it: never the ciphertext. */
export type StoredApplicationSecret = {
  name: string;
  version: number;
  /** The fingerprint of the machine key it was sealed to. */
  fingerprint: string;
  /** The bound hosts it was sealed for: the settings may narrow them, never widen them. */
  boundHosts: string[];
  savedAt: string;
  /** When it was removed (its version is kept), or null while it is saved. */
  removedAt: string | null;
};

const storedRow = z.object({
  name: z.string(),
  version: z.number().int().min(1),
  fingerprint: z.string(),
  bound_hosts: sealedBoundHostsSchema,
  saved_at: z.string(),
  removed_at: z.string().nullable(),
});

/** The sealed_secrets rows of the application secrets; a row that does not read as one is left out. */
export function storedApplicationSecrets(value: unknown): StoredApplicationSecret[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((candidate) => {
    const row = storedRow.safeParse(candidate);
    if (!row.success) return [];
    const { name, version, fingerprint, bound_hosts, saved_at, removed_at } = row.data;
    return [
      {
        name,
        version,
        fingerprint,
        boundHosts: bound_hosts,
        savedAt: saved_at,
        removedAt: removed_at,
      },
    ];
  });
}

/** When a pod last had a secret's value sent, as the dashboard keeps it (application_secret_use). */
export type SecretLastUse = { name: string; pod: string; lastUsed: string };

const lastUseRow = z.object({ name: z.string(), pod_id: z.string(), last_used: z.string() });

/** The application_secret_use rows; a row that does not read as one is left out. */
export function storedSecretUses(value: unknown): SecretLastUse[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((candidate) => {
    const row = lastUseRow.safeParse(candidate);
    return row.success
      ? [{ name: row.data.name, pod: row.data.pod_id, lastUsed: row.data.last_used }]
      : [];
  });
}

/**
 * Which pods used a secret, and when (#302, ADR 17 §8). `lastUsed` is when its value was last sent for
 * any pod, or null when never, as far as the dashboard was told: kept across removals, so a secret
 * added again under the same name shows the uses of the one before. Each pod's `injected` and `refused`
 * are the broker's counts since `since` (0 for a pod it did not count), or all 0 when `since` is null:
 * the machine has not reported any. Latest use first; a pod whose placeholder was only refused, last.
 */
export type ApplicationSecretUse = {
  lastUsed: string | null;
  since: string | null;
  pods: { pod: string; lastUsed: string | null; injected: number; refused: number }[];
};

export type ApplicationSecretStatus =
  /** No value was saved here, or it was removed: the pods have the placeholder, which reaches nothing. */
  | { status: "no-value" }
  | {
      status: "saved";
      version: number;
      savedAt: string;
      /** The machine reports the broker uses this very version. */
      inUse: boolean;
      /** The machine reports its secrets at all. */
      machineReports: boolean;
    }
  | {
      status: "enter-again";
      reason: "machine-key-changed" | "machine-key-pending" | "cannot-be-opened";
    }
  | {
      /** The settings name hosts the value was not sealed for: it never goes there until entered again. */
      status: "enter-again";
      reason: "bound-hosts-changed";
      /** Those hosts, when the dashboard can tell. */
      hosts: string[];
    }
  | { status: "older-version-refused"; version: number }
  | {
      /** Set on the machine with `secret set` (#289): changed or removed there, never here. */
      status: "set-on-machine";
      /** The settings name a bound host it was not set for. */
      boundHostsChanged: boolean;
    };

export type ApplicationSecretRow = {
  secret: ApplicationSecret;
  status: ApplicationSecretStatus;
  /** The version a new value is sealed at: the stored one plus one. */
  nextVersion: number;
  use: ApplicationSecretUse;
};

/** What a value is sealed to, or why none can be sealed now. */
export type ApplicationSecretSealing =
  { to: MachineKey } | { blocked: "no-machine-key" | "machine-key-pending" };

export type ApplicationSecretsView = {
  rows: ApplicationSecretRow[];
  sealing: ApplicationSecretSealing;
  /**
   * The stored version of each name, removed ones included: a value of a name is sealed at its
   * version plus one (nextVersion), also for a name added again after a removal.
   */
  versions: Record<string, number>;
};

/** The version a value of `name` is sealed at: the stored one plus one, or 1. */
export const nextVersion = (versions: Record<string, number>, name: string) =>
  (Object.hasOwn(versions, name) ? versions[name] : 0) + 1;

const time = (value: string) => Date.parse(value);
/** The later of two times, either of which may be missing. */
const later = (a: string | null, b: string | null) =>
  a === null ? b : b === null || time(a) >= time(b) ? a : b;

/**
 * Each of the settings' application secrets with its status, and what a value is sealed to, from:
 * - `secrets`: the latest settings' `applicationSecrets`;
 * - `stored`: the sealed values, removed ones included (their versions continue);
 * - `machineKey`: the machine keys (only the confirmed one is sealed to);
 * - `reported`: what the machine last reported about its secrets, or null when it never did;
 * - `used`: each secret's last use by pod, as kept from every report.
 */
export function applicationSecretsView(facts: {
  secrets: readonly ApplicationSecret[];
  stored: readonly StoredApplicationSecret[];
  machineKey: MachineKeyState;
  reported: ReportedSecrets | null;
  used: readonly SecretLastUse[];
}): ApplicationSecretsView {
  const { secrets, stored, machineKey, reported, used } = facts;
  const confirmed = machineKey.status === "reported" ? machineKey.confirmed : null;
  const pending = machineKey.status === "reported" && machineKey.pending.length > 0;
  const versions = Object.fromEntries(stored.map((row) => [row.name, row.version]));
  const sealing: ApplicationSecretSealing = pending
    ? { blocked: "machine-key-pending" }
    : confirmed
      ? { to: { recipient: confirmed.recipient, fingerprint: confirmed.fingerprint } }
      : { blocked: "no-machine-key" };

  return {
    rows: secrets.map((secret) => ({
      secret,
      status: status(secret),
      nextVersion: nextVersion(versions, secret.name),
      use: use(secret.name),
    })),
    sealing,
    versions,
  };

  /** What the machine last reported about the application secret `name`. */
  function reportedEntry(name: string) {
    return reported?.secrets.find(
      (candidate) => candidate.kind === APPLICATION_SECRET_KIND && candidate.name === name,
    );
  }

  function use(name: string): ApplicationSecretUse {
    const counted = reportedEntry(name)?.use;
    const pods = new Map<string, ApplicationSecretUse["pods"][number]>();
    for (const entry of counted?.pods ?? []) {
      pods.set(entry.pod, {
        pod: entry.pod,
        lastUsed: entry.last_used,
        injected: entry.injected,
        refused: entry.refused,
      });
    }
    for (const kept of used) {
      if (kept.name !== name) continue;
      const pod = pods.get(kept.pod);
      if (!pod)
        pods.set(kept.pod, { pod: kept.pod, lastUsed: kept.lastUsed, injected: 0, refused: 0 });
      else pod.lastUsed = later(pod.lastUsed, kept.lastUsed);
    }
    const listed = [...pods.values()].sort(
      (a, b) =>
        (b.lastUsed === null ? -Infinity : time(b.lastUsed)) -
          (a.lastUsed === null ? -Infinity : time(a.lastUsed)) || a.pod.localeCompare(b.pod),
    );
    return {
      lastUsed: listed.reduce<string | null>((latest, pod) => later(latest, pod.lastUsed), null),
      since: counted?.since ?? null,
      pods: listed,
    };
  }

  function status(secret: ApplicationSecret): ApplicationSecretStatus {
    const entry = reportedEntry(secret.name);
    // The machine's wins (ADR 16 §11): what is stored here is not used while it is set.
    if (entry?.source === "machine") {
      return { status: "set-on-machine", boundHostsChanged: entry.state === "bound_hosts_changed" };
    }
    const value = stored.find((row) => row.name === secret.name);
    if (!value || value.removedAt) return { status: "no-value" };
    if (pending) return { status: "enter-again", reason: "machine-key-pending" };
    if (confirmed?.fingerprint !== value.fingerprint) {
      return { status: "enter-again", reason: "machine-key-changed" };
    }
    const hosts = secret.boundHosts.filter((host) => !value.boundHosts.includes(host));
    if (hosts.length > 0) return { status: "enter-again", reason: "bound-hosts-changed", hosts };

    // What the machine said counts only for this version, or, for an envelope it could not trust (no
    // version), when it said it after this one was saved.
    const reportedState =
      entry &&
      (entry.version === value.version ||
        (entry.version === null && time(reported!.at) > time(value.savedAt)))
        ? entry.state
        : null;
    if (reportedState === "bound_hosts_changed") {
      return { status: "enter-again", reason: "bound-hosts-changed", hosts: [] };
    }
    if (reportedState === "older_version_refused") {
      return { status: "older-version-refused", version: value.version };
    }
    if (reportedState === "cannot_be_opened" || reportedState === "invalid") {
      return { status: "enter-again", reason: "cannot-be-opened" };
    }
    return {
      status: "saved",
      version: value.version,
      savedAt: value.savedAt,
      inUse: reportedState === "applied",
      machineReports: reported !== null,
    };
  }
}
