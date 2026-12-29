// "Freigaben": tab of a table or view, section of a schema. Iceberg: direct grants from Lakekeeper, changed there with the rights of the
// signed-in person. Connected sources: the groups configured in sources.json, read-only. See grants.py.
const PRIVILEGES = { select: 'Lesen', describe: 'Metadaten sehen', write: 'Lesen und schreiben', modify: 'Lesen, schreiben und löschen',
  ownership: 'Eigentümer', pass_grants: 'Eigene Rechte weitergeben', manage_grants: 'Freigaben verwalten', manage_tags: 'Tags verwalten', create: 'Tabellen anlegen',
  project_admin: 'Projekt-Admin', data_admin: 'Daten-Admin' };
const RIGHT_INFO = 'Lesen: Daten abfragen. Lesen und schreiben: zusätzlich Zeilen einfügen, ändern und löschen. Tabellen anlegen (nur am Schema): neue Tabellen und Views in diesem Schema.';
const hint = (text) => el('p', { className: 'hint', textContent: text });
const heading = (text, about) => el('div', { className: 'with-info' }, el('h2', { textContent: text }), about ? info(text, about) : '');

// Display name first, the technical name stays visible.
function grantee({ type, name, label }) {
  const kind = { role: 'Rolle', group: 'Gruppe', user: 'Konto' }[type];
  return el('span', { className: 'grantee' }, label || name, ' ', el('small', { className: 'hint', textContent: `${kind}${label ? ` · ${name}` : ''}` }));
}

// One line per person or role and level, with all its privileges.
function byGrantee(entries) {
  const lines = new Map();
  for (const entry of entries) {
    const key = JSON.stringify([entry.type, entry.name, entry.level]);
    const right = PRIVILEGES[entry.privilege] || entry.privilege;
    lines.set(key, lines.has(key) ? { ...entry, rights: `${lines.get(key).rights}, ${right}` } : { ...entry, rights: right });
  }
  return [...lines.values()];
}

// The comment is set by the guided import, but everybody who may change the table can change it, too.
async function importedFrom({ catalog, schema, name, view }) {
  if (view) return null;
  const [found] = await rows(`SELECT comment FROM system.metadata.table_comments WHERE catalog_name = ${literal(catalog)} AND schema_name = ${literal(schema)} AND table_name = ${literal(name)}`).catch(() => []);
  return /^Import aus (\S+)$/.exec(found?.[0] || '')?.[1] || null;
}

async function grantsContent(context, notice) {
  const { catalog, schema, name } = context;
  const object = { catalog, schema, ...(name ? { table: name } : {}) };
  const [data, origin] = await Promise.all([api(`/api/grants?${new URLSearchParams(object)}`), catalog === ICEBERG && name ? importedFrom(context) : null]);
  const box = el('div', { className: 'grants' });
  if (data.kind === 'source') {
    box.append(heading('Freigaben', 'Diese Freigaben sind fest eingerichtet und lassen sich hier nicht ändern.'),
      grid(['Wer', 'Recht'], data.groups.map((group) => [grantee({ type: 'group', name: group }), 'Lesen'])));
    return box;
  }
  if (origin) {
    box.append(el('div', { className: 'with-info' }, hint(`Importkopie aus ${origin}`),
      info('Importkopie', 'Hier stehen die Freigaben dieser Tabelle, nicht die der Quelle.')));
  }
  if (!data.readable) {
    box.append(heading('Direkte Freigaben'), message('Du darfst dieses Objekt sehen, aber nicht seine Freigaben.'));
    if (data.kind === 'view') box.append(viewHint(data));
    return box;
  }
  const change = async (role, privilege, action, done) => {
    for (const control of box.querySelectorAll('button, select')) control.disabled = true;
    const version = objectVersion;
    let result;
    try {
      const { changed } = await api('/api/grants', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...object, id: data.id, role, privilege, action }) });
      result = { text: changed ? `${done} Das wirkt nach bis zu etwa 10 Sekunden.` : 'Keine Änderung nötig: Der Stand war schon so.' };
    } catch (error) { result = { text: `Nicht geändert. ${error.message}`, error: true }; }
    let next;
    try { next = await grantsContent(context, result); } catch (error) { next = message(`${result.text} Neu laden fehlgeschlagen: ${error.message}`, true); }
    if (version !== objectVersion) return;
    box.replaceWith(next);
    next.querySelector?.('.grant-result')?.focus();
  };
  const label = (role) => role.label || role.name;
  const what = { namespace: 'dieses Schema', view: 'diese View', table: 'diese Tabelle' }[data.kind];
  const may = { select: `darf ${what} lesen`, write: `darf ${what} lesen und schreiben`, create: 'darf in diesem Schema Tabellen anlegen' };
  box.append(heading('Direkte Freigaben', data.canGrant ? RIGHT_INFO : 'Du kannst die Freigaben sehen, aber nicht ändern.'));
  if (notice) {
    const status = message(notice.text, notice.error);
    status.classList.add('grant-result');
    status.tabIndex = -1;
    box.append(status);
  }
  const editable = data.canRevoke && data.direct.some((entry) => entry.shareable || entry.fixed);
  box.append(data.direct.length ? grid(['Wer', 'Recht', ...(editable ? [''] : [])], data.direct.map((entry) => {
    const line = [grantee(entry), PRIVILEGES[entry.privilege] || entry.privilege];
    if (!editable) return line;
    if (!entry.shareable) return [...line, entry.fixed ? el('span', { className: 'hint', textContent: 'Grundeinstellung' }) : ''];
    const button = el('button', { textContent: 'Entziehen', ariaLabel: `„${PRIVILEGES[entry.privilege]}“ für ${label(entry)} entziehen` });
    button.addEventListener('click', () => change(entry.name, entry.privilege, 'revoke', `„${PRIVILEGES[entry.privilege]}“ für ${label(entry)} entzogen.`));
    return [...line, button];
  })) : message('Keine direkten Freigaben.'));

  const has = (role, right) => data.direct.some((entry) => entry.type === 'role' && entry.name === role.name && entry.privilege === right);
  const open = data.roles.map((role) => ({ ...role, rights: (role.rights || []).filter((right) => !has(role, right)) })).filter((role) => role.rights.length);
  if (data.canGrant && open.length) {
    const who = el('select', { name: 'role' }, ...open.map((role) => el('option', { value: role.name, textContent: label(role) })));
    const right = el('select', { name: 'privilege' });
    const effect = hint('');
    const chosen = () => open.find((role) => role.name === who.value);
    // Says before the click what the grant would do: nothing new, or open the data to anonymous visitors.
    const explain = () => {
      const role = chosen();
      const above = data.inherited?.find((entry) => entry.type === 'role' && entry.name === role.name);
      effect.textContent = right.value === 'select' && above ? `${label(role)}: liest hier schon, geerbt von: ${above.level}. Eine eigene Freigabe ändert daran nichts.`
        : role.public ? 'Besucher der Demo melden sich nicht an. Was du freigibst, ist damit öffentlich lesbar.' : '';
      effect.hidden = !effect.textContent;
    };
    const offer = () => { right.replaceChildren(...chosen().rights.map((value) => el('option', { value, textContent: PRIVILEGES[value] }))); explain(); };
    who.addEventListener('change', offer);
    right.addEventListener('change', explain);
    offer();
    const form = el('form', {}, el('label', {}, 'Wer', who), el('label', {}, 'Recht', right), el('button', { textContent: 'Freigeben' }));
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const role = chosen();
      if (role.public && !confirm(`${[schema, name].filter(Boolean).join('.')} wird öffentlich lesbar, auch ohne Anmeldung. Wirklich freigeben?`)) return;
      change(role.name, right.value, 'grant', `${label(role)} ${may[right.value]}.`);
    });
    box.append(form, effect);
    if (data.protected && name) box.append(hint('Eine Freigabe öffnet genau dieses Objekt auch für Personen ohne Zugriff auf die Quelle.'));
  }
  if (data.protected && !name) box.append(hint('Die Rechte an diesem Schema kommen von der Quelle. Einzelne Tabellen gibst du auf ihrer Seite frei.'));
  if (data.kind === 'view') box.append(viewHint(data));

  if (data.inherited) {
    const inherited = byGrantee(data.inherited);
    box.append(fold('inherited', 'Geerbter Lesezugriff', `${inherited.length} ${inherited.length === 1 ? 'Eintrag' : 'Einträge'}`,
      data.inherited.length ? grid(['Wer', 'Recht', 'Geerbt von'], inherited.map((entry) => [grantee(entry), entry.rights, entry.level])) : message('Kein geerbter Lesezugriff.')));
    box.querySelector('.fold h2').after(info('Geerbter Lesezugriff', 'Wer hier steht, kann auch ohne direkte Freigabe lesen. Technische Konten sind nicht aufgeführt.'));
  } else box.append(hint('Zugriff kann auch von höherer Ebene geerbt sein. Das ist mit deinen Rechten nicht sichtbar, und ein Entzug hier hebt ihn nicht auf.'));
  return box;
}

const viewHint = (data) => hint(data.invoker
  ? 'Diese View läuft mit den Rechten der abfragenden Person. Sie braucht auch Rechte auf die Tabellen darunter.'
  : 'Diese View läuft mit den Rechten ihres Eigentümers.');

tableTabs.grants = { label: 'Freigaben', async load(context) {
  document.querySelector('#object-tabs [aria-current]').scrollIntoView({ block: 'nearest', inline: 'nearest' });   // last tab on small screens
  return [await grantsContent(context)];
} };

// Below the tables of a schema. Without the right to see grants there is nothing to show.
async function schemaGrants(schema) {
  const node = await grantsContent({ catalog: ICEBERG, schema });
  return node.querySelector('form, table') ? node : null;
}
