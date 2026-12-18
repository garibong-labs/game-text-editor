import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { catalogStore } from '../src/server.mjs';
import { problem, missingGlyphs } from '../src/validation.mjs';

test('reject blank, malformed, missing and duplicate variables but allow reordered parameters', () => {
  for (const text of ['', ' ', 'abc', '{x}{x}', '{x}{}', '{x}{', '{{x}}', '{xx}']) assert.ok(problem(text, '{x}'));
  assert.equal(problem('{y} / {x}', '{x}/{y}'), '');
  assert.equal(missingGlyphs('가 나A🙃', { primary: '가', fallback: '나A' }), '나🙃');
});

test('saving rejects unknown keys, stale revisions, invalid copy and failed font generation without overwriting files', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'editor-test-'));
  try {
    const file = path.join(root, 'ko.json');
    const original = JSON.stringify({ a: 'a{x}', b: 'b' });
    await writeFile(file, original);
    const store = catalogStore({ file, reference: file, fonts: async () => ({ primary: 'ab{x}', fallback: '' }),
      prepare: async () => { throw Error('font generation failed'); } });
    const { revision } = await store.read();
    const save = (changes) => store.save({revision, changes});
    for (const changes of [{a:'a'}, {c:'a'}, {b:' '}, {b:'나'}]) await assert.rejects(save(changes));
    assert.equal(await readFile(file, 'utf8'), original);
    await save({a:'b{x}'});
    await assert.rejects(save({a:'a{x}'}), /외부/);
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { a: 'b{x}', b: 'b' });
  } finally { await rm(root, { recursive: true, force: true }); }
});
