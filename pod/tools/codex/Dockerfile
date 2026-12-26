# syntax=docker/dockerfile:1
# Codex: the native binaries from its npm platform package (no Node needed). Build context: pod/
# (see ../../README.md).
# The fetch stage runs on the build machine whatever the target architecture: it only downloads,
# checks and unpacks the target's files, so no emulation is needed.
FROM --platform=$BUILDPLATFORM alpine:3.22@sha256:49340b346798875b5592e5d420241f2f9cfba5f47e62ebb1446a1b34734e898f AS fetch
ARG VERSION=0.180.0
ARG TARGETARCH
# npm's dist.integrity of each package (sha512, base64), written as hex.
RUN set -eu; \
    case "$TARGETARCH" in \
      amd64) arch=x64;   triple=x86_64-unknown-linux-musl;  sha=27834356eb39a264c22bea2737e6bc28551c5e63f675d737141fc53e292b1907c8539789c8c67fe60bb96efa78f7ef696dbbf1d98c0ee950ccaa64fe6ab73242 ;; \
      arm64) arch=arm64; triple=aarch64-unknown-linux-musl; sha=f1b881aa3e572eb8df0753ca079fd69598ca506850f24a110558b908847083ded95e571dd37f6f8b327780e7ebff7cffd2c51a23ef51c7c19512d4be7ec439b0 ;; \
    esac; \
    wget -qO codex.tgz "https://registry.npmjs.org/@openai/codex/-/codex-$VERSION-linux-$arch.tgz"; \
    echo "$sha  codex.tgz" | sha512sum -c -; \
    tar -xzf codex.tgz; \
    mkdir -p /tools/codex/bin; \
    mv "package/vendor/$triple" /tools/codex/vendor; \
    ln -s ../vendor/bin/codex /tools/codex/bin/codex

# The image a pod runs as an init container: the tool files, and busybox to copy them.
FROM busybox:1.37@sha256:a7dbc319b1438115a207e11930dc4bb3e643dcb3ec0bdd694bb36cd8fad289ec
COPY --from=fetch /tools /tools
COPY --chmod=0755 tools/install-tool.sh /install-tool
ENV TOOL=codex
USER 1001:1001
ENTRYPOINT ["/install-tool"]
