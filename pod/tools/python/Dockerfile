# syntax=docker/dockerfile:1
# Python (python-build-standalone, relocatable), with pip. Build context: pod/ (see ../../README.md).
# The fetch stage runs on the build machine whatever the target architecture: it only downloads,
# checks and unpacks the target's files, so no emulation is needed.
FROM --platform=$BUILDPLATFORM alpine:3.22@sha256:49340b346798875b5592e5d420241f2f9cfba5f47e62ebb1446a1b34734e898f AS fetch
ARG VERSION=3.14.10
ARG BUILD=20261110
ARG TARGETARCH
# From https://github.com/astral-sh/python-build-standalone/releases/download/$BUILD/SHA256SUMS
RUN set -eu; \
    case "$TARGETARCH" in \
      amd64) arch=x86_64;  sha=c2ff2e97422f5d3896a16e0317fd212ba977bbf2688d93a6f7a03d817506bd30 ;; \
      arm64) arch=aarch64; sha=38fd50f07170adc29d481913d1c30b17ecb538fbe290315fe1f83d84fdd5b694 ;; \
    esac; \
    file="cpython-$VERSION+$BUILD-$arch-unknown-linux-gnu-install_only_stripped.tar.gz"; \
    wget -qO python.tar.gz "https://github.com/astral-sh/python-build-standalone/releases/download/$BUILD/$file"; \
    echo "$sha  python.tar.gz" | sha256sum -c -; \
    mkdir -p /tools/python; \
    tar -xzf python.tar.gz -C /tools/python --strip-components=1

# The image a pod runs as an init container: the tool files, and busybox to copy them.
FROM busybox:1.37@sha256:a7dbc319b1438115a207e11930dc4bb3e643dcb3ec0bdd694bb36cd8fad289ec
COPY --from=fetch /tools /tools
COPY --chmod=0755 tools/install-tool.sh /install-tool
ENV TOOL=python
USER 1001:1001
ENTRYPOINT ["/install-tool"]
