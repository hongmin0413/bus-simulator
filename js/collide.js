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
// 尺寸依目前模型外形取樣後對齊（2026-12-17 #35，依每 10 公分高的輪廓）：車頭尾往內收、車窗以上變短、機車改用新模型的長度與人高，
// 形狀不比看得到的外形大，模型也不會先陷進去才判定碰撞
const sedan = (hl) => [
  rect(0.955, hl + 0.07, 0.38, 0.25, 0.84),
  rect(0.95, hl - 0.3, 0.2, 0.84, 1.02, 0, -0.3),
  rect(0.88, 1.32, 0.18, 1.02, 1.25, 0, -0.36),
  rect(0.78, 0.72, 0.12, 1.25, 1.55, 0, -0.26),
  ...sides((s) => rect(0.1, 0.1, 0.04, 0.97, 1.2, s * 1.07, 0.8)),
];
export const SHAPES = {
  car: sedan(2.15),
  taxi: [...sedan(2.2), rect(0.3, 0.14, 0.04, 1.5, 1.73, 0, -0.36)],
  truck: [
    rect(1.02, 2.62, 0.14, 0.3, 0.8, 0, -0.02),
    rect(1.05, 1.8, 0.03, 0.75, 1.27, 0, -0.8),
    rect(0.97, 0.83, 0.12, 0.8, 1.25, 0, 1.76),
    rect(0.955, 0.78, 0.11, 1.25, 1.65, 0, 1.66),   /* 車頭是斜的：越高越短 */
    rect(0.94, 0.7, 0.1, 1.65, 2.1, 0, 1.52),
    ...sides((s) => rect(0.14, 0.08, 0.03, 1.12, 1.72, s * 1.09, 2.28)),
  ],
  scooter: [
    rect(0.1, 0.95, 0.07, 0.07, 0.45),
    rect(0.1, 0.84, 0.07, 0.45, 0.56),   /* 輪胎上緣比較靠內 */
    rect(0.25, 0.19, 0.08, 0.28, 0.46, -0.03, -0.74),   /* 後輪旁的排氣管與牌照架 */
    rect(0.25, 0.65, 0.16, 0.2, 0.9, 0, -0.23),
    rect(0.23, 0.24, 0.1, 0.65, 1.05, 0, 0.64),   /* 前擋 */
    rect(0.31, 0.22, 0.1, 1.0, 1.3, 0, 0.41),   /* 手臂與龍頭 */
    rect(0.27, 0.17, 0.1, 0.9, 1.3),
    rect(0.18, 0.2, 0.15, 1.3, 1.74, 0, 0.02),
    ...sides((s) => rect(0.07, 0.05, 0.03, 1.28, 1.52, s * 0.37, 0.47)),   /* 後照鏡 */
  ],
  ped: [
    rect(0.22, 0.13, 0.09, 0.66, 1.31),
    ...sides((s) => rect(0.055, 0.21, 0.05, 0.76, 1.28, 0.3 * s)),
    circle(0.17, 1.28, 1.62),
    rect(0.19, 0.29, 0.09, 0, 0.66),
  ],
};
// 撐傘的行人多一片傘面，位置同 rain-gear.js（右手邊、偏前）。傘比轎車與機車高，只有公車和貨車碰得到
const UMBRELLA_PED = [...SHAPES.ped, circle(0.54, 1.87, 2.1, -0.17, 0.25)];
export const pedShape = (p) => p.umbrella ? UMBRELLA_PED : SHAPES.ped;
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
  let hw = 0, hl = 0, minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    const w = p.hw - p.r, l = p.hl - p.r, c = Math.abs(p.cos), s = Math.abs(p.sin);
    const cw = Math.abs(p.lx) + w * c + l * s + p.r;
    const cl = Math.abs(p.lz) + l * c + w * s + p.r;
    if (cw > hw) hw = cw;
    if (cl > hl) hl = cl;
    if (p.y0 < minY) minY = p.y0;
    if (p.y1 > maxY) maxY = p.y1;
  }
  const bounds = { hw, hl, r: 0, minY, maxY };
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
  if (A.y + A.bounds.maxY <= B.y + B.bounds.minY || B.y + B.bounds.maxY <= A.y + A.bounds.minY) return limit;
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