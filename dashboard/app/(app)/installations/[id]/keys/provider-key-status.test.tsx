// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import type { SecretTest } from "@/lib/contracts";
import type { ProviderKeyStatus } from "@/lib/installations/provider-key";

import { ProviderKeyStatusText } from "./provider-key-status";

afterEach(cleanup);

const INSTALLATION = "2d8ce4b6-5d9a-4f9e-8f4e-7c3b2a9d1e33";

/** A key saved at version 3 for Together, which the machine applied and tested as `test` says. */
const savedInUse = (test: SecretTest | null): Extract<ProviderKeyStatus, { status: "saved" }> => ({
  status: "saved",
  version: 3,
  destination: "api.together.xyz",
  savedAt: "2026-12-17T09:00:00+00:00",
  inUse: true,
  test,
  machineReports: true,
});

function line(status: ProviderKeyStatus) {
  const { container } = render(
    <p>
      <ProviderKeyStatusText installationId={INSTALLATION} status={status} />
    </p>,
  );
  return container.textContent ?? "";
}

describe("ProviderKeyStatusText: the key as the machine tested it (#288)", () => {
  it("says the provider accepts the key", () => {
    expect(line(savedInUse({ result: "valid" }))).toMatch(/^Saved, in use, tested valid\./);
  });

  it("says the provider refuses the key, with its status and code, and what to check", () => {
    const text = line(savedInUse({ result: "refused", http_status: 401, code: "invalid_api_key" }));
    expect(text).toMatch(/^Refused by the provider\./);
    expect(text).toContain("HTTP 401");
    expect(text).toContain("invalid_api_key");
    expect(text).toContain("an API key, not an organization key or a key id");
  });

  it("points at the address, or says it tries again, when the refusal is not about the key", () => {
    for (const http_status of [302, 404]) {
      const text = line(savedInUse({ result: "refused", http_status, code: null }));
      expect(text).toContain("check the gateway's address");
      expect(text).not.toContain("organization key");
    }
    for (const http_status of [429, 503]) {
      const text = line(savedInUse({ result: "refused", http_status, code: null }));
      expect(text).toMatch(/^Saved, in use, not tested\./);
      expect(text).toContain("tries again 10 minutes later");
    }
  });

  it("says the machine cannot reach the provider's address", () => {
    const text = line(savedInUse({ result: "unreachable" }));
    expect(text).toMatch(/^Saved, in use, provider unreachable\./);
    expect(text).toContain("The machine cannot reach api.together.xyz");
    expect(text).toContain("tries again 10 minutes later");
  });

  it("says the machine is testing the key until it reports a result", () => {
    expect(line({ ...savedInUse(null), inUse: false })).toMatch(
      /^Saved, being tested by the machine\. .*The machine applies and tests it at its next poll\./,
    );
    // In use but not tested: an agent from before key tests applies keys and never tests them.
    expect(line(savedInUse(null))).toMatch(
      /^Saved, in use, being tested by the machine\. .*update the machine/,
    );
  });

  it("says what the provider answered to a key set on the machine", () => {
    const onMachine = (test?: SecretTest): ProviderKeyStatus => ({
      status: "set-on-machine",
      destinationChanged: false,
      gatewayHost: "api.together.xyz",
      ignoredVersion: null,
      test,
    });
    expect(line(onMachine({ result: "refused", http_status: 401, code: null }))).toContain(
      "The machine tried it, and api.together.xyz answered HTTP 401: check it, and set it again there.",
    );
    expect(line(onMachine({ result: "unreachable" }))).toContain(
      "The machine cannot reach api.together.xyz: check that it can reach the internet.",
    );
    expect(line(onMachine({ result: "valid" }))).toBe(line(onMachine()));
  });
});
