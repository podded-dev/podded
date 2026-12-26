// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { armor, Decrypter, generateX25519Identity, identityToRecipient } from "age-encryption";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { fingerprintOf } from "@/lib/installations/seal";

const saveSealedKey = vi.fn();
const removeKey = vi.fn();
vi.mock("./actions", () => ({
  saveSealedProviderKey: (...args: unknown[]) => saveSealedKey(...args),
  removeProviderKey: (...args: unknown[]) => removeKey(...args),
}));

import { ProviderKeyForm, RemoveProviderKeyButton } from "./provider-key-form";

const INSTALLATION = "0b8f6a3e-2c1d-4f7a-9e55-3d2a1c4b6e70";
const PLAIN_KEY = "tok-0123456789abcdef0123456789abcdef";
const REMEMBERED = `podded.sealedTo.${INSTALLATION}`;
const OTHER_FINGERPRINT = "54fa 1757 4a45 eec0 713a ade2 33ce e992";

let identity: string;
let recipient: string;
let fingerprint: string;
beforeAll(async () => {
  identity = await generateX25519Identity();
  recipient = await identityToRecipient(identity);
  fingerprint = await fingerprintOf(recipient);
});

beforeEach(() => {
  saveSealedKey.mockReset().mockResolvedValue({ status: "ok" });
  removeKey.mockReset().mockResolvedValue({ status: "ok" });
  localStorage.clear();
});
afterEach(cleanup);

/**
 * The form, sealing to the test identity's key. The page hands over a fingerprint too, from the
 * database: the form must not trust it.
 */
const show = (storedFingerprint = OTHER_FINGERPRINT) =>
  render(
    <ProviderKeyForm
      installationId={INSTALLATION}
      destination="api.together.xyz"
      sealTo={{ recipient, fingerprint: storedFingerprint }}
      version={4}
    />,
  );

const type = (value: string) =>
  fireEvent.change(screen.getByLabelText("Provider key"), { target: { value } });
const save = () => fireEvent.click(screen.getByRole("button", { name: "Seal and save" }));

async function open(ciphertext: string): Promise<unknown> {
  const decrypter = new Decrypter();
  decrypter.addIdentity(identity);
  return JSON.parse(await decrypter.decrypt(armor.decode(ciphertext), "text"));
}

describe("ProviderKeyForm", () => {
  it("shows the fingerprint of the key it seals to, worked out from that key", async () => {
    show();
    await waitFor(() => expect(screen.getByText(fingerprint).tagName).toBe("CODE"));
    expect(screen.queryByText(OTHER_FINGERPRINT)).toBeNull();
    expect(document.body.textContent).toMatch(/machine-key/);
  });

  it("sends the action ciphertext only, which the machine opens to the sealed envelope", async () => {
    show();
    await screen.findByText(fingerprint);
    type(PLAIN_KEY);
    save();
    await waitFor(() => expect(saveSealedKey).toHaveBeenCalledTimes(1));

    const [installationId, sealed] = saveSealedKey.mock.calls[0];
    expect(installationId).toBe(INSTALLATION);
    expect(JSON.stringify(saveSealedKey.mock.calls)).not.toContain(PLAIN_KEY);
    expect(sealed).toEqual({
      version: 4,
      fingerprint,
      destination: "api.together.xyz",
      ciphertext: expect.stringMatching(/^-----BEGIN AGE ENCRYPTED FILE-----\n/),
    });
    await expect(open(sealed.ciphertext)).resolves.toEqual({
      v: 1,
      installation: INSTALLATION,
      kind: "provider_key",
      name: "gateway",
      destination: "api.together.xyz",
      value: PLAIN_KEY,
      version: 4,
    });
  });

  it("clears the field and remembers the key it sealed to once saved", async () => {
    show();
    await screen.findByText(fingerprint);
    type(PLAIN_KEY);
    save();
    await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/Saved/));
    expect((screen.getByLabelText("Provider key") as HTMLInputElement).value).toBe("");
    expect(localStorage.getItem(REMEMBERED)).toBe(fingerprint);
  });

  it("asks to check the fingerprint again when the confirmed key changed since this browser sealed", async () => {
    localStorage.setItem(REMEMBERED, OTHER_FINGERPRINT);
    show();
    const warning = await screen.findByRole("alert");
    expect(within(warning).getByText(OTHER_FINGERPRINT)).toBeTruthy();
    expect(within(warning).getByText(fingerprint)).toBeTruthy();

    type(PLAIN_KEY);
    expect(screen.getByRole("button", { name: "Seal and save" })).toHaveProperty("disabled", true);
    fireEvent.click(screen.getByRole("checkbox", { name: /prints this fingerprint/ }));
    save();
    await waitFor(() => expect(saveSealedKey).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(localStorage.getItem(REMEMBERED)).toBe(fingerprint));
  });

  it("asks nothing more when the key is the one this browser sealed to before", async () => {
    localStorage.setItem(REMEMBERED, fingerprint);
    show();
    await screen.findByText(fingerprint);
    expect(screen.queryByRole("alert")).toBeNull();
    type(PLAIN_KEY);
    save();
    await waitFor(() => expect(saveSealedKey).toHaveBeenCalledTimes(1));
  });

  it("seals nothing the machine would refuse, and says why", async () => {
    show();
    await screen.findByText(fingerprint);
    type("two words");
    save();
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/no space/));
    expect(saveSealedKey).not.toHaveBeenCalled();
  });

  it("shows a refusal and keeps what was typed", async () => {
    saveSealedKey.mockResolvedValue({
      status: "error",
      message: "The key was changed meanwhile. Reload the page and try again.",
    });
    show();
    await screen.findByText(fingerprint);
    type(PLAIN_KEY);
    save();
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/changed meanwhile/));
    expect(localStorage.getItem(REMEMBERED)).toBeNull();
  });
});

describe("RemoveProviderKeyButton", () => {
  it("says that removing does not revoke the key at the provider, before removing it", async () => {
    render(<RemoveProviderKeyButton installationId={INSTALLATION} />);
    fireEvent.click(screen.getByRole("button", { name: "Remove the key" }));
    const dialog = screen.getByRole("alertdialog");
    expect(dialog.textContent).toMatch(/does not revoke it at the provider/);
    expect(removeKey).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(removeKey).toHaveBeenCalledWith(INSTALLATION));
  });
});
