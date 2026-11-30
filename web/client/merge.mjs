const contentKey = ({sha, point_sha}) => `${sha}:${point_sha}`;

function reserveName(portrait, names) {
  const {name, sha} = portrait;
  let unique = name;
  for (let suffix = 2; names.has(`${sha}:${unique}`); suffix++) {
    const ending = ` (${suffix})`;
    unique = Array.from(name).slice(0, 255 - ending.length).join('') + ending;
  }
  names.add(`${sha}:${unique}`);
  return unique;
}

export function mergePortraits(local, incoming, newId) {
  const ids = new Set(local.map(p => p.id));
  const names = new Set(local.map(p => `${p.sha}:${p.name}`));
  const candidates = new Map();
  for (const p of local) {
    const key = contentKey(p);
    if (!candidates.has(key)) candidates.set(key, []);
    candidates.get(key).push(p);
  }
  const added = [], links = new Map(), used = new Set();
  const reserved = new Map(incoming.map(p => [p.id, contentKey(p)]));
  for (const p of [...incoming].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))) {
    const available = (candidates.get(contentKey(p)) ?? [])
      .filter(other => !used.has(other.id) && (other.id === p.id || reserved.get(other.id) !== contentKey(p)));
    const match = available.find(other => other.id === p.id)
      ?? available.find(other => other.name === p.name) ?? available[0];
    if (match) {
      links.set(p.id, match);
      used.add(match.id);
    } else {
      let id = p.id;
      if (ids.has(id)) do { id = newId(); } while (ids.has(id) || reserved.has(id));
      const portrait = {...p, id, name: reserveName(p, names)};
      ids.add(id);
      links.set(p.id, portrait);
      added.push(portrait);
    }
  }
  return {added, links};
}

export function relinkResult(result, links) {
  if (!result.recipe.sources) return result;
  const sources = result.recipe.sources.map(source => {
    const {id, name} = links.get(source.id) ?? source;
    return {...source, id, name};
  });
  if (sources.every(({id, name}, i) => id === result.recipe.sources[i].id && name === result.recipe.sources[i].name)) return result;
  const {recipe_json, ...item} = result;
  return {...item, recipe: {...item.recipe, sources}};
}

// Old Web libraries can already contain name conflicts. Repair the export copy only.
export function prepareBackup(portraits, results) {
  const names = new Set();
  const renamed = portraits.map(p => ({...p, name: reserveName(p, names)}));
  const links = new Map(renamed.map(p => [p.id, p]));
  return {portraits: renamed, results: results.map(r => relinkResult(r, links))};
}

function recipeKey({recipe, png}) {
  const sources = recipe.sources?.map(source => {
    if (typeof source.sha !== 'string' || typeof source.point_sha !== 'string') return source;
    const {id, name, ...content} = source;
    return content;
  });
  return JSON.stringify([png.size, sources ? {...recipe, sources} : recipe], (_, item) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
}

export async function resultFingerprints(incoming, existing, digest) {
  const key = async (result, recipe) => JSON.stringify([recipe, await digest(await result.png.arrayBuffer())]);
  const wanted = new Set();
  const imported = new Map();
  const local = new Map();
  for (const r of incoming) {
    const recipe = recipeKey(r);
    wanted.add(recipe);
    imported.set(r.id, await key(r, recipe));
  }
  for (const r of existing) {
    const recipe = recipeKey(r);
    if (wanted.has(recipe)) local.set(r.id, await key(r, recipe));
  }
  return {imported, local};
}
