let connection;

function open() {
  return connection ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('chrysalide', 1);
    request.onupgradeneeded = () => {
      for (const name of ['portraits', 'results', 'settings']) request.result.createObjectStore(name);
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => { db.close(); connection = undefined; };
      resolve(db);
    };
    request.onerror = () => { connection = undefined; reject(request.error); };
  });
}

export const read = request => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

export async function withStores(names, mode, action) {
  const db = await open();
  const tx = db.transaction(names, mode);
  const done = new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error ?? new Error('Opération annulée.'));
  });
  try {
    const [result] = await Promise.all([Promise.resolve().then(() => action(...names.map(name => tx.objectStore(name)))), done]);
    return result;
  } catch (error) {
    try { tx.abort(); } catch { /* Already finished. */ }
    throw error;
  }
}
