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
  const calls: (Usage & { nested: Usage[] })[] = [];
  const prefix = `\uE000${++traceId}:`;
  const token = new RegExp(prefix + '(\\d+)\uE001', 'g');
  const targets: Target[] = [];
  const marker: Marker = (key, value, params) => {
    const resolve = (text: string) => text.replace(token, (match, i) => calls[i]?.value ?? match);
    const nested = [...value.matchAll(token)].flatMap(match => {
      const child = calls[Number(match[1])];
      return child ? [child, ...child.nested] : [];
    });
    const values = Object.fromEntries(Object.entries(params).map(([k, v]) => [k, resolve(String(v))]));
    const index = calls.push({ key, value: resolve(value), params: values, nested }) - 1;
    return prefix + index + '\uE001';
  };
  adapter.translator.mark = marker;
  let scope: string;
  try { scope = adapter.draw(scene, indexing); }
  finally { adapter.translator.mark = undefined; }
  const elements = document.querySelectorAll('body *, head title, head meta[name="description"]');
  for (const element of elements) {
    const include = element.closest(scope);
    element.removeAttribute(keyAttribute);
    function restore(source: string, node?: Text, attribute?: string) {
      let result = '', last = 0;
      const ranges: [Range, number, number][] = [];
      for (const match of source.matchAll(token)) {
        const usage = calls[Number(match[1])];
        if (!usage) continue;
        result += source.slice(last, match.index);
        const start = result.length;
        result += usage.value;
        last = match.index + match[0].length;
        if (!include) continue;
        const range = node ? document.createRange() : undefined;
        if (range) ranges.push([range, start, result.length]);
        targets.push({ ...usage, element, range, attribute });
        for (const child of usage.nested) targets.push({ ...child, element, range, attribute });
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
    for (const node of element.childNodes) {
      if (node instanceof Text && node.data.includes(prefix)) restore(node.data, node, element.tagName === 'TITLE' ? 'document.title' : undefined);
    }
    for (const attr of [...element.attributes]) {
      if (attr.value.includes(prefix)) attr.value = restore(attr.value, undefined, attr.name);
    }
  }
  return targets.sort((a, b) => Number(!!a.attribute) - Number(!!b.attribute));
}

export function connectPreview(adapter: Adapter) {
  const style = document.createElement('style');
  style.textContent = `
    .copy-frozen *, .copy-frozen *::before, .copy-frozen *::after { animation:none!important;transition:none!important }
    .copy-frozen [${keyAttribute}] { cursor: text }
    .copy-outline { position:fixed; pointer-events:none; z-index:99999; border-radius:4px;
      box-shadow:0 0 0 2px #1a4141,0 0 0 4px #5cffda; background:#36ffd61f }
    .copy-outline.hover { box-shadow:0 0 0 2px white; background:#ffffff26 }
  `;
  document.head.append(style);
  function outline(name: string) {
    const node = document.createElement('div');
    node.className = 'copy-outline ' + name;
    node.hidden = true;
    document.body.append(node);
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
  const scenes = adapter.scenes.map(scene => ({
    ...scene, keys: [...new Set(trace(adapter, scene.id, true).map(t => t.key))],
  }));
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
    const owner = (event.target as Element).closest(`[${keyAttribute}]`);
    return targets.find(t => t.range && [...t.range.getClientRects()].some(contains))
      ?? targets.find(t => t.element === owner)
      ?? targets.find(t => t.attribute && t.element.tagName !== 'CANVAS' && contains(t.element.getBoundingClientRect()));
  }
  const refresh = () => { drawBox(selected, current); hover.hidden = true; };
  window.addEventListener('resize', refresh);
  window.addEventListener('scroll', refresh, true);
  document.addEventListener('mousemove', e => { if (!playing) drawBox(hover, hit(e)); });
  document.addEventListener('mouseleave', () => { hover.hidden = true; });
  for (const event of ['pointerdown', 'pointerup', 'click', 'keydown']) {
    document.addEventListener(event, e => {
      if (playing) return;
      e.stopImmediatePropagation();
      if (event !== 'keydown') e.preventDefault();
      if (event === 'pointerdown') {
        const target = hit(e as PointerEvent);
        if (target) { current = target; bridge.pick(target.key); }
      }
    }, true);
  }
  const bridge = {
    id: adapter.id, name: adapter.name, scenes, pick: (_key: string) => {},
    show(values: Record<string, string>, scene?: string): Usage[] {
      freeze(true);
      Object.assign(adapter.catalog, values);
      const scroll = [...document.querySelectorAll('*')].filter(el => el.scrollTop).map(el => [el.className, el.scrollTop] as const);
      // A redraw may replace all DOM nodes. Keep the ordinal within this key and field.
      const prior = scene === undefined ? current : undefined;
      const sameField = (target: Target) => prior && target.key === prior.key && target.attribute === prior.attribute;
      const occurrence = prior ? targets.filter(sameField).indexOf(prior) : -1;
      targets = trace(adapter, scene);
      current = occurrence >= 0 ? targets.filter(sameField)[occurrence] : undefined;
      if (!scene) for (const [name, top] of scroll) {
        const node = document.getElementsByClassName(String(name))[0];
        if (node) node.scrollTop = top;
      }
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
      for (let node: Element | null = current.element; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        const bounds = node.getBoundingClientRect();
        if (/hidden|clip/.test(style.overflowX) && (rect.left < bounds.left - 1 || rect.right > bounds.right + 1)) return true;
        if (/hidden|clip/.test(style.overflowY) && (rect.top < bounds.top - 1 || rect.bottom > bounds.bottom + 1)) return true;
        if (/auto|scroll/.test(style.overflowY)) break;
      }
      return false;
    },
    play() {
      current = undefined;
      freeze(false);
      adapter.draw();
    },
  };
  parent.dispatchEvent(new CustomEvent('copy-ready', { detail: bridge }));
  return bridge;
}
export type Preview = ReturnType<typeof connectPreview>;
