# syntax=docker/dockerfile:1
# Node.js (official build), with npm and npx. Build context: pod/ (see ../../README.md).
# The fetch stage runs on the build machine whatever the target architecture: it only downloads,
# checks and unpacks the target's files, so no emulation is needed.
FROM --platform=$BUILDPLATFORM alpine:3.22@sha256:49340b346798875b5592e5d420241f2f9cfba5f47e62ebb1446a1b34734e898f AS fetch
ARG VERSION=26.13.1
ARG TARGETARCH
# From https://nodejs.org/dist/v$VERSION/SHASUMS256.txt
RUN set -eu; \
    case "$TARGETARCH" in \
      amd64) arch=x64;   sha=5c063e46bab0fbc1c17cc445d7ff129cbdcd0471be6ed83b6ab864f8143bc864 ;; \
      arm64) arch=arm64; sha=89e1853138db51e8b82d3e98ba9c0d3f2956a28e5e55ea1b7e12d25aae92d5dd ;; \
    esac; \
    wget -qO node.tar.xz "https://nodejs.org/dist/v$VERSION/node-v$VERSION-linux-$arch.tar.xz"; \
    echo "$sha  node.tar.xz" | sha256sum -c -; \
    mkdir -p /tools/node; \
    tar -xJf node.tar.xz -C /tools/node --strip-components=1; \
    rm -rf /tools/node/include /tools/node/share/doc

# The image a pod runs as an init container: the tool files, and busybox to copy them.
FROM busybox:1.37@sha256:a7dbc319b1438115a207e11930dc4bb3e643dcb3ec0bdd694bb36cd8fad289ec
COPY --from=fetch /tools /tools
COPY --chmod=0755 tools/install-tool.sh /install-tool
ENV TOOL=node
USER 1001:1001
ENTRYPOINT ["/install-tool"]
