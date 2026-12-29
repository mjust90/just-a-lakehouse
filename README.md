# Just a Lakehouse

An open lakehouse you can run on your own computer: Trino, Apache Iceberg, Lakekeeper, Keycloak, OpenFGA and Superset, set up to work
together, plus a **workspace** of its own for sources, catalog, SQL, reports and grants. With real sign-in and permissions that are enforced
for every query, no matter which tool it comes from.

> **Status: reference and prototype.** Made for trying out, learning and as a template. It runs on one computer and is not hardened for
> production, see [Limits](#limits) and [SECURITY.md](SECURITY.md). The interface, the user guide and the names of the demo data are
> **German**; code and developer docs are English.

```text
            Keycloak (OIDC, realm "lakehouse")
        tokens │            │ login               │ login
               ▼            ▼                     ▼
  dbt / CLI ─► Trino ◄── Superset (impersonates the signed-in user)
   (JWT)       │  │ every access decision
               │  └──► OPA bridge ──► Lakekeeper ──► OpenFGA (grants)
               │ Iceberg REST (OAuth2)    │ vended, short-lived S3 credentials (STS)
               ├──────────────────────────┘
               ├──► object store (S3, bucket "lakehouse")
               └──► connected databases: PostgreSQL `wetter` (weather, open to all), `ladeprotokoll` (load log, admins)
```

The workspace works like Superset and the command line: every query runs in Trino as the person who is signed in.

![Start page of the workspace with the demo data](docs/dev/images/home.png)

![SQL editor of the workspace](docs/dev/images/sql.png)

<sub>Daten: Deutsche Bahn und Deutscher Wetterdienst, CC BY 4.0, bearbeitet</sub>

| Building block | Here |
|---|---|
| Query engine, SQL | Trino 484 (single node, HTTPS) |
| Tables | Apache Iceberg in S3 storage, catalog Lakekeeper; schemas `rohdaten` (raw data) and `auswertung` (evaluation) |
| Sources | databases, files and APIs, connected in the browser or in `sources.json` |
| Transformation | dbt |
| Users and rights | Keycloak users and groups, OpenFGA grants in Lakekeeper, enforced in Trino through Open Policy Agent |
| Working with data | the workspace: sources, catalog, SQL editor, reports, grants, schedules; Superset for larger dashboards |

## Quick start

Requirements: Docker (**6–8 GiB RAM** for the Docker VM, free disk **inside Docker**: ~15 GB, with `make lean` ~8 GB), `k3d`,
`kubectl`, `helm`, `uv`, `python3`, `openssl`, `zip`. `make prerequisites` checks them. Ports 8080, 8443 and 5050–5052 have to be free.

```bash
make core    # workspace, catalog, Trino, sign-in, permissions (about 4 GiB RAM are enough)
make up      # the same with Superset and the demo data: rail and weather, downloads about 4 GB
make lean    # for little disk space: demo data, but no Superset and no image caches
make info    # addresses and logins
```

Then open **<http://localhost:8080>** and sign in as `admin` or `user`; `make info` prints the passwords.

```bash
make workspace DEMO=on   # http://localhost:8080/demo: look around without a login (needs the demo data)
make test                # smoke tests incl. permission checks
make down                # delete the cluster (registry caches and .secrets stay, so the next `make up` is fast)
make clean               # also delete registry caches and local credentials
```

Every step is idempotent, so `make up` can simply be re-run after a failure.

After a restart of Docker or the computer, `make cluster` starts the existing cluster again, with its data. Give it one to two minutes; until then
sign-in and queries fail and http://localhost:8080/status says `failed`.

Use Chrome, Edge or Firefox: they treat `localhost` like an encrypted address, which the sign-in needs.

On a Mac or Windows, Docker has a virtual disk with a limit of its own. If it fills up, Kubernetes evicts all pods (`Evicted`, `DiskPressure`):
raise the limit or use `make lean`, after `make clean`. `make prerequisites` checks the free space.

`make lean` needs about 6 GB (measured, with all demo data) and up to 1 GB more while it loads. The reports of the workspace do not need Superset;
`make bi` adds it later (about 4 GB). Without the caches a new cluster downloads all images again.

## Addresses

| Service | URL | Login |
|---|---|---|
| **Workspace** | http://localhost:8080 | Keycloak (`admin`, `user`) |
| User guide (German) | http://docs.localhost:8080 | none |
| Superset | http://superset.localhost:8080 | Keycloak |
| Lakekeeper UI | http://lakekeeper.localhost:8080 | Keycloak |
| Keycloak admin | http://keycloak.localhost:8080/admin | `admin` (master realm) |
| Object store console | http://s3.localhost:8080 | root user from `.secrets/credentials.env` |
| Trino | https://localhost:8443 (CA: `.secrets/ca.crt`) | Keycloak JWT, or `trino-ops` for the web UI |

All passwords are generated on first run into `.secrets/credentials.env` (git-ignored).

## Users and permissions

| User | Keycloak group | Lakehouse (OpenFGA) | Connected sources | Superset role |
|---|---|---|---|---|
| admin | lakehouse-admins | project admin, create/modify every schema | all | Admin (+ Keycloak realm admin) |
| user | lakehouse-users | `select` on rohdaten, auswertung; changes nothing; no copies of protected sources | `wetter` | Alpha + SQL Lab (charts, dashboards, queries) |

With `DEMO=on` there is also `demo` (group `lakehouse-demo`), the shared read-only user behind the link `/demo`. It cannot sign
in by itself.

Two logins for people in the local setup, nothing else: `admin` runs the whole platform (data pipelines, dbt, grants, users),
`user` is the end user who builds content (charts, dashboards, SQL) on the data.

Technical identities: Keycloak service accounts `trino` (catalog access, OpenFGA
`data_admin`), `opa` (permission checks, `security_admin`) and `lakekeeper-admin`
(bootstrap). Trino password users `trino-ops` (web UI / ops), `superset-svc`
(may only impersonate people) and `sources-svc` (used by the helper next to Trino to create the catalogs of databases connected in the workspace, reads no data), see
`deploy/values/lakekeeper.yaml`.

Superset connects as `superset-svc` and impersonates the signed-in user, so Trino and
Lakekeeper decide per person: `user` reads both shared schemas and the weather source in SQL Lab and
dashboards, but cannot change tables and is denied the protected source `ladeprotokoll`.

```bash
./scripts/trino.sh user  "SELECT * FROM lakehouse.auswertung.bahn_puenktlichkeit LIMIT 5"
./scripts/trino.sh user  "CREATE TABLE lakehouse.auswertung.t (id bigint)"      # Access Denied
make token USER_NAME=user                                                 # raw access token
```

### Managing who has which role

Keycloak is the single place for role **membership**; Lakekeeper holds what a role
may **do** (grants, set up by `scripts/lakekeeper_bootstrap.py`). The CronJob
`lakekeeper-role-sync` copies the members of the Keycloak groups `lakehouse-admins`,
`lakehouse-users`, `lakehouse-demo` and the groups in `sources.json` into the Lakekeeper roles of the same name every 2 minutes (users are
created in Lakekeeper on the fly, people who left a group are removed).

```bash
python3 scripts/kc_group.py add <name> lakehouse-users   # or use the Keycloak admin UI
make sync                                                # apply now instead of within 2 min
```

Permission caches add a few seconds until a change is visible in Trino. Superset
roles follow the same Keycloak groups at the next login.

Rights on schemas, tables and views can also be given and taken back in the workspace (*Freigaben*); they are stored in Lakekeeper,
see [Workspace](docs/dev/workspace.md#grants).

## Sources

A source is where data comes from, whatever the technology: a database, files or an API. `sources.json` is the only place that
describes a configured one: title, publisher, licence, groups, and which tables are loaded from it. For a database also the connection, account, key of
its password in the Secret `trino-credentials`, the released tables and the protected schema for imported copies. `make sources`
(`scripts/sources.py`) generates the Trino catalogs and the access rules from it; the smoke test fails when they
do not match. Admins can also add databases, APIs and files in the browser. How to connect a source and import a table: [Sources](docs/dev/sources.md).

## Demo data (`make rail`)

How punctual are trains, and what does the weather do to them? Real open data of the last twelve months:
every stop at the 100 stations with the most long-distance trains, and hourly weather next to each of them.
A Job in the cluster downloads the files (`rail/load/`), then `dbt build` runs as admin (`rohdaten` → `auswertung`) with
tests. Superset imports its dashboard "Bahn und Wetter" on every start:
http://superset.localhost:8080/superset/dashboard/bahn-und-wetter/

Sources, licences, definitions and known gaps: [Demo data](docs/dev/demo-data.md).

dbt authenticates with admin's Keycloak token, i.e. the same permissions as in SQL.
Run it by hand:

```bash
export TRINO_CA_CERT=$PWD/.secrets/ca.crt DBT_TRINO_JWT=$(./scripts/token.sh admin)
uv run --with dbt-core==1.12.8 --with dbt-trino==1.12.0 dbt build --project-dir rail/dbt --profiles-dir rail/dbt
```

## Optional: DuckDB vs Trino

Run a local, read-only comparison on the same Iceberg snapshot:
[setup, results and integration scope](benchmark/README.md). Nothing is added to the
standard stack.

## Layout

```text
Makefile                      every command, start here
cluster/, scripts/cluster.sh  k3d cluster, ports, registry, image caches
sources.json                  configured sources -> Trino catalogs, access rules (scripts/sources.py)
scripts/secrets.sh            credentials, local CA, Kubernetes Secrets
deploy/base/                  Postgres, object store, Keycloak (realm), OpenFGA, ingress
deploy/values/                Helm values for Lakekeeper (with the access policies) and Trino
deploy/extra/                 demo sources, Trino port, Lakekeeper bootstrap, role sync
deploy/workspace/             workspace, its loaders, user guide, Keycloak settings
deploy/optional/              example for servers, not applied: demo data that updates itself
editor/                       the workspace: Python standard library, plain JavaScript and CSS, no build step
superset/                     image, config, deployment
rail/                         demo data: loader, dbt project, Superset dashboard
keycloak/theme/               sign-in page
scripts/                      bootstrap, role sync, loaders, checks, smoke test
benchmark/                    optional comparison with DuckDB
docs/content/                 user guide (German)
docs/dev/                     architecture and details of every feature
```

Developer docs: [Architecture](docs/dev/architecture.md) · [Workspace](docs/dev/workspace.md) · [Sources](docs/dev/sources.md) · [Demo data](docs/dev/demo-data.md)

## Limits

- **Local shortcuts:** Keycloak in development mode over HTTP, password grant for the command line, self-signed CA, a single Trino node,
  no Redis or Celery in Superset, no backups. Not for anything but local use.
- **Servers:** there are no manifests for a public installation yet. The programs can already be configured for one (addresses, sign-in through
  another provider, legal notice); what is missing is TLS, backups, updates and hardening.
- **Before others use an installation**, the operator has to add a legal notice and a privacy notice: `LEGAL_FILE` and `LEGAL_CONTACT`,
  example in [docs/dev/legal-example.html](docs/dev/legal-example.html).
- **Role sync** is pull-based: changed groups in Keycloak reach Lakekeeper within about 2 minutes (`make sync` for now). Lakekeeper's
  OpenFGA authorizer ignores roles in tokens, and Trino calls it with its own service account.
- **Realm file:** `deploy/base/keycloak-realm.json` is imported once. Changes there need a new cluster (`make down`, `make up`).
- **Memory:** with ~4 GiB the full stack runs at the limit and Trino can be killed under load; use 6–8 GiB or `make core`.
- CI checks code, manifests and images, but does not start the stack. Run `make test` before a release.

## Contributing, licence

[CONTRIBUTING.md](CONTRIBUTING.md) · [SECURITY.md](SECURITY.md) · [CHANGELOG.md](CHANGELOG.md)

Code: [Apache License 2.0](LICENSE). Name, logos, fonts and data have terms of their own, see [NOTICE](NOTICE).
