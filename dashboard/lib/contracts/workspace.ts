import { z } from "zod";

import { aliasSchema } from "./settings";

// Contract 1, workspace mode: the roles and pods a client chooses. The agent has its own copy of
// these rules (validate_workspace_settings in agent/private_ai_agent.py); the fixtures in
// contract/workspace/ keep the two identical. The rules are written down in contract/README.md.

// A repository is what the developer clones over https://; the git relay reaches it with its deploy
// key (ADR 8). No credentials, query or fragment in the URL, and no "." or ".." path segment.
export const REPO_URL_PATTERN =
  /^(?=.{1,200}$)https:\/\/[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+(?::[0-9]{1,5})?(?!.*\/\.\.?(?:\/|$))(?:\/[A-Za-z0-9._~-]+)+\/?$/;

// An egress host is an exact, lowercase hostname: no wildcard, port or scheme (the proxy matches it
// whole), at least one dot, and a last label starting with a letter, so never an IP address.
export const HOSTNAME_PATTERN =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const hostnameSchema = z
  .string()
  .regex(
    HOSTNAME_PATTERN,
    "Enter a hostname such as registry.npmjs.org: lowercase, no *, no port, no https://.",
  );

// A mount is a folder inside the pod, always under /data/, so it can never cover the pod's own
// files (/etc, /home). No "." or ".." segment.
const MOUNT_PATH_PATTERN = /^(?=.{1,200}$)\/data(?!.*\/\.\.?(?:\/|$))(?:\/[A-Za-z0-9._-]+)+$/;

// The model gateway's provider: where the open model is served (ADR 11). An https:// address with
// no credentials, query or fragment, no "." or ".." segment and no trailing slash, so the gateway
// uses it exactly as written. The provider key itself is never here: it is a credential, sealed in
// the browser to the machine key and delivered to the agent on its own (Contract 2,
// `GET /api/agent/secrets`, ADR 16). Its host is the key's sealed destination.
export const GATEWAY_BASE_URL_PATTERN =
  /^(?=.{1,200}$)https:\/\/[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+(?::[0-9]{1,5})?(?!.*\/\.\.?(?:\/|$))(?:\/[A-Za-z0-9._~-]+)*$/;
// A model as the provider names it (`Qwen/Qwen3-Coder-480B-A35B-Instruct`). It goes into the
// gateway's configuration as is, so no space and nothing that could end the line.
const PROVIDER_MODEL_PATTERN = /^(?=.{1,200}$)[A-Za-z0-9][A-Za-z0-9._/:-]*$/;
/** More than a client would offer; a bound so the list cannot grow without limit. */
export const MAX_GATEWAY_MODELS = 20;

// An MCP server as the tool catalog names it (`mcpServers`, #346, ADR 19). Its name prefixes its tools'
// (`linear__list_issues`), so never an underscore; at most 23 characters, so that with `_` and a pod's
// id it names that pod's token for the server within a sealed secret's name (ADR 20).
export const MCP_SERVER_NAME_PATTERN = /^[a-z][a-z0-9-]{0,22}$/;
// A tool's name as its MCP server gives it (`list_issues`), in a role's rule for that server's tools
// (#348, ADR 21): what MCP asks of a tool's name.
export const MCP_TOOL_NAME_PATTERN = /^[A-Za-z0-9_.-]{1,128}$/;
/** More than a service has tools; a bound so a rule cannot grow without limit. */
export const MAX_MCP_TOOL_EXCEPTIONS = 200;

// A pod id becomes part of Kubernetes names (a Service name allows no dot) and labels.
export const POD_ID_PATTERN = /^[a-z](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
// A display name: 1 to 100 characters, no control character (C0, C1) or line separator, no space at
// either end. The u flag counts characters as the agent does, not UTF-16 units.
const OWNER_PATTERN =
  /^(?=.{1,100}$)[^ \x00-\x1f\x7f-\x9f\u2028\u2029](?:[^\x00-\x1f\x7f-\x9f\u2028\u2029]*[^ \x00-\x1f\x7f-\x9f\u2028\u2029])?$/u;
// One OpenSSH public key line: type, base64 data, optional comment in printable ASCII. No options
// (command=..., from=...) since the line goes into authorized_keys as is.
const DEVELOPER_KEY_PATTERN =
  /^(?=.{1,2000}$)(?:ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(?:256|384|521)|sk-(?:ssh-ed25519|ecdsa-sha2-nistp256)@openssh\.com) [A-Za-z0-9+/]+={0,2}(?: [!-~][ -~]{0,99})?$/;
export const MAX_DEVELOPER_KEYS = 10;

/** True when no two items have the same key. */
const distinct = <T>(items: readonly T[], key: (item: T) => string = String) =>
  new Set(items.map(key)).size === items.length;

/** A list of names in the alias format, none listed twice. */
const uniqueAliases = (what: string) =>
  z.array(aliasSchema).refine((names) => distinct(names), `${what}: a name is listed twice.`);

/** The type and data of a developer key: the same key with another comment is the same key. */
const keyWithoutComment = (key: string) => key.split(" ").slice(0, 2).join(" ");

const repoSchema = z.strictObject({
  url: z
    .string()
    .regex(
      REPO_URL_PATTERN,
      "Enter the repository's https:// address (for example https://github.com/acme/api.git), without a password or token.",
    ),
  access: z.enum(["read", "write"]),
});

const mountSchema = z.strictObject({
  path: z
    .string()
    .regex(
      MOUNT_PATH_PATTERN,
      "Enter a folder under /data/ (for example /data/fixtures) using letters, digits and . _ - only.",
    ),
  access: z.enum(["read-only", "read-write"]),
});

const gatewayModelSchema = z.strictObject({
  /** The name Codex and the pods use. */
  alias: aliasSchema,
  /** The name the provider knows the model by. */
  model: z
    .string()
    .regex(
      PROVIDER_MODEL_PATTERN,
      "Enter the model as the provider names it, for example Qwen/Qwen3-Coder-480B-A35B-Instruct.",
    ),
});

/**
 * The model gateway of an installation (#186, ADR 11): where the open model is served and which
 * models the pods may ask for. Optional: without it no pod gets a gateway, and everything works as
 * it did before. The first model is the one Codex is pointed at.
 */
const gatewaySchema = z.strictObject({
  baseUrl: z
    .string()
    .regex(
      GATEWAY_BASE_URL_PATTERN,
      "Enter the provider's https:// address, for example https://api.together.xyz/v1.",
    ),
  models: z
    .array(gatewayModelSchema)
    .min(1, "Add at least one model.")
    .max(MAX_GATEWAY_MODELS, `Add at most ${MAX_GATEWAY_MODELS} models.`)
    .refine((models) => distinct(models, (model) => model.alias), "A model name is used twice."),
});

export const MAX_BUDGET_USD = 100000;
export const BUDGET_PERIODS = ["day", "week", "month"] as const;

/** A role's spend limit (#189): what each of its pods may spend on the gateway per period. */
const budgetSchema = z.strictObject({
  usd: z
    .number("Enter the budget in dollars.")
    .gt(0, "Enter a budget of more than 0 dollars.")
    .max(MAX_BUDGET_USD, `Enter at most ${MAX_BUDGET_USD} dollars.`)
    .refine((usd) => Math.abs(usd * 100 - Math.round(usd * 100)) < 1e-6, "Use whole cents."),
  period: z.enum(BUDGET_PERIODS, "Choose day, week or month."),
});

export const MIN_MEMORY_MI = 1024;
export const MAX_MEMORY_MI = 64 * 1024;
/** A pod's memory limit when its role sets none (RESOURCES in agent/pods.py). */
export const DEFAULT_MEMORY_MI = 4 * 1024;
// A whole number of Mi or Gi, none of the other forms Kubernetes accepts (4G, 1.5Gi, bytes): one form to read.
const MEMORY_PATTERN = /^([1-9][0-9]{0,5})(Mi|Gi)$/;

/** A memory quantity in mebibytes, or null when it is not in the restricted form. */
export const memoryInMi = (memory: string): number | null => {
  const match = MEMORY_PATTERN.exec(memory);
  return match ? Number(match[1]) * (match[2] === "Gi" ? 1024 : 1) : null;
};

/**
 * What a role's pods may use (#225). Memory only: the container's limit, 4Gi without it. The
 * request stays low for every pod, so a busy machine can be overcommitted (pod/README.md).
 */
const resourcesSchema = z.strictObject({
  memory: z.string("Enter the memory, for example 8Gi.").refine(
    (memory) => {
      const mi = memoryInMi(memory);
      return mi !== null && mi >= MIN_MEMORY_MI && mi <= MAX_MEMORY_MI;
    },
    `Enter a whole number of Mi or Gi, from ${MIN_MEMORY_MI / 1024}Gi to ${MAX_MEMORY_MI / 1024}Gi (for example 8Gi).`,
  ),
});

/**
 * Which tools of one MCP server a role's pods may use (#348, ADR 21). Every tool is allowed or
 * blocked by `default`, but for the ones in `except`, which are the opposite: `allow` with the
 * tools to block, or `block` with the tools to allow. A tool the service adds later follows the
 * default. The MCP relay applies it; it narrows what the developer's own token allows, never widens it.
 */
const mcpToolRuleSchema = z.strictObject({
  default: z.enum(["allow", "block"], "Choose whether tools are allowed or blocked by default."),
  except: z
    .array(z.string().regex(MCP_TOOL_NAME_PATTERN, "Enter a tool's name as the service gives it."))
    .max(MAX_MCP_TOOL_EXCEPTIONS, `List at most ${MAX_MCP_TOOL_EXCEPTIONS} tools.`)
    .refine((tools) => distinct(tools), "A tool is listed twice.")
    .optional(),
});

const roleSchema = z.strictObject({
  alias: aliasSchema,
  repos: z
    .array(repoSchema)
    .refine((repos) => distinct(repos, (repo) => repo.url), "The role lists a repository twice."),
  tools: uniqueAliases("Tools"),
  egressHosts: z
    .array(hostnameSchema)
    .refine((hosts) => distinct(hosts), "A hostname is listed twice."),
  mounts: z
    .array(mountSchema)
    .refine((mounts) => distinct(mounts, (mount) => mount.path), "The role lists a mount twice."),
  runtime: z.enum(["standard", "gvisor"]).optional(),
  allowedModels: uniqueAliases("Allowed models").optional(),
  budget: budgetSchema.optional(),
  resources: resourcesSchema.optional(),
  /**
   * The MCP servers the role's pods reach through the MCP relay (#347, ADR 20), by their name in
   * the tool catalog. Never an address or a token: each developer gives their own token through a
   * connect link, sealed in their browser.
   */
  mcpServers: z
    .array(z.string().regex(MCP_SERVER_NAME_PATTERN, "Choose an MCP server of the catalog."))
    .refine((servers) => distinct(servers), "An MCP server is listed twice.")
    .optional(),
  /**
   * Per MCP server of the role, which of its tools the pods may use (#348, ADR 21). A server
   * without a rule has every tool allowed. Only for a server `mcpServers` names (checked below).
   */
  mcpTools: z.record(z.string(), mcpToolRuleSchema).optional(),
});

const developerKeySchema = z
  .string()
  .regex(
    DEVELOPER_KEY_PATTERN,
    "Paste one OpenSSH public key line, such as the content of ~/.ssh/id_ed25519.pub.",
  );

const podSchema = z.strictObject({
  id: z
    .string()
    .regex(
      POD_ID_PATTERN,
      "Use 1 to 40 lowercase letters, digits and dashes, starting with a letter.",
    ),
  role: z.string(),
  owner: z.string().regex(OWNER_PATTERN, "Enter a name of 1 to 100 characters."),
  developerKeys: z
    .array(developerKeySchema)
    .min(1, "Add the developer's public key.")
    .max(MAX_DEVELOPER_KEYS, `Add at most ${MAX_DEVELOPER_KEYS} keys.`)
    .refine((keys) => distinct(keys, keyWithoutComment), "The same key is listed twice."),
  tools: uniqueAliases("Tools").optional(),
  state: z.enum(["running", "stopped"]),
});

export const MAX_PREVIEWS_RUNNING = 20;
export const MAX_PREVIEW_TTL_DAYS = 30;
export const MAX_PREVIEW_REPOS = 50;
/** The longest previews domain: each preview's hostname is one label under it. */
export const MAX_PREVIEW_DOMAIN_LENGTH = 200;

const previewRepoSchema = z.strictObject({
  // One of the role's repositories: the git relay only serves a role's own (checked below).
  url: z.string().regex(REPO_URL_PATTERN, "Choose one of the role's repositories."),
  role: z.string(),
});

/**
 * Previews of pull requests (#234, docs/specs/previews.md): the domain kept for them, how many may
 * run at once, how many days without a push they last, and the role each repository's previews run
 * under. Optional: without it no preview runs.
 */
const previewsSchema = z.strictObject({
  domain: z
    .string()
    .max(MAX_PREVIEW_DOMAIN_LENGTH, `Use at most ${MAX_PREVIEW_DOMAIN_LENGTH} characters.`)
    .regex(
      HOSTNAME_PATTERN,
      "Enter a domain such as acme-previews.com: lowercase, no *, no https://.",
    ),
  maxRunning: z
    .number("Enter a number of previews.")
    .int("Enter a whole number of previews.")
    .min(1, "Allow at least 1 preview.")
    .max(MAX_PREVIEWS_RUNNING, `Allow at most ${MAX_PREVIEWS_RUNNING} previews.`),
  ttlDays: z
    .number("Enter a number of days.")
    .int("Enter a whole number of days.")
    .min(1, "Enter at least 1 day.")
    .max(MAX_PREVIEW_TTL_DAYS, `Enter at most ${MAX_PREVIEW_TTL_DAYS} days.`),
  repos: z
    .array(previewRepoSchema)
    .max(MAX_PREVIEW_REPOS, `Add at most ${MAX_PREVIEW_REPOS} repositories.`)
    .refine((repos) => distinct(repos, (repo) => repo.url), "A repository is listed twice."),
});

// Application secrets (ADR 17 §6): only their public part is here, never a value. The name is the
// environment variable the pods get, the placeholder what that variable holds (§5).
export const APPLICATION_SECRET_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
export const PLACEHOLDER_PATTERN = /^podded_placeholder_[a-z2-7]{32}$/;
// A secret never replaces a variable Podded sets in pods, compared ignoring case
// (contract/README.md): the egress proxy's (ADR 6), the trust bundle's (ADR 17 §3), the git relay's
// and the model gateway's, those pod/base/entrypoint.sh gives SSH sessions, and the shell's own.
// PODDED_ is kept for Podded.
export const RESERVED_SECRET_NAMES: ReadonlySet<string> = new Set([
  "HTTPS_PROXY",
  "HTTP_PROXY",
  "NO_PROXY",
  "NODE_USE_ENV_PROXY",
  "EGRESS_PROXY_TOKEN",
  "SSL_CERT_FILE",
  "NODE_EXTRA_CA_CERTS",
  "REQUESTS_CA_BUNDLE",
  "PIP_CERT",
  "GIT_SSL_CAINFO",
  "CURL_CA_BUNDLE",
  "GIT_RELAY_TOKEN",
  "CODEX_HOME",
  "OPENCODE_CONFIG",
  "OPENCODE_DISABLE_MODELS_FETCH",
  "DISABLE_AUTOUPDATER",
  "OPENCODE_DISABLE_AUTOUPDATE",
  "GOTOOLCHAIN",
  "NPM_CONFIG_PREFIX",
  "MISE_AUTO_INSTALL",
  "PATH",
  "HOME",
  "USER",
  "SHELL",
  "TERM",
]);
const RESERVED_SECRET_PREFIX = "PODDED_";
export const MAX_BOUND_HOSTS = 10;
export const MAX_APPLICATION_SECRETS = 50;

/** The bound hosts a role does not allow: a role receiving the secret must allow all of them. */
export const boundHostsNotAllowed = (
  boundHosts: readonly string[],
  egressHosts: readonly string[],
): string[] => boundHosts.filter((host) => !egressHosts.includes(host));

/**
 * The public part of an application secret (#303, ADR 17): its name, its placeholder, the hosts its
 * value may be sent to and the roles whose pods get it. The value is sealed in the browser and never
 * part of the settings.
 */
const applicationSecretSchema = z.strictObject({
  name: z
    .string()
    .regex(
      APPLICATION_SECRET_NAME_PATTERN,
      "Use the environment variable's name, for example STRIPE_KEY: letters, digits and _, not starting with a digit, at most 64 characters.",
    )
    .refine(
      (name) => !RESERVED_SECRET_NAMES.has(name.toUpperCase()),
      "Podded sets this variable in pods itself: choose another name.",
    )
    .refine(
      (name) => !name.toUpperCase().startsWith(RESERVED_SECRET_PREFIX),
      `Names starting with ${RESERVED_SECRET_PREFIX} are Podded's: choose another name.`,
    ),
  placeholder: z
    .string()
    .regex(
      PLACEHOLDER_PATTERN,
      "A placeholder is podded_placeholder_ and 32 characters of a-z and 2-7.",
    ),
  boundHosts: z
    .array(hostnameSchema)
    .min(1, "Bind the secret to at least one host.")
    .max(MAX_BOUND_HOSTS, `Bind the secret to at most ${MAX_BOUND_HOSTS} hosts.`)
    .refine((hosts) => distinct(hosts), "A hostname is listed twice."),
  roles: uniqueAliases("Roles"),
});

/** Contract 1 in workspace mode: the roles, and the pods created from them. */
export const workspaceSettingsSchema = z
  .strictObject({
    roles: z.array(roleSchema).min(1, "Add at least one role."),
    pods: z.array(podSchema),
    gateway: gatewaySchema.optional(),
    previews: previewsSchema.optional(),
    applicationSecrets: z
      .array(applicationSecretSchema)
      .max(MAX_APPLICATION_SECRETS, `Add at most ${MAX_APPLICATION_SECRETS} application secrets.`)
      .optional(),
  })
  .superRefine((settings, ctx) => {
    const roleAliases = new Set<string>();
    settings.roles.forEach((role, index) => {
      if (roleAliases.has(role.alias)) {
        ctx.addIssue({
          code: "custom",
          path: ["roles", index, "alias"],
          message: `The role alias "${role.alias}" is used more than once.`,
        });
      }
      roleAliases.add(role.alias);
      // A rule for the tools of a server the role does not name would apply to nothing.
      for (const server of Object.keys(role.mcpTools ?? {})) {
        if (!role.mcpServers?.includes(server)) {
          ctx.addIssue({
            code: "custom",
            path: ["roles", index, "mcpTools", server],
            message: `"${server}" is not one of the role's MCP servers.`,
          });
        }
      }
      // With a gateway, a role can only allow models the gateway offers (#189). Without one the
      // list is ignored, as before.
      if (settings.gateway) {
        const offered = new Set(settings.gateway.models.map((model) => model.alias));
        role.allowedModels?.forEach((model, modelIndex) => {
          if (!offered.has(model)) {
            ctx.addIssue({
              code: "custom",
              path: ["roles", index, "allowedModels", modelIndex],
              message: `The gateway does not offer "${model}".`,
            });
          }
        });
      }
    });

    const podIds = new Set<string>();
    settings.pods.forEach((pod, index) => {
      if (podIds.has(pod.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["pods", index, "id"],
          message: `The pod id "${pod.id}" is used more than once.`,
        });
      }
      podIds.add(pod.id);
      if (!roleAliases.has(pod.role)) {
        ctx.addIssue({
          code: "custom",
          path: ["pods", index, "role"],
          message: `The role "${pod.role}" does not exist.`,
        });
      }
    });

    // A preview clones through the git relay, which serves a role's own repositories only.
    settings.previews?.repos.forEach((repo, index) => {
      const role = settings.roles.find((candidate) => candidate.alias === repo.role);
      if (!role) {
        ctx.addIssue({
          code: "custom",
          path: ["previews", "repos", index, "role"],
          message: `The role "${repo.role}" does not exist.`,
        });
      } else if (!role.repos.some((roleRepo) => roleRepo.url === repo.url)) {
        ctx.addIssue({
          code: "custom",
          path: ["previews", "repos", index, "url"],
          message: `The role "${repo.role}" does not have this repository.`,
        });
      }
    });

    // Two variables whose names differ only in case would be confusing in a pod: one is a mistake.
    const secretNames = new Set<string>();
    const placeholders = new Set<string>();
    settings.applicationSecrets?.forEach((secret, index) => {
      if (secretNames.has(secret.name.toUpperCase())) {
        ctx.addIssue({
          code: "custom",
          path: ["applicationSecrets", index, "name"],
          message: `The name ${secret.name} is used more than once (case does not count).`,
        });
      }
      secretNames.add(secret.name.toUpperCase());
      if (placeholders.has(secret.placeholder)) {
        ctx.addIssue({
          code: "custom",
          path: ["applicationSecrets", index, "placeholder"],
          message: `The placeholder of ${secret.name} is used by another secret.`,
        });
      }
      placeholders.add(secret.placeholder);
    });

    // Binding a secret never widens what a role may reach (ADR 17 §6): each bound host must
    // already be one of each receiving role's allowed hosts.
    settings.applicationSecrets?.forEach((secret, index) => {
      secret.roles.forEach((alias, roleIndex) => {
        const role = settings.roles.find((candidate) => candidate.alias === alias);
        const missing = role ? boundHostsNotAllowed(secret.boundHosts, role.egressHosts) : [];
        if (!role || missing.length > 0) {
          ctx.addIssue({
            code: "custom",
            path: ["applicationSecrets", index, "roles", roleIndex],
            message: role
              ? `The role "${alias}" receives ${secret.name} but does not allow ${missing.join(", ")}.`
              : `The role "${alias}" does not exist.`,
          });
        }
      });
    });
  });

export type WorkspaceSettings = z.infer<typeof workspaceSettingsSchema>;
export type Role = WorkspaceSettings["roles"][number];
/** A role's rule for the tools of one of its MCP servers (#348, ADR 21). */
export type McpToolRule = NonNullable<Role["mcpTools"]>[string];
export type McpToolSetting = McpToolRule["default"];
export type Gateway = NonNullable<WorkspaceSettings["gateway"]>;
export type GatewayModel = Gateway["models"][number];
export type Pod = WorkspaceSettings["pods"][number];
export type Previews = NonNullable<WorkspaceSettings["previews"]>;
export type PreviewRepo = Previews["repos"][number];
export type ApplicationSecret = NonNullable<WorkspaceSettings["applicationSecrets"]>[number];
