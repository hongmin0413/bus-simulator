// 駕訓班關卡：封閉的考驗場地（模型、坡道高度）、各考驗項目的判定與扣分
// 規則比照大客車場考的評分表（100 分滿分、70 分及格），只算駕駛技巧與方向燈，不算指差確認與口訣。
// 配置照使用者描述的大新店駕訓班路線與衛星圖：整圈是一條環形車道——
//   東邊往南（起點／終點線 → 右轉進曲線進退、倒車退出來 → 左偏 → 路邊停車、曲巷、車庫，項目都在右邊，入口跟車道的邊線接在一起）→
//   南端「直行、右彎、半圓左彎直接接到直線」→ 西邊往北（直線換檔、狹橋、紅綠燈、左偏、上坡起步）→
//   北端同樣的右彎加半圓 → 回到東邊（平交道、行人穿越道、終點線）。
// 尺寸：曲線進退用官方大客車規格放大 1.15 倍；其餘是參照衛星圖與比例自訂的。
// 場地用自己的一套座標（公尺；x 往東、z 往北；朝向 h = 0 朝北、π 朝南、π/2 朝東），整塊擺在離城市很遠的地方：
// 世界座標 = 場地座標 + (OX, OZ)
import { dims, clamp } from './config.js';
import { THREE, scene, lambert, basic, boxGeo, vcMat, winMat, drawLed, drawLedRound, LAMP_ON, LAMP_OFF, HOUSING } from './world.js';
import { buildBus, SCHOOL_BUS } from './busmodel.js';
import { bus, eng, game, app, wiperAng, input } from './state.js';
import { toast } from './ui.js';
import { sfx } from './audio.js';
import { signalTurned } from './signals.js';

export const OX = -1500, OZ = 0;
const PI = Math.PI;

// ───────── 車道中線 ─────────
const LANE = 5.5, H = LANE / 2;          // 車道寬
// 項目那一段（路邊停車、曲巷、車庫）車道加寬到 7.75 公尺（往左加寬；右邊線接著項目的入口不動）：
// 5.5 公尺的話，12 公尺的車倒車入庫、路邊停車、出曲巷時車頭一定會甩過左邊的白線；倒車入庫時內側後輪也會切過車庫旁的邊線。寬度是自訂的
const HL2 = 2.75;   // 項目那一段車道左邊線離中線的距離（使用者：外面的道路太寬，原本 5；輪子不碰到白線就好）
const XA1 = 38, XA2 = 26;                // 東邊往南的車道：起點那一段、其餘項目那一段（中間一個左偏，曲線進退的入口在左偏的中段）
const XB1 = 19.0, XB2 = 23.0;                // 西邊往北的車道：換檔那一段、坡道那一段（紅綠燈後一個左偏）。換檔那一段跟項目那一段幾乎貼在一起，中間只有一點點白色槽化線（使用者說的，衛星圖也是）
// 從 (x, z) 朝 h 出發，依序接直線 ['S', 長度] 與圓弧 ['L' 或 'R', 半徑, 角度]，每 0.5 公尺一點：[x, z, h]
function path(x, z, h, ops) {
  const out = [[x, z, h]];
  for (const op of ops) {
    if (op[0] === 'S') {
      const n = Math.max(1, Math.ceil(op[1] / 0.5));
      for (let k = 1; k <= n; k++) out.push([x + Math.sin(h) * op[1] * k / n, z + Math.cos(h) * op[1] * k / n, h]);
    } else {
      const [t, R, ang] = op, s = t === 'L' ? 1 : -1, cx = x + s * R * Math.cos(h), cz = z - s * R * Math.sin(h);
      const n = Math.max(2, Math.ceil(ang * R / 0.5));
      for (let k = 1; k <= n; k++) { const hh = h + s * ang * k / n; out.push([cx - s * R * Math.cos(hh), cz + s * R * Math.sin(hh), hh]); }
    }
    [x, z, h] = out[out.length - 1];
  }
  return out;
}
// 左偏：先左彎再右彎，橫移 7 公尺（紅綠燈後那一個）
// 跟東邊車道起點那個左偏同一種做法：一條斜 25 度的直線，兩頭用半徑 15 的小弧接（衛星圖與相對位置圖：紅綠燈就在這個左偏的開頭）
const JA = 12 * PI / 180, JR = 30, JLS4 = (4 - 2 * JR * (1 - Math.cos(JA))) / Math.sin(JA), JOG0 = [['L', JR, JA], ['S', JLS4], ['R', JR, JA]], JOG_LEN = 2 * JR * Math.sin(JA) + JLS4 * Math.cos(JA), JOG = JOG0;   // 紅綠燈後不再橫移（影片 15:50：停在燈前時路很寬，兩條線往坡道收攏、沒有 S 形），長度維持原本那一段（整個場地的位置都從這個長度算出來）
const FIL_G = 3;                         // 車庫入口的圓角半徑（影片 12:48～13:00、照片 倒車入庫/2、3、4：車道右邊線在車庫口彎進去的弧很大，不是小圓角）
const FIL = 4.5, FIL_S = 6;                // 入口轉角的圓角半徑（曲線進退要從 5.5 公尺寬的車道右轉近 100 度進去，用大一點的）
// 起點出去的左偏：一條斜 15 度的直線，兩頭用半徑 15 的小弧接到直線車道，橫移 10 公尺。曲線進退的入口接在這條斜線的右邊（偏後段，
// 前面留一段讓車子先左偏再右轉進去），倒車退出來後順著同一條斜線往前
const JA2 = 25 * PI / 180, RJ2 = 15, LD = (XA1 - XA2 - 2 * RJ2 * (1 - Math.cos(JA2))) / Math.sin(JA2);
// 紅綠燈後的左偏從 z = 20 開始（紅綠燈停止線在它前面 6 公尺）。東邊那一側整個往南平移，讓曲線進退的開頭（入口的白線）
// 跟這個左偏的結束並排（使用者說的）：Z0 是起點左偏開始的地方，D 是比原本（Z0 = 100）往南移了多少
const JB0 = 10;   // 紅綠燈後的左偏從這裡開始（比停止線早 13 公尺先彎，兩條線的弧都放大，使用者手畫的紅線：早點先彎、再滑順一些）
const Z0 = (() => {
  const l = path(XA1, 0, PI, [['L', RJ2, JA2]]), d = path(...l.at(-1), [['S', LD]]);
  const se = d[Math.round(d.length * 0.5)][1] - (H + FIL_S) * Math.sin(JA2);   // 起點左偏從 z = 0 開始時，曲線進退入口白線的 z
  return JB0 + JOG_LEN - se - 9;   // 再往南 9 公尺：不然東邊車道左邊線（加寬後）跟西邊車道的左偏會交錯
})();
const D = 100 - Z0;
const FINISH = Z0 + 3;                   // 終點線（也是起點：車頭停在線前）
// 北端的位置：行人穿越道、平交道都縮短到跟衛星圖差不多（終點到穿越道約 17 公尺、到平交道約 31 公尺）
const ZN = FINISH + 60;
const LIGHT_Z = 23;                 // 紅綠燈的停止線：在左偏的開頭（使用者：紅綠燈在左偏的地方、不是直行的地方）
// 南端：右彎 60 度（半徑 25，使用者要彎得圓順一點），再接一個左彎的半圓（240 度）直接接到對面的直線，中間不再回正，整個往左移 22 公尺。
// 北端：下坡後直接一個半徑 11 的半圓接到平交道那條直線，前後都沒有彎。
// 左彎的半徑算出來剛好接得上（約 23 公尺）；終點比起點往前約 42 公尺。
const TH = 60 * PI / 180, RL = 11.5;   // 南端半圓半徑 11.5（影片 倒車入庫/10：半圓很大，內側一大片空地；衛星圖外緣半徑約 14 公尺，所以車道外緣約 14.3），右彎的半徑反過來算
const bulbOps = (B) => [['R', B, TH], ['L', RL, PI + TH]];
const RB = (() => {
  let lo = 3, hi = 60;
  for (let k = 0; k < 50; k++) { const m = (lo + hi) / 2, e = path(0, 0, PI, bulbOps(m)).at(-1); if (-e[0] < XA2 - XB1) hi = m; else lo = m; }
  return (lo + hi) / 2;
})();
// 換檔 30 公尺（起點在半圓出口後 10 公尺）、狹橋 10 公尺，中間與紅綠燈前各留 10 公尺：從紅綠燈往回推出南端半圓的位置
const GEAR_LEN = 45, BRIDGE_LEN = 11;   // 換檔 39、狹橋 11 公尺（衛星圖／示意圖按 5.6 像素／公尺量的）

// 北端：兩段半徑不同的圓弧（蛋形、不是正半圓，教練說的）。第一段半徑 11、轉 75 度，第二段半徑算出來剛好接到對面的車道
const NA = 70 * PI / 180, NR2 = 6.4, NR1 = (XA1 - XB2 - NR2 * (1 + Math.cos(NA))) / (1 - Math.cos(NA));   // 北端半圓比原本再小一些（第二段半徑 6.2→5.9），內側白線往內讓出 0.9 公尺（NW），所以還是不太容易壓線（使用者：看影片，那邊相對不容易壓線但比目前再小一些）
const NORTH_OPS = [['L', NR1, NA], ['L', NR2, PI - NA]];
const NZ = path(XB2, ZN, 0, NORTH_OPS).at(-1)[1];   // 出彎的位置（比 ZN 往北一點）
const PIECES = {
  a1: path(XA1, NZ, PI, [['S', NZ - Z0]]),                 // 平交道、行人穿越道、終點線那一段
};
PIECES.jogL = path(...PIECES.a1.at(-1), [['L', RJ2, JA2]]);
PIECES.diag = path(...PIECES.jogL.at(-1), [['S', LD]]);   // 曲線進退的入口在這一段
PIECES.jogR = path(...PIECES.diag.at(-1), [['R', RJ2, JA2]]);
const SM = PIECES.diag[Math.round(PIECES.diag.length * 0.5)], SC = Math.cos(JA2), SS = Math.sin(JA2);
const W = (lx, lz) => [SM[0] + lx * SC + lz * SS, SM[1] - lx * SS + lz * SC];
const toS = (x, z) => [(x - SM[0]) * SC - (z - SM[1]) * SS, (x - SM[0]) * SS + (z - SM[1]) * SC];
const S = (() => {
  const r1 = 9.6, r2 = 4.2, rc = (r1 + r2) / 2, half = (r1 - r2) / 2, z = 0, x0 = H + FIL_S, x = x0 + 15.6;   // 進口直線 17.5 公尺（把 S 往外推，讓 S 第二個彎跟路邊停車之間有位置放島）：曲線進退跟著斜線歪 15 度，短了後半段會碰到車道
  return { r1, r2, rc, half, x0, x, z, c1: [x, z - rc], c2: [x, z - 3 * rc], endZ: z - 4 * rc, stopX: x + 10 };
})();
// 曲線進退的南端（曲線進退在車道的右邊，路邊停車、曲巷、車庫要排在它的南邊）：往南依序留 5 公尺、路邊停車 14、間隔 15、曲巷、車庫、最後 24 公尺給南端的右彎與半圓
const SFARZ = Math.min(...[S.x, S.stopX].map((lx) => W(lx, S.endZ - S.half)[1]));
const ZS = SFARZ - 57.5;                   // 南端半圓在東邊車道的起點
PIECES.a2 = path(...PIECES.jogR.at(-1), [['S', PIECES.jogR.at(-1)[1] - ZS]]);
PIECES.south = path(...PIECES.a2.at(-1), bulbOps(RB));
PIECES.b1 = path(...PIECES.south.at(-1), [['S', JB0 - PIECES.south.at(-1)[1]]]);
PIECES.jogB = path(...PIECES.b1.at(-1), JOG);
const LP = PIECES.jogB.find((p) => p[1] >= LIGHT_Z) ?? PIECES.jogB.at(-1);   // 停止線所在的車道中心點與朝向
const LPt = (u, a) => [LP[0] + u * Math.cos(LP[2]) + a * Math.sin(LP[2]), LP[1] - u * Math.sin(LP[2]) + a * Math.cos(LP[2])];   // u：往右（往北開時是西邊）為負、往左為正；a：往前
PIECES.b2 = path(...PIECES.jogB.at(-1), [['S', ZN - PIECES.jogB.at(-1)[1]]]);
PIECES.north = path(...PIECES.b2.at(-1), NORTH_OPS);
export const CENTER = Object.values(PIECES).flat();
const RB_END = PIECES.south[Math.ceil(TH * RB / 0.5)];   // 南端右彎結束的地方
const SEND = PIECES.south.at(-1);                         // 南端半圓接到換檔那條直線的地方
const zExt = CENTER.map((p) => p[1]), xExt = CENTER.map((p) => p[0]);
export const BOUND = { x0: Math.min(...xExt) - H - 4, x1: 70, z0: Math.min(...zExt) - H - 4, z1: Math.max(...zExt) + H + 4 };

// ───────── 各項目的位置（場地座標）─────────
const EA = XA2 + H;                      // 項目那一段車道的右邊線（路邊停車、曲巷、車庫的入口都接在這條線上）
// 曲線進退：從左偏中段的斜直線右轉進去，先左彎半圓、再右彎半圓，出口後是停車區。
// 壓管半徑用官方大客車規格（外 11.85、內 6.65）等比例放大 1.15 倍：官方尺寸對 12 公尺的車左右只剩約 0.3 公尺。
// 曲線進退用自己的座標畫：原點在斜直線六成的地方，lx 往車道右邊、lz 往車道後方（跟車道垂直、平行）；W() 換成場地座標，toS() 反過來
export const SFRAME = { W, toS, S };
export const ISSUES = [];   // 場地自我檢查發現的問題（線碰到安全島）
const GZ0 = ZS + 21;                                                        // 車庫中心：離南端半圓 24 公尺（留給倒車進去前的空間）
const GARAGE = { x0: EA, x1: EA + 10.5, z0: GZ0 - 2.0, z1: GZ0 + 2.0 };   // 車庫：寬 4.0（使用者：後照鏡照片看起來沒那麼寬）、深 10.5（車長 9.2 加 1.3）
const ALLEY = { z: GZ0 + 20, half: 3.5, cx: EA + FIL + 9, n: GZ0 + 20 - 11, s: GZ0 + 20 + 11 };   // 橫巷南端離車庫至少 3 公尺（項目之間不可以重疊）   // 曲巷：寬 7、直巷長 10、橫巷 19（相對位置圖：曲巷橫條約 17 公尺，倒車退得進去的最短是 19，所以取 19；使用者說項目之間的距離太短）
const PARK = { x0: EA, x1: EA + 5, dN: 5, z0: ALLEY.z + 19, z1: ALLEY.z + 30.5, slant: 0 };   // 長方形：寬 5、長 11.5（使用者說的「頭窄尾寬」是指安全島離黃線的距離：車頭近、車尾遠，不是格子的形狀）   // 路邊停車區：寬 5、長 11.5（車長 9.2 加 2.3），與曲線進退南端至少隔 5 公尺；照片是一大塊空地、外框是黃線
// 曲巷（T 字）：右轉進直巷（朝東），盡頭是北南向的橫巷。左轉進南段、倒車退到北段、再左轉從直巷出來、出巷右轉

   // 車庫：寬 4.5、深 13，開口朝西（車道那一側）
const GZ = (GARAGE.z0 + GARAGE.z1) / 2;
const GEAR = { z0: ALLEY.z - GEAR_LEN, z1: ALLEY.z };   // 直線換檔（使用者 2026-11-29）：終點線在曲巷 T 字的中間，起點往回退，長度照官方 45 公尺；狹橋位置另外從紅綠燈往回推（下一行）   // 換檔、狹橋位置從紅綠燈往回推（南端半圓放大後 SEND 往南移了，不再從 SEND 往北推，不然狹橋離紅綠燈太遠）；   // 往北移：最後一條白線在曲巷中間偏北一點（相對位置圖：最後那條線在曲巷橫條中心北邊約 2 公尺）
const SLACK = Math.max(0, (LIGHT_Z - 8) - (GEAR.z1 + 10 + BRIDGE_LEN + 10));   // 換檔到紅綠燈之間多出來的距離，平均分給兩個空隙                                 // 換檔穩定測試：45 公尺內依序換到 3 檔（官方）
const BRIDGE = { z0: LIGHT_Z - 34, z1: LIGHT_Z - 34 + BRIDGE_LEN };                                 // 狹橋
// 狹橋與坡道的黑管：共四條，左右各兩條夾出一條輪道，輪子剛好過得去（輪道寬 1.2 公尺；後軸雙輪一組約 0.6 公尺寬）。數字是離中線的距離
const TRACK = [0.4, 1.6];
const RAIL = { stop: FINISH + 47, z0: FINISH + 41, z1: FINISH + 38 };   // 停止線離北端的彎要有 12 公尺以上的直線，車身才來得及打直                      // 鐵路平交道：停止線、鐵軌範圍（往南開，z 越來越小）。鐵軌到行人穿越道停止線約 29 公尺
const XWALK = { stop: FINISH + 15, z0: FINISH + 13, z1: FINISH + 10.5 };   // 起點時車尾在終點線後約 9.5 公尺，斑馬線要在車尾之外                     // 行人穿越道
// 坡道：坡度 15%（使用者指定），坡長照大新店衛星圖上的坡道（約一個車身長）估 12 公尺，所以高 1.8 公尺。
// 上坡的起點在對面車道行人穿越道停止線與終點線的正中間（使用者說的）
const RUP = (XWALK.stop + FINISH) / 2;
// 坡道縮短到約 20 公尺（示意圖上坡道標線只有十幾公尺）：上坡 8、平台 4、下坡 8
const RAMP = { up0: RUP, up1: RUP + 14, top1: RUP + 18, dn1: RUP + 32, grade: 0.15, half: 3.05 };   // 上坡 14、平台 4、下坡 14 公尺（使用者：看其他照片坡太短）
RAMP.stop0 = RAMP.up1 - 4; RAMP.stop1 = RAMP.up1 - 2;            // 前輪要停在這兩條白線之間
export const START = { x: XA1, z: FINISH + 6.9, h: PI };           // 起點（後軸位置與朝向；朝南）：車頭（後軸前 6.6 公尺）剛好在終點線前 0.3 公尺

// 坡道上某一點的地面高度
export function groundY(x, z) {
  if (Math.abs(x - XB2) > RAMP.half || z <= RAMP.up0 || z >= RAMP.dn1) return 0;
  const top = (RAMP.up1 - RAMP.up0) * RAMP.grade;
  return z < RAMP.up1 ? (z - RAMP.up0) * RAMP.grade : z <= RAMP.top1 ? top : (RAMP.dn1 - z) * top / (RAMP.dn1 - RAMP.top1);
}

// ───────── 線（車輪壓到就扣分）：白線是車道邊線；壓管一般是黃色，狹橋與坡道的是黑色 ─────────
const pipes = {};
const CURBSEGS = [];   // 安全島的緣石線段 [x0, z0, x1, z1]：實心的，車身碰到就算撞到（schoolBlocked）
const WHITE = [], YELLOW = [], BLACK = [], GREEN = [], GREY = [], DECK = [], ASPHALT = [];
// 沿著折線鋪一條平貼地面的帶子
function ribbon(list, pts, w, y = 0.04) {
  for (let k = 0; k + 1 < pts.length; k++) {
    const [ax, az] = pts[k], [bx, bz] = pts[k + 1], len = Math.hypot(bx - ax, bz - az);
    if (len < 1e-6) continue;
    const nx = -(bz - az) / len * w / 2, nz = (bx - ax) / len * w / 2;
    const ya = typeof y === 'function' ? y(ax, az) : y, yb = typeof y === 'function' ? y(bx, bz) : y;
    list.push(ax + nx, ya, az + nz, bx + nx, yb, bz + nz, bx - nx, yb, bz - nz, ax + nx, ya, az + nz, bx - nx, yb, bz - nz, ax - nx, ya, az - nz);
  }
}
const fill = (list, x0, z0, x1, z1, y = 0.02) => list.push(x0, y, z0, x0, y, z1, x1, y, z1, x0, y, z0, x1, y, z1, x1, y, z0);
function arcPts(c, r, a0, a1, step = 0.5) {
  const n = Math.max(2, Math.ceil(Math.abs(a1 - a0) * r / step)), pts = [];
  for (let k = 0; k <= n; k++) { const a = a0 + (a1 - a0) * k / n; pts.push([c[0] + Math.cos(a) * r, c[1] + Math.sin(a) * r]); }
  return pts;
}
// id：扣分時用哪一組（'white' 是車道邊線）
function addPipe(id, pts, list = YELLOW, y = 0.05, w = 0.16) {
  const g = (pipes[id] ||= { segs: [], box: [1e9, 1e9, -1e9, -1e9], touch: false, clear: 0 });
  for (let k = 0; k + 1 < pts.length; k++) g.segs.push([pts[k][0], pts[k][1], pts[k + 1][0], pts[k + 1][1]]);
  for (const [x, z] of pts) { g.box[0] = Math.min(g.box[0], x); g.box[1] = Math.min(g.box[1], z); g.box[2] = Math.max(g.box[2], x); g.box[3] = Math.max(g.box[3], z); }
  ribbon(list, pts, w, y);
}
const edge = (pts) => addPipe('white', pts, WHITE, 0.04, 0.15);
const line = (pts, w = 0.14) => ribbon(WHITE, pts, w);   // 停止線、起點線這類橫跨車道、要開過去的線：不算壓線
const rect = (x0, z0, x1, z1) => [[x0, z0], [x1, z0], [x1, z1], [x0, z1], [x0, z0]];
const inBox = (x, z, r) => x > r[0] && x < r[2] && z > r[1] && z < r[3];

// 車道的兩條邊線：中線往左右各偏半個車道寬。項目的入口、曲線進退對面的空地、換檔區（兩側本來就是壓管）不畫
const CUTS = [
  [EA - 1, PARK.z0 - PARK.slant, EA + 1, PARK.z1 + PARK.slant],
  [EA - 1, ALLEY.z - ALLEY.half - FIL, EA + 1, ALLEY.z + ALLEY.half + FIL], [EA - 1, GARAGE.z0 - FIL_G, EA + 1, GARAGE.z1 + FIL_G],
  [XB2 - H - 1, RAMP.up0 - 0.3, XB2 + H + 1, RAMP.dn1 + 0.3],   // 坡道段的邊線由坡道自己畫（要跟著坡度），車道的邊線在這裡切掉，不然會兩條並排
];
// 左邊線離中線多遠：項目那一段（左偏之後到南端半圓）是 HL2；南端在右彎的弧上漸漸收回一般寬度（在直線上收的話，直線跟右彎接起來會多一個折角）
const ZJ = PIECES.a2[0][1];
// 北端半圓（半徑 11）的內側加寬 1.5 公尺（彎道加寬；12 公尺的車在這麼小的彎內輪差將近 2 公尺），前後 6 公尺漸漸接回
const NW = -0.6;   // 北端彎的內側（左邊）多讓出 1.6 公尺：影片 17:38，左邊是一大片空地、白線是大弧，右邊線近直線沿圍籬（使用者要照影片改）
// 加寬從起點左偏的斜線上就開始，一路慢慢加（斜線的左邊線還是一條直線），接到項目那一段時剛好是 HL2，左邊線只會彎一次
const LW = new Map();
const ease = (t) => t * t * (3 - 2 * t);   // 加寬的漸變用平滑曲線（兩端斜率為零），線性漸變在兩端會有折角、白線看起來在抖
PIECES.diag.forEach((p, k, a) => LW.set(p, H + (HL2 - H) * ease(k / (a.length - 1))));
// 紅綠燈後到坡道：左邊（東邊）線先往外讓出 1.1 公尺（燈前的路很寬，左邊是一大片空地），再慢慢收回到坡道的寬度（影片 15:50、16:08：兩條線往坡道收攏）
PIECES.jogB.forEach((p) => LW.set(p, H));   // 曲線進退到路邊停車之間那條斜線：左邊線維持平順（我加寬 1.1 公尺做出 S 形，使用者說怪，已拿掉）
PIECES.jogR.forEach((p) => LW.set(p, HL2));
// 北端半圓的外圍往內縮（使用者：外圍縮進去一些，車子只能往左移，輪子就更靠近內側線）：右邊（外側）線離中線 H → H − SRN，前後各 40 點漸變
const SRN = 0.25, RW = new Map();
PIECES.north.forEach((p, k, a) => RW.set(p, H - SRN * ease(Math.min(1, (k + 1) / 40, (a.length - k) / 40))));
const SWL = 2.05;   // 南端半圓裡面的左邊（內側）白線離車道中線只有 2 公尺（原本 2.75）：照影片，這裡左後輪很容易壓到線（使用者）
{ const n = Math.ceil(TH * RB / 0.5); PIECES.south.slice(0, n + 1).forEach((p, k) => LW.set(p, HL2 + (H - HL2) * ease(k / n)));
  const rest = PIECES.south.slice(n + 1); rest.forEach((p, k) => LW.set(p, H - (H - SWL) * ease(Math.min(1, (k + 1) / 24, (rest.length - k) / 24)))); }
const leftW = (x, z) => {
  if (Math.abs(x - XA2) < 0.3 && z > ZS - 0.1 && z < ZJ + 0.1) return HL2;
  if (z > ZN - 2) return H + NW * Math.min(ease(clamp((z - ZN + 2) / 8, 0, 1)), x > 33 ? ease(clamp((z - (NZ - 16)) / 16, 0, 1)) : 1);   // 出彎後（東邊那條直線）再慢慢收回一般寬度   // 北端彎的內側加寬，從坡道尾端之後才開始、慢慢加（8 公尺）
  return H;
};
// 切掉的地方：項目入口、換檔區
const isCut = (ex, ez) => {
  const [lx, lz] = toS(ex, ez);
  return (Math.abs(lx - H) < 1 && Math.abs(lz) < S.half + FIL_S) || CUTS.some((c) => inBox(ex, ez, c));   // 曲線進退的入口用它自己的座標
};
// 右邊貼著安全島緣石的那幾段，白邊線不畫（使用者：補了安全島的地方不會有白線，緣石就是邊界）
// 簡單多邊形（點是 [x, z]）切成三角形（耳切法），給安全島內部鋪柏油用
const earClip = (poly) => {
  const P = poly.filter((p, i) => i === 0 || Math.hypot(p[0] - poly[i - 1][0], p[1] - poly[i - 1][1]) > 1e-6);
  const cr = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  if (P.reduce((s, p, i) => { const q = P[(i + 1) % P.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0) < 0) P.reverse();
  const idx = P.map((_, i) => i), out = []; let guard = 0;
  while (idx.length > 3 && guard++ < 20000) {
    let cut = false;
    for (let i = 0; i < idx.length && !cut; i++) {
      const a = P[idx[(i + idx.length - 1) % idx.length]], b = P[idx[i]], c = P[idx[(i + 1) % idx.length]];
      if (cr(a, b, c) <= 1e-9) continue;
      if (idx.some((j) => { const p = P[j]; return p !== a && p !== b && p !== c && cr(a, b, p) >= 0 && cr(b, c, p) >= 0 && cr(c, a, p) >= 0; })) continue;
      out.push([a, b, c]); idx.splice(i, 1); cut = true;
    }
    if (!cut) break;
  }
  if (idx.length === 3) out.push(idx.map((i) => P[i]));
  return out;
};
const ISL_END = GARAGE.z0 - FIL_G - 8;   // 倒車入庫出來右邊的安全島（車道右側緣石）只留到車庫口往南 8 公尺，不再一路接到南端的右彎（使用者：照影片縮短）
const ISL_LZ = -(S.half + FIL_S) + 0.2;   // 車道邊的緣石接到入口圓角緣石，稍微重疊不留縫
// 曲巷與路邊停車之間的車道邊：沒有安全島，是白線（使用者：這段安全島怎麼還在、不就移除變成白線而已）
const NOISL = (ez) => ez > PARK.z1 + 0.3 && ez < PARK.z1 + 4;   // 停車格北邊緊鄰的那一小段是白線、不用安全島；南邊（到曲巷）要有安全島（使用者貼圖：紅線要有、打叉不用）
const islandEdge = (x, ex, ez) => x >= XA2 - 2 && toS(ex, ez)[1] <= ISL_LZ && !isCut(ex, ez) && !NOISL(ez);
// 南端（俯視圖右邊）半圓的內側線：中線偏移出來的線在兩段圓弧交接處與尖端有小折角，所以把內側點用 [1 2 1] 反覆平均（往圓心縮），頭尾漸入；
// 接回東邊車道那一端連同車道前 20 公尺一起平滑，接合處才不會有折角（衛星圖：內側是一條圓順的小弧，跟外側差一個車道寬）
const NOSE = new Map(), NOSE_PTS = [];
{
  const i0 = Math.max(0, CENTER.indexOf(PIECES.north[0]) - 24), n0 = CENTER.length - i0, pts = [...CENTER.slice(i0), ...CENTER.slice(0, 40)], n = pts.length;
  let q = pts.map(([x, z, h], k) => { const ww = H + NW * ease(Math.min(1, k / 24)) * (k < n0 ? 1 : ease(1 - (k - n0) / 40)); return [x + ww * Math.cos(h), z - ww * Math.sin(h)]; });
  const o = q.map((p) => p.slice());
  for (let it = 0; it < 70; it++) q = q.map((p, k) => k === 0 || k === n - 1 ? p : [(q[k - 1][0] + 2 * p[0] + q[k + 1][0]) / 4, (q[k - 1][1] + 2 * p[1] + q[k + 1][1]) / 4]);
  pts.forEach((pt, k) => { const t = ease(Math.min(1, k / 20, (n - 1 - k) / 14)), p = [o[k][0] + (q[k][0] - o[k][0]) * t, o[k][1] + (q[k][1] - o[k][1]) * t]; NOSE.set(pt, p); });
  pts.forEach(([x, z, h], k) => { if (k >= 24 && k < n0 + 6) { const ww = H + NW * ease(Math.min(1, k / 24)) * (k < n0 ? 1 : ease(1 - (k - n0) / 40)) + 0.3; NOSE_PTS.push([x + ww * Math.cos(h), z - ww * Math.sin(h)]); } });
  NOSE.set(CENTER[0], NOSE.get(PIECES.north.at(-1)));   // 兩條線在接點共用同一點，不留縫
}
for (const side of [1, -1]) {
  let run = [], prev = null, prevCut = false;
  const flush = () => { if (run.length > 1 && run.reduce((l, p, i) => l + (i ? Math.hypot(p[0] - run[i - 1][0], p[1] - run[i - 1][1]) : 0), 0) > 1.2) edge(run); run = []; };   // 太短的線頭（切口附近剩下的小白點）不畫
  for (const pt of CENTER) {
    const [x, z, h] = pt, w = side > 0 ? LW.get(pt) ?? leftW(x, z) : RW.get(pt) ?? H, p = side > 0 && NOSE.has(pt) ? NOSE.get(pt) : [x + side * w * Math.cos(h), z - side * w * Math.sin(h)], cut = isCut(...p) || (side < 0 && z >= ISL_END && islandEdge(x, ...p));
    if (prev && cut !== prevCut) {
      // 從畫線到切掉（或反過來）的那一段裡，用二分法找出切口的位置，讓線剛好接到入口轉角的起點
      let a = prev, b = p;
      for (let i = 0; i < 12; i++) { const m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; if (isCut(...m) === prevCut) a = m; else b = m; }
      run.push(b);
      if (cut) flush();
    }
    if (!cut) run.push(p);
    prev = p; prevCut = cut;
  }
  flush();
}

// 行車路線的中線（小地圖用；null 表示斷開）
export const ROUTE = [];
{
  for (let k = 0; k < CENTER.length; k += 3) ROUTE.push(CENTER[k]);
  ROUTE.push(CENTER[0], null);
  const A = (c, r, a0, a1) => arcPts(c, r, a0, a1, 1.5);
  ROUTE.push(...[[0, S.z], [S.x, S.z], ...A(S.c1, S.rc, PI / 2, -PI / 2), ...A(S.c2, S.rc, PI / 2, 1.5 * PI), [S.stopX - 3, S.endZ]].map((p) => W(...p)), null);
  ROUTE.push([XA2, ALLEY.z], [ALLEY.cx, ALLEY.z], null, [ALLEY.cx, ALLEY.n + 3], [ALLEY.cx, ALLEY.s - 3], null);
  ROUTE.push([XA2, GZ], [GARAGE.x1 - 3, GZ], null, [XA2, (PARK.z0 + PARK.z1) / 2 + 4], [PARK.x0 + 2, (PARK.z0 + PARK.z1) / 2]);
}

// 場地配置的主要數字（測試與除錯用）
export const LAYOUT = { LW, NOSE, RW, SOUTH: PIECES.south, TH, RB, lists: { WHITE, YELLOW, BLACK, GREEN, ASPHALT, GREY, DECK }, pipes, CURBSEGS, SFARZ, Z0, D, FINISH, ZN, NZ, ZS, ZJ: PIECES.a2[0][1], JB0, JOG_LEN, LIGHT_Z, PARK, ALLEY, GARAGE, GEAR, BRIDGE, RAMP, RAIL, XWALK, S, XA1, XA2, XB1, XB2, SEND, RL, NR2 };

// ───────── 場地模型 ─────────
const group = new THREE.Group();
group.position.set(OX, 0, OZ);
group.visible = false;
scene.add(group);
const coachRigs = [];   // 場地裡別台大客車（跟玩家同一個模型）
const lightCv = document.createElement('canvas'), lightTex = new THREE.CanvasTexture(lightCv); let lightShown = '';   // 紅綠燈旁邊的秒數
const lampMats = [basic(0x3a0a0a), basic(0x3a2a05), basic(0x04362b)];
{
  // 地面：場地內是柏油，外面是草地
  const ground = (x0, z0, x1, z1, color, y) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(x1 - x0, z1 - z0).rotateX(-PI / 2), lambert(color));
    m.position.set((x0 + x1) / 2, y, (z0 + z1) / 2);
    group.add(m);
  };
  ground(-450, -400, 510, 600, 0x8a857a, -0.06);   // 場地外面是偏灰的泥土／碎石色（使用者）
  ground(BOUND.x0, BOUND.z0, BOUND.x1, BOUND.z1, 0x6f9d5b, 0);   // 路面（車道、各項目）與下面兩塊例外之外，安全島跟白線以外都是草地（使用者）

  // 起點線（終點線）
  line([[XA1 - H, FINISH], [XA1 + H, FINISH]], 0.5);

  // 緣石與線的分工：安全島是草地加黃黑緣石（考照要領說的「黑管」就是這種緣石，壓到要扣分）；黃線畫在緣石內側；白線是車道邊線、停止線與格線；狹橋與坡道另有純黑的長條
  const NODRAW = [];   // 壓線判定用的線，畫面上改用緣石畫
  // 安全島有高度（緣石高 15 公分）：草地在 IH 高度，緣石頂面與立起來的側面都是黃黑相間
  const IH = 0.2, CW = 0.5;   // 緣石：高 20 公分、寬 50 公分的黃黑相間方塊（照片）；草地島跟緣石一樣高
  const ISLFILL = [], ISLSTRIP = [];   // ISLSTRIP：入口圓角的白邊弧跟緣石之間那一條，也鋪柏油（使用者圈的：草地凸出來）   // 各安全島圍起來的範圍：裡面一律鋪柏油（使用者：安全島內只會有柏油）
  // 緣石的斷面：兩側立起來、上面兩邊是圓弧倒角（使用者：安全島外觀本身要圓弧狀，不是轉角變圓）；黃黑相間不變
  const CR = 0.14, profFor = (h) => { const w = CW / 2, p = [[-w, 0]]; for (let i = 0; i <= 4; i++) { const t = Math.PI - (Math.PI / 2) * i / 4; p.push([-w + CR + CR * Math.cos(t), h - CR + CR * Math.sin(t)]); } for (let i = 0; i <= 4; i++) { const t = Math.PI / 2 - (Math.PI / 2) * i / 4; p.push([w - CR + CR * Math.cos(t), h - CR + CR * Math.sin(t)]); } p.push([w, 0]); return p; }, PROF = profFor(IH);
  const curbRaw = (pts) => {
    for (let k = 0; k + 1 < pts.length; k++) {
      const list = k % 2 ? BLACK : YELLOW, [ax, az] = pts[k], [bx, bz] = pts[k + 1], len = Math.hypot(bx - ax, bz - az);
      if (len < 1e-6) continue;
      CURBSEGS.push([ax, az, bx, bz]);
      const nx = -(bz - az) / len, nz = (bx - ax) / len;
      for (let i = 0; i + 1 < PROF.length; i++) {   // 沿著這一段，斷面上相鄰兩點之間一條帶子
        const [o1, h1] = PROF[i], [o2, h2] = PROF[i + 1];
        list.push(ax + nx * o1, h1 + (h1 >= IH - 1e-6 ? 0.005 : 0), az + nz * o1, ax + nx * o2, h2 + (h2 >= IH - 1e-6 ? 0.005 : 0), az + nz * o2, bx + nx * o1, h1 + (h1 >= IH - 1e-6 ? 0.005 : 0), bz + nz * o1,
          ax + nx * o2, h2 + (h2 >= IH - 1e-6 ? 0.005 : 0), az + nz * o2, bx + nx * o2, h2 + (h2 >= IH - 1e-6 ? 0.005 : 0), bz + nz * o2, bx + nx * o1, h1 + (h1 >= IH - 1e-6 ? 0.005 : 0), bz + nz * o1);
      }
      for (const [px, pz] of [[ax, az], [bx, bz]]) for (let i = 1; i + 1 < PROF.length; i++) list.push(px + nx * PROF[0][0], 0, pz + nz * PROF[0][0], px + nx * PROF[i][0], PROF[i][1], pz + nz * PROF[i][0], px + nx * PROF[i + 1][0], PROF[i + 1][1], pz + nz * PROF[i + 1][0]);   // 兩端的封口（斷面多邊形）
    }
  };
  const dense = (pts, step = 1) => {
    const out = [pts[0]];
    for (let k = 0; k + 1 < pts.length; k++) {
      const [ax, az] = pts[k], [bx, bz] = pts[k + 1], n = Math.max(1, Math.round(Math.hypot(bx - ax, bz - az) / step));
      for (let i = 1; i <= n; i++) out.push([ax + (bx - ax) * i / n, az + (bz - az) * i / n]);
    }
    return out;
  };
  // 黑管在車道裡面（輪子壓到要扣分），安全島在更外圍、離黑管 1 公尺：緣石是把黑管的位置往「離車道中線更遠」的方向推出去
  const away = (pts, centers, d) => dense(pts, 0.7).map(([x, z]) => {
    let q = centers[0], m = 1e9;
    for (const c of centers) { const e = (c[0] - x) ** 2 + (c[1] - z) ** 2; if (e < m) { m = e; q = c; } }
    const vx = x - q[0], vz = z - q[1], l = Math.hypot(vx, vz) || 1;
    return [x + vx / l * d, z + vz / l * d];
  });
  // 緣石不可以蓋到車道：離車道中線 3.6 公尺內的點（路口、格子的開口側）不畫、也不當障礙，從那裡斷開
  const alleyRoad = dense([[EA, ALLEY.z], [ALLEY.cx, ALLEY.z], [ALLEY.cx, ALLEY.n + 3.3], [ALLEY.cx, ALLEY.s - 3.3]], 0.5);   // 曲巷的中線也算車道（兩頭縮 3.3 公尺：巷子盡頭的黑管外面要有緣石）（轉彎時車身會掃到路口的角）
  const extraRoads = [];   // 曲線進退的路面中線（跟車道、曲巷一起，這些位置是路面，不畫緣石）
  // 點集合的格子索引：問「某點 r 公尺內有沒有點」，不用每次掃整串（場地一載入就要算，不能慢）
  const gridOf = (get) => {
    let g = null, n = -1;
    return (x, z, r) => {
      const arr = get();
      if (!g || n !== arr.length) { g = new Map(); n = arr.length; for (const p of arr) { const k = Math.floor(p[0] / 4) * 8192 + Math.floor((p[1] + 2000) / 4); (g.get(k) || g.set(k, []).get(k)).push(p); } }
      const R = Math.ceil(r / 4), bx = Math.floor(x / 4), bz = Math.floor((z + 2000) / 4), r2 = r * r;
      for (let i = -R; i <= R; i++) for (let j = -R; j <= R; j++) { const a = g.get((bx + i) * 8192 + bz + j); if (a) for (const p of a) if ((p[0] - x) ** 2 + (p[1] - z) ** 2 < r2) return true; }
      return false;
    };
  };
  const nearC = gridOf(() => CENTER), nearA = gridOf(() => alleyRoad), nearE = gridOf(() => extraRoads);
  const nearLane = ([x, z]) => nearC(x, z, 2.95) || nearA(x, z, 3.8) || nearE(x, z, 3.0);   // 緣石緊貼黑管：曲巷中線 3.8 公尺內、曲線進退中線 3.0 公尺內才算路面
  const ISL = [];   // 草地要跟著鋪滿的緣石點（只有 track = true 的那幾道；路面那一側的草地由下面的格子填滿）
  const curb = (pts, track = false) => { let run = []; const done = () => { if (run.length > 1) { curbRaw(run); if (track) ISL.push(...run); } run = []; }; for (const p of pts) { if (nearLane(p)) done(); else run.push(p); } done(); };
  // curbPts：緣石只畫在直線與彎道本體，路口那一圈圓角（只有黑管與車道邊線）不畫
  // 黑管：高 10 公分、寬 16 公分的小管子，輪子壓得過去、壓到才扣分（不是實心的）；yf 是坡道上的地面高度
  const TUBE_H = 0.1, TUBE_W = 0.16;
  const tube = (pts, yf = () => 0) => {
    for (let k = 0; k + 1 < pts.length; k++) {
      const [ax, az] = pts[k], [bx, bz] = pts[k + 1], len = Math.hypot(bx - ax, bz - az);
      if (len < 1e-6) continue;
      const nx = -(bz - az) / len * TUBE_W / 2, nz = (bx - ax) / len * TUBE_W / 2, ya = yf(ax, az), yb = yf(bx, bz);
      for (const sg of [1, -1]) BLACK.push(ax + sg * nx, ya, az + sg * nz, ax + sg * nx, ya + TUBE_H, az + sg * nz, bx + sg * nx, yb + TUBE_H, bz + sg * nz, ax + sg * nx, ya, az + sg * nz, bx + sg * nx, yb + TUBE_H, bz + sg * nz, bx + sg * nx, yb, bz + sg * nz);   // 兩側
      BLACK.push(ax + nx, ya + TUBE_H, az + nz, bx + nx, yb + TUBE_H, bz + nz, bx - nx, yb + TUBE_H, bz - nz, ax + nx, ya + TUBE_H, az + nz, bx - nx, yb + TUBE_H, bz - nz, ax - nx, ya + TUBE_H, az - nz);   // 頂面
      for (const [px, pz, py] of [[ax, az, ya], [bx, bz, yb]]) BLACK.push(px + nx, py, pz + nz, px + nx, py + TUBE_H, pz + nz, px - nx, py + TUBE_H, pz - nz, px + nx, py, pz + nz, px - nx, py + TUBE_H, pz - nz, px - nx, py, pz - nz);   // 兩端封口
    }
  };
  // 緣石外面是一圈草地帶（寬 5 公尺，跟緣石一樣高）；靠近車道的地方不鋪
  const noGreen = [[PARK.x0 - 0.8, PARK.z0 - PARK.slant - 0.8, PARK.x1 + 0.8, PARK.z1 + PARK.slant + 0.8], [GARAGE.x0 - 0.8, GARAGE.z0 - 0.8, GARAGE.x1 + 0.8, GARAGE.z1 + 0.8], [XB2 - RAMP.half - 1, RAMP.up0 - 1, XB2 + RAMP.half + 1, RAMP.dn1 + 1], [XB1 - 3, BRIDGE.z0 - 1, XB1 + 3, BRIDGE.z1 + 1]];
  const onRoad = (p) => noGreen.some((r) => p[0] > r[0] && p[0] < r[2] && p[1] > r[1] && p[1] < r[3]) || nearC(p[0], p[1], 3.5) || nearA(p[0], p[1], 4.2) || nearE(p[0], p[1], 3.3);   // 草地不可以蓋到路面
  // 草地：從緣石（c1）往外鋪到 c2；轉角處外推方向會轉向，用扇形補滿，不留空洞；碰到路面（或別的項目）就在那裡切齊
  const belt = (c1, c2) => {
    const ray = (k, t) => {
      const p1 = [c1[k][0] + (c1[k + 1][0] - c1[k][0]) * t, c1[k][1] + (c1[k + 1][1] - c1[k][1]) * t];
      const v0 = [c2[k][0] - c1[k][0], c2[k][1] - c1[k][1]], v1 = [c2[k + 1][0] - c1[k + 1][0], c2[k + 1][1] - c1[k + 1][1]];
      const l0 = Math.hypot(...v0), l1 = Math.hypot(...v1), a0 = Math.atan2(v0[1], v0[0]), da = ((Math.atan2(v1[1], v1[0]) - a0 + 3 * PI) % (2 * PI)) - PI;
      const a = a0 + da * t, len = l0 + (l1 - l0) * t, dx = Math.cos(a), dz = Math.sin(a);
      let L = 0;
      while (L < len) { const n = Math.min(len, L + 0.5); if (onRoad([p1[0] + dx * n, p1[1] + dz * n])) break; L = n; }
      return [p1, [p1[0] + dx * L, p1[1] + dz * L]];
    };
    for (let k = 0; k + 1 < c1.length; k++) {
      if (nearLane(c1[k]) || nearLane(c1[k + 1]) || onRoad(c1[k]) || onRoad(c1[k + 1])) continue;
      const a0 = Math.atan2(c2[k][1] - c1[k][1], c2[k][0] - c1[k][0]), a1 = Math.atan2(c2[k + 1][1] - c1[k + 1][1], c2[k + 1][0] - c1[k + 1][0]), m = Math.max(1, Math.ceil(Math.abs(((a1 - a0 + 3 * PI) % (2 * PI)) - PI) / 0.15));
      let prev = ray(k, 0);
      for (let q = 1; q <= m; q++) {
        const cur = ray(k, q / m);
        GREEN.push(prev[0][0], IH, prev[0][1], cur[0][0], IH, cur[0][1], cur[1][0], IH, cur[1][1], prev[0][0], IH, prev[0][1], cur[1][0], IH, cur[1][1], prev[1][0], IH, prev[1][1]);
        prev = cur;
      }
    }
  };

  const GAP = 0.85;   // 黑管中心到緣石中心的距離：黃線邊緣與緣石之間留約 0.4 公尺的柏油縫（照片）
  // 外圈草地：照片裡曲線進退外面整片都是島，往外鋪到 wmax 公尺；碰到車道（或曲線進退自己的另一段路）就縮短
  const awayTo = (pts, centers, d, wmax) => dense(pts, 0.7).map(([x, z]) => {
    let q = centers[0], m = 1e9;
    for (const c of centers) { const e = (c[0] - x) ** 2 + (c[1] - z) ** 2; if (e < m) { m = e; q = c; } }
    const vx = x - q[0], vz = z - q[1], l = Math.hypot(vx, vz) || 1;
    let w = wmax;
    for (; w > 5; w -= 0.5) { const px = x + vx / l * (d + w), pz = z + vz / l * (d + w); if (!(CENTER.some((p) => (p[0] - px) ** 2 + (p[1] - pz) ** 2 < 4.8 * 4.8) || alleyRoad.some((p) => (p[0] - px) ** 2 + (p[1] - pz) ** 2 < 5 * 5) || extraRoads.some((p) => (p[0] - px) ** 2 + (p[1] - pz) ** 2 < 4.2 * 4.2))) break; }
    return [x + vx / l * (d + w), z + vz / l * (d + w)];
  });
  // 兩頭的圓角段：外推距離從 0.45（緣石貼著車道邊線，跟白線接起來）漸漸變成 d；nS、nE 是頭尾圓角段的長度（公尺）
  const awayB = (pts, centers, d, nS, nE) => {
    const dn = dense(pts, 0.7), tot = dn.length;
    return dn.map(([x, z], i) => {
      const kS = nS ? clamp(i * 0.7 / nS, 0, 1) : 1, kE = nE ? clamp((tot - 1 - i) * 0.7 / nE, 0, 1) : 1, k = Math.min(kS, kE);
      return away([[x, z], [x, z]], centers, 0.3 + (d - 0.3) * k * k * (3 - 2 * k))[0];
    });
  };
  // 一般的安全島邊：緣石＋往外鋪滿草地（照片裡島都是整片的）
  const islandSide = (pts, centers, d = GAP) => { const cc = dense(centers, 0.5); curb(away(pts, cc, d)); };
  const kerb = (id, pts, centers, d = GAP, curbPts = pts, bw = 9, nS = 0, nE = 0) => { const cc = dense(centers, 0.5), inner = away(pts, cc, id === 's' ? -0.12 : -0.25); /* 曲線進退的路面窄，黑管內縮少一點 */ addPipe(id, inner, NODRAW, 0.06, TUBE_W); ribbon(YELLOW, pts, 0.34, 0.035); tube(inner); curb(awayB(curbPts, cc, d, nS, nE)); };
  // 入口圓角（白線之前）：只有安全島。緣石沿著圓角外側（朝圓心的方向）推出去，起點貼著車道的白邊線（0.45 公尺）、到入口白線處是 GAP，這樣緣石跟白線才接得起來
  const filletIsland = (arc, c) => {
    const off = (extra) => arc.map((p, k) => { const dx = c[0] - p[0], dz = c[1] - p[1], l = Math.hypot(dx, dz), t = k / (arc.length - 1), dd = 0.3 + (GAP - 0.3) * t * t * (3 - 2 * t) + extra; return W(p[0] + dx / l * dd, p[1] + dz / l * dd); });
    curb(off(0));
    ISLSTRIP.push([arc.map((p) => W(...p)), off(0)]);
  };
  // 1. 曲線進退：兩側都是壓管，入口的兩個轉角跟車道的邊線接在一起。進口直線 16.5 公尺，接左彎半圓、右彎半圓，出口後 14 公尺的停車區（盡頭也有壓管）
  const s = S;
  const sw = (pts) => pts.map((p) => W(...p));
  const sCenter = sw([[s.x0, s.z], [s.x, s.z], ...arcPts(s.c1, s.rc, PI / 2, -PI / 2), ...arcPts(s.c2, s.rc, PI / 2, 1.5 * PI), [s.stopX, s.endZ]]);
  extraRoads.push(...dense(sCenter.slice(0, -1).concat([W(s.stopX - 2.6, s.endZ)]), 0.5));   // 出口那頭縮 2.6 公尺：盡頭的黑管外面要有緣石
  extraRoads.push(...dense(sCenter.slice(0, -1).concat([W(s.stopX - 2.6, s.endZ)]), 0.5));   // 出口那頭縮 2.6 公尺：盡頭的黑管外面要有緣石
  { const fa = arcPts([H + FIL_S, s.z + s.half + FIL_S], FIL_S, PI, 1.5 * PI), rest = [[s.x, s.z + s.half], ...arcPts(s.c1, s.r1, PI / 2, -PI / 2), ...arcPts(s.c2, s.r2, PI / 2, 1.5 * PI), [s.stopX, s.endZ + s.half], [s.stopX, s.endZ - s.half]];
    kerb('s', sw([fa.at(-1), ...rest.slice(0, -1)]), sCenter, GAP, sw([fa.at(-1), ...rest.slice(0, -1)]), 11);
    filletIsland(fa, [H + FIL_S, s.z + s.half + FIL_S]); }
  { const fb = arcPts([H + FIL_S, s.z - s.half - FIL_S], FIL_S, PI, PI / 2), rest = [[s.x, s.z - s.half], ...arcPts(s.c1, s.r2, PI / 2, -PI / 2), ...arcPts(s.c2, s.r1, PI / 2, 1.5 * PI), [s.stopX, s.endZ - s.half]];
    kerb('s', sw([fb.at(-1), ...rest]), sCenter, GAP, sw([fb.at(-1), ...rest]), 11);
    filletIsland(fb, [H + FIL_S, s.z - s.half - FIL_S]); }
  // 兩個彎的內側是草地安全島（內半徑那一側的半圓）
  for (const [c, a0, a1] of [[s.c1, PI / 2, -PI / 2], [s.c2, PI / 2, 1.5 * PI]]) {
    const poly = sw(arcPts(c, s.r2 - 0.5, a0, a1, 0.8)), [cx, cz] = W(...c);   // 從圓心扇形填滿
    
  }
  // 兩端的白線都有黑管（使用者：曲線進退/8）：入口那條橫線與出口盡頭那條橫線，白色油漆條（寬 34 公分）加黑管，畫法跟黃線配黑管一樣只是改成白色。入口那條是一定要開過去的，黑管只畫不計分；盡頭那條壓到扣分
  line(sw([[s.x0, s.z - s.half], [s.x0, s.z + s.half]]), 0.34);
  tube(sw([[s.x0, s.z - s.half], [s.x0, s.z + s.half]]));
  { const cap = sw([[s.stopX, s.endZ + s.half], [s.stopX, s.endZ - s.half]]); ribbon(WHITE, cap, 0.34, 0.035); tube(cap); }   // 盡頭這條線後面還塞得下一台大客車（至少後輪要能開過去），所以只畫、不計分
  // 出口盡頭：先是白線＋黑管，後面隔 9 公尺才用緣石圍起來（使用者：白線跟圍起來的地方塞得下一台大客車、至少後輪過得去；車身 9.2 公尺），兩側的緣石一路接到這道收邊
  // 盡頭整圈都是安全島的緣石（使用者：看錯了，都是安全島，不是石墩）：兩側一路接到最後面，最後面再封起來；白線後面留 9 公尺（使用者：後輪過白線再多一些距離就好，11 公尺太長）
  curb(dense(sw([[s.stopX, s.endZ + s.half + GAP], [s.stopX + 9, s.endZ + s.half + GAP], [s.stopX + 9, s.endZ - s.half - GAP], [s.stopX, s.endZ - s.half - GAP]]), 1));
  // 2. 路邊停車格：靠車道那一邊是開口，其餘三邊是壓管，兩端接上車道的邊線
  { const xs = PARK.x0; const pts = [[xs, PARK.z0 - PARK.slant], [PARK.x1, PARK.z0], [PARK.x1, PARK.z1], [xs, PARK.z1 + PARK.slant]]; const inn = [[xs, PARK.z0 + 0.25], [PARK.x1 - 0.25, PARK.z0 + 0.25], [PARK.x1 - 0.25, PARK.z1 - 0.25], [xs, PARK.z1 - 0.25]]; addPipe('park', inn, NODRAW, 0.06, TUBE_W); ribbon(YELLOW, pts, 0.34, 0.035); tube(inn); }   // 黑管貼在黃線的內側   // 外框是黃線＋黑管（照片）；口這一端的端點接到口上的白線（xs），又不凸出安全島緣石
  // 停車格後面（北端）只有一條橫線：黃線加黑管（外框那條）。原本的「白橫線加黑管」就是改成這條黃線加黑管（使用者說的），格子裡不再另外畫白橫線
  {
    // 照片 路邊停車/4、6：停車格後面的緣石是一條比格子長很多的直線（離黃線約 2.5 公尺），前面（南端）離黃線近、後面（北端）離得遠，兩頭斜切後轉回路邊（使用者：前面有點距離、後面很遠）
    const gb = 0.85, za = PARK.z0 - GAP, zb = PARK.z1 + 4, ex = EA + 0.3;   // 長方形格子；安全島都是直角（使用者）。車頭那一端離黃線跟曲線進退一樣近（GAP），車尾那一端離 4 公尺（跟倒車入庫末端一樣遠）
    curb(dense([[ex, za], [PARK.x1 + gb, za], [PARK.x1 + gb, zb], [ex, zb]], 1)); ISLFILL.push([[ex, za], [PARK.x1 + gb, za], [PARK.x1 + gb, zb], [ex, zb]]);
  }
  line([[PARK.x0, PARK.z0 - PARK.slant], [PARK.x0, PARK.z1 + PARK.slant]], 0.16);
  // 3. 曲巷（T 字）：直巷的兩個轉角接上車道的邊線
  const a = ALLEY, ax = a.cx - a.half, CH = 2.2;   // CH：緣石轉角斜切的長度
  {
    // 曲巷：黃線配黑管畫整個 T 字；外面的緣石自己算外框（沿 T 字往外 D 公尺，凹進去的轉角用圓弧接順，盡頭的角斜切），兩頭接入口圓角的緣石
    const D = GAP, R = 2, arcS = arcPts([EA + FIL, a.z + a.half + FIL], FIL, PI, 1.5 * PI), arcN = arcPts([EA + FIL, a.z - a.half - FIL], FIL, PI / 2, PI), cen = [[EA, a.z], [a.cx, a.z], [a.cx, a.n], [a.cx, a.s]];
    const rc = (p0, c, p1, r) => { const l0 = Math.hypot(c[0] - p0[0], c[1] - p0[1]), l1 = Math.hypot(p1[0] - c[0], p1[1] - c[1]), t = Math.min(r, l0 / 2, l1 / 2), A = [c[0] + (p0[0] - c[0]) * t / l0, c[1] + (p0[1] - c[1]) * t / l0], B = [c[0] + (p1[0] - c[0]) * t / l1, c[1] + (p1[1] - c[1]) * t / l1], o = []; for (let k = 0; k <= 8; k++) { const u = k / 8; o.push([(1 - u) * (1 - u) * A[0] + 2 * u * (1 - u) * c[0] + u * u * B[0], (1 - u) * (1 - u) * A[1] + 2 * u * (1 - u) * c[1] + u * u * B[1]]); } return o; };
    const T0 = [ax, a.z + a.half], T1 = [ax, a.s], T2 = [a.cx + a.half, a.s], T3 = [a.cx + a.half, a.n], T4 = [ax, a.n], T5 = [ax, a.z - a.half], RT = 2.5;
    const M0 = [EA + FIL, a.z + a.half], M1 = [EA + FIL, a.z - a.half];   // 黃線與黑管只在巷子裡面：到入口的直線處就用直線收尾（使用者：最後是直線、在曲巷裡面）；入口的弧是車道白線
    kerb('alley', [M0, ...rc(M0, T0, T1, 4), T1, T2, T3, T4, ...rc(T4, T5, M1, 4), M1], cen, D, [M0], 5, 0, 0);
    // 入口的弧沒有白線，只有外面的安全島緣石（使用者）
    // 外面的緣石跟黑管等距（D 公尺，跟曲線進退那邊一樣對齊）：入口圓角是同圓心、半徑小 D 的圓弧，T 字上面的轉角都是直角（使用者），下面的入口是圓弧；用 curbRaw 畫，不然靠近路面的點會被 curb() 濾掉、緣石就斷了；
    // 圓弧起點往車道邊直直封口
    {
      const DE = 2.2, xw = ax - D, xe = a.cx + a.half + D, zs = a.s + DE, zn = a.n - DE, CHI = D * 0.586, zsS = a.z + a.half + D, zsN = a.z - a.half - D, FR = FIL - D;
      const tarc = (c, a0, a1, d0, d1) => { const o = []; for (let k = 0; k <= 16; k++) { const t = k / 16, e = t * t * (3 - 2 * t), r = FIL - (d0 + (d1 - d0) * e), an = a0 + (a1 - a0) * t; o.push([c[0] + r * Math.cos(an), c[1] + r * Math.sin(an)]); } return o; };   // 圓弧外面的緣石：貼著車道邊緣石的那頭離 0.3 公尺，慢慢拉到離黑管 D（跟曲線進退入口的做法一樣），接縫才順
      const cS = [EA + FIL, a.z + a.half + FIL], cN = [EA + FIL, a.z - a.half - FIL];
      { const pl = dense([...tarc(cS, PI, 1.5 * PI, 0.3, D), ...rc([EA + FIL, zsS], [xw, zsS], [xw, zs], 4 - D), [xw, zs], [xe, zs], [xe, zn], [xw, zn], ...rc([xw, zn], [xw, zsN], [EA + FIL, zsN], 4 - D), ...tarc(cN, PI / 2, PI, D, 0.3)], 1); curbRaw(pl); ISLFILL.push(pl); }
    }
  }
  // 4. 車庫：開口朝西，兩邊接上車道的邊線
  const g = GARAGE;
  // 外框（兩側與尾端）是黃線＋黑管；入口兩個轉角是圓弧（照片 倒車入庫：黑管與安全島在入口是弧形的，像曲線進退、曲巷的入口），緣石離黑管 2 公尺
  // 倒車入庫的黃線與黑管：裡面是直線，口子這一頭往外開一小段弧（不是開到車道邊），最外面的兩個端點之間用白線封起來（使用者：車頭白線位置連接黑管、像封起來）
  const gq = (sg) => { const o = [], zE = sg > 0 ? g.z1 : g.z0, zO = zE + sg * 0.45; for (let k = 0; k <= 8; k++) { const t = k / 8, x = (1 - t) * (1 - t) * (g.x0 + 0.9) + 2 * t * (1 - t) * (g.x0 + 1.7) + t * t * (g.x0 + 3.2), z = (1 - t) * (1 - t) * zO + 2 * t * (1 - t) * zE + t * t * zE; o.push([x, z]); } return o; };
  // 判定壓管只算直的那一段（口子那一小段往外開的弧只是畫出來的樣子，不計分：弧尖端在倒車的輪子掃過的範圍裡）
  kerb('garage', [gq(1).at(-1), [g.x1, g.z1], [g.x1, g.z0], gq(-1)[gq(-1).length - 1]], [[EA, GZ], [g.x1, GZ]], 0.9, [[g.x1, g.z1]], 5, 0, 0);
  for (const sg of [1, -1]) { const fp = gq(sg), cc = dense([[EA, GZ], [g.x1, GZ]], 0.5); ribbon(YELLOW, fp, 0.34, 0.035); tube(away(fp, cc, -0.25)); }
  line([[g.x0 + 0.9, g.z0 - 0.45], [g.x0 + 0.9, g.z1 + 0.45]], 0.16);
  {
    // 倒車入庫的安全島：兩側離黃線 GAP（跟曲線進退一樣），尾端離 4 公尺（使用者：停車末端跟安全島有很大距離，照片 倒車入庫/5），入口圓弧同圓心、半徑小一點，尾端轉角斜切
    const ds = GAP, de = 4, cS = [EA + FIL_G, g.z1 + FIL_G], cN = [EA + FIL_G, g.z0 - FIL_G], xe = g.x1 + de, zs = g.z1 + ds, zn = g.z0 - ds;
    const tg = (c, a0, a1, d0, d1) => { const o = []; for (let k = 0; k <= 16; k++) { const t = k / 16, e = t * t * (3 - 2 * t), r = FIL_G - (d0 + (d1 - d0) * e), an = a0 + (a1 - a0) * t; o.push([c[0] + r * Math.cos(an), c[1] + r * Math.sin(an)]); } return o; };   // 入口圓弧外的緣石：貼車道邊那頭離 0.3，慢慢拉到離黃線 ds，跟車道邊緣石接順
    { const pl = dense([...tg(cS, PI, 1.5 * PI, 0.3, ds), [xe, zs], [xe, zn], ...tg(cN, PI / 2, PI, ds, 0.3)], 1); curbRaw(pl); ISLFILL.push(pl); }   // 尾端轉角直角（使用者）
  }
  // 項目車道右邊、各項目的開口之間，白邊線外面貼著一道安全島緣石（使用者：框起來的那些地方是安全島，不是只有白線；照片 路邊停車/1、2 白線外面就是黃黑緣石）
  {
    const dd = H + 0.3, lzS = ISL_LZ;   // 緣石內側貼著原本白線的位置
    let run = [];
    const flush = () => { if (run.length > 1) curb(dense(run, 1)); run = []; };
    for (const [x, z, h] of CENTER) {
      if (x < XA2 - 2 || z < ISL_END) { flush(); continue; }
      const ex = x - H * Math.cos(h), ez = z + H * Math.sin(h);
      if (isCut(ex, ez) || toS(ex, ez)[1] > lzS || NOISL(ez) || (ez > PARK.z0 - GAP && ez < PARK.z0 + 0.01)) { flush(); continue; }   // 路邊停車南邊的車道邊緣石停在停車格的安全島緣石（離停車格 GAP）那裡，不要多出一塊（使用者打叉）
      run.push([x - dd * Math.cos(h), z + dd * Math.sin(h)]);
    }
    flush();
  }
  // 補縫（使用者：不同關卡的安全島接合處一直看到斷掉）：各段緣石是分開算的，接頭常常差 0.2～0.5 公尺。把只有一頭有接的端點（懸空端）接到旁邊最近的緣石上，離得不到 0.7 公尺的才接（坡道兩側的緣石是獨立的，離得遠，不會被接）
  {
    const key = (x, z) => Math.round(x * 20) + ',' + Math.round(z * 20), deg = new Map();
    CURBSEGS.forEach(([ax, az, bx, bz], i) => { for (const [x, z] of [[ax, az], [bx, bz]]) { const k = key(x, z); if (!deg.has(k)) deg.set(k, { x, z, n: 0, i }); deg.get(k).n++; } });
    const dseg = (x, z, [ax, az, bx, bz]) => { const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz || 1e-9, t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2)); return [ax + t * dx, az + t * dz]; };
    const fixes = [];
    for (const e of deg.values()) {
      if (e.n !== 1) continue;
      let best = 0.7, np = null;
      CURBSEGS.forEach((sg, i) => { if (i === e.i) return; const p = dseg(e.x, e.z, sg), d = Math.hypot(p[0] - e.x, p[1] - e.z); if (d < best) { best = d; np = p; } });
      if (np && best > 0.02) fixes.push([[e.x, e.z], np]);
    }
    for (const f of fixes) curbRaw(f);
  }
  // 兩條車道貼在一起的那一段：中間只有窄窄的白色槽化線（斜條紋）
  for (let z = Math.max(ZS, SEND[1]) + 6; z < Math.min(PIECES.a2[0][1], JB0) - 3; z += 2.6) {   // 斜條的兩頭切齊兩邊的白線（平行四邊形，兩端是跟車道平行的直邊）：不凸出白線外、也不留縫（使用者）
    const ax = XB1 + H, bx = XA2 - HL2, len = Math.hypot(bx - ax, 2.2), t = 0.3 * len / (bx - ax) / 2, y = 0.04, za = z + 2.2, zb = z;
    WHITE.push(ax, y, za - t, ax, y, za + t, bx, y, zb + t, ax, y, za - t, bx, y, zb + t, bx, y, zb - t);
  }
  // 7. 換檔穩定測試：兩側就是一般的白色車道邊線（壓到扣分），起點與終點各一條白線
  for (const z of [GEAR.z0, GEAR.z1]) line([[XB1 - H, z], [XB1 + H, z]], 0.3);
  // 8. 狹橋：淺色橋面，四條黑管夾出左右兩條輪道
  fill(ASPHALT, XB1 - 2, BRIDGE.z0, XB1 + 2, BRIDGE.z1, 0.015);   // 狹橋路面也是柏油（使用者：照片都是柏油路，不是灰色）
  for (const sg of [-1, 1]) for (const d of TRACK) { const pts = [[XB1 + sg * d, BRIDGE.z0], [XB1 + sg * d, BRIDGE.z1]]; addPipe('bridge', pts, NODRAW, 0.06, TUBE_W); ribbon(YELLOW, pts, 0.34, 0.035); tube(pts); }
  // 9. 紅綠燈：停止線
  line([LPt(-H, 0), LPt(H, 0)], 0.4);
  { const q = PIECES.jogB[PIECES.jogB.indexOf(LP) + 3], hq = q[2], fx = Math.sin(hq) * 0.8, fz = Math.cos(hq) * 0.8;   // 4 條一樣大的白條，朝向跟那一段車道的白線一樣（使用者：要跟白線平行）：用停止線後 1.5 公尺那一點的車道方向
    for (let k = 0; k < 4; k++) { const u = -(H - 0.6) + k * 2 * (H - 0.6) / 3, cx = q[0] + u * Math.cos(hq), cz = q[1] - u * Math.sin(hq); ribbon(WHITE, [[cx - fx, cz - fz], [cx + fx, cz + fz]], 0.5, 0.04); } }
  // 10. 坡道：同樣四條黑管夾出左右兩條輪道；上坡段有兩條白線，前輪要停在兩條線之間
  const r = RAMP, yOf = (x, z) => groundY(XB2, z) + 0.06;
  for (const sg of [-1, 1]) for (const d of TRACK) { const pts = [[XB2 + sg * d, r.up1 - 6.5], [XB2 + sg * d, r.up1]];   // 黃線配黑管只有上坡接近坡頂那一小段：從比下面那條停車線再低一點開始，到坡頂橫線為止（照片 上坡起步/4）
    addPipe('ramp', pts, NODRAW, yOf, TUBE_W); ribbon(YELLOW, pts, 0.34, (x, z) => groundY(XB2, z) + 0.035); tube(pts, (x, z) => groundY(XB2, z)); }
  // 坡道兩側：白色邊線（離牆約 0.9 公尺，照片裡線與緣石牆之間有一小段路面），外面是實心的黃黑緣石牆（高 55 公分，照片裡左邊那面又高又厚、右邊矮一點），碰到算撞到
  for (const sg of [-1, 1]) {
    ribbon(WHITE, [[XB2 + sg * H, r.up0 - 0.3], [XB2 + sg * H, r.up0], [XB2 + sg * H, r.up1], [XB2 + sg * H, r.top1], [XB2 + sg * H, r.dn1], [XB2 + sg * H, r.dn1 + 0.3]], 0.15, (x, z) => groundY(XB2, z) + 0.04);
    const WH = 0.55, xi = XB2 + sg * r.half, xc = XB2 + sg * (r.half + 0.25), RP = profFor(WH);
    for (let z = r.up0, k = 0; z < r.dn1 - 1e-6; z += 1.2, k++) {
      const z2 = Math.min(z + 1.2, r.dn1), ya = groundY(XB2, z), yb = groundY(XB2, z2), list = k % 2 ? BLACK : YELLOW;
      for (let i = 0; i + 1 < RP.length; i++) {   // 斷面（兩側立起來、上面兩邊圓弧倒角，使用者：安全島要圓弧）沿著這一小段的帶子
        const [o1, h1] = RP[i], [o2, h2] = RP[i + 1];
        list.push(xc + o1, ya + h1, z, xc + o2, ya + h2, z, xc + o2, yb + h2, z2, xc + o1, ya + h1, z, xc + o2, yb + h2, z2, xc + o1, yb + h1, z2);
      }
    }
    for (const [zc, list] of [[r.up0, YELLOW], [r.dn1, (Math.ceil((r.dn1 - r.up0) / 1.2) - 1) % 2 ? BLACK : YELLOW]]) { const yc = groundY(XB2, zc); for (let i = 1; i + 1 < RP.length; i++) list.push(xc + RP[0][0], yc, zc, xc + RP[i][0], yc + RP[i][1], zc, xc + RP[i + 1][0], yc + RP[i + 1][1], zc); }   // 兩端的封口（斷面多邊形）
    CURBSEGS.push([xi, r.up0, xi, r.dn1]);
  }
  for (const z of [r.stop0, r.stop1]) ribbon(WHITE, [[XB2 - H, z], [XB2 + H, z]], 0.3, groundY(XB2, z) + 0.04);   // 前輪要停在這兩條粗線之間
  // 坡頂邊緣還有一條橫跨整條路的白線（使用者提醒：最上面還有一條）
  ribbon(WHITE, [[XB2 - H, r.up1], [XB2 + H, r.up1]], 0.3, groundY(XB2, r.up1) + 0.04);
  // 上坡的橫向白線只有三條（使用者：最上端一條、前輪停的兩條）：坡頂邊緣、stop0、stop1
  {
    const P = [], PS = [], top = (r.up1 - r.up0) * r.grade, x0 = XB2 - r.half, x1 = XB2 + r.half;
    const quad = (p1, p2, p3, p4, L = P) => L.push(...p1, ...p2, ...p3, ...p1, ...p3, ...p4);
    const prof = [[r.up0, 0], [r.up1, top], [r.top1, top], [r.dn1, 0]];
    for (let k = 0; k < 3; k++) {
      const [za, ya] = prof[k], [zb, yb] = prof[k + 1];
      quad([x0, ya, za], [x1, ya, za], [x1, yb, zb], [x0, yb, zb]);
      for (const x of [x0, x1]) quad([x, 0, za], [x, ya, za], [x, yb, zb], [x, 0, zb], PS);   // 側面（從側邊看是水泥色，跟上面的柏油不同色）
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(P), 3));
    geo.computeVertexNormals();
    group.add(new THREE.Mesh(geo, basic(0x3b3e44, { side: THREE.DoubleSide })));
    const gs = new THREE.BufferGeometry();
    gs.setAttribute('position', new THREE.BufferAttribute(new Float32Array(PS), 3));
    gs.computeVertexNormals();
    group.add(new THREE.Mesh(gs, lambert(0xb4ae9d, { side: THREE.DoubleSide })));
  }
  // 12. 鐵路平交道：停止線、黑管、黃條（照片裡路面上沒有鐵軌與枕木，只有旁邊的警示燈與柵欄，所以不畫）
  line([[XA1 - H, RAIL.stop], [XA1 + H, RAIL.stop]], 0.4);
  tube([[XA1 - H + 0.1, RAIL.stop], [XA1 + H - 0.1, RAIL.stop]]);   // 停止線上的黑管（照片 行人穿越道／鐵路平交道：停止線的位置有一條黑管橫跨車道）；停妥後要開過去，所以只畫、不計分
  // 平交道的地上標示（照片 鐵路平交道/2）：停止線之後、鐵軌之前，一排橫跨車道的黃色長條（約 8 條，每條寬 0.45、順著行車方向 1.8 公尺）
  for (let x = XA1 - H + 0.45; x < XA1 + H - 0.5; x += 0.65) fill(YELLOW, x, RAIL.stop - 4.6, x + 0.45, RAIL.stop - 2.8, 0.04);
  // 13. 行人穿越道：停止線與斑馬線
  line([[XA1 - H, XWALK.stop], [XA1 + H, XWALK.stop]], 0.4);
  tube([[XA1 - H + 0.1, XWALK.stop], [XA1 + H - 0.1, XWALK.stop]]);   // 停的位置那一條
  tube([[XA1 - H + 0.1, XWALK.stop + 15], [XA1 + H - 0.1, XWALK.stop + 15]]);   // 進去那一條（碰到會觸發鈴響，使用者說的；離停的位置有一段距離），只畫、不計分
  // 行人穿越道（照片 行人穿越道/2 放大看、影片 18:40）：前後兩條細框線是水平的（橫過車道，使用者：上下是水平的），裡面的粗白條斜（約 24 度），粗條只畫在兩條框線之間，像斜紋
  {
    const zf1 = XWALK.z1 + 0.4, zf2 = zf1 + 1.8, mf = 0, mb = 0.22, dm = mb - mf, hx = H;   // 左右延伸到白線中心（跟白線同色，疊在一起，不留灰縫）
    for (const zf of [zf1, zf2]) ribbon(WHITE, [[XA1 - H, zf - mf * H], [XA1 + H, zf + mf * H]], 0.15, 0.04);   // 框線跟停止線一樣粗（使用者：框線要跟起點線平行，原本太細，縮小看會變成只剩歪的白條）
    // 斜條用多邊形切齊：左右兩端跟車道白線平行、前後兩端貼著框線（使用者：要跟其它白線水平，不要歪的端面）
    const clip = (poly, axis, val, keepGreater) => {
      const out = [];
      for (let i = 0; i < poly.length; i++) {
        const p = poly[i], q = poly[(i + 1) % poly.length], ip = keepGreater ? p[axis] >= val : p[axis] <= val, iq = keepGreater ? q[axis] >= val : q[axis] <= val;
        if (ip) out.push(p);
        if (ip !== iq) { const t = (val - p[axis]) / (q[axis] - p[axis]); out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]); }
      }
      return out;
    };
    const tz = 0.4 / Math.cos(Math.atan(mb));
    for (const u1 of [-9.5, -6.2, -2.9, 0.4]) {   // 4 條（照片 行人穿越道/2 放大看是 4 條粗白條）
      const zb = zf1 - u1 * dm, L = 12;
      let poly = [[-L, zb - mb * L - tz / 2], [L, zb + mb * L - tz / 2], [L, zb + mb * L + tz / 2], [-L, zb - mb * L + tz / 2]];
      poly = clip(poly, 0, -hx, true); if (poly.length) poly = clip(poly, 0, hx, false);
      if (poly.length) poly = clip(poly, 1, zf1, true);
      if (poly.length) poly = clip(poly, 1, zf2, false);
      if (poly.length < 3 || Math.max(...poly.map((p) => p[0])) - Math.min(...poly.map((p) => p[0])) < 0.3) continue;
      for (let k = 1; k + 1 < poly.length; k++) for (const p of [poly[0], poly[k], poly[k + 1]]) WHITE.push(XA1 + p[0], 0.04, p[1]);
    }
  }

  // 車道上的白色直行箭頭（路邊停車、曲巷、倒車入庫前面的車道上都有）；朝南（z 變小）
  // 箭頭（實際約 4.5 公尺長；h 是箭頭朝向，朝南是 PI）
  const arrowH = (x, z, h, AK = 1.5) => {
    const f = [Math.sin(h), Math.cos(h)], rt = [Math.cos(h), -Math.sin(h)], Pt = (a, b) => [x + f[0] * a * AK + rt[0] * b * AK, z + f[1] * a * AK + rt[1] * b * AK];
    ribbon(WHITE, [Pt(-1.3, 0), Pt(0.6, 0)], 0.3 * AK, 0.045);
    WHITE.push(...[Pt(0.6, -0.6), Pt(0.6, 0.6), Pt(2, 0)].flatMap(([px, pz]) => [px, 0.045, pz]));
  };
  const arrow = (x, z) => arrowH(x, z, PI);
  { const q = PIECES.north[18]; arrowH(q[0], q[1], q[2], 1.2); }   // 平交道前的左彎（下坡後）進彎處的車道上有一個白色箭頭，跟著彎道方向（影片 17:50，截圖 images/鐵路平交道前左彎/3、4）
  { const q = PIECES.south[Math.ceil(TH * RB / 0.5) + 4]; arrowH(q[0], q[1], q[2], 1.2); }   // 箭頭 2（使用者手畫）：右彎結束、半圓開始的地方，順著彎道往左前   // 倒車入庫出來後的直線上、箭頭前端差不多在快進右彎的地方（使用者 2026-11-29：箭頭再往前一些），偏向左（影片 13:56，截圖 images/倒車入庫/10）
  // 箭頭位置（重新對過影片）：路邊停車前約 12 公尺、曲巷入口外緣（北邊弧的尖端）、倒車入庫北邊弧外約 2 公尺
  for (const z of [ALLEY.z + 9.5, ZS + 1.2]) arrow(XA2, z);   // 直行箭頭：路邊停車與曲巷中間一個、倒車入庫之後一個，往前挪到箭頭前端剛好在右彎入口前（使用者 2026-11-29）（路邊停車前、曲巷前沒有；使用者看照片）
  // 曲線進退前面的車道上有兩個直行箭頭、入口裡面一個（照片 曲線進退/1、2）；箭頭沿著行車方向
  {
    // 照片（曲線進退/1、2）：入口前的箭頭是斜向右、指著入口的（不是沿著車道直行），越靠近入口越往右（角度是看照片估的）
    // 照片（曲線進退/2，放大看）：S 入口的路口上有兩個箭頭——近的一個指向入口（進去，右前方），遠的一個指回車道（出來，朝左）。沒有別的箭頭
    const hl = Math.atan2(-SS, -SC);   // 車道行車方向
    const [ix, iz] = W(5.5, 0.9), [ox, oz] = W(4.5, -2);   // 放在路口中間，不碰到兩邊的緣石
    arrowH(ix, iz, hl - 1.0, 1.0);
    arrowH(ox, oz, hl + 1.4, 1.0);
  }
  // 安全島（草地）：邊緣是黃黑相間的緣石，照大新店的樣子。兩條車道中間只有窄窄一條
  // 安全島：多邊形 [[x, z], ...]。每個都離車道的邊線至少 2 公尺（下面會自動檢查，壓到線的話主控台會出現警告）
  const ISLANDS = [];   // 舊的大塊草地島都拿掉了（使用者：草地補不滿，就柏油就好），安全島現在只剩各項目外面那一圈緣石
  // 只有示意圖上用紅色框起來的項目（曲線進退、路邊停車、曲巷、倒車入庫）才有安全島；其他地方（兩圈、換檔、狹橋、紅綠燈、平交道、穿越道）只有白線等標線
  for (const poly of ISLANDS) {
    const v = poly.map(([x, z]) => new THREE.Vector2(x, z));
    
    curb(dense([...poly, poly[0]]));
  }
  // 檢查：白線與壓管都不可以碰到安全島（離緣石至少 0.4 公尺）
  const inPoly = (x, z, p) => { let c = false; for (let i = 0, j = p.length - 1; i < p.length; j = i++) if ((p[i][1] > z) !== (p[j][1] > z) && x < (p[j][0] - p[i][0]) * (z - p[i][1]) / (p[j][1] - p[i][1]) + p[i][0]) c = !c; return c; };
  const nearPoly = (x, z, p) => p.some((q, i) => distSeg(x, z, [...q, ...p[(i + 1) % p.length]]) < 0.4);
  for (const id in pipes) for (const sg of pipes[id].segs) for (const [x, z] of [[sg[0], sg[1]], [sg[2], sg[3]]]) {
    const bad = ISLANDS.find((p) => inPoly(x, z, p) || nearPoly(x, z, p));
    if (bad) { ISSUES.push(`${id} ${x.toFixed(1)},${z.toFixed(1)}`); console.warn('駕訓班：線碰到安全島', id, x.toFixed(1), z.toFixed(1)); }
  }

  const flat = (list, color) => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(list), 3));
    group.add(new THREE.Mesh(geo, basic(color, { side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 })));
  };
  // 柏油路面：車道（跟邊線同一份座標）、曲線進退、曲巷、路口圓角、停車格、車庫、兩車道間的槽化線區
  {
    const Y = 0.012, tri = (a, b, c) => ASPHALT.push(a[0], Y, a[1], b[0], Y, b[1], c[0], Y, c[1]);
    const quad = (a, b, c, d) => { tri(a, b, c); tri(a, c, d); };
    const strip = (pts, hw, hl = hw) => {   // 沿折線鋪一條寬 hw（右）＋ hl（左）的路
      let prev = null;
      for (let k = 0; k < pts.length; k++) {
        const a = pts[Math.max(0, k - 1)], b = pts[Math.min(pts.length - 1, k + 1)], dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz) || 1, nx = -dz / l, nz = dx / l;
        const cur = [[pts[k][0] + nx * hl, pts[k][1] + nz * hl], [pts[k][0] - nx * hw, pts[k][1] - nz * hw]];
        if (prev) quad(prev[0], cur[0], cur[1], prev[1]);
        prev = cur;
      }
    };
    const fan = (apex, arc) => { for (let k = 0; k + 1 < arc.length; k++) tri(apex, arc[k], arc[k + 1]); };
    // 車道：每個中線點取左右邊線（左邊有加寬）
    let prev = null;
    for (const pt of CENTER) {
      const [x, z, h] = pt, wl = (LW.get(pt) ?? leftW(x, z)) + 0.12, wr = (RW.get(pt) ?? H) + 0.12;
      const cur = [[x + wl * Math.cos(h), z - wl * Math.sin(h)], [x - wr * Math.cos(h), z + wr * Math.sin(h)]];
      if (prev) quad(prev[0], cur[0], cur[1], prev[1]);
      prev = cur;
    }
    // 曲線進退：路面寬 = 兩條線之間；入口兩個圓角
    const sRoad = sw([[0, s.z], [s.x0, s.z], [s.x, s.z], ...arcPts(s.c1, s.rc, PI / 2, -PI / 2), ...arcPts(s.c2, s.rc, PI / 2, 1.5 * PI), [s.stopX, s.endZ]]);
    strip(sRoad, s.half + GAP + 0.25);   // 黑管外面緊貼著緣石（只隔十幾公分）
    fan(W(H, s.z + s.half), sw(arcPts([H + FIL_S, s.z + s.half + FIL_S], FIL_S, PI, 1.5 * PI)));
    fan(W(H, s.z - s.half), sw(arcPts([H + FIL_S, s.z - s.half - FIL_S], FIL_S, PI, PI / 2)));
    // 曲巷：直巷與橫巷、路口圓角
    const al = ALLEY;
    strip([[EA - 0.5, al.z], [al.cx, al.z]], al.half + GAP + 0.25);
    strip([[al.cx, al.n - GAP - 0.25], [al.cx, al.s + GAP + 0.25]], al.half + GAP + 0.25);
    fan([EA, al.z + al.half], arcPts([EA + FIL, al.z + al.half + FIL], FIL, PI, 1.5 * PI));
    fan([EA, al.z - al.half], arcPts([EA + FIL, al.z - al.half - FIL], FIL, PI / 2, PI));
    // 停車格、車庫、兩車道之間的槽化線區
    fill(ASPHALT, PARK.x0 - 0.3, PARK.z0, PARK.x1 + 0.85, PARK.z1, Y);
    tri([PARK.x0, PARK.z0 - PARK.slant], [PARK.x1, PARK.z0], [PARK.x0, PARK.z0], 0); tri([PARK.x0, PARK.z1 + PARK.slant], [PARK.x0, PARK.z1], [PARK.x1, PARK.z1]);
    fill(ASPHALT, GARAGE.x0 - 0.3, GARAGE.z0, GARAGE.x1 + GAP + 0.25, GARAGE.z1, Y);
    // 使用者圈起來要保留柏油的兩塊：南端半圓裡面、坡道那一帶兩條車道之間
    for (const [p, q, r] of earClip(NOSE_PTS)) tri(p, q, r);   // 南端（俯視圖右邊）內側線圍起來的範圍鋪柏油（線平滑後往內縮，跟路面之間會露一條縫）
    for (const [p, q, r] of earClip(PIECES.south.map((pt) => { const [x, z, h] = pt, w = (LW.get(pt) ?? H) + 0.05; return [x + w * Math.cos(h), z - w * Math.sin(h)]; }))) tri(p, q, r);   // 南端半圓裡面（內側線圍起來的整塊）全部鋪柏油：用內側線的點直接耳切，不再用圓盤加矩形拼（會有草地缺口與方塊邊）
    fill(ASPHALT, XB2 + H, FINISH - 2, XA1 - H, RAMP.dn1 - 4, Y);
    // 北端的彎裡面也是柏油（使用者圈叉）：坡道那一帶往北接到彎的內側
    fill(ASPHALT, XB2 + H, RAMP.dn1 - 4.5, XA1 - H, NZ + 1, Y);
    { const pts = PIECES.north.map((p) => { const [x, z, h] = p, w = leftW(x, z) + 0.1; return [x + w * Math.cos(h), z - w * Math.sin(h)]; }), cx = pts.reduce((s, p) => s + p[0], 0) / pts.length, cz = pts.reduce((s, p) => s + p[1], 0) / pts.length; fan([cx, cz], [...pts, pts[0]]); }
    // 使用者打叉的地方都不是草地：曲線進退盡頭圍起來的那一塊、車庫後面到安全島尾端、路邊停車格北邊到安全島（白線那一小段）、南端半圓出口到右彎之間的楔形
    { const enc = sw([[s.stopX, s.endZ + s.half + GAP], [s.stopX + 9, s.endZ + s.half + GAP], [s.stopX + 9, s.endZ - s.half - GAP], [s.stopX, s.endZ - s.half - GAP]]); quad(enc[0], enc[1], enc[2], enc[3]); }
    // 紅綠燈後左偏那一帶：兩條斜車道（B 車道的左偏、A 車道的斜線）之間的楔形，也補柏油（使用者）
    { const edge = (pts, wf) => pts.map((p) => [p[0] + wf(p) * Math.cos(p[2]), p[1] - wf(p) * Math.sin(p[2])]).sort((a, b) => a[1] - b[1]);
      const A = edge([...PIECES.jogR, ...PIECES.diag, ...PIECES.jogL], (p) => (LW.get(p) ?? H) + 0.1), B = edge(PIECES.jogB, (p) => (LW.get(p) ?? H) + 0.1);
      const at = (pl, z) => { if (z <= pl[0][1]) return pl[0][0]; for (let k = 0; k + 1 < pl.length; k++) if (z <= pl[k + 1][1]) { const u = (z - pl[k][1]) / ((pl[k + 1][1] - pl[k][1]) || 1); return pl[k][0] + (pl[k + 1][0] - pl[k][0]) * u; } return pl.at(-1)[0]; };
      for (let z = JB0 - 12; z < FINISH - 1; z += 0.5) { const z2 = Math.min(z + 0.5, FINISH - 1), a0 = at(A, z), a1 = at(A, z2), b0 = at(B, z), b1 = at(B, z2); if (a0 > b0 && a1 > b1) quad([b0, z], [b1, z2], [a1, z2], [a0, z]); } }
    fill(ASPHALT, GARAGE.x1, GARAGE.z0 - GAP, GARAGE.x1 + 4, GARAGE.z1 + GAP, Y);
    fill(ASPHALT, PARK.x0, PARK.z1, PARK.x1 + 0.85, PARK.z1 + 4, Y);
    fill(ASPHALT, EA - 0.2, GARAGE.z0 - FIL_G - 0.3, EA + 0.7, GARAGE.z1 + FIL_G + 0.3, Y);   // 入口與車道邊之間那一條細縫也鋪柏油（車庫、曲巷）
    fill(ASPHALT, EA - 0.2, ALLEY.z - ALLEY.half - FIL - 0.3, EA + 0.7, ALLEY.z + ALLEY.half + FIL + 0.3, Y);
    for (const [A, B] of ISLSTRIP) for (let k = 0; k + 1 < A.length; k++) quad(A[k], A[k + 1], B[k + 1], B[k]);
    for (const pl of ISLFILL) for (const [a, b, c] of earClip(pl)) tri(a, b, c);   // 安全島圍起來的範圍裡面全部柏油
    fill(ASPHALT, XB1 + H - 0.2, SEND[1], XA2 + H, Math.max(ZS, SEND[1]) + 6, Y);
    { const za = Math.max(ZS, SEND[1]) + 6, zb = Math.min(PIECES.a2[0][1], JB0) - 3; if (zb > za) fill(ASPHALT, XB1 + H - 0.2, za - 1, XA2 - HL2 + 0.2, zb + 1, Y); }
  }
  // 自我檢查：草地（安全島）不可以蓋到路面（車道、曲線進退、曲巷、停車格、車庫、坡道、狹橋）。要花一點時間，所以不在載入時跑，測試時在主控台呼叫 LAYOUT.checkGreen()，回傳 green 開頭的問題清單（空陣列才算過）
  LAYOUT.checkGreen = () => {
    for (let i = ISSUES.length - 1; i >= 0; i--) if (ISSUES[i].startsWith('green')) ISSUES.splice(i, 1);
    const roads = [[CENTER, 2.9], [dense(sCenter, 0.5), S.half - 0.1], [dense([[EA, ALLEY.z], [ALLEY.cx, ALLEY.z]], 0.5), ALLEY.half - 0.1]];
    const rects = [[ALLEY.cx - ALLEY.half + 0.1, ALLEY.n + 0.1, ALLEY.cx + ALLEY.half - 0.1, ALLEY.s - 0.1], [PARK.x0, PARK.z0, PARK.x1, PARK.z1], [GARAGE.x0, GARAGE.z0, GARAGE.x1, GARAGE.z1], [XB2 - RAMP.half, RAMP.up0, XB2 + RAMP.half, RAMP.dn1], [XB1 - 2, BRIDGE.z0, XB1 + 2, BRIDGE.z1]];
    const seen = new Set();
    for (let i = 0; i + 8 < GREEN.length; i += 9) {
      const P = [[GREEN[i], GREEN[i + 2]], [GREEN[i + 3], GREEN[i + 5]], [GREEN[i + 6], GREEN[i + 8]]];
      const smp = [...P, [(P[0][0] + P[1][0] + P[2][0]) / 3, (P[0][1] + P[1][1] + P[2][1]) / 3], ...P.map((p, k) => [(p[0] + P[(k + 1) % 3][0]) / 2, (p[1] + P[(k + 1) % 3][1]) / 2])];
      for (const [x, z] of smp) {
        const ri = roads.findIndex(([pts, w]) => pts.some((p) => (p[0] - x) ** 2 + (p[1] - z) ** 2 < w * w)), hitR = ri >= 0 && !(ri === 1 && toS(x, z)[0] > S.stopX - 0.2), hitB = rects.some((r) => x > r[0] + 0.2 && x < r[2] - 0.2 && z > r[1] + 0.2 && z < r[3] - 0.2);
        if (hitR || hitB) { const key = Math.round(x / 4) + ',' + Math.round(z / 4); if (!seen.has(key)) { seen.add(key); ISSUES.push('green ' + (hitR ? ['lane', 'S', 'alley'][ri] : 'rect') + ' ' + x.toFixed(1) + ',' + z.toFixed(1)); console.warn('駕訓班：草地蓋到路面', x.toFixed(1), z.toFixed(1)); } break; }
      }
    }
    return ISSUES.filter((x) => x.startsWith('green'));
  };
  flat(ASPHALT, 0x3b3e44);
  GREEN.length = 0;   // 緣石外面那一圈抬高的草地帶不畫了（使用者：草地不要凸出安全島；場地本來就是草地）
  flat(GREEN, 0x5f9e4c); flat(DECK, 0x9a9fa6); flat(GREY, 0x26282c); flat(WHITE, 0xe2e2e2); flat(YELLOW, 0xf2c200); flat(BLACK, 0x050506);

  // 建物與擺設：圍牆、辦公室、坡道旁的車棚、停著的教練車、樹、紅綠燈、平交道標誌
  const B = [], WALL = 0x8d9299, POST = 0x59636e;
  const b = BOUND, w = b.x1 - b.x0, d = b.z1 - b.z0, cx = (b.x0 + b.x1) / 2, cz = (b.z0 + b.z1) / 2;
  B.push([w, 1.6, 0.25, cx, 0.8, b.z0, WALL], [w, 1.6, 0.25, cx, 0.8, b.z1, WALL], [0.25, 1.6, d, b.x0, 0.8, cz, WALL], [0.25, 1.6, d, b.x1, 0.8, cz, WALL]);
  B.push([14, 4, 9, 56, 2, ZN - 40, 0xe6dccb], [14.6, 0.5, 9.6, 56, 4.25, ZN - 40, 0xb5483c]);                     // 辦公室（紅屋頂）
  B.push([3.6, 0.3, 30, XB2 + 5.6, 4.6, RAMP.up0 + 15, 0x9aa3ad]);   // 車棚：夾在坡道旁黃黑塊（外緣 XB2+3.55）與大客車（西緣 XA1−5.95）中間   // 坡道旁的車棚（位置跟著坡道車道 XB2 走；車道間距改過之後不能再壓到車道）                                                            // 坡道旁的車棚
  for (const px of [XB2 + 4.2, XB2 + 7.0]) for (const pz of [RAMP.up0 + 1, RAMP.up0 + 29]) B.push([0.3, 4.5, 0.3, px, 2.25, pz, POST]);   /* 車棚頂 z 從坡道起點起算 30 公尺，後面的柱子要在頂下面（原本在 dn1 - 1 = 起點 + 31，跑到外面去；使用者） */
  // 開的那台（南上）的左邊（中間空地、東邊車道西側）停一排三台大客車（使用者：停在開的那台的左側；照片能停兩輛以上）；停著的別台大客車：跟玩家開的那台教練車用同一個模型（長一模一樣、有透明車窗、座位、方向盤、踏板、後照鏡、門），只有顏色不同、沒有司機（使用者）
  for (const [px, pz, c] of [[54, ZS + 14, 0x2a62c9], [58, ZS + 14, 0xc9452f], [54, ZS + 30, 0x2a62c9], [58, ZS + 46, 0xe9e9e4], [XA1 - 4.7, Z0 + 10, 0x3a9b6a], [XA1 - 4.7, Z0 + 21.5, 0x2a62c9], [XA1 - 4.7, Z0 + 33, 0xe9e9e4]]) {
    const r = buildBus({ ...SCHOOL_BUS, paint: c, band: c }, { parent: group, driver: false, noCabin: true });
    r.mesh.position.set(px, 0, pz + 2.0); r.mesh.rotation.y = PI;   // 車頭朝 -z；模型原點在後軸，車身中心在 +2.0
    coachRigs.push(r);
  }
  for (const [px, pz] of []) {   // 場地裡不放樹（使用者：這邊沒有樹，進去時右邊那顆也拿掉）
    B.push([0.5, 2.4, 0.5, px, 1.2, pz, 0x6b4a2f], [3.2, 3.2, 3.2, px, 3.8, pz, 0x3f7f3a]);
  }
  // 紅綠燈：立在停止線前方的右側（往北開，右邊是西邊），面向南邊開過來的車
  // 橫式的燈（照片：紅綠燈掛在路上方的橫桿上，三顆燈左右排，旁邊有秒數）：由駕駛看過去由左到右是紅、黃、綠
  { const LA = 10, q0 = LPt(0, LA), cc = [...PIECES.jogB, ...PIECES.b2].find((p) => p[1] >= q0[1]) ?? q0, LPs = (u, a2) => { const q = LPt(u, a2); return [q[0] + (cc[0] - q0[0]), q[1]]; };   // 燈桿位置：往前 17 公尺那一點的車道中心（左偏之後車道已經往東移，直接沿停止線方向延伸會落在白線上）
    const [px, pz] = LPs(-4.6, LA); B.push([0.25, 5.4, 0.25, px, 2.7, pz, POST, 0.12]);
    const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 5.0, 8).rotateZ(PI / 2), lambert(POST)), [ax, az] = LPs(-2.1, LA); arm.position.set(ax, 5.3, az); arm.rotation.y = LP[2]; group.add(arm);
    const box = new THREE.Mesh(boxGeo([[4.05, 1.35, 0.55, 0, 0, 0, HOUSING, 0.16]]), vcMat), [bx, bz] = LPs(-1.7, LA); box.position.set(bx, 4.8, bz); box.rotation.y = LP[2]; group.add(box);
    // 燈面是平的圓形貼在燈箱前面（使用者：紅綠燈全部用平面），每顆燈上面有圓弧狀的帽簷（半圓筒，約 220 度；只有前面一面）
    const disc = new THREE.CircleGeometry(0.48, 28), dark = lambert(HOUSING);
    const hood = new THREE.CylinderGeometry(0.56, 0.56, 0.55, 20, 1, true, PI - 1.92, 3.84).rotateX(PI / 2).translate(0, 0, -0.55), hoodMat = lambert(HOUSING, { side: THREE.DoubleSide });
    lampMats.forEach((m, k) => { const l = new THREE.Mesh(disc, m); const [lx, lz] = LPs(-0.5 - k * 1.2, LA - 0.29); l.position.set(lx, 4.8, lz); l.rotation.y = LP[2] + PI; group.add(l);
      const v = new THREE.Mesh(hood, hoodMat), [vx, vz] = LPs(-0.5 - k * 1.2, LA); v.position.set(vx, 4.8, vz); v.rotation.y = LP[2]; group.add(v); });
    lightCv.width = 64; lightCv.height = 64;
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(1.0, 1.0), new THREE.MeshBasicMaterial({ map: lightTex, transparent: true })), [sx, sz] = LPs(-1.7, LA - 0.292); sign.position.set(sx, 4.8, sz); sign.rotation.y = LP[2] + PI; group.add(sign); }   // 秒數蓋在中間黃燈的燈面上（紅燈、綠燈時黃燈不亮，使用者）
  // 平交道：兩側各一支交叉形標誌
  const board = lambert(0xf2f2f2);
  for (const [px, pz] of [[XA1 + 4.2, RAIL.stop - 0.5], [XA1 - 4.2, RAIL.z1 - 1.5]]) {
    B.push([0.18, 3.6, 0.18, px, 1.8, pz, POST], [0.9, 0.9, 0.12, px, 2.3, pz, 0xe6a200]);
    for (const rz of [0.7, -0.7]) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(2, 0.26, 0.08), board);
      m.position.set(px, 3.5, pz);
      m.rotation.z = rz;
      group.add(m);
    }
  }
  group.add(new THREE.Mesh(boxGeo(B), vcMat));
}

// 各項目的名稱（順序是使用者給的）
const HIDDEN = 4;                       // 右彎：不用打方向燈、不扣分，走到就自動跳過
const NOSHOW = new Set([4, 5, 10]);      // 不顯示成項目的：右彎、兩個左彎（左彎要打左燈、沒打還是扣分，只是畫面上不算關卡）
const shown = (k) => { let n = 1; for (let i = 0; i < k; i++) if (!NOSHOW.has(i)) n++; return n; };   // 畫面上的第幾項
const vis = (k) => { while (k < ITEMS.length - 1 && NOSHOW.has(k)) k++; return Math.min(k, ITEMS.length - 1); };   // 目前或之後第一個要顯示的項目
// 南端的右彎（索引 4）不算項目（使用者說的）；兩個左彎（索引 5、10）也不算項目，但仍要打左燈，所以判斷照舊，只是畫面上的名稱、編號、總數、目標位置都跳到下一個要顯示的項目
export const ITEMS = ['曲線進退', '路邊停車', '曲巷調頭', '倒車入庫', '右彎', '左彎', '直線換檔', '狹橋', '紅綠燈', '上坡起步', '左彎', '鐵路平交道', '行人穿越道', '終點線'];
const SPT = PIECES.south.reduce((m, p) => (p[1] < m[1] ? p : m)), NPT = PIECES.north.reduce((m, p) => (p[1] > m[1] ? p : m));
// 各項目的位置（指示箭頭與小地圖用）
const TARGET = [W(S.x0, S.z), [PARK.x0 + 2, (PARK.z0 + PARK.z1) / 2], [ALLEY.cx, ALLEY.z], [GARAGE.x0 + 4, GZ], [RB_END[0], RB_END[1]], [SPT[0], SPT[1]], [XB1, GEAR.z0], [XB1, BRIDGE.z0], [XB1, LIGHT_Z], [XB2, RAMP.up0 + 9], [NPT[0], NPT[1]], [XA1, RAIL.stop], [XA1, XWALK.stop], [XA1, FINISH]];
// 按 Backspace 回到這一項的起點（後軸位置與朝向）
const RESET = [[XA1, START.z, PI], [XA2, PARK.z1 + 16, PI], [XA2, PARK.z0 - 2, PI], [XA2, ALLEY.z - 8, PI], [XA2, GZ0 - 10, PI], RB_END, [XB1, SEND[1] + 2, 0], [XB1, BRIDGE.z0 - 8, 0], [XB1, LIGHT_Z - 14, 0], [XB2, RAMP.up0 - 7, 0], [XB2, RAMP.dn1 + 6, 0], [XA1, RAIL.stop + 10, PI], [XA1, XWALK.stop + 10, PI], [XA1, START.z, PI]];
{
  const LABEL = [W(S.x0 + 3, S.z + 6), [PARK.x1 + 3.5, (PARK.z0 + PARK.z1) / 2], [ALLEY.cx - 7, ALLEY.z + 7], [GARAGE.x0 + 6, GARAGE.z0 - 3.5], [RB_END[0] + 6, RB_END[1]], [SPT[0], SPT[1] - 6], [XB1 - 5, GEAR.z0 + 6], [XB1 - 5, BRIDGE.z0], [XB1 - 5, LIGHT_Z - 4], [XB2 - 5, RAMP.up0], [NPT[0], NPT[1] + 6], [XA1 + 6, RAIL.stop + 2], [XA1 + 6, XWALK.stop + 2], [XA1 + 6, FINISH + 4]];
  ITEMS.forEach((name, k) => {
    if (NOSHOW.has(k)) return;
    const cv = document.createElement('canvas');
    cv.width = 384; cv.height = 96;
    const g = cv.getContext('2d');
    g.fillStyle = 'rgba(16,40,90,.9)';
    g.beginPath(); if (g.roundRect) g.roundRect(3, 3, 378, 90, 22); else g.rect(3, 3, 378, 90);
    g.fill();
    g.fillStyle = '#fff'; g.font = 'bold 46px "Microsoft JhengHei", "PingFang TC", "Noto Sans TC", sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(`${shown(k)} ${name}`, 192, 50, 360);
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthWrite: false }));
    sp.scale.set(5.2, 1.3, 1);
    sp.position.set(LABEL[k][0], 4.6, LABEL[k][1]);
    group.add(sp);
  });
}
export const setSchoolVisible = (on) => { group.visible = on; };

// ───────── 考驗狀態 ─────────
// score: 目前分數；cur: 現在考到第幾項（0 起算）；log: 扣分紀錄；light: 紅綠燈 'g'／'y'／'r'
export const school = { score: 100, cur: 0, log: [], time: 0, done: false, light: 'g', failShown: false };
let st = {};
const cool = {};
export function resetSchool() {
  app.fsdPause = false;
  Object.assign(school, { score: 100, cur: 0, log: [], time: 0, done: false, light: 'g', failShown: false });
  for (const k in cool) delete cool[k];
  for (const id in pipes) { pipes[id].touch = false; pipes[id].clear = 0; }
  st = {
    sig: { L: -99, R: -99 }, started: false, stillT: 0, stalls: eng.stalls, reversing: false, rev: 0, tech: 0,
    g0: undefined, lastGear: 0, rin: false, jogChk: false, s: 0, sStops: 0, sStopped: false, sRev: false, parked: false, parkT: 0, armN: false, armS: false, gears: new Set(), itemT: 0, bendT: null,
    lightT: 17, lineDone: {}, rampStop: false, rampRef: 0, neutT: 0, railStop: false, railGear: null, walkStop: false, prevNose: 0, zones: {},
  };
}
resetSchool();

// 扣分。key 相同的在 gap 秒內只扣一次
function pen(n, text, key = text, gap = 2) {
  if (app.fsdPause && (key === 'sstop' || key === 'stall')) return;   // FSD 暫停期間停下來、熄火不扣分
  if (school.done || (cool[key] ?? -1e9) > app.time - gap) return;
  cool[key] = app.time;
  school.score -= n;
  school.log.push({ n, text });
  toast(`${text}　−${n} 分`, 'bad');
  if (school.score <= 0) finish();   // 扣到 0 分才結束
  else if (school.score < 70 && !school.failShown) { school.failShown = true; game.failPop = true; }   // 低於 70 分先跳出結算（可以按「繼續」考完）
}
// 其他技術操作（起步、油門、離合器、煞車操作不當）：每次 2 分，最多扣 18 分
export function schoolTech(why) {
  if (st.tech >= 18) return;
  st.tech += 2;
  pen(2, why, 'tech', 0);
}
// 擦撞圍牆
export function schoolCrash() { pen(16, '擦撞場地設施', 'crash', 3); }

function advance() {
  const prev = school.cur;
  school.cur++;
  if (school.cur === HIDDEN) school.cur++;
  st.rev = 0; st.parked = false; st.rin = false; st.dbg = undefined; st.itemT = app.time;
  if (school.cur < ITEMS.length && !NOSHOW.has(prev)) { const v = vis(school.cur); toast(`下一項：${shown(v)} ${ITEMS[v]}`); }
}
function finish() {
  school.done = true;
  game.lapDone = true;
}
// 這一項開始之後（或開始前 4 秒內）有沒有打過那一邊的方向燈
const signaled = (side, since) => st.sig[side] >= since - 4;

// 車身會不會撞到圍牆（x, z, h：後軸的世界座標與朝向）
export function schoolBlocked(wx, wz, h) {
  const CORNER = [[-1.25, dims.zr], [1.25, dims.zr], [-1.25, dims.zf], [1.25, dims.zf]];
  // 車身外緣的取樣點：四個角、前後中點、兩側每 2.5 公尺一個（安全島有實體，碰到緣石就撞到）
  const EDGE = [...CORNER, [0, dims.zr], [0, dims.zf]];
  for (let lz = dims.zr + 2.5; lz < dims.zf - 1; lz += 2.5) EDGE.push([-1.25, lz], [1.25, lz]);
  const fx = Math.sin(h), fz = Math.cos(h);
  for (const [lx, lz] of EDGE) {
    const x = wx - OX + lx * fz + lz * fx, z = wz - OZ - lx * fx + lz * fz;
    if (x < BOUND.x0 + 0.2 || x > BOUND.x1 - 0.2 || z < BOUND.z0 + 0.2 || z > BOUND.z1 - 0.2) return true;
  }
  // 緣石只擋輪胎：車身離地約 30 公分，緣石高 20 公分，車身是從上面懸空過去的
  for (const [lx, lz, r] of [[-0.98, 0, 0.3], [0.98, 0, 0.3], [-1.13, dims.wb, 0.17], [1.13, dims.wb, 0.17]]) {
    const x = wx - OX + lx * fz + lz * fx, z = wz - OZ - lx * fx + lz * fz;
  }
  // 緣石只擋輪胎：車身離地約 30 公分，緣石高 20 公分，車身是從上面懸空過去的
  for (const [lx, lz, r] of [[-0.98, 0, 0.3], [0.98, 0, 0.3], [-1.13, dims.wb, 0.17], [1.13, dims.wb, 0.17]]) {
    const x = wx - OX + lx * fz + lz * fx, z = wz - OZ - lx * fx + lz * fz;
    for (const sg of CURBSEGS) {
      if (x < Math.min(sg[0], sg[2]) - 0.9 || x > Math.max(sg[0], sg[2]) + 0.9 || z < Math.min(sg[1], sg[3]) - 0.9 || z > Math.max(sg[1], sg[3]) + 0.9) continue;
      if (distSeg(x, z, sg) < r + 0.2) return true;   // 緣石半寬 0.25 減一點容許
    }
  }
  return false;
}

// 四個車輪 [左右, 前後, 半個胎寬]。後軸是雙輪，一組約 0.6 公尺寬
const WHEEL = [[-0.98, 0, 0.3], [0.98, 0, 0.3], [-1.13, 0, 0.17], [1.13, 0, 0.17]];   // 前輪的前後位置（軸距）每次判定時再填
const wheels = [[0, 0], [0, 0], [0, 0], [0, 0]];
function distSeg(px, pz, s) {
  const dx = s[2] - s[0], dz = s[3] - s[1], t = clamp(((px - s[0]) * dx + (pz - s[1]) * dz) / (dx * dx + dz * dz || 1), 0, 1);
  return Math.hypot(px - s[0] - dx * t, pz - s[1] - dz * t);
}
const inRect = (r, m = 0.3) => wheels.every(([x, z]) => x > r.x0 - m && x < r.x1 + m && z > r.z0 - m && z < r.z1 + m);   // 容許 15 公分（輪子半寬與判定誤差；使用者說看起來已經進去了卻不算）
// 車身四個角（車頭、車尾左右）。路邊停車與倒車入庫要整台車（含車頭）都進去才算
const corners = [[0, 0], [0, 0], [0, 0], [0, 0]];
// 倒車入庫：車頭（前面兩個角）要過了車庫口的白線（從圓鏡看車頭在白線內，使用者）
const nosePast = (r) => corners.slice(2).every(([x]) => x > r.x0 + 0.75);
const bodyIn = (r, m = 0.8) => corners.slice(2).every(([x, z]) => x > r.x0 - m && x < r.x1 + m && z > r.z0 - m && z < r.z1 + m);   // 容許 50 公分（車頭車尾與判定誤差）

// 轉彎要打方向燈的路口：圓形範圍 [中心 x, z, 半徑, 名稱]。在範圍裡往前開、轉了 40 度以上，就要打那一邊的燈（進入範圍前 4 秒到離開之間打過就算）
const TURNS = [[...W(5, 5), 9, '曲線進退入口'], [XA2, ALLEY.z, 8, '曲巷出入口'], [XA2, GZ, 7, '車庫出口']];
// 停止線（往南開）：停車時車頭不可以超過
const STOPS = { 11: [RAIL.stop, '平交道'], 12: [XWALK.stop, '行人穿越道'] };

export function updateSchool(dt) {
  if (school.done) return;
  if (app.fsdPause && ((input.gas > 0.1 || input.brake > 0.1) || (app.fsdRunning && Math.abs(bus.v) > 0.5))) app.fsdPause = false;   // 玩家踩踏板接手、或 FSD 再開始動了就恢復正常扣分   // 玩家自己踩踏板接手了
  const x = bus.x - OX, z = bus.z - OZ, fx = Math.sin(bus.h), fz = Math.cos(bus.h);
  WHEEL[2][1] = WHEEL[3][1] = dims.wb;
  const fax = x + fx * dims.wb, faz = z + fz * dims.wb;   // 前軸中心
  const noseZ = z + fz * dims.zf;                                  // 車頭
  const kmh = Math.abs(bus.v) * 3.6, t = app.time;
  school.time += dt;
  st.stillT = Math.abs(bus.v) < 0.05 ? st.stillT + dt : 0;
  const still = st.stillT > 0.6;
  if (bus.signal && !bus.hazard) st.sig[bus.signal] = t;
  // 轉完彎燈沒跳掉、之後直行也沒關：扣 32 分（跟「未補打」同樣的 1.5 秒）
  if (!signalTurned()) { st.keepT = 0; st.keepDone = false; }
  else if (!st.keepDone && !bus.hazard && bus.v > 0.5 && Math.abs(bus.steerFrac) < 0.12) { st.keepT = (st.keepT || 0) + dt; if (st.keepT > 1.5) { st.keepDone = true; pen(32, '轉彎後方向燈沒關', 'sigkeep', 0); } }
  else st.keepT = 0;
  WHEEL.forEach(([lx, lz], k) => { wheels[k][0] = x + lx * fz + lz * fx; wheels[k][1] = z - lx * fx + lz * fz; });
  [[-1.25, dims.zr], [1.25, dims.zr], [-1.25, dims.zf], [1.25, dims.zf]].forEach(([lx, lz], k) => { corners[k][0] = x + lx * fz + lz * fx; corners[k][1] = z - lx * fx + lz * fz; });

  // 起步：起駛前要先打左燈
  if (!st.started && bus.v > 0.5) { st.started = true; st.itemT = t; if (t - st.sig.L > 3) pen(32, '起駛前未打方向燈'); }
  // 路邊停車、倒車入庫：倒車進去之前一定要打右方向燈（使用者說的），開始倒車那一刻沒打（最近 6 秒內也沒打過）扣 32 分
  if ((school.cur === 1 || school.cur === 3) && !st.rin && bus.v < -0.1) { st.rin = true; if (bus.signal !== 'R') pen(32, school.cur === 1 ? '路邊停車倒車未打右方向燈' : '倒車入庫倒車未打右方向燈', 'rin' + school.cur, 9999); }
  // 曲線進退出來後順著左偏往前：一定要打左方向燈
  if (school.cur === 1 && !st.jogChk && bus.v > 0.3 && z < SM[1] - 10) { st.jogChk = true; if (bus.signal !== 'L' && t - st.sig.L > 6) pen(32, '左偏未打左方向燈', 'jogL', 9999); }
  // 倒車次數（倒車入庫、路邊停車、曲巷調頭都限倒車 1 次）
  if (bus.v < -0.3 && !st.reversing) { st.reversing = true; st.rev++; }
  else if (bus.v > 0.3) st.reversing = false;

  // 在哪一段車道上
  const onA2 = Math.abs(x - XA2) < 4.5 && z < ZJ, onA1 = Math.abs(x - XA1) < 4 && z > FINISH + 4 && z < NZ + 6;
  const onB1 = Math.abs(x - XB1) < 4 && z > SEND[1] - 6 && z < 40, onB2 = Math.abs(x - XB2) < 4 && z > JB0 + JOG_LEN - 3 && z < ZN;
  const cur = school.cur, onRamp = onB2 && faz > RAMP.up0 && z < RAMP.dn1, onRail = onA1 && faz < RAIL.z0 && z > RAIL.z1;

  // 熄火：一般 8 分；坡道上 16 分；換檔測試區與平交道上 32 分
  if (eng.stalls !== st.stalls) {
    st.stalls = eng.stalls;
    if (onRamp) pen(16, '坡道上熄火', 'stall', 0);
    else if (onRail) pen(32, '平交道上熄火', 'stall', 0);
    else if (cur === 6 && onB1 && z > GEAR.z0 && z < GEAR.z1) pen(32, '換檔測試中熄火', 'stall', 0);
    else pen(8, '熄火', 'stall', 0);
  }

  // 壓線：車輪剛壓上去的那一刻扣一次；離開一秒後才會再算
  for (const id in pipes) {
    const g = pipes[id];
    let hit = false;
    if (x > g.box[0] - 12 && x < g.box[2] + 12 && z > g.box[1] - 12 && z < g.box[3] + 12) {
      for (const sg of g.segs) { for (let k = 0; k < 4; k++) if (distSeg(wheels[k][0], wheels[k][1], sg) < WHEEL[k][2] + 0.05) { hit = true; school.hitInfo = { id, k, w: [wheels[k][0], wheels[k][1]], sg: [...sg] }; break; } if (hit) break; }
    }
    if (hit) {
      if (!g.touch) {
        g.touch = true;
        sfx.thump(0.25);
        if (id === 'white') pen(32, '車輪壓到白線', 'p-white', 0);
        else if (id === 's') { if (bus.v >= 0) pen(32, '曲線進退前進壓管線', 'p-s', 0); else pen(16, '曲線進退倒車壓管線', 'p-s', 0); }
        else if (id === 'park') pen(16, '路邊停車壓管線', 'p-park', 9999);
        else if (id === 'alley') pen(16, '曲巷調頭壓管線', 'p-alley', 9999);   // 只扣一次
        else if (id === 'garage') pen(16, '倒車入庫壓管線', 'p-garage', 9999);
        else if (id === 'gear') pen(32, '換檔測試壓管線', 'p-gear', 0);
        else if (id === 'bridge') pen(32, '狹橋壓管線', 'p-bridge', 0);
        else pen(16, '坡道壓管線', 'p-ramp', 0);
      }
      g.clear = 0;
    } else if (g.touch && (g.clear += dt) > 1) g.touch = false;
  }

  // 路口轉彎的方向燈：一格一格累加朝向的變化，離開範圍時看往哪邊轉了多少
  for (let k = 0; k < TURNS.length; k++) {
    const [cx, cz, r, name] = TURNS[k], inside = Math.hypot(x + fx * 3 - cx, z + fz * 3 - cz) < r, zn = st.zones[k];
    if (inside && !zn) st.zones[k] = { t, h: bus.h, sum: 0 };
    else if (inside) {
      // 一格一格累加，迴轉 180 度才分得出左右。倒車時的轉向不算（例如倒車退出曲線進退），從倒車那裡重新算
      if (bus.v < 0) { zn.sum = 0; zn.t = t; } else zn.sum += Math.atan2(Math.sin(bus.h - zn.h), Math.cos(bus.h - zn.h));
      zn.h = bus.h;
    }
    else if (zn) {
      const side = zn.sum < 0 ? 'R' : 'L';
      if (Math.abs(zn.sum) > 0.7 && bus.v > 0.3 && st.sig[side] < zn.t - 4) pen(32, `${name}${side === 'R' ? '右' : '左'}轉未打方向燈`, 'turn' + k);
      st.zones[k] = null;
    }
  }

  // ── 各考驗項目 ──
  if (cur === 0) {
    // 曲線進退：前進通過、車尾過了出口後停車，再倒車退回車道（車頭朝前）。用曲線進退自己的座標判斷
    const [lx, lz] = toS(x, z), [flx] = toS(fax, faz), along = -fx * SS - fz * SC;   // along：車頭跟車道方向一致的程度
    const inStop = flx > S.x + 6 && lz < S.endZ + S.half + 1;                       // 出口後的停車區
    if (st.s === 0 && flx > S.x0 && Math.abs(lz) < 5) st.s = 1;
    else if (st.s === 1 && inStop && lx > S.stopX + 0.3 && still) {   // 後輪要過出口那條白線（使用者說的）才算前進完成
      st.s = 2; toast('前進完成，倒車退出', 'good'); }
    else if (st.s === 2 && lx < H && along > 0.7 && Math.abs(lz) < 14) { st.s = 3; advance(); }
    // 倒車退到入口那條白線時要打右轉方向燈（使用者更正：是入口的白線，不是出口）：後軸退到入口白線那一刻沒打（最近 6 秒內也沒打過）扣 8 分
    if (st.s === 2 && !st.sRev && bus.v < -0.1 && lx < S.x0) { st.sRev = true; if (bus.signal !== 'R' && t - st.sig.R > 6) pen(32, '曲線進退倒車未打右轉方向燈', 'srev', 9999); }
    // 中途停車：每次 8 分，最多扣兩次
    if (st.s && flx > S.x0 + 0.5 && !inStop && still) { if (!st.sStopped) { st.sStopped = true; if (++st.sStops <= 2) pen(8, '曲線進退中途停車', 'sstop', 0); } }
    else if (!still) st.sStopped = false;
    if (st.s === 0 && lx < H && lz < -14) { pen(32, '漏考：曲線進退', 'skip0'); advance(); }
  } else if (cur === 1) {
    // 路邊停車：四個輪子都停進格子裡
    if (x > EA - 1.5 && z > PARK.z0 - 3 && z < PARK.z1 + 10) st.dbg = `輪${inRect(PARK) ? '✓' : '✗'} 車身${bodyIn(PARK) ? '✓' : '✗'} 停住${still ? '✓' : '✗'}`;   // 漏考時一起顯示，方便知道是哪一項沒過
    if (!st.parked && still && inRect(PARK) && bodyIn(PARK)) {
      st.parked = true; st.parkT = t;
      toast('停妥，打左燈駛出', 'good');
      if (st.rev > 1) pen(16, '路邊停車倒車超過 1 次');
    }
    if (st.parked && x < XA2 + 1.3) { if (st.sig.L < st.parkT) pen(32, '駛出停車格未打方向燈'); advance(); }
    else if (!st.parked && onA2 && z < PARK.z0 - 8.5) { pen(32, `漏考：路邊停車（${st.dbg ?? '沒進格子'}）`, 'skip1'); advance(); }
  } else if (cur === 2) {
    // 曲巷調頭：右轉進直巷，到底左轉進南段，倒車直直退到北段，再左轉從直巷出來
    const a = ALLEY;
    if (x > a.cx - a.half && z < a.z - a.half - 1) st.armN = true;
    if (st.armN && x > a.cx - a.half && z > a.z + a.half + 1) st.armS = true;
    if (st.armN && st.armS && x < EA && Math.abs(z - a.z) < 9) { if (st.rev > 1) pen(16, '曲巷調頭倒車超過 1 次'); advance(); }
    else if (!st.armN && onA2 && z < a.z - 13) { pen(32, '漏考：曲巷調頭', 'skip2'); advance(); }
  } else if (cur === 3) {
    // 倒車入庫：往前開過車庫（留倒車的空間），倒車一次停進去，四個輪子都在車庫內
    if (x > EA - 1.5 && z > GARAGE.z0 - 3 && z < GARAGE.z1 + 10) st.dbg = `輪${inRect(GARAGE) ? '✓' : '✗'} 車身${bodyIn(GARAGE) ? '✓' : '✗'} 車頭過白線${nosePast(GARAGE) ? '✓' : '✗'} 停住${still ? '✓' : '✗'}`;
    if (!st.parked && still && inRect(GARAGE) && bodyIn(GARAGE) && nosePast(GARAGE)) {
      st.parked = true;
      toast('停妥，打右燈駛出', 'good');
      if (st.rev > 1) pen(16, '倒車入庫倒車超過 1 次');
    }
    if (st.parked && x < XA2 + 2) advance();
    else if (!st.parked && z < ZS + 1) { pen(32, `漏考：倒車入庫（${st.dbg ?? '沒進車庫'}）`, 'skip3'); advance(); }
  } else if (cur === 4) {
    // 右彎：南端半圓前面的右彎
    if (st.bendT === null && z < ZS + 4) st.bendT = t;
    if (z < RB_END[1] + 0.5 && x > XA2) { if (!signaled('R', st.bendT ?? t)) pen(32, '右彎未打方向燈'); st.bendT = null; advance(); }
  } else if (cur === 5) {
    // 左彎：南端的半圓，回正之後才是換檔的起點
    if (onB1 && z > SEND[1] + 1 && fz > 0.9) { if (!signaled('L', st.itemT) || t - st.sig.L > 1.5) pen(32, '左彎未打方向燈'); advance(); }   // 中途跳掉要補打，沒補打視為沒打
  } else if (cur === 6) {
    // 換檔穩定測試：連續換兩個檔位（原本在 1 檔要到 3 檔，原本在 2 檔要到 4 檔），依序換、離合器接上才算
    if (!(onB1 && z >= GEAR.z0) && eng.gear !== 'N' && eng.gear !== 'R') st.lastGear = +eng.gear;   // 進去之前最後掛的檔位（使用者：快過白線時就可以從 1 換 2，進去前是 1 就算 1、是 2 就算 2）
    if (onB1 && z >= GEAR.z0 && st.g0 === undefined) st.g0 = st.lastGear || +eng.gear || 1;
    if (onB1 && z >= GEAR.z0 && z < GEAR.z1 && eng.gear !== 'N' && eng.gear !== 'R' && eng.clutch < 0.4) st.gears.add(eng.gear);
    if (onB1 && z >= GEAR.z1) {
      const want = 3;   // 最後只要換到 3 檔就好（使用者說的）
      if (![...st.gears].some((gr) => +gr >= want)) pen(16, `${GEAR.z1 - GEAR.z0} 公尺內未換到 ${want} 檔`);
      else if (st.g0 === 1 && !st.gears.has('2')) pen(16, '未依序換檔');
      advance();
    }
  } else if (cur === 7) {
    if (onB1 && z > BRIDGE.z1) advance();
  } else if (cur === 8) {
    // 紅綠燈：車頭接近時變黃燈再變紅燈，停在停止線後面等綠燈。車頭不可以超過停止線
    if (st.prevNose <= LIGHT_Z && noseZ > LIGHT_Z && school.light === 'r') pen(32, '闖紅燈（車頭超越停止線）', 'redlight', 9999);
    if (still && school.light !== 'g' && noseZ > LIGHT_Z && noseZ < LIGHT_Z + 6) pen(32, '停車時車頭超越停止線', 'redlight', 9999);
    if (onB1 && faz > LIGHT_Z + 2) advance();
  } else if (cur === 9) {
    // 上坡起步：前輪停在兩條白線之間，再起步；倒退 15 公分以上扣分
    if (!st.rampStop && still && faz >= RAMP.stop0 && faz <= RAMP.stop1) { st.rampStop = true; st.rampRef = faz; toast('停妥，起步不可倒退', 'good'); }
    if (st.rampStop === true) {
      st.rampRef = Math.max(st.rampRef, faz);
      if (st.rampRef - faz > 0.15 && faz < RAMP.up1) pen(16, '上坡倒退 15 公分以上', 'roll', 9999);
    }
    if (!st.rampStop && faz > RAMP.stop1 + 0.6) { st.rampStop = 'miss'; pen(16, '未在坡道的限定範圍內停車'); }
    // 下坡不可以放空檔滑行
    st.neutT = faz > RAMP.top1 && z < RAMP.dn1 && eng.gear === 'N' && kmh > 2 ? st.neutT + dt : 0;
    if (st.neutT > 0.8) pen(32, '下坡放空檔行駛', 'neutral', 9999);
    if (onB2 && z > RAMP.dn1) advance();
  } else if (cur === 10) {
    // 左彎：北端的半圓
    if (onA1 && z < NZ + 4 && fz < -0.8) { if (!signaled('L', st.itemT) || t - st.sig.L > 1.5) pen(32, '左彎未打方向燈'); advance(); }   // 中途跳掉要補打，沒補打視為沒打
  } else if (cur === 11) {
    // 鐵路平交道：車速降到 15 公里以下，在停止線前停車察看；在平交道上不可以換檔
    if (faz < RAIL.stop + 12 && faz > RAIL.stop && kmh > 15) pen(16, '接近平交道未減速', 'railfast', 9999);
    if (still && noseZ >= RAIL.stop && noseZ < RAIL.stop + 6) st.railStop = true;
    if (st.prevNose >= RAIL.stop && noseZ < RAIL.stop) { if (!st.railStop) pen(32, '平交道未在停止線前停車察看'); }
    if (st.railGear === null && faz < RAIL.z0) st.railGear = eng.gear;
    if (st.railGear !== null && onRail && eng.gear !== st.railGear) { pen(32, '在平交道上換檔', 'railshift', 9999); st.railGear = eng.gear; }
    if (onA1 && z < RAIL.z1) advance();
  } else if (cur === 12) {
    // 行人穿越道：在停止線前停車
    if (still && noseZ >= XWALK.stop && noseZ < XWALK.stop + 6) st.walkStop = true;
    if (st.prevNose >= XWALK.stop && noseZ < XWALK.stop && !st.walkStop) pen(32, '行人穿越道未在停止線前停車');
    if (onA1 && z < XWALK.z1) advance();
  } else {
    // 終點：車頭停在終點線前 3.5 公尺內
    if (still && noseZ < FINISH + 3.5 && noseZ >= FINISH - 0.3) { toast('抵達終點', 'good'); finish(); }
    else if (noseZ < FINISH - 3) { pen(16, '未停在終點線前'); finish(); }
  }
  // 平交道、行人穿越道：停車時車頭超過停止線
  const sl = STOPS[cur];
  if (sl && still && noseZ < sl[0] && noseZ > sl[0] - 6 && !st.lineDone[cur]) { st.lineDone[cur] = true; pen(32, `${sl[1]}停車時車頭超越停止線`); }
  st.prevNose = noseZ;

  { const wa = wiperAng(); /* 別台車的雨刷不會動：按鈕只控制正在開的那台（使用者） */ }
  // 紅綠燈的燈號：車頭離停止線 15 公尺時開始變燈，黃燈 2 秒、紅燈 15 秒、綠燈 23 秒，一直循環；紅燈與綠燈時，秒數顯示在中間黃燈的位置
  if (st.lightT >= 0) st.lightT += dt;
  { const u = st.lightT < 0 ? -1 : st.lightT % 40;
    school.light = u < 0 ? 'g' : u < 2 ? 'y' : u < 17 ? 'r' : 'g';
    school.lightSec = u < 0 ? 0 : school.light === 'y' ? 0 : Math.ceil((school.light === 'r' ? 17 : 40) - u); }
  { const key = school.light + school.lightSec;
    if (key !== lightShown) { lightShown = key; const g = lightCv.getContext('2d'); g.clearRect(0, 0, 64, 64); if (school.lightSec > 0) { g.fillStyle = '#' + LAMP_OFF[1].toString(16).padStart(6, '0'); g.beginPath(); g.arc(32, 32, 31, 0, 7); g.fill(); drawLedRound(g, String(school.lightSec), school.light === 'r' ? '#ff4030' : '#00e8a8'); } lightTex.needsUpdate = true; } }
  const on = 'ryg'.indexOf(school.light), ON = LAMP_ON, OFF = LAMP_OFF;
  lampMats.forEach((m, k) => m.color.setHex(k === on ? ON[k] : OFF[k]));
}

// 回到目前這一項的起點（鍵盤 Backspace；卡住時用）。回傳後軸的世界座標與朝向
export function schoolResetPose() {
  const [x, z, h] = RESET[Math.min(school.cur, RESET.length - 1)];
  st.s = 0; st.parked = false; st.armN = st.armS = false; st.rev = 0; st.zones = {}; st.bendT = null; st.itemT = app.time;
  return { x: x + OX, z: z + OZ, h };
}

// 目前這一項的名稱、目標位置（場地座標）與操作提示
export function schoolInfo() {
  const cur = Math.min(school.cur, ITEMS.length - 1), z = bus.z - OZ, faz = z + Math.cos(bus.h) * dims.wb;
  let hint = '';
  if (!st.started) hint = '打左燈起步';
  else if (cur === 0) hint = st.s === 0 ? '打右燈，右轉進曲線進退' : st.s === 1 ? '不碰黃色壓管，倒到出口白線' : bus.signal === 'R' ? '沿原路倒車退出' : '退出時打右燈';
  else if (cur === 1) hint = st.parked ? '打左燈駛出' : z > PARK.z1 + 10 ? '順著左偏往前' : '開過車格，打右燈倒車入庫';
  else if (cur === 2) hint = !st.armN ? '右轉進巷，到底左轉' : !st.armS ? '直直倒車到另一頭' : '左轉開出，打右燈右轉';
  else if (cur === 3) hint = st.parked ? '打右燈駛出' : '開過車庫，打右燈倒車入庫';
  else if (cur === 4) hint = '直行';
  else if (cur === 5) hint = '打左燈，左彎';
  else if (cur === 6) hint = '連換 2 檔（1→3、2→4）';
  else if (cur === 7) hint = '輪子走黑管中間';
  else if (cur === 8) hint = school.light === 'r' ? '紅燈停' : school.light === 'y' ? '黃燈，準備停' : school.lightSec > 0 && school.lightSec <= 5 ? '綠燈快完了，可以停' : '綠燈行';
  else if (cur === 9) hint = st.rampStop === true ? (faz < RAMP.up1 ? '放離合器到車身抖，再放煞車' : '下坡不要放空檔') : '輪子走黑管中間，停在兩條白線間';
  else if (cur === 10) hint = '打左燈，左彎';
  else if (cur === 11) hint = '減速到 15 以下，過停線';
  else if (cur === 12) hint = '停在停止線前';
  else hint = '車頭停在終點線前';
  const v = vis(cur);
  return { n: shown(v), total: ITEMS.length - NOSHOW.size, name: ITEMS[v], target: TARGET[v], hint };
}