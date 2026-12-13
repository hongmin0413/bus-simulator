// 效能診斷開關：網址加 ?performance（精簡）或 ?performance=detail（另開分類統計與詳細頁）。
// 沒加時 perf 是 null，main.js、view.js 的掛勾都用 perf?.… 跳過，不載入診斷模組、不建 GPU query、不更新 DOM
const q = new URLSearchParams(location.search);
const flag = q.has('performance') ? q.get('performance') : null;
export const perfMode = flag === null ? null : flag === 'detail' ? 'detail' : 'compact';
export let perf = null;
if (perfMode) {
  try { perf = await (await import('./perf-core.js')).createPerf(perfMode, q); }
  catch (error) { console.error('效能診斷載入失敗', error); }   // 診斷壞了不能讓遊戲跟著壞
}