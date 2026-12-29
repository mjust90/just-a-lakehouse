// Guided tour: one small panel that walks through the real pages and dims everything but what it talks about. Nothing is a mock-up and
// nothing is locked, so people can try things while it is open. Offered once per browser, later from the start page.
// A step: page (hash or a function that opens it), target (selector of the part that stays bright), title, text.
const tourSeen = {
  get: () => remembered().tour === 'seen',
  set: () => remember('tour', 'seen'),
};
let tour = null;   // { steps, at, node }
let tourVersion = 0;
let shadeTimer = 0;

// A table everybody recognises, if it is there. Otherwise the first one in the lakehouse, otherwise the steps about it are left out.
async function tourTable() {
  const tables = (await searchIndex.loadTables().catch(() => [])).filter((t) => t.catalog === ICEBERG && !t.view);
  return tables.find((t) => t.schema === 'auswertung' && t.name === 'bahn_puenktlichkeit') || tables.find((t) => t.schema === 'auswertung') || tables[0];
}

// A report of one's own, prepared in the builder. A draft somebody already has there stays.
let tourDraft = null;   // { key, form } as prepared
function openTourReport(path) {
  const key = reportHref(...path);
  if (!drafts.has(key)) {
    const share = { column: 'verspaetet', aggregate: 'share', of: 'halte', label: 'Anteil verspäteter Halte', format: 'percent' };
    const month = { column: 'datum', label: 'Monat', format: 'month' }, kind = { column: 'zugart', label: 'Zugart' };
    const form = formFrom({ title: 'Mein Bericht', description: '', shared: false, body: { source: path, filters: [{ column: 'bahnhof', label: 'Bahnhof', all: 'Alle Bahnhöfe', value: '' }],
      widgets: [{ type: 'figures', columns: [share] }, { type: 'lines', x: month, series: kind, y: share }, { type: 'table', columns: [month, kind, share] }] } });
    drafts.set(key, form);
    tourDraft = { key, form: JSON.stringify(form) };
  }
  location.hash = key;
}
function dropTourDraft() {   // unchanged, it would only surprise later
  if (tourDraft && JSON.stringify(drafts.get(tourDraft.key)) === tourDraft.form) drafts.delete(tourDraft.key);
  tourDraft = null;
}

function tourSteps(table, report, writable) {
  const path = table && [ICEBERG, table.schema, table.name];
  const name = table && `${table.schema}.${table.name}`;
  const rail = name === 'auswertung.bahn_puenktlichkeit';
  const scheduled = sources.find((source) => source.schedule && !source.added);
  const sql = rail ? "SELECT bahnhof,\n       sum(halte) AS halte,\n       cast(100.0 * sum(puenktlich) / sum(puenktlich + verspaetet) AS decimal(4, 1)) AS puenktlich_prozent\nFROM lakehouse.auswertung.bahn_puenktlichkeit\nWHERE zugart = 'Fernverkehr'\nGROUP BY bahnhof\nHAVING sum(puenktlich + verspaetet) > 0\nORDER BY halte DESC"
    : table && `SELECT *\nFROM ${path.map(ident).join('.')}\nLIMIT 100`;
  return [
    { page: '#/home', target: '.areas', title: 'Ein Ort für alle Daten',
      text: 'Ein Lakehouse speichert Daten in offenen Formaten und macht sie wie eine Datenbank abfragbar. Die Oberfläche folgt dem Weg der Daten: Integration, Lakehouse, Analyse.' },
    { page: '#/sources', target: '#sources-body', title: 'Integration: Quellen anbinden',
      text: sources.length ? 'Woher die Daten kommen. Datenbanken kannst du direkt abfragen, ohne sie zu kopieren. Dateien und APIs holt das Lakehouse nach Zeitplan, danach fragst du sie dort ab.' + (visit ? ' Hier liegen die Wetterdaten in einer PostgreSQL-Datenbank, die Bahndaten kommen als Dateien.' : '')
        : 'Bestehende Datenbanken lassen sich direkt abfragen oder als Tabelle ins Lakehouse übernehmen. Quellen sind geschützt, für dein Konto ist hier keine freigegeben.' },
    scheduled && { page: `#/schedules/${scheduled.name}`, target: '#schedules-body', title: 'Integration: Daten nach Zeitplan laden',
      text: 'Das Lakehouse holt neue Daten selbst. Jeder Lauf wird geprüft, bevor er den bisherigen Stand ersetzt, danach wird die Auswertung neu berechnet. Hier stehen der nächste Lauf und die Ergebnisse der letzten.' + (visit ? ' Admins ändern hier Rhythmus und Uhrzeit, pausieren den Zeitplan oder starten ihn sofort.' : '') },
    visit ? { page: UPLOAD_HREF, target: '#sources-body', title: 'Integration: eine Datei hinzufügen',
      text: 'Probier es aus: Beispieldatei anklicken, Spalten und Vorschau ansehen, als Tabelle speichern. Danach steht sie im Katalog und lässt sich mit den Bahndaten verknüpfen. Datenbanken und APIs verbindet ein Admin genauso im Browser.' }
    : { page: apiHref('neu'), target: '#sources-body', title: 'Integration: eine Quelle hinzufügen',
      text: apiKey ? 'So verbindest du eine API: Adresse eintragen, Vorschau prüfen, Spalten und Zeitplan wählen. Datenbanken und Dateien fügst du genauso im Browser hinzu.'
        : 'So verbindet ein Admin eine API, hier mit Feiertagen als Beispiel: Adresse eintragen, Vorschau prüfen, Spalten und Zeitplan wählen. Datenbanken und Dateien kommen genauso im Browser dazu.' },
    { page: catalogHref(ICEBERG), target: '#object-body', title: 'Lakehouse: vom Rohstoff zur Auswertung',
      text: rail ? '„rohdaten“ enthält die Zughalte der Deutschen Bahn und das Wetter des Deutschen Wetterdienstes, so wie sie geliefert wurden. „auswertung“ verbindet beides und ist die Grundlage für Abfragen und Berichte.'
        : 'Rohdaten liegen so, wie sie geliefert wurden, in „rohdaten“. „auswertung“ bereitet sie für Abfragen und Berichte auf.' },
    table && { page: catalogHref(...path), target: '#object-tabs', title: 'Eine Tabelle verstehen',
      text: `${name} zeigt Spalten, Kennzahlen und eine Vorschau. Unter „Verlauf“ steht jede Änderung, auch ältere Stände bleiben abfragbar.` },
    table && { page: () => openQuery({ title: 'Führung', sql, catalog: ICEBERG, schema: table.schema, from: '#/tour' }), hash: '#/sql', target: '#page-sql', title: 'Analyse: Fragen mit SQL stellen',
      text: `Die Abfrage ist vorbereitet${rail ? ' und vergleicht, wie pünktlich Fernzüge an den Bahnhöfen sind' : ''}. Klick auf „Ausführen“ und sieh dir das Ergebnis an.` },
    { page: report ? entryHref(report.id) : '#/analysis', target: '#analysis-body', title: 'Analyse: Berichte ansehen',
      text: report ? `„${report.title}“ zeigt auf einen Blick, an welchen Tagen und zu welcher Uhrzeit: je dunkler, desto häufiger. Wähle oben einen Bahnhof und sieh, was sich ändert.` : 'Berichte stellst du ohne SQL zusammen. Größere Dashboards entstehen in Superset.' },
    rail && writable && { page: () => openTourReport(path), hash: reportHref(...path), target: '#analysis-body', title: 'Analyse: einen eigenen Bericht bauen',
      text: 'Tabelle, Spalten, KPI, Diagramm und Filter sind schon gewählt. Klick unten auf „Vorschau“ und filtere dort nach einem Bahnhof: KPI und Diagramm ändern sich mit.' + (visit ? ' Speichern gilt nur für deinen Besuch.' : ' Gespeichert wird erst, wenn du es willst.') },
    table && { page: catalogHref(...path, 'grants'), target: '#object-body', title: 'Rechte an einer Stelle',
      text: 'Wer eine Tabelle sehen darf, steht direkt an der Tabelle. Die Regeln gelten überall gleich: im Katalog, in SQL und in Berichten.' },
    { page: '#/settings', target: '#settings-body .components', title: 'Aus offenen Bausteinen',
      text: 'Die Plattform besteht aus Open-Source-Komponenten. Die Daten liegen im offenen Format Apache Iceberg, auch andere Werkzeuge können sie lesen.' },
    table && { page: '#/home', target: '.areas.overview', title: 'Und jetzt du',
      text: 'Unten auf der Startseite steht dein Einblick: ein Bericht mit seinen KPIs oder das Ergebnis einer Abfrage. Was dort steht, bestimmst du selbst. '
        + ((canAddSource() && !visit) || !rail ? 'Dazu siehst du, was zuletzt aktualisiert wurde.' : 'Daneben stehen Beispielabfragen: Ein Klick öffnet die Abfrage und zeigt die Antwort.') },
  ].filter(Boolean);
}

function markTourTarget(selector) {
  document.querySelectorAll('.tour-target').forEach((node) => node.classList.remove('tour-target'));
  const node = selector && document.querySelector(selector);
  if (!node) { $('tour-shade').hidden = true; return; }
  node.classList.add('tour-target');
  requestAnimationFrame(followTarget);
  node.scrollIntoView({ block: compact.matches ? 'start' : 'nearest' });   // small screens: the panel covers the lower part
}

// The bright window of the shade lies over the target and follows it: pages load, scroll and change their size.
function followTarget() {
  const node = document.querySelector('.tour-target');
  const shade = $('tour-shade');
  if (!node) { shade.hidden = true; return; }
  const gap = 6;
  const box = node.getBoundingClientRect();
  let [left, top, right, bottom] = [box.left - gap, box.top - gap, box.right + gap, box.bottom + gap];
  for (let up = node.parentElement; up && up !== document.body; up = up.parentElement) {   // only what is scrolled into view
    if (getComputedStyle(up).overflowY === 'visible') continue;
    const view = up.getBoundingClientRect();
    [left, top, right, bottom] = [Math.max(left, view.left), Math.max(top, view.top), Math.min(right, view.right), Math.min(bottom, view.bottom)];
  }
  shade.hidden = !box.width || right <= left || bottom <= top;   // somebody went to another page: nothing to point at
  const scale = cssScale();
  Object.assign(shade.style, { left: `${left / scale}px`, top: `${top / scale}px`, width: `${(right - left) / scale}px`, height: `${(bottom - top) / scale}px` });
  clearTimeout(shadeTimer);
  shadeTimer = setTimeout(() => requestAnimationFrame(followTarget), 30);
}

function tourPanel(title, text, note, ...buttons) {
  const heading = el('h2', { id: 'tour-title', textContent: title, tabIndex: -1 });
  const close = el('button', { type: 'button', className: 'icon', title: 'Führung beenden', ariaLabel: 'Führung beenden' }, icon('close'));
  close.addEventListener('click', endTour);
  $('tour').replaceChildren(el('div', { className: 'tour-head' }, heading, close), el('p', { textContent: text }),
    el('div', { className: 'tour-foot' }, el('span', { className: 'muted', textContent: note }), ...buttons));
  $('tour').hidden = false;
  heading.focus({ preventScroll: true });
}
const tourButton = (label, act, primary) => {
  const node = el('button', { type: 'button', className: primary ? 'primary' : '', textContent: label });
  node.addEventListener('click', act);
  return node;
};

function showTourStep(at) {
  tour.at = at;
  const { page: open, title, text, target } = tour.steps[at];
  const last = at === tour.steps.length - 1;
  if (typeof open === 'function') open(); else location.hash = open;
  if (compact.matches) showBrowser(false);
  tourPanel(title, text, `${at + 1} von ${tour.steps.length}`, ...(at ? [tourButton('Zurück', () => showTourStep(at - 1))] : []),
    last ? tourButton('Fertig', () => { endTour(); location.hash = '#/home'; if (visit) sayGoodbye(); }, true) : tourButton('Weiter', () => showTourStep(at + 1), true));
  setTimeout(() => { if (tour?.at === at) { markTourTarget(target); $('tour-title').focus({ preventScroll: true }); } });   // after route(), the editor takes the focus
}

async function startTour() {
  const version = ++tourVersion;
  tourSeen.set();
  tourPanel('Führung', 'wird vorbereitet …', '');
  const [table, library] = await Promise.all([tourTable(), loadLibrary().catch(() => ({ entries: [] }))]);
  if (version !== tourVersion) return;
  tour = { steps: tourSteps(table, library.entries.find((entry) => entry.id === 'rail-times' && entry.access !== false), library.writable), at: 0 };
  countStep('tour');
  showTourStep(0);
}

// After the last step, for visitors only: they have no other way to find out whom to ask.
function sayGoodbye() {
  countStep('toured');
  const contact = visit.contact && el('a', { className: 'button primary', href: `mailto:${visit.contact}?subject=${encodeURIComponent('Just a Lakehouse')}`, textContent: 'E-Mail schreiben' });
  contact?.addEventListener('click', () => countStep('contact'));
  tourPanel('Das war die Führung', `Sieh dich gern weiter um.${contact ? ` Fragen oder Anregungen? Schreib an ${visit.contact}.` : ''}`, '', tourButton('Weiter umsehen', endTour), ...(contact ? [contact] : []));
}

function endTour() {
  tourVersion++;
  tour = null;
  dropTourDraft();
  tourSeen.set();
  markTourTarget();
  $('tour').hidden = true;
  $('tour').replaceChildren();
}

// Asked once, on the start page only: somebody who opened a link wants to see that page.
function offerTour() {
  if (page !== 'home' || tourSeen.get()) return;
  tourPanel('Möchtest du eine kurze Führung?', 'In wenigen Schritten durch die Plattform: woher die Daten kommen, wie sie aufbereitet sind und wie du sie auswertest.' + (visit ? ' Was du dabei anlegst, sieht niemand sonst und wird am Ende gelöscht.' : ''), '',
    tourButton('Nein danke', endTour), tourButton('Führung starten', startTour, true));
}
$('tour-start').addEventListener('click', startTour);
$('tour').addEventListener('keydown', (event) => { if (event.key === 'Escape') endTour(); });
