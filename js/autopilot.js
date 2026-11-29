// 自動駕駛（目前只有測試用，掛在主控台的 __sim.ap；之後要做成遊戲功能）：沿一串場地座標的點走，前進或倒車
// 不經過引擎：每格直接設車速，只用 input.drag 轉向（純追蹤）。用法與限制見 .agents/memory/reference-autopilot.md
import { dims, rpmPerMs } from './config.js';
import { setGear } from './engine.js';
import * as M from './school.js';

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
    resetFsd() { this.gen = (this.gen || 0) + 1; this.timeScale = 1; this.fsdOn = false; this.fsdStop = false; this.fsdSave = null; this.fsdResume = null; this.fsdSkip = 0; this.stage = 0; this.stepNo = 0; this.curStep = 0; this.curLen = 0; this.curIdx = 0; this.gearOverride = null; this.shiftT = 0; this.noGas = false; this.pace = 0; this.clk = 0; this.lastDir = 0; s.app.fsdRunning = false; s.app.fsdPause = false; window.__apOwnT = 0; s.input.drag = null; s.input.gas = 0; s.input.brake = 0; s.input.clutch = 0; document.getElementById('fsdBtn')?.classList.remove('on'); { const sp = document.getElementById('fsdSpd'); if (sp) sp.hidden = true; } },   // 換關卡時全部歸零：舊的這一輪由 gen 讓它在下一個檢查點結束（不再動遊戲狀態），畫面與輸入這裡先清乾淨
    fsdToggle() { if (this.fsdOn) { if (this.fsdStop) this.stopT = 9999; else { this.fsdStop = true; this.stopT = 0; } return; } this.fsdRun(); },   // 已經在煞車停下來的時候再按一次：立刻交還（使用者：FSD 有時候關不掉）
    stopT: 0,
    async fsdRun() {
      const btn = document.getElementById('fsdBtn'); if (!s.app.running || s.app.paused || s.school.done) return;
      s.app.fsdRunning = true; this.stage = 0; this.curStep = 0; this.curLen = 0; this.curIdx = 0; this.fsdSkip = 0; this.lastT = s.school.time; this.fsdOn = true; this.fsdStop = false;   /* 先清掉上一次的進度（不然在起步階段就暫停，存到的是舊的項目與動作編號，繼續後整段被略過只會直走） */ this.pace = 1; btn.classList.add('on'); { this.timeScale = 1; const sp = document.getElementById('fsdSpd'); if (sp) { sp.hidden = false; sp.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.s === '1')); } }   // 每次開啟都回到 1 倍（使用者） this.gearOverride = null; this.out = []; this.hits = []; this.lastDir = 0; this.shiftT = 0;
      this.runGen = this.gen = this.gen || 0; let aborted = false;   // 換關卡（resetFsd）時 gen 加一，舊的這一輪在下一次 steps 就丟 fsd-abort 結束，不會接著在新關卡裡亂開（使用者：開著 FSD 換關卡會有問題）
      try {
        const c = s.school.cur, stages = ['runS', 'runPark', 'runAlley', 'runGarage', 'runSouthGear', 'runFinish'];
        let st = c === 0 ? 0 : c <= 3 ? c : c <= 8 ? 4 : 5, skip = 0;
        const sv = this.fsdSave; this.fsdResume = null; if (sv && sv.cur === c && sv.time <= s.school.time) { st = sv.stage; skip = sv.step; this.fsdResume = { len: sv.len, idx: sv.idx, stage: sv.stage, step: sv.step }; }   // 暫停後項目沒變：接著上次停的那個動作繼續（不然從這個項目的開頭）
        this.fsdSave = null;
        if (st === 0 && skip === 0 && Math.abs(s.bus.v) < 0.05) {   // 還沒起步（什麼都沒做也要能開）：發動、放手煞車、先打左燈等一下再起步（起駛前一定要打方向燈）
          if (!s.eng.on) { s.eng.on = true; s.eng.rpm = 600; }
          s.bus.hand = false; s.input.clutch = 1; s.input.gas = 0; s.input.brake = 0; await this.steps(10); this.sig('L'); await this.steps(30); s.bus.v = 0.6; await this.steps(40);
        }
        for (let q = st; q < stages.length; q++) { this.stage = q; this.stepNo = 0; this.curStep = 0; this.fsdSkip = q === st ? skip : 0; await this[stages[q]](); }
      } catch (e) { if (e === 'fsd-abort') aborted = true; else if (e !== 'fsd-stop') throw e; else { s.app.fsdPause = true; if (Math.abs(s.bus.pitch) > 0.03) s.bus.hand = true; this.fsdSave = { stage: this.stage, step: this.curStep, cur: s.school.cur, time: s.school.time, len: this.curLen, idx: this.curIdx }; } }
      finally { if (aborted) { this.runGen = undefined; return; }   // 被換關卡中止的：不要動新關卡的狀態
        this.runGen = undefined; s.app.fsdRunning = false; this.fsdOn = false; this.fsdSkip = 0; this.pace = 0; this.gearOverride = null; btn.classList.remove('on'); { const sp = document.getElementById('fsdSpd'); if (sp) sp.hidden = true; this.timeScale = 1; } window.__apOwnT = 0; s.input.drag = null; s.input.gas = 0; s.input.brake = 0; { const g = s.eng.gear, vv = Math.abs(s.bus.v); if (vv < 0.5) s.bus.v = 0; s.input.clutch = g !== 'N' && g !== 'R' && Math.abs(s.bus.v) * rpmPerMs(g) < 700 ? 1 : 0; } }   // 還在慢慢滑的話也踩著離合器（放開的話車一慢下來、轉速掉到怠速以下就熄火；使用者：FSD 在曲線停住時會熄火）   // 太慢的話離合器先踩著（放開會熄火），夠快就放開（不要一直踩著）   // 交還給玩家：車還在動就先踩著煞車
    },
    chk() { if (this.runGen !== undefined && this.runGen !== this.gen) throw 'fsd-abort'; },   // 換過關卡（resetFsd）了：舊的這一輪在任何會動到遊戲狀態的地方之前都要先檢查，一發現就結束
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
        if (this.pace) { const now = performance.now(); if (!this.clk || now - this.clkLast > 500) this.clk = now; window.__apOwnT = now; }
        s.step(1);
        if (this.pace) {
          this.clk += 1000 / 60 / this.timeScale; const now = performance.now(); this.clkLast = now;
          const wait = this.clk - now;
          if (wait > 3) await new Promise((r) => setTimeout(r, wait)); else if (++this.yc % 6 === 0) await new Promise((r) => setTimeout(r, 0));
          this.chk();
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
    hud(dir, speed) {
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
        { const tg = v < 0.35 ? 1 : v < 1.2 ? 0.5 : 0; i.clutch += Math.max(-0.006, Math.min(0.15, tg - i.clutch)); if (i.clutch < 0.005) i.clutch = 0; }   // 起步先踩著、離合器慢慢放（每格最多抬 0.006，約 2.8 秒從踩到底抬到底，踏板看得出來在慢慢抬；要踩下去時才快）；離合器還踩著（> 0.3）時不踩油門，只有換檔以外要等離合器抬到咬合點才給油（使用者：踩油門時不會同時踩離合器）
        i.gas = i.clutch > 0.3 ? 0 : Math.max(0.15, Math.min(0.7, 0.14 + 0.1 * v + 0.12 * Math.max(0, speed - v)));
        if (dir > 0 && b.pitch < -0.03) i.gas = 0;   // 下坡不踩油門（使用者）
        if (this.noGas && v > 0.8) i.gas = 0;   // 換到 3 檔之後、上坡起步放開離合器之後都不用再踩油門（使用者）
      }
    },
    idle(n) { const k = this.stepNo++; if (k < this.fsdSkip) return Promise.resolve(); this.curStep = k; return this.steps(n); },
    async waitGreen() { const k = this.stepNo++; if (k < this.fsdSkip) return; this.curStep = k; for (let q = 0; q < 6000 && !(s.school.light === 'g' && s.school.lightSec >= 8); q++) { this.chk(); s.input.brake = 1; await this.steps(10); } },
    southD: -0.4, timeScale: 1, lastT: 0, curLen: 0, curIdx: 0, fsdResume: null, stepNo: 0, fsdSkip: 0, curStep: 0, fsdSave: null, stage: 0,
    cont: true,   // 連續開：每一段走完不煞車停下來（使用者：各項目中間不要暫停）；只有換方向（前進↔倒車）與項目要求停妥時才煞車
    lastDir: 0,
    async follow(path, dir = 1, speed = 1.5, Ld = 3, off = 0, maxSteps = 6000) {
      const stepK = this.stepNo++;   // 每一個動作（follow、wait、idle、waitGreen）編一個號，FSD 暫停後照編號接著做：前面的略過、停住的那一個從車子目前的位置重做
      if (stepK < this.fsdSkip) { this.lastDir = dir; return; }
      this.curStep = stepK;
      const rs = this.fsdResume && this.stage === this.fsdResume.stage && stepK === this.fsdResume.step ? this.fsdResume : null; if (rs) this.fsdResume = null;   // 暫停時存下的追蹤進度（路線點的編號）
      this.curDir = dir; if (rs) this.lastDir = dir;   // 從暫停點接著走：方向沒變，不用再停一次（不然會在曲線進退中間多停一次被扣分）
      if (this.cont && this.lastDir && this.lastDir !== dir) { s.input.drag = 0; await this._wait(45); }   // 前進換倒車（或反過來）一定要先停
      this.lastDir = dir;
      this.chk(); const P = this.dense(path); let idx = 0, n = 0;
      {   // 起點：車子如果已經在路線前段的某處（例如停在坡上再起步），從最近的點開始追，不然永遠追不到、走不完
        const b0 = s.bus, rx = b0.x - s.OX + Math.sin(b0.h) * off, rz = b0.z - s.OZ + Math.cos(b0.h) * off;
        if (rs && rs.len === P.length) idx = Math.max(0, rs.idx - 2);   // 路線一樣：從暫停時追到的那個點接著追
        else { let best = 1e9; for (let k = 0; k < Math.max(2, Math.floor(P.length * 0.3)); k++) { const d = Math.hypot(P[k][0] - rx, P[k][1] - rz); if (d < best) { best = d; idx = k; } } }
      }
      this.curLen = P.length;
      while (n++ < maxSteps) {
        this.curIdx = idx;
        const b = s.bus, fx = Math.sin(b.h), fz = Math.cos(b.h), x = b.x - s.OX + fx * off, z = b.z - s.OZ + fz * off;
        while (idx < P.length - 1 && Math.hypot(P[idx][0] - x, P[idx][1] - z) < Ld) idx++;
        const [tx, tz] = P[idx], dx = tx - x, dz = tz - z, d = Math.hypot(dx, dz);
        if (idx === P.length - 1 && (d < 0.5 || (dx * fx + dz * fz) * dir < 0.3)) break;
        const l = dx * fz - dz * fx, delta = Math.atan(2 * dims.wb * (-l) / (d * d));
        s.input.drag = Math.sign(delta) * Math.min(1, (Math.abs(delta) * (1 + speed * 0.045) / 0.85) ** (1 / 1.15));
        { const vn = Math.abs(b.v); if (this.fsdStop) b.v = dir * Math.max(0, vn - 0.03); else if (this.shiftT <= 0) b.v = dir * (vn > speed ? Math.max(speed, vn - 0.05) : Math.min(speed, Math.max(vn, 0.5) + 0.03)); }   // 車速慢慢加、慢慢減（不是瞬間跳到目標）
        this.hud(dir, speed); const before = s.school.log.length; await this.steps(1);
        if (s.school.log.length > before) this.hits.push([s.school.log.at(-1).text, +(b.x - s.OX).toFixed(1), +(b.z - s.OZ).toFixed(1)]);
      }
      if (!this.cont) { s.input.brake = 1; s.bus.v = 0; s.input.drag = 0; await this.steps(50); s.input.brake = 0; }
    },
    garageLd: 1.8, revDx: 0.6, alleyDx: 0.4,   // 第一關倒退出來往右靠多少、曲巷出口往右靠多少（公尺）
    sig(side) { if (s.bus.signal !== side) s.setSignal(side); },
    sigOff() { if (s.bus.signal) s.setSignal(s.bus.signal); },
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
    // 開始駕訓班並讓引擎直接運轉、打左燈起步
    async begin() { await s.startLevel(0); s.app.camMode = 0; s.eng.on = true; s.eng.rpm = 600; s.bus.hand = false; s.step(5); this.sig('L'); s.bus.v = 0.6; s.step(40); this.out = []; this.hits = []; this.lastDir = 0; this.gearOverride = null; this.shiftT = 0; },
    // ───────── 駕訓班整條路線（依 school.js 的 LAYOUT 與 SFRAME 算座標，場地改了會跟著動；一段一段驗證過再加）─────────
    get P() {
      const L = M.LAYOUT, { W, S } = M.SFRAME, A = (c, r, a0, a1) => this.arc(c, r, a0, a1);
      const R = S.x0 + 0.65 - 0.4, X0 = -0.8;   // 入口右轉的半徑；X0：左偏之後一直靠左 1.6 公尺直行，到要右轉才開始轉（使用者：左偏後不要再往右、等到右轉再往右）
      return { L, W, S, A, R, sPath: [[S.x0 + 0.65, 0], [S.x, 0], ...A(S.c1, S.rc, PI / 2, -PI / 2), ...A(S.c2, S.rc, PI / 2, 1.5 * PI), [S.stopX + 2.3, S.endZ]].map((p) => W(...p)), arc: A([X0 + R, R], R, PI, 1.5 * PI).map((p) => W(...p)), p0: W(X0, R), X0 };
    },
    // 起點 → 左偏 → 曲線進退前進、倒車退出
    async runS() {
      const { L, W, sPath, arc, p0, R, X0 } = this.P;
      await this.follow(this.seg(L.XA1, M.START.z - 2, ...W(0, R + 10)), 1, 1.5, 3, 2); this.sig('R');   // 先靠左一點再右轉進去，右燈要在往左靠之前就打（不然右轉判定時還沒打燈）
      await this.follow([W(X0, R + 7), W(X0, R + 3), p0], 1, 1.5, 3, 2); this.sig('R'); await this.idle(30);   /* 進曲線進退入口前先靠車道左側（1.6 公尺）再右轉進去才比較好進（使用者：再多靠左一些） */
      await this.follow([p0, ...arc, ...sPath], 1, 1.5, 3, 1.5); this.mark('s-fwd');
      const rev = [...this.bow(sPath, this.bowD)].reverse(), cut = rev.length - 2;   // sPath：入口 2 點、第一個半圓 31 點、第二個半圓 31 點、終點；倒車退完最後一個半圓（第一個）、後輪回到入口直線才打右燈（使用者）
      await this.follow(rev.slice(0, cut + 1), -1, 1.0, 2.5, 0);
      this.sig('R');   // 後輪過了最後半圓才打右燈，連續倒車不停
      await this.follow(rev.slice(cut), -1, 1.0, 2.5, 0);
      { // 倒退出來時早一點往右靠（使用者：第一關倒退早一點，這樣比較貼右邊，下一關路邊停車在右邊）：沿著倒退的圓弧逐漸往車道右側偏 revDx 公尺（前 70% 就偏完）
        const rv = [W(1, 0)[0] - W(0, 0)[0], W(1, 0)[1] - W(0, 0)[1]], n = arc.length - 1, dx = this.revDx;
        const sh = (p, i) => { const t = Math.min(1, (i / n) * 1.4), k = t * t * (3 - 2 * t) * dx; return [p[0] + rv[0] * k, p[1] + rv[1] * k]; };
        await this.follow([...[...arc].reverse().map(sh), [W(X0 * 0.7, R + 1)[0] + rv[0] * dx, W(X0 * 0.7, R + 1)[1] + rv[1] * dx]], -1, 1.0, 2.5, 0); this.mark('s-back');
      }   // 車頭轉到順著路（左偏）就算退出，不用再往後退
    },
    // 路邊停車：開過停車格、倒車一次進去、打左燈駛出
    async runPark() {
      const { L, W } = this.P, { PARK, XA2 } = L, PX = (PARK.x0 + PARK.x1) / 2, zp = (v) => PARK.z0 + (v - 14);
      this.sig('L');   // 曲線進退出來後順著左偏往前要打左燈
      await this.follow(this.seg(...W(0, 4), XA2, PARK.z1 + 8), 1, 2, 3, 2);
      this.sigOff();   // 左偏開完、車身回正之後燈要熄（真車方向盤回正會自己跳；FSD 的方向盤動作很小，不會觸發，所以這裡直接關）
      await this.follow([[XA2, PARK.z1 + 8], [XA2 + 0.5, (PARK.z0 + PARK.z1) / 2], [XA2 + 1, PARK.z0 - 1.5]], 1, 1.5, 3, 0);
      this.sig('R');   // 倒車進去之前要打右燈
      await this.follow([[XA2 + 1, PARK.z0 - 1.5], [27.2, zp(14.2)], [28.0, zp(15.8)], [29.2, zp(17.4)], [30.4, zp(18.9)], [PX, zp(20.3)], [PX, zp(21.9)]], -1, 1.2, 2.5, 0); await this.wait(60); this.mark('park-in');
      this.sig('L'); await this.follow([[PX, PARK.z0 + 7.9], [29.6, PARK.z0 + 6], [27.8, PARK.z0 + 3], [26.5, PARK.z0 - 1], [26, PARK.z0 - 4], [26, PARK.z0 - 7]], 1, 1.5, 3, 0); this.mark('park-out');
    },
    // 曲巷調頭：右轉進直巷、到底左轉進南段、倒車退到北段、左轉出來、出巷右轉
    async runAlley() {
      const { L, A } = this.P, { ALLEY, XA2, GARAGE } = L, z = ALLEY.z, cx = ALLEY.cx, R1 = 6.5, R2 = 6, R3 = 5, R4 = 7, gz = (GARAGE.z0 + GARAGE.z1) / 2, XF = XA2 + this.alleyDx;   // 出巷右轉出去早一點、轉完比較貼右邊（使用者：下一關倒車入庫也要靠右邊）
      this.sig('R'); await this.follow([...A([XA2 + R1, z + R1], R1, PI, 1.5 * PI), [cx - R2, z], ...A([cx - R2, z - R2], R2, PI / 2, 0)], 1, 1.5, 3, 0); this.mark('alley-north');
      await this.follow([[cx, z - R2], [cx, z + 5]], -1, 1.0, 2.5, 0); this.mark('alley-south');
      await this.follow([[cx, z + 5], ...A([cx - R3, z + 5], R3, 0, -PI / 2)], 1, 1.5, 3, 0); this.sig('R');   // 左彎回到直巷就先打右燈（使用者：出巷的右燈太晚）
      await this.follow([[cx - R3, z], [XF + R4, z]], 1, 1.5, 3, 0);
      await this.follow([[XF + R4, z], ...A([XF + R4, z - R4], R4, PI / 2, PI), [XF + 0.7, z - R4 - 5], [XF + 0.4, gz - 6]], 1, 1.5, 3, 0); this.mark('alley-out');
    },
    // 倒車入庫：往前開過車庫、倒車一次進去、打右燈駛出
    async runGarage() { await this.runGarageIn(); await this.runGarageOut(); },
    // 倒車進去、停妥（使用者要求：示範時先停在這裡，說 ok 才繼續出去）
    async runGarageIn() {
      const { L, A } = this.P, g = L.GARAGE, gz = (g.z0 + g.z1) / 2;
      this.sig('R');   // 倒車進去之前要打右燈
      await this.follow([[26.4, gz - 4.5], ...A([30.9, gz - 4.5], 4.5, PI, PI / 2), [36.35, gz]], -1, 1.2, this.garageLd, 0); await this.wait(60);   // 車頭要退到過了車庫口的白線（車庫長 10.5、車長 9.2，後面只剩一點點空間） this.mark('garage-in');
    },
    async runGarageOut() {
      const { L, A } = this.P, g = L.GARAGE, gz = (g.z0 + g.z1) / 2;
      this.sig('R'); await this.follow([[36, gz], [31.8, gz], ...A([31.8, gz - 5.8], 5.8, PI / 2, PI), [26.2, gz - 8], [26, gz - 10], [26, gz - 12]], 1, 1.5, 3, 0);   // 往前開到離車庫口遠一點再轉（使用者：太早轉會碰到右邊黑管） this.mark('garage-out');
    },
    // 南端右彎與半圓 → 直線換檔（連續換兩個檔位）→ 狹橋 → 紅綠燈
    async runSouthGear() {
      const { L } = this.P, { ZS, XA2, XB1, GEAR, BRIDGE, LIGHT_Z } = L, run = (zz, v = 2.5) => this.follow(this.seg(s.bus.x - s.OX, s.bus.z - s.OZ, XB1, zz), 1, v, 4, 3);
      await this.follow([[XA2, s.bus.z - s.OZ - 1], [XA2, ZS + 2]], 1, 1.0, 2, 2);   // 南端右彎不用打方向燈（使用者）；車庫駛出的右燈回正就會自己熄   // 進彎前先順著車道把車身擺正（連續開時帶著前一個項目的轉向）
      { const RAW = L.SOUTH.map(([x, z]) => [x, z]), BW = this.bow(RAW, this.southD), n0 = Math.ceil(L.TH * L.RB / 0.5), mb = n0 + Math.floor((RAW.length - n0) * 0.8);
        const NP = BW.map((p, k) => { const t = Math.max(0, Math.min(1, (k - (mb - 16)) / 16)); return [p[0] * (1 - t) + RAW[k][0] * t, p[1] * (1 - t) + RAW[k][1] * t]; });   // 半圓出口前 8 公尺把往內挪的路線漸漸收回車道中線，出彎就直接回正（使用者：FSD 在南端會先往右一點才回正）   // 右彎與半圓直接沿南端的車道中線走（半圓大小會跟車道間距一起變）
        await this.follow(NP.slice(0, n0 + 1), 1, 1.2, 2.5, 0); this.sig('L');
        const m2 = n0 + Math.floor((NP.length - n0) * 0.8);
        await this.follow(NP.slice(n0, m2 + 1), 1, 1.5, 2.5, 0); this.sig('L');   // 半圓快出來時燈如果已經自己跳掉了就補打（左彎沒補打視為沒打）
        await this.follow(NP.slice(m2), 1, 1.5, 2.5, 0); this.sig('L'); this.mark('south'); }
      /* 換檔測試的車速可以低（使用者：只要轉速超過怠速，不一定是該檔位的正常車速） */ this.gearOverride = '1'; await run(GEAR.z0 - dims.zf + 0.4, 1.6);   // 車頭剛過白線就換 2 檔（使用者）
      this.gearOverride = '2'; await run(GEAR.z0 + 10, 2.6); this.gearOverride = '3'; this.noGas = true; await run(GEAR.z1 + 2, 3.6); this.mark('gear');
      await run(BRIDGE.z1 + 3, 3);   // 3 檔直接過狹橋，不用換回 1 檔（使用者）
      await this.follow(this.seg(XB1, BRIDGE.z1 + 3, XB1, LIGHT_Z - dims.zf - 0.7), 1, 2.2, 3); this.mark('at-light');   // 紅綠燈前車道已經開始左偏，沿車道中線走，不能直走在 XB1 上
      this.noGas = false; await this.wait(30); this.gearOverride = '1'; setGear('1');   // 紅燈停住之後才換回 1 檔，等綠燈
      await this.waitGreen();   // 等到綠燈（紅燈 15 秒）
      s.input.brake = 0;
    },
    // 紅綠燈後左偏 → 上坡起步 → 下坡 → 北端蛋形彎 → 平交道 → 行人穿越道 → 終點
    async runFinish() {
      const { L } = this.P, { XB1, XB2, XA1, RAMP, RAIL, XWALK, FINISH } = L, RUP = RAMP.up0;
      await this.follow([...this.seg(XB1, L.LIGHT_Z + 2, XB2, RUP - 8), [XB2, RAMP.up1 - 2.5 - dims.wb]], 1, 1.5, 4, 0); await this.wait(80); this.mark('ramp-stop');
      this.gearOverride = '1'; this.noGas = true; await this.follow(this.seg(XB2, RUP + 5, XB2, RAMP.dn1 + 6), 1, 2, 4, 3); this.noGas = false; this.gearOverride = null; this.mark('ramp-done');
      this.sig('L'); await this.follow([...this.seg(XB2, RAMP.dn1 + 6, XA1, RAIL.stop + 14), [XA1, RAIL.stop + dims.zf + 0.3]], 1, 1.8, 3, 1.5); await this.follow([[XA1, RAIL.stop + dims.zf + 0.3], [XA1, RAIL.stop + dims.zf + 0.25]], 1, 1, 3); await this.wait(40); this.mark('rail-stop');
      await this.follow([[XA1, RAIL.stop + dims.zf - 1.5], [XA1, XWALK.stop + dims.zf + 0.1]], 1, 1.0, 3); await this.wait(40); this.mark('walk-stop');
      await this.follow([[XA1, XWALK.stop + dims.zf - 0.5], [XA1, FINISH + dims.zf + 0.1]], 1, 1.0, 3); await this.wait(40); this.mark('finish');
    },
  };
  s.ap = ap;
}