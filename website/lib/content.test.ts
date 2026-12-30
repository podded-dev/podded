import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as content from "./content";

const everything = JSON.stringify(content);

describe("page content", () => {
  it("does not lead with EU hosting or make claims the product cannot back", () => {
    for (const banned of [/european/i, /\bEU\b/, /certif/i, /testimonial/i, /GDPR/i]) {
      expect(everything).not.toMatch(banned);
    }
  });

  it("states the current limits plainly", () => {
    const limits = content.limits.join(" ");
    expect(limits).toMatch(/Ubuntu 24\.04/);
    expect(limits).toMatch(/backups/);
    expect(limits).toMatch(/Claude Code does not go through the model gateway/);
  });

  it("says whose server it is, so nobody takes it for a sandbox on a laptop", () => {
    expect(content.hero.promise).toMatch(/team/);
    expect(content.hero.promise).toMatch(/your own server/);
    expect(content.comparison.lead).toMatch(/seal an agent on a laptop/);
  });

  it("does not mention the dashboard in the hero", () => {
    expect(JSON.stringify(content.hero)).not.toMatch(/dashboard/i);
  });

  it("explains what the agent never sends, without overclaiming", () => {
    const never = content.itTeams.neverSends.join(" ");
    expect(never).toMatch(/code/i);
    expect(never).toMatch(/conversations/i);
    expect(everything).not.toMatch(/nothing leaves/i);
    expect(everything).not.toMatch(/cannot touch/i);
  });

  it("names only the agents the tool catalog offers", () => {
    const catalog = JSON.parse(
      readFileSync(new URL("../../dashboard/lib/tool-catalog.data.json", import.meta.url), "utf8"),
    ) as { tools: { name: string; kind: string; previousOf?: string }[] };
    // A previous version (`<alias>-previous`) is the same agent.
    const agents = catalog.tools
      .filter((t) => t.kind === "agent" && !t.previousOf)
      .map((t) => t.name);
    expect([...content.hero.agents].sort()).toEqual(agents.sort());
  });

  it("names no price or plan while the product has none, and does not promise the hosted one forever", () => {
    const pricing = JSON.stringify(content.pricing);
    expect(pricing).not.toMatch(/[€$£]\s?\d|per month|forever/i);
    expect(pricing).toMatch(/may charge for the hosted dashboard/);
    expect(pricing).toMatch(/AGPL-3\.0/);
  });

  it("lists the header's links in the order the sections appear on the page", () => {
    const page = readFileSync(new URL("../app/page.tsx", import.meta.url), "utf8");
    const at = content.nav.map((link) => page.indexOf(`id="${link.href.slice(1)}"`));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  it("does not offer the gVisor runtime, which nothing installs yet", () => {
    expect(everything).not.toMatch(/gvisor/i);
  });

  it("tells one story: the hero's scene, the lockdown and the log refuse the same host", () => {
    const { host, command } = content.scene.blocked;
    expect(command).toContain(host);
    expect(content.lockdown.attempts.find((a) => a.target === "outside")?.title).toContain(host);
    expect(content.activity.log.events).toContainEqual({ pod: "ben", to: host, refused: true });
    expect(content.roleConsole.hosts).toContain(content.scene.allowed.host);
    expect(content.roleConsole.hosts).not.toContain(host);
  });

  it("starts the role to play with on a history its switches can show", () => {
    const { hosts, versions, demo } = content.roleConsole;
    for (const version of versions) for (const host of version.hosts) expect(hosts).toContain(host);
    expect(versions[0].hosts).not.toContain(demo);
    expect(hosts).toContain(demo);
    expect(versions.map((v) => v.number)).toEqual([7, 6, 5]);
  });

  it("does not offer a role's folders, which are saved but not applied yet", () => {
    const { lockdown, ...rest } = content;
    expect(JSON.stringify(rest)).not.toMatch(/folder/i);
    expect(lockdown.attempts[0].answer).toMatch(/No folder of the machine is mounted/);
  });

  it("says of each part on the server what it does, holds and reaches", () => {
    const { parts } = content.server;
    for (const part of parts)
      for (const fact of [part.does, part.holds, part.reaches]) expect(fact).toMatch(/\.$/);
    const of = (name: string) => parts.find((part) => part.name === name);
    expect(of("Agent")?.does).toMatch(/root/);
    expect(of("Agent")?.reaches).toMatch(/opens no port/);
    expect(of("Git relay")?.holds).toMatch(/deploy keys/);
    expect(of("Model gateway")?.does).not.toMatch(/Claude Code/);
  });

  it("offers the model gateway only for the agents that go through it", () => {
    expect(content.gateway.text).toMatch(/Codex and OpenCode/);
    expect(content.gateway.text).not.toMatch(/Claude Code|every agent|all AI/i);
    expect(content.gateway.limits).toContain(content.gateway.limit);
    // The scene opens with everyone at work: the visitor sees the first one stop.
    for (const pod of content.gateway.pods) expect(pod.spent).toBeLessThan(content.gateway.limit);
  });

  it("says what stops each attempt on the lockdown, and what the lockdown does not cover", () => {
    const answers = Object.fromEntries(content.lockdown.attempts.map((a) => [a.target, a.answer]));
    expect(answers.machine).toMatch(/mounted.*root/);
    expect(answers.cluster).toMatch(/no Kubernetes account/);
    expect(answers.pod).toMatch(/SSH/);
    expect(answers.outside).toMatch(/role lists/);
    expect(content.lockdown.limit.text).toMatch(/kernel/);
    expect(content.lockdown.limit.href).toMatch(/security-model$/);
  });
});

describe("security headers", () => {
  const headers = readFileSync(new URL("../public/_headers", import.meta.url), "utf8");

  it.each([
    "Content-Security-Policy",
    "Strict-Transport-Security",
    "X-Content-Type-Options",
    "Referrer-Policy",
    "frame-ancestors 'none'",
  ])("sets %s", (name) => {
    expect(headers).toContain(name);
  });
});
