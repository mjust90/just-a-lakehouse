"""Public demo: /demo shows the privacy notice, after the tick it signs a visitor in as the shared Keycloak user `demo`.

All visitors are the same user for Trino and Lakekeeper (read-only, group lakehouse-demo), but each has a session of its
own in the workspace. What a visitor saves lives in that session and is gone with it: after signing out, IDLE seconds
without a request, or LONGEST seconds at the latest. The password stays on the server.
"""

import re
import secrets
import time

import components as registry
import reports
from reports import ReportError

USER = "demo"
PREFIX = "demo."   # of the session cookie: an expired visit starts a new one instead of the login page
IDLE, LONGEST = 30 * 60, 2 * 3600
MAX_VISITS, MAX_REPORTS = 50, 20
LEFT = 10   # seconds after which a query nobody asks for any more is cancelled
LEGAL = "/legal"   # legal.py
NOT_HERE = "In der Demo nicht möglich."

COMMENT = re.compile(r"--[^\r\n]*|/\*.*?\*/", re.S)
READS = re.compile(r"[\s(]*(SELECT|WITH|SHOW|DESCRIBE|DESC|EXPLAIN|VALUES|TABLE)\b", re.I)
# WITH SESSION would lift the time limit. `runtime`: system.runtime.queries shows the queries of all visitors, they are one user.
NEVER = re.compile(r"\bWITH\s+(SESSION|FUNCTION)\b|\bruntime\b", re.I)


def refused(sql, catalog="", schema=""):
    """Why a statement does not run in the demo, or None. Rights on data are checked by Trino, not here."""
    plain = COMMENT.sub(" ", sql)
    if not READS.match(plain):
        return "In der Demo kannst du Daten lesen, aber nichts ändern (SELECT, SHOW, DESCRIBE, EXPLAIN)."
    if NEVER.search(plain) or NEVER.search(schema) or catalog.strip().lower() == "system":
        return "Diese Abfrage ist in der Demo gesperrt."
    return None


def page(title, content, wide=False):
    """A page without the workspace. `content` is HTML from this file only."""
    return f"""<!doctype html><html lang="de" class="js-tokens"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title} · Just a Lakehouse</title><link rel="icon" href="/lakehouse-icon.svg" type="image/svg+xml"><link rel="stylesheet" href="/brand/theme.css"><link rel="stylesheet" href="/style.css"></head>
<body class="notice-page"><main{' class="wide"' if wide else ''}><div class="brand"><img src="/lakehouse-logo.svg" alt="Just a Lakehouse" width="169" height="32"></div><h1>{title}</h1>{content}</main></body></html>"""


def notice(title, text, again):
    return page(title, f"<p>{text}</p>" + ('<p><a class="button" href="/demo">Demo neu starten</a></p>' if again else ""))


def start_page():
    """Before a visit begins. The server checks the tick as well (server.py, visit)."""
    return page("Demo starten", f"""<p>Sieh dir das Lakehouse mit offenen Daten zu Bahn und Wetter an, ohne Konto und mit einer kurzen Führung. Deine Sitzung endet beim Abmelden, nach {IDLE // 60} Minuten Pause oder spätestens nach {LONGEST // 3600} Stunden.</p>
<p>Daten: Deutsche Bahn und Deutscher Wetterdienst, <a href="{LEGAL}#datenquellen" target="_blank">Quellen und Lizenz</a>.</p>
<p>Die Nutzung der Demo wird anonym gezählt, <a href="{LEGAL}#nutzungszahlen" target="_blank">mehr dazu</a>.</p>
<form method="post" action="/demo"><label class="agree"><input type="checkbox" name="agreed" value="yes" required><span>Ich habe die <a href="{LEGAL}#datenschutz" target="_blank">Datenschutzhinweise</a> gelesen und gebe in der Demo keine persönlichen oder vertraulichen Daten ein.</span></label>
<button class="primary" type="submit">Demo starten</button></form>
<p class="legal-links"><a href="{LEGAL}#impressum">Impressum</a><a href="{LEGAL}#datenschutz">Datenschutz</a></p>""")


def components(entries):
    """Everything the platform consists of, but only the docs have a link: demo cannot sign in to the tools."""
    return [registry.shown(c, c["id"] == "docs") for c in entries]


class Visit:
    def __init__(self):
        self.id, self.began = secrets.token_hex(4), time.time()
        self.seen = self.began
        self.used = False
        self.reports = Reports()
        self.counted = set()   # steps already in the statistics (usage.py)
        self.waiting = {}   # query id -> (path of the next page, when it was offered)

    def follow(self, path, following):
        """After each page of a result: following is the path of the next one, None at the end."""
        parts = (following or path).split("/")   # /v1/statement/<state>/<query id>/<slug>/<n>
        if following and len(parts) > 4:
            self.waiting[parts[4]] = (following, time.time())
        elif len(parts) > 4:
            self.waiting.pop(parts[4], None)

    def left(self, everything=False):
        """Paths of queries to cancel. Somebody who closes the browser would otherwise keep a place in Trino for a minute."""
        old = [q for q, (_, at) in list(self.waiting.items()) if everything or time.time() - at > LEFT]
        return [found[0] for found in (self.waiting.pop(q, None) for q in old) if found]

    def touch(self):
        self.seen, self.used = time.time(), True

    def over(self):
        now = time.time()
        return now - self.seen > IDLE or now - self.began > LONGEST

    def about(self):
        """id: what the browser keeps belongs to this visit only."""
        return {"id": self.id, "idleMinutes": IDLE // 60, "hours": LONGEST // 3600}


def replaceable(visits):
    """The visit to end when all places are taken: never used (link previews), or quiet for five minutes."""
    quiet = {sid: v.seen for sid, v in visits.items() if time.time() - v.seen > (300 if v.used else 30)}
    return min(quiet, key=quiet.get) if quiet else None


class Reports:
    """Like reports.Store, in memory of one session."""
    path = True   # saving works

    def __init__(self):
        self.entries = {}

    def visible(self, owner):
        return sorted(self.entries.values(), key=lambda e: e["title"].lower())

    def get(self, key, owner):
        if key not in self.entries:
            raise ReportError(404, reports.NOT_FOUND)
        return self.entries[key]

    def save(self, owner, author, value, key=None):
        if value["kind"] != "report" or value["shared"]:
            raise ReportError(403, NOT_HERE)
        if key:
            self.get(key, owner)
        elif len(self.entries) >= MAX_REPORTS:
            raise ReportError(409, f"Mehr als {MAX_REPORTS} Berichte sind in der Demo nicht vorgesehen.")
        key = key or secrets.token_hex(8)
        self.entries[key] = {**value, "id": key, "owner": owner, "author": author}
        return key

    def delete(self, key, owner):
        self.get(key, owner)
        del self.entries[key]
