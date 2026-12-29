"""Loads the APIs that admins described in the workspace into tables, on their schedule.

Everything is in Lakekeeper (namespace apis.<name>, written by the workspace with the rights of the admin): address, encrypted key, chosen
columns, schedule, and what this program answers. It has no state of its own, and the workspace does not have to run.

  api.definition  title, address, kind of key       api.secret  key, encrypted in the browser, only opens for this server
  api.choice      list in the answer, columns, schedule
  api.request     {id, kind}: preview or load, now   api.state   answer to it: lists found, with proposed columns
  api.runs        the last loads, newest first

Its account may only change these descriptions and the schemas import_<name> of APIs. It has a key pair of its own and never sees
the passwords of databases. Only public addresses are called, see `Fetch`. The answer replaces the table in one step; the same
answer as before changes nothing. Standard library and openssl.
"""
import datetime
import decimal
import hashlib
import http.client
import ipaddress
import json
import os
import re
import secrets
import socket
import ssl
import time
import unicodedata
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import quote, urljoin, urlsplit

import connections
from helper import ZONE, Account, Descriptions, Refused, Trino, decrypt, due, forever, literal, quoted

KEY = os.environ.get("KEY_FILE", "/api-key/private.pem")
CATALOG = "lakehouse"
PAUSE = 4
MAX_BYTES, MAX_ROWS, MAX_COLUMNS, SECONDS = 25 * 1024 ** 2, 500_000, 200, 60
CHUNK = 700_000        # bytes per statement
KEPT_RUNS, HISTORY = 10, "7d"
FOUND = {"lists": 5, "columns": 100, "example": 40, "bytes": 60_000}   # size of the proposal kept in Lakekeeper


# --- request ----------------------------------------------------------------------------------------
def public(address):
    """Not the cluster, the host, the provider's metadata service or anything else that is not the open internet."""
    ip = ipaddress.ip_address(address)
    if ip.version == 6:
        inside = ip.ipv4_mapped or ip.sixtofour or (ip.teredo[1] if ip.teredo else None)
        if inside or ip in ipaddress.ip_network("64:ff9b::/96") or ip in ipaddress.ip_network("64:ff9b:1::/48"):
            return False   # IPv4 in disguise
    return ip.is_global and not ip.is_multicast


class Connection(http.client.HTTPSConnection):
    """Looks the name up once and connects to exactly the address that was checked; the certificate still has to match the name."""

    def connect(self):
        try:
            found = {entry[4][0] for entry in socket.getaddrinfo(self.host, 443, type=socket.SOCK_STREAM)}
        except OSError:
            raise Refused(f"Der Server {self.host} ist nicht zu finden.") from None
        if not found or not all(public(address) for address in found):
            raise Refused(f"{self.host} ist keine öffentliche Adresse. Interne Adressen werden nicht aufgerufen.")
        for address in sorted(found, key=lambda a: ":" in a):   # IPv4 first
            try:
                plain = socket.create_connection((address, 443), self.timeout)
                break
            except OSError:
                continue
        else:
            raise Refused(f"{self.host} antwortet nicht.")
        self.sock = self._context.wrap_socket(plain, server_hostname=self.host)


def fetch(definition, key):
    """The answer as Python value. Follows up to three redirects; the key goes to the described server only."""
    problem = connections.check_api(definition)
    if problem:
        raise Refused(problem)
    url, home, end = definition["url"], urlsplit(definition["url"]).hostname.lower(), time.monotonic() + SECONDS
    for _ in range(4):
        parts = urlsplit(url)
        path, headers = (parts.path or "/") + (f"?{parts.query}" if parts.query else ""), {"Accept": "application/json", "Accept-Encoding": "identity", "User-Agent": "lakehouse-api-loader"}
        if key and parts.hostname.lower() == home:
            if definition["auth"] == "bearer":
                headers["Authorization"] = f"Bearer {key}"
            elif definition["auth"] == "header":
                headers[definition["keyName"]] = key
            elif definition["auth"] == "query":
                path += ("&" if parts.query else "?") + f"{quote(definition['keyName'], safe='')}={quote(key, safe='')}"
        connection = Connection(parts.hostname, timeout=20, context=ssl.create_default_context())
        try:
            connection.request("GET", path, headers=headers)
            response = connection.getresponse()
            if response.status in {301, 302, 303, 307, 308} and response.getheader("Location"):
                url = urljoin(f"https://{parts.hostname}{parts.path}", response.getheader("Location"))
                if connections.check_api({"url": url, "auth": "none"}):
                    raise Refused("Die API leitet an eine Adresse weiter, die nicht aufgerufen wird.")
                continue
            if response.status != 200:
                raise Refused(f"Die API antwortet mit HTTP {response.status}" + {401: ": Der Schlüssel fehlt oder ist falsch.", 403: ": Zugriff verweigert.", 404: ": Diese Adresse gibt es dort nicht.",
                              429: ": Zu viele Anfragen."}.get(response.status, "."))
            data = bytearray()
            while part := response.read(65536):
                data += part
                if len(data) > MAX_BYTES:
                    raise Refused(f"Die Antwort ist größer als {MAX_BYTES // 1024 ** 2} MB.")
                if time.monotonic() > end:
                    raise Refused(f"Die Antwort dauert länger als {SECONDS} Sekunden.")
            break
        except ssl.SSLCertVerificationError:
            raise Refused(f"Das Zertifikat von {parts.hostname} ist nicht gültig.") from None
        except (OSError, http.client.HTTPException):
            raise Refused(f"{parts.hostname} antwortet nicht oder bricht ab.") from None
        finally:
            connection.close()
    else:
        raise Refused("Die API leitet zu oft weiter.")
    try:
        return json.loads(data.decode("utf-8-sig"), parse_float=decimal.Decimal, parse_constant=lambda _: None)
    except (ValueError, RecursionError):
        raise Refused("Die Antwort ist kein JSON.") from None


# --- answer -> rows ---------------------------------------------------------------------------------
def as_text(value):
    if value is None or isinstance(value, str):
        return value
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, decimal.Decimal):
        return format(value, "f") if -30 < value.adjusted() < 30 else str(value)
    return str(value) if isinstance(value, int) else json.dumps(value, ensure_ascii=False, default=as_text)


def flat(value, depth=0):
    """{path: text} of one entry. Objects inside become columns of their own, lists stay as JSON text."""
    if not isinstance(value, dict):
        return {(): as_text(value)}
    found = {}
    for key, inside in value.items():
        if isinstance(inside, dict) and inside and depth < 3:
            found.update({(key, *path): text for path, text in flat(inside, depth + 1).items()})
        else:
            found[(key,)] = as_text(inside)
    return found


def shape_of(value):
    simple = lambda v: v is None or isinstance(v, (str, int, decimal.Decimal))
    if isinstance(value, list) and value:
        return "objects" if all(isinstance(v, dict) for v in value) else "values" if all(simple(v) for v in value) else None
    if isinstance(value, dict):   # {"time": [...], "temperature": [...]}: one list per column
        lists = [v for v in value.values() if isinstance(v, list)]
        if len(lists) == len(value) > 1 and len({len(v) for v in lists}) == 1 and lists[0] and all(simple(v) for one in lists for v in one):
            return "columns"
    return None


def lists_in(value, path=(), depth=0):
    """Every list in the answer that can be a table: [(path, shape, value)]."""
    shape, found = shape_of(value), []
    if shape:
        found.append((path, shape, value))
    if isinstance(value, dict) and shape != "columns" and depth < 5:
        for key, inside in value.items():
            found += lists_in(inside, (*path, key), depth + 1)
    return found


def records(value, shape):
    if shape == "columns":
        return [{(name,): as_text(text) for name, text in zip(value, row)} for row in zip(*value.values())]
    return [flat(entry) for entry in value]


def walk(value, path, shape):
    """The chosen list in a new answer."""
    for key in path:
        value = value.get(key) if isinstance(value, dict) else None
    if shape == "objects" and isinstance(value, dict):   # a single object is a table with one row
        return [flat(value)]
    if value == [] or shape_of(value) == shape:
        return records(value, shape) if value else []
    raise Refused("Die Antwort ist anders aufgebaut als bei der Einrichtung. Bitte die Vorschau neu laden und die Spalten prüfen.")


# --- types ------------------------------------------------------------------------------------------
WHOLE, NUMBER = re.compile(r"-?\d{1,18}"), re.compile(r"-?\d{1,300}(\.\d+)?([eE][+-]?\d{1,3})?")
MOMENT = re.compile(r"(\d{4}-\d\d-\d\d)[T ](\d\d:\d\d(?::\d\d)?)(\.\d+)?(Z|[+-]\d\d:?\d\d)?")


def read(kind, text):
    """Text the way Trino casts it, or None if it does not fit."""
    if kind == "text":
        return text.replace("\0", "")
    text = text.strip()
    if kind == "integer":
        return text if WHOLE.fullmatch(text) else None
    if kind == "number":
        return text if NUMBER.fullmatch(text) else None
    if kind == "boolean":
        return text.lower() if text.lower() in {"true", "false"} else None
    try:
        if kind == "date":
            return str(datetime.date.fromisoformat(text)) if re.fullmatch(r"\d{4}-\d\d-\d\d", text) else None
        found = MOMENT.fullmatch(text)
        if not found or bool(found[4]) != (kind == "zoned"):
            return None
        moment = str(datetime.datetime.fromisoformat(f"{found[1]}T{found[2]}")) + (found[3] or "")[:7]
        return moment + ("" if not found[4] else " +00:00" if found[4] == "Z" else f" {found[4][:3]}:{found[4][-2:]}")
    except ValueError:
        return None


def guess(values):
    """The first type that every value fits. Numbers with leading zeros (postcodes) stay text."""
    filled = [v for v in values if v not in (None, "")]
    if not filled or any(re.match(r"-?0\d", v) for v in filled if WHOLE.fullmatch(v)):
        return "text"
    return next((kind for kind in ("boolean", "integer", "number", "date", "time", "zoned") if all(read(kind, v) is not None for v in filled)), "text")


def column_names(paths):
    """umsatz.brutto -> umsatz_brutto: names that need no quotes in SQL, each once."""
    used, names = set(), []
    for i, path in enumerate(paths):
        text = re.sub(r"(?<=[a-z0-9])(?=[A-Z])", "_", "_".join(path)).lower()   # localName -> local_name
        for a, b in (("ä", "ae"), ("ö", "oe"), ("ü", "ue"), ("ß", "ss")):
            text = text.replace(a, b)
        text = re.sub(r"[^a-z0-9]+", "_", unicodedata.normalize("NFD", text).encode("ascii", "ignore").decode()).strip("_")[:90]
        text = "wert" if not path else f"spalte_{text or i + 1}" if not text or text[0].isdigit() else text
        name, n = text, 2
        while name in used:
            name, n = f"{text}_{n}", n + 1
        used.add(name)
        names.append(name)
    return names


def propose(answer):
    """What the workspace shows: the lists in the answer, the longest first, each with its columns, types and examples."""
    found = lists_in(answer) or ([((), "objects", [answer])] if isinstance(answer, dict) and answer else [])
    if not found:
        raise Refused("In der Antwort ist keine Liste und kein Objekt, aus dem eine Tabelle werden kann.")
    proposal = []
    size = lambda entry: len(next(iter(entry[2].values()))) if entry[1] == "columns" else len(entry[2])
    for path, shape, value in sorted(found, key=size, reverse=True)[:FOUND["lists"]]:
        rows = records(value, shape)
        paths = list(dict.fromkeys(p for row in rows[:5000] for p in row))[:FOUND["columns"]]
        columns = []
        for p, name in zip(paths, column_names(paths)):
            values = [row.get(p) for row in rows]
            columns.append({"path": list(p), "name": name, "type": guess(values), "examples": list(dict.fromkeys(v[:FOUND["example"]] for v in values[:200] if v not in (None, "")))[:3]})
        entry = {"path": list(path), "shape": shape, "rows": len(rows), "columns": columns}
        if proposal and len(json.dumps([*proposal, entry])) > FOUND["bytes"]:
            break
        proposal.append(entry)
    return proposal


# --- table ------------------------------------------------------------------------------------------
def chunks(rows):
    lines, size = [], 0
    for i, row in enumerate(rows):
        line = json.dumps(row, ensure_ascii=False).replace("'", "''")
        length = len(line.encode()) + 1
        if length > CHUNK:
            raise Refused(f"Zeile {i + 1} ist zu lang.")
        if size + length > CHUNK:
            yield lines
            lines, size = [], 0
        lines.append(line)
        size += length
    yield lines


def store(trino, name, columns, rows, origin):
    """Replaces the table in one step. Several statements are collected aside first, so nobody ever sees half an answer."""
    table = lambda which: ".".join(map(quoted, (CATALOG, f"import_{name}", which)))
    kinds = [connections.COLUMN_TYPES[c["type"]] for c in columns]
    picked = ", ".join(f"{f'r[{i + 1}]' if kind == 'varchar' else f'CAST(r[{i + 1}] AS {kind})'} AS {quoted(c['name'])}" for i, (c, kind) in enumerate(zip(columns, kinds)))
    values = lambda lines: f"SELECT {picked} FROM UNNEST(CAST(json_parse('[{','.join(lines)}]') AS array(array(varchar)))) AS t(r)"
    finish, parts, aside = f"CREATE OR REPLACE TABLE {table(name)} COMMENT {literal(origin)} AS ", list(chunks(rows)), None
    if len(parts) == 1:
        trino.rows(finish + values(parts[0]))
        return
    try:
        for lines in parts:
            into = f"INSERT INTO {table(aside)} " if aside else None
            if not aside:
                aside = f"laden_{secrets.token_hex(6)}"
                into = f"CREATE TABLE {table(aside)} AS "
            trino.rows(into + values(lines))
        trino.rows(f"{finish}SELECT * FROM {table(aside)}")
    finally:
        if aside:
            trino.rows(f"DROP TABLE IF EXISTS {table(aside)}")


def load(trino, name, definition, key, choice, last):
    """One load. Returns the entry for api.runs."""
    problem = connections.check_choice(choice)
    if problem:
        raise Refused(problem)
    entries = walk(fetch(definition, key), choice["path"], choice["shape"])
    if len(entries) > MAX_ROWS:
        raise Refused(f"Mehr als {MAX_ROWS} Zeilen.")
    columns, misfits, rows = choice["columns"], 0, []
    for entry in entries:
        row = []
        for c in columns:
            raw = entry.get(tuple(c["path"]))
            value = None if raw is None or (raw == "" and c["type"] != "text") else read(c["type"], raw)
            misfits += value is None and raw not in (None, "")
            row.append(value)
        rows.append(row)
    digest = hashlib.sha256(json.dumps([columns, rows], ensure_ascii=False).encode()).hexdigest()[:32]
    exists = trino.rows(f"SELECT 1 FROM {CATALOG}.information_schema.tables WHERE table_schema = {literal('import_' + name)} AND table_name = {literal(name)}")
    changed = not exists or digest != last
    if changed:
        store(trino, name, columns, rows, f"API: {urlsplit(definition['url']).hostname}")
    return {"ok": True, "changed": changed, "rows": len(rows), "misfits": misfits, "note": "", "digest": digest}


# --- loop -------------------------------------------------------------------------------------------
class Loader:
    def __init__(self, descriptions, trino):
        self.descriptions, self.trino, self.running, self.pool = descriptions, trino, set(), ThreadPoolExecutor(4)

    def step(self):
        for name, p in self.descriptions.all().items():
            if name in self.running or not connections.NAME.fullmatch(name) or name in connections.RESERVED:
                continue
            request, state = json.loads(p.get("api.request") or "null"), json.loads(p.get("api.state") or "{}")
            choice, runs = json.loads(p.get("api.choice") or "null"), json.loads(p.get("api.runs") or "[]")
            asked = request if request and request["id"] != state.get("request") else None
            if asked and asked["kind"] == "preview":
                job = (self.preview, name, p, asked)
            elif choice and (asked or due(choice, runs, datetime.datetime.now(ZONE))):
                job = (self.run, name, p, asked, choice, runs, state)
            else:
                continue
            self.running.add(name)
            self.pool.submit(self.guarded, *job)

    def guarded(self, work, name, *rest):
        try:
            work(name, *rest)
        except Exception as e:   # Trino or Lakekeeper away: next round
            print(f"{name}: {type(e).__name__}: {str(e)[:200]}", flush=True)
            time.sleep(PAUSE)
        finally:
            self.running.discard(name)

    @staticmethod
    def described(p):
        definition = json.loads(p["api.definition"])
        problem = connections.check_api(definition)
        if problem:
            raise Refused(problem)
        if definition["auth"] == "none":
            return definition, None
        key = decrypt(p.get("api.secret", ""), connections.label_api(definition), KEY)
        if not key or not key.isprintable() or not key.isascii():
            raise Refused("Der Schlüssel enthält Zeichen, die nicht übertragen werden können.")
        return definition, key

    def preview(self, name, p, asked):
        try:
            state = {"ok": True, "note": "", "lists": propose(fetch(*self.described(p)))}
        except Refused as e:
            state = {"ok": False, "note": str(e)[:300], "lists": []}
        self.descriptions.write(name, **{"api.state": {"request": asked["id"], **state}})
        print(f"{name}: preview {'ok' if state['ok'] else state['note']}", flush=True)

    def run(self, name, p, asked, choice, runs, state):
        began, at = time.monotonic(), datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")
        last = next((run.get("digest") for run in runs if run["ok"]), None)
        try:
            result = load(self.trino, name, *self.described(p), choice, last)
        except Refused as e:
            result = {"ok": False, "changed": False, "rows": 0, "misfits": 0, "note": str(e)[:300]}
        # The table is there from now on, even if somebody looks before the entry below is written.
        values = {"api.runs": [{"at": at, "trigger": "admin" if asked else "plan", "seconds": round(time.monotonic() - began, 1), **result}, *runs][:KEPT_RUNS]}
        if asked:
            values["api.state"] = {**state, "request": asked["id"]}
        self.descriptions.write(name, **values)
        print(f"{name}: {result['rows']} rows, {'changed' if result['changed'] else 'unchanged'}" if result["ok"] else f"{name}: {result['note']}", flush=True)
        if result["changed"] and at[:10] != (runs[0]["at"][:10] if runs else at[:10]):   # once a day: old versions take space
            try:
                self.trino.rows(f"ALTER TABLE {'.'.join(map(quoted, (CATALOG, f'import_{name}', name)))} EXECUTE expire_snapshots(retention_threshold => '{HISTORY}')")
            except Refused as e:
                print(f"{name}: history: {str(e)[:200]}", flush=True)


if __name__ == "__main__":
    account = Account("api-loader", os.environ["API_LOADER_CLIENT_SECRET"])
    forever(Loader(Descriptions(account, connections.API_NAMESPACE, "api.definition", restricted=True),
                   Trino(os.environ.get("TRINO_URL", "http://trino:8080"), "api-loader", lambda: f"Bearer {account.token()}")).step, PAUSE)
