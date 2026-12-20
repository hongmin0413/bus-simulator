// 市區路網：路口（節點）與路段（折線）組成。道路平面座標（公尺，x 往東、z 往南），畫到場景時才經過 config.js 的 warp。
// 不依賴 DOM 與 three.js，node 測試可直接載入。規劃見 images/city.png 與 .agents/memory/reference-city-roads.md
import { TYPES, EDGE, XWALK, STOP_LINE, MOTO_BOX, SINGLE_BACK, DEPOT, warp, coastZ, alleyX, DU, DR, ARC_R, ARC_END, ARC0, ARC_C, EAST_Z, D301 } from './config.js';

import { GATE, hillAxis, turnAround, inHill, hillDistance } from './hill.js';

const TAU = Math.PI * 2;
const wrap2 = (a) => ((a % TAU) + TAU) % TAU;
const angDiff = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b));
const hyp = Math.hypot;

// ───────── 道路中心線 ─────────（形狀常數在 config.js）
export { coastZ, alleyX, EAST_Z, D301 };
const diagonal = (() => {
  const pts = [[228, 600], [300, 492], [ARC0.x, ARC0.z]], a0 = Math.atan2(ARC0.z - ARC_C.z, ARC0.x - ARC_C.x), a1 = -Math.PI / 2, n = 30;
  for (let k = 1; k <= n; k++) { const a = a0 + (a1 - a0) * k / n; pts.push([ARC_C.x + Math.cos(a) * ARC_R, ARC_C.z + Math.sin(a) * ARC_R]); }
  pts[pts.length - 1] = [ARC_END, EAST_Z]; pts.push([509, EAST_Z]);
  return pts;
})();
const R1 = (() => { const s = (600 - D301) / DR.x; return [[D301, 301], [600, 301 + DR.z * s]]; })();   // 重劃區一路：跟斜向大道垂直
// 重劃區二路：從南興大道 (430, 492) 往南直走 30 m（丁字路口正交），再以半徑 45 m 彎成跟斜向大道平行往西南，接到海濱路。
// 2026-12-07 原本從建國路 (509, 436) 斜切、56 度斜交穿過南興大道 (472, 492)，跟建國路口擠成三角形，斑馬線、停止線、待轉區疊在一起（使用者指出），使用者選北端改接南興大道
const P1 = (() => {
  const X = 430, Z0 = 492 + 30, R = 45, a1 = Math.asin(DU.x), pts = [[X, 492], [X, Z0]];
  for (let k = 1; k <= 12; k++) { const a = a1 * k / 12; pts.push([X - R + R * Math.cos(a), Z0 + R * Math.sin(a)]); }
  const [ex, ez] = pts.at(-1);
  let lo = 0, hi = 200;
  for (let k = 0; k < 60; k++) { const m = (lo + hi) / 2; if (ez - DU.z * m < coastZ(ex - DU.x * m)) lo = m; else hi = m; }
  pts.push([ex - DU.x * lo, ez - DU.z * lo]);
  return pts;
})();
const dense = (f, a, b, step) => { const o = [], n = Math.ceil((b - a) / step); for (let k = 0; k <= n; k++) o.push(f(a + (b - a) * k / n)); return o; };
// [代號, 種類, 中心線, 路名]
const ROADS = [
  ['V0', 'M', [[0, 0], [0, 600]], '西邊路'], ['V1', 'N', [[100, 0], [100, 600]], '中山路'], ['V2', 'S', dense((z) => [alleyX(z), z], 0, 492, 4), '老街巷'],
  ['V3', 'M', [[300, 0], [300, 600]], '民權路'], ['V4', 'S', [[427, 0], [427, 211]], '北安巷'], ['V5', 'N', [[509, 0], [509, coastZ(509)]], '建國路'], ['V6', 'M', [[600, 0], [600, 600]], '東邊路'],
  ['H0', 'M', [[0, 0], [600, 0]], '北邊路'], ['H1', 'L', [[0, 100], [GATE, 100]], '北環大道'], ['H2', 'M', [[0, 211], [427, 211]], '成功路'], ['H3', 'M', [[0, 301], [D301, 301]], '中華路'],
  ['H4', 'S', [[0, 385], [300, 385]], '西平巷'], ['H5', 'L', [[0, 492], [600, 492]], '南興大道'], ['H6', 'M', [[0, 600], [300, 600]], '南邊路'], ['RV', 'M', dense((x) => [x, coastZ(x)], 300, 600, 4), '海濱路'],
  ['D', 'L', diagonal, '斜向大道'], ['E', 'M', [[509, EAST_Z], [600, EAST_Z]], '東興路'], ['R1', 'M', R1, '重劃區一路'], ['P1', 'M', P1, '重劃區二路'],
];
// 路口種類：ext 左轉延伸車道＋保護左轉、ded 左轉專用道＋保護左轉、sig 一般號誌（直行左轉共用）、rb 圓環、chan 銳角斜交（槽化線、不設號誌）；沒列的是無號誌路口
const KINDS = [
  [D301, 301, 'ext'], [509, EAST_Z, 'ext'],
  [100, 100, 'ded'], [509, 100, 'ded'], [100, 492, 'ded'],
  [300, 492, 'rb'], [228, 600, 'chan'],
  [300, 100, 'sig'], [427, 100, 'sig'], [100, 211, 'sig'], [300, 211, 'sig'], [100, 301, 'sig'], [300, 301, 'sig'], [100, 385, 'sig'], [300, 385, 'sig'],
  [509, 355.5, 'sig'], [509, 492, 'sig'], [430, 492, 'sig'], [600, 100, 'sig'], [600, 416, 'sig'], [600, 492, 'sig'], [100, 600, 'sig'], [300, 600, 'sig'],
  [509, 569, 'sig'], [600, EAST_Z, 'sig'],
];
// 圓環（像台南民生綠園）：逆時針單向兩車道。中心島路緣半徑 RB.island，內外車道中心半徑 RB.lanes，外緣路緣 RB.outer
export const RB_FILLET = 12;   // 圓環進出口的街角圓弧半徑
// RB.apron：中心島外圈 1.5 公尺是可以壓上去的低矮水泥護坡（truck apron），大客車走內側車道時後輪內偏可以壓過，不算壓到路緣（2026-12-07 使用者選加寬）
export const RB = { x: 300, z: 492, island: 34.6, apron: 1.5, lanes: [36.85, 40.35], bounds: [35.1, 38.6, 42.1], outer: 42.5 };

// 中心島與護坡共用弧線取樣，繪製與壓線判定同步。
export function ringPoints(radius, step = 1.1) {
  const count = Math.ceil(2 * Math.PI * radius / step);
  return Array.from({length: count}, (_, i) => {
    const a = 2 * Math.PI * i / count;
    return [RB.x + radius * Math.cos(a), RB.z + radius * Math.sin(a)];
  });
}

// ───────── 折線 ─────────
// 點 (x, z) 投影到線段 a → b（零配置版供熱路徑使用）
let _psT = 0;
function projSegD2(x, z, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz || 1e-9;
  let t = ((x - ax) * dx + (z - az) * dz) / l2;
  if (t < 0) t = 0; else if (t > 1) t = 1;
  _psT = t;
  const px = ax + dx * t - x, pz = az + dz * t - z;
  return px * px + pz * pz;
}
function projSeg(x, z, ax, az, bx, bz) {
  const d2 = projSegD2(x, z, ax, az, bx, bz);
  return [_psT, d2];
}
const _atTmp = { x: 0, z: 0, tx: 0, tz: 0 };
export class Line {
  constructor(pts) {
    this.pts = pts; this.cum = [0];
    for (let k = 1; k < pts.length; k++) this.cum.push(this.cum[k - 1] + hyp(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]));
    this.len = this.cum.at(-1);
    // 頂點的切線取前後兩段的平均，沿線內插：彎路往旁邊偏移時才不會在頂點折一下
    const seg = []; for (let k = 0; k + 1 < pts.length; k++) { const dx = pts[k + 1][0] - pts[k][0], dz = pts[k + 1][1] - pts[k][1], l = hyp(dx, dz) || 1; seg.push([dx / l, dz / l]); }
    this.tan = pts.map((_, k) => { const a = seg[Math.max(0, k - 1)], b = seg[Math.min(seg.length - 1, k)], x = a[0] + b[0], z = a[1] + b[1], l = hyp(x, z) || 1; return [x / l, z / l]; });
    this.seg = seg;
    this.straight = pts.length === 2;
  }
  index(s) {   // 沿線 s 所在的線段
    const c = this.cum; if (s <= 0) return 0; if (s >= this.len) return c.length - 2;
    let lo = 0, hi = c.length - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (c[m] <= s) lo = m; else hi = m; }
    return lo;
  }
  // 沿線 s、往右 lat（右手邊為正）的點；out 另外帶切線 tx, tz
  at(s, lat = 0, out = {}) {
    if (this.straight) {
      const p0 = this.pts[0], t0 = this.tan[0], tx = t0[0], tz = t0[1];
      out.x = p0[0] + tx * s - tz * lat;
      out.z = p0[1] + tz * s + tx * lat;
      out.tx = tx; out.tz = tz;
      return out;
    }
    const k = this.index(s), p = this.pts, l = this.cum[k + 1] - this.cum[k] || 1;
    let t = (s - this.cum[k]) / l;
    if (t < 0) t = 0; else if (t > 1) t = 1;
    const a = this.tan[k], b = this.tan[k + 1];
    let tx = a[0] + (b[0] - a[0]) * t, tz = a[1] + (b[1] - a[1]) * t; const tl = hyp(tx, tz) || 1; tx /= tl; tz /= tl;
    const ex = s < 0 ? s : s > this.len ? s - this.len : 0;   // 超出兩端時沿端點切線延長
    out.x = p[k][0] + (p[k + 1][0] - p[k][0]) * t + tx * ex - tz * lat;
    out.z = p[k][1] + (p[k + 1][1] - p[k][1]) * t + tz * ex + tx * lat;
    out.tx = tx; out.tz = tz;
    return out;
  }
  // 點投影到折線：回傳 { s, lat, d2 }；hint 是上次的線段，從附近找起
  project(x, z, hint = -1, out = {}) {
    const p = this.pts;
    if (this.straight) {
      const p0 = p[0], t0 = this.tan[0], tx = t0[0], tz = t0[1], dx = x - p0[0], dz = z - p0[1];
      const along = dx * tx + dz * tz, lat = -dx * tz + dz * tx;
      let ex = 0;
      if (along < 0) ex = along; else if (along > this.len) ex = along - this.len;
      out.s = along; out.lat = lat; out.d2 = ex * ex + lat * lat; out.k = 0;
      return out;
    }
    const n = p.length - 1;
    let best = Infinity, bk = 0, bt = 0;
    const from = hint < 0 ? 0 : Math.max(0, hint - 3), to = hint < 0 ? n : Math.min(n, hint + 4);
    for (let k = from; k < to; k++) {
      const d2 = projSegD2(x, z, p[k][0], p[k][1], p[k + 1][0], p[k + 1][1]);
      if (d2 < best) { best = d2; bk = k; bt = _psT; }
    }
    if (hint >= 0 && (bk === from && from > 0 || bk === to - 1 && to < n)) return this.project(x, z, -1, out);
    const s = this.cum[bk] + bt * (this.cum[bk + 1] - this.cum[bk]);
    const q = this.at(s, 0, _atTmp);
    out.s = s; out.lat = (x - q.x) * -q.tz + (z - q.z) * q.tx; out.d2 = best; out.k = bk;
    // 端點外側：沿切線延伸
    if (bt === 0 && bk === 0) { const along = (x - p[0][0]) * q.tx + (z - p[0][1]) * q.tz; if (along < 0) out.s = along; }
    if (bt === 1 && bk === n - 1) { const along = (x - p[n][0]) * q.tx + (z - p[n][1]) * q.tz; if (along > 0) out.s = this.len + along; }
    return out;
  }
}

// ───────── 建立路網 ─────────
export const NODES = [], EDGES = [], HALVES = [];
function nodeAt(x, z) {
  for (const n of NODES) if (hyp(n.x - x, n.z - z) < 1.2) return n;
  const n = { id: NODES.length, x, z, arms: [] };
  NODES.push(n);
  return n;
}
{
  // 路口 = 各條路中心線的交點與端點（端點落在別條路上就是丁字路口）
  const segI = (a, b, c, d) => {
    const rx = b[0] - a[0], rz = b[1] - a[1], sx = d[0] - c[0], sz = d[1] - c[1], den = rx * sz - rz * sx;
    if (Math.abs(den) < 1e-9) return null;
    const t = ((c[0] - a[0]) * sz - (c[1] - a[1]) * sx) / den, u = ((c[0] - a[0]) * rz - (c[1] - a[1]) * rx) / den;
    return t > -1e-6 && t < 1 + 1e-6 && u > -1e-6 && u < 1 + 1e-6 ? [a[0] + rx * t, a[1] + rz * t] : null;
  };
  for (let i = 0; i < ROADS.length; i++) for (let j = i + 1; j < ROADS.length; j++) {
    const A = ROADS[i][2], B = ROADS[j][2];
    for (let a = 0; a + 1 < A.length; a++) for (let b = 0; b + 1 < B.length; b++) { const p = segI(A[a], A[a + 1], B[b], B[b + 1]); if (p) nodeAt(p[0], p[1]); }
  }
  for (const [, , pts] of ROADS) { nodeAt(...pts[0]); nodeAt(...pts.at(-1)); }
  for (const n of NODES) {   // 種類
    const k = KINDS.find(([x, z]) => hyp(x - n.x, z - n.z) < 3);
    n.kind = k ? k[2] : 'yield';
    // 圓環不設號誌（2026-12-08 #11 追蹤項 05，使用者確認）：環內車優先，入口畫讓路線、找空檔進環；斑馬線照留（xwalk：有斑馬線、行人）
    n.signal = n.kind !== 'yield' && n.kind !== 'chan' && n.kind !== 'rb';
    n.xwalk = n.signal || n.kind === 'rb';
    n.protected = n.kind === 'ext' || n.kind === 'ded';
  }
  // 每條路在路口切成路段
  for (const [code, kind, pts, name] of ROADS) {
    const line = new Line(pts), on = [];
    for (const n of NODES) { const q = line.project(n.x, n.z); if (q.d2 < 0.5 && q.s > -0.5 && q.s < line.len + 0.5) on.push([Math.max(0, Math.min(line.len, q.s)), n]); }
    on.sort((a, b) => a[0] - b[0]);
    for (let k = 0; k + 1 < on.length; k++) {
      const [s0, a] = on[k], [s1, b] = on[k + 1];
      if (s1 - s0 < 1) continue;
      const sub = [[a.x, a.z]];
      for (let v = 1; v + 1 < pts.length; v++) if (line.cum[v] > s0 + 0.5 && line.cum[v] < s1 - 0.5) sub.push(pts[v]);
      sub.push([b.x, b.z]);
      const e = { id: EDGES.length, code, name, type: TYPES[kind], line: new Line(sub), a, b };
      e.len = e.line.len;
      EDGES.push(e);
    }
  }
}

// ───────── 有向路段（半邊）─────────
// 沿 dir 方向行駛的那半條路：P(s, lat) 是離起點 s 公尺、往行車方向右側 lat 公尺的點
class Half {
  constructor(e, dir, list = HALVES) {
    this.edge = e; this.dir = dir; this.type = e.type; this.len = e.len; this.name = e.name;
    this.from = dir > 0 ? e.a : e.b; this.to = dir > 0 ? e.b : e.a;
    this.id = HALVES.length + (list === HALVES ? 0 : list.length); list.push(this);
  }
  P(s, lat = 0, out = {}) {
    // 自強路起點仍有中央分隔島。車道中心隨島尾逐漸收回，中心線維持原位。
    if (this.edge.code === 'ZQ' && lat) {
      const d = this.dir > 0 ? s : this.len - s;
      lat += Math.sign(lat) * 2.25 * Math.max(0, Math.min(1, (48-d)/9));
    }
    if (this.dir > 0) return this.edge.line.at(s, lat, out);
    this.edge.line.at(this.len - s, -lat, out); out.tx = -out.tx; out.tz = -out.tz; return out;
  }
  project(x, z, hint = -1, out = {}) {
    this.edge.line.project(x, z, hint, out);
    if (this.dir < 0) { out.s = this.len - out.s; out.lat = -out.lat; }
    return out;
  }
}
for (const e of EDGES) {
  e.halves = [new Half(e, 1), new Half(e, -1)];
  e.halves[0].rev = e.halves[1]; e.halves[1].rev = e.halves[0];
  const t0 = e.line.at(Math.min(3, e.len / 2)), t1 = e.line.at(Math.max(e.len - 3, e.len / 2));
  e.a.arms.push({ edge: e, u: { x: t0.tx, z: t0.tz }, out: e.halves[0], in: e.halves[1] });
  e.b.arms.push({ edge: e, u: { x: -t1.tx, z: -t1.tz }, out: e.halves[1], in: e.halves[0] });
}

// ───────── 路口幾何 ─────────
// 每個路口的路臂依角度排序（θ = atan2(z, x)，往 +z 轉為正）。相鄰兩條路臂之間是一個街角：
// 兩條路的路緣線交於 X；凸角以半徑 R 的圓弧倒角（圖例上的人行道轉角），凹角（路臂夾角大於 180 度）直接取交點，接近 180 度是直的。
// 路臂 k 的 +n 側（n = u 轉 90 度）朝向角度較大的下一條路臂：開進路口的車右手邊是 -n 側，開出去的車右手邊是 +n 側
const rot = (u) => ({ x: -u.z, z: u.x });
function cornerRadius(node, A, B, gap) {
  if (node.kind === 'chan' && gap < 1.3) return 12;
  if (gap < 1.22) return 6;
  if (A.edge.type.name === 'L' || B.edge.type.name === 'L') return 10;
  return A.edge.type.name === 'S' && B.edge.type.name === 'S' ? 6 : 8;
}
for (const n of NODES) {
  for (const a of n.arms) { a.th = Math.atan2(a.u.z, a.u.x); a.n = rot(a.u); a.h = a.edge.type.half; a.node = n; }
  n.arms.sort((p, q) => p.th - q.th);
  n.arms.forEach((a, k) => { a.k = k; a.in.armIn = a; a.out.armOut = a; });
  n.rb = n.kind === 'rb';
  const m = n.arms.length;
  n.corners = [];
  for (let k = 0; k < m; k++) {
    const A = n.arms[k], B = n.arms[(k + 1) % m], gap = m === 1 ? TAU : wrap2(B.th - A.th) || TAU;
    const c = { A, B, gap, pts: [] };
    // A 的 +n 側路緣線：n + u_A t + n_A h_A；B 的 -n 側：n + u_B t - n_B h_B
    const ax = n.x + A.n.x * A.h, az = n.z + A.n.z * A.h, bx = n.x - B.n.x * B.h, bz = n.z - B.n.z * B.h;
    const den = A.u.x * B.u.z - A.u.z * B.u.x;
    let X = null;
    if (Math.abs(den) > 1e-6) { const t = ((bx - ax) * B.u.z - (bz - az) * B.u.x) / den; X = { x: ax + A.u.x * t, z: az + A.u.z * t }; }
    if (m === 1) { c.kind = 'cap'; c.pts = [[bx, bz], [ax, az]]; c.tA = c.tB = 0; }
    else if (Math.abs(gap - Math.PI) < 0.03 || !X) { c.kind = 'straight'; c.tA = c.tB = 0; c.pts = Math.abs(A.h - B.h) < 0.01 ? [] : [[bx, bz], [ax, az]]; }
    else if (gap > Math.PI) {
      c.kind = 'reflex'; c.pts = [[X.x, X.z]]; c.tA = (X.x - n.x) * A.u.x + (X.z - n.z) * A.u.z; c.tB = (X.x - n.x) * B.u.x + (X.z - n.z) * B.u.z; c.tA = Math.max(0, c.tA); c.tB = Math.max(0, c.tB);
      // 兩條路面邊線的交點（不截到 0）：L 形轉角外側的邊線要畫到這裡接起來（以前停在路口中心，外角缺一段）
      const ex = n.x + A.n.x * (A.h - EDGE), ez = n.z + A.n.z * (A.h - EDGE), fx = n.x - B.n.x * (B.h - EDGE), fz = n.z - B.n.z * (B.h - EDGE), te = ((fx - ex) * B.u.z - (fz - ez) * B.u.x) / den;
      const E = { x: ex + A.u.x * te, z: ez + A.u.z * te };
      c.eA = (E.x - n.x) * A.u.x + (E.z - n.z) * A.u.z; c.eB = (E.x - n.x) * B.u.x + (E.z - n.z) * B.u.z;
    }
    else if (n.rb && hyp(X.x - n.x, X.z - n.z) < RB.outer + 1) {
      // 圓環：兩條路臂之間的街角沿著環道外緣；路緣接上環道外緣的地方各倒一個半徑 RB_FILLET 的圓弧（真實圓環的進出口都是圓的）
      // 倒角圓心離路緣 r（街廓那側）、離圓環中心 outer + r，所以同時切到路緣直線與環道外緣
      const Ro = RB.outer;
      let r = RB_FILLET;
      const fil = (arm, side) => {   // side = +1：A 的 +n 側；-1：B 的 -n 側
        const off = arm.h + r, t = Math.sqrt((Ro + r) ** 2 - off ** 2);
        const C = { x: n.x + arm.u.x * t + arm.n.x * side * off, z: n.z + arm.u.z * t + arm.n.z * side * off };
        const T = { x: n.x + arm.u.x * t + arm.n.x * side * arm.h, z: n.z + arm.u.z * t + arm.n.z * side * arm.h };
        const ga = Math.atan2(C.z - n.z, C.x - n.x);   // 切到環道外緣的那一點在圓環中心的哪個角度
        return { C, T, t, ga, G: { x: n.x + Math.cos(ga) * Ro, z: n.z + Math.sin(ga) * Ro } };
      };
      const arc = (C, P, Q, R) => {   // 圓心 C、半徑 R，從 P 沿短弧到 Q（不含 P）
        const p0 = Math.atan2(P.z - C.z, P.x - C.x), sw = angDiff(Math.atan2(Q.z - C.z, Q.x - C.x), p0), k = Math.max(3, Math.ceil(Math.abs(sw) * R / 0.8));
        for (let i = 1; i <= k; i++) { const a = p0 + sw * i / k; c.pts.push([C.x + Math.cos(a) * R, C.z + Math.sin(a) * R]); }
      };
      const fits = () => wrap2(fil(B, -1).ga - fil(A, 1).ga) < gap && wrap2(fil(B, -1).ga - fil(A, 1).ga) > 0.03;
      const FB = fil(B, -1), FA = fil(A, 1), dC = hyp(FA.C.x - FB.C.x, FA.C.z - FB.C.z);
      if (!fits() && gap < 0.75 && dC < 2 * r && dC > 0.1) {
        // 夾角太小（斜向大道與民權路約 34 度）時兩個圓弧會重疊：兩個圓弧都保持 RB_FILLET，交在一起成為尖角（像分隔島的鼻端），
        // 尖角退到環道外緣外面。以前改成縮小半徑，尖角剛好在環道邊上，大客車出環右前輪會擦到
        const M = { x: (FA.C.x + FB.C.x) / 2, z: (FA.C.z + FB.C.z) / 2 }, hh = Math.sqrt(r * r - dC * dC / 4);
        const px = -(FA.C.z - FB.C.z) / dC, pz = (FA.C.x - FB.C.x) / dC;
        const I1 = { x: M.x + px * hh, z: M.z + pz * hh }, I2 = { x: M.x - px * hh, z: M.z - pz * hh };
        const I = hyp(I1.x - n.x, I1.z - n.z) < hyp(I2.x - n.x, I2.z - n.z) ? I1 : I2;
        // 尖端修成半徑 TIP_R 的小圓角（2026-12-07 使用者問是不是故意用尖的；真實街角尖端會修圓）：街廓尖端是兩個圓的交集，小圓同時內切兩個大圓，圓心在尖端後面
        const TIP_R = 1.5, ul = hyp(I.x - M.x, I.z - M.z) || 1, ux = (I.x - M.x) / ul, uz = (I.z - M.z) / ul, qd = Math.sqrt((r - TIP_R) ** 2 - dC * dC / 4);
        const Qc = { x: M.x + ux * qd, z: M.z + uz * qd }, toward = (C) => { const l = hyp(C.x - Qc.x, C.z - Qc.z); return { x: Qc.x - (C.x - Qc.x) / l * TIP_R, z: Qc.z - (C.z - Qc.z) / l * TIP_R }; };
        const TB = toward(FB.C), TA = toward(FA.C);
        c.pts.push([FB.T.x, FB.T.z]); c.tip = { x: Qc.x + ux * TIP_R, z: Qc.z + uz * TIP_R };
        arc(FB.C, FB.T, TB, r);
        arc(Qc, TB, TA, TIP_R);
        arc(FA.C, TA, FA.T, r);
      } else {
      while (r > 0.5 && !fits()) r *= 0.85;
      Object.assign(FB, fil(B, -1)); Object.assign(FA, fil(A, 1));
      c.pts.push([FB.T.x, FB.T.z]);
      arc(FB.C, FB.T, FB.G, r);
      let a0 = FB.ga, a1 = FA.ga;
      while (a0 < a1) a0 += TAU;   // 從 B 側（角度大）往回走到 A 側
      const steps = Math.max(2, Math.ceil(Math.abs(a1 - a0) * Ro / 1.1));
      for (let i = 1; i < steps; i++) { const t = a0 + (a1 - a0) * i / steps; c.pts.push([n.x + Math.cos(t) * Ro, n.z + Math.sin(t) * Ro]); }
      c.pts.push([FA.G.x, FA.G.z]);
      arc(FA.C, FA.G, FA.T, r);
      }
      c.kind = 'ring'; c.tA = FA.t; c.tB = FB.t;
    } else {
      const R = cornerRadius(n, A, B, gap), d = R / Math.tan(gap / 2);
      const bis = { x: A.u.x + B.u.x, z: A.u.z + B.u.z }, bl = hyp(bis.x, bis.z) || 1;
      const C = { x: X.x + bis.x / bl * R / Math.sin(gap / 2), z: X.z + bis.z / bl * R / Math.sin(gap / 2) };
      const TA = { x: X.x + A.u.x * d, z: X.z + A.u.z * d }, TB = { x: X.x + B.u.x * d, z: X.z + B.u.z * d };
      let a0 = Math.atan2(TB.z - C.z, TB.x - C.x), a1 = Math.atan2(TA.z - C.z, TA.x - C.x);
      if (angDiff(a1, a0) < 0) [a0, a1] = [a0, a0 + angDiff(a1, a0)];
      const sweep = angDiff(a1, a0), steps = Math.max(3, Math.ceil(Math.abs(sweep) * R / 0.8));
      // 從 B 側切點沿圓弧到 A 側切點（街廓外框依開進路口的車的右手邊走：先遇到 B 再到 A）
      const s0 = Math.atan2(TB.z - C.z, TB.x - C.x), s1 = s0 + angDiff(Math.atan2(TA.z - C.z, TA.x - C.x), s0);
      for (let s = 0; s <= steps; s++) { const t = s0 + (s1 - s0) * s / steps; c.pts.push([C.x + Math.cos(t) * R, C.z + Math.sin(t) * R]); }
      // 彎路的路緣會偏離切線：圓弧兩端各自平移到真實路緣上，中間依弧上位置漸變，接點才不會凹一塊
      const curved = (a) => a.edge.line.pts.length > 2;
      if (curved(A) || curved(B)) {
        const tTA = (TA.x - n.x) * A.u.x + (TA.z - n.z) * A.u.z, tTB = (TB.x - n.x) * B.u.x + (TB.z - n.z) * B.u.z;
        const pa = A.out.P(tTA, A.h), pb = B.out.P(tTB, -B.h);
        const da = { x: pa.x - TA.x, z: pa.z - TA.z }, db = { x: pb.x - TB.x, z: pb.z - TB.z };
        c.pts = c.pts.map(([x, z], i) => { const w = i / steps, f = w * w * (3 - 2 * w); return [x + db.x * (1 - f) + da.x * f, z + db.z * (1 - f) + da.z * f]; });
      }
      c.kind = 'fillet'; c.R = R; c.C = C; c.d = d; c.X = X;
      const tx = (p, u) => (p.x - n.x) * u.x + (p.z - n.z) * u.z;
      c.tA = tx(X, A.u); c.tB = tx(X, B.u); c.tTA = tx(TA, A.u); c.tTB = tx(TB, B.u);
      if (gap < 1.31) {   // 銳角：人行道的尖角在交點外面，路口邊緣取圓弧最尖的那一點
        const M = { x: C.x - bis.x / bl * R, z: C.z - bis.z / bl * R };
        c.tA = Math.max(c.tA, tx(M, A.u)); c.tB = Math.max(c.tB, tx(M, B.u));
      }
    }
    n.corners.push(c);
    A.cornerNext = c; B.cornerPrev = c;
  }
  // 路臂的路口邊緣（斑馬線、停止線從這裡往外量）：兩側街角的邊緣與「路中線碰到別條路」的距離取最大
  for (const a of n.arms) {
    let t = Math.max(a.cornerPrev?.tB ?? 0, a.cornerNext?.tA ?? 0);
    if (!n.rb) for (const b of n.arms) {
      if (b === a) continue;
      const s = Math.abs(Math.sin(b.th - a.th));
      if (Math.abs(angDiff(b.th, a.th + Math.PI)) < 0.52 || s < 0.3) continue;   // 幾乎是同一條路的延續
      t = Math.max(t, b.h / s);
    }
    a.edgeT = t;
    a.opp = null;
  }
  // 直行的對面路臂：角度最接近相反方向、差不到 40 度
  for (const a of n.arms) {
    let best = 0.7;
    for (const b of n.arms) { if (b === a) continue; const dev = Math.abs(angDiff(b.th, a.th + Math.PI)); if (dev < best) { best = dev; a.opp = b; } }
  }
  n.radius = Math.max(...n.arms.map((a) => a.edgeT), n.rb ? RB.outer : 0);
}
// 斑馬線不能疊在一起（2026-12-07 使用者：全部路口都不能重疊、斷掉）：相鄰兩條路臂的斑馬線重疊時（斜交、彎路的丁字路口），
// 路口邊緣離中心比較近的那條路臂往外退 0.5 m，直到不重疊；停止線、號誌桿、行人都從路口邊緣量，一起退
const curbCache = new Map();
// 斑馬線兩端伸到哪：斑馬線寬 3 m 的前後兩緣與中間取最窄的路緣，再退 0.6（彎的街角那邊，只看中間的話尾端會跑上人行道）
// slant：斑馬線在畫面上跟道路垂直（平面上是斜的，h.xs），兩端照各自挪過的位置量
export function crosswalkReach(h, sc, slant = false) {
  const r = (g, s) => Math.min(curbLat(g, s - 1.5), curbLat(g, s), curbLat(g, s + 1.5)) - 0.6;
  return { rR: r(h, slant ? sc + h.xs(h.type.half) : sc), rL: r(h.rev, h.len - (slant ? sc + h.xs(-h.rev.type.half) : sc)) };
}
function crosswalkQuad(a) {
  const h = a.in, sc = h.len - a.edgeT - XWALK - 1.5, { rR, rL } = crosswalkReach(h, sc);
  return [h.P(sc - 1.5, -rL), h.P(sc - 1.5, rR), h.P(sc + 1.5, rR), h.P(sc + 1.5, -rL)].map((p) => [p.x, p.z]);
}
export function convexOverlap(a, b, gap = 0.05) {   // 兩個凸多邊形是否重疊（分離軸），邊上相距不到 gap 也算
  for (const q of [a, b]) for (let i = 0; i < q.length; i++) {
    const p = q[i], r = q[(i + 1) % q.length], l = hyp(r[0] - p[0], r[1] - p[1]) || 1, ax = [-(r[1] - p[1]) / l, (r[0] - p[0]) / l];
    let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
    for (const v of a) { const d = v[0] * ax[0] + v[1] * ax[1]; a0 = Math.min(a0, d); a1 = Math.max(a1, d); }
    for (const v of b) { const d = v[0] * ax[0] + v[1] * ax[1]; b0 = Math.min(b0, d); b1 = Math.max(b1, d); }
    if (a1 <= b0 - gap || b1 <= a0 - gap) return false;
  }
  return true;
}
for (const n of NODES) if (n.signal && !n.rb) {
  for (let it = 0; it < 30; it++) {
    let moved = false;
    for (const c of n.corners) {
      if (c.A === c.B || !convexOverlap(crosswalkQuad(c.A), crosswalkQuad(c.B), 0.5)) continue;   // 兩條斑馬線之間至少留 0.5 m
      (c.A.edgeT <= c.B.edgeT ? c.A : c.B).edgeT += 0.5; moved = true;
    }
    if (!moved) break;
  }
  n.radius = Math.max(...n.arms.map((a) => a.edgeT));
}

// ───────── 號誌 ─────────
// 互為對面的路臂同一組；剩下的各自一組。一般路口兩組，每組綠 15、黃 3（週期 36 秒，紅燈 18 秒）；三組的路口每組綠 12、黃 3（週期 45 秒）；
// 保護左轉路口每組：綠 18、黃 3，接著紅燈加 10 秒左轉箭頭（台灣常見的後置左轉），再全紅 1 秒換另一組（週期 64 秒）。
// 2026-12-07 使用者先要紅燈縮短（原本 36／54／78 秒週期），之後說總站出來的路口綠燈、左轉箭頭太短，再加長到現在的秒數
// 行人在另一組綠燈時過這條路臂的斑馬線（以前保護左轉路口最後 26 秒全紅給行人，紅燈太久）。2026-12-07 使用者：主要是遊玩不是等紅燈，紅燈縮短、左轉箭頭放在綠燈後
// 同類型路口共用時相（只分奇偶錯開半個週期），燈號材質才不用每個路口一份
const CYCLE = 36, GREEN = 15, YELLOW = 3, T_GREEN = 12, T_CYCLE = 45, P_GREEN = 18, P_ARROW = 21, P_ARROW_END = 31;
const P_THROUGH = P_ARROW + 1, P_LEFT = P_ARROW_END + YELLOW;   // 左轉箭頭熄滅後先亮黃燈 3 秒清尾，再轉紅換另一組（#35）
const PROTECTED_PHASES = { p: [P_LEFT, P_LEFT], p0: [P_LEFT, P_THROUGH], p1: [P_THROUGH, P_LEFT] };
for (const n of NODES) {
  if (!n.signal) continue;
  const groups = [], used = new Set();
  const pairs = [];
  for (const a of n.arms) for (const b of n.arms) if (a.k < b.k) pairs.push([Math.abs(angDiff(b.th, a.th + Math.PI)), a, b]);
  pairs.sort((p, q) => p[0] - q[0]);
  for (const [dev, a, b] of pairs) if (dev < 0.9 && !used.has(a) && !used.has(b)) { used.add(a); used.add(b); groups.push([a, b]); }
  for (const a of n.arms) if (!used.has(a)) groups.push([a]);
  groups.sort((p, q) => Math.min(...p.map((a) => a.k)) - Math.min(...q.map((a) => a.k)));
  groups.forEach((g, i) => g.forEach((a) => { a.group = i; }));
  n.groups = groups.length;
  n.cls = n.protected ? 'p' : n.groups === 3 ? 't' : 'n' + (n.id % 2);   // 時相類別
}
export const SIGNAL_CLASSES = { n0: 2, n1: 2, p: 2, p0: 2, p1: 2, t: 3 };
const protectedCycle = (phase) => phase[0] + phase[1];
const tOf = (cls, g, time) => {
  const phase = PROTECTED_PHASES[cls];
  if (phase) {
    const cycle = protectedCycle(phase);
    return ((time % cycle) - g * phase[0] + cycle) % cycle;
  }
  if (cls === 't') return ((time % T_CYCLE) - g * (T_CYCLE / 3) + T_CYCLE) % T_CYCLE;
  return (time + ((cls === 'n1' ? 1 : 0) + (g ? 0 : 1)) * (CYCLE / 2)) % CYCLE;
};
// 某類路口第 g 組的燈：'g'／'y'／'r'；left = 保護左轉時段的左轉箭頭
export function phaseState(cls, g, time, left = false) {
  const t = tOf(cls, g, time);
  if (PROTECTED_PHASES[cls]) return left ? (arrowOn(cls, g, time) ? 'g' : arrowYellow(cls, g, time) ? 'y' : 'r') : t < P_GREEN ? 'g' : t < P_GREEN + YELLOW ? 'y' : 'r';
  if (cls === 't') return t < T_GREEN ? 'g' : t < T_GREEN + YELLOW ? 'y' : 'r';
  return t < GREEN ? 'g' : t < GREEN + YELLOW ? 'y' : 'r';
}
export function arrowOn(cls, g, time) {
  if (PROTECTED_PHASES[cls]?.[g] !== P_LEFT) return false;
  const t = tOf(cls, g, time);
  return t >= P_ARROW && t < P_ARROW_END;
}
// 左轉箭頭熄滅後的黃燈。直行這時仍是紅燈，只有燈面上的紅燈暫時不亮
export function arrowYellow(cls, g, time) {
  if (PROTECTED_PHASES[cls]?.[g] !== P_LEFT) return false;
  const t = tOf(cls, g, time);
  return t >= P_ARROW_END && t < P_LEFT;
}
// 目前通行時窗到下一個衝突時相的秒數。直行與箭頭都可用黃燈清尾；不變更顯示燈色。
export function clearanceWindow(cls, group, time, arrow = false) {
  const t = tOf(cls, group, time), phases = PROTECTED_PHASES[cls];
  if (arrow) return phases?.[group] === P_LEFT && t >= P_ARROW && t < P_LEFT ? P_LEFT - t : 0;
  const end = phases ? (phases[group] === P_LEFT ? P_ARROW : P_THROUGH) : cls === 't' ? T_GREEN + YELLOW : GREEN + YELLOW;
  return Math.max(0, end - t);
}
// 紅燈還剩幾秒（不是紅燈回傳 0）
// 到站時限裡給這個路口的等燈時間：紅燈長度的一半（從 hin 開進、往 hout 出去；保護左轉路口左轉要等左轉箭頭）
export function signalAllowance(hin, hout) {
  const n = hin.to;
  if (n.rb) return 5;   // 圓環沒號誌了，進環前等空檔
  if (!n.signal) return 0;
  const phase = PROTECTED_PHASES[n.cls];
  if (phase) {
    const green = turnOf(hin, hout) === 'L' && protectedLeft(hin) ? P_ARROW_END - P_ARROW : P_GREEN + YELLOW;
    return (protectedCycle(phase) - green) / 2;
  }
  if (n.cls === 't') return (T_CYCLE - T_GREEN - YELLOW) / 2;
  return (CYCLE - GREEN - YELLOW) / 2;
}
export function redLeftOf(cls, g, time) {
  const t = tOf(cls, g, time);
  const phase = PROTECTED_PHASES[cls];
  if (phase) return t >= P_GREEN + YELLOW ? protectedCycle(phase) - t : 0;
  if (cls === 't') return t >= T_GREEN + YELLOW ? T_CYCLE - t : 0;
  return t >= GREEN + YELLOW ? CYCLE - t : 0;
}
// 行人可以開始過這條路臂的秒數（車子紅燈、至少還有 1 秒）
export function walkLeftOf(cls, g, time) {
  if (PROTECTED_PHASES[cls]) { const t = tOf(cls, 1 - g, time); return t < P_GREEN - 1 ? P_GREEN - 1 - t : 0; }   // 另一組綠燈時（綠燈結束前 1 秒停止起步）
  return Math.max(0, redLeftOf(cls, g, time) - 1);
}
// 行人號誌下次綠燈還要等幾秒
export function walkWaitOf(cls, g, time) {
  const phase = PROTECTED_PHASES[cls];
  if (phase) { const t = tOf(cls, 1 - g, time); return t < P_GREEN - 1 ? 0 : protectedCycle(phase) - t; }   // 行人綠燈一結束就開始倒數下次綠燈（以前綠燈最後 1 秒停了，倒數還沒開始，顯示紅燈 0 秒）
  const t = tOf(cls, g, time), cyc = cls === 't' ? T_CYCLE : CYCLE, go = (cls === 't' ? T_GREEN : GREEN) + YELLOW;
  return t < go ? go - t : cyc - t + go;
}

// ───────── 各半邊的車道、停止線、可走的方向 ─────────
// 轉彎角度：從進來的行車方向轉到出去的方向，正值右轉、負值左轉
export const turnAngle = (hin, hout) => angDiff(hout.armOut.th, hin.armIn.th + Math.PI);
export const turnOf = (hin, hout) => {
  if (!hin.to.rb && hin.armIn.opp === hout.armOut && hout.armOut.opp === hin.armIn) return 'S';
  const d = turnAngle(hin, hout);
  return d > 0.44 ? 'R' : d < -0.44 ? 'L' : 'S';
};
export const protectedLeft = (h) => h.leftRule === 'ext' || h.leftRule === 'ded';

// 遊戲燈面與俯視圖都按進口實際可走的方向選燈。
export function signalFace(h) {
  const turns = new Set(h.exits.map((e) => e.turn));
  const tee = h.to.arms.length === 3 && !turns.has('S') && turns.has('L') && turns.has('R');
  const directions = tee || protectedLeft(h) || !!h.type.island;
  return {
    slots: directions ? ['r', 'y', ...['L', 'S', 'R'].filter((t) => turns.has(t))] : ['r', 'y', 'g'],
    farVertical: tee,
  };
}
// 無號誌路口的路權（道路交通安全規則第 102 條第 1 項第 2 款）：從半邊 ha 進來、方向 ta（'L'／'R'／'S'）的車，要不要讓從 hb 進來、方向 tb 的車。
// 路網沒有幹、支線道標誌，照「少線道讓多線道；車道數相同時轉彎讓直行；同為直行或同為轉彎時左方車讓右方車」；
// 對向來車同為轉彎時左轉讓右轉。玩家扣分（rules.js）與車流（traffic.js）共用這一份（2026-12-08 #11 追蹤項 04：支道車出來，主幹道的玩家被扣未禮讓）
export function yieldsTo(ha, ta, hb, tb) {
  const na = ha.type.n, nb = hb.type.n;
  if (na !== nb) return na < nb;
  const sa = (ta || 'S') === 'S', sb = (tb || 'S') === 'S';
  if (sa !== sb) return !sa;
  const d = angDiff(hb.armIn.th, ha.armIn.th + Math.PI);   // 對方路臂在自己行進方向的哪一邊（右為正）
  if (Math.abs(d) < 0.44) return !sa && ta === 'L' && tb !== 'L';   // 對向：同為直行不衝突；同為轉彎時左轉讓右轉
  return d > 0.44 && d < Math.PI - 0.44;   // 對方從右邊來
}
// 無號誌圓環：環內車（在 x, z、朝 fx, fz、速度 v）會不會在約 2.5 秒內經過從半邊 h 進環的入口（或已經在入口前 7 公尺內）。
// 環內車優先，車流（traffic.js 等空檔）與玩家扣分（rules.js）共用（2026-12-08 #11 追蹤項 05）
// outerOnly：只看外圈的車（玩家扣分用。2026-12-08 使用者：外圈沒車、內圈有車，公車才在外圈入口就被扣；入口離內圈車道約 6 m，以前 7 m 內都算）
export function ringComing(h, x, z, fx, fz, v, outerOnly = false) {
  if (outerOnly && hyp(x - h.to.x, z - h.to.z) < (RB.lanes[0] + RB.lanes[1]) / 2) return false;
  const E = h.P(h.sOut, h.type.half / 2), dx = E.x - x, dz = E.z - z, d = hyp(dx, dz);
  return d < 7 || (d < 8 + v * 2.5 && (dx * fx + dz * fz) / d > 0.2);
}
// 無號誌路口的幹道進口（車道數比橫向的路都多，第 102 條其他車要讓它）：不畫停止線，只有支道畫（2026-12-08 #11 追蹤項 01：圓環上游丁字路口，大道兩個方向都畫了橫跨三車道的停止線，連沒有支路的對向也畫）
// 機車停等區可以畫到的最內側（離中線）：大道內側車道禁行機車（設置規則第 174-2 條：禁行機車的車道不得設停等區），只畫在最外側車道（#11 追蹤項 10）
export const motoInner = (h, inner) => h.type.name === 'L' ? h.type.bounds[h.type.n - 1] : inner;
// 機車停等區內側框線的中心：大道的框線讓開車道線（雙白實線外緣 +0.15，再空 0.1，框線半寬 0.1），整格是完整的一塊、不跟雙白實線疊在一起（2026-12-08 使用者截圖）
export const motoSide = (h, inner) => h.type.name === 'L' ? h.type.bounds[h.type.n - 1] + 0.35 : inner + 0.32;
export const mainApproach = (h) => !h.to.signal && !h.to.rb && h.to.arms.every((a) => a === h.armIn || a === h.armIn.opp || a.edge.type.n < h.type.n);
const continuousMedian = (n) => !n.signal && !n.rb && n.arms.some((a) => a.edge.type.name === 'L' && a.opp && a.opp.edge.type.name === 'L');
// 方向專用車道的一般號誌路口（沒有左轉箭頭）：真實路口有共用也有專用（2026-12-07 使用者：一半一半）。保護左轉路口本來就是左轉專用，加上這些約占號誌路口一半。
// 三線大道：左轉專用｜直行｜直右（內側車道禁行機車，外側要留給直行的機車，所以不做右轉專用）；兩線道見 rightOnly。路口前一樣畫雙白實線（使用者選）
const EXCL = new Set([10, 13, 22, 26, 34, 37, 44]);
for (const h of HALVES) {
  const t = h.type, n = h.to, a = h.armIn;
  h.sIn = h.armOut.edgeT; h.sOut = h.len - a.edgeT;   // 起點路口邊緣之後、終點路口邊緣之前
  h.signal = n.signal;
  h.box = n.signal && t.n >= 2;   // 機車停等區
  h.leftRule = n.kind === 'ext' && t.name === 'L' && !t.narrow ? 'ext' : n.protected && t.n >= 2 ? 'ded' : EXCL.has(n.id) && t.n >= 2 ? 'exc' : 'shr';
  // 海岸兩線道採共用車道。中華路與重劃區一路在斜向大道兩側接續直行，沿用共用車道與三燈。
  const coastalRoad = t.n === 2 && n.arms.some((arm) => arm.edge.code === 'RV');
  const angledThrough = n.kind === 'ext' && t.n === 2 && a.opp?.opp === a &&
    a.opp.out.type.n === 2 && Math.abs(turnAngle(h, a.opp.out)) > 0.44;
  if (coastalRoad || angledThrough) h.leftRule = 'shr';
  // 兩線道的專用車道路口：一半是「左轉專用＋直右」，一半是「左直＋右轉專用」
  h.rightOnly = h.leftRule === 'exc' && t.n === 2 && (h.from.id + n.id) % 2 === 0;
  // 停止線（汽車；機車另外往前到停等區）：路口邊緣往外 STOP_LINE，有停等區再退 MOTO_BOX；巷道再退 SINGLE_BACK
  // 單線道（小路）再依大客車轉進這條路時車身壓進進口車道的範圍退縮（h.back，檔尾 smallRoadBack 算；#11 追蹤項 11），不是每條小路都退一樣多
  // lane：大道的機車停等區只畫在最外側車道，內側車道（含左轉延伸車道）的汽車停止線跟停等區前的機車停止線接成一條（2026-12-08 使用者選），停在那條線（線寬 0.4）後面
  // 給 lane 時是那條車道中心實際的停止線位置（停止線在畫面上跟道路垂直，平面上是斜的，見 h.xs）
  const base = (scooter, lane) => !scooter && lane !== null && h.box && t.name === 'L' && lane < t.n - 1 ? h.sOut - STOP_LINE - 0.4 : h.sOut - Math.max(n.xwalk ? STOP_LINE + (!scooter && h.box ? MOTO_BOX : 0) : 0.8, t.n === 1 ? h.back ?? SINGLE_BACK : 0);
  // 給 lane 時是那條車道停止線（斜過去以後）的位置；沒畫停止線的（圓環、無號誌路口的幹道）不挪。
  // h.stopBase 是斜之前的位置：車流在這裡才開始算進路口（traffic.js c.ts0），路權判斷跟以前一樣
  h.stopBase = base;
  h.stopS = (scooter = false, lane = null) => { const s = base(scooter, lane); return lane === null || h.to.rb || mainApproach(h) ? s : s + h.xs(laneCenter(h, lane), s); };
  h.xwalk = n.xwalk ? h.sOut - XWALK : null;   // 斑馬線靠路口那一側
}
// ───────── 橫跨道路的標線在畫面上跟道路垂直 ─────────
// 道路平面經過 warp（兩次剪切）才是畫面，平面上跟道路垂直的線在畫面上會歪（全城進路口中位數 4 度、最大 12 度；2026-12-10 使用者：路面邊線是直線時停止線要跟它垂直）。
// perpSlide：平面 A 點、道路方向 (tx, tz)（單位向量）；B 點沿道路方向挪 u 之後，畫面上 AB 才跟道路垂直。回傳 u
export function perpSlide(ax, az, tx, tz, bx, bz) {
  const wa = warp(ax, az), w0 = warp(ax - tx * 0.5, az - tz * 0.5), w1 = warp(ax + tx * 0.5, az + tz * 0.5), l = Math.hypot(w1.x - w0.x, w1.z - w0.z), ux = (w1.x - w0.x) / l, uz = (w1.z - w0.z) / l;
  let u = 0;
  for (let k = 0; k < 4; k++) {
    const q = warp(bx + tx * u, bz + tz * u), q2 = warp(bx + tx * (u + 0.5), bz + tz * (u + 0.5)), e = (q.x - wa.x) * ux + (q.z - wa.z) * uz, d = ((q2.x - q.x) * ux + (q2.z - q.z) * uz) / 0.5;
    u -= e / d;
  }
  return u;
}
// 半邊 h：過 (s, latRef) 在畫面上跟道路垂直的線，碰到橫向 lat 那條線（沿路走，彎路也對）的地方，s 要多多少
export function perpS(h, s, latRef, lat) {
  const A = h.P(s, latRef), wa = warp(A.x, A.z), a0 = h.P(s - 0.5, latRef), a1 = h.P(s + 0.5, latRef), w0 = warp(a0.x, a0.z), w1 = warp(a1.x, a1.z), l = Math.hypot(w1.x - w0.x, w1.z - w0.z), ux = (w1.x - w0.x) / l, uz = (w1.z - w0.z) / l;
  let u = 0;
  for (let k = 0; k < 4; k++) {
    const p = h.P(s + u, lat), q = warp(p.x, p.z), p2 = h.P(s + u + 0.5, lat), q2 = warp(p2.x, p2.z), e = (q.x - wa.x) * ux + (q.z - wa.z) * uz, d = ((q2.x - q.x) * ux + (q2.z - q.z) * uz) / 0.5;
    u -= e / d;
  }
  return u;
}
// 半邊 h 在 s 附近：畫面上垂直的線回到平面，橫向每往右 1 m，s 要多多少
export function perpK(h, s) {
  const A = h.P(s, 0), B = h.P(s, 3);
  return perpSlide(A.x, A.z, A.tx, A.tz, B.x, B.z) / 3;
}
// h.xs(lat, s)：進路口那一組橫跨道路的標線（停止線、機車停等區、斑馬線、指向線）中，在 s 的那條線到橫向 lat 的地方要往前後挪多少。
// 斜率照那條線自己的位置算（剪切量沿路會變，停止線跟斑馬線差十幾公尺就差 1～2 度），再往後退到最前面那一點還在原本的位置（斜過去的那一頭不會伸進路口）。
// 不給 s 就是斑馬線那條（h.xk 也是斑馬線的斜率）。車流停車點（stopS 給 lane）、停止線判定、行人、分隔島鼻端、左轉導引線、左彎待轉區都照這個
for (const h of HALVES) {
  const sRef = Math.max(0.5, h.sOut - XWALK - 1.5), half = h.type.half, far = -h.rev.type.half, cache = new Map();
  // warp 不是線性的（橫跨 10 幾公尺斜率會差 1 度多），每個橫向位置各自解：以路緣那端為準，挪到畫面上跟道路垂直
  const slide = (s, lat) => perpS(h, s, half, lat);
  const at = (s, lat) => { s = Math.max(0.5, Math.min(h.len - 0.5, Math.round(s * 4) / 4)); const key = s * 1e4 + Math.round(lat * 20); let v = cache.get(key); if (v === undefined) cache.set(key, v = slide(s, Math.round(lat * 20) / 20) - Math.max(0, slide(s, far))); return v; };
  h.xk = (slide(sRef, 0) - slide(sRef, -3)) / 3; h.xB = Math.max(0, slide(sRef, far));   // 斑馬線附近的斜率與往後退多少（行人用）
  h.xs = (lat, s = sRef) => at(s, lat);
}
// 從起點那個路口出來：那邊的斑馬線（h.rev 的 xs）在橫向 lat 比原本多伸進這個半邊幾公尺（≥ 0）；車道線、公車站要從這後面開始
for (const h of HALVES) h.xin = (lat) => h.from.xwalk ? -h.rev.xs(-lat) : 0;
// 左轉延伸車道：接近路口最後 EXT_LEN 公尺（前 15 公尺是分隔島漸縮），車道在分隔島讓出來的位置
// 分隔島全寬只有 4 m，左轉車道吃掉幾乎整個島（越過道路中心線到 lo），對向那側只留約 0.75 m 細島（2026-12-07 使用者選，台灣大路常見做法）
export const EXT_LO = -(TYPES.L.island - 0.8), EXT_LEN = 55, EXT_TAPER = 15, EXT_LANE = { off: (EXT_LO + TYPES.L.median) / 2, lo: EXT_LO, hi: TYPES.L.median };
for (const h of HALVES) {
  h.ext = null;
  if (h.leftRule !== 'ext') continue;
  const s1 = h.stopS(), s0 = Math.max(h.sIn + 8, s1 - EXT_LEN);
  if (s1 - s0 < 30) { h.leftRule = 'ded'; continue; }
  h.ext = { s0, s1: s0 + EXT_TAPER, stop: s1, lo: EXT_LANE.lo, off: EXT_LANE.off };   // s0 開始漸縮、s1 之後是完整的左轉車道
}
// 短路段兩個方向的延伸車道會重疊（分隔島只剩 0.5 公尺，彎道上大客車左前輪貼著分隔島）：從兩個停止線的中點切開，各用一半
// （斜向大道彎道那段 106 公尺，各約 30 公尺：漸縮 15 加完整 15，排得下一台大客車）。2026-12-07 使用者選加寬
for (const e of EDGES) {
  const [f, b] = e.halves;
  if (!f.ext || !b.ext || e.len - b.ext.s0 <= f.ext.s0) continue;
  const mid = (f.ext.stop + (e.len - b.ext.stop)) / 2;
  for (const [h, s0] of [[f, mid], [b, e.len - mid]]) {
    if (h.ext.stop - s0 < 28) { h.ext = null; h.leftRule = 'ded'; continue; }
    h.ext.s0 = Math.max(h.ext.s0, s0); h.ext.s1 = h.ext.s0 + EXT_TAPER;
  }
}
// 斜向大道彎道那段（中華路口與建國路口之間）用內側車道左轉，不另設延伸車道，避免海濱公園站出站後要跨三條線。
for (const h of HALVES) if (h.ext && h.from.kind === 'ext' && h.edge.name === '斜向大道') { h.ext = null; h.leftRule = 'ded'; }
// 從這個半邊開到路口後可以往哪些半邊走：不迴轉；連續分隔島（無號誌路口大道穿過）擋住穿越；銳角急彎（超過 115 度的右轉）不開放
for (const h of HALVES) {
  const n = h.to, cm = continuousMedian(n);
  h.exits = [];
  for (const a of n.arms) {
    if (a === h.armIn) continue;
    const out = a.out, turn = turnOf(h, out), ang = turnAngle(h, out);
    if (!n.rb) {
      // 建國路右轉重劃區一路約 124°。兩個方向都有足夠的轉角空間，其他急右彎照原限制。
      const sweptRight = h.edge.code === 'V5' && out.edge.code === 'R1';
      if (ang > 2.0 && !sweptRight) continue;
      if (cm) {
        const inL = h.type.name === 'L' && h.armIn.opp?.edge.type.name === 'L';
        if (turn === 'L' || (turn === 'S' && !inL)) continue;
      }
    }
    h.exits.push({ half: out, turn });
  }
}
// 五燈進口採後置保護左轉，只有確實有保護左轉的組別留箭頭時段。
for (const n of NODES) {
  if (!n.signal || n.groups !== 2) continue;
  const leftGroups = new Set();
  for (const { in: h, group } of n.arms) {
    const { slots } = signalFace(h);
    if (slots.length === 5 && !protectedLeft(h)) { h.leftRule = 'ded'; h.rightOnly = false; }
    if (protectedLeft(h) && slots.includes('L')) leftGroups.add(group);
  }
  if (leftGroups.size === 2) n.cls = 'p';
  else if (leftGroups.size === 1) n.cls = leftGroups.has(0) ? 'p0' : 'p1';
}
// 專用車道要每條車道都有路可走（丁字路口少一個方向時）：右轉專用不成立就改左轉專用，還不行就改共用
for (const h of HALVES) {
  if (h.leftRule !== 'exc') continue;
  const dead = () => h.type.lanes.some((_, l) => !h.exits.some((x) => laneAllows(h, l, x.turn)));
  if (h.rightOnly && dead()) h.rightOnly = false;
  if (dead()) h.leftRule = 'shr';
}
// 車道線接近路口最後多長畫雙白實線（禁止變換車道）：最多 18 公尺、不超過整段可畫車道線的三分之一（markings.js 畫線、world.js 擺站牌、city-lanes.js、tests/route-audit.js 共用）。
// 只有分方向的車道（左轉專用、右轉專用）才畫；共用車道、無號誌路口、圓環整段白虛線
// （2026-12-08 #11 追蹤項 13：全圖雙白線太多，只留有禁止換道必要的）
export function solidLen(h) {
  if (h.leftRule === 'shr') return 0;
  const s0 = h.sIn + (h.from.xwalk ? STOP_LINE : 0.8);
  return Math.min(18, Math.max(0, (h.stopS(false) - s0) / 3));
}
// 這個半邊的第 lane 條車道（由內往外，-1 是左轉延伸車道）能不能往 turn 方向走
export function laneAllows(h, lane, turn) {
  if (h.to.rb) return true;
  const n = h.type.n;
  if (h.leftRule === 'ext') return lane === -1 ? turn === 'L' : turn !== 'L' && (turn !== 'R' || lane === n - 1);
  // 有左轉專用道時，等左轉燈的車只排在內側，中間車道保持直行。
  if (h.leftRule === 'ded' || h.leftRule === 'exc' && !h.rightOnly) return lane === 0 ? turn === 'L' : turn !== 'L' && (turn !== 'R' || lane === n - 1);
  if (h.rightOnly) return lane === n - 1 ? turn === 'R' : turn !== 'R';
  return turn === 'S' || (turn === 'L' ? lane === 0 : lane === n - 1);
}
// 開往 turn 方向該走哪條車道
export const laneFor = (h, turn) => h.to.rb ? (turn === 'R' ? h.type.n - 1 : 0) : turn === 'L' ? (h.ext ? -1 : 0) : turn === 'R' ? h.type.n - 1 : (h.rightOnly ? 0 : h.leftRule === 'ded' || h.leftRule === 'exc' ? Math.min(1, h.type.n - 1) : -2);
// 車道中心離中線多遠（-1 = 左轉延伸車道）
export const laneCenter = (h, lane) => lane === -1 ? (h.ext?.off ?? EXT_LANE.off) : h.type.lanes[Math.max(0, Math.min(lane, h.type.n - 1))];
// 左轉內側邊界（路口導引線，道路平面點列）：從進口道路中心線（斑馬線外的路口邊緣）接到出口道路中心線（對面斑馬線前）。
// 保護左轉路口畫成路口導引虛線（drawn）；其他號誌路口不畫，只拿 inner 判切西瓜（左轉要行至路口中心處，道路交通安全規則第 102 條）
const guideCache = new Map();
function rawGuide(h) {
  const n = h.to, ex = h.exits.find((x) => x.turn === 'L');
  let g = null;
  // 斜交路口小角度的「左偏」（不到 60 度，例如 n41 西南進口往西）幾乎是直行，不畫左轉導引線（#11 追蹤項 08：跟別的線頭尾相接、橫過整個路口）
  if (n.signal && !n.rb && ex && h.type.n >= 2 && turnAngle(h, ex.half) < -1.05) {
    const out = ex.half, lane = h.ext ? -1 : 0;
    const inL = lane === -1 ? h.ext.lo : h.type.bounds[0], inR = lane === -1 ? h.type.bounds[0] : h.type.bounds[1];
    // 依分隔島分（2026-12-07 使用者）：路口有灌木寬分隔島的大道時，沿左轉車道左緣接到出口最內側車道左緣（車道線延長交點當控制點），
    // 四個進口的線在路口中間交叉；雙黃線或窄分隔島的路口，從道路中心線（分隔島端）接到出口中心線、控制點在路口中心，往中心凹圍成星形
    // （照設置規則圖例；相鄰兩條在分隔島端接成一點、不交叉）
    const star = !n.arms.some((a) => (a.out.type.island ?? 0) > 1);
    let inner;
    if (star) {
      const A = h.P(h.sOut - XWALK + 0.4 + h.xs(0), 0), B = out.P(out.sIn + XWALK - 0.4 - out.rev.xs(0), 0), N = 24;   // 斑馬線斜過去（h.xs）也接到它的前緣   // 兩端也接到斑馬線
      inner = [];
      for (let k = 0; k <= N; k++) { const t = k / N, u = 1 - t; inner.push([u * u * A.x + 2 * u * t * n.x + t * t * B.x, u * u * A.z + 2 * u * t * n.z + t * t * B.z]); }
    } else {
      // 窄分隔島（或雙黃線）的路臂：線頭從分隔島中間（道路中心線）出發、轉進這種路臂的線尾也接到分隔島中間，同一個島頭的兩條線接在同一點
      // （2026-12-08 使用者：窄分隔島前合成一條的改成合在分隔島中間，轉彎弧度跟著調）
      const narrow = (hh) => (hh.type.island ?? 0) <= 1, a0 = narrow(h) ? 0 : inL, b0 = narrow(out) ? 0 : out.type.bounds[0];
      // 兩端接到斑馬線靠路口那一緣（路口邊緣往內 XWALK，留 0.4 m 不壓到斑馬線；以前從路口邊緣畫起，跟斑馬線之間空 3 m，2026-12-08 使用者：要完全畫到底）
      const sA = h.sOut - XWALK + 0.4 + h.xs(a0), A = h.P(sA, a0);
      inner = [[A.x, A.z], ...junctionPath(h, a0, sA, out, b0, out.sIn + XWALK - 0.4 - out.rev.xs(-b0), 1)];
    }
    if (h.lwait) {
      // 從待轉區左側停止線端點接續，兩端切線分別順著待轉區與出口。
      const w = h.lwait, A = leftWaitEdge(w, true).at(-1);
      const b0 = (out.type.island ?? 0) <= 1 ? 0 : out.type.bounds[0];
      const B = out.P(out.sIn + XWALK - 0.4 - out.rev.xs(-b0), b0);
      const p = w.pts.at(-2), q = w.pts.at(-1), len = hyp(q[0] - p[0], q[1] - p[1]);
      const reach = hyp(B.x - A[0], B.z - A[1]) / 3;
      const C = [A[0] + (q[0] - p[0]) / len * reach, A[1] + (q[1] - p[1]) / len * reach];
      const D = [B.x - B.tx * reach, B.z - B.tz * reach];
      inner = Array.from({ length: 25 }, (_, i) => {
        const t = i / 24, u = 1 - t;
        const at = (a, c, d, b) => u ** 3 * a + 3 * u * u * t * c + 3 * u * t * t * d + t ** 3 * b;
        return [at(A[0], C[0], D[0], B.x), at(A[1], C[1], D[1], B.z)];
      });
    }
    // 待轉區在彎道上，導引線的左右參考點都要取前端，拿入口右緣會把合法左轉判成切入內側。
    const R0 = h.P(h.sOut, inR);
    const right = h.lwait ? leftWaitEdge(h.lwait, false).at(-1) : [R0.x, R0.z];
    g = { out, inner, outer: [right], star, drawn: protectedLeft(h) };   // outer 只留起點，guideSide 用來分左右
  }
  return g;
}
// 線段 ab 與 cd 的交點在 ab 上的比例（沒交到回傳 -1）
function segHit(a, b, c, d) {
  const rx = b[0] - a[0], rz = b[1] - a[1], sx = d[0] - c[0], sz = d[1] - c[1], den = rx * sz - rz * sx;
  if (Math.abs(den) < 1e-9) return -1;
  const t = ((c[0] - a[0]) * sz - (c[1] - a[1]) * sx) / den, u = ((c[0] - a[0]) * rz - (c[1] - a[1]) * rx) / den;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? t : -1;
}
// 2026-12-08 #11 追蹤項 08：灌木寬分隔島與窄分隔島／雙黃線混合的路口，窄島那邊進口的導引線會跟別的進口的線打叉（離路口中心 4～7 m 交纏）。
// 寬島的線維持完整（四條在路口中間交叉是使用者要的樣子）；沒有灌木分隔島的進口，導引線畫到碰到第一條同時相（對向）導引線前 1 m 為止，剩不到 3 m 就不畫；不同時相的交叉照樣畫到底。
// 切西瓜判定用同一條（截短的）線：線畫到哪裡就判到哪裡（不畫的跟其他沒畫線的號誌路口一樣，用完整路徑判）
export function leftGuide(h) {
  if (guideCache.has(h)) return guideCache.get(h);
  let g = rawGuide(h);
  if (g && g.drawn && !g.star && (h.armIn.edge.type.island ?? 0) <= 1) {
    // 只看同一時相（對向、一起左轉）的線：不同時相的左轉軌跡本來就會交叉，實際標線畫到底（2026-12-08 使用者：實際上要畫到底；追蹤項 08「時相分離的真實軌跡可交叉」）
    const others = h.to.arms.filter((a) => a.in && a.in !== h && a.group === h.armIn.group).map((a) => rawGuide(a.in)).filter((o) => o?.drawn);
    const L = g.inner;
    let cut = null, run = 0;
    for (let i = 0; i + 1 < L.length && !cut; i++) {
      const seg = Math.hypot(L[i + 1][0] - L[i][0], L[i + 1][1] - L[i][1]);
      let t = 2;
      for (const o of others) for (let k = 0; k + 1 < o.inner.length; k++) { const u = segHit(L[i], L[i + 1], o.inner[k], o.inner[k + 1]); if (u >= 0 && u < t) t = u; }
      if (t <= 1) cut = run + seg * t;
      run += seg;
    }
    if (cut !== null) {
      const keep = cut - 1, pts = [L[0]];
      let acc = 0;
      for (let i = 0; i + 1 < L.length && acc < keep; i++) {
        const seg = Math.hypot(L[i + 1][0] - L[i][0], L[i + 1][1] - L[i][1]);
        if (acc + seg >= keep) { const t = (keep - acc) / seg; pts.push([L[i][0] + (L[i + 1][0] - L[i][0]) * t, L[i][1] + (L[i + 1][1] - L[i][1]) * t]); }
        else pts.push(L[i + 1]);
        acc += seg;
      }
      g = keep < 3 ? { ...g, drawn: false } : { ...g, inner: pts };   // 太短不畫：判定照沒畫線的路口（完整路徑）
    }
  }
  // 2026-12-08 使用者：不要有岔出去的線。窄分隔島（或雙黃線）的路臂，別的進口的導引線轉完時尾端會貼著這個路臂進口導引線的起點、
  // 小角度並排一段再分開（看起來像 Y 字岔線）。線的後半段跟別條線靠到 1.5 m 內、而且夾角小於 35 度，就再往前畫到跟那條線最靠近（接上）的地方為止，
  // 島頭並排那段只留那條路臂自己的線、兩條在那裡合成一條（2026-12-08 使用者選；以前停在 1.5 m 處再退 1 m，線尾少畫約 9 m）。剩不到 3 m 不畫。
  // 寬分隔島四條線在路口中間大角度交叉（使用者要的）不受影響
  if (g && g.drawn && !g.star) {
    const L = g.inner, cum = [0], end = L.at(-1);
    const others = h.to.arms.filter((a) => a.in && a.in !== h).map((a) => rawGuide(a.in)).filter((o) => o?.drawn).map((o) => o.inner).filter((O) => Math.hypot(O[0][0] - end[0], O[0][1] - end[1]) > 0.5);   // 線尾跟那條線的線頭接在同一點（窄分隔島中間）是刻意的，不算岔線
    for (let i = 1; i < L.length; i++) cum.push(cum[i - 1] + Math.hypot(L[i][0] - L[i - 1][0], L[i][1] - L[i - 1][1]));
    let cut = null;
    for (let i = 0; i + 1 < L.length && cut === null; i++) {
      if (cum[i] < cum.at(-1) / 2) continue;
      const dx = L[i + 1][0] - L[i][0], dz = L[i + 1][1] - L[i][1], dl = Math.hypot(dx, dz) || 1;
      for (const O of others) for (let k = 0; k + 1 < O.length && cut === null; k++) {
        const ox = O[k + 1][0] - O[k][0], oz = O[k + 1][1] - O[k][1], ol = Math.hypot(ox, oz) || 1;
        if (Math.abs(dx * ox + dz * oz) / dl / ol < 0.82) continue;   // 夾角 35 度以上：交叉，不是並排
        const px = L[i][0] - O[k][0], pz = L[i][1] - O[k][1], t = Math.max(0, Math.min(1, (px * ox + pz * oz) / (ol * ol)));
        if (Math.hypot(px - ox * t, pz - oz * t) < 1.5) {
          // 從這裡往前找離 O 最近的點（距離不再變小、或已經貼到 0.25 m 內）
          const dO = (p) => { let d = 1e9; for (let m = 0; m + 1 < O.length; m++) { const ax = O[m + 1][0] - O[m][0], az = O[m + 1][1] - O[m][1], al = ax * ax + az * az || 1, qx = p[0] - O[m][0], qz = p[1] - O[m][1], u = Math.max(0, Math.min(1, (qx * ax + qz * az) / al)); d = Math.min(d, Math.hypot(qx - ax * u, qz - az * u)); } return d; };
          let j = i, dj = dO(L[i]);
          while (j + 1 < L.length && dj > 0.25) { const dn = dO(L[j + 1]); if (dn > dj) break; j++; dj = dn; }
          cut = cum[j];
        }
      }
    }
    if (cut !== null) {
      const keep = cut, pts = [L[0]];
      for (let i = 0; i + 1 < L.length && cum[i] < keep; i++) {
        if (cum[i + 1] >= keep) { const t = (keep - cum[i]) / (cum[i + 1] - cum[i]); pts.push([L[i][0] + (L[i + 1][0] - L[i][0]) * t, L[i][1] + (L[i + 1][1] - L[i][1]) * t]); }
        else pts.push(L[i + 1]);
      }
      g = keep < 3 ? { ...g, drawn: false } : { ...g, inner: pts };
    }
  }
  guideCache.set(h, g);
  return g;
}
// 切西瓜：點 p 在左轉內側邊界 g.inner 的哪一邊、多遠（右正左負）；投影落在線段範圍外（還沒進路口或已經轉完）不算，太遠（直行、右轉）也不算
export function guideSide(g, p) {
  const L = g.inner, [ax, az] = L[0], [bx, bz] = g.outer[0], rx = bx - ax, rz = bz - az;
  let best = Infinity, side = 0;
  for (let i = 0; i + 1 < L.length; i++) {
    const [x0, z0] = L[i], [x1, z1] = L[i + 1], dx = x1 - x0, dz = z1 - z0, l2 = dx * dx + dz * dz;
    const t = ((p.x - x0) * dx + (p.z - z0) * dz) / l2;
    if (t < 0 || t > 1) continue;
    const c = (dx * (p.z - z0) - dz * (p.x - x0)) / Math.sqrt(l2), d = Math.abs(c);
    if (d < best) { best = d; side = c; }
  }
  if (best > 8) return 0;
  return Math.sign((L[1][0] - ax) * rz - (L[1][1] - az) * rx) * side;
}

// ───────── 分隔島（大道）─────────
// 每條大道路段一塊或兩塊（總站出入口斷開）：沿線的左右寬度（以路段 a → b 方向的右側為正）。路口前斷開（有號誌在斑馬線外側，無號誌留 2 公尺），
// 無號誌路口兩邊都是大道時連續通過（不能穿越、左轉，只能右進右出）
export const ISLANDS = [];
for (const e of EDGES) {
  if (e.type.name !== 'L') continue;
  const xBack = (arm) => { const w = e.type.island ?? 2; return -Math.min(arm.in.xs(-w), arm.in.xs(w)); };   // 斑馬線在分隔島那一段往後退多少（h.xs）
  const endGap = (n, arm) => n.rb ? arm.edgeT + XWALK + 3.5 + xBack(arm) :   // 圓環入口也有號誌與斑馬線，分隔島停在斑馬線外（以前伸進斑馬線）
     continuousMedian(n) && arm.opp?.edge.type.name === 'L' ? 0 : arm.edgeT + (n.xwalk ? XWALK + 3.5 + xBack(arm) : 2);
  const a0 = endGap(e.a, e.halves[0].armOut), b0 = e.len - endGap(e.b, e.halves[0].armIn);
  // 北環大道東端路面在 GATE 改由山路鋪設，分隔島仍沿直線延伸到髮夾彎前。
  const spans = [[a0, e.code === 'H1' && e.b.x === GATE ? 779-e.a.x : b0]];
  if (e.code === 'H1' && e.a.x < 1) {   // 總站出入口
    const [x0, x1] = DEPOT.island; spans.splice(0, 1, [a0, x0 - e.a.x], [x1 - e.a.x, b0]);
  }
  const fwd = e.halves[0], back = e.halves[1];
  for (const [s0, s1] of spans) {
    if (s1 - s0 < 3) continue;
    // 右緣（a → b 方向右側）：往 b 的車有延伸車道時縮到 0.25；左緣：往 a 的車有延伸車道時縮
    // 延伸車道旁的細島：路緣在車道內緣再往中線 0.05（離中線 0.25）。彎路上對向那側沒有延伸車道的地方，路緣再往對向讓 0.5（越過中線 0.25），
    // 大客車在彎道上前後輪軌跡不同，3.2 公尺寬的車道左前輪會貼著分隔島（2026-12-07 使用者選加寬；車道線位置不變，只是分隔島讓出來）
    const curved = e.line.pts.length > 2;
    const thin = (x, oppEnd, t) => { if (!curved) return x.lo - 0.05; const k = Math.max(0, Math.min(1, (t - oppEnd) / 8)); return x.lo - 0.05 - 0.5 * k; };
    const backEnd = back.ext ? e.len - back.ext.s0 : -1e9, fwdEnd = fwd.ext ? e.len - fwd.ext.s0 : -1e9;   // 對向延伸車道（含漸縮）在這個方向的座標裡延伸到哪
    const W = e.type.island;
    const right = (s) => { const x = fwd.ext; if (!x || s < x.s0) return W; const n = thin(x, backEnd, s); return s > x.s1 ? n : W - (W - n) * (s - x.s0) / EXT_TAPER; };
    const left = (s) => { const x = back.ext; const sb = e.len - s; if (!x || sb < x.s0) return W; const n = thin(x, fwdEnd, sb); return sb > x.s1 ? n : W - (W - n) * (sb - x.s0) / EXT_TAPER; };
    const ss = new Set([s0, s1]);
    for (let s = Math.ceil(s0 / 4) * 4; s < s1; s += 4) ss.add(s);
    for (const x of [fwd.ext, back.ext]) if (x) for (const v of x === fwd.ext ? [x.s0, x.s1] : [e.len - x.s0, e.len - x.s1]) if (v > s0 && v < s1) ss.add(v);
    // 鼻端是半圓（2026-12-07 使用者：照片的窄分隔島與植栽分隔島兩端都是圓弧狀）：半徑等於鼻端那裡的島半寬，尖端仍在 s0／s1；路段端點（連續通過）維持平的
    const nose0 = !(s0 === 0), nose1 = !(s1 === e.len);
    const capLen = (sEnd, dir) => { let a = (right(sEnd) + left(sEnd)) / 2; a = (right(sEnd - dir * a) + left(sEnd - dir * a)) / 2; return Math.min(a, (s1 - s0) / 2); };
    const a0 = nose0 ? capLen(s0, -1) : 0, a1 = nose1 ? capLen(s1, 1) : 0, sa = s0 + a0, sb = s1 - a1;
    const list = [...new Set([sa, sb, ...[...ss].filter((v) => v > sa && v < sb)])].sort((p, q) => p - q);
    const cap = (sc, dir, from) => {   // 圓心在 sc，dir = +1 往 s1 那端凸出；from = 1 從右緣轉到左緣
      const c = (right(sc) - left(sc)) / 2, w = (right(sc) + left(sc)) / 2, len = dir > 0 ? a1 : a0, o = [];
      for (let k = 1; k < 12; k++) { const th = Math.PI * k / 12, lat = c + w * Math.cos(from > 0 ? th : Math.PI - th), p = e.line.at(sc + dir * len * Math.sin(th), lat); o.push([p.x, p.z]); }
      return o;
    };
    const L = list.map((s) => e.line.at(s, right(s))), R = list.map((s) => e.line.at(s, -left(s)));
    const poly = [...L.map((p) => [p.x, p.z]), ...(nose1 ? cap(sb, 1, 1) : []), ...R.reverse().map((p) => [p.x, p.z]), ...(nose0 ? cap(sa, -1, -1) : [])];
    ISLANDS.push({ edge: e, s0, s1, right, left, poly, nose0, nose1 });
  }
}

// ───────── 街廓 ─────────
// 每個半邊的右手邊是一塊街廓：沿右側路緣走到路口，接上街角，再轉到下一條路臂（角度較小的那條）往外走。外圍那一圈方向相反（面積為負）就是城市外框
export const BLOCKS = [];
export let OUTLINE = null;
{
  const seen = new Set();
  for (const start of HALVES) {
    if (seen.has(start)) continue;
    const cycle = [];
    let h = start;
    for (let guard = 0; guard < 400 && !seen.has(h); guard++) {
      seen.add(h); cycle.push(h);
      const n = h.to, k = h.armIn.k, m = n.arms.length;
      h = n.arms[(k - 1 + m) % m].out;
    }
    const pts = [];
    for (const h of cycle) {
      const c = h.armIn.cornerPrev, half = h.type.half;
      // 沿路緣（只彎的路需要中間點）
      const e = h.edge;
      if (e.line.pts.length > 2) {   // 彎路：只取兩端街角切點之間的路緣
        const c0 = h.armOut.cornerNext, s0 = (c0.tTA ?? c0.tA ?? 0) + 0.5, s1 = h.len - (c.tTB ?? c.tB ?? 0) - 0.5;
        for (let s = Math.ceil(s0 / 4) * 4; s < s1; s += 4) { const p = h.P(s, half); pts.push([p.x, p.z]); }
      }
      for (const p of c.pts) pts.push(p);
    }
    let area = 0;
    for (let i = 0; i < pts.length; i++) { const p = pts[i], q = pts[(i + 1) % pts.length]; area += p[0] * q[1] - q[0] * p[1]; }
    const block = { pts, area: area / 2, halves: cycle };
    if (block.area >= 0) BLOCKS.push(block);
    else if (!OUTLINE || block.area < OUTLINE.area) OUTLINE = block;   // 其他面積為負的是被路面蓋滿的小三角形（例如南興大道、建國路、重劃區二路圍起來那塊），整塊都是路面
  }
}
// 點在多邊形內（射線法，零配置）
export function inPoly(x, z, pts) {
  let inside = false;
  const n = pts.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const pi = pts[i], pj = pts[j], xi = pi[0], zi = pi[1], xj = pj[0], zj = pj[1];
    if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}
for (const b of BLOCKS) { const xs = b.pts.map((p) => p[0]), zs = b.pts.map((p) => p[1]); b.box = [Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs)]; b.cx = (b.box[0] + b.box[2]) / 2; b.cz = (b.box[1] + b.box[3]) / 2; }
export const blockAt = (x, z) => BLOCKS.find((b) => x > b.box[0] && x < b.box[2] && z > b.box[1] && z < b.box[3] && inPoly(x, z, b.pts));

// ───────── 離路面多遠 ─────────
// 不是路面的地方：街廓、分隔島、圓環中心島、城市外面。點在裡面回傳正的深度，在路面上回傳負的（離最近路緣多遠，最多 -12）
const RB_SOLID_R = RB.island - RB.apron, RB_SOLID_R2 = RB_SOLID_R * RB_SOLID_R;   // 護坡不算路緣，改用 O(1) 圓心距離判定
const SOLIDS = [...BLOCKS.map((b) => ({ pts: b.pts, box: b.box })), ...ISLANDS.map((i) => ({ pts: i.poly, island: true }))];
for (const s of SOLIDS) if (!s.box) { const xs = s.pts.map((p) => p[0]), zs = s.pts.map((p) => p[1]); s.box = [Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs)]; }
// 城市安全內框：在內框裡保證位於 OUTLINE 內部，跳過 250 頂點多邊形射線法
const SAFE_BOX = [20, 20, 580, 540];
const inOutlineFast = (x, z) => (x > SAFE_BOX[0] && x < SAFE_BOX[2] && z > SAFE_BOX[1] && z < SAFE_BOX[3]) || inPoly(x, z, OUTLINE.pts);
// SOLIDS 32 m 空間分桶：isSolid / solidKind 僅查當地 1～3 個多邊形
const SOLID_CELL = 32, solidBuckets = new Map();
const ck = (i, j) => i * 4096 + j;
for (const s of SOLIDS) {
  for (let ix = Math.floor(s.box[0] / SOLID_CELL); ix <= Math.floor(s.box[2] / SOLID_CELL); ix++)
    for (let iz = Math.floor(s.box[1] / SOLID_CELL); iz <= Math.floor(s.box[3] / SOLID_CELL); iz++) {
      const k = ck(ix, iz); let b = solidBuckets.get(k); if (!b) solidBuckets.set(k, b = []); b.push(s);
    }
}
const CURB_CELL = 8, curbBuckets = new Map();
const curbSegs = [];
for (const poly of [...SOLIDS.map((s) => s.pts), OUTLINE.pts]) for (let i = 0; i < poly.length; i++) {
  const p = poly[i], q = poly[(i + 1) % poly.length];
  const seg = [p[0], p[1], q[0], q[1]]; curbSegs.push(seg);
  for (let x = Math.floor((Math.min(p[0], q[0]) - 1) / CURB_CELL); x <= Math.floor((Math.max(p[0], q[0]) + 1) / CURB_CELL); x++)
    for (let z = Math.floor((Math.min(p[1], q[1]) - 1) / CURB_CELL); z <= Math.floor((Math.max(p[1], q[1]) + 1) / CURB_CELL); z++) {
      const key = ck(x, z); let b = curbBuckets.get(key); if (!b) curbBuckets.set(key, b = []); b.push(seg);
    }
}
export function isSolid(x, z) {
  if (inHill(x, z)) return hillDistance(x, z) > 0;
  const rdx = x - RB.x, rdz = z - RB.z;
  if (rdx * rdx + rdz * rdz < RB_SOLID_R2) return true;
  if (!inOutlineFast(x, z)) return true;
  const b = solidBuckets.get(ck(Math.floor(x / SOLID_CELL), Math.floor(z / SOLID_CELL)));
  if (!b) return false;
  for (let i = 0; i < b.length; i++) {
    const s = b[i];
    if (x > s.box[0] && x < s.box[2] && z > s.box[1] && z < s.box[3] && inPoly(x, z, s.pts)) return true;
  }
  return false;
}
// 這個點在哪一種實體上（輪子壓上去時寫訊息用）：'island' 分隔島、'rb' 圓環中心島、null 其他（人行道、街廓、城外）
export function solidKind(x, z) {
  const rdx = x - RB.x, rdz = z - RB.z;
  if (rdx * rdx + rdz * rdz < RB_SOLID_R2) return 'rb';
  const b = solidBuckets.get(ck(Math.floor(x / SOLID_CELL), Math.floor(z / SOLID_CELL)));
  if (!b) return null;
  for (let i = 0; i < b.length; i++) {
    const s = b[i];
    if (x > s.box[0] && x < s.box[2] && z > s.box[1] && z < s.box[3] && inPoly(x, z, s.pts)) { if (s.island) return 'island'; }
  }
  return null;
}
export function offRoad(x, z) {
  if (inHill(x, z)) return hillDistance(x, z);
  if (x > GATE - 12 && x < GATE && Math.abs(z - 100) < 17) return Math.max(Math.abs(z - 100) - TYPES.L.half, 2 - Math.abs(z - 100));
  let best = 144;
  const ci = Math.floor(x / CURB_CELL), cj = Math.floor(z / CURB_CELL);
  for (let i = ci - 1; i <= ci + 1; i++) for (let j = cj - 1; j <= cj + 1; j++) {
    const b = curbBuckets.get(ck(i, j)); if (!b) continue;
    for (let k = 0; k < b.length; k++) {
      const s = b[k], d2 = projSegD2(x, z, s[0], s[1], s[2], s[3]);
      if (d2 < best) best = d2;
    }
  }
  const rbd = Math.abs(Math.hypot(x - RB.x, z - RB.z) - RB_SOLID_R);
  const d = Math.min(Math.sqrt(best), rbd);
  return isSolid(x, z) ? d : -d;
}
export const onRoad = (x, z, tol = 0) => offRoad(x, z) <= tol;

// ───────── 查詢 ─────────
const LANE_CELL = 16, laneBuckets = new Map();
for (const e of EDGES) {
  const p = e.line.pts;
  for (let k = 0; k + 1 < p.length; k++) {
    const r = e.type.half + 4;
    for (let x = Math.floor((Math.min(p[k][0], p[k + 1][0]) - r) / LANE_CELL); x <= Math.floor((Math.max(p[k][0], p[k + 1][0]) + r) / LANE_CELL); x++)
      for (let z = Math.floor((Math.min(p[k][1], p[k + 1][1]) - r) / LANE_CELL); z <= Math.floor((Math.max(p[k][1], p[k + 1][1]) + r) / LANE_CELL); z++) {
        const key = ck(x, z); let b = laneBuckets.get(key); if (!b) laneBuckets.set(key, b = []); if (!b.includes(e)) b.push(e);
      }
  }
}
const qtmp = { s: 0, lat: 0, d2: 0, k: 0 }, ltmp = { x: 0, z: 0, tx: 0, tz: 0 };
// 點 (x, z) 朝 h 行駛時在哪個半邊上：回傳 { half, s, lat }（lat 是離中線往右多遠）或 null。路口裡面可能落在好幾條路上，取離中線最近的
export function locate(x, z, h, out = {}) {
  if (inHill(x, z)) {
    // 地標前兩路平行，民權路外車道可能離山路中線更近，依實體路緣分流。
    if (x<=780 && z<=113.15) {
      const east=Math.sin(h)>=0;
      out.half=hillRoad.halves[east ? 0 : 1];
      out.s=east ? x-GATE : hillRoad.len-(x-GATE);
      out.lat=(z-100)*(east ? 1 : -1);
      return out;
    }
    const q = hillRoad.line.project(x, z, -1, qtmp), p = hillRoad.line.at(q.s, 0, ltmp);
    const dir = p.tx * Math.sin(h) + p.tz * Math.cos(h) >= 0 ? 1 : -1;
    out.half = hillRoad.halves[dir > 0 ? 0 : 1]; out.s = dir > 0 ? q.s : hillRoad.len - q.s; out.lat = q.lat * dir;
    return out;
  }
  const b = laneBuckets.get(ck(Math.floor(x / LANE_CELL), Math.floor(z / LANE_CELL)));
  if (!b) return null;
  let best = Infinity, bestE = null, bestS = 0, bestLat = 0, bestDot = 0;
  const fx = Math.sin(h), fz = Math.cos(h);
  for (let i = 0; i < b.length; i++) {
    const e = b[i];
    e.line.project(x, z, -1, qtmp);
    if (qtmp.s < -2 || qtmp.s > e.len + 2 || Math.abs(qtmp.lat) > e.type.half + 1.5) continue;
    const p = e.line.at(qtmp.s, 0, ltmp), dot = p.tx * fx + p.tz * fz;
    const score = Math.abs(qtmp.lat) - Math.abs(dot) * 0.5;
    if (score < best) { best = score; bestE = e; bestS = qtmp.s; bestLat = qtmp.lat; bestDot = dot; }
  }
  if (!bestE) return null;
  const fwd = bestDot >= 0, half = bestE.halves[fwd ? 0 : 1];
  out.half = half; out.s = fwd ? bestS : bestE.len - bestS; out.lat = fwd ? bestLat : -bestLat;
  return out;
}
// 離 (x, z) 最近的路口，以及點是不是在路口範圍內（離中心不到路口半徑加 extra）
export function nodeNear(x, z, extra = 0) {
  let best = null, bd = extra;
  // 比離路口邊緣（radius）多遠，不是離中心：圓環半徑 40 幾公尺，車頭已經進環了，上游小路口的中心反而比較近（2026-12-08 #11 追蹤項 05：圓環未禮讓判不到）
  for (let i = 0; i < NODES.length; i++) {
    const n = NODES[i], lim = n.radius + bd;
    const dx = n.x - x, dz = n.z - z;
    if (dx > lim || dx < -lim || dz > lim || dz < -lim) continue;
    const d = Math.sqrt(dx * dx + dz * dz) - n.radius;
    if (d < bd) { bd = d; best = n; }
  }
  return best;
}
export const nodeAtXZ = (x, z) => NODES.reduce((b, n) => (hyp(n.x - x, n.z - z) < hyp(b.x - x, b.z - z) ? n : b));

// ───────── 路線 ─────────
function shortestPath(starts, accept) {
  // Dijkstra（狀態 = 半邊）
  const dist = new Map(), back = new Map(), q = [];
  for (const h of starts) {
    dist.set(h, h.len); q.push(h);
  }
  let goal = null;
  while (q.length) {
    q.sort((p, r) => dist.get(p) - dist.get(r));
    const h = q.shift();
    if (accept(h)) { goal = h; break; }
    for (const { half } of h.exits) {
      const d = dist.get(h) + half.len;
      if (d < (dist.get(half) ?? Infinity)) { dist.set(half, d); back.set(half, h); q.push(half); }
    }
  }
  if (!goal) return null;
  const seg = [];
  for (let h = goal; h; h = back.get(h)) seg.unshift(h);
  return seg;
}

// 從合法出口起算，錯過站牌時即使在同一條路也要繞回正確方向。
export function detour(start, goal) {
  const path = shortestPath(start.exits.map((x) => x.half), (h) => h === goal);
  return path && [start, ...path];
}

// via：依序經過的路口（座標，取最近的路口）。兩個路口之間走最短的合法路徑。回傳依序的半邊
export function routeHalves(via) {
  const nodes = via.map(([x, z]) => x === summit.x && z === summit.z ? summit : nodeAtXZ(x, z)), out = [];
  for (let k = 0; k + 1 < nodes.length; k++) {
    const from = nodes[k], to = nodes[k + 1], prev = out.at(-1) ?? null;
    const starts = from.arms.map((a) => a.out).filter((h) => !prev || prev.exits.some((x) => x.half === h));
    const seg = shortestPath(starts, (h) => h.to === to);
    if (!seg) throw Error(`路線找不到路：${from.x},${from.z} → ${to.x},${to.z}`);
    out.push(...seg);
  }
  return out;
}
// 圓環：開進來的路臂到出去的路臂，逆時針（角度遞減）經過第幾個出口
export function rbExitNo(hin, hout) {
  const n = hin.to, m = n.arms.length;
  for (let k = 1; k < m; k++) if (n.arms[(hin.armIn.k - k + m) % m] === hout.armOut) return k;
  return 0;
}
// 穿過路口的行車軌跡（道路平面座標點列）：從進口車道 offIn 的 sFrom，到出口車道 offOut 的 sTo
export function junctionPath(hin, offIn, sFrom, hout, offOut, sTo, step = 2.5, ringBend = 0.3) {
  if (hin.to.kind === 'hill') return turnAround.slice();
  let A = hin.P(sFrom, offIn), B = hout.P(sTo, offOut);
  const pts = [], n = hin.to;
  if (n.rb) {
    // 先沿進口車道直走到路口邊緣再切進環道（太早切，大客車右前輪會擦到進口街角的圓弧）
    const sE = Math.max(sFrom, hin.sOut - 1);
    for (let s = sFrom + step; s < sE; s += step) { const P = hin.P(s, offIn); pts.push([P.x, P.z]); }
    A = hin.P(sE, offIn);
    const sX = Math.max(sTo, hout.sIn + 1); B = hout.P(sX, offOut);
    // 進環：接到環道車道（內側或外側），逆時針繞到出口，再接出口車道
    const exitNo = rbExitNo(hin, hout), r0 = exitNo <= 1 ? RB.lanes[1] : RB.lanes[0];
    // 先算實際逆時針弧長，再分配進出彎。相鄰出口不足兩個 0.3 rad 時也不會多繞一圈。
    const start = Math.atan2(A.z - n.z, A.x - n.x), end = Math.atan2(B.z - n.z, B.x - n.x);
    const sweep = (start - end + TAU) % TAU, bend = Math.min(ringBend, sweep * 0.45);
    const aIn = start - bend, aOut = start - sweep + bend;
    const quad = (P, Q, R) => { for (let t = 0.1; t < 1; t += 0.1) pts.push([(1 - t) ** 2 * P[0] + 2 * (1 - t) * t * Q[0] + t * t * R[0], (1 - t) ** 2 * P[1] + 2 * (1 - t) * t * Q[1] + t * t * R[1]]); };
    const ring = (a, r) => [n.x + Math.cos(a) * r, n.z + Math.sin(a) * r];
    const E0 = ring(aIn, r0);
    quad([A.x, A.z], [A.x + A.tx * 8, A.z + A.tz * 8], E0);
    const span = aIn - aOut, steps = Math.max(2, Math.ceil(span * r0 / step));
    for (let s = 0; s <= steps; s++) {
      const t = s / steps, a = aIn - span * t;
      const r = r0 === RB.lanes[1] ? r0 : t > 0.75 ? r0 + (RB.lanes[1] - r0) * (t - 0.75) / 0.25 : r0;   // 內側車道最後一段切到外側再出環
      pts.push(ring(a, r));
    }
    const X0 = ring(aOut, RB.lanes[1]);
    quad(X0, [B.x - B.tx * 8, B.z - B.tz * 8], [B.x, B.z]);
    pts.push([B.x, B.z]);
    for (let s = sX + step; s < sTo; s += step) { const P = hout.P(s, offOut); pts.push([P.x, P.z]); }
    if (sTo > sX) { const P = hout.P(sTo, offOut); pts.push([P.x, P.z]); }
    return pts;
  }
  // 一般路口：兩條車道線延長的交點當控制點，二次曲線接起來；直行（交點太遠）直接連
  const den = A.tx * B.tz - A.tz * B.tx;
  let C = null;
  if (Math.abs(den) > 0.15) {
    const t = ((B.x - A.x) * B.tz - (B.z - A.z) * B.tx) / den;
    const u = ((B.x - A.x) * A.tz - (B.z - A.z) * A.tx) / den;
    if (t > 0 && u < 0) C = [A.x + A.tx * t, A.z + A.tz * t];
  }
  const L = hyp(B.x - A.x, B.z - A.z), steps = Math.max(2, Math.ceil(L / step));
  for (let s = 1; s <= steps; s++) {
    const t = s / steps;
    if (C) pts.push([(1 - t) ** 2 * A.x + 2 * (1 - t) * t * C[0] + t * t * B.x, (1 - t) ** 2 * A.z + 2 * (1 - t) * t * C[1] + t * t * B.z]);
    else pts.push([A.x + (B.x - A.x) * t, A.z + (B.z - A.z) * t]);
  }
  return pts;
}

export const ROAD_NAMES = { ...Object.fromEntries(ROADS.map(([code, , , name]) => [code, name])), ZQ: '自強路' };
export const findHalf = (code, fromXZ, toXZ) => {
  const a = nodeAtXZ(...fromXZ), b = nodeAtXZ(...toXZ);
  return HALVES.find((h) => h.edge.code === code && h.from === a && h.to === b) ?? null;
};

// ───────── 路緣與路口附近的小地方 ─────────
// 右側路緣離中線多遠（沿半邊 s 公尺處）：路段中間是 type.half，靠近兩端的路口照街角圓弧往外退
function curbProfile(h) {
  let c = curbCache.get(h);
  if (c) return c;
  const q = {}, prof = (pts) => pts.map(([x, z]) => { h.project(x, z, -1, q); return [q.s, q.lat]; });
  const start = prof(h.armOut.cornerNext.pts).filter((p) => p[1] > 0).sort((a, b) => a[0] - b[0]);
  const end = prof(h.armIn.cornerPrev.pts).filter((p) => p[1] > 0).sort((a, b) => a[0] - b[0]);
  curbCache.set(h, c = { start, end });
  return c;
}
function lerpProf(list, s) {
  if (s <= list[0][0]) return list[0][1];
  for (let k = 1; k < list.length; k++) if (s <= list[k][0]) { const a = list[k - 1], b = list[k], t = (s - a[0]) / (b[0] - a[0] || 1); return a[1] + (b[1] - a[1]) * t; }
  return list.at(-1)[1];
}
export function curbLat(h, s) {
  const { start, end } = curbProfile(h), half = h.type.half;
  let lat = half;
  if (start.length > 1 && s < start.at(-1)[0]) lat = Math.max(lat, lerpProf(start, s));
  if (end.length > 1 && s > end[0][0]) lat = Math.max(lat, lerpProf(end, s));
  return lat;
}
// 待轉車停在路口期間，同一時相組內的車仍會通過（含下一個後置左轉燈）。
// 用每條合法車道的路口軌跡掃過 12 m 大客車的占位，彎道多留車身擺動的餘裕。
const turnBoxSweeps = new Map();
export function turnBoxCorners(b) {
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, c]) => [
    b.x + b.d.x * a * b.hl + b.r.x * c * b.hw,
    b.z + b.d.z * a * b.hl + b.r.z * c * b.hw,
  ]);
}
export function turnBoxConflicts(h, box) {
  const key = h.to.id + ':' + h.armIn.group;
  let sweeps = turnBoxSweeps.get(key);
  if (!sweeps) {
    sweeps = [];
    for (const a of h.to.arms.filter((arm) => arm.group === h.armIn.group)) {
      const from = a.in;
      for (const { half: to, turn } of from.exits) {
        for (let lane = from.ext ? -1 : 0; lane < from.type.n; lane++) {
          if (!laneAllows(from, lane, turn)) continue;
          const dest = turn === 'L' ? 0 : turn === 'R' ? to.type.n - 1 : lane;
          const off = laneCenter(from, lane), start = from.sOut - 7, first = from.P(start, off);
          const path = [[first.x, first.z], ...junctionPath(from, off, start, to, laneCenter(to, dest), to.sIn + 9, 1)];
          for (let i = 1; i + 1 < path.length; i++) {
            const [x, z] = path[i], p = path[i - 1], q = path[i + 1];
            const dx = q[0] - p[0], dz = q[1] - p[1], length = hyp(dx, dz);
            if (length < 0.001) continue;
            const d = { x: dx / length, z: dz / length }, r = { x: -d.z, z: d.x };
            const shape = { x, z, d, r, hl: 6.35, hw: turn === 'S' ? 1.4 : 1.85 };
            sweeps.push({ shape, corners: turnBoxCorners(shape) });
          }
        }
      }
    }
    turnBoxSweeps.set(key, sweeps);
  }
  const corners = turnBoxCorners(box);
  return sweeps.some(({ shape, corners: swept }) => hyp(shape.x - box.x, shape.z - box.z) < 13 && convexOverlap(corners, swept, 0.15));
}
// 機車待轉區（有號誌、進來的路與右邊交叉的路都至少兩線）：中心點、行車方向 d、右方 r、半長 hl（沿 d，橫跨交叉道路的車道）、半寬 hw（沿 r）。
// 設置規則第 191 條沒有規定大小，只規定前緣不超出橫交道路路面邊緣、後緣離行人穿越道至少 0.5 m。照這個把空間用滿（2026-12-07 使用者：兩線道的待轉區太小，照實際畫）：
// 橫跨交叉道路所有進路口的車道（離雙黃線／分隔島、路邊各留 0.3 m；兩線 6.4 m、三線 9.9 m，待轉時這些車道是紅燈、別的方向的車也不會經過），
// 縱深從自己這條路的路面邊緣外 0.3 m 到斑馬線前 0.5 m（大多約 2.2 m，空間大的路口最多 4 m）；若同一相位的行車軌跡會占到框線，就收短或移除
for (const h of HALVES) {
  h.turnBox = null;
  const n = h.to;
  if (!n.signal || n.rb || h.type.n < 2) continue;
  const right = h.exits.find((x) => x.turn === 'R' && Math.abs(turnAngle(h, x.half) - Math.PI / 2) < 0.35);
  if (!right || right.half.type.n < 2 || !h.exits.some((x) => x.turn === 'L')) continue;
  // 沿右邊開過來的那個半邊（inb）擺：彎路（海濱路）照實際路形
  // 第二段只能走機車可以騎的車道：橫向道路是大道（內側禁行機車）時只畫在最外側車道（#11 追蹤項 10，設置規則第 191 條）
  const inb = right.half.rev, ho = h.type.half, B = inb.type.bounds, d0 = (inb.type.name === 'L' ? B[inb.type.n - 1] : B[0]) + 0.3, d1 = B.at(-1) - 0.3, hl = (d1 - d0) / 2;
  const start = ho + 0.3, end = Math.min(inb.len - (inb.sOut - XWALK + 0.5), start + 4), hw = (end - start) / 2;
  if (hw < 1.03) continue;
  const P = inb.P(inb.len - start - hw, (d0 + d1) / 2);
  const d = { x: -P.tz, z: P.tx }, r = { x: -P.tx, z: -P.tz };
  // 靠穿越道與路緣的一側先找安全位置。放不下一台車就不畫待轉區。
  for (let depth = 2 * hw; !h.turnBox && depth >= 2.06; depth -= 0.2) {
    for (let width = 2 * hl; width >= 2.1; width -= 0.25) {
      const a = hl - width / 2, b = hw - depth / 2;
      const box = { x: P.x + d.x * a + r.x * b, z: P.z + d.z * a + r.z * b, d, r, hl: width / 2, hw: depth / 2 };
      if (turnBoxCorners(box).some(([x, z]) => offRoad(x, z) > -0.2) || turnBoxConflicts(h, box)) continue;
      h.turnBox = box;
      break;
    }
  }
}
turnBoxSweeps.clear();   // 路口建好後釋放格位掃掠資料。
// 號誌鍵：同一類時相、同一組的燈一起變
// 同一組燈號的路口共用材質：n0 第 0 組跟 n1 第 1 組時相完全相同（錯開半週期等於兩組互換），合成同一組，倒數數字、小人貼圖少畫幾次（9 組 → 7 組）
export const signalKey = (h) => h.to.cls === 'n0' || h.to.cls === 'n1' ? 'n' + ((h.to.cls === 'n1' ? 1 : 0) ^ h.armIn.group) : h.to.cls + h.armIn.group;
// 點在城市外框（外圈道路的外側路緣、海濱路的海岸路緣）外面多遠；在裡面回傳 0
const outlineBuckets = new Map();
for (let i = 0; i < OUTLINE.pts.length; i++) {
  const p = OUTLINE.pts[i], q = OUTLINE.pts[(i + 1) % OUTLINE.pts.length], seg = [p[0], p[1], q[0], q[1]];
  for (let x = Math.floor((Math.min(p[0], q[0]) - 8) / 16); x <= Math.floor((Math.max(p[0], q[0]) + 8) / 16); x++)
    for (let z = Math.floor((Math.min(p[1], q[1]) - 8) / 16); z <= Math.floor((Math.max(p[1], q[1]) + 8) / 16); z++) {
      const key = ck(x, z); let b = outlineBuckets.get(key); if (!b) outlineBuckets.set(key, b = []); b.push(seg);
    }
}
export function outsideCity(x, z) {
  // 東側林地、山路由可見的樹木、護欄及設施擋車，不套用市區圍牆。
  if (x>=607.4 && z>=-7.4 && z<=610.91) return 0;
  if (inOutlineFast(x, z)) return 0;
  let best = Infinity;
  const ci = Math.floor(x / 16), cj = Math.floor(z / 16);
  for (let i = ci - 1; i <= ci + 1; i++) for (let j = cj - 1; j <= cj + 1; j++) {
    const b = outlineBuckets.get(ck(i, j)); if (!b) continue;
    for (let k = 0; k < b.length; k++) { const s = b[k], d2 = projSegD2(x, z, s[0], s[1], s[2], s[3]); if (d2 < best) best = d2; }
  }
  return best === Infinity ? 99 : Math.sqrt(best);
}
// 小路停止線退縮（#11 追蹤項 11）：大客車（軸距 6、前懸 2.7、後懸 3.3、寬 2.5、時速 15 km 時最大轉角 0.72）從路口其他進口沿車道中心線純追蹤開進這條小路，
// 車身（四角與兩側中段）壓到停在小路進口車道中央的小客車位置離路口邊緣最遠的距離，再留 1 m。停在停止線的車就不會被轉進來的公車擦到。
// 沒有車會轉進來的小路（單行等）照原本的 0.8 m。結果寫在 h.back（公尺，離路口邊緣）
function busSweep(hin, hout, target) {
  const turn = turnOf(hin, hout), lane = turn === 'R' ? hin.type.n - 1 : 0, off = laneCenter(hin, lane), stop = hin.sOut - 8;
  const path = [];
  for (let s = Math.max(hin.sIn, stop - 25); s <= stop; s += 1) { const P = hin.P(s, off); path.push([P.x, P.z]); }
  path.push(...junctionPath(hin, off, stop, hout, laneCenter(hout, turn === 'L' ? 0 : hout.type.n - 1), hout.sIn + 3));
  for (let s = hout.sIn + 4; s <= Math.min(hout.sIn + 30, hout.sOut); s += 1) { const P = hout.P(s, laneCenter(hout, hout.type.n - 1)); path.push([P.x, P.z]); }
  const edge = laneCenter(target, 0) - 0.95;   // 停在小路車道中央的小客車（寬 1.9）左緣
  let [x, z] = path[0], h = Math.atan2(path[1][0] - x, path[1][1] - z), k = 0, far = 0;
  const q = {}, end = path.at(-1);   // q 也拿來算公車在出口路上的位置
  for (let step = 0; step < 900; step++) {
    while (k < path.length - 1 && Math.hypot(path[k + 1][0] - x, path[k + 1][1] - z) < 5) k++;   // 前視 5 m（7 m 回正太慢，車頭擺過頭）
    const [tx, tz] = path[k], a = angDiff(Math.atan2(tx - x, tz - z), h);
    const d = Math.max(-0.72, Math.min(0.72, Math.atan2(12 * Math.sin(a), 5)));   // 最大轉角 0.85 在 4 m/s（約 15 km/h）時只剩 0.72（bus.js 車速越快轉角越小）
    h += 0.2 * Math.tan(d) / 6; x += Math.sin(h) * 0.2; z += Math.cos(h) * 0.2;
    const fx = Math.sin(h), fz = Math.cos(h);
    for (const al of [-3.3, 0, 3, 6, 8.7]) for (const sd of [-1.25, 1.25]) {
      target.project(x + al * fx + sd * fz, z + al * fz - sd * fx, -1, q);
      if (q.lat > edge && q.lat < target.type.half + 1 && q.s > target.sOut - 40 && q.s < target.sOut + 1) far = Math.max(far, target.sOut - q.s);
    }
    hout.project(x, z, -1, q);
    if (q.s > hout.sIn + 22 || k === path.length - 1 && Math.hypot(end[0] - x, end[1] - z) < 8) break;   // 車尾也進小路就停，不要開過終點繞圈
  }
  return far;
}
for (const h of HALVES) {
  if (h.type.n !== 1 || h.to.rb) continue;
  let far = 0;
  for (const a of h.to.arms) if (a.in && a.in !== h && a.in.exits.some((x) => x.half === h.rev)) far = Math.max(far, busSweep(a.in, h.rev, h));
  h.back = far > 0 ? Math.min(far + 1, 20) : 0.8;
}
// 汽車左彎待轉區（#11 追蹤項 15，設置規則第 184 條：兩條平行白虛線、線寬 10 cm、線段與間距 50 cm，前端畫停止線，離路口中心至少 3 m，
// 配合左轉專用車道與左轉保護時相）。直行綠燈時左轉車可以開進區內等，左轉箭頭亮了才轉。
// 自動挑：保護左轉號誌路口、左轉專用車道、真的是左轉（60 度以上）；區域從斑馬線後緣（離路口邊緣 2.8 m）沿左轉路徑往前，
// 前端停在離路口中心 3 m 以外、還在往路口中心靠近、方向偏離進口不到 35 度（待轉區是左轉車道往路口裡的延伸，不是整段轉彎），
// 跟對向左轉路徑的中心距保持 2.4 m 以上（左轉箭頭兩邊同時轉，等在前端的車不能擋到對向左轉車；大客車半寬 1.25 加小客車半寬 0.95 再留 0.2）。
// 總長要放得下一台大客車（12 m）再留 2 m，不夠長就不設（多數大路口離中心 3 m 前只有 8～9 m）。結果寫在 h.lwait
const LW_START = XWALK - 0.2, LW_MIN = 14;
for (const h of HALVES) {
  h.lwait = null;
  const n = h.to, ex = h.exits.find((x) => x.turn === 'L');
  // 既有汽車待轉區在斜向大道 25→41；變更車道用途不能自動增設待轉區。
  if (h.from.id !== 25 || n.id !== 41 || !n.signal || !protectedLeft(h) || n.rb || !ex || turnAngle(h, ex.half) >= -1.05) continue;
  const lane = h.ext ? -1 : 0, off = laneCenter(h, lane), inL = lane === -1 ? h.ext.lo : h.type.bounds[0], inR = lane === -1 ? h.type.bounds[0] : h.type.bounds[1];
  const path = junctionPath(h, off, h.sOut, ex.half, laneCenter(ex.half, 0), ex.half.sIn, 1);
  const opp = h.armIn.opp?.in, oex = opp?.exits.find((x) => x.turn === 'L');
  const other = oex ? junctionPath(opp, laneCenter(opp, opp.ext ? -1 : 0), opp.sOut, oex.half, laneCenter(oex.half, 0), oex.half.sIn, 1) : [];
  const th0 = Math.atan2(-h.armIn.u.x, -h.armIn.u.z);   // 開進路口的方向
  let prev = null, dc0 = Infinity;
  const ok = ([x, z]) => {
    const dc = Math.hypot(x - n.x, z - n.z), th = prev ? Math.atan2(x - prev[0], z - prev[1]) : th0;
    const good = dc >= 3 && dc <= dc0 + 1e-3 && Math.abs(angDiff(th, th0)) < 0.6 && other.every(([u, v]) => Math.hypot(u - x, v - z) >= 2.4);
    if (good) { prev = [x, z]; dc0 = dc; }
    return good;
  };
  const A = h.P(h.sOut, off), pts = [[A.x, A.z]];
  let d = 0;
  for (const p of path) {
    const q = pts.at(-1), L = Math.hypot(p[0] - q[0], p[1] - q[1]);
    if (L < 1e-6) continue;
    let k = 0; const step = Math.ceil(L / 0.25);
    for (; k < step; k++) { const t = (k + 1) / step; if (!ok([q[0] + (p[0] - q[0]) * t, q[1] + (p[1] - q[1]) * t])) break; }
    if (k < step) { const t = k / step; if (k) pts.push([q[0] + (p[0] - q[0]) * t, q[1] + (p[1] - q[1]) * t]); d += L * t; break; }
    pts.push(p); d += L;
  }
  if (LW_START + d < LW_MIN) continue;
  const start = LW_START - h.xs(off), B = h.P(h.sOut - start, off);   // 從斑馬線前緣開始（斑馬線斜過去也跟著，h.xs）
  // 前端停止線在畫面上跟待轉區方向垂直：兩條邊線的終點各沿方向挪 fL、fR（平面上是斜的）；front(lat) 是橫向 lat 那裡前端停止線的前緣（沿中心線量）
  const c = pts.at(-1), p = pts.at(-2), tl = Math.hypot(c[0] - p[0], c[1] - p[1]) || 1, tx = (c[0] - p[0]) / tl, tz = (c[1] - p[1]) / tl, lL = inL - off, lR = inR - off;
  const fL = perpSlide(c[0], c[1], tx, tz, c[0] - tz * lL, c[1] + tx * lL), fR = perpSlide(c[0], c[1], tx, tz, c[0] - tz * lR, c[1] + tx * lR);
  const len = start + d;
  h.lwait = { pts: [[B.x, B.z], ...pts], d, len, off, inL, inR, start, exit: ex.half, fL, fR, front: (lat) => len + fL + (fR - fL) * (lat - lL) / (lR - lL) };
}
// 待轉區白線與導引線共用同一個左側端點。
export function leftWaitEdge(w, left) {
  const P = w.pts, off = (left ? w.inL : w.inR) - w.off;
  return P.map(([x, z], i) => {
    const q = P[Math.max(0, i - 1)], r = P[Math.min(P.length - 1, i + 1)];
    const tx = r[0] - q[0], tz = r[1] - q[1], len = hyp(tx, tz) || 1;
    const front = i === P.length - 1 ? (left ? w.fL : w.fR) : 0;
    return [x + (tx * front - tz * off) / len, z + (tz * front + tx * off) / len];
  });
}
// 點 (x, z) 在待轉區 w 裡的位置：t = 從區域起點沿中心線多遠（區域前端是 w.len），lat = 離中心線往右多遠
export function lwaitPos(w, x, z, out = {}) {
  const P = w.pts;
  let best = Infinity, acc = 0;
  out.t = -1e9; out.lat = 1e9;
  for (let i = 0; i + 1 < P.length; i++) {
    const [ax, az] = P[i], [bx, bz] = P[i + 1], dx = bx - ax, dz = bz - az, L = Math.hypot(dx, dz) || 1e-9;
    const u = ((x - ax) * dx + (z - az) * dz) / L, cu = Math.max(i === 0 ? -1e9 : 0, Math.min(i === P.length - 2 ? 1e9 : L, u));
    const px = ax + dx / L * cu, pz = az + dz / L * cu, d = Math.hypot(x - px, z - pz);
    if (d < best) { best = d; out.t = acc + cu; out.lat = (-(x - ax) * dz + (z - az) * dx) / L; }   // 右邊向量 (-dz, dx)
    acc += L;
  }
  return out;
}

// 山區的縱坡、非對稱寬路口和迴車圈另行鋪面，不進入平面街廓、隨機停車和行人產生器。
const access = nodeAtXZ(GATE, 100), approach = access.arms[0].in;
const summit = { x: 794, z: 212, id: NODES.length, arms: [], signal: false, kind: 'hill' };
const hillLine = new Line(hillAxis);
export const hillRoad = { id: EDGES.length, code: 'ZQ', name: '自強路', type: TYPES.S,
  a: access, b: summit, line: hillLine, len: hillLine.len, halves: [] };
for (const dir of [1, -1]) {
  const h = new Half(hillRoad, dir, hillRoad.halves);
  Object.assign(h, { sIn: 4, sOut: h.len - 4, leftRule: 'shr', xin: () => 0, xs: () => 0,
    stopS: () => h.len - 4, stopBase: () => h.len - 4, exits: [] });
}
const [up, down] = hillRoad.halves;
up.rev = down; down.rev = up;
up.armOut = down.armIn = { node: access, edge: hillRoad, th: 0, in: down, out: up, u: { x: 1, z: 0 } };
up.armIn = down.armOut = { node: summit, edge: hillRoad, th: Math.PI, in: up, out: down, u: { x: -1, z: 0 } };
summit.arms.push(up.armIn);
approach.exits.push({ half: up, turn: 'S' });
up.exits.push({ half: down, turn: 'L' });
down.exits.push({ half: approach.rev, turn: 'S' });