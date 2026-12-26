// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useInstallationStatus } from "./use-installation-status";

const START = new Date("2026-11-06T12:00:00.000Z").getTime();
const EXPIRES = new Date(START + 24 * 3600 * 1000).toISOString();

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(START);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/** Lets the hook's awaited check settle after a timer fired. */
const tick = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

function setup(check: (id: string) => Promise<boolean>, expiresAt = EXPIRES) {
  return renderHook(() => useInstallationStatus({ installationId: "i-1", expiresAt, check }));
}

describe("useInstallationStatus", () => {
  it("starts out waiting, and does not check before the first 5 seconds", async () => {
    const check = vi.fn().mockResolvedValue(false);
    const { result } = setup(check);
    expect(result.current.status).toBe("waiting");
    await tick(4999);
    expect(check).not.toHaveBeenCalled();
  });

  it("checks every 5 seconds while the agent has not enrolled", async () => {
    const check = vi.fn().mockResolvedValue(false);
    setup(check);
    await tick(5000);
    expect(check).toHaveBeenCalledTimes(1);
    await tick(5000);
    expect(check).toHaveBeenCalledTimes(2);
    await tick(15000);
    expect(check).toHaveBeenCalledTimes(5);
    expect(check).toHaveBeenCalledWith("i-1");
  });

  it("says connected as soon as a check finds the agent enrolled, then stops checking", async () => {
    const check = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const { result } = setup(check);
    await tick(5000);
    expect(result.current.status).toBe("waiting");
    await tick(5000);
    expect(result.current.status).toBe("connected");
    await tick(60000);
    expect(check).toHaveBeenCalledTimes(2);
  });

  it("does not start the next check until the slow one has finished", async () => {
    let finish!: (value: boolean) => void;
    const check = vi.fn().mockReturnValue(new Promise<boolean>((resolve) => (finish = resolve)));
    setup(check);
    await tick(5000);
    await tick(30000);
    expect(check).toHaveBeenCalledTimes(1);
    check.mockResolvedValue(false);
    await act(async () => finish(false));
    await tick(5000);
    expect(check).toHaveBeenCalledTimes(2);
  });

  it("keeps trying after a failed check, and says so while it fails", async () => {
    const check = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(true);
    const { result } = setup(check);
    await tick(5000);
    expect(result.current.checkFailed).toBe(true);
    expect(result.current.status).toBe("waiting");
    await tick(5000);
    expect(result.current.checkFailed).toBe(true);
    await tick(5000);
    expect(result.current.status).toBe("connected");
    expect(result.current.checkFailed).toBe(false);
  });

  it("gives up when the token has expired, and says so", async () => {
    const check = vi.fn().mockResolvedValue(false);
    const { result } = setup(check, new Date(START + 12_000).toISOString());
    await tick(5000);
    await tick(5000);
    expect(result.current.status).toBe("waiting");
    await tick(5000);
    expect(result.current.status).toBe("expired");
    const calls = check.mock.calls.length;
    await tick(60000);
    expect(check).toHaveBeenCalledTimes(calls);
  });

  it("prefers connected over expired when the agent enrolled in the last moment", async () => {
    const check = vi.fn().mockResolvedValue(true);
    const { result } = setup(check, new Date(START + 1000).toISOString());
    await tick(5000);
    expect(result.current.status).toBe("connected");
  });

  it("stops everything when the page is left", async () => {
    const check = vi.fn().mockResolvedValue(false);
    const { unmount } = setup(check);
    await tick(5000);
    unmount();
    await tick(60000);
    expect(check).toHaveBeenCalledTimes(1);
  });

  it("does not start another check when a slow one finishes after the page was left", async () => {
    let finish!: (value: boolean) => void;
    const check = vi.fn().mockReturnValue(new Promise<boolean>((resolve) => (finish = resolve)));
    const { unmount } = setup(check);
    await tick(5000);
    unmount();
    await act(async () => finish(false));
    await tick(60000);
    expect(check).toHaveBeenCalledTimes(1);
  });
});
