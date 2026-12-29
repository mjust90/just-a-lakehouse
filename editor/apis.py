"""APIs that admins connect in the workspace. Like databases.py: only the user interface, everything is in Lakekeeper (namespace
apis.<name>), written with the token of the signed-in person. scripts/api_loader.py explains the properties and does the work.

The loader gets rights in two places only, given here by the admin: on the descriptions, and on import_<name> of each API.
"""

import json
import secrets

import connections
from connections import API_NAMESPACE, LOADER, NAME, RESERVED
from databases import ADMINS, CIPHER, MAX, NOT_FOUND, schedule_of, times
from reports import ReportError, only, text


def definition(body):
    """Checked description and encrypted key of a request. Without a new key the stored one stays, if it still fits."""
    only(body, ("name", "title", "description", "url", "auth", "keyName", "secret", "label"))
    value = {key: body[key] for key in ("url", "auth", "keyName")}
    if value["auth"] not in {"header", "query"}:
        value["keyName"] = None
    problem = connections.check_api(value)
    if problem:
        raise ReportError(400, problem)
    if body["secret"] is not None:
        if value["auth"] == "none" or not isinstance(body["secret"], str) or not CIPHER.fullmatch(body["secret"]):
            raise ReportError(400, "Der Schlüssel kam nicht verschlüsselt an. Bitte die Seite neu laden.")
        if body["label"] != connections.label_api(value):   # the browser reads the address differently: the loader could not open it
            raise ReportError(400, "Diese Adresse ist nicht eindeutig lesbar. Bitte den Rechnernamen klein und ohne Sonderzeichen schreiben.")
    return {"title": text(body["title"], 80, "Titel"), "description": text(body["description"], 300, "Beschreibung", empty=True), **value}, body["secret"]


def request(kind):
    return json.dumps({"id": secrets.token_hex(8), "kind": kind})


class Apis:
    def __init__(self, lakekeeper, configured):
        self.lakekeeper, self.configured = lakekeeper, set(configured)

    # --- reading -----------------------------------------------------------------------------------
    def all(self):
        return [self.about(name, p) for name in self.lakekeeper.children(API_NAMESPACE)
                if "api.definition" in (p := self.lakekeeper.properties(API_NAMESPACE, name) or {})]

    def get(self, name):
        p = self.lakekeeper.properties(API_NAMESPACE, name) if NAME.fullmatch(name) else None
        if not p or "api.definition" not in p:
            raise ReportError(404, NOT_FOUND)
        return self.about(name, p)

    @staticmethod
    def about(name, p):
        """States: waiting (the loader has not answered yet) -> choose (answer read, nothing chosen) -> active, or error.
        `busy`: a load that somebody asked for has not finished."""
        asked, state = json.loads(p.get("api.request") or "null"), json.loads(p.get("api.state") or "{}")
        choice, open_ = json.loads(p.get("api.choice") or "null"), bool(asked) and asked["id"] != state.get("request")
        waiting = open_ and asked["kind"] == "preview"
        return {"name": name, **json.loads(p["api.definition"]), "choice": choice, "busy": open_ and not waiting,
                "state": "waiting" if waiting else "active" if choice else "error" if not state.get("ok") else "choose",
                "note": "" if waiting else state.get("note", ""), "lists": [] if waiting else state.get("lists", []),
                "runs": [{k: v for k, v in run.items() if k != "digest"} for run in json.loads(p.get("api.runs") or "[]")]}

    def sources(self):
        """The active ones in the shape of sources.json."""
        return [{"name": d["name"], "title": d["title"], "kind": "api", "description": d["description"], "publisher": None, "license": None, "link": None,
                 "groups": [ADMINS], "loads": {"Antwort der API": f"import_{d['name']}.{d['name']}"}, "importSchema": f"import_{d['name']}", "added": True,
                 "schedule": schedule_of(d["choice"]), "lastRun": d["runs"][0] if d["runs"] else None}
                for d in self.all() if d["choice"]]

    # --- changes -----------------------------------------------------------------------------------
    def add(self, body):
        value, secret = definition(body)
        if value["auth"] != "none" and secret is None:
            raise ReportError(400, "Bitte den Schlüssel eingeben.")
        name = body["name"]
        if not isinstance(name, str) or not NAME.fullmatch(name):
            raise ReportError(400, "Name: 2 bis 40 Kleinbuchstaben, Ziffern und _, am Anfang ein Buchstabe.")
        existing = self.lakekeeper.children(API_NAMESPACE)
        if len(existing) >= MAX:
            raise ReportError(409, f"Mehr als {MAX} APIs sind nicht vorgesehen.")
        if name in RESERVED or name in self.configured or name in existing or name in self.lakekeeper.children(connections.NAMESPACE):
            raise ReportError(409, f"Der Name „{name}“ ist schon vergeben.")
        self.lakekeeper.protected_schema(API_NAMESPACE, LOADER)
        self.lakekeeper.create(API_NAMESPACE, name, properties={"api.definition": json.dumps(value, ensure_ascii=False), "api.request": request("preview"),
                                                                 **({"api.secret": secret} if secret else {})})
        return self.get(name)

    def replace(self, name, body):
        """New address or key. The chosen columns and the schedule stay."""
        old = self.get(name)
        value, secret = definition({**body, "name": name} if isinstance(body, dict) else body)
        if value["auth"] != "none" and secret is None and connections.label_api(value) != connections.label_api(old):
            raise ReportError(400, "Der gespeicherte Schlüssel gilt nur für den bisherigen Server. Bitte neu eingeben.")
        self.lakekeeper.update(API_NAMESPACE, name, updates={"api.definition": json.dumps(value, ensure_ascii=False), "api.request": request("preview"),
                                                             **({"api.secret": secret} if secret else {})})
        return self.get(name)

    def refresh(self, name):
        """Read the answer again, for the choice of columns."""
        self.get(name)
        self.lakekeeper.update(API_NAMESPACE, name, updates={"api.request": request("preview")})
        return self.get(name)

    def load(self, name):
        found = self.get(name)
        if not found["choice"]:
            raise ReportError(409, "Es ist noch nicht gewählt, was geladen wird.")
        if not found["busy"]:
            self.lakekeeper.update(API_NAMESPACE, name, updates={"api.request": request("load")})
        return self.get(name)

    def release(self, name, body, roles):
        """What to load and when. The first load starts at once."""
        found, problem = self.get(name), connections.check_choice(body)
        if problem:
            raise ReportError(400, problem)
        if found["state"] not in {"choose", "active"}:
            raise ReportError(409, "Die API hat noch nicht geantwortet.")
        self.lakekeeper.protected_schema(f"import_{name}", LOADER)
        choice = {**body, **times(schedule_of(body), found["choice"])}
        self.lakekeeper.update(API_NAMESPACE, name, updates={"api.choice": json.dumps(choice, ensure_ascii=False), "api.request": request("load")})
        return self.get(name)

    def times(self, name, body):
        """Another schedule or a pause. Starts nothing."""
        choice = self.get(name)["choice"]
        if not choice:
            raise ReportError(409, "Es ist noch nicht gewählt, was geladen wird.")
        self.lakekeeper.update(API_NAMESPACE, name, updates={"api.choice": json.dumps({**choice, **times(body, choice)}, ensure_ascii=False)})
        return self.get(name)

    def remove(self, name):
        """No more loads. The table stays, with its grants."""
        self.get(name)
        self.lakekeeper.delete(API_NAMESPACE, name)
