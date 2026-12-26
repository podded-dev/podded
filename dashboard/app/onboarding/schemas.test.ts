import { describe, expect, it } from "vitest";

import { createOrganizationSchema } from "./schemas";

function messages(name: unknown) {
  const result = createOrganizationSchema.safeParse({ name });
  return result.success ? [] : result.error.issues.map((i) => i.message);
}

describe("createOrganizationSchema", () => {
  it("accepts a normal name and trims it", () => {
    expect(createOrganizationSchema.parse({ name: "  Acme Corp  " })).toEqual({
      name: "Acme Corp",
    });
  });

  it.each(["ab", "a".repeat(60), "Société Générale", "A & B, Ltd."])("accepts %j", (name) => {
    expect(messages(name)).toEqual([]);
  });

  it.each(["", " ", "   ", "x", " x "])("rejects the too short name %j", (name) => {
    expect(messages(name)).toEqual(["Use at least 2 characters."]);
  });

  it("rejects 61 characters but accepts 60", () => {
    expect(messages("a".repeat(61))).toEqual(["Use at most 60 characters."]);
    expect(messages("a".repeat(60))).toEqual([]);
  });

  it("counts characters the way the database does, not bytes or UTF-16 units", () => {
    expect(messages("é".repeat(60))).toEqual([]); // 120 bytes
    expect(messages("😀".repeat(60))).toEqual([]); // 120 UTF-16 units, 60 characters
    expect(messages("😀".repeat(61))).toEqual(["Use at most 60 characters."]);
  });

  it.each([undefined, null, 5, {}, ["Acme"]])("asks for a name when given %j", (name) => {
    expect(messages(name)).toEqual(["Enter a name for your organization."]);
  });
});
