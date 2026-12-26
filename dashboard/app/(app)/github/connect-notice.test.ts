import { describe, expect, it } from "vitest";

import { connectNotice } from "./connect-notice";

describe("connectNotice", () => {
  it("says GitHub is connected", () => {
    expect(connectNotice({ connected: "1" })).toEqual({
      kind: "success",
      message: "GitHub is connected.",
    });
  });

  it("explains a refusal", () => {
    expect(connectNotice({ error: "claimed" })).toEqual({
      kind: "error",
      message: "This GitHub installation is already connected to another organization.",
    });
  });

  it("ignores codes it did not set, and repeated values", () => {
    expect(connectNotice({ error: "<script>" })).toBeNull();
    expect(connectNotice({ error: "toString" })).toBeNull();
    expect(connectNotice({ error: ["claimed", "failed"] })).toBeNull();
    expect(connectNotice({})).toBeNull();
  });
});
