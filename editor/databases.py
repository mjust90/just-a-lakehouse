"""Databases that admins connect in the workspace (page Quellen), in addition to the configured ones in sources.json.

The workspace is only the user interface here. A connection is stored in Lakekeeper (namespace verbindungen.<name>, as properties),
read and written with the token of the signed-in person, so Lakekeeper decides who may. Nothing about it is kept here.

  source.definition  title, address, account                   source.password  encrypted in the browser (database.js)
  source.tables      released tables                           source.groups    who may read them
  source.revision    new with every change that has to be tried   source.state   answer of the helper next to Trino

Imports on a schedule are described apart from that, in importe.<name>, and done by scripts/table_loader.py:

  import.plan  tables and schedule        import.request  {id}: load now        import.state  the last request that was done
  import.runs  the last loads, newest first

Only the helper next to Trino (scripts/source_agent.py) can decrypt the password. The rules of Trino (lakehouse.rego) read tables and groups from
Lakekeeper themselves.
"""

import base64
import json
import re
import secrets

import connections
from connections import IMPORT_NAMESPACE, NAME, NAMESPACE, RESERVED, TABLE_LOADER, TYPES
from reports import ReportError, only, text

ADMINS = "lakehouse-admins"   # always a reader: may read every schema of the lakehouse anyway
MAX = 50
NOT_FOUND = "Diese Verbindung gibt es nicht."
CIPHER = re.compile(r"[A-Za-z0-9+/]{100,1400}={0,2}")


def schedule_of(plan):
    return plan and {k: v for k, v in plan.items() if k in connections.TIMES}


def times(body, old):
    try:
        return connections.times(body, old)
    except ValueError as e:
        raise ReportError(400, str(e)) from None


def definition(body):
    """Checked definition and encrypted password of a request."""
    only(body, ("name", "title", "description", "type", "host", "port", "database", "user", "password", "tls"))
    value = {key: body[key] for key in ("type", "host", "port", "database", "user", "tls")}
    problem = connections.check(value)
    if problem:
        raise ReportError(400, problem)
    if not isinstance(body["password"], str) or not CIPHER.fullmatch(body["password"]):
        raise ReportError(400, "Das Passwort kam nicht verschlüsselt an. Bitte die Seite neu laden.")
    return {"title": text(body["title"], 80, "Titel"), "description": text(body["description"], 300, "Beschreibung", empty=True), **value}, body["password"]


class Databases:
    """The connections as one person sees and changes them. `lakekeeper`: grants.Lakekeeper with their token."""

    def __init__(self, lakekeeper, configured):
        self.lakekeeper, self.configured = lakekeeper, set(configured)

    # --- reading -----------------------------------------------------------------------------------
    def all(self):
        planned = set(self.lakekeeper.children(IMPORT_NAMESPACE))
        return [{**self.about(name, p), **self.imports(name, name in planned)} for name in self.lakekeeper.children(NAMESPACE)
                if "source.definition" in (p := self.lakekeeper.properties(NAMESPACE, name) or {})]

    def get(self, name):
        p = self.lakekeeper.properties(NAMESPACE, name) if NAME.fullmatch(name) else None
        if not p or "source.definition" not in p:
            raise ReportError(404, NOT_FOUND)
        return {**self.about(name, p), **self.imports(name)}

    def imports(self, name, planned=True):
        """plan: tables and schedule, or None. busy: a load that somebody asked for has not finished."""
        p = (self.lakekeeper.properties(IMPORT_NAMESPACE, name) if planned else None) or {}
        asked, state = json.loads(p.get("import.request") or "null"), json.loads(p.get("import.state") or "{}")
        return {"plan": json.loads(p.get("import.plan") or "null"), "runs": json.loads(p.get("import.runs") or "[]"), "busy": bool(asked) and asked["id"] != state.get("request")}

    @staticmethod
    def about(name, p):
        """States: waiting (the helper has not answered yet) -> choose (connected, nothing released) -> active, or error."""
        d, state = json.loads(p["source.definition"]), json.loads(p.get("source.state") or "{}")
        released = json.loads(p.get("source.tables") or "[]")
        answered = state.get("revision") == p.get("source.revision")
        return {"name": name, **d, "typeTitle": TYPES[d["type"]]["title"], "tables": released, "groups": json.loads(p.get("source.groups") or "[]"),
                "state": "waiting" if not answered else "error" if not state["ok"] else "active" if released else "choose",
                "note": state.get("note", "") if answered else "", "available": state.get("tables", []) if answered else [], "cut": bool(answered and state.get("cut"))}

    def sources(self):
        """The released ones in the shape of sources.json."""
        return [{"name": d["name"], "title": d["title"], "kind": "database", "description": d["description"], "publisher": None, "license": None,
                 "link": None, "groups": d["groups"], "loads": {}, "tables": d["tables"], "importSchema": f"import_{d['name']}",
                 "copyGroups": [ADMINS], "added": True, "schedule": schedule_of(d["plan"]),
                 "lastRun": d["runs"][0] if d["plan"] and d["runs"] else None} for d in self.all() if d["tables"]]

    # --- changes -----------------------------------------------------------------------------------
    @staticmethod
    def described(value, password):
        return {"source.definition": json.dumps(value, ensure_ascii=False), "source.password": password, "source.revision": secrets.token_hex(8)}

    def add(self, body):
        value, password = definition(body)
        name = body["name"]
        if not isinstance(name, str) or not NAME.fullmatch(name):
            raise ReportError(400, "Name: 2 bis 40 Kleinbuchstaben, Ziffern und _, am Anfang ein Buchstabe.")
        existing = self.lakekeeper.children(NAMESPACE)
        if len(existing) >= MAX:
            raise ReportError(409, f"Mehr als {MAX} Datenbanken sind nicht vorgesehen.")
        if name in RESERVED or name in self.configured or name in existing or name in self.lakekeeper.children(connections.API_NAMESPACE):
            raise ReportError(409, f"Der Name „{name}“ ist schon vergeben.")
        self.lakekeeper.protected_schema(NAMESPACE)
        self.lakekeeper.create(NAMESPACE, name, properties=self.described(value, password))
        return self.get(name)

    def replace(self, name, body):
        """New address or password. Released tables and groups stay."""
        self.get(name)
        value, password = definition({**body, "name": name} if isinstance(body, dict) else body)
        self.lakekeeper.update(NAMESPACE, name, updates=self.described(value, password))
        return self.get(name)

    def refresh(self, name):
        """Ask the helper for the current list of tables. Queries go on meanwhile."""
        self.get(name)
        self.lakekeeper.update(NAMESPACE, name, updates={"source.revision": secrets.token_hex(8)})
        return self.get(name)

    def release(self, name, body, roles):
        """Tables and groups. From now on the rules of Trino let these groups read these tables."""
        only(body, ("tables", "groups"))
        for key in ("tables", "groups"):
            if not isinstance(body[key], list) or not all(isinstance(v, str) for v in body[key]) or len(set(body[key])) != len(body[key]):
                raise ReportError(400, "Ungültige Anfrage.")
        found = self.get(name)
        if found["state"] not in {"choose", "active"}:
            raise ReportError(409, "Die Verbindung steht noch nicht.")
        if not body["tables"] or not set(body["tables"]) <= set(found["available"]):
            raise ReportError(400, "Bitte mindestens eine vorhandene Tabelle auswählen.")
        if not set(body["groups"]) <= {ADMINS, *roles}:
            raise ReportError(400, "Diese Gruppe steht hier nicht zur Auswahl.")
        short = [table.split(".")[1] for table in body["tables"]]
        twice = next((t for t in short if short.count(t) > 1), None)
        if twice:
            raise ReportError(400, f"„{twice}“ gibt es in mehreren Schemas. Bitte nur eine davon freigeben, sonst wäre beim Import unklar, welche gemeint ist.")
        self.lakekeeper.protected_schema(f"import_{name}")
        groups = [ADMINS, *(g for g in roles if g in body["groups"] and g != ADMINS)]
        self.lakekeeper.update(NAMESPACE, name, updates={"source.tables": json.dumps(sorted(body["tables"])), "source.groups": json.dumps(groups)})
        if found["plan"] and (left := [t for t in found["plan"]["tables"] if t in body["tables"]]) != found["plan"]["tables"]:
            if left:
                self.lakekeeper.update(IMPORT_NAMESPACE, name, updates={"import.plan": json.dumps({**found["plan"], "tables": left})})
            else:
                self.lakekeeper.delete(IMPORT_NAMESPACE, name)
        return self.get(name)

    def schedule(self, name, body):
        """Copies released tables on a schedule, the first time at once. No tables: ends it, the copies stay."""
        found = self.get(name)
        if isinstance(body, dict) and body.get("tables") == []:
            if found["plan"]:
                self.lakekeeper.delete(IMPORT_NAMESPACE, name)
            return self.get(name)
        problem = connections.check_plan(body)
        if problem:
            raise ReportError(400, problem)
        if not set(body["tables"]) <= set(found["tables"]):
            raise ReportError(400, "Bitte nur freigegebene Tabellen wählen.")
        self.lakekeeper.protected_schema(IMPORT_NAMESPACE, TABLE_LOADER)
        self.lakekeeper.protected_schema(f"import_{name}", TABLE_LOADER)
        plan = {"tables": body["tables"], **times(schedule_of(body), found["plan"])}
        values = {"import.plan": json.dumps(plan, ensure_ascii=False), "import.request": json.dumps({"id": secrets.token_hex(8)})}
        if found["plan"]:
            self.lakekeeper.update(IMPORT_NAMESPACE, name, updates=values)
        else:
            self.lakekeeper.create(IMPORT_NAMESPACE, name, properties=values)
        return self.get(name)

    def times(self, name, body):
        """Another schedule or a pause. Starts nothing."""
        found = self.get(name)
        if not found["plan"]:
            raise ReportError(409, "Es ist noch kein Zeitplan eingerichtet.")
        self.lakekeeper.update(IMPORT_NAMESPACE, name, updates={"import.plan": json.dumps({"tables": found["plan"]["tables"], **times(body, found["plan"])}, ensure_ascii=False)})
        return self.get(name)

    def load(self, name):
        found = self.get(name)
        if not found["plan"]:
            raise ReportError(409, "Es ist noch kein Zeitplan eingerichtet.")
        if not found["busy"]:
            self.lakekeeper.update(IMPORT_NAMESPACE, name, updates={"import.request": json.dumps({"id": secrets.token_hex(8)})})
        return self.get(name)

    def remove(self, name):
        """The helper drops the catalog as soon as the description is gone. Imported copies stay."""
        if self.get(name)["plan"]:
            self.lakekeeper.delete(IMPORT_NAMESPACE, name)
        self.lakekeeper.delete(NAMESPACE, name)


def configured_plan(lakekeeper, source):
    """Schedule of a source of sources.json: the one an admin set, otherwise the one there."""
    stored = (lakekeeper.properties(IMPORT_NAMESPACE, source["name"]) or {}).get("load.plan")
    return json.loads(stored) if stored else {"weekday": 1, **source["schedule"]}


def tell_configured(lakekeeper, source, body=None):
    """For scripts/demo_loader.py: another schedule (body), or load now. Its answer is in the loaded table, see there."""
    name = source["name"]
    if body is None:
        wish = {"load.request": json.dumps({"id": secrets.token_hex(8)})}
    else:
        wish = {"load.plan": json.dumps(times(body, configured_plan(lakekeeper, source)))}
    lakekeeper.protected_schema(IMPORT_NAMESPACE)
    if lakekeeper.properties(IMPORT_NAMESPACE, name) is None:
        lakekeeper.create(IMPORT_NAMESPACE, name, properties=wish)
    else:
        lakekeeper.update(IMPORT_NAMESPACE, name, updates=wish)
    return json.loads(*wish.values())


def public_key(pem):
    """The key for database.js: the content of a PEM file without its frame, or None."""
    body = "".join(line for line in pem.splitlines() if "-----" not in line)
    base64.b64decode(body, validate=True)
    return body or None
