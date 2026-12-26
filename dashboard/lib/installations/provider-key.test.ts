import { describe, expect, it } from "vitest";

import type { SecretState, SecretTest } from "@/lib/contracts";

import type { MachineKeyState } from "./machine-key";
import {
  destinationOf,
  providerKeyView,
  reportedSecrets,
  type StoredProviderKey,
  storedProviderKey,
} from "./provider-key";

const ONE = {
  recipient: "age17skzq8ksmgm688agygthln8657rsne7m3cn8dau4gmnaxy4ytuzq6mvg9a",
  fingerprint: "1621 f426 e5da ea78 8939 9243 1d76 9033",
};
const TWO = {
  recipient: "age1vgeer9f7gneyklx8hwhxrq3fxurcg5zhm4nzxrvt6ct54xdhy55sjjyp0x",
  fingerprint: "54fa 1757 4a45 eec0 713a ade2 33ce e992",
};
const at = (minute: number) => `2026-12-17T09:${String(minute).padStart(2, "0")}:00+00:00`;

const confirmedOne: MachineKeyState = {
  status: "reported",
  confirmed: { ...ONE, at: at(0), by: "a@example.test" },
  pending: [],
  alternating: false,
  lastReportHadNoKey: false,
};
const STORED: StoredProviderKey = {
  version: 3,
  fingerprint: ONE.fingerprint,
  destination: "api.together.xyz",
  savedAt: at(10),
  removedAt: null,
};
const applied = (version: number | null, state: SecretState = "applied") => [
  { kind: "provider_key", name: "gateway", version, state },
];

function view(facts: Partial<Parameters<typeof providerKeyView>[0]> = {}) {
  return providerKeyView({
    gatewayHost: "api.together.xyz",
    stored: STORED,
    legacy: false,
    machineKey: confirmedOne,
    reported: null,
    ...facts,
  });
}

describe("destinationOf", () => {
  it("is the host of the gateway's address, without its port or path", () => {
    expect(destinationOf("https://api.together.xyz/v1")).toBe("api.together.xyz");
    expect(destinationOf("https://llm.acme.internal:8443/openai/v1")).toBe("llm.acme.internal");
    expect(destinationOf("https://api.fireworks.ai")).toBe("api.fireworks.ai");
  });
});

describe("storedProviderKey and reportedSecrets", () => {
  it("read the stored row and the machine's report, and nothing that does not read as one", () => {
    expect(
      storedProviderKey({
        version: 3,
        fingerprint: ONE.fingerprint,
        destination: "api.together.xyz",
        saved_at: at(10),
        removed_at: null,
      }),
    ).toEqual(STORED);
    expect(storedProviderKey(null)).toBeNull();
    expect(storedProviderKey({ version: "3" })).toBeNull();
    expect(reportedSecrets(applied(3), at(11))).toEqual({ secrets: applied(3), at: at(11) });
    expect(reportedSecrets(null, null)).toBeNull();
    expect(reportedSecrets([{ kind: "provider_key", value: "x" }], at(11))).toBeNull();
  });
});

describe("providerKeyView: what the key's line says", () => {
  it("asks for the model gateway first", () => {
    expect(view({ gatewayHost: null }).status).toEqual({ status: "no-gateway" });
  });

  it("says no key is saved", () => {
    expect(view({ stored: null }).status).toEqual({ status: "none" });
  });

  it("says a key is saved, and whether the gateway uses it, from the machine's report", () => {
    expect(view().status).toEqual({
      status: "saved",
      version: 3,
      destination: "api.together.xyz",
      savedAt: at(10),
      inUse: false,
      test: null,
      machineReports: false,
    });
    // The machine has not applied this version yet.
    expect(view({ reported: { secrets: applied(2), at: at(11) } }).status).toMatchObject({
      status: "saved",
      inUse: false,
      machineReports: true,
    });
    expect(view({ reported: { secrets: applied(3), at: at(11) } }).status).toMatchObject({
      status: "saved",
      inUse: true,
    });
  });

  it("says what the provider answered the machine that tested the key in use", () => {
    const tested = (version: number, test: SecretTest) => ({
      secrets: [
        { kind: "provider_key", name: "gateway", version, state: "applied" as const, test },
      ],
      at: at(11),
    });
    const refused = { result: "refused", http_status: 401, code: "invalid_api_key" } as const;
    expect(view({ reported: tested(3, refused) }).status).toMatchObject({
      status: "saved",
      inUse: true,
      test: refused,
    });
    expect(view({ reported: tested(3, { result: "unreachable" }) }).status).toMatchObject({
      test: { result: "unreachable" },
    });
    // Not tested yet, or tested in an older version.
    expect(view({ reported: { secrets: applied(3), at: at(11) } }).status).toMatchObject({
      inUse: true,
      test: null,
    });
    expect(view({ reported: tested(2, { result: "valid" }) }).status).toMatchObject({
      inUse: false,
      test: null,
    });
  });

  it("asks to enter again a key saved before keys were sealed", () => {
    expect(view({ stored: null, legacy: true }).status).toEqual({
      status: "enter-again",
      reason: "not-sealed",
    });
  });

  it("asks to enter again a key sealed to a machine key that is no longer the confirmed one", () => {
    const confirmedTwo: MachineKeyState = {
      ...confirmedOne,
      confirmed: { ...TWO, at: at(20), by: null },
    } as MachineKeyState;
    expect(view({ machineKey: confirmedTwo }).status).toEqual({
      status: "enter-again",
      reason: "machine-key-changed",
    });
  });

  it("asks to enter again while a new machine key waits for a decision", () => {
    const pending: MachineKeyState = {
      ...confirmedOne,
      pending: [{ ...TWO, reportedAt: at(20) }],
    } as MachineKeyState;
    expect(view({ machineKey: pending }).status).toEqual({
      status: "enter-again",
      reason: "machine-key-pending",
    });
  });

  it("says the destination changed when the gateway's address moved, before the machine says so", () => {
    expect(view({ gatewayHost: "api.fireworks.ai" }).status).toEqual({
      status: "destination-changed",
      destination: "api.together.xyz",
      gatewayHost: "api.fireworks.ai",
    });
    expect(
      view({ reported: { secrets: applied(3, "destination_changed"), at: at(11) } }).status,
    ).toMatchObject({ status: "destination-changed" });
  });

  it("says the machine refused an older version", () => {
    expect(
      view({ reported: { secrets: applied(3, "older_version_refused"), at: at(11) } }).status,
    ).toEqual({ status: "older-version-refused", version: 3 });
  });

  it("asks to enter again a key the machine cannot open, once it said so after the save", () => {
    expect(
      view({ reported: { secrets: applied(null, "cannot_be_opened"), at: at(11) } }).status,
    ).toEqual({ status: "enter-again", reason: "cannot-be-opened" });
    expect(view({ reported: { secrets: applied(null, "invalid"), at: at(11) } }).status).toEqual({
      status: "enter-again",
      reason: "cannot-be-opened",
    });
    // Said about the key saved before this one.
    expect(
      view({ reported: { secrets: applied(null, "cannot_be_opened"), at: at(9) } }).status,
    ).toMatchObject({ status: "saved" });
  });

  it("says a removed key is removed once the machine no longer reports it", () => {
    const removed = { ...STORED, removedAt: at(12) };
    expect(view({ stored: removed, reported: { secrets: applied(3), at: at(11) } }).status).toEqual(
      { status: "removed", removedAt: at(12), takenOff: false },
    );
    expect(view({ stored: removed, reported: { secrets: [], at: at(13) } }).status).toEqual({
      status: "removed",
      removedAt: at(12),
      takenOff: true,
    });
  });
});

describe("providerKeyView: sealing a new key", () => {
  it("seals to the confirmed machine key, at the stored version plus one", () => {
    expect(view()).toMatchObject({
      sealing: { to: ONE, destination: "api.together.xyz", version: 4 },
    });
    // For the gateway's address now, whatever the stored key was sealed for.
    expect(view({ gatewayHost: "api.fireworks.ai" })).toMatchObject({
      sealing: { destination: "api.fireworks.ai" },
    });
    expect(view({ stored: null })).toMatchObject({ sealing: { to: ONE, version: 1 } });
    // A removed key keeps its version: the next one continues it.
    expect(view({ stored: { ...STORED, removedAt: at(12) } })).toMatchObject({
      sealing: { to: ONE, version: 4 },
    });
  });

  it("seals nothing without a gateway, without a confirmed key, or while a key waits", () => {
    expect(view({ gatewayHost: null }).sealing).toEqual({ blocked: "no-gateway" });
    expect(view({ machineKey: { status: "not-reported" } }).sealing).toEqual({
      blocked: "no-machine-key",
    });
    expect(
      view({
        machineKey: {
          ...confirmedOne,
          pending: [{ ...TWO, reportedAt: at(20) }],
        } as MachineKeyState,
      }).sealing,
    ).toEqual({ blocked: "machine-key-pending" });
  });
});

describe("providerKeyView: a key set on the machine (#289)", () => {
  const onMachine = (state: SecretState = "applied") => ({
    secrets: [
      { kind: "provider_key", name: "gateway", source: "machine" as const, version: null, state },
    ],
    at: at(11),
  });
  const pending = {
    ...confirmedOne,
    pending: [{ ...TWO, reportedAt: at(20) }],
  } as MachineKeyState;

  it("says so whatever is saved here, and which saved key it wins over", () => {
    expect(view({ reported: onMachine() }).status).toEqual({
      status: "set-on-machine",
      destinationChanged: false,
      gatewayHost: "api.together.xyz",
      ignoredVersion: 3,
    });
    expect(view({ stored: null, reported: onMachine() }).status).toMatchObject({
      status: "set-on-machine",
      ignoredVersion: null,
    });
    expect(
      view({ stored: { ...STORED, removedAt: at(10) }, reported: onMachine() }).status,
    ).toMatchObject({ status: "set-on-machine", ignoredVersion: null });
    // Nothing sealed is used, so a machine key waiting for a decision changes nothing.
    expect(view({ machineKey: pending, reported: onMachine() }).status).toMatchObject({
      status: "set-on-machine",
    });
  });

  it("says when it was set for another host than the gateway's address", () => {
    expect(view({ reported: onMachine("destination_changed") }).status).toMatchObject({
      status: "set-on-machine",
      destinationChanged: true,
    });
  });

  it("seals nothing: it is changed on the machine", () => {
    expect(view({ reported: onMachine() }).sealing).toEqual({ blocked: "set-on-machine" });
    expect(view({ stored: null, reported: onMachine() }).sealing).toEqual({
      blocked: "set-on-machine",
    });
  });
});
