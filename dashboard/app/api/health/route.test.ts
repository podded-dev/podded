import { afterEach, describe, expect, it, vi } from "vitest";

import { GET } from "./route";

describe("GET /api/health", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("answers 200 with a fixed body and no-store", async () => {
    const response = await GET();
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual({ status: "ok" });
  });

  it("reveals no version, environment value or secret", async () => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-role-secret");
    const text = JSON.stringify(await (await GET()).json());
    expect(text).not.toContain("service-role-secret");
    expect(text).not.toMatch(/version|node|next|\d+\.\d+\.\d+/i);
  });
});
