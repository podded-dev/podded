// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { armor, Decrypter, generateX25519Identity, identityToRecipient } from "age-encryption";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { ConnectOpenResponse } from "@/lib/contracts";
import { fingerprintOf } from "@/lib/installations/seal";

import { ConnectForm } from "./connect-form";

const INSTALLATION = "0b8f6a3e-2c1d-4f7a-9e55-3d2a1c4b6e70";
const TOKEN = "mcl_" + "A".repeat(43);
const PLAIN_KEY = "lin_api_0123456789abcdef0123456789abcdef";
const OTHER_FINGERPRINT = "54fa 1757 4a45 eec0 713a ade2 33ce e992";

let identity: string;
let recipient: string;
let fingerprint: string;
beforeAll(async () => {
  identity = await generateX25519Identity();
  recipient = await identityToRecipient(identity);
  fingerprint = await fingerprintOf(recipient);
});

const server = (patch: Partial<ConnectOpenResponse["servers"][number]> = {}) => ({
  name: "linear",
  title: "Linear",
  host: "mcp.linear.app",
  token: {
    label: "Personal API key",
    createUrl: "https://linear.app/settings/account/security",
    rights: "Read, and Write only if it should change issues.",
  },
  version: 1,
  connected: false,
  ...patch,
});
const opened = (patch: Partial<ConnectOpenResponse> = {}): ConnectOpenResponse => ({
  installation_id: INSTALLATION,
  installation_name: "Server 1",
  pod_id: "alice-backend",
  expires_at: "2026-12-24T10:00:00+00:00",
  // The dashboard hands over a fingerprint too: the page must not trust it.
  machine_key: { recipient, fingerprint: OTHER_FINGERPRINT },
  servers: [server()],
  ...patch,
});

type Call = { url: string; body: Record<string, unknown>; text: string };
let calls: Call[] = [];
let answers: Record<string, { status: number; body?: unknown }> = {};
beforeEach(() => {
  calls = [];
  answers = {
    "/api/connect/open": { status: 200, body: opened() },
    "/api/connect/save": { status: 200, body: { status: "saved" } },
  };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const text = String(init.body);
    calls.push({ url, body: JSON.parse(text), text });
    const answer = answers[url];
    return new Response(answer.body === undefined ? null : JSON.stringify(answer.body), {
      status: answer.status,
    });
  });
  window.location.hash = `#${TOKEN}`;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const paste = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const connect = () => fireEvent.click(screen.getByRole("button", { name: "Seal and connect" }));
const sent = () => calls.filter((call) => call.url === "/api/connect/save");

async function open(ciphertext: string): Promise<unknown> {
  const decrypter = new Decrypter();
  decrypter.addIdentity(identity);
  return JSON.parse(await decrypter.decrypt(armor.decode(ciphertext), "text"));
}

describe("ConnectForm", () => {
  it("opens the link in the address's fragment and says what it is for", async () => {
    render(<ConnectForm />);
    await screen.findByLabelText("Linear personal API key");
    expect(calls).toEqual([
      { url: "/api/connect/open", body: { token: TOKEN }, text: JSON.stringify({ token: TOKEN }) },
    ]);
    expect(document.body.textContent).toContain("alice-backend");
    expect(document.body.textContent).toContain("Server 1");
    expect(document.body.textContent).toContain("Read, and Write only if it should change issues.");
    const link = screen.getByRole("link", { name: /Make one in Linear/ });
    expect(link.getAttribute("href")).toBe("https://linear.app/settings/account/security");
    expect(link.getAttribute("rel")).toContain("noreferrer");
  });

  it("shows the fingerprint of the key it seals to, worked out from that key", async () => {
    render(<ConnectForm />);
    await waitFor(() => expect(screen.getByText(fingerprint).tagName).toBe("CODE"));
    expect(screen.queryByText(OTHER_FINGERPRINT)).toBeNull();
  });

  it("sends ciphertext only, which the machine opens to the key sealed for this pod and its server's host", async () => {
    render(<ConnectForm />);
    await screen.findByText(fingerprint);
    paste("Linear personal API key", `  ${PLAIN_KEY}\n`);
    connect();
    await waitFor(() => expect(sent()).toHaveLength(1));
    const [{ body, text }] = sent();
    expect(text).not.toContain(PLAIN_KEY);
    expect(body).toMatchObject({
      token: TOKEN,
      tokens: [{ server: "linear", version: 1, fingerprint }],
    });
    const [{ ciphertext }] = body.tokens as { ciphertext: string }[];
    expect(await open(ciphertext)).toEqual({
      v: 1,
      installation: INSTALLATION,
      kind: "mcp_token",
      name: "linear_alice-backend",
      destination: "mcp.linear.app",
      value: PLAIN_KEY,
      version: 1,
    });
    // Done: the key is gone from the page, and so is the link from the address.
    await screen.findByText(/Connected/);
    expect(screen.queryByLabelText("Linear personal API key")).toBeNull();
    expect(document.body.innerHTML).not.toContain(PLAIN_KEY);
    expect(window.location.hash).toBe("");
  });

  it("sends only the services a key was pasted for, each at its own version", async () => {
    answers["/api/connect/open"].body = opened({
      servers: [
        server({ connected: true, version: 4 }),
        server({ name: "sentry", title: "Sentry", host: "mcp.sentry.dev" }),
      ],
    });
    render(<ConnectForm />);
    await screen.findByText(fingerprint);
    // The link is spent by the first save, whatever was pasted: the page says so before.
    expect(document.body.textContent).toMatch(
      /works once.*paste every key you want to connect now/i,
    );
    // Linear has a key already: pasting one would replace it, and leaving it empty keeps it.
    expect(document.body.textContent).toMatch(/already connected/i);
    paste("Sentry personal API key", "sntrys_0123456789");
    connect();
    await waitFor(() => expect(sent()).toHaveLength(1));
    const tokens = sent()[0].body.tokens as { server: string; ciphertext: string }[];
    expect(tokens.map((token) => token.server)).toEqual(["sentry"]);
    expect(await open(tokens[0].ciphertext)).toMatchObject({
      name: "sentry_alice-backend",
      destination: "mcp.sentry.dev",
      version: 1,
    });
  });

  it("cannot connect before a key is pasted", async () => {
    render(<ConnectForm />);
    await screen.findByText(fingerprint);
    expect(screen.getByRole("button", { name: "Seal and connect" })).toHaveProperty(
      "disabled",
      true,
    );
  });

  it("says a link that was used or has expired cannot be used, and asks for no key", async () => {
    answers["/api/connect/open"] = { status: 404, body: { error: "link_invalid" } };
    render(<ConnectForm />);
    await screen.findByText(/already used or has expired/);
    expect(screen.queryByRole("button", { name: "Seal and connect" })).toBeNull();
  });

  it("asks for the link as it was sent when the address carries none, and calls nothing", async () => {
    window.location.hash = "";
    render(<ConnectForm />);
    await screen.findByText(/Open the link exactly as your administrator sent it/);
    expect(calls).toEqual([]);
  });

  it("asks for no key while the machine's key waits for an administrator", async () => {
    answers["/api/connect/open"].body = opened({ machine_key: null });
    render(<ConnectForm />);
    await screen.findByText(/waits for your administrator/);
    expect(screen.queryByLabelText("Linear personal API key")).toBeNull();
  });

  it("says why a key was not saved, keeps the form, and can be tried again", async () => {
    answers["/api/connect/save"] = {
      status: 409,
      body: { error: "changed", message: "A key was saved meanwhile. Reload the page." },
    };
    render(<ConnectForm />);
    await screen.findByText(fingerprint);
    paste("Linear personal API key", PLAIN_KEY);
    connect();
    expect((await screen.findByRole("alert")).textContent).toContain("A key was saved meanwhile");
    expect(screen.getByLabelText("Linear personal API key")).toBeTruthy();
    expect(window.location.hash).toBe(`#${TOKEN}`);
  });

  it("refuses a key with a space in it before anything is sent, without quoting it", async () => {
    render(<ConnectForm />);
    await screen.findByText(fingerprint);
    paste("Linear personal API key", "two words");
    connect();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).not.toContain("two words");
    expect(sent()).toEqual([]);
  });

  it("says so when the link stopped working between opening and connecting", async () => {
    answers["/api/connect/save"] = { status: 404, body: { error: "link_invalid", message: "x" } };
    render(<ConnectForm />);
    await screen.findByText(fingerprint);
    paste("Linear personal API key", PLAIN_KEY);
    connect();
    await screen.findByText(/already used or has expired/);
    expect(screen.queryByLabelText("Linear personal API key")).toBeNull();
  });
});
