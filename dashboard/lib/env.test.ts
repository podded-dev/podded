import { describe, expect, it } from "vitest";

import { parsePublicEnv } from "./env";
import { parseServerEnv } from "./server/env";

const validEnv = {
  NEXT_PUBLIC_SUPABASE_URL: "https://abc.supabase.co",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon",
  NEXT_PUBLIC_SITE_URL: "http://localhost:3000",
  SUPABASE_SERVICE_ROLE_KEY: "service",
};

describe("parsePublicEnv", () => {
  it("returns only the public variables", () => {
    expect(parsePublicEnv(validEnv)).toEqual({
      NEXT_PUBLIC_SUPABASE_URL: "https://abc.supabase.co",
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon",
      NEXT_PUBLIC_SITE_URL: "http://localhost:3000",
    });
  });

  it("names every missing variable in the error", () => {
    expect(() => parsePublicEnv({})).toThrow(
      /NEXT_PUBLIC_SUPABASE_URL[\s\S]*NEXT_PUBLIC_SUPABASE_ANON_KEY[\s\S]*NEXT_PUBLIC_SITE_URL/,
    );
  });

  it("rejects a value that is not a URL", () => {
    expect(() => parsePublicEnv({ ...validEnv, NEXT_PUBLIC_SITE_URL: "nope" })).toThrow(
      /NEXT_PUBLIC_SITE_URL/,
    );
  });

  it("treats an empty string as missing", () => {
    expect(() => parsePublicEnv({ ...validEnv, NEXT_PUBLIC_SUPABASE_ANON_KEY: "" })).toThrow(
      /NEXT_PUBLIC_SUPABASE_ANON_KEY: is missing/,
    );
  });
});

describe("parseServerEnv", () => {
  it("includes the service role key", () => {
    expect(parseServerEnv(validEnv).SUPABASE_SERVICE_ROLE_KEY).toBe("service");
  });

  it("fails when the service role key is missing", () => {
    const rest: Record<string, string | undefined> = { ...validEnv };
    delete rest.SUPABASE_SERVICE_ROLE_KEY;
    expect(() => parseServerEnv(rest)).toThrow(/SUPABASE_SERVICE_ROLE_KEY/);
  });

  it("never echoes a rejected value in the error", () => {
    let message = "";
    try {
      parseServerEnv({ ...validEnv, NEXT_PUBLIC_SITE_URL: "super-secret-value" });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/NEXT_PUBLIC_SITE_URL/);
    expect(message).not.toContain("super-secret-value");
  });
});
