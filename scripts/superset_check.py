"""Superset end-to-end check: Keycloak browser login (OIDC code flow) for a demo
user, then run SQL through SQL Lab. Trino sees the Superset user via impersonation,
so Lakekeeper/OpenFGA grants apply per person.

usage: python3 scripts/superset_check.py <user> "<sql>" [<sql> ...]
prints one line per statement: OK <rows> | DENIED <message>
"""
import html
import http.cookiejar
import json
import pathlib
import re
import sys
import urllib.error
import urllib.parse
import urllib.request

import localhost  # noqa: F401  *.localhost in every resolver

BASE = "http://superset.localhost:8080"
ROOT = pathlib.Path(__file__).resolve().parent.parent
env = dict(
    line.rstrip("\n").split("=", 1)
    for line in (ROOT / ".secrets/credentials.env").read_text().splitlines(True)
    if "=" in line and not line.startswith("#")
)
user, statements = sys.argv[1], sys.argv[2:]
password = env[f"USER_{user.upper()}_PASSWORD"]

jar = http.cookiejar.CookieJar()
opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))


def call(url, data=None, headers=None, method=None):
    req = urllib.request.Request(url, data=data, headers=headers or {}, method=method)
    try:
        with opener.open(req, timeout=120) as r:
            return r.status, r.geturl(), r.read().decode()
    except urllib.error.HTTPError as e:
        return e.code, url, e.read().decode()
    finally:
        # Browsers treat *.localhost as a secure context and send Secure cookies
        # over plain http; Python's cookie jar does not, so relax the flag.
        for c in jar:
            c.secure = False


# 1. Superset -> Keycloak login page
_, url, page = call(f"{BASE}/login/keycloak")
action = html.unescape(re.search(r'action="([^"]+)"', page).group(1))
# 2. Submit the Keycloak form -> redirect back to Superset (session cookie)
form = urllib.parse.urlencode({"username": user, "password": password}).encode()
status, url, _ = call(action, data=form)
if not url.startswith(BASE):
    sys.exit(f"login failed for {user}: ended at {url.split('?')[0]} ({status})")

me = json.loads(call(f"{BASE}/api/v1/me/")[2])["result"]
roles = json.loads(call(f"{BASE}/api/v1/me/roles/")[2])["result"].get("roles", {})
print(f"logged in as {me['username']} roles={sorted(roles)}")
csrf = json.loads(call(f"{BASE}/api/v1/security/csrf_token/")[2])["result"]
dbs = json.loads(call(f"{BASE}/api/v1/database/?q=" + urllib.parse.quote("(columns:!(id,database_name))"))[2])
db_id = next(d["id"] for d in dbs["result"] if d["database_name"] == "Lakehouse (Trino)")

for sql in statements:
    body = json.dumps({"database_id": db_id, "sql": sql, "runAsync": False, "catalog": "lakehouse"}).encode()
    status, _, out = call(
        f"{BASE}/api/v1/sqllab/execute/", data=body,
        headers={"Content-Type": "application/json", "X-CSRFToken": csrf, "Referer": BASE},
    )
    res = json.loads(out)
    if status == 200 and res.get("status") == "success":
        print(f"OK {res['data']}  <- {sql}")
    else:
        msg = res.get("message") or (res.get("errors") or [{}])[0].get("message", out[:200])
        print(f"DENIED {str(msg)[:160]}  <- {sql}")
