import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { operator } from "../lib/operator";
import Home from "./page";
import LegalNoticePage from "./legal/page";
import PrivacyPage from "./privacy/page";
import sitemap from "./sitemap";

const privacy = renderToStaticMarkup(<PrivacyPage />);
const legal = renderToStaticMarkup(<LegalNoticePage />);
const home = renderToStaticMarkup(<Home />);
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("privacy statement", () => {
  it("says what the dashboard stores and what it does not", () => {
    const t = text(privacy);
    expect(t).toMatch(/account email/);
    expect(t).toMatch(/organization/);
    expect(t).toMatch(/installations/);
    expect(t).toMatch(/audit log/);
    expect(t).toMatch(/email address and name that Google gives/);
    expect(t).toMatch(/chats, your files and your prompts stay on your own machine/);
  });

  it("names the services that process data and the cookie facts", () => {
    const t = text(privacy);
    for (const name of ["Hetzner", "Supabase", "Cloudflare"]) expect(t).toContain(name);
    expect(t).toMatch(/emails/i);
    expect(t).toMatch(/website \(podded\.dev\) sets no cookies/);
    expect(t).toMatch(/delete/);
    expect(t).toContain(operator.contactEmail);
    expect(t).toMatch(/Last updated/);
  });

  it("makes no claim about certifications or legal compliance", () => {
    expect(text(privacy + legal)).not.toMatch(/certif|GDPR|ISO|SOC ?2|compliant/i);
  });

  it("has one main heading and a skip link", () => {
    expect(privacy.match(/<h1/g)).toHaveLength(1);
    expect(privacy).toContain('href="#main"');
    expect(privacy).toContain('id="main"');
  });
});

describe("legal notice", () => {
  it("gives the publisher, contact and both hosts", () => {
    const t = text(legal);
    expect(t).toContain(operator.publisherName);
    expect(t).toContain(operator.contactEmail);
    expect(t).toContain(operator.websiteHost.name);
    expect(t).toContain(operator.dashboardHost.name);
    expect(legal.match(/<h1/g)).toHaveLength(1);
  });
});

describe("footer and sitemap", () => {
  it("links the home page footer to both pages", () => {
    expect(home).toContain('href="/privacy"');
    expect(home).toContain('href="/legal"');
    expect(home).not.toMatch(/to come/);
  });

  it("links the two pages to each other", () => {
    expect(privacy).toContain('href="/legal"');
    expect(legal).toContain('href="/privacy"');
  });

  it("lists both pages in the sitemap", () => {
    const urls = sitemap().map((entry) => entry.url);
    expect(urls).toContain("https://podded.dev/privacy");
    expect(urls).toContain("https://podded.dev/legal");
  });
});
