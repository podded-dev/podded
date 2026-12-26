import type { ProviderKeyView } from "@/lib/installations/provider-key";

import { REMOVE_PROVIDER_KEY_COMMAND, setProviderKeyCommand } from "./agent-commands";
import { ProviderKeyForm, RemoveProviderKeyButton } from "./provider-key-form";
import { ProviderKeyStatusText } from "./provider-key-status";

const BLOCKED = {
  "no-machine-key": "Keys are sealed to the machine key: confirm it above first.",
  "machine-key-pending":
    "A new machine key waits for a decision above: confirm or dismiss it, then enter the key.",
} as const;

/**
 * The model gateway's provider key (#287, ADR 16): its status, and for an owner or admin the form that
 * seals a new one in the browser to the confirmed machine key, and Remove. The dashboard never has
 * the key, so there is nothing of it to show. A key set on the machine instead (#289) is changed
 * there only: the section says how, offers no form, and Remove takes off only the key saved here.
 */
export function ProviderKeySection({
  installationId,
  view,
  removable,
  canManage,
}: {
  installationId: string;
  view: ProviderKeyView;
  /** A key is stored that Remove would take off: a sealed one, or one saved before keys were sealed. */
  removable: boolean;
  canManage: boolean;
}) {
  const { status, sealing } = view;
  const note = (text: React.ReactNode) => <p className="text-muted-foreground text-sm">{text}</p>;
  const onMachine = status.status === "set-on-machine";
  const command = (text: string) => <code className="break-all">{text}</code>;
  return (
    <section aria-labelledby="keys-provider-key" className="space-y-4">
      <h2 id="keys-provider-key" className="text-lg font-semibold">
        Provider key
      </h2>
      {note(
        "Your key for the model gateway's provider (Together, Fireworks…). It is sealed in your browser so that only the machine can open it: Podded stores it but cannot read it, and the machine sends it only to the address it was sealed for. Or set it on the machine itself: it then never passes through Podded or a browser, and wins over one saved here.",
      )}
      <p role="status" className="text-sm">
        <ProviderKeyStatusText installationId={installationId} status={status} />
      </p>
      {onMachine
        ? note(
            <>
              To change it, on the machine: {command(setProviderKeyCommand(status.gatewayHost))}{" "}
              reads the new key without showing it. {command(REMOVE_PROVIDER_KEY_COMMAND)} takes it
              off, and the key saved here, if any, applies again.
            </>,
          )
        : null}
      {canManage && "to" in sealing ? (
        <ProviderKeyForm
          installationId={installationId}
          destination={sealing.destination}
          sealTo={sealing.to}
          version={sealing.version}
        />
      ) : null}
      {canManage &&
      "blocked" in sealing &&
      sealing.blocked !== "no-gateway" &&
      sealing.blocked !== "set-on-machine"
        ? note(BLOCKED[sealing.blocked])
        : null}
      {canManage && removable ? (
        <RemoveProviderKeyButton installationId={installationId} besideMachineKey={onMachine} />
      ) : null}
      {canManage || onMachine ? null : note("An owner or admin enters the key.")}
    </section>
  );
}
