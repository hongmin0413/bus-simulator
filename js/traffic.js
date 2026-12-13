// 路上的其他車輛：小客車、計程車、小貨車、機車，以及路邊違停的車。全部在道路平面座標上沿路網（roadnet.js）移動，畫的時候才轉成世界座標
import { dims, EDGE, warp, warpH, clamp, rand, pick, angDiff, rightOf, DEPOT } from './config.js';
import { cubicPath, pathIndex, pathTurn, vehiclePath } from './traffic-path.js';
import { HALVES, laneAllows, laneFor, EXT_LANE, phaseState, clearanceWindow, yieldsTo, ringComing, lwaitPos, protectedLeft } from './roadnet.js';
import { THREE, scene, UNIT, boxGeo, boxGeoTint, vcMat, multiTintMat, bakeDoubleSide, winMat, mirrorStatic, mirrorGeo, mergeParts, wheelGeo, basic, lightFor, PHYS, OBSTACLES, freezeStatic, indexGeometry, instanceGeometry } from './world.js';
import { app, bg, bus } from './state.js';
import { peds } from './peds.js';
import { SHAPES, busShape, body, bodyInto, bodyIntoSC, gap, postGap } from './collide.js';
import { vehicleShadeInst } from './scenery.js';

export const cars = [];   // 每一筆都有 kind、w（車寬）、len（車長），公車碰撞判定會用到；parked = true 是違停車
const parked = [];        // cars 裡違停的那幾台
const parkedByHalf = new Map();
// 分區啟用：只有離公車 range 公尺內的車才會移動與繪製，更遠的車原地凍結並隱藏（離開範圍一小段才會凍結，避免邊界閃爍）。
// 車再多也只有周圍這一圈在耗效能；範圍由關卡的 range 決定（見 levels.js）
export const act = [];    // 這一格有啟用的車（行人也用它，不用掃全部的車）
const pendingCars = [];
let retryTime = 0, retryMisses = 0;   // retryMisses：補車連續失敗次數
let range = 220, carId = 0, unjamT = 0;

// w / len：車寬、車長；vmax：最高速範圍 (m/s)；acc：一般起步的加速度（市區開車不會全油門）
const KINDS = {
  car: { w: 1.9, len: 4.3, vmax: [9, 13], acc: 2.2 },
  taxi: { w: 1.9, len: 4.4, vmax: [10, 14], acc: 2.6 },
  truck: { w: 2.0, len: 5.2, vmax: [8, 10.5], acc: 1.6 },
  scooter: { w: 0.7, len: 1.9, vmax: [10, 15], acc: 3.6 },
};
// 機車騎的位置：多半貼著路邊，其次是鑽兩個車道中間，少數騎在外側車道正中
// 機車最多能往內騎到哪（車身中心離中線）：大道內側車道禁行機車，只能在最外側車道裡
const scooterMin = (c, road) => road.name === 'L' ? road.bounds[road.n - 1] + c.w / 2 + 0.1 : c.w / 2 + 0.15;
const SCOOTER_PREF = ['edge', 'edge', 'edge', 'split', 'split', 'mid'];
// 這台車在半邊 h 的第 lane 個車道（由內往外，-1 是左轉延伸車道）時，離路中線多遠
function laneOff(c, h, lane) {
  const road = h.type;
  if (c.kind !== 'scooter') return lane === -1 ? (h.ext?.off ?? EXT_LANE.off) : road.lanes[Math.max(0, Math.min(lane, road.n - 1))];
  // 大道內側車道禁行機車（路面有黃字）：鑽車縫也只在最外側車道裡，不壓到旁邊那條車道（2026-12-07 使用者：禁行機車要真的沒有機車）
  if (c.pref === 'split' && road.n > 1) return road.bounds[road.n - 1] + 0.6;
  if (c.pref === 'mid') return road.lanes[road.n - 1];
  return road.half - EDGE - 0.75;
}

const CAR_COLORS = [0xc62828, 0x1565c0, 0xeeeeee, 0x424242, 0x2e7d32, 0x6a1b9a, 0xbdbdbd, 0x90a4ae, 0x212121];
const SCOOTER_COLORS = [0xd32f2f, 0x1976d2, 0xfafafa, 0x212121, 0xf57c00, 0x00897b, 0xec407a];
const JACKET_COLORS = [0x37474f, 0x5d4037, 0x1a237e, 0xfdd835, 0x558b2f, 0xad1457, 0xe0e0e0];
const DARK = 0x17181a, TAIL = 0x5a1010;
// 小客車／小貨車裡面坐的人（擋風玻璃是透明的，看得到司機與乘客）：座椅、椅背、身體、頭
const seatAt = (x, y0, z, shirt, arm = 0.38, hy = 0.3) => [[0.42, 0.1, 0.42, x, y0, z, 0x1c2128, 0.04], [0.42, 0.5, 0.08, x, y0 + 0.26, z - 0.22, 0x1c2128], [0.36, 0.36, 0.2, x, y0 + 0.22, z, shirt, 0.07], [0.2, 0.2, 0.2, x, y0 + 0.5, z, 0xe0b48f, 0.1], [0.22, 0.09, 0.22, x, y0 + 0.59, z - 0.012, 0x2a2018, 0.05], [0.04, 0.04, 0.03, x - 0.05, y0 + 0.52, z + 0.1, 0x14100c, 0.0145], [0.04, 0.04, 0.03, x + 0.05, y0 + 0.52, z + 0.1, 0x14100c, 0.0145],
  ...[1, -1].flatMap((sx) => [[0.07, 0.07, arm, x + sx * 0.2, y0 + hy, z + arm / 2 + 0.05, shirt, 0.03], [0.09, 0.09, 0.09, x + sx * 0.18, y0 + hy, z + arm + 0.08, 0xe0b48f, 0.045]])];
const seatBase = (x, y0, z) => [[0.42, 0.1, 0.42, x, y0, z, 0x1c2128, 0.04], [0.42, 0.5, 0.08, x, y0 + 0.26, z - 0.22, 0x1c2128, 0.03]];
const rider = (x, y0, z, shirt) => [[0.36, 0.36, 0.2, x, y0 + 0.22, z, shirt, 0.07], [0.2, 0.2, 0.2, x, y0 + 0.5, z, 0xe0b48f, 0.1], [0.22, 0.09, 0.22, x, y0 + 0.59, z - 0.012, 0x2a2018, 0.05], [0.04, 0.04, 0.03, x - 0.05, y0 + 0.52, z + 0.1, 0x14100c, 0.0145], [0.04, 0.04, 0.03, x + 0.05, y0 + 0.52, z + 0.1, 0x14100c, 0.0145],
  ...[1, -1].flatMap((sx) => [[0.07, 0.28, 0.07, x + sx * 0.21, y0 + 0.2, z + 0.02, shirt, 0.03], [0.09, 0.09, 0.09, x + sx * 0.15, y0 + 0.08, z + 0.18, 0xe0b48f, 0.045]])];
const dashBoard = (x, y, z, w) => [[w, 0.16, 0.5, x, y, z, 0x5a626c, 0.05], [0.34, 0.1, 0.03, x + w * 0.28, y + 0.12, z - 0.2, 0x9ec9ee, 0.02], [0.2, 0.1, 0.03, x + w * 0.05, y + 0.12, z - 0.2, 0x9ec9ee, 0.02], [0.3, 0.04, 0.05, x - w * 0.3, y + 0.09, z - 0.18, 0x2a2f36, 0.015]];
const withSteer = (kind, g) => kind === 'scooter' ? g : mergeParts([g, ...(kind === 'truck' ? steerGeo(0.45, 1.4, 1.68, 0.2, 0.87) : steerGeo(0.45, 0.99, 0.33, 0.185, 0.44))].map((q) => [q]));
function steerGeo(x, y, z, r, tilt) {
  const col = (g, c) => { g = g.toNonIndexed(); const n = g.attributes.position.count, a = new Float32Array(n * 3), k = new THREE.Color(c); for (let i = 0; i < n; i++) k.toArray(a, i * 3); g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g; };
  const rim = col(new THREE.TorusGeometry(r, 0.016, 6, 20), 0x2a2f36);
  const hub = col(new THREE.CylinderGeometry(0.05, 0.05, 0.05, 10).rotateX(Math.PI / 2), 0x3a4049);
  const spoke = col(new THREE.BoxGeometry(r * 2, 0.03, 0.02), 0x2a2f36);
  const column = col(new THREE.CylinderGeometry(0.025, 0.025, 0.3, 6).rotateX(Math.PI / 2).translate(0, 0, 0.15), 0x1c2128);
  return [rim, hub, spoke, column].map((g) => g.rotateX(tilt).translate(x, y, z));
}
const flasher = basic(0x6a4a00);      // 獨立 buildMesh 用
const brakeLit = basic(0xff2a1a);
const blinkLit = basic(0xffb000);
const geoCache = {};
const cached = (key, make) => (geoCache[key] ||= make());

const glassDS = winMat.clone(); glassDS.side = THREE.DoubleSide; glassDS.forceSinglePass = true;
const glassDSInst = winMat.clone(); glassDSInst.side = THREE.DoubleSide; glassDSInst.forceSinglePass = true;
const mirrorStaticInst = mirrorStatic.clone();
const paintMats = {}, paintMat = (c) => (paintMats[c] ||= new THREE.MeshLambertMaterial({ color: c, side: THREE.DoubleSide }));

function roundPath(pts, rs, closed = false, n = 6) {
  const out = [], N = pts.length;
  for (let i = 0; i < N; i++) {
    const P = pts[i], r = rs[i] || 0;
    if (!r || (!closed && (i === 0 || i === N - 1))) { out.push(P); continue; }
    const A = pts[(i - 1 + N) % N], C = pts[(i + 1) % N], la = Math.hypot(A[0] - P[0], A[1] - P[1]), lc = Math.hypot(C[0] - P[0], C[1] - P[1]);
    const u = [(A[0] - P[0]) / la, (A[1] - P[1]) / la], v = [(C[0] - P[0]) / lc, (C[1] - P[1]) / lc], ang = Math.acos(Math.max(-1, Math.min(1, u[0] * v[0] + u[1] * v[1])));
    const rr = Math.min(r, Math.tan(ang / 2) * Math.min(la, lc) * 0.49), t = rr / Math.tan(ang / 2), bl = Math.hypot(u[0] + v[0], u[1] + v[1]) || 1, b = [(u[0] + v[0]) / bl, (u[1] + v[1]) / bl], d = rr / Math.sin(ang / 2), O = [P[0] + b[0] * d, P[1] + b[1] * d];
    const T1 = [P[0] + u[0] * t, P[1] + u[1] * t], T2 = [P[0] + v[0] * t, P[1] + v[1] * t], a1 = Math.atan2(T1[1] - O[1], T1[0] - O[0]);
    let da = Math.atan2(T2[1] - O[1], T2[0] - O[0]) - a1; if (da > Math.PI) da -= 2 * Math.PI; if (da < -Math.PI) da += 2 * Math.PI;
    for (let k = 0; k <= n; k++) out.push([O[0] + rr * Math.cos(a1 + da * k / n), O[1] + rr * Math.sin(a1 + da * k / n)]);
  }
  return out;
}
const clipHalf = (poly, q, nrm) => { const f = (p) => (p[0] - q[0]) * nrm[0] + (p[1] - q[1]) * nrm[1], out = []; for (let i = 0; i < poly.length; i++) { const p = poly[i], r = poly[(i + 1) % poly.length], fp = f(p), fr = f(r); if (fp >= 0) out.push(p); if ((fp >= 0) !== (fr >= 0)) { const t = fp / (fp - fr); out.push([p[0] + (r[0] - p[0]) * t, p[1] + (r[1] - p[1]) * t]); } } return out; };
const toSide = (x0) => new THREE.Matrix4().set(0, 0, 1, x0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 0, 1);
const shapeOf = (poly) => new THREE.Shape(poly.map(([z, y]) => new THREE.Vector2(-z, y)));
function sideFrame(outline, holes, x0, depth) { const sh = shapeOf(outline); for (const h of holes) sh.holes.push(new THREE.Path(h.map(([z, y]) => new THREE.Vector2(-z, y)))); return new THREE.ExtrudeGeometry(sh, { depth, bevelEnabled: false, curveSegments: 1 }).applyMatrix4(toSide(x0)); }
const sidePane = (poly, x) => new THREE.ShapeGeometry(shapeOf(poly)).applyMatrix4(toSide(x));
function sweepX(pts, x0, x1) {
  const pos = [], uv = [], L = [0]; for (let i = 1; i < pts.length; i++) L.push(L[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const tot = L.at(-1) || 1;
  for (let i = 0; i + 1 < pts.length; i++) {
    const [z1, y1] = pts[i], [z2, y2] = pts[i + 1], v1 = L[i] / tot, v2 = L[i + 1] / tot;
    pos.push(x0, y1, z1, x1, y1, z1, x1, y2, z2, x0, y1, z1, x1, y2, z2, x0, y2, z2); uv.push(0, v1, 1, v1, 1, v2, 0, v1, 1, v2, 0, v2);
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.computeVertexNormals(); return g;
}
function sedanTop() {
  const B = 1.02, W0 = [1.0, B], RF = [0.16, 1.55], RR = [-0.98, 1.55], R0 = [-1.55, B], N = 6;
  const prof = roundPath([W0, RF, RR, R0], [0, 0.32, 0.36, 0], false, N);
  const roof = prof.slice(1, 2 * N + 3), wind = [prof[0], prof[1]], rear = [prof[2 * N + 2], prof.at(-1)];
  const inward = (P, Q, d) => { const dx = Q[0] - P[0], dy = Q[1] - P[1], l = Math.hypot(dx, dy); let n = [-dy / l, dx / l]; if ((-0.3 - P[0]) * n[0] + (1.25 - P[1]) * n[1] < 0) n = [-n[0], -n[1]]; return [[P[0] + n[0] * d, P[1] + n[1] * d], n]; };
  let win = [[3, B + 0.05], [3, 3], [-3, 3], [-3, B + 0.05]];
  for (const [P, Q, d] of [[W0, RF, 0.07], [RF, RR, 0.07], [RR, R0, 0.1]]) { const [q, n] = inward(P, Q, d); win = clipHalf(win, q, n); }
  const rnd = (poly) => roundPath(poly, poly.map((p) => (p[1] > 1.3 ? 0.16 : 0.025)), true, 5);
  const front = rnd(clipHalf(win, [-0.22, 0], [1, 0])), back = rnd(clipHalf(win, [-0.32, 0], [-1, 0]));
  return { roof: sweepX(roof, -0.87, 0.87), glass: [sweepX(wind, -0.84, 0.84), sweepX(rear, -0.84, 0.84)], frames: [sideFrame(prof, [front, back], 0.82, 0.05), sideFrame(prof, [front, back], -0.87, 0.05)], panes: [front, back].flatMap((w) => [sidePane(w, 0.845), sidePane(w, -0.845)]) };
}
function truckTop() {
  const outline = roundPath([[2.5, 1.225], [2.02, 1.88], [1.05, 1.88], [1.05, 1.225]], [0, 0.14, 0.04, 0], true, 6);
  const win = roundPath([[2.36, 1.34], [2.04, 1.78], [1.2, 1.78], [1.2, 1.34]], [0.06, 0.12, 0.08, 0.06], true, 6);
  const rr = (w, h, r) => { const sh = new THREE.Shape(), x = w / 2, y = h / 2; sh.moveTo(-x + r, -y); sh.lineTo(x - r, -y); sh.absarc(x - r, -y + r, r, -Math.PI / 2, 0); sh.lineTo(x, y - r); sh.absarc(x - r, y - r, r, 0, Math.PI / 2); sh.lineTo(-x + r, y); sh.absarc(-x + r, y - r, r, Math.PI / 2, Math.PI); sh.lineTo(-x, -y + r); sh.absarc(-x + r, -y + r, r, Math.PI, 1.5 * Math.PI); return new THREE.ShapeGeometry(sh, 6); };
  return { frames: [sideFrame(outline, [win], 0.9, 0.05), sideFrame(outline, [win], -0.95, 0.05)], panes: [sidePane(win, 0.925), sidePane(win, -0.925)], wind: rr(1.66, 0.7, 0.12).rotateX(-Math.atan2(0.48, 0.655)).translate(0, 1.55, 2.27), back: rr(1.1, 0.36, 0.06).translate(0, 1.6, 0.995) };
}

function wheelGeoFor(kind) {
  return cached('wh' + kind, () => withSteer(kind, kind === 'scooter'
    ? wheelGeo([[0.26, 0.14, 0, 0.26, 0.9, 0x0c0d0f], [0.26, 0.14, 0, 0.26, -0.9, 0x0c0d0f], [0.15, 0.17, 0, 0.26, 0.9, 0xc9ced6], [0.15, 0.17, 0, 0.26, -0.9, 0xc9ced6]])
    : kind === 'truck'
      ? wheelGeo([[0.8, 0.26, 0.88, 0.34, 1.6], [0.8, 0.26, -0.88, 0.34, 1.6], [0.8, 0.26, 0.88, 0.34, -1.5], [0.8, 0.26, -0.88, 0.34, -1.5]].map(([r, w, x, y, z]) => [0.34, w, x, y, z, 0x0c0d0f]).concat([[0.88, 1.6], [-0.88, 1.6], [0.88, -1.5], [-0.88, -1.5]].map(([x, z]) => [0.21, 0.28, x + Math.sign(x) * 0.01, 0.34, z, 0xc9ced6])))
      : wheelGeo([[0.86, 1.35], [-0.86, 1.35], [0.86, -1.35], [-0.86, -1.35]].flatMap(([x, z]) => [[0.31, 0.24, x, 0.31, z, 0x0c0d0f], [0.19, 0.26, x + Math.sign(x) * 0.005, 0.31, z, 0xc9ced6]]))));
}
function wiperItemsFor(kind) {
  if (kind === 'scooter') return [];
  const wz = kind === 'truck' ? 2.52 : 1.04, wy = kind === 'truck' ? 1.22 : 1.05, big = kind === 'truck' ? 1.3 : 1.0;
  const wiperOf = (len) => boxGeo([[0.05, 0.05, 0.035, 0, 0, 0, 0x1c2026, 0.02], [0.02, 0.4 * len * big, 0.016, 0, 0.2 * len * big, 0.003, 0x3a4048, 0.008], [0.035, 0.05, 0.026, 0, 0.38 * len * big, -0.008, 0x14171b, 0.012], [0.026, 0.66 * len * big, 0.014, 0, 0.4 * len * big, -0.02, 0x08090b, 0.006]]);
  const g1 = cached('wiperA' + kind, () => wiperOf(1)), g2 = cached('wiperB' + kind, () => wiperOf(0.82));
  const m1 = new THREE.Matrix4().compose(new THREE.Vector3(0.5, wy, wz), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, 1.5)), new THREE.Vector3(1, 1, 1));
  const m2 = new THREE.Matrix4().compose(new THREE.Vector3(-0.12, wy, wz), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, 1.47)), new THREE.Vector3(1, 1, 1));
  return [[g1, m1], [g2, m2]];
}
// 車頭在局部 +Z，左側在 +X。燈座和亮燈鏡片共用座標。
function lampSpecs(kind) {
  const bike = kind === 'scooter', truck = kind === 'truck', hl = KINDS[kind].len / 2;
  const pair = (w, h, x, y, z) => [x, -x].map((a) => [w, h, 0.06, a, y, z]);
  const rear = bike ? -0.765 : -hl - 0.012;
  const back = pair(bike ? 0.11 : 0.16, 0.11, bike ? 0.16 : 0.78, bike ? 0.69 : truck ? 0.69 : 0.66, rear);
  const front = pair(bike ? 0.11 : 0.16, 0.11, bike ? 0.16 : 0.74, bike ? 0.7 : truck ? 0.72 : 0.66, bike ? 0.765 : truck ? 2.51 : hl + 0.012);
  return {
    brake: bike ? [[0.2, 0.1, 0.06, 0, 0.8, -0.78]] : pair(truck ? 0.29 : 0.39, 0.14, truck ? 0.8 : 0.62, truck ? 0.5 : 0.85, rear - 0.01),
    reverse: bike ? [] : pair(truck ? 0.27 : 0.19, 0.12, truck ? 0.55 : 0.25, truck ? 0.62 : 0.82, rear - 0.01),
    L: [back[0], front[0]], R: [back[1], front[1]], flash: [...back, ...front],
  };
}
const LAMP_SPECS = Object.fromEntries(Object.keys(KINDS).map((kind) => [kind, lampSpecs(kind)]));
function vehicleParts(kind, ...args) {
  const parts = bodyParts(kind, ...args);
  for (const [w, h, , x, y, z] of LAMP_SPECS[kind].flash) {
    parts.push([w + 0.035, h + 0.035, 0.14, x, y, z - Math.sign(z) * 0.055, 0x804413, 0.02]);
  }
  if (kind === 'truck') parts.push([1.94, 0.4, 0.32, 0, 0.56, -2.39, DARK, 0.03]);
  return parts;
}
function bodyParts(kind, paint, jacket, helmet, tinted) {
  const K = KINDS[kind], hl = K.len / 2;
  const sP = tinted ? 1 : 0, sJ = tinted ? 2 : 0, sH = tinted ? 3 : 0;
  if (kind === 'scooter') return [
    [0.5, 0.55, 1.5, 0, 0.6, 0, paint, 0.18, '', sP],
    [0.16, 0.3, 1.4, 0, 0.5, 0, DARK, 0.06], [0.08, 0.52, 0.08, 0, 1.1, 0.66, DARK, 0.035], [0.66, 0.05, 0.05, 0, 1.36, 0.66, DARK, 0.025],
    [0.5, 0.75, 0.42, 0, 1.25, -0.15, jacket, 0.14, 'y-', sJ],
    [0.34, 0.34, 0.36, 0, 1.82, -0.12, helmet, 0.17, '', sH],
    [0.26, 0.1, 0.04, 0, 1.8, 0.07, 0x1b2733, 0.04],
    ...[1, -1].flatMap((sx) => [[0.09, 0.09, 0.78, sx * 0.24, 1.38, 0.2, jacket, 0.04, '', sJ], [0.1, 0.1, 0.1, sx * 0.26, 1.34, 0.62, 0xe0b48f, 0.05]]),
    [0.2, 0.1, 0.08, 0, 0.8, -0.74, TAIL, 0.04], [0.2, 0.14, 0.09, 0, 0.98, 0.76, 0xf3f0dc, 0.06],
    ...[1, -1].flatMap((sx) => [[0.03, 0.2, 0.03, sx * 0.2, 1.46, 0.64, DARK, 0.012], [0.16, 0.03, 0.03, sx * 0.27, 1.55, 0.63, DARK, 0.012], [0.17, 0.12, 0.03, sx * 0.36, 1.57, 0.62, DARK, 0.05]]),
  ];
  if (kind === 'truck') return [
    [1.9, 0.75, 1.5, 0, 0.85, 1.75, paint, 0.2, 'z-,y+', sP], [1.9, 0.15, 1.0, 0, 1.95, 1.5, paint, 0.07, 'y-', sP], [1.9, 0.65, 0.1, 0, 1.55, 1.05, paint, 0, '', sP],
    ...[1, -1].flatMap((sx) => [[0.02, 0.75, 0.03, sx * 0.955, 0.85, 1.05, 0x0c0d0f], [0.02, 0.75, 0.03, sx * 0.955, 0.85, 2.3, 0x0c0d0f], [0.03, 0.04, 0.2, sx * 0.96, 1.0, 1.7, 0x9aa0a6], [0.14, 0.1, 0.08, sx * 1.08, 1.5, 2.28, 0x14171c, 0.03], [0.14, 0.04, 0.05, sx * 0.99, 1.47, 2.28, 0x14171c]]),
    ...seatAt(0.45, 1.3, 1.35, 0x3b5b8c, 0.22, 0.12), ...dashBoard(0, 1.42, 2.08, 1.7),
    [1.96, 0.08, 3.5, 0, 0.76, -0.8, 0x3d434b], ...[0.5, -0.5].map((x) => [0.12, 0.12, 3.6, x, 0.66, -0.8, DARK]),
    ...[1, -1].flatMap((sx) => [[0.05, 0.42, 3.5, sx * 0.975, 1.01, -0.8, 0x2f6fbf, 0.015], [0.07, 0.04, 3.5, sx * 0.975, 1.22, -0.8, 0x24589a, 0.015], [0.07, 0.03, 3.5, sx * 0.975, 1.0, -0.8, 0x24589a]]), [1.96, 0.42, 0.05, 0, 1.01, -2.525, 0x2f6fbf, 0.015], [1.96, 0.42, 0.05, 0, 1.01, 0.925, 0x2f6fbf, 0.015],
    [1.8, 0.3, 4.6, 0, 0.45, 0, DARK, 0.1],
    [0.3, 0.14, 0.08, 0.8, 0.5, -hl + 0.02, TAIL, 0.04], [0.3, 0.14, 0.08, -0.8, 0.5, -hl + 0.02, TAIL, 0.04],
    [0.28, 0.14, 0.08, 0.55, 0.62, -hl + 0.02, 0xcfd2d6, 0.04], [0.28, 0.14, 0.08, -0.55, 0.62, -hl + 0.02, 0xcfd2d6, 0.04],
    [0.32, 0.18, 0.09, 0.75, 0.95, 2.5, 0xf3f0dc, 0.045], [0.32, 0.18, 0.09, -0.75, 0.95, 2.5, 0xf3f0dc, 0.045],
  ];
  return [
    [1.9, 0.6, hl - 0.85, 0, 0.72, (hl + 0.85) / 2, paint, 0.2, 'z-', sP], [1.9, 0.6, hl - 1.35, 0, 0.72, -(hl + 1.35) / 2, paint, 0.2, 'z+', sP], [1.8, 0.1, 2.2, 0, 0.5, -0.25, 0x1c2128], [0.05, 0.5, 2.2, 0.925, 0.77, -0.25, paint, 0, '', sP], [0.05, 0.5, 2.2, -0.925, 0.77, -0.25, paint, 0, '', sP],
    [1.5, 0.36, 0.08, 0, 1.2, -0.98, 0x1c2128], ...dashBoard(0, 1.1, 0.68, 1.6),
    ...[1, -1].flatMap((sx) => [[0.02, 0.52, 0.03, sx * 0.955, 0.78, 0.85, 0x0c0d0f], [0.02, 0.52, 0.03, sx * 0.955, 0.78, -0.25, 0x0c0d0f], [0.02, 0.52, 0.03, sx * 0.955, 0.78, -1.15, 0x0c0d0f], [0.03, 0.04, 0.2, sx * 0.96, 0.92, 0.5, 0x9aa0a6], [0.03, 0.04, 0.2, sx * 0.96, 0.92, -0.6, 0x9aa0a6], [0.14, 0.1, 0.08, sx * 1.08, 1.07, 0.8, paint, 0.03, '', sP], [0.14, 0.04, 0.05, sx * 0.99, 1.04, 0.8, paint, 0, '', sP]]),
    ...seatAt(0.45, 0.76, 0.0, 0x3b5b8c, 0.22, 0.24),
    ...seatBase(-0.45, 0.76, 0.0), ...(!tinted && paint % 2 ? rider(-0.45, 0.76, 0.0, 0xc45b3a) : []),
    ...seatBase(0.45, 0.76, -0.85), ...seatBase(-0.45, 0.76, -0.85), ...(!tinted && paint % 3 === 0 ? rider(0.45, 0.76, -0.85, 0x7a8fa6) : []), ...(!tinted && paint % 5 === 0 ? rider(-0.45, 0.76, -0.85, 0x6b8f71) : []),
    [1.94, 0.2, K.len + 0.06, 0, 0.38, 0, DARK, 0.09],
    [0.4, 0.16, 0.08, 0.62, 0.85, -hl + 0.02, TAIL, 0.04], [0.4, 0.16, 0.08, -0.62, 0.85, -hl + 0.02, TAIL, 0.04],
    [0.2, 0.12, 0.08, 0.25, 0.82, -hl + 0.02, 0xcfd2d6, 0.04], [0.2, 0.12, 0.08, -0.25, 0.82, -hl + 0.02, 0xcfd2d6, 0.04],
    [0.4, 0.14, 0.08, 0.62, 0.85, hl - 0.02, 0xf3f0dc, 0.04], [0.4, 0.14, 0.08, -0.62, 0.85, hl - 0.02, 0xf3f0dc, 0.04],
    ...(kind === 'taxi' ? [[0.5, 0.18, 0.25, 0, 1.64, -0.4, 0xf5f5f5, 0.04]] : []),
  ];
}

// ── GPU Instancing 車流批次池：將 500+ 台車與違停車（~2,900 個節點、73 次繪製）壓至 ~8–10 次繪製並逐鏡頭視錐裁切 ──
const MAX_CARS = 600;
function buildTintedBodyGeo(kind, detail) {
  const base = boxGeoTint(vehicleParts(kind, 0xffffff, 0xffffff, 0xffffff, true), detail);
  const extras = [[wheelGeoFor(kind), null, 0], ...wiperItemsFor(kind).map(([g, m]) => [g, m, 0])];
  if (kind === 'truck') {
    const t = cached('toptruck', truckTop);
    const fr = mergeParts(t.frames.map((g) => [g]));
    const frDS = bakeDoubleSide(fr);
    const n = frDS.attributes.position.count, col = new Float32Array(n * 3); col.fill(1);
    frDS.setAttribute('color', new THREE.BufferAttribute(col, 3));
    extras.push([frDS, null, 1, true]);
  } else if (kind !== 'scooter') {
    const t = cached('topcar', sedanTop);
    const fr = mergeParts([t.roof, ...t.frames].map((g) => [g]));
    const frDS = bakeDoubleSide(fr);
    const n = frDS.attributes.position.count, col = new Float32Array(n * 3); col.fill(1);
    frDS.setAttribute('color', new THREE.BufferAttribute(col, 3));
    extras.push([frDS, null, 1, true]);
  }
  const list = [[base, null, null, true], ...extras];
  const prepared = list.map(([geo, mat, fixedSlot, owned]) => {
    const g = geo.index ? geo.toNonIndexed() : (mat ? geo.clone() : geo);
    const temp = g !== geo;
    if (mat) g.applyMatrix4(mat);
    if (!g.attributes.normal) g.computeVertexNormals();
    return { g, temp, owned, orig: geo, fixedSlot, n: g.attributes.position.count };
  });
  const total = prepared.reduce((s, p) => s + p.n, 0);
  const pos = new Float32Array(total * 3), nor = new Float32Array(total * 3), col = new Float32Array(total * 3), tint = new Float32Array(total);
  let vo = 0;
  for (const p of prepared) {
    const o3 = vo * 3;
    pos.set(p.g.attributes.position.array, o3);
    nor.set(p.g.attributes.normal.array, o3);
    col.set(p.g.attributes.color.array, o3);
    if (p.fixedSlot === null) tint.set(p.g.attributes.aTint.array, vo);
    else if (p.fixedSlot > 0) tint.fill(p.fixedSlot, vo, vo + p.n);
    vo += p.n;
    if (p.temp) p.g.dispose();
    if (p.owned) p.orig.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  out.setAttribute('color', new THREE.BufferAttribute(col, 3));
  out.setAttribute('aTint', new THREE.BufferAttribute(tint, 1));
  return indexGeometry(out);
}
function makePool(geo, mat, max, renderOrder = 0) {
  const m = new THREE.InstancedMesh(geo, mat, max);
  m.userData.perfCat = '車流';
  m.frustumCulled = false; m.count = 0; m.visible = false; m.renderOrder = renderOrder;
  m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  freezeStatic(m);
  scene.add(m);
  return m;
}
const KIND_LIST = ['car', 'taxi', 'truck', 'scooter'];
const BODY_BASE_GEOS = {};
for (const kind of KIND_LIST) BODY_BASE_GEOS[kind] = { hi: buildTintedBodyGeo(kind, 2), lo: buildTintedBodyGeo(kind, 0) };
const sedanGlassGeo = cached('glMcar', () => { const t = cached('topcar', sedanTop); return indexGeometry(mergeParts([...t.glass, ...t.panes].map((g) => [g]))); });
const truckGlassGeo = cached('glMtruck', () => { const t = cached('toptruck', truckTop); return indexGeometry(mergeParts([...t.panes, t.wind, t.back].map((g) => [g]))); });
const mirUnitGeo = (() => {
  const g = mirrorGeo(0.12, 0.08, 0.012);
  const mx = new THREE.Matrix4().compose(new THREE.Vector3(0, 0, 0), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, Math.PI, 0)), new THREE.Vector3(-1, 1, 1));
  return indexGeometry(mergeParts([[g, mx]]));
})();
const MIRROR_OFF = { scooter: [0.36, 1.57, 0.603], truck: [1.08, 1.5, 2.355], car: [1.08, 1.07, 0.76], taxi: [1.08, 1.07, 0.76] };
const lampBasicMat = basic(0xffffff);
const shadowGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);

// 鏡子（pass 0）與主畫面（pass 1）各自獨立動態實例緩衝 + 交錯顏色 VBO，消除同格重複寫入同一 VBO 的管線停頓
function makeTrafficPass() {
  const bodies = {};
  for (const kind of KIND_LIST) {
    const mk = (base) => {
      const g = instanceGeometry(base);
      const cBuf = new THREE.InstancedInterleavedBuffer(new Float32Array(MAX_CARS * 9), 9).setUsage(THREE.DynamicDrawUsage);
      g.setAttribute('aC0', new THREE.InterleavedBufferAttribute(cBuf, 3, 0));
      g.setAttribute('aC1', new THREE.InterleavedBufferAttribute(cBuf, 3, 3));
      g.setAttribute('aC2', new THREE.InterleavedBufferAttribute(cBuf, 3, 6));
      return { mesh: makePool(g, multiTintMat, MAX_CARS), cBuf, tints: [], recolor: false, moved: false };
    };
    bodies[kind] = { hi: mk(BODY_BASE_GEOS[kind].hi), lo: mk(BODY_BASE_GEOS[kind].lo), nHi: 0, nLo: 0 };
  }
  const lamp = makePool(instanceGeometry(UNIT), lampBasicMat, MAX_CARS * 8);
  lamp.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(MAX_CARS * 8 * 3), 3).setUsage(THREE.DynamicDrawUsage);
  return {
    bodies,
    shade: makePool(instanceGeometry(shadowGeo), vehicleShadeInst, MAX_CARS),
    sedanGlass: makePool(instanceGeometry(sedanGlassGeo), glassDSInst, MAX_CARS, 2),
    truckGlass: makePool(instanceGeometry(truckGlassGeo), glassDSInst, MAX_CARS, 2),
    mirror: makePool(instanceGeometry(mirUnitGeo), mirrorStaticInst, MAX_CARS * 2),
    lamp,
  };
}
const trafficPasses = [makeTrafficPass(), makeTrafficPass()];
function hideTrafficPass(tp) {
  for (let i = 0; i < KIND_LIST.length; i++) {
    const bp = tp.bodies[KIND_LIST[i]];
    bp.hi.mesh.visible = bp.lo.mesh.visible = false;
  }
  tp.shade.visible = tp.sedanGlass.visible = tp.truckGlass.visible = tp.mirror.visible = tp.lamp.visible = false;
}
const cTmp = new THREE.Color(), trafficTints = new Map();
const BRAKE_RGB = [1, 0x2a / 255, 0x1a / 255], BLINK_RGB = [1, 0xb0 / 255, 0];
let flashOn = false;

function writeYawMat(arr, idx, wx, wz, cs, sn) {
  const o = idx * 16;
  // 用和 GPU 相同的 Float32 精度比較。整批車都沒移動時免重送矩陣。
  if (arr[o] === Math.fround(cs) && arr[o + 8] === Math.fround(sn) &&
      arr[o + 12] === Math.fround(wx) && arr[o + 14] === Math.fround(wz)) return false;
  arr[o] = cs; arr[o + 2] = -sn; arr[o + 8] = sn; arr[o + 10] = cs;
  arr[o + 12] = wx; arr[o + 14] = wz;
  return true;
}
function writeLocalBoxMat(arr, idx, wx, wz, cs, sn, sx, sy, sz, lx, ly, lz) {
  const o = idx * 16;
  arr[o] = cs * sx; arr[o + 1] = 0; arr[o + 2] = -sn * sx; arr[o + 3] = 0;
  arr[o + 4] = 0; arr[o + 5] = sy; arr[o + 6] = 0; arr[o + 7] = 0;
  arr[o + 8] = sn * sz; arr[o + 9] = 0; arr[o + 10] = cs * sz; arr[o + 11] = 0;
  arr[o + 12] = wx + lx * cs + lz * sn; arr[o + 13] = ly; arr[o + 14] = wz - lx * sn + lz * cs; arr[o + 15] = 1;
}
function flushPool(pool, count, cBuf = null, colored = false, moved = true) {
  pool.count = count;
  pool.visible = count > 0;
  if (count > 0) {
    if (moved) { pool.instanceMatrix.clearUpdateRanges(); pool.instanceMatrix.addUpdateRange(0, count * 16); pool.instanceMatrix.needsUpdate = true; }
    if (cBuf) { cBuf.clearUpdateRanges(); cBuf.addUpdateRange(0, count * 9); cBuf.needsUpdate = true; }
    if (colored) { pool.instanceColor.clearUpdateRanges(); pool.instanceColor.addUpdateRange(0, count * 3); pool.instanceColor.needsUpdate = true; }
  }
}

const LOD_D = 45, LOD_D2 = LOD_D * LOD_D;
export function prepareTrafficForCamera(cam, pass, frustum) {
  const cur = trafficPasses[pass];
  hideTrafficPass(trafficPasses[1 - pass]);
  if (app.school || !act.length) {
    hideTrafficPass(cur);
    return;
  }
  const pl = frustum.planes;
  const p0x = pl[0].normal.x, p0y = pl[0].normal.y, p0z = pl[0].normal.z, p0c = pl[0].constant + 3.2;
  const p1x = pl[1].normal.x, p1y = pl[1].normal.y, p1z = pl[1].normal.z, p1c = pl[1].constant + 3.2;
  const p2x = pl[2].normal.x, p2y = pl[2].normal.y, p2z = pl[2].normal.z, p2c = pl[2].constant + 3.2;
  const p3x = pl[3].normal.x, p3y = pl[3].normal.y, p3z = pl[3].normal.z, p3c = pl[3].constant + 3.2;
  const p4x = pl[4].normal.x, p4y = pl[4].normal.y, p4z = pl[4].normal.z, p4c = pl[4].constant + 3.2;
  const p5x = pl[5].normal.x, p5y = pl[5].normal.y, p5z = pl[5].normal.z, p5c = pl[5].constant + 3.2;
  const cx = cam.position.x, cz = cam.position.z, farLim = cam.far + 3.2, farLim2 = farLim * farLim;
  const bodies = cur.bodies;
  for (let i = 0; i < KIND_LIST.length; i++) { const bp = bodies[KIND_LIST[i]]; bp.nHi = 0; bp.nLo = 0; }
  let sedanMoved = false, truckMoved = false;
  let nSedanGl = 0, nTruckGl = 0, nMir = 0, nLamp = 0, nShade = 0;
  const sgArr = cur.sedanGlass.instanceMatrix.array, tgArr = cur.truckGlass.instanceMatrix.array;
  const mirArr = cur.mirror.instanceMatrix.array, lArr = cur.lamp.instanceMatrix.array, lCol = cur.lamp.instanceColor.array;
  const fR = flashOn ? 1 : 0x6a / 255, fG = flashOn ? 0xb0 / 255 : 0x4a / 255, fB = 0;
  const pushLamps = (specs, wx, wz, cs, sn, r, g, b) => {
    for (let j = 0; j < specs.length; j++) {
      const sp = specs[j];
      writeLocalBoxMat(lArr, nLamp, wx, wz, cs, sn, sp[0], sp[1], sp[2], sp[3], sp[4], sp[5]);
      const c3 = nLamp * 3; lCol[c3] = r; lCol[c3 + 1] = g; lCol[c3 + 2] = b;
      nLamp++;
    }
  };
  for (let i = 0; i < act.length; i++) {
    const c = act[i];
    if (!c.instanced) continue;
    const wx = c.wx, wz = c.wz, dx = wx - cx, dz = wz - cz, d2 = dx * dx + dz * dz;
    if (d2 > farLim2) continue;
    const cy = 1.0;
    if (p0x * wx + p0y * cy + p0z * wz + p0c < 0 || p1x * wx + p1y * cy + p1z * wz + p1c < 0 ||
        p2x * wx + p2y * cy + p2z * wz + p2c < 0 || p3x * wx + p3y * cy + p3z * wz + p3c < 0 ||
        p4x * wx + p4y * cy + p4z * wz + p4c < 0 || p5x * wx + p5y * cy + p5z * wz + p5c < 0) continue;
    const bp = bodies[c.kind], near = d2 < LOD_D2;
    const slot = near ? bp.hi : bp.lo, idx = near ? bp.nHi++ : bp.nLo++;
    const cs = c.wcs, sn = c.wsn;
    if (writeYawMat(slot.mesh.instanceMatrix.array, idx, wx, wz, cs, sn)) slot.moved = true;
    writeLocalBoxMat(cur.shade.instanceMatrix.array, nShade++, wx, wz, cs, sn, c.w * 1.45, 1, c.len * 1.22, 0, 0.055, 0);
    if (slot.tints[idx] !== c.tint) {
      slot.tints[idx] = c.tint;
      slot.cBuf.array.set(c.tint, idx * 9);
      slot.recolor = true;
    }
    if (c.kind === 'car' || c.kind === 'taxi') sedanMoved = writeYawMat(sgArr, nSedanGl++, wx, wz, cs, sn) || sedanMoved;
    else if (c.kind === 'truck') truckMoved = writeYawMat(tgArr, nTruckGl++, wx, wz, cs, sn) || truckMoved;
    const mo = MIRROR_OFF[c.kind];
    writeLocalBoxMat(mirArr, nMir++, wx, wz, cs, sn, 1, 1, 1, mo[0], mo[1], mo[2]);
    writeLocalBoxMat(mirArr, nMir++, wx, wz, cs, sn, 1, 1, 1, -mo[0], mo[1], mo[2]);
    const ls = LAMP_SPECS[c.kind];
    if (c.parked) pushLamps(ls.flash, wx, wz, cs, sn, fR, fG, fB);
    else {
      const ud = c.mesh.userData;
      if (ud.reverse?.visible) pushLamps(ls.reverse, wx, wz, cs, sn, 1, 1, 1);
      if (ud.brake.visible) pushLamps(ls.brake, wx, wz, cs, sn, BRAKE_RGB[0], BRAKE_RGB[1], BRAKE_RGB[2]);
      if (ud.L.visible) pushLamps(ls.L, wx, wz, cs, sn, BLINK_RGB[0], BLINK_RGB[1], BLINK_RGB[2]);
      if (ud.R.visible) pushLamps(ls.R, wx, wz, cs, sn, BLINK_RGB[0], BLINK_RGB[1], BLINK_RGB[2]);
    }
  }
  for (let i = 0; i < KIND_LIST.length; i++) {
    const bp = bodies[KIND_LIST[i]];
    flushPool(bp.hi.mesh, bp.nHi, bp.hi.recolor && bp.hi.cBuf, false, bp.hi.moved);
    flushPool(bp.lo.mesh, bp.nLo, bp.lo.recolor && bp.lo.cBuf, false, bp.lo.moved);
    bp.hi.recolor = bp.lo.recolor = bp.hi.moved = bp.lo.moved = false;
  }
  flushPool(cur.sedanGlass, nSedanGl, null, false, sedanMoved);
  flushPool(cur.shade, nShade);
  flushPool(cur.truckGlass, nTruckGl, null, false, truckMoved);
  flushPool(cur.mirror, nMir);
  flushPool(cur.lamp, nLamp, null, true);
}

// 單獨測試用 buildMesh（保留給 tests/ 或主控台單獨建立一台車檢視）
export function buildMesh(kind, flashing) {
  const K = KINDS[kind], hl = K.len / 2, hw = K.w / 2;
  const paint = kind === 'scooter' ? pick(SCOOTER_COLORS) : kind === 'taxi' ? 0xf7c600 : kind === 'truck' ? 0x1e5aa8 : pick(CAR_COLORS);
  const extra = kind === 'scooter' ? Math.floor(rand(0, 4)) : 0;
  const jacket = JACKET_COLORS[(extra * 3 + paint) % 7], helmet = SCOOTER_COLORS[(extra + paint) % 7];
  const key = kind + paint + extra;
  const hi = cached('bmHi' + key, () => mergeParts([[boxGeo(vehicleParts(kind, paint, jacket, helmet, false))], [wheelGeoFor(kind)], ...wiperItemsFor(kind)]));
  const lo = cached('bmLo' + key, () => mergeParts([[boxGeo(vehicleParts(kind, paint, jacket, helmet, false), 0)], [wheelGeoFor(kind)], ...wiperItemsFor(kind)]));
  const m = new THREE.Mesh(hi, vcMat);
  m.userData.lod = [hi, lo];
  if (kind === 'truck') {
    const t = cached('toptruck', truckTop);
    m.add(new THREE.Mesh(cached('frMtruck', () => mergeParts(t.frames.map((g) => [g]))), paintMat(paint)));
    const gl = new THREE.Mesh(cached('glMtruck', () => mergeParts([...t.panes, t.wind, t.back].map((g) => [g]))), glassDS); gl.renderOrder = 2; m.add(gl);
  } else if (kind !== 'scooter') {
    const t = cached('topcar', sedanTop);
    m.add(new THREE.Mesh(cached('frMcar', () => mergeParts([t.roof, ...t.frames].map((g) => [g]))), paintMat(paint)));
    const gl = new THREE.Mesh(cached('glMcar', () => mergeParts([...t.glass, ...t.panes].map((g) => [g]))), glassDS); gl.renderOrder = 2; m.add(gl);
  }
  const mo = MIRROR_OFF[kind];
  m.add(new THREE.Mesh(cached('mirM' + kind, () => mergeParts([[mirUnitGeo, new THREE.Matrix4().makeTranslation(mo[0], mo[1], mo[2])], [mirUnitGeo, new THREE.Matrix4().makeTranslation(-mo[0], mo[1], mo[2])]])), mirrorStatic));
  if (flashing) {
    const ls = LAMP_SPECS[kind].flash;
    m.add(new THREE.Mesh(cached('f' + kind, () => boxGeo(ls.map(([sx, sy, sz, x, y, z]) => [sx, sy, sz, x, y, z, 0, 0.05]))), flasher));
    return m;
  }
  const part = (k, list, mat) => {
    const p = new THREE.Mesh(cached(k + kind, () => boxGeo(list.map(([sx, sy, sz, x, y, z]) => [sx, sy, sz, x, y, z, 0, 0.04]))), mat);
    p.visible = false; m.add(p); return p;
  };
  const ls = LAMP_SPECS[kind];
  if (ls.reverse.length) m.userData.reverse = part('reverse', ls.reverse, lampBasicMat);
  m.userData.brake = part('b', ls.brake, brakeLit);
  m.userData.L = part('L', ls.L, blinkLit);
  m.userData.R = part('R', ls.R, blinkLit);
  return m;
}
function makeInstProxy(kind) {
  // 保持與舊 buildMesh 完全相同的 Math.random() 消耗順序，使基準測試場景雜湊一致
  const paint = kind === 'scooter' ? pick(SCOOTER_COLORS) : kind === 'taxi' ? 0xf7c600 : kind === 'truck' ? 0x1e5aa8 : pick(CAR_COLORS);
  const extra = kind === 'scooter' ? Math.floor(rand(0, 4)) : 0;
  // 車漆與四種騎士搭配決定三個顏色。相同配色共用陣列，各鏡頭依實例槽位判斷是否要重送。
  const key = paint * 4 + extra;
  let tint = trafficTints.get(key);
  if (!tint) {
    tint = new Float32Array(9);
    cTmp.set(paint).toArray(tint, 0);
    cTmp.set(JACKET_COLORS[(extra * 3 + paint) % 7]).toArray(tint, 3);
    cTmp.set(SCOOTER_COLORS[(extra + paint) % 7]).toArray(tint, 6);
    trafficTints.set(key, tint);
  }
  const o = new THREE.Object3D();
  // 代理物件不在場景中，關閉 Euler→Quaternion 回呼避免每次同步朝向白算四元數
  o.rotation._onChange(() => {});
  if (LAMP_SPECS[kind].reverse.length) o.userData.reverse = { visible: false };
  o.userData.brake = { visible: false };
  o.userData.L = { visible: false };
  o.userData.R = { visible: false };
  return { mesh: o, tint, instanced: true };
}

const tmp = {}, tmpP = { x: 0, z: 0, tx: 0, tz: 0 }, tmpP2 = { x: 0, z: 0, tx: 0, tz: 0 };
function syncMesh(c, preWx, preWz, preWry, preWsn, preWcs) {
  if (preWry !== undefined) {
    c.wx = preWx; c.wz = preWz; c.wry = preWry; c.wsn = preWsn; c.wcs = preWcs;
  } else {
    warp(c.x, c.z, tmp);
    const ry = warpH(c.x, c.z, c.h);
    c.wx = tmp.x; c.wz = tmp.z; c.wry = ry; c.wcs = Math.cos(ry); c.wsn = Math.sin(ry);
  }
  c.mesh.position.x = c.wx; c.mesh.position.y = 0; c.mesh.position.z = c.wz;
  c.mesh.rotation.y = c.wry;
  // 同步快取車身世界碰撞姿態，carBody 下一步直接命中零重算
  if (c.kind !== 'bus') {
    let ct = c.contact;
    if (!ct) ct = c.contact = { x: NaN, z: NaN, h: NaN, body: {} };
    ct.x = c.x; ct.z = c.z; ct.h = c.h;
    bodyIntoSC(ct.body, SHAPES[c.kind], c.wx, c.wz, c.wsn, c.wcs, 0);
  }
}

const projTmp = { s: 0, lat: 0, d2: 0, k: 0 };
function track(c) {   // 更新 c.s、c.lat
  c.hf.project(c.x, c.z, c.pk ?? -1, projTmp);
  c.s = projTmp.s; c.lat = projTmp.lat; c.pk = projTmp.k;
}
// c.ts：停等點（車頭剛好停在停止線前；大道內側車道的停止線比停等區那條車道前面；停止線斜過去的車道比較後面）。
// c.ts0：停止線斜之前的停等點。可以走的時候先直直開到這裡才進路口（路口路線從這裡開始算、算在路口裡），路權判斷跟停止線沒斜時一樣
export function stopTargets(c) {
  const h = c.hf, sc = c.kind === 'scooter', s = Math.min(c.s ?? 0, h.len);
  c.ts = Math.max(s, h.stopS(sc, c.lane) - 0.6 - c.len / 2);
  c.ts0 = Math.max(c.ts, h.stopBase(sc, c.lane) - 0.6 - c.len / 2);
  c.go = false;
  const p = h.P(c.ts, c.off, tmpP); c.tx = p.x; c.tz = p.z;
}
function targetExit(c) {
  stopTargets(c);
  c.phase = 0; c.path = null;
  if (c.preview) c.preview.hout = null;
  c.windowHold = c.sigHold = c.hold = false; c.holdT = c.heldT = 0;
  planNext(c);
}
function planNext(c) {
  const h = c.hf, ex = h.exits;
  const ok = c.kind === 'scooter' && h.type.name === 'L' && !h.turnBox ? ex.filter((x) => x.turn !== 'L') : ex;
  let pickExit = pick(ok.length ? ok : ex);
  const straight = ok.find((x) => x.turn === 'S');
  if (straight && Math.random() < 0.5) pickExit = straight;
  setTurn(c, pickExit);
  c.changeAt = rand(32, 58);
}
function setTurn(c, ex) {
  const h = c.hf;
  c.next = ex.half;
  c.turn = ex.turn === 'S' ? null : ex.turn;
  c.twoStage = ex.turn === 'L' && c.kind === 'scooter' && !!h.turnBox;
  const t = ex.turn;
  if (c.kind === 'scooter' || c.twoStage) c.wantLane = Math.max(0, c.lane);
  else if (h.to.rb || !laneAllows(h, c.lane, t)) { const l = laneFor(h, t); c.wantLane = l === -2 ? Math.max(0, c.lane) : l; }
  else c.wantLane = c.lane;
}
export function enterRoad(c, hout, lane) {
  const hin = c.hf;
  c.lwH = null; c.lwHold = false;
  const outLane = Math.max(0, Math.min(lane, hout.type.n - 1)), offOut = laneOff(c, hout, outLane), sTo = Math.min(hout.sIn + 3, hout.len / 2);
  c.path = vehiclePath(c, hout, offOut, sTo);
  c.pi = 0; c.node = hin.to; c.phase = 1; c.hin = hin;
  c.hf = hout; c.lane = outLane; c.off = offOut; c.pk = -1;
  const last = c.path.at(-1); c.tx = last[0]; c.tz = last[1];
}

// ── 扁平空間分桶（零配置）：16 m 細格供碰撞查詢、48 m 粗格供跟車與路口查詢 ──
function makeGrid(cellSize, pad, stride) {
  const cells = new Array(stride * stride), used = [];
  const keyOf = (x, z) => {
    let ix = Math.floor(x / cellSize) + pad, iz = Math.floor(z / cellSize) + pad;
    if (ix < 0) ix = 0; else if (ix >= stride) ix = stride - 1;
    if (iz < 0) iz = 0; else if (iz >= stride) iz = stride - 1;
    return ix * stride + iz;
  };
  return {
    cellSize, pad, stride, cells, keyOf,
    add(actor, key = keyOf(actor.x, actor.z)) {
      let b = cells[key];
      if (!b) { cells[key] = b = []; used.push(key); }
      b.push(actor);
      return key;
    },
    remove(actor, key) {
      const b = cells[key];
      if (!b) return;
      const i = b.indexOf(actor);
      if (i >= 0) { const last = b.pop(); if (i < b.length) b[i] = last; }
    },
    clear() {
      for (let i = 0; i < used.length; i++) cells[used[i]] = undefined;
      used.length = 0;
    },
    queryInto(out, x, z, reach) {
      out.length = 0;
      let i0 = Math.floor((x - reach) / cellSize) + pad, i1 = Math.floor((x + reach) / cellSize) + pad;
      let j0 = Math.floor((z - reach) / cellSize) + pad, j1 = Math.floor((z + reach) / cellSize) + pad;
      if (i0 < 0) i0 = 0; if (i1 >= stride) i1 = stride - 1;
      if (j0 < 0) j0 = 0; if (j1 >= stride) j1 = stride - 1;
      for (let i = i0; i <= i1; i++) {
        const row = i * stride;
        for (let j = j0; j <= j1; j++) {
          const b = cells[row + j];
          if (!b) continue;
          for (let k = 0; k < b.length; k++) {
            const a = b[k];
            if (Math.abs(a.x - x) <= reach && Math.abs(a.z - z) <= reach) out.push(a);
          }
        }
      }
      return out;
    },
  };
}
const carGrid16 = makeGrid(16, 12, 64), carGrid32 = makeGrid(32, 6, 32);
const pedGrid16 = makeGrid(16, 12, 64), walkPedGrid16 = makeGrid(16, 12, 64), poleGrid16 = makeGrid(16, 12, 64);
let polesIndexed = false;
function ensurePoleGrid() {
  if (polesIndexed) return;
  polesIndexed = true;
  for (let i = 0; i < OBSTACLES.length; i++) {
    const p = OBSTACLES[i], w = warp(p.x, p.z, tmp);
    p.wx = w.x; p.wz = w.z;
    poleGrid16.add(p);
  }
}
const carRing = [[], [], [], []], pedRing = [[], []], poleRing = [[], []];
let carRingI = 0, pedRingI = 0, poleRingI = 0;
export const carsNear = (x, z, reach) => (reach > 20 ? carGrid32 : carGrid16).queryInto(carRing[carRingI = (carRingI + 1) & 3], x, z, reach);
export const pedsNear = (x, z, reach) => pedGrid16.queryInto(pedRing[pedRingI = (pedRingI + 1) & 1], x, z, reach);
export const polesNear = (x, z, reach) => { ensurePoleGrid(); return poleGrid16.queryInto(poleRing[poleRingI = (poleRingI + 1) & 1], x, z, reach); };

export function addTrafficCar(c) {
  c.fx = Math.sin(c.h); c.fz = Math.cos(c.h);
  cars.push(c);
  c._k16 = carGrid16.add(c);
  c._k32 = carGrid32.add(c);
}
export function resetPedIndex() {
  pedGrid16.clear();
  walkPedGrid16.clear();
  for (let i = 0; i < peds.length; i++) {
    const p = peds[i];
    p._pk = pedGrid16.add(p);
    p._wk = p.walking ? walkPedGrid16.add(p) : -1;
  }
}
export function setPedWalking(p, on) {
  if (on) {
    if (p._wk === undefined || p._wk < 0) p._wk = walkPedGrid16.add(p);
  } else if (p._wk >= 0) {
    walkPedGrid16.remove(p, p._wk);
    p._wk = -1;
  }
}
export function movePedIndex(p, x, z) {
  const old = p._pk ?? pedGrid16.keyOf(x, z), key = pedGrid16.keyOf(p.x, p.z);
  if (old !== key) {
    pedGrid16.remove(p, old); p._pk = pedGrid16.add(p, key);
    if (p._wk >= 0) { walkPedGrid16.remove(p, p._wk); p._wk = walkPedGrid16.add(p, key); }
  }
}

// 左轉前看對向有沒有直行或右轉的車正要通過路口；有就先等
function oncoming(c) {
  const opp = c.hf.armIn.opp, n = c.hf.to, dxU = -c.hf.armIn.u.x, dzU = -c.hf.armIn.u.z;
  const near = carsNear(n.x, n.z, 65);
  for (let i = 0; i < near.length; i++) {
    const o = near[i];
    if (o.parked || o === c || !o.active) continue;
    if (o.phase === 0 && opp && o.hf === opp.in) {
      if (o.v > 1.5 && o.turn !== 'L' && Math.hypot(o.tx - o.x, o.tz - o.z) < 30) return true;
    } else if (o.phase === 1 && o.node === n) {
      if (o.fx * dxU + o.fz * dzU < -0.7) return true;
    }
  }
  return false;
}
function busyCross(c, dir = null) {
  const n = c.hf.to, dxU = dir ? dir.x : -c.hf.armIn.u.x, dzU = dir ? dir.z : -c.hf.armIn.u.z;
  const near = carsNear(n.x, n.z, 40);
  const rightTurn = !dir && c.turn === 'R' && c.kind !== 'scooter';
  for (let i = 0; i < near.length; i++) {
    const o = near[i];
    // 右轉車起步前先讓同車道前方停等的機車離開，避免車頭切進機車停等區。
    if (rightTurn && o.hf === c.hf && o.phase === 0 && o.kind === 'scooter' && o.active &&
        o.v < 0.2 && o.s > c.s && Math.abs(o.lat - c.off) < (c.w + o.w) / 2 + 0.5) return true;
    if (o === c || o.parked || !o.active || o.phase !== 1 || o.node !== n || (o.lwHold && o.v < 0.2)) continue;
    // 同一待轉區的並排機車會匯入同一外側車道，前車還在匯入時留在格內。
    if (dir && o.twoStage && o.hin === c.hf && o.hf === c.next) return true;
    if (Math.abs(o.fx * dxU + o.fz * dzU) < 0.8) return true;
  }
  return false;
}
function priorityComing(c) {
  const n = c.hf.to, near = carsNear(n.x, n.z, 45);
  for (let i = 0; i < near.length; i++) {
    const o = near[i];
    if (o === c || o.parked || !o.active || o.phase !== 0 || o.hf.to !== n || o.v < 1.5) continue;
    if (Math.hypot(o.tx - o.x, o.tz - o.z) > 6 + o.v * 3) continue;
    if (yieldsTo(c.hf, c.turn, o.hf, o.turn)) return true;
  }
  const dx = n.x - bg.x, dz = n.z - bg.z, dist = Math.hypot(dx, dz);
  if (bus.v > 1.5 && dist < 12 + bus.v * 3 && dist > 6 && (dx * bg.fx + dz * bg.fz) / dist > 0.7) {
    let best = n.arms[0], bd = best.u.x * -dx + best.u.z * -dz;
    for (let i = 1; i < n.arms.length; i++) { const a = n.arms[i], d = a.u.x * -dx + a.u.z * -dz; if (d > bd) { bd = d; best = a; } }
    if (best.in && best.in !== c.hf && yieldsTo(c.hf, c.turn, best.in, bus.signal === 'L' || bus.signal === 'R' ? bus.signal : 'S')) return true;
  }
  return false;
}
const TAU = Math.PI * 2;
// 圓環出口半邊在環上的角度（出口起點），每條半邊只算一次
function ringExitAngle(h, n) {
  if (h._rbA === undefined) { const P = h.P(h.sIn, 0, tmpP); h._rbA = Math.atan2(P.z - n.z, P.x - n.x); }
  return h._rbA;
}
function ringBusy(c) {
  const h = c.hf, n = h.to;
  // 停等點在環道外約 20 m。以車道和外圈交會處估算匯入空檔，涵蓋從靜止起步的時間。
  const E = h.P(h.sOut + 11, c.off, tmpP2), aE = Math.atan2(E.z - n.z, E.x - n.x);
  // 直接查空間格，遇到衝突就返回，不必先把所有鄰車複製到暫存陣列。
  const { cells, stride, keyOf } = carGrid32;
  const first = keyOf(E.x - 45, E.z - 45), last = keyOf(E.x + 45, E.z + 45);
  const width = last % stride - first % stride;
  for (let row = first; row <= last; row += stride) {
    for (let j = row; j <= row + width; j++) {
      const bucket = cells[j];
      if (!bucket) continue;
      for (let k = 0; k < bucket.length; k++) {
        const o = bucket[k];
        if (o === c || o.phase !== 1 || o.node !== n || !o.active || o.parked) continue;
        const dx = E.x - o.x, dz = E.z - o.z;
        if (Math.abs(dx) > 45 || Math.abs(dz) > 45) continue;
        // 同入口不同車道也會匯成一線，前車先拉開距離。
        if (o.hin === h) {
          const x = o.x - c.x, z = o.z - c.z;
          if (x * x + z * z < 144) return true;
          continue;
        }
        const d2 = dx * dx + dz * dz;
        if (d2 < 81 && o.v < 3) return true;
        // 已經越過入口、或會在本車抵達前通過的車，不必等它走完整段環道。
        if (o.hf.armOut === h.armIn || dx * o.fx + dz * o.fz <= 0) continue;
        // 環道是逆時針（角度遞減）。對方出口在本入口前至少 0.4 rad（約 15 m），會先出環，不必等。
        // 出口緊鄰入口時，出環車仍會切過入口附近，照常等。
        const aO = Math.atan2(o.z - n.z, o.x - n.x), toE = (aO - aE + TAU) % TAU;
        if (toE < TAU - 0.1 && (aO - ringExitAngle(o.hf, n) + TAU) % TAU < toE - 0.4) continue;
        const early = o.v * 1.5, late = 7 + o.v * 4;
        if (d2 > early * early && d2 < late * late) return true;
      }
    }
  }
  const rd = Math.hypot(bg.x - n.x, bg.z - n.z);
  return rd < n.radius && rd > 20 && ringComing(h, bg.x, bg.z, bg.fx, bg.fz, Math.abs(bus.v));
}
function exitLane(c) {
  if (c.twoStage || c.turn === 'R') return c.next.type.n - 1;
  return c.turn === 'L' ? 0 : clamp(c.lane, 0, c.next.type.n - 1);
}
// 出口必須容得下整台車及車距。斜停、轉向中的車要投影到出口方向，玩家公車也算。
function exitBlocked(c, hout = c.next, lane = exitLane(c)) {
  const P = hout.P(hout.sIn, laneOff(c, hout, lane), tmpP2), need = c.len + 2;
  if (!app.school && Math.abs(bg.x - P.x) < 26 && Math.abs(bg.z - P.z) < 26) {
    const gap = busAhead(P.x, P.z, P.tx, P.tz, c.w / 2);
    if (gap >= 0 && gap < need) return true;
  }
  const near = carsNear(P.x, P.z, 26);
  for (let i = 0; i < near.length; i++) {
    const other = near[i];
    if (other === c) continue;
    const dx = other.x - P.x, dz = other.z - P.z, ahead = dx * P.tx + dz * P.tz;
    const along = Math.abs(other.fx * P.tx + other.fz * P.tz), across = Math.abs(other.fz * P.tx - other.fx * P.tz);
    const halfLength = (other.len * along + other.w * across) / 2, halfWidth = (other.w * along + other.len * across) / 2;
    if (ahead + halfLength > 0 && ahead - halfLength < need && Math.abs(dz * P.tx - dx * P.tz) < c.w / 2 + halfWidth) return true;
  }
  return false;
}
function signalBlocked(c) {
  const n = c.hf.to;
  if (!n.signal || n.rb) return false;
  if (c.twoStage ? !freeSlot(c.hf.turnBox) : exitBlocked(c)) return true;
  return busyCross(c);
}
// 每條進口軌跡只量一次；變道、換出口、待轉格位改變時重新量。待轉第一段的目的地是待轉區。
function approachLength(c, staging) {
  const slot = c.twoStage ? freeSlot(c.hf.turnBox) : null;
  const p = c.preview;
  if (p && p.hout === c.next && p.lane === c.lane && p.slot === slot && p.staging === staging && p.off === c.off) return p.length;
  const a = c.hf.P(c.ts0, c.off, tmpP2), hout = c.next;
  let length;
  if (staging) {
    lwaitPos(c.hf.lwait, a.x, a.z, lwq);
    length = Math.max(0, c.hf.lwait.front(lwq.lat) - lwq.t - c.len / 2);
  } else {
    const path = slot ? boxPath(c, slot, a.x, a.z) : vehiclePath(c, hout,
      laneOff(c, hout, exitLane(c)), Math.min(hout.sIn + 3, hout.len / 2), true);
    let x = a.x, z = a.z;
    length = slot ? 0 : c.len / 2;
    for (const [px, pz] of path) { length += Math.hypot(px - x, pz - z); x = px; z = pz; }
  }
  const q = c.preview ??= {};
  q.hout = hout; q.lane = c.lane; q.slot = slot; q.staging = staging; q.off = c.off; q.length = length;
  return length;
}
function windowTooShort(c, cls, group, arrow, distance) {
  const remaining = clearanceWindow(cls, group, app.time, arrow);
  const cap = Math.min(c.vmax, c.turn ? 5.5 : 6.5), speed = clamp(c.v, 0, cap);
  const ramp = Math.min(distance, (cap * cap - speed * speed) / (2 * c.acc));
  const eta = (Math.sqrt(speed * speed + 2 * c.acc * ramp) - speed) / c.acc + (distance - ramp) / cap + 0.5;
  // 極寬路口也能在完整綠燈開頭起步，但仍須確認出口與路權。只保留開頭兩秒，不靠久等強制闖入。
  return remaining < eta && clearanceWindow(cls, group, app.time - 2, arrow) >= remaining;
}
const lwq = { t: 0, lat: 0 };
export function lwaitUsed(h, except = null, withBus = true) {
  let used = 0;
  for (let i = 0; i < act.length; i++) { const o = act[i]; if (o !== except && o.lwH === h && o.lwHold && o.phase === 1) used += o.len + 1.5; }
  if (!withBus) return used;
  lwaitPos(h.lwait, bg.x, bg.z, lwq);
  if (Math.abs(lwq.lat) < 2.5 && lwq.t > -6 && lwq.t < h.lwait.len + 2) used += 13.5;
  return used;
}
function proceed(c) {
  const n = c.hf.to, hout = c.next;
  if (signalBlocked(c)) return false;
  // 機車停在汽車停止線前時，先等它駛離，避免被卡在路口內直到下個綠燈。
  if (n.signal && c.kind !== 'scooter') {
    for (const o of carsNear(c.x, c.z, 10)) {
      if (o.kind !== 'scooter' || o.hf !== c.hf || o.phase !== 0 || o.v > 0.5) continue;
      const dx = o.x - c.x, dz = o.z - c.z, ahead = dx * c.fx + dz * c.fz;
      if (ahead > 0 && ahead < c.len / 2 + 5 && Math.abs(dx * c.fz - dz * c.fx) < (c.w + o.w) / 2 + 0.25) return false;
    }
  }
  if (c.twoStage) {
    const slot = freeSlot(c.hf.turnBox);
    if (!slot) return false;
    slot.occ = c; c.slot = slot;
    c.path = boxPath(c, slot); c.pi = 0;
    c.tx = slot.x; c.tz = slot.z;
    c.phase = 2; c.node = n;
    return true;
  }
  if (c.turn === 'L' && !protectedLeft(c.hf) && !n.rb && oncoming(c)) return false;
  if (!n.signal && !n.rb && (busyCross(c) || priorityComing(c))) return false;
  if (n.rb && (ringBusy(c) || exitBlocked(c))) return false;
  const lw = c.turn === 'L' && c.hf.lwait && c.hf.signal && lightFor(c.hf, true) !== 'g' ? c.hf : null;
  enterRoad(c, hout, exitLane(c));
  c.lwH = lw; c.lwHold = !!lw;
  return true;
}
function boxSlots(b) {
  if (b.slots) return b.slots;
  const margin = KINDS.scooter.len / 2 + 0.08;
  const cols = Math.max(1, 1 + Math.floor((2 * b.hl - 2 * margin) / 1.5));
  const rows = Math.max(1, 1 + Math.floor((2 * b.hw - 2 * margin) / 2.2)), out = [];
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const a = b.hl - margin - i * 1.5, sDepth = -b.hw + margin + j * 2.2;
    out.push({ x: b.x + b.d.x * a + b.r.x * sDepth, z: b.z + b.d.z * a + b.r.z * sDepth, col: i, row: j, occ: null });
  }
  b.u = { x: -b.r.x, z: -b.r.z };
  return (b.slots = out);
}
const slotTaken = (s) => !!s.occ;
function releaseSlot(c) {
  if (c.slot?.occ === c) c.slot.occ = null;
  c.slot = null;
}
function freeSlot(b) { for (const s of boxSlots(b)) if (!slotTaken(s)) return s; return null; }
function boxPath(c, slot, x0 = c.x, z0 = c.z) {
  const dx = -c.hf.armIn.u.x, dz = -c.hf.armIn.u.z, L = Math.hypot(slot.x - x0, slot.z - z0);
  const u = c.hf.turnBox.u;
  // 先靠外再轉進格，最後一段沿第二段出發方向直行。
  const a = [x0, z0], b = [x0 + dx * L * 0.5, z0 + dz * L * 0.5];
  const end = [slot.x - u.x * 0.55, slot.z - u.z * 0.55];
  const out = cubicPath(a, b, [end[0] - u.x * 3, end[1] - u.z * 3], end);
  out.push([slot.x - u.x * 0.28, slot.z - u.z * 0.28], [slot.x, slot.z]);
  return out;
}
function boxGroup(c) {
  const n = c.node, X = c.next.armOut, from = X.opp ?? n.arms.find((a) => a.group !== c.hf.armIn.group) ?? X;
  return from.group;
}

let halfCum = null;
function randomHalf(ok) {
  if (!halfCum) { halfCum = []; let t = 0; for (const h of HALVES) { t += h.len; halfCum.push(t); } }
  for (let k = 0; k < 20; k++) {
    const r = Math.random() * halfCum.at(-1), i = halfCum.findIndex((v) => v >= r), h = HALVES[i];
    if (!ok || ok(h)) return h;
  }
  return null;
}
const depotHalf = HALVES.find((h) => h.edge.code === 'H1' && h.dir > 0 && h.from.x < 1);
export function spawnCar(kind = 'car', minDist = 45) {
  const K = KINDS[kind];
  for (let tries = 0; tries < 60; tries++) {
    const h = randomHalf();
    if (!h) continue;
    const c = { id: ++carId, kind, w: K.w, len: K.len, acc: K.acc * rand(0.85, 1.15), pref: pick(SCOOTER_PREF), lane: Math.floor(rand(0, h.type.n)), still: 0, react: 0, lcT: 0 };
    const off = laneOff(c, h, c.lane), start = h.sIn + 12, end = h.stopS(false) - 8;
    if (end <= start) continue;
    const s = rand(start, end), P = h.P(s, off, tmpP), x = P.x, z = P.z;
    const gate = DEPOT.box;
    if (h === depotHalf && x + c.len / 2 > gate.left && x - c.len / 2 < gate.right) continue;
    if (Math.hypot(x - bg.x, z - bg.z) < minDist) continue;
    if (carsNear(x, z, 25).some((o) => (o.hf === h || o.parked) && Math.abs(o.lat - off) < (c.w + o.w) / 2 + 1.5 && Math.abs(o.s - s) < (c.len + o.len) / 2 + (o.s > s ? 12 : 8))) continue;
    const hd = Math.atan2(P.tx, P.tz), A = roadBodyInto(spawnBody, SHAPES[kind], x, z, hd);
    if (carsNear(x, z, 13).some((o) => gap(A, carBody(o), 0.8) < 0.8)) continue;
    if (pedsNear(x, z, K.len / 2 + 3).some((p) => Math.hypot(p.x - x, p.z - z) < K.len / 2 + 3)) continue;
    if (polesNear(x, z, 5).some((p) => poleGap(A, p) < 0.4)) continue;
    Object.assign(c, { x, z, h: hd, v: rand(4, 9), vmax: rand(K.vmax[0], K.vmax[1]), hf: h, s, lat: off, off }, makeInstProxy(kind));
    targetExit(c);
    syncMesh(c);
    addTrafficCar(c);
    return c;
  }
}

function spawnParked() {
  const kind = pick(['car', 'car', 'car', 'taxi', 'truck']), K = KINDS[kind];
  for (let tries = 0; tries < 60; tries++) {
    const h = randomHalf((q) => q.type.n >= 2 && q.edge.line.pts.length === 2);
    if (!h) continue;
    const off = h.type.half - EDGE - 0.15 - K.w / 2, start = h.sIn + 26, end = h.stopS(false) - 22;
    if (end <= start) continue;
    const s = rand(start, end), P = h.P(s, off, tmpP), x = P.x, z = P.z;
    if (Math.hypot(x - bg.x, z - bg.z) < 40) continue;
    if (Math.hypot(x - DEPOT.xc, z - DEPOT.z0) < 40) continue;
    if (PHYS.some((st) => st.half === h && Math.abs(st.s - s) < 34)) continue;
    if (parked.some((o) => Math.hypot(o.x - x, o.z - z) < 30)) continue;
    const hd = Math.atan2(P.tx, P.tz), A = roadBodyInto(spawnBody, SHAPES[kind], x, z, hd);
    if (polesNear(x, z, 5).some((p) => poleGap(A, p) < 0.4)) continue;
    const c = Object.assign({ kind, parked: true, w: K.w, len: K.len, x, z, h: hd, v: 0, hf: h, s, lat: off, off, fx: Math.sin(hd), fz: Math.cos(hd) }, makeInstProxy(kind));
    syncMesh(c);
    addTrafficCar(c);
    parked.push(c);
    let list = parkedByHalf.get(h);
    if (!list) parkedByHalf.set(h, list = []);
    list.push(c);
    return;
  }
}

function refreshActive() {
  act.length = 0;
  const bx = bg.x, bz = bg.z, rOn = range * range, rOff = (range + 30) * (range + 30);
  for (let i = 0; i < cars.length; i++) {
    const c = cars[i], dx = c.x - bx, dz = c.z - bz, d2 = dx * dx + dz * dz;
    const on = d2 < (c.active ? rOff : rOn);
    if (on !== c.active) { c.active = on; c.mesh.visible = on; }
    if (on) act.push(c);
  }
  for (let k = 0; k < act.length; k++) {
    const b = act[k].blockBy;
    if (!b || b === true || b.active || !cars.includes(b)) continue;
    b.active = b.mesh.visible = true;
    act.push(b);
  }
}

export function resetTraffic(level) {
  for (let i = 0; i < cars.length; i++) {
    const c = cars[i];
    releaseSlot(c);
    if (c.mesh.parent) c.mesh.parent.remove(c.mesh);
  }
  cars.length = 0; parked.length = 0; parkedByHalf.clear(); act.length = 0;
  pendingCars.length = 0; retryTime = retryMisses = 0;
  STATS.retries = STATS.failures = STATS.removed = STATS.windowHolds = STATS.deadHolds = 0;
  trafficTrace.events.length = 0;
  actT = unjamT = 0;
  carGrid16.clear(); carGrid32.clear();
  ensurePoleGrid();
  range = level.range ?? 220;
  for (let k = 0; k < level.parked; k++) spawnParked();
  for (let k = 0; k < level.cars; k++) {
    const r = Math.random();
    const kind = r < 0.16 ? 'taxi' : r < 0.3 ? 'truck' : 'car';
    if (!spawnCar(kind)) pendingCars.push(kind);
  }
  for (let k = 0; k < level.scooters; k++) if (!spawnCar('scooter')) pendingCars.push('scooter');
  refreshActive();
}

// 路網用格子座標。實際間隙用跟網格相同的世界座標與朝向。
const warpTmp = { x: 0, z: 0 }, spawnBody = {}, nextBody = {}, prevBody = {}, pedBodyTmp = {}, busBodyCache = {};
let busBX = NaN, busBZ = NaN, busBH = NaN, busBY = NaN, busBZr = NaN, busBZf = NaN;
export function busBody() {
  if (busBX !== bus.x || busBZ !== bus.z || busBH !== bus.h || busBY !== bus.y || busBZr !== dims.zr || busBZf !== dims.zf) {
    busBX = bus.x; busBZ = bus.z; busBH = bus.h; busBY = bus.y; busBZr = dims.zr; busBZf = dims.zf;
    bodyInto(busBodyCache, busShape(dims.zr, dims.zf), bus.x + Math.sin(bus.h) * dims.mid, bus.z + Math.cos(bus.h) * dims.mid, bus.h, bus.y);
  }
  return busBodyCache;
}
export function roadBodyInto(out, shape, x, z, h, y = 0) {
  warp(x, z, warpTmp);
  return bodyInto(out, shape, warpTmp.x, warpTmp.z, warpH(x, z, h), y);
}
export function roadBody(shape, x, z, h, y = 0) {
  warp(x, z, warpTmp);
  return body(shape, warpTmp.x, warpTmp.z, warpH(x, z, h), y);
}
export function carBody(c) {
  let ct = c.contact;
  if (ct && ct.x === c.x && ct.z === c.z && ct.h === c.h) return ct.body;
  if (c.kind !== 'bus') {
    if (!ct) ct = c.contact = { x: NaN, z: NaN, h: NaN, body: {} };
    ct.x = c.x; ct.z = c.z; ct.h = c.h;
    return roadBodyInto(ct.body, SHAPES[c.kind], c.x, c.z, c.h);
  }
  const h = c.mesh.rotation.y, mid = 2.7;
  if (!ct) ct = c.contact = { x: NaN, z: NaN, h: NaN, body: {} };
  ct.x = c.x; ct.z = c.z; ct.h = c.h;
  return bodyInto(ct.body, SHAPES.bus, c.mesh.position.x + Math.sin(h) * mid, c.mesh.position.z + Math.cos(h) * mid, h);
}
function copyBody(dst, src) {
  dst.x = src.x; dst.z = src.z; dst.y = src.y; dst.fx = src.fx; dst.fz = src.fz; dst.parts = src.parts; dst.bounds = src.bounds;
  return dst;
}
const poleGap = (A, p) => postGap(A, p.wx ?? warp(p.x, p.z, warpTmp).x, p.wz ?? warpTmp.z, p.r);

let blocker = null, blockPed = null, lastGapWry = 0;
function gapAt(c, x, z, h, previous = null, margin = 0) {
  // previous 可能指向 prevBody（獨立暫存）；安全呼叫 roadBodyInto / carBody 不會覆寫 previous
  let A;
  if (x === c.x && z === c.z && h === c.h && !previous) {
    A = carBody(c);
    lastGapWry = c.wry;
  } else {
    warp(x, z, warpTmp);
    lastGapWry = warpH(x, z, h);
    A = bodyInto(nextBody, SHAPES[c.kind], warpTmp.x, warpTmp.z, lastGapWry);
  }
  const limit = previous ? margin : 0.2, cHalf = c.len * 0.55;
  let best = Infinity; blocker = null; blockPed = null;
  const { cells: cCells, pad: cPad, stride: cStr } = carGrid16;
  let i0 = Math.floor((x - 11) / 16) + cPad, i1 = Math.floor((x + 11) / 16) + cPad;
  let j0 = Math.floor((z - 11) / 16) + cPad, j1 = Math.floor((z + 11) / 16) + cPad;
  if (i0 < 0) i0 = 0; if (i1 >= cStr) i1 = cStr - 1;
  if (j0 < 0) j0 = 0; if (j1 >= cStr) j1 = cStr - 1;
  for (let i = i0; i <= i1; i++) {
    const row = i * cStr;
    for (let j = j0; j <= j1; j++) {
      const b = cCells[row + j];
      if (!b) continue;
      for (let k = 0; k < b.length; k++) {
        const o = b[k];
        if (o === c) continue;
        const dx = o.x - x, dz = o.z - z;
        if (dx > 11 || dx < -11 || dz > 11 || dz < -11) continue;
        // 外接圓快速拒絕（涵蓋 warp 剪切偏移約 0.6 m）：遠於最大可能接觸距離直接跳過 carBody/gap
        const mr = cHalf + o.len * 0.55 + 1.4;
        if (dx * dx + dz * dz > mr * mr) continue;
        const B = carBody(o), d = gap(A, B, limit);
        if (d < limit && d < best && (!previous || (d < margin && d < gap(previous, B) - 1e-5))) { best = d; blocker = o; blockPed = null; }
      }
    }
  }
  const { cells: pCells, pad: pPad, stride: pStr } = pedGrid16;
  const pedR = cHalf + 1.2, pedR2 = pedR * pedR;
  i0 = Math.floor((x - 4) / 16) + pPad; i1 = Math.floor((x + 4) / 16) + pPad;
  j0 = Math.floor((z - 4) / 16) + pPad; j1 = Math.floor((z + 4) / 16) + pPad;
  if (i0 < 0) i0 = 0; if (i1 >= pStr) i1 = pStr - 1;
  if (j0 < 0) j0 = 0; if (j1 >= pStr) j1 = pStr - 1;
  for (let i = i0; i <= i1; i++) {
    const row = i * pStr;
    for (let j = j0; j <= j1; j++) {
      const b = pCells[row + j];
      if (!b) continue;
      for (let k = 0; k < b.length; k++) {
        const p = b[k], dx = p.x - x, dz = p.z - z;
        if (dx * dx + dz * dz > pedR2) continue;
        const B = roadBodyInto(pedBodyTmp, SHAPES.ped, p.x, p.z, Math.atan2(p.px * p.dir, p.pz * p.dir), Math.abs(p.s) > p.half ? 0.2 : 0);
        const d = gap(A, B, limit);
        if (d < limit && d < best && (!previous || (d < margin && d < gap(previous, B) - 1e-5))) { best = d; blocker = null; blockPed = p; }
      }
    }
  }
  if (!app.school && Math.abs(bg.x - x) < 16 && Math.abs(bg.z - z) < 16) {
    const B = busBody(), d = gap(A, B, limit);
    if (d < limit && d < best && (!previous || (d < margin && d < gap(previous, B) - 1e-5))) { best = d; blocker = null; blockPed = null; }
  }
  const { cells: plCells, pad: plPad, stride: plStr } = poleGrid16;
  i0 = Math.floor((x - 5) / 16) + plPad; i1 = Math.floor((x + 5) / 16) + plPad;
  j0 = Math.floor((z - 5) / 16) + plPad; j1 = Math.floor((z + 5) / 16) + plPad;
  if (i0 < 0) i0 = 0; if (i1 >= plStr) i1 = plStr - 1;
  if (j0 < 0) j0 = 0; if (j1 >= plStr) j1 = plStr - 1;
  for (let i = i0; i <= i1; i++) {
    const row = i * plStr;
    for (let j = j0; j <= j1; j++) {
      const b = plCells[row + j];
      if (!b) continue;
      for (let k = 0; k < b.length; k++) {
        const p = b[k], dx = p.x - x, dz = p.z - z;
        const mr = cHalf + p.r + 1.0;
        if (dx * dx + dz * dz > mr * mr) continue;
        const d = poleGap(A, p);
        if (d < limit && d < best && (!previous || (d < margin && d < poleGap(previous, p) - 1e-5))) { best = d; blocker = null; blockPed = null; }
      }
    }
  }
  return best;
}

function busAhead(x, z, fx, fz, margin) {
  const rx = x - bg.x, rz = z - bg.z;
  const px = -rx * bg.fz + rz * bg.fx, pz = rx * bg.fx + rz * bg.fz;
  const dx = -fx * bg.fz + fz * bg.fx, dz = fx * bg.fx + fz * bg.fz;
  const hx = 1.25 + margin, hz = 6.3;
  let t0 = -Infinity, t1 = Infinity;
  if (Math.abs(dx) < 1e-6) { if (Math.abs(px) > hx) return -1; }
  else { const a = (-hx - px) / dx, b = (hx - px) / dx; t0 = Math.max(t0, Math.min(a, b)); t1 = Math.min(t1, Math.max(a, b)); }
  if (Math.abs(dz) < 1e-6) { if (Math.abs(pz) > hz) return -1; }
  else { const a = (-hz - pz) / dz, b = (hz - pz) / dz; t0 = Math.max(t0, Math.min(a, b)); t1 = Math.min(t1, Math.max(a, b)); }
  if (t1 < 0 || t0 > t1) return -1;
  return Math.max(0, t0);
}

function laneClear(c, off) {
  const { cells, pad, stride } = carGrid32;
  let i0 = Math.floor((c.x - 40) / 32) + pad, i1 = Math.floor((c.x + 40) / 32) + pad;
  let j0 = Math.floor((c.z - 40) / 32) + pad, j1 = Math.floor((c.z + 40) / 32) + pad;
  if (i0 < 0) i0 = 0; if (i1 >= stride) i1 = stride - 1;
  if (j0 < 0) j0 = 0; if (j1 >= stride) j1 = stride - 1;
  for (let i = i0; i <= i1; i++) {
    const row = i * stride;
    for (let j = j0; j <= j1; j++) {
      const b = cells[row + j];
      if (!b) continue;
      for (let k = 0; k < b.length; k++) {
        const o = b[k];
        if (o === c || !o.active || o.hf !== c.hf || (o.phase !== 0 && !o.parked)) continue;
        const f = o.s - c.s, lat = o.lat - off;
        if (o.parked) { if (f > -(o.len + c.len) / 2 - 1 && f < 30 && Math.abs(lat) < (o.w + c.w) / 2 + 0.3) return false; continue; }
        if (Math.abs(f) < (o.len + c.len) / 2 + 3 && Math.abs(lat) < (o.w + c.w) / 2 + 0.3) return false;
      }
    }
  }
  return true;
}

export const trafficTrace = {
  enabled: false, events: [],
  add(event) { if (this.events.length === 64) this.events.shift(); this.events.push(event); },
};
// windowHolds 每次進入末段停等計一次；deadHolds 記連續 45 秒路口禮讓後交由 unjam 處理的次數。
export const STATS = { blocks: 0, crashes: 0, removed: 0, retries: 0, failures: 0, windowHolds: 0, deadHolds: 0,
  get pending() { return pendingCars.length; } };
let actT = 0;
export function updateCars(stepDt, farDt = stepDt, first = true) {
  if (first) {
    if (actT <= 0) { actT = 0.2; refreshActive(); }
    flashOn = app.time % 0.9 < 0.45;
    flasher.color.setHex(flashOn ? 0xffb000 : 0x6a4a00);
  }
  actT -= stepDt;

  const gate = DEPOT.box, depotStopping = lightFor(depotHalf) !== 'g';
  const bx = bg.x, bz = bg.z;
  const { cells: c16, pad: p16, stride: s16 } = carGrid16;
  const { cells: c32, pad: p32, stride: s32 } = carGrid32;
  const { cells: wp16, pad: wpp16, stride: wsp16 } = walkPedGrid16;
  for (let ai = 0; ai < act.length; ai++) {
    const c = act[ai];
    if (c.parked) continue;
    if (first) c.nearBus = Math.abs(c.x - bx) < 24 && Math.abs(c.z - bz) < 24;
    const dt = c.nearBus ? stepDt : farDt;
    if (!dt) continue;
    const ud = c.mesh.userData;
    if (c.phase === 3) {
      const b = c.hf.turnBox, u = b?.u;
      const ahead = c.slot && c.slot.row > 0 && boxSlots(b).some((o) => o.col === c.slot.col && o.row < c.slot.row && slotTaken(o) && o.occ.phase === 3);
      const group = boxGroup(c), cls = c.node.cls;
      if (!ahead && phaseState(cls, group, app.time) === 'g') {
        const p = c.next.P(Math.min(c.next.sIn + 3, c.next.len / 2), laneOff(c, c.next, exitLane(c)), tmpP2);
        if (!windowTooShort(c, cls, group, false, Math.hypot(p.x - c.x, p.z - c.z) + c.len / 2) &&
            !exitBlocked(c) && !busyCross(c, u)) {
          releaseSlot(c); enterRoad(c, c.next, exitLane(c));
        }
      }
      c.waiting = c.phase === 3;
      ud.brake.visible = true; ud.L.visible = ud.R.visible = false;
      continue;
    }
    if (c.phase === 0) track(c);
    const dx = c.tx - c.x, dz = c.tz - c.z, dist = Math.sqrt(dx * dx + dz * dz);
    const fx = c.fx, fz = c.fz;
    let want = c.phase === 1 ? Math.min(c.vmax, 6.5) : c.phase === 2 ? Math.min(5, 0.2 + dist * 1.3) : c.vmax;
    // 鑽車縫的機車靠近禁行車道，轉進大道要對準出口才改看遠方，否則會切進內側。待轉格位也要停準，才不會擋到下一格。
    const alignExit = c.phase === 1 && c.kind === 'scooter' && c.pref === 'split' && c.hf.type.name === 'L';
    const arrived = c.go && c.phase === 0 ? c.s >= c.ts0 - 2.5 : (c.phase !== 1 || c.pi >= c.path.length - 1) && (dist < (c.phase === 2 ? 0.08 : alignExit ? 0.5 : 2.5) || (dist < (c.phase === 2 ? 0.8 : 10) && dx * fx + dz * fz < 0));

    if (c.phase === 0 && dist < 20 && c.wantLane !== c.lane && c.kind !== 'scooter') {
      const cur = c.hf.exits.find((x) => x.half === c.next);
      if (!cur || !laneAllows(c.hf, c.lane, cur.turn)) { const ok = c.hf.exits.filter((x) => laneAllows(c.hf, c.lane, x.turn)); if (ok.length) setTurn(c, pick(ok)); }
      c.wantLane = c.lane;
    }
    let mustStop = false;
    if (c.phase === 0 && c.hf.signal) {
      const st = lightFor(c.hf, c.turn === 'L' && !c.twoStage);
      const lwOk = c.turn === 'L' && !c.twoStage && c.hf.lwait && st === 'r' && lightFor(c.hf) === 'g' && lwaitUsed(c.hf, c) + c.len + 1 <= c.hf.lwait.len;
      mustStop = !lwOk && (st === 'r' || (st === 'y' && dist > c.v * 1.2));
      const committed = c.go && c.s > c.ts;
      if (committed) mustStop = false;
      if (st === 'r' && !lwOk) c.windowHold = false;
      else if (!committed && !mustStop && c.ts - c.s <= Math.max(16, c.v * c.v / 7 + 5)) {
        const ahead = Math.max(0, c.ts - c.s), arrow = !lwOk && c.turn === 'L' && !c.twoStage && protectedLeft(c.hf);
        const distance = Math.max(0, c.ts0 - c.s) + approachLength(c, !!lwOk);
        if (!windowTooShort(c, c.hf.to.cls, c.hf.armIn.group, arrow, distance)) c.windowHold = false;
        else if (c.v < 1 || ahead >= c.v * c.v / 7) { if (!c.windowHold) STATS.windowHolds++; c.windowHold = true; }
        mustStop = c.windowHold;
      }
      if (mustStop && c.go && c.s < c.ts) { c.go = false; const p = c.hf.P(c.ts, c.off, tmpP); c.tx = p.x; c.tz = p.z; }   // 往原本停等點開的途中轉紅燈、還沒過停止線：退回停止線前停
    }
    if (c.phase !== 0 || mustStop || dist > 16) c.sigHold = false;
    else if ((c.holdT = (c.holdT || 0) - dt) <= 0) { c.holdT = 0.25; c.sigHold = signalBlocked(c); }
    const hold = c.phase === 0 && !mustStop && (c.hold || c.sigHold);
    if (mustStop || hold) want = arrived ? 0 : Math.min(want, Math.sqrt(7 * Math.max(dist - 1.5, 0)));
    if (c.phase === 1 && c.lwHold) {
      if (lightFor(c.lwH, true) === 'g') {
        let x = c.x, z = c.z, remaining = c.len / 2;
        for (let i = c.pi; i < c.path.length; i++) {
          const [px, pz] = c.path[i]; remaining += Math.hypot(px - x, pz - z); x = px; z = pz;
        }
        if (!windowTooShort(c, c.node.cls, c.lwH.armIn.group, true, remaining) && !exitBlocked(c, c.hf, c.lane)) c.lwHold = false;
      }
      if (c.lwHold) { lwaitPos(c.lwH.lwait, c.x, c.z, lwq); const gap = c.lwH.lwait.front(lwq.lat) - 0.3 - (lwq.t + c.len / 2); want = gap < 0.2 ? 0 : Math.min(want, Math.sqrt(7 * gap)); }
    }
    else if (c.phase === 0 && dist < 14) want = Math.min(want, c.turn ? 5.5 : 8);   // 要轉彎的先慢下來

    const wantNow = c.wantLane === -1 && c.s < (c.hf.ext?.s1 ?? 1e9) + 2 ? 0 : c.wantLane;
    if (c.phase === 0 && wantNow !== c.lane && dist < c.changeAt) {
      const off = laneOff(c, c.hf, wantNow), step = Math.sign(wantNow - c.lane);
      let clear = true;
      for (let l = c.lane + step; clear; l += step) {
        clear = laneClear(c, laneOff(c, c.hf, l));
        if (l === wantNow) break;
      }
      if (clear && dist > 18) {
        c.lcSig = wantNow < c.lane ? 'L' : 'R'; c.lcT = 2.5;
        c.lane = wantNow; c.off = off;
        stopTargets(c);
      }
    }

    const gateGap = gate.left - c.x - c.len / 2 - 0.6;
    let waitGate = false;
    if (depotStopping && c.phase === 0 && c.hf === depotHalf &&
        c.z >= gate.north && c.z <= gate.south && gateGap >= -0.6 && gateGap < 25) {
      const required = gate.right + c.len + 2.6;
      const nearG = carsNear((c.x + required) * 0.5, c.z, Math.max(30, required - c.x));
      for (let gi = 0; gi < nearG.length; gi++) {
        const o = nearG[gi];
        if (o === c || !o.active || o.x <= c.x || o.x - o.len / 2 >= required ||
            o.x + o.len / 2 <= gate.left || Math.abs(o.z - c.z) >= (o.w + c.w) / 2 + 0.15) continue;
        waitGate = true; break;
      }
      if (!waitGate) {
        const clearance = busAhead(c.x, c.z, fx, fz, c.w / 2 + 0.25);
        waitGate = clearance >= 0 && c.x + clearance < required;
      }
      if (waitGate) want = Math.min(want, Math.sqrt(7 * Math.max(0, gateGap)));
    }

    // 依車速自適應空間分桶（慢速/停等查 16 m 格、快速查 32 m 格），檢查鄰車數再降 3～5 倍，判定完全相同
    const look = 8 + c.v * 2, cx0 = c.x, cz0 = c.z;
    const scanR = Math.min(45, look + c.len * 0.5 + 8.6);
    const use16 = scanR <= 20;
    const gCells = use16 ? c16 : c32, gPad = use16 ? p16 : p32, gStr = use16 ? s16 : s32, gStep = use16 ? 16 : 32;
    let ci0 = Math.floor((cx0 - scanR) / gStep) + gPad, ci1 = Math.floor((cx0 + scanR) / gStep) + gPad;
    let cj0 = Math.floor((cz0 - scanR) / gStep) + gPad, cj1 = Math.floor((cz0 + scanR) / gStep) + gPad;
    if (ci0 < 0) ci0 = 0; if (ci1 >= gStr) ci1 = gStr - 1;
    if (cj0 < 0) cj0 = 0; if (cj1 >= gStr) cj1 = gStr - 1;
    // 鄰車只能把目標速度下修到 0。已確定停車時，仍照常做行人、路權與碰撞判定。
    follow: for (let i = ci0; want > 0 && i <= ci1; i++) {
      const row = i * gStr;
      for (let j = cj0; j <= cj1; j++) {
        const b = gCells[row + j];
        if (!b) continue;
        for (let k = 0; k < b.length; k++) {
          const o = b[k];
          if (o === c || !o.active) continue;
          const rx = o.x - cx0, rz = o.z - cz0;
          if (rx > scanR || rx < -scanR || rz > scanR || rz < -scanR) continue;
          if (c.phase === 2 && o.phase === 3 && o.node === c.node) continue;
          if (o.fx * fx + o.fz * fz < 0.3) {
            if (o.parked || o.id > c.id || (o.blockBy === c && o.blockT > 0.3)) continue;
            const f2 = rx * fx + rz * fz;
            if (f2 <= 0) continue;
            const la = -rx * fz + rz * fx, a1 = -fz * o.fx + fx * o.fz, a2 = fz * o.fz + fx * o.fx, b1 = fx * o.fx + fz * o.fz, b2 = -fx * o.fz + fz * o.fx;
            const extL = Math.abs(a1) * o.len * 0.5 + Math.abs(a2) * o.w * 0.5, extF = Math.abs(b1) * o.len * 0.5 + Math.abs(b2) * o.w * 0.5;
            if (Math.abs(la) > c.w * 0.5 + extL + 0.5 || f2 - extF - c.len * 0.5 > 3 + c.v) continue;
            const w2 = Math.max(0, f2 - extF - c.len * 0.5 - 1.2) * 1.2;
            if (w2 < want) { want = w2; if (!want) break follow; }
            continue;
          }
          if (c.phase === 1 && o.phase === 1 && o.blockBy === c && o.blockT > 0.3 && !(o.backT > 0)) continue;
          if (o.parked && c.phase === 0) continue;
          const fwd = rx * fx + rz * fz, gp = (o.len + c.len) * 0.5 + 2.6;
          if (fwd <= 0 || fwd > gp + look || Math.abs(-rx * fz + rz * fx) > (o.w + c.w) * 0.5 - 0.1) continue;
          const w2 = Math.max(0, fwd - gp) * 1.2;
          if (w2 < want) { want = w2; if (!want) break follow; }
        }
      }
    }

    let busPass = null, cdTx = 0, cdTz = 0;
    const nearBusRough = Math.abs(cx0 - bx) < look + 18 && Math.abs(cz0 - bz) < look + 18;
    if (nearBusRough) {
      if (c.kind === 'scooter' && c.phase === 0) {
        const cd = c.hf.P(c.s, 0, tmpP);
        cdTx = cd.tx; cdTz = cd.tz;
        if (cdTx * bg.fx + cdTz * bg.fz > 0.9) {
          const rx = -cdTz, rz = cdTx, dxb = bx - cx0, dzb = bz - cz0, along = dxb * cdTx + dzb * cdTz;
          const road = c.hf.type, lateral = dxb * rx + dzb * rz, width = 1.78 + c.w / 2 + 0.35;
          if (along > -9 && along < 15 && Math.abs(lateral) < 4) {
            const off = c.lat, a0 = off + lateral - width, a1 = off + lateral + width;
            const firstT = Math.abs(a0 - off) <= Math.abs(a1 - off) ? a0 : a1, secondT = firstT === a0 ? a1 : a0;
            const minL = scooterMin(c, road), maxL = road.half - EDGE - c.w / 2, hd = Math.atan2(cdTx, cdTz);
            if (firstT >= minL && firstT <= maxL && laneClear(c, firstT) && gapAt(c, cx0 + rx * (firstT - off) + cdTx * 2, cz0 + rz * (firstT - off) + cdTz * 2, hd) > 0.15) busPass = firstT;
            else if (secondT >= minL && secondT <= maxL && laneClear(c, secondT) && gapAt(c, cx0 + rx * (secondT - off) + cdTx * 2, cz0 + rz * (secondT - off) + cdTz * 2, hd) > 0.15) busPass = secondT;
            if (busPass !== null) want = Math.min(want, 2.5);
          }
        }
      }
      const hit = busAhead(cx0, cz0, fx, fz, c.w / 2 + 0.25);
      if (hit >= 0) {
        const gp = hit - c.len / 2;
        if (gp < look + 3) want = Math.min(want, Math.max(busPass === null ? 0 : 0.75, (gp - 2.4) * 1.2));
      }
    }

    const speed = Math.max(0, c.v), stopTime = speed / 9 + 0.15;
    const lookPed = c.len / 2 + Math.max(5, speed * stopTime / 2 + 2), pedReach = lookPed + 5;
    let yielding = false, retreat = false;
    let pi0 = Math.floor((cx0 - pedReach) / 16) + wpp16, pi1 = Math.floor((cx0 + pedReach) / 16) + wpp16;
    let pj0 = Math.floor((cz0 - pedReach) / 16) + wpp16, pj1 = Math.floor((cz0 + pedReach) / 16) + wpp16;
    if (pi0 < 0) pi0 = 0; if (pi1 >= wsp16) pi1 = wsp16 - 1;
    if (pj0 < 0) pj0 = 0; if (pj1 >= wsp16) pj1 = wsp16 - 1;
    for (let i = pi0; i <= pi1; i++) {
      const row = i * wsp16;
      for (let j = pj0; j <= pj1; j++) {
        const b = wp16[row + j];
        if (!b) continue;
        for (let k = 0; k < b.length; k++) {
          const p = b[k];
          const qx = p.x - cx0, qz = p.z - cz0;
          if (Math.abs(qx) > pedReach || Math.abs(qz) > pedReach) continue;
          const forward = qx * fx + qz * fz;
          if (forward <= 0 || forward > lookPed) continue;
          const side = -qx * fz + qz * fx;
          const nextSide = side + (-p.px * fz + p.pz * fx) * p.dir * p.speed * stopTime;
          const width = c.w / 2 + 2.2;
          if (Math.min(side, nextSide) > width || Math.max(side, nextSide) < -width) continue;
          if (p.waitingFor && Math.abs(side) > c.w / 2 + 0.4) continue;
          yielding = true;
          p.yieldedTo = true;   // 被車隊喚醒的車可能在行人啟用範圍外，讓行的人必須能走完這次穿越
          if (p.waitingFor === c && forward < c.len / 2 + 1 && speed < 0.2) retreat = true;
        }
      }
    }
    if (yielding) want = 0;

    if (c.v < 0.15) {
      c.still += dt;
      if (want > 0.5) {
        if (c.still > 1.2 && c.react <= 0 && !c.going) c.react = rand(0.35, 1.0);
        c.going = true;
        if (c.react > 0) { c.react -= dt; want = 0; }
      } else c.going = false;
    } else { c.still = 0; c.react = 0; c.going = false; }

    let ax = c.tx, az = c.tz;
    // 靜止且本步不會前進時，轉向量必為零。
    if (c.phase === 0 && (c.v > 0 || want > 0)) {
      let eff = busPass ?? c.off;
      const pkList = parkedByHalf.get(c.hf);
      if (pkList) {
        for (let k = 0; k < pkList.length; k++) {
          const p = pkList[k], f = p.s - c.s;
          if (f < -(p.len + c.len) / 2 - 2 || f > 26) continue;
          eff = Math.min(eff, p.off - p.w / 2 - (c.kind === 'scooter' ? 0.7 : 0.5) - c.w / 2);
          break;
        }
      }
      if (c.kind === 'scooter') eff = Math.max(eff, scooterMin(c, c.hf.type));   // 大道的機車閃車也不進禁行機車的內側車道
      const A = c.hf.P(Math.min(c.s + (busPass === null ? 8 : 3.5), c.go ? c.ts0 + 3 : c.ts), eff, tmpP);   // 開往原本停等點（c.go）時瞄準點在它前面，不能回頭瞄斜的停止線
      ax = A.x; az = A.z;
    }
    if (c.phase === 1 || (c.phase === 2 && c.path)) {
      c.pi = pathIndex(c.path, c.pi, c.x, c.z, c);
      ax = c.path[c.pi][0]; az = c.path[c.pi][1];
    }

    const braking = want < c.v - 0.4 || (c.v < 0.3 && want < 0.3);
    if (c.lcT > 0) c.lcT -= dt;
    const sig = c.phase === 1 ? c.sig : c.turn && c.phase === 0 && dist < 38 && !c.twoStage ? c.turn : c.lcT > 0 ? c.lcSig : null;
    if (c.phase === 0) c.sig = c.turn && !c.twoStage ? c.turn : null;
    ud.brake.visible = braking;
    const bl = (app.time + (c.id % 7) * 0.11) % 0.8 < 0.4;
    ud.L.visible = bl && (sig === 'L' || !!c.crash);
    ud.R.visible = bl && (sig === 'R' || !!c.crash);

    // 紅燈會重設禮讓時間；連續超過 45 秒視為死結，交由 unjam 處理。
    const heldT = c.heldT = hold ? (c.heldT || 0) + dt : 0;
    if (heldT > 45 && heldT - dt <= 45) STATS.deadHolds++;
    c.waiting = mustStop || (hold && heldT <= 45) || waitGate || yielding || c.react > 0 || !!c.lwHold;
    if (trafficTrace.enabled) {
      const reason = c.windowHold ? '號誌末段淨空' : c.sigHold ? '出口或橫向未清空' : hold ? '路口禮讓' : null;
      if (reason && reason !== c.traceWait) trafficTrace.add({ reason, time: app.time, id: c.id, node: c.hf.to.id });
      c.traceWait = reason;
    }
    if (yielding) { c.backT = 0; if (retreat) want = -0.8; }
    else if (c.backT > 0) { c.backT -= dt; want = -1.2; }
    else if (c.blockT > 2 && c.blockBy && (c.blockBy.parked || (c.blockBy.blockBy === c && c.id > c.blockBy.id))) { c.backT = 1.2; c.blockT = 0; if (!c.backAt) c.backAt = { x: c.x, z: c.z, n: 0 }; c.backAt.n++; }
    c.v += clamp(want - c.v, -9 * dt, c.acc * dt);
    const ox = c.x, oz = c.z, oh = c.h;
    const previous = Math.abs(c.v) > 1e-5 ? copyBody(prevBody, carBody(c)) : null;
    if (c.v > 0) {
      const limit = c.v * dt / (c.phase === 2 ? 0.62 : c.kind === 'scooter' ? 1.6 : 3.5);
      c.h += c.phase === 1 ? pathTurn(c, ax - c.x, az - c.z, c.v * dt)
        : clamp(angDiff(Math.atan2(ax - c.x, az - c.z), c.h), -limit, limit);
    }
    const nextFx = c.v ? Math.sin(c.h) : fx, nextFz = c.v ? Math.cos(c.h) : fz;
    c.x += nextFx * c.v * dt;
    c.z += nextFz * c.v * dt;
    let blk = null, reusedWarp = false;
    if (previous) {
      const margin = busPass === null ? 0.05 : 0.015;
      if (gapAt(c, c.x, c.z, c.h, previous, margin) < margin) {
        const who = blocker, wp = blockPed;
        if (trafficTrace.enabled && who && c.traceBlock !== who) {
          const other = carBody(who);
          trafficTrace.add({ reason: '阻止車輛接觸', time: app.time, id: c.id, kind: c.kind,
            from: [ox, oz, oh], proposed: [c.x, c.z, c.h], speed: c.v, phase: c.phase,
            other: { id: who.id, kind: who.kind, pose: [who.x, who.z, who.h], speed: who.v, phase: who.phase },
            previousGap: gap(previous, other), proposedGap: gap(carBody(c), other),
            candidates: carsNear(c.x, c.z, 11).length });
          c.traceBlock = who;
        }
        c.x = ox; c.z = oz; c.h = oh; c.v = 0; blk = who || true;
        if (busPass !== null && !who && !wp) {
          const off = c.lat, shift = clamp(busPass - off, -0.65 * dt, 0.65 * dt);
          const x = ox + shift * -cdTz, z = oz + shift * cdTx;
          if (Math.abs(shift) > 1e-5 && gapAt(c, x, z, oh, previous, margin) === Infinity) {
            c.x = x; c.z = z; blk = null; reusedWarp = true;
          }
        }
        if (wp && !c.crash) { c.crash = true; c.okT = 0; STATS.crashes++; }
      } else reusedWarp = true;
    }
    if (blk && blk !== true && !(c.backT > 0)) { c.blockT = (c.blockT || 0) + dt; c.blockBy = blk; STATS.blocks++; } else if (c.v > 0.5) { c.blockT = 0; c.blockBy = null; if (c.crash && (c.okT = (c.okT || 0) + dt) > 1) c.crash = c.okT = 0; }
    if (c.blockT > 3 && !c.crash && !c.blockBy.parked && Math.cos(c.h - c.blockBy.h) < 0.85) { c.crash = true; c.okT = 0; STATS.crashes++; }
    if (ud.reverse) ud.reverse.visible = c.v < -0.01; // 單車檢視與批次繪製共用倒車判斷
    if (arrived) {
      if (c.phase === 1) { c.pk = -1; track(c); targetExit(c); }
      else if (c.phase === 2) { c.phase = 3; c.v = 0; }   // 待轉先停住，綠燈後再按正常轉向進入新車道
      else if (!mustStop && !c.go && c.s < c.ts0 - 2.5) {
        // 先沿車道開到原停等點；出口堵住時仍須停在斜停止線前。
        if (!c.sigHold) { c.go = true; c.hold = false; const p = c.hf.P(c.ts0 + 3, c.off, tmpP); c.tx = p.x; c.tz = p.z; }
      } else if (!mustStop) c.hold = !proceed(c);
    } else c.hold = false;
    if (trafficTrace.enabled && (ox !== c.x || oz !== c.z)) {
      c.traceBlock = null;
      c.traceMove = { from: [ox, oz, oh], to: [c.x, c.z, c.h], speed: c.v, phase: c.phase };
    }
    const k16 = carGrid16.keyOf(c.x, c.z), k32 = carGrid32.keyOf(c.x, c.z);
    if (k16 !== c._k16) { carGrid16.remove(c, c._k16); c._k16 = carGrid16.add(c, k16); }
    if (k32 !== c._k32) { carGrid32.remove(c, c._k32); c._k32 = carGrid32.add(c, k32); }
    if (oh !== c.h) { c.fx = nextFx; c.fz = nextFz; }
    if (ox !== c.x || oz !== c.z || oh !== c.h) {
      if (reusedWarp) syncMesh(c, nextBody.x, nextBody.z, lastGapWry, nextBody.fx, nextBody.fz);
      else syncMesh(c);
    }
  }
  unjamT += stepDt;
  if (farDt && unjamT > 0.5) { unjamT = 0; unjam(); }
  retryTime -= stepDt;
  if (farDt && pendingCars.length && retryTime <= 0) {
    const kind = pendingCars.shift();
    let replacement = spawnCar(kind, range);
    if (replacement) retryMisses = 0;
    else if (++retryMisses >= 5) replacement = spawnCar(kind, 45);
    STATS.retries++;
    if (replacement) {
      const distance = Math.hypot(replacement.x - bg.x, replacement.z - bg.z);
      replacement.active = replacement.mesh.visible = distance < range;
      if (replacement.active) act.push(replacement);
      retryTime = 0.1;
    } else { pendingCars.push(kind); STATS.failures++; retryTime = 0.5; }
  }
}

function unjam() {
  const bad = new Set();
  const busB = app.school ? null : busBody();
  for (let ai = 0; ai < act.length; ai++) {
    const c = act[ai];
    if (c.parked) continue;
    c.stuckT = c.v < 0.2 && !c.waiting && c.phase !== 3 ? (c.stuckT || 0) + 0.5 : 0;
    if (c.stuckT > 14 && Math.hypot(c.x - bg.x, c.z - bg.z) > 30) bad.add(c);
    if (c.backAt && Math.hypot(c.x - c.backAt.x, c.z - c.backAt.z) > 8) c.backAt = null;
    if (c.backAt?.n >= 3) bad.add(c);
    if (c.blockT > 6 && c.blockBy && c.blockBy !== true && !c.blockBy.parked && c.blockBy.blockBy === c) { bad.add(c); bad.add(c.blockBy); }
    if (c.blockT > 6 && c.blockBy && c.blockBy !== true) {
      const ring = [c]; let o = c.blockBy;
      while (o && o !== true && !o.parked && o.blockT > 6 && !ring.includes(o) && ring.length < 8) { ring.push(o); o = o.blockBy; }
      if (o === c && ring.length > 2) for (const x of ring) bad.add(x);
    }
    let hit = null;
    const A = carBody(c), near = carsNear(c.x, c.z, 11);
    for (let i = 0; i < near.length; i++) {
      const o = near[i];
      if (o === c) continue;
      if (gap(A, carBody(o), -0.15) < -0.15) { hit = o; break; }
    }
    if (!hit && busB && Math.abs(bg.x - c.x) < 16 && Math.abs(bg.z - c.z) < 16 && gap(A, busB, -0.15) < -0.15) hit = true;
    if (hit) {
      if (trafficTrace.enabled && hit !== c.ovBy) {
        const describe = o => ({ id: o.id, kind: o.kind, pose: [o.x, o.z, o.h], speed: o.v, phase: o.phase, move: o.traceMove });
        trafficTrace.add({ reason: '車身重疊', time: app.time, car: describe(c),
          other: hit === true ? { kind: '玩家公車', pose: [bus.x, bus.z, bus.h] } : describe(hit),
          gap: gap(A, hit === true ? busB : carBody(hit)), candidates: carsNear(c.x, c.z, 11).length });
      }
      c.ovT = (c.ovBy === hit ? c.ovT || 0 : 0) + 0.5; c.ovBy = hit;
      if (c.ovT >= 1) { bad.add(c); if (hit !== true && !hit.parked) bad.add(hit); }
    } else { c.ovT = 0; c.ovBy = null; }
  }
  for (const c of bad) {
    const k = cars.indexOf(c);
    if (k < 0) continue;
    pendingCars.push(c.kind); STATS.removed++;
    releaseSlot(c);
    carGrid16.remove(c, c._k16);
    carGrid32.remove(c, c._k32);
    if (c.mesh.parent) c.mesh.parent.remove(c.mesh);
    cars.splice(k, 1);
    const active = act.indexOf(c);
    if (active >= 0) act.splice(active, 1);
  }
}