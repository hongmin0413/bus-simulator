// node tests/snapshot-loss.cjs [--url=http://localhost:8765/] [--rate=2]
// 僅在測試頁替換 Worker 入口。快照照常經過 sim-bridge，另送壓縮前的名單當答案。
const { launch } = require('./version-compare.cjs');
const opt = Object.fromEntries(process.argv.slice(2).map(s => s.slice(2).split('=')));
const url = opt.url ?? 'http://localhost:8765/';

function instrument(source) {
  const workerUrl = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
  window.Worker = class extends Worker {
    constructor(src, options) {
      const sim = String(src).endsWith('/sim-worker.js');
      super(sim ? workerUrl : src, options);
      if (sim) this.addEventListener('message', ({ data }) => {
        if (data.type === 'snap') window.probe?.receive(data);
      });
    }
  };
}

async function check(speed, mode, frames) {
  const sim = window.__sim, bridge = await import('./js/sim-bridge.js');
  const { carsNear } = await import('./js/traffic.js'), st = await import('./js/state.js'), { dims } = await import('./js/config.js');
  window.fastRandom(); window.reseed(1614);
  await sim.startLevel(4);
  const raf = () => new Promise(requestAnimationFrame);
  for (let i = 0; !bridge.isSimWorkerActive(); i++) {
    if (i > 300) throw Error('Worker 未就緒');
    await raf();
  }
  let seed = 33, latest, prev, received = 0, applied = 0, forced = 0, natural = 0, stale = 0, grid = 0;
  let deleted, disabled, confirmedDelete = false, confirmedOff = false, pending = false;
  const targeted = mode === 'target';
  window.probe = { receive(data) {
    if (latest) natural++;
    const all = new Map(data.oracle.map(c => [c[0], c]));
    const off = targeted && !disabled && prev && [...prev.values()].find(([id, active]) => active && all.get(id)?.[1] === false);
    if (off) disabled = off[0];
    if (data.deleted != null) deleted = sim.cars.find(c => c.id === data.deleted);
    const random = (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
    const drop = !!off || data.deleted != null || (mode === 'random' && random < .1);
    if (drop) forced++;
    latest = { all, drop };
    prev = all;
    received++;
    pending = false;
  }};
  function consume() {
    if (!latest || latest.drop) return;
    if (!bridge.consumeSimWorkerSnapshot()) throw Error('橋接器遺失快照');
    const { all } = latest;
    latest = null;
    applied++;
    const live = new Map(sim.cars.map(c => [c.id, c]));
    let bad = 0;
    for (const [id, active, x, z, h, v, parked] of all.values()) {
      const c = live.get(id);
      if (active && (!c?.active || (!parked && (c.x !== x || c.z !== z || c.h !== h || c.v !== v)))) bad++;
      if (!active && c?.active) bad++;
    }
    for (const c of sim.cars) if (!all.has(c.id)) bad++;
    stale = Math.max(stale, bad);
    if (disabled != null && all.get(disabled)?.[1] === false && !live.get(disabled)?.active) confirmedOff = true;
    if (deleted) {
      const left = [16, 32].some(r => carsNear(deleted.x, deleted.z, r).some(c => c.id === deleted.id));
      if (left) grid++;
      if (!left && !live.has(deleted.id)) confirmedDelete = true;
    }
  }
  let time = 0;
  for (let i = 0; i < frames; i++) {
    await raf();
    consume();
    if (mode !== 'natural') {
      for (let j = 0; pending; j++) { if (j > 200) throw Error('Worker 逾時'); await raf(); }
      consume();
      // 刻意不 consume，讓下一份真正覆蓋這個緩衝。
      if (latest?.drop) latest = null;
    }
    const far = Math.floor(i / 18) % 2;
    st.placeBusAt(far ? 715 : 150, far ? 205 : 107.5, 1.57);
    pending = true;
    if (!bridge.stepSimWorker(sim.bus, st.bg, time += speed / 60, speed, dims)) throw Error('Worker 停止');
  }
  for (let j = 0; j < 12; j++) { await raf(); consume(); }
  window.probe = null;
  return { speed, mode, received, applied, forced, natural, stale, grid, confirmedDelete, confirmedOff,
    ok: applied > 0 && !grid && !stale && (mode !== 'random' || forced > 0) && (!targeted || (confirmedOff && confirmedDelete)) };
}

(async () => {
  const u = new URL('js/sim-worker.js', url);
  let source = (await (await fetch(u)).text()).replaceAll("from './", "from '" + new URL('.', u).href);
  const injection = `
    let deleted = null;
    if (self.target && ++self.round === 8) {
      const c = act.find(c => !c.parked && !c.phase);
      if (!c) throw Error('無刪車對象');
      deleted = c.id;
      releaseSlot(c);
      carGrid16.remove(c, c._k16); carGrid32.remove(c, c._k32);
      cars.splice(cars.indexOf(c), 1); act.splice(act.indexOf(c), 1);
      ${source.includes('let carsRosterDirty') ? 'carsRosterDirty = true;' : ''}
    }
    const oracle = cars.map(c => [c.id, !!c.active, Math.fround(c.x), Math.fround(c.z), Math.fround(c.h), Math.fround(c.v), c.parked]);
    packSnapshot(buf);`;
  source = source.replace('    packSnapshot(buf);', injection).replace("type: 'snap',", "type: 'snap', oracle, deleted,")
    .replace("if (data.type === 'level') {", "if (data.type === 'level') { self.round = 0; self.target = !!data.target;");
  const browser = await launch();
  try {
    const init = `(${instrument})(${JSON.stringify(source)});`;
    const p = await browser.open(url, { init, fast: true });
    await p.send('Emulation.setCPUThrottlingRate', { rate: Number(opt.rate ?? 1) });
    await p.evaluate(`Worker.prototype.postMessage = function(data, ...rest) {
      if (data.type === 'level') data.target = window.target;
      return Object.getPrototypeOf(Worker.prototype).postMessage.call(this, data, ...rest);
    }`);
    for (const speed of [1, 4]) for (const mode of ['natural', 'random', 'target']) {
      await p.evaluate('window.target = ' + (mode === 'target'));
      const result = await p.call(check, speed, mode, mode === 'target' ? 50 : 180);
      console.log(JSON.stringify(result));
      if (!result.ok) process.exitCode = 1;
    }
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });