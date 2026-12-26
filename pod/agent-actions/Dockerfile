# The agent actions collector (#316, ADR 18): receives what a pod's AI agent reports of each tool call
# (OpenTelemetry, OTLP/HTTP JSON) and prints one line per call for the machine's audit log. Runs in its
# own namespace (private-ai-actions), never in a pod's. See collector.py.
FROM debian:trixie-slim@sha256:a72b4433de1cf7d6bae0c4cee74d0547f58601a643b3375f070c51600d63b6b2

RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 \
 && rm -rf /var/lib/apt/lists/*

COPY collector.py /usr/local/bin/agent-actions-collector
RUN chmod 0755 /usr/local/bin/agent-actions-collector

USER 10001:10001
EXPOSE 4318
# -u: each line reaches the container's log as it is printed.
ENTRYPOINT ["python3", "-u", "/usr/local/bin/agent-actions-collector"]
