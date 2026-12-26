"use client";

import { AlertDialog } from "@base-ui/react/alert-dialog";
import { useId, useState } from "react";
import { ZodError } from "zod";

import { Button } from "@/components/ui/button";
import { type MachineKey, PROVIDER_KEY_KIND, PROVIDER_KEY_NAME } from "@/lib/contracts";
import { sealEnvelope } from "@/lib/installations/seal";

import type { ProviderKeyActionResult } from "./action-results";
import { removeProviderKey, saveSealedProviderKey } from "./actions";
import { MachineKeyChanged, SEAL_FAILED, SealedTo, useSealTarget } from "./seal-target";

const INPUT =
  "border-input bg-background focus-visible:border-ring focus-visible:ring-ring/50 h-10 w-full rounded-lg border px-3 text-base transition-colors outline-none focus-visible:ring-3 sm:text-sm";

/**
 * Enter or replace the model gateway's provider key (#287, ADR 16). The key is sealed here, in the
 * browser, to the confirmed machine key with age, and only the ciphertext is sent: the dashboard can
 * never read it. The fingerprint shown is worked out here from the key sealed to, never taken from the
 * page's data, so it is what the machine prints (`machine-key`) or the key is not the machine's.
 */
export function ProviderKeyForm({
  installationId,
  destination,
  sealTo,
  version,
}: {
  installationId: string;
  /** The host of the gateway's address: where the machine may send the key. */
  destination: string;
  /** The confirmed machine key. Its fingerprint is not used: it is worked out from the recipient. */
  sealTo: MachineKey;
  /** The version to seal: the stored one plus one. */
  version: number;
}) {
  const id = useId();
  const target = useSealTarget(installationId, sealTo.recipient);
  const { fingerprint } = target;
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  async function seal() {
    if (fingerprint === null) return;
    setBusy(true);
    setError(null);
    setSaved(false);
    let ciphertext: string;
    try {
      ciphertext = await sealEnvelope(sealTo.recipient, {
        v: 1,
        installation: installationId,
        kind: PROVIDER_KEY_KIND,
        name: PROVIDER_KEY_NAME,
        destination,
        value,
        version,
      });
    } catch (failure) {
      // The contract's own words for what is wrong with the key; it never quotes it.
      setError(failure instanceof ZodError ? failure.issues[0].message : SEAL_FAILED);
      setBusy(false);
      return;
    }
    const result = await saveSealedProviderKey(installationId, {
      version,
      fingerprint,
      destination,
      ciphertext,
    });
    setBusy(false);
    if (result.status === "ok") {
      setValue("");
      setSaved(true);
      target.sealed(fingerprint);
    } else {
      setError(result.message);
    }
  }

  const shownError = error ?? (target.failed ? SEAL_FAILED : null);
  return (
    <div className="max-w-xl space-y-4">
      <SealedTo fingerprint={fingerprint}>
        Only the machine can open the key; Podded stores it but cannot read it, and the machine
        sends it to <code>{destination}</code> only.
      </SealedTo>

      {target.changed && target.remembered && fingerprint ? (
        <MachineKeyChanged
          remembered={target.remembered}
          fingerprint={fingerprint}
          checked={target.checked}
          onCheck={target.setChecked}
        />
      ) : null}

      {shownError ? (
        <p role="alert" className="text-destructive text-sm">
          {shownError}
        </p>
      ) : null}
      {saved ? (
        <p role="status" className="text-sm">
          Saved, sealed for the machine. It applies and tests it at its next poll.
        </p>
      ) : null}

      <div className="max-w-md space-y-1.5">
        <label htmlFor={`${id}-key`} className="text-sm font-medium">
          Provider key
        </label>
        <input
          id={`${id}-key`}
          type="password"
          value={value}
          onChange={(event) => setValue(event.target.value)}
          autoComplete="off"
          spellCheck={false}
          className={INPUT}
        />
      </div>
      <Button disabled={busy || value === "" || !target.ready} onClick={seal}>
        {busy ? "Sealing…" : "Seal and save"}
      </Button>
    </div>
  );
}

/**
 * Remove the provider key, behind a dialog: the machine takes it off the gateway at its next poll, but
 * the provider still accepts it until it is revoked there.
 */
export function RemoveProviderKeyButton({
  installationId,
  besideMachineKey = false,
}: {
  installationId: string;
  /** A key is set on the machine (#289): this removes only the one saved here, which it wins over. */
  besideMachineKey?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function remove() {
    setBusy(true);
    setError(null);
    const result: ProviderKeyActionResult = await removeProviderKey(installationId);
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
      <AlertDialog.Trigger render={<Button variant="outline" />}>
        {besideMachineKey ? "Remove the key saved here" : "Remove the key"}
      </AlertDialog.Trigger>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="fixed inset-0 bg-black/40" />
        <AlertDialog.Popup className="bg-background fixed top-1/2 left-1/2 w-[min(32rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 space-y-4 rounded-xl border p-6 shadow-lg">
          <AlertDialog.Title className="text-lg font-semibold">
            Remove the provider key?
          </AlertDialog.Title>
          <AlertDialog.Description className="text-muted-foreground space-y-3 text-sm">
            <span className="block">
              {besideMachineKey
                ? "The key set on the machine stays, and the gateway keeps using it. Once that one is removed on the machine, the gateway has no key."
                : "The machine takes it off the gateway at its next poll, and the gateway then offers no model."}
            </span>
            <span className="block">
              Removing it from Podded does not revoke it at the provider: if it leaked, revoke it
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
