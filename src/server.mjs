import { resolve } from 'node:path';
import { createServer, transformWithEsbuild } from 'vite';
import { chmod, constants, copyFile, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { randomUUID, createHash } from 'node:crypto';
import { blankKeys, missingGlyphs, problem } from './validation.mjs';

const digest = text => createHash('sha256').update(text).digest('hex');

function parseCatalog(text, filename) {
  const catalog = JSON.parse(text);
  if (!catalog || Array.isArray(catalog) || typeof catalog !== 'object' ||
      !Object.keys(catalog).length || Object.values(catalog).some(value => typeof value !== 'string')) {
    throw Error(`Expected a flat, non-empty string dictionary in ${filename}`);
  }
  return catalog;
}

// All paths come from the project adapter, never from HTTP parameters.
export function catalogStore({ file, reference, fonts, prepare }) {
  let saving = false;
  async function read() {
    return readCatalog(await realpath(file));
  }
  async function readCatalog(target) {
    const source = await readFile(target, 'utf8');
    const values = parseCatalog(source, file);
    const translations = parseCatalog(await readFile(reference, 'utf8'), reference);
    for (const key of Object.keys(values)) {
      if (!Object.hasOwn(translations, key)) throw Error(`Missing reference key: ${key}`);
    }
    return { values, reference: translations, revision: digest(source), fonts: await fonts?.() };
  }
  async function save({ revision, changes }) {
    if (saving) throw Error('다른 저장 작업이 진행 중입니다.');
    saving = true;
    try {
      const catalogPath = await realpath(file);
      const snapshot = await readCatalog(catalogPath);
      const check = hash => {
        if (revision !== hash) throw Error('파일이 외부에서 변경되었습니다. 변경 내용을 복사한 뒤 새로고침하세요.');
      };
      check(snapshot.revision);
      if (!changes || typeof changes !== 'object' || Array.isArray(changes)) throw Error('잘못된 요청입니다.');
      for (const [key, value] of Object.entries(changes)) {
        if (!Object.hasOwn(snapshot.values, key)) throw Error('등록되지 않은 키입니다.');
        const error = problem(value, snapshot.values[key]);
        if (error) throw Error(key + ' · ' + error);
        snapshot.values[key] = value;
      }
      const blanks = blankKeys(snapshot.values);
      if (blanks.length) throw Error('빈 문구를 입력해 주세요. ' + blanks.join(', '));
      const source = JSON.stringify(snapshot.values, null, 2) + '\n';
      const needsFonts = missingGlyphs(Object.values(snapshot.values).join(''), snapshot.fonts);
      // Rename the actual output, leaving a configured symlink intact.
      const outputs = new Map([[catalogPath, { link: file, data: source }]]);
      if (needsFonts) {
        if (!prepare) throw Error('폰트에 없는 글자 · ' + needsFonts);
        for (const [link, data] of await prepare(source)) {
          const path = await realpath(link);
          if (outputs.has(path)) throw Error('여러 출력 경로가 같은 파일을 가리킵니다.');
          outputs.set(path, { link, data });
        }
      }
      await replaceFiles(outputs, async () => check(digest(await readFile(catalogPath, 'utf8'))));

      // The write has committed. A metadata failure must not invalidate its revision.
      const saved = { ...snapshot, revision: digest(source), rebuilt: Boolean(needsFonts) };
      if (saved.rebuilt) {
        try { saved.fonts = await fonts(); }
        catch {
          return { ...saved, fonts: undefined, warning: '문구와 폰트를 저장했지만 폰트 정보를 다시 읽지 못했습니다. 새로고침해 주세요.' };
        }
      }
      return saved;
    } finally { saving = false; }
  }
  return { read, save };
}

// Finish validation and stage every output before replacing any project file.
async function replaceFiles(outputs, checkRevision) {
  const suffix = '.' + randomUUID() + '.tmp';
  const cleanup = new Set();
  const backup = path => path + suffix + '.bak';
  const written = [];
  try {
    for (const [path, { data }] of outputs) {
      const mode = (await stat(path)).mode & 0o777;
      await copyFile(path, backup(path), constants.COPYFILE_EXCL);
      cleanup.add(backup(path));
      cleanup.add(path + suffix);
      await writeFile(path + suffix, data, { flag: 'wx', mode: 0o600 });
      // Apply the original permissions explicitly, independent of the process umask.
      await chmod(path + suffix, mode);
    }
    for (const [path, { link }] of outputs) {
      if (await realpath(link) !== path) throw Error('저장할 파일의 연결 대상이 변경되었습니다. 다시 확인해 주세요.');
    }
    // Another program may have edited the catalog while the fonts were staged.
    await checkRevision();
    for (const path of outputs.keys()) {
      await rename(path + suffix, path);
      written.push(path);
    }
  } catch (error) {
    // Restore by rename even when the replacement is read-only. If a restore
    // fails, keep its backup for recovery and still try every other output.
    const failures = [];
    for (const path of written) {
      const original = backup(path);
      cleanup.delete(original);
      try { await rename(original, path); }
      catch (cause) { failures.push(cause); }
    }
    if (failures.length) {
      throw new AggregateError([error, ...failures],
        '일부 파일을 복구하지 못했습니다. 백업 파일을 확인하세요. ' + failures.map(e => e.path).join(', '));
    }
    throw error;
  } finally {
    // Cleanup errors must not mask the save result or the original failure.
    await Promise.allSettled([...cleanup].map(path => rm(path, { force: true })));
  }
}

// Serve only these package assets. The Vite root belongs to the consuming game.
async function editorAssets() {
  const load = name => readFile(new URL(name, import.meta.url), 'utf8');
  const script = await transformWithEsbuild(await load('editor.ts'), 'editor.ts', { target: 'es2022' });
  return new Map([
    ['/tools/text-editor/', ['text/html', await load('index.html')]],
    ['/tools/text-editor/style.css', ['text/css', await load('style.css')]],
    ['/tools/text-editor/editor.js', ['text/javascript', script.code]],
    ['/tools/text-editor/validation.mjs', ['text/javascript', await load('validation.mjs')]],
  ]);
}

export async function startEditor(config, port = config.port ?? 5198) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid editor port');
  const root = resolve(config.root ?? '.');
  const store = catalogStore({ ...config, file: resolve(root, config.file), reference: resolve(root, config.reference) });
  await store.read();
  const assets = await editorAssets();
  const host = '127.0.0.1';
  const origin = `http://${host}:${port}`;
  const server = await createServer({
    root, configFile: false, mode: 'editor', cacheDir: 'node_modules/.vite-editor',
    server: { host, port, strictPort: true, hmr: false, cors: false },
    plugins: [{
      name: 'local-text-editor',
      configureServer(vite) {
        vite.middlewares.use(async (req, res, next) => {
          if (req.headers.host !== new URL(origin).host) { res.writeHead(403).end(); return; }
          res.setHeader('X-Frame-Options', 'SAMEORIGIN');
          const asset = assets.get(req.url);
          if (asset) {
            res.writeHead(200, { 'Content-Type': asset[0] + '; charset=utf-8', 'Cache-Control': 'no-store' });
            return res.end(asset[1]);
          }
          if (req.url === '/') { res.writeHead(302, { Location: '/tools/text-editor/' }).end(); return; }
          if (req.url !== '/api/catalog') return next();
          res.setHeader('Content-Type', 'application/json');
          res.setHeader('Cache-Control', 'no-store');
          try {
            if (req.method === 'GET') return res.end(JSON.stringify(await store.read()));
            if (req.method !== 'POST' || req.headers.origin !== origin || req.headers['content-type'] !== 'application/json') {
              return res.writeHead(403).end();
            }
            let body = '';
            req.setEncoding('utf8');
            for await (const chunk of req) {
              body += chunk;
              if (body.length > 1024 * 1024) throw Error('저장 요청이 너무 큽니다.');
            }
            const result = await store.save(JSON.parse(body));
            vite.moduleGraph.invalidateAll();
            res.end(JSON.stringify(result));
          } catch (error) {
            res.writeHead(400).end(JSON.stringify({ error: error.message }));
          }
        });
      },
    }],
  });
  await server.listen();
  console.log('Text editor ready at ' + origin + '/');
  return server;
}
