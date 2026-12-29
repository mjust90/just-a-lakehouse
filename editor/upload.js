// Upload of a file as a new table (filereader.js reads it in the browser). The rows go to Trino as statements of the
// signed-in person, so there is no endpoint and no account of its own. Target is the protected schema of the source
// for uploads in sources.json; whoever else may read a table gets a grant on it.
const uploadSource = () => sources.find(({ kind, importSchema: schema }) => kind === 'files' && schema);
const UPLOAD_HREF = '#/sources/datei';
const CHUNK = 700_000;   // bytes per statement; Trino accepts a million characters
const uploadOrigin = (file) => `Datei: ${file}`;
const PARTIAL = 'Unvollständiger Upload: ';
// Trino reads these names as metadata of another table.
const RESERVED = /^(files|history|snapshots|partitions|manifests|refs|properties|entries|metadata_log_entries|all_\w+|position_deletes)$/;
const NAME_RULE = /^[a-z_][a-z0-9_]{0,99}$/;
let upload = null;   // the file on the page: survives a look at another page, not a reload

const lineCount = (number) => `${count(number)} ${number === 1 ? 'Zeile' : 'Zeilen'}`;
const uploading = () => upload?.state === 'RUNNING';
const uploadHere = () => page === 'sources' && location.hash === UPLOAD_HREF;

async function uploadPage() {
  const source = uploadSource();
  if (source?.sample && !upload) return [samplePicker()];
  if (!source || (!source.sample && !(await writableSchemas([source.importSchema])).length)) return [message('Dateien hochladen dürfen nur Personen mit Schreibrecht auf das Schema für Uploads.', true)];
  if (!upload) return [filePicker()];
  if (upload.state) return [uploadResult()];
  upload.tables = await importedTables(source.name);
  return uploadForm();
}
const refreshUpload = () => { if (uploadHere()) showSources(['datei']); };

function filePicker(problem) {
  const input = el('input', { type: 'file', accept: FILE_KINDS, id: 'upload-file' });
  const drop = el('label', { className: 'drop', htmlFor: 'upload-file' }, icon('file'), el('strong', { textContent: 'Datei auswählen oder hierher ziehen' }),
    el('span', { className: 'muted', textContent: `CSV, TXT, JSON oder Excel (.xlsx), höchstens ${bytes(FILE_LIMITS.bytes)} und ${count(FILE_LIMITS.rows)} Zeilen` }), input);
  const box = el('div', { className: 'upload-start' }, drop, problem ? message(problem, true) : '',
    message('Gespeichert wird erst, wenn du die Vorschau bestätigst.'));
  const take = async (file) => {
    if (!file) return;
    drop.replaceChildren(el('span', { textContent: `${file.name} wird gelesen …` }));
    await new Promise((done) => setTimeout(done, 30));   // paint first, reading blocks the page for a moment
    try {
      await takeFile(file);
      refreshUpload();
    } catch (error) { upload = null; box.replaceWith(filePicker(error.message)); }
  };
  input.addEventListener('change', () => take(input.files[0]));
  drop.addEventListener('dragover', (event) => { event.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (event) => { event.preventDefault(); drop.classList.remove('over'); take(event.dataTransfer.files[0]); });
  return box;
}

async function takeFile(file) {
  upload = { ...await openFile(file), file: file.name, sheet: 0, table: sqlName(file.name.replace(/\.[^.]+$/, ''), 'datei') };
  await readTable();
}

// Rows of the file with the chosen settings. header undefined: decide by looking at the first row.
async function readTable(header) {
  const { kind } = upload;
  const all = kind === 'text' ? readCsv(upload.text, upload.delimiter) : kind === 'excel' ? await upload.readSheet(upload.sheet) : upload.rows;
  const width = all.reduce((most, row) => Math.max(most, row.length), 0);
  if (!all.length) fail(kind === 'excel' ? `Das Blatt „${upload.sheets[upload.sheet]}“ ist leer.` : 'Die Datei enthält keine Zeilen.');
  checkSize(all.length - 1, width);
  upload.uneven = kind === 'text' ? all.filter((row) => row.length !== all[0].length).length : 0;
  const isName = (value) => !isEmpty(value) && !/^[\d.,:\s+-]+$/.test(value);
  upload.header = header ?? (kind === 'json' || (all.length > 1 && all[0].every(isName) && !(kind === 'text' && !upload.delimiter)));
  const titles = upload.header ? all[0] : [];
  upload.data = upload.header ? all.slice(1) : all;
  if (!upload.data.length) fail('Unter der Kopfzeile steht nichts.');
  const values = Array.from({ length: width }, (_, i) => upload.data.map((row) => row[i] ?? null));
  const german = kind === 'text' && (upload.delimiter === ';' || values.some((list) => list.some((value) => value && GERMAN.test(value.trim()))));
  const names = uniqueNames(values.map((_, i) => sqlName(titles[i], width === 1 && !upload.header ? 'text' : `spalte_${i + 1}`)));
  upload.columns = values.map((list, i) => ({ index: i, title: titles[i], name: names[i], use: !(list.every(isEmpty) && isEmpty(titles[i])), values: list, ...guessType(list, german) }));
  upload.columns.forEach(convert);
}

// Values as they are stored. What does not fit the chosen type becomes empty and is counted.
function convert(column) {
  const type = COLUMN_TYPES[column.type];
  column.misfits = [];
  column.stored = column.values.map((value) => {
    if (type.read ? isEmpty(value) : value === null || value === '') return null;
    if (!type.read) return value.replaceAll('\0', '');
    const read = type.read(value.trim());
    if (read === undefined) { column.misfits.push(value); return null; }
    return read;
  });
  column.sql = type.sql || decimalType(column.stored);
}

const usedColumns = () => upload.columns.filter(({ use }) => use);

// What still has to be corrected, or null.
function uploadProblem() {
  const used = usedColumns(), names = used.map(({ name }) => name), { table, tables } = upload;
  if (!NAME_RULE.test(table)) return 'Tabellenname: Kleinbuchstaben, Ziffern und _, nicht mit einer Ziffer am Anfang.';
  if (RESERVED.test(table)) return `Tabellenname: „${table}“ ist für Trino reserviert.`;
  if (tables.has(table) && !tables.get(table)?.startsWith(uploadOrigin(''))) return `Eine Tabelle „${table}“ gibt es schon, und sie stammt nicht aus einem Upload.`;
  if (!used.length) return 'Wähle mindestens eine Spalte.';
  const wrong = names.find((name) => !NAME_RULE.test(name));
  if (wrong !== undefined) return `Spaltenname „${wrong}“: Kleinbuchstaben, Ziffern und _, nicht mit einer Ziffer am Anfang.`;
  const twice = names.find((name, i) => names.indexOf(name) !== i);
  return twice ? `Den Spaltennamen „${twice}“ gibt es doppelt.` : null;
}

function uploadForm() {
  const { file, kind, data, sample } = upload;
  const again = async (change, header = upload.header) => {
    const before = { ...upload };
    Object.assign(upload, change);
    try { await readTable(header); refreshUpload(); } catch (error) { upload = before; notice.textContent = error.message; notice.hidden = false; refreshSettings(); }
  };
  const choice = (label, options, value, use) => {
    const select = el('select', {}, ...options.map(([id, text]) => el('option', { value: id, textContent: text, selected: String(id) === String(value) })));
    select.addEventListener('change', () => use(select.value));
    return el('label', {}, label, select);
  };
  const settings = el('div', { className: 'upload-settings' });
  const refreshSettings = () => {
    const header = el('input', { type: 'checkbox', checked: upload.header });
    header.addEventListener('change', () => again({}, header.checked));
    settings.replaceChildren(
      kind === 'text' ? choice('Trennzeichen', Object.entries(DELIMITERS), upload.delimiter, (delimiter) => again({ delimiter }, undefined)) : '',
      kind === 'excel' && upload.sheets.length > 1 ? choice('Tabellenblatt', upload.sheets.map((name, i) => [i, name]), upload.sheet, (sheet) => again({ sheet: Number(sheet) }, undefined)) : '',
      kind !== 'json' ? el('label', { className: 'check' }, header, 'Erste Zeile enthält die Spaltennamen') : '');
  };
  const notice = message('', true);
  notice.hidden = true;
  refreshSettings();

  const table = el('input', { value: upload.table, spellcheck: false, autocomplete: 'off', maxLength: 100 });
  const save = el('button', { className: 'primary' }, icon('download'), el('span'));
  const hint = el('span', { className: 'muted', role: 'status' });
  const preview = el('div');
  // Everything that depends on names, types and the selection of columns. Does not touch the fields, so the focus stays.
  const update = () => {
    const problem = uploadProblem(), replaces = !problem && upload.tables.has(upload.table), used = usedColumns();
    save.disabled = Boolean(problem) || importRunning();
    save.lastChild.textContent = replaces && !sample ? 'Tabelle ersetzen' : 'Als Tabelle speichern';
    hint.textContent = problem || (importRunning() ? 'Ein Import läuft noch.' : sample ? `${lineCount(data.length)}, ${used.length} Spalten. Nur für dich sichtbar.` : replaces ? `Ersetzt den Inhalt aus „${upload.tables.get(upload.table).slice(uploadOrigin('').length)}“. Freigaben bleiben. Der alte Stand bleibt im Verlauf abfragbar.`
      : `${lineCount(data.length)}, ${used.length} ${used.length === 1 ? 'Spalte' : 'Spalten'}. Zuerst sehen die Tabelle nur Personen mit Zugriff auf Uploads: ${uploadSource().groups.join(', ')}.`);
    hint.classList.toggle('error', Boolean(problem));
    preview.replaceChildren(used.length ? grid(used.map(({ name }) => name), data.slice(0, 20).map((_, row) => used.map(({ stored }) => stored[row])), used.map(({ sql }) => sql)) : message('Keine Spalte ausgewählt.'));
  };
  table.addEventListener('input', () => { upload.table = table.value.trim(); update(); });
  save.addEventListener('click', () => sample ? saveSample(upload) : runUpload());
  const other = el('button', { textContent: 'Andere Datei' });
  other.addEventListener('click', () => { upload = null; refreshUpload(); });

  const line = (column) => {
    const use = el('input', { type: 'checkbox', checked: column.use, ariaLabel: `Spalte ${column.name} übernehmen` });
    const name = el('input', { value: column.name, spellcheck: false, autocomplete: 'off', ariaLabel: `Name von Spalte ${column.index + 1}` });
    const type = el('select', { ariaLabel: `Typ von Spalte ${column.index + 1}` }, ...Object.entries(COLUMN_TYPES).map(([id, { label }]) => el('option', { value: id, textContent: label, selected: id === column.type })));
    const note = el('span', { className: 'column-note' });
    const check = () => {
      const { misfits, unclear } = column;
      note.classList.toggle('error', misfits.length > 0);
      if (misfits.length) note.textContent = `${count(misfits.length)} ${misfits.length === 1 ? 'Wert passt' : 'Werte passen'} nicht und ${misfits.length === 1 ? 'bleibt' : 'bleiben'} leer, z. B. „${misfits[0].slice(0, 40)}“`;
      else if (unclear) note.textContent = `Bitte prüfen: „${unclear}“ wird als ${COLUMN_TYPES[column.type].read(unclear).replace('.', ',')} gelesen`;
      else note.textContent = [...new Set(column.values.filter((value) => !isEmpty(value)).slice(0, 50))].slice(0, 3).map((value) => value.slice(0, 40)).join(' · ') || 'leer';
    };
    use.addEventListener('change', () => { column.use = use.checked; update(); });
    name.addEventListener('input', () => { column.name = name.value.trim(); update(); });
    type.addEventListener('change', () => { column.type = type.value; column.unclear = undefined; convert(column); check(); update(); });
    check();
    return [use, el('span', { className: 'column-title', textContent: column.title ?? `Spalte ${column.index + 1}` }), name, type, note];
  };
  const columns = grid(['', 'In der Datei', 'Name in der Tabelle', 'Typ', 'Beispiele'], upload.columns.map(line));
  columns.classList.add('upload-columns');
  if (sample) for (const part of [settings, columns]) for (const control of part.querySelectorAll('input, select')) control.disabled = true;
  table.disabled = Boolean(sample);
  update();
  return [el('div', { className: 'upload-head' }, el('strong', { textContent: file }), el('span', { className: 'muted', textContent: `${lineCount(data.length)}${upload.encoding && upload.encoding !== 'UTF-8' ? ` · Zeichensatz ${upload.encoding}` : ''}` }), other),
    settings, notice,
    upload.uneven ? message(`${lineCount(upload.uneven)} ${upload.uneven === 1 ? 'hat' : 'haben'} eine andere Zahl von Feldern als die erste. Fehlende Felder bleiben leer. Bitte Trennzeichen und Vorschau prüfen.`, true) : '',
    el('h2', { textContent: 'Spalten' }), columns,
    el('h2', { textContent: 'Vorschau' }), preview,
    el('div', { className: 'upload-save' }, el('label', {}, `Name der Tabelle in ${uploadSource().importSchema}`, table), el('div', { className: 'import-action' }, save, hint))];
}

function uploadResult() {
  const { state, text, target, sample } = upload;
  if (state === 'RUNNING') return el('div', { className: 'result-box', role: 'status' }, el('strong', { textContent: 'Wird gespeichert …' }), sample ? '' : el('span', { textContent: `${text} Du kannst weiterarbeiten. Lass diese Seite im Browser geöffnet, bis alles gespeichert ist.` }));
  const box = el('div', { className: 'result-box', role: 'status' }, el('strong', { textContent: state === 'FINISHED' ? 'Gespeichert' : 'Nicht gespeichert' }), el('span', { textContent: text }));
  box.dataset.state = state;
  const next = el('button', { className: 'link', textContent: state === 'FINISHED' ? (sample ? 'Weitere Beispieldatei' : 'Weitere Datei hochladen') : 'Zurück zur Vorschau' });
  next.addEventListener('click', () => { if (state === 'FINISHED') upload = null; else upload.state = null; refreshUpload(); });
  if (state === 'FINISHED') box.append(el('a', { href: catalogHref(...target), textContent: 'Tabelle öffnen' }), queryAction('link', ...target), sample ? '' : el('a', { href: catalogHref(...target, 'grants'), textContent: 'Für andere freigeben' }));
  box.append(next);
  if (state === 'FINISHED' && sample) box.append(sampleQuestion(sample));
  return box;
}

// Rows as one JSON text per statement: quick for Trino to read, whatever the number of rows.
function* uploadChunks(used, total) {
  const size = new TextEncoder();
  let lines = [], length = 0;
  for (let i = 0; i < total; i++) {
    const line = JSON.stringify(used.map(({ stored }) => stored[i])).replaceAll("'", "''");
    const bytesOfLine = size.encode(line).length + 1;
    if (bytesOfLine > CHUNK) fail(`Zeile ${count(i + 1)} ist zu lang.`);
    if (length + bytesOfLine > CHUNK) { yield lines; lines = []; length = 0; }
    lines.push(line);
    length += bytesOfLine;
  }
  yield lines;
}

async function runUpload() {
  if (importRunning() || uploadProblem()) return;
  const current = upload, { importSchema: schema, name: sourceName } = uploadSource(), used = usedColumns();
  const address = (name) => [ICEBERG, schema, name].map(quoted).join('.');
  const replaces = current.tables.has(current.table);
  const say = (state, text) => { Object.assign(current, { state, text, target: [ICEBERG, schema, current.table] }); refreshUpload(); };
  const values = (lines) => `SELECT ${used.map(({ name, sql }, i) => `${sql === 'varchar' ? `r[${i + 1}]` : `CAST(r[${i + 1}] AS ${sql})`} AS ${quoted(name)}`).join(', ')}\nFROM UNNEST(CAST(json_parse('[${lines.join(',')}]') AS array(array(varchar)))) AS t(r)`;
  const partial = `upload_${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`;
  let started = false;
  say('RUNNING', 'Der Upload beginnt.');
  try {
    // The target may have changed since the page was shown (second tab, other person).
    const now = await importedTables(sourceName);
    if (now.get(current.table) !== current.tables.get(current.table) || now.has(current.table) !== replaces) throw new Error('Die Zieltabelle hat sich inzwischen geändert. Bitte noch einmal prüfen.');
    const finish = `CREATE ${replaces ? 'OR REPLACE ' : ''}TABLE ${address(current.table)}\nCOMMENT ${literal(uploadOrigin(current.file))} AS\n`;
    const chunks = [...uploadChunks(used, current.data.length)];
    if (chunks.length === 1) await rows(finish + values(chunks[0]));
    else {   // several statements: collected aside, so nobody ever sees half a file under the real name
      let done = 0;
      for (const lines of chunks) {
        const into = started ? `INSERT INTO ${address(partial)}\n` : `CREATE TABLE ${address(partial)}\nCOMMENT ${literal(PARTIAL + current.file)} AS\n`;
        started = true;
        await rows(into + values(lines));
        done += lines.length;
        say('RUNNING', `${count(done)} von ${count(current.data.length)} Zeilen.`);
      }
      await rows(`${finish}SELECT * FROM ${address(partial)}`);
    }
    say('FINISHED', `${lineCount(current.data.length)} aus ${current.file} in ${ICEBERG}.${schema}.${current.table}.`);
    document.dispatchEvent(new Event('lakehouse-ddl'));
  } catch (error) {
    say('FAILED', `${readable(error)}${replaces ? ' Der bisherige Stand ist unverändert.' : ''}`);
  }
  if (started) await rows(`DROP TABLE IF EXISTS ${address(partial)}`).catch(() => {});   // otherwise listed as incomplete on the page Quellen
  loadTree();
}

// What came from uploads: { table, comment, partial }.
const uploads = async ({ name }) => [...await importedTables(name)].filter(([, comment]) => comment?.startsWith(uploadOrigin('')) || comment?.startsWith(PARTIAL))
  .sort(([a], [b]) => a.localeCompare(b)).map(([table, comment]) => ({ table, comment, partial: comment.startsWith(PARTIAL) }));

// Uploaded tables on the page of the source: file, table, state. null without any.
async function uploadedTables(source) {
  const { importSchema: schema } = source;
  const [list, writable] = await Promise.all([uploads(source).then((all) => all.map(({ table, comment }) => [table, comment])), writableSchemas([schema])]);
  if (!list.length) return null;
  const fileName = (name) => el('span', { className: 'file-name' }, icon('file'), name);
  return grid(['Datei', 'Tabelle im Lakehouse', 'Hochgeladen', ''], await Promise.all(list.map(async ([table, comment]) => {
    if (comment.startsWith(PARTIAL)) {
      const discard = el('button', { className: 'link', textContent: 'Verwerfen' });
      discard.addEventListener('click', async () => {
        if (!confirm('Den unvollständigen Upload löschen? Läuft er gerade in einem anderen Fenster oder bei einer anderen Person, bricht er dort ab.')) return;
        try { await rows(`DROP TABLE ${[ICEBERG, schema, table].map(quoted).join('.')}`); showSources([source.name]); } catch (error) { discard.replaceWith(readable(error)); }
      });
      return [fileName(comment.slice(PARTIAL.length)), el('span', { className: 'muted', textContent: 'Unvollständig' }), uploading() ? 'Läuft oder wurde abgebrochen' : 'Wurde abgebrochen', writable.length && !uploading() ? discard : ''];
    }
    const { link, text } = await loadedTable(`${schema}.${table}`);
    return [fileName(comment.slice(uploadOrigin('').length)), link, text, queryAction('link', ICEBERG, schema, table)];
  })));
}
