// SQL colours and line numbers: a painted layer below the transparent textarea.
(() => {
  const words = new Set(`SELECT FROM WHERE JOIN INNER LEFT RIGHT FULL OUTER CROSS ON GROUP BY ORDER HAVING DISTINCT AS AND OR NOT IN EXISTS
    BETWEEN LIKE IS NULL TRUE FALSE ASC DESC NULLS FIRST LAST UNION ALL INTERSECT EXCEPT ANY SOME WITH RECURSIVE CASE WHEN THEN ELSE END
    INSERT INTO VALUES UPDATE SET DELETE MERGE USING CREATE TABLE VIEW SCHEMA ALTER DROP TRUNCATE ADD COLUMN FETCH ROWS ONLY OFFSET LIMIT
    OVER PARTITION SHOW DESCRIBE EXPLAIN ANALYZE FOR VERSION TIMESTAMP DATE INTERVAL OF CAST REPLACE IF USE COLUMNS TABLES SCHEMAS CATALOGS`.split(/\s+/));
  const token = /(--[^\n]*|\/\*[\s\S]*?(?:\*\/|$))|('(?:[^']|'')*'?)|("(?:[^"]|"")*"?)|\b(\d+(?:\.\d+)?)\b|([A-Za-z_]\w*)/g;
  const input = document.getElementById('sql');
  const layer = document.getElementById('sql-highlight');
  const lines = document.getElementById('sql-lines');

  function scroll() {
    layer.scrollTop = lines.scrollTop = input.scrollTop;
    layer.scrollLeft = input.scrollLeft;
  }

  window.paintSql = () => {
    const text = input.value;
    const out = [];
    let end = 0;
    for (const match of text.matchAll(token)) {
      const [value, comment, string, , number, word] = match;
      const kind = comment ? 'comment' : string ? 'string' : number ? 'number'
        : word && words.has(word.toUpperCase()) ? 'keyword'
          : word && text[match.index + value.length] === '(' ? 'function' : '';
      if (!kind) continue;
      const span = document.createElement('span');
      span.className = `sql-${kind}`;
      span.textContent = value;
      out.push(text.slice(end, match.index), span);
      end = match.index + value.length;
    }
    // The extra line keeps the layer as tall as a textarea that ends with a newline.
    layer.replaceChildren(...out, `${text.slice(end)}\n`);
    lines.textContent = Array.from({ length: text.split('\n').length }, (_, i) => i + 1).join('\n') + '\n';
    scroll();
  };
  input.addEventListener('input', window.paintSql);
  input.addEventListener('scroll', scroll);
  new ResizeObserver(scroll).observe(input);
  window.paintSql();
})();
