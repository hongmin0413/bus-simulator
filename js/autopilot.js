// 自動駕駛（目前只有測試用，掛在主控台的 __sim.ap；之後要做成遊戲功能）：沿一串場地座標的點走，前進或倒車
// 不經過引擎：每格直接設車速，只用 input.drag 轉向（純追蹤）。用法與限制見 .agents/memory/reference-autopilot.md
import { clamp, dims, rpmPerMs } from './config.js';
import { setGear } from './engine.js';
import { reach, resetDrivingInput } from './input.js';
import { toast } from './ui.js';
import { perf } from './perf.js';
import * as M from './school.js';

// 找距離最近、行進方向相符的路段，避免接手時追到彎道另一側。
function entryIndex(points, x, z, h, dir, from, tolerance, alignment) {
  const fx = Math.sin(h) * dir, fz = Math.cos(h) * dir;
  let idx = -1, best = tolerance;
  for (let k = from; k < points.length - 1; k++) {
    const [px, pz] = points[k], dx = points[k + 1][0] - px, dz = points[k + 1][1] - pz;
    const length = Math.hypot(dx, dz);
    if (length < 1e-6 || dx * fx + dz * fz < length * alignment) continue;
    const t = clamp(((x - px) * dx + (z - pz) * dz) / (length * length), 0, 1);
    const gap = Math.hypot(x - px - dx * t, z - pz - dz * t);
    if (gap < best) { best = gap; idx = k; }
  }
  return idx;
}

const STEER_RATE = 0.01;   // 每格（1/60 秒）最多打多少，1 是打到底三圈
export function installAutopilot(s) {
  const PI = Math.PI;
  const ap = {
    M, PI,
    // 圓弧上的點：圓心 c、半徑 r、從角度 a0 到 a1
    arc(c, r, a0, a1, n = 30) { const p = []; for (let k = 0; k <= n; k++) { const a = a0 + (a1 - a0) * k / n; p.push([c[0] + Math.cos(a) * r, c[1] + Math.sin(a) * r]); } return p; },
    // 把折線切成每 step 公尺一點
    dense(pts, step = 0.5) { const o = [pts[0]]; for (let k = 0; k + 1 < pts.length; k++) { const [ax, az] = pts[k], [bx, bz] = pts[k + 1], n = Math.max(1, Math.round(Math.hypot(bx - ax, bz - az) / step)); for (let i = 1; i <= n; i++) o.push([ax + (bx - ax) * i / n, az + (bz - az) * i / n]); } return o; },
    // 沿 path（場地座標）開到終點。dir = 1 前進、-1 倒車；speed 公尺／秒；Ld 追蹤距離；off 追蹤點在後軸前方幾公尺
    pace: 0,   // 每格等幾毫秒：16 就是真實時間（每秒 60 格），0 是直接算完
    fsdOn: false, fsdStop: false,
    // FSD 按鈕：從目前進行到的項目開始自動開（照真實時間）；再按一次就關掉，把車交還給玩家
    resetFsd() { this.gen = (this.gen || 0) + 1; this.timeScale = 1; this.fsdOn = false; this.fsdStop = false; this.fsdSave = null; this.fsdResume = null; this.fsdSkip = 0; this.stage = 0; this.stepNo = 0; this.curStep = 0; this.curLen = 0; this.curIdx = 0; this.activePath = null; this.gearOverride = null; this.shiftT = 0; this.noGas = false; this.pace = 0; this.clk = 0; this.lastDir = 0; s.app.fsdRunning = false; s.app.fsdPause = false; window.__apOwnT = 0; s.input.drag = null; s.input.gas = 0; s.input.brake = 0; s.input.clutch = 0; document.getElementById('fsdBtn')?.classList.remove('on'); { const sp = document.getElementById('fsdSpd'); if (sp) sp.hidden = true; } },   // 換關卡時全部歸零：舊的這一輪由 gen 讓它在下一個檢查點結束（不再動遊戲狀態），畫面與輸入這裡先清乾淨
    fsdToggle() { if (this.fsdOn) { if (this.fsdStop) this.stopT = 9999; else { this.fsdStop = true; this.stopT = 0; } return; } this.fsdRun(); },   // 已經在煞車停下來的時候再按一次：立刻交還（使用者：FSD 有時候關不掉）
    stopT: 0,
    async fsdRun() {
      const btn = document.getElementById('fsdBtn'); if (!s.app.running || !s.app.fsdEnabled || s.app.paused || s.school.done || this.runGen !== undefined) return;
      resetDrivingInput(); this.activePath = null;
      s.app.fsdRunning = true; this.stage = 0; this.curStep = 0; this.curLen = 0; this.curIdx = 0; this.fsdSkip = 0; this.lastT = s.school.time; this.fsdOn = true; this.fsdStop = false;   /* 先清掉上一次的進度（不然在起步階段就暫停，存到的是舊的項目與動作編號，繼續後整段被略過只會直走） */ this.pace = 1; btn.classList.add('on'); { this.timeScale = 1; const sp = document.getElementById('fsdSpd'); if (sp) { sp.hidden = false; sp.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.s === '1')); } }   // 每次開啟都回到 1 倍（使用者）
      this.gearOverride = null; this.noGas = false; this.out = []; this.hits = []; this.lastDir = 0; this.shiftT = 0;
      this.runGen = this.gen = this.gen || 0; let aborted = false;   // 換關卡（resetFsd）時 gen 加一，舊的這一輪在下一次 steps 就丟 fsd-abort 結束，不會接著在新關卡裡亂開（使用者：開著 FSD 換關卡會有問題）
      try {
        const c = s.school.cur, stages = ['runS', 'runPark', 'runAlley', 'runGarage', 'runSouthGear', 'runFinish'];
        let st = c === 0 ? 0 : c <= 3 ? c : c <= 8 ? 4 : 5, skip = 0;
        const sv = this.fsdSave;
        this.fsdResume = null;
        if (sv && sv.cur === c) {
          const { x, z, h, path } = sv, b = s.bus;
          const displacement = Math.hypot(b.x - x, b.z - z), alignment = Math.cos(b.h - h);
          if (sv.blocked && path?.parking && displacement < 0.2 && alignment > 0.99) throw 'garage-align';
          const moved = sv.blocked || displacement > 0.35 || alignment < 0.985;
          let idx = sv.idx;
          if (moved) {
            const rx = b.x - s.OX + Math.sin(b.h) * (path?.off ?? 0);
            const rz = b.z - s.OZ + Math.cos(b.h) * (path?.off ?? 0);
            idx = path ? entryIndex(path.points, rx, rz, b.h, path.dir, path.parking ? 0 : Math.max(0, sv.idx - 24),
              path.parking ? 0.8 : 1.7, path.parking ? 0.88 : 0.82) : -1;
            if (idx < 0) {
              if (path?.parking) throw 'garage-align';
              toast('離開示範路線，請回到原路線再開啟 FSD', 'bad'); return;
            }
          }
          st = sv.stage; skip = sv.step; this.fsdResume = { ...sv, idx, moved };
        }   // 暫停後項目沒變：接著上次停的那個動作繼續（不然從這個項目的開頭）
        this.fsdSave = null; if (!this.fsdResume) this.lpDec = undefined;   // 暫停後繼續沿用先前「有沒有在紅綠燈停」的決定
        s.app.usedFsd = true;
        {
          const raining = s.app.weather === 'rain';
          if (raining && s.bus.headlights !== 1) { reach('R', 'headlights'); s.bus.headlights = 1; }
          if (s.bus.wiper !== raining) { reach('R', 'wiper'); s.bus.wiper = raining; }
        }
        if ((!sv || !sv.path && sv.stage === 0 && sv.step === 0) && c === 0 && Math.abs(s.bus.v) < 0.05 && Math.hypot(s.bus.x - s.OX - M.START.x, s.bus.z - s.OZ - M.START.z) < 0.5) {   // 還沒起步（什麼都沒做也要能開）：發動、放手煞車、先打左燈等一下再起步（起駛前一定要打方向燈）
          s.input.clutch = 1; s.input.gas = 0; s.input.brake = 1;
          if (this.needsDoorHold()) { await this.waitForDoors(); this.chk(); }
          if (!s.eng.on) {
            reach('R', 'ign'); s.app.reach.dir = 1;
            s.eng.on = true; s.eng.rpm = 600;
            await this.steps(36);
          }
          if (s.bus.hand) { this.hand(false); await this.steps(36); }
          this.sig('L'); await this.steps(30);
          if (this.needsDoorHold()) { await this.waitForDoors(); this.chk(); }
          s.input.brake = 0; s.bus.v = 0.6; await this.steps(40);
        }
        for (let q = st; q < stages.length; q++) { this.stage = q; this.stepNo = 0; this.curStep = 0; this.fsdSkip = q === st ? skip : 0; await this[stages[q]](); }
      } catch (e) {
        if (e === 'fsd-abort') aborted = true;
        else if (e === 'fsd-stop' || e === 'fsd-blocked' || e === 'garage-align') {
          const b = s.bus, blocked = e !== 'fsd-stop';
          s.app.fsdPause = true;
          if (blocked) {
            b.v = 0;
            this.hand(true);
            const garage = e === 'garage-align' || this.activePath?.parking;
            toast(garage ? 'FSD 已停車。請手動拉直車身，回到入庫路線再開啟' : 'FSD 無法通過，已停車。請手動移到有空間的位置', 'bad');
          } else if (Math.abs(b.pitch) > 0.03) this.hand(true);
          if (this.activePath || e === 'fsd-stop') {
            this.fsdSave = { stage: this.stage, step: this.curStep, cur: s.school.cur, len: this.curLen, idx: this.curIdx, path: this.activePath, x: b.x, z: b.z, h: b.h, blocked };
          }
        } else throw e;
      }
      finally { if (aborted) { this.runGen = undefined; return; }   // 被換關卡中止的：不要動新關卡的狀態
        this.runGen = undefined; s.app.fsdRunning = false; this.fsdOn = false; this.fsdSkip = 0; this.pace = 0; this.gearOverride = null; btn.classList.remove('on'); { const sp = document.getElementById('fsdSpd'); if (sp) sp.hidden = true; this.timeScale = 1; } window.__apOwnT = 0; s.input.drag = null; s.input.gas = 0; s.input.brake = 0; { const g = s.eng.gear, vv = Math.abs(s.bus.v); if (vv < 0.5) s.bus.v = 0; s.input.clutch = g !== 'N' && Math.abs(s.bus.v) * rpmPerMs(g) < 700 ? 1 : 0; } }   // 還在慢慢滑的話也踩著離合器（放開的話車一慢下來、轉速掉到怠速以下就熄火；使用者：FSD 在曲線停住時會熄火）   // 太慢的話離合器先踩著（放開會熄火），夠快就放開（不要一直踩著）   // 交還給玩家：車還在動就先踩著煞車
    },
    chk() { if (this.runGen !== undefined && this.runGen !== this.gen) throw 'fsd-abort'; },   // 換過關卡（resetFsd）了：舊的這一輪在任何會動到遊戲狀態的地方之前都要先檢查，一發現就結束
    // 行進中不另插停車點。既有的停等時間可用來關門，起步前才補足剩餘門程。
    needsDoorHold() {
      return this.fsdOn && s.bus.v === 0 && (s.bus.doors || s.bus.doorT > 0);
    },
    async waitForDoors() {
      this.chk();
      // 關門期間用手煞車固定車身，避免坡道溜車和起步時殘留腳煞車壓力。
      const { clutch, gas } = s.input, parked = s.bus.hand;
      this.hand(true);
      s.input.clutch = 1;
      s.input.gas = 0;
      while (this.needsDoorHold()) {
        await this.steps(1);
        this.chk();
      }
      Object.assign(s.input, { clutch, gas });
      if (!parked) this.hand(false);
    },
    async steps(n) {
      this.chk();   // pace > 0：照真實時間推進（每秒 60 格，不快轉）。用虛擬時鐘：跑得比真實快就睡一下，落後就連續多算幾格，每 6 格讓出一次給畫面更新
      for (let k = 0; k < n; k++) {
        this.chk();
        // 暫停：不是馬上放手，而是沿著原本的路線慢慢把車停下來（車速到 0）再交還玩家，不會停在彎道中間偏掉路線
        if (this.fsdOn) {
          // 遊戲暫停（按左上的 II）：FSD 不要結束，等遊戲繼續再接著開（使用者：暫停後再繼續會一直直行，就是因為 FSD 在暫停時被關掉、車子沒人開）；重新開始或離開才結束
          let waited = false; while (this.fsdOn && s.app.paused && s.app.running && !s.school.done) { this.chk(); if (this.fsdStop) throw 'fsd-stop'; waited = true; await new Promise((r) => setTimeout(r, 60)); }
          this.chk();   /* 暫停時換了關卡：resetFsd 讓 fsdOn 變 false、迴圈跳出來，這裡一定要馬上結束，不能往下推模擬或當成 fsd-stop 存檔 */
          if (!s.app.running || s.school.done || s.school.time + 0.5 < this.lastT) throw 'fsd-stop';
          this.lastT = s.school.time; if (waited) this.clk = 0;
          if (this.fsdStop) throw 'fsd-stop'; }   // 按關閉就立刻交還（使用者：以前會先踩離合器、再往前一些才關掉）；車速保留，交還時離合器放不放由 finally 依車速決定
        let backlogMs = 0, droppedWallMs = 0, droppedSimMs = 0, clockReset = false;
        if (this.pace) {
          const now = performance.now();
          if (!this.clk || now - this.clkLast > 500) { this.clk = now; clockReset = true; }
          else {
            const lag = now - this.clk;
            if (lag > 0) backlogMs = lag;
            if (lag > 80) { droppedWallMs = lag - 80; droppedSimMs = droppedWallMs * this.timeScale; this.clk = now - 80; }
          }
          window.__apOwnT = now;
        }
        if (this.fsdOn && s.bus.v === 0 && s.bus.doors) {
          reach('R', 'door');
          s.toggleDoors();
        }
        if (perf) {
          const tStep = performance.now();
          s.step(1);
          perf.fsdStep(performance.now() - tStep);
        } else s.step(1);
        if (this.pace) {
          this.clk += 1000 / 60 / this.timeScale; const now = performance.now(); this.clkLast = now;
          const wait = this.clk - now, maxBatch = Math.max(2, Math.ceil(this.timeScale));
          if (wait > 0 || ++this.yc >= maxBatch) {
            const batchSteps = wait > 0 ? this.yc + 1 : this.yc;
            this.yc = 0;
            const ms = Math.max(4, Math.min(wait > 0 ? wait : 16, 32));
            const waitStart = perf ? performance.now() : 0;
            let wake = 'timer';
            await (typeof requestAnimationFrame === 'function'
              ? new Promise((r) => {
                  let done = false, rafId = 0, tid = 0;
                  const go = (src) => {
                    if (done) return;
                    done = true; wake = src;
                    if (src === 'raf' && tid) clearTimeout(tid);
                    else if (src === 'timer' && rafId) cancelAnimationFrame(rafId);
                    r();
                  };
                  rafId = requestAnimationFrame(() => go('raf'));
                  tid = setTimeout(() => go('timer'), ms);
                })
              : new Promise((r) => setTimeout(r, ms)));
            if (perf) perf.fsdYield({ batchSteps, waitMs: performance.now() - waitStart, wake, backlogMs, droppedWallMs, droppedSimMs, clockReset });
            this.chk();
          }
        }
      }
    },
    yc: 0, clk: 0, clkLast: 0, bowD: -0.75,
    // 路線在彎道處往外挪 d 公尺（直線不動）：倒車時後輪離黑管不要太遠、前輪不要太近（使用者）；d 的正負決定挪向哪一側
    bow(path, d) { return path.map((p, i) => { const a = path[Math.max(0, i - 3)], b = path[Math.min(path.length - 1, i + 3)], c = path[Math.max(0, i - 8)], e = path[Math.min(path.length - 1, i + 8)]; const tx = b[0] - a[0], tz = b[1] - a[1], tl = Math.hypot(tx, tz) || 1, t1x = p[0] - c[0], t1z = p[1] - c[1], t2x = e[0] - p[0], t2z = e[1] - p[1]; const cr = (t1x * t2z - t1z * t2x) / ((Math.hypot(t1x, t1z) * Math.hypot(t2x, t2z)) || 1), w = Math.max(-1, Math.min(1, cr * 4)); return [p[0] + (tz / tl) * d * w, p[1] - (tx / tl) * d * w]; }); },
    // 儀表與踏板要顯示得對（使用者：自動駕駛時離合器、油門、檔位也要正確）。車速仍由程式直接設，但每一格依車速與方向
    // 設定離合器、油門、檔位（換檔時先踩離合器、入檔、再放開），引擎轉速由引擎自己算（檔位與車速對得上，轉速就合理）
    gearOverride: null, noGas: false,   // 要強制用某個檔位（換檔測試、坡道）；null 是依車速自動選
    shiftT: 0, shiftTo: null,
    hud(dir, speed, throttle = true) {
      this.chk();
      const b = s.bus, e = s.eng, i = s.input, v = Math.abs(b.v);
      if (!e.on) { e.on = true; e.rpm = 700; }   // 萬一熄火就重新發動（不讓示範中斷）
      if (e.rpm < 600) e.rpm = 600;   /* 自動駕駛時引擎不准低過怠速：真實時間下主迴圈偶爾會多推一大格（切倍速、畫面卡），轉速一格就被拖掉兩百多轉、掉到 300 以下就熄火（使用者：4 倍跑一陣子切 2 倍，曲線進去最裡面會熄火） */
      let g = this.gearOverride;
      if (!g) { g = dir < 0 ? 'R' : '1'; if (dir > 0) for (const c of ['1', '2', '3', '4', '5', '6']) { g = c; if (v * rpmPerMs(c) <= 1750) break; } }
      if (g !== e.gear && !this.shiftT) { this.shiftT = 12; this.shiftTo = g; }
      if (this.shiftT > 0) {
        i.clutch = 1; i.gas = 0; i.brake = v < 0.3 && Math.abs(b.pitch) > 0.03 ? 1 : 0;   // 停在坡上換檔要踩著煞車，平地不用
        if (this.shiftT === 6) setGear(this.shiftTo);
        this.shiftT--;
      } else {
        if (this.shiftT === 0 && i.brake === 1 && !this.braking) i.brake = 0;
        { const tg = v < 0.35 ? 1 : v < 1.2 ? 0.5 : 0; i.clutch += Math.max(v >= 1.3 ? -0.03 : -0.006, Math.min(0.15, tg - i.clutch));   /* 2026-12-02 使用者：不需要踩離合器的地方不要踩。車速到 1.3 m/s（1 檔約 800 轉）以上離合器就不用再半踩，快一點抬起來（原本一律 −0.006，起步後要 2 秒多才放完，直線上看起來一直踩著） */ if (i.clutch < 0.005) i.clutch = 0; }   // 起步先踩著、離合器慢慢放（每格最多抬 0.006，約 2.8 秒從踩到底抬到底，踏板看得出來在慢慢抬；要踩下去時才快）；離合器還踩著（> 0.3）時不踩油門，只有換檔以外要等離合器抬到咬合點才給油（使用者：踩油門時不會同時踩離合器）
        i.gas = !throttle || i.clutch > 0.3 ? 0 : Math.max(0.15, Math.min(0.7, 0.14 + 0.1 * v + 0.12 * Math.max(0, speed - v)));
        if (dir > 0 && b.pitch < -0.03) i.gas = 0;   // 下坡不踩油門（使用者）
        if (this.noGas && v > 0.8) i.gas = 0;   // 換到 3 檔之後、上坡起步放開離合器之後都不用再踩油門（使用者）
      }
    },
    idle(n) { const k = this.stepNo++; if (k < this.fsdSkip) return Promise.resolve(); this.curStep = k; return this.steps(n); },
    async waitGreen() { const k = this.stepNo++; if (k < this.fsdSkip) return; this.curStep = k; s.input.clutch = 1; s.input.gas = 0; for (let q = 0; q < 6000 && !(s.school.light === 'g' && s.school.lightSec >= 8); q++) { this.chk(); s.input.brake = 1; await this.steps(10); } },
    southD: 0, timeScale: 1, lastT: 0, curLen: 0, curIdx: 0, fsdResume: null, stepNo: 0, fsdSkip: 0, curStep: 0, fsdSave: null, stage: 0,
    cont: true,   // 連續開：每一段走完不煞車停下來（使用者：各項目中間不要暫停）；只有換方向（前進↔倒車）與項目要求停妥時才煞車
    lastDir: 0,
    async follow(path, dir = 1, speed = 1.5, Ld = 3, off = 0, maxSteps = 6000, until = null, cbs = null, { throttle = true, parking = false } = {}) {   // cbs：[[點, 函式]]，追蹤點過了那一點就呼叫一次（例如中途打燈，不用把路線切成兩段；2026-12-02）   // until：追蹤點過了這一點就結束（路線後面照樣拿來看前方，方向盤不會在分段的地方先回正再猛打；2026-12-02）
      const stepK = this.stepNo++;   // 每一個動作（follow、wait、idle、waitGreen）編一個號，FSD 暫停後照編號接著做：前面的略過、停住的那一個從車子目前的位置重做
      if (stepK < this.fsdSkip) { this.lastDir = dir; return; }
      this.curStep = stepK;
      const rs = this.fsdResume && this.stage === this.fsdResume.stage && stepK === this.fsdResume.step ? this.fsdResume : null; if (rs) this.fsdResume = null;   // 暫停時存下的追蹤進度（路線點的編號）
      this.curDir = dir; if (rs) this.lastDir = dir;   // 從暫停點接著走：方向沒變，不用再停一次（不然會在曲線進退中間多停一次被扣分）
      if (this.cont && this.lastDir && this.lastDir !== dir) await this._wait(45);   // 前進換倒車（或反過來）一定要先停   /* 2026-12-02 停下來時方向盤維持原來的角度（原本先回正，路邊停車駛出時方向盤回正再往左打；使用者：出來直接到那個位置） */
      this.lastDir = dir;
      this.chk();
      const P = rs?.path?.points ?? this.dense(path);
      let steerRate = 0, centered = false, idx = 0, n = 0, bestGap = Infinity, lastProgress = 0, progressIdx = -1;
      this.activePath = { points: P, off, dir, parking };
      {   // 起點：車子如果已經在路線前段的某處（例如停在坡上再起步），從最近的點開始追，不然永遠追不到、走不完
        const b0 = s.bus, rx = b0.x - s.OX + Math.sin(b0.h) * off, rz = b0.z - s.OZ + Math.cos(b0.h) * off;
        if (rs && rs.len === P.length) idx = Math.max(0, rs.idx - 2);   // 路線一樣：從暫停時追到的那個點接著追
        else if (this.fsdOn && parking) {
          const entry = entryIndex(P, rx, rz, b0.h, dir, 0, 0.8, 0.88);
          this.curLen = P.length; this.curIdx = idx;
          if (entry < 0) throw 'garage-align';
          idx = entry;
        }
        else { let best = 1e9; for (let k = 0; k < Math.max(2, Math.floor(P.length * 0.3)); k++) { const d = Math.hypot(P[k][0] - rx, P[k][1] - rz); if (d < best) { best = d; idx = k; } } }
      }
      this.curLen = P.length; this.curIdx = idx;
      if (this.needsDoorHold()) { await this.waitForDoors(); this.chk(); }
      if (this.fsdOn) this.hand(false);
      while (n++ < maxSteps) {
        let decT0 = perf ? performance.now() : 0;
        this.curIdx = idx;
        const b = s.bus, fx = Math.sin(b.h), fz = Math.cos(b.h), x = b.x - s.OX + fx * off, z = b.z - s.OZ + fz * off;
        while (idx < P.length - 1 && Math.hypot(P[idx][0] - x, P[idx][1] - z) < Ld) idx++;
        if (until && ((until[0] - x) * fx + (until[1] - z) * fz) * dir < 0) break;
        if (cbs) for (const c of cbs) if (!c.done && ((c[0][0] - x) * fx + (c[0][1] - z) * fz) * dir < 0) { c.done = true; c[1](); }
        let tx = P[idx][0], tz = P[idx][1];
        if (idx > 0 && idx < P.length - 1) {   /* 目標點沿路線連續移動：在上一點與這一點之間找離追蹤點剛好 Ld 的位置（原本一格一格跳 0.5 公尺，弧線上方向盤會一下一下跳；2026-12-02 使用者：轉進去後方向盤角度不動） */
          const ax = P[idx - 1][0] - x, az = P[idx - 1][1] - z, ex = P[idx][0] - P[idx - 1][0], ez = P[idx][1] - P[idx - 1][1], qa = ex * ex + ez * ez, qb = 2 * (ax * ex + az * ez), qc = ax * ax + az * az - Ld * Ld, disc = qb * qb - 4 * qa * qc;
          if (qa > 1e-9 && disc >= 0) { const t = (-qb + Math.sqrt(disc)) / (2 * qa); if (t >= 0 && t <= 1) { tx = P[idx - 1][0] + ex * t; tz = P[idx - 1][1] + ez * t; } }
        }
        const dx = tx - x, dz = tz - z, d = Math.hypot(dx, dz);
        if (idx === P.length - 1 && (d < 0.5 || (dx * fx + dz * fz) * dir < 0.3)) break;
        const l = dx * fz - dz * fx;
        if (parking && dir < 0) centered = Math.abs(l) < (centered ? this.deadOut : this.deadIn);   // 倒車入庫的死區：目標點偏差小於 deadIn 就回正直退，超過 deadOut 才再修，不為小偏差來回打
        const delta = centered ? 0 : Math.atan(2 * dims.wb * (-l) / (d * d));
        // 方向盤每秒最多打約 1.8 圈，轉速也漸增漸減。還沒打到位就先放慢車速，路線才不會偏
        const turn = Math.sign(delta) * Math.min(1, (Math.abs(delta) * (1 + speed * 0.045) / 0.85) ** (1 / 1.15)) - s.input.drag;
        steerRate += clamp(clamp(turn * 0.12, -STEER_RATE, STEER_RATE) - steerRate, -0.0008, 0.0008);
        s.input.drag = clamp(s.input.drag + steerRate, -1, 1);
        const pace = speed * clamp(1.15 - 2.5 * Math.abs(turn), 0.2, 1);
        if (this.fsdOn) {
          if (idx !== progressIdx || d < bestGap - 0.12) { progressIdx = idx; bestGap = d; lastProgress = n; }
          if (n - lastProgress > 165) throw 'fsd-blocked';
          if (parking && (n === 1 || n % 4 === 0)) {
            // 使用目前方向盤到目標之間的轉角，預看約 15 公分的行程。
            const steer = b.steerFrac + clamp(s.input.drag - b.steerFrac, -0.36, 0.36);
            const travel = dir * 0.15;
            const yaw = b.h - travel * Math.tan(Math.sign(steer) * Math.abs(steer) ** 1.15 * 0.85) / dims.wb;
            if (M.garagePathBlocked(b.x + Math.sin(yaw) * travel, b.z + Math.cos(yaw) * travel, yaw)) throw 'fsd-blocked';
          }
        }
        if (this.needsDoorHold()) { if (perf) { perf.fsdDecision(performance.now() - decT0); decT0 = 0; } await this.waitForDoors(); this.chk(); if (perf) decT0 = performance.now(); }
        { const vn = Math.abs(b.v); if (this.fsdStop) b.v = dir * Math.max(0, vn - 0.03); else if (this.shiftT <= 0) b.v = dir * (vn > speed ? Math.max(speed, vn - 0.05) : vn > pace ? Math.max(pace, vn - 0.02) : Math.min(pace, Math.max(vn, Math.min(pace, 0.5)) + 0.03)); }   // 車速慢慢加、慢慢減（不是瞬間跳到目標）
        this.hud(dir, speed, throttle); const before = s.school.log.length;
        if (perf && decT0) perf.fsdDecision(performance.now() - decT0);
        await this.steps(1);
        if (this.fsdOn && b.obstructed) throw 'fsd-blocked';
        if (s.school.log.length > before) this.hits.push([s.school.log.at(-1).text, +(b.x - s.OX).toFixed(1), +(b.z - s.OZ).toFixed(1)]);
      }
      if (this.fsdOn && n > maxSteps) throw 'fsd-blocked';
      this.activePath = null;
      if (!this.cont) { s.input.brake = 1; s.bus.v = 0; s.input.drag = 0; await this.steps(50); s.input.brake = 0; }
    },
    bxA: 8, bxS: 4, bxLd: 4, parkLd: 6, alleyLd: 4, garageLd: 1.6, garDz: 1.2, garR: 4.8, garIn: 1.2, garOut: 2.5, garV: 1.2, deadIn: 0.005, deadOut: 0.05, sbR: 0.3, sjN: 10, sjA: 3.5, outR: 4.45, revDx: 0.6, alleyDx: -0.3, alleyDz: 0.8, sRd: 0, sX0: 0, sRevLz: 0.6, sRevX: 14,   // 第一關倒退出來往右靠多少、曲巷出口往右靠多少（公尺）
    // 沿車道中線走的路線，離某一邊白線不到 need 公尺的地方往另一邊挪（2026-12-01 曲線進退入口下面的安全島往車道伸、教練車加長後，沿中線走車身右側會擦到）
    // 沿車道中線的路線改成走兩條白線的正中間（2026-12-01 南端內線往車道收、外線平移之後，中線不在兩條白線中間）
    mid(path, wOf = () => 1) { const C = M.CENTER, L = M.LAYOUT; const sh = path.map(([x, z]) => { const c = C.reduce((b, q) => ((q[0] - x) ** 2 + (q[1] - z) ** 2 < (b[0] - x) ** 2 + (b[1] - z) ** 2 ? q : b)), d = ((L.LW.get(c) ?? 1.75) - (L.RW.get(c) ?? 1.75)) / 2; return [Math.cos(c[2]) * d, -Math.sin(c[2]) * d]; });
      return path.map((p, i) => { let ax = 0, az = 0, n = 0; for (let j = Math.max(0, i - 6); j <= Math.min(path.length - 1, i + 6); j++) { ax += sh[j][0]; az += sh[j][1]; n++; } const w = wOf(i); return [p[0] + w * ax / n, p[1] + w * az / n]; }); },
    // 追後軸時前軸會往彎道外側甩約 wb² × 曲率 ÷ 2：路線先平滑（sig：每一點的平滑寬度），再往彎道內側挪 wb² × 曲率 ÷ 4，前後輪各偏一半、都不壓線（2026-12-01 教練車加長後）
    track(path, sig, fOf = () => 1, ss = 4) { const n = path.length, g = (A, sg) => A.map((p, i) => { const w = sg(i); if (w < 0.5) return p; let ax = 0, az = 0, ws = 0; for (let j = Math.max(0, i - 3 * w); j <= Math.min(n - 1, i + 3 * w); j++) { const e = Math.exp(-((j - i) ** 2) / (2 * w * w)); ax += A[j][0] * e; az += A[j][1] * e; ws += e; } return [ax / ws, az / ws]; });
      const P = g(path, sig), sh = P.map((p, i) => { const a = P[Math.max(0, i - 3)], b = P[Math.min(n - 1, i + 3)], h1 = i >= 3 ? Math.atan2(p[0] - a[0], p[1] - a[1]) : Math.atan2(b[0] - p[0], b[1] - p[1]), h2 = i <= n - 4 ? Math.atan2(b[0] - p[0], b[1] - p[1]) : h1; /* 路線頭尾 3 點只有一邊，當直線（不然頭尾會算出很大的轉角） */ let dh = h2 - h1; while (dh > PI) dh -= 2 * PI; while (dh < -PI) dh += 2 * PI; const ds = Math.hypot(b[0] - a[0], b[1] - a[1]) / 2 || 1, k = dh / ds, o = dims.wb * dims.wb * k / 4 * fOf(i), hh = Math.atan2(b[0] - a[0], b[1] - a[1]); return [Math.cos(hh) * o, -Math.sin(hh) * o]; });
      const S2 = g(sh, () => ss); /* ss：挪的量再平滑多寬（出彎後前輪還在往外甩，要延續一段） */ return P.map((p, i) => [p[0] + S2[i][0], p[1] + S2[i][1]]); },
    keep(path, need = 2.3) { const C = M.CENTER, L = M.LAYOUT; const sh = path.map(([x, z]) => { const c = C.reduce((b, q) => ((q[0] - x) ** 2 + (q[1] - z) ** 2 < (b[0] - x) ** 2 + (b[1] - z) ** 2 ? q : b)), rw = L.RW.get(c) ?? 1.75, lw = L.LW.get(c) ?? 1.75, d = Math.max(0, need - rw) - Math.max(0, need - lw); return [Math.cos(c[2]) * d, -Math.sin(c[2]) * d]; });
      return path.map((p, i) => { let ax = 0, az = 0, n = 0; for (let j = Math.max(0, i - 8); j <= Math.min(path.length - 1, i + 8); j++) { ax += sh[j][0]; az += sh[j][1]; n++; } return [p[0] + ax / n, p[1] + az / n]; }); },
    /* 2026-12-02 使用者：FSD 會突然急打方向（兩段路線的接頭沒接順）。dens：路線每 st 公尺一點；smooth：整條高斯平滑（頭尾保留，越靠頭尾平滑越小）；here：後軸現在的位置 */
    dens(P, st = 0.5) { const o = [P[0]]; for (let k = 1; k < P.length; k++) { const a = P[k - 1], b = P[k], n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / st)); for (let i = 1; i <= n; i++) o.push([a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n]); } return o; },
    smooth(P, sg = 8, keepA = true, keepB = true) { const D = this.dens(P), n = D.length; return this.track(D, (i) => Math.floor(Math.min(sg, keepA ? i / 3 : sg, keepB ? (n - 1 - i) / 3 : sg)), () => 0); },   // track 的高斯窗是 ±3σ 個點，σ 要整數、頭尾不能超出
    here() { return [s.bus.x - s.OX, s.bus.z - s.OZ]; },
    lap(P, n = 300, fixA = 0) { const Q = this.dens(P, 0.5).map((p) => [...p]); let i0 = 1; for (let L = 0; i0 < Q.length - 1 && L < fixA; i0++) L += Math.hypot(Q[i0][0] - Q[i0 - 1][0], Q[i0][1] - Q[i0 - 1][1]); for (let it = 0; it < n; it++) for (let i = i0; i < Q.length - 1; i++) { Q[i][0] = (Q[i - 1][0] + 2 * Q[i][0] + Q[i + 1][0]) / 4; Q[i][1] = (Q[i - 1][1] + 2 * Q[i][1] + Q[i + 1][1]) / 4; } return Q; },   // 兩端固定、中間反覆平均：曲率變化連續，不會出現「打、回、再打」（2026-12-02）
    ahead(d) { return [s.bus.x - s.OX + Math.sin(s.bus.h) * d, s.bus.z - s.OZ + Math.cos(s.bus.h) * d]; },   // 車頭方向 d 公尺（路線起點順著車身）
    near(P, q) { return P.reduce((b, p, i) => (Math.hypot(p[0] - q[0], p[1] - q[1]) < Math.hypot(P[b][0] - q[0], P[b][1] - q[1]) ? i : b), 0); },
    hand(on) { if (s.bus.hand !== on) { reach('L', 'hand'); s.toggleHand(); } },
    sig(side) { if (s.bus.signal !== side) { reach('L', 'sig'); s.setSignal(side); } },
    sigOff() { if (s.bus.signal) { reach('L', 'sig'); s.setSignal(s.bus.signal); } },
    pos() { return [+(s.bus.x - s.OX).toFixed(1), +(s.bus.z - s.OZ).toFixed(1), +s.bus.h.toFixed(2)]; },
    hits: [], out: [],
    // 從車道中線 CENTER 取一段：從離 (xa, za) 最近的點到離 (xb, zb) 最近的點
    seg(xa, za, xb, zb) { const C = M.CENTER, near = (x, z) => C.reduce((bi, p, i) => Math.hypot(p[0] - x, p[1] - z) < Math.hypot(C[bi][0] - x, C[bi][1] - z) ? i : bi, 0); const i = near(xa, za), j = near(xb, zb); return (i <= j ? C.slice(i, j + 1) : C.slice(i).concat(C.slice(0, j + 1))).map((p) => [p[0], p[1]]); },
    mark(n) { this.out.push([n, this.pos(), s.school.cur, s.school.score, this.hits.splice(0)]); },
    // 停下來 n 格：先踩離合器、輕踩煞車把車速慢慢減到 0（不是瞬間歸零，不然會被判「煞停太頓」），再踩住煞車
    async wait(n) { const k = this.stepNo++; if (k < this.fsdSkip) return; this.curStep = k; await this._wait(n); },
    async _wait(n) {
      s.input.clutch = 1; s.input.gas = 0; s.input.brake = 0.1; let k = 0;
      const dv = Math.abs(s.bus.pitch) > 0.03 ? 0.012 : 0.025;   // 在坡上更慢（不然加上坡度的減速會判「煞停太頓」）
      while (Math.abs(s.bus.v) > 0.02 && k < 260) { this.chk(); s.bus.v = Math.sign(s.bus.v) * Math.max(0, Math.abs(s.bus.v) - dv); s.input.brake = Math.min(0.3, 0.04 + k * 0.002); await this.steps(1); k++; }   // 煞車踏板也是慢慢踩下去（物理煞車力會加在我設的減速上，踏板給小一點）
      this.chk(); s.bus.v = 0; for (let q = 1; q <= 10; q++) { s.input.brake = 0.3 + 0.07 * q; await this.steps(1); }   // 停住後再把煞車慢慢踩到底
      await this.steps(Math.max(0, n - 10)); this.chk(); s.input.brake = 0;
    },
    // 開始駕訓班並讓引擎直接運轉、依環境設定頭燈與雨刷、打左燈起步
    async begin(env) { this.lpDec = undefined; await s.startLevel(0, env); const rain = s.app.weather === 'rain'; s.app.camMode = 0; s.bus.headlights = rain ? 1 : 0; s.bus.wiper = rain; s.eng.on = true; s.eng.rpm = 600; s.bus.hand = false; s.step(5); this.sig('L'); s.bus.v = 0.6; s.step(40); this.out = []; this.hits = []; this.lastDir = 0; this.gearOverride = null; this.shiftT = 0; },
    // ───────── 駕訓班整條路線（依 school.js 的 LAYOUT 與 SFRAME 算座標，場地改了會跟著動；一段一段驗證過再加）─────────
    get P() {
      const L = M.LAYOUT, { W, S } = M.SFRAME, A = (c, r, a0, a1) => this.arc(c, r, a0, a1);
      const R = S.x0 + this.sRd, X0 = this.sX0;   // 入口右轉的半徑；X0：左偏之後一直靠左 1.6 公尺直行，到要右轉才開始轉（使用者：左偏後不要再往右、等到右轉再往右）
      const sStop = W(S.c2[0] + S.R2 * Math.cos(S.a2e + 1.1 / S.R2), S.c2[1] + S.R2 * Math.sin(S.a2e + 1.1 / S.R2));   // 停車點：第二個彎的圓弧再 1.1 公尺（路線多延伸 4 公尺，前方一直看得到弧線，方向盤不會在終點前回正）
      return { L, W, S, A, R, sStop, sPath: [...S.arcs(0, 0.5), ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((k) => { const a = S.a2e + k / 10 * 4 / S.R2; return [S.c2[0] + S.R2 * Math.cos(a), S.c2[1] + S.R2 * Math.sin(a)]; })]   /* 2026-12-02 使用者：開進出口那塊就不要回正，方向盤同樣角度繼續走：第二個彎的圓弧再延伸 1.1 公尺當停車點（原本接直線，看到前面變直就回正） */   /* 2026-12-02 使用者：從圓鏡看車頭超出盡頭安全島內側。後軸只過出口白線約 0.8 就停（判定要 0.3），車頭角也不會超出 */.map((p) => W(...p)), arc: A([X0 + R, R], R, PI, 1.5 * PI).map((p) => W(...p)), p0: W(X0, R), X0 };
    },
    // 起點 → 左偏 → 曲線進退前進、倒車退出
    async runS() {
      const { L, W, sPath, arc, p0, R, X0, sStop } = this.P;
      { /* 2026-12-02 起點出去先靠左（平滑後自然切左偏的內側），再順順地往入口偏，不要先左打到底再右打（使用者） */
        /* 2026-12-02 使用者：起步後左打、回正、再左打；進曲線前右打、回正、再右打。起點到進入第一個彎約 6 公尺整段一起反覆平均（兩端固定），曲率連續 */
        let ka = 1, la = 0; while (ka < arc.length - 1 && la < 9) { la += Math.hypot(arc[ka][0] - arc[ka - 1][0], arc[ka][1] - arc[ka - 1][1]); ka++; }
        const P = this.lap([this.here(), this.ahead(3), this.ahead(6), ...this.mid(this.seg(L.XA1, M.START.z - 10, ...W(0, R + 10))),   /* mid：沿兩條白線正中間（起點在正中間；原本照中線走，一出發就先往左貼 0.2，使用者：不必要） */ W(X0, R + 7), W(X0, R + 3), p0, ...arc.slice(1, ka)], 150, 6), FULL = [...P, ...arc.slice(ka), ...sPath], j = this.near(P, W(0, R + 10)), jp = this.near(FULL, p0);
        await this.follow(FULL, 1, 1.5, 3, 1.5, 6000, sStop, [[P[j], () => this.sig('R')], [FULL[jp], () => this.sig('R')]]); await this.wait(20); this.mark('s-fwd'); }   // 整段一次走完，中途打右燈（右燈要在往左靠之前就打，入口前再補一次）   // 先靠左一點再右轉進去，右燈要在往左靠之前就打（不然右轉判定時還沒打燈）
      const { toS } = M.SFRAME, lzb = (p) => { const [lx, lz] = toS(...p), t = Math.max(0, Math.min(1, (this.sRevX - lx) / 6)); return W(lx, lz + this.sRevLz * t); };   // 倒車退到入口附近時整條往 +lz 偏一點（入口沒有直線，第一個彎的內側黑管就在入口旁）
      const rev = [...this.bow(sPath, this.bowD)].map(lzb).reverse(), cut = rev.length - 2;   // sPath：入口 2 點、第一個半圓 31 點、第二個半圓 31 點、終點；倒車退完最後一個半圓（第一個）、後輪回到入口直線才打右燈（使用者）
      { // 倒退出來時早一點往右靠（使用者：第一關倒退早一點，這樣比較貼右邊，下一關路邊停車在右邊）：沿著倒退的圓弧逐漸往車道右側偏 revDx 公尺（前 70% 就偏完）
        const rv = [W(1, 0)[0] - W(0, 0)[0], W(1, 0)[1] - W(0, 0)[1]], n = arc.length - 1, dx = this.revDx;
        const sh = (p, i) => { const t = Math.min(1, (i / n) * 1.4), k = t * t * (3 - 2 * t) * dx; return [p[0] + rv[0] * k, p[1] + rv[1] * k]; };
        /* 2026-12-02 倒車退出原本分兩段，接頭急打（使用者）：最後半圓後的倒車跟退出圓弧串成一條平滑；最後沿退出方向再直退 3 公尺，方向盤先回正再停（接下一關往前開才不會一停就猛打） */
        const RB = [...rev.slice(cut), ...[...arc].reverse().map(lzb).map(sh), [W(X0 * 0.7, R + 1)[0] + rv[0] * dx, W(X0 * 0.7, R + 1)[1] + rv[1] * dx]], e1 = RB.at(-1), e0 = RB.at(-2), el = Math.hypot(e1[0] - e0[0], e1[1] - e0[1]) || 1;
        /* 2026-12-02 使用者：倒車到中間會左右晃一下。整段倒車（曲線裡＋退出圓弧＋最後直退）一次走完、反覆平均（次數少，免得彎道裡的路線往內縮碰到黑管），後輪過了最後半圓才打右燈 */
        const RV = this.lap([this.here(), ...rev.slice(1, cut), ...RB, [e1[0] + (e1[0] - e0[0]) / el * 3, e1[1] + (e1[1] - e0[1]) / el * 3]], 30);
        await this.follow(RV, -1, 1.0, 2.5, 0, 6000, null, [[rev[cut], () => this.sig('R')]]); this.mark('s-back');
      }   // 車頭轉到順著路（左偏）就算退出，不用再往後退
    },
    // 路邊停車：開過停車格、倒車一次進去、打左燈駛出
    async runPark() {
      const { L, W } = this.P, { PARK, XA2 } = L, PX = (PARK.x0 + PARK.x1) / 2;
      this.sig('L');   // 曲線進退出來後順著左偏往前要打左燈
      /* 2026-12-02 曲線退出來接往前、斜線接直路都會急打（使用者）：從車子現在的位置起，跟開過格子那段串成一條再平滑 */
      const PR0 = 8, zEnd0 = PARK.z1 - 0.5 + dims.zr, dX0 = (PARK.x0 + PARK.x1) / 2 - XA2, zs0 = zEnd0 - 2 * PR0 * Math.sin(Math.acos(1 - dX0 / (2 * PR0)));
      const AP = this.lap([this.here(), this.ahead(2.5), ...this.keep(this.seg(...this.ahead(9), XA2, PARK.z1 + 8)), [XA2, PARK.z1 + 4], [XA2, zs0 + 6], [XA2, zs0 + 2], [XA2, zs0], [XA2, zs0 - 2]], 120, 3), ja = this.near(AP, [XA2, PARK.z1 + 8]);
      /* 2026-12-02 使用者：1 到 2 方向盤還是會左右晃。原本在左偏結束處切成兩段 follow（追蹤距離與車速不同，接頭方向盤跳一下），改成一整段（追蹤點 2 公尺，終點多 2 公尺剛好停在原位），打燈用 cbs，路線改 lap 反覆平均 */
      await this.follow(AP, 1, 1.6, this.parkLd, 2, 6000, null, [[AP[ja], () => this.sigOff()]]);   // 左偏開完、車身回正之後燈要熄（真車方向盤回正會自己跳；FSD 的方向盤動作很小，不會觸發，所以這裡直接關）
      // 2026-12-01 依停車格位置與車長算（原本座標照 9.2 公尺的車寫死）：停妥時車身在格子正中間（前後各留一樣多）；倒車與駛出都用一段平順的 S 形（smoothstep），長度 SL 讓最小轉彎半徑大於 8 公尺
      // 倒車（後軸走的路線）：兩段半徑 PR 的圓弧，先往格子裡轉 th、再轉回來（真實路邊停車的做法）；開始轉時後軸已經過了格子南邊那段路邊緣石（不然車身右側會掃到）。
      // 停妥時車尾離格子北端 0.5（往北靠，前面留的空間多）。駛出也是兩段圓弧，反過來
      const PR = 8, zEnd = PARK.z1 - 0.5 + dims.zr, dX = PX - XA2, th = Math.acos(1 - dX / (2 * PR)), zs = zEnd - 2 * PR * Math.sin(th), N = 16;
      const two = (x0, z0, x1, z1, sg) => { const out = []; for (let k = 0; k <= N; k++) { const a = th * k / N; out.push([x0 + sg * PR * (1 - Math.cos(a)), z0 + Math.sign(z1 - z0) * PR * Math.sin(a)]); } for (let k = N - 1; k >= 0; k--) { const a = th * k / N; out.push([x1 - sg * PR * (1 - Math.cos(a)), z1 - Math.sign(z1 - z0) * PR * Math.sin(a)]); } return out; };
      this.sig('R');   // 倒車進去之前要打右燈
      await this.follow(two(XA2, zs, PX, zEnd, 1), -1, 1.0, 2.5, 0); await this.wait(60); this.mark('park-in');
      this.sig('L'); await this.follow([...two(PX, zEnd, XA2, zs, -1), [XA2, zs - 3], [XA2, zs - 6]], 1, 1.2, 2.5, 0); this.mark('park-out');   // 駛出後多直走 3 公尺把車身擺正，再接曲巷（使用者：接曲巷時會小幅急打）
    },
    // 曲巷調頭：右轉進直巷、到底左轉進南段、倒車退到北段、左轉出來、出巷右轉
    async runAlley() {
      const { L, A } = this.P, { ALLEY, XA2, GARAGE } = L, z = ALLEY.z, cx = ALLEY.cx, R1 = 5, R2 = 6, R3 = 5, R4 = 8, gz = (GARAGE.z0 + GARAGE.z1) / 2, XF = XA2 + this.alleyDx;   // 出巷右轉出去早一點、轉完比較貼右邊（使用者：下一關倒車入庫也要靠右邊）
      // 2026-12-01 使用者（實際開也是這樣）：左轉進北段不用轉到正，前輪離盡頭黑管還有 0.9 公尺就停；倒車時一邊打方向一邊轉正、退進南段（北段從直巷邊到盡頭只有 5.4 公尺，轉正前輪一定壓到盡頭黑管）
      /* 2026-12-02 使用者：進直巷先靠右（+z 那側），左轉進北段才有更多空間：右轉後走在巷子中線右邊 DZ，左轉半徑跟著加大 DZ */
      const DZ = this.alleyDz, R2b = 5.5, zc = z + DZ - R2b;   /* 2026-12-02 使用者（試過可行）：右轉進直巷後先轉到車頭跟前方安全島平行、靠右直走，再左轉。T 字下移後直巷變短，右轉半徑 6.5、左轉 6.8 中間幾乎沒有直線；改成 5 與 5.5（大客車最小約 4.4），中間約 2.9 公尺直線 */
      let aStop = 0; for (let a = PI / 2; a >= 0; a -= 0.005) { if (zc + R2b * Math.sin(a) - dims.wb * Math.cos(a) <= ALLEY.n + 0.9) { aStop = a; break; } }
      this.sig('R'); await this.follow(this.smooth([this.here(), [XA2, z + DZ + R1 + 3], ...A([XA2 + R1, z + DZ + R1], R1, PI, 1.5 * PI), [cx - R2b, z + DZ], ...A([cx - R2b, zc], R2b, PI / 2, aStop)], 2), 1, 1.3, this.alleyLd, 0); this.mark('alley-north');   // 前方看 2.2 公尺、慢一點：直線那段才會先轉正再左轉
      { const b = s.bus, P0 = [b.x - s.OX, b.z - s.OZ], T0 = [-Math.sin(b.h), -Math.cos(b.h)], P3 = [cx, z + 4], k = 0.45 * Math.hypot(P3[0] - P0[0], P3[1] - P0[1]), P1 = [P0[0] + T0[0] * k, P0[1] + T0[1] * k], P2 = [P3[0], P3[1] - k];   // 倒車：後軸從現在的位置沿一條平順的曲線（起點順著車身、終點順著南段）退到南段
        const bz = Array.from({ length: 31 }, (_, i) => { const t = i / 30, u = 1 - t; return [u * u * u * P0[0] + 3 * u * u * t * P1[0] + 3 * u * t * t * P2[0] + t * t * t * P3[0], u * u * u * P0[1] + 3 * u * u * t * P1[1] + 3 * u * t * t * P2[1] + t * t * t * P3[1]]; });
        await this.follow([...bz, [cx, z + 6.5]], -1, 1.0, 2.5, 0); this.mark('alley-south'); }   // 最後再直直退 2.5 公尺把車身擺正（車尾離南端黑管約 0.5）
      await this.follow([[cx, z + 6.5], [cx, z + 5], ...A([cx - R3, z + 5], R3, 0, -PI / 2)], 1, 1.5, 3, 0); this.sig('R');   // 左彎回到直巷就先打右燈（使用者：出巷的右燈太晚）
      await this.follow([[cx - R3, z], [XF + R4, z]], 1, 1.5, 3, 0);
      await this.follow([[XF + R4, z], ...A([XF + R4, z - R4], R4, PI / 2, PI), [XF, z - R4 - 3], [XA2, z - R4 - 6], [XA2, gz - 6 - this.garDz]], 1, 1.2, 3, 0); this.mark('alley-out');   // 2026-12-24：半徑 7 時方向盤打到底仍貼著白線，差 2 公釐就壓線；改 8 後餘裕約 22 公分。轉完沿車道中線直走（2026-12-01 教練車加長後，原本轉完偏右，車頭右前角擦到車庫北邊的路邊緣石）
    },
    // 從 +z 方向轉 90 度到 +x 的路線（起點為原點）：曲率在 dIn 公尺內從 0 增到 1/r，維持一段，再於 dOut 公尺內減回 0
    easeTurn(r, dIn, dOut, step = 0.05) {
      const hold = Math.max(0, r * PI / 2 - (dIn + dOut) / 2), n = Math.round((dIn + hold + dOut) / step), ds = (dIn + hold + dOut) / n, P = [[0, 0]];
      let x = 0, z = 0, a = 0;
      for (let i = 0; i < n; i++) {
        const q = (i + 0.5) * ds, k = Math.max(0, Math.min(1, q / dIn, (dIn + hold + dOut - q) / dOut)) / r;
        a += k * ds / 2; x += Math.sin(a) * ds; z += Math.cos(a) * ds; a += k * ds / 2;
        if ((i + 1) % 5 === 0 || i === n - 1) P.push([x, z]);
      }
      return P;
    },
    // 倒車入庫：往前開過車庫、倒車一次進去、打右燈駛出
    async runGarage() { await this.runGarageIn(); await this.runGarageOut(); },
    // 倒車進去、停妥（使用者要求：示範時先停在這裡，說 ok 才繼續出去）
    async runGarageIn() {
      const { L, A } = this.P, g = L.GARAGE, gz = (g.z0 + g.z1) / 2;
      this.sig('R');   // 倒車進去之前要打右燈
      // 2026-12-01 照車庫位置與車長算（原本座標照舊車道與 9.2 公尺的車寫死）：從車道中線（後軸）倒車、半徑 GR 轉 90 度進車庫，停在車尾離後牆 0.3
      const GR = this.garR, xs = L.XA2, xe = g.x1 - 0.2 + dims.zr;   // 車尾離後牆 0.3，車頭才在白線內 0.75 以上（判定 nosePast）
      // 曲率漸增、維持、漸減（2026-12-24）：原本圓弧直接接直線，方向盤轉速追不上，過頭後反打兩次、停妥還打著方向。
      // 漸變長度 garIn、garOut 讓方向盤一次打進去、一次回正；路線多畫到停車點後 3 公尺，用 until 停，終點前目標點才不會太近而猛修。停車點扣掉 wait 減速滑行的距離
      const turn = this.easeTurn(GR, this.garIn, this.garOut), [ex, ez] = turn.at(-1), stop = [xe + 0.1 - this.garV ** 2 / 3.2, gz], z0 = gz - ez;
      await this.follow([[xs, Math.min(z0 - 0.5, gz - 6 - this.garDz)], ...turn.map(([x, z]) => [xs + x, z0 + z]), [Math.max(xs + ex + 0.1, stop[0]), gz], [stop[0] + 3, gz]], -1, this.garV, this.garageLd, 0, 6000, stop, null, { parking: true }); await this.wait(60); this.mark('garage-in');   /* 終點多給 0.15（試過 0.3 會退到黑管正上方）：追蹤到終點前會早一點停（2026-12-02 車庫縮短 0.25 後車頭差一點過不了白線） */   // 車頭要退到過了車庫口的白線（車庫長 10.5、車長 9.2，後面只剩一點點空間） this.mark('garage-in');
    },
    async runGarageOut() {
      const { L, A } = this.P, g = L.GARAGE, gz = (g.z0 + g.z1) / 2;
      const xa = L.XA2, OR = this.outR, H = this.here(), gn = H[1];
      // 一檔用怠速出庫，從停車位置直走到門口就右轉，不先往左擺（2026-12-22 使用者）。保留出彎的直線，把車身擺正再接南端。
      this.sig('R');
      await this.follow([H, [xa + OR + 0.1, gn], [xa + OR, gn], ...A([xa + OR, gn - OR], OR, PI / 2, PI),
        [xa + 0.2, gn - OR - 2], [xa, gn - OR - 4], [xa, gz - OR - 6], [xa, gz - OR - 9]],
        1, 1.0, 2.8, 0, 6000, null, null, { throttle: false, parking: true });
      this.mark('garage-out');
    },
    // 南端右彎與半圓 → 直線換檔（連續換兩個檔位）→ 狹橋 → 紅綠燈
    async runSouthGear() {
      const { L } = this.P, { ZS, XA2, XB1, XB2, GEAR, BRIDGE, LIGHT_Z } = L, BX = (L.pipes.bridge.box[0] + L.pipes.bridge.box[2]) / 2, run = (zz, v = 2.5) => this.follow([[BX, s.bus.z - s.OZ], [BX, zz]], 1, v, 4, 3);   /* 2026-12-02 使用者：南端出彎後直接走狹橋中心那條線（原本先走車道中線、換完檔再往右移） */
      const SR = this.sbR;   // 2026-12-02 從車子現在的位置平滑接過去（車庫駛出接南端會急打）   // 南端右彎不用打方向燈（使用者）；車庫駛出的右燈回正就會自己熄   // 進彎前先順著車道把車身擺正（連續開時帶著前一個項目的轉向）
      { /* 2026-12-09 使用者：出庫接右彎時左前輪太靠左白線、右邊還有空間：進彎前與右彎整段往車子右邊挪 sbR（沿路線法線），右彎結束後再 3 公尺開始、8 公尺（16 點）內漸漸收回，半圓不受影響 */
        const SO = L.SOUTH, RAW = this.track(this.mid(SO.map(([x, z], i) => { const a = SO[Math.max(0, i - 1)], b = SO[Math.min(SO.length - 1, i + 1)], tx = b[0] - a[0], tz = b[1] - a[1], tl = Math.hypot(tx, tz) || 1, w = SR * Math.max(0, Math.min(1, 1 - (i - L.SB_N - 6) / 16)); return [x - tz / tl * w, z + tx / tl * w]; }), (i) => Math.max(0, Math.min(1, (i - L.SB_N) / 12))), (i) => (i < L.SB_N + 24 && i > 4 ? 6 : 1), (i) => (i < L.SB_N + 20 ? 0.4 : 1)), BW = this.bow(RAW, this.southD), n0 = L.SB_N, mb = n0 + Math.floor((RAW.length - n0) * 0.8);
        const NP = BW.map((p, k) => { const t = Math.max(0, Math.min(1, (k - (mb - 16)) / 16)); return [p[0] * (1 - t) + RAW[k][0] * t, p[1] * (1 - t) + RAW[k][1] * t]; });   // 半圓出口前 8 公尺把往內挪的路線漸漸收回車道中線，出彎就直接回正（使用者：FSD 在南端會先往右一點才回正）   // 右彎與半圓直接沿南端的車道中線走（半圓大小會跟車道間距一起變）
        /* 2026-12-18 使用者：南端左彎方向盤閃一下。原本三段各自走到終點，結尾目標點停在終點、方向盤先往回放，下一段再重抓（一格打到上限）；
           改成每段都帶著後面的路線看前方，用 until 在分段點結束，只是換車速與補打燈 */
        /* 2026-12-18 使用者：南端左彎出口方向盤閃一下。半圓路線結束時車頭還偏約 12 度、方向盤還打著，原本在這裡換下一段（追蹤點從後軸改到前後軸中間、前視 2.5 改 4），
           第一格猛打到上限再快速放回。改成半圓出口直接接狹橋中心線：半圓接到狹橋中心線整條用固定寬度平滑，從半圓結束前 15 公尺起 8 公尺內漸漸改走平滑後的線（平滑寬度若逐點遞增，彎上會一階一階抖），同一個追蹤點走完，半圓結束的地方只補打燈 */
        const ez = NP.at(-1)[1], EXT = [...NP, ...this.dens([NP.at(-1), [BX, ez + this.bxA], [BX, ez + this.bxA + 3], [BX, ez + this.bxA + 6], [BX, GEAR.z0 - dims.zf + 0.4]]).slice(1)];
        const SM = this.track(EXT, () => this.bxS, () => 0), j0 = NP.length - 30, FP = EXT.map((p, k) => { const t = Math.max(0, Math.min(1, (k - j0) / 16)), w = t * t * (3 - 2 * t); return [p[0] + (SM[k][0] - p[0]) * w, p[1] + (SM[k][1] - p[1]) * w]; });
        const m2 = n0 + Math.floor((NP.length - n0) * 0.8);
        { /* 2026-12-18 使用者：右彎開頭也閃一下。車庫駛出這段原本走到自己的終點（方向盤先放回）、下一段又換追蹤點（前後軸中間 2 改後軸），右彎第一格猛打；改成接著南端路線一起看前方、同一個追蹤點，用 until 在原本的終點結束，只是換車速 */
          /* 原本駛出段是「車身前 5 公尺」再到 ZS + 2，車子出庫時已在 ZS + 2 前不到 3 公尺，路線往前又折回；南端路線起點也比駛出段終點再右 0.3、頭 5 點有折角。
             改成先順著車身 sjA 公尺，再順接到南端路線第 sjN 點（折角之後），之後照南端路線走。sjN 6、sjA 2 時一開始方向盤 0.08 秒就打到 0.33；10、3.5 一路漸增 */
          const JS = this.sjN, AP = this.smooth([this.here(), this.ahead(this.sjA), FP[JS]], 6);
          await this.follow([...AP, ...FP.slice(JS + 1)], 1, 1.0, 2.5, 0, 6000, FP[JS]); }
        await this.follow(FP, 1, 1.2, 2.5, 0, 6000, NP[n0]); this.sig('L');
        await this.follow(FP.slice(n0), 1, 1.5, 2.5, 0, 6000, NP[m2]); this.sig('L');   // 半圓快出來時燈如果已經自己跳掉了就補打（左彎沒補打視為沒打）
        this.gearOverride = '1';
        await this.follow(FP.slice(m2), 1, 1.5, 2.5, 0, 6000, null, [[NP.at(-1), () => { this.sig('L'); this.mark('south'); }]]); }   /* 一路走到換檔起點前（原本在這裡切成兩段，接頭方向盤跳一下：approach 結束時還差幾公分，下一段重新追就修一次） */   /* 2026-12-02 使用者：南端回正後沒有一開始就到狹橋中心線、晃一下。原本平滑太寬（8 點）路線到終點前還沒收到 BX，後面一段直線追蹤時再修一次；改成 bxA 公尺內收到 BX、之後都在 BX 上 */   // 出彎後慢慢移到狹橋中心那條線
      /* 換檔測試的車速可以低（使用者：只要轉速超過怠速，不一定是該檔位的正常車速） */ this.sigOff();   // 2026-12-02 使用者：紅綠燈那段不用打左燈（南端左彎的燈一直沒熄，直走到紅綠燈都還亮著）   // 車頭剛過白線就換 2 檔（使用者）
      this.gearOverride = '2'; await run(GEAR.z0 + 10, 2.6); this.gearOverride = '3'; this.noGas = true; await run(GEAR.z1 + 2, 3.6); this.mark('gear');
      { const bx = (L.pipes.bridge.box[0] + L.pipes.bridge.box[2]) / 2, z0 = s.bus.z - s.OZ;   // 狹橋的中心比車道中線偏 0.42（車道往外側加寬），沿橋的中心走，前面 9 公尺慢慢移過去（追後軸，後輪上橋前就對正）
        /* 2026-12-02 狹橋接紅綠燈前的左偏原本是兩段，接頭會急打（使用者）：串成一條、平滑 */
        const LP = this.smooth([[bx, z0], [bx, BRIDGE.z1 + 1], ...this.seg(XB1, BRIDGE.z1 + 8, XB1, LIGHT_Z - dims.zf + 1.0)], 8)   /* 2026-12-02 使用者：停等時離停止線太遠（原本車頭離畫的停止線 2 公尺），改成約 0.3 公尺 */, jb = this.near(LP, [bx, BRIDGE.z1 + 1]);
        await this.follow(LP, 1, 3, 4, 0, 6000, LP[jb]);   // 3 檔直接過狹橋，不用換回 1 檔（使用者）
        /* 2026-12-02 使用者：過狹橋是 3 檔。紅綠燈有停下來就在那裡換 1 檔；沒停下來（到的時候是綠燈、剩的秒數夠過）就不要在過紅綠燈時換，開到紅綠燈與上坡下端中間停下來換再起步。lpDec 決定一次（暫停後繼續不改） */
        if (this.lpDec === undefined) { const R = LP.slice(jb), ni = this.near(R, this.here()); let rem = 0; for (let k = ni; k + 1 < R.length; k++) rem += Math.hypot(R[k + 1][0] - R[k][0], R[k + 1][1] - R[k][1]); this.lpInfo = [s.school.light, s.school.lightSec, +rem.toFixed(1)]; this.lpDec = s.school.light === 'g' && s.school.lightSec - rem / 2.2 >= 6; }
        if (this.lpDec) {
          const EXT = this.smooth([...LP.slice(jb), ...this.mid(this.seg(XB1, LP.at(-1)[1] + 1, XB2, (LIGHT_Z + L.RAMP.up0) / 2 + 10)).filter((p) => p[1] > LP.at(-1)[1] + 1)], 8), zMid = (LIGHT_Z + L.RAMP.up0) / 2, jm = EXT.findIndex((p) => p[1] >= zMid);
          await this.follow(EXT, 1, 3, 3, 0, 6000, EXT[jm]); await this.wait(40); this.mark('at-light'); this.noGas = false; this.gearOverride = '1'; setGear('1'); return;
        }
        await this.follow(LP.slice(jb), 1, 2.2, 3); } this.mark('at-light');   // 紅綠燈前車道已經開始左偏，沿車道中線走，不能直走在 XB1 上
      this.noGas = false; await this.wait(30); this.gearOverride = '1'; setGear('1');   // 紅燈停住之後才換回 1 檔，等綠燈
      await this.waitGreen();   // 等到綠燈（紅燈 15 秒）
      s.input.brake = 0;
    },
    // 紅綠燈後左偏 → 上坡起步 → 下坡 → 北端蛋形彎 → 平交道 → 行人穿越道 → 終點
    async runFinish() {
      const { L } = this.P, { XB1, XB2, XA1, RAMP, RAIL, XWALK, FINISH } = L, RUP = RAMP.up0;
      // 2026-12-01：都走兩條白線正中間（坡道那條的中線不在兩條白線中間，坡道黑管照白線中間擺；西邊那條路是斜的，不能用固定的 XA1 直走），北端迴轉照車長補前輪外甩
      const B2 = this.mid(this.seg(XB2, RUP - 10, XB2, RAMP.dn1 + 8)), A1 = this.mid(this.seg(XA1, RAIL.stop + 20, XA1, FINISH - 5)), at = (P, zz) => { const p = P.reduce((b, q) => (Math.abs(q[1] - zz) < Math.abs(b[1] - zz) ? q : b)); return [p[0], zz]; };
      const zR = RAMP.up1 - 2.5 - dims.wb, zRail = RAIL.stop + dims.zf + 0.1 /* 2026-12-02 使用者：平交道停的地方離停止線有點距離（原本 1.0，實際停下來離線 1.2 公尺）；跟行人穿越道一樣，停下來車頭離線約 0.4 */, zWalk = XWALK.stop + dims.zf + 0.1, zFin = FINISH + dims.zf + 0.1;
      { let F0 = [...this.mid(this.seg(XB1, L.LIGHT_Z + 2, XB2, RUP - 8)), at(B2, RUP - 4), at(B2, zR)]; if (this.lpDec) { const hz = this.here()[1]; F0 = this.smooth([this.here(), this.ahead(2), ...F0.filter((p) => p[1] > hz + 3)], 6); }   /* 沒在紅綠燈停：已經在中間停下來換過檔，從車子現在的位置接著開 */
        await this.follow(F0, 1, 1.5, 4, 0); } await this.wait(80); this.mark('ramp-stop');
      this.gearOverride = '1'; this.noGas = true; await this.follow(B2.filter((p) => p[1] > RUP + 5), 1, 2, 4, 3); this.noGas = false; this.gearOverride = null; this.mark('ramp-done');
      this.sig('L'); await this.follow([...this.mid(this.seg(XB2, RAMP.dn1 + 6, XA1, RAIL.stop + 14)), at(A1, zRail + 4), at(A1, zRail)], 1, 1.8, 3.5, dims.wb * 0.25);   /* 2026-12-02 迴轉外圈縮小（W_LOUT = W_AO）後改 0.25：前外輪、後內輪離白線都約 0.4。北端迴轉追後軸前 0.25 軸距那一點：前輪往外、後輪往內的偏移差不多大（車道兩邊都只剩幾公分；追前後輪正中間時後輪會壓內線） */ await this.follow([at(A1, zRail), at(A1, zRail - 0.05)], 1, 1, 3); await this.wait(40); this.mark('rail-stop');
      /* 2026-12-02 使用者：平交道那條直線不用一直踩離合器。直線用 1.6 m/s（1 檔約 990 轉，不用踩離合器），最後 7 公尺才降到 1 m/s 停 */
      await this.follow([at(A1, zRail - 1.5), at(A1, zWalk + 7)], 1, 1.6, 3); await this.follow([at(A1, zWalk + 7), at(A1, zWalk)], 1, 1.0, 3); await this.wait(40); this.mark('walk-stop');
      await this.follow([at(A1, zWalk - 0.6), at(A1, zFin + 7)], 1, 1.6, 3); await this.follow([at(A1, zFin + 7), at(A1, zFin)], 1, 1.0, 3); await this.wait(40); this.mark('finish');
    },
  };
  s.ap = ap;
}