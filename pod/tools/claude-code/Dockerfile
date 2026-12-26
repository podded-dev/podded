# syntax=docker/dockerfile:1
# Claude Code: the native binary from its npm platform package (no Node needed). Proprietary licence:
# see the catalog entry. Build context: pod/ (see ../../README.md).
# The fetch stage runs on the build machine whatever the target architecture: it only downloads,
# checks and unpacks the target's files, so no emulation is needed.
FROM --platform=$BUILDPLATFORM alpine:3.22@sha256:49340b346798875b5592e5d420241f2f9cfba5f47e62ebb1446a1b34734e898f AS fetch
ARG VERSION=2.1.358
ARG TARGETARCH
# npm's dist.integrity of each package (sha512, base64), written as hex.
RUN set -eu; \
    case "$TARGETARCH" in \
      amd64) arch=x64;   sha=849ceaecafa85b02d901ee95969080be4d961376502b26f34af7811376bef550f920240792873e279c2ed5a89a6c9b9369f308987112f62f4241823a2df17528 ;; \
      arm64) arch=arm64; sha=620a7a730050aee0e000124c1ae36a53dbf30647b4e936365e74ba4d6afeecb8107e2292070aabad3166282202755411648c35f99f0e4e8c4032abd4abe71a12 ;; \
    esac; \
    wget -qO claude.tgz "https://registry.npmjs.org/@anthropic-ai/claude-code-linux-$arch/-/claude-code-linux-$arch-$VERSION.tgz"; \
    echo "$sha  claude.tgz" | sha512sum -c -; \
    mkdir -p /tools/claude-code/bin; \
    tar -xzf claude.tgz; \
    mv package/claude /tools/claude-code/bin/claude; \
    mv package/LICENSE.md /tools/claude-code/LICENSE.md

# The image a pod runs as an init container: the tool files, and busybox to copy them.
FROM busybox:1.37@sha256:a7dbc319b1438115a207e11930dc4bb3e643dcb3ec0bdd694bb36cd8fad289ec
COPY --from=fetch /tools /tools
COPY --chmod=0755 tools/install-tool.sh /install-tool
ENV TOOL=claude-code
USER 1001:1001
ENTRYPOINT ["/install-tool"]
