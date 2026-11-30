importScripts('/vendor/sql.js/sql-wasm.js');

const ready = initSqlJs({locateFile: name => `/vendor/sql.js/${name}`});
const invalid = () => new Error('Ce fichier n’est pas une sauvegarde SQLite Chrysalide valide.');

function rows(db, sql) {
  const statement = db.prepare(sql);
  try {
    const output = [];
    while (statement.step()) output.push(statement.getAsObject());
    return output;
  } finally { statement.free(); }
}

function readBackup(db) {
  db.run('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON');
  const tables = rows(db, "SELECT name FROM pragma_table_list WHERE schema='main' AND type='table'");
  if (!['portrait', 'result'].every(name => tables.some(t => t.name === name))) throw invalid();
  const portraits = rows(db, 'SELECT id,name,created,sha,point_sha,points AS points_json,width,height,mime,original,display FROM portrait')
    .map(({mime, original, display, ...p}) => {
      if (!(original instanceof Uint8Array) || !(display instanceof Uint8Array)) throw invalid();
      return {...p, points: JSON.parse(p.points_json), original: new Blob([original], {type: mime}), display: new Blob([display], {type: 'image/png'})};
    });
  const results = rows(db, 'SELECT id,created,recipe AS recipe_json,png FROM result').map(({png, ...r}) => {
    if (!(png instanceof Uint8Array)) throw invalid();
    return {...r, recipe: JSON.parse(r.recipe_json), png: new Blob([png], {type: 'image/png'})};
  });
  return {portraits, results};
}

async function writeBackup(db, {portraits, results}) {
  // Same two interchange tables as the Desktop; local numbering is not shared.
  db.run(`CREATE TABLE portrait (id TEXT PRIMARY KEY, name TEXT NOT NULL, created TEXT NOT NULL,
    sha TEXT NOT NULL, point_sha TEXT NOT NULL, points TEXT NOT NULL, width INTEGER NOT NULL,
    height INTEGER NOT NULL, mime TEXT NOT NULL, original BLOB NOT NULL, display BLOB NOT NULL, UNIQUE(name,sha));
    CREATE TABLE result (id TEXT PRIMARY KEY, created TEXT NOT NULL, recipe TEXT NOT NULL, png BLOB NOT NULL);
    BEGIN`);
  for (const p of portraits) {
    db.run('INSERT INTO portrait VALUES (?,?,?,?,?,?,?,?,?,?,?)', [p.id, p.name, p.created, p.sha,
      p.point_sha, p.points_json ?? JSON.stringify(p.points), p.width, p.height, p.original.type,
      new Uint8Array(await p.original.arrayBuffer()), new Uint8Array(await p.display.arrayBuffer())]);
  }
  for (const r of results) {
    db.run('INSERT INTO result VALUES (?,?,?,?)', [r.id, r.created, r.recipe_json ?? JSON.stringify(r.recipe),
      new Uint8Array(await r.png.arrayBuffer())]);
  }
  db.run('COMMIT');
  return new Blob([db.export()], {type: 'application/vnd.sqlite3'});
}

self.onmessage = async ({data}) => {
  let db;
  try {
    const SQL = await ready;
    db = new SQL.Database(data.file ? new Uint8Array(await data.file.arrayBuffer()) : undefined);
    self.postMessage({value: data.file ? readBackup(db) : await writeBackup(db, data)});
  } catch (error) {
    self.postMessage({error: data.file ? invalid().message : `Impossible d’exporter la bibliothèque : ${error.message}`});
  } finally { db?.close(); }
};
