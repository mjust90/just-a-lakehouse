// Reads a file in the browser: CSV, text, JSON or Excel -> { rows: [[text or null, …]] }. Nothing is sent anywhere.
// Values stay text; what a column contains is decided below (COLUMN_TYPES) and checked by the person in the preview.
const FILE_LIMITS = { bytes: 25 * 1024 ** 2, unpacked: 150 * 1024 ** 2, rows: 500_000, columns: 300 };
const FILE_KINDS = '.csv,.tsv,.txt,.json,.jsonl,.ndjson,.xlsx,.xlsm';
const fail = (text) => { throw new Error(text); };

function checkSize(rows, columns) {
  if (rows > FILE_LIMITS.rows) fail(`Mehr als ${FILE_LIMITS.rows.toLocaleString('de-DE')} Zeilen. Bitte die Datei aufteilen.`);
  if (columns > FILE_LIMITS.columns) fail(`Mehr als ${FILE_LIMITS.columns} Spalten.`);
}

async function openFile(file) {
  if (file.size > FILE_LIMITS.bytes) fail(`Die Datei hat ${bytes(file.size)}. Möglich sind höchstens ${bytes(FILE_LIMITS.bytes)}.`);
  if (!file.size) fail('Die Datei ist leer.');
  const data = new Uint8Array(await file.arrayBuffer());
  const starts = (...head) => head.every((byte, i) => data[i] === byte);
  const ending = /\.([^.]+)$/.exec(file.name.toLowerCase())?.[1] || '';
  if (starts(0x50, 0x4b)) return { kind: 'excel', ...await openWorkbook(data) };   // zip
  if (starts(0xd0, 0xcf, 0x11, 0xe0)) fail('Altes Excel-Format (.xls) oder mit Kennwort geschützt. Bitte in Excel ohne Kennwort als .xlsx speichern.');
  if (/^xls/.test(ending)) fail('Das ist keine lesbare Excel-Datei.');
  const { text, encoding } = decodeText(data);
  if (/^(json|jsonl|ndjson)$/.test(ending)) return { kind: 'json', rows: readJson(text) };
  return { kind: 'text', text, encoding, delimiter: guessDelimiter(text) };
}

function decodeText(data) {
  if ((data[0] === 0xff && data[1] === 0xfe) || (data[0] === 0xfe && data[1] === 0xff)) {
    return { text: new TextDecoder(data[0] === 0xff ? 'utf-16le' : 'utf-16be').decode(data), encoding: 'UTF-16' };
  }
  if (data.subarray(0, 4096).includes(0)) fail('Das ist keine Textdatei. Möglich sind CSV, TXT, JSON und Excel (.xlsx).');
  try { return { text: new TextDecoder('utf-8', { fatal: true }).decode(data), encoding: 'UTF-8' }; }
  catch { return { text: new TextDecoder('windows-1252').decode(data), encoding: 'Windows-1252' }; }   // Excel on Windows: "CSV"
}

// --- CSV and text -----------------------------------------------------------------------------
const DELIMITERS = { ';': 'Semikolon', ',': 'Komma', '\t': 'Tabulator', '|': 'Senkrechter Strich', '': 'Keins, eine Spalte' };

// The one that splits the first lines into the same number (more than one) of fields most often.
function guessDelimiter(text) {
  const named = /^sep=(.)\r?\n/i.exec(text)?.[1];   // written by Excel
  if (named !== undefined && named in DELIMITERS) return named;
  let best = '', score = 0;
  for (const delimiter of Object.keys(DELIMITERS).filter(Boolean)) {
    const widths = readCsv(text, delimiter, 50).map((row) => row.length);
    const same = widths.filter((width) => width === widths[0]).length / widths.length;
    const value = widths[0] > 1 ? same * 100 + Math.min(widths[0], 50) / 100 : 0;
    if (value > score) { best = delimiter; score = value; }
  }
  return score >= 60 ? best : '';
}

// Quoted fields may contain the delimiter, line breaks and doubled quotes. Empty lines are left out.
function readCsv(text, delimiter, limit = Infinity) {
  const rows = [];
  let at = /^sep=.\r?\n/i.exec(text)?.[0].length || 0;
  if (!delimiter) {
    for (const line of text.slice(at).split(/\r\n|\n|\r/)) if (line !== '' && rows.push([line]) >= limit) break;
    return rows;
  }
  const end = new RegExp(`${delimiter === '|' ? '\\|' : delimiter}|\\r\\n|\\n|\\r`, 'g');
  let row = [];
  while (at <= text.length && rows.length < limit) {
    let value = '';
    if (text[at] === '"') {
      for (let from = at + 1; ;) {
        const quote = text.indexOf('"', from);
        if (quote < 0) {
          if (limit !== Infinity) return rows.length ? rows : [[text]];   // only guessing the delimiter
          fail(`Zeile ${rows.length + 1}: Ein Anführungszeichen wird nicht geschlossen.`);
        }
        value += text.slice(from, quote);
        if (text[quote + 1] !== '"') { at = quote + 1; break; }
        value += '"';
        from = quote + 2;
      }
    }
    end.lastIndex = at;
    const found = end.exec(text);
    value += text.slice(at, found ? found.index : text.length);
    row.push(value);
    at = found ? end.lastIndex : text.length + 1;
    if (found?.[0] === delimiter) { if (at === text.length) { row.push(''); at++; } else continue; }
    if (row.length > 1 || row[0] !== '') rows.push(row);
    row = [];
  }
  return rows;
}

// --- JSON -------------------------------------------------------------------------------------
// A list of objects, an object that contains one, or one object per line. The first row holds the names.
function readJson(text) {
  const parse = (part) => JSON.parse(part, exactInteger);
  let data;
  try { data = parse(text); }
  catch {
    data = text.split(/\r?\n/).map((line, i) => [line.trim(), i + 1]).filter(([line]) => line).map(([line, number]) => {
      try { return parse(line); } catch { return fail(`Kein gültiges JSON (Zeile ${number}).`); }
    });
  }
  const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
  if (isObject(data)) {
    const lists = Object.values(data).filter((value) => Array.isArray(value) && value.length && value.every(isObject));
    data = lists.length === 1 ? lists[0] : [data];
  }
  if (!Array.isArray(data) || !data.length) fail('Die Datei enthält keine Liste mit Einträgen.');
  if (!data.every(isObject)) fail('Erwartet wird eine Liste von Objekten, zum Beispiel [{"name": "A", "wert": 1}].');
  const names = [...new Set(data.flatMap((entry) => Object.keys(entry)))];
  checkSize(data.length, names.length);
  const plain = (value) => value === undefined || value === null ? null : typeof value === 'object' ? JSON.stringify(value) : String(value);
  return [names, ...data.map((entry) => names.map((name) => plain(entry[name])))];
}

// --- Excel ------------------------------------------------------------------------------------
// .xlsx is a zip file with XML. Only values are read (of formulas the last result), no macros, no external links.
async function openWorkbook(data) {
  const entries = zipEntries(data);
  if (!entries.has('xl/workbook.xml')) fail('Das ist keine Excel-Datei (.xlsx).');
  const read = (name) => entries.has(name) ? unzip(data, entries.get(name)) : '';
  const workbook = await read('xl/workbook.xml');
  const targets = new Map(tags(await read('xl/_rels/workbook.xml.rels'), 'Relationship').map(({ attrs }) => [attrs.Id, attrs.Target]));
  const sheets = tags(workbook, 'sheet').map(({ attrs }) => {
    const target = targets.get(attrs['r:id'] ?? Object.entries(attrs).find(([key]) => key.endsWith(':id'))?.[1]) || '';
    return { name: attrs.name, path: target.startsWith('/') ? target.slice(1) : `xl/${target}` };
  }).filter(({ path }) => path.includes('worksheets/') && entries.has(path));
  if (!sheets.length) fail('Die Excel-Datei enthält kein Tabellenblatt.');
  const from1904 = /^(1|true)$/.test(tags(workbook, 'workbookPr')[0]?.attrs.date1904 || '');
  const strings = tags(await read('xl/sharedStrings.xml'), 'si').map(({ body }) => plainText(body));
  const styles = await read('xl/styles.xml');
  const custom = new Map(tags(styles, 'numFmt').map(({ attrs }) => [attrs.numFmtId, attrs.formatCode]));
  const isDate = tags(tags(styles, 'cellXfs')[0]?.body || '', 'xf').map(({ attrs: { numFmtId: id } }) => {
    if (custom.has(id)) return /[dmyhs]/i.test(custom.get(id).replace(/"[^"]*"|\\.|\[(?!h+\]|m+\]|s+\])[^\]]*\]/gi, ''));
    return (id >= 14 && id <= 22) || (id >= 27 && id <= 36) || (id >= 45 && id <= 47);
  });
  return { sheets: sheets.map(({ name }) => name), readSheet: async (index) => readSheet(await read(sheets[index].path), strings, isDate, from1904) };
}

function readSheet(xml, strings, isDate, from1904) {
  const rows = [];
  let width = 0;
  for (const { attrs, body } of eachTag(xml, 'row')) {
    const row = [];
    for (const { attrs: { r, t, s }, body: content } of eachTag(body, 'c')) {
      const column = r ? columnNumber(r) : row.length;
      if (column >= FILE_LIMITS.columns) checkSize(0, column + 1);
      const value = tags(content, 'v')[0]?.body;
      while (row.length < column) row.push(null);
      row[column] = t === 's' ? strings[value] ?? null
        : t === 'inlineStr' ? plainText(content)
        : !value || t === 'e' ? null   // #N/A and other errors
        : t === 'b' ? (value === '1' ? 'true' : 'false')
        : t === 'str' || t === 'd' ? decodeEntities(value)
        : isDate[s] ? excelDate(Number(value), from1904) : shortNumber(value);
    }
    width = Math.max(width, row.length);
    if (row.some((value) => value !== null && value !== '')) rows.push(row);
    checkSize(rows.length - 1, 0);
  }
  return rows.map((row) => { while (row.length < width) row.push(null); return row; });
}

const columnNumber = (address) => [...address.replace(/\d+/g, '')].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0) - 1;
// Excel stores 0.1 + 0.2 as 0.30000000000000004 and shows 15 digits.
const shortNumber = (value) => value.length > 16 && value.includes('.') ? String(Number(Number(value).toPrecision(15))) : value;

function excelDate(serial, from1904) {
  if (!Number.isFinite(serial) || serial < 0) return null;
  const seconds = Math.round((serial % 1) * 86400);
  if (serial < 1 && !from1904) return new Date(seconds * 1000).toISOString().slice(11, 19);   // a time without a date
  // Excel counts 29 February 1900, a day that did not exist.
  const day = from1904 ? Math.floor(serial) + 1462 : Math.floor(serial) + (serial < 60 ? 1 : 0);
  const date = new Date((day - 25569) * 864e5 + seconds * 1000).toISOString();
  return seconds ? date.slice(0, 19).replace('T', ' ') : date.slice(0, 10);
}

const decodeEntities = (text) => !text.includes('&') ? text : text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(amp|lt|gt|quot|apos));/gi, (all, hex, number, name) =>
  name ? { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[name.toLowerCase()] : String.fromCodePoint(Math.min(hex ? parseInt(hex, 16) : Number(number), 0x10ffff)));
// All <t> of a text, without the reading aids of Japanese (<rPh>).
const plainText = (body) => tags(body.replace(/<(?:\w+:)?rPh[\s>][\s\S]*?<\/(?:\w+:)?rPh>/g, ''), 't')
  .map((part) => decodeEntities(part.body)).join('').replace(/_x000D_/g, '');

// Enough XML for these files: elements of one name that do not contain each other, with or without a prefix.
// A scanner instead of DOMParser: a sheet can have a hundred MB, as a document tree many times that.
function* eachTag(xml, name) {
  const open = new RegExp(`<(?:\\w+:)?${name}(\\s(?:[^>"']|"[^"]*"|'[^']*')*?)?(/)?>`, 'g');
  for (let found; (found = open.exec(xml));) {
    let body = '';
    if (!found[2]) {
      const close = `</${/^<([\w:]+)/.exec(found[0])[1]}>`, to = xml.indexOf(close, open.lastIndex);
      if (to < 0) fail('Die Excel-Datei ist beschädigt.');
      body = xml.slice(open.lastIndex, to);
      open.lastIndex = to + close.length;
    }
    const attrs = {};
    for (const [, key, a, b] of (found[1] || '').matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[key] = decodeEntities(a ?? b);
    yield { attrs, body };
  }
}
const tags = (xml, name) => [...eachTag(xml, name)];

function zipEntries(data) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const broken = () => fail('Die Excel-Datei ist beschädigt.');
  let end = data.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) broken();
  const entries = new Map();
  try {
    for (let i = view.getUint16(end + 10, true), at = view.getUint32(end + 16, true); i > 0; i--) {
      if (view.getUint32(at, true) !== 0x02014b50) broken();
      const [name, extra, comment] = [28, 30, 32].map((offset) => view.getUint16(at + offset, true));
      entries.set(new TextDecoder().decode(data.subarray(at + 46, at + 46 + name)),
        { method: view.getUint16(at + 10, true), size: view.getUint32(at + 20, true), start: view.getUint32(at + 42, true) });
      at += 46 + name + extra + comment;
    }
  } catch { broken(); }
  return entries;
}

async function unzip(data, { method, size, start }) {
  const view = new DataView(data.buffer, data.byteOffset + start);
  const from = start + 30 + view.getUint16(26, true) + view.getUint16(28, true);
  const packed = data.subarray(from, from + size);
  if (method === 0) return new TextDecoder().decode(packed);
  if (method !== 8) fail('Die Excel-Datei ist auf eine Art gepackt, die hier nicht gelesen werden kann.');
  const reader = new Blob([packed]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const decoder = new TextDecoder(), parts = [];
  for (let total = 0; ;) {   // counts what really comes out, the size in the file could be a lie
    const { done, value } = await reader.read().catch(() => fail('Die Excel-Datei ist beschädigt.'));
    if (done) return parts.join('') + decoder.decode();
    total += value.length;
    if (total > FILE_LIMITS.unpacked) { reader.cancel(); fail('Das Tabellenblatt ist entpackt zu groß. Bitte die Datei aufteilen.'); }
    parts.push(decoder.decode(value, { stream: true }));
  }
}

// --- types ------------------------------------------------------------------------------------
// read: text -> the way Trino casts it, or undefined if it does not fit. Ordered as offered in the list.
const realDate = (y, m, d) => { const date = new Date(Date.UTC(y, m - 1, d)); return y >= 1 && date.getUTCMonth() === m - 1 && date.getUTCDate() === Number(d); };
function readDate(text) {
  const iso = /^(\d{4})-(\d\d)-(\d\d)$/.exec(text), german = !iso && /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(text);
  const [y, m, d] = iso ? iso.slice(1) : german ? [german[3], german[2], german[1]] : [];
  return y && realDate(y, m, d) ? `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}` : undefined;
}
function readTime(text) {
  const found = /^([\d.-]+)(?:[T ]|, )(\d{1,2}):(\d\d)(?::(\d\d)(?:[.,](\d{1,9}))?)?$/.exec(text);
  const date = readDate(found ? found[1] : text);
  if (!date || (found && (found[2] > 23 || found[3] > 59 || found[4] > 59))) return undefined;
  return found ? `${date} ${found[2].padStart(2, '0')}:${found[3]}:${found[4] || '00'}${found[5] ? `.${found[5].slice(0, 6)}` : ''}` : `${date} 00:00:00`;
}
function readZoned(text) {
  const found = /^(.*\d) ?(Z|[+-]\d\d:?\d\d)$/.exec(text);
  const time = found && /\d[T ]\d/.test(found[1]) && readTime(found[1]);
  return time ? `${time} ${found[2] === 'Z' ? '+00:00' : found[2].replace(/^(...):?/, '$1:')}` : undefined;
}
const decimal = (group, point) => {
  const pattern = new RegExp(`^[+-]?(?:\\d{1,3}(?:${group}\\d{3})+|\\d+)(?:${point}\\d+)?(?:[eE][+-]?\\d{1,3})?$`), groups = new RegExp(group, 'g');
  return (text) => pattern.test(text) ? text.replace(groups, '').replace(',', '.').replace('+', '') : undefined;
};
const COLUMN_TYPES = {
  text: { label: 'Text', sql: 'varchar' },
  integer: { label: 'Ganze Zahl', sql: 'bigint', read: (text) => {
    const plain = /^[+-]?\d{1,3}(?:\.\d{3})+$/.test(text) ? text.replaceAll('.', '') : /^[+-]?\d{1,3}(?:,\d{3})+$/.test(text) ? text.replaceAll(',', '') : text;
    return /^[+-]?\d{1,18}$/.test(plain) ? plain : undefined;
  } },
  comma: { label: 'Dezimalzahl 1.234,5', read: decimal('\\.', ',') },
  point: { label: 'Dezimalzahl 1,234.5', read: decimal(',', '\\.') },
  date: { label: 'Datum', sql: 'date', read: readDate },
  time: { label: 'Zeitpunkt', sql: 'timestamp(6)', read: readTime },
  zoned: { label: 'Zeitpunkt mit Zeitzone', sql: 'timestamp(6) with time zone', read: readZoned },
  boolean: { label: 'Ja/Nein', sql: 'boolean', read: (text) => /^(true|wahr|ja|yes)$/i.test(text) ? 'true' : /^(false|falsch|nein|no)$/i.test(text) ? 'false' : undefined },
};
const isEmpty = (value) => value === null || value === undefined || value.trim() === '';

// Which number format: 1,5 and 1.234,5 are German, 1.5 and 1,234.5 English. "1.234" alone says nothing.
const GERMAN = /^[+-]?(\d{1,3}(\.\d{3})+|\d+),(\d{1,2}|\d{4,})$|^[+-]?\d{1,3}(\.\d{3})+,\d+$|^[+-]?\d{1,3}(\.\d{3}){2,}$/;
const ENGLISH = /^[+-]?(\d{1,3}(,\d{3})+|\d+)\.(\d{1,2}|\d{4,})$|^[+-]?\d{1,3}(,\d{3})+\.\d+$|^[+-]?\d{1,3}(,\d{3}){2,}$/;
const UNCLEAR = /^[+-]?\d{1,3}[.,]\d{3}$/;

// The type every value of the column fits. Numbers with leading zeros (postcodes, item numbers) stay text.
function guessType(values, german) {
  const filled = values.filter((value) => !isEmpty(value)).map((value) => value.trim());
  const every = (type) => filled.every((value) => COLUMN_TYPES[type].read(value) !== undefined);
  if (!filled.length) return { type: 'text' };
  for (const type of ['boolean', 'date', 'time', 'zoned']) if (every(type)) return { type };
  if (filled.some((value) => /^[+-]?0\d/.test(value))) return { type: 'text' };
  if (filled.every((value) => /^[+-]?\d{1,18}$/.test(value))) return { type: 'integer' };
  const comma = filled.some((value) => GERMAN.test(value)) || (german && !filled.some((value) => ENGLISH.test(value)));
  const type = comma ? 'comma' : 'point';
  if (!every(type)) return { type: 'text' };
  const unclear = !filled.some((value) => (comma ? GERMAN : ENGLISH).test(value)) && filled.find((value) => UNCLEAR.test(value));
  return { type: every('integer') && !filled.some((value) => /[.e]/i.test(COLUMN_TYPES[type].read(value))) ? 'integer' : type, unclear };
}

// Exact decimals where possible, otherwise double.
function decimalType(values) {
  let whole = 1, scale = 0;
  for (const value of values) {
    if (value === null) continue;
    if (/e/i.test(value)) return 'double';
    const [a, b = ''] = value.replace(/^[+-]/, '').split('.');
    whole = Math.max(whole, a.length);
    scale = Math.max(scale, b.length);
  }
  return scale > 12 || whole + scale > 38 ? 'double' : `decimal(${Math.max(18, Math.min(38, whole + scale + 3))}, ${scale})`;
}

// Umsatz (€) 2025 -> umsatz_2025: names that need no quotes in SQL.
function sqlName(text, fallback) {
  const name = String(text ?? '').trim().toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    .normalize('NFD').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 100);
  return !name ? fallback : /^\d/.test(name) ? `${fallback.replace(/_?\d+$/, '')}_${name}` : name;
}
function uniqueNames(list) {
  const used = new Set();
  return list.map((name) => {
    let free = name;
    for (let i = 2; used.has(free); i++) free = `${name}_${i}`;
    used.add(free);
    return free;
  });
}
