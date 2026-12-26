#!/usr/bin/env python3
"""private-ai-agent: fetches settings from the dashboard and reports status (Contract 2).

Standard library only. Runs as root on the client's machine (systemd service `private-ai-agent`).

  private_ai_agent.py enroll    exchange an enrollment token for an agent key, store the key
  private_ai_agent.py run       poll for settings and send status reports until stopped
  private_ai_agent.py git-key add URL [--known-hosts FILE] < private-key
  private_ai_agent.py git-key generate URL [--replace]
                                workspace mode: keep a repository's deploy key for the git relay
  private_ai_agent.py git-key remove URL | list
  private_ai_agent.py tunnel set-token < token
                                workspace mode: keep the Cloudflare tunnel's token for previews
  private_ai_agent.py machine-key
                                workspace mode: print the machine key's fingerprint, to confirm it
                                in the dashboard (made if there is none yet, never replaced)
  private_ai_agent.py secret set KIND NAME --destination HOST [--destination HOST...] < value
  private_ai_agent.py secret remove KIND NAME | list
                                workspace mode: a secret set on the machine, never through the
                                dashboard, which wins over one entered there (provider_key gateway,
                                application_secret NAME with one --destination per bound host, or
                                mcp_token SERVER --pod POD --destination its host, for the MCP relay)
  private_ai_agent.py audit export --since YYYY-MM-DD [--until YYYY-MM-DD]
                                workspace mode: print the machine's audit log of those days (UTC,
                                both included) as JSON lines, in time order

The agent connects to the dashboard; the dashboard never connects to the machine. Neither the
enrollment token nor the agent key is ever printed or logged. See
docs/adr/0002-real-agent-and-installer-integration.md.
"""
import argparse
import base64
import datetime
import getpass
import hashlib
import hmac
import http.client
import ipaddress
import json
import logging
import os
import random
import re
import shutil
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path

import agent_actions
import audit_log
import blocked_hosts
import gateway
import git_access
import machine_key as machine_key_module
import machine_secrets
import mcp_relay
import pods
import previews as previews_module
import sealed_secrets
import secret_broker

AGENT_VERSION = "0.2.0"
POLL_MIN_SECONDS = 30
# Workspace mode: how long a repository's deploy key stays verified before the relay is asked again, and
# sooner for a host that could not be reached (#198). A key or repository change verifies at once.
VERIFY_EVERY_SECONDS = 3600
VERIFY_RETRY_SECONDS = 300
POLL_JITTER_SECONDS = 30
REVOKED_POLL_SECONDS = 600
# How often the model gateway's spending is read (#187): often enough for a dashboard that is looked
# at, rarely enough that the tunnel it needs is not opened on every poll.
USAGE_INTERVAL_SECONDS = 900
# When the provider key's test (#288) said nothing of the key (no answer, the provider limiting requests,
# or failing), how long before it is asked again. Its verdict on the key is asked once per key and address.
KEY_RETEST_SECONDS = 600
RETRY_MIN_SECONDS = 60
RETRY_MAX_SECONDS = 3600
INSTALL_TIMEOUT_SECONDS = 4 * 3600  # model downloads can be slow
SELFCHECK_TIMEOUT_SECONDS = 900
DOWNLOAD_TIMEOUT_SECONDS = 600
UNPACK_TIMEOUT_SECONDS = 300
# A release package is a few hundred kilobytes of scripts. The cap is three orders of magnitude
# above that: it only stops an endless body filling the machine's disk.
MAX_RELEASE_BYTES = 64 * 1024 * 1024
DOWNLOAD_CHUNK = 64 * 1024
MAX_CHECKS = 50
HTTP_TIMEOUT_SECONDS = 30
MAX_ERROR_MESSAGE = 200
OUTPUT_WINDOW = 8000      # the only part of the installer's output ever looked at
LOG_TAIL_LINES = 5
LOG_TAIL_CHARS = 400

log = logging.getLogger("private-ai-agent")


LOCAL_HOSTS = ("localhost", "127.0.0.1", "::1")


_SECRET_PATTERNS = [
    re.compile(r"\b(?:sk|agk|enr)[-_][A-Za-z0-9_-]+", re.I),
    re.compile(r"(?i)\bbearer\s+\S+"),
    re.compile(r"(?i)\b([\w.-]*(?:key|token|secret|password|passwd)[\w.-]*\s*[=:]\s*)\S+"),
    re.compile(r"[A-Za-z0-9+/_-]{24,}={0,2}"),  # any long opaque string
]

# First match wins. Each code has a fixed message, so nothing from the output is ever reported.
_INSTALL_FAILURES = [
    ("model_download_failed", "Model download failed.",
     re.compile(r"could not download model|ollama pull|pull model", re.I)),
    ("storage_problem", "Disk or storage problem.",
     re.compile(r"no space left|disk pressure|out of space|ephemeral-storage|read-only file system"
                r"|persistentvolume|\bpvc\b|insufficient storage", re.I)),
    ("key_setup_failed", "Gateway key setup failed.",
     re.compile(r"failed to (?:create|update|delete) the key|while checking a key|gateway not reachable"
                r"|gateway answered|unexpected answer from the gateway", re.I)),
    ("helm_upgrade_failed", "Helm or Kubernetes upgrade failed.",
     re.compile(r"helm|upgrade failed|did not become ready|k3s did not become ready|kubectl", re.I)),
]


def redact(text):
    for pattern in _SECRET_PATTERNS:
        text = pattern.sub(lambda m: (m.group(1) if m.lastindex else "") + "[redacted]", text)
    return text


def classify_install_failure(output):
    """(code, message) for a known installer failure, else the generic install_failed."""
    for code, message, pattern in _INSTALL_FAILURES:
        if pattern.search(output):
            return code, message
    return "install_failed", None


def safe_output_tail(output):
    """The last few lines of the installer's output, redacted and cut short: safe to log."""
    lines = [line.strip() for line in redact(output).splitlines() if line.strip()]
    return " | ".join(lines[-LOG_TAIL_LINES:])[-LOG_TAIL_CHARS:]


class _NoRedirects(urllib.request.HTTPRedirectHandler):
    """The key and token must only ever go to the configured dashboard."""

    def redirect_request(self, *args, **kwargs):
        return None


_opener = urllib.request.build_opener(_NoRedirects)


class EnrollmentError(Exception):
    """Enrollment failed. The message never contains the token."""


@dataclass
class Config:
    dashboard_url: str
    key_path: Path = Path("/etc/private-ai/agent.key")
    state_path: Path = Path("/var/lib/private-ai/agent-state.json")
    kubectl: str = "kubectl"
    namespace: str = "private-ai"
    etc_dir: Path = Path("/etc/private-ai")  # where the rendered files go
    installer_dir: Path = Path("/opt/private-ai/installer")  # holds install.sh and selfcheck.sh
    agent_version: str = AGENT_VERSION
    chart_version: str = "0.2.0"
    disk_path: str = "/var/lib"  # where k3s keeps the model volume: its free space is reported
    chat_port: int = 30080  # the chat app's node port (openWebui.nodePort in the chart)
    # What the installation runs (install.sh --mode): "chat" or "workspaces".
    mode: str = "chat"
    pods_namespace: str = "private-ai-pods"  # workspaces.namespace in the chart
    previews_namespace: str = previews_module.NAMESPACE  # workspaces.previews.namespace in the chart
    # The tool catalog (dashboard/lib/tool-catalog.data.json), copied next to the agent by install.sh.
    tool_catalog: Path = Path("/opt/private-ai/agent/tool-catalog.json")
    # For a test machine only: run tool images the catalog has not pinned to a digest yet.
    allow_unpinned_images: bool = False
    # The release package this machine was installed from (install.sh writes it into agent.env from
    # the package's VERSION file). Empty when it was installed from a checkout rather than a
    # release: the machine then runs something we cannot name, and any release differs from it.
    release_version: str = ""
    # Where releases are unpacked, one folder per version. The bootstrap script uses the same root,
    # so a release a person already fetched by hand is reused rather than downloaded again.
    release_root: Path = Path("/opt/private-ai/release")
    # Workspace mode: the machine's audit log (#154), the folder of its files (root only), how many days
    # they are kept (PRIVATE_AI_AUDIT_RETENTION_DAYS in agent.env), and where the kubelet keeps the
    # containers' logs it reads the proxy's and the relay's lines from.
    audit_dir: Path = Path(audit_log.DEFAULT_FOLDER)
    audit_retention_days: int = audit_log.DEFAULT_RETENTION_DAYS
    pod_logs: Path = Path(audit_log.POD_LOGS)

    def __post_init__(self):
        url = urllib.parse.urlparse(self.dashboard_url)
        if url.scheme != "https" and not (url.scheme == "http" and url.hostname in LOCAL_HOSTS):
            raise ValueError("the dashboard URL must use https")

    @classmethod
    def from_env(cls):
        env = os.environ
        url = env.get("PRIVATE_AI_DASHBOARD_URL")
        if not url:
            raise SystemExit("PRIVATE_AI_DASHBOARD_URL is not set")
        return cls(
            dashboard_url=url,
            key_path=Path(env.get("PRIVATE_AI_KEY_PATH", cls.key_path)),
            state_path=Path(env.get("PRIVATE_AI_STATE_PATH", cls.state_path)),
            etc_dir=Path(env.get("PRIVATE_AI_ETC", cls.etc_dir)),
            installer_dir=Path(env.get("PRIVATE_AI_INSTALLER_DIR", cls.installer_dir)),
            chart_version=env.get("PRIVATE_AI_CHART_VERSION", cls.chart_version),
            chat_port=_port(env.get("PRIVATE_AI_CHAT_PORT"), cls.chat_port),
            mode=_mode(env.get("PRIVATE_AI_MODE")),
            tool_catalog=Path(env.get("PRIVATE_AI_TOOL_CATALOG", cls.tool_catalog)),
            allow_unpinned_images=env.get("PRIVATE_AI_ALLOW_UNPINNED_IMAGES") == "1",
            release_version=env.get("PRIVATE_AI_RELEASE_VERSION", cls.release_version),
            release_root=Path(env.get("PRIVATE_AI_RELEASE_ROOT", cls.release_root)),
            audit_dir=Path(env.get("PRIVATE_AI_AUDIT_DIR", cls.audit_dir)),
            audit_retention_days=retention_days(env.get("PRIVATE_AI_AUDIT_RETENTION_DAYS")),
            pod_logs=Path(env.get("PRIVATE_AI_POD_LOGS", cls.pod_logs)),
        )


MODES = ("chat", "workspaces")


def _mode(text):
    """The installation's mode. Missing means chat (an agent.env from before modes); anything else
    stops the agent: guessing could apply chat settings to a workspace machine."""
    if text is None:
        return "chat"
    if text not in MODES:
        raise SystemExit(f"PRIVATE_AI_MODE must be one of {', '.join(MODES)}")
    return text


MAX_RETENTION_DAYS = 3650


def retention_days(text):
    """The audit log's retention in days: a whole number from 1 to 3650. Missing means the default; anything
    else stops the agent, rather than keep records about people longer, or shorter, than was asked."""
    if text is None or text == "":
        return audit_log.DEFAULT_RETENTION_DAYS
    if not re.fullmatch(r"[0-9]{1,4}", text) or not 1 <= int(text) <= MAX_RETENTION_DAYS:
        raise SystemExit(f"PRIVATE_AI_AUDIT_RETENTION_DAYS must be a number of days from 1 to {MAX_RETENTION_DAYS}")
    return int(text)


def _port(text, default):
    """`text` as a TCP port, or `default` when it is missing or not one."""
    try:
        port = int(text)
    except (TypeError, ValueError):
        return default
    return port if 1 <= port <= 65535 else default


def _request(cfg, method, path, body=None, key=None):
    """Returns (status, parsed JSON or None). Raises OSError when the dashboard is unreachable
    or answers garbage. Redirects are not followed: they come back as their own status."""
    headers = {"Content-Type": "application/json"}
    if key:
        headers["Authorization"] = f"Bearer {key}"
    data = json.dumps(body).encode() if body is not None else None
    request = urllib.request.Request(cfg.dashboard_url.rstrip("/") + path, data=data,
                                     headers=headers, method=method)
    try:
        with _opener.open(request, timeout=HTTP_TIMEOUT_SECONDS) as response:
            status, raw = response.status, response.read()
    except urllib.error.HTTPError as error:  # 3xx and 4xx/5xx arrive here
        status, raw = error.code, error.read()
        error.close()
    except http.client.HTTPException as error:  # e.g. a truncated answer
        raise OSError(error.__class__.__name__) from None
    try:
        return status, json.loads(raw) if raw else None
    except ValueError:
        return status, None


def _write_atomic(path, text, mode):
    """Write to a temporary file in the same directory, then rename over `path`."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, mode)
    try:
        with os.fdopen(fd, "w") as handle:
            handle.write(text)
            handle.flush()
            os.fsync(handle.fileno())
        os.chmod(tmp, mode)
        os.replace(tmp, path)
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise


def enroll(cfg, token):
    """Exchange an enrollment token for an agent key and store it, replacing any old key."""
    if not token.startswith("enr_"):
        raise EnrollmentError("the enrollment token must start with enr_")
    body = {"token": token, "agent_version": cfg.agent_version, "chart_version": cfg.chart_version}
    try:
        status, response = _request(cfg, "POST", "/api/agent/enroll", body)
    except OSError as error:
        raise EnrollmentError(f"could not reach the dashboard: {error.__class__.__name__}") from None
    if status == 401:
        raise EnrollmentError("the enrollment token is unknown, expired or already used")
    key = response.get("agent_key") if isinstance(response, dict) else None
    if status != 200 or not isinstance(key, str) or not key.startswith("agk_"):
        raise EnrollmentError(f"the dashboard answered {status} to the enrollment")
    _write_atomic(cfg.key_path, key, 0o600)
    # Which installation this machine now is: sealed secrets for another are refused (#287). A new
    # enrollment is a new installation, so it replaces the id kept before.
    installation = cfg.etc_dir / sealed_secrets.INSTALLATION_FILE
    installation_id = response.get("installation_id")
    if isinstance(installation_id, str) and sealed_secrets.INSTALLATION_PATTERN.fullmatch(installation_id):
        _write_atomic(installation, installation_id, 0o600)
    else:
        installation.unlink(missing_ok=True)  # the first list of secrets names it
    log.info("enrolled installation %s", installation_id)


# ------------------------------------------------- Contract 2: updating the machine (#179, ADR 9)
# A client chooses a release for their installation in the dashboard; the agent reads that choice on
# its next poll and installs it. The dashboard never connects here, and nothing applies on its own.
#
# The one rule that matters: the package is checked against the checksum the dashboard gave BEFORE
# anything in it is unpacked or run. The agent runs install.sh as root, and the agent is the only
# way into the machine, so a package that is not what we published must become a refused update and
# a failed status, never broken root code nobody can reach to fix.

# The same three patterns the dashboard validates with (lib/contracts/agent-api.ts). Checked again
# here because what they guard is a root install on the client's own machine.
RELEASE_VERSION_PATTERN = re.compile(r"\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?")
RELEASE_SHA256_PATTERN = re.compile(r"[0-9a-f]{64}")
# The path and query of RFC 3986, percent-encoding included: a release asset is served from behind a
# signed redirect (GitHub sends one to release-assets.githubusercontent.com with sp, sig and jwt in
# its query), and a pattern without a query refuses every one of them. What this guards is the scheme
# and the shape of the host, checked below; the package's checksum is what guards its content.
# One class for everything after the host: the characters RFC 3986 allows in a path or a query,
# percent-encoding included. The hyphen stays last, where it is a hyphen and not a range.
_URL_TAIL = r"[A-Za-z0-9._~%!$&'()*+,;:@/=?-]"
RELEASE_URL_PATTERN = re.compile(rf"https?://[A-Za-z0-9.-]+(?::[0-9]{{1,5}})?(?:/{_URL_TAIL}*)?")


class _SafeRedirects(urllib.request.HTTPRedirectHandler):
    """Release packages are published behind a redirect (a CDN), so redirects are followed, but
    only to an address this agent would have fetched from in the first place (see
    _release_url_allowed). The checksum would still catch a swapped file; this stops the request
    going somewhere it should not at all."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not _release_url_allowed(newurl):
            return None
        return super().redirect_request(req, fp, code, msg, headers, newurl)


_release_opener = urllib.request.build_opener(_SafeRedirects)


def _release_url_allowed(url):
    """Where this agent will fetch a release from: an https address, or http to this machine itself.

    The dashboard only ever sends https (its own schema allows nothing else). The loopback
    exception is the same one Config makes for the dashboard URL, and it is what lets the agent be
    tested, and run against a local mirror, without a certificate."""
    if RELEASE_URL_PATTERN.fullmatch(url) is None:
        return False
    parsed = urllib.parse.urlparse(url)
    return parsed.scheme == "https" or (parsed.scheme == "http" and parsed.hostname in LOCAL_HOSTS)


def valid_release(body):
    """The release answer as {version, sha256, url}, or None when it is not one. Strict: an unknown
    field means the answer is not what this agent understands, and nothing is installed."""
    if not isinstance(body, dict) or set(body) != {"version", "sha256", "url"}:
        return None
    version, sha256, url = body["version"], body["sha256"], body["url"]
    if not all(isinstance(value, str) for value in (version, sha256, url)):
        return None
    if RELEASE_VERSION_PATTERN.fullmatch(version) is None:
        return None
    if RELEASE_SHA256_PATTERN.fullmatch(sha256) is None:
        return None
    if not _release_url_allowed(url):
        return None
    return {"version": version, "sha256": sha256, "url": url}


class UpdateError(Exception):
    """An update could not be done. (code, message) is what the dashboard is told; both are ours."""

    def __init__(self, code, message):
        super().__init__(message)
        self.code = code
        self.message = message


def _declared_length(response):
    """The Content-Length the server promised, or None when it did not promise one."""
    try:
        return int(response.headers.get("Content-Length"))
    except (TypeError, ValueError):
        return None


def _why_download_failed(error):
    """The error's class, and the status when the server gave one. "HTTPError" alone sends whoever
    reads it hunting; "HTTPError 302" says the agent refused to follow a redirect, and "HTTPError
    404" that the release is not where the dashboard says. The status is the server's, never a
    message from it."""
    code = getattr(error, "code", None)
    return f"{error.__class__.__name__} {code}" if isinstance(code, int) else error.__class__.__name__


def download_release(url, expected_sha256, destination):
    """Fetch a release package to `destination` and check it against `expected_sha256`.

    Returns nothing; raises UpdateError. The file is deleted unless it matched, so what is left
    behind is always a package we published. Nothing in it is read, unpacked or run here.
    """
    digest = hashlib.sha256()
    size = 0
    try:
        with _release_opener.open(url, timeout=DOWNLOAD_TIMEOUT_SECONDS) as response, \
                open(destination, "wb") as out:
            declared = _declared_length(response)
            while True:
                chunk = response.read(DOWNLOAD_CHUNK)
                if not chunk:
                    break
                size += len(chunk)
                if size > MAX_RELEASE_BYTES:
                    raise UpdateError("update_download_failed",
                                      "The release download is larger than a release can be.")
                digest.update(chunk)
                out.write(chunk)
            # A connection cut half way through gives a short read, not an error, so the length
            # the server promised is checked too. The checksum would refuse the prefix anyway;
            # this says why, and keeps "verified" a property of the download, not a side effect.
            if declared is not None and size != declared:
                raise UpdateError("update_download_failed",
                                  "The release download stopped before the end.")
    except UpdateError:
        destination.unlink(missing_ok=True)
        raise
    except (OSError, urllib.error.URLError, http.client.HTTPException) as error:
        destination.unlink(missing_ok=True)
        raise UpdateError("update_download_failed",
                          f"Could not download the release: {_why_download_failed(error)}.") from None
    if not hmac.compare_digest(digest.hexdigest(), expected_sha256):
        destination.unlink(missing_ok=True)
        raise UpdateError("update_checksum_mismatch",
                          "The release download does not match its checksum. Nothing was installed.")


def unpack_release(archive, release_dir, tar="tar"):
    """Unpack a verified package into `release_dir`, which must not exist yet.

    The package has one top-level folder, private-ai-<version>/; it is dropped so installer/ and
    agent/ sit side by side, the layout install.sh expects. Only a complete folder ever gets the
    final name, so the folder existing means "verified and complete" - the same rule the bootstrap
    script follows, and what lets an interrupted update be retried safely.
    """
    staging = release_dir.with_name("." + release_dir.name + ".unpacking")
    shutil.rmtree(staging, ignore_errors=True)
    try:
        staging.mkdir(parents=True)
        result = subprocess.run([tar, "-xzf", str(archive), "--strip-components=1", "-C", str(staging)],
                                stdin=subprocess.DEVNULL, capture_output=True,
                                timeout=UNPACK_TIMEOUT_SECONDS)
        if result.returncode != 0:
            raise UpdateError("update_package_invalid", "The release download could not be unpacked.")
        if not ((staging / "installer" / "install.sh").is_file()
                and (staging / "agent" / "private_ai_agent.py").is_file()):
            raise UpdateError("update_package_invalid", "The release download is not a release.")
        os.replace(staging, release_dir)
    except UpdateError:
        shutil.rmtree(staging, ignore_errors=True)
        raise
    except (OSError, subprocess.TimeoutExpired) as error:
        shutil.rmtree(staging, ignore_errors=True)
        raise UpdateError("update_unpack_failed",
                          f"Could not unpack the release: {error.__class__.__name__}.") from None


# ------------------------------------------------- Contract 1: settings, validation, rendering
# This is the agent's own copy of the rules in dashboard/lib/contracts/settings.ts and of the
# renderers in dashboard/lib/render/. The shared fixtures in contract/ keep the copies identical.

RESERVED_GROUP_ALIAS = "webui"
ALIAS_PATTERN = re.compile(r"[a-z0-9][a-z0-9.-]{0,39}")
# Workspace mode. A repository is what the developer clones over https://; the git relay reaches it
# with its deploy key (ADR 8). No credentials, query or fragment in the URL, and no "." or ".." path
# segment.
REPO_URL_PATTERN = re.compile(
    r"(?=.{1,200}$)https://[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+"
    r"(?::[0-9]{1,5})?(?!.*/\.\.?(?:/|$))(?:/[A-Za-z0-9._~-]+)+/?")
# An egress host is an exact, lowercase hostname: no wildcard, port or scheme (the proxy matches it
# whole), at least one dot, and a last label starting with a letter, so never an IP address. An
# application secret's bound hosts follow the same rule, also when set on the machine.
HOSTNAME_PATTERN = sealed_secrets.HOSTNAME_PATTERN
# A mount is a folder inside the pod, always under /data/, so it can never cover the pod's own
# files (/etc, /home). No "." or ".." segment.
MOUNT_PATH_PATTERN = re.compile(r"(?=.{1,200}$)/data(?!.*/\.\.?(?:/|$))(?:/[A-Za-z0-9._-]+)+")
# A pod id becomes part of Kubernetes names (a Service name allows no dot) and labels.
POD_ID_PATTERN = re.compile(r"[a-z](?:[a-z0-9-]{0,38}[a-z0-9])?")
# A display name: 1 to 100 characters, no control character (C0, C1) or line separator, no space at
# either end.
OWNER_PATTERN = re.compile(
    r"(?=.{1,100}$)[^ \x00-\x1f\x7f-\x9f\u2028\u2029](?:[^\x00-\x1f\x7f-\x9f\u2028\u2029]*[^ \x00-\x1f\x7f-\x9f\u2028\u2029])?")
# One OpenSSH public key line: type, base64 data, optional comment in printable ASCII. No options
# (command=..., from=...) since the line goes into authorized_keys as is. The security-key types are
# written sk-(?:...) so the release's secret scan does not take them for an API key.
DEVELOPER_KEY_PATTERN = re.compile(
    r"(?=.{1,2000}$)(?:ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(?:256|384|521)"
    r"|sk-(?:ssh-ed25519|ecdsa-sha2-nistp256)@openssh\.com) [A-Za-z0-9+/]+={0,2}(?: [!-~][ -~]{0,99})?")
MAX_DEVELOPER_KEYS = 10
# The model gateway's provider (#186, ADR 11): where the open model is served. An https:// address
# with no credentials, query or fragment, no "." or ".." segment and no trailing slash, so the
# gateway uses it exactly as written. The provider key is never in the settings: it comes on its
# own, sealed to the machine key (Contract 2, `GET /api/agent/secrets`, #287).
GATEWAY_BASE_URL_PATTERN = re.compile(
    r"(?=.{1,200}$)https://[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+"
    r"(?::[0-9]{1,5})?(?!.*/\.\.?(?:/|$))(?:/[A-Za-z0-9._~-]+)*")


def destination_of(base_url):
    """The host of a gateway's validated baseUrl, without its port: where its provider key may go,
    as the browser sealed it (the envelope's `destination`, #287)."""
    return re.match(r"https://([^/:]+)", base_url).group(1)


# A model as the provider names it ("Qwen/Qwen3-Coder-480B-A35B-Instruct"). It goes into the
# gateway's configuration as is, so no space and nothing that could end the line.
PROVIDER_MODEL_PATTERN = re.compile(r"(?=.{1,200}$)[A-Za-z0-9][A-Za-z0-9._/:-]*")
MAX_BUDGET_USD = 100000  # Contract 1's limit on a role's budget
BUDGET_PERIODS = tuple(gateway.BUDGET_PERIODS)
# Previews of pull requests (#234): Contract 1's limits on the settings' `previews`.
MAX_PREVIEWS_RUNNING, MAX_PREVIEW_TTL_DAYS, MAX_PREVIEW_REPOS = 20, 30, 50
MAX_PREVIEW_DOMAIN_LENGTH = 200
# A preview's id, made by the dashboard. Its proxy and relay identity is pv.<id>, with a dot no pod
# id can have, so a preview is never mistaken for a pod.
PREVIEW_ID_PATTERN = re.compile(r"pv[a-z0-9]{10}")
COMMIT_SHA_PATTERN = re.compile(r"[0-9a-f]{40}")
MAX_PREVIEW_NUMBER = 1_000_000_000  # pull request numbers and generations
# A role's memory limit (#225): a Kubernetes quantity in a restricted form, a whole number of Mi or
# Gi, between 1Gi and 64Gi so a typo cannot ask for the machine.
MEMORY_PATTERN = re.compile(r"([1-9][0-9]{0,5})(Mi|Gi)")
MIN_MEMORY_MI, MAX_MEMORY_MI = 1024, 64 * 1024


def _memory_in_mi(memory):
    """A memory quantity in mebibytes, or None when it is not in the restricted form."""
    match = MEMORY_PATTERN.fullmatch(memory) if isinstance(memory, str) else None
    return int(match[1]) * (1024 if match[2] == "Gi" else 1) if match else None
MAX_GATEWAY_MODELS = 20
# Application secrets (ADR 17 §6): only their public part is in the settings, never a value. The
# name is the environment variable the pods get, the placeholder what that variable holds (§5).
APPLICATION_SECRET_NAME_PATTERN = sealed_secrets.APPLICATION_SECRET_NAME_PATTERN
PLACEHOLDER_PATTERN = re.compile(r"podded_placeholder_[a-z2-7]{32}")
# A secret never replaces a variable Podded sets in pods, compared ignoring case (contract/README.md):
# the egress proxy's (ADR 6), the trust bundle's (ADR 17 §3), the git relay's and the model gateway's,
# those pod/base/entrypoint.sh gives SSH sessions, and the shell's own. PODDED_ is kept for Podded.
RESERVED_SECRET_NAMES = frozenset((
    "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "NODE_USE_ENV_PROXY", "EGRESS_PROXY_TOKEN",
    "SSL_CERT_FILE", "NODE_EXTRA_CA_CERTS", "REQUESTS_CA_BUNDLE", "PIP_CERT", "GIT_SSL_CAINFO", "CURL_CA_BUNDLE",
    "GIT_RELAY_TOKEN", "CODEX_HOME", "OPENCODE_CONFIG", "OPENCODE_DISABLE_MODELS_FETCH",
    "DISABLE_AUTOUPDATER", "OPENCODE_DISABLE_AUTOUPDATE", "GOTOOLCHAIN", "NPM_CONFIG_PREFIX", "MISE_AUTO_INSTALL",
    "PATH", "HOME", "USER", "SHELL", "TERM"))
RESERVED_SECRET_PREFIX = "PODDED_"
MAX_BOUND_HOSTS = sealed_secrets.MAX_BOUND_HOSTS
MAX_APPLICATION_SECRETS = 50
OLLAMA_NAME_PATTERN = re.compile(r"(?!.*(?:\.\.|//))[A-Za-z0-9](?:[A-Za-z0-9._:/@-]{0,98}[A-Za-z0-9])?")


class SettingsError(Exception):
    """The settings break a Contract 1 rule. The message says which."""


def _check(condition, message):
    if not condition:
        raise SettingsError(message)


def _shape(value, keys, what):
    _check(isinstance(value, dict) and set(value) == set(keys), f"{what} must have exactly {sorted(keys)}")
    return value


def _text(value, pattern, what):
    _check(isinstance(value, str) and pattern.fullmatch(value) is not None, f"invalid {what}")
    return value


def validate_settings(settings):
    """Raise SettingsError unless `settings` follows Contract 1 (strict: no unknown fields)."""
    _shape(settings, ("models", "groups"), "settings")
    models = _shape(settings["models"], ("chat", "embedding"), "models")
    chat, groups = models["chat"], settings["groups"]
    _check(isinstance(chat, list) and chat, "add at least one chat model")
    _check(isinstance(groups, list) and groups, "add at least one group")

    model_aliases = set()
    for model in [*chat, models["embedding"]]:
        _shape(model, ("alias", "ollama"), "a model")
        alias = _text(model["alias"], ALIAS_PATTERN, "model alias")
        _text(model["ollama"], OLLAMA_NAME_PATTERN, "Ollama model name")
        _check(alias not in model_aliases, f"the model alias {alias!r} is used more than once")
        model_aliases.add(alias)

    group_aliases = set()
    for group in groups:
        _shape(group, ("alias", "models"), "a group")
        alias = _text(group["alias"], ALIAS_PATTERN, "group alias")
        _check(alias != RESERVED_GROUP_ALIAS, f"the group alias {alias!r} is reserved")
        _check(alias not in group_aliases, f"the group alias {alias!r} is used more than once")
        group_aliases.add(alias)
        members = group["models"]
        _check(isinstance(members, list) and members, f"the group {alias!r} has no models")
        _check(all(isinstance(m, str) for m in members), f"the group {alias!r} has an invalid model")
        _check(all(m in model_aliases for m in members), f"the group {alias!r} names a model that does not exist")
        _check(len(set(members)) == len(members), f"the group {alias!r} lists a model twice")


# ------------------------------------------- Contract 1, workspace mode: roles and pods
# The agent's copy of dashboard/lib/contracts/workspace.ts. The fixtures in contract/workspace/
# keep the two identical; the rules are written down in contract/README.md.


def _fields(value, required, optional, what):
    """`value` is an object with every key of `required`, some of `optional`, and nothing else."""
    _check(isinstance(value, dict), f"{what} must be an object")
    keys = set(value)
    _check(set(required) <= keys <= set(required) | set(optional),
           f"{what} must have {sorted(required)} and may have {sorted(optional)}")
    return value


def _list(value, what):
    _check(isinstance(value, list), f"{what} must be a list")
    return value


def _choice(value, choices, what):
    _check(value in choices, f"{what} must be one of {list(choices)}")
    return value


def _distinct(values, what):
    """`values` (text) holds no entry twice."""
    _check(len(set(values)) == len(values), f"{what} has an entry listed twice")


def _unique_texts(values, pattern, what):
    """A list of names that each match `pattern`, none listed twice."""
    for value in _list(values, what):
        _text(value, pattern, what)
    _distinct(values, what)
    return values


def _whole(value, low, high, what):
    """`value` is a whole number from `low` to `high` (JSON's true is not one)."""
    _check(isinstance(value, int) and not isinstance(value, bool) and low <= value <= high,
           f"{what} must be a whole number from {low} to {high}")
    return value


def _key_without_comment(key):
    """The type and data of a developer key: the same key with another comment is the same key."""
    return " ".join(key.split(" ")[:2])


def validate_workspace_settings(settings):
    """Raise SettingsError unless `settings` are valid workspace settings (strict: no unknown fields)."""
    _fields(settings, ("roles", "pods"), ("gateway", "previews", "applicationSecrets"), "settings")
    roles = _list(settings["roles"], "roles")
    _check(roles, "add at least one role")
    role_aliases = set()
    for role in roles:
        _fields(role, ("alias", "repos", "tools", "egressHosts", "mounts"), ("runtime", "allowedModels", "budget", "resources", "mcpServers", "mcpTools"), "a role")
        alias = _text(role["alias"], ALIAS_PATTERN, "role alias")
        _check(alias not in role_aliases, f"the role alias {alias!r} is used more than once")
        role_aliases.add(alias)
        for repo in _list(role["repos"], "repos"):
            _fields(repo, ("url", "access"), (), "a repository")
            _text(repo["url"], REPO_URL_PATTERN, "repository URL (use https://host/path)")
            _choice(repo["access"], ("read", "write"), "a repository's access")
        _distinct([repo["url"] for repo in role["repos"]], f"the repositories of role {alias!r}")
        for mount in _list(role["mounts"], "mounts"):
            _fields(mount, ("path", "access"), (), "a mount")
            _text(mount["path"], MOUNT_PATH_PATTERN, "mount path (use a folder under /data/)")
            _choice(mount["access"], ("read-only", "read-write"), "a mount's access")
        _distinct([mount["path"] for mount in role["mounts"]], f"the mounts of role {alias!r}")
        _unique_texts(role["egressHosts"], HOSTNAME_PATTERN, f"the egress hosts of role {alias!r}")
        _unique_texts(role["tools"], ALIAS_PATTERN, f"the tools of role {alias!r}")
        _unique_texts(role.get("allowedModels", []), ALIAS_PATTERN, f"the allowed models of role {alias!r}")
        _choice(role.get("runtime", "standard"), ("standard", "gvisor"), "a role's runtime")
        # The MCP servers the role's pods reach through the MCP relay (#347, ADR 20): names of the tool
        # catalog's, which is not checked here, as for the tools. Never an address or a token.
        _unique_texts(role.get("mcpServers", []), mcp_relay.SERVER_NAME_PATTERN, f"the MCP servers of role {alias!r}")
        # Which of each server's tools the role's pods may use (#348, ADR 21): the ones in `except` are the
        # opposite of `default`. Only for a server the role names.
        tool_rules = role.get("mcpTools", {})
        _check(isinstance(tool_rules, dict), f"the MCP tools of role {alias!r} must be an object")
        for server, rule in tool_rules.items():
            _check(server in role.get("mcpServers", []),
                   f"the MCP tools of role {alias!r} name {server!r}, which is not one of its MCP servers")
            _fields(rule, ("default",), ("except",), f"the MCP tools of role {alias!r} for {server!r}")
            _choice(rule["default"], ("allow", "block"), "an MCP server's default for its tools")
            excepted = _unique_texts(rule.get("except", []), mcp_relay.TOOL_NAME_PATTERN,
                                     f"the MCP tools of role {alias!r} for {server!r}")
            _check(len(excepted) <= mcp_relay.MAX_TOOL_EXCEPTIONS,
                   f"the MCP tools of role {alias!r} for {server!r} list more than {mcp_relay.MAX_TOOL_EXCEPTIONS}")
        if "budget" in role:
            budget = _fields(role["budget"], ("usd", "period"), (), f"the budget of role {alias!r}")
            usd = budget["usd"]
            _check(isinstance(usd, (int, float)) and not isinstance(usd, bool)
                   and 0 < usd <= MAX_BUDGET_USD and abs(usd * 100 - round(usd * 100)) < 1e-6,
                   f"the budget of role {alias!r} must be more than 0 and at most {MAX_BUDGET_USD} dollars, in whole cents")
            _choice(budget["period"], BUDGET_PERIODS, f"the budget period of role {alias!r}")
        if "resources" in role:
            resources = _fields(role["resources"], ("memory",), (), f"the resources of role {alias!r}")
            memory = _memory_in_mi(resources["memory"])
            _check(memory is not None and MIN_MEMORY_MI <= memory <= MAX_MEMORY_MI,
                   f"the memory of role {alias!r} must be a whole number of Mi or Gi, "
                   f"from {MIN_MEMORY_MI // 1024}Gi to {MAX_MEMORY_MI // 1024}Gi")

    pod_ids = set()
    for pod in _list(settings["pods"], "pods"):
        _fields(pod, ("id", "role", "owner", "developerKeys", "state"), ("tools",), "a pod")
        pod_id = _text(pod["id"], POD_ID_PATTERN, "pod id")
        _check(pod_id not in pod_ids, f"the pod id {pod_id!r} is used more than once")
        pod_ids.add(pod_id)
        _check(isinstance(pod["role"], str) and pod["role"] in role_aliases,
               f"the pod {pod_id!r} names a role that does not exist")
        _text(pod["owner"], OWNER_PATTERN, "pod owner")
        keys = _list(pod["developerKeys"], "developer keys")
        _check(1 <= len(keys) <= MAX_DEVELOPER_KEYS, f"the pod {pod_id!r} needs 1 to {MAX_DEVELOPER_KEYS} developer keys")
        for key in keys:
            _text(key, DEVELOPER_KEY_PATTERN, "developer key (paste one OpenSSH public key line)")
        _distinct([_key_without_comment(key) for key in keys], f"the developer keys of pod {pod_id!r}")
        _unique_texts(pod.get("tools", []), ALIAS_PATTERN, f"the tools of pod {pod_id!r}")
        _choice(pod["state"], ("running", "stopped"), "a pod's state")

    if "gateway" in settings:
        gateway = _fields(settings["gateway"], ("baseUrl", "models"), (), "the gateway")
        _text(gateway["baseUrl"], GATEWAY_BASE_URL_PATTERN,
              "gateway address (use the provider's https:// address)")
        models = _list(gateway["models"], "the gateway's models")
        _check(1 <= len(models) <= MAX_GATEWAY_MODELS,
               f"the gateway needs 1 to {MAX_GATEWAY_MODELS} models")
        for model in models:
            _fields(model, ("alias", "model"), (), "a gateway model")
            _text(model["alias"], ALIAS_PATTERN, "gateway model name")
            _text(model["model"], PROVIDER_MODEL_PATTERN,
                  "model as the provider names it")
        _distinct([model["alias"] for model in models], "the gateway's models")
        offered = {model["alias"] for model in models}
        for role in roles:
            for allowed in role.get("allowedModels", []):
                _check(allowed in offered,
                       f"role {role['alias']!r} allows the model {allowed!r}, which the gateway does not offer")

    if "previews" in settings:
        previews = _fields(settings["previews"], ("domain", "maxRunning", "ttlDays", "repos"), (), "the previews")
        domain = _text(previews["domain"], HOSTNAME_PATTERN, "previews domain (use a hostname such as acme-previews.com)")
        _check(len(domain) <= MAX_PREVIEW_DOMAIN_LENGTH,
               f"the previews domain must be at most {MAX_PREVIEW_DOMAIN_LENGTH} characters")
        _whole(previews["maxRunning"], 1, MAX_PREVIEWS_RUNNING, "the previews' maxRunning")
        _whole(previews["ttlDays"], 1, MAX_PREVIEW_TTL_DAYS, "the previews' ttlDays")
        repos = _list(previews["repos"], "the previews' repositories")
        _check(len(repos) <= MAX_PREVIEW_REPOS, f"the previews list more than {MAX_PREVIEW_REPOS} repositories")
        role_repos = {role["alias"]: {repo["url"] for repo in role["repos"]} for role in roles}
        for repo in repos:
            _fields(repo, ("url", "role"), (), "a previews repository")
            url = _text(repo["url"], REPO_URL_PATTERN, "previews repository URL")
            _check(isinstance(repo["role"], str) and repo["role"] in role_repos,
                   f"the previews of {url} name a role that does not exist")
            # A preview clones through the git relay, which serves a role's own repositories only.
            _check(url in role_repos[repo["role"]], f"the role {repo['role']!r} does not have {url}")
        _distinct([repo["url"] for repo in repos], "the previews' repositories")

    secrets = _list(settings.get("applicationSecrets", []), "the application secrets")
    _check(len(secrets) <= MAX_APPLICATION_SECRETS, f"at most {MAX_APPLICATION_SECRETS} application secrets")
    role_hosts = {role["alias"]: set(role["egressHosts"]) for role in roles}
    for secret in secrets:
        _fields(secret, ("name", "placeholder", "boundHosts", "roles"), (), "an application secret")
        name = _text(secret["name"], APPLICATION_SECRET_NAME_PATTERN,
                     "application secret name (use the environment variable's name, such as STRIPE_KEY)")
        _check(name.upper() not in RESERVED_SECRET_NAMES, f"Podded sets {name} in pods itself: name the application secret otherwise")
        _check(not name.upper().startswith(RESERVED_SECRET_PREFIX),
               f"names starting with {RESERVED_SECRET_PREFIX} are Podded's: name the application secret {name} otherwise")
        _text(secret["placeholder"], PLACEHOLDER_PATTERN, f"placeholder of the application secret {name}")
        hosts = _unique_texts(secret["boundHosts"], HOSTNAME_PATTERN, f"the bound hosts of {name}")
        _check(1 <= len(hosts) <= MAX_BOUND_HOSTS, f"the application secret {name} needs 1 to {MAX_BOUND_HOSTS} bound hosts")
        for role in _unique_texts(secret["roles"], ALIAS_PATTERN, f"the roles of the application secret {name}"):
            _check(role in role_hosts, f"the application secret {name} names a role that does not exist")
            # Binding a secret never widens what a role may reach (ADR 17 §6).
            missing = [host for host in hosts if host not in role_hosts[role]]
            _check(not missing, f"the role {role!r} receives {name} but does not allow {', '.join(missing)}")
    # Two variables whose names differ only in case would be confusing in a pod: one of them is a mistake.
    _distinct([secret["name"].upper() for secret in secrets], "the application secrets' names (case does not count)")
    _distinct([secret["placeholder"] for secret in secrets], "the application secrets' placeholders")


# ------------------------------------------- Contract 2: GET /api/agent/previews (#234)


def valid_previews(body):
    """The wanted previews as a list of {id, repo, pr, sha, generation, hostname}, or None when the
    answer is not one. Strict: an unknown field means the answer is not understood. None is never
    "no preview": unknown is not none, and only a valid empty list removes the running ones."""
    if not isinstance(body, dict) or set(body) != {"previews"}:
        return None
    previews = body["previews"]
    try:
        _list(previews, "the previews")
        _check(len(previews) <= MAX_PREVIEWS_RUNNING, f"at most {MAX_PREVIEWS_RUNNING} previews")
        for preview in previews:
            _fields(preview, ("id", "repo", "pr", "sha", "generation", "hostname"), (), "a preview")
            _text(preview["id"], PREVIEW_ID_PATTERN, "preview id")
            _text(preview["repo"], REPO_URL_PATTERN, "preview repository")
            _whole(preview["pr"], 1, MAX_PREVIEW_NUMBER, "a preview's pull request")
            _text(preview["sha"], COMMIT_SHA_PATTERN, "preview commit")
            _whole(preview["generation"], 1, MAX_PREVIEW_NUMBER, "a preview's generation")
            _text(preview["hostname"], HOSTNAME_PATTERN, "preview hostname")
        _distinct([preview["id"] for preview in previews], "the previews")
        _distinct([preview["hostname"] for preview in previews], "the previews' hostnames")
    except SettingsError:
        return None
    return previews


# ------------------------------------------- Workspace mode: the egress proxy (#148, ADR 6)
# Pods reach the internet only through the egress proxy (Squid, installer/chart/files/egress-proxy/),
# by hostname. Each pod proves who it is with its own credentials: its id and a token. The proxy
# lets a pod reach its role's hosts and nothing else, and logs every connection under the pod's id.

EGRESS_NAMESPACE = "private-ai-egress"  # workspaces.egressProxy.namespace in the chart
EGRESS_PROXY_PORT = 3128


def _pod_egress_policy(pod_id, pods_namespace, with_gateway=False):
    """The pod may send name lookups and connections to the proxy, nothing else. Added to the
    namespace's default deny (installer/chart/templates/lockdown.yaml), never loosening it.

    With a gateway (ADR 11) the pod may also reach it. The provider itself stays out of reach: the
    gateway is what talks to it."""
    def to(namespace, labels):
        return [{"namespaceSelector": {"matchLabels": {"kubernetes.io/metadata.name": namespace}},
                 "podSelector": {"matchLabels": labels}}]
    return {
        "apiVersion": "networking.k8s.io/v1", "kind": "NetworkPolicy",
        # The labels pods.py puts on everything of a pod: the selector must match the pod it is
        # written for, and the agent deletes this policy with the pod, by label.
        "metadata": {"name": f"pod-{pod_id}-egress", "namespace": pods_namespace,
                     "labels": {pods.MANAGED_BY_LABEL: pods.MANAGED_BY, pods.POD_ID_LABEL: pod_id}},
        "spec": {
            "podSelector": {"matchLabels": {pods.POD_ID_LABEL: pod_id}},
            "policyTypes": ["Egress"],
            "egress": [
                {"to": to("kube-system", {"k8s-app": "kube-dns"}),
                 "ports": [{"protocol": "UDP", "port": 53}, {"protocol": "TCP", "port": 53}]},
                {"to": to(EGRESS_NAMESPACE, {"app": "egress-proxy"}),
                 "ports": [{"protocol": "TCP", "port": EGRESS_PROXY_PORT}]},
                *([{"to": to(gateway.GATEWAY_NAMESPACE, dict(gateway.GATEWAY_LABELS)),
                    "ports": [{"protocol": "TCP", "port": gateway.GATEWAY_PORT}]}]
                  if with_gateway else []),
            ],
        },
    }


def _role_file(alias, pod_ids, hosts, routed=(), bound=()):
    """The Squid lines for one role: which pods have it, and the hosts they may reach. Its pods in
    `routed` go to the secret broker for the `bound` hosts (ADR 17 §2)."""
    lines = [f"# Role {alias}: generated by the agent, do not edit."]
    if not pod_ids:  # Squid refuses a proxy_auth list with no name
        return "\n".join([*lines, "# No pod has this role."]) + "\n"
    if not hosts:  # an http_access line naming an ACL never defined stops Squid
        return "\n".join([*lines, "# This role allows no host."]) + "\n"
    lines += [f"acl role_{alias}_pods proxy_auth {' '.join(pod_ids)}"]
    # -n: an IP address is never looked up to find a name that would match.
    lines += [f"acl role_{alias}_hosts dstdomain -n {host}" for host in hosts]
    lines += [f"http_access allow role_{alias}_pods role_{alias}_hosts"]
    if routed and bound:
        lines += secret_broker.route_lines(alias, routed, bound)
    return "\n".join(lines) + "\n"


def egress_proxy_env(pod_id, secret=None):
    """The environment of the pod's container: the proxy URL carries the pod's id and its token,
    read from the pod's Secret (`secret`, for a preview: its id is pv.<id>). The base image passes
    these on to SSH sessions."""
    url = (f"http://{pod_id}:$(EGRESS_PROXY_TOKEN)"
           f"@egress-proxy.{EGRESS_NAMESPACE}.svc.cluster.local:{EGRESS_PROXY_PORT}")
    # First, so Kubernetes expands $(EGRESS_PROXY_TOKEN) in the variables after it.
    env = [{"name": "EGRESS_PROXY_TOKEN",
            "valueFrom": {"secretKeyRef": {"name": secret or f"pod-{pod_id}-proxy", "key": "token"}}}]
    env += [{"name": name, "value": url} for name in ("HTTPS_PROXY", "HTTP_PROXY", "https_proxy", "http_proxy")]
    env += [{"name": name, "value": "localhost,127.0.0.1"} for name in ("NO_PROXY", "no_proxy")]
    # Node's built-in fetch ignores the proxy variables without it (spike #144).
    env += [{"name": "NODE_USE_ENV_PROXY", "value": "1"}]
    return env


def _pod_token(proxy_key, pod_id):
    """The pod's proxy password. Derived from the agent's proxy key, so it stays the same each time
    the settings are applied (a running pod keeps the environment it started with) and changes for
    every pod when the key changes."""
    return hmac.new(proxy_key, f"egress-proxy:{pod_id}".encode(), hashlib.sha256).hexdigest()


def render_egress(settings, proxy_key, pods_namespace="private-ai-pods", previews=(), routes=None):
    """The Kubernetes objects of the egress proxy for valid workspace `settings`: in the proxy's
    namespace, one Squid file per role and the pods' token hashes; per pod, its token.

    `previews` [(preview id, role alias)] are the previews the agent runs (#237): each is a user of
    its role's file under its identity (pv.<the id's 10 characters>, previews.identity), with its own
    token. Their Secret and policy are made with the rest of
    the preview (agent/previews.py), in its own namespace.

    `routes` {role alias: bound hosts} (secret_broker.Plan.routes, ADR 17 §2) sends those hosts of the
    role's pods, never its previews, to the secret broker."""
    users = [(pod["id"], pod["role"]) for pod in settings["pods"]]
    users += [(previews_module.identity(preview_id), role) for preview_id, role in previews]
    role_files = {}
    for role in settings["roles"]:
        alias = role["alias"]
        pod_ids = [user for user, of in users if of == alias]
        role_files[f"{alias}.conf"] = _role_file(
            alias, pod_ids, role["egressHosts"], [pod["id"] for pod in settings["pods"] if pod["role"] == alias],
            (routes or {}).get(alias, ()))
    every_token = {user: _pod_token(proxy_key, user) for user, _ in users}
    tokens = {pod["id"]: every_token[pod["id"]] for pod in settings["pods"]}
    objects = [{
        "apiVersion": "v1", "kind": "ConfigMap",
        "metadata": {"name": "egress-proxy-roles", "namespace": EGRESS_NAMESPACE,
                     "labels": {pods.MANAGED_BY_LABEL: pods.MANAGED_BY}},
        "data": role_files,
    }, {
        "apiVersion": "v1", "kind": "Secret",
        "metadata": {"name": "egress-proxy-tokens", "namespace": EGRESS_NAMESPACE,
                     "labels": {pods.MANAGED_BY_LABEL: pods.MANAGED_BY}},
        # Only hashes: the proxy can check a token but not use one.
        "stringData": {"tokens": "".join(f"{pod_id} {hashlib.sha256(token.encode()).hexdigest()}\n"
                                         for pod_id, token in every_token.items())},
    }]
    for pod_id, token in tokens.items():
        objects.append({
            "apiVersion": "v1", "kind": "Secret",
            "metadata": {"name": f"pod-{pod_id}-proxy", "namespace": pods_namespace,
                         "labels": {pods.MANAGED_BY_LABEL: pods.MANAGED_BY, pods.POD_ID_LABEL: pod_id}},
            "stringData": {"token": token},
        })
        objects.append(_pod_egress_policy(pod_id, pods_namespace, with_gateway=bool(settings.get("gateway"))))
    return objects


def render_groups_txt(settings):
    """The installer's groups.txt; same bytes as the dashboard's renderGroupsTxt."""
    every_model = [m["alias"] for m in settings["models"]["chat"]] + [settings["models"]["embedding"]["alias"]]
    lines = [*settings["groups"], {"alias": RESERVED_GROUP_ALIAS, "models": every_model}]
    column = max(10, *(len(line["alias"]) + 1 for line in lines))
    body = [f"{line['alias'].ljust(column)}{','.join(line['models'])}" for line in lines]
    return "\n".join(["# generated by the dashboard, do not edit", *body, ""])


_NOT_TEXT_IN_YAML = {"y", "n", "yes", "no", "true", "false", "on", "off", "null"}


def _yaml_scalar(value):
    ambiguous = value[0].isdigit() or value.lower() in _NOT_TEXT_IN_YAML
    return json.dumps(value) if ambiguous else value


def render_models_values_yaml(settings):
    """The `models:` block of the chart values; same bytes as the dashboard's renderValuesYaml."""
    models = settings["models"]
    lines = ["models:", "  chat:"]
    for model in models["chat"]:
        lines += [f"    - alias: {_yaml_scalar(model['alias'])}", f"      ollama: {_yaml_scalar(model['ollama'])}"]
    lines += ["  embedding:", f"    alias: {_yaml_scalar(models['embedding']['alias'])}",
              f"    ollama: {_yaml_scalar(models['embedding']['ollama'])}", ""]
    return "\n".join(lines)


def collect_hardware(disk_path="/var/lib", proc_dir="/proc", sys_dir="/sys",
                     cpu_count=os.cpu_count, disk_usage=shutil.disk_usage):
    """Facts about this machine for Contract 2's `hardware`: RAM, free disk, CPU cores, GPUs.

    Reads files and the standard library only; runs no command. Whole numbers in megabytes. Returns
    None when the memory or the disk cannot be read: a partial object would be refused. A machine
    without a GPU reports 0 and 0. A GPU whose memory cannot be read without a vendor tool is
    counted with 0 memory, which the dashboard shows as "memory unknown", never as a guess.
    """
    try:
        meminfo = (Path(proc_dir) / "meminfo").read_text()
        ram_kb = int(re.search(r"^MemTotal:\s+(\d+) kB", meminfo, re.M).group(1))
        free_bytes = disk_usage(disk_path).free
    except (OSError, AttributeError, ValueError):
        return None
    cores = cpu_count() or 1
    gpu_count, gpu_memory_mb = _count_gpus(Path(proc_dir), Path(sys_dir))
    return {
        "ram_mb": max(1, ram_kb // 1024),
        "disk_free_mb": free_bytes // (1024 * 1024),
        "cpu_cores": cores,
        "gpu_count": gpu_count,
        "gpu_memory_mb": gpu_memory_mb,
    }


def default_route_address():
    """The IPv4 address of the network interface this machine uses to reach other networks.

    A UDP "connect" only asks the kernel which route it would take: no packet is sent, nothing is
    resolved, and it works with the lockdown on. 192.0.2.1 is a documentation address (RFC 5737).
    Raises OSError when there is no route.
    """
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
        sock.connect(("192.0.2.1", 9))
        return sock.getsockname()[0]


def collect_machine_address(route_address=default_route_address):
    """The address others on this machine's network reach it at: the default route's. None when it
    cannot be read or is one nobody else can reach (loopback, link-local, unspecified)."""
    try:
        address = ipaddress.IPv4Address(route_address())
    except (OSError, ValueError):
        return None
    if address.is_loopback or address.is_link_local or address.is_unspecified:
        return None
    return str(address)


def collect_chat_url(port, route_address=default_route_address):
    """Where the chat app can be reached from this machine's network, for Contract 2's `chat_url`:
    http://<address of the default route>:<port>. None when there is no such address
    (collect_machine_address): the dashboard then keeps what it has.
    """
    host = collect_machine_address(route_address)
    return f"http://{host}:{port}" if host else None


def _count_gpus(proc_dir, sys_dir):
    """(count, total memory in MB; 0 when it cannot be read from files). NVIDIA drivers list one
    directory per GPU in /proc; AMD cards expose their memory in /sys/class/drm."""
    count, memory = 0, 0
    try:
        count += sum(1 for p in (proc_dir / "driver" / "nvidia" / "gpus").iterdir() if p.is_dir())
    except OSError:
        pass
    try:
        for card in (sys_dir / "class" / "drm").glob("card[0-9]*"):
            vram = card / "device" / "mem_info_vram_total"  # only AMD drivers have this file
            if vram.is_file():
                count += 1
                memory += int(vram.read_text().strip()) // (1024 * 1024)
    except (OSError, ValueError):
        pass
    return min(count, 64), min(memory, 16_777_216) if count else 0


def _valid_selfcheck(value):
    """True when `value` has the shape Contract 2 asks for."""
    counts = ("passed", "failed", "skipped")
    return (isinstance(value, dict) and set(value) == {*counts, "lockdown_enabled", "checks"}
            and all(isinstance(value[k], int) and not isinstance(value[k], bool) and value[k] >= 0 for k in counts)
            and isinstance(value["lockdown_enabled"], bool)
            and isinstance(value["checks"], list) and len(value["checks"]) <= MAX_CHECKS
            and all(isinstance(c, dict) and set(c) == {"name", "result"} and isinstance(c["name"], str)
                    and 1 <= len(c["name"]) <= 200 and c["result"] in ("pass", "fail", "skip")
                    for c in value["checks"]))


class Agent:
    def __init__(self, cfg, rand=random.random, clock=time.time):
        self.cfg = cfg
        self.rand = rand
        self.clock = clock
        self.revoked = False
        # Called with (version, settings) for each newer version the dashboard offers.
        self.on_settings = self.apply if cfg.mode == "chat" else self.apply_workspace
        # Workspace mode: the pods' statuses and whether each repository has a deploy key, as last
        # sent, and what was last reported, so a poll that changes nothing sends nothing.
        self.pod_statuses = None
        self.repo_statuses = None
        self.verified = {}  # {url: (access, when, the deploy keys' version)} as the relay last said
        self.last_pods_report = None
        # What the model gateway's spending last read as (counts per day, pod and model, never
        # content) and when; None until read. A failed read keeps the last one.
        self.usage = None
        self.over_budget = set()  # pods whose role's spend limit is reached (#189)
        self.usage_read_at = None
        # The egress objects last applied, so an unchanged version costs no kubectl call. Only in
        # memory: a restart applies them once more, which settles the same objects.
        self.last_egress = None
        # Workspace mode: the machine's audit log (#154): what the egress proxy and the git relay logged,
        # read from the kubelet's files on every poll, and the pods' events; where its readers stopped is
        # kept next to the state file.
        self.audit = audit_log.AuditLog(cfg.audit_dir, cfg.state_path.parent / "audit-state.json", cfg.pod_logs,
                                        clock, cfg.audit_retention_days)
        # The hosts the egress proxy refused each pod (#315), counted from the audit log's connections on
        # every poll and kept next to the state file over 7 days; and the list last reported (Contract 2
        # `blocked`), None until the proxy's log was read once.
        self.blocked_hosts = blocked_hosts.BlockedHosts(cfg.state_path.parent / "blocked-hosts.json", clock)
        self.blocked = None
        # The tool calls each pod's AI agent reported (#316), counted from the audit log's actions on every
        # poll and kept next to the state file over 7 days, for the pods' entries in the status report.
        self.action_counts = agent_actions.ActionCounts(cfg.state_path.parent / "agent-actions.json", clock)
        # The calls each pod's AI agent made through the MCP relay (#349), counted the same way from the
        # audit log's records of kind `mcp`.
        self.mcp_calls = mcp_relay.McpCalls(cfg.state_path.parent / "mcp-calls.json", clock)
        # Workspace mode: the secrets sealed to the machine key in an administrator's browser (#287,
        # ADR 16), listed on every poll and opened here as they are used. Today the client's key for
        # the model gateway's provider, whose home is a Secret in the gateway's namespace: the agent
        # never writes a value to a file. Nothing is given or taken away until the dashboard has
        # listed them once, so an agent that has just restarted while the dashboard is down leaves
        # the gateway's key alone. And what was done with each, as last reported (Contract 2
        # `secrets`); None until they were listed.
        self.sealed = sealed_secrets.SealedSecrets(
            cfg.etc_dir, self._open_sealed, lambda kind, name: machine_secrets.get(cfg.etc_dir, kind, name))
        self.secret_statuses = None
        # Application secrets (#299, ADR 17): the secret broker's objects, kept as the settings and the
        # values set on the machine say, and what was done with each secret (Contract 2 `secrets`, after
        # the provider key's); None until the settings first had one.
        self.broker = secret_broker.SecretBroker(cfg.kubectl, cfg.pods_namespace,
                                                 openssl=os.environ.get("PRIVATE_AI_OPENSSL", "openssl"))
        self.application_secret_statuses = None
        # What was done with each pod's MCP token (#347): None until one was used.
        self.mcp_token_statuses = None
        # Each applied application secret's use by pod, as the broker last counted it (#302): {name:
        # Contract 2's `use`}. Counts that cannot be read keep the last ones (unknown is not none).
        self.application_secret_use = {}
        # The provider key's last test at the provider (#288): what it was tried with (a digest of the
        # key, its version and the gateway's address, never the key), what the provider answered, and
        # when. Only in memory: a restart tests the key once more.
        self.key_test = None
        # Previews (#237): the list the dashboard last gave (GET /api/agent/previews), kept in a file so
        # a restart while the dashboard cannot answer keeps them; None while no list was ever read
        # (unknown is not none: nothing is made or removed). And how each one is, as last reported.
        self.wanted_previews = self._saved_previews()
        self.preview_statuses = None
        # Workspace mode: the public half of the machine key (ADR 16), once read. Never the key itself,
        # which stays in its file. Whether failing to make it was logged, so it is logged once.
        self.reported_machine_key = None
        self.machine_key_failed = False
        # What the self-checks last said, sent with every report until they run again.
        self.last_selfcheck = None
        # (version, failures so far, earliest time to try again) of the last failed version.
        # Kept in the state file too (wall-clock time), so a restart does not skip the wait.
        self.failure = self._saved_failure()
        # The same, for a release that could not be installed (ADR 9). Only in memory: a restart of
        # the service is itself a fresh try, and a verified release folder is reused, so trying
        # again then costs a run of install.sh and no download.
        self.update_failure = None
        # Set once this agent has installed a newer release: its own code is now out of date, so it
        # stops and systemd (Restart=always) starts the new one.
        self.replaced_itself = False

    # ------------------------------------------------------------------ state
    def applied_version(self):
        try:
            return json.loads(self.cfg.state_path.read_text())["applied_version"]
        except (OSError, ValueError, KeyError, TypeError):
            return None

    def _saved_failure(self):
        try:
            saved = json.loads(self.cfg.state_path.read_text())["failure"]
            return (saved["version"], saved["failures"], saved["retry_at"])
        except (OSError, ValueError, KeyError, TypeError):
            return None

    def _save_state(self):
        state = {"applied_version": self.applied_version()}
        if self.failure:
            state["failure"] = dict(zip(("version", "failures", "retry_at"), self.failure))
        _write_atomic(self.cfg.state_path, json.dumps(state), 0o600)

    def mark_applied(self, version):
        """Record `version` as applied. This also forgets any failure."""
        self.failure = None
        _write_atomic(self.cfg.state_path, json.dumps({"applied_version": version}), 0o600)

    def _key(self):
        """The agent key, or None (logged) when it cannot be read."""
        try:
            return self.cfg.key_path.read_text().strip()
        except OSError:
            log.error("cannot read the agent key at %s", self.cfg.key_path)
            return None

    # ---------------------------------------------------------------- polling
    def poll_once(self):
        """One poll: the release this installation should run, then its settings. Returns the
        number of seconds to wait before the next one."""
        wait = POLL_MIN_SECONDS + self.rand() * POLL_JITTER_SECONDS
        known = self.applied_version() or 0
        key = self._key()
        if key is None:
            return wait
        # The release first. Installing one replaces this very process, so there is no point
        # applying settings with code that is about to be swapped out: the new agent does it.
        if not self.revoked and self.check_release(key):
            return wait
        try:
            status, body = _request(self.cfg, "GET", f"/api/agent/settings?known_version={known}",
                                    key=key)
        except OSError as error:
            log.warning("could not poll the dashboard: %s", error.__class__.__name__)
            return wait
        if status == 401:
            self._mark_revoked()
        elif self.revoked:
            pass  # a revoked key never works again; do not apply anything
        elif status == 200:
            self._handle_settings(body)
        elif status not in (204, 304):
            log.warning("unexpected answer %s to the settings poll", status)
        if self.cfg.mode == "workspaces":
            # Even with a revoked key: what goes in and out of the pods is still recorded.
            self.collect_audit()
        if self.cfg.mode == "workspaces" and not self.revoked:
            self.check_secrets(key)
            self.check_previews(key)
            self.reconcile_pods()
        return REVOKED_POLL_SECONDS if self.revoked else wait

    def collect_audit(self):
        """Record what the egress proxy, the git relay, the agent actions collector and the MCP relay logged
        since the last poll in the machine's audit log (#154, #316, #349), count the hosts the proxy refused
        (#315) and each pod's agent actions and MCP calls, and delete the days past retention."""
        collected = self.audit.collect()
        self.blocked_hosts.add(collected.records, "egress-proxy" in collected.found)
        self.action_counts.add(collected.records)
        self.mcp_calls.add(collected.records)
        self.audit.prune()

    def _mark_revoked(self):
        if not self.revoked:
            log.error("the agent key was revoked: no longer applying settings; "
                      "enroll again with a new token")
        self.revoked = True

    def check_secrets(self, key):
        """Collect the secrets this installation needs and its settings cannot carry, each sealed to
        the machine key (Contract 2, GET /api/agent/secrets, #287). Today: the client's key for the
        model gateway's provider.

        Asked on every poll, because saving or removing a secret changes no settings version. Unknown
        is not none (ADR 11 §10): a 404 (a dashboard from before #287), a 500, a failed request or an
        answer that breaks the contract keeps the list we have; only a valid 200 replaces it."""
        try:
            status, body = _request(self.cfg, "GET", "/api/agent/secrets", key=key)
        except OSError as error:
            log.warning("could not collect the secrets: %s", error.__class__.__name__)
            return
        if status == 401:
            self._mark_revoked()
        elif status == 200:
            self.sealed.receive(body)
        elif status != 404:  # 404: a dashboard from before sealed secrets
            log.warning("unexpected answer %s to the secrets request", status)

    def _open_sealed(self, ciphertext):
        """What a sealed secret holds, opened with the machine key (raises MachineKeyError)."""
        return machine_key_module.open_sealed(self.cfg.etc_dir, ciphertext,
                                              os.environ.get("PRIVATE_AI_AGE", "age"))

    def previews_path(self):
        return self.cfg.etc_dir / "previews.json"

    def _saved_previews(self):
        try:
            return valid_previews(json.loads(self.previews_path().read_text()))
        except (OSError, ValueError):
            return None

    def check_previews(self, key):
        """Collect the previews this installation should run now (Contract 2, GET /api/agent/previews,
        #237). Asked on every poll: a push or a closed pull request changes them, not the settings.

        Unknown is not none (ADR 11 §10): a 404 (a dashboard from before previews), a 500, a failed
        request or an answer that breaks the contract keeps the list we have. Only a valid 200 replaces
        it, an empty one included, which removes the running previews."""
        try:
            status, body = _request(self.cfg, "GET", "/api/agent/previews", key=key)
        except OSError as error:
            log.warning("could not ask for the previews: %s", error.__class__.__name__)
            return
        if status == 401:
            self._mark_revoked()
        elif status == 200:
            wanted = valid_previews(body)
            if wanted is None:
                log.warning("ignoring a previews answer that does not match the contract")
                return
            if wanted != self.wanted_previews:
                try:
                    # Repository addresses and hostnames: not secret, but nobody else needs them.
                    _write_atomic(self.previews_path(), json.dumps({"previews": wanted}), 0o600)
                except OSError as error:
                    log.warning("could not save the previews: %s", error.__class__.__name__)
            self.wanted_previews = wanted
        elif status not in (304, 404):  # 404: a dashboard from before previews
            log.warning("unexpected answer %s to the previews request", status)

    def _handle_settings(self, body):
        version = body.get("version") if isinstance(body, dict) else None
        settings = body.get("settings") if isinstance(body, dict) else None
        if not (isinstance(version, int) and not isinstance(version, bool) and version >= 1
                and isinstance(settings, dict)):
            log.warning("ignoring a malformed settings answer")
            return
        self.on_settings(version, settings)

    # ------------------------------------------------------------------ apply
    def apply(self, version, settings):
        """Validate, render and install one settings version, reporting as it goes.

        Trust rule: the only command ever run is the installer, with fixed arguments and files
        rendered here from validated settings. Nothing the dashboard sends is executed.
        After a failure the same version is retried with exponential backoff, not on every poll.
        """
        if self.failure and self.failure[0] == version and self.clock() < self.failure[2]:
            return
        try:
            validate_settings(settings)
        except SettingsError as error:
            log.warning("refusing settings version %s: %s", version, error)
            self._failed(version, "invalid_settings", f"Settings version {version} refused: {error}.")
            return

        self.report_status("applying")
        etc = self.cfg.etc_dir
        try:
            _write_atomic(etc / "groups.txt", render_groups_txt(settings), 0o644)
            _write_atomic(etc / "models.values.yaml", render_models_values_yaml(settings), 0o644)
        except OSError as error:
            self._failed(version, "write_failed", f"Could not write the settings files: {error.__class__.__name__}.")
            return

        command = [str(self.cfg.installer_dir / "install.sh"), "--groups", str(etc / "groups.txt"),
                   "--values", str(etc / "models.values.yaml"), "--no-check"]
        try:
            # The output can contain gateway keys: only a redacted tail is logged, and only a
            # fixed message per known failure is reported. It is never sent as is.
            result = subprocess.run(command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                    stderr=subprocess.STDOUT, timeout=INSTALL_TIMEOUT_SECONDS)
        except subprocess.TimeoutExpired:
            self._failed(version, "install_timeout", "install.sh did not finish in time.")
            return
        except OSError as error:
            self._failed(version, "install_failed", f"Could not run install.sh: {error.__class__.__name__}.")
            return
        if result.returncode != 0:
            output = result.stdout[-OUTPUT_WINDOW:].decode("utf-8", "replace")
            code, reason = classify_install_failure(output)
            log.error("settings version %s: install.sh exited with status %s (%s): %s",
                      version, result.returncode, code, safe_output_tail(output))
            message = f"{reason[:-1]} (install.sh status {result.returncode})." if reason \
                else f"install.sh exited with status {result.returncode}."
            self._failed(version, code, message)
            return

        try:
            self.mark_applied(version)
        except OSError as error:
            self._failed(version, "state_write_failed", f"Could not save the state file: {error.__class__.__name__}.")
            return
        log.info("applied settings version %s", version)
        self._run_selfcheck()
        self.report_status("ok")

    # -------------------------------------------------------------- the release
    def check_release(self, key):
        """Install the release this installation was told to run, if it is not the one running.

        Returns True when a newer release was installed and this process must stop so the service
        restarts on it. Everything else - no release chosen, the one already running, an answer we
        do not understand, a failed update - returns False and leaves the machine as it is.
        """
        try:
            status, body = _request(self.cfg, "GET", "/api/agent/release", key=key)
        except OSError as error:
            log.warning("could not ask for the release: %s", error.__class__.__name__)
            return False
        if status == 401:
            self._mark_revoked()
            return False
        if status == 204:
            return False  # nobody chose a release for this installation
        if status != 200:
            log.warning("unexpected answer %s to the release poll", status)
            return False

        release = valid_release(body)
        if release is None:
            # Our own dashboard sent something this agent does not understand. That is not a fault
            # of the machine, so nothing is reported: a wrong report would mark it broken.
            log.warning("ignoring a release answer that does not match the contract")
            return False
        version = release["version"]
        if version == self.cfg.release_version:
            return False

        if (self.update_failure and self.update_failure[0] == version
                and self.clock() < self.update_failure[2]):
            return False

        log.info("updating from release %s to %s", self.cfg.release_version or "unknown", version)
        self.report_status("applying")
        try:
            self.install_release(release)
        except UpdateError as error:
            log.error("update to release %s failed (%s): %s", version, error.code, error.message)
            self._update_failed(version, error.code, error.message)
            return False
        log.info("installed release %s", version)
        self.replaced_itself = True
        return True

    def install_release(self, release):
        """Fetch, verify, unpack and install one release. Raises UpdateError."""
        version = release["version"]
        release_dir = self.cfg.release_root / version
        installer = release_dir / "installer" / "install.sh"
        # A folder only ever gets its final name once its package matched its checksum and held
        # both of these, so one that is there (this agent's last try, or the bootstrap script, which
        # follows the same rule) is a package we published, and needs no download. Past this point
        # the guarantee is the root-owned folder under /opt/private-ai, as it is for the installer
        # this very agent was started from.
        if not (installer.is_file() and (release_dir / "agent" / "private_ai_agent.py").is_file()):
            try:
                self.cfg.release_root.mkdir(parents=True, exist_ok=True)
                # Anything under that name is not a release we published (it would hold both files),
                # so it is in the way rather than useful: a folder left behind by a download that
                # was interrupted must not block every later update. `version` matched
                # RELEASE_VERSION_PATTERN, so this can only ever be one folder of the release root.
                shutil.rmtree(release_dir, ignore_errors=True)
                archive = self.cfg.release_root / f".download-{version}.tar.gz"
            except OSError as error:
                raise UpdateError("update_download_failed",
                                  f"Could not prepare the download: {error.__class__.__name__}.") from None
            try:
                download_release(release["url"], release["sha256"], archive)
                unpack_release(archive, release_dir)
            finally:
                archive.unlink(missing_ok=True)

        # The only command run is the new release's own installer, with fixed arguments. It keeps
        # the machine's mode and, in chat mode, the files the agent rendered from validated
        # settings; the self-checks are left to the agent, as after a settings change.
        command = [str(installer), "--no-check"]
        if self.cfg.mode == "chat":
            for flag, name in (("--groups", "groups.txt"), ("--values", "models.values.yaml")):
                path = self.cfg.etc_dir / name
                if path.is_file():
                    command += [flag, str(path)]
        try:
            # Same rule as a settings install: the output can carry gateway keys, so only a
            # redacted tail is logged and only a fixed message is ever reported.
            result = subprocess.run(command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                    stderr=subprocess.STDOUT, timeout=INSTALL_TIMEOUT_SECONDS)
        except subprocess.TimeoutExpired:
            raise UpdateError("update_install_timeout",
                              f"Installing release {version} did not finish in time.") from None
        except OSError as error:
            raise UpdateError("update_install_failed",
                              f"Could not run the installer of release {version}: "
                              f"{error.__class__.__name__}.") from None
        if result.returncode != 0:
            output = result.stdout[-OUTPUT_WINDOW:].decode("utf-8", "replace")
            log.error("release %s: install.sh exited with status %s: %s",
                      version, result.returncode, safe_output_tail(output))
            raise UpdateError("update_install_failed",
                              f"Installing release {version} failed "
                              f"(install.sh status {result.returncode}).")

    def _update_failed(self, version, code, message):
        """Remember a failed update so the next polls leave it alone for a while, and report it."""
        failures = (self.update_failure[1] + 1
                    if self.update_failure and self.update_failure[0] == version else 1)
        delay = min(RETRY_MIN_SECONDS * 2 ** (failures - 1), RETRY_MAX_SECONDS)
        self.update_failure = (version, failures, self.clock() + delay)
        self.report_status("error", error=(code, message))

    # ---------------------------------------------------------- workspace mode
    def workspace_path(self):
        return self.cfg.etc_dir / "workspace.json"

    def apply_workspace(self, version, settings):
        """Workspace mode: validate a version of roles and pods and keep it as the one to follow.
        The pods themselves are made on every poll, by reconcile_pods."""
        if self.failure and self.failure[0] == version and self.clock() < self.failure[2]:
            return
        try:
            validate_workspace_settings(settings)
        except SettingsError as error:
            log.warning("refusing settings version %s: %s", version, error)
            self._failed(version, "invalid_settings", f"Settings version {version} refused: {error}.")
            return
        try:
            # Owners' names and public keys: not secret, but nobody else on the machine needs them.
            _write_atomic(self.workspace_path(), json.dumps({"version": version, "settings": settings}), 0o600)
            self.mark_applied(version)
        except OSError as error:
            self._failed(version, "write_failed", f"Could not save the settings: {error.__class__.__name__}.")
            return
        self.last_pods_report = None  # a new version is always reported
        log.info("following settings version %s", version)
        # The checks make a test pod of their own, so they need none of the pods of this version:
        # reconcile_pods, on this same poll, reports what they said.
        self._run_selfcheck()

    def reconcile_pods(self):
        """Make the pods what the last applied version says, then report if anything changed.
        Runs on every poll, so a pod deleted by hand comes back and a failed apply is tried again."""
        try:
            saved = json.loads(self.workspace_path().read_text())
        except FileNotFoundError:
            return  # no version yet: nothing to make, and nothing is deleted
        except (OSError, ValueError):
            return self._report_pods_error("state_read_failed", "Could not read the saved settings.")
        if saved.get("version") != self.applied_version():
            return  # a version that was refused or not saved completely: keep the pods as they are
        try:
            catalog = json.loads(self.cfg.tool_catalog.read_text())
            if not (isinstance(catalog, dict) and {"registry", "base", "tools"} <= set(catalog)):
                raise ValueError("not a tool catalog")
        except (OSError, ValueError):
            log.error("cannot read the tool catalog at %s", self.cfg.tool_catalog)
            return self._report_pods_error("tool_catalog_unreadable", "Could not read the tool catalog.")
        try:
            pod_key = self._pod_key()
        except OSError as error:
            log.error("cannot read or create the pod key: %s", error.__class__.__name__)
            return self._report_pods_error("pod_key_unreadable", "Could not read the pods' token key.")
        settings = saved["settings"]
        # The previews to run (#237): the relay and the proxy get their entries with the pods', before
        # any preview starts, and lose them before a preview no longer wanted is deleted.
        admitted = previews_module.plan(self.wanted_previews or [], settings)[0]
        # The secret broker before the proxy routes anything to it and before the pods trust it. While it
        # cannot be kept as the settings say, what the proxy and the pods would get is not known: they
        # are left as they are.
        try:
            routes, application_secrets, broker_unavailable = self._apply_secret_broker(settings, catalog, pod_key)
        except secret_broker.ClusterError as error:
            log.warning("could not update the secret broker: %s", error)
            return self._report_pods_error("kubectl_failed", "Could not reach Kubernetes to apply the pods.")
        except secret_broker.BrokerError as error:
            log.warning("could not update the secret broker: %s", error)
            return self._report_pods_error("secret_broker_failed", "Could not update the secret broker.")
        # The proxy's objects before the pods: a pod's container reads its token Secret as it starts,
        # and without the per-pod policy the namespace's default deny leaves it no way out at all.
        if not self._apply_egress(settings, pod_key, [(p["id"], role["alias"]) for p, role in admitted], routes):
            # The same code as a pod that cannot be applied: from here it is one cluster, and the
            # reason is in the log. A pod whose Secret is missing would not start at all.
            return self._report_pods_error("kubectl_failed", "Could not reach Kubernetes to apply the pods.")
        # What the proxy refused the settings' pods (counted as this poll began): for an administrator to
        # allow, or not, in the dashboard. Never allowed here.
        self.blocked = self.blocked_hosts.report({pod["id"] for pod in settings["pods"]})
        # The gateway before the pods, for the same reason as the proxy: a pod's container reads
        # its key Secret as it starts. Its keys are reconciled here too, while a pod the settings
        # no longer have still has its Secret, which is how the gateway knows to revoke its key.
        gateway_failed = False
        try:
            self._apply_gateway(settings, pod_key)
        except gateway.GatewayError as error:
            log.warning("could not update the model gateway: %s", error)
            gateway_failed = True
        if not gateway_failed:
            self._read_usage(settings, pod_key)
        # The agent actions collector (#316) before the pods, so it knows a pod's token before the pod sends
        # anything, and forgets a deleted pod's before its objects go. A collector that cannot be updated
        # stops no pod: its records are refused until the next poll, which tries again.
        self._apply_agent_actions(settings, catalog, pod_key)
        # The MCP relay (#346) before the pods too, for the same reasons, with the same tolerance: a pod
        # whose relay is not there yet starts anyway, and its Claude Code lists no tool from it.
        self._apply_mcp_relay(settings, catalog, pod_key)
        # The relay first: it forgets a deleted pod's token before the pod's objects go.
        relay_failed = False
        try:
            self.repo_statuses = self._apply_git_relay(settings, catalog, pod_key,
                                                       [(previews_module.identity(p["id"]), p["repo"])
                                                        for p, _ in admitted])
        except git_access.GitAccessError as error:
            log.warning("could not update the git relay: %s", error)
            relay_failed = True
        reconciler = pods.Reconciler(self.cfg.kubectl, self.cfg.pods_namespace)
        try:
            # A removed pod's objects stay while its gateway key could not be revoked: its Secret is
            # the only trace of which key that is. Tried again on the next poll.
            statuses = reconciler.reconcile(settings, catalog, self.cfg.allow_unpinned_images,
                                            pod_key=pod_key, proxy_env=egress_proxy_env,
                                            delete_gone=not gateway_failed,
                                            application_secrets=application_secrets)
        except pods.KubectlError:
            log.warning("could not reach Kubernetes to apply the pods")
            return self._report_pods_error("kubectl_failed", "Could not reach Kubernetes to apply the pods.")
        # Each pod created, started, stopped, failed or deleted, in the machine's audit log (#154).
        self.audit.observe_pods(statuses, {pod["id"]: pod["role"] for pod in settings["pods"]},
                                self.applied_version(), reconciler.existed, reconciler.deleted)
        # The pod's node port is open on every address of the machine; the dashboard shows one.
        host = self.ssh_host()
        # How many tool calls each pod's agent reported over 7 days, and the last one's time and tool (#316).
        pod_ids = {pod["id"] for pod in settings["pods"]}
        actions = self.action_counts.report(pod_ids)
        # And how many calls it made through the MCP relay, the blocked ones among them, and the last one's
        # time, server and tool (#349).
        mcp_calls = self.mcp_calls.report(pod_ids)
        self.pod_statuses = [{**status, "ssh": {"host": host, **status["ssh"]} if host and status["ssh"] else None,
                              **({"budget_reached": True} if status["id"] in self.over_budget else {}),
                              **({"actions": actions[status["id"]]} if status["id"] in actions else {}),
                              **({"mcp": mcp_calls[status["id"]]} if status["id"] in mcp_calls else {})}
                             for status in statuses]
        # A preview no longer wanted keeps its objects while the relay could not forget it.
        self._reconcile_previews(settings, catalog, pod_key, delete_gone=not relay_failed)
        if relay_failed:
            return self._report_pods_error("git_relay_failed", "Could not update the git relay.")
        if gateway_failed:
            return self._report_pods_error("gateway_failed", "Could not update the model gateway.")
        if broker_unavailable:
            return self._report_pods_error("secret_broker_failed", "The secret broker's image is not published: "
                                           "no application secret is used.")
        report = ("ok", self.applied_version(), self.pod_statuses, self.repo_statuses, self.usage,
                  self.preview_statuses, self.secret_statuses, self.application_secret_statuses, self.blocked,
                  self.mcp_token_statuses)
        if report != self.last_pods_report:
            self.last_pods_report = report
            self.report_status("ok")

    def _reconcile_previews(self, settings, catalog, pod_key, delete_gone):
        """Make the previews what the wanted list says (agent/previews.py), and keep how each one is.
        Nothing while no list was ever read. A cluster that cannot be read keeps the last statuses: the
        pods' report says so already."""
        if self.wanted_previews is None:
            return
        reconciler = previews_module.Reconciler(self.cfg.kubectl, self.cfg.previews_namespace)
        try:
            self.preview_statuses = reconciler.reconcile(
                self.wanted_previews, settings, catalog, self.cfg.allow_unpinned_images, pod_key=pod_key,
                proxy_token=lambda identity: _pod_token(pod_key, identity), proxy_env=egress_proxy_env,
                delete_gone=delete_gone)
        except previews_module.KubectlError:
            log.warning("could not reach Kubernetes to apply the previews")

    def _apply_secret_broker(self, settings, catalog, pod_key):
        """Keep the secret broker as the settings' application secrets and their values say (ADR 17):
        set on the machine, or sealed in the dashboard (#301). Returns ({role alias: hosts routed to the
        broker}, {role alias: what its pods get}, whether the broker could not run). A broker whose image
        is not published is never routed to: the pods keep their placeholders, which then reach their
        hosts unswapped. Raises secret_broker.BrokerError, also when a value cannot be read."""
        machine = self.machine_key()
        resolved = secret_broker.resolve(settings, self.sealed, machine["fingerprint"] if machine else None)
        plan = secret_broker.plan(settings, resolved,
                                  self.broker.held_values() if secret_broker.keeps(resolved) else None)
        try:
            image = pods.image_reference(catalog, catalog.get("secretBroker") or {}, self.cfg.allow_unpinned_images)
        except (pods.RenderError, KeyError, TypeError):
            image = None
        unavailable = image is None and bool(plan.values)
        if unavailable:
            log.error("the secret broker image is not in the tool catalog or not published: "
                      "no application secret is used")
        used = plan.unrouted() if unavailable else plan
        given = self.broker.apply(used, settings, proxy_token=lambda pod_id: _pod_token(pod_key, pod_id),
                                  image=image)
        before = {status["name"]: {**status, "use": None} for status in self.application_secret_statuses or []}
        for status in plan.statuses:
            if before.get(status["name"]) != {**status, "use": None}:
                (log.info if status["state"] == "applied" else log.warning)(
                    "application secret %s: %s", status["name"], status["state"])
        # Which pods used each secret the broker has, and when (#302): only it can have been sent.
        use = self.broker.use(used, settings) if used.values else {}
        self.application_secret_use = {name: entry for name, entry in
                                       (self.application_secret_use if use is None else use).items()
                                       if name in used.values}
        if plan.statuses or self.application_secret_statuses is not None:
            self.application_secret_statuses = [
                {**status, "use": self.application_secret_use[status["name"]]}
                if status["name"] in self.application_secret_use else status
                for status in plan.statuses]
        return used.routes, given, unavailable

    def _apply_egress(self, settings, pod_key, previews=(), routes=None):
        """Apply the egress proxy's objects (ADR 6): in the proxy's namespace one Squid file per role
        and the pods' token hashes, and in the pods namespace each pod's token Secret and the policy
        letting it reach the proxy. True when the cluster has them.

        Applied whole on every change: `kubectl apply` settles each object, and the objects a deleted
        pod leaves behind carry its labels, so the reconciler removes them with the rest of the pod.
        """
        document = json.dumps({"apiVersion": "v1", "kind": "List",
                               "items": render_egress(settings, pod_key, self.cfg.pods_namespace,
                                                      previews, routes)}).encode()
        digest = hashlib.sha256(document).hexdigest()
        if digest == self.last_egress:
            return True
        try:
            result = subprocess.run([self.cfg.kubectl, "apply", "-f", "-"], input=document,
                                    capture_output=True, timeout=pods.KUBECTL_TIMEOUT_SECONDS)
        except (OSError, subprocess.TimeoutExpired) as error:
            log.error("could not run kubectl apply for the egress proxy: %s", error.__class__.__name__)
            return False
        if result.returncode != 0:
            log.error("egress proxy: kubectl apply failed: %s",
                      result.stderr.decode("utf-8", "replace").strip()[-400:])
            return False
        self.last_egress = digest
        log.info("egress proxy: applied the settings of %s pod(s)", len(settings["pods"]))
        return True

    def _apply_gateway(self, settings, pod_key):
        """Keep the model gateway as the settings say (ADR 11): its configuration, the client's
        provider key, and one virtual key per pod. An installation with no gateway in its settings
        still has its configuration written, with no model in it, so switching the gateway off in
        the dashboard leaves nothing for a pod to reach."""
        model_gateway = gateway.Gateway(self.cfg.kubectl, self.cfg.pods_namespace)
        configured = settings.get("gateway")
        if not model_gateway.deployed():
            # Installed with workspaces.gateway.enabled=false. Nothing to do for a machine that asks
            # for none; for one that does, the reason is worth a word, not a silent no-op.
            if configured:
                raise gateway.GatewayError("the settings configure a gateway but this machine runs none")
            return
        # The key only ever goes with a gateway to use it, and only to the host it was sealed for: an
        # installation that has none keeps no secret on its machine, whatever the dashboard sent.
        machine = self.machine_key()
        try:
            key, status = self.sealed.use("provider_key", "gateway",
                                          destination_of(configured["baseUrl"]) if configured else None,
                                          machine["fingerprint"] if machine else None)
        except sealed_secrets.SealedSecretsError as error:
            raise gateway.GatewayError(str(error)) from None
        # Reported once the dashboard listed its secrets, or a secret set on the machine was used (which
        # needs no list); from then on, what is known now replaces what was reported.
        if status is not None or self.sealed.listed is not None or self.secret_statuses is not None:
            self.secret_statuses = [status] if status else []
        model_gateway.apply(configured, gateway.KEEP if key is sealed_secrets.KEEP else key)
        if status and status["state"] == "applied":
            self.secret_statuses = [{**status, "test": self._key_test(configured["baseUrl"], key,
                                                                      status["version"])}]
        model_gateway.reconcile_keys(settings, pod_key)

    def _key_test(self, base_url, key, version):
        """Contract 2 `test` of the provider key the gateway was just given (#288, ADR 16 §10): what
        the provider at `base_url` answers it, asked from the machine once per key, version and address
        (the same key entered again is a new version: it is tried again). An answer that says nothing
        of the key (none, 429 or 5xx) is asked again KEY_RETEST_SECONDS later."""
        tried = hashlib.sha256(json.dumps([base_url, version, key]).encode()).hexdigest()
        if self.key_test is None or self.key_test[0] != tried or (
                not gateway.conclusive(self.key_test[1])
                and self.clock() - self.key_test[2] >= KEY_RETEST_SECONDS):
            result = gateway.try_provider_key(base_url, key)
            self.key_test = (tried, result, self.clock())
            shown = result["result"]
            if shown == "refused":
                shown += f" (HTTP {result['http_status']}{', ' + result['code'] if result['code'] else ''})"
            (log.info if shown == "valid" else log.warning)(
                "provider key tested at %s: %s", destination_of(base_url), shown)
        return self.key_test[1]

    def _read_usage(self, settings, pod_key):
        """Read what the model gateway's pods have spent (#187), at most every USAGE_INTERVAL_SECONDS.
        Only for an installation whose settings configure a gateway on a machine that runs one. A
        failure is a word in the log, not an error state: the cost page is behind, nothing is broken."""
        if not settings.get("gateway"):
            self.over_budget = set()
            return
        now = self.clock()
        if self.usage_read_at is not None and now - self.usage_read_at < USAGE_INTERVAL_SECONDS:
            return
        self.usage_read_at = now
        try:
            model_gateway = gateway.Gateway(self.cfg.kubectl, self.cfg.pods_namespace)
            self.usage = model_gateway.usage(settings)
            self.over_budget = model_gateway.pods_over_budget(settings, pod_key)
        except gateway.GatewayError as error:
            log.warning("could not read the model gateway's spending: %s", error)

    def _pod_key(self):
        """The key each pod's git relay token is derived from: made once, kept next to the agent key.
        Changing it changes every token, so every running pod must restart."""
        path = self.cfg.etc_dir / "pod-tokens.key"
        try:
            return bytes.fromhex(path.read_text().strip())
        except FileNotFoundError:
            _write_atomic(path, os.urandom(32).hex(), 0o600)
            return bytes.fromhex(path.read_text().strip())
        except ValueError:
            raise OSError("the pod key is not hex") from None

    def _apply_agent_actions(self, settings, catalog, pod_key):
        """Keep the agent actions collector as the settings say (#316, ADR 18): the pods it accepts, and
        itself once its image is published. Logged, never raised: the pods do not depend on it."""
        try:
            image = pods.image_reference(catalog, catalog.get("agentActions") or {}, self.cfg.allow_unpinned_images)
        except (pods.RenderError, KeyError, TypeError):
            log.error("the agent actions collector image is not in the tool catalog or not published: "
                      "no agent action is recorded")
            image = None
        try:
            agent_actions.AgentActions(self.cfg.kubectl).apply(settings, pod_key, image)
        except agent_actions.AgentActionsError as error:
            log.warning("could not update the agent actions collector: %s", error)

    def _apply_mcp_relay(self, settings, catalog, pod_key):
        """Keep the MCP relay as the settings say (#346, ADR 19): the pods it accepts, the catalog's MCP servers
        their roles name, each pod with the token its own developer gave (#347, ADR 20: sealed in their
        browser, or set on the machine for that pod, which wins), and itself once its image is published.
        Logged, never raised: the pods do not depend on it."""
        try:
            image = pods.image_reference(catalog, catalog.get("mcpRelay") or {}, self.cfg.allow_unpinned_images)
        except (pods.RenderError, KeyError, TypeError):
            log.error("the MCP relay image is not in the tool catalog or not published: no pod reaches an MCP server")
            image = None
        machine = self.machine_key()
        fingerprint = machine["fingerprint"] if machine else None
        pod_ids = {pod["id"] for pod in settings["pods"]}
        relay = mcp_relay.McpRelay(self.cfg.kubectl)
        try:
            # A deleted pod's tokens first: never given again, also to a later pod of the same id.
            self._forget_mcp_tokens(pod_ids)
            servers = mcp_relay.catalog_servers(catalog)
            connected, statuses = mcp_relay.connect(
                settings, servers,
                lambda name, host: self.sealed.use(sealed_secrets.MCP_TOKEN, name, host, fingerprint), relay.held)
            relay.apply(settings, pod_key, image, servers, connected)
        except (mcp_relay.McpRelayError, sealed_secrets.SealedSecretsError) as error:
            log.warning("could not update the MCP relay: %s", error)
            return
        # Reported from the first token on; from then on, what is known now replaces what was reported.
        if statuses or self.mcp_token_statuses is not None:
            self.mcp_token_statuses = statuses

    def _forget_mcp_tokens(self, pod_ids):
        """A pod that is gone takes its MCP tokens with it (#347, ADR 20): the one set on the machine for it is
        removed, and the dashboard's is never given again. Raises SealedSecretsError."""
        def still_used(name):
            named = mcp_relay.token_pod(name)
            return named is None or named[1] in pod_ids  # the installation's token of #346 is root's to remove
        for kind, name, _ in machine_secrets.kept(self.cfg.etc_dir):
            if kind == sealed_secrets.MCP_TOKEN and not still_used(name):
                machine_secrets.remove(self.cfg.etc_dir, kind, name)
                log.info("secret set on the machine %s/%s: removed with its pod", kind, name)
        self.sealed.retire(sealed_secrets.MCP_TOKEN, still_used)

    def _apply_git_relay(self, settings, catalog, pod_key, previews=()):
        """Keep the git relay as the settings say. Returns whether each repository of the roles has a
        deploy key: [{"url", "key_present"}], in the roles' order."""
        try:
            image = pods.image_reference(catalog, catalog.get("gitRelay") or {}, self.cfg.allow_unpinned_images)
        except (pods.RenderError, KeyError, TypeError):
            log.error("the git relay image is not in the tool catalog or not published: "
                      "the relay is not deployed")
            image = None
        git = git_access.GitAccess(self.cfg.kubectl)
        git.apply_relay(settings, pod_key, image, previews)
        urls = list(dict.fromkeys(repo["url"] for role in settings["roles"] for repo in role["repos"]))
        _, present = git.key_state(urls)
        keygen = os.environ.get("PRIVATE_AI_SSH_KEYGEN", "ssh-keygen")
        keyscan = os.environ.get("PRIVATE_AI_SSH_KEYSCAN", "ssh-keyscan")
        for url in urls:
            if present[url]:
                continue
            # The key is made here, so the private half exists nowhere else; the administrator
            # registers the public half (reported below) on the repository. Tried again next poll.
            try:
                host_keys = git_access.scan_host_keys(git_access.deploy_key_host(url), keyscan)
                if host_keys:
                    git.generate_key(url, host_keys, keygen=keygen)
                    present[url] = True
                else:
                    log.warning("could not read the host keys of %s: no deploy key made", url)
            except (git_access.DeployKeyError, OSError, subprocess.TimeoutExpired) as error:
                log.warning("could not make a deploy key for %s: %s", url, error)
        publics = git.public_keys()
        version = git.key_state(urls)[0]  # after the keys made above: they changed it
        return [{"url": url, "key_present": present[url], "access": self._access(git, url, present[url], version),
                 **({"public_key": publics[url]} if present[url] and url in publics else {})}
                for url in urls]

    def _access(self, git, url, key_present, key_version):
        """Whether the host accepts the repository's deploy key (#198). The relay is asked when the keys
        changed or the last answer is old, never on every poll; only the outcome is kept."""
        if not key_present:
            self.verified.pop(url, None)
            return "none"
        now = self.clock()
        access, when, version = self.verified.get(url, (None, 0, None))
        max_age = VERIFY_RETRY_SECONDS if access == "unreachable" else VERIFY_EVERY_SECONDS
        if access is None or version != key_version or now - when >= max_age:
            fresh = git.verify(url)
            if fresh == "none":
                # The agent knows the key exists, so the relay just has not got it yet (its mounted
                # Secret lags by up to a minute): no verdict, asked again on the next poll.
                self.verified.pop(url, None)
                return access or "unreachable"
            access = fresh
            self.verified[url] = (access, now, key_version)
        return access

    def _report_pods_error(self, code, message):
        """Report a problem that stops every pod, once until something changes."""
        if self.last_pods_report != ("error", code):
            self.last_pods_report = ("error", code)
            self.report_status("error", error=(code, message))

    def _failed(self, version, code, message):
        failures = self.failure[1] + 1 if self.failure and self.failure[0] == version else 1
        delay = min(RETRY_MIN_SECONDS * 2 ** (failures - 1), RETRY_MAX_SECONDS)
        self.failure = (version, failures, self.clock() + delay)
        try:
            self._save_state()
        except OSError:
            log.warning("could not save the retry time; a restart would retry at once")
        self.report_status("error", error=(code, message))

    def _run_selfcheck(self):
        """Run the checks and keep what they said, as `last_selfcheck` and as the return value.
        The `selfcheck.sh --json` object, or None (zero counts are sent) when unusable.
        What is checked follows the mode: the groups file is a chat-mode argument."""
        groups = ["--groups", str(self.cfg.etc_dir / "groups.txt")] if self.cfg.mode == "chat" else []
        command = [str(self.cfg.installer_dir / "selfcheck.sh"), *groups, "--json"]
        self.last_selfcheck = None
        try:
            # selfcheck.sh exits 1 when a check failed, but still prints the object.
            result = subprocess.run(command, stdin=subprocess.DEVNULL, capture_output=True,
                                    timeout=SELFCHECK_TIMEOUT_SECONDS)
            selfcheck = json.loads(result.stdout)
        except (OSError, subprocess.TimeoutExpired, ValueError):
            log.warning("selfcheck.sh gave no usable result")
            return None
        if not _valid_selfcheck(selfcheck):
            log.warning("selfcheck.sh printed an object that does not match Contract 2")
            return None
        self.last_selfcheck = selfcheck
        return selfcheck

    # ---------------------------------------------------------------- reports
    def lockdown_enabled(self):
        """True when the default-deny-egress policy exists (in workspace mode: in the pods namespace).
        False when it is missing or unreadable."""
        namespace = self.cfg.pods_namespace if self.cfg.mode == "workspaces" else self.cfg.namespace
        try:
            result = subprocess.run(
                [self.cfg.kubectl, "-n", namespace, "get", "networkpolicy", "default-deny-egress"],
                capture_output=True, timeout=30)
        except (OSError, subprocess.TimeoutExpired):
            return False
        return result.returncode == 0

    def hardware(self):
        """The machine's hardware facts, or None. A test seam: tests replace this method."""
        return collect_hardware(self.cfg.disk_path)

    def chat_url(self):
        """Where the chat app is reachable, or None. A test seam: tests replace this method."""
        return collect_chat_url(self.cfg.chat_port)

    def ssh_host(self):
        """The address the pods' SSH ports are reached at, or None. A test seam: tests replace it."""
        return collect_machine_address()

    def machine_key(self):
        """Contract 2 `machine_key`: the machine key's recipient and fingerprint, or None while it
        cannot be made or read (logged once, tried again at the next report). The key is made the
        first time, never replaced (ADR 16). A test seam: tests replace this method."""
        if self.reported_machine_key is None:
            try:
                recipient = machine_key_module.ensure(
                    self.cfg.etc_dir, os.environ.get("PRIVATE_AI_AGE_KEYGEN", "age-keygen"))
            except machine_key_module.MachineKeyError as error:
                if not self.machine_key_failed:
                    log.error("no machine key, so none is reported: %s", error)
                self.machine_key_failed = True
                return None
            self.reported_machine_key = {"recipient": recipient,
                                         "fingerprint": machine_key_module.fingerprint(recipient)}
        return self.reported_machine_key

    def report_status(self, state, error=None):
        """Send a status report. `error` is (code, message). A revoked agent reports nothing.
        Every report carries what the self-checks last said."""
        if self.revoked:
            return
        body = {
            "applied_version": self.applied_version(),
            "state": state,
            "error": ({"code": error[0], "message": error[1][:MAX_ERROR_MESSAGE]} if error else None),
            "agent_version": self.cfg.agent_version,
            "chart_version": self.cfg.chart_version,
            # Reported by the machine, not proof. What the checks last said, or, before any has
            # run (and after one that gave nothing usable): zero counts.
            "selfcheck": self.last_selfcheck or {
                "passed": 0, "failed": 0, "skipped": 0,
                "lockdown_enabled": self.lockdown_enabled(), "checks": []},
            "mode": self.cfg.mode,
        }
        # Which release package the machine runs, so the dashboard can say whether it is behind the
        # one it offers (ADR 9). Left out when it was installed from a checkout: there is no release
        # to name, and an empty one is not a version the contract accepts.
        if self.cfg.release_version:
            body["release_version"] = self.cfg.release_version
        # Facts about the machine, never client content. Left out when they cannot be read.
        hardware = self.hardware()
        if hardware:
            body["hardware"] = hardware
        # An address, so the dashboard's Open chat link follows the machine when its IP changes.
        chat_url = self.chat_url() if self.cfg.mode == "chat" else None
        if chat_url:
            body["chat_url"] = chat_url
        # Workspace mode: how each pod is, once they have been read.
        if self.cfg.mode == "workspaces" and self.pod_statuses is not None:
            body["pods"] = self.pod_statuses
        # Workspace mode: whether each repository has its deploy key on the server, never the key.
        if self.cfg.mode == "workspaces" and self.repo_statuses is not None:
            body["repos"] = self.repo_statuses
        # Workspace mode with previews: how each one is, once the wanted list was read. Fixed words
        # and numbers only, never what a preview printed.
        if self.cfg.mode == "workspaces" and self.preview_statuses is not None:
            body["previews"] = self.preview_statuses
        # Workspace mode with a model gateway: tokens per day, pod and model. Counts and names only.
        if self.cfg.mode == "workspaces" and self.usage is not None:
            body["usage"] = self.usage
        # Workspace mode: the hosts the egress proxy refused each pod, over the last 7 days, once its log
        # was read (#315). Host names, pod ids, counts and times only.
        if self.cfg.mode == "workspaces" and self.blocked is not None:
            body["blocked"] = self.blocked
        # Workspace mode: the public half of the machine key, for an administrator to confirm. The
        # private half never leaves its file.
        machine_key = self.machine_key() if self.cfg.mode == "workspaces" else None
        if machine_key:
            body["machine_key"] = machine_key
        # Workspace mode: what was done with each sealed secret, once they were listed, and with each
        # application secret. Kinds, names, versions and states, never a value.
        if self.cfg.mode == "workspaces" and (self.secret_statuses is not None
                                              or self.application_secret_statuses is not None
                                              or self.mcp_token_statuses is not None):
            body["secrets"] = [*(self.secret_statuses or []), *(self.application_secret_statuses or []),
                               *(self.mcp_token_statuses or [])]
        key = self._key()
        if key is None:
            return
        try:
            status, _ = _request(self.cfg, "POST", "/api/agent/status", body, key=key)
        except OSError as err:
            log.warning("could not send the status report: %s", err.__class__.__name__)
            return
        if status == 401:
            self._mark_revoked()
        elif status != 204:
            log.warning("unexpected answer %s to the status report", status)

    def run(self):
        self.report_status("ok")
        while True:
            wait = self.poll_once()
            if self.replaced_itself:
                # The new release is installed and its agent is on disk. Stop: systemd restarts the
                # service (Restart=always) and the new code reports in, with its own version.
                log.info("stopping so the service restarts on the new release")
                return
            time.sleep(wait)


def git_key_command(args):
    """`git-key add|remove|list`: the deploy keys the git relay uses (ADR 8). Needs kubectl, not the
    dashboard. The key is read on stdin and only ever goes to kubectl on stdin."""
    git = git_access.GitAccess(os.environ.get("PRIVATE_AI_KUBECTL", "kubectl"))
    try:
        if args.action == "list":
            for url in git.list_keys():
                print(url)
            return 0
        if not args.url:
            print(f"git-key {args.action}: give the repository's address, as in the role", file=sys.stderr)
            return 2
        if args.action == "remove":
            if not git.remove_key(args.url):
                print(f"git-key: no deploy key for {args.url}", file=sys.stderr)
                return 1
            print(f"Deploy key removed for {args.url}. The git relay stops using it within about a minute.")
            return 0
        host = git_access.deploy_key_host(args.url)  # before anything is read or run
        private_key = sys.stdin.read() if args.action == "add" else None
        if args.known_hosts:
            host_keys = git_access.known_hosts_lines(Path(args.known_hosts).read_text().splitlines())
        else:
            # Trust on first use, by the administrator: they compare the fingerprints printed below.
            host_keys = git_access.scan_host_keys(host, os.environ.get("PRIVATE_AI_SSH_KEYSCAN", "ssh-keyscan"))
            if not host_keys:
                print(f"git-key: could not read the host keys of {host} (ssh-keyscan); "
                      "pass them with --known-hosts", file=sys.stderr)
                return 1
        if args.action == "generate":
            public_key, made = git.generate_key(args.url, host_keys, replace=args.replace,
                                                keygen=os.environ.get("PRIVATE_AI_SSH_KEYGEN", "ssh-keygen"))
            if not made:
                print(f"Deploy key kept for {args.url}: it already has one (use --replace for a new pair).")
            else:
                print(f"Deploy key made for {args.url}. The git relay uses it within about a minute.")
            print("Public key, to add on the repository's deploy key settings:" if public_key else
                  "This key was added with git-key add: its public half is not kept here.")
            if public_key:
                print(public_key)
            return 0
        git.add_key(args.url, private_key, host_keys)
    except (git_access.DeployKeyError, git_access.GitAccessError, OSError, subprocess.TimeoutExpired) as error:
        print(f"git-key: {error}", file=sys.stderr)
        return 1
    print(f"Deploy key saved for {args.url}. The git relay uses it within about a minute.")
    print(f"Host keys of {host}: compare with the fingerprints {host} publishes.")
    for line in host_keys:
        print(f"  {git_access.fingerprint(line)}  {line.split()[1]}")
    return 0


# Previews (#236, docs/specs/previews.md §6.7): the tunnel's namespace and Secret, and the replicas
# of its two Deployments once the token exists. They must match chart/templates/previews.yaml.
TUNNEL_NAMESPACE = previews_module.TUNNEL_NAMESPACE
TUNNEL_SECRET = previews_module.TUNNEL_SECRET
TUNNEL_REPLICAS = {"cloudflared": 2, "preview-router": 1}
TUNNEL_TOKEN_MAX = 4096


def tunnel_command(args):
    """`tunnel set-token`: the Cloudflare tunnel's token, read on stdin. It only ever goes to kubectl
    on stdin, with create or replace: apply would copy it into an annotation (as for deploy keys,
    ADR 8). The dashboard never sees it."""
    token = sys.stdin.read().strip()
    if not token or len(token) > TUNNEL_TOKEN_MAX or any(c.isspace() for c in token):
        print("tunnel set-token: give the tunnel token on stdin, as Cloudflare shows it "
              "(one word, no spaces)", file=sys.stderr)
        return 2
    kubectl = os.environ.get("PRIVATE_AI_KUBECTL", "kubectl")

    def run(*arguments, stdin=None):
        return subprocess.run([kubectl, *arguments], input=stdin, capture_output=True,
                              timeout=git_access.KUBECTL_TIMEOUT_SECONDS)

    try:
        if run("get", "namespace", TUNNEL_NAMESPACE).returncode != 0:
            print(f"tunnel set-token: no namespace {TUNNEL_NAMESPACE} on this machine: previews need the "
                  "workspaces stack, installed with previews on (install.sh --mode workspaces)", file=sys.stderr)
            return 1
        found = run("-n", TUNNEL_NAMESPACE, "get", "secret", TUNNEL_SECRET,
                    "-o", "go-template={{.metadata.resourceVersion}}")
        if found.returncode != 0 and b"NotFound" not in found.stderr:
            print("tunnel set-token: could not read the tunnel's Secret", file=sys.stderr)
            return 1
        secret = {"apiVersion": "v1", "kind": "Secret", "type": "Opaque",
                  "metadata": {"name": TUNNEL_SECRET, "namespace": TUNNEL_NAMESPACE,
                               "labels": {"app.kubernetes.io/managed-by": "podded-agent",
                                          "podded/component": "tunnel"}},
                  "data": {"token": base64.b64encode(token.encode()).decode()}}
        saved = run("-n", TUNNEL_NAMESPACE, "replace" if found.returncode == 0 else "create", "-f", "-",
                    stdin=json.dumps(secret).encode())
        if saved.returncode != 0:
            # kubectl's own message, which names the object, never its data.
            print("tunnel set-token: could not save the token: "
                  + saved.stderr.decode("utf-8", "replace").strip()[-400:], file=sys.stderr)
            return 1
        for name, replicas in TUNNEL_REPLICAS.items():
            if run("-n", TUNNEL_NAMESPACE, "scale", "deployment", name, f"--replicas={replicas}").returncode != 0:
                print(f"tunnel set-token: the token is saved, but {name} could not be started: "
                      "run install.sh again", file=sys.stderr)
                return 1
        # cloudflared reads the token only when it starts: a new one needs new pods.
        if found.returncode == 0 and run("-n", TUNNEL_NAMESPACE, "rollout", "restart", "deployment",
                                         "cloudflared").returncode != 0:
            print("tunnel set-token: the token is saved, but cloudflared could not be restarted: "
                  f"kubectl -n {TUNNEL_NAMESPACE} rollout restart deployment cloudflared", file=sys.stderr)
            return 1
    except (OSError, subprocess.TimeoutExpired) as error:
        print(f"tunnel set-token: could not run kubectl: {error.__class__.__name__}", file=sys.stderr)
        return 1
    print("Tunnel token saved. The tunnel connects to Cloudflare within about a minute: "
          f"kubectl -n {TUNNEL_NAMESPACE} logs deploy/cloudflared")
    return 0


def machine_key_command():
    """`machine-key`: the machine key's fingerprint, for an administrator to compare with the one on the
    dashboard's Keys & access page before confirming it there (ADR 16). Makes the key when there is none
    yet, as the agent would, and never replaces one. Prints the public half only."""
    try:
        recipient = machine_key_module.ensure(Path(os.environ.get("PRIVATE_AI_ETC", "/etc/private-ai")),
                                              os.environ.get("PRIVATE_AI_AGE_KEYGEN", "age-keygen"))
    except machine_key_module.MachineKeyError as error:
        print(f"machine-key: {error}", file=sys.stderr)
        return 1
    print(f"Fingerprint: {machine_key_module.fingerprint(recipient)}")
    print(f"Public key:  {recipient}")
    print("Compare the fingerprint, group by group, with the one on the dashboard's Keys & access page "
          "before confirming it there.")
    return 0


def secret_command(args):
    """`secret set|remove|list`: secrets set on the machine (#289, ADR 16 §11), which never pass through
    a browser or the dashboard and win over one entered there. The value is read on stdin, never an
    argument, and never printed."""
    etc_dir = Path(os.environ.get("PRIVATE_AI_ETC", "/etc/private-ai"))
    try:
        if args.action == "list":
            return _list_secrets(etc_dir)
        # An MCP token is one developer's, for their pod (#347, ADR 20): kept under the server's and the
        # pod's name, as the one sealed in a browser is.
        name, shown = args.name, f"{args.kind} {args.name}"
        if args.pod is not None:
            if args.kind != machine_secrets.MCP_TOKEN:
                print(f"secret {args.action}: --pod is for an {machine_secrets.MCP_TOKEN} only", file=sys.stderr)
                return 2
            if not POD_ID_PATTERN.fullmatch(args.pod):
                print(f"secret {args.action}: --pod is a pod's id, as in the settings, such as alice-backend",
                      file=sys.stderr)
                return 2
            name, shown = mcp_relay.token_name(args.name, args.pod), f"{shown} of the pod {args.pod}"
        if args.action == "remove":
            why = machine_secrets.naming_refusal(args.kind, name)
            if why is not None:
                print(f"secret remove: {why}", file=sys.stderr)
                return 2
            if not machine_secrets.remove(etc_dir, args.kind, name):
                print(f"secret remove: no {shown} is set on the machine", file=sys.stderr)
                return 1
            print(f"{shown} removed from the machine. At its next poll, within about a minute, the "
                  "agent uses the one entered in the dashboard instead, if there is one.")
            return 0
        hosts = [host.lower() for host in args.destination]
        servers = None
        if args.kind == machine_secrets.MCP_TOKEN:
            if args.pod is None:
                print(f"secret set: an {machine_secrets.MCP_TOKEN} is one developer's, for their pod: add --pod "
                      "<pod id>. There is none for the whole installation.", file=sys.stderr)
                return 2
            # For a server of the tool catalog this release ships, at its host (#346).
            servers = _mcp_servers()
            if servers is None:
                return 1
        # The arguments first: nobody is asked for a key that would be refused anyway.
        why = machine_secrets.refusal(args.kind, args.name, hosts, servers)
        if why is None and args.pod is not None and args.pod not in _applied_pods(etc_dir):
            # A token is removed with its pod, so it is set for one this machine has.
            why = f"there is no pod {args.pod} in the settings this machine applied: create the pod first"
        if why is None:
            # Typed on a terminal, it is not echoed; piped, it is read as it comes. Never an argument,
            # so never in the shell's history or the process list.
            value = (getpass.getpass(f"{shown} (not shown): ") if sys.stdin.isatty()
                     else sys.stdin.read()).strip()
            why = machine_secrets.value_refusal(args.kind, value)
        if why is not None:
            print(f"secret set: {why}", file=sys.stderr)
            return 2
        destination = machine_secrets.destination(args.kind, hosts)
        machine_secrets.put(etc_dir, args.kind, name, destination, value)
    except sealed_secrets.SealedSecretsError as error:
        print(f"secret {args.action}: {error}", file=sys.stderr)
        return 1
    pod_option = f" --pod {args.pod}" if args.pod is not None else ""
    print(f"{shown} set on the machine, for {_hosts_text(destination)}. The agent uses it from its "
          "next poll, within about a minute, instead of any entered in the dashboard. Run secret set again to "
          f"replace it, or secret remove {args.kind} {args.name}{pod_option} to take it off.")
    if args.kind == machine_secrets.APPLICATION_SECRET:
        # ADR 17 §7: the value is the machine's, its placeholder and roles the settings'.
        print(f"The pods get it only while the settings have an application secret named {args.name}: its "
              "placeholder and its roles come from there, and its value goes only to the bound hosts both name.")
    if args.kind == machine_secrets.MCP_TOKEN:
        print(f"The MCP relay holds it, never a pod, and calls {args.name} with it for the pod {args.pod} only, "
              f"while its role names {args.name}: {args.name} shows each call as the token's owner. It is removed "
              "with the pod.")
    return 0


def _applied_pods(etc_dir):
    """The ids of the pods of the settings this machine last applied, none when it applied none."""
    try:
        saved = json.loads((Path(etc_dir) / "workspace.json").read_text())
        return {pod["id"] for pod in saved["settings"]["pods"]}
    except (OSError, ValueError, KeyError, TypeError):
        return set()


def _mcp_servers():
    """{name: host} of the MCP servers of the tool catalog next to the agent, or None (said on stderr) when it
    cannot be read."""
    path = Path(os.environ.get("PRIVATE_AI_TOOL_CATALOG", Config.tool_catalog))
    try:
        servers = mcp_relay.catalog_servers(json.loads(path.read_text()))
    except (OSError, ValueError, AttributeError, mcp_relay.McpRelayError) as error:
        print(f"secret set: cannot read the MCP servers of the tool catalog at {path}: "
              f"{error.__class__.__name__}", file=sys.stderr)
        return None
    return {name: server["host"] for name, server in servers.items()}


def _date(text):
    """An argparse type: a calendar date, YYYY-MM-DD."""
    try:
        if not re.fullmatch(r"\d{4}-\d\d-\d\d", text):
            raise ValueError
        datetime.date.fromisoformat(text)
    except ValueError:
        raise argparse.ArgumentTypeError(f"not a date (YYYY-MM-DD): {text}") from None
    return text


def audit_command(args):
    """`audit export`: the machine's audit log (#154) of a period, for an administrator to hand to an
    auditor. Reads the files only (root): needs neither the dashboard nor the cluster."""
    if args.until is not None and args.until < args.since:
        print("--until is before --since", file=sys.stderr)
        return 2
    folder = Path(os.environ.get("PRIVATE_AI_AUDIT_DIR", audit_log.DEFAULT_FOLDER))
    try:
        for line in audit_log.export(folder, args.since, args.until):
            print(line)
    except FileNotFoundError:
        print(f"no audit log in {folder}", file=sys.stderr)
        return 1
    except PermissionError:
        print(f"cannot read the audit log in {folder}: run this as root", file=sys.stderr)
        return 1
    except (OSError, UnicodeDecodeError) as error:
        print(f"could not read the audit log in {folder}: {error.__class__.__name__}", file=sys.stderr)
        return 1
    return 0


def _hosts_text(destination):
    """One destination, or an application secret's bound hosts, as a person reads them."""
    if isinstance(destination, str):
        return destination
    return destination[0] if len(destination) == 1 else f"{', '.join(destination[:-1])} and {destination[-1]}"


def _list_secrets(etc_dir):
    """`secret list`: each secret this machine holds, where it came from and where it may go, as a
    table. Never a value."""
    set_here = machine_secrets.kept(etc_dir)
    def shown(destination):  # an application secret's is its bound hosts
        return destination if isinstance(destination, str) else ",".join(destination)

    rows = [(kind, name, "machine", shown(destination), "") for kind, name, destination in set_here]
    rows += [(kind, name, "dashboard", shown(destination),
              f"version {version}" + (", not used while one is set on the machine"
                                      if any(row[:2] == (kind, name) for row in set_here) else ""))
             for kind, name, version, destination in sealed_secrets.given(etc_dir)]
    if not rows:
        print("No secret is set on the machine or given by the dashboard.")
        return 0
    # Per kind and name, the machine's first: it is the one used.
    table = [("KIND", "NAME", "SOURCE", "DESTINATION", ""),
             *sorted(rows, key=lambda row: (row[0], row[1], row[2] != "machine"))]
    widths = [max(len(row[column]) for row in table) for column in range(4)]
    for row in table:
        print("  ".join([*(cell.ljust(width) for cell, width in zip(row, widths)), row[4]]).rstrip())
    return 0


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("enroll")
    commands.add_parser("run")
    commands.add_parser("machine-key", help="workspace mode: the machine key's fingerprint, to confirm it "
                                            "in the dashboard (ADR 16)")
    git_key = commands.add_parser("git-key", help="workspace mode: the repositories' deploy keys (ADR 8)")
    git_key.add_argument("action", choices=["add", "generate", "remove", "list"])
    git_key.add_argument("url", nargs="?", help="the repository's https:// address, as in the role")
    git_key.add_argument("--known-hosts", help="the host's known_hosts lines (default: ssh-keyscan)")
    git_key.add_argument("--replace", action="store_true", help="generate: replace an existing key")
    tunnel = commands.add_parser("tunnel", help="workspace mode: the Cloudflare tunnel for previews (#236)")
    tunnel.add_argument("action", choices=["set-token"])
    secret = commands.add_parser("secret", help="workspace mode: a secret set on the machine, never through "
                                                "the dashboard (ADR 16 §11)")
    actions = secret.add_subparsers(dest="action", required=True)
    set_secret = actions.add_parser("set", help="read the value on stdin and keep it on the machine")
    remove_secret = actions.add_parser("remove", help="take it off: the dashboard's applies again, if any")
    actions.add_parser("list", help="each secret's kind, name, source and destination, never its value")
    for action in (set_secret, remove_secret):
        action.add_argument("kind", help="what it is for: provider_key, application_secret or mcp_token")
        action.add_argument("name", help="which one of its kind: gateway, for the provider key; for an "
                                         "application secret, its name in the settings, such as STRIPE_KEY; for "
                                         "an MCP token, its server in the tool catalog, such as linear (with --pod)")
        action.add_argument("--pod", help="for an MCP token: the id of the pod whose developer's token it is")
    set_secret.add_argument("--destination", action="append", default=[],
                            help="a host it may be sent to: the gateway's, for the provider key; for an "
                                 "application secret, each of its bound hosts (repeat the option); for an "
                                 "MCP token, its server's host, such as mcp.linear.app")
    audit = commands.add_parser("audit", help="workspace mode: the machine's audit log (#154)")
    audit_actions = audit.add_subparsers(dest="action", required=True)
    export = audit_actions.add_parser("export", help="print the records of a period as JSON lines")
    export.add_argument("--since", required=True, type=_date, help="the first day, YYYY-MM-DD (UTC)")
    export.add_argument("--until", type=_date, help="the last day, YYYY-MM-DD (UTC; default: the last recorded)")
    args = parser.parse_args(argv)
    if args.command == "audit":
        return audit_command(args)
    if args.command == "git-key":
        return git_key_command(args)
    if args.command == "secret":
        return secret_command(args)
    if args.command == "tunnel":
        return tunnel_command(args)
    if args.command == "machine-key":
        return machine_key_command()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    cfg = Config.from_env()
    if args.command == "enroll":
        token = os.environ.get("PRIVATE_AI_ENROLLMENT_TOKEN") or sys.stdin.readline().strip()
        try:
            enroll(cfg, token)
        except EnrollmentError as error:
            print(f"enrollment failed: {error}", file=sys.stderr)
            return 1
        return 0
    Agent(cfg).run()


if __name__ == "__main__":
    sys.exit(main())
