// 開機：關卡卡片由 HTML 顯示。先綁定操作說明，再載入主程式。
import { $ } from './config.js';

const box = $('levels');
const ld = $('loading');
addEventListener('app-ready', () => {
  for (const button of box.children) button.disabled = false;
  box.classList.remove('busy');
  ld.hidden = true;
}, { once: true });

const openHelp = () => { $('help').hidden = false; $('help').querySelector('.card').scrollTop = 0; };
$('helpBtn').addEventListener('click', openHelp);
$('mHelp').addEventListener('click', openHelp);
$('helpClose').addEventListener('click', () => { $('help').hidden = true; });
$('help').addEventListener('click', (e) => { if (e.target === $('help')) $('help').hidden = true; });

// 等選單畫出來之後再載入主程式。只有 import 拒絕才顯示失敗。
requestAnimationFrame(() => setTimeout(() => import('./main.js').catch((error) => {
  ld.textContent = '載入失敗';
  console.error(error);
}), 0));