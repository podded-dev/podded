# syntax=docker/dockerfile:1
# OpenCode: the single native binary of its GitHub release (a Bun build, no Node needed). Build
# context: pod/ (see ../../README.md).
# The fetch stage runs on the build machine whatever the target architecture: it only downloads,
# checks and unpacks the target's files, so no emulation is needed.
FROM --platform=$BUILDPLATFORM alpine:3.22@sha256:49340b346798875b5592e5d420241f2f9cfba5f47e62ebb1446a1b34734e898f AS fetch
ARG VERSION=2.7.0
ARG TARGETARCH
# From the release's own SHA256SUMS. The glibc builds, not -musl: a tool runs against the base
# image's glibc. x64 is the same file as x64-baseline (no AVX2 needed).
RUN set -eu; \
    case "$TARGETARCH" in \
      amd64) arch=x64;   sha=da3079ad0a80fa2c4c751ac5a14e1d6f7877f2529cbc417a039fe563e7171c60 ;; \
      arm64) arch=arm64; sha=15ed34ebf68256a86b808ccbd99d32e9ab654186487c06d8199acb662edb498a ;; \
    esac; \
    wget -qO opencode.tgz "https://github.com/anomalyco/opencode/releases/download/v$VERSION/opencode-linux-$arch.tar.gz"; \
    echo "$sha  opencode.tgz" | sha256sum -c -; \
    mkdir -p /tools/opencode/bin; \
    tar -xzf opencode.tgz -C /tools/opencode/bin opencode

# The image a pod runs as an init container: the tool files, and busybox to copy them.
FROM busybox:1.37@sha256:a7dbc319b1438115a207e11930dc4bb3e643dcb3ec0bdd694bb36cd8fad289ec
COPY --from=fetch /tools /tools
COPY --chmod=0755 tools/install-tool.sh /install-tool
ENV TOOL=opencode
USER 1001:1001
ENTRYPOINT ["/install-tool"]
