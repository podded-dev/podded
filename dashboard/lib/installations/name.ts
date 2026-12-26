import { z } from "zod";

/** The installations table allows names of 1 to 80 characters. */
export const INSTALLATION_NAME_MAX_LENGTH = 80;

/**
 * The rule for an installation name, shared by the form (to tell the person early) and by the
 * server (which decides): one definition, so the two cannot drift apart.
 */
export const installationNameSchema = z
  .string({ error: "Enter a name for the installation." })
  .trim()
  .min(1, "Enter a name for the installation.")
  .max(INSTALLATION_NAME_MAX_LENGTH, `Use at most ${INSTALLATION_NAME_MAX_LENGTH} characters.`);
