// 大型靜態幾何上傳顯示卡後，主記憶體只留壓縮檔。顯示卡重置（手機切到背景常見）時解壓縮，再讓 Three.js 重新上傳。
const MIN = 262144;   // 小於 256 KB 的不值得壓縮
const parked = new Map(), queue = [];   // 緩衝區物件 → { Type, data }
let worker = null, busy = false, lost = false, restoring = 0, nextId = 0;
const waiting = new Map();
const supported = typeof Worker === 'function' && typeof CompressionStream === 'function' && typeof DecompressionStream === 'function';
// 壓縮放在背景執行緒，不佔用畫面的時間；全部做完就關掉
const SOURCE = `onmessage = async ({ data: { id, bytes, pack } }) => {
  try {
    const stream = pack ? new CompressionStream('deflate-raw') : new DecompressionStream('deflate-raw');
    const out = await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer();
    postMessage({ id, out }, [out]);
  } catch (error) { postMessage({ id, error: String(error) }); }
};`;
function run(bytes, pack) {
  if (!worker) {
    const url = URL.createObjectURL(new Blob([SOURCE], { type: 'text/javascript' }));
    worker = new Worker(url);
    URL.revokeObjectURL(url);
    worker.onmessage = ({ data }) => { const w = waiting.get(data.id); waiting.delete(data.id); data.error ? w.reject(new Error(data.error)) : w.resolve(data.out); };
    worker.onerror = () => { for (const w of waiting.values()) w.reject(new Error('worker')); waiting.clear(); };
  }
  return new Promise((resolve, reject) => { waiting.set(++nextId, { resolve, reject }); worker.postMessage({ id: nextId, bytes, pack }); });
}
function closeWorker() { if (!busy && !restoring && worker) { worker.terminate(); worker = null; } }

// 一次壓一個，暫存最多一份。中途顯示卡重置就放棄，原始陣列還在。
async function drain() {
  if (busy) return;
  busy = true;
  try {
    while (queue.length && !lost && !restoring) {
      const buffer = queue.shift(), { array, version } = buffer;
      if (parked.has(buffer)) continue;
      const data = await run(array, true);
      if (lost || restoring || buffer.array !== array || buffer.version !== version) continue;
      parked.set(buffer, { Type: array.constructor, data });
      buffer.array = new array.constructor(0);
    }
  } catch (error) { queue.length = 0; console.warn('幾何壓縮失敗，保留原始資料', error); }
  busy = false;
  closeWorker();
}
// 上傳完成才排入壓縮。網格之後不可再改頂點、索引，也不可 dispose。
export function parkAfterUpload(geometry) {
  if (!supported) return;
  for (const attribute of [geometry.index, ...Object.values(geometry.attributes)]) {
    const buffer = attribute.isInterleavedBufferAttribute ? attribute.data : attribute;
    if (buffer.array.byteLength < MIN) continue;
    buffer.onUpload(() => { if (!queue.includes(buffer)) queue.push(buffer); setTimeout(drain, 0); });
  }
}
// 還沒解壓縮完時不可以繪製，否則會把空資料送進顯示卡
export const geometryReady = () => !restoring;
// 給效能診斷匯出：壓縮了幾份、佔多少、重置過幾次、最近一次等多久
let resetAt = 0, restoreMs = null;
export function parkStats() {
  let bytes = 0; for (const { data } of parked.values()) bytes += data.byteLength;
  return { supported, parked: parked.size, compressedMiB: +(bytes / 1048576).toFixed(2), contextResets: contextEpoch, lastRestoreMs: restoreMs };
}
export let contextEpoch = 0;   // 每次重置加一：重置前取得的擴充功能物件全部失效，要重新取得
export function watchContext(canvas) {
  canvas.addEventListener('webglcontextlost', () => {
    lost = true; queue.length = 0; resetAt = performance.now();
    for (const [buffer, { Type, data }] of parked) {
      restoring++;
      run(data, false).then((out) => { buffer.array = new Type(out); parked.delete(buffer); restoring--; restoreMs = Math.round(performance.now() - resetAt); closeWorker(); },
        (error) => { console.error(error); location.reload(); });   // 沒有資料就畫不出街景，只能重新載入
    }
  });
  canvas.addEventListener('webglcontextrestored', () => { lost = false; contextEpoch++; });
}