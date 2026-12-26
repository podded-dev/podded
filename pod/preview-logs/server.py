#!/usr/bin/env python3
"""pod-preview-logs: serves a preview's log, read only (docs/specs/previews.md §6.2, §6.9).

The `logs` container of a preview pod. It answers GET and HEAD on `/` with the log file the checkout
step and preview-run write (/var/log/podded/preview.log, a shared emptyDir), and nothing else. Reviewers
reach it as the deployment's `log_url`, through the same tunnel and Cloudflare Access policy as the
preview. The log holds what the client's code printed, so it is plain text a browser will not render or
run. No Kubernetes rights, no state, standard library only.
"""
import http.server
import os
import shutil
import socketserver
import sys
from pathlib import Path

PORT = 8081
CHUNK = 65536
NOTHING_YET = b"The preview has written nothing yet. Reload in a moment.\n"


class _Handler(http.server.BaseHTTPRequestHandler):
    server_version = "pod-preview-logs"
    sys_version = ""

    def do_GET(self):
        self._answer(send_body=True)

    def do_HEAD(self):
        self._answer(send_body=False)

    def _answer(self, send_body):
        if self.path.partition("?")[0] != "/":
            self._send(404, b"Not found: this server has the preview's log only, at /.\n", send_body)
            return
        try:
            log = self.server.log_path.open("rb")
        except FileNotFoundError:
            self._send(200, NOTHING_YET, send_body)
            return
        with log:
            # The size now: what is written while sending waits for the next reload.
            size = os.fstat(log.fileno()).st_size
            self._headers(200, size)
            if send_body:
                shutil.copyfileobj(_Limited(log, size), self.wfile, CHUNK)

    def _send(self, status, body, send_body):
        self._headers(status, len(body))
        if send_body:
            self.wfile.write(body)

    def _headers(self, status, length):
        self.send_response(status)
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Content-Length", str(length))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", "default-src 'none'; sandbox")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()

    def log_message(self, format, *args):
        pass  # the reviewer's requests are not the preview's log


class _Limited:
    """At most `size` bytes of a file."""

    def __init__(self, file, size):
        self.file, self.left = file, size

    def read(self, n):
        data = self.file.read(min(n, self.left))
        self.left -= len(data)
        return data


def make_server(address, log_path):
    socketserver.ThreadingTCPServer.allow_reuse_address = True
    server = http.server.ThreadingHTTPServer(address, _Handler)
    server.daemon_threads = True
    server.log_path = Path(log_path)
    return server


def main():
    path = os.environ.get("PODDED_LOG", "/var/log/podded/preview.log")
    server = make_server(("0.0.0.0", PORT), path)
    print(f"pod-preview-logs: serving {path} on port {PORT}", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    sys.exit(main())
