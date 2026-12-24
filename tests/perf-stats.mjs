// Node：node tests/perf-stats.mjs
// 效能診斷的單元測試：已知樣本的分位數、分段與切換、晚回傳的 GPU 結果、GPU 計時器（假的 WebGL：不支援、正常、disjoint、逾時、佇列滿、context lost/restored、query 不洩漏）
globalThis.WebGL2RenderingContext ??= class {};
const { Hist, Ring, exactQuantile, Recorder } = await import('../js/perf-stats.js');
const { GpuTimer } = await import('../js/perf-gpu.js');

let failed = 0, passed = 0;
const check = (name, ok, detail = '') => { if (ok) passed++; else { failed++; console.log('✗ ' + name + (detail ? '：' + detail : '')); } };
const near = (a, b, tol) => Math.abs(a - b) <= tol;

// ── Hist 與 Ring：跟精確的最近排名分位數比 ──
{
  let seed = 7;
  const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const values = [];
  for (let i = 0; i < 5000; i++) values.push(rnd() < 0.97 ? 14 + rnd() * 6 : 30 + rnd() * 400);   // 3% 長影格，部分超過 300 ms 上限
  const h = new Hist(0.25, 300), ring = new Ring(5000);
  for (const v of values) { h.add(v); ring.push(v); }
  for (const p of [0.5, 0.95, 0.99, 0.999]) {
    const exact = exactQuantile(values, p);
    check(`Hist P${p * 100}`, near(h.quantile(p), exact, exact >= 300 ? 0 : 0.125 + 1e-9), `${h.quantile(p)} vs ${exact}`);
    check(`Ring P${p * 100}`, ring.quantiles([p])[0] === exact);
  }
  check('Hist 平均', near(h.mean(), values.reduce((a, b) => a + b) / values.length, 1e-9));
  check('Hist 最大', h.hi === Math.max(...values));
  check('Hist 樣本數', h.n === 5000);
  const s = new Hist(1, 10);
  [1.5, 2.5, 3.5].forEach((v) => s.add(v));
  check('小樣本 P50 落在中間那格', s.quantile(0.5) === 2.5);
  check('空直方圖回傳 null', new Hist().quantile(0.5) === null);
  const r = new Ring(3); [5, 1, 9, 7].forEach((v) => r.push(v));
  check('Ring 只留最近 3 筆', r.quantiles([1])[0] === 9 && r.quantiles([0.01])[0] === 1 && r.n === 3);
}

// ── Recorder：分段、切換、暖機、停止、GPU 晚回傳 ──
{
  const rec = new Recorder();
  const passes = (on) => ['main', 'mirL', 'mirR', 'mirC', 'monitor', 'overlay'].map((id) => ({ id, cpu: 0.5, draws: id === 'main' ? 100 : 50, tris: 1000, rendered: on.includes(id) ? 1 : 0 }));
  const frame = (now, key, on = ['main', 'overlay']) => rec.frame({ now, key, meta: { state: key.split('|')[0] }, cpu: 10, sim: 2, mirrors: 3, main: 4, draws: 0, tris: 0, simDt: 1 / 60, droppedMs: 0, backlogMs: 0, passes: passes(on), active: { mirL: true, mirR: true, mirC: true, monitor: false } });
  let t = 0;
  for (let i = 0; i < 100; i++) frame(t += 16, 'menu|L2|1x');
  t += 700; frame(t, 'drive|L4|1x');   // 載入關卡的卡頓：切換段落那一格
  let segDrive = null;
  for (let i = 0; i < 300; i++) segDrive = frame(t += i % 5 === 0 ? 40 : 16, 'drive|L4|1x', i % 2 ? ['main', 'mirL', 'overlay'] : ['main', 'mirR', 'overlay']);
  const sum = rec.summary(), menu = sum.segments.find((s) => s.key === 'menu|L2|1x'), drive = sum.segments.find((s) => s.key === 'drive|L4|1x');
  check('段落分開', sum.segments.length === 2);
  check('選單段 99 個間隔', menu.frameMs.n === 99);
  check('切換那一格記在 transitions、不進段落', sum.transitions.length === 1 && sum.transitions[0].ms === 700 && drive.frameMs.max < 700);
  check('駕駛段長影格 >33.3 ms 次數', drive.long33 === 60, String(drive.long33));
  check('駕駛段 P99 = 40', near(drive.frameMs.p99, 40, 0.125), String(drive.frameMs.p99));
  check('鏡面更新率：左右各一半', drive.mirrors.mirL.updates === 150 && drive.mirrors.mirR.updates === 150);
  check('沒用的倒車標 inactive', drive.mirrors.monitor === 'inactive' && drive.passes.monitor === 'inactive');
  check('鏡面間隔（每兩格一次）', drive.mirrors.mirL.interval.n === 149);
  check('每次繪製的 draws', drive.passes.main.drawsPerRender === 100 && drive.passes.mirL.drawsPerRender === 50);
  // GPU：同一段落收到；重置後才回來的丟掉
  rec.gpuPass(rec.winId, segDrive, 'main', 3.5);
  rec.gpuFrame(rec.winId, segDrive, 5, true);
  rec.gpuFrame(rec.winId, segDrive, 0, false);
  const s2 = rec.summary().segments.find((s) => s.key === 'drive|L4|1x');
  check('GPU per pass 進對的段落', s2.gpuPassMs.main.n === 1 && near(s2.gpuPassMs.main.mean, 3.5, 0.05));
  check('GPU 整格：完整 1 筆、不完整 1 筆', s2.gpuTotalMs.n === 1 && s2.gpuTotalMs.incompleteFrames === 1);
  check('有繪製但沒有 GPU 樣本標 N/A', s2.gpuPassMs.mirL === 'N/A');
  const oldWin = rec.winId;
  rec.reset();
  rec.gpuPass(oldWin, segDrive, 'main', 3.5);
  check('重置後晚回傳的結果丟棄並計數', rec.gpu.lateDropped === 1 && rec.summary().segments.length === 0);
  // 暖機與限時
  rec.start(1000, { warmupMs: 500, durationMs: 1000 });
  for (let now = 1000; now < 3000; now += 10) frame(now, 'drive|L4|1x');
  const s3 = rec.summary();
  check('暖機不計、時間到自動停止', s3.state === 'stopped' && s3.skipped.warmup === 50 && near(s3.measuredSec, 0.99, 0.011), JSON.stringify({ st: s3.state, w: s3.skipped.warmup, m: s3.measuredSec }));
  // 背景回來那一格不算進段落
  const rec2 = new Recorder();
  for (let i = 1; i <= 10; i++) rec2.frame({ now: i * 16, key: 'drive', meta: {}, cpu: 1, sim: 0, mirrors: 0, main: 0, draws: 0, tris: 0, simDt: 0, droppedMs: 0, backlogMs: 0, passes: [], active: {} });
  rec2.gap('background');
  rec2.frame({ now: 5000, key: 'drive', meta: {}, cpu: 1, sim: 0, mirrors: 0, main: 0, draws: 0, tris: 0, simDt: 0, droppedMs: 0, backlogMs: 0, passes: [], active: {} });
  const s4 = rec2.summary();
  check('背景回來的長間隔記為 background 切換', s4.transitions[0]?.reason === 'background' && s4.segments[0].frameMs.max === 16);
  // 段落數有上限
  const rec3 = new Recorder();
  for (let i = 0; i < 80; i++) rec3.frame({ now: i, key: 'k' + i, meta: {}, cpu: 1, sim: 0, mirrors: 0, main: 0, draws: 0, tris: 0, simDt: 0, droppedMs: 0, backlogMs: 0, passes: [], active: {} });
  check('段落數有上限', rec3.segments.size <= 33 && rec3.skipped.segmentOverflow > 0);
}

// ── FSD 模擬、決策、排程與 rAF 計數 ──
{
  const rec = new Recorder();
  const meta = { state: 'fsd', level: 1, speed: 4 };
  let t = 0;
  for (let i = 0; i < 60; i++) {
    t += 16;
    rec.recordRaf(t, 'fsd|L1|4x', meta, false);
    rec.recordRaf(t + 1, 'fsd|L1|4x', meta, true);
    for (let s = 0; s < 4; s++) {
      rec.recordFsdDecision(t, 'fsd|L1|4x', meta, 0.05);
      rec.recordFsdStep(t, 'fsd|L1|4x', meta, 0.25);
    }
    rec.recordFsdYield(t, 'fsd|L1|4x', meta, { batchSteps: 4, waitMs: 12, wake: i % 2 ? 'raf' : 'timer', backlogMs: i === 10 ? 95 : 10, droppedWallMs: i === 10 ? 15 : 0, droppedSimMs: i === 10 ? 60 : 0, clockReset: i === 0 });
    rec.frame({ now: t, key: 'fsd|L1|4x', meta, cpu: 4, sim: 0, mirrors: 2, main: 1.5, draws: 70, tris: 200000, simDt: 4 / 60, actualSteps: 0, droppedMs: 0, backlogMs: 0, passes: [], active: {} });
  }
  const s = rec.summary().segments[0];
  check('FSD 實步數與換算一致', s.sim.actualSteps === 240 && s.fsd.steps === 240);
  check('FSD CPU 不覆蓋主回呼 cpuMs', near(s.cpuMs.mean, 4, 0.1) && near(s.fsd.stepCpuTotalMs, 60, 0.01) && near(s.fsd.decisionCpuTotalMs, 12, 0.01));
  check('trackedJsMsPerSecond 合併主回呼與 FSD 同步 CPU', near(s.trackedJsMsPerSecond, (60 * 4 + 60 + 12) / (59 * 16 / 1000), 0.1), `${s.trackedJsMsPerSecond}`);
  check('FSD 排程 yield/wake/backlog/dropped 正確', s.fsd.yields === 60 && s.fsd.wakeRaf === 30 && s.fsd.wakeTimer === 30 && s.fsd.clockResets === 1 && s.fsd.backlogMaxWallMs === 95 && s.fsd.droppedWallMs === 15 && s.fsd.droppedSimMs === 60);
  check('rAF 回呼與 cap 跳過計數正確', s.raf.callbacks === 120 && s.raf.rendered === 60 && s.raf.capSkipped === 60);
  // 停止後舊 FSD 回呼不得污染
  rec.stop();
  rec.recordFsdStep(t + 20, 'fsd|L1|4x', meta, 5);
  rec.recordFsdDecision(t + 20, 'fsd|L1|4x', meta, 5);
  rec.recordFsdYield(t + 20, 'fsd|L1|4x', meta, { batchSteps: 1, waitMs: 5, wake: 'raf', backlogMs: 500, droppedWallMs: 100, droppedSimMs: 400, clockReset: true });
  const sAfter = rec.summary().segments[0];
  check('停止後 FSD 回呼不污染統計', sAfter.fsd.steps === 240 && sAfter.fsd.yields === 60 && sAfter.fsd.droppedSimMs === 60);
  // 無渲染步進（同步步進）不產生負值或 NaN
  const recSync = new Recorder();
  recSync.recordFsdStep(10, 'fsd|L1|1x', { state: 'fsd', level: 1, speed: 1 }, 0.3);
  const sSync = recSync.summary().segments[0];
  check('無渲染 FSD 步進可正確累積', sSync.fsd.steps === 1 && sSync.fsd.cpuMsPerFrame === null && sSync.fsd.stepCpuMs.mean === 0.3);
}

// ── 長影格事件紀錄與高門檻閾值 ──
{
  const rec = new Recorder();
  let t = 0;
  for (let i = 0; i < 250; i++) {
    const dt = i === 10 ? 120 : i === 20 ? 260 : 16;
    const cpu = i === 10 ? 110 : i === 20 ? 255 : 6;
    t += dt;
    rec.frame({ frameId: i + 1, now: t, key: 'drive|L4|1x', meta: { state: 'drive', level: 4, speed: 1 }, cpu, sim: 2, mirrors: 2, main: 1.5, draws: 80, tris: 500000, simDt: 1 / 60, actualSteps: 1, droppedMs: i === 20 ? 160 : 0, backlogMs: 0, passes: [{ id: 'main', cpu: 1.5, draws: 40, tris: 250000, rendered: 1 }], active: {} });
  }
  const sum = rec.summary(), seg = sum.segments[0];
  check('長影格事件僅記 >=50ms 並保留分項', sum.longFrames.length === 2 && sum.longFrames[0].intervalMs === 120 && sum.longFrames[1].workMs === 255 && sum.longFrames[1].droppedMs === 160);
  check('frameThresholds / cpuThresholds 計數正確', seg.frameThresholds.over100 === 2 && seg.frameThresholds.over250 === 1 && seg.cpuThresholds.over100 === 2 && seg.cpuThresholds.over250 === 1);
  check('P99.9 與 overBudgetMs 存在且非負', seg.frameMs.p999 >= 200 && seg.overBudgetMs > 300);
  // 超過 200 筆上限計入 longFramesLost
  const recCap = new Recorder();
  let t2 = 0;
  for (let i = 0; i < 210; i++) {
    t2 += 60;
    recCap.frame({ frameId: i + 1, now: t2, key: 'drive|L4|1x', meta: {}, cpu: 55, sim: 10, mirrors: 20, main: 20, draws: 50, tris: 1000, simDt: 1 / 60, actualSteps: 1, droppedMs: 0, backlogMs: 0, passes: [], active: {} });
  }
  const sumCap = recCap.summary();
  check('長影格事件受上限保護並記超量', sumCap.longFrames.length === 200 && sumCap.longFramesLost === 10);
}

// ── GpuTimer：假的 WebGL2 ──
function fakeGl({ ext = true, lost = false } = {}) {
  const gl = new WebGL2RenderingContext();
  const state = { live: new Set(), active: null, disjoint: false, results: new Map(), avail: new Set(), lost, created: 0, deleted: 0 };
  const E = { TIME_ELAPSED_EXT: 1, GPU_DISJOINT_EXT: 2 };
  Object.assign(gl, {
    QUERY_RESULT_AVAILABLE: 10, QUERY_RESULT: 11, state,
    isContextLost: () => state.lost,
    getExtension: (name) => (ext && name === 'EXT_disjoint_timer_query_webgl2' ? E : null),
    createQuery: () => { const q = { id: ++state.created }; state.live.add(q); return q; },
    deleteQuery: (q) => { if (!state.live.delete(q)) throw Error('重複刪除'); state.deleted++; },
    beginQuery: (t, q) => { if (state.active) throw Error('query 重疊'); state.active = q; },
    endQuery: () => { if (!state.active) throw Error('沒有在量'); state.active = null; },
    getQueryParameter: (q, p) => (p === 10 ? state.avail.has(q) : state.results.get(q)),
    getParameter: (p) => (p === 2 ? state.disjoint : null),
    finish: () => { throw Error('不可呼叫 gl.finish'); },
  });
  return gl;
}
{
  const t = new GpuTimer(fakeGl({ ext: false }));
  check('不支援時標記 unsupported、begin 回 false', t.status === 'unsupported' && t.begin({}, 0) === false && /不支援/.test(t.reason));
  const lostT = new GpuTimer(fakeGl({ lost: true }));
  check('context 已 lost 時不量', lostT.status === 'lost');
}
{
  const gl = fakeGl(), t = new GpuTimer(gl, { maxPending: 4, timeoutMs: 100 }), S = gl.state, got = [], drops = [];
  const onR = (tag, ms) => got.push([tag, ms]), onD = (tag, why) => drops.push([tag, why]);
  check('開始量', t.begin('a', 0));
  check('不能巢狀', t.begin('b', 0) === false);
  t.end();
  t.begin('b', 0); t.end();
  t.poll(1, onR, onD);
  check('結果還沒好就不讀', got.length === 0 && t.pending.length === 2);
  const [qa, qb] = [...S.live];
  S.results.set(qa, 2_500_000); S.avail.add(qa);
  S.results.set(qb, 1_000_000);
  t.poll(2, onR, onD);
  check('依序收結果（ns→ms）', got.length === 1 && got[0][0] === 'a' && got[0][1] === 2.5);
  S.avail.add(qb); t.poll(3, onR, onD);
  check('第二筆', got.length === 2 && got[1][1] === 1);
  for (let i = 0; i < 4; i++) { t.begin('f' + i, 10); t.end(); }
  check('佇列滿就跳過、不阻塞', t.begin('x', 10) === false && t.stats.skippedFull === 1);
  S.disjoint = true; t.poll(20, onR, onD); S.disjoint = false;
  check('disjoint 整批丟棄', t.pending.length === 0 && drops.filter((d) => d[1] === 'disjoint').length === 4);
  t.begin('slow', 30); t.end();
  t.poll(200, onR, onD);
  check('逾時回收', t.pending.length === 0 && drops.at(-1)[1] === 'timeout' && t.stats.timeouts === 1);
  check('沒有洩漏的 query', S.live.size === 0 && S.created === S.deleted, `${S.created}/${S.deleted}/${S.live.size}`);
  t.begin('l1', 300); t.end(); t.begin('l2', 300);
  t.lost(onD);
  check('context lost：丟棄並停止', t.status === 'lost' && t.pending.length === 0 && t.active === null && drops.filter((d) => d[1] === 'context-lost').length === 2);
  check('lost 後 begin 不動作', t.begin('z', 301) === false);
  const gl2 = fakeGl();
  t.restored(gl2);
  check('restored 後重新可量', t.ok && t.begin('r', 400));
  t.end();
  t.dispose();
  check('dispose 刪掉待回收', gl2.state.live.size === 0);
}

// ── 比較兩份匯出的 JSON ──
{
  const { trend, conditionIssues, compare } = await import('./perf-compare.mjs');
  const make = (fps, probe, bytes) => ({
    meta: { mode: 'compact', gl: { renderer: 'x' }, canvas: [1, 1], pixelRatio: 1, code: { files: { 'a.js': bytes } } },
    seconds: Array.from({ length: 40 }, (_, i) => ({ key: i < 2 ? 'menu|3-3|1x' : 'drive|3-3|1x', fps: i < 2 ? 1 : fps, cpuProbeMs: i < 30 ? 1 : probe })),
    summary: { measuredSec: 60, segments: [{ key: 'drive|3-3|1x', seconds: 60, fps, long50: 6, frameMs: { p95: 20, p99: 30 }, cpuMs: { mean: 5, p99: 9, sim: 1, mirrors: 2, main: 2 }, gpuTotalMs: 'N/A', draws: { mean: 90 }, triangles: { mean: 5e5 }, mirrors: { mirL: 'inactive', mirR: { hz: 24 }, mirC: { hz: 12 } } }] },
    resources: { max: {} }, loads: [],
  });
  const a = make(50, 1, 10), b = make(60, 1.3, 11), text = compare(a, b);
  check('趨勢不含選單', trend(a.seconds, 'fps').start === 50);
  check('條件相同、版本不同時沒有警告', conditionIssues(a, b).length === 0, conditionIssues(a, b).join());
  check('同一版會提醒', conditionIssues(a, a).some((x) => x.includes('同一版')));
  check('FPS 上升算較好', text.includes('FPS：50 → 60（+20.0% 較好）'), text);
  check('處理器降速會提醒', text.includes('修改後') && text.includes('發熱降頻'));
}

// ── 下載的 .md 報告 ──
{
  const { reportMarkdown, parseReport } = await import('../js/perf-report.js');
  const r = new Recorder(), pass = (id) => ({ id, cpu: 1, draws: 10, tris: 1000, rendered: 1 });
  let now = 0;
  for (let i = 0; i < 200; i++) { now += i === 100 ? 60 : 16; r.frame({ now, key: 'drive|L3-2|1x', meta: { state: 'drive', level: 'L3-2', speed: 1 }, cpu: 5, sim: 1, mirrors: 2, main: 1, draws: 20, tris: 2000, simDt: 1 / 60, droppedMs: i === 100 ? 7 : 0, backlogMs: 0, passes: [pass('main'), pass('mirL')] }); }
  for (let t = 1; t <= 3; t++) r.addSecond({ t, key: 'drive|L3-2|1x', fps: 60, note: '```json | 換行\n' });
  const summary = r.summary(), data = JSON.parse(JSON.stringify({ meta: { level: 'L3-2', levelName: '市區環線', time: '2026-12-23T19:29:38.115Z' }, summary, loads: [{ level: 'L3-2', ms: 12, at: '2026-12-23T19:00:00Z' }], errors: [{ message: 'a|b\nc' }], resources: {}, longFrames: summary.longFrames, seconds: r.seconds }));
  const md = reportMarkdown(data), seg = summary.segments[0], body = md.slice(md.lastIndexOf('\n```json\n'));
  check('.md 讀回與原始資料相同', JSON.stringify(parseReport(md)) === JSON.stringify(data));
  check('舊 .json 也能讀', JSON.stringify(parseReport(JSON.stringify(data, null, 1))) === JSON.stringify(data));
  check('seconds 每秒一行', data.seconds.every((s) => body.split('\n').filter((l) => l.replace(/,$/, '') === JSON.stringify(s)).length === 1));
  check('摘要與 JSON 一致', md.includes(`| 行駛平均 FPS | ${seg.fps} |`) && md.includes('| droppedMs 合計 | 7 ms |') && md.includes(`>50 ms：${seg.long50} 格`) && md.includes('| errors 數量 | 1 |') && md.includes('2026-12-24 03:29:38'), md.slice(0, 900));
  check('有長格與錯誤才列明細', md.includes('## 長格明細') && md.includes('## 錯誤紀錄') && !reportMarkdown({ ...data, errors: [], longFrames: [], summary: { ...summary, longFrames: [] } }).includes('明細'));
}

console.log(`perf-stats：${passed} 通過、${failed} 失敗`);
if (failed) process.exitCode = 1;