import {withStores, read} from './db.mjs';
import {mergePortraits, prepareBackup, relinkResult, resultFingerprints} from './merge.mjs';

const id = () => crypto.randomUUID().replaceAll('-', '');
const digest = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), b => b.toString(16).padStart(2, '0')).join('');
const encoder = new TextEncoder();
const sorted = items => items.sort((a, b) => b.created.localeCompare(a.created));
const portraitMeta = ({original, display, points, points_json, ...meta}) => meta;
const resultMeta = ({png, recipe_json, ...meta}) => meta;
const keyPattern = /^[a-f0-9]{32}$/;
const hashPattern = /^[a-f0-9]{64}$/;
const png = bytes => new Blob([bytes], {type: 'image/png'});
const list = name => withStores([name], 'readonly', store => read(store.getAll()));
const find = (name, key) => withStores([name], 'readonly', store => read(store.get(key)));

let worker;
let sequence = 0;
const pending = new Map();
function engine(action, ...args) {
  if (!worker) {
    worker = new Worker('/engine-worker.mjs', {type: 'module'});
    worker.onmessage = ({data: {id, bytes, error}}) => {
      const call = pending.get(id);
      pending.delete(id);
      if (error) call?.reject(new Error(error));
      else call?.resolve(bytes);
    };
    worker.onerror = () => {
      for (const call of pending.values()) call.reject(new Error('Moteur de morphing indisponible.'));
      pending.clear();
      worker.terminate();
      worker = undefined;
    };
  }
  const request = ++sequence;
  return new Promise((resolve, reject) => {
    pending.set(request, {resolve, reject});
    worker.postMessage({id: request, action, args});
  });
}

function unpack(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {width: view.getUint32(0, true), height: view.getUint32(4, true), blob: png(bytes.subarray(8))};
}

async function addPortrait(file, headers) {
  if (file.size > 24 * 1024 * 1024) throw new Error('Fichier trop volumineux (24 Mio maximum).');
  const raw = new Uint8Array(await file.arrayBuffer());
  const name = decodeURIComponent(new Headers(headers).get('X-Filename') ?? 'portrait').split(/[\\/]/).at(-1).trim().slice(0, 255) || 'portrait';
  const sha = await digest(raw);
  const existing = (await list('portraits')).find(p => p.sha === sha && p.name === name);
  if (existing) return portraitMeta(existing);
  const {width, height, blob: display} = unpack(await engine('prepare', raw));
  const bitmap = await createImageBitmap(display);
  let points;
  try { points = await (await import('/detector.mjs')).landmarks(bitmap); }
  finally { bitmap.close(); }
  const point_sha = await digest(encoder.encode(JSON.stringify(points)));
  const original = new Blob([raw], {type: raw[0] === 0xff ? 'image/jpeg' : 'image/png'});
  const portrait = {id: id(), name, width, height, sha, point_sha, points, original, display, created: new Date().toISOString()};
  const saved = await withStores(['portraits'], 'readwrite', async store => {
    const duplicate = (await read(store.getAll())).find(p => p.sha === sha && p.name === name);
    if (duplicate) return duplicate;
    await read(store.add(portrait, portrait.id));
    return portrait;
  });
  return portraitMeta(saved);
}

async function compose(data) {
  if (!['face', 'full'].includes(data.frame) || !['max', 'mean'].includes(data.alpha) || !Array.isArray(data.sources) || data.sources.length < 2 || new Set(data.sources.map(p => p.id)).size !== data.sources.length) throw new Error('Recette invalide.');
  const portraits = await withStores(['portraits'], 'readonly', store => Promise.all(data.sources.map(s => read(store.get(s.id)))));
  const total = data.sources.reduce((sum, p) => sum + p.raw_weight, 0);
  const inputs = portraits.map((portrait, i) => {
    const source = data.sources[i];
    if (!portrait || (source.sha && source.sha !== portrait.sha) || (source.point_sha && source.point_sha !== portrait.point_sha)) throw new Error('Une chenille de la recette est introuvable.');
    const {points, width, height} = portrait;
    return {points, width, height, weight: source.raw_weight};
  });
  const images = await Promise.all(portraits.map(async p => new Uint8Array(await p.original.arrayBuffer())));
  const {blob, width, height} = unpack(await engine('render', JSON.stringify(inputs), images, data.frame === 'face', data.alpha === 'max'));
  const sources = portraits.map(({id, name, sha, point_sha}, i) => ({id, name, sha, point_sha, raw_weight: inputs[i].weight, weight: inputs[i].weight / total}));
  const name = typeof data.name === 'string' ? data.name.trim().slice(0, 80) : '';
  return {png: blob, recipe: {engine: 'chrysalide-rust-1', frame: data.frame, alpha: data.alpha, width, height, sources, ...(name && {name})}};
}

async function saveResult(result) {
  return withStores(['portraits', 'results', 'settings'], 'readwrite', async (portraits, results, settings) => {
    const sources = await Promise.all(result.recipe.sources.map(p => read(portraits.getKey(p.id))));
    if (sources.some(key => !key)) throw new Error('Une chenille a été supprimée pendant le calcul.');
    const number = (await read(settings.get('number')) ?? 0) + 1;
    const item = {...result, id: id(), number, created: new Date().toISOString()};
    await Promise.all([read(settings.put(number, 'number')), read(results.add(item, item.id))]);
    return resultMeta(item);
  });
}

async function request(path, options = {}) {
  const method = options.method ?? 'GET';
  if (method === 'GET' && path === '/api/portraits') return Response.json(sorted(await list('portraits')).map(portraitMeta));
  if (method === 'GET' && path === '/api/history') return Response.json(sorted(await list('results')).map(resultMeta));
  if (method === 'POST' && path === '/api/portraits') {
    const portrait = await addPortrait(options.body, options.headers);
    navigator.storage?.persist?.().catch(() => {});
    return Response.json(portrait);
  }
  if (method === 'POST' && ['/api/preview', '/api/history'].includes(path)) {
    const result = await compose(JSON.parse(options.body));
    if (path === '/api/history') return Response.json(await saveResult(result));
    return new Response(result.png, {headers: {'X-Image-Size': `${result.recipe.width}x${result.recipe.height}`}});
  }
  const p = /^\/api\/portraits\/([a-f0-9]{32})(?:\/(points|display|original))?$/.exec(path);
  const r = /^\/api\/history\/([a-f0-9]{32})(\.png)?$/.exec(path);
  if (p && p[2] && method === 'GET') {
    const portrait = await find('portraits', p[1]);
    if (!portrait) throw new Error('Chenille introuvable.');
    return p[2] === 'points' ? Response.json(portrait.points) : new Response(portrait[p[2]]);
  }
  if (r?.[2] && method === 'GET') {
    const item = await find('results', r[1]);
    if (!item) throw new Error('Papillon introuvable.');
    return new Response(item.png);
  }
  if (r && !r[2] && method === 'DELETE') {
    await withStores(['results'], 'readwrite', store => read(store.delete(r[1])));
    return Response.json(null);
  }
  if (p && !p[2] && ['GET', 'DELETE'].includes(method)) {
    const removing = method === 'DELETE';
    const butterflies = await withStores(['portraits', 'results'], removing ? 'readwrite' : 'readonly', async (portraits, results) => {
      const linked = (await read(results.getAll())).filter(item => item.recipe.sources?.some(s => s.id === p[1]));
      if (removing) {
        if (JSON.parse(options.body).butterflies !== linked.length) throw new Error('La collection a changé. Réessaie.');
        await Promise.all([read(portraits.delete(p[1])), ...linked.map(item => read(results.delete(item.id)))]);
      }
      return linked.length;
    });
    return Response.json({butterflies});
  }
  throw new Error('Action indisponible dans la version web.');
}

function save(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = Object.assign(document.createElement('a'), {href: url, download: name});
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

const maxBackupBytes = 256 * 1024 * 1024;
const invalidBackup = () => new Error('Sauvegarde Chrysalide invalide ou incompatible.');

function sqliteBackup(data) {
  return new Promise((resolve, reject) => {
    const worker = new Worker('/backup-worker.js');
    const finish = (callback, value) => { worker.terminate(); callback(value); };
    worker.onmessage = ({data: {value, error}}) => error
      ? finish(reject, new Error(error)) : finish(resolve, value);
    worker.onerror = () => finish(reject, new Error('Le moteur SQLite n’a pas pu lire ou écrire la sauvegarde.'));
    try { worker.postMessage(data); }
    catch (error) { finish(reject, error); }
  });
}

function validItem(item) {
  return typeof item?.id === 'string' && keyPattern.test(item.id) && typeof item.created === 'string' && Number.isFinite(Date.parse(item.created));
}

async function verifyImage(blob, type) {
  if (!(blob instanceof Blob) || !blob.size || blob.size > 24 * 1024 * 1024) throw invalidBackup();
  const signature = new Uint8Array(await blob.slice(0, 8).arrayBuffer());
  const expected = type === 'image/jpeg' ? [255, 216, 255] : [137, 80, 78, 71, 13, 10, 26, 10];
  if (!expected.every((value, index) => signature[index] === value)) throw invalidBackup();
}

async function restore(file, scope = 'library') {
  if (file.size > maxBackupBytes) throw new Error('Sauvegarde trop volumineuse pour le Web (256 Mio maximum).');
  const magic = await file.slice(0, 16).text();
  if (magic !== 'SQLite format 3\0') throw invalidBackup();
  const {portraits, results} = await sqliteBackup({file});
  if (scope === 'butterfly' && results.length !== 1) throw new Error('Ce fichier doit contenir un seul papillon.');
  if (scope !== 'library' && !results.length) throw new Error('Ce fichier ne contient aucun papillon.');
  const sourceById = new Map();
  for (const p of portraits) {
    if (!validItem(p) || sourceById.has(p.id) || typeof p.name !== 'string' || !p.name || Array.from(p.name).length > 255 || !hashPattern.test(p.sha) || !hashPattern.test(p.point_sha) || ![p.width, p.height].every(n => Number.isInteger(n) && n > 0) || p.width * p.height > 32_000_000 || !['image/png', 'image/jpeg'].includes(p.original.type) || !Array.isArray(p.points) || p.points.length !== 478 || !p.points.every(point => Array.isArray(point) && point.length === 2 && point.every(x => Number.isFinite(x) && Math.abs(x) <= 10))) throw invalidBackup();
    if (typeof p.points_json !== 'string' || p.points_json.length > 65536 || await digest(encoder.encode(p.points_json)) !== p.point_sha) throw invalidBackup();
    await verifyImage(p.original, p.original.type);
    await verifyImage(p.display, 'image/png');
    if (await digest(await p.original.arrayBuffer()) !== p.sha) throw invalidBackup();
    sourceById.set(p.id, p);
  }
  const used = new Set(), resultIds = new Set();
  for (const r of results) {
    if (!validItem(r) || resultIds.has(r.id) || !r.recipe || typeof r.recipe !== 'object' || Array.isArray(r.recipe)) throw invalidBackup();
    resultIds.add(r.id);
    const sources = r.recipe.sources;
    if (sources === undefined && scope !== 'butterfly' && r.recipe.engine !== 'chrysalide-rust-1') {
      await verifyImage(r.png, 'image/png');
      continue;
    }
    if (!Array.isArray(sources) || sources.length < 2 || new Set(sources.map(s => s?.id)).size !== sources.length) throw invalidBackup();
    for (const source of sources) {
      const portrait = sourceById.get(source?.id);
      if (!portrait || source.sha !== portrait.sha || source.point_sha !== portrait.point_sha || ![source.weight, source.raw_weight].every(w => Number.isFinite(w) && w >= 0 && w <= 1)) throw invalidBackup();
      used.add(source.id);
    }
    await verifyImage(r.png, 'image/png');
  }
  // Blob reads cannot keep an IndexedDB transaction alive. The numbering counter
  // detects additions between snapshots; current keys account for deletions.
  const [existingResults, lastNumber] = await withStores(['results', 'settings'], 'readonly', (rs, settings) =>
    Promise.all([read(rs.getAll()), read(settings.get('number'))]));
  const fingerprints = await resultFingerprints(results, existingResults, digest);
  return withStores(['portraits', 'results', 'settings'], 'readwrite', async (ps, rs, settings) => {
    let addedResults = 0;
    const [currentNumber, keys, library] = await Promise.all([read(settings.get('number')), read(rs.getAllKeys()), read(ps.getAll())]);
    if (currentNumber !== lastNumber) throw new Error('La bibliothèque a changé pendant l’import. Réessaie.');
    const ids = new Set(keys);
    const reserved = new Set(results.map(r => r.id));
    const known = new Set(keys.map(key => fingerprints.local.get(key)).filter(Boolean));
    const incoming = scope === 'library' ? portraits : portraits.filter(p => used.has(p.id));
    const {added, links} = mergePortraits(library, incoming, id);
    for (const p of added) await read(ps.add(p, p.id));
    let number = currentNumber ?? 0;
    for (const result of sorted(results).reverse()) {
      const fingerprint = fingerprints.imported.get(result.id);
      if (known.has(fingerprint)) continue;
      const r = relinkResult(result, links);
      let key = r.id;
      if (ids.has(key)) do { key = id(); } while (ids.has(key) || reserved.has(key));
      await read(rs.add({...r, id: key, number: ++number}, key));
      ids.add(key);
      known.add(fingerprint);
      addedResults++;
    }
    await read(settings.put(number, 'number'));
    return {portraits_added: added.length, portraits_reused: incoming.length - added.length, butterflies_added: addedResults, butterflies_skipped: results.length - addedResults};
  });
}

window.chrysalideWeb = {
  request: async (...args) => {
    try { return await request(...args); }
    catch (error) {
      if (error?.name === 'QuotaExceededError') throw new Error('Stockage du navigateur plein. Sauvegarde ta bibliothèque avant de libérer de l’espace.');
      throw error;
    }
  },
  async download(path, filename) { save(await (await request(path)).blob(), filename); return true; },
  async backup(scope = 'library', key) {
    let [portraits, results] = await withStores(['portraits', 'results'], 'readonly', (...stores) => Promise.all(stores.map(store => read(store.getAll()))));
    if (scope !== 'library') {
      if (scope === 'butterfly') results = results.filter(item => item.id === key);
      if (!results.length) throw new Error('Aucun papillon à exporter.');
      if (scope === 'butterfly' && !results[0].recipe.sources) throw new Error('Ce papillon n’a pas de recette à exporter.');
      const used = new Set(results.flatMap(r => (r.recipe.sources ?? []).map(source => source.id)));
      portraits = portraits.filter(p => used.has(p.id));
    }
    const bytes = portraits.reduce((sum, p) => sum + p.original.size + p.display.size, 0) + results.reduce((sum, r) => sum + r.png.size, 0);
    if (bytes > maxBackupBytes) throw new Error('Sauvegarde trop volumineuse pour le Web (256 Mio maximum).');
    const backup = await sqliteBackup(prepareBackup(portraits, results));
    if (backup.size > maxBackupBytes) throw new Error('Sauvegarde trop volumineuse pour le Web (256 Mio maximum).');
    const name = {library: 'chrysalide-sauvegarde.sqlite3', collection: 'chrysalide-collection.chrysalide', butterfly: `papillon-${key?.slice(0, 8)}.chrysalide`}[scope];
    save(backup, name);
  },
  restore,
  transfer,
  exportButterfly: key => transfer('butterfly', false, key),
};

function pickBackup() {
  return new Promise(resolve => {
    const input = Object.assign(document.createElement('input'), {type: 'file', accept: '.sqlite3,.sqlite,.db,.chrysalide', hidden: true});
    const finish = () => { resolve(input.files[0]); input.remove(); };
    input.addEventListener('change', finish, {once: true});
    input.addEventListener('cancel', finish, {once: true});
    document.body.append(input);
    input.click();
  });
}

async function transfer(scope, importing, key) {
  if (!importing) {
    await window.chrysalideWeb.backup(scope, key);
    return {library: 'Bibliothèque exportée.', collection: 'Collection exportée.', butterfly: 'Papillon exporté.'}[scope];
  }
  const file = await pickBackup();
  if (!file) return '';
  const report = await restore(file, scope);
  return window.chrysalideWeb.finishImport(report);
}

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(error => console.error('Mode hors ligne indisponible', error));
const repository = document.querySelector('#github-project');
repository.target = '_blank';
repository.rel = 'noopener noreferrer';
await import('/app.js');
