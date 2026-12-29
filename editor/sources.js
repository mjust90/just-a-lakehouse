// Sources page: where the data comes from, whatever the technology, and the manual import of one table into Iceberg.
// Databases are Trino catalogs and can be queried directly; files and APIs only reach the lakehouse through a loader.
// Which databases and tables somebody sees is decided in Trino (sources.json, generated rules); `sources` adds the
// description, what a loader brings into the lakehouse (`loads`) and the import target. A copy goes into the source's own schema, which Lakekeeper opens only to the readers of the source.
// There is no fallback to the shared rohdaten.
let sources = [];
let sourcesVersion = 0;
const imports = new Map();   // "source.schema.table" -> { state: RUNNING | FINISHED | FAILED, text }
const importRunning = () => uploading() || [...imports.values()].some((entry) => entry.state === 'RUNNING');

const quoted = (name) => `"${name.replaceAll('"', '""')}"`;
const importHref = (...parts) => `#/sources${parts.map((p) => `/${encodeURIComponent(p)}`).join('')}`;
const sourceInfo = (name) => sources.find((source) => source.name === name) || { name, title: name, description: '' };
const importSchema = (source) => sourceInfo(source).importSchema || null;
// The comment marks a table as an import; only such tables are ever replaced.
const importOrigin = (parts) => `Import aus ${parts.join('.')}`;

// Types Iceberg cannot store are saved as text.
function importColumn([name, type]) {
  const column = quoted(name);
  if (type === 'json') return { sql: `json_format(${column}) AS ${column}`, text: true };
  if (/^time\(\d+\) with time zone$/.test(type)) return { sql: `CAST(${column} AS varchar) AS ${column}`, text: true };
  return { sql: column };
}

// A first import never replaces anything: without OR REPLACE Trino refuses an existing table.
function importSql(parts, columns, replace) {
  const target = [ICEBERG, importSchema(parts[0]), parts[2]].map(quoted).join('.');
  return `CREATE ${replace ? 'OR REPLACE ' : ''}TABLE ${target}\nCOMMENT ${literal(importOrigin(parts))} AS\nSELECT ${columns.map((c) => importColumn(c).sql).join(',\n  ')}\nFROM ${parts.map(quoted).join('.')}`;
}

// Tables in the import schema of a source with their comment: Map name -> comment.
const importedTables = async (source) => new Map(!importSchema(source) ? [] : (await rows(`SELECT table_name, comment FROM system.metadata.table_comments WHERE catalog_name = ${literal(ICEBERG)} AND schema_name = ${literal(importSchema(source))}`))
  .filter(([table]) => !notYetSaved(ICEBERG, importSchema(source), table)));

async function targetState(parts, tables) {
  const name = parts[2];
  if (!tables.has(name)) return { exists: false };
  if (tables.get(name) !== importOrigin(parts)) return { exists: true, foreign: true };
  const current = (await snapshots(`${ICEBERG}.${ident(importSchema(parts[0]))}`, name)).find((snapshot) => snapshot[8]);
  return { exists: true, id: current?.[0], at: current?.[1], total: Number(current?.[3] ?? 0) };
}

const kindIcon = (kind) => icon({ files: 'file', api: 'api' }[kind] || 'database');
const KINDS = { database: 'Datenbank', files: 'Dateien', api: 'API' };
function accessText({ kind, loads, importSchema: schema }) {
  if (kind === 'files' && schema) return KINDS.files;
  const loaded = Object.keys(loads || {}).length > 0;
  if (kind && kind !== 'database') return KINDS[kind];
  return `${KINDS.database} · direkt abfragbar${loaded ? ' · zusätzlich importiert' : ''}`;
}

// A shared table that a loader or dbt fills from a source: link and its last change, as far as this person may read it.
async function loadedTable(address) {
  const [schema, table] = address.split('.'), state = await tableState(address);
  return { link: objectLink('table', ICEBERG, schema, table), text: state ? `${state.at.toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' })} · ${lineCount(state.total)}` : 'Noch nicht geladen' };
}
// "Dez. 2025 bis Nov. 2026": what the rows cover, from the partitions of the table (`period` in sources.json: the column with the time).
async function tablePeriod(address, column) {
  const [schema, table] = address.split('.'), at = (end) => `data.${ident(column)}.${end}`;
  const [[first, last]] = await rows(`SELECT CAST(min(${at('min')}) AS date), CAST(max(${at('max')}) AS date) FROM ${ICEBERG}.${ident(schema)}.${ident(`${table}$partitions`)}`);
  const month = (day) => new Date(`${day}T12:00:00`).toLocaleDateString('de-DE', { month: 'short', year: 'numeric' });
  return first ? `${month(first)} bis ${month(last)}` : '';
}
// Last change and rows of an Iceberg table, null if there is none or this person may not read it.
async function tableState(address) {
  const [schema, table] = address.split('.');
  const current = (await snapshots(`${ICEBERG}.${ident(schema)}`, table).catch(() => [])).find((snapshot) => snapshot[8]);
  return current ? { at: utc(current[1]), total: Number(current[3] ?? 0) } : null;
}

const stateText = (state) => !state.exists ? 'Noch nicht importiert' : state.foreign ? 'Zielname belegt' : `${when(state.at)} · ${count(state.total)} Zeilen`;

function sourcesHead(title, text, ...about) {
  $('sources-title').textContent = title;
  $('sources-text').textContent = text;
  $('sources-info').replaceChildren(...(about.length ? [info(title, ...about)] : []));
}

async function showSources(parts = []) {
  const version = ++sourcesVersion;
  const step = { datei: 'file', neu: 'choice', datenbank: 'database', api: 'api' }[parts[0]];   // reserved as names of sources (databases.py)
  const table = !step && parts.length === 3, file = step === 'file', one = !step && parts.length === 1 ? parts[0] : null;
  $('sources-title').classList.toggle('name-of-object', table);
  if (table) {
    sourcesHead(parts[2], `Nach Iceberg importieren · ${sourceInfo(parts[0]).title} (${parts[0]})`);
    showPath(['Quellen', '#/sources'], [sourceInfo(parts[0]).title, `#/sources/${encodeURIComponent(parts[0])}`], [parts[2], importHref(...parts), 'Nach Iceberg importieren', 'table']);
  } else if (one) {
    sourcesHead(sourceInfo(one).title, '');
    showPath(['Quellen', '#/sources'], [sourceInfo(one).title, `#/sources/${encodeURIComponent(one)}`]);
  } else if (file) {
    sourcesHead('Datei hochladen', 'Aus der Datei wird eine Tabelle, die du abfragen und auswerten kannst.');
    showPath(['Quellen', '#/sources'], ['Quelle hinzufügen', ADD_HREF], ['Datei hochladen', UPLOAD_HREF]);
  } else if (step) {
    const adding = step === 'choice' || parts[1] === 'neu';
    sourcesHead(adding ? (step === 'api' ? 'API verbinden' : 'Quelle hinzufügen') : step === 'api' ? 'API' : 'Datenbank', '');
    showPath(['Quellen', '#/sources'], ...(step === 'choice' ? [['Quelle hinzufügen', ADD_HREF]] : adding ? [['Quelle hinzufügen', ADD_HREF], step === 'api' ? ['API', apiHref('neu')] : [databaseTypes.find(({ id }) => id === parts[2])?.title || 'Datenbank', databaseHref(...parts.slice(1))]]
      : step === 'api' ? [[parts[1], apiHref(parts[1]), 'API', 'api'], ...(parts[2] ? [['Adresse ändern', apiHref(...parts.slice(1))]] : [])]
      : [[parts[1], databaseHref(parts[1]), 'Datenbank', 'database'], ...(parts[2] ? [['Verbindung ändern', databaseHref(...parts.slice(1))]] : [])]));
  } else {
    sourcesHead('Quellen', '', 'Hier siehst du, woher die Daten kommen. Datenbanken fragst du direkt ab, Dateien und APIs nach dem Laden.', ...(canAddSource() ? [] : [' Neue Quellen fügt ein Admin hinzu.']), ' ',
      ...(componentUrl('docs') ? [el('a', { href: `${componentUrl('docs')}/quellen.html`, target: '_blank', rel: 'noreferrer' }, 'Anleitung', icon('external'))] : []));
  }
  $('sources-body').replaceChildren(message('lädt …'));
  let content;
  try { content = table ? await importPage(parts) : file ? await uploadPage() : step === 'choice' ? sourceChoice() : step === 'api' ? await apiPage(parts.slice(1)) : step ? await databasePage(parts.slice(1)) : one ? await sourcePage(one) : await sourceList(); } catch (error) { content = [message(readable(error), true)]; }
  if (version !== sourcesVersion) return;
  $('sources-body').replaceChildren(...content);
  // A result is shown once. Only forget it here, when it is really on screen.
  if (content.shown && content.shown.state !== 'RUNNING') imports.delete(parts.join('.'));
}

const isDatabase = ({ kind }) => !kind || kind === 'database';
const sourceHref = (source) => source.kind === 'api' && source.added && apiKey ? apiHref(source.name) : `#/sources/${encodeURIComponent(source.name)}`;
// Description, publisher and licence stand behind the small "i": whoever adds a source knows what it is.
function aboutSource({ title, description, publisher, license, link }) {
  const origin = [publisher && `Daten: ${publisher}`, license].filter(Boolean).join(', ');
  if (!description && !origin) return '';
  return info(title, ...(description ? [description] : []), ...(description && origin ? [el('br'), el('br')] : []), origin, ...(origin && link ? [' ', el('a', { href: link, target: '_blank', rel: 'noreferrer' }, 'Herkunft', icon('external'))] : []));
}

async function allSources() {
  const catalogs = (await rows('SHOW CATALOGS')).map(([c]) => c).filter((c) => c !== 'system' && c !== ICEBERG);
  const listed = sources.filter(({ name, kind }) => kind !== 'database' || catalogs.includes(name));
  const known = new Set(listed.map(({ name }) => name));
  return [...listed, ...catalogs.filter((name) => !known.has(name)).sort().map((name) => sourceInfo(name))];
}

// Overview: how to add a source, then one card per source. Tables, import and changes are on the page of the source.
async function sourceList() {
  const all = await allSources();
  const [databases, apis, ...cards] = await Promise.all([openConnections(), openApis(), ...all.map(sourceCard)]), open = [...databases, ...apis];
  if (!all.length && !open.length && !canAddSource()) return [message('Für dich ist keine Quelle freigegeben.')];
  const shown = (inside) => cards.filter((card, i) => card && Boolean(all[i].internal) === inside), internal = shown(true), own = [...open, ...shown(false)];
  return [...(canAddSource() ? [el('section', { className: 'add-source' }, el('h2', { textContent: 'Quelle hinzufügen' }), sourceWays()), ...(own.length ? [el('h2', { textContent: 'Verbundene Quellen' })] : [])] : []),
    el('div', { className: 'areas source-cards' }, ...own),
    ...(internal.length ? [el('details', { className: 'platform' }, el('summary', {}, icon('chevron'), 'Technische Quellen'), el('div', { className: 'areas source-cards' }, ...internal))] : [])];
}

// { tables: [[name, href, query parts]], note } for a card; null: nothing in it yet, so there is nothing to show.
async function sourceContent(source) {
  if (isDatabase(source)) {
    const tables = await rows(`SELECT table_schema, table_name FROM ${ident(source.name)}.information_schema.tables WHERE table_schema <> 'information_schema' ORDER BY 1, 2`);
    return { tables: tables.map(([schema, table]) => [table, catalogHref(source.name, schema, table), [source.name, schema, table]]), note: 'Direkt abfragbar' };
  }
  const upload = source.kind === 'files' && source.importSchema;
  const files = upload ? await uploads(source) : [], partial = files.filter((file) => file.partial).length;
  const addresses = upload ? files.filter((file) => !file.partial).map(({ table }) => `${source.importSchema}.${table}`) : Object.values(source.loads || {});
  if (!addresses.length && !partial) return null;
  const states = (await Promise.all(addresses.map((address) => tableState(address)))).filter(Boolean);
  const period = source.period && addresses.length ? await tablePeriod(addresses[0], source.period).catch(() => '') : '';
  const newest = states.reduce((last, { at }) => at > last ? at : last, null);
  return { tables: addresses.map((address) => { const [schema, table] = address.split('.'); return [table, catalogHref(ICEBERG, schema, table), [ICEBERG, schema, table]]; }),
    note: [period, newest ? `Geladen ${ago(newest)} · ${lineCount(states.reduce((sum, { total }) => sum + total, 0))}` : addresses.length ? 'Noch nicht geladen' : '', partial ? `${count(partial)} unvollständig` : ''].filter(Boolean).join(' · ') };
}

async function sourceCard(source) {
  let content, failed = '';
  const plan = await currentPlan(source);
  try { content = await sourceContent(source); } catch (error) { content = { tables: [], note: '' }; failed = `Antwortet nicht: ${readable(error)}`; }   // one source that does not answer must not hide the others
  if (!content) return null;
  const { tables, note } = content, href = sourceHref(source), stuck = source.lastRun && !source.lastRun.ok;
  if (stuck) failed = `${isDatabase(source) ? 'Letzter Import' : 'Letztes Laden'} fehlgeschlagen: ${source.lastRun.note}`;
  return el('section', { className: 'area source-card' },
    el('div', { className: 'with-info' }, el('h2', {}, kindIcon(source.kind), el('a', { href, textContent: source.title })), aboutSource(source)),
    el('p', { className: 'muted', textContent: [KINDS[source.kind || 'database'], plan ? scheduleText(plan) : '', note].filter(Boolean).join(' · ') }),
    failed ? el('p', { className: 'notice error', textContent: failed }) : '',
    el('ul', { className: 'objects' }, ...tables.slice(0, 3).map(([name, to]) => el('li', {}, el('a', { href: to }, icon('table'), el('span', { textContent: name })))),
      ...(tables.length > 3 ? [el('li', {}, el('a', { href, className: 'more', textContent: `${count(tables.length - 3)} weitere` }))] : [])),
    el('div', { className: 'starts' }, tables.length === 1 ? queryAction('button', ...tables[0][2]) : '', ...(stuck ? [el('a', { className: 'button', href: scheduleHref(source.name), textContent: 'Zeitplan prüfen' })] : []),
      el('a', { className: 'button', href, textContent: 'Details' })));
}

// Page of one source: everything about it, with the actions for each table.
async function sourcePage(name) {
  const source = (await allSources()).find((one) => one.name === name);
  if (!source) return [message('Diese Quelle gibt es nicht, oder sie ist für dich nicht freigegeben.', true)];
  if (source.kind === 'api' && source.added && apiKey) return apiPage([name]);
  const period = source.period && await tablePeriod(Object.values(source.loads)[0], source.period).catch(() => '');
  sourcesHead(source.title, [accessText(source), period].filter(Boolean).join(' · '));
  const origin = [source.publisher && `Daten: ${source.publisher}`, source.license].filter(Boolean).join(', ');
  const list = await (isDatabase(source) ? databaseTables(source) : source.kind === 'files' && source.importSchema ? uploadedTables(source) : loadedParts(source));
  const actions = [...(source.added && databaseTypes.length ? [el('a', { className: 'button', href: databaseHref(name), textContent: 'Bearbeiten' })] : []),
    ...(isDatabase(source) ? [el('a', { className: 'button', href: catalogHref(name) }, icon('database'), 'Im Katalog öffnen')] : []),
    ...(source.kind === 'files' && source.importSchema ? [el('a', { className: 'button', href: UPLOAD_HREF }, icon('file'), 'Datei hochladen')] : [])];
  const schedule = isDatabase(source) && source.added && databaseTypes.length ? await databaseSchedule(name).catch((error) => [message(readable(error), true)]) : source.schedule && !source.added ? [await scheduleLine(source)] : [];
  return [...(actions.length ? [el('div', { className: 'import-action' }, ...actions)] : []), list || message('Noch nichts geladen.'), ...schedule,
    ...(source.description || origin ? [el('p', { className: 'source-about muted' }, [source.description, origin].filter(Boolean).join(' '), ...(source.link ? [' ', el('a', { href: source.link, target: '_blank', rel: 'noreferrer' }, 'Herkunft', icon('external'))] : []))] : [])];
}

// Files or an API: only what the loader brought into the lakehouse can be queried.
async function loadedParts({ loads }) {
  const parts = Object.entries(loads);
  if (!parts.length) return null;
  return grid(['Inhalt', 'Tabelle im Lakehouse', 'Zuletzt geladen', ''], await Promise.all(parts.map(async ([part, address]) => {
    const { link, text } = await loadedTable(address);
    return [part, link, text, queryAction('link', ICEBERG, ...address.split('.'))];
  })));
}

async function databaseTables({ name, loads = {} }) {
  const schemaName = importSchema(name);
  const tables = await rows(`SELECT table_schema, table_name FROM ${ident(name)}.information_schema.tables WHERE table_schema <> 'information_schema' ORDER BY 1, 2`);
  if (!tables.length) return message('Keine freigegebenen Tabellen.');
  const [writable, imported] = await Promise.all([schemaName ? writableSchemas([schemaName]) : [], importedTables(name)]);
  return grid(['Freigegebene Tabelle', 'Schema', 'Stand im Lakehouse', ''], await Promise.all(tables.map(async ([schema, table]) => {
    const address = loads[`${schema}.${table}`];
    if (!schemaName) {
      const loaded = address && await loadedTable(address);
      return [objectLink('table', name, schema, table), schema, loaded ? el('span', { className: 'loaded' }, loaded.link, loaded.text) : 'Nur in der Quelle', queryAction('link', name, schema, table)];
    }
    const state = await targetState([name, schema, table], imported);
    const status = state.exists && !state.foreign ? el('a', { href: catalogHref(ICEBERG, schemaName, table), textContent: stateText(state) }) : stateText(state);
    return [objectLink('table', name, schema, table), schema, status,
      el('span', { className: 'row-actions' }, writable.length
        ? el('a', { href: importHref(name, schema, table), textContent: state.exists && !state.foreign ? 'Neu importieren' : 'Nach Iceberg importieren' }) : '', queryAction('link', name, schema, table))];
  })));
}

async function importPage(parts) {
  const key = parts.join('.');
  const schema = importSchema(parts[0]);
  const from = parts.map(quoted).join('.');
  const [columns, preview, total, tables] = await Promise.all([
    rows(`DESCRIBE ${from}`), query(`SELECT * FROM ${from} LIMIT 20`), rows(`SELECT count(*) FROM ${from}`), importedTables(parts[0])]);
  const state = await targetState(parts, tables);
  const target = parts[2];
  const sql = schema && importSql(parts, columns, state.exists);
  const denied = state.foreign || !schema ? null : await rows(`EXPLAIN (TYPE VALIDATE) ${sql}`).then(() => null, readable);

  const facts = el('dl', { className: 'card facts import-facts' });
  const address = schema ? `${ICEBERG}.${schema}.${target}` : 'nicht eingerichtet';
  for (const [label, value] of [['Quelle', el('a', { href: catalogHref(...parts), textContent: key })], ['Zeilen in der Quelle', count(total[0][0])],
    ['Ziel', state.exists ? el('a', { href: catalogHref(ICEBERG, schema, target), textContent: address }) : address],
    ...(schema ? [['Stand im Ziel', stateText(state)], ['Zugriff auf die Kopie', sourceInfo(parts[0]).copyGroups ? `zuerst nur: ${sourceInfo(parts[0]).copyGroups.join(', ')}` : `nur Gruppen der Quelle: ${sourceInfo(parts[0]).groups.join(', ')}`]] : [])]) facts.append(el('dt', { textContent: label }), el('dd', {}, value));

  const out = [facts];
  const last = imports.get(key);
  out.shown = last;
  if (last && last.state !== 'RUNNING') {
    const box = el('div', { className: 'result-box', role: 'status' }, el('strong', { textContent: last.state === 'FINISHED' ? 'Importiert' : 'Nicht importiert' }), el('span', { textContent: last.text }));
    box.dataset.state = last.state;
    if (last.state === 'FINISHED') box.append(el('a', { href: catalogHref(ICEBERG, schema, target), textContent: 'Zieltabelle im Katalog öffnen' }), el('a', { href: catalogHref(ICEBERG, schema, target, 'history'), textContent: 'Verlauf' }));
    out.push(box);
  }
  if (!schema) out.push(message('Import nicht möglich: Für diese Quelle ist kein Zielschema eingerichtet.', true));
  else if (state.foreign) out.push(message(`${address} gibt es schon und stammt nicht aus diesem Import. Die Tabelle wird nicht überschrieben.`, true));
  else if (denied) out.push(message(denied, true));
  else {
    const busy = importRunning();
    const button = el('button', { className: 'primary', disabled: busy }, icon('download'), last?.state === 'RUNNING' ? 'Wird importiert …' : state.exists ? 'Neu importieren und ersetzen' : 'Nach Iceberg importieren');
    button.addEventListener('click', () => runImport(parts, sql, state));
    const hint = last?.state === 'RUNNING' ? 'Du kannst weiterarbeiten. Lass diese Seite im Browser geöffnet, bis der Import fertig ist.'
      : busy ? 'Ein anderer Import läuft noch.'
      : state.exists ? `Ersetzt den Stand vom ${when(state.at)} mit ${count(state.total)} Zeilen. Der alte Stand bleibt im Verlauf abfragbar.`
      : `Ziel: ${address}`;
    out.push(el('div', { className: 'import-action' }, button, el('span', { className: 'muted', textContent: hint })));
  }
  const asText = columns.filter((column) => importColumn(column).text).map(([name]) => name);
  if (asText.length) out.push(message(`Wird als Text gespeichert: ${asText.join(', ')}`));
  out.push(el('h2', { textContent: 'Vorschau' }), preview.rows.length
    ? grid(preview.columns.map((c) => c.name), preview.rows, preview.columns.map((c) => c.type)) : message('Die Tabelle in der Quelle ist leer.'));
  if (sql) out.push(el('details', { className: 'platform' }, el('summary', {}, icon('chevron'), 'SQL des Imports'), el('pre', { className: 'card ddl', textContent: sql })));
  return out;
}

async function runImport(parts, sql, shown) {
  if (importRunning()) return;
  const key = parts.join('.');
  const refresh = () => { if (page === 'sources' && location.hash === importHref(...parts)) showSources(parts); };
  imports.set(key, { state: 'RUNNING' });
  refresh();
  try {
    // The target may have changed since the page was shown (second tab, other person).
    const now = await targetState(parts, await importedTables(parts[0]));
    if (now.exists !== shown.exists || now.foreign || now.id !== shown.id) throw new Error('Das Ziel hat sich inzwischen geändert. Bitte den aktuellen Stand prüfen und neu starten.');
    const [[loaded]] = await rows(sql);
    imports.set(key, { state: 'FINISHED', text: `${count(loaded)} Zeilen${shown.exists ? `, vorher ${count(shown.total)}` : ''}.` });
    document.dispatchEvent(new Event('lakehouse-ddl'));
    loadTree();
  } catch (error) {
    imports.set(key, { state: 'FAILED', text: `${readable(error)}${shown.exists ? ' Der bisherige Stand ist unverändert.' : ''}` });
  }
  refresh();
}

// Trino ends a statement nobody waits for; leaving the page would cancel the import.
window.addEventListener('beforeunload', (event) => { if (importRunning()) event.preventDefault(); });
