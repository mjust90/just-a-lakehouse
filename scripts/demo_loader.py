"""Keeps the demo data (rail and weather) up to date: runs /rail/update.sh on the schedule in sources.json, at once in an empty
cluster, and whenever an admin asks for it in the workspace. Admins can change the schedule there.

  lakehouse.rohdaten.bahn_halte, table property `lakehouse.loads`   what the page of the source shows. Everybody who may read the table
                                  may read it, also visitors of the demo, so nothing internal belongs there.
      plan     the schedule in force                running  start and trigger of the load that runs now
      runs     the last loads, newest first         request  the last request that was done
  importe.bahn, written by the workspace with the rights of the admin
      load.request  {id}: load now                  load.plan  schedule, instead of the one in sources.json

Standard library only, the work is done in processes of their own: between two loads this program needs hardly any memory.
"""
import datetime
import json
import os
import shutil
import signal
import subprocess
import tempfile
import time
from pathlib import Path

import connections
from helper import ZONE, Account, Descriptions, due, forever

SOURCE, SCHEMA, TABLE = "bahn", "rohdaten", "bahn_halte"
PROPERTY, REQUEST, PLAN = "lakehouse.loads", "load.request", "load.plan"
RAIL = os.environ.get("RAIL", "/rail")
NOTHING_NEW = 3   # exit code of update.sh
PAUSE, SECONDS, KEPT_RUNS = 4, 2 * 3600, 40   # one check every night: more than a month
INTERRUPTED = "Unterbrochen durch einen Neustart."
STEPS = {"laden": "Das Laden ist fehlgeschlagen.", "auswerten": "Die Auswertung oder einer ihrer Tests ist fehlgeschlagen."}


def now():
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")


def execute(command, seconds, **more):
    """Exit code. After the time is up the whole process group ends, not only the shell."""
    process = subprocess.Popen(command, start_new_session=True, env={**os.environ, **more})
    try:
        return process.wait(seconds)
    except subprocess.TimeoutExpired:
        os.killpg(process.pid, signal.SIGKILL)
        process.wait()
        return -1


class Loader:
    def __init__(self, plan, descriptions):
        self.plan, self.descriptions, self.state = plan, descriptions, None

    def table(self, body=None):
        status, found = self.descriptions.call("POST" if body else "GET", f"{self.descriptions.path(SCHEMA)}/tables/{TABLE}", body, ok=(200,) if body else (200, 404))
        return found if status == 200 else None

    def write(self, **values):
        self.state.update(values)
        self.table({"requirements": [], "updates": [{"action": "set-properties", "updates": {PROPERTY: json.dumps(self.state, ensure_ascii=False)}}]})

    def begin(self):
        """After a start: what the program before this one left. It creates the table in an empty cluster."""
        if not self.table() and execute(["python", "-u", f"{RAIL}/load/load.py", "prepare"], 300):
            raise RuntimeError("the table cannot be created yet")
        properties = self.table()["metadata"].get("properties", {})
        self.state = {"plan": self.plan, "running": None, "request": None, "runs": [], **json.loads(properties.get(PROPERTY) or "{}")}
        if broken := self.state["running"]:   # a deployment or a new node ended it
            last = self.state["runs"][:1]
            request = broken.pop("request", None)   # tried once more, but not for ever: the load itself may be what ends this program
            self.finish({**broken, "seconds": None, "ok": False, "note": INTERRUPTED}, **({"request": request} if last and last[0]["note"] == INTERRUPTED else {}))

    def finish(self, run, **more):
        self.write(running=None, runs=[run, *self.state["runs"]][:KEPT_RUNS], **more)

    def step(self):
        if self.state is None:
            self.begin()
        status, found = self.descriptions.call("GET", self.descriptions.path("importe", SOURCE), ok=(200, 404))
        wishes = found["properties"] if status == 200 else {}
        request, plan = json.loads(wishes.get(REQUEST) or "null"), json.loads(wishes.get(PLAN) or "null") or self.plan
        if connections.check_times({"weekday": 1, **plan}):
            plan = self.plan
        if plan != self.state["plan"]:
            self.write(plan=plan)
        asked = request["id"] if request and request["id"] != self.state["request"] else None
        if asked or due(plan, self.state["runs"], datetime.datetime.now(ZONE)):
            try:
                self.run("admin" if asked else "plan", asked or self.state["request"])
            except Exception:   # e.g. Lakekeeper away: read again what is true
                self.state = None
                raise

    def run(self, trigger, request):
        at, began = now(), time.monotonic()
        self.write(running={"at": at, "trigger": trigger, "request": request})
        report = Path(tempfile.mkdtemp())   # update.sh and load.py say there how far they are
        said = lambda name: (report / name).read_text().strip() if (report / name).exists() else ""
        try:
            code = execute([f"{RAIL}/update.sh"], SECONDS, REPORT=str(report))
            seconds = round(time.monotonic() - began)
            if code == NOTHING_NEW:
                self.finish({"at": at, "trigger": trigger, "seconds": seconds, "ok": True, "new": False, "months": [], "rows": 0, "note": ""}, request=request)
                return
            loaded = json.loads(said("loaded") or "{}")
            note = "" if not code else said("note") or ("Nach zwei Stunden abgebrochen." if code == -1 else STEPS.get(said("step"), STEPS["laden"]))
            self.finish({"at": at, "trigger": trigger, "seconds": seconds, "ok": not code, "months": loaded.get("months", []), "rows": loaded.get("rows", 0), "note": note[:300]},
                        request=request)
            print(f"exit code {code} after {seconds} s {note}", flush=True)
        finally:
            shutil.rmtree(report, ignore_errors=True)


if __name__ == "__main__":
    sources = json.loads(Path(os.environ["SOURCES_FILE"]).read_text())
    forever(Loader(next(s["schedule"] for s in sources if s["name"] == SOURCE), Descriptions(Account("trino", os.environ["TRINO_CLIENT_SECRET"]), "importe", REQUEST)).step, PAUSE)
