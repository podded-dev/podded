# syntax=docker/dockerfile:1
# Go (official build). Build context: pod/ (see ../../README.md).
# The fetch stage runs on the build machine whatever the target architecture: it only downloads,
# checks and unpacks the target's files, so no emulation is needed.
FROM --platform=$BUILDPLATFORM alpine:3.22@sha256:49340b346798875b5592e5d420241f2f9cfba5f47e62ebb1446a1b34734e898f AS fetch
ARG VERSION=1.27.4
ARG TARGETARCH
# From https://go.dev/dl/?mode=json
RUN set -eu; \
    case "$TARGETARCH" in \
      amd64) sha=7226736c2339719cda28fbf3a54d71aa63bcefe376e98cef00034268dab24840 ;; \
      arm64) sha=3392582988a273a87ab5043ee1b2c9c17a2c3c00580bf9326c47a2e0aaaeac92 ;; \
    esac; \
    wget -qO go.tar.gz "https://go.dev/dl/go$VERSION.linux-$TARGETARCH.tar.gz"; \
    echo "$sha  go.tar.gz" | sha256sum -c -; \
    mkdir -p /tools/go; \
    tar -xzf go.tar.gz -C /tools/go --strip-components=1

# The image a pod runs as an init container: the tool files, and busybox to copy them.
FROM busybox:1.37@sha256:a7dbc319b1438115a207e11930dc4bb3e643dcb3ec0bdd694bb36cd8fad289ec
COPY --from=fetch /tools /tools
COPY --chmod=0755 tools/install-tool.sh /install-tool
ENV TOOL=go
USER 1001:1001
ENTRYPOINT ["/install-tool"]
