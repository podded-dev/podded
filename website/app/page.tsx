import type { ReactNode } from "react";
import {
  closing,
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
  story,
  team,
} from "@/lib/content";
import { site } from "@/lib/site";
import { Activity } from "./activity";
import { AirlockScene } from "./airlock-scene";
import { BudgetScene } from "./budget-scene";
import { Crossing } from "./crossing";
import { Night } from "./night";
import { LockdownScene } from "./lockdown-scene";
import { RoleConsole } from "./role-console";
import { ServerScene } from "./server-scene";
import { SiteFooter } from "./site-footer";
import { SiteHeader } from "./site-header";
import { StepsScene } from "./steps-scene";
import { TeamScene } from "./team-scene";

const buttonBase =
  "btn-hover inline-flex h-12 items-center justify-center rounded-lg px-6 text-base font-medium";
// The page's section titles: large and light, set to the left.
const TITLE =
  "reveal max-w-4xl text-[2.5rem] leading-[1.02] font-normal tracking-[-0.045em] text-balance sm:text-6xl lg:text-[4.5rem]";
const primaryButton = `${buttonBase} bg-brand text-brand-foreground`;
const secondaryButton = `${buttonBase} border border-border bg-card`;
const nightButton = `${buttonBase} border border-[#5b5850] hover:border-[#f7f5f0]`;

const ICONS = {
  check: "M3.5 8.5l3 3 6-7",
};

// One per feature told in words alone.
const MORE_ICONS = {
  back: "M6.5 3.5L3 7l3.5 3.5M3 7h6.5a3.5 3.5 0 0 1 0 7H7",
  catalog: "M8 2l5.5 3v6L8 14l-5.5-3V5zM2.5 5L8 8l5.5-3M8 8v6",
  key: "M2.5 8a2.75 2.75 0 1 0 5.5 0a2.75 2.75 0 1 0-5.5 0M8 8h6M12 8v2.5",
};

// One per lockdown fact: the git keys, the secret swapped in on the way out, the installer's own test.
const FACT_MARKS = {
  key: MORE_ICONS.key,
  check: ICONS.check,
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
  return <p className="text-brand-text text-base">{children}</p>;
}

function Section({
  id,
  eyebrow,
  title,
  lead,
  children,
  className,
}: {
  id: string;
  eyebrow?: string;
  title: string;
  lead?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className={className}>
      <div className="max-w-page mx-auto px-5 py-24 sm:py-36">
        <div>
          {eyebrow ? <Eyebrow>{eyebrow}</Eyebrow> : null}
          <h2 id={`${id}-title`} className={`${TITLE} ${eyebrow ? "mt-5" : ""}`}>
            {title}
          </h2>
          {lead ? (
            <p className="text-muted-foreground mt-6 max-w-2xl text-lg leading-relaxed text-pretty sm:text-xl sm:leading-relaxed">
              {lead}
            </p>
          ) : null}
        </div>
        <div className="mt-12 lg:mt-16">{children}</div>
      </div>
    </section>
  );
}

/** The heading of a full-width scene, on black unless `onLight`. */
function Panel({ title, text, onLight }: { title: string; text: string; onLight?: boolean }) {
  return (
    <div className="p-7 sm:p-10">
      <h3 className="max-w-3xl text-3xl leading-[1.08] font-normal tracking-[-0.035em] text-balance sm:text-5xl">
        {title}
      </h3>
      <p
        className={`mt-3 max-w-2xl text-base leading-relaxed sm:text-lg ${onLight ? "text-muted-foreground" : "text-[#a3a097]"}`}
      >
        {text}
      </p>
    </div>
  );
}

/** The mark of a list row: a green check. */
function Check({ onDark }: { onDark?: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={`mt-0.5 flex size-5 flex-none items-center justify-center rounded-full ${
        onDark ? "bg-[#5dd39e]/15 text-[#5dd39e]" : "bg-[#34b27d]/15 text-[#1f8a5c]"
      }`}
    >
      <Icon d={ICONS.check} className="size-3" />
    </span>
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
          className="relative isolate -mt-[68px] overflow-hidden bg-[#111110] text-[#f7f5f0]"
        >
          <Night />
          <div className="max-w-page mx-auto px-5 pt-28 pb-8 sm:pt-32">
            <h1
              id="hero-title"
              className="hero-in hero-d1 text-[2.75rem] leading-[1.02] font-normal tracking-[-0.05em] sm:text-6xl lg:text-[clamp(2.9rem,4.7vw,4.25rem)]"
            >
              <span className="text-[#a3a097]">{hero.title}</span>{" "}
              <span className="block">{hero.twist}</span>
            </h1>
            <div className="mt-8 grid items-start gap-x-14 gap-y-10 lg:mt-6 lg:grid-cols-[4fr_6fr]">
              <div className="min-w-0 lg:pt-10">
                <p className="hero-in hero-d2 max-w-[30em] text-lg leading-relaxed text-[#bebab0] sm:text-xl sm:leading-relaxed">
                  <strong className="font-medium text-[#f7f5f0]">{hero.promise}</strong> {hero.lead}
                </p>
                <div className="hero-in hero-d3 mt-7 flex flex-wrap gap-3 max-sm:flex-col">
                  <a href={start.href} className={primaryButton}>
                    {start.label}
                  </a>
                  <a href={hero.security.href} className={nightButton}>
                    {hero.security.label}
                  </a>
                </div>
                <p className="hero-in hero-d4 mt-6 text-[15px] text-[#bebab0]">
                  Runs{" "}
                  {hero.agents.map((agent, i) => (
                    <span key={agent}>
                      {i === 0 ? null : i === hero.agents.length - 1 ? " and " : ", "}
                      <strong className="font-medium text-[#f7f5f0]">{agent}</strong>
                    </span>
                  ))}
                </p>
              </div>
              <div className="hero-in hero-d3 w-full max-w-3xl min-w-0 lg:max-w-none">
                <AirlockScene />
              </div>
            </div>
          </div>
        </section>

        <Section id="one-place" title={team.title} lead={team.lead}>
          <TeamScene />
        </Section>

        <Section
          id="how-it-works"
          eyebrow="How it works"
          title={story.title}
          className="bg-muted border-border border-t"
        >
          <StepsScene />
        </Section>

        {/* The lockdown, on black: the claim that matters most, for the visitor to test */}
        <section
          id="lockdown"
          data-header-dark
          aria-labelledby="lockdown-title"
          className="bg-[#111110] text-[#f7f5f0]"
        >
          <div className="max-w-page mx-auto px-5 py-24 sm:py-36">
            <p className="text-brand text-base">The lockdown</p>
            <h2 id="lockdown-title" className={`${TITLE} mt-5`}>
              {lockdown.title}
            </h2>
            <p className="mt-6 max-w-2xl text-lg leading-relaxed text-[#bebab0] sm:text-xl">
              {lockdown.lead}
            </p>

            <div className="reveal mt-12 lg:mt-16">
              <LockdownScene />
            </div>
            <p className="mt-10 text-base leading-relaxed text-[#a3a097]">
              {lockdown.limit.text}{" "}
              <a
                href={lockdown.limit.href}
                className="text-[#f7f5f0] underline decoration-[#5b5850] underline-offset-4 hover:decoration-[#f7f5f0]"
              >
                {lockdown.limit.link}
              </a>
            </p>

            <ul className="mt-14 grid gap-x-10 gap-y-10 md:grid-cols-3">
              {lockdown.facts.map((fact) => (
                <li key={fact.title} className="reveal border-t border-white/12 pt-6">
                  <span className="text-brand flex size-9 items-center justify-center rounded-lg bg-white/[0.06]">
                    <Icon d={FACT_MARKS[fact.icon]} className="size-[18px]" />
                  </span>
                  <h3 className="mt-5 text-lg font-medium tracking-tight">{fact.title}</h3>
                  <p className="mt-2 text-[15px] leading-relaxed text-[#a3a097]">{fact.text}</p>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <Section
          id="what-you-get"
          eyebrow="What you get"
          title={features.title}
          lead={features.lead}
        >
          <div className="grid gap-5 lg:grid-cols-2">
            {/* A role to play with: what the admin decides, and the pods that follow */}
            <div className="reveal overflow-hidden rounded-xl bg-[#111110] text-[#f7f5f0] lg:col-span-2">
              <Panel title={roleConsole.title} text={roleConsole.text} />
              <RoleConsole />
            </div>

            {/* What the admin sees of the work, and the log that stays on the machine */}
            <Activity />

            {/* What crosses to the dashboard: the title's "not surveillance", acted out */}
            <div className="reveal overflow-hidden rounded-xl bg-[#111110] text-[#f7f5f0] lg:col-span-2">
              <Panel title={crossing.title} text={crossing.text} />
              <Crossing />
            </div>

            {/* What agents may spend, and what happens when they have */}
            <div className="reveal border-border bg-muted overflow-hidden rounded-xl border lg:col-span-2">
              <Panel title={gateway.title} text={gateway.text} onLight />
              <BudgetScene />
            </div>

            <ul className="reveal grid gap-x-10 gap-y-8 pt-8 md:grid-cols-3 lg:col-span-2">
              {features.more.map((f) => (
                <li key={f.title}>
                  <span className="bg-brand-soft text-brand-text flex size-9 items-center justify-center rounded-lg">
                    <Icon d={MORE_ICONS[f.icon]} className="size-[18px]" />
                  </span>
                  <h3 className="mt-4 text-lg font-medium tracking-tight">{f.title}</h3>
                  <p className="text-muted-foreground mt-1.5 text-[15px] leading-relaxed">
                    {f.text}
                  </p>
                </li>
              ))}
            </ul>
          </div>
        </Section>

        <Section
          id="for-it"
          eyebrow="For IT teams"
          title="What runs on your server"
          lead={itTeams.lead}
          className="bg-muted border-border border-t"
        >
          <div className="reveal">
            <ServerScene />
          </div>

          <div className="mt-14 grid gap-x-14 gap-y-12 lg:grid-cols-[1.5fr_1fr]">
            <div className="min-w-0">
              <h3 className="text-2xl font-medium tracking-tight">{itTeams.install.title}</h3>
              <p className="text-muted-foreground mt-2 text-base leading-relaxed">
                {itTeams.install.text}
              </p>
              <pre className="mt-5 rounded-lg bg-[#111110] p-5 font-mono text-sm leading-relaxed break-words whitespace-pre-wrap text-[#f7f5f0] sm:p-6">
                <code>
                  <span className="text-brand select-none">$ </span>
                  {itTeams.command}
                </code>
              </pre>
              <ul className="mt-5 flex flex-wrap gap-x-6 gap-y-2 font-medium">
                {itTeams.install.needs.map((need) => (
                  <li key={need} className="flex items-center gap-2.5">
                    <span aria-hidden="true" className="bg-brand size-1.5 rounded-full" />
                    {need}
                  </li>
                ))}
              </ul>
              <p className="text-muted-foreground mt-5 text-base leading-relaxed">
                {itTeams.install.remove}
              </p>
            </div>
            <div className="min-w-0">
              <h3 className="text-2xl font-medium tracking-tight">Current limits</h3>
              <ul className="mt-3">
                {limits.map((limit) => (
                  <li
                    key={limit}
                    className="border-border border-t py-3.5 text-base leading-relaxed first:border-t-0"
                  >
                    {limit}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </Section>

        <Section id="pricing" eyebrow="Pricing" title={pricing.title} lead={pricing.lead}>
          <ul className="grid gap-5 lg:grid-cols-2">
            {pricing.ways.map((way, i) => {
              const hosted = i === 0;
              return (
                <li
                  key={way.name}
                  className={`reveal flex flex-col rounded-xl p-7 sm:p-10 ${
                    hosted ? "bg-[#111110] text-[#f7f5f0]" : "border-border bg-card border"
                  }`}
                >
                  <h3 className="text-2xl font-medium tracking-tight sm:text-3xl">{way.name}</h3>
                  <p
                    className={`mt-3 text-base leading-relaxed sm:text-lg ${hosted ? "text-[#a3a097]" : "text-muted-foreground"}`}
                  >
                    {way.text}
                  </p>
                  <ul className="mt-7 mb-9 grid gap-3.5">
                    {way.points.map((point) => (
                      <li key={point} className="flex items-start gap-3">
                        <Check onDark={hosted} />
                        {point}
                      </li>
                    ))}
                  </ul>
                  <a
                    href={way.action.href}
                    className={`mt-auto ${hosted ? primaryButton : secondaryButton}`}
                  >
                    {way.action.label}
                  </a>
                </li>
              );
            })}
          </ul>
          <div className="mt-12 grid gap-8 sm:grid-cols-2">
            <div className="reveal">
              <h3 className="text-lg font-medium tracking-tight">{pricing.later.title}</h3>
              <p className="text-muted-foreground mt-1.5 max-w-lg text-base leading-relaxed">
                {pricing.later.text}
              </p>
            </div>
            <div className="reveal">
              <h3 className="text-lg font-medium tracking-tight">{pricing.help.title}</h3>
              <p className="text-muted-foreground mt-1.5 max-w-lg text-base leading-relaxed">
                {pricing.help.text}{" "}
                <a
                  href={`mailto:${site.contactEmail}?subject=Help%20with%20Podded`}
                  className="text-brand-text underline underline-offset-4"
                >
                  {site.contactEmail}
                </a>
              </p>
            </div>
          </div>
        </Section>

        <section aria-labelledby="closing-title" className="px-5 py-16 sm:py-24">
          <div
            data-header-dark
            className="reveal relative isolate mx-auto max-w-[calc(var(--container-page)-2.5rem)] overflow-hidden rounded-xl bg-[#111110] px-6 pt-24 pb-40 text-center text-[#f7f5f0] sm:px-12 lg:pt-32 lg:pb-52"
          >
            <Night stars={false} />
            <div className="relative">
              <h2
                id="closing-title"
                className="text-[2.5rem] leading-[1.02] font-normal tracking-[-0.045em] text-balance sm:text-6xl lg:text-7xl"
              >
                {closing.title}
              </h2>
              <p className="mt-5 text-lg text-[#a3a097]">{closing.text}</p>
              <a href={start.href} className={`${primaryButton} mt-8`}>
                {start.label}
              </a>
              <p className="mt-8 text-sm text-[#a3a097]">
                Feedback is very welcome:{" "}
                <a href={`mailto:${site.contactEmail}`} className="text-brand underline">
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
