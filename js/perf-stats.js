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
    return { n: this.n, mean: r(this.mean()), p50: r(this.quantile(0.5)), p95: r(this.quantile(0.95)), p99: r(this.quantile(0.99)), p999: r(this.quantile(0.999)), max: r(this.n ? this.hi : null), resolution: this.bin, approxTail: this.overLost > 0 };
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
const MAX_SEGMENTS = 32, MAX_TRANSITIONS = 500, MAX_SECONDS = 7200, MAX_LONG_FRAMES = 200;
const LONG_FRAME_MS = 50;

function newThresholds() { return { over33: 0, over50: 0, over100: 0, over150: 0, over200: 0, over250: 0 }; }
function countThresholds(t, v) {
  if (v > 1000 / 30) t.over33++;
  if (v > 50) t.over50++;
  if (v > 100) t.over100++;
  if (v > 150) t.over150++;
  if (v > 200) t.over200++;
  if (v > 250) t.over250++;
}

function newSegment(key, meta) {
  const passes = {}, gpuPass = {}, mirrors = {};
  for (const id of PASS_IDS) { passes[id] = { renders: 0, draws: 0, tris: 0, cpu: 0 }; gpuPass[id] = new Hist(0.05, 50); }
  for (const id of MIRROR_IDS) mirrors[id] = { updates: 0, interval: new Hist(1, 1000) };
  return {
    key, ...meta, frames: 0, wallMs: 0, long33: 0, long50: 0,
    frameThresholds: newThresholds(), cpuThresholds: newThresholds(), overBudgetMs: 0,
    interval: new Hist(0.25, 300), cpu: new Hist(0.1, 200), cpuMax: 0,
    part: { sim: 0, mirrors: 0, main: 0, other: 0 },
    draws: new Hist(1, 4000), tris: new Hist(2000, 1e7), drawsSum: 0, trisSum: 0,
    gpuTotal: new Hist(0.05, 100), gpuFramesIncomplete: 0, gpuPass, passes, mirrors,
    sim: { simSec: 0, actualSteps: 0, droppedMs: 0, backlogMax: 0 },
    raf: { callbacks: 0, capSkipped: 0 },
    fsd: {
      steps: 0, stepCpu: new Hist(0.05, 50), stepCpuSum: 0, decisionCpuSum: 0,
      yields: 0, batchStepsSum: 0, wakeRaf: 0, wakeTimer: 0, clockResets: 0,
      waitWallMs: 0, backlogMaxWallMs: 0, droppedWallMs: 0, droppedSimMs: 0,
    },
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
    this.longFrames = []; this.longFramesLost = 0;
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
    let inSegInterval = null;
    if (interval !== null && (prevKey !== f.key || this.pendingGap)) {
      if (this.transitions.length < MAX_TRANSITIONS) this.transitions.push({ at: +(f.now - this.firstNow).toFixed(0), from: prevKey, to: f.key, ms: +interval.toFixed(1), reason: this.pendingGap ?? 'segment', loadMs: f.loadMs ?? null });
      else this.transitionsLost++;
      this.lastUpdate = {};
    } else if (interval !== null) {
      inSegInterval = interval;
      seg.interval.add(interval); seg.wallMs += interval; this.measuredMs += interval;
      if (interval > 1000 / 30) seg.long33++;
      if (interval > 50) seg.long50++;
      countThresholds(seg.frameThresholds, interval);
      if (interval > 1000 / 60) seg.overBudgetMs += interval - 1000 / 60;
    }
    this.pendingGap = null;
    seg.frames++;
    seg.cpu.add(f.cpu); if (f.cpu > seg.cpuMax) seg.cpuMax = f.cpu;
    countThresholds(seg.cpuThresholds, f.cpu);
    if ((inSegInterval !== null && inSegInterval >= LONG_FRAME_MS) || f.cpu >= LONG_FRAME_MS) {
      if (this.longFrames.length < MAX_LONG_FRAMES) {
        const extra = f.onLongFrame ? f.onLongFrame() : null;
        const passCpu = {};
        for (const p of f.passes) if (p.rendered) passCpu[p.id] = +p.cpu.toFixed(2);
        this.longFrames.push({
          frameId: f.frameId ?? null,
          atMs: +(f.now - this.firstNow).toFixed(0),
          key: f.key,
          intervalMs: inSegInterval !== null ? +inSegInterval.toFixed(1) : null,
          workMs: +f.cpu.toFixed(2),
          simMs: +f.sim.toFixed(2),
          mirrorsMs: +f.mirrors.toFixed(2),
          mainMs: +f.main.toFixed(2),
          otherMs: +Math.max(0, f.cpu - f.sim - f.mirrors - f.main).toFixed(2),
          steps: f.actualSteps ?? 0,
          droppedMs: +f.droppedMs.toFixed(1),
          backlogMs: +f.backlogMs.toFixed(1),
          draws: f.draws,
          tris: f.tris,
          passCpu,
          ...(extra || {}),
        });
      } else this.longFramesLost++;
    }
    seg.part.sim += f.sim; seg.part.mirrors += f.mirrors; seg.part.main += f.main; seg.part.other += Math.max(0, f.cpu - f.sim - f.mirrors - f.main);
    seg.draws.add(f.draws); seg.tris.add(f.tris); seg.drawsSum += f.draws; seg.trisSum += f.tris;
    seg.sim.simSec += f.simDt; seg.sim.actualSteps += f.actualSteps ?? 0; seg.sim.droppedMs += f.droppedMs; if (f.backlogMs > seg.sim.backlogMax) seg.sim.backlogMax = f.backlogMs;
    for (const p of f.passes) {
      if (!p.rendered) continue;
      const a = seg.passes[p.id]; a.renders += p.rendered; a.draws += p.draws; a.tris += p.tris; a.cpu += p.cpu;
      const m = seg.mirrors[p.id];
      if (m) { m.updates++; const last = this.lastUpdate[p.id]; if (last !== undefined) m.interval.add(f.now - last); this.lastUpdate[p.id] = f.now; }
    }
    for (const id of MIRROR_IDS) if (f.active && !f.active[id]) delete this.lastUpdate[id];   // 沒在用的鏡頭（倒車未掛 R、暫停）重新起算間隔
    return seg;
  }
  activeSegment(now, key, meta) {
    if (this.state === 'stopped') return null;
    if (this.state === 'recording' && now >= this.stopAt) { this.stop(); return null; }
    if (now < this.warmupUntil) return null;
    return this.segment(key, meta);
  }
  recordRaf(now, key, meta, skipped) {
    const seg = this.activeSegment(now, key, meta);
    if (!seg) return;
    seg.raf.callbacks++;
    if (skipped) seg.raf.capSkipped++;
  }
  recordFsdStep(now, key, meta, cpuMs) {
    const seg = this.activeSegment(now, key, meta);
    if (!seg || !(cpuMs >= 0)) return;
    seg.sim.actualSteps++;
    seg.fsd.steps++;
    seg.fsd.stepCpu.add(cpuMs);
    seg.fsd.stepCpuSum += cpuMs;
  }
  recordFsdDecision(now, key, meta, cpuMs) {
    const seg = this.activeSegment(now, key, meta);
    if (!seg || !(cpuMs >= 0)) return;
    seg.fsd.decisionCpuSum += cpuMs;
  }
  recordFsdYield(now, key, meta, info) {
    const seg = this.activeSegment(now, key, meta);
    if (!seg || !info) return;
    const f = seg.fsd;
    f.yields++;
    f.batchStepsSum += info.batchSteps ?? 0;
    if (info.wake === 'raf') f.wakeRaf++;
    else if (info.wake === 'timer') f.wakeTimer++;
    if (info.clockReset) f.clockResets++;
    if (info.waitMs > 0) f.waitWallMs += info.waitMs;
    if (info.backlogMs > f.backlogMaxWallMs) f.backlogMaxWallMs = info.backlogMs;
    if (info.droppedWallMs > 0) f.droppedWallMs += info.droppedWallMs;
    if (info.droppedSimMs > 0) f.droppedSimMs += info.droppedSimMs;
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
      const fsdTotalCpu = s.fsd.stepCpuSum + s.fsd.decisionCpuSum;
      const hasFsd = s.state === 'fsd' || s.fsd.steps > 0 || s.fsd.yields > 0;
      const fsdSummary = hasFsd ? {
        steps: s.fsd.steps,
        stepsPerSec: sec ? +(s.fsd.steps / sec).toFixed(1) : null,
        stepCpuMs: s.fsd.stepCpu.summary(3),
        stepCpuTotalMs: +s.fsd.stepCpuSum.toFixed(2),
        decisionCpuTotalMs: +s.fsd.decisionCpuSum.toFixed(2),
        cpuMsPerSecond: sec ? +(fsdTotalCpu / sec).toFixed(2) : null,
        cpuMsPerFrame: s.frames ? +(fsdTotalCpu / s.frames).toFixed(2) : null,
        yields: s.fsd.yields,
        avgBatchSteps: s.fsd.yields ? +(s.fsd.batchStepsSum / s.fsd.yields).toFixed(2) : null,
        wakeRaf: s.fsd.wakeRaf,
        wakeTimer: s.fsd.wakeTimer,
        clockResets: s.fsd.clockResets,
        waitWallMs: +s.fsd.waitWallMs.toFixed(1),
        backlogMaxWallMs: +s.fsd.backlogMaxWallMs.toFixed(1),
        droppedWallMs: +s.fsd.droppedWallMs.toFixed(1),
        droppedSimMs: +s.fsd.droppedSimMs.toFixed(1),
      } : null;
      const min = sec > 0 ? sec / 60 : 0;
      const perMin = (v) => (min > 0 ? +(v / min).toFixed(2) : null);
      segs.push({
        key: s.key, state: s.state, level: s.level, speed: s.speed, frames: s.frames, seconds: +sec.toFixed(2),
        fps: sec ? +(s.interval.n / sec).toFixed(1) : null,
        frameMs: s.interval.summary(2), long33: s.long33, long50: s.long50,
        frameThresholds: { ...s.frameThresholds, over50PerMin: perMin(s.frameThresholds.over50), over100PerMin: perMin(s.frameThresholds.over100) },
        cpuThresholds: { ...s.cpuThresholds, over50PerMin: perMin(s.cpuThresholds.over50), over100PerMin: perMin(s.cpuThresholds.over100) },
        overBudgetMs: +s.overBudgetMs.toFixed(1),
        cpuMs: { ...s.cpu.summary(2), max: +s.cpuMax.toFixed(2), sim: perFrame(s.part.sim), mirrors: perFrame(s.part.mirrors), main: perFrame(s.part.main), other: perFrame(s.part.other) },
        trackedJsMsPerSecond: sec ? +((s.cpu.sum + fsdTotalCpu) / sec).toFixed(2) : null,
        raf: { callbacks: s.raf.callbacks, rendered: s.frames, capSkipped: s.raf.capSkipped },
        gpuTotalMs: s.gpuTotal.n ? { ...s.gpuTotal.summary(3), incompleteFrames: s.gpuFramesIncomplete } : 'N/A',
        gpuPassMs: gpuPass,
        draws: { ...s.draws.summary(1), perSecond: sec ? Math.round(s.drawsSum / sec) : null },
        triangles: { ...s.tris.summary(0), perSecond: sec ? Math.round(s.trisSum / sec) : null },
        passes, mirrors,
        sim: {
          simSecPerWallSec: sec ? +(s.sim.simSec / sec).toFixed(3) : null,
          targetSimRate: s.state === 'fsd' ? s.speed : (s.state === 'drive' ? 1 : 0),
          actualSimRate: sec ? +(s.sim.simSec / sec).toFixed(3) : null,
          actualSteps: s.sim.actualSteps,
          actualStepsPerSec: sec ? +(s.sim.actualSteps / sec).toFixed(1) : null,
          stepsPerSec: sec ? +(s.sim.simSec * 60 / sec).toFixed(1) : null,
          droppedMs: +s.sim.droppedMs.toFixed(1),
          backlogMaxMs: +s.sim.backlogMax.toFixed(1),
        },
        fsd: fsdSummary,
      });
    }
    return { window: this.winId, state: this.state, label: this.label, measuredSec: +(this.measuredMs / 1000).toFixed(2), skipped: this.skipped, gpu: this.gpu, transitions: this.transitions, transitionsLost: this.transitionsLost, longFrames: this.longFrames, longFramesLost: this.longFramesLost, segments: segs, secondsLost: this.secondsLost };
  }
}