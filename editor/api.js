// Connect an API: address and key, then list, columns and schedule. Like database.js; the server is apis.py, the work is done by
// scripts/api_loader.py, which also runs without the workspace.
// #/sources/api/neu -> #/sources/api/<name>: progress, choice, then its page with the last loads.
let apiKey = null;   // public key of the loader, null for everybody who may not connect APIs
const apiHref = (...parts) => `#/sources/api${parts.map((p) => `/${encodeURIComponent(p)}`).join('')}`;
const API_AUTHS = { none: 'Keine', bearer: 'Token (Bearer)', header: 'Schlüssel im Header', query: 'Schlüssel in der Adresse' };
const API_COLUMN_TYPES = { text: 'Text', integer: 'Ganze Zahl', number: 'Dezimalzahl', date: 'Datum', time: 'Zeitpunkt', zoned: 'Zeitpunkt mit Zeitzone', boolean: 'Ja/Nein' };
const apiCall = (name, options) => api(`/api/apis${name ? `/${name}` : ''}`, options);
const sendApi = (name, body) => apiCall(name, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

async function apiPage([name, part]) {
  if (!apiKey) return name === 'neu' && (tour || visit) ? apiExample() : [message('APIs verbinden dürfen nur Admins.', true)];
  if (name === 'neu' || !name) return [apiForm()];
  const found = await apiCall(encodeURIComponent(name));
  sourcesHead(found.title, `API · ${new URL(found.url).hostname}`);
  if (part === 'zugang') return [apiForm(found)];
  if (found.state === 'waiting') return [progress('Die API wird abgefragt …', 'Das dauert meist nur wenige Sekunden.', apiHref(name), async () => (await apiCall(encodeURIComponent(name))).state !== 'waiting')];
  if (found.state === 'error') {
    const box = el('div', { className: 'result-box', role: 'status' }, el('strong', { textContent: 'Keine brauchbare Antwort' }), el('span', { textContent: found.note }));
    box.dataset.state = 'FAILED';
    return [box, apiForm(found), removeApi(found)];
  }
  return found.state === 'active' ? activeApi(found) : [apiChoice(found), removeApi(found)];
}

// The real form with an example, locked: the guided tour shows it to people who may not connect sources.
function apiExample() {
  const form = apiForm();
  Object.entries({ title: 'Feiertage', name: 'feiertage', url: 'https://date.nager.at/api/v3/publicholidays/2026/DE' }).forEach(([name, value]) => { form.elements[name].value = value; });
  for (const control of form.elements) control.disabled = true;
  return [message('APIs verbinden dürfen nur Admins. Das Formular ist ausgefüllt, aber gesperrt.'), form];
}

// Box that asks until something is finished, then shows the page again.
function progress(title, text, here, finished) {
  const box = el('div', { className: 'result-box', role: 'status' }, el('strong', { textContent: title }), el('span', { textContent: text }));
  box.dataset.state = 'RUNNING';
  const version = sourcesVersion, current = () => location.hash === here && version === sourcesVersion;
  const ask = async () => {
    if (!current()) return;
    const done = await finished().catch(() => false);
    if (!current()) return;
    if (done) { reloadSources().catch(() => {}); showSources(here.split('/').slice(2).map(decodeURIComponent)); } else setTimeout(ask, 2500);
  };
  setTimeout(ask, 2500);
  return box;
}

// `found`: change an existing one. The key is never sent back; left empty it stays, as long as the server stays the same.
function apiForm(found) {
  const save = el('button', { className: 'primary', textContent: found ? 'Speichern und abfragen' : 'Abfragen' });
  const problem = message('', true);
  problem.hidden = true;
  const auth = el('select', { name: 'auth' }, ...Object.entries(API_AUTHS).map(([id, text]) => el('option', { value: id, textContent: text, selected: id === (found?.auth || 'none') })));
  const keyName = formField('Name des Schlüssels', 'keyName', found?.keyName || '', { maxLength: 60, required: false, placeholder: 'X-Api-Key' }, 'Steht in der Anleitung der API.');
  const secret = formField('Schlüssel', 'secret', '', { type: 'password', autocomplete: 'new-password', maxLength: 300, required: false }, found && found.auth !== 'none' ? 'Leer lassen, um den gespeicherten zu behalten.' : 'Wird hier im Browser verschlüsselt und nie wieder angezeigt.');
  const update = () => { secret.hidden = auth.value === 'none'; keyName.hidden = !['header', 'query'].includes(auth.value); };
  auth.addEventListener('change', update);
  update();
  const form = el('form', { className: 'connection', autocomplete: 'off' },
    formField('Titel', 'title', found?.title || '', { maxLength: 80 }, 'So heißt die Quelle in der Oberfläche, zum Beispiel „Feiertage“.'),
    formField('Name in SQL', 'name', found?.name || '', { maxLength: 40, readOnly: Boolean(found) }, found ? 'Lässt sich nicht mehr ändern.' : 'Kleinbuchstaben, Ziffern und _. So heißt auch die Tabelle.'),
    formField('Adresse', 'url', found?.url || '', { type: 'url', maxLength: 1500, placeholder: 'https://api.example.org/daten?jahr=2026' }, 'Beginnt mit https:// und liefert JSON. Einen Schlüssel bitte nicht hier eintragen, sondern unten.'),
    el('label', {}, el('span', { textContent: 'Anmeldung' }), auth), keyName, secret,
    formField('Beschreibung', 'description', found?.description || '', { maxLength: 300, required: false }, 'Freiwillig. Steht unter „Quellen“.'),
    problem, el('div', { className: 'import-action' }, save, el('span', { className: 'muted', textContent: found?.choice ? 'Spalten und Zeitplan bleiben.' : 'Geladen wird noch nichts. Du siehst zuerst, was die API liefert.' })));
  form.elements.url.closest('label').classList.add('wide');
  if (!found) suggestName(form);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const value = Object.fromEntries(new FormData(form));
    save.disabled = true;
    problem.hidden = true;
    try {
      const url = value.url.trim(), named = ['header', 'query'].includes(value.auth) ? value.keyName.trim() : null;
      let hostname;
      try { hostname = new URL(url).hostname; } catch { throw new Error('Das ist keine gültige Adresse.'); }
      const label = ['api', hostname, value.auth, named || ''].join('|');   // as in connections.py: the key only opens for this server
      const encrypted = value.auth !== 'none' && value.secret ? await encryptFor(apiKey, label, value.secret) : null;
      const saved = await sendApi(found && encodeURIComponent(found.name), { name: value.name, title: value.title, description: value.description, url, auth: value.auth, keyName: named, secret: encrypted, label: encrypted && label });
      if (location.hash === apiHref(saved.name)) showSources(['api', saved.name]); else location.hash = apiHref(saved.name);
    } catch (error) { problem.textContent = error.message; problem.hidden = false; save.disabled = false; }
  });
  return form;
}

// Which list of the answer and which columns; how often only for the first set-up, later on the page of the schedule.
function apiChoice(found) {
  const choice = found.choice, same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const box = el('div', { className: 'api-choice' });
  const at = (list) => choice && same(list.path, choice.path) && list.shape === choice.shape;
  let list = found.lists.find(at) || found.lists[0];
  const times = scheduleFields();
  const draw = () => {
    const chosen = at(list) ? choice.columns : null;
    const columns = list.columns.map((column) => { const old = chosen?.find(({ path }) => same(path, column.path)); return { ...column, ...old, use: chosen ? Boolean(old) : true }; });
    const gone = (chosen || []).filter(({ path }) => !list.columns.some((column) => same(path, column.path)));
    const save = el('button', { className: 'primary', textContent: choice ? 'Änderungen speichern und laden' : 'Hinzufügen und laden' });
    const hint = el('span', { className: 'muted', role: 'status' });
    const update = () => {
      const names = columns.filter(({ use }) => use).map(({ name }) => name);
      const problem = !names.length ? 'Wähle mindestens eine Spalte.' : names.find((name) => !NAME_RULE.test(name)) !== undefined ? 'Spaltennamen: Kleinbuchstaben, Ziffern und _, nicht mit einer Ziffer am Anfang.'
        : new Set(names).size < names.length ? 'Jeder Spaltenname darf nur einmal vorkommen.' : '';
      save.disabled = Boolean(problem);
      hint.textContent = problem || `Tabelle import_${found.name}.${found.name}. Zuerst sehen sie nur Admins.`;
      hint.classList.toggle('error', Boolean(problem));
    };
    const table = grid(['', 'In der Antwort', 'Name in der Tabelle', 'Typ', 'Beispiele'], columns.map((column) => {
      const use = el('input', { type: 'checkbox', checked: column.use, ariaLabel: `Spalte ${column.name} übernehmen` });
      const name = el('input', { value: column.name, spellcheck: false, autocomplete: 'off', ariaLabel: `Name von ${column.path.join('.') || 'Wert'}` });
      const type = el('select', { ariaLabel: `Typ von ${column.path.join('.') || 'Wert'}` }, ...Object.entries(API_COLUMN_TYPES).map(([id, text]) => el('option', { value: id, textContent: text, selected: id === column.type })));
      use.addEventListener('change', () => { column.use = use.checked; update(); });
      name.addEventListener('input', () => { column.name = name.value.trim(); update(); });
      type.addEventListener('change', () => { column.type = type.value; });
      return [use, el('span', { className: 'column-title', textContent: column.path.join('.') || 'Wert' }), name, type, el('span', { className: 'column-note', textContent: column.examples.join(' · ') || 'leer' })];
    }));
    table.classList.add('upload-columns');
    save.addEventListener('click', async () => {
      if (!choice && !times.value()) { hint.textContent = 'Bitte eine gültige Zeit angeben.'; hint.classList.add('error'); return; }
      save.disabled = true;
      try {
        await sendApi(`${encodeURIComponent(found.name)}/release`, { path: list.path, shape: list.shape, ...(choice ? Object.fromEntries(['every', 'minute', 'hour', 'weekday', 'day', 'paused'].filter((k) => k in choice).map((k) => [k, choice[k]])) : times.value()),
          columns: columns.filter(({ use }) => use).map(({ path, name, type }) => ({ path, name, type })) });
        showSources(['api', found.name]);
      } catch (error) { hint.textContent = error.message; hint.classList.add('error'); save.disabled = false; }
    });
    const pick = el('select', {}, ...found.lists.map((one, i) => el('option', { value: i, textContent: `${one.path.join('.') || 'Ganze Antwort'} · ${lineCount(one.rows)}`, selected: one === list })));
    pick.addEventListener('change', () => { list = found.lists[pick.value]; draw(); });
    box.replaceChildren(...(found.lists.length > 1 ? [el('div', { className: 'upload-settings' }, el('label', {}, 'Welche Liste?', pick))] : []),
      ...(choice && !at(list) ? [message('Das ist eine andere Liste als bisher. Beim Speichern ändert sich der Aufbau der Tabelle.', true)] : []),
      ...(gone.length ? [message(`In der Antwort nicht mehr zu finden: ${gone.map(({ name }) => name).join(', ')}. Beim Speichern fallen sie weg.`, true)] : []),
      el('div', { className: 'with-info' }, el('h2', { textContent: 'Spalten' }), info('Spalten', `Aus ${lineCount(list.rows)} der letzten Antwort. Ein Wert, der später nicht zum Typ passt, bleibt leer und wird gezählt.`)), table,
      ...(choice ? [] : [el('div', { className: 'with-info' }, el('h2', { textContent: 'Zeitplan' }), info('Zeitplan', 'Jeder Lauf ersetzt den Inhalt. Ältere Stände bleiben eine Woche im Verlauf der Tabelle abfragbar.')), times.node]),
      el('div', { className: 'import-action' }, save, hint));
    update();
  };
  if (!list) return message('Die letzte Antwort enthielt nichts, was sich laden lässt.', true);
  draw();
  return box;
}

async function activeApi(found) {
  const table = [ICEBERG, `import_${found.name}`, found.name], loaded = found.runs.some(({ ok }) => ok);
  const refresh = el('button', { className: 'link', type: 'button', textContent: 'Antwort neu lesen' });
  refresh.addEventListener('click', async () => { refresh.disabled = true; try { await sendApi(`${encodeURIComponent(found.name)}/refresh`, {}); showSources(['api', found.name]); } catch (error) { refresh.after(message(error.message, true)); } });
  return [...(found.busy ? [progress('Wird geladen …', 'Du kannst die Seite verlassen, das Laden läuft weiter.', apiHref(found.name), async () => !(await apiCall(encodeURIComponent(found.name))).busy)] : []),
    ...(found.note ? [message(`Die letzte Abfrage für die Einrichtung ist fehlgeschlagen: ${found.note}`, true)] : []),
    el('div', { className: 'import-action' }, ...(loaded ? [queryAction('primary', ...table), el('a', { className: 'button', href: catalogHref(...table) }, icon('table'), 'Tabelle öffnen'), el('a', { className: 'button', href: catalogHref(...table, 'grants'), textContent: 'Für andere freigeben' })] : [])),
    await scheduleLine({ name: found.name, kind: 'api', added: true }),
    el('details', { className: 'platform' }, el('summary', {}, icon('chevron'), 'Spalten ändern'), apiChoice(found)),
    el('div', { className: 'connection-more' }, refresh, el('a', { href: apiHref(found.name, 'zugang'), textContent: 'Adresse oder Schlüssel ändern' }), removeApi(found))];
}

function removeApi(found) {
  const button = el('button', { className: 'link', type: 'button', textContent: 'API entfernen' });
  button.addEventListener('click', async () => {
    if (!confirm(`„${found.title}“ entfernen? Sie wird nicht mehr geladen. Die Tabelle mit dem letzten Stand bleibt.`)) return;
    button.disabled = true;
    try { await apiCall(encodeURIComponent(found.name), { method: 'DELETE' }); await reloadSources(); location.hash = '#/sources'; } catch (error) { button.after(message(error.message, true)); button.disabled = false; }
  });
  return button;
}

async function openApis() {
  if (!apiKey) return [];
  const { apis } = await apiCall().catch(() => ({ apis: [] }));
  const states = { waiting: 'Wird abgefragt', choose: 'Antwort gelesen, noch nichts ausgewählt', error: 'Keine brauchbare Antwort' };
  return apis.filter(({ choice }) => !choice).map((entry) => unfinished('api', apiHref(entry.name), entry, `API · ${states[entry.state]}`));
}
