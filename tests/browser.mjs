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
    '--exactOptionalPropertyTypes', '--skipLibCheck', '--target', 'ES2022', '--lib', 'ES2022,DOM', '--module', 'ESNext',
    '--moduleResolution', 'Bundler', '--types', 'vite/client', 'main.ts'], { cwd });
  await writeFile(path.join(cwd, 'consumer.ts'), "import type { Adapter } from 'game-text-editor/preview';\nexport type Game = Adapter;\n");
  await run(process.execPath, [path.resolve('node_modules/typescript/bin/tsc'), '--noEmit', '--strict',
    '--noUncheckedIndexedAccess', '--exactOptionalPropertyTypes', '--skipLibCheck', '--lib', 'ES2022,DOM',
    '--target', 'ES2022', '--module', 'ESNext', '--moduleResolution', 'Bundler', 'consumer.ts'], { cwd });
  await cp('tests/cached-renderer.html', path.join(cwd, 'cached-renderer.html'));
  await cp('tests/layered-renderer.html', path.join(cwd, 'layered-renderer.html'));
  await cp('tests/body-renderer.html', path.join(cwd, 'body-renderer.html'));
  await cp('tests/nested-renderer.html', path.join(cwd, 'nested-renderer.html'));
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
  await page.route('**/api/catalog', async route => {
    const response = await route.fetch();
    const data = await response.json();
    await route.fulfill({ response, json: { ...data, fonts: { primary: before.title + 'i', fallback: '' } } });
  }, { times: 1 });
  await page.goto(base);
  const preview = page.frameLocator('iframe');
  const input = page.locator('#value');
  await preview.locator('h1').click();
  const title = preview.locator('h1');
  await title.evaluate(node => {
    node.style.cssText = 'font: 20px Late, sans-serif; letter-spacing: normal; width: 125px; overflow: hidden; white-space: nowrap';
  });
  await input.fill('iiiiiiiiii');
  await expect(page.locator('#warning')).toBeEmpty();
  const outlineWidth = () => preview.locator('.copy-outline.selected').evaluate(node => node.getBoundingClientRect().width);
  assert.ok(await outlineWidth() < 125);
  await title.evaluate(async () => {
    const font = new FontFace('Late', 'local("Arial"), local("Liberation Sans"), local("DejaVu Sans")', { sizeAdjust: '400%' });
    document.fonts.add(font);
    await font.load();
    await document.fonts.ready;
  });
  await expect(page.locator('#warning')).toContainText('영역을 벗어납니다');
  assert.ok(await outlineWidth() > 125);
  await expect(input).toHaveValue('iiiiiiiiii');
  await page.click('#save');
  await expect(page.locator('#message')).toContainText('폰트 파일');
  await page.click('#cancel');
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
  const hud = preview.locator('footer p');
  await hud.evaluate(node => { node.style.pointerEvents = 'none'; });
  await preview.locator('h1').click();
  await expect(input).toHaveValue(before.title);
  await expect(hud).toHaveCSS('pointer-events', 'auto');
  await hud.click();
  await expect(input).toHaveValue(before.intro);
  await page.click('#play');
  await expect(hud).toHaveCSS('pointer-events', 'none');
  await page.selectOption('#size', '375 × 667');
  await expect(preview.locator('body')).toHaveAttribute('data-width', '375');
  await preview.locator('#action').click();
  await expect(page.locator('.drawing')).toBeHidden();
  await expect(page.locator('#visible button')).toHaveCount(0);
  for (let star = 1; star <= 7; star++) await preview.locator('#stars button').nth(star-1).click();
  await page.click('#edit');
  await expect(page.locator('#visible [data-key=done]')).toBeVisible();
  await expect(page.locator('#visible [data-key=intro]')).toHaveCount(0);
  await expect(preview.locator('h1')).toHaveText(before.done);
  await page.selectOption('#size', '430 × 932');
  await expect(preview.locator('body')).toHaveAttribute('data-width', '430');
  await expect(preview.locator('h1')).toHaveAttribute('data-game-text-editor-key', 'done');
  await expect(preview.locator('h1')).toHaveText(before.done);
  // A quota error on the extra backup can still allow a smaller primary write.
  const storageKey = 'text-editor:constellation-example';
  const stale = JSON.stringify({ revision: 'old', changes: { title: 'x'.repeat(40000) } });
  await page.evaluate(([key, value]) => localStorage.setItem(key, value), [storageKey, stale]);
  await page.addInitScript(() => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key.endsWith(':backup') && !window.allowBackup) throw new DOMException('full', 'QuotaExceededError');
      write.call(this, key, value);
    };
  });
  await page.reload();
  await expect(input).toBeEnabled();
  const stored = key => page.evaluate(k => localStorage.getItem(k), key);
  assert.equal(await stored(storageKey), stale);
  await input.fill('First edit');
  assert.equal(await stored(storageKey), stale);
  assert.equal(await stored(storageKey + ':backup'), null);
  await page.evaluate(() => { window.allowBackup = true; });
  await input.fill('Next edit');
  assert.equal(await stored(storageKey + ':backup'), stale);
  assert.ok(Object.values(JSON.parse(await stored(storageKey)).changes).includes('Next edit'));
  await page.evaluate(key => localStorage.removeItem(key), storageKey);
  await writeFile(path.join(cwd, 'ko.json'), JSON.stringify({ ...before, intro: '' }));
  await page.reload();
  await title.click();
  await input.fill('New title');
  await page.click('#save');
  await expect(page.locator('#confirm')).toBeDisabled();
  await page.locator('#diff button').filter({ hasText: 'intro' }).click();
  await expect(input).toHaveValue('');
  await input.fill('Hello');
  await page.click('#save');
  await expect(page.locator('#confirm')).toBeEnabled();
  await page.click('#confirm');
  await expect(page.locator('dialog')).toBeHidden();
  assert.deepEqual(JSON.parse(await catalog('ko')), { ...before, title: 'New title', intro: 'Hello' });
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
  const clipping = await page.evaluate(() => {
    const panel = document.querySelector('main');
    const outer = document.createElement('header');
    panel.before(outer);
    outer.append(panel);
    outer.style.cssText = 'overflow:hidden;width:120px';
    panel.style.cssText = 'overflow-y:auto;width:350px';
    document.querySelector('h1').style.cssText = 'font:24px monospace;white-space:nowrap';
    window.preview.show({ second: 'Wide enough to clip' });
    window.preview.highlight('second', false);
    const outside = window.preview.clipped();
    panel.style.width = '100px';
    return [outside, window.preview.clipped()];
  });
  assert.deepEqual(clipping, [true, false]);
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
  await page.goto(base + '/nested-renderer.html');
  await page.waitForFunction(() => window.preview);
  const message = page.locator('main');
  await expect(message).toHaveText('★ Welcome, Dr. Alice! Dr. Alice');
  const span = text => message.evaluate((node, text) => {
    const start = node.textContent.lastIndexOf(text);
    const range = document.createRange();
    range.setStart(node.firstChild, start);
    range.setEnd(node.firstChild, start + text.length);
    const { x, y, width, height } = range.getBoundingClientRect();
    return { x, y, width, height };
  }, text);
  for (const [text, key] of [['Welcome', 'greeting'], ['Dr.', 'who'], ['Alice!', 'name'], ['Alice', 'name']]) {
    const rect = await span(text);
    await page.mouse.click(rect.x + 5, rect.y + rect.height / 2);
    assert.equal(await page.evaluate(() => window.picked), key);
  }
  await page.evaluate(() => {
    window.preview.show({ name: 'Beatrice' });
    window.preview.highlight('name');
  });
  const nameRect = await span('Beatrice');
  const box = await page.locator('.copy-outline.selected').boundingBox();
  assert.ok(Math.abs(box.x - (nameRect.x - 3)) < 1 && Math.abs(box.width - (nameRect.width + 6)) < 1);
  const mobile = await browser.newPage({ hasTouch: true });
  mobile.on('pageerror', error => errors.push(error.message));
  await mobile.goto(base + '/body-renderer.html');
  await mobile.waitForFunction(() => window.preview);
  const action = mobile.locator('button');
  const field = mobile.locator('form input');
  await action.focus();
  await mobile.keyboard.press('Tab');
  await expect(field).toBeFocused();
  assert.deepEqual(await mobile.evaluate(() => window.focusEvents), []);
  await mobile.keyboard.type('abc');
  await mobile.keyboard.press('Enter');
  await expect(field).toHaveValue('');
  assert.deepEqual(await mobile.evaluate(() => window.formEvents), []);
  await mobile.evaluate(() => { document.body.style.minHeight = '200vh'; });
  await action.hover();
  await expect(mobile.locator('.copy-outline.hover')).toBeVisible();
  await mobile.mouse.move(300, 300);
  await mobile.mouse.wheel(0, 100);
  await expect.poll(() => mobile.evaluate(() => scrollY)).toBeGreaterThan(0);
  await action.hover();
  assert.deepEqual(await mobile.evaluate(() => window.moves), []);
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
  const extraClicks = async () => {
    await action.dblclick();
    await action.click({ button: 'middle' });
    await action.click({ button: 'right' });
  };
  await mobile.evaluate(() => {
    window.extra = [];
    for (const type of ['dblclick', 'auxclick', 'contextmenu']) {
      document.addEventListener(type, event => {
        window.extra.push(type);
        event.preventDefault();
      }, true);
    }
  });
  await extraClicks();
  assert.deepEqual(await mobile.evaluate(() => window.extra), []);
  await mobile.evaluate(() => window.preview.play());
  await extraClicks();
  assert.deepEqual(await mobile.evaluate(() => [...new Set(window.extra)].sort()), ['auxclick', 'contextmenu', 'dblclick']);
  await action.tap();
  await mobile.keyboard.press('Space');
  assert.deepEqual(await mobile.evaluate(() => window.actions), ['touchstart', 'touchend', 'keydown', 'keyup']);
  await field.focus();
  await mobile.keyboard.type('abc');
  await mobile.keyboard.press('Enter');
  await expect(field).toHaveValue('abc');
  assert.deepEqual(await mobile.evaluate(() => [...new Set(window.focusEvents)].sort()),
    ['blur', 'focus', 'focusin', 'focusout']);
  assert.ok(await mobile.evaluate(() => window.formEvents.includes('submit')));
  await mobile.mouse.move(300, 300);
  await action.hover();
  await mobile.mouse.wheel(0, 100);
  await expect.poll(() => mobile.evaluate(() => ['pointermove', 'mousemove', 'wheel',
    'pointerover', 'pointerenter', 'pointerout', 'pointerleave',
    'mouseover', 'mouseenter', 'mouseout', 'mouseleave'].every(type => window.moves.includes(type)))).toBe(true);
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
