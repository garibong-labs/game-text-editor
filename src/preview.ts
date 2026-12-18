type Params = Record<string, string | number>;
type Marker = (key: string, value: string, params: Params) => string;
export type Scene = { id: string; group: string; label: string; static?: boolean };
export type Usage = { key: string; value: string; params: Params; attribute?: string };
type Target = Usage & { element: Element; range?: Range };
export interface Adapter {
  name: string;
  id: string;
  scenes: Scene[];
  catalog: Record<string, string>;
  translator: { mark?: Marker };
  freeze: (paused: boolean) => void;
  // With no id, redraw the current state, including a manually played position.
  draw: (id?: string, indexing?: boolean) => string;
}

const keyAttribute = 'data-game-text-editor-key';

// Renderers may skip DOM updates when a formatted string matches their last draw.
let traceId = 0;

// Use short-lived tokens so identical translations, inline variables and labels
// keep their identity. Restore real text nodes before paint, without extra wrappers.
function trace(adapter: Adapter, scene?: string, indexing = false) {
  type Call = Usage & { nested: { call: Call; offset: number }[] };
  const calls: Call[] = [];
  const prefix = `\uE000${++traceId}:`;
  const token = new RegExp(prefix + '(\\d+)\uE001', 'g');
  const targets: Target[] = [];
  const marker: Marker = (key, value, params) => {
    const resolve = (text: string) => text.replace(token, (match, i) => calls[i]?.value ?? match);
    const nested: Call['nested'] = [];
    // String offsets and DOM text ranges both count UTF-16 code units.
    let shift = 0;
    const rendered = value.replace(token, (match, i, offset) => {
      const child = calls[i];
      if (!child) return match;
      nested.push({ call: child, offset: offset + shift });
      shift += child.value.length - match.length;
      return child.value;
    });
    const values = Object.fromEntries(Object.entries(params).map(([k, v]) => [k, resolve(String(v))]));
    const index = calls.push({ key, value: rendered, params: values, nested }) - 1;
    return prefix + index + '\uE001';
  };
  adapter.translator.mark = marker;
  let scope: string;
  try { scope = adapter.draw(scene, indexing); }
  finally { delete adapter.translator.mark; }
  // Restore tokens everywhere. Only the adapter's scope controls inclusion in the index.
  for (const element of Array.from(document.querySelectorAll('*'))) {
    const include = element.closest(scope);
    const control = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement ? element : null;
    const originalDefault = control?.defaultValue;
    element.removeAttribute(keyAttribute);
    function restore(source: string, node?: Text, attribute?: string) {
      let result = '', last = 0;
      const ranges: [Range, number, number][] = [];
      function track({ nested, ...usage }: Call, start: number) {
        const range = node ? document.createRange() : undefined;
        if (range) ranges.push([range, start, start + usage.value.length]);
        targets.push({ ...usage, element, ...(range && { range }), ...(attribute !== undefined && { attribute }) });
        for (const child of nested) track(child.call, start + child.offset);
      }
      for (const match of source.matchAll(token)) {
        const usage = calls[Number(match[1])];
        if (!usage) continue;
        result += source.slice(last, match.index);
        const start = result.length;
        result += usage.value;
        last = match.index + match[0].length;
        if (!include) continue;
        track(usage, start);
        element.setAttribute(keyAttribute, [element.getAttribute(keyAttribute), usage.key].filter(Boolean).join(' '));
      }
      result += source.slice(last);
      if (node) {
        node.data = result;
        for (const [range, start, end] of ranges) {
          range.setStart(node, start);
          range.setEnd(node, end);
        }
      }
      return result;
    }
    for (const node of Array.from(element.childNodes)) {
      if (node instanceof Text && node.data.includes(prefix)) restore(node.data, node, element.tagName === 'TITLE' ? 'document.title' : undefined);
    }
    for (const attr of Array.from(element.attributes)) {
      if (attr.value.includes(prefix)) attr.value = restore(attr.value, undefined, attr.name);
    }
    // Reflected values were already restored above. Dirty controls can hold a
    // separate live value, even when it was assigned the same token as the default.
    if (control?.value.includes(prefix)) {
      control.value = control.value === originalDefault
        ? control.defaultValue
        : restore(control.value, undefined, 'value');
    }
  }
  return targets.sort((a, b) => Number(!!a.attribute) - Number(!!b.attribute));
}

// Prefer a surviving node, then a stable ID, then the child path from the
// closest identified ancestor. Classes need not be present or unique.
function captureScroll() {
  const positions: {
    element: Element; anchorId: string; path: number[]; scrollTop: number; scrollLeft: number;
  }[] = [];
  for (const element of Array.from(document.querySelectorAll('*'))) {
    const { scrollTop, scrollLeft } = element;
    if (!scrollTop && !scrollLeft) continue;
    const path: number[] = [];
    let anchor = element;
    while (!anchor.id && anchor.parentElement) {
      const parent = anchor.parentElement;
      path.unshift(Array.from(parent.children).indexOf(anchor));
      anchor = parent;
    }
    positions.push({ element, anchorId: anchor.id, path, scrollTop, scrollLeft });
  }
  return () => {
    for (const { element, anchorId, path, scrollTop, scrollLeft } of positions) {
      let node: Element | null = element;
      if (!element.isConnected) {
        node = anchorId ? document.getElementById(anchorId) : document.documentElement;
        for (const index of path) node = node?.children.item(index) ?? null;
      }
      if (node && node.tagName === element.tagName) {
        node.scrollTop = scrollTop;
        node.scrollLeft = scrollLeft;
      }
    }
  };
}

export function connectPreview(adapter: Adapter) {
  const style = document.createElement('style');
  style.textContent = `
    .copy-frozen *, .copy-frozen *::before, .copy-frozen *::after { animation:none!important;transition:none!important }
    .copy-frozen [${keyAttribute}] { cursor: text; pointer-events: auto !important }
    .copy-outline { position:fixed; pointer-events:none; z-index:99999; border-radius:4px;
      box-shadow:0 0 0 2px #1a4141,0 0 0 4px #5cffda; background:#36ffd61f }
    .copy-outline.hover { box-shadow:0 0 0 2px white; background:#ffffff26 }
  `;
  document.head.append(style);
  function outline(name: string) {
    const node = document.createElement('div');
    node.className = 'copy-outline ' + name;
    node.hidden = true;
    return node;
  }
  const selected = outline('selected'), hover = outline('hover');
  let targets: Target[] = [], current: Target | undefined;
  let playing = false;
  function freeze(value: boolean) {
    document.body.classList.toggle('copy-frozen', value);
    adapter.freeze(value);
    playing = !value;
    selected.hidden = hover.hidden = true;
  }
  freeze(true);
  const sceneKeys = (id: string) => [...new Set(trace(adapter, id, true).map(t => t.key))];
  const scenes = adapter.scenes.map(scene => ({ ...scene, keys: sceneKeys(scene.id) }));
  const viewport = () => window.innerWidth + 'x' + window.innerHeight;
  let indexedSize = viewport();
  let registeredScene: string | undefined;
  function attachOutlines() {
    // Some renderers replace all children of body on every draw.
    for (const box of [selected, hover]) if (!box.isConnected) document.body.append(box);
  }
  attachOutlines();
  function drawBox(box: HTMLElement, target?: Target) {
    const rect = target?.range?.getBoundingClientRect() ?? target?.element.getBoundingClientRect();
    box.hidden = playing || !rect?.width;
    if (box.hidden || !rect) return;
    Object.assign(box.style, { left: rect.left - 3 + 'px', top: rect.top - 2 + 'px',
      width: rect.width + 6 + 'px', height: rect.height + 4 + 'px' });
  }
  function hit(event: MouseEvent) {
    const { clientX: x, clientY: y } = event;
    const contains = (r: DOMRect) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
    if (!(event.target instanceof Element)) return;
    const owner = event.target.closest(`[${keyAttribute}]`);
    if (!owner) return;
    // The browser already resolved stacking and pointer events. Only use geometry
    // to distinguish multiple translation runs on the element that was hit.
    const candidates = targets.filter(t => t.element === owner);
    // Each parent precedes its children. Prefer the innermost translated run.
    for (let i = candidates.length - 1; i >= 0; i--) {
      const candidate = candidates[i];
      if (candidate?.range && Array.from(candidate.range.getClientRects()).some(contains)) return candidate;
    }
    return candidates[0];
  }
  const refresh = () => { drawBox(selected, current); hover.hidden = true; };
  window.addEventListener('resize', () => {
    // Let synchronous game resize handlers finish replacing nodes before retracing.
    if (!playing) requestAnimationFrame(() => { if (!playing) bridge.resized(); });
  });
  window.addEventListener('scroll', refresh, true);
  document.fonts.addEventListener('loadingdone', () => {
    if (!playing) bridge.fontsLoaded();
  });
  const cancel = new Set(['pointerdown', 'pointerup', 'click', 'dblclick', 'auxclick', 'contextmenu',
    'beforeinput', 'submit', 'reset']);
  for (const event of [...cancel, 'pointermove', 'mousemove', 'wheel', 'keydown', 'keypress', 'keyup',
    'pointerover', 'pointerenter', 'pointerout', 'pointerleave',
    'mouseover', 'mouseenter', 'mouseout', 'mouseleave',
    'focus', 'focusin', 'blur', 'focusout',
    'input', 'change', 'touchstart', 'touchmove', 'touchend', 'touchcancel']) {
    window.addEventListener(event, e => {
      if (playing) return;
      e.stopImmediatePropagation();
      // Prevent native edits and implicit form submission, but keep Tab and page scrolling.
      const controlKey = e instanceof KeyboardEvent && event === 'keydown' && e.key !== 'Tab'
        && e.target instanceof Element && e.target.matches('input, textarea, select, button');
      if (cancel.has(event) || controlKey) e.preventDefault();
      if (event === 'mousemove' || event === 'pointermove') drawBox(hover, hit(e as MouseEvent));
      if ((event === 'mouseleave' || event === 'pointerleave') && !(e as MouseEvent).relatedTarget) hover.hidden = true;
      if (event === 'pointerdown' && (e as PointerEvent).button === 0) {
        const target = hit(e as PointerEvent);
        if (target) { current = target; bridge.pick(target.key); }
      }
    }, true);
  }
  const bridge = {
    id: adapter.id, name: adapter.name, scenes, pick: (_key: string) => {}, resized: refresh, fontsLoaded: refresh,
    show(values: Record<string, string>, scene?: string): Usage[] {
      freeze(true);
      Object.assign(adapter.catalog, values);
      const restoreScroll = scene === undefined ? captureScroll() : undefined;
      // A redraw may replace all DOM nodes. Keep the ordinal within this key and field.
      const prior = scene === undefined ? current : undefined;
      const sameField = (target: Target) => prior && target.key === prior.key && target.attribute === prior.attribute;
      const occurrence = prior ? targets.filter(sameField).indexOf(prior) : -1;
      if (scene !== undefined) registeredScene = scene;
      // Indexing changes the game state. Defer it during manual play until a scene is opened.
      if (registeredScene !== undefined && indexedSize !== viewport()) {
        for (const item of scenes) item.keys = sceneKeys(item.id);
        indexedSize = viewport();
        scene = registeredScene;
      }
      targets = trace(adapter, scene);
      attachOutlines();
      current = occurrence >= 0 ? targets.filter(sameField)[occurrence] : undefined;
      restoreScroll?.();
      return targets;
    },
    highlight(key: string, scroll = true): Usage | undefined {
      if (current?.key !== key) current = targets.find(t => t.key === key);
      if (scroll) current?.element.scrollIntoView({ block: 'nearest' });
      refresh();
      return current;
    },
    clipped() {
      if (!current?.range || playing) return false;
      const rect = current.range.getBoundingClientRect();
      if (!rect.width) return false;
      let { left, right, top, bottom } = rect;
      for (let node: Element | null = current.element; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        const bounds = node.getBoundingClientRect();
        if (/hidden|clip/.test(style.overflowX) && (left < bounds.left - 1 || right > bounds.right + 1)) return true;
        if (/hidden|clip/.test(style.overflowY) && (top < bounds.top - 1 || bottom > bounds.bottom + 1)) return true;
        // Only the visible part of a scrollable axis can be clipped by an outer container.
        if (/auto|scroll/.test(style.overflowX)) {
          left = Math.max(left, bounds.left);
          right = Math.min(right, bounds.right);
        }
        if (/auto|scroll/.test(style.overflowY)) {
          top = Math.max(top, bounds.top);
          bottom = Math.min(bottom, bounds.bottom);
        }
        if (left >= right || top >= bottom) break;
      }
      return false;
    },
    play() {
      registeredScene = undefined;
      current = undefined;
      freeze(false);
      adapter.draw();
    },
  };
  parent.dispatchEvent(new CustomEvent('copy-ready', { detail: bridge }));
  return bridge;
}
export type Preview = ReturnType<typeof connectPreview>;
