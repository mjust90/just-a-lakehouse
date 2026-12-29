// Page Zeitpläne: everything that loads by itself, whatever the technology. One row per source, and a page for each with schedule and runs.
// The work is done in the cluster: scripts/api_loader.py, table_loader.py and demo_loader.py. Saving a schedule starts nothing.
// Admins see and change all of them; others see those of the sources they may read.
let schedulesVersion = 0;
const EVERY = { hour: 'Stündlich', day: 'Täglich', week: 'Wöchentlich', month: 'Monatlich' };
const WEEKDAYS = ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'];
const scheduleHref = (name) => `#/schedules/${encodeURIComponent(name)}`;
const two = (n) => String(n).padStart(2, '0');

function rhythm({ every, minute = 0, hour, weekday, day = 1 }) {
  if (every === 'hour') return `Stündlich, Minute ${two(minute)}`;
  return `${every === 'day' ? 'Täglich' : every === 'week' ? `Jeden ${WEEKDAYS[weekday - 1]}` : `Am ${day}. des Monats`}, ${two(hour)}:${two(minute)} Uhr`;
}
const scheduleText = (plan) => plan.paused ? 'Zeitplan pausiert' : rhythm(plan);

// The next time, as Date. Schedules are in German time, the browser may be anywhere. As slot() in scripts/helper.py, only forwards.
const german = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', hour: 'numeric', hourCycle: 'h23', day: 'numeric', weekday: 'short' });
function nextRun({ every, minute = 0, hour, weekday, day = 1, paused }, now = new Date()) {
  if (paused) return null;
  const at = new Date(now);
  at.setUTCMinutes(minute, 0, 0);
  if (at <= now) at.setTime(at.getTime() + 36e5);
  for (let i = 0; i < 24 * 63 && every !== 'hour'; i++, at.setTime(at.getTime() + 36e5)) {
    const p = Object.fromEntries(german.formatToParts(at).map(({ type, value }) => [type, value]));
    if (Number(p.hour) === hour && (every !== 'week' || ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(p.weekday) + 1 === weekday) && (every !== 'month' || Number(p.day) === day)) break;
  }
  return at;
}

const moment = (date) => {
  const days = Math.round((new Date(date).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 864e5), time = date.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  const name = { '-1': 'Gestern', 0: 'Heute', 1: 'Morgen' }[days];
  return `${name || date.toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric' })}, ${time}`;
};
const spanText = (seconds) => seconds == null ? '' : seconds < 90 ? `${seconds.toLocaleString('de-DE', { maximumFractionDigits: seconds < 10 ? 1 : 0 })} s` : `${count(Math.round(seconds / 60))} min`;
const monthText = (month) => new Date(`${month}-01T12:00:00`).toLocaleDateString('de-DE', { month: 'long', year: 'numeric' });

// --- one job, whatever loads it: { source, plan, running, runs: [{ at, trigger, ok, text, seconds }] } ---------------------------------
const asked = new Map();   // source -> id of a request the loader of the demo data has not answered yet
async function platformState({ name, loads, schedule }) {   // scripts/demo_loader.py: the state is at the loaded table, for everybody who may read it
  const [schema, table] = Object.values(loads)[0].split('.');
  const [found] = await rows(`SELECT value FROM ${ICEBERG}.${ident(schema)}.${ident(`${table}$properties`)} WHERE key = 'lakehouse.loads'`).catch(() => []);   // no table yet
  const state = { plan: schedule, running: null, request: null, runs: [], ...(found ? JSON.parse(found[0]) : {}) };
  if (state.request === asked.get(name)) asked.delete(name);
  return state;
}
const mayManage = () => canAddSource() && !visit;
// Admins get the schedule with the source; for everybody else it is at the table.
const currentPlan = async (source) => !source.schedule || source.added || mayManage() ? source.schedule : (await platformState(source)).plan;

function apiRun(run) {
  const misfits = run.misfits ? `, ${count(run.misfits)} ${run.misfits === 1 ? 'Wert passte' : 'Werte passten'} nicht zum Typ und ${run.misfits === 1 ? 'blieb' : 'blieben'} leer` : '';
  return { ...run, text: run.ok ? `${lineCount(run.rows)}${run.changed ? '' : ', unverändert'}${misfits}` : run.note };
}
const databaseRun = (run) => ({ ...run, text: run.ok ? `${run.tables === 1 ? '1 Tabelle' : `${count(run.tables)} Tabellen`}, ${lineCount(run.rows)}` : run.note });
function platformRun(run) {
  if (!run.ok) return { ...run, text: run.note };
  return { ...run, text: run.new === false ? 'Keine neuen Daten' : !run.months.length ? 'Auswertung neu berechnet' : `${run.months.length === 1 ? monthText(run.months[0]) : `${count(run.months.length)} Monate`}, ${lineCount(run.rows)}` };
}
async function scheduleJob(source) {
  const key = encodeURIComponent(source.name);
  if (source.added && isDatabase(source)) { const { plan, busy, runs } = await databaseCall(key); return { source, plan, running: busy, runs: runs.map(databaseRun) }; }
  if (source.added) { const { choice, busy, runs } = await apiCall(key); return { source, plan: choice, running: busy, runs: runs.map(apiRun) }; }
  const state = await platformState(source);
  return { source, plan: mayManage() ? source.schedule : state.plan, running: Boolean(state.running) || asked.has(source.name), runs: state.runs.map(platformRun) };
}
async function sendSchedule({ name, added, kind }, part, body = {}) {
  const key = `${encodeURIComponent(name)}/${part}`;
  if (added) return (isDatabase({ kind }) ? sendDatabase : sendApi)(key, body);
  const answer = await api(`/api/sources/${key}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (part === 'load') asked.set(name, answer.id);
  return answer;
}

// --- parts ---------------------------------------------------------------------------------------
function runState({ plan, running, runs }) {
  const [text, state] = running ? ['Läuft', 'RUNNING'] : plan.paused ? ['Pausiert', 'PAUSED'] : runs.length && !runs[0].ok ? ['Fehlgeschlagen', 'FAILED'] : ['Aktiv', 'FINISHED'];
  const node = el('span', { className: 'run-state', textContent: text });
  node.dataset.state = state;
  return node;
}
const lastText = ({ runs: [run] }) => run ? moment(new Date(run.at)) : 'Noch nie';
const nextText = ({ plan }) => { const next = nextRun(plan); return next ? moment(next) : '–'; };

// The fields of a schedule, also for the first set-up of an API or a database.
function scheduleFields(plan, changed = () => {}) {
  const every = el('select', {}, ...Object.entries(EVERY).map(([id, text]) => el('option', { value: id, textContent: text, selected: id === (plan?.every || 'day') })));
  const weekday = el('select', {}, ...WEEKDAYS.map((text, i) => el('option', { value: i + 1, textContent: text, selected: i + 1 === (plan?.weekday || 1) })));
  const day = el('select', {}, ...Array.from({ length: 28 }, (_, i) => el('option', { value: i + 1, textContent: `${i + 1}.`, selected: i + 1 === (plan?.day || 1) })));
  const time = el('input', { type: 'time', required: true, value: `${two(plan?.hour ?? 6)}:${two(plan?.minute ?? 0)}` });
  const minute = el('input', { type: 'number', min: 0, max: 59, required: true, value: plan?.minute ?? 0 });
  const field = (text, input) => el('label', {}, el('span', { textContent: text }), input);
  const parts = { week: field('Wochentag', weekday), month: field('Tag im Monat', day), time: field('Uhrzeit', time), hour: field('Minute', minute) };
  const update = () => {
    parts.week.hidden = every.value !== 'week'; parts.month.hidden = every.value !== 'month'; parts.time.hidden = every.value === 'hour'; parts.hour.hidden = every.value !== 'hour';
    changed();
  };
  const value = () => {
    const [h, m] = time.value.split(':').map(Number), hourly = every.value === 'hour';
    if (hourly ? !minute.checkValidity() : !time.value) return null;
    return { every: every.value, hour: hourly ? plan?.hour ?? 6 : h, minute: hourly ? Number(minute.value) : m, weekday: Number(weekday.value), day: Number(day.value) };
  };
  const node = el('div', { className: 'schedule-fields' }, field('Rhythmus', every), parts.week, parts.month, parts.time, parts.hour);
  node.addEventListener('input', update);
  update();
  return { node, value };
}

// On the page of a source: the state in one line, everything else on the page of the schedule.
async function scheduleLine(source) {
  const job = await scheduleJob(source), { plan, runs: [last] } = job;
  return el('section', { className: 'card schedule-line' }, icon('time'), el('strong', { textContent: rhythm(plan) }), runState(job),
    el('span', { className: 'muted', textContent: [last && `Letzter Lauf: ${moment(new Date(last.at))}`, !plan.paused && `Nächster Lauf: ${nextText(job)}`].filter(Boolean).join(' · ') }),
    el('a', { className: 'button', href: scheduleHref(source.name), textContent: mayManage() ? 'Zeitplan verwalten' : 'Zeitplan ansehen' }));
}

// --- pages ---------------------------------------------------------------------------------------
async function showSchedules([name] = [], keep = false) {
  const version = ++schedulesVersion, find = () => name && sources.find((one) => one.name === name && one.schedule);
  if (name && !find()) await reloadSchedules().catch(() => {});   // set up a moment ago
  if (version !== schedulesVersion) return;
  const source = find();
  $('schedules-title').textContent = source ? source.title : 'Zeitpläne';
  $('schedules-text').textContent = '';
  $('schedules-info').replaceChildren(...(name ? [] : [info('Zeitpläne', 'Wann welche Quelle automatisch geladen wird. Schlägt ein Lauf fehl, bleibt der letzte Stand der Daten abfragbar.')]));
  if (name) showPath(['Zeitpläne', '#/schedules'], [source ? source.title : name, scheduleHref(name)]);
  if (!keep) { $('schedules-actions').replaceChildren(); $('schedules-body').replaceChildren(message('lädt …')); }
  let content, job;
  try {
    if (name && !source) content = [message('Diesen Zeitplan gibt es nicht, oder er ist für dich nicht freigegeben.', true)];
    else if (name) { job = await scheduleJob(source); content = schedulePage(job); } else content = await scheduleList();
  } catch (error) { content = [message(readable(error), true)]; }
  if (version !== schedulesVersion) return;
  $('schedules-actions').replaceChildren(...(job ? scheduleActions(job) : []));
  $('schedules-body').replaceChildren(...content);
  if (job?.running || content.running) watchRun(version, name);
}
// While something runs: look again, but never replace a form somebody is working in.
function watchRun(version, name) {
  setTimeout(async () => {
    if (version !== schedulesVersion) return;
    const busy = document.querySelector('#schedules-body form[data-changed]');
    if (busy) watchRun(version, name); else { await reloadSchedules().catch(() => {}); if (version === schedulesVersion) showSchedules(name ? [name] : [], true); }
  }, 3000);
}
const reloadSchedules = async () => { sources = (await api('/api/me')).sources || []; };

async function scheduleList() {
  const own = sources.filter(({ schedule }) => schedule);
  if (!own.length) return [message(mayManage() ? 'Noch kein Zeitplan. Er entsteht beim Einrichten einer API oder auf der Seite einer verbundenen Datenbank.' : 'Für dich ist kein Zeitplan freigegeben.')];
  const jobs = await Promise.all(own.map((source) => scheduleJob(source).catch((error) => ({ source, error: readable(error) }))));
  const list = grid(['Quelle', 'Status', 'Zeitplan', 'Nächster Lauf', 'Letzter Lauf', 'Ergebnis'], jobs.map((job) => {
    const link = el('a', { className: 'object-link', href: scheduleHref(job.source.name) }, kindIcon(job.source.kind), job.source.title);
    if (job.error) return [link, '', el('span', { className: 'run-failed', textContent: job.error }), '', '', ''];
    const [last] = job.runs;
    return [link, runState(job), rhythm(job.plan), nextText(job), lastText(job), el('span', { className: last && !last.ok ? 'run-failed' : '', textContent: last?.text || '–', title: last?.text || '' })];
  }));
  list.classList.add('schedule-list');
  return Object.assign([list], { running: jobs.some(({ running }) => running) });
}

function scheduleActions(job) {
  if (!mayManage()) return [];
  const { source, plan, running } = job, problem = el('span', { className: 'error', role: 'alert' });
  const action = (textContent, work, options = {}) => {
    const button = el('button', { textContent, ...options });
    button.addEventListener('click', async () => {
      button.disabled = true;
      try { await work(); await reloadSchedules(); showSchedules([source.name], true); } catch (error) { problem.textContent = error.message; button.disabled = false; }
    });
    return button;
  };
  const { every, minute = 0, hour, weekday, day = 1, paused } = plan;
  return [problem, action(paused ? 'Fortsetzen' : 'Pausieren', () => sendSchedule(source, 'times', { every, minute, hour, weekday, day, paused: !paused })),
    action(running ? 'Läuft …' : 'Jetzt ausführen', () => sendSchedule(source, 'load'), { className: 'primary', disabled: running })];
}

function schedulePage(job) {
  const { source, plan, runs } = job, facts = (list) => el('dl', { className: 'card schedule-facts' }, ...list.map(([title, value]) => el('div', {}, el('dt', { textContent: title }), el('dd', {}, value))));
  const head = facts([['Status', runState(job)], ['Zeitplan', rhythm(plan)], ['Nächster Lauf', nextText(job)], ['Letzter Lauf', lastText(job)], ['Quelle', el('a', { href: sourceHref(source), textContent: source.title })]]);
  const shown = 10, history = (list) => grid(['Beginn', 'Auslöser', 'Status', 'Ergebnis', 'Dauer'], list.map((run) => {
    const state = el('span', { className: 'run-state', textContent: run.ok ? 'Erfolgreich' : 'Fehlgeschlagen' });
    state.dataset.state = run.ok ? 'FINISHED' : 'FAILED';
    return [moment(new Date(run.at)), { admin: 'Manuell', plan: 'Zeitplan' }[run.trigger] || '–', state, run.text, spanText(run.seconds)];
  }));
  const log = el('div', { className: 'schedule-runs' }, runs.length ? history(runs.slice(0, shown)) : message('Noch keine Läufe.'));
  if (runs.length > shown) {
    const more = el('button', { className: 'link', type: 'button', textContent: `Alle ${count(runs.length)} Läufe anzeigen` });
    more.addEventListener('click', () => log.replaceChildren(history(runs)));
    log.append(more);
  }
  return [head, ...(mayManage() ? [el('h2', { textContent: 'Zeitplan ändern' }), scheduleForm(job)] : []), el('h2', { textContent: 'Läufe' }), log];
}

function scheduleForm({ source, plan }) {
  const save = el('button', { className: 'primary', textContent: 'Speichern' }), undo = el('button', { type: 'button', textContent: 'Verwerfen' }), hint = el('span', { className: 'muted', role: 'status' });
  const form = el('form', { className: 'card schedule-form', noValidate: true });
  const before = JSON.stringify(scheduleFields(plan).value());
  const update = () => {
    if (!fields) return;
    const value = fields.value(), changed = JSON.stringify(value) !== before;
    save.disabled = !value || !changed;
    undo.hidden = !changed;
    if (changed) form.dataset.changed = ''; else delete form.dataset.changed;
    hint.classList.toggle('error', !value);
    hint.textContent = !value ? 'Bitte eine gültige Zeit angeben.' : !changed ? '' : plan.paused ? 'Der Zeitplan bleibt pausiert.' : `Nächster Lauf: ${moment(nextRun(value))}`;
  };
  let fields;
  fields = scheduleFields(plan, () => update());
  undo.addEventListener('click', () => form.replaceWith(scheduleForm({ source, plan })));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (save.disabled) return;
    save.disabled = true;
    try { await sendSchedule(source, 'times', { ...fields.value(), paused: Boolean(plan.paused) }); await reloadSchedules(); showSchedules([source.name], true); } catch (error) { hint.textContent = error.message; hint.classList.add('error'); save.disabled = false; }
  });
  form.append(fields.node, el('div', { className: 'import-action' }, save, undo, hint));
  update();
  return form;
}
