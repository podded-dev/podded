"use client";

import { Check, Copy } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";

type CopyState = "idle" | "copied" | "failed";

const RESET_AFTER_MS = 2000;

/** The command to run, with a button that copies it. `label` names the button when a page has several. */
export function InstallCommandBox({
  command,
  label = "Copy command",
}: {
  command: string;
  label?: string;
}) {
  const [copy, setCopy] = useState<CopyState>("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => clearTimeout(timer.current), []);

  async function copyCommand() {
    let next: CopyState = "copied";
    try {
      // No clipboard on an insecure page: that is a failure like a refusal.
      if (!navigator.clipboard) throw new Error("No clipboard.");
      await navigator.clipboard.writeText(command);
    } catch {
      next = "failed";
    }
    setCopy(next);
    clearTimeout(timer.current);
    // A failure stays: the person has to read it and act on it.
    if (next === "copied") timer.current = setTimeout(() => setCopy("idle"), RESET_AFTER_MS);
  }

  return (
    <div>
      <div className="bg-muted/50 flex items-start gap-2 rounded-lg border p-3">
        <pre className="min-w-0 flex-1 overflow-x-auto text-sm">
          <code className="select-all">{command}</code>
        </pre>
        <Button type="button" variant="outline" size="sm" onClick={copyCommand}>
          {copy === "copied" ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
          <span className="sr-only">{label}</span>
          <span aria-hidden="true">Copy</span>
        </Button>
      </div>
      {/* Always in the page, so a screen reader announces the text when it changes. */}
      <p role="status" className="text-muted-foreground mt-1.5 min-h-5 text-xs">
        {copy === "copied" ? "Copied to the clipboard." : null}
        {copy === "failed" ? "Could not copy. Select the text and copy it yourself." : null}
      </p>
    </div>
  );
}
