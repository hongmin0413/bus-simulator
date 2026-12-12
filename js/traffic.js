// 路上的其他車輛：小客車、計程車、小貨車、機車，以及路邊違停的車。全部在道路平面座標上沿路網（roadnet.js）移動，畫的時候才轉成世界座標
import { dims, EDGE, warp, warpH, clamp, rand, pick, angDiff, rightOf, DEPOT } from './config.js';
import { HALVES, laneAllows, laneFor, EXT_LANE, junctionPath, phaseState, clearanceWindow, yieldsTo, dualLeft, ringComing, lwaitPos, protectedLeft } from './roadnet.js';
import { FREEZE, THREE, scene, boxGeo, vcMat, winMat, mirrorStatic, mirrorGeo, mergeParts, wheelBoxes, wheelGeo, basic, lightFor, PHYS, OBSTACLES, lodStops } from './world.js';
import { app, bg, bus } from './state.js';
import { peds } from './peds.js';
import { SHAPES, busShape, body, gap, postGap } from './collide.js';

export const cars = [];   // 每一筆都有 kind、w（車寬）、len（車長），公車碰撞判定會用到；parked = true 是違停車
const parked = [];        // cars 裡違停的那幾台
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
  if (c.pref === 'split' && road.n > 1) return road.bounds[road.n - 1] + (road.name === 'L' ? 0.6 : 0.1);
  if (c.pref === 'mid') return road.lanes[road.n - 1];
  return road.half - EDGE - 0.75;
}

const CAR_COLORS = [0xc62828, 0x1565c0, 0xeeeeee, 0x424242, 0x2e7d32, 0x6a1b9a, 0xbdbdbd, 0x90a4ae, 0x212121];
const SCOOTER_COLORS = [0xd32f2f, 0x1976d2, 0xfafafa, 0x212121, 0xf57c00, 0x00897b, 0xec407a];
const JACKET_COLORS = [0x37474f, 0x5d4037, 0x1a237e, 0xfdd835, 0x558b2f, 0xad1457, 0xe0e0e0];
const GLASS = 0x22303c, DARK = 0x17181a, TAIL = 0x5a1010;
// 小客車／小貨車裡面坐的人（擋風玻璃是透明的，看得到司機與乘客）：座椅、椅背、身體、頭
const seatAt = (x, y0, z, shirt, arm = 0.38, hy = 0.3) => [[0.42, 0.1, 0.42, x, y0, z, 0x1c2128, 0.04], [0.42, 0.5, 0.08, x, y0 + 0.26, z - 0.22, 0x1c2128], [0.36, 0.36, 0.2, x, y0 + 0.22, z, shirt, 0.07], [0.2, 0.2, 0.2, x, y0 + 0.5, z, 0xe0b48f, 0.1], [0.22, 0.09, 0.22, x, y0 + 0.59, z - 0.012, 0x2a2018, 0.05], [0.04, 0.04, 0.03, x - 0.05, y0 + 0.52, z + 0.1, 0x14100c, 0.0145], [0.04, 0.04, 0.03, x + 0.05, y0 + 0.52, z + 0.1, 0x14100c, 0.0145],   // 頭是圓的，有頭髮與眼睛
  ...[1, -1].flatMap((sx) => [[0.07, 0.07, arm, x + sx * 0.2, y0 + hy, z + arm / 2 + 0.05, shirt, 0.03], [0.09, 0.09, 0.09, x + sx * 0.18, y0 + hy, z + arm + 0.08, 0xe0b48f, 0.045]])];   // 手臂與手：伸向方向盤
// 一般座椅（沒人坐也要有）與乘客：乘客的手放在腿上，不是握方向盤（使用者：轎車怎麼有兩個司機）
const seatBase = (x, y0, z) => [[0.42, 0.1, 0.42, x, y0, z, 0x1c2128, 0.04], [0.42, 0.5, 0.08, x, y0 + 0.26, z - 0.22, 0x1c2128, 0.03]];
const rider = (x, y0, z, shirt) => [[0.36, 0.36, 0.2, x, y0 + 0.22, z, shirt, 0.07], [0.2, 0.2, 0.2, x, y0 + 0.5, z, 0xe0b48f, 0.1], [0.22, 0.09, 0.22, x, y0 + 0.59, z - 0.012, 0x2a2018, 0.05], [0.04, 0.04, 0.03, x - 0.05, y0 + 0.52, z + 0.1, 0x14100c, 0.0145], [0.04, 0.04, 0.03, x + 0.05, y0 + 0.52, z + 0.1, 0x14100c, 0.0145],
  ...[1, -1].flatMap((sx) => [[0.07, 0.28, 0.07, x + sx * 0.21, y0 + 0.2, z + 0.02, shirt, 0.03], [0.09, 0.09, 0.09, x + sx * 0.15, y0 + 0.08, z + 0.18, 0xe0b48f, 0.045]])];
// 儀表板：淺灰色的台子，上面有兩個亮藍色的錶
const dashBoard = (x, y, z, w) => [[w, 0.16, 0.5, x, y, z, 0x5a626c, 0.05], [0.34, 0.1, 0.03, x + w * 0.28, y + 0.12, z - 0.2, 0x9ec9ee, 0.02], [0.2, 0.1, 0.03, x + w * 0.05, y + 0.12, z - 0.2, 0x9ec9ee, 0.02], [0.3, 0.04, 0.05, x - w * 0.3, y + 0.09, z - 0.18, 0x2a2f36, 0.015]];
// 方向盤（2026-12-08 使用者：轎車方向盤是圓的、不會這麼大，從前面幾乎看不到、側面才看得到）：圓環＋中心＋轉向柱，
// 盤面上緣往前倒 tilt（轎車約 25 度、貨車較平約 50 度），上緣低於儀表台、在儀表台後面。跟車輪併成同一個網格，不多一次繪製
const withSteer = (kind, g) => kind === 'scooter' ? g : mergeParts([g, ...(kind === 'truck' ? steerGeo(0.45, 1.4, 1.68, 0.2, 0.87) : steerGeo(0.45, 0.99, 0.33, 0.185, 0.44))].map((q) => [q]));
function steerGeo(x, y, z, r, tilt) {
  const col = (g, c) => { g = g.toNonIndexed(); const n = g.attributes.position.count, a = new Float32Array(n * 3), k = new THREE.Color(c); for (let i = 0; i < n; i++) k.toArray(a, i * 3); g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g; };
  const rim = col(new THREE.TorusGeometry(r, 0.016, 6, 20), 0x2a2f36);
  const hub = col(new THREE.CylinderGeometry(0.05, 0.05, 0.05, 10).rotateX(Math.PI / 2), 0x3a4049);
  const spoke = col(new THREE.BoxGeometry(r * 2, 0.03, 0.02), 0x2a2f36);
  const column = col(new THREE.CylinderGeometry(0.025, 0.025, 0.3, 6).rotateX(Math.PI / 2).translate(0, 0, 0.15), 0x1c2128);
  return [rim, hub, spoke, column].map((g) => g.rotateX(tilt).translate(x, y, z));
}
const flasher = basic(0x6a4a00);      // 違停車的雙黃燈，全部共用一個材質一起閃
const brakeLit = basic(0xff2a1a);     // 亮起的煞車燈
const blinkLit = basic(0xffb000);     // 亮起的方向燈
const geoCache = {};                  // 同車種同顏色共用幾何體
const cached = (key, make) => (geoCache[key] ||= make());

// 車窗與車頂（2026-12-01 使用者：車窗不是一大片、窗戶上緣是圓弧的）：用側面輪廓（z 往前、y 往上）做。
// 車頂與前後擋風玻璃是輪廓沿 x 拉出來的帶子；兩側是一片有窗洞的側框（A、B、C 柱與車頂邊），窗洞裡放玻璃，窗的上角是圓弧
const glassDS = winMat.clone(); glassDS.side = THREE.DoubleSide;
const paintMats = {}, paintMat = (c) => (paintMats[c] ||= new THREE.MeshLambertMaterial({ color: c, side: THREE.DoubleSide }));
// 圓角：pts 的每個角用半徑 rs[i] 的圓弧（0 是直角）；closed 是封閉多邊形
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
// 多邊形切掉一條直線外面的部分：留下 (p − q)·nrm ≥ 0 的那一側
const clipHalf = (poly, q, nrm) => { const f = (p) => (p[0] - q[0]) * nrm[0] + (p[1] - q[1]) * nrm[1], out = []; for (let i = 0; i < poly.length; i++) { const p = poly[i], r = poly[(i + 1) % poly.length], fp = f(p), fr = f(r); if (fp >= 0) out.push(p); if ((fp >= 0) !== (fr >= 0)) { const t = fp / (fp - fr); out.push([p[0] + (r[0] - p[0]) * t, p[1] + (r[1] - p[1]) * t]); } } return out; };
// 側面形狀（z, y）放到車身座標：形狀的 X = −z，擠出方向是 +x（從 x0 開始）
const toSide = (x0) => new THREE.Matrix4().set(0, 0, 1, x0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 0, 1);
const shapeOf = (poly) => new THREE.Shape(poly.map(([z, y]) => new THREE.Vector2(-z, y)));
function sideFrame(outline, holes, x0, depth) { const sh = shapeOf(outline); for (const h of holes) sh.holes.push(new THREE.Path(h.map(([z, y]) => new THREE.Vector2(-z, y)))); return new THREE.ExtrudeGeometry(sh, { depth, bevelEnabled: false, curveSegments: 1 }).applyMatrix4(toSide(x0)); }
const sidePane = (poly, x) => new THREE.ShapeGeometry(shapeOf(poly)).applyMatrix4(toSide(x));
// 輪廓（從前往後、上面那一側）沿 x 從 x0 拉到 x1 的帶子，法線朝外（上、前、後）
function sweepX(pts, x0, x1) {
  const pos = [], uv = [], L = [0]; for (let i = 1; i < pts.length; i++) L.push(L[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const tot = L.at(-1) || 1;
  for (let i = 0; i + 1 < pts.length; i++) {
    const [z1, y1] = pts[i], [z2, y2] = pts[i + 1], v1 = L[i] / tot, v2 = L[i + 1] / tot;
    pos.push(x0, y1, z1, x1, y1, z1, x1, y2, z2, x0, y1, z1, x1, y2, z2, x0, y2, z2); uv.push(0, v1, 1, v1, 1, v2, 0, v1, 1, v2, 0, v2);
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.computeVertexNormals(); return g;
}
// 轎車的上半部（車頂、前後擋風玻璃、兩側窗框與車窗）：B 是窗下緣（腰線）高度
function sedanTop() {
  const B = 1.02, W0 = [1.0, B], RF = [0.16, 1.55], RR = [-0.98, 1.55], R0 = [-1.55, B], N = 6;
  const prof = roundPath([W0, RF, RR, R0], [0, 0.32, 0.36, 0], false, N);   // 0：擋風玻璃下緣；1～N+1：前面圓角；N+2～2N+2：後面圓角；最後：後擋玻璃下緣
  const roof = prof.slice(1, 2 * N + 3), wind = [prof[0], prof[1]], rear = [prof[2 * N + 2], prof.at(-1)];
  // 窗洞：A 柱線往內 0.07、車頂往下 0.07、C 柱線往內 0.1、窗下緣比腰線高 0.05；B 柱在 z −0.32 ～ −0.22（對齊前後門的門縫）
  const inward = (P, Q, d) => { const dx = Q[0] - P[0], dy = Q[1] - P[1], l = Math.hypot(dx, dy); let n = [-dy / l, dx / l]; if ((-0.3 - P[0]) * n[0] + (1.25 - P[1]) * n[1] < 0) n = [-n[0], -n[1]]; return [[P[0] + n[0] * d, P[1] + n[1] * d], n]; };
  let win = [[3, B + 0.05], [3, 3], [-3, 3], [-3, B + 0.05]];
  for (const [P, Q, d] of [[W0, RF, 0.07], [RF, RR, 0.07], [RR, R0, 0.1]]) { const [q, n] = inward(P, Q, d); win = clipHalf(win, q, n); }
  const rnd = (poly) => roundPath(poly, poly.map((p) => (p[1] > 1.3 ? 0.16 : 0.025)), true, 5);
  const front = rnd(clipHalf(win, [-0.22, 0], [1, 0])), back = rnd(clipHalf(win, [-0.32, 0], [-1, 0]));
  return { roof: sweepX(roof, -0.87, 0.87), glass: [sweepX(wind, -0.84, 0.84), sweepX(rear, -0.84, 0.84)], frames: [sideFrame(prof, [front, back], 0.82, 0.05), sideFrame(prof, [front, back], -0.87, 0.05)], panes: [front, back].flatMap((w) => [sidePane(w, 0.845), sidePane(w, -0.845)]) };
}
// 小貨車駕駛室的兩側窗框與車門窗（前上角圓弧）、擋風玻璃與後窗
function truckTop() {
  const outline = roundPath([[2.5, 1.225], [2.02, 1.88], [1.05, 1.88], [1.05, 1.225]], [0, 0.14, 0.04, 0], true, 6);   /* 2026-12-01 使用者：車頭也要斜，跟車門窗前緣一樣斜（上面往後縮 0.48） */
  // 車門窗（2026-12-01 使用者：貨車窗戶不會完全是方的）：上短下長的梯形、前緣往後斜，四個角都是圓角
  const win = roundPath([[2.36, 1.34], [2.04, 1.78], [1.2, 1.78], [1.2, 1.34]], [0.06, 0.12, 0.08, 0.06], true, 6);   /* 2026-12-01 使用者：上短下長的圓弧梯形，前緣是斜的；比側面窗框小一圈（四周約留 0.1～0.14） */
  const rr = (w, h, r) => { const sh = new THREE.Shape(), x = w / 2, y = h / 2; sh.moveTo(-x + r, -y); sh.lineTo(x - r, -y); sh.absarc(x - r, -y + r, r, -Math.PI / 2, 0); sh.lineTo(x, y - r); sh.absarc(x - r, y - r, r, 0, Math.PI / 2); sh.lineTo(-x + r, y); sh.absarc(-x + r, y - r, r, Math.PI / 2, Math.PI); sh.lineTo(-x, -y + r); sh.absarc(-x + r, -y + r, r, Math.PI, 1.5 * Math.PI); return new THREE.ShapeGeometry(sh, 6); };
  return { frames: [sideFrame(outline, [win], 0.9, 0.05), sideFrame(outline, [win], -0.95, 0.05)], panes: [sidePane(win, 0.925), sidePane(win, -0.925)], wind: rr(1.66, 0.7, 0.12).rotateX(-Math.atan2(0.48, 0.655)).translate(0, 1.55, 2.27), back: rr(1.1, 0.36, 0.06).translate(0, 1.6, 0.995) };
}

// 區域 +z 為車頭、+x 為左側。整台車合併成一個幾何體，只要畫一次；
// 煞車燈與方向燈是另外的小零件，平常不顯示（不用畫），亮的時候才顯示
export function buildMesh(kind, flashing) {   // export：測試時在主控台單獨拿一台車出來看
  const K = KINDS[kind], hl = K.len / 2, hw = K.w / 2;
  const paint = kind === 'scooter' ? pick(SCOOTER_COLORS) : kind === 'taxi' ? 0xf7c600 : kind === 'truck' ? 0x1e5aa8 : pick(CAR_COLORS);
  const extra = kind === 'scooter' ? Math.floor(rand(0, 4)) : 0;
  const shape = (mk) => {
    if (kind === 'scooter') return mk([
      [0.5, 0.55, 1.5, 0, 0.6, 0, paint, 0.18],                               // 車身
      [0.16, 0.3, 1.4, 0, 0.5, 0, DARK, 0.06], [0.08, 0.52, 0.08, 0, 1.1, 0.66, DARK, 0.035], [0.66, 0.05, 0.05, 0, 1.36, 0.66, DARK, 0.025],   // 前叉與把手（讓兩邊的後照鏡柱子與騎士的手有地方接，不再浮在半空）
                                     // 前後輪之間的踏板與底盤
      [0.5, 0.75, 0.42, 0, 1.25, -0.15, JACKET_COLORS[(extra * 3 + paint) % 7], 0.14, 'y-'],   // 騎士
      [0.34, 0.34, 0.36, 0, 1.82, -0.12, SCOOTER_COLORS[(extra + paint) % 7], 0.17],       // 安全帽（圓的）
      [0.26, 0.1, 0.04, 0, 1.8, 0.07, 0x1b2733, 0.04],                                 // 安全帽的面罩
      ...[1, -1].flatMap((sx) => [[0.09, 0.09, 0.78, sx * 0.24, 1.38, 0.2, JACKET_COLORS[(extra * 3 + paint) % 7], 0.04], [0.1, 0.1, 0.1, sx * 0.26, 1.34, 0.62, 0xe0b48f, 0.05]]),   // 騎士的手臂與握把上的手
      [0.2, 0.1, 0.08, 0, 0.8, -0.74, TAIL, 0.04], [0.2, 0.14, 0.09, 0, 0.98, 0.76, 0xf3f0dc, 0.06],      // 尾燈、單顆頭燈（機車沒有倒車燈）
      ...[1, -1].flatMap((sx) => [[0.03, 0.2, 0.03, sx * 0.2, 1.46, 0.64, DARK, 0.012], [0.16, 0.03, 0.03, sx * 0.27, 1.55, 0.63, DARK, 0.012], [0.17, 0.12, 0.03, sx * 0.36, 1.57, 0.62, DARK, 0.05]]),   // 後照鏡：從把手往上、再往外伸出去（鏡子比把手握把還外面、也更高，正常機車的後照鏡會突出來；使用者）   // 後照鏡的支架與鏡殼
          ]);
    if (kind === 'truck') return mk([
      [1.9, 0.75, 1.5, 0, 0.85, 1.75, paint, 0.2, 'z-,y+'], [1.9, 0.15, 1.0, 0, 1.95, 1.5, paint, 0.07, 'y-'], [1.9, 0.65, 0.1, 0, 1.55, 1.05, paint],   /* 車頂往後縮到 z 2.0（車頭上半是斜的）；原本前面兩根直柱拿掉（側框就是斜的 A 柱） */   // 車頭（駕駛艙是空的，擋風玻璃另外用透明的）
      ...[1, -1].flatMap((sx) => [[0.02, 0.75, 0.03, sx * 0.955, 0.85, 1.05, 0x0c0d0f], [0.02, 0.75, 0.03, sx * 0.955, 0.85, 2.3, 0x0c0d0f], [0.03, 0.04, 0.2, sx * 0.96, 1.0, 1.7, 0x9aa0a6], [0.14, 0.1, 0.08, sx * 1.08, 1.5, 2.28, 0x14171c, 0.03], [0.14, 0.04, 0.05, sx * 0.99, 1.47, 2.28, 0x14171c]]),   // 車門縫、門把、後照鏡（加一小段撐桿接到車門）
      ...seatAt(0.45, 1.3, 1.35, 0x3b5b8c, 0.22, 0.12), ...dashBoard(0, 1.42, 2.08, 1.7),   /* 車頭上半改斜後，座位、儀表台、方向盤往後挪，不會穿出擋風玻璃 */
      [1.96, 0.08, 3.5, 0, 0.76, -0.8, 0x3d434b], ...[0.5, -0.5].map((x) => [0.12, 0.12, 3.6, x, 0.66, -0.8, DARK]),   // 貨斗：平的底板（架在兩根大樑上）；2026-12-01 使用者：檢查貨車合理性（原本是一整塊圓角實心塊）
      ...[1, -1].flatMap((sx) => [[0.05, 0.42, 3.5, sx * 0.975, 1.01, -0.8, 0x2f6fbf, 0.015], [0.07, 0.04, 3.5, sx * 0.975, 1.22, -0.8, 0x24589a, 0.015], [0.07, 0.03, 3.5, sx * 0.975, 1.0, -0.8, 0x24589a]]), [1.96, 0.42, 0.05, 0, 1.01, -2.525, 0x2f6fbf, 0.015], [1.96, 0.42, 0.05, 0, 1.01, 0.925, 0x2f6fbf, 0.015],   // 兩側與車尾的欄板、前面的擋板（上緣與中間各一條補強）
      [1.9, 0.3, 4.6, 0, 0.45, 0, DARK, 0.1],    // 底盤
      [0.3, 0.14, 0.08, 0.8, 0.5, -hl + 0.02, TAIL, 0.04], [0.3, 0.14, 0.08, -0.8, 0.5, -hl + 0.02, TAIL, 0.04],
      [0.28, 0.14, 0.08, 0.55, 0.62, -hl + 0.02, 0xcfd2d6, 0.04], [0.28, 0.14, 0.08, -0.55, 0.62, -hl + 0.02, 0xcfd2d6, 0.04],   // 倒車燈（白色，在尾燈內側）
      [0.32, 0.18, 0.09, 0.75, 0.95, 2.5, 0xf3f0dc, 0.045], [0.32, 0.18, 0.09, -0.75, 0.95, 2.5, 0xf3f0dc, 0.045],   // 頭燈
    ]);
    return mk([
      // 轎車：引擎蓋與行李廂是實心的，中間乘客艙是空的（地板低、窗下是薄門板），玻璃另外用透明的，看得到裡面的人（使用者：都是轎車，地板不用太高）
      [1.9, 0.6, hl - 0.85, 0, 0.72, (hl + 0.85) / 2, paint, 0.2, 'z-'], [1.9, 0.6, hl - 1.35, 0, 0.72, -(hl + 1.35) / 2, paint, 0.2, 'z+'], [1.9, 0.1, 2.2, 0, 0.5, -0.25], [0.05, 0.5, 2.2, 0.925, 0.77, -0.25, paint], [0.05, 0.5, 2.2, -0.925, 0.77, -0.25, paint],   /* 車頂、柱子、車窗在 sedanTop()（圓弧的） */
      [1.5, 0.36, 0.08, 0, 1.2, -0.98, 0x1c2128],   /* 後座椅背後面的隔板：不可以高過後擋玻璃（圓弧車頂之後原本的高度會從玻璃穿出去） */ ...dashBoard(0, 1.1, 0.68, 1.6),
      // 車門縫、門把、後照鏡（一般汽車的樣子）
      ...[1, -1].flatMap((sx) => [[0.02, 0.52, 0.03, sx * 0.955, 0.78, 0.85, 0x0c0d0f], [0.02, 0.52, 0.03, sx * 0.955, 0.78, -0.25, 0x0c0d0f], [0.02, 0.52, 0.03, sx * 0.955, 0.78, -1.15, 0x0c0d0f], [0.03, 0.04, 0.2, sx * 0.96, 0.92, 0.5, 0x9aa0a6], [0.03, 0.04, 0.2, sx * 0.96, 0.92, -0.6, 0x9aa0a6], [0.14, 0.1, 0.08, sx * 1.08, 1.07, 0.8, paint, 0.03], [0.14, 0.04, 0.05, sx * 0.99, 1.04, 0.8, paint]]),
      ...seatAt(0.45, 0.76, 0.0, 0x3b5b8c, 0.22, 0.24),   /* 手握方向盤左右兩側（方向盤在 steerGeo） */
      ...seatBase(-0.45, 0.76, 0.0), ...(paint % 2 ? rider(-0.45, 0.76, 0.0, 0xc45b3a) : []),   // 副駕駛座一定有，有些車上有人
      ...seatBase(0.45, 0.76, -0.85), ...seatBase(-0.45, 0.76, -0.85), ...(paint % 3 === 0 ? rider(0.45, 0.76, -0.85, 0x7a8fa6) : []), ...(paint % 5 === 0 ? rider(-0.45, 0.76, -0.85, 0x6b8f71) : []),   // 後排兩個座位（轎車四個座位），偶爾有人，
      [1.94, 0.2, K.len + 0.06, 0, 0.38, 0, DARK, 0.09],                                                                             // 保險桿與底盤
      [0.4, 0.16, 0.08, 0.62, 0.85, -hl + 0.02, TAIL, 0.04], [0.4, 0.16, 0.08, -0.62, 0.85, -hl + 0.02, TAIL, 0.04],   // 尾燈（沒亮的時候是暗紅色）
      [0.2, 0.12, 0.08, 0.25, 0.82, -hl + 0.02, 0xcfd2d6, 0.04], [0.2, 0.12, 0.08, -0.25, 0.82, -hl + 0.02, 0xcfd2d6, 0.04],   // 倒車燈（白色，在車尾中間）
      [0.4, 0.14, 0.08, 0.62, 0.85, hl - 0.02, 0xf3f0dc, 0.04], [0.4, 0.14, 0.08, -0.62, 0.85, hl - 0.02, 0xf3f0dc, 0.04],   // 頭燈（車頭上緣）
      ...(kind === 'taxi' ? [[0.5, 0.18, 0.25, 0, 1.64, -0.4, 0xf5f5f5, 0.04]] : []),   // 車頂燈
    ]);
  };
  // 2026-12-04 效能：車身有近、遠兩種細節。圓角方塊一台車上萬個三角形，遠處（LOD_D 以外）換成直角方塊的版本，看起來幾乎一樣
  const key = kind + paint + extra, geo = cached(key, () => shape(boxGeo)), lo = cached('lo' + key, () => shape((p) => boxGeo(p, 0)));
  const m = new THREE.Mesh(geo, vcMat);
  m.userData.lod = [geo, lo];
  {   // 圓形輪子（外側加淺色輪圈）
    const wl = cached('wl' + kind, () => kind === 'scooter' ? ([[0.26, 0.14, 0, 0.26, 0.9, 0x0c0d0f], [0.26, 0.14, 0, 0.26, -0.9, 0x0c0d0f], [0.15, 0.17, 0, 0.26, 0.9, 0xc9ced6], [0.15, 0.17, 0, 0.26, -0.9, 0xc9ced6]]) : kind === 'truck' ? ([[0.8, 0.26, 0.88, 0.34, 1.6], [0.8, 0.26, -0.88, 0.34, 1.6], [0.8, 0.26, 0.88, 0.34, -1.5], [0.8, 0.26, -0.88, 0.34, -1.5]].map(([r, w, x, y, z]) => [0.34, w, x, y, z, 0x0c0d0f]).concat([[0.88, 1.6], [-0.88, 1.6], [0.88, -1.5], [-0.88, -1.5]].map(([x, z]) => [0.21, 0.28, x + Math.sign(x) * 0.01, 0.34, z, 0xc9ced6]))) : ([[0.86, 1.35], [-0.86, 1.35], [0.86, -1.35], [-0.86, -1.35]].flatMap(([x, z]) => [[0.31, 0.24, x, 0.31, z, 0x0c0d0f], [0.19, 0.26, x + Math.sign(x) * 0.005, 0.31, z, 0xc9ced6]])));
    const wh = cached('wh' + kind, () => withSteer(kind, wheelGeo(wl))), whm = new THREE.Mesh(wh, vcMat);
    // 遠版（LOD_D 外）：輪子 8 面（只有幾個像素寬）、不含車內的方向盤（隔著車窗遠看不到）
    whm.userData.far = cached('whlo' + kind, () => wheelGeo(wl, 8));
    m.add(whm);
  }
  if (kind === 'truck') {   // 駕駛室：兩側窗框＋車門窗、擋風玻璃、後窗（原本是一整塊玻璃方塊）
    const t = cached('top' + kind, truckTop), pm = paintMat(paint);   // 2026-12-02 渲染優化：窗框併成一個、玻璃併成一個（同種車共用）
    m.add(new THREE.Mesh(cached('frM' + kind, () => mergeParts(t.frames.map((g) => [g]))), pm));
    { const gl = new THREE.Mesh(cached('glM' + kind, () => mergeParts([...t.panes, t.wind, t.back].map((g) => [g]))), glassDS); gl.renderOrder = 2; m.add(gl); }
  } else if (kind !== 'scooter') {   // 轎車、計程車：圓弧車頂、前後擋風玻璃、兩側窗框與前後門各一片車窗
    const t = cached('top' + kind, sedanTop), pm = paintMat(paint);   // 2026-12-02 渲染優化：車頂與窗框併成一個、玻璃併成一個（同種車共用）
    m.add(new THREE.Mesh(cached('frM' + kind, () => mergeParts([t.roof, ...t.frames].map((g) => [g]))), pm));
    { const gl = new THREE.Mesh(cached('glM' + kind, () => mergeParts([...t.glass, ...t.panes].map((g) => [g]))), glassDS); gl.renderOrder = 2; m.add(gl); }
  }
  {   // 後照鏡的鏡面（朝車尾、有天空與路面的反射）：轎車、小貨車、機車都有
    const mgeo = cached('mirg', () => mirrorGeo(0.12, 0.08, 0.012)), pos = kind === 'scooter' ? [[0.36, 1.57, 0.603], [-0.36, 1.57, 0.603]] : kind === 'truck' ? [[1.08, 1.5, 2.355], [-1.08, 1.5, 2.355]] : [[1.08, 1.07, 0.76], [-1.08, 1.07, 0.76]];
    m.add(new THREE.Mesh(cached('mirM' + kind, () => mergeParts(pos.map(([x, y, z]) => [mgeo, new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, Math.PI, 0)), new THREE.Vector3(-1, 1, 1))]))), mirrorStatic));   // 兩面鏡子併成一個（2026-12-02 渲染優化）
  }
  if (kind !== 'scooter') {   // 雨刷（所有有擋風玻璃的車都有，雨刷開著的時候一起擺）：貼在擋風玻璃前面下緣，平常橫躺
    // 轎車的雨刷跟大客車不一樣：兩支細細的、前後兩支長短不同（駕駛側比較長），支點在擋風玻璃下緣偏中間，平常斜斜躺著、尖端朝副駕駛側（不是大客車那種朝左），不會動（按鈕只控制開的那台）
    const wz = kind === 'truck' ? 2.52 : 1.04, wy = kind === 'truck' ? 1.22 : 1.05, big = kind === 'truck' ? 1.3 : 1.0;
    const wiperOf = (len, detail = 2) => boxGeo([[0.05, 0.05, 0.035, 0, 0, 0, 0x1c2026, 0.02], [0.02, 0.4 * len * big, 0.016, 0, 0.2 * len * big, 0.003, 0x3a4048, 0.008], [0.035, 0.05, 0.026, 0, 0.38 * len * big, -0.008, 0x14171b, 0.012], [0.026, 0.66 * len * big, 0.014, 0, 0.4 * len * big, -0.02, 0x08090b, 0.006]], detail);   // 臂（灰）＋橡皮刷（黑）兩段
    const g1 = cached('wiperA' + kind, () => wiperOf(1)), g2 = cached('wiperB' + kind, () => wiperOf(0.82));
    const f1 = cached('wiperAlo' + kind, () => wiperOf(1, 0)), f2 = cached('wiperBlo' + kind, () => wiperOf(0.82, 0));   // 遠版雨刷直角（幾公分粗，遠看不出圓角；圓角版一支 1100 個三角形）
    m.userData.wipers = [[0.5, g1, 1.5, f1], [-0.12, g2, 1.47, f2]].map(([x, g, rz, fg]) => { const wp = new THREE.Mesh(g, vcMat); wp.position.set(x, wy, wz); wp.rotation.z = rz; wp.userData.far = fg; m.add(wp); return wp; });
  }
  {   // 2026-12-07 效能：輪子、雨刷不會動（只有玩家的公車雨刷會擺），跟車身（都是 vcMat）合併成一個網格；遠近細節各一份，同款同色共用。
    // 車窗框（雙面材質）、玻璃、後照鏡面、煞車燈與方向燈（會開關）、雙黃燈（會閃）材質不同，照舊分開
    const statics = m.children.filter((o) => o.material === vcMat);
    const merge = (body, farOnes) => mergeParts([[body], ...statics.map((o) => { o.updateMatrix(); return [farOnes ? o.userData.far ?? o.geometry : o.geometry, o.matrix.clone()]; })]);
    const hi = cached('pk' + key, () => merge(geo)), far = cached('pklo' + key, () => merge(lo, true));
    for (const o of statics) m.remove(o);
    m.geometry = hi; m.userData.lod = [hi, far]; delete m.userData.wipers;
  }
  if (flashing) {
    {   // 雙黃燈：左右兩個燈各自一顆（跟轎車尾燈、頭燈同位置同大小），車頭車尾共四顆，不是一整條
      const fx = kind === 'truck' ? 0.8 : kind === 'scooter' ? 0.22 : 0.62, fw = kind === 'truck' ? 0.3 : kind === 'scooter' ? 0.14 : 0.4, fy = kind === 'truck' ? 0.5 : kind === 'scooter' ? 0.8 : 0.85;
      m.add(new THREE.Mesh(cached('f' + kind, () => boxGeo([fx, -fx].flatMap((x) => [hl, -hl].map((z) => [fw, 0.16, 0.1, x, fy, z + Math.sign(z) * 0.005, 0, 0.05])))), flasher));
    }
    return fixMatrices(m);
  }
  const lampY = kind === 'scooter' ? 0.8 : kind === 'truck' ? 0.5 : 0.85, lampX = kind === 'scooter' ? 0 : kind === 'truck' ? 0.8 : 0.7;
  const part = (key, parts, mat) => {
    const p = new THREE.Mesh(cached(key + kind, () => boxGeo(parts)), mat);
    p.visible = false;
    m.add(p);
    return p;
  };
  const back = kind === 'scooter' ? -0.78 : -hl - 0.02;
  m.userData.brake = part('b', kind === 'scooter' ? [[0.22, 0.12, 0.08, 0, lampY, back + 0.02, 0, 0.04]] : [[0.42, 0.18, 0.08, lampX, lampY, back + 0.02, 0, 0.04], [0.42, 0.18, 0.08, -lampX, lampY, back + 0.02, 0, 0.04]], brakeLit);
  // 方向燈：車頭與車尾的同一側各一顆
  for (const [side, s] of [['L', 1], ['R', -1]]) {
    const x = s * (kind === 'scooter' ? 0.22 : hw - 0.1);
    m.userData[side] = part(side, [[0.16, 0.14, 0.1, x, lampY, back + 0.02, 0, 0.05], [0.16, 0.14, 0.1, x, lampY - (kind === 'scooter' ? -0.25 : 0.05), -back - 0.02, 0, 0.05]], blinkLit);
  }
  return fixMatrices(m);
}
// 行駛中只移動車根節點；燈以 visible 開關，窗、鏡和燈的局部姿態固定。
// #22：車根節點也只在 syncMesh 改姿態時算世界矩陣；每格的全場景更新跳過整台車，範圍外凍結、停住的車不再每格走訪
function fixMatrices(m) {
  for (const part of m.children) {
    part.updateMatrix();
    part.matrixAutoUpdate = false;
  }
  m.matrixAutoUpdate = m.matrixWorldAutoUpdate = !FREEZE;
  return m;
}
const tmp = {};
// 依離公車的距離換車身細節（refreshActive 每 0.2 秒呼叫）
const LOD_D = 65;   // 2026-12-09 45 → 65（使用者：總站看遠車道 50～60 m 的機車要有圓弧）；同時遠版拿掉圓角雨刷、輪子 8 面、不含方向盤來抵銷
function setLod(c, d) {
  const l = c.mesh.userData.lod; if (!l) return;
  const g = l[d < (c.mesh.geometry === l[0] ? LOD_D + 5 : LOD_D) ? 0 : 1];
  if (c.mesh.geometry !== g) c.mesh.geometry = g;
}
function syncMesh(c) {
  warp(c.x, c.z, tmp);
  c.mesh.position.set(tmp.x, 0, tmp.z);
  c.mesh.rotation.y = warpH(c.x, c.z, c.h);
  if (FREEZE) { c.mesh.updateMatrix(); c.mesh.updateMatrixWorld(true); }
}

// 車輛在路網上的位置：c.hf 是目前所在（或剛要開上）的半邊，c.s、c.lat 是車身中心沿半邊的距離與離中線往右多遠（每步投影更新），
// c.lane 是車道（由內往外，-1 是左轉延伸車道），c.off 是目標車道中心離中線多遠。
// phase 0：沿半邊開往路口前的停等點；phase 1：沿 c.path 穿過路口開到下一個半邊的入口
// phase 2：機車兩段式左轉，先直行到待轉區；phase 3：在待轉區等橫向綠燈
const projTmp = {};
function track(c) {   // 更新 c.s、c.lat
  c.hf.project(c.x, c.z, c.pk ?? -1, projTmp);
  c.s = projTmp.s; c.lat = projTmp.lat; c.pk = projTmp.k;
}
// c.ts：停等點（車頭剛好停在停止線前；大道內側車道的停止線比停等區那條車道前面；停止線斜過去的車道比較後面）。
// c.ts0：停止線斜之前的停等點。可以走的時候先直直開到這裡才進路口（路口路線從這裡開始算、算在路口裡），路權判斷跟停止線沒斜時一樣
function stopTargets(c) {
  const h = c.hf, sc = c.kind === 'scooter', s = Math.min(c.s ?? 0, h.len);
  c.ts = Math.max(s, h.stopS(sc, c.lane) - 0.6 - c.len / 2);
  c.ts0 = Math.max(c.ts, h.stopBase(sc, c.lane) - 0.6 - c.len / 2);
  c.go = false;
}
function targetExit(c) {
  const h = c.hf;
  stopTargets(c);
  const p = h.P(c.ts, c.off); c.tx = p.x; c.tz = p.z;
  c.phase = 0; c.path = null;
  if (c.preview) c.preview.hout = null;
  c.windowHold = false; c.sigHold = false; c.hold = false; c.holdT = 0;
  planNext(c);
}
// 一開上這段路就先決定下個路口要往哪走（真的駕駛也是早就知道要轉彎）：要左轉的會提前打方向燈、換到該走的車道
function planNext(c) {
  const h = c.hf, ex = h.exits;
  // 機車在大道（禁行機車）不能從外側車道直接左轉，沒有待轉區的路口就不左轉
  const ok = c.kind === 'scooter' && h.type.name === 'L' && !h.turnBox ? ex.filter((x) => x.turn !== 'L') : ex;
  let pickExit = pick(ok.length ? ok : ex);
  const straight = ok.find((x) => x.turn === 'S');
  if (straight && Math.random() < 0.5) pickExit = straight;
  setTurn(c, pickExit);
  c.changeAt = rand(32, 58);   // 離停等點多遠時開始變換車道
}
function setTurn(c, ex) {
  const h = c.hf;
  c.next = ex.half;
  c.turn = ex.turn === 'S' ? null : ex.turn;
  c.twoStage = ex.turn === 'L' && c.kind === 'scooter' && !!h.turnBox;   // 機車在有待轉區的路口（有號誌、兩條路都至少兩線）左轉要兩段式
  const t = ex.turn;
  if (c.kind === 'scooter' || c.twoStage) c.wantLane = Math.max(0, c.lane);
  else if (h.to.rb || !laneAllows(h, c.lane, t)) { const l = laneFor(h, t); c.wantLane = l === -2 ? Math.max(0, c.lane) : l; }
  else c.wantLane = c.lane;
}
// 開上半邊 hout 的第 lane 個車道：沿 junctionPath 穿過路口
function enterRoad(c, hout, lane) {
  const hin = c.hf;
  c.lwH = null; c.lwHold = false;   // 左彎待轉區狀態由 proceed 重新設（回收再用的車不能帶著上一次的）
  const outLane = Math.max(0, Math.min(lane, hout.type.n - 1)), offOut = laneOff(c, hout, outLane), sTo = Math.min(hout.sIn + 3, hout.len / 2);
  c.path = c.phase === 3 ? (() => { const B = hout.P(sTo, offOut), o = []; for (let k = 1; k <= 6; k++) o.push([c.x + (B.x - c.x) * k / 6, c.z + (B.z - c.z) * k / 6]); return o; })()
    : junctionPath(hin, c.off, c.s, hout, offOut, sTo);
  c.pi = 0; c.node = hin.to; c.phase = 1; c.hin = hin;   // hin：路口裡還要知道從哪條路進來（無號誌路口的路權）
  c.hf = hout; c.lane = outLane; c.off = offOut; c.pk = -1;
  const last = c.path.at(-1); c.tx = last[0]; c.tz = last[1];
}
const travelDir = (c) => { const h = c.hf; return { x: -h.armIn.u.x, z: -h.armIn.u.z }; };   // 開進路口的方向
// 左轉前看對向有沒有直行或右轉的車正要通過路口；有就先等
function oncoming(c) {
  const opp = c.hf.armIn.opp, n = c.hf.to, d = travelDir(c);
  for (const o of act) {
    if (o.parked || o === c) continue;
    if (o.phase === 0 && opp && o.hf === opp.in) {
      // 對向還沒進路口的車：正在開過來、離停止線 30 公尺內、而且不是也要左轉
      if (o.v > 1.5 && o.turn !== 'L' && Math.hypot(o.tx - o.x, o.tz - o.z) < 30) return true;
    } else if (o.phase === 1 && o.node === n) {
      if (o.fx * d.x + o.fz * d.z < -0.7) return true;   // 已經在路口裡、迎面而來的車
    }
  }
  return false;
}
// 路口裡面有沒有橫向（跟自己方向不平行）的車正在通過
function busyCross(c, d = travelDir(c)) {
  const n = c.hf.to;
  for (const o of carsNear(n.x, n.z, 40)) {   // 效能：只看路口附近的車（以前每次掃全部啟用中的車）
    if (o === c || o.parked || !o.active || o.phase !== 1 || o.node !== n || (o.lwHold && o.v < 0.2)) continue;
    if (Math.abs(o.fx * d.x + o.fz * d.z) < 0.8) return true;
  }
  return false;
}
// 無號誌路口：有沒有路權比自己大的車（yieldsTo，玩家扣分用同一份）正開過來、約 3 秒內會到。玩家的公車也算（照方向燈判斷轉向）
function priorityComing(c) {
  const n = c.hf.to;
  for (const o of carsNear(n.x, n.z, 45)) {
    if (o === c || o.parked || !o.active || o.phase !== 0 || o.hf.to !== n || o.v < 1.5) continue;
    if (Math.hypot(o.tx - o.x, o.tz - o.z) > 6 + o.v * 3) continue;
    if (yieldsTo(c.hf, c.turn, o.hf, o.turn)) return true;
  }
  const dx = n.x - bg.x, dz = n.z - bg.z, dist = Math.hypot(dx, dz);
  if (bus.v > 1.5 && dist < 12 + bus.v * 3 && dist > 6 && (dx * bg.fx + dz * bg.fz) / dist > 0.7) {
    const arm = n.arms.reduce((b, a) => (a.u.x * -dx + a.u.z * -dz > b.u.x * -dx + b.u.z * -dz ? a : b));
    if (arm.in && arm.in !== c.hf && yieldsTo(c.hf, c.turn, arm.in, bus.signal === 'L' || bus.signal === 'R' ? bus.signal : 'S')) return true;
  }
  return false;
}
// 圓環入口（無號誌，環內車優先）：環內有車正開過來、約 2.5 秒內會經過這個入口，或已經在入口前面，就先等。玩家的公車在環裡也算
function ringBusy(c) {
  const n = c.hf.to, h = c.hf, E = h.P(h.sOut, 0);
  const coming = (x, z, fx, fz, v) => ringComing(h, x, z, fx, fz, v);
  for (const o of carsNear(E.x, E.z, 40)) {
    if (o === c || o.parked || !o.active || o.phase !== 1 || o.node !== n || o.hin === h) continue;
    if (o.hf.armOut === h.armIn && Math.hypot(o.x - E.x, o.z - E.z) > 6) continue;   // 從這個路臂出環的：不會經過入口
    if (coming(o.x, o.z, o.fx, o.fz, o.v)) return true;
  }
  const rd = Math.hypot(bg.x - n.x, bg.z - n.z);
  return rd < n.radius && rd > 20 && coming(bg.x, bg.z, bg.fx, bg.fz, Math.abs(bus.v));
}
// 到了停等點、可以走的時候：照先前決定的方向開進路口。回傳 false 表示還要等
// 有號誌的路口能不能進去（不改任何狀態）：
// 1. 出口車道前面要有空位（路口淨空；不然停在路口中間，換橫向綠燈就互相頂住。2026-12-07 使用者截圖互卡，以前只有保護左轉路口這樣做）
// 2. 路口裡沒有橫向的車（剛變綠燈時上一個時相還沒開走的）
function exitLane(c) {
  if (c.twoStage || c.turn === 'R') return c.next.type.n - 1;
  if (c.turn === 'L') return dualLeft(c.hf) && c.lane === 1 ? 1 : 0;
  return clamp(c.lane, 0, c.next.type.n - 1);
}
function exitBlocked(c, hout = c.next, lane = exitLane(c)) {
  const P = hout.P(hout.sIn, laneOff(c, hout, lane)), need = c.len + 2;
  if (!app.school && Math.abs(bg.x - P.x) < 26 && Math.abs(bg.z - P.z) < 26) {
    const gap = busAhead(P.x, P.z, P.tx, P.tz, c.w / 2);
    if (gap >= 0 && gap < need) return true;
  }
  for (const other of carsNear(P.x, P.z, 26)) {
    if (other === c) continue;
    const dx = other.x - P.x, dz = other.z - P.z, ahead = dx * P.tx + dz * P.tz;
    const along = Math.abs(other.fx * P.tx + other.fz * P.tz), across = Math.abs(other.fz * P.tx - other.fx * P.tz);
    const halfLength = (other.len * along + other.w * across) / 2, halfWidth = (other.w * along + other.len * across) / 2;
    if (ahead + halfLength > 0 && ahead - halfLength < need && Math.abs(dz * P.tx - dx * P.tz) < c.w / 2 + halfWidth) {
      if (!other.parked) c.exitBlocker = other;
      return true;
    }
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
  const a = c.hf.P(c.ts0, c.off), hout = c.next;
  let length;
  if (staging) {
    lwaitPos(c.hf.lwait, a.x, a.z, lwq);
    length = Math.max(0, c.hf.lwait.front(lwq.lat) - lwq.t - c.len / 2);
  } else {
    const path = slot ? boxPath(c, slot, a.x, a.z) : junctionPath(c.hf, c.off, c.ts0, hout,
      laneOff(c, hout, exitLane(c)), Math.min(hout.sIn + 3, hout.len / 2));
    let x = a.x, z = a.z;
    length = slot ? 0 : c.len / 2;
    for (const [px, pz] of path) { length += Math.hypot(px - x, pz - z); x = px; z = pz; }
  }
  const q = c.preview ??= {};   // 重用同一個物件，不每次配置
  q.hout = hout; q.lane = c.lane; q.slot = slot; q.staging = staging; q.off = c.off; q.length = length;
  return length;
}
function windowTooShort(c, cls, group, arrow, distance) {
  const remaining = clearanceWindow(cls, group, app.time, arrow);
  const cap = Math.min(c.vmax, c.turn ? 5.5 : 6.5), speed = clamp(c.v, 0, cap);
  const ramp = Math.min(distance, (cap * cap - speed * speed) / (2 * c.acc));
  const eta = (Math.sqrt(speed * speed + 2 * c.acc * ramp) - speed) / c.acc + (distance - ramp) / cap + 0.5;
  // 極寬路口也能在完整綠燈開頭起步，但仍須確認出口與路權。只保留開頭兩秒，不靠久等強制闖入。
  const fresh = clearanceWindow(cls, group, app.time - 2, arrow);
  return remaining < eta && fresh >= remaining;
}
// 左彎待轉區已經用掉多長（區裡等的車，每台加 1.5 m 車距；公車在區裡算 13.5 m）。rules.js 判「待轉區已滿仍駛入」也用這個
const lwq = {};
export function lwaitUsed(h, except = null, withBus = true) {   // withBus：公車在區裡也算（判公車自己有沒有開進已滿的區時不算）
  let used = 0;
  for (const o of act) if (o !== except && o.lwH === h && o.lwHold && o.phase === 1) used += o.len + 1.5;
  if (!withBus) return used;
  lwaitPos(h.lwait, bg.x, bg.z, lwq);
  if (Math.abs(lwq.lat) < 2.5 && lwq.t > -6 && lwq.t < h.lwait.len + 2) used += 13.5;
  return used;
}
function proceed(c) {
  const n = c.hf.to, hout = c.next;
  if (signalBlocked(c)) return false;
  if (c.twoStage) {   // 機車兩段式左轉：先騎進路口右前角的待轉區，停在空的格位（從第二段前進方向最右邊的格位開始往左排）；滿了就在停止線前等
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
  if (n.rb && ringBusy(c)) return false;
  const lw = c.turn === 'L' && c.hf.lwait && c.hf.signal && lightFor(c.hf, true) !== 'g' ? c.hf : null;   // 直行綠燈時開進左彎待轉區：到前端停止線前停住等左轉箭頭
  enterRoad(c, hout, exitLane(c));
  c.lwH = lw; c.lwHold = !!lw; c.lwT = 0;
  return true;
}
// 待轉區格位（#11 追蹤項 09，使用者偏好）：機車面向第二段前進方向（橫向道路的行車方向 u = -b.r），每格寬 1.5 m、深 2.2 m（騎進格位時車身還順著第一段方向，停好後才慢慢牽正，格位要放得下斜著的車身）。
// 前排從右邊（b.d 正向，就是第一段前進方向的遠端）往左排滿再排後排；騎進去不用穿過已經停好的車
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
// 從停止線騎進格位：三次貝茲曲線，起點與終點都沿第一段行進方向（平順地往右偏進待轉區那一排），停好後在 phase 3 慢慢牽正朝第二段方向
function boxPath(c, slot, x0 = c.x, z0 = c.z) {
  const d = travelDir(c), L = Math.hypot(slot.x - x0, slot.z - z0);
  const p1 = [x0 + d.x * L * 0.5, z0 + d.z * L * 0.5], p2 = [slot.x - d.x * 2, slot.z - d.z * 2], out = [];
  for (let k = 1; k <= 12; k++) { const t = k / 12, m = 1 - t; out.push([m * m * m * x0 + 3 * m * m * t * p1[0] + 3 * m * t * t * p2[0] + t * t * t * slot.x, m * m * m * z0 + 3 * m * m * t * p1[1] + 3 * m * t * t * p2[1] + t * t * t * slot.z]); }
  return out;
}
// 機車在待轉區等的燈：出去那條路臂對面（跟它直行同方向）的那組燈
function boxGroup(c) {
  const n = c.node, X = c.next.armOut, from = X.opp ?? n.arms.find((a) => a.group !== c.hf.armIn.group) ?? X;
  return from.group;
}

// 依半邊長度隨機挑一個半邊（長的路被選中的機會大）
let halfCum = null;
function randomHalf(ok) {
  if (!halfCum) { halfCum = []; let t = 0; for (const h of HALVES) { t += h.len; halfCum.push(t); } }
  for (let k = 0; k < 20; k++) {
    const r = Math.random() * halfCum.at(-1), i = halfCum.findIndex((v) => v >= r), h = HALVES[i];
    if (!ok || ok(h)) return h;
  }
  return null;
}
const depotHalf = HALVES.find((h) => h.edge.code === 'H1' && h.dir > 0 && h.from.x < 1);   // 總站門口那段北環大道（東行）
// minDist：離公車至少幾公尺（道路平面座標）。補車時傳入啟用範圍，讓新車生在玩家看不到的凍結區
export function spawnCar(kind = 'car', minDist = 45) {
  const K = KINDS[kind];
  for (let tries = 0; tries < 60; tries++) {
    const h = randomHalf();
    if (!h) continue;
    const c = { id: ++carId, kind, w: K.w, len: K.len, acc: K.acc * rand(0.85, 1.15), pref: pick(SCOOTER_PREF), lane: Math.floor(rand(0, h.type.n)), still: 0, react: 0, lcT: 0 };
    const off = laneOff(c, h, c.lane), start = h.sIn + 12, end = h.stopS(false) - 8;
    if (end <= start) continue;
    const s = rand(start, end), P = h.P(s, off), x = P.x, z = P.z;
    const gate = DEPOT.box;
    if (h === depotHalf && x + c.len / 2 > gate.left && x - c.len / 2 < gate.right) continue;
    if (Math.hypot(x - bg.x, z - bg.z) < minDist) continue;
    if (cars.some((o) => Math.abs(o.x - x) < 25 && Math.abs(o.z - z) < 25 && (o.hf === h || o.parked) && Math.abs(o.lat - off) < (c.w + o.w) / 2 + 1.5 && Math.abs(o.s - s) < (c.len + o.len) / 2 + (o.s > s ? 12 : 8))) continue;
    const hd = Math.atan2(P.tx, P.tz), A = roadBody(SHAPES[kind], x, z, hd);
    if (cars.some((o) => Math.abs(o.x - x) < 13 && Math.abs(o.z - z) < 13 && gap(A, carBody(o)) < 0.8)) continue;
    if (peds.some((p) => Math.hypot(p.x - x, p.z - z) < K.len / 2 + 3)) continue;
    if (OBSTACLES.some((p) => Math.abs(p.x - x) < 5 && Math.abs(p.z - z) < 5 && poleGap(A, p) < 0.4)) continue;
    Object.assign(c, { x, z, h: hd, v: rand(4, 9), vmax: rand(K.vmax[0], K.vmax[1]), hf: h, s, lat: off, off, mesh: buildMesh(kind) });
    scene.add(c.mesh);
    targetExit(c);
    syncMesh(c);
    addTrafficCar(c);
    return c;
  }
}

// 路邊違停：停在路段中段的路邊，佔掉外側車道靠右的一部分。巷道、彎路與有公車站的路段不放
function spawnParked() {
  const kind = pick(['car', 'car', 'car', 'taxi', 'truck']), K = KINDS[kind];
  for (let tries = 0; tries < 60; tries++) {
    const h = randomHalf((q) => q.type.n >= 2 && q.edge.line.pts.length === 2);
    if (!h) continue;
    const off = h.type.half - EDGE - 0.15 - K.w / 2, start = h.sIn + 26, end = h.stopS(false) - 22;
    if (end <= start) continue;
    const s = rand(start, end), P = h.P(s, off), x = P.x, z = P.z;
    if (Math.hypot(x - bg.x, z - bg.z) < 40) continue;
    if (Math.hypot(x - DEPOT.xc, z - DEPOT.z0) < 40) continue;   // 總站出口前面不放違停車（不然一開場就被擋住）
    if (PHYS.some((st) => st.half === h && Math.abs(st.s - s) < 34)) continue;   // 所有實體站（非本趟的站也看得到）前後都不放違停車
    if (parked.some((o) => Math.hypot(o.x - x, o.z - z) < 30)) continue;
    const hd = Math.atan2(P.tx, P.tz), A = roadBody(SHAPES[kind], x, z, hd);
    if (OBSTACLES.some((p) => Math.abs(p.x - x) < 5 && Math.abs(p.z - z) < 5 && poleGap(A, p) < 0.4)) continue;
    const c = { kind, parked: true, w: K.w, len: K.len, x, z, h: hd, v: 0, hf: h, s, lat: off, off, fx: Math.sin(hd), fz: Math.cos(hd), mesh: buildMesh(kind, true) };
    scene.add(c.mesh);
    syncMesh(c);
    addTrafficCar(c);
    parked.push(c);
    return;
  }
}

// 依離公車的距離切換各車的啟用狀態，並整理出 act
function refreshActive() {
  act.length = 0;
  for (const c of cars) {
    const d = Math.hypot(c.x - bg.x, c.z - bg.z), on = d < (c.active ? range + 30 : range);
    if (on !== c.active) { c.active = on; c.mesh.visible = on; }
    if (on) setLod(c, d);
    if (on) act.push(c);
  }
  // 範圍外凍結的車不會動。範圍內的車被它擋住時一起喚醒，讓它開走，否則後車會一直等到被當成久停清掉
  for (let k = 0; k < act.length; k++) {
    const b = act[k].blockBy;
    if (!b || b === true || b.active || !cars.includes(b)) continue;
    b.active = b.mesh.visible = true;
    setLod(b, Math.hypot(b.x - bg.x, b.z - bg.z));
    act.push(b);
  }
  lodStops(bg.x, bg.z);
}

// 清掉所有車輛，依關卡設定重新產生
export function resetTraffic(level) {
  for (const c of cars) { releaseSlot(c); scene.remove(c.mesh); }
  cars.length = 0; parked.length = 0;
  pendingCars.length = 0; retryTime = retryMisses = 0;
  STATS.retries = STATS.failures = STATS.removed = STATS.windowHolds = STATS.deadHolds = 0;
  trafficTrace.events.length = 0;
  actT = unjamT = 0; nearbyCars.clear();
  range = level.range ?? 220;
  for (let k = 0; k < level.parked; k++) spawnParked();
  for (let k = 0; k < level.cars; k++) {
    const r = Math.random();
    const kind = r < 0.16 ? 'taxi' : r < 0.3 ? 'truck' : 'car';
    if (!spawnCar(kind)) pendingCars.push(kind);
  }
  for (let k = 0; k < level.scooters; k++) if (!spawnCar('scooter')) pendingCars.push('scooter');
  if (!nearbyPoles.size) for (const p of OBSTACLES) indexActor(nearbyPoles, p);
  refreshActive();
}

// 路網用格子座標。實際間隙用跟網格相同的世界座標與朝向。
export function roadBody(shape, x, z, h, y = 0) {
  const w = warp(x, z);
  return body(shape, w.x, w.z, warpH(x, z, h), y);
}
export function carBody(c) {
  if (c.contact?.x === c.x && c.contact.z === c.z && c.contact.h === c.h) return c.contact.body;
  if (c.kind !== 'bus') {
    const collider = roadBody(SHAPES[c.kind], c.x, c.z, c.h);
    c.contact = { x: c.x, z: c.z, h: c.h, body: collider };
    return collider;
  }
  const h = c.mesh.rotation.y, mid = 2.7;
  return body(SHAPES.bus, c.mesh.position.x + Math.sin(h) * mid, c.mesh.position.z + Math.cos(h) * mid, h);
}
const poleGap = (A, p) => {
  const w = warp(p.x, p.z);
  return postGap(A, w.x, w.z, p.r);
};
const CELL_SIZE = 16;
const nearbyCars = new Map(), nearbyPeds = new Map(), nearbyPoles = new Map();
const bucketKey = (i, j) => i * 4096 + j;
const actorKey = (x, z) => bucketKey(Math.floor(x / CELL_SIZE), Math.floor(z / CELL_SIZE));
function indexActor(buckets, actor, key = actorKey(actor.x, actor.z)) {
  if (!buckets.has(key)) buckets.set(key, new Set());
  buckets.get(key).add(actor);
}
function* inArea(buckets, x, z, reach) {
  for (let i = Math.floor((x - reach) / CELL_SIZE); i <= Math.floor((x + reach) / CELL_SIZE); i++) {
    for (let j = Math.floor((z - reach) / CELL_SIZE); j <= Math.floor((z + reach) / CELL_SIZE); j++) {
      const bucket = buckets.get(bucketKey(i, j));
      if (!bucket) continue;
      for (const actor of bucket) {
        if (Math.abs(actor.x - x) <= reach && Math.abs(actor.z - z) <= reach) yield actor;
      }
    }
  }
}
export function addTrafficCar(c) {
  c.fx = Math.sin(c.h); c.fz = Math.cos(c.h);
  cars.push(c);
  indexActor(nearbyCars, c);
}
export function resetPedIndex() {
  nearbyPeds.clear();
  for (const p of peds) indexActor(nearbyPeds, p);
}
export const pedsNear = (x, z, reach) => inArea(nearbyPeds, x, z, reach);
export const polesNear = (x, z, reach) => inArea(nearbyPoles, x, z, reach);
export function movePedIndex(p, x, z) {
  const old = actorKey(x, z), key = actorKey(p.x, p.z);
  if (old !== key) { nearbyPeds.get(old)?.delete(p); indexActor(nearbyPeds, p, key); }
}
export const carsNear = (x, z, reach) => inArea(nearbyCars, x, z, reach);
// 位移和原地轉向逐一檢查各物體，避免既有重疊掩蓋另一側的新碰撞。
let blocker = null, blockPed = null;
function gapAt(c, x, z, h, previous = null, margin = 0) {
  const A = x === c.x && z === c.z && h === c.h ? carBody(c) : roadBody(SHAPES[c.kind], x, z, h);
  const limit = previous ? margin : 0.2;
  let best = Infinity; blocker = null; blockPed = null;
  const check = (distance, oldDistance, car = null, ped = null) => {
    if (distance >= limit || distance >= best || (previous && (distance >= margin || distance >= oldDistance() - 1e-5))) return;
    best = distance; blocker = car; blockPed = ped;
  };
  for (const o of carsNear(x, z, 11)) {
    if (o === c) continue;
    const B = carBody(o);
    check(gap(A, B, limit), () => gap(previous, B), o);
  }
  for (const p of inArea(nearbyPeds, x, z, 4)) {
    const B = roadBody(SHAPES.ped, p.x, p.z, Math.atan2(p.px * p.dir, p.pz * p.dir), Math.abs(p.s) > p.half ? 0.2 : 0);
    check(gap(A, B, limit), () => gap(previous, B), null, p);
  }
  if (!app.school && Math.abs(bg.x - x) < 16 && Math.abs(bg.z - z) < 16) {
    const B = body(busShape(dims.zr, dims.zf), bus.x + Math.sin(bus.h) * dims.mid, bus.z + Math.cos(bus.h) * dims.mid, bus.h, bus.y);
    check(gap(A, B, limit), () => gap(previous, B));
  }
  for (const p of inArea(nearbyPoles, x, z, 5)) {
    check(poleGap(A, p), () => poleGap(previous, p));
  }
  return best;
}

// 從 (x, z) 沿著 (fx, fz) 直直開下去，還要多遠會碰到公車的車身（已經在車身範圍內回傳 0，碰不到回傳 -1）
// margin：車身左右各多留的寬度（自己的半個車寬加一點間隙）
function busAhead(x, z, fx, fz, margin) {
  const rx = x - bg.x, rz = z - bg.z;
  const px = -rx * bg.fz + rz * bg.fx, pz = rx * bg.fx + rz * bg.fz;       // 自己在公車座標裡的位置（px 左右、pz 前後）
  const dx = -fx * bg.fz + fz * bg.fx, dz = fx * bg.fx + fz * bg.fz;       // 自己的行進方向
  const hx = 1.25 + margin, hz = 6.3;
  let t0 = -Infinity, t1 = Infinity;
  for (const [p, d, h] of [[px, dx, hx], [pz, dz, hz]]) {
    if (Math.abs(d) < 1e-6) { if (Math.abs(p) > h) return -1; continue; }
    const a = (-h - p) / d, b = (h - p) / d;
    t0 = Math.max(t0, Math.min(a, b)); t1 = Math.min(t1, Math.max(a, b));
  }
  if (t1 < 0 || t0 > t1) return -1;
  return Math.max(0, t0);
}

// 目標車道旁邊有沒有空位可以切過去（前後 7 公尺內沒有同向的車）
function laneClear(c, off) {
  for (const o of act) {
    if (o === c || o.hf !== c.hf || (o.phase !== 0 && !o.parked)) continue;
    const f = o.s - c.s, lat = o.lat - off;
    if (o.parked) { if (f > -(o.len + c.len) / 2 - 1 && f < 30 && Math.abs(lat) < (o.w + c.w) / 2 + 0.3) return false; continue; }   // 目標車道前面 30 公尺內有違停車：先不要切進去（以前切進去後直接撞上違停車的車尾卡住）
    if (Math.abs(f) < (o.len + c.len) / 2 + 3 && Math.abs(lat) < (o.w + c.w) / 2 + 0.3) return false;
  }
  return true;
}

// 主控台可開啟最近 64 筆診斷。預設關閉，正常遊玩不配置事件快照。
export const trafficTrace = {
  enabled: false, events: [],
  add(event) { if (this.events.length === 64) this.events.shift(); this.events.push(event); },
};
// windowHolds：預判綠燈剩餘時間不夠而在停止線前停等的次數（每次進入停等算一次）；deadHolds：路口禮讓連續超過 45 秒、改交給 unjam 的次數
export const STATS = { blocks: 0, crashes: 0, removed: 0, retries: 0, failures: 0, windowHolds: 0, deadHolds: 0,
  get pending() { return pendingCars.length; } };
let actT = 0;
export function updateCars(stepDt, farDt = stepDt, first = true) {
  if (first) {
    if (actT <= 0) { actT = 0.2; refreshActive(); }   // 效能：誰在範圍內每 0.2 秒重算一次就好（450 台車每格都算距離太浪費）
    flasher.color.setHex(app.time % 0.9 < 0.45 ? 0xffb000 : 0x6a4a00);
  }
  actT -= stepDt;

  const gate = DEPOT.box, depotStopping = lightFor(depotHalf) !== 'g';
  for (const c of act) {
    if (c.parked) continue;
    if (first) c.nearBus = Math.abs(c.x - bg.x) < 24 && Math.abs(c.z - bg.z) < 24;
    const dt = c.nearBus ? stepDt : farDt;
    if (!dt) continue;
    const ud = c.mesh.userData;
    if (c.phase === 3) {   // 在待轉區等橫向綠燈
      const b = c.hf.turnBox, u = b?.u;
      if (u) { const e = angDiff(Math.atan2(u.x, u.z), c.h); if (Math.abs(e) > 1e-3) { c.h += clamp(e, -0.8 * dt, 0.8 * dt); syncMesh(c); } }   // 停下來還沒完全對正就慢慢牽正（不瞬間轉向）
      // 綠燈依序放行：後排等同一列前排那台先走
      const ahead = c.slot && c.slot.row > 0 && boxSlots(b).some((o) => o.col === c.slot.col && o.row < c.slot.row && slotTaken(o) && o.occ.phase === 3);
      const group = boxGroup(c), cls = c.node.cls;
      if (!ahead && phaseState(cls, group, app.time) === 'g') {
        const p = c.next.P(Math.min(c.next.sIn + 3, c.next.len / 2), laneOff(c, c.next, exitLane(c)));
        if (!windowTooShort(c, cls, group, false, Math.hypot(p.x - c.x, p.z - c.z) + c.len / 2) &&
            !exitBlocked(c) && !busyCross(c, b.u)) {
          releaseSlot(c); enterRoad(c, c.next, exitLane(c));
        }
      }
      c.waiting = c.phase === 3;
      ud.brake.visible = true; ud.L.visible = ud.R.visible = false;
      continue;
    }
    if (c.phase === 0) track(c);
    const dx = c.tx - c.x, dz = c.tz - c.z, dist = Math.hypot(dx, dz);
    const fx = c.fx, fz = c.fz;
    let want = c.phase === 1 ? Math.min(c.vmax, 6.5) : c.phase === 2 ? Math.min(7, 0.3 + dist * 1.5) : c.vmax;
    const arrived = c.go && c.phase === 0 ? c.s >= c.ts0 - 2.5 : (c.phase !== 1 || c.pi >= c.path.length - 1) && (dist < (c.phase === 2 ? 0.25 : 2.5) || (dist < (c.phase === 2 ? 0.8 : 10) && dx * fx + dz * fz < 0));   // 待轉格位要停準（停在格位前面會擋到下一格）

    if (c.phase === 0 && dist < 20 && c.wantLane !== c.lane && c.kind !== 'scooter') {
      // 排隊時錯過虛線換道區：改走現在這條車道可以走的方向
      const cur = c.hf.exits.find((x) => x.half === c.next);
      if (!cur || !laneAllows(c.hf, c.lane, cur.turn)) { const ok = c.hf.exits.filter((x) => laneAllows(c.hf, c.lane, x.turn)); if (ok.length) setTurn(c, pick(ok)); }
      c.wantLane = c.lane;
    }
    let mustStop = false;
    if (c.phase === 0 && c.hf.signal) {
      const st = lightFor(c.hf, c.turn === 'L' && !c.twoStage);
      // 汽車左彎待轉區（#11 追蹤項 15）：左轉箭頭還沒亮、但直行綠燈時，區裡放得下就開進去等（黃燈、紅燈不進）
      const lwOk = c.turn === 'L' && !c.twoStage && c.hf.lwait && st === 'r' && lightFor(c.hf) === 'g' && lwaitUsed(c.hf, c) + c.len + 1 <= c.hf.lwait.len;
      mustStop = !lwOk && (st === 'r' || (st === 'y' && dist > c.v * 1.2));
      const committed = c.go && c.s > c.ts;
      if (committed) mustStop = false;
      if (st === 'r' && !lwOk) c.windowHold = false;
      else if (!committed && !mustStop && c.ts - c.s <= Math.max(16, c.v * c.v / 7 + 5)) {
        const ahead = Math.max(0, c.ts - c.s), arrow = !lwOk && c.turn === 'L' && !c.twoStage && protectedLeft(c.hf);
        const distance = Math.max(0, c.ts0 - c.s) + approachLength(c, lwOk);
        if (!windowTooShort(c, c.hf.to.cls, c.hf.armIn.group, arrow, distance)) c.windowHold = false;
        else if (c.v < 1 || ahead >= c.v * c.v / 7) { if (!c.windowHold) STATS.windowHolds++; c.windowHold = true; }
        mustStop = c.windowHold;
      }
      if (mustStop && c.go && c.s < c.ts) { c.go = false; const p = c.hf.P(c.ts, c.off); c.tx = p.x; c.tz = p.z; }   // 往原本停等點開的途中轉紅燈、還沒過停止線：退回停止線前停
    }
    // 綠燈但路口還不能進（出口塞住、橫向還有車）：快到停止線時每 0.25 秒看一次，先在停止線前停好。
    // c.hold 是上一格到了停等點、proceed 說還要等。以前這時候車照樣往前開，衝過停等點後回頭瞄準它，在路口裡繞圈、橫著頂到號誌桿和別台車（2026-12-07 使用者截圖互卡）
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

    // 快到路口時換到該走的車道（左轉靠內或左轉延伸車道、右轉靠外），旁邊有空位才切。左轉延伸車道要等漸縮段過了才切得進去
    const wantNow = c.wantLane === -1 && c.s < (c.hf.ext?.s1 ?? 1e9) + 2 ? 0 : c.wantLane;
    if (c.phase === 0 && wantNow !== c.lane && dist < c.changeAt) {
      const off = laneOff(c, c.hf, wantNow), step = Math.sign(wantNow - c.lane);
      // 一次跨好幾條車道時，途經的每條車道都要有空位（以前只看目標車道，會橫切旁邊並行的車、車頭頂住它的側面互卡）
      let clear = true;
      for (let l = c.lane + step; clear; l += step) {
        clear = laneClear(c, laneOff(c, c.hf, l));
        if (l === wantNow) break;
      }
      if (clear && dist > 18) {
        c.lcSig = wantNow < c.lane ? 'L' : 'R'; c.lcT = 2.5;   // 變換車道時打 2.5 秒方向燈
        c.lane = wantNow; c.off = off;
        stopTargets(c);
        const p = c.hf.P(c.ts, off); c.tx = p.x; c.tz = p.z;
      }
    }

    // 紅燈車隊前方要有空間容納整台車，才能駛進總站前的黃網線。
    const gateGap = gate.left - c.x - c.len / 2 - 0.6;
    let waitGate = false;
    if (depotStopping && c.phase === 0 && c.hf === depotHalf &&
        c.z >= gate.north && c.z <= gate.south && gateGap >= -0.6 && gateGap < 25) {
      const required = gate.right + c.len + 2.6;
      for (const o of act) {
        if (o === c || o.x <= c.x || o.x - o.len / 2 >= required ||
            o.x + o.len / 2 <= gate.left || Math.abs(o.z - c.z) >= (o.w + c.w) / 2 + 0.15) continue;
        waitGate = true;
        break;
      }
      if (!waitGate) {
        const clearance = busAhead(c.x, c.z, fx, fz, c.w / 2 + 0.25);
        waitGate = clearance >= 0 && c.x + clearance < required;
      }
      if (waitGate) want = Math.min(want, Math.sqrt(7 * Math.max(0, gateGap)));
    }

    // 前方有同向車輛就減速。只看橫向真的會重疊的車，所以機車能從汽車旁邊鑽到前面（紅燈時一路鑽進機車停等區）
    const look = 8 + c.v * 2;
    for (const o of act) {
      const rx = o.x - c.x, rz = o.z - c.z;
      if (o === c || rx > 45 || rx < -45 || rz > 45 || rz < -45) continue;
      if (c.phase === 2 && o.phase === 3 && o.node === c.node) continue;   // 騎進待轉格位：已經停好的機車在別的格位（由遠往近排，路線不會穿過它們），不用跟著停
      if (o.fx * fx + o.fz * fz < 0.3) {   // 方向不同的車（路口裡橫向穿越、對向轉彎）：只讓編號比自己小的先走（兩台互相等就死了），避免在路口撞在一起、卡成一團（使用者：要避免出車禍，不然會塞車）
        if (o.parked || o.id > c.id || (o.blockBy === c && o.blockT > 0.3)) continue;   // 對方正在等我（被我擋住）就不讓它，不然兩台互等卡死
        const f2 = rx * fx + rz * fz, la = -rx * fz + rz * fx, a1 = -fz * o.fx + fx * o.fz, a2 = fz * o.fz + fx * o.fx, b1 = fx * o.fx + fz * o.fz, b2 = -fx * o.fz + fz * o.fx;
        const extL = Math.abs(a1) * o.len / 2 + Math.abs(a2) * o.w / 2, extF = Math.abs(b1) * o.len / 2 + Math.abs(b2) * o.w / 2;
        if (f2 <= 0 || Math.abs(la) > c.w / 2 + extL + 0.5 || f2 - extF - c.len / 2 > 3 + c.v * 1.0) continue;
        want = Math.min(want, Math.max(0, f2 - extF - c.len / 2 - 1.2) * 1.2);
        continue;
      }
      // 兩台都在路口裡轉彎，前車正被我擋住（例如機車在右轉貨車內側，貨車轉進來被機車車身擋住）：不跟著停下等它，否則兩台互等。
      // 我繼續走若會碰到它就算受阻，由下面「編號大的倒車退開」解開。前車倒車中不算（那是它在讓我）。只限都在路口裡（放寬到一台在路口外時，長跑測試中「倒退 3 次」的清除變多）
      if (c.phase === 1 && o.phase === 1 && o.blockBy === c && o.blockT > 0.3 && !(o.backT > 0)) continue;
      if (o.parked && c.phase === 0) continue;   // 違停車不用跟在後面停下來：下面瞄準點會往左偏繞過去（以前跟到它後面 2.6 公尺就停住、再也繞不出去）
      const fwd = rx * fx + rz * fz, gap = (o.len + c.len) / 2 + 2.6;
      if (fwd <= 0 || fwd > gap + look || Math.abs(-rx * fz + rz * fx) > (o.w + c.w) / 2 - 0.1) continue;
      want = Math.min(want, Math.max(0, fwd - gap) * 1.2);
    }
    // 公車是一個 12 × 2.5 公尺的長方形障礙：不管從哪個方向來（跟在後面、橫向穿越、對向轉彎），
    // 只要照現在的方向開下去會撞上車身就減速停下來。外側車道夠寬，公車靠左一點走，機車還是能從右邊過去
    let busPass = null;
    const cd = c.phase === 0 ? c.hf.P(c.s, 0) : null;
    if (c.kind === 'scooter' && c.phase === 0 && cd.tx * bg.fx + cd.tz * bg.fz > 0.9) {
      const d = { x: cd.tx, z: cd.tz }, r = rightOf(d), dx = bg.x - c.x, dz = bg.z - c.z, along = dx * d.x + dz * d.z;
      const road = c.hf.type, lateral = dx * r.x + dz * r.z, width = 1.78 + c.w / 2 + 0.35;
      if (along > -9 && along < 15 && Math.abs(lateral) < 4) {
        const off = c.lat;
        const candidates = [off + lateral - width, off + lateral + width].sort((a, b) => Math.abs(a - off) - Math.abs(b - off));
        busPass = candidates.find((target) => target >= scooterMin(c, road) && target <= road.half - EDGE - c.w / 2 &&
          laneClear(c, target) && gapAt(c, c.x + r.x * (target - off) + d.x * 2, c.z + r.z * (target - off) + d.z * 2, Math.atan2(d.x, d.z)) > 0.15) ?? null;
        if (busPass !== null) want = Math.min(want, 2.5);
      }
    }
    const hit = busAhead(c.x, c.z, fx, fz, c.w / 2 + 0.25);
    if (hit >= 0) {
      const gap = hit - c.len / 2;
      if (gap < look + 3) want = Math.min(want, Math.max(busPass === null ? 0 : 0.75, (gap - 2.4) * 1.2));
    }
    // 依目前速度預留煞停距離，連同煞停期間會走進車道的行人一起判斷。
    const speed = Math.max(0, c.v), stopTime = speed / 9 + 0.15;
    const lookPed = c.len / 2 + Math.max(5, speed * stopTime / 2 + 2);
    let yielding = false, retreat = false;
    for (const p of inArea(nearbyPeds, c.x, c.z, lookPed + 5)) {
      if (!p.walking) continue;
      const qx = p.x - c.x, qz = p.z - c.z;
      const forward = qx * fx + qz * fz;
      if (forward <= 0 || forward > lookPed) continue;
      const side = -qx * fz + qz * fx;
      const nextSide = side + (-p.px * fz + p.pz * fx) * p.dir * p.speed * stopTime;
      const width = c.w / 2 + 2.2;
      if (Math.min(side, nextSide) > width || Math.max(side, nextSide) < -width) continue;
      // 行人被車擋住停在原地（擋它的是我或旁邊的車），又不在我正前方：它不會走進我的路線，不用停下來等它。
      // 以前兩台車並排停在斑馬線上、行人卡在兩車中間，車等人、人等車，一卡一兩分鐘（2026-12-07 互卡）。往前時仍有碰撞檢查，不會撞到人
      if (p.waitingFor && Math.abs(side) > c.w / 2 + 0.4) continue;
      yielding = true;
      p.wake = true;   // 我在等它走：它在凍結範圍外也要繼續走完（peds.js），不然被叫醒的遠處車會一直等一個不會動的人（2026-12-09 junctionJams 卡 43 秒）
      // 行人的下一步確實被本車擋住，才朝遠離行人的方向退。倒車同樣走 gapAt。
      if (p.waitingFor === c && forward < c.len / 2 + 1 && speed < 0.2) retreat = true;
    }
    if (yielding) want = 0;

    // 停了一陣子之後要再起步，會有一點反應時間（綠燈亮了不會整排車同時衝出去）
    if (c.v < 0.15) {
      c.still += dt;
      if (want > 0.5) {
        if (c.still > 1.2 && c.react <= 0 && !c.going) c.react = rand(0.35, 1.0);
        c.going = true;
        if (c.react > 0) { c.react -= dt; want = 0; }
      } else c.going = false;
    } else { c.still = 0; c.react = 0; c.going = false; }

    // 轉向目標：在路段上時瞄準自己車道線前方 8 公尺的點，前面有違停車就先往左偏過去
    let ax = c.tx, az = c.tz;
    if (c.phase === 0) {
      let eff = busPass ?? c.off;
      for (const p of parked) {
        if (p.hf !== c.hf) continue;
        const f = p.s - c.s;
        if (f < -(p.len + c.len) / 2 - 2 || f > 26) continue;
        eff = Math.min(eff, p.off - p.w / 2 - (c.kind === 'scooter' ? 0.7 : 0.5) - c.w / 2);
        break;
      }
      if (c.kind === 'scooter') eff = Math.max(eff, scooterMin(c, c.hf.type));   // 大道的機車閃車也不進禁行機車的內側車道
      const A = c.hf.P(Math.min(c.s + (busPass === null ? 8 : 3.5), c.go ? c.ts0 + 3 : c.ts), eff);   // 開往原本停等點（c.go）時瞄準點在它前面，不能回頭瞄斜的停止線
      ax = A.x; az = A.z;
    }
    // 穿過路口：沿軌跡點一個一個瞄準（到了 3.2 公尺內或已經在後面就換下一個）
    if (c.phase === 1 || (c.phase === 2 && c.path)) {   // 待轉機車騎進格位也沿軌跡點
      while (c.pi < c.path.length - 1) { const w = c.path[c.pi], wx = w[0] - c.x, wz = w[1] - c.z; if (wx * wx + wz * wz < (c.phase === 2 ? 1.2 : 10.24) || wx * fx + wz * fz < 0) c.pi++; else break; }
      ax = c.path[c.pi][0]; az = c.path[c.pi][1];
    }

    // 煞車燈：明顯在減速，或停著不動時亮。方向燈：快到路口要轉彎、正在轉彎、或正在變換車道時閃
    const braking = want < c.v - 0.4 || (c.v < 0.3 && want < 0.3);
    if (c.lcT > 0) c.lcT -= dt;
    const sig = c.phase === 1 ? c.sig : c.turn && c.phase === 0 && dist < 38 && !c.twoStage ? c.turn : c.lcT > 0 ? c.lcSig : null;
    if (c.phase === 0) c.sig = c.turn && !c.twoStage ? c.turn : null;   // 進路口後沿用進來前的方向燈
    ud.brake.visible = braking;
    const bl = (app.time + (c.id % 7) * 0.11) % 0.8 < 0.4;   // 每台車的閃爍時間錯開（以前全部同一拍，很多車同時打方向燈看起來像大家都在打雙閃）
    ud.L.visible = bl && (sig === 'L' || !!c.crash);   // 只有互卡（小擦撞）停在路上的車打雙閃（2026-12-03 使用者）
    ud.R.visible = bl && (sig === 'R' || !!c.crash);   // 一定要是 true／false：c.crash 沒設時是 undefined，three.js 只有 visible === false 才不畫，以前所有車的方向燈都一直亮著（看起來全部在打雙閃）

    // 綠燈時的路口禮讓：紅燈會把 hold 歸零，所以連續 45 秒都在讓表示對方也卡住（真的死結），不算正常等待，交給 unjam 清
    const heldT = c.heldT = hold ? (c.heldT || 0) + dt : 0;
    if (heldT > 45 && heldT - dt <= 45) STATS.deadHolds++;
    c.waiting = mustStop || (hold && heldT <= 45) || waitGate || yielding || c.react > 0 || !!c.lwHold;
    if (trafficTrace.enabled) {
      const reason = c.windowHold ? '號誌末段淨空' : c.sigHold ? '出口或橫向未清空' : hold ? '路口禮讓' : null;
      if (reason && reason !== c.traceWait) trafficTrace.add({ reason, time: app.time, id: c.id, node: c.hf.to.id });
      c.traceWait = reason;
    }
    // 兩台互相擋住（都在等對方）超過 2 秒：編號大的那台倒車退開一點（1.2 秒），另一台就過得去（真的駕駛也會這樣喬）
    if (yielding) { c.backT = 0; if (retreat) want = -0.8; }
    else if (c.backT > 0) { c.backT -= dt; want = -1.2; }
    else if (c.blockT > 2 && c.blockBy && (c.blockBy.parked || (c.blockBy.blockBy === c && c.id > c.blockBy.id))) { c.backT = 1.2; c.blockT = 0; if (!c.backAt) c.backAt = { x: c.x, z: c.z, n: 0 }; c.backAt.n++; }   // 卡在違停車後面也一樣退一點再繞；backAt 記第一次倒退的位置與次數，給 unjam 判斷是不是一直前進後退
    c.v += clamp(want - c.v, -9 * dt, c.acc * dt);
    const turn = c.v > 0 ? (c.phase === 2 ? Math.max(c.v / 1.0, 1.2) : c.v / (c.kind === 'scooter' ? 1.6 : 3.5)) * dt : 0;   // 騎進待轉格位時慢速、用腳撐著小角度轉進去（轉彎半徑約 1 m）   // 倒車退開時不轉向；機車轉得比汽車急（繞違停車、鑽車縫）
    const ox = c.x, oz = c.z, oh = c.h;
    const previous = Math.abs(c.v) > 1e-5 ? carBody(c) : null;
    c.h += clamp(angDiff(Math.atan2(ax - c.x, az - c.z), c.h), -turn, turn);
    c.x += Math.sin(c.h) * c.v * dt;
    c.z += Math.cos(c.h) * c.v * dt;
    // 下一步會撞到別的車、行人或公車（原本沒有重疊）：留在原地等；號誌桿則被推開
    let blk = null;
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
            candidates: [...carsNear(c.x, c.z, 11)].length });
          c.traceBlock = who;
        }
        c.x = ox; c.z = oz; c.h = oh; c.v = 0; blk = who || true;
        if (busPass !== null && !who && !wp) {
          // 左右間隙很小時，先以步行速度把機車挪離公車，再正常轉向。
          const r = { x: -cd.tz, z: cd.tx }, off = c.lat;
          const shift = clamp(busPass - off, -0.65 * dt, 0.65 * dt);
          const x = ox + shift * r.x, z = oz + shift * r.z;
          if (Math.abs(shift) > 1e-5 && gapAt(c, x, z, oh, previous, margin) === Infinity) {
            c.x = x; c.z = z; blk = null;
          }
        }
        // 碰到行人（讓行沒來得及、貼上去才停）也打雙閃。
        if (wp && !c.crash) { c.crash = true; c.okT = 0; STATS.crashes++; }
      }
    }
    if (blk && blk !== true && !(c.backT > 0)) { c.blockT = (c.blockT || 0) + dt; c.blockBy = blk; STATS.blocks++; } else if (c.v > 0.5) { c.blockT = 0; c.blockBy = null; if (c.crash && (c.okT = (c.okT || 0) + dt) > 1) c.crash = c.okT = 0; }   // 只算被別台車擋住（被公車、行人擋住是正常的等待）
    if (c.blockT > 3 && !c.crash && !c.blockBy.parked && Math.cos(c.h - c.blockBy.h) < 0.85) {   /* 同方向排在後面只是在等，不算；方向不同（路口裡橫向、對向轉彎）卡住才算小擦撞 */ c.crash = true; c.okT = 0; STATS.crashes++; }   // 下一步會碰到（而且比現在更近）就停在原地等；以前「本來就重疊」時照樣往前走，會穿過去（使用者：不能再有穿過去）
    if (arrived) {
      if (c.phase === 1) { c.pk = -1; track(c); targetExit(c); }
      else if (c.phase === 2) { c.phase = 3; c.v = 0; }   // 待轉先停住，綠燈後再按正常轉向進入新車道
      else if (!mustStop && !c.go && c.s < c.ts0 - 2.5) { if (!c.sigHold) { c.go = true; c.hold = false; const p = c.hf.P(c.ts0 + 3, c.off); c.tx = p.x; c.tz = p.z; } }
      else if (!mustStop) c.hold = !proceed(c);
    } else c.hold = false;
    if (trafficTrace.enabled && (ox !== c.x || oz !== c.z)) {
      c.traceBlock = null;
      c.traceMove = { from: [ox, oz, oh], to: [c.x, c.z, c.h], speed: c.v, phase: c.phase };
    }
    const oldKey = actorKey(ox, oz), key = actorKey(c.x, c.z);
    if (key !== oldKey) { nearbyCars.get(oldKey).delete(c); indexActor(nearbyCars, c, key); }
    if (oh !== c.h) { c.fx = Math.sin(c.h); c.fz = Math.cos(c.h); }
    if (ox !== c.x || oz !== c.z || oh !== c.h) syncMesh(c);
  }
  unjamT += stepDt;
  if (farDt && unjamT > 0.5) { unjamT = 0; unjam(); }
  retryTime -= stepDt;
  if (farDt && pendingCars.length && retryTime <= 0) {
    // 每次先找啟用範圍外（看不到、凍結）的位置；範圍外連續 5 次找不到（範圍涵蓋大半張地圖）才加試 45 m 外
    const kind = pendingCars.shift();
    let replacement = spawnCar(kind, range);
    if (replacement) retryMisses = 0;
    else if (++retryMisses >= 5) replacement = spawnCar(kind, 45);
    STATS.retries++;
    if (replacement) {
      const distance = Math.hypot(replacement.x - bg.x, replacement.z - bg.z);
      replacement.active = replacement.mesh.visible = distance < range;
      if (replacement.active) { act.push(replacement); setLod(replacement, distance); }
      retryTime = 0.1;
    } else { pendingCars.push(kind); STATS.failures++; retryTime = 0.5; }
  }
}

// 清掉卡住或疊在一起的車（使用者：一般關卡要避免車禍造成塞車）：
// 停著不動超過 14 秒（不是等紅燈）、離公車 30 公尺以外的，原地換成別處新生的一台；
// 車身真的疊在一起（含跟公車疊在一起）連續 1 秒、兩台互相擋住超過 6 秒、或同一帶倒退 3 次還過不去的，不管離公車多近，相關的車全部消失、別處重生（2026-12-05 使用者：機車還是會融合卡住，出現就全部消失再重新產生，不限機車）
function unjam() {
  const bad = new Set();
  const busB = app.school ? null : body(busShape(dims.zr, dims.zf), bus.x + Math.sin(bus.h) * dims.mid, bus.z + Math.cos(bus.h) * dims.mid, bus.h, bus.y);
  for (const c of act) {
    if (c.parked) continue;
    c.stuckT = c.v < 0.2 && !c.waiting && c.phase !== 3 ? (c.stuckT || 0) + 0.5 : 0;
    if (c.stuckT > 14 && Math.hypot(c.x - bg.x, c.z - bg.z) > 30) bad.add(c);
    if (c.backAt && Math.hypot(c.x - c.backAt.x, c.z - c.backAt.z) > 8) c.backAt = null;   // 已經開離那一帶，重新算
    if (c.backAt?.n >= 3) bad.add(c);   // 同一帶倒退 3 次還過不去（一直前進後退；倒車時速度不是 0，上面停住的計時會一直歸零）：直接消失、別處重生（2026-12-05 使用者）
    if (c.blockT > 6 && c.blockBy && c.blockBy !== true && !c.blockBy.parked && c.blockBy.blockBy === c) { bad.add(c); bad.add(c.blockBy); }
    // 三台以上繞成一圈互相擋住（A 等 B、B 等 C、C 等 A；路口裡橫的斜的頂成一團）：整圈都超過 6 秒就全部消失、別處重生
    if (c.blockT > 6 && c.blockBy && c.blockBy !== true) {
      const ring = [c]; let o = c.blockBy;
      while (o && o !== true && !o.parked && o.blockT > 6 && !ring.includes(o) && ring.length < 8) { ring.push(o); o = o.blockBy; }
      if (o === c && ring.length > 2) for (const x of ring) bad.add(x);
    }
    let hit = null;
    const A = carBody(c);
    for (const o of carsNear(c.x, c.z, 11)) {
      if (o === c) continue;
      if (gap(A, carBody(o), -0.15) < -0.15) { hit = o; break; }
    }
    if (!hit && busB && Math.abs(bg.x - c.x) < 16 && Math.abs(bg.z - c.z) < 16 && gap(A, busB, -0.15) < -0.15) hit = true;
    if (hit) {
      if (trafficTrace.enabled && hit !== c.ovBy) {
        const describe = o => ({ id: o.id, kind: o.kind, pose: [o.x, o.z, o.h], speed: o.v, phase: o.phase, move: o.traceMove });
        trafficTrace.add({ reason: '車身重疊', time: app.time, car: describe(c),
          other: hit === true ? { kind: '玩家公車', pose: [bus.x, bus.z, bus.h] } : describe(hit),
          gap: gap(A, hit === true ? busB : carBody(hit)), candidates: [...carsNear(c.x, c.z, 11)].length });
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
    nearbyCars.get(actorKey(c.x, c.z)).delete(c);
    scene.remove(c.mesh);
    cars.splice(k, 1);
    const active = act.indexOf(c);
    if (active >= 0) act.splice(active, 1);
  }
}