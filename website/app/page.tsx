import type { ReactNode } from "react";
import {
  closing,
  comparison,
  crossing,
  features,
  gateway,
  hero,
  itTeams,
  limits,
  lockdown,
  pricing,
  roleConsole,
  start,
} from "@/lib/content";
import { site } from "@/lib/site";
import { Activity } from "./activity";
import { AirlockScene } from "./airlock-scene";
import { CodeWindow } from "./code-window";
import { Crossing } from "./crossing";
import { Night } from "./night";
import { LockdownScene } from "./lockdown-scene";
import { Dome, Robot, RobotDefs } from "./robot";
import { RoleConsole } from "./role-console";
import { RolesScene } from "./roles-scene";
import { SiteFooter } from "./site-footer";
import { SiteHeader } from "./site-header";

const buttonBase =
  "btn-hover inline-flex h-12 items-center justify-center rounded-xl px-6 text-base font-semibold";
const primaryButton = `${buttonBase} bg-brand text-brand-foreground`;
const secondaryButton = `${buttonBase} border border-border bg-card`;
const nightButton = `${buttonBase} border border-[#47547f] hover:border-[#f3f5fc]`;

const ICONS = {
  check: "M3.5 8.5l3 3 6-7",
  cross: "M4.5 4.5l7 7M11.5 4.5l-7 7",
};

// One per feature told in words alone, and the log for the lockdown.
const MORE_ICONS = {
  back: "M6.5 3.5L3 7l3.5 3.5M3 7h6.5a3.5 3.5 0 0 1 0 7H7",
  catalog: "M8 2l5.5 3v6L8 14l-5.5-3V5zM2.5 5L8 8l5.5-3M8 8v6",
  log: "M6 4h7M6 8h7M6 12h4M3 4h.01M3 8h.01M3 12h.01",
  key: "M2.5 8a2.75 2.75 0 1 0 5.5 0a2.75 2.75 0 1 0-5.5 0M8 8h6M12 8v2.5",
};

// One per lockdown fact: the git keys, the log, the secret swapped in on the way out.
const FACT_MARKS = {
  key: MORE_ICONS.key,
  log: MORE_ICONS.log,
  swap: "M2.5 5.5h10M9.5 2.5l3 3-3 3M13.5 10.5h-10M6.5 7.5l-3 3 3 3",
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
  return <p className="text-brand-text text-[15px] font-medium">{children}</p>;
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
  eyebrow?: string;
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
          {eyebrow ? <Eyebrow>{eyebrow}</Eyebrow> : null}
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

/** The heading of a full-width scene on navy. */
function Panel({ title, text }: { title: string; text: string }) {
  return (
    <div className="p-7 sm:p-10">
      <h3 className="max-w-2xl text-2xl font-semibold tracking-tight text-balance sm:text-4xl sm:tracking-[-0.03em]">
        {title}
      </h3>
      <p className="mt-3 max-w-2xl text-base leading-relaxed text-[#9aa3c2] sm:text-lg">{text}</p>
    </div>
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
// status. (The featured plan's badge is the one solid one.)
const TAG_TONES = {
  brand: "border-transparent bg-brand-soft text-brand-text",
  quiet: "border-border text-muted-foreground",
  solid: "border-transparent bg-brand text-brand-foreground",
};

function Tag({
  tone = "brand",
  className,
  children,
}: {
  tone?: keyof typeof TAG_TONES;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium ${TAG_TONES[tone]} ${className ?? ""}`}
    >
      {children}
    </span>
  );
}

/** One side of the comparison: where the agent runs, drawn, then what it can reach from there. */
function Reach({ where }: { where: "laptop" | "pod" }) {
  const sealed = where === "pod";
  return (
    <div
      className={`reveal overflow-hidden rounded-3xl ${
        sealed ? "bg-[#0b1020] text-[#edf0fa]" : "border-border border bg-[#e6ebf7]"
      }`}
    >
      <svg
        viewBox={sealed ? "60 24 440 428" : "60 24 440 452"}
        aria-hidden="true"
        className={`block h-64 w-full sm:h-80 ${sealed ? "text-[#62d99a]" : "text-brand"}`}
        preserveAspectRatio="xMidYMax meet"
      >
        <RobotDefs id={where} />
        {sealed ? (
          <Dome id={where} name="" />
        ) : (
          <>
            <Robot id={where} />
            <path d="M-400 462h1400v60H-400z" fill="#c3cde6" />
          </>
        )}
      </svg>
      <div className={`p-7 sm:p-10 ${sealed ? "bg-[#121a33]" : "bg-card"}`}>
        <h3 className="text-2xl font-semibold tracking-tight">{comparison[where]}</h3>
        <dl className="mt-5">
          {comparison.rows.map((row) => (
            <div
              key={row.what}
              className={`grid gap-x-4 gap-y-1 border-t py-3.5 sm:grid-cols-[7.5rem_1fr] ${
                sealed ? "border-white/12" : "border-border"
              }`}
            >
              <dt className={sealed ? "text-[#9aa3c2]" : "text-muted-foreground"}>{row.what}</dt>
              <dd className="font-medium">{row[where]}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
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
        {/* The first screen, at night: it runs up behind the header, which is dark over it */}
        <section
          data-header-dark
          aria-labelledby="hero-title"
          className="relative isolate -mt-[68px] overflow-hidden bg-[#0b1020] text-[#f3f5fc]"
        >
          <Night />
          <div className="max-w-page mx-auto grid items-center gap-x-10 gap-y-8 px-5 pt-24 pb-8 sm:pt-28 lg:min-h-[min(100svh,60rem)] lg:grid-cols-[5fr_8fr] lg:pt-[72px]">
            <div className="min-w-0">
              <h1
                id="hero-title"
                className="hero-in hero-d1 text-[2.4rem] leading-[1.03] font-semibold tracking-[-0.04em] sm:text-5xl lg:text-[clamp(2.6rem,4.1vw,3.75rem)]"
              >
                {hero.title} <span className="block">{hero.twist}</span>
              </h1>
              <p className="hero-in hero-d2 mt-5 max-w-[34em] text-lg leading-relaxed text-[#b3bcd6]">
                {hero.lead}
              </p>
              <div className="hero-in hero-d3 mt-7 flex flex-wrap gap-3 max-sm:flex-col">
                <a href={start.href} className={primaryButton}>
                  {start.label}
                </a>
                <a href={hero.security.href} className={nightButton}>
                  {hero.security.label}
                </a>
              </div>
              <p className="hero-in hero-d4 mt-6 text-[15px] text-[#b3bcd6]">
                Runs{" "}
                {hero.agents.map((agent, i) => (
                  <span key={agent}>
                    {i === 0 ? null : i === hero.agents.length - 1 ? " and " : ", "}
                    <strong className="font-medium text-[#f3f5fc]">{agent}</strong>
                  </span>
                ))}
              </p>
            </div>
            <div className="hero-in hero-d3 w-full max-w-3xl min-w-0 lg:max-w-none">
              <AirlockScene />
            </div>
          </div>
        </section>

        <Section id="reach" title={comparison.title} lead={comparison.lead} centered>
          <div className="grid gap-5 lg:grid-cols-2">
            <Reach where="laptop" />
            <Reach where="pod" />
          </div>
        </Section>

        <Section
          id="how-it-works"
          eyebrow="How it works"
          title="Roles once, pods for everyone"
          className="bg-muted border-border border-t"
        >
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
            className="pointer-events-none absolute right-[8%] -bottom-56 h-[420px] w-[640px] rounded-full bg-[rgba(40,120,240,0.14)] blur-[90px]"
          />
          <div className="max-w-page relative mx-auto px-5 py-24 sm:py-28">
            <p className="text-brand text-[15px] font-medium">The lockdown</p>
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
                  <span className="text-brand flex size-9 items-center justify-center rounded-xl bg-white/[0.06]">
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
            {/* A role to play with: what the admin decides, and the pods that follow */}
            <div className="reveal overflow-hidden rounded-3xl bg-[#0b1020] text-[#edf0fa] lg:col-span-2">
              <Panel title={roleConsole.title} text={roleConsole.text} />
              <RoleConsole />
            </div>

            {/* What the admin sees of the work, and the log that stays on the machine */}
            <Activity />

            {/* What crosses to the dashboard: the title's "not surveillance", acted out */}
            <div className="reveal overflow-hidden rounded-3xl bg-[#0b1020] text-[#edf0fa] lg:col-span-2">
              <Panel title={crossing.title} text={crossing.text} />
              <Crossing />
            </div>

            <ul className="reveal grid gap-x-10 gap-y-8 pt-8 md:grid-cols-3 lg:col-span-2">
              {features.more.map((f) => (
                <li key={f.title}>
                  <span className="bg-brand-soft text-brand-text flex size-9 items-center justify-center rounded-xl">
                    <Icon d={MORE_ICONS[f.icon]} className="size-[18px]" />
                  </span>
                  <h3 className="mt-4 text-lg font-semibold tracking-tight">{f.title}</h3>
                  <p className="text-muted-foreground mt-1.5 text-[15px] leading-relaxed">
                    {f.text}
                  </p>
                </li>
              ))}
            </ul>
          </div>

          <div className="reveal border-border bg-card relative mt-14 flex flex-wrap items-center gap-10 overflow-hidden rounded-3xl border p-10">
            <div
              aria-hidden="true"
              className="pointer-events-none absolute -top-36 -right-28 h-80 w-[480px] rounded-full blur-[60px]"
              style={{ background: "rgba(255,194,75,0.16)" }}
            />
            <div className="relative min-w-0 flex-[1_1_380px]">
              <p className="text-brand-text flex items-center gap-3 text-[15px] font-medium">
                <Tag tone="quiet">{gateway.badge}</Tag>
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
            <h3 className="text-lg font-semibold tracking-tight">Current limits</h3>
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
              const quiet = featured ? "text-[#9aa3c2]" : "text-muted-foreground";
              const href =
                plan.action === "contact"
                  ? `mailto:${site.contactEmail}?subject=Podded%20${plan.name}`
                  : start.href;
              return (
                <li
                  key={plan.name}
                  className={`reveal relative flex flex-col rounded-2xl border p-7 ${
                    featured
                      ? "border-transparent bg-[#0b1020] text-[#edf0fa]"
                      : "border-border bg-card"
                  }`}
                >
                  {featured ? (
                    <Tag tone="solid" className="absolute -top-3 left-7">
                      {plan.badge}
                    </Tag>
                  ) : null}
                  <h3 className="text-lg font-semibold">{plan.name}</h3>
                  <p className={`${quiet} mt-1 min-h-10 text-sm`}>{plan.audience}</p>
                  <p className="mt-5">
                    <span className="block text-5xl font-semibold tracking-[-0.03em]">
                      {plan.price}
                    </span>
                    <span className={`${quiet} mt-1 block text-sm`}>{plan.per}</span>
                  </p>
                  <p className={`${quiet} mt-1 min-h-4 text-xs`}>
                    {"detail" in plan ? plan.detail : null}
                  </p>
                  <a
                    href={href}
                    className={`mt-6 w-full ${featured ? primaryButton : secondaryButton}`}
                  >
                    {pricing.actions[plan.action]}
                  </a>
                  <ul
                    className={`mt-7 grid gap-3 border-t pt-6 text-sm ${featured ? "border-white/12" : "border-border"}`}
                  >
                    {plan.features.map((feature) => {
                      const coming = "coming" in feature;
                      return (
                        <li key={feature.text} className="flex items-start gap-3">
                          <Mark kind={coming ? "soon" : "yes"} onDark={featured} />
                          <span className={coming ? quiet : undefined}>{feature.text}</span>
                          {coming ? (
                            <Tag tone="quiet" className="-my-0.5 ml-auto flex-none">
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
            className="reveal relative isolate mx-auto max-w-[calc(var(--container-page)-2.5rem)] overflow-hidden rounded-3xl bg-[#0b1020] px-6 pt-20 text-center text-[#edf0fa] sm:px-12 lg:pt-28"
          >
            <Night stars={false} />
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
                <a href={`mailto:${site.contactEmail}`} className="text-brand underline">
                  {site.contactEmail}
                </a>
              </p>
              <svg
                viewBox="60 40 440 400"
                aria-hidden="true"
                className="mx-auto mt-10 block w-full max-w-sm text-[#62d99a]"
              >
                <RobotDefs id="closing" />
                <Dome id="closing" name="" />
              </svg>
            </div>
          </div>
        </section>
      </main>

      <SiteFooter />
    </>
  );
}
