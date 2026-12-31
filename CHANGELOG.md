# Changes

Versions follow [Semantic Versioning](https://semver.org). Before 1.0 a minor version may change settings, names and data; it says so here.

## Unreleased

- Superset no longer accepts data files (CSV, Excel, Parquet), also not for a preview. Files are imported in the workspace.
- The images take their security updates from a date (`SECURITY_UPDATES` in the four Dockerfiles), so a new date installs them again instead of
  using Docker's build cache.

## 0.1.0 – 2026-12-31

First public version: a reference and prototype that runs on one computer.

**Lakehouse**
- Trino, Apache Iceberg, Lakekeeper, Keycloak and OpenFGA set up to work together in a local k3d cluster, optionally with Superset.
- Every query runs as the signed-in person. Open Policy Agent and Lakekeeper decide about every table, no matter which tool asks.
- Connected sources: databases, files and APIs, configured in `sources.json` or added in the browser.

**Workspace** (German)
- Catalog, SQL editor, reports, grants, file upload, schedules for imports, search and a guided tour.
- Demo without a login: `make workspace DEMO=on`.

**Demo data**
- Twelve months of rail punctuality and weather in Germany as open data, prepared and tested with dbt.

**Running it**
- `make up` for everything, `make lean` for little disk space (about 6 GB, without Superset), `make core` without demo data.
- `make test` checks sign-in and permissions on the running stack, `make check` everything that needs no cluster.
- The tracking pixel of Superset, the usage statistics of dbt and the version check of Open Policy Agent are switched off.

**Known limits:** see [README](README.md#limits). Not for production, no manifests for a public server yet.
