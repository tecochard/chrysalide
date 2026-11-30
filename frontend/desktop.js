'use strict';

(() => {
  const invoke = window.__TAURI__.core.invoke;
  const workerUrl = new URL('/detector.mjs', location.href);
  let detector;

  async function detect(png) {
    const bitmap = await createImageBitmap(new Blob([png], {type: 'image/png'}));
    try {
      return await (detector ??= import(workerUrl.href)).then(module => module.landmarks(bitmap));
    } finally {
      bitmap.close();
    }
  }

  async function transfer(scope, importing, id = null) {
    const report = await invoke('transfer_library', {scope, import: importing, id})
      .catch(error => { throw new Error(error.message || String(error)); });
    if (!report) return '';
    if (!importing) return {library: 'Bibliothèque exportée.', collection: 'Collection exportée.', butterfly: 'Papillon exporté.'}[scope];
    return finishLibraryImport(report);
  }

  window.chrysalideDesktop = {
    transfer,
    mediaUrl(path) {
      return /^\/api\/(?:portraits\/[0-9a-f]{32}\/display|history\/[0-9a-f]{32}\.png)$/.test(path)
        ? `chrysalide-media://localhost${path}` : path;
    },
    async request(path, options = {}) {
      const method = options.method ?? 'GET';
      if (method === 'POST' && path === '/api/portraits') {
        if (options.body.size > 24 * 1024 * 1024) throw new Error('Fichier trop volumineux (24 Mio maximum).');
        const original = new Uint8Array(await options.body.arrayBuffer());
        const points = await detect(await invoke('prepare_portrait', original));
        const name = decodeURIComponent(options.headers['X-Filename']);
        const metadata = new TextEncoder().encode(JSON.stringify({name, points}) + '\n');
        const payload = new Uint8Array(metadata.length + original.length);
        payload.set(metadata);
        payload.set(original, metadata.length);
        return Response.json(await invoke('add_portrait', payload));
      }
      const body = new Uint8Array(await invoke('workshop', {method, path, data: options.body ? JSON.parse(options.body) : null}));
      const offset = body.indexOf(10);
      if (offset < 0) throw new Error('Réponse locale invalide.');
      const {mime, size} = JSON.parse(new TextDecoder().decode(body.subarray(0, offset)));
      const headers = {'Content-Type': mime};
      if (size) headers['X-Image-Size'] = size;
      return new Response(body.subarray(offset + 1), {headers});
    },
    download(path) { return invoke('download_media', {path}); },
    exportButterfly(id) { return transfer('butterfly', false, id); },
  };

  window.addEventListener('DOMContentLoaded', () => {
    window.__TAURI__.app.getVersion().then(version => {
      const label = $('app-version');
      label.textContent = `Version ${version}`;
      label.hidden = false;
    }).catch(error => console.error('Version indisponible', error));
    $('github-project').addEventListener('click', event => {
      event.preventDefault();
      invoke('open_project_repository').catch(error => {
        status(`Impossible d’ouvrir GitHub : ${error.message || String(error)}`, 6000, true);
      });
    });
    const {listen} = window.__TAURI__.event;
    Promise.all([
      listen('photo-drag-hover', ({payload}) => {
        hideDropHint();
        $('library-drop-hint').hidden = !payload || busy || $('bibliotheque').hidden;
      }),
      listen('photos-dropped', ({payload}) => {
        hideDropHint();
        if (busy || $('bibliotheque').hidden) return;
        if (!payload.length) {
          status('Aucun fichier local reçu.', 5000, true);
          return;
        }
        importPortraits(payload.map(({id, name}) => ({name, arrayBuffer: () => invoke('read_dropped_photo', {id})})));
      }),
    ]).catch(error => console.error('Glisser-déposer indisponible', error));

  });
})();
