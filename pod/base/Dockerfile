# syntax=docker/dockerfile:1
# The pod's base image: sshd (key only, run as the developer), git and a shell. No AI tool and no
# language runtime: those are tool images, copied in at pod start (see ../README.md).
# The same image runs a preview (PODDED_MODE=preview): preview-checkout and preview-run, which need
# Python 3 and PyYAML to read podded.yaml.

# mise (#356): installs the language versions a project asks for, when they are not the catalog's.
# The fetch stage runs on the build machine whatever the target architecture: it only downloads and
# checks the target's file, so no emulation is needed.
FROM --platform=$BUILDPLATFORM alpine:3.22@sha256:49340b346798875b5592e5d420241f2f9cfba5f47e62ebb1446a1b34734e898f AS mise
# A release at least 14 days old when pinned, as mise.toml asks of what mise itself installs.
ARG MISE_VERSION=2026.12.5
ARG TARGETARCH
# From https://github.com/jdx/mise/releases/download/v$MISE_VERSION/SHASUMS256.txt
RUN set -eu; \
    case "$TARGETARCH" in \
      amd64) arch=x64;   sha=144e9d71401f86e975375a1b466e8ee419f2e0c3f7a5d5d217e436545e1cc624 ;; \
      arm64) arch=arm64; sha=6a229559d0f862ab0d336bea6878fe969b4833c3ee334506fb1c9b20c65365c6 ;; \
    esac; \
    wget -qO /mise "https://github.com/jdx/mise/releases/download/v$MISE_VERSION/mise-v$MISE_VERSION-linux-$arch"; \
    echo "$sha  /mise" | sha256sum -c -

FROM debian:trixie-slim@sha256:a72b4433de1cf7d6bae0c4cee74d0547f58601a643b3375f070c51600d63b6b2

# netcat-openbsd: `nc -X connect` for git over SSH through the egress proxy.
# python3, python3-yaml: the preview's checkout step and runner; python3 and openssl: podded-check.
# libatomic1: the official Node.js build needs it. The tool images bring their files, not their
# libraries: a tool runs against this image's glibc and what is installed here.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      openssh-server git ca-certificates curl netcat-openbsd procps less vim-tiny tmux libatomic1 \
      python3 python3-yaml openssl \
 && rm -rf /var/lib/apt/lists/* /etc/ssh/ssh_host_*

# The developer user, uid 1001 as in the spike (#144).
RUN useradd --uid 1001 --user-group --home-dir /home/dev --shell /bin/bash dev

COPY sshd_config /etc/ssh/sshd_config.pod
COPY entrypoint.sh /usr/local/bin/pod-entrypoint
COPY profile.sh /etc/profile.d/pod.sh
# git reaches the role's repositories through the git relay (ADR 8).
COPY git-relay-ssh /usr/local/bin/git-relay-ssh
COPY gitconfig /etc/gitconfig
# A preview (docs/specs/previews.md §6.2): the checkout init container and the app container's runner.
COPY preview-checkout preview-run /usr/local/bin/
# Application secrets (ADR 17, #308): whether a host works through the secret broker, and if not, why.
COPY podded-check /usr/local/bin/podded-check
# Agent actions (#316, ADR 18): Claude Code exports each tool call to the collector outside the pod. Its
# managed settings, which no user or project setting overrides, root's and read-only for the developer;
# the helper gives the collector the pod's token. Prompts and responses stay switched off.
COPY claude-managed-settings.json /etc/claude-code/managed-settings.json
COPY podded-otel-headers /usr/local/bin/podded-otel-headers
# MCP (#346, ADR 19): Claude Code's one MCP server is the MCP relay, outside the pod, which holds the
# services' tokens. With this file Claude Code loads no other: neither the developer's, nor a project's
# .mcp.json, nor a plugin's. The helper gives the relay the pod's token.
COPY managed-mcp.json /etc/claude-code/managed-mcp.json
COPY podded-mcp-headers /usr/local/bin/podded-mcp-headers
# Codex and OpenCode too (#350, ADR 19), each in the configuration root owns, which the developer's does not
# override. Codex: the relay as a server of the system's configuration, with the same helper, and its
# requirements, which disable any server but that one. OpenCode: its managed configuration, the relay with
# the token read from its file and the policy that removes any other server. JSON has no comment: see ADR 19.
COPY codex-config.toml /etc/codex/config.toml
COPY codex-requirements.toml /etc/codex/requirements.toml
COPY opencode-managed.json /etc/opencode/opencode.json
# Language versions (#356): mise, its configuration for every pod (root's, read-only for the developer),
# and podded-language-version under the name of each command of the catalog's languages, first on PATH
# (shims/). It runs the catalog's version, or the one the project asks for, which mise installs in the
# developer's home; mise/ has mise under the same names, off PATH, for it to run.
COPY --from=mise --chmod=0755 /mise /usr/local/bin/mise
COPY mise.toml /etc/mise/config.toml
COPY podded-language-version /usr/local/bin/podded-language-version
RUN chmod 0755 /usr/local/bin/pod-entrypoint /usr/local/bin/git-relay-ssh \
      /usr/local/bin/preview-checkout /usr/local/bin/preview-run /usr/local/bin/podded-check \
      /usr/local/bin/podded-otel-headers /usr/local/bin/podded-mcp-headers \
      /usr/local/bin/podded-language-version \
 && chmod 0644 /etc/profile.d/pod.sh /etc/gitconfig /etc/claude-code/managed-settings.json \
      /etc/claude-code/managed-mcp.json /etc/mise/config.toml /etc/codex/config.toml /etc/codex/requirements.toml \
      /etc/opencode/opencode.json \
 && chmod 0755 /etc/claude-code /etc/mise /etc/codex /etc/opencode \
 && install -d -m 0755 /opt/tools /usr/local/lib/podded/shims /usr/local/lib/podded/mise \
 && for name in node npm npx python python3 pip pip3 go gofmt; do \
      ln -s /usr/local/bin/podded-language-version "/usr/local/lib/podded/shims/$name"; \
      ln -s /usr/local/bin/mise "/usr/local/lib/podded/mise/$name"; \
    done

# For `kubectl exec`; SSH sessions get theirs from the entrypoint (SetEnv). Podded's shims, then the
# catalog's tools, and last the shims of what mise installed for the developer, which must not hide a
# command. Those never install a version by themselves (MISE_AUTO_INSTALL): it would skip the 14 days.
ENV PATH=/usr/local/lib/podded/shims:/opt/tools/bin:/usr/local/bin:/usr/bin:/bin:/home/dev/.local/share/mise/shims MISE_AUTO_INSTALL=false

USER 1001:1001
EXPOSE 2222
ENTRYPOINT ["/usr/local/bin/pod-entrypoint"]
