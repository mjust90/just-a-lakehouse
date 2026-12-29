# Workspace

The workspace (`editor/`) is the start page, locally <http://localhost:8080>. It links to every
other tool; those stay separate services with the same Keycloak login. It only offers what
this lakehouse has. Everything runs in Trino as the signed-in person, so the Keycloak/OPA/Lakekeeper
permissions apply to every page.

| Function | Here |
| --- | --- |
| SQL editor | **SQL-Editor**: tabs, completion, colours, run selection, cancel, CSV |
| Catalog Explorer | **Katalog**: Iceberg catalog and connected sources (e.g. the PostgreSQL weather data) down to the table |
| Table page: Overview, Sample data, Details, History | **Übersicht, Vorschau, Details, Verlauf**; history lists Iceberg snapshots, *Stand abfragen* queries an older one |
| Open in SQL editor, create a dashboard | *Mit SQL abfragen* and *Bericht erstellen* on every table and in every list of tables. The first prepares a query without running it, the second opens the report builder with this table and a first column. The editor shows where the query came from; *Zurück zur Tabelle* leads to the same table, tab and scroll position (position until the page is reloaded) |
| Breadcrumbs | path above every page (Start / Catalog / catalog / schema / table), every level is a link, with a back button; the tree unfolds down to the open table |
| Search | field in the header, ⌘/Ctrl + K: tables, views and columns of everything the signed-in person may see. Read once per page load from `information_schema`; the refresh button of the catalog reads it again |
| Query history | *Verlauf* in the SQL editor: the last 100 queries, stored in this browser only |
| Workspace home | **Start**: three work areas (Integration, Lakehouse, Analyse) with their sources, schemas and dashboards and buttons for the first step in each, last queries. Above them key figures and what needs attention: a source that does not load, an import, your last failed query. Below them the insight and, for whoever may add sources, the tables updated last (up to 100 Iceberg tables, refreshed after two minutes). Everybody else gets four questions to try (`QUESTIONS` in `home.js`) if they can see the table: a click opens the statement in the SQL editor and runs it |
| Key figures | Tables, rows, size and last update of what this person may read, the same four for everybody. Values from the data belong to reports: a report can start with up to four figures over all rows of the selection (*Oben als Gesamtwert zeigen*), they follow its filters and appear on the start page with the insight |
| Insight on the start page | *Ändern* there, or *Auf Startseite* in the SQL editor and *Auf Startseite zeigen* on a report: the chart of one report, the result of one `SELECT` (bars, lines, a table with the first eight rows or a single figure) or nothing. Without a choice the first report with a chart. Kept in this browser only; a query runs again with your rights when the start page opens, at most every two minutes. Superset dashboards cannot be shown here yet, they open in Superset |
| Get started | *Führung starten* on the start page: a panel leads through the real pages and dims the rest (sources, adding one, raw data and evaluation, a table, SQL, a report, building one, grants, components). People who may not add sources see the form for an API with an example, locked. The report to build is prepared and can be previewed and filtered; nothing is saved by itself. Offered once per browser. It uses `auswertung.bahn_puenktlichkeit` if it exists, otherwise another readable table |
| External data, catalog connections | **Quellen**: databases, files and APIs with publisher, licence and last load; databases can be queried directly, see [Sources](sources.md) |
| Add data | *Nach Iceberg importieren* on a table of a connected source: guided manual import into the protected schema of the source. *Quelle hinzufügen* on top of *Quellen*: connect a PostgreSQL or MySQL database or an API, or upload a CSV, TXT, JSON or Excel file, see [Sources](sources.md) |
| Catalog tree next to a page | the button *Katalog* shows or hides it, remembered per page in this browser; in the SQL editor it starts closed and the navigation shows icons only. On small screens the tree and the page each get the whole screen: the catalog starts with the tree, choosing a table opens its page |
| Explanations | behind a small *i* next to the heading (hover, click, tap or keyboard); warnings and errors are always visible |
| Key figures, inherited access, table properties | fold away; on small screens they start closed and one line shows the essentials |
| Create table | *Tabelle anlegen* on a lakehouse schema, only with write rights; opens the statement, does not run it |
| Navigation | the areas of the start page as headings with their pages: Integration (*Quellen*), Lakehouse (*Katalog*), Analyse (*SQL-Editor*, *Berichte & Dashboards*); then one group with the web UIs of the components (Lakekeeper, Superset; for `lakehouse-admins` also Trino and Keycloak), see [Components](#components); last *Einstellungen*, the documentation and *Impressum & Datenschutz* |
| Settings | **Einstellungen**: account and groups, view and query history of this browser, list of the components by task |
| Dashboards | **Berichte & Dashboards**: reports built here and registered Superset dashboards in one list, see below |
| Permissions | **Freigaben** on every table and view and below the tables of a schema, see below; everything else, e.g. rights of single people, in Lakekeeper (*Lakekeeper* in the navigation) |
| Users and groups | *Keycloak* in the navigation: its admin console, shown to `lakehouse-admins` |
| Compute | one engine, *Trino* in the navigation: its web UI, shown to `lakehouse-admins` |
| Scheduled ingestion | **Zeitpläne**: APIs and tables of connected databases, see [Sources](sources.md#schedules) |
| Notebooks, jobs, pipelines, saved or shared queries, ML | not part of this lakehouse |

Views and connected sources have no Iceberg history. The current policy denies `SHOW CREATE VIEW` to
everyone, `admin` included, so the details page of a view says so instead of showing its definition.

## Use of the demo

*Einstellungen → Demo-Nutzung* shows admins in how many visits a step was reached (`STEPS` in `editor/usage.py`). Each step counts once per visit. Stored is one
number per day and step in `USAGE_DB`, for 400 days, nothing about the visitor. The own session remembers what it has counted and is gone afterwards.
A new step needs a line in `STEPS`, a call of `countStep` in the browser, and a look at the page `/legal` (`legal.py`).

## Grants

*Freigaben* looks the same everywhere (a tab on tables and views, a section on schemas), but shows what is responsible for the object. The workspace stores no
rights itself.

| Object | Shown | Change |
| --- | --- | --- |
| Schema of the lakehouse | direct grants on the schema, and what it inherits. They apply to everything in it, also to later tables. Only shown to people who may see the grants | *Lesen*, *Lesen und schreiben*, *Tabellen anlegen* for the roles in `GRANT_ROLES`; not on protected import schemas |
| Iceberg table or view | direct grants in Lakekeeper; read access inherited from schema, warehouse and project if all three levels are readable | give or take back *Lesen* and, on tables, *Lesen und schreiben* for the roles in `GRANT_ROLES` |
| Table of a connected source | groups configured for this table in `sources.json` or on the page *Quellen* | no, in Git or on the page *Quellen* |
| Imported copy | grants of the Iceberg table, the origin is only named | like every Iceberg table |

Good to know:

- The technical accounts (Trino, Lakekeeper, OPA) are left out here, nobody gave or can change them. Lakekeeper shows them.
- Taking back a direct grant does not remove inherited access. `lakehouse-users` inherits read access in `rohdaten`
  and `auswertung`, so a direct grant there changes nothing.
- Marked *Grundeinstellung*: reading `rohdaten` and `auswertung`. Every `make platform` sets it again (`SHARED_SCHEMAS`), so it cannot be
  taken back here. The rights on a protected import schema are also reset by it; share its tables one by one.
- `lakehouse-demo` is not in `GRANT_ROLES`: its members are anonymous visitors. If you add it, it can only be given *Lesen*,
  and the workspace asks before making data public.
- A change takes effect after up to about 10 seconds (check cache of OpenFGA).
- Views run as `SECURITY INVOKER`: readers also need rights on the tables below. Sharing the view alone is not enough.
- Who may give a grant is decided by Lakekeeper: admins, and whoever got *manage grants* or *pass grants* there. With
  *pass grants* you can give the rights you have yourself, but not take them back.
- For a connected source the tab shows the configuration. Whether the source system answers is another matter.

**Token flow.** The session token is only valid for Trino. For Lakekeeper the server exchanges it at Keycloak for a
token of the same person with the audience `lakekeeper` (standard token exchange, set up by `scripts/keycloak_config.py`),
for every request and without storing it. It checks issuer, audience and user; Lakekeeper checks signature and rights
again. No service account is involved. If the exchange fails, the tab says so and nothing can be changed.

**Limits of the endpoint** `/api/grants`: one schema, table or view of the fixed warehouse, only `select`, `write` and (on schemas)
`create`, only the configured roles.
Changes need the session, the `X-Editor` header, the right `Origin` and JSON. Every change and every refused change is
one JSON line in the log of `sql-editor` (`"log": "audit"`: person, role, right, object, result); Lakekeeper logs it, too.

To offer another role, it has to exist in Lakekeeper; then add it to `GRANT_ROLES` in `deploy/workspace/editor.yaml`.

## Reports and dashboards

**Berichte & Dashboards** shows the two ways to build something, below them the reports (prepared, published, private) and
then the dashboards from Superset that somebody registered. Every entry opens its own page in the workspace first.

| | Report (*Bericht*) | Superset dashboard |
|---|---|---|
| Built | here: *Bericht erstellen* | in Superset: *Superset öffnen*, then *Dashboard eintragen* with its ID |
| Contains | one table or view, columns and measures, optional chart (bars, lines with one line per value of a second column, heatmap of two columns), up to three filters | whatever Superset offers |
| Stored here | the definition, no data | ID, title, description; the dashboard stays in Superset |
| Opens | in the workspace | in Superset, with the sign-in and rights there |

New entries are private. *Mit anderen teilen* shows a report to everyone who may read the data it uses, and the title
and description of a Superset entry to everyone signed in. Sharing never gives rights on data. Only the person who
created an entry can change or delete it. Three prepared reports on the punctuality of trains, one per kind of chart
(`editor/dashboards.json`, need the [demo data](demo-data.md)), are part of the image and serve as templates.

**Measures and charts.** *Anteil an …* divides the sum of a column by the sum of another one, for example late by planned stops; a plain sum over weekdays and
hours would mostly show when many trains run. Line charts draw the five lines with the highest values, a missing value is a gap. A heatmap takes up to 60 × 40
values. Weekdays (1 = Monday) and hours stored as numbers can be shown as such. The table below the chart always has every value.

**How access is enforced.** The browser never sends SQL. The server checks the definition (known parts only, quoted
names), builds the statement and runs it in Trino with the token of the person looking at it, at most 1,000 rows and
60 seconds. Before it lists or opens a report, it lets Trino validate the statements as that person
(`EXPLAIN (TYPE VALIDATE)`). Without access a shared report is missing from the list, and its address, filter values and
data answer like something that does not exist. Nothing is cached, so a revoked right counts as soon as Trino knows it.

**Storage.** `REPORTS_DB` is one SQLite file on the volume `sql-editor-data`. Without the setting the page only shows
built-in entries. Owner is the Keycloak user ID, not the name. Deleting the cluster deletes the reports.

**Superset.** The component `superset` in `editor/components.json` is the only instance that can be used; addresses are not
accepted, and the server does not check whether an ID exists. `REPORTS` lists dashboards that come with the deployment.
Superset's cache for query results is off (`superset/superset_config.py`): its key does not contain the person.

The view inside the workspace is not enabled. The Superset embedding SDK uses guest tokens, and the Trino rights of the
viewer do not apply automatically. It needs a passed check with an allowed and a denied account first.

## Components

`editor/components.json` is the registry of the components. Navigation, settings page and the Superset features only use
this list. The name in it is the name of the link.

| Field | |
|---|---|
| `group` | optional, heading on the settings page (`GROUPS` in `components.py`); without it the component is not listed there |
| `icon` | optional, name of another icon in `icons.js` than the one named like the `id` |
| `id` | lower case, unique; also the icon in `icons.js`, otherwise a neutral one. `superset` switches on the Superset features, `docs` stands last |
| `name` | product name, shown as it is |
| `purpose` | what it does here: tooltip and settings page |
| `host` | optional, first part of the address (`COMPONENTS_URL`); without it there is no link, only an entry on the settings page |
| `path` | optional, path of the start page |
| `groups` | optional, Keycloak groups that see the entry. This only hides it; the component checks the rights itself |

Example for another technology:

```json
{"id": "duckdb", "name": "DuckDB", "purpose": "SQL-Engine", "host": "duckdb"}
```

`COMPONENT_URLS` gives a component an address that does not follow the pattern (locally Trino) and hides one that is not installed (`null`, Superset with `make core` and `make lean`). An entry links and names a component. It does not install it, needs a route in `deploy/base/ingress.yaml`, and does
not change the engine: queries run in Trino until that is built (next section). The image build checks the file.

## Not yet: DuckDB as a second engine

DuckDB reads the same Iceberg snapshot in the local comparison (`make duckdb-compare`, see
`benchmark/README.md`). Before it becomes selectable here:

1. Check allowed **and** denied reads with the signed-in user's identity. Trino policies do not carry over.
2. Isolate the runner, with limits for time, memory and result size and no access to files or other sources.
3. Show the engine with every result. The choice is explicit, never a silent fallback.
