import { describe, expect, it } from "vitest";

import { INSTALLATION_NAME_MAX_LENGTH, installationNameSchema } from "./name";

describe("installationNameSchema", () => {
  it("allows 1 to 80 characters, as the installations table does", () => {
    expect(INSTALLATION_NAME_MAX_LENGTH).toBe(80);
    expect(installationNameSchema.safeParse("a").success).toBe(true);
    expect(installationNameSchema.safeParse("x".repeat(80)).success).toBe(true);
    expect(installationNameSchema.safeParse("x".repeat(81)).success).toBe(false);
  });

  it("trims, and refuses a name that is only spaces", () => {
    expect(installationNameSchema.parse("  Server 1  ")).toBe("Server 1");
    expect(installationNameSchema.safeParse("   ").success).toBe(false);
    expect(installationNameSchema.safeParse("").success).toBe(false);
  });

  it("refuses what is not a string, with a message a form can show", () => {
    const result = installationNameSchema.safeParse(undefined);
    expect(result.success).toBe(false);
    expect(result.error?.issues[0].message).toBe("Enter a name for the installation.");
  });

  it("says what is wrong with a name that is too long", () => {
    const result = installationNameSchema.safeParse("x".repeat(81));
    expect(result.error?.issues[0].message).toBe("Use at most 80 characters.");
  });
});
