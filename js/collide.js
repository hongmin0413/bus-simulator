// 碰撞形狀（全部在格子座標的平面上算）：每個物體是一個「圓角長方形」（照實際的長寬，四個角是圓弧，不是整塊方形），有高度範圍；
// 後照鏡這種突出物另外用小圓表示，各自有離地高度——只有高度碰得到的東西才算（例如大客車的後照鏡離地 2 公尺，從轎車頭上過去不算撞到）。
// 使用者：所有東西都要做成物體感、不能做成完全方形（不然還沒碰到就算撞到），也不能再穿過去。
// 形狀：hl 半長、hw 半寬、r 圓角半徑、y0～y1 高度範圍；prof：前後不同段的車頂高度 [lz 從, lz 到, 頂高]（車頭引擎蓋、貨車貨斗比較低）；
// parts：突出物（後照鏡）[左右 lx（+ 是左邊）, 前後 lz（相對車身中心）, 半徑, 下緣高度, 上緣高度, 左右半長 hx]：hx 有給就是一條左右向的短棒（鏡殼是 28 公分寬、8 公分厚的扁長方形，用圓的話前後會多出 10 公分，還沒碰到就算撞，2026-12-03 使用者）。
// 後照鏡只跟「那個位置、那個高度真的有東西」的對方相撞：2026-12-03 使用者：車頭還沒碰到就算撞，像是後照鏡垂直往下也算——
// 以前鏡子只用一個高度點、對方整台車用同一個最高點（貨車 2.4，其實貨斗欄板只有 1.25），鏡子半徑 0.2 也比鏡殼大（鏡殼 0.28 × 0.08）
export const SHAPES = {
  car: { hl: 2.15, hw: 0.95, r: 0.5, y0: 0.15, y1: 1.45, prof: [[-2.15, -1.4, 1.0], [0.9, 2.15, 0.95]], parts: [[1.03, 0.76, 0.08, 0.98, 1.16], [-1.03, 0.76, 0.08, 0.98, 1.16]] },
  taxi: { hl: 2.2, hw: 0.95, r: 0.5, y0: 0.15, y1: 1.75, prof: [[-2.2, -1.4, 1.0], [0.9, 2.2, 0.95]], parts: [[1.03, 0.76, 0.08, 0.98, 1.16], [-1.03, 0.76, 0.08, 0.98, 1.16]] },
  truck: { hl: 2.6, hw: 1.0, r: 0.3, y0: 0.15, y1: 2.05, prof: [[-2.6, 0.95, 1.25]], parts: [[1.08, 2.28, 0.08, 1.42, 1.58], [-1.08, 2.28, 0.08, 1.42, 1.58]] },
  // 機車分兩層（2026-12-04 使用者：後照鏡跟機車還有空隙也算撞到）：車身與騎士到肩膀 1.62 公尺是整個寬度；再上面只有安全帽（寬 0.34、1.65～1.99，用突出物表示）。
  // 以前中段整個 0.7 公尺寬都算到 1.96 公尺高，公車後照鏡（離地 1.85 以上）離安全帽還有 8～18 公分就判定相撞
  scooter: { hl: 0.95, hw: 0.35, r: 0.3, y0: 0, y1: 1.99, prof: [[-0.95, -0.5, 1.15], [-0.5, 0.95, 1.62]], parts: [[0.36, 0.603, 0.04, 1.53, 1.61], [-0.36, 0.603, 0.04, 1.53, 1.61], [0, -0.12, 0.18, 1.62, 1.99]] },
  ped: { hl: 0.22, hw: 0.22, r: 0.22, y0: 0, y1: 1.7, parts: [] },
};
// 物體在本地前後位置 lz 的車頂高度
function topAt(s, lz) {
  if (s.prof) for (const [a, b, y] of s.prof) if (lz >= a && lz <= b) return y;
  return s.y1;
}
// 大客車（市區公車、總站停的公車、駕訓班教練車）：長寬照車型，車身四角圓弧 0.35；左右後照鏡在車頭兩側（車身模型 busmodel.js 的 LX/RX、LZ/RZ），鏡殼約 0.2 公尺、離地約 2.1 公尺
const busCache = {};
export function busShape(zr, zf) {
  const k = zr + ',' + zf;
  if (!busCache[k]) { const mid = (zr + zf) / 2; busCache[k] = { hl: (zf - zr) / 2, hw: 1.25, r: 0.35, y0: 0.3, y1: 3.4, parts: [[1.58, zf + 0.02 - mid, 0.04, 1.85, 2.31, 0.1], [-1.58, zf + 0.39 - mid, 0.04, 1.92, 2.38, 0.1], [-1.47, zf + 0.33 - mid, 0.1, 1.62, 1.98], [-1.42, zf + 0.12 - mid, 0.08, 2.28, 2.44]] }; }   // 左鏡（鏡殼 1.85～2.31）、右鏡、右鏡下面的圓鏡、右鏡往前伸的撐桿
  return busCache[k];
}
SHAPES.bus = busShape(-3.3, 8.7);

const tA = [0, 0, 0, 0, 0, 0, 0, 0], tB = [0, 0, 0, 0, 0, 0, 0, 0];
function corners(x, z, fx, fz, cl, cw, out) {   // 核心長方形（扣掉圓角）的四個角，依序繞一圈
  let k = 0;
  for (const [a, b] of [[1, 1], [1, -1], [-1, -1], [-1, 1]]) { out[k++] = x + fx * cl * a + fz * cw * b; out[k++] = z + fz * cl * a - fx * cw * b; }
  return out;
}
function segDist2(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az, l = dx * dx + dz * dz, t = l > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l)) : 0;
  const qx = ax + dx * t - px, qz = az + dz * t - pz;
  return qx * qx + qz * qz;
}
function penetration(P, Q) {   // 分離軸上的最小重疊深度
  let depth = Infinity;
  for (const S of [P, Q]) for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4, nx = -(S[j * 2 + 1] - S[i * 2 + 1]), nz = S[j * 2] - S[i * 2];
    let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
    for (let k = 0; k < 4; k++) { const a = P[k * 2] * nx + P[k * 2 + 1] * nz, b = Q[k * 2] * nx + Q[k * 2 + 1] * nz; a0 = Math.min(a0, a); a1 = Math.max(a1, a); b0 = Math.min(b0, b); b1 = Math.max(b1, b); }
    if (a1 < b0 || b1 < a0) return -1;
    const len = Math.hypot(nx, nz);
    if (len > 0) depth = Math.min(depth, Math.min(a1 - b0, b1 - a0) / len);
  }
  return depth;
}
// 點到圓角長方形的距離（負的表示在裡面）；ya～yb 給了的話，只算那個位置的車身高度範圍跟 ya～yb 有重疊的（不然回傳 Infinity）
function pointGap(o, px, pz, ya, yb) {
  const s = o.s, rx = px - o.x, rz = pz - o.z, lz = rx * o.fx + rz * o.fz, lx = -rx * o.fz + rz * o.fx;
  if (ya !== undefined && (yb <= s.y0 || ya >= topAt(s, Math.max(-s.hl, Math.min(s.hl, lz))))) return Infinity;
  const dx = Math.abs(lx) - (s.hw - s.r), dz = Math.abs(lz) - (s.hl - s.r);
  return (dx > 0 || dz > 0 ? Math.hypot(Math.max(dx, 0), Math.max(dz, 0)) : Math.max(dx, dz)) - s.r;
}
// 物體的位置：x, z 是車身中心（格子座標），h 是朝向
export const body = (s, x, z, h) => ({ s, x, z, fx: Math.sin(h), fz: Math.cos(h) });
// 兩個物體之間的空隙（公尺）：0 以下就是碰到了
export function gap(A, B) {
  const a = A.s, b = B.s;
  const dx = B.x - A.x, dz = B.z - A.z, reach = a.hl + a.hw + b.hl + b.hw + 1;
  if (dx > reach || dx < -reach || dz > reach || dz < -reach) return reach;
  let g = Infinity;
  if (a.y0 < b.y1 && b.y0 < a.y1) {
    const P = corners(A.x, A.z, A.fx, A.fz, a.hl - a.r, a.hw - a.r, tA), Q = corners(B.x, B.z, B.fx, B.fz, b.hl - b.r, b.hw - b.r, tB);
    const depth = penetration(P, Q);
    if (depth >= 0) g = -depth - a.r - b.r;
    else {
      let d2 = Infinity;
      for (let i = 0; i < 4; i++) for (let k = 0; k < 4; k++) { const j = (k + 1) % 4; d2 = Math.min(d2, segDist2(P[i * 2], P[i * 2 + 1], Q[k * 2], Q[k * 2 + 1], Q[j * 2], Q[j * 2 + 1]), segDist2(Q[i * 2], Q[i * 2 + 1], P[k * 2], P[k * 2 + 1], P[j * 2], P[j * 2 + 1])); }
      g = Math.sqrt(d2) - a.r - b.r;
    }
  }
  for (const [X, Y] of [[A, B], [B, A]]) for (const [lx, lz, r, ya, yb, hx = 0] of X.s.parts) {   // 突出物（後照鏡）碰對方的車身：只有那個位置的車身夠高才算
    if (ya >= Y.s.y1 || yb <= Y.s.y0) continue;
    for (let t = -hx; t <= hx + 1e-6; t += hx || 1) { const px = lx + t; g = Math.min(g, pointGap(Y, X.x + X.fx * lz + X.fz * px, X.z + X.fz * lz - X.fx * px, ya, yb) - r); }   // 短棒取兩端與中間三點
  }
  // 突出物對突出物（公車後照鏡對機車安全帽、兩台車的後照鏡）：高度範圍有重疊才算
  for (const [lx, lz, r, ya, yb, hx = 0] of a.parts) for (const [mx, mz, q, yc, yd, kx = 0] of b.parts) {
    if (ya >= yd || yc >= yb) continue;
    for (let t = -hx; t <= hx + 1e-6; t += hx || 1) {
      const px = A.x + A.fx * lz + A.fz * (lx + t), pz = A.z + A.fz * lz - A.fx * (lx + t);
      for (let u = -kx; u <= kx + 1e-6; u += kx || 1) g = Math.min(g, Math.hypot(px - (B.x + B.fx * mz + B.fz * (mx + u)), pz - (B.z + B.fz * mz - B.fx * (mx + u))) - r - q);
    }
  }
  return g;
}
// 圓柱（號誌桿、柱子）：半徑 r、從地面立到很高，所以後照鏡也會碰到
export function postGap(A, px, pz, r) {
  let g = pointGap(A, px, pz) - r;
  for (const [lx, lz, pr, , , hx = 0] of A.s.parts) for (let t = -hx; t <= hx + 1e-6; t += hx || 1) g = Math.min(g, Math.hypot(A.x + A.fx * lz + A.fz * (lx + t) - px, A.z + A.fz * lz - A.fx * (lx + t) - pz) - pr - r);
  return g;
}