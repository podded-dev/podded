# docs-site

The documentation, for `docs.podded.dev`. A static Next.js export
(`output: "export"`) built with [Fumadocs](https://fumadocs.dev) (MIT): no server, no paid service.

## Run it locally

```bash
cd docs-site
npm install
npm run dev        # http://localhost:3133
npm run build      # writes the static site to out/
npm start          # serves out/ on http://localhost:3133, as a static host would
```

`npm run lint`, `npm run format:check`, `npm run typecheck`, `npm run build` and `npm test` are
what CI runs (`.github/workflows/docs-site.yml`). The tests in `lib/export.test.ts` read `out/`, so
they are skipped until you have built.

`.npmrc` sets `legacy-peer-deps`: npm 10 crashes resolving vite's optional peers next to
fumadocs-mdx's. Peers are not installed automatically, so `package.json` lists the ones needed.

## Write a page

- Pages are MDX files in `content/docs/`; the URL is the file's path (`troubleshooting.mdx` is
  `/troubleshooting`). Front matter needs a `title` and a `description`.
- The top-level sections, in order, are in `lib/sections.ts`: Get started, How it works, Guides,
  Troubleshooting, Reference. A section without a page stays out of the navigation: when you write
  the first page of one, add its slug to `content/docs/meta.json` and a card for it on the home
  page (`content/docs/index.mdx`). `lib/content.test.ts` fails until both are done.
- A Troubleshooting entry is a `##` heading with the symptom as the user sees it, then **Cause.**,
  **Fix.** and **Check.** paragraphs, in that order.
- Keep to what the product does today (`CONTEXT.md` and the ADRs).

## What the build makes

- A page per MDX file, and the home page at `/`.
- `/api/search`: the search index, built once from the pages. The browser downloads it and searches
  it with Orama; nothing runs on a server.
- For AI agents: `/llms.txt` (the list of pages), `/llms-full.txt` (every page in one file) and a
  Markdown version of each page under `/llms.mdx/` (`/llms.mdx/troubleshooting.md`), also offered by
  the "Copy Markdown" button.

## Hosting: Cloudflare Workers static assets

Like the website (see `website/README.md`): `wrangler.jsonc` points a Worker named `podded-docs` at
`out/`. Security headers are in `public/_headers` (the website's, plus a JSON content type for the
search index). `npx wrangler dev` after a build serves `out/` locally the way Cloudflare will, headers
included.

1. Cloudflare dashboard → Workers & Pages → Create → connect this repository (the Cloudflare GitHub
   app needs access to it).
2. Root directory `docs-site`; build command `npm run build`; deploy command `npx wrangler deploy`;
   non-production branch deploy command `npx wrangler versions upload` (each PR gets a preview URL).
3. Settings → Build → **Build watch paths**: include `docs-site/*`.
4. Settings → Domains: add `docs.podded.dev` as a custom domain (the `podded.dev` zone is already on
   Cloudflare, so the DNS record is made for you). Until then the site is on its `workers.dev` address.
5. Pushing to `main` publishes.
