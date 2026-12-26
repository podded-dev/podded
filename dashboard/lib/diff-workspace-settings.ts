import {
  type ApplicationSecret,
  DEFAULT_MEMORY_MI,
  memoryInMi,
  type Gateway,
  type Pod,
  type Previews,
  type Role,
  type WorkspaceSettings,
} from "@/lib/contracts";
import type { SettingsDiff } from "@/lib/diff-settings";
import { describeToolRule } from "@/lib/settings/mcp-tool-rules";

/** "added a, b, removed c" for two lists of names, or null when they hold the same names. */
function namesChanged(before: readonly string[], after: readonly string[]): string | null {
  const added = after.filter((name) => !before.includes(name));
  const removed = before.filter((name) => !after.includes(name));
  const parts = [
    added.length > 0 ? `added ${added.join(", ")}` : null,
    removed.length > 0 ? `removed ${removed.join(", ")}` : null,
  ].filter((part) => part !== null);
  return parts.length > 0 ? parts.join(", ") : null;
}

/**
 * What changed in a list of `{key, access}` entries (repositories, folders): added, removed, and
 * a changed access for the same key. Null when nothing did. `attribute` names what `access` holds
 * (a preview repository's is its role).
 */
function entriesChanged(
  what: string,
  before: readonly { key: string; access: string }[],
  after: readonly { key: string; access: string }[],
  attribute = "access",
): string | null {
  const old = new Map(before.map((entry) => [entry.key, entry.access]));
  const now = new Map(after.map((entry) => [entry.key, entry.access]));
  const parts: string[] = [];
  for (const [key, access] of now) {
    if (!old.has(key)) parts.push(`${key} added (${access})`);
  }
  for (const key of old.keys()) {
    if (!now.has(key)) parts.push(`${key} removed`);
  }
  for (const [key, access] of now) {
    const was = old.get(key);
    if (was !== undefined && was !== access) parts.push(`${key} ${attribute} ${was} → ${access}`);
  }
  return parts.length > 0 ? `${what} ${parts.join(", ")}` : null;
}

const describeBudget = (budget: Role["budget"]) =>
  budget ? `$${budget.usd} per pod per ${budget.period}` : "no limit";

function budgetChange(before: Role["budget"], after: Role["budget"]): string | null {
  return describeBudget(before) === describeBudget(after)
    ? null
    : `spend limit ${describeBudget(before)} → ${describeBudget(after)}`;
}

const describeMemory = (resources: Role["resources"]) =>
  resources ? resources.memory : `${DEFAULT_MEMORY_MI / 1024}Gi (default)`;

/** The memory limit in Mi to compare, or null without one: 8192Mi and 8Gi are the same limit. */
const memoryKey = (resources: Role["resources"]) =>
  resources ? (memoryInMi(resources.memory) ?? resources.memory) : null;

function memoryChange(before: Role["resources"], after: Role["resources"]): string | null {
  return memoryKey(before) === memoryKey(after)
    ? null
    : `memory limit ${describeMemory(before)} → ${describeMemory(after)}`;
}

/**
 * What changed in the rules for the tools of the MCP servers the role has after (#348): one part per
 * server, with the rule before and after in words. A server without a rule has every tool allowed,
 * so a server added with no rule says nothing here.
 */
function mcpToolChanges(before: Role, after: Role): string[] {
  return (after.mcpServers ?? []).flatMap((server) => {
    const was = describeToolRule(before.mcpTools?.[server]);
    const now = describeToolRule(after.mcpTools?.[server]);
    return was === now ? [] : [`MCP tools of ${server}: ${was} → ${now}`];
  });
}

function roleChanges(before: Role, after: Role): string[] {
  const tools = namesChanged(before.tools, after.tools);
  const hosts = namesChanged(before.egressHosts, after.egressHosts);
  const runtimeBefore = before.runtime ?? "standard";
  const runtimeAfter = after.runtime ?? "standard";
  const models = namesChanged(before.allowedModels ?? [], after.allowedModels ?? []);
  const mcpServers = namesChanged(before.mcpServers ?? [], after.mcpServers ?? []);
  return [
    tools ? `tools ${tools}` : null,
    entriesChanged(
      "repository",
      before.repos.map((r) => ({ key: r.url, access: r.access })),
      after.repos.map((r) => ({ key: r.url, access: r.access })),
    ),
    hosts ? `hosts ${hosts}` : null,
    entriesChanged(
      "folder",
      before.mounts.map((m) => ({ key: m.path, access: m.access })),
      after.mounts.map((m) => ({ key: m.path, access: m.access })),
    ),
    runtimeBefore !== runtimeAfter ? `runtime ${runtimeBefore} → ${runtimeAfter}` : null,
    models ? `allowed models ${models}` : null,
    mcpServers ? `MCP servers ${mcpServers}` : null,
    ...mcpToolChanges(before, after),
    budgetChange(before.budget, after.budget),
    memoryChange(before.resources, after.resources),
  ].filter((part) => part !== null);
}

function podChanges(before: Pod, after: Pod): string[] {
  // A pod without `tools` has its role's: going to or from that is a change too.
  const toolsChanged =
    (before.tools === undefined) !== (after.tools === undefined) ||
    namesChanged(before.tools ?? [], after.tools ?? []) !== null;
  return [
    before.role !== after.role ? `role ${before.role} → ${after.role}` : null,
    before.owner !== after.owner ? `owner ${before.owner} → ${after.owner}` : null,
    namesChanged(before.developerKeys, after.developerKeys) ? "developer keys changed" : null,
    toolsChanged ? "tools changed" : null,
    before.state !== after.state ? `state ${before.state} → ${after.state}` : null,
  ].filter((part) => part !== null);
}

function gatewayChanges(before: Gateway, after: Gateway): string[] {
  const models = namesChanged(
    before.models.map((m) => m.alias),
    after.models.map((m) => m.alias),
  );
  const retargeted = after.models.flatMap((model) => {
    const old = before.models.find((m) => m.alias === model.alias);
    return old && old.model !== model.model
      ? [`model "${model.alias}" now uses ${model.model}`]
      : [];
  });
  return [
    before.baseUrl !== after.baseUrl ? `provider ${before.baseUrl} → ${after.baseUrl}` : null,
    models ? `models ${models}` : null,
    ...retargeted,
  ].filter((part) => part !== null);
}

function previewsChanges(before: Previews, after: Previews): string[] {
  return [
    before.domain !== after.domain ? `domain ${before.domain} → ${after.domain}` : null,
    before.maxRunning !== after.maxRunning
      ? `at most ${before.maxRunning} → ${after.maxRunning} running`
      : null,
    before.ttlDays !== after.ttlDays
      ? `${before.ttlDays} → ${after.ttlDays} days without a push`
      : null,
    entriesChanged(
      "repository",
      before.repos.map((r) => ({ key: r.url, access: r.role })),
      after.repos.map((r) => ({ key: r.url, access: r.role })),
      "role",
    ),
  ].filter((part) => part !== null);
}

function secretChanges(before: ApplicationSecret, after: ApplicationSecret): string[] {
  const hosts = namesChanged(before.boundHosts, after.boundHosts);
  const roles = namesChanged(before.roles, after.roles);
  return [
    hosts ? `bound hosts ${hosts}` : null,
    roles ? `roles ${roles}` : null,
    before.placeholder !== after.placeholder ? "new placeholder" : null,
  ].filter((part) => part !== null);
}

/**
 * What saving `next` over `previous` changes in workspace mode, for the confirmation step, the
 * audit log and the history. `previous` is null for the first version, where everything counts as
 * added. Roles, pods and application secrets are matched by alias, id and name; the order of any
 * list does not count.
 * Nothing is ever downloaded the way a model is, so `requiresDownload` stays empty.
 */
export function diffWorkspaceSettings(
  previous: WorkspaceSettings | null,
  next: WorkspaceSettings,
): SettingsDiff {
  const changes: string[] = [];

  const rolesBefore = new Map((previous?.roles ?? []).map((role) => [role.alias, role]));
  const rolesAfter = new Map(next.roles.map((role) => [role.alias, role]));
  for (const alias of rolesBefore.keys()) {
    if (!rolesAfter.has(alias)) changes.push(`Role "${alias}" removed`);
  }
  for (const [alias, role] of rolesAfter) {
    const old = rolesBefore.get(alias);
    if (!old) {
      changes.push(`Role "${alias}" added`);
      continue;
    }
    const parts = roleChanges(old, role);
    if (parts.length > 0) changes.push(`Role "${alias}" changed: ${parts.join("; ")}`);
  }

  const podsBefore = new Map((previous?.pods ?? []).map((pod) => [pod.id, pod]));
  const podsAfter = new Map(next.pods.map((pod) => [pod.id, pod]));
  for (const id of podsBefore.keys()) {
    if (!podsAfter.has(id)) changes.push(`Pod "${id}" removed`);
  }
  for (const id of podsAfter.keys()) {
    if (!podsBefore.has(id)) changes.push(`Pod "${id}" added`);
  }
  for (const [id, pod] of podsAfter) {
    const old = podsBefore.get(id);
    if (!old) continue;
    const parts = podChanges(old, pod);
    if (parts.length > 0) changes.push(`Pod "${id}" changed: ${parts.join("; ")}`);
  }

  // The provider's key is not a setting and never appears here: it has its own page and audit entry.
  const before = previous?.gateway;
  const after = next.gateway;
  if (!before && after) {
    changes.push(
      `Model gateway added: ${after.baseUrl}, models ${after.models.map((m) => m.alias).join(", ")}`,
    );
  } else if (before && !after) {
    changes.push("Model gateway removed");
  } else if (before && after) {
    const parts = gatewayChanges(before, after);
    if (parts.length > 0) changes.push(`Model gateway changed: ${parts.join("; ")}`);
  }

  const previewsBefore = previous?.previews;
  const previewsAfter = next.previews;
  if (!previewsBefore && previewsAfter) {
    const repos = previewsAfter.repos.map((r) => `${r.url} (${r.role})`).join(", ") || "none";
    changes.push(
      `Previews added: ${previewsAfter.domain}, at most ${previewsAfter.maxRunning} running, ${previewsAfter.ttlDays} days, repositories ${repos}`,
    );
  } else if (previewsBefore && !previewsAfter) {
    changes.push("Previews removed");
  } else if (previewsBefore && previewsAfter) {
    const parts = previewsChanges(previewsBefore, previewsAfter);
    if (parts.length > 0) changes.push(`Previews changed: ${parts.join("; ")}`);
  }

  // Their public part only: a value is never in the settings (ADR 17 §6).
  const secretsBefore = new Map(
    (previous?.applicationSecrets ?? []).map((secret) => [secret.name, secret]),
  );
  const secretsAfter = new Map(next.applicationSecrets?.map((secret) => [secret.name, secret]));
  for (const name of secretsBefore.keys()) {
    if (!secretsAfter.has(name)) changes.push(`Application secret "${name}" removed`);
  }
  for (const [name, secret] of secretsAfter) {
    const old = secretsBefore.get(name);
    if (!old) {
      const roles = secret.roles.join(", ") || "no role";
      changes.push(
        `Application secret "${name}" added: bound to ${secret.boundHosts.join(", ")}, given to ${roles}`,
      );
      continue;
    }
    const parts = secretChanges(old, secret);
    if (parts.length > 0) changes.push(`Application secret "${name}" changed: ${parts.join("; ")}`);
  }

  return { changes, requiresDownload: [] };
}
