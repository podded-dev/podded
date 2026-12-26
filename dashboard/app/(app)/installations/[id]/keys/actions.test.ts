import { beforeEach, describe, expect, it, vi } from "vitest";

const getUser = vi.fn();
vi.mock("@/lib/supabase/server", () => ({
  createServerSupabase: async () => ({ auth: { getUser: () => getUser() } }),
}));

const revalidatePath = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath: (path: string) => revalidatePath(path) }));

const { confirm, dismiss, MachineKeyError } = vi.hoisted(() => ({
  confirm: vi.fn(),
  dismiss: vi.fn(),
  MachineKeyError: class MachineKeyError extends Error {},
}));
vi.mock("@/lib/server/machine-key", () => ({
  MachineKeyError,
  confirmMachineKey: (input: unknown) => confirm(input),
  dismissMachineKey: (input: unknown) => dismiss(input),
}));

const { createLink, removeToken, McpConnectError } = vi.hoisted(() => ({
  createLink: vi.fn(),
  removeToken: vi.fn(),
  McpConnectError: class McpConnectError extends Error {},
}));
vi.mock("@/lib/server/mcp-connect", () => ({
  McpConnectError,
  createConnectLink: (input: unknown) => createLink(input),
  removeMcpToken: (input: unknown) => removeToken(input),
}));

import { confirmKey, dismissKey, makeConnectLink, removeMcpToken } from "./actions";

const USER = "1c7bd3a5-4c8f-4e8d-9e3d-6b2a1f8c0d22";
const INSTALLATION = "2d8ce4b6-5d9a-4f9e-8f4e-7c3b2a9d1e33";
const RECIPIENT = "age17skzq8ksmgm688agygthln8657rsne7m3cn8dau4gmnaxy4ytuzq6mvg9a";

beforeEach(() => {
  getUser.mockReset().mockResolvedValue({ data: { user: { id: USER } } });
  confirm.mockReset().mockResolvedValue(undefined);
  dismiss.mockReset().mockResolvedValue(undefined);
  revalidatePath.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe.each([
  ["confirmKey", confirmKey, confirm],
  ["dismissKey", dismissKey, dismiss],
] as const)("%s action", (_name, action, server) => {
  it("decides as the logged-in user about the key the page showed, and refreshes the page", async () => {
    await expect(action(INSTALLATION, RECIPIENT)).resolves.toEqual({ status: "ok" });
    expect(server).toHaveBeenCalledWith({
      userId: USER,
      installationId: INSTALLATION,
      recipient: RECIPIENT,
    });
    expect(revalidatePath).toHaveBeenCalledWith(`/installations/${INSTALLATION}/keys`);
  });

  it("says the session ended when nobody is logged in, and decides nothing", async () => {
    getUser.mockResolvedValue({ data: { user: null } });
    await expect(action(INSTALLATION, RECIPIENT)).resolves.toEqual({
      status: "error",
      message: "Your session has ended. Sign in again.",
    });
    expect(server).not.toHaveBeenCalled();
  });

  it("passes a refusal's own message on", async () => {
    server.mockRejectedValue(new MachineKeyError("This key is no longer waiting."));
    await expect(action(INSTALLATION, RECIPIENT)).resolves.toEqual({
      status: "error",
      message: "This key is no longer waiting.",
    });
  });

  it("hides our own failures behind a generic message", async () => {
    server.mockRejectedValue(new Error("connection to db.internal refused"));
    const result = await action(INSTALLATION, RECIPIENT);
    expect(result).toEqual({ status: "error", message: "Something went wrong. Try again." });
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});

describe("makeConnectLink action", () => {
  const TOKEN = "mcl_" + "A".repeat(43);
  beforeEach(() => {
    createLink
      .mockReset()
      .mockResolvedValue({ token: TOKEN, expiresAt: "2026-12-24T10:00:00+00:00" });
  });

  it("makes a link for the pod as the logged-in user and hands its token over once", async () => {
    await expect(makeConnectLink(INSTALLATION, "alice-backend")).resolves.toEqual({
      status: "ok",
      token: TOKEN,
      expiresAt: "2026-12-24T10:00:00+00:00",
    });
    expect(createLink).toHaveBeenCalledWith({
      userId: USER,
      installationId: INSTALLATION,
      podId: "alice-backend",
    });
    expect(revalidatePath).toHaveBeenCalledWith(`/installations/${INSTALLATION}/keys`);
  });

  it("makes nothing when nobody is logged in", async () => {
    getUser.mockResolvedValue({ data: { user: null } });
    await expect(makeConnectLink(INSTALLATION, "alice-backend")).resolves.toEqual({
      status: "error",
      message: "Your session has ended. Sign in again.",
    });
    expect(createLink).not.toHaveBeenCalled();
  });

  it("passes a refusal's own message on, and hides our own failures", async () => {
    createLink.mockRejectedValue(new McpConnectError("This pod is no longer in the settings."));
    await expect(makeConnectLink(INSTALLATION, "alice-backend")).resolves.toEqual({
      status: "error",
      message: "This pod is no longer in the settings.",
    });
    createLink.mockRejectedValue(new Error("connection to db.internal refused"));
    await expect(makeConnectLink(INSTALLATION, "alice-backend")).resolves.toEqual({
      status: "error",
      message: "Something went wrong. Try again.",
    });
  });
});

describe("removeMcpToken action", () => {
  beforeEach(() => {
    removeToken.mockReset().mockResolvedValue(undefined);
  });

  it("removes the pod's token for the server as the logged-in user, and refreshes the page", async () => {
    await expect(removeMcpToken(INSTALLATION, "alice-backend", "linear")).resolves.toEqual({
      status: "ok",
    });
    expect(removeToken).toHaveBeenCalledWith({
      userId: USER,
      installationId: INSTALLATION,
      podId: "alice-backend",
      server: "linear",
    });
    expect(revalidatePath).toHaveBeenCalledWith(`/installations/${INSTALLATION}/keys`);
  });

  it("passes a refusal's own message on", async () => {
    removeToken.mockRejectedValue(new McpConnectError("You are not allowed to do that."));
    await expect(removeMcpToken(INSTALLATION, "alice-backend", "linear")).resolves.toEqual({
      status: "error",
      message: "You are not allowed to do that.",
    });
  });
});
