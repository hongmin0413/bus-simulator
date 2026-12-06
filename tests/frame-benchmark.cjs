// Node 22：node tests/frame-benchmark.cjs <遊戲首頁> <本機 Chrome CDP 埠>。兩個版本使用同一支腳本。
// 輸出：兩種場景的影格 CPU 時間、量測期間 GC（Chrome 追蹤的 MinorGC／MajorGC），以及反覆切關後的 JS 堆積與 renderer.info 資源數。
const { createHash } = require('node:crypto');

function beforeLoad() {
  let seed = 1614;
  Math.random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = callback => {
    if (callback.name !== 'frame') return raf(callback);
    window.testFrame = callback;
    return 0;
  };
}

async function measure() {
  const sim = window.__sim;
  const { renderer } = await import('./js/world.js');
  const { placeBusAt } = await import('./js/state.js');
  await sim.startLevel(3);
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
    sim.loadLevel(3);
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

async function main() {
  const url = new URL(process.argv[2]), endpoint = 'http://127.0.0.1:' + Number(process.argv[3]);
  const tab = await (await fetch(endpoint + '/json/new?about:blank', { method: 'PUT' })).json();
  const socket = new WebSocket(tab.webSocketDebuggerUrl);
  try {
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
    let id = 0;
    const pending = new Map();
    const traceEvents = [];
    let traceDone;
    socket.onmessage = ({ data }) => {
      const msg = JSON.parse(data), call = pending.get(msg.id);
      if (msg.method === 'Tracing.dataCollected') traceEvents.push(...msg.params.value);
      if (msg.method === 'Tracing.tracingComplete') traceDone();
      if (!call) return;
      pending.delete(msg.id);
      if (msg.error) call.reject(Error(msg.error.message)); else call.resolve(msg.result);
    };
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      pending.set(++id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params }));
    });
    const evaluate = async expression => {
      const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (exceptionDetails) throw Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
      return result.value;
    };
    await send('Page.enable');
    await send('Page.addScriptToEvaluateOnNewDocument', { source: '(' + beforeLoad + ')()' });
    await send('Page.navigate', { url: url.href });
    const deadline = Date.now() + 90000;
    while (!await evaluate('Boolean(window.testFrame && window.__sim?.ap)')) {
      if (Date.now() >= deadline) throw Error('等待遊戲就緒逾時');
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    await send('Tracing.start', { categories: 'devtools.timeline,v8', transferMode: 'ReportEvents' });
    const rows = await evaluate('(' + measure + ')()');
    const traced = new Promise(resolve => { traceDone = resolve; });
    await send('Tracing.end');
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
      const info = await evaluate('(' + switchRound + ')()');
      await send('HeapProfiler.collectGarbage');
      const { usedSize } = await send('Runtime.getHeapUsage');
      console.log(JSON.stringify({ round, heapMB: +(usedSize / 1048576).toFixed(1), ...info }));
    }
  } finally {
    socket.close();
    await fetch(endpoint + '/json/close/' + tab.id);
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });