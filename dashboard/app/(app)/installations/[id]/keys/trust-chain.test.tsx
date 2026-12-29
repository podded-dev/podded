import { describe, expect, it } from "vitest";

import type { ProviderKeyStatus } from "@/lib/installations/provider-key";

import {
  applicationSecretsStep,
  machineKeyStep,
  mcpConnectionsStep,
  providerKeyStep,
  repositoriesStep,
} from "./trust-chain";

const KEY = { recipient: "age1example", fingerprint: "1621 f426 e5da ea78" };
const CONFIRMED = { ...KEY, at: "2026-11-17T10:00:00Z", by: "ana@acme.test" };
const PENDING = { ...KEY, reportedAt: "2026-12-01T10:00:00Z" };

const saved = (over: Partial<Extract<ProviderKeyStatus, { status: "saved" }>>) =>
  ({
    status: "saved",
    version: 1,
    destination: "api.together.xyz",
    savedAt: "2026-12-01T10:00:00Z",
    inUse: true,
    test: null,
    machineReports: true,
    ...over,
  }) satisfies ProviderKeyStatus;

describe("machineKeyStep", () => {
  it("waits for a machine that never reported", () => {
    expect(machineKeyStep({ status: "waiting" })).toEqual({
      state: "waiting",
      detail: "waiting for the machine",
    });
  });

  it("asks for action when the machine reports without a key", () => {
    expect(machineKeyStep({ status: "not-reported" }).state).toBe("action");
  });

  it("treats alternating keys as the error it is, over anything else", () => {
    const step = machineKeyStep({
      status: "reported",
      confirmed: CONFIRMED,
      pending: [PENDING],
      alternating: true,
      lastReportHadNoKey: false,
    });
    expect(step).toEqual({ state: "error", detail: "keys alternating" });
  });

  it("counts the keys waiting for a decision", () => {
    const base = {
      status: "reported",
      confirmed: null,
      alternating: false,
      lastReportHadNoKey: false,
    } as const;
    expect(machineKeyStep({ ...base, pending: [PENDING] }).detail).toBe(
      "a key waits for a decision",
    );
    expect(machineKeyStep({ ...base, pending: [PENDING, PENDING] })).toEqual({
      state: "action",
      detail: "2 keys wait for a decision",
    });
  });

  it("is ok with a confirmed key and nothing pending", () => {
    expect(
      machineKeyStep({
        status: "reported",
        confirmed: CONFIRMED,
        pending: [],
        alternating: false,
        lastReportHadNoKey: false,
      }),
    ).toEqual({ state: "ok", detail: "confirmed" });
  });

  it("asks for action when every key was dismissed", () => {
    expect(
      machineKeyStep({
        status: "reported",
        confirmed: null,
        pending: [],
        alternating: false,
        lastReportHadNoKey: false,
      }),
    ).toEqual({ state: "action", detail: "every key dismissed" });
  });
});

describe("providerKeyStep", () => {
  it("maps each stored status to what it needs", () => {
    expect(providerKeyStep({ status: "no-gateway" }).state).toBe("waiting");
    expect(providerKeyStep({ status: "none" })).toEqual({
      state: "action",
      detail: "not entered yet",
    });
    expect(providerKeyStep({ status: "enter-again", reason: "not-sealed" }).detail).toBe(
      "enter it again",
    );
    expect(
      providerKeyStep({
        status: "destination-changed",
        destination: "a.test",
        gatewayHost: "b.test",
      }).state,
    ).toBe("action");
    expect(providerKeyStep({ status: "older-version-refused", version: 1 }).state).toBe("action");
    expect(
      providerKeyStep({ status: "removed", removedAt: "2026-12-01T10:00:00Z", takenOff: true })
        .state,
    ).toBe("action");
  });

  it("is ok with a key set on the machine, unless the destination changed", () => {
    const base = { status: "set-on-machine", gatewayHost: "b.test", ignoredVersion: null } as const;
    expect(providerKeyStep({ ...base, destinationChanged: false }).state).toBe("ok");
    expect(providerKeyStep({ ...base, destinationChanged: true }).state).toBe("action");
  });

  it("reads the machine's test of a key set on the machine too", () => {
    const base = {
      status: "set-on-machine",
      gatewayHost: "b.test",
      ignoredVersion: null,
      destinationChanged: false,
    } as const;
    expect(
      providerKeyStep({ ...base, test: { result: "refused", http_status: 401, code: null } }),
    ).toEqual({ state: "action", detail: "refused by the provider" });
    expect(providerKeyStep({ ...base, test: { result: "unreachable" } })).toEqual({
      state: "action",
      detail: "provider unreachable",
    });
    expect(providerKeyStep({ ...base, test: { result: "valid" } }).state).toBe("ok");
  });

  it("reads the machine's test of a saved key", () => {
    expect(providerKeyStep(saved({ test: { result: "valid" } }))).toEqual({
      state: "ok",
      detail: "tested valid",
    });
    expect(
      providerKeyStep(saved({ test: { result: "refused", http_status: 401, code: null } })).state,
    ).toBe("action");
    // Busy or failing providers say nothing of the key: the machine tries again.
    expect(
      providerKeyStep(saved({ test: { result: "refused", http_status: 429, code: null } })).state,
    ).toBe("ok");
    expect(
      providerKeyStep(saved({ test: { result: "refused", http_status: 503, code: null } })).state,
    ).toBe("ok");
    expect(providerKeyStep(saved({ test: { result: "unreachable" } })).state).toBe("action");
    expect(providerKeyStep(saved({ test: null, inUse: false })).detail).toBe("sealed, applying");
  });
});

describe("repositoriesStep", () => {
  it("waits without repositories, and while the machine works", () => {
    expect(repositoriesStep([])).toEqual({ state: "waiting", detail: "no repositories yet" });
    expect(repositoriesStep(["waiting", "none", "older-agent-key"]).state).toBe("waiting");
  });

  it("is ok when every key works", () => {
    expect(repositoriesStep(["ok", "ok"])).toEqual({ state: "ok", detail: "2 working" });
  });

  it("counts the keys someone has to deal with", () => {
    expect(repositoriesStep(["ok", "unauthorized"])).toEqual({
      state: "action",
      detail: "1 of 2 needs attention",
    });
    expect(repositoriesStep(["unreachable", "older-agent-no-key", "ok"]).detail).toBe(
      "2 of 3 need attention",
    );
  });
});

describe("applicationSecretsStep", () => {
  const inUse = {
    status: "saved",
    version: 2,
    savedAt: "2026-12-20T09:00:00Z",
    inUse: true,
    machineReports: true,
  } as const;

  it("is fine while every secret is in use or set on the machine", () => {
    expect(
      applicationSecretsStep([inUse, { status: "set-on-machine", boundHostsChanged: false }]),
    ).toEqual({ state: "ok", detail: "2 in use" });
    expect(applicationSecretsStep([{ ...inUse, inUse: false }])).toEqual({
      state: "ok",
      detail: "sealed, applying",
    });
  });

  it("counts the secrets someone has to enter", () => {
    expect(
      applicationSecretsStep([
        inUse,
        { status: "no-value" },
        { status: "enter-again", reason: "bound-hosts-changed", hosts: [] },
        { status: "set-on-machine", boundHostsChanged: true },
      ]),
    ).toEqual({ state: "action", detail: "3 to enter" });
    expect(applicationSecretsStep([{ status: "no-value" }])).toEqual({
      state: "action",
      detail: "1 to enter",
    });
  });
});

describe("mcpConnectionsStep", () => {
  const connected = { kind: "connected", since: "2026-12-20T09:00:00Z" } as const;
  const waiting = { kind: "waiting", since: "2026-12-20T09:00:00Z" } as const;

  it("is fine when every pod is connected, by a link or on the machine", () => {
    expect(mcpConnectionsStep([connected, { kind: "on-machine" }])).toEqual({
      state: "ok",
      detail: "2 connected",
    });
  });

  it("counts the connections a developer still has to make", () => {
    expect(mcpConnectionsStep([connected, { kind: "not-connected" }, waiting])).toEqual({
      state: "action",
      detail: "1 of 3 to connect",
    });
  });

  it("puts a token the machine could not use before anything else", () => {
    expect(
      mcpConnectionsStep([
        connected,
        { kind: "not-connected" },
        { kind: "problem", reason: "invalid" },
      ]),
    ).toEqual({ state: "error", detail: "1 to connect again" });
  });

  it("waits while the machine has not applied a saved token", () => {
    expect(mcpConnectionsStep([connected, waiting])).toEqual({
      state: "waiting",
      detail: "waiting on the machine",
    });
  });

  it("leaves out a token kept for a server its role no longer names", () => {
    expect(mcpConnectionsStep([connected, { kind: "unused" }])).toEqual({
      state: "ok",
      detail: "1 connected",
    });
    expect(mcpConnectionsStep([{ kind: "unused" }])).toEqual({
      state: "waiting",
      detail: "none in use",
    });
  });
});
