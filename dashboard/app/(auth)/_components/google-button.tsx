import { signInWithGoogle } from "../actions";

/** "Continue with Google": a plain form, so it works before any script has loaded. */
export function GoogleButton() {
  return (
    <form action={signInWithGoogle}>
      <button
        type="submit"
        className="bg-background hover:bg-muted focus-visible:ring-ring/50 inline-flex h-9 w-full items-center justify-center gap-2 rounded-lg border px-4 text-sm font-medium outline-none focus-visible:ring-3"
      >
        <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
          <path
            fill="#4285F4"
            d="M22.5 12.2c0-.8-.1-1.5-.2-2.2H12v4.3h5.9a5 5 0 0 1-2.2 3.3v2.7h3.5c2.1-1.9 3.3-4.7 3.3-8.1Z"
          />
          <path
            fill="#34A853"
            d="M12 23c3 0 5.5-1 7.3-2.7l-3.5-2.7c-1 .7-2.2 1.1-3.8 1.1-2.9 0-5.4-2-6.3-4.6H2.1v2.8A11 11 0 0 0 12 23Z"
          />
          <path
            fill="#FBBC05"
            d="M5.7 14.1a6.6 6.6 0 0 1 0-4.2V7.1H2.1a11 11 0 0 0 0 9.8l3.6-2.8Z"
          />
          <path
            fill="#EA4335"
            d="M12 5.4c1.6 0 3.1.6 4.2 1.7l3.1-3.1A11 11 0 0 0 2.1 7.1l3.6 2.8C6.6 7.4 9.1 5.4 12 5.4Z"
          />
        </svg>
        Continue with Google
      </button>
    </form>
  );
}

/** The line between the Google button and the email form. */
export function OrDivider() {
  return (
    <div className="text-muted-foreground my-5 flex items-center gap-3 text-xs" role="separator">
      <span className="bg-border h-px flex-1" />
      or
      <span className="bg-border h-px flex-1" />
    </div>
  );
}
