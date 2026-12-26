import { describe, expect, it } from "vitest";
import { assertOperatorFilled, operator, TO_FILL, unfilledFields } from "./operator";

describe("unfilledFields", () => {
  it("lists empty values and values still marked TO_FILL, including nested ones", () => {
    expect(
      unfilledFields({ a: "ok", b: "", c: "  ", d: TO_FILL, e: { f: "ok", g: TO_FILL } }),
    ).toEqual(["b", "c", "d", "e.g"]);
  });

  it("is empty for a fully filled configuration", () => {
    expect(unfilledFields({ a: "x", b: { c: "y" } })).toEqual([]);
    expect(() => assertOperatorFilled({ a: "x" })).not.toThrow();
  });

  it("makes the build fail, naming each missing value", () => {
    expect(() => assertOperatorFilled({ publisherName: TO_FILL, mailProvider: "" })).toThrow(
      /publisherName, mailProvider/,
    );
  });
});

describe("the real operator configuration", () => {
  it("has every value the pages read, as text", () => {
    const keys = [
      "publisherName",
      "publisherAddress",
      "publisherRegistration",
      "publicationDirector",
      "contactEmail",
      "privacyUpdated",
      "databaseRegion",
      "mailProvider",
      "mailProviderLocation",
    ] as const;
    for (const key of keys) expect(typeof operator[key]).toBe("string");
    expect(operator.contactEmail).toMatch(/@/);
  });
});
