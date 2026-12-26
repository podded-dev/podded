# pod-preview-logs: a preview's log, read only, over HTTP on 8081 (docs/specs/previews.md §6.2). The `logs`
# container of a preview pod, next to the application. See server.py.
FROM debian:trixie-slim@sha256:a72b4433de1cf7d6bae0c4cee74d0547f58601a643b3375f070c51600d63b6b2

RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 \
 && rm -rf /var/lib/apt/lists/*

COPY server.py /usr/local/bin/pod-preview-logs
RUN chmod 0755 /usr/local/bin/pod-preview-logs

# The preview's uid: the log is in an emptyDir it shares with the application.
USER 1001:1001
EXPOSE 8081
ENTRYPOINT ["python3", "/usr/local/bin/pod-preview-logs"]
