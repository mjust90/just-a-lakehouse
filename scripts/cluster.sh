#!/usr/bin/env bash
# Creates registry caches (kept across `make down`) and the k3d cluster. Idempotent.
set -euo pipefail
cd "$(dirname "$0")/.."

registry() { # name port [remote]
  if ! docker inspect "k3d-$1" >/dev/null 2>&1; then
    args=(--port "127.0.0.1:$2" -v "k3d-$1:/var/lib/registry")
    [[ -n "${3:-}" ]] && args+=(--proxy-remote-url "$3")
    k3d registry create "$1" "${args[@]}"
  elif [[ "$(docker inspect -f '{{.State.Running}}' "k3d-$1")" != true ]]; then
    docker start "k3d-$1" >/dev/null
  fi
}
registry lakehouse-registry 5050
registry lakehouse-cache-dockerio 5051 https://registry-1.docker.io
registry lakehouse-cache-quay 5052 https://quay.io

if ! k3d cluster list lakehouse >/dev/null 2>&1; then
  k3d cluster create --config cluster/k3d.yaml --wait
fi
mkdir -p .kube
k3d kubeconfig get lakehouse > .kube/config
chmod 600 .kube/config
