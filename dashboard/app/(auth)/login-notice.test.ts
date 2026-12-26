import { describe, expect, it } from "vitest";

import {
  GOOGLE_CANCELLED_ERROR,
  GOOGLE_FAILED_ERROR,
  INVALID_LINK_ERROR,
  noticeFor,
} from "./login-notice";

describe("noticeFor", () => {
  it("explains an invalid or expired email link", () => {
    expect(noticeFor(INVALID_LINK_ERROR)).toMatch(/link did not work/i);
  });

  it("explains a cancelled or failed Google sign-in, and says the visitor is logged out", () => {
    expect(noticeFor(GOOGLE_CANCELLED_ERROR)).toMatch(/cancelled.*not logged in/i);
    expect(noticeFor(GOOGLE_FAILED_ERROR)).toMatch(/did not work.*not logged in/i);
  });

  it.each([undefined, "", "unknown", "constructor", "toString", "__proto__", "hasOwnProperty"])(
    "shows nothing for the query value %j",
    (value) => {
      expect(noticeFor(value)).toBeUndefined();
    },
  );

  it("shows nothing for a repeated parameter (an array)", () => {
    expect(noticeFor(["invalid_link", "invalid_link"])).toBeUndefined();
  });
});
