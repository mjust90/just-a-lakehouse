"""Copies tables of connected databases into the lakehouse, on the schedule that admins chose in the workspace.

Everything is in Lakekeeper (namespace importe.<name>, one per connection, written by the workspace with the rights of the admin):

  import.plan  tables and schedule        import.request  {id}: load now        import.state  the last request that was done
  import.runs  the last loads, newest first

The copy is the same as from the page `Nach Iceberg importieren` (sources.js): lakehouse.import_<name>.<table>, recognised by its comment,
replaced in one step. A table of that name with another origin is never touched. Trino reads the database, so this program never
has a password; its account may read only the released tables of connections with a plan (lakehouse.rego). Standard library only.
"""
import datetime
import json
import os
import re
import time
from concurrent.futures import ThreadPoolExecutor

import connections
from helper import ZONE, Account, Descriptions, Refused, Trino, due, forever, literal, quoted, slot

CATALOG = "lakehouse"
PAUSE = 4
SECONDS = 2 * 3600     # per table
KEPT_RUNS, HISTORY = 10, "7d"


def column(name, kind):
    """As importColumn() in sources.js: types Iceberg cannot store become text."""
    if kind == "json":
        return f"json_format({quoted(name)}) AS {quoted(name)}"
    if re.fullmatch(r"time\(\d+\) with time zone", kind):
        return f"CAST({quoted(name)} AS varchar) AS {quoted(name)}"
    return quoted(name)


def copy(trino, name, address):
    """One table. Returns its number of rows."""
    schema, table = address.split(".")
    source, target = ".".join(map(quoted, (name, schema, table))), ".".join(map(quoted, (CATALOG, f"import_{name}", table)))
    origin = f"Import aus {name}.{address}"
    found = trino.rows(f"SELECT comment FROM system.metadata.table_comments WHERE catalog_name = {literal(CATALOG)} AND schema_name = {literal('import_' + name)} AND table_name = {literal(table)}")
    if found and found[0][0] != origin:
        raise Refused(f"import_{name}.{table} gibt es schon und stammt nicht aus diesem Import.")
    columns = ", ".join(column(row[0], row[1]) for row in trino.rows(f"DESCRIBE {source}"))
    return trino.rows(f"CREATE {'OR REPLACE ' if found else ''}TABLE {target} COMMENT {literal(origin)} AS SELECT {columns} FROM {source}", SECONDS)[0][0]


def tables_to_load(plan, runs, asked, now):
    """A second attempt for the same date only loads what is missing."""
    again = not asked and runs and not runs[0]["ok"] and datetime.datetime.fromisoformat(runs[0]["at"]) >= slot(plan, now)
    return [t for t in plan["tables"] if t in runs[0]["failed"]] or plan["tables"] if again else plan["tables"]


class Loader:
    def __init__(self, descriptions, trino):
        self.descriptions, self.trino, self.running, self.pool = descriptions, trino, set(), ThreadPoolExecutor(2)

    def step(self):
        for name, p in self.descriptions.all().items():
            if name in self.running or not connections.NAME.fullmatch(name) or name in connections.RESERVED:
                continue
            plan, state = json.loads(p["import.plan"]), json.loads(p.get("import.state") or "{}")
            request, runs = json.loads(p.get("import.request") or "null"), json.loads(p.get("import.runs") or "[]")
            asked, now = request if request and request["id"] != state.get("request") else None, datetime.datetime.now(ZONE)
            if connections.check_plan(plan) or not (asked or due(plan, runs, now)):
                continue
            self.running.add(name)
            self.pool.submit(self.guarded, name, tables_to_load(plan, runs, asked, now), asked, runs)

    def guarded(self, name, *rest):
        try:
            self.trino.rows("SELECT 1")   # Trino away: next round. From here on everything counts as an attempt.
            self.run(name, *rest)
        except Exception as e:
            print(f"{name}: {type(e).__name__}: {str(e)[:200]}", flush=True)
            time.sleep(PAUSE)
        finally:
            self.running.discard(name)

    def run(self, name, tables, asked, runs):
        began, at = time.monotonic(), datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")
        rows, failed = 0, {}
        for address in tables:   # one after the other: the database has other things to do
            try:
                rows += copy(self.trino, name, address)
            except Refused as e:
                failed[address] = str(e)[:200]
            except (OSError, ValueError) as e:   # e.g. Trino ended in the middle, perhaps because of this table: not again and again
                failed[address] = f"Abgebrochen ({type(e).__name__})."
        note = "; ".join(f"{address}: {text}" for address, text in failed.items())[:400]
        entry = {"at": at, "trigger": "admin" if asked else "plan", "seconds": round(time.monotonic() - began, 1), "ok": not failed, "tables": len(tables), "rows": rows, "failed": list(failed), "note": note}
        self.descriptions.write(name, **{"import.runs": [entry, *runs][:KEPT_RUNS], **({"import.state": {"request": asked["id"]}} if asked else {})})
        print(f"{name}: {len(tables) - len(failed)} of {len(tables)} tables, {rows} rows{f', {note}' if note else ''}", flush=True)
        if not runs or at[:10] != runs[0]["at"][:10]:   # once a day: old versions take space
            for address in set(tables) - set(failed):
                try:
                    self.trino.rows(f"ALTER TABLE {'.'.join(map(quoted, (CATALOG, f'import_{name}', address.split('.')[1])))} EXECUTE expire_snapshots(retention_threshold => '{HISTORY}')")
                except Refused as e:
                    print(f"{name}: history of {address}: {str(e)[:200]}", flush=True)


if __name__ == "__main__":
    account = Account("table-loader", os.environ["TABLE_LOADER_CLIENT_SECRET"])
    forever(Loader(Descriptions(account, connections.IMPORT_NAMESPACE, "import.plan", restricted=True),
                   Trino(os.environ.get("TRINO_URL", "http://trino:8080"), "table-loader", lambda: f"Bearer {account.token()}")).step, PAUSE)
