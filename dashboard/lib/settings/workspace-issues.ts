import { aliasSchema } from "@/lib/contracts";

/** A problem the contract found, with where it is and a sentence a person can act on. */
export type WorkspaceProblem = { path: PropertyKey[]; text: string };

// What each list of a role is called, for the whole list and for one line of it.
const ROLE_FIELDS: Record<string, { list: string; item: string }> = {
  alias: { list: "name", item: "name" },
  repos: { list: "repositories", item: "repository" },
  tools: { list: "tools", item: "tool" },
  egressHosts: { list: "allowed hosts", item: "allowed host" },
  mounts: { list: "folders", item: "folder" },
  runtime: { list: "runtime", item: "runtime" },
  allowedModels: { list: "allowed models", item: "allowed model" },
  budget: { list: "spend limit", item: "spend limit" },
  resources: { list: "memory limit", item: "memory limit" },
  mcpServers: { list: "MCP servers", item: "MCP server" },
  mcpTools: { list: "MCP tools", item: "MCP tools" },
};

const POD_FIELDS: Record<string, { list: string; item: string }> = {
  id: { list: "id", item: "id" },
  role: { list: "role", item: "role" },
  owner: { list: "owner", item: "owner" },
  developerKeys: { list: "developer keys", item: "developer key" },
  tools: { list: "tools", item: "tool" },
  state: { list: "state", item: "state" },
};

/** `Role "backend"` when the role has a valid name, otherwise `Role 2`. */
function itemName(kind: "Role" | "Pod", name: unknown, index: number): string {
  return typeof name === "string" && aliasSchema.safeParse(name).success
    ? `${kind} "${name}"`
    : `${kind} ${index + 1}`;
}

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function locate(
  value: unknown,
  path: readonly PropertyKey[],
  focusedRole: number | undefined,
  focusedPod: number | undefined,
): string | null {
  const [list, index, field, line] = path;
  if ((list !== "roles" && list !== "pods") || typeof index !== "number") return null;

  const items = (value as Record<string, unknown> | null)?.[list];
  const item = Array.isArray(items)
    ? (items[index] as Record<string, unknown> | undefined)
    : undefined;
  const name =
    list === "roles" ? itemName("Role", item?.alias, index) : itemName("Pod", item?.id, index);

  const fields = list === "roles" ? ROLE_FIELDS : POD_FIELDS;
  const label = typeof field === "string" ? fields[field] : undefined;
  if (!label) return name;
  const where = typeof line === "number" ? `${label.item} ${line + 1}` : label.list;
  const focused = list === "roles" ? focusedRole : focusedPod;
  return index === focused ? capitalize(where) : `${name}, ${where}`;
}

/**
 * The problems the contract (workspaceSettingsSchema) found in `value`, in its own words and order,
 * each prefixed with where it is: `Role "backend", repository 2: …`. A message about the settings
 * as a whole ("Add at least one role.") stays as it is. `value` is what was checked, to name the
 * role or pod each problem belongs to.
 *
 * `focusedRole` and `focusedPod` are the index of a role or pod shown on its own, in a form: its
 * problems name only the field (`Repository 2: …`).
 */
export function describeWorkspaceIssues(
  value: unknown,
  issues: readonly { path: PropertyKey[]; message: string }[],
  focusedRole?: number,
  focusedPod?: number,
): WorkspaceProblem[] {
  return issues.map((issue) => {
    const where = locate(value, issue.path, focusedRole, focusedPod);
    return { path: issue.path, text: where ? `${where}: ${issue.message}` : issue.message };
  });
}
