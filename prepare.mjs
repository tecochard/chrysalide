import {createHash} from 'node:crypto';
import {cp, mkdir, readFile, writeFile, readdir, rm} from 'node:fs/promises';

const file = path => new URL(path, import.meta.url);
if (process.argv.includes('--clean-web')) {
  await rm(file('dist-web/'), {recursive: true, force: true});
  process.exit(0);
}
const web = process.argv.includes('--web');
const output = path => file(`${web ? 'dist-web' : 'dist'}/${path}`);
const modelUrl = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';
const modelHash = '64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff';
const modelCache = file('.cache/face_landmarker.task');
const matches = bytes => createHash('sha256').update(bytes).digest('hex') === modelHash;
let model = await readFile(modelCache).catch(error => {
  if (error.code !== 'ENOENT') throw error;
  return null;
});
if (!model || !matches(model)) {
  const response = await fetch(modelUrl, {signal: AbortSignal.timeout(60_000)});
  if (!response.ok) throw new Error(`MediaPipe : téléchargement impossible (${response.status}).`);
  model = Buffer.from(await response.arrayBuffer());
  if (!matches(model)) throw new Error('MediaPipe : empreinte SHA-256 inattendue.');
  await mkdir(file('.cache/'), {recursive: true});
  await writeFile(modelCache, model);
}
await mkdir(output(''), {recursive: true});
await cp(file('static/'), output(''), {recursive: true});
await cp(file('frontend/detector.mjs'), output('detector.mjs'));
await cp(file('icons/icon.png'), output('credits/chrysalide.png'));
await mkdir(output('vendor/'), {recursive: true});
const vendor = 'node_modules/@mediapipe/tasks-vision/';
for (const name of ['vision_bundle.mjs', 'wasm']) {
  await cp(file(vendor + name), output('vendor/' + name), {recursive: true});
}
await writeFile(output('face_landmarker.task'), model);
const index = output('index.html');
const html = await readFile(index, 'utf8');
if (web) {
  await cp(file('web/client/'), output(''), {recursive: true});
  await cp(file('licenses/'), output('licenses/'), {recursive: true});
  await mkdir(output('vendor/sql.js/'), {recursive: true});
  for (const name of ['dist/sql-wasm.js', 'dist/sql-wasm.wasm', 'LICENSE']) {
    await cp(file(`node_modules/sql.js/${name}`), output(`vendor/sql.js/${name.split('/').at(-1)}`));
  }
  const {version} = JSON.parse(await readFile(file('tauri.conf.json'), 'utf8'));
  await writeFile(index, html.replace('  <script src="/app.js" defer>',
    '  <link rel="manifest" href="/manifest.webmanifest">\n  <link rel="icon" type="image/png" href="/credits/chrysalide.png">\n  <meta name="theme-color" content="#f5f0e4">\n  <script type="module" src="/web.mjs"></script>')
    .replace('<p id="app-version" class="hint" hidden></p>', `<p id="app-version" class="hint">Version ${version}</p>`));
  const list = async (dir = '') => (await Promise.all((await readdir(output(dir), {withFileTypes: true})).map(entry =>
    entry.isDirectory() ? list(`${dir}${entry.name}/`) : `${dir}${entry.name}`))).flat();
  const files = (await list()).filter(path => path !== 'sw.js').sort();
  const hash = createHash('sha256');
  for (const path of files) hash.update(path).update(await readFile(output(path)));
  const worker = await readFile(file('web/sw.js'), 'utf8');
  hash.update(worker);
  await writeFile(output('sw.js'), `const CACHE = 'chrysalide-${hash.digest('hex').slice(0, 16)}';\nconst ASSETS = ${JSON.stringify(files.map(path => `/${path}`))};\n${worker}`);
} else {
  await cp(file('frontend/desktop.js'), output('desktop.js'));
  await writeFile(index, html.replace('  <script src="/app.js" defer>', '  <script src="/desktop.js" defer></script>\n  <script src="/app.js" defer>'));
}
