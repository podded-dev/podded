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
// back as a request to decide on. Same story as the scenes below.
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
  lead: "You decide what each agent can reach. What it does in there stays on your machine.",
  more: [
    {
      icon: "back",
      title: "Refused hosts come back to you",
      text: "You see which pods asked for a host and how often. Allow it for the role, or dismiss it.",
    },
    {
      icon: "catalog",
      title: "A tool catalog, pinned",
      text: "Claude Code, Codex, Node, Python and more, each at an exact version, chosen per role.",
    },
    {
      icon: "key",
      title: "SSH keys, the only way in",
      text: "Each developer connects with their own key, from a terminal or their editor.",
    },
  ],
} as const;

// The role to play with (app/role-console.tsx). Same story as the scenes: the backend role, and pods
// ana, ben and eva made from it.
export const roleConsole = {
  title: "Change the role once. Every pod follows.",
  text: "Switch a host on or off and watch the pods. Every change is saved as a version you can go back to.",
  role: "backend",
  pods: ["ana", "ben", "eva"],
  hosts: [
    "api.anthropic.com",
    "registry.npmjs.org",
    "pypi.org",
    "deb.debian.org",
    "sentry.acme.example",
  ],
  // The host the scene allows by itself, once, to show what happens.
  demo: "pypi.org",
  hint: "Everything else is blocked. There is no switch for that.",
  history: "Versions",
  // Newest first, as they stand when the visitor arrives.
  versions: [
    {
      number: 7,
      hosts: ["api.anthropic.com", "registry.npmjs.org", "sentry.acme.example"],
      note: "sentry.acme.example allowed",
    },
    {
      number: 6,
      hosts: ["api.anthropic.com", "registry.npmjs.org"],
      note: "registry.npmjs.org allowed",
    },
    { number: 5, hosts: ["api.anthropic.com"], note: "api.anthropic.com allowed" },
  ],
} as const;

// An agent at work, and the machine's log beside it (app/activity.tsx).
export const activity = {
  work: {
    title: "You see that it works, not what it writes",
    text: "The dashboard counts what an agent does. The commands themselves never reach it.",
    actions: 212,
    counted: "actions this week in ana's pod",
    hidden: "Stays on your machine",
  },
  log: {
    title: "Every connection leaves a line",
    text: "Written on your machine, where no pod can reach it. One command exports any period.",
    events: [
      { pod: "ana", to: "api.anthropic.com" },
      { pod: "eva", to: "registry.npmjs.org" },
      { pod: "ben", to: "tracker.example", refused: true },
      { pod: "eva", to: "push acme/platform" },
      { pod: "ben", to: "api.anthropic.com" },
      { pod: "ana", to: "registry.npmjs.org" },
      { pod: "ana", to: "fetch acme/api" },
      { pod: "eva", to: "paste.example", refused: true },
    ],
  },
  note: "Example data. Actions are counted for Claude Code today.",
} as const;

// What crosses to the dashboard, and what does not (app/crossing.tsx): the things themselves are
// itTeams.sends and neverSends.
export const crossing = {
  title: "Your code stops at the wall",
  text: "Your machine tells the dashboard how it is doing. It never sends what your team is making.",
  machine: "Your machine",
  dashboard: "The dashboard",
  goes: "sent to the dashboard",
  stays: "never leaves your machine",
} as const;

// The model gateway's spend limit (app/budget-scene.tsx). As the product has it (ADR 13): in US
// dollars, for each pod of a role, enforced by the gateway, for Codex and OpenCode. Claude Code does
// not go through the gateway, which `limits` below says.
export const gateway = {
  title: "Set a budget. The gateway holds it.",
  text: "Codex and OpenCode run on the open models you allow, through a gateway on your machine. A pod never holds the provider's key, and its requests are refused once its budget is spent.",
  control: "Spend limit for each pod, per month",
  limits: [20, 40, 80],
  limit: 40,
  // What each pod has spent when the visitor arrives, and how much more at each tick.
  pods: [
    { name: "ana", spent: 28.4, pace: 2.35 },
    { name: "ben", spent: 15.1, pace: 1.6 },
    { name: "eva", spent: 8.75, pace: 1.15 },
  ],
  working: "Working",
  stopped: "Spend limit reached",
  note: "Example data, sped up. A new limit applies at the next request.",
} as const;

const PLATFORM = "Ubuntu 24.04";

export const limits = [
  "Early stage: expect rough edges.",
  `${PLATFORM} on a Linux server is the only supported platform.`,
  "Claude Code does not go through the model gateway, so its spend is not limited.",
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
  sends: [
    "Pod status",
    "How many actions",
    "Refused hosts",
    "Self-check results",
    "Agent version",
    "Lockdown on or off",
  ],
  neverSends: ["Your code", "Conversations with agents", "Your credentials", "Commands agents ran"],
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
