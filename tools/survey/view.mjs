const styles = `
:root{color-scheme:dark;--bg:#111618;--panel:#191f21;--raised:#20282a;--line:#364245;--text:#edf0ea;--muted:#a6b3af;--signal:#f4bb69;--cool:#9dd8d0;--mono:Consolas,"Liberation Mono",monospace}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font:15px/1.55 system-ui,sans-serif}
button,input,select{font:inherit;color:inherit}
button,input,select,a{outline-offset:4px}
:focus-visible{outline:2px solid var(--cool)}
button{cursor:pointer}
a{color:var(--cool);text-underline-offset:3px}
h1,h2,h3,p,dl,dd{margin:0}
h1{font-size:clamp(2rem,6vw,3.5rem);line-height:1.08;letter-spacing:-.055em}
h2{font-size:1.45rem;line-height:1.2;letter-spacing:-.025em}
h3{font-size:.78rem;letter-spacing:.09em;text-transform:uppercase;color:var(--muted);margin-bottom:.65rem}
code,.mono{font-family:var(--mono);overflow-wrap:anywhere}
code{color:var(--cool);font-size:.85em}
.wrap{width:min(100% - 3rem,1400px);margin-inline:auto}
.hero{padding:2.4rem 0 1.45rem;border-bottom:1px solid var(--line);background:linear-gradient(100deg,#242b27 0%,#182023 64%,#171c1e 100%)}
.hero .desc{margin-top:.65rem;color:var(--muted)}
.stats{display:grid;grid-template-columns:repeat(5,1fr);margin-top:1.35rem;border:1px solid var(--line);background:#111719}
.stats div{padding:.65rem .85rem;border-right:1px solid var(--line);min-width:0}
.stats div:last-child{border:0}
.stats dt{font-size:.73rem;color:var(--muted)}
.stats dd{font:1.3rem var(--mono);color:var(--signal);margin-bottom:.25rem}
.tabs{display:flex;gap:.35rem;flex-wrap:wrap;margin:1.05rem 0 .9rem}
.tabs button,.face-tabs button,.pager button{background:var(--panel);border:1px solid var(--line);border-radius:3px;padding:.45rem .75rem}
.tabs button:hover,.face-tabs button:hover,.pager button:hover:not(:disabled){background:var(--raised)}
.tabs button[aria-pressed=true],.face-tabs button[aria-pressed=true]{border-color:var(--signal);color:var(--signal);background:#352b20}
.controls{display:grid;grid-template-columns:minmax(13rem,1fr) minmax(12rem,16rem) minmax(10rem,14rem);gap:.7rem;margin-bottom:1rem}
.control label{display:block;font-size:.78rem;color:var(--muted);margin-bottom:.2rem}
.control input,.control select{width:100%;min-height:2.55rem;border:1px solid var(--line);border-radius:3px;padding:.35rem .6rem;background:var(--panel)}
.control input::placeholder{color:var(--muted)}
.layout{display:grid;grid-template-columns:minmax(17rem,1fr) minmax(22rem,1.13fr);align-items:start;gap:1rem;padding-bottom:2rem}
.listing,.inspector{min-width:0;background:var(--panel);border:1px solid var(--line);border-radius:4px}
.results-head,.pager{padding:.6rem .8rem;display:flex;align-items:center;justify-content:space-between;gap:.75rem;color:var(--muted);font-size:.83rem}
.results-head{border-bottom:1px solid var(--line)}
.results{list-style:none;margin:0;padding:0}
.results li + li{border-top:1px solid var(--line)}
.record{display:grid;gap:.18rem;text-align:left;width:100%;min-width:0;background:transparent;border:0;border-left:3px solid transparent;padding:.62rem .78rem;overflow-wrap:anywhere}
.record:hover{background:var(--raised)}
.record[aria-current=true]{background:#2a2924;border-left-color:var(--signal)}
.record-title{display:flex;align-items:baseline;justify-content:space-between;gap:.55rem;font-weight:650}
.record-meta,.small,.empty{font-size:.83rem;color:var(--muted)}
.state{font: .73rem/1.35 var(--mono);color:var(--signal);text-align:right;white-space:normal}
.record .empty{padding:0}
.pager{border-top:1px solid var(--line)}
.pager button:disabled{opacity:.42;cursor:default}
.inspector{position:sticky;top:.8rem;padding:1.1rem;overflow-wrap:anywhere}
.inspector header{padding-bottom:.8rem;border-bottom:1px solid var(--line)}
.inspector header .small{margin-top:.38rem}
.inspector .state{text-align:left;margin-bottom:.4rem}
.inspector section{margin-top:.95rem}
.evidence{display:grid;gap:.55rem;grid-template-columns:repeat(2,minmax(0,1fr))}
.fact{border-left:2px solid var(--line);padding-left:.55rem}
.fact dt{color:var(--muted);font-size:.78rem}
.fact dd{margin-top:.1rem}
.empty{padding:.8rem}
.evidence-list{margin:.4rem 0 0;padding-left:1.2rem}
.evidence-list li + li{margin-top:.25rem}
.chips{display:flex;flex-wrap:wrap;gap:.34rem;margin-top:.52rem}
.chip{font-size:.77rem;color:var(--cool);background:#202c2e;border:1px solid #3f5659;padding:.17rem .4rem;border-radius:3px;overflow-wrap:anywhere}
.fold{border-top:1px solid var(--line);padding:.5rem 0}
.fold:last-child{border-bottom:1px solid var(--line)}
summary{cursor:pointer;color:var(--text)}
.fold .evidence-list{max-height:14rem;overflow:auto;padding-right:.3rem}
.face-tabs{display:flex;gap:.35rem;flex-wrap:wrap;margin-bottom:.5rem}
.face-tabs button{font-size:.8rem}
.face{margin:0;padding:.65rem;border:1px solid var(--line);background:#10181c}
.face canvas{display:block;max-width:100%;max-height:21rem;object-fit:contain;object-position:left;image-rendering:pixelated}
.face figcaption{color:var(--muted);font-size:.8rem;margin-top:.55rem}
.face pre{overflow:auto;max-height:18rem;line-height:1.05;margin:.5rem 0 0;font: .75rem/1.05 var(--mono)}
.key{display:flex;flex-wrap:wrap;gap:.7rem;color:var(--muted);font-size:.78rem;margin-bottom:.5rem}
.key span::before{content:"";display:inline-block;width:.7rem;height:.7rem;margin-right:.32rem;vertical-align:baseline;border:1px solid var(--line);background:#d4ad72}
.key span.gap::before{background:#36706d}
.hint{margin-top:.5rem;color:var(--muted);font-size:.83rem}
[hidden]{display:none!important}
@media(max-width:800px){
  .wrap{width:calc(100% - 1.4rem)}
  .hero{padding:1.45rem 0 1rem}
  .controls{grid-template-columns:repeat(2,minmax(0,1fr))}
  .control:first-child{grid-column:1/-1}
  .layout{grid-template-columns:1fr}
  .results{max-height:19rem;overflow:auto}
  .inspector{position:static}
}
@media(max-width:500px){
  .stats{grid-template-columns:repeat(6,1fr)}
  .stats div{grid-column:span 2;border:1px solid var(--line)}
  .stats div:nth-last-child(-n+2){grid-column:span 3;border:1px solid var(--line)}
}
`;

function browser() {
  const data = JSON.parse(document.querySelector('#survey-data').textContent);
  const get = id => document.getElementById(id);
  const array = value => Array.isArray(value) ? value : [];
  const text = value => String(value ?? '');
  const number = new Intl.NumberFormat('en', { maximumFractionDigits: 2 });
  const quantity = value => Number.isFinite(value) ? number.format(value) : '—';
  const layout = {
    homes: { title: 'Homes', records: array(data.homes), label: 'home' },
    businesses: { title: 'Business sites', records: array(data.businesses), label: 'business' },
    decisions: { title: 'Site reviews', records: array(data.decisions), label: 'review' },
    prospects: { title: 'Trade jobs', records: array(data.prospects), label: 'job' },
    services: { title: 'NPC services', records: array(data.people).filter(person => array(person.services).length), label: 'profile' },
    people: { title: 'All NPC profiles', records: array(data.people), label: 'profile' },
    counts: { title: 'Map coverage', records: array(data.counts), label: 'map' },
  };
  const profileTab = key => key === 'services' || key === 'people';
  const title = record => record.name || record.id || record.map || 'Unnamed record';
  const indexes = {};
  const allMaps = new Set(array(data.maps));

  function node(tag, value, className) {
    const element = document.createElement(tag);
    if (value !== undefined) element.textContent = value;
    if (className) element.className = className;
    return element;
  }

  function tokens(...values) {
    return values.flat().filter(value => typeof value === 'string' && value.trim());
  }

  const labels = {
    homes: 'Homes', businesses: 'Businesses', reviewed: 'Spaces reviewed',
    profiles: 'NPC profiles', paths: 'Waypoint paths',
  };
  for (const [key, label] of Object.entries(labels)) {
    const stat = node('div');
    stat.append(node('dt', label), node('dd', quantity(data.stats?.[key])));
    get('stats').append(stat);
  }

  for (const [section, group] of Object.entries(layout)) {
    indexes[section] = group.records.map(record => {
      const maps = tokens(record.map, array(record.maps)).filter(map => map !== 'unknown');
      for (const map of maps) allMaps.add(map);
      const search = tokens(
        record.name, record.id, maps, record.role, record.state, record.reason, record.npc,
        record.community, array(record.services), array(record.tasks), array(record.dialogs),
        array(record.jobs), array(record.paths), array(record.storyIds), array(record.repairs),
        array(record.conflicts), array(record.spawnSections), array(record.tradeProfiles),
      ).join(' ').toLowerCase();
      return { record, maps: [...new Set(maps)], search };
    });
    const tab = node('button', group.title);
    tab.type = 'button';
    tab.dataset.section = section;
    tab.addEventListener('click', () => changeTab(section));
    get('tabs').append(tab);
  }

  for (const map of [...allMaps].filter(Boolean).sort()) get('map').add(new Option(map, map));
  get('map').add(new Option('Unknown or unresolved map', ':unknown'));
  const profiles = new Map(indexes.people.map(entry => [entry.record.id, entry]));
  const results = get('results');
  const inspector = get('inspector');
  const pageSize = 30;
  let current = 'homes';
  let selected;
  let matches = [];
  let page = 0;

  function section(parent, heading) {
    const area = node('section');
    area.append(node('h3', heading));
    parent.append(area);
    return area;
  }

  function facts(parent, values) {
    const list = node('dl', undefined, 'evidence');
    for (const [label, value] of values) {
      const item = node('div', undefined, 'fact');
      item.append(node('dt', label), node('dd', value || 'Unresolved'));
      list.append(item);
    }
    parent.append(list);
  }

  function coordinates(value) {
    return Array.isArray(value) && value.length === 3 && value.every(Number.isFinite)
      ? value.map(coord => number.format(coord)).join(', ') : 'Unresolved';
  }

  function list(values, identifiers = false) {
    const ul = node('ul', undefined, 'evidence-list');
    for (const value of values) {
      const li = node('li');
      li.append(identifiers ? node('code', value) : document.createTextNode(value));
      ul.append(li);
    }
    return ul;
  }

  function faceInspector(faces) {
    const area = section(inspector, 'Door and window gaps');
    const usable = faces.filter(face => array(face?.rows).some(row => typeof row === 'string' && row.length));
    if (!usable.length) {
      area.append(node('p', 'No wall slices supplied.', 'small'));
      return;
    }
    const controls = node('div', undefined, 'face-tabs');
    const key = node('div', undefined, 'key');
    key.append(node('span', 'Static wall'), node('span', 'Gap in slice', 'gap'));
    const preview = node('figure', undefined, 'face');
    const ascii = node('details', undefined, 'hint');
    const pre = node('pre');
    ascii.append(node('summary', 'View ASCII slice'), pre);
    area.append(controls, key, preview, ascii,
      node('p', 'Compare ground-level gaps and openings above the floor. Doors, glazing and other dynamic objects require separate inspection.', 'hint'));
    function show(index) {
      const face = usable[index];
      const rows = array(face.rows).map(text);
      const width = rows.reduce((max, row) => Math.max(max, row.length), 0);
      controls.querySelectorAll('button').forEach((button, i) => button.setAttribute('aria-pressed', i === index));
      const canvas = node('canvas');
      canvas.width = width;
      canvas.height = rows.length;
      canvas.style.width = Math.min(width * 5, 600) + 'px';
      canvas.setAttribute('role', 'img');
      canvas.setAttribute('aria-label', (face.label || 'Wall face') + ' static collision slice, top row first');
      const context = canvas.getContext('2d');
      if (context) {
        rows.forEach((row, y) => {
          for (let x = 0; x < row.length; x++) {
            context.fillStyle = row[x] === '#' ? '#d4ad72' : '#36706d';
            context.fillRect(x, y, 1, 1);
          }
        });
      }
      preview.replaceChildren(canvas, node('figcaption', width + ' columns × ' + rows.length + ' rows · viewed top to bottom'));
      pre.textContent = rows.join('\n');
    }
    usable.forEach((face, index) => {
      const button = node('button', face.label || 'Face ' + (index + 1));
      button.type = 'button';
      button.addEventListener('click', () => show(index));
      controls.append(button);
    });
    show(0);
  }

  function showDetails(entry) {
    inspector.replaceChildren();
    if (!entry) {
      inspector.append(node('p', 'Select a result to inspect its evidence.', 'empty'));
      return;
    }
    const { record, maps } = entry;
    const header = node('header');
    if (record.state || record.role) header.append(node('p', record.state || record.role, 'state'));
    const heading = node('h2', title(record));
    heading.tabIndex = -1;
    header.append(heading);
    if (record.id && record.id !== title(record)) header.append(node('p', record.id, 'mono small'));
    if (maps.length) header.append(node('p', maps.join(' · '), 'mono small'));
    inspector.append(header);

    if (profileTab(current)) {
      facts(section(inspector, 'Profile evidence'), [
        ['Community', record.community], ['Position from survey (X, Y, Z)', coordinates(record.position)],
      ]);
      const tags = node('div', undefined, 'chips');
      for (const service of array(record.services)) tags.append(node('span', service, 'chip'));
      if (tags.childElementCount) inspector.append(tags);
      const evidence = section(inspector, 'Configuration references');
      let references = 0;
      for (const [key, label] of [
        ['storyIds', 'Story IDs'], ['spawnSections', 'Spawn sections'], ['jobs', 'Jobs'],
        ['tasks', 'Tasks'], ['definedDialogs', 'Defined dialogs'], ['dialogs', 'Dialog references'],
        ['tradeProfiles', 'Trade profiles'], ['paths', 'Waypoint references'],
        ['covers', 'Cover references'], ['sources', 'Source files'],
      ]) {
        const values = array(record[key]);
        if (!values.length) continue;
        references += values.length;
        const fold = node('details', undefined, 'fold');
        fold.open = key === 'jobs' || key === 'tasks';
        fold.append(node('summary', label + ' · ' + quantity(values.length)), list(values, true));
        evidence.append(fold);
      }
      if (!references) evidence.append(node('p', 'No interaction references in this profile.', 'small'));
      inspector.append(node('p', 'References describe stock configuration. Live availability depends on game state.', 'hint'));
      return;
    }
    if (current === 'counts') {
      facts(section(inspector, 'Terrain survey'), [
        ['Roofed spaces', quantity(record.rooms)], ['Overlap alerts', quantity(record.alerts)],
      ]);
      inspector.append(node('p', 'Roofed spaces are geometry detections. Reviewed homes are listed separately.', 'hint'));
      return;
    }
    const evidence = section(inspector, 'Site evidence');
    if (record.reason) evidence.append(node('p', record.reason));
    const points=[];
    if(record.price) points.push(['Price',quantity(record.price)+' RU']);
    if(record.outside) points.push([current==='homes'?'Outside':'Customer side',coordinates(record.outside)]);
    points.push([current==='decisions'?'Interior sample':current==='businesses'?'Staff post':'Entry',coordinates(record.entry)]);
    if(record.locker) points.push(['Locker',coordinates(record.locker)]);
    facts(section(inspector, 'Location (X, Y, Z)'),points);
    if(current==='decisions' && record.conflicts.length) section(inspector,'Nearby uses').append(list(record.conflicts));
    if (current === 'homes') {
      for (const [key, label] of [['conflicts', 'Conflicts'], ['repairs', 'Repairs on purchase']]) {
        const values = array(record[key]);
        if (values.length) section(inspector, label).append(list(values));
      }
      if(record.faces?.length) faceInspector(record.faces);
    }
    if (record.npc) {
      const clerk = section(inspector, 'NPC profile');
      const profile = profiles.get(record.npc);
      if (profile) {
        const link = node('a', title(profile.record));
        link.href = '#profile=' + encodeURIComponent(text(record.npc));
        link.addEventListener('click', event => {
          event.preventDefault();
          if (location.hash === link.hash) showProfileFromHash();
          else location.hash = link.hash;
        });
        clerk.append(link);
        if (profile.record.id !== title(profile.record)) clerk.append(node('p', record.npc, 'mono small'));
      } else {
        clerk.append(node('p', record.npc, 'mono small'), node('p', 'Profile missing from this survey.', 'hint'));
      }
    }
  }

  function row(entry) {
    const { record, maps } = entry;
    const control = node('button', undefined, 'record');
    control.type = 'button';
    control.setAttribute('aria-current', entry === selected);
    const heading = node('span', undefined, 'record-title');
    const badge = current === 'counts' ? quantity(record.rooms) + ' roofed' : record.state || record.role;
    heading.append(node('span', title(record)));
    if (badge) heading.append(node('span', badge, 'state'));
    const meta = current === 'counts'
      ? quantity(record.alerts) + ' overlap alerts'
      : [...maps, ...array(record.services)].join(' · ') || 'Map unresolved';
    control.append(heading, node('span', meta, 'record-meta'));
    control.addEventListener('click', () => {
      selected = entry;
      results.querySelectorAll('[aria-current=true]').forEach(button => button.setAttribute('aria-current', false));
      control.setAttribute('aria-current', true);
      showDetails(selected);
      if (matchMedia('(max-width: 800px)').matches) inspector.querySelector('h2')?.focus();
    });
    const li = node('li');
    li.append(control);
    return li;
  }

  function showResults() {
    const count = matches.length;
    const start = page * pageSize;
    const group = layout[current];
    const resultsLabel = count === 1 ? group.label : group.label === 'business' ? 'businesses' : group.label + 's';
    get('result-count').textContent = quantity(count) + ' ' + resultsLabel;
    get('page-count').textContent = count ? (start + 1) + '–' + Math.min(start + pageSize, count) + ' of ' + quantity(count) : '0 results';
    get('prev').disabled = page === 0;
    get('next').disabled = start + pageSize >= count;
    if (count) results.replaceChildren(...matches.slice(start, start + pageSize).map(row));
    else results.replaceChildren(node('li', 'No matching records.', 'empty'));
    showDetails(selected);
  }

  function filter(focusEntry) {
    const query = get('query').value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const map = get('map').value;
    const kind = get('kind').value;
    matches = indexes[current].filter(entry =>
      (!map || (map === ':unknown' ? !entry.maps.length : entry.maps.includes(map))) &&
      (!kind || (entry.record.role || entry.record.state) === kind) &&
      query.every(term => entry.search.includes(term)));
    const focusIndex = matches.indexOf(focusEntry);
    page = focusIndex < 0 ? 0 : Math.floor(focusIndex / pageSize);
    selected = focusIndex < 0 ? matches[0] : focusEntry;
    showResults();
  }

  function changeTab(key, focusEntry) {
    if (key !== current || focusEntry) {
      get('query').value = '';
      if (focusEntry) get('map').value = '';
    }
    current = key;
    const kind = get('kind');
    const choices = [...new Set(indexes[key].map(({ record }) => record.role || record.state).filter(Boolean))].sort();
    kind.replaceChildren(new Option('All', ''), ...choices.map(value => new Option(value, value)));
    get('kind-wrap').hidden = !choices.length;
    get('kind-label').textContent = profileTab(key) ? 'Role' : 'Review state';
    get('tabs').querySelectorAll('button').forEach(button => button.setAttribute('aria-pressed', button.dataset.section === key));
    filter(focusEntry);
  }

  function movePage(direction) {
    page += direction;
    selected = matches[page * pageSize];
    showResults();
  }

  function showProfileFromHash() {
    const prefix = '#profile=';
    if (!location.hash.startsWith(prefix)) return false;
    const id = new URLSearchParams(location.hash.slice(1)).get('profile');
    const entry = profiles.get(id);
    if (!entry) return false;
    changeTab('people', entry);
    inspector.querySelector('h2')?.focus();
    return true;
  }

  get('query').addEventListener('input', () => filter());
  get('map').addEventListener('change', () => filter());
  get('kind').addEventListener('change', () => filter());
  get('prev').addEventListener('click', () => movePage(-1));
  get('next').addEventListener('click', () => movePage(1));
  window.addEventListener('hashchange', showProfileFromHash);
  if (!showProfileFromHash()) changeTab(current);
}

export function render(data) {
  const json = JSON.stringify(data).replaceAll('<', '\\u003c');
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
  <title>ZoneM Terrain Survey</title>
  <style>${styles}</style>
</head>
<body>
  <header class="hero">
    <div class="wrap">
      <h1>ZoneM Terrain Survey</h1>
      <p class="desc">Find a property or inspect the decisions behind each site. Ownership and NPC schedules depend on the live world.</p>
      <dl class="stats" id="stats" aria-label="Survey totals"></dl>
    </div>
  </header>
  <main class="wrap">
    <nav class="tabs" id="tabs" aria-label="Survey sections"></nav>
    <div class="controls" role="search" aria-label="Filter survey records">
      <div class="control"><label for="query">Search records</label><input id="query" type="search" placeholder="Name, ID, service, or evidence" autocomplete="off"></div>
      <div class="control"><label for="map">Map</label><select id="map"><option value="">All maps</option></select></div>
      <div class="control" id="kind-wrap" hidden><label for="kind" id="kind-label">Review state</label><select id="kind"></select></div>
    </div>
    <div class="layout">
      <section class="listing" aria-label="Filtered records">
        <div class="results-head"><strong id="result-count" aria-live="polite"></strong></div>
        <ul class="results" id="results"></ul>
        <div class="pager"><button id="prev" type="button">Previous</button><span id="page-count"></span><button id="next" type="button">Next</button></div>
      </section>
      <aside class="inspector" id="inspector" aria-label="Record evidence"></aside>
    </div>
    <noscript>This offline viewer needs JavaScript to filter records and inspect evidence.</noscript>
  </main>
  <script id="survey-data" type="application/json">${json}</script>
  <script>(${browser.toString()})();</script>
</body>
</html>`;
}
