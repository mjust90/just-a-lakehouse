#!/usr/bin/env bash
# Creates registry caches (kept across `make down`) and the k3d cluster. Idempotent.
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

if exists; then
  k3d cluster start lakehouse   # stopped, e.g. after a restart of Docker; does nothing if it runs
else
  k3d cluster create --config cluster/k3d.yaml --wait
fi
mkdir -p .kube
k3d kubeconfig get lakehouse > .kube/config
chmod 600 .kube/config
