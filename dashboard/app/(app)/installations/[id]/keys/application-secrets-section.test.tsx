// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { armor, Decrypter, generateX25519Identity, identityToRecipient } from "age-encryption";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { PLACEHOLDER_PATTERN, type WorkspaceSettings } from "@/lib/contracts";
import {
  type ApplicationSecretRow,
  type ApplicationSecretStatus,
  type ApplicationSecretUse,
} from "@/lib/installations/application-secrets";
import { formatDateTime } from "@/lib/installations/format";
import { fingerprintOf } from "@/lib/installations/seal";

const saveSecret = vi.fn();
const removeSecret = vi.fn();
vi.mock("./actions", () => ({
  saveSealedApplicationSecret: (...args: unknown[]) => saveSecret(...args),
  removeApplicationSecret: (...args: unknown[]) => removeSecret(...args),
}));

import { ApplicationSecretsSection } from "./application-secrets-section";

const INSTALLATION = "0b8f6a3e-2c1d-4f7a-9e55-3d2a1c4b6e70";
const PLAIN = "sk_test_0123456789abcdef";
// backend allows api.stripe.com and sentry.io, data allows sentry.io; backend holds STRIPE_KEY, backend
// and data hold SENTRY_AUTH_TOKEN.
// (Read by path: under jsdom, import.meta.url is not a file address.)
const SETTINGS = JSON.parse(
  readFileSync(join(process.cwd(), "../contract/workspace/valid/application-secrets.json"), "utf8"),
) as WorkspaceSettings;
const [STRIPE, SENTRY] = SETTINGS.applicationSecrets!;

let identity: string;
let recipient: string;
let fingerprint: string;
beforeAll(async () => {
  identity = await generateX25519Identity();
  recipient = await identityToRecipient(identity);
  fingerprint = await fingerprintOf(recipient);
});

beforeEach(() => {
  saveSecret.mockReset().mockResolvedValue({ status: "ok" });
  removeSecret.mockReset().mockResolvedValue({ status: "ok" });
  localStorage.clear();
});
afterEach(cleanup);

const saved: ApplicationSecretStatus = {
  status: "saved",
  version: 2,
  savedAt: "2026-12-20T09:10:00+00:00",
  inUse: true,
  machineReports: true,
};

const unused: ApplicationSecretUse = { lastUsed: null, since: null, pods: [] };

function show({
  stripe = saved,
  sentry = { status: "no-value" } as ApplicationSecretStatus,
  canManage = true,
  sealing = "to" as "to" | "blocked",
  stripeUse = unused,
  sentryUse = unused,
} = {}) {
  const rows: ApplicationSecretRow[] = [
    { secret: STRIPE, status: stripe, nextVersion: 3, use: stripeUse },
    { secret: SENTRY, status: sentry, nextVersion: 1, use: sentryUse },
  ];
  return render(
    <ApplicationSecretsSection
      installationId={INSTALLATION}
      settings={SETTINGS}
      baseVersion={4}
      rows={rows}
      sealing={
        sealing === "to"
          ? { to: { recipient, fingerprint: "0000 0000 0000 0000 0000 0000 0000 0000" } }
          : { blocked: "machine-key-pending" }
      }
      versions={{ STRIPE_KEY: 2, MAPS_KEY: 6 }}
      canManage={canManage}
    />,
  );
}

const field = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

async function open(ciphertext: string): Promise<unknown> {
  const decrypter = new Decrypter();
  decrypter.addIdentity(identity);
  return JSON.parse(await decrypter.decrypt(armor.decode(ciphertext), "text"));
}

describe("ApplicationSecretsSection", () => {
  it("lists each secret's name, placeholder, bound hosts, roles and what the machine does with it", () => {
    show();
    const row = screen.getByRole("row", { name: /STRIPE_KEY/ });
    expect(within(row).getByText(STRIPE.placeholder)).toBeTruthy();
    expect(within(row).getByText("api.stripe.com")).toBeTruthy();
    expect(within(row).getByText("backend")).toBeTruthy();
    expect(row.textContent).toMatch(/In use/);
    expect(screen.getByRole("row", { name: /SENTRY_AUTH_TOKEN/ }).textContent).toMatch(
      /No value yet/,
    );
  });

  it("shows each secret's last use and the pods that used it, and a secret never used as such (#302)", () => {
    show({
      stripeUse: {
        lastUsed: "2026-12-20T10:05:00Z",
        since: "2026-12-20T10:00:00Z",
        pods: [
          { pod: "alice-backend", lastUsed: "2026-12-20T10:05:00Z", injected: 2, refused: 0 },
          { pod: "carol-backend", lastUsed: "2026-12-20T08:15:00Z", injected: 0, refused: 0 },
          { pod: "eve-backend", lastUsed: null, injected: 0, refused: 3 },
        ],
      },
      sentryUse: { lastUsed: null, since: "2026-12-20T10:00:00Z", pods: [] },
    });
    expect(screen.getByRole("columnheader", { name: "Last used" })).toBeTruthy();
    const stripe = within(screen.getByRole("row", { name: /STRIPE_KEY/ }));
    const last = formatDateTime("2026-12-20T10:05:00Z");
    expect(stripe.getByText(last)).toBeTruthy();
    // Each pod with its own last use; counts since the broker started counting, only when there are some.
    expect(stripe.getByText(`alice-backend: ${last}, 2 sent`)).toBeTruthy();
    expect(
      stripe.getByText(`carol-backend: ${formatDateTime("2026-12-20T08:15:00Z")}`),
    ).toBeTruthy();
    expect(stripe.getByText("eve-backend: never sent, 3 refused")).toBeTruthy();
    expect(
      stripe.getByText(`Counts since ${formatDateTime("2026-12-20T10:00:00Z")}.`),
    ).toBeTruthy();
    expect(
      within(screen.getByRole("row", { name: /SENTRY_AUTH_TOKEN/ })).getByText("Never used"),
    ).toBeTruthy();
  });

  it("never says a secret was never used while the machine has reported no counts for it", () => {
    show();
    for (const name of [/STRIPE_KEY/, /SENTRY_AUTH_TOKEN/]) {
      const row = within(screen.getByRole("row", { name }));
      expect(row.getByText("No use reported yet")).toBeTruthy();
      expect(row.queryByText("Never used")).toBeNull();
    }
  });

  it("adds a secret: a bound host outside a role's allowed hosts is explained and never added silently", async () => {
    show();
    fireEvent.click(screen.getByRole("button", { name: "Add a secret" }));
    field("Name", "MAPS_KEY");
    field("Value", PLAIN);
    field("Bound hosts", "maps.example.com");
    fireEvent.click(screen.getByRole("checkbox", { name: "backend" }));
    fireEvent.click(screen.getByRole("button", { name: "Review" }));

    expect(await screen.findByText(/backend does not allow maps\.example\.com/)).toBeTruthy();
    const seal = screen.getByRole("button", { name: "Seal and save" });
    await screen.findByText(fingerprint);
    expect(seal).toHaveProperty("disabled", true);
    fireEvent.click(screen.getByRole("checkbox", { name: /Add maps\.example\.com/ }));
    expect(seal).toHaveProperty("disabled", false);
    fireEvent.click(seal);
    await waitFor(() => expect(saveSecret).toHaveBeenCalledTimes(1));

    // The request carries ciphertext only.
    expect(JSON.stringify(saveSecret.mock.calls)).not.toContain(PLAIN);
    const [installationId, baseVersion, settings, sealed] = saveSecret.mock.calls[0];
    expect([installationId, baseVersion]).toEqual([INSTALLATION, 4]);
    const added = settings.applicationSecrets.find(
      (secret: { name: string }) => secret.name === "MAPS_KEY",
    );
    expect(added).toEqual({
      name: "MAPS_KEY",
      placeholder: expect.stringMatching(PLACEHOLDER_PATTERN),
      boundHosts: ["maps.example.com"],
      roles: ["backend"],
    });
    expect(settings.roles[0].egressHosts).toContain("maps.example.com");
    // Added again after a removal: its versions continue.
    expect(sealed).toEqual({
      name: "MAPS_KEY",
      version: 7,
      fingerprint,
      boundHosts: ["maps.example.com"],
      ciphertext: expect.stringMatching(/^-----BEGIN AGE ENCRYPTED FILE-----\n/),
    });
    await expect(open(sealed.ciphertext)).resolves.toEqual({
      v: 1,
      installation: INSTALLATION,
      kind: "application_secret",
      name: "MAPS_KEY",
      destination: ["maps.example.com"],
      value: PLAIN,
      version: 7,
    });
  });

  it("warns about a bound host anyone can write to before saving", async () => {
    show();
    fireEvent.click(screen.getByRole("button", { name: "Add a secret" }));
    field("Name", "GH_TOKEN");
    field("Value", PLAIN);
    field("Bound hosts", "github.com");
    fireEvent.click(screen.getByRole("checkbox", { name: "backend" }));
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    expect(await screen.findByText(/GH_TOKEN is bound to github\.com: anyone can/)).toBeTruthy();
  });

  it("says what is wrong before anything is sealed", async () => {
    show();
    fireEvent.click(screen.getByRole("button", { name: "Add a secret" }));
    field("Name", "PATH");
    field("Value", "with space");
    field("Bound hosts", "api.stripe.com");
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/Podded sets this variable/);
    expect(screen.queryByRole("button", { name: "Seal and save" })).toBeNull();
  });

  it("never replaces an existing secret from the add form", async () => {
    show();
    fireEvent.click(screen.getByRole("button", { name: "Add a secret" }));
    field("Name", "STRIPE_KEY");
    field("Value", PLAIN);
    field("Bound hosts", "api.stripe.com");
    fireEvent.click(screen.getByRole("checkbox", { name: "backend" }));
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /STRIPE_KEY already exists: replace its value from the list instead/,
    );
    expect(screen.queryByRole("button", { name: "Seal and save" })).toBeNull();
  });

  it("replaces a value: same placeholder, next version, and no pod restarts", async () => {
    show();
    const row = screen.getByRole("row", { name: /STRIPE_KEY/ });
    fireEvent.click(within(row).getByRole("button", { name: "Replace the value" }));
    expect((screen.getByLabelText("Name") as HTMLInputElement).readOnly).toBe(true);
    field("Value", "sk_test_replaced");
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    expect(await screen.findByText(/restarts no pod/)).toBeTruthy();
    await screen.findByText(fingerprint);
    fireEvent.click(screen.getByRole("button", { name: "Seal and save" }));
    await waitFor(() => expect(saveSecret).toHaveBeenCalledTimes(1));
    const [, , settings, sealed] = saveSecret.mock.calls[0];
    expect(settings).toEqual(SETTINGS);
    expect(sealed).toMatchObject({ name: "STRIPE_KEY", version: 3 });
  });

  it("asks to enter a secret again when the settings bound it to a host it was not sealed for", () => {
    show({
      stripe: { status: "enter-again", reason: "bound-hosts-changed", hosts: ["x.stripe.com"] },
    });
    const row = screen.getByRole("row", { name: /STRIPE_KEY/ });
    expect(row.textContent).toMatch(/Bound hosts changed: enter the secret again/);
    expect(row.textContent).toMatch(/x\.stripe\.com/);
    expect(within(row).getByRole("button", { name: "Enter it again" })).toBeTruthy();
  });

  it("offers neither replace nor remove for a secret set on the machine, and says how to change it there", () => {
    show({ stripe: { status: "set-on-machine", boundHostsChanged: false } });
    const row = screen.getByRole("row", { name: /STRIPE_KEY/ });
    expect(row.textContent).toMatch(/Set on the machine/);
    expect(within(row).queryByRole("button")).toBeNull();
    expect(document.body.textContent).toMatch(
      /secret set application_secret STRIPE_KEY --destination api\.stripe\.com/,
    );
  });

  it("removes a secret behind a dialog that says it is not revoked at the service", async () => {
    show();
    const row = screen.getByRole("row", { name: /STRIPE_KEY/ });
    fireEvent.click(within(row).getByRole("button", { name: "Remove" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toMatch(/does not revoke it at the service/);
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(removeSecret).toHaveBeenCalledWith(INSTALLATION, "STRIPE_KEY"));
  });

  it("offers nothing to change to a member, nor while nothing can be sealed", () => {
    show({ canManage: false });
    expect(screen.queryByRole("button")).toBeNull();
    cleanup();
    show({ sealing: "blocked" });
    expect(screen.queryByRole("button", { name: "Add a secret" })).toBeNull();
    expect(document.body.textContent).toMatch(/A new machine key waits for a decision/);
  });
});
