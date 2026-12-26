import { describe, expect, it } from "vitest";
import * as content from "./content";
import { site } from "./site";

describe("site addresses", () => {
  it("defaults to the real domain, the dashboard and the contact address", () => {
    expect(site.url).toBe("https://podded.dev");
    expect(site.dashboardUrl).toBe("https://app.podded.dev");
    expect(site.contactEmail).toBe("hello@podded.dev");
  });

  it("sends sign-up and log-in to the dashboard's own pages", () => {
    expect(content.cta.href).toBe("https://app.podded.dev/signup");
    expect(content.start.href).toBe(content.cta.href);
    expect(content.login.href).toBe("https://app.podded.dev/login");
  });

  it("links to the documentation site", () => {
    expect(site.docsUrl).toBe("https://docs.podded.dev");
    expect(content.docs.href).toBe("https://docs.podded.dev");
  });

  it("shows the install example with the dashboard address", () => {
    expect(content.itTeams.command).toBe(
      "curl -fsSL https://app.podded.dev/install.sh | sudo bash -s -- --agent-token enr_...",
    );
  });
});
