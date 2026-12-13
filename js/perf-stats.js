// 效能診斷的純統計（不碰 DOM、WebGL）：直方圖分位數、環形緩衝、分段記錄器。Node 單元測試直接匯入（tests/perf-stats.mjs）
// 只在網址加 ?performance 時由 perf-core.js 使用；正常遊玩不載入

// 固定寬度直方圖：每個樣本都進來（逐影格），分位數的解析度是一格寬度；超出上限的樣本另存精確值（有上限）
export class Hist {
  constructor(bin = 0.25, max = 300, keep = 1024) {
    this.bin = bin; this.max = max; this.keep = keep;
    this.bins = new Uint32Array(Math.ceil(max / bin));
    this.over = [];   // 超出 max 的精確值（最多 keep 筆，再多只記個數）
    this.overLost = 0;
    this.n = 0; this.sum = 0; this.hi = -Infinity; this.lo = Infinity;
  }
  add(v) {
    if (!(v >= 0)) return;   // NaN、負值不收
    this.n++; this.sum += v;
    if (v > this.hi) this.hi = v;
    if (v < this.lo) this.lo = v;
    if (v < this.max) this.bins[Math.floor(v / this.bin)]++;
    else if (this.over.length < this.keep) this.over.push(v);
    else this.overLost++;
  }
  mean() { return this.n ? this.sum / this.n : null; }
  // 最近排名法（第 ceil(p·n) 小的樣本）；落在格內時回傳該格中點
  quantile(p) {
    if (!this.n) return null;
    const k = Math.max(1, Math.ceil(p * this.n));
    let c = 0;
    for (let i = 0; i < this.bins.length; i++) {
      c += this.bins[i];
      if (c >= k) return Math.min(this.hi, Math.max(this.lo, (i + 0.5) * this.bin));
    }
    const rest = k - c;   // 落在超出上限的部分
    if (rest <= this.over.length) { const s = [...this.over].sort((a, b) => a - b); return s[rest - 1]; }
    return this.hi;   // 超出上限的樣本太多、沒全留：回傳最大值（標記為估計）
  }
  summary(digits = 2) {
    const r = (v) => (v === null || !isFinite(v) ? null : +v.toFixed(digits));
    return { n: this.n, mean: r(this.mean()), p50: r(this.quantile(0.5)), p95: r(this.quantile(0.95)), p99: r(this.quantile(0.99)), max: r(this.n ? this.hi : null), resolution: this.bin, approxTail: this.overLost > 0 };
  }
}

// 最近 cap 筆的環形緩衝（HUD 的近 10 秒分位數用）
export class Ring {
  constructor(cap) { this.a = new Float64Array(cap); this.cap = cap; this.n = 0; this.i = 0; this.tmp = new Float64Array(cap); }
  push(v) { this.a[this.i] = v; this.i = (this.i + 1) % this.cap; if (this.n < this.cap) this.n++; }
  clear() { this.n = 0; this.i = 0; }
  quantiles(ps) {   // 精確的最近排名分位數；回傳陣列（重用 tmp，不建大型暫存）
    if (!this.n) return ps.map(() => null);
    const s = this.tmp.subarray(0, this.n);
    s.set(this.n === this.cap ? this.a : this.a.subarray(0, this.n));
    s.sort();
    return ps.map((p) => s[Math.max(1, Math.ceil(p * this.n)) - 1]);
  }
  mean() { if (!this.n) return null; let t = 0; for (let k = 0; k < this.n; k++) t += this.a[k]; return t / this.n; }
}

export const exactQuantile = (values, p) => { const s = [...values].sort((a, b) => a - b); return s.length ? s[Math.max(1, Math.ceil(p * s.length)) - 1] : null; };

export const PASS_IDS = ['main', 'mirL', 'mirR', 'mirC', 'monitor', 'overlay'];
export const MIRROR_IDS = ['mirL', 'mirR', 'mirC', 'monitor'];
const MAX_SEGMENTS = 32, MAX_TRANSITIONS = 500, MAX_SECONDS = 7200;

function newSegment(key, meta) {
  const passes = {}, gpuPass = {}, mirrors = {};
  for (const id of PASS_IDS) { passes[id] = { renders: 0, draws: 0, tris: 0, cpu: 0 }; gpuPass[id] = new Hist(0.05, 50); }
  for (const id of MIRROR_IDS) mirrors[id] = { updates: 0, interval: new Hist(1, 1000) };
  return {
    key, ...meta, frames: 0, wallMs: 0, long33: 0, long50: 0,
    interval: new Hist(0.25, 300), cpu: new Hist(0.1, 200), cpuMax: 0,
    part: { sim: 0, mirrors: 0, main: 0, other: 0 },
    draws: new Hist(1, 4000), tris: new Hist(2000, 1e7), drawsSum: 0, trisSum: 0,
    gpuTotal: new Hist(0.05, 100), gpuFramesIncomplete: 0, gpuPass, passes, mirrors,
    sim: { simSec: 0, droppedMs: 0, backlogMax: 0 },
  };
}

// 分段記錄器：每個主影格呼叫 frame()；段落（正常駕駛、FSD 倍速、暫停、選單…依關卡）分開統計。
// 段落切換那一格的間隔（含載入關卡的卡頓、背景回來）不併進任何段落，另外記在 transitions，不會悄悄消失
export class Recorder {
  constructor() { this.winId = 0; this.reset(); }
  reset() {
    this.winId++;
    this.state = 'live';          // live（開頁或重置後一直累積）／recording（有暖機與時長）／stopped（凍結）
    this.startedAt = null; this.warmupUntil = 0; this.stopAt = Infinity; this.label = '';
    this.segments = new Map(); this.transitions = []; this.transitionsLost = 0; this.seconds = []; this.secondsLost = 0;
    this.lastKey = null; this.lastNow = null; this.lastUpdate = {}; this.pendingGap = null;
    this.firstNow = null; this.measuredMs = 0;
    this.skipped = { warmup: 0, stopped: 0, segmentOverflow: 0 };
    this.gpu = { lateDropped: 0 };
  }
  // durationMs 0 = 不限時；warmupMs 期間的影格不計入
  start(now, { warmupMs = 0, durationMs = 0, label = '' } = {}) {
    this.reset();
    this.state = 'recording'; this.label = label;
    this.warmupUntil = now + warmupMs;
    this.stopAt = durationMs > 0 ? now + warmupMs + durationMs : Infinity;
  }
  stop() { if (this.state !== 'stopped') { this.state = 'stopped'; this.stoppedWin = this.winId; } }
  gap(reason) { this.pendingGap = reason; }   // 下一格的間隔不是正常影格（例如切到背景回來）
  segment(key, meta) {
    let s = this.segments.get(key);
    if (!s) {
      if (this.segments.size >= MAX_SEGMENTS) { this.skipped.segmentOverflow++; key = 'overflow'; s = this.segments.get(key); }
      if (!s) { s = newSegment(key, meta); this.segments.set(key, s); }
    }
    return s;
  }
  // f：{ now, key, meta, cpu, sim, mirrors, main, draws, tris, simDt, droppedMs, backlogMs, passes: [{ id, cpu, draws, tris, rendered }], active: { mirL: bool… } }
  // 回傳本格歸屬的段落（GPU 結果晚回傳時用它對回原本的段落），不計入時回傳 null
  frame(f) {
    const prevNow = this.lastNow, prevKey = this.lastKey;
    this.lastNow = f.now; this.lastKey = f.key;
    if (this.state === 'stopped') { this.skipped.stopped++; return null; }
    if (this.state === 'recording' && f.now >= this.stopAt) { this.stop(); return null; }
    if (f.now < this.warmupUntil) { this.skipped.warmup++; this.lastUpdate = {}; return null; }
    if (this.firstNow === null) { this.firstNow = f.now; this.startedAt = f.now; }
    const seg = this.segment(f.key, f.meta);
    const interval = prevNow === null ? null : f.now - prevNow;
    if (interval !== null && (prevKey !== f.key || this.pendingGap)) {
      if (this.transitions.length < MAX_TRANSITIONS) this.transitions.push({ at: +(f.now - this.firstNow).toFixed(0), from: prevKey, to: f.key, ms: +interval.toFixed(1), reason: this.pendingGap ?? 'segment', loadMs: f.loadMs ?? null });
      else this.transitionsLost++;
      this.lastUpdate = {};
    } else if (interval !== null) {
      seg.interval.add(interval); seg.wallMs += interval; this.measuredMs += interval;
      if (interval > 1000 / 30) seg.long33++;
      if (interval > 50) seg.long50++;
    }
    this.pendingGap = null;
    seg.frames++;
    seg.cpu.add(f.cpu); if (f.cpu > seg.cpuMax) seg.cpuMax = f.cpu;
    seg.part.sim += f.sim; seg.part.mirrors += f.mirrors; seg.part.main += f.main; seg.part.other += Math.max(0, f.cpu - f.sim - f.mirrors - f.main);
    seg.draws.add(f.draws); seg.tris.add(f.tris); seg.drawsSum += f.draws; seg.trisSum += f.tris;
    seg.sim.simSec += f.simDt; seg.sim.droppedMs += f.droppedMs; if (f.backlogMs > seg.sim.backlogMax) seg.sim.backlogMax = f.backlogMs;
    for (const p of f.passes) {
      if (!p.rendered) continue;
      const a = seg.passes[p.id]; a.renders += p.rendered; a.draws += p.draws; a.tris += p.tris; a.cpu += p.cpu;
      const m = seg.mirrors[p.id];
      if (m) { m.updates++; const last = this.lastUpdate[p.id]; if (last !== undefined) m.interval.add(f.now - last); this.lastUpdate[p.id] = f.now; }
    }
    for (const id of MIRROR_IDS) if (f.active && !f.active[id]) delete this.lastUpdate[id];   // 沒在用的鏡頭（倒車未掛 R、暫停）重新起算間隔
    return seg;
  }
  // GPU 計時結果（可能晚好幾格才回來）：帶著當初的記錄視窗與段落，換關、重置後才回來的不會算到新的段落
  gpuPass(win, seg, pass, ms) {
    if (win !== this.winId || !seg || this.state === 'stopped') { this.gpu.lateDropped++; return; }
    seg.gpuPass[pass].add(ms);
  }
  gpuFrame(win, seg, ms, complete) {
    if (win !== this.winId || !seg || this.state === 'stopped') return;
    if (complete) seg.gpuTotal.add(ms); else seg.gpuFramesIncomplete++;
  }
  addSecond(row) { if (this.state === 'stopped') return; if (this.seconds.length < MAX_SECONDS) this.seconds.push(row); else this.secondsLost++; }
  summary() {
    const segs = [];
    for (const s of this.segments.values()) {
      const sec = s.wallMs / 1000, perFrame = (v) => (s.frames ? +(v / s.frames).toFixed(2) : null);
      const passes = {}, gpuPass = {}, mirrors = {};
      for (const id of PASS_IDS) {
        const a = s.passes[id];
        passes[id] = a.renders ? { renders: a.renders, perFrame: +(a.renders / s.frames).toFixed(3), drawsPerRender: +(a.draws / a.renders).toFixed(1), trisPerRender: Math.round(a.tris / a.renders), cpuPerRender: +(a.cpu / a.renders).toFixed(3) } : 'inactive';
        const g = s.gpuPass[id];
        gpuPass[id] = g.n ? { ...g.summary(3), coverage: a.renders ? +(g.n / a.renders).toFixed(3) : null } : (a.renders ? 'N/A' : 'inactive');
      }
      for (const id of MIRROR_IDS) {
        const m = s.mirrors[id];
        mirrors[id] = m.updates ? { hz: sec ? +(m.updates / sec).toFixed(1) : null, updates: m.updates, interval: m.interval.summary(1) } : 'inactive';
      }
      segs.push({
        key: s.key, state: s.state, level: s.level, speed: s.speed, frames: s.frames, seconds: +sec.toFixed(2),
        fps: sec ? +(s.interval.n / sec).toFixed(1) : null,
        frameMs: s.interval.summary(2), long33: s.long33, long50: s.long50,
        cpuMs: { ...s.cpu.summary(2), max: +s.cpuMax.toFixed(2), sim: perFrame(s.part.sim), mirrors: perFrame(s.part.mirrors), main: perFrame(s.part.main), other: perFrame(s.part.other) },
        gpuTotalMs: s.gpuTotal.n ? { ...s.gpuTotal.summary(3), incompleteFrames: s.gpuFramesIncomplete } : 'N/A',
        gpuPassMs: gpuPass,
        draws: { ...s.draws.summary(1), perSecond: sec ? Math.round(s.drawsSum / sec) : null },
        triangles: { ...s.tris.summary(0), perSecond: sec ? Math.round(s.trisSum / sec) : null },
        passes, mirrors,
        sim: { simSecPerWallSec: sec ? +(s.sim.simSec / sec).toFixed(3) : null, stepsPerSec: sec ? +(s.sim.simSec * 60 / sec).toFixed(1) : null, droppedMs: +s.sim.droppedMs.toFixed(1), backlogMaxMs: +s.sim.backlogMax.toFixed(1) },
      });
    }
    return { window: this.winId, state: this.state, label: this.label, measuredSec: +(this.measuredMs / 1000).toFixed(2), skipped: this.skipped, gpu: this.gpu, transitions: this.transitions, transitionsLost: this.transitionsLost, segments: segs, secondsLost: this.secondsLost };
  }
}