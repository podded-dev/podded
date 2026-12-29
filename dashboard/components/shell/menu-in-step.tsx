"use client";

import { useRouter } from "next/navigation";
import { createContext, useContext, useEffect } from "react";

import type { AttentionCounts } from "@/lib/installations/attention";
import type { NavInstallation } from "@/lib/installations/nav-installation";

/** The installations as the menu shows them, for the page beside it. */
export const MenuInstallations = createContext<readonly NavInstallation[]>([]);

/**
 * Keeps the menu's numbers those of the page. The menu is loaded once and kept from page to page, so a
 * page opened later can know more: this then has both loaded again, together. `attention` is the
 * page's own numbers, by installation id.
 */
export function MenuInStep({
  attention,
}: {
  attention: Readonly<Record<string, AttentionCounts>>;
}) {
  const router = useRouter();
  const installations = useContext(MenuInstallations);
  // What differs, as text: the same difference is asked about once, not on every render.
  const behind = installations
    .filter(({ id, attention: shown }) => id in attention && !sameCounts(shown, attention[id]))
    .map(({ id }) => `${id} ${JSON.stringify(attention[id])}`)
    .join();
  useEffect(() => {
    if (behind) router.refresh();
  }, [behind, router]);
  return null;
}

function sameCounts(a: AttentionCounts | undefined, b: AttentionCounts): boolean {
  return a?.problems === b.problems && a.blockedHosts === b.blockedHosts && a.keys === b.keys;
}
