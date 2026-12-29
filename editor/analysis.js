// Analysis: one library of reports and Superset dashboards, and the renderer of reports. Builder: reports.js.
// The server builds the SQL of a report from its checked definition and runs it as the signed-in person (reports.py).
const FORMATS = {
  text: (value) => value,
  number: (value) => Number(value).toLocaleString('de-DE', { maximumFractionDigits: 2 }),
  percent: (value) => Number(value).toLocaleString('de-DE', { style: 'percent', maximumFractionDigits: 1 }),
  eur: (value) => Number(value).toLocaleString('de-DE', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 }),
  date: (value) => new Date(`${value.slice(0, 10)}T00:00:00`).toLocaleDateString('de-DE'),
  month: (value) => new Date(`${value.slice(0, 10)}T00:00:00`).toLocaleDateString('de-DE', { month: 'short', year: 'numeric' }),
  weekday: (value) => WEEKDAYS[Number(value) - 1] || value,   // 1 = Montag, as day_of_week in Trino
  hour: (value) => `${value} Uhr`,
};
const formatted = (column, value) => value == null ? '–' : FORMATS[column.format || 'text'](value);
let analysisVersion = 0;

const post = (url, body) => api(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const loadLibrary = () => api('/api/reports');   // never kept: what a person may see can change
const entryHref = (...parts) => `#/analysis/${parts.map(encodeURIComponent).join('/')}`;

const WIDGETS = {
  figures: { render: ({ columns }, [values]) => figureRow(columns, values) },
  columns: { render: ({ x, y, title, labels }, data) => columnChart(title, x, y, data, labels) },
  lines: { render: (widget, data) => lineChart(widget, data) },
  heatmap: { render: ({ x, y, value, title, labels }, data) => heatmap(title, x, y, value, data, labels) },
  table: { render({ columns }, data) {
    const node = grid(columns.map((c) => c.label), data.map((row) => row.map((value, i) => formatted(columns[i], value))));
    for (const tr of node.querySelectorAll('tr')) columns.forEach((c, i) => tr.cells[i].classList.toggle('num', Boolean(c.aggregate)));
    return node;
  } },
};

// Figures of a report: short, with the exact value as tooltip.
const figureRow = (columns, values) => el('div', { className: 'card pulse' }, ...columns.map((column, i) => el('div', {}, el('small', { textContent: column.label }),
  el('strong', { textContent: values[i] == null || !['number', 'eur'].includes(column.format) ? formatted(column, values[i]) : shortValue(column, values[i]), title: formatted(column, values[i]) }))));

// #/analysis/new/aus/<catalog>/<schema>/<table>: a report about this table, reached from the catalog.
async function showAnalysis([id, action, ...table] = []) {
  const version = ++analysisVersion;
  const body = $('analysis-body');
  const show = (title, about, ...actions) => {
    $('analysis-title').textContent = title;
    $('analysis-info').replaceChildren(...(about ? [info(title, about)] : []));
    $('analysis-actions').replaceChildren(...actions.filter(Boolean));
  };
  showPath([PAGE_TITLES.analysis, '#/analysis']);
  const about = id === 'new' && action === 'aus' && table.length === 3 ? table : null;
  if (about) { action = undefined; showOrigin(catalogHref(...about), 'Zurück zur Tabelle'); }
  else if (id) showOrigin('#/analysis', 'Zurück zur Übersicht');
  body.replaceChildren(message('lädt …'));
  try {
    let entry = null;
    if (!id) {
      show(PAGE_TITLES.analysis, 'Berichte stellst du hier ohne SQL zusammen, Dashboards mit mehreren Diagrammen in Superset. Du siehst nur, worauf du Zugriff hast.');
      const { entries, writable } = await loadLibrary();
      if (version !== analysisVersion) return;
      body.replaceChildren(...libraryPage(entries, writable));
      return;
    }
    const creates = id === 'new' || id === 'dashboard';
    const existing = creates ? action : id;   // #/analysis/new/<id>: use a report as template
    if (existing) entry = await api(`/api/reports/${encodeURIComponent(existing)}`);
    if (version !== analysisVersion) return;
    if (creates || action === 'edit') {
      if (action === 'edit' && !entry.mine) throw new Error('Diesen Eintrag kann nur bearbeiten, wer ihn angelegt hat.');
      const superset = id === 'dashboard' || (!creates && entry.kind === 'superset');
      show(superset ? (entry ? 'Eintrag ändern' : 'Superset-Dashboard hinzufügen') : creates ? 'Bericht erstellen' : 'Bericht bearbeiten');
      body.replaceChildren(await (superset ? dashboardForm(entry) : reportBuilder(entry, creates, about)));
      return;
    }
    const edit = (label) => entry.mine && el('a', { className: 'button', href: entryHref(id, 'edit'), textContent: label });
    if (entry.kind === 'superset') {
      show(entry.title, entry.description, edit('Eintrag ändern'), entry.url && toSuperset(`${entry.url}?edit=true`, 'Bearbeiten'), entry.url && toSuperset(entry.url, 'In Superset ansehen'));
      body.replaceChildren(el('p', { className: 'muted', textContent: state(entry) }), message(entry.url
        ? 'Dieses Dashboard öffnet sich in Superset.' : 'Superset ist nicht eingerichtet.'));
      return;
    }
    show(entry.title, entry.description, edit('Bearbeiten'), entry.access && !entry.mine && el('a', { className: 'button', href: entryHref('new', id), textContent: 'Als Vorlage verwenden' }), entry.access && pinButton(() => ({ kind: 'report', id })));
    if (!entry.access) { body.replaceChildren(message('Du hast keinen Zugriff auf die Daten dieses Berichts.', true)); return; }
    body.replaceChildren(el('p', { className: 'muted', textContent: state(entry) }), ...reportView(entry.body, { id }));
  } catch (error) { if (version === analysisVersion) { show(id ? 'Nicht verfügbar' : PAGE_TITLES.analysis); body.replaceChildren(message(readable(error), true)); } }
}

const toSuperset = (href, text) => el('a', { className: 'button', href, target: '_blank', rel: 'noreferrer', title: 'Öffnet in einem neuen Tab' }, text, icon('external'));
const standing = ({ builtin, mine, shared, author, access }) => [builtin ? 'Vorbereitet' : mine ? (shared ? 'Von dir veröffentlicht' : 'Privat') : `Veröffentlicht von ${author}`,
  access === false ? 'kein Zugriff auf die Daten' : ''].filter(Boolean).join(' · ');
const state = (entry) => `${entry.kind === 'superset' ? 'Superset-Dashboard' : 'Bericht'} · ${standing(entry)}`;

// The overview: the two ways to build something, then what exists, reports before Superset dashboards.
function libraryPage(entries, writable) {
  const superset = componentUrl('superset');
  const reports = entries.filter((entry) => entry.kind !== 'superset'), dashboards = entries.filter((entry) => entry.kind === 'superset');
  const way = (symbol, title, text, ...actions) => el('section', { className: 'area way' }, el('h2', {}, symbol, title), el('p', { textContent: text }),
    el('div', { className: 'area-links' }, ...actions.filter(Boolean)));
  const list = (title, about, items, empty) => el('section', { className: 'library' }, el('div', { className: 'with-info' }, el('h2', { textContent: title }), info(title, about)),
    items.length ? el('div', { className: 'areas' }, ...items.map(entryCard)) : message(empty));
  const order = (entry) => entry.builtin ? 0 : entry.shared ? 1 : 2;   // prepared, published, private
  return [
    el('div', { className: 'ways' },
      way(icon('chart'), 'Berichte', 'Aus einer Tabelle, mit Kennzahlen, Diagramm und Filtern',
        writable && el('a', { className: 'button', href: '#/analysis/new' }, icon('plus'), 'Bericht erstellen')),
      ...(superset ? [way(componentIcon({ icon: 'superset' }), 'Dashboards', 'Mehrere Diagramme auf einer Seite, auch aus mehreren Tabellen',
        toSuperset(superset, 'Superset öffnen'), writable && el('a', { href: '#/analysis/dashboard', textContent: 'Dashboard eintragen' }))] : [])),
    list('Berichte', 'Veröffentlichte Berichte sehen alle, die die Daten lesen dürfen. Private siehst nur du.', [...reports].sort((a, b) => order(a) - order(b)), 'Noch keine Berichte, auf die du Zugriff hast.'),
    (superset || dashboards.length) && list('Dashboards aus Superset', 'Weitere Dashboards findest du in Superset.', dashboards, 'Noch kein Dashboard eingetragen.'),
  ].filter(Boolean);
}

// Every entry opens its page here first. The section already names the kind.
function entryCard(entry) {
  return el('a', { className: 'area dashboard-link', href: entryHref(entry.id) }, el('small', { className: 'muted', textContent: standing(entry) }),
    el('h3', { textContent: entry.title }), el('p', { textContent: entry.description }));
}

// target: { id } of a saved report or { definition } for the preview. selected is changed by the filters.
function reportView({ source, filters, widgets }, target, selected = {}) {
  for (const { column, value } of filters) if (value) selected[column] ??= value;
  const load = (part, index) => post('/api/reports/data', { ...target, part, index, selected: part === 'widget' ? selected : {} });
  let request = 0;
  const cards = widgets.map((widget) => {
    const content = el('div', { className: 'widget-body' }, message('lädt …'));
    return { widget, content, node: el('section', { className: 'widget' }, widget.title ? el('h2', { textContent: widget.title }) : '', content) };
  });
  function refresh() {
    const mine = ++request;
    cards.forEach(({ widget, content }, i) => {
      content.classList.add('loading');   // keeps the last state visible while new data loads
      load('widget', i).then(({ rows: data, cut }) => [data.length ? WIDGETS[widget.type].render(widget, data) : message('Keine Daten für diese Auswahl.'),
        ...(cut ? [message(`Nur die ersten ${count(data.length)} Zeilen. Mit einem Filter oder einer Kennzahl wird es weniger.`)] : [])],
      (error) => [message(readable(error), true)]).then((nodes) => {
        if (mine !== request) return;
        content.replaceChildren(...nodes);
        content.classList.remove('loading');
      });
    });
  }
  const bar = el('div', { className: 'filters' }, ...filters.map(({ column, label, all }, i) => {
    const option = (value) => el('option', { value, textContent: value });
    const select = el('select', {}, el('option', { value: '', textContent: all }), ...(selected[column] ? [option(selected[column])] : []));
    select.value = selected[column] || '';
    select.addEventListener('change', () => { selected[column] = select.value; refresh(); });
    load('filter', i).then(({ rows: list }) => select.append(...list.map(([value]) => value).filter((value) => value && value !== selected[column]).map(option)))
      .catch(() => { select.disabled = true; });   // the widgets show the reason
    return el('label', {}, label, select);
  }));
  refresh();
  return [...(filters.length ? [bar] : []), ...cards.map((card) => card.node)];
}
