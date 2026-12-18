import ko from './ko.json';
import type { Adapter } from 'game-text-editor/preview';

const translator: Adapter['translator'] = {};
function t(key: keyof typeof ko, params: Record<string, number> = {}) {
  const text = ko[key].replace(/\{(\w+)\}/g, (_, name) => String(params[name]));
  return translator.mark?.(key, text, params) ?? text;
}

const stars = [[36,44], [126,90], [194,90], [284,44], [260,176], [160,252], [60,176]];
const action = document.querySelector<HTMLButtonElement>('#action')!;
let count = -1;
let mistake = false;

function draw() {
  const intro = count < 0;
  const won = count === stars.length;
  document.querySelector('small')!.textContent = t(won ? 'discover' : 'region');
  document.querySelector('h1')!.textContent = intro ? t('title') : won ? t('done') : t('progress', { count });
  document.querySelector('p')!.textContent = intro ? t('intro') : won ? t('goodnight') :
    mistake ? t('tryAgain', { next: count + 1 }) : t('instruction');
  action.textContent = t(intro ? 'start' : 'replay');
  document.querySelector('#fox')!.classList.toggle('awake', won);
  const path = stars.slice(0, Math.max(0, count));
  if (won) path.push(stars[0]);
  document.querySelector('#trace')!.setAttribute('points', path.join(' '));
  document.querySelector('#stars')!.replaceChildren(...stars.map(([x, y], i) => {
    const button = document.createElement('button');
    button.style.left = x / 320 * 100 + '%';
    button.style.top = y / 300 * 100 + '%';
    button.disabled = intro || won || i < count;
    if (intro || won) button.className = 'spark';
    else {
      button.textContent = String(i + 1);
      button.setAttribute('aria-label', t('star', { number: i + 1 }));
      if (i < count) button.className = 'lit';
      button.onclick = () => {
        mistake = i !== count;
        if (!mistake) count++;
        draw();
      };
    }
    return button;
  }));
  return 'main';
}

action.onclick = () => { count = 0; mistake = false; draw(); };
draw();

if (import.meta.env.DEV && import.meta.env.MODE === 'editor' && window !== parent) {
  const { connectPreview } = await import('game-text-editor/preview');
  connectPreview({
    id: 'constellation-example', name: '별을 잇는 밤', catalog: ko, translator,
    scenes: [
      { id: 'start', group: '별자리', label: '첫 화면' },
      { id: 'play', group: '별자리', label: '별 잇기' },
      { id: 'mistake', group: '별자리', label: '순서 안내' },
      { id: 'win', group: '별자리', label: '완성' },
    ],
    freeze() {}, // This game has no timer or simulation.
    draw(scene) {
      if (scene) {
        count = scene === 'start' ? -1 : scene === 'win' ? stars.length : 2;
        mistake = scene === 'mistake';
      }
      return draw();
    },
  });
}
