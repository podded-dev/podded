#!/bin/sh
# Builds the base image and every tool image for one platform into the local Docker, under the names
# pod/tests/smoke.py uses by default (pod-base:dev, pod-tool-<alias>:dev).
# Usage: pod/build-local.sh [linux/amd64|linux/arm64]   (default: this machine's)
# POD_BUILD_CACHE=gha (CI, with a buildx builder and the Actions cache env) caches layers in the GitHub
# Actions cache, one scope per image and architecture so they never evict each other. The publish
# job reads the same scopes (pod-<image>-<arch>).
set -eu
cd "$(dirname "$0")/.."
platform=${1:+--platform=$1}

python3 pod/images.py matrix | python3 -c '
import json, sys
for image in json.load(sys.stdin):
    print(image["image"], image["dockerfile"], image["context"])
' | while read -r name dockerfile context; do
  echo "== $name"
  # shellcheck disable=SC2086 # $platform is empty or one word
  if [ "${POD_BUILD_CACHE:-}" = gha ]; then
    scope="pod-$name-$(printf '%s' "${1:-$(docker version -f '{{.Server.Os}}/{{.Server.Arch}}')}" | cut -d/ -f2)"
    docker buildx build $platform --load -q -f "$dockerfile" -t "$name:dev" \
      --cache-from "type=gha,scope=$scope" --cache-to "type=gha,mode=max,scope=$scope" "$context"
  else
    docker build $platform -q -f "$dockerfile" -t "$name:dev" "$context"
  fi
done
