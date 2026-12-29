// Builder for reports (source, columns and measures, optional chart and filters, preview, save) and the form that
// registers a Superset dashboard by its ID. Everything is checked again on the server (reports.py).
const CALCULATIONS = { '': 'Wert (gruppiert)', sum: 'Summe', avg: 'Durchschnitt', min: 'Minimum', max: 'Maximum', count: 'Anzahl', share: 'Anteil an …' };
const FORMAT_NAMES = { text: 'Wie gespeichert', number: 'Zahl', percent: 'Prozent', eur: 'Euro', date: 'Datum', month: 'Monat', weekday: 'Wochentag (1 = Montag)', hour: 'Uhrzeit' };
const CHART_NAMES = { '': 'Kein Diagramm', columns: 'Balken', lines: 'Linien', heatmap: 'Heatmap' };
const isDate = (type) => /^(date|timestamp)/.test(type || '');
const drafts = new Map();   // address -> unsaved form, so that looking something up elsewhere loses nothing

const calculationsFor = (type) => isNumeric(type) ? Object.keys(CALCULATIONS) : isDate(type) ? ['', 'min', 'max', 'count'] : ['', 'count'];
const formatsFor = (type, aggregate) => aggregate === 'count' ? ['number'] : aggregate === 'share' ? ['percent', 'number'] : isNumeric(type) ? (aggregate ? ['number', 'eur'] : ['text', 'number', 'eur', ...(/int/.test(type) ? ['weekday', 'hour'] : [])]) : isDate(type) ? ['date', 'month'] : ['text'];
const autoLabel = ({ column, aggregate, of }) => aggregate === 'share' ? `Anteil ${column} an ${of}` : aggregate ? `${CALCULATIONS[aggregate]} ${column}` : column;
const columnKey = ({ column, aggregate = '', of }) => [column, aggregate, ...(aggregate === 'share' ? [of] : [])].join('/');
const labelOf = (c) => c.label.trim() || autoLabel(c);

function formFrom(entry, copy) {
  const form = { title: '', description: '', shared: false, source: null, columns: [], figures: [], chart: '', bars: true, x: '', group: '', y: '', filters: [], labels: {}, values: {} };
  if (!entry?.body) return form;
  const table = entry.body.widgets.find((w) => w.type === 'table'), chart = entry.body.widgets.find((w) => w.type in CHART_NAMES), figures = entry.body.widgets.find((w) => w.type === 'figures')?.columns || [], key = columnKey;
  // group: the lines of a line chart or the rows of a heatmap
  const [x, group, measure] = !chart ? [] : chart.type === 'heatmap' ? [chart.x, chart.y, chart.value] : [chart.x, chart.series, chart.y];
  const columns = [...table.columns];
  for (const c of [x, group, measure, ...figures].filter(Boolean)) if (!columns.some((other) => key(other) === key(c))) columns.push(c);
  return { ...form, title: copy ? `${entry.title} (Kopie)` : entry.title, description: entry.description, shared: copy ? false : entry.shared, source: entry.body.source,
    columns: columns.map(({ column, aggregate = '', format = 'text', label, of }) => ({ column, aggregate, format, label, of })),
    figures: figures.map(key), chart: chart?.type || '', bars: chart ? Boolean(chart.labels) : true, x: x ? key(x) : '', group: group ? key(group) : '', y: measure ? key(measure) : '',
    filters: entry.body.filters.map(({ column }) => column), labels: Object.fromEntries(entry.body.filters.map((f) => [f.column, f])),
    values: Object.fromEntries(entry.body.filters.map(({ column, value }) => [column, value])) };
}

function definitionOf(form) {
  if (!form.source) throw new Error('Bitte eine Datenquelle wählen.');
  if (!form.columns.length) throw new Error('Bitte mindestens eine Spalte wählen.');
  const columns = form.columns.map((c) => ({ column: c.column, label: labelOf(c), format: c.format, ...(c.aggregate ? { aggregate: c.aggregate } : {}), ...(c.aggregate === 'share' ? { of: c.of } : {}) }));
  const at = (key) => columns[form.columns.findIndex((c) => columnKey(c) === key)];
  const x = at(form.x), y = at(form.y), group = form.chart === 'columns' ? null : at(form.group);
  if (form.chart && (!x || !y)) throw new Error('Das Diagramm braucht eine gruppierte Spalte und eine Kennzahl.');
  if (form.chart === 'heatmap' && !group) throw new Error('Die Heatmap braucht zwei gruppierte Spalten.');
  if (group && group === x) throw new Error('Die Achsen des Diagramms brauchen verschiedene Spalten.');
  const chart = !form.chart ? [] : [{ type: form.chart, title: `${y.label} ${group ? `nach ${x.label} und ${group.label}` : `pro ${x.label}`}`.slice(0, 120), x, labels: form.bars,
    ...(form.chart === 'heatmap' ? { y: group, value: y } : { y, ...(group ? { series: group } : {}) }) }];
  return { source: form.source, filters: form.filters.map((column) => ({ column, label: form.labels[column]?.label.trim() || column, all: form.labels[column]?.all || 'Alle', value: form.values[column] || '' })),
    widgets: [...(form.figures.length ? [{ type: 'figures', columns: form.figures.map(at) }] : []), ...chart, { type: 'table', title: 'Werte', columns }] };
}

const field = (label, control, about) => el('label', { className: 'field' }, el('span', {}, label, about ? el('small', { className: 'muted', textContent: about }) : ''), control);
const choose = (id, options, value, change) => {
  const select = el('select', { id }, ...options.map(([key, text]) => el('option', { value: key, textContent: text })));
  select.value = value;
  select.addEventListener('change', () => change(select.value));
  return select;
};
const write = (id, value, change, props = {}) => {
  const input = el('input', { id, value, ...props });
  input.addEventListener('input', () => change(input.value));
  return input;
};
const shareField = (form, about) => {
  if (visit) return '';   // reports of the demo end with the visit
  const box = el('input', { type: 'checkbox', id: 'report-shared', checked: form.shared });
  box.addEventListener('change', () => { form.shared = box.checked; });
  return el('label', { className: 'check' }, box, el('span', {}, 'Mit anderen teilen', el('small', { className: 'muted', textContent: about })));
};

// Save, cancel and delete of both forms, with the answer of the server next to the buttons.
function formActions(entry, key, payload) {
  const note = el('div', { role: 'status' });
  const save = el('button', { className: 'primary', type: 'submit', textContent: 'Speichern' });
  const act = async (work) => {
    save.disabled = true;
    note.replaceChildren();
    try { const next = await work(); drafts.delete(key); location.hash = next; } catch (error) { note.replaceChildren(message(readable(error), true)); }
    save.disabled = false;
  };
  const remove = entry && el('button', { type: 'button', textContent: 'Löschen' });
  remove?.addEventListener('click', () => {
    if (confirm(`„${entry.title}“ löschen? Das lässt sich nicht rückgängig machen.`)) act(async () => { await api(`/api/reports/${entry.id}`, { method: 'DELETE' }); return '#/analysis'; });
  });
  const cancel = el('a', { className: 'button', href: entry ? entryHref(entry.id) : '#/analysis', textContent: 'Verwerfen' });
  cancel.addEventListener('click', () => drafts.delete(key));
  return { note, submit: () => act(async () => entryHref((await post(`/api/reports${entry ? `/${entry.id}` : ''}`, payload())).id)),
    node: el('div', { className: 'form-actions' }, note, el('div', { className: 'actions' }, remove || '', cancel, save)) };
}

// table: start with this one and a first column, so that the preview already shows something.
async function reportBuilder(source, copy, table) {
  const entry = copy ? null : source, key = location.hash;
  const fresh = !drafts.has(key), form = drafts.get(key) || formFrom(source, copy);
  if (fresh && table) form.source = table;
  drafts.set(key, form);
  const [tables] = await Promise.all([searchIndex.loadTables()]);
  const types = new Map();
  const describe = async () => { types.clear(); if (form.source) for (const [name, type] of await rows(`DESCRIBE ${form.source.map(ident).join('.')}`)) types.set(name, type); };
  await describe().catch(() => {});   // the preview and saving name the reason
  if (fresh && table && types.size) {
    const names = [...types.keys()], column = names.find((name) => /^varchar/.test(types.get(name))) || names.find((name) => isDate(types.get(name))) || names[0];
    form.columns = [{ column, aggregate: '', format: formatsFor(types.get(column), '')[0], label: '' }, { column, aggregate: 'count', format: 'number', label: 'Anzahl' }];
  }
  const actions = formActions(entry, key, () => ({ kind: 'report', title: form.title, description: form.description, shared: form.shared, body: definitionOf(form) }));
  const steps = el('div', { className: 'steps' }), preview = el('div', { className: 'preview' });
  const node = el('form', { className: 'builder' }, steps, preview, actions.node);
  node.addEventListener('submit', (event) => { event.preventDefault(); actions.submit(); });

  const groups = new Map();
  for (const t of tables) { const name = `${t.catalog}.${t.schema}`; groups.set(name, [...(groups.get(name) || []), t]); }
  const step = (title, about, ...content) => el('fieldset', {}, el('legend', {}, el('span', { className: 'with-info' }, title, about ? info(title, about) : '')), ...content);
  const changed = () => { const focus = document.activeElement?.id; draw(); if (focus) document.getElementById(focus)?.focus(); };

  const numericColumns = () => [...types].filter(([, type]) => isNumeric(type)).map(([name]) => name);
  function columnRow(c, i) {
    const type = types.get(c.column);
    const set = (values) => {
      if (c.label === 'Anzahl') c.label = '';   // the proposed name of the first measure, wrong for any other
      Object.assign(c, values);
      if (values.aggregate === 'share') c.format = 'percent';
      const formats = formatsFor(types.get(c.column), c.aggregate);
      if (!formats.includes(c.format)) c.format = formats[0];
      changed();
    };
    const remove = el('button', { type: 'button', className: 'icon', title: 'Entfernen', ariaLabel: `${labelOf(c)} entfernen` }, icon('close'));
    remove.addEventListener('click', () => { form.columns.splice(i, 1); changed(); });
    return el('div', { className: c.aggregate === 'share' ? 'column-row share' : 'column-row' },
      field('Spalte', choose(`column-${i}`, [...types.keys()].map((name) => [name, name]), c.column, (column) => set({ column, aggregate: calculationsFor(types.get(column)).includes(c.aggregate) ? c.aggregate : '' }))),
      field('Berechnung', choose(`aggregate-${i}`, calculationsFor(type).map((a) => [a, CALCULATIONS[a]]), c.aggregate, (aggregate) => set({ aggregate, of: aggregate === 'share' ? numericColumns().find((name) => name !== c.column) || c.column : undefined }))),
      ...(c.aggregate === 'share' ? [field('Anteil an', choose(`of-${i}`, numericColumns().map((name) => [name, name]), c.of, (of) => set({ of })))] : []),
      field('Anzeige', choose(`format-${i}`, formatsFor(type, c.aggregate).map((f) => [f, FORMAT_NAMES[f]]), c.format, (format) => set({ format }))),
      field('Bezeichnung', write(`label-${i}`, c.label, (label) => { c.label = label; }, { placeholder: autoLabel(c), maxLength: 80 })), remove);
  }

  function draw() {
    const select = el('select', { id: 'report-source', required: true }, el('option', { value: '', textContent: 'Tabelle oder View wählen …' }),
      ...[...groups].sort(([a], [b]) => a.localeCompare(b)).map(([name, list]) => el('optgroup', { label: name }, ...list.sort((a, b) => a.name.localeCompare(b.name))
        .map((t) => el('option', { value: JSON.stringify([t.catalog, t.schema, t.name]), textContent: `${t.schema}.${t.name}` })))));
    select.value = form.source ? JSON.stringify(form.source) : '';
    select.addEventListener('change', async () => {
      Object.assign(form, { source: select.value ? JSON.parse(select.value) : null, columns: [], figures: [], filters: [], values: {}, labels: {}, chart: '', x: '', group: '', y: '' });
      preview.replaceChildren();
      try { await describe(); } catch (error) { preview.replaceChildren(message(readable(error), true)); }
      changed();
    });
    const add = el('button', { type: 'button', id: 'add-column', disabled: !types.size || form.columns.length >= 12 }, icon('plus'), 'Spalte');
    add.addEventListener('click', () => {
      const column = [...types.keys()].find((name) => !form.columns.some((c) => c.column === name)) || [...types.keys()][0];
      form.columns.push({ column, aggregate: '', format: formatsFor(types.get(column), '')[0], label: '' });
      changed();
      $(`column-${form.columns.length - 1}`).focus();
    });
    const option = (c) => [columnKey(c), labelOf(c)];
    const dimensions = form.columns.filter((c) => !c.aggregate).map(option), measures = form.columns.filter((c) => c.aggregate).map(option);
    const possible = dimensions.length && measures.length;
    form.figures = form.figures.filter((k) => measures.some(([key]) => key === k));
    if (!possible) form.chart = '';
    if (form.chart === 'heatmap' && dimensions.length < 2) form.chart = 'columns';
    if (!dimensions.some(([k]) => k === form.x)) form.x = dimensions[0]?.[0] || '';
    if (!measures.some(([k]) => k === form.y)) form.y = measures[0]?.[0] || '';
    if (form.chart === 'heatmap' ? !dimensions.some(([k]) => k === form.group && k !== form.x) : form.group && !dimensions.some(([k]) => k === form.group && k !== form.x)) form.group = form.chart === 'heatmap' ? dimensions.find(([k]) => k !== form.x)[0] : '';
    const chart = choose('report-chart', Object.entries(CHART_NAMES).filter(([kind]) => !kind || (possible && (kind !== 'heatmap' || dimensions.length > 1))), form.chart, (kind) => { form.chart = kind; if (kind === 'lines') form.group = ''; changed(); });
    chart.disabled = !possible;
    const others = dimensions.filter(([k]) => k !== form.x);
    const bars = el('input', { type: 'checkbox', id: 'chart-labels', checked: form.bars });
    bars.addEventListener('change', () => { form.bars = bars.checked; });
    const barLabels = el('label', { className: 'check' }, bars, form.chart === 'heatmap' ? 'Werte in den Feldern' : 'Werte an den Balken');
    const filters = el('div', { className: 'choices' }, ...[...types.keys()].map((name) => {
      const box = el('input', { type: 'checkbox', checked: form.filters.includes(name), disabled: !form.filters.includes(name) && form.filters.length >= 3 });
      box.addEventListener('change', () => { form.filters = box.checked ? [...form.filters, name] : form.filters.filter((f) => f !== name); if (!box.checked) { delete form.values[name]; delete form.labels[name]; } changed(); });
      return el('label', { className: 'check' }, box, el('code', { textContent: name }));
    }));
    const figures = el('div', { className: 'choices', id: 'report-figures' }, ...measures.map(([k, label], i) => {
      const box = el('input', { type: 'checkbox', id: `figure-${i}`, checked: form.figures.includes(k), disabled: !form.figures.includes(k) && form.figures.length >= 4 });
      box.addEventListener('change', () => { form.figures = box.checked ? [...form.figures, k] : form.figures.filter((f) => f !== k); changed(); });
      return el('label', { className: 'check' }, box, label);
    }));
    const filterNames = el('div', { className: 'chart-row' }, ...form.filters.map((name) => field(`Bezeichnung für ${name}`,
      write(`filter-${name}`, form.labels[name]?.label || '', (label) => { form.labels[name] = { ...form.labels[name], label }; }, { placeholder: name, maxLength: 80 }))));
    const show = el('button', { type: 'button', id: 'report-preview', disabled: !form.columns.length }, icon('play'), 'Vorschau');
    show.addEventListener('click', () => {
      try { const definition = definitionOf(form); preview.replaceChildren(...reportView(definition, { definition }, form.values)); show.scrollIntoView({ block: 'start' }); } catch (error) { preview.replaceChildren(message(error.message, true)); }
    });
    steps.replaceChildren(
      step('Datenquelle', '', field('Tabelle oder View', select)),
      step('Spalten und Kennzahlen', 'Spalten ohne Berechnung gruppieren die Werte, Berechnungen sind die Kennzahlen.', ...form.columns.map(columnRow), el('div', {}, add),
        el('div', { className: 'chart-row' }, field('Diagramm', chart, possible ? '' : 'Braucht eine gruppierte Spalte und eine Kennzahl.'),
          ...(form.chart ? [field(form.chart === 'heatmap' ? 'Nebeneinander' : 'Achse', choose('chart-x', dimensions, form.x, (x) => { form.x = x; changed(); })),
            ...(form.chart === 'heatmap' ? [field('Untereinander', choose('chart-group', others, form.group, (group) => { form.group = group; }))] : form.chart === 'lines' && others.length ? [field('Eine Linie je', choose('chart-group', [['', 'Nur eine Linie'], ...others], form.group, (group) => { form.group = group; }))] : []),
            field('Kennzahl', choose('chart-y', measures, form.y, (y) => { form.y = y; })), ...(form.chart === 'lines' ? [] : [barLabels])] : [])),
        ...(measures.length ? [el('div', { className: 'field' }, el('span', {}, 'Oben als Gesamtwert zeigen', el('small', { className: 'muted', textContent: 'Bis zu vier Kennzahlen über alle Zeilen der Auswahl.' })), figures)] : [])),
      step('Filter (optional)', 'Bis zu drei Spalten, nach denen man im Bericht filtern kann. Die Auswahl in der Vorschau wird als Vorauswahl gespeichert.', ...(types.size ? [filters, ...(form.filters.length ? [filterNames] : [])] : [el('p', { className: 'muted', textContent: 'Zuerst eine Datenquelle wählen.' })])),
      step('Titel und Freigabe', '', field('Titel', write('report-title', form.title, (title) => { form.title = title; }, { required: true, maxLength: 120 })),
        field('Beschreibung', write('report-description', form.description, (description) => { form.description = description; }, { maxLength: 500 })),
        shareField(form, 'Teilen vergibt keine Datenrechte: Den Bericht sieht nur, wer die verwendeten Daten selbst lesen darf.')),
      el('div', {}, show));
  }
  draw();
  return node;
}

function dashboardForm(entry) {
  const key = location.hash;
  const form = drafts.get(key) || { dashboard: entry?.dashboard || '', title: entry?.title || '', description: entry?.description || '', shared: entry?.shared || false };
  drafts.set(key, form);
  const actions = formActions(entry, key, () => ({ kind: 'superset', title: form.title, description: form.description, shared: form.shared, body: { dashboard: form.dashboard.trim() } }));
  const node = el('form', { className: 'builder' }, el('div', { className: 'steps' }, el('fieldset', {}, el('legend', { textContent: 'Dashboard' }),
    field('Dashboard-ID', write('dashboard-id', form.dashboard, (value) => { form.dashboard = value; }, { required: true, maxLength: 100, spellcheck: false }), 'Nummer oder Kurzname aus der Adresse in Superset: …/superset/dashboard/<ID>/. Ob es das Dashboard gibt, zeigt sich erst beim Öffnen.'),
    field('Titel', write('report-title', form.title, (value) => { form.title = value; }, { required: true, maxLength: 120 })),
    field('Beschreibung', write('report-description', form.description, (value) => { form.description = value; }, { maxLength: 500 })),
    shareField(form, 'Titel und Beschreibung sehen dann alle Angemeldeten. Das Dashboard selbst bleibt in Superset, mit den Rechten dort.'))), actions.node);
  node.addEventListener('submit', (event) => { event.preventDefault(); actions.submit(); });
  return node;
}
