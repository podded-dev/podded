import { beforeEach, describe, expect, it, vi } from "vitest";

import { readJsonFixture } from "@/lib/render/golden.test-helper";

type Result = { data: unknown; error: unknown; count?: number | null };
let rows: Result = { data: [], error: null };
const asked: unknown[][] = [];
vi.mock("./admin-client", () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      asked.push(["from", table]);
      const chain: Record<string, unknown> = {};
      chain.select = (...args: unknown[]) => (asked.push(["select", ...args]), chain);
      chain.eq = (...args: unknown[]) => (asked.push(["eq", ...args]), chain);
      chain.not = (...args: unknown[]) => (asked.push(["not", ...args]), chain);
      chain.order = () => chain;
      chain.then = (resolve: (value: Result) => unknown) => resolve(rows);
      return chain;
    },
  }),
}));

import { getAgentSecrets } from "./agent-secrets";

const SECRETS = readJsonFixture("api/secrets-response.json") as {
  installation_id: string;
  secrets: { kind: string; name: string; fingerprint: string; ciphertext: string }[];
};
const INSTALLATION = SECRETS.installation_id;
const SEALED = SECRETS.secrets[0];

beforeEach(() => {
  rows = { data: [SEALED], error: null };
  asked.length = 0;
});

describe("getAgentSecrets", () => {
  it("answers the installation's sealed secrets, as the contract fixture says", async () => {
    await expect(getAgentSecrets(INSTALLATION)).resolves.toEqual(SECRETS);
    expect(asked).toContainEqual(["from", "sealed_secrets"]);
    expect(asked).toContainEqual(["eq", "installation_id", INSTALLATION]);
  });

  it("answers application secrets beside the provider key (#301)", async () => {
    const both = readJsonFixture(
      "api/secrets-response-with-application-secret.json",
    ) as typeof SECRETS;
    rows = { data: both.secrets, error: null };
    await expect(getAgentSecrets(INSTALLATION)).resolves.toEqual(both);
  });

  it("asks only for secrets that still have a value: removed ones are kept for their version", async () => {
    await getAgentSecrets(INSTALLATION);
    expect(asked).toContainEqual(["not", "ciphertext", "is", null]);
    expect(asked).toContainEqual([
      "select",
      "kind, name, fingerprint, ciphertext",
      { count: "exact" },
    ]);
  });

  it("refuses to answer a list the database cut short: a missing secret would be taken off (#347)", async () => {
    // One pod and server each, MCP tokens can pass the rows one request returns.
    rows = { data: [SEALED], error: null, count: 2 };
    await expect(getAgentSecrets(INSTALLATION)).rejects.toThrow("Could not read the secrets.");
    rows = { data: [SEALED], error: null, count: 1 };
    await expect(getAgentSecrets(INSTALLATION)).resolves.toEqual(SECRETS);
  });

  it("leaves out a removed secret, so the machine takes it off", async () => {
    rows = {
      data: [{ ...SEALED, ciphertext: null }],
      error: null,
    };
    await expect(getAgentSecrets(INSTALLATION)).resolves.toEqual({
      installation_id: INSTALLATION,
      secrets: [],
    });
  });

  it("answers an empty list for an installation with none", async () => {
    rows = { data: [], error: null };
    await expect(getAgentSecrets(INSTALLATION)).resolves.toEqual({
      installation_id: INSTALLATION,
      secrets: [],
    });
  });

  it("throws, rather than answering none, when the secrets cannot be read", async () => {
    rows = { data: null, error: { message: "connection refused" } };
    await expect(getAgentSecrets(INSTALLATION)).rejects.toThrow("Could not read the secrets.");
  });

  it("throws rather than sending a row the agent would refuse with the whole answer", async () => {
    rows = { data: [{ ...SEALED, ciphertext: "tok-0123456789abcdef" }], error: null };
    await expect(getAgentSecrets(INSTALLATION)).rejects.toThrow("Could not read the secrets.");
  });
});
