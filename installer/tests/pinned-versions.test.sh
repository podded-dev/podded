#!/usr/bin/env bash
# Checks that everything the installer pulls is pinned: chart images (version + digest),
# and the k3s and helm downloads in install.sh (version, and a checksum for helm).
# Usage: tests/pinned-versions.test.sh
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$HERE/.."
fails=0
check() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: expected '$3', got '$2'"; fails=$((fails+1)); fi; }

images() { awk '/^images:/{f=1;next} f&&/^  #/{next} f&&/^  [a-zA-Z]+:/{print;next} f{exit}' "$ROOT/chart/values.yaml"; }

# Every line under "images:" must be name:exact-version@sha256:digest.
bad=""
while IFS= read -r line; do
  ref="${line#*: }"
  [[ "$ref" =~ ^[a-z0-9./-]+:v?[0-9]+(\.[0-9]+)+[A-Za-z0-9._-]*@sha256:[0-9a-f]{64}$ ]] || bad="$bad $ref"
done < <(images)
check "every chart image is version + digest" "${bad:-none}" "none"
check "chart lists seven images" "$(images | wc -l | tr -d ' ')" "7"

# install.sh: k3s is installed at a pinned version, helm comes from a checked release.
check "k3s install passes INSTALL_K3S_VERSION" "$(grep 'get.k3s.io | ' "$ROOT/install.sh" | grep -c 'INSTALL_K3S_VERSION="\$K3S_VERSION"')" "1"
check "no unpinned k3s install" "$(grep 'get.k3s.io | ' "$ROOT/install.sh" | grep -vc 'INSTALL_K3S_VERSION=' || true)" "0"
check "helm is not fetched from a script" "$(grep -c 'get-helm' "$ROOT/install.sh" || true)" "0"
check "helm download is checksum-verified" "$(grep -c 'sha256sum -c' "$ROOT/install.sh" || true)" "1"

# versions.env pins k3s and helm with a checksum per architecture.
# shellcheck source=../versions.env
source "$ROOT/versions.env"
check "K3S_VERSION is exact"    "$([[ "$K3S_VERSION" =~ ^v[0-9]+\.[0-9]+\.[0-9]+\+k3s[0-9]+$ ]] && echo yes)" "yes"
check "HELM_VERSION is exact"   "$([[ "$HELM_VERSION" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] && echo yes)" "yes"
check "helm sha256 amd64 set"   "$([[ "$HELM_SHA256_AMD64" =~ ^[0-9a-f]{64}$ ]] && echo yes)" "yes"
check "helm sha256 arm64 set"   "$([[ "$HELM_SHA256_ARM64" =~ ^[0-9a-f]{64}$ ]] && echo yes)" "yes"

[ "$fails" -eq 0 ] || { echo "$fails check(s) failed"; exit 1; }
echo "all checks passed"
