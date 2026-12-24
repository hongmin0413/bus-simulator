// 效能診斷主體（網址加 ?performance 才載入；?performance=detail 另開分類統計與詳細頁）：
// 每個主影格的間隔、CPU 工作分段、各次繪製（主畫面、左右圓鏡、倒車、HUD 疊圖）的 draws／三角形／CPU 提交與 GPU 時間、鏡面更新率、資源數、模擬負載。
// 統計與 GPU 計時在 perf-stats.js、perf-gpu.js；介面在 perf-ui.js；自動化讀 window.__perf。用法見 .agents/memory/reference-testing-tips.md「效能診斷」
import { renderer, scene } from './world.js';
import { app, bus } from './state.js';
import { LEVELS } from './levels.js';
import { Recorder, Ring, PASS_IDS, MIRROR_IDS } from './perf-stats.js';
import { GpuTimer } from './perf-gpu.js';
import { parkStats } from './geometry-park.js';

const GPU_EVERY = [1, 5];       // GPU 抽樣：每隔 1～5 格（平均 3 格）量一格，亂數間隔避免跟鏡面 5 格輪拍對齊而漏掉某面鏡子
const CAT_EVERY_MS = 1000;      // 分類統計：約每秒抽一格
const PROBE_EVERY_MS = 10000;   // 處理器速度探針：每 10 秒算一次固定的工作量，變慢就是發熱降頻
const ROLL = 600;               // HUD 的分位數取最近 600 格（60 FPS 約 10 秒）

// 自己的亂數（測試會把 Math.random 換成固定種子，診斷不能動到遊戲的亂數序列）
let rs = (performance.now() * 1000) >>> 0 || 1;
const rnd = () => { rs ^= rs << 13; rs ^= rs >>> 17; rs ^= rs << 5; return (rs >>> 0) / 4294967296; };

// 固定工作量（降為 1/10 且單次執行，避免手機降頻時自行製造 55 ms 假性卡頓），變慢代表發熱降頻
function probeCpu() {
  const t = performance.now(); let x = 1;
  for (let i = 0; i < 30000; i++) x = Math.imul(x ^ i, 1664525) + 1013904223 | 0;
  probeCpu.sink = x;
  return +(performance.now() - t).toFixed(3);
}

class Perf {
  constructor(mode, params) {
    this.mode = mode;
    this.params = params;
    this.rec = new Recorder();
    const gl = renderer.getContext();
    this.gpu = new GpuTimer(gl);
    this.glInfo = glInfo(gl);
    this.frameId = 0;
    this.f = { frameId: 0, now: 0, key: '', meta: null, cpu: 0, sim: 0, mirrors: 0, main: 0, draws: 0, tris: 0, simDt: 0, actualSteps: 0, droppedMs: 0, backlogMs: 0, loadMs: null,
      passes: PASS_IDS.map((id) => ({ id, cpu: 0, draws: 0, tris: 0, rendered: 0 })), active: {},
      onLongFrame: () => this.longFrameExtra() };
    this.slot = Object.fromEntries(this.f.passes.map((p) => [p.id, p]));
    this.metas = new Map();
    this.lastAppTime = app.time;
    this.gpuCountdown = 1;
    this.fg = null; this.cur = null;
    this.view = null;
    this.loads = []; this.loadStart = null; this.pendingLoad = null;
    // 滾動視窗（HUD 用）與每秒累計
    this.roll = { interval: new Ring(ROLL), cpu: new Ring(ROLL), gpu: new Ring(ROLL) };
    this.rollKey = null; this.rollNow = null; this.rollGap = false;
    this.sec = null; this.resetSecond(performance.now());
    this.last = null;
    this.res = { start: null, max: { geometries: 0, textures: 0, programs: 0, heapMiB: 0 }, cur: null };
    // ?performance 啟用時預設開啟分類取樣，保留面板開關可手動關閉；未帶 ?performance 時不會載入本模組。
    this.categoriesOn = true;
    this.cat = null; this.catFrame = false; this.catNext = 0; this.resetCategories();
    this.memoryEstimate = null;
    this.ui = null;
    this.selfMs = 0;   // 診斷本身每秒花的 JS 時間（自我量測，粗略）
    this.probeNext = 0;
    this.errors = [];
    this.errorKeys = new Set();
    const recordError = (message, source = '', line = 0) => {
      if (this.errors.length >= 20) return;
      const msg = String(message ?? 'Unknown error'), src = String(source ?? ''), ln = line | 0;
      const key = `${msg}|${src}|${ln}`;
      if (this.errorKeys.has(key)) return;
      this.errorKeys.add(key);
      this.errors.push({
        message: msg, source: src, line: ln,
        atMs: Math.round(performance.now()),
        busPose: [+bus.x.toFixed(1), +bus.z.toFixed(1), +bus.v.toFixed(1)],
      });
    };
    window.addEventListener('error', (e) => recordError(e.error?.message ?? e.message, e.filename, e.lineno));
    window.addEventListener('unhandledrejection', (e) => {
      const r = e.reason;
      recordError(r?.message ?? r, r?.fileName ?? 'unhandledrejection', r?.lineNumber ?? 0);
    });
    this.battery = null; this.batteryStart = null;
    navigator.getBattery?.().then((b) => { this.battery = b; this.batteryStart = this.batteryNow(); }).catch(() => {});
    const canvas = renderer.domElement;
    canvas.addEventListener('webglcontextlost', () => { this.gpu.lost((tag, why) => this.drop(tag, why)); this.rec.gap('context-lost'); this.rollGap = true; });
    canvas.addEventListener('webglcontextrestored', () => { this.gpu.restored(renderer.getContext()); this.rec.gap('context-restored'); this.rollGap = true; });
    document.addEventListener('visibilitychange', () => { if (document.hidden) { this.rec.gap('background'); this.rollGap = true; } });
  }

  batteryNow() { const b = this.battery; return b ? { level: b.level, charging: b.charging } : null; }
  // 排在瀏覽器空檔執行，不算進遊戲的 CPU 工作
  probe(t) {
    if (t < this.probeNext || document.hidden) return;
    this.probeNext = t + PROBE_EVERY_MS;
    const run = () => { if (document.hidden) return; const ms = probeCpu(); if (this.last) this.last.cpuProbeMs = ms; };
    if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 2000 });
    else setTimeout(run, 0);
  }

  // view.js 建好鏡頭後交給診斷：鏡面（含倒車）與疊圖場景，用來判斷鏡頭有沒有在用、估算 RT 容量
  attachView(v) { this.view = v; }

  currentContext() {
    const state = !app.running ? 'menu' : app.paused ? 'pause' : app.fsdRunning ? 'fsd' : 'drive';
    const speed = state === 'fsd' ? (window.__sim?.ap?.timeScale ?? 1) : 1;
    const code = LEVELS[app.level]?.code ?? `L${app.level + 1}`, key = `${state}|${code}|${speed}x`;
    const meta = this.metas.get(key) ?? this.metas.set(key, { state, level: code, levelName: LEVELS[app.level]?.name ?? null, speed }).get(key);
    return { key, meta };
  }
  rafTick(now, skipped) {
    const { key, meta } = this.currentContext();
    this.rec.recordRaf(now, key, meta, skipped);
  }
  simSteps(count) {
    if (count > 0) this.f.actualSteps += count;
  }
  fsdStep(cpuMs) {
    const now = performance.now(), { key, meta } = this.currentContext();
    this.rec.recordFsdStep(now, key, meta, cpuMs);
    this.sec.fsdSteps++;
    this.sec.fsdStepCpu += cpuMs;
  }
  fsdDecision(cpuMs) {
    if (!(cpuMs > 0)) return;
    const now = performance.now(), { key, meta } = this.currentContext();
    this.rec.recordFsdDecision(now, key, meta, cpuMs);
    this.sec.fsdDecisionCpu += cpuMs;
  }
  fsdYield(info) {
    const now = performance.now(), { key, meta } = this.currentContext();
    this.rec.recordFsdYield(now, key, meta, info);
    if (info.droppedSimMs > 0) this.sec.fsdDroppedSimMs += info.droppedSimMs;
  }
  longFrameExtra() {
    const mem = renderer.info.memory;
    const lc = this.loadCounts ? this.loadCounts() : null;
    return {
      busPose: [+bus.x.toFixed(1), +bus.z.toFixed(1), +bus.v.toFixed(1)],
      activeCars: lc?.activeCars ?? null,
      walkingPeds: lc?.walkingPeds ?? null,
      geometries: mem.geometries,
      textures: mem.textures,
      programs: renderer.info.programs?.length ?? null,
    };
  }
  // ── 每個主影格：frameBegin → passBegin/passEnd（每次 renderer.render）→ frameEnd ──
  frameBegin(now) {
    const t = performance.now();
    this.gpu.poll(t, (tag, ms) => this.result(tag, ms), (tag, why) => this.drop(tag, why));
    const f = this.f;
    this.measuring = this.categoriesOn;
    this.frameId++;
    f.frameId = this.frameId;
    f.now = now; f.cpu = f.sim = f.mirrors = f.main = f.draws = f.tris = f.actualSteps = f.droppedMs = f.backlogMs = 0;
    for (const p of f.passes) p.cpu = p.draws = p.tris = p.rendered = 0;
    const { key, meta } = this.currentContext();
    f.key = key; f.meta = meta;
    f.loadMs = this.pendingLoad; this.pendingLoad = null;
    this.fg = null;
    if (this.gpu.ok && --this.gpuCountdown <= 0) {
      this.gpuCountdown = GPU_EVERY[0] + Math.floor(rnd() * (GPU_EVERY[1] - GPU_EVERY[0] + 1));
      this.fg = { win: this.rec.winId, seg: null, expected: 0, got: 0, dropped: 0, sum: 0, bad: false, closed: false };
    }
    this.catFrame = this.categoriesOn && t >= this.catNext;
    if (this.catFrame) { this.catNext = t + CAT_EVERY_MS * (0.75 + rnd() * 0.5); this.hookCategories(true); }
    this.selfMs += performance.now() - t;
  }
  passBegin(id) {
    const s = this.slot[id], info = renderer.info.render;
    this.cur = s; this.c0 = info.calls; this.tr0 = info.triangles;
    if (this.fg) {
      if (this.gpu.begin({ fg: this.fg, pass: id }, performance.now())) this.fg.expected++;
      else this.fg.bad = true;   // 這一段沒量到（待回收滿了），這格的 GPU 總和不完整
    }
    this.t0 = performance.now();
  }
  passEnd() {
    const t = performance.now(), s = this.cur;
    if (!s) return;
    if (this.fg) this.gpu.end();
    const info = renderer.info.render, reset = renderer.info.autoReset;   // r160 預設每次 render 開頭歸零；測試若關掉 autoReset 就取差值
    s.cpu += t - this.t0; s.rendered++;
    s.draws += reset ? info.calls : info.calls - this.c0;
    s.tris += reset ? info.triangles : info.triangles - this.tr0;
    this.cur = null;
  }
  // work：整格 JS 工作（含提交繪製），sim：模擬，mirrors／main：view.js 的 renderTime
  frameEnd(work, sim, mirrors, main) {
    const t = performance.now(), f = this.f;
    this.measuring = false;
    if (this.catFrame) this.hookCategories(false);
    f.cpu = work; f.sim = sim; f.mirrors = mirrors; f.main = main;
    for (const p of f.passes) { f.draws += p.draws; f.tris += p.tris; }
    const dt = app.time - this.lastAppTime; this.lastAppTime = app.time;
    f.simDt = dt > 0 && dt < 10 ? dt : 0;
    if (this.view) for (const m of this.view.mirrors) f.active[m.id] = !!(app.running && !app.paused && m.quad.visible && (!m.monitor || m.mode));
    const seg = this.rec.frame(f);
    if (this.fg) { this.fg.seg = seg; this.fg.closed = true; if (!this.fg.expected) this.fg = null; }
    // 滾動視窗：段落切換、背景回來的那一格不算
    if (this.rollNow !== null && this.rollKey === f.key && !this.rollGap) this.roll.interval.push(f.now - this.rollNow);
    this.rollNow = f.now; this.rollKey = f.key; this.rollGap = false;
    this.roll.cpu.push(work);
    const S = this.sec;
    S.frames++; S.work += work; S.workMax = Math.max(S.workMax, work); S.sim += sim; S.mirrors += mirrors; S.main += main; S.draws += f.draws; S.tris += f.tris; S.simDt += f.simDt;
    for (const p of f.passes) if (p.rendered) { S.renders[p.id] += p.rendered; S.passCpu[p.id] += p.cpu; S.passDraws[p.id] += p.draws; }
    if (t - S.start >= 1000) this.second(t);
    this.selfMs += performance.now() - t;
  }
  simDropped(ms) { this.f.droppedMs += ms; }
  mark(name, start) {
    const end = performance.now();
    this.sec.parts[name] = (this.sec.parts[name] ?? 0) + end - start;
    return end;
  }
  backlog(ms) { this.f.backlogMs = ms; }
  loadBegin() { this.loadStart = performance.now(); }
  loadEnd(level) {
    if (this.loadStart === null) return;
    const ms = performance.now() - this.loadStart; this.loadStart = null;
    this.pendingLoad = +ms.toFixed(1);
    if (this.loads.length < 200) this.loads.push({ level: LEVELS[level]?.code ?? `L${level + 1}`, name: LEVELS[level]?.name ?? null, ms: this.pendingLoad, at: new Date().toISOString() });
  }

  // GPU 結果：照當初那一格的段落歸檔；同一格各段都回來（且沒有任何一段失敗）才算一筆整格 GPU 總和
  result(tag, ms) {
    const fg = tag.fg;
    this.rec.gpuPass(fg.win, fg.seg, tag.pass, ms);
    if (fg.win === this.rec.winId) { this.sec.gpu[tag.pass] += ms; this.sec.gpuN[tag.pass]++; }
    fg.got++; fg.sum += ms;
    this.closeGpuFrame(fg);
  }
  drop(tag, why) { const fg = tag.fg; fg.dropped++; fg.bad = true; this.sec.gpuDrops[why] = (this.sec.gpuDrops[why] ?? 0) + 1; this.closeGpuFrame(fg); }
  closeGpuFrame(fg) {
    if (!fg.closed || fg.got + fg.dropped < fg.expected) return;
    const ok = !fg.bad && fg.got === fg.expected;
    this.rec.gpuFrame(fg.win, fg.seg, fg.sum, ok);
    if (ok && fg.win === this.rec.winId) { this.roll.gpu.push(fg.sum); this.sec.gpuTotal += fg.sum; this.sec.gpuTotalN++; }
  }

  resetSecond(t) {
    const z = () => Object.fromEntries(PASS_IDS.map((id) => [id, 0]));
    this.sec = { start: t, frames: 0, work: 0, workMax: 0, sim: 0, mirrors: 0, main: 0, draws: 0, tris: 0, simDt: 0,
      parts: {}, steps: 0, farBatches: 0, fsdSteps: 0, fsdStepCpu: 0, fsdDecisionCpu: 0, fsdDroppedSimMs: 0,
      renders: z(), passCpu: z(), passDraws: z(), gpu: z(), gpuN: z(), gpuTotal: 0, gpuTotalN: 0, gpuDrops: {} };
    this.selfMs = 0;
  }
  // 約每秒一次：整理 HUD 數字、資源數、每秒摘要列
  second(t) {
    const S = this.sec, sec = (t - S.start) / 1000, n = Math.max(1, S.frames), r1 = (v) => +v.toFixed(1), r2 = (v) => +v.toFixed(2);
    const mem = renderer.info.memory, programs = renderer.info.programs?.length ?? null;
    const heap = performance.memory ? performance.memory.usedJSHeapSize / 1048576 : null;
    const resNow = { geometries: mem.geometries, textures: mem.textures, programs, heapMiB: heap === null ? null : r1(heap) };
    this.res.start ??= resNow; this.res.cur = resNow;
    for (const k in this.res.max) if (resNow[k] !== null && resNow[k] > this.res.max[k]) this.res.max[k] = resNow[k];
    const [p50, p95, p99] = this.roll.interval.quantiles([0.5, 0.95, 0.99]);
    const gpuPass = {}, hz = {};
    for (const id of PASS_IDS) gpuPass[id] = S.gpuN[id] ? r2(S.gpu[id] / S.gpuN[id]) : (S.renders[id] ? null : 'inactive');
    for (const id of MIRROR_IDS) hz[id] = S.renders[id] ? r1(S.renders[id] / sec) : (this.f.active[id] === false ? 'inactive' : 0);
    this.last = {
      t: +(performance.now() / 1000).toFixed(1), key: this.f.key, fps: Math.round(S.frames / sec),
      frameP50: p50 === null ? null : r1(p50), frameP95: p95 === null ? null : r1(p95), frameP99: p99 === null ? null : r1(p99),
      work: r2(S.work / n), workMax: r1(S.workMax), sim: r2(S.sim / n), mirrors: r2(S.mirrors / n), main: r2(S.main / n), other: r2(Math.max(0, S.work - S.sim - S.mirrors - S.main) / n),
      gpu: S.gpuTotalN ? r2(S.gpuTotal / S.gpuTotalN) : null, gpuN: S.gpuTotalN, gpuPass, gpuDrops: S.gpuDrops,
      draws: Math.round(S.draws / n), tris: Math.round(S.tris / n), drawsPerSec: Math.round(S.draws / sec), trisPerSec: Math.round(S.tris / sec),
      renders: { ...S.renders }, hz, simRate: r2(S.simDt / sec),
      cpuPartsMsPerFrame: Object.fromEntries(Object.entries(S.parts).map(([key, value]) => [key, r2(value / n)])),
      steps: S.steps, farBatches: S.farBatches, simMsPerSecond: r2(S.sim / sec), simMsPerStep: S.steps ? r2(S.sim / S.steps) : null,
      actualSteps: S.steps + S.fsdSteps, fsdSteps: S.fsdSteps, fsdStepsPerSec: r1(S.fsdSteps / sec),
      fsdStepCpuMs: S.fsdSteps ? r2(S.fsdStepCpu / S.fsdSteps) : null,
      fsdCpuMsPerSec: r2((S.fsdStepCpu + S.fsdDecisionCpu) / sec),
      fsdCpuMsPerFrame: r2((S.fsdStepCpu + S.fsdDecisionCpu) / n),
      fsdDroppedSimMs: r1(S.fsdDroppedSimMs),
      trackedJsMsPerSec: r2((S.work + S.fsdStepCpu + S.fsdDecisionCpu) / sec),
      ...resNow, selfMs: r2(this.selfMs / n),
      pose: [r1(bus.x), r1(bus.z), r1(bus.v)], battery: this.battery?.level ?? null, contextResets: parkStats().contextResets,
    };
    if (this.loadCounts) Object.assign(this.last, this.loadCounts());
    this.rec.addSecond(this.last);
    this.probe(t);
    this.resetSecond(t);
    this.ui?.update();
  }

  // ── 分類統計（詳細模式，約每秒抽一整格）：包 renderBufferDirect 依物件標籤累計 draws、三角形、實例數 ──
  resetCategories() { this.cat = { frames: 0, byPass: {} }; }
  hookCategories(on) {
    if (on) {
      if (renderer.renderBufferDirect === this.rbdWrap) return;
      const orig = this.rbdOrig = renderer.renderBufferDirect, self = this;
      this.rbdWrap = function (camera, sc, geometry, material, object, group) { self.countDraw(object, material, geometry, group); return orig.apply(this, arguments); };
      renderer.renderBufferDirect = this.rbdWrap;
      this.refreshOwners?.();
      this.cat.frames++;
    } else if (renderer.renderBufferDirect === this.rbdWrap) renderer.renderBufferDirect = this.rbdOrig;
  }
  countDraw(object, material, geometry, group) {
    const pass = this.cur?.id ?? 'other', cat = this.classify(object, material);
    const idx = geometry.index, pos = geometry.attributes.position;
    let start = 0, count = idx ? idx.count : pos ? pos.count : 0;
    const dr = geometry.drawRange;
    start = Math.max(start, dr.start); count = Math.min(count, dr.start + dr.count) - start;
    if (group) { const gs = Math.max(start, group.start), ge = Math.min(start + count, group.start + group.count); count = Math.max(0, ge - gs); }
    const inst = object.isInstancedMesh ? object.count : geometry.isInstancedBufferGeometry ? geometry.instanceCount : 1;
    const by = this.cat.byPass[pass] ??= {}, c = by[cat] ??= { draws: 0, tris: 0, instances: 0 };
    c.draws++; c.tris += Math.floor(count / 3) * inst; c.instances += inst;
  }
  classify(object, material) {
    let base = '其他';
    for (let p = object; p; p = p.parent) {
      const tag = p.userData?.perfCat;
      if (tag) { base = tag; break; }
      const owner = this.owners?.get(p);
      if (owner) { base = owner; break; }
    }
    if (material.transparent && (base === '車流' || base === '玩家公車' || base === '總站公車')) return '玻璃';
    return base;
  }
  // 車流、玩家公車沒有標籤（車輛會一直生成與移除），抽樣前用現有的車建一份對照
  async loadOwners() {
    const [{ cars, act }, { peds }, { rigs }] = await Promise.all([import('./traffic.js'), import('./peds.js'), import('./bus.js')]);
    this.trafficRefs = { cars, act, peds };
    this.refreshOwners = () => { const o = this.owners = new Map(); for (const c of cars) if (c.mesh) o.set(c.mesh, '車流'); for (const k in rigs) o.set(rigs[k].mesh, '玩家公車'); };
    this.loadCounts = () => ({ cars: cars.length, activeCars: act.length, peds: peds.length, walkingPeds: peds.reduce((s, p) => s + (p.walking ? 1 : 0), 0) });
  }
  categoryTable() {
    const out = {}, n = Math.max(1, this.cat.frames);
    for (const pass in this.cat.byPass) {
      const rows = Object.entries(this.cat.byPass[pass]).map(([cat, c]) => ({ cat, draws: +(c.draws / n).toFixed(1), tris: Math.round(c.tris / n), instances: Math.round(c.instances / n) }));
      out[pass] = rows.sort((a, b) => b.tris - a.tris);
    }
    return { sampledFrames: this.cat.frames, note: '每個主影格平均（抽樣格；鏡面每格只輪拍一面，所以鏡面數字是「每格平均」，不是每次繪製）', byPass: out };
  }
  setCategories(on) { this.categoriesOn = on; if (!on) this.hookCategories(false); }

  // ── 資源容量估算（按需執行）：場景裡的幾何 attributes／index、貼圖、鏡面 RT、畫布緩衝；共用的只算一次 ──
  estimateMemory() {
    const attrs = new Set(), geos = new Set(), texs = new Set(), MiB = (b) => +(b / 1048576).toFixed(2);
    const addGeo = (g) => { if (!g || geos.has(g)) return; geos.add(g); if (g.index) attrs.add(g.index); for (const k in g.attributes) attrs.add(g.attributes[k]); };
    const visit = (o) => {
      addGeo(o.geometry);
      if (o.isInstancedMesh) { attrs.add(o.instanceMatrix); if (o.instanceColor) attrs.add(o.instanceColor); }
      for (const m of [].concat(o.material ?? [])) for (const k in m) { const v = m[k]; if (v?.isTexture && !v.isRenderTargetTexture) texs.add(v); }
    };
    scene.traverse(visit);
    this.view?.overlay?.traverse(visit);
    let attrBytes = 0, keptBytes = 0;
    const buffers = new Set();
    for (const a of attrs) { const arr = a.isInterleavedBufferAttribute ? a.data.array : a.array; if (arr && !buffers.has(arr)) { buffers.add(arr); keptBytes += arr.byteLength; attrBytes += (a.isInterleavedBufferAttribute ? a.data.count * a.data.stride : a.count * a.itemSize) * arr.BYTES_PER_ELEMENT; } }
    let texBytes = 0, texUnknown = 0;
    for (const t of texs) {
      const img = t.image, w = img?.width ?? img?.videoWidth, h = img?.height ?? img?.videoHeight;
      if (!w || !h) { texUnknown++; continue; }
      texBytes += w * h * 4 * (t.generateMipmaps && t.minFilter !== 1006 && t.minFilter !== 1003 ? 4 / 3 : 1);
    }
    let rtBytes = 0;
    for (const m of this.view?.mirrors ?? []) rtBytes += m.rt.width * m.rt.height * (4 + (m.rt.depthBuffer ? 4 : 0));
    const gl = renderer.getContext(), ca = gl.getContextAttributes?.() ?? {}, cw = gl.drawingBufferWidth, ch = gl.drawingBufferHeight;
    const samples = ca.antialias ? (gl.getParameter(gl.SAMPLES) || 4) : 1;
    const fbBytes = cw * ch * (4 + 4) * samples + (samples > 1 ? cw * ch * 4 : 0);
    this.memoryEstimate = {
      at: new Date().toISOString(),
      geometries: geos.size, attributes: attrs.size, geometryMiB: MiB(attrBytes),
      textures: texs.size, texturesUnknownSize: texUnknown, textureMiB: MiB(texBytes),
      renderTargets: this.view?.mirrors.length ?? 0, renderTargetMiB: MiB(rtBytes),
      drawingBuffer: { width: cw, height: ch, samples, MiB: MiB(fbBytes) },
      mainMemoryArraysMiB: MiB(keptBytes + parkStats().compressedMiB * 1048576),   // 主記憶體裡留著的頂點資料（含壓縮檔）；iPhone 沒有 JS Heap 時看這個
      totalMiB: MiB(attrBytes + texBytes + rtBytes + fbBytes),
      coverage: '只算目前在場景（含隱藏物件）與鏡面疊圖裡的幾何與貼圖，共用的 attribute／貼圖只算一次；貼圖以 RGBA8 估、有 mipmap 乘 4/3；畫布以 RGBA8＋深度 32 位元×MSAA 樣本數估。不含：不在場景裡的快取幾何、著色器程式、驅動與瀏覽器合成的額外緩衝、對齊與壓縮。這不是 VRAM 實際用量',
    };
    return this.memoryEstimate;
  }

  // ── 記錄與匯出 ──
  start(opts = {}) {
    this.rec.start(this.f.now || performance.now(), opts);
    this.resetCategories();
    this.res.start = null; for (const k in this.res.max) this.res.max[k] = 0;
    this.batteryStart = this.batteryNow(); this.probeNext = 0;
    this.ui?.update();
  }
  stop() { this.rec.stop(); this.ui?.update(); }
  reset() { this.rec.reset(); this.resetCategories(); this.res.start = null; for (const k in this.res.max) this.res.max[k] = 0; this.ui?.update(); }
  meta() {
    const v = this.view, gl = renderer.getContext();
    return {
      format: 'bus-simulator-perf/1', schemaVersion: 3,
      time: new Date().toISOString(), url: location.href,   // 版本不寫進資料：分析時看 url（線上版＝當時 main 最新 commit；本機＝當時工作目錄）與 time 對 git 紀錄
      environment: navigator.webdriver ? '自動化（桌面或模擬，非手機實機）' : '一般瀏覽器',
      userAgent: navigator.userAgent, gl: this.glInfo,
      gpuTimer: { status: this.gpu.status, reason: this.gpu.reason, ...this.gpu.stats, pending: this.gpu.pending.length },
      mode: this.mode, sampling: { gpuEveryFrames: GPU_EVERY, categories: this.categoriesOn ? `約每 ${CAT_EVERY_MS} ms 一格` : '關', hudRollingFrames: ROLL },
      level: LEVELS[app.level]?.code ?? `L${app.level + 1}`, levelName: LEVELS[app.level]?.name ?? null, camMode: app.camMode, fsdSpeed: window.__sim?.ap?.timeScale ?? null,
      seed: window.__perfSeed ?? null,
      devicePixelRatio: devicePixelRatio, pixelRatio: renderer.getPixelRatio(),
      canvas: [renderer.domElement.width, renderer.domElement.height], viewport: [innerWidth, innerHeight], antialias: gl.getContextAttributes?.()?.antialias ?? null,
      renderTargets: (v?.mirrors ?? []).map((m) => ({ id: m.id, width: m.rt.width, height: m.rt.height, visible: m.quad.visible })),
      traffic: this.loadCounts ? this.loadCounts() : null,
      code: codeVersion(), hardware: { cores: navigator.hardwareConcurrency ?? null, memoryGiB: navigator.deviceMemory ?? null, saveData: navigator.connection?.saveData ?? null },
    };
  }
  exportData() {
    const summary = this.rec.summary();
    return {
      meta: this.meta(),
      summary,
      loads: this.loads,
      memoryEstimate: this.estimateMemory(),   // 匯出時一定重算一次（只掃一遍場景，不影響平常每格）
      errors: this.errors,
      resources: { start: this.res.start, current: this.res.cur, max: this.res.max, note: 'renderer.info 的計數與趨勢，不等於 VRAM' },
      startup: startupTimes(),
      geometry: parkStats(),
      battery: this.battery ? { start: this.batteryStart, end: this.batteryNow() } : 'N/A（瀏覽器不提供）',
      heap: performance.memory ? 'Chrome performance.memory（量化、非精確）' : 'N/A（瀏覽器不提供）',
      gc: 'N/A（網頁沒有可靠的 GC API；用 node tests/perf-diagnostics.cjs cpu 的 Chrome 追蹤量 GC）',
      categories: this.cat.frames ? this.categoryTable() : null,
      longFrames: summary.longFrames,
      seconds: this.rec.seconds,
    };
  }
  summaryText() {
    const d = this.exportData(), m = d.meta, lines = [];
    lines.push(`效能記錄 ${m.time}｜${m.environment}`);
    lines.push(`GPU 計時：${m.gpuTimer.status}（${m.gpuTimer.reason}）｜${m.gl.renderer ?? ''}`);
    lines.push(`畫布 ${m.canvas.join('×')}・DPR ${m.devicePixelRatio}・像素比 ${m.pixelRatio}・記錄 ${d.summary.measuredSec} 秒（${d.summary.state}）`);
    for (const s of d.summary.segments) {
      const g = s.gpuTotalMs, gp = (id) => (typeof s.gpuPassMs[id] === 'object' ? s.gpuPassMs[id].mean : s.gpuPassMs[id]);
      lines.push(`【${s.key}】${s.seconds} 秒 ${s.frames} 格・${s.fps} FPS・影格 P50 ${s.frameMs.p50} P95 ${s.frameMs.p95} P99 ${s.frameMs.p99} 最大 ${s.frameMs.max} ms・>33ms ${s.long33}・>50ms ${s.long50}`);
      lines.push(`  CPU 工作 ${s.cpuMs.mean}（P95 ${s.cpuMs.p95}、最大 ${s.cpuMs.max}）：模擬 ${s.cpuMs.sim}・鏡子 ${s.cpuMs.mirrors}・主畫面 ${s.cpuMs.main}・其他 ${s.cpuMs.other} ms｜已量測 JS ${s.trackedJsMsPerSecond} ms/s`);
      if (s.fsd) lines.push(`  FSD：實步 ${s.fsd.stepsPerSec}/s（實倍率 ${s.sim.actualSimRate}×/${s.sim.targetSimRate}×）・步均 ${s.fsd.stepCpuMs.mean}（P95 ${s.fsd.stepCpuMs.p95}）ms・FSD CPU ${s.fsd.cpuMsPerSecond} ms/s（約 ${s.fsd.cpuMsPerFrame} ms/格）・yield ${s.fsd.yields}（rAF ${s.fsd.wakeRaf}/timer ${s.fsd.wakeTimer}）・捨棄模擬 ${s.fsd.droppedSimMs} ms`);
      lines.push(`  GPU 整格 ${typeof g === 'object' ? `${g.mean}（P95 ${g.p95}、${g.n} 筆）` : g} ms｜每次：主 ${gp('main')}・左 ${gp('mirL')}・右 ${gp('mirR')}・圓 ${gp('mirC')}・倒車 ${gp('monitor')}・疊圖 ${gp('overlay')}`);
      lines.push(`  Draws ${s.draws.mean}/格（P95 ${s.draws.p95}）・三角形 ${s.triangles.mean}/格・鏡面 Hz 左 ${s.mirrors.mirL.hz ?? s.mirrors.mirL}・右 ${s.mirrors.mirR.hz ?? s.mirrors.mirR}・圓 ${s.mirrors.mirC.hz ?? s.mirrors.mirC}・倒車 ${s.mirrors.monitor.hz ?? s.mirrors.monitor}`);
    }
    const r = d.resources;
    if (r.current) lines.push(`資源 Geo ${r.start?.geometries}→${r.current.geometries}（最高 ${r.max.geometries}）・Tex ${r.start?.textures}→${r.current.textures}・Programs ${r.current.programs}・Heap ${r.current.heapMiB ?? 'N/A'} MiB`);
    if (d.loads.length) lines.push('載入：' + d.loads.map((l) => `${l.level} ${l.ms} ms`).join('、'));
    return lines.join('\n');
  }
}

// 程式指紋：各 js 檔的大小。檔案有改動大小幾乎都會變，兩份 JSON 才分得出是不是同一版
function codeVersion() {
  const files = {};
  for (const e of performance.getEntriesByType('resource')) { const m = e.name.match(/\/js\/([\w-]+\.js)/); if (m && e.decodedBodySize) files[m[1]] = e.decodedBodySize; }
  return { bytes: Object.values(files).reduce((a, b) => a + b, 0), files };
}
// 開頁到可以選關花的時間（從開始瀏覽算起，毫秒）
function startupTimes() {
  const nav = performance.getEntriesByType('navigation')[0], ready = performance.getEntriesByName('app-ready')[0], ms = (v) => (v ? Math.round(v) : null);
  const modules = performance.getEntriesByType('resource').filter((e) => /\/(js|lib)\/.*\.js/.test(e.name) && !/\/(perf|autopilot)/.test(e.name));   // 下載完之後到可操作，就是建模的時間
  return { htmlMs: ms(nav?.responseEnd), modulesMs: ms(Math.max(0, ...modules.map((e) => e.responseEnd))), readyMs: ms(ready?.startTime), cached: nav ? nav.transferSize === 0 : null };
}

function glInfo(gl) {
  const dbg = gl.getExtension('WEBGL_debug_renderer_info');
  return {
    version: gl.getParameter(gl.VERSION),
    renderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : null,
    vendor: dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : null,
  };
}

export async function createPerf(mode, params) {
  const p = new Perf(mode, params);
  window.__perf = {
    get mode() { return p.mode; },
    get last() { return p.last; },
    get gpuTimer() { return { status: p.gpu.status, reason: p.gpu.reason, ...p.gpu.stats, pending: p.gpu.pending.length }; },
    start: (o) => p.start(o), stop: () => p.stop(), reset: () => p.reset(),
    summary: () => p.rec.summary(), export: () => p.exportData(), text: () => p.summaryText(),
    estimateMemory: () => p.estimateMemory(),
    categories: (on) => { if (on !== undefined) p.setCategories(!!on); return p.cat.frames ? p.categoryTable() : null; },
    core: p,
  };
  // 車流數與分類對照要等遊戲模組都載入；不擋開頁
  setTimeout(() => p.loadOwners().then(() => p.refreshOwners()).catch((e) => console.warn('perf owners', e)), 0);
  const { installUi } = await import('./perf-ui.js');
  p.ui = installUi(p);
  return p;
}