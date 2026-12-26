import type { ReactNode } from "react";
import {
  auditLog,
  closing,
  features,
  gateway,
  hero,
  itTeams,
  limits,
  lockdown,
  pricing,
  start,
} from "@/lib/content";
import { site } from "@/lib/site";
import { CodeWindow } from "./code-window";
import { LockdownScene } from "./lockdown-scene";
import { BlockedShot, PodsShot, RestoreShot, RoleShot } from "./product-shots";
import { RolesScene } from "./roles-scene";
import { SiteFooter } from "./site-footer";
import { SiteHeader } from "./site-header";
import { HeroParallax } from "./hero-parallax";
import { HeroSpace } from "./hero-space";
import { Station } from "./station";

const buttonBase =
  "btn-hover inline-flex h-12 items-center justify-center rounded-full px-7 text-sm font-medium";
const primaryButton = `${buttonBase} bg-brand-gradient text-brand-foreground shadow-sm`;
const secondaryButton = `${buttonBase} border border-border bg-card`;

// Hero buttons: the primary one glows a little, both carry an icon.
const heroPrimaryButton = `${buttonBase} bg-brand-gradient text-brand-foreground gap-2 shadow-[0_10px_28px_-8px_rgba(40,120,240,0.6)]`;
const heroSecondaryButton = `${secondaryButton} gap-2`;

const ICONS = {
  arrow: "M3 8h10M9 4l4 4-4 4",
  down: "M4 6l4 4 4-4",
  check: "M3.5 8.5l3 3 6-7",
  cross: "M4.5 4.5l7 7M11.5 4.5l-7 7",
};
// One per hero fact: a pod, the one way out, the log.
const FACT_ICONS = [
  "M4.5 14V8a3.5 3.5 0 0 1 7 0v6M3 14h10",
  "M3 2.5h6v11H3zM9 8h5M12 6l2 2-2 2",
  "M6 4h7M6 8h7M6 12h4M3 4h.01M3 8h.01M3 12h.01",
];

// One per feature told without a screen (the catalog, the key), and the log for the lockdown.
const MORE_ICONS = {
  catalog: "M8 2l5.5 3v6L8 14l-5.5-3V5zM2.5 5L8 8l5.5-3M8 8v6",
  log: "M6 4h7M6 8h7M6 12h4M3 4h.01M3 8h.01M3 12h.01",
  key: "M2.5 8a2.75 2.75 0 1 0 5.5 0a2.75 2.75 0 1 0-5.5 0M8 8h6M12 8v2.5",
};

// The values of an audit record that carry the story: who, where to, and what the proxy answered.
const LOG_TONES: Record<string, (value: unknown) => string> = {
  pod: () => "text-[#8fb3f9]",
  host: () => "text-white",
  repo: () => "text-white",
  outcome: (value) => (value === "refused" ? "text-[#f0847c]" : "text-[#5dd39e]"),
};

// One per lockdown fact: the git keys, the log, the extra boundary.
const FACT_MARKS = {
  key: MORE_ICONS.key,
  log: MORE_ICONS.log,
  layers: "M8 2l6 3-6 3-6-3zM2 8l6 3 6-3M2 11l6 3 6-3",
};

function Icon({ d, className }: { d: string; className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className ?? "size-4"}
    >
      <path d={d} />
    </svg>
  );
}

function Eyebrow({ children }: { children: ReactNode }) {
  return (
    <p className="text-brand-text font-mono text-xs tracking-[0.14em] uppercase">{children}</p>
  );
}

function Section({
  id,
  eyebrow,
  title,
  lead,
  children,
  className,
  centered,
}: {
  id: string;
  eyebrow: string;
  title: string;
  lead?: string;
  children: ReactNode;
  className?: string;
  /** Centres the heading over the content, for sections that are a symmetric grid. */
  centered?: boolean;
}) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className={className}>
      <div className="max-w-page mx-auto px-5 py-20 sm:py-28">
        <div className={centered ? "mx-auto flex max-w-3xl flex-col items-center text-center" : ""}>
          <Eyebrow>{eyebrow}</Eyebrow>
          <h2
            id={`${id}-title`}
            className="reveal mt-4 max-w-3xl text-3xl font-semibold tracking-[-0.03em] text-balance sm:text-4xl lg:text-[3.25rem] lg:leading-[1.05]"
          >
            {title}
          </h2>
          {lead ? (
            <p className="text-muted-foreground mt-5 max-w-2xl text-lg leading-relaxed text-pretty">
              {lead}
            </p>
          ) : null}
        </div>
        <div className="mt-12 lg:mt-16">{children}</div>
      </div>
    </section>
  );
}

/** The words beside a dashboard screen: what the screen is there to show. */
function ShotText({ title, text }: { title: string; text: string }) {
  return (
    <div>
      <h3 className="text-xl font-semibold tracking-tight">{title}</h3>
      <p className="text-muted-foreground mt-2 max-w-md text-[15px] leading-relaxed">{text}</p>
    </div>
  );
}

/** Fades a screen that runs past the bottom of its tile into the tile's own colour. */
function ShotFade({ from }: { from: string }) {
  return (
    <div
      aria-hidden="true"
      className={`pointer-events-none absolute inset-x-0 bottom-0 h-24 bg-gradient-to-t to-transparent ${from}`}
    />
  );
}

function Card({ title, mono, children }: { title: string; mono?: boolean; children: ReactNode }) {
  return (
    <div className="reveal border-border bg-card h-full rounded-2xl border p-6">
      <h3 className={mono ? "font-mono font-medium" : "font-medium"}>{title}</h3>
      <p className="text-muted-foreground mt-2 text-sm leading-relaxed">{children}</p>
    </div>
  );
}

// The page's one mark for a list row: allowed (green check), refused (red cross), or not built
// yet (a grey check). `onDark` picks the colours that read on navy.
const MARK_TONES = {
  yes: { light: "bg-[#34b27d]/15 text-[#1f8a5c]", dark: "bg-[#5dd39e]/15 text-[#5dd39e]" },
  no: { light: "bg-red-500/10 text-red-600", dark: "bg-[#f0847c]/15 text-[#f0847c]" },
  soon: { light: "bg-muted text-muted-foreground/60", dark: "bg-white/10 text-white/50" },
};

function Mark({
  kind = "yes",
  onDark,
  className,
}: {
  kind?: keyof typeof MARK_TONES;
  onDark?: boolean;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={`flex size-5 flex-none items-center justify-center rounded-full ${MARK_TONES[kind][onDark ? "dark" : "light"]} ${className ?? ""}`}
    >
      <Icon d={kind === "no" ? ICONS.cross : ICONS.check} className="size-3" />
    </span>
  );
}

// The page's chips, in two tones: `brand` names something the product has, `quiet` notes a
// status. `caps` sets a label in tracked capitals. (The featured plan's badge is the one solid one.)
const TAG_TONES = {
  brand: "border-[#2878f0]/15 bg-brand-soft text-brand-text",
  quiet: "border-border text-muted-foreground",
  solid: "border-transparent bg-brand-text text-white",
};

function Tag({
  tone = "brand",
  caps,
  className,
  children,
}: {
  tone?: keyof typeof TAG_TONES;
  caps?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-xs ${caps ? "tracking-[0.14em] uppercase" : ""} ${TAG_TONES[tone]} ${className ?? ""}`}
    >
      {children}
    </span>
  );
}

function FactStrip({ className }: { className?: string }) {
  return (
    <ul
      className={`flex flex-wrap items-center justify-center gap-x-6 gap-y-2 font-mono text-xs tracking-[0.1em] uppercase ${className ?? ""}`}
    >
      {hero.facts.map((fact, i) => (
        <li key={fact} className="flex items-center gap-6">
          {i > 0 ? (
            <span aria-hidden="true" className="text-border hidden sm:inline">
              /
            </span>
          ) : null}
          <span className="flex items-center gap-2">
            <Icon d={FACT_ICONS[i]} className="text-brand-text size-3.5" />
            {fact}
          </span>
        </li>
      ))}
    </ul>
  );
}

export default function Home() {
  return (
    <>
      <a
        href="#main"
        className="focus:bg-card sr-only focus:not-sr-only focus:absolute focus:top-4 focus:left-4 focus:z-10 focus:rounded-md focus:px-3 focus:py-2"
      >
        Skip to content
      </a>

      <SiteHeader />

      <main id="main">
        {/* Hero */}
        <section aria-labelledby="hero-title" className="relative overflow-hidden">
          <div
            aria-hidden="true"
            className="ribbon pointer-events-none absolute -top-44 -right-72 h-[560px] w-[1000px] rotate-[-16deg] rounded-full blur-[44px]"
            style={{
              background:
                "linear-gradient(90deg, rgba(40,120,240,0.16), rgba(101,84,232,0.20) 55%, rgba(224,86,184,0.12))",
            }}
          />
          <div
            aria-hidden="true"
            className="ribbon pointer-events-none absolute top-16 -right-40 h-[110px] w-[760px] rotate-[-16deg] rounded-full blur-[18px]"
            style={{
              background:
                "linear-gradient(90deg, rgba(40,120,240,0.28), rgba(101,84,232,0.30) 60%, rgba(224,86,184,0.18))",
            }}
          />
          <HeroSpace />

          <div className="max-w-page relative mx-auto flex flex-wrap items-center gap-14 px-5 pt-8 pb-14 sm:pt-10 lg:grid lg:grid-cols-2 lg:gap-10">
            <div className="min-w-0 flex-[1_1_440px]">
              <p className="hero-in hero-d1">
                <Tag caps className="gap-2.5">
                  <span aria-hidden="true" className="relative flex size-2">
                    <span className="absolute inline-flex size-full animate-ping rounded-full bg-[#5dd39e] opacity-60 motion-reduce:animate-none" />
                    <span className="relative inline-flex size-2 rounded-full bg-[#34b27d]" />
                  </span>
                  {hero.badge}
                </Tag>
              </p>
              <h1
                id="hero-title"
                className="hero-in hero-d2 mt-5 text-4xl font-semibold tracking-[-0.03em] text-pretty sm:text-5xl sm:leading-[1.04] lg:max-w-[9.3em] lg:text-[2.75rem] xl:max-w-none xl:text-6xl"
              >
                {hero.title}{" "}
                <span className="bg-brand-gradient bg-clip-text text-transparent">
                  {hero.twist}
                </span>
              </h1>
              <p className="hero-in hero-d3 text-muted-foreground mt-6 max-w-[30rem] text-lg leading-relaxed text-pretty xl:text-xl xl:leading-relaxed">
                {hero.lead}
              </p>
              <div className="hero-in hero-d4 mt-7 flex flex-wrap items-center gap-3">
                <a href={start.href} className={`group ${heroPrimaryButton}`}>
                  {start.label}
                  <Icon
                    d={ICONS.arrow}
                    className="size-4 transition-transform group-hover:translate-x-0.5"
                  />
                </a>
                <a href="#how-it-works" className={`group ${heroSecondaryButton}`}>
                  How it works
                  <Icon
                    d={ICONS.down}
                    className="text-muted-foreground size-4 transition-transform group-hover:translate-y-0.5"
                  />
                </a>
              </div>
              {/* The names the visitor is nervous about, at the moment of commitment: proof, not a footnote. */}
              <p className="hero-in hero-d4 mt-5 flex flex-wrap items-center gap-2">
                <span className="text-muted-foreground mr-1 font-mono text-xs tracking-[0.14em] uppercase">
                  {hero.agentsLabel}
                </span>
                {hero.agents.map((agent) => (
                  <Tag key={agent}>
                    <Icon d={ICONS.check} className="size-3 text-[#1f8a5c]" />
                    {agent}
                  </Tag>
                ))}
              </p>
            </div>
            <HeroParallax className="hero-in hero-d5 min-w-0 flex-[1_1_380px]">
              <Station />
            </HeroParallax>
          </div>

          <div className="border-border bg-card relative border-y">
            <div className="max-w-page mx-auto px-5 py-4">
              <FactStrip className="text-muted-foreground" />
            </div>
          </div>
        </section>

        <Section id="how-it-works" eyebrow="How it works" title="Roles once, pods for everyone">
          <RolesScene />
        </Section>

        {/* The lockdown, on navy: the page's centerpiece */}
        <section
          id="lockdown"
          data-header-dark
          aria-labelledby="lockdown-title"
          className="relative overflow-hidden bg-[#0b1020] text-[#edf0fa]"
        >
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -top-52 left-[10%] h-[420px] w-[640px] rounded-full bg-[rgba(40,120,240,0.14)] blur-[90px]"
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute right-[8%] -bottom-56 h-[420px] w-[640px] rounded-full bg-[rgba(101,84,232,0.14)] blur-[90px]"
          />
          <div className="max-w-page relative mx-auto px-5 py-24 sm:py-28">
            <p className="font-mono text-xs tracking-[0.14em] text-[#8fb3f9] uppercase">
              The lockdown
            </p>
            <h2
              id="lockdown-title"
              className="reveal mt-4 max-w-4xl text-3xl font-semibold tracking-[-0.03em] text-balance sm:text-4xl sm:leading-[1.15] lg:text-[3.25rem] lg:leading-[1.08]"
            >
              {lockdown.title} <span className="block text-[#7c86a8]">{lockdown.muted}</span>
            </h2>

            <div className="reveal mt-14">
              <LockdownScene />
            </div>

            <ul className="mt-14 grid gap-x-10 gap-y-10 md:grid-cols-3">
              {lockdown.facts.map((fact) => (
                <li key={fact.title} className="reveal border-t border-white/12 pt-6">
                  <span className="flex size-9 items-center justify-center rounded-xl bg-white/[0.06] text-[#8fb3f9]">
                    <Icon d={FACT_MARKS[fact.icon]} className="size-[18px]" />
                  </span>
                  <h3 className="mt-5 text-lg font-semibold tracking-tight">{fact.title}</h3>
                  <p className="mt-2 text-[15px] leading-relaxed text-[#9aa3c2]">{fact.text}</p>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <Section
          id="what-you-get"
          eyebrow="What you get"
          centered
          title={features.title}
          lead={features.lead}
        >
          <div className="grid gap-5 lg:grid-cols-2">
            {/* A role and its allowlist, on the form where both are set */}
            <div className="reveal border-border bg-muted relative overflow-hidden rounded-3xl border lg:col-span-2">
              <div className="grid gap-8 p-7 sm:grid-cols-2 sm:p-10 sm:pb-9">
                {[features.roles, features.allowlist].map((f) => (
                  <ShotText key={f.title} title={f.title} text={f.text} />
                ))}
              </div>
              <RoleShot className="pl-7 sm:px-10" />
            </div>

            {/* What is running, then how to go back */}
            <div className="reveal border-border bg-card relative flex flex-col gap-8 overflow-hidden rounded-3xl border p-7 pb-0 sm:p-10 sm:pb-0">
              <ShotText title={features.pods.title} text={features.pods.text} />
              <PodsShot className="max-h-[26rem]" />
              <ShotFade from="from-white" />
            </div>
            <div className="reveal border-border bg-card flex flex-col gap-8 overflow-hidden rounded-3xl border p-7 sm:p-10">
              <ShotText title={features.versions.title} text={features.versions.text} />
              <RestoreShot className="my-auto" />
            </div>

            {/* What the proxy refused, for someone to decide */}
            <div className="reveal border-border bg-muted grid items-center gap-8 overflow-hidden rounded-3xl border p-7 sm:p-10 lg:col-span-2 lg:grid-cols-[1fr_1.9fr]">
              <ShotText title={features.blocked.title} text={features.blocked.text} />
              <BlockedShot />
            </div>

            {/* The log: on the machine, not in the dashboard */}
            <div className="reveal border-border bg-card grid items-center gap-8 overflow-hidden rounded-3xl border p-7 sm:p-10 lg:col-span-2 lg:grid-cols-[1fr_1.9fr]">
              <ShotText title={features.log.title} text={features.log.text} />
              <CodeWindow
                title={auditLog.window}
                className="min-w-0 text-xs leading-relaxed shadow-[0_20px_44px_-24px_rgba(11,16,32,0.5)]"
              >
                <div className="space-y-2.5 p-5">
                  <p className="break-words">
                    <span className="text-[#8fb3f9] select-none">$ </span>
                    {auditLog.command}
                  </p>
                  {auditLog.records.map((record) => (
                    <p key={record.time} className="break-words text-[#9aa3c2]">
                      {"{"}
                      {Object.entries(record).map(([key, value], i) => (
                        <span key={key}>
                          {i > 0 ? ", " : null}
                          <span className="text-[#7c86a8]">&quot;{key}&quot;: </span>
                          <span className={LOG_TONES[key]?.(value) ?? "text-[#d7def5]"}>
                            {JSON.stringify(value)}
                          </span>
                        </span>
                      ))}
                      {"}"}
                    </p>
                  ))}
                </div>
              </CodeWindow>
            </div>

            {/* And what crosses to the dashboard: the title's "not surveillance", itemised */}
            <div className="reveal border-border bg-card overflow-hidden rounded-3xl border lg:col-span-2">
              <h3 className="px-7 pt-7 text-xl font-semibold tracking-tight sm:px-10 sm:pt-10">
                {features.boundary.title}
              </h3>
              <div className="mt-7 grid sm:grid-cols-2">
                <div className="border-border border-t px-7 py-7 sm:px-10">
                  <h4 className="font-medium">{features.boundary.sends}</h4>
                  <ul className="mt-4 space-y-2.5 text-sm">
                    {itTeams.sends.map((x) => (
                      <li key={x} className="flex items-center gap-3">
                        <Mark />
                        {x}
                      </li>
                    ))}
                  </ul>
                </div>
                <div className="bg-[#0b1020] px-7 py-7 text-[#edf0fa] sm:px-10">
                  <h4 className="font-medium">{features.boundary.never}</h4>
                  <ul className="mt-4 space-y-2.5 text-sm">
                    {itTeams.neverSends.map((x) => (
                      <li key={x} className="flex items-center gap-3">
                        <Mark kind="no" onDark />
                        {x}
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            </div>

            <ul className="reveal grid gap-x-10 gap-y-8 pt-6 sm:grid-cols-2 lg:col-span-2">
              {features.more.map((f) => (
                <li key={f.title} className="flex gap-4">
                  <span className="bg-brand-soft text-brand-text flex size-9 flex-none items-center justify-center rounded-xl">
                    <Icon d={MORE_ICONS[f.icon]} className="size-[18px]" />
                  </span>
                  <div>
                    <h3 className="font-medium">{f.title}</h3>
                    <p className="text-muted-foreground mt-1.5 text-sm leading-relaxed">{f.text}</p>
                  </div>
                </li>
              ))}
            </ul>
          </div>
          <p className="text-muted-foreground mt-8 text-xs">{features.shotsNote}</p>

          <div className="reveal border-border bg-card relative mt-14 flex flex-wrap items-center gap-10 overflow-hidden rounded-3xl border p-10">
            <div
              aria-hidden="true"
              className="pointer-events-none absolute -top-36 -right-28 h-80 w-[480px] rounded-full blur-[60px]"
              style={{
                background: "linear-gradient(90deg, rgba(40,120,240,0.10), rgba(101,84,232,0.12))",
              }}
            />
            <div className="relative min-w-0 flex-[1_1_380px]">
              <p className="text-brand-text flex items-center gap-3 font-mono text-xs tracking-[0.14em] uppercase">
                <Tag tone="quiet" caps>
                  {gateway.badge}
                </Tag>
                {gateway.name}
              </p>
              <h3 className="mt-4 text-2xl font-semibold tracking-tight">{gateway.title}</h3>
              <p className="text-muted-foreground mt-3 max-w-lg text-[15px]">{gateway.text}</p>
            </div>
            <CodeWindow
              title="gateway · policy"
              className="relative min-w-0 flex-[1_1_320px] text-xs leading-loose"
            >
              <div className="p-5">
                <div>
                  <span className="text-[#5dd39e]">allow</span> {gateway.policy.allow}
                </div>
                <div>
                  <span className="text-[#f0847c]">deny</span> {gateway.policy.deny}
                </div>
                <div className="mt-2 text-[#9aa3c2]">spend · {gateway.policy.spend}</div>
                <div>{gateway.policy.spendExample}</div>
              </div>
            </CodeWindow>
          </div>
        </Section>

        <Section
          id="for-it"
          eyebrow="For IT teams"
          title="What runs on your server"
          lead={itTeams.lead}
          className="bg-muted border-border border-t"
        >
          <CodeWindow
            title="your server"
            className="reveal text-sm shadow-[0_20px_44px_-24px_rgba(11,16,32,0.5)]"
          >
            <pre className="px-5 py-5 font-mono break-words whitespace-pre-wrap">
              <code>
                <span className="text-[#8fb3f9] select-none">$ </span>
                {itTeams.command}
              </code>
            </pre>
          </CodeWindow>
          <p className="text-muted-foreground mt-3 text-sm">
            An example: the dashboard shows the real command, with your own enrollment token. You
            can download the script and read it first.
          </p>
          <ul className="mt-5 flex flex-wrap gap-2">
            {itTeams.platform.map((p) => (
              <li key={p}>
                <Tag>{p}</Tag>
              </li>
            ))}
          </ul>

          <ul className="mt-14 grid gap-5 sm:grid-cols-3">
            {itTeams.runs.map((r) => (
              <li key={r.name}>
                <Card title={r.name} mono>
                  {r.text}
                </Card>
              </li>
            ))}
          </ul>

          <div className="mt-10">
            <h3 className="text-muted-foreground font-mono text-xs font-medium tracking-[0.1em] uppercase">
              Current limits
            </h3>
            <ul className="text-muted-foreground mt-4 grid gap-x-10 gap-y-2 text-sm sm:grid-cols-2">
              {limits.map((l) => (
                <li key={l} className="flex gap-3">
                  <span
                    aria-hidden="true"
                    className="bg-muted-foreground/40 mt-2 size-1 flex-none rounded-full"
                  />
                  {l}
                </li>
              ))}
            </ul>
          </div>
        </Section>

        <Section id="pricing" eyebrow="Pricing" title={pricing.title} lead={pricing.lead} centered>
          <ul className="grid gap-5 lg:grid-cols-3">
            {pricing.plans.map((plan) => {
              const featured = "badge" in plan;
              const href =
                plan.action === "contact"
                  ? `mailto:${site.contactEmail}?subject=Podded%20${plan.name}`
                  : start.href;
              return (
                <li
                  key={plan.name}
                  className={`reveal relative flex flex-col rounded-2xl border p-7 ${
                    featured
                      ? "border-transparent shadow-[0_24px_60px_-28px_rgba(40,120,240,0.55)]"
                      : "border-border bg-card"
                  }`}
                  style={
                    featured
                      ? {
                          background:
                            "linear-gradient(var(--card), var(--card)) padding-box, var(--brand-gradient) border-box",
                        }
                      : undefined
                  }
                >
                  {featured ? (
                    <Tag tone="solid" className="absolute -top-3 left-7">
                      {plan.badge}
                    </Tag>
                  ) : null}
                  <h3 className="text-lg font-semibold">{plan.name}</h3>
                  <p className="text-muted-foreground mt-1 min-h-10 text-sm">{plan.audience}</p>
                  <p className="mt-5">
                    <span className="block text-5xl font-semibold tracking-[-0.03em]">
                      {plan.price}
                    </span>
                    <span className="text-muted-foreground mt-1 block text-sm">{plan.per}</span>
                  </p>
                  <p className="text-muted-foreground mt-1 min-h-4 text-xs">
                    {"detail" in plan ? plan.detail : null}
                  </p>
                  <a
                    href={href}
                    className={`mt-6 w-full ${featured ? primaryButton : secondaryButton}`}
                  >
                    {pricing.actions[plan.action]}
                  </a>
                  <ul className="border-border mt-7 grid gap-3 border-t pt-6 text-sm">
                    {plan.features.map((feature) => {
                      const coming = "coming" in feature;
                      return (
                        <li key={feature.text} className="flex items-start gap-3">
                          <Mark kind={coming ? "soon" : "yes"} />
                          <span className={coming ? "text-muted-foreground" : undefined}>
                            {feature.text}
                          </span>
                          {coming ? (
                            <Tag tone="quiet" caps className="-my-0.5 ml-auto flex-none">
                              {pricing.coming}
                            </Tag>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                </li>
              );
            })}
          </ul>
          <ul className="mt-12 grid gap-8 sm:grid-cols-2">
            {pricing.notes.map((note) => (
              <li key={note.title} className="reveal">
                <h3 className="font-medium">{note.title}</h3>
                <p className="text-muted-foreground mt-1.5 text-sm leading-relaxed">{note.text}</p>
              </li>
            ))}
          </ul>
        </Section>

        <section aria-labelledby="closing-title" className="px-5 py-16 sm:py-24">
          <div
            data-header-dark
            className="reveal relative mx-auto max-w-[calc(var(--container-page)-2.5rem)] overflow-hidden rounded-3xl bg-[#0b1020] px-6 py-20 text-center text-[#edf0fa] sm:px-12 lg:py-28"
          >
            <div
              aria-hidden="true"
              className="pointer-events-none absolute -top-40 -left-20 h-80 w-[520px] rounded-full bg-[rgba(40,120,240,0.22)] blur-[80px]"
            />
            <div
              aria-hidden="true"
              className="pointer-events-none absolute -right-20 -bottom-44 h-80 w-[520px] rounded-full bg-[rgba(101,84,232,0.22)] blur-[80px]"
            />
            <div className="relative">
              <h2
                id="closing-title"
                className="text-3xl font-semibold tracking-[-0.03em] text-balance sm:text-4xl lg:text-6xl"
              >
                {closing.title}
              </h2>
              <p className="mt-5 text-lg text-[#9aa3c2]">{closing.text}</p>
              <a href={start.href} className={`${primaryButton} mt-8`}>
                {start.label}
              </a>
              <p className="mt-8 text-sm text-[#9aa3c2]">
                Feedback is very welcome:{" "}
                <a href={`mailto:${site.contactEmail}`} className="text-[#8fb3f9] underline">
                  {site.contactEmail}
                </a>
              </p>
            </div>
          </div>
        </section>
      </main>

      <SiteFooter />
    </>
  );
}
