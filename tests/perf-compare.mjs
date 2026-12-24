// Node：node tests/perf-compare.mjs 修改前.md 修改後.md（舊的 .json 也能讀，可以混用）
// 比較手機用 ?performance 下載的兩份量測結果：先檢查條件是否相同，再依段落列出差異，最後看長時間有沒有變慢。做法見 tests/performance.md。
import fs from 'node:fs';
import { parseReport } from '../js/perf-report.js';

// 處理器探針、FPS 等取頭尾各四分之一的中位數，看發熱與長時間變化。用中位數，進關那一下才不會拉高開頭
export function trend(seconds, key) {
  const v = seconds.filter(s => typeof s[key] === 'number' && !/^(menu|pause)\|/.test(s.key)).map(s => s[key]), n = Math.floor(v.length / 4);
  if (!n) return null;
  const median = a => a.sort((x, y) => x - y)[a.length >> 1];
  return { start: median(v.slice(0, n)), end: median(v.slice(-n)) };
}
// 會讓兩份不能直接比的條件
export function conditionIssues(a, b) {
  const out = [], check = (name, x, y) => { if (JSON.stringify(x ?? null) !== JSON.stringify(y ?? null)) out.push(`${name}不同：${JSON.stringify(x ?? null)} → ${JSON.stringify(y ?? null)}`); };
  check('顯示卡', a.meta.gl?.renderer, b.meta.gl?.renderer);
  check('畫布大小', a.meta.canvas, b.meta.canvas);
  check('像素比', a.meta.pixelRatio, b.meta.pixelRatio);
  check('診斷模式', [a.meta.mode, a.meta.sampling?.categories], [b.meta.mode, b.meta.sampling?.categories]);
  check('環境', a.meta.environment, b.meta.environment);
  if (a.battery?.start && b.battery?.start) check('充電狀態', a.battery.start.charging, b.battery.start.charging);
  const p = trend(a.seconds, 'cpuProbeMs'), q = trend(b.seconds, 'cpuProbeMs');
  if (p && q && Math.abs(q.start / p.start - 1) > .15) out.push(`開始時的處理器速度差 ${((q.start / p.start - 1) * 100).toFixed(0)}%，可能一次已經發熱`);
  if (a.meta.code && b.meta.code && JSON.stringify(a.meta.code.files) === JSON.stringify(b.meta.code.files)) out.push('兩份的程式檔大小完全相同，可能是同一版');
  for (const [name, d] of [['修改前', a], ['修改後', b]]) if (d.summary.measuredSec < 50) out.push(`${name}只記錄 ${d.summary.measuredSec} 秒，太短`);
  return out;
}
const ROWS = [
  ['FPS', s => s.fps, true], ['影格 P95 ms', s => s.frameMs.p95], ['影格 P99 ms', s => s.frameMs.p99], ['每分鐘超過 50 ms', s => s.seconds ? s.long50 / s.seconds * 60 : null],
  ['CPU 平均 ms', s => s.cpuMs.mean], ['CPU P99 ms', s => s.cpuMs.p99], ['　模擬', s => s.cpuMs.sim], ['　鏡子', s => s.cpuMs.mirrors], ['　主畫面', s => s.cpuMs.main],
  ['GPU 平均 ms', s => s.gpuTotalMs?.mean], ['繪製次數', s => s.draws.mean], ['三角形', s => s.triangles.mean],
  ['左鏡 Hz', s => s.mirrors.mirL?.hz, true], ['右鏡 Hz', s => s.mirrors.mirR?.hz, true], ['圓鏡 Hz', s => s.mirrors.mirC?.hz, true],
];
const f = v => typeof v === 'number' ? (Math.abs(v) >= 1000 ? Math.round(v).toLocaleString('en') : +v.toFixed(2)) : 'N/A';
function row(name, x, y, higherIsBetter = false) {
  if (typeof x !== 'number' && typeof y !== 'number') return null;
  const change = typeof x === 'number' && typeof y === 'number' && x ? (y / x - 1) * 100 : null;
  const verdict = change === null || Math.abs(change) < 5 ? '' : (change > 0) === higherIsBetter ? '較好' : '較差';
  return `${name}：${f(x)} → ${f(y)}${change === null ? '' : `（${change > 0 ? '+' : ''}${change.toFixed(1)}%${verdict ? ' ' + verdict : ''}）`}`;
}
export function compare(a, b) {
  const out = [], issues = conditionIssues(a, b), sum = d => new Map(d.summary.segments.map(s => [s.key, s])), A = sum(a), B = sum(b);
  out.push(issues.length ? '⚠ 條件檢查\n' + issues.map(x => '- ' + x).join('\n') : '條件檢查：相同');
  const files = [a, b].map(d => d.meta.code?.files);
  if (files[0] && files[1]) { const diff = [...new Set([...Object.keys(files[0]), ...Object.keys(files[1])])].filter(k => files[0][k] !== files[1][k]); if (diff.length) out.push('大小不同的程式檔：' + diff.join('、')); }
  for (const key of A.keys()) if (B.has(key) && !/^(menu|pause)\|/.test(key)) {
    const x = A.get(key), y = B.get(key);
    out.push(`\n【${key}】${x.seconds} 秒 → ${y.seconds} 秒`, ...ROWS.map(([n, get, up]) => row(n, get(x), get(y), up)).filter(Boolean));
  }
  const only = [...A.keys(), ...B.keys()].filter(k => A.has(k) !== B.has(k)); if (only.length) out.push('\n只有一份有的段落：' + only.join('、'));
  out.push('\n【記憶體與載入】', ...[
    row('JS Heap 最高 MB', a.resources.max.heapMiB || null, b.resources.max.heapMiB || null), row('主記憶體頂點資料 MB', a.memoryEstimate?.mainMemoryArraysMiB, b.memoryEstimate?.mainMemoryArraysMiB),
    row('顯示記憶體估計 MB', a.memoryEstimate?.totalMiB, b.memoryEstimate?.totalMiB), row('貼圖數', a.resources.max.textures, b.resources.max.textures), row('幾何數', a.resources.max.geometries, b.resources.max.geometries),
    row('程式下載完 ms', a.startup?.modulesMs, b.startup?.modulesMs), row('開頁到可操作 ms', a.startup?.readyMs, b.startup?.readyMs), row('第一次進關 ms', a.loads[0]?.ms, b.loads[0]?.ms)].filter(Boolean));
  out.push('\n【長時間變化】開頭四分之一 → 最後四分之一');
  for (const [name, d] of [['修改前', a], ['修改後', b]]) {
    const parts = [['FPS', 'fps'], ['CPU ms', 'work'], ['處理器探針 ms', 'cpuProbeMs'], ['Heap MB', 'heapMiB']].map(([n, k]) => { const t = trend(d.seconds, k); return t && `${n} ${f(t.start)} → ${f(t.end)}`; }).filter(Boolean);
    const probe = trend(d.seconds, 'cpuProbeMs'), e = d.battery;
    if (e?.start && e?.end) parts.push(`電量 ${Math.round(e.start.level * 100)}% → ${Math.round(e.end.level * 100)}%`);
    if (d.geometry?.contextResets) parts.push(`顯示卡重置 ${d.geometry.contextResets} 次`);
    if (probe && probe.end / probe.start > 1.15) parts.push('處理器變慢超過 15%，多半是發熱降頻');
    out.push(`${name}：${parts.join('・') || '沒有資料'}`);
  }
  return out.join('\n');
}
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replaceAll('\\', '/').split('/').at(-1))) {
  const [, , x, y] = process.argv;
  if (!x || !y) { console.error('用法：node tests/perf-compare.mjs 修改前.md 修改後.md'); process.exitCode = 1; }
  else console.log(compare(...[x, y].map(p => parseReport(fs.readFileSync(p, 'utf8')))));
}