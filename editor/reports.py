"""Reports and registered Superset dashboards of the workspace (page "Berichte & Dashboards").

A report is a definition (source, columns, filters, at most one chart and a row of figures), never data and never SQL text. The SQL is built
here from checked parts and runs in Trino as the person looking at it, so a shared report gives nobody data rights.
Definitions live in one SQLite file (standard library, one replica). Entries are private until their owner shares them.
A Superset entry is only a reference (dashboard ID, title, description); Superset decides who sees the dashboard.
"""

import json
import re
import secrets
import sqlite3
import time
from contextlib import closing
from http.client import HTTPConnection, HTTPException
from urllib.parse import urlsplit

AGGREGATES = {"sum", "avg", "min", "max", "count", "share"}   # share: sum of the column divided by the sum of `of`
FORMATS = {"text", "number", "percent", "eur", "date", "month", "weekday", "hour"}
CHARTS = {"columns": ("x", "y"), "lines": ("x", "series", "y"), "heatmap": ("x", "y", "value")}   # the last one is the measure
MAX_ROWS, MAX_SECONDS, MAX_PER_OWNER, MAX_BODY = 1000, 60, 200, 16384
NOT_FOUND = "Diesen Eintrag gibt es nicht, oder er ist nicht für dich freigegeben."
NO_ACCESS = "Du hast keinen Zugriff auf die Daten dieses Berichts."
# Missing objects look like denied ones: nobody learns which tables exist.
DENIED = {"PERMISSION_DENIED", "CATALOG_NOT_FOUND", "SCHEMA_NOT_FOUND", "TABLE_NOT_FOUND"}
DASHBOARD_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,99}")


class ReportError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status, self.message = status, message


# --- checked definitions -------------------------------------------------------------------------
def text(value, limit, name, empty=False):
    if not isinstance(value, str) or len(value) > limit or not all(c.isprintable() for c in value):
        raise ReportError(400, f"{name}: ungültiger Text.")
    if not value.strip() and not empty:
        raise ReportError(400, f"{name} fehlt.")
    return value.strip()


def only(value, required, optional=()):
    if not isinstance(value, dict) or not set(required) <= set(value) <= {*required, *optional}:
        raise ReportError(400, "Ungültige Berichtsdefinition.")
    return value


def items(value, low, high, name):
    if not isinstance(value, list) or not low <= len(value) <= high:
        raise ReportError(400, f"{name}: {low} bis {high} Einträge.")
    return value


def column(value):
    only(value, ("column", "label"), ("aggregate", "format", "of"))
    checked = {"column": text(value["column"], 255, "Spalte"), "label": text(value["label"], 80, "Bezeichnung")}
    if value.get("aggregate"):
        if value["aggregate"] not in AGGREGATES:
            raise ReportError(400, "Unbekannte Berechnung.")
        checked["aggregate"] = value["aggregate"]
    if (value.get("aggregate") == "share") != ("of" in value):
        raise ReportError(400, "Ein Anteil braucht die Spalte, auf die er sich bezieht.")
    if "of" in value:
        checked["of"] = text(value["of"], 255, "Spalte")
    if value.get("format"):
        if value["format"] not in FORMATS:
            raise ReportError(400, "Unbekanntes Format.")
        checked["format"] = value["format"]
    return checked


def widget(value):
    kind = value.get("type") if isinstance(value, dict) else None
    if kind == "table":
        only(value, ("type", "title", "columns"))
        return {"type": kind, "title": text(value["title"], 120, "Titel"),
                "columns": [column(c) for c in items(value["columns"], 1, 12, "Spalten")]}
    if kind == "figures":   # measures over all rows of the selection
        only(value, ("type", "columns"))
        columns = [column(c) for c in items(value["columns"], 1, 4, "Kennzahlen")]
        if not all(c.get("aggregate") for c in columns):
            raise ReportError(400, "Eine Kennzahl braucht eine Berechnung.")
        return {"type": kind, "columns": columns}
    if kind in CHARTS:
        optional = {"series"} & set(CHARTS[kind])
        only(value, ("type", "title", *(p for p in CHARTS[kind] if p not in optional)), ("labels", *optional))
        if not isinstance(value.get("labels", False), bool):
            raise ReportError(400, "Ungültige Berichtsdefinition.")
        parts = {p: column(value[p]) for p in CHARTS[kind] if p in value}
        *groups, measure = parts.values()
        if any(c.get("aggregate") for c in groups) or not measure.get("aggregate"):
            raise ReportError(400, "Ein Diagramm braucht gruppierte Spalten für die Achsen und eine Kennzahl.")
        if len({(c["column"], c.get("format")) for c in groups}) != len(groups):
            raise ReportError(400, "Die Achsen des Diagramms brauchen verschiedene Spalten.")
        return {"type": kind, "title": text(value["title"], 120, "Titel"), **parts, "labels": value.get("labels", False)}
    raise ReportError(400, "Unbekannter Baustein.")


def definition(value, catalogs):
    """The definition with exactly the known fields, or ReportError. Existence, types and rights are Trino's part."""
    only(value, ("source", "widgets"), ("filters",))
    source = [text(part, 255, "Datenquelle") for part in items(value["source"], 3, 3, "Datenquelle")]
    if source[0] not in catalogs or source[1] == "information_schema" or "$" in source[2]:
        raise ReportError(400, "Diese Datenquelle ist für Berichte nicht vorgesehen.")
    widgets = [widget(w) for w in items(value["widgets"], 1, 3, "Bausteine")]
    kinds = [w["type"] for w in widgets]
    if kinds[kinds[0] == "figures":] not in (["table"], *([chart, "table"] for chart in CHARTS)):
        raise ReportError(400, "Ein Bericht hat eine Tabelle, höchstens ein Diagramm und davor höchstens eine Zeile mit Kennzahlen.")
    filters = []
    for entry in items(value.get("filters", []), 0, 3, "Filter"):
        only(entry, ("column", "label"), ("all", "value"))
        filters.append({"column": text(entry["column"], 255, "Filter"), "label": text(entry["label"], 80, "Bezeichnung"),
                        "all": text(entry.get("all") or "Alle", 80, "Filter"),
                        "value": text(entry.get("value") or "", 500, "Vorauswahl", empty=True)})
    if len({f["column"] for f in filters}) != len(filters):
        raise ReportError(400, "Jede Spalte kann nur einmal gefiltert werden.")
    return {"source": source, "filters": filters, "widgets": widgets}


# --- SQL, only from checked parts ------------------------------------------------------------------
def ident(name):
    return '"' + name.replace('"', '""') + '"'


def literal(value):
    return "'" + value.replace("'", "''") + "'"


def expression(c):
    name = ident(c["column"])
    if c.get("aggregate") == "share":
        return f"CAST(sum({name}) AS double) / nullif(sum({ident(c['of'])}), 0)"
    if c.get("aggregate"):
        return f"{c['aggregate']}({name})"
    if c.get("format") == "month":
        return f"CAST(date_trunc('month', {name}) AS date)"
    return f"CAST({name} AS date)" if c.get("format") == "date" else name


def widget_columns(w):
    return w["columns"] if "columns" in w else [w[p] for p in CHARTS[w["type"]] if p in w]


def widget_sql(report, w, selected):
    columns = widget_columns(w)
    where = [f"CAST({ident(name)} AS varchar) = {literal(value)}" for name, value in selected.items() if value]
    groups = [str(i + 1) for i, c in enumerate(columns) if not c.get("aggregate")]
    return " ".join(filter(None, [
        "SELECT " + ", ".join(expression(c) for c in columns), "FROM " + ".".join(map(ident, report["source"])),
        where and "WHERE " + " AND ".join(where), groups and "GROUP BY " + ", ".join(groups),
        groups and "ORDER BY " + ", ".join(groups), f"LIMIT {MAX_ROWS + 1}"]))   # one more than shown: tells that the result was cut


def filter_sql(report, name):
    return (f"SELECT DISTINCT CAST({ident(name)} AS varchar) FROM {'.'.join(map(ident, report['source']))} "
            f"WHERE {ident(name)} IS NOT NULL ORDER BY 1 LIMIT {MAX_ROWS + 1}")


def access_sql(report):
    """Statements that together need every column: exists, fits the calculation, readable for this person."""
    return ["EXPLAIN (TYPE VALIDATE) " + sql for sql in (
        *(widget_sql(report, w, {}) for w in report["widgets"]), *(filter_sql(report, f["column"]) for f in report["filters"]))]


class Trino:
    """Statements as one person (their token). Stops after MAX_SECONDS and cancels the query."""

    def __init__(self, address, token, source="lakehouse-sql-editor"):   # address: urlsplit result
        self.address = address
        self.headers = {"Authorization": f"Bearer {token}", "X-Forwarded-Proto": "https", "X-Trino-Source": source}

    def rows(self, sql):
        # One connection per statement, kept open: a new one per page would wait for each to close (1 s per page).
        connection = HTTPConnection(self.address.hostname, self.address.port or 80, timeout=30)
        try:
            return self.pages(connection, sql)
        except (HTTPException, OSError, ValueError):
            raise ReportError(502, "Trino ist nicht erreichbar.") from None
        finally:
            connection.close()

    def pages(self, connection, sql):
        def call(method, path, body=None):
            connection.request(method, path, body=body, headers=self.headers)
            response = connection.getresponse()
            return response.status, response.read()
        end, found = time.monotonic() + MAX_SECONDS, []
        status, payload = call("POST", "/v1/statement", sql.encode())
        while True:
            if status != 200:
                raise ReportError(502, f"Trino antwortet mit HTTP {status}.")
            page = json.loads(payload)
            if page.get("error"):
                error = page["error"]
                if error.get("errorName") in DENIED:
                    raise ReportError(403, NO_ACCESS)
                raise ReportError(422, f"Trino: {error.get('message', 'Fehler')[:500]}")
            found += page.get("data") or []
            if not page.get("nextUri"):
                return found
            following = urlsplit(page["nextUri"])
            path = following.path + (f"?{following.query}" if following.query else "")
            if time.monotonic() > end:
                call("DELETE", path)
                raise ReportError(504, f"Abgebrochen: Die Abfrage lief länger als {MAX_SECONDS} Sekunden.")
            status, payload = call("GET", path)


# --- storage ---------------------------------------------------------------------------------------
class Store:
    def __init__(self, path):
        self.path = path
        if path:
            with closing(self.connect()) as db, db:
                db.execute("""CREATE TABLE IF NOT EXISTS entries (
                    id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('report', 'superset')), owner TEXT NOT NULL,
                    author TEXT NOT NULL, shared INTEGER NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL,
                    body TEXT NOT NULL, updated REAL NOT NULL)""")

    def connect(self):
        if not self.path:
            raise ReportError(503, "Speichern ist nicht eingerichtet.")
        db = sqlite3.connect(self.path, timeout=10)
        db.row_factory = sqlite3.Row
        return db

    def visible(self, owner):
        if not self.path:
            return []
        with closing(self.connect()) as db:
            return [entry(row) for row in db.execute("SELECT * FROM entries WHERE owner = ? OR shared = 1 ORDER BY title COLLATE NOCASE", (owner,))]

    def get(self, key, owner):
        found = next((e for e in self.visible(owner) if e["id"] == key), None)
        if not found:
            raise ReportError(404, NOT_FOUND)
        return found

    def save(self, owner, author, value, key=None):
        fields = (int(value["shared"]), value["title"], value["description"], json.dumps(value["body"]), time.time())
        with closing(self.connect()) as db, db:
            if key:
                # The kind never changes; somebody else's entry looks the same as a missing one.
                if not db.execute("UPDATE entries SET shared = ?, title = ?, description = ?, body = ?, updated = ? WHERE id = ? AND owner = ? AND kind = ?",
                                  (*fields, key, owner, value["kind"])).rowcount:
                    raise ReportError(404, NOT_FOUND)
                return key
            db.execute("BEGIN IMMEDIATE")
            if db.execute("SELECT count(*) FROM entries WHERE owner = ?", (owner,)).fetchone()[0] >= MAX_PER_OWNER:
                raise ReportError(409, f"Mehr als {MAX_PER_OWNER} eigene Einträge sind nicht vorgesehen.")
            key = secrets.token_hex(8)
            db.execute("INSERT INTO entries (shared, title, description, body, updated, id, owner, kind, author) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                       (*fields, key, owner, value["kind"], author))
            return key

    def delete(self, key, owner):
        with closing(self.connect()) as db, db:
            if not db.execute("DELETE FROM entries WHERE id = ? AND owner = ?", (key, owner)).rowcount:
                raise ReportError(404, NOT_FOUND)


def entry(row):
    return {**{k: row[k] for k in ("id", "kind", "owner", "author", "title", "description")},
            "shared": bool(row["shared"]), "body": json.loads(row["body"])}
