const uncomment = xml => xml.replace(/<!--[\s\S]*?-->/g, '');
const fields = (xml, tag) => [...xml.matchAll(new RegExp(`<${tag}>([^<]+)</${tag}>`, 'g'))].map(([, text]) => text.trim());
const blocks = (xml, tag) => [...xml.matchAll(new RegExp(`<${tag}\\s+id="([\\w-]+)"[^>]*>([\\s\\S]*?)</${tag}>`, 'g'))];
const pair = (a, b) => [a, b].sort().join('/');

export function parseRoutePairs(lua) {
  const routes = /^routes = \{([\s\S]*?)^\}/m.exec(lua)?.[1];
  if (!routes) throw Error('Missing stock route pair table');
  const byRoute = new Map();
  let from;
  for (const line of routes.split(/\r?\n/)) {
    const group = /^\s*\["(\w+)"\]\s*=\s*\{\s*$/.exec(line);
    if (group) from = group[1];
    const edge = /^\s*\["(\w+)"\]\s*=\s*\{([^}]*)\}/.exec(line);
    if (edge && from) for (const [, id] of edge[2].matchAll(/"(\w+)"/g)) {
      if (byRoute.has(id)) throw Error(`Duplicate stock route association ${id}`);
      byRoute.set(id, pair(from, edge[1]));
    }
  }
  return byRoute;
}

function purchasePhrases(routes, dialogue, prices) {
  const [, , root] = blocks(uncomment(dialogue), 'dialog').find(([, id]) => id === 'buy_route') ?? [];
  if (!root) throw Error('Missing stock buy_route dialogue');
  const topCondition = fields(root.split('<phrase_list>', 1)[0], 'precondition');
  const result = new Map();
  for (const [, phrase, body] of blocks(root, 'phrase')) {
    const [precondition] = fields(body, 'precondition');
    const [action] = fields(body, 'action');
    const name = /^txr_routes\.check_route_and_money_(\w+)$/.exec(precondition)?.[1];
    if (!name || action !== `txr_routes.open_route_and_money_${name}`) continue;
    const guard = new RegExp(`^function check_route_and_money_${name}[^\\n]*\\n\\s*return is_map_discovered\\("(\\w+)","(\\w+)"\\) and \\(not is_route_discovered\\("\\1","\\2"\\)\\) and have_money\\((money_\\d+)\\)`, 'm').exec(routes);
    const effect = new RegExp(`^function open_route_and_money_${name}[^\\n]*\\n\\s*open_route\\("(\\w+)","(\\w+)"\\)\\s*take_money\\(first_speaker, second_speaker, (money_\\d+)\\)`, 'm').exec(routes);
    if (!guard || !effect || guard[1] !== effect[1] || guard[2] !== effect[2] || guard[3] !== effect[3]) continue;
    const price = new RegExp(`^${guard[3]}\\s*=\\s*(\\d+)`, 'm').exec(prices)?.[1];
    if (!price) continue;
    result.set(pair(guard[1], guard[2]), { file: 'gameplay/dialogs.xml', dialogue: 'buy_route', phrase, topCondition, precondition, action,
      pair: [guard[1], guard[2]], price: Number(price), priceKey: guard[3] });
  }
  return result;
}

function conditions(body) {
  return { preconditions: fields(body, 'precondition'), requiredInfo: fields(body, 'has_info'),
    forbiddenInfo: fields(body, 'dont_has_info') };
}

function storyPhrases(lua, xml) {
  const targetPairs = new Map(), result = new Map();
  for (const [, name, body] of lua.matchAll(/^function (unlock_routes_\w+)[^\n]*\n([\s\S]*?)^end\r?$/gm)) {
    targetPairs.set(`dialogs_lostzone.${name}`, [...body.matchAll(/txr_routes\.open_route\("(\w+)","(\w+)"/g)]
      .map(([, from, to]) => pair(from, to)));
  }
  for (const [, dialogue, body] of blocks(uncomment(xml), 'dialog')) {
    const entry = conditions(body.split('<phrase_list>', 1)[0]);
    const phrases = blocks(body, 'phrase').map(([, id, phrase]) => ({ id, ...conditions(phrase),
      next: fields(phrase, 'next'), actions: fields(phrase, 'action'), grants: fields(phrase, 'give_info') }));
    for (const phrase of phrases) for (const action of phrase.actions) {
      const pairs = targetPairs.get(action);
      if (!pairs) continue;
      // Keep the graph leading to the action. A branch's conditions remain on
      // that branch, so alternative predecessors are not treated as a conjunction.
      const prior = new Set([phrase.id]);
      for (let size = 0; size !== prior.size;) {
        size = prior.size;
        for (const node of phrases) if (node.next.some(id => prior.has(id))) prior.add(node.id);
      }
      const evidence = { file: 'gameplay/dialogs_lostzone_hb.xml', dialogue, entry, phrase: phrase.id, action,
        path: phrases.filter(node => prior.has(node.id)) };
      for (const key of pairs) result.set(key, [...result.get(key) ?? [], evidence]);
    }
  }
  return result;
}

export function readPortalDialogues({ routes, dialogue, prices, story, storyDialogue, profiles }) {
  const sellers = Object.fromEntries(Object.entries(profiles).map(([map, xml]) => [map,
    blocks(uncomment(xml), 'specific_character').filter(([, , body]) => fields(body, 'actor_dialog').includes('buy_route'))
      .map(([, profile]) => profile)]));
  return { purchases: purchasePhrases(routes, dialogue, prices), stories: storyPhrases(story, storyDialogue), sellers };
}
