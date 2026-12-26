"use client";

import { Plus } from "lucide-react";
import { useId, useState } from "react";

import { ToolPicker } from "@/components/settings/tool-picker";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  DEFAULT_MEMORY_MI,
  MAX_MEMORY_MI,
  MIN_MEMORY_MI,
  memoryInMi,
  type McpToolRule,
  type McpToolSetting,
  type Role,
} from "@/lib/contracts";
import {
  shownTools,
  suggestedRule,
  toolSetting,
  withDefault,
  withToolRule,
  withToolSetting,
} from "@/lib/settings/mcp-tool-rules";
import { type CatalogTool, MCP_SERVERS, type McpServer } from "@/lib/tool-catalog";

const INPUT =
  "border-input bg-background focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 h-10 w-full rounded-lg border px-3 text-base transition-colors outline-none focus-visible:ring-3 aria-invalid:ring-3 sm:text-sm";
const SELECT = `${INPUT} sm:w-44`;

type Repo = Role["repos"][number];
type Mount = Role["mounts"][number];
type BudgetPeriod = NonNullable<Role["budget"]>["period"];

/** The lines of the hosts box as a list: trimmed, blank lines dropped. */
const parseHosts = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");

/** The form's tabs, in order, each with the role's fields it holds (the first part of a path). */
const ROLE_TABS = [
  { value: "general", label: "General", fields: ["alias", "tools", "resources"] },
  { value: "code", label: "Code", fields: ["repos", "mounts"] },
  { value: "network", label: "Network", fields: ["egressHosts"] },
  { value: "ai", label: "AI", fields: ["allowedModels", "budget", "mcpServers", "mcpTools"] },
] as const satisfies readonly { value: string; label: string; fields: readonly string[] }[];
type RoleTab = (typeof ROLE_TABS)[number]["value"];

const DEFAULT_MEMORY_GI = DEFAULT_MEMORY_MI / 1024;
// The slider's thumb is 16px wide: its centre runs from 8px in at one end to 8px in at the other.
const THUMB_PX = 16;

/** Mi as Gi to one decimal, without a trailing ".0" (15990 → "15.6Gi", 16384 → "16Gi"). */
const formatGi = (mi: number) => `${Number((mi / 1024).toFixed(1))}Gi`;

/** The role without `resources`, so a role at the default memory limit saves none. */
function withoutResources(role: Role): Role {
  const next = { ...role };
  delete next.resources;
  return next;
}

/**
 * Where the memory slider stands for `resources`: the default without one, else the nearest whole
 * Gi within the bounds (a value saved in Mi, or one the contract refuses, is shown as written).
 */
function memorySliderGi(resources: Role["resources"]): number {
  const mi = resources ? memoryInMi(resources.memory) : null;
  if (mi === null) return DEFAULT_MEMORY_GI;
  return Math.min(MAX_MEMORY_MI, Math.max(MIN_MEMORY_MI, Math.round(mi / 1024) * 1024)) / 1024;
}

/** Something wrong with one field of the role: where (a path inside the role) and the sentence. */
export type FieldError = { path: readonly PropertyKey[]; text: string };

/** The sentences about one field, under it. The field points here with aria-describedby. */
function FieldErrors({ id, texts }: { id: string; texts: readonly string[] }) {
  if (texts.length === 0) return null;
  return (
    <ul id={id} className="text-destructive space-y-0.5 text-xs">
      {texts.map((text) => (
        <li key={text}>{text}</li>
      ))}
    </ul>
  );
}

/**
 * One role: its name, repositories, tools, allowed hosts and folders. Controlled: it shows `value`
 * and calls `onChange` with the whole new role. It checks nothing itself: the editor checks the
 * role with the contract and passes `errors`, each a path inside the role (`["repos", 1, "url"]`)
 * and the sentence to show under that field (`invalid` marks paths as wrong without a sentence). Fields the form does not show (runtime) are kept as they are, and so is the
 * memory limit until the slider is moved. With `machineMemoryMi` (the machine's RAM, from its
 * status report) the slider marks it, and a limit above it shows a warning: every pod reserves
 * little memory, so such a pod is scheduled and then runs out. A warning only, the role still saves.
 *
 * The fields are in four tabs (ROLE_TABS). Every tab stays in the page, so what was typed in one
 * is kept while another is open. A tab holding a field in `invalid` is marked, and when `invalid`
 * changes while the open tab has nothing wrong, the first marked tab opens.
 */
export function RoleForm({
  tools,
  value,
  onChange,
  invalid: marked = [],
  errors = [],
  gatewayModels = [],
  machineMemoryMi = null,
  mcpServers = MCP_SERVERS,
}: {
  tools: readonly CatalogTool[];
  value: Role;
  onChange: (role: Role) => void;
  invalid?: readonly (readonly PropertyKey[])[];
  /** What the contract found wrong, each with where it is: shown under its field, which it marks. */
  errors?: readonly FieldError[];
  /** The model names the installation's gateway offers; none when it has no gateway. */
  gatewayModels?: readonly string[];
  /** The machine's memory in Mi, as its agent reported it; null before it reported its hardware. */
  machineMemoryMi?: number | null;
  /** The MCP servers a role may name: the tool catalog's. */
  mcpServers?: readonly McpServer[];
}) {
  const id = useId();
  // The box keeps what was typed (blank lines, a line being written); the role gets the hostnames.
  const [hostsText, setHostsText] = useState(value.egressHosts.join("\n"));
  const [budgetText, setBudgetText] = useState(value.budget ? String(value.budget.usd) : "");

  const invalid = [...marked, ...errors.map((error) => error.path)];
  /**
   * The sentences for a field: every one under `head`, or only those of line `line` of a list, or
   * with "list" only those about the list as a whole.
   */
  const errorsAt = (head: string, line?: number | "list") =>
    errors
      .filter(
        ({ path }) =>
          path[0] === head &&
          (line === undefined ||
            (line === "list" ? typeof path[1] !== "number" : path[1] === line)),
      )
      .map((error) => error.text);
  const describedBy = (...ids: (string | false)[]) => ids.filter(Boolean).join(" ") || undefined;

  const isInvalid = (...path: PropertyKey[]) =>
    invalid.some((p) => path.every((part, i) => p[i] === part)) || undefined;

  const wrongTabs = ROLE_TABS.filter(({ fields }) =>
    invalid.some((path) => (fields as readonly string[]).includes(String(path[0]))),
  ).map(({ value: name }) => name);
  const [tab, setTab] = useState<RoleTab>(wrongTabs[0] ?? "general");
  // When a check finds other problems, show one: the tab open may have none to fix.
  const invalidKey = JSON.stringify(invalid.map((path) => path.map(String)));
  const [seenInvalid, setSeenInvalid] = useState(invalidKey);
  if (seenInvalid !== invalidKey) {
    setSeenInvalid(invalidKey);
    if (wrongTabs.length > 0 && !wrongTabs.includes(tab)) setTab(wrongTabs[0]);
  }

  const limitMi = (value.resources && memoryInMi(value.resources.memory)) ?? DEFAULT_MEMORY_MI;
  const aboveMachine = machineMemoryMi !== null && limitMi > machineMemoryMi;
  // Where the machine's memory falls along the slider, from 0 to 1; no mark outside its range.
  const machineAt =
    machineMemoryMi !== null && machineMemoryMi >= MIN_MEMORY_MI && machineMemoryMi <= MAX_MEMORY_MI
      ? (machineMemoryMi - MIN_MEMORY_MI) / (MAX_MEMORY_MI - MIN_MEMORY_MI)
      : null;

  const set = (patch: Partial<Role>) => onChange({ ...value, ...patch });
  const setRepo = (index: number, repo: Repo) =>
    set({ repos: value.repos.map((r, i) => (i === index ? repo : r)) });
  const setMount = (index: number, mount: Mount) =>
    set({ mounts: value.mounts.map((m, i) => (i === index ? mount : m)) });

  return (
    <Tabs value={tab} onValueChange={setTab}>
      <TabsList aria-label="Role settings">
        {ROLE_TABS.map(({ value: name, label }) => (
          <TabsTrigger key={name} value={name}>
            {label}
            {wrongTabs.includes(name) ? (
              <>
                <span aria-hidden="true" className="bg-destructive size-1.5 rounded-full" />
                <span className="sr-only">, has a problem to fix</span>
              </>
            ) : null}
          </TabsTrigger>
        ))}
      </TabsList>
      <TabsContent value="general" keepMounted className="space-y-6">
        <div className="max-w-sm space-y-1.5">
          <label htmlFor={`${id}-alias`} className="text-sm font-medium">
            Name
          </label>
          <input
            id={`${id}-alias`}
            value={value.alias}
            onChange={(event) => set({ alias: event.target.value })}
            aria-invalid={isInvalid("alias")}
            aria-describedby={describedBy(errorsAt("alias").length > 0 && `${id}-alias-error`)}
            autoComplete="off"
            spellCheck={false}
            placeholder="backend"
            className={INPUT}
          />
          <FieldErrors id={`${id}-alias-error`} texts={errorsAt("alias")} />
        </div>

        <div className="space-y-1.5">
          <ToolPicker tools={tools} value={value.tools} onChange={(next) => set({ tools: next })} />
          <FieldErrors id={`${id}-tools-error`} texts={errorsAt("tools")} />
        </div>

        <div className="max-w-sm space-y-1.5">
          <div className="flex items-baseline justify-between gap-2">
            <label htmlFor={`${id}-memory`} className="text-sm font-medium">
              Memory limit per pod
            </label>
            <output htmlFor={`${id}-memory`} className="text-sm tabular-nums">
              {value.resources ? value.resources.memory : `${DEFAULT_MEMORY_GI}Gi (default)`}
            </output>
          </div>
          <input
            id={`${id}-memory`}
            type="range"
            min={MIN_MEMORY_MI / 1024}
            max={MAX_MEMORY_MI / 1024}
            step={1}
            value={memorySliderGi(value.resources)}
            onChange={(event) => {
              const gi = Number(event.target.value);
              onChange(
                gi === DEFAULT_MEMORY_GI
                  ? withoutResources(value)
                  : { ...value, resources: { memory: `${gi}Gi` } },
              );
            }}
            aria-invalid={isInvalid("resources")}
            aria-describedby={describedBy(
              `${id}-memory-hint`,
              aboveMachine && `${id}-memory-warning`,
              errorsAt("resources").length > 0 && `${id}-memory-error`,
            )}
            className="accent-primary aria-invalid:accent-destructive w-full"
          />
          {machineAt !== null ? (
            <div className="relative h-8" aria-hidden="true">
              <div
                className={`absolute top-0 flex flex-col ${
                  // Near an end the label runs from the mark inwards, so it stays inside the form.
                  machineAt < 0.2
                    ? "items-start"
                    : machineAt > 0.8
                      ? "-translate-x-full items-end"
                      : "-translate-x-1/2 items-center"
                }`}
                style={{ left: `calc(${machineAt * 100}% + ${(0.5 - machineAt) * THUMB_PX}px)` }}
              >
                <span className="bg-muted-foreground h-2 w-px" />
                <span className="text-muted-foreground text-xs whitespace-nowrap">
                  This machine: {formatGi(machineMemoryMi!)}
                </span>
              </div>
            </div>
          ) : null}
          {aboveMachine ? (
            <p id={`${id}-memory-warning`} className="text-xs text-amber-700 dark:text-amber-400">
              This is more memory than this machine has ({formatGi(machineMemoryMi!)}). A pod of
              this role will still start, but the machine can never give it all of it. You can still
              save.
            </p>
          ) : null}
          <p id={`${id}-memory-hint`} className="text-muted-foreground text-xs">
            The most memory each pod of this role may use, from {MIN_MEMORY_MI / 1024}Gi to{" "}
            {MAX_MEMORY_MI / 1024}Gi.{" "}
            {value.resources ? (
              <Button
                type="button"
                variant="link"
                className="h-auto p-0 text-xs"
                onClick={() => onChange(withoutResources(value))}
              >
                Use the default
              </Button>
            ) : null}
          </p>
          <FieldErrors id={`${id}-memory-error`} texts={errorsAt("resources")} />
        </div>
      </TabsContent>
      <TabsContent value="code" keepMounted className="space-y-6">
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Repositories</legend>
          <p className="text-muted-foreground text-xs">
            Cloned into each pod over HTTPS. Write access lets the pod push.
          </p>
          {value.repos.length > 0 ? (
            <ul className="space-y-2">
              {value.repos.map((repo, index) => (
                <li key={index} className="space-y-1">
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <input
                      aria-label={`Repository ${index + 1} address`}
                      value={repo.url}
                      onChange={(event) => setRepo(index, { ...repo, url: event.target.value })}
                      aria-invalid={isInvalid("repos", index)}
                      aria-describedby={describedBy(
                        errorsAt("repos", index).length > 0 && `${id}-repo-${index}-error`,
                      )}
                      autoComplete="off"
                      spellCheck={false}
                      placeholder="https://github.com/acme/api.git"
                      className={INPUT}
                    />
                    <select
                      aria-label={`Repository ${index + 1} access`}
                      value={repo.access}
                      onChange={(event) =>
                        setRepo(index, { ...repo, access: event.target.value as Repo["access"] })
                      }
                      className={SELECT}
                    >
                      <option value="read">Read</option>
                      <option value="write">Read and write</option>
                    </select>
                    <Button
                      type="button"
                      variant="outline"
                      className="h-10"
                      aria-label={`Remove repository ${index + 1}`}
                      onClick={() => set({ repos: value.repos.filter((_, i) => i !== index) })}
                    >
                      Remove
                    </Button>
                  </div>
                  <FieldErrors id={`${id}-repo-${index}-error`} texts={errorsAt("repos", index)} />
                </li>
              ))}
            </ul>
          ) : null}
          <FieldErrors id={`${id}-repos-error`} texts={errorsAt("repos", "list")} />
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => set({ repos: [...value.repos, { url: "", access: "read" }] })}
          >
            <Plus aria-hidden="true" />
            Add repository
          </Button>
        </fieldset>

        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Folders</legend>
          <p className="text-muted-foreground text-xs">Folders under /data/ inside each pod.</p>
          {value.mounts.length > 0 ? (
            <ul className="space-y-2">
              {value.mounts.map((mount, index) => (
                <li key={index} className="space-y-1">
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <input
                      aria-label={`Folder ${index + 1} path`}
                      value={mount.path}
                      onChange={(event) => setMount(index, { ...mount, path: event.target.value })}
                      aria-invalid={isInvalid("mounts", index)}
                      aria-describedby={describedBy(
                        errorsAt("mounts", index).length > 0 && `${id}-mount-${index}-error`,
                      )}
                      autoComplete="off"
                      spellCheck={false}
                      placeholder="/data/fixtures"
                      className={INPUT}
                    />
                    <select
                      aria-label={`Folder ${index + 1} access`}
                      value={mount.access}
                      onChange={(event) =>
                        setMount(index, { ...mount, access: event.target.value as Mount["access"] })
                      }
                      className={SELECT}
                    >
                      <option value="read-only">Read only</option>
                      <option value="read-write">Read and write</option>
                    </select>
                    <Button
                      type="button"
                      variant="outline"
                      className="h-10"
                      aria-label={`Remove folder ${index + 1}`}
                      onClick={() => set({ mounts: value.mounts.filter((_, i) => i !== index) })}
                    >
                      Remove
                    </Button>
                  </div>
                  <FieldErrors
                    id={`${id}-mount-${index}-error`}
                    texts={errorsAt("mounts", index)}
                  />
                </li>
              ))}
            </ul>
          ) : null}
          <FieldErrors id={`${id}-mounts-error`} texts={errorsAt("mounts", "list")} />
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => set({ mounts: [...value.mounts, { path: "", access: "read-only" }] })}
          >
            <Plus aria-hidden="true" />
            Add folder
          </Button>
        </fieldset>
      </TabsContent>
      <TabsContent value="network" keepMounted className="space-y-6">
        <div className="max-w-xl space-y-1.5">
          <label htmlFor={`${id}-hosts`} className="text-sm font-medium">
            Allowed hosts
          </label>
          <p id={`${id}-hosts-hint`} className="text-muted-foreground text-xs">
            One hostname per line, such as api.anthropic.com. Pods can reach these and nothing else.
          </p>
          <textarea
            id={`${id}-hosts`}
            value={hostsText}
            onChange={(event) => {
              setHostsText(event.target.value);
              set({ egressHosts: parseHosts(event.target.value) });
            }}
            aria-invalid={isInvalid("egressHosts")}
            aria-describedby={describedBy(
              `${id}-hosts-hint`,
              errorsAt("egressHosts").length > 0 && `${id}-hosts-error`,
            )}
            rows={6}
            spellCheck={false}
            className={`${INPUT} h-auto py-2 font-mono`}
          />
          <FieldErrors id={`${id}-hosts-error`} texts={errorsAt("egressHosts")} />
        </div>
      </TabsContent>
      <TabsContent value="ai" keepMounted className="space-y-6">
        {gatewayModels.length > 0 ? (
          <fieldset className="space-y-3">
            <legend className="text-sm font-medium">Model limits</legend>
            <p className="text-muted-foreground text-xs">
              Limits your company sets for the developers of this role, applied by the model gateway
              to each of their pods. Developers will see them when a request is refused. Leave both
              empty for no limit.
            </p>
            <div className="space-y-1">
              <p className="text-sm">Models this role may use</p>
              <p className="text-muted-foreground text-xs">
                None ticked means every model the gateway offers.
              </p>
              {gatewayModels.map((model) => (
                <label key={model} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={value.allowedModels?.includes(model) ?? false}
                    onChange={(event) => {
                      const without = (value.allowedModels ?? []).filter((m) => m !== model);
                      set({ allowedModels: event.target.checked ? [...without, model] : without });
                    }}
                  />
                  {model}
                </label>
              ))}
              <FieldErrors id={`${id}-models-error`} texts={errorsAt("allowedModels")} />
            </div>
            <div className="space-y-1.5">
              <label htmlFor={`${id}-budget`} className="text-sm font-medium">
                Spend limit per pod, in US dollars
              </label>
              <div className="flex flex-col gap-2 sm:flex-row">
                <input
                  id={`${id}-budget`}
                  inputMode="decimal"
                  value={budgetText}
                  onChange={(event) => {
                    setBudgetText(event.target.value);
                    const usd = Number(event.target.value);
                    if (event.target.value.trim() === "") {
                      onChange({ ...value, budget: undefined });
                    } else {
                      onChange({
                        ...value,
                        budget: { usd, period: value.budget?.period ?? "month" },
                      });
                    }
                  }}
                  aria-invalid={isInvalid("budget")}
                  aria-describedby={describedBy(
                    errorsAt("budget").length > 0 && `${id}-budget-error`,
                  )}
                  autoComplete="off"
                  placeholder="No limit"
                  className={INPUT}
                />
                <select
                  aria-label="Spend limit period"
                  value={value.budget?.period ?? "month"}
                  disabled={!value.budget}
                  onChange={(event) =>
                    value.budget &&
                    set({
                      budget: { ...value.budget, period: event.target.value as BudgetPeriod },
                    })
                  }
                  className={SELECT}
                >
                  <option value="day">per day</option>
                  <option value="week">per week</option>
                  <option value="month">per month</option>
                </select>
              </div>
              <FieldErrors id={`${id}-budget-error`} texts={errorsAt("budget")} />
              <p className="text-muted-foreground text-xs">
                When a pod reaches it, the gateway refuses its requests until the period renews, and
                the pod is marked on the installation page.
              </p>
            </div>
          </fieldset>
        ) : null}

        <div className="space-y-1.5">
          <McpServerPicker servers={mcpServers} role={value} onChange={onChange} />
          <FieldErrors
            id={`${id}-mcp-error`}
            texts={[...errorsAt("mcpServers"), ...errorsAt("mcpTools")]}
          />
        </div>
      </TabsContent>
    </Tabs>
  );
}

/**
 * The MCP servers the role's pods reach through the MCP relay (#347, ADR 20): one checkbox per server
 * of the catalog. Only which servers: each pod's developer gives their own key through a connect link,
 * so there is no key to enter here. A server in the role that the catalog does not have (an older
 * version named it) stays listed, marked, so it can be unticked; it is never added.
 *
 * Under each ticked server, which of its tools the pods may use (#348, ADR 21). Ticking a server
 * gives it the rule the catalog suggests; unticking it takes its rule away with it.
 */
function McpServerPicker({
  servers,
  role,
  onChange,
}: {
  servers: readonly McpServer[];
  role: Role;
  onChange: (role: Role) => void;
}) {
  const value = role.mcpServers ?? [];
  const known = new Set(servers.map((server) => server.name));
  const toggle = (name: string, on: boolean) => {
    const rule = on ? suggestedRule(servers.find((server) => server.name === name)) : undefined;
    onChange({
      ...withToolRule(role, name, rule),
      mcpServers: on ? [...value, name] : value.filter((other) => other !== name),
    });
  };
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium">MCP servers</legend>
      <p className="text-muted-foreground text-xs">
        The team&apos;s services the agents in this role&apos;s pods use through MCP. Each developer
        gives their own key, through a connect link you make on the Keys &amp; access page: the
        service then shows the real person, and no pod holds a key.
      </p>
      <ul className="grid gap-2 sm:grid-cols-2">
        {servers.map((server) => (
          <li key={server.name}>
            <label className="has-checked:border-primary flex cursor-pointer items-start gap-3 rounded-lg border p-3 text-sm">
              <input
                type="checkbox"
                className="mt-0.5 size-4"
                checked={value.includes(server.name)}
                onChange={(event) => toggle(server.name, event.target.checked)}
              />
              <span className="min-w-0">
                <span className="font-medium">{server.title}</span>
                <span className="text-muted-foreground block text-xs">{server.host}</span>
              </span>
            </label>
          </li>
        ))}
        {value
          .filter((name) => !known.has(name))
          .map((name) => (
            <li key={name}>
              <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-dashed p-3 text-sm">
                <input
                  type="checkbox"
                  className="mt-0.5 size-4"
                  checked
                  onChange={() => toggle(name, false)}
                />
                <span>
                  <span className="font-medium">{name}</span>
                  <span className="text-muted-foreground block text-xs">
                    Not in the catalog: untick it to remove it.
                  </span>
                </span>
              </label>
            </li>
          ))}
      </ul>
      {value.map((name) => {
        const server = servers.find((candidate) => candidate.name === name);
        return (
          <McpToolRules
            key={name}
            title={server?.title ?? name}
            server={server}
            rule={role.mcpTools?.[name]}
            onChange={(rule) => onChange(withToolRule(role, name, rule))}
          />
        );
      })}
    </fieldset>
  );
}

const SETTING_SELECT = `${INPUT} h-9 sm:w-32`;

function SettingSelect({
  label,
  value,
  onChange,
}: {
  label: string;
  value: McpToolSetting;
  onChange: (setting: McpToolSetting) => void;
}) {
  return (
    <select
      aria-label={label}
      value={value}
      onChange={(event) => onChange(event.target.value as McpToolSetting)}
      className={SETTING_SELECT}
    >
      <option value="allow">Allowed</option>
      <option value="block">Blocked</option>
    </select>
  );
}

/**
 * Which tools of one MCP server the role's pods may use (#348, ADR 21): one setting per tool the
 * catalog knows or the rule names, one for every other tool (the ones the service adds later
 * follow it), and a box to name a tool the catalog does not know. Controlled: `rule` is the
 * role's rule for the server, undefined while it has none (every tool is then allowed).
 */
function McpToolRules({
  title,
  server,
  rule,
  onChange,
}: {
  title: string;
  server: McpServer | undefined;
  rule: McpToolRule | undefined;
  onChange: (rule: McpToolRule) => void;
}) {
  const id = useId();
  const [added, setAdded] = useState("");
  const tools = shownTools(rule, server);
  const fallback = toolSetting(rule, "");
  const suggested = suggestedRule(server);
  const name = added.trim();
  return (
    <div className="space-y-3 rounded-lg border p-3">
      <div className="space-y-1">
        <p className="text-sm font-medium">{title} tools</p>
        <p className="text-muted-foreground text-xs">
          A blocked tool is hidden from the agents of this role&apos;s pods, and a call to it is
          refused. This only narrows what each developer&apos;s own key allows, never widens it.
          {rule ? null : " No rule yet: every tool is allowed."}
        </p>
      </div>
      {tools.length > 0 ? (
        <ul className="grid gap-x-6 gap-y-1.5 sm:grid-cols-2">
          {tools.map((tool) => (
            <li key={tool} className="flex items-center justify-between gap-2 text-sm">
              <span className="min-w-0 truncate font-mono text-xs">{tool}</span>
              <SettingSelect
                label={`Tool ${tool} of ${title}`}
                value={toolSetting(rule, tool)}
                onChange={(setting) => onChange(withToolSetting(rule, tool, setting))}
              />
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex items-center justify-between gap-2 text-sm sm:max-w-md">
        <span>
          Every other tool
          <span className="text-muted-foreground block text-xs">
            Among them the ones {title} adds later.
          </span>
        </span>
        <SettingSelect
          label={`Every other tool of ${title}`}
          value={fallback}
          onChange={(setting) => onChange(withDefault(rule, setting, tools))}
        />
      </div>
      <div className="flex flex-col gap-2 sm:max-w-md sm:flex-row">
        <input
          id={`${id}-tool`}
          aria-label={`A tool of ${title} to ${fallback === "allow" ? "block" : "allow"}, by name`}
          value={added}
          onChange={(event) => setAdded(event.target.value)}
          autoComplete="off"
          spellCheck={false}
          placeholder="delete_issue"
          className={`${INPUT} h-9 font-mono`}
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-9"
          disabled={name === ""}
          onClick={() => {
            // A tool not listed above has the default: named here, it gets the opposite.
            if (!tools.includes(name)) {
              onChange(withToolSetting(rule, name, fallback === "allow" ? "block" : "allow"));
            }
            setAdded("");
          }}
        >
          <Plus aria-hidden="true" />
          {fallback === "allow" ? "Block this tool" : "Allow this tool"}
        </Button>
      </div>
      {suggested ? (
        <Button
          type="button"
          variant="link"
          className="h-auto p-0 text-xs"
          onClick={() => onChange(suggested)}
        >
          Use the suggested settings
        </Button>
      ) : null}
    </div>
  );
}
