#!/usr/bin/env python3
"""Writes dbt/seeds/bahn_bahnhoefe.csv: the 100 stations with the most long-distance stops and the weather station next to each.

Only needed to change the selection (uv run --with duckdb rail/load/stations.py). One row per track group (EVA number):
large stations have several, for example the tracks for long-distance trains and the S-Bahn tunnel below.
"""
import csv
import json
import math
import re
import urllib.request
from pathlib import Path

import duckdb

RAIL = "https://huggingface.co/datasets/piebro/deutsche-bahn-data/resolve/8f459ab95ddd379a6c913ff8637caef48c4c07f8"
DWD = "https://opendata.dwd.de/climate_environment/CDC/observations_germany/climate/hourly"
MONTHS = ("2025-12", "2026-03", "2026-06", "2026-09")   # one per season
LONG_DISTANCE = ("ICE", "IC", "EC", "ECE", "RJ", "RJX", "NJ", "EN", "FLX", "TGV", "EUR")
STATIONS = 100
MAX_HEIGHT = 700   # metres; mountain tops say nothing about the weather at the tracks


def get(url):
    with urllib.request.urlopen(url, timeout=60) as r:
        return r.read().decode("latin1")


def weather_stations():
    """Stations that report temperature, precipitation and gusts until today: {id: (name, lat, lon, height)}."""
    found, today = [], None
    for code, folder in (("TU", "air_temperature"), ("RR", "precipitation"), ("FX", "extreme_wind")):
        page = get(f"{DWD}/{folder}/recent/")
        files = set(re.findall(r"stundenwerte_%s_(\d{5})_akt\.zip" % code, page))
        name = re.search(r'href="([^"]*Beschreibung_Stationen\.txt)"', page).group(1)
        rows = {}
        for line in get(f"{DWD}/{folder}/recent/{name}").splitlines()[2:]:
            sid, since, until, height, lat, lon, rest = line.split(None, 6)
            if sid in files and since <= "20251101":
                rows[sid] = (until, rest[:40].strip(), float(lat), float(lon), int(height))
        newest = max(r[0] for r in rows.values())
        found.append({k: v[1:] for k, v in rows.items() if v[0] >= newest[:6] + "01" and v[4] <= MAX_HEIGHT})
    return {k: v for k, v in found[0].items() if all(k in other for other in found[1:])}


def distance(a, b):
    (la, lo), (lb, lp) = [map(math.radians, p) for p in (a, b)]
    h = math.sin((lb - la) / 2) ** 2 + math.cos(la) * math.cos(lb) * math.sin((lp - lo) / 2) ** 2
    return 12742 * math.asin(math.sqrt(h))


def main():
    db = duckdb.connect()
    db.execute("INSTALL httpfs; LOAD httpfs")
    raw = f"{RAIL}/raw_data/year=2026/month=11/day=9/date_2026-11-08_hour_23.parquet"
    pages = db.execute(f"SELECT response_data FROM '{raw}' WHERE api_name = 'station-data/v2/stations'").fetchall()
    master = [s for (page,) in pages for s in json.loads(page)["result"]]
    files = ", ".join(f"'{RAIL}/monthly_processed_data/data-{m}.parquet'" for m in MONTHS)
    stops = dict(db.execute(f"SELECT eva, count(*) FROM read_parquet([{files}]) WHERE train_type IN {LONG_DISTANCE} GROUP BY 1").fetchall())
    ranked = sorted(master, key=lambda s: -sum(stops.get(f"{e['number']:08}", 0) for e in s["evaNumbers"]))[:STATIONS]
    weather = weather_stations()
    with (Path(__file__).parent.parent / "dbt/seeds/bahn_bahnhoefe.csv").open("w", newline="") as f:
        out = csv.writer(f, lineterminator="\n")
        out.writerow("eva_nummer,bahnhofsnummer,bahnhof,stadt,bundesland,breitengrad,laengengrad,wetterstation_id,wetterstation,entfernung_km".split(","))
        for s in ranked:
            main_eva = next((e for e in s["evaNumbers"] if e["isMain"]), s["evaNumbers"][0])
            lon, lat = main_eva["geographicCoordinates"]["coordinates"]
            near = min(weather, key=lambda k: distance((lat, lon), weather[k][1:3]))
            for e in s["evaNumbers"]:
                out.writerow([f"{e['number']:08}", s["number"], s["name"], s["mailingAddress"]["city"].strip(), s["federalState"],
                              round(lat, 5), round(lon, 5), near, weather[near][0], round(distance((lat, lon), weather[near][1:3]), 1)])


if __name__ == "__main__":
    main()
