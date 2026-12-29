#!/usr/bin/env bash
# End-to-end checks through the real auth path (Keycloak JWT -> Trino -> OPA -> Lakekeeper/OpenFGA).
set -uo pipefail
cd "$(dirname "$0")/.."
pass=0 fail=0
ok()   { echo "  ✓ $1"; pass=$((pass+1)); }
bad()  { echo "  ✗ $1"; echo "$2" | sed 's/^/      /' | head -5; fail=$((fail+1)); }
expect_ok()     { local out; if out=$(./scripts/trino.sh "$2" "$3" 2>&1); then ok "$1"; else bad "$1" "$out"; fi; }
expect_value()  { local out; out=$(./scripts/trino.sh "$2" "$3" 2>&1); [[ "$out" == "$4" ]] && ok "$1" || bad "$1 (expected '$4')" "$out"; }
expect_denied() { local out; if out=$(./scripts/trino.sh "$2" "$3" 2>&1); then bad "$1 (was allowed)" "$out";
                  elif grep -q 'PERMISSION_DENIED\|Access Denied' <<<"$out"; then ok "$1"; else bad "$1 (unexpected error)" "$out"; fi; }

# Permission caches (Lakekeeper/OPA bridge) need a few seconds after a role change.
eventually() {  # eventually ok|denied <description> <user> <sql>
  local want=$1 desc=$2 user=$3 sql=$4 out got
  for _ in $(seq 1 20); do
    if out=$(./scripts/trino.sh "$user" "$sql" 2>&1); then got=ok
    elif grep -q 'Access Denied' <<<"$out"; then got=denied
    else got=error; fi
    [[ $got == "$want" ]] && { ok "$desc"; return; }
    sleep 3
  done
  bad "$desc (not within 60 s)" "$out"
}

echo "Configuration"
out=$(./scripts/sources.py --check 2>&1) && ok "Trino catalogs and access rules match sources.json" || bad "sources.json" "$out"
out=$(python3 - 2>&1 <<'PY'
import re
from pathlib import Path
def find(path, pattern): return re.search(pattern, Path(path).read_text(), re.M).group(1)
shared = re.findall(r'"(\w+)"', find("scripts/lakekeeper_bootstrap.py", r"^NAMESPACES = \[(.*?)\]"))
workspace = find("deploy/workspace/editor.yaml", r'name: SHARED_SCHEMAS, value: "(.*?)"').split(",")
assert shared == workspace, f"shared schemas: bootstrap job {shared}, workspace {workspace}"
prefix = r'^PROTECTED_PREFIX = "(\w+)"'
assert find("scripts/lakekeeper_bootstrap.py", prefix) == find("editor/grants.py", prefix), "PROTECTED_PREFIX differs"
PY
) && ok "Workspace and bootstrap job agree on shared and protected schemas" || bad "shared schemas" "$out"
out=$(./rail/samples.py --check 2>&1) && ok "Example files of the demo match their tables" || bad "example files" "$out"

echo "Lakehouse core (admin)"
expect_ok     "admin creates an Iceberg table"   admin "CREATE TABLE IF NOT EXISTS lakehouse.rohdaten.smoke (id bigint, label varchar)"
expect_ok     "admin inserts"                    admin "INSERT INTO lakehouse.rohdaten.smoke VALUES (1, 'hello lakehouse')"
expect_value  "admin reads it back"              admin "SELECT label FROM lakehouse.rohdaten.smoke WHERE id = 1 LIMIT 1" "hello lakehouse"
expect_value  "admin queries PostgreSQL source"  admin "SELECT count(*) >= 0 FROM wetter.dwd.stationen" "True"
expect_ok     "admin joins Iceberg x PostgreSQL" admin \
  "SELECT s.label, p.name FROM lakehouse.rohdaten.smoke s CROSS JOIN wetter.dwd.stationen p LIMIT 1"

echo "Authorization (user: reads both shared schemas, changes nothing)"
expect_value  "user reads the raw data"               user "SELECT label FROM lakehouse.rohdaten.smoke WHERE id = 1 LIMIT 1" "hello lakehouse"
expect_value  "user sees both shared schemas"            user \
  "SELECT array_join(array_agg(schema_name ORDER BY schema_name), ',') FROM lakehouse.information_schema.schemata WHERE schema_name NOT IN ('information_schema', 'system', 'schema_discovery')" "auswertung,rohdaten"
expect_denied "user cannot insert"               user "INSERT INTO lakehouse.rohdaten.smoke VALUES (2, 'nope')"
expect_denied "user cannot create tables"        user "CREATE TABLE lakehouse.auswertung.user_test (id bigint)"

echo "Connected sources (sources.json: groups and released tables)"
expect_ok     "user reads the open source"       user "SELECT count(*) FROM wetter.dwd.messwerte"
expect_denied "user cannot change it"            user "DELETE FROM wetter.dwd.stationen"
expect_ok     "admin reads the protected source" admin "SELECT count(*) FROM ladeprotokoll.betrieb.geladene_dateien"
expect_value  "only released tables are listed"  admin \
  "SELECT array_join(array_agg(table_name ORDER BY table_name), ',') FROM ladeprotokoll.information_schema.tables WHERE table_schema = 'betrieb'" "geladene_dateien"
expect_denied "unreleased table is refused"      admin "SELECT * FROM ladeprotokoll.betrieb.laeufe"
expect_denied "no way around via system.query"   admin \
  "SELECT * FROM TABLE(ladeprotokoll.system.query(query => 'SELECT * FROM betrieb.laeufe'))"
expect_denied "not even through the open source" user \
  "SELECT * FROM TABLE(wetter.system.query(query => 'SELECT * FROM dwd.stationen'))"
expect_denied "nobody creates catalogs with SQL" admin "CREATE CATALOG smoke USING memory"
expect_denied "or drops them"                    admin "DROP CATALOG lakehouse"
expect_denied "sources are read-only"            admin "DELETE FROM ladeprotokoll.betrieb.geladene_dateien"
expect_denied "user cannot read the source"      user "SELECT count(*) FROM ladeprotokoll.betrieb.geladene_dateien"
expect_value  "user sees only the open source"   user \
  "SELECT array_join(array_agg(catalog_name ORDER BY catalog_name), ',') FROM system.metadata.catalogs WHERE catalog_name NOT IN ('lakehouse', 'system')" "wetter"

echo "Uploaded files (protected schema import_dateien)"
expect_ok     "admin saves an upload"            admin "CREATE OR REPLACE TABLE lakehouse.import_dateien.smoke AS SELECT r[1] AS a FROM UNNEST(CAST(json_parse('[[\"x\"]]') AS array(array(varchar)))) AS t(r)"
expect_denied "user cannot read it"              user  "SELECT * FROM lakehouse.import_dateien.smoke"
expect_denied "user cannot upload"               user  "CREATE TABLE lakehouse.import_dateien.smoke_user (a varchar)"
expect_ok     "admin removes it"                 admin "DROP TABLE lakehouse.import_dateien.smoke"

echo "Imported copies (own schema per source, only for the readers of the source)"
COPY=lakehouse.import_ladeprotokoll.smoke_copy
FILES=$(./scripts/trino.sh admin "SELECT count(*) FROM ladeprotokoll.betrieb.geladene_dateien")
for run in first second; do
  expect_ok     "admin imports the copy ($run run)"  admin \
    "CREATE OR REPLACE TABLE $COPY AS SELECT adresse, pruefsumme_sha256, zeilen FROM ladeprotokoll.betrieb.geladene_dateien"
  expect_value  "admin reads the copy ($run run)"    admin "SELECT count(*) FROM $COPY" "$FILES"
  expect_denied "user cannot read it ($run run)"     user "SELECT count(*) FROM $COPY"
  expect_denied "nor its Iceberg history ($run run)" user "SELECT * FROM lakehouse.import_ladeprotokoll.\"smoke_copy\$snapshots\""
done
expect_value  "user does not see schema or table"  user \
  "SELECT count(*) FROM lakehouse.information_schema.tables WHERE table_schema LIKE 'import\_%' ESCAPE '\'" "0"
./scripts/trino.sh admin "DROP TABLE IF EXISTS $COPY" >/dev/null 2>&1

has_demo() { [[ -n "$(./scripts/trino.sh admin "SHOW TABLES FROM lakehouse.auswertung LIKE 'bahn_puenktlichkeit'" 2>/dev/null)" ]]; }
if has_demo; then
  echo "Demo data (rail and weather)"
  for t in rohdaten.bahn_halte rohdaten.bahn_bahnhoefe rohdaten.wetter_messwerte \
      auswertung.bahn_halte_mit_wetter auswertung.wetter_je_stunde auswertung.bahn_puenktlichkeit; do
    expect_ok   "user reads $t"                  user "SELECT * FROM lakehouse.$t LIMIT 1"
  done
  expect_value  "the report table has every stop"  admin \
    "SELECT (SELECT sum(halte) FROM lakehouse.auswertung.bahn_puenktlichkeit) = (SELECT count(*) FROM lakehouse.auswertung.bahn_halte_mit_wetter)" "True"
  expect_value  "12 months are loaded"           user "SELECT count(DISTINCT date_trunc('month', zeit)) FROM lakehouse.rohdaten.bahn_halte" "12"
fi

if has_demo && [[ "$(curl -s -o /dev/null -w '%{http_code}' http://superset.localhost:8080/health)" == 200 ]]; then
  echo "Superset (Keycloak login, queries impersonated in Trino)"
  out=$(python3 scripts/superset_check.py user "SELECT count(*) AS n FROM auswertung.bahn_puenktlichkeit" "SELECT count(*) AS n FROM ladeprotokoll.betrieb.geladene_dateien" 2>&1)
  sed -n 2p <<<"$out" | grep -q '^OK'     && ok "user queries the report table in SQL Lab"          || bad "user queries the report table in SQL Lab" "$out"
  sed -n 3p <<<"$out" | grep -q '^DENIED.*Access Denied' && ok "user is denied ladeprotokoll in SQL Lab"  || bad "user is denied ladeprotokoll in SQL Lab" "$out"
  out=$(python3 scripts/superset_check.py admin "SELECT count(*) AS n FROM ladeprotokoll.betrieb.geladene_dateien" 2>&1)
  sed -n 2p <<<"$out" | grep -q '^OK'     && ok "admin queries ladeprotokoll in SQL Lab"    || bad "admin queries ladeprotokoll in SQL Lab" "$out"
fi

echo "Workspace"
page() {  # page <description> <url> <text in the answer, after redirects>
  local out; out=$(curl -sL --max-time 20 "$2" 2>&1); grep -q "$3" <<<"$out" && ok "$1" || bad "$1" "$(head -c 300 <<<"$out")"; }
page "sign-in leads to Keycloak"              http://localhost:8080/          kc-login
page "legal page is open without a login"     http://localhost:8080/legal     Datenquellen
page "guide answers"                          http://docs.localhost:8080/     "Just a Lakehouse"

if has_demo; then
  echo "Role sync (Keycloak group -> Lakekeeper role)"
  trap 'python3 scripts/kc_group.py add user lakehouse-users >/dev/null 2>&1; make -s sync >/dev/null 2>&1' EXIT
  python3 scripts/kc_group.py remove user lakehouse-users >/dev/null && make -s sync >/dev/null 2>&1
  eventually denied "user loses access after leaving lakehouse-users" user "SELECT count(*) FROM lakehouse.auswertung.bahn_puenktlichkeit"
  python3 scripts/kc_group.py add user lakehouse-users >/dev/null && make -s sync >/dev/null 2>&1
  eventually ok     "user regains access after rejoining"             user "SELECT count(*) FROM lakehouse.auswertung.bahn_puenktlichkeit"
  trap - EXIT
fi

./scripts/trino.sh admin "DROP TABLE IF EXISTS lakehouse.rohdaten.smoke" >/dev/null 2>&1
echo "$pass passed, $fail failed"
[[ $fail -eq 0 ]]
