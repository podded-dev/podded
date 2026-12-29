import { site } from "./site";

export const cta = {
  label: "Start with a pod",
  // The dashboard sends a signed-in visitor on to the app, so the site does not need to know.
  href: `${site.dashboardUrl}/signup`,
} as const;

export const start = cta;

// The header's links to the home page's sections, in the order they appear (the blog comes after).
export const nav = [
  { label: "How it works", href: "#how-it-works" },
  { label: "Security", href: "#lockdown" },
  { label: "For IT teams", href: "#for-it" },
  { label: "Pricing", href: "#pricing" },
] as const;

export const login = {
  label: "Log in",
  href: `${site.dashboardUrl}/login`,
} as const;

export const docs = { label: "Docs", href: site.docsUrl } as const;

export const hero = {
  title: "AI agents touch everything they can reach.",
  // The last three words stay on one line.
  twist: "You decide what\u00a0that\u00a0is.",
  lead: "Podded gives each developer a sealed pod on your own machine, with only the repositories, tools and hosts their role allows.",
  // The agents in the tool catalog (dashboard/lib/tool-catalog.data.json); a test keeps them in step.
  agents: ["Claude Code", "Codex", "OpenCode"],
  security: {
    label: "Read the security model",
    href: `${site.docsUrl}/how-it-works/security-model`,
  },
} as const;

// The hero's scene (app/airlock-scene.tsx): one request let out, one refused, and the refusal coming
// back as a request to decide on. Same story as the scenes and screens below.
export const scene = {
  pod: "pod-ben",
  proxy: "egress proxy",
  terminal: "Terminal in pod-ben",
  allowed: {
    host: "registry.npmjs.org",
    command: "npm install",
    output: "added 212 packages in 6s",
  },
  blocked: {
    host: "tracker.example",
    command: "curl https://tracker.example",
    output: "curl: (56) CONNECT tunnel failed, response 403",
  },
  ask: {
    title: "pod-ben asked for",
    text: "Not in the backend role, so it was blocked and logged.",
    allow: "Allow",
    dismiss: "Dismiss",
  },
  answers: {
    allowed: {
      title: "Allowed for the backend role",
      text: "Saved as a new settings version, with your name on it.",
    },
    dismissed: {
      title: "Dismissed",
      text: "It stays blocked, and comes back here if a pod tries it again.",
    },
  },
  note: "Example pod and hosts.",
  skip: "Skip to the end",
  replay: "Replay",
  summary:
    "Illustration: a robot, the AI agent, sealed in a glass dome, its pod. A tunnel joins the dome to an amber airlock, the egress proxy, the only way out. A request to registry.npmjs.org passes; a request to tracker.example is stopped.",
} as const;

// What an agent can reach, row by row, on a developer's laptop and in a pod.
export const comparison = {
  title: "The same agent, with a different reach",
  lead: "On a laptop, an agent has its developer's access. In a pod, it has its role's.",
  laptop: "On a laptop",
  pod: "In a pod",
  rows: [
    {
      what: "Files",
      laptop: "Everything your account can open",
      pod: "The role's repositories and folders",
    },
    { what: "Git keys", laptop: "In your home folder", pod: "Outside the pod, behind a relay" },
    { what: "Internet", laptop: "Any host", pod: "Only the hosts the role lists" },
    {
      what: "Your network",
      laptop: "Whatever your laptop can reach",
      pod: "Private addresses refused by default",
    },
    {
      what: "Afterwards",
      laptop: "No list of where it connected",
      pod: "Every connection logged, by pod",
    },
  ],
} as const;

// An example session: what a developer sees when they connect.
export const terminal = {
  host: "your terminal",
  command: "ssh dev@pods.your-company.com",
  ready: "pod ready · role:",
  role: "backend",
  checks: [
    "repos: platform, api",
    "tools: claude-code, node 22, python 3.12",
    "egress: 12 hosts allowed, everything else blocked",
  ],
  prompt: "dev@pod",
  run: "claude",
  caption: "Developers bring their own AI subscription and work as usual: terminal, editor, git.",
} as const;

export const steps = [
  {
    title: "Define roles once",
    text: "Which repositories, which tools, which internet hosts and which folders. That's a role.",
  },
  {
    title: "Create pods from a role",
    text: "Each developer gets their own sealed environment on your machine, with exactly what the role allows.",
  },
  {
    title: "Developers SSH in",
    text: "Terminal, editor, git, and AI coding agents with their own subscription. Their key is the only way in.",
  },
] as const;

// Labels for the "How it works" scene: a role's blueprint, the pods made from it on the machine, and
// a developer's terminal. The three steps above are its captions.
export const rolesScene = {
  roleLabel: "role",
  role: "backend",
  rows: [
    { kind: "repos", value: "platform, api" },
    { kind: "tools", value: "claude-code, node 26" },
    { kind: "hosts", value: "12 allowed" },
  ],
  count: "pods from this role",
  machine: "your machine",
  sealed: "sealed",
  pods: ["ana", "ben", "eva"],
  connected: "connected",
  // What eva's terminal shows once she is in: the role, applied.
  session: "✓ repos, tools, hosts: as the role says",
  summary:
    "Illustration: a role, drawn as a blueprint card listing its repositories, tools and allowed hosts. Three pods, ana, ben and eva, are created from it on your machine, each receiving the same repositories, tools and hosts. Eva connects to her pod from her terminal with her SSH key, and the terminal shows the pod ready with what the role allows.",
} as const;

export const lockdown = {
  title: "Pods can't reach the machine, the cluster or each other.",
  muted: "One way out: the egress proxy, allowlisted by role, logged by pod.",
  // What the scene cannot show, led by the strongest: the keys to the repositories stay outside.
  facts: [
    {
      icon: "key",
      title: "Git keys never enter a pod",
      text: "Pods fetch and push through a relay on the server. It holds each repository's key and checks every request; the key itself never reaches the shell an agent works in.",
    },
    {
      icon: "log",
      title: "Every connection, logged by pod",
      text: "The egress proxy knows each pod by its own credentials and records every connection with the pod's id.",
    },
    {
      icon: "swap",
      title: "Application secrets stay outside too",
      text: "A pod gets a placeholder instead of the real key. The machine puts the key in, only in requests to the hosts you choose.",
    },
  ],
} as const;

// Labels for the lockdown scene: pods on the station's deck, each inside its own shield, with the
// machine and the cluster behind them and the airlock checking the role's allowlist. The proxy's log
// only shows what goes through the proxy; the other attempts are stopped by the lockdown itself and
// are marked where they hit.
export const diagram = {
  pods: ["ana", "ben", "eva"],
  machine: "the machine",
  machineHas: "disk · ~/.ssh",
  cluster: "cluster api",
  proxy: "egress proxy",
  allowlist: {
    title: "allowlist · role: backend",
    hosts: ["api.anthropic.com", "registry.npmjs.org"],
    more: "+ 10 more hosts",
    reject: "tracker.example · not on the list",
  },
  blocked: { machine: "✕ the machine", pod: "✕ pod-eva", cluster: "✕ cluster api" },
  allowedHost: "api.anthropic.com",
  blockedHost: "tracker.example",
  logTitle: "egress proxy · log",
  log: [
    "pod-eva → registry.npmjs.org · allowed",
    "pod-ana → api.anthropic.com · allowed",
    "pod-ben → tracker.example · blocked",
  ],
  logTimes: ["10:42:01", "10:42:07", "10:42:09"],
  logCaption: "every connection, logged by pod id",
  rail: ["✕ the machine", "✕ other pods", "✕ the cluster", "✓ on the list", "✕ off the list"],
  srSummary:
    "Illustration: pods ana, ben and eva on your machine, each inside its own shield, with the machine and the cluster behind them. Ana's attempt to reach the machine, ben's attempt to reach eva's pod and eva's attempt to reach the cluster all stop at their shields. The only way out is the airlock, the egress proxy, which checks the role's allowlist: ana's request to api.anthropic.com is on the list and passes; ben's request to tracker.example is not and is stopped. Both are logged by pod.",
} as const;

export const features = {
  title: "Controlled access, not surveillance",
  lead: "You decide what each agent can reach. The dashboard holds intent — roles, pods, allowlists — never code or conversations.",
  roles: {
    title: "Roles, defined once",
    text: "Repositories, tools, allowed hosts and folders — set per role, applied to every pod made from it.",
  },
  allowlist: {
    title: "An egress allowlist per role",
    text: "The hostnames a pod may reach, one per line. Everything else is blocked, and the default deny is not configurable.",
  },
  pods: {
    title: "Every pod, and how to reach it",
    text: "Each pod's state, its SSH command and host key fingerprint, and how many actions its agent took this week. What those actions were stays on your machine.",
  },
  versions: {
    title: "Versions and rollback",
    text: "Every settings change is saved as a numbered version. Restoring an old one saves it as a new version: history is never edited.",
  },
  blocked: {
    title: "Refused hosts come back to you",
    text: "When the proxy refuses a host, you see which pods asked for it and how often. Allow it for the role, or dismiss it.",
  },
  log: {
    title: "A connection log per pod",
    text: "Every connection, git operation and pod event, by pod id, not by guesswork. Written on your machine, where no pod can reach it; one command exports a period.",
  },
  // What crosses to the dashboard, and what does not: the lists are itTeams.sends and neverSends.
  boundary: {
    title: "What leaves your machine, and what never does",
    sends: "Your machine sends",
    never: "It never sends",
  },
  more: [
    {
      icon: "catalog",
      title: "A tool catalog, pinned",
      text: "Claude Code, Codex, Node, Python and more — each pinned to an exact version, chosen per role.",
    },
    {
      icon: "key",
      title: "SSH keys, the only way in",
      text: "Each developer connects with their own key. Git credentials stay on the server, out of the shell.",
    },
  ],
  shotsNote: "Screens from the dashboard, with example data.",
} as const;

// The example data in the dashboard screens under "What you get". Same story as the scenes: the
// backend role, pods ana, ben and eva, and ben's request to tracker.example refused. The wording of
// each screen follows the dashboard's own (dashboard/components/settings/role-form.tsx,
// components/installations/pods-block.tsx, and the Roles and History pages).
export const shots = {
  organization: "Acme",
  installation: "prod-01",
  user: "lea@acme.example",
  role: {
    version: 7,
    name: "backend",
    repos: [
      { url: "https://github.com/acme/platform.git", access: "Read and write" },
      { url: "https://github.com/acme/api.git", access: "Read" },
    ],
    // The tool catalog, as the role form lists it (a test keeps the names in step with it).
    tools: [
      {
        name: "Claude Code",
        version: "2.1.325",
        kind: "AI coding agent",
        size: 348,
        license: "Proprietary (Anthropic)",
        on: true,
      },
      {
        name: "Codex",
        version: "0.169.0",
        kind: "AI coding agent",
        size: 403,
        license: "Apache-2.0",
        on: false,
      },
      {
        name: "OpenCode",
        version: "2.5.1",
        kind: "AI coding agent",
        size: 256,
        license: "MIT",
        on: false,
      },
      {
        name: "Node.js",
        version: "26.13.1",
        kind: "Language runtime",
        size: 163,
        license: "MIT",
        on: true,
      },
      {
        name: "Python",
        version: "3.14.10",
        kind: "Language runtime",
        size: 89,
        license: "PSF-2.0",
        on: true,
      },
      {
        name: "Go",
        version: "1.27.4",
        kind: "Language runtime",
        size: 278,
        license: "BSD-3-Clause",
        on: false,
      },
      {
        name: "PostgreSQL",
        version: "15.20",
        kind: "Language runtime",
        size: 81,
        license: "PostgreSQL",
        on: false,
      },
    ],
    hosts: [
      "api.anthropic.com",
      "registry.npmjs.org",
      "pypi.org",
      "files.pythonhosted.org",
      "deb.debian.org",
      "sentry.acme.example",
    ],
  },
  pods: [
    {
      id: "ana",
      state: "Ready",
      actions: "212 agent actions in the last 7 days, the last one Bash at 2026-12-21 10:42 UTC.",
      ssh: "ssh -p 30122 dev@pods.acme.example",
      fingerprint: "SHA256:u1Gq0kXb7cP4nVtY2hRzJ9sLw3mEoA5dFiK8yTxNpQe",
      config: ["Host ana", "  HostName pods.acme.example", "  Port 30122", "  User dev"],
    },
    {
      id: "ben",
      state: "Ready",
      actions: "87 agent actions in the last 7 days, the last one Edit at 2026-12-21 09:58 UTC.",
      ssh: "ssh -p 30123 dev@pods.acme.example",
      fingerprint: "SHA256:Zt4wM9cHq2LxB7vKe0RjP5nYs8dUaG1fOi3XyCzEhWk",
      config: ["Host ben", "  HostName pods.acme.example", "  Port 30123", "  User dev"],
    },
  ],
  blocked: {
    role: "backend",
    rows: [
      { host: "tracker.example", pods: "ben", count: 3, last: "21 Dec 2026, 10:42" },
      { host: "paste.example", pods: "ana, ben", count: 1, last: "19 Dec 2026, 16:05" },
    ],
  },
  restore: {
    version: 5,
    changes: ['Role "backend" changed: hosts removed registry.npmjs.org', 'Pod "eva" removed'],
  },
  summary: {
    role: "Screen from the dashboard, with example data: editing the backend role. Its name, its two repositories with read or write access, the tools ticked in the catalog (Claude Code, Node.js and Python, each with its version), and the allowed hosts, one hostname per line.",
    pods: "Screen from the dashboard, with example data: the overview of an installation. Each pod, ana and ben, with its state, how many actions its agent took in the last 7 days, the SSH command to reach it and its host key fingerprint.",
    blocked:
      "Screen from the dashboard, with example data: the hosts the egress proxy refused the backend role's pods. tracker.example, asked for by ben three times, and paste.example, each with Allow for this role and Dismiss.",
    restore:
      "Screen from the dashboard, with example data: restoring version 5 of the settings. It lists what the restore changes against the current settings, and says it is saved as a new version.",
  },
} as const;

// An excerpt of the machine's audit log, as its export prints it (agent/audit_log.py): JSON lines, one
// record each, in time order. Example data, the same morning as the scenes and the dashboard screens.
export const auditLog = {
  window: "your server",
  command: "sudo python3 /opt/private-ai/agent/private_ai_agent.py audit export --since 2026-12-21",
  records: [
    {
      time: "2026-12-21T08:02:11.004512Z",
      kind: "pod",
      pod: "eva",
      event: "started",
      role: "backend",
      version: 7,
    },
    {
      time: "2026-12-21T10:41:52.730164Z",
      kind: "git",
      pod: "eva",
      repo: "https://github.com/acme/platform.git",
      operation: "push",
      outcome: "allowed",
    },
    {
      time: "2026-12-21T10:42:07.512883Z",
      kind: "connection",
      pod: "ana",
      method: "CONNECT",
      host: "api.anthropic.com",
      port: 443,
      outcome: "allowed",
    },
    {
      time: "2026-12-21T10:42:09.108347Z",
      kind: "connection",
      pod: "ben",
      method: "CONNECT",
      host: "tracker.example",
      port: 443,
      outcome: "refused",
    },
  ],
} as const;

export const gateway = {
  badge: "Next",
  name: "Gateway mode",
  title: "One gateway for all AI traffic",
  text: "Route every agent through a company gateway: only approved models, spend limits per developer. Route to Claude or OpenAI, or to open models on rented GPUs — choose models without buying hardware.",
  policy: {
    allow: "claude-sonnet · gpt-5 · qwen-72b",
    deny: "everything else",
    spend: "per developer",
    spendExample: "ana €40 / month · ben €25 / month",
  },
} as const;

const PLATFORM = "Ubuntu 24.04";

export const limits = [
  "Early stage: expect rough edges.",
  `${PLATFORM} on a Linux server is the only supported platform.`,
  "Gateway mode is not released yet.",
  "No automatic backups yet.",
] as const;

export const itTeams = {
  lead: "One command installs it. You can download the script and read it first — the stack is plain k3s and Helm, nothing hidden.",
  runs: [
    {
      name: "Installer",
      text: "One script. Sets up a single-node Kubernetes (k3s) and the stack with Helm.",
    },
    {
      name: "Agent",
      text: "Asks the dashboard for settings and reports status. Outbound only — the dashboard never reaches in.",
    },
    {
      name: "Pods",
      text: "One per developer, built from the role and the tool catalog, sealed by the lockdown.",
    },
  ],
  sends: ["Agent version", "Pod status", "Lockdown on or off", "Self-check results"],
  neverSends: ["Your code", "Your developers' conversations with agents", "Your credentials"],
  platform: [PLATFORM, "x86_64 or aarch64"],
  // An example: the real command, with your own token, is shown in the dashboard.
  command: `curl -fsSL ${site.dashboardUrl}/install.sh | sudo bash -s -- --agent-token enr_...`,
} as const;

// Pricing: per active developer. The client runs the servers
// and pays their model provider directly, so the price covers the software and the service.
// Anything not built yet is marked `coming` (a test keeps it so).
export const pricing = {
  title: "Pay per active developer",
  lead: "You run the servers and pay your model provider directly, so the price covers the software and the service, not the machines.",
  coming: "coming",
  plans: [
    {
      name: "Free",
      price: "€0",
      per: "forever",
      audience: "To try it: a solo developer or a small team.",
      features: [
        { text: "1 machine" },
        { text: "Up to 3 developers" },
        { text: "Every security feature: lockdown, allowlist, connection log" },
      ],
      action: "start",
    },
    {
      name: "Team",
      price: "€20",
      per: "per active developer / month",
      detail: "Minimum 5 developers",
      audience: "For teams of 10 to 150 developers, without a platform team.",
      badge: "Most teams",
      features: [
        { text: "Unlimited machines and pods" },
        { text: "Roles, and the git relay for private repositories" },
        { text: "Email support" },
        { text: "Model gateway, with a budget per pod" },
        { text: "The Cost page" },
        { text: "Blocked attempts in the dashboard" },
      ],
      action: "start",
    },
    {
      name: "Business",
      price: "€40",
      per: "per active developer / month",
      detail: "Billed annually",
      audience: "For companies with security or compliance requirements.",
      features: [
        { text: "Everything in Team" },
        { text: "Priority support and installation help" },
        { text: "Documents for your security review" },
        { text: "SSO", coming: true },
        { text: "Log export to your SIEM", coming: true },
        { text: "Organization-wide rules", coming: true },
        { text: "Longer log retention", coming: true },
      ],
      action: "contact",
    },
  ],
  actions: { start: "Start with a pod", contact: "Talk to us" },
  notes: [
    {
      title: "Active developers only",
      text: "A developer counts in a month when they have at least one pod. Nobody pays for someone who stopped using it.",
    },
    {
      title: "Your servers, your model bills",
      text: "Podded runs on your machines, and agents use your own provider account. You pay those directly, at cost.",
    },
  ],
} as const;

export const closing = {
  title: "Controlled access. Real isolation.",
  text: "Give your developers AI agents without giving away the machine.",
} as const;
