import { describe, expect, it } from "vitest";

import { workspaceSettingsSchema } from "@/lib/contracts/workspace";

import {
  BASE_IMAGE,
  type CatalogTool,
  GIT_RELAY_IMAGE,
  imageReference,
  PREVIEW_LOGS_IMAGE,
  TOOL_CATALOG,
  TOOL_CATALOG_VERSION,
  TOOL_KINDS,
} from "./tool-catalog";

describe("the tool catalog", () => {
  it("is versioned with a date", () => {
    expect(TOOL_CATALOG_VERSION).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("has the AI coding agents and the language runtimes of ticket #147", () => {
    expect(TOOL_CATALOG.map((t) => t.alias)).toEqual(
      expect.arrayContaining(["claude-code", "codex", "node", "python", "go"]),
    );
  });

  it("has the headless browser of ticket #358, driven with the playwright command", () => {
    const browser = TOOL_CATALOG.find((t) => t.alias === "chromium");
    expect(browser?.commands).toEqual(["playwright", "chromium-headless-shell"]);
    expect(browser?.check).toBe("playwright --version");
  });

  it.each(TOOL_CATALOG.map((t) => [t.alias, t] as const))(
    "%s has every field, a licence and a pinned version",
    (_alias, t) => {
      for (const text of [t.name, t.version, t.image, t.check, t.license]) {
        expect(text.trim().length).toBeGreaterThan(0);
      }
      expect(TOOL_KINDS).toContain(t.kind);
      expect(t.licenseUrl).toMatch(/^https:\/\//);
      expect(t.licenseCheckedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(t.sizeMb).toBeGreaterThan(0);
      expect(t.commands.length).toBeGreaterThan(0);
      // the version is exact (no range, no "latest") and the tag is that version plus the source hash
      expect(t.version).toMatch(/^\d+(\.\d+)+$/);
      expect(t.tag).toMatch(new RegExp(`^${t.version.replaceAll(".", "\\.")}-[0-9a-f]{12}$`));
      if (t.digest !== null) expect(t.digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    },
  );

  it("uses aliases that Contract 1 accepts in a role", () => {
    const result = workspaceSettingsSchema.safeParse({
      roles: [
        {
          alias: "all",
          repos: [],
          tools: TOOL_CATALOG.map((t) => t.alias),
          egressHosts: [],
          mounts: [],
        },
      ],
      pods: [],
    });
    expect(result.success).toBe(true);
  });

  it("gives each command to one tool only (a pod links them all into one folder)", () => {
    const commands = TOOL_CATALOG.filter((t) => !t.previousOf).flatMap((t) => t.commands);
    expect(new Set(commands).size).toBe(commands.length);
  });

  it("keeps a previous version only of a tool it has, published and named after it", () => {
    for (const t of TOOL_CATALOG.filter((t) => t.previousOf)) {
      const current = TOOL_CATALOG.find((other) => other.alias === t.previousOf);
      expect(current?.previousOf).toBeUndefined();
      expect(current?.image).toBe(t.image);
      expect(t.alias).toBe(`${t.previousOf}-previous`);
      expect(t.digest).not.toBeNull();
    }
  });

  it("names the base image the pods start from", () => {
    expect(BASE_IMAGE.image).toBe("pod-base");
  });

  it("names the git relay's image, built and pinned like the others", () => {
    expect(GIT_RELAY_IMAGE.image).toBe("pod-git-relay");
    expect(GIT_RELAY_IMAGE.tag).toMatch(/^trixie-[0-9a-f]{12}$/);
  });

  it("names the preview logs server's image, built and pinned like the others", () => {
    expect(PREVIEW_LOGS_IMAGE.image).toBe("pod-preview-logs");
    expect(PREVIEW_LOGS_IMAGE.tag).toMatch(/^trixie-[0-9a-f]{12}$/);
  });
});

describe("imageReference", () => {
  const tool = {
    image: "pod-tool-node",
    tag: "26.13.1-0123456789ab",
    digest: null,
  } satisfies Pick<CatalogTool, "image" | "tag" | "digest">;

  it("pins the image by digest once it is published", () => {
    expect(imageReference({ ...tool, digest: `sha256:${"c".repeat(64)}` })).toBe(
      `ghcr.io/jeremy-marcillaud/ai-setup-vm/pod-tool-node:26.13.1-0123456789ab@sha256:${"c".repeat(64)}`,
    );
  });

  it("gives nothing for an image not published yet: a pod never runs an unpinned image", () => {
    expect(imageReference(tool)).toBeNull();
  });
});

describe("the catalog's MCP servers", () => {
  it("each has what the agent, the relay and the connect page need", async () => {
    const { MCP_SERVERS, mcpServer } = await import("./tool-catalog");
    const {
      MCP_SERVER_NAME_PATTERN,
      MCP_TOOL_NAME_PATTERN,
      HOSTNAME_PATTERN,
      mcpServerTokenSchema,
    } = await import("./contracts");
    expect(MCP_SERVERS.map((server) => server.name)).toEqual(["linear"]);
    for (const server of MCP_SERVERS) {
      expect(server.name).toMatch(MCP_SERVER_NAME_PATTERN);
      expect(server.host).toMatch(HOSTNAME_PATTERN);
      // The relay reaches https:// on its own port, at the host a token is sealed for, and nothing else.
      expect(new URL(server.url).origin).toBe(`https://${server.host}`);
      expect(server.title).not.toBe("");
      expect(mcpServerTokenSchema.safeParse(server.token).error?.issues ?? []).toEqual([]);
      expect(mcpServer(server.name)).toBe(server);
      // What the role form suggests for its tools (#348): each known tool once, by its own name.
      const names = server.tools?.known.map((tool) => tool.name) ?? [];
      expect(names.length).toBeGreaterThan(0);
      expect(new Set(names).size).toBe(names.length);
      for (const tool of server.tools?.known ?? []) {
        expect(tool.name).toMatch(MCP_TOOL_NAME_PATTERN);
        expect(["allow", "block"]).toContain(tool.suggested);
      }
      // A tool the service adds later is blocked until an administrator allows it.
      expect(server.tools?.default).toBe("block");
    }
    expect(mcpServer("github")).toBeUndefined();
  });
});
