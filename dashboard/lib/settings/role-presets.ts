import type { Role } from "@/lib/contracts";

export type RolePreset = { id: "blank" | "backend" | "frontend"; label: string; role: Role };

// What every role with Claude Code needs (spike #144, docs/spikes/workspace-pod/README.md): its API,
// the sign-in token exchange, and git over HTTPS.
const CLAUDE_CODE_HOSTS = ["api.anthropic.com", "platform.claude.com", "github.com"];

/**
 * Fixed starting points for a new role. They fill in the form, nothing more: the admin then names the
 * role, adds its repositories and changes anything. Tools come from the tool catalog
 * (lib/tool-catalog.data.json) and hosts from the spike's list; a test keeps both valid.
 */
export const ROLE_PRESETS: readonly RolePreset[] = [
  {
    id: "blank",
    label: "Blank",
    role: { alias: "", repos: [], tools: [], egressHosts: [], mounts: [] },
  },
  {
    id: "backend",
    label: "Backend",
    role: {
      alias: "backend",
      repos: [],
      tools: ["claude-code", "python", "go"],
      egressHosts: [
        ...CLAUDE_CODE_HOSTS,
        "pypi.org",
        "files.pythonhosted.org",
        "proxy.golang.org",
        "sum.golang.org",
      ],
      mounts: [],
    },
  },
  {
    id: "frontend",
    label: "Frontend",
    role: {
      alias: "frontend",
      repos: [],
      tools: ["claude-code", "node"],
      egressHosts: [...CLAUDE_CODE_HOSTS, "registry.npmjs.org"],
      mounts: [],
    },
  },
];
