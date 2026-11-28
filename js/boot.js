// 開機：先把關卡選單畫出來（只需要 levels.js 與 config.js，很小），選單出現後才載入主程式（three.js、城市、駕訓班場地都在 main.js 那條線上，比較重）。
// 主程式還沒好的時候按了關卡，會記下來，主程式好了自動開始。
import { LEVELS } from './levels.js';
import { $, fmt } from './config.js';

const get = (key, def) => { try { return JSON.parse(localStorage.getItem(key)) ?? def; } catch { return def; } };
const best = get('bus-best2', {});
const stars = (n) => '★'.repeat(n) + '☆'.repeat(3 - n);
const box = $('levels');
LEVELS.forEach((L, n) => {
  const b = document.createElement('button');
  const rec = best[L.name];
  const add = (cls, text) => { const e = document.createElement('span'); e.className = cls; e.textContent = text; b.appendChild(e); };
  add('nm', `${n + 1}. ${L.name}`);
  add('ds', L.desc);
  if (L.school) add('rc', rec ? `最佳 ${rec.score} 分` : '尚未完成　70 分及格');
  else add('rc', rec ? `${stars(rec.stars)}　最佳 $${fmt(rec.money)}` : `尚未完成　三星目標 $${fmt(L.goal)}`);
  b.addEventListener('click', () => {
    window.__pendingStart = n;
    b.classList.add('pending');
    b.querySelector('.rc').textContent = '準備中…（好了會自動開始）';
  });
  box.appendChild(b);
});
// 真的載入失敗才顯示訊息（平常什麼都不顯示）
const fail = () => { const e = $('loading'); e.hidden = false; e.textContent = '載入失敗，請通知工程師'; };
// 等選單畫出來之後再載入主程式
requestAnimationFrame(() => setTimeout(() => import('./main.js').catch(fail), 0));
setTimeout(() => { if (!performance.getEntriesByName('app-ready').length) fail(); }, 15000);
