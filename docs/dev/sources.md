# Sources

A source is where data comes from, whatever the technology. How it can be used depends on its kind (`kind` in `sources.json`):

| Kind | Queried directly | Way into the lakehouse |
| --- | --- | --- |
| `database` | yes, Trino connects to it | optional: import in the browser (`importSchema`), or a loader or dbt |
| `files`, `api` | no, Trino has no connector for them | a loader writes an Iceberg table: single files are uploaded and APIs connected in the browser, see below, larger ones need a program like `rail/load/load.py`. From then on it can be queried like any other |

Data from a loader is as recent as its last run, which the page *Quellen* shows. The page has one card per source, with kind, state and tables;
description, publisher and licence are behind the small *i*. A click on the card's title opens the page of the source with everything else. A source
without content, e.g. *Hochgeladene Dateien* before the first upload, is not listed.

## Describe a source

Every source has a title, description, `publisher`, `license`, `link` (the last three may be `null`), the `groups` that see it on
the page, and `loads`: which shared tables a loader or dbt fills from it, `{"part of the source": "schema.table"}`. `internal`
marks sources of the lakehouse itself; they are folded away. Files have `importSchema` as well, `null` except for the one source for uploads. For files and APIs this is only a description: who may
read the loaded table is decided in Lakekeeper, and the loader does not start from here.

## Connect a database in the browser

*Quellen → Quelle hinzufügen → PostgreSQL or MySQL*, for everybody who may create schemas in the lakehouse (admins). Not in the demo.

1. Create a read-only database account at the source. Its server has to be reachable from the cluster.
2. Enter address, account and password. *Verschlüsselt verbinden* checks the certificate by default.
3. Wait some seconds until the connection stands, or read why it does not.
4. Choose the tables and who may read them: admins, and if you want all lakehouse users. Nothing is visible before this step.

Later, *Bearbeiten* changes tables, readers, address or password, or removes the connection.

```mermaid
flowchart LR
  browser[Browser<br/>encrypts the password] --> workspace[Workspace<br/>user interface only]
  workspace -->|token of the admin| lakekeeper[(Lakekeeper<br/>verbindungen.name)]
  subgraph pod[Pod of Trino]
    helper[Helper<br/>source_agent.py, private key] -->|creates the catalog| trino[Trino]
  end
  helper -->|reads| lakekeeper
  opa[OPA] -->|who may read which table| lakekeeper
  trino --> opa
  trino --> database[(Database)]
```

- **Where it is stored:** in Lakekeeper, as properties of the namespace `verbindungen.<name>`, next to all other rights. Only admins can see or change it.
- **The password** is encrypted in the browser. Only the helper next to Trino has the key (`source-key`), and it only opens for the same address
  and account. The workspace, Lakekeeper, its database and its backups only have the encrypted form. The helper keeps it in memory for Trino.
  The workspace still delivers the page on which the password is typed, so it has to be trusted at that moment.
- **Independent of the workspace:** Trino, Superset and the command line can query these databases while the workspace is down.
- **Rights** are the same as below: only released tables, only chosen groups, read only, enforced in Trino.
- **Import:** a table can be copied to `import_<name>`, by hand or [on a schedule](#import-on-a-schedule). Unlike below, only admins can read the copy at first, whoever reads the source.
- **Title and description** are shown to admins; others see the name used in SQL.
- **Removing** a connection leaves the database and imported copies alone. A source from `sources.json` always wins over one of the same name.
- **New cluster:** connections are lost with the cluster. A restored database of Lakekeeper also needs the old Secret `source-key`,
  otherwise the passwords have to be entered again.

Only the technical Trino user `sources-svc` may create or drop catalogs, not even admins: such a statement could send secrets of Trino
to any server. It can list tables, but not read them.

## Connect a database in the repository

For sources that belong to every new cluster, like the demo data. Only PostgreSQL.

1. Create a read-only database account at the source.
2. Add the source to `sources.json` with `kind` `database`: connection, account, `passwordKey`, `groups` and the released `tables`
   (`schema.table`). The file holds no password.
3. Decide about copies with `importSchema`: `import_<name>` creates a protected schema for them, `null` means that nothing
   can be imported. See *Who can read a copy* below.
4. Put the password into the Secret `trino-credentials` under `passwordKey`: in `scripts/secrets.sh`.
5. Run `make sources` and commit the two generated files in `deploy/values/`.
6. Run `make secrets platform workspace`. Trino restarts because its catalogs changed; running queries are cancelled.

Trino enforces the access, so it also applies in Superset and on the command line:

- Only members of the listed Keycloak groups see the source. Changes in Keycloak arrive within about 2 minutes.
- Only released tables can be listed and read. Everything else is refused, including writing and the table function
  `system.query`, which would send any SQL to the source.
- If Lakekeeper does not answer the question who is in a group, access is refused.

## Load a table into Iceberg

*Quellen → Nach Iceberg importieren* shows a preview, the target and what is there already. The import runs in Trino with the
rights of the signed-in person.

| | |
| --- | --- |
| Target | `lakehouse.import_<source>.<table>`; without `importSchema` the import is refused, there is no fallback to `rohdaten` |
| Second run | replaces the data in one step, no duplicates; the old version stays in the Iceberg history |
| Failed run | the previous version stays unchanged |
| Other tables | a table with the target name that does not come from this import is never replaced (recognised by its comment) |
| Types | `json` and `time with time zone` are stored as text, because Iceberg cannot store them |

### Who can read a copy

Importing is not sharing. A copy has the same readers as its source: the groups in `sources.json`. They may read and
import in `import_<source>` and need no write rights anywhere else. `lakehouse-admins` reads every schema, so it has to
be one of the groups; otherwise `make sources` refuses the `importSchema`.

Lakekeeper enforces this for Trino, Superset and direct access to the catalog alike:

- `import_…` schemas appear in the workspace with their first table.
- `lakehouse-users` has read rights on `rohdaten` and `auswertung`, one by one, not on the whole warehouse.
  Grants only add up, so a warehouse grant would also open the protected schemas. A new shared schema therefore
  has to be added in `scripts/lakekeeper_bootstrap.py` and to `SHARED_SCHEMAS` in `deploy/workspace/editor.yaml` (`make test` compares them).
- The protected schemas use managed access: whoever creates a table there cannot pass on rights to it.
- Importing again does not change any grant.
- Every `make platform` resets the grants on the protected schemas to `sources.json`. If a source is removed, its copies stay,
  but only admins can read them.

To share data with more people, an admin does one of these on purpose:

- grant `select` on a single copy, on its tab *Freigaben* or in Lakekeeper. It applies to this table, also after later imports,
  until it is taken back.
- build a table or view in a shared schema that contains only what everybody may see.

This also marks the limit: an account that may read a source **and** write to a shared schema can copy the data there
with SQL. By default only admins can do both. Keep it that way: give importers no write rights in shared schemas, neither in Lakekeeper nor with *Freigaben*.

Columns with types Trino does not support are left out by the PostgreSQL connector and do not appear in the preview.
Keep the browser tab open until the import is finished; otherwise Trino cancels it.

Not included: SQL Server and other databases, incremental loads, change data capture.

## Import on a schedule

For databases connected in the browser: *Quellen → the source → Import einrichten*. Choose tables and hourly, daily, weekly or monthly (German
time). The first import starts at once. From then on the schedule is managed under [*Zeitpläne*](#schedules).

| | |
| --- | --- |
| Every import | copies the whole table and replaces the last copy in one step, the same as by hand. Older versions stay in the history for a week |
| Failed import | the last copy stays; three attempts per date, 15 minutes apart, only for the tables that are missing. The reason is under *Zeitpläne* |
| Who can read the copy | as before, first only admins |
| A table is no longer released | it leaves the schedule |
| Schedule or connection removed | the copies stay |

The plan is in Lakekeeper (`importe.<name>`), and a program in the cluster (`scripts/table_loader.py`) does the work, also while nobody is
signed in. It sends statements to Trino and never has a password. Its account may read only released tables of connections with a
plan, and write only to their import schemas. It cannot see or change the connections, so it cannot release anything to itself.
Sources from `sources.json` have no such import, only *Bahn* can load itself on a server, see [Demo data](demo-data.md#monthly-update).

Every import reads the whole table. For large ones choose a time at which the database has little to do.

## Schedules

*Zeitpläne* lists everything that loads itself: databases, APIs and the demo data. Everybody sees the sources they may read, only admins change something.

| | |
| --- | --- |
| Rhythm | hourly (minute), daily, weekly or monthly (day 1 to 28), German time |
| Saving | starts nothing. The plan counts from then on (`since`), so an earlier time of today is not made up for |
| Pause | no scheduled runs, *Jetzt ausführen* still works |
| Runs | when, by hand or by schedule, result or reason, duration |

Three small loaders do the work (`scripts/{table,api,demo}_loader.py`), with the same rules in `scripts/helper.py` (`slot`, `due`). The server checks every plan in
`editor/connections.py` (`check_times`). There is no workflow engine such as Airflow on purpose: the runs do not depend on each other, and it would need more memory than
the loaders together. It makes sense once jobs depend on each other, people write their own pipelines or many past periods have to be loaded again.

## Upload a file

*Quellen → Quelle hinzufügen → Datei* turns one file into one table in `import_dateien`. It is offered to the groups of the source `dateien`
in `sources.json`, by default only `lakehouse-admins`, and never in the public demo.

1. Choose a file: CSV, TXT, JSON (a list of objects, or one object per line) or Excel (`.xlsx`), up to 25 MB and 500,000 rows.
2. Check separator, sheet and whether the first row holds the names; then name and type of every column. Columns can be left out.
3. Save. The table is complete or not there at all, also with large files. The same table name again replaces an earlier upload; its
   grants and its history stay. A table that does not come from an upload is never replaced.
4. *Für andere freigeben* leads to the grants of the new table.

| | |
| --- | --- |
| Types | suggested only if every value fits; numbers with leading zeros (postcodes) stay text. If you choose a type that does not fit, the page counts the values that will be empty |
| Numbers | `1.234,5` and `1,234.5` are recognised by the rest of the file. If a column only has values like `1.234`, the page says how it reads them |
| Excel | values only: of formulas the last result, no macros; `.xls` and files with a password are refused |
| Where the file goes | the browser reads it (`editor/filereader.js`) and sends the rows to Trino as statements of the signed-in person. The file itself is not stored, but admins can see the statements in Trino for some minutes |
| Window closed too early | the rows so far are in a separate table, shown on *Quellen* as *Unvollständig*, to be discarded there |

Delete an uploaded table with `DROP TABLE lakehouse.import_dateien.<name>` in the SQL editor.

## Connect an API

*Quellen → API verbinden*, for the same people as databases. For addresses that answer with JSON, without a login or with a fixed key.

1. Enter the address (`https://` only) and, if there is one, the key: as bearer token, in a header or in the address.
2. The answer is read once. Choose the list to load if there are several, the columns, their names and types.
3. Choose hourly, daily, weekly or monthly (German time). The first load starts at once.

Time, pause and runs are under [*Zeitpläne*](#schedules). *Für andere freigeben* leads to the grants of the table.

| | |
| --- | --- |
| Table | `import_<name>.<name>`, first only for admins |
| Every load | replaces the content in one step. The same answer as before changes nothing. Older versions stay in the history for a week |
| Failed load | the last content stays; three attempts per date, 15 minutes apart, then the next date. The reason is on *Quellen* |
| Answers | a list of objects, one list per column (`{"time": [...], "value": [...]}`), a list of values or a single object; objects inside become columns `a_b`, lists inside stay JSON text |
| Types | proposed from the answer. A later value that does not fit is left empty and counted |
| Limits | 25 MB, 500,000 rows, 200 columns, 60 seconds |
| Not included | several pages, OAuth logins, only new rows, other formats than JSON |

How it works is the same as for databases: the description is in Lakekeeper (`apis.<name>`), the key encrypted in the browser, and a program in the
cluster, the loader (`scripts/api_loader.py`), does the work, also while the workspace is down. The key only opens for the same server.

**The loader calls servers of others**, so it is kept apart from everything else: a pod and an account of its own, which may write only to the schemas
of APIs, and a key pair of its own, so it cannot read passwords of databases. It refuses every address that is not public, also after a
redirect, and a network policy only lets it reach Lakekeeper, Keycloak, Trino and the internet on port 443.

## Demo sources

| Source | Kind | Content | Who sees it | Way into the lakehouse |
| --- | --- | --- | --- | --- |
| `bahn` | files | stops of trains (Deutsche Bahn, archive) | everybody, also visitors of the public demo | `rail/load/load.py` writes `rohdaten.bahn_halte` |
| `wetter` | database | hourly weather (Deutscher Wetterdienst); released `dwd.stationen`, `dwd.messwerte` | everybody, also visitors of the public demo | dbt copies it into `rohdaten.wetter_messwerte` |
| `dateien` | files | whatever admins upload | admins, then whoever gets a grant on a table | upload in the browser, `import_dateien` |
| `ladeprotokoll` | database, internal | load log; released `betrieb.geladene_dateien`, `betrieb.laeufe` is left out on purpose to test the rule | admins | import in the browser, `import_ladeprotokoll` |

The weather service delivers files as well. The loader puts them into PostgreSQL first, so that the demo has a database to query directly.

`wetter` has no import, because whoever is in the groups of a source may also import it, and visitors must not write.
More about the content: [Demo data](demo-data.md).
