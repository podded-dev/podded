"use client";

import { useEffect, useState, useSyncExternalStore } from "react";

import { fingerprintOf } from "@/lib/installations/seal";

import { MACHINE_KEY_COMMAND } from "./agent-commands";

export const SEAL_FAILED =
  "The value could not be sealed in this browser. Reload the page and try again.";

// The fingerprint this browser last sealed a secret to, per installation (ADR 16, "What it
// protects"): whoever can write to the dashboard's database could mark a key of their own as
// confirmed, so a change is shown, and checked against the machine, before anything is sealed to it.
// A convenience of this browser: storage that is blocked or cleared only means asking nothing.
const rememberedKey = (installationId: string) => `podded.sealedTo.${installationId}`;

function readRemembered(installationId: string): string | null {
  try {
    return localStorage.getItem(rememberedKey(installationId));
  } catch {
    return null;
  }
}

/** Another tab sealing a secret changes what is remembered. */
function onStorage(changed: () => void) {
  window.addEventListener("storage", changed);
  return () => window.removeEventListener("storage", changed);
}

function remember(installationId: string, fingerprint: string) {
  try {
    localStorage.setItem(rememberedKey(installationId), fingerprint);
  } catch {
    // Nothing remembered: the next time asks nothing either.
  }
}

/**
 * The machine key a form seals to (#287, ADR 16): its fingerprint, worked out here from the recipient
 * (a fingerprint read from the database could be anyone's), and whether it changed since this browser
 * last sealed a secret for the installation, which the admin must then check on the machine.
 * `ready` says whether sealing may go ahead; `sealed` remembers the key once a secret was saved.
 */
export function useSealTarget(installationId: string, recipient: string) {
  const [fingerprint, setFingerprint] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  // Read in the browser only: the server, which renders this first, has no storage.
  const stored = useSyncExternalStore(
    onStorage,
    () => readRemembered(installationId),
    () => null,
  );
  // What this form sealed to just now: storage does not tell its own tab.
  const [sealedNow, setSealedNow] = useState<string | null>(null);
  const remembered = sealedNow ?? stored;
  const [checked, setChecked] = useState(false);

  useEffect(() => {
    let current = true;
    fingerprintOf(recipient).then(
      (computed) => current && setFingerprint(computed),
      () => current && setFailed(true),
    );
    return () => {
      current = false;
    };
  }, [recipient]);

  const changed = remembered !== null && fingerprint !== null && remembered !== fingerprint;
  return {
    fingerprint,
    failed,
    remembered,
    changed,
    checked,
    setChecked,
    ready: fingerprint !== null && (!changed || checked),
    sealed(to: string) {
      remember(installationId, to);
      setSealedNow(to);
      setChecked(false);
    },
  };
}

/** The fingerprint sealed to, with what it proves; `children` says where the machine sends the value. */
export function SealedTo({
  fingerprint,
  children,
}: {
  fingerprint: string | null;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <p className="text-sm">Sealed in this browser to the machine key with the fingerprint</p>
      {fingerprint ? (
        <code className="block font-mono text-base tracking-wide">{fingerprint}</code>
      ) : (
        <p className="text-muted-foreground text-sm">Working out the fingerprint…</p>
      )}
      <p className="text-muted-foreground text-sm">
        It is the one <code className="break-all">{MACHINE_KEY_COMMAND}</code> prints on the
        machine. {children}
      </p>
    </div>
  );
}

/** The machine key changed since this browser last sealed: check it on the machine first. */
export function MachineKeyChanged({
  remembered,
  fingerprint,
  checked,
  onCheck,
}: {
  remembered: string;
  fingerprint: string;
  checked: boolean;
  onCheck: (checked: boolean) => void;
}) {
  return (
    <div role="alert" className="border-destructive space-y-2 rounded-xl border-2 p-4 text-sm">
      <p className="font-semibold">
        The machine key changed since this browser last sealed a secret for this installation.
      </p>
      <p>Last time:</p>
      <code className="block font-mono">{remembered}</code>
      <p>Now:</p>
      <code className="block font-mono">{fingerprint}</code>
      <p>
        Run <code className="break-all">{MACHINE_KEY_COMMAND}</code> on the machine. Seal only if it
        prints the new fingerprint: otherwise someone who can change Podded&apos;s data may have put
        a key of their own in place of the machine&apos;s.
      </p>
      <label className="flex items-center gap-2 font-medium">
        <input
          type="checkbox"
          checked={checked}
          onChange={(event) => onCheck(event.target.checked)}
        />
        The machine prints this fingerprint
      </label>
    </div>
  );
}
