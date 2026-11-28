# 自動駕駛（目前只是測試用，之後要做成遊戲功能）

2026-11-27 使用者要求把測試用的自動駕駛記下來，之後會做成遊戲裡的功能（例如示範路線）。先存目前用的版本，各關卡之後再細調。

## 現況
- 遊戲裡還沒有這個功能。目前只在主控台測試時用，程式貼在主控台執行（不在 `js/` 裡）。
- 城市關卡：用 `js/main.js` 裡的 `__sim.hold(lat)`。每格呼叫一次再 `step(1)`，沿著目前這條路走，保持離中線 lat 公尺（右側為正）。只會沿路直走，不會轉彎、不會停站。
- 駕訓班：用下面的「路線追蹤」，沿一串場地座標的點走，能前進也能倒車。整條 14 項都跑過，照設計的走法不壓線（2026-11-13 的配置）。

## 做法與限制（做成正式功能前要處理）
- **不經過引擎**：每格直接設 `bus.v`（指定車速），只用 `input.drag` 轉向。所以沒有離合器、換檔、油門，熄火與平順度的判定也測不到。換檔測試是直接改 `eng.gear`。做成正式功能時要改成真的踩踏板、換檔。
- **轉向是純追蹤（pure pursuit）**：在路線上找離追蹤點 Ld 公尺遠的點，算出它在車身左右的偏移 l、距離 d，前輪角 = atan(2 × 軸距 6 × (−l) ÷ d²)，再依 `bus.js` 的轉向公式反推 `input.drag = (|角度| × (1 + 車速 × 0.045) ÷ 0.85) ^ (1 ÷ 1.15)`，加回正負號。倒車用同一條公式。
- **追蹤點**：`off = 0` 追後軸；沿著車道中線過彎時用 `off = 3`（前後軸中間），只追後軸的話車頭會甩出去。停車前的最後一段要改回追後軸，不然會提早停。
- **結束條件**：最後一點距離 0.5 公尺內，或最後一點已經在車後（往前時）／車前（倒車時），不然會繞圈。結束後踩煞車停 50 格。
- **一次跑太長會逾時**：瀏覽器分析工具 45 秒就斷，整條路線要分段跑。
- **路線都是手寫的座標**：場地一改就要重算。駕訓班的東側項目用「原本的 z − D」寫（D = 100 −（起點後軸 z − 12），約 30），曲線進退用 `SFRAME.W()` 轉成場地座標，車道上的段落用 `CENTER` 取一段（`seg`），所以只要 school.js 的結構沒變，大部分會跟著動。
- **方向燈**：要自己在轉彎前呼叫 `sig('L')`／`sig('R')`，不然會被扣分。

## 共用程式（先貼這段）
```js
const s = __sim, PI = Math.PI;
const M = await import('./js/school.js');          // 駕訓班才需要：CENTER（車道中線）、SFRAME（曲線進退座標）、START
window.__ap = {
  // 圓弧上的點：圓心 c、半徑 r、從角度 a0 到 a1
  arc(c, r, a0, a1, n = 30) { const p = []; for (let k = 0; k <= n; k++) { const a = a0 + (a1 - a0) * k / n; p.push([c[0] + Math.cos(a) * r, c[1] + Math.sin(a) * r]); } return p; },
  // 把折線切成每 step 公尺一點
  dense(pts, step = 0.5) { const o = [pts[0]]; for (let k = 0; k + 1 < pts.length; k++) { const [ax, az] = pts[k], [bx, bz] = pts[k + 1], n = Math.max(1, Math.round(Math.hypot(bx - ax, bz - az) / step)); for (let i = 1; i <= n; i++) o.push([ax + (bx - ax) * i / n, az + (bz - az) * i / n]); } return o; },
  // 沿 path（場地座標）開到終點。dir = 1 前進、-1 倒車；speed 公尺／秒；Ld 追蹤距離；off 追蹤點在後軸前方幾公尺
  follow(path, dir, speed = 1.5, Ld = 3, off = 0, maxSteps = 5000) {
    const P = this.dense(path); let idx = 0, n = 0;
    while (n++ < maxSteps) {
      const b = s.bus, fx = Math.sin(b.h), fz = Math.cos(b.h), x = b.x - s.OX + fx * off, z = b.z - s.OZ + fz * off;
      while (idx < P.length - 1 && Math.hypot(P[idx][0] - x, P[idx][1] - z) < Ld) idx++;
      const [tx, tz] = P[idx], dx = tx - x, dz = tz - z, d = Math.hypot(dx, dz);
      if (idx === P.length - 1 && (d < 0.5 || (dx * fx + dz * fz) * dir < 0.3)) break;
      const l = dx * fz - dz * fx, delta = Math.atan(2 * 6 * (-l) / (d * d));
      s.input.drag = Math.sign(delta) * Math.min(1, (Math.abs(delta) * (1 + speed * 0.045) / 0.85) ** (1 / 1.15));
      b.v = dir * speed; const before = s.school.log.length; s.step(1);
      if (s.school.log.length > before) (window.__hits ||= []).push([s.school.log.at(-1).text, +(b.x - s.OX).toFixed(1), +(b.z - s.OZ).toFixed(1)]);
    }
    s.input.brake = 1; s.bus.v = 0; s.input.drag = 0; s.step(50); s.input.brake = 0;
  },
  sig(side) { if (s.bus.signal !== side) s.setSignal(side); },
  pos() { return [+(s.bus.x - s.OX).toFixed(1), +(s.bus.z - s.OZ).toFixed(1), +s.bus.h.toFixed(2)]; },
};
// 從車道中線 CENTER 取一段：從離 (xa, za) 最近的點到離 (xb, zb) 最近的點（整圈是環形，會繞過接點）
window.__seg = (xa, za, xb, zb) => { const C = M.CENTER, near = (x, z) => C.reduce((bi, p, i) => Math.hypot(p[0] - x, p[1] - z) < Math.hypot(C[bi][0] - x, C[bi][1] - z) ? i : bi, 0); const i = near(xa, za), j = near(xb, zb); return (i <= j ? C.slice(i, j + 1) : C.slice(i).concat(C.slice(0, j + 1))).map(p => [p[0], p[1]]); };
// 每一段結束時記下位置、目前項目、分數、這段的扣分
window.__out = []; window.__mark = (n) => __out.push([n, __ap.pos(), s.school.cur, s.school.score, (window.__hits || []).splice(0)]);
window.__wait = (n) => { s.input.brake = 1; s.bus.v = 0; s.step(n); s.input.brake = 0; };
window.__D = 100 - (M.START.z - 12);
```

## 駕訓班整條路線（分四段貼，2026-11-13 的配置）
開始前：`await s.startLevel(LEVELS.findIndex((L) => L.school))`（駕訓班現在是第 1 關），再讓引擎直接運轉：`s.eng.on = true; s.eng.rpm = 600; s.bus.hand = false; s.step(5); __ap.sig('L'); s.bus.v = 0.6; s.step(40);`。

```js
// 第 1 段：起點 → 左偏 → 曲線進退前進、倒車退出 → 接路邊停車那條路
const A = (c, r, a0, a1) => __ap.arc(c, r, a0, a1), { W, S } = M.SFRAME;
const sPath = [[S.x0 + 0.65, 0], [S.x, 0], ...A(S.c1, S.rc, PI / 2, -PI / 2), ...A(S.c2, S.rc, PI / 2, 1.5 * PI), [S.x + 6, S.endZ]].map((p) => W(...p));
const arc = A([12.4, 12], 12, PI, 1.5 * PI).map((p) => W(...p)), p0 = W(0.4, 12);   // 從斜線右轉進去：後軸靠右 0.4、半徑 12
__ap.follow([...__seg(36, M.START.z - 2, ...W(0, 18)), W(0.4, 15), p0], 1, 1.5, 3, 0); __ap.sig('R'); s.step(30);
__ap.follow([p0, ...arc, ...sPath], 1); __mark('s-fwd');
__ap.follow([...[...sPath].reverse(), ...[...arc].reverse(), W(0.4, 14)], -1); __mark('s-back');
__ap.follow(__seg(...W(0, 8), 26, 40 - __D), 1, 2, 3, 3); __mark('to-A2');
```

```js
// 第 2 段：路邊停車 → 曲巷調頭 → 倒車入庫
const A = (c, r, a0, a1) => __ap.arc(c, r, a0, a1), z = (v) => v - __D;
__ap.follow([[26, z(40)], [26.5, z(20)], [27, z(12.5)]], 1, 1.5, 3, 0);
__ap.follow([[27, z(12.5)], [27.2, z(15)], [28.2, z(17.5)], [29.6, z(19.5)], [30.6, z(21.2)], [30.75, z(23)], [30.75, z(28)]], -1, 1.2, 2.5); __wait(60); __mark('park-in');
__ap.sig('L'); __ap.follow([[30.75, z(26)], [30.4, z(23)], [28.5, z(18)], [26.3, z(13)], [26, z(8)], [26, z(4)]], 1); __mark('park-out');
__ap.sig('R'); __ap.follow([...A([34, z(4)], 8, PI, 1.5 * PI), [37.75, z(-4)], ...A([37.75, z(-11)], 7, PI / 2, 0), [44.75, z(-13.5)]], 1); __mark('alley-north');
__ap.follow([[44.75, z(-13.5)], [44.75, z(3.5)]], -1, 1.2, 2.5); __mark('alley-south');
__ap.follow([[44.75, z(3)], ...A([37.75, z(3)], 7, 0, -PI / 2), [34, z(-4)]], 1); __ap.sig('R');
__ap.follow([...A([34, z(-11)], 7, PI / 2, PI), [26.5, z(-18)], [25, z(-30)], [25, z(-36)]], 1); __mark('alley-out');
__ap.follow([[25, z(-36)], ...A([31, z(-36)], 6, PI, PI / 2), [38, z(-30)]], -1, 1.2, 2.5); __wait(60); __mark('garage-in');
__ap.sig('R'); __ap.follow([[38, z(-30)], [31, z(-30)], ...A([31, z(-36)], 6, PI / 2, PI), [25.5, z(-44)], [26, z(-56)]], 1); __mark('garage-out');
```

```js
// 第 3 段：北端右彎與半圓 → 直線換檔 → 狹橋 → 紅綠燈
const ZN = -58 - __D;
__ap.sig('R'); __ap.follow(__seg(26, ZN + 12, 4, ZN - 30), 1, 2.5, 4, 3); __mark('north');   // 右彎後要改打左燈，半圓才不會被扣分
const run = (zz, v = 2.5) => __ap.follow(__seg(s.bus.x - s.OX, s.bus.z - s.OZ, 4, zz), 1, v, 4, 3);
s.input.clutch = 0; s.eng.gear = '1'; run(ZN - 8, 2); s.eng.gear = '2'; run(ZN + 3, 3.5); s.eng.gear = '3'; run(ZN + 28, 5); s.eng.gear = 'N'; __mark('gear');
run(0, 2); __ap.follow([[4, 0], [4, 14 - 9.2]], 1, 1.5, 3); __mark('at-light');   // 車頭停在停止線（z 14）前
s.input.brake = 1; s.step(650); s.input.brake = 0;                                   // 等綠燈
```

```js
// 第 4 段：左偏 → 坡道 → 南端半圓 → 平交道 → 行人穿越道 → 終點
const F = M.START.z - 9, RUP = (123 + F) / 2;          // 終點線、上坡起點
__ap.follow([...__seg(4, 16, 11, 50), [11, RUP + 3.5]], 1, 1.5, 4, 0); __wait(80); __mark('ramp-stop');   // 前輪要在上坡起點後 8～11 公尺
s.eng.gear = '2'; __ap.follow(__seg(11, RUP + 4, 11, RUP + 40), 1, 2, 4, 3); s.eng.gear = 'N'; __mark('ramp-done');
__ap.sig('L'); __ap.follow([...__seg(11, RUP + 40, 36, 172), [36, 168.7]], 1, 2.5, 4, 3); __ap.follow([[36, 168.7], [36, 168.65]], 1, 1, 3); __mark('rail-stop');
__ap.follow([[36, 166], [36, 131.8]], 1, 2, 3); __mark('walk-stop');
__ap.follow([[36, 131], [36, F + 8.8]], 1, 2, 3); __mark('finish');
JSON.stringify(__out)   // 看結果；測完要刪 localStorage 的 bus-best2
```

## 已知的小問題
- 第 3 段北端那裡沒有在右彎後換左燈，會扣「左彎未打方向燈」。正式做時要在右彎結束（`RB_END`）換燈。
- 第 4 段坡道停車：之前的版本用追蹤點 off = 3 停在 `RUP + 2`，結果前輪沒進白線範圍；上面改成追後軸停在 `RUP + 3.5`，還沒重跑驗證。
- 第 3 段的換檔是直接改檔位，扣了「急煞」「換檔測試中熄火」，跟路線本身無關。

## 之後做成功能要決定的事
- 用途：示範路線給玩家看？還是讓玩家暫時交給電腦開？
- 要不要真的操作踏板與排檔（看起來像真人在開、離合器與坡道起步也示範得到），還是像現在直接給車速。
- 每個關卡的路線怎麼存：寫在 `js/school.js`／`js/levels.js` 旁邊，跟場地座標一起改。城市關卡要另外做轉彎與停站。

## 2026-11-27 已搬進程式（js/autopilot.js）
- 駕訓班的自動駕駛現在在 `js/autopilot.js`，主控台用 `__sim.ap`（不用再貼程式）。方法：`begin()`（開關卡並發動）、`runS()`、`runPark()`、`runAlley()`、`runGarage()`、`runNorthGear()`、`runFinish()`，結果看 `ap.out`（每段的位置、項目、分數、扣分）。路線座標都由 `school.js` 的 `LAYOUT` 與 `SFRAME` 算出來，場地改了會跟著動。
- 車子換成教練車（軸距 5）：轉向公式用 `dims.wb`。
- 2026-11-27 新場地整條跑過：曲線進退（前進＋倒車）、路邊停車、曲巷、車庫、北端、換檔、狹橋、紅綠燈、坡道、南端、平交道、穿越道、終點都不壓黑管與白線。剩下的扣分只有直接改檔位造成的熄火與急煞（跟路線無關）。
- 一次跑太長會逾時：begin 到 runGarage 一次、runNorthGear 一次、runFinish 一次。

## 更新（2026-11-28）：連續開與儀表顯示
- 現在是「連續開」（`ap.cont = true`）：每段走完不煞車，只有前進↔倒車、項目要求停妥才停（`ap.wait(n)` 先慢慢減速到 0 再停 n 格；`still` 要 0.6 秒，所以至少 45 格）。
- 每格會呼叫 `ap.hud(dir, speed)` 設定 `input.clutch／gas`、檔位（依轉速 ≤1750 自動選，倒車 R，換檔會踩離合器並同步排檔桿畫面），強制檔位用 `ap.gearOverride`。引擎轉速由引擎自己算。
- 真正跑給使用者看：`ap.pace = 12～16`，用不 await 的方式啟動（`window.__run = (async () => { await ap.begin(); await ap.runS(); ... })()`），再分次輪詢，單次呼叫不能超過 45 秒；分頁要在前景（背景分頁計時器被降速）。實際速度約真實的六成。
- `follow()` 起點改成「路線前 30% 裡離車子最近的點」開始追（不然車子停在路線前段再起步會永遠追不到）；`ap.wait()` 煞車是慢慢加的（踏板 0.04→0.3，停住後 0.3→1）；坡上起步用 1 檔、換檔測試速度可以低。整條路線現況 100 分。