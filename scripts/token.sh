#!/usr/bin/env bash
# Prints a Keycloak access token (audience trino) for a login: admin | user
set -euo pipefail
cd "$(dirname "$0")/.."
user=${1:-admin}
source .secrets/credentials.env
var="USER_$(echo "$user" | tr '[:lower:]' '[:upper:]')_PASSWORD"
curl -sf http://keycloak.localhost:8080/realms/lakehouse/protocol/openid-connect/token \
  --resolve keycloak.localhost:8080:127.0.0.1 \
  -d grant_type=password -d client_id=lakehouse-cli -d scope=openid \
  --data-urlencode "username=$user" --data-urlencode "password=${!var}" \
  | python3 -c 'import json,sys; print(json.load(sys.stdin)["access_token"])'
