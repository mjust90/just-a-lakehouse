"""Read-only comparison against the same immutable Iceberg snapshot."""
import argparse
import json
import re
import statistics
import sys
import tempfile
from pathlib import Path
from time import perf_counter

TABLE = "lakehouse.rohdaten.bahn_halte"
SNAPSHOT_SQL = """SELECT snapshot_id FROM lakehouse.rohdaten."bahn_halte$refs" WHERE name = 'main'"""
WINDOWS = {
    "month": ("2026-03-01", "2026-04-01"),
    "year": ("2025-12-01", "2026-12-01"),
}


def query(engine, snapshot, window):
    if type(snapshot) is not int or not 0 < snapshot < 2**63:
        raise ValueError("Invalid Iceberg snapshot ID")
    version = {
        "duckdb": f"AT (VERSION => {snapshot})",
        "trino": f"FOR VERSION AS OF {snapshot}",
    }[engine]
    start, end = WINDOWS[window]
    return f"""
SELECT eva_nummer, CAST(COUNT(*) AS BIGINT) AS halte,
       CAST(SUM(verspaetung_min) AS BIGINT) AS verspaetungsminuten
FROM {TABLE} {version}
WHERE zeit >= TIMESTAMP '{start} 00:00:00'
  AND zeit <  TIMESTAMP '{end} 00:00:00'
GROUP BY eva_nummer
ORDER BY eva_nummer NULLS LAST
"""


def trino_rows(conn, sql):
    cur = conn.cursor()
    try:
        cur.execute(sql)
        return cur.fetchall()
    finally:
        cur.close()


def timed(run, sql):
    start = perf_counter()
    rows = [tuple(row) for row in run(sql)]
    return rows, round((perf_counter() - start) * 1000, 3)


def compare(runners, snapshot, repeats):
    summary = {}
    for wi, window in enumerate(WINDOWS):
        samples = {engine: [] for engine in runners}
        baseline = None
        for i in range(repeats + 1):
            # Alternate execution order to avoid assigning cache warmup to one engine.
            order = tuple(runners) if (wi + i) % 2 == 0 else tuple(reversed(runners))
            for engine in order:
                rows, ms = timed(runners[engine], query(engine, snapshot, window))
                if not rows:
                    raise ValueError(f"{window}: empty result; load the demo data first")
                if baseline is None:
                    baseline = rows
                if rows != baseline:
                    raise ValueError(f"{window}: result mismatch for {engine} on run {i + 1}")
                samples[engine].append(ms)
        summary[window] = {
            "groups": len(baseline),
            "source_rows": sum(row[1] for row in baseline),
            "delay_minutes": sum(row[2] or 0 for row in baseline),
            "latency_ms": {
                engine: {
                    "first_measured": times[0],
                    "repeat_median": round(statistics.median(times[1:]), 3),
                    "repeats": times[1:],
                }
                for engine, times in samples.items()
            },
        }
    return summary


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repeats", type=int, default=5)
    args = parser.parse_args()
    if not 1 <= args.repeats <= 30:
        parser.error("--repeats must be between 1 and 30")
    # Read credentials from stdin, not command arguments or Kubernetes objects.
    payload = json.load(sys.stdin)
    for name in ("trino", "lakekeeper"):
        if not re.fullmatch(r"[A-Za-z0-9._~-]+", payload[name]):
            raise ValueError(f"Invalid {name} bearer token")

    import duckdb
    import requests
    import trino

    class TrinoTLS(requests.adapters.HTTPAdapter):
        def init_poolmanager(self, *args, **kwargs):
            # The NodePort service DNS is trino-external, but the coordinator
            # certificate issued by scripts/secrets.sh is for trino.
            kwargs["assert_hostname"] = "trino"
            return super().init_poolmanager(*args, **kwargs)

    stage = "Trino connection or snapshot lookup"
    try:
        with tempfile.TemporaryDirectory() as tmp, requests.Session() as session:
            ca = Path(tmp) / "ca.crt"
            ca.write_text(payload["ca"])
            session.trust_env = False
            session.verify = str(ca)  # trino ignores verify= when http_session is given
            session.mount("https://trino-external:8443/", TrinoTLS())
            with trino.dbapi.connect(
                host="trino-external", port=8443, user="user", http_scheme="https",
                auth=trino.auth.JWTAuthentication(payload["trino"]),
                http_session=session, verify=str(ca), request_timeout=30,
            ) as trino_conn, duckdb.connect(":memory:", config={"threads": 2, "memory_limit": "512MB"}) as duck:
                refs = trino_rows(trino_conn, SNAPSHOT_SQL)
                if len(refs) != 1:
                    raise ValueError("No current snapshot. Load the demo data first.")
                snapshot = refs[0][0]
                stage = "DuckDB Iceberg extension setup"
                duck.execute("INSTALL httpfs; LOAD httpfs; INSTALL iceberg; LOAD iceberg")
                stage = "DuckDB catalog login and storage credential delegation"
                duck.execute(
                    "CREATE SECRET benchmark_catalog (TYPE ICEBERG, TOKEN "
                    f"'{payload['lakekeeper']}')"
                )
                duck.execute("""
                    ATTACH 'lakehouse' AS lakehouse
                    (TYPE iceberg, ENDPOINT 'http://lakekeeper:8181/catalog',
                     SECRET benchmark_catalog, ACCESS_DELEGATION_MODE 'vended_credentials',
                     READ_ONLY)
                """)
                stage = "snapshot queries"
                report = compare({
                    "duckdb": lambda sql: duck.execute(sql).fetchall(),
                    "trino": lambda sql: trino_rows(trino_conn, sql),
                }, snapshot, args.repeats)
                print(json.dumps({"snapshot_id": snapshot, "duckdb_version": duckdb.__version__,
                                  "duckdb_threads": 2, "cases": report}, indent=2))
    except ValueError as exc:
        # Only our explicitly safe diagnostics, not raw responses.
        message = str(exc)
        if re.fullmatch(r"(month|year): (empty result; load the demo data first|result mismatch for (duckdb|trino) on run [0-9]+)|No current snapshot\. Load the demo data first\.", message):
            raise SystemExit(message) from None
        raise SystemExit(f"{stage} failed ({type(exc).__name__}).") from None
    except Exception as exc:
        raise SystemExit(f"{stage} failed ({type(exc).__name__}). Check setup and token expiry.") from None


if __name__ == "__main__":
    main()
