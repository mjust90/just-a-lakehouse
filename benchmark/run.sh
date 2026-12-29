#!/usr/bin/env bash
# Launch only in the local k3d sandbox; never use the active kubectl context.
set -euo pipefail
cd "$(dirname "$0")/.."
: "${LAKEKEEPER_TOKEN_FILE:?Point this at a protected local file with the sandbox user Lakekeeper access token}"
[[ -f "$LAKEKEEPER_TOKEN_FILE" && -r "$LAKEKEEPER_TOKEN_FILE" ]] || { echo "Lakekeeper token file is not readable." >&2; exit 1; }
[[ -r .secrets/ca.crt ]] || { echo "Start the local lakehouse with make up first." >&2; exit 1; }
umask 077
cfg=$(mktemp)
pod="duckdb-compare-$(basename "$cfg" | tr -dc 'a-z0-9' | cut -c2-13)-$$"
k=(kubectl --kubeconfig "$cfg" --context k3d-lakehouse -n lakehouse)
created=no
cleanup() {
  if [[ "$created" == yes ]]; then
    "${k[@]}" delete pod "$pod" --ignore-not-found --wait=false >/dev/null 2>&1 || true
  fi
  rm -f "$cfg"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
k3d kubeconfig get lakehouse > "$cfg"
"${k[@]}" get svc trino-external lakekeeper >/dev/null
"${k[@]}" run "$pod" --image=python:3.13-slim --restart=Never \
  --overrides='{"spec":{"automountServiceAccountToken":false,"activeDeadlineSeconds":900}}' \
  --command -- sleep 900 >/dev/null
created=yes
"${k[@]}" wait --for=condition=Ready "pod/$pod" --timeout=120s >&2
"${k[@]}" exec "$pod" -- python -m pip --disable-pip-version-check install -q --no-cache-dir \
  duckdb==1.5.4 trino==0.340.0 >&2
./scripts/token.sh user | python3 -c '
import json, sys
from pathlib import Path
print(json.dumps({"trino":sys.stdin.read().strip(),
                  "lakekeeper":Path(sys.argv[1]).read_text().strip(),
                  "ca":Path(".secrets/ca.crt").read_text()}))
' "$LAKEKEEPER_TOKEN_FILE" | "${k[@]}" exec -i "$pod" -- python -c "$(cat benchmark/compare.py)" "$@"
