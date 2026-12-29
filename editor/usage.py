"""How often the public demo is used: one number per day and step, nothing about the visitor (see legal.py).

Every step counts once per visit, so a number means visits, not clicks. What a visit has counted is forgotten with it.
"""

import datetime
import sqlite3
from contextlib import closing
from zoneinfo import ZoneInfo

STARTED, REPORT = "started", "report"
STEPS = {   # in the order of the table on the settings page
    STARTED: "Demo gestartet",
    "tour": "Führung begonnen",
    "toured": "Führung beendet",
    "query": "Abfrage ausgeführt",
    REPORT: "Bericht gespeichert",
    "file": "Beispieldatei gespeichert",
    "contact": "Kontakt angeklickt",
}
FROM_BROWSER = set(STEPS) - {STARTED, REPORT}   # the server knows the others itself
KEEP, SHOW = 400, 30   # days
GERMAN = ZoneInfo("Europe/Berlin")


def today():
    return datetime.datetime.now(GERMAN).date()


class Usage:
    def __init__(self, path):
        self.path = path
        if path:
            with closing(self.connect()) as db, db:
                db.execute("CREATE TABLE IF NOT EXISTS demo_days (day TEXT NOT NULL, step TEXT NOT NULL, visits INTEGER NOT NULL, PRIMARY KEY (day, step))")

    def connect(self):
        return sqlite3.connect(self.path, timeout=5)

    def count(self, step, visit):
        """Never in the way of the visitor: a failure is only logged."""
        if not self.path or step in visit.counted:
            return
        visit.counted.add(step)
        try:
            with closing(self.connect()) as db, db:
                db.execute("INSERT INTO demo_days VALUES (?, ?, 1) ON CONFLICT DO UPDATE SET visits = visits + 1", (today().isoformat(), step))
                db.execute("DELETE FROM demo_days WHERE day < ?", ((today() - datetime.timedelta(KEEP)).isoformat(),))
        except sqlite3.Error as e:
            print(f"usage of the demo not counted: {e}", flush=True)

    def summary(self):
        since = today() - datetime.timedelta(SHOW - 1)
        week = today() - datetime.timedelta(6)
        with closing(self.connect()) as db:
            rows = db.execute("SELECT step, sum(CASE WHEN day >= ? THEN visits ELSE 0 END), sum(visits) FROM demo_days WHERE day >= ? GROUP BY step",
                              (week.isoformat(), since.isoformat())).fetchall()
        found = {step: (short, long) for step, short, long in rows}
        return {"days": SHOW, "steps": [{"title": title, "week": found.get(step, (0, 0))[0], "all": found.get(step, (0, 0))[1]} for step, title in STEPS.items()]}
