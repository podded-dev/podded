import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { CardSkeleton } from "@/components/shell/page-skeleton";
import { getMembership } from "@/lib/server/membership";
import { requireUser } from "@/lib/supabase/require-user";

import { AuthCard, authLinkClass } from "../(auth)/_components/auth-card";
import { OnboardingForm } from "./onboarding-form";

export const metadata: Metadata = { title: "Create your organization" };

// Reading the session is request-time data, so it happens inside Suspense (cacheComponents).
async function OnboardingContent() {
  const user = await requireUser();
  // Someone who already has an organization has nothing to set up.
  if (await getMembership(user.id)) redirect("/installations");

  return (
    <AuthCard
      title="Create your organization"
      description="Your organization holds your installations and your team."
      footer={
        <form action="/logout" method="post">
          Signed in as {user.email}.{" "}
          <button type="submit" className={authLinkClass}>
            Log out
          </button>
        </form>
      }
    >
      <OnboardingForm />
    </AuthCard>
  );
}

export default function OnboardingPage() {
  return (
    <Suspense fallback={<CardSkeleton />}>
      <OnboardingContent />
    </Suspense>
  );
}
