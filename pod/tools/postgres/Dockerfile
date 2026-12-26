# syntax=docker/dockerfile:1
# PostgreSQL server and client (PGDG packages, which Debian 13 does not ship for major 15), with the
# shared libraries the slim base lacks. Build context: pod/ (see ../../README.md).
# VERSION is the exact release (15.20 is package 15.20-1.pgdg13+N); the major is derived from it. A second
# major is a catalog entry and a build-matrix row, not a code change. PGDG keeps only the latest release of
# a major in its repository, so a build fails, rather than drifts, once the pinned one is replaced.
#
# The build stage runs on the target architecture (under emulation when it is not the build machine's):
# it needs the target's own `ldd`. It is the same Debian as the base image, so the same glibc, and the
# libraries it finds run in the base. The list of libraries is produced here by `ldd`, never written.
FROM debian:trixie-slim@sha256:a72b4433de1cf7d6bae0c4cee74d0547f58601a643b3375f070c51600d63b6b2 AS build
ARG VERSION=15.20
# The PGDG signing key (fingerprint B97B0AFCAA1A47F044F244A07FCC7D46ACCC4CF8), from
# https://www.postgresql.org/media/keys/ACCC4CF8.asc
ARG KEY_SHA256=0144068502a1eddd2a0280ede10ef607d1ec592ce819940991203941564e8e76
RUN set -eu; \
    apt-get update -qq; \
    apt-get install -y -qq --no-install-recommends ca-certificates wget gnupg >/dev/null; \
    wget -qO /tmp/pgdg.asc https://www.postgresql.org/media/keys/ACCC4CF8.asc; \
    echo "$KEY_SHA256  /tmp/pgdg.asc" | sha256sum -c -; \
    gpg --dearmor -o /usr/share/keyrings/pgdg.gpg /tmp/pgdg.asc; \
    echo "deb [signed-by=/usr/share/keyrings/pgdg.gpg] https://apt.postgresql.org/pub/repos/apt trixie-pgdg main" \
      > /etc/apt/sources.list.d/pgdg.list; \
    apt-get update -qq; \
    major=${VERSION%%.*}; \
    apt-get install -y -qq --no-install-recommends "postgresql-$major=$VERSION-*" "postgresql-client-$major=$VERSION-*" >/dev/null

# The files, keeping Debian's layout: the server finds its share/ and lib/ relative to its own binary.
# Commands in bin/ are wrappers that put the tool's lib/ on LD_LIBRARY_PATH, then run the real binary.
RUN set -eu; \
    major=${VERSION%%.*}; \
    pg=/usr/lib/postgresql/$major; \
    out=/tools/postgres; \
    mkdir -p "$out/usr/lib/postgresql" "$out/usr/share/postgresql" "$out/lib" "$out/bin"; \
    cp -a "$pg" "$out/usr/lib/postgresql/"; \
    cp -a "/usr/share/postgresql/$major" "$out/usr/share/postgresql/"; \
    rm -rf "$out/usr/lib/postgresql/$major/lib/bitcode" "$out/usr/lib/postgresql/$major/lib/llvmjit.so" \
           "$out/usr/share/postgresql/$major/man" "$out/usr/share/postgresql/$major/doc"; \
    # Every library any binary or server module needs, except glibc's own (the base has the same).
    find "$pg/bin" "$out/usr/lib/postgresql/$major/lib" -type f \( -perm -u+x -o -name '*.so' \) \
      -exec ldd {} + 2>/dev/null > /tmp/ldd.txt || true; \
    # A library ldd could not find, or no output at all, would ship a tool that fails in the pod.
    if grep -q 'not found' /tmp/ldd.txt || ! grep -q 'libpq.so' /tmp/ldd.txt; then cat /tmp/ldd.txt; exit 1; fi; \
    awk '$2 == "=>" && $3 ~ /^\// {print $3}' /tmp/ldd.txt | sort -u | while read -r so; do \
        real=$(readlink -f "$so"); \
        owner=$(dpkg -S "$real" 2>/dev/null | head -n1 | cut -d: -f1); \
        [ "$owner" = libc6 ] && continue; \
        cp -L "$so" "$out/lib/$(basename "$so")"; \
      done; \
    for bin in "$pg"/bin/*; do \
      name=$(basename "$bin"); \
      printf '%s\n' '#!/bin/sh' \
        'self=$(readlink -f "$0")' \
        'root=${self%/bin/*}' \
        'LD_LIBRARY_PATH="$root/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"; export LD_LIBRARY_PATH' \
        "exec \"\$root/usr/lib/postgresql/$major/bin/$name\" \"\$@\"" > "$out/bin/$name"; \
      chmod 0755 "$out/bin/$name"; \
    done

# The image a pod runs as an init container: the tool files, and busybox to copy them.
FROM busybox:1.37@sha256:a7dbc319b1438115a207e11930dc4bb3e643dcb3ec0bdd694bb36cd8fad289ec
COPY --from=build /tools /tools
# The `pg` command, the tool's own (the other commands are PostgreSQL's, wrapped above).
COPY --chmod=0755 tools/postgres/pg /tools/postgres/bin/pg
COPY --chmod=0755 tools/install-tool.sh /install-tool
ENV TOOL=postgres
USER 1001:1001
ENTRYPOINT ["/install-tool"]
