#!/usr/bin/env python3
"""Starts a pod with Docker, without internet access, and proves its tools work over SSH.

Usage: pod/tests/smoke.py [--tools claude-code,node] [--image-prefix pod-] [--platform linux/arm64]

Images are `<prefix>base:dev`, `<prefix>secret-broker:dev` and `<prefix>tool-<alias>:dev` (and the
previews' below) unless --refs names them (the CI build passes its own). What a Kubernetes pod does
(#149) is played with plain Docker:

1. each tool image runs, with no network, as the init container would: it fills a shared volume;
2. the base image starts on an internal network (no route out) with the volume read-only at
   /opt/tools, a developer key, the host key the agent made (#151), no capability and no privilege
   escalation;
3. a client that knows only that host key logs in with the developer key and runs each tool's
   `check` from the catalog, in a plain SSH command and in a login shell, expecting the catalog
   version in the output;
4. SSH sessions get the egress proxy's settings the agent gives the pod (#148), and reach a fake HTTPS
   upstream only through the proxy: the chart's image and files, with the agent's role file and token
   hashes. The role's host answers in a tunnel (the client sees the upstream's own certificate);
   another host, no credentials and a wrong token are refused; the log names the pod;
5. the role holds two application secrets (ADR 17): the proxy routes their bound hosts to the secret
   broker (its image, with its configuration in the ADR's format), which swaps the placeholder in
   Authorization for the value, streams the answer, and refuses a host whose certificate does not
   verify. The value is nowhere in the pod. A placeholder sent where it does not belong is refused,
   and the host receives nothing: another secret's, bound elsewhere, and one sent by the pod of a
   second role, which holds its own secret for the same host but not that one. A third role's pod,
   without a secret, gets no trust setting and is tunnelled to the same host as before; a tool that
   does not trust the broker gets a certificate error, which the broker logs; its log holds no content.
   Then the compatibility matrix (#300): curl, git, Node's fetch, axios, requests, httpx, Go's net/http
   and the Stripe and OpenAI SDKs (tests/clients/, installed from the registries beforehand: the one
   step that needs internet) each get the real value to the bound host. `podded-check` reports the
   bound host working, a host without a secret not bound, the certificate not trusted, with its fix, when
   the trust bundle is missing or lacks Podded's authorities or a trust variable is unset, and a host
   whose certificate does not verify as the broker's side, without printing a value;
6. another key is refused, and after a restart (with the same home, as on its volume) the host key
   is the same and the bound host still answers;
7. the pod must not reach the internet directly;
8. language versions (#356), with the `node` tool: a fourth role allows the host mise downloads Node.js
   from (nodejs.org), and for this the egress proxy has a way to the internet. In its pod, a folder that asks for
   nothing runs the catalog's Node.js and the proxy sees no connection; a project whose `.nvmrc` says
   `20` runs Node.js 20, installed through the proxy; `engines` in package.json chooses too; no version
   mise chooses is younger than 14 days, and one that is, named exactly or let in by the project's own
   mise.toml, is not installed.
   In the first role's pod, which does not allow those hosts, the same project runs the catalog's
   Node.js and is told which hosts to allow.

For `chromium` (#358), from an SSH session too: Playwright, from the tool, opens a page that a server in
the pod serves on localhost, clicks its button and saves a screenshot before and after; with the pod's
proxy credentials it reaches the host the role allows, through the egress proxy, and is refused the host
it does not allow; without them it reaches no outside host at all. Not on an emulated architecture,
where only the tool's `check` runs: Chromium is not expected to start under QEMU.

For `postgres`, step 3 also starts two named servers on different ports with `pg`, connects to each with
`psql` and, after the restart, checks that neither runs until started again and that the data is kept.

Then previews (docs/specs/previews.md §6.2), still without internet: a git relay (its image, with an `ssh`
that serves a local bare repository) holds pull requests, and each one runs as a preview would, read-only
but for its volumes: the `checkout` step, then the base image with PODDED_MODE=preview, then the logs
server. A sample application must answer, and every failure must come out as its reason, and nothing else,
in the termination message.
"""
import argparse
import base64
import datetime
import hashlib
import json
import os
import re
import shutil
import ssl
import subprocess
import sys
import tempfile
import time
import urllib.parse
import uuid

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, "..", ".."))
sys.path.insert(0, os.path.dirname(HERE))
# What the agent writes for the egress proxy and gives a pod (render_egress, egress_proxy_env).
sys.path.insert(0, os.path.join(REPO, "agent"))
import images  # noqa: E402
import private_ai_agent as agent  # noqa: E402
import secret_broker  # noqa: E402


def docker(*args, check=True, capture=False):
    result = subprocess.run(["docker", *args], text=True,
                            stdout=subprocess.PIPE if capture else None,
                            stderr=subprocess.STDOUT if capture else None)
    if check and result.returncode != 0:
        raise SystemExit(f"docker {' '.join(args)} failed:\n{result.stdout or ''}")
    return result


PG_INSTANCES = (("main", 5432), ("second", 5433))


def check_postgres_instances(ssh, failures, version, restarted):
    """Starts the servers and connects to them, as uid 1001 in the restricted pod: two named instances
    on different ports, each with its own database. After a pod restart nothing is running (a restart
    does not bring the servers back) and `pg start` brings each one back with its data."""
    def report(ok, what, detail):
        print(f"{'ok  ' if ok else 'FAIL'} postgres: {what}")
        if not ok:
            failures.append(f"postgres: {what}\n{detail}")

    def query(port, db, sql):
        return ssh(f"PGPASSWORD=smoke psql -h 127.0.0.1 -p {port} -U postgres -d {db} -tAc \"{sql}\"")

    if restarted:
        out = ssh("pg status")
        report(out.returncode == 0 and out.stdout.count("stopped") == len(PG_INSTANCES) and "running" not in out.stdout,
               "nothing runs again by itself after a pod restart", out.stdout)
    for name, port in PG_INSTANCES:
        out = ssh(f"POSTGRES_PASSWORD=smoke POSTGRES_DB=db_{name} pg start {name} --port {port}")
        report(out.returncode == 0, f"pg start {name} on port {port}", out.stdout)
    for name, port in PG_INSTANCES:
        if not restarted:
            out = query(port, f"db_{name}", f"create table marker as select '{name}' as who")
            report(out.returncode == 0, f"{name} accepts writes", out.stdout)
        out = query(port, f"db_{name}", "select who from marker")
        report(out.returncode == 0 and out.stdout.strip() == name,
               f"{name} answers on port {port} with its own data"
               f"{' after a restart' if restarted else ''}", out.stdout)
        out = query(port, f"db_{name}", "show server_version")
        report(out.returncode == 0 and out.stdout.strip().startswith(version.split(".")[0] + "."),
               f"{name} is PostgreSQL {version.split('.')[0]}", out.stdout)
    if not restarted:
        out = ssh("pg status")
        report(out.returncode == 0 and all(f"{name}  running  127.0.0.1:{port}" in out.stdout
                                            for name, port in PG_INSTANCES),
               "pg status lists both instances", out.stdout)
    # Left running before the restart, so that the restart is what stops them.
    if restarted:
        for name, _ in PG_INSTANCES:
            out = ssh(f"pg stop {name}")
            report(out.returncode == 0, f"pg stop {name}", out.stdout)


PREVIEW_ID = "pv.smoke00001"
PREVIEW_TOKEN = "c" * 64
PREVIEW_REPO = "https://github.com/acme/app.git"
OTHER_REPO = "https://github.com/acme/other.git"
PREVIEW_PORT = 3000

# The relay's ssh in this test: serves /upstream/<host>/<path> with git's own upload-pack.
FAKE_SSH = """#!/usr/bin/python3
import os, re, sys
args = sys.argv[1:]
target, command = args[args.index("--") + 1:]
service, path = re.fullmatch(r"(git-upload-pack|git-receive-pack) '([^']+)'", command).groups()
os.execvp("git", ["git", "-c", "safe.directory=*", service[4:], os.path.join("/upstream", target.split("@")[1], path)])
"""

# The sample application: answers 200 on /health, 404 elsewhere.
SAMPLE_APP = """import http.server, os
class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        body = b"sample app" if self.path == "/health" else b"no"
        self.send_response(200 if self.path == "/health" else 404)
        self.end_headers()
        self.wfile.write(body)
print("LEAK sample app listening", flush=True)
http.server.HTTPServer(("0.0.0.0", int(os.environ["PORT"])), Handler).serve_forever()
"""


def podded_yaml(**preview):
    """podded.yaml for the sample app; `extra` adds raw lines."""
    fields = {"setup": ["echo LEAK setup-one", "touch made-by-setup"], "start": "exec python3 app.py",
              "port": PREVIEW_PORT, "healthcheck": "/health", **preview}
    extra = fields.pop("extra", "")
    return "preview:\n" + "".join(f"  {k}: {json.dumps(v)}\n" for k, v in fields.items()) + extra


# Pull request number: (files, what the checkout says, what preview-run says: "ready" or its message).
# Every command prints LEAK: none of it may reach a termination message.
PULL_REQUESTS = {
    1: ({"podded.yaml": podded_yaml()}, {"port": PREVIEW_PORT, "postgres": False, "steps": 2}, "ready"),
    2: ({"README": "no podded.yaml\n"}, {"reason": "no_config"}, None),
    3: ({"podded.yaml": podded_yaml(extra="  LEAK: 1\n")}, {"reason": "invalid_config"}, None),
    4: ({"podded.yaml": podded_yaml(setup=["true", "echo LEAK; exit 3", "touch never"])},
        {"port": PREVIEW_PORT, "postgres": False, "steps": 3}, {"reason": "setup_failed", "step": 2}),
    5: ({"podded.yaml": podded_yaml(start="echo LEAK; exit 1")},
        {"port": PREVIEW_PORT, "postgres": False, "steps": 2}, {"reason": "start_failed"}),
    6: ({"podded.yaml": podded_yaml(healthcheck="/LEAK")},
        {"port": PREVIEW_PORT, "postgres": False, "steps": 2}, {"reason": "healthcheck_failed"}),
    # Run without the `postgres` tool.
    7: ({"podded.yaml": podded_yaml(postgres=True)},
        {"port": PREVIEW_PORT, "postgres": True, "steps": 2}, {"reason": "tool_missing"}),
    # Run with it, when the smoke test has it.
    8: ({"podded.yaml": podded_yaml(postgres=True, setup=['psql "$DATABASE_URL" -tAc "select 40 + 2" > answer'])},
        {"port": PREVIEW_PORT, "postgres": True, "steps": 1}, "ready"),
}


def git(*args, cwd=None):
    return subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True, check=True).stdout.strip()


def make_upstream(root):
    """A bare repository with refs/pull/<n>/head for each pull request, as GitHub keeps them. Their shas."""
    bare = os.path.join(root, "upstream", "github.com", "acme", "app.git")
    git("init", "-q", "--bare", bare)
    shas = {}
    for number, (files, _, _) in PULL_REQUESTS.items():
        work = os.path.join(root, f"seed-{number}")
        git("init", "-q", work)
        for name, content in {"app.py": SAMPLE_APP, **files}.items():
            with open(os.path.join(work, name), "w") as f:
                f.write(content)
        git("add", ".", cwd=work)
        git("-c", "user.name=smoke", "-c", "user.email=smoke@example.com", "commit", "-q", "-m", "pr", cwd=work)
        git("push", "-q", bare, f"HEAD:refs/pull/{number}/head", cwd=work)
        shas[number] = git("rev-parse", "HEAD", cwd=work)
    return shas


def check_previews(refs, platform, hardened, network, tools_volume, with_postgres, failures):
    run = uuid.uuid4().hex[:8]
    root = tempfile.mkdtemp(prefix="pod-smoke-previews-")
    os.chmod(root, 0o755)  # the relay (uid 10001) and the preview (uid 1001) read what is mounted from here
    relay, logs = f"pv-smoke-relay-{run}", f"pv-smoke-logs-{run}"
    containers, volumes = [relay, logs], []

    def report(ok, what, detail=""):
        print(f"{'ok  ' if ok else 'FAIL'} preview: {what}")
        if not ok:
            failures.append(f"preview: {what}\n{detail}")

    def volume(name):
        volumes.append(f"pv-smoke-{name}-{run}")
        docker("volume", "create", volumes[-1], capture=True)
        return volumes[-1]

    try:
        shas = make_upstream(root)
        keys, pods, git_config, ssh = (os.path.join(root, d) for d in ("keys", "pods", "pod-git", "ssh"))
        for d in (keys, pods, git_config, ssh):
            os.makedirs(d, mode=0o755)
        # The agent's files for the relay (agent/git_access.py): one deploy key, the preview's entry.
        with open(os.path.join(keys, "repo-" + hashlib.sha256(PREVIEW_REPO.encode()).hexdigest()[:32]), "w") as f:
            f.write("unused by the fake ssh\n")
        with open(os.path.join(keys, "known_hosts"), "w") as f:
            f.write("github.com ssh-ed25519 AAAA\n")
        with open(os.path.join(pods, "pods.json"), "w") as f:
            json.dump({"pods": {PREVIEW_ID: {"token_sha256": hashlib.sha256(PREVIEW_TOKEN.encode()).hexdigest(),
                                             "repos": {PREVIEW_REPO: "read"}}}}, f)
        with open(os.path.join(ssh, "ssh"), "w") as f:
            f.write(FAKE_SSH)
        # The preview's ConfigMap (§6.2): both repositories go to the relay, which knows only the first.
        with open(os.path.join(git_config, "gitconfig"), "w") as f:
            for url in (PREVIEW_REPO, OTHER_REPO):
                f.write(f'[url "ssh://git-relay/{url.removeprefix("https://")}"]\n\tinsteadOf = {url}\n')
        for d in (keys, pods, git_config):
            for name in os.listdir(d):
                os.chmod(os.path.join(d, name), 0o644)
        os.chmod(os.path.join(ssh, "ssh"), 0o755)

        docker("run", "-d", *platform, "--name", relay, "--network", network, "-v", f"{keys}:/etc/git-relay/keys:ro",
               "-v", f"{pods}:/etc/git-relay/pods:ro", "-v", f"{ssh}/ssh:/usr/local/bin/ssh:ro",
               "-v", f"{root}/upstream:/upstream:ro", refs["git-relay"], capture=True)
        for _ in range(30):
            if "listening" in docker("logs", relay, check=False, capture=True).stdout:
                break
            time.sleep(0.5)
        no_tools = volume("no-tools")
        log_volumes = {}  # preview name: its log volume, for the logs server

        def preview(name, number, sha=None, repo=PREVIEW_REPO, tools=tools_volume):
            """Runs one preview: (checkout's message, app's message or "ready", app container)."""
            vols = {volume(f"{name}-{key}"): mount for key, mount in
                    (("workspace", "/workspace"), ("run", "/run/podded"), ("log", "/var/log/podded"),
                     ("home", "/home/dev"))}
            log_volumes[name] = next(v for v, m in vols.items() if m == "/var/log/podded")
            docker("run", "--rm", *platform, "--user", "0", "--entrypoint", "chown",
                   *(a for v, m in vols.items() for a in ("-v", f"{v}:{m}")), refs["base"],
                   "1001:1001", *vols.values(), capture=True)
            termination = os.path.join(root, f"termination-{name}")
            os.makedirs(termination)
            os.chmod(termination, 0o777)
            # What the agent gives every container of a preview (§6.2): restricted, read-only but its volumes.
            common = [*platform, "--network", network, *hardened, "--read-only", "--tmpfs", "/tmp",
                      *(a for v, m in vols.items() for a in ("-v", f"{v}:{m}")),
                      "-v", f"{termination}:/termination", "-v", f"{git_config}:/etc/pod-git:ro"]
            out = docker("run", "--rm", *common, "--entrypoint", "/usr/local/bin/preview-checkout",
                         "-e", f"PODDED_PREVIEW_REPO={repo}", "-e", f"PODDED_PREVIEW_PR={number}",
                         "-e", f"PODDED_PREVIEW_SHA={sha or shas[number]}", "-e", f"PODDED_POD_ID={PREVIEW_ID}",
                         "-e", f"GIT_RELAY_TOKEN={PREVIEW_TOKEN}", "-e", f"GIT_RELAY_ADDRESS={relay}:9419",
                         "-e", "PODDED_TERMINATION_MESSAGE=/termination/checkout", refs["base"],
                         check=False, capture=True)
            with open(os.path.join(termination, "checkout")) as f:
                checkout = f.read()
            if out.returncode != 0:
                return checkout, None, None
            app = f"pv-smoke-app-{name}-{run}"
            containers.append(app)
            docker("run", "-d", *common, "--name", app, "-v", f"{tools}:/opt/tools:ro",
                   "-e", "PODDED_MODE=preview", "-e", "PODDED_PREVIEW_TIMEOUT=20",
                   "-e", "PODDED_PREVIEW_URL=https://pr-1-app.example-previews.com",
                   "-e", "PODDED_TERMINATION_MESSAGE=/termination/app", refs["base"], capture=True)
            for _ in range(240):
                if docker("exec", app, "test", "-f", "/run/podded/ready", check=False, capture=True).returncode == 0:
                    return checkout, "ready", app
                if docker("inspect", "-f", "{{.State.Running}}", app, capture=True).stdout.strip() != "true":
                    with open(os.path.join(termination, "app")) as f:
                        return checkout, f.read(), app
                time.sleep(0.5)
            return checkout, "still starting after 2 minutes", app

        for number, (_, want_checkout, want_app) in PULL_REQUESTS.items():
            if number == 8 and not with_postgres:
                continue
            checkout, app, container = preview(f"pr{number}", number, tools=no_tools if number == 7 else tools_volume)
            got = (json.loads(checkout), json.loads(app) if app not in (None, "ready") and app.startswith("{") else app)
            report(got == (want_checkout, want_app), f"pull request {number}: {want_app or want_checkout}",
                   f"got {got}\n" + (docker("logs", container, check=False, capture=True).stdout if container else ""))
            report("LEAK" not in checkout + (app or ""), f"pull request {number}: no output in the termination message")
            if number == 1 and app == "ready":
                out = docker("run", "--rm", *platform, "--network", network, "--entrypoint", "curl", refs["base"],
                             "-sS", "--max-time", "5", f"http://{container}:{PREVIEW_PORT}/health",
                             check=False, capture=True)
                report(out.stdout == "sample app", "the sample app answers on its port", out.stdout)
                out = docker("exec", container, "test", "-f", "/workspace/made-by-setup", check=False, capture=True)
                report(out.returncode == 0, "setup ran in the workspace")
                docker("run", "-d", *platform, "--name", logs, "--network", network, *hardened, "--read-only",
                       "-v", f"{log_volumes['pr1']}:/var/log/podded:ro",
                       refs["preview-logs"], capture=True)
                for _ in range(20):
                    out = docker("run", "--rm", *platform, "--network", network, "--entrypoint", "curl", refs["base"],
                                 "-sS", "--max-time", "5", f"http://{logs}:8081/", check=False, capture=True)
                    if out.returncode == 0:
                        break
                    time.sleep(0.5)
                report("checkout: checked out" in out.stdout and "setup-one" in out.stdout
                       and "sample app listening" in out.stdout, "the logs server serves the preview's log", out.stdout)
                stopped = docker("stop", "-t", "15", container, check=False, capture=True)
                code = docker("inspect", "-f", "{{.State.ExitCode}}", container, capture=True).stdout.strip()
                report(stopped.returncode == 0 and code == "0", "a stopped preview ends cleanly", code)
            if number == 8 and app == "ready":
                out = docker("exec", container, "cat", "/workspace/answer", check=False, capture=True)
                report(out.stdout.strip() == "42", "PostgreSQL runs in the preview, at DATABASE_URL", out.stdout)

        checkout, _, _ = preview("moved", 1, sha="0" * 40)
        report(json.loads(checkout) == {"reason": "clone_failed"}, "a pull request that moved on: clone_failed", checkout)
        checkout, _, _ = preview("other", 1, repo=OTHER_REPO)
        report(json.loads(checkout) == {"reason": "not_in_role"}, "a repository outside the role: not_in_role", checkout)
    finally:
        for container in containers:
            docker("rm", "-f", container, check=False, capture=True)
        if volumes:
            docker("volume", "rm", *volumes, check=False, capture=True)


CHART = os.path.join(REPO, "installer", "chart")
POD_ID = "smoke-pod"
ALLOWED_HOST = "allowed.smoke.test"
REFUSED_HOST = "refused.smoke.test"
# Where the pod finds the test authority, which signs the upstream's certificate.
POD_AUTHORITY = "/etc/pod-smoke/authority.pem"

# Application secrets (ADR 17). The pod's role holds two: one bound to a host the fake upstream answers
# for, one bound to a host whose certificate does not verify. A second role, with its own pod, holds a
# third secret bound to the same host, so that its pod is routed to the broker there too. A third role,
# with its own pod but no secret, also allows the bound host.
BOUND_HOST = "bound.smoke.test"
UNVERIFIED_HOST = "unverified.smoke.test"
OTHER_POD_ID = "smoke-other"
PLAIN_POD_ID = "smoke-plain"
# Language versions (#356): a fourth role allows the host mise lists and downloads Node.js from, the
# real one; the other roles do not.
VERSIONS_POD_ID = "smoke-versions"
NODE_HOSTS = ("nodejs.org",)
# Each role, and its pod.
ROLE_PODS = {"smoke": POD_ID, "other": OTHER_POD_ID, "plain": PLAIN_POD_ID, "versions": VERSIONS_POD_ID}
BROKER_ADDRESS = secret_broker.BROKER_ADDRESS  # what the role files name, and the broker is reached at
# The authorities' public halves, mounted as the agent will mount the ConfigMap secret-broker-trust.
POD_TRUST = "/etc/pod-trust/authorities.pem"
# The bundle the entrypoint writes from the system's authorities and these, and what points at it.
POD_BUNDLE = "/home/dev/.pod/trust.pem"
TRUST_VARIABLES = ("SSL_CERT_FILE", "CURL_CA_BUNDLE", "NODE_EXTRA_CA_CERTS", "REQUESTS_CA_BUNDLE", "PIP_CERT",
                   "GIT_SSL_CAINFO")
# The broker's log line (ADR 17 §8).
BROKER_LOG_LINE = re.compile(r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ pod=(\S+) host=(\S+) method=(\S+) secret=(\S+) "
                             r"outcome=(\S+) status=(\d+)$")


def new_secret(name, host, role):
    """A secret as the dashboard makes it, given to `role`: a placeholder, `podded_placeholder_` and 32 of
    a-z 2-7 from 20 random bytes (ADR 17 §5), and a value unrelated to it."""
    return {"name": name, "host": host, "role": role, "value": f"sk_smoke_{os.urandom(16).hex()}",
            "placeholder": "podded_placeholder_" + base64.b32encode(os.urandom(20)).decode().lower()}


def held_by(secrets, role):
    """The secrets given to `role`."""
    return [secret for secret in secrets if secret["role"] == role]


def openssl_config(name, extensions):
    # Each certificate's extensions, spelled out: by default `openssl req -x509` makes an authority.
    return "\n".join(["[req]", "distinguished_name = dn", "x509_extensions = ext", "prompt = no",
                      "[dn]", f"CN = {name}", "[ext]", *extensions, ""])


AUTHORITY_CONFIG = openssl_config("Podded smoke test authority", [
    "basicConstraints = critical,CA:TRUE", "keyUsage = critical,keyCertSign", "subjectKeyIdentifier = hash"])
UPSTREAM_CONFIG = openssl_config(ALLOWED_HOST, [
    "basicConstraints = critical,CA:FALSE", "keyUsage = critical,digitalSignature", "extendedKeyUsage = serverAuth",
    f"subjectAltName = DNS:{ALLOWED_HOST},DNS:{REFUSED_HOST},DNS:{BOUND_HOST}", "authorityKeyIdentifier = keyid"])
# Self-signed, for the right name: what fails is the authority.
UNVERIFIED_CONFIG = openssl_config(UNVERIFIED_HOST, [
    "basicConstraints = critical,CA:FALSE", "keyUsage = critical,digitalSignature", "extendedKeyUsage = serverAuth",
    f"subjectAltName = DNS:{UNVERIFIED_HOST}"])


def broker_authority_config(host):
    """A bound host's authority as ADR 17 §3 makes it: that host only, none of its subdomains, no IP."""
    return openssl_config(f"Podded secret broker {host}", [
        "basicConstraints = critical,CA:true,pathlen:0", "keyUsage = critical,keyCertSign,cRLSign",
        "extendedKeyUsage = serverAuth", "subjectKeyIdentifier = hash",
        f"nameConstraints = critical,permitted;DNS:{host},excluded;DNS:.{host},excluded;IP:0.0.0.0/0.0.0.0,"
        "excluded;IP:0:0:0:0:0:0:0:0/0:0:0:0:0:0:0:0"])


# The fake upstream: answers every request with the Host it got, over TLS, with the certificate and key
# its command line names (its certificate names every host it answers for, so a refusal can only be the
# proxy's or the broker's). It prints the Authorization each request carried: what the host received.
# /events streams two server-sent events, 15 seconds apart. For the compatibility matrix it also answers
# as the clients' services would: Stripe's balance, OpenAI's chat completion streamed in two pieces 3
# seconds apart, and a git repository under /git/ (git's own http-backend, with one commit).
FAKE_UPSTREAM = """import http.server, json, ssl, subprocess, sys, time
subprocess.run(["sh", "-c", "git init -q --bare -b main /srv/git/app.git && git init -q -b main /tmp/seed"
                " && git -C /tmp/seed -c user.name=smoke -c user.email=smoke@example.com commit -q --allow-empty -m smoke"
                " && git -C /tmp/seed push -q /srv/git/app.git main"], check=True)
def chunk(content):
    return ("data: " + json.dumps({"id": "smoke", "object": "chat.completion.chunk", "created": 0, "model": "smoke",
            "choices": [{"index": 0, "delta": {"content": content}, "finish_reason": None}]}) + "\\n\\n").encode()
class Handler(http.server.BaseHTTPRequestHandler):
    def stream(self, *pieces):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        for i, piece in enumerate(pieces):
            if i:
                time.sleep(pieces[i - 1][1])
            self.wfile.write(piece[0])
            self.wfile.flush()
    def git(self, path, query, request):
        env = {"GIT_PROJECT_ROOT": "/srv/git", "GIT_HTTP_EXPORT_ALL": "1", "PATH_INFO": path[len("/git"):],
               "QUERY_STRING": query, "REQUEST_METHOD": self.command, "CONTENT_LENGTH": str(len(request)),
               "CONTENT_TYPE": self.headers.get("Content-Type", ""), "PATH": "/usr/bin:/bin",
               "HTTP_CONTENT_ENCODING": self.headers.get("Content-Encoding", ""),
               "HTTP_GIT_PROTOCOL": self.headers.get("Git-Protocol", "")}
        out = subprocess.run(["git", "http-backend"], input=request, env=env, capture_output=True).stdout
        head, _, body = out.partition(b"\\r\\n\\r\\n")
        fields = dict(line.split(": ", 1) for line in head.decode().split("\\r\\n") if ": " in line)
        self.send_response(int(fields.pop("Status", "200").split()[0]))
        for name, value in fields.items():
            self.send_header(name, value)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)
    def answer(self):
        request = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        print(f"received host={self.headers['Host']} authorization={self.headers['Authorization']}", flush=True)
        path, _, query = self.path.partition("?")
        if path.startswith("/git/"):
            return self.git(path, query, request)
        if path == "/events":
            return self.stream((b"data: first\\n\\n", 15), (b"data: second\\n\\n", 0))
        if path == "/v1/chat/completions":
            return self.stream((chunk("first"), 3), (chunk("second"), 0), (b"data: [DONE]\\n\\n", 0))
        if path == "/v1/balance":
            kind, body = "application/json", json.dumps({"object": "balance", "available": [], "pending": [],
                                                         "livemode": False})
        else:
            kind, body = "text/plain", f"upstream {self.headers['Host']}"
        body = body.encode()
        self.send_response(200)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)
    do_GET = do_POST = answer
context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
context.load_cert_chain(sys.argv[1], sys.argv[2])
server = http.server.ThreadingHTTPServer(("0.0.0.0", 443), Handler)
server.socket = context.wrap_socket(server.socket, server_side=True)
print("listening", flush=True)
server.serve_forever()
"""


def chart_image(name):
    """The image the chart pins as `images.<name>` (installer/chart/values.yaml)."""
    with open(os.path.join(CHART, "values.yaml")) as f:
        block = f.read().split("\nimages:\n", 1)[1]
    return re.search(rf"^  {name}: (\S+)$", block, re.M).group(1)


def write(path, text, mode=0o444):
    with open(path, "w") as f:
        f.write(text)
    os.chmod(path, mode)


def make_test_authority(platform, base_ref):
    """A test authority, and the upstream's certificate it signs for its hosts; and a self-signed
    certificate for the host that does not verify. Made with the base image's openssl. Returns (their
    folder, the upstream's certificate in DER)."""
    certs = tempfile.mkdtemp(prefix="pod-smoke-certs-")
    os.chmod(certs, 0o755)  # the pod (uid 1001) reads the authority's certificate
    write(os.path.join(certs, "authority.cnf"), AUTHORITY_CONFIG)
    write(os.path.join(certs, "upstream.cnf"), UPSTREAM_CONFIG)
    write(os.path.join(certs, "unverified.cnf"), UNVERIFIED_CONFIG)
    new_key = "-newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 2"
    docker("run", "--rm", *platform, "--network", "none", "--user", f"{os.getuid()}:{os.getgid()}",
           "-v", f"{certs}:/certs", "-w", "/certs", "--entrypoint", "sh", base_ref, "-c",
           f"openssl req -x509 -new -config authority.cnf {new_key} -keyout authority.key -out authority.pem"
           f" && openssl req -x509 -new -config upstream.cnf {new_key} -keyout upstream.key -out upstream.pem"
           " -CA authority.pem -CAkey authority.key"
           f" && openssl req -x509 -new -config unverified.cnf {new_key} -keyout unverified.key -out unverified.pem",
           capture=True)
    with open(os.path.join(certs, "upstream.pem")) as f:
        return certs, ssl.PEM_cert_to_DER_cert(f.read())


def make_broker_authorities(platform, base_ref, hosts):
    """Each bound host's authority (ADR 17 §3), made with the base image's openssl, as the agent will
    (#299): the folder of the Secret secret-broker-authorities (<host>.crt, <host>.key), and the pods'
    bundle of their public halves (the ConfigMap secret-broker-trust)."""
    root = tempfile.mkdtemp(prefix="pod-smoke-authorities-")
    authorities = os.path.join(root, "authorities")
    os.makedirs(authorities, mode=0o755)
    os.chmod(root, 0o755)
    for host in hosts:
        write(os.path.join(root, f"{host}.cnf"), broker_authority_config(host))
        docker("run", "--rm", *platform, "--network", "none", "--user", f"{os.getuid()}:{os.getgid()}",
               "-v", f"{root}:/work", "-w", "/work", "--entrypoint", "openssl", base_ref,
               "req", "-x509", "-new", "-config", f"{host}.cnf", "-newkey", "ec", "-pkeyopt",
               "ec_paramgen_curve:prime256v1", "-nodes", "-days", "3650",
               "-keyout", f"authorities/{host}.key", "-out", f"authorities/{host}.crt", capture=True)
    bundle = ""
    for host in hosts:
        for name in (f"{host}.crt", f"{host}.key"):
            os.chmod(os.path.join(authorities, name), 0o444)  # the broker (uid 10002) reads them
        with open(os.path.join(authorities, f"{host}.crt")) as f:
            bundle += f.read()
    write(os.path.join(root, "authorities.pem"), bundle)
    return authorities, os.path.join(root, "authorities.pem")


def wait_for_log(container, text, what):
    for _ in range(120):
        if text in docker("logs", container, check=False, capture=True).stdout:
            return
        time.sleep(0.5)
    raise SystemExit(f"{what} did not start:\n" + docker("logs", container, check=False, capture=True).stdout)


def start_secret_broker(containers, platform, outside, certs, refs, tokens, secrets, run):
    """The secret broker (ADR 17), for the bound hosts of `secrets`: its image, under the name the role
    files give it, on the egress proxy's way out, with its configuration in the ADR's format
    (pod/README.md), as the agent will write it (#299): each routed pod with the hash of its proxy token
    (`tokens`, by pod) and the secrets its role holds, each value with the hosts it applies to, and each
    host's authority. Returns (its container, the pods' bundle of the authorities' public halves)."""
    root = tempfile.mkdtemp(prefix="pod-smoke-broker-")
    os.chmod(root, 0o755)  # the broker (uid 10002) reads what is mounted from here
    pods, values = os.path.join(root, "pods"), os.path.join(root, "values")
    for d in (pods, values):
        os.makedirs(d, mode=0o755)
    write(os.path.join(pods, "pods.json"), json.dumps({"pods": {ROLE_PODS[role]: {
        "token_sha256": hashlib.sha256(tokens[ROLE_PODS[role]].encode()).hexdigest(),
        "secrets": [secret["name"] for secret in held_by(secrets, role)]}
        for role in dict.fromkeys(secret["role"] for secret in secrets)}}))
    write(os.path.join(values, "values.json"), json.dumps({"secrets": {
        secret["name"]: {"placeholder": secret["placeholder"], "value": secret["value"], "hosts": [secret["host"]]}
        for secret in secrets}}))
    # One authority per bound host, however many secrets are bound to it.
    hosts = list(dict.fromkeys(secret["host"] for secret in secrets))
    authorities, trust = make_broker_authorities(platform, refs["base"], hosts)

    broker = f"pod-smoke-broker-{run}"
    containers.append(broker)
    # Its image's user, no capability, a read-only root. It trusts the test authority as it would a
    # public one: SSL_CERT_FILE takes the place of the image's bundle for Go, which still reads the
    # image's other authorities from /etc/ssl/certs.
    docker("run", "-d", *platform, "--name", broker, "--network", outside, "--network-alias", BROKER_ADDRESS,
           "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--read-only",
           "-e", "SSL_CERT_FILE=/etc/pod-smoke/public.pem", "-v", f"{certs}/authority.pem:/etc/pod-smoke/public.pem:ro",
           "-v", f"{pods}:/etc/secret-broker/pods:ro", "-v", f"{values}:/etc/secret-broker/values:ro",
           "-v", f"{authorities}:/etc/secret-broker/authorities:ro", refs["secret-broker"], capture=True)
    wait_for_log(broker, "listening", "the secret broker")
    return broker, trust


def start_egress(containers, platform, network, outside, internet, certs, refs, developer_key, secrets, run):
    """Starts the egress proxy (#148, ADR 6) as the chart runs it, on the pod's network: its pinned image,
    its files and its Deployment's settings (installer/chart/templates/egress-proxy.yaml), with what the
    agent writes for four roles and their pods, the first two holding `secrets`, the fourth allowing the
    hosts of Node.js's versions, which the proxy reaches on `internet`. Their role files route
    their secrets' bound hosts to the secret broker (start_secret_broker). Behind them, on a network only they
    reach (`outside`), a fake HTTPS upstream for a host the role allows, a host it does not and a bound
    host, with the certificate in `certs`; and an upstream whose certificate does not verify. Returns
    the containers and what each pod is given, as a dict."""
    root = tempfile.mkdtemp(prefix="pod-smoke-egress-")
    os.chmod(root, 0o755)  # the proxy (uid 13) reads what is mounted from here
    config, roles, tokens = (os.path.join(root, d) for d in ("config", "roles", "tokens"))
    for d in (config, roles, tokens):
        os.makedirs(d, mode=0o755)

    # The settings the dashboard would send, with the secrets' public part (Contract 1), and what the
    # agent makes of them.
    def bound(role):
        return [secret["host"] for secret in held_by(secrets, role)]

    settings = {"roles": [{"alias": "smoke", "repos": [], "tools": [], "mounts": [],
                           "egressHosts": [ALLOWED_HOST, *bound("smoke")]},
                          {"alias": "other", "repos": [], "tools": [], "mounts": [], "egressHosts": bound("other")},
                          {"alias": "plain", "repos": [], "tools": [], "mounts": [], "egressHosts": [BOUND_HOST]},
                          {"alias": "versions", "repos": [], "tools": [], "mounts": [],
                           "egressHosts": list(NODE_HOSTS)}],
                "pods": [{"id": pod_id, "role": role, "owner": "Smoke test", "state": "running",
                          "developerKeys": [developer_key]}
                         for role, pod_id in ROLE_PODS.items()],
                "applicationSecrets": [{"name": secret["name"], "placeholder": secret["placeholder"],
                                        "boundHosts": [secret["host"]], "roles": [secret["role"]]}
                                       for secret in secrets]}
    agent.validate_workspace_settings(settings)
    # A role holding secrets routes their hosts to the broker (ADR 17 §2), as the agent does once their
    # values are set on the machine; the role without one has its file as without secrets.
    plan = secret_broker.plan(settings, secret_broker.from_machine(
        {secret["name"]: {"destination": [secret["host"]], "value": secret["value"]} for secret in secrets}))
    objects = {o["metadata"]["name"]: o for o in agent.render_egress(settings, os.urandom(32), routes=plan.routes)}
    # As the chart mounts them: its ConfigMap (0555), the roles (its _base.conf, then the agent's
    # files) and the tokens (the agent's file).
    source = os.path.join(CHART, "files", "egress-proxy")
    for name in os.listdir(source):
        with open(os.path.join(source, name)) as f:
            write(os.path.join(config, name), f.read(), 0o555)
    with open(os.path.join(source, "_base.conf")) as f:
        write(os.path.join(roles, "_base.conf"), f.read())
    for name, text in objects["egress-proxy-roles"]["data"].items():
        write(os.path.join(roles, name), text)
    write(os.path.join(tokens, "agent"), objects["egress-proxy-tokens"]["stringData"]["tokens"])

    def proxy_env(pod_id):
        env = {}
        for var in agent.egress_proxy_env(pod_id):
            if "valueFrom" in var:  # the pod's Secret, which the agent renders with the rest
                ref = var["valueFrom"]["secretKeyRef"]
                env[var["name"]] = objects[ref["name"]]["stringData"][ref["key"]]
            else:  # Kubernetes expands $(NAME) with a variable set before this one
                env[var["name"]] = re.sub(r"\$\((\w+)\)", lambda m: env[m.group(1)], var["value"])
        return env

    upstream, unverified, proxy = (f"pod-smoke-{name}-{run}" for name in ("upstream", "unverified", "proxy"))
    containers += [upstream, unverified, proxy]
    # Root, as they stand in for the internet: they listen on 443 and read the keys openssl left to
    # this machine's user.
    for container, aliases, name in ((upstream, (ALLOWED_HOST, REFUSED_HOST, BOUND_HOST), "upstream"),
                                     (unverified, (UNVERIFIED_HOST,), "unverified")):
        docker("run", "-d", *platform, "--name", container, "--network", outside,
               *(a for alias in aliases for a in ("--network-alias", alias)), "--user", "0",
               "-v", f"{certs}:/certs:ro", "--entrypoint", "python3", refs["base"], "-c", FAKE_UPSTREAM,
               f"/certs/{name}.pem", f"/certs/{name}.key", capture=True)
    pod_tokens = {pod: objects[f"pod-{pod}-proxy"]["stringData"]["token"] for pod in ROLE_PODS.values()}
    broker, trust = start_secret_broker(containers, platform, outside, certs, refs, pod_tokens, secrets, run)
    # Under the name the pods' variables give it. The Deployment's settings: the image's proxy user, no
    # capability, a read-only root but /tmp. On both networks before it starts, so that it finds the
    # broker when it reads the role files. The way out, as the pod's NetworkPolicy leaves it the only one.
    env = proxy_env(POD_ID)
    docker("create", *platform, "--name", proxy, "--network", network,
           "--network-alias", urllib.parse.urlsplit(env["HTTPS_PROXY"]).hostname,
           "--user", "13:13", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--read-only",
           "--tmpfs", "/tmp", "-v", f"{config}:/etc/squid/podded:ro", "-v", f"{roles}:/etc/squid/podded-roles:ro",
           "-v", f"{tokens}:/etc/squid/podded-tokens:ro", "--entrypoint", "/etc/squid/podded/run-proxy",
           chart_image("egressProxy"), capture=True)
    docker("network", "connect", outside, proxy, capture=True)
    docker("network", "connect", internet, proxy, capture=True)
    docker("start", proxy, capture=True)
    for container in (upstream, unverified):
        wait_for_log(container, "listening", container)
    for _ in range(120):
        # The Deployment's readiness probe.
        if docker("exec", proxy, "squid", "-f", "/etc/squid/podded/squid.conf", "-k", "check",
                  check=False, capture=True).returncode == 0:
            # What the agent will give a role's pods (#299): each of its secrets' placeholder under its
            # name, and the list of their names.
            def secret_env(role):
                held = {secret["name"]: secret["placeholder"] for secret in held_by(secrets, role)}
                return {**held, "PODDED_APPLICATION_SECRETS": ",".join(held)}

            return {"proxy": proxy, "broker": broker, "upstream": upstream, "unverified": unverified,
                    "proxy_env": env, "secret_env": secret_env("smoke"), "trust": trust,
                    "other_env": {**proxy_env(OTHER_POD_ID), **secret_env("other")},
                    "plain_env": proxy_env(PLAIN_POD_ID), "versions_env": proxy_env(VERSIONS_POD_ID)}
        time.sleep(0.5)
    raise SystemExit("the egress proxy did not start:\n" + docker("logs", proxy, check=False, capture=True).stdout)


def check_egress(ssh, proxy, proxy_env, upstream_certificate, failures):
    """From an SSH session, with the pod's own variables: the role's host answers through the proxy in
    a tunnel, and only through it, although the role holds secrets for other hosts; another host, no
    credentials and a wrong token are refused; the proxy logs the allowed and the refused connection
    with the pod's id."""
    def report(ok, what, detail=""):
        print(f"{'ok  ' if ok else 'FAIL'} egress proxy: {what}")
        if not ok:
            failures.append(f"egress proxy: {what}\n{detail}")

    curl = f"curl -sS --max-time 10 --cacert {POD_AUTHORITY}"
    out = ssh(f"{curl} -w '\\n%{{certs}}' https://{ALLOWED_HOST}/")
    report(out.returncode == 0 and out.stdout.split("\n", 1)[0] == f"upstream {ALLOWED_HOST}",
           f"{ALLOWED_HOST}, which the role allows, answers through it", out.stdout)
    # A proxy that decrypted would have to show a certificate of its own.
    report(certificates(out.stdout)[:1] == [upstream_certificate],
           "the client sees the upstream's own certificate: a host without a secret is tunnelled, not decrypted",
           out.stdout)
    out = ssh(f"{curl} --noproxy '*' https://{ALLOWED_HOST}/")
    report(out.returncode != 0, f"{ALLOWED_HOST}, skipping the proxy, is out of reach", out.stdout)

    out = ssh(f"{curl} https://{REFUSED_HOST}/")
    report(out.returncode != 0 and "response 403" in out.stdout,
           f"{REFUSED_HOST}, which the role does not allow, is refused", out.stdout)
    address = urllib.parse.urlsplit(proxy_env["HTTPS_PROXY"])
    for what, credentials in (("without the pod's credentials", ""), ("with a wrong token", f"{POD_ID}:{'0' * 64}@")):
        out = ssh(f"{curl} --proxy http://{credentials}{address.hostname}:{address.port} https://{ALLOWED_HOST}/")
        report(out.returncode != 0 and "response 407" in out.stdout, f"a request {what} is refused", out.stdout)

    # A connection is logged when it ends.
    wanted = {(POD_ID, f"{ALLOWED_HOST}:443", "TCP_TUNNEL/200"): "the allowed connection",
              (POD_ID, f"{REFUSED_HOST}:443", "TCP_DENIED/403"): "the refused connection"}
    for _ in range(20):
        log = docker("logs", proxy, check=False, capture=True).stdout
        logged = re.findall(r"^\S+ pod=(\S+) client=\S+ CONNECT (\S+) (\S+)$", log, re.M)
        if all(line in logged for line in wanted):
            break
        time.sleep(0.5)
    for line, what in wanted.items():
        report(line in logged, f"its log line for {what} carries the pod's id", log)


def proxy_log(proxy, pod_id):
    """The (host:port, outcome) of each connection the proxy logged for a pod."""
    log = docker("logs", proxy, check=False, capture=True).stdout
    return [(host, outcome) for pod, host, outcome
            in re.findall(r"^\S+ pod=(\S+) client=\S+ CONNECT (\S+) (\S+)$", log, re.M) if pod == pod_id]


def check_language_versions(ssh, ssh_versions, proxy, catalog_version, failures):
    """Language versions (#356), from SSH sessions. `ssh_versions` is the pod whose role allows the hosts
    mise downloads Node.js from; `ssh` the pod whose role does not."""
    def report(ok, what, detail=""):
        print(f"{'ok  ' if ok else 'FAIL'} language versions: {what}")
        if not ok:
            failures.append(f"language versions: {what}\n{detail}")

    def last_line(out):
        return (out.stdout.strip().splitlines() or [""])[-1]

    out = ssh_versions("mkdir -p ~/plain && cd ~/plain && node --version && bash -lc 'node --version'")
    report(out.returncode == 0 and out.stdout.split() == [f"v{catalog_version}"] * 2,
           f"a folder that asks for nothing runs the catalog's Node.js {catalog_version}", out.stdout)
    time.sleep(2)  # a connection is logged when it ends
    logged = proxy_log(proxy, VERSIONS_POD_ID)
    report(not logged, "and that needs no connection at all: nothing is downloaded", str(logged))

    out = ssh_versions("mkdir -p ~/app && echo 20 > ~/app/.nvmrc && cd ~/app && node --version")
    report(out.returncode == 0 and last_line(out).startswith("v20."),
           "a project whose .nvmrc says 20 runs Node.js 20, which mise installs first", out.stdout)
    for _ in range(20):
        logged = proxy_log(proxy, VERSIONS_POD_ID)
        if ("nodejs.org:443", "TCP_TUNNEL/200") in logged:
            break
        time.sleep(0.5)
    report(("nodejs.org:443", "TCP_TUNNEL/200") in logged, "the download went through the egress proxy", str(logged))
    # Before npm runs below: it looks for its own updates on registry.npmjs.org, whatever the Node.js.
    others = sorted({host for host, outcome in logged if outcome != "TCP_TUNNEL/200"})
    report(not others, f"mise needed no other host than {', '.join(NODE_HOSTS)}", str(others))
    out = ssh_versions("cd ~/app && echo '{\"scripts\": {\"node\": \"node --version\"}}' > package.json"
                       " && node --version && bash -lc 'node --version' && npm run --silent node")
    lines = out.stdout.split()
    report(out.returncode == 0 and len(lines) == 3 and len(set(lines)) == 1 and lines[0].startswith("v20."),
           "then at once, without a word: in a session, a login shell and an npm script", out.stdout)
    out = ssh_versions("cd ~/plain && node --version")
    report(out.stdout.split() == [f"v{catalog_version}"],
           "the folder that asks for nothing still runs the catalog's", out.stdout)
    # No version mise chooses is younger than 14 days: what it takes for 20 and for the latest, by
    # nodejs.org's own release dates (a day each).
    # Each on its own line of stdout; what mise or curl may say besides is not part of the answer.
    out = ssh_versions("exec 2>/dev/null; mise settings get minimum_release_age && cd ~/plain && mise latest node@20"
                       " && mise latest node && curl -sS --max-time 30 https://nodejs.org/dist/index.json")
    setting, chosen_20, latest, index = (out.stdout.split("\n", 3) + [""] * 4)[:4]
    try:
        released = {release["version"].lstrip("v"): release["date"] for release in json.loads(index)}
    except ValueError:
        released = {}
    report(out.returncode == 0 and setting == "14d" and bool(released),
           "mise's configuration for every pod asks for 14 days", out.stdout[:2000])
    today = datetime.datetime.now(datetime.timezone.utc).date()
    # By its date: mise counts to the second, so the date of a version it takes is 14 days back or more.
    age = {version: (today - datetime.date.fromisoformat(day)).days for version, day in released.items()}
    for version in (chosen_20, latest):
        report(age.get(version, 0) >= 14,
               f"Node.js {version}, which mise chooses, was released {released.get(version)}: 14 days ago or more",
               out.stdout[:300])
    younger = sorted(version for version, days in age.items() if days < 14)
    print(f"     ({len(younger)} release(s) of Node.js younger than 14 days today: {', '.join(younger) or 'none'})")
    # A project cannot get one either, by its exact number or by switching mise's rule off. There is not
    # always such a release: then only the unit tests check this (pod/test_language_version.py).
    for version in younger[-1:]:
        for how, text in (("named exactly", f'[tools]\nnode = "{version}"\n'),
                          ("with mise's rule switched off in mise.toml",
                           f'[settings]\nminimum_release_age = "0s"\n[tools]\nnode = "{version}"\n')):
            out = ssh_versions(f"mkdir -p ~/young && cd ~/young && printf '{text.replace(chr(10), chr(92) + 'n')}' > mise.toml"
                               " && rm -rf ~/.cache/podded && node --version; ls ~/.local/share/mise/installs/node")
            report(f"v{catalog_version}" in out.stdout.splitlines() and version not in out.stdout.splitlines()
                   and f"{version} is not among the versions released at least 14 days ago" in out.stdout,
                   f"Node.js {version}, {how}, is not installed: the catalog's runs, and it says why", out.stdout)

    # corepack comes with Node.js but is not one of Podded's commands: only mise's shim has it.
    out = ssh_versions("mkdir -p ~/exact && cd ~/exact && echo 22.5.1 > .nvmrc && corepack --version;"
                       " echo exit=$?; ls ~/.local/share/mise/installs/node")
    report("exit=0" not in out.stdout and "22.5.1" not in out.stdout.split(),
           "mise's own shims install no version by themselves", out.stdout)
    out = ssh_versions("mkdir -p ~/.local/bin && printf '#!/bin/sh\\necho mine\\n' > ~/.local/bin/corepack"
                       " && chmod +x ~/.local/bin/corepack && cd ~/plain && corepack; rm ~/.local/bin/corepack")
    report(out.stdout.split() == ["mine"], "nor do they hide the developer's own commands", out.stdout)

    out = ssh_versions("mkdir -p ~/engines/src && cd ~/engines/src && echo '{\"engines\": {\"node\": \"20.x\"}}'"
                       " > ../package.json && node --version && npm exec --offline -c 'node --version'")
    report(out.returncode == 0 and [line[:4] for line in out.stdout.split()] == ["v20."] * 2,
           "`engines` in package.json chooses the version when no other file does", out.stdout)
    out = ssh_versions("cd ~/engines && echo '{\"engines\": {\"node\": \">=18\"}}' > package.json && node --version")
    report(out.stdout.split() == [f"v{catalog_version}"],
           "a minimum the catalog's version meets runs the catalog's, without a word", out.stdout)

    # The role that does not allow mise's hosts: the catalog's version, and why.
    out = ssh("mkdir -p ~/app && echo 20 > ~/app/.nvmrc && cd ~/app && node --version")
    report(out.returncode == 0 and last_line(out) == f"v{catalog_version}",
           "in a role without mise's hosts, the same project runs the catalog's Node.js", out.stdout)
    report("podded: Node.js 20, which ~/app/.nvmrc asks for, is not installed: this pod's role does not allow "
           + ", ".join(NODE_HOSTS) + "." in out.stdout and "docs.podded.dev/guides/language-versions" in out.stdout,
           "and says which hosts the role does not allow", out.stdout)
    out = ssh("cd ~/app && node --version 2>/dev/null && cd && node --version")
    report(out.returncode == 0 and out.stdout.split() == [f"v{catalog_version}"] * 2,
           "only on stderr; a folder that asks for nothing gets no message", out.stdout)


# The page the headless browser opens (#358): a button that changes what the page says.
BROWSER_PAGE = """<!doctype html>
<title>Podded smoke test</title>
<p id="status">waiting</p>
<button onclick="document.getElementById('status').textContent = 'clicked'">Click</button>
"""
BROWSER_PORT = 8765
PNG_SIGNATURE = "89 50 4e 47 0d 0a 1a 0a"


def check_browser(ssh, proxy, failures):
    """The headless browser (#358), from an SSH session of the pod that has the `chromium` and `node`
    tools, with nothing installed there: Playwright opens a page served inside the pod, clicks and saves
    screenshots; outside, it reaches what the role allows through the egress proxy, with the pod's
    credentials, and nothing else."""
    def report(ok, what, detail=""):
        print(f"{'ok  ' if ok else 'FAIL'} headless browser: {what}")
        if not ok:
            failures.append(f"headless browser: {what}\n{detail}")

    out = ssh("printenv PLAYWRIGHT_BROWSERS_PATH NODE_PATH")
    report(out.stdout.split() == ["/opt/tools/chromium/browsers", "/opt/tools/chromium/lib/node_modules"],
           "sessions get where Playwright finds the tool's browser and package", out.stdout)

    browser = f"node {POD_CLIENTS}/browser.cjs"
    local = f"http://127.0.0.1:{BROWSER_PORT}/"
    page = base64.b64encode(BROWSER_PAGE.encode()).decode()
    # The base image's own Python serves the page, whatever the pod's tools; stopped when the browser is done.
    out = ssh(f"mkdir -p ~/browser && cd ~/browser && rm -f *.png && echo {page} | base64 -d > index.html"
              f" && {{ /usr/bin/python3 -m http.server {BROWSER_PORT} --bind 127.0.0.1 >/dev/null 2>&1 & }}"
              f" && for i in $(seq 40); do curl -s --noproxy '*' -o /dev/null {local} && break; sleep 0.25; done"
              f" && {browser} page http://localhost:{BROWSER_PORT}/ ~/browser; code=$?; kill $!;"
              " od -An -tx1 -N8 before.png; od -An -tx1 -N8 after.png; cmp -s before.png after.png && echo same;"
              " exit $code")
    lines = out.stdout.strip().splitlines()
    try:
        said = json.loads(lines[0])
    except (ValueError, IndexError):
        said = {}
    report(out.returncode == 0 and said.get("title") == "Podded smoke test" and said.get("before") == "waiting",
           "Playwright opens a page served inside the pod, on localhost, although it has the proxy", out.stdout)
    report(said.get("after") == "clicked", "it clicks the page's button, and the page changes", out.stdout)
    report([line.strip() for line in lines[1:]] == [PNG_SIGNATURE] * 2,
           "it saves a screenshot before and after the click, and they differ", out.stdout)

    def tunnels(host, outcome):
        return proxy_log(proxy, POD_ID).count((f"{host}:443", outcome))

    def wait_for(count, host, outcome):
        for _ in range(20):  # a connection is logged when it ends
            if tunnels(host, outcome) > count:
                return True
            time.sleep(0.5)
        return False

    before = tunnels(ALLOWED_HOST, "TCP_TUNNEL/200")
    out = ssh(f"{browser} outside https://{ALLOWED_HOST}/ proxy")
    report(out.stdout.strip() == f"answered upstream {ALLOWED_HOST}",
           f"with the pod's proxy credentials, it opens {ALLOWED_HOST}, which the role allows", out.stdout)
    report(wait_for(before, ALLOWED_HOST, "TCP_TUNNEL/200"), "through the egress proxy, which logs it for the pod",
           str(proxy_log(proxy, POD_ID)))
    before = tunnels(REFUSED_HOST, "TCP_DENIED/403")
    out = ssh(f"{browser} outside https://{REFUSED_HOST}/ proxy")
    # The proxy's 403 to CONNECT, as Chromium names it: not a timeout, nor any other failure.
    report(out.returncode == 0 and out.stdout.startswith("refused ") and "net::ERR_TUNNEL_CONNECTION_FAILED" in out.stdout,
           f"{REFUSED_HOST}, which the role does not allow, is refused: {out.stdout.strip()[:120]}", out.stdout)
    report(wait_for(before, REFUSED_HOST, "TCP_DENIED/403"), "by the egress proxy, which logs the refusal for the pod",
           str(proxy_log(proxy, POD_ID)))
    # Chromium reads the proxy's address from the environment, never the credentials in it.
    out = ssh(f"{browser} outside https://{ALLOWED_HOST}/")
    report(out.returncode == 0 and out.stdout.startswith("refused "),
           f"without the credentials, it reaches no outside host, not even one the role allows: {out.stdout.strip()[:120]}",
           out.stdout)

    # Playwright's command line for agents, with nothing set: the `playwright` command gives it the
    # tool's browser and the pod's proxy credentials. (The upstream's authority is the smoke test's own.)
    cli = "cd ~/browser && export PLAYWRIGHT_MCP_IGNORE_HTTPS_ERRORS=true && playwright cli"
    text = "eval '() => document.body.textContent'"
    out = ssh(f"cd ~/browser && {{ /usr/bin/python3 -m http.server {BROWSER_PORT} --bind 127.0.0.1 >/dev/null 2>&1 & }}"
              f" && for i in $(seq 40); do curl -s --noproxy '*' -o /dev/null {local} && break; sleep 0.25; done;"
              f" {cli} open http://localhost:{BROWSER_PORT}/ >/dev/null; echo open=$?;"
              f" {cli} click 'getByRole(\"button\")' >/dev/null; {cli} {text}; kill $!")
    report("clicked" in out.stdout and "open=0" in out.stdout,
           "`playwright cli` opens the page served inside the pod and clicks its button", out.stdout)
    out = ssh(f"{cli} goto https://{ALLOWED_HOST}/ >/dev/null; {cli} {text}")
    report(f"upstream {ALLOWED_HOST}" in out.stdout,
           f"`playwright cli` opens {ALLOWED_HOST} through the egress proxy, with nothing set", out.stdout)
    before = tunnels(REFUSED_HOST, "TCP_DENIED/403")
    out = ssh(f"{cli} goto https://{REFUSED_HOST}/; {cli} {text}; {cli} close >/dev/null")
    report("net::ERR_TUNNEL_CONNECTION_FAILED" in out.stdout and f"upstream {REFUSED_HOST}" not in out.stdout
           and wait_for(before, REFUSED_HOST, "TCP_DENIED/403"),
           f"`playwright cli` is refused {REFUSED_HOST}, by the egress proxy", out.stdout)


def certificates(curl_output):
    """The certificates curl's `%{certs}` printed, in DER: the server's first."""
    return [ssl.PEM_cert_to_DER_cert(pem) for pem in
            re.findall(r"-----BEGIN CERTIFICATE-----.+?-----END CERTIFICATE-----", curl_output, re.S)]


def received(container):
    """What the fake upstream printed of each request it received: `host=<host> authorization=<value>`."""
    log = docker("logs", container, check=False, capture=True).stdout
    return re.findall(r"^received (.*)$", log, re.M)


def check_secret_broker(ssh, ssh_other, ssh_plain, pod, egress, secrets, upstream_certificate, failures):
    """From an SSH session (ADR 17, #306): the pod has each secret's placeholder and trusts the bound
    hosts' authorities; a placeholder in Authorization reaches the bound host as the value, through the
    broker, and a streamed answer arrives as it is sent; the value is nowhere in the pod; a host whose
    certificate does not verify gets nothing; a placeholder sent where it does not belong (#307) is
    refused with a 403 that says why, and the host gets nothing: another secret's, bound elsewhere, and,
    from the second role's pod (`ssh_other`), one its role does not hold; a tool that does not trust the
    broker gets a certificate error, which the broker logs; from its own pod's session
    (`ssh_plain`), a role with no secret is tunnelled to the bound host as before; the broker's log
    lines hold no header, query string or body."""
    def report(ok, what, detail=""):
        print(f"{'ok  ' if ok else 'FAIL'} secret broker: {what}")
        if not ok:
            failures.append(f"secret broker: {what}\n{detail}")

    api_key, unverified_key, other_key = secrets
    out = ssh(f"printenv {api_key['name']} {unverified_key['name']} {' '.join(TRUST_VARIABLES)}")
    report(out.stdout.split() == [api_key["placeholder"], unverified_key["placeholder"],
                                  *[POD_BUNDLE] * len(TRUST_VARIABLES)],
           "sessions get each secret's placeholder and the trust variables", out.stdout)

    # No --cacert: curl trusts the bound host's authority through CURL_CA_BUNDLE.
    curl = "curl -sS --max-time 10"
    bearer = f"-H \"Authorization: Bearer ${api_key['name']}\""
    out = ssh(f"{curl} {bearer} -w '\\n%{{certs}}' https://{BOUND_HOST}/")
    report(out.returncode == 0 and out.stdout.split("\n", 1)[0] == f"upstream {BOUND_HOST}",
           f"{BOUND_HOST} answers a request with the placeholder", out.stdout)
    with open(egress["trust"]) as f:
        authority = certificates(f.read())[0]  # the bound host's, first in the pods' bundle
    seen = certificates(out.stdout)
    report(len(seen) == 2 and seen[0] != upstream_certificate and seen[1] == authority,
           "decrypted by the broker, with a leaf from the bound host's own authority", out.stdout)
    report(f"host={BOUND_HOST} authorization=Bearer {api_key['value']}" in received(egress["upstream"]),
           "the upstream receives the real value", "\n".join(received(egress["upstream"])))

    # The upstream sends the second event 15 seconds after the first: only a stream shows the first one
    # before curl gives up.
    out = ssh(f"curl -sSN --max-time 8 {bearer} https://{BOUND_HOST}/events")
    report("data: first" in out.stdout and "data: second" not in out.stdout,
           "a streamed answer (server-sent events) arrives as it is sent", out.stdout)

    out = ssh(f"{curl} -H \"Authorization: Bearer ${unverified_key['name']}\" -w '\\n%{{http_code}}' "
              f"https://{UNVERIFIED_HOST}/")
    report(out.stdout.endswith("\n502") and f"the certificate of {UNVERIFIED_HOST} does not verify" in out.stdout,
           f"{UNVERIFIED_HOST}, whose certificate does not verify, is refused with a clear message", out.stdout)
    report(received(egress["unverified"]) == [], f"{UNVERIFIED_HOST} receives nothing",
           "\n".join(received(egress["unverified"])))

    # The second role's pod is routed to the broker for the bound host, for its own secret.
    out = ssh_other(f"{curl} -H \"Authorization: Bearer ${other_key['name']}\" https://{BOUND_HOST}/")
    report(out.stdout == f"upstream {BOUND_HOST}"
           and f"host={BOUND_HOST} authorization=Bearer {other_key['value']}" in received(egress["upstream"]),
           "another role's pod, holding its own secret for the bound host, sends its own value there",
           out.stdout + "\n".join(received(egress["upstream"])))

    # A placeholder sent where it does not belong: another secret's, bound elsewhere; and one that a pod
    # routed for the host sends although its role does not hold it (a manipulated agent that learned it).
    values = [secret["value"] for secret in secrets]
    for what, session, placeholder, why in (
            (f"{unverified_key['name']}'s placeholder, bound to {UNVERIFIED_HOST},", ssh, f"${unverified_key['name']}",
             f"{unverified_key['name']} is not bound to {BOUND_HOST}"),
            (f"{api_key['name']}'s placeholder, from a pod whose role does not hold it,", ssh_other,
             api_key["placeholder"],
             f"this pod's role does not hold {api_key['name']}, so its placeholder is never swapped in a request to "
             f"{BOUND_HOST}")):
        before = len(received(egress["upstream"]))
        out = session(f"{curl} -H \"Authorization: Bearer {placeholder}\" -w '\\n%{{http_code}}' https://{BOUND_HOST}/")
        report(out.stdout.endswith("\n403") and why in out.stdout and "Ask an admin" in out.stdout
               and not any(value in out.stdout for value in values),
               f"{what} sent to {BOUND_HOST} is refused with a 403 that says why, and no value", out.stdout)
        report(len(received(egress["upstream"])) == before, f"{what} sent to {BOUND_HOST}: the host receives nothing",
               "\n".join(received(egress["upstream"])[before:]))

    # Exactly today's pod and proxy for a role without a secret: no trust variable or bundle, and the
    # bound host tunnelled (the upstream's own certificate), the placeholder unswapped.
    out = ssh_plain(f"printenv {' '.join(TRUST_VARIABLES)} PODDED_APPLICATION_SECRETS "
                    f"|| test ! -e {POD_BUNDLE} && echo none")
    report(out.stdout == "none\n", "a pod of a role with no secret gets no trust variable and no bundle", out.stdout)
    out = ssh_plain(f"{curl} --cacert {POD_AUTHORITY} -H 'Authorization: Bearer {api_key['placeholder']}' "
                    f"-w '\\n%{{certs}}' https://{BOUND_HOST}/")
    report(out.returncode == 0 and certificates(out.stdout)[:1] == [upstream_certificate]
           and f"host={BOUND_HOST} authorization=Bearer {api_key['placeholder']}" in received(egress["upstream"]),
           "its role, with no secret, is tunnelled to the bound host, not decrypted, the placeholder unswapped",
           out.stdout + "\n".join(received(egress["upstream"])))

    # A tool that reads the system's authorities only, not the pods' bundle: a certificate error, never an
    # answer, and a line in the broker's log that says so.
    before = len(received(egress["upstream"]))
    out = ssh(f"{curl} --cacert /etc/ssl/certs/ca-certificates.crt {bearer} https://{BOUND_HOST}/")
    report(out.returncode == 60 and len(received(egress["upstream"])) == before,
           "a tool that does not trust the broker gets a certificate error, and the host receives nothing", out.stdout)

    # Content the log must never hold: a header, a path, a query string and a body.
    marker = f"marker{uuid.uuid4().hex}"
    out = ssh(f"{curl} -o /dev/null -w '%{{http_code}}' -X POST {bearer} -H 'X-Smoke: {marker}' -d '{marker}' "
              f"'https://{BOUND_HOST}/{marker}?q={marker}'")
    report(out.stdout == "200", "a request with a body and a query string is sent", out.stdout)

    # The files (but the tools, which their images filled before these values existed), every process's
    # environment and command line, and a session's environment. Root with every capability (the pod
    # has none, and its exec would inherit that), to read everything; the values go to grep on its
    # input, never on a command line.
    out = subprocess.run(["docker", "exec", "-i", "--privileged", "-u", "0", pod, "grep", "-rlF", "-D", "skip",
                          "-f", "-", "/", "--exclude-dir=proc", "--exclude-dir=sys", "--exclude-dir=dev",
                          "--exclude-dir=tools"],
                         input="\n".join(values) + "\n", capture_output=True, text=True)
    report(out.returncode == 1, "the values are in none of the pod's files", out.stdout + out.stderr)
    processes = subprocess.run(["docker", "exec", "--privileged", "-u", "0", pod, "sh", "-c",
                                "cat /proc/[0-9]*/environ /proc/[0-9]*/cmdline"], capture_output=True).stdout
    session = ssh("env").stdout
    report(processes and not any(v.encode() in processes or v in session for v in values),
           "the values are in no process's environment or command line, nor in a session's environment")

    # Each request to a bound host is a line, written when it ends.
    wanted = {(POD_ID, BOUND_HOST, "GET", api_key["name"], "sent", "200"): "the swapped request",
              (POD_ID, BOUND_HOST, "POST", api_key["name"], "sent", "200"): "the request with a body and a query",
              (POD_ID, UNVERIFIED_HOST, "GET", unverified_key["name"], "host_unverified", "502"): "the refused host",
              (OTHER_POD_ID, BOUND_HOST, "GET", other_key["name"], "sent", "200"): "the other role's swapped request",
              (POD_ID, BOUND_HOST, "GET", unverified_key["name"], "refused_placeholder", "403"):
                  "the placeholder of a secret bound elsewhere",
              (OTHER_POD_ID, BOUND_HOST, "GET", api_key["name"], "refused_placeholder", "403"):
                  "the placeholder of a secret the role does not hold",
              (POD_ID, BOUND_HOST, "CONNECT", "-", "broker_untrusted", "200"): "the tool that does not trust it"}
    for _ in range(20):
        log = subprocess.run(["docker", "logs", egress["broker"]], capture_output=True, text=True)
        matches = [BROKER_LOG_LINE.match(line) for line in log.stdout.splitlines()]
        logged = [m.groups() for m in matches if m]
        if all(line in logged for line in wanted):
            break
        time.sleep(0.5)
    for line, what in wanted.items():
        report(line in logged, f"its log line for {what}", log.stdout)
    report(f"a tool in pod {POD_ID} does not trust the certificate for {BOUND_HOST}" in log.stderr
           and "Certificate errors on a bound host" in log.stderr,
           "it says on stderr that a tool does not trust it, and where the docs say how to fix it", log.stderr)
    secret_text = [marker, *values, *(secret["placeholder"] for secret in secrets)]
    report(all(matches) and not any(text in log.stdout + log.stderr for text in secret_text),
           "its log has one line per request and no header, path, query string or body", log.stdout + log.stderr)


def check_podded_check(ssh, ssh_plain, egress, secrets, failures):
    """`podded-check <host>` (#308), from an SSH session: a bound host that works says so; a host without
    a secret is not bound; with the pod's trust bundle missing, or a trust variable unset, the broker's
    certificate is not trusted, and it says how to fix it (and the fix it gives works); a host whose
    certificate does not verify is the broker's side. It never prints a value, a placeholder or the proxy's token."""
    def report(ok, what, detail=""):
        print(f"{'ok  ' if ok else 'FAIL'} podded-check: {what}")
        if not ok:
            failures.append(f"podded-check: {what}\n{detail}")

    # What it must never print: the values, the placeholders, and the pod's proxy token (in HTTPS_PROXY).
    never = [text for secret in secrets for text in (secret["value"], secret["placeholder"])]
    never.append(egress["proxy_env"]["EGRESS_PROXY_TOKEN"])
    outputs = []

    def run(command, session=ssh):
        out = session(f"{command}; echo \"exit=$?\"")
        outputs.append(out.stdout)
        return out.stdout

    out = run(f"podded-check {BOUND_HOST}")
    report(out.endswith("exit=0\n") and f"{BOUND_HOST} works through the secret broker" in out
           and f"this pod holds {', '.join(secret['name'] for secret in held_by(secrets, 'smoke'))}\n" in out
           and "ok    the broker's certificate is trusted" in out
           and f"ok    the broker reaches {BOUND_HOST} and verifies its certificate (GET / answered 200)" in out,
           "a bound host that works is reported working", out)

    out = run(f"podded-check https://{ALLOWED_HOST}/")
    report(out.endswith("exit=1\n") and f"{ALLOWED_HOST} is not bound to a secret this pod holds" in out,
           "a host without a secret is reported not bound", out)
    out = run(f"podded-check {BOUND_HOST}", session=ssh_plain)
    report(out.endswith("exit=1\n") and "this pod holds no application secret" in out
           and f"{BOUND_HOST} is not bound to a secret this pod holds" in out,
           "from a pod without a secret, the bound host is not bound", out)

    # The bundle gone, then replaced by one without Podded's authorities (read-only, as the entrypoint
    # leaves it), then written again with the command podded-check gives.
    fix = ("rm -f ~/.pod/trust.pem && cat /etc/ssl/certs/ca-certificates.crt /etc/pod-trust/authorities.pem "
           "> ~/.pod/trust.pem")
    out = run(f"rm -f {POD_BUNDLE} && podded-check {BOUND_HOST}")
    report(out.endswith("exit=1\n") and f"the broker's certificate for {BOUND_HOST} is not trusted: the pod's trust "
           "bundle ~/.pod/trust.pem is missing" in out and fix in out,
           "with the trust bundle missing, the certificate is not trusted, and it says how to fix it", out)
    out = run(f"cp /etc/ssl/certs/ca-certificates.crt {POD_BUNDLE} && chmod 0444 {POD_BUNDLE} "
              f"&& podded-check {BOUND_HOST}")
    report(out.endswith("exit=1\n") and "the pod's trust bundle ~/.pod/trust.pem does not trust it" in out
           and fix in out, "with a trust bundle that lacks Podded's authorities, it says how to fix it", out)
    out = run(f"{fix} && podded-check {BOUND_HOST}")
    report(out.endswith("exit=0\n"), "the fix it gives makes the bound host work again", out)

    out = run(f"env -u NODE_EXTRA_CA_CERTS podded-check {BOUND_HOST}")
    report(out.endswith("exit=1\n") and "is not trusted by Node.js: NODE_EXTRA_CA_CERTS is not set" in out
           and 'export NODE_EXTRA_CA_CERTS="$HOME/.pod/trust.pem"' in out,
           "with a trust variable unset, it names the variable and the tool that reads it", out)

    out = run(f"podded-check {UNVERIFIED_HOST}")
    report(out.endswith("exit=1\n") and f"the certificate of {UNVERIFIED_HOST} does not verify" in out
           and "The broker's side" in out, "a host whose certificate does not verify is the broker's side", out)

    report(not any(text in out for out in outputs for text in never),
           "it never prints a value, a placeholder or the proxy's token",
           "\n".join(outputs))


# The compatibility matrix's clients (#300): their scripts, and their packages pinned beside them.
CLIENTS = os.path.join(HERE, "clients")
# Where the pod finds them: the scripts, node_modules/ and python/.
POD_CLIENTS = "/opt/smoke-clients"


def install_clients(platform, base_ref, tools_volume, clients_volume, wanted):
    """Fills `clients_volume` with the matrix's scripts and, for the tools the pod has, their packages: from
    the registries, so with internet, in a container of the base image with the pod's tools. The pod then
    mounts it read-only, and never reaches a registry. As root, since Docker gives an empty volume to root
    again at each mount; what it installs is left readable by all."""
    steps = ["cp /src/* ."]
    if "node" in wanted:
        steps.append("npm ci --ignore-scripts --no-audit --no-fund --loglevel=error")
    if "python" in wanted:
        steps.append("python3 -m pip install --quiet --disable-pip-version-check --root-user-action=ignore --no-deps "
                     "--target python -r requirements.txt")
    steps.append("chmod -R a+rX .")
    out = docker("run", "--rm", *platform, "--user", "0", "-e", "HOME=/tmp",
                 "-e", "PATH=/opt/tools/bin:/usr/local/bin:/usr/bin:/bin", "-v", f"{tools_volume}:/opt/tools:ro",
                 "-v", f"{CLIENTS}:/src:ro", "-v", f"{clients_volume}:{POD_CLIENTS}", "-w", POD_CLIENTS,
                 "--entrypoint", "sh", base_ref, "-c", " && ".join(steps), check=False, capture=True)
    if out.returncode != 0:
        raise SystemExit(f"the matrix's clients could not be installed:\n{out.stdout}")


def check_client_matrix(ssh, egress, api_key, wanted, failures):
    """The compatibility matrix (#300): from an SSH session, each client sends the placeholder in its usual
    place to the bound host, as a developer would, trusting the broker through the pod's trust variables
    alone (or with the one setting the docs give it); the host receives the real value, and OpenAI's stream
    arrives piece by piece. The exceptions the docs list fail as they say, and the host receives nothing. A
    client whose tool the pod does not have is skipped."""
    def report(ok, what, detail=""):
        print(f"{'ok  ' if ok else 'FAIL'} secret broker, {what}")
        if not ok:
            failures.append(f"secret broker, {what}\n{detail}")

    plain = f"upstream {BOUND_HOST}"

    def streamed(out):
        # Two pieces sent 3 seconds apart: a client or a broker that buffered would get them together.
        pieces = re.fullmatch(r"first@(\d+) second@(\d+)", out)
        return bool(pieces) and int(pieces[2]) - int(pieces[1]) >= 2000

    node = f"node {POD_CLIENTS}/clients.cjs"
    python = f"PYTHONPATH={POD_CLIENTS}/python python3 {POD_CLIENTS}/clients.py"
    header = f"\"Authorization: Bearer ${api_key['name']}\""
    matrix = [
        ("curl", None, f"curl -sS --max-time 10 -H {header} https://{BOUND_HOST}/", plain),
        ("git over HTTPS", None, f"rm -rf /tmp/clone && git -c http.extraHeader={header} clone -q "
         f"https://{BOUND_HOST}/git/app.git /tmp/clone && git -C /tmp/clone log --format=%s", "smoke"),
        ("Node fetch", "node", f"{node} fetch {BOUND_HOST}", plain),
        ("axios", "node", f"{node} axios {BOUND_HOST}", plain),
        ("the Stripe SDK for Node, with its fetch client", "node", f"{node} stripe {BOUND_HOST}", "balance"),
        ("the OpenAI SDK for Node, streamed", "node", f"{node} openai {BOUND_HOST}", streamed),
        ("Python requests", "python", f"{python} requests {BOUND_HOST}", plain),
        ("httpx", "python", f"{python} httpx {BOUND_HOST}", plain),
        ("the Stripe SDK for Python, with the pod's certificates", "python", f"{python} stripe {BOUND_HOST}",
         "balance"),
        ("the OpenAI SDK for Python, streamed", "python", f"{python} openai {BOUND_HOST}", streamed),
        ("Go net/http", "go", f"go run {POD_CLIENTS}/client.go {BOUND_HOST}", plain),
    ]
    for what, tool, command, want in matrix:
        if tool and tool not in wanted:
            print(f"skip secret broker, {what}: the pod has no {tool}")
            continue
        before = len(received(egress["upstream"]))
        out = ssh(command)
        answer = out.stdout.strip()
        got = received(egress["upstream"])[before:]
        report(out.returncode == 0 and (want(answer) if callable(want) else answer == want),
               f"{what}: the bound host answers", out.stdout)
        report(bool(got) and all(line == f"host={BOUND_HOST} authorization=Bearer {api_key['value']}" for line in got),
               f"{what}: the host receives the real value", "\n".join(got))

    # Without their setting: should one start to work, the docs' exceptions are out of date.
    exceptions = [
        ("the Stripe SDK for Node, with its own HTTP client, never reaches the egress proxy", "node",
         f"{node} stripe-default {BOUND_HOST}", "An error occurred with our connection to Stripe"),
        ("the Stripe SDK for Python, with its own certificates, does not trust the broker", "python",
         f"{python} stripe-default {BOUND_HOST}", "Could not verify Stripe's SSL certificate"),
    ]
    for what, tool, command, error in exceptions:
        if tool not in wanted:
            continue
        before = len(received(egress["upstream"]))
        out = ssh(command)
        report(out.returncode != 0 and error in out.stdout and len(received(egress["upstream"])) == before,
               f"as the docs say, {what}", out.stdout)


# What Claude Code's OTLP/HTTP JSON exporter sends of two tool calls (pod/test_agent_actions.py has the rest).
AGENT_ACTIONS_EXPORT = r'''
import json, subprocess, sys, urllib.error, urllib.request
headers = json.loads(subprocess.run(["podded-otel-headers"], capture_output=True, text=True, check=True).stdout)
def attribute(key, value):
    return {"key": key, "value": {"stringValue": value}}
def tool_result(tool, name, value):
    return {"attributes": [attribute("event.name", "tool_result"), attribute("tool_name", tool),
                           attribute(name, json.dumps(value))]}
body = {"resourceLogs": [{"resource": {"attributes": [attribute("service.name", "claude-code")]},
         "scopeLogs": [{"logRecords": [tool_result("Bash", "tool_parameters", {"full_command": "npm test"}),
                                       tool_result("Write", "tool_input", {"file_path": "/home/dev/a.ts",
                                                                           "content": "the file's content"})]}]}]}
for authorization in (headers["Authorization"], "Bearer " + "0" * 64):
    request = urllib.request.Request(sys.argv[1], data=json.dumps(body).encode(), method="POST",
                                     headers={"Content-Type": "application/json", "Authorization": authorization})
    try:
        print(urllib.request.urlopen(request, timeout=10).status)
    except urllib.error.HTTPError as error:
        print(error.code)
'''


def check_agent_actions(refs, platform, hardened, network, failures):
    """Agent actions (#316, ADR 18): the base image's helper gives the pod's token, the collector's image
    keeps one line per tool call for the pod that token names, and Claude Code's managed settings are
    root's, out of the developer's reach."""
    run = uuid.uuid4().hex[:8]
    root = tempfile.mkdtemp(prefix="pod-smoke-actions-")
    collector = f"pod-smoke-actions-{run}"
    token = "ab" * 32

    def report(ok, what, detail=""):
        print(f"{'ok  ' if ok else 'FAIL'} agent actions: {what}")
        if not ok:
            failures.append(f"agent actions: {what}\n{detail}")

    try:
        for folder in ("pods", "token"):
            os.makedirs(os.path.join(root, folder))
        write(os.path.join(root, "pods", "pods.json"),
              json.dumps({"pods": {"smoke-pod": {"token_sha256": hashlib.sha256(token.encode()).hexdigest()}}}))
        write(os.path.join(root, "token", "token"), token)
        for folder in (root, os.path.join(root, "pods"), os.path.join(root, "token")):
            os.chmod(folder, 0o755)
        docker("run", "-d", *platform, "--name", collector, "--network", network, "--cap-drop", "ALL",
               "--security-opt", "no-new-privileges", "--read-only",
               "-v", f"{root}/pods:/etc/agent-actions/pods:ro", refs["agent-actions"], capture=True)
        wait_for_log(collector, "listening", "the agent actions collector")
        out = docker("run", "--rm", *platform, "--network", network, *hardened, "--entrypoint", "python3",
                     "-v", f"{root}/token:/etc/pod-actions:ro", refs["base"], "-c", AGENT_ACTIONS_EXPORT,
                     f"http://{collector}:4318/v1/logs", check=False, capture=True)
        report(out.stdout.split() == ["200", "401"], "the pod's token is accepted, another one refused", out.stdout)
        logs = docker("logs", collector, check=False, capture=True).stdout
        report('action pod=smoke-pod {"agent": "claude-code", "tool": "Bash", "command": "npm test"}' in logs
               and 'action pod=smoke-pod {"agent": "claude-code", "tool": "Write", "path": "/home/dev/a.ts"}' in logs
               and "refused: unknown pod or wrong token" in logs, "one line per tool call, for the pod", logs)
        report("the file's content" not in logs, "never a file's content", logs)
        out = docker("run", "--rm", *platform, "--network", "none", *hardened, "--entrypoint", "sh", refs["base"],
                     "-c", "stat -c '%U %a' /etc/claude-code /etc/claude-code/managed-settings.json; "
                           "test -w /etc/claude-code/managed-settings.json && echo writable; "
                           "touch /etc/claude-code/managed-settings.d 2>/dev/null && echo created; true",
                     check=False, capture=True)
        report(out.stdout.split("\n")[:2] == ["root 755", "root 644"] and "writable" not in out.stdout
               and "created" not in out.stdout, "Claude Code's managed settings are root's, read-only for the developer",
               out.stdout)
    finally:
        docker("rm", "-f", collector, check=False, capture=True)
        shutil.rmtree(root, ignore_errors=True)


# What Claude Code does with the relay (#346): a session with the base image's helper's header, its tools, and
# a session asked with another pod's token. Prints each answer's status, then the tools listed.
MCP_RELAY_SESSION = r'''
import json, subprocess, sys, urllib.error, urllib.request

def post(body, headers):
    request = urllib.request.Request(sys.argv[1], data=json.dumps(body).encode(), headers={
        "Content-Type": "application/json", "Accept": "application/json, text/event-stream", **headers})
    try:
        with urllib.request.urlopen(request, timeout=10) as response:
            return response.status, response.headers, json.load(response)
    except urllib.error.HTTPError as error:
        return error.code, error.headers, None

initialize = {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18",
              "capabilities": {}, "clientInfo": {"name": "smoke", "version": "1"}}}
print(post(initialize, {"Authorization": "Bearer " + "cd" * 32})[0])
headers = json.loads(subprocess.run(["podded-mcp-headers"], capture_output=True, text=True, check=True).stdout)
status, got, _ = post(initialize, headers)
print(status)
status, _, answer = post({"jsonrpc": "2.0", "id": 2, "method": "tools/list"},
                         {**headers, "Mcp-Session-Id": got["Mcp-Session-Id"], "Mcp-Protocol-Version": "2025-06-18"})
print(status, json.dumps(answer["result"]["tools"]))
'''


def check_mcp_relay(refs, platform, hardened, network, tools_volume, wanted, failures):
    """The MCP relay (#346, ADR 19): its image runs as the chart runs it, knows a pod by the token the base
    image's helper sends, refuses another, and Claude Code's managed MCP servers are root's. Codex and
    OpenCode (#350), when the pod has them: each has the relay, and not a server the developer adds."""
    run = uuid.uuid4().hex[:8]
    root = tempfile.mkdtemp(prefix="pod-smoke-mcp-")
    relay = f"pod-smoke-mcp-{run}"
    token = "ab" * 32
    relay_host = "mcp-relay.private-ai-mcp.svc.cluster.local"
    other = f"pod-smoke-mcp-other-{run}"  # the MCP server a developer adds: a second relay

    def report(ok, what, detail=""):
        print(f"{'ok  ' if ok else 'FAIL'} MCP relay: {what}")
        if not ok:
            failures.append(f"MCP relay: {what}\n{detail}")

    try:
        for folder in ("pods", "token"):
            os.makedirs(os.path.join(root, folder))
        write(os.path.join(root, "pods", "pods.json"),
              json.dumps({"pods": {"smoke-pod": {"token_sha256": hashlib.sha256(token.encode()).hexdigest()}}}))
        write(os.path.join(root, "token", "token"), token)
        for folder in (root, os.path.join(root, "pods"), os.path.join(root, "token")):
            os.chmod(folder, 0o755)
        # No servers Secret: no token is set on the machine, and the pod's network has no way out anyway.
        # Also under its Service's name, which the base image's files give Codex and OpenCode.
        docker("run", "-d", *platform, "--name", relay, "--network", network, "--network-alias", relay_host,
               "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--read-only",
               "-v", f"{root}/pods:/etc/mcp-relay/pods:ro", refs["mcp-relay"], capture=True)
        wait_for_log(relay, "listening", "the MCP relay")
        out = docker("run", "--rm", *platform, "--network", network, *hardened, "--entrypoint", "python3",
                     "-v", f"{root}/token:/etc/pod-mcp:ro", refs["base"], "-c", MCP_RELAY_SESSION,
                     f"http://{relay}:8000/mcp", check=False, capture=True)
        report(out.stdout.splitlines() == ["401", "200", "200 []"],
               "the pod's token opens a session, another one is refused", out.stdout)
        logs = docker("logs", relay, check=False, capture=True).stdout
        report("refused pod=- server=- tool=- outcome=unknown_pod" in logs, "a refusal is logged", logs)
        out = docker("run", "--rm", *platform, "--network", "none", *hardened, "--entrypoint", "sh", refs["base"],
                     "-c", "stat -c '%U %a' /etc/claude-code/managed-mcp.json; "
                           "test -w /etc/claude-code/managed-mcp.json && echo writable; true",
                     check=False, capture=True)
        report(out.stdout.split("\n")[:1] == ["root 644"] and "writable" not in out.stdout,
               "Claude Code's managed MCP servers are root's, read-only for the developer", out.stdout)
        files = ["/etc/codex/config.toml", "/etc/codex/requirements.toml", "/etc/opencode/opencode.json"]
        out = docker("run", "--rm", *platform, "--network", "none", *hardened, "--entrypoint", "sh", refs["base"],
                     "-c", f"stat -c '%U %a' {' '.join(files)}; "
                           + "".join(f"test -w {file} && echo writable; " for file in files) + "true",
                     check=False, capture=True)
        report(out.stdout.split() == ["root", "644"] * len(files),
               "Codex's and OpenCode's MCP servers and rules are root's, read-only for the developer", out.stdout)

        # The developer's own server is a second relay, which knows the pod too: only the agent's rule keeps
        # it out. As a pod has them: the pod's token mounted, a home the developer writes.
        docker("run", "-d", *platform, "--name", other, "--network", network, "--cap-drop", "ALL",
               "--security-opt", "no-new-privileges", "--read-only",
               "-v", f"{root}/pods:/etc/mcp-relay/pods:ro", refs["mcp-relay"], capture=True)
        wait_for_log(other, "listening", "the developer's own MCP server")

        def session(script, *extra):
            return docker("run", "--rm", *platform, "--network", network, *hardened, "--entrypoint", "sh",
                          "-e", "HOME=/home/dev", "-e", "PATH=/opt/tools/bin:/usr/local/bin:/usr/bin:/bin",
                          "--tmpfs", "/home/dev:uid=1001,gid=1001,exec", "-v", f"{tools_volume}:/opt/tools:ro",
                          "-v", f"{root}/token:/etc/pod-mcp:ro", *extra, refs["base"], "-c", script,
                          check=False, capture=True)

        if "codex" in wanted:
            # `codex mcp list` says what a session would start, without a model.
            out = session(f"codex mcp add mine --url http://{other}:8000/mcp >/dev/null 2>&1; "
                          "codex mcp list --json 2>/dev/null")
            try:
                servers = {server["name"]: server for server in json.loads(out.stdout)}
            except (ValueError, TypeError, KeyError):
                servers = {}
            podded, mine = servers.get("podded", {}), servers.get("mine")
            report(podded.get("enabled") is True
                   and podded.get("transport") == {**(podded.get("transport") or {}), "type": "streamable_http",
                                                   "url": f"http://{relay_host}:8000/mcp"},
                   "Codex has the relay as its MCP server", out.stdout)
            report(mine is not None, "Codex lets the developer write an MCP server of their own", out.stdout)
            report(mine is not None and mine.get("enabled") is False
                   and "requirements" in str(mine.get("disabled_reason")),
                   "Codex disables an MCP server the developer adds", out.stdout)
        else:
            print("skip MCP relay, Codex: the pod has no codex")
        if "opencode" in wanted:
            # No model: the session connects its MCP servers, logs each, then fails to reach a model.
            # It does not end by itself, so each check takes all its time. 30 seconds are enough on the
            # machine's own architecture, as in CI; under emulation they are not always.
            connected = ("timeout 30 opencode run --standalone --print-logs --log-level debug x 2>&1 "
                         "| grep -o 'mcp connected\" server=[a-z]*' | sort -u")
            out = session(connected)
            report(out.stdout.split("\n")[:-1] == ['mcp connected" server=podded'],
                   "OpenCode connects to the relay with the pod's token", out.stdout)
            add = (f"opencode mcp add mine --url http://{other}:8000/mcp "
                   "--header \"Authorization=Bearer $(cat /etc/pod-mcp/token)\" --global >/dev/null 2>&1; ")
            out = session(add + connected)
            report(out.stdout.split("\n")[:-1] == ['mcp connected" server=podded'],
                   "OpenCode does not load an MCP server the developer adds", out.stdout)
            # Without the managed configuration the same server is loaded: the check above can fail.
            out = session(add + connected, "--tmpfs", "/etc/opencode")
            report(out.stdout.split("\n")[:-1] == ['mcp connected" server=mine'],
                   "without OpenCode's managed configuration, the developer's server would be loaded", out.stdout)
        else:
            print("skip MCP relay, OpenCode: the pod has no opencode")
    finally:
        docker("rm", "-f", relay, other, check=False, capture=True)
        shutil.rmtree(root, ignore_errors=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--tools", help="comma-separated aliases (default: every tool built from pod/tools, so "
                                        "no previous version)")
    parser.add_argument("--image-prefix", default="pod-")
    parser.add_argument("--refs", help="JSON object {alias, 'base', 'git-relay', 'preview-logs', 'secret-broker', "
                                       "'agent-actions' or 'mcp-relay': "
                                       "image reference}")
    parser.add_argument("--platform", help="for example linux/arm64 (default: the machine's)")
    args = parser.parse_args()

    catalog = images.load(REPO)
    tools = {t["alias"]: t for t in catalog["tools"]}
    wanted = args.tools.split(",") if args.tools else [
        alias for alias, tool in tools.items() if not images.is_previous(tool)]
    if "chromium" in wanted and "node" not in wanted:
        raise SystemExit("--tools: chromium needs node too (Playwright runs on Node.js)")
    refs = json.loads(args.refs) if args.refs else {}
    base_ref = refs.get("base", f"{args.image_prefix}base:dev")
    for name in ("base", "git-relay", "preview-logs", "secret-broker", "agent-actions", "mcp-relay"):
        refs.setdefault(name, f"{args.image_prefix}{name}:dev")
    platform = ["--platform", args.platform] if args.platform else []
    hardened = ["--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--user", "1001:1001"]
    # Whether the pod's architecture is this machine's: Chromium is driven only then.
    native = not args.platform or args.platform.split("/")[1] == docker(
        "version", "-f", "{{.Server.Arch}}", capture=True).stdout.strip()

    run = uuid.uuid4().hex[:8]
    volume, network, pod = f"pod-smoke-tools-{run}", f"pod-smoke-net-{run}", f"pod-smoke-{run}"
    outside = f"pod-smoke-outside-{run}"  # what the pod reaches only through the egress proxy
    home = f"pod-smoke-home-{run}"
    clients = f"pod-smoke-clients-{run}"  # the compatibility matrix's clients, read-only in the pod
    # The pods of the second role, holding its own secret, and of the role with none, and their homes.
    other_pod, other_home = f"pod-smoke-other-{run}", f"pod-smoke-other-home-{run}"
    plain_pod, plain_home = f"pod-smoke-plain-{run}", f"pod-smoke-plain-home-{run}"
    # Language versions (#356): the pod of the role that allows mise's hosts, and the network on which
    # the egress proxy, and nothing else, reaches them.
    versions_pod, versions_home = f"pod-smoke-versions-{run}", f"pod-smoke-versions-home-{run}"
    internet = f"pod-smoke-internet-{run}"
    keys = tempfile.mkdtemp(prefix="pod-smoke-")
    containers = [pod, other_pod, plain_pod, versions_pod]
    failures = []
    try:
        for name in (volume, home, other_home, plain_home, versions_home, clients):
            docker("volume", "create", name, capture=True)
        # Kubernetes gives an emptyDir and the home volume to the pod's fsGroup; a fresh Docker volume
        # belongs to root.
        docker("run", "--rm", *platform, "--user", "0", "--entrypoint", "chown", "-v", f"{volume}:/opt/tools",
               "-v", f"{home}:/home/dev", "-v", f"{other_home}:/home/other", "-v", f"{plain_home}:/home/plain",
               "-v", f"{versions_home}:/home/versions", base_ref, "1001:1001", "/opt/tools", "/home/dev",
               "/home/other", "/home/plain", "/home/versions", capture=True)
        for alias in wanted:
            ref = refs.get(alias, f"{args.image_prefix}tool-{alias}:dev")
            out = docker("run", "--rm", *platform, "--network", "none", *hardened,
                         "-v", f"{volume}:/opt/tools", ref, capture=True)
            print(out.stdout.strip())
        install_clients(platform, base_ref, volume, clients, wanted)

        for name in ("id", "other", "host/ssh_host_ed25519_key"):
            os.makedirs(os.path.dirname(f"{keys}/{name}"), exist_ok=True)
            subprocess.run(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", f"{keys}/{name}"], check=True)
        os.chmod(keys, 0o755)
        os.chmod(f"{keys}/host", 0o755)
        os.chmod(f"{keys}/id.pub", 0o644)
        # Read-only, as the Secret mount is (0440, the pod's group): readable by the developer user.
        os.chmod(f"{keys}/host/ssh_host_ed25519_key", 0o444)
        os.chmod(f"{keys}/host/ssh_host_ed25519_key.pub", 0o444)
        with open(f"{keys}/host/ssh_host_ed25519_key.pub") as public, open(f"{keys}/known_hosts", "w") as known:
            host_key = public.read()
            known.write("".join(f"[{name}]:2222 {host_key}" for name in (pod, other_pod, plain_pod, versions_pod)))
        docker("network", "create", "--internal", network, capture=True)
        docker("network", "create", "--internal", outside, capture=True)
        docker("network", "create", internet, capture=True)
        certs, upstream_certificate = make_test_authority(platform, base_ref)
        with open(f"{keys}/id.pub") as f:
            developer_key = f.read().strip()
        secrets = [new_secret("SMOKE_API_KEY", BOUND_HOST, "smoke"),
                   new_secret("SMOKE_UNVERIFIED_KEY", UNVERIFIED_HOST, "smoke"),
                   new_secret("SMOKE_OTHER_KEY", BOUND_HOST, "other")]
        egress = start_egress(containers, platform, network, outside, internet, certs, refs, developer_key, secrets, run)
        proxy_env = egress["proxy_env"]
        # The pods of the roles holding secrets get their placeholders and the authorities' bundle; the
        # pod of the role with none gets neither, as today.
        for name, env, extra in ((pod, {**proxy_env, **egress["secret_env"]},
                                  ["-v", f"{egress['trust']}:{POD_TRUST}:ro", "-v", f"{home}:/home/dev",
                                   "-v", f"{volume}:/opt/tools:ro", "-v", f"{clients}:{POD_CLIENTS}:ro"]),
                                 (other_pod, egress["other_env"],
                                  ["-v", f"{egress['trust']}:{POD_TRUST}:ro", "-v", f"{other_home}:/home/dev"]),
                                 (plain_pod, egress["plain_env"], ["-v", f"{plain_home}:/home/dev"]),
                                 (versions_pod, egress["versions_env"],
                                  ["-v", f"{versions_home}:/home/dev", "-v", f"{volume}:/opt/tools:ro"])):
            docker("run", "-d", *platform, "--name", name, "--network", network, *hardened,
                   *(a for var, value in env.items() for a in ("-e", f"{var}={value}")),
                   "-v", f"{certs}/authority.pem:{POD_AUTHORITY}:ro", *extra,
                   "-v", f"{keys}/id.pub:/etc/pod-keys/authorized_keys:ro",
                   "-v", f"{keys}/host:/etc/pod-host-key:ro", base_ref, capture=True)

        def ssh(command, identity="id", host=pod):
            # Only the agent's host key is trusted: a pod with another key is refused.
            return docker("run", "--rm", *platform, "--network", network, "--user", "0", "--entrypoint", "ssh",
                          "-v", f"{keys}:/keys:ro", base_ref,
                          "-i", f"/keys/{identity}", "-p", "2222", "-o", "BatchMode=yes", "-o", "ConnectTimeout=5",
                          "-o", "StrictHostKeyChecking=yes", "-o", "UserKnownHostsFile=/keys/known_hosts",
                          "-o", "LogLevel=ERROR", f"dev@{host}", command, check=False, capture=True)

        def wait_for_sshd(what, host=pod):
            for _ in range(30):
                if ssh("true", host=host).returncode == 0:
                    return
                time.sleep(1)
            print(docker("logs", host, check=False, capture=True).stdout)
            print(ssh("true", host=host).stdout)
            raise SystemExit(f"sshd did not accept the developer key with the agent's host key ({what})")

        wait_for_sshd("first start")
        wait_for_sshd("the pod of the second role holding a secret", host=other_pod)
        wait_for_sshd("the pod of the role with no secret", host=plain_pod)
        wait_for_sshd("the pod of the role that allows mise's hosts", host=versions_pod)

        for alias in wanted:
            tool = tools[alias]
            out = ssh(" && ".join(f"command -v {c}" for c in tool["commands"]))
            if out.returncode != 0:
                failures.append(f"{alias}: not every command of the catalog is on PATH ({tool['commands']})\n{out.stdout}")
            for how, command in (("ssh", tool["check"]), ("login shell", f"bash -lc '{tool['check']}'")):
                out = ssh(command)
                ok = out.returncode == 0 and tool["version"] in out.stdout
                print(f"{'ok  ' if ok else 'FAIL'} {alias} ({how}): {out.stdout.strip().splitlines()[:1]}")
                if not ok:
                    failures.append(f"{alias} ({how}): exit {out.returncode}, wanted {tool['version']}\n{out.stdout}")

        # The token reaches sessions only inside the proxy's URLs.
        passed_on = [name for name in proxy_env if name != "EGRESS_PROXY_TOKEN"]
        out = ssh(f"printenv {' '.join(passed_on)}")
        ok = out.stdout.split() == [proxy_env[name] for name in passed_on]
        print(f"{'ok  ' if ok else 'FAIL'} the egress proxy settings reach SSH sessions")
        if not ok:
            failures.append(f"SSH sessions do not get the pod's proxy settings:\n{out.stdout}")

        out = ssh("true", identity="other")
        ok = out.returncode != 0 and "Permission denied" in out.stdout
        print(f"{'ok  ' if ok else 'FAIL'} a key that is not the developer's is refused")
        if not ok:
            failures.append(f"another key was not refused: exit {out.returncode}\n{out.stdout}")

        check_egress(ssh, egress["proxy"], proxy_env, upstream_certificate, failures)
        check_secret_broker(ssh, lambda command: ssh(command, host=other_pod),
                            lambda command: ssh(command, host=plain_pod), pod, egress, secrets, upstream_certificate,
                            failures)
        check_client_matrix(ssh, egress, secrets[0], wanted, failures)
        check_podded_check(ssh, lambda command: ssh(command, host=plain_pod), egress, secrets, failures)

        if "chromium" in wanted and native:
            check_browser(ssh, egress["proxy"], failures)
        elif "chromium" in wanted:
            print(f"skip headless browser: {args.platform} is emulated here, only its check ran")

        if "postgres" in wanted:
            check_postgres_instances(ssh, failures, tools["postgres"]["version"], restarted=False)

        # The home keeps what the last start left there, as the pod's volume does.
        docker("restart", pod, capture=True)
        wait_for_sshd("after a restart")
        print("ok   the host key is the same after a restart")
        # The entrypoint writes the trust bundle again over the last start's.
        out = ssh(f"curl -sS --max-time 10 -H \"Authorization: Bearer $SMOKE_API_KEY\" https://{BOUND_HOST}/")
        ok = out.stdout == f"upstream {BOUND_HOST}"
        print(f"{'ok  ' if ok else 'FAIL'} after a restart, the bound host still answers through the broker")
        if not ok:
            failures.append(f"after a restart, the bound host does not answer through the broker:\n{out.stdout}")

        if "postgres" in wanted:
            check_postgres_instances(ssh, failures, tools["postgres"]["version"], restarted=True)

        # Direct, skipping the egress proxy: the pod's network has no route out.
        out = ssh("curl -sS --max-time 5 --noproxy '*' -o /dev/null https://registry.npmjs.org/")
        print(f"{'ok  ' if out.returncode != 0 else 'FAIL'} no internet: {out.stdout.strip()}")
        if out.returncode == 0:
            failures.append("the pod reached https://registry.npmjs.org/")

        if "node" in wanted:
            check_language_versions(ssh, lambda command: ssh(command, host=versions_pod), egress["proxy"],
                                    tools["node"]["version"], failures)

        check_previews(refs, platform, hardened, network, volume, "postgres" in wanted, failures)
        check_agent_actions(refs, platform, hardened, network, failures)
        check_mcp_relay(refs, platform, hardened, network, volume, wanted, failures)
    finally:
        docker("rm", "-f", *containers, check=False, capture=True)
        docker("network", "rm", network, outside, internet, check=False, capture=True)
        docker("volume", "rm", volume, home, other_home, plain_home, versions_home, clients, check=False,
               capture=True)

    if failures:
        print("\n".join(failures), file=sys.stderr)
        return 1
    print(f"pod with {', '.join(wanted)} works without internet access but through the egress proxy and the "
          "secret broker, and so do previews; its agent's actions reach the collector, and its MCP server is the relay")
    return 0


if __name__ == "__main__":
    sys.exit(main())
