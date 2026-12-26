import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sweepPreviews = vi.fn();
vi.mock("@/lib/server/github-deliveries", () => ({ sweepPreviews: () => sweepPreviews() }));

import * as route from "./route";
import { POST } from "./route";

const SECRET = "sweep-secret-0123456789abcdef0123456789";
const post = (authorization?: string) =>
  POST(
    new Request("https://dashboard.test/api/internal/sweep", {
      method: "POST",
      headers: authorization ? { authorization } : {},
    }),
  );

beforeEach(() => {
  vi.stubEnv("SWEEP_SECRET", SECRET);
  sweepPreviews.mockReset().mockResolvedValue(undefined);
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.unstubAllEnvs());

describe("POST /api/internal/sweep", () => {
  it("sweeps for a caller with the secret: 204", async () => {
    const response = await post(`Bearer ${SECRET}`);
    expect(response.status).toBe(204);
    expect(sweepPreviews).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["no Authorization", undefined],
    ["another secret", "Bearer wrong-secret"],
    ["the secret with a prefix", `Bearer x${SECRET}`],
    ["the secret without Bearer", SECRET],
  ])("refuses %s: 401, nothing swept", async (_name, header) => {
    const response = await post(header);
    expect(response.status).toBe(401);
    expect(sweepPreviews).not.toHaveBeenCalled();
  });

  it("refuses everyone when no secret is configured: 503", async () => {
    vi.stubEnv("SWEEP_SECRET", "");
    const response = await post("Bearer ");
    expect(response.status).toBe(503);
    expect(sweepPreviews).not.toHaveBeenCalled();
  });

  it("answers 500 when the sweep fails", async () => {
    sweepPreviews.mockRejectedValue(new Error("db down"));
    expect((await post(`Bearer ${SECRET}`)).status).toBe(500);
  });

  it("only answers POST", () => {
    expect(Object.keys(route).sort()).toEqual(["POST"]);
  });
});
