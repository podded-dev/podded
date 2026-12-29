/**
 * The site's name, addresses and contact. `SITE_URL`, `DASHBOARD_URL` and `DOCS_URL` in the build
 * environment override the addresses; `npm run dev` points the dashboard and the docs at the local
 * ones (ports 3131 and 3133). The dashboard address never moves: installs carry it.
 */
const development = process.env.NODE_ENV === "development";
const dashboardDefault = development ? "http://localhost:3131" : "https://app.podded.dev";
const docsDefault = development ? "http://localhost:3133" : "https://docs.podded.dev";

export const site = {
  name: "Podded",
  url: process.env.SITE_URL ?? "https://podded.dev",
  dashboardUrl: process.env.DASHBOARD_URL ?? dashboardDefault,
  docsUrl: process.env.DOCS_URL ?? docsDefault,
  contactEmail: "hello@podded.dev",
  repositoryUrl: "https://github.com/podded-dev/podded",
  tagline: "AI coding agents, sealed on your own machine.",
  description:
    "Podded gives each developer a sealed pod on your machine, with the repositories, tools and hosts their role allows. Developers SSH in and work as usual; every connection out is logged.",
} as const;
