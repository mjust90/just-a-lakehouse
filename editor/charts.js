// Charts of reports, drawn as SVG: bars, lines, heatmap. Every value is also in the table below, on hover and by keyboard.
function svgNode(tag, attributes, text) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  if (text != null) node.textContent = text;
  return node;
}

// Round axis step, about four lines.
function axisStep(max) {
  const raw = max / 4, power = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 2.5, 5, 10].find((n) => n * power >= raw) * power;
}

// 203418 -> 203 Tsd., 1250000 -> 1,3 Mio.: for labels that would not fit side by side.
function shortValue(column, value) {
  if (column.format === 'percent') return Number(value).toLocaleString('de-DE', { style: 'percent', maximumFractionDigits: 0 });
  const [n, unit] = Math.abs(value) >= 1e9 ? [value / 1e9, ' Mrd.'] : Math.abs(value) >= 1e6 ? [value / 1e6, ' Mio.'] : Math.abs(value) >= 1e4 ? [value / 1e3, ' Tsd.'] : [value, ''];
  return `${n.toLocaleString('de-DE', { maximumFractionDigits: Math.abs(n) < 10 ? 1 : 0 })}${unit}${column.format === 'eur' ? ' €' : ''}`;
}
const textRuler = document.createElement('canvas').getContext('2d');
function textWidth(text) {
  textRuler.font = `600 11px ${getComputedStyle(document.body).fontFamily}`;
  return textRuler.measureText(text).width;
}

function drawnToFit(host, draw) {
  let drawn = 0;
  new ResizeObserver(([entry]) => {
    const width = Math.floor(entry.contentRect.width);
    if (width && width !== drawn) { drawn = width; draw(width); }
  }).observe(host);
  return host;
}

// Columns from a zero baseline, one series. Values on hover, focus and in the table widget, with `labels` also at the columns:
// all in the same form, the longest that fits (whole number, short, upright), or none if the columns are too many.
function columnChart(title, x, y, data, labels) {
  const host = el('div', { className: 'chart' });
  const tip = el('div', { className: 'chart-tip', hidden: true });
  const points = data.map(([label, value]) => ({ label: formatted(x, label), value: Number(value ?? 0), text: formatted(y, value) }));
  const low = Math.min(0, ...points.map((p) => p.value)), high = Math.max(0, ...points.map((p) => p.value));
  const step = axisStep(high - low || 1), min = Math.floor(low / step) * step, max = Math.ceil(high / step) * step || step;
  function draw(width) {
    const left = 72, bottom = 26, height = 260, band = (width - left) / points.length;
    const short = points.map((point) => shortValue(y, point.value)), widest = (list) => Math.max(...list.map(textWidth));
    const fits = (list) => widest(list) <= band - 4;
    const texts = !labels || !points.length ? null : fits(points.map((p) => p.text)) ? points.map((p) => p.text) : fits(short) || band >= 14 ? short : null;
    const upright = texts && !fits(texts), room = !texts ? 0 : upright ? widest(texts) + 6 : 12;
    const top = 14 + room, plot = height - top - bottom - (min < 0 ? room : 0);
    const svg = svgNode('svg', { width, height, role: 'group', 'aria-label': title });
    const at = (value) => top + plot * (max - value) / (max - min);
    for (let i = 0; i <= Math.round((max - min) / step); i++) {
      const value = min + i * step, pos = Math.round(at(value)) + .5;
      svg.append(svgNode('line', { x1: left, x2: width, y1: pos, y2: pos, class: Math.abs(value) < step / 2 ? 'axis base' : 'axis' }),
        svgNode('text', { x: left - 10, y: pos + 4, 'text-anchor': 'end' }, formatted(y, value)));
    }
    const bar = Math.min(24, Math.max(1, band - 2));
    const every = Math.ceil(62 / band);   // month labels that fit side by side
    points.forEach((point, i) => {
      const center = left + band * (i + .5), zero = at(0), end = at(point.value), size = Math.abs(zero - end), r = Math.min(4, size, bar / 2), d = end < zero ? 1 : -1;
      const group = svgNode('g', { class: 'bar', tabindex: 0, role: 'img', 'aria-label': `${point.label}: ${point.text}` });
      group.append(svgNode('rect', { x: center - band / 2, y: top, width: band, height: plot, class: 'hit' }),
        svgNode('path', { d: `M${center - bar / 2} ${zero}V${end + r * d}q0 ${-r * d} ${r} ${-r * d}h${bar - 2 * r}q${r} 0 ${r} ${r * d}V${zero}z` }));
      const show = () => {
        tip.replaceChildren(el('strong', { textContent: point.text }), el('span', { textContent: point.label }));
        tip.hidden = false;
        tip.style.left = `${Math.min(Math.max(center, tip.offsetWidth / 2), width - tip.offsetWidth / 2)}px`;
        tip.style.top = `${Math.min(end, zero) - 8}px`;
      };
      const hide = () => { tip.hidden = true; };
      for (const [event, action] of [['pointerenter', show], ['focus', show], ['pointerleave', hide], ['blur', hide]]) group.addEventListener(event, action);
      if (texts) {
        const above = point.value >= 0, at = above ? end - 6 : end + 6;
        group.append(svgNode('text', upright ? { x: center, y: at, class: 'value', 'text-anchor': above ? 'start' : 'end', 'dominant-baseline': 'central', transform: `rotate(-90 ${center} ${at})` }
          : { x: center, y: above ? at : at + 8, class: 'value', 'text-anchor': 'middle' }, texts[i]));
      }
      svg.append(group);
      if (i % every === 0) svg.append(svgNode('text', { x: center, y: height - 6, 'text-anchor': 'middle' }, point.label));
    });
    if (labels && points.length && !texts) svg.append(svgNode('text', { x: width, y: 8, 'text-anchor': 'end' }, 'Zu viele Balken für Beschriftungen, Werte beim Darüberfahren'));
    tip.hidden = true;
    host.replaceChildren(svg, tip);
  }
  return drawnToFit(host, draw);
}

// Shows `lines` ([strong, small, class] each) above a point of the chart, inside its width.
function placeTip(tip, width, x, y, lines) {
  tip.replaceChildren(...lines.map(([strong, small, mark]) => el('div', {}, mark ? el('i', { className: mark }) : '', el('strong', { textContent: strong }), small ? el('span', { textContent: small }) : '')));
  tip.hidden = false;
  tip.style.left = `${Math.min(Math.max(x, tip.offsetWidth / 2), width - tip.offsetWidth / 2)}px`;
  tip.style.top = `${y}px`;
}
const rawOrder = (a, b) => typeof a === 'number' && typeof b === 'number' ? a - b : String(a ?? '').localeCompare(String(b ?? ''), 'de');
const distinct = (values) => [...new Map(values.map((value) => [JSON.stringify(value), value])).values()].sort(rawOrder);

// Lines over x, one per value of `series` (at most MAX_LINES, those with the highest values). A line keeps its colour while the
// report is open, also when a filter removes others. A missing value is a gap, never a zero.
const MAX_LINES = 5;
const lineSlots = new WeakMap();   // widget -> name -> colour; not in the widget, which goes to the server as definition
function lineChart(widget, data) {
  const { title, x, y, series } = widget;
  const host = el('div', { className: 'chart lines' }), plotHost = el('div', { className: 'plot' }), tip = el('div', { className: 'chart-tip', hidden: true });
  const all = new Map();
  for (const row of data) {
    const name = series ? formatted(series, row[1]) : '', value = row[row.length - 1];
    if (!all.has(name)) all.set(name, new Map());
    if (value != null) all.get(name).set(JSON.stringify(row[0]), Number(value));
  }
  const highest = (points) => Math.max(...points.values(), -Infinity);
  const shown = [...all].sort(([, a], [, b]) => highest(b) - highest(a)).slice(0, MAX_LINES).sort(([a], [b]) => a.localeCompare(b, 'de'));
  if (!lineSlots.has(widget)) lineSlots.set(widget, new Map());
  const slots = lineSlots.get(widget), used = new Set(shown.map(([name]) => slots.get(name)).filter((slot) => slot !== undefined));
  for (const [name] of shown) if (!slots.has(name)) { let slot = 0; while (used.has(slot)) slot++; slots.set(name, slot); used.add(slot); }
  const lines = shown.map(([name, points]) => ({ name, points, mark: `line-${slots.get(name) % MAX_LINES}` }));
  const ticks = distinct(data.map(([value]) => value)), values = lines.flatMap(({ points }) => [...points.values()]);
  const low = Math.min(0, ...values), high = Math.max(0, ...values), step = axisStep(high - low || 1), min = Math.floor(low / step) * step, max = Math.ceil(high / step) * step || step;
  function draw(width) {
    const names = series ? Math.max(...lines.map(({ name }) => textWidth(name))) + 14 : 0, left = 72, right = names && names < width / 4 ? names : 12, top = 14, bottom = 26, height = 260;
    const plot = height - top - bottom, wide = width - left - right, band = wide / ticks.length;
    const across = (i) => left + band * (i + .5), at = (value) => top + plot * (max - value) / (max - min);
    const svg = svgNode('svg', { width, height, role: 'group', 'aria-label': title });
    for (let i = 0; i <= Math.round((max - min) / step); i++) {
      const value = min + i * step, pos = Math.round(at(value)) + .5;
      svg.append(svgNode('line', { x1: left, x2: width - right, y1: pos, y2: pos, class: Math.abs(value) < step / 2 ? 'axis base' : 'axis' }), svgNode('text', { x: left - 10, y: pos + 4, 'text-anchor': 'end' }, formatted(y, value)));
    }
    const every = Math.ceil((Math.max(...ticks.map((tick) => textWidth(formatted(x, tick)))) + 12) / band), ends = [];
    ticks.forEach((tick, i) => { if (i % every === 0) svg.append(svgNode('text', { x: across(i), y: height - 6, 'text-anchor': 'middle' }, formatted(x, tick))); });
    for (const { name, points, mark } of lines) {
      let path = '', open = false, last = null;
      ticks.forEach((tick, i) => {
        const value = points.get(JSON.stringify(tick)), alone = value !== undefined && !open && !points.has(JSON.stringify(ticks[i + 1]));
        if (value !== undefined) { path += `${open ? 'L' : 'M'}${across(i)} ${at(value)}`; last = [across(i), at(value)]; }
        if (alone) svg.append(svgNode('circle', { cx: across(i), cy: at(value), r: 4, class: `dot ${mark}` }));   // no neighbour: a line would be invisible
        open = value !== undefined;
      });
      svg.append(svgNode('path', { d: path, class: `line ${mark}` }));
      if (last) ends.push({ name, x: last[0], y: last[1] });
    }
    // Names at the ends, only where they do not run into each other. The legend above names all of them.
    if (right > 12) for (const end of ends) if (!ends.some((other) => other !== end && Math.abs(other.y - end.y) < 14)) svg.append(svgNode('text', { x: end.x + 8, y: end.y + 4, class: 'line-name' }, end.name));
    ticks.forEach((tick, i) => {
      const here = lines.map(({ name, points, mark }) => ({ name, mark, value: points.get(JSON.stringify(tick)) })), text = formatted(x, tick);
      const group = svgNode('g', { class: 'moment', tabindex: 0, role: 'img', 'aria-label': `${text}: ${here.map(({ name, value }) => `${name ? `${name} ` : ''}${value === undefined ? 'kein Wert' : formatted(y, value)}`).join(', ')}` });
      group.append(svgNode('rect', { x: across(i) - band / 2, y: top, width: band, height: plot, class: 'hit' }), svgNode('line', { x1: across(i), x2: across(i), y1: top, y2: top + plot, class: 'cross' }),
        ...here.filter(({ value }) => value !== undefined).map(({ value, mark }) => svgNode('circle', { cx: across(i), cy: at(value), r: 4, class: `dot ${mark}` })));
      const known = here.filter(({ value }) => value !== undefined).sort((a, b) => b.value - a.value);
      const show = () => placeTip(tip, width, across(i), Math.min(...known.map(({ value }) => at(value)), top + plot) - 10, [[text], ...known.map(({ name, value, mark }) => [formatted(y, value), name, series && mark])]);
      for (const [event, action] of [['pointerenter', show], ['focus', show], ['pointerleave', () => { tip.hidden = true; }], ['blur', () => { tip.hidden = true; }]]) group.addEventListener(event, action);
      svg.append(group);
    });
    tip.hidden = true;
    plotHost.replaceChildren(svg, tip);
  }
  if (lines.length > 1) host.append(el('ul', { className: 'legend' }, ...lines.map(({ name, mark }) => el('li', {}, el('i', { className: mark }), name))));
  if (all.size > MAX_LINES) host.append(el('p', { className: 'muted', textContent: `Die ${MAX_LINES} Linien mit den höchsten Werten von ${count(all.size)}. Alle stehen in der Tabelle.` }));
  host.append(drawnToFit(plotHost, draw));
  return host;
}

// One cell per pair of x and y, the darker the higher. The scale runs from the lowest to the highest value and stands above.
// One stop for the keyboard, arrow keys move between cells.
const MAX_CELLS = { x: 60, y: 40 };
function heatmap(title, x, y, value, data, labels) {
  const across = distinct(data.map(([a]) => a)), down = distinct(data.map(([, b]) => b));
  if (across.length > MAX_CELLS.x || down.length > MAX_CELLS.y) return message(`Zu viele Werte für eine Heatmap: höchstens ${MAX_CELLS.x} nebeneinander und ${MAX_CELLS.y} untereinander, hier ${count(across.length)} und ${count(down.length)}. Alle stehen in der Tabelle.`);
  const cells = new Map(data.filter((row) => row[2] != null).map(([a, b, v]) => [JSON.stringify([a, b]), Number(v)]));
  const values = [...cells.values()], low = Math.min(...values), high = Math.max(...values);
  const host = el('div', { className: 'chart heat' }), plotHost = el('div', { className: 'plot' }), tip = el('div', { className: 'chart-tip', hidden: true });
  const strength = (v) => high > low ? Math.round(100 * (v - low) / (high - low)) : 50;
  function draw(width) {
    const left = Math.min(Math.max(textWidth(x.label || ''), ...down.map((v) => textWidth(formatted(y, v)))) + 14, width / 3), bottom = 24, band = (width - left) / across.length, size = 30, height = down.length * size + bottom;
    const svg = svgNode('svg', { width, height, role: 'group', 'aria-label': title });
    const texts = labels && Math.max(...values.map((v) => textWidth(shortValue(value, v)))) <= band - 6;
    const plain = across.every((v) => typeof v === 'number') && x.format === 'hour' ? (v) => String(v) : (v) => formatted(x, v);   // 0 1 2 …, the name of the axis stands beside
    const every = Math.ceil((Math.max(...across.map((v) => textWidth(plain(v)))) + 8) / band);
    across.forEach((v, i) => { if (i % every === 0) svg.append(svgNode('text', { x: left + band * (i + .5), y: height - 6, 'text-anchor': 'middle' }, plain(v))); });
    if (textWidth(x.label || '') <= left - 10) svg.append(svgNode('text', { x: left - 10, y: height - 6, 'text-anchor': 'end' }, x.label || ''));
    const nodes = down.map((b, row) => {
      svg.append(svgNode('text', { x: left - 10, y: row * size + size / 2 + 4, 'text-anchor': 'end' }, formatted(y, b)));
      return across.map((a, i) => {
        const v = cells.get(JSON.stringify([a, b])), text = v === undefined ? 'kein Wert' : formatted(value, v), where = `${formatted(y, b)}, ${formatted(x, a)}`;
        const group = svgNode('g', { class: v === undefined ? 'cell none' : strength(v) > 68 ? 'cell dark' : 'cell', tabindex: row || i ? -1 : 0, role: 'img', 'aria-label': `${where}: ${text}` });
        const box = svgNode('rect', { x: left + band * i + 1, y: row * size + 1, width: Math.max(1, band - 2), height: size - 2, rx: 2 });
        if (v !== undefined) box.style.setProperty('--strength', `${strength(v)}%`);
        group.append(box);
        if (texts && v !== undefined) group.append(svgNode('text', { x: left + band * (i + .5), y: row * size + size / 2 + 4, 'text-anchor': 'middle' }, shortValue(value, v)));
        const show = () => placeTip(tip, width, left + band * (i + .5), row * size - 4, [[text, where]]), hide = () => { tip.hidden = true; };
        for (const [event, action] of [['pointerenter', show], ['focus', show], ['pointerleave', hide], ['blur', hide]]) group.addEventListener(event, action);
        group.addEventListener('keydown', (event) => {
          const [dx, dy] = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key] || [0, 0], next = nodes[row + dy]?.[i + dx];
          if (!next || (!dx && !dy)) return;
          event.preventDefault();
          group.setAttribute('tabindex', -1);
          next.setAttribute('tabindex', 0);
          next.focus();
        });
        svg.append(group);
        return group;
      });
    });
    tip.hidden = true;
    plotHost.replaceChildren(svg, tip);
  }
  host.append(el('div', { className: 'heat-scale' }, el('span', { textContent: formatted(value, low) }), el('i', {}), el('span', { textContent: formatted(value, high) }), el('span', { className: 'muted', textContent: value.label })), drawnToFit(plotHost, draw));
  return host;
}
