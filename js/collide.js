// 車身與突出物各自用有高度範圍的圓角矩形。座標與朝向由呼叫端提供。
export const rect = (hw, hl, r, y0, y1, lx = 0, lz = 0, angle = 0) => ({
  hw, hl, r, y0, y1, lx, lz, sin: Math.sin(angle), cos: Math.cos(angle),
  reach: Math.hypot(hw - r, hl - r) + r,
});
const circle = (r, y0, y1, x = 0, z = 0) => rect(r, r, r, y0, y1, x, z);
// x、z 是膠囊兩端的圓心，可用在斜放的鏡殼及支架。
export function capsule(ax, az, bx, bz, r, y0, y1) {
  return rect(r, Math.hypot(bx - ax, bz - az) / 2 + r, r, y0, y1,
    (ax + bx) / 2, (az + bz) / 2, Math.atan2(bx - ax, bz - az));
}
const sides = (make) => [-1, 1].map(make);
// 尺寸依模型外形用射線取樣後對齊（2026-12-05）：圓角改小，車廂加寬加長，模型不會先陷進去才判定碰撞
const sedan = (hl) => [
  rect(1.0, hl + 0.03, 0.09, 0.28, 0.48),
  rect(0.99, hl + 0.02, 0.12, 0.42, 1.02),
  rect(0.88, 1.22, 0.08, 1.02, 1.25, 0, -0.3),
  rect(0.88, 0.92, 0.08, 1.25, 1.53, 0, -0.3),
  ...sides((s) => rect(0.07, 0.04, 0.03, 1.02, 1.12, s * 1.08, 0.8)),
];
export const SHAPES = {
  car: sedan(2.15),
  taxi: [...sedan(2.2), rect(0.25, 0.125, 0.04, 1.55, 1.73, 0, -0.4)],
  truck: [
    rect(1.03, 2.64, 0.05, 0.3, 0.8),
    rect(0.99, 0.78, 0.06, 0.48, 1.225, 0, 1.77),
    rect(0.98, 1.75, 0.035, 0.75, 1.24, 0, -0.8),
    rect(0.96, 0.78, 0.06, 1.225, 1.45, 0, 1.75),   /* 車頭是斜的：越高越短 */
    rect(0.96, 0.7, 0.06, 1.45, 1.68, 0, 1.68),
    rect(0.96, 0.57, 0.06, 1.68, 2.025, 0, 1.56),
    ...sides((s) => rect(0.07, 0.04, 0.03, 1.45, 1.55, s * 1.08, 2.28)),
  ],
  scooter: [
    rect(0.085, 1.15, 0.075, 0.07, 0.42),
    rect(0.085, 1.06, 0.075, 0.42, 0.52),   /* 輪胎上緣比較靠內 */
    rect(0.25, 0.75, 0.18, 0.325, 0.875),
    rect(0.3, 0.06, 0.03, 0.6, 0.875, 0, -0.76),   /* 後貨架與尾燈 */
    rect(0.25, 0.21, 0.14, 0.875, 1.625, 0, -0.15),
    rect(0.25, 0.38, 0.08, 0.875, 1.31, 0, 0.43),   /* 前擋與龍頭柱 */
    rect(0.24, 0.07, 0.03, 1.39, 1.6, 0, 0.6),   /* 大燈與儀表蓋 */
    rect(0.33, 0.05, 0.025, 1.31, 1.39, 0, 0.66),
    ...sides((s) => rect(0.046, 0.39, 0.04, 1.335, 1.425, s * 0.24, 0.2)),
    ...sides((s) => rect(0.085, 0.017, 0.015, 1.51, 1.63, s * 0.36, 0.62)),
    circle(0.18, 1.65, 1.99, 0, -0.12),
  ],
  ped: [
    rect(0.22, 0.13, 0.09, 0.66, 1.31),
    ...sides((s) => rect(0.055, 0.21, 0.05, 0.76, 1.28, 0.3 * s)),
    circle(0.17, 1.28, 1.62),
    rect(0.19, 0.29, 0.09, 0, 0.66),
  ],
};
const busCache = new Map();
export function busShape(zr, zf) {
  const key = zr + ',' + zf;
  if (!busCache.has(key)) {
    // 車身方角（模型轉角幾乎是直角，原本 0.26 的圓角讓車角先陷進去 10 公分以上）；下半部車角、前後保險桿比車身凸出一點
    const hl = (zf - zr) / 2, parts = [
      rect(1.27, hl + 0.04, 0.04, 0.3, 3.4),
      rect(1.285, hl + 0.04, 0.03, 0.3, 1.1),
      rect(1.1, hl + 0.12, 0.04, 0.45, 1.6, 0, 0.015),   /* 保險桿從 0.45 起，下面是凹進去的 */
    ];
    parts.base = parts.length;   // 後面 busmodel.js 會接上後照鏡的碰撞形狀
    busCache.set(key, parts);
  }
  return busCache.get(key);
}
SHAPES.bus = busShape(-3.3, 8.7);

function boundsOf(parts) {
  if (parts._bc === parts.length) return parts._b;
  let hw = 0, hl = 0;
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    const w = p.hw - p.r, l = p.hl - p.r, c = Math.abs(p.cos), s = Math.abs(p.sin);
    const cw = Math.abs(p.lx) + w * c + l * s + p.r;
    const cl = Math.abs(p.lz) + l * c + w * s + p.r;
    if (cw > hw) hw = cw;
    if (cl > hl) hl = cl;
  }
  const bounds = { hw, hl, r: 0 };
  parts._b = bounds;
  parts._bc = parts.length;
  return bounds;
}
export function body(shape, x, z, h, y = 0) {
  const parts = Array.isArray(shape) ? shape : [rect(shape.hw, shape.hl, shape.r, shape.y0, shape.y1)];
  return { x, z, y, fx: Math.sin(h), fz: Math.cos(h), parts, bounds: boundsOf(parts) };
}
export function bodyInto(out, shape, x, z, h, y = 0) {
  const parts = Array.isArray(shape) ? shape : [rect(shape.hw, shape.hl, shape.r, shape.y0, shape.y1)];
  out.x = x; out.z = z; out.y = y; out.fx = Math.sin(h); out.fz = Math.cos(h);
  out.parts = parts; out.bounds = boundsOf(parts);
  return out;
}
export function bodyIntoSC(out, shape, x, z, fx, fz, y = 0) {
  const parts = Array.isArray(shape) ? shape : [rect(shape.hw, shape.hl, shape.r, shape.y0, shape.y1)];
  out.x = x; out.z = z; out.y = y; out.fx = fx; out.fz = fz;
  out.parts = parts; out.bounds = boundsOf(parts);
  return out;
}
function place(o, p, out) {
  out.x = o.x + o.fz * p.lx + o.fx * p.lz;
  out.z = o.z - o.fx * p.lx + o.fz * p.lz;
  out.fx = o.fx * p.cos + o.fz * p.sin;
  out.fz = o.fz * p.cos - o.fx * p.sin;
  return out;
}
const poseA = { x: 0, z: 0, fx: 0, fz: 1 }, poseB = { x: 0, z: 0, fx: 0, fz: 1 };
const P = new Float64Array(8), Q = new Float64Array(8);
function corners(o, p, out) {
  const cl = p.hl - p.r, cw = p.hw - p.r;
  const fx = o.fx * cl, fz = o.fz * cl, rx = o.fz * cw, rz = -o.fx * cw;
  out[0] = o.x + fx + rx; out[1] = o.z + fz + rz;
  out[2] = o.x + fx - rx; out[3] = o.z + fz - rz;
  out[4] = o.x - fx - rx; out[5] = o.z - fz - rz;
  out[6] = o.x - fx + rx; out[7] = o.z - fz + rz;
}
function segDist2(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az, len2 = dx * dx + dz * dz;
  let t = 0;
  if (len2 > 0) {
    t = ((px - ax) * dx + (pz - az) * dz) / len2;
    if (t < 0) t = 0; else if (t > 1) t = 1;
  }
  const ex = ax + dx * t - px, ez = az + dz * t - pz;
  return ex * ex + ez * ez;
}
function projectionGap(A, a, B, b, nx, nz) {
  const ea = Math.abs(A.fx * nx + A.fz * nz) * (a.hl - a.r) + Math.abs(A.fz * nx - A.fx * nz) * (a.hw - a.r);
  const eb = Math.abs(B.fx * nx + B.fz * nz) * (b.hl - b.r) + Math.abs(B.fz * nx - B.fx * nz) * (b.hw - b.r);
  return Math.abs((B.x - A.x) * nx + (B.z - A.z) * nz) - ea - eb;
}
function rectGap(A, a, B, b, best) {
  const g1 = projectionGap(A, a, B, b, A.fx, A.fz);
  const g2 = projectionGap(A, a, B, b, A.fz, -A.fx);
  const g3 = projectionGap(A, a, B, b, B.fx, B.fz);
  const g4 = projectionGap(A, a, B, b, B.fz, -B.fx);
  let sep = g1 > g2 ? g1 : g2;
  if (g3 > sep) sep = g3;
  if (g4 > sep) sep = g4;
  const rSum = a.r + b.r;
  if (sep <= 0) return sep - rSum;
  // sep 是兩內矩形距離的下界，若已大於等於目前最佳間隙就不必算 32 次線段距離
  if (sep - rSum >= best) return best;
  corners(A, a, P);
  corners(B, b, Q);
  let d2 = Infinity;
  for (let i = 0; i < 8; i += 2) {
    const px = P[i], pz = P[i + 1], qx = Q[i], qz = Q[i + 1];
    for (let j = 0; j < 8; j += 2) {
      const k = (j + 2) & 7;
      const dA = segDist2(px, pz, Q[j], Q[j + 1], Q[k], Q[k + 1]);
      if (dA < d2) d2 = dA;
      const dB = segDist2(qx, qz, P[j], P[j + 1], P[k], P[k + 1]);
      if (dB < d2) d2 = dB;
    }
  }
  return Math.sqrt(d2) - rSum;
}
// 兩物體在高度有重疊處的最小水平間隙（公尺）。負值代表重疊。
export function gap(A, B, limit = Infinity) {
  if (limit < Infinity && (projectionGap(A, A.bounds, B, B.bounds, A.fx, A.fz) >= limit ||
      projectionGap(A, A.bounds, B, B.bounds, A.fz, -A.fx) >= limit ||
      projectionGap(A, A.bounds, B, B.bounds, B.fx, B.fz) >= limit ||
      projectionGap(A, A.bounds, B, B.bounds, B.fz, -B.fx) >= limit)) return limit;
  let g = limit;
  const aParts = A.parts, bParts = B.parts, aLen = aParts.length, bLen = bParts.length, ay = A.y, by = B.y;
  for (let i = 0; i < aLen; i++) {
    const a = aParts[i], ay0 = ay + a.y0, ay1 = ay + a.y1, ap = place(A, a, poseA);
    for (let j = 0; j < bLen; j++) {
      const b = bParts[j];
      if (ay0 >= by + b.y1 || by + b.y0 >= ay1) continue;
      const bp = place(B, b, poseB);
      const dx = bp.x - ap.x, dz = bp.z - ap.z;
      const bound = a.reach + b.reach + (g > 0 ? g : 0);
      // 外接圓只用來跳過不可能成為最小間隙的配對。
      if (bound >= 0 && dx * dx + dz * dz >= bound * bound) continue;
      const d = rectGap(ap, a, bp, b, g);
      if (d < g) g = d;
    }
  }
  return g;
}
// 號誌桿與柱子從地面立到高處，車身及鏡殼都可能碰到。
export function postGap(A, px, pz, r) {
  let g = Infinity;
  const aParts = A.parts, aLen = aParts.length;
  for (let i = 0; i < aLen; i++) {
    const a = aParts[i], p = place(A, a, poseA), dx = px - p.x, dz = pz - p.z;
    const u = Math.abs(dx * p.fz - dz * p.fx) - (a.hw - a.r);
    const v = Math.abs(dx * p.fx + dz * p.fz) - (a.hl - a.r);
    const d = (u > 0 || v > 0 ? Math.hypot(u > 0 ? u : 0, v > 0 ? v : 0) : (u > v ? u : v)) - a.r - r;
    if (d < g) g = d;
  }
  return g;
}