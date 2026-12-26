# Pod image for the spike (#144): sshd, git and Claude Code, run as a non-root user.
# Built on the laptop and loaded with `k3s ctr images import` (no registry): see ../README.md.
FROM node:22-bookworm-slim@sha256:e9f565d32859f0cbfb52125eafe8be39390f24dac302dc3cdf566e8ba3ab21ee

ARG CLAUDE_CODE_VERSION=2.1.325

# netcat-openbsd: `nc -X connect` for git over SSH through the egress proxy.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      openssh-server git ca-certificates curl netcat-openbsd procps less vim-tiny tmux \
 && rm -rf /var/lib/apt/lists/* \
 && npm install -g "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" \
 && npm cache clean --force

# The developer user. uid 1000 is taken by the image's `node` user.
RUN useradd --uid 1001 --user-group --home-dir /home/dev --shell /bin/bash dev

COPY sshd_config /etc/ssh/sshd_config.pod
COPY entrypoint.sh /usr/local/bin/pod-entrypoint
RUN chmod 0755 /usr/local/bin/pod-entrypoint

USER 1001:1001
EXPOSE 2222
ENTRYPOINT ["/usr/local/bin/pod-entrypoint"]
