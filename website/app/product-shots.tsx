import type { ReactNode } from "react";
import { shots } from "@/lib/content";

// ——— The dashboard's screens, redrawn ———
// Not images: the same markup and tokens as the dashboard (dashboard/components/shell, the role
// form, the overview's pods, and the Roles and History pages), with the example data in lib/content.ts. Nothing here can be clicked: buttons
// are drawn, the whole screen is one picture with a text summary.

const ICONS = {
  overview: "M2.5 2.5H7v5H2.5zM9 2.5h4.5v3H9zM9 7.5h4.5v6H9zM2.5 9.5H7v4H2.5z",
  roles: "M8 1.8l5 1.8v4c0 3.2-2.1 5.4-5 6.6-2.9-1.2-5-3.4-5-6.6v-4z",
  pods: "M8 2l5.5 3v6L8 14l-5.5-3V5zM2.5 5L8 8l5.5-3M8 8v6",
  previews:
    "M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8s-2.4 4.5-6.5 4.5S1.5 8 1.5 8zM8 6.2a1.8 1.8 0 1 0 0 3.6a1.8 1.8 0 1 0 0-3.6",
  gateway:
    "M2.5 12.5a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0M10.5 3.5a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0M5.5 12.5H10A2.25 2.25 0 0 0 10 8H6a2.25 2.25 0 0 1 0-4.5h4.5",
  keys: "M2.5 8a2.75 2.75 0 1 0 5.5 0a2.75 2.75 0 1 0-5.5 0M8 8h6M12 8v2.5",
  cost: "M1.5 4h13v8h-13zM6.5 8a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0M4 8h.01M12 8h.01",
  history: "M2.5 8a5.5 5.5 0 1 0 1.8-4.1M2.5 2.5v2.8h2.8M8 5v3.2l2 1.3",
  installations: "M2.5 2.5h11V7h-11zM2.5 9h11v4.5h-11zM5 4.75h.01M5 11.25h.01",
  github:
    "M2.5 4a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0M4 5.5v8M10.5 12a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0M12 10.5v-4a2 2 0 0 0-2-2H8",
  audit: "M4 2.5h8.5v11H4zM6.5 5.5H10M6.5 8H10M6.5 10.5h2",
  plus: "M8 3.5v9M3.5 8h9",
  chevron: "M4 6l4 4 4-4",
  check: "M3.5 8.5l3 3 6-7",
  copy: "M5.5 5.5h8v8h-8zM3 10.5h-.5v-8h8V3",
} as const;

function Glyph({ name, className }: { name: keyof typeof ICONS; className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className ?? "size-4 flex-none"}
    >
      <path d={ICONS[name]} />
    </svg>
  );
}

// The sidebar of an installation that runs pods, then the organization's own pages.
const INSTALLATION_NAV = [
  ["Overview", "overview"],
  ["Roles", "roles"],
  ["Pods", "pods"],
  ["Previews", "previews"],
  ["Model gateway", "gateway"],
  ["Keys & access", "keys"],
  ["Cost", "cost"],
  ["History", "history"],
] as const;
const ORGANIZATION_NAV = [
  ["Installations", "installations"],
  ["GitHub", "github"],
  ["Audit log", "audit"],
] as const;

type Page = (typeof INSTALLATION_NAV)[number][0];

function NavItem({
  label,
  icon,
  active,
}: {
  label: string;
  icon: keyof typeof ICONS;
  active: boolean;
}) {
  return (
    <li
      className={`flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium ${
        active ? "bg-[#eaf1fe] text-[#1f5fcb]" : "text-[#0b1020]/80"
      }`}
    >
      <Glyph name={icon} />
      {label}
    </li>
  );
}

function Mark() {
  return (
    <svg width="24" height="24" viewBox="0 0 32 32">
      <rect width="32" height="32" rx="8" fill="url(#shot-logo)" />
      <defs>
        <linearGradient id="shot-logo" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#2878f0" />
          <stop offset="1" stopColor="#6554e8" />
        </linearGradient>
      </defs>
      <rect
        x="8"
        y="8.5"
        width="15"
        height="15"
        rx="4.5"
        fill="none"
        stroke="white"
        strokeWidth="2.6"
      />
      <circle cx="15.5" cy="16" r="2.6" fill="white" />
      <circle cx="23" cy="16" r="3.4" fill="white" />
      <circle cx="23" cy="16" r="1.4" fill="#4766ec" />
    </svg>
  );
}

/** The header every page has: where you are, and who you are. */
function TopBar({ page }: { page?: string }) {
  return (
    <div className="border-border flex h-14 items-center gap-2 border-b px-4">
      <p className="flex min-w-0 flex-1 items-center gap-1.5 text-sm">
        <span className="text-muted-foreground">{shots.organization}</span>
        <span className="text-muted-foreground/60">/</span>
        {page ? (
          <>
            <span className="text-muted-foreground">{shots.installation}</span>
            <span className="text-muted-foreground/60">/</span>
            <span className="font-medium">{page}</span>
          </>
        ) : (
          <span className="font-medium">{shots.installation}</span>
        )}
      </p>
      <p className="flex items-center gap-2 px-2 text-sm">
        <span className="flex size-6 items-center justify-center rounded-full bg-[#0b1020] text-xs font-medium text-white uppercase">
          {shots.user.charAt(0)}
        </span>
        <span className="hidden sm:inline">{shots.user}</span>
        <Glyph name="chevron" />
      </p>
    </div>
  );
}

/** The dashboard around a page: sidebar (from a tablet up, as in the dashboard) and header. */
function Shell({ page, children }: { page: Page; children: ReactNode }) {
  return (
    <div className="bg-background md:grid md:grid-cols-[13rem_minmax(0,1fr)]">
      <div className="border-border hidden border-r bg-[#f5f8fe] p-4 md:block">
        <div className="px-3">
          <p className="flex items-center gap-2 text-base font-semibold tracking-tight">
            <Mark />
            Podded
          </p>
          <p className="text-muted-foreground mt-1 mb-6 text-xs font-medium">
            {shots.organization}
          </p>
        </div>
        <p className="px-3 py-2 text-sm font-semibold">{shots.installation}</p>
        <ul className="flex flex-col gap-1">
          {INSTALLATION_NAV.map(([label, icon]) => (
            <NavItem key={label} label={label} icon={icon} active={label === page} />
          ))}
        </ul>
        <hr className="border-border my-4" />
        <ul className="flex flex-col gap-1">
          {ORGANIZATION_NAV.map(([label, icon]) => (
            <NavItem key={label} label={label} icon={icon} active={false} />
          ))}
        </ul>
      </div>
      <div className="min-w-0">
        <TopBar page={page} />
        <div className="p-6">{children}</div>
      </div>
    </div>
  );
}

// The dashboard's buttons (dashboard/components/ui/button.tsx), drawn.
const BUTTON =
  "inline-flex items-center justify-center gap-1.5 rounded-lg border text-sm font-medium whitespace-nowrap";
const PRIMARY = `${BUTTON} border-transparent bg-[#171717] text-white`;
const OUTLINE = `${BUTTON} border-border bg-background`;
const SMALL = "h-7 px-2.5 text-[0.8rem]";

const TH = "px-4 py-2.5 font-medium";
const TD = "px-4 py-3";

/** A screen as one picture: its summary for screen readers, its markup hidden from them. */
function Shot({
  summary,
  className,
  children,
}: {
  summary: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div role="img" aria-label={summary} className={className}>
      <div aria-hidden="true" className="pointer-events-none select-none">
        {children}
      </div>
    </div>
  );
}

// The dashboard's form fields (dashboard/components/settings/role-form.tsx), drawn.
const FIELD =
  "border-border bg-background flex h-10 items-center rounded-lg border px-3 text-sm whitespace-nowrap";
const LABEL = "text-sm font-medium";
const HINT = "text-muted-foreground text-xs";

function Checkbox({ on }: { on: boolean }) {
  return (
    <span
      className={`mt-0.5 flex size-4 flex-none items-center justify-center rounded-[3px] border ${
        on ? "border-[#1f5fcb] bg-[#1f5fcb] text-white" : "border-[#8a93ab] bg-white"
      }`}
    >
      {on ? <Glyph name="check" className="size-3" /> : null}
    </span>
  );
}

/**
 * The Roles page, editing a role: its name, repositories, tools from the catalog and allowed hosts.
 * Drawn at its real width and scaled down, like a screenshot. It stops below the hosts, where the
 * tile ends (the form goes on: folders, memory); on a narrow screen its right side runs off too.
 */
export function RoleShot({ className }: { className?: string }) {
  const { role } = shots;
  const picked = role.tools.filter((tool) => tool.on);
  return (
    <Shot summary={shots.summary.role} className={className}>
      <div
        className="border-border w-[1040px] overflow-hidden rounded-t-xl border border-b-0 shadow-[0_30px_70px_-30px_rgba(11,16,32,0.35)] lg:w-full"
        style={{ zoom: 0.85 }}
      >
        <Shell page="Roles">
          <h3 className="text-2xl font-semibold tracking-tight">Roles</h3>
          <p className="text-muted-foreground mt-1 text-sm">
            Editing from version {role.version}. Each change is saved as a new version.
          </p>

          <div className="mt-6 space-y-6">
            <h4 className="text-lg font-semibold">Edit {role.name}</h4>

            <div className="max-w-sm space-y-1.5">
              <p className={LABEL}>Name</p>
              <p className={FIELD}>{role.name}</p>
            </div>

            <div className="space-y-2">
              <p className={LABEL}>Repositories</p>
              <p className={HINT}>
                Cloned into each pod over HTTPS. Write access lets the pod push.
              </p>
              {role.repos.map((repo) => (
                <div key={repo.url} className="flex gap-2">
                  <p className={`${FIELD} min-w-0 flex-1`}>{repo.url}</p>
                  <p className={`${FIELD} w-44 justify-between`}>
                    {repo.access}
                    <Glyph name="chevron" />
                  </p>
                  <span className={`${OUTLINE} h-10 px-2.5`}>Remove</span>
                </div>
              ))}
              <span className={`${OUTLINE} ${SMALL}`}>
                <Glyph name="plus" className="size-3.5" />
                Add repository
              </span>
            </div>

            <div className="space-y-2">
              <p className={LABEL}>Tools</p>
              <ul className="grid grid-cols-2 gap-2">
                {role.tools.map((tool) => (
                  <li
                    key={tool.name}
                    className={`flex items-start gap-3 rounded-lg border p-3 text-sm ${
                      tool.on ? "border-[#171717]" : "border-border"
                    }`}
                  >
                    <Checkbox on={tool.on} />
                    <span className="min-w-0">
                      <span className="font-medium">{tool.name}</span>{" "}
                      <span className="text-muted-foreground tabular-nums">{tool.version}</span>
                      <span className="text-muted-foreground block text-xs">
                        {tool.kind} · <span className="tabular-nums">{tool.size} MB</span> ·{" "}
                        {tool.license}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
              <p className={HINT}>
                {picked.length} selected, {picked.reduce((sum, tool) => sum + tool.size, 0)} MB in
                each pod.
              </p>
            </div>

            <div className="max-w-xl space-y-1.5 pb-6">
              <p className={LABEL}>Allowed hosts</p>
              <p className={HINT}>
                One hostname per line, such as api.anthropic.com. Pods can reach these and nothing
                else.
              </p>
              <p className="border-border bg-background rounded-lg border px-3 py-2 font-mono text-sm leading-5">
                {role.hosts.map((host) => (
                  <span key={host} className="block">
                    {host}
                  </span>
                ))}
              </p>
            </div>
          </div>
        </Shell>
      </div>
    </Shot>
  );
}

/** A command with its Copy button (the dashboard's InstallCommandBox). */
function CommandBox({ lines }: { lines: readonly string[] }) {
  return (
    <div className="border-border flex items-start gap-2 rounded-lg border bg-[#f0f4fd]/50 p-3">
      <pre className="min-w-0 flex-1 overflow-hidden font-mono text-sm">{lines.join("\n")}</pre>
      <span className={`${OUTLINE} ${SMALL}`}>
        <Glyph name="copy" className="size-3.5" />
        Copy
      </span>
    </div>
  );
}

/**
 * The overview of an installation: each pod as the machine last reported it, with what a developer
 * needs to connect and how many actions its agent took. The frame cuts the list off in the second pod.
 */
export function PodsShot({ className }: { className?: string }) {
  return (
    <Shot summary={shots.summary.pods} className={className}>
      <div
        className="border-border bg-background overflow-hidden rounded-t-xl border border-b-0 shadow-[0_24px_50px_-28px_rgba(11,16,32,0.35)]"
        style={{ zoom: 0.85 }}
      >
        <TopBar />
        <div className="p-6">
          <h3 className="text-2xl font-semibold tracking-tight">{shots.installation}</h3>
          <h4 className="mt-6 text-lg font-semibold tracking-tight">Pods</h4>
          <ul className="mt-4 space-y-6">
            {shots.pods.map((pod) => (
              <li key={pod.id} className="border-border space-y-3 rounded-lg border p-4">
                <p className="flex items-baseline gap-3 text-sm">
                  <span className="font-medium">{pod.id}</span>
                  <span className="text-muted-foreground">{pod.state}</span>
                </p>
                <p className="text-muted-foreground text-sm">{pod.actions}</p>
                <div className="space-y-2 text-sm">
                  <CommandBox lines={[pod.ssh]} />
                  <p className="text-muted-foreground pt-1">
                    On the first connection, check that ssh shows this ED25519 key fingerprint:
                  </p>
                  <p className="rounded bg-[#f0f4fd] px-1.5 py-0.5 font-mono break-all">
                    {pod.fingerprint}
                  </p>
                  <p className="text-muted-foreground pt-2">
                    For VS Code Remote-SSH or Orca, add this to{" "}
                    <span className="font-mono">~/.ssh/config</span> and connect to{" "}
                    <span className="font-mono">{pod.id}</span>:
                  </p>
                  <CommandBox lines={pod.config} />
                </div>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </Shot>
  );
}

/** The foot of the Roles page: the hosts the egress proxy refused a role's pods, to allow or dismiss. */
export function BlockedShot({ className }: { className?: string }) {
  const { blocked } = shots;
  return (
    <Shot summary={shots.summary.blocked} className={className}>
      <div
        className="border-border bg-background w-[820px] overflow-hidden rounded-xl border shadow-[0_24px_50px_-28px_rgba(11,16,32,0.35)] lg:w-full"
        style={{ zoom: 0.85 }}
      >
        <p className="px-4 pt-3 text-sm font-medium">{blocked.role}</p>
        <table className="w-full text-left text-sm">
          <thead className="text-muted-foreground border-border border-b text-xs">
            <tr>
              {["Host", "Asked for by", "Times refused", "Last refused", ""].map((h) => (
                <th key={h} className={TH}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-border divide-y">
            {blocked.rows.map((row) => (
              <tr key={row.host}>
                <td className={`${TD} font-mono font-medium`}>{row.host}</td>
                <td className={TD}>{row.pods}</td>
                <td className={`${TD} tabular-nums`}>{row.count}</td>
                <td className={`${TD} whitespace-nowrap`}>{row.last}</td>
                <td className={`${TD} text-right whitespace-nowrap`}>
                  <span className={`${OUTLINE} ${SMALL}`}>Allow for this role</span>{" "}
                  <span className={`${OUTLINE} ${SMALL}`}>Dismiss</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Shot>
  );
}

/** The History page, asking before it restores a version: what changes, and that nothing is lost. */
export function RestoreShot({ className }: { className?: string }) {
  const { restore } = shots;
  return (
    <Shot summary={shots.summary.restore} className={className}>
      <div
        className="border-border bg-background overflow-hidden rounded-xl border shadow-[0_24px_50px_-28px_rgba(11,16,32,0.35)]"
        style={{ zoom: 0.85 }}
      >
        <TopBar page="History" />
        <div className="space-y-4 p-6">
          <h3 className="text-lg font-semibold">Restore version {restore.version}?</h3>
          <p className="text-muted-foreground text-sm">
            This saves the settings of version {restore.version} as a new version. Nothing in the
            history is changed or deleted.
          </p>
          <ul className="list-disc space-y-1 pl-5 text-sm">
            {restore.changes.map((change) => (
              <li key={change}>{change}</li>
            ))}
          </ul>
          <p className="flex gap-2">
            <span className={`${PRIMARY} h-8 px-2.5`}>Confirm and restore</span>
            <span className={`${OUTLINE} h-8 px-2.5`}>Cancel</span>
          </p>
        </div>
      </div>
    </Shot>
  );
}
