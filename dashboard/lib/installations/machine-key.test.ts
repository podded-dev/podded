import { describe, expect, it } from "vitest";

import { machineKeyState, type StoredMachineKey, storedMachineKeys } from "./machine-key";

const ONE = {
  recipient: "age17skzq8ksmgm688agygthln8657rsne7m3cn8dau4gmnaxy4ytuzq6mvg9a",
  fingerprint: "1621 f426 e5da ea78 8939 9243 1d76 9033",
};
const TWO = {
  recipient: "age1vgeer9f7gneyklx8hwhxrq3fxurcg5zhm4nzxrvt6ct54xdhy55sjjyp0x",
  fingerprint: "54fa 1757 4a45 eec0 713a ade2 33ce e992",
};
const THREE = {
  recipient: "age1lfs6vna3qn7kyyj6436nqpf3l2qvd3c05dhn6tcuaqhz6q0cm4vsrvw9cy",
  fingerprint: "6af8 bc86 2f94 269f a88a 826f 4d0f 9772",
};
const USER = "7b1f2c3d-4e5f-4a6b-8c9d-0e1f2a3b4c5d";
const at = (minute: number) => `2026-12-17T09:${String(minute).padStart(2, "0")}:00+00:00`;

/** A row of machine_keys as the database returns it; pending and first reported at minute 0. */
function row(key: typeof ONE, overrides: Record<string, unknown> = {}) {
  return {
    recipient: key.recipient,
    fingerprint: key.fingerprint,
    reported_at: at(0),
    last_reported_at: at(0),
    confirmed_at: null,
    confirmed_by: null,
    superseded_at: null,
    dismissed_at: null,
    ...overrides,
  };
}
const confirmedRow = (key: typeof ONE, overrides: Record<string, unknown> = {}) =>
  row(key, { confirmed_at: at(1), confirmed_by: USER, ...overrides });

const keys = (...rows: unknown[]): StoredMachineKey[] => storedMachineKeys(rows);

describe("storedMachineKeys", () => {
  it("reads each key with when it was reported and what was decided about it", () => {
    expect(
      keys(
        row(TWO, { reported_at: at(5), last_reported_at: at(9) }),
        confirmedRow(ONE),
        confirmedRow(THREE, { superseded_at: at(2) }),
      ),
    ).toEqual([
      { ...TWO, reportedAt: at(5), lastReportedAt: at(9), state: "pending", confirmation: null },
      {
        ...ONE,
        reportedAt: at(0),
        lastReportedAt: at(0),
        state: "confirmed",
        confirmation: { at: at(1), byUserId: USER },
      },
      {
        ...THREE,
        reportedAt: at(0),
        lastReportedAt: at(0),
        state: "superseded",
        confirmation: { at: at(1), byUserId: USER },
      },
    ]);
    expect(keys(row(ONE, { dismissed_at: at(3) }))[0]?.state).toBe("dismissed");
  });

  it("skips a row that no longer reads as a machine key, and reads anything else as none", () => {
    expect(keys(row(ONE, { recipient: "ssh-ed25519 AAAA" }), row(TWO))).toEqual(keys(row(TWO)));
    expect(storedMachineKeys(null)).toEqual([]);
    expect(storedMachineKeys({ recipient: ONE.recipient })).toEqual([]);
  });
});

describe("machineKeyState", () => {
  it("is waiting while the machine has never reported", () => {
    expect(machineKeyState([], null, null)).toEqual({ status: "waiting" });
  });

  it("is not reported for a machine that reports without a key (an older agent)", () => {
    expect(machineKeyState([], at(9), null)).toEqual({ status: "not-reported" });
  });

  it("lists the first key as pending while nothing is confirmed", () => {
    expect(machineKeyState(keys(row(ONE)), at(0), null)).toEqual({
      status: "reported",
      confirmed: null,
      pending: [{ ...ONE, reportedAt: at(0) }],
      alternating: false,
      lastReportHadNoKey: false,
    });
  });

  it("shows the confirmed key with whoever confirmed it", () => {
    expect(machineKeyState(keys(confirmedRow(ONE)), at(0), "ana@example.com")).toMatchObject({
      status: "reported",
      confirmed: { ...ONE, at: at(1), by: "ana@example.com" },
      pending: [],
    });
  });

  it("keeps a new key pending next to the confirmed one, newest first", () => {
    const state = machineKeyState(
      keys(
        confirmedRow(ONE),
        row(TWO, { reported_at: at(5), last_reported_at: at(5) }),
        row(THREE, { reported_at: at(7), last_reported_at: at(7) }),
      ),
      at(7),
      null,
    );
    expect(state).toMatchObject({
      confirmed: { ...ONE, by: null },
      pending: [
        { ...THREE, reportedAt: at(7) },
        { ...TWO, reportedAt: at(5) },
      ],
    });
  });

  it("lists neither a dismissed nor a superseded key", () => {
    const state = machineKeyState(
      keys(
        confirmedRow(TWO, { reported_at: at(5), last_reported_at: at(5) }),
        confirmedRow(ONE, { superseded_at: at(6) }),
        row(THREE, { dismissed_at: at(4) }),
      ),
      at(5),
      null,
    );
    expect(state).toMatchObject({ confirmed: { ...TWO }, pending: [] });
  });

  it("says nothing is confirmed or waiting once every key was dismissed", () => {
    expect(machineKeyState(keys(row(ONE, { dismissed_at: at(3) })), at(0), null)).toMatchObject({
      status: "reported",
      confirmed: null,
      pending: [],
    });
  });

  describe("two keys reported one after the other", () => {
    it("is not a reinstalled machine: the old key is never reported again", () => {
      const state = machineKeyState(
        keys(confirmedRow(ONE), row(TWO, { reported_at: at(5), last_reported_at: at(9) })),
        at(9),
        null,
      );
      expect(state).toMatchObject({ alternating: false });
    });

    it("is a stolen agent key: the old key is reported again after the new one appeared", () => {
      const state = machineKeyState(
        keys(
          confirmedRow(ONE, { last_reported_at: at(8) }),
          row(TWO, { reported_at: at(5), last_reported_at: at(9) }),
        ),
        at(9),
        null,
      );
      expect(state).toMatchObject({ alternating: true });
    });

    it("still is once the other machine's key was dismissed, while it keeps reporting", () => {
      const state = machineKeyState(
        keys(
          confirmedRow(ONE, { last_reported_at: at(9) }),
          row(TWO, { reported_at: at(5), last_reported_at: at(8), dismissed_at: at(6) }),
        ),
        at(9),
        null,
      );
      expect(state).toMatchObject({ alternating: true, pending: [] });
    });
  });

  it("says when the machine's last report carried no key, though it reported one before", () => {
    const stored = keys(row(ONE, { last_reported_at: at(5) }));
    expect(machineKeyState(stored, at(9), null)).toMatchObject({ lastReportHadNoKey: true });
    expect(machineKeyState(stored, at(5), null)).toMatchObject({ lastReportHadNoKey: false });
  });
});
