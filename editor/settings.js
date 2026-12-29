// Components of the lakehouse (components.json, read by the server) and the settings page.
// Settings belong to the person and this browser; rights and components are only shown here.
const componentUrl = (id) => components.find((c) => c.id === id)?.url;
const componentIcon = ({ icon: name }) => icon(Object.hasOwn(ICONS, name) ? name : 'component');
const COMPONENT_GROUPS = ['Daten speichern', 'Abfragen und auswerten', 'Zugriff regeln'];   // as in components.py
const IN_NEW_TAB = { target: '_blank', rel: 'noreferrer' };

function renderComponentLinks() {
  for (const c of components.filter(({ url }) => url)) {
    const link = el('a', { href: c.url, ...IN_NEW_TAB }, componentIcon(c), c.name, icon('external'));
    link.dataset.about = `${c.purpose}, öffnet in einem neuen Tab`;   // becomes the tooltip in showRail
    if (c.id !== 'docs') $('links').hidden = false;
    $(c.id === 'docs' ? 'rail-end' : 'links').append(link);
  }
  showRail();
}

// The same choices as the buttons next to the navigation and the catalog tree.
const VIEWS = [['rail', false, 'Navigation nur mit Symbolen'], ['rail-sql', true, 'Navigation im SQL-Editor nur mit Symbolen'],
  ['tree-catalog', true, 'Katalogbaum neben dem Katalog'], ['tree-sources', false, 'Katalogbaum neben den Quellen'], ['tree-sql', false, 'Katalogbaum im SQL-Editor']];

function showSettings() {
  const section = (title, about, ...content) => el('section', { className: 'setting' }, el('div', { className: 'with-info' }, el('h2', { textContent: title }), about ? info(title, about) : ''), ...content);
  const button = (text, act) => { const node = el('button', { type: 'button', textContent: text }); node.addEventListener('click', act); return el('div', {}, node); };
  const choices = VIEWS.map(([key, standard, text]) => {
    const box = el('input', { type: 'checkbox', id: `view-${key}`, checked: remembered()[key] ?? standard });
    box.addEventListener('change', () => { remember(key, box.checked); showRail(); });
    return el('label', { className: 'check' }, box, text);
  });
  const demoUsage = el('div');
  if (!visit && groups.includes('lakehouse-admins')) showDemoUsage(demoUsage, section);
  const queries = queryHistory().length;
  $('settings-body').replaceChildren(
    section('Konto', 'Gruppen bestimmen, was du sehen und ändern darfst.', el('dl', { className: 'card facts' },
      el('dt', { textContent: 'Angemeldet als' }), el('dd', { textContent: user }), el('dt', { textContent: 'Gruppen' }), el('dd', { textContent: groups.join(', ') || 'keine' }))),
    section('Ansicht', 'Gilt nur in diesem Browser und auf breiten Bildschirmen.', el('div', { className: 'choices' }, ...choices),
      button('Ansicht zurücksetzen', () => { kept().removeItem(store('view')); showRail(); showSettings(); })),
    section('Abfrageverlauf', 'Liegt nur in diesem Browser. Offene Abfragen im Editor bleiben erhalten.', el('p', { textContent: queries === 1 ? '1 Abfrage gespeichert' : `${count(queries)} Abfragen gespeichert` }),
      queries ? button('Verlauf löschen', () => { if (confirm('Den Abfrageverlauf in diesem Browser löschen?')) { kept().removeItem(store('history')); showSettings(); } }) : ''),
    demoUsage,
    section('Komponenten', '', ...COMPONENT_GROUPS.map((name) => [name, components.filter((c) => c.group === name)])
      .filter(([, entries]) => entries.length).map(([name, entries]) => el('div', { className: 'component-group' }, el('h3', { textContent: name }),
        el('ul', { className: 'card components' }, ...entries.map((c) => el('li', {}, componentIcon(c),
          c.url ? el('a', { href: c.url, ...IN_NEW_TAB }, c.name, icon('external')) : el('span', { textContent: c.name }), el('span', { className: 'muted', textContent: c.purpose }))))))));
}

// For admins: how far visitors of the public demo get. Sums per day only, see usage.py.
async function showDemoUsage(box, section) {
  const usage = await api('/api/usage').catch(() => null);   // no demo here
  if (!usage) return;
  const cell = (text, number) => el('td', { textContent: text, className: number ? 'number' : '' });
  box.append(section('Demo-Nutzung', 'Zahl der Besuche, in denen der Schritt mindestens einmal vorkam. Gespeichert sind nur Tagessummen.',
    el('div', { className: 'card table-wrap' }, el('table', { className: 'usage' },
      el('thead', {}, el('tr', {}, ...['Schritt', '7 Tage', `${usage.days} Tage`].map((textContent, i) => el('th', { textContent, className: i ? 'number' : '' })))),
      el('tbody', {}, ...usage.steps.map((step) => el('tr', {}, cell(step.title), cell(count(step.week), true), cell(count(step.all), true))))))));
}
