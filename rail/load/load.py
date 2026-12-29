"""Loads the open data of the demo: always the last twelve months the rail archive has completely.

  load.py               everything again (Job `rail-weather-load`, rail/run.sh), or only `weather` or `rail`
  load.py prepare       only creates the empty rail table
  load.py update        only what is new (scripts/demo_loader.py, ../update.sh): nothing to do -> exit code 3
  load.py finished      after `update` and dbt. Until then the next `update` lets dbt run again

  weather  Deutscher Wetterdienst, hourly station data  -> PostgreSQL `opendata`, schema dwd (connected source wetter)
  rail     Deutsche Bahn timetables, archived by piebro/deutsche-bahn-data -> Iceberg table lakehouse.rohdaten.bahn_halte
  ops      which file was loaded, with checksum         -> PostgreSQL `opendata`, schema betrieb (protected source ladeprotokoll)

Both data sets are CC BY 4.0. The archive adds a month in the first days of the next one. All files of a run come from one revision
of the archive, which the load log names; a month is replaced as a whole, and only if it looks complete (check). The Iceberg part signs in as the service account Trino itself uses for the catalog.
"""
import csv
import hashlib
import io
import json
import os
import platform
import statistics
import sys
import time
import urllib.parse
import urllib.request
import uuid
import warnings
import zipfile
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
ARCHIVE = "piebro/deutsche-bahn-data"
DWD = "https://opendata.dwd.de/climate_environment/CDC/observations_germany/climate/hourly"
MONTHS = 12
NOTHING_NEW = 3   # exit code
TABLE = "rohdaten.bahn_halte"
STATIONS = 100
COMMENT = "Zughalte an 100 Fernbahnhöfen, {}. Daten: Deutsche Bahn, CC BY 4.0, archiviert von piebro/deutsche-bahn-data, Auswahl"
GERMAN = ("Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember")
# file code -> folder, columns of the file -> columns of dwd.messwerte
WEATHER = {
    "TU": ("air_temperature", {"TT_TU": "temperatur_c", "RF_TU": "luftfeuchte_prozent"}),
    "RR": ("precipitation", {"R1": "niederschlag_mm", "WRTR": "niederschlagsform"}),
    "FX": ("extreme_wind", {"FX_911": "windboe_ms"}),
}
VALUES = [c for _, columns in WEATHER.values() for c in columns.values()]
# column -> (column of the archive, Iceberg type, description shown in the catalog)
RAIL_COLUMNS = {
    "halt_id": ("id", "string", "Eindeutige Kennung des Halts"),
    "eva_nummer": ("eva", "string", "Bahnhofsnummer (EVA), große Bahnhöfe haben mehrere"),
    "bahnhof": ("station_name", "string", "Name des Bahnhofs"),
    "zuggattung": ("train_type", "string", "Zuggattung, z. B. ICE, RE, S"),
    "zugnummer": ("train_number", "string", "Zugnummer"),
    "linie": ("line_number", "string", "Linie, z. B. 1 bei S1"),
    "ziel": ("final_destination_station", "string", "Ziel des Zuges"),
    "fahrt_id": ("train_line_ride_id", "string", "Kennung der Fahrt, verbindet die Halte eines Zuges"),
    "position_auf_fahrt": ("train_line_station_num", "int", "Position des Halts auf der Fahrt"),
    "zeit": ("time", "timestamp", "Tatsächliche Abfahrt, am Ziel Ankunft (deutsche Zeit)"),
    "ankunft_geplant": ("arrival_planned_time", "timestamp", "Geplante Ankunft"),
    "ankunft_tatsaechlich": ("arrival_change_time", "timestamp", "Tatsächliche Ankunft"),
    "abfahrt_geplant": ("departure_planned_time", "timestamp", "Geplante Abfahrt"),
    "abfahrt_tatsaechlich": ("departure_change_time", "timestamp", "Tatsächliche Abfahrt"),
    "verspaetung_min": ("delay_in_min", "int", "Verspätung in Minuten"),
    "ankunft_faellt_aus": ("arrival_is_canceled", "boolean", "Ankunft fällt aus"),
    "abfahrt_faellt_aus": ("departure_is_canceled", "boolean", "Abfahrt fällt aus"),
    "ist_zusatzhalt": ("is_additional_stop", "boolean", "Zusätzlicher Halt"),
    "ist_ersatzzug": ("is_replacement_train", "boolean", "Ersatzzug"),
}


def say(text):
    print(f"{datetime.now():%H:%M:%S} {text}", flush=True)


def report(name, text):
    """For scripts/demo_loader.py, which shows it on the page of the source."""
    if folder := os.environ.get("REPORT"):
        Path(folder, name).write_text(text)


def refuse(text):
    """Ends the run. Visitors of the demo read the text too: German, nothing internal."""
    report("note", text)
    raise SystemExit(text)


def month_name(day):
    return f"{GERMAN[day.month - 1]} {day.year}"


def period(archive):
    first, last = archive.first, later(archive.last, -1)
    return f"{month_name(first)} bis {month_name(last)}"


def download(url, target=None):
    """Content (or path, for big files), checksum and size. Three attempts, the servers sometimes drop a connection."""
    for attempt in range(1, 4):
        try:
            digest, size = hashlib.sha256(), 0
            sink = open(target, "wb") if target else io.BytesIO()
            with sink, urllib.request.urlopen(url, timeout=120) as r:
                while chunk := r.read(1 << 20):
                    digest.update(chunk)
                    size += len(chunk)
                    sink.write(chunk)
                expected = r.headers.get("Content-Length")
                if expected and int(expected) != size:
                    raise OSError(f"{size} of {expected} bytes")
                return (target or sink.getvalue()), digest.hexdigest(), size
        except OSError as error:
            if attempt == 3:
                say(f"{url}: {error}")
                refuse(f"{urllib.parse.urlsplit(url).hostname} hat nicht geantwortet.")
            time.sleep(5 * attempt)


def later(day, months):
    """First day of the month so many months later (or earlier)."""
    number = day.year * 12 + day.month - 1 + months
    return date(number // 12, number % 12 + 1, 1)


class Archive:
    """The rail archive at its newest revision, and the period it covers: `last` is excluded."""

    def __init__(self):
        info = json.loads(download(f"https://huggingface.co/api/datasets/{ARCHIVE}")[0])
        self.revision = info["sha"]
        found = {f["rfilename"] for f in info["siblings"] if f["rfilename"].startswith("monthly_processed_data/")}
        month = date.today().replace(day=1)
        while self.file(later(month, -1)) not in found:   # the month before may not be there yet
            month = later(month, -1)
            if month.year < 2026:
                refuse("Im Archiv der Bahndaten fehlen die Monatsdateien.")
        self.first, self.last = later(month, -MONTHS), month
        missing = [month_name(start) for start, _ in self.months() if self.file(start) not in found]
        if missing:
            refuse(f"Im Archiv der Bahndaten fehlt {', '.join(missing)}.")

    @staticmethod
    def file(start):
        return f"monthly_processed_data/data-{start:%Y-%m}.parquet"

    def url(self, start):
        return f"https://huggingface.co/datasets/{ARCHIVE}/resolve/{self.revision}/{self.file(start)}"

    def months(self):
        return [(later(self.first, i), later(self.first, i + 1)) for i in range(MONTHS)]


def log_file(cursor, run, source, url, checksum, size, rows, details):
    cursor.execute("INSERT INTO betrieb.geladene_dateien (datei_id, lauf_id, quelle, adresse, pruefsumme_sha256, bytes, zeilen, angaben) VALUES (%s,%s,%s,%s,%s,%s,%s,%s)",
                   (uuid.uuid4(), run, source, url, checksum, size, rows, json.dumps(details, ensure_ascii=False)))


# --- weather -----------------------------------------------------------------------------------------------------
def weather(connection, run, stations, archive):
    """All stations in one transaction: readers see the old state until the new one is complete, and never wait for it.
    The downloads take minutes, so the rows are collected in temporary tables first."""
    first, last = f"{archive.first:%Y%m%d}00", f"{archive.last:%Y%m%d}00"
    expected, total = (archive.last - archive.first).days * 24, 0
    with connection.transaction(), connection.cursor() as cursor:
        cursor.execute("CREATE TEMP TABLE neue_messwerte (LIKE dwd.messwerte) ON COMMIT DROP")
        cursor.execute("CREATE TEMP TABLE neue_stationen (LIKE dwd.stationen) ON COMMIT DROP")
        cursor.execute("DELETE FROM betrieb.geladene_dateien WHERE quelle = 'Wetter'")
        for number, station in enumerate(sorted(stations), 1):
            hours, name = {}, station
            for code, (folder, columns) in WEATHER.items():
                url = f"{DWD}/{folder}/recent/stundenwerte_{code}_{station}_akt.zip"
                content, checksum, size = download(url)
                archive = zipfile.ZipFile(io.BytesIO(content))
                data = next(n for n in archive.namelist() if n.startswith("produkt"))
                geography = next(n for n in archive.namelist() if "Geographie" in n and n.endswith(".txt"))
                place = archive.read(geography).decode("latin1").strip().splitlines()[-1].split(";")
                rows = 0
                for row in csv.DictReader(io.StringIO(archive.read(data).decode("latin1")), delimiter=";"):
                    row = {k.strip(): v.strip() for k, v in row.items() if k and v}
                    if not first <= row["MESS_DATUM"] < last:
                        continue
                    rows += 1
                    values = hours.setdefault(row["MESS_DATUM"], {})
                    for source, column in columns.items():
                        if float(row[source]) > -900:   # -999: not measured
                            values[column] = row[source]
                log_file(cursor, run, "Wetter", url, checksum, size, rows, {"wetterstation": station, "messung": folder})
            height, lat, lon, name = float(place[1]), float(place[2]), float(place[3]), place[6].strip()
            cursor.execute("INSERT INTO neue_stationen VALUES (%s,%s,%s,%s,%s)", (station, name, lat, lon, height))
            with cursor.copy(f"COPY neue_messwerte (wetterstation_id, gemessen_am, {', '.join(VALUES)}) FROM STDIN") as copy:
                for stamp, values in sorted(hours.items()):
                    moment = datetime.strptime(stamp, "%Y%m%d%H").replace(tzinfo=timezone.utc)
                    copy.write_row((station, moment, *(values.get(c) for c in VALUES)))
            total += len(hours)
            if len(hours) < 0.9 * expected:
                say(f"weather: {name} has only {len(hours)} hours")
            if number % 10 == 0 or number == len(stations):
                say(f"weather: {number} of {len(stations)} stations")
        if total < 0.9 * expected * len(stations):
            refuse(f"Das Wetter ist unvollständig: {total} von {expected * len(stations)} Stunden. Der bisherige Stand bleibt.")
        for table in ("stationen", "messwerte"):
            cursor.execute(f"DELETE FROM dwd.{table}")
            cursor.execute(f"INSERT INTO dwd.{table} SELECT * FROM neue_{table}")
        cursor.execute("ANALYZE dwd.messwerte")


# --- rail --------------------------------------------------------------------------------------------------------
def catalog():
    from pyiceberg.catalog import load_catalog
    issuer = os.environ.get("KEYCLOAK_URL", "http://keycloak:8080") + "/realms/lakehouse/protocol/openid-connect/token"
    return load_catalog("lakehouse", type="rest", uri=os.environ.get("LAKEKEEPER_URL", "http://lakekeeper:8181") + "/catalog",
                        warehouse="lakehouse", credential="trino:" + os.environ["TRINO_CLIENT_SECRET"], scope="profile",
                        **{"oauth2-server-uri": issuer, "py-io-impl": "pyiceberg.io.pyarrow.PyArrowFileIO"})


def rail_table(cat):
    from pyiceberg.partitioning import PartitionField, PartitionSpec
    from pyiceberg.schema import Schema
    from pyiceberg.transforms import MonthTransform
    from pyiceberg.types import BooleanType, IntegerType, NestedField, StringType, TimestampType
    if cat.table_exists(TABLE):
        return cat.load_table(TABLE)
    types = {"string": StringType(), "int": IntegerType(), "timestamp": TimestampType(), "boolean": BooleanType()}
    schema = Schema(*(NestedField(i, name, types[kind], required=False, doc=text)
                      for i, (name, (_, kind, text)) in enumerate(RAIL_COLUMNS.items(), 1)))
    by_month = PartitionSpec(PartitionField(list(RAIL_COLUMNS).index("zeit") + 1, 1000, MonthTransform(), "zeit_monat"))
    return cat.create_table(TABLE, schema, partition_spec=by_month, properties={
        "format-version": "2", "write.parquet.compression-codec": "zstd",
        "comment": COMMENT.format("die letzten zwölf Monate")})


def loaded_months(cat):
    """{month: stops} of the table, from its partitions."""
    if not cat.table_exists(TABLE):
        return {}
    table = cat.load_table(TABLE)
    if not table.current_snapshot():   # just created, a new cluster
        return {}
    rows = table.inspect.partitions().to_pylist()
    counted = {}
    for row in rows:
        month = later(date(1970, 1, 1), row["partition"]["zeit_monat"])   # Iceberg counts months since 1970
        counted[month] = counted.get(month, 0) + row["record_count"]
    return counted


def check(month, stops, stations, others):
    """Refuses a month that is clearly incomplete, before it replaces anything. The archive has gaps of some days (about 5 % of a year)."""
    usual = statistics.median(others) if others else None
    if stations < 0.95 * STATIONS:
        refuse(f"{month_name(month)} ist unvollständig: {stations} von {STATIONS} Bahnhöfen. Der bisherige Stand bleibt.")
    if usual and stops < 0.7 * usual:
        refuse(f"{month_name(month)} ist unvollständig: {stops} Halte, üblich sind {usual:.0f}. Der bisherige Stand bleibt.")


def rail(connection, run, stations, archive, only_new):
    import duckdb
    from pyiceberg.expressions import And, GreaterThanOrEqual, IsNull, LessThan, NotNull, Or
    evas, names = [s["eva_nummer"] for s in stations], {s["eva_nummer"]: s["bahnhof"] for s in stations}
    db = duckdb.connect(config={"memory_limit": "1GB", "threads": 2, "temp_directory": "/tmp/duckdb"})
    kinds = {"string": "VARCHAR", "int": "INTEGER", "timestamp": "TIMESTAMP", "boolean": "BOOLEAN"}
    # Empty text and NaN mean "unknown" in the archive.
    select = ", ".join(f"nullif(nullif({old}::VARCHAR, ''), 'nan') AS {n}" if k == "string" else f"{old}::{kinds[k]} AS {n}"
                       for n, (old, k, _) in RAIL_COLUMNS.items())
    warnings.filterwarnings("ignore", message="Delete operation did not match")   # first load of a month
    rail_table(catalog())
    there, new = loaded_months(catalog()), {}
    for start, end in archive.months():
        if only_new and there.get(start):
            continue
        url = archive.url(start)
        path, checksum, size = download(url, "/tmp/month.parquet")
        # The archive sorts by actual time. Late trains planned for the day before the first one would make a nearly empty extra day.
        rows = db.execute(f"SELECT {select} FROM '{path}' archive WHERE eva = ANY($evas) AND time >= $start AND time < $end "
                          "AND coalesce(departure_planned_time, arrival_planned_time, time) >= $first "
                          "AND coalesce(departure_planned_time, arrival_planned_time, time) < $last ORDER BY archive.eva, archive.time",
                          {"evas": evas, "start": start, "end": end, "first": archive.first, "last": archive.last}).to_arrow_table()
        if db.execute("SELECT count(*) - count(DISTINCT halt_id) FROM rows").fetchone()[0]:
            refuse(f"{month_name(start)} enthält Halte doppelt. Der bisherige Stand bleibt.")
        present = {names[eva] for (eva,) in db.execute("SELECT DISTINCT eva_nummer FROM rows").fetchall()}
        check(start, rows.num_rows, len(present), [n for month, n in there.items() if month != start and month >= archive.first])
        table = catalog().load_table(TABLE)   # new token and storage credentials for every month
        table.overwrite(rows, And(GreaterThanOrEqual("zeit", f"{start}T00:00:00"), LessThan("zeit", f"{end}T00:00:00")))
        with connection.transaction(), connection.cursor() as cursor:
            cursor.execute("DELETE FROM betrieb.geladene_dateien WHERE adresse LIKE %s", (f"%/data-{start:%Y-%m}.parquet",))
            log_file(cursor, run, "Bahn", url, checksum, size, rows.num_rows, {"monat": f"{start:%Y-%m}", "stand": archive.revision})
        say(f"rail: {start:%Y-%m} {rows.num_rows} stops of {size // 1_000_000} MB")
        there[start] = new[f"{start:%Y-%m}"] = rows.num_rows
        report("loaded", json.dumps({"months": list(new), "rows": sum(new.values())}))
        Path(path).unlink()
    # Only now, so there are never fewer than twelve months: whatever is before the period or was planned before it.
    table = catalog().load_table(TABLE)
    before = f"{archive.first}T00:00:00"
    # Every comparison with NotNull: PyIceberg also drops rows for which the condition is neither true nor false.
    planned_before = lambda name: And(NotNull(name), LessThan(name, before))
    table.delete(Or(LessThan("zeit", before), And(LessThan("zeit", f"{archive.first + timedelta(days=3)}T00:00:00"),
                                                 Or(planned_before("abfahrt_geplant"), And(IsNull("abfahrt_geplant"), planned_before("ankunft_geplant"))))))
    with table.transaction() as change:
        change.set_properties(comment=COMMENT.format(period(archive)))


def database():
    import psycopg
    return psycopg.connect(host=os.environ.get("PGHOST", "postgres"), user="postgres", dbname="opendata",
                           password=os.environ["POSTGRES_PASSWORD"], autocommit=True)


def evaluated():
    """Did the last run get to its end?"""
    with database() as connection:
        last = connection.execute("SELECT beendet_am FROM betrieb.laeufe ORDER BY begonnen_am DESC LIMIT 1").fetchone()
        return bool(last and last[0])


def finished():
    with database() as connection:
        connection.execute("UPDATE betrieb.laeufe SET beendet_am = now() WHERE begonnen_am = (SELECT max(begonnen_am) FROM betrieb.laeufe)")


def main():
    if sys.argv[1:] == ["finished"]:
        finished()
        return
    if sys.argv[1:] == ["prepare"]:
        with database() as connection:
            connection.execute("SELECT 1 FROM betrieb.laeufe LIMIT 1")   # else demo-sources.yaml has not run yet
        rail_table(catalog())
        return
    stations = list(csv.DictReader((HERE / "bahn_bahnhoefe.csv").open()))
    parts, archive = sys.argv[1:] or ["weather", "rail"], Archive()
    only_new = parts == ["update"]
    if only_new:
        there = loaded_months(catalog())
        if not [start for start, _ in archive.months() if not there.get(start)]:
            say(f"{period(archive)} is loaded")
            sys.exit(NOTHING_NEW if evaluated() else 0)
        parts = ["weather", "rail"]
    say(f"period: {period(archive)}")
    with database() as connection:
        run = uuid.uuid4()
        connection.execute("INSERT INTO betrieb.laeufe (lauf_id, rechner) VALUES (%s, %s)", (run, platform.node()))
        if "weather" in parts:
            weather(connection, run, {s["wetterstation_id"] for s in stations}, archive)
        if "rail" in parts:
            rail(connection, run, stations, archive, only_new)
        if not only_new:
            connection.execute("UPDATE betrieb.laeufe SET beendet_am = now() WHERE lauf_id = %s", (run,))
    say("done")


if __name__ == "__main__":
    main()
