// Node 22：在電腦上模擬手機效能（第 4 關），只能比較改前改後的比例，實際數字仍要用手機開 ?fps 實測。環境條件與限制見 .agents/memory/reference-testing-tips.md「電腦模擬手機效能」。
// 用法（遊戲伺服器要先開著）：
//   node tests/phone-emulation.cjs perf [--rates=1,2,4] [--runs=2]      每個放慢倍數的每格時間（中位數、P95、P99）與 ?fps 分段平均
//   node tests/phone-emulation.cjs calibrate <手機的基準 ms>           手機先開 tests/cpu-bench.html 按開始得到基準 ms；依這台電腦換算放慢倍數，再用該倍數跑一次第 4 關
//   node tests/phone-emulation.cjs draws                               主畫面與鏡子每次的繪製次數與來源（與裝置無關）
//   node tests/phone-emulation.cjs frames [--frames=600] [--rate=1]    依 rAF 節奏測影格間隔、CPU 提交、GPU 執行、鏡面間隔和資源
//     [--pax=45]：固定車內可見人數，只改測試分頁的乘客網格顯示，不影響上下車與計分。
//     [--spot=rb --warm=120]：公車停在圓環中心島，先跑 warm 秒讓入口排隊，再量（量圓環讓行的負擔）
// --desktop=1 使用 1366×768、像素比 1 的桌面設定，預設為橫向手機。
// 共用選項：--url=http://localhost:8765/  --port=9440（CDP 埠；連不上就自己開一個無頭 Chrome，測完關掉）  --chrome=<chrome 執行檔>（也可用環境變數 CHROME）
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { spawn } = require('node:child_process');

// ── 頁面裡執行的函式（以字串送進頁面，不能用外面的變數） ──
function beforeLoad(isolate) {
  let seed = 1614, uuid = 1;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  // isolate：three.js 建物件（generateUUID）另用一組亂數，改模型多建或少建幾何體時，車流照樣相同，改前改後才能比。計時前要停用慢速的堆疊檢查。
  window.useSceneRandom = () => { Math.random = random; };
  Math.random = !isolate ? random : () => new Error().stack.split('\n').slice(2, 5).some((line) => line.includes('three.module'))
    ? (uuid = (Math.imul(uuid, 1664525) + 1013904223) >>> 0) / 4294967296 : random();
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = callback => {
    if (callback.name !== 'frame') return raf(callback);
    window.testFrame = callback;   // 由腳本自己推進畫面，不靠真實時間
    return 0;
  };
}

async function setup() {
  const sim = window.__sim;
  await sim.startLevel(3);   // 第 4 關下班尖峰
  // 以零耗時畫出起點。若用 performance.now() 接手，進關後幾十微秒的差異就會讓補步出現在不同格。
  window.testFrame(0);
  window.emu = {
    time: 0,
    state: await import('./js/state.js'),
    spots: sim.cars.filter(c => !c.parked).slice(0, 12).map(c => ({ x: c.x, z: c.z, h: c.h })),   // 開局時行駛中的車
  };
}

// 每 every 格把公車放到某台車後方 20 m 開，回傳每格時間、?fps 第二行的分段平均與 ?fps 各數字的中位數
function drive(frames, every) {
  const sim = window.__sim, emu = window.emu, times = [], lines = [];
  for (let i = 0; i < frames; i++) {
    if (i % every === 0) {
      const c = emu.spots[(i / every) % emu.spots.length];
      emu.state.placeBusAt(c.x - Math.sin(c.h) * 20, c.z - Math.cos(c.h) * 20, c.h);
      sim.bus.hand = false;
      sim.bus.v = 10;
    }
    sim.hold(3);
    const start = performance.now();
    window.testFrame(emu.time += 16.7);
    times.push(performance.now() - start);
    const box = document.getElementById('fpsBox');
    if (box && i >= 120 && i % 60 === 59) lines.push(box.textContent);
  }
  times.sort((a, b) => a - b);
  const pick = p => +times[Math.ceil(p * times.length) - 1].toFixed(1), parts = {};
  const shown = {}, add = (name, v) => (shown[name] ??= []).push(+v);
  for (const text of lines) {
    const [first, second] = text.split('\n'), m = first.match(/(\d+) FPS・工作 ([\d.]+) ms（最長 (\d+)）/);
    add('FPS', m[1]); add('工作', m[2]); add('最長', m[3]);
    for (const seg of second.split('・')) { const [name, ms] = seg.trim().split(' '); (parts[name] ??= []).push(+ms); add(name, ms); }
  }
  for (const name in parts) parts[name] = +(parts[name].reduce((a, b) => a + b) / parts[name].length).toFixed(1);
  // ?fps 每秒顯示的各數字取中位數
  const mid = v => { v.sort((a, b) => a - b); const k = v.length >> 1; return +(v.length % 2 ? v[k] : (v[k - 1] + v[k]) / 2).toFixed(1); };
  for (const name in shown) shown[name] = mid(shown[name]);
  return { median: pick(0.5), p95: pick(0.95), p99: pick(0.99), parts, shown };
}

// 包裝 renderBufferDirect 計算每次繪製的來源，主畫面（camera）與鏡子（其他相機）分開
async function countDraws(frames, every) {
  const sim = window.__sim;
  const { renderer, scene, camera } = await import('./js/world.js');
  const { rigs } = await import('./js/bus.js');
  const owner = new Map();
  for (const c of sim.cars) owner.set(c.mesh, c.parked ? '停車' : '車流:' + (c.kind ?? '?'));
  for (const name in rigs) owner.set(rigs[name].mesh, '玩家公車');
  const label = (obj, mat) => {
    for (let p = obj; p && p !== scene; p = p.parent) if (owner.has(p)) return owner.get(p);
    const kind = mat.type.replace('Mesh', '').replace('Material', '') + (mat.map ? ' 貼圖' : '') + (mat.transparent ? ' 透明' : '');
    const verts = obj.geometry.attributes.position.count;
    return (obj.isInstancedMesh ? 'InstancedMesh ' : 'Mesh ') + kind + ' #' + (mat.color?.getHexString?.() ?? '') + ' 頂點' + verts;
  };
  const tallies = { main: new Map(), mirror: new Map() }, renders = { main: 0, mirror: 0 };
  let current = null;
  const direct = renderer.renderBufferDirect, render = renderer.render;
  renderer.renderBufferDirect = function (cam, sc, geo, mat, obj, group) {
    if (current) { const key = label(obj, mat); current.set(key, (current.get(key) ?? 0) + 1); }
    return direct.call(this, cam, sc, geo, mat, obj, group);
  };
  renderer.render = function (sc, cam) {
    const which = sc !== scene ? null : cam === camera ? 'main' : 'mirror';
    if (which) renders[which]++;
    current = which && tallies[which];
    try { return render.call(this, sc, cam); } finally { current = null; }
  };
  try { window.emuDrive(frames, every); } finally { renderer.renderBufferDirect = direct; renderer.render = render; }
  const out = {};
  for (const which of ['main', 'mirror']) {
    const n = Math.max(1, renders[which]), rows = [...tallies[which]].map(([k, v]) => [k, +(v / n).toFixed(1)]).sort((a, b) => b[1] - a[1]);
    out[which] = { renders: renders[which], perRender: +rows.reduce((a, r) => a + r[1], 0).toFixed(0), top: rows.slice(0, 40) };
  }
  return out;
}

// 每次 rAF 送一格相同輸入；間隔是瀏覽器排程時間，不是遊戲的合成時鐘，也不等於螢幕呈現時間。
async function measureFrames(frames) {
  window.useSceneRandom();
  const { renderer, scene, camera, BUILDINGS } = await import('./js/world.js');
  const { renderTime } = await import('./js/view.js');
  const { rig } = await import('./js/bus.js');
  const pax = window.emuOpt?.pax;
  const setPax = rig.setPax;
  if (pax != null) {
    if (!Number.isInteger(pax) || pax < 0 || pax > rig.pax.length) throw Error('乘客數超出範圍');
    rig.setPax = () => setPax(pax);
    rig.setPax();
  }
  const gl = renderer.getContext(), timer = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  const sim = window.__sim, mirrors = new Map(), pending = [], draw = renderer.render;
  const samples = { interval: [], cpu: [], main: [], mirror: [], gpu: [], mainCalls: [], mirrorCalls: [], mainTriangles: [], mirrorTriangles: [] };
  const summary = a => {
    if (!a.length) return null;
    a.sort((a, b) => a - b);
    const q = p => +a[Math.ceil(a.length * p) - 1].toFixed(3);
    return { n: a.length, mean: +(a.reduce((s, x) => s + x) / a.length).toFixed(3), median: q(0.5), p95: q(0.95), p99: q(0.99), max: q(1) };
  };
  const hashOf = values => {
    const text = JSON.stringify(values);
    let hash = 0;
    for (let i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) | 0;
    return hash;
  };
  const hash = hashOf([BUILDINGS.map(b => [b.x, b.z]), sim.cars.map(c => [c.kind, c.x, c.z, c.h, c.v]), sim.peds.map(p => [p.x, p.z, p.speed])]);
  let prev = 0, prevStart = 0, prevEnd = 0, disjoint = false, frame;
  const gaps = [];
  // --spot=rb：公車停在圓環中心島不動，先跑 --warm 秒讓入口排隊，鏡頭與近處車流都在圓環
  const ring = window.emuOpt?.spot === 'rb';
  if (ring) {
    const { RB } = sim.net;
    emu.state.placeBusAt(RB.x, RB.z, Math.PI / 2);
    Object.assign(sim.bus, { v: 0, hand: true });
    sim.step(Math.round((window.emuOpt.warm ?? 0) * 60));
  }
  // 只取已完成的舊格，不同步等候 GPU。計時器失效時整輪 GPU 數據作廢。
  const collect = () => {
    if (gl.getParameter(timer.GPU_DISJOINT_EXT)) disjoint = true;
    while (pending.length && gl.getQueryParameter(pending[0], gl.QUERY_RESULT_AVAILABLE)) {
      const q = pending.shift();
      samples.gpu.push(gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6);
      gl.deleteQuery(q);
    }
  };
  renderer.render = function (sc, cam) {
    draw.call(this, sc, cam);
    if (frame < 0 || sc !== scene) return;
    const key = cam === camera ? 'main' : 'mirror';
    samples[key + 'Calls'].push(this.info.render.calls);
    samples[key + 'Triangles'].push(this.info.render.triangles);
    if (cam !== camera) {
      if (!mirrors.has(cam)) mirrors.set(cam, []);
      mirrors.get(cam).push(frame);
    }
  };
  try {
    for (frame = -120; frame < frames; frame++) {
      const now = await new Promise(requestAnimationFrame), received = performance.now();
      if (frame >= 0) {
        const interval = now - prev;
        samples.interval.push(interval);
        if (interval > 50) {
          // rAF 時戳可能早於回呼開始。分開記前一格的排程延遲、遊戲耗時和回呼間隔。
          gaps.push({ frame, interval, callbackDelay: prevStart - prev, betweenCallbacks: received - prevEnd, hidden: document.hidden, cpu: samples.cpu.at(-1) });
        }
      }
      prev = now; prevStart = received;
      if (!ring && (frame === -120 || frame % 100 === 0)) {
        const c = emu.spots[Math.max(0, frame / 100) % emu.spots.length];
        emu.state.placeBusAt(c.x - Math.sin(c.h) * 20, c.z - Math.cos(c.h) * 20, c.h);
        sim.bus.hand = false; sim.bus.v = 10;
      }
      if (!ring) sim.hold(3);
      const query = timer && frame >= 0 && gl.createQuery();
      if (query) gl.beginQuery(timer.TIME_ELAPSED_EXT, query);
      const start = performance.now();
      window.testFrame(emu.time += 16.7);
      if (frame >= 0) {
        samples.cpu.push(performance.now() - start);
        samples.main.push(renderTime.main); samples.mirror.push(renderTime.mirrors);
      }
      if (query) {
        gl.endQuery(timer.TIME_ELAPSED_EXT);
        pending.push(query);
        if (pending.length >= 8) collect();
      }
      prevEnd = performance.now();
    }
    for (let i = 0; pending.length && i < 8 && !disjoint; i++) {
      await new Promise(requestAnimationFrame);
      collect();
    }
  } finally {
    if (pax != null) {
      rig.setPax = setPax;
      setPax(sim.game.onboard.length);
    }
    renderer.render = draw;
    for (const q of pending) gl.deleteQuery(q);
  }
  if (samples.mainCalls.length !== frames || sim.app.paused) throw Error('遊戲中斷，主畫面未完成指定格數');
  if (disjoint) samples.gpu.length = 0;
  for (const gap of gaps) gap.gpu = samples.gpu[gap.frame - 1];
  const endHash = hashOf([sim.cars.map(c => [c.kind, c.x, c.z, c.h, c.v, c.phase]), sim.peds.map(p => [p.x, p.z, p.walking]), sim.bus.x, sim.bus.z, sim.game.score]);
  return {
    hash, endHash, pax, fps: +(samples.mainCalls.length * 1000 / samples.interval.reduce((s, x) => s + x)).toFixed(2),
    over50: gaps.length, gaps, disjoint,
    stats: Object.fromEntries(Object.entries(samples).map(([key, a]) => [key, summary(a)])),
    mirrorGapFrames: [...mirrors.values()].map(a => summary(a.slice(1).map((v, i) => v - a[i]))),
    memory: renderer.info.memory, programs: renderer.info.programs.length, glError: gl.getError(),
  };
}

// ── Node 端 ──
const args = process.argv.slice(2), mode = args[0] ?? 'perf';
const opt = (name, fallback) => args.find(a => a.startsWith('--' + name + '='))?.split('=').slice(1).join('=') ?? fallback;
const url = opt('url', 'http://localhost:8765/'), port = Number(opt('port', 9440)), endpoint = 'http://localhost:' + port;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function findChrome() {
  const list = [opt('chrome'), process.env.CHROME,
    'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'];
  const found = list.find(p => p && fs.existsSync(p));
  if (!found) throw Error('找不到 Chrome，請用 --chrome=<路徑> 指定');
  return found;
}

// CDP 埠連得上就用現成的 Chrome；連不上就用新的暫存設定檔開一個無頭 Chrome，回傳收尾函式
async function ensureChrome() {
  if (await fetch(endpoint + '/json/version').then(r => r.ok, () => false)) return async () => {};
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'bus-phone-emu-'));
  const child = spawn(findChrome(), ['--headless=new', '--remote-debugging-port=' + port, '--user-data-dir=' + profile, '--no-first-run', '--window-size=960,540', 'about:blank'], { stdio: 'ignore' });
  for (let i = 0; !await fetch(endpoint + '/json/version').then(r => r.ok, () => false); i++) {
    if (i > 100) throw Error('無頭 Chrome 沒有在埠 ' + port + ' 啟動');
    await sleep(100);
  }
  return async () => {
    // 用 CDP 關整個瀏覽器（只砍主程序會留下子程序）
    try {
      const { webSocketDebuggerUrl } = await (await fetch(endpoint + '/json/version')).json(), ws = new WebSocket(webSocketDebuggerUrl);
      await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
      ws.send(JSON.stringify({ id: 1, method: 'Browser.close' }));
    } catch { child.kill(); }
    const timer = setTimeout(() => child.kill(), 5000);
    await new Promise(resolve => child.exitCode !== null ? resolve() : child.once('exit', resolve));
    clearTimeout(timer);
    await sleep(500);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* Chrome 還沒放開檔案就留給系統清 */ }
  };
}

async function openGame(isolate = false) {
  const tab = await (await fetch(endpoint + '/json/new?about:blank', { method: 'PUT' })).json();
  const socket = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let id = 0;
  const pending = new Map();
  socket.onmessage = ({ data }) => {
    const msg = JSON.parse(data), call = pending.get(msg.id);
    if (!call) return;
    pending.delete(msg.id);
    if (msg.error) call.reject(Error(msg.error.message)); else call.resolve(msg.result);
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => { pending.set(++id, { resolve, reject }); socket.send(JSON.stringify({ id, method, params })); });
  const evaluate = async expression => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (exceptionDetails) throw Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };
  const desktop = opt('desktop') === '1';
  await send('Emulation.setDeviceMetricsOverride', {
    width: desktop ? 1366 : 844, height: desktop ? 768 : 390,
    deviceScaleFactor: desktop ? 1 : 2, mobile: !desktop,
    screenOrientation: { type: 'landscapePrimary', angle: desktop ? 0 : 90 },
  });
  await send('Page.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', { source: '(' + beforeLoad + ')(' + isolate + ')' });
  const page = new URL(url);
  page.searchParams.set('fps', '');
  await send('Page.navigate', { url: page.href });
  const deadline = Date.now() + 90000;
  while (!await evaluate('Boolean(window.testFrame && window.__sim?.ap)')) {
    if (Date.now() >= deadline) throw Error('等待遊戲就緒逾時');
    await sleep(100);
  }
  await evaluate('(' + setup + ')()');
  await evaluate('window.emuDrive = ' + drive);   // countDraws 要在頁面裡呼叫同一個行駛方式
  const close = async () => { await send('Emulation.setCPUThrottlingRate', { rate: 1 }).catch(() => {}); socket.close(); await fetch(endpoint + '/json/close/' + tab.id).catch(() => {}); };
  return { send, evaluate, close };
}

// tests/cpu-bench.js 的基準（與手機的 tests/cpu-bench.html 同一段計算）
async function benchAt(game, rate) {
  await game.send('Emulation.setCPUThrottlingRate', { rate });
  return game.evaluate('import("./tests/cpu-bench.js").then((m) => m.cpuBench(5))');
}

async function runAt(game, rate) {
  await game.send('Emulation.setCPUThrottlingRate', { rate });
  const benchMs = await benchAt(game, rate);
  const result = await game.evaluate('(' + drive + ')(900, 150)');
  return { rate, benchMs, ...result };
}

async function main() {
  const stopChrome = await ensureChrome();
  try {
    if (mode === 'perf') {
      const rates = opt('rates', '1,2,4').split(',').map(Number), runs = Number(opt('runs', 2));
      for (let run = 1; run <= runs; run++) {
        const game = await openGame(true);   // 和 frames 一樣，建立城市與車流時隔離 Three.js 的亂數
        try {
          await game.evaluate('window.useSceneRandom()');
          for (const rate of rates) console.log(JSON.stringify({ run, ...await runAt(game, rate) }));
        } finally { await game.close(); }
      }
    } else if (mode === 'calibrate') {
      const phoneBench = Number(args[1]);
      if (!(phoneBench > 0)) throw Error('用法：node tests/phone-emulation.cjs calibrate <手機開 tests/cpu-bench.html 得到的 ms>');
      const game = await openGame();
      try {
        // 放慢是週期性暫停執行緒，倍數與實際變慢的比例不是線性：在 1～30 倍之間對數二分，逼近到手機基準的 ±10%
        const pcBench = await benchAt(game, 1);
        let lo = 1, hi = 30, rate = Math.min(hi, Math.max(lo, phoneBench / pcBench)), measured = pcBench;
        for (let k = 0; k < 8; k++) {
          measured = await benchAt(game, rate);
          if (Math.abs(measured / phoneBench - 1) <= 0.1) break;
          if (measured > phoneBench) hi = rate; else lo = rate;
          rate = Math.sqrt(lo * hi);
        }
        rate = +rate.toFixed(2);
        console.log(`這台電腦基準 ${pcBench} ms，手機 ${phoneBench} ms；放慢 ${rate} 倍後基準 ${measured} ms`);
        console.log(JSON.stringify(await runAt(game, 1)));
        console.log(JSON.stringify(await runAt(game, rate)));
        console.log(`之後比較改前改後可用：node tests/phone-emulation.cjs perf --rates=1,${rate}。鏡子與主畫面在另一個 GPU 程序執行、不受放慢影響，只能比較改前改後的比例`);
      } finally { await game.close(); }
    } else if (mode === 'frames') {
      const frames = Number(opt('frames', 600)), rate = Number(opt('rate', 1));
      if (!Number.isSafeInteger(frames) || frames < 1) throw Error('frames 必須是正整數');
      if (!Number.isFinite(rate) || rate < 1) throw Error('rate 必須是至少 1 的 CPU 放慢倍數');
      const game = await openGame(true);
      try {
        const benchMs = rate > 1 ? await benchAt(game, rate) : undefined;
        await game.evaluate('window.emuOpt = ' + JSON.stringify({ pax: opt('pax') === undefined ? undefined : Number(opt('pax')), spot: opt('spot'), warm: Number(opt('warm', 0)) }));
        const result = await game.evaluate('(' + measureFrames + ')(' + frames + ')');
        console.log(JSON.stringify({ rate, benchMs, ...result }));
      } finally { await game.close(); }
    } else if (mode === 'draws') {
      const game = await openGame(true);
      try {
        const result = await game.evaluate('(' + countDraws + ')(600, 100)');
        for (const [which, name] of [['main', '主畫面'], ['mirror', '鏡子']]) {
          const r = result[which];
          console.log(`${name}：畫了 ${r.renders} 次，每次約 ${r.perRender} 個繪製呼叫`);
          for (const [label, n] of r.top) console.log(`  ${String(n).padStart(5)}  ${label}`);
        }
      } finally { await game.close(); }
    } else throw Error('不認得的模式：' + mode + '（perf、calibrate、draws、frames）');
  } finally { await stopChrome(); }
}
main().catch(error => { console.error(error.message ?? error); process.exitCode = 1; });