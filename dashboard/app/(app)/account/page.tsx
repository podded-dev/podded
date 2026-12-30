import type { Metadata } from "next";
import { Suspense } from "react";

import { PageHeader } from "@/components/shell/page-header";
import { ContentSkeleton } from "@/components/shell/page-skeleton";
import { CONTACT_EMAIL } from "@/lib/contact";
import { requireMembership } from "@/lib/server/membership";
import { requireUser } from "@/lib/supabase/require-user";

import { OtherDevices } from "./other-devices";
import { ChangePasswordRow, PasswordLinkRow } from "./password-row";
import { Row } from "./row";

export const metadata: Metadata = { title: "Account" };

const ROLE_LABELS = { owner: "Owner", admin: "Admin" } as const;

// The session is request-time data, so it is read inside Suspense (cacheComponents).
async function AccountContent() {
  const user = await requireUser();
  const membership = await requireMembership(user.id);
  const signsInWith = (provider: string) =>
    user.identities?.some((identity) => identity.provider === provider) ?? false;

  return (
    <div className="max-w-2xl space-y-6">
      <section className="rounded-xl border px-6 pt-6 pb-3">
        <h2 className="text-base font-medium">Your account</h2>
        <div className="divide-y">
          <Row label="Email">{user.email}</Row>
          <Row label="Organization">{membership.organizationName}</Row>
          <Row label="Role">{ROLE_LABELS[membership.role]}</Row>
        </div>
      </section>

      <section className="rounded-xl border px-6 pt-6 pb-3">
        <h2 className="text-base font-medium">Sign-in methods</h2>
        <div className="divide-y">
          {signsInWith("email") ? <ChangePasswordRow /> : <PasswordLinkRow />}
          {signsInWith("google") ? (
            <Row label="Google">Connected</Row>
          ) : (
            <Row
              label="Google"
              hint="To connect it, choose “Continue with Google” with this email address the next time you log in."
            >
              Not connected
            </Row>
          )}
        </div>
      </section>

      <OtherDevices />

      <p className="text-muted-foreground text-sm">
        To change your email address or delete your account, write to{" "}
        <a
          href={`mailto:${CONTACT_EMAIL}`}
          className="text-foreground underline underline-offset-4 hover:no-underline"
        >
          {CONTACT_EMAIL}
        </a>{" "}
        from this address.
      </p>
    </div>
  );
}

export default function AccountPage() {
  return (
    <>
      <PageHeader title="Account" description="Who you are in Podded, and how you sign in." />
      <Suspense fallback={<ContentSkeleton />}>
        <AccountContent />
      </Suspense>
    </>
  );
}
