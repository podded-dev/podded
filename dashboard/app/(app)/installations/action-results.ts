// What the installation actions answer. In their own file because a "use server" file may only
// export async functions.

export type CreateInstallationResult =
  | {
      status: "ok";
      installationId: string;
      /** The plain enrollment token. It exists nowhere else and is shown once. */
      token: string;
      /** When the token stops working (ISO 8601). */
      expiresAt: string;
    }
  | { status: "error"; message: string };

export type RevokeInstallationResult = { status: "ok" } | { status: "error"; message: string };

export type ArchiveInstallationResult = { status: "ok" } | { status: "error"; message: string };

export type RequestUpdateResult =
  { status: "ok"; version: string } | { status: "error"; message: string };
