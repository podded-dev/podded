"use server";

import { revalidatePath } from "next/cache";

import {
  ApplicationSecretError,
  removeApplicationSecret as removeSecret,
  saveApplicationSecret,
  type SealedApplicationSecret,
} from "@/lib/server/application-secrets";
import { confirmMachineKey, dismissMachineKey, MachineKeyError } from "@/lib/server/machine-key";
import {
  createConnectLink,
  McpConnectError,
  removeMcpToken as removeToken,
} from "@/lib/server/mcp-connect";
import {
  ProviderKeyError,
  removeProviderKey as removeKey,
  saveProviderKey,
  type SealedProviderKey,
} from "@/lib/server/provider-key";
import { redact } from "@/lib/server/redact";
import { SettingsError } from "@/lib/server/settings";
import { createServerSupabase } from "@/lib/supabase/server";

import type {
  ApplicationSecretActionResult,
  ConnectLinkActionResult,
  MachineKeyActionResult,
  McpTokenActionResult,
  ProviderKeyActionResult,
} from "./action-results";

const SESSION_ENDED = "Your session has ended. Sign in again.";
const SOMETHING_WENT_WRONG = "Something went wrong. Try again.";

/** The logged-in user's id, verified with Supabase (not read from a cookie), or null. */
async function currentUserId(): Promise<string | null> {
  const supabase = await createServerSupabase();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return user?.id ?? null;
}

async function run(
  name: string,
  decide: typeof confirmMachineKey,
  installationId: string,
  recipient: string,
): Promise<MachineKeyActionResult> {
  try {
    const userId = await currentUserId();
    if (!userId) return { status: "error", message: SESSION_ENDED };
    await decide({ userId, installationId, recipient });
    revalidatePath(`/installations/${installationId}/keys`);
    return { status: "ok" };
  } catch (error) {
    if (error instanceof MachineKeyError) return { status: "error", message: error.message };
    console.error(`${name} failed:`, redact(error));
    return { status: "error", message: SOMETHING_WENT_WRONG };
  }
}

/**
 * Confirms a machine key the installation's agent reported (ADR 16): `recipient` is the key the page
 * showed, which must still be waiting for a decision. Only an owner or admin of the installation's
 * organization may.
 */
export async function confirmKey(
  installationId: string,
  recipient: string,
): Promise<MachineKeyActionResult> {
  return run("confirmKey", confirmMachineKey, installationId, recipient);
}

/** Dismisses a machine key waiting for a decision as not this machine's key. Same rules as confirmKey. */
export async function dismissKey(
  installationId: string,
  recipient: string,
): Promise<MachineKeyActionResult> {
  return run("dismissKey", dismissMachineKey, installationId, recipient);
}

async function runProviderKey(
  name: string,
  installationId: string,
  act: (userId: string) => Promise<void>,
): Promise<ProviderKeyActionResult> {
  try {
    const userId = await currentUserId();
    if (!userId) return { status: "error", message: SESSION_ENDED };
    await act(userId);
    // Both pages show the key's status.
    revalidatePath(`/installations/${installationId}/keys`);
    revalidatePath(`/installations/${installationId}/gateway`);
    return { status: "ok" };
  } catch (error) {
    if (error instanceof ProviderKeyError) return { status: "error", message: error.message };
    console.error(`${name} failed:`, redact(error));
    return { status: "error", message: SOMETHING_WENT_WRONG };
  }
}

/**
 * Stores the model gateway's provider key as the browser sealed it to the confirmed machine key
 * (ADR 16): ciphertext and what the page shows about it, never the key. Only an owner or admin of the
 * installation's organization may.
 */
export async function saveSealedProviderKey(
  installationId: string,
  sealed: SealedProviderKey,
): Promise<ProviderKeyActionResult> {
  return runProviderKey("saveSealedProviderKey", installationId, (userId) =>
    saveProviderKey({ userId, installationId, sealed }),
  );
}

/** Removes the provider key: the machine takes it off the gateway at its next poll. */
export async function removeProviderKey(installationId: string): Promise<ProviderKeyActionResult> {
  return runProviderKey("removeProviderKey", installationId, (userId) =>
    removeKey({ userId, installationId }),
  );
}

async function runApplicationSecret(
  name: string,
  installationId: string,
  act: (userId: string) => Promise<unknown>,
): Promise<ApplicationSecretActionResult> {
  // Whatever happened, a settings version may have been saved: every page showing them is refreshed.
  const refresh = () => {
    for (const page of ["keys", "roles", "pods", "settings"]) {
      revalidatePath(`/installations/${installationId}/${page}`);
    }
  };
  try {
    const userId = await currentUserId();
    if (!userId) return { status: "error", message: SESSION_ENDED };
    await act(userId);
    refresh();
    return { status: "ok" };
  } catch (error) {
    if (error instanceof ApplicationSecretError || error instanceof SettingsError) {
      refresh();
      return { status: "error", message: error.message };
    }
    console.error(`${name} failed:`, redact(error));
    return { status: "error", message: SOMETHING_WENT_WRONG };
  }
}

/**
 * Adds an application secret or replaces its value (#301, ADR 17): `settings`, the next version with
 * its public part, saved like any settings when they changed, and the value as the browser sealed it to
 * the confirmed machine key with its bound hosts: ciphertext and what the page shows about it, never
 * the value. Only an owner or admin of the installation's organization may.
 */
export async function saveSealedApplicationSecret(
  installationId: string,
  baseVersion: number | null,
  settings: unknown,
  sealed: SealedApplicationSecret,
): Promise<ApplicationSecretActionResult> {
  return runApplicationSecret("saveSealedApplicationSecret", installationId, (userId) =>
    saveApplicationSecret({ userId, installationId, baseVersion, settings, sealed }),
  );
}

/** Removes an application secret: its value stops at the machine's next poll, then its settings entry. */
export async function removeApplicationSecret(
  installationId: string,
  name: string,
): Promise<ApplicationSecretActionResult> {
  return runApplicationSecret("removeApplicationSecret", installationId, (userId) =>
    removeSecret({ userId, installationId, name }),
  );
}

async function runMcp<T>(
  name: string,
  installationId: string,
  act: (userId: string) => Promise<T>,
): Promise<({ status: "ok" } & T) | { status: "error"; message: string }> {
  try {
    const userId = await currentUserId();
    if (!userId) return { status: "error", message: SESSION_ENDED };
    const result = await act(userId);
    revalidatePath(`/installations/${installationId}/keys`);
    return { status: "ok", ...result };
  } catch (error) {
    if (error instanceof McpConnectError) return { status: "error", message: error.message };
    console.error(`${name} failed:`, redact(error));
    return { status: "error", message: SOMETHING_WENT_WRONG };
  }
}

/**
 * Makes a connect link for a pod (#347, ADR 20): its developer opens it, with no account, and gives
 * their own token for each MCP server of the pod's role, sealed in their browser. Valid 24 hours, single
 * use; the token is handed over once and only its hash is kept. Only an owner or admin of the
 * installation's organization may.
 */
export async function makeConnectLink(
  installationId: string,
  podId: string,
): Promise<ConnectLinkActionResult> {
  return runMcp("makeConnectLink", installationId, (userId) =>
    createConnectLink({ userId, installationId, podId }),
  );
}

/** Removes a pod's token for an MCP server: the machine takes it off the relay at its next poll. */
export async function removeMcpToken(
  installationId: string,
  podId: string,
  server: string,
): Promise<McpTokenActionResult> {
  return runMcp("removeMcpToken", installationId, async (userId) => {
    await removeToken({ userId, installationId, podId, server });
    return {};
  });
}
