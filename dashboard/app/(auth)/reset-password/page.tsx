import type { Metadata } from "next";

import { AuthCard } from "../_components/auth-card";
import { ResetPasswordForm } from "./reset-password-form";

export const metadata: Metadata = { title: "Choose a new password" };

// Reached from the link in the reset email: /auth/callback signs the visitor in first, and the
// proxy sends anyone without a session to /login.
export default function ResetPasswordPage() {
  return (
    <AuthCard title="Choose a new password" description="Pick a password you have not used before.">
      <ResetPasswordForm />
    </AuthCard>
  );
}
