"""What a database connection and an API may look like. Used by the workspace (databases.py, apis.py) for early, readable errors, and by
the helpers in the cluster (scripts/source_agent.py, scripts/api_loader.py, scripts/table_loader.py), which trust nobody and check again. Standard library only.

Everything that ends up in an address is checked here: no other parameters, no ${ENV:...}, no address inside the cluster.
"""

import datetime
import re
from urllib.parse import urlsplit

# `tls`: verify checks the certificate against the public authorities, require only encrypts.
TYPES = {
    "postgresql": {"title": "PostgreSQL", "port": 5432, "database": True, "url": "jdbc:postgresql://{host}:{port}/{database}?connectTimeout=10&{tls}",
                   "tls": {"verify": "sslmode=verify-full&sslfactory=org.postgresql.ssl.DefaultJavaSSLFactory", "require": "sslmode=require", "none": "sslmode=disable"}},
    "mysql": {"title": "MySQL", "port": 3306, "database": False, "url": "jdbc:mysql://{host}:{port}?connectTimeout=10000&{tls}",
              "tls": {"verify": "sslMode=VERIFY_IDENTITY", "require": "sslMode=REQUIRED", "none": "sslMode=DISABLED&allowPublicKeyRetrieval=true"}},
}
HOST = re.compile(r"(?=.{1,253}$)[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)*")
DATABASE = re.compile(r"[A-Za-z0-9_][A-Za-z0-9_-]{0,62}")
NAME = re.compile(r"[a-z][a-z0-9_]{1,39}")
RESERVED = {"lakehouse", "system", "tpch", "tpcds", "neu", "datei", "datenbank", "api", "import"}

# Where Lakekeeper keeps the definitions: one namespace per connection below this one, as properties. Nobody but admins gets
# a grant there. Not in import_<name>: whoever may read one copy can read the properties of its schema, too.
NAMESPACE = "verbindungen"


def check(d):
    """Problem of a definition as text, or None."""
    if not isinstance(d, dict) or d.get("type") not in TYPES:
        return "Diese Art von Datenbank gibt es hier nicht."
    kind = TYPES[d["type"]]
    if not isinstance(d.get("host"), str) or not HOST.fullmatch(d["host"]):
        return "Adresse: nur der Rechnername oder die IPv4-Adresse, zum Beispiel db.example.org."
    if type(d.get("port")) is not int or not 1 <= d["port"] <= 65535:
        return "Port: eine Zahl von 1 bis 65535."
    if (not isinstance(d.get("database"), str) or not DATABASE.fullmatch(d["database"])) if kind["database"] else d.get("database") is not None:
        return "Datenbank: nur Buchstaben, Ziffern, _ und -."
    if not isinstance(d.get("user"), str) or not 1 <= len(d["user"]) <= 128 or not d["user"].isprintable():
        return "Bitte einen Benutzer angeben."
    if d.get("tls") not in kind["tls"]:
        return "Ungültige Verschlüsselung."
    return None


# Tables of a connection that are copied on a schedule: one namespace per connection below this one. Apart from the description of the
# connection, because the loader has rights here; it must not be able to change addresses, released tables or groups.
IMPORT_NAMESPACE = "importe"
TABLE_LOADER = "oidc~service-account-table-loader"


# A schedule, German time. Always: every, hour, weekday. The others may be missing in older ones: minute (0), day of the month (1), paused (false),
# since: when it was set. Nothing is made up for the time before that, so a change never starts a load by itself.
TIMES = {"every", "minute", "hour", "weekday", "day", "paused", "since"}


def check_times(c):
    between = lambda key, low, high, default=None: type(c.get(key, default)) is int and low <= c.get(key, default) <= high
    fine = (c.get("every") in {"hour", "day", "week", "month"} and between("hour", 0, 23) and between("weekday", 1, 7) and between("minute", 0, 59, 0) and between("day", 1, 28, 1)
            and type(c.get("paused", False)) is bool and isinstance(c.get("since", ""), str))
    return None if fine else "Ungültiger Zeitplan."


def times(body, old=None):
    """The schedule of a request, ready to be stored. ValueError: what is wrong with it."""
    if not isinstance(body, dict) or set(body) - TIMES or check_times(body):
        raise ValueError("Ungültiger Zeitplan.")
    new = {"minute": 0, "day": 1, "paused": False, **{k: v for k, v in body.items() if k != "since"}}
    same = old and {"minute": 0, "day": 1, "paused": False, **{k: v for k, v in old.items() if k in TIMES - {"since"}}} == new
    return {**new, "since": old["since"] if same and "since" in old else datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")}


def check_plan(c):
    """Which tables to copy and when. Problem as text, or None."""
    if not isinstance(c, dict) or set(c) - TIMES != {"tables"} or not isinstance(c["tables"], list):
        return "Ungültige Auswahl."
    if not 1 <= len(c["tables"]) <= 100 or len(set(map(str, c["tables"]))) != len(c["tables"]):
        return "Bitte 1 bis 100 Tabellen wählen."
    if not all(isinstance(t, str) and re.fullmatch(r"[^.]{1,128}\.[^.]{1,128}", t) and t.isprintable() for t in c["tables"]):
        return "Ungültige Auswahl."
    return check_times(c)


def url(d):
    kind = TYPES[d["type"]]
    return kind["url"].format(host=d["host"], port=d["port"], database=d["database"], tls=kind["tls"][d["tls"]])


def label(d):
    """Part of the encryption of the password (database.js builds the same): it only opens for exactly this connection.
    Otherwise a stored password could be sent to another server by changing the address."""
    return "|".join(str(d[key] or "") for key in ("type", "host", "port", "database", "user", "tls"))


# --- APIs -------------------------------------------------------------------------------------------
# One namespace per API below this one. The account of the loader has rights here and on the schemas of APIs, nowhere else.
API_NAMESPACE = "apis"
LOADER = "oidc~service-account-api-loader"
AUTHS = {"none", "bearer", "header", "query"}
KEY_NAME = re.compile(r"[A-Za-z0-9_.-]{1,60}")
# Headers that decide where a request goes or how long it is.
FORBIDDEN_HEADERS = {"host", "content-length", "transfer-encoding", "connection", "cookie", "accept-encoding", "te", "upgrade", "expect"}
COLUMN_TYPES = {"text": "varchar", "integer": "bigint", "number": "double", "date": "date", "time": "timestamp(6)", "zoned": "timestamp(6) with time zone", "boolean": "boolean"}
COLUMN = re.compile(r"[a-z_][a-z0-9_]{0,99}")
SHAPES = {"objects", "columns", "values"}


def check_api(d):
    """Problem of the address and its key as text, or None. Where the name leads is checked by the loader on every request."""
    if not isinstance(d, dict) or not isinstance(d.get("url"), str) or len(d["url"]) > 1500 or not re.fullmatch(r"[!-~]+", d["url"]):
        return "Adresse: ohne Leerzeichen und Umlaute, höchstens 1500 Zeichen."
    try:
        parts = urlsplit(d["url"])
        port = parts.port
    except ValueError:
        return "Das ist keine gültige Adresse."
    if parts.scheme != "https" or port not in (None, 443) or parts.username is not None or parts.password is not None or parts.fragment or "\\" in d["url"]:
        return "Adresse: beginnt mit https:// und enthält weder Anmeldedaten noch einen anderen Port."
    if not parts.hostname or not HOST.fullmatch(parts.hostname) or "." not in parts.hostname or parts.hostname.rsplit(".", 1)[1].isdigit():
        return "Adresse: mit vollständigem Rechnernamen, zum Beispiel https://api.example.org/daten."
    if d.get("auth") not in AUTHS:
        return "Ungültige Anmeldung."
    if d["auth"] in {"header", "query"} and (not isinstance(d.get("keyName"), str) or not KEY_NAME.fullmatch(d["keyName"])):
        return "Name des Schlüssels: nur Buchstaben, Ziffern, Punkt, _ und -."
    if d["auth"] == "header" and d["keyName"].lower() in FORBIDDEN_HEADERS:
        return f"„{d['keyName']}“ lässt sich nicht als Schlüssel verwenden."
    return None


def label_api(d):
    """As label(): the key only opens for the same server and the same place in the request."""
    return "|".join(("api", urlsplit(d["url"]).hostname.lower(), d["auth"], d.get("keyName") or ""))


def check_choice(c):
    """What to load and when: list in the answer, columns, schedule. Problem as text, or None."""
    step = lambda path: isinstance(path, list) and len(path) <= 12 and all(isinstance(p, str) and len(p) <= 200 for p in path)
    if not isinstance(c, dict) or set(c) - TIMES != {"path", "shape", "columns"} or not step(c["path"]) or c["shape"] not in SHAPES:
        return "Ungültige Auswahl."
    if not isinstance(c["columns"], list) or not 1 <= len(c["columns"]) <= 200:
        return "Bitte 1 bis 200 Spalten wählen."
    for column in c["columns"]:
        if not isinstance(column, dict) or set(column) != {"path", "name", "type"} or not step(column["path"]) or column["type"] not in COLUMN_TYPES:
            return "Ungültige Auswahl."
        if not isinstance(column["name"], str) or not COLUMN.fullmatch(column["name"]):
            return "Spaltennamen: Kleinbuchstaben, Ziffern und _, nicht mit einer Ziffer am Anfang."
    names = [column["name"] for column in c["columns"]]
    if len(set(names)) != len(names):
        return "Jeder Spaltenname darf nur einmal vorkommen."
    return check_times(c)
