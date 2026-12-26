#!/usr/bin/env bash
# Reconciles the gateway keys with the groups file. Each group has one key,
# stored in a Kubernetes secret named key-<alias> (field: api-key):
#   - a group with no key gets one;
#   - a group whose models changed has its existing key updated (same key value);
#   - a group whose models are unchanged is left as is;
#   - the key of a group no longer in the file is deleted, with its secret.
# Safe to re-run.
# This script contains no secrets, so it can be committed to git.
#
# Usage: scripts/setup-keys.sh [groups-file]
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "$HERE/lib.sh"
use_kubeconfig

FILE="${1:-$HERE/../groups.txt}"
[ -f "$FILE" ] || die "Groups file not found: $FILE"

MASTER="$(master_key)"

trap pf_stop EXIT
log "Waiting for the gateway"
pf_start || die "Gateway not reachable (check: kubectl -n $NS get pods)"

api() { # api METHOD PATH [JSON] -> response body on stdout, non-zero on HTTP error
  local method="$1" path="$2" body="${3:-}"
  if [ -n "$body" ]; then
    curl -sf -X "$method" "$LITELLM_URL$path" \
      -H "Authorization: Bearer $MASTER" -H "Content-Type: application/json" -d "$body"
  else
    curl -sf -X "$method" "$LITELLM_URL$path" -H "Authorization: Bearer $MASTER"
  fi
}

to_json_list() { python3 -c 'import json,sys; print(json.dumps(sys.argv[1].split(",")))' "$1"; }

# Prints the models of a key, sorted and comma-separated. Returns 3 if the
# gateway says it does not know the key (HTTP 404); any other failure is fatal,
# so a gateway hiccup can never make us rotate a key.
key_models() {
  local out code
  out="$(curl -s -w '\n%{http_code}' -G "$LITELLM_URL/key/info" --data-urlencode "key=$1" \
    -H "Authorization: Bearer $MASTER")" || die "Gateway unreachable while checking a key"
  code="${out##*$'\n'}"
  case "$code" in
    200) printf '%s' "${out%$'\n'*}" \
           | python3 -c 'import json,sys; print(",".join(sorted(json.load(sys.stdin)["info"]["models"])))' \
           || die "Unexpected answer from the gateway while checking a key" ;;
    404) return 3 ;;
    *) die "Gateway answered HTTP $code while checking a key" ;;
  esac
}

sorted_models() { python3 -c 'import sys; print(",".join(sorted(sys.argv[1].split(","))))' "$1"; }

create_key() { # create_key ALIAS MODELS -> stores the secret
  local alias="$1" models="$2" resp key
  # Remove a stale key with the same alias (its secret was lost). Errors ignored.
  api POST /key/delete "{\"key_aliases\":[\"$alias\"]}" >/dev/null || true
  resp="$(api POST /key/generate "{\"key_alias\":\"$alias\",\"models\":$(to_json_list "$models")}")" \
    || die "Failed to create the key for '$alias'"
  key="$(python3 -c 'import json,sys; print(json.load(sys.stdin)["key"])' <<<"$resp")"
  kubectl -n "$NS" delete secret "key-$alias" --ignore-not-found >/dev/null
  kubectl -n "$NS" create secret generic "key-$alias" --from-literal=api-key="$key" >/dev/null
  log "Created key-$alias (models: $models)"
}

WANTED=" "

# Read the groups file on file descriptor 3 so the commands inside the loop
# can never swallow it.
while read -r alias models <&3; do
  # skip empty lines and comments
  if [ -z "${alias:-}" ] || [[ "$alias" == \#* ]]; then
    continue
  fi
  WANTED="$WANTED$alias "

  if ! kubectl -n "$NS" get secret "key-$alias" >/dev/null 2>&1; then
    create_key "$alias" "$models"
    continue
  fi

  key="$(kubectl -n "$NS" get secret "key-$alias" -o jsonpath='{.data.api-key}' | base64 -d)"
  rc=0; current="$(key_models "$key")" || rc=$?
  if [ "$rc" -eq 0 ]; then
    if [ "$current" = "$(sorted_models "$models")" ]; then
      log "key-$alias is up to date"
    else
      api POST /key/update "{\"key\":\"$key\",\"models\":$(to_json_list "$models")}" >/dev/null \
        || die "Failed to update the key for '$alias'"
      log "Updated key-$alias (models: $models)"
    fi
  else
    warn "The gateway does not know the key in key-$alias, creating a new one"
    create_key "$alias" "$models"
  fi
done 3< "$FILE"

[ "$WANTED" != " " ] || die "No group in $FILE, refusing to remove every key"

# Remove the keys of groups that are no longer in the file.
for secret in $(kubectl -n "$NS" get secrets -o name | sed 's|^secret/||' | grep '^key-' || true); do
  alias="${secret#key-}"
  case "$WANTED" in *" $alias "*) continue ;; esac
  api POST /key/delete "{\"key_aliases\":[\"$alias\"]}" >/dev/null \
    || die "Failed to delete the key for '$alias'"
  kubectl -n "$NS" delete secret "$secret" >/dev/null
  log "Removed key-$alias (group no longer exists)"
done

log "Keys are ready"
