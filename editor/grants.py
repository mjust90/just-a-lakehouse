"""Grants of one schema, table or view ("Freigaben"). No second rights store:

  Iceberg objects    read from and changed in Lakekeeper with a token of the signed-in person. Lakekeeper
                     decides; this module only narrows what can be asked for: one object of the fixed
                     warehouse, the privileges in RIGHTS, and the roles in GRANT_ROLES.
                     Set by the deployment and therefore not changed here (it would come back or be lost with
                     the next one): reading the shared schemas, and every grant on a protected schema itself.
  Connected sources  the groups configured for one table in sources.json, read-only.

Everything is looked up per request, nothing is cached or stored.
"""

import json
import time
from http.client import HTTPException
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlencode
from urllib.request import Request, urlopen

# Privileges that include reading, per level above a table or view (OpenFGA model of Lakekeeper 0.15).
OBJECT_READ = {"select", "write", "modify", "ownership"}
# What can be given and taken back here, per kind of object. A right on a schema applies to everything in it.
RIGHTS = {"table": ("select", "write"), "view": ("select",), "namespace": ("select", "write", "create")}
READ_ONLY_ROLES = {"lakehouse-demo"}   # anonymous visitors: never more than reading, whatever is configured
TECHNICAL = "oidc~service-account-"   # accounts of the platform itself (Trino, Lakekeeper, OPA): not a grant anybody gave or could change
SEPARATOR = "\x1f"   # between the levels of a namespace in the Iceberg REST protocol
PROTECTED_PREFIX = "import_"   # as in scripts/lakekeeper_bootstrap.py
PROJECT_READ = {"select", "write", "modify", "project_admin", "data_admin"}


class GrantError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status, self.message = status, message


NOT_AVAILABLE = "Freigaben nicht verfügbar."


def source_grants(sources, catalog, schema, table):
    """Groups configured for exactly this table. Anything ambiguous or incomplete is no answer."""
    found = [s for s in sources if s.get("name") == catalog]
    name = f"{schema}.{table}"
    if len(found) != 1 or found[0].get("tables", []).count(name) != 1 or (schema + table).count("."):
        raise GrantError(404, NOT_AVAILABLE)
    groups = found[0].get("groups")
    if not isinstance(groups, list) or not groups or not all(isinstance(g, str) and g for g in groups):
        raise GrantError(404, NOT_AVAILABLE)
    return sorted(set(groups))


def audit(**fields):
    """One JSON line per change or refused change. Never contains tokens."""
    stamp = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    print(json.dumps({"log": "audit", "time": stamp, **fields}, ensure_ascii=False), flush=True)


class Lakekeeper:
    """The few calls the tab needs, as the person the token belongs to."""

    def __init__(self, url, token, warehouse, grant_roles, shared=()):
        self.url, self.token, self.warehouse, self.grant_roles, self.shared, self.prefix = url, token, warehouse, grant_roles, set(shared), None

    def call(self, method, path, body=None, ok=(200, 204)):
        request = Request(self.url + path, method=method, data=None if body is None else json.dumps(body).encode(),
                          headers={"Authorization": f"Bearer {self.token}", "Content-Type": "application/json"})
        try:
            with urlopen(request, timeout=15) as response:
                raw = response.read()
                return response.status, json.loads(raw) if raw else {}
        except HTTPError as error:
            raw = error.read()
            if error.code in ok:
                try:
                    return error.code, json.loads(raw)
                except ValueError:
                    return error.code, {}
            if error.code in (401, 403):
                raise GrantError(403, "Lakekeeper erlaubt dir das nicht.") from None
            if error.code == 404:
                raise GrantError(404, NOT_AVAILABLE) from None
            raise GrantError(502, f"Lakekeeper hat mit HTTP {error.code} geantwortet.") from None
        except (URLError, HTTPException, OSError, ValueError):
            raise GrantError(502, "Lakekeeper ist nicht erreichbar.") from None

    def pages(self, path, **query):
        token = ""
        while True:
            _, page = self.call("GET", f"{path}?{urlencode({**query, 'pageSize': 1000, 'pageToken': token})}")
            yield page
            token = page.get("next-page-token")
            if not token:
                return

    def resolve(self, schema, name=None):
        """Table or view by name, without a name the schema. Only finds what Lakekeeper shows this person."""
        _, config = self.call("GET", f"/catalog/v1/config?{urlencode({'warehouse': self.warehouse})}")
        prefix = config.get("overrides", {}).get("prefix") or config["defaults"]["prefix"]
        namespace = f"/catalog/v1/{quote(prefix, safe='')}/namespaces/{quote(schema, safe='')}"
        _, details = self.call("GET", namespace)
        if name is None:
            uid = details["properties"]["namespace_id"]
            return {"kind": "namespace", "id": uid, "warehouse": prefix, "namespace": uid}
        for kind in ("table", "view"):
            for page in self.pages(f"{namespace}/{kind}s", returnUuids="true"):
                for identifier, uid in zip(page["identifiers"], page["table-uuids"]):
                    if identifier == {"namespace": [schema], "name": name}:
                        return {"kind": kind, "id": uid, "warehouse": prefix, "path": f"{namespace}/{kind}s/{quote(name, safe='')}",
                                "namespace": details["properties"]["namespace_id"]}
        raise GrantError(404, NOT_AVAILABLE)

    def roles(self):
        return [role for page in self.pages("/management/v1/role") for role in page["roles"]]

    @staticmethod
    def permissions(found):
        if found["kind"] == "namespace":
            return f"/management/v1/permissions/namespace/{found['id']}"
        return f"/management/v1/permissions/warehouse/{found['warehouse']}/{found['kind']}/{found['id']}"

    def rights(self, kind, schema, role):
        """What may be given to or taken from this role on this kind of object, see the top of this file."""
        if kind == "namespace" and schema.startswith(PROTECTED_PREFIX):
            return []
        rights = [r for r in RIGHTS[kind] if r == "select" or role not in READ_ONLY_ROLES]
        return [r for r in rights if not self.fixed(kind, schema, r)]

    def fixed(self, kind, schema, right):
        return kind == "namespace" and schema in self.shared and right == "select"

    def show(self, schema, name=None):
        found = self.resolve(schema, name)
        result = {"kind": found["kind"], "id": found["id"], "readable": False}
        if found["kind"] == "view":
            # Trino stores the owner only for SECURITY DEFINER.
            _, view = self.call("GET", found["path"])
            result["invoker"] = "trino.run-as-owner" not in (view["metadata"].get("properties") or {})
        base = self.permissions(found)
        _, allowed = self.call("GET", f"{base}/authorizer-actions")
        actions = set(allowed["allowed-actions"])
        if "read_assignments" not in actions:
            return result
        roles = self.roles()
        names = {role["id"]: role["name"] for role in roles}

        def entry(assignment):
            if "role" in assignment:
                role = names.get(assignment["role"])
                return {"type": "role", "name": role or assignment["role"], "label": self.grant_roles.get(role)}
            return {"type": "user", "name": assignment["user"].removeprefix("oidc~"), "label": None}

        _, direct = self.call("GET", f"{base}/assignments")
        eligible = self.eligible(roles)
        result.update(
            readable=True,
            direct=[{**entry(a), "privilege": a["type"], "fixed": "role" in a and self.fixed(found["kind"], schema, a["type"]),
                     "shareable": a.get("role") in eligible.values() and a["type"] in self.rights(found["kind"], schema, names[a["role"]])}
                    for a in direct["assignments"] if not a.get("user", "").startswith(TECHNICAL)],
            inherited=self.inherited(found, schema, entry),
            roles=[{"name": role, "label": self.grant_roles[role], "public": role in READ_ONLY_ROLES,
                    "rights": [r for r in self.rights(found["kind"], schema, role) if f"grant_{r}" in actions]} for role in eligible],
            canGrant=any(f"grant_{r}" in actions for r in RIGHTS[found["kind"]]),
            canRevoke="grant_manage_grants" in actions,   # Lakekeeper: taking back needs manage_grants
        )
        return result

    def may_add_schemas(self):
        self.namespaces()   # looks up the id of the warehouse
        _, answer = self.call("GET", f"/management/v1/permissions/warehouse/{quote(self.prefix, safe='')}/access")
        return "create_namespace" in answer["allowed-actions"]

    def protected_schema(self, schema, helper=None):
        """Creates a schema nobody but the admins, who own the whole warehouse, can read or pass on. `helper`: account of the
        platform that works in it, given its rights by this person."""
        self.call("POST", self.namespaces(), {"namespace": [schema], "properties": {}}, ok=(200, 409))
        found = self.resolve(schema)
        self.call("POST", f"/management/v1/permissions/namespace/{found['id']}/managed-access", {"managed-access": True})
        for right in ("modify", "create") if helper else ():
            self.call("POST", f"{self.permissions(found)}/assignments", {"writes": [{"type": right, "user": helper}]}, ok=(200, 204, 409))   # 409: has it

    # Namespaces with properties, used for the connected databases (databases.py).
    def namespaces(self, *levels):
        if not self.prefix:
            _, config = self.call("GET", f"/catalog/v1/config?{urlencode({'warehouse': self.warehouse})}")
            self.prefix = config.get("overrides", {}).get("prefix") or config["defaults"]["prefix"]
        base = f"/catalog/v1/{quote(self.prefix, safe='')}/namespaces"
        return f"{base}/{quote(SEPARATOR.join(levels), safe='')}" if levels else base

    def children(self, parent):
        names, token = [], ""
        while True:
            status, page = self.call("GET", f"{self.namespaces()}?{urlencode({'parent': parent, 'pageSize': 100, 'pageToken': token})}", ok=(200, 404))
            names += [levels[-1] for levels in page.get("namespaces", [])] if status == 200 else []
            token = page.get("next-page-token") or ""
            if not token:
                return sorted(names)

    def properties(self, *levels):
        status, found = self.call("GET", self.namespaces(*levels), ok=(200, 404))
        return found["properties"] if status == 200 else None

    def create(self, *levels, properties):
        status, _ = self.call("POST", self.namespaces(), {"namespace": list(levels), "properties": properties}, ok=(200, 409))
        if status == 409:
            raise GrantError(409, f"Der Name „{levels[-1]}“ ist schon vergeben.")

    def update(self, *levels, updates):
        self.call("POST", f"{self.namespaces(*levels)}/properties", {"updates": updates})

    def delete(self, *levels):
        self.call("DELETE", self.namespaces(*levels))

    def eligible(self, roles):
        """Roles meant for sharing that exist exactly once: {name: id}."""
        ids = {name: [role["id"] for role in roles if role["name"] == name] for name in self.grant_roles}
        return {name: found[0] for name, found in ids.items() if len(found) == 1}

    def inherited(self, found, schema, entry):
        """Read access from above the object. Only complete: if one level is not readable, the answer is None."""
        base = "/management/v1/permissions"
        levels = [(f"Schema {schema}", f"{base}/namespace/{found['namespace']}/assignments", OBJECT_READ),
                  ("gesamtes Lakehouse", f"{base}/warehouse/{found['warehouse']}/assignments", OBJECT_READ),
                  ("Projekt", f"{base}/project/assignments", PROJECT_READ)]
        if found["kind"] == "namespace":
            levels = levels[1:]   # its own grants are the direct ones
        result = []
        for level, path, reading in levels:
            try:
                _, answer = self.call("GET", path)
            except GrantError:
                return None
            result += [{**entry(a), "privilege": a["type"], "level": level} for a in answer["assignments"] if a["type"] in reading and not a.get("user", "").startswith(TECHNICAL)]
        return result

    def change(self, schema, name, uid, role, right, action):
        """Adds or removes one right of one role on one object. Returns whether something changed."""
        found = self.resolve(schema, name)
        if found["id"] != uid:
            raise GrantError(409, "Das Objekt wurde inzwischen ersetzt. Bitte die Seite neu laden.")
        role_id = self.eligible(self.roles()).get(role)
        if not role_id:
            raise GrantError(400, "Diese Rolle ist für Freigaben nicht vorgesehen.")
        if right not in self.rights(found["kind"], schema, role):
            raise GrantError(400, "Dieses Recht lässt sich hier für diese Rolle nicht ändern.")
        assignment = {"type": right, "role": role_id}
        field, done = ("writes", "TupleAlreadyExistsError") if action == "grant" else ("deletes", "TupleNotFoundError")
        status, answer = self.call("POST", f"{self.permissions(found)}/assignments", {field: [assignment]}, ok=(200, 204, 404, 409))
        if status in (404, 409):
            if answer.get("error", {}).get("type") != done:
                raise GrantError(status, "Lakekeeper hat die Änderung abgelehnt. Bitte die Seite neu laden.")
            return False
        return True
