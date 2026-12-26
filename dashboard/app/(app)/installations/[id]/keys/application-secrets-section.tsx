"use client";

import { AlertDialog } from "@base-ui/react/alert-dialog";
import { TriangleAlert } from "lucide-react";
import { useId, useState } from "react";
import { ZodError } from "zod";

import { Button } from "@/components/ui/button";
import {
  APPLICATION_SECRET_KIND,
  type ApplicationSecret,
  type MachineKey,
  sealedEnvelopeSchema,
  type WorkspaceSettings,
  workspaceSettingsSchema,
} from "@/lib/contracts";
import { diffWorkspaceSettings } from "@/lib/diff-workspace-settings";
import {
  type ApplicationSecretRow,
  type ApplicationSecretSealing,
  type ApplicationSecretStatus,
  type ApplicationSecretUse,
  makePlaceholder,
  nextVersion,
} from "@/lib/installations/application-secrets";
import { formatDateTime } from "@/lib/installations/format";
import { sealEnvelope } from "@/lib/installations/seal";
import { parseHosts, withSecret } from "@/lib/settings/secret-change";
import { describeWorkspaceIssues } from "@/lib/settings/workspace-issues";

import { removeApplicationSecret, saveSealedApplicationSecret } from "./actions";
import { removeApplicationSecretCommand, setApplicationSecretCommand } from "./agent-commands";
import { MachineKeyChanged, SEAL_FAILED, SealedTo, useSealTarget } from "./seal-target";

const INPUT =
  "border-input bg-background focus-visible:border-ring focus-visible:ring-ring/50 w-full rounded-lg border px-3 text-base transition-colors outline-none focus-visible:ring-3 sm:text-sm";
const BLOCKED = {
  "no-machine-key": "Values are sealed to the machine key: confirm it above first.",
  "machine-key-pending":
    "A new machine key waits for a decision above: confirm or dismiss it, then enter values.",
} as const;

/** What the machine does with a secret, in a few words. */
export function describeSecretStatus(status: ApplicationSecretStatus): string {
  switch (status.status) {
    case "no-value":
      return "No value yet: enter it. Until then the pods' placeholder reaches nothing.";
    case "saved":
      if (status.inUse) return `In use (version ${status.version}).`;
      return status.machineReports
        ? `Saved (version ${status.version}): the machine applies it at its next poll.`
        : `Saved (version ${status.version}): waiting for the machine to report.`;
    case "enter-again":
      switch (status.reason) {
        case "bound-hosts-changed":
          return status.hosts.length > 0
            ? `Bound hosts changed: enter the secret again. Until then it is not sent to ${status.hosts.join(", ")}.`
            : "Bound hosts changed: enter the secret again.";
        case "machine-key-changed":
          return "Sealed to a machine key that is no longer the confirmed one: enter it again.";
        case "machine-key-pending":
          return "A new machine key waits for a decision: confirm or dismiss it above, then enter it again.";
        case "cannot-be-opened":
          return "The machine cannot open it: enter it again.";
      }
    case "older-version-refused":
      return `The machine refused version ${status.version}, older than one it already has: enter it again.`;
    case "set-on-machine":
      return status.boundHostsChanged
        ? "Set on the machine, but not for every bound host: set it again there with each one."
        : "Set on the machine.";
  }
}

/**
 * Which pods used a secret, and when (#302): its last use, then each pod's, with the broker's counts
 * when it has some since it started counting. A secret no pod ever had sent says so, once the machine
 * reported counts for it: until then its use is not known.
 */
function LastUsed({ use }: { use: ApplicationSecretUse }) {
  const counted = (pod: ApplicationSecretUse["pods"][number]) =>
    use.since === null
      ? []
      : [
          ...(pod.injected > 0 ? [`${pod.injected} sent`] : []),
          ...(pod.refused > 0 ? [`${pod.refused} refused`] : []),
        ];
  const anyCounted = use.pods.some((pod) => counted(pod).length > 0);
  return (
    <>
      <p>
        {use.lastUsed !== null
          ? formatDateTime(use.lastUsed)
          : use.since !== null
            ? "Never used"
            : "No use reported yet"}
      </p>
      {use.pods.length > 0 ? (
        <ul className="text-muted-foreground mt-1 text-xs">
          {use.pods.map((pod) => (
            <li key={pod.pod}>
              {[
                `${pod.pod}: ${pod.lastUsed === null ? "never sent" : formatDateTime(pod.lastUsed)}`,
                ...counted(pod),
              ].join(", ")}
            </li>
          ))}
        </ul>
      ) : null}
      {anyCounted ? (
        <p className="text-muted-foreground mt-1 text-xs">
          Counts since {formatDateTime(use.since!)}.
        </p>
      ) : null}
    </>
  );
}

/** The label of a row's button that seals a new value. */
const enterLabel = (status: ApplicationSecretStatus) =>
  status.status === "no-value"
    ? "Enter the value"
    : status.status === "saved"
      ? "Replace the value"
      : "Enter it again";

/**
 * The application secrets (#301, ADR 17): each one's name, placeholder, bound hosts, roles, what the
 * machine does with it and which pods used it, when (#302); for an owner or admin, adding one, replacing its value and removing it.
 * The value is sealed in the browser to the confirmed machine key with its bound hosts, so Podded can
 * never read it, nor make the machine send it anywhere else. Its public part is saved as a new settings
 * version, reviewed first like any. A secret set on the machine (#289) is changed there only.
 */
export function ApplicationSecretsSection({
  installationId,
  settings,
  baseVersion,
  rows,
  sealing,
  versions,
  canManage,
}: {
  installationId: string;
  settings: WorkspaceSettings | null;
  baseVersion: number | null;
  rows: ApplicationSecretRow[];
  sealing: ApplicationSecretSealing;
  /** The stored version of each name, removed ones included. */
  versions: Record<string, number>;
  canManage: boolean;
}) {
  // null: the list; a secret: replacing its value; "new": adding one.
  const [editing, setEditing] = useState<ApplicationSecret | "new" | null>(null);
  const note = (text: React.ReactNode) => <p className="text-muted-foreground text-sm">{text}</p>;
  const sealTo = "to" in sealing ? sealing.to : null;
  const onMachine = rows.filter((row) => row.status.status === "set-on-machine");

  return (
    <section aria-labelledby="keys-application-secrets" className="space-y-4">
      <h2 id="keys-application-secrets" className="text-lg font-semibold">
        Application secrets
      </h2>
      {note(
        "Credentials a role's pods use without holding them, such as a Stripe test key. The pods get a placeholder under the secret's name; the machine's secret broker puts the value in their requests to its bound hosts, and only there. The value is sealed in your browser with its bound hosts, so Podded can neither read it nor send it elsewhere. The machine reports which pods used each one and when, never what they sent.",
      )}

      {rows.length === 0 ? (
        note("No application secret yet.")
      ) : (
        <div className="overflow-x-auto rounded-xl border">
          <table className="w-full text-left text-sm">
            <thead className="text-muted-foreground border-b text-xs">
              <tr>
                <th scope="col" className="px-4 py-2.5 font-medium">
                  Name
                </th>
                <th scope="col" className="px-4 py-2.5 font-medium">
                  Placeholder
                </th>
                <th scope="col" className="px-4 py-2.5 font-medium">
                  Bound hosts
                </th>
                <th scope="col" className="px-4 py-2.5 font-medium">
                  Roles
                </th>
                <th scope="col" className="px-4 py-2.5 font-medium">
                  On the machine
                </th>
                <th scope="col" className="px-4 py-2.5 font-medium">
                  Last used
                </th>
                <th scope="col" className="px-4 py-2.5 font-medium">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {rows.map(({ secret, status, use }) => (
                <tr key={secret.name}>
                  <th scope="row" className="px-4 py-3 font-mono font-medium whitespace-nowrap">
                    {secret.name}
                  </th>
                  <td className="px-4 py-3">
                    <code className="font-mono text-xs break-all">{secret.placeholder}</code>
                  </td>
                  <td className="px-4 py-3">
                    <ul>
                      {secret.boundHosts.map((host) => (
                        <li key={host}>{host}</li>
                      ))}
                    </ul>
                  </td>
                  <td className="px-4 py-3">
                    {secret.roles.length > 0 ? (
                      <ul>
                        {secret.roles.map((role) => (
                          <li key={role}>{role}</li>
                        ))}
                      </ul>
                    ) : (
                      "None"
                    )}
                  </td>
                  <td className="px-4 py-3">{describeSecretStatus(status)}</td>
                  <td className="px-4 py-3">
                    <LastUsed use={use} />
                  </td>
                  <td className="px-4 py-3 text-right whitespace-nowrap">
                    {canManage && status.status !== "set-on-machine" ? (
                      <>
                        {sealTo ? (
                          <Button variant="outline" size="sm" onClick={() => setEditing(secret)}>
                            {enterLabel(status)}
                          </Button>
                        ) : null}{" "}
                        <RemoveSecretButton installationId={installationId} name={secret.name} />
                      </>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {onMachine.map(({ secret }) =>
        note(
          <span key={secret.name} className="block">
            {secret.name} is set on the machine, which wins over a value saved here. To change it,
            on the machine:{" "}
            <code className="break-all">
              {setApplicationSecretCommand(secret.name, secret.boundHosts)}
            </code>{" "}
            reads the new value without showing it;{" "}
            <code className="break-all">{removeApplicationSecretCommand(secret.name)}</code> takes
            it off.
          </span>,
        ),
      )}

      {canManage && settings && sealTo && editing !== null ? (
        <SecretForm
          key={editing === "new" ? "new" : editing.name}
          installationId={installationId}
          settings={settings}
          baseVersion={baseVersion}
          replacing={editing === "new" ? null : editing}
          versions={versions}
          sealTo={sealTo}
          onDone={() => setEditing(null)}
        />
      ) : null}
      {canManage && settings && sealTo && editing === null ? (
        <Button onClick={() => setEditing("new")}>Add a secret</Button>
      ) : null}
      {canManage && !settings
        ? note("Application secrets go to roles' pods: create a role first.")
        : null}
      {canManage && "blocked" in sealing ? note(BLOCKED[sealing.blocked]) : null}
      {canManage ? null : note("An owner or admin adds and changes application secrets.")}
    </section>
  );
}

/**
 * Adding a secret, or sealing a new value for one: the form, then a review of what the settings save
 * changes (with an offer to add bound hosts a receiving role does not allow, which is never done
 * silently, and the hosts anyone can write to), then sealing and saving.
 */
function SecretForm({
  installationId,
  settings,
  baseVersion,
  replacing,
  versions,
  sealTo,
  onDone,
}: {
  installationId: string;
  settings: WorkspaceSettings;
  baseVersion: number | null;
  replacing: ApplicationSecret | null;
  versions: Record<string, number>;
  sealTo: MachineKey;
  onDone: () => void;
}) {
  const id = useId();
  const target = useSealTarget(installationId, sealTo.recipient);
  const [name, setName] = useState(replacing?.name ?? "");
  const [value, setValue] = useState("");
  const [hosts, setHosts] = useState(replacing?.boundHosts.join("\n") ?? "");
  const [roles, setRoles] = useState<string[]>(replacing?.roles ?? []);
  // Made once per form: a placeholder is the dashboard's, and kept when the value is replaced.
  const [placeholder] = useState(() => replacing?.placeholder ?? makePlaceholder());
  const [reviewing, setReviewing] = useState(false);
  const [addHosts, setAddHosts] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const secret: ApplicationSecret = {
    name: name.trim(),
    placeholder,
    boundHosts: parseHosts(hosts),
    roles: settings.roles.map((role) => role.alias).filter((alias) => roles.includes(alias)),
  };
  const version = nextVersion(versions, secret.name);
  const envelope = {
    v: 1 as const,
    installation: installationId,
    kind: APPLICATION_SECRET_KIND,
    name: secret.name,
    destination: secret.boundHosts,
    value,
    version,
  };
  const change = withSecret(settings, secret, addHosts);

  function review() {
    setError(null);
    // The settings as they would be with the hosts added: what is left is wrong whatever is chosen.
    const candidate = withSecret(settings, secret, true).settings;
    const parsed = workspaceSettingsSchema.safeParse(candidate);
    // The same name would replace that secret: from the list only, where the form says so.
    const taken =
      replacing === null &&
      (settings.applicationSecrets ?? []).some((other) => other.name === secret.name);
    const found = taken
      ? [`${secret.name} already exists: replace its value from the list instead.`]
      : parsed.success
        ? []
        : describeWorkspaceIssues(candidate, parsed.error.issues).map((problem) => problem.text);
    if (found.length === 0) {
      const sealed = sealedEnvelopeSchema.safeParse(envelope);
      // The contract's own words for what is wrong with the value; they never quote it.
      if (!sealed.success) found.push(sealed.error.issues[0].message);
    }
    setProblems(found);
    setReviewing(found.length === 0);
  }

  async function seal() {
    const { fingerprint } = target;
    const parsed = workspaceSettingsSchema.safeParse(change.settings);
    if (fingerprint === null || !parsed.success) return;
    setBusy(true);
    setError(null);
    let ciphertext: string;
    try {
      ciphertext = await sealEnvelope(sealTo.recipient, envelope);
    } catch (failure) {
      setError(failure instanceof ZodError ? failure.issues[0].message : SEAL_FAILED);
      setBusy(false);
      return;
    }
    const result = await saveSealedApplicationSecret(installationId, baseVersion, parsed.data, {
      name: secret.name,
      version,
      fingerprint,
      boundHosts: secret.boundHosts,
      ciphertext,
    });
    setBusy(false);
    if (result.status === "ok") {
      setValue("");
      target.sealed(fingerprint);
      onDone();
    } else {
      setError(result.message);
    }
  }

  const shownError = error ?? (target.failed ? SEAL_FAILED : null);
  const blocked = change.missing.length > 0 && !addHosts;
  const changes = diffWorkspaceSettings(settings, change.settings).changes;

  return (
    <section aria-labelledby={`${id}-title`} className="max-w-2xl space-y-4 rounded-xl border p-4">
      <h3 id={`${id}-title`} className="font-semibold">
        {replacing ? `A new value for ${replacing.name}` : "New application secret"}
      </h3>
      <div className="space-y-1.5">
        <label htmlFor={`${id}-name`} className="text-sm font-medium">
          Name
        </label>
        <input
          id={`${id}-name`}
          value={name}
          readOnly={replacing !== null}
          onChange={(event) => {
            setName(event.target.value);
            setReviewing(false);
          }}
          autoComplete="off"
          spellCheck={false}
          className={`${INPUT} h-10 font-mono`}
        />
        <p className="text-muted-foreground text-sm">
          The environment variable the code reads, for example <code>STRIPE_KEY</code>. The pods get
          the placeholder under this name.
        </p>
      </div>
      <div className="space-y-1.5">
        <label htmlFor={`${id}-value`} className="text-sm font-medium">
          Value
        </label>
        <input
          id={`${id}-value`}
          type="password"
          value={value}
          onChange={(event) => {
            setValue(event.target.value);
            setReviewing(false);
          }}
          autoComplete="off"
          spellCheck={false}
          className={`${INPUT} h-10`}
        />
      </div>
      <div className="space-y-1.5">
        <label htmlFor={`${id}-hosts`} className="text-sm font-medium">
          Bound hosts
        </label>
        <textarea
          id={`${id}-hosts`}
          value={hosts}
          rows={3}
          onChange={(event) => {
            setHosts(event.target.value);
            setReviewing(false);
          }}
          spellCheck={false}
          className={`${INPUT} py-2 font-mono`}
        />
        <p className="text-muted-foreground text-sm">
          The exact hosts the value may be sent to, one per line, such as{" "}
          <code>api.stripe.com</code>. Sealed with the value: binding another host later means
          entering it again.
        </p>
      </div>
      <fieldset className="space-y-1.5">
        <legend className="text-sm font-medium">Roles whose pods get it</legend>
        {settings.roles.map((role) => (
          <label key={role.alias} className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={roles.includes(role.alias)}
              onChange={(event) => {
                setRoles(
                  event.target.checked
                    ? [...roles, role.alias]
                    : roles.filter((alias) => alias !== role.alias),
                );
                setReviewing(false);
              }}
            />
            {role.alias}
          </label>
        ))}
      </fieldset>

      {problems.length > 0 ? (
        <div role="alert" className="text-destructive space-y-1 text-sm">
          <p>Fix these first:</p>
          <ul className="list-disc space-y-1 pl-5">
            {problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {reviewing ? (
        <div className="space-y-4 border-t pt-4">
          <h4 className="font-medium">Review</h4>
          {changes.length > 0 ? (
            <ul className="list-disc space-y-1 pl-5 text-sm">
              {changes.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          ) : null}
          {change.notes.map((line) => (
            <p key={line} className="text-sm">
              {line}
            </p>
          ))}
          {change.missing.length > 0 ? (
            <div className="space-y-2 rounded-xl border p-3 text-sm">
              <ul className="space-y-1">
                {change.missing.map(({ role, hosts: lacking }) => (
                  <li key={role}>
                    The role {role} does not allow {lacking.join(", ")}, so its pods could not reach{" "}
                    {lacking.length === 1 ? "it" : "them"}: a secret is only ever bound to hosts its
                    roles allow.
                  </li>
                ))}
              </ul>
              <label className="flex items-center gap-2 font-medium">
                <input
                  type="checkbox"
                  checked={addHosts}
                  onChange={(event) => setAddHosts(event.target.checked)}
                />
                Add {[...new Set(change.missing.flatMap((entry) => entry.hosts))].join(", ")} to the
                allowed hosts of {change.missing.map((entry) => entry.role).join(", ")}
              </label>
            </div>
          ) : null}
          {change.warnings.length > 0 ? (
            <div className="flex items-start gap-2 rounded-xl border p-3 text-sm">
              <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
              <div className="space-y-1">
                <p className="font-medium">Hosts anyone can write to</p>
                <ul className="space-y-1">
                  {change.warnings.map((warning) => (
                    <li key={warning}>{warning}</li>
                  ))}
                </ul>
                <p>
                  A host that sends a request&apos;s headers back gives the value to the pod. You
                  can still save.
                </p>
              </div>
            </div>
          ) : null}
          <SealedTo fingerprint={target.fingerprint}>
            Only the machine can open the value; Podded stores it but cannot read it, and the
            machine sends it to {secret.boundHosts.join(", ")} only.
          </SealedTo>
          {target.changed && target.remembered && target.fingerprint ? (
            <MachineKeyChanged
              remembered={target.remembered}
              fingerprint={target.fingerprint}
              checked={target.checked}
              onCheck={target.setChecked}
            />
          ) : null}
        </div>
      ) : null}

      {shownError ? (
        <p role="alert" className="text-destructive text-sm">
          {shownError}
        </p>
      ) : null}
      <div className="flex gap-2">
        {reviewing ? (
          <Button disabled={busy || blocked || !target.ready} onClick={seal}>
            {busy ? "Sealing…" : "Seal and save"}
          </Button>
        ) : (
          <Button onClick={review}>Review</Button>
        )}
        <Button variant="outline" disabled={busy} onClick={onDone}>
          Cancel
        </Button>
      </div>
    </section>
  );
}

/**
 * Remove an application secret, behind a dialog: its value stops at the machine's next poll and the
 * pods of its roles lose it, but the service still accepts it until it is revoked there.
 */
function RemoveSecretButton({ installationId, name }: { installationId: string; name: string }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function remove() {
    setBusy(true);
    setError(null);
    const result = await removeApplicationSecret(installationId, name);
    setBusy(false);
    if (result.status === "ok") setOpen(false);
    else setError(result.message);
  }

  return (
    <AlertDialog.Root
      open={open}
      onOpenChange={(next) => {
        if (busy) return;
        setOpen(next);
        if (!next) setError(null);
      }}
    >
      <AlertDialog.Trigger render={<Button variant="outline" size="sm" />}>
        Remove
      </AlertDialog.Trigger>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="fixed inset-0 bg-black/40" />
        <AlertDialog.Popup className="bg-background fixed top-1/2 left-1/2 w-[min(32rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 space-y-4 rounded-xl border p-6 shadow-lg">
          <AlertDialog.Title className="text-lg font-semibold">Remove {name}?</AlertDialog.Title>
          <AlertDialog.Description className="text-muted-foreground space-y-3 text-sm">
            <span className="block">
              The machine stops sending its value at its next poll, and the pods of its roles
              restart without it. Adding it again later gives it a new placeholder.
            </span>
            <span className="block">
              Removing it from Podded does not revoke it at the service: if it leaked, revoke it
              there.
            </span>
          </AlertDialog.Description>
          {error ? (
            <p role="alert" className="text-destructive text-sm">
              {error}
            </p>
          ) : null}
          <div className="flex justify-end gap-2">
            <AlertDialog.Close render={<Button variant="outline" disabled={busy} />}>
              Cancel
            </AlertDialog.Close>
            <Button onClick={remove} disabled={busy}>
              {busy ? "Removing…" : "Remove"}
            </Button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
