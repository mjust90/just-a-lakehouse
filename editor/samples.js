// Public demo: example files go through the real upload page (upload.js), read, typed and previewed like any other file. Nothing is written:
// the tables behind them exist already (rail/dbt/seeds/beispiele), "Speichern" only shows them, in this browser tab and until the visit ends.
const SAMPLE_SCHEMA = 'beispiele';
const SAMPLES = [
  { file: 'feiertage.csv', table: 'feiertage', title: 'Feiertage je Bundesland', kind: 'CSV',
    question: 'Fahren Züge an Feiertagen pünktlicher?', sql: `SELECT CASE WHEN f.datum IS NOT NULL THEN 'Feiertag'
            WHEN b.wochentag >= 6 THEN 'Wochenende'
            ELSE 'Werktag' END AS tag,
       CAST(100.0 * sum(b.puenktlich) / sum(b.halte) AS decimal(4, 1)) AS puenktlich_prozent,
       sum(b.halte) AS halte
FROM lakehouse.auswertung.bahn_puenktlichkeit b
LEFT JOIN lakehouse.beispiele.feiertage f
  ON f.datum = b.datum AND f.bundesland = b.bundesland
GROUP BY 1
ORDER BY puenktlich_prozent DESC` },
  { file: 'sommerferien-2026.xlsx', table: 'sommerferien_2026', title: 'Sommerferien 2026', kind: 'Excel',
    question: 'Sind Züge in den Sommerferien pünktlicher?', sql: `SELECT b.bundesland,
       CAST(100.0 * sum(b.puenktlich) FILTER (WHERE b.datum BETWEEN s.beginn AND s.ende)
            / sum(b.halte) FILTER (WHERE b.datum BETWEEN s.beginn AND s.ende) AS decimal(4, 1)) AS in_den_ferien,
       CAST(100.0 * sum(b.puenktlich) FILTER (WHERE b.datum NOT BETWEEN s.beginn AND s.ende)
            / sum(b.halte) FILTER (WHERE b.datum NOT BETWEEN s.beginn AND s.ende) AS decimal(4, 1)) AS uebriges_jahr
FROM lakehouse.auswertung.bahn_puenktlichkeit b
JOIN lakehouse.beispiele.sommerferien_2026 s ON s.bundesland = b.bundesland
GROUP BY b.bundesland
ORDER BY b.bundesland` },
  { file: 'grossveranstaltungen.json', table: 'grossveranstaltungen', title: 'Großveranstaltungen 2026', kind: 'JSON',
    question: 'Wie pünktlich sind Züge während Messen und Volksfesten?', sql: `SELECT g.veranstaltung,
       g.bahnhof,
       CAST(100.0 * sum(b.puenktlich) FILTER (WHERE b.datum BETWEEN g.beginn AND g.ende)
            / sum(b.halte) FILTER (WHERE b.datum BETWEEN g.beginn AND g.ende) AS decimal(4, 1)) AS waehrenddessen,
       CAST(100.0 * sum(b.puenktlich) FILTER (WHERE b.datum NOT BETWEEN g.beginn AND g.ende)
            / sum(b.halte) FILTER (WHERE b.datum NOT BETWEEN g.beginn AND g.ende) AS decimal(4, 1)) AS sonst
FROM lakehouse.auswertung.bahn_puenktlichkeit b
JOIN lakehouse.beispiele.grossveranstaltungen g ON g.bahnhof = b.bahnhof
GROUP BY g.veranstaltung, g.bahnhof
ORDER BY waehrenddessen` },
];
let takenSamples = new Set();   // tables "saved" in this visit

// The source that uploads belong to; for everybody else it comes from the server (sources.json).
function offerSamples() {
  try { takenSamples = new Set(JSON.parse(kept().getItem(store('samples'))) || []); } catch {}
  sources = [...sources, { name: 'uploads', title: 'Hochgeladene Dateien', kind: 'files', importSchema: SAMPLE_SCHEMA, groups: [], loads: {}, sample: true }];
}
// Trino would list the prepared tables from the start.
const notYetSaved = (catalog, schema, table) => Boolean(visit) && catalog === ICEBERG && schema === SAMPLE_SCHEMA && !(table ? takenSamples.has(table) : takenSamples.size);

function samplePicker(problem) {
  const box = el('div', { className: 'upload-start' }, message('Wähle eine Beispieldatei. Eigene Dateien sind in der Demo nicht möglich.'));
  const choose = (sample) => {
    const button = el('button', { className: 'source-way', type: 'button' }, icon('file'), el('span', {}, el('strong', { textContent: sample.title }),
      el('span', { className: 'muted', textContent: `${sample.file}${takenSamples.has(sample.table) ? ' · schon gespeichert' : ''}` })));
    button.addEventListener('click', async () => {
      for (const other of box.querySelectorAll('button')) other.disabled = true;
      try {
        const response = await fetch(`/samples/${sample.file}`);
        if (!response.ok) throw new Error('Die Beispieldatei lässt sich gerade nicht laden.');
        await takeFile(new File([await response.arrayBuffer()], sample.file));
        upload.sample = sample;
        refreshUpload();
      } catch (error) { upload = null; box.replaceWith(samplePicker(error.message)); }
    });
    return button;
  };
  box.append(el('div', { className: 'source-ways' }, ...SAMPLES.map(choose)), problem ? message(problem, true) : '');
  return box;
}

async function saveSample(current) {
  const { sample, data } = current, target = [ICEBERG, SAMPLE_SCHEMA, sample.table];
  const say = (state, text) => { Object.assign(current, { state, text, target }); refreshUpload(); };
  say('RUNNING', '');
  try {
    const [[total]] = await rows(`SELECT count(*) FROM ${target.map(ident).join('.')}`);
    if (Number(total) !== data.length) throw new Error('Die Beispieltabelle ist gerade nicht vollständig.');
    takenSamples.add(sample.table);
    countStep('file');
    kept().setItem(store('samples'), JSON.stringify([...takenSamples]));
    document.dispatchEvent(new Event('lakehouse-ddl'));
    loadTree();
    say('FINISHED', `${lineCount(data.length)} aus ${sample.file} in ${target.join('.')}. In der Demo liegt die Tabelle schon bereit, sie ist jetzt für deinen Besuch sichtbar.`);
  } catch (error) { say('FAILED', readable(error)); }
}

function sampleQuestion({ question, sql }) {
  const button = el('button', { className: 'primary' }, icon('terminal'), question);
  button.addEventListener('click', () => openQuery({ title: question, sql, catalog: ICEBERG, schema: SAMPLE_SCHEMA, from: UPLOAD_HREF }, !tabs.some((tab) => tab.sql === sql)));
  return button;
}
