// Lakehouse workspace: navigation, catalog tree, query tabs, results, history. No build, no packages.
// Start page: home.js and insight.js, dashboards: analysis.js, table pages: catalog.js, their grants: grants.js, search: search.js, guided tour: tour.js, sources and import: sources.js, SQL colours: highlight.js, suggestions: completion.js.
const $ = (id) => document.getElementById(id);
const MAX_DISPLAY_ROWS = 1000;
const ident = (name) => /^[a-z_][a-z0-9_]*$/.test(name) ? name : `"${name.replaceAll('"', '""')}"`;
let user = 'anonymous';
let components = [];   // components.json, as far as this person may see them
let groups = [];
let visit = null;   // public demo (demo.py): everything the browser keeps belongs to this visit and this browser tab only
let leaving = false;   // signing out: a request that is still running must not lead away from /logout
const kept = () => visit ? sessionStorage : localStorage;

// Keep integers beyond 2^53 (bigint, snapshot IDs) as exact text instead of rounding them.
const exactInteger = (key, value, context) => typeof value === 'number' && !Number.isSafeInteger(value)
  && /^-?\d+$/.test(context?.source || '') ? context.source : value;

// Public demo: counts that this visit has reached a step (usage.py), once and without waiting for it.
const countStep = (step) => { if (visit) api('/api/usage', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ step }) }).catch(() => {}); };

// --- API ------------------------------------------------------------------------------------
async function api(url, options = {}) {
  const response = await fetch(url, { ...options, headers: { ...(options.headers || {}), 'X-Editor': '1' } });
  if (response.status === 401) { if (!leaving) location.href = visit ? '/demo' : '/login'; throw new Error('Nicht angemeldet'); }
  const data = response.status === 204 ? {} : JSON.parse(await response.text(), exactInteger);
  if (!response.ok) throw new Error(data.message || `HTTP ${response.status}`);
  const catalog = response.headers.get('X-Trino-Set-Catalog');
  const schema = response.headers.get('X-Trino-Set-Schema');
  const changed = (catalog && catalog !== $('catalog').value) || (schema && schema !== $('schema').value);
  if (catalog) $('catalog').value = catalog;
  if (schema) $('schema').value = schema;
  if (changed) { saveTab(); document.dispatchEvent(new Event('trino-context-change')); }
  return data;
}

// Runs a small statement to completion (catalog tree and pages).
async function query(sql, headers = {}) {
  let result = await api('/api/trino/v1/statement', { method: 'POST', headers: { ...headers, 'Content-Type': 'text/plain; charset=utf-8' }, body: sql });
  const out = [];
  let columns = [];
  while (true) {
    if (result.error) throw new Error(result.error.message);
    if (result.columns) columns = result.columns;
    out.push(...(result.data || []));
    if (!result.nextUri) return { columns, rows: out };
    result = await api(result.nextUri);
  }
}
const rows = async (sql) => (await query(sql)).rows;

// --- pages ----------------------------------------------------------------------------------
const PAGES = ['home', 'sql', 'analysis', 'catalog', 'sources', 'schedules', 'history', 'settings'];
const PAGE_TITLES = { sql: 'SQL-Editor', analysis: 'Berichte & Dashboards', catalog: 'Katalog', sources: 'Quellen', schedules: 'Zeitpläne', history: 'Abfrageverlauf', settings: 'Einstellungen' };
let page = 'home';

// Path above every page: [label, href, level, icon], starting below "Start". The last item is where you are.
function showPath(...items) {
  $('origin').hidden = true;
  $('place').hidden = false;
  const path = [['Start', '#/home'], ...items];
  $('path').hidden = !items.length;
  $('crumbs').replaceChildren(...path.map(([label, href, level, symbol], i) => {
    const here = i === path.length - 1;
    const node = el(here ? 'span' : 'a', { title: level ? `${level}: ${label}` : label }, symbol ? icon(symbol) : '', label);
    if (here) node.setAttribute('aria-current', 'page'); else node.href = href;
    return el('li', {}, node);
  }));
  $('crumbs').scrollLeft = $('crumbs').scrollWidth;   // small screens: the last level stays visible
  $('back').dataset.parent = path.at(-2)?.[1] || '#/home';
  document.title = `${items.map(([label]) => label).reverse().join(' · ') || 'Start'} · Just a Lakehouse`;
}

// Back: the page before, or one level up when this page was opened directly. The position is kept per history entry.
let position = history.state?.position ?? 0;
function trackPosition() {
  position = history.state?.position ?? position + 1;
  history.replaceState({ position }, '');
}
function goBack() { if (position > 0) history.back(); else location.hash = $('back').dataset.parent; }

// One area has the focus. Wide screens: the catalog tree stands next to the page and can be hidden, remembered per page.
// Small screens: either the tree or the page. The catalog starts with the tree; choosing a table opens its page.
const compact = window.matchMedia('(max-width: 900px)');
const browserToggle = $('browser-toggle');
let browserOpen = false;
const remembered = () => { try { return JSON.parse(kept().getItem(store('view'))) || {}; } catch { return {}; } };
const remember = (key, value) => kept().setItem(store('view'), JSON.stringify({ ...remembered(), [key]: value }));

function showBrowser(open) {
  const treePage = compact.matches && page === 'catalog' && !currentObject().length;   // the tree is the page here
  browserOpen = treePage || open;
  browserToggle.hidden = treePage || !['sql', 'catalog', 'sources'].includes(page);
  browserToggle.setAttribute('aria-expanded', String(browserOpen));
  browserToggle.title = browserOpen ? 'Katalog ausblenden' : 'Katalog einblenden';
  $('browser').hidden = !browserOpen;
  $('workspace').classList.toggle('browsing', browserOpen);
}
// Wide screens: the tree belongs to the catalog. In the editor the space belongs to the query, the tree comes on demand.
const resetBrowser = () => showBrowser(['sql', 'catalog', 'sources'].includes(page) && !compact.matches && (remembered()[`tree-${page}`] ?? page === 'catalog'));
const leaveBrowser = () => { if (compact.matches) showBrowser(false); };

// Navigation: labels everywhere except in the editor, where icons are enough until somebody wants them. Remembered per kind.
const railKey = () => ['sql', 'history'].includes(page) ? 'rail-sql' : 'rail';
function showRail() {
  const narrow = remembered()[railKey()] ?? railKey() === 'rail-sql';
  document.querySelector('.rail').classList.toggle('narrow', narrow);
  $('rail-toggle').setAttribute('aria-expanded', String(!narrow));
  $('rail-toggle').title = narrow ? 'Navigation ausklappen' : 'Navigation einklappen';
  for (const item of document.querySelectorAll('.rail a')) item.title = [narrow && item.textContent.trim(), item.dataset.about].filter(Boolean).join(': ');
}
$('rail-toggle').addEventListener('click', () => { remember(railKey(), !document.querySelector('.rail').classList.contains('narrow')); showRail(); });

compact.addEventListener('change', resetBrowser);
browserToggle.addEventListener('mousedown', event => {
  if (document.activeElement === $('sql')) event.preventDefault();
});
browserToggle.addEventListener('click', () => {
  showBrowser(!browserOpen);
  if (!compact.matches) remember(`tree-${page}`, browserOpen);
});
$('browser').addEventListener('click', event => { if (event.target.closest('a')) leaveBrowser(); });
$('browser').addEventListener('keydown', event => {
  if (event.key !== 'Escape' || browserToggle.hidden) return;
  browserToggle.click();
  browserToggle.focus();
});

// The way back in place of the path, for pages that belong to something else (a query to its table, a report to the list).
function showOrigin(href, label, ...about) {
  $('origin').hidden = false;
  $('place').hidden = true;
  $('origin').replaceChildren(el('a', { href }, icon('back'), label), ...(about.length ? [el('span', {}, ...about)] : []));
}

// A query opened from an object shows where it came from and leads back to that object, in the view it was opened from.
const objectParts = (hash) => { try { return (hash || '').split('/').slice(2, 5).filter(Boolean).map(decodeURIComponent); } catch { return []; } };
function showEditorPath() {
  if (page !== 'sql') return;
  showPath([PAGE_TITLES.sql, '#/sql']);
  const from = activeTab()?.from || '';
  const parts = from.startsWith('#/catalog/') ? objectParts(from) : [];
  if (!parts.length) return;
  showOrigin(from, ['Zurück zum Katalog', 'Zurück zum Schema', 'Zurück zur Tabelle'][parts.length - 1], 'Aus dem Katalog: ', el('code', { textContent: parts.join('.'), title: parts.join('.') }));
}

// Scroll positions per view, so that coming back shows the same place. In memory only.
const places = new Map();
const scrollers = () => [document.querySelector('.shell'), $(`page-${page}`), ...document.querySelectorAll('#object-body .scroll')];
let shownHash = location.hash;
const keepPlace = () => places.set(shownHash, scrollers().map((node) => [node.scrollLeft, node.scrollTop]));
function restorePlace() {
  const place = places.get(location.hash);
  if (place) scrollers().forEach((node, i) => { if (place[i]) [node.scrollLeft, node.scrollTop] = place[i]; });
}

function route() {
  if (shownHash !== location.hash) keepPlace();
  shownHash = location.hash;
  let parts = [];
  try { parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent); } catch {}
  page = PAGES.includes(parts[0]) ? parts[0] : 'home';
  for (const id of PAGES) $(`page-${id}`).hidden = id !== page;
  $('workspace').dataset.page = page;
  resetBrowser();
  showRail();
  $('history-link').hidden = page !== 'sql';
  showPath(...(page === 'home' ? [] : page === 'history' ? [[PAGE_TITLES.sql, '#/sql'], ['Verlauf', '#/history']] : [[PAGE_TITLES[page], `#/${page}`]]));
  if (page === 'home') renderHome();
  for (const link of document.querySelectorAll('.rail [data-page]')) {
    if (link.dataset.page === (page === 'history' ? 'sql' : page)) link.setAttribute('aria-current', 'page'); else link.removeAttribute('aria-current');
  }
  const here = document.querySelector('.rail [aria-current]'), rail = here.closest('.rail');
  rail.scrollLeft = here.offsetLeft - (rail.clientWidth - here.offsetWidth) / 2;   // small screens: a row that scrolls
  if (page === 'history') renderHistory();
  if (page === 'settings') showSettings();
  unfolded = new Set();
  if (page === 'sources') showSources(parts.slice(1)); else sourcesVersion++;
  if (page === 'schedules') showSchedules(parts.slice(1)); else schedulesVersion++;
  if (page === 'analysis') showAnalysis(parts.slice(1)); else analysisVersion++;
  if (page === 'catalog') showObject(parts.slice(1)); else markTree([]);
  if (page === 'sql') { showEditorPath(); window.paintSql(); focusEditor(); }
}
const focusEditor = () => { if (!compact.matches) $('sql').focus(); };   // small screens: no keyboard over the query

// Opens a prepared statement in an editor tab; it only runs when start is set. The tab remembers the object it came from.
// The same statement from the same place is not opened twice. A running query keeps its tab.
function openQuery(tab, start = false) {
  if (page === 'catalog' && currentObject().length) tab = { from: location.hash, ...tab };
  location.hash = '#/sql';
  if (page === 'sql') leaveBrowser();   // from another page route() does it, after keeping the scroll position
  if (active) { status('Erst die laufende Abfrage beenden', 'RUNNING'); return; }
  saveTab();
  const same = !start && tab.from && tabs.find((t) => t.from === tab.from && t.sql === tab.sql);
  if (same) activate(same.id); else newTab(tab);
  if (page === 'sql') focusEditor();
  if (start) run();
}

// --- tabs -----------------------------------------------------------------------------------
let tabs = [];
let activeId = null;
const results = new Map();   // tab id -> last result (memory only)
const store = (kind) => `lakehouse-sql:${kind}:${visit ? visit.id : user}`;
const activeTab = () => tabs.find((t) => t.id === activeId);

function persist() { kept().setItem(store('tabs'), JSON.stringify({ tabs, activeId })); }

function saveTab() {
  const tab = activeTab();
  if (!tab) return;
  tab.sql = $('sql').value;
  tab.catalog = $('catalog').value.trim();
  tab.schema = $('schema').value.trim();
  persist();
}

function newTab({ title, sql = '', catalog, schema, from } = {}) {
  saveTab();
  const n = tabs.reduce((m, t) => Math.max(m, t.n || 0), 0) + 1;
  const tab = { id: crypto.randomUUID(), n, title: title || `Abfrage ${n}`, sql, from,
                catalog: catalog ?? ($('catalog').value.trim() || 'lakehouse'), schema: schema ?? $('schema').value.trim() };
  tabs.push(tab);
  activate(tab.id);
  return tab;
}

function closeTab(id) {
  const index = tabs.findIndex((t) => t.id === id);
  if (index < 0 || active) return;
  tabs.splice(index, 1);
  results.delete(id);
  if (!tabs.length) { activeId = null; newTab(); return; }
  if (id === activeId) { activeId = null; activate(tabs[Math.max(0, index - 1)].id); } else { renderTabs(); persist(); }
}

function activate(id) {
  if (active && id !== activeId) return;
  if (activeId && id !== activeId) saveTab();
  const before = activeTab();
  activeId = id;
  const tab = activeTab();
  $('sql').value = tab.sql;
  window.paintSql();
  $('catalog').value = tab.catalog;
  $('schema').value = tab.schema;
  if (!before || before.catalog !== tab.catalog || before.schema !== tab.schema) document.dispatchEvent(new Event('trino-context-change'));
  renderTabs();
  showEditorPath();
  showResult(results.get(id));
  persist();
}

function renderTabs() {
  const bar = $('tabs');
  bar.querySelectorAll('.tab').forEach((el) => el.remove());
  for (const tab of tabs) {
    const el = document.createElement('div');
    el.className = 'tab' + (tab.id === activeId ? ' active' : '');
    el.setAttribute('role', 'tab');
    el.setAttribute('aria-selected', tab.id === activeId);
    const label = document.createElement('button');
    label.className = 'tab-label';
    label.textContent = tab.title;
    label.title = 'Doppelklick: umbenennen';
    label.addEventListener('click', () => activate(tab.id));
    label.addEventListener('dblclick', () => {
      const name = prompt('Name der Abfrage', tab.title);
      if (name && name.trim()) { tab.title = name.trim().slice(0, 40); renderTabs(); persist(); }
    });
    const close = document.createElement('button');
    close.className = 'tab-close';
    close.append(icon('close'));
    close.setAttribute('aria-label', `${tab.title} schließen`);
    close.addEventListener('click', () => closeTab(tab.id));
    el.append(label, close);
    bar.insertBefore(el, $('tab-new'));
  }
}

// --- results --------------------------------------------------------------------------------
function status(text, state = '') {
  $('status').textContent = text;
  $('status').dataset.state = state;
}

function cell(value) {
  return value === null ? 'NULL' : typeof value === 'object' ? JSON.stringify(value) : String(value);
}

function showResult(result) {
  $('error').hidden = true;
  $('columns').replaceChildren();
  $('rows').replaceChildren();
  $('table-wrap').hidden = true;
  $('empty').hidden = false;
  $('export').disabled = true;
  $('pin').disabled = true;
  $('row-count').textContent = '0';
  $('result-note').textContent = '';
  $('result-info').replaceChildren();
  status('Bereit');
  const empty = $('empty');
  empty.querySelector('h3').textContent = activeTab()?.sql.trim() ? 'Noch nicht ausgeführt.' : 'Abfrage schreiben oder im Katalog eine Tabelle wählen.';
  empty.querySelector('p').textContent = '';
  if (!result) return;
  status(result.status, result.state);
  $('result-note').textContent = result.note || '';
  const run = [result.noteDetail, result.queryId && `Query-ID: ${result.queryId}`].filter(Boolean).join(' · ');
  if (run) $('result-info').replaceChildren(info('Ausführung', run));
  if (result.error) { $('error').textContent = result.error; $('error').hidden = false; empty.hidden = true; }
  if (result.columns) {
    renderColumns(result.columns);
    appendRows(result.rows);
    $('row-count').textContent = result.total.toLocaleString('de-DE');
    $('export').disabled = !result.rows.length;
    $('pin').disabled = !(result.state === 'FINISHED' && result.pin);
  } else if (result.message) {
    empty.querySelector('h3').textContent = result.message;
    empty.querySelector('p').textContent = result.detail || '';
  }
}

let numericColumns = [];

function renderColumns(columns) {
  numericColumns = columns.map((column) => isNumeric(column.type));
  const tr = document.createElement('tr');
  for (const column of columns) {
    const th = document.createElement('th');
    const type = document.createElement('small');
    th.append(typeIcon(column.type), column.name);
    th.classList.toggle('num', isNumeric(column.type));
    type.textContent = column.type;
    th.append(type);
    tr.append(th);
  }
  $('columns').replaceChildren(tr);
  $('empty').hidden = true;
  $('table-wrap').hidden = false;
}

function appendRows(list) {
  const fragment = document.createDocumentFragment();
  for (const row of list) {
    const tr = document.createElement('tr');
    row.forEach((value, i) => {
      const td = document.createElement('td');
      td.textContent = cell(value);
      td.classList.toggle('null', value === null);
      td.classList.toggle('num', numericColumns[i]);
      tr.append(td);
    });
    fragment.append(tr);
  }
  $('rows').append(fragment);
}

function exportCsv() {
  const result = results.get(activeId);
  if (!result?.columns) return;
  const esc = (v) => { const s = v === null ? '' : cell(v); return /[",\n;]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s; };
  const lines = [result.columns.map((c) => esc(c.name)).join(','), ...result.rows.map((r) => r.map(esc).join(','))];
  const blob = new Blob([lines.join('\n') + '\n'], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${(activeTab()?.title || 'abfrage').replace(/[^\w.-]+/g, '_')}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}

$('pin').addEventListener('click', () => { const { pin } = results.get(activeId) || {}; if (pin) chooseInsight({ ...pin, title: activeTab().title }, true); });

// --- run ------------------------------------------------------------------------------------
let active = false;
let cancelRequested = false;
let nextUri = null;

function statementToRun() {
  const input = $('sql');
  const selected = input.value.slice(input.selectionStart, input.selectionEnd);
  // Trino accepts one statement; remove only its optional trailing delimiter.
  return (selected.trim() ? selected : input.value).trim().replace(/;\s*$/, '');
}

// Ignore quoted tokens, comments and nested expressions when checking the outer query.
// Trino parses the full CREATE VIEW and enforces the user's permissions.
function viewSelect(sql) {
  let depth = 0, first, outer;
  const tokens = /--[^\r\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:""|[^"])*"|[\w$]+|[^\s]/g;
  for (const [token] of sql.matchAll(tokens)) {
    if (token.startsWith('--') || token.startsWith('/*')) continue;
    if (token === ';') return false;
    if (token === '(') depth++;
    else if (token === ')') depth--;
    else if (!depth) {
      first ??= token.toUpperCase();
      if (/^(select|insert|delete|update|merge|values|table|create|drop)$/i.test(token)) outer ??= token.toUpperCase();
    }
    if (depth < 0) return false;
  }
  return !depth && (first === 'SELECT' || first === 'WITH') && outer === 'SELECT';
}

const viewDialog = $('view-dialog');
let viewSql;
$('save-view').addEventListener('click', () => {
  viewSql = statementToRun();
  $('view-catalog').value = $('catalog').value;
  $('view-schema').value = $('schema').value;
  $('view-name').value = '';
  $('view-submit').disabled = !viewSelect(viewSql);
  $('view-status').textContent = $('view-submit').disabled ? 'Bitte genau eine SELECT-Abfrage auswählen, optional mit WITH.' : '';
  viewDialog.showModal();
});
$('view-close').addEventListener('click', () => viewDialog.close());
viewDialog.addEventListener('cancel', event => {
  if ($('view-close').disabled) event.preventDefault();
});
$('view-form').addEventListener('submit', async event => {
  event.preventDefault();
  if ($('view-submit').disabled) return;
  const target = ['view-catalog', 'view-schema', 'view-name'].map(id => $(id).value.trim());
  const notice = $('view-status');
  if (target.some(name => !name || /[\x00-\x1f]/.test(name))) {
    notice.textContent = 'Bitte alle Namen ohne Steuerzeichen eingeben.';
    return;
  }
  const path = target.map(name => '"' + name.replaceAll('"', '""') + '"').join('.');
  notice.textContent = 'View wird angelegt …';
  for (const control of event.target.elements) control.disabled = true;
  try {
    await query('CREATE VIEW ' + path + ' SECURITY INVOKER AS\n' + viewSql, {
      'X-Trino-Catalog': $('catalog').value.trim(), 'X-Trino-Schema': $('schema').value.trim(),
    });
    viewDialog.close();
    document.dispatchEvent(new Event('lakehouse-ddl'));
    loadTree();
    location.hash = catalogHref(...target);
  } catch (error) {
    notice.textContent = /denied|permission|forbidden|403/i.test(error.message)
      ? 'Keine Berechtigung zum Erstellen dieser View. ' + error.message
      : 'View konnte nicht gespeichert werden. ' + error.message;
  } finally {
    for (const control of $('view-form').elements) control.disabled = false;
    if (viewDialog.open) $('view-name').focus();
  }
});

async function run() {
  if (active) return;
  const sql = statementToRun();
  if (!sql) { $('sql').focus(); return; }
  saveTab();
  countStep('query');
  const tabId = activeId;
  const { title, catalog, schema, from } = activeTab();
  const result = { pin: viewSelect(sql) && { kind: 'query', title, sql, catalog: $('catalog').value.trim(), schema: $('schema').value.trim() }, columns: null, rows: [], total: 0, status: 'Wird gestartet …', state: 'RUNNING' };
  results.set(tabId, result);
  active = true;
  cancelRequested = false;
  nextUri = null;
  $('run').disabled = true;
  $('cancel').disabled = false;
  showResult(result);
  $('empty').hidden = true;
  $('result-note').textContent = 'Abfrage läuft …';
  const start = performance.now();
  let last = {};
  const finish = (state, text, extra = {}) => {
    Object.assign(result, { state, status: text, ...extra });
    addHistory({ title, catalog, schema, from, sql, state, rows: result.total, ms: Math.round(performance.now() - start) });
  };
  try {
    let page = await api('/api/trino/v1/statement', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'X-Trino-Catalog': $('catalog').value.trim(), 'X-Trino-Schema': $('schema').value.trim() },
      body: sql,
    });
    while (true) {
      last = page;
      nextUri = page.nextUri || null;
      if (page.id) result.queryId = page.id;
      if (page.columns && !result.columns) { result.columns = page.columns; if (activeId === tabId) renderColumns(page.columns); }
      const data = page.data || [];
      result.total += data.length;
      const room = MAX_DISPLAY_ROWS - result.rows.length;
      if (room > 0) {
        const chunk = data.slice(0, room);
        result.rows.push(...chunk);
        if (activeId === tabId) appendRows(chunk);
      }
      if (activeId === tabId) $('row-count').textContent = result.total.toLocaleString('de-DE');
      if (cancelRequested && nextUri) {
        await api(nextUri, { method: 'DELETE' });
        finish('', 'Abgebrochen', { note: 'Abfrage in Trino beendet' });
        return;
      }
      if (page.error) {
        const e = page.error, at = e.errorLocation;
        throw new Error(`${e.errorName || 'SQL-Fehler'}${at ? ` · Zeile ${at.lineNumber}, Spalte ${at.columnNumber}` : ''}\n${e.message}`);
      }
      if (!nextUri) break;
      if (activeId === tabId) status(page.stats?.state || 'RUNNING', 'RUNNING');
      page = await api(nextUri);
    }
    const seconds = ((performance.now() - start) / 1000).toFixed(2);
    const s = last.stats || {};
    const extra = {
      note: `${seconds} s${result.total > MAX_DISPLAY_ROWS ? ` · Anzeige auf ${MAX_DISPLAY_ROWS.toLocaleString('de-DE')} Zeilen begrenzt` : ''}`,
      noteDetail: `Trino: ${((s.elapsedTimeMillis || 0) / 1000).toFixed(2)} s · Warteschlange: ${s.queuedTimeMillis || 0} ms · CPU: ${s.cpuTimeMillis || 0} ms · gelesen: ${s.processedRows ?? '–'} Zeilen`,
    };
    if (!result.columns) {
      extra.message = last.updateType || 'Abfrage erfolgreich';
      extra.detail = last.updateCount != null ? `${last.updateCount} Zeilen geändert` : 'Das Statement liefert keine Ergebniszeilen.';
      document.dispatchEvent(new Event('lakehouse-ddl'));
    }
    finish('FINISHED', 'Erfolgreich', extra);
  } catch (error) {
    finish('FAILED', 'Fehlgeschlagen', { error: error.message, note: 'Abfrage prüfen und erneut ausführen' });
    if (nextUri) { try { await api(nextUri, { method: 'DELETE' }); } catch {} }
  } finally {
    nextUri = null;
    active = false;
    $('run').disabled = false;
    $('cancel').disabled = true;
    if (activeId === tabId) showResult(result);
  }
}

// --- history --------------------------------------------------------------------------------
function queryHistory() { try { return JSON.parse(kept().getItem(store('history'))) || []; } catch { return []; } }

function addHistory(entry) {
  const list = [{ at: Date.now(), ...entry }, ...queryHistory()].slice(0, 100);
  kept().setItem(store('history'), JSON.stringify(list));
  if (page === 'history') renderHistory();
  if (page === 'home') renderHome();
}

function renderHistory() {
  const list = queryHistory();
  $('history').replaceChildren(...(list.length ? list.map(queryRow) : [message('Noch keine Abfragen.')]));
}

// One quiet line per query, also on the start page. The state only shows when something went wrong.
function queryRow(entry) {
  const sql = entry.sql.replace(/\s+/g, ' ').trim();
  const state = entry.state === 'FINISHED' ? '' : entry.state === 'FAILED' ? 'Fehlgeschlagen' : 'Abgebrochen';
  const when = new Date(entry.at).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  const row = el('button', { className: 'query-row', title: `${entry.sql.slice(0, 600)}\n\n${(entry.ms / 1000).toFixed(2)} s · ${count(entry.rows)} Zeilen` },
    el('code', { textContent: sql.slice(0, 300) }), state ? el('span', { className: `query-state${entry.state === 'FAILED' ? ' failed' : ''}`, textContent: state }) : '', el('time', { textContent: when }));
  row.addEventListener('click', () => openQuery({ title: entry.title, sql: entry.sql, catalog: entry.catalog, schema: entry.schema, from: entry.from }));
  return row;
}

// --- catalog tree ---------------------------------------------------------------------------
const HIDDEN_SCHEMAS = new Set(['information_schema', 'schema_discovery']);
// `system` in the Iceberg catalog only holds engine metadata, `verbindungen`, `apis` and `importe` the description of connected sources.
// Protected schemas for copies (import_…) appear with their first table; empty ones only mean that something could be there.
async function schemasOf(catalog) {
  const [list, filled] = await Promise.all([rows(`SHOW SCHEMAS FROM ${ident(catalog)}`), catalog === 'lakehouse' ? rows(`SELECT DISTINCT table_schema FROM ${ident(catalog)}.information_schema.tables`) : null]);
  const used = new Set(filled?.map(([schema]) => schema));
  return visibleSchemas(catalog, list).filter((schema) => !filled || !schema.startsWith('import_') || used.has(schema));
}
const visibleSchemas = (catalog, list) => list.map(([s]) => s)
  .filter((s) => !HIDDEN_SCHEMAS.has(s) && !notYetSaved(catalog, s) && !(catalog === 'lakehouse' && ['system', 'verbindungen', 'apis', 'importe'].includes(s))).sort();

// Marks the open object and unfolds the levels above it, each once per visit, so a level folded by hand stays folded.
let unfolded = new Set();
function markTree(parts) {
  const path = JSON.stringify(parts);
  const above = parts.slice(0, -1).map((_, i) => JSON.stringify(parts.slice(0, i + 1)));
  document.querySelectorAll('.tree li.node').forEach((li) => {
    const { object } = li.dataset;
    li.classList.toggle('current', object === path);
    if (object === path) li.scrollIntoView({ block: 'nearest' });
    if (above.includes(object) && !unfolded.has(object)) { unfolded.add(object); li.unfold(); }
  });
}

function treeNode({ label, kind, symbol, path, object, loader, leafInfo }) {
  const li = document.createElement('li');
  li.className = `node ${kind}`;
  li.setAttribute('role', 'treeitem');
  li.dataset.label = label.toLowerCase();
  if (object) li.dataset.object = JSON.stringify(object);
  const row = document.createElement('div');
  row.className = 'node-row';
  const toggle = document.createElement('button');
  toggle.className = 'toggle';
  if (loader) toggle.append(icon('chevron'));
  toggle.disabled = !loader;
  toggle.setAttribute('aria-label', `${label} aufklappen`);
  const name = document.createElement('button');
  name.className = 'name';
  name.append(symbol, label);
  name.title = path ? `Einfügen: ${path}` : label;
  row.append(toggle, name);
  if (leafInfo) {
    const info = document.createElement('small');
    info.textContent = leafInfo;
    row.append(info);
  }
  li.append(row);
  const children = document.createElement('ul');
  children.setAttribute('role', 'group');
  children.hidden = true;
  li.append(children);
  let loaded = false;
  const expand = async () => {
    if (!loader) return;
    if (!children.hidden) { children.hidden = true; li.setAttribute('aria-expanded', 'false'); return; }
    children.hidden = false;
    li.setAttribute('aria-expanded', 'true');
    if (loaded) return;
    children.innerHTML = '<li class="muted">lädt …</li>';
    try {
      const nodes = await loader();
      children.replaceChildren(...(nodes.length ? nodes : [Object.assign(document.createElement('li'), { className: 'muted', textContent: 'leer' })]));
      loaded = true;
      applyFilter();
      if (page === 'catalog') markTree(currentObject());
    } catch (error) {
      children.innerHTML = '';
      const err = document.createElement('li');
      err.className = 'muted error';
      err.textContent = /Access Denied|PERMISSION/.test(error.message) ? 'keine Berechtigung' : error.message.slice(0, 120);
      children.append(err);
    }
  };
  li.unfold = () => { if (children.hidden) expand(); };   // loading marks the next level
  toggle.addEventListener('click', expand);
  // Catalog page: a name opens its page. Editor: it inserts the name into the query.
  name.addEventListener('click', () => {
    if (page === 'catalog' && object && compact.matches && object.length < 3) expand();   // keep browsing
    else if (page === 'catalog' && object) { location.hash = catalogHref(...object); leaveBrowser(); if (children.hidden && !compact.matches) expand(); }
    else if (path && page === 'sql') insertAtCursor(path);
    else expand();
  });
  return { li, row };
}

function catalogNode(catalog) {
  return treeNode({ label: catalog, kind: 'catalog', symbol: icon(catalog === 'lakehouse' ? 'iceberg' : 'database'), object: [catalog], loader: async () =>
    (await schemasOf(catalog))
      .map((schema) => schemaNode(catalog, schema)) }).li;
}

function schemaNode(catalog, schema) {
  const { li, row } = treeNode({ label: schema, kind: 'schema', symbol: icon('schema'), object: [catalog, schema], path: `${ident(catalog)}.${ident(schema)}`, loader: async () =>
    (await listTables(catalog, schema)).map(([table, type]) => tableNode(catalog, schema, table, type === 'VIEW')) });
  const use = document.createElement('button');
  use.className = 'node-action';
  use.textContent = 'Anwenden';
  use.title = 'Schema im SQL-Editor verwenden';
  use.addEventListener('click', () => {
    if (page !== 'sql') {
      openQuery({ catalog, schema });
      return;
    }
    leaveBrowser();
    $('sql').focus();
    $('catalog').value = catalog;
    $('schema').value = schema;
    saveTab();
    document.dispatchEvent(new Event('trino-context-change'));
  });
  row.append(use);
  return li;
}

function tableNode(catalog, schema, table, view) {
  const path = `${ident(catalog)}.${ident(schema)}.${ident(table)}`;
  const { li, row } = treeNode({ label: table, kind: 'table', symbol: icon(view ? 'view' : 'table'), object: [catalog, schema, table], path, loader: async () =>
    (await rows(`SHOW COLUMNS FROM ${path}`)).map(([column, type]) =>
      treeNode({ label: column, kind: 'column', symbol: typeIcon(type), path: ident(column), leafInfo: type }).li) });
  const preview = document.createElement('button');
  preview.className = 'node-action';
  preview.textContent = 'Vorschau';
  preview.title = 'Erste 100 Zeilen in neuem Tab';
  preview.addEventListener('click', () => openQuery({ title: table, sql: `SELECT *\nFROM ${path}\nLIMIT 100`, catalog, schema, from: catalogHref(catalog, schema, table) }, true));
  const details = document.createElement('a');
  details.className = 'node-action';
  details.textContent = 'Details';
  details.title = 'Im Katalog öffnen';
  details.href = catalogHref(catalog, schema, table);
  row.append(preview, details);
  return li;
}

const sourceGroups = ['iceberg', 'sources'];
let treeReady = false;

async function loadTree() {
  const refresh = $('tree-refresh');
  const notice = $('tree-status');
  refresh.disabled = true;
  treeReady = false;
  unfolded = new Set();
  notice.hidden = false;
  notice.textContent = 'Datenquellen werden geladen …';
  for (const id of sourceGroups) {
    $(`${id}-section`).hidden = true;
    $(`${id}-tree`).replaceChildren();
  }
  try {
    const catalogs = (await rows('SHOW CATALOGS')).map(([c]) => c).filter((c) => c !== 'system').sort();
    $('iceberg-tree').replaceChildren(...catalogs.filter((c) => c === 'lakehouse').map(catalogNode));
    $('sources-tree').replaceChildren(...catalogs.filter((c) => c !== 'lakehouse').map(catalogNode));
    treeReady = true;
    applyFilter();
    if (page === 'catalog') markTree(currentObject());
  } catch (error) {
    notice.textContent = `Datenquellen nicht geladen: ${error.message.slice(0, 160)}`;
  } finally {
    refresh.disabled = false;
  }
}

function applyFilter() {
  if (!treeReady) return;
  const text = $('tree-filter').value.trim().toLowerCase();
  // Search loaded branches only. Keep the children of a matching parent visible.
  const visit = (li, parentMatch) => {
    const match = parentMatch || li.dataset.label.includes(text);
    const kids = [...li.querySelectorAll(':scope > ul > li.node')];
    const childMatch = kids.map((kid) => visit(kid, match)).some(Boolean);
    li.hidden = !(match || childMatch);
    return !li.hidden;
  };
  let visible = false;
  for (const id of sourceGroups) {
    const matches = [...$(`${id}-tree`).children].map((node) => visit(node, false)).some(Boolean);
    $(`${id}-section`).hidden = !matches;
    visible ||= matches;
  }
  $('tree-status').hidden = visible;
  if (!visible) $('tree-status').textContent = text ? 'Keine passenden Einträge.' : 'Keine sichtbaren Quellen.';
}

function insertAtCursor(text) {
  leaveBrowser();
  const input = $('sql');
  const { selectionStart: s, selectionEnd: e, value } = input;
  input.value = value.slice(0, s) + text + value.slice(e);
  input.focus();
  input.selectionStart = input.selectionEnd = s + text.length;
  window.paintSql();
  saveTab();
}

// --- start ----------------------------------------------------------------------------------
const currentObject = () => objectParts(location.hash);

function startVisit(about) {
  visit = about;
  for (const key of Object.keys(sessionStorage)) if (key.startsWith('lakehouse-sql:') && !key.endsWith(`:${visit.id}`)) sessionStorage.removeItem(key);
  document.querySelector('.logout').addEventListener('click', () => sessionStorage.clear());
  $('user').textContent = 'Demo';
  $('identity').after(info('Demo', `Du kannst alles lesen und ausprobieren. Abfragen und Berichte gehören nur dir und werden beim Abmelden gelöscht, sonst nach ${visit.idleMinutes} Minuten Pause, spätestens nach ${visit.hours} Stunden.`));
  $('save-view').hidden = true;   // needs write rights
}

async function start() {
  try {
    const me = await api('/api/me');
    user = me.user;
    $('user').textContent = me.user;
    $('avatar').textContent = me.user.slice(0, 1).toUpperCase();
    components = me.components || [];
    groups = me.groups;
    sources = me.sources || [];
    databaseTypes = me.databaseTypes || [];
    sourceKey = me.sourceKey;
    apiKey = me.apiKey;
    $('identity').title = me.groups.length ? `Gruppen: ${me.groups.join(', ')}` : '';
    if (me.demo) { startVisit(me.demo); offerSamples(); }
    renderComponentLinks();
    $('rail-end').append(el('a', { href: '/legal', title: 'Impressum & Datenschutz', ...IN_NEW_TAB }, icon('info'), 'Impressum & Datenschutz'));
  } catch { return; }
  let saved = {};
  try { saved = JSON.parse(kept().getItem(store('tabs'))) || {}; } catch {}
  tabs = Array.isArray(saved.tabs) ? saved.tabs.filter((t) => t && t.id) : [];
  if (tabs.length) activate(tabs.some((t) => t.id === saved.activeId) ? saved.activeId : tabs[0].id);
  else newTab({ sql: 'SELECT *\nFROM lakehouse.auswertung.bahn_puenktlichkeit\nLIMIT 100' });
  route();
  loadTree();
  offerTour();
}

history.replaceState({ position }, '');
window.addEventListener('hashchange', () => { trackPosition(); route(); });
document.querySelector('.logout').addEventListener('click', (event) => { leaving = !(event.metaKey || event.ctrlKey || event.shiftKey); });
$('back').addEventListener('click', goBack);
$('run').addEventListener('click', run);
$('cancel').addEventListener('click', () => { cancelRequested = true; $('cancel').disabled = true; status('Wird abgebrochen …'); });
$('tab-new').addEventListener('click', () => { newTab(); $('sql').focus(); });
$('export').addEventListener('click', exportCsv);
$('tree-refresh').addEventListener('click', () => { document.dispatchEvent(new Event('lakehouse-refresh')); loadTree(); if (page === 'catalog' || page === 'sources') route(); });
$('tree-filter').addEventListener('input', applyFilter);
$('sql').addEventListener('input', () => { clearTimeout(window.saveTimer); window.saveTimer = setTimeout(saveTab, 400); });
for (const id of ['catalog', 'schema']) $(id).addEventListener('change', saveTab);
$('sql').addEventListener('keydown', (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') { event.preventDefault(); run(); }
});
document.addEventListener('lakehouse-ddl', () => document.getElementById('refresh-metadata').click());
// The other deferred scripts define functions used here; run once all are loaded.
document.addEventListener('DOMContentLoaded', start);
