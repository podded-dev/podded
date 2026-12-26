# Minimal egress proxy for the spike (#148 builds the real one): tinyproxy, CONNECT only to the
# allowlisted hostnames, no TLS decryption. The allowlist is a ConfigMap mounted at /etc/tinyproxy/filter.
FROM alpine:3.22@sha256:49340b346798875b5592e5d420241f2f9cfba5f47e62ebb1446a1b34734e898f
RUN apk add --no-cache tinyproxy=1.11.2-r0
COPY tinyproxy.conf /etc/tinyproxy/tinyproxy.conf
USER 65534:65534
EXPOSE 8888
ENTRYPOINT ["tinyproxy", "-d", "-c", "/etc/tinyproxy/tinyproxy.conf"]
