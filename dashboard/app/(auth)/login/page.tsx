import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { AuthCard, authLinkClass } from "../_components/auth-card";
import { noticeFor } from "../login-notice";
import { LoginForm } from "./login-form";

export const metadata: Metadata = { title: "Log in" };

// Reading the query string is request-time data, so it happens inside Suspense: the page shell and
// the form are prerendered, and the notice (if any) appears as soon as the request is known.
async function LoginFormWithNotice({
  searchParams,
}: {
  searchParams: Promise<{ error?: string | string[] }>;
}) {
  const { error } = await searchParams;
  return <LoginForm notice={noticeFor(error)} />;
}

export default function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  return (
    <AuthCard
      title="Log in"
      description="Welcome back."
      footer={
        <>
          No account yet?{" "}
          <Link href="/signup" className={authLinkClass}>
            Sign up
          </Link>
        </>
      }
    >
      <Suspense fallback={<LoginForm />}>
        <LoginFormWithNotice searchParams={searchParams} />
      </Suspense>
    </AuthCard>
  );
}
