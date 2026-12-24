// 效能量測結果與 .md 報告互轉（不碰 DOM、WebGL）：頂部摘要表、長格與錯誤明細、底部完整原始 JSON。遊戲的下載按鈕、tests/perf-report.mjs、tests/perf-compare.mjs 共用
const NA = 'N/A';
const num = (v, d = 2) => (typeof v === 'number' && Number.isFinite(v) ? +v.toFixed(d) : NA);
const cell = (v) => String(v ?? NA).replace(/\s*[\r\n]+\s*/g, ' ').replaceAll('|', '\\|');
const table = (head, rows) => [head, head.map(() => '---'), ...rows].map((r) => '| ' + r.map(cell).join(' | ') + ' |').join('\n');
const STATE = { drive: '手動駕駛', fsd: 'FSD', pause: '暫停', menu: '選單' };
const PASS = { main: '主畫面', mirL: '左後照鏡', mirR: '右後照鏡', mirC: '圓鏡', monitor: '倒車畫面', overlay: '鏡面疊圖' };
const segName = (key) => { const [state, level, speed] = String(key).split('|'); return [STATE[state] ?? state, level, speed].filter(Boolean).join(' '); };
const mmss = (s) => (typeof s === 'number' ? `${Math.floor(s / 60)} 分 ${Math.round(s % 60)} 秒` : NA);
function taiwanTime(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? NA : new Date(d.getTime() + 8 * 3600e3).toISOString().slice(0, 19).replace('T', ' ') + '（台灣時間）';
}
function batteryText(b) {
  if (!b?.start || !b?.end) return typeof b === 'string' ? b : NA;
  const pct = (x) => Math.round(x.level * 100), diff = pct(b.end) - pct(b.start);
  return `${pct(b.start)}% → ${pct(b.end)}%（${diff > 0 ? '+' : ''}${diff}%，${b.end.charging ? '充電中' : '未充電'}）`;
}

// 原始 JSON：第一層每個欄位一行，summary 再拆一層，物件陣列（seconds、segments、longFrames…）每筆一行。seconds 每秒剛好一行，切片時不會斷在一秒中間
function compactJson(data) {
  const value = (v, nested) => {
    if (Array.isArray(v) && v.some((x) => x && typeof x === 'object')) return '[\n' + v.map((x) => JSON.stringify(x) ?? 'null').join(',\n') + '\n]';
    if (nested && v && typeof v === 'object' && !Array.isArray(v)) return object(v, false);
    return JSON.stringify(v);
  };
  const object = (o, nested) => '{\n' + Object.entries(o).filter(([, v]) => v !== undefined).map(([k, v]) => JSON.stringify(k) + ': ' + value(v, nested && k === 'summary')).join(',\n') + '\n}';
  return object(data, true);
}

export function reportMarkdown(data) {
  const { meta = {}, summary = {}, resources: res = {} } = data, segs = summary.segments ?? [], long = summary.longFrames ?? data.longFrames ?? [], errors = data.errors ?? [];
  const total = (get) => segs.reduce((a, s) => a + (get(s) ?? 0), 0);
  const active = segs.filter((s) => s.state === 'drive' || s.state === 'fsd'), activeSec = active.reduce((a, s) => a + s.seconds, 0);
  const avg = (get) => (activeSec ? num(active.reduce((a, s) => a + (get(s) ?? 0) * s.seconds, 0) / activeSec) : NA);
  const out = [];
  out.push(`# 效能量測結果：${meta.level ?? ''} ${meta.levelName ?? ''}`.trimEnd(), '', '## 摘要', '', table(['項目', '內容'], [
    ['測試時間', taiwanTime(meta.time)],
    ['關卡', `${meta.level ?? NA} ${meta.levelName ?? ''}`.trimEnd()],
    ['模式', active.map((s) => segName(s.key)).join('、') || NA],
    ['量測總時長', `${mmss(summary.measuredSec)}（${num(summary.measuredSec)} 秒）`],
    ['電量變化', batteryText(data.battery)],
    ['行駛平均 FPS', avg((s) => s.fps)],
    ['行駛 cpuMs 平均／最大', `${avg((s) => s.cpuMs?.mean)}／${active.length ? num(Math.max(...active.map((s) => s.cpuMs?.max ?? 0))) : NA} ms`],
    ['droppedMs 合計', `${num(total((s) => s.sim?.droppedMs), 1)} ms`],
    ['長格（全部段落）', `>33 ms：${total((s) => s.long33)} 格、>50 ms：${total((s) => s.long50)} 格`],
    ['errors 數量', errors.length],
    ['環境', meta.environment],
    ['瀏覽器', meta.userAgent],
    ['顯示卡', meta.gl?.renderer],
    ['處理器核心／記憶體', `${meta.hardware?.cores ?? NA} 核／${meta.hardware?.memoryGiB ?? NA} GiB`],
    ['畫布／畫面／像素比', `${meta.canvas?.join('×') ?? NA}／${meta.viewport?.join('×') ?? NA}／${meta.pixelRatio ?? NA}`],
    ['GPU 計時', meta.gpuTimer ? `${meta.gpuTimer.status}（${meta.gpuTimer.reason}）` : NA],
    ['網址', meta.url],
  ]));
  out.push('', '「行駛」是手動駕駛與 FSD 段落依時間加權，不含暫停與選單。', '', '## 各段落', '', table(
    ['段落', '秒數', '格數', '平均 FPS', '影格 P95／P99／最大 ms', '>33 ms', '>50 ms', 'droppedMs', 'cpuMs 平均', 'cpuMs P95／P99', 'cpuMs 最大', '模擬／鏡子／主畫面／其他 ms', 'GPU 平均 ms'],
    segs.map((s) => [segName(s.key), s.seconds, s.frames, s.fps, `${num(s.frameMs?.p95)}／${num(s.frameMs?.p99)}／${num(s.frameMs?.max)}`, s.long33, s.long50, s.sim?.droppedMs, s.cpuMs?.mean,
      `${num(s.cpuMs?.p95)}／${num(s.cpuMs?.p99)}`, s.cpuMs?.max, ['sim', 'mirrors', 'main', 'other'].map((k) => num(s.cpuMs?.[k])).join('／'), num(s.gpuTotalMs?.mean)])));
  out.push('', '## 主畫面與後照鏡', '', table(['段落', '鏡頭', 'cpuPerRender ms', 'Draws／次', '三角形／次', '更新 Hz'],
    segs.flatMap((s) => Object.entries(s.passes ?? {}).filter(([, a]) => typeof a === 'object').map(([id, a]) => [segName(s.key), PASS[id] ?? id, a.cpuPerRender, a.drawsPerRender, a.trisPerRender, s.mirrors?.[id]?.hz ?? '—']))));
  out.push('', '## 繪製量與資源', '', table(['段落', 'Draws／格 平均', 'Draws／格 P95', '三角形／格 平均', '三角形／格 P95'],
    segs.map((s) => [segName(s.key), s.draws?.mean, s.draws?.p95, s.triangles?.mean, s.triangles?.p95])), '',
  table(['資源', '開始', '結束', '最高'], [['幾何', 'geometries'], ['貼圖', 'textures'], ['著色器', 'programs'], ['JS Heap MiB', 'heapMiB']].map(([name, k]) => [name, res.start?.[k], res.current?.[k], res.max?.[k]])));
  const fmtAt = (iso) => (iso ? taiwanTime(iso) : NA);
  out.push('', '## 載入耗時', '', table(['項目', '毫秒', '時間'], [['程式下載完', data.startup?.modulesMs, '開頁起算'], ['開頁到可操作', data.startup?.readyMs, '開頁起算'],
    ...(data.loads ?? []).map((l) => [`進關 ${l.level} ${l.name ?? ''}`.trimEnd(), l.ms, fmtAt(l.at)])]));
  if (long.length) {
    out.push('', '## 長格明細', '', `影格間隔或 CPU 工作達 50 ms 的紀錄，共 ${long.length} 筆${summary.longFramesLost ? `，另有 ${summary.longFramesLost} 筆超過上限未保留` : ''}。`, '', table(
      ['第幾秒', '段落', '間隔 ms', 'CPU ms', '模擬', '鏡子', '主畫面', '其他', '步數', 'Draws', '三角形', '公車 x, z, 速度'],
      long.map((f) => [num(f.atMs / 1000, 1), segName(f.key), f.intervalMs, f.workMs, f.simMs, f.mirrorsMs, f.mainMs, f.otherMs, f.steps, f.draws, f.tris, f.busPose?.join(', ')])));
  }
  if (errors.length) out.push('', '## 錯誤紀錄', '', table(['#', '內容'], errors.map((e, i) => [i + 1, typeof e === 'string' ? e : JSON.stringify(e)])));
  out.push('', '## 完整原始資料', '', '`seconds` 每秒一行。', '', '```json', compactJson(data), '```');
  return out.join('\n');
}

// 讀回量測資料：新的 .md 取最後一個 json 區塊，舊的 .json 直接解析
export function parseReport(text) {
  const src = text.replace(/^\uFEFF/, '').replaceAll('\r\n', '\n');
  if (src.trimStart().startsWith('{')) return JSON.parse(src);
  const open = src.lastIndexOf('\n```json\n'), close = src.lastIndexOf('\n```');
  if (open < 0 || close <= open) throw Error('找不到 json 區塊，不是效能量測結果');
  return JSON.parse(src.slice(open + 9, close));
}