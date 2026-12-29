# Architecture

```mermaid
flowchart LR
  user([People]) --> ingress[Ingress]
  ingress --> superset[Superset]
  ingress --> editor[Workspace]
  user -->|HTTPS| trino[Trino]
  ingress --> lakekeeper[Lakekeeper UI]
  ingress --> keycloak[Keycloak]
  ingress --> docs[docs]
  superset -->|TLS, impersonates user| trino
  editor -->|user's token| trino
  editor -->|user's token, grants| lakekeeper
  trino -->|access decisions| opa[OPA bridge] --> lakekeeper
  trino -->|Iceberg REST| lakekeeper --> openfga[(OpenFGA)]
  trino -->|S3, vended credentials| s3[(Object store)]
  lakekeeper --> pg[(Postgres)]
  keycloak --> pg
  keycloak -. tokens .-> trino
```

## Components

| Component | Task | Source |
| --- | --- | --- |
| Keycloak | Sign-in (realm `lakehouse`), users and groups | `deploy/base/keycloak.yaml`, realm `deploy/base/keycloak-realm.json` |
| Lakekeeper | Iceberg REST catalog, grants via OpenFGA, OPA bridge for Trino | Helm chart `lakekeeper` 0.15.0, `deploy/values/lakekeeper.yaml` |
| OpenFGA | Fine-grained permissions | `deploy/base/openfga.yaml` |
| Trino | Query engine, HTTPS, JWT from Keycloak | Helm chart `trino` 1.45.0, `deploy/values/trino.yaml` |
| Superset | BI, Keycloak login, per-user impersonation in Trino. Connects inside the cluster (`https://trino:8443`, certificate of the local CA, `scripts/secrets.sh`) | `superset/` (own image) |
| Workspace (`sql-editor`) | Start page: sources and import, catalog, grants, SQL editor, reports, public demo, legal page; Keycloak login, everything with the user's own token. See [Workspace](workspace.md) | `editor/` (own image, Python standard library), `deploy/workspace/editor.yaml` |
| Postgres | Databases for Keycloak, Lakekeeper, OpenFGA, Superset, demo sources (weather, load log) | `deploy/base/postgres.yaml` |
| Object store | S3 bucket `lakehouse` (internal only) | `deploy/base/objectstore.yaml` |
| Helper next to Trino (`source-agent`) | Turns databases connected in the workspace into catalogs; the only one who can read their passwords | `scripts/source_agent.py`, sidecar in `deploy/values/trino.yaml` |
| Loader of APIs (`api-loader`) | Loads connected APIs into tables on their schedule; own account, own key, network policy | `scripts/api_loader.py`, `deploy/workspace/api-loader.yaml` |
| Loader of tables (`table-loader`) | Copies tables of connected databases on their schedule; own account, no passwords, reaches only Lakekeeper, Keycloak and Trino | `scripts/table_loader.py`, `deploy/workspace/table-loader.yaml` |
| Loader of the demo data (`demo-data`) | Optional, for servers: loads rail and weather every night there is something new, then dbt | `scripts/demo_loader.py`, `rail/`, `deploy/optional/demo-data.yaml` |
| Jobs | Secrets, Lakekeeper bootstrap, role sync, Keycloak settings | `scripts/*.py`, `deploy/extra/` |
| docs | User guide | `docs/`, `deploy/workspace/docs.yaml` |

## Data and interfaces

- **Data:** Iceberg tables in the object store (namespaces `rohdaten` for raw data, `auswertung` for views and the report table),
  protected copies in `import_<source>`, metadata in Postgres. Everything lives on volumes inside the cluster.
- **Permissions:** Keycloak holds role membership, Lakekeeper/OpenFGA hold what a role may do in the Iceberg catalog;
  rights on connected databases come from `sources.json` and, for those connected in the browser, from
  Lakekeeper (`verbindungen.<name>`). The
  CronJob `lakekeeper-role-sync` copies group members every 2 minutes.
- **External services:** none in operation, except the APIs that admins connect (`api-loader`). The demo data comes from opendata.dwd.de and huggingface.co: with `make rail`. Nothing is created outside the cluster.
