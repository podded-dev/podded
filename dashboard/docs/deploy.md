# Deploying the dashboard on a VPS

This is the procedure that put the dashboard on a Hetzner server behind `https://app.podded.dev`.
It documents what was done by hand and worked. Follow it on a fresh server in under an hour.
#123 automated parts of it: `deploy/setup-server.sh` does steps 2 to 4 in one go, and the **Deploy**
workflow replaces step 5 and the `docker run` of step 6 (see "Automatic deploys" below). The manual
steps stay here as the reference and the fallback.

Replace `app.podded.dev` with your own domain and `<SERVER_IP>` with the server's public IPv4
address everywhere. Never paste a real secret into this file or into git.

## 0. What you get and what it costs

```
Browser ─▶ Cloudflare DNS (record "DNS only") ─▶ server ─▶ Caddy (certificate, ports 80/443)
        ─▶ dashboard container (127.0.0.1:3000) ─▶ hosted Supabase (database, auth)
```

The server holds nothing that cannot be rebuilt: the code is in git, the data is in Supabase. So
there is **no volume and no backup**. If the server dies, build a new one from this document.

**Provider: Hetzner Cloud, x86 plan with 2 vCPU and 4 GB RAM** (about €5 to €8 a month; check the
current price). Why:

- **Not 1 to 2 GB.** Docker, Caddy and a Next.js server run out of memory during updates and image
  loads.
- **Not an Arm plan.** The image is built for `linux/amd64`.
- The choice is about cost and size, not about being a European-only provider: any provider with
  an x86 Ubuntu 24.04 server works the same way.

In the order form pick: a **European location**, **Ubuntu 24.04** (the version used everywhere
else), **your SSH key**, a **public IPv4 address**, **no volume**, **no backups**. Turn on 2FA on
the provider account.

Check: you can run `ssh root@<SERVER_IP>` and get a shell.

## 1. DNS (Cloudflare)

Add an `A` record: name `app`, content `<SERVER_IP>`, **Proxy status: DNS only** (grey cloud, not
proxied). Proxied (orange) breaks three things: Caddy's certificate request, the agents' long-lived
connections, and the real client IP the rate limiter relies on.

Check: `dig +short app.podded.dev` prints `<SERVER_IP>`.

## 2. Secure the server

> **Fast path for steps 2 to 4** (about 10 minutes, no secret in it): as root on the new server,
> from a checkout of this repo copied to the server (`scp -r dashboard/deploy root@<SERVER_IP>:`):
>
> ```sh
> DOMAIN=app.podded.dev IMAGE_REPO=ghcr.io/<owner>/<repo>/dashboard \
>   DEPLOY_PUBKEY='ssh-ed25519 AAAA... ci-deploy' ./deploy/setup-server.sh
> ```
>
> It creates `deploy` (key from root's `authorized_keys`), the firewall, automatic updates, Docker,
> Caddy and its Caddyfile, installs `deploy-dashboard`, and turns off password and root SSH login
> only when `deploy` has a key. Safe to run twice. Test `ssh deploy@<SERVER_IP>` in a second
> terminal. Then go to step 6 (the env file). The manual steps below do the same.

Log in as root: `ssh root@<SERVER_IP>`.

1. Create the `deploy` user. The password is only for `sudo`; SSH uses keys. `adduser` asks for a
   full name, room number and so on: press Enter.

   ```sh
   adduser deploy
   usermod -aG sudo deploy
   rsync --archive --chown=deploy:deploy ~/.ssh /home/deploy
   ```

2. Firewall (SSH first, or you lock yourself out):

   ```sh
   ufw allow OpenSSH
   ufw allow 80/tcp
   ufw allow 443/tcp
   ufw --force enable
   ufw status
   ```

3. Updates and automatic security updates:

   ```sh
   apt update && apt -y upgrade
   apt -y install unattended-upgrades
   ```

4. Reboot if `/var/run/reboot-required` exists, **and wait a minute before reconnecting** (SSH
   answers `connection refused` while the server starts):

   ```sh
   test -f /var/run/reboot-required && reboot
   ```

5. In a **second terminal**, test the new login: `ssh deploy@<SERVER_IP>`, then `sudo whoami`
   prints `root`. Do not go on until this works.
6. **Then** turn off password and root login (still as root in the first terminal):

   ```sh
   sed -i 's/^#\?PasswordAuthentication.*/PasswordAuthentication no/; s/^#\?PermitRootLogin.*/PermitRootLogin no/' /etc/ssh/sshd_config
   grep -rE '^(PasswordAuthentication|PermitRootLogin)' /etc/ssh/sshd_config /etc/ssh/sshd_config.d/
   systemctl restart ssh
   ```

   Ubuntu cloud images may carry a file in `sshd_config.d/` that sets `PasswordAuthentication yes`;
   the `grep` shows it, edit it too.

Check: `ssh root@<SERVER_IP>` is refused; `ssh deploy@<SERVER_IP>` works; `sudo ufw status` shows
22, 80 and 443 allowed. From here on, work as `deploy`.

## 3. Docker

```sh
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker deploy
```

Log out and in again (the group applies to new sessions only). Members of the `docker` group are as
powerful as root on the machine, so protect the `deploy` account and its SSH key.

Check: `docker run --rm hello-world` prints "Hello from Docker!".

## 4. Caddy

Install from the official repository (<https://caddyserver.com/docs/install#debian-ubuntu-raspbian>):

```sh
sudo apt install -y debian-keyring debian-archive-keyring apt-transport-https curl
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo apt update && sudo apt install -y caddy
```

`/etc/caddy/Caddyfile` (replace the whole file):

```
app.podded.dev {
  reverse_proxy 127.0.0.1:3000
}
```

```sh
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl reload caddy
sudo journalctl -u caddy --no-pager -n 50
```

Check: the logs show the certificate being obtained (`certificate obtained successfully`).
`curl -I https://app.podded.dev` answers **502** until the container runs: that is expected here.

The app sends `Strict-Transport-Security` (2 years, subdomains), so serve **only** HTTPS on that
host.

## 5. The image (first deploy, by hand)

**Replaced by the Deploy workflow** (below): CI builds the image and the server pulls it. Keep this
step for an emergency when GitHub Actions is down.

On your Mac, from `dashboard/`, build for `linux/amd64` with the four public values. Use **real
values**: an unquoted `<...>` placeholder is read by the shell as a redirect and the command fails
with `no such file or directory`.

```sh
docker buildx build --platform linux/amd64 -t dashboard --load \
  --build-arg NEXT_PUBLIC_SUPABASE_URL=https://<REF>.supabase.co \
  --build-arg NEXT_PUBLIC_SUPABASE_ANON_KEY=<ANON_KEY> \
  --build-arg NEXT_PUBLIC_SITE_URL=https://app.podded.dev \
  --build-arg NEXT_PUBLIC_LANDING_URL=https://podded.dev \
  .

docker save dashboard | ssh deploy@<SERVER_IP> docker load
```

`NEXT_PUBLIC_SITE_URL` is baked into the image (it is the address in the install command): if it is
wrong, rebuild.

Check: on the server, `docker images dashboard` lists the image.

## 6. Environment file and run

### Decision: how the `NEXT_PUBLIC_*` values reach the running container

They must be given **twice**: as build arguments (inlined into the browser bundle) **and** in the
env file (the server reads and validates them at startup). The `Dockerfile` is unchanged. A
container started without them refuses to start or answers 500 on every request (see
Troubleshooting).

### The file

Create it with mode 600 **before** the secrets are typed:

```sh
install -m 600 /dev/null /home/deploy/dashboard.env
nano /home/deploy/dashboard.env
```

```
NEXT_PUBLIC_SUPABASE_URL=https://<REF>.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=<ANON_KEY>
NEXT_PUBLIC_SITE_URL=https://app.podded.dev
NEXT_PUBLIC_LANDING_URL=https://podded.dev
SUPABASE_SERVICE_ROLE_KEY=<SERVICE_ROLE_KEY>
PRIVATE_AI_RELEASE_VERSION=<VERSION, like 0.1.0, no "v">
PRIVATE_AI_RELEASE_SHA256=<64 lowercase hex characters>
PRIVATE_AI_RELEASE_BASE_URL=https://github.com/podded-dev/podded/releases/download
CREDENTIAL_KEYS=v1:<32 bytes as base64, from `openssl rand -base64 32`>
```

No quotes, no spaces around `=` (`--env-file` keeps quotes as part of the value). Keep a copy in a
password manager, not only on the server.

`CREDENTIAL_KEYS` is what sealed the clients' secrets in the database before #287 (the model gateway's
provider key, #186, ADR 11). Since #287 nothing new is sealed with it: a provider key is sealed in the
admin's browser to the machine's own key, which the dashboard cannot open (ADR 16). It still opens the
keys saved before, for machines whose agent is older than #287, until #290 removes it. **Nothing else
can open those**: the database holds ciphertext only, on purpose. Three things follow:

- **Back it up off this server**, in the password manager with the rest of `dashboard.env`. Losing
  it loses every stored provider key, and each client has to enter theirs again.
- **To rotate it**, put the new key first and keep the old one: `CREDENTIAL_KEYS=v2:<new>,v1:<old>`.
  New records are sealed with `v2`; records sealed with `v1` keep opening. A key may be dropped once
  no record names it (each record starts with the version that sealed it).
- It may be left unset on a dashboard that never stored a key before #287. Reading such a key then
  fails loudly rather than quietly running a machine without one.

Check without showing secrets (names and value lengths only):

```sh
ls -l /home/deploy/dashboard.env          # -rw------- deploy deploy
awk -F= '{ print $1, length(substr($0, index($0, "=") + 1)) }' /home/deploy/dashboard.env
```

Every name is listed with a length above 0.

### Run

```sh
docker run -d --name dashboard --restart unless-stopped \
  -p 127.0.0.1:3000:3000 \
  --env-file /home/deploy/dashboard.env \
  dashboard
```

**Never publish the port without `127.0.0.1`**: Docker opens published ports around the firewall,
so `-p 3000:3000` would expose plain HTTP to the whole internet.

After **any** change to the env file, recreate the container: `docker rm -f dashboard`, then the
`docker run` above. `docker restart` does not re-read the file.

Check: `docker ps` shows `healthy` after about 30 seconds (it says `starting`, or `unhealthy` while the
env file is wrong); `curl -s http://127.0.0.1:3000/api/health` prints
`{"status":"ok"}`; `docker logs dashboard` shows no `Invalid environment variables`.

## 7. Supabase and mail

Done once per project (and again only if the domain changes).

1. Create the Supabase project in an **EU region** (client data must stay in the EU) and apply the
   migrations: `npm run db:push` from `dashboard/` (after `supabase link`; see the README).
2. **Authentication → URL Configuration**: Site URL `https://app.podded.dev`; add
   `https://app.podded.dev/auth/callback` to the redirect URLs.
3. **Custom SMTP.** The built-in mailer allows only a few emails an hour and is for testing.
   **Project Settings → Authentication → SMTP Settings → Enable custom SMTP** with a cheap
   provider (for example Resend or Brevo; check their current free levels). Enter host, port,
   username, password and a sender address on a domain you control.
4. Add the provider's sender-domain DNS records (SPF, DKIM, and DMARC) in Cloudflare, all **DNS
   only**. Wait until the provider shows the domain as verified.
5. **Authentication → Email Templates → Confirm sign up**: the link must be
   `{{ .ConfirmationURL }}` (the default). Supabase sends the visitor back to
   `/auth/callback?code=...`, which exchanges the code for a session; a hand-built link with
   `token_hash` is not handled by that route.

Check: the provider shows the domain verified; a test signup sends an email (step 8).

## 8. Test

1. `curl -s https://app.podded.dev/api/health` prints `{"status":"ok"}` (over HTTPS, with a valid
   certificate).
2. Open `https://app.podded.dev`, sign up; the confirmation email arrives (not in spam) and its link
   logs you in.
3. `curl -fsSL https://app.podded.dev/install.sh | head` shows the script (**503** means a release
   variable is missing or invalid).
4. Add an installation. The command shown starts with `curl -fsSL https://app.podded.dev/install.sh`.
   Run it on a VM (Ubuntu 24.04, `x86_64` or `aarch64`) and watch the installation connect in the
   dashboard.

## Rebuild a server from scratch

**Done once** (survives a lost server): the Cloudflare account and the domain, the Supabase project
and its migrations, the mail provider and its DNS records, the code and the releases in git, and
a copy of `dashboard.env` in a password manager.

**Repeated on a new server:** order it (step 0), then step 1 (point the `A` record at the new IP),
`deploy/setup-server.sh` (steps 2 to 4), step 6 (put the saved `dashboard.env` back, mode 600), update
the `DEPLOY_HOST` and `DEPLOY_KNOWN_HOSTS` secrets, then run the Deploy workflow (the image, step 5).
Then step 8. Remove the old server only after the test passes.

## Automatic deploys (GitHub Actions)

```
merge to main touching dashboard/  ─▶  test ─▶ build image (linux/amd64) ─▶ push to ghcr.io
        ─▶ [environment "production": secrets] ─▶ ssh deploy@server "deploy <sha>"
        ─▶ pull, switch, health check (rolls back by itself) ─▶ smoke test over HTTPS
```

Workflow: `.github/workflows/dashboard-deploy.yml`. **Every merge to `main` that touches
`dashboard/` deploys, with no approval step**: the gate is review and branch protection on `main`,
and a failed health check rolls back by itself. The commit that pins the pod images' digests is the
exception: it ships with the next deploy. It can also be started by hand (**Actions →
Dashboard deploy → Run workflow**, from `main`). To add an approval later, put **Required
reviewers** on the `production` environment (needs a paid plan on a private repo). The image is
tagged with
the commit (immutable, what is deployed) and `latest` (only a pointer).

### One-time setup

1. **Repository variables** (Settings → Secrets and variables → Actions → _Variables_; public by
   design, not secrets): `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`,
   `NEXT_PUBLIC_SITE_URL=https://app.podded.dev`, `NEXT_PUBLIC_LANDING_URL=https://podded.dev`.
2. **Environment `production`** (Settings → Environments → New environment): it holds the three
   secrets below. Required reviewers are optional (see above).
3. **The deploy key.** On your Mac: `ssh-keygen -t ed25519 -f deploy_key -N '' -C ci-deploy`.
   The public half goes to the server through `DEPLOY_PUBKEY` of `setup-server.sh`, or by hand into
   `/home/deploy/.ssh/authorized_keys` as **one line**:

   ```
   command="/usr/local/bin/deploy-dashboard",restrict ssh-ed25519 AAAA... ci-deploy
   ```

   `command=` makes the key run only that script (no shell); `restrict` turns off port, agent and
   X11 forwarding and the terminal; the script itself accepts only `deploy <40-hex sha>` from SSH
   and only for the image repository fixed in `/etc/dashboard/deploy.conf`. The key therefore can
   do one thing: switch the dashboard to an image **that CI built and pushed to this repository's
   registry**. It cannot read `dashboard.env` or run anything else. The private half goes into the
   secret below; then delete the local file.

4. **Secrets** on the `production` environment (Settings → Environments → production → _Secrets_):
   - `DEPLOY_HOST`: the server's IP or `app.podded.dev`;
   - `DEPLOY_SSH_KEY`: the private key file, whole;
   - `DEPLOY_KNOWN_HOSTS`: the output of `ssh-keyscan -t ed25519 <SERVER_IP>`, checked against
     the fingerprint your provider shows (pinned, so there is no trust-on-first-use).

   Nothing else is secret: the registry token is the workflow's own `GITHUB_TOKEN`, sent over stdin
   for that run and logged out again on the server. The package is private by default and stays so.

5. **The first run** after the setup script: create `dashboard.env` (step 6), start the workflow.

Minimum permissions: the workflow has `contents: read` (and `packages: write` only in the image
job); the key has the single-command restriction above; the server stores no registry credential.

### How a deploy goes, and rollback

`deploy-dashboard` (installed at `/usr/local/bin`) keeps **one** container named `dashboard`:
pull the image by commit, remove the old container, start the new one (port on `127.0.0.1` only,
`--restart unless-stopped`, the env file, logs limited to 3 × 10 MB), then wait up to 60 seconds
for `/api/health` on `127.0.0.1:3000` **and** over HTTPS. If that fails it prints the last log
lines and **starts the previous image again**, and the workflow fails. A deploy therefore has a
few seconds of downtime: that is the price of exactly one instance (see "Run a single
container"); there is no second container to switch to.

- **Roll back by hand** (one command, as `deploy` on the server): `deploy-dashboard rollback`.
  Running it again goes forward again. The server keeps the current and the previous image.
- **Logs**: `docker logs --tail 100 -f dashboard`; Caddy: `sudo journalctl -u caddy -n 50`.
  The deploy's own messages are in the workflow run.
- **Smoke test** (the workflow runs it; run it yourself any time):
  `dashboard/deploy/smoke-test.sh https://app.podded.dev` checks `/api/health`, `/login` (valid
  certificate) and `/install.sh` (200, or 503 until the release variables are set).

### Public values at run time

The decision stands: `NEXT_PUBLIC_*` are **build arguments** (workflow variables) **and** in
`dashboard.env`; the `Dockerfile` is unchanged. A container started without them refuses to start
and logs `Invalid environment variables: NEXT_PUBLIC_...: is missing` (names, never values; covered by
`lib/env.test.ts`), the health check then fails and the deploy rolls back. Changing one means
changing the repository variable, **and** the env file, then redeploying (run the workflow again).

### Migrations

**The deploy never runs migrations.** Apply them by hand, deliberately, **before** the code that
needs them: `npm run db:push` from `dashboard/`, then merge/approve the deploy. Migrations only add,
so the old code keeps working against the new schema. A change that **removes or renames**
something needs two steps: (1) deploy code that works with both shapes, (2) later, the migration
that removes the old one. If the new schema breaks the old code, do not merge until you can do both
within a few minutes, and run the migration right after the deploy turns healthy.

### Rebuild time

Server rebuild: about 10 minutes for the setup script (order the server, point DNS, run
`setup-server.sh`), plus the `dashboard.env` and the first workflow run (about 5 minutes). Measure
yours the first time and write it here: _not measured yet_.

## What can go wrong with security

- **The `deploy` user and its key** give shell access, and via the `docker` group, root. Protect
  the private key (passphrase), never share the account, and remove keys that are no longer used
  from `/home/deploy/.ssh/authorized_keys`.
- **The `docker` group** is root-equivalent: add nobody else to it.
- **The service-role key** bypasses row level security. It lives only in `dashboard.env` (mode 600)
  and the password manager; never in a `NEXT_PUBLIC_` variable, a build argument, git or logs.
- **2FA** on the server provider and on Cloudflare: either account lets an attacker take the
  server or the domain.
- **If the server is ever suspected**: rotate the service-role key in Supabase, update the env
  file in the password manager, build a new server (above), delete the old one, and revoke the
  `deploy` key.

## Troubleshooting

| Symptom                                                                           | Cause and fix                                                                                                                                                                                     |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Invalid environment variables ... NEXT_PUBLIC_... is missing`, every request 500 | The container started without the public values. They must be in the env file too, even though they are also build arguments. Fix the file, then `docker rm -f dashboard` and `docker run` again. |
| A bare `<...>` placeholder in a command: `no such file or directory`              | The shell read `<` as a redirect. Replace the placeholder with a real value.                                                                                                                      |
| The Cloudflare record is orange (proxied)                                         | Switch it to **DNS only**, then wait for the certificate (`journalctl -u caddy`).                                                                                                                 |
| SSH `connection refused` right after a reboot                                     | The server is still starting. Wait a minute.                                                                                                                                                      |
| `adduser` asks for a full name, room number and so on                             | Press Enter.                                                                                                                                                                                      |
| 502 Bad Gateway from Caddy                                                        | The container is not running or not on port 3000. `docker ps`, `docker logs dashboard`, and check `-p 127.0.0.1:3000:3000`.                                                                       |
| Docker health check shows `unhealthy`                                             | Normal for the first seconds. If it stays, the env file is wrong: read `docker logs dashboard`.                                                                                                   |
| The install command in the dashboard shows the wrong address                      | `NEXT_PUBLIC_SITE_URL` was wrong when the image was built (it is baked in). Rebuild (step 5) and replace the container.                                                                           |
| `/install.sh` answers 503                                                         | A `PRIVATE_AI_RELEASE_*` variable is missing or invalid. Fix the file and recreate the container.                                                                                                 |

## Reference

### Environment variables

| Variable                                           | When              | Notes                                                                                                                                                                                                                                                        |
| -------------------------------------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `NEXT_PUBLIC_SUPABASE_URL`                         | **build** and run | `https://<ref>.supabase.co`. Also sets the CSP `connect-src`.                                                                                                                                                                                                |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY`                    | **build** and run | Public by design; row level security protects the data.                                                                                                                                                                                                      |
| `NEXT_PUBLIC_SITE_URL`                             | **build** and run | Public HTTPS URL of the dashboard, no trailing slash.                                                                                                                                                                                                        |
| `NEXT_PUBLIC_LANDING_URL`                          | **build** and run | Optional. The public landing page (e.g. `https://podded.dev`): where log out sends the visitor. Default `/login`.                                                                                                                                            |
| `SUPABASE_SERVICE_ROLE_KEY`                        | **run**           | Secret. Server only. Never a build arg, never committed, never logged.                                                                                                                                                                                       |
| `PORT`, `HOSTNAME`                                 | run               | Default `3000` and `0.0.0.0`.                                                                                                                                                                                                                                |
| `PRIVATE_AI_RELEASE_VERSION`                       | **run**           | Release the install script fetches, like `1.2.3` or `1.2.3-rc.1`. Also the release the dashboard offers installed machines (ADR 9).                                                                                                                          |
| `PRIVATE_AI_RELEASE_SHA256`                        | **run**           | sha256 of that release's tarball: 64 lowercase hex characters. What an updating machine checks its download against.                                                                                                                                         |
| `PRIVATE_AI_RELEASE_BASE_URL`                      | **run**           | HTTPS address releases are downloaded from, `https://github.com/podded-dev/podded/releases/download`; the tarball is fetched from `<base>/v<version>/private-ai-<version>.tar.gz`.                                                                           |
| `GITHUB_APP_SLUG`                                  | run               | Optional (previews). The Podded App's URL name, `github.com/apps/<slug>`.                                                                                                                                                                                    |
| `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET` | run               | Optional (previews). Secret. The App's OAuth client, for _Connect GitHub_.                                                                                                                                                                                   |
| `GITHUB_APP_ID`                                    | run               | Optional (previews). The App's numeric id (its settings page, "App ID").                                                                                                                                                                                     |
| `GITHUB_APP_PRIVATE_KEY`                           | run               | Optional (previews). Secret. The App's private key (PEM) on one line, `\n` for each line break, no quotes. Signs the requests for installation tokens that post previews' GitHub deployments. Rotation: add a new key on GitHub, deploy, delete the old one. |
| `GITHUB_WEBHOOK_SECRET`                            | run               | Optional (previews). Secret. The App's webhook secret; without it the webhook answers 503.                                                                                                                                                                   |
| `SWEEP_SECRET`                                     | run               | Optional (previews). Secret. What the sweep timer sends (below); without it the sweep answers 503. `openssl rand -hex 32`.                                                                                                                                   |

`NEXT_PUBLIC_*` values are inlined into the browser bundle when the image is built, so changing one
means rebuilding the image (the CSP `connect-src` is also fixed at build). The server also reads
them at run time and refuses to start, naming the variable (never its value), if one is missing or
invalid.

### The sweep

Every minute, `dashboard-sweep.timer` (installed by `deploy/setup-server.sh`) runs
`/usr/local/bin/dashboard-sweep`, which calls `POST http://127.0.0.1:3000/api/internal/sweep` with
`SWEEP_SECRET` from `dashboard.env`. The sweep retries GitHub events and deployment calls that failed,
marks the GitHub deployments of closed and expired previews inactive, and deletes webhook deliveries
older than 7 days (docs/specs/previews.md §4.5). The secret is read at each run and given to curl on
stdin: it is in no unit file and on no command line.

Without `SWEEP_SECRET` the script calls nothing and says so. Check:

```sh
systemctl list-timers dashboard-sweep.timer     # next run within a minute
journalctl -u dashboard-sweep -n 5               # no error; empty output means swept
```

### The install script

`GET /install.sh` (public) serves the bootstrap script clients run with `curl ... | sudo bash`. It
is built only from `PRIVATE_AI_RELEASE_VERSION`, `PRIVATE_AI_RELEASE_SHA256`,
`PRIVATE_AI_RELEASE_BASE_URL` and `NEXT_PUBLIC_SITE_URL`, read at request time (no rebuild to
publish a new release). Until all four are set and valid, the route answers **503**. The tarball
holds `installer/` and `agent/` side by side. Supported client platforms: Ubuntu 24.04 on `x86_64`
and `aarch64` (arm64).

After "Add installation" the dashboard shows, with the token filled in once:

```sh
curl -fsSL https://app.podded.dev/install.sh | sudo bash -s -- --agent-token <token>
```

and, for a client who wants to read the script first:

```sh
curl -fsSL https://app.podded.dev/install.sh -o install.sh
sudo bash install.sh --agent-token <token>
```

The script already carries the dashboard address, so the command has no `--dashboard-url`.

### Publishing a new release (the `/install.sh` variables)

1. Tag and push: `git tag v0.1.0 && git push origin v0.1.0` (details in `release/README.md`).
2. Wait for the **Release** workflow to publish the release and its sha256 on this repository.
3. On the server, as `deploy` (version without the `v`):

   ```sh
   deploy-dashboard set-release 0.1.0 <64 hex sha256> [https://releases-base-url]
   ```

   It validates the values, updates `dashboard.env` (mode kept), recreates the container and
   checks it is healthy; if not, it puts the old file back. No rebuild: the script is built at
   request time. (`PRIVATE_AI_RELEASE_BASE_URL` is only touched when you pass it.)

### Moving machines that are already installed to a new release

A machine changes only when it installs the new release. Until then it keeps its old agent
(and an old agent does not report its hardware, so the model library shows "Fit unknown").

**From the dashboard (ADR 9).** An installation's Overview page has a Release block: the version
running, the version available, what changed, and an **Update** button. Pressing it records the
release for that machine only; its agent installs it at its next check, within a minute or so. The
button warns that pods restart — work in `/home` is kept, running sessions are not — so pick the
moment with whoever is working on the machine. Move one machine first and confirm it before the
next: that is what per-installation targets are for.

This needs an agent that asks for its release (`GET /api/agent/release`). A machine whose agent
predates it shows "Not reported" as the version running and never updates itself; move it once by
hand, below, and the button works from then on.

**By hand.** On each machine, run the install command again, then restart the agent:

```sh
curl -fsSL https://app.podded.dev/install.sh | sudo bash
sudo systemctl restart private-ai-agent
```

The restart is needed: `install.sh` copies the new agent file but only _starts_ the service,
which does nothing when it is already running, so the old process would keep going. The
installer does not restart it on purpose: an install started by the agent itself would kill the
process that is waiting for it. The machine is already enrolled, so there is no token: the
existing key is kept.

Check: 30 to 60 seconds later, reload the installation's settings page. It shows the new agent
and chart versions, and the model library shows the machine's RAM, free disk, CPU cores and GPU.

### Health check

`GET /api/health` returns `200 {"status":"ok"}` with no version or configuration. It does not call
Supabase, so it says the process is up, not that the database is reachable. The image has a
`HEALTHCHECK` on it.

### Security headers

Sent on every response: `Content-Security-Policy` (self plus your Supabase project, no framing, no
plugins), `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`,
`Referrer-Policy: strict-origin-when-cross-origin` and `X-Frame-Options: DENY`. The CSP allows
inline scripts and styles because Next.js emits them and the policy is static; it is not a
substitute for escaping output.

### Run a single container

The agent API rate limiter keeps its counts in the memory of one process. With two or more
containers each has its own counts, so the effective limit is multiplied by the number of
containers and a restart resets it. For V1 run **exactly one container**. To scale out, replace the
in-memory limiter with a shared store (for example Redis) behind the `RateLimiter` interface in
`lib/server/rate-limit.ts` first.

### Upgrades

Migration first, then code (see "Migrations" below). With the workflow: merge, approve the deploy.
By hand: build the image (step 5), run the new migrations (`npm run db:push`), then replace the
container (`docker rm -f dashboard`, `docker run`). Migrations only add; a rollback is the previous
image.
