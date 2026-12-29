// Insight on the start page: one report or the result of one query, chosen by the person, or nothing.
// Without a choice it is the first report with a chart. The choice stays in this browser like the query tabs (remember, app.js).
// A query runs again whenever the start page needs it, so only a plain SELECT can be chosen (viewSelect, app.js).
const INSIGHT = { age: 120000, rows: 60, table: 8, queries: 8 };
const INSIGHT_VIEWS = { table: 'Tabelle', columns: 'Balken', lines: 'Linien' };
const insightChoice = () => { const { insight } = remembered(); return insight && (['none', 'report'].includes(insight.kind) || (insight.kind === 'query' && viewSelect(insight.sql))) ? insight : null; };
const sameQuery = (a, b) => a.sql === b.sql && a.catalog === b.catalog && a.schema === b.schema;
let insightVersion = 0;
let insightLoaded = null;   // { key, at, content }: kept as long as the key figures, a failed one as well
let insightOpen = false;

function chooseInsight(choice, show = false) {
  remember('insight', choice);
  if (!show) return renderInsight();
  insightOpen = false;
  location.hash = '#/home';
  setTimeout(() => $('insight').scrollIntoView({ block: 'center' }), 60);   // after route()
}

const pinButton = (choice) => {
  const button = el('button', { type: 'button' }, icon('home'), 'Auf Startseite zeigen');
  button.addEventListener('click', () => chooseInsight(choice(), true));
  return button;
};

// Runs a SELECT and stops it as soon as there are enough rows.
async function firstRows({ sql, catalog, schema }, limit) {
  let result = await api('/api/trino/v1/statement', { method: 'POST', headers: { 'Content-Type': 'text/plain; charset=utf-8', 'X-Trino-Catalog': catalog, 'X-Trino-Schema': schema }, body: sql });
  let columns = [];
  const found = [];
  while (true) {
    if (result.error) throw new Error(result.error.message);
    if (result.columns) columns = result.columns;
    found.push(...(result.data || []));
    if (!result.nextUri) break;
    if (found.length > limit) { api(result.nextUri, { method: 'DELETE' }).catch(() => {}); break; }
    result = await api(result.nextUri);
  }
  return { columns, rows: found.slice(0, limit), more: found.length > limit };
}

async function loadReport({ id }) {
  const { title, body, access, kind } = await api(`/api/reports/${encodeURIComponent(id)}`);
  if (kind === 'superset' || access === false) throw new Error('Du hast keinen Zugriff auf die Daten dieses Berichts.');
  const chart = body.widgets.findIndex(({ type }) => !['table', 'figures'].includes(type)), at = chart < 0 ? body.widgets.length - 1 : chart;   // the table is the last one
  const selected = Object.fromEntries(body.filters.filter(({ value }) => value).map(({ column, value }) => [column, value]));
  const load = (index) => post('/api/reports/data', { id, part: 'widget', index, selected }).then(({ rows: found }) => found);
  const [data, figures] = await Promise.all([load(at), body.widgets[0].type === 'figures' ? load(0) : null]);
  return { id, title, widget: body.widgets[at], data, figures: figures && data.length ? figureRow(body.widgets[0].columns, figures[0]) : '' };
}

// Without a choice: the first report with a chart that has data.
async function firstReport(reports) {
  for (const { id } of reports.slice(0, 3)) {
    const found = await loadReport({ id }).catch(() => null);
    if (found?.data.length && found.widget.type !== 'table') return found;
  }
  return null;
}

// First column as axis, first numeric column after it as value.
function drawable({ columns, rows: list, more }) {
  const y = columns.findIndex(({ type }, i) => i && isNumeric(type));
  if (y < 0 || more || list.length < 2) return null;
  const x = { label: columns[0].name, format: columns[0].type === 'date' ? 'date' : 'text' };
  return { title: `${columns[y].name} nach ${columns[0].name}`, x, y: { label: columns[y].name, format: 'number' }, data: list.map((row) => [row[0] === null ? '–' : cell(row[0]), row[y]]) };
}

function insightQuery(result, view) {
  const { columns, rows: list, more } = result, chart = drawable(result);
  if (!list.length) return [message('Die Abfrage liefert keine Zeilen.')];
  if (list.length === 1 && columns.length === 1 && !more) {
    return [el('div', { className: 'card insight-value' }, el('strong', { textContent: isNumeric(columns[0].type) && list[0][0] !== null ? FORMATS.number(list[0][0]) : cell(list[0][0]) }), el('span', { className: 'muted', textContent: columns[0].name }))];
  }
  if (chart && view === 'columns') return [columnChart(chart.title, chart.x, chart.y, chart.data)];
  if (chart && view === 'lines') return [lineChart({ title: chart.title, x: chart.x, y: chart.y }, chart.data)];
  return [grid(columns.map(({ name }) => name), list.slice(0, INSIGHT.table), columns.map(({ type }) => type)),
    ...(list.length > INSIGHT.table ? [message(`Die ersten ${INSIGHT.table} Zeilen. Alle siehst du, wenn du die Abfrage öffnest.`)] : [])];
}
const viewOf = (choice, result) => { const chart = result && drawable(result); return !chart ? 'table' : choice.view || (result.columns.length === 2 ? 'columns' : 'table'); };

// Queries that can be chosen: the current one, then the last different ones that went through.
function insightQueries(choice) {
  const list = choice?.kind === 'query' ? [choice] : [];
  for (const { title, sql, catalog, schema, state } of queryHistory()) {
    if (list.length >= INSIGHT.queries) break;
    if (state === 'FINISHED' && viewSelect(sql) && !list.some((entry) => sameQuery(entry, { sql, catalog, schema }))) list.push({ kind: 'query', title, sql, catalog, schema });
  }
  return list;
}

function insightForm(choice, reports, content) {
  const queries = insightQueries(choice);
  const shown = choice || (content ? { kind: 'report', id: content.id } : { kind: 'none' });
  const option = (value, textContent) => el('option', { value, textContent });
  const part = (label, options) => options.length ? [el('optgroup', { label }, ...options)] : [];
  const select = el('select', { id: 'insight-select' }, option('none', 'Nichts anzeigen'),
    ...part('Berichte', reports.map(({ id, title }) => option(`report:${id}`, title))),
    ...part('Letzte Abfragen', queries.map(({ title, sql }, i) => option(`query:${i}`, `${title}: ${sql.replace(/\s+/g, ' ').trim().slice(0, 60)}`))));
  select.value = shown.kind === 'none' ? 'none' : shown.kind === 'report' ? `report:${shown.id}` : 'query:0';
  select.addEventListener('change', () => {
    const [kind, ...rest] = select.value.split(':');
    if (kind === 'none') insightOpen = false;
    Promise.resolve(chooseInsight(kind === 'query' ? queries[Number(rest[0])] : kind === 'report' ? { kind, id: rest.join(':') } : { kind })).then(() => $(kind === 'none' ? 'insight-add' : 'insight-select')?.focus());
  });
  const fields = [el('label', {}, 'Anzeigen', select)];
  if (shown.kind === 'query' && content?.result && drawable(content.result)) {
    const view = el('select', { id: 'insight-view' }, ...Object.entries(INSIGHT_VIEWS).map(([value, label]) => option(value, label)));
    view.value = viewOf(shown, content.result);
    view.addEventListener('change', () => Promise.resolve(chooseInsight({ ...shown, view: view.value })).then(() => $('insight-view')?.focus()));
    fields.push(el('label', {}, 'Als', view));
  }
  return el('div', { className: 'filters insight-form' }, ...fields);
}

async function renderInsight(library = loadLibrary()) {
  const version = ++insightVersion;
  const reports = await library.then(({ entries }) => entries.filter(({ access, kind }) => access !== false && kind !== 'superset')).catch(() => []);
  if (version !== insightVersion) return;
  const choice = insightChoice(), off = choice?.kind === 'none';
  const key = !choice ? 'first' : choice.kind === 'query' ? JSON.stringify([choice.sql, choice.catalog, choice.schema]) : `${choice.kind}:${choice.id}`;
  if (!off && (insightLoaded?.key !== key || Date.now() - insightLoaded.at > INSIGHT.age)) {
    insightLoaded = { key, at: Date.now(), content: (!choice ? firstReport(reports) : choice.kind === 'query' ? firstRows(choice, INSIGHT.rows).then((result) => ({ result })) : loadReport(choice)).catch((error) => ({ error })) };
  }
  const head = (title, open) => {
    $('insight-title').textContent = title;
    $('insight-open').replaceChildren(...(open ? [open] : []));
    $('insight-edit').setAttribute('aria-expanded', insightOpen);
  };
  const link = (id) => el('a', { id: 'insight-link', href: entryHref(id), textContent: 'Bericht öffnen' });
  const queryLink = () => {
    const button = el('button', { id: 'insight-link', type: 'button', className: 'link', textContent: 'Abfrage öffnen' });
    button.addEventListener('click', () => openQuery({ title: choice.title, sql: choice.sql, catalog: choice.catalog, schema: choice.schema, from: '#/home' }));
    return button;
  };
  if (choice && !off) {   // a slow query must not leave the place empty
    $('insight').hidden = false;
    $('insight-add').hidden = true;
    if (choice.kind === 'query') head(choice.title, queryLink()); else head(reports.find(({ id }) => id === choice.id)?.title || 'Bericht');
    if ($('insight').dataset.key !== key) { $('insight-form').replaceChildren(...(insightOpen ? [insightForm(choice, reports)] : [])); $('insight-body').replaceChildren(message('lädt …')); }
  }
  const content = off ? null : await insightLoaded.content;
  if (version !== insightVersion) return;
  const nothing = off || !content;
  $('insight').dataset.key = key;
  $('insight').hidden = nothing && !insightOpen;
  $('insight-add').hidden = !$('insight').hidden || !(reports.length || insightQueries(null).length);
  $('insight-form').replaceChildren(...(insightOpen ? [insightForm(choice, reports, content)] : []));
  if (nothing) { head('Einblick'); $('insight-body').replaceChildren(message('Wähle einen Bericht oder eine deiner letzten Abfragen.')); return; }
  if (choice?.kind === 'query') {
    const view = content.result && viewOf(choice, content.result);
    if (view && view !== 'table') head(`${choice.title}: ${drawable(content.result).title}`, queryLink());
    $('insight-body').replaceChildren(...(content.error ? [message(readable(content.error), true)] : insightQuery(content.result, view)));
    return;
  }
  if (content.error) { $('insight-body').replaceChildren(message(`Dieser Bericht lässt sich nicht anzeigen. ${readable(content.error)}`, true)); return; }
  const { id, title, widget, data, figures } = content;
  head(`${title}: ${widget.title}`, link(id));
  const few = widget.type === 'table' ? data.slice(0, INSIGHT.table) : data;
  $('insight-body').replaceChildren(figures, ...(data.length ? [WIDGETS[widget.type].render(widget, few)] : [message('Dieser Bericht hat gerade keine Daten.')]),
    ...(few.length < data.length ? [message(`Die ersten ${few.length} Zeilen.`)] : []));
}

function toggleInsight(open) { insightOpen = open; renderInsight().then(() => { if (open) $('insight-select')?.focus(); }); }
$('insight-edit').addEventListener('click', () => toggleInsight(!insightOpen));
$('insight-add').addEventListener('click', () => toggleInsight(true));
