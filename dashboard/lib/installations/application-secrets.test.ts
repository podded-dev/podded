import { describe, expect, it } from "vitest";

import {
  type ApplicationSecret,
  PLACEHOLDER_PATTERN,
  type SecretState,
  type SecretStatus,
} from "@/lib/contracts";

import {
  applicationSecretsView,
  makePlaceholder,
  nextVersion,
  type StoredApplicationSecret,
  storedApplicationSecrets,
  storedSecretUses,
} from "./application-secrets";
import type { MachineKeyState } from "./machine-key";

const ONE = {
  recipient: "age17skzq8ksmgm688agygthln8657rsne7m3cn8dau4gmnaxy4ytuzq6mvg9a",
  fingerprint: "1621 f426 e5da ea78 8939 9243 1d76 9033",
};
const TWO = {
  recipient: "age1vgeer9f7gneyklx8hwhxrq3fxurcg5zhm4nzxrvt6ct54xdhy55sjjyp0x",
  fingerprint: "54fa 1757 4a45 eec0 713a ade2 33ce e992",
};
const at = (minute: number) => `2026-12-20T09:${String(minute).padStart(2, "0")}:00+00:00`;

const confirmedOne: MachineKeyState = {
  status: "reported",
  confirmed: { ...ONE, at: at(0), by: "a@example.test" },
  pending: [],
  alternating: false,
  lastReportHadNoKey: false,
};
const STRIPE: ApplicationSecret = {
  name: "STRIPE_KEY",
  placeholder: "podded_placeholder_k3q7wz2n5x4m6pa2hb7ve5ty4rc3dj6s",
  boundHosts: ["api.stripe.com"],
  roles: ["backend"],
};
const STORED: StoredApplicationSecret = {
  name: "STRIPE_KEY",
  version: 2,
  fingerprint: ONE.fingerprint,
  boundHosts: ["api.stripe.com"],
  savedAt: at(10),
  removedAt: null,
};
const report = (
  version: number | null,
  state: SecretState = "applied",
  source: SecretStatus["source"] = "dashboard",
) => ({
  secrets: [{ kind: "application_secret", name: "STRIPE_KEY", source, version, state }],
  at: at(20),
});

function statusOf(facts: Partial<Parameters<typeof applicationSecretsView>[0]> = {}) {
  return applicationSecretsView({
    secrets: [STRIPE],
    stored: [STORED],
    machineKey: confirmedOne,
    reported: null,
    used: [],
    ...facts,
  }).rows[0].status;
}

describe("makePlaceholder", () => {
  it("is podded_placeholder_ and 32 characters of base32 from 20 random bytes", () => {
    const bytes = new Uint8Array(20).fill(0xff);
    expect(makePlaceholder(() => bytes)).toBe("podded_placeholder_" + "7".repeat(32));
    expect(makePlaceholder(() => new Uint8Array(20))).toBe("podded_placeholder_" + "a".repeat(32));
    // 0x08 0x42 …: 00001 00001 00001 …
    const pattern = new Uint8Array(20).map((_, i) => [0x08, 0x42, 0x10, 0x84, 0x21][i % 5]);
    expect(makePlaceholder(() => pattern)).toBe("podded_placeholder_" + "b".repeat(32));
  });

  it("is a new one each time, by the contract's rule", () => {
    const first = makePlaceholder();
    expect(first).toMatch(PLACEHOLDER_PATTERN);
    expect(makePlaceholder()).not.toBe(first);
  });
});

describe("storedApplicationSecrets", () => {
  it("reads the rows of the page's query, and leaves out one that does not read as one", () => {
    expect(
      storedApplicationSecrets([
        {
          name: "STRIPE_KEY",
          version: 2,
          fingerprint: ONE.fingerprint,
          bound_hosts: ["api.stripe.com"],
          saved_at: at(10),
          removed_at: null,
        },
        { name: "BROKEN", version: "two" },
      ]),
    ).toEqual([STORED]);
    expect(storedApplicationSecrets(null)).toEqual([]);
  });
});

describe("applicationSecretsView: each secret's status", () => {
  it("is saved, and in use once the machine reports this version applied", () => {
    expect(statusOf()).toEqual({
      status: "saved",
      version: 2,
      savedAt: at(10),
      inUse: false,
      machineReports: false,
    });
    expect(statusOf({ reported: report(2) })).toMatchObject({ status: "saved", inUse: true });
    // What the machine said of another version is not about this one.
    expect(statusOf({ reported: report(1) })).toMatchObject({ status: "saved", inUse: false });
  });

  it("asks for a value while none was saved, or it was removed", () => {
    expect(statusOf({ stored: [] })).toEqual({ status: "no-value" });
    expect(statusOf({ stored: [{ ...STORED, removedAt: at(15) }] })).toEqual({
      status: "no-value",
    });
  });

  it("says set on the machine when the machine's value wins, whatever was saved here", () => {
    expect(statusOf({ reported: report(null, "applied", "machine") })).toEqual({
      status: "set-on-machine",
      boundHostsChanged: false,
    });
    expect(statusOf({ reported: report(null, "bound_hosts_changed", "machine") })).toEqual({
      status: "set-on-machine",
      boundHostsChanged: true,
    });
  });

  it("asks to enter it again when the settings name a host it was not sealed for", () => {
    const wider = { ...STRIPE, boundHosts: ["api.stripe.com", "files.stripe.com"] };
    expect(statusOf({ secrets: [wider] })).toEqual({
      status: "enter-again",
      reason: "bound-hosts-changed",
      hosts: ["files.stripe.com"],
    });
    expect(statusOf({ reported: report(2, "bound_hosts_changed") })).toMatchObject({
      status: "enter-again",
      reason: "bound-hosts-changed",
    });
    // Narrowing needs no new value.
    expect(
      statusOf({ stored: [{ ...STORED, boundHosts: ["api.stripe.com", "files.stripe.com"] }] }),
    ).toMatchObject({ status: "saved" });
  });

  it("asks to enter it again when the machine key changed, waits for a decision, or cannot open it", () => {
    const confirmedTwo: MachineKeyState = {
      ...confirmedOne,
      confirmed: { ...TWO, at: at(1), by: null },
    } as MachineKeyState;
    expect(statusOf({ machineKey: confirmedTwo })).toEqual({
      status: "enter-again",
      reason: "machine-key-changed",
    });
    const pending = {
      ...confirmedOne,
      pending: [{ ...TWO, reportedAt: at(2) }],
    } as MachineKeyState;
    expect(statusOf({ machineKey: pending })).toEqual({
      status: "enter-again",
      reason: "machine-key-pending",
    });
    expect(statusOf({ reported: report(null, "cannot_be_opened") })).toEqual({
      status: "enter-again",
      reason: "cannot-be-opened",
    });
    // A report from before this version was saved is not about it.
    expect(
      statusOf({ reported: { ...report(null, "cannot_be_opened"), at: at(5) } }),
    ).toMatchObject({ status: "saved" });
  });

  it("says when the machine refused an older version", () => {
    expect(statusOf({ reported: report(2, "older_version_refused") })).toEqual({
      status: "older-version-refused",
      version: 2,
    });
  });
});

describe("applicationSecretsView: sealing", () => {
  it("seals to the confirmed machine key, at each name's stored version plus one", () => {
    const view = applicationSecretsView({
      secrets: [STRIPE],
      stored: [STORED, { ...STORED, name: "OLD_TOKEN", version: 4, removedAt: at(3) }],
      machineKey: confirmedOne,
      reported: null,
      used: [],
    });
    expect(view.sealing).toEqual({ to: ONE });
    expect(view.rows[0].nextVersion).toBe(3);
    // A name added again continues its versions, so the machine never refuses it as older.
    expect(nextVersion(view.versions, "OLD_TOKEN")).toBe(5);
    expect(nextVersion(view.versions, "NEW_TOKEN")).toBe(1);
    expect(nextVersion(view.versions, "constructor")).toBe(1);
  });

  it("seals nothing without a confirmed machine key, or while one waits for a decision", () => {
    const none = applicationSecretsView({
      secrets: [],
      stored: [],
      machineKey: { status: "not-reported" },
      reported: null,
      used: [],
    });
    expect(none.sealing).toEqual({ blocked: "no-machine-key" });
    const pending = applicationSecretsView({
      secrets: [],
      stored: [],
      machineKey: { ...confirmedOne, pending: [{ ...TWO, reportedAt: at(2) }] } as MachineKeyState,
      reported: null,
      used: [],
    });
    expect(pending.sealing).toEqual({ blocked: "machine-key-pending" });
  });
});

describe("applicationSecretsView: which pods used each secret, and when (#302)", () => {
  const SENTRY: ApplicationSecret = {
    ...STRIPE,
    name: "SENTRY_AUTH_TOKEN",
    boundHosts: ["sentry.io"],
  };
  const useOf = (facts: Partial<Parameters<typeof applicationSecretsView>[0]>) =>
    applicationSecretsView({
      secrets: [STRIPE, SENTRY],
      stored: [STORED],
      machineKey: confirmedOne,
      reported: null,
      used: [],
      ...facts,
    }).rows.map((row) => row.use);
  const counted = (pods: object[]) => ({
    secrets: [
      {
        kind: "application_secret",
        name: "STRIPE_KEY",
        source: "dashboard",
        version: 2,
        state: "applied",
        use: { since: "2026-12-20T10:00:00Z", pods },
      },
    ],
    at: at(20),
  });

  it("is never used while no pod ever had its value sent, as far as the dashboard was told", () => {
    expect(useOf({})).toEqual([
      { lastUsed: null, since: null, pods: [] },
      { lastUsed: null, since: null, pods: [] },
    ]);
    // The broker counted since it started, and nobody used it.
    expect(useOf({ reported: counted([]) as never })[0]).toEqual({
      lastUsed: null,
      since: "2026-12-20T10:00:00Z",
      pods: [],
    });
  });

  it("is the latest use, with each pod's own, from the last uses kept and the broker's counts", () => {
    // Kept from before the broker restarted at 10:00: alice and carol used it then.
    const used = [
      { name: "STRIPE_KEY", pod: "alice-backend", lastUsed: "2026-12-20T09:30:00+00:00" },
      { name: "STRIPE_KEY", pod: "carol-backend", lastUsed: "2026-12-20T08:15:00+00:00" },
      { name: "SENTRY_AUTH_TOKEN", pod: "alice-backend", lastUsed: "2026-12-20T07:00:00+00:00" },
    ];
    const reported = counted([
      { pod: "alice-backend", injected: 2, refused: 0, last_used: "2026-12-20T10:05:00Z" },
      { pod: "eve-backend", injected: 0, refused: 3, last_used: null },
    ]);
    const [stripe, sentry] = useOf({ used, reported: reported as never });
    expect(stripe).toEqual({
      lastUsed: "2026-12-20T10:05:00Z",
      since: "2026-12-20T10:00:00Z",
      // Latest first; a pod whose placeholder was only refused, last.
      pods: [
        { pod: "alice-backend", lastUsed: "2026-12-20T10:05:00Z", injected: 2, refused: 0 },
        { pod: "carol-backend", lastUsed: "2026-12-20T08:15:00+00:00", injected: 0, refused: 0 },
        { pod: "eve-backend", lastUsed: null, injected: 0, refused: 3 },
      ],
    });
    expect(sentry).toEqual({
      lastUsed: "2026-12-20T07:00:00+00:00",
      since: null,
      pods: [
        { pod: "alice-backend", lastUsed: "2026-12-20T07:00:00+00:00", injected: 0, refused: 0 },
      ],
    });
  });

  it("keeps the later of a kept last use and a reported one", () => {
    const used = [
      { name: "STRIPE_KEY", pod: "alice-backend", lastUsed: "2026-12-20T10:06:00+00:00" },
    ];
    const reported = counted([
      { pod: "alice-backend", injected: 2, refused: 0, last_used: "2026-12-20T10:05:00Z" },
    ]);
    expect(useOf({ used, reported: reported as never })[0].lastUsed).toBe(
      "2026-12-20T10:06:00+00:00",
    );
  });
});

describe("storedSecretUses", () => {
  it("reads the rows of the page's query, and leaves out one that does not read as one", () => {
    expect(
      storedSecretUses([
        { name: "STRIPE_KEY", pod_id: "alice-backend", last_used: at(5) },
        { name: "STRIPE_KEY", pod_id: 42, last_used: at(5) },
      ]),
    ).toEqual([{ name: "STRIPE_KEY", pod: "alice-backend", lastUsed: at(5) }]);
    expect(storedSecretUses(null)).toEqual([]);
  });
});
