import { z } from "zod";

import { parseChatAddress } from "@/lib/chat-address";

import { aliasSchema, settingsSchema } from "./settings";
import {
  APPLICATION_SECRET_NAME_PATTERN,
  HOSTNAME_PATTERN,
  MAX_BOUND_HOSTS,
  MAX_PREVIEWS_RUNNING,
  MCP_SERVER_NAME_PATTERN,
  POD_ID_PATTERN,
  REPO_URL_PATTERN,
  workspaceSettingsSchema,
} from "./workspace";

// Contract 2: the machine-facing API. Every schema is strict, so a field that is not listed here
// (for example anything carrying client content) is rejected instead of silently stored.

/** Versions and short labels sent by the agent. Bounded so they cannot be used to smuggle content. */
const versionLabelSchema = z
  .string()
  .min(1, "Enter a version.")
  .max(50, "Use at most 50 characters.");
const shortTextSchema = z.string().max(200, "Use at most 200 characters.");

/** Tokens and keys are random strings well under this length; the cap keeps unauthenticated input small. */
const MAX_SECRET_LENGTH = 200;

const settingsVersionSchema = z
  .number()
  .int("The version must be a whole number.")
  .min(1, "The version must be 1 or higher.")
  // The database column is a 32-bit integer: a larger number would fail there, as our error.
  .max(2147483647, "The version is too large.");

export const ENROLLMENT_TOKEN_PREFIX = "enr_";
export const AGENT_KEY_PREFIX = "agk_";

// ---------------------------------------------------------------- POST /api/agent/enroll

export const enrollRequestSchema = z.strictObject({
  token: z
    .string()
    .max(MAX_SECRET_LENGTH, "The token is too long.")
    .startsWith(ENROLLMENT_TOKEN_PREFIX, `The token must start with "${ENROLLMENT_TOKEN_PREFIX}".`),
  agent_version: versionLabelSchema,
  chart_version: versionLabelSchema,
});

export const enrollResponseSchema = z.strictObject({
  installation_id: z.uuid("The installation id must be a UUID."),
  agent_key: z
    .string()
    .max(MAX_SECRET_LENGTH, "The agent key is too long.")
    .startsWith(AGENT_KEY_PREFIX, `The agent key must start with "${AGENT_KEY_PREFIX}".`),
});

// ---------------------------------------------------------------- GET /api/agent/settings

/** Query string of the request: `?known_version=3`. Query values arrive as strings. */
export const settingsQuerySchema = z.strictObject({
  known_version: z
    .string()
    .regex(/^\d+$/, "known_version must be a whole number, 0 or higher.")
    .transform(Number)
    .optional(),
});

/**
 * A secret the machine needs and the settings never carry: the client's key for the model
 * gateway's provider (#186, ADR 11). Opaque on purpose — the agent writes it into a Secret without
 * reading it, so the delivery can later become client-side encryption without changing anything
 * here. Printable ASCII with no space, which every provider's key is, and which goes safely into a
 * Secret and an environment variable.
 */
export const MAX_CREDENTIAL_LENGTH = 4096;
const credentialSchema = z
  .string()
  .min(1, "Enter the value.")
  .max(MAX_CREDENTIAL_LENGTH, `Use at most ${MAX_CREDENTIAL_LENGTH} characters.`)
  .regex(/^[\x21-\x7e]+$/, "The value must be printable characters with no space.");

/** The credentials of an installation. Strict: one named field, nothing else. */
export const credentialsSchema = z.strictObject({
  gateway_provider_key: credentialSchema,
});

/**
 * The 200 response. 304, 204 and 401 have no body. `settings` are those of the installation's mode:
 * models and groups, or roles and pods in workspace mode (both strict, so never a mix of the two).
 * Secrets are never in here: they have their own answer, below.
 */
export const settingsResponseSchema = z.strictObject({
  version: settingsVersionSchema,
  settings: z.union([settingsSchema, workspaceSettingsSchema]),
});

// ---------------------------------------------------------------- GET /api/agent/credentials

/**
 * The 200 answer to GET /api/agent/credentials: the secrets this installation needs and its
 * settings cannot carry. 204 means it needs none. Frozen (#287): agents from then on ask
 * GET /api/agent/secrets instead, and nothing new is saved for this answer.
 *
 * Its own answer rather than a field of the settings, because a secret is not a setting: settings
 * are numbered versions kept for good, and a `304` on an unchanged version must never stop a key
 * the client has just replaced from reaching the machine. The agent asks on every poll and writes
 * what it gets into a Secret without reading it.
 */
export const credentialsResponseSchema = credentialsSchema;

// ---------------------------------------------------------------- GET /api/agent/secrets

/** An age X25519 recipient as `age-keygen` prints it: `age1` and 58 lowercase bech32 characters. */
export const AGE_RECIPIENT_PATTERN = /^age1[02-9ac-hj-np-z]{58}$/;
/**
 * What a person compares (ADR 16): the first 32 hex characters of the SHA-256 of the recipient's
 * text, in 8 groups of 4.
 */
export const MACHINE_KEY_FINGERPRINT_PATTERN = /^[0-9a-f]{4}(?: [0-9a-f]{4}){7}$/;

/**
 * A secret's kind: a lowercase word. Today `provider_key`, `application_secret` and `mcp_token`; an
 * agent ignores kinds it does not know.
 */
export const SECRET_KIND_PATTERN = /^[a-z][a-z0-9_]{0,31}$/;
/** Tells two secrets of one kind apart (the provider key's is `gateway`). */
export const SECRET_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
/** The model gateway's provider key: its kind and name (there is one per installation). */
export const PROVIDER_KEY_KIND = "provider_key";
export const PROVIDER_KEY_NAME = "gateway";
/** An application secret (#301, ADR 17): named as the environment variable the pods get. */
export const APPLICATION_SECRET_KIND = "application_secret";
/**
 * A developer's own token for an MCP server of the tool catalog, for one pod (#347, ADR 20). Its
 * name is the server's, `_`, and the pod's id: neither holds an underscore, so it is cut in one
 * place, and the pod is sealed with the value. Its destination is the server's host.
 */
export const MCP_TOKEN_KIND = "mcp_token";
export const MCP_TOKEN_NAME_PATTERN =
  /^([a-z][a-z0-9-]{0,22})_([a-z](?:[a-z0-9-]{0,38}[a-z0-9])?)$/;
/** The name of the token of the pod `podId` for the MCP server `server`. */
export const mcpTokenName = (server: string, podId: string) => `${server}_${podId}`;
/** The server and the pod an MCP token's name is for, or null when it is not such a name. */
export const parseMcpTokenName = (name: string): { server: string; podId: string } | null => {
  const match = MCP_TOKEN_NAME_PATTERN.exec(name);
  return match ? { server: match[1], podId: match[2] } : null;
};
/**
 * Where a sealed value may be sent: a lowercase host, as the host part of a gateway's baseUrl (at
 * least one dot, no scheme, port or path).
 */
export const DESTINATION_PATTERN =
  /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;
/**
 * age's ASCII armor: base64 lines of 64 characters, the last one 4 to 64 (padded), between the two
 * marker lines, each line ending with a newline.
 */
export const SEALED_CIPHERTEXT_PATTERN =
  /^-----BEGIN AGE ENCRYPTED FILE-----\n(?:[A-Za-z0-9+/]{64}\n)*(?:[A-Za-z0-9+/]{4}){0,15}(?:[A-Za-z0-9+/]{4}|[A-Za-z0-9+/]{3}=|[A-Za-z0-9+/]{2}==)\n-----END AGE ENCRYPTED FILE-----\n$/;
export const MAX_SEALED_CIPHERTEXT_LENGTH = 16384;
/**
 * More secrets than one installation has: a bound on the answer and the report. 100 before MCP
 * tokens (#347), which are one per pod and server: an agent from before them refuses a longer
 * answer and keeps what it has, and it cannot apply a role's `mcpServers` either.
 */
export const MAX_SECRETS = 1000;
const LOWERCASE_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const secretKindSchema = z
  .string()
  .regex(SECRET_KIND_PATTERN, "The kind must be a lowercase word.");
const secretNameSchema = z
  .string()
  .regex(SECRET_NAME_PATTERN, "The name must be a letter or _, then letters, digits, _ or -.");
const lowercaseUuidSchema = z
  .string()
  .regex(LOWERCASE_UUID_PATTERN, "The installation must be a lowercase UUID.");

/** The version of a sealed secret, chosen by the browser before sealing: the stored one plus one. */
export const secretVersionSchema = settingsVersionSchema;

/**
 * Where an application secret's value may be sent, as it is sealed (ADR 17 §7): its bound hosts, by
 * the `egressHosts` rule, sorted, none twice.
 */
export const sealedBoundHostsSchema = z
  .array(z.string().regex(HOSTNAME_PATTERN, "A bound host must be an exact, lowercase hostname."))
  .min(1, "Bind the secret to at least one host.")
  .max(MAX_BOUND_HOSTS, `Bind the secret to at most ${MAX_BOUND_HOSTS} hosts.`)
  .refine(
    (hosts) => hosts.every((host, index) => index === 0 || hosts[index - 1] < host),
    "The bound hosts must be sorted, none twice.",
  );

/**
 * What the browser seals to the machine key (#287, ADR 16), and the machine opens. Strict: what the
 * agent reads is exactly this. Nobody but the browser and the machine ever sees it. The destination
 * is one host for the provider key, and the list of bound hosts for an application secret, whose name
 * is an environment variable's (#301, ADR 17 §7). An MCP token's is its server's host, and its name
 * its server and its pod (#347, ADR 20).
 */
export const sealedEnvelopeSchema = z
  .strictObject({
    v: z.literal(1),
    installation: lowercaseUuidSchema,
    kind: secretKindSchema,
    name: secretNameSchema,
    destination: z.union([
      z
        .string()
        .regex(DESTINATION_PATTERN, "The destination must be a lowercase host, with no port."),
      sealedBoundHostsSchema,
    ]),
    value: credentialSchema,
    version: secretVersionSchema,
  })
  .superRefine((envelope, ctx) => {
    const application = envelope.kind === APPLICATION_SECRET_KIND;
    if (application !== Array.isArray(envelope.destination)) {
      ctx.addIssue({
        code: "custom",
        path: ["destination"],
        message: application
          ? "An application secret's destination is the list of its bound hosts."
          : "The destination must be a lowercase host, with no port.",
      });
    }
    if (application && !APPLICATION_SECRET_NAME_PATTERN.test(envelope.name)) {
      ctx.addIssue({
        code: "custom",
        path: ["name"],
        message:
          "An application secret is named as an environment variable: letters, digits and _.",
      });
    }
    if (envelope.kind === MCP_TOKEN_KIND) {
      if (!MCP_TOKEN_NAME_PATTERN.test(envelope.name)) {
        ctx.addIssue({
          code: "custom",
          path: ["name"],
          message: "An MCP token is named after its server and its pod: linear_alice-backend.",
        });
      }
      if (
        typeof envelope.destination === "string" &&
        !HOSTNAME_PATTERN.test(envelope.destination)
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["destination"],
          message: "An MCP token's destination is its server's host, never an IP address.",
        });
      }
    }
  });

/** One sealed secret as the machine collects it: what it is, the key it is sealed to, and the box. */
export const sealedSecretSchema = z.strictObject({
  kind: secretKindSchema,
  name: secretNameSchema,
  fingerprint: z
    .string()
    .regex(
      MACHINE_KEY_FINGERPRINT_PATTERN,
      "The fingerprint must be 8 groups of 4 lowercase hex characters.",
    ),
  ciphertext: z
    .string()
    .max(
      MAX_SEALED_CIPHERTEXT_LENGTH,
      `The ciphertext must be at most ${MAX_SEALED_CIPHERTEXT_LENGTH} characters.`,
    )
    .regex(SEALED_CIPHERTEXT_PATTERN, "The ciphertext must be age's ASCII armor."),
});

/**
 * The 200 answer to GET /api/agent/secrets (#287): the installation the agent key belongs to, and
 * its sealed secrets. May be empty, and only a list that no longer has a secret removes it: the agent
 * treats a 404, a 500 or an answer it cannot read as "keep what you have".
 */
export const secretsResponseSchema = z.strictObject({
  installation_id: lowercaseUuidSchema,
  secrets: z
    .array(sealedSecretSchema)
    .max(MAX_SECRETS, `Send at most ${MAX_SECRETS} secrets.`)
    .refine(
      (secrets) =>
        new Set(secrets.map((secret) => `${secret.kind}/${secret.name}`)).size === secrets.length,
      "A secret is listed twice.",
    ),
});

// ---------------------------------------------------------------- GET /api/agent/release

/** A release version as the package is named: `private-ai-<version>.tar.gz`, no leading "v". */
export const RELEASE_VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?$/;
/** A sha256 digest as `sha256sum` prints it. */
export const RELEASE_SHA256_PATTERN = /^[0-9a-f]{64}$/;
/** https only, and only characters that cannot turn the address into something else. */
const RELEASE_URL_PATTERN = /^https:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?(?:\/[A-Za-z0-9._~/-]*)?$/;

/**
 * The 200 answer to GET /api/agent/release: the release this installation was told to run, where to
 * fetch it and what it must hash to. 204 means no release was chosen for it.
 *
 * Every field goes into a root install on a client machine, so each is checked strictly here and
 * again by the agent. The agent refuses to run anything whose sha256 does not match.
 */
export const releaseResponseSchema = z.strictObject({
  version: z.string().regex(RELEASE_VERSION_PATTERN, "The release version is not a version."),
  sha256: z
    .string()
    .regex(RELEASE_SHA256_PATTERN, "The checksum must be 64 lowercase hex characters."),
  url: z.string().regex(RELEASE_URL_PATTERN, "The download address must be an https:// address."),
});

// ---------------------------------------------------------------- GET /api/agent/previews

/**
 * A preview's id, made by the dashboard: `pv` and 10 of `a-z0-9`. Its proxy and relay identity is
 * `pv.<id>`, with a dot no pod id can have, so a preview is never mistaken for a pod.
 */
export const PREVIEW_ID_PATTERN = /^pv[a-z0-9]{10}$/;
/** A commit as git names it in full. */
const COMMIT_SHA_PATTERN = /^[0-9a-f]{40}$/;
/** Pull request numbers and generations: a bound well above anything real. */
const MAX_PREVIEW_NUMBER = 1_000_000_000;

const previewNumberSchema = z.number().int().min(1).max(MAX_PREVIEW_NUMBER);

export const wantedPreviewSchema = z.strictObject({
  id: z.string().regex(PREVIEW_ID_PATTERN, "The preview id is not a valid preview id."),
  // A repository of a role, in the Contract 1 format.
  repo: z.string().regex(REPO_URL_PATTERN, "The repository is not a valid repository address."),
  pr: previewNumberSchema,
  sha: z.string().regex(COMMIT_SHA_PATTERN, "The commit must be 40 lowercase hex characters."),
  // Raised by a push or a rebuild: a status for an older generation never counts for a newer one.
  generation: previewNumberSchema,
  // One label under the settings' previews.domain.
  hostname: z.string().regex(HOSTNAME_PATTERN, "The hostname must be a lowercase hostname."),
});

/**
 * The 200 answer to GET /api/agent/previews (#234): the previews this installation should run now,
 * at most the settings' maxRunning. May be empty, and only an empty list removes them: the agent
 * treats a 404, a 500 or an answer it cannot read as "keep what runs" (unknown is not none).
 */
export const previewsResponseSchema = z.strictObject({
  previews: z
    .array(wantedPreviewSchema)
    .max(MAX_PREVIEWS_RUNNING, `Send at most ${MAX_PREVIEWS_RUNNING} previews.`)
    .refine(
      (previews) => new Set(previews.map((preview) => preview.id)).size === previews.length,
      "A preview is listed twice.",
    )
    .refine(
      (previews) => new Set(previews.map((preview) => preview.hostname)).size === previews.length,
      "A hostname is used twice.",
    ),
});

// ---------------------------------------------------------------- POST /api/agent/status

export const statusStateSchema = z.enum(["applying", "ok", "error"]);
export const checkResultSchema = z.enum(["pass", "fail", "skip"]);

export const MAX_SELFCHECK_CHECKS = 50;

const checkSchema = z.strictObject({
  name: shortTextSchema.min(1, "Enter a check name."),
  result: checkResultSchema,
});

const selfcheckSchema = z.strictObject({
  passed: z.number().int().min(0),
  failed: z.number().int().min(0),
  skipped: z.number().int().min(0),
  lockdown_enabled: z.boolean(),
  checks: z
    .array(checkSchema)
    .max(MAX_SELFCHECK_CHECKS, `Send at most ${MAX_SELFCHECK_CHECKS} checks.`),
});

/**
 * Facts about the machine, never client content: whole numbers within sane limits, no free text.
 * The dashboard uses them to say which models fit. Memory and disk are in megabytes. A machine
 * without a GPU reports `gpu_count: 0` and `gpu_memory_mb: 0`.
 */
export const hardwareSchema = z
  .strictObject({
    ram_mb: z.number().int().min(1).max(16_777_216),
    disk_free_mb: z.number().int().min(0).max(1_073_741_824),
    cpu_cores: z.number().int().min(1).max(4096),
    gpu_count: z.number().int().min(0).max(64),
    // Total memory over all GPUs.
    gpu_memory_mb: z.number().int().min(0).max(16_777_216),
  })
  .superRefine((hardware, ctx) => {
    if (hardware.gpu_count === 0 && hardware.gpu_memory_mb !== 0) {
      ctx.addIssue({
        code: "custom",
        path: ["gpu_memory_mb"],
        message: "The GPU memory must be 0 when there is no GPU.",
      });
    }
  });

/**
 * Where the chat app can be reached from the machine's network, for the dashboard's Open chat
 * button: an http:// or https:// address of at most 200 characters, with no spaces and no login in
 * it. Shape only: the dashboard decides separately whether it is a host it will link to.
 */
export const chatUrlSchema = z.string().refine((value) => {
  const parsed = parseChatAddress(value);
  return parsed.ok && parsed.address === value;
}, "The chat address must be an http:// or https:// address of at most 200 characters.");

/**
 * What the installation runs, set when it was installed (`install.sh --mode`): the chat app with its
 * models, or developers' pods.
 */
export const installationModeSchema = z.enum(["chat", "workspaces"]);

/** How one pod is (workspace mode): the agent reads it from Kubernetes on every poll. */
export const podStateSchema = z.enum(["creating", "ready", "failed", "stopped"]);

/** The most pods a report may carry: well above what one machine can run. */
export const MAX_REPORTED_PODS = 500;

/**
 * The machine's address for SSH: an IPv4 address or a lowercase hostname. Never a user, a port or
 * anything starting with a dash, since the dashboard puts it in an `ssh` command line.
 */
const SSH_HOST_PATTERN =
  /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
/** An SSH host key fingerprint as `ssh` prints it: SHA256, base64 without padding. */
const SSH_FINGERPRINT_PATTERN = /^SHA256:[A-Za-z0-9+/]{43}$/;

/** How to reach a pod over SSH (ADR 7): its node port on the machine, and its host key's fingerprint. */
export const podSshSchema = z.strictObject({
  host: z.string().regex(SSH_HOST_PATTERN, "The SSH host must be an IPv4 address or a hostname."),
  port: z.number().int().min(1).max(65535),
  fingerprint: z
    .string()
    .regex(SSH_FINGERPRINT_PATTERN, "The fingerprint must be SHA256: and 43 base64 characters."),
});

/** A tool's name as the agent actions collector keeps it (pod/agent-actions/collector.py). */
const ACTION_TOOL_PATTERN = /^[A-Za-z0-9_.:-]{1,128}$/;
/** A UTC time to the second, as the agent reports it. */
const UTC_SECOND_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

/**
 * What a pod's AI agent did over the last 7 days (#316): how many tool calls it reported, and the time and
 * tool of the last one. Never a command line or a path: those stay in the machine's audit log.
 */
export const podActionsSchema = z.strictObject({
  count: z.number().int().min(1).max(1e12),
  last: z.string().regex(UTC_SECOND_PATTERN, "The time must be a UTC time to the second."),
  // Null when the agent named no tool the collector could keep.
  tool: z.string().regex(ACTION_TOOL_PATTERN, "The tool must be a tool's name.").nullable(),
});

/**
 * The calls a pod's AI agent made through the MCP relay over the last 7 days (#349): how many, how many of
 * them its role's rule blocked, and the time, server and tool of the last one. Never a call's arguments or
 * its result: the relay records neither.
 */
export const podMcpCallsSchema = z
  .strictObject({
    count: z.number().int().min(1).max(1e12),
    blocked: z.number().int().min(0),
    last: z.string().regex(UTC_SECOND_PATTERN, "The time must be a UTC time to the second."),
    server: z.string().regex(MCP_SERVER_NAME_PATTERN, "The server must be an MCP server's name."),
    // Null when what the agent asked for was not a tool's name.
    tool: z.string().regex(ACTION_TOOL_PATTERN, "The tool must be a tool's name.").nullable(),
  })
  .refine((calls) => calls.blocked <= calls.count, {
    path: ["blocked"],
    message: "The blocked calls are among the calls.",
  });

export const podStatusSchema = z
  .strictObject({
    // Same format as a pod id in the workspace settings (Contract 1).
    id: z.string().regex(POD_ID_PATTERN, "The pod id is not a valid pod id."),
    state: podStateSchema,
    // A short fixed sentence chosen by the agent, only when the pod failed.
    reason: shortTextSchema.min(1, "Enter a reason.").nullable(),
    // Null until the machine knows the pod's port and host key, or has no address to give. Optional:
    // an agent from before SSH access does not send it.
    ssh: podSshSchema.nullable().optional(),
    // True only while the pod's role has a spend limit on the model gateway and the pod has reached
    // it (#189). Optional: absent means no limit, or not reached.
    budget_reached: z.boolean().optional(),
    // The agent actions of the last 7 days (#316). Optional: absent means none, or an agent from
    // before agent actions.
    actions: podActionsSchema.optional(),
    // The calls through the MCP relay of the last 7 days (#349). Optional: absent means none, or an
    // agent from before they were counted.
    mcp: podMcpCallsSchema.optional(),
  })
  .superRefine((pod, ctx) => {
    if ((pod.state === "failed") !== (pod.reason !== null)) {
      ctx.addIssue({
        code: "custom",
        path: ["reason"],
        message: "A reason is required when the pod failed, and only then.",
      });
    }
  });

/** The most repositories a report may carry. */
export const MAX_REPORTED_REPOS = 500;

/** The longest public key line a report may carry. */
const MAX_PUBLIC_KEY_LENGTH = 1000;
/** The states of the host's answer to the repository's deploy key. */
export const REPO_ACCESS_STATES = ["none", "unauthorized", "ok", "unreachable"] as const;

/**
 * A repository of the roles and its deploy key on the machine (ADR 8): whether there is one, its
 * public half, and whether the host accepts it. The private half never leaves the machine.
 */
export const repoStatusSchema = z.strictObject({
  // Same format as a repository of a role (Contract 1).
  url: z.string().regex(REPO_URL_PATTERN, "The repository is not a valid repository address."),
  key_present: z.boolean(),
  // Optional, so an agent and a dashboard on different versions keep working (#196, ADR 8): the
  // public half of the deploy key, and whether the host accepts it.
  public_key: z.string().min(1).max(MAX_PUBLIC_KEY_LENGTH).optional(),
  access: z.enum(REPO_ACCESS_STATES).optional(),
});

/**
 * The public half of the machine's own age key pair (#286, ADR 16), which secrets entered in the
 * dashboard will be sealed to. The private half never leaves the machine. Shape only: that the
 * fingerprint is the recipient's is checked by the server, which has SHA-256 at hand.
 */
export const machineKeySchema = z.strictObject({
  recipient: z
    .string()
    .regex(AGE_RECIPIENT_PATTERN, "The machine key must be an age recipient (age1…)."),
  fingerprint: z
    .string()
    .regex(
      MACHINE_KEY_FINGERPRINT_PATTERN,
      "The fingerprint must be 8 groups of 4 lowercase hex characters.",
    ),
});

/**
 * What the agent did with a sealed secret (#287): the gateway has it, the settings send it elsewhere,
 * it is older than one the machine applied (or was removed), it is not sealed to this machine's key
 * (or age cannot open it), or it opened but breaks the envelope's rules. For an application secret
 * (#299, ADR 17 §7): the settings name a bound host its value was not given for (it is applied for the
 * hosts both name), or the machine has no value for it at all.
 */
export const SECRET_STATES = [
  "applied",
  "destination_changed",
  "older_version_refused",
  "cannot_be_opened",
  "invalid",
  "bound_hosts_changed",
  "value_missing",
] as const;
/** The states whose envelope the agent does not trust, so it reports no version with them. */
const UNVERSIONED_SECRET_STATES: readonly string[] = ["cannot_be_opened", "invalid"];

/**
 * A provider's error code, as its answer names it (`invalid_api_key`): an identifier, never the
 * answer's text.
 */
export const KEY_TEST_CODE_PATTERN = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;

/**
 * What the provider answered when the machine tried the key it applied (#288): it accepts it, it
 * refused it (with the answer's HTTP status and the provider's error code, never the answer's body),
 * or the machine could not reach it.
 */
export const secretTestSchema = z.discriminatedUnion("result", [
  z.strictObject({ result: z.literal("valid") }),
  z.strictObject({
    result: z.literal("refused"),
    http_status: z.number().int().min(300).max(599),
    code: z
      .string()
      .regex(KEY_TEST_CODE_PATTERN, "The code must be an identifier, not text.")
      .nullable(),
  }),
  z.strictObject({ result: z.literal("unreachable") }),
]);

/**
 * Where the value the machine uses came from (#289, ADR 16 §11): sealed in the dashboard, or set on the
 * machine with `secret set`, which wins over the dashboard's and never reaches it.
 */
export const SECRET_SOURCES = ["dashboard", "machine"] as const;
/** What a secret set on the machine can be: it has no envelope, so no version and nothing to refuse. */
const MACHINE_SECRET_STATES: readonly string[] = [
  "applied",
  "destination_changed",
  "bound_hosts_changed",
];

/** A count bound well above anything real, so a number stays exact in JSON and in the database. */
const MAX_COUNT = 1_000_000_000_000;
const countSchema = z.number().int().min(0).max(MAX_COUNT);
/** The states of a secret the broker has, whose use it counts: applied, for some bound hosts or all. */
const USED_SECRET_STATES: readonly string[] = ["applied", "bound_hosts_changed"];
/** A time as the broker gives it: UTC, to the second. */
const utcSecondSchema = z.iso.datetime({ precision: 0 });

/**
 * One pod's use of an application secret since the broker started counting (#302, ADR 17 §8): how many
 * requests it sent with the value, how many it refused for its placeholder, and when it last sent it
 * (null while it never did). Names, counts and times only, never a header, a path or a body.
 */
export const secretPodUseSchema = z
  .strictObject({
    pod: z.string().regex(POD_ID_PATTERN, "The pod id is not a valid pod id."),
    injected: countSchema,
    refused: countSchema,
    last_used: utcSecondSchema.nullable(),
  })
  .refine(
    (use) => (use.last_used === null) === (use.injected === 0),
    "A pod has a last use when, and only when, the value was sent for it.",
  );

/** Which pods used an application secret, since when the broker counts (it starts again at zero). */
export const secretUseSchema = z.strictObject({
  since: utcSecondSchema,
  pods: z
    .array(secretPodUseSchema)
    .max(MAX_REPORTED_PODS, `Send at most ${MAX_REPORTED_PODS} pods.`)
    .refine(
      (pods) => new Set(pods.map((use) => use.pod)).size === pods.length,
      "A pod is listed twice.",
    ),
});

export const secretStatusSchema = z
  .strictObject({
    kind: secretKindSchema,
    name: secretNameSchema,
    // Optional: an agent from #287 sends none, and all its secrets are the dashboard's. Null when the
    // machine has no value for it (`value_missing`): it came from nowhere.
    source: z.enum(SECRET_SOURCES).nullable().optional(),
    version: secretVersionSchema.nullable(),
    state: z.enum(SECRET_STATES),
    // Optional: only an agent from #288 on tests a value, and only one it applied.
    test: secretTestSchema.optional(),
    // Optional: only an agent from #302 on counts an application secret's use, while the broker has it.
    use: secretUseSchema.optional(),
  })
  .superRefine((secret, ctx) => {
    if (secret.state === "value_missing" || secret.source === null) {
      if (secret.state !== "value_missing" || secret.source !== null || secret.version !== null) {
        ctx.addIssue({
          code: "custom",
          path: ["source"],
          message:
            "A secret the machine has no value for (value_missing) has neither a source nor a version, and only it.",
        });
      }
    } else if (secret.source === "machine") {
      if (secret.version !== null || !MACHINE_SECRET_STATES.includes(secret.state)) {
        ctx.addIssue({
          code: "custom",
          path: ["state"],
          message:
            "A secret set on the machine has no version, and is applied, sent elsewhere (destination_changed) or bound to other hosts (bound_hosts_changed).",
        });
      }
    } else if (UNVERSIONED_SECRET_STATES.includes(secret.state) !== (secret.version === null)) {
      ctx.addIssue({
        code: "custom",
        path: ["version"],
        message:
          "The version is null when the secret cannot be opened or is invalid, and only then.",
      });
    }
    if (secret.test && secret.state !== "applied") {
      ctx.addIssue({
        code: "custom",
        path: ["test"],
        message: "Only a secret the machine applied is tested.",
      });
    }
    if (
      secret.use &&
      (secret.kind !== APPLICATION_SECRET_KIND || !USED_SECRET_STATES.includes(secret.state))
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["use"],
        message: "Only an application secret the secret broker has is counted.",
      });
    }
  });

/** The most usage entries a report may carry: 31 days of a few hundred pods on a few models. */
export const MAX_REPORTED_USAGE = 5000;

/**
 * What the model gateway's pods used on one day (#187): requests and tokens, per pod and model. Counts,
 * ids and model names only, never a prompt or a completion, and no money: the cost is worked out in
 * the dashboard from prices the client enters. `role` is null for a pod the machine no longer knows,
 * and the dashboard then keeps the role it had.
 */
export const usageEntrySchema = z.strictObject({
  day: z.iso.date("The day must be a date as YYYY-MM-DD."),
  pod: z.string().regex(POD_ID_PATTERN, "The pod id is not a valid pod id."),
  role: aliasSchema.nullable(),
  model: aliasSchema,
  requests: countSchema,
  input_tokens: countSchema,
  output_tokens: countSchema,
});

/** The most blocked hosts a report may carry: the most recent ones, over the last 7 days. */
export const MAX_REPORTED_BLOCKED = 300;

/**
 * A host the egress proxy refused a pod (#315), over the agent's rolling window of 7 days: how many
 * times, and the first and last time. A host name only (a CONNECT carries no path), never an address or
 * a port. A request for an administrator to allow it for the pod's role, or not: nothing is ever
 * allowed by the machine.
 */
export const blockedHostSchema = z
  .strictObject({
    pod: z.string().regex(POD_ID_PATTERN, "The pod id is not a valid pod id."),
    host: z.string().regex(HOSTNAME_PATTERN, "The host must be a lowercase hostname."),
    count: countSchema.min(1, "A host listed was refused at least once."),
    first: utcSecondSchema,
    last: utcSecondSchema,
  })
  .refine((blocked) => blocked.first <= blocked.last, {
    path: ["first"],
    message: "The first time cannot be after the last.",
  });

/** How one preview is: the agent reads it from Kubernetes and the preview's runner. */
export const previewStateSchema = z.enum(["starting", "running", "failed"]);

/**
 * Why a preview is not running as it should, from a fixed list: nothing from the preview's own
 * output is ever reported. `tunnel_missing` goes with a preview that runs but cannot be reached.
 */
export const PREVIEW_REASONS = [
  "no_config",
  "invalid_config",
  "clone_failed",
  "not_in_role",
  "tool_missing",
  "setup_failed",
  "start_failed",
  "healthcheck_failed",
  "out_of_memory",
  "no_capacity",
  "tunnel_missing",
  "unknown",
] as const;

/** The most setup commands a podded.yaml may list. */
export const MAX_PREVIEW_SETUP_STEPS = 20;
/** Ports a preview's application cannot take: SSH, PostgreSQL and the logs server. */
const RESERVED_PREVIEW_PORTS = [2222, 5432, 8081];

/**
 * What the agent read from the pull request's podded.yaml: the port, whether PostgreSQL runs, and
 * how many setup commands there are. Never the commands: they are the client's code.
 */
const previewConfigSchema = z.strictObject({
  port: z
    .number()
    .int()
    .min(1024)
    .max(65535)
    .refine((port) => !RESERVED_PREVIEW_PORTS.includes(port), "The port is reserved."),
  postgres: z.boolean(),
  steps: z.number().int().min(0).max(MAX_PREVIEW_SETUP_STEPS),
});

/** The most previews a report may carry. */
export const MAX_REPORTED_PREVIEWS = 50;

export const previewStatusSchema = z
  .strictObject({
    id: z.string().regex(PREVIEW_ID_PATTERN, "The preview id is not a valid preview id."),
    // The generation this state is about.
    generation: previewNumberSchema,
    state: previewStateSchema,
    reason: z.enum(PREVIEW_REASONS).nullable(),
    // Which setup command failed, from 1: only with setup_failed.
    step: z.number().int().min(1).max(MAX_PREVIEW_SETUP_STEPS).optional(),
    // Once podded.yaml was read.
    config: previewConfigSchema.optional(),
  })
  .superRefine((preview, ctx) => {
    if (preview.state === "failed" && preview.reason === null) {
      ctx.addIssue({
        code: "custom",
        path: ["reason"],
        message: "A reason is required when the preview failed.",
      });
    }
    if (preview.step !== undefined && preview.reason !== "setup_failed") {
      ctx.addIssue({
        code: "custom",
        path: ["step"],
        message: "A step goes only with setup_failed.",
      });
    }
  });

const agentErrorSchema = z.strictObject({
  code: z
    .string()
    .regex(
      /^[a-z0-9_]{1,64}$/,
      "The error code must be 1 to 64 lowercase letters, digits or underscores.",
    ),
  message: shortTextSchema,
});

export const statusRequestSchema = z
  .strictObject({
    // null until the agent has applied a version (for example before any settings are saved).
    applied_version: settingsVersionSchema.nullable(),
    state: statusStateSchema,
    error: agentErrorSchema.nullable(),
    agent_version: versionLabelSchema,
    chart_version: versionLabelSchema,
    selfcheck: selfcheckSchema,
    // Optional: an agent from before the model library does not send it.
    hardware: hardwareSchema.optional(),
    // Optional: an agent from before the chat address does not send it.
    chat_url: chatUrlSchema.optional(),
    // Optional: an agent from before workspace mode does not send it (its machine runs chat).
    mode: installationModeSchema.optional(),
    // The release package the machine runs (install.sh writes it into agent.env from the package's
    // VERSION file). Optional: an agent from before updates, or one installed from a checkout
    // rather than a release, does not send it.
    release_version: versionLabelSchema.optional(),
    // Optional: only a workspace installation sends it, once it has read its pods.
    pods: z
      .array(podStatusSchema)
      .max(MAX_REPORTED_PODS, `Send at most ${MAX_REPORTED_PODS} pods.`)
      .optional(),
    // Optional: only a workspace installation sends it, once it has read its deploy keys.
    repos: z
      .array(repoStatusSchema)
      .max(MAX_REPORTED_REPOS, `Send at most ${MAX_REPORTED_REPOS} repositories.`)
      .refine(
        (repos) => new Set(repos.map((repo) => repo.url)).size === repos.length,
        "A repository is listed twice.",
      )
      .optional(),
    // Optional: only a workspace installation with a model gateway sends it, once it has read the
    // gateway's spending. The last days, each entry replacing what was stored for it.
    usage: z
      .array(usageEntrySchema)
      .max(MAX_REPORTED_USAGE, `Send at most ${MAX_REPORTED_USAGE} usage entries.`)
      .refine(
        (usage) =>
          new Set(usage.map((entry) => `${entry.day}/${entry.pod}/${entry.model}`)).size ===
          usage.length,
        "A day, pod and model is listed twice.",
      )
      .optional(),
    // Optional: only a workspace installation with previews sends it, one entry per preview the
    // agent knows (#234). A removed preview is no longer listed.
    previews: z
      .array(previewStatusSchema)
      .max(MAX_REPORTED_PREVIEWS, `Send at most ${MAX_REPORTED_PREVIEWS} previews.`)
      .refine(
        (previews) => new Set(previews.map((preview) => preview.id)).size === previews.length,
        "A preview is listed twice.",
      )
      .optional(),
    // Optional: only a workspace installation's agent from #286 on sends it, once it has its key.
    machine_key: machineKeySchema.optional(),
    // Optional: only a workspace installation's agent from #287 on sends it, once it has read its
    // sealed secrets. What it did with each one it uses, never a value.
    secrets: z
      .array(secretStatusSchema)
      .max(MAX_SECRETS, `Send at most ${MAX_SECRETS} secrets.`)
      .refine(
        (secrets) =>
          new Set(secrets.map((secret) => `${secret.kind}/${secret.name}`)).size === secrets.length,
        "A secret is listed twice.",
      )
      .optional(),
    // Optional: only a workspace installation's agent from #315 on sends it, once it has read the
    // egress proxy's log. Each host refused per pod over the last 7 days; replaces the stored list.
    blocked: z
      .array(blockedHostSchema)
      .max(MAX_REPORTED_BLOCKED, `Send at most ${MAX_REPORTED_BLOCKED} blocked hosts.`)
      .refine(
        (blocked) =>
          new Set(blocked.map((entry) => `${entry.pod}/${entry.host}`)).size === blocked.length,
        "A pod and host is listed twice.",
      )
      .optional(),
  })
  .superRefine((status, ctx) => {
    if (status.state === "error" && status.error === null) {
      ctx.addIssue({
        code: "custom",
        path: ["error"],
        message: "An error code and message are required when the state is error.",
      });
    }
    if (status.state !== "error" && status.error !== null) {
      ctx.addIssue({
        code: "custom",
        path: ["error"],
        message: "The error must be null unless the state is error.",
      });
    }
  });

export type EnrollRequest = z.infer<typeof enrollRequestSchema>;
export type EnrollResponse = z.infer<typeof enrollResponseSchema>;
export type SettingsQuery = z.infer<typeof settingsQuerySchema>;
export type SettingsResponse = z.infer<typeof settingsResponseSchema>;
export type Credentials = z.infer<typeof credentialsSchema>;
export type CredentialsResponse = z.infer<typeof credentialsResponseSchema>;
export type ReleaseResponse = z.infer<typeof releaseResponseSchema>;
export type WantedPreview = z.infer<typeof wantedPreviewSchema>;
export type PreviewsResponse = z.infer<typeof previewsResponseSchema>;
export type PreviewState = z.infer<typeof previewStateSchema>;
export type PreviewReason = (typeof PREVIEW_REASONS)[number];
export type PreviewStatus = z.infer<typeof previewStatusSchema>;
export type Hardware = z.infer<typeof hardwareSchema>;
export type InstallationMode = z.infer<typeof installationModeSchema>;
export type StatusState = z.infer<typeof statusStateSchema>;
export type PodState = z.infer<typeof podStateSchema>;
export type UsageEntry = z.infer<typeof usageEntrySchema>;
export type PodSsh = z.infer<typeof podSshSchema>;
export type MachineKey = z.infer<typeof machineKeySchema>;
export type SealedEnvelope = z.infer<typeof sealedEnvelopeSchema>;
export type SecretsResponse = z.infer<typeof secretsResponseSchema>;
export type SecretState = (typeof SECRET_STATES)[number];
export type SecretTest = z.infer<typeof secretTestSchema>;
export type SecretStatus = z.infer<typeof secretStatusSchema>;
export type SecretUse = z.infer<typeof secretUseSchema>;
export type BlockedHost = z.infer<typeof blockedHostSchema>;
export type CheckResult = z.infer<typeof checkResultSchema>;
export type StatusRequest = z.infer<typeof statusRequestSchema>;
