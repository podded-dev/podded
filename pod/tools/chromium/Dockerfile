# syntax=docker/dockerfile:1
# A headless browser for agents to test what they build (#358): Playwright (its npm packages, which
# need the `node` tool) and the headless Chromium that version of Playwright drives, with the shared
# libraries and the fonts the slim base lacks. Build context: pod/ (see ../../README.md).
# VERSION is Playwright's: it names the one Chromium build it drives, so the two are bumped together.

# What Playwright $VERSION drives: "chromium-headless-shell" in playwright-core's browsers.json
# (`revision`, `browserVersion`). Checked against that file below, so a bump cannot forget them.
ARG CHROMIUM_REVISION=1260
ARG CHROMIUM_VERSION=161.0.8219.4

# The fetch stage runs on the build machine whatever the target architecture: it only downloads,
# checks and unpacks the target's files, so no emulation is needed.
FROM --platform=$BUILDPLATFORM alpine:3.22@sha256:49340b346798875b5592e5d420241f2f9cfba5f47e62ebb1446a1b34734e898f AS fetch
ARG VERSION=1.66.1
ARG CHROMIUM_REVISION
ARG CHROMIUM_VERSION
ARG TARGETARCH
# npm's dist.integrity of each package (sha512, base64), written as hex.
RUN set -eu; \
    modules=/tools/chromium/lib/node_modules; \
    for package in \
      playwright:75cf49322d6650f4e7d2534a9312d940115b155de9536c498e308ac7a98d8b6d22a48237e968d61ac7fe621fc9ec7acbe5dc65e10b51dc6f3dd8afc52da6cc3f \
      playwright-core:94fe5e7c097e8185a29c0c58e7bc3d366af1f38286e714f1c0d90ca7ec328041555c72cb8d222856a46a5b40e02652dc4ddaf8a8e2a3ca2c8c6f7b4b1f124102; do \
      name=${package%%:*}; \
      wget -qO "$name.tgz" "https://registry.npmjs.org/$name/-/$name-$VERSION.tgz"; \
      echo "${package#*:}  $name.tgz" | sha512sum -c -; \
      mkdir -p "$modules/$name"; \
      tar -xzf "$name.tgz" -C "$modules/$name" --strip-components=1; \
    done; \
    tr -d ' \n' < "$modules/playwright-core/browsers.json" | grep -qF \
      "\"name\":\"chromium-headless-shell\",\"revision\":\"$CHROMIUM_REVISION\",\"installByDefault\":true,\"browserVersion\":\"$CHROMIUM_VERSION\"" \
      || { echo "Playwright $VERSION does not drive Chromium $CHROMIUM_VERSION (revision $CHROMIUM_REVISION): see its browsers.json" >&2; exit 1; }
# Chrome for Testing's headless shell, from Google's own bucket; Playwright's download
# (cdn.playwright.dev/builds/cft/) is the same file. Neither publishes a checksum: these are the
# sha256 of the files as downloaded from both on 2026-12-25, which were identical.
RUN set -eu; \
    case "$TARGETARCH" in \
      amd64) arch=linux64;     sha=5a72bbd73f9031eaca95a604d8e0c2a88286bf35109f2036928ca28c0152a430 ;; \
      arm64) arch=linux-arm64; sha=92677b97e77ff53aea4b4711b03521179adb880d199b90ba0b838e17273ec5e9 ;; \
    esac; \
    wget -qO chromium.zip "https://storage.googleapis.com/chrome-for-testing-public/$CHROMIUM_VERSION/$arch/chrome-headless-shell-$arch.zip"; \
    echo "$sha  chromium.zip" | sha256sum -c -; \
    # Where Playwright looks for it, under PLAYWRIGHT_BROWSERS_PATH, with the file that says it is whole.
    browser=/tools/chromium/browsers/chromium_headless_shell-$CHROMIUM_REVISION; \
    mkdir -p "$browser"; \
    unzip -q chromium.zip -d "$browser"; \
    test -f "$browser/chrome-headless-shell-$arch/chrome-headless-shell"; \
    touch "$browser/INSTALLATION_COMPLETE"

# The build stage runs on the target architecture (under emulation when it is not the build machine's):
# it needs the target's own `ldd`. It is the same Debian as the base image, so the same glibc, and the
# libraries it finds run in the base. The list of libraries is produced here by `ldd`, never written.
FROM debian:trixie-slim@sha256:a72b4433de1cf7d6bae0c4cee74d0547f58601a643b3375f070c51600d63b6b2 AS build
ARG CHROMIUM_REVISION
COPY --from=fetch /tools /tools
# The packages Playwright lists for Chromium on Debian 13 (`playwright install-deps --dry-run chromium`),
# and a font: without one a page's text is drawn as empty boxes.
RUN set -eu; \
    apt-get update -qq; \
    apt-get install -y -qq --no-install-recommends \
      libasound2t64 libatk-bridge2.0-0t64 libatk1.0-0t64 libatspi2.0-0t64 libcairo2 libcups2t64 libdbus-1-3 \
      libdrm2 libgbm1 libglib2.0-0t64 libnspr4 libnss3 libpango-1.0-0 libx11-6 libxcb1 libxcomposite1 \
      libxdamage1 libxext6 libxfixes3 libxkbcommon0 libxrandr2 \
      fontconfig-config libfontconfig1 fonts-liberation >/dev/null

# The tool's own commands (bin/) and the wrapper that stands in the browser's place.
COPY tools/chromium/chrome-headless-shell tools/chromium/chromium-headless-shell tools/chromium/playwright /src/
RUN set -eu; \
    out=/tools/chromium; \
    dir=$(echo "$out/browsers/chromium_headless_shell-$CHROMIUM_REVISION"/chrome-headless-shell-linux*); \
    chmod 0755 "$dir/chrome-headless-shell"; \
    mkdir -p "$out/lib" "$out/bin" "$out/etc/fonts" "$out/share/fonts"; \
    # Every library the browser and the libraries it ships need, except glibc's own (the base has the same).
    find "$dir" -maxdepth 1 -type f \( -name chrome-headless-shell -o -name '*.so' -o -name '*.so.*' \) \
      -exec ldd {} + 2>/dev/null > /tmp/ldd.txt || true; \
    # A library ldd could not find, or no output at all, would ship a tool that fails in the pod.
    if grep -q 'not found' /tmp/ldd.txt || ! grep -q 'libnss3.so' /tmp/ldd.txt; then cat /tmp/ldd.txt; exit 1; fi; \
    awk '$2 == "=>" && $3 ~ /^\// {print $3}' /tmp/ldd.txt | sort -u | while read -r so; do \
        real=$(readlink -f "$so"); \
        owner=$(dpkg -S "$real" 2>/dev/null | head -n1 | cut -d: -f1); \
        [ "$owner" = libc6 ] && continue; \
        cp -L "$so" "$out/lib/$(basename "$so")"; \
      done; \
    # NSS loads its modules itself, by name, from beside libnss3.so (libsoftokn3.so, libfreeblpriv3.so,
    # libnssckbi.so): ldd does not see them, so the whole package comes.
    dpkg -L libnss3 | grep -E '\.(so|chk)$' | while read -r so; do cp -L "$so" "$out/lib/"; done; \
    test -f "$out/lib/libsoftokn3.so"; \
    # Fonts: Debian's fontconfig configuration with its links followed, reading the tool's own font
    # folder first, then the ones Debian names (a developer's ~/.fonts among them).
    cp -rL /etc/fonts/fonts.conf /etc/fonts/conf.d "$out/etc/fonts/"; \
    sed -i 's|<dir>/usr/share/fonts</dir>|<dir>/opt/tools/chromium/share/fonts</dir>\n\t&|' "$out/etc/fonts/fonts.conf"; \
    grep -q '<dir>/opt/tools/chromium/share/fonts</dir>' "$out/etc/fonts/fonts.conf"; \
    cp -rL /usr/share/fonts/truetype/liberation "$out/share/fonts/"; \
    # The browser under another name, and in its place a wrapper: whatever starts it (Playwright, from
    # the tool or from a project's own copy, or a developer) gets the libraries, the fonts and --no-sandbox.
    mv "$dir/chrome-headless-shell" "$dir/chrome-headless-shell-bin"; \
    install -m 0755 /src/chrome-headless-shell "$dir/chrome-headless-shell"; \
    # What the `chromium-headless-shell` command runs, whatever the revision and the architecture.
    ln -s "../browsers/${dir#"$out/browsers/"}/chrome-headless-shell" "$out/lib/chrome-headless-shell"; \
    install -m 0755 /src/playwright /src/chromium-headless-shell "$out/bin/"; \
    # The init container copies the tool as another user than root: the archive has files only root reads.
    chmod -R a+rX "$out"

# The image a pod runs as an init container: the tool files, and busybox to copy them.
FROM busybox:1.37@sha256:a7dbc319b1438115a207e11930dc4bb3e643dcb3ec0bdd694bb36cd8fad289ec
COPY --from=build /tools /tools
COPY --chmod=0755 tools/install-tool.sh /install-tool
ENV TOOL=chromium
USER 1001:1001
ENTRYPOINT ["/install-tool"]
