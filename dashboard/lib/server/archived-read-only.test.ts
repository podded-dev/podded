import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readJsonFixture } from "@/lib/render/golden.test-helper";

// An archived installation is read-only (#14). The pages disable their controls; this is the rule behind
// them: every action that writes to an installation refuses an archived one, before writing anything.

const USER = "7b1f2c3d-4e5f-4a6b-8c9d-0e1f2a3b4c5d";
const ORG = "0b6ac2f4-3b7e-4d7c-8d2c-5a1f0e7b9c11";
const INSTALLATION = "0b8f6a3e-2c1d-4f7a-9e55-3d2a1c4b6e70";

const writes: string[] = [];
const selects: string[] = [];
vi.mock("./admin-client", () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      const chain: Record<string, unknown> = {};
      for (const method of ["eq", "order", "limit"]) chain[method] = () => chain;
      chain.select = (columns: string) => {
        if (table === "installations") selects.push(columns);
        return chain;
      };
      for (const method of ["insert", "update", "upsert", "delete"]) {
        chain[method] = () => {
          writes.push(`${method} ${table}`);
          return chain;
        };
      }
      chain.maybeSingle = async () => ({
        data:
          table === "installations"
            ? {
                org_id: ORG,
                name: "Old server",
                mode: "workspaces",
                secrets: null,
                archived_at: "2026-12-29T10:00:00Z",
              }
            : table === "memberships"
              ? { role: "owner" }
              : null,
        error: null,
      });
      return chain;
    },
    rpc: async (name: string) => {
      writes.push(`rpc ${name}`);
      return { data: null, error: null };
    },
  }),
}));

import { removeApplicationSecret, saveApplicationSecret } from "./application-secrets";
import { dismissBlockedHost, followRenamedRole } from "./blocked-hosts";
import { setCostInputs } from "./cost-inputs";
import { revokeInstallation } from "./enrollment";
import { confirmMachineKey, dismissMachineKey } from "./machine-key";
import { createConnectLink, removeMcpToken } from "./mcp-connect";
import { rebuildPreview, stopPreview } from "./preview-actions";
import { removeProviderKey, saveProviderKey } from "./provider-key";
import { setTargetRelease } from "./release-target";
import { restoreSettings, saveSettings } from "./settings";

const { fingerprint, ciphertext } = (
  readJsonFixture("api/secrets-response.json") as {
    secrets: { fingerprint: string; ciphertext: string }[];
  }
).secrets[0];
const SETTINGS = readJsonFixture("workspace/valid/application-secrets.json");
const RECIPIENT = "age17skzq8ksmgm688agygthln8657rsne7m3cn8dau4gmnaxy4ytuzq6mvg9a";

const who = { userId: USER, installationId: INSTALLATION };
const preview = { ...who, previewId: "pv0123456789" };

const WRITES: [string, () => Promise<unknown>][] = [
  ["save settings", () => saveSettings({ ...who, baseVersion: 1, settings: SETTINGS })],
  ["restore a settings version", () => restoreSettings({ ...who, baseVersion: 2, version: 1 })],
  ["revoke it again", () => revokeInstallation(who)],
  ["request an update", () => setTargetRelease(who)],
  ["confirm a machine key", () => confirmMachineKey({ ...who, recipient: RECIPIENT })],
  ["dismiss a machine key", () => dismissMachineKey({ ...who, recipient: RECIPIENT })],
  [
    "save the provider key",
    () =>
      saveProviderKey({
        ...who,
        sealed: { version: 1, fingerprint, destination: "api.together.xyz", ciphertext },
      }),
  ],
  ["remove the provider key", () => removeProviderKey(who)],
  [
    "save an application secret",
    () =>
      saveApplicationSecret({
        ...who,
        baseVersion: 1,
        settings: SETTINGS,
        sealed: {
          name: "STRIPE_KEY",
          version: 1,
          fingerprint,
          boundHosts: ["api.stripe.com"],
          ciphertext,
        },
      }),
  ],
  ["remove an application secret", () => removeApplicationSecret({ ...who, name: "STRIPE_KEY" })],
  ["make a connect link", () => createConnectLink({ ...who, podId: "bob" })],
  ["remove an MCP token", () => removeMcpToken({ ...who, podId: "bob", server: "linear" })],
  [
    "dismiss a blocked host",
    () =>
      dismissBlockedHost({
        ...who,
        role: "backend",
        host: "example.com",
        through: "2026-12-01T00:00:00Z",
      }),
  ],
  ["follow a renamed role", () => followRenamedRole({ ...who, from: "backend", to: "api" })],
  [
    "save the cost inputs",
    () =>
      setCostInputs({
        ...who,
        inputs: { claudeSeats: 1, claudeSeatPriceUsd: 20, modelPrices: {} },
      }),
  ],
  ["rebuild a preview", () => rebuildPreview(preview)],
  ["stop a preview", () => stopPreview(preview)],
];

beforeEach(() => {
  writes.length = 0;
  selects.length = 0;
  vi.stubEnv("PRIVATE_AI_RELEASE_VERSION", "0.6.0");
  vi.stubEnv("PRIVATE_AI_RELEASE_SHA256", "0123456789abcdef".repeat(4));
  vi.stubEnv("PRIVATE_AI_RELEASE_BASE_URL", "https://releases.example.com/private-ai");
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://dashboard.example.com");
});
afterEach(() => vi.unstubAllEnvs());

describe("an archived installation", () => {
  it.each(WRITES)("refuses to %s, and nothing is written", async (_what, write) => {
    await expect(write()).rejects.toThrow(
      "This installation is archived, so it is read-only. Restore it first.",
    );
    expect(writes).toEqual([]);
    // The fake answers every column whatever is asked: the real database only gives what is selected.
    expect(selects.every((columns) => columns.includes("archived_at"))).toBe(true);
  });
});
