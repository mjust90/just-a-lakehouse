#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
source .secrets/credentials.env
cat <<EOF

Lakehouse sandbox (local only, credentials in .secrets/credentials.env)

  Workspace     http://localhost:8080               (login via Keycloak, start here)
  Guide         http://docs.localhost:8080          (German)
  Superset      http://superset.localhost:8080      (login via Keycloak, not with make core and make lean)
  Lakekeeper UI http://lakekeeper.localhost:8080    (login via Keycloak)
  Keycloak      http://keycloak.localhost:8080/admin   admin / ${KEYCLOAK_ADMIN_PASSWORD}
  Object store  http://s3.localhost:8080            ${S3_ROOT_USER} / ${S3_ROOT_PASSWORD}
  Trino         https://localhost:8443  (CA: .secrets/ca.crt, UI: trino-ops / ${TRINO_OPS_PASSWORD})

  Logins (Keycloak realm "lakehouse"):
    admin / ${USER_ADMIN_PASSWORD}   everything: tables in every schema, every source, Superset Admin, realm admin
    user  / ${USER_USER_PASSWORD}   reads rohdaten, auswertung and wetter, builds reports, charts and SQL

  SQL as user:  ./scripts/trino.sh user "SELECT * FROM lakehouse.auswertung.bahn_puenktlichkeit LIMIT 5"
EOF
