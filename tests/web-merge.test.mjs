import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {test} from 'node:test';
import {mergePortraits, prepareBackup, relinkResult, resultFingerprints} from '../web/client/merge.mjs';

const portrait = (id, name = 'portrait.png', point_sha = 'same-points') => ({id, name, sha: 'same-photo', point_sha});

test('reuse identical portraits and keep distinct sources and conflicting landmarks', () => {
  const a = portrait('a');
  const b = portrait('b');
  const c = portrait('a', b.name, 'different-points');
  const first = mergePortraits([a], [b], () => assert.fail('unexpected new ID'));
  assert.deepEqual(first.added, []);
  assert.equal(first.links.get('b'), a);
  const {added, links} = mergePortraits([a], [b, c], () => 'c');
  assert.deepEqual(added, [{...c, id: 'c', name: 'portrait.png (2)'}]);
  const result = {recipe_json: 'original', recipe: {sources: [c, b]}};
  assert.deepEqual(relinkResult(result, links), {recipe: {sources: [added[0], a]}});
});

test('repair name conflicts in a legacy export without changing local portraits', () => {
  const a = portrait('a');
  const b = portrait('b');
  const result = {recipe_json: 'original', recipe: {sources: [a, b]}};
  const backup = prepareBackup([a, b], [result]);
  assert.equal(backup.portraits[1].name, 'portrait.png (2)');
  assert.deepEqual(backup.results[0].recipe.sources, backup.portraits);
  assert.equal(backup.results[0].recipe_json, undefined);
  assert.equal(b.name, a.name);
});

test('a round-trip rename preserves result identity, but different PNG bytes do not', async () => {
  const a = portrait('a');
  const b = portrait('b', 'b.png');
  const source = {id: 'original', png: new Blob(['red']), recipe: {sources: [a, b]}};
  const renamed = {...source, id: 'renamed', recipe: {sources: [{...a, id: 'c', name: 'other.png'}, b]}};
  const different = {...renamed, id: 'different', png: new Blob(['tan'])};
  const fingerprint = bytes => createHash('sha256').update(new Uint8Array(bytes)).digest('hex');
  const {imported, local} = await resultFingerprints([source], [renamed, different], fingerprint);
  assert.equal(imported.get('original'), local.get('renamed'));
  assert.notEqual(imported.get('original'), local.get('different'));
});
