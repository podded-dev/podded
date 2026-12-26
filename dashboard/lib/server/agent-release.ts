import "server-only";

import { z } from "zod";

import { type ReleaseResponse, releaseResponseSchema } from "@/lib/contracts";
import { readReleaseBaseUrl, releasePackageUrl } from "@/lib/install-script/build";

import { createAdminClient } from "./admin-client";

const READ_ERROR = "Could not read the target release.";

const targetRow = z.object({
  target_release_version: z.string().nullable(),
  target_release_sha256: z.string().nullable(),
});

/**
 * The release an installation was told to run (ADR 9), with the checksum it must match and where to
 * fetch it, or null when nobody has chosen one.
 *
 * The agent has no user session, so this reads with the service role: the installation id must be
 * the one from a verified agent key (verifyAgentKey), never one the request names.
 *
 * The agent runs the package's install.sh as root, so what leaves here is checked against the
 * contract first. A stored row that does not match, or a dashboard with no address to download
 * releases from, throws: that is our configuration being wrong, not the agent's request, and
 * answering "nothing to do" would leave a machine stale with nobody the wiser.
 */
export async function getTargetRelease(installationId: string): Promise<ReleaseResponse | null> {
  const { data, error } = await createAdminClient()
    .from("installations")
    .select("target_release_version, target_release_sha256")
    .eq("id", installationId)
    .maybeSingle();
  if (error) throw new Error(READ_ERROR);
  if (!data) return null;

  const row = targetRow.safeParse(data);
  if (!row.success) throw new Error(READ_ERROR);
  const { target_release_version: version, target_release_sha256: sha256 } = row.data;
  if (version === null && sha256 === null) return null;
  // The database keeps the two together, so one without the other is a row we do not trust enough
  // to hand a machine: there would be nothing to check the download against, or nothing to fetch.
  if (version === null || sha256 === null) throw new Error(READ_ERROR);

  const baseUrl = readReleaseBaseUrl(process.env);
  if (!baseUrl) throw new Error(READ_ERROR);

  const release = releaseResponseSchema.safeParse({
    version,
    sha256,
    url: releasePackageUrl(baseUrl, version),
  });
  if (!release.success) throw new Error(READ_ERROR);
  return release.data;
}
