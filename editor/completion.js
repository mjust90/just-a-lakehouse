// Keywords plus metadata from one information_schema query per selected scope.
(() => {
  const keywords = [
    'SELECT', 'FROM', 'WHERE', 'JOIN', 'INNER JOIN', 'LEFT JOIN', 'LEFT OUTER JOIN',
    'RIGHT JOIN', 'RIGHT OUTER JOIN', 'FULL OUTER JOIN', 'CROSS JOIN', 'ON',
    'GROUP BY', 'ORDER BY', 'HAVING', 'DISTINCT', 'AS', 'AND', 'OR', 'NOT',
    'IN', 'EXISTS', 'NOT EXISTS', 'BETWEEN', 'LIKE', 'IS NULL', 'IS NOT NULL',
    'NULL', 'TRUE', 'FALSE', 'ASC', 'DESC', 'NULLS FIRST', 'NULLS LAST',
    'UNION', 'UNION ALL', 'INTERSECT', 'EXCEPT', 'ALL', 'ANY', 'SOME',
    'WITH', 'WITH RECURSIVE', 'CASE', 'WHEN', 'THEN', 'ELSE', 'END',
    'INSERT INTO', 'VALUES', 'UPDATE', 'SET', 'DELETE FROM', 'MERGE INTO',
    'USING', 'CREATE TABLE', 'CREATE VIEW', 'CREATE SCHEMA', 'ALTER TABLE',
    'DROP TABLE', 'DROP VIEW', 'DROP SCHEMA', 'TRUNCATE TABLE',
    'PRIMARY KEY', 'FOREIGN KEY', 'REFERENCES', 'UNIQUE', 'CHECK', 'DEFAULT',
    'NOT NULL', 'ADD COLUMN', 'DROP COLUMN', 'FETCH FIRST', 'ROWS ONLY', 'OFFSET',
    'COUNT', 'SUM', 'AVG', 'MIN', 'MAX', 'COALESCE', 'NULLIF', 'CAST',
    'LOWER', 'UPPER', 'TRIM', 'SUBSTRING', 'CHAR_LENGTH', 'EXTRACT',
    'CURRENT_DATE', 'CURRENT_TIME', 'CURRENT_TIMESTAMP',
    'OVER', 'PARTITION BY', 'ROW_NUMBER', 'RANK', 'DENSE_RANK',
    'INTEGER', 'BIGINT', 'DECIMAL', 'VARCHAR', 'BOOLEAN', 'DATE', 'TIMESTAMP',
  ];
  const input = document.getElementById('sql');
  const menu = document.getElementById('sql-completions');
  let suggestions = [];
  let selected = 0;
  let token = null;
  let tables = [];
  let metadataScope = null;
  let metadataVersion = 0;
  const metadataCache = new Map();
  const reserved = new Set(keywords.map(word => word.split(' ')[0]));
  const identifierPattern = '(?:"(?:[^"]|"")+"|[A-Za-z_][A-Za-z_0-9]*)';
  const quote = name => /^[a-z_][a-z_0-9]*$/.test(name) && !reserved.has(name.toUpperCase())
    ? name : `"${name.replaceAll('"', '""')}"`;

  function scope() {
    return { catalog: document.getElementById('catalog').value.trim(), schema: document.getElementById('schema').value.trim() };
  }

  async function loadMetadata(force = false) {
    const context = scope();
    const key = JSON.stringify(context);
    const version = ++metadataVersion;
    const status = document.getElementById('metadata-status');
    const button = document.getElementById('refresh-metadata');
    tables = [];
    metadataScope = null;
    hide();
    button.disabled = true;
    status.textContent = 'Tabellen und Spalten werden geladen …';
    status.title = '';
    let next = null;
    try {
      let loaded = force ? null : metadataCache.get(key);
      if (!loaded) {
        const catalog = `"${context.catalog.replaceAll('"', '""')}"`;
        const schema = context.schema.replaceAll("'", "''");
        const sql = `SELECT table_name, column_name, data_type FROM ${catalog}.information_schema.columns WHERE table_schema = '${schema}' ORDER BY table_name, ordinal_position`;
        let result = await api('/api/trino/v1/statement', {
          method: 'POST', headers: { 'Content-Type': 'text/plain; charset=utf-8' }, body: sql,
        });
        const byName = new Map();
        while (true) {
          next = result.nextUri || null;
          if (result.error) throw new Error(result.error.message);
          for (const [name, column, type] of result.data || []) {
            if (notYetSaved(context.catalog, context.schema, name)) continue;
            if (!byName.has(name)) byName.set(name, { name, columns: [] });
            byName.get(name).columns.push({ name: column, type });
          }
          if (!next) break;
          result = await api(next);
        }
        loaded = [...byName.values()];
        metadataCache.set(key, loaded);
      }
      if (version !== metadataVersion) return;
      tables = loaded;
      metadataScope = context;
      status.textContent = `${tables.length} Tabellen · ${tables.reduce((n, table) => n + table.columns.length, 0)} Spalten`;
      if (document.activeElement === input) refresh();
    } catch (error) {
      if (next) { try { await api(next, { method: 'DELETE' }); } catch {} }
      if (version !== metadataVersion) return;
      status.textContent = 'Metadaten nicht geladen – erneut aktualisieren';
      status.title = error.message;
    } finally {
      if (version === metadataVersion) button.disabled = false;
    }
  }

  // Scan only up to the caret to suppress completion inside comments/quotes.
  function sqlCode(text) {
    let state = 'code';
    let code = '';
    for (let i = 0; i < text.length; i++) {
      const char = text[i];
      const next = text[i + 1];
      if (state === 'line') {
        code += char === '\n' ? '\n' : ' ';
        if (char === '\n') state = 'code';
      } else if (state === 'block') {
        code += ' ';
        if (char === '*' && next === '/') { state = 'code'; i++; code += ' '; }
      } else if (state === "'" || state === '"') {
        code += state === '"' ? char : ' ';
        if (char === state) {
          if (next === state) { i++; code += state === '"' ? next : ' '; }
          else state = 'code';
        }
      } else if (char === '-' && next === '-') { state = 'line'; i++; code += '  '; }
      else if (char === '/' && next === '*') { state = 'block'; i++; code += '  '; }
      else if (char === "'" || char === '"') { state = char; code += char === '"' ? char : ' '; }
      else code += char;
    }
    return { code, inCode: state === 'code' };
  }

  function currentToken() {
    const caret = input.selectionStart;
    if (caret !== input.selectionEnd) return null;
    const before = input.value.slice(0, caret);
    const word = before.match(/[A-Za-z_][A-Za-z_0-9]*(?:\.[A-Za-z_0-9]*)*$/);
    if (!word || !sqlCode(before).inCode) return null;
    const start = caret - word[0].length;
    // Do not treat numbers or parameter names as identifiers.
    if (start && /[\w.:]/.test(before[start - 1])) return null;
    const suffix = input.value.slice(caret).match(/^[A-Za-z_0-9]*/)[0];
    return { start, end: caret + suffix.length, prefix: word[0].toUpperCase(), raw: word[0] };
  }

  function relations() {
    if (!metadataScope) return [];
    const code = sqlCode(input.value).code;
    const pattern = new RegExp(`\\b(?:FROM|JOIN|UPDATE|INTO)\\s+(${identifierPattern}(?:\\.${identifierPattern})*)`, 'gi');
    const result = [];
    const decode = name => name.startsWith('"') ? name.slice(1, -1).replaceAll('""', '"') : name.toLowerCase();
    for (const match of code.matchAll(pattern)) {
      const parts = match[1].match(new RegExp(identifierPattern, 'g')).map(decode);
      if (parts.length > 3 || (parts.length > 1 && parts.at(-2) !== metadataScope.schema) || (parts.length > 2 && parts[0] !== metadataScope.catalog)) continue;
      const table = tables.find(table => table.name === parts.at(-1));
      if (!table) continue;
      const tail = code.slice(match.index + match[0].length);
      const aliasMatch = tail.match(new RegExp(`^\\s+(?:AS\\s+)?(${identifierPattern})`, 'i'));
      const alias = aliasMatch && !reserved.has(aliasMatch[1].toUpperCase()) ? decode(aliasMatch[1]) : table.name;
      result.push({ table, alias });
    }
    return result;
  }

  function metadataSuggestions() {
    if (!metadataScope || JSON.stringify(metadataScope) !== JSON.stringify(scope())) return [];
    const dot = token.raw.lastIndexOf('.');
    const qualifier = dot < 0 ? '' : token.raw.slice(0, dot);
    const prefix = token.raw.slice(dot + 1).toLowerCase();
    const refs = relations();
    const result = [];
    const columns = (table, binding = '') => {
      for (const column of table.columns) {
        if (!column.name.toLowerCase().startsWith(prefix)) continue;
        result.push({ text: `${binding ? binding + '.' : ''}${quote(column.name)}`, detail: `${table.name} · ${column.type}` });
      }
    };
    const tableContext = /\b(?:FROM|JOIN|INTO|UPDATE|TABLE)\s*$/i.test(sqlCode(input.value.slice(0, token.start)).code);
    if (qualifier) {
      const bound = refs.find(ref => ref.alias.toLowerCase() === qualifier.toLowerCase());
      const table = bound?.table || tables.find(table => [table.name, `${metadataScope.schema}.${table.name}`, `${metadataScope.catalog}.${metadataScope.schema}.${table.name}`].some(name => name.toLowerCase() === qualifier.toLowerCase()));
      if (table) columns(table, qualifier);
      else if ([metadataScope.schema, `${metadataScope.catalog}.${metadataScope.schema}`].some(name => name.toLowerCase() === qualifier.toLowerCase())) {
        for (const table of tables) if (table.name.toLowerCase().startsWith(prefix)) result.push({ text: `${qualifier}.${quote(table.name)}`, detail: 'Tabelle' });
      } else if (qualifier.toLowerCase() === metadataScope.catalog.toLowerCase() && metadataScope.schema.toLowerCase().startsWith(prefix)) {
        result.push({ text: `${qualifier}.${quote(metadataScope.schema)}`, detail: 'Schema' });
      }
    } else {
      if (!tableContext) {
        if (refs.length) for (const ref of refs) columns(ref.table, refs.length > 1 ? quote(ref.alias) : '');
        else for (const table of tables) columns(table);
      }
      for (const table of tables) if (table.name.toLowerCase().startsWith(prefix)) result.push({ text: quote(table.name), detail: `${metadataScope.schema} · Tabelle` });
    }
    return result;
  }

  function hide() {
    menu.hidden = true;
    suggestions = [];
    input.removeAttribute('aria-activedescendant');
  }

  function position() {
    // Mirror the text to anchor the popup near the caret.
    const mirror = document.createElement('div');
    const style = getComputedStyle(input);
    for (const key of ['fontFamily', 'fontSize', 'fontWeight', 'lineHeight',
      'letterSpacing', 'padding', 'tabSize', 'boxSizing']) mirror.style[key] = style[key];
    Object.assign(mirror.style, {
      position: 'absolute', visibility: 'hidden', whiteSpace: 'pre',
    });
    mirror.textContent = input.value.slice(0, input.selectionStart);
    const caret = document.createElement('span');
    caret.textContent = input.value.slice(input.selectionStart) || '.';
    mirror.append(caret);
    input.parentElement.append(mirror);
    menu.style.left = `${Math.max(8, Math.min(caret.offsetLeft - input.scrollLeft, input.clientWidth - 248))}px`;
    const lineHeight = parseFloat(style.lineHeight);
    const lineTop = Math.max(0, Math.min(caret.offsetTop - input.scrollTop, input.clientHeight - lineHeight));
    const below = lineTop + lineHeight;
    const spaceBelow = Math.max(0, input.clientHeight - below);
    const above = lineTop > spaceBelow;
    menu.style.maxHeight = `${Math.max(32, above ? lineTop : spaceBelow)}px`;
    menu.style.top = `${above ? Math.max(0, lineTop - menu.offsetHeight) : below}px`;
    mirror.remove();
  }

  function render() {
    menu.replaceChildren();
    suggestions.forEach((suggestion, index) => {
      const option = document.createElement('div');
      option.id = `sql-completion-${index}`;
      option.role = 'option';
      option.setAttribute('aria-selected', String(index === selected));
      option.textContent = suggestion.text;
      const detail = document.createElement('small');
      detail.textContent = suggestion.detail;
      option.append(detail);
      option.addEventListener('mousedown', (event) => {
        event.preventDefault(); // Keep the textarea selection intact.
        selected = index;
        accept();
      });
      menu.append(option);
    });
    menu.hidden = false;
    input.setAttribute('aria-activedescendant', `sql-completion-${selected}`);
    position();
    menu.children[selected].scrollIntoView({ block: 'nearest' });
  }

  function refresh() {
    token = currentToken();
    if (!token) { hide(); return; }
    const candidates = [...metadataSuggestions(), ...keywords.filter(word => !token.raw.includes('.') && word.startsWith(token.prefix)).map(text => ({ text, detail: 'SQL' }))];
    const unique = new Map();
    for (const candidate of candidates) if (candidate.text.toUpperCase() !== token.prefix && !unique.has(candidate.text)) unique.set(candidate.text, candidate);
    suggestions = [...unique.values()].slice(0, 8);
    if (!suggestions.length) { hide(); return; }
    selected = 0;
    render();
  }

  function accept() {
    const suggestion = suggestions[selected];
    if (!suggestion || !token) return;
    input.setRangeText(suggestion.text, token.start, token.end, 'end');
    window.paintSql();
    saveTab();
    hide();
    input.focus();
  }

  input.addEventListener('input', event => { if (!event.isComposing) refresh(); });
  input.addEventListener('compositionend', refresh);
  input.addEventListener('click', refresh);
  input.addEventListener('blur', hide);
  input.addEventListener('scroll', () => { if (!menu.hidden) position(); });
  input.addEventListener('keyup', event => {
    if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) refresh();
  });
  input.addEventListener('keydown', event => {
    if (event.isComposing) return;
    if (event.key === 'Escape') { hide(); return; }
    if (event.key === 'Tab' && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const current = currentToken();
      if (menu.hidden || !current || current.start !== token?.start || current.end !== token?.end || current.prefix !== token?.prefix) refresh();
      if (suggestions.length) { event.preventDefault(); accept(); }
    } else if (!menu.hidden && ['ArrowDown', 'ArrowUp'].includes(event.key) && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      selected = (selected + (event.key === 'ArrowDown' ? 1 : -1) + suggestions.length) % suggestions.length;
      render();
    } else if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') hide();
  });
  document.getElementById('refresh-metadata').addEventListener('click', () => loadMetadata(true));
  document.getElementById('catalog').addEventListener('change', () => loadMetadata());
  document.getElementById('schema').addEventListener('change', () => loadMetadata());
  document.addEventListener('trino-context-change', () => loadMetadata());
  loadMetadata();
})();
