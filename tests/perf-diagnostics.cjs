// Node（需內建 WebSocket）：效能診斷（?performance）的整合測試、基準、電腦模擬手機與診斷自身開銷。遊戲伺服器要先開著；CDP 埠連不上就自己開無頭 Chrome，測完關掉。
// 所有模式都用手機橫放 844×390、像素比 2（遊戲上限 1.5）、種子 1614 的亂數，攔下 rAF 由腳本推進。使用說明見 tests/performance.md。
//   node tests/perf-diagnostics.cjs check                         真實遊戲迴圈整合測試：每格 draws 與 renderer.info 獨立計數一致、倒車／暫停補拍／換關／記錄匯出、GPU query 不重疊不洩漏、未開診斷時不載入不建 query
//   node tests/perf-diagnostics.cjs bench [--runs=2] [--mode=compact|detail] [--scenes=L4,L4hill,L5,L4ext,L4rev,L2,L3,L1] [--frames=360] [--out=檔案.json]
//                                                                  基準：各場景的 CPU 工作分段、GPU 整格與各鏡頭、draws／三角形、鏡面更新次數、資源數（--mode=detail 另含分類）
//     --cpu=1,4：每個場景在各 CPU 放慢倍數下各跑一次（Chrome 的 CPU 節流，模擬手機算得慢），結果標 cpuRate 與該倍數下的 CPU 基準 cpuBenchMs
//     --isolate：three.js 建物件用的亂數（generateUUID）另用一組，改模型多建或少建幾何體時車流照樣相同，比改前改後的 draws 用（每次取亂數要看呼叫堆疊，會拖慢 CPU 計時）
//     --ab=參數：同一輪同一場景交錯跑「原網址」與「加其他網址參數」（逗號分隔多個變體，+ 合併多個網址參數），結果標 variant
//   node tests/perf-diagnostics.cjs calibrate <手機的基準 ms>     手機先開 tests/cpu-bench.html 按開始得到基準 ms；二分找出讓這台電腦接近手機的 CPU 放慢倍數，再用 1 倍與該倍數各跑一次 L4
//   node tests/perf-diagnostics.cjs overhead [--runs=3]            診斷自身開銷：同一場景交錯跑「未開／精簡／詳細」，比每格 CPU 時間
//   node tests/perf-diagnostics.cjs cpu                           CPU-only（原 tests/frame-benchmark.cjs）：正式 rAF 迴圈但跳過 WebGL 繪製，第 4 關靜止與移動各 1000 格的每格 CPU、
//                                                                  車流初態雜湊（兩版要相同才可比）、量測期間 GC（Chrome 追蹤 MinorGC／MajorGC）、切關 5 輪後的 JS 堆積與 renderer.info 資源數
//   node tests/perf-diagnostics.cjs traffic-run [--seeds=1614,7,41,77,2026] [--seconds=1800]
//                                                                  車流長跑（不繪製）：第 4 關各種子固定步長推進，公車每 60 秒換到下一個號誌路口旁；每 300 秒輸出各車種數、啟用數與 STATS（擦撞、清除、補車、末段預判停等、禮讓死結）
//   bench 的 --ab 可帶值：變體裡用 & 分隔多個參數、= 帶值（值裡的逗號寫成 %2C，逗號用來分隔變體）
// 共用：--url=http://localhost:8765/  --port=9441  --chrome=<chrome 執行檔>
// 注意：腳本攔下 rAF 自己推進（每格時間戳 +16.7 ms，每格讓出一次事件迴圈讓 GPU 結果回來），所以「影格間隔、FPS、鏡面 Hz」是合成時鐘，不代表真實流暢度；
// CPU 工作、draws、三角形、GPU ms 是實際量到的。桌面顯示卡與手機不能比絕對數字，只比同一台機器改前改後。
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { spawn } = require('node:child_process');

const args = process.argv.slice(2), mode = args[0] ?? 'check';
const opt = (name, fallback) => args.find((a) => a.startsWith('--' + name + '='))?.split('=').slice(1).join('=') ?? fallback;
const url = opt('url', 'http://localhost:8765/'), port = Number(opt('port', 9441)), endpoint = 'http://localhost:' + port;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ── 頁面裡執行（以字串送進頁面） ──
function beforeLoad(isolate) {
  let seed = 1614, uuid = 1;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  Math.random = !isolate ? random : () => new Error().stack.split('\n').slice(2, 5).some((line) => line.includes('three.module'))
    ? (uuid = (Math.imul(uuid, 1664525) + 1013904223) >>> 0) / 4294967296 : random();
  window.__perfSeed = 1614;
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (callback) => {
    if (callback.name !== 'frame') return raf(callback);
    window.testFrame = callback;
    return 0;
  };
  // 監看 GPU query：建立／刪除次數、是否重疊
  const P = WebGL2RenderingContext.prototype, q = window.__queryLog = { created: 0, deleted: 0, active: 0, overlap: 0, begins: 0 };
  const wrap = (name, fn) => { const orig = P[name]; P[name] = function (...a) { fn(a); return orig.apply(this, a); }; };
  wrap('createQuery', () => q.created++);
  wrap('deleteQuery', () => q.deleted++);
  wrap('beginQuery', () => { q.begins++; if (q.active) q.overlap++; q.active++; });
  wrap('endQuery', () => { q.active--; });
}

// 頁面裡的共用工具：進關、每格推進（讓出事件迴圈）、場景
function pageTools() {
  const yieldTask = () => new Promise((resolve) => { const c = new MessageChannel(); c.port1.onmessage = () => resolve(); c.port2.postMessage(0); });
  window.T = {
    time: performance.now(),
    async frames(n, each) { for (let i = 0; i < n; i++) { each?.(i); window.testFrame(this.time += 16.7); await yieldTask(); } },
    async wait(ms) { await new Promise((r) => setTimeout(r, ms)); },
    async level(n) { await window.__sim.startLevel(n); },
    async modules() { this.state ??= await import('./js/state.js'); this.engine ??= await import('./js/engine.js'); this.world ??= await import('./js/world.js'); return this; },
  };
}

async function runCheck() {
  await T.modules();
  const sim = window.__sim, P = window.__perf, core = P.core, out = {};
  const { renderer } = T.world;
  // 獨立計數：包 renderer.render，autoReset 下每次 render 後的 info 就是那一次
  let indep = 0, indepTris = 0, renders = 0;
  const render = renderer.render;
  renderer.render = function (...a) { const r = render.apply(this, a); indep += renderer.info.render.calls; indepTris += renderer.info.render.triangles; renders++; return r; };
  await T.level(3);
  let mismatch = 0, frames = 0;
  const perFrame = { mirrorsPerFrame: {} };   // 一格拍幾面鏡子 → 格數
  const drive = async (n, each) => T.frames(n, (i) => { each?.(i); indep = indepTris = renders = 0; }).then(() => {});
  // 每格比對：frameEnd 之後 core.f 是剛結束那一格
  const verify = async (n, each) => {
    for (let i = 0; i < n; i++) {
      each?.(i);
      indep = indepTris = renders = 0;
      window.testFrame(T.time += 16.7);
      const f = core.f, passRenders = f.passes.reduce((s, p) => s + p.rendered, 0);
      if (f.draws !== indep || f.tris !== indepTris || passRenders !== renders) mismatch++;
      { const k = f.passes.filter((p) => ['mirL', 'mirR', 'mirC'].includes(p.id)).reduce((s, p) => s + p.rendered, 0); perFrame.mirrorsPerFrame[k] = (perFrame.mirrorsPerFrame[k] ?? 0) + 1; }
      frames++;
      await new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = r; c.port2.postMessage(0); });
    }
  };
  // 1. 駕駛：放開手煞車開一段
  P.start({ warmupMs: 0, durationMs: 0, label: 'check' });
  sim.bus.hand = false; sim.bus.v = 8;
  await verify(1, () => sim.hold(3));   // 進關後第一格：鏡子全部 dirty，三面都補拍
  perFrame.mirrorsPerFrame = {};
  await verify(299, () => sim.hold(3));
  out.drawsMatch = { frames, mismatch, mirrorsPerFrame: { ...perFrame.mirrorsPerFrame } };
  // 2. 倒車畫面
  T.engine.setGear('R'); sim.bus.v = 0;
  await verify(120);
  T.engine.setGear('N');
  await verify(60);
  // 3. 暫停：只補拍 dirty 的鏡子
  sim.openMenu('pause');
  await verify(30);
  const before = core.rec.summary().segments.find((s) => s.key.startsWith('pause'));
  (await import('./js/view.js')).invalidateMirrors();
  await verify(10);
  const after = core.rec.summary().segments.find((s) => s.key.startsWith('pause'));
  out.pauseDirty = { before: before?.passes, after: after?.passes };
  sim.closeMenu();
  await verify(30);
  // 4. 換關
  await T.level(1);
  await verify(120, () => sim.hold(3));
  await T.wait(300);
  await drive(20);
  const sum = P.summary();
  out.segments = sum.segments.map((s) => ({ key: s.key, frames: s.frames, passes: Object.fromEntries(Object.entries(s.passes).map(([k, v]) => [k, v === 'inactive' ? v : v.perFrame])), mirrors: Object.fromEntries(Object.entries(s.mirrors).map(([k, v]) => [k, v === 'inactive' ? v : v.updates])), gpuTotal: s.gpuTotalMs === 'N/A' ? 'N/A' : s.gpuTotalMs.n, gpuPass: Object.fromEntries(Object.entries(s.gpuPassMs).map(([k, v]) => [k, typeof v === 'object' ? v.n : v])) }));
  out.transitions = sum.transitions;
  out.gpuTimer = P.gpuTimer;
  out.queryLog = { ...window.__queryLog };
  // 5. 匯出
  if (!core.rec.seconds.length) core.second(performance.now());   // 快速機器可能還沒滿一秒
  P.stop();
  const exp = P.export();
  const sample = exp.seconds.find((s) => s.steps > 0 && s.farBatches > 0);
  if (sample) {
    const { steps, farBatches, simMsPerStep, simMsPerSecond, cpuPartsMsPerFrame } = sample;
    out.cpu = { steps, farBatches, simMsPerStep, simMsPerSecond, cpuPartsMsPerFrame };
  }
  out.export = { format: exp.meta.format, segments: exp.summary.segments.length, seconds: exp.seconds.length, loads: exp.loads.length, hasGpu: !!exp.meta.gpuTimer, json: JSON.stringify(exp).length };
  {   // 按下載按鈕，攔下檔案確認是 .md、底部 JSON 可解析、摘要與資料一致
    const { parseReport } = await import('./js/perf-report.js'), create = URL.createObjectURL, click = HTMLAnchorElement.prototype.click;
    let blob = null, name = '';
    URL.createObjectURL = (b) => { blob = b; return 'blob:test'; };
    HTMLAnchorElement.prototype.click = function () { name = this.download; };
    try { [...document.querySelectorAll('#perfPanel button')].find((b) => b.textContent === '下載量測結果')?.click(); }
    finally { URL.createObjectURL = create; HTMLAnchorElement.prototype.click = click; }
    const text = blob ? await blob.text() : '', data = text ? parseReport(text) : null, long50 = data?.summary.segments.reduce((a, s) => a + s.long50, 0);
    out.download = { name, type: blob?.type, kb: Math.round((blob?.size ?? 0) / 1024), seconds: data?.seconds.length, sameSegments: JSON.stringify(data?.summary.segments) === JSON.stringify(exp.summary.segments), summary: text.includes(`>50 ms：${long50} 格`) && text.includes(`| errors 數量 | ${data?.errors.length} |`) };
  }
  out.memory = P.estimateMemory();
  out.text = P.text().split('\n').slice(0, 4);
  renderer.render = render;
  return out;
}

async function offCheck() {
  await T.modules();
  await T.level(4);
  await T.frames(60);
  return {
    perf: typeof window.__perf, box: !!document.getElementById('perfBox'), queryLog: { ...window.__queryLog },
    perfModules: performance.getEntriesByType('resource').map((e) => e.name).filter((n) => /perf-(core|stats|gpu|ui)\.js/.test(n)),
  };
}

// 基準場景：L4 第 4 關駕駛座開一段（開局記下前 12 台行駛中車輛，每 150 格把公車放到其中一台後方 20 m、10 m/s）；L4hill 自強路定點；L4ext 車外視角；L4rev 倒車；L5 下班尖峰（3-3）；L2、L3 其他市區關；L1 駕訓班起點
async function benchScene(name, frames) {
  await T.modules();
  const sim = window.__sim, P = window.__perf, n = { L4: 3, L4hill: 3, L4ext: 3, L4rev: 3, L5: 4, L2: 1, L3: 2, L1: 0 }[name];
  await T.level(n);
  const spots = sim.cars.filter((c) => !c.parked).slice(0, 12).map((c) => ({ x: c.x, z: c.z, h: c.h }));
  if (name === 'L4ext') sim.app.camMode = 1;
  const drive = (i) => {
    if (name === 'L4hill') {
      if (!i) { T.state.placeBusAt(756,120.2,-1.70); sim.bus.hand=true; }
      return;
    }
    if (name === 'L1') return;
    if (name === 'L4rev') { if (i === 0) { T.engine.setGear('R'); sim.bus.hand = false; } return; }
    if (i % 150 === 0 && spots.length) {
      const c = spots[(i / 150) % spots.length];
      T.state.placeBusAt(c.x - Math.sin(c.h) * 20, c.z - Math.cos(c.h) * 20, c.h);
      sim.bus.hand = false; sim.bus.v = 10;
    }
    sim.hold(3);
  };
  const work = [];
  await T.frames(60, drive);   // 暖機（含著色器編譯）
  P.start({ warmupMs: 0, durationMs: 0, label: name });
  await T.frames(frames, (i) => drive(i + 60));
  await T.frames(5);           // 讓最後幾格的 GPU 結果回來
  P.stop();
  const s = P.summary().segments.find((x) => x.key.startsWith(name === 'L1' ? 'drive|L1' : 'drive|L')) ?? P.summary().segments[0];
  const exp = P.export();
  const pick = (v) => (typeof v === 'object' ? { mean: v.mean, p95: v.p95, n: v.n } : v);
  return {
    scene: name, key: s.key, frames: s.frames,
    cpu: { mean: s.cpuMs.mean, p50: s.cpuMs.p50, p95: s.cpuMs.p95, p99: s.cpuMs.p99, max: s.cpuMs.max, sim: s.cpuMs.sim, mirrors: s.cpuMs.mirrors, main: s.cpuMs.main, other: s.cpuMs.other },
    gpuTotal: pick(s.gpuTotalMs), gpuPass: Object.fromEntries(Object.entries(s.gpuPassMs).map(([k, v]) => [k, pick(v)])),
    draws: { mean: s.draws.mean, p95: s.draws.p95 }, tris: { mean: s.triangles.mean, p95: s.triangles.p95 },
    passes: s.passes, mirrors: s.mirrors, mirrorUpdates: Object.fromEntries(Object.entries(s.mirrors).map(([k, v]) => [k, v === 'inactive' ? v : v.updates])),
    resources: exp.resources.current, categories: exp.categories, gl: exp.meta.gl.renderer, gpuTimer: exp.meta.gpuTimer.status,
    traffic: exp.meta.traffic, seconds: exp.seconds, canvas: exp.meta.canvas, pixelRatio: exp.meta.pixelRatio, work,
  };
}

// 開銷：未開診斷時 __perf 不存在，改從外面量每次 testFrame 的時間（含模擬、HUD、繪製提交）
async function overheadRun(frames) {
  await T.modules();
  const sim = window.__sim;
  await T.level(4);
  const spots = sim.cars.filter((c) => !c.parked).slice(0, 12).map((c) => ({ x: c.x, z: c.z, h: c.h }));
  const times = [];
  const yieldTask = () => new Promise((resolve) => { const c = new MessageChannel(); c.port1.onmessage = () => resolve(); c.port2.postMessage(0); });
  for (let i = 0; i < frames + 60; i++) {
    if (i % 150 === 0) { const c = spots[(i / 150) % spots.length]; T.state.placeBusAt(c.x - Math.sin(c.h) * 20, c.z - Math.cos(c.h) * 20, c.h); sim.bus.hand = false; sim.bus.v = 10; }
    sim.hold(3);
    const t = performance.now();
    window.testFrame(T.time += 16.7);
    if (i >= 60) times.push(performance.now() - t);
    await yieldTask();
  }
  times.sort((a, b) => a - b);
  const q = (p) => +times[Math.ceil(p * times.length) - 1].toFixed(2);
  return { mean: +(times.reduce((a, b) => a + b) / times.length).toFixed(2), p50: q(0.5), p95: q(0.95), p99: q(0.99) };
}

// ── Node 端：Chrome 與分頁 ──
// ── cpu 模式（原 tests/frame-benchmark.cjs）：正式 rAF 迴圈但不做 WebGL 繪製，量 CPU；靜止與移動兩種場景 ──
async function cpuMeasure() {
  const sim = window.__sim;
  const { renderer } = await import('./js/world.js');
  const { placeBusAt } = await import('./js/state.js');
  await sim.startLevel(4);
  // CPU 測例排除 WebGL 繪製，仍經過正式 rAF 的限幀、HUD、音效與碰撞排程。
  const render = renderer.render;
  renderer.render = () => {};
  const rows = [];
  let time = performance.now();
  for (const moving of [false, true]) {
    let seed = 1614, uuid = 1;
    const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
    // 建關時隔離 Three.js 建物件用的亂數；模型快取命中與否不應改變車流樣本。
    Math.random = () => new Error().stack.split('\n').slice(2, 5).some(line => line.includes('three.module'))
      ? (uuid = (Math.imul(uuid, 1664525) + 1013904223) >>> 0) / 4294967296 : random();
    sim.loadLevel(4);
    Math.random = random;
    sim.app.time = 0;
    const initial = [...sim.cars.map(c => [c.kind, c.x, c.z, c.h, c.v]), ...sim.peds.map(p => [p.x, p.z, p.speed])];
    const samples = [];
    for (let i = 0; i < 1100; i++) {
      if (moving && i % 20 === 0) {
        placeBusAt(135, 103, Math.PI / 2);
        sim.bus.hand = false;
        sim.bus.v = 12;
      }
      if (moving) sim.hold(3);
      const start = performance.now();
      window.testFrame(time += 50);
      if (i >= 100) samples.push(performance.now() - start);
    }
    if (Math.abs(sim.game.stats.time - 55) > 0.11) throw Error('正式迴圈步數不符');
    samples.sort((a, b) => a - b);
    rows.push({ moving, initial, seconds: sim.game.stats.time,
      mean: samples.reduce((a, b) => a + b) / samples.length,
      percentiles: [0.5, 0.95, 0.99].map(p => samples[Math.ceil(p * samples.length) - 1]) });
  }
  renderer.render = render;
  window.benchTime = time;
  return rows;
}

// 依序進第 4、2、3、1 關，每關以正式 frame 畫 10 格（含 WebGL 繪製）
async function switchRound() {
  const sim = window.__sim, { renderer } = await import('./js/world.js');
  for (const level of [3, 1, 2, 0]) {
    await sim.startLevel(level);
    for (let i = 0; i < 10; i++) window.testFrame(window.benchTime += 50);
  }
  const { geometries, textures } = renderer.info.memory;
  return { geometries, textures, programs: renderer.info.programs?.length ?? 0, calls: renderer.info.render.calls };
}

function findChrome() {
  const list = [opt('chrome'), process.env.CHROME, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'];
  const found = list.find((p) => p && fs.existsSync(p));
  if (!found) throw Error('找不到 Chrome，請用 --chrome=<路徑> 指定');
  return found;
}
async function ensureChrome() {
  if (await fetch(endpoint + '/json/version').then((r) => r.ok, () => false)) return async () => {};
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'bus-perf-'));
  const child = spawn(findChrome(), ['--headless=new', '--remote-debugging-port=' + port, '--user-data-dir=' + profile, '--no-first-run', '--window-size=960,540', 'about:blank'], { stdio: 'ignore' });
  for (let i = 0; !await fetch(endpoint + '/json/version').then((r) => r.ok, () => false); i++) {
    if (i > 100) throw Error('無頭 Chrome 沒有在埠 ' + port + ' 啟動');
    await sleep(100);
  }
  return async () => {
    try {
      const { webSocketDebuggerUrl } = await (await fetch(endpoint + '/json/version')).json(), ws = new WebSocket(webSocketDebuggerUrl);
      await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
      ws.send(JSON.stringify({ id: 1, method: 'Browser.close' }));
    } catch { child.kill(); }
    const timer = setTimeout(() => child.kill(), 5000);
    await new Promise((resolve) => (child.exitCode !== null ? resolve() : child.once('exit', resolve)));
    clearTimeout(timer);
    await sleep(500);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* 留給系統清 */ }
  };
}
// Windows 連續開關分頁時，連 CDP 偶爾會 connect EADDRINUSE（本機連線埠還在 TIME_WAIT）；稍等重試
async function cdpFetch(pathname, init) {
  for (let i = 0; ; i++) {
    try { return await fetch(endpoint + pathname, init); } catch (error) { if (i >= 20) throw error; await sleep(250); }
  }
}
async function openGame(query, isolate = false) {
  const tab = await (await cdpFetch('/json/new?about:blank', { method: 'PUT' })).json();
  let socket;
  for (let i = 0; ; i++) {
    socket = new WebSocket(tab.webSocketDebuggerUrl);
    try { await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; }); break; } catch (error) { if (i >= 20) throw error; await sleep(250); }
  }
  let id = 0;
  const pending = new Map(), listeners = {};
  socket.onmessage = ({ data }) => { const msg = JSON.parse(data), call = pending.get(msg.id); if (msg.method) listeners[msg.method]?.(msg.params); if (!call) return; pending.delete(msg.id); if (msg.error) call.reject(Error(msg.error.message)); else call.resolve(msg.result); };
  const send = (method, params = {}) => new Promise((resolve, reject) => { pending.set(++id, { resolve, reject }); socket.send(JSON.stringify({ id, method, params })); });
  const evaluate = async (expression) => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (exceptionDetails) throw Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };
  await send('Emulation.setDeviceMetricsOverride', { width: 844, height: 390, deviceScaleFactor: 2, mobile: true, screenOrientation: { type: 'landscapePrimary', angle: 90 } });
  await send('Page.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', { source: '(' + beforeLoad + ')(' + isolate + ')' });
  const page = new URL(url);
  for (const [k, v] of Object.entries(query)) page.searchParams.set(k, v);
  await send('Page.navigate', { url: page.href });
  const deadline = Date.now() + 90000;
  while (!await evaluate('Boolean(window.testFrame && window.__sim?.ap)')) {
    if (Date.now() >= deadline) throw Error('等待遊戲就緒逾時');
    await sleep(100);
  }
  await evaluate('(' + pageTools + ')()');
  const close = async () => { await send('Emulation.setCPUThrottlingRate', { rate: 1 }).catch(() => {}); socket.close(); await cdpFetch('/json/close/' + tab.id).catch(() => {}); };
  return { send, evaluate, close, on: (method, fn) => { listeners[method] = fn; } };
}
// CPU 放慢：設定倍數後跑 tests/cpu-bench.js（與手機的 tests/cpu-bench.html 同一段計算），回傳該倍數下的基準 ms
async function throttle(game, rate) {
  await game.send('Emulation.setCPUThrottlingRate', { rate });
  return game.evaluate('import("./tests/cpu-bench.js").then((m) => m.cpuBench(5))');
}
const call = (game, fn, ...a) => game.evaluate('(' + fn + ')(' + a.map((x) => JSON.stringify(x)).join(',') + ')');

async function main() {
  const stopChrome = await ensureChrome();
  try {
    if (mode === 'check') {
      const fails = [];
      const expect = (name, ok, detail) => { console.log((ok ? '✓ ' : '✗ ') + name + (detail !== undefined ? '：' + JSON.stringify(detail) : '')); if (!ok) fails.push(name); };
      let game = await openGame({ performance: 'detail' });
      let r;
      try { r = await call(game, runCheck); } finally { await game.close(); }
      expect('每格 draws／三角形／render 次數與獨立計數一致', r.drawsMatch.mismatch === 0 && r.drawsMatch.frames > 0, r.drawsMatch);
      expect('駕駛時每格只輪拍一面鏡子（進關第一格全部 dirty 補拍不算）', Object.keys(r.drawsMatch.mirrorsPerFrame).every((k) => +k <= 1), r.drawsMatch.mirrorsPerFrame);
      const drive4 = r.segments.find((s) => s.key === 'drive|L3-2|1x'), pause = r.segments.find((s) => s.key.startsWith('pause'));
      expect('倒車畫面有拍、有更新次數', drive4 && drive4.passes.monitor !== 'inactive' && drive4.mirrors.monitor > 30, drive4?.mirrors);
      expect('左右鏡各約 2/5 格、圓鏡 1/5 格', drive4 && drive4.mirrors.mirL > drive4.mirrors.mirC * 1.5 && drive4.mirrors.mirR > drive4.mirrors.mirC * 1.5, drive4?.mirrors);
      const pb = r.pauseDirty.before, pa = r.pauseDirty.after, cnt = (x, id) => (x?.[id] === 'inactive' || !x ? 0 : x[id].renders);
      expect('暫停時鏡子不拍，invalidate 後每面補拍一次', ['mirL', 'mirR', 'mirC'].every((id) => cnt(pa, id) - cnt(pb, id) === 1), { before: pb, after: pa });
      expect('暫停段的主畫面照畫', pause && pause.passes.main !== 'inactive', pause?.passes);
      expect('換關記在切換、帶載入時間', r.transitions.some((t) => t.to === 'drive|L2|1x' || (t.to?.includes('L2') && t.loadMs > 0)) && r.transitions.some((t) => t.loadMs > 0), r.transitions);
      expect('第 2 關另成一段', r.segments.some((s) => s.key === 'drive|L2|1x'));
      if (r.gpuTimer.status === 'ok') {
        expect('GPU：各鏡頭與整格都有樣本', drive4.gpuTotal > 0 && ['main', 'mirL', 'mirR', 'mirC', 'monitor'].every((id) => drive4.gpuPass[id] > 0), { total: drive4.gpuTotal, pass: drive4.gpuPass });
        expect('GPU query 沒有重疊、全部回收', r.queryLog.overlap === 0 && r.queryLog.created - r.queryLog.deleted === r.gpuTimer.pending && r.gpuTimer.pending <= 48, { log: r.queryLog, timer: r.gpuTimer });
      } else console.log('（這台瀏覽器不支援 GPU 計時，GPU 項目標 N/A：' + r.gpuTimer.reason + '）');
      expect('匯出 JSON', r.export.format === 'bus-simulator-perf/1' && r.export.segments >= 3 && r.export.loads >= 1, r.export);
      expect('下載量測結果是 .md，內容與匯出一致', /^perf-L\d[\d-]*\.md$/.test(r.download.name) && r.download.type.startsWith('text/markdown') && r.download.seconds >= 1 && r.download.sameSegments && r.download.summary, r.download);
      const parts = ['busRulesService', 'vehiclesIncludingVisuals', 'pedestriansIncludingVisuals', 'hudMap', 'audio', 'lights', 'worldMatrix', 'cameraLayout', 'pedestrianVisuals', 'vehicleVisuals', 'cityVisuals'];
      expect('詳細模式：物理步、遠距批次及 CPU 分項', r.cpu && r.cpu.steps >= r.cpu.farBatches && r.cpu.steps <= 3 * r.cpu.farBatches &&
        Number.isFinite(r.cpu.simMsPerStep) && Number.isFinite(r.cpu.simMsPerSecond) && parts.every((key) => Number.isFinite(r.cpu.cpuPartsMsPerFrame[key])), r.cpu);
      expect('容量估算', r.memory.totalMiB > 0 && r.memory.geometries > 0, { total: r.memory.totalMiB, geo: r.memory.geometryMiB, tex: r.memory.textureMiB, rt: r.memory.renderTargetMiB, fb: r.memory.drawingBuffer });
      console.log(r.text.join('\n'));
      game = await openGame({});
      try { r = await call(game, offCheck); } finally { await game.close(); }
      expect('未開診斷：沒有 __perf、沒有 HUD、不載入診斷模組、不建 GPU query', r.perf === 'undefined' && !r.box && r.perfModules.length === 0 && r.queryLog.created === 0, r);
      console.log(fails.length ? `失敗 ${fails.length} 項` : '全部通過');
      if (fails.length) process.exitCode = 1;
    } else if (mode === 'cpu') {
      const { createHash } = require('node:crypto');
      const game = await openGame({});
      try {
        const traceEvents = [];
        let traceDone;
        game.on('Tracing.dataCollected', (p) => traceEvents.push(...p.value));
        game.on('Tracing.tracingComplete', () => traceDone());
        await game.send('Tracing.start', { categories: 'devtools.timeline,v8', transferMode: 'ReportEvents' });
        const rows = await call(game, cpuMeasure);
        const traced = new Promise((resolve) => { traceDone = resolve; });
        await game.send('Tracing.end');
        await traced;
        for (const { initial, ...row } of rows) {
          row.scene = createHash('sha256').update(JSON.stringify(initial)).digest('hex').slice(0, 12);
          console.log(JSON.stringify(row));
        }
        // 兩種場景合計，含進關建場景
        const gc = { minor: 0, major: 0, ms: 0 };
        for (const e of traceEvents) {
          if (e.ph !== 'X' || (e.name !== 'MinorGC' && e.name !== 'MajorGC')) continue;
          gc[e.name === 'MinorGC' ? 'minor' : 'major']++;
          gc.ms += e.dur / 1000;
        }
        console.log(JSON.stringify({ gc }));
        for (let round = 1; round <= 5; round++) {
          const info = await call(game, switchRound);
          await game.send('HeapProfiler.collectGarbage');
          const { usedSize } = await game.send('Runtime.getHeapUsage');
          console.log(JSON.stringify({ round, heapMB: +(usedSize / 1048576).toFixed(1), ...info }));
        }
      } finally { await game.close(); }
    } else if (mode === 'traffic-run') {
      const seconds = Number(opt('seconds', 1800));
      for (const seed of opt('seeds', '1614,7,41,77,2026').split(',').map(Number)) {
        const game = await openGame({});
        try {
          const result = await call(game, async (seed, seconds) => {
            let state = seed;
            Math.random = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296;
            const { STATS, act } = await import('./js/traffic.js');
            const R = await import('./js/roadnet.js'), { placeBusAt } = await import('./js/state.js');
            const sim = window.__sim;
            await sim.startLevel(4);
            // 公車停在總站時只有附近幾台車啟用；每 60 秒把公車移到下一個號誌路口旁的路外（同 tests/traffic.js junctionJams），讓各路口車流輪流啟用
            const spots = [];
            for (const n of R.NODES.filter((x) => x.signal && !x.rb)) {
              let spot = null;
              for (const h of R.HALVES.filter((x) => x.to === n)) for (let back = 45; !spot && back >= 15; back -= 10) for (const lat of [8, 12, 16]) {
                const P = h.P(Math.max(h.sIn + 2, h.sOut - back), h.type.half + lat), r = { x: -P.tz, z: P.tx };
                if ([-7, 0, 7].every((f) => [-2, 2].every((w) => R.offRoad(P.x + P.tx * f + r.x * w, P.z + P.tz * f + r.z * w) > 2))) { spot = P; break; }
              }
              if (spot) spots.push(spot);
            }
            const park = (k) => { const P = spots[k % spots.length]; placeBusAt(P.x, P.z, Math.atan2(P.tx, P.tz)); sim.bus.v = 0; sim.bus.hand = true; };
            park(0);
            const initial = JSON.stringify(sim.cars.map(c => [c.kind, c.x, c.z, c.h, c.v]));
            const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(initial)))).slice(0, 8);
            const start = sim.app.time, rows = [];
            for (let i = 1; i <= seconds * 20; i++) {
              sim.advanceFrame(0.05);
              if (!(i % 1200)) park(i / 1200);
              if (!(i % 6000) || i === seconds * 20) {
                const kinds = {};
                for (const c of sim.cars) kinds[c.kind] = (kinds[c.kind] ?? 0) + 1;
                rows.push({ elapsed: sim.app.time - start, kinds, active: act.length, ...structuredClone(STATS) });
              }
            }
            if (Math.abs(sim.app.time - start - seconds) > 0.02) throw Error('模擬推進時間不符');
            return { seed, hash, rows };
          }, seed, seconds);
          console.log(JSON.stringify(result));
        } finally { await game.close(); }
      }
    } else if (mode === 'bench') {
      const runs = Number(opt('runs', 2)), m = opt('mode', 'compact'), frames = Number(opt('frames', 360));
      const scenes = opt('scenes', 'L4,L4hill,L5,L4ext,L4rev,L2,L3,L1').split(',');
      const results = [];
      const variants = ['', ...(opt('ab') ? opt('ab').split(',') : [])], rates = opt('cpu') ? opt('cpu').split(',').map(Number) : [null], isolate = args.includes('--isolate');
      for (let run = 1; run <= runs; run++) for (const scene of scenes) for (const variant of (run % 2 ? variants : [...variants].reverse())) for (const rate of rates) {
        const params = new URLSearchParams(variant.replaceAll('+', '&'));
        const game = await openGame({ performance: m === 'detail' ? 'detail' : '', ...Object.fromEntries(params) }, isolate);   // 每個場景重新開頁，互不影響；A/B 每輪交換先後
        try { const benchMs = rate ? await throttle(game, rate) : null; const r = await call(game, benchScene, scene, frames); r.run = run; r.variant = variant || 'base'; r.cpuRate = rate ?? 1; r.cpuBenchMs = benchMs; results.push(r); console.log(JSON.stringify({ run, scene, variant: r.variant, cpuRate: r.cpuRate, cpuBenchMs: benchMs, cpu: r.cpu, gpuTotal: r.gpuTotal, gpuPass: r.gpuPass, draws: r.draws, tris: r.tris, mirrorUpdates: r.mirrorUpdates, resources: r.resources })); }
        finally { await game.close(); }
      }
      const out = opt('out');
      if (out) fs.writeFileSync(out, JSON.stringify({ url, mode: m, frames, date: new Date().toISOString(), results }, null, 1));
    } else if (mode === 'calibrate') {
      const phoneBench = Number(args[1]);
      if (!(phoneBench > 0)) throw Error('用法：node tests/perf-diagnostics.cjs calibrate <手機開 tests/cpu-bench.html 得到的 ms>');
      const game = await openGame({ performance: '' });
      let rate;
      try {
        // 放慢是週期性暫停執行緒，倍數與實際變慢的比例不是線性：在 1～30 倍之間對數二分，逼近到手機基準的 ±10%
        const pcBench = await throttle(game, 1);
        let lo = 1, hi = 30, measured = pcBench;
        rate = Math.min(hi, Math.max(lo, phoneBench / pcBench));
        for (let k = 0; k < 8; k++) {
          measured = await throttle(game, rate);
          if (Math.abs(measured / phoneBench - 1) <= 0.1) break;
          if (measured > phoneBench) hi = rate; else lo = rate;
          rate = Math.sqrt(lo * hi);
        }
        rate = +rate.toFixed(2);
        console.log(`這台電腦基準 ${pcBench} ms，手機 ${phoneBench} ms；放慢 ${rate} 倍後基準 ${measured} ms`);
      } finally { await game.close(); }
      console.log(`之後比較改前改後可用：node tests/perf-diagnostics.cjs bench --scenes=L4 --cpu=1,${rate}。繪製在另一個 GPU 程序執行、不受放慢影響，只能比較改前改後的比例`);
      for (const r of [1, rate]) {
        const g = await openGame({ performance: '' });
        try { await throttle(g, r); const x = await call(g, benchScene, 'L4', 360); console.log(JSON.stringify({ cpuRate: r, cpu: x.cpu, gpuTotal: x.gpuTotal, draws: x.draws })); } finally { await g.close(); }
      }
    } else if (mode === 'overhead') {
      const runs = Number(opt('runs', 3)), frames = Number(opt('frames', 600)), rows = {};
      for (let run = 1; run <= runs; run++) for (const [name, query] of [['off', {}], ['compact', { performance: '' }], ['detail', { performance: 'detail' }]]) {
        const game = await openGame(query);
        try { const r = await call(game, overheadRun, frames); (rows[name] ??= []).push(r); console.log(JSON.stringify({ run, mode: name, ...r })); }
        finally { await game.close(); }
      }
      for (const name in rows) { const v = rows[name], avg = (k) => +(v.reduce((s, r) => s + r[k], 0) / v.length).toFixed(2); console.log(`${name.padEnd(8)} 平均 ${avg('mean')}  P50 ${avg('p50')}  P95 ${avg('p95')}  P99 ${avg('p99')} ms（${v.length} 輪平均）`); }
    } else throw Error('不認得的模式：' + mode + '（check、bench、calibrate、overhead、cpu、traffic-run）');
  } finally { await stopChrome(); }
}
main().catch((error) => { console.error(error.message ?? error); process.exitCode = 1; });