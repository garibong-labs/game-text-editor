import type { Preview, Usage } from './preview';
import { blankKeys, problem, missingGlyphs, variables } from './validation.mjs';

type Catalog = Record<string, string>;
type Snapshot = { values: Catalog; reference: Catalog; revision: string; fonts?: {primary: string; fallback: string}; rebuilt?: boolean; warning?: string };
const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const button = (id: string) => el<HTMLButtonElement>(id);
const select = (id: string) => el<HTMLSelectElement>(id);
const frame = document.querySelector('iframe')!;
const dialog = document.querySelector('dialog')!;
const input = el<HTMLTextAreaElement>('value');
const search = el<HTMLInputElement>('search');
const check = el<HTMLInputElement>('check');
const filter = select('filter');
const list = el('list');
const loading = el('loading');

function row(text: string, run: () => void, css: string, note = '') {
  const item = document.createElement('button');
  item.className = css;
  item.onclick = run;
  const label = document.createElement('span');
  label.textContent = text;
  item.title = text;
  item.append(label);
  if (note) {
    const small = document.createElement('small');
    small.textContent = note;
    item.append(small);
  }
  return item;
}

let noticeTimer: number;
function notice(text: string) {
  el('notice').textContent = text;
  el('notice').hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = window.setTimeout(() => el('notice').hidden = true, 4000);
}

function sizeFrame() {
  const [width, height] = select('size').value.split(' × ').map(Number);
  const stage = el('stage');
  const scale = Math.min(1, stage.clientWidth / width, stage.clientHeight / height);
  Object.assign(frame.style, { width: width + 'px', height: height + 'px', transform: 'scale(' + scale + ')' });
}
new ResizeObserver(sizeFrame).observe(el('stage'));


async function catalog(payload?: unknown): Promise<Snapshot> {
  const response = await fetch('/api/catalog', payload ? {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  } : {});
  const result = await response.json();
  if (!response.ok) throw Error(result.error);
  return result;
}

function launch(preview: Preview, snapshot: Snapshot) {
  const keys = Object.keys(snapshot.values);
  const values = { ...snapshot.values };
  const { scenes, id } = preview;
  if (!scenes.length) throw Error('Register at least one preview scene.');
  for (const s of scenes) {
    for (const k of s.keys) {
      if (!Object.hasOwn(values, k)) throw Error(`Unknown key in scene ${s.id}: ${k}`);
    }
  }
  const locations = (k: string) => scenes.filter(s => s.keys.includes(k));
  const storageKey = 'text-editor:' + id;
  let reviewed: Catalog = {};
  let scene = scenes[0], key = '', byText = false, playing = false, busy = false;
  let manual = false;
  let visible: Usage[] = [];
  const changed = (k: string) => values[k] !== snapshot.values[k];
  const done = (k: string) => reviewed[k] === values[k];
  const invalid = (k: string) => problem(values[k], snapshot.values[k]);
  // Keep raw drafts editable and persisted, but never feed invalid placeholders to the game.
  const previewValues = () => Object.fromEntries(keys.map(k => [k, invalid(k) ? snapshot.values[k] : values[k]]));
  const glyphs = (k: string) => missingGlyphs(values[k], snapshot.fonts);
  const changes = () => Object.fromEntries(keys.filter(changed).map(k => [k, values[k]]));
  let pendingBackup: string | null = null;
  let storageLoaded = false;
  try {
    const stored = localStorage.getItem(storageKey);
    const saved = JSON.parse(stored || '{}');
    reviewed = saved.reviewed ?? {};
    if (saved.revision === snapshot.revision) {
      for (const k of keys) if (typeof saved.changes?.[k] === 'string') values[k] = saved.changes[k];
      scene = scenes.find(s => s.id === saved.scene) ?? scene;
      if (keys.includes(saved.key)) {
        key = saved.key;
        if (!scene.keys.includes(key)) scene = locations(key)[0] ?? scene;
      }
    } else if (saved.changes && Object.keys(saved.changes).length) {
      pendingBackup = stored;
    }
    storageLoaded = true;
  } catch { notice('검토 기록을 읽을 수 없어 초안을 자동 저장하지 않습니다.'); }
  const persist = () => {
    if (!storageLoaded) return;
    try {
      // A smaller write could overwrite the only copy even when the backup exceeds quota.
      if (pendingBackup !== null) {
        localStorage.setItem(storageKey + ':backup', pendingBackup);
        pendingBackup = null;
        notice('원본 파일이 바뀌어 이전 초안을 브라우저에 따로 보관했어요.');
      }
      localStorage.setItem(storageKey, JSON.stringify({ revision: snapshot.revision, reviewed, changes: changes(), scene: scene.id, key }));
    } catch {
      notice(pendingBackup !== null ? '이전 초안을 백업하지 못해 그대로 보관했습니다. 새 편집 내용은 파일에 저장해 주세요.' :
        '브라우저에 초안을 보관할 수 없습니다. 파일에 저장해 주세요.');
    }
  };
  el('project').textContent = preview.name;
  frame.style.visibility = 'visible';
  loading.hidden = true;
  sizeFrame();

  function entry(k: string) {
    const state = invalid(k) || glyphs(k) ? 'invalid' : changed(k) ? 'changed' : done(k) ? 'done' : '';
    const item = row(values[k] || k, () => pick(k), 'item entry ' + state + (key === k ? ' active' : ''));
    item.dataset.key = k;
    item.title = values[k] + ' · ' + k;
    return item;
  }
  function navigation(scroll = false) {
    button('byText').setAttribute('aria-pressed', String(byText));
    button('byScene').setAttribute('aria-pressed', String(!byText));
    filter.hidden = !byText;
    const section = (label: string) => {
      const title = document.createElement('div');
      title.className = 'section';
      title.textContent = label;
      list.append(title);
    };
    const top = list.scrollTop;
    list.replaceChildren();
    if (byText) {
      const query = search.value.trim().toLowerCase();
      const matches = keys.filter(k => {
        if (![values[k], snapshot.values[k], snapshot.reference[k], k].some(v => v?.toLowerCase().includes(query))) return false;
        switch (filter.value) {
          case 'changed': return changed(k);
          case 'pending': return !done(k);
          case 'done': return done(k);
          case 'unused': return !locations(k).length;
          case 'warning': return invalid(k) || glyphs(k);
          default: return true;
        }
      });
      section(matches.length + '개 문구');
      list.append(...matches.map(entry));
    } else {
      let group = '';
      for (const s of scenes) {
        if (s.group !== group) section(group = s.group);
        const item = row(s.label, () => open(s), 'item scene' + (s === scene ? ' active' : ''), String(s.keys.length));
        item.dataset.scene = s.id;
        list.append(item);
      }
    }
    list.scrollTop = top;
    if (scroll) list.querySelector('.active')?.scrollIntoView({ block: 'nearest' });
  }

  function inspect(scroll = true, typing = false) {
    const target = preview.highlight(key, scroll);
    const places = locations(key);
    if (scroll) document.querySelector('.inspector')!.scrollTop = 0;
    if (!typing) input.value = values[key];
    input.disabled = check.disabled = playing;
    check.checked = done(key);
    el('key').textContent = key;
    el('status').textContent = changed(key) ? '수정함' : done(key) ? '검토 완료' : '미검토';
    button('restore').disabled = !changed(key) || playing;
    el('english').textContent = snapshot.reference[key];
    const missing = glyphs(key);
    el('warning').textContent = [
      invalid(key), missing && '저장 시 폰트 재생성 필요 · ' + missing,
      preview.clipped() && '현재 화면에서 글자가 영역을 벗어납니다.',
    ].filter(Boolean).join('\n');
    el('params').replaceChildren(...variables(snapshot.values[key]).map((token: string) => {
      const sample = target?.params[token.slice(1, -1)];
      const insert = row(token + (sample != null ? ' = ' + sample : ''), () => {
        input.setRangeText(token, input.selectionStart, input.selectionEnd, 'end');
        input.dispatchEvent(new Event('input'));
        input.focus();
      }, 'chip');
      insert.disabled = playing;
      return insert;
    }));
    const label: Record<string,string> = { 'aria-label': '접근성 안내', 'document.title': '브라우저 탭 제목', title: '도움말', content: '문서 설명' };
    el('output').textContent = target && (target.attribute || Object.keys(target.params).length)
      ? (target.attribute ? label[target.attribute] ?? target.attribute : '표시 예시') + ' · ' + target.value : '';
    el('usageTitle').textContent = '사용 화면 · ' + places.length;
    el('places').replaceChildren(...places.map(s => row(s.group + ' / ' + s.label, () => open(s, key), 'chip' + (s === scene ? ' active' : ''))));
    if (!places.length) el('places').textContent = '등록된 화면에서 사용 위치를 찾지 못했습니다.';
    el('drawing').hidden = playing;
    const local = playing ? [] : [...new Set(visible.map(v => v.key))];
    el('total').textContent = String(local.length);
    el('visible').replaceChildren(...local.map(k => {
      const item = entry(k);
      const attribute = visible.find(t => t.key === k)?.attribute;
      if (attribute) {
        const badge = document.createElement('small');
        badge.textContent = label[attribute] ?? attribute;
        item.append(badge);
      }
      return item;
    }));
    el('count').textContent = keys.filter(done).length + ' / ' + keys.length;
    const progress = el<HTMLProgressElement>('progress');
    progress.max = keys.length;
    progress.value = keys.filter(done).length;
    const count = keys.filter(changed).length;
    button('save').textContent = '변경 확인 · ' + count;
    button('save').disabled = button('undo').disabled = !count;
    button('edit').setAttribute('aria-pressed', String(!playing));
    button('play').setAttribute('aria-pressed', String(playing));
    button('play').disabled = Boolean(scene.static);
    el('caption').textContent = playing ? '플레이 중 · 편집을 누르면 이 화면이 멈춥니다' :
      (manual ? '플레이 중 멈춘 화면' : scene.group + ' / ' + scene.label) + '　·　수정할 문구를 클릭하세요';
    navigation(scroll);
    persist();
  }
  function open(s: typeof scene, selected?: string) {
    playing = false;
    manual = false;
    scene = s;
    visible = preview.show(previewValues(), s.id);
    key = selected ?? visible.find(t => !t.attribute)?.key ?? s.keys[0] ?? keys[0];
    inspect();
  }
  function pick(k: string) {
    if (playing) {
      playing = false;
      visible = preview.show(previewValues());
    }
    if (!visible.some(t => t.key === k)) {
      const destination = locations(k)[0];
      if (destination) return open(destination, k);
    }
    key = k;
    inspect();
  }
  preview.pick = pick;
  button('play').onclick = () => {
    if (playing) return;
    manual = true;
    playing = true;
    inspect(false);
    preview.play();
    frame.focus();
  };
  button('edit').onclick = () => {
    if (!playing) return;
    playing = false;
    visible = preview.show(previewValues());
    if (!visible.some(t => t.key === key)) key = visible[0]?.key ?? key;
    inspect();
  };
  button('byScene').onclick = () => { byText = false; search.value = ''; navigation(true); };
  button('byText').onclick = () => { byText = true; navigation(true); };
  search.oninput = () => { if (!byText) filter.value = 'all'; byText = true; navigation(); list.scrollTop = 0; };
  filter.onchange = () => { navigation(); list.scrollTop = 0; };
  check.onchange = () => {
    if (check.checked) reviewed[key] = values[key]; else delete reviewed[key];
    inspect(false);
  };
  button('next').onclick = () => {
    const index = keys.indexOf(key) + 1;
    const next = keys.slice(index).concat(keys.slice(0, index)).find(k => !done(k));
    if (next) pick(next); else notice('모든 문구를 검토했습니다.');
  };
  function redraw(typing = false) {
    playing = false;
    visible = preview.show(previewValues());
    inspect(false, typing);
  }
  input.oninput = () => { values[key] = input.value; redraw(true); };
  button('restore').onclick = () => { values[key] = snapshot.values[key]; redraw(); };
  button('undo').onclick = () => {
    if (window.confirm('저장하지 않은 변경을 모두 되돌릴까요?')) {
      Object.assign(values, snapshot.values);
      redraw();
    }
  };
  button('cancel').onclick = button('close').onclick = () => dialog.close();
  dialog.oncancel = e => { if (busy) e.preventDefault(); };
  button('save').onclick = () => {
    const dirty = keys.filter(changed);
    el('dialogTitle').textContent = '변경 내용 · ' + dirty.length + '건';
    const blanks = blankKeys(values).filter(k => !changed(k));
    el('diff').replaceChildren(...[...blanks, ...dirty].map(k => {
      const block = document.createElement('div');
      block.className = 'change';
      const name = row(k + (invalid(k) ? ' · ' + invalid(k) : ''), () => { dialog.close(); pick(k); }, 'link');
      block.append(name);
      if (!changed(k)) return block;
      const pair = document.createElement('div');
      const before = document.createElement('del'), after = document.createElement('ins');
      before.textContent = snapshot.values[k];
      after.textContent = values[k];
      pair.append(before, after);
      block.append(pair);
      return block;
    }));
    const blocked = blanks.length > 0 || dirty.some(invalid);
    button('confirm').disabled = blocked;
    el('message').textContent = blocked ? '표시된 문구를 확인하세요. 키를 누르면 이동합니다.' :
      keys.some(glyphs) ? '현재 폰트에 없는 글자가 있어 폰트 파일도 다시 생성합니다.' : '';
    dialog.showModal();
  };
  button('confirm').onclick = async () => {
    busy = true;
    for (const b of dialog.querySelectorAll('button')) b.disabled = true;
    button('confirm').textContent = '저장 중…';
    try {
      snapshot = await catalog({ revision: snapshot.revision, changes: changes() });
      dialog.close();
      redraw();
      if (snapshot.warning) {
        notice(snapshot.warning);
        return;
      }
      if (snapshot.rebuilt) {
        // Reload the iframe to pick up the regenerated WOFF2 files.
        frame.contentWindow!.location.reload();
      }
      notice(snapshot.rebuilt ? '문구와 폰트를 저장했습니다.' : '문구를 저장했습니다.');
    } catch (error) {
      el('message').textContent = String(error);
    } finally {
      busy = false;
      for (const b of dialog.querySelectorAll('button')) b.disabled = false;
      button('confirm').textContent = '파일에 저장';
    }
  };
  select('size').onchange = sizeFrame;
  preview.fontsLoaded = () => { if (!playing) inspect(false, true); };
  preview.resized = () => { if (!playing) redraw(true); };
  open(scene, key || undefined);
}

const waiting = window.setTimeout(() => {
  loading.textContent = '게임 연결을 기다리고 있습니다. 미리보기 코드와 브라우저 콘솔을 확인하세요.';
}, 15000);
window.addEventListener('copy-error', () => {
  clearTimeout(waiting);
  loading.textContent = '미리보기를 시작하지 못했습니다. 게임 초기화 설정을 확인하세요.';
});
window.addEventListener('copy-ready', async event => {
  clearTimeout(waiting);
  try { launch((event as CustomEvent<Preview>).detail, await catalog()); }
  catch (error) { loading.hidden = false; loading.textContent = String(error); }
});
sizeFrame();
frame.src = '/index.html?preview';
