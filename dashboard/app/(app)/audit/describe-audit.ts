import {
  aliasSchema,
  APPLICATION_SECRET_NAME_PATTERN,
  HOSTNAME_PATTERN,
  MACHINE_KEY_FINGERPRINT_PATTERN,
  MCP_SERVER_NAME_PATTERN,
  POD_ID_PATTERN,
} from "@/lib/contracts";

function field(details: unknown, key: string): unknown {
  return typeof details === "object" && details !== null
    ? (details as Record<string, unknown>)[key]
    : undefined;
}

function text(details: unknown, key: string): string | null {
  const value = field(details, key);
  return typeof value === "string" && value.length > 0 ? value : null;
}

function whole(details: unknown, key: string): number | null {
  const value = field(details, key);
  return typeof value === "number" && Number.isInteger(value) ? value : null;
}

/** What each machine key entry says: without a name, and with one (the name follows). */
const MACHINE_KEY_WORDS = {
  "machine_key.reported": ["reported a new machine key", "reported a new machine key for"],
  "machine_key.confirmed": ["confirmed a machine key", "confirmed the machine key of"],
  "machine_key.dismissed": ["dismissed a machine key", "dismissed a machine key of"],
} as const;

/**
 * An audit entry in plain words, without the actor ("saved version 4 of the settings of "Server
 * 1""). Details are written by many code paths over time, so every field is checked: anything
 * missing or of an unexpected shape falls back to generic words rather than failing the page. An
 * unknown action is not echoed, since it is not something this code vouches for.
 */
export function describeAudit(action: string, details: unknown): string {
  const name = text(details, "name");
  const quoted = name === null ? null : `"${name}"`;
  switch (action) {
    case "installation.created":
      return quoted ? `added the installation ${quoted}` : "added an installation";
    case "installation.revoked":
      return quoted ? `revoked the installation ${quoted}` : "revoked an installation";
    case "installation.archived":
      return quoted ? `archived the installation ${quoted}` : "archived an installation";
    case "installation.restored":
      return quoted
        ? `restored the installation ${quoted} to the list`
        : "restored an installation to the list";
    case "settings.saved": {
      const version = whole(details, "version");
      if (version === null || !quoted)
        return quoted ? `saved settings of ${quoted}` : "saved settings";
      return `saved version ${version} of the settings of ${quoted}`;
    }
    case "settings.restored": {
      const restored = whole(details, "restored_version");
      const version = whole(details, "version");
      if (restored === null || version === null || !quoted) {
        return quoted ? `restored settings of ${quoted}` : "restored settings";
      }
      return `restored version ${restored} of the settings of ${quoted} as version ${version}`;
    }
    case "gateway.key_saved": {
      if (!quoted) return "saved a model gateway provider key";
      // Sealed in the browser (#287): which version, and the machine key it was sealed to.
      const version = whole(details, "version");
      const fingerprint = text(details, "fingerprint");
      if (version === null || !fingerprint || !MACHINE_KEY_FINGERPRINT_PATTERN.test(fingerprint)) {
        return `saved the model gateway's provider key of ${quoted}`;
      }
      return `saved version ${version} of the model gateway's provider key of ${quoted}, sealed to the machine key ${fingerprint}`;
    }
    case "gateway.key_removed":
      return quoted
        ? `removed the model gateway's provider key of ${quoted}`
        : "removed a model gateway provider key";
    case "application_secret.saved": {
      // Sealed in the browser (#301): which secret, which version, the machine key it was sealed to.
      const secret = text(details, "secret");
      const version = whole(details, "version");
      const fingerprint = text(details, "fingerprint");
      if (!quoted || !secret || !APPLICATION_SECRET_NAME_PATTERN.test(secret)) {
        return "saved an application secret";
      }
      if (version === null || !fingerprint || !MACHINE_KEY_FINGERPRINT_PATTERN.test(fingerprint)) {
        return `saved the application secret ${secret} of ${quoted}`;
      }
      // From #302 on: a secret new to the settings, or a new value for one they had.
      const added = field(details, "added");
      if (added === true) {
        return `added the application secret ${secret} to ${quoted}, version ${version} sealed to the machine key ${fingerprint}`;
      }
      if (added === false) {
        return `replaced the value of the application secret ${secret} of ${quoted} with version ${version}, sealed to the machine key ${fingerprint}`;
      }
      return `saved version ${version} of the application secret ${secret} of ${quoted}, sealed to the machine key ${fingerprint}`;
    }
    case "application_secret.removed": {
      const secret = text(details, "secret");
      return quoted && secret && APPLICATION_SECRET_NAME_PATTERN.test(secret)
        ? `removed the application secret ${secret} of ${quoted}`
        : "removed an application secret";
    }
    // A pod's developer gives their own token for an MCP server through a connect link (#347).
    case "mcp_link.created": {
      const pod = text(details, "pod_id");
      return quoted && pod && POD_ID_PATTERN.test(pod)
        ? `made a connect link for the pod ${pod} of ${quoted}`
        : "made a connect link for a pod";
    }
    case "mcp_token.connected": {
      const pod = text(details, "pod_id");
      const servers = field(details, "servers");
      if (
        !quoted ||
        !pod ||
        !POD_ID_PATTERN.test(pod) ||
        !Array.isArray(servers) ||
        servers.length === 0 ||
        !servers.every(
          (server) => typeof server === "string" && MCP_SERVER_NAME_PATTERN.test(server),
        )
      ) {
        return "connected an MCP server for a pod";
      }
      const listed =
        servers.length === 1
          ? servers[0]
          : `${servers.slice(0, -1).join(", ")} and ${servers.at(-1)}`;
      return `connected ${listed} for the pod ${pod} of ${quoted}`;
    }
    case "mcp_token.removed": {
      const pod = text(details, "pod_id");
      const server = text(details, "server");
      return quoted &&
        pod &&
        server &&
        POD_ID_PATTERN.test(pod) &&
        MCP_SERVER_NAME_PATTERN.test(server)
        ? `removed the ${server} token of the pod ${pod} of ${quoted}`
        : "removed a pod's MCP token";
    }
    case "blocked_host.dismissed": {
      const host = text(details, "host");
      const role = text(details, "role");
      return quoted && host && HOSTNAME_PATTERN.test(host) && aliasSchema.safeParse(role).success
        ? `dismissed the blocked host ${host} for the role ${role} of ${quoted}`
        : "dismissed a blocked host";
    }
    case "cost_inputs.saved":
      return quoted
        ? `saved the Claude seats and model prices of ${quoted}`
        : "saved the Claude seats and model prices of an installation";
    case "member.invited":
      return "invited a member";
    case "member.removed":
      return "removed a member";
    case "github.connected": {
      const account = text(details, "account_login");
      return account ? `connected the GitHub account "${account}"` : "connected a GitHub account";
    }
    case "preview.rebuilt":
    case "preview.stopped": {
      const verb = action === "preview.rebuilt" ? "rebuilt" : "stopped";
      const repo = /^https:\/\/github\.com\/([^/]+\/[^/]+?)(?:\.git)?$/.exec(
        text(details, "repo_url") ?? "",
      )?.[1];
      const pr = whole(details, "pr_number");
      if (!repo || pr === null || !quoted) return `${verb} a preview`;
      return `${verb} the preview of ${repo} #${pr} on ${quoted}`;
    }
    case "machine_key.reported":
    case "machine_key.confirmed":
    case "machine_key.dismissed": {
      const [what, of] = MACHINE_KEY_WORDS[action];
      if (!quoted) return what;
      const fingerprint = text(details, "fingerprint");
      const shown =
        fingerprint && MACHINE_KEY_FINGERPRINT_PATTERN.test(fingerprint) ? ` (${fingerprint})` : "";
      return `${of} ${quoted}${shown}`;
    }
    default:
      return "did something unrecognised";
  }
}

/**
 * Who did an action no person with an account did, for the audit log's Who column: the machine, for
 * what its agent reported, and a pod's developer, who has no account, for what they connected through
 * a link (both written with no user). Null for anything else: a person's action whose person is gone
 * is shown as unknown.
 */
export function systemActor(action: string): string | null {
  if (action === "machine_key.reported") return "The machine";
  return action === "mcp_token.connected" ? "The pod's developer" : null;
}
