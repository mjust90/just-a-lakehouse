# DuckDB vs Trino: local Iceberg trial

DuckDB is an optional **second query engine**, not a second catalog or data
copy. Keep Trino/Superset for shared SQL and BI. Try DuckDB for bounded,
standalone analytical jobs first.

```text
Trino 484 ─────┐
               ├── Lakekeeper (Iceberg REST) ── S3-compatible object store
DuckDB 1.5.4 ──┘                    same table + same snapshot ID
```

This experiment does not change application manifests, roles, ingestion or the
default `make up`/ `make test` path.

## Run locally

1. Start the existing **local** sandbox with `make up`. If it
   is already running with the demo data loaded, don't rebuild it. Certificates
   created before this comparison existed must be renewed once: delete
   `.secrets/trino.pem` and `.secrets/ca.crt`, run `make secrets`, then
   `kubectl -n lakehouse rollout restart deployment/trino-coordinator`.
2. Open `http://lakekeeper.localhost:8080` and sign in as the local read-only
   demo user (`user`). In browser developer tools, inspect the Authorization
   header of one catalog request to Lakekeeper and put **only the value after
   `Bearer `** in a private local file, e.g. `.secrets/lakekeeper-benchmark.token`.
   Use a file with mode `600` and a fresh token. Do not copy it into chat,
   command arguments, Git, screenshots or a network export. The separate
   Lakekeeper token is intentional: the existing CLI issues a token for Trino.
3. Run:

   ```sh
   LAKEKEEPER_TOKEN_FILE=.secrets/lakekeeper-benchmark.token make duckdb-compare
   # To choose another number of repeat runs without changing the Makefile:
   LAKEKEEPER_TOKEN_FILE=.secrets/lakekeeper-benchmark.token bash benchmark/run.sh --repeats 10
   ```

   Delete the token file after use. The harness launches one short-lived pod in
   the **k3d-lakehouse** context, using a kubeconfig read from k3d itself, not
   your active context. It cleans up the pod; a 15-minute deadline also limits
   execution if interrupted. First run requires registry, PyPI and DuckDB
   extension download access. No admin credentials or S3 root keys are used:
   DuckDB asks Lakekeeper for temporary access, Trino uses the ordinary demo
   user's JWT and its existing OPA path. Those paths are different; this is
   not a proof of permission parity.

## What it compares

The benchmark resolves the current snapshot from Trino's Iceberg refs and
passes the **same ID explicitly to both engines**. It compares March 2026 and
all twelve months of the rail data in `lakehouse.rohdaten.bahn_halte`.
Both queries group by track group (EVA number) and return exact row counts and delay minutes.
An empty slice or mismatch fails the run. The report includes the snapshot,
result summaries, first measured response and median/repeat timings.

Times include the query and fetching all rows, but not client installation,
login or catalog attachment. Engines alternate order within each case. The
first measured run is **not guaranteed cold**: Trino, storage and OS caches
are deliberately not flushed. This is a local single-node comparison
(DuckDB: two threads), not a claim about a distributed Trino cluster.
If useful, follow with a bigger Iceberg fixture, several simultaneous requests
and a real FinOps case against the same snapshot with costs and credits.

## Tests without Kubernetes

```sh
uv run --with duckdb==1.5.4 python -m unittest discover -s benchmark -v
```

These use a synthetic in-memory fixture to test date boundaries, exact
aggregation, snapshot SQL construction and failure on mismatched results.
They do not replace the live comparison of DuckDB, Lakekeeper and Trino.

## Integration: what to compare next

| Path | Best use in this lakehouse | What to establish before adopting |
| --- | --- | --- |
| Python job → DuckDB → Lakekeeper + S3 | Standalone FinOps, data-quality checks or reconciliation without a permanent SQL service. | Confirm catalog login, vended S3 credentials without a fallback key, and a denied read for an identity without the grant. |
| DuckDB joins Iceberg with a local CSV/Parquet export | Reconcile an invoice or allocation export before deciding whether it belongs in shared storage. | Repeat one closed FinOps month, including credits and unmatched SKU codes. Check totals against a chosen Trino baseline; avoid bringing raw exports into shared BI by default. |
| Superset / dbt → Trino → Lakekeeper + S3 | Existing shared BI, per-user access and queries that already join the federated PostgreSQL sources. | Keep these paths as-is. Trino policies and impersonation are not inherited by a second engine, and Trino views or federated tables are not automatically portable through Iceberg. |
| DuckDB and Trino alongside each other | One shared Iceberg table can support both local jobs and team dashboards. | Test parallel clients and a larger fixture only after parity; keep Trino/dbt as the writer until cross-engine writes are explicitly tested. |

The default run exercises the two **read** paths and a common snapshot, but
does not yet validate the negative permission case, live federation
through DuckDB, BI connectivity to DuckDB, concurrent load or any writes.
Those are separate tests, not deductions from a better timing number.
