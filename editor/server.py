#!/usr/bin/env python3
"""Lakehouse SQL editor: static UI, Keycloak login (OIDC code flow + PKCE) and a fixed Trino API proxy.

Python standard library only. Every query runs in Trino as the signed-in user: the proxy forwards the
user's Keycloak access token (audience trino), so Trino/OPA/Lakekeeper apply the same permissions as
in Superset or the CLI. Tokens stay on the server (in memory); the browser only holds an opaque,
HttpOnly session cookie. A restart signs everybody out.

Environment:
  PUBLIC_URL        https://<domain>                          (redirect URI base)
  OIDC_ISSUER       https://keycloak.<domain>/realms/lakehouse (browser redirects, logout)
  OIDC_INTERNAL     http://keycloak:8080/realms/lakehouse      (token endpoint inside the cluster)
  CLIENT_ID         sql-editor
  CLIENT_SECRET     confidential client secret
  TRINO_URL         http://trino:8080
  COMPONENTS_URL    optional https://{host}.<domain>: address of the components in components.json (components.py)
  COMPONENT_URLS    optional JSON {"id": "https://…"}: components whose address does not follow COMPONENTS_URL, null for one that is not installed
  REPORTS           optional JSON [{"title": "…", "description": "…", "url": "https://…"}]: dashboards of
                    Superset that come with the deployment, listed next to the registered ones
  REPORTS_DB        optional path of the SQLite file for saved reports and registered dashboards; without it
                    nothing can be saved (reports.py)
  SOURCES_FILE      optional path of sources.json: titles of the connected sources for the sources page, groups
                    of a table for its grants
  LAKEKEEPER_URL    optional http://lakekeeper:8181: grants of Iceberg schemas, tables and views (grants.py)
  WAREHOUSE         lakehouse                                  (warehouse of the catalog `lakehouse`)
  USAGE_DB          optional path of the SQLite file that counts per day how often the demo is used (usage.py)
  DUMP_COPY         optional path of the copy of REPORTS_DB written after the nightly dump: /status watches its age (status.py)
  LEGAL_FILE        optional path of an HTML file with the legal notice and privacy notice of the operator (legal.py)
  LEGAL_CONTACT     optional e-mail address, shown to visitors at the end of the demo
  DEMO_PASSWORD     optional: opens /demo, which signs visitors in as the shared user `demo` (demo.py)
  GRANT_ROLES       optional JSON {"role": "display name"}: existing Lakekeeper roles that people may share with
  SHARED_SCHEMAS    optional list "a,b": schemas every deployment opens for reading (lakekeeper_bootstrap.py)
  LISTEN            0.0.0.0:8080
  SOURCE_KEY        optional path of a public key (PEM): admins can connect databases in the browser, which encrypts the
                    passwords for the helper next to Trino (databases.py)
  API_KEY           the same for APIs and their loader (apis.py)
"""

import base64
import hashlib
import json
import os
import secrets
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPConnection, HTTPException
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, parse_qsl, urlencode, urlsplit
from urllib.request import Request, urlopen
from urllib.error import HTTPError, URLError

import apis
import components
import databases
import demo
import legal
import reports
import status
import usage
from grants import NOT_AVAILABLE, PROTECTED_PREFIX, READ_ONLY_ROLES, GrantError, Lakekeeper, audit, source_grants
from connections import NAME, RESERVED
from reports import ReportError

ROOT = Path(__file__).resolve().parent
ENV = os.environ
PUBLIC_URL = ENV["PUBLIC_URL"].rstrip("/")
ISSUER = ENV["OIDC_ISSUER"].rstrip("/")
INTERNAL = ENV.get("OIDC_INTERNAL", ISSUER).rstrip("/")
CLIENT_ID = ENV.get("CLIENT_ID", "sql-editor")
CLIENT_SECRET = ENV["CLIENT_SECRET"]
TRINO = urlsplit(ENV.get("TRINO_URL", "http://trino:8080"))
COMPONENTS = components.load(components.FILE.read_text(), ENV.get("COMPONENTS_URL", ""), json.loads(ENV.get("COMPONENT_URLS", "{}")))
# Only the address: the registered path signs people in, dashboards have their own.
SUPERSET = next(("{0.scheme}://{0.netloc}".format(urlsplit(c["url"])) for c in COMPONENTS if c["id"] == "superset" and c["url"]), "")
REPORTS = json.loads(ENV.get("REPORTS", "[]"))
SOURCES = json.loads(Path(ENV["SOURCES_FILE"]).read_text()) if ENV.get("SOURCES_FILE") else []
LAKEKEEPER = ENV.get("LAKEKEEPER_URL", "").rstrip("/")
ICEBERG = "lakehouse"   # Trino catalog
WAREHOUSE = ENV.get("WAREHOUSE", "lakehouse")
GRANT_ROLES = json.loads(ENV.get("GRANT_ROLES", "{}"))
SHARED_SCHEMAS = [s for s in ENV.get("SHARED_SCHEMAS", "").split(",") if s]
DATABASES = [source for source in SOURCES if source["kind"] == "database"]   # the others are no Trino catalogs
REPORT_CATALOGS = {ICEBERG, *(source["name"] for source in DATABASES)}
BUILTIN = {d["id"]: {**d, "body": reports.definition({k: d[k] for k in ("source", "filters", "widgets")}, REPORT_CATALOGS)}
           for d in json.loads((ROOT / "dashboards.json").read_text())}
STORE = reports.Store(ENV.get("REPORTS_DB"))
USAGE = usage.Usage(ENV.get("USAGE_DB"))
SOURCE_KEY = databases.public_key(Path(ENV["SOURCE_KEY"]).read_text()) if ENV.get("SOURCE_KEY") else None
API_KEY = databases.public_key(Path(ENV["API_KEY"]).read_text()) if ENV.get("API_KEY") else None
HOST, PORT = ENV.get("LISTEN", "0.0.0.0:8080").rsplit(":", 1)
REDIRECT_URI = f"{PUBLIC_URL}/callback"
SESSION_TTL = 12 * 3600
SOURCE_NAME = "lakehouse-sql-editor"   # X-Trino-Source
DEMO_PASSWORD = ENV.get("DEMO_PASSWORD", "")
COOKIE = f"Path=/; HttpOnly; {'Secure; ' if PUBLIC_URL.startswith('https://') else ''}SameSite=Lax"   # http only on localhost
NO_COOKIE = f"sid=; {COOKIE}; Max-Age=0"
FILES = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/app.js": ("app.js", "text/javascript; charset=utf-8"),
    "/icons.js": ("icons.js", "text/javascript; charset=utf-8"),
    "/home.js": ("home.js", "text/javascript; charset=utf-8"),
    "/insight.js": ("insight.js", "text/javascript; charset=utf-8"),
    "/charts.js": ("charts.js", "text/javascript; charset=utf-8"),
    "/analysis.js": ("analysis.js", "text/javascript; charset=utf-8"),
    "/reports.js": ("reports.js", "text/javascript; charset=utf-8"),
    "/catalog.js": ("catalog.js", "text/javascript; charset=utf-8"),
    "/grants.js": ("grants.js", "text/javascript; charset=utf-8"),
    "/search.js": ("search.js", "text/javascript; charset=utf-8"),
    "/tour.js": ("tour.js", "text/javascript; charset=utf-8"),
    "/settings.js": ("settings.js", "text/javascript; charset=utf-8"),
    "/sources.js": ("sources.js", "text/javascript; charset=utf-8"),
    "/schedules.js": ("schedules.js", "text/javascript; charset=utf-8"),
    "/filereader.js": ("filereader.js", "text/javascript; charset=utf-8"),
    "/upload.js": ("upload.js", "text/javascript; charset=utf-8"),
    "/samples.js": ("samples.js", "text/javascript; charset=utf-8"),
    # example files of the demo, written by rail/samples.py
    "/samples/feiertage.csv": ("samples/feiertage.csv", "text/csv; charset=utf-8"),
    "/samples/sommerferien-2026.xlsx": ("samples/sommerferien-2026.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
    "/samples/grossveranstaltungen.json": ("samples/grossveranstaltungen.json", "application/json; charset=utf-8"),
    "/database.js": ("database.js", "text/javascript; charset=utf-8"),
    "/api.js": ("api.js", "text/javascript; charset=utf-8"),
    "/highlight.js": ("highlight.js", "text/javascript; charset=utf-8"),
    "/completion.js": ("completion.js", "text/javascript; charset=utf-8"),
    "/brand/theme.css": ("brand/theme.css", "text/css; charset=utf-8"),
    "/brand/geist-latin.woff2": ("brand/geist-latin.woff2", "font/woff2"),
    "/brand/geist-mono-latin.woff2": ("brand/geist-mono-latin.woff2", "font/woff2"),
    # sign of the lakehouse itself; the icon is the same with a light roof in dark browsers
    "/lakehouse-logo.svg": ("lakehouse-logo.svg", "image/svg+xml"),
    "/lakehouse-logo-stacked.svg": ("lakehouse-logo-stacked.svg", "image/svg+xml"),
    "/lakehouse-icon.svg": ("lakehouse-icon.svg", "image/svg+xml"),
    "/style.css": ("style.css", "text/css; charset=utf-8"),
}

sessions = {}   # sid -> {access, refresh, id_token, expires, refresh_expires, user, groups, created, visit (demo only)}
pending = {}    # state -> (verifier, created)
lock = threading.Lock()


def b64url(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def claims(jwt):
    # Only for display (name, groups). The token comes straight from Keycloak over the back channel;
    # Trino verifies its signature on every query.
    part = jwt.split(".")[1]
    return json.loads(base64.urlsafe_b64decode(part + "=" * (-len(part) % 4)))


def token_request(fields):
    body = urlencode({"client_id": CLIENT_ID, "client_secret": CLIENT_SECRET, **fields}).encode()
    req = Request(f"{INTERNAL}/protocol/openid-connect/token", data=body,
                  headers={"Content-Type": "application/x-www-form-urlencoded"})
    with urlopen(req, timeout=15) as r:
        return json.load(r)


def store(session, tokens):
    now = time.time()
    session.update({
        "access": tokens["access_token"], "refresh": tokens.get("refresh_token", session.get("refresh")),
        "id_token": tokens.get("id_token", session.get("id_token")),
        "expires": now + tokens.get("expires_in", 60),
        "refresh_expires": now + tokens.get("refresh_expires_in", 1800),
    })
    c = claims(tokens["access_token"])
    session["user"] = c.get("preferred_username", "?")
    session["sub"] = c.get("sub")   # owner of saved reports; a name could be given to somebody else later
    session["groups"] = [g.strip("/") for g in c.get("groups", [])]


def access_token(sid):
    """Valid access token of a session (refreshed shortly before expiry), or None."""
    with lock:
        session = sessions.get(sid)
    if not session or time.time() - session["created"] > SESSION_TTL:
        return None
    if session.get("visit") and session["visit"].over():
        end_session(sid)
        return None
    if session["expires"] - time.time() > 30:
        return session["access"]
    if not session.get("refresh") or session["refresh_expires"] < time.time():
        return None
    try:
        store(session, token_request({"grant_type": "refresh_token", "refresh_token": session["refresh"]}))
    except (HTTPError, URLError, ValueError, KeyError):
        return None
    return session["access"]


def lakekeeper_token(token, user):
    """Short-lived token of the same person for Lakekeeper only (audience lakekeeper), by standard token exchange.
    The session token keeps its narrow audience (trino) and is never sent to Lakekeeper."""
    try:
        exchanged = token_request({
            "grant_type": "urn:ietf:params:oauth:grant-type:token-exchange", "subject_token": token,
            "subject_token_type": "urn:ietf:params:oauth:token-type:access_token",
            "requested_token_type": "urn:ietf:params:oauth:token-type:access_token",
            "audience": "lakekeeper", "scope": "lakekeeper"})["access_token"]
        c = claims(exchanged)
    except HTTPError as e:
        print(f"token exchange for Lakekeeper refused: HTTP {e.code}", flush=True)
        raise GrantError(503, "Freigaben nicht verfügbar: Keycloak stellt kein Token für Lakekeeper aus.") from None
    except (URLError, OSError, ValueError, KeyError):
        raise GrantError(502, "Keycloak ist nicht erreichbar.") from None
    audience = c.get("aud") if isinstance(c.get("aud"), list) else [c.get("aud")]
    # Lakekeeper checks signature, issuer and audience itself; this catches a wrong Keycloak setup early.
    if c.get("iss") != ISSUER or audience != ["lakekeeper"] or c.get("preferred_username") != user:
        print("token exchange for Lakekeeper: unexpected issuer, audience or user", flush=True)
        raise GrantError(503, "Freigaben nicht verfügbar: Das Token für Lakekeeper passt nicht zur Anmeldung.")
    return exchanged


def cancel(session, paths):
    def one(path):
        connection = HTTPConnection(TRINO.hostname, TRINO.port or 80, timeout=5)
        try:
            connection.request("DELETE", path, headers={"Authorization": f"Bearer {session['access']}", "X-Forwarded-Proto": "https"})
            connection.getresponse().read()
        except (HTTPException, OSError):
            pass
        finally:
            connection.close()
    if paths:
        with ThreadPoolExecutor(8) as pool:
            list(pool.map(one, paths))


def end_session(sid):
    """Forgets a session. Of a visitor nothing is left: own reports live in the session, Keycloak's session ends, too."""
    with lock:
        session = sessions.pop(sid, None)
    if session and session.get("visit"):
        cancel(session, session["visit"].left(everything=True))
        sign_out(session["refresh"])
    return session


def demo_sign_in():
    return token_request({"grant_type": "password", "username": demo.USER, "password": DEMO_PASSWORD, "scope": "openid profile"})


def sign_out(refresh):
    try:
        body = urlencode({"client_id": CLIENT_ID, "client_secret": CLIENT_SECRET, "refresh_token": refresh}).encode()
        urlopen(Request(f"{INTERNAL}/protocol/openid-connect/logout", data=body), timeout=5).close()
    except (URLError, OSError):   # it runs out there by itself
        pass


def demo_works():
    """What a visitor needs: sign-in, Trino, the rights on the demo data and the data itself. Not counted as a visit."""
    tokens = demo_sign_in()
    try:
        status.Status.newest = reports.Trino(TRINO, tokens["access_token"], "status").rows(status.QUERY)[0][0]
        if not status.Status.newest:
            raise RuntimeError("no demo data")
    finally:
        sign_out(tokens["refresh_token"])


STATUS = status.Status({
    **({"demo": demo_works, "data": status.data_is_current} if DEMO_PASSWORD else {}),   # data after demo, which reads the date
    **({"backup": lambda: status.dump_is_recent(ENV["DUMP_COPY"])} if ENV.get("DUMP_COPY") else {}),
})


def cleanup():
    now = time.time()
    with lock:
        over = [sid for sid, v in sessions.items() if v.get("visit") and v["visit"].over()]
    for sid in over:
        end_session(sid)
    with lock:
        for sid in [s for s, v in sessions.items() if now - v["created"] > SESSION_TTL]:
            del sessions[sid]
        for state in [s for s, v in pending.items() if now - v[1] > 600]:
            del pending[state]


def schedule_text(plan):   # for the audit log
    return " ".join(f"{k}={plan[k]}" for k in ("every", "minute", "hour", "weekday", "day", "paused") if k in plan)


class Handler(BaseHTTPRequestHandler):
    server_version = "lakehouse-sql"
    sys_version = ""

    def log_message(self, fmt, *args):
        if not self.path.startswith("/healthz"):
            super().log_message(fmt, *args)

    def respond(self, status, body=b"", content_type="application/json", headers=None, cache="no-store"):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", cache)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "same-origin")
        self.send_header("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'")
        for key, value in (headers or {}).items():
            self.send_header(key, value)
        self.end_headers()
        self.wfile.write(body)

    def redirect(self, location, cookie=None):
        self.respond(302, headers={"Location": location, **({"Set-Cookie": cookie} if cookie else {})})

    def error(self, status, message):
        self.respond(status, json.dumps({"message": message}).encode())

    def sid(self):
        for part in (self.headers.get("Cookie") or "").split(";"):
            name, _, value = part.strip().partition("=")
            if name == "sid":
                return value
        return None

    # --- login --------------------------------------------------------------------------------
    def login(self):
        cleanup()
        state, verifier = secrets.token_urlsafe(24), secrets.token_urlsafe(48)
        with lock:
            pending[state] = (verifier, time.time())
        query = urlencode({
            "client_id": CLIENT_ID, "response_type": "code", "scope": "openid profile",
            "redirect_uri": REDIRECT_URI, "state": state,
            "code_challenge": b64url(hashlib.sha256(verifier.encode()).digest()), "code_challenge_method": "S256",
        })
        self.redirect(f"{ISSUER}/protocol/openid-connect/auth?{query}")

    def callback(self, query):
        params = {k: v[0] for k, v in parse_qs(query).items()}
        with lock:
            verifier = pending.pop(params.get("state", ""), (None,))[0]
        if not verifier or "code" not in params:
            self.redirect("/login")   # stale or foreign state: start over
            return
        try:
            tokens = token_request({"grant_type": "authorization_code", "code": params["code"],
                                    "redirect_uri": REDIRECT_URI, "code_verifier": verifier})
        except (HTTPError, URLError, ValueError) as e:
            self.error(502, f"Anmeldung bei Keycloak fehlgeschlagen: {e}")
            return
        session = {"created": time.time()}
        store(session, tokens)
        self.enter(session, secrets.token_urlsafe(32), f"; Max-Age={SESSION_TTL}")

    def enter(self, session, sid, lifetime=""):
        with lock:
            sessions[sid] = session
        self.redirect("/", f"sid={sid}; {COOKIE}{lifetime}")

    def visit(self):
        """/demo: first the page with the privacy notice, after the tick (POST) a new session of its own for every visitor.
        Somebody who is signed in keeps that session."""
        if not DEMO_PASSWORD:
            self.notice(404, "Keine Demo", "Dieses Lakehouse hat keinen Demo-Zugang.")
            return
        sid = self.sid()
        if sid and access_token(sid):
            self.redirect("/")
            return
        if self.command == "GET":
            self.respond(200, demo.start_page().encode(), "text/html; charset=utf-8")
            return
        size = self.headers.get("Content-Length", "")
        body = self.rfile.read(int(size)) if size.isdecimal() and int(size) <= 1000 else b""
        if self.headers.get("Origin") != PUBLIC_URL or parse_qs(body.decode(errors="replace")).get("agreed") != ["yes"]:
            self.redirect("/demo")
            return
        cleanup()
        with lock:
            visits = {s: v["visit"] for s, v in sessions.items() if v.get("visit")}
        if len(visits) >= demo.MAX_VISITS:
            longest = demo.replaceable(visits)
            if not longest:
                self.notice(503, "Gerade ist viel los", "Alle Demo-Plätze sind belegt. Bitte in ein paar Minuten noch einmal versuchen.")
                return
            end_session(longest)
        try:
            tokens = demo_sign_in()
        except (HTTPError, URLError, OSError, ValueError) as e:
            print(f"demo sign-in failed: {e}", flush=True)
            self.notice(503, "Demo nicht verfügbar", "Bitte in ein paar Minuten noch einmal versuchen.")
            return
        session = {"created": time.time(), "visit": demo.Visit()}
        store(session, tokens)
        USAGE.count(usage.STARTED, session["visit"])
        self.enter(session, demo.PREFIX + secrets.token_urlsafe(32))   # no Max-Age: the cookie goes with the browser

    def notice(self, status, title, text):
        """A page without the workspace, for visitors of the demo."""
        self.respond(status, demo.notice(title, text, again=status != 404).encode(), "text/html; charset=utf-8",
                     {"Set-Cookie": NO_COOKIE} if status == 200 else None)

    def logout(self):
        sid = self.sid()
        session = end_session(sid) if sid else None
        if sid and sid.startswith(demo.PREFIX):   # was never signed in to Keycloak in this browser
            self.notice(200, "Demo beendet", f"Deine Sitzung mit allen Berichten ist gelöscht.{legal.QUESTIONS}")
            return
        query = {"client_id": CLIENT_ID, "post_logout_redirect_uri": f"{PUBLIC_URL}/"}
        if session and session.get("id_token"):
            query["id_token_hint"] = session["id_token"]
        self.redirect(f"{ISSUER}/protocol/openid-connect/logout?{urlencode(query)}",
                      NO_COOKIE)

    # --- requests -----------------------------------------------------------------------------
    def handle_request(self):
        url = urlsplit(self.path)
        path = url.path
        if path == "/healthz":
            self.respond(200, b'{"status":"ok"}')
            return
        if self.command == "GET" and path == "/status":
            fine, parts = STATUS.read()
            self.respond(200 if fine else 503, json.dumps(parts).encode())
            return
        if self.command == "GET" and path == "/login":
            self.login()
            return
        if self.command == "GET" and path == "/callback":
            self.callback(url.query)
            return
        if self.command in {"GET", "POST"} and path == "/demo":
            self.visit()
            return
        if self.command == "GET" and path == demo.LEGAL:
            self.respond(200, legal.legal_page(bool(DEMO_PASSWORD)).encode(), "text/html; charset=utf-8")
            return
        if self.command == "GET" and path == "/logout":
            self.logout()
            return
        sid = self.sid()
        token = access_token(sid) if sid else None
        if self.command == "GET" and path in FILES:
            if not token and path == "/":
                self.redirect("/demo" if DEMO_PASSWORD and (sid or "").startswith(demo.PREFIX) else "/login")
                return
            name, content_type = FILES[path]
            # only the fonts may be cached, otherwise the text jumps on every visit
            self.respond(200, (ROOT / name).read_bytes(), content_type,
                         cache="max-age=604800" if content_type == "font/woff2" else "no-store")
            return
        if not path.startswith("/api/"):
            self.error(404, "Unbekannter Pfad.")
            return
        # API: session required; the custom header forces a CORS preflight for foreign origins.
        if self.headers.get("X-Editor") != "1" or self.headers.get("Origin") not in {None, PUBLIC_URL}:
            self.error(403, "Nur aus dem SQL-Editor.")
            return
        if not token:
            self.error(401, "Nicht angemeldet.")
            return
        with lock:
            session = sessions.get(sid)
        if not session:   # ended just now: never go on without knowing whether it was a visit
            self.error(401, "Nicht angemeldet.")
            return
        visit = session.get("visit")
        if visit:
            visit.touch()
        if self.command == "GET" and path == "/api/me":
            s = session
            admin = not visit and databases.ADMINS in s["groups"]   # whether to ask and offer; Lakekeeper decides
            added, plans = [], {}
            for key, kind in ((SOURCE_KEY, databases.Databases), (API_KEY, apis.Apis)) if admin else ():
                try:
                    added += kind(self.lakekeeper(token, s["user"]), ()).sources() if key else []
                except (GrantError, ReportError) as e:   # the workspace works without them
                    print(f"connected sources: {e.message}", flush=True)
            for source in SOURCES if admin else ():   # others read it from the loaded table
                if source.get("schedule"):
                    try:
                        plans[source["name"]] = {"schedule": databases.configured_plan(self.lakekeeper(token, s["user"]), source)}
                    except (GrantError, ReportError) as e:
                        print(f"schedule: {e.message}", flush=True)
            # For display and as import target, only for the groups of a source; access itself is decided in Trino.
            sources = [{**{k: source.get(k) for k in ("name", "title", "kind", "description", "publisher", "license", "link", "groups", "loads", "period", "internal", "importSchema", "copyGroups", "added", "schedule", "lastRun")}, **plans.get(source["name"], {})}
                       for source in [*SOURCES, *added] if set(source["groups"]) & set(s["groups"])]
            self.respond(200, json.dumps({"user": s["user"], "groups": s["groups"], "sources": sources,
                                          "databaseTypes": [{"id": k, "title": t["title"], "port": t["port"], "database": t["database"]} for k, t in databases.TYPES.items()]
                                          if admin and SOURCE_KEY else [], "sourceKey": SOURCE_KEY if admin else None, "apiKey": API_KEY if admin else None,
                                          "components": demo.components(COMPONENTS) if visit else components.visible(COMPONENTS, s["groups"]),
                                          "demo": {**visit.about(), "contact": legal.CONTACT} if visit else None}).encode())
            return
        if path == "/api/usage":
            if self.command == "POST" and visit:
                try:
                    step = reports.only(self.json_body(200, ReportError), ("step",))["step"]
                except ReportError as e:
                    self.error(e.status, e.message)
                    return
                if isinstance(step, str) and step in usage.FROM_BROWSER:
                    USAGE.count(step, visit)
                self.respond(200, b"{}")
            elif self.command == "GET" and not visit and databases.ADMINS in session["groups"] and DEMO_PASSWORD and USAGE.path:
                self.respond(200, json.dumps(USAGE.summary()).encode())
            else:
                self.error(404, "Unbekannter Pfad.")
            return
        if path == "/api/grants" and self.command in {"GET", "POST"}:
            user = session["user"]
            if visit and self.command == "POST":
                self.error(403, demo.NOT_HERE)
                return
            try:
                result = self.grants(url.query, token, user) if self.command == "GET" else self.change_grant(token, user)
                self.respond(200, json.dumps(result).encode())
            except GrantError as e:
                self.error(e.status, e.message)
            return
        connected = path.split("/")[2]
        if connected in {"databases", "apis"}:
            if visit:
                self.error(403, demo.NOT_HERE)
                return
            try:
                self.respond(200, json.dumps(self.connected(connected, path[len(f"/api/{connected}/"):], token, session["user"])).encode())
            except (ReportError, GrantError) as e:
                self.error(e.status, e.message)
            return
        if connected == "sources":
            if visit:
                self.error(403, demo.NOT_HERE)
                return
            try:
                self.respond(200, json.dumps(self.load_source(path[len("/api/sources/"):], token, session["user"])).encode())
            except (ReportError, GrantError) as e:
                self.error(e.status, e.message)
            return
        if path == "/api/reports" or path.startswith("/api/reports/"):
            owner, user = session.get("sub"), session["user"]
            try:
                self.respond(200, json.dumps(self.reports(path[len("/api/reports/"):], token, owner, user, visit)).encode())
            except ReportError as e:
                self.error(e.status, e.message)
            return
        self.proxy(path[len("/api/trino"):] if path.startswith("/api/trino/") else "", url.query, token, visit)

    # --- databases and APIs connected in the browser (databases.py, apis.py) ----------------------------
    def connected(self, kind, name, token, user):
        if not (SOURCE_KEY if kind == "databases" else API_KEY):
            raise ReportError(503, "Das Verbinden ist hier nicht eingerichtet.")
        if self.command != "GET" and self.headers.get("Origin") != PUBLIC_URL:
            raise ReportError(403, "Nur aus dem Workspace.")
        lakekeeper = self.lakekeeper(token, user)
        if not lakekeeper.may_add_schemas():   # clearer than an empty list; Lakekeeper refuses every step anyway
            raise ReportError(403, "Quellen verbinden dürfen nur Personen, die im Lakehouse Schemas anlegen dürfen.")
        added = (databases.Databases if kind == "databases" else apis.Apis)(lakekeeper, (source["name"] for source in SOURCES))
        name, _, part = name.partition("/")
        roles = {role: title for role, title in GRANT_ROLES.items() if role not in READ_ONLY_ROLES}   # never the anonymous visitors
        if self.command == "GET":
            return {**added.get(name), "roles": roles} if name else {kind: added.all()}
        body = self.json_body(65536, ReportError) if self.command == "POST" else None
        change = "remove" if self.command == "DELETE" else part if part in {"release", "refresh", "load", "times"} or (part == "schedule" and kind == "databases") else "replace" if name else "add"
        subject = name or (body.get("name") if isinstance(body, dict) else None)
        entry = {"user": user, "action": f"{kind[:-1]} {change}", "object": str(subject)[:60]}
        try:
            if change == "remove":
                added.remove(name)
                result = {}
            elif change == "release":
                result = added.release(name, body, list(roles))
                entry.update({"groups": result["groups"], "tables": len(result["tables"])} if kind == "databases" else {"columns": len(result["choice"]["columns"])})
            elif change == "schedule":
                result = added.schedule(name, body)
                entry["tables"] = len(result["plan"]["tables"]) if result["plan"] else 0
            elif change == "times":
                result = added.times(name, body)
                entry["schedule"] = schedule_text(databases.schedule_of(result["plan"] if kind == "databases" else result["choice"]))
            elif change in {"refresh", "load"}:
                result = getattr(added, change)(name)
            else:
                result = added.replace(name, body) if name else added.add(body)
                entry["address"] = f"{result['host']}:{result['port']}" if kind == "databases" else urlsplit(result["url"]).hostname   # the rest may hold a key
        except (ReportError, GrantError) as e:
            audit(**entry, result="refused", status=e.status)
            raise
        audit(**entry, result="changed")
        return result

    def load_source(self, path, token, user):
        """POST /api/sources/<name>/load or /times: load now or change the schedule, for a source of sources.json that has one."""
        name, _, part = path.partition("/")
        source = next((s for s in SOURCES if s["name"] == name and s.get("schedule")), None)
        if self.command != "POST" or part not in {"load", "times"} or not source:
            raise ReportError(404, "Unbekannter Pfad.")
        if self.headers.get("Origin") != PUBLIC_URL:
            raise ReportError(403, "Nur aus dem Workspace.")
        body = self.json_body(1024, ReportError)
        lakekeeper, entry = self.lakekeeper(token, user), {"user": user, "action": f"source {part}", "object": name}
        try:
            if not lakekeeper.may_add_schemas():
                raise ReportError(403, "Das dürfen nur Admins.")
            result = databases.tell_configured(lakekeeper, source, body if part == "times" else None)
            if part == "times":
                entry["schedule"] = schedule_text(result)
        except (ReportError, GrantError) as e:
            audit(**entry, result="refused", status=e.status)
            raise
        audit(**entry, result="changed")
        return result

    # --- reports and registered dashboards (reports.py) ---------------------------------------------
    def reports(self, key, token, owner, user, visit=None):
        if not owner:
            raise ReportError(503, "Berichte nicht verfügbar: Das Token enthält keine Nutzer-ID.")
        source = f"visit-{visit.id}" if visit else SOURCE_NAME
        trino = reports.Trino(TRINO, token, source)
        saved = visit.reports if visit else STORE
        if self.command == "GET":
            return self.report(self.find(key, owner, saved), trino, owner) if key else self.library(trino, owner, saved)
        # Stricter than reading, like changing a grant: only from the workspace itself.
        if self.headers.get("Origin") != PUBLIC_URL:
            raise ReportError(403, "Nur aus dem Workspace.")
        if self.command == "DELETE":
            saved.delete(key, owner)
            return {}
        body = self.json_body(reports.MAX_BODY, ReportError)
        if key == "data":
            return self.report_data(body, trino, owner, saved)
        reports.only(body, ("kind", "title", "description", "shared", "body"))
        if not isinstance(body["shared"], bool):
            raise ReportError(400, "Ungültige Anfrage.")
        value = {"kind": body["kind"], "shared": body["shared"], "title": reports.text(body["title"], 120, "Titel"),
                 "description": reports.text(body["description"], 500, "Beschreibung", empty=True)}
        if body["kind"] == "report":
            value["body"] = reports.definition(body["body"], report_catalogs(body["body"]))
            for sql in reports.access_sql(value["body"]):
                trino.rows(sql)
        elif body["kind"] == "superset":
            if not SUPERSET:
                raise ReportError(503, "Superset ist nicht eingerichtet.")
            dashboard = reports.only(body["body"], ("dashboard",))["dashboard"]
            if not isinstance(dashboard, str) or not reports.DASHBOARD_ID.fullmatch(dashboard):
                raise ReportError(400, "Dashboard-ID: nur Buchstaben, Ziffern, - und _, keine Adresse.")
            value["body"] = {"dashboard": dashboard}
        else:
            raise ReportError(400, "Ungültige Anfrage.")
        result = {"id": saved.save(owner, user, value, key or None)}
        if visit:
            USAGE.count(usage.REPORT, visit)
        return result

    @staticmethod
    def find(key, owner, saved):
        if key in BUILTIN:
            return {"kind": "report", "shared": True, "author": "", "owner": None, **BUILTIN[key]}
        for i, report in enumerate(REPORTS):
            if key == f"config-{i}":
                return {"id": key, "kind": "superset", "shared": True, "author": "", "owner": None,
                        "title": report["title"], "description": report.get("description", ""), "body": {}, "url": report["url"]}
        return saved.get(key, owner)

    @staticmethod
    def may_read(report, trino):
        try:
            for sql in reports.access_sql(report["body"]):
                trino.rows(sql)
            return True
        except ReportError as e:
            if e.status in {403, 422}:   # no rights, or a column is gone
                return False
            raise

    def report(self, found, trino, owner, details=True):
        """What this person may know about an entry. Without access to the data, others learn nothing about it and the
        owner only title and description (a saved filter value is data, too)."""
        mine = found["owner"] == owner
        result = {**{k: found[k] for k in ("id", "kind", "title", "description", "shared", "author")}, "mine": mine,
                  "builtin": found["owner"] is None}
        if found["kind"] == "superset":
            dashboard = found["body"].get("dashboard")
            return {**result, "access": None, "dashboard": dashboard,
                    "url": found.get("url") or (f"{SUPERSET}/superset/dashboard/{dashboard}/" if SUPERSET else None)}
        access = self.may_read(found, trino)
        if not access and not mine:
            raise ReportError(404, reports.NOT_FOUND)
        return {**result, "access": access, **({"body": found["body"]} if access and details else {})}

    def library(self, trino, owner, saved):
        dashboards = [f"config-{i}" for i in range(len(REPORTS))] if saved is STORE else []   # demo cannot open Superset
        entries = [self.find(key, owner, saved) for key in (*BUILTIN, *dashboards)] + saved.visible(owner)

        def show(found):
            try:
                return self.report(found, trino, owner, details=False)
            except ReportError as e:
                if e.status == 404:
                    return None
                raise
        with ThreadPoolExecutor(8) as pool:   # asks Trino for every report, on purpose without a cache
            return {"entries": [e for e in pool.map(show, entries) if e], "writable": bool(saved.path)}

    def report_data(self, body, trino, owner, saved):
        """Rows of one widget or the values of one filter, for a saved report (id) or a preview (definition)."""
        reports.only(body, ("part", "index", "selected"), ("id", "definition"))
        if ("id" in body) == ("definition" in body) or not isinstance(body["selected"], dict):
            raise ReportError(400, "Ungültige Anfrage.")
        if "id" in body:
            found = self.find(body["id"], owner, saved)
            if found["kind"] != "report":
                raise ReportError(400, "Ungültige Anfrage.")
            if found["owner"] != owner and not self.may_read(found, trino):
                raise ReportError(404, reports.NOT_FOUND)
            report = found["body"]
        else:
            report = reports.definition(body["definition"], report_catalogs(body["definition"]))
        names = {f["column"] for f in report["filters"]}
        if not all(k in names and isinstance(v, str) and len(v) <= 500 for k, v in body["selected"].items()):
            raise ReportError(400, "Ungültiger Filter.")
        parts = {"widget": report["widgets"], "filter": report["filters"]}.get(body["part"], [])
        if type(body["index"]) is not int or not 0 <= body["index"] < len(parts):
            raise ReportError(400, "Ungültige Anfrage.")
        part = parts[body["index"]]
        rows = trino.rows(reports.widget_sql(report, part, body["selected"]) if body["part"] == "widget"
                          else reports.filter_sql(report, part["column"]))
        return {"rows": rows[:reports.MAX_ROWS], "cut": len(rows) > reports.MAX_ROWS}

    def json_body(self, limit, failure):
        size = self.headers.get("Content-Length", "")
        if self.headers.get("Content-Type") != "application/json":
            raise failure(403, "Nur aus dem Workspace.")
        if not size.isdecimal() or int(size) > limit:
            raise failure(413, "Anfrage zu groß.")
        try:
            return json.loads(self.rfile.read(int(size)))
        except ValueError:
            raise failure(400, "Ungültige Anfrage.") from None

    # --- grants of one schema, table or view (grants.py) -----------------------------------------
    @staticmethod
    def fields(values, *names):
        """Exactly these fields, each a plain non-empty string."""
        if not isinstance(values, dict) or set(values) != set(names) or not all(
                isinstance(v, str) and 0 < len(v) <= 255 and v.isprintable() for v in values.values()):
            raise GrantError(400, "Ungültige Anfrage.")
        return [values[name] for name in names]

    def object_fields(self, values, *more):
        """catalog, schema and table (None for the schema itself), then the other fields."""
        if isinstance(values, dict) and "table" not in values:
            catalog, schema, *rest = self.fields(values, "catalog", "schema", *more)
            return [catalog, schema, None, *rest]
        return self.fields(values, "catalog", "schema", "table", *more)

    @staticmethod
    def lakekeeper(token, user):
        if not LAKEKEEPER:
            raise GrantError(503, "Freigaben nicht verfügbar: Lakekeeper ist nicht eingerichtet.")
        return Lakekeeper(LAKEKEEPER, lakekeeper_token(token, user), WAREHOUSE, GRANT_ROLES, SHARED_SCHEMAS)

    def grants(self, query, token, user):
        pairs = parse_qsl(query, keep_blank_values=True)
        values = dict(pairs)
        if len(pairs) != len(values):
            raise GrantError(400, "Ungültige Anfrage.")
        catalog, schema, table = self.object_fields(values)
        if catalog == ICEBERG:
            result = self.lakekeeper(token, user).show(schema, table)
            return {**result, "protected": schema.startswith(PROTECTED_PREFIX)}
        if table is None:   # sources are released table by table
            raise GrantError(404, NOT_AVAILABLE)
        databases_known = DATABASES
        if SOURCE_KEY and NAME.fullmatch(catalog) and catalog not in RESERVED | {source["name"] for source in DATABASES}:
            # Connected in the browser: the choice is in Lakekeeper, only admins may see it.
            if not self.visible(catalog, schema, table, token):
                raise GrantError(404, NOT_AVAILABLE)
            try:
                databases_known = [{**databases.Databases(self.lakekeeper(token, user), ()).get(catalog), "name": catalog}]
            except (ReportError, GrantError) as e:
                if e.status not in {403, 404}:
                    raise GrantError(e.status, e.message) from None
                return {"kind": "table", "readable": False}
        groups = source_grants(databases_known, catalog, schema, table)
        # sources.json alone is no proof that this person may see the table: ask Trino as them.
        if not self.visible(catalog, schema, table, token):
            raise GrantError(404, NOT_AVAILABLE)
        return {"kind": "source", "groups": groups}

    def visible(self, catalog, schema, table, token):
        text = lambda value: "'" + value.replace("'", "''") + "'"
        sql = (f'SELECT 1 FROM "{catalog}".information_schema.tables '   # catalog: a name from sources.json
               f"WHERE table_schema = {text(schema)} AND table_name = {text(table)}")
        try:
            return bool(reports.Trino(TRINO, token).rows(sql))
        except ReportError as e:
            if e.status in {403, 422}:
                return False
            raise GrantError(502, "Trino ist nicht erreichbar.") from None

    def change_grant(self, token, user):
        # Stricter than reading: browsers always send Origin with POST, so a missing one is refused as well.
        if self.headers.get("Origin") != PUBLIC_URL:
            raise GrantError(403, "Nur aus dem Workspace.")
        body = self.json_body(4096, GrantError)
        catalog, schema, table, uid, role, right, action = self.object_fields(body, "id", "role", "privilege", "action")
        if catalog != ICEBERG or action not in {"grant", "revoke"}:
            raise GrantError(400, "Ungültige Anfrage.")
        entry = {"user": user, "action": action, "privilege": right, "role": role,
                 "object": ".".join(filter(None, (catalog, schema, table))), "id": uid}
        try:
            changed = self.lakekeeper(token, user).change(schema, table, uid, role, right, action)
        except GrantError as e:
            audit(**entry, result="refused", status=e.status)
            raise
        audit(**entry, result="changed" if changed else "unchanged")
        return {"changed": changed}

    def proxy(self, upstream_path, query, token, visit=None):
        valid = (self.command == "POST" and upstream_path == "/v1/statement") or (
            self.command in {"GET", "DELETE"} and upstream_path.startswith("/v1/statement/"))
        if not valid:
            self.error(404, "Unbekannter Endpunkt.")
            return
        size = int(self.headers.get("Content-Length", "0") or 0)
        if not 0 <= size <= 1024 * 1024:
            self.error(413, "SQL darf höchstens 1 MiB groß sein.")
            return
        body = self.rfile.read(size) if self.command == "POST" else None
        if visit and body is not None:
            reason = demo.refused(body.decode(errors="replace"), self.headers.get("X-Trino-Catalog", ""), self.headers.get("X-Trino-Schema", ""))
            if reason:
                self.error(403, reason)
                return
        headers = {
            "Content-Type": "text/plain; charset=utf-8",
            "Authorization": f"Bearer {token}",
            # TLS ends at the ingress; Trino only accepts credentials over (forwarded) HTTPS.
            "X-Forwarded-Proto": "https",
            # The places in Trino are shared fairly between visitors by this name (deploy/values/trino.yaml).
            "X-Trino-Source": f"visit-{visit.id}" if visit else SOURCE_NAME,
        }
        for key in ("X-Trino-Catalog", "X-Trino-Schema"):
            if self.headers.get(key):
                headers[key] = self.headers[key]
        target = upstream_path + (f"?{query}" if query else "")
        connection = HTTPConnection(TRINO.hostname, TRINO.port or 80, timeout=60)
        try:
            connection.request(self.command, target, body=body, headers=headers)
            response = connection.getresponse()
            payload = response.read()
            if response.status >= 400:
                text = payload.decode(errors="replace").strip() or f"HTTP {response.status}"
                self.error(response.status, text[:2000])
                return
            if payload:
                result = json.loads(payload)
                if visit:
                    visit.follow(upstream_path, urlsplit(result["nextUri"]).path if result.get("nextUri") else None)
                if result.get("nextUri"):
                    nxt = urlsplit(result["nextUri"])
                    result["nextUri"] = "/api/trino" + nxt.path + (f"?{nxt.query}" if nxt.query else "")
                result.pop("infoUri", None)
                payload = json.dumps(result).encode()
            context = {k: response.headers[k] for k in ("X-Trino-Set-Catalog", "X-Trino-Set-Schema")
                       if k in response.headers}
            self.respond(response.status, payload, headers=context)
        except (HTTPException, TimeoutError, ConnectionError, OSError):
            self.error(502, "Trino ist nicht erreichbar.")
        except ValueError:
            self.error(502, "Ungültige Antwort von Trino.")
        finally:
            connection.close()

    do_GET = handle_request
    do_POST = handle_request
    do_DELETE = handle_request


def report_catalogs(body):
    """Catalogs a report may use: the known ones, and a database connected in the browser. Whether this person may read it, and
    whether it exists, Trino says before anything is saved or shown."""
    source = body.get("source") if isinstance(body, dict) else None
    catalog = source.get("catalog") if isinstance(source, dict) else source[0] if isinstance(source, list) and source else None
    return REPORT_CATALOGS | ({catalog} if SOURCE_KEY and isinstance(catalog, str) and NAME.fullmatch(catalog) and catalog not in RESERVED else set())


if __name__ == "__main__":
    server = ThreadingHTTPServer((HOST, int(PORT)), Handler)
    print(f"SQL-Editor auf {HOST}:{PORT} → Trino {TRINO.geturl()}, Login {ISSUER}", flush=True)
    if DEMO_PASSWORD:   # visits end on time, also when nobody signs in afterwards
        def sweep():
            while True:
                time.sleep(5)
                try:
                    cleanup()
                    with lock:
                        visits = [v for v in sessions.values() if v.get("visit")]
                    for session in visits:
                        cancel(session, session["visit"].left())
                except Exception as e:
                    print(f"cleanup: {e}", flush=True)
        threading.Thread(target=sweep, daemon=True).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
