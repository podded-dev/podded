import { describe, expect, it } from "vitest";

import { type WorkspaceSettings, workspaceSettingsSchema } from "@/lib/contracts";
import { readJsonFixture } from "@/lib/render/golden.test-helper";

import { parseHosts, withoutSecret, withSecret } from "./secret-change";

// backend allows api.stripe.com and sentry.io, data allows sentry.io; backend holds STRIPE_KEY, backend
// and data hold SENTRY_AUTH_TOKEN; alice-backend and bob-data are their pods.
const SETTINGS = readJsonFixture("workspace/valid/application-secrets.json") as WorkspaceSettings;
const STRIPE = SETTINGS.applicationSecrets![0];
const NEW = {
  name: "MAPS_KEY",
  placeholder: "podded_placeholder_m2n3o4p5k3q7wz2n5x4m6pa2hb7ve5ty",
  boundHosts: ["maps.example.com"],
  roles: ["backend"],
};

describe("parseHosts", () => {
  it("reads hosts separated by spaces, commas or lines, lowercased and sorted", () => {
    expect(parseHosts(" files.stripe.com,API.stripe.com\n\nhooks.stripe.com ")).toEqual([
      "api.stripe.com",
      "files.stripe.com",
      "hooks.stripe.com",
    ]);
    expect(parseHosts("  ")).toEqual([]);
  });
});

describe("withSecret", () => {
  it("adds a secret to the settings, which the contract accepts", () => {
    const allowed = withSecret(
      {
        ...SETTINGS,
        roles: [{ ...SETTINGS.roles[0], egressHosts: ["maps.example.com"] }, SETTINGS.roles[1]],
        applicationSecrets: [],
      },
      NEW,
      false,
    );
    expect(allowed.settings.applicationSecrets).toEqual([NEW]);
    expect(allowed.missing).toEqual([]);
    expect(workspaceSettingsSchema.safeParse(allowed.settings).success).toBe(true);
  });

  it("explains a bound host a receiving role does not allow, and adds it there only when asked", () => {
    const change = withSecret(SETTINGS, NEW, false);
    expect(change.missing).toEqual([{ role: "backend", hosts: ["maps.example.com"] }]);
    // Not added: the contract refuses it, so it cannot be saved silently.
    expect(workspaceSettingsSchema.safeParse(change.settings).success).toBe(false);

    const added = withSecret(SETTINGS, NEW, true);
    expect(added.missing).toEqual([{ role: "backend", hosts: ["maps.example.com"] }]);
    expect(added.settings.roles[0].egressHosts).toEqual([
      ...SETTINGS.roles[0].egressHosts,
      "maps.example.com",
    ]);
    expect(added.settings.roles[1]).toEqual(SETTINGS.roles[1]);
    expect(workspaceSettingsSchema.safeParse(added.settings).success).toBe(true);
  });

  it("warns about a bound host anyone can write to", () => {
    const change = withSecret(
      SETTINGS,
      { ...NEW, name: "GH_TOKEN", boundHosts: ["github.com"] },
      false,
    );
    expect(change.warnings).toEqual([
      expect.stringMatching(/^GH_TOKEN is bound to github\.com: anyone can create an account/),
    ]);
    // A host the change also adds to a role is warned about once, as the role now allowing it.
    const added = withSecret(SETTINGS, { ...NEW, boundHosts: ["pastebin.com"] }, true);
    expect(added.warnings).toEqual([
      expect.stringMatching(/^The role "backend" now allows pastebin\.com: a paste site/),
    ]);
  });

  it("keeps the placeholder of a secret it replaces, in its place", () => {
    const change = withSecret(
      SETTINGS,
      { ...STRIPE, placeholder: NEW.placeholder, roles: ["backend", "data"] },
      true,
    );
    expect(change.settings.applicationSecrets).toEqual([
      { ...STRIPE, roles: ["backend", "data"] },
      SETTINGS.applicationSecrets![1],
    ]);
    expect(change.missing).toEqual([{ role: "data", hosts: ["api.stripe.com"] }]);
  });

  it("keeps the order of a settings copy whose hosts are the same, so a replaced value changes no settings", () => {
    const unsorted = {
      ...SETTINGS,
      roles: [
        {
          ...SETTINGS.roles[0],
          egressHosts: [...SETTINGS.roles[0].egressHosts, "files.stripe.com"],
        },
        SETTINGS.roles[1],
      ],
      applicationSecrets: [{ ...STRIPE, boundHosts: ["files.stripe.com", "api.stripe.com"] }],
    };
    const change = withSecret(
      unsorted,
      { ...STRIPE, boundHosts: ["api.stripe.com", "files.stripe.com"] },
      false,
    );
    expect(change.settings).toEqual(unsorted);
    expect(change.notes).toEqual([
      "Replacing the value restarts no pod: the machine gives the new one to the secret broker.",
    ]);
  });

  it("says which pods restart, and that a replaced value alone restarts none", () => {
    expect(withSecret(SETTINGS, STRIPE, false).notes).toEqual([
      "Replacing the value restarts no pod: the machine gives the new one to the secret broker.",
    ]);
    expect(withSecret(SETTINGS, { ...STRIPE, roles: ["backend", "data"] }, true).notes).toEqual([
      "The pods of data (bob-data) restart, to get STRIPE_KEY's placeholder and trust its bound hosts.",
    ]);
    expect(
      withSecret(SETTINGS, { ...STRIPE, boundHosts: ["api.stripe.com", "files.stripe.com"] }, true)
        .notes,
    ).toEqual([
      "The pods of backend (alice-backend) restart, to get STRIPE_KEY's placeholder and trust its bound hosts.",
    ]);
    expect(withSecret(SETTINGS, { ...NEW, roles: [] }, true).notes).toEqual([]);
  });
});

describe("withoutSecret", () => {
  it("takes the secret out of the settings and keeps the rest", () => {
    expect(withoutSecret(SETTINGS, "STRIPE_KEY").applicationSecrets).toEqual([
      SETTINGS.applicationSecrets![1],
    ]);
    expect(withoutSecret(SETTINGS, "STRIPE_KEY").roles).toEqual(SETTINGS.roles);
  });
});
