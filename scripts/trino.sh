#!/usr/bin/env bash
# Runs one SQL statement against Trino as a Keycloak user (JWT over HTTPS).
# Usage: scripts/trino.sh <admin|user> "<sql>"
# Prints rows as TSV; exits non-zero with the Trino error on failure.
set -euo pipefail
cd "$(dirname "$0")/.."
user=$1 sql=$2
TRINO_JWT=$(./scripts/token.sh "$user") \
  uv run --quiet --with 'trino==0.340.0' python - "$sql" <<'EOF'
import os, sys, trino
conn = trino.dbapi.connect(host="localhost", port=8443, http_scheme="https",
    auth=trino.auth.JWTAuthentication(os.environ["TRINO_JWT"]), verify=".secrets/ca.crt")
cur = conn.cursor()
try:
    cur.execute(sys.argv[1])
    for row in cur.fetchall():
        print("\t".join("NULL" if v is None else str(v) for v in row))
except trino.exceptions.TrinoQueryError as e:
    print(f"{e.error_name}: {e.message}", file=sys.stderr)
    sys.exit(1)
EOF
