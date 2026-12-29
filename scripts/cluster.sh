#!/usr/bin/env bash
# Creates the local registry, image caches (both kept across `make down`) and the k3d cluster. Idempotent.
# LEAN=on: no caches, saves about 2 GB, but a new cluster downloads all images again.
set -euo pipefail
cd "$(dirname "$0")/.."

exists() { k3d cluster list lakehouse >/dev/null 2>&1; }
# The passwords in .secrets belong to the data in the cluster. Without them the cluster is from another folder or an earlier try.
if exists && [[ ! -f .secrets/credentials.env ]]; then
  echo "There already is a k3d cluster named 'lakehouse', but this folder has no credentials for it (.secrets/)." >&2
  echo "It is from another folder or an earlier try. If you no longer need its data: make down, then run this again." >&2
  exit 1
fi

registry() { # name port [remote]
  if ! docker container inspect "k3d-$1" >/dev/null 2>&1; then
    args=(--port "127.0.0.1:$2" -v "k3d-$1:/var/lib/registry")
    [[ -n "${3:-}" ]] && args+=(--proxy-remote-url "$3")
    k3d registry create "$1" "${args[@]}"
  elif [[ "$(docker container inspect -f '{{.State.Running}}' "k3d-$1")" != true ]]; then
    docker start "k3d-$1" >/dev/null
  fi
}

if exists; then
  for name in registry cache-dockerio cache-quay; do docker start "k3d-lakehouse-$name" >/dev/null 2>&1 || true; done
  k3d cluster start lakehouse   # stopped, e.g. after a restart of Docker; does nothing if it runs
else
  registry lakehouse-registry 5050
  use=(--registry-use k3d-lakehouse-registry:5000)
  if [[ "${LEAN:-}" != on ]]; then
    registry lakehouse-cache-dockerio 5051 https://registry-1.docker.io
    registry lakehouse-cache-quay 5052 https://quay.io
    use+=(--registry-use k3d-lakehouse-cache-dockerio:5000 --registry-use k3d-lakehouse-cache-quay:5000 --registry-config cluster/caches.yaml)
  fi
  k3d cluster create --config cluster/k3d.yaml "${use[@]}" --wait
fi
mkdir -p .kube
k3d kubeconfig get lakehouse > .kube/config
chmod 600 .kube/config
