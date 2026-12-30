# website

The one-page presentation site. A static Next.js export (`output: "export"`): no server code, no
database, no login, no cookies, no tracking. The product is **Podded**, at `podded.dev`.

```
podded.dev      → website/   (Cloudflare, static)
app.podded.dev  → dashboard  (the owner's server; never moves, installs carry its address)
```

## Run it locally

```bash
cd website
npm install
npm run dev        # http://localhost:3132
npm run build      # writes the static site to out/
```

`npm run lint`, `npm run typecheck` and `npm test` are what CI runs (`.github/workflows/website.yml`).

## Edit the content

- Wording: `lib/content.ts`. Name, domain, dashboard and docs addresses, and contact: `lib/site.ts`
  (`SITE_URL`, `DASHBOARD_URL` and `DOCS_URL` can be set in the build environment).
- The "Start with a pod" buttons lead to the dashboard's `/signup` and "Log in" to `/login`
  (`https://app.podded.dev`; `http://localhost:3131` under `npm run dev`). They do nothing useful until the
  dashboard is deployed at `app.podded.dev`. The site is static and cannot tell who is signed in.
- Sharing image: `app/opengraph-image.tsx`. The repository's own, `../.github/readme/social-preview.png`,
  is the same at GitHub's 1280×640. After a change, save it again at that size and upload it under the
  repository's Settings > General > Social preview (GitHub has no API for it).
- Privacy statement (`/privacy`) and legal notice (`/legal`): the owner's details (name, address,
  hosts, Supabase region, mail provider) are read from `lib/operator.ts`, where unfilled values say
  `TO FILL`. `next build` fails while any is left (CI sets `ALLOW_UNFILLED_LEGAL=1` to test the build
  itself; the Cloudflare build must not). Have the text reviewed before making the pages public.
- Layout: `app/page.tsx`. The hero's scene is `app/airlock-scene.tsx`, the agent in its dome
  `app/agent.tsx`: it appears only where the agent itself is doing something, and everything else is
  drawn as the thing it is (`app/pictures.tsx`). Colours (`app/globals.css`) are warm paper and near-black with the airlock's amber
  as the accent; green means allowed and red means blocked, and nothing else.
- Keep to what the product does today (`CONTEXT.md`, ADR 0001 and 0002). Anything planned goes under
  "coming" or is left out. No customer counts, logos, testimonials or certifications until they are real.
- Security headers: `public/_headers`. The CSP allows inline scripts because Next.js writes its own
  into the page; tighten it with hashes if that matters later.

## Hosting: Cloudflare Workers static assets

Cloudflare recommends **Workers static assets** (not Pages) for new projects, so that is what this
uses; `wrangler.jsonc` points it at `out/`. Pages remains supported and would also work.

1. Cloudflare dashboard → Workers & Pages → Create → connect this repository.
2. Root directory `website`; build command `npm run build`; deploy command `npx wrangler deploy`;
   non-production branch deploy command `npx wrangler versions upload` (this gives each PR a preview URL).
3. Settings → Build → **Build watch paths**: include `website/*`, so changes elsewhere do not build.
4. Pushing to `main` publishes.

### DNS (Cloudflare account)

1. Turn on two-factor authentication on the Cloudflare account first.
2. Add the domain to a free Cloudflare account; at the registrar, set the nameservers to the two
   Cloudflare gives you. The domain can stay registered where it was bought. The root domain on
   Cloudflare hosting must be a zone on this account, so Cloudflare DNS is required.
3. Worker → Settings → Domains: add the root domain as a custom domain, and `www`; add a redirect
   rule from `www.podded.dev` to `podded.dev`.
4. Add the record `app` → the dashboard server's IP, **DNS only** (grey cloud, not proxied), so the
   dashboard's certificate issuance and the agents' connections are unchanged.

## Before going public

- [x] Name (Podded) and domain (podded.dev) decided and bought.
- [ ] Trademark search: TMview and WIPO, software classes 9 and 42.
- [ ] Set up the `hello@podded.dev` mailbox (Cloudflare Email Routing can forward it to a personal address for free).
- [ ] Add the legal notice and the privacy statement (publisher's name and address, host, contact; check
      the French and EU requirements). The footer links are placeholders.
- [ ] Check Cloudflare's current terms and plan limits for a commercial site before relying on the free plan.
- [ ] If analytics is wanted, use a cookieless one and say so in the privacy statement.
