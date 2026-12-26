#!/usr/bin/env bash
# Checks the chat app's Podded branding: on by default, the name and the logo and icon files reach
# the pod, and a documented setting brings the original look back. The image is not changed: only
# one environment variable and mounted files.
# Usage: tests/chart-branding.test.sh   (the chart rendering needs helm; it is skipped without)
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CHART="$HERE/../chart"
fails=0
check() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: expected '$3', got '$2'"; fails=$((fails+1)); fi; }

# --- the files and the settings ---
# The files the chat app of the pinned version shows (checked in its image at v0.13.3).
for f in favicon.png favicon.ico favicon.svg favicon-96x96.png apple-touch-icon.png logo.png \
         splash.png splash-dark.png web-app-manifest-192x192.png web-app-manifest-512x512.png; do
  check "branding/$f exists and is not empty" "$([ -s "$CHART/branding/$f" ] && echo yes || echo no)" "yes"
done
check "branding is on by default" "$(awk '/^  branding:/{f=1;next} f&&/enabled:/{print $2;exit}' "$CHART/values.yaml")" "true"
check "the product name is Podded" "$(awk '/^  branding:/{f=1;next} f&&/name:/{print $2;exit}' "$CHART/values.yaml")" "Podded"
check "the image is still pinned by digest" "$(grep -c 'open-webui:v.*@sha256:' "$CHART/values.yaml")" "1"
check "the README documents the switch back" "$(grep -c 'openWebui.branding.enabled=false' "$HERE/../README.md")" "1"

# --- what the chart renders ---
if command -v helm >/dev/null; then
  on="$(helm template t "$CHART")"
  check "name: WEBUI_NAME is Podded"        "$(grep -A1 'name: WEBUI_NAME' <<<"$on" | grep -c '"Podded"')" "1"
  check "a ConfigMap carries the files"     "$(grep -c 'name: webui-branding' <<<"$on")" "2"
  check "logo.png is mounted in the pod"    "$(grep -c 'static/logo.png' <<<"$on")" "1"
  check "favicon.png is mounted in the pod" "$(grep -c 'static/favicon.png' <<<"$on")" "1"
  check "every mount is read-only"          "$(grep -A3 'static/' <<<"$on" | grep -c 'readOnly: true')" "$(grep -c 'static/' <<<"$on")"
  check "the pod restarts when files change" "$(grep -c 'checksum/branding' <<<"$on")" "1"
  check "the image is unchanged"            "$(grep -c 'image: ghcr.io/open-webui/open-webui:v.*@sha256:' <<<"$on")" "1"

  off="$(helm template t "$CHART" --set openWebui.branding.enabled=false)"
  check "off: no name is set"               "$(grep -c 'WEBUI_NAME' <<<"$off")" "0"
  check "off: no ConfigMap, no mounts"      "$(grep -c 'webui-branding\|subPath' <<<"$off" | tr -d ' ')" "0"
  check "off: the login settings are untouched" "$(grep -c 'name: webui-admin' <<<"$off")" "2"
else
  echo "skip chart rendering (helm not installed)"
fi

[ "$fails" = 0 ] || { echo "$fails failed"; exit 1; }
echo "all passed"
