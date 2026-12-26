# Podded dashboard

Control plane for Podded installations: clients sign up, register installations, and choose
models and groups. A small agent on the client's machine fetches the settings and reports status.
The dashboard never connects to a client's machine.

## Run locally

Requires Node 22 (see `.nvmrc`) and a Supabase project (below).

```sh
npm ci
cp .env.example .env.local    # then fill in the values from your Supabase project
npm run dev                   # port 3131; it must match NEXT_PUBLIC_SITE_URL (http://localhost:3131)
```

Without a real `.env.local` the app refuses to start and names the missing variables. With
placeholder values it starts, but every login or signup shows "Something went wrong on our side".

## Supabase project

The dashboard runs against a hosted Supabase project (pick an EU region; it cannot be changed later).

1. **Keys.** Settings > API Keys: put the project URL, the publishable key and the secret key in
   `.env.local` (`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`,
   `SUPABASE_SERVICE_ROLE_KEY`). The secret key bypasses row level security: only in that file,
   never in a `NEXT_PUBLIC_` variable, never committed.
2. **Tables.** The schema is in `supabase/migrations`. Link once, then push:

   ```sh
   npx supabase login
   npx supabase link --project-ref <project id>     # Settings > General > Project ID
   npm run db:push -- --dry-run                       # lists what would be applied
   npm run db:push                                    # applies it to the hosted project
   npm run db:migrations                              # Local and Remote columns should match
   ```

   In this CLI version `db push` targets a local Docker database unless `--remote` is given;
   the `npm run db:*` scripts already pass it. Run `db:push` again after each new migration.

3. **Auth settings** (Authentication in the Supabase dashboard):
   - URL Configuration: Site URL `http://localhost:3131`; Redirect URLs `http://localhost:3131/**`
     (add the production domain when there is one).
   - Email provider: "Confirm email" on, minimum password length 8 (the forms enforce the same).
4. **Email limit.** The built-in email sender allows only a few emails per hour. If signup cannot
   send, that is the cause. To test without email, add a user by hand under Authentication > Users
   (tick auto-confirm), or configure your own SMTP provider.

## Sign in with Google

"Continue with Google" on the login and sign-up pages. Supabase manages the sign-in and is the only
place that holds the Google client secret: the dashboard never sees it, and it must not appear in
this repository, in `.env*` files or in logs. The dashboard starts the sign-in (`signInWithGoogle`
in `app/(auth)/actions.ts`) and finishes it in `/auth/callback`, the same route as the emailed links.
A first-time Google user has no organization yet, so the app layout sends them to `/onboarding`,
exactly like an email sign-up.

**Setup (owner, once per environment):**

1. **Google Cloud Console → Google Auth Platform.** Create a project and configure the app (name
   Podded, support email, audience External). Branding: home page `https://podded.dev`, privacy
   policy `https://podded.dev/privacy`, authorized domain `podded.dev`. Create a client of type
   **Web application** whose authorized redirect URI is the Supabase callback shown under
   Authentication → Providers → Google (`https://<project>.supabase.co/auth/v1/callback`). Keep only
   the basic scopes (email, profile, openid). **Publish** the app (with only these scopes it needs no
   review), once the privacy page is live.
2. **Supabase → Authentication → Providers → Google.** Enable it and paste the client ID and secret
   into Supabase's own fields.
3. **Supabase → Authentication → URL Configuration.** Site URL `https://app.podded.dev`; redirect
   URLs include `https://app.podded.dev/auth/callback`.

**Same address, two methods.** Supabase links a Google sign-in to an existing email account only
when the email is verified on both sides (Google verifies its emails; an email-and-password account
is verified once its confirmation link was used). Keep "Confirm email" on (above) and leave
"Allow manual linking" off. Never link to an unverified email: that would let someone take over an
account. Check this once on the hosted project: create an unconfirmed email account, then try Google
with the same address, and confirm you do not get into that account.

**Test locally.** Use a separate Google client (never the production one) with
`http://127.0.0.1:54321/auth/v1/callback` as redirect URI, and put it in a local Supabase's
`config.toml` provider block using `env(...)` references to variables in a git-ignored file, or in a
separate Supabase test project. With the dashboard on `http://localhost:3131` (Site URL and redirect
URL as above), press "Continue with Google". Check three cases: a new Google account lands on
`/onboarding`; a returning one lands on `/installations`; refusing at Google's screen brings you to
`/login` with a message and no session.

## Scripts

| Command                 | What it does                                      |
| ----------------------- | ------------------------------------------------- |
| `npm run dev`           | Start the dev server                              |
| `npm run lint`          | ESLint                                            |
| `npm run typecheck`     | TypeScript, strict                                |
| `npm test`              | Vitest unit tests                                 |
| `npm run build`         | Production build                                  |
| `npm run test:e2e`      | Playwright (added in later tickets)               |
| `npm run test:db`       | SQL tests on a throwaway Postgres (needs Docker)  |
| `npm run db:push`       | Apply `supabase/migrations` to the hosted project |
| `npm run db:migrations` | Applied migrations, local vs hosted               |

## Documentation

- [`docs/deploy.md`](docs/deploy.md): runbook for deploying the dashboard on a VPS (server, DNS,
  Caddy, Docker, environment file, Supabase and mail, troubleshooting), plus the environment
  variable reference.

**Decision: `NEXT_PUBLIC_*` at run time.** The four `NEXT_PUBLIC_*` values are build arguments
(inlined into the browser bundle) and must also be in the container's env file, because the server
validates them at startup. The `Dockerfile` does not carry them into the runtime stage.

More documentation (agent API, contributing) is added by later tickets.
