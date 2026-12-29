"""Shared by the helpers in the cluster, source_agent.py (databases), api_loader.py (APIs) and table_loader.py (imports of database
tables): they read what admins described in the workspace from Lakekeeper, work in Trino and write an answer back. Standard library and openssl.
"""
import base64
import datetime
import json
import os
import subprocess
import time
import urllib.error
import urllib.parse
import urllib.request
from zoneinfo import ZoneInfo

LK = os.environ.get("LAKEKEEPER_URL", "http://lakekeeper:8181").rstrip("/")
TOKEN_ENDPOINT = os.environ.get("TOKEN_ENDPOINT", "http://keycloak:8080/realms/lakehouse/protocol/openid-connect/token")
WAREHOUSE = os.environ.get("WAREHOUSE", "lakehouse")
ZONE = ZoneInfo("Europe/Berlin")
RETRIES, RETRY_AFTER = 3, 15 * 60
SEPARATOR = "\x1f"   # between the levels of a namespace in the Iceberg REST protocol


class Refused(Exception):
    """The description or the other side is at fault, the text is for the person. Anything else (Trino, Lakekeeper away) is tried again."""


class Nothing(Exception):
    pass


class Account:
    """Token of a service account, renewed in time."""

    def __init__(self, client_id, secret):
        self.form = urllib.parse.urlencode({"grant_type": "client_credentials", "client_id": client_id, "client_secret": secret, "scope": "profile"}).encode()
        self.value, self.until = None, 0

    def token(self):
        if time.monotonic() > self.until:
            with urllib.request.urlopen(TOKEN_ENDPOINT, self.form, timeout=10) as r:
                answer = json.load(r)
            self.value, self.until = answer["access_token"], time.monotonic() + answer["expires_in"] / 2
        return self.value


class Descriptions:
    """The namespaces below `parent` with their properties: one per connection or API."""

    def __init__(self, account, parent, key, restricted=False):
        """restricted: the account only sees `parent` once an admin has described something, so 403 means nothing is there.
        For any other account 403 is a fault, and taking it for `nothing` would remove every connection."""
        self.account, self.parent, self.key, self.prefix = account, parent, key, None
        self.nothing, self.restricted = (403, 404) if restricted else (404,), restricted

    def call(self, method, path, body=None, ok=(200, 204)):
        request = urllib.request.Request(LK + path, method=method, data=None if body is None else json.dumps(body).encode(),
                                         headers={"Authorization": f"Bearer {self.account.token()}", "Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(request, timeout=15) as r:
                raw = r.read()
                return r.status, json.loads(raw) if raw else {}
        except urllib.error.HTTPError as e:
            if e.code in ok:
                return e.code, {}
            raise

    def path(self, *levels):
        if not self.prefix:
            status, config = self.call("GET", f"/catalog/v1/config?warehouse={urllib.parse.quote(WAREHOUSE)}", ok=(200, *self.nothing) if self.restricted else (200,))
            if status != 200:
                raise Nothing
            self.prefix = config.get("overrides", {}).get("prefix") or config["defaults"]["prefix"]
        base = f"/catalog/v1/{self.prefix}/namespaces"
        return f"{base}/{urllib.parse.quote(SEPARATOR.join(levels), safe='')}" if levels else base

    def all(self):
        """{name: properties} of everything that has the property `key`."""
        try:
            self.path()
        except Nothing:   # without any right the account does not even see the warehouse
            return {}
        names, page = [], ""
        while True:
            status, answer = self.call("GET", f"{self.path()}?{urllib.parse.urlencode({'parent': self.parent, 'pageSize': 100, 'pageToken': page})}", ok=(200, *self.nothing))
            if status != 200:
                return {}
            names += [levels[-1] for levels in answer["namespaces"]]
            page = answer.get("next-page-token") or ""
            if not page:
                break
        found = {}
        for name in names:
            status, answer = self.call("GET", self.path(self.parent, name), ok=(200, 404))
            if status == 200 and self.key in answer["properties"]:
                found[name] = answer["properties"]
        return found

    def write(self, name, **values):
        updates = {key: json.dumps(value, ensure_ascii=False) for key, value in values.items()}
        self.call("POST", self.path(self.parent, name) + "/properties", {"updates": updates}, ok=(200, 404))   # 404: removed meanwhile


class Trino:
    def __init__(self, url, source, authorization):
        self.url, self.source, self.authorization = url.rstrip("/"), source, authorization   # authorization: function

    def rows(self, sql, seconds=90):
        headers = {"Authorization": self.authorization(), "X-Forwarded-Proto": "https", "X-Trino-Source": self.source}
        found, request, end = [], urllib.request.Request(f"{self.url}/v1/statement", sql.encode(), headers), time.monotonic() + seconds
        while True:
            with urllib.request.urlopen(request, timeout=60) as r:
                page = json.load(r)
            if page.get("error"):
                raise Refused(page["error"].get("message", "Fehler"))
            found += page.get("data") or []
            if not page.get("nextUri"):
                return found
            following = urllib.parse.urlsplit(page["nextUri"])
            request = urllib.request.Request(f"{self.url}{following.path}" + (f"?{following.query}" if following.query else ""), headers=headers)
            if time.monotonic() > end:
                request.method = "DELETE"
                urllib.request.urlopen(request, timeout=10).close()
                raise Refused("Trino hat zu lange gebraucht.")


def slot(choice, now):
    """The latest moment up to now at which something with this schedule was to be loaded."""
    at = now.astimezone(ZONE).replace(minute=choice.get("minute", 0), second=0, microsecond=0)
    if choice["every"] == "hour":
        return at if at <= now else at - datetime.timedelta(hours=1)
    at = at.replace(hour=choice["hour"])
    if choice["every"] == "month":
        at = at.replace(day=choice.get("day", 1))
        return at if at <= now else (at.replace(day=1) - datetime.timedelta(days=1)).replace(day=at.day)
    if choice["every"] == "week":
        at -= datetime.timedelta(days=(at.isoweekday() - choice["weekday"]) % 7)
    return at if at <= now else at - datetime.timedelta(days=1 if choice["every"] == "day" else 7)


def due(choice, runs, now):
    if choice.get("paused"):
        return False
    if not runs:
        return True
    if choice.get("since") and slot(choice, now) < datetime.datetime.fromisoformat(choice["since"]):
        return False
    when = lambda run: datetime.datetime.fromisoformat(run["at"])
    since = [run for run in runs if when(run) >= slot(choice, now)]
    if not since:
        return True
    failed = [run for run in since if not run["ok"]]
    return len(failed) == len(since) < RETRIES and (now - when(runs[0])).total_seconds() >= RETRY_AFTER


def basic(user, password):
    return "Basic " + base64.b64encode(f"{user}:{password}".encode()).decode()


def quoted(name):
    return '"' + name.replace('"', '""') + '"'


def literal(value):
    return "'" + value.replace("'", "''") + "'"


def decrypt(value, label, key_file):
    """What the browser encrypted (database.js). It only opens with the label it was made for."""
    try:
        raw = base64.b64decode(value, validate=True)
    except ValueError:
        raw = b""
    result = subprocess.run(["openssl", "pkeyutl", "-decrypt", "-inkey", key_file, "-pkeyopt", "rsa_padding_mode:oaep", "-pkeyopt", "rsa_oaep_md:sha256",
                             "-pkeyopt", f"rsa_oaep_label:{label.encode().hex()}"], input=raw, capture_output=True, timeout=20)
    if result.returncode:
        raise Refused("Das Gespeicherte passt nicht zu dieser Adresse. Bitte Passwort oder Schlüssel neu eingeben.")
    return result.stdout.decode()


def forever(step, pause):
    """Runs step again and again. Says once a minute why it cannot."""
    failed = 0
    while True:
        try:
            step()
            failed = 0
        except Exception as e:   # Trino, Lakekeeper or Keycloak starting
            if failed % max(1, 60 // pause) == 0:
                print(f"waiting: {type(e).__name__}: {str(e)[:200]}", flush=True)
            failed += 1
        time.sleep(pause)
