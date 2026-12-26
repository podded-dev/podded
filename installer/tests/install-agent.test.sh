#!/usr/bin/env bash
# Checks the agent wiring of install.sh (enroll_agent, start_agent, install_age, the machine key's
# fingerprint) and uninstall.sh.
# install.sh is sourced (its main() does not run); the agent, systemctl, id, helm, kubectl and apt-get
# are fakes.
# Usage: tests/install-agent.test.sh
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
STATE="$(mktemp -d)"
trap 'rm -rf "$STATE"' EXIT
fails=0
check() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: expected '$3', got '$2'"; fails=$((fails+1)); fi; }

TOKEN="enr_secret_token_value"
BIN="$STATE/bin"; mkdir -p "$BIN"
cat > "$BIN/id" <<'F'
#!/usr/bin/env bash
[ "${1:-}" = "-u" ] && { echo 0; exit 0; }
exec /usr/bin/id "$@"
F
cat > "$BIN/systemctl" <<'F'
#!/usr/bin/env bash
echo "systemctl $*" >> "$STATE/calls"
F
cat > "$BIN/apt-get" <<'F'
#!/usr/bin/env bash
echo "apt-get $*" >> "$STATE/calls"
[ -z "${FAKE_APT_FAILS:-}" ] || exit 100
F
printf '#!/usr/bin/env bash\nexit 1\n' > "$BIN/helm"
printf '#!/usr/bin/env bash\nexit 0\n' > "$BIN/kubectl"
chmod +x "$BIN"/*
# Fake agent: `enroll` records its stdin and the env it got, and writes a key. `machine-key` prints
# what the real one prints (or fails when FAKE_NO_MACHINE_KEY is set) and records where it looked.
cat > "$STATE/agent.py" <<'F'
import os, sys
if sys.argv[1:] == ["machine-key"]:
    open(os.environ["STATE"] + "/machine-key-etc", "w").write(os.environ.get("PRIVATE_AI_ETC", ""))
    if os.environ.get("FAKE_NO_MACHINE_KEY"):
        sys.exit("machine-key: could not run age-keygen: FileNotFoundError")
    print("Fingerprint: 1621 f426 e5da ea78 8939 9243 1d76 9033")
    print("Public key:  age17skzq8ksmgm688agygthln8657rsne7m3cn8dau4gmnaxy4ytuzq6mvg9a")
    print("Compare the fingerprint, group by group, with the one on the dashboard's Keys & access page.")
    sys.exit(0)
open(os.environ["STATE"] + "/enroll-stdin", "w").write(sys.stdin.read())
open(os.environ["STATE"] + "/enroll-url", "w").write(os.environ["PRIVATE_AI_DASHBOARD_URL"])
open(os.environ["STATE"] + "/enroll-argv", "w").write(" ".join(sys.argv[1:]))
open(os.environ["PRIVATE_AI_KEY_PATH"], "w").write("agk_new")
F
echo "# fake pods module" > "$STATE/pods.py"
echo "# fake git access module" > "$STATE/git_access.py"
echo "# fake gateway module" > "$STATE/gateway.py"
echo "# fake previews module" > "$STATE/previews.py"
echo "# fake machine key module" > "$STATE/machine_key.py"
echo "# fake sealed secrets module" > "$STATE/sealed_secrets.py"
echo "# fake machine secrets module" > "$STATE/machine_secrets.py"
echo "# fake secret broker module" > "$STATE/secret_broker.py"
echo "# fake blocked hosts module" > "$STATE/blocked_hosts.py"
echo "# fake audit log module" > "$STATE/audit_log.py"
echo "# fake pod logs module" > "$STATE/pod_logs.py"
echo "# fake agent actions module" > "$STATE/agent_actions.py"
echo "# fake MCP relay module" > "$STATE/mcp_relay.py"
echo '{"tools": []}' > "$STATE/catalog.json"
export STATE PATH="$BIN:$PATH" KUBECONFIG=/dev/null

# $1 = token ("" for none); runs enroll_agent then start_agent against a fresh sandbox.
sandbox() {
  rm -rf "$STATE/sb"; mkdir -p "$STATE/sb/etc"; : > "$STATE/calls"
  rm -f "$STATE"/enroll-*
}
run_install() {
  local token="$1"
  (
    export PRIVATE_AI_ETC="$STATE/sb/etc" PRIVATE_AI_AGENT_SRC="$STATE/agent.py" \
      PRIVATE_AI_AGENT_DIR="$STATE/sb/opt" PRIVATE_AI_SYSTEMD_DIR="$STATE/sb/systemd" \
      PRIVATE_AI_DASHBOARD_URL="https://dash.example" PRIVATE_AI_TOOL_CATALOG_SRC="$STATE/catalog.json"
    [ -z "${PRIVATE_AI_RELEASE_VERSION_FILE:-}" ] || export PRIVATE_AI_RELEASE_VERSION_FILE
    [ -z "$token" ] || export PRIVATE_AI_ENROLLMENT_TOKEN="$token"
    set --   # install.sh would parse run_install's own argument as an option
    source "$HERE/../install.sh"
    enroll_agent
    start_agent
  ) >"$STATE/out" 2>&1 || { cat "$STATE/out"; exit 1; }
}

sandbox; run_install "$TOKEN"
check "token reaches the agent on stdin"      "$(cat "$STATE/enroll-stdin")" "$TOKEN"
check "agent enrolls with the dashboard url"  "$(cat "$STATE/enroll-url")" "https://dash.example"
check "enroll command"                        "$(cat "$STATE/enroll-argv")" "enroll"
check "key is stored"                         "$(cat "$STATE/sb/etc/agent.key")" "agk_new"
check "token is not written to disk"          "$(grep -rl "$TOKEN" "$STATE/sb" || true)" ""
check "unit installed"                        "$(grep -c 'run$' "$STATE/sb/systemd/private-ai-agent.service")" "1"
check "unit reads the config file"            "$(grep -c "EnvironmentFile=$STATE/sb/etc/agent.env" "$STATE/sb/systemd/private-ai-agent.service")" "1"
check "config records the installer dir"      "$(grep -c "^PRIVATE_AI_INSTALLER_DIR=$(cd "$HERE/.." && pwd)$" "$STATE/sb/etc/agent.env")" "1"
check "a checkout records no release"         "$(sed -n 's/^PRIVATE_AI_RELEASE_VERSION=//p' "$STATE/sb/etc/agent.env")" ""
check "agent copied"                          "$(test -f "$STATE/sb/opt/private_ai_agent.py" && echo yes)" "yes"
check "its pods module copied beside it"      "$(cat "$STATE/sb/opt/pods.py")" "# fake pods module"
check "its git access module copied beside it" "$(cat "$STATE/sb/opt/git_access.py")" "# fake git access module"
check "its gateway module copied beside it"   "$(cat "$STATE/sb/opt/gateway.py")" "# fake gateway module"
check "its previews module copied beside it"  "$(cat "$STATE/sb/opt/previews.py")" "# fake previews module"
check "its machine key module copied beside it" "$(cat "$STATE/sb/opt/machine_key.py")" "# fake machine key module"
check "its sealed secrets module copied beside it" "$(cat "$STATE/sb/opt/sealed_secrets.py")" "# fake sealed secrets module"
check "its machine secrets module copied beside it" "$(cat "$STATE/sb/opt/machine_secrets.py")" "# fake machine secrets module"
check "its secret broker module copied beside it" "$(cat "$STATE/sb/opt/secret_broker.py")" "# fake secret broker module"
check "its blocked hosts module copied beside it" "$(cat "$STATE/sb/opt/blocked_hosts.py")" "# fake blocked hosts module"
check "its audit log modules copied beside it" "$(cat "$STATE/sb/opt/audit_log.py" "$STATE/sb/opt/pod_logs.py")" "# fake audit log module
# fake pod logs module"
check "its agent actions module copied beside it" "$(cat "$STATE/sb/opt/agent_actions.py")" "# fake agent actions module"
check "its MCP relay module copied beside it" "$(cat "$STATE/sb/opt/mcp_relay.py")" "# fake MCP relay module"
check "audit log kept 90 days by default"     "$(sed -n 's/^PRIVATE_AI_AUDIT_RETENTION_DAYS=//p' "$STATE/sb/etc/agent.env")" "90"
check "tool catalog copied beside it"         "$(cat "$STATE/sb/opt/tool-catalog.json")" '{"tools": []}'
check "service enabled and started"           "$(grep -c 'systemctl enable private-ai-agent\|systemctl start private-ai-agent' "$STATE/calls")" "2"
check "service is started, never restarted"   "$(grep -c restart "$STATE/calls" || true)" "0"

# Installed from a release package: its VERSION file is what the agent reports, and what it
# compares with the release the dashboard offers (#179, ADR 9).
printf '0.6.0\n' > "$STATE/VERSION"
sandbox; PRIVATE_AI_RELEASE_VERSION_FILE="$STATE/VERSION" run_install "$TOKEN"
check "config records the release version"    "$(sed -n 's/^PRIVATE_AI_RELEASE_VERSION=//p' "$STATE/sb/etc/agent.env")" "0.6.0"

# The audit log's retention, set by an administrator in agent.env, survives the installer writing it again.
sandbox; echo agk_old > "$STATE/sb/etc/agent.key"; printf 'PRIVATE_AI_AUDIT_RETENTION_DAYS=30\n' > "$STATE/sb/etc/agent.env"
run_install ""
check "audit log retention set on the machine is kept" "$(sed -n 's/^PRIVATE_AI_AUDIT_RETENTION_DAYS=//p' "$STATE/sb/etc/agent.env")" "30"

sandbox; echo agk_old > "$STATE/sb/etc/agent.key"; run_install "$TOKEN"
check "a token replaces the existing key"     "$(cat "$STATE/sb/etc/agent.key")" "agk_new"

sandbox; echo agk_old > "$STATE/sb/etc/agent.key"; run_install ""
check "no token keeps the existing key"       "$(cat "$STATE/sb/etc/agent.key")" "agk_old"
check "no token skips enrollment"             "$(test -e "$STATE/enroll-stdin" && echo yes || echo no)" "no"
check "no token still starts the service"     "$(grep -c 'systemctl start' "$STATE/calls")" "1"

sandbox; run_install ""
check "no key and no token: no service"       "$(test -e "$STATE/sb/systemd/private-ai-agent.service" && echo yes || echo no)" "no"

# The dashboard address is remembered for a later install without --dashboard-url.
sandbox; run_install "$TOKEN"
url="$( (export PRIVATE_AI_ETC="$STATE/sb/etc"; unset PRIVATE_AI_DASHBOARD_URL; source "$HERE/../install.sh"; saved_dashboard_url) )"
check "dashboard address is remembered"       "$url" "https://dash.example"

# The machine key (ADR 16): age is installed when missing, and the fingerprint ends the install.
# $1.. = a function of install.sh and its arguments, run in the sandbox's environment. Its output is
# what the checks look at, so a failure never stops the script.
in_install() {
  (
    export PRIVATE_AI_ETC="$STATE/sb/etc" PRIVATE_AI_AGENT_DIR="$STATE/sb/opt" \
      PRIVATE_AI_AGE_KEYGEN="${AGE_KEYGEN_UNDER_TEST:-$STATE/no-age-keygen}"
    local command=("$@")
    set --
    source "$HERE/../install.sh"
    "${command[@]}"
  ) 2>&1 || true
}
sandbox; in_install install_age >/dev/null
check "age is installed when missing"         "$(grep -c 'apt-get .*install -y --no-install-recommends .*age$' "$STATE/calls")" "1"
check "its package lists are read first"      "$(grep -c 'apt-get .*update' "$STATE/calls")" "1"
check "apt waits for another apt to finish"   "$(grep -c 'apt-get.* -o DPkg::Lock::Timeout=' "$STATE/calls")" "2"
sandbox; out="$(FAKE_APT_FAILS=1 in_install install_age)"
check "apt failing stops the install"         "$(echo "$out" | grep -c '^ERROR: ')" "1"
check "the error names universe and its fix"  "$(echo "$out" | grep -c 'add-apt-repository universe')" "1"
check "the error names the mirrors"           "$(echo "$out" | grep -c 'mirror')" "1"
printf '#!/usr/bin/env bash\n' > "$BIN/age-keygen"; chmod +x "$BIN/age-keygen"
sandbox; AGE_KEYGEN_UNDER_TEST="$BIN/age-keygen" in_install install_age >/dev/null
check "age already there: nothing installed"  "$(grep -c 'apt-get' "$STATE/calls" || true)" "0"

sandbox; run_install "$TOKEN"
summary="$(in_install machine_key_summary)"
check "the fingerprint ends the install"      "$(echo "$summary" | head -1)" "  Machine key: 1621 f426 e5da ea78 8939 9243 1d76 9033"
check "it says where to confirm it"           "$(echo "$summary" | grep -c "Keys & access")" "1"
check "the agent reads the machine's key"     "$(cat "$STATE/machine-key-etc")" "$STATE/sb/etc"
check "the public key is not repeated"        "$(echo "$summary" | grep -c 'age1' || true)" "0"
summary="$(FAKE_NO_MACHINE_KEY=1 in_install machine_key_summary)"
check "a key that cannot be made is said"     "$(echo "$summary" | grep -c 'could not be made')" "1"
sandbox; summary="$(in_install machine_key_summary)"
check "not enrolled: no machine key shown"    "$summary" ""

# uninstall.sh
sandbox; run_install "$TOKEN"
mkdir -p "$STATE/sb/var"; echo 1 > "$STATE/sb/var/agent-state.json"
PRIVATE_AI_ETC="$STATE/sb/etc" PRIVATE_AI_STATE_DIR="$STATE/sb/var" PRIVATE_AI_AGENT_DIR="$STATE/sb/opt" \
  PRIVATE_AI_SYSTEMD_DIR="$STATE/sb/systemd" "$HERE/../uninstall.sh" --yes >/dev/null 2>&1
check "uninstall stops the service"           "$(grep -c 'systemctl disable --now private-ai-agent' "$STATE/calls")" "1"
check "uninstall removes the unit"            "$(test -e "$STATE/sb/systemd/private-ai-agent.service" && echo yes || echo no)" "no"
check "uninstall removes /etc/private-ai"     "$(test -e "$STATE/sb/etc" && echo yes || echo no)" "no"
check "uninstall removes /var/lib/private-ai" "$(test -e "$STATE/sb/var" && echo yes || echo no)" "no"

# The machine's audit log (#154) is evidence: kept unless asked, and where it is is said.
uninstall() {
  PRIVATE_AI_ETC="$STATE/sb/etc" PRIVATE_AI_STATE_DIR="$STATE/sb/var" PRIVATE_AI_AGENT_DIR="$STATE/sb/opt" \
    PRIVATE_AI_SYSTEMD_DIR="$STATE/sb/systemd" PRIVATE_AI_AUDIT_DIR="$STATE/sb/audit" \
    "$HERE/../uninstall.sh" --yes "$@" 2>&1
}
sandbox; mkdir -p "$STATE/sb/audit"; echo '{}' > "$STATE/sb/audit/2026-12-22.jsonl"
said="$(uninstall)"
check "uninstall keeps the audit log"         "$(test -e "$STATE/sb/audit/2026-12-22.jsonl" && echo yes || echo no)" "yes"
check "uninstall says where it is kept"       "$(echo "$said" | grep -c "$STATE/sb/audit")" "1"
uninstall --delete-audit-log >/dev/null
check "--delete-audit-log removes it"         "$(test -e "$STATE/sb/audit" && echo yes || echo no)" "no"

exit $((fails > 0))
