"""Keycloak settings on top of the realm file, applied through the admin API. Idempotent, runs after every `make workspace`.

The realm file is only imported when the realm does not exist yet, so everything added later is kept here.

  - Clients sql-editor (workspace, confidential + PKCE), api-loader and table-loader (service accounts); optional trino-ui
    (web UI of Trino with OAuth, TRINO_UI_URL).
  - E-mail, first and last name are optional: people are identified by their username.
  - Demo access (DEMO_PASSWORD set): user `demo` in group lakehouse-demo, shared by all visitors. Only the
    workspace server signs it in (link /demo, password grant of client sql-editor). Everywhere else the flows
    "browser-no-demo" and "direct-grant-no-demo" refuse the realm role `demo`, also on the login page of the workspace:
    whoever signs in there could change the password for all others (kc_action=UPDATE_PASSWORD needs no role).
    Without DEMO_PASSWORD an existing user `demo` is disabled.

For servers, off by default:
  - SSO_ISSUER: sign-in through another OpenID provider. This Keycloak authenticates there as SSO_CLIENT_ID with a JWT signed by its
    own realm key (private_key_jwt, no shared secret). Values of the claim "groups" listed in SSO_GROUPS are mapped to the groups
    of the same name on every login; a person without one gets an account, but no rights.
    An existing user with the same username is linked WITHOUT asking: only use a provider that decides itself who
    may sign in and whose usernames nobody can choose freely.
  - GITHUB_CLIENT_ID/SECRET: "Sign in with GitHub", invite-only: unknown accounts are denied.
  - OWNER_LOGIN: this user gets OWNER_GROUPS and is realm admin; with GitHub linked to the account OWNER_GITHUB_ID. Set the same name
    for scripts/lakekeeper_bootstrap.py.
  - SSO_ONLY=on: the accounts `admin` and `user` of the realm file are deleted. People sign in through SSO, or with an account an
    administrator creates in this realm; those need a second factor (authenticator app). Password grants are off for every
    client but the server of the workspace (demo).

Environment: KEYCLOAK_URL, KC_BOOTSTRAP_ADMIN_USERNAME/PASSWORD (master admin), SQL_EDITOR_URL, SQL_EDITOR_CLIENT_SECRET,
API_LOADER_CLIENT_SECRET, TABLE_LOADER_CLIENT_SECRET; optional DEMO_PASSWORD, TRINO_UI_URL, TRINO_UI_CLIENT_SECRET and the ones above.
"""
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request

KC = os.environ.get("KEYCLOAK_URL", "http://keycloak:8080")
REALM = f"{KC}/admin/realms/lakehouse"
ENV = os.environ


def token():
    data = urllib.parse.urlencode({
        "grant_type": "password", "client_id": "admin-cli",
        "username": ENV["KC_BOOTSTRAP_ADMIN_USERNAME"], "password": ENV["KC_BOOTSTRAP_ADMIN_PASSWORD"],
    }).encode()
    with urllib.request.urlopen(f"{KC}/realms/master/protocol/openid-connect/token", data) as r:
        return json.load(r)["access_token"]


TOKEN = None


def api(method, path, body=None):
    req = urllib.request.Request(REALM + path, method=method,
                                 data=None if body is None else json.dumps(body).encode(),
                                 headers={"Authorization": f"Bearer {TOKEN}", "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req) as r:
            raw = r.read()
            return json.loads(raw) if raw else None
    except urllib.error.HTTPError as e:
        if e.code == 404 and method == "GET":
            return None
        raise SystemExit(f"{method} {path}: {e.code} {e.read().decode()[:300]}")


def q(s):
    return urllib.parse.quote(s, safe="")


def ensure_flow():
    alias = "github-invite-only"
    if not any(f["alias"] == alias for f in api("GET", "/authentication/flows")):
        api("POST", "/authentication/flows", {
            "alias": alias, "providerId": "basic-flow", "topLevel": True, "builtIn": False,
            "description": "First GitHub login without a linked user: deny (invite-only).",
        })
    execs = api("GET", f"/authentication/flows/{alias}/executions")
    deny = next((e for e in execs if e.get("providerId") == "deny-access-authenticator"), None)
    if deny is None:
        api("POST", f"/authentication/flows/{alias}/executions/execution", {"provider": "deny-access-authenticator"})
        deny = next(e for e in api("GET", f"/authentication/flows/{alias}/executions")
                    if e.get("providerId") == "deny-access-authenticator")
    if deny["requirement"] != "REQUIRED":
        deny["requirement"] = "REQUIRED"
        api("PUT", f"/authentication/flows/{alias}/executions", deny)
    return alias


def ensure_idp(flow):
    idp = {
        "alias": "github", "providerId": "github", "displayName": "GitHub", "enabled": True,
        "trustEmail": False, "storeToken": False, "firstBrokerLoginFlowAlias": flow,
        "config": {"clientId": ENV["GITHUB_CLIENT_ID"], "clientSecret": ENV["GITHUB_CLIENT_SECRET"],
                   "syncMode": "IMPORT", "defaultScope": "read:user"},
    }
    if api("GET", "/identity-provider/instances/github") is None:
        api("POST", "/identity-provider/instances", idp)
    else:
        api("PUT", "/identity-provider/instances/github", idp)
    print("identity provider github: ok (invite-only)")


def ensure_sso_flow():
    """First login via SSO: create the user, or link an existing one with the same username.
    Only safe if the provider decides who may sign in and nobody can choose a username freely there."""
    alias = "sso-first-login"
    if not any(f["alias"] == alias for f in api("GET", "/authentication/flows")):
        api("POST", "/authentication/flows", {
            "alias": alias, "providerId": "basic-flow", "topLevel": True, "builtIn": False,
            "description": "First login via SSO: create or link the user.",
        })
    path = f"/authentication/flows/{alias}/executions"
    for provider in ("idp-create-user-if-unique", "idp-auto-link"):
        if not any(e.get("providerId") == provider for e in api("GET", path)):
            api("POST", f"{path}/execution", {"provider": provider})
    for e in api("GET", path):
        if e.get("providerId") in ("idp-create-user-if-unique", "idp-auto-link") and e["requirement"] != "ALTERNATIVE":
            e["requirement"] = "ALTERNATIVE"
            api("PUT", path, e)
    return alias


def ensure_sso(flow):
    iss = ENV["SSO_ISSUER"].rstrip("/")
    oidc = f"{iss}/protocol/openid-connect"
    idp = {
        "alias": "sso", "providerId": "oidc", "displayName": "SSO", "enabled": True,
        "trustEmail": False, "storeToken": False, "firstBrokerLoginFlowAlias": flow,
        "config": {"issuer": iss, "authorizationUrl": f"{oidc}/auth", "tokenUrl": f"{oidc}/token",
                   "userInfoUrl": f"{oidc}/userinfo", "logoutUrl": f"{oidc}/logout",
                   "jwksUrl": f"{oidc}/certs", "useJwksUrl": "true", "validateSignature": "true",
                   "clientId": ENV["SSO_CLIENT_ID"], "clientAuthMethod": "private_key_jwt",
                   "clientAssertionSigningAlg": "RS256", "pkceEnabled": "true", "pkceMethod": "S256",
                   "defaultScope": "openid profile", "syncMode": "FORCE"},
    }
    if api("GET", "/identity-provider/instances/sso") is None:
        api("POST", "/identity-provider/instances", idp)
    else:
        api("PUT", "/identity-provider/instances/sso", idp)
    have = {m["name"]: m for m in api("GET", "/identity-provider/instances/sso/mappers") or []}
    groups = [g for g in ENV.get("SSO_GROUPS", "").split(",") if g]
    for g in groups:
        m = {"name": f"group {g}", "identityProviderAlias": "sso",
             "identityProviderMapper": "oidc-advanced-group-idp-mapper",
             "config": {"claims": json.dumps([{"key": "groups", "value": g}]),
                        "are.claim.values.regex": "false", "group": f"/{g}", "syncMode": "FORCE"}}
        if m["name"] in have:
            api("PUT", f"/identity-provider/instances/sso/mappers/{have[m['name']]['id']}",
                {**m, "id": have[m["name"]]["id"]})
        else:
            api("POST", "/identity-provider/instances/sso/mappers", m)
    print(f"identity provider sso: {iss} as {ENV['SSO_CLIENT_ID']} (private_key_jwt), groups {groups}")


def relax_user_profile():
    """E-mail and names optional: people are
    identified by their username. Otherwise Keycloak asks for an e-mail on the first GitHub login."""
    profile = api("GET", "/users/profile")
    required = [a for a in profile.get("attributes", [])
                if a.get("name") in ("email", "firstName", "lastName") and a.get("required")]
    for attribute in required:
        del attribute["required"]
    if required:
        api("PUT", "/users/profile", profile)
    print("user profile: e-mail and names optional")


def ensure_owner():
    login, gh_id = ENV["OWNER_LOGIN"], ENV.get("OWNER_GITHUB_ID")
    users = api("GET", f"/users?exact=true&username={q(login)}")
    if not users:
        api("POST", "/users", {"username": login, "enabled": True, "emailVerified": False,
                               "firstName": login, "lastName": "Owner"})
        users = api("GET", f"/users?exact=true&username={q(login)}")
    uid = users[0]["id"]
    if ENV.get("GITHUB_CLIENT_ID") and gh_id:
        links = api("GET", f"/users/{uid}/federated-identity") or []
        if not any(l["identityProvider"] == "github" and l["userId"] == gh_id for l in links):
            if any(l["identityProvider"] == "github" for l in links):
                api("DELETE", f"/users/{uid}/federated-identity/github")
            api("POST", f"/users/{uid}/federated-identity/github",
                {"identityProvider": "github", "userId": gh_id, "userName": login})
    groups = {g["name"]: g["id"] for g in api("GET", "/groups?briefRepresentation=true&max=1000")}
    member = {g["name"] for g in api("GET", f"/users/{uid}/groups")}
    for name in [g for g in ENV.get("OWNER_GROUPS", "").split(",") if g]:
        if name not in member:
            api("PUT", f"/users/{uid}/groups/{groups[name]}")
    management = api("GET", "/clients?clientId=realm-management")[0]["id"]
    role = api("GET", f"/clients/{management}/roles/realm-admin")
    api("POST", f"/users/{uid}/role-mappings/clients/{management}", [role])
    print(f"owner {login}: groups {ENV.get('OWNER_GROUPS')}, realm admin")


GROUPS_MAPPER = {"name": "groups", "protocol": "openid-connect", "protocolMapper": "oidc-group-membership-mapper",
                 "config": {"claim.name": "groups", "full.path": "false", "id.token.claim": "true",
                            "access.token.claim": "true", "userinfo.token.claim": "true"}}


def ensure_token_exchange(client_id):
    """Lets a confidential client swap the token of a signed-in person for one of the same person that is only
    valid for Lakekeeper (standard token exchange). The audience comes from the optional scope `lakekeeper`,
    so the normal tokens of the client do not carry it."""
    def find():
        return next((s for s in api("GET", "/client-scopes") if s["name"] == "lakekeeper"), None)
    if find() is None:
        api("POST", "/client-scopes", {
            "name": "lakekeeper", "protocol": "openid-connect",
            "description": "Audience lakekeeper, only on request (token exchange of the workspace)",
            "protocolMappers": [{"name": "audience lakekeeper", "protocol": "openid-connect",
                                 "protocolMapper": "oidc-audience-mapper",
                                 "config": {"included.client.audience": "lakekeeper", "access.token.claim": "true",
                                            "id.token.claim": "false"}}]})
    cid = api("GET", f"/clients?clientId={q(client_id)}")[0]["id"]
    api("PUT", f"/clients/{cid}/optional-client-scopes/{find()['id']}")
    print(f"client {client_id}: token exchange for lakekeeper")


def ensure_client(rep):
    found = api("GET", f"/clients?clientId={q(rep['clientId'])}")
    if not found:
        api("POST", "/clients", rep)
    else:
        cid = found[0]["id"]
        api("PUT", f"/clients/{cid}", {**found[0], **{k: v for k, v in rep.items() if k != "protocolMappers"}})
        have = {m["name"] for m in api("GET", f"/clients/{cid}/protocol-mappers/models")}
        for m in rep.get("protocolMappers", []):
            if m["name"] not in have:
                api("POST", f"/clients/{cid}/protocol-mappers/models", m)
    print(f"client {rep['clientId']}: ok")


DEMO = "demo"
DEMO_GROUP = "lakehouse-demo"
# (provider or subflow, requirement, children). The outer level has only REQUIRED/CONDITIONAL parts, so the check also runs
# when somebody is already signed in (cookie), not only after the password form.
SSO_ONLY = ENV.get("SSO_ONLY") == "on"
REFUSE_DEMO = ("refuse demo", "CONDITIONAL", [("conditional-user-role", "REQUIRED"), ("deny-access-authenticator", "REQUIRED")])
# With SSO_ONLY the code is asked from everybody who types a password; without one Keycloak has it set up first.
SECOND_FACTOR = ("auth-otp-form", "REQUIRED") if SSO_ONLY else \
    ("second factor", "CONDITIONAL", [("conditional-user-configured", "REQUIRED"), ("auth-otp-form", "REQUIRED")])
NO_DEMO_FLOWS = {
    "browser": ("browser-second-factor" if SSO_ONLY else "browser-no-demo", [
        ("sign in", "REQUIRED", [
            ("auth-cookie", "ALTERNATIVE"), ("identity-provider-redirector", "ALTERNATIVE"),
            ("password form", "ALTERNATIVE", [
                ("auth-username-password-form", "REQUIRED"), SECOND_FACTOR])]),
        REFUSE_DEMO]),
    "direct_grant": ("direct-grant-no-demo", [
        ("direct-grant-validate-username", "REQUIRED"), ("direct-grant-validate-password", "REQUIRED"),
        ("second factor", "CONDITIONAL", [("conditional-user-configured", "REQUIRED"), ("direct-grant-validate-otp", "REQUIRED")]),
        REFUSE_DEMO]),
}


def ensure_no_demo_flow(alias, parts):
    if not any(f["alias"] == alias for f in api("GET", "/authentication/flows")):
        api("POST", "/authentication/flows", {"alias": alias, "providerId": "basic-flow", "topLevel": True, "builtIn": False,
                                              "description": "Sign-in for everybody except the shared demo user."})

    def add(parent, children):
        for name, requirement, *nested in children:
            path = f"/authentication/flows/{q(parent)}/executions"
            title = f"{alias}: {name}"   # subflow names are unique in the realm
            def find():
                return next((e for e in api("GET", path) if e["level"] == 0
                             and (e.get("displayName") == title if nested else e.get("providerId") == name)), None)
            if find() is None:
                api("POST", f"{path}/flow", {"alias": title, "type": "basic-flow", "provider": "registration-page-form", "description": ""}) \
                    if nested else api("POST", f"{path}/execution", {"provider": name})
            found = find()
            if found["requirement"] != requirement:
                api("PUT", path, {**found, "requirement": requirement})
            if name == "conditional-user-role" and not found.get("authenticationConfig"):
                api("POST", f"/authentication/executions/{found['id']}/config",
                    {"alias": f"{alias} role", "config": {"condUserRole": DEMO, "negate": "false"}})
            if nested:
                add(title, nested[0])
    add(alias, parts)
    return next(f["id"] for f in api("GET", "/authentication/flows") if f["alias"] == alias)


def ensure_flows():
    """Sign-in flows of every client: refuse the demo user and, with SSO_ONLY, ask for the second factor."""
    if api("GET", f"/roles/{DEMO}") is None:
        api("POST", "/roles", {"name": DEMO, "description": "Shared demo user: only through the link /demo of the workspace"})
    flows = {kind: ensure_no_demo_flow(*flow) for kind, flow in NO_DEMO_FLOWS.items()}
    for client in api("GET", "/clients?max=1000"):
        if client.get("bearerOnly"):
            continue
        # an empty value is "no override": the server of the workspace may sign in demo
        wanted = {**flows, "direct_grant": ""} if client["clientId"] == "sql-editor" else flows
        have = {k: v for k, v in (client.get("authenticationFlowBindingOverrides") or {}).items() if v}
        grants = client.get("directAccessGrantsEnabled", False) and (not SSO_ONLY or client["clientId"] == "sql-editor")
        if have != {k: v for k, v in wanted.items() if v} or grants != client.get("directAccessGrantsEnabled", False):
            api("PUT", f"/clients/{client['id']}", {**client, "authenticationFlowBindingOverrides": wanted,
                                                    "directAccessGrantsEnabled": grants})
    if SSO_ONLY:   # also for clients somebody adds by hand
        api("PUT", "", {"browserFlow": NO_DEMO_FLOWS["browser"][0], "bruteForceProtected": True, "passwordPolicy": "length(12)"})
        print("sign-in: SSO, or password with second factor")


def remove_local_accounts():
    """The accounts of the realm file, recognised by their address, so nobody else of that name is touched."""
    for name in ("admin", "user"):
        for user in api("GET", f"/users?exact=true&username={name}"):
            if user.get("email") == f"{name}@lakehouse.local":
                api("DELETE", f"/users/{user['id']}")
                print(f"local account {name}: deleted")


def ensure_demo():
    users = api("GET", f"/users?exact=true&username={DEMO}")
    password = ENV.get("DEMO_PASSWORD")
    if not password:
        if users and users[0]["enabled"]:
            api("PUT", f"/users/{users[0]['id']}", {**users[0], "enabled": False})
            api("POST", f"/users/{users[0]['id']}/logout")
        print("demo access: off")
        return
    if not any(g["name"] == DEMO_GROUP for g in api("GET", "/groups?briefRepresentation=true&max=1000")):
        api("POST", "/groups", {"name": DEMO_GROUP})
    group = next(g["id"] for g in api("GET", "/groups?briefRepresentation=true&max=1000") if g["name"] == DEMO_GROUP)
    role = api("GET", f"/roles/{DEMO}")
    api("POST", f"/groups/{group}/role-mappings/realm", [role])
    if not users:
        api("POST", "/users", {"username": DEMO, "enabled": False})
        users = api("GET", f"/users?exact=true&username={DEMO}")
    uid = users[0]["id"]
    api("POST", f"/users/{uid}/role-mappings/realm", [role])
    others = [r for r in api("GET", f"/users/{uid}/role-mappings/realm") if r["name"] != DEMO]
    if others:   # default-roles-*: contains manage-account
        api("DELETE", f"/users/{uid}/role-mappings/realm", others)
    for g in api("GET", f"/users/{uid}/groups"):
        if g["name"] != DEMO_GROUP:
            api("DELETE", f"/users/{uid}/groups/{g['id']}")
    api("PUT", f"/users/{uid}/groups/{group}")
    api("PUT", f"/users/{uid}/reset-password", {"type": "password", "value": password, "temporary": False})
    api("PUT", f"/users/{uid}", {**api("GET", f"/users/{uid}"), "enabled": True, "requiredActions": []})
    print(f"demo access: user {DEMO} in {DEMO_GROUP}, only through /demo")


def main():
    global TOKEN
    TOKEN = token()
    api("PUT", "", {"loginTheme": "lakehouse"})   # only this field changes
    relax_user_profile()
    if ENV.get("SSO_ISSUER"):
        ensure_sso(ensure_sso_flow())
    if ENV.get("GITHUB_CLIENT_ID"):
        ensure_idp(ensure_flow())
    if ENV.get("OWNER_LOGIN"):
        ensure_owner()
    if ENV.get("TRINO_UI_URL"):
        trino = ENV["TRINO_UI_URL"].rstrip("/")
        ensure_client({
            "clientId": "trino-ui", "name": "Trino web UI", "enabled": True, "publicClient": False,
            "secret": ENV["TRINO_UI_CLIENT_SECRET"], "standardFlowEnabled": True,
            "directAccessGrantsEnabled": False, "serviceAccountsEnabled": False,
            "redirectUris": [f"{trino}/oauth2/callback"], "webOrigins": [trino],
            "protocolMappers": [{"name": "audience trino-ui", "protocol": "openid-connect",
                                 "protocolMapper": "oidc-audience-mapper",
                                 "config": {"included.client.audience": "trino-ui", "access.token.claim": "true",
                                            "id.token.claim": "false"}}],
        })
    if ENV.get("SQL_EDITOR_URL"):
        # SQL editor (editor/server.py): confidential client, PKCE; its access token goes to Trino
        # (audience trino), so queries run with the user's own permissions.
        sql = ENV["SQL_EDITOR_URL"].rstrip("/")
        ensure_client({
            "clientId": "sql-editor", "name": "SQL editor", "enabled": True, "publicClient": False,
            "secret": ENV["SQL_EDITOR_CLIENT_SECRET"], "standardFlowEnabled": True,
            # The link /demo signs in the shared demo user on the server; the password never reaches a browser.
            "directAccessGrantsEnabled": bool(ENV.get("DEMO_PASSWORD")), "serviceAccountsEnabled": False,
            "redirectUris": [f"{sql}/callback"], "webOrigins": [sql],
            "attributes": {"pkce.code.challenge.method": "S256", "post.logout.redirect.uris": f"{sql}/*",
                           "standard.token.exchange.enabled": "true"},
            "protocolMappers": [GROUPS_MAPPER,
                                {"name": "audience trino", "protocol": "openid-connect",
                                 "protocolMapper": "oidc-audience-mapper",
                                 "config": {"included.client.audience": "trino", "access.token.claim": "true",
                                            "id.token.claim": "false"}}],
        })
        ensure_token_exchange("sql-editor")   # tab "Freigaben": changes grants in Lakekeeper as the person
    # Loaders of APIs (scripts/api_loader.py) and of database tables (table_loader.py): service accounts that work in Trino and read their
    # tasks in Lakekeeper. What they may do there is given by the admins, schema by schema (editor/apis.py, databases.py).
    for loader, title in (("api-loader", "Loader of APIs"), ("table-loader", "Loader of database tables")):
        secret = ENV.get(loader.upper().replace("-", "_") + "_CLIENT_SECRET")
        if not secret:
            continue
        ensure_client({
            "clientId": loader, "name": title, "enabled": True, "publicClient": False,
            "secret": secret, "standardFlowEnabled": False,
            "directAccessGrantsEnabled": False, "serviceAccountsEnabled": True,
            "protocolMappers": [{"name": f"audience {audience}", "protocol": "openid-connect", "protocolMapper": "oidc-audience-mapper",
                                 "config": {"included.custom.audience": audience, "access.token.claim": "true", "id.token.claim": "false"}}
                                for audience in ("trino", "lakekeeper")],
        })
    ensure_flows()   # after the clients: covers every one created above, and before the demo user
    ensure_demo()
    if SSO_ONLY:
        # rail/run.sh loads the demo data with Trino's own service account, which may write already (data_admin)
        ensure_client({"clientId": "trino", "protocolMappers": [
            {"name": "audience trino", "protocol": "openid-connect", "protocolMapper": "oidc-audience-mapper",
             "config": {"included.client.audience": "trino", "access.token.claim": "true", "id.token.claim": "false"}}]})
        cid = api("GET", "/clients?clientId=trino")[0]["id"]
        account = api("GET", f"/clients/{cid}/service-account-user")["id"]
        readers = next(g["id"] for g in api("GET", "/groups?briefRepresentation=true&max=1000") if g["name"] == "lakehouse-users")
        api("PUT", f"/users/{account}/groups/{readers}")   # reads the weather source
        remove_local_accounts()


if __name__ == "__main__":
    main()
    sys.exit(0)
