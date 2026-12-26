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
import { localGlow, visorGlow } from './lamp-glow.js';
import { body, rect as block } from './collide.js';
import { THREE, scene, lambert, basic, boxGeo, vcMat, winMat, mergeStatic, fixGlassSides, indexGeometry, ledFace, wallGeometry, drawLedRound, LAMP_ON, LAMP_OFF, HOUSING, boardGeo, pxUV, roundRect } from './world.js';
import { getTurf, asphalt, roadMaterial, grassMaterial, groundUV, vehicleShade } from './scenery.js';
import { packGeometry, packMerged } from './geometry-pack.js';
import { cellCull } from './cells.js';
import { buildBus, SCHOOL_BUS } from './busmodel.js';
import { MARK_LAYER, markOffset } from './markings.js';
import { bus, eng, game, app, wiperAng, input } from './state.js';
import { toast } from './ui.js';
import { glowing } from './environment.js';
import { sfx } from './audio.js';
import { signalTurned } from './signals.js';

export const OX = -1500, OZ = 0;
const PI = Math.PI;

// ───────── 車道中線 ─────────
const LANE = 3.5, H = LANE / 2;          // 車道寬：照衛星圖量的白線間距 3.5 公尺（2026-12-01 使用者選照衛星圖；原本 5.5）
// 項目那一段（路邊停車、曲巷、車庫）車道加寬到 7.75 公尺（往左加寬；右邊線接著項目的入口不動）：
// 5.5 公尺的話，12 公尺的車倒車入庫、路邊停車、出曲巷時車頭一定會甩過左邊的白線；倒車入庫時內側後輪也會切過車庫旁的邊線。寬度是自訂的
const HL2 = 3.45;   // 項目那一段車道左邊線離中線的距離：項目路（槽化雙線到各項目的安全島）衛星圖量約 5.2 公尺寬，右半邊仍是 H
// 2026-12-01 照衛星圖（轉正後量的）：北邊這半（起終點那條、坡道那條）兩條路越往北越往西偏約 0.8 度（衛星圖量到兩條都偏約 1 公尺；使用者：下坡也有點往右）
const DA = 1.97 * PI / 180, DB = 0.8 * PI / 180, ZN = 107.08, RN = 10.0, XB2T = 22.26;   // DA、DB：起終點那條路、坡道那條路越往北越往西偏的角度；ZN：北端半圓圓心的 z（衛星圖：安全島圓頭內線半徑約 7.95）；RN：半徑；XB2T：坡道那條路在 ZN 的中線
const NORTH_OPS = [['L', RN, PI + DA - DB]], NE = path(XB2T, ZN, DB, NORTH_OPS).at(-1), NEX = NE[0], NZ = NE[1];   // 北端半圓的出口（起終點那條路的北端）
const xA1 = (z) => NEX - (NZ - z) * Math.tan(DA), xB2 = (z) => XB2T - (ZN - z) * Math.tan(DB);   // 兩條斜一點點的路在 z 處的中線
const Z0 = 45.74;   // 起點左偏開始的地方
const XA1 = xA1(Z0), XA2 = 20.95;                // 項目路 17.5（槽化雙線）～22.7（安全島）
const XB1 = 14.78, XB2 = xB2(72);                // 換檔那條路白線約 13～16.75；紅綠燈前往西偏 6 公尺（衛星圖：z 10～26）。XB2 是坡道那一段的中線（坡道是直的，取坡道中間）
// 從 (x, z) 朝 h 出發，依序接直線 ['S', 長度] 與圓弧 ['L' 或 'R', 半徑, 角度]，每 0.5 公尺一點：[x, z, h]
function path(x, z, h, ops) {
  const out = [[x, z, h]];
  for (const op of ops) {
    if (op[0] === 'S') {
      const n = Math.max(1, Math.ceil(op[1] / 0.5));
      for (let k = 1; k <= n; k++) out.push([x + Math.sin(h) * op[1] * k / n, z + Math.cos(h) * op[1] * k / n, h]);
    } else {
      const [t, R, ang] = op, s = t === 'L' ? 1 : -1, cx = x + s * R * Math.cos(h), cz = z - s * R * Math.sin(h);
      const n = Math.max(2, Math.ceil(ang * R / Math.min(0.5, R * 0.04)));   /* 小半徑的彎點取密一點，線才順 */
      for (let k = 1; k <= n; k++) { const hh = h + s * ang * k / n; out.push([cx - s * R * Math.cos(hh), cz + s * R * Math.sin(hh), hh]); }
    }
    [x, z, h] = out[out.length - 1];
  }
  return out;
}
// 左偏：先左彎再右彎，橫移 7 公尺（紅綠燈後那一個）
// 跟東邊車道起點那個左偏同一種做法：一條斜 25 度的直線，兩頭用半徑 15 的小弧接（衛星圖與相對位置圖：紅綠燈就在這個左偏的開頭）
const JA = 24.44 * PI / 180, JR = 23.7, JB0 = 7.01;
const JLS4 = (() => { let l = 1; for (let it = 0; it < 30; it++) { const e = path(XB1, JB0, 0, [['L', JR, JA], ['S', Math.max(0, l)], ['R', JR, JA - DB]]).at(-1); l += (xB2(e[1]) - e[0]) / Math.sin(JA); } return Math.max(0, l); })();
const JOG0 = [['L', JR, JA], ['S', JLS4], ['R', JR, JA - DB]], JOG_LEN = path(XB1, JB0, 0, JOG0).at(-1)[1] - JB0, JOG = JOG0;   /* 2026-12-01 照衛星圖：紅綠燈前那一段在 z 10～26 往西偏約 6 公尺，偏完朝向跟著北邊那條路（DL）；JLS4 算好讓終點剛好在 xB2 上 */   // 紅綠燈後不再橫移（影片 15:50：停在燈前時路很寬，兩條線往坡道收攏、沒有 S 形），長度維持原本那一段（整個場地的位置都從這個長度算出來）
const FIL_G = 3;                         // 車庫入口的圓角半徑（影片 12:48～13:00、照片 倒車入庫/2、3、4：車道右邊線在車庫口彎進去的弧很大，不是小圓角）
const FIL = 4.5, FIL_S = 2.5;                // 入口轉角的圓角半徑（曲線進退要從 5.5 公尺寬的車道右轉近 100 度進去，用大一點的）
// 起點出去的左偏：一條斜 15 度的直線，兩頭用半徑 15 的小弧接到直線車道，橫移 10 公尺。曲線進退的入口接在這條斜線的右邊（偏後段，
// 前面留一段讓車子先左偏再右轉進去），倒車退出來後順著同一條斜線往前
const JA2 = 33.8 * PI / 180, RJ2 = 14;   /* 起點左偏：衛星圖量到斜線 35 度 */
// 紅綠燈後的左偏從 z = 20 開始（紅綠燈停止線在它前面 6 公尺）。東邊那一側整個往南平移，讓曲線進退的開頭（入口的白線）
// 跟這個左偏的結束並排（使用者說的）：Z0 是起點左偏開始的地方，D 是比原本（Z0 = 100）往南移了多少
// JB0（紅綠燈前偏移的起點）在上面   // 紅綠燈後的左偏從這裡開始（比停止線早 13 公尺先彎，兩條線的弧都放大，使用者手畫的紅線：早點先彎、再滑順一些）
const Z0_OLD = 0 && (() => {   // 2026-12-01 對衛星圖：南北位置本來就跟衛星圖差不多，車道往東西挪之後固定在原本的值（不再由曲線進退的入口反推）
  const l = path(XA1, 0, PI, [['L', RJ2, JA2]]), d = path(...l.at(-1), [['S', LD]]);
  const se = d[Math.round(d.length * 0.5)][1] - (H + FIL_S) * Math.sin(JA2);   // 起點左偏從 z = 0 開始時，曲線進退入口白線的 z
  return JB0 + JOG_LEN - se - 9;   // 再往南 9 公尺：不然東邊車道左邊線（加寬後）跟西邊車道的左偏會交錯
})();
const D = 100 - Z0;
const FINISH = 48.9;   /* 2026-12-01 照衛星圖：終點線在左偏剛開始的地方（原本 Z0 + 3）；使用者在疊圖上畫的位置再往行人穿越道那邊 0.7（48.2 → 48.9） */                   // 終點線（也是起點：車頭停在線前）
// 北端的位置：行人穿越道、平交道都縮短到跟衛星圖差不多（終點到穿越道約 17 公尺、到平交道約 31 公尺）
// ZN（北端半圓圓心）在上面   // 北端半圓的圓心（衛星圖：安全島圓頭中心）
const LIGHT_Z = 21;                 // 紅綠燈的停止線：在左偏的開頭（使用者：紅綠燈在左偏的地方、不是直行的地方）
// 南端：右彎 60 度（半徑 25，使用者要彎得圓順一點），再接一個左彎的半圓（240 度）直接接到對面的直線，中間不再回正，整個往左移 22 公尺。
// 北端：下坡後直接一個半徑 11 的半圓接到平交道那條直線，前後都沒有彎。
// 左彎的半徑算出來剛好接得上（約 23 公尺）；終點比起點往前約 42 公尺。
const TH = 31.38 * PI / 180, RL = 10.53;   // 南端半圓半徑 11.5（影片 倒車入庫/10：半圓很大，內側一大片空地；衛星圖外緣半徑約 14 公尺，所以車道外緣約 14.3），右彎的半徑反過來算
const RBR = 4.75;   // 南端右彎的半徑（2026-12-01 對衛星圖：右彎 30 度後沿著島的斜邊直走一段，再繞半圓；RB 是那段直線的長度，算出來剛好接到換檔那條直線）
const bulbOps = (B) => [['R', RBR, TH], ['S', B], ['L', RL, PI + TH]];
const RB = (() => {
  let lo = 3, hi = 60;
  for (let k = 0; k < 50; k++) { const m = (lo + hi) / 2, e = path(0, 0, PI, bulbOps(m)).at(-1); if (-e[0] < XA2 - XB1) hi = m; else lo = m; }
  return (lo + hi) / 2;
})();
// 換檔 30 公尺（起點在半圓出口後 10 公尺）、狹橋 10 公尺，中間與紅綠燈前各留 10 公尺：從紅綠燈往回推出南端半圓的位置
const GEAR_LEN = 45, BRIDGE_LEN = 11;   // 換檔 39、狹橋 11 公尺（衛星圖／示意圖按 5.6 像素／公尺量的）

// 北端：兩段半徑不同的圓弧（蛋形、不是正半圓，教練說的）。第一段半徑 11、轉 75 度，第二段半徑算出來剛好接到對面的車道
// 北端：半徑 RN 的半圓（衛星圖：安全島圓頭是正圓）   // 北端半圓比原本再小一些（第二段半徑 6.2→5.9），內側白線往內讓出 0.9 公尺（NW），所以還是不太容易壓線（使用者：看影片，那邊相對不容易壓線但比目前再小一些）
// NORTH_OPS 在上面
// NZ（北端半圓出口的 z）在上面   // 出彎的位置（比 ZN 往北一點）
const PIECES = {
  a1: path(NEX, NZ, PI + DA, [['S', (NZ - Z0) / Math.cos(DA)]]),                 // 平交道、行人穿越道、終點線那一段
};
PIECES.jogL = path(...PIECES.a1.at(-1), [['L', RJ2, JA2 - DA]]);
const LD = (PIECES.jogL.at(-1)[0] - XA2 - RJ2 * (1 - Math.cos(JA2))) / Math.sin(JA2);
PIECES.diag = path(...PIECES.jogL.at(-1), [['S', LD]]);   // 曲線進退的入口在這一段
PIECES.jogR = path(...PIECES.diag.at(-1), [['R', RJ2, JA2]]);
const SC = Math.cos(35 * PI / 180), SS = Math.sin(35 * PI / 180), SM0 = PIECES.diag[Math.round(PIECES.diag.length * 0.5)], SM = [29.3501, 27.041, SM0[2]];   /* 曲線進退座標原點固定在擬合時的位置（斜線上） */   // 曲線進退入口：斜線中點往前 1.78 公尺（照使用者畫的衛星圖擬合）
const W = (lx, lz) => [SM[0] + lx * SC + lz * SS, SM[1] - lx * SS + lz * SC];
const toS = (x, z) => [(x - SM[0]) * SC - (z - SM[1]) * SS, (x - SM[0]) * SS + (z - SM[1]) * SC];
// 曲線進退（2026-12-01 照使用者在衛星圖上畫的安全島擬合）：入口垂直於斜線、沒有直線，先左彎（半徑 R1、轉 t1），再右彎（半徑 R2、轉 t2），
// 兩個彎都不是完整的半圓（使用者：不是完全半圓、但是圓弧）；盡頭白線就在第二個彎的終點，後面 BOX 公尺用緣石圍起來。
// 曲線進退自己的座標：lx 往車道右邊、lz 往車道後方；出口另有一組座標 E(u, v)：u 沿出口方向、v 往出口左邊（跟入口的 +lz 同側）
const S = (() => {
  const half = 2.7, z = 0, RE = 3.19 /* 斜線那一段路右邊線離中線的距離（= W_DG） */, x0 = RE + FIL_S, x = 10.2, R1 = 9.5, R2 = 9.5, t1 = 115 * PI / 180, t2 = 115 * PI / 180, BOX = 8 /* 2026-12-02 使用者在疊圖畫的紅線、再縮一點點：盡頭安全島在第二個彎終點後 8（出口白線到安全島約 9.7；先前 8.5、9.6） */, LU = -1.7 /* 出口白線＋黑管在第二個彎終點前 1.7（彎道末段、跟原本的線平行；使用者畫的），所以白線到安全島約 11.3 */;   /* 2026-12-01 使用者在衛星圖上重畫安全島（使用者畫線-曲線進退安全島.png）：兩個彎一樣（左右彎同半徑、同角度），照畫的緣石擬合（平均差約 0.5 公尺）：入口直線到 x 9.35（再加 0.85，S 往上 0.7 公尺，下緣緣石才不會壓到路邊停車後面的緣石）、半徑 9.5、各轉 115 度。之前的版本：原本 5.71、14.35／7.76、105.6／101.7 度；一樣高版本 11.5、10.5、114.5 度 */
  const c1 = [x, z - R1], a1e = PI / 2 - t1, c2 = [c1[0] + (R1 + R2) * Math.cos(a1e), c1[1] + (R1 + R2) * Math.sin(a1e)], a2s = a1e + PI, a2e = a2s + t2;
  const P2 = [c2[0] + R2 * Math.cos(a2e), c2[1] + R2 * Math.sin(a2e)], ph = t2 - t1, e = [Math.cos(ph), Math.sin(ph)], n = [-Math.sin(ph), Math.cos(ph)];
  const E = (u, v) => [P2[0] + u * e[0] + v * n[0], P2[1] + u * e[1] + v * n[1]];
  const toE = (lx, lz) => { const dx = lx - P2[0], dz = lz - P2[1]; return [dx * e[0] + dz * e[1], dx * n[0] + dz * n[1]]; };
  const arcs = (off, step = 0.5) => [...arcPts(c1, R1 + off, PI / 2, a1e, step), ...arcPts(c2, R2 - off, a2s, a2e, step)];   // off = +half 是入口 +lz 那一側
  // 入口白線（加黑管）不在路口，而是進去 LE 公尺、已經在第一個彎上（照片 曲線進退/8：緣石先開始，黃線從白線之後才有；使用者：進去的黑線應該在裡面一點）
  const LE = 3.5 /* 2026-12-01 使用者畫的位置：再往入口（路口）出去一點，5 → 3.5 */, aE = PI / 2 - Math.max(0, LE - (x - x0)) / R1, XE = LE <= x - x0 ? x0 + LE : c1[0] + R1 * Math.cos(aE), aOf = (off) => Math.acos(Math.max(-1, Math.min(1, (XE - c1[0]) / (R1 + off)))), inP = (off) => (XE <= x ? [XE, z + off] : [XE, c1[1] + (R1 + off) * Math.sin(aOf(off))]);   /* 白線落在進去的直線段上時（使用者畫的位置，離路口 LE），就在 lx = x0 + LE */   /* 2026-12-01 使用者：入口白線要跟入口（路口）平行。白線改成 lx = XE 的直線（跟入口開口同方向），兩端落在兩條黃線上；黃線、黑管從白線的端點開始 */
  const arcsFrom = (off, step = 0.5) => [...(XE < x ? [[XE, z + off]] : []), ...arcPts(c1, R1 + off, XE < x ? PI / 2 : aOf(off), a1e, step), ...arcPts(c2, R2 - off, a2s, a2e, step)];   // 白線在直線段上時，黃線從白線先直直接到彎道起點
  const cutU = (pts) => { const o = []; for (let k = 0; k < pts.length; k++) { const u = toE(...pts[k])[0]; if (u <= LU) { o.push(pts[k]); continue; } if (k > 0) { const u0 = toE(...pts[k - 1])[0], t = (LU - u0) / (u - u0); o.push([pts[k - 1][0] + (pts[k][0] - pts[k - 1][0]) * t, pts[k - 1][1] + (pts[k][1] - pts[k - 1][1]) * t]); } break; } return o; };   // 黃線、黑管只畫到出口白線
  return { half, RE, x0, x, z, R1, R2, t1, t2, c1, c2, a1e, a2s, a2e, P2, e, n, E, toE, arcs, BOX, LU, cutU, LE, aE, inP, arcsFrom };
})();
// 曲線進退的南端（曲線進退在車道的右邊，路邊停車、曲巷、車庫要排在它的南邊）：往南依序留 5 公尺、路邊停車 14、間隔 15、曲巷、車庫、最後 24 公尺給南端的右彎與半圓
const SFARZ = Math.min(...[...S.arcs(S.half, 1), ...S.arcs(-S.half, 1), S.E(S.BOX, 0)].map((p) => W(...p)[1]));
const GZ0 = -57.25, ZS = -75.4;   // 車庫中心照使用者畫的衛星圖；南端右彎從車庫往南 21 公尺開始（倒車入庫前要有空間）                   // 南端半圓在東邊車道的起點
PIECES.a2 = path(...PIECES.jogR.at(-1), [['S', PIECES.jogR.at(-1)[1] - ZS]]);
PIECES.south = path(...PIECES.a2.at(-1), bulbOps(RB));
PIECES.b1 = path(...PIECES.south.at(-1), [['S', JB0 - PIECES.south.at(-1)[1]]]);
PIECES.jogB = path(...PIECES.b1.at(-1), JOG);
const LP = PIECES.jogB.find((p) => p[1] >= LIGHT_Z) ?? PIECES.jogB.at(-1);   // 停止線所在的車道中心點與朝向
const LPt = (u, a) => [LP[0] + u * Math.cos(LP[2]) + a * Math.sin(LP[2]), LP[1] - u * Math.sin(LP[2]) + a * Math.cos(LP[2])];   // u：往右（往北開時是西邊）為負、往左為正；a：往前
PIECES.b2 = path(...PIECES.jogB.at(-1), [['S', (ZN - PIECES.jogB.at(-1)[1]) / Math.cos(DB)]]);
PIECES.north = path(...PIECES.b2.at(-1), NORTH_OPS);
export const CENTER = Object.values(PIECES).flat();
const SB_N = Math.max(2, Math.ceil(TH * RBR / Math.min(0.5, RBR * 0.04)));   /* 南端右彎有幾個點（跟 path() 的取點一樣） */
const RB_END = PIECES.south[SB_N];   // 南端右彎結束的地方
const SEND = PIECES.south.at(-1);                         // 南端半圓接到換檔那條直線的地方
const zExt = CENTER.map((p) => p[1]), xExt = CENTER.map((p) => p[0]);
export const BOUND = { x0: Math.min(...xExt) - H - 4, x1: 52, z0: Math.min(...zExt) - H - 4, z1: Math.max(...zExt) + H + 4 };

// ───────── 各項目的位置（場地座標）─────────
const EA = XA2 + H;                      // 項目那一段車道的右邊線（路邊停車、曲巷、車庫的入口都接在這條線上）
// 曲線進退：從左偏中段的斜直線右轉進去，先左彎半圓、再右彎半圓，出口後是停車區。
// 壓管半徑用官方大客車規格（外 11.85、內 6.65）等比例放大 1.15 倍：官方尺寸對 12 公尺的車左右只剩約 0.3 公尺。
// 曲線進退用自己的座標畫：原點在斜直線六成的地方，lx 往車道右邊、lz 往車道後方（跟車道垂直、平行）；W() 換成場地座標，toS() 反過來
export const SFRAME = { W, toS, S };
export const ISSUES = [];   // 場地自我檢查發現的問題（線碰到安全島）
// 車庫中心 GZ0 在上面（ZS 旁邊）                                                        // 車庫中心：離南端半圓 24 公尺（留給倒車進去前的空間）
const GARAGE = { x0: EA, x1: EA + 11.25,   /* 深 11.25（2026-12-02 使用者：安全島不動、格子縮短 0.25，尾端黑管到安全島跟路邊停車一樣 4.25）；原本 11.5：教練車加長到 10.2 後仍留 1.3 */ z0: GZ0 - 2.0, z1: GZ0 + 2.0 };   // 車庫：寬 4.0（使用者：後照鏡照片看起來沒那麼寬）、深 10.5（車長 9.2 加 1.3）
const AL_DOWN = 0.85, ALZ = -34.5, ALLEY = { z: ALZ, half: 3.5, cx: 35.15 - AL_DOWN, n: -44.9, s: -24.1 };   /* AL_DOWN：2026-12-02 使用者在疊圖畫的線：T 字上半部整個往下（往車道）移到原本上緣黃線的位置，直巷變短 */   /* 2026-12-01 使用者：北段先加長，跟南段一樣從直巷邊算起 6.9（北端 −43.4 → −44.9），T 字對稱 */   /* 2026-12-01 使用者畫的衛星圖：橫巷的黑管兩端在 z −43.4、−24.1（原本 ±11 太長），外面的安全島照原本離管尾 2.2 公尺 */   // 2026-12-01 位置照使用者畫的衛星圖（橫巷中心 x 35.15、z −34.5），大小維持原本   // 橫巷南端離車庫至少 3 公尺（項目之間不可以重疊）   // 曲巷：寬 7、直巷長 10、橫巷 19（相對位置圖：曲巷橫條約 17 公尺，倒車退得進去的最短是 19，所以取 19；使用者說項目之間的距離太短）
const GAR_END = (GARAGE.x1 + 0.85 + ALLEY.cx + AL_DOWN + ALLEY.half + 0.85) / 2 - AL_DOWN;   // 2026-12-02 曲巷往下移多少，這裡也下移多少（使用者）   // 倒車入庫尾端安全島緣石的 x：貼近格子（離黑管 0.85）與 T 字上緣緣石的中間
const PARK_BACK = 1.5;   // 格子靠安全島那一側的黃線到安全島緣石（2026-12-02 格子縮成 4 公尺，緣石位置不動）
   // 格子後面（靠安全島那邊）黃線到安全島緣石的距離（2026-12-02 格子縮成 4 公尺，緣石位置不動）
const PARK = { x0: EA, x1: EA + 4 /* 2026-12-02 使用者：比印象中寬，4.65 → 4。 2026-12-02 5 → 4.65：後面離安全島改成跟車頭那端一樣 GAP 之後，緣石才不會跟曲線進退 S 的下緣緣石重疊（使用者選停車格窄一點） */, dN: 5, z0: -14.7, z1: -14.7 + 13, slant: 0 }   /* z1：2026-12-02 使用者：現在太好停，看照片（曲線進退 14、15，旁邊小貨車比例）推估格長約 13 公尺（原本 16.4）；車頭那端不動，尾端黑管與安全島一起往車頭移 */
const PARK_ISL = PARK.z1 - 0.25 + (GAR_END - GARAGE.x1);   // 路邊停車北端（車尾那頭）安全島緣石的 z：尾端黑管到安全島跟倒車入庫一樣;   /* 2026-12-01 教練車加長到 10.2：格子 11.5 → 14.5（南邊多 2、北邊多 1），一次倒車才進得去（一般要車長的 1.3～1.4 倍；官方數字沒查到） */   // 2026-12-01 位置照使用者畫的衛星圖（中心 z −7），大小維持原本   // 長方形：寬 5、長 11.5（使用者說的「頭窄尾寬」是指安全島離黃線的距離：車頭近、車尾遠，不是格子的形狀）   // 路邊停車區：寬 5、長 11.5（車長 9.2 加 2.3），與曲線進退南端至少隔 5 公尺；照片是一大塊空地、外框是黃線
// 曲巷（T 字）：右轉進直巷（朝東），盡頭是北南向的橫巷。左轉進南段、倒車退到北段、再左轉從直巷出來、出巷右轉

   // 車庫：寬 4.5、深 13，開口朝西（車道那一側）
const GZ = (GARAGE.z0 + GARAGE.z1) / 2;
const GEAR_SH = 1.8;   /* 2026-12-02 使用者在疊圖畫綠線：換檔起點往前（北）移，起點 −77.7（先估 4 太多），終點跟著移（長度仍 45） */
const GEAR = { z0: ALLEY.z - GEAR_LEN + GEAR_SH, z1: ALLEY.z + GEAR_SH };   // 直線換檔（使用者 2026-11-29）：終點線在曲巷 T 字的中間，起點往回退，長度照官方 45 公尺；狹橋位置另外從紅綠燈往回推（下一行）   // 換檔、狹橋位置從紅綠燈往回推（南端半圓放大後 SEND 往南移了，不再從 SEND 往北推，不然狹橋離紅綠燈太遠）；   // 往北移：最後一條白線在曲巷中間偏北一點（相對位置圖：最後那條線在曲巷橫條中心北邊約 2 公尺）
const SLACK = Math.max(0, (LIGHT_Z - 8) - (GEAR.z1 + 10 + BRIDGE_LEN + 10));   // 換檔到紅綠燈之間多出來的距離，平均分給兩個空隙                                 // 換檔穩定測試：45 公尺內依序換到 3 檔（官方）
const BRIDGE = { z0: LIGHT_Z - 34, z1: LIGHT_Z - 34 + BRIDGE_LEN };                                 // 狹橋
// 狹橋與坡道的黑管：共四條，左右各兩條夾出一條輪道，輪子剛好過得去（輪道寬 1.2 公尺；後軸雙輪一組約 0.6 公尺寬）。數字是離中線的距離
const TRACK = [0.29, 1.64];   /* 2026-12-01 輪距改窄後重算：照片比例（中間兩根各離中線約 6.5%、外面兩根約 37%）× 車道 4.4 */
// 狹橋、坡道那一段車道往外側（工廠那一邊）加寬到 LANE_W（2026-12-01 使用者：照實際照片算路寬；照片 狹橋/1、上坡起步/3 量的比例：外管到白線約 12～15%、
// 每邊輪道約 30%、中間兩根之間約 13%，輪道要對準大客車輪子（中心離車身中線 1.15）→ 車道約 5.2；2026-12-01 輪距照真實大客車改窄後（兩軸輪胎合起來約離中線 0.71～1.19，中心 0.95）重算 → 4.4）。靠槽化線／安全島那一側不動，所以兩段的中心往外移
const LANE_W = 4.4, BXC = XB1 + 1.78 - LANE_W / 2, RXC = XB2 + 1.85 - LANE_W / 2, rxc = (z) => xB2(z) + 1.85 - LANE_W / 2;   /* rxc(z)：坡道那條路在 z 的車道中心（路斜 DB，坡道、黑管、牆、橫線都要跟著斜，左右才會一樣距離；2026-12-01 使用者：最左最右黑管離白線要一樣） */   // 1.78、1.85：換檔那條、坡道那條靠內側的半寬（= W_BL、W_N）   /* 2026-12-01（使用者）：中間兩根離得很近，外面兩根離中間比較遠，中間留給輪子（輪子中心離車身中線約 1.15、後輪雙胎寬約 0.6）；外面兩根不貼著車道邊線 */
const RAIL = { stop: 93.7, z0: 87.7, z1: 84.7, bar0: 5.1, bar1: 2.8 };   /* 2026-12-01 使用者在衛星圖上標的（使用者畫線-平交道.png、使用者畫線-平交道與行人穿越道.png）：停止線 93.7，地上黃色長條那一塊在 88.6～90.9（停止線往前 bar1～bar0）；原本 97、長條 92.4～94.2 */   /* 2026-12-01 照衛星圖：鐵軌那一塊在 z 88～91 */   // 停止線離北端的彎要有 12 公尺以上的直線，車身才來得及打直                      // 鐵路平交道：停止線、鐵軌範圍（往南開，z 越來越小）。鐵軌到行人穿越道停止線約 29 公尺
const XWALK = { stop: 64, z0: 62.6, z1: 59.7, pre: 8.3 };   /* 2026-12-01 使用者標的（使用者畫線-平交道與行人穿越道.png）：斑馬線 59.7～62.6、停止線 64、前面那條黑管 72.3（停止線往後 pre，原本 15） */   /* 2026-12-01 照衛星圖：斑馬線在 z 59.5～62 */   // 起點時車尾在終點線後約 9.5 公尺，斑馬線要在車尾之外                     // 行人穿越道
// 坡道：坡度 15%（使用者指定），坡長照大新店衛星圖上的坡道（約一個車身長）估 12 公尺，所以高 1.8 公尺。
// 上坡的起點在對面車道行人穿越道停止線與終點線的正中間（使用者說的）
const RUP = 59.0;   /* 坡道起點（原本 56.1）：2026-12-01 使用者標的坡頂橫線在 73 左右，整個坡（含兩側安全島）往前移 2.9 */
// 坡道縮短到約 20 公尺（示意圖上坡道標線只有十幾公尺）：上坡 8、平台 4、下坡 8
const RAMP = { up0: RUP, up1: RUP + 14, top1: RUP + 18, dn1: RUP + 32, grade: 0.15, half: 2.65 /* 2026-12-01 坡道兩側的牆（安全島）在白線（±LANE_W/2 = 2.2）外面約 0.45 公尺（照片 上坡起步/3） */ };   // 上坡 14、平台 4、下坡 14 公尺（使用者：看其他照片坡太短）
RAMP.stop0 = RAMP.up1 - 4; RAMP.stop1 = RAMP.up1 - 2;            // 前輪要停在這兩條白線之間
export const START = { x: xA1(FINISH + SCHOOL_BUS.zf + 0.3), z: FINISH + SCHOOL_BUS.zf + 0.3, h: PI + DA };   /* 朝向跟西邊那條路一樣斜（DA），車子才跟白線平行（2026-12-01 使用者）；車頭在終點線前 0.3（照教練車長度算） */           // 起點（後軸位置與朝向；朝南）：車頭（後軸前 6.6 公尺）剛好在終點線前 0.3 公尺

// 坡道上某一點的地面高度
export function groundY(x, z) {
  if (Math.abs(x - rxc(z)) > RAMP.half || z <= RAMP.up0 || z >= RAMP.dn1) return 0;
  const top = (RAMP.up1 - RAMP.up0) * RAMP.grade;
  return z < RAMP.up1 ? (z - RAMP.up0) * RAMP.grade : z <= RAMP.top1 ? top : (RAMP.dn1 - z) * top / (RAMP.dn1 - RAMP.top1);
}

// ───────── 線（車輪壓到就扣分）：白線是車道邊線；壓管一般是黃色，狹橋與坡道的是黑色 ─────────
const pipes = {};
const CURBSEGS = [];   // 安全島的緣石線段 [x0, z0, x1, z1, 緣石編號, 是否為坡道側牆]：緣石可以壓上去（curbLift），側牆擋輪胎（schoolBlocked）；車身離地比緣石高，從上面懸空過去
const WHITE = [], YELLOW = [], BLACK = [], GREEN = [], GREY = [], DECK = [], ASPHALT = [];
// 沿著折線鋪一條平貼地面的帶子
const PAINT_Y = 0.012;
function ribbon(list, pts, w, y = PAINT_Y) {
  const ay = typeof y === 'function' ? y : () => y;
  for (let k = 0; k + 1 < pts.length; k++) {
    const [ax, az] = pts[k], [bx, bz] = pts[k + 1], len = Math.hypot(bx - ax, bz - az);
    if (len < 1e-6) continue;
    const nx = -(bz - az) / len * w / 2, nz = (bx - ax) / len * w / 2;
    const a = [ax + nx, ay(ax + nx, az + nz), az + nz], b = [bx + nx, ay(bx + nx, bz + nz), bz + nz];
    const c = [bx - nx, ay(bx - nx, bz - nz), bz - nz], d = [ax - nx, ay(ax - nx, az - nz), az - nz];
    list.push(...a, ...b, ...c, ...a, ...c, ...d);
  }
}
const fill = (list, x0, z0, x1, z1, y = 0.02) => list.push(x0, y, z0, x0, y, z1, x1, y, z1, x0, y, z0, x1, y, z1, x1, y, z0);
function arcPts(c, r, a0, a1, step = 0.5) {
  const n = Math.max(2, Math.ceil(Math.abs(a1 - a0) * r / Math.min(step, Math.max(0.05, r * 0.04)))), pts = [];   /* 小半徑的弧點取密一點（每點約 2.3 度），黃線、緣石才順 */
  for (let k = 0; k <= n; k++) { const a = a0 + (a1 - a0) * k / n; pts.push([c[0] + Math.cos(a) * r, c[1] + Math.sin(a) * r]); }
  return pts;
}
// id：扣分時用哪一組（'white' 是車道邊線）
function addPipe(id, pts, list = YELLOW, y = PAINT_Y, w = 0.16) {
  const g = (pipes[id] ||= { segs: [], box: [1e9, 1e9, -1e9, -1e9], touch: false, clear: 0 });
  for (let k = 0; k + 1 < pts.length; k++) g.segs.push([pts[k][0], pts[k][1], pts[k + 1][0], pts[k + 1][1]]);
  for (const [x, z] of pts) { g.box[0] = Math.min(g.box[0], x); g.box[1] = Math.min(g.box[1], z); g.box[2] = Math.max(g.box[2], x); g.box[3] = Math.max(g.box[3], z); }
  ribbon(list, pts, w, y);
}
const edge = (pts) => addPipe('white', pts, WHITE, PAINT_Y, 0.15);
const line = (pts, w = 0.14) => ribbon(WHITE, pts, w);   // 停止線、起點線這類橫跨車道、要開過去的線：不算壓線
const rect = (x0, z0, x1, z1) => [[x0, z0], [x1, z0], [x1, z1], [x0, z1], [x0, z0]];
const inBox = (x, z, r) => x > r[0] && x < r[2] && z > r[1] && z < r[3];

// 車道的兩條邊線：中線往左右各偏半個車道寬。項目的入口、曲線進退對面的空地、換檔區（兩側本來就是壓管）不畫
const CUTS = [
  [EA - 1, PARK.z0 - PARK.slant, EA + 1, PARK.z1 + PARK.slant],
  [EA - 1, ALLEY.z - ALLEY.half - FIL, EA + 1, ALLEY.z + ALLEY.half + FIL], [EA - 1, GARAGE.z0 - FIL_G, EA + 1, GARAGE.z1 + FIL_G],
  [XB2 - 4.5, RAMP.up0 - 0.3, XB2 + 4, RAMP.dn1 + 0.3],   // 坡道段的邊線由坡道自己畫（要跟著坡度），車道的邊線在這裡切掉，不然會兩條並排
];
// 左邊線離中線多遠：項目那一段（左偏之後到南端半圓）是 HL2；南端在右彎的弧上漸漸收回一般寬度（在直線上收的話，直線跟右彎接起來會多一個折角）
const ZJ = PIECES.a2[0][1];
// 北端半圓（半徑 11）的內側加寬 1.5 公尺（彎道加寬；12 公尺的車在這麼小的彎內輪差將近 2 公尺），前後 6 公尺漸漸接回
const NW = 0;   // 北端彎的內側（左邊）多讓出 1.6 公尺：影片 17:38，左邊是一大片空地、白線是大弧，右邊線近直線沿圍籬（使用者要照影片改）
// 加寬從起點左偏的斜線上就開始，一路慢慢加（斜線的左邊線還是一條直線），接到項目那一段時剛好是 HL2，左邊線只會彎一次
const LW = new Map();
const ease = (t) => t * t * (3 - 2 * t);   // 加寬的漸變用平滑曲線（兩端斜率為零），線性漸變在兩端會有折角、白線看起來在抖
PIECES.diag.forEach((p, k, a) => LW.set(p, H + (HL2 - H) * ease(k / (a.length - 1))));
// 紅綠燈後到坡道：左邊（東邊）線先往外讓出 1.1 公尺（燈前的路很寬，左邊是一大片空地），再慢慢收回到坡道的寬度（影片 15:50、16:08：兩條線往坡道收攏）
PIECES.jogB.forEach((p) => LW.set(p, H));   // 曲線進退到路邊停車之間那條斜線：左邊線維持平順（我加寬 1.1 公尺做出 S 形，使用者說怪，已拿掉）
PIECES.jogR.forEach((p) => LW.set(p, HL2));
// 北端半圓的外圍往內縮（使用者：外圍縮進去一些，車子只能往左移，輪子就更靠近內側線）：右邊（外側）線離中線 H → H − SRN，前後各 40 點漸變
const SRN = 0, WIDEN = 0.85, WIDEN_S = 0.2, RW = new Map();   /* 兩端迴轉彎外側加寬：照衛星圖的外圈線（北端外線半徑約 12.2、南端約 11.6） */
PIECES.north.forEach((p, k, a) => RW.set(p, H - SRN + WIDEN * ease(Math.min(1, (k + 1) / 24, (a.length - k) / 24))));
// 兩端迴轉彎的外側加寬 WIDEN（2026-12-01 車道照衛星圖改成 3.5 公尺後）：9.2 公尺的教練車在半徑 10 公尺左右的彎裡，內側後輪會比前輪往內約 1 公尺，車道只有 3.5 公尺時前外輪與後內輪不可能同時在線內。內側（安全島）線照衛星圖不動，外側讓出空間
{ const n0 = SB_N + Math.ceil(RB / 0.5); PIECES.south.forEach((p, k, a) => { if (k > n0 - 12) RW.set(p, H + WIDEN_S * ease(Math.min(1, (k - n0 + 12) / 24, (a.length - k) / 24))); }); }
PIECES.b1.forEach((p, k, a) => RW.set(p, H + 0.85 * ease(Math.min(1, k / 20, (a.length - 1 - k) / 20))));   /* 換檔那條路外側（東邊）白線照衛星圖在 x 約 12.3，車道比 3.5 寬一點 */
const SWL = H;   // 南端半圓裡面的左邊（內側）白線離車道中線只有 2 公尺（原本 2.75）：照影片，這裡左後輪很容易壓到線（使用者）
{ const n = SB_N; PIECES.south.slice(0, n + 1).forEach((p, k) => LW.set(p, HL2 + (H - HL2) * ease(k / n)));
  const rest = PIECES.south.slice(n + 1); rest.forEach((p, k) => LW.set(p, H - (H - SWL) * ease(Math.min(1, (k + 1) / 24, (rest.length - k) / 24)))); }
const leftW = (x, z) => {
  if (Math.abs(x - XA2) < 0.3 && z > ZS - 0.1 && z < ZJ + 0.1) return HL2;
  if (z > ZN - 2) return H + NW * Math.min(ease(clamp((z - ZN + 2) / 8, 0, 1)), x > 33 ? ease(clamp((z - (NZ - 16)) / 16, 0, 1)) : 1);   // 出彎後（東邊那條直線）再慢慢收回一般寬度   // 北端彎的內側加寬，從坡道尾端之後才開始、慢慢加（8 公尺）
  return H;
};
// 車道寬度（2026-12-01 照使用者在衛星圖上描的白線擬合，使用者畫線-南段／中段／西段白線.jpg）：每一段左右邊線離中線多遠，段與段之間線性漸變（線才會順）。
// 這裡蓋掉上面各段原本的 LW／RW 設定。數字：西邊那條路半寬 W_W、斜線 W_DG、北邊坡道那條 W_N、北端迴轉內 W_LIN／外 W_LOUT、南端斜邊 W_D、南端迴轉 W_L、換檔那條左 W_BL／右 W_BR
/* 2026-12-01 使用者在疊圖上描的（使用者畫線-曲線進退下方安全島.png）：曲線進退入口下面那塊安全島靠車道的邊是一個大圓弧（圓心 TIP_C、半徑 TIP_R，最下面跟路邊停車那段橫的緣石相切），
   上端再用小圓弧（半徑 TIP_R2，跟大圓弧內切）轉進曲線進退的下緣緣石。描的線就是緣石的位置；車道右邊線在緣石內 0.3 公尺 */
const TIP_C = [36.19, 9.46], TIP_R = 13.24, TIP_R2 = 2.96, TIP_U = (() => { const v = [31.58 - TIP_C[0], 18.52 - TIP_C[1]], l = Math.hypot(...v); return [v[0] / l, v[1] / l]; })();
const TIP_C2 = [TIP_C[0] + (TIP_R - TIP_R2) * TIP_U[0], TIP_C[1] + (TIP_R - TIP_R2) * TIP_U[1]], TIP_T = [TIP_C[0] + TIP_R * TIP_U[0], TIP_C[1] + TIP_R * TIP_U[1]];   // TIP_T：大小圓弧相切的點
const inTip = (ex, ez) => ez > TIP_C[1] && ez < TIP_T[1] + 4 && ex > TIP_C[0] - TIP_R - 2 && ex < TIP_C[0];
const RIN = 26 /* 2026-12-01 看照片 起點&終點/1～3：內側（左邊）白線在終點線那裡就在彎、是很緩的大圓弧，外側到安全島才彎；改回衛星圖擬合的 26（中間試過 6、8、13、10） */, ROUT = 6, OUT_N = 0;   /* OUT_N：北端迴轉外側往外移的量（2026-12-01 使用者先要 3，後來說連迴轉也全部改回去） */   /* ROUT：外側（右邊）白線的圓弧半徑（2026-12-01 使用者：轉彎處再出去一點，衛星圖白白的地方多出去：18 改 6，彎的頂點往外約 0.5 公尺） */   /* 起點左偏內側白線的圓弧半徑（照衛星圖量） */
let SB_EDGE = null;   // 南端從項目路轉斜邊那個急彎的右邊線：圓角（2026-12-02，寬度那段算出來，畫白線與柏油用）
const W_AO = 2.14 /* 2026-12-02 使用者：照空拍圖這段路寬約 3.9（1.76 + 2.14） */, W_W = 1.76, W_DG = 3.19, W_N = 1.85, W_LIN = 2.23, W_LOUT = W_AO /* 2026-12-02 使用者在疊圖畫的線＋空拍圖：迴轉外圈跟平交道那段外側同寬（原本 2.82，出彎外線先往外鼓再收回，外圈頂點比空拍多出約 1.3 公尺） */, W_D = 2.0, W_L = 2.23, W_BL = 1.78, W_BR = 1.92;
{
  const lerp = (a, b, t) => a + (b - a) * ease(Math.max(0, Math.min(1, t))), set = (pts, f) => { const cum = [0]; for (let k = 1; k < pts.length; k++) cum.push(cum[k - 1] + Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1])); const tot = cum.at(-1) || 1; pts.forEach((p, k) => { const [l, r] = f(cum[k] / tot); LW.set(p, l); RW.set(p, r); }); };   /* 漸變用平滑曲線（頭尾斜率為零）；t 用沿路的距離算（接頭的重複點不算一步）。線性或照點數算，漸變頭尾與接頭的白線會有折角（使用者截圖） */
  const ends = (t, a, b, c) => (t < 0.35 ? [lerp(a[0], b[0], t / 0.35), lerp(a[1], b[1], t / 0.35)] : t > 0.65 ? [lerp(b[0], c[0], (t - 0.65) / 0.35), lerp(b[1], c[1], (t - 0.65) / 0.35)] : b);
  { const tot = (NZ - Z0) / Math.cos(DA), TN = 10 / tot; set(PIECES.a1, (t) => [lerp(W_LIN, W_W, t / TN), lerp(W_LOUT, W_AO, t / TN)]); }   /* 外側 W_AO：比迴轉外圈往內縮一點（2026-12-01 使用者看疊圖：再往內縮一點，空間應該還夠），出彎 10 公尺內收過去 */   /* 外側（往上）整段跟北端迴轉外圈一樣寬 W_LOUT（2026-12-01 使用者：平交道、行人穿越道那段太窄，外圈往外加寬，北端接起來比較順）；內側出彎後 10 公尺內從 W_LIN 收成 W_W */   /* 2026-12-01 北端迴轉出口：彎道裡維持寬度，出彎後 10 公尺內才收成 W_W（原本在彎道最後 1/3 就收窄，軸距 5 公尺的教練車前外輪、後內輪一定有一邊壓線；照片上的教練車就是這個比例，所以改路） */
  set(PIECES.jogL, (t) => [lerp(W_W, W_DG, t), lerp(W_AO, W_DG, t)]);   /* 寬度只在彎道裡變，出彎後的斜線兩邊就是直線（漸變延伸到直線上，邊線會變成 S 形；使用者圈的） */
  set(PIECES.diag, () => [W_DG, W_DG]);
  /* 起點左偏：外側（右邊）白線照衛星圖、轉彎是半徑 ROUT 的圓弧；內側（左邊）白線轉彎是半徑 RIN 的圓弧（使用者畫的，看起來跟外側差不多寬） */
  {
    const fw = (h) => [Math.sin(h), Math.cos(h)], lf = (h) => [Math.cos(h), -Math.sin(h)], pa = PIECES.a1.at(-1), pd = PIECES.diag[0], NA = 60;
    const fA = fw(pa[2]), fD = fw(pd[2]), nA = lf(pa[2]);
    /* 外側（右邊、往草地那一側）白線也照衛星圖（使用者圈的：沒有對齊）：衛星圖量到斜線上半段（z 32～39）的右邊線在 x = 38.59 + 0.663 × (z − 35.5)，比原本窄約 0.9 公尺；
       它跟西邊那條路的右邊線用半徑 ROUT 的圓弧接起來。曲線進退入口那一段（z 29 以南）維持原寬，z 29～34 之間慢慢過渡 */
    const nR = (h) => { const l = lf(h); return [-l[0], -l[1]]; }, sl = 0.663, L1 = [38.59, 35.5], f1 = (() => { const v = [sl, 1], m = Math.hypot(...v); return fD[1] < 0 ? [-v[0] / m, -v[1] / m] : [v[0] / m, v[1] / m]; })();
    const nAR = nR(pa[2]), A1 = [pa[0] + nAR[0] * W_AO, pa[1] + nAR[1] * W_AO], den2 = fA[0] * f1[1] - fA[1] * f1[0], s2 = ((L1[0] - A1[0]) * f1[1] - (L1[1] - A1[1]) * f1[0]) / den2, I2 = [A1[0] + fA[0] * s2, A1[1] + fA[1] * s2];
    const phi2 = Math.acos(Math.max(-1, Math.min(1, fA[0] * f1[0] + fA[1] * f1[1]))), T2 = ROUT * Math.tan(phi2 / 2), Q1 = [I2[0] - fA[0] * T2, I2[1] - fA[1] * T2], Q2 = [I2[0] + f1[0] * T2, I2[1] + f1[1] * T2], C2 = [Q1[0] + nA[0] * ROUT, Q1[1] + nA[1] * ROUT];
    const b0 = Math.atan2(Q1[1] - C2[1], Q1[0] - C2[0]), b1 = Math.atan2(Q2[1] - C2[1], Q2[0] - C2[0]), db = ((b1 - b0 + 3 * PI) % (2 * PI)) - PI;
    const tg2 = [[Q1[0] - fA[0] * 80, Q1[1] - fA[1] * 80], ...Array.from({ length: NA + 1 }, (_, k) => [C2[0] + ROUT * Math.cos(b0 + db * k / NA), C2[1] + ROUT * Math.sin(b0 + db * k / NA)]), [Q2[0] + f1[0] * 80, Q2[1] + f1[1] * 80]];
    for (const p of [...PIECES.a1, ...PIECES.jogL, ...PIECES.diag]) {
      const n = nR(p[2]); let best = null;
      for (let k = 0; k + 1 < tg2.length; k++) { const [ax, az] = tg2[k], ex = tg2[k + 1][0] - ax, ez = tg2[k + 1][1] - az, d = n[0] * ez - n[1] * ex; if (Math.abs(d) < 1e-9) continue; const t = ((ax - p[0]) * ez - (az - p[1]) * ex) / d, u = ((ax - p[0]) * n[1] - (az - p[1]) * n[0]) / d; if (u >= 0 && u <= 1 && t > 0 && t < 9 && (best === null || t < best)) best = t; }
      if (best !== null) { const d0 = Math.hypot(p[0] - PIECES.a1[0][0], p[1] - PIECES.a1[0][1]), w0 = RW.get(p), k = ease(Math.max(0, Math.min(1, (p[1] - 29) / 5))) * (PIECES.a1.includes(p) ? ease(Math.min(1, d0 / 10)) : 1); RW.set(p, w0 + (best - w0) * k); }   /* 北端出彎 10 公尺內照 a1 自己的漸變（從迴轉外寬收過來），不然外線在出口斷一階（使用者：北端有斷掉的地方） */
    }
    // 內側（左邊）白線：西邊那條路的內側直線 → 半徑 RIN 的圓弧 → 斜線原本的內側直線（寬 W_DG）（2026-12-01 使用者畫的：弧要跟外側看起來差不多，後面斜線維持原寬）
    const nD = lf(pd[2]), A0 = [pa[0] + nA[0] * W_W, pa[1] + nA[1] * W_W], D0 = [pd[0] + nD[0] * W_DG, pd[1] + nD[1] * W_DG];
    const den = fA[0] * fD[1] - fA[1] * fD[0], sA = ((D0[0] - A0[0]) * fD[1] - (D0[1] - A0[1]) * fD[0]) / den, I = [A0[0] + fA[0] * sA, A0[1] + fA[1] * sA];
    const phi = Math.acos(Math.max(-1, Math.min(1, fA[0] * fD[0] + fA[1] * fD[1]))), T = RIN * Math.tan(phi / 2), P1 = [I[0] - fA[0] * T, I[1] - fA[1] * T], C = [P1[0] + nA[0] * RIN, P1[1] + nA[1] * RIN];
    const a0 = Math.atan2(P1[1] - C[1], P1[0] - C[0]), P2 = [I[0] + fD[0] * T, I[1] + fD[1] * T], a1 = Math.atan2(P2[1] - C[1], P2[0] - C[0]), da = ((a1 - a0 + 3 * PI) % (2 * PI)) - PI;
    const tgt = [[P1[0] - fA[0] * 80, P1[1] - fA[1] * 80], ...Array.from({ length: NA + 1 }, (_, k) => [C[0] + RIN * Math.cos(a0 + da * k / NA), C[1] + RIN * Math.sin(a0 + da * k / NA)]), [P2[0] + fD[0] * 80, P2[1] + fD[1] * 80]];
    for (const p of [...PIECES.a1, ...PIECES.jogL, ...PIECES.diag]) {
      const n = lf(p[2]); let best = null;
      for (let k = 0; k + 1 < tgt.length; k++) { const [ax, az] = tgt[k], ex = tgt[k + 1][0] - ax, ez = tgt[k + 1][1] - az, d = n[0] * ez - n[1] * ex; if (Math.abs(d) < 1e-9) continue; const t = ((ax - p[0]) * ez - (az - p[1]) * ex) / d, u = ((ax - p[0]) * n[1] - (az - p[1]) * n[0]) / d; if (u >= 0 && u <= 1 && t > 0 && t < 9 && (best === null || t < best)) best = t; }
      if (best !== null) { const d0 = Math.hypot(p[0] - PIECES.a1[0][0], p[1] - PIECES.a1[0][1]); LW.set(p, d0 < 10 && PIECES.a1.includes(p) ? lerp(W_LIN, best, d0 / 10) : best); }   /* 北端出彎 10 公尺內從迴轉內寬 W_LIN 接過來（不然出口內線會斷一階） */
    }
  }
  { const l0 = LW.get(PIECES.diag.at(-1)); set(PIECES.jogR, (t) => [lerp(l0, HL2, t), lerp(W_DG, H, t)]); }   // 左寬度從斜線最後一點接下去（斜線內側線改成跟外側平行後不再是 W_DG）
  set(PIECES.a2, () => [HL2, H]);
  const nb = SB_N, ns = Math.max(1, Math.ceil(RB / 0.5)), so = PIECES.south;
  set(so.slice(0, nb + ns + 1), (t) => (t < 0.5 ? [lerp(HL2, W_D, t / 0.5), lerp(H, W_D, t / 0.5)] : [W_D, W_D]));
  set(so.slice(nb + ns + 1), (t) => ends(t, [W_D, W_D], [W_L, W_L], [W_BL, LANE_W - W_BL]));
  /* 2026-12-01 使用者在疊圖上描的南端迴轉內側（左邊）整條白線（使用者畫線-南端內側白線.png）：照描的線擬合成「直線 → 圓角 → 斜邊直線 → 圓角 → 迴轉圓弧」，平均誤差約 0.3 公尺。
     直線 x = SI_XA（倒車入庫後那條路的左邊線）→ 半徑 SI_R1 的圓角 → 斜邊 x = SI_A + SI_B × z → 半徑 SI_R2 的圓角 → 圓心 SI_O、半徑 SI_R 的圓弧（描的線到 SI_END 為止，之後 12 公尺慢慢接回原本的迴轉內線）。
     各點左寬度 = 沿左法線量到這條線的距離（先前用直線取最小值的做法白線會抖） */
  let SI_OUT = null;   // 內側目標線從斜邊開始那一段（外側照它平移用）
  { const SI_XA = 17.5, SI_A = -36.542, SI_B = -0.7096, SI_O = [24.05, -103.09], SI_R = 8.86, SI_R1 = 10 /* 2026-12-02 使用者圈衛星圖：內側斜邊接直路是「直線很多才轉水平」，圓角小一點（15 → 19 → 10） */, SI_R2 = 15, SI_END = [22.41, -111.6];
    const cr2 = (u, v) => u[0] * v[1] - u[1] * v[0], tgt = [], dA = [0, -1], dl = Math.hypot(SI_B, 1), dD = [-SI_B / dl, -1 / dl], P0 = [SI_A + SI_B * -80, -80];
    const arcTo = (C, r, A, B, s) => { const a0 = Math.atan2(A[1] - C[1], A[0] - C[0]); let da = Math.atan2(B[1] - C[1], B[0] - C[0]) - a0; while (s > 0 && da < 0) da += 2 * PI; while (s < 0 && da > 0) da -= 2 * PI; const n = Math.max(2, Math.ceil(Math.abs(da) * r / 0.25)); for (let k = 1; k <= n; k++) { const t = a0 + da * k / n; tgt.push([C[0] + r * Math.cos(t), C[1] + r * Math.sin(t)]); } };
    const turnS = (C, A, u) => Math.sign((A[0] - C[0]) * u[1] - (A[1] - C[1]) * u[0]);
    // 圓角 1：直線 A 與斜邊 D
    const I1 = (() => { const q = [P0[0] - SI_XA, P0[1] + 60], t = cr2(q, dD) / cr2(dA, dD); return [SI_XA, -60 - t]; })();
    const ang1 = Math.acos(dA[0] * dD[0] + dA[1] * dD[1]), T1 = SI_R1 * Math.tan(ang1 / 2), s1 = Math.sign(cr2(dA, dD)), F1A = [I1[0], I1[1] + T1], F1B = [I1[0] + dD[0] * T1, I1[1] + dD[1] * T1], F1C = [F1A[0] - dA[1] * s1 * SI_R1, F1A[1] + dA[0] * s1 * SI_R1];
    for (let z = -40; z > F1A[1]; z -= 0.5) tgt.push([SI_XA, z]);
    tgt.push(F1A); arcTo(F1C, SI_R1, F1A, F1B, turnS(F1C, F1A, dA));
    // 圓角 2：斜邊 D 與迴轉圓弧（大圓角把圓弧包在裡面：|圓角圓心 − SI_O| = SI_R2 − SI_R）
    const n0 = [dD[1], -dD[0]], so2 = Math.sign((SI_O[0] - P0[0]) * n0[0] + (SI_O[1] - P0[1]) * n0[1]), nD = [n0[0] * so2, n0[1] * so2], dO = (SI_O[0] - P0[0]) * nD[0] + (SI_O[1] - P0[1]) * nD[1];
    const cth = (SI_R2 - dO) / (SI_R2 - SI_R), sth = Math.sqrt(Math.max(0, 1 - cth * cth));
    const cf = [1, -1].map((g) => { const w = [cth * nD[0] + g * sth * dD[0], cth * nD[1] + g * sth * dD[1]], C = [SI_O[0] + (SI_R2 - SI_R) * w[0], SI_O[1] + (SI_R2 - SI_R) * w[1]]; return { w, C, tl: (C[0] - P0[0]) * dD[0] + (C[1] - P0[1]) * dD[1] }; }).sort((p, q) => p.tl - q.tl)[0];
    const TL = [P0[0] + dD[0] * cf.tl, P0[1] + dD[1] * cf.tl], TP = [SI_O[0] - SI_R * cf.w[0], SI_O[1] - SI_R * cf.w[1]], lenD = (TL[0] - F1B[0]) * dD[0] + (TL[1] - F1B[1]) * dD[1];
    for (let s = 0.5; s < lenD; s += 0.5) tgt.push([F1B[0] + dD[0] * s, F1B[1] + dD[1] * s]);
    tgt.push(TL); const iTL = tgt.length - 1, s2 = turnS(cf.C, TL, dD); arcTo(cf.C, SI_R2, TL, TP, s2); const iTP = tgt.length - 1;
    // 迴轉圓弧：到描的線的終點，再多 80 度給接回去的那一段
    const b0 = Math.atan2(TP[1] - SI_O[1], TP[0] - SI_O[0]); let dE = Math.atan2(SI_END[1] - SI_O[1], SI_END[0] - SI_O[0]) - b0; while (s2 > 0 && dE < 0) dE += 2 * PI; while (s2 < 0 && dE > 0) dE -= 2 * PI;
    const tot = dE + s2 * 80 * PI / 180, nO = Math.ceil(Math.abs(tot) * SI_R / 0.25), iEnd = tgt.length + Math.round(nO * dE / tot);
    for (let k = 1; k <= nO; k++) { const t = b0 + tot * k / nO; tgt.push([SI_O[0] + SI_R * Math.cos(t), SI_O[1] + SI_R * Math.sin(t)]); }
    { const iD = tgt.indexOf(F1B) >= 0 ? tgt.indexOf(F1B) : tgt.findIndex((q) => Math.hypot(q[0] - F1B[0], q[1] - F1B[1]) < 1e-6); SI_OUT = { src: tgt.slice(iD), iEnd: iEnd - iD, iTL: iTL - iD, iTP: iTP - iD, F1B, dD }; }
    for (const p of [...PIECES.a2, ...so]) {
      const n = [Math.cos(p[2]), -Math.sin(p[2])]; let best = null, bk = 0;
      for (let k = 0; k + 1 < tgt.length; k++) { const [ax, az] = tgt[k], ex = tgt[k + 1][0] - ax, ez = tgt[k + 1][1] - az, d = n[0] * ez - n[1] * ex; if (Math.abs(d) < 1e-9) continue; const t = ((ax - p[0]) * ez - (az - p[1]) * ex) / d, u = ((ax - p[0]) * n[1] - (az - p[1]) * n[0]) / d; if (u >= 0 && u <= 1 && t > 0.3 && t < 8 && (best === null || t < best)) { best = t; bk = k; } }
      if (best === null) continue;
      const w = bk <= iEnd ? 1 : ease(Math.max(0, 1 - (bk - iEnd) / 48)), w0 = LW.get(p); LW.set(p, w0 + (best - w0) * w);   // 描的線終點之後 48 點（12 公尺）收回原寬（6 公尺白線有 6～8 度折角）
    } }
  /* 2026-12-01 使用者：南端斜邊外側（右邊、上面那條）要跟內圈一樣的弧度：斜邊、接迴轉的大圓角、迴轉圓弧都是內側目標線往右平移斜邊現在的路寬 Wd（兩條線平行）；
     靠倒車入庫那頭用半徑 SR_IN 的圓弧接回那條路的右邊線（原本右彎內側半徑只有 2.9，使用者：再圓弧一點）。接迴轉的大圓角、迴轉圓弧也照內側平移（路寬從斜邊的寬慢慢變成迴轉原本的寬），內側描線終點之後 12 公尺收回原本外圈 */
  { const SR_IN = 8, nR = (h) => [-Math.cos(h), Math.sin(h)], { src, iTL, iTP, iEnd, F1B, dD } = SI_OUT, pm = so.reduce((b, p) => (Math.abs(p[1] + 88) < Math.abs(b[1] + 88) ? p : b)), Wd = LW.get(pm) + W_D, WL = 2 * W_L;   // Wd：斜邊路寬；WL：迴轉原本的路寬
    const wOf = (k) => Wd + (WL - Wd) * ease(Math.max(0, Math.min(1, (k - iTL) / Math.max(1, iTP - iTL))));   // 平移量：斜邊 Wd，接迴轉的大圓角裡慢慢變成迴轉的路寬
    const off = src.map((q, k) => { const a = src[Math.max(0, k - 1)], b = src[Math.min(src.length - 1, k + 1)], l = Math.hypot(b[0] - a[0], b[1] - a[1]), w = wOf(k); return [q[0] - (b[1] - a[1]) / l * w, q[1] + (b[0] - a[0]) / l * w]; });   // 往行車方向右邊平移
    const pa = PIECES.a2.at(-1), fA = [Math.sin(pa[2]), Math.cos(pa[2])], nA = nR(pa[2]), A0 = [pa[0] + nA[0] * H, pa[1] + nA[1] * H], D0 = off[0];
    const den = fA[0] * dD[1] - fA[1] * dD[0], sA = ((D0[0] - A0[0]) * dD[1] - (D0[1] - A0[1]) * dD[0]) / den, I = [A0[0] + fA[0] * sA, A0[1] + fA[1] * sA];
    const phi = Math.acos(Math.max(-1, Math.min(1, fA[0] * dD[0] + fA[1] * dD[1]))), T = SR_IN * Math.tan(phi / 2), P1 = [I[0] - fA[0] * T, I[1] - fA[1] * T], P2 = [I[0] + dD[0] * T, I[1] + dD[1] * T], C = [P1[0] + nA[0] * SR_IN, P1[1] + nA[1] * SR_IN];
    const a0 = Math.atan2(P1[1] - C[1], P1[0] - C[0]), a1 = Math.atan2(P2[1] - C[1], P2[0] - C[0]), da = ((a1 - a0 + 3 * PI) % (2 * PI)) - PI, s2 = (P2[0] - D0[0]) * dD[0] + (P2[1] - D0[1]) * dD[1];
    const k0 = off.findIndex((q) => (q[0] - D0[0]) * dD[0] + (q[1] - D0[1]) * dD[1] > s2 + 0.05), head = [[P1[0] - fA[0] * 40, P1[1] - fA[1] * 40], ...Array.from({ length: 41 }, (_, k) => [C[0] + SR_IN * Math.cos(a0 + da * k / 40), C[1] + SR_IN * Math.sin(a0 + da * k / 40)])];
    const tgt = [...head, ...off.slice(k0)], oEnd = head.length + (iEnd - k0);   // 跟內側一樣到描線終點，之後 12 公尺收回原本外圈（2026-12-01 使用者：接迴轉那段外圈要跟內圈看起來一樣）
    let jEnd = null;   // 中線上第一個量到「內側描線終點之後」的點；之後 24 點（12 公尺）照中線順序收回原寬（照目標線的點數收，迴轉那裡會折一下）
    [...PIECES.a2, ...so].forEach((p, j) => {
      const n = nR(p[2]); let best = null, bk = 0;
      for (let k = 0; k + 1 < tgt.length; k++) { const [ax, az] = tgt[k], ex = tgt[k + 1][0] - ax, ez = tgt[k + 1][1] - az, d = n[0] * ez - n[1] * ex; if (Math.abs(d) < 1e-9) continue; const t = ((ax - p[0]) * ez - (az - p[1]) * ex) / d, u = ((ax - p[0]) * n[1] - (az - p[1]) * n[0]) / d; if (u >= 0 && u <= 1 && t > 0.05 && t < 9 && (best === null || t < best)) { best = t; bk = k; } }
      if (best === null) return;
      if (bk > oEnd && jEnd === null) jEnd = j;
      const w = jEnd === null ? 1 : ease(Math.max(0, 1 - (j - jEnd) / 24)), w0 = RW.get(p); RW.set(p, w0 + (best - w0) * w);
    }); }
  { /* 2026-12-01 使用者（疊圖圈的，衛星圖那裡也是白白的鋪面）：南端從項目路往斜邊轉的那一段，右邊（安全島那側）白線再往外，原本最窄只剩 1.34，兩邊太靠近。右寬至少 SB_MIN，從項目路接過來慢慢加，再平滑一下 */
    const so = PIECES.south, SB_MIN = 2.3 /* 2026-12-02 使用者：這段再出去一點（1.85 → 2.3） */, n = 60, DIAG_OUT = 1.0 /* 2026-12-02 使用者（圈 X 到斜邊下端）：斜邊這段外線再往外，從斜邊起點慢慢加到 1.0 公尺（k 30 起維持），斜邊整條平行往外 */, r = so.slice(0, n).map((p, k) => Math.max(RW.get(p) + DIAG_OUT * ease(Math.min(1, k / 30)), H + (SB_MIN - H) * ease(Math.min(1, k / 8))));
    let q = r; for (let pass = 0; pass < 3; pass++) q = q.map((v, k) => { if (k < 2 || k > n - 3) return v; const w = Math.min(8, k - 1, n - 2 - k); let a = 0, c = 0; for (let j = k - w; j <= k + w; j++) { a += q[j]; c++; } return a / c; });   /* 轉角處取最大值會有折角，平滑寬一點（±4 公尺、3 次） */
    for (let k = 0; k < n; k++) RW.set(so[k], q[k]);
    /* 中線在這裡轉得很急，右邊（彎的內側）加寬後邊線變尖角（使用者圈的）：邊線改成「項目路右邊線直線 → 半徑 SB_RF 圓弧 → 斜邊右邊線」，右寬沿右法線量到這條線 */
    const nR = (p) => [-Math.cos(p[2]), Math.sin(p[2])], SB_RF = 9 /* 2026-12-02 使用者圈衛星圖：斜邊接項目路的外側圓角再大一點（6 → 9） */, E = so.slice(0, n).map((p, k) => { const m = nR(p); return [p[0] + m[0] * q[k], p[1] + m[1] * q[k]]; });
    const P1 = E[0], u = [0, -1], ja = Math.min(n - 1, 30), jb = n - 1, Q = E[ja], dv = [E[jb][0] - Q[0], E[jb][1] - Q[1]], dl = Math.hypot(...dv), v = [dv[0] / dl, dv[1] / dl];
    const cr = (a, b) => a[0] * b[1] - a[1] * b[0], tI = cr([Q[0] - P1[0], Q[1] - P1[1]], v) / cr(u, v), I = [P1[0] + u[0] * tI, P1[1] + u[1] * tI];
    const ang = Math.acos(Math.max(-1, Math.min(1, u[0] * v[0] + u[1] * v[1]))), T = SB_RF * Math.tan(ang / 2), A = [I[0] - u[0] * T, I[1] - u[1] * T], B = [I[0] + v[0] * T, I[1] + v[1] * T], sg = Math.sign(cr(u, v)), Cc = [A[0] - u[1] * sg * SB_RF, A[1] + u[0] * sg * SB_RF];
    const a0 = Math.atan2(A[1] - Cc[1], A[0] - Cc[0]); let da = Math.atan2(B[1] - Cc[1], B[0] - Cc[0]) - a0; while (da > PI) da -= 2 * PI; while (da < -PI) da += 2 * PI;
    const tg = [[A[0] - u[0] * 20, A[1] - u[1] * 20], ...Array.from({ length: 25 }, (_, k) => [Cc[0] + SB_RF * Math.cos(a0 + da * k / 24), Cc[1] + SB_RF * Math.sin(a0 + da * k / 24)]), [B[0] + v[0] * 30, B[1] + v[1] * 30]];
    SB_EDGE = { so, ja, raw: E.slice(0, ja + 1), pts: [A, ...tg.slice(1, -1), B, Q] }; }   // 白線與柏油在這一段改用圓角的點（見畫邊線的地方）
  { /* 2026-12-02 使用者：南端下緣（迴轉左下）太窄，內圈往內一點。內線半徑從 −100° 起照一條平順的曲線縮（8.86 → 約 7.4，一路平順往內不來回），路寬從 4.1 加到約 4.9，最後 10 點收回去接直路；原本是 8.86 之後逐漸縮、沒有一定的形狀 */
    const O = [24.05, -103.09], n = so.length, AN = [[-60, 8.86], [-75, 8.86], [-90, 8.5], [-100, 8.2], [-110, 7.85], [-120, 7.5], [-130, 7.2], [-140, 6.97], [-150, 6.9], [-160, 6.92], [-172.3, 7.0], [-180, 7.05], [-190, 7.1]];   /* 使用者畫的綠線（2026-12-02）：內圈左下往內，最深約 6.85（−150°），再慢慢回到直路的內線；Catmull-Rom 內插 */
    const rin = (th) => { let i = 1; while (i < AN.length - 2 && th < AN[i + 1][0]) i++; const [a0, r0] = AN[i - 1], [a1, r1] = AN[i], [a2, r2] = AN[i + 1], [a3, r3] = AN[i + 2], u = (th - a1) / (a2 - a1), m1 = (r2 - r0) / (a2 - a0) * (a2 - a1), m2 = (r3 - r1) / (a3 - a1) * (a2 - a1), u2 = u * u, u3 = u2 * u; return (2 * u3 - 3 * u2 + 1) * r1 + (u3 - 2 * u2 + u) * m1 + (-2 * u3 + 3 * u2) * r2 + (u3 - u2) * m2; };
    for (let k = 80; k < n; k++) { const p = so[k], w = LW.get(p), ml = [Math.cos(p[2]), -Math.sin(p[2])], i = [p[0] + ml[0] * w, p[1] + ml[1] * w], th = Math.atan2(i[1] - O[1], i[0] - O[0]) * 180 / PI, Ro = Math.hypot(i[0] - O[0], i[1] - O[1]); if (th > -75 || th < -179) continue; const Rn = rin(th), tap = 1; LW.set(p, w + (Ro - Rn) * tap); } }
  set(PIECES.b1, () => [W_BL, LANE_W - W_BL]);   /* 換檔那條整段往外側（工廠那邊）加寬到 LANE_W（使用者：衛星圖有陰影看起來比較窄，整段都加寬） */
  { /* 2026-12-02 使用者圈 2：南端內圈左下接直路沒接順。內圈的凹進去（最深 6.9）不在南端結束處硬收回，結束時還在往內 0.58 公尺（R 7.0），換檔那條直路最前面 7 公尺內線再慢慢移回原位（餘弦），整條內線連續、沒有急轉角 */
    const lw0 = LW.get(so.at(-1)), pa = so.at(-5), pb = so.at(-1), m0 = (lw0 - LW.get(pa)) / (Math.hypot(pb[0] - pa[0], pb[1] - pa[1]) || 1), b1 = PIECES.b1, LEN = 8; let acc = 0;   /* 起點的斜率接南端結束時的斜率（Hermite），不然斜率先變平再變陡，看起來往上再往下（使用者） */
    b1.forEach((p, k) => { if (k) acc += Math.hypot(p[0] - b1[k - 1][0], p[1] - b1[k - 1][1]); if (acc < LEN) { const u = acc / LEN, u2 = u * u, u3 = u2 * u; LW.set(p, (2 * u3 - 3 * u2 + 1) * lw0 + (u3 - 2 * u2 + u) * m0 * LEN + (-2 * u3 + 3 * u2) * W_BL); } }); }
  set(PIECES.jogB, (t) => [lerp(W_BL, W_N, t), lerp(LANE_W - W_BL, LANE_W - W_N, t)]);
  set(PIECES.b2, () => [W_N, LANE_W - W_N]);   /* 坡道那條整段也是 */
  set(PIECES.north, (t) => ends(t, [W_N, LANE_W - W_N], [W_LIN, W_LOUT], [W_LIN, W_LOUT]));
  /* 北端迴轉與西邊那條路的外側（右邊、靠停車場那一側）白線往外移 OUT_N 公尺（2026-12-01 使用者在疊圖上畫的線：衛星圖上外側被陰影擋住，實際更外面）。
     從坡道那條進迴轉後慢慢加（迴轉前 30%），一路到西邊那條路 z 48，再到 z 38 慢慢收回（斜線那一段不動） */
  { const cum = (pts) => { const c = [0]; for (let k = 1; k < pts.length; k++) c.push(c[k - 1] + Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1])); return c; }, cn = cum(PIECES.north), tot = cn.at(-1) || 1;
    /* 曲線進退入口下面、項目路右邊安全島往車道伸（2026-12-01 照使用者描的大圓弧 TIP_*，取代原本的 TIP_D） */
    for (const p of [...PIECES.diag, ...PIECES.jogR, ...PIECES.a2]) {   /* 右邊線 = 沿右法線量到大圓弧的距離 − 0.3（只在大圓弧最下面到相切點之間） */
      if (p[1] <= TIP_C[1] || p[1] > TIP_T[1] + 3) continue;
      const n = [-Math.cos(p[2]), Math.sin(p[2])], d = [p[0] - TIP_C[0], p[1] - TIP_C[1]], bq = d[0] * n[0] + d[1] * n[1], cq = d[0] * d[0] + d[1] * d[1] - TIP_R * TIP_R, disc = bq * bq - cq; if (disc < 0) continue;
      const t = -bq - Math.sqrt(disc), hx = p[0] + n[0] * t, hz = p[1] + n[1] * t; if (t <= 0.5 || hz < TIP_C[1] || (hx - TIP_C[0]) * TIP_U[1] - (hz - TIP_C[1]) * TIP_U[0] > 0) continue;   // 落點要在最下面到相切點那一段
      RW.set(p, Math.min(RW.get(p), t - 0.3));
    }
    PIECES.north.forEach((p, k) => RW.set(p, RW.get(p) + OUT_N * ease(Math.min(1, cn[k] / tot / 0.3, (tot - cn[k]) / tot / 0.3))));   /* 2026-12-01 使用者：行人穿越道那邊（西邊那條路）的寬度調回原本，只留迴轉外側往外；出迴轉前 30% 收回 */
  }
}
// 南端內線按原始衛星圖的場地座標描點；兩端外線按彎道與直線的銜接擬合。
{
  const applyWidths = (road, widths, delta) => {
    const d = [0];
    for (let k = 1; k < road.length; k++) d.push(d[k - 1] + Math.hypot(road[k][0] - road[k - 1][0], road[k][1] - road[k - 1][1]));
    road.forEach((p, k) => {
      let total = 0, sum = 0;
      for (let j = Math.max(0, k - 16); j <= Math.min(road.length - 1, k + 16); j++) {
        const w = Math.max(0, 1 - Math.abs(d[k] - d[j]) / 1.6) ** 2;
        sum += w * delta[j]; total += w;
      }
      const merge = ease(Math.min(1, d[k] / 5, (d.at(-1) - d[k]) / 5));
      widths.set(p, widths.get(p) + sum / total * merge);
    });
  };
  const fit = (road, widths, side, anchors) => {
    const curve = new THREE.SplineCurve(anchors.map(([x, z]) => new THREE.Vector2(x, z))).getPoints((anchors.length - 1) * 12);
    const delta = road.map((p) => {
      const nx = side * Math.cos(p[2]), nz = -side * Math.sin(p[2]), original = widths.get(p);
      let best = Infinity, width = original;
      for (let k = 0; k < curve.length - 1; k++) {
        const a = curve[k], b = curve[k + 1], dx = b.x - a.x, dz = b.y - a.y, den = nx * dz - nz * dx;
        if (Math.abs(den) < 1e-8) continue;
        const ax = a.x - p[0], az = a.y - p[1], t = (ax * dz - az * dx) / den, u = (ax * nz - az * nx) / den;
        if (u < 0 || u > 1 || t < -1 || Math.abs(t - original) >= best) continue;
        const f = k + u;
        const blend = ease(Math.min(1, f / 24, (curve.length - 1 - f) / 24));
        best = Math.abs(t - original);
        width = original + (t - original) * blend;
      }
      return width - original;
    });
    applyWidths(road, widths, delta);
  };
  fit(PIECES.south, LW, 1, [[17.7,-75.4],[20.3,-79.9],[23.9,-84.7],[27.3,-89.2],[30.4,-93.5],[32.5,-97.8],[33.1,-101.6],[32.5,-105.6],[30.6,-109],[27.9,-111.1],[24.7,-112.1],[21.9,-111.6],[19.1,-109.2],[17.3,-105.5],[16.7,-101.4],[16.6,-96.9]]);
  // 南端外線以一段橢圓弧同時與上方斜線及下方直線相切。
  const { pts, ja } = SB_EDGE;
  const [qx, qz] = pts.at(-1), [bx, bz] = pts.at(-2);
  const d = Math.hypot(qx - bx, qz - bz), dx = (qx - bx) / d, dz = (qz - bz) / d;
  const nx = dz, nz = -dx;   // 從斜線指向圓心的法線
  const lowerX = PIECES.b1[0][0] - RW.get(PIECES.b1[0]);
  const tipZ = -116.9, upperX = 37.6;
  const rx = (upperX - lowerX) / 2, cx = lowerX + rx;
  // 由斜線的法向距離解出橫軸半徑，同時約束尖端與上下緣的位置。
  const base = (cx - qx) * nx + (tipZ - qz) * nz;
  const rz = ((rx * nx) ** 2 - base ** 2) / (2 * base * nz), cz = tipZ + rz;
  const entryZ = cz - rz ** 2 * nz / Math.hypot(rx * nx, rz * nz);
  for (const p of PIECES.south.slice(ja)) {
    const ox = -Math.cos(p[2]), oz = Math.sin(p[2]);
    if (p[2] < PI) {
      const w = ((qx - p[0]) * nx + (qz - p[1]) * nz) / (ox * nx + oz * nz);
      if (p[1] + w * oz >= entryZ) { RW.set(p, w); continue; }
    }
    if (p[2] > 1.5 * PI) {
      const w = (lowerX - p[0]) / ox;
      if (p[1] + w * oz >= cz) { RW.set(p, w); continue; }
    }
    const px = (p[0] - cx) / rx, pz = (p[1] - cz) / rz;
    const vx = ox / rx, vz = oz / rz, aa = vx * vx + vz * vz, dot = px * vx + pz * vz;
    RW.set(p, (-dot + Math.sqrt(Math.max(0, dot * dot - aa * (px * px + pz * pz - 1)))) / aa);
  }
  const width = (p) => LW.get(p) + RW.get(p);
  // 北端兩條線沿同一個圓心偏移。正弦三次方在兩端的斜率為零，
  // 因此迴轉中段可一起往外移，接到上下方直線時仍保持相切。
  const north = PIECES.north, start = north[0], end = north.at(-1);
  const inWidth = width(start), outWidth = width(end), r0 = RW.get(start), r1 = RW.get(end);
  for (const p of north) {
    const t = (p[2] - start[2]) / (end[2] - start[2]), join = ease(t);
    const total = inWidth + (outWidth - inWidth) * join;
    const outside = r0 + (r1 - r0) * join + 0.60 * Math.sin(PI * t) ** 3;
    RW.set(p, outside);
    LW.set(p, total - outside);
  }
}

{ /* 2026-12-01 使用者：起點要在左右白線的正中間（外側加寬後中線不在兩條白線中間）。寬度算完才知道，所以在這裡把起點往兩條白線中間挪 */
  const p = PIECES.a1.reduce((b, q) => (Math.abs(q[1] - START.z) < Math.abs(b[1] - START.z) ? q : b)), d = ((LW.get(p) ?? H) - (RW.get(p) ?? H)) / 2;
  START.x += d * Math.cos(p[2]); }
// 南端迴轉（south 接 b1 前段）：內側白線改成外緣往內 4.5 m 的平行線（沿外緣法線），前後漸變接回原本寬度
{
  const road = [...PIECES.south, ...PIECES.b1.slice(1, 25)];
  const outer = road.map(p => [p[0]-RW.get(p)*Math.cos(p[2]), p[1]+RW.get(p)*Math.sin(p[2])]);
  const target = outer.map((q,k) => {
    const a=outer[Math.max(0,k-1)], b=outer[Math.min(outer.length-1,k+1)];
    const dx=b[0]-a[0], dz=b[1]-a[1], len=Math.hypot(dx,dz);
    return [q[0]+4.5*dz/len,q[1]-4.5*dx/len];
  });
  const d=[0]; for(let k=1;k<road.length;k++) d.push(d[k-1]+Math.hypot(road[k][0]-road[k-1][0],road[k][1]-road[k-1][1]));
  road.forEach((p,k)=>{
    const blend=ease(clamp((d[k]-d[78])/(d[90]-d[78]),0,1))*ease(clamp((d[142]-d[k])/(d[142]-d[132]),0,1));
    if(!blend)return;
    const nx=Math.cos(p[2]), nz=-Math.sin(p[2]); let best=Infinity, w=LW.get(p);
    for(let j=0;j<target.length-1;j++){
      const a=target[j], b=target[j+1], dx=b[0]-a[0], dz=b[1]-a[1], den=nx*dz-nz*dx;
      if(Math.abs(den)<1e-9)continue;
      const ax=a[0]-p[0], az=a[1]-p[1], t=(ax*dz-az*dx)/den, u=(ax*nz-az*nx)/den;
      if(u>=0&&u<=1&&Math.abs(t-LW.get(p))<best){best=Math.abs(t-LW.get(p));w=t;}
    }
    LW.set(p,LW.get(p)+(w-LW.get(p))*blend);
  });
}
// 西邊那條路（a1）某個 z 的左右半寬（外側加寬後橫跨車道的線要畫到兩邊白線）
// 西邊那條路是斜的（DA）：橫跨車道的線要跟車道垂直（使用者：地上白線、黑管要垂直上下的白線）。A1P(u, s, zc)：從 z = zc 的中線點，往右（+x 那側）u、順著車道往 +z 走 s 的點
const A1T = (() => { const dx = xA1(1) - xA1(0), l = Math.hypot(dx, 1); return [dx / l, 1 / l]; })(), A1R = [A1T[1], -A1T[0]];
const A1P = (u, s, zc) => [xA1(zc) + A1R[0] * u + A1T[0] * s, zc + A1R[1] * u + A1T[1] * s];
const acrossA1 = (zc, inset = 0) => [A1P(-aL(zc) + inset, 0, zc), A1P(aR(zc) - inset, 0, zc)];
const a1At = (z) => PIECES.a1.reduce((b, p) => (Math.abs(p[1] - z) < Math.abs(b[1] - z) ? p : b)), aL = (z) => LW.get(a1At(z)), aR = (z) => RW.get(a1At(z));
// 切掉的地方：項目入口、換檔區
const isCut = (ex, ez) => {
  const [lx, lz] = toS(ex, ez);
  return (Math.abs(lx - S.RE) < 1 && Math.abs(lz) < S.half + FIL_S) || CUTS.some((c) => inBox(ex, ez, c));   // 曲線進退的入口用它自己的座標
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
const NOISL = (ez) => ez > PARK.z0 && ez < PARK_ISL + 0.05;   /* 2026-12-01 使用者：南端那頭白線到停車格的黑管就停，不接到安全島（原本從 z0 − 0.9 開始） */   /* 2026-12-01 使用者：路邊停車只有進去那一邊是白線，其他三邊才是安全島；格子旁邊到安全島盡頭（車尾那端多 4 公尺）那一段車道邊也是白線，不要緣石 */   /* 2026-12-01 使用者：1～4 項（曲線進退、路邊停車、曲巷、車庫）之間接在一起的地方都是安全島，不是白線（原本停車格北邊有一小段白線） */   // 停車格北邊緊鄰的那一小段是白線、不用安全島；南邊（到曲巷）要有安全島（使用者貼圖：紅線要有、打叉不用）
const ITEMROAD = new Set([...PIECES.diag, ...PIECES.jogR, ...PIECES.a2]);   /* 右邊是安全島的只有項目路 */
const ISL_NZ = 33.5;   /* 2026-12-01 使用者（往車道伸）：曲線進退入口上方那一段斜線的右邊也是安全島，緣石從入口圓角一路接到 z 33.5，之後才是白線（照衛星圖與使用者畫的位置） */
const islN = (ex, ez) => toS(ex, ez)[1] >= -ISL_LZ - 0.4 && ez <= ISL_NZ;
const islandEdge = (x, ex, ez) => x >= XA2 - 2 && (toS(ex, ez)[1] <= ISL_LZ || islN(ex, ez)) && !isCut(ex, ez) && !NOISL(ez);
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
  NOSE.clear();   // 2026-12-01 北端內線改照使用者描的線（LW），不用平滑過的內線
}
for (const side of [1, -1]) {
  let run = [], prev = null, prevCut = false, lastPt = null, sbDone = false;
  const flush = () => { if (run.length > 1 && run.reduce((l, p, i) => l + (i ? Math.hypot(p[0] - run[i - 1][0], p[1] - run[i - 1][1]) : 0), 0) > 1.2) edge(run); run = []; };   // 太短的線頭（切口附近剩下的小白點）不畫
  for (const pt of CENTER) {
    if (lastPt && Math.hypot(pt[0] - lastPt[0], pt[1] - lastPt[1]) < 1e-6) continue;   /* 兩段接頭的重複點：寬度可能差一點點，會畫出一個小鋸齒 */
    lastPt = pt;
    if (side < 0 && SB_EDGE && pt[1] < SB_EDGE.pts[0][1] + 1e-6 && PIECES.a2.includes(pt)) continue;   // 圓角從項目路直線的尾巴就開始
    if (side < 0 && SB_EDGE && SB_EDGE.so.indexOf(pt) >= 0 && SB_EDGE.so.indexOf(pt) < SB_EDGE.ja) { if (!sbDone) { sbDone = true; for (const q of SB_EDGE.pts) run.push(q); prev = SB_EDGE.pts.at(-1); prevCut = false; } continue; }   /* 南端第一點跟項目路最後一點重複、會被上面略過，所以用旗標 */   // 南端急彎右邊線：直接畫圓角
    const [x, z, h] = pt, w = side > 0 ? LW.get(pt) ?? leftW(x, z) : RW.get(pt) ?? H, p = side > 0 && NOSE.has(pt) ? NOSE.get(pt) : [x + side * w * Math.cos(h), z - side * w * Math.sin(h)], cut = isCut(...p) || (side < 0 && z >= ISL_END && ITEMROAD.has(pt) && islandEdge(x, ...p));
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
  ROUTE.push(...[[0, S.z], [S.x, S.z], ...S.arcs(0, 1.5), S.E(S.BOX - 3, 0)].map((p) => W(...p)), null);
  ROUTE.push([XA2, ALLEY.z], [ALLEY.cx, ALLEY.z], null, [ALLEY.cx, ALLEY.n + 3], [ALLEY.cx, ALLEY.s - 3], null);
  ROUTE.push([XA2, GZ], [GARAGE.x1 - 3, GZ], null, [XA2, (PARK.z0 + PARK.z1) / 2 + 4], [PARK.x0 + 2, (PARK.z0 + PARK.z1) / 2]);
}

// 場地配置的主要數字（測試與除錯用）
export const LAYOUT = { SB_EDGE, LW, NOSE, RW, SOUTH: PIECES.south, TH, RB, RBR, SB_N, lists: { WHITE, YELLOW, BLACK, GREEN, ASPHALT, GREY, DECK }, pipes, CURBSEGS, SFARZ, Z0, D, FINISH, ZN, NZ, ZS, ZJ: PIECES.a2[0][1], JB0, JOG_LEN, LIGHT_Z, PARK, ALLEY, GARAGE, GEAR, BRIDGE, RAMP, RAIL, XWALK, S, XA1, XA2, XB1, XB2, SEND, RL, RN };

// ───────── 場地模型 ─────────
const group = new THREE.Group();
group.position.set(OX, 0, OZ);
group.visible = false;
group.userData.perfCat = '駕訓班';   // 效能診斷分類用
scene.add(group);
// 立牌、燈桿、標誌與棚柱。緣石只擋輪胎，車頭外擺時車身會碰到
export const SCHOOL_OBSTACLES = [];
const solid = (name, x, z, parts, h = 0) => SCHOOL_OBSTACLES.push({ name, x: OX + x, z: OZ + z, collision: body(parts, OX + x, OZ + z, h, groundY(x, z)) });
export const COACHES = [];   // 停著的別台大客車，玩家的車會撞到（2026-12-03 使用者：駕訓班的車也要有碰撞）
const coachRigs = [], COACH_PROTO = new Map();   // COACH_PROTO：每種顏色只蓋一台、合併網格，其他同色的複製（2026-12-02 渲染優化）   // 場地裡別台大客車（跟玩家同一個模型）
// 車頭兩角超過紅綠燈停止線多少公尺（負的是還沒到）；只算停止線附近（沿線 4 公尺內），別的路段穿過這條線的延長線不算
export function slPast(x, z, h) { const S = LAYOUT.SL; if (!S) return -99; const nx = Math.sin(S.hr), nz = Math.cos(S.hr), fx = Math.sin(h), fz = Math.cos(h); let m = -99; for (const lx of [-1.25, 1.25]) { const px = x + lx * fz + dims.zf * fx - S.p[0], pz = z - lx * fx + dims.zf * fz - S.p[1]; if (Math.abs(px * nz - pz * nx) < 4) m = Math.max(m, px * nx + pz * nz); } return m; }
const lightCv = document.createElement('canvas'), lightTex = new THREE.CanvasTexture(lightCv); let lightShown = '';   // 紅綠燈旁邊的秒數
let signalGlow, signalVisor, visorShown = -1;
const visorColor = new THREE.Color();
const lampMats = LAMP_OFF.map((c) => ledFace(glowing(basic(c))));
function buildSchoolScene() {
  // 地面：場地內是柏油，外面是草地
  // 草地與柏油只差 1 毫米，兩片又是幾百公尺的大三角形，手機的深度精度分不出上下，倒車畫面會整片閃綠色（#35）。
  // 草地先畫、不寫深度，之後畫的柏油一定蓋得住。深度由底下 20 公分的外圍地面寫（不然最後畫的天空會蓋掉草地）
  const ground = (x0, z0, x1, z1, color, y, order, depthWrite = true) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(x1 - x0, z1 - z0).rotateX(-PI / 2), lambert(color, { depthWrite }));
    if (!depthWrite) {
      groundUV(m.geometry, 7);
      m.material.map = getTurf();
      grassMaterial(m.material);
    }
    m.renderOrder = order;
    m.position.set((x0 + x1) / 2, y, (z0 + z1) / 2);
    group.add(m);
  };
  ground(-450, -400, 510, 600, 0x8a857a, -0.2, -3);   // 場地外面是偏灰的泥土／碎石色（使用者）
  ground(BOUND.x0, BOUND.z0, BOUND.x1, BOUND.z1, 0xffffff, 0, -2, false);   // 路面（車道、各項目）與下面兩塊例外之外，安全島跟白線以外都是草地（使用者）

  // 起點線（終點線）
  line(acrossA1(FINISH), 0.5);

  // 緣石與線的分工：安全島是草地加黃黑緣石（考照要領說的「黑管」就是這種緣石，壓到要扣分）；黃線畫在緣石內側；白線是車道邊線、停止線與格線；狹橋與坡道另有純黑的長條
  const NODRAW = [];   // 壓線判定用的線，畫面上改用緣石畫
  // 安全島有高度（緣石高 15 公分）：草地在 IH 高度，緣石頂面與立起來的側面都是黃黑相間
  const IH = 0.2, CW = 0.5;   // 緣石：高 20 公分、寬 50 公分的黃黑相間方塊（照片）；草地島跟緣石一樣高
  const ISLFILL = [], ISLSTRIP = [];   // ISLSTRIP：入口圓角的白邊弧跟緣石之間那一條，也鋪柏油（使用者圈的：草地凸出來）   // 各安全島圍起來的範圍：裡面一律鋪柏油（使用者：安全島內只會有柏油）
  // 緣石的斷面：兩側立起來、上面兩邊是圓弧倒角（使用者：安全島外觀本身要圓弧狀，不是轉角變圓）；黃黑相間不變
  const CR = 0.14, profFor = (h) => { const w = CW / 2, p = [[-w, 0]]; for (let i = 0; i <= 4; i++) { const t = Math.PI - (Math.PI / 2) * i / 4; p.push([-w + CR + CR * Math.cos(t), h - CR + CR * Math.sin(t)]); } for (let i = 0; i <= 4; i++) { const t = Math.PI / 2 - (Math.PI / 2) * i / 4; p.push([w - CR + CR * Math.cos(t), h - CR + CR * Math.sin(t)]); } p.push([w, 0]); return p; }, PROF = profFor(IH);
  // 黃黑相間照長度切（每 CBL 公尺換一次顏色），不是每一小段換：圓弧那裡的點很密，原本一段一色會變成整段看起來全黃或全黑（使用者）
  const CBL = 0.9;
  /* 各段緣石的端點與顏色（2026-12-02 使用者：兩段接頭都是黃的、中間還多一小截，看起來像斷掉）：新的一段頭或尾離別段的端點不到 0.7 公尺，就直接從那個端點畫起，顏色接相反色 */
  const CEND = [], cnear = (p, r = 0.7) => { let b = null, bd = r;   /* 0.7 內算同一個接頭（延續顏色）；只有 0.25 內才把端點移過去（移太遠會拉出缺口） */ for (const e of CEND) { const d = Math.hypot(e.p[0] - p[0], e.p[1] - p[1]); if (d < bd) { bd = d; b = e; } } return b; };
  let CID = 0;   // 每一條緣石的編號（記在 CURBSEGS 第 5 格）：補縫時不要把斷頭接回自己那一條
  const curbRaw = (pts0, forceCol) => {   /* forceCol：補縫的短短一小段整段用這個顏色（2026-12-02 使用者：車庫旁安全島接車道緣石那裡顏色亂：補縫從別段的尾巴延續顏色、碰到另一段的頭又換色，擠出兩小截 0.3 公尺的黃、黑） */
    const cid = ++CID;
    { let L = 0; for (let k = 1; k < pts0.length; k++) L += Math.hypot(pts0[k][0] - pts0[k - 1][0], pts0[k][1] - pts0[k - 1][1]); if (L < 0.1) { for (let k = 1; k < pts0.length; k++) if (Math.hypot(pts0[k][0] - pts0[k - 1][0], pts0[k][1] - pts0[k - 1][1]) > 1e-6) CURBSEGS.push([pts0[k - 1][0], pts0[k - 1][1], pts0[k][0], pts0[k][1]]); return; } }   // 補縫的極短一小段（10 公分內）只記位置不畫：畫出來是一小截來回的緣石，看起來像一條黑線（2026-12-02 使用者）
    if (pts0.length > 1 && !cnear(pts0[0]) && cnear(pts0.at(-1))) pts0 = [...pts0].reverse();
    const e0 = pts0.length > 1 ? cnear(pts0[0]) : null; if (e0 && Math.hypot(e0.p[0] - pts0[0][0], e0.p[1] - pts0[0][1]) < 0.25) pts0 = [e0.p, ...pts0.slice(1)];   // 把第一點直接移到那個端點（多接一小段會有折角）
    const pts = [], cols = []; let acc = e0 ? (e0.end ? e0.acc : Math.min(e0.first, CBL - 0.01)) : 0, col = e0 ? e0.col : 0, run0 = 0, first = null;   // 接在別段的尾巴：延續那一塊的顏色與長度（不然尾巴剩一小截黑、接著又是黃，看起來像一條黑線）
    for (let k = 0; k + 1 < pts0.length; k++) { const [ax, az] = pts0[k], [bx, bz] = pts0[k + 1], L = Math.hypot(bx - ax, bz - az); if (L < 1e-6) continue; let t = 0; if (!pts.length) pts.push([ax, az]);
      while (t < L - 1e-6) { const st = Math.min(L - t, CBL - acc); t += st; acc += st; run0 += st; pts.push([ax + (bx - ax) * t / L, az + (bz - az) * t / L]); cols.push(col); if (acc >= CBL - 1e-6) { if (first === null) first = run0; acc = 0; col ^= 1; } } }   /* first：第一塊的長度（別段從這一段的頭接出去時，兩邊合起來剛好一塊） */
    if (forceCol !== undefined) for (let k = 0; k < cols.length; k++) cols[k] = forceCol;
    const seg = (list, ax, az, bx, bz, track) => {
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 1e-6) return;
      if (track) CURBSEGS.push([ax, az, bx, bz]);
      const nx = -(bz - az) / len, nz = (bx - ax) / len;
      for (let i = 0; i + 1 < PROF.length; i++) {   // 沿著這一段，斷面上相鄰兩點之間一條帶子
        const [o1, h1] = PROF[i], [o2, h2] = PROF[i + 1];
        list.push(ax + nx * o1, h1 + (h1 >= IH - 1e-6 ? 0.005 : 0), az + nz * o1, ax + nx * o2, h2 + (h2 >= IH - 1e-6 ? 0.005 : 0), az + nz * o2, bx + nx * o1, h1 + (h1 >= IH - 1e-6 ? 0.005 : 0), bz + nz * o1,
          ax + nx * o2, h2 + (h2 >= IH - 1e-6 ? 0.005 : 0), az + nz * o2, bx + nx * o2, h2 + (h2 >= IH - 1e-6 ? 0.005 : 0), bz + nz * o2, bx + nx * o1, h1 + (h1 >= IH - 1e-6 ? 0.005 : 0), bz + nz * o1);
      }
      for (const [px, pz] of [[ax, az], [bx, bz]]) for (let i = 1; i + 1 < PROF.length; i++) list.push(px + nx * PROF[0][0], 0, pz + nz * PROF[0][0], px + nx * PROF[i][0], PROF[i][1], pz + nz * PROF[i][0], px + nx * PROF[i + 1][0], PROF[i + 1][1], pz + nz * PROF[i + 1][0]);   // 兩端的封口（斷面多邊形）
    };
    for (let k = 0; k + 1 < pts.length; k++) { const ex = (k === 0 ? 0.02 : 0), ey = (k === pts.length - 2 ? 0.02 : 0), dx = pts[k + 1][0] - pts[k][0], dz = pts[k + 1][1] - pts[k][1], l = Math.hypot(dx, dz) || 1; if (Math.hypot(dx, dz) > 1e-6) CURBSEGS.push([pts[k][0], pts[k][1], pts[k + 1][0], pts[k + 1][1], cid]); seg(cols[k] ? BLACK : YELLOW, pts[k][0] - dx / l * ex, pts[k][1] - dz / l * ex, pts[k + 1][0] + dx / l * ey, pts[k + 1][1] + dz / l * ey, false); }   // 頭尾各多 2 公分，跟別段接頭疊一點，不會露出細縫
    if (cols.length) { if (!e0) CEND.push({ p: pts[0], col: cols[0], first: first ?? run0 }); CEND.push({ p: pts.at(-1), col, acc, end: true });   /* col／acc：下一塊該畫的顏色、那一塊已經畫了多長 */ }
    /* 2026-12-01 直角轉角補角（使用者：停車格安全島跟車道緣石沒直角接起來）：每段是各自的方塊，轉角外側會缺一塊；轉彎超過 25 度的頂點，把進來那一段沿原方向多延伸半個緣石寬 */
    const P0 = pts0.filter((p, k) => k === 0 || Math.hypot(p[0] - pts0[k - 1][0], p[1] - pts0[k - 1][1]) > 1e-6);
    for (let k = 1; k + 1 < P0.length; k++) {
      const [ax, az] = P0[k - 1], [px, pz] = P0[k], [bx, bz] = P0[k + 1], l1 = Math.hypot(px - ax, pz - az), l2 = Math.hypot(bx - px, bz - pz), ux = (px - ax) / l1, uz = (pz - az) / l1;
      if ((ux * (bx - px) + uz * (bz - pz)) / l2 > Math.cos(25 * Math.PI / 180)) continue;
      const j = pts.findIndex((q) => Math.hypot(q[0] - px, q[1] - pz) < 1e-6), c = cols[Math.max(0, j - 1)];
      seg(c ? BLACK : YELLOW, px, pz, px + ux * CW / 2, pz + uz * CW / 2, false);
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
  const nearCg = (() => { const g = new Map(); for (const p of CENTER) { const k = Math.floor(p[0] / 4) * 8192 + Math.floor((p[1] + 2000) / 4); (g.get(k) || g.set(k, []).get(k)).push(p); } return (x, z, r, f) => { const R = Math.ceil(r / 4), bx = Math.floor(x / 4), bz = Math.floor((z + 2000) / 4); for (let i = -R; i <= R; i++) for (let j = -R; j <= R; j++) { const a = g.get((bx + i) * 8192 + bz + j); if (a) for (const p of a) f(p); } }; })();
  const nearC = gridOf(() => CENTER), nearA = gridOf(() => alleyRoad), nearE = gridOf(() => extraRoads);
  // 車道：緣石點如果落在某個中線點的車道寬度內（照那一側的寬度 LW／RW 再加 0.2）就算路面（2026-12-01 車道照衛星圖變窄、各段寬度不同，原本一律 2.95 公尺會把貼著窄車道的緣石刪掉）
  const nearC2 = (x, z) => { let hit = false; nearCg(x, z, 4.5, (p) => { const dx = x - p[0], dz = z - p[1], al = dx * Math.sin(p[2]) + dz * Math.cos(p[2]); if (Math.abs(al) > 0.6) return; const lat = dx * Math.cos(p[2]) - dz * Math.sin(p[2]), w = lat > 0 ? (LW.get(p) ?? H) : (RW.get(p) ?? H); if (Math.abs(lat) < w + 0.2) hit = true; }); return hit; };
  const nearLane = ([x, z]) => nearC2(x, z) || nearA(x, z, 3.8) || nearE(x, z, 3.0);   // 緣石緊貼黑管：曲巷中線 3.8 公尺內、曲線進退中線 3.0 公尺內才算路面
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
  const smooth3 = (P) => { const turn = (k) => { if (k === 0 || k === P.length - 1) return 9; const a1 = Math.atan2(P[k][0] - P[k - 1][0], P[k][1] - P[k - 1][1]), a2 = Math.atan2(P[k + 1][0] - P[k][0], P[k + 1][1] - P[k][1]); let d = Math.abs(a2 - a1); if (d > PI) d = 2 * PI - d; return d; }, fixed = P.map((_, k) => turn(k) > 0.7 || (k > 0 && turn(k - 1) > 0.7) || (k < P.length - 1 && turn(k + 1) > 0.7)); let q = P.map((p) => p.slice()); for (let it = 0; it < 4; it++) q = q.map((p, k) => (fixed[k] ? p : [(q[k - 1][0] + 2 * p[0] + q[k + 1][0]) / 4, (q[k - 1][1] + 2 * p[1] + q[k + 1][1]) / 4])); return q; };   /* 直角（轉 40 度以上）的角保持方的 */   /* 黑管的內縮線用最近中線點推出來，在 T 字凹角會一抖一抖，平滑一下（使用者：所有線都要順） */
  const kerb = (id, pts, centers, d = GAP, curbPts = pts, bw = 9, nS = 0, nE = 0) => { const cc = dense(centers, 0.5), inner = smooth3(away(pts, cc, id === 's' ? -0.12 : -0.25)); /* 曲線進退的路面窄，黑管內縮少一點 */ addPipe(id, inner, NODRAW, 0.06, TUBE_W); ribbon(YELLOW, pts, 0.34); tube(inner); curb(awayB(curbPts, cc, d, nS, nE)); };
  // 入口圓角（白線之前）：只有安全島。緣石沿著圓角外側（朝圓心的方向）推出去，起點貼著車道的白邊線（0.45 公尺）、到入口白線處是 GAP，這樣緣石跟白線才接得起來
  const filletIsland = (arc, c) => {
    const off = (extra) => arc.map((p, k) => { const dx = c[0] - p[0], dz = c[1] - p[1], l = Math.hypot(dx, dz), t = k / (arc.length - 1), dd = 0.3 + (GAP - 0.3) * t * t * (3 - 2 * t) + extra; return W(p[0] + dx / l * dd, p[1] + dz / l * dd); });
    curbRaw(off(0));   /* 不用 curb() 過濾：曲線進退的座標跟斜線差幾度，圓角起點會被當成路面刪掉一段，緣石接不到白線（使用者圈的安全島不見） */
    ISLSTRIP.push([arc.map((p) => W(...p)), off(0)]);
  };
  // 1. 曲線進退：兩側都是壓管，入口的兩個轉角跟車道的邊線接在一起。進口直線 16.5 公尺，接左彎半圓、右彎半圓，出口後 14 公尺的停車區（盡頭也有壓管）
  const s = S;
  const sw = (pts) => pts.map((p) => W(...p));
  const sCenter = sw([[s.x0, s.z], [s.x, s.z], ...s.arcs(0), s.E(0, 0)]);
  extraRoads.push(...dense(sCenter.slice(0, -1).concat([W(...s.E(s.BOX - 3.3, 0))]), 0.5));   /* 盡頭縮 3.3 公尺（盒子改 9 公尺後，縮 2.6 會把盡頭那道緣石當成路面刪掉；使用者圈的安全島不見） */   // 盡頭那頭縮 2.6 公尺：圍起來的緣石外面要有緣石
  { const fa = arcPts([s.RE + FIL_S, s.z + s.half + FIL_S], FIL_S, PI, 1.5 * PI), rest = [[s.x, s.z + s.half], ...s.arcs(s.half), s.E(0, s.half), s.E(0, -s.half)];
    kerb('s', sw(s.cutU([...s.arcsFrom(s.half), s.E(0, s.half)])), sCenter, GAP, sw([fa.at(-1), ...rest.slice(0, -1)]), 11);   // 黃線、黑管從入口白線開始；緣石從路口就有
    filletIsland(fa, [s.RE + FIL_S, s.z + s.half + FIL_S]); }
  { /* 下緣：入口下面的安全島邊是使用者描的大圓弧＋小圓弧（TIP_*），接到曲線進退下緣的緣石（離黃線 GAP） */
    const ae = Math.atan2(TIP_U[1], TIP_U[0]), tip = []; let lxE = null;   // 大圓弧從最下面（角度 PI，跟橫的緣石相切）轉到相切點（角度 ae），小圓弧同方向繼續轉，轉到碰到曲線進退下緣緣石為止
    for (let k = 0; k <= 40; k++) { const a = PI + (ae - PI) * k / 40; tip.push([TIP_C[0] + TIP_R * Math.cos(a), TIP_C[1] + TIP_R * Math.sin(a)]); }
    for (let k = 1; k <= 200; k++) { const a = ae - (k / 200) * 1.5 * PI, q = [TIP_C2[0] + TIP_R2 * Math.cos(a), TIP_C2[1] + TIP_R2 * Math.sin(a)], l = toS(...q); tip.push(q); if (l[1] >= -s.half - GAP) { lxE = l[0]; break; } }
    { /* 尖角改圓（使用者 2026-12-01）：小圓弧在離曲線進退下緣緣石 1.2 公尺處就停，用二次曲線順著接到緣石上、往裡面 1.5 公尺的點（在曲線進退自己的座標裡算） */
      const Lz = -s.half - GAP, i0 = tip.findIndex((q) => toS(...q)[1] >= Lz - 1.2);
      if (i0 > 1 && lxE !== null) { const P0 = toS(...tip[i0]), Pm = toS(...tip[i0 - 1]), tl = Math.hypot(P0[0] - Pm[0], P0[1] - Pm[1]), T0 = [(P0[0] - Pm[0]) / tl, (P0[1] - Pm[1]) / tl], tt = (Lz - P0[1]) / T0[1], P1 = [P0[0] + T0[0] * tt, Lz], P2 = [P1[0] + 1.5, Lz];
        tip.length = i0; for (let k = 0; k <= 12; k++) { const t = k / 12, a = (1 - t) * (1 - t), b = 2 * t * (1 - t), c = t * t; tip.push(W(a * P0[0] + b * P1[0] + c * P2[0], a * P0[1] + b * P1[1] + c * P2[1])); } lxE = P2[0]; } }
    curbRaw(dense(tip, 0.5));
    const rest = [[s.x, s.z - s.half], ...s.arcs(-s.half), s.E(0, -s.half)].filter((p, i) => i > 0 || lxE === null || lxE < s.x);
    kerb('s', sw(s.cutU([...s.arcsFrom(-s.half), s.E(0, -s.half)])), sCenter, GAP, sw([[lxE ?? s.RE + FIL_S, s.z - s.half], ...rest]), 11); }
  // 兩個彎的內側是草地安全島（內半徑那一側的半圓）
  for (const [c, a0, a1] of [[s.c1, PI / 2, s.a1e], [s.c2, s.a2s, s.a2e]]) {
    const poly = sw(arcPts(c, Math.min(s.R1, s.R2) - s.half - 0.5, a0, a1, 0.8)), [cx, cz] = W(...c);   // 從圓心扇形填滿
    
  }
  // 兩端的白線都有黑管（使用者：曲線進退/8）：入口那條橫線與出口盡頭那條橫線，白色油漆條（寬 34 公分）加黑管，畫法跟黃線配黑管一樣只是改成白色。入口那條是一定要開過去的，黑管只畫不計分；盡頭那條壓到扣分
  line(sw([s.inP(-s.half), s.inP(s.half)]), 0.34);
  tube(sw([s.inP(-s.half), s.inP(s.half)]));
  { const cap = sw([s.cutU([...s.arcsFrom(s.half), s.E(0, s.half)]).at(-1), s.cutU([...s.arcsFrom(-s.half), s.E(0, -s.half)]).at(-1)]); ribbon(WHITE, cap, 0.34); tube(cap); }   // 盡頭這條線後面還塞得下一台大客車（至少後輪要能開過去），所以只畫、不計分
  // 出口盡頭：先是白線＋黑管，後面隔 9 公尺才用緣石圍起來（使用者：白線跟圍起來的地方塞得下一台大客車、至少後輪過得去；車身 9.2 公尺），兩側的緣石一路接到這道收邊
  // 盡頭整圈都是安全島的緣石（使用者：看錯了，都是安全島，不是石墩）：兩側一路接到最後面，最後面再封起來；白線後面留 9 公尺（使用者：後輪過白線再多一些距離就好，11 公尺太長）
  curb(dense(sw([s.E(0, s.half + GAP), s.E(s.BOX, s.half + GAP), s.E(s.BOX, -s.half - GAP), s.E(0, -s.half - GAP)]), 1));
  // 2. 路邊停車格：靠車道那一邊是開口，其餘三邊是壓管，兩端接上車道的邊線
  { const xs = PARK.x0; const pts = [[xs, PARK.z0 - PARK.slant], [PARK.x1, PARK.z0], [PARK.x1, PARK.z1], [xs, PARK.z1 + PARK.slant]]; const inn = [[xs, PARK.z0 + 0.25], [PARK.x1 - 0.25, PARK.z0 + 0.25], [PARK.x1 - 0.25, PARK.z1 - 0.25], [xs, PARK.z1 - 0.25]]; addPipe('park', inn, NODRAW, 0.06, TUBE_W); ribbon(YELLOW, pts, 0.34); tube(inn); }   // 黑管貼在黃線的內側   // 外框是黃線＋黑管（照片）；口這一端的端點接到口上的白線（xs），又不凸出安全島緣石
  // 停車格後面（北端）只有一條橫線：黃線加黑管（外框那條）。原本的「白橫線加黑管」就是改成這條黃線加黑管（使用者說的），格子裡不再另外畫白橫線
  {
    // 照片 路邊停車/4、6：停車格後面的緣石是一條比格子長很多的直線（離黃線約 2.5 公尺），前面（南端）離黃線近、後面（北端）離得遠，兩頭斜切後轉回路邊（使用者：前面有點距離、後面很遠）
    const gb = PARK_BACK /* 2026-12-02 使用者：格子後面（靠安全島那邊）的黃線太靠近安全島，改成跟車頭那端一樣（GAP）；之前為了離 S 下緣緣石遠一點改成 0.5 */, za = PARK.z0 - GAP, zb = PARK_ISL, ex = EA + 0.3;   // 長方形格子；安全島都是直角（使用者）。車頭那一端離黃線跟曲線進退一樣近（GAP），車尾那一端離 4 公尺（跟倒車入庫末端一樣遠）
    ISLFILL.push([[ex, za], [PARK.x1 + gb, za], [PARK.x1 + gb, zb], [ex, zb]]);   // 緣石跟車道邊的緣石畫成同一條（見下面「項目車道右邊」那段），轉角才是直角
  }
  line([[PARK.x0, PARK.z0 - PARK.slant], [PARK.x0, PARK.z1 + PARK.slant]], 0.16);
  // 3. 曲巷（T 字）：直巷的兩個轉角接上車道的邊線
  const a = ALLEY, ax = a.cx - a.half, CH = 2.2;   // CH：緣石轉角斜切的長度
  {
    // 曲巷：黃線配黑管畫整個 T 字；外面的緣石自己算外框（沿 T 字往外 D 公尺，凹進去的轉角用圓弧接順，盡頭的角斜切），兩頭接入口圓角的緣石
    const D = GAP, R = 2, arcS = arcPts([EA + FIL, a.z + a.half + FIL], FIL, PI, 1.5 * PI), arcN = arcPts([EA + FIL, a.z - a.half - FIL], FIL, PI / 2, PI), cen = [[EA, a.z], [a.cx, a.z], [a.cx, a.n], [a.cx, a.s]];
    const rc = (p0, c, p1, r) => { const l0 = Math.hypot(c[0] - p0[0], c[1] - p0[1]), l1 = Math.hypot(p1[0] - c[0], p1[1] - c[1]), t = Math.min(r, l0 / 2, l1 / 2), A = [c[0] + (p0[0] - c[0]) * t / l0, c[1] + (p0[1] - c[1]) * t / l0], B = [c[0] + (p1[0] - c[0]) * t / l1, c[1] + (p1[1] - c[1]) * t / l1], o = []; for (let k = 0; k <= 24; k++) { const u = k / 24; o.push([(1 - u) * (1 - u) * A[0] + 2 * u * (1 - u) * c[0] + u * u * B[0], (1 - u) * (1 - u) * A[1] + 2 * u * (1 - u) * c[1] + u * u * B[1]]); } return o; };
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
  // 口子那一小段往外開的弧也計分（2026-12-02 使用者：倒車入庫壓到黑管沒扣分）
  kerb('garage', [gq(1).at(-1), [g.x1, g.z1], [g.x1, g.z0], gq(-1)[gq(-1).length - 1]], [[EA, GZ], [g.x1, GZ]], 0.9, [[g.x1, g.z1]], 5, 0, 0);
  for (const sg of [1, -1]) { const fp = gq(sg), cc = dense([[EA, GZ], [g.x1, GZ]], 0.5); ribbon(YELLOW, fp, 0.34); const ft = away(fp, cc, -0.25); addPipe('garage', ft, NODRAW, 0.06, TUBE_W); tube(ft); }   /* 2026-12-02 使用者：FSD 倒車入庫壓到口子的黑管沒扣分。口子這兩小段弧的黑管原本只畫不計分，改成跟裡面的黑管一樣計分 */
  line([[g.x0 + 0.9, g.z0 - 0.45], [g.x0 + 0.9, g.z1 + 0.45]], 0.16);
  {
    // 倒車入庫的安全島：兩側離黃線 GAP（跟曲線進退一樣），尾端離 4 公尺（使用者：停車末端跟安全島有很大距離，照片 倒車入庫/5），入口圓弧同圓心、半徑小一點，尾端轉角斜切
    const ds = GAP, de = GAR_END - g.x1 /* 2026-12-02 使用者：尾端安全島移到「貼近格子」與「T 字上緣緣石」的中間，黑管不動（黑管到安全島約 3.2）。緣石只擋輪胎，車尾懸空伸到安全島上方也停得下 */, cS = [EA + FIL_G, g.z1 + FIL_G], cN = [EA + FIL_G, g.z0 - FIL_G], xe = g.x1 + de, zs = g.z1 + ds, zn = g.z0 - ds;
    const tg = (c, a0, a1, d0, d1) => { const o = []; for (let k = 0; k <= 16; k++) { const t = k / 16, e = t * t * (3 - 2 * t), r = FIL_G - (d0 + (d1 - d0) * e), an = a0 + (a1 - a0) * t; o.push([c[0] + r * Math.cos(an), c[1] + r * Math.sin(an)]); } return o; };   // 入口圓弧外的緣石：貼車道邊那頭離 0.3，慢慢拉到離黃線 ds，跟車道邊緣石接順
    { const pl = dense([...tg(cS, PI, 1.5 * PI, 0.3, ds), [xe, zs], [xe, zn], ...tg(cN, PI / 2, PI, ds, 0.3)], 1); curbRaw(pl); ISLFILL.push(pl); }   // 尾端轉角直角（使用者）
  }
  // 項目車道右邊、各項目的開口之間，白邊線外面貼著一道安全島緣石（使用者：框起來的那些地方是安全島，不是只有白線；照片 路邊停車/1、2 白線外面就是黃黑緣石）
  {
    const dd = H + 0.3, lzS = ISL_LZ;   // 緣石內側貼著原本白線的位置
    let run = [], parkDone = false;
    const flush = () => { if (run.length > 1) curb(dense(run, 1)); run = []; };
    for (const pt of [...PIECES.diag, ...PIECES.jogR, ...PIECES.a2]) { const [x, z, h] = pt, H = RW.get(pt) ?? 1.75, dd = H + 0.3;   /* 只沿項目路（原本掃整條中線，車道變窄後在紅綠燈前也長出緣石） */
      if (x < XA2 - 2 || z < ISL_END) { flush(); continue; }
      const ex = x - H * Math.cos(h), ez = z + H * Math.sin(h);
      if (NOISL(ez) || (ez > PARK.z0 - GAP && ez < PARK.z0 + 0.01)) {   /* 2026-12-01 使用者：停車格安全島的緣石要跟車道邊的緣石直角接起來。原本兩條分開畫，接頭差一點再被補縫斜接；改成車道緣石直接繞過停車格安全島（北端轉角 → 外側 → 南端轉角）成一條 */
        if (!parkDone) { const xl = x - dd * Math.cos(h), xo = PARK.x1 + PARK_BACK, za = PARK.z0 - GAP, zb = PARK_ISL; run.push([xl, zb], [xo, zb], [xo, za], [xl, za]); parkDone = true; }
        continue;
      }
      if (isCut(ex, ez) || inTip(ex, ez) || (toS(ex, ez)[1] > lzS && !islN(ex, ez))) { flush(); continue; }   // 路邊停車南邊的車道邊緣石停在停車格的安全島緣石（離停車格 GAP）那裡，不要多出一塊（使用者打叉）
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
      CURBSEGS.forEach((sg, i) => { if (i === e.i || (sg[4] && sg[4] === CURBSEGS[e.i][4])) return; const p = dseg(e.x, e.z, sg), d = Math.hypot(p[0] - e.x, p[1] - e.z); if (d < best) { best = d; np = p; } });
      if (np && best > 0.02) { const sg = CURBSEGS[e.i], dx = sg[2] - sg[0], dz = sg[3] - sg[1], vx = np[0] - e.x, vz = np[1] - e.z, l = Math.hypot(dx, dz) || 1; if (Math.abs(dx * vz - dz * vx) / l > 0.05 * best) fixes.push([[e.x, e.z], np]); }   /* 補的線跟斷頭那段在同一直線上（會疊在原本的緣石上、顏色亂掉）就不補（2026-12-02 使用者：這邊安全島顏色有問題） */
    }
    for (const f of fixes) { const a = cnear(f[0]), b = cnear(f[1]), fc = a && !a.end ? a.col : b && !b.end ? b.col : (a || b)?.col; curbRaw(f, fc); }   // 補縫整段跟接上去的那一段的頭同色（兩邊都是別段的尾巴時用其中一邊的顏色）
    /* 第二輪（使用者圈的安全島不見）：還懸空的端點（重複的線段只算一次），跟 3.4 公尺內最近的另一個懸空端點兩兩接起來；車道開口都比 3.5 公尺寬，不會被封起來 */
    const uniq = new Map(); for (const sg of CURBSEGS) { const a = key(sg[0], sg[1]), b = key(sg[2], sg[3]); uniq.set(a < b ? a + '|' + b : b + '|' + a, sg); }
    const cnt = new Map(), pos = new Map(); for (const [ax, az, bx, bz] of uniq.values()) for (const [x, z] of [[ax, az], [bx, bz]]) { const k = key(x, z); cnt.set(k, (cnt.get(k) || 0) + 1); pos.set(k, [x, z]); }
    const ends = [...cnt].filter(([, n]) => n === 1).map(([k]) => pos.get(k)), used = new Set();
    const nearest = (i) => { let b = 3.4, j = -1; ends.forEach((q, m) => { if (m !== i && !used.has(m)) { const d = Math.hypot(q[0] - ends[i][0], q[1] - ends[i][1]); if (d < b) { b = d; j = m; } } }); return j; };
    ends.forEach((p, i) => { if (used.has(i)) return; const j = nearest(i); if (j < 0 || nearest(j) !== i) return; used.add(i); used.add(j); curbRaw(dense([p, ends[j]], 0.5)); });
  }
  // 兩條車道貼在一起的那一段：中間只有窄窄的白色槽化線（斜條紋）
  for (let z = Math.max(ZS, SEND[1]) + 6; z < Math.min(PIECES.a2[0][1], JB0) - 3; z += 2.6) {   // 斜條的兩頭切齊兩邊的白線（平行四邊形，兩端是跟車道平行的直邊）：不凸出白線外、也不留縫（使用者）
    const ax = XB1 + H, bx = XA2 - HL2, len = Math.hypot(bx - ax, 2.2), t = 0.3 * len / (bx - ax) / 2, y = PAINT_Y, za = z + 2.2, zb = z;
    WHITE.push(ax, y, za - t, ax, y, za + t, bx, y, zb + t, ax, y, za - t, bx, y, zb + t, bx, y, zb - t);
  }
  // 7. 換檔穩定測試：兩側就是一般的白色車道邊線（壓到扣分），起點與終點各一條白線
  for (const z of [GEAR.z0, GEAR.z1]) line([[XB1 - (LANE_W - 1.78), z], [XB1 + 1.78, z]], 0.3);   /* 換檔起終點線橫跨整個車道（車道加寬後原本只畫到中線兩側 1.75） */
  // 8. 狹橋：淺色橋面，四條黑管夾出左右兩條輪道
  fill(ASPHALT, BXC - LANE_W / 2, BRIDGE.z0, BXC + LANE_W / 2, BRIDGE.z1, 0.001);   // 狹橋路面也是柏油（使用者：照片都是柏油路，不是灰色）
  for (const sg of [-1, 1]) for (const d of TRACK) { const pts = [[BXC + sg * d, BRIDGE.z0], [BXC + sg * d, BRIDGE.z1]]; addPipe('bridge', pts, NODRAW, 0.06, TUBE_W); ribbon(YELLOW, pts, 0.34); tube(pts); }
  // 9. 紅綠燈：停止線
  // 2026-12-01 使用者畫的斜度（照片 紅綠燈/2）：停止線不跟車道垂直，比垂直再轉 SL_TILT（往右那端往後）。LPr(u, a)：轉過的座標，u 沿停止線（左正）、a 跟停止線垂直往前
  const SL_TILT = 10 * PI / 180, hr = LP[2] - SL_TILT, LPr = (u, a) => [LP[0] + u * Math.cos(hr) + a * Math.sin(hr), LP[1] - u * Math.sin(hr) + a * Math.cos(hr)];
  const latOf = (u, a) => { const p = LPr(u, a); return (p[0] - LP[0]) * Math.cos(LP[2]) - (p[1] - LP[1]) * Math.sin(LP[2]); };   // 點離車道中線的橫向距離（左正）
  const uAt = (lat, a) => (lat - latOf(0, a)) / Math.cos(SL_TILT);   // 沿停止線走到橫向距離 lat 的 u
  const SL_A = 1.0;   // 停止線比 LP 再往前（往斑馬線）1 公尺（2026-12-01 使用者：衛星圖上白白的那塊）
  line([LPr(uAt(-(RW.get(LP) ?? H), SL_A), SL_A), LPr(uAt(LW.get(LP) ?? H, SL_A), SL_A)], 0.4);   /* 停止線兩端剛好到兩條白線 */
  LAYOUT.SL = { p: LPr(0, SL_A), hr };   // 畫出來的停止線（斜的）：判定闖紅燈、FSD 停車都用這條（2026-12-02 原本用 LIGHT_Z，比畫的線早 1 公尺多）
  { const q = PIECES.jogB[PIECES.jogB.indexOf(LP) + 3], am = (q[0] - LP[0]) * Math.sin(LP[2]) + (q[1] - LP[1]) * Math.cos(LP[2]) + 2;   /* +2：照衛星圖白條離停止線有一段距離（使用者） */
    // 4 條白條：整排跟停止線平行、每條跟停止線垂直；最左、最右那條離白線遠一點（中心離白線 1.1，照片 紅綠燈/2）
    // 左右對稱（2026-12-01 使用者）：沿這一排往左右找實際碰到兩條白線的位置（這裡車道在彎，不能用停止線那一點的路寬），兩邊各留 1.1
    const pc = [...PIECES.jogB, ...PIECES.b2], edgeU = (dir) => { for (let u = 0; Math.abs(u) < 6; u += dir * 0.02) { const p = LPr(u, am), c = pc.reduce((b, q) => (Math.hypot(q[0] - p[0], q[1] - p[1]) < Math.hypot(b[0] - p[0], b[1] - p[1]) ? q : b)), lat = (p[0] - c[0]) * Math.cos(c[2]) - (p[1] - c[1]) * Math.sin(c[2]); if (dir > 0 ? lat >= (LW.get(c) ?? H) : lat <= -(RW.get(c) ?? H)) return u; } return dir * 2.2; };
    const eL = edgeU(1), eR = edgeU(-1); for (let k = 0; k < 4; k++) { const u = eR + (k + 1) * (eL - eR) / 5;   /* 2026-12-02 使用者：平均分配，四條加兩邊白線五個間隔一樣寬（原本兩端各留 1.1） */ ribbon(WHITE, [LPr(u, am - 0.8), LPr(u, am + 0.8)], 0.5); } }
  // 10. 坡道：同樣四條黑管夾出左右兩條輪道；上坡段有兩條白線，前輪要停在兩條線之間
  const r = RAMP, yOf = (x, z) => groundY(rxc(z), z) + 0.06;
  for (const sg of [-1, 1]) for (const d of TRACK) { const pts = [[rxc(r.up1 - 6.5) + sg * d, r.up1 - 6.5], [rxc(r.up1) + sg * d, r.up1]];   // 黃線配黑管只有上坡接近坡頂那一小段：從比下面那條停車線再低一點開始，到坡頂橫線為止（照片 上坡起步/4）
    addPipe('ramp', pts, NODRAW, yOf, TUBE_W); ribbon(YELLOW, pts, 0.34, (x, z) => groundY(rxc(z), z) + PAINT_Y); tube(pts, (x, z) => groundY(rxc(z), z)); }
  // 坡道兩側：白色邊線（離牆約 0.9 公尺，照片裡線與緣石牆之間有一小段路面），外面是實心的黃黑緣石牆（高 55 公分，照片裡左邊那面又高又厚、右邊矮一點），碰到算撞到
  for (const sg of [-1, 1]) {
    const offset = (sg > 0 ? W_N : W_N - LANE_W) / Math.cos(DB);   // 與平路用相同的垂直偏移，換算到固定 z 的交點。
    ribbon(WHITE, [r.up0 - 0.3, r.up0, r.up1, r.top1, r.dn1, r.dn1 + 0.3].map((z) => [xB2(z) + offset, z]), 0.15, (x, z) => groundY(rxc(z), z) + PAINT_Y);   /* 坡道兩側白線就是前後車道白線的延續，一樣寬（照片 上坡起步/1、3） */
    const WH = 0.55, xi = (z) => rxc(z) + sg * r.half, xcz = (z) => rxc(z) + sg * (r.half + 0.25), RP = profFor(WH);
    for (let z = r.up0, k = 0; z < r.dn1 - 1e-6; z += 1.2, k++) {
      const z2 = Math.min(z + 1.2, r.dn1), ya = groundY(rxc(z), z), yb = groundY(rxc(z2), z2), list = k % 2 ? BLACK : YELLOW, xa = xcz(z), xb = xcz(z2);
      for (let i = 0; i + 1 < RP.length; i++) {   // 斷面（兩側立起來、上面兩邊圓弧倒角，使用者：安全島要圓弧）沿著這一小段的帶子
        const [o1, h1] = RP[i], [o2, h2] = RP[i + 1];
        list.push(xa + o1, ya + h1, z, xa + o2, ya + h2, z, xb + o2, yb + h2, z2, xa + o1, ya + h1, z, xb + o2, yb + h2, z2, xb + o1, yb + h1, z2);
      }
    }
    for (const [zc, list] of [[r.up0, YELLOW], [r.dn1, (Math.ceil((r.dn1 - r.up0) / 1.2) - 1) % 2 ? BLACK : YELLOW]]) { const yc = groundY(rxc(zc), zc), xc = xcz(zc); for (let i = 1; i + 1 < RP.length; i++) list.push(xc + RP[0][0], yc, zc, xc + RP[i][0], yc + RP[i][1], zc, xc + RP[i + 1][0], yc + RP[i + 1][1], zc); }   // 兩端的封口（斷面多邊形）
    CURBSEGS.push([xi(r.up0), r.up0, xi(r.dn1), r.dn1, 0, true]);
  }
  for (const z of [r.stop0, r.stop1]) ribbon(WHITE, [[rxc(z) - LANE_W / 2, z], [rxc(z) + LANE_W / 2, z]], 0.3, (x, z) => groundY(rxc(z), z) + PAINT_Y);   // 前輪要停在這兩條粗線之間
  // 坡頂邊緣還有一條橫跨整條路的白線（使用者提醒：最上面還有一條）
  for (const z of [r.up1 - 0.075, r.up1 + 0.075]) {
    ribbon(WHITE, [[rxc(r.up1) - LANE_W / 2, z], [rxc(r.up1) + LANE_W / 2, z]], 0.15, (x, z) => groundY(rxc(z), z) + PAINT_Y);
  }
  // 上坡的橫向白線只有三條（使用者：最上端一條、前輪停的兩條）：坡頂邊緣、stop0、stop1
  {
    const P = [], PS = [], top = (r.up1 - r.up0) * r.grade, x0 = (z) => rxc(z) - r.half, x1 = (z) => rxc(z) + r.half;
    const quad = (p1, p2, p3, p4, L = P) => L.push(...p1, ...p2, ...p3, ...p1, ...p3, ...p4);
    const prof = [[r.up0, 0], [r.up1, top], [r.top1, top], [r.dn1, 0]];
    for (let k = 0; k < 3; k++) {
      const [za, ya] = prof[k], [zb, yb] = prof[k + 1];
      quad([x0(za), ya, za], [x1(za), ya, za], [x1(zb), yb, zb], [x0(zb), yb, zb]);
      for (const x of [x0, x1]) quad([x(za), 0, za], [x(za), ya, za], [x(zb), yb, zb], [x(zb), 0, zb], PS);   // 側面（從側邊看是水泥色，跟上面的柏油不同色）
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(P), 3));
    geo.computeVertexNormals();
    group.add(new THREE.Mesh(groundUV(geo), roadMaterial(basic(0x43474e, { side: THREE.DoubleSide, map: asphalt }))));
    const gs = new THREE.BufferGeometry();
    gs.setAttribute('position', new THREE.BufferAttribute(new Float32Array(PS), 3));
    gs.computeVertexNormals();
    group.add(new THREE.Mesh(gs, lambert(0xb4ae9d, { side: THREE.DoubleSide })));
  }
  // 12. 鐵路平交道：停止線、黑管、黃條（照片裡路面上沒有鐵軌與枕木，只有旁邊的警示燈與柵欄，所以不畫）
  line(acrossA1(RAIL.stop), 0.4);
  tube(acrossA1(RAIL.stop, 0.1));   // 停止線上的黑管（照片 行人穿越道／鐵路平交道：停止線的位置有一條黑管橫跨車道）；停妥後要開過去，所以只畫、不計分
  // 平交道的地上標示（照片 鐵路平交道/2）：停止線之後、鐵軌之前，一排橫跨車道的黃色長條（約 8 條，每條寬 0.45、順著行車方向 1.8 公尺）
  { const zc = RAIL.stop - RAIL.bar0, bl = RAIL.bar0 - RAIL.bar1; for (let u = -aL(zc) + 0.45; u < aR(zc) - 0.5; u += 0.65) { const a = A1P(u, 0, zc), b = A1P(u + 0.45, 0, zc), c = A1P(u + 0.45, bl, zc), d = A1P(u, bl, zc); YELLOW.push(a[0], PAINT_Y, a[1], b[0], PAINT_Y, b[1], c[0], PAINT_Y, c[1], a[0], PAINT_Y, a[1], c[0], PAINT_Y, c[1], d[0], PAINT_Y, d[1]); } }   /* 黃條順著車道方向（車道是斜的） */
  // 13. 行人穿越道：停止線與斑馬線
  line(acrossA1(XWALK.stop), 0.4);
  tube(acrossA1(XWALK.stop, 0.1));   // 停的位置那一條
  tube(acrossA1(XWALK.stop + XWALK.pre, 0.1));   // 進去那一條（碰到會觸發鈴響，使用者說的；離停的位置有一段距離），只畫、不計分
  // 行人穿越道（照片 行人穿越道/2 放大看、影片 18:40）：前後兩條細框線是水平的（橫過車道，使用者：上下是水平的），裡面的粗白條斜（約 24 度），粗條只畫在兩條框線之間，像斜紋
  {
    const zf1 = XWALK.z1 + 0.4, zf2 = zf1 + 1.8, mf = 0, mb = 0.22, dm = mb - mf, hx = H;   // 左右延伸到白線中心（跟白線同色，疊在一起，不留灰縫）
    for (const sf of [0, zf2 - zf1]) ribbon(WHITE, [A1P(-aL(zf1), sf, zf1), A1P(aR(zf1), sf, zf1)], 0.15);   /* 框線跟車道垂直 */   // 框線跟停止線一樣粗（使用者：框線要跟起點線平行，原本太細，縮小看會變成只剩歪的白條）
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
      poly = clip(poly, 0, -aL(zf1), true); if (poly.length) poly = clip(poly, 0, aR(zf1), false);   /* 外側加寬後左右不對稱 */
      if (poly.length) poly = clip(poly, 1, zf1, true);
      if (poly.length) poly = clip(poly, 1, zf2, false);
      if (poly.length < 3 || Math.max(...poly.map((p) => p[0])) - Math.min(...poly.map((p) => p[0])) < 0.3) continue;
      for (let k = 1; k + 1 < poly.length; k++) for (const p of [poly[0], poly[k], poly[k + 1]]) { const q = A1P(p[0], p[1] - zf1, zf1); WHITE.push(q[0], PAINT_Y, q[1]); }   /* 斜條也用跟車道垂直的座標（u 橫、順著車道 s） */
    }
  }

  // 車道上的白色直行箭頭（路邊停車、曲巷、倒車入庫前面的車道上都有）；朝南（z 變小）
  // 箭頭（實際約 4.5 公尺長；h 是箭頭朝向，朝南是 PI）
  const arrowH = (x, z, h, AK = 1.5) => {
    const f = [Math.sin(h), Math.cos(h)], rt = [Math.cos(h), -Math.sin(h)], Pt = (a, b) => [x + f[0] * a * AK + rt[0] * b * AK, z + f[1] * a * AK + rt[1] * b * AK];
    ribbon(WHITE, [Pt(-1.3, 0), Pt(0.6, 0)], 0.3 * AK);
    WHITE.push(...[Pt(0.6, -0.6), Pt(0.6, 0.6), Pt(2, 0)].flatMap(([px, pz]) => [px, PAINT_Y, pz]));
  };
  const arrow = (x, z) => arrowH(x, z, PI);
  // 放在兩條白線正中間（2026-12-01 使用者：箭頭位置跑掉；車道寬度改過之後，中線不一定在兩條白線中間）：在 pts 裡找 z 最接近 zc 的中線點，往左移 (左寬 − 右寬) / 2
  const arrowMid = (pts, zc, AK = 1.2) => { const q = pts.reduce((b, p) => (Math.abs(p[1] - zc) < Math.abs(b[1] - zc) ? p : b)), m = ((LW.get(q) ?? H) - (RW.get(q) ?? H)) / 2; arrowH(q[0] + Math.cos(q[2]) * m, q[1] - Math.sin(q[2]) * m, q[2], AK); };
  { const q = PIECES.north[18]; arrowH(q[0], q[1], q[2], 1.2); }   // 平交道前的左彎（下坡後）進彎處的車道上有一個白色箭頭，跟著彎道方向（影片 17:50，截圖 images/鐵路平交道前左彎/3、4）
  arrowMid(PIECES.south.slice(0, SB_N + 60), -92.3);   /* 斜邊上的箭頭：使用者 2026-12-01 畫的位置（z −92.3） */   // 箭頭 2（使用者手畫）：右彎結束、半圓開始的地方，順著彎道往左前   // 倒車入庫出來後的直線上、箭頭前端差不多在快進右彎的地方（使用者 2026-11-29：箭頭再往前一些），偏向左（影片 13:56，截圖 images/倒車入庫/10）
  // 箭頭位置（重新對過影片）：路邊停車前約 12 公尺、曲巷入口外緣（北邊弧的尖端）、倒車入庫北邊弧外約 2 公尺
  arrowMid(PIECES.a2, ZS + 1.2);   /* 使用者 2026-12-01 畫的位置（z −74.2） */   /* 南端斜邊下緣轉進直線那裡加一個往前（往西）的直行箭頭（使用者 2026-12-01 圈的位置） */
  arrowMid(PIECES.a2, ALLEY.z + 12.3, 1.5);   /* 使用者 2026-12-01 畫的位置（z −22.2） */   /* 南端右彎前那個直行箭頭拿掉（使用者打叉），斜邊上的箭頭往前移（使用者畫的位置） */   // 直行箭頭：路邊停車與曲巷中間一個、倒車入庫之後一個，往前挪到箭頭前端剛好在右彎入口前（使用者 2026-11-29）（路邊停車前、曲巷前沒有；使用者看照片）
  // 曲線進退前面的車道上有兩個直行箭頭、入口裡面一個（照片 曲線進退/1、2）；箭頭沿著行車方向
  {
    // 照片（曲線進退/1、2）：入口前的箭頭是斜向右、指著入口的（不是沿著車道直行），越靠近入口越往右（角度是看照片估的）
    // 照片（曲線進退/2，放大看）：S 入口的路口上有兩個箭頭——近的一個指向入口（進去，右前方），遠的一個指回車道（出來，朝左）。沒有別的箭頭
    const hl = Math.atan2(-SS, -SC);   // 車道行車方向
    const [ix, iz] = W(5, 1.35), [ox, oz] = W(5, -1.35);   /* 兩個箭頭左右對稱放在入口中線兩側（使用者 2026-12-01：左右置中） */   // 放在路口中間，不碰到兩邊的緣石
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

  const flat = (list, color, layer = MARK_LAYER.curb, map = null, extra = null) => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(list), 3));
    if (map) groundUV(geo);
    const mat = basic(color, { map, side: THREE.DoubleSide, ...(layer == null ? {} : markOffset(layer)), ...extra });
    group.add(new THREE.Mesh(geo, map === asphalt ? roadMaterial(mat) : mat));
  };
  // 柏油路面：車道（跟邊線同一份座標）、曲線進退、曲巷、路口圓角、停車格、車庫、兩車道間的槽化線區
  {
    const Y = 0.001, tri = (a, b, c) => ASPHALT.push(a[0], Y, a[1], b[0], Y, b[1], c[0], Y, c[1]);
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
    let prev = null, lastPt = null;
    for (const pt of CENTER) {
      if (lastPt && Math.hypot(pt[0] - lastPt[0], pt[1] - lastPt[1]) < 1e-6) continue;
      lastPt = pt;
      const [x, z, h] = pt, wl = (LW.get(pt) ?? leftW(x, z)) + 0.12, wr = (RW.get(pt) ?? H) + 0.12;
      const cur = [[x + wl * Math.cos(h), z - wl * Math.sin(h)], [x - wr * Math.cos(h), z + wr * Math.sin(h)]];
      if (prev) quad(prev[0], cur[0], cur[1], prev[1]);
      prev = cur;
    }
    // 曲線進退：路面寬 = 兩條線之間；入口兩個圓角
    const sRoad = sw([[0, s.z], [s.x0, s.z], [s.x, s.z], ...s.arcs(0), s.E(0, 0), s.E(s.BOX, 0)]);
    strip(sRoad, s.half + GAP + 0.25);   // 黑管外面緊貼著緣石（只隔十幾公分）
    fan(W(s.RE, s.z + s.half), sw(arcPts([s.RE + FIL_S, s.z + s.half + FIL_S], FIL_S, PI, 1.5 * PI)));
    fan(W(s.RE, s.z - s.half), sw(arcPts([s.RE + FIL_S, s.z - s.half - FIL_S], FIL_S, PI, PI / 2)));
    // 曲巷：直巷與橫巷、路口圓角
    const al = ALLEY;
    strip([[EA - 0.5, al.z], [al.cx, al.z]], al.half + GAP + 0.25);
    strip([[al.cx, al.n - GAP - 0.25], [al.cx, al.s + GAP + 0.25]], al.half + GAP + 0.25);
    fan([EA, al.z + al.half], arcPts([EA + FIL, al.z + al.half + FIL], FIL, PI, 1.5 * PI));
    fan([EA, al.z - al.half], arcPts([EA + FIL, al.z - al.half - FIL], FIL, PI / 2, PI));
    // 停車格、車庫、兩車道之間的槽化線區
    fill(ASPHALT, PARK.x0 - 0.3, PARK.z0, PARK.x1 + PARK_BACK, PARK.z1, Y);
    tri([PARK.x0, PARK.z0 - PARK.slant], [PARK.x1, PARK.z0], [PARK.x0, PARK.z0], 0); tri([PARK.x0, PARK.z1 + PARK.slant], [PARK.x0, PARK.z1], [PARK.x1, PARK.z1]);
    fill(ASPHALT, GARAGE.x0 - 0.3, GARAGE.z0, GARAGE.x1 + GAP + 0.25, GARAGE.z1, Y);
    // 使用者圈起來要保留柏油的兩塊：南端半圓裡面、坡道那一帶兩條車道之間
    for (const [p, q, r] of earClip(NOSE_PTS)) tri(p, q, r);
    if (SB_EDGE) {   // 南端急彎右邊：原本的邊（柏油邊）到圓角白線之間也鋪柏油。兩條線各照長度等分 40 份，對應的點連成一條條四邊形
      const rs = (pl, m) => { const c = [0]; for (let k = 1; k < pl.length; k++) c.push(c[k - 1] + Math.hypot(pl[k][0] - pl[k - 1][0], pl[k][1] - pl[k - 1][1])); const T = c.at(-1) || 1; return Array.from({ length: m + 1 }, (_, i) => { const d = T * i / m; let k = 0; while (k < c.length - 2 && c[k + 1] < d) k++; const u = (d - c[k]) / ((c[k + 1] - c[k]) || 1); return [pl[k][0] + (pl[k + 1][0] - pl[k][0]) * u, pl[k][1] + (pl[k + 1][1] - pl[k][1]) * u]; }); };
      const raw = [[SB_EDGE.pts[0][0], SB_EDGE.pts[0][1]], ...SB_EDGE.raw.map(([px, pz]) => [px, pz])], P = rs(raw, 40), Qp = rs(SB_EDGE.pts, 40);
      for (let i = 0; i < 40; i++) { tri(P[i], P[i + 1], Qp[i + 1]); tri(P[i], Qp[i + 1], Qp[i]); tri(P[i], Qp[i + 1], P[i + 1]); tri(P[i], Qp[i], Qp[i + 1]); } }   // 南端（俯視圖右邊）內側線圍起來的範圍鋪柏油（線平滑後往內縮，跟路面之間會露一條縫）
    { const le = (pts) => pts.map((p) => { const w = (LW.get(p) ?? H) + 0.05; return [p[0] + w * Math.cos(p[2]), p[1] - w * Math.sin(p[2])]; });   /* 南端水滴裡面整塊柏油：南端內側線＋換檔那條靠槽化線那一側，圍起來鋪（原本的多邊形在出口附近自己交叉，留下草地） */
      const z1 = PIECES.south[0][1], bl = le(PIECES.b1).filter((q) => q[1] < z1), poly = [...le(PIECES.south), ...bl, [bl.at(-1)[0], z1]];   /* 最後補到 z1（換檔那條的邊線點只到 z1 前 0.3，跟槽化線那一條之間留一個小三角形草地，使用者圈的） */
      for (const [p, q, r] of earClip(poly)) tri(p, q, r);
      /* 換檔那條路與項目路中間的槽化線那一條（兩條白線之間）也鋪柏油，不要露出草地 */
      const A = le(PIECES.b1).sort((a, b) => a[1] - b[1]), B = [...le(PIECES.a2), ...le(PIECES.jogR)].sort((a, b) => a[1] - b[1]);
      const at = (pl, z) => { if (z <= pl[0][1]) return pl[0][0]; for (let k = 0; k + 1 < pl.length; k++) if (z <= pl[k + 1][1]) { const u = (z - pl[k][1]) / ((pl[k + 1][1] - pl[k][1]) || 1); return pl[k][0] + (pl[k + 1][0] - pl[k][0]) * u; } return pl.at(-1)[0]; };
      const za = Math.max(A[0][1], B[0][1]), zb = Math.min(A.at(-1)[1], B.at(-1)[1]);
      for (let z = za; z < zb; z += 0.5) { const z2 = Math.min(z + 0.5, zb); quad([at(A, z) - 0.1, z], [at(A, z2) - 0.1, z2], [at(B, z2) + 0.1, z2], [at(B, z) + 0.1, z]); } }
    // 北邊安全島（停大客車那一塊）整塊是柏油：圍起來的邊界就是四周車道靠島那一側的白線（紅綠燈前偏移→坡道那條→北端迴轉→起終點那條→起點左偏→斜線→項目路），
    // 照線的形狀鋪（2026-12-01 車道照衛星圖改斜之後，原本的長方形對不上）
    { const le = (pts) => pts.map((p) => { const w = (LW.get(p) ?? H) + 0.05; return [p[0] + w * Math.cos(p[2]), p[1] - w * Math.sin(p[2])]; });
      const z0b = PIECES.jogB[0][1] - 8, poly = [...le(PIECES.b1).filter((q) => q[1] > z0b), ...le(PIECES.jogB), ...le(PIECES.b2), ...le(PIECES.north), ...le(PIECES.a1), ...le(PIECES.jogL), ...le(PIECES.diag), ...le(PIECES.jogR), ...le(PIECES.a2).filter((q) => q[1] > z0b)];   /* 往南多包 8 公尺，跟槽化線那一條接起來不留草縫 */
      for (const [p, q, r] of earClip(poly)) tri(p, q, r); }
    { const enc = sw([s.E(0, s.half + GAP), s.E(s.BOX, s.half + GAP), s.E(s.BOX, -s.half - GAP), s.E(0, -s.half - GAP)]); quad(enc[0], enc[1], enc[2], enc[3]); }
    fill(ASPHALT, GARAGE.x1, GARAGE.z0 - GAP, GAR_END, GARAGE.z1 + GAP, Y);
    fill(ASPHALT, PARK.x0, PARK.z1, PARK.x1 + PARK_BACK, PARK_ISL + 0.1, Y);
    fill(ASPHALT, PARK.x0 - 0.3, PARK.z0 - GAP - 0.1, PARK.x0 + 0.45, PARK.z0, Y);   // 停車格南端黑管到安全島之間那一小段車道邊（不畫白線，原本露一條草地；使用者）
    fill(ASPHALT, EA - 0.2, GARAGE.z0 - FIL_G - 0.3, EA + 0.7, GARAGE.z1 + FIL_G + 0.3, Y);   // 入口與車道邊之間那一條細縫也鋪柏油（車庫、曲巷）
    fill(ASPHALT, EA - 0.2, ALLEY.z - ALLEY.half - FIL - 0.3, EA + 0.7, ALLEY.z + ALLEY.half + FIL + 0.3, Y);
    for (const [A, B] of ISLSTRIP) for (let k = 0; k + 1 < A.length; k++) quad(A[k], A[k + 1], B[k + 1], B[k]);
    for (const pl of ISLFILL) for (const [a, b, c] of earClip(pl)) tri(a, b, c);   // 安全島圍起來的範圍裡面全部柏油
    /* 2026-12-01 拿掉南端那兩塊長方形柏油（使用者圈的：邊緣沒貼齊白線）：南端水滴裡面與槽化線那一條已經照白線鋪了（上面 le() 那段），長方形疊在上面，邊緣橫過斜線車道 */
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
        const ri = roads.findIndex(([pts, w]) => pts.some((p) => (p[0] - x) ** 2 + (p[1] - z) ** 2 < w * w)), hitR = ri >= 0 && !(ri === 1 && S.toE(...toS(x, z))[0] > -0.2), hitB = rects.some((r) => x > r[0] + 0.2 && x < r[2] - 0.2 && z > r[1] + 0.2 && z < r[3] - 0.2);
        if (hitR || hitB) { const key = Math.round(x / 4) + ',' + Math.round(z / 4); if (!seen.has(key)) { seen.add(key); ISSUES.push('green ' + (hitR ? ['lane', 'S', 'alley'][ri] : 'rect') + ' ' + x.toFixed(1) + ',' + z.toFixed(1)); console.warn('駕訓班：草地蓋到路面', x.toFixed(1), z.toFixed(1)); } break; }
      }
    }
    return ISSUES.filter((x) => x.startsWith('green'));
  };
  // 柏油改以正向偏移往後推，避免標線負偏移吃車，同時不遮住斜坡上的白線。
  flat(ASPHALT, 0x43474e, null, asphalt);
  GREEN.length = 0;   // 緣石外面那一圈抬高的草地帶不畫了（使用者：草地不要凸出安全島；場地本來就是草地）
  flat(GREEN, 0x5f9e4c); flat(DECK, 0x9a9fa6); flat(GREY, 0x26282c); flat(WHITE, 0xe2e2e2, MARK_LAYER.white); flat(YELLOW, 0xf2c200, MARK_LAYER.curb); flat(BLACK, 0x050506, MARK_LAYER.bay);

  // 建物與擺設：圍牆、坡道旁的車棚（辦公室紅屋頂那棟 2026-12-01 使用者說不用留，拿掉）、停著的教練車、樹、紅綠燈、平交道標誌
  const B = [], POST = 0x59636e;
  const {x0,x1,z0,z1}=BOUND;
  const edge=t=>[[x0+t,z0+t],[x1-t,z0+t],[x1-t,z1-t],[x0+t,z1-t]];
  const wall=wallGeometry(edge(.125),edge(-.125),(x,z)=>[x,z]);
  group.add(new THREE.Mesh(wall,lambert(0xffffff,{vertexColors:true})));
  B.push([3.6, 0.3, 30, XB2 + 5.6, 4.6, RAMP.up0 + 15, 0x9aa3ad]);   // 車棚：夾在坡道旁黃黑塊（外緣 XB2+3.55）與大客車（西緣 XA1−5.95）中間   // 坡道旁的車棚（位置跟著坡道車道 XB2 走；車道間距改過之後不能再壓到車道）                                                            // 坡道旁的車棚
  for (const px of [XB2 + 4.2, XB2 + 7.0]) for (const pz of [RAMP.up0 + 1, RAMP.up0 + 29]) { B.push([0.3, 4.5, 0.3, px, 2.25, pz, POST]); solid('撞到棚柱', px, pz, [block(0.15, 0.15, 0, 0, 4.5)]); }   /* 車棚頂 z 從坡道起點起算 30 公尺，後面的柱子要在頂下面（原本在 dn1 - 1 = 起點 + 31，跑到外面去；使用者） */
  // 開的那台（南上）的左邊（中間空地、東邊車道西側）停一排三台大客車（使用者：停在開的那台的左側；照片能停兩輛以上）；停著的別台大客車：跟玩家開的那台教練車用同一個模型（長一模一樣、有透明車窗、座位、方向盤、踏板、後照鏡、門），只有顏色不同、沒有司機（使用者）
  // 起點旁三台車身中心相隔 12.5 公尺，車頂與裙邊同色。
  for (const [offset, paint, trim, ink] of [
    [10, SCHOOL_BUS.paint],
    [22.5, 0xe9e9e4, 0xb03950, '#74182f'],
    [35, 0x2a62c9, 0xb9c5d2, '#ffffff'],
  ]) {
    const px = XA1 - 3.9, pz = Z0 + offset;
    if (!COACH_PROTO.has(paint)) {
      const spec = trim ? { ...SCHOOL_BUS, paint, band: paint, roof: trim, skirt: trim, ink } : SCHOOL_BUS;
      const r0 = buildBus(spec, { parent: new THREE.Group(), driver: false, noCabin: true });
      r0.mesh.parent.remove(r0.mesh);
      r0.cabin.parent.remove(r0.cabin);
      mergeStatic(r0.mesh); fixGlassSides(r0.mesh); packMerged(r0.mesh);
      COACH_PROTO.set(paint, r0.mesh);
    }
    const r = { mesh: COACH_PROTO.get(paint).clone(true) }; group.add(r.mesh);
    r.mesh.position.set(px, 0, pz + (SCHOOL_BUS.zr + SCHOOL_BUS.zf) / 2); r.mesh.rotation.y = PI;   // 車頭朝 -z；模型原點在後軸，pz 是車身中心
    coachRigs.push(r); COACHES.push({ x: OX + px, z: OZ + pz, h: PI });   // 碰撞用（世界座標的車身中心；bus.js 換成格子座標）
  }
  for (const [px, pz] of []) {   // 場地裡不放樹（使用者：這邊沒有樹，進去時右邊那顆也拿掉）
    B.push([0.5, 2.4, 0.5, px, 1.2, pz, 0x6b4a2f], [3.2, 3.2, 3.2, px, 3.8, pz, 0x3f7f3a]);
  }
  // 紅綠燈：立在停止線前方的右側（往北開，右邊是西邊），面向南邊開過來的車
  // 橫式的燈（照片：紅綠燈掛在路上方的橫桿上，三顆燈左右排，旁邊有秒數）：由駕駛看過去由左到右是紅、黃、綠
  { const LA = 20, LY = 4.8, /* 往停止線後方移至 20 m，讓手機橫向停在停止線前仍能完整看見燈號與倒數秒數 */ q0 = LPt(0, LA), cc = [...PIECES.jogB, ...PIECES.b2].find((p) => p[1] >= q0[1]) ?? q0, LPs0 = (u, a2) => { const q = LPt(u, a2); return [q[0] + (cc[0] - q0[0]), q[1]]; }, BC = LPs0(-1.7, LA), HA = Math.atan2(BC[0] - LP[0], BC[1] - LP[1]), LPs = (u, a2) => { const du = u + 1.7, da = a2 - LA; return [BC[0] + du * Math.cos(HA) + da * Math.sin(HA), BC[1] - du * Math.sin(HA) + da * Math.cos(HA)]; };   /* 2026-12-02 使用者：紅綠燈角度再調。燈箱位置不變，整組（桿、橫桿、燈面）轉成正對停止線中央（原本照左偏後的路面方向擺，從停止線看是斜的） */   // 燈桿位置：往前 17 公尺那一點的車道中心（左偏之後車道已經往東移，直接沿停止線方向延伸會落在白線上）
    const [px, pz] = LPs(-4.6, LA); B.push([0.25, LY + 0.6, 0.25, px, (LY + 0.6) / 2, pz, POST, 0.12]); solid('撞到紅綠燈', px, pz, [block(0.125, 0.125, 0.1, 0, LY + 0.6)]);
    const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 4.7, 8).rotateZ(PI / 2), lambert(POST)), [ax, az] = LPs(-2.25, LA);   /* 橫桿從桿子（−4.6）到燈箱裡面（+0.1）；原本到 +0.4，比燈箱左端（+0.325）長，從燈箱穿出來（使用者 2026-12-01） */ arm.position.set(ax, LY + 0.5, az); arm.rotation.y = HA; group.add(arm);
    const box = new THREE.Mesh(boxGeo([[4.05, 1.35, 0.55, 0, 0, 0, HOUSING, 0.16]]), vcMat), [bx, bz] = LPs(-1.7, LA); box.position.set(bx, LY, bz); box.rotation.y = HA; group.add(box);
    // 燈面是平的圓形貼在燈箱前面（使用者：紅綠燈全部用平面），每顆燈上面有圓弧狀的帽簷（半圓筒，約 220 度；只有前面一面）
    const disc = new THREE.CircleGeometry(0.48, 28), dark = lambert(HOUSING);
    const hood = new THREE.CylinderGeometry(0.56, 0.56, 0.55, 20, 1, true, PI - 1.92, 3.84).rotateX(PI / 2).translate(0, 0, -0.55), hoodMat = lambert(HOUSING, { side: THREE.DoubleSide });
    const bezel = new THREE.CircleGeometry(0.54, 28), bezelMat = basic(0x050505);   // 燈面外圈的黑邊（跟外面的號誌一樣）
    lampMats.forEach((m, k) => { const l = new THREE.Mesh(disc, m); const [lx, lz] = LPs(-0.5 - k * 1.2, LA - 0.29); l.position.set(lx, LY, lz); l.rotation.y = HA + PI; group.add(l);
      { const b = new THREE.Mesh(bezel, bezelMat), [bx2, bz2] = LPs(-0.5 - k * 1.2, LA - 0.28); b.position.set(bx2, LY, bz2); b.rotation.y = HA + PI; group.add(b); }
      const v = new THREE.Mesh(hood, hoodMat), [vx, vz] = LPs(-0.5 - k * 1.2, LA); v.position.set(vx, LY, vz); v.rotation.y = HA; group.add(v); });
    signalGlow=localGlow(group,group.children.filter(o=>lampMats.includes(o.material)));
    signalGlow.mesh.material.defines.VISOR = 1;
    group.add(signalGlow.mesh);
    // 帽簷內側的反光（同市區號誌），順序是紅、黃、綠
    const vg = visorGlow(), at = new THREE.Object3D();
    signalVisor = new THREE.InstancedMesh(vg.geo, vg.mat, 3);
    for (let k = 0; k < 3; k++) { const [lx, lz] = LPs(-0.5 - k * 1.2, LA - 0.29); at.position.set(lx, LY, lz); at.rotation.y = HA + PI; at.updateMatrix(); signalVisor.setMatrixAt(k, at.matrix); signalVisor.setColorAt(k, visorColor.setHex(0)); }
    signalVisor.frustumCulled = false;
    group.add(signalVisor);
    lightCv.width = 128; lightCv.height = 128; lightTex.colorSpace = THREE.SRGBColorSpace; lightTex.anisotropy = 8;   // 2 倍解析度，數字才不會糊
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(1.0, 1.0), glowing(basic(0xffffff, { map: lightTex, transparent: true }))), [sx, sz] = LPs(-1.7, LA - 0.292); sign.position.set(sx, LY, sz); sign.rotation.y = HA + PI; group.add(sign); }   // 秒數蓋在中間黃燈的燈面上（紅燈、綠燈時黃燈不亮，使用者）
  // 平交道：兩側各一支交叉形標誌
  const board = lambert(0xf2f2f2);
  for (const [px, pz] of [[xA1(RAIL.stop) + Math.max(4.2, aR(RAIL.stop) + 1.2), RAIL.stop - 0.5]]) {   // 2026-12-01 使用者：安全島那一側（停大客車那邊）的平交道警示桿不用了，只留外側那根
    B.push([0.18, 3.6, 0.18, px, 1.8, pz, POST], [0.9, 0.9, 0.12, px, 2.3, pz, 0xe6a200]);
    // 交叉牌下半部由外往中間收，分層算
    solid('撞到平交道標誌', px, pz, [block(0.09, 0.09, 0, 0, 3.6), block(0.45, 0.06, 0, 1.85, 2.75),
      ...[0, 1, 2, 3].flatMap((i) => [-1, 1].map((s) => block(0.2, 0.04, 0, 2.8 + i * 0.16, 2.96 + i * 0.16, s * (0.66 - i * 0.19))))]);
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
export const SIGNS = [];   // 項目立牌：[x, z, 項目索引]（場地平面座標），順序同畫面上的編號；俯視圖的編號就畫在這裡
const TARGET = [W(S.x0, S.z), [PARK.x0 + 2, (PARK.z0 + PARK.z1) / 2], [ALLEY.cx, ALLEY.z], [GARAGE.x0 + 4, GZ], [RB_END[0], RB_END[1]], [SPT[0], SPT[1]], [XB1, GEAR.z0], [XB1, BRIDGE.z0], [XB1, LIGHT_Z], [XB2, RAMP.up0 + 9], [NPT[0], NPT[1]], [XA1, RAIL.stop], [XA1, XWALK.stop], [XA1, FINISH]];
{
  // 立牌位置（2026-12-07 使用者）：項目 1～5、7 照使用者在俯視圖上畫的位置；靠安全島的（1～4、8）離安全島邊 1.6 m、路邊的（5～7、9～11）離路面白線也是 1.6 m（2026-12-08 使用者：兩種距離統一 1.6 m，以前白線是 2.0），
  // 同一類距離要一樣（使用者：2、3、4 跟安全島、9、10、11 跟白線要一樣）。數字是用遊戲裡的緣石與白線量出來的，改場地後 checkSigns 會把差太多的記到 ISSUES。
  // 右彎、兩個左彎（索引 4、5、10）不顯示，沒有立牌
  const LABEL = [[37.31, 29.79], [24.6, -21.8], [24.6, -42.95], [24.6, -68.35], null, null, [10.48, -83.1], [10.48, -13.0], [14.48, 21.78], [16.99, 59.0], null, [45.7, 95.71], [44.68, 66.05], [44.23, 52.96]];
  // 項目牌：照真實場地，路邊立一支桿子掛項目名稱的牌子（2026-12-07 使用者：以前是浮在空中的看板，改成立牌）。
  // 牌面跟這一段車道垂直（面向開過來的車，兩面都有字），全部項目共用一張貼圖、牌面與桿子各併成一個網格。
  const shownK = ITEMS.map((_, k) => k).filter((k) => !NOSHOW.has(k)), BW = 512, BH = 128, cv = document.createElement('canvas');
  cv.width = BW; cv.height = BH * shownK.length;
  const g = cv.getContext('2d');
  g.textAlign = 'center'; g.textBaseline = 'middle';
  const faces = [], poles = [];
  shownK.forEach((k, i) => {
    const y0 = i * BH;
    // 牌面全用貼圖畫：左邊黃底編號、右邊藍底項目名稱，外圈圓角白框
    const font = (px) => `bold ${px}px "Microsoft JhengHei", "PingFang TC", "Noto Sans TC", sans-serif`, mid = y0 + BH / 2, NW = 116;
    g.fillStyle = '#0b2747'; roundRect(g, 0, y0, BW, BH, 23); g.fill();   // 四個角留透明，用 alphaTest 裁掉，外圈也是圓角
    g.save();
    roundRect(g, 7, y0 + 7, BW - 14, BH - 14, 16); g.clip();
    const blue = g.createLinearGradient(0, y0, 0, y0 + BH);
    blue.addColorStop(0, '#1c5590'); blue.addColorStop(1, '#103a68');
    g.fillStyle = blue; g.fillRect(0, y0, BW, BH);
    g.fillStyle = '#ffb91d'; g.fillRect(0, y0, NW, BH);
    g.fillStyle = '#fff'; g.fillRect(NW, y0, 5, BH);
    g.restore();
    g.strokeStyle = '#fff'; g.lineWidth = 5; roundRect(g, 7, y0 + 7, BW - 14, BH - 14, 16); g.stroke();
    g.fillStyle = '#0b2747'; g.font = font(78); g.fillText(shown(k), (NW + 9) / 2, mid + 4, NW - 28);
    g.fillStyle = '#fff'; g.font = font(68); g.fillText(ITEMS[k], (NW + 5 + BW - 9) / 2, mid + 4, BW - NW - 40);
    const [x, z] = LABEL[k], y = groundY(x, z);
    const near = CENTER.reduce((b, p) => (Math.hypot(p[0] - x, p[1] - z) < Math.hypot(b[0] - x, b[1] - z) ? p : b));   // 立牌旁邊那段車道的方向：牌面朝開過來的車（2026-12-07 使用者）
    // 牌寬 2.4：半寬 1.2，離安全島邊或白線還有 0.4 m，不會伸到車道上；下緣維持 2.075，桿子不用改
    faces.push({ c: [x, y + 2.375, z], n: [Math.sin(near[2]), Math.cos(near[2])], w: 2.4, h: 0.6, uv: pxUV(0, y0, BW, y0 + BH, BW, cv.height) });
    poles.push([0.08, 2.075, 0.08, x, y + 1.0375, z, 0x8a9096]);   // 桿子頂到牌子下緣：以前桿子伸進兩面牌面中間，桿子是方的、牌面斜放時桿子的角從牌面穿出一條細黑條（2026-12-07 使用者截圖）
    solid('撞到立牌', x, z, [block(0.04, 0.04, 0, 0, 2.075), block(1.2, 0.012, 0, 2.075, 2.675)], near[2]);
    SIGNS.push([x, z, k]);
  });
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;   // 斜看時字不糊
  group.add(new THREE.Mesh(boardGeo(faces, 0.01), basic(0xffffff, { map: tex, alphaTest: 0.5 })), new THREE.Mesh(boxGeo(poles), vcMat));
}
// 立牌離安全島邊或路面白線的距離檢查（規則見上面 LABEL）：差超過 0.1 m 或站到柏油上就記到 ISSUES
const SIGN_KIND = { 0: 'c', 1: 'c', 2: 'c', 3: 'c', 9: 'c' };
export const SIGN_DIST = [];   // 每支立牌離安全島邊、白線的距離（測試與檢查用）
function checkSigns() {
  const triD = (list, x, z) => { let m = Infinity; for (let i = 0; i < list.length; i += 9) for (let k = 0; k < 3; k++) { const a = (k + 1) % 3; m = Math.min(m, distSeg(x, z, [list[i + k * 3], list[i + k * 3 + 2], list[i + a * 3], list[i + a * 3 + 2]])); } return m; };
  for (const [x, z, k] of SIGNS) {
    const c = SIGN_KIND[k] === 'c', d = c ? Math.min(...CURBSEGS.map((sg) => distSeg(x, z, sg))) : triD(WHITE, x, z), want = 1.6;
    SIGN_DIST.push({ k, item: ITEMS[k], curb: +Math.min(...CURBSEGS.map((sg) => distSeg(x, z, sg))).toFixed(2), white: +triD(WHITE, x, z).toFixed(2), asphalt: +triD(ASPHALT, x, z).toFixed(2) });
    if (Math.abs(d - want) > 0.1 || triD(ASPHALT, x, z) < 1) { ISSUES.push(`sign ${ITEMS[k]} ${d.toFixed(2)}`); console.warn('駕訓班：立牌位置', ITEMS[k], d.toFixed(2)); }
  }
}
export let schoolSceneReady = false;
let sceneError;
export function prepareSchoolScene() {
  if (schoolSceneReady) return;
  if (sceneError) throw sceneError;
  try {
    buildSchoolScene();
    invalidateSegIndex(CURBSEGS);
    checkSigns();
    group.updateMatrixWorld(true);
    group.traverse((o) => {
      o.matrixAutoUpdate = false;
      if (o.isMesh && indexGeometry(o.geometry).attributes.position.count >= 1000) packGeometry(o.geometry);   // 小的多半是還會拿去合併的共用形狀，不動
    });
    // 鋪滿整個場地的大網格改用世界座標，每個鏡頭只畫視野內的格子
    for (const o of [...group.children]) {
      const g = o.geometry;
      if (!o.isMesh || o.isInstancedMesh || Array.isArray(o.material) || g.groups.length || (g.index ?? g.attributes.position).count < 6000 || g.attributes.position.isInterleavedBufferAttribute) continue;
      g.applyMatrix4(o.matrixWorld);
      o.position.set(-OX, 0, -OZ); o.rotation.set(0, 0, 0); o.scale.set(1, 1, 1); o.updateMatrix(); o.updateMatrixWorld(true);
      o.frustumCulled = false;
      cellCull(o, true);
    }
    schoolSceneReady = true;
  } catch (error) { sceneError = error; throw error; }
}
export function setSchoolVisible(on) {
  if (on) prepareSchoolScene();
  // 離開駕訓班時把場地的顯示卡緩衝區與貼圖放掉（約 30 MB、180 個幾何），CPU 端資料留著，下次進來 three.js 會自己重新上傳；
  // 不放的話玩過駕訓班後，城市關卡一直多占這些顯示記憶體（2026-12-08 #11 追蹤項 16）
  if (!on && group.visible) group.traverse((o) => {
    o.geometry?.dispose();
    // 市區也在用的柏油和車底陰影留在 GPU，避免剛切回市區又上傳。
    for (const m of [o.material].flat()) if (m && m !== vehicleShade) {
      for (const v of Object.values(m)) if (v?.isTexture && v !== asphalt) v.dispose();
    }
  });
  group.visible = on;
}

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
    lightT: 17, prevSl: -99, lineDone: {}, rampStop: false, rampRef: 0, neutT: 0, railStop: false, railGear: null, walkStop: false, offT: 0, prevNose: 0, zones: {},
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
// 雨天未開大燈。評分表沒有這一項，依同屬燈光使用的「未依規定顯示方向燈」扣 16 分
export function schoolLights() { pen(16, '雨天未開大燈', 'lights'); }
// 擦撞圍牆
export function schoolCrash() { pen(16, '擦撞場地設施', 'crash', 3); }
// 車輪壓上安全島
export function schoolCurb() { pen(16, '擦撞安全島', 'curb', 3); }

function advance() {
  const prev = school.cur;
  school.cur++;
  if (school.cur === HIDDEN) school.cur++;
  st.rev = 0; st.parked = false; st.rin = false; st.dbg = undefined; st.itemT = app.time;
  if (school.cur < ITEMS.length && !NOSHOW.has(prev)) { const v = vis(school.cur); toast(`下一項：${ITEMS[v]}`); }
}
function finish() {
  school.done = true;
  game.lapDone = true;
}
// 這一項開始之後（或開始前 4 秒內）有沒有打過那一邊的方向燈
const signaled = (side, since) => st.sig[side] >= since - 4;
// 該打 need 那一側卻沒打時的扣分名稱：從 since 到現在另一側亮過就是打錯方向，跟完全沒打分開記，扣分一樣（2026-12-09 使用者：駕訓班同市區，見 rules.js missName）
const miss = (missing, what, need, since) => st.sig[need === 'L' ? 'R' : 'L'] >= since ? `${what}方向燈打錯（亮${need === 'L' ? '右' : '左'}燈）` : missing;

// 線段格網索引：4 公尺一格，每段外擴 1 公尺後寫入涵蓋格子。查詢半徑最大為 0.5 公尺（< 1 公尺），
// 候選集合保證涵蓋所有可能命中的線段，並維持原始線段索引升序，與逐段掃描判定完全等價。
const SEG_CELL = 4, SEG_PAD = 1, NO_SEGS = [], segIdx = new WeakMap();
const segKey = (cx, cz) => (cx + 50000) * 100000 + cz + 50000;
function invalidateSegIndex(segs) { segIdx.delete(segs); }
function nearSegs(segs, x, z) {
  let idx = segIdx.get(segs);
  if (!idx || idx.n !== segs.length || idx.first !== segs[0] || idx.last !== segs[segs.length - 1]) {
    idx = { n: segs.length, first: segs[0], last: segs[segs.length - 1], cells: new Map() };
    for (let i = 0; i < segs.length; i++) {
      const sg = segs[i];
      const i0 = Math.floor((Math.min(sg[0], sg[2]) - SEG_PAD) / SEG_CELL), i1 = Math.floor((Math.max(sg[0], sg[2]) + SEG_PAD) / SEG_CELL);
      const j0 = Math.floor((Math.min(sg[1], sg[3]) - SEG_PAD) / SEG_CELL), j1 = Math.floor((Math.max(sg[1], sg[3]) + SEG_PAD) / SEG_CELL);
      for (let a = i0; a <= i1; a++) for (let b = j0; b <= j1; b++) { const k = segKey(a, b); let c = idx.cells.get(k); if (!c) idx.cells.set(k, c = []); c.push(i); }
    }
    segIdx.set(segs, idx);
  }
  return idx.cells.get(segKey(Math.floor(x / SEG_CELL), Math.floor(z / SEG_CELL))) ?? NO_SEGS;
}
// 輪胎壓到安全島緣石時抬高多少（場地座標、輪子朝向、半個胎寬）。緣石高 20 公分、寬 50 公分，輪胎半徑 50 公分，碰到邊緣後沿著胎面滾上去。坡道兩側的牆不能壓
const CURB_H = 0.2, TIRE_R = 0.5;
export function curbLift(wx, wz, h, half) {
  const fx = Math.sin(h), fz = Math.cos(h), x0 = wx - OX, z0 = wz - OZ;
  let up = 0;
  for (const o of [-half, 0, half]) {
    const x = x0 + o * fz, z = z0 - o * fx, near = nearSegs(CURBSEGS, x, z);
    for (let i = 0; i < near.length; i++) {
      const s = CURBSEGS[near[i]];
      if (s[5]) continue;
      const dx = s[2] - s[0], dz = s[3] - s[1], t = clamp(((x - s[0]) * dx + (z - s[1]) * dz) / (dx * dx + dz * dz || 1), 0, 1);
      const ex = s[0] + dx * t - x, ez = s[1] + dz * t - z, ahead = Math.abs(ex * fx + ez * fz), side = Math.abs(ex * fz - ez * fx);
      const e = Math.max(0, ahead - 0.25);
      if (side > 0.25 || e >= TIRE_R) continue;
      up = Math.max(up, CURB_H - TIRE_R + Math.sqrt(TIRE_R * TIRE_R - e * e));
    }
  }
  return up;
}
// 車身會不會撞到圍牆（x, z, h：後軸的世界座標與朝向）
// curbs：FSD 預看路線時，連可以壓過去的安全島緣石也要避開
export function schoolBlocked(wx, wz, h, curbs = false) {
  const CORNER = [[-1.25, dims.zr], [1.25, dims.zr], [-1.25, dims.zf], [1.25, dims.zf]];
  // 車身外緣的取樣點：四個角、前後中點、兩側每 2.5 公尺一個（安全島有實體，碰到緣石就撞到）
  const EDGE = [...CORNER, [0, dims.zr], [0, dims.zf]];
  for (let lz = dims.zr + 2.5; lz < dims.zf - 1; lz += 2.5) EDGE.push([-1.25, lz], [1.25, lz]);
  const fx = Math.sin(h), fz = Math.cos(h);
  for (const [lx, lz] of EDGE) {
    const x = wx - OX + lx * fz + lz * fx, z = wz - OZ - lx * fx + lz * fz;
    if (x < BOUND.x0 + 0.125 || x > BOUND.x1 - 0.125 || z < BOUND.z0 + 0.125 || z > BOUND.z1 - 0.125) return true;
  }
  // 坡道兩側的牆擋輪胎。安全島緣石高 20 公分，輪胎壓得上去（扣分見 bus.js 的 checkCurb），車身從上面懸空過去
  for (const [lx, lz, r] of [[-0.98, 0, 0.3], [0.98, 0, 0.3], [-1.13, dims.wb, 0.17], [1.13, dims.wb, 0.17]]) {
    const x = wx - OX + lx * fz + lz * fx, z = wz - OZ - lx * fx + lz * fz;
    const near = nearSegs(CURBSEGS, x, z);
    for (let i = 0; i < near.length; i++) {
      const sg = CURBSEGS[near[i]];
      if (!curbs && !sg[5]) continue;
      if (x < Math.min(sg[0], sg[2]) - 0.9 || x > Math.max(sg[0], sg[2]) + 0.9 || z < Math.min(sg[1], sg[3]) - 0.9 || z > Math.max(sg[1], sg[3]) + 0.9) continue;
      if (distSeg(x, z, sg) < r + 0.2) return true;   // 緣石半寬 0.25 減一點容許
    }
  }
  return false;
}

// 四個車輪 [左右, 前後, 半個胎寬]。後軸是雙輪，一組約 0.6 公尺寬
const WHEEL = [[-0.95, 0, 0.25], [0.95, 0, 0.25], [-1.03, 0, 0.17], [1.03, 0, 0.17]];   /* 2026-12-01 跟車子模型的輪距一致（後雙胎中心 ±0.95、半寬 0.24；前輪 ±1.03） */   // 前輪的前後位置（軸距）每次判定時再填

// FSD 在車庫前預看一小段，沿用考驗的輪距、輪胎及壓線判定。
export function garagePathBlocked(wx, wz, h) {
  if (schoolBlocked(wx, wz, h, true)) return true;
  const x = wx - OX, z = wz - OZ, fx = Math.sin(h), fz = Math.cos(h);
  return WHEEL.some(([lx, , radius], k) => {
    const lz = k < 2 ? 0 : dims.wb, px = x + lx * fz + lz * fx, pz = z - lx * fx + lz * fz, reach = radius + 0.08;
    return [pipes.garage, pipes.white].some(({ box, segs }) =>
      px >= box[0] - reach && px <= box[2] + reach && pz >= box[1] - reach && pz <= box[3] + reach &&
      nearSegs(segs, px, pz).some((i) => {
        const seg = segs[i];
        return px >= Math.min(seg[0], seg[2]) - reach && px <= Math.max(seg[0], seg[2]) + reach &&
          pz >= Math.min(seg[1], seg[3]) - reach && pz <= Math.max(seg[1], seg[3]) + reach &&
          distSeg(px, pz, seg) < reach;
      }));
  });
}
const wheels = [[0, 0], [0, 0], [0, 0], [0, 0]];
// 四輪附近線段編號聯集（去重、升序），保留逐段逐輪判定順序與首個命中結果。
const pipeNear = [];
function pipeCandidates(segs) {
  pipeNear.length = 0;
  for (let k = 0; k < 4; k++) { const c = nearSegs(segs, wheels[k][0], wheels[k][1]); for (let i = 0; i < c.length; i++) pipeNear.push(c[i]); }
  pipeNear.sort((a, b) => a - b);
  let w = 0;
  for (let i = 0; i < pipeNear.length; i++) if (!w || pipeNear[i] !== pipeNear[w - 1]) pipeNear[w++] = pipeNear[i];
  pipeNear.length = w;
  return pipeNear;
}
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
  const slNose = slPast(x, z, bus.h);   // 車頭兩角超過停止線多少（負的是還沒到）
  const kmh = Math.abs(bus.v) * 3.6, t = app.time;
  school.time += dt;
  st.stillT = Math.abs(bus.v) < 0.05 ? st.stillT + dt : 0;
  const still = st.stillT > 0.6;
  if (bus.signal && !bus.hazard) st.sig[bus.signal] = t;
  // 轉完彎燈沒跳掉、之後直行也沒關：扣 32 分（跟「未補打」同樣的 1.5 秒）
  if (!signalTurned()) { st.keepT = 0; st.keepDone = false; }
  else if (!st.keepDone && !bus.hazard && bus.v > 0.5 && Math.abs(bus.steerFrac) < 0.12) { st.keepT = (st.keepT || 0) + dt; if (st.keepT > 1.5) { st.keepDone = true; pen(32, '轉彎後方向燈沒關', 'sigkeep', 0); } }
  else st.keepT = 0;
  for (let k = 0; k < 4; k++) { const lx = WHEEL[k][0], lz = WHEEL[k][1]; wheels[k][0] = x + lx * fz + lz * fx; wheels[k][1] = z - lx * fx + lz * fz; }
  { const zr = dims.zr, zf = dims.zf;
    corners[0][0] = x - 1.25 * fz + zr * fx; corners[0][1] = z + 1.25 * fx + zr * fz;
    corners[1][0] = x + 1.25 * fz + zr * fx; corners[1][1] = z - 1.25 * fx + zr * fz;
    corners[2][0] = x - 1.25 * fz + zf * fx; corners[2][1] = z + 1.25 * fx + zf * fz;
    corners[3][0] = x + 1.25 * fz + zf * fx; corners[3][1] = z - 1.25 * fx + zf * fz; }

  // 起步：起駛前要先打左燈
  if (!st.started && bus.v > 0.5) { st.started = true; st.itemT = t; if (t - st.sig.L > 3) pen(32, miss('起駛前未打方向燈', '起駛前', 'L', t - 3), '起駛前未打方向燈'); }
  // 路邊停車、倒車入庫：倒車進去之前一定要打右方向燈（使用者說的），開始倒車那一刻沒打（最近 6 秒內也沒打過）扣 32 分
  if ((school.cur === 1 || school.cur === 3) && !st.rin && bus.v < -0.1) { st.rin = true; if (bus.signal !== 'R') { const what = school.cur === 1 ? '路邊停車倒車' : '倒車入庫倒車'; pen(32, miss(what + '未打右方向燈', what, 'R', t - 6), 'rin' + school.cur, 9999); } }
  // 曲線進退出來後順著左偏往前：一定要打左方向燈
  if (school.cur === 1 && !st.jogChk && bus.v > 0.3 && z < SM[1] - 10) { st.jogChk = true; if (bus.signal !== 'L' && t - st.sig.L > 6) pen(32, miss('左偏未打左方向燈', '左偏', 'L', t - 6), 'jogL', 9999); }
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
      const near = pipeCandidates(g.segs);
      for (let n = 0; n < near.length; n++) { const sg = g.segs[near[n]]; for (let k = 0; k < 4; k++) if (distSeg(wheels[k][0], wheels[k][1], sg) < WHEEL[k][2] + 0.08) { hit = true; school.hitInfo = { id, k, w: [wheels[k][0], wheels[k][1]], sg: [...sg] }; break; } if (hit) break; }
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
      if (Math.abs(zn.sum) > 0.7 && bus.v > 0.3 && st.sig[side] < zn.t - 4) { const what = `${name}${side === 'R' ? '右' : '左'}轉`; pen(32, miss(what + '未打方向燈', what, side, zn.t - 4), 'turn' + k); }
      st.zones[k] = null;
    }
  }

  // ── 各考驗項目 ──
  if (cur === 0) {
    // 曲線進退：前進通過、車尾過了出口後停車，再倒車退回車道（車頭朝前）。用曲線進退自己的座標判斷
    const [lx, lz] = toS(x, z), [flx, flz] = toS(fax, faz), along = -fx * SS - fz * SC;   // along：車頭跟車道方向一致的程度
    const [fu, fv] = S.toE(flx, flz), inStop = fu > S.LU - 1 && fu < S.BOX + 1 && Math.abs(fv) < S.half + 1.5;   // 出口後的停車區（前軸在盡頭白線後面那一塊）
    if (st.s === 0 && flx > S.x0 && Math.abs(lz) < 5) st.s = 1;
    else if (st.s === 1 && inStop && S.toE(lx, lz)[0] > S.LU + 0.3 && still) {   // 後輪要過出口那條白線（使用者說的）才算前進完成
      st.s = 2; toast('前進完成，倒車退出', 'good'); }
    else if (st.s === 2 && lx < H && along > 0.7 && Math.abs(lz) < 14) { st.s = 3; advance(); }
    // 倒車退到入口那條白線時要打右轉方向燈（使用者更正：是入口的白線，不是出口）：後軸退到入口白線那一刻沒打（最近 6 秒內也沒打過）扣 8 分
    if (st.s === 2 && !st.sRev && bus.v < -0.1 && lx < S.x0) { st.sRev = true; if (bus.signal !== 'R' && t - st.sig.R > 6) pen(32, miss('曲線進退倒車未打右轉方向燈', '曲線進退倒車', 'R', t - 6), 'srev', 9999); }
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
    if (st.parked && x < XA2 + 1.3) { if (st.sig.L < st.parkT) pen(32, miss('駛出停車格未打方向燈', '駛出停車格', 'L', st.parkT), '駛出停車格未打方向燈'); advance(); }
    else if (!st.parked && onA2 && z < PARK.z0 - 8.5) { pen(32, `漏考：路邊停車（${st.dbg ?? '沒進格子'}）`, 'skip1'); advance(); }
  } else if (cur === 2) {
    // 曲巷調頭：右轉進直巷，到底左轉進南段，倒車直直退到北段，再左轉從直巷出來
    const a = ALLEY;
    // 2026-12-01 使用者：左轉進北段不一定轉到正，倒車時再轉正（實際開也是這樣），原本用後軸判斷「進北段」會漏考。改成前軸進了北段就算；倒進南段看車尾
    const rz = z + fz * dims.zr, rx = x + fx * dims.zr;   // 車尾中心
    if (fax > a.cx - a.half && faz < a.z - a.half - 0.5) st.armN = true;
    if (st.armN && rx > a.cx - a.half && rz > a.z + a.half + 0.5) st.armS = true;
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
    if (z < RB_END[1] + 0.5 && x > XA2) { if (!signaled('R', st.bendT ?? t)) pen(32, miss('右彎未打方向燈', '右彎', 'R', (st.bendT ?? t) - 4), '右彎未打方向燈'); st.bendT = null; advance(); }
  } else if (cur === 5) {
    // 左彎：南端的半圓，回正之後才是換檔的起點
    if (onB1 && z > SEND[1] + 1 && fz > 0.9) { if (!signaled('L', st.itemT) || t - st.sig.L > 1.5) pen(32, miss('左彎未打方向燈', '左彎', 'L', st.itemT - 4), '左彎未打方向燈'); advance(); }   // 中途跳掉要補打，沒補打視為沒打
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
    if (st.prevSl <= 0 && slNose > 0 && school.light === 'r') pen(32, '闖紅燈（車頭超越停止線）', 'redlight', 9999);
    if (still && school.light !== 'g' && slNose > 0 && slNose < 6) pen(32, '停車時車頭超越停止線', 'redlight', 9999);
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
    if (onA1 && z < NZ + 4 && fz < -0.8) { if (!signaled('L', st.itemT) || t - st.sig.L > 1.5) pen(32, miss('左彎未打方向燈', '左彎', 'L', st.itemT - 4), '左彎未打方向燈'); advance(); }   // 中途跳掉要補打，沒補打視為沒打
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
    // 終點：車頭停在終點線前 3.5 公尺內，大燈與雨刷都關掉才結束
    if (!still) st.offT = 0;
    st.atEnd = false;
    if (still && noseZ < FINISH + 3.5 && noseZ >= FINISH - 0.3) {
      st.atEnd = true;
      // 都關好（雨刷也收回原位）半秒後才結算，看得到關掉的動作；FSD 由 autopilot.js 依序關
      st.offT = bus.headlights || bus.wiper || bus.wiperT > 0 ? 0 : st.offT + dt;
      if (st.offT > 0.5) { toast('抵達終點', 'good'); finish(); }
    }
    else if (noseZ < FINISH - 3) { pen(16, '未停在終點線前'); finish(); }
  }
  // 平交道、行人穿越道：停車時車頭超過停止線
  const sl = STOPS[cur];
  if (sl && still && noseZ < sl[0] && noseZ > sl[0] - 6 && !st.lineDone[cur]) { st.lineDone[cur] = true; pen(32, `${sl[1]}停車時車頭超越停止線`); }
  st.prevNose = noseZ; st.prevSl = slNose;

  { const wa = wiperAng(); /* 別台車的雨刷不會動：按鈕只控制正在開的那台（使用者） */ }
  // 紅綠燈的燈號：車頭離停止線 15 公尺時開始變燈，黃燈 2 秒、紅燈 15 秒、綠燈 23 秒，一直循環；紅燈與綠燈時，秒數顯示在中間黃燈的位置
  if (st.lightT >= 0) st.lightT += dt;
  { const u = st.lightT < 0 ? -1 : st.lightT % 40;
    school.light = u < 0 ? 'g' : u < 2 ? 'y' : u < 17 ? 'r' : 'g';
    school.lightSec = u < 0 ? 0 : school.light === 'y' ? 0 : Math.ceil((school.light === 'r' ? 17 : 40) - u); }
  { const key = school.light + school.lightSec;
    if (key !== lightShown) { lightShown = key; const g = lightCv.getContext('2d'); g.setTransform(2, 0, 0, 2, 0, 0); g.clearRect(0, 0, 64, 64); if (school.lightSec > 0) { g.fillStyle = '#' + LAMP_OFF[1].toString(16).padStart(6, '0'); g.beginPath(); g.arc(32, 32, 31, 0, 7); g.fill(); drawLedRound(g, String(school.lightSec), school.light === 'r' ? '#ff4030' : '#00e8a8'); } lightTex.needsUpdate = true; } }
  const on = 'ryg'.indexOf(school.light), ON = LAMP_ON, OFF = LAMP_OFF;
  lampMats.forEach((m, k) => m.color.setHex(k === on ? ON[k] : OFF[k]));
  signalGlow?.sync();
  // 黃燈的帽簷在顯示秒數時染上秒數的顏色（紅或綠），亮度同市區
  const visorKey = on * 3 + (on === 1 ? 0 : school.lightSec > 0 ? String(school.lightSec).length : 0);
  if (signalVisor && visorKey !== visorShown) {
    visorShown = visorKey;
    for (let k = 0; k < 3; k++) {
      const dim = k === on ? 1 : k === 1 ? [0, 0.17, 0.25][visorKey - on * 3] : 0;
      signalVisor.setColorAt(k, visorColor.setHex(ON[on]).multiplyScalar(dim));
    }
    signalVisor.instanceColor.needsUpdate = true;
  }
}

// 目前這一項的名稱、目標位置（場地座標）與操作提示
export function schoolInfo() {
  const cur = Math.min(school.cur, ITEMS.length - 1), z = bus.z - OZ, faz = z + Math.cos(bus.h) * dims.wb;
  let hint = '';
  if (!st.started) hint = '打左燈起步';
  else if (cur === 0) hint = st.s === 0 ? '打右燈，右轉進曲線進退' : st.s === 1 ? '不碰黃色壓管，開到出口白線' : bus.signal === 'R' ? '沿原路倒車退出' : '退出時打右燈';
  else if (cur === 1) hint = st.parked ? '打左燈駛出' : z > PARK.z1 + 10 ? '順著左偏往前' : '開過車格，打右燈倒車停進車格';
  else if (cur === 2) hint = !st.armN ? '右轉進巷，到底左轉' : !st.armS ? '倒車到另一頭' : '左轉開出，打右燈右轉';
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
  else hint = !st.atEnd ? '車頭停在終點線前' : bus.headlights ? '關閉大燈' : bus.wiper ? '關閉雨刷' : '完成';
  const v = vis(cur);
  return { n: shown(v), total: ITEMS.length - NOSHOW.size, name: ITEMS[v], target: TARGET[v], hint };
}