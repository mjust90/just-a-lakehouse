#!/bin/sh
# Update of the demo data inside the cluster (scripts/demo_loader.py): load what is new, then dbt with its tests, then old versions away.
# Exit code 3: there was nothing to do. REPORT: optional folder for what the workspace shows (step, note, loaded).
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
step() { [ -z "${REPORT:-}" ] || echo "$1" > "$REPORT/step"; }
step laden
python -u "$HERE/load/load.py" update
step auswerten
DBT_TRINO_JWT=$(python - <<'P'
import json, os, urllib.parse, urllib.request
form = {"grant_type": "client_credentials", "client_id": "trino", "client_secret": os.environ["TRINO_CLIENT_SECRET"], "scope": "openid"}
base = os.environ.get("KEYCLOAK_URL", "http://keycloak:8080")
with urllib.request.urlopen(base + "/realms/lakehouse/protocol/openid-connect/token", urllib.parse.urlencode(form).encode(), timeout=30) as r:
    print(json.load(r)["access_token"])
P
)
export DBT_TRINO_JWT DBT_TARGET_PATH=/tmp/target DBT_LOG_PATH=/tmp/logs DBT_SEND_ANONYMOUS_USAGE_STATS=false
dbt build --project-dir "$HERE/dbt" --profiles-dir "$HERE/dbt"
dbt run-operation alte_staende_loeschen --project-dir "$HERE/dbt" --profiles-dir "$HERE/dbt"
python -u "$HERE/load/load.py" finished
echo "demo data updated"
