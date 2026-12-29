// Page "Quelle hinzufügen": choice of the kind, then a file (upload.js) or a database (this file, server: databases.py).
// #/sources/neu -> #/sources/datenbank/neu/<type> -> #/sources/datenbank/<name>: progress, then tables and groups.
let databaseTypes = [];   // from /api/me, empty for everybody who may not connect databases
let sourceKey = null;       // public key: only the helper next to Trino can read what is encrypted with it
const ADD_HREF = '#/sources/neu';
const databaseHref = (...parts) => `#/sources/datenbank${parts.map((p) => `/${encodeURIComponent(p)}`).join('')}`;
const TLS_MODES = { verify: 'Ja, mit geprüftem Zertifikat', require: 'Ja, ohne Prüfung des Zertifikats', none: 'Nein' };
const canAddSource = () => Boolean(uploadSource() || databaseTypes.length || apiKey);
const databaseCall = (name, options) => api(`/api/databases${name ? `/${name}` : ''}`, options);
const sendDatabase = (name, body) => databaseCall(name, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

// Secrets leave the browser encrypted, for one helper in the cluster and only for this connection: with another address the label
// differs and nobody can open them. The labels are the same as in connections.py.
async function encryptFor(publicKey, label, secret) {
  const algorithm = { name: 'RSA-OAEP', hash: 'SHA-256' }, text = new TextEncoder(), plain = text.encode(secret);
  if (plain.length > 300) throw new Error('Das ist zu lang (höchstens 300 Zeichen).');
  const key = await crypto.subtle.importKey('spki', Uint8Array.from(atob(publicKey), (c) => c.charCodeAt(0)), algorithm, false, ['encrypt']);
  return btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.encrypt({ name: 'RSA-OAEP', label: text.encode(label) }, key, plain))));
}
const encryptPassword = (password, { type, host, port, database, user: account, tls }) => encryptFor(sourceKey, [type, host, port, database || '', account, tls].join('|'), password);

// Sources of the signed-in person after a change, without reloading the page.
async function reloadSources() {
  sources = (await api('/api/me')).sources || [];
  document.dispatchEvent(new Event('lakehouse-ddl'));
  loadTree();
}

// The ways to add a source, on the page Quellen itself and as a page of its own.
function sourceWays() {
  const way = (href, symbol, title, text) => el('a', { className: 'source-way', href }, icon(symbol), el('span', {}, el('strong', { textContent: title }), el('span', { className: 'muted', textContent: text })));
  return el('div', { className: 'source-ways' },
    ...(uploadSource() ? [way(UPLOAD_HREF, 'file', 'Datei hochladen', visit ? 'Beispieldateien' : 'CSV, TXT, JSON oder Excel')] : []),
    ...databaseTypes.map(({ id, title }) => way(databaseHref('neu', id), 'database', `${title} verbinden`, 'Tabellen direkt abfragen')),
    ...(apiKey || visit ? [way(apiHref('neu'), 'api', 'API verbinden', visit ? 'Nur zum Ansehen' : 'JSON nach Zeitplan laden')] : []));
}
const sourceChoice = () => canAddSource() ? [sourceWays()] : [message('Quellen hinzufügen dürfen nur Admins.', true)];

async function databasePage([name, type]) {
  if (!databaseTypes.length) return [message('Datenbanken verbinden dürfen nur Admins.', true)];
  if (name === 'neu') {
    const kind = databaseTypes.find(({ id }) => id === type);
    return kind ? [connectionForm(kind)] : sourceChoice();
  }
  const found = await databaseCall(encodeURIComponent(name));
  const kind = databaseTypes.find(({ id }) => id === found.type);
  sourcesHead(found.title, `${found.typeTitle} · ${found.host}:${found.port}${found.database ? ` · ${found.database}` : ''}`);
  if (type === 'zugang') return [connectionForm(kind, found)];
  if (found.state === 'waiting') return [waiting(found)];
  if (found.state === 'error') {
    return [el('div', { className: 'result-box', role: 'status' }, el('strong', { textContent: 'Keine Verbindung' }), el('span', { textContent: 'Bitte Adresse, Port, Benutzer, Passwort und Verschlüsselung prüfen.' }), el('span', { className: 'muted', textContent: found.note })), connectionForm(kind, found), removal(found)]
      .map((node, i) => { if (!i) node.dataset.state = 'FAILED'; return node; });
  }
  return releaseForm(found);
}

// Shared by the forms for databases and APIs.
function formField(label, name, value, props = {}, hint = '') {
  const input = el('input', { name, value, spellcheck: false, autocomplete: 'off', required: true, ...props });
  return el('label', {}, el('span', { textContent: label }), input, hint ? el('small', { className: 'muted', textContent: hint }) : '');
}
// The name for SQL follows the title until somebody types one.
function suggestName(form) {
  let own = false;
  form.elements.name.addEventListener('input', () => { own = true; });
  form.elements.title.addEventListener('input', () => { if (!own) form.elements.name.value = sqlName(form.elements.title.value, '').slice(0, 40); });
}
const unfinished = (kind, href, entry, text) => el('section', { className: 'area source-card' },
  el('h2', {}, kindIcon(kind), el('a', { href, textContent: entry.title })),
  el('p', { className: 'muted', textContent: text }), el('div', { className: 'starts' }, el('a', { className: 'button', href, textContent: 'Einrichtung fortsetzen' })));

// Type, address and account. `found`: change an existing connection; the password is never sent back, so it is asked for again.
function connectionForm(kind, found) {
  const tls = el('select', { name: 'tls' }, ...Object.entries(TLS_MODES).map(([id, text]) => el('option', { value: id, textContent: text, selected: id === (found?.tls || 'verify') })));
  const warning = message('Ohne Verschlüsselung gehen Passwort und Daten lesbar durch das Netz. Nur in einem Netz, dem du vertraust.', true);
  const check = () => { warning.hidden = tls.value !== 'none'; };
  tls.addEventListener('change', check);
  check();
  const save = el('button', { className: 'primary', textContent: 'Speichern und verbinden' });
  const problem = message('', true);
  problem.hidden = true;
  const form = el('form', { className: 'connection', autocomplete: 'off' },
    formField('Titel', 'title', found?.title || '', { maxLength: 80 }, 'So heißt die Quelle in der Oberfläche, zum Beispiel „Warenwirtschaft“.'),
    formField('Name in SQL', 'name', found?.name || '', { maxLength: 40, readOnly: Boolean(found) }, found ? 'Lässt sich nicht mehr ändern.' : 'Kleinbuchstaben, Ziffern und _. Abfragen beginnen damit: name.schema.tabelle'),
    formField('Adresse', 'host', found?.host || '', { maxLength: 253, placeholder: 'db.example.org' }),
    formField('Port', 'port', found?.port || kind.port, { type: 'number', min: 1, max: 65535 }),
    kind.database ? formField('Datenbank', 'database', found?.database || '', { maxLength: 63 }) : '',
    formField('Benutzer', 'user', found?.user || '', { maxLength: 128 }, 'Am besten ein eigenes Konto, das nur lesen darf.'),
    formField('Passwort', 'password', '', { type: 'password', autocomplete: 'new-password', maxLength: 300 }, 'Wird hier im Browser verschlüsselt und nie wieder angezeigt.'),
    el('label', {}, el('span', { textContent: 'Verschlüsselt verbinden' }), tls),
    formField('Beschreibung', 'description', found?.description || '', { maxLength: 300, required: false }, 'Freiwillig. Steht unter „Quellen“.'),
    warning, problem, el('div', { className: 'import-action' }, save, el('span', { className: 'muted', textContent: found?.state === 'active' ? 'Bis die neue Verbindung steht, ist die Quelle nicht abfragbar.' : 'Freigegeben wird noch nichts. Die Tabellen wählst du im nächsten Schritt.' })));
  if (!found) suggestName(form);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const value = Object.fromEntries(new FormData(form));
    const body = { ...value, type: kind.id, port: Number(value.port), database: value.database ?? null };
    save.disabled = true;
    problem.hidden = true;
    try {
      body.password = await encryptPassword(value.password, body);
      const saved = await sendDatabase(found && encodeURIComponent(found.name), body);
      const target = databaseHref(saved.name);
      if (location.hash === target) showSources(['datenbank', saved.name]); else location.hash = target;
    } catch (error) {
      problem.textContent = error.message;
      problem.hidden = false;
      save.disabled = false;
    }
  });
  return form;
}

function waiting(found) {
  const box = el('div', { className: 'result-box', role: 'status' }, el('strong', { textContent: 'Verbindung wird aufgebaut …' }), el('span', { textContent: 'Das dauert meist nur wenige Sekunden. Du kannst die Seite verlassen und später unter „Quellen“ weitermachen.' }));
  box.dataset.state = 'RUNNING';
  const here = databaseHref(found.name), version = sourcesVersion;
  const ask = async () => {
    if (location.hash !== here || version !== sourcesVersion) return;
    const now = await databaseCall(encodeURIComponent(found.name)).catch(() => null);
    if (location.hash !== here || version !== sourcesVersion) return;
    if (now && now.state !== 'waiting') { if (now.state === 'active') reloadSources(); showSources(['datenbank', found.name]); } else setTimeout(ask, 3000);
  };
  setTimeout(ask, 3000);
  return box;
}

async function releaseForm(found) {
  const active = found.state === 'active';
  const { available: tables, cut, roles } = found;
  const gone = found.tables.filter((table) => !tables.includes(table));
  const chosen = new Set(found.tables.filter((table) => tables.includes(table)));
  const boxes = tables.map((table) => {
    const input = el('input', { type: 'checkbox', checked: chosen.has(table) });
    input.addEventListener('change', () => { if (input.checked) chosen.add(table); else chosen.delete(table); update(); });
    return { table, input, node: el('label', { className: 'check' }, input, el('code', { textContent: table })) };
  });
  const filter = el('input', { type: 'search', placeholder: 'Tabellen filtern …', ariaLabel: 'Tabellen filtern' });
  const shown = () => boxes.filter(({ node }) => !node.hidden);
  filter.addEventListener('input', () => { for (const { table, node } of boxes) node.hidden = !table.toLowerCase().includes(filter.value.trim().toLowerCase()); update(); });
  const all = el('button', { className: 'link', type: 'button' });
  all.addEventListener('click', () => {
    const on = shown().some(({ input }) => !input.checked);
    for (const { table, input } of shown()) { input.checked = on; if (on) chosen.add(table); else chosen.delete(table); }
    update();
  });
  const people = Object.entries(roles).map(([role, title]) => ({ role, input: el('input', { type: 'checkbox', checked: found.groups.includes(role) }), title }));
  const save = el('button', { className: 'primary', textContent: active ? 'Änderungen speichern' : 'Quelle hinzufügen' });
  const hint = el('span', { className: 'muted', role: 'status' });
  const update = () => {
    save.disabled = !chosen.size;
    hint.textContent = chosen.size ? `${count(chosen.size)} von ${count(tables.length)} Tabellen freigegeben.` : 'Wähle mindestens eine Tabelle.';
    hint.classList.remove('error');
    all.textContent = shown().some(({ input }) => !input.checked) ? 'Alle auswählen' : 'Alle abwählen';
    all.hidden = !shown().length;
  };
  save.addEventListener('click', async () => {
    save.disabled = true;
    try {
      await sendDatabase(`${encodeURIComponent(found.name)}/release`, { tables: [...chosen], groups: people.filter(({ input }) => input.checked).map(({ role }) => role) });
      hint.textContent = 'Wird freigegeben …';
      for (let i = 0; i < 15 && !(await rows('SHOW CATALOGS')).some(([name]) => name === found.name); i++) await new Promise((done) => setTimeout(done, 1000));   // the rules are kept for some seconds
      await reloadSources();
      location.hash = '#/sources';
    } catch (error) { hint.textContent = error.message; hint.classList.add('error'); save.disabled = false; }
  });
  update();
  return [
    ...(gone.length ? [message(`In der Datenbank nicht mehr zu finden: ${gone.join(', ')}. Beim Speichern fallen sie weg.`, true)] : []),
    el('div', { className: 'with-info' }, el('h2', { textContent: 'Freigegebene Tabellen' }), info('Freigegebene Tabellen', 'Nur diese Tabellen sind sichtbar und lesbar, auch für Admins. Neue Tabellen der Datenbank kommen nicht von selbst dazu.')),
    tables.length ? el('div', { className: 'card table-choice' }, el('div', { className: 'table-choice-head' }, filter, all), el('div', { className: 'table-choice-list' }, ...boxes.map(({ node }) => node)))
      : message('Das Konto sieht in dieser Datenbank keine Tabellen. Bitte dort Leserechte vergeben und die Seite neu laden.', true),
    ...(cut ? [message(`Es gibt mehr als ${count(tables.length)} Tabellen, gezeigt werden die ersten.`, true)] : []),
    el('h2', { textContent: 'Wer darf sie lesen?' }),
    el('div', { className: 'people-choice' }, el('label', { className: 'check' }, el('input', { type: 'checkbox', checked: true, disabled: true }), 'Admins'),
      ...people.map(({ input, title }) => el('label', { className: 'check' }, input, title))),
    el('div', { className: 'import-action' }, save, hint),
    el('div', { className: 'connection-more' }, refreshTables(found), el('a', { href: databaseHref(found.name, 'zugang'), textContent: 'Adresse oder Passwort ändern' }), removal(found))];
}

// On the page of a connected database: which of its tables are copied (scripts/table_loader.py). When: page of the schedule (schedules.js).
async function databaseSchedule(name) {
  const found = await databaseCall(encodeURIComponent(name)), { plan, busy } = found, here = `#/sources/${encodeURIComponent(name)}`;
  const boxes = found.tables.map((table) => ({ table, input: el('input', { type: 'checkbox', checked: Boolean(plan?.tables.includes(table)) }) }));
  const times = plan ? null : scheduleFields(null, () => update());
  const save = el('button', { className: 'primary', textContent: 'Speichern und importieren' }), hint = el('span', { className: 'muted', role: 'status' });
  const chosen = () => boxes.filter(({ input }) => input.checked).map(({ table }) => table);
  function update() {
    if (!boxes.length) return;
    const valid = plan || times?.value();
    save.disabled = !chosen().length || !valid;
    hint.classList.remove('error');
    hint.textContent = !chosen().length ? 'Wähle mindestens eine Tabelle.' : !valid ? 'Bitte eine gültige Zeit angeben.' : `Ziel: import_${name}. Zuerst sehen die Kopien nur Admins.`;
  }
  for (const { input } of boxes) input.addEventListener('change', update);
  const send = async (button, body) => {
    button.disabled = true;
    try { await sendDatabase(`${encodeURIComponent(name)}/schedule`, body); await reloadSources(); showSources([name]); } catch (error) { hint.textContent = error.message; hint.classList.add('error'); button.disabled = false; }
  };
  const kept = () => { const { tables, since, ...rest } = plan; return rest; };
  save.addEventListener('click', () => send(save, { tables: chosen(), ...(plan ? kept() : times.value()) }));
  const end = el('button', { className: 'link', type: 'button', textContent: 'Import beenden' });
  end.addEventListener('click', () => { if (confirm('Import beenden? Der Zeitplan wird gelöscht. Die importierten Tabellen bleiben mit dem letzten Stand.')) send(end, { tables: [] }); });
  update();
  const form = el('details', { className: 'platform' }, el('summary', {}, icon('chevron'), plan ? 'Tabellen ändern' : 'Import einrichten'),
    el('div', { className: 'api-choice' }, el('div', { className: 'card table-choice' }, el('div', { className: 'table-choice-list' }, ...boxes.map(({ table, input }) => el('label', { className: 'check' }, input, el('code', { textContent: table }))))),
    ...(plan ? [] : [times.node]), el('div', { className: 'import-action' }, save, hint), ...(plan ? [el('div', { className: 'connection-more' }, end)] : [])));
  return [el('div', { className: 'with-info' }, el('h2', { textContent: 'Regelmäßiger Import' }), info('Regelmäßiger Import', 'Kopiert die gewählten Tabellen vollständig ins Lakehouse. Jeder Lauf ersetzt den Inhalt, ältere Stände bleiben eine Woche im Verlauf der Tabelle abfragbar.'),
    ...(plan ? [el('span', { className: 'muted', textContent: plan.tables.join(', ') })] : [])),
    ...(busy ? [progress('Wird importiert …', 'Du kannst die Seite verlassen, der Import läuft weiter.', here, async () => !(await databaseCall(encodeURIComponent(name))).busy)] : []),
    ...(plan ? [await scheduleLine({ name, kind: 'database', added: true })] : []), form];
}

// The list is as old as the last look into the database.
function refreshTables(found) {
  const button = el('button', { className: 'link', type: 'button', textContent: 'Tabellenliste neu laden' });
  button.addEventListener('click', async () => {
    button.disabled = true;
    try { await sendDatabase(`${encodeURIComponent(found.name)}/refresh`, {}); showSources(['datenbank', found.name]); } catch (error) { button.after(message(error.message, true)); button.disabled = false; }
  });
  return button;
}

function removal(found) {
  const button = el('button', { className: 'link', type: 'button', textContent: 'Verbindung entfernen' });
  button.addEventListener('click', async () => {
    if (!confirm(`„${found.title}“ entfernen? Abfragen und Berichte darauf funktionieren dann nicht mehr. Die Datenbank selbst und schon importierte Tabellen bleiben.`)) return;
    button.disabled = true;
    try { await databaseCall(encodeURIComponent(found.name), { method: 'DELETE' }); await reloadSources(); location.hash = '#/sources'; }
    catch (error) { button.after(message(error.message, true)); button.disabled = false; }
  });
  return button;
}

// On the page Quellen: connections nobody can use yet, only for people who may finish them.
async function openConnections() {
  if (!databaseTypes.length) return [];
  const { databases } = await databaseCall().catch(() => ({ databases: [] }));
  const states = { waiting: 'Verbindung wird aufgebaut', choose: 'Verbunden, noch keine Tabelle freigegeben', error: 'Keine Verbindung' };
  return databases.filter(({ state }) => state !== 'active').map((entry) => unfinished('database', databaseHref(entry.name), entry, `${entry.typeTitle} · ${states[entry.state]}`));
}
