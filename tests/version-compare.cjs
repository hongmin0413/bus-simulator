// Node（需內建 WebSocket）：新舊兩版配對比較。自己開無頭 Chrome，測完關掉；兩版的伺服器要先開著（舊版可用 git worktree 或複製一份，換埠執行 node server.js）。
//   node tests/version-compare.cjs perf    固定座標、同一瀏覽器交錯跑，比每格 CPU 分段與 GPU。--scenes=school,city,hill,rush --rates=1,2,4 --rounds=6 --frames=60
//     加 --raf 依畫面更新節奏測 FPS、影格間隔與鏡面最大間隔（格），模擬仍固定每格推進 16.7 ms。
//     perf 與 pixels 共用 --time=day|dusk|night、--weather=clear|rain，--nightRain 等同夜雨。perf 加 --perRound 列各輪。
//   node tests/version-compare.cjs lamps   下班尖峰夜間車燈與柔光每批次上傳位元組數。--frames=300
//   node tests/version-compare.cjs pixels  同一位置的主畫面與鏡子逐像素相減。--level=3 --count=8，可加 --nightRain
//     pixels 加 --reverse 檢查倒車畫面，--matrix 跑 3-2、3-3 四種環境與前進／倒車。
//     lamps 與 pixels 加 --syncTraffic 用主執行緒同步車流，排除 Worker 回傳時差。
//   node tests/version-compare.cjs memory  進關、回收後的主記憶體。--level=4，加 --owners 另列沒掛在場景上的陣列是哪段程式建立的
//   node tests/version-compare.cjs context 顯示卡重置兩次，前後畫面必須完全相同（手機切到背景會發生）。--level=4 --settle=5000
//   node tests/version-compare.cjs load    開頁到可操作、第一次進關各花多久。--level=4 --runs=3 --rates=1,4
//   node tests/version-compare.cjs long    長時間行駛的影格時間、堆積與資源數。--level=4 --minutes=30（遊戲時間）
// 共用：--url=http://localhost:8765/（新版） --base=http://localhost:8801/（舊版，省略就只測新版） --desktop（1366×768；預設為橫向手機） --chrome=路徑（或環境變數 CHROME）
// 判讀：perf 只看同一次執行的兩版比值，差距小於約 10% 視為雜訊。hill 是自強路，舊版沒有這條路時不可比。
const { spawn } = require('node:child_process'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), zlib = require('node:zlib'), net = require('node:net');
const [, , mode, ...rest] = process.argv;
const opt = Object.fromEntries(rest.map(a => { const [k, ...v] = a.replace(/^--/, '').split('='); return [k, v.length ? v.join('=') : true]; }));
const num = (k, d) => +(opt[k] ?? d), list = (k, d) => String(opt[k] ?? d).split(',');
const urls = [...(opt.base ? [['舊', opt.base]] : []), ['新', opt.url ?? 'http://localhost:8765/']];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const mean = a => a.reduce((x, y) => x + y, 0) / Math.max(1, a.length), round = v => +v.toFixed(2);
const quantile = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.max(0, Math.ceil(s.length * p) - 1)] ?? NaN; };

async function launch() {
  const port = await new Promise(r => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
  const root = 'http://localhost:' + port, profile = fs.mkdtempSync(path.join(os.tmpdir(), 'bus-compare-'));
  spawn(opt.chrome ?? process.env.CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe', ['--headless=new', '--remote-debugging-port=' + port, '--user-data-dir=' + profile, '--no-first-run', '--window-size=960,540',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', 'about:blank'], { stdio: 'ignore' });
  for (let i = 0; !await fetch(root + '/json/version').then(r => r.ok, () => false); i++) { if (i > 150) throw Error('Chrome 沒有啟動'); await sleep(100); }
  const connect = async (address) => {
    const socket = new WebSocket(address), calls = new Map();
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = () => reject(Error('CDP 連線失敗')); });
    let id = 0;
    socket.onmessage = ({ data }) => { const m = JSON.parse(data), c = calls.get(m.id); if (!c) return; calls.delete(m.id); m.error ? c[1](Error(m.error.message)) : c[0](m.result); };
    return (method, params = {}) => new Promise((a, b) => { calls.set(++id, [a, b]); socket.send(JSON.stringify({ id, method, params })); });
  };
  const browser = await connect((await (await fetch(root + '/json/version')).json()).webSocketDebuggerUrl);
  return {
    async open(url, { track = false, rate = 1, fast = false, init = "" } = {}) {
      const tab = await (await fetch(root + '/json/new?about:blank', { method: 'PUT' })).json(), send = await connect(tab.webSocketDebuggerUrl);
      const evaluate = async (expression) => {
        const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
        if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
        return r.result.value;
      };
      const call = (f, ...args) => evaluate(`(${f})(${args.map(x => JSON.stringify(x)).join(',')})`);
      await send('Emulation.setDeviceMetricsOverride', opt.desktop ? { width: 1366, height: 768, deviceScaleFactor: 1, mobile: false } : { width: 844, height: 390, deviceScaleFactor: 2, mobile: true });
      await send('Page.enable');
      await send('Page.addScriptToEvaluateOnNewDocument', { source: `(${beforeLoad})(${track},${fast});${init}` });
      if (rate !== 1) await send('Emulation.setCPUThrottlingRate', { rate });
      await send('Page.navigate', { url });
      for (let i = 0; !await evaluate('Boolean(window.testFrame && window.__sim?.ap)').catch(() => false); i++) { if (i > 900) throw Error('頁面沒有載入完成：' + url); await sleep(100); }
      return { send, evaluate, call, close: () => fetch(root + '/json/close/' + tab.id) };
    },
    async close() { await browser('Browser.close').catch(() => {}); await sleep(800); try { fs.rmSync(profile, { recursive: true, force: true }); } catch {} },
  };
}

// ── 頁面裡執行的函式（以字串送進頁面，不能用外面的變數） ──
function beforeLoad(track, fast) {
  // 分頁在背景時遊戲會自動暫停，測試時擋掉
  for (const e of ['visibilitychange', 'fullscreenchange']) window.addEventListener(e, x => x.stopImmediatePropagation(), true);
  Object.defineProperty(document, 'hidden', { get: () => false });
  // three.js 建物件的亂數另用一組：兩版建的物件數不同時，車流仍相同。要看呼叫堆疊、很慢，進關後改用 fastRandom
  let seed = 1614, uuid = 1;
  const next = s => (Math.imul(s, 1664525) + 1013904223) >>> 0, random = () => (seed = next(seed)) / 4294967296;
  window.reseed = s => { seed = s; };
  window.fastRandom = () => { Math.random = random; };
  window.slowRandom = () => { Math.random = () => new Error().stack.split('\n').slice(2, 5).some(l => l.includes('three.module')) ? (uuid = next(uuid)) / 4294967296 : random(); };
  if (fast) window.fastRandom(); else window.slowRandom();   // 量載入時間時不能查堆疊
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = cb => { if (cb.name !== 'frame') return raf(cb); window.testFrame = cb; return 0; };
  if (!track) return;
  window.arrays = []; Error.stackTraceLimit = 14;
  for (const name of ['Float32Array', 'Float64Array', 'Uint32Array', 'Int32Array', 'Uint16Array', 'Int16Array', 'Uint8Array', 'Int8Array']) {
    const Type = window[name];
    window[name] = new Proxy(Type, { construct(target, args, newTarget) {
      const made = Reflect.construct(target, args, newTarget === window[name] ? target : newTarget);
      if (made.byteLength > 4096) window.arrays.push([new WeakRef(made), name + ' ' + new Error().stack.split('\n').slice(2).filter(l => !l.includes('three.module')).slice(0, 3).map(l => l.trim().replace(/^at /, '').replace(/https?:\/\/[^/]+\//, '')).join(' < ')]);
      return made;
    } });
  }
}
const when = opt.nightRain ? { time: 'night', weather: 'rain' } : { time: opt.time ?? 'day', weather: opt.weather ?? 'clear' };
async function setupPerf(scene, raf, environment) {
  const st = await import('./js/state.js'), school = await import('./js/school.js'), { renderer } = await import('./js/world.js'), { renderTime } = await import('./js/view.js'), sim = window.__sim, gl = renderer.getContext(), H = Math.PI / 2;
  window.slowRandom(); window.reseed(1614); await sim.startLevel({ school: 0, city: 3, hill: 3, rush: 4 }[scene], environment); window.fastRandom(); window.reseed(77); sim.app.time = 0;
  if (environment.time !== 'day' || environment.weather === 'rain') sim.bus.headlights = 1;
  if (environment.weather === 'rain') sim.bus.wiper = true;
  const spots = scene === 'school' ? [.03, .2, .36, .52, .68, .85].map(k => { const c = school.CENTER, i = Math.floor(k * c.length), p = c[i], q = c[Math.min(c.length - 1, i + 2)]; return [sim.OX + p[0], sim.OZ + p[1], Math.atan2(q[0] - p[0], q[1] - p[1])]; })
    : scene === 'hill' ? [[720, 111, H], [756, 120.2, -1.7], [715, 150, -.6], [725, 205, .6], [780, 208, H], [735, 160, Math.PI]]
      : [[150, 107.5, H], [330, 107.5, H], [94.1, 300, 0], [294.75, 180, 0], [400, 92.5, -H], [160, 499.5, H]];
  const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2'); let time = 1000, turn = 0;
  window.runPerf = async (frames) => {
    const out = { cpu: [], sim: [], mirrors: [], main: [], gpu: [], interval: [], maxGap: 0 }, queries = [];
    let prev, frame;
    const draw = renderer.render;
    if (raf) {
      const world = await import('./js/world.js'), last = new Map();
      renderer.render = function (sc, cam) {
        if (sc === world.scene && cam !== world.camera) {
          if (frame >= 0 && last.has(cam)) out.maxGap = Math.max(out.maxGap, frame - last.get(cam));
          last.set(cam, frame);
        }
        return draw.call(this, sc, cam);
      };
    }
    const collect = () => { while (queries.length && gl.getQueryParameter(queries[0], gl.QUERY_RESULT_AVAILABLE)) { const q = queries.shift(); out.gpu.push(gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6); gl.deleteQuery(q); } };
    const [x, z, h] = spots[turn++ % spots.length], moving = scene === 'city' || scene === 'rush';
    if (scene === 'school') { Object.assign(sim.bus, { x, z, h }); st.refreshGrid(); } else st.placeBusAt(x, z, h);
    sim.bus.v = moving ? 10 : 0; sim.bus.hand = !moving;
    for (let f = -8; f < frames; f++) {
      if (raf) {
        frame = f;
        const now = await new Promise(requestAnimationFrame);
        if (f >= 0) out.interval.push(now - prev);
        prev = now;
      }
      if (moving) sim.hold?.(3);
      if (scene === 'school') { school.school.score = 100; school.school.failShown = true; if (sim.app.paused) sim.closeMenu(); }
      const q = ext && f >= 0 ? gl.createQuery() : null; if (q) gl.beginQuery(ext.TIME_ELAPSED_EXT, q);
      const t = performance.now(); window.testFrame(time += 16.7); const cpu = performance.now() - t;
      if (q) { gl.endQuery(ext.TIME_ELAPSED_EXT); queries.push(q); }
      if (f >= 0) { out.cpu.push(cpu); out.mirrors.push(renderTime.mirrors); out.main.push(renderTime.main); out.sim.push(cpu - renderTime.mirrors - renderTime.main); }
      if (!raf) await new Promise(r => { const c = new MessageChannel(); c.port1.onmessage = r; c.port2.postMessage(0); });
      if (queries.length > 4) collect();
    }
    for (let k = 0; queries.length && k < 60; k++) { await new Promise(r => setTimeout(r, 5)); collect(); }
    renderer.render = draw;
    if (sim.app.paused) throw Error('遊戲暫停，數據無效');
    return { ...out, resources: { ...renderer.info.memory, programs: renderer.info.programs.length } };
  };
  await window.runPerf(60);
}
async function setupPixels(level, environment, syncTraffic) {
  if (syncTraffic) (await import('./js/traffic.js')).trafficTrace.enabled = true;
  const sim = window.__sim, st = await import('./js/state.js'), rn = await import('./js/roadnet.js'), { renderer } = await import('./js/world.js'), view = await import('./js/view.js'), gl = renderer.getContext(), targets = new Set();
  const set = renderer.setRenderTarget; renderer.setRenderTarget = function (t, ...a) { if (t?.isXRRenderTarget) targets.add(t); return set.call(this, t, ...a); };
  window.restoreTarget = () => { renderer.setRenderTarget = set; };
  window.slowRandom(); window.reseed(1614); await sim.startLevel(level, environment); window.fastRandom();
  let s = 99, time = 1000; const random = () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff, spots = [];
  if (level === 0) { const { CENTER } = await import('./js/school.js'); while (spots.length < 60) { const k = Math.floor(random() * (CENTER.length - 3)), p = CENTER[k], q = CENTER[k + 2]; spots.push([sim.OX + p[0], sim.OZ + p[1], Math.atan2(q[0] - p[0], q[1] - p[1])]); } }
  else while (spots.length < 60) { const h = rn.HALVES[Math.floor(random() * rn.HALVES.length)], p = h.P(h.len * (.1 + .8 * random()), 3); spots.push([p.x, p.z, Math.atan2(p.tx, p.tz)]); }
  window.takePixels = async (i, reverse, appearance) => {
    const [x, z, h] = spots[i]; window.reseed(5); sim.app.time = 5;
    if (level === 0) { Object.assign(sim.bus, { x, z, h }); st.refreshGrid(); const { school } = await import('./js/school.js'); school.score = 100; school.failShown = true; } else st.placeBusAt(x, z, h);
    sim.bus.v = 0; sim.bus.hand = true;
    if (environment.time !== 'day' || environment.weather === 'rain') sim.bus.headlights = i % 2 ? 2 : 1;
    if (environment.weather === 'rain') sim.bus.wiper = true;
    if (syncTraffic) {
      // 固定模擬步數，避免載入時間或 Worker 排程不同影響車流與雨刷。
      sim.step(15);
      (await import('./js/rain.js')).updateRain(15 / 60);
      // 車牌和座位另有亂數來源。讓第二頁沿用第一頁同一批車的外觀，不動正式程式或亂數 API。
      if (!appearance) window.appearance = sim.cars.map(c => [c.seats, c.plate?.text, c.plate && [...c.plate.codes]]);
      else sim.cars.forEach((c, j) => {
        const [seats, text, codes] = appearance[j];
        c.seats = seats;
        if (codes) c.plate = { text, codes };
      });
      window.pixelState = JSON.stringify([sim.bus.x, sim.bus.z, sim.app.time,
        sim.cars.map(c => [c.kind, c.x, c.z, c.h, c.active]), sim.peds.map(p => [p.x, p.z])]);
    } else for (let k = 0; k < 3; k++) window.testFrame(time += 16.7);
    if (syncTraffic) (await import('./js/world.js')).updateLights();
    sim.eng.gear = reverse ? 'R' : 'N';
    targets.clear();
    view.invalidateMirrors(); for (let k = 0; k < 6; k++) view.render(0);
    if (reverse && ![...targets].some(t => t.width === 192)) throw Error('倒車螢幕未繪製');
    if (targets.size !== (reverse ? 4 : 3)) throw Error('鏡面數量異常');
    if (gl.getError() || renderer.info.programs.some(p => p.diagnostics?.runnable === false)) throw Error('WebGL 或 shader 錯誤');
    const images = [new Uint8Array(gl.drawingBufferWidth * gl.drawingBufferHeight * 4)];
    gl.readPixels(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight, gl.RGBA, gl.UNSIGNED_BYTE, images[0]);
    for (const t of targets) { const a = new Uint8Array(t.width * t.height * 4); renderer.readRenderTargetPixels(t, 0, 0, t.width, t.height, a); images.push(a); }
    return Promise.all(images.map(async a => { const u = new Uint8Array(await new Response(new Blob([a]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer()); let out = ''; for (let j = 0; j < u.length; j += 32768) out += String.fromCharCode.apply(null, u.subarray(j, j + 32768)); return btoa(out); }));
  };
}
async function enterForMemory(level) {
  for (let i = 0; i < 20; i++) window.testFrame(500 + i * 40);   // 跟玩家一樣先經過選單，城市才會上傳
  await new Promise(r => setTimeout(r, 4000));
  await window.__sim.startLevel(level);
  for (let i = 0; i < 20; i++) window.testFrame(2000 + i * 16.7);
  await new Promise(r => setTimeout(r, 5000));   // 等背景壓縮完成
}
async function listOwners() {
  const { scene } = await import('./js/world.js'), used = new Set(), seen = new Set(), by = {};
  scene.traverse(o => { for (const a of [...Object.values(o.geometry?.attributes ?? {}), o.geometry?.index, o.instanceMatrix, o.instanceColor]) if (a) used.add((a.array ?? a.data.array).buffer); });
  for (const [ref, stack] of window.arrays) { const a = ref.deref(); if (!a || seen.has(a.buffer) || used.has(a.buffer)) continue; seen.add(a.buffer); (by[stack] ??= [0, 0])[0] += a.buffer.byteLength; by[stack][1]++; }
  return Object.entries(by).sort((a, b) => b[1][0] - a[1][0]).slice(0, 12).map(([k, [bytes, n]]) => (bytes / 1048576).toFixed(2) + ' MB ×' + n + ' ' + k);
}
async function resetContext(level, settle) {
  const { renderer } = await import('./js/world.js'), view = await import('./js/view.js'), ready = (await import('./js/geometry-park.js').catch(() => ({}))).geometryReady ?? (() => true);
  const gl = renderer.getContext(), canvas = renderer.domElement, wait = ms => new Promise(r => setTimeout(r, ms)), event = n => new Promise(r => canvas.addEventListener(n, r, { once: true }));
  await window.__sim.startLevel(level); for (let i = 0; i < 20; i++) window.testFrame(1000 + i * 16.7); await wait(settle);
  const shot = () => { view.invalidateMirrors(); for (let i = 0; i < 6; i++) view.render(0); const a = new Uint8Array(gl.drawingBufferWidth * gl.drawingBufferHeight * 4); gl.readPixels(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight, gl.RGBA, gl.UNSIGNED_BYTE, a); return a; };
  const differ = (a, b) => { let n = 0; for (let i = 0; i < a.length; i += 4) if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]) n++; return n; };
  const before = shot(), out = { self: differ(before, shot()), resets: [] }, ext = gl.getExtension('WEBGL_lose_context');
  for (let k = 0; k < 2; k++) {
    let e = event('webglcontextlost'); ext.loseContext(); await e; await wait(0);
    e = event('webglcontextrestored'); const t = performance.now(); ext.restoreContext(); await e;
    while (!ready()) { view.render(0); await wait(10); }   // 資料還沒備妥時照常呼叫繪製，不可以出錯
    const ms = Math.round(performance.now() - t); shot(); out.resets.push({ ms, differ: differ(before, shot()) }); await wait(k ? 0 : settle);
  }
  return { ...out, glError: gl.getError() };
}
async function setupLong(level) {
  window.slowRandom(); await window.__sim.startLevel(level); window.fastRandom(); window.reseed(5);
  const st = await import('./js/state.js'), { EDGES } = await import('./js/roadnet.js'), { renderer } = await import('./js/world.js'), sim = window.__sim, roads = EDGES.filter(e => e.len > 60); let n = 0, time = 1000;
  window.runLong = async (minutes) => {
    const ms = [];
    for (let s = 0; s < minutes * 60; s++) {
      if (s % 20 === 0) { const h = roads[n++ * 7 % roads.length].halves[n & 1], q = h.P(h.len / 2, h.type.lanes[h.type.n - 1]); st.placeBusAt(q.x, q.z, Math.atan2(q.tx, q.tz)); sim.bus.v = 0; sim.bus.hand = true; }
      sim.step(56);
      for (let k = 0; k < 4; k++) { const t = performance.now(); window.testFrame(time += 16.7); ms.push(performance.now() - t); }
      if (s % 5 === 0) await new Promise(r => setTimeout(r));
      if (sim.app.paused) throw Error('遊戲暫停，數據無效');
    }
    ms.sort((a, b) => a - b);
    return { 平均ms: +(ms.reduce((a, b) => a + b) / ms.length).toFixed(2), P95: +ms[Math.floor(ms.length * .95)].toFixed(1), ...renderer.info.memory, programs: renderer.info.programs.length, 車輛: sim.cars.length };
  };
}

async function comparePixels(pages) {
  let visible = 0;
  for (let i = 0; i < num('count', 8); i++) {
    const shots = [], reverse = !!opt.reverse || (!!opt.matrix && i % 2 === 1);
    let appearance = null;
    for (const p of pages) {
      await p.send('Page.bringToFront');
      const data = await p.evaluate(`takePixels(${i},${reverse},${JSON.stringify(appearance)})`);
      shots.push(data.map(x => zlib.gunzipSync(Buffer.from(x, 'base64'))));
      if (opt.syncTraffic && !appearance) appearance = await p.evaluate('appearance');
    }
    if (opt.syncTraffic) {
      const [a, b] = await Promise.all(pages.map(p => p.evaluate('pixelState')));
      if (a !== b) throw Error('兩版車流或行人狀態不同，像素不可比');
    }
    if (shots[0].length !== shots[1].length) throw Error('鏡面數不同');
    console.log(i, shots[0].map((a, k) => { const b = shots[1][k]; if (a.length !== b.length) throw Error('尺寸不同'); let n = 0, over = 0, max = 0; for (let j = 0; j < a.length; j += 4) { const d = Math.max(Math.abs(a[j] - b[j]), Math.abs(a[j + 1] - b[j + 1]), Math.abs(a[j + 2] - b[j + 2])); if (d) n++; if (d > 1) over++; if (d > max) max = d; } visible += over; return `${k ? '鏡' + k : '主'} 不同 ${n} 差超過1階 ${over} 最大 ${max}`; }).join('｜'));
  }
  console.log('差超過 1 階合計', visible, '點（先拿同一版自己比，得到車流動作造成的基準）');
}

// ── 各模式 ──
const modes = {
  async lamps(browser) {
    for (const [tag, url] of urls) {
      const p = await browser.open(url);
      console.log(tag, await p.call(async (frames, syncTraffic) => {
        if (syncTraffic) (await import('./js/traffic.js')).trafficTrace.enabled = true;
        const { scene, renderer } = await import('./js/world.js'), sim = window.__sim;
        window.reseed(1614);
        await sim.startLevel(4, { time: 'night', weather: 'clear' });
        window.fastRandom(); window.reseed(77);
        const gl = renderer.getContext(), upload = gl.bufferSubData, buffers = new Map();
        const bytes = { matrix: 0, color: 0, glowMatrix: 0, glowColor: 0, glowMode: 0 };
        scene.traverse(m => {
          if (m.geometry?.attributes?.aGlowMode) {
            buffers.set(m.instanceMatrix.array.buffer, 'glowMatrix');
            buffers.set(m.instanceColor.array.buffer, 'glowColor');
            buffers.set(m.geometry.attributes.aGlowMode.array.buffer, 'glowMode');
          } else if (m.instanceColor && m.userData.perfCat === '車流') {
            buffers.set(m.instanceMatrix.array.buffer, 'matrix');
            buffers.set(m.instanceColor.array.buffer, 'color');
          }
        });
        if (buffers.size !== 13) throw Error('找不到五組車燈和共用柔光緩衝');
        let time = 1000;
        for (let i = 0; i < 60; i++) window.testFrame(time += 16.7);
        gl.bufferSubData = function (target, offset, data, start = 0, length) {
          const key = buffers.get(data.buffer);
          if (key) bytes[key] += (length || data.length - start) * data.BYTES_PER_ELEMENT;
          return upload.apply(this, arguments);
        };
        try {
          for (let i = 0; i < frames; i++) {
            await new Promise(requestAnimationFrame);
            window.testFrame(time += 16.7);
          }
        } finally { gl.bufferSubData = upload; }
        if (sim.app.paused || gl.getError()) throw Error('遊戲暫停或 WebGL 錯誤');
        return { frames, bytes };
      }, num('frames', 300), !!opt.syncTraffic));
      await p.close();
    }
  },
  async perf(browser) {
    const tabs = [];
    for (const [tag, url] of urls) tabs.push({ tag, page: await browser.open(url) });
    for (const scene of list('scenes', 'school,city,hill,rush')) {
      for (const t of tabs) { await t.page.send('Page.bringToFront'); await t.page.call(setupPerf, scene, !!opt.raf, when); }
      for (const rate of list('rates', '1,2,4')) {
        for (const t of tabs) t.runs = [];
        for (let r = -1; r < num('rounds', 6); r++) for (const t of r % 2 ? [...tabs].reverse() : tabs) {   // 每輪對調順序，第一輪只暖機
          await t.page.send('Page.bringToFront'); await t.page.send('Emulation.setCPUThrottlingRate', { rate: +rate });
          const run = await t.page.evaluate(`runPerf(${num('frames', 60)})`); await t.page.send('Emulation.setCPUThrottlingRate', { rate: 1 });
          if (r >= 0) {
            t.runs.push(run);
            if (opt.perRound) console.log(scene, rate + 'x', t.tag, r + 1, 'CPU 平均/P95/P99', round(mean(run.cpu)), round(quantile(run.cpu, .95)), round(quantile(run.cpu, .99)), 'GPU', run.gpu.length ? round(mean(run.gpu)) : 'N/A');
          }
        }
        for (const t of tabs) {
          const all = k => t.runs.flatMap(x => x[k]), first = tabs[0], keys = ['cpu', 'sim', 'mirrors', 'main', 'gpu'];
          if (opt.raf) console.log(scene, rate + 'x', t.tag, 'FPS', round(1000 / mean(all('interval'))), '間隔 P95/P99', round(quantile(all('interval'), .95)), round(quantile(all('interval'), .99)), '鏡面最長', Math.max(...all('maxGap')), '格');
          console.log(scene, rate + 'x', t.tag, 'CPU', round(mean(all('cpu'))), 'P95', round(quantile(all('cpu'), .95)), 'P99', round(quantile(all('cpu'), .99)), '模擬', round(mean(all('sim'))), '鏡', round(mean(all('mirrors'))), '主', round(mean(all('main'))), 'GPU', round(mean(all('gpu'))), JSON.stringify(t.runs.at(-1).resources),
            t === first ? '' : '｜新／舊 ' + keys.map(k => k + ' ' + round(quantile(t.runs.map((x, i) => mean(x[k]) / mean(first.runs[i][k])), .5))).join(' '));
        }
      }
    }
  },
  async pixels(browser) {
    if (urls.length < 2) throw Error('pixels 要有 --base');
    const pages = [];
    for (const [, url] of urls) pages.push(await browser.open(url));
    const conditions = opt.matrix ? ['day', 'dusk', 'night'].map(time => ({ time, weather: 'clear' })).concat({ time: 'night', weather: 'rain' }) : [when];
    for (const level of opt.matrix ? [3, 4] : [num('level', 3)]) for (const environment of conditions) {
      console.log('L' + level, environment.time, environment.weather);
      for (const p of pages) {
        await p.send('Page.bringToFront');
        await p.call(setupPixels, level, environment, !!opt.syncTraffic);
      }
      await comparePixels(pages);
      for (const p of pages) await p.evaluate("restoreTarget()");
    }
  },
  async memory(browser) {
    for (const [tag, url] of urls) {
      const p = await browser.open(url, { track: !!opt.owners }); await p.call(enterForMemory, num('level', 4)); await p.send('HeapProfiler.enable');
      for (let i = 0; i < 3; i++) await p.send('HeapProfiler.collectGarbage');
      const h = await p.send('Runtime.getHeapUsage'), mb = v => +(v / 1048576).toFixed(1);
      console.log(tag, '第', num('level', 4), '關 合計', mb(h.usedSize + (h.backingStorageSize ?? 0)), 'MB（物件', mb(h.usedSize), '陣列', mb(h.backingStorageSize ?? 0) + '）');
      if (opt.owners) console.log((await p.call(listOwners)).join('\n'));
      await p.close();
    }
  },
  async context(browser) {
    let bad = false;
    for (const [tag, url] of urls) { const p = await browser.open(url), r = await p.call(resetContext, num('level', 4), num('settle', 5000)); console.log(tag, JSON.stringify(r)); if (tag === '新' && (r.self || r.glError || r.resets.some(x => x.differ))) bad = true; await p.close(); }
    if (bad) throw Error('重置後畫面不同');
  },
  async load(browser) {
    for (const rate of list('rates', '1,4')) {
      const all = urls.map(() => []);
      for (let r = -1; r < num('runs', 3); r++) for (const [i, [, url]] of urls.entries()) {   // 第一輪只暖快取
        const p = await browser.open(url, { rate: +rate, fast: true });
        const v = await p.call(async (level) => { const t = performance.now(); window.testFrame(500); const a = performance.now(); await window.__sim.startLevel(level); window.testFrame(1000); return [performance.getEntriesByName('app-ready')[0].startTime, a - t, performance.now() - a]; }, num('level', 4));
        if (r >= 0) all[i].push(v); await p.close();
      }
      urls.forEach(([tag], i) => console.log(rate + 'x', tag, '開頁', Math.round(quantile(all[i].map(v => v[0]), .5)), 'ms｜選單第一格', Math.round(quantile(all[i].map(v => v[1]), .5)), 'ms｜進關到第一格', Math.round(quantile(all[i].map(v => v[2]), .5)), 'ms（中位數）'));
    }
  },
  async long(browser) {
    await Promise.all(urls.map(async ([tag, url]) => {
      const p = await browser.open(url); await p.send('HeapProfiler.enable'); await p.call(setupLong, num('level', 4));
      for (let m = 3; m <= num('minutes', 30); m += 3) { const r = await p.evaluate('runLong(3)'); await p.send('HeapProfiler.collectGarbage'); const h = await p.send('Runtime.getHeapUsage'); console.log(tag, m, '分', '合計', round((h.usedSize + (h.backingStorageSize ?? 0)) / 1048576), 'MB', JSON.stringify(r)); }
    }));
  },
};
module.exports = { launch };
if (require.main === module) (async () => {
  if (!modes[mode]) throw Error('模式：' + Object.keys(modes).join('、'));
  const browser = await launch();
  try { await modes[mode](browser); } finally { await browser.close(); }
})().catch(e => { console.error(e.message); process.exitCode = 1; });