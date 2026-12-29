"""Idempotent Lakekeeper setup: bootstrap, warehouse, namespaces, users, roles, grants.

Runs in-cluster as a Kubernetes Job (stdlib only). Grants model (OpenFGA):
  project  : admin, OWNER_LOGIN (optional) -> project_admin, trino SA -> data_admin, opa SA -> security_admin
  warehouse: role lakehouse-admins -> modify + create (everything)
  namespace: role lakehouse-users  -> select on rohdaten, auswertung (changes nothing). Not on the
             warehouse: grants only add up, so a warehouse grant would also open the schemas below.
  namespace: beispiele -> select for role lakehouse-demo only, the tables behind the example files of the demo
  namespace: import_<source> (importSchema in sources.json) -> only the groups of that source, which may import
             there without write rights elsewhere. Managed access: owners of a table cannot pass on rights.
             Grants on these schemas are reset to this on every run; grants on single tables are left alone,
             they are the deliberate way to share one copy.
Role *members* come from the Keycloak groups of the same name
(lakekeeper_role_sync.py, run at the end of this job and by a CronJob).
"""
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

LK = os.environ.get("LAKEKEEPER_URL", "http://lakekeeper:8181").rstrip("/")
WAREHOUSE = os.environ.get("WAREHOUSE", "lakehouse")
NAMESPACES = ["rohdaten", "auswertung"]   # shared: read by lakehouse-users; same list: SHARED_SCHEMAS in deploy/workspace/editor.yaml
SAMPLES = "beispiele"   # filled by rail/run.sh, shown by editor/samples.js
PROTECTED_PREFIX = "import_"   # as in editor/grants.py
SOURCES = json.loads((Path(__file__).parent / "sources.json").read_text())
SSO_ONLY = os.environ.get("SSO_ONLY") == "on"   # servers: no account `admin`, see scripts/keycloak_config.py
OWNER = os.environ.get("OWNER_LOGIN")   # a person with every right besides `admin`, as in scripts/keycloak_config.py
USERS = {  # Lakekeeper id -> (name, type)
    "oidc~admin": ("admin", "human"),
    **({f"oidc~{OWNER}": (OWNER, "human")} if OWNER else {}),
    "oidc~service-account-trino": ("Trino engine", "application"),
    "oidc~service-account-opa": ("OPA bridge", "application"),
    "oidc~service-account-api-loader": ("Loader of APIs", "application"),
    "oidc~service-account-table-loader": ("Loader of database tables", "application"),
}
# Their rights on the schemas they load into are given in the workspace (editor/apis.py, databases.py) and stay.
LOADERS = {"oidc~service-account-api-loader", "oidc~service-account-table-loader"}
ROLES = sorted({"lakehouse-admins", "lakehouse-users", "lakehouse-demo", *(g for s in SOURCES for g in s["groups"])})  # members: synced from Keycloak groups


def token():
    data = urllib.parse.urlencode({
        "grant_type": "client_credentials",
        "client_id": os.environ["CLIENT_ID"],
        "client_secret": os.environ["CLIENT_SECRET"],
        "scope": "profile",
    }).encode()
    with urllib.request.urlopen(os.environ["TOKEN_ENDPOINT"], data, timeout=10) as r:
        return json.load(r)["access_token"]


TOKEN = None


def api(method, path, body=None, ok=(200, 201, 204)):
    req = urllib.request.Request(LK + path, method=method,
                                 data=None if body is None else json.dumps(body).encode())
    req.add_header("Authorization", f"Bearer {TOKEN}")
    req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            raw = r.read()
            return r.status, (json.loads(raw) if raw else None)
    except urllib.error.HTTPError as e:
        raw = e.read().decode()
        if e.code in ok:
            return e.code, None
        raise SystemExit(f"{method} {path} -> {e.code}: {raw}")


def wait_ready():
    for _ in range(90):
        try:
            global TOKEN
            TOKEN = token()
            api("GET", "/management/v1/info")
            return
        except (urllib.error.URLError, ConnectionError, SystemExit) as e:
            print("waiting for keycloak/lakekeeper:", e, flush=True)
            time.sleep(2)
    sys.exit("Lakekeeper or Keycloak not reachable")


def assign(path, writes):
    # One by one: Lakekeeper rejects a whole batch (409) as soon as one assignment already exists.
    for write in writes:
        api("POST", path, {"writes": [write], "deletes": []}, ok=(200, 204, 409))


def reset(path, mine, wanted):
    """Make the assignments selected by `mine` exactly `wanted`. Removes first."""
    _, r = api("GET", path)
    current = [a for a in r["assignments"] if mine(a)]
    for a in current:
        if a not in wanted:
            api("POST", path, {"writes": [], "deletes": [a]})
            print(f"removed {a} from {path}")
    assign(path, [a for a in wanted if a not in current])


def main():
    wait_ready()
    _, info = api("GET", "/management/v1/info")
    if not info["bootstrapped"]:
        api("POST", "/management/v1/bootstrap", {"accept-terms-of-use": True, "is-operator": True})
        print("bootstrapped (lakekeeper-admin = operator)")

    if SSO_ONLY:
        del USERS["oidc~admin"]
        api("DELETE", "/management/v1/user/oidc~admin", ok=(200, 204, 404))   # with its rights
    for uid, (name, utype) in USERS.items():
        api("POST", "/management/v1/user",
            {"id": uid, "name": name, "user-type": utype, "update-if-exists": True})

    assign("/management/v1/permissions/project/assignments", [
        *([] if SSO_ONLY else [{"type": "project_admin", "user": "oidc~admin"}]),
        *([{"type": "project_admin", "user": f"oidc~{OWNER}"}] if OWNER else []),
        {"type": "data_admin", "user": "oidc~service-account-trino"},
        {"type": "security_admin", "user": "oidc~service-account-opa"},
    ])

    _, roles = api("GET", "/management/v1/role?pageSize=100")
    role_ids = {r["name"]: r["id"] for r in roles["roles"]}
    for name in ROLES:
        if name not in role_ids:
            _, r = api("POST", "/management/v1/role", {"name": name})
            role_ids[name] = r["id"]

    _, whs = api("GET", "/management/v1/warehouse")
    wh = next((w for w in whs["warehouses"] if w["name"] == WAREHOUSE), None)
    if wh is None:
        _, wh = api("POST", "/management/v1/warehouse", {
            "warehouse-name": WAREHOUSE,
            "storage-profile": {
                "type": "s3", "bucket": "lakehouse", "region": "local",
                "endpoint": "http://objectstore:9000/", "path-style-access": True,
                "flavor": "s3-compat", "sts-enabled": True,
            },
            "storage-credential": {
                "type": "s3", "credential-type": "access-key",
                "aws-access-key-id": os.environ["S3_ACCESS_KEY"],
                "aws-secret-access-key": os.environ["S3_SECRET_KEY"],
            },
            "delete-profile": {"type": "hard"},
        })
        print("warehouse created")
    wh_id = wh.get("warehouse-id") or wh.get("id")
    assign(f"/management/v1/permissions/warehouse/{wh_id}/assignments", [
        {"type": "modify", "role": role_ids["lakehouse-admins"]},
        {"type": "create", "role": role_ids["lakehouse-admins"]},
    ])

    _, cfg = api("GET", f"/catalog/v1/config?warehouse={WAREHOUSE}")
    prefix = cfg["overrides"].get("prefix") or cfg["defaults"]["prefix"]

    def create_namespace(ns):
        api("POST", f"/catalog/v1/{prefix}/namespaces", {"namespace": [ns], "properties": {}}, ok=(200, 409))

    def namespace_ids():
        _, r = api("GET", f"/catalog/v1/{prefix}/namespaces?returnUuids=true&pageSize=1000")
        return {ns[0]: uid for ns, uid in zip(r["namespaces"], r["namespace-uuids"])}

    for ns in (*NAMESPACES, SAMPLES):
        create_namespace(ns)
    ids = namespace_ids()
    for ns in NAMESPACES:
        assign(f"/management/v1/permissions/namespace/{ids[ns]}/assignments",
               [{"type": "select", "role": role_ids[name]} for name in ("lakehouse-users", "lakehouse-demo")])
    assign(f"/management/v1/permissions/namespace/{ids[SAMPLES]}/assignments", [{"type": "select", "role": role_ids["lakehouse-demo"]}])
    # Earlier versions granted select on the whole warehouse. Remove it before protected schemas exist.
    reset(f"/management/v1/permissions/warehouse/{wh_id}/assignments", lambda a: a.get("role") == role_ids["lakehouse-users"], [])

    protected = {s["importSchema"]: s["groups"] for s in SOURCES if s.get("importSchema")}
    for ns in protected:
        create_namespace(ns)
    for ns, uid in namespace_ids().items():
        if not ns.startswith(PROTECTED_PREFIX):
            continue
        # A schema whose source is no longer configured keeps its data, but only admins can read it.
        api("POST", f"/management/v1/permissions/namespace/{uid}/managed-access", {"managed-access": True})
        reset(f"/management/v1/permissions/namespace/{uid}/assignments", lambda a: a["type"] != "ownership" and a.get("user") not in LOADERS,
              [{"type": t, "role": role_ids[g]} for g in protected.get(ns, []) for t in ("select", "create", "write")])
    print(f"warehouse={WAREHOUSE} ({wh_id}) namespaces={NAMESPACES} protected={protected} roles={role_ids}")

    import lakekeeper_role_sync  # same ConfigMap directory
    lakekeeper_role_sync.sync(TOKEN)


if __name__ == "__main__":
    main()
