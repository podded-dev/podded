"use client";

import { useEffect, useState } from "react";

import { checkEnrolled } from "./check-enrolled";

/** How often the page asks whether the agent has enrolled. */
export const POLL_EVERY_MS = 5000;

export type EnrollmentStatus = "waiting" | "connected" | "expired";

/**
 * Watches an installation while its enrollment token is still unused: checks every 5 seconds
 * whether the agent has enrolled. Stops when it has ("connected"), when the token has expired
 * ("expired": nobody can enroll with it any more) and when the page is left.
 *
 * `check` throws when it could not find out; that is reported as `checkFailed` and tried again.
 */
export function useInstallationStatus({
  installationId,
  expiresAt,
  check = checkEnrolled,
}: {
  installationId: string;
  expiresAt: string;
  check?: (installationId: string) => Promise<boolean>;
}): { status: EnrollmentStatus; checkFailed: boolean } {
  const [status, setStatus] = useState<EnrollmentStatus>("waiting");
  const [checkFailed, setCheckFailed] = useState(false);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function tick() {
      try {
        const enrolled = await check(installationId);
        if (stopped) return;
        setCheckFailed(false);
        if (enrolled) {
          setStatus("connected");
          return;
        }
      } catch {
        if (stopped) return;
        setCheckFailed(true);
      }
      // Checked after the agent: one that enrolled in the last moment still counts.
      if (Date.now() >= Date.parse(expiresAt)) {
        setStatus("expired");
        return;
      }
      // The next check starts only once this one is done, so a slow answer never piles up requests.
      timer = setTimeout(tick, POLL_EVERY_MS);
    }

    timer = setTimeout(tick, POLL_EVERY_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [installationId, expiresAt, check]);

  return { status, checkFailed };
}
