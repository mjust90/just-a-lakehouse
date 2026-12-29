"""Add/remove a user to/from a Keycloak group in realm "lakehouse" (local demo helper).

usage: python3 scripts/kc_group.py add|remove <username> <group>
Uses the Keycloak bootstrap admin (master realm) from .secrets/credentials.env.
"""
import json
import pathlib
import sys
import urllib.parse
import urllib.request

import localhost  # noqa: F401  *.localhost in every resolver

KC = "http://keycloak.localhost:8080"
ROOT = pathlib.Path(__file__).resolve().parent.parent
env = dict(
    line.split("=", 1)
    for line in (ROOT / ".secrets/credentials.env").read_text().splitlines()
    if "=" in line and not line.startswith("#")
)
action, username, group = sys.argv[1:4]

form = urllib.parse.urlencode({"grant_type": "password", "client_id": "admin-cli",
                               "username": "admin", "password": env["KEYCLOAK_ADMIN_PASSWORD"]}).encode()
with urllib.request.urlopen(f"{KC}/realms/master/protocol/openid-connect/token", form, timeout=10) as r:
    tok = json.load(r)["access_token"]


def call(method, path):
    req = urllib.request.Request(f"{KC}/admin/realms/lakehouse{path}", method=method)
    req.add_header("Authorization", f"Bearer {tok}")
    with urllib.request.urlopen(req, timeout=10) as r:
        raw = r.read()
        return json.loads(raw) if raw else None


user = call("GET", f"/users?exact=true&username={urllib.parse.quote(username)}")[0]
grp = next(g for g in call("GET", f"/groups?exact=true&search={urllib.parse.quote(group)}") if g["name"] == group)
call("PUT" if action == "add" else "DELETE", f"/users/{user['id']}/groups/{grp['id']}")
print(f"{action} {username} {'to' if action == 'add' else 'from'} {group}")
