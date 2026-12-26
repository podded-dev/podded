"use client";

import { useId, useState } from "react";

import { ToolPicker } from "@/components/settings/tool-picker";
import type { Pod, Role } from "@/lib/contracts";
import type { CatalogTool } from "@/lib/tool-catalog";

const INPUT =
  "border-input bg-background focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 h-10 w-full rounded-lg border px-3 text-base transition-colors outline-none focus-visible:ring-3 aria-invalid:ring-3 sm:text-sm";

/** The lines of the keys box as a list: trimmed, blank lines dropped. */
const parseKeys = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");

/**
 * One new pod: its id, developer (name and SSH public keys), role, and optionally its own tools
 * instead of the role's. Controlled: it shows `value` and calls `onChange` with the whole new pod.
 * It checks nothing itself: the editor checks the pod with the contract and passes `invalid`, the
 * paths inside the pod (`["developerKeys", 0]`) to mark as wrong.
 */
export function PodForm({
  roles,
  tools,
  value,
  onChange,
  invalid = [],
}: {
  roles: readonly Role[];
  tools: readonly CatalogTool[];
  value: Pod;
  onChange: (pod: Pod) => void;
  invalid?: readonly (readonly PropertyKey[])[];
}) {
  const id = useId();
  // The box keeps what was typed (blank lines, a line being pasted); the pod gets the keys.
  const [keysText, setKeysText] = useState(value.developerKeys.join("\n"));

  const isInvalid = (...path: PropertyKey[]) =>
    invalid.some((p) => path.every((part, i) => p[i] === part)) || undefined;

  const set = (patch: Partial<Pod>) => onChange({ ...value, ...patch });
  const roleTools = roles.find((role) => role.alias === value.role)?.tools ?? [];

  return (
    <div className="space-y-6">
      <div className="max-w-sm space-y-1.5">
        <label htmlFor={`${id}-id`} className="text-sm font-medium">
          Pod id
        </label>
        <p id={`${id}-id-hint`} className="text-muted-foreground text-xs">
          Names the pod everywhere, including in the ssh command. It cannot be changed later.
        </p>
        <input
          id={`${id}-id`}
          value={value.id}
          onChange={(event) => set({ id: event.target.value })}
          aria-invalid={isInvalid("id")}
          aria-describedby={`${id}-id-hint`}
          autoComplete="off"
          spellCheck={false}
          placeholder="alice-backend"
          className={INPUT}
        />
      </div>

      <div className="max-w-sm space-y-1.5">
        <label htmlFor={`${id}-owner`} className="text-sm font-medium">
          Developer
        </label>
        <input
          id={`${id}-owner`}
          value={value.owner}
          onChange={(event) => set({ owner: event.target.value })}
          aria-invalid={isInvalid("owner")}
          autoComplete="off"
          placeholder="Alice Martin"
          className={INPUT}
        />
      </div>

      <div className="max-w-sm space-y-1.5">
        <label htmlFor={`${id}-role`} className="text-sm font-medium">
          Role
        </label>
        <p id={`${id}-role-hint`} className="text-muted-foreground text-xs">
          Sets the pod&apos;s repositories, tools, allowed hosts and folders.
        </p>
        <select
          id={`${id}-role`}
          value={value.role}
          onChange={(event) => set({ role: event.target.value })}
          aria-invalid={isInvalid("role")}
          aria-describedby={`${id}-role-hint`}
          className={INPUT}
        >
          {roles.map((role) => (
            <option key={role.alias} value={role.alias}>
              {role.alias}
            </option>
          ))}
        </select>
      </div>

      <div className="max-w-xl space-y-1.5">
        <label htmlFor={`${id}-keys`} className="text-sm font-medium">
          Developer keys
        </label>
        <p id={`${id}-keys-hint`} className="text-muted-foreground text-xs">
          One OpenSSH public key per line, such as the content of ~/.ssh/id_ed25519.pub. These keys
          and nothing else open the pod.
        </p>
        <textarea
          id={`${id}-keys`}
          value={keysText}
          onChange={(event) => {
            setKeysText(event.target.value);
            set({ developerKeys: parseKeys(event.target.value) });
          }}
          aria-invalid={isInvalid("developerKeys")}
          aria-describedby={`${id}-keys-hint`}
          rows={4}
          spellCheck={false}
          className={`${INPUT} h-auto py-2 font-mono`}
        />
      </div>

      <div className="space-y-2">
        <label className="flex items-start gap-2 text-sm font-medium">
          <input
            type="checkbox"
            checked={value.tools !== undefined}
            onChange={(event) => {
              if (event.target.checked) {
                set({ tools: [...roleTools] });
              } else {
                // Without `tools` (the key gone, not undefined) the pod gets its role's.
                const rest = { ...value };
                delete rest.tools;
                onChange(rest);
              }
            }}
            className="accent-primary mt-0.5 size-4"
          />
          Choose this pod&apos;s tools
        </label>
        <p className="text-muted-foreground text-xs">
          Unticked, the pod gets its role&apos;s tools, now and when the role changes.
        </p>
        {value.tools !== undefined ? (
          <ToolPicker tools={tools} value={value.tools} onChange={(next) => set({ tools: next })} />
        ) : null}
      </div>
    </div>
  );
}
