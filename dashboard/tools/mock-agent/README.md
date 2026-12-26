# Mock agent

A fake agent that lets the dashboard be tested end to end without a real machine. Plain `fetch`, no
imports from the dashboard. The real agent lives in `agent/`.

```sh
node tools/mock-agent/index.mjs --url http://localhost:3131 --token enr_xxx
```

It enrolls, saves the returned key in `.mock-agent.json` (git-ignored, mode 0600; the token is never
saved), then polls `GET /api/agent/settings` every `--interval` seconds (default 10). On a new version
it reports `applying`, waits 3 seconds, then reports `ok` with a fake self-check that all passes.
Run again without `--token` to reuse the saved key; with a token it enrolls again and replaces it.

| Flag             | Effect                                                 |
| ---------------- | ------------------------------------------------------ |
| `--fail`         | reports `error` with code `model_download_failed`      |
| `--lockdown-off` | reports `lockdown_enabled: false` and one failed check |
| `--state FILE`   | where the key is saved                                 |

After a 401 (key revoked) it exits with status 1.

`agent.test.ts` runs it against a fake server; requests are checked with the dashboard's zod schemas
and responses come from `contract/api/`.
