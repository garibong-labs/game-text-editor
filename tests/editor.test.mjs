import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtemp, writeFile, readFile, readdir, rm, symlink, readlink, stat, chmod } from 'node:fs/promises';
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

test('a competing edit during font staging aborts all replacements and removes temporary files', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'editor-conflict-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'ko.json');
  const font = path.join(root, 'font');
  const external = JSON.stringify({ a: 'a', b: 'external' });
  await writeFile(file, JSON.stringify({ a: 'a', b: 'b' }));
  await writeFile(font, 'old');
  // writeFile consumes the iterable only once the font temp file is open.
  async function* stagedFont() {
    await writeFile(file, external);
    yield 'new';
  }
  const store = catalogStore({ file, reference: file,
    fonts: () => ({ primary: 'ab', fallback: '' }),
    prepare: () => new Map([[font, stagedFont()]]),
  });
  const { revision } = await store.read();
  await assert.rejects(store.save({ revision, changes: { a: '가' } }), /외부/);
  assert.equal(await readFile(file, 'utf8'), external);
  assert.equal(await readFile(font, 'utf8'), 'old');
  assert.deepEqual((await readdir(root)).sort(), ['font', 'ko.json']);
});

test('a failed font metadata refresh still returns the committed revision for the next save', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'editor-refresh-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'ko.json');
  const font = path.join(root, 'font');
  await writeFile(file, '{"a":"a"}');
  await writeFile(font, 'a');
  let failRefresh = true;
  const store = catalogStore({ file, reference: file,
    fonts: async () => {
      const primary = await readFile(font, 'utf8');
      if (primary === 'a가' && failRefresh) throw Error('metadata unavailable');
      return { primary, fallback: '' };
    },
    prepare: () => new Map([[font, 'a가']]),
  });
  const { revision } = await store.read();
  const saved = await store.save({ revision, changes: { a: '가' } });
  assert.equal(saved.rebuilt, true);
  assert.ok(saved.warning);
  assert.deepEqual(saved.values, { a: '가' });
  assert.equal(saved.revision, createHash('sha256').update(await readFile(file)).digest('hex'));
  failRefresh = false;
  const next = await store.save({ revision: saved.revision, changes: { a: '가가' } });
  assert.equal(next.values.a, '가가');
  assert.equal(next.rebuilt, false);
});

test('saving through relative links updates the shared catalog and font without replacing either link', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'editor-links-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'ko.json');
  const font = path.join(root, 'font');
  const shared = path.join(root, 'shared.json');
  const sharedFont = path.join(root, 'shared-font');
  await writeFile(shared, '{"a":"a"}');
  await writeFile(sharedFont, 'a');
  await symlink('shared.json', file);
  await symlink('shared-font', font);
  const store = catalogStore({ file, reference: file,
    fonts: async () => ({ primary: await readFile(font, 'utf8'), fallback: '' }),
    prepare: () => new Map([[font, 'a가']]),
  });
  const { revision } = await store.read();
  const saved = await store.save({ revision, changes: { a: '가' } });
  assert.deepEqual(JSON.parse(await readFile(shared, 'utf8')), saved.values);
  assert.equal(await readFile(sharedFont, 'utf8'), 'a가');
  assert.equal(await readlink(file), 'shared.json');
  assert.equal(await readlink(font), 'shared-font');
});

test('each staged replacement retains its own file permissions', { skip: process.platform === 'win32' }, async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'editor-mode-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'ko.json');
  const font = path.join(root, 'font');
  await writeFile(file, '{"a":"a"}');
  await writeFile(font, 'a');
  await chmod(file, 0o600);
  await chmod(font, 0o660);
  const store = catalogStore({ file, reference: file,
    fonts: () => ({ primary: 'a', fallback: '' }),
    prepare: () => new Map([[font, 'a가']]),
  });
  const { revision } = await store.read();
  await store.save({ revision, changes: { a: '가' } });
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.equal((await stat(font)).mode & 0o777, 0o660);
});

test('abort a staged save if a link moves, even between catalogs with identical contents', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'editor-retarget-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'ko.json');
  const font = path.join(root, 'font');
  const original = '{"a":"a"}';
  for (const name of ['one', 'two']) await writeFile(path.join(root, name), original);
  await symlink('one', file);
  await writeFile(font, 'old');
  async function* stagedFont() {
    await rm(file);
    await symlink('two', file);
    yield 'new';
  }
  const store = catalogStore({ file, reference: file,
    fonts: () => ({ primary: 'a', fallback: '' }),
    prepare: () => new Map([[font, stagedFont()]]),
  });
  const { revision } = await store.read();
  await assert.rejects(store.save({ revision, changes: { a: '가' } }), /연결 대상/);
  assert.equal(await readlink(file), 'two');
  for (const name of ['one', 'two']) assert.equal(await readFile(path.join(root, name), 'utf8'), original);
  assert.equal(await readFile(font, 'utf8'), 'old');
  assert.deepEqual((await readdir(root)).sort(), ['font', 'ko.json', 'one', 'two']);
});

test('a later rename failure rolls back read-only replacements and removes staged files', { skip: process.platform === 'win32' }, async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'editor-rollback-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'ko.json');
  const font = path.join(root, 'font');
  const missing = path.join(root, 'missing');
  const last = path.join(root, 'last');
  const original = '{"title":"a"}';
  await writeFile(file, original, { mode: 0o444 });
  for (const path of [font, missing, last]) await writeFile(path, 'old');
  async function* removeStagedFont() {
    const staged = (await readdir(root)).find(name => name.startsWith('missing.') && name.endsWith('.tmp'));
    await rm(path.join(root, staged));
    yield 'new';
  }
  const store = catalogStore({ file, reference: file,
    fonts: () => ({ primary: 'a', fallback: '' }),
    prepare: () => new Map([[font, 'new'], [missing, 'new'], [last, removeStagedFont()]]),
  });
  const { revision } = await store.read();
  await assert.rejects(store.save({ revision, changes: { title: '가' } }), { code: 'ENOENT' });
  assert.equal(await readFile(file, 'utf8'), original);
  assert.equal((await stat(file)).mode & 0o777, 0o444);
  for (const path of [font, missing, last]) assert.equal(await readFile(path, 'utf8'), 'old');
  assert.deepEqual((await readdir(root)).sort(), ['font', 'ko.json', 'last', 'missing']);
});

test('font coverage checks only literal text across the catalog', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'editor-glyphs-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'ko.json');
  await writeFile(file, '{"title":"밤","progress":"별 {count}"}');
  const fonts = () => ({ primary: '밤별0123456789', fallback: '' });
  assert.equal(missingGlyphs('별 {count}빛', fonts()), '빛');
  const store = catalogStore({ file, reference: file, fonts, prepare: () => assert.fail('unnecessary font rebuild') });
  const { revision } = await store.read();
  const saved = await store.save({ revision, changes: { title: '밤밤' } });
  assert.equal(saved.rebuilt, false);
});

test('a save must fill unchanged blank entries before writing the catalog', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'editor-empty-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'ko.json');
  const original = JSON.stringify({ title: 'Title', intro: '', start: '  ' });
  await writeFile(file, original);
  const store = catalogStore({ file, reference: file });
  const { revision } = await store.read();
  await assert.rejects(store.save({ revision, changes: { title: 'Edited' } }), /intro/);
  await assert.rejects(store.save({ revision, changes: { intro: 'Hello' } }), /start/);
  assert.equal(await readFile(file, 'utf8'), original);
  const changes = { title: 'Edited', intro: 'Hello', start: 'Start' };
  await store.save({ revision, changes });
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), changes);
});
