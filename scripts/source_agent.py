"""Helper next to Trino: turns the connections described in Lakekeeper into catalogs of Trino.

The workspace is only the user interface. It writes a connection to Lakekeeper with the rights of the admin, with the password
encrypted in the browser. Only this helper has the private key (Secret source-key). Every few seconds it

  reads     the namespaces below `verbindungen` with Trino's own account,
  decrypts  the password into a file that Trino reads (in memory, shared within the pod),
  creates   the catalog as sources-svc, the only one who may (lakehouse.rego), and removes what is no longer described,
  answers   in the property source.state: connected or not, and which tables there are.

It releases nothing: groups and tables are in the same namespace and OPA reads them there. If the workspace is down, everything
goes on; if this helper is down, existing connections go on.
"""
import hashlib
import json
import os
from pathlib import Path

import connections

from helper import Account, Descriptions, Refused, Trino, basic, decrypt, forever, literal, quoted

KEY = os.environ.get("KEY_FILE", "/source-key/private.pem")
FILES = Path(os.environ.get("CREDENTIALS", "/source-credentials"))   # the same path in the container of Trino
PAUSE, MAX_TABLES = 4, 5000
DESCRIPTIONS = Descriptions(Account("trino", os.environ["TRINO_CLIENT_SECRET"]), connections.NAMESPACE, "source.definition")
TRINO = Trino(os.environ.get("TRINO_URL", "http://localhost:8080"), "source-agent", lambda: basic("sources-svc", os.environ["TRINO_SOURCES_PASSWORD"]))
trino = TRINO.rows


def properties(user, password):
    """A Java properties file; everything unusual escaped, so no character has a meaning."""
    def escaped(value):
        units = value.encode("utf-16-be")
        return "".join(chr(u) if u < 128 and chr(u).isalnum() else f"\\u{u:04x}" for u in (int.from_bytes(units[i:i + 2]) for i in range(0, len(units), 2)))
    return f"connection-user={escaped(user)}\nconnection-password={escaped(password)}\n"


def describe(name, p):
    try:
        definition = json.loads(p["source.definition"])
    except ValueError:
        definition = None
    problem = "Ungültiger Name." if not connections.NAME.fullmatch(name) or name in connections.RESERVED else connections.check(definition)
    if problem or "source.password" not in p:
        raise Refused(problem or "Es ist kein Passwort gespeichert.")
    return definition


def file_for(name, p):
    """New address or password, new file name: Trino never mixes old and new."""
    return FILES / f"{name}.{hashlib.sha256((p['source.definition'] + p.get('source.password', '')).encode()).hexdigest()[:16]}"


def drop(name):
    trino(f"DROP CATALOG IF EXISTS {quoted(name)}")
    for old in FILES.glob(f"{name}.*"):
        old.unlink()


def connect(name, p):
    definition, file = describe(name, p), file_for(name, p)
    password = decrypt(p["source.password"], connections.label(definition), KEY)
    drop(name)
    file.write_text(properties(definition["user"], password))
    settings = {"connection-url": connections.url(definition), "credential-provider.type": "FILE", "connection-credential-file": str(file)}
    trino(f"CREATE CATALOG {quoted(name)} USING {definition['type']} WITH (" + ", ".join(f"{quoted(k)} = {literal(v)}" for k, v in settings.items()) + ")")


def tables(name):
    found = trino(f"SELECT table_schema, table_name FROM {quoted(name)}.information_schema.tables WHERE table_schema <> 'information_schema' ORDER BY 1, 2 LIMIT {MAX_TABLES + 1}")
    # The rules compare "schema.table", so a dot in a name could mean two things.
    return {"tables": [f"{schema}.{table}" for schema, table in found[:MAX_TABLES] if "." not in schema + table], "cut": len(found) > MAX_TABLES}


def step():
    wanted = DESCRIPTIONS.all()
    existing = {row[0] for row in trino("SHOW CATALOGS")} - {"system", "tpch", "tpcds"}   # sources-svc sees only added ones
    for name in existing - set(wanted):
        drop(name)
        print(f"{name}: removed", flush=True)
    for name, p in wanted.items():
        state = json.loads(p.get("source.state") or "{}")
        asked = state.get("revision") != p.get("source.revision")
        try:
            if asked or state.get("ok"):   # a failed one waits for the next change
                if name not in existing or not (describe(name, p) and file_for(name, p).exists()):
                    connect(name, p)
                    print(f"{name}: catalog created", flush=True)
            if asked:
                trino(f"SHOW SCHEMAS FROM {quoted(name)}")   # connects for the first time
                DESCRIPTIONS.write(name, **{"source.state": {"revision": p.get("source.revision"), "ok": True, "note": "", **tables(name)}})
        except Refused as e:
            print(f"{name}: {str(e)[:300]}", flush=True)
            if asked:
                DESCRIPTIONS.write(name, **{"source.state": {"revision": p.get("source.revision"), "ok": False, "note": str(e)[:300], "tables": [], "cut": False}})


if __name__ == "__main__":
    FILES.mkdir(exist_ok=True)
    forever(step, PAUSE)
