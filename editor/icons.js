// One icon set (16 px, line style) for navigation, catalog objects and column types. Own drawings, no package.
// Markup: <span data-icon="name">; scripts: icon('name').
const ICONS = {
  home: 'M2.5 7.3L8 2.8l5.5 4.5M4 6.3v7h8v-7M6.7 13.3V9.5h2.6v3.8',
  terminal: 'M2 3h12v10H2zM4.5 6l2 2-2 2M8 10h3.5',
  catalog: 'M2.5 2.5h4.5v4.5H2.5zM9 2.5h4.5v4.5H9zM2.5 9h4.5v4.5H2.5zM9 9h4.5v4.5H9z',
  history: 'M3 5.2A6 6 0 1 1 2 8M2.6 2.4v3h3M8 5v3.3l2.3 1.4',
  plus: 'M8 3v10M3 8h10',
  play: 'M5 3.2v9.6L12.5 8z',
  stop: 'M4 4h8v8H4z',
  refresh: 'M13.4 6.5A5.7 5.7 0 1 0 13.6 9M13.7 3v3.6h-3.6',
  search: 'M7 2.5a4.5 4.5 0 1 1 0 9 4.5 4.5 0 0 1 0-9zM10.3 10.3l3.2 3.2',
  back: 'M13 8H3M7 4L3 8l4 4',
  chevron: 'M6 4l4 4-4 4',
  external: 'M6 4h6v6M12 4l-8 8',
  info: 'M8 2a6 6 0 1 1 0 12A6 6 0 0 1 8 2zM8 7.3v3.6M8 5v.1',
  collapse: 'M2 3h12v10H2zM6 3v10M11.5 6l-2 2 2 2',
  panel: 'M2 3h12v10H2zM6.5 3v10',
  download: 'M8 2.5v7.5M4.8 7L8 10.2 11.2 7M3 13.5h10',
  logout: 'M6.5 2.5h-4v11h4M6 8h7.5M10.8 5.2L13.5 8l-2.7 2.8',
  close: 'M4.5 4.5l7 7M11.5 4.5l-7 7',
  chart: 'M2.5 13.5h11M4.5 11V7.5M8 11V3M11.5 11V5.5',
  // linked tools
  settings: 'M2.5 5h6M11.5 5h2M2.5 11h2M7.5 11h6M10 3.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3zM6 9.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3z',
  component: 'M8 2l5.2 3v6L8 14l-5.2-3V5zM2.8 5L8 8l5.2-3M8 8v6',
  superset: 'M4.7 5.5a2.5 2.5 0 1 0 0 5c2.2 0 4.4-5 6.6-5a2.5 2.5 0 1 1 0 5c-2.2 0-4.4-5-6.6-5z',
  lakekeeper: 'M8 2l5 1.8v3.9c0 3-2.1 5-5 6.3-2.9-1.3-5-3.3-5-6.3V3.8zM5.9 7.9l1.5 1.5 2.8-2.9',
  trino: 'M4.5 4.5h7v7h-7zM6.5 2v2.5M9.5 2v2.5M6.5 11.5V14M9.5 11.5V14M2 6.5h2.5M2 9.5h2.5M11.5 6.5H14M11.5 9.5H14',
  docs: 'M8 4.2C6.5 3 4.5 2.8 2.5 3v9.3c2-.2 4 0 5.5 1.2 1.5-1.2 3.5-1.4 5.5-1.2V3c-2-.2-4 0-5.5 1.2zM8 4.2v9.3',
  relations: 'M4 2.5a1.6 1.6 0 1 1 0 3.2 1.6 1.6 0 0 1 0-3.2zM12 6.4a1.6 1.6 0 1 1 0 3.2 1.6 1.6 0 0 1 0-3.2zM4 10.3a1.6 1.6 0 1 1 0 3.2 1.6 1.6 0 0 1 0-3.2zM5.5 4.8l5 2.5M5.5 11.2l5-2.5',
  policy: 'M3.5 7.2h9v6.3h-9zM5.5 7.2V5a2.5 2.5 0 0 1 5 0v2.2M8 9.6v1.6',
  keycloak: 'M6 2.8a2.6 2.6 0 1 1 0 5.2 2.6 2.6 0 0 1 0-5.2zM1.8 13.2c0-2.2 1.8-3.4 4.2-3.4s4.2 1.2 4.2 3.4M10.8 3.2a2.3 2.3 0 0 1 0 4.5M12 10.1c1.4.5 2.2 1.5 2.2 3.1',
  // catalog objects
  iceberg: 'M8 2l6 3-6 3-6-3zM2 8l6 3 6-3M2 11l6 3 6-3',
  source: 'M2.5 2.5h11v4.5h-11zM2.5 9h11v4.5h-11zM5 4.75h.01M5 11.25h.01M8 4.75h3M8 11.25h3',
  file: 'M4 2h5.5L13 5.5V14H4zM9.5 2v3.5H13M6.3 8.5h4.4M6.3 11h4.4',
  api: 'M6.5 2.5C4 2.5 5.5 6.8 3 8c2.5 1.2 1 5.5 3.5 5.5M9.5 2.5c2.5 0 1 4.3 3.5 5.5-2.5 1.2-1 5.5-3.5 5.5',
  schema: 'M2 12.8V3.6h4.2l1.6 1.8H14v7.4z',
  database: 'M2.5 4c0-1.1 2.5-2 5.5-2s5.5.9 5.5 2-2.5 2-5.5 2-5.5-.9-5.5-2zM2.5 4v8c0 1.1 2.5 2 5.5 2s5.5-.9 5.5-2V4M2.5 8c0 1.1 2.5 2 5.5 2s5.5-.9 5.5-2',
  table: 'M2 3h12v10H2zM2 6.3h12M2 9.6h12M6.2 6.3V13',
  view: 'M1.5 8S4 3.6 8 3.6 14.5 8 14.5 8 12 12.4 8 12.4 1.5 8 1.5 8zM8 6.1a1.9 1.9 0 1 1 0 3.8 1.9 1.9 0 0 1 0-3.8z',
  // column types
  number: 'M6.3 3L5 13M11 3L9.7 13M3 6.2h10.5M2.5 9.8H13',
  text: 'M3.5 5V3.5h9V5M8 3.5v9M6.3 12.5h3.4',
  time: 'M2.5 3.5h11v10h-11zM2.5 6.7h11M5.5 2v2.8M10.5 2v2.8',
  boolean: 'M5 4.5h6a3.5 3.5 0 0 1 0 7H5a3.5 3.5 0 0 1 0-7zM11 6.8a1.2 1.2 0 1 1 0 2.4 1.2 1.2 0 0 1 0-2.4z',
  nested: 'M6 2.8C3.8 2.8 5.2 7.2 3 8c2.2.8.8 5.2 3 5.2M10 2.8c2.2 0 .8 4.4 3 5.2-2.2.8-.8 5.2-3 5.2',
  binary: 'M3 4h3v8H3zM10 4h3v8h-3z',
};

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('class', `i i-${name}`);
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}

const isNumeric = (type) => /^(tinyint|smallint|integer|bigint|real|double|decimal)/.test(type);
function typeIcon(type) {
  return icon(isNumeric(type) ? 'number' : /^(date|time|interval)/.test(type) ? 'time' : /^boolean/.test(type) ? 'boolean'
    : /^(array|map|row|json)/.test(type) ? 'nested' : /^varbinary/.test(type) ? 'binary' : 'text');
}

for (const node of document.querySelectorAll('[data-icon]')) node.prepend(icon(node.dataset.icon));
for (const node of document.querySelectorAll('[data-icon-end]')) node.append(icon(node.dataset.iconEnd));
