#!/usr/bin/env bash
# Demo with open data (rail punctuality and weather): load the files in the cluster (load/load.py), run dbt
# (raw data -> evaluation) with tests. Superset imports its dashboard itself (superset/import_dashboard.py).
#
#   LOAD=all          load everything again
#   LOAD=no           keep the loaded data, only dbt (LOAD=weather or LOAD=rail: only this part)
#   SELECT=path:seeds/beispiele   only this part of dbt (with LOAD=no); here the tables behind the example files
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"
export KUBECONFIG=$ROOT/.kube/config
export TRINO_CA_CERT=$ROOT/.secrets/ca.crt
k() { sh -c "kubectl -n lakehouse $*"; }   # arguments go through a shell once more
[ "${LOAD:-}" != all ] || LOAD=
DBT=(uv run --quiet --with dbt-core==1.12.8 --with dbt-trino==1.12.0 dbt)
DBT_ARGS=(--project-dir rail/dbt --profiles-dir rail/dbt)

token() { ./scripts/token.sh admin; }   # valid for one hour, loading can take longer

load() {
  echo "== Load: weather (DWD) and rail data (about 4 GB, downloaded in the cluster)"
  k delete job rail-weather-load --ignore-not-found
  { kubectl create configmap rail-weather-load --from-file=rail/load/load.py --from-file=rail/dbt/seeds/bahn_bahnhoefe.csv \
      --dry-run=client -o yaml; echo ---; sed "s/name: PARTS, value: \"\"/name: PARTS, value: \"$1\"/" rail/load/job.yaml; } | k apply -f -
  k wait --for=condition=Ready pod -l job-name=rail-weather-load --timeout=180s
  k logs -f job/rail-weather-load
  k wait --for=condition=complete job/rail-weather-load --timeout=60s
}

[ "${LOAD:-}" = no ] || load "${LOAD:-}"
DBT_TRINO_JWT=$(token); export DBT_TRINO_JWT
echo "== dbt build (seed, models, tests)"
"${DBT[@]}" build "${DBT_ARGS[@]}" ${SELECT:+--select "$SELECT"}
