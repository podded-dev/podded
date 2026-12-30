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
  // What Podded is, first: a team's agents on a server the company owns, not a sandbox on a laptop.
  promise: "Your team's AI agents, on your own server, under your rules.",
  lead: "Each developer gets a sealed pod, with only the repositories, tools and hosts their role allows.",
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
    "Illustration: an AI agent, a machine with a narrow visor, sealed in a glass dome, its pod. A tunnel joins the dome to an amber airlock, the egress proxy, the only way out. A request to registry.npmjs.org passes; a request to tracker.example is stopped.",
} as const;

// Why one server, as the buyer meets it (app/team-scene.tsx): every developer is one more laptop to
// look after. It holds for a laptop with a sandbox on it too. `{n}` is the size the visitor sets.
export const team = {
  title: "How many laptops do you want to watch?",
  lead: "You can seal an agent on a laptop. Then you do it again for every developer.",
  control: "Your team",
  unit: "developers",
  min: 2,
  max: 24,
  // It grows from `from` to `size` by itself, once.
  from: 3,
  size: 12,
  laptops: "laptops, each with your code, its own keys and its own rules",
  server: "server you own, with one set of rules and one log",
  onLaptops: "On laptops",
  onServer: "With Podded",
  days: [
    {
      what: "A client asks what agents reached",
      laptops: "Ask {n} developers.",
      server: "Export one log.",
    },
    {
      what: "A developer leaves on Friday",
      laptops: "Get the code and the keys off their laptop.",
      server: "Delete their pod. The git keys were never in it.",
    },
    {
      what: "A host has to be blocked today",
      laptops: "Check {n} laptops, one by one.",
      server: "Remove it from the role. Every pod follows.",
    },
  ],
} as const;

// How it works, in three steps (app/steps-scene.tsx). Same story as the scenes below: the backend
// role, and pods ana, ben and eva made from it. A role's folders are left out: they are saved in the
// settings but not applied yet (the docs' "Known limits").
export const story = {
  title: "Roles once, pods for everyone",
  steps: [
    {
      title: "Define a role",
      text: "Which repositories, which tools and which internet hosts. You do this once.",
    },
    {
      title: "Create pods from it",
      text: "Each developer gets a sealed pod on your machine, with exactly what the role allows.",
    },
    {
      title: "Developers connect",
      text: "Over SSH, from their terminal or editor, with their own key. Then they work as usual.",
    },
  ],
  role: {
    label: "Role",
    name: "backend",
    rows: [
      { what: "Repositories", value: "platform, api" },
      { what: "Tools", value: "Claude Code, Node.js" },
      { what: "Hosts", value: "api.anthropic.com and 2 more" },
    ],
  },
  pods: ["ana", "ben", "eva"],
  machine: "Your machine",
  session: {
    pod: "eva",
    window: "Eva's laptop",
    command: "ssh eva",
    ready: "pod ready, role: backend",
    prompt: "dev@pod:~$",
    run: "claude",
  },
  summary:
    "Illustration: a role named backend lists its repositories, tools and hosts. Three pods, ana, ben and eva, are made from it on your machine. Eva connects to her pod over SSH from her laptop, and the agent in it wakes up.",
} as const;

// The lockdown, for the visitor to attack (app/lockdown-scene.tsx). Each answer names what stops the
// attempt, as the docs' security model has it ("Pods reaching the machine, the cluster or each
// other"); keep the two in step.
export const lockdown = {
  title: "Pods can't reach the machine, the cluster or each other.",
  lead: "Don't take our word for it. Pick an attack and see where it stops.",
  pod: "pod-ana",
  attempts: [
    {
      target: "machine",
      title: "Read the machine's disk",
      answer: "No folder of the machine is mounted in a pod, and nothing in it runs as root.",
    },
    {
      target: "cluster",
      title: "Take over the cluster",
      answer: "A pod has no Kubernetes account, and no way through to the cluster's API.",
    },
    {
      target: "pod",
      title: "Get into ben's pod",
      answer: "Pods only answer SSH from outside, with their developer's key. Never each other.",
    },
    {
      target: "outside",
      title: "Send the code to tracker.example",
      answer:
        "The airlock opens only for hosts the role lists. This one isn't, so it's logged too.",
    },
  ],
  offer: "Try it",
  stopped: "Stopped",
  start: "What would you go for first?",
  invite: "Your turn: try the others.",
  done: "Four attempts, nothing reached. The only way out is the airlock.",
  // The boundary's own limit, said here and not only in the docs.
  limit: {
    text: "What this doesn't cover: pods share the machine's kernel, so a flaw in it could let one out.",
    link: "Read what Podded does not protect against",
    href: `${site.docsUrl}/how-it-works/security-model`,
  },
  summary:
    "Illustration: an AI agent, a machine with a narrow visor, sealed in a glass dome, its pod, with a barrier on each side. Its attempts to reach the machine, the cluster, another pod and a host off the list all stop at the barriers.",
  // What the scene cannot show, led by the strongest: the keys to the repositories stay outside.
  facts: [
    {
      icon: "key",
      title: "Git keys never enter a pod",
      text: "Pods fetch and push through a relay on the server. It holds each repository's key and checks every request; the key itself never reaches the shell an agent works in.",
    },
    {
      icon: "swap",
      title: "Application secrets stay outside too",
      text: "A pod gets a placeholder instead of the real key. The machine puts the key in, only in requests to the hosts you choose.",
    },
    {
      icon: "check",
      title: "Every install tries it as well",
      text: "A test pod goes for the network, the cluster and a host off the list, and the dashboard shows you what it could and couldn't reach.",
    },
  ],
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

// The machine, opened up (app/server-scene.tsx): what each part does, holds and reaches, as the docs
// have it ("How it works" and the security model); keep them in step. The first two are drawn wide.
export const server = {
  dashboard: "The dashboard",
  machine: "Your server",
  facts: { does: "What it does", holds: "What it holds", reaches: "What it can reach" },
  parts: [
    {
      name: "Agent",
      short: "Asks the dashboard for settings. Never the other way round.",
      does: "Asks for your settings about once a minute, applies them and reports status. It is a system service and runs as root.",
      holds:
        "Its own key for the dashboard, and the keys it makes on the machine for the other parts.",
      reaches: "The dashboard, and the release downloads when you update. It opens no port.",
    },
    {
      name: "Pods",
      short: "One per developer, sealed by the lockdown.",
      does: "Gives each developer a shell with the role's tools, each at an exact version. No root.",
      holds: "The developer's work and logins, and tokens that only identify the pod.",
      reaches:
        "Only the parts below, and name lookups. Developers come in over SSH, one port per pod.",
    },
    {
      name: "Egress proxy",
      short: "The way to the internet",
      does: "Lets a pod reach the hosts its role lists, and logs every connection. It never decrypts one.",
      holds: "A fingerprint of each pod's token. No key of yours.",
      reaches: "The internet, over HTTPS only. Private networks are refused by default.",
    },
    {
      name: "Git relay",
      short: "Holds your deploy keys",
      does: "Clones and pushes for the pods, after checking the repository belongs to the role.",
      holds: "Your deploy keys. They never enter a pod or the dashboard.",
      reaches: "Your git hosts, over SSH.",
    },
    {
      name: "Model gateway",
      short: "Holds your provider key",
      does: "Runs Codex and OpenCode on the models you allow, and refuses a pod whose budget is spent.",
      holds: "Your model provider's key.",
      reaches: "Your model provider.",
    },
    {
      name: "MCP relay",
      short: "Holds developers' service keys",
      does: "Calls services like Linear for each developer, and refuses the tools you block.",
      holds: "Each developer's own key for those services.",
      reaches: "Only those services, over HTTPS.",
    },
    {
      name: "Secret broker",
      short: "Holds your application secrets",
      does: "Puts the real key into a request on its way out, so the pod only ever has a placeholder.",
      holds: "Your application secrets.",
      reaches: "Only the hosts you bound each secret to.",
    },
    {
      name: "Actions collector",
      short: "Holds nothing",
      does: "Receives what Claude Code reports doing in each pod, for the log on your machine.",
      holds: "No key.",
      reaches: "Nothing.",
    },
  ],
  base: ["k3s and Helm", PLATFORM],
} as const;

export const limits = [
  "Early stage: expect rough edges.",
  `${PLATFORM} on a Linux server is the only supported platform.`,
  "Claude Code does not go through the model gateway, so its spend is not limited.",
  "No automatic backups yet.",
] as const;

export const itTeams = {
  lead: "No black box. Pick a part: what it does, what it holds, what it can reach.",
  sends: [
    "Pod status",
    "How many actions",
    "Refused hosts",
    "Self-check results",
    "Agent version",
    "Lockdown on or off",
  ],
  neverSends: ["Your code", "Conversations with agents", "Your credentials", "Commands agents ran"],
  install: {
    title: "One command installs it",
    text: "This is an example. The dashboard gives you the real one, with your own token, and you can download the script and read it first.",
    needs: [PLATFORM, "4 GB of RAM or more", "20 GB of free disk or more", "x86_64 or aarch64"],
    remove:
      "An uninstall script takes it all out again. It leaves the audit log, until you say otherwise.",
  },
  // An example: the real command, with your own token, is shown in the dashboard.
  command: `curl -fsSL ${site.dashboardUrl}/install.sh | sudo bash -s -- --agent-token enr_...`,
} as const;

// Pricing: none, for now. The product has no plans, no limits and no billing, so the page names none.
// The hosted dashboard may have a price one day, which is said here; do not promise it "forever".
export const pricing = {
  title: "Free, and open source",
  lead: "Every feature, no limit on developers. You pay for your server and your AI provider, and nothing to us.",
  ways: [
    {
      name: "Use our dashboard",
      text: "Sign up, run one command on your server, and create your first pod.",
      points: [
        "Your pods run on your machine",
        "The dashboard never holds your code",
        "We keep the dashboard up to date",
      ],
      action: { label: cta.label, href: cta.href },
    },
    {
      name: "Run everything yourself",
      text: "Host the dashboard too. It takes a small server and a Supabase project.",
      points: [
        "The same code, the same features",
        "Your accounts and settings stay with you",
        "Open source, under the AGPL-3.0",
      ],
      action: { label: "Get the code on GitHub", href: site.repositoryUrl },
    },
  ],
  later: {
    title: "Will it stay free?",
    text: "We may charge for the hosted dashboard one day. We'll tell you well before, and running it yourself stays free.",
  },
  help: {
    title: "Need a hand?",
    text: "With an installation, or with your security review:",
  },
} as const;

export const closing = {
  title: "Controlled access. Real isolation.",
  text: "Give your developers AI agents without giving away the machine.",
} as const;
