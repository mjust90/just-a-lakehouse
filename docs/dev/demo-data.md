# Demo data

How punctual are trains, and what does the weather do to them? The demo answers this with real open data of the
last twelve complete months.

| | Rail | Weather |
| --- | --- | --- |
| Content | every stop with planned and actual time, delay, cancellation | temperature, precipitation, gusts per hour |
| Scope | 100 stations with the most long-distance trains, all trains stopping there | the nearest of 60 weather stations |
| Publisher | Deutsche Bahn (Timetables API), archived by [piebro/deutsche-bahn-data](https://github.com/piebro/deutsche-bahn-data) | [Deutscher Wetterdienst](https://opendata.dwd.de/climate_environment/CDC/) |
| Licence | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| Source | `bahn`, files, loaded into `rohdaten.bahn_halte` | `wetter`, files put into PostgreSQL, can be queried directly |

**Name the source** wherever the data is shown: "Daten: Deutsche Bahn und Deutscher Wetterdienst, CC BY 4.0, bearbeitet".
Descriptions of tables, reports and the Superset dashboard already do. The workspace lists publisher, licence, selection,
tables and changes for everybody under `/legal#datenquellen`.

## Where it is

Two schemas are enough: raw data as delivered, and views on it. Names and columns are German, the prefix says what it is about.

| Object | Kind | Content | Comes from |
| --- | --- | --- | --- |
| `rohdaten.bahn_halte` | table | every stop, columns only renamed; one month is one partition | archive, one file per month |
| `rohdaten.bahn_bahnhoefe` | table | the 100 stations and the nearest weather station | `rail/dbt/seeds/bahn_bahnhoefe.csv` |
| `rohdaten.wetter_messwerte` | table | hourly measurements, unchanged | `wetter.dwd.messwerte` |
| `auswertung.wetter_je_stunde` | view | weather in German time with one weather label | `wetter_messwerte` |
| `auswertung.bahn_halte_mit_wetter` | view | every stop of a train with station, delay and weather | all three raw tables |
| `auswertung.bahn_puenktlichkeit` | table | counts per day, hour, station, kind of train and weather | `bahn_halte_mit_wetter` |

The last one is precomputed on purpose: a report on the views reads 18 million stops for every chart (2 to 3 seconds and up to
10 seconds of CPU each, measured on 4 cores), on the table 0.3 seconds. All reports use this one table.

## Definitions

- **Punctual (`puenktlich`):** less than 6 minutes late at departure, at the last stop at arrival. Deutsche Bahn uses the same limit.
- **Cancelled (`ausgefallen`)** stops count neither as punctual nor as late. They have their own column.
- **Percentages** come from sums: `100.0 * sum(puenktlich) / sum(puenktlich + verspaetet)`.
- **Buses** replacing trains are only in `rohdaten`.
- **Weather label (`wetterlage`):** the strongest that applies: storm (gusts from 17.2 m/s), snow, heavy rain (from 2.5 mm/h), rain, frost, heat,
  dry. *Unbekannt* means that no measurement exists for that hour.

## Limits

- The numbers are not the official statistics: other stations, other counting. Do not quote them as such.
- The archive has gaps, because the API sometimes failed: about 102 hours are missing in July 2026, 34 in April and 31 in May.
- The weather is measured up to 40 km away from the station. Mountain stations are left out.
- A connection between weather and delays is not a proof of cause; storms and snow also come with other seasons and more construction work.
- The weather server keeps about 18 months, enough for the twelve months here.
- The example files of the demo (`rail/samples.py`) are about 2026. Their questions lose rows when the summer of 2026 leaves the period, in August 2027.

## Monthly update

**Not part of the local setup.** On a computer that is switched off at night nothing should load by itself, so `make rail` loads the data by hand and the
workspace shows no schedule for it. For a server there is an example in `deploy/optional/demo-data.yaml`.

The archive adds a month in the first days of the next one. `scripts/demo_loader.py` (Deployment `demo-data`, image from `rail/Dockerfile`) looks for it every
night at 2 (`schedule` in `sources.json`, German time, until an admin sets another time under *Zeitpläne*) and runs `rail/update.sh`:

1. `load.py update`: nothing new and the last run was complete → it ends. Otherwise weather for the whole period and the missing months of the rail data, then the
   month before the period is deleted, so there are never fewer than twelve. An empty cluster gets all twelve (about 4 GB).
2. `dbt build` with all tests.
3. Versions older than two months are deleted.

*Zeitpläne → Bahn* shows everybody, also visitors of the demo, when it looks for data and how the last runs ended. Admins change the time, pause it or start a run there. The workspace
has no rights in the cluster for that: it writes the plan (`load.plan`) or the wish (`load.request`) into Lakekeeper (`importe.bahn`, with the rights of the admin), the loader sees it
within seconds. The runs are in the property `lakehouse.loads` of the table `rohdaten.bahn_halte`, which whoever may read the table may read:
**never write anything internal there**. Reasons of a failure are the German texts in `load.py` (`refuse`), everything else is only in the log.

A month with fewer than 95 stations or less than 70 % of the usual stops is refused before it replaces anything, and so is weather with less than 90 % of the
hours. If a step fails, it tries again after 15 minutes, three times per date; dbt also runs again if only that failed. A restart ends a run, it starts again the same way. If nothing arrives until the 20th, `/status` reports `data`
as failed (last day older than 50 days). The page of the source *Bahn* shows the period.

Log: `kubectl logs deploy/demo-data`.

## Load

`make rail` starts the Job `rail-weather-load`. It downloads about 4 GB inside the cluster, one month at
a time, and writes which file it loaded into `ladeprotokoll.betrieb.geladene_dateien` (address, checksum, rows). All rail files of a run come from
one revision of the archive, which the load log names. Loading again replaces the data. `LOAD=weather` or `LOAD=rail` loads one part,
`LOAD=no` only runs dbt.

Other stations: change `rail/load/stations.py`, run `uv run --with duckdb rail/load/stations.py`, load again.
