// Search over all tables, views and columns the signed-in person may see (header, ⌘/Ctrl + K). The same index gives
// the start page its list of schemas. Read from information_schema through Trino, so only with the person's rights.
const searchIndex = {
  tables: null,
  columns: null,
  // [{ catalog, schema, name, view, columns: [{ name, type }] }]; a catalog that does not answer is left out.
  loadTables() { return this.tables ??= this.readTables().catch((error) => { this.tables = null; throw error; }); },
  // Columns cost one metadata read per table, so they are loaded on the first search, not on the start page.
  load() { return this.columns ??= this.readColumns().catch((error) => { this.columns = null; throw error; }); },
  async readTables() {
    const catalogs = (await rows('SHOW CATALOGS')).map(([c]) => c).filter((c) => c !== 'system');
    const found = await Promise.all(catalogs.map(async (catalog) => {
      try {
        const tables = await rows(`SELECT table_schema, table_name, table_type FROM ${ident(catalog)}.information_schema.tables`);
        const visible = new Set(visibleSchemas(catalog, [...new Set(tables.map(([schema]) => schema))].map((schema) => [schema])));
        return tables.filter(([schema, name]) => visible.has(schema) && !notYetSaved(catalog, schema, name)).map(([schema, name, type]) => ({ catalog, schema, name, view: type === 'VIEW', columns: [] }));
      } catch { return null; }
    }));
    return Object.assign(found.filter(Boolean).flat(), { missing: found.includes(null) });
  },
  async readColumns() {
    const index = await this.loadTables();
    const missing = await Promise.all([...new Set(index.map(({ catalog }) => catalog))].map(async (catalog) => {
      const byName = new Map(index.filter((t) => t.catalog === catalog).map((t) => [JSON.stringify([t.schema, t.name]), t]));
      try {
        for (const [schema, name, column, type] of await rows(`SELECT table_schema, table_name, column_name, data_type FROM ${ident(catalog)}.information_schema.columns ORDER BY table_schema, table_name, ordinal_position`)) {
          byName.get(JSON.stringify([schema, name]))?.columns.push({ name: column, type });
        }
        return false;
      } catch { return true; }
    }));
    return Object.assign(index, { missing: index.missing || missing.includes(true) });
  },
  reset() { this.tables = this.columns = null; if (page === 'home') renderObjects(); },
};

(() => {
  const input = $('search'), list = $('search-results'), LIMIT = 12;
  let version = 0, selected = 0;

  // Best first: name starts with the text, name contains it, path contains it, then columns.
  function find(index, text) {
    const hits = [];
    for (const table of index) {
      const path = `${table.catalog}.${table.schema}.${table.name}`.toLowerCase();
      const name = table.name.toLowerCase();
      const rank = name.startsWith(text) ? 0 : name.includes(text) ? 1 : path.includes(text) ? 2 : -1;
      if (rank >= 0) hits.push({ rank, table });
      for (const column of table.columns) {
        const label = column.name.toLowerCase();
        if (label.includes(text)) hits.push({ rank: label.startsWith(text) ? 3 : 4, table, column });
      }
    }
    return hits.sort((a, b) => a.rank - b.rank || (a.column || a.table).name.localeCompare((b.column || b.table).name));
  }

  function close() { version++; list.hidden = true; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); }
  function open(...content) { list.replaceChildren(...content); list.hidden = false; input.setAttribute('aria-expanded', 'true'); }
  const note = (text) => el('p', { className: 'search-note', textContent: text });
  const options = () => [...list.querySelectorAll('[role=option]')];

  function select(next) {
    const all = options();
    if (!all.length) return;
    selected = (next + all.length) % all.length;
    all.forEach((option, i) => option.setAttribute('aria-selected', String(i === selected)));
    input.setAttribute('aria-activedescendant', all[selected].id);
    all[selected].scrollIntoView({ block: 'nearest' });
  }

  async function update() {
    const text = input.value.trim().toLowerCase();
    const mine = ++version;
    if (!text) { close(); return; }
    let index;
    try {
      if (list.hidden) open(note('Katalog wird gelesen …'));
      index = await searchIndex.load();
    } catch (error) { if (mine === version) open(note(`Suche nicht möglich: ${readable(error)}`)); return; }
    if (mine !== version) return;
    const hits = find(index, text);
    const rest = [hits.length > LIMIT && `${count(hits.length - LIMIT)} weitere Treffer, bitte genauer suchen`, index.missing && 'nicht alle Quellen haben geantwortet'].filter(Boolean).join(' · ');
    open(...hits.slice(0, LIMIT).map(({ table, column }, i) => {
      const option = el('a', { id: `search-${i}`, href: catalogHref(table.catalog, table.schema, table.name), tabIndex: -1 },
        column ? typeIcon(column.type) : icon(table.view ? 'view' : 'table'), el('strong', { textContent: (column || table).name }),
        el('span', { textContent: `${table.catalog}.${table.schema}${column ? `.${table.name}` : ''}` }));
      option.setAttribute('role', 'option');
      option.addEventListener('mousedown', (event) => event.preventDefault());   // keep the focus until the click
      option.addEventListener('click', done);
      return option;
    }), ...(rest || !hits.length ? [note(hits.length ? rest : `Nichts gefunden für „${input.value.trim()}“${rest ? ` · ${rest}` : ''}`)] : []));
    select(0);
  }
  function done() { input.value = ''; close(); input.blur(); }

  input.addEventListener('input', update);
  input.addEventListener('focus', () => { searchIndex.load().catch(() => {}); if (input.value) update(); });
  input.addEventListener('blur', close);
  input.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); select(selected + (event.key === 'ArrowDown' ? 1 : -1)); }
    else if (event.key === 'Enter') options()[selected]?.click();
    else if (event.key === 'Escape') done();
  });
  document.addEventListener('keydown', (event) => {
    if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'k' && !$('view-dialog').open) { event.preventDefault(); input.focus(); input.select(); }
  });
  $('search-key').textContent = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘K' : 'Strg K';
  for (const event of ['lakehouse-ddl', 'lakehouse-refresh']) document.addEventListener(event, () => searchIndex.reset());
})();

// Start page: what is there. Schemas of the lakehouse and sources with their number of tables and views. Files and APIs
// lead to the sources page, they have no catalog of their own; technical sources are only listed there. A source without content is left out.
async function renderObjects() {
  let index;
  try { index = await searchIndex.loadTables(); } catch { return; }   // the cards work without it
  const groups = new Map();
  for (const { catalog, schema } of index) {
    const path = catalog === ICEBERG ? [catalog, schema] : [catalog];
    const key = JSON.stringify(path);
    groups.set(key, { path, total: (groups.get(key)?.total || 0) + 1 });
  }
  const schemas = [...groups.values()].filter(({ path }) => path[0] === ICEBERG)
    .sort((a, b) => a.path.join().localeCompare(b.path.join()))
    .map(({ path, total }) => el('li', {}, el('a', { href: catalogHref(...path) }, icon('schema'), el('span', { textContent: path.at(-1) }),
      el('small', { textContent: count(total), title: 'Tabellen und Views' }))));
  const reached = new Set(index.map(({ catalog }) => catalog));
  const total = (...path) => groups.get(JSON.stringify(path))?.total || 0;
  const own = [...sources.filter(({ internal }) => !internal)
    .map((source) => { const { name, title, kind, loads, importSchema: schema } = source; return [title, kind === 'database' ? [catalogHref(name), total(name)] : [sourceHref(source), Object.keys(loads).length + (schema && kind === 'files' ? total(ICEBERG, schema) : 0)], kind]; }),
  ...[...reached].filter((name) => name !== ICEBERG && !sources.some((source) => source.name === name)).sort().map((name) => [name, [catalogHref(name), total(name)]])].filter(([, [, tables]]) => tables)
    .map(([title, [href, tables], kind]) => el('li', {}, el('a', { href }, kindIcon(kind), el('span', { textContent: title }), el('small', { textContent: count(tables), title: 'Tabellen und Views' }))));
  $('objects-sources').replaceChildren(...(own.length ? own : [el('li', { className: 'none', textContent: 'Für dich ist keine Quelle freigegeben.' })]));
  $('objects-lakehouse').replaceChildren(...schemas);
}
