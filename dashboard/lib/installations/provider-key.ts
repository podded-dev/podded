import { z } from "zod";

import {
  type MachineKey,
  PROVIDER_KEY_KIND,
  PROVIDER_KEY_NAME,
  secretStatusSchema,
  type SecretStatus,
  type SecretTest,
} from "@/lib/contracts";

import type { MachineKeyState } from "./machine-key";

// The model gateway's provider key, sealed in the browser to the machine key (#287, ADR 16), as the
// Keys & access and Model gateway pages show it. The dashboard never has the key: what it knows comes
// from what it stored (the version, the destination, the key it was sealed to) and from what the
// machine reports it did with it. Or it was set on the machine instead (#289), which the dashboard
// knows only from the machine's report, and which wins over what it stored.

/**
 * Where a provider key may be sent: the host of the gateway's `baseUrl`, with no port, as the browser
 * seals it and the machine checks it. The address is one the contract accepted (lowercase https://),
 * so its host is everything between `https://` and the first `:` or `/`.
 */
export function destinationOf(baseUrl: string): string {
  return /^https:\/\/([^/:]+)/.exec(baseUrl)?.[1] ?? "";
}

/** The stored provider key, as the page reads it: never the ciphertext. */
export type StoredProviderKey = {
  version: number;
  /** The fingerprint of the machine key it was sealed to. */
  fingerprint: string;
  destination: string;
  savedAt: string;
  /** When it was removed (its version is kept), or null while it is saved. */
  removedAt: string | null;
};

/** The columns of sealed_secrets that storedProviderKey reads. */
export const PROVIDER_KEY_COLUMNS = "version, fingerprint, destination, saved_at, removed_at";

const storedRow = z.object({
  version: z.number().int().min(1),
  fingerprint: z.string(),
  destination: z.string(),
  saved_at: z.string(),
  removed_at: z.string().nullable(),
});

/** The sealed_secrets row of the provider key, or null when there is none or it does not read as one. */
export function storedProviderKey(value: unknown): StoredProviderKey | null {
  const row = storedRow.safeParse(value);
  if (!row.success) return null;
  const { version, fingerprint, destination, saved_at, removed_at } = row.data;
  return { version, fingerprint, destination, savedAt: saved_at, removedAt: removed_at };
}

/** What the machine last reported about its sealed secrets, and when. */
export type ReportedSecrets = { secrets: SecretStatus[]; at: string };

/** The installation's reported `secrets` and when, or null when its agent never reported any. */
export function reportedSecrets(value: unknown, at: unknown): ReportedSecrets | null {
  const secrets = z.array(secretStatusSchema).safeParse(value);
  if (!secrets.success || typeof at !== "string") return null;
  return { secrets: secrets.data, at };
}

/**
 * Whether the machine's last report (the installation's `secrets`) says the secret of `kind` and
 * `name` is set on the machine (#289): it then wins over any saved here, which can neither replace
 * nor remove it.
 */
export function setOnMachine(secrets: unknown, kind: string, name: string): boolean {
  const parsed = z.array(secretStatusSchema).safeParse(secrets);
  return (
    parsed.success &&
    parsed.data.some(
      (secret) => secret.kind === kind && secret.name === name && secret.source === "machine",
    )
  );
}

/** Whether the machine's last report says the provider key is set on the machine (setOnMachine). */
export const providerKeySetOnMachine = (secrets: unknown) =>
  setOnMachine(secrets, PROVIDER_KEY_KIND, PROVIDER_KEY_NAME);

/** Why a key must be entered again: nothing the machine could use is stored. */
export type EnterAgainReason =
  /** Saved before keys were sealed (CREDENTIAL_KEYS): the dashboard could read it. */
  | "not-sealed"
  /** Sealed to a machine key that is no longer the confirmed one. */
  | "machine-key-changed"
  /** A new machine key waits for a decision: the machine may no longer hold the old one. */
  | "machine-key-pending"
  /** The machine said it cannot open it, or it opened but was not for this slot. */
  | "cannot-be-opened";

export type ProviderKeyStatus =
  | { status: "no-gateway" }
  | { status: "none" }
  | {
      status: "saved";
      version: number;
      destination: string;
      savedAt: string;
      /** The machine reports the gateway uses this very version. */
      inUse: boolean;
      /** What the provider answered the machine that tested it (#288), or null while not tested. */
      test: SecretTest | null;
      /** The machine reports its sealed secrets at all (an agent from #287 on). */
      machineReports: boolean;
    }
  | { status: "enter-again"; reason: EnterAgainReason }
  | { status: "destination-changed"; destination: string; gatewayHost: string }
  | { status: "older-version-refused"; version: number }
  | {
      status: "removed";
      removedAt: string;
      /** The machine reported since the removal, without the key: the gateway no longer has it. */
      takenOff: boolean;
    }
  | {
      /** Set on the machine with `secret set` (#289): changed there, never here. */
      status: "set-on-machine";
      /** It was set for another host than the gateway's address, so the gateway has none. */
      destinationChanged: boolean;
      gatewayHost: string;
      /** The version of a key saved here, which the machine ignores until its own is removed. */
      ignoredVersion: number | null;
      /** What the provider answered the machine that tested it, when it reported that. */
      test?: SecretTest;
    };

/** What is wrong with the key in use, as the provider answered the machine that tested it. */
export type ProviderKeyProblem =
  | { problem: "refused"; host: string; httpStatus: number }
  | { problem: "unreachable"; host: string };

/**
 * Whether the provider refused the key in use, or could not be reached. A busy (429) or failing (5xx)
 * provider says nothing of the key (#288), so that is no problem of its.
 */
export function providerKeyProblem(status: ProviderKeyStatus): ProviderKeyProblem | null {
  if (status.status !== "saved" && status.status !== "set-on-machine") return null;
  const host = status.status === "saved" ? status.destination : status.gatewayHost;
  const { test } = status;
  if (test?.result === "unreachable") return { problem: "unreachable", host };
  if (test?.result !== "refused" || test.http_status === 429 || test.http_status >= 500)
    return null;
  return { problem: "refused", host, httpStatus: test.http_status };
}

/** What a new key is sealed to, for where, at which version; or why none can be sealed now. */
export type ProviderKeySealing =
  | { to: MachineKey; destination: string; version: number }
  | { blocked: "no-gateway" | "no-machine-key" | "machine-key-pending" | "set-on-machine" };

export type ProviderKeyView = { status: ProviderKeyStatus; sealing: ProviderKeySealing };

const time = (value: string) => Date.parse(value);

/**
 * The provider key's line and form, from:
 * - `gatewayHost`: the host of the latest settings' gateway address, or null without a gateway;
 * - `stored`: the sealed key, or null when none was ever saved;
 * - `legacy`: whether a key saved before keys were sealed is still stored;
 * - `machineKey`: the machine keys (only the confirmed one is sealed to);
 * - `reported`: what the machine last reported about its secrets, or null when it never did.
 */
export function providerKeyView(facts: {
  gatewayHost: string | null;
  stored: StoredProviderKey | null;
  legacy: boolean;
  machineKey: MachineKeyState;
  reported: ReportedSecrets | null;
}): ProviderKeyView {
  const { gatewayHost, stored, legacy, machineKey, reported } = facts;
  const confirmed = machineKey.status === "reported" ? machineKey.confirmed : null;
  const pending = machineKey.status === "reported" && machineKey.pending.length > 0;
  const version = (stored?.version ?? 0) + 1;
  const entry = reported?.secrets.find(
    (secret) => secret.kind === PROVIDER_KEY_KIND && secret.name === PROVIDER_KEY_NAME,
  );
  const setOnMachine = entry?.source === "machine";
  const sealing: ProviderKeySealing =
    gatewayHost === null
      ? { blocked: "no-gateway" }
      : setOnMachine
        ? { blocked: "set-on-machine" }
        : pending
          ? { blocked: "machine-key-pending" }
          : confirmed
            ? {
                to: { recipient: confirmed.recipient, fingerprint: confirmed.fingerprint },
                destination: gatewayHost,
                version,
              }
            : { blocked: "no-machine-key" };
  return { status: status(), sealing };

  function status(): ProviderKeyStatus {
    if (gatewayHost === null) return { status: "no-gateway" };
    // The machine's wins (ADR 16 §11): what is stored here is not used while it is set.
    if (setOnMachine) {
      return {
        status: "set-on-machine",
        destinationChanged: entry.state === "destination_changed",
        gatewayHost,
        ignoredVersion: stored && !stored.removedAt ? stored.version : null,
        test: entry.test,
      };
    }
    if (stored?.removedAt) {
      const takenOff = !!reported && time(reported.at) > time(stored.removedAt) && !entry;
      return { status: "removed", removedAt: stored.removedAt, takenOff };
    }
    if (!stored)
      return legacy ? { status: "enter-again", reason: "not-sealed" } : { status: "none" };

    if (pending) return { status: "enter-again", reason: "machine-key-pending" };
    if (confirmed?.fingerprint !== stored.fingerprint) {
      return { status: "enter-again", reason: "machine-key-changed" };
    }
    const destinationChanged = {
      status: "destination-changed",
      destination: stored.destination,
      gatewayHost,
    } as const;
    if (stored.destination !== gatewayHost) return destinationChanged;

    // What the machine said counts only for this version, or, for an envelope it could not trust
    // (no version), when it said it after this one was saved.
    const reportedState =
      entry &&
      (entry.version === stored.version ||
        (entry.version === null && time(reported!.at) > time(stored.savedAt)))
        ? entry.state
        : null;
    if (reportedState === "destination_changed") return destinationChanged;
    if (reportedState === "older_version_refused") {
      return { status: "older-version-refused", version: stored.version };
    }
    if (reportedState === "cannot_be_opened" || reportedState === "invalid") {
      return { status: "enter-again", reason: "cannot-be-opened" };
    }
    return {
      status: "saved",
      version: stored.version,
      destination: stored.destination,
      savedAt: stored.savedAt,
      inUse: reportedState === "applied",
      test: (reportedState === "applied" && entry?.test) || null,
      machineReports: reported !== null,
    };
  }
}
