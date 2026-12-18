import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { appendFile, cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';

const run = promisify(execFile);
const cwd = await mkdtemp(path.join(tmpdir(), 'game-text-editor-'));
const catalog = lang => readFile(path.join(cwd, lang + '.json'), 'utf8');
const base = 'http://127.0.0.1:5201';
let child, browser;
try {
  // Exercise the same CLI, package exports and files a separate game receives.
  const { stdout } = await run('npm', ['pack', '--json', '--pack-destination', cwd]);
  // npm 11 returns an array and npm 12 returns a package-name map.
  const [archive] = Object.values(JSON.parse(stdout));
  for (const file of archive.files) {
    assert.match(file.path, /^(src\/|LICENSE$|README.md$|package.json$)/);
  }
  await cp('examples/constellation', cwd, { recursive: true, filter: src => path.basename(src) !== 'node_modules' });
  const main = path.join(cwd, 'main.ts');
  const game = await readFile(main, 'utf8');
  await writeFile(main, game
    .replace('String(params[name])', `{
      if (!Object.hasOwn(params, name)) throw Error('Unknown parameter ' + name);
      return String(params[name]);
    }`)
    .replace("t('title')", "t(innerWidth <= 320 ? 'compact' : 'title')"));
  for (const lang of ['ko', 'en']) {
    await writeFile(path.join(cwd, lang + '.json'), JSON.stringify({ ...JSON.parse(await catalog(lang)), compact: 'Small' }));
  }
  await appendFile(main, `
    window.addEventListener('resize', () => {
      draw();
      document.body.dataset.width = String(innerWidth);
    });
  `);
  await writeFile(path.join(cwd, 'package.json'), '{"private":true,"type":"module"}');
  const manifest = JSON.parse(await readFile('package.json', 'utf8'));
  await run('npm', ['install', '--no-audit', '--no-fund', '--ignore-scripts',
    './' + archive.filename, 'vite@' + manifest.devDependencies.vite], { cwd });
  await run(process.execPath, [path.resolve('node_modules/typescript/bin/tsc'), '--noEmit', '--strict',
    '--exactOptionalPropertyTypes', '--skipLibCheck', '--target', 'ES2022', '--module', 'ESNext',
    '--moduleResolution', 'Bundler', '--types', 'vite/client', 'main.ts'], { cwd });
  await cp('tests/cached-renderer.html', path.join(cwd, 'cached-renderer.html'));
  await cp('tests/layered-renderer.html', path.join(cwd, 'layered-renderer.html'));
  await cp('tests/body-renderer.html', path.join(cwd, 'body-renderer.html'));
  const before = JSON.parse(await catalog('ko'));
  const reference = await catalog('en');
  child = spawn('node_modules/.bin/game-text-editor', [], {
    cwd, env: { ...process.env, EDITOR_PORT: '5201' }, stdio: ['ignore', 'inherit', 'inherit'],
  });
  await expect.poll(async () => {
    if (child.exitCode !== null) throw Error('CLI stopped before serving the editor');
    return fetch(base).then(response => response.status).catch(() => 0);
  }, { timeout: 15000 }).toBe(200);
  browser = await chromium.launch({ channel: 'chromium' });
  const page = await browser.newPage({ viewport: { width: 1320, height: 850 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const blocked = await page.request.post(base + '/api/catalog', { headers: { origin: 'https://example.org' }, data: {} });
  assert.equal(blocked.status(), 403);
  await page.goto(base);
  const preview = page.frameLocator('iframe');
  const input = page.locator('#value');
  await preview.locator('h1').click();
  await input.fill('{count}');
  await expect(page.locator('#warning')).toContainText('변수');
  await expect(preview.locator('h1')).toHaveText(before.title);
  await expect(page.locator('#restore')).toBeEnabled();
  await page.check('#check');
  await page.reload();
  await expect(input).toHaveValue('{count}');
  await expect(input).toBeEnabled();
  await expect(page.locator('#warning')).toContainText('변수');
  await page.click('#restore');
  await expect(input).toHaveValue(before.title);
  await page.click('[data-scene=play]');
  const seventh = preview.locator('#stars button').nth(6);
  await page.selectOption('#size', '320 × 568');
  await expect(preview.locator('body')).toHaveAttribute('data-width', '320');
  await expect(seventh).toHaveAttribute('data-game-text-editor-key', 'star');
  await page.click('#byText');
  await page.selectOption('#filter', 'unused');
  await expect(page.locator('#list [data-key=title]')).toHaveCount(1);
  await expect(page.locator('#list [data-key=compact]')).toHaveCount(0);
  await page.click('#byScene');
  await page.click('[data-scene=start]');
  await preview.locator('h1').click();
  await expect(input).toHaveValue(before.compact);
  await expect(page.locator('#places button')).toHaveCount(1);
  await page.click('[data-scene=play]');
  await seventh.click();
  await expect(input).toHaveValue(before.star);
  await input.fill('Star {number}');
  await expect(page.locator('#output')).toContainText('Star 7');
  await expect(seventh).toHaveAttribute('aria-label', 'Star 7');
  await page.click('#restore');
  await expect(page.locator('#output')).toContainText(before.star.replace('{number}', '7'));
  await preview.locator('h1').click();
  await expect(input).toHaveValue(before.progress);
  await input.fill('New');
  await page.click('#save');
  await expect(page.locator('#confirm')).toBeDisabled();
  await page.click('#cancel');
  await input.fill('New <b> {count}');
  await expect(preview.locator('h1')).toHaveText('New <b> 2');
  await page.check('#check');
  await page.reload();
  await expect(input).toHaveValue('New <b> {count}');
  await expect(page.locator('#check')).toBeChecked();
  await page.click('#save');
  await page.click('#confirm');
  await expect(page.locator('dialog')).toBeHidden();
  assert.deepEqual(JSON.parse(await catalog('ko')), { ...before, progress: 'New <b> {count}' });
  assert.equal(await catalog('en'), reference);
  await page.fill('#search', 'intro');
  await page.click('#list [data-key=intro]');
  await page.click('#play');
  await page.selectOption('#size', '375 × 667');
  await expect(preview.locator('body')).toHaveAttribute('data-width', '375');
  await preview.locator('#action').click();
  for (let star = 1; star <= 7; star++) await preview.locator('#stars button').nth(star-1).click();
  await page.click('#edit');
  await expect(preview.locator('h1')).toHaveText(before.done);
  await page.selectOption('#size', '430 × 932');
  await expect(preview.locator('body')).toHaveAttribute('data-width', '430');
  await expect(preview.locator('h1')).toHaveAttribute('data-game-text-editor-key', 'done');
  await expect(preview.locator('h1')).toHaveText(before.done);
  await page.goto(base + '/cached-renderer.html');
  await page.waitForFunction(() => window.preview);
  const keys = await page.evaluate(() => window.preview.scenes.map(scene => scene.keys));
  assert.deepEqual(keys, [['first'], ['second']]);
  await expect(page.locator('h1')).toHaveText('Two');
  await page.evaluate(() => { window.preview.show({ second: 'Updated' }); });
  await expect(page.locator('h1')).toHaveText('Updated');
  await expect(page.locator('h1')).toHaveAttribute('data-i18n', 'game-title');
  await expect(page.locator('h1')).toHaveAttribute('data-game-text-editor-key', 'second');
  await expect(page.locator('aside')).toHaveAttribute('data-i18n', 'game-sidebar');
  await page.goto(base + '/layered-renderer.html');
  await page.waitForFunction(() => window.preview);
  const foreground = page.locator('strong');
  await foreground.click({ position: { x: 5, y: 10 } });
  const first = await page.evaluate(() => window.picked);
  const rightEdge = await foreground.evaluate(node => node.clientWidth);
  await foreground.click({ position: { x: rightEdge - 5, y: 10 } });
  const observed = await page.evaluate(() => {
    const panels = () => [...document.querySelectorAll('section > div')];
    panels().forEach((node, i) => {
      node.scrollTop = [0, 100, 60, 80, 120][i];
      node.scrollLeft = i * 10;
    });
    const usages = window.preview.show({ field: 'Edited' });
    return {
      picked: window.picked,
      scroll: panels().map(node => [node.scrollTop, node.scrollLeft]),
      label: document.body.getAttribute('aria-label'),
      direct: document.body.firstChild.data,
      values: [...document.querySelectorAll('input,textarea')].map(node => node.value),
      keys: window.preview.scenes[0].keys.sort(),
      actionCount: usages.filter(item => item.key === 'action').length,
    };
  });
  assert.deepEqual({ first, ...observed }, {
    first: 'front', picked: 'suffix',
    scroll: [[0,0], [100,10], [60,20], [120,40], [80,30]],
    label: 'Screen', direct: 'Text on body', values: ['Edited', 'Notes', 'Action'],
    keys: ['action', 'back', 'direct', 'field', 'front', 'notes', 'screen', 'suffix'],
    actionCount: 1,
  });
  const mobile = await browser.newPage({ hasTouch: true });
  mobile.on('pageerror', error => errors.push(error.message));
  await mobile.goto(base + '/body-renderer.html');
  await mobile.waitForFunction(() => window.preview);
  const action = mobile.locator('button');
  const field = mobile.locator('form input');
  await field.focus();
  await mobile.keyboard.type('abc');
  await mobile.keyboard.press('Enter');
  await expect(field).toHaveValue('');
  assert.deepEqual(await mobile.evaluate(() => window.formEvents), []);
  await action.hover();
  assert.deepEqual(await mobile.evaluate(() => window.moves), []);
  await expect(mobile.locator('.copy-outline.hover')).toBeVisible();
  await action.tap();
  await mobile.keyboard.press('Space');
  const canScroll = await action.evaluate(node =>
    node.dispatchEvent(new TouchEvent('touchmove', { bubbles: true, cancelable: true })));
  assert.equal(canScroll, true);
  assert.deepEqual(await mobile.evaluate(() => window.actions), []);
  assert.equal(await mobile.evaluate(() => window.picked), 'action');
  await expect(mobile.locator('.copy-outline.selected')).toBeVisible();
  await expect(mobile.locator('[property="og:title"]')).toHaveAttribute('content', 'Card');
  await expect(mobile.locator('[name=other]')).toHaveAttribute('content', 'Unindexed');
  assert.deepEqual(await mobile.evaluate(() => window.preview.scenes[0].keys.sort()), ['action', 'title']);
  await mobile.evaluate(() => window.preview.play());
  await action.tap();
  await mobile.keyboard.press('Space');
  assert.deepEqual(await mobile.evaluate(() => window.actions), ['touchstart', 'touchend', 'keydown', 'keyup']);
  await field.focus();
  await mobile.keyboard.type('abc');
  await mobile.keyboard.press('Enter');
  await expect(field).toHaveValue('abc');
  assert.ok(await mobile.evaluate(() => window.formEvents.includes('submit')));
  await mobile.mouse.move(300, 300);
  await action.hover();
  assert.ok(await mobile.evaluate(() => ['pointermove', 'mousemove'].every(type => window.moves.includes(type))));
  assert.deepEqual(errors, []);
  console.log('Installed package, CLI, scene editing, draft recovery, save and gameplay passed.');
} finally {
  await browser?.close();
  if (child?.pid && child.exitCode === null) {
    const stopped = once(child, 'exit');
    child.kill();
    await stopped;
  }
  await rm(cwd, { recursive: true, force: true });
}
