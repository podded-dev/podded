#!/usr/bin/env bash
# Runs the served /install.sh against fake curl, sha256sum, uname and id, in a sandbox.
# Usage: lib/install-script/install-script.test.sh   (from the dashboard folder; needs node 22)
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
STATE="$(mktemp -d)"
trap 'rm -rf "$STATE"' EXIT
fails=0
check() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: expected '$3', got '$2'"; fails=$((fails+1)); fi; }

# A release tarball with the real layout (see release/build_release.py): one top-level folder,
# private-ai-<version>/, holding installer/ and agent/. installer/install.sh records how it was started.
REL="$STATE/rel/private-ai-1.2.3"; mkdir -p "$REL/installer" "$REL/agent"
cat > "$REL/installer/install.sh" <<'F'
#!/usr/bin/env bash
echo "$0 $*" > "$STATE/install-argv"
cat > "$STATE/install-stdin"
F
chmod +x "$REL/installer/install.sh"; echo agent > "$REL/agent/private_ai_agent.py"
tar -czf "$STATE/release.tar.gz" -C "$STATE/rel" private-ai-1.2.3
# A package without the agent file, for the completeness check.
mkdir -p "$STATE/rel2/private-ai-1.2.3/installer"; cp "$REL/installer/install.sh" "$STATE/rel2/private-ai-1.2.3/installer/"
tar -czf "$STATE/noagent.tar.gz" -C "$STATE/rel2" private-ai-1.2.3
SHA="$(shasum -a 256 "$STATE/release.tar.gz" | cut -d' ' -f1)"

BIN="$STATE/bin"; mkdir -p "$BIN"
cat > "$BIN/uname" <<'F'
#!/usr/bin/env bash
case "$1" in -s) echo "${FAKE_OS:-Linux}" ;; -m) echo "${FAKE_CPU:-x86_64}" ;; esac
F
cat > "$BIN/id" <<'F'
#!/usr/bin/env bash
[ "${1:-}" = "-u" ] && { echo "${FAKE_UID:-0}"; exit 0; }
exec /usr/bin/id "$@"
F
# Fake curl: records its arguments, swallows stdin if told to (like a careless child would), and
# "downloads" the tarball. FAKE_TARBALL picks which file is served.
cat > "$BIN/curl" <<'F'
#!/usr/bin/env bash
echo "curl $*" >> "$STATE/curl-calls"
[ -z "${FAKE_CURL_READS_STDIN:-}" ] || cat > /dev/null
out=""; while [ $# -gt 0 ]; do [ "$1" = "-o" ] && out="$2"; shift; done
cp "${FAKE_TARBALL:-$STATE/release.tar.gz}" "$out"
F
printf '#!/usr/bin/env bash\nexec shasum -a 256 "$@"\n' > "$BIN/sha256sum"
chmod +x "$BIN"/*

# build_script <sha256>: the bootstrap script as the dashboard would serve it for that checksum.
build_script() {
  (cd "$HERE/../.." && node --experimental-strip-types --no-warnings -e '
import("./lib/install-script/build.ts").then((m) => process.stdout.write(m.buildInstallScript({
  version: "1.2.3", sha256: process.argv[1], baseUrl: "https://releases.example.com/p",
  dashboardUrl: "https://dash.example" })))' "$1")
}
SCRIPT="$STATE/install.sh"; build_script "$SHA" > "$SCRIPT"

printf 'ID=ubuntu\nVERSION_ID="24.04"\n' > "$STATE/os-release"
export STATE PATH="$BIN:$PATH"
export PRIVATE_AI_RELEASE_ROOT="$STATE/root" PRIVATE_AI_OS_RELEASE="$STATE/os-release"
FINAL="$STATE/root/1.2.3"

# run_script [args...]: pipes the script into bash, like `curl | sudo bash -s -- args`.
run_script() { rm -f "$STATE/install-argv" "$STATE/install-stdin"; cat "$SCRIPT" | bash -s -- "$@" >"$STATE/out" 2>&1 || return 1; }
fresh() { rm -rf "$STATE/root" "$STATE/curl-calls"; unset FAKE_OS FAKE_CPU FAKE_UID FAKE_TARBALL FAKE_CURL_READS_STDIN PRIVATE_AI_ALLOW_UNSUPPORTED || true; }
refused() { # $1 = name, $2 = message fragment
  check "$1: refuses" "$(run_script && echo ran || echo refused)" "refused"
  check "$1: says why" "$(grep -c "$2" "$STATE/out" || true)" "1"
  check "$1: nothing downloaded" "$(test -e "$STATE/curl-calls" && echo yes || echo no)" "no"
}

check "bash -n"      "$(bash -n "$SCRIPT" && echo ok)" "ok"
check "shellcheck"   "$(shellcheck "$SCRIPT" && echo ok)" "ok"

fresh; run_script --agent-token enr_x
check "installs from the stable folder"   "$(cut -d' ' -f1 "$STATE/install-argv")" "$FINAL/installer/install.sh"
check "hands off the baked-in dashboard"  "$(cut -d' ' -f2- "$STATE/install-argv")" "--dashboard-url https://dash.example --agent-token enr_x"
check "downloads over https only"         "$(grep -c "curl --proto =https --tlsv1.2 .* https://releases.example.com/p/v1.2.3/private-ai-1.2.3.tar.gz" "$STATE/curl-calls")" "1"
check "agent sits next to the installer"  "$(cat "$FINAL/agent/private_ai_agent.py")" "agent"
check "temporary folder is gone"          "$(ls -A "$STATE/root")" "1.2.3"
check "token is not on disk"              "$(grep -rl enr_x "$STATE/root" || true)" ""

fresh; run_script --dashboard-url https://mine.example
check "an explicit dashboard url comes last (wins)" "$(cut -d' ' -f2- "$STATE/install-argv")" "--dashboard-url https://dash.example --dashboard-url https://mine.example"

fresh; run_script; : > "$STATE/curl-calls"; run_script
check "re-run: no second download"        "$(wc -c < "$STATE/curl-calls" | tr -d ' ')" "0"
check "re-run: installer still starts"    "$(test -s "$STATE/install-argv" && echo yes || echo no)" "yes"

fresh; export FAKE_TARBALL="$STATE/bad.tar.gz"; echo tampered > "$FAKE_TARBALL"
check "checksum mismatch aborts" "$(run_script && echo ran || echo refused)" "refused"
check "mismatch: clear message"  "$(grep -c "does not match its checksum" "$STATE/out")" "1"
check "mismatch: installer never started" "$(test -e "$STATE/install-argv" && echo yes || echo no)" "no"
check "mismatch: nothing left behind"     "$(ls -A "$STATE/root")" ""

fresh; export FAKE_TARBALL="$STATE/noagent.tar.gz"
GOOD_SCRIPT="$SCRIPT"; SCRIPT="$STATE/install-noagent.sh"
build_script "$(shasum -a 256 "$FAKE_TARBALL" | cut -d' ' -f1)" > "$SCRIPT"
check "package without the agent is refused" "$(run_script && echo ran || echo refused)" "refused"
check "incomplete package: clear message"    "$(grep -c "does not contain the installer" "$STATE/out")" "1"
check "incomplete package: nothing left"     "$(ls -A "$STATE/root")" ""
SCRIPT="$GOOD_SCRIPT"

fresh; export FAKE_OS=Darwin;  refused "wrong OS" "Linux is required"
fresh; export FAKE_CPU=armv7l; refused "wrong CPU" "x86_64 or aarch64"
fresh; export FAKE_CPU=x86_64;  check "x86_64 is accepted"  "$(run_script && echo ran || echo refused)" "ran"
fresh; export FAKE_CPU=aarch64; check "aarch64 is accepted" "$(run_script && echo ran || echo refused)" "ran"
export FAKE_CPU=x86_64
fresh; export FAKE_UID=1000;   refused "not root" "as root"
fresh; printf 'ID=ubuntu\nVERSION_ID="22.04"\n' > "$STATE/os-release"; refused "wrong Ubuntu" "Ubuntu 24.04"
export PRIVATE_AI_ALLOW_UNSUPPORTED=1
check "PRIVATE_AI_ALLOW_UNSUPPORTED=1 lets it through" "$(run_script && echo ran || echo refused)" "ran"
printf 'ID=ubuntu\nVERSION_ID="24.04"\n' > "$STATE/os-release"

fresh; mkdir "$STATE/nocurl"; for t in uname id tar sha256sum bash cat cut head sed tr mktemp mkdir rm mv dirname; do ln -sf "$(command -v $t)" "$STATE/nocurl/$t"; done
check "missing tool refuses" "$(cat "$SCRIPT" | PATH="$STATE/nocurl" "$(command -v bash)" -s >"$STATE/out" 2>&1 && echo ran || echo refused)" "refused"
check "names the missing tool" "$(grep -c "'curl' is required" "$STATE/out")" "1"

# curl | bash: a child that reads stdin must not swallow the rest of the script.
fresh; export FAKE_CURL_READS_STDIN=1
check "a child that reads stdin cannot eat the script" "$(run_script && echo ran || echo refused)" "ran"
check "the installer got an empty stdin" "$(wc -c < "$STATE/install-stdin" | tr -d ' ')" "0"

# A truncated download never runs half a script.
fresh; head -n 40 "$SCRIPT" | bash -s >"$STATE/out" 2>&1 || true
check "truncated script does nothing" "$(test -e "$STATE/curl-calls" && echo yes || echo no)" "no"

exit $((fails > 0))
