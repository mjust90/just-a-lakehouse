// Start page: key figures, three work areas (what can I do here), then real content for them: the insight the person chose (insight.js) and questions
// to try or the tables updated last. No explanations of the platform.
// No order between the areas: a connected source can be queried directly, without storing it as a table first.
function renderHome() {
  const failed = failedQuery();
  const list = queryHistory().filter((entry) => entry.sql !== failed?.sql).slice(0, 3);   // the failed one is above
  renderPulse(failed);
  $('home-recent-section').hidden = !list.length;
  $('recent').replaceChildren(...list.map(queryRow));
  renderObjects();   // search.js
  renderFresh();
  const library = loadLibrary();
  renderInsight(library);   // insight.js
  const start = (href, symbol, text) => el('a', { className: 'button', href }, icon(symbol), text);
  $('start-sources').replaceChildren(...(!canAddSource() ? [start('#/sources', 'source', 'Quellen ansehen')] : [el('span', { className: 'muted', textContent: 'Hinzufügen:' }),
    ...(databaseTypes.length ? [start(ADD_HREF, 'database', 'Datenbank')] : []), ...(uploadSource() ? [start(UPLOAD_HREF, 'file', visit ? 'Beispieldatei' : 'Datei')] : []), ...(apiKey ? [start(apiHref('neu'), 'api', 'API')] : [])]));
  library.then(({ entries }) => {
    const readable = entries.filter(({ access }) => access !== false);
    $('objects-analysis').replaceChildren(...readable.slice(0, 6).map(({ id, title }) => el('li', {}, el('a', { href: entryHref(id) }, icon('chart'), el('span', { textContent: title })))));
  }).catch(() => {});
}

// Figures about the data. One small metadata read per table, so it is kept for two minutes and left out for very large catalogs.
const PULSE = { tables: 100, batch: 25, age: 120000 };
let updates = null;
document.addEventListener('lakehouse-ddl', () => { updates = null; });
function tableUpdates() {
  if (!updates || Date.now() - updates.at > PULSE.age) {
    updates = { at: Date.now(), list: readUpdates() };
    updates.list.catch(() => { updates = null; });
  }
  return updates.list;
}

async function readUpdates() {
  const tables = (await searchIndex.loadTables()).filter((t) => t.catalog === ICEBERG && !t.view);
  if (tables.length > PULSE.tables) return null;
  const found = [];
  for (let start = 0; start < tables.length; start += PULSE.batch) {
    found.push(...await rows(tables.slice(start, start + PULSE.batch).map(({ schema, name }, i) =>
      `SELECT ${start + i}, CAST(max(committed_at) AT TIME ZONE 'UTC' AS varchar), max_by(element_at(summary, 'total-records'), committed_at), max_by(element_at(summary, 'total-files-size'), committed_at) FROM ${ICEBERG}.${ident(schema)}.${ident(`${name}$snapshots`)}`).join('\nUNION ALL\n')));
  }
  return found.filter(([, at]) => at).map(([i, at, total, size]) => ({ ...tables[i], at: utc(at), total: Number(total ?? 0), size: Number(size ?? 0) })).sort((a, b) => b.at - a.at);
}

// My newest failed query of the last 7 days, unless the same statement went through later.
function failedQuery() {
  const seen = new Set();
  for (const entry of queryHistory()) {
    if (seen.has(entry.sql)) continue;
    seen.add(entry.sql);
    if (entry.state === 'FAILED' && Date.now() - entry.at < 7 * 864e5) return entry;
  }
  return null;
}

function ago(date) {
  const minutes = Math.round((Date.now() - date) / 6e4);
  const [n, unit] = minutes < 60 ? [minutes, 'minute'] : minutes < 1440 ? [Math.round(minutes / 60), 'hour'] : [Math.round(minutes / 1440), 'day'];
  return n < 1 ? 'gerade eben' : new Intl.RelativeTimeFormat('de', { numeric: 'auto' }).format(-n, unit);
}

const tableLink = ({ schema, name }) => el('a', { href: catalogHref(ICEBERG, schema, name), textContent: `${schema}.${name}`, title: `${ICEBERG}.${schema}.${name}` });

// Key figures about what this person may see, and whatever needs attention: an import, a source that does not load, my last failed query.
let pulseVersion = 0;
async function renderPulse(failed) {
  const version = ++pulseVersion;
  const figure = (label, value, note, title = '') => el('div', {}, el('small', { textContent: label }), el('strong', { textContent: value, title }), el('span', { className: 'muted', textContent: note }));
  const alert = (label, main, note) => el('div', { className: 'attention' }, el('small', { textContent: label }), main, el('span', { className: 'muted', textContent: note }));
  const alerts = [];
  const open = [...imports].find(([, entry]) => entry.state !== 'FINISHED');
  if (open) alerts.push(alert('Import', el('a', { href: importHref(...open[0].split('.')), textContent: open[0] }), open[1].state === 'RUNNING' ? 'läuft' : 'fehlgeschlagen'));
  const stuck = sources.find(({ lastRun }) => lastRun && !lastRun.ok);
  if (stuck) alerts.push(alert('Quelle lädt nicht', el('a', { href: '#/sources', textContent: stuck.title }), stuck.lastRun.note));
  if (failed) {
    const again = el('button', { className: 'link', textContent: failed.sql.replace(/\s+/g, ' ').trim().slice(0, 200), title: failed.sql.slice(0, 600) });
    again.addEventListener('click', () => openQuery({ title: failed.title, sql: failed.sql, catalog: failed.catalog, schema: failed.schema, from: failed.from }));
    alerts.push(alert('Fehlgeschlagene Abfrage', again, ago(failed.at)));
  }
  const show = (...figures) => { const all = [...figures.filter(Boolean), ...alerts]; $('pulse').hidden = !all.length; $('pulse').replaceChildren(...all); };
  const loading = (...labels) => show(...labels.map((label) => figure(label, '…', '')));
  loading('Tabellen und Views', 'Zeilen', 'Datenmenge', 'Letzte Aktualisierung');

  const [index, list] = await Promise.all([searchIndex.loadTables().catch(() => null), tableUpdates().catch(() => null)]);   // the page works without them
  if (version !== pulseVersion) return;
  const schemas = new Set(index?.filter(({ catalog }) => catalog === ICEBERG).map(({ schema }) => schema)).size, connected = new Set(index?.filter(({ catalog }) => catalog !== ICEBERG).map(({ catalog }) => catalog)).size;
  const total = (key) => list.reduce((sum, table) => sum + table[key], 0);
  const plural = (n, one, many) => `${count(n)} ${n === 1 ? one : many}`;
  show(index && figure('Tabellen und Views', count(index.length), `in ${plural(schemas, 'Schema', 'Schemas')}${connected ? ` und ${plural(connected, 'Datenbank', 'Datenbanken')}` : ''}`),
    list?.length && figure('Zeilen', shortValue({}, total('total')), `in ${plural(list.length, 'Tabelle', 'Tabellen')} im Lakehouse`, count(total('total'))),
    list?.length && figure('Datenmenge', bytes(total('size')), 'komprimiert gespeichert'),
    list?.length && figure('Letzte Aktualisierung', ago(list[0].at), `${list[0].schema}.${list[0].name}`, list[0].at.toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' })));
}

// Questions to try for people who use the data; a click opens the statement in the SQL editor and answers it. All use one table, so one check of the rights is enough.
const TRY = { schema: 'auswertung', table: 'bahn_puenktlichkeit' };
const QUESTIONS = [
  { title: 'Welcher große Bahnhof ist am pünktlichsten?', note: 'Bahnhöfe ab 100.000 Halten im Jahr', sql: `SELECT bahnhof,
       CAST(100.0 * sum(puenktlich) / sum(halte) AS decimal(4, 1)) AS puenktlich_prozent,
       sum(halte) AS halte
FROM lakehouse.auswertung.bahn_puenktlichkeit
GROUP BY bahnhof
HAVING sum(halte) >= 100000
ORDER BY puenktlich_prozent DESC
LIMIT 10` },
  { title: 'Bei welchem Wetter verspäten sich Züge?', note: 'Hitze, Schnee, Sturm und Regen im Vergleich', sql: `SELECT wetterlage,
       CAST(100.0 * sum(puenktlich) / sum(halte) AS decimal(4, 1)) AS puenktlich_prozent,
       CAST(100.0 * sum(ausgefallen) / sum(halte) AS decimal(4, 1)) AS ausgefallen_prozent,
       sum(halte) AS halte
FROM lakehouse.auswertung.bahn_puenktlichkeit
GROUP BY wetterlage
ORDER BY puenktlich_prozent` },
  { title: 'Wann ist der Fernverkehr am pünktlichsten?', note: 'ICE, IC und andere Fernzüge nach Uhrzeit', sql: `SELECT stunde,
       CAST(100.0 * sum(puenktlich) / sum(halte) AS decimal(4, 1)) AS puenktlich_prozent,
       sum(halte) AS halte
FROM lakehouse.auswertung.bahn_puenktlichkeit
WHERE zugart = 'Fernverkehr'
GROUP BY stunde
ORDER BY stunde` },
  { title: 'An welchen Tagen fielen die meisten Züge aus?', note: 'Die zehn Tage mit dem höchsten Anteil', sql: `SELECT datum,
       CAST(100.0 * sum(ausgefallen) / sum(halte) AS decimal(4, 1)) AS ausgefallen_prozent,
       sum(ausgefallen) AS ausgefallen,
       sum(halte) AS halte
FROM lakehouse.auswertung.bahn_puenktlichkeit
GROUP BY datum
ORDER BY ausgefallen_prozent DESC
LIMIT 10` },
];

function questionRow({ title, note, sql }) {
  const from = '#/home';
  const button = el('button', { className: 'link', textContent: title });
  // Asked before: back to that tab and its result instead of a second one.
  button.addEventListener('click', () => openQuery({ title, sql, catalog: ICEBERG, schema: TRY.schema, from }, !tabs.some((tab) => tab.from === from && tab.sql === sql)));
  return el('li', {}, icon('terminal'), button, el('span', { className: 'muted', textContent: note }));
}

// Next to the insight: questions to try for people who use the data and may read the table, otherwise the tables updated last.
let freshVersion = 0;
async function renderFresh() {
  const version = ++freshVersion;
  const index = canAddSource() && !visit ? [] : await searchIndex.loadTables().catch(() => []);
  const ask = index.some(({ catalog, schema, name }) => catalog === ICEBERG && schema === TRY.schema && name === TRY.table);
  const list = ask ? QUESTIONS : await tableUpdates().catch(() => null);
  if (version !== freshVersion) return;
  $('home-tables').hidden = !list?.length;
  $('home-tables-title').textContent = ask ? 'Beispielabfragen' : 'Zuletzt aktualisiert';
  $('fresh').classList.toggle('questions', ask);
  $('fresh').replaceChildren(...(ask ? list.map(questionRow) : (list || []).slice(0, 5).map((table) => el('li', {}, icon('table'), tableLink(table),
    el('span', { className: 'muted', textContent: `${ago(table.at)} · ${lineCount(table.total)}` })))));
}
