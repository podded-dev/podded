#!/usr/bin/env python3
"""The git relay (ADR 8): pods reach their role's repositories through it, and the deploy keys never
enter a pod.

A pod's git runs base/git-relay-ssh as its SSH command. The helper sends one line, then the git
protocol stream:

    podded-git-relay 1 <pod id or pv.<preview id>> <token> <git-upload-pack|git-receive-pack> '/<host>/<path>'

The relay checks the pod's token and that https://<host>/<path> is a repository of its role (a push
needs `write`), then runs `ssh git@<host> "<command> '<path>'"` with that repository's deploy key and
passes the stream both ways. A refusal is sent as a git error packet, so git prints it.

What the agent gives it (agent/git_access.py), both read at every request so a change needs no restart:
  /etc/git-relay/pods/pods.json   {"pods": {<pod id>: {"token_sha256": ..., "repos": {<url>: read|write}}}}
  /etc/git-relay/keys/            repo-<start of the URL's sha256>: one deploy key per repository,
                                  and known_hosts: the host keys checked on every connection

Standard library only. Logs one line per request on stdout: the pod, the repository, the outcome.
"""
import hashlib
import hmac
import json
import logging
import os
import re
import shlex
import shutil
import socket
import socketserver
import subprocess
import tempfile
import sys
import threading
from pathlib import Path

PORT = 9419  # next to git's own 9418
HEADER_TIMEOUT_SECONDS = 10
VERIFY_TIMEOUT_SECONDS = 30
MAX_HEADER = 1024
CHUNK = 65536

log = logging.getLogger("git-relay")

# A repository address as Contract 1 allows it (contract/README.md, role `repos`), without "https://".
_REPO = r"[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+(?::[0-9]{1,5})?" \
        r"(?!.*/\.\.?(?:/|$))(?:/[A-Za-z0-9._~-]+)+/?"
# The client: a pod's id, or a preview's `pv.<id>`, with a dot no pod id can have (docs/specs/previews.md §6.4).
_HEADER = re.compile(
    rb"podded-git-relay 1 ([a-z](?:[a-z0-9-]{0,38}[a-z0-9])?|pv\.[a-z0-9]{10}) ([0-9a-f]{64}) "
    rb"(git-upload-pack|git-receive-pack) '/(" + _REPO.encode() + rb")'\n")

# Fixed messages: git shows them as "remote error: ...".
UNKNOWN_POD = "unknown pod or wrong token"
NOT_IN_ROLE = "not a repository of this pod's role"  # pod/base/preview-checkout reads it: not_in_role
READ_ONLY = "this repository is read-only for this pod"
NO_KEY = "no deploy key for this repository on the server"
NO_PORT = "a repository address with a port cannot use a deploy key"
NOT_GIT = "not a git request"
HOST_REFUSED = "the repository's host refused the relay (see the git relay's log)"


def key_name(url):
    """The file holding a repository's deploy key. The agent stores keys under the same names."""
    return "repo-" + hashlib.sha256(url.encode()).hexdigest()[:32]


def _error_packet(message):
    """A git pkt-line "ERR <message>": git stops and prints it."""
    data = f"ERR {message}\n".encode()
    return b"%04x" % (len(data) + 4) + data


class Relay:
    def __init__(self, pods_file, keys_dir, ssh="ssh", tmp_dir="/tmp/git-relay"):
        self.pods_file = Path(pods_file)
        self.keys_dir = Path(keys_dir)
        self.ssh = ssh
        # Each key is copied here for one connection: ssh wants a key file only its user can read.
        self.tmp_dir = Path(tmp_dir)
        self.tmp_dir.mkdir(parents=True, exist_ok=True, mode=0o700)

    @staticmethod
    def parse(line):
        """(pod id, token, command, url) from the request line, or None when it is not one."""
        found = _HEADER.fullmatch(line)
        if not found:
            return None
        pod_id, token, command, address = (part.decode() for part in found.groups())
        return pod_id, token, command, f"https://{address}"

    def _pods(self):
        try:
            return json.loads(self.pods_file.read_text())["pods"]
        except (OSError, ValueError, KeyError, TypeError):
            return {}  # nothing from the agent yet: every pod is refused

    def check(self, pod_id, token, command, url):
        """None when the request may go on, else why not (a fixed message)."""
        pod = self._pods().get(pod_id)
        expected = pod.get("token_sha256") if isinstance(pod, dict) else None
        if not isinstance(expected, str) or not hmac.compare_digest(
                hashlib.sha256(token.encode()).hexdigest(), expected):
            return UNKNOWN_POD
        access = (pod.get("repos") or {}).get(url)
        if access not in ("read", "write"):
            return NOT_IN_ROLE
        if command == "git-receive-pack" and access != "write":
            return READ_ONLY
        if _has_port(url):
            return NO_PORT
        if not (self.keys_dir / key_name(url)).is_file():
            return NO_KEY
        return None

    def handle(self, conn):
        conn.settimeout(HEADER_TIMEOUT_SECONDS)
        try:
            line = _read_line(conn)
        except OSError:
            return
        if not line:
            return  # a connection that sent nothing: the readiness probe
        request = self.parse(line)
        if request is None:
            log.info("refused: %s", NOT_GIT)
            conn.sendall(_error_packet(NOT_GIT))
            return
        pod_id, token, command, url = request
        refusal = self.check(*request)
        if refusal:
            log.info("pod=%s repo=%s %s refused: %s", pod_id, url, command, refusal)
            conn.sendall(_error_packet(refusal))
            return
        log.info("pod=%s repo=%s %s allowed", pod_id, url, command)
        conn.settimeout(None)
        self._relay(conn, command, url)

    def _ssh_command(self, key):
        """The fixed ssh command line, up to the host: the deploy key `key` (a file), no ssh_config of
        anyone's, no prompt, and the host key checked against the agent's known_hosts."""
        return [self.ssh, "-F", "/dev/null", "-i", key,
                "-o", "BatchMode=yes", "-o", "IdentitiesOnly=yes",
                "-o", "StrictHostKeyChecking=yes",
                "-o", f"UserKnownHostsFile={self.keys_dir / 'known_hosts'}",
                "-o", "ConnectTimeout=20"]

    def verify(self, url):
        """Whether the host accepts the repository's deploy key (an authenticated `git ls-remote`):
        none (no key), unauthorized (the host refused it), ok, or unreachable. Only this word leaves
        here: ls-remote prints ref names, which are client content, and its output is dropped."""
        if _has_port(url) or not (self.keys_dir / key_name(url)).is_file():
            return "none"
        host, _, path = url.removeprefix("https://").partition("/")
        fd, key = tempfile.mkstemp(dir=self.tmp_dir)
        try:
            with os.fdopen(fd, "wb") as handle:
                handle.write((self.keys_dir / key_name(url)).read_bytes())
            ssh = shlex.join([*self._ssh_command(key), "--"])  # git adds the host and command after
            try:
                result = subprocess.run(
                    ["git", "-c", "protocol.version=0", "-c", "ssh.variant=ssh", "ls-remote", "--quiet",
                     f"git@{host}:{path.rstrip('/')}"],
                    env={**os.environ, "HOME": "/tmp", "GIT_SSH_COMMAND": ssh, "GIT_TERMINAL_PROMPT": "0",
                         "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": "/dev/null"},
                    stdin=subprocess.DEVNULL, capture_output=True, timeout=VERIFY_TIMEOUT_SECONDS)
                outcome = _outcome(result.returncode, result.stderr.decode("utf-8", "replace"))
            except (OSError, subprocess.TimeoutExpired):
                outcome = "unreachable"
        finally:
            os.unlink(key)
        log.info("verify repo=%s: %s", url, outcome)
        return outcome

    def _relay(self, conn, command, url):
        host, _, path = url.removeprefix("https://").partition("/")
        fd, key = tempfile.mkstemp(dir=self.tmp_dir)
        try:
            with os.fdopen(fd, "wb") as handle:  # mkstemp: mode 0600, only this user
                handle.write((self.keys_dir / key_name(url)).read_bytes())
            # A fixed command line: nothing the pod sent reaches it but the checked repository path.
            with subprocess.Popen(
                    [*self._ssh_command(key), "-o", "ServerAliveInterval=30",
                     "--", f"git@{host}", f"{command} '{path.rstrip('/')}'"],
                    stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE) as ssh:
                try:
                    self._pass_stream(conn, ssh, command, url)
                finally:
                    if ssh.poll() is None:  # the pod went away first
                        ssh.kill()
        except OSError as error:
            log.warning("repo=%s %s: relay stopped: %s", url, command, error.__class__.__name__)
        finally:
            os.unlink(key)

    @staticmethod
    def _pass_stream(conn, ssh, command, url):
        """The git stream both ways, until the host's side ends (protocol v0: the server closes first)."""
        threading.Thread(target=_pump_to_ssh, args=(conn, ssh.stdin), daemon=True).start()
        errors = []
        reader = threading.Thread(target=lambda: errors.append(ssh.stderr.read()), daemon=True)
        reader.start()
        sent = False
        while data := ssh.stdout.read1(CHUNK):
            conn.sendall(data)
            sent = True
        code = ssh.wait()
        reader.join(timeout=5)
        if code != 0:
            detail = (errors[0] if errors else b"").decode("utf-8", "replace").strip()[-400:]
            log.warning("repo=%s %s: ssh exited with status %s: %s", url, command, code, detail)
            if not sent:
                conn.sendall(_error_packet(HOST_REFUSED))


def _outcome(code, stderr):
    """ok, unauthorized or unreachable from how `git ls-remote` ended. The text is only read here."""
    if code == 0:
        return "ok"
    # What the hosts say when a key is not registered, or not on this repository (GitHub says
    # "Repository not found" for both, so as not to tell which repositories exist).
    if re.search(r"permission denied|repository not found|access denied|does not appear to be a git repository",
                 stderr, re.I) and not re.search(r"could not resolve|timed out|refused|unreachable", stderr, re.I):
        return "unauthorized"
    return "unreachable"


def _has_port(url):
    """True when the address has a port: the deploy key is for SSH on port 22, not the HTTPS port."""
    return ":" in url.removeprefix("https://").partition("/")[0]


def _read_line(conn):
    line = b""
    while not line.endswith(b"\n") and len(line) < MAX_HEADER:
        data = conn.recv(1)
        if not data:
            break
        line += data
    return line


def _pump_to_ssh(conn, stdin):
    """The pod's side of the stream into ssh, until the pod closes it."""
    try:
        while data := conn.recv(CHUNK):
            stdin.write(data)
            stdin.flush()
    except (OSError, ValueError):
        pass
    finally:
        try:
            stdin.close()
        except OSError:
            pass


class _Handler(socketserver.BaseRequestHandler):
    def handle(self):
        try:
            self.server.relay.handle(self.request)
        finally:
            try:
                self.request.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass


def make_server(address, relay):
    """A threaded TCP server answering each connection with `relay`."""
    socketserver.ThreadingTCPServer.allow_reuse_address = True
    server = socketserver.ThreadingTCPServer(address, _Handler)
    server.daemon_threads = True
    server.relay = relay
    return server


def main(argv=None):
    args = sys.argv[1:] if argv is None else argv
    if args[:1] == ["verify"] and len(args) == 2:
        # `kubectl exec` runs this for the agent: one word on stdout, nothing else.
        relay = Relay(pods_file="/etc/git-relay/pods/pods.json", keys_dir="/etc/git-relay/keys",
                      ssh=shutil.which("ssh") or "ssh",
                      tmp_dir=os.environ.get("TMPDIR", "/tmp") + "/git-relay")
        print(relay.verify(args[1]))
        return
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
    relay = Relay(pods_file="/etc/git-relay/pods/pods.json", keys_dir="/etc/git-relay/keys",
                  ssh=shutil.which("ssh") or "ssh", tmp_dir=os.environ.get("TMPDIR", "/tmp") + "/git-relay")
    server = make_server(("0.0.0.0", PORT), relay)
    log.info("git relay listening on port %s", PORT)
    server.serve_forever()


if __name__ == "__main__":
    main()
