/** The docs' name and addresses. `SITE_URL` in the build environment overrides the address. */
export const site = {
  name: "Podded",
  url: process.env.SITE_URL ?? "https://docs.podded.dev",
  websiteUrl: "https://podded.dev",
  description:
    "How to install, run and troubleshoot Podded: AI coding agents, sealed on your own machine.",
} as const;
