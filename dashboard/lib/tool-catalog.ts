// The tool catalog: the tools a pod may have (CONTEXT.md, workspace mode), each pinned to an exact
// version and published as its own image. Like the model library (./catalog.ts), a versioned list in
// the repository, reviewed like any other change.
//
// The data is ./tool-catalog.data.json, because the image build reads it too: pod/images.py checks it
// against the Dockerfiles in pod/, writes each image's tag (`retag`) and, once CI has published the
// images, their digests (`pin`). See pod/README.md. Edit names, licences and sizes in the JSON by
// hand; leave `tag` and `digest` to the script (a previous version's entry may be copied whole from main:
// pod/README.md, "New versions of the AI coding agents").
//
// Where the values come from:
//   version              what the image's Dockerfile builds (ARG VERSION); the check fails otherwise.
//   sizeMb               what the tool takes once copied into a pod (`du -sm /tools/<alias>` on arm64).
//   commands             what the tool links into the pod's PATH; `check` proves it works (pod/tests/smoke.py).
//   previousOf           set on the version a tool had before its last update, kept as it was published so
//                        a role can step back to it (#357). pod/bump.py writes it.
//   license, licenseUrl  the project's own licence page, read on `licenseCheckedOn`.
//   licenseVerified      false while redistributing the tool in our images still needs a legal check
//                        (Claude Code: proprietary, "all rights reserved").
//   mcpServers[].token   the service's own documentation of its personal keys, read when it was added.
//   mcpServers[].tools   the tools the service's MCP server lists (`tools/list`), each with what the role
//                        form suggests for it, and what it suggests for any other tool. A suggestion
//                        only: a role's own rule (`mcpTools`) is what the MCP relay applies (ADR 21).

import type { McpServerToken, McpToolSetting } from "./contracts";
import catalog from "./tool-catalog.data.json";

export const TOOL_KINDS = ["agent", "runtime"] as const;
export type ToolKind = (typeof TOOL_KINDS)[number];

type PublishedImage = {
  /** The image name under the registry. */
  image: string;
  /** `<version>-<hash of the files it is built from>`: a changed image always gets a new tag. */
  tag: string;
  /** The multi-architecture digest, or null until CI has published this tag. */
  digest: string | null;
};

export type CatalogTool = PublishedImage & {
  /** The name roles and pods use (Contract 1, role `tools`). */
  alias: string;
  /** For a tool's previous version (`<alias>-previous`): the alias of the tool it is a version of. */
  previousOf?: string;
  name: string;
  kind: ToolKind;
  /** The exact upstream version. */
  version: string;
  sizeMb: number;
  /** The commands the tool puts on the pod's PATH. */
  commands: string[];
  /** A command that prints `version` when the tool works. */
  check: string;
  license: string;
  licenseUrl: string;
  licenseCheckedOn: string;
  licenseVerified: boolean;
};

export const TOOL_CATALOG_VERSION: string = catalog.version;
export const POD_IMAGE_REGISTRY: string = catalog.registry;
export const BASE_IMAGE: PublishedImage & { version: string } = catalog.base;
/** The git relay (ADR 8): deployed by the agent next to the pods, never inside one. */
export const GIT_RELAY_IMAGE: PublishedImage & { version: string } = catalog.gitRelay;
/** A preview's logs server (docs/specs/previews.md §6.2): the `logs` container next to its application. */
export const PREVIEW_LOGS_IMAGE: PublishedImage & { version: string } = catalog.previewLogs;
/**
 * An MCP server a role's pods may reach through the MCP relay (ADRs 19 and 20): its name (a role's
 * `mcpServers`, and the prefix of its tools), its MCP address and that address's host, which the
 * agent and the relay check, and what the connect page shows a developer: how the service is called,
 * and the personal key they paste, where it is made and the rights it should have. `tools` is what
 * the role form shows of its tools (ADR 21): the ones known when it was added, each with a suggested
 * setting, and the setting suggested for every other tool, among them the ones the service adds later.
 */
export type McpServer = {
  name: string;
  title: string;
  url: string;
  host: string;
  token: McpServerToken;
  tools?: {
    default: McpToolSetting;
    known: { name: string; suggested: McpToolSetting }[];
  };
};
export const MCP_SERVERS: McpServer[] = catalog.mcpServers as McpServer[];
/** The catalog's MCP server of that name, or undefined when this release has none. */
export const mcpServer = (name: string): McpServer | undefined =>
  MCP_SERVERS.find((server) => server.name === name);

export const TOOL_CATALOG: CatalogTool[] = catalog.tools.map((t) => ({
  ...t,
  kind: t.kind as ToolKind,
}));

/** The reference a pod pulls (`registry/image:tag@digest`), or null while the image is not published. */
export function imageReference(image: PublishedImage): string | null {
  if (image.digest === null) return null;
  return `${POD_IMAGE_REGISTRY}/${image.image}:${image.tag}@${image.digest}`;
}
