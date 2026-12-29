// Catalog explorer: catalogs, schemas and tables with overview, sample data, details and Iceberg history.
// Every value comes from Trino with the signed-in user's rights.
const ICEBERG = 'lakehouse';
const literal = (text) => `'${text.replaceAll("'", "''")}'`;
const catalogHref = (...parts) => `#/catalog${parts.map((p) => `/${encodeURIComponent(p)}`).join('')}`;
let objectVersion = 0;

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

// types: Trino types of the columns (numbers right-aligned), only known for query results.
function grid(columns, list, types = []) {
  const row = (values, tag) => el('tr', {}, ...values.map((value, i) => {
    const node = el(tag, { className: [value === null && 'null', types[i] && isNumeric(types[i]) && 'num'].filter(Boolean).join(' ') });
    if (tag === 'th' && types[i]) node.append(typeIcon(types[i]));
    node.append(value instanceof Node ? value : cell(value));
    return node;
  }));
  return el('div', { className: 'card scroll' }, el('table', {},
    el('thead', {}, row(columns, 'th')), el('tbody', {}, ...list.map((values) => row(values, 'td')))));
}

const listTables = async (catalog, schema) => (await rows(`SELECT table_name, table_type FROM ${ident(catalog)}.information_schema.tables WHERE table_schema = ${literal(schema)} ORDER BY table_name`)).filter(([table]) => !notYetSaved(catalog, schema, table));
const symbolOf = (catalog, schema, type) => !catalog ? 'catalog' : !schema ? (catalog === ICEBERG ? 'iceberg' : 'database') : !type ? 'schema' : type === 'VIEW' ? 'view' : 'table';
const objectLink = (symbol, ...parts) => el('a', { className: 'object-link', href: catalogHref(...parts) }, icon(symbol), parts.at(-1));

function showKind(symbol, text) {
  $('object-icon').replaceChildren(icon(symbol));
  $('object-kind').textContent = text;
}

// Explanations nobody needs all the time: a small "i", text on hover, click, tap or keyboard. Not for warnings or errors.
// subject names the button for screen readers; content is text or nodes (e.g. a link).
// Pixels on the screen per CSS pixel of the page: style.css enlarges it on large screens. Measured positions are divided by it.
const cssScale = () => document.body.getBoundingClientRect().width / document.body.offsetWidth || 1;
let infoCount = 0;
let openInfo = null;   // { node, close }, one at a time
document.addEventListener('pointerdown', (event) => { if (openInfo && !openInfo.node.contains(event.target)) openInfo.close(); });
document.addEventListener('scroll', () => openInfo?.close(), true);
function info(subject, ...content) {
  const bubble = el('span', { className: 'info-text', id: `info-${++infoCount}`, hidden: true }, el('span', {}, ...content));
  const button = el('button', { type: 'button', ariaLabel: `Info: ${subject}` }, icon('info'));
  const node = el('span', { className: 'info' }, button, bubble);
  let pinned = false;
  const show = (open) => {
    bubble.hidden = !open;
    if (!open) pinned = false;
    button.setAttribute('aria-expanded', String(open));
    if (!open) { if (openInfo?.node === node) openInfo = null; return; }
    if (openInfo && openInfo.node !== node) openInfo.close();
    openInfo = { node, close: () => show(false) };
    const at = button.getBoundingClientRect(), size = bubble.getBoundingClientRect(), edge = 8;   // keep it on the screen
    const below = at.bottom + size.height + edge <= innerHeight, scale = cssScale();
    bubble.style.left = `${Math.max(edge, Math.min(at.left - 12, innerWidth - size.width - edge)) / scale}px`;
    bubble.style.top = `${(below ? at.bottom : Math.max(edge, at.top - size.height)) / scale}px`;
  };
  button.setAttribute('aria-controls', bubble.id);
  button.setAttribute('aria-expanded', 'false');
  node.addEventListener('pointerenter', (event) => { if (event.pointerType === 'mouse') show(true); });
  node.addEventListener('pointerleave', (event) => { if (event.pointerType === 'mouse' && !pinned) show(false); });
  node.addEventListener('click', (event) => {
    if (event.target.closest('a')) return;
    event.preventDefault();   // inside a summary: do not fold
    event.stopPropagation();
    if (button.contains(event.target)) { const pin = !pinned; show(pin); pinned = pin; }
  });
  node.addEventListener('focusout', (event) => { if (!node.contains(event.relatedTarget)) show(false); });
  node.addEventListener('keydown', (event) => { if (event.key === 'Escape' && !bubble.hidden) { event.stopPropagation(); show(false); button.focus(); } });
  return node;
}
// Fixed places in index.html: <span data-info="subject">text</span>
document.addEventListener('DOMContentLoaded', () => {
  for (const place of document.querySelectorAll('[data-info]')) place.replaceWith(info(place.dataset.info, ...place.childNodes));
});

// Additional information that folds away: open on wide screens, one line on small ones. The choice is remembered.
// The note in the closed line says what is inside.
function fold(key, title, note, ...content) {
  const id = `${compact.matches ? 'small' : 'wide'}-${key}`;
  const summary = el('summary', {}, icon('chevron'), el('h2', { textContent: title }), el('span', { className: 'fold-note', textContent: note }));
  const node = el('details', { className: 'fold', open: remembered()[id] ?? !compact.matches }, summary, ...content);
  summary.addEventListener('click', () => remember(id, !node.open));   // runs before the browser toggles
  return node;
}

const message = (text, error = false) => el('p', { className: error ? 'notice error' : 'notice', textContent: text });
const readable = (error) => /Access Denied/.test(error.message) ? 'Dafür hast du keine Berechtigung.' : error.message.slice(0, 300);
const utc = (value) => new Date(value.replace(' UTC', 'Z').replace(' ', 'T'));
const when = (value) => utc(value).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' });
const count = (value) => value == null ? '–' : Number(value).toLocaleString('de-DE');
function bytes(value) {
  if (value == null) return '–';
  let n = Number(value), unit = 0;
  while (n >= 1024 && unit < 4) { n /= 1024; unit++; }
  return `${n.toLocaleString('de-DE', { maximumFractionDigits: 1 })} ${['B', 'KiB', 'MiB', 'GiB', 'TiB'][unit]}`;
}

async function snapshots(path, name) {
  const meta = (suffix) => `${path}.${ident(`${name}$${suffix}`)}`;
  const value = (key) => `element_at(summary, '${key}')`;
  return rows(`SELECT CAST(snapshot_id AS varchar), CAST(committed_at AT TIME ZONE 'UTC' AS varchar), operation,
    ${value('total-records')}, ${value('total-data-files')}, ${value('total-files-size')}, ${value('added-records')}, ${value('deleted-records')},
    snapshot_id = (SELECT snapshot_id FROM ${meta('refs')} WHERE name = 'main')
    FROM ${meta('snapshots')} ORDER BY committed_at DESC LIMIT 50`);
}

const tableTabs = {
  overview: { label: 'Übersicht', async load({ path, full, name, iceberg }) {
    const [columns, history] = await Promise.all([
      rows(`DESCRIBE ${full}`),
      iceberg ? snapshots(path, name).catch(() => []) : [],
    ]);
    const list = grid(['Spalte', 'Typ', 'Kommentar'], columns.map(([column, type, , comment]) => [el('span', { className: 'object-link' }, typeIcon(type), column), el('code', { textContent: type }), comment || '']));
    const current = history.find((snapshot) => snapshot[8]);
    if (!current) return [list];
    const facts = el('dl', { className: 'facts stats', ariaLabel: 'Über diese Tabelle' });
    for (const [label, text] of [['Format', 'Apache Iceberg'], ['Zeilen', count(current[3])], ['Größe', bytes(current[5])],
      ['Dateien', count(current[4])], ['Zuletzt geändert', when(current[1])]]) {
      facts.append(el('div', {}, el('dt', { textContent: label }), el('dd', { textContent: text })));
    }
    return [fold('facts', 'Kennzahlen', `${count(current[3])} Zeilen · ${bytes(current[5])}`, facts), list];
  } },
  sample: { label: 'Vorschau', async load({ full }) {
    const result = await query(`SELECT * FROM ${full} LIMIT 100`);
    return [result.rows.length ? grid(result.columns.map((c) => c.name), result.rows, result.columns.map((c) => c.type)) : message('Die Tabelle ist leer.')];
  } },
  details: { label: 'Details', async load({ path, full, name, iceberg, view }) {
    const [properties, ddl] = await Promise.all([
      iceberg ? rows(`SELECT key, value FROM ${path}.${ident(`${name}$properties`)} ORDER BY key`).catch(() => []) : [],
      rows(`SHOW CREATE ${view ? 'VIEW' : 'TABLE'} ${full}`).then((list) => el('pre', { className: 'card ddl', textContent: list[0][0] }),
        (error) => message(readable(error), true)),
    ]);
    return [...(properties.length ? [fold('properties', 'Eigenschaften', `${properties.length}`, grid(['Schlüssel', 'Wert'], properties))] : []),
      el('h2', { textContent: 'Definition' }), ddl];
  } },
  history: { label: 'Verlauf', iceberg: true, async load({ path, full, name, catalog, schema }) {
    const list = await snapshots(path, name);
    if (!list.length) return [message('Noch keine Snapshots.')];
    return [grid(['Snapshot', 'Zeitpunkt', 'Operation', 'Hinzugefügt', 'Gelöscht', 'Zeilen danach', ''], list.map(([id, at, operation, total, , , added, deleted, current]) => {
      const open = el('button', { className: 'link', textContent: 'Stand abfragen' });
      open.addEventListener('click', () => openQuery({ title: `${name} (Snapshot)`, sql: `SELECT *\nFROM ${full} FOR VERSION AS OF ${id}\nLIMIT 100`, catalog, schema }, true));
      return [current ? `${id} · aktuell` : id, when(at), operation, count(added), count(deleted), count(total), open];
    }))];
  } },
};

// The two things to do with data, the same everywhere: ask with SQL, or build a report. Neither runs anything by itself.
const reportHref = (...parts) => `#/analysis/new/aus/${parts.map(encodeURIComponent).join('/')}`;
function queryAction(className, ...parts) {
  const button = el('button', { className, title: 'Öffnet eine vorbereitete Abfrage, ohne sie auszuführen' }, ...(className === 'link' ? [] : [icon('terminal')]), 'Mit SQL abfragen');
  button.addEventListener('click', () => openQuery({ title: parts[2], sql: `SELECT *\nFROM ${parts.map(ident).join('.')}\nLIMIT 100`, catalog: parts[0], schema: parts[1], from: catalogHref(...parts) }));
  return button;
}
const rowActions = (...parts) => el('span', { className: 'row-actions' }, queryAction('link', ...parts), el('a', { href: reportHref(...parts), textContent: 'Bericht erstellen' }));

async function objectContent(catalog, schema, table, tab) {
  if (!catalog) {
    const list = (await rows('SHOW CATALOGS')).map(([c]) => c).filter((c) => c !== 'system').sort();
    return [grid(['Name', 'Typ'], list.map((c) => [objectLink(symbolOf(c), c), c === ICEBERG ? 'Iceberg-Katalog' : 'Verbundene Quelle']))];
  }
  if (!schema) {
    const list = await schemasOf(catalog);
    return [el('p', { className: 'muted hint', textContent: 'Wähle ein Schema, um seine Tabellen zu sehen.' }), list.length ? grid(['Schema'], list.map((s) => [objectLink('schema', catalog, s)])) : message('Keine sichtbaren Schemas.')];
  }
  const path = `${ident(catalog)}.${ident(schema)}`;
  const tables = await listTables(catalog, schema);
  if (!table) {
    const list = tables.length ? grid(['Name', 'Typ', ''], tables.map(([name, type]) => [objectLink(symbolOf(catalog, schema, type), catalog, schema, name), type === 'VIEW' ? 'View' : 'Tabelle', rowActions(catalog, schema, name)])) : message('Keine sichtbaren Tabellen.');
    if (tables.length) list.classList.add('table-list');
    if (catalog !== ICEBERG || visit) return [list];
    const place = el('div');   // filled later: the list neither waits for Lakekeeper nor needs it
    schemaGrants(schema).then((grants) => { if (grants) place.replaceWith(fold('schema-grants', 'Freigaben des Schemas', 'gelten für alles darin', grants)); }, () => {});
    return [list, place];
  }
  const found = tables.find(([name]) => name === table);
  if (!found) throw new Error('Tabelle nicht gefunden oder keine Berechtigung.');
  const view = found[1] === 'VIEW';
  const context = { catalog, schema, name: table, path, full: `${path}.${ident(table)}`, view, iceberg: catalog === ICEBERG && !view };
  const tabs = Object.entries(tableTabs).filter(([, t]) => !t.iceberg || context.iceberg);
  const active = tabs.some(([id]) => id === tab) ? tab : 'overview';
  return { context, tabs, active };
}

// Schemas in which the signed-in user may create tables. Trino checks the statement without running it.
async function writableSchemas(schemas) {
  const allowed = await Promise.all(schemas.map((schema) => rows(`EXPLAIN (TYPE VALIDATE) CREATE TABLE ${ICEBERG}.${ident(schema)}.rechtepruefung AS SELECT 1 AS x`)
    .then(() => true, () => false)));
  return schemas.filter((_, i) => allowed[i]);
}

// Table of a connected source: guided import (sources.js). Lakehouse schema: opens the statement in the editor, never
// runs it. Both only with write rights.
async function createTableAction({ catalog, schema, table }) {
  const source = catalog !== ICEBERG;
  if (source ? !table : !schema || table) return null;
  const target = source ? importSchema(catalog) : schema;
  if (!target || !(await writableSchemas([target])).length) return null;
  if (source) return el('a', { className: 'button', href: importHref(catalog, schema, table) }, icon('download'), 'Nach Iceberg importieren');
  const button = el('button', {}, icon('plus'), 'Tabelle anlegen');
  const sql = `CREATE TABLE ${ICEBERG}.${ident(schema)}.<name> AS\nSELECT *\nFROM <katalog>.<schema>.<tabelle>`;
  button.addEventListener('click', () => openQuery({ title: 'Tabelle anlegen', sql, catalog: ICEBERG, schema }));
  return button;
}

async function showObject([catalog, schema, table, tab] = []) {
  const version = ++objectVersion;
  const body = $('object-body');
  const parts = [catalog, schema, table].filter(Boolean);
  $('object-title').textContent = parts.at(-1) || 'Katalog';
  $('object-title').classList.toggle('name-of-object', parts.length > 0);
  showPath(['Katalog', '#/catalog'], ...parts.map((label, i) => [label, catalogHref(...parts.slice(0, i + 1)), ['Katalog', 'Schema', 'Tabelle'][i], symbolOf(...parts.slice(0, i + 1), i === 2 && 'TABLE')]));
  $('object-actions').replaceChildren();
  $('object-info').replaceChildren(...(catalog ? [] : [info('Katalog', 'Alle Datenquellen, die du sehen darfst.')]));
  showKind(symbolOf(catalog, schema, table && 'TABLE'), !catalog ? '' : !schema ? (catalog === ICEBERG ? 'Iceberg-Katalog' : 'Verbundene Quelle') : !table ? 'Schema' : '');
  if (!table || $('object-tabs').dataset.object !== catalogHref(...parts)) {   // never offer the tabs of the object before
    $('object-tabs').hidden = true;
    $('object-tabs').replaceChildren();
  }
  body.replaceChildren(message('lädt …'));
  markTree(parts);
  createTableAction({ catalog, schema, table }).catch(() => null).then((button) => {
    if (button && version === objectVersion) $('object-actions').prepend(button);
  });
  try {
    const content = await objectContent(catalog, schema, table, tab);
    if (version !== objectVersion) return;
    if (Array.isArray(content)) { body.replaceChildren(...content); restorePlace(); return; }
    const { context, tabs, active } = content;
    showKind(context.view ? 'view' : 'table', context.view ? 'View' : context.iceberg ? 'Iceberg-Tabelle' : 'Tabelle');
    $('object-actions').append(el('a', { className: 'button', href: reportHref(catalog, schema, table) }, icon('chart'), 'Bericht erstellen'), queryAction('primary', catalog, schema, table));
    $('object-tabs').hidden = false;
    $('object-tabs').dataset.object = catalogHref(...parts);
    $('object-tabs').replaceChildren(...tabs.map(([id, t]) => {
      const link = el('a', { href: catalogHref(catalog, schema, table, id), textContent: t.label });
      if (id === active) link.setAttribute('aria-current', 'page');
      return link;
    }));
    const loaded = await tableTabs[active].load(context);
    if (version === objectVersion) { body.replaceChildren(...loaded); restorePlace(); }
  } catch (error) {
    if (version === objectVersion) body.replaceChildren(message(readable(error), true));
  }
}
