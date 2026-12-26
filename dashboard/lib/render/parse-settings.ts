import { type Settings, settingsSchema } from "@/lib/contracts";

/**
 * The input of every renderer, checked against Contract 1. The renderers write files an installer
 * trusts, so they accept `unknown` and refuse anything that is not valid settings: no check can be
 * forgotten by a caller. The message names nothing from the input.
 */
export function parseSettings(input: unknown): Settings {
  const parsed = settingsSchema.safeParse(input);
  if (!parsed.success) throw new Error("The settings do not match the contract.");
  return parsed.data;
}
