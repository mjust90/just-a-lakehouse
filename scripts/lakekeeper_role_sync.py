"""Sync Keycloak group membership into Lakekeeper roles (stdlib only, idempotent).

Keycloak is the single source of truth for *who* is in a group; Lakekeeper/OpenFGA
holds *what* the role may do (grants are set up by lakekeeper_bootstrap.py).
For every group in SYNC_GROUPS, the Lakekeeper role with the same name gets exactly
the group's members as direct user assignees: missing users are created in
Lakekeeper, members that left the group are removed. Role-in-role assignments are
left untouched.

Runs as a CronJob (every 2 minutes) and once at the end of the bootstrap job.
The `lakekeeper-admin` service account needs the Keycloak realm-management roles
`view-users` and `query-groups`, and the client scope `kc-admin-api` (puts the admin
API into the token audience); see deploy/base/keycloak-realm.json.
"""
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

LK = os.environ.get("LAKEKEEPER_URL", "http://lakekeeper:8181").rstrip("/")
KC_ADMIN = os.environ.get("KEYCLOAK_ADMIN_API", "http://keycloak:8080/admin/realms/lakehouse").rstrip("/")
SOURCES = json.loads((Path(__file__).parent / "sources.json").read_text())   # groups of the connected sources
SYNC_GROUPS = sorted({g for g in os.environ.get("SYNC_GROUPS", "lakehouse-admins,lakehouse-users,lakehouse-demo").split(",") if g}
                     | {g for s in SOURCES for g in s["groups"]})
USER_PREFIX = "oidc~"  # Lakekeeper id = oidc~<preferred_username> (LAKEKEEPER__OPENID_SUBJECT_CLAIM)


def token():
    data = urllib.parse.urlencode({
        "grant_type": "client_credentials",
        "client_id": os.environ["CLIENT_ID"],
        "client_secret": os.environ["CLIENT_SECRET"],
        "scope": "profile",
    }).encode()
    with urllib.request.urlopen(os.environ["TOKEN_ENDPOINT"], data, timeout=10) as r:
        return json.load(r)["access_token"]


def call(tok, method, url, body=None):
    req = urllib.request.Request(url, method=method,
                                 data=None if body is None else json.dumps(body).encode())
    req.add_header("Authorization", f"Bearer {tok}")
    req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            raw = r.read()
            return json.loads(raw) if raw else None
    except urllib.error.HTTPError as e:
        hint = ""
        if e.code in (401, 403) and url.startswith(KC_ADMIN):
            import base64
            claims = json.loads(base64.urlsafe_b64decode(tok.split(".")[1] + "=="))
            hint = (f" (token iss={claims.get('iss')}, realm-management roles="
                    f"{claims.get('resource_access', {}).get('realm-management', {}).get('roles')})")
        raise SystemExit(f"{method} {url} -> {e.code}: {e.read().decode()[:300]}{hint}")


def keycloak_members(tok, group):
    groups = call(tok, "GET", f"{KC_ADMIN}/groups?exact=true&briefRepresentation=true&search="
                  + urllib.parse.quote(group))
    match = next((g for g in groups or [] if g["name"] == group), None)
    if match is None:
        print(f"! Keycloak group {group!r} not found: its role gets no members")
        return {}
    members = call(tok, "GET", f"{KC_ADMIN}/groups/{match['id']}/members?max=10000&briefRepresentation=true")
    return {m["username"]: m for m in members if m.get("enabled", True)}


def sync(tok):
    roles = call(tok, "GET", f"{LK}/management/v1/role?pageSize=1000")["roles"]
    role_ids = {r["name"]: r["id"] for r in roles}
    for group in SYNC_GROUPS:
        if group not in role_ids:
            print(f"! Lakekeeper role {group!r} not found, skipping (created by the bootstrap job)")
            continue
        members = keycloak_members(tok, group)
        wanted = {USER_PREFIX + name for name in members}
        for name, m in members.items():  # make sure the user exists before assigning it
            if name.startswith("service-account-"):   # created by the bootstrap as an application
                continue
            full = " ".join(p for p in (m.get("firstName"), m.get("lastName")) if p) or name
            call(tok, "POST", f"{LK}/management/v1/user", {
                "id": USER_PREFIX + name, "name": full, "email": m.get("email"),
                "user-type": "human", "update-if-exists": True})
        path = f"{LK}/management/v1/permissions/role/{role_ids[group]}/assignments"
        current = {a["user"] for a in call(tok, "GET", path)["assignments"]
                   if a.get("type") == "assignee" and "user" in a}
        add, remove = sorted(wanted - current), sorted(current - wanted)
        if add or remove:
            call(tok, "POST", path, {
                "writes": [{"type": "assignee", "user": u} for u in add],
                "deletes": [{"type": "assignee", "user": u} for u in remove]})
        print(f"role {group}: {len(wanted)} member(s)"
              + (f", added {add}" if add else "") + (f", removed {remove}" if remove else ""))


if __name__ == "__main__":
    sync(token())
    sys.exit(0)
