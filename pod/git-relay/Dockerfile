# The git relay (ADR 8): holds the deploy keys, checks each pod's request and talks to the repository's
# host over SSH. Runs in its own namespace (private-ai-git), never in a pod's. See relay.py.
FROM debian:trixie-slim@sha256:a72b4433de1cf7d6bae0c4cee74d0547f58601a643b3375f070c51600d63b6b2

RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 openssh-client git \
 && rm -rf /var/lib/apt/lists/*

# ssh refuses to run for a uid that has no user.
RUN useradd --uid 10001 --user-group --no-create-home --home-dir /tmp --shell /usr/sbin/nologin relay

COPY relay.py /usr/local/bin/git-relay
RUN chmod 0755 /usr/local/bin/git-relay

USER 10001:10001
EXPOSE 9419
ENTRYPOINT ["python3", "/usr/local/bin/git-relay"]
