// 開機：產生關卡卡片（levels.js），綁定操作說明，再載入主程式。
import { $ } from './config.js';
import './levels.js';   // 主程式載入失敗時，選單仍有卡片

const box = $('levels'), sub = $('levelsSub');
const ld = $('loading'), cover = $('levelLoading');   // cover：開頁時的全畫面「載入中…」，跟進關時同一個
addEventListener('app-ready', () => {
  for (const el of [...box.children, ...sub.children]) {
    if ('disabled' in el) el.disabled = false;
    el.querySelectorAll('button').forEach((b) => { b.disabled = false; });
  }
  box.classList.remove('busy'); sub.classList.remove('busy');
  cover.hidden = true;
}, { once: true });

const openHelp = () => { $('help').hidden = false; $('help').querySelector('.card').scrollTop = 0; };
$('helpBtn').addEventListener('click', openHelp);
$('mHelp').addEventListener('click', openHelp);
$('helpClose').addEventListener('click', () => { $('help').hidden = true; });
$('help').addEventListener('click', (e) => { if (e.target === $('help')) $('help').hidden = true; });

// 等選單畫出來之後再載入主程式。只有 import 拒絕才顯示失敗。
requestAnimationFrame(() => setTimeout(() => import('./main.js').catch((error) => {
  cover.hidden = true;   // 失敗時拿掉遮罩，選單上顯示「載入失敗」，仍可開操作說明
  ld.hidden = false;
  ld.textContent = '載入失敗';
  console.error(error);
}), 0));