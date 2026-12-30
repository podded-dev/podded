import type { Metadata } from "next";

import { Logo } from "@/components/shell/logo";

import { ConnectForm } from "./connect-form";

// The page a connect link opens (#347, ADR 20): public, for a pod's developer, who has no account.
// The same page for every link: the link's token is in the address's fragment, which never reaches
// this server, so nothing here is rendered per request. Not for search engines, and no address it
// links to learns where the visitor came from.
export const metadata: Metadata = {
  title: "Connect your accounts",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function ConnectPage() {
  return (
    <main className="flex min-h-screen items-start justify-center px-4 py-12">
      <div className="w-full max-w-lg">
        <div className="mb-6 flex justify-center">
          <Logo size={36} />
        </div>
        <section className="bg-card text-card-foreground rounded-xl border p-6 shadow-sm">
          <h1 className="text-xl font-semibold tracking-tight">Connect your accounts</h1>
          <div className="mt-4">
            <ConnectForm />
          </div>
        </section>
      </div>
    </main>
  );
}
