# Game Text Editor

Edit Korean game text in a live preview, compare it with the English reference, and save changes to a local JSON file. The editor runs on your machine and works with Vite games that render text into the DOM.

![The editor showing the completed fox constellation in the example game](docs/preview.png)

## Try the example

Use Node.js 22.12+ and npm. From the repository root, run

```sh
npm ci
npm run demo
```

Open [the demo](http://127.0.0.1:5200/). Choose **별 잇기**, click the counter, and type a new phrase with `{count}` in it. The preview renders the current number. **플레이** lets you play the puzzle. **편집** freezes the current position for inspection.

- **전체 문구** searches Korean text, English references and keys. **사용 화면** jumps to other scenes using the same key. A change affects all of them.
- **이 화면의 문구** includes accessibility labels and metadata. **미사용 추정** lists keys absent from registered scenes. Other game states may still use them.
- **검토 완료** marks the current value as reviewed. Editing it makes it pending again. Drafts and review marks stay in browser storage by project ID and origin. Use one editor tab per project.
- **변경 확인** opens a diff. **파일에 저장** writes the editable catalog, including the example's [ko.json](examples/constellation/ko.json) when using the demo. Empty entries, changed placeholders and stale revisions block a save. Copy pending edits before reloading after a conflict.

## Add the editor to a game

Install as a development dependency alongside Vite 7. Pin a reviewed commit in your project for reproducible installs.

```sh
npm install --save-dev github:garibong-labs/game-text-editor
npm pkg set scripts.editor=game-text-editor
```

Create `game-text-editor.config.mjs` in the game root. The CLI resolves catalog paths against `root`, which defaults to the working directory. Supply two flat dictionaries of strings with the same keys. Use named tokens such as `{count}` for runtime values.

```js
export default {
  file: 'src/locales/ko.json',
  reference: 'src/locales/en.json',
  port: 5198,
};
```

Connect the game's formatter and renderer as in the [playable example](examples/constellation/main.ts). The formatter calls the optional marker after interpolation. Use textContent or escape values before inserting them into HTML.

```ts
import type { Adapter } from 'game-text-editor/preview';
import ko from './locales/ko.json';

const translator: Adapter['translator'] = {};
function t(key: keyof typeof ko, params: Record<string, number | string> = {}) {
  const text = ko[key].replace(/\{(\w+)\}/g, (_, name) => String(params[name]));
  return translator.mark?.(key, text, params) ?? text;
}

// After the game is ready, connect its own scene and simulation functions.
if (import.meta.env.DEV && import.meta.env.MODE === 'editor' && window !== parent) {
  const { connectPreview } = await import('game-text-editor/preview');
  connectPreview({
    id: 'my-game', name: 'My Game', catalog: ko, translator,
    scenes: [{ id: 'title', group: 'Menu', label: 'Title' }],
    freeze(paused) { setSimulationPaused(paused); },
    draw(id, indexing) {
      if (id) loadScene(id);
      renderUI();
      if (!indexing) renderWorld();
      return '#ui';
    },
  });
}
```

Run `npm run editor` and open [the local editor](http://127.0.0.1:5198/). Use `EDITOR_PORT` to override the port. The CLI also accepts an explicit config path. For programmatic use import `startEditor` from `game-text-editor/server` and call `await server.close()` on its returned Vite server when finished.

## Adapter contract

- The server uses Vite with a root `index.html`, editor mode and the game's Vite config disabled. It serves the editor UI from the installed package. The game loads in a same-origin iframe at `/index.html?preview`.
- Provide a unique project ID and scene IDs. The [preview bridge](src/preview.ts) calls `draw(id, true)` for every registered scene at startup and when the preview size changes. During manual play, reindexing waits until you open a registered scene so your position is preserved. Render synchronously, return a CSS selector for the active UI roots and skip expensive graphics during indexing. Use `static: true` for scenes that cannot be played.
- The bridge uses `data-game-text-editor-key` for inspection and leaves the game's `data-i18n` attributes intact. When several elements share a key, keep their order stable across redraws so the editor can preserve the selected occurrence.
- With no scene ID, redraw the current game state. The renderer and adapter must share the same mutable catalog. Text rendered inside canvas textures needs separate hit testing.
- Suspend timers and simulation in `freeze(true)`. Isolate saves and disable external effects such as analytics in the editor iframe, including during play.
- If the game uses subset fonts, supply `fonts()` returning `{ primary, fallback }` character strings. The primary face must cover Hangul syllables. The editor checks literal text only. Include characters needed for runtime values such as scores in your font subset. Provide `prepare(source)` to validate new glyphs and return a map of existing output paths to replacement bytes. Use absolute output paths and stage the work outside the project. Omit both hooks if the game uses full fonts.

Saving follows symlinks for the catalog and generated files and preserves each target's Unix permission bits. Use distinct output files. If a link changes targets during staging, the editor aborts the save.

The server binds to IPv4 loopback. Use trusted game code and configs only. Keep the development server local. The save endpoint accepts same-origin JSON requests for keys already in the configured catalog.

## Development

```sh
npm test
npx playwright install --no-shell chromium
npm run test:browser
```

The browser check packs the editor, installs it into a temporary copy of the example and verifies the CLI, editing, validation, persistence and gameplay. It leaves the working catalogs untouched.

[MIT license](LICENSE)
