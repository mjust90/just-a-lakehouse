"""/status: does the lakehouse really work? Signs in as the demo user, asks Trino for the newest day of the demo data and looks at
the age of the last dump (DUMP_COPY). Made for an external check that calls it.

Open to everybody, so it only says ok or failed, and at most once a minute does it ask anything at all.
"""

import datetime
import os
import threading
import time

EVERY = 60          # seconds
DUMP_HOURS = 26     # written every night
DATA_DAYS = 50      # a month arrives in the first days of the next one (scripts/demo_loader.py)
QUERY = "SELECT CAST(max(datum) AS varchar) FROM lakehouse.auswertung.bahn_puenktlichkeit"


class Status:
    newest = None   # day, as text

    def __init__(self, checks):
        self.checks = checks   # name -> function that raises when something is wrong
        self.lock, self.at, self.last = threading.Lock(), 0, None

    def read(self):
        with self.lock:   # whoever comes meanwhile waits for the same answer
            if not self.last or time.monotonic() - self.at > EVERY:
                self.last = {name: self.run(name, check) for name, check in self.checks.items()}
                self.at = time.monotonic()
            return all(self.last.values()), {name: "ok" if fine else "failed" for name, fine in self.last.items()}

    @staticmethod
    def run(name, check):
        try:
            check()
            return True
        except Exception as e:   # whatever it is, the lakehouse is not all right
            print(f"status: {name} failed: {type(e).__name__}: {e}", flush=True)
            return False


BEGAN = time.time()


def data_is_current():
    if not Status.newest:
        raise RuntimeError("unknown, see demo")
    age = (datetime.date.today() - datetime.date.fromisoformat(Status.newest)).days
    if age > DATA_DAYS:
        raise RuntimeError(f"the demo data ends {age} days ago")


def dump_is_recent(copy):
    """The copy of the reports is made after the dump of all databases, and only if that worked. A new cluster has none until the
    first night, so without a copy the time since the start of this server counts."""
    made = os.path.exists(copy)
    age = (time.time() - (os.stat(copy).st_mtime if made else BEGAN)) / 3600
    if age > DUMP_HOURS:
        raise RuntimeError(f"last dump {age:.0f} hours ago" if made else "no dump so far")
