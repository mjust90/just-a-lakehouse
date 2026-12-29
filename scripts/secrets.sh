#!/usr/bin/env bash
# Generates credentials once and turns them into Kubernetes Secrets (local k3d setup). Idempotent.
#
# Writes .secrets/, local CA for Trino, Secrets applied directly.
# DEMO=on also hands out the password of the public demo user (`make workspace DEMO=on`).
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
DIR=.secrets
mkdir -p "$DIR"
ENV_FILE=$DIR/credentials.env

rnd() { openssl rand -hex 24; }
if [[ ! -f $ENV_FILE ]]; then
  cat > "$ENV_FILE" <<EOF
# Local demo credentials, generated $(date -u +%FT%TZ). Never reuse outside this sandbox.
POSTGRES_PASSWORD=$(rnd)
LAKEKEEPER_DB_PASSWORD=$(rnd)
OPENFGA_DB_PASSWORD=$(rnd)
SUPERSET_DB_PASSWORD=$(rnd)
S3_ROOT_USER=lakehouse-root
S3_ROOT_PASSWORD=$(rnd)
LAKEKEEPER_ENCRYPTION_KEY=$(rnd)
OPENFGA_PRESHARED_KEY=$(rnd)
KEYCLOAK_ADMIN_PASSWORD=$(rnd)
TRINO_CLIENT_SECRET=$(rnd)
OPA_CLIENT_SECRET=$(rnd)
LAKEKEEPER_ADMIN_CLIENT_SECRET=$(rnd)
SUPERSET_CLIENT_SECRET=$(rnd)
SUPERSET_SECRET_KEY=$(openssl rand -base64 42 | tr -d '\n')
TRINO_SHARED_SECRET=$(openssl rand -base64 48 | tr -d '\n')
TRINO_OPS_PASSWORD=$(rnd)
TRINO_SUPERSET_PASSWORD=$(rnd)
USER_ADMIN_PASSWORD=$(openssl rand -hex 8)
USER_USER_PASSWORD=$(openssl rand -hex 8)
KEYCLOAK_DB_PASSWORD=$(rnd)
TRINO_UI_CLIENT_SECRET=$(rnd)
WEATHER_DB_PASSWORD=$(rnd)
LOADS_DB_PASSWORD=$(rnd)
TRINO_SOURCES_PASSWORD=$(rnd)
EOF
  echo "Generated $ENV_FILE"
fi
# credentials.env files created before a variable existed get it appended.
grep -q '^KEYCLOAK_DB_PASSWORD=' "$ENV_FILE" || echo "KEYCLOAK_DB_PASSWORD=$(rnd)" >> "$ENV_FILE"
grep -q '^USER_USER_PASSWORD=' "$ENV_FILE" || echo "USER_USER_PASSWORD=$(openssl rand -hex 8)" >> "$ENV_FILE"
grep -q '^TRINO_UI_CLIENT_SECRET=' "$ENV_FILE" || echo "TRINO_UI_CLIENT_SECRET=$(rnd)" >> "$ENV_FILE"
grep -q '^WEATHER_DB_PASSWORD=' "$ENV_FILE" || echo "WEATHER_DB_PASSWORD=$(rnd)" >> "$ENV_FILE"
grep -q '^LOADS_DB_PASSWORD=' "$ENV_FILE" || echo "LOADS_DB_PASSWORD=$(rnd)" >> "$ENV_FILE"
grep -q '^TRINO_SOURCES_PASSWORD=' "$ENV_FILE" || echo "TRINO_SOURCES_PASSWORD=$(rnd)" >> "$ENV_FILE"
for name in SQL_EDITOR_CLIENT_SECRET API_LOADER_CLIENT_SECRET TABLE_LOADER_CLIENT_SECRET DEMO_PASSWORD; do
  grep -q "^$name=" "$ENV_FILE" || echo "$name=$(rnd)" >> "$ENV_FILE"
done
set -a; source "$ENV_FILE"; set +a

# Local CA + Trino server certificate (clients verify against .secrets/ca.crt).
if [[ ! -f .secrets/trino.pem ]]; then
  openssl req -x509 -newkey rsa:2048 -nodes -days 825 -subj "/CN=lakehouse-local-ca" \
    -addext "keyUsage=critical,keyCertSign,cRLSign" \
    -keyout .secrets/ca.key -out .secrets/ca.crt 2>/dev/null
  openssl req -newkey rsa:2048 -nodes -subj "/CN=trino" \
    -keyout .secrets/trino.key -out .secrets/trino.csr 2>/dev/null
  printf 'subjectAltName=DNS:localhost,DNS:trino,DNS:trino.lakehouse,DNS:trino.lakehouse.svc,DNS:trino.lakehouse.svc.cluster.local,IP:127.0.0.1\nauthorityKeyIdentifier=keyid\n' > .secrets/trino.ext
  openssl x509 -req -in .secrets/trino.csr -CA .secrets/ca.crt -CAkey .secrets/ca.key \
    -CAcreateserial -days 825 -extfile .secrets/trino.ext -out .secrets/trino.crt 2>/dev/null
  cat .secrets/trino.key .secrets/trino.crt > .secrets/trino.pem
  rm -f .secrets/trino.csr .secrets/trino.ext
fi

# Key pair for the passwords of databases connected in the workspace (scripts/source_agent.py). A new one makes them unreadable.
# The second pair is for the keys of APIs (scripts/api_loader.py), so neither helper can read what is meant for the other.
for name in source-key api-key; do
  if [[ ! -f .secrets/$name.pem ]]; then
    openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072 -out ".secrets/$name.pem" 2>/dev/null
    openssl pkey -in ".secrets/$name.pem" -pubout -out ".secrets/$name.pub"
  fi
done

# Trino password file (PBKDF2, Python stdlib only) for technical users.
# Trino's file authenticator verifies PBKDF2WithHmacSHA1 (iterations:salt:hash, hex).
# Regenerated on every run (cheap), so it always matches credentials.env.
pbkdf2() { python3 -c 'import hashlib,os,sys
salt=os.urandom(16); h=hashlib.pbkdf2_hmac("sha1",sys.argv[1].encode(),salt,10000,dklen=64)
print(f"10000:{salt.hex()}:{h.hex()}")' "$1"; }
{ echo "trino-ops:$(pbkdf2 "$TRINO_OPS_PASSWORD")"; echo "superset-svc:$(pbkdf2 "$TRINO_SUPERSET_PASSWORD")"; echo "sources-svc:$(pbkdf2 "$TRINO_SOURCES_PASSWORD")"; } > "$DIR/password.db"

KC_INTERNAL=http://keycloak:8080/realms/lakehouse
kubectl get ns lakehouse >/dev/null 2>&1 || kubectl create ns lakehouse >/dev/null
emit() { kubectl apply -f - >/dev/null; }
secret_from() { # name kubectl-create-args...
  local name=$1; shift
  kubectl -n lakehouse create secret generic "$name" "$@" --dry-run=client -o yaml | emit
}
secret() { # name key=value...
  local name=$1; shift
  local args=()
  for kv in "$@"; do args+=(--from-literal="$kv"); done
  secret_from "$name" "${args[@]}"
}
secret postgres-credentials \
  POSTGRES_PASSWORD="$POSTGRES_PASSWORD" LAKEKEEPER_DB_PASSWORD="$LAKEKEEPER_DB_PASSWORD" \
  OPENFGA_DB_PASSWORD="$OPENFGA_DB_PASSWORD" SUPERSET_DB_PASSWORD="$SUPERSET_DB_PASSWORD" \
  WEATHER_DB_PASSWORD="$WEATHER_DB_PASSWORD" LOADS_DB_PASSWORD="$LOADS_DB_PASSWORD" \
  KEYCLOAK_DB_PASSWORD="$KEYCLOAK_DB_PASSWORD"
secret objectstore-credentials MINIO_ROOT_USER="$S3_ROOT_USER" MINIO_ROOT_PASSWORD="$S3_ROOT_PASSWORD"
secret keycloak-credentials \
  KC_BOOTSTRAP_ADMIN_USERNAME=admin KC_BOOTSTRAP_ADMIN_PASSWORD="$KEYCLOAK_ADMIN_PASSWORD" \
  TRINO_CLIENT_SECRET="$TRINO_CLIENT_SECRET" OPA_CLIENT_SECRET="$OPA_CLIENT_SECRET" \
  LAKEKEEPER_ADMIN_CLIENT_SECRET="$LAKEKEEPER_ADMIN_CLIENT_SECRET" SUPERSET_CLIENT_SECRET="$SUPERSET_CLIENT_SECRET" \
  USER_ADMIN_PASSWORD="$USER_ADMIN_PASSWORD" USER_USER_PASSWORD="$USER_USER_PASSWORD" \
  KC_DB_PASSWORD="$KEYCLOAK_DB_PASSWORD"
secret openfga-credentials \
  OPENFGA_DATASTORE_URI="postgres://openfga:${OPENFGA_DB_PASSWORD}@postgres:5432/openfga?sslmode=disable" \
  OPENFGA_AUTHN_PRESHARED_KEYS="$OPENFGA_PRESHARED_KEY"
secret lakekeeper-credentials \
  db-password="$LAKEKEEPER_DB_PASSWORD" encryptionKey="$LAKEKEEPER_ENCRYPTION_KEY"
secret lakekeeper-openfga-key LAKEKEEPER__OPENFGA__API_KEY="$OPENFGA_PRESHARED_KEY"
secret lakekeeper-opa-credentials \
  tokenEndpoint="$KC_INTERNAL/protocol/openid-connect/token" clientId=opa \
  clientSecret="$OPA_CLIENT_SECRET" scope=profile
secret lakekeeper-bootstrap-credentials \
  TOKEN_ENDPOINT="$KC_INTERNAL/protocol/openid-connect/token" CLIENT_ID=lakekeeper-admin \
  CLIENT_SECRET="$LAKEKEEPER_ADMIN_CLIENT_SECRET" \
  S3_ACCESS_KEY="$S3_ROOT_USER" S3_SECRET_KEY="$S3_ROOT_PASSWORD"
secret trino-credentials \
  TRINO_CLIENT_SECRET="$TRINO_CLIENT_SECRET" TRINO_SHARED_SECRET="$TRINO_SHARED_SECRET" \
  WEATHER_DB_PASSWORD="$WEATHER_DB_PASSWORD" LOADS_DB_PASSWORD="$LOADS_DB_PASSWORD" \
  TRINO_UI_CLIENT_SECRET="$TRINO_UI_CLIENT_SECRET" TRINO_SOURCES_PASSWORD="$TRINO_SOURCES_PASSWORD"
for name in source-key api-key; do
  secret_from "$name" --from-file=private.pem=".secrets/$name.pem" --from-file=public.pem=".secrets/$name.pub"
done
demo=(); [[ ${DEMO:-} != on ]] || demo=(DEMO_PASSWORD="$DEMO_PASSWORD")
secret keycloak-config SQL_EDITOR_CLIENT_SECRET="$SQL_EDITOR_CLIENT_SECRET" \
  API_LOADER_CLIENT_SECRET="$API_LOADER_CLIENT_SECRET" TABLE_LOADER_CLIENT_SECRET="$TABLE_LOADER_CLIENT_SECRET" ${demo[@]+"${demo[@]}"}
secret sql-editor-credentials CLIENT_SECRET="$SQL_EDITOR_CLIENT_SECRET" ${demo[@]+"${demo[@]}"}
secret api-loader-credentials CLIENT_SECRET="$API_LOADER_CLIENT_SECRET"
secret table-loader-credentials CLIENT_SECRET="$TABLE_LOADER_CLIENT_SECRET"
secret_from trino-password-file --from-file=password.db="$DIR/password.db"
secret_from trino-tls --from-file=trino.pem=.secrets/trino.pem --from-file=ca.crt=.secrets/ca.crt
secret superset-credentials \
  SUPERSET_SECRET_KEY="$SUPERSET_SECRET_KEY" SUPERSET_DB_PASSWORD="$SUPERSET_DB_PASSWORD" \
  SUPERSET_CLIENT_SECRET="$SUPERSET_CLIENT_SECRET" TRINO_SUPERSET_PASSWORD="$TRINO_SUPERSET_PASSWORD"
echo "Secrets synced to namespace lakehouse."
