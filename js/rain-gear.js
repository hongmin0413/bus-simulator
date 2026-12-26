// 雨具：行人撐的傘、連帽雨衣，以及候車與車上乘客手上收起的傘、折好的雨衣。
import { THREE, walkingGeo, pedestrianParts, standingFigure, indexGeometry } from './world.js';

// 同一個網格放兩種雨具，由每個人的配色決定畫哪一種（world.js 的 makeMultiTintMat）：配色槽加 10 只給拿傘的人，加 20 只給雨衣的人
const UMBRELLA = 10, COAT = 20;
// 雨衣只用常見的黃色與深藍色，行人與機車騎士共用
export const RAINCOATS = [0xf2c230, 0x24406e];

// 收集三角形。ps 三個頂點、ns 三個法線、color 明暗或 [r, g, b]
function collector(tinted) {
  const out = { position: [], normal: [], color: [] };
  if (tinted) out.aTint = [];
  const tri = (ps, ns, color, tint = 0) => ps.forEach((p, i) => {
    out.position.push(...p); out.normal.push(...ns[i]);
    if (typeof color === 'number') out.color.push(color, color, color); else out.color.push(...color);
    if (tinted) out.aTint.push(tint);
  });
  const quad = ([a, b, c, d], [na, nb, nc, nd], color, tint) => { tri([a, b, c], [na, nb, nc], color, tint); tri([a, c, d], [na, nc, nd], color, tint); };
  // 兩點之間的圓棒，兩端可以不同粗細
  const rod = (a, b, r0, r1, n, color, tint) => {
    const axis = new THREE.Vector3(...b).sub(new THREE.Vector3(...a)).normalize();
    const u = new THREE.Vector3(Math.abs(axis.y) > 0.9 ? 1 : 0, Math.abs(axis.y) > 0.9 ? 0 : 1, 0).cross(axis).normalize(), v = axis.clone().cross(u);
    const dir = (k) => { const t = k / n * 2 * Math.PI, s = Math.sin(t), c = Math.cos(t); return [u.x * c + v.x * s, u.y * c + v.y * s, u.z * c + v.z * s]; };
    const at = (p, r, d) => [p[0] + r * d[0], p[1] + r * d[1], p[2] + r * d[2]];
    for (let k = 0; k < n; k++) { const d0 = dir(k), d1 = dir(k + 1); quad([at(a, r0, d0), at(a, r0, d1), at(b, r1, d1), at(b, r1, d0)], [d0, d1, d1, d0], color, tint); }
  };
  return { out, tri, quad, rod };
}
function toGeometry(out) {
  const g = new THREE.BufferGeometry();
  for (const key in out) g.setAttribute(key, new THREE.Float32BufferAttribute(out[key], key === 'aTint' ? 1 : 3));
  return g;
}
function join(base, out) {
  const g = base.index ? base.toNonIndexed() : base, merged = new THREE.BufferGeometry();
  for (const key in out) {
    const old = g.attributes[key], data = new Float32Array(old.array.length + out[key].length);
    data.set(old.array); data.set(out[key], old.array.length);
    merged.setAttribute(key, new THREE.BufferAttribute(data, old.itemSize));
  }
  return indexGeometry(merged);
}
const flip = (v) => v.map((q) => -q);

// 右手彎起來握傘，傘柄垂直。傘的顏色跟上衣同色系、略深
function openUmbrella({ tri, quad, rod }, detail) {
  const hand = [-0.17, 1.08, 0.25], cx = hand[0], cz = hand[2], n = detail ? 8 : 6;
  const rings = detail ? [[0, 2.1], [0.33, 2.03], [0.56, 1.87]] : [[0, 2.1], [0.56, 1.87]];
  const at = (r, y, k) => { const a = k / n * 2 * Math.PI; return [cx + r * Math.sin(a), y, cz + r * Math.cos(a)]; };
  const out = (k, tilt) => { const a = k / n * 2 * Math.PI, l = Math.hypot(tilt, 1); return [tilt * Math.sin(a) / l, 1 / l, tilt * Math.cos(a) / l]; };
  for (let i = 1; i < rings.length; i++) for (let k = 0; k < n; k++) {
    const [r0, y0] = rings[i - 1], [r1, y1] = rings[i], shade = k % 2 ? 0.62 : 0.72, t0 = r0, t1 = r1, tint = UMBRELLA + 1;
    const ps = [at(r0, y0, k), at(r1, y1, k), at(r1, y1, k + 1), at(r0, y0, k + 1)], ns = [out(k, t0), out(k, t1), out(k + 1, t1), out(k + 1, t0)];
    const back = [0, 3, 2, 1];   // 傘面有內外兩面，從下面看得到內側
    if (r0) { quad(ps, ns, shade, tint); quad(back.map((j) => ps[j]), back.map((j) => flip(ns[j])), shade * 0.75, tint); }
    else { tri(ps.slice(0, 3), ns.slice(0, 3), shade, tint); tri([ps[0], ps[2], ps[1]], [ns[0], ns[2], ns[1]].map(flip), shade * 0.75, tint); }
  }
  const shoulder = [-0.252, 1.21, 0.01], elbow = [-0.275, 0.96, 0.03], sides = detail ? 6 : 4;
  rod(shoulder, [-0.276, 0.93, 0.03], 0.058, 0.05, sides, 1, UMBRELLA + 1);
  rod([-0.29, 0.945, -0.01], [hand[0] - 0.02, hand[1] - 0.02, hand[2] - 0.04], 0.052, 0.042, sides, 1, UMBRELLA + 1);
  rod([hand[0] - 0.035, hand[1] - 0.03, hand[2] - 0.055], [hand[0] + 0.02, hand[1] + 0.012, hand[2] + 0.04], 0.045, 0.036, sides, 1, UMBRELLA + 2);
  if (detail) rod([cx, 0.97, cz], [cx, 2.13, cz], 0.011, 0.011, 3, 0.07, UMBRELLA);
}
// 全身式連帽雨衣：帽子罩住頭髮、露出臉，下襬到小腿。袖子同色（peds.js 換掉上衣的顏色）。stride 為下襬前後的寬度，走路時要包住擺動的腿
function hoodedCoat({ tri, quad }, detail, stride) {
  const n = detail ? 12 : 8, tint = COAT + 1;
  const dir = (k) => { const a = (k + 0.5) / n * 2 * Math.PI; return [Math.sin(a), Math.cos(a)]; };
  const ring = ([y, rx, rz, z]) => (k) => { const [s, c] = dir(k); return [rx * s, y, z + rz * c]; };
  const band = (lo, hi, up, skip, shade, both) => {
    const a = ring(lo), b = ring(hi);
    for (let k = 0; k < n; k++) {
      if (skip && (k === 0 || k >= n - 2)) continue;   // 正面三格留給臉
      const nor = (q) => { const [s, c] = dir(q), l = Math.hypot(1, up); return [s / l, up / l, c / l]; };
      const ps = [a(k), a(k + 1), b(k + 1), b(k)], ns = [nor(k), nor(k + 1), nor(k + 1), nor(k)];
      quad(ps, ns, shade, tint);
      if (both) quad([ps[0], ps[3], ps[2], ps[1]], [ns[0], ns[3], ns[2], ns[1]].map(flip), shade * 0.6, tint);
    }
  };
  const neck = [1.27, 0.15, 0.135, -0.01], cheek = [1.43, 0.165, 0.165, -0.012], brow = [1.6, 0.165, 0.172, -0.008], crown = [1.665, 0.11, 0.118, -0.014];
  band(neck, cheek, 0, true, 0.95, true); band(cheek, brow, 0.1, true, 0.95, true); band(brow, crown, 1.2, false, 0.95, false);
  const top = ring(crown);
  for (let k = 0; k < n; k++) tri([top(k), top(k + 1), [0, 1.69, -0.014]], [[0, 1, 0], [0, 1, 0], [0, 1, 0]], 0.95, tint);
  band([0.32, 0.3, stride, 0], [0.66, 0.27, 0.15 + (stride - 0.15) * 0.55, 0], 0.15, false, 0.86, true);
  band([0.66, 0.27, 0.15 + (stride - 0.15) * 0.55, 0], [1.0, 0.235, 0.15, 0], 0.15, false, 0.92, false);
}
// 雨天路上的行人。走路的人：拿傘的右手在這裡，peds.js 不畫會擺動的那隻；穿雨衣的兩手照常擺動
function rainy(base, detail, stride) {
  const c = collector(true);
  openUmbrella(c, detail); hoodedCoat(c, detail, stride);
  return join(base, c.out);
}
export const wetPedestrians = () => ({
  upper: rainy(walkingGeo(pedestrianParts().upper), 1, 0.33),
  near: rainy(standingFigure(1, false, COAT), 1, 0.24), far: rainy(standingFigure(0, false, COAT), 0, 0.24),
});

// 收起的傘：手在 (x, y, z)，傘尖朝下
function closedUmbrella({ rod }, [x, y, z], length, color, tint) {
  const dark = [0.05, 0.05, 0.055];
  rod([x, y + 0.09, z], [x, y - 0.05, z], 0.013, 0.013, 4, dark, tint && UMBRELLA);
  rod([x, y - 0.05, z], [x, y - 0.13, z], 0.014, 0.036, 5, color, tint);
  rod([x, y - 0.13, z], [x, y - length + 0.06, z], 0.036, 0.014, 5, color, tint);
  rod([x, y - length + 0.06, z], [x, y - length, z], 0.007, 0.004, 3, dark, tint && UMBRELLA);
}
// 折好的雨衣：一塊扁平的布。size 為半寬、半高、半深
function foldedCoat({ quad }, [x, y, z], [w, h, d], color, tint) {
  for (const [ax, s] of [[0, 1], [0, -1], [1, 1], [1, -1], [2, 1], [2, -1]]) {
    const half = [w, h, d], u = (ax + 1) % 3, v = (ax + 2) % 3, n = [0, 0, 0]; n[ax] = s;
    const p = (i, j) => { const q = [x, y, z]; q[ax] += s * half[ax]; q[u] += i * half[u]; q[v] += j * half[v]; return q; };
    quad(s > 0 ? [p(-1, -1), p(1, -1), p(1, 1), p(-1, 1)] : [p(-1, -1), p(-1, 1), p(1, 1), p(1, -1)], [n, n, n, n], color, tint);
  }
}
const COAT_COLOR = [0.72, 0.5, 0.06];
// 候車的人：站在候車亭下，手上拿收起的傘或折好的雨衣
export const wetWaiting = () => [2, 0].map((detail) => {
  const c = collector(true), hand = [-0.252, 0.75, 0.05];
  closedUmbrella(c, hand, 0.66, 0.6, UMBRELLA + 1);
  foldedCoat(c, [-0.262, 0.66, 0.05], [0.035, 0.12, 0.09], COAT_COLOR, COAT);
  return join(standingFigure(detail, true), c.out);
});
// 車上第 n 位乘客的雨具。hand 為手的位置；坐著的把傘立在兩膝之間、雨衣放腿上，兩手都抓著扶手的站立乘客不拿（hand 為 null）
const SHADES = [[0.03, 0.08, 0.2], [0.25, 0.03, 0.04], [0.03, 0.03, 0.035], [0.05, 0.18, 0.12], [0.3, 0.22, 0.05]];
export function passengerGear(n, hand, seated) {
  const c = collector(false);
  if (hand) {
    if (n % 3 === 2) foldedCoat(c, seated ? [hand[0], hand[1] - 0.03, hand[2]] : [hand[0], hand[1] - 0.09, hand[2]], seated ? [0.12, 0.03, 0.09] : [0.035, 0.12, 0.09], COAT_COLOR);
    else closedUmbrella(c, hand, 0.62, SHADES[n % 5]);
  }
  return toGeometry(c.out);
}