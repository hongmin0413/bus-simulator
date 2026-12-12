// 行人：在有斑馬線的路口（號誌路口、圓環）走斑馬線過馬路。號誌路口要行人綠燈、而且剩下的時間夠走完才會起步；圓環沒有號誌，看兩邊沒車開過來才走
import { dims, XWALK, warp, warpH, rand, pick } from './config.js';
import { NODES, curbLat } from './roadnet.js';
import { THREE, scene, lambert, walkLeftFor, boxGeo } from './world.js';
import { bg, bus, app } from './state.js';
import { cars, carsNear, trafficTrace, movePedIndex, resetPedIndex, carBody, roadBody } from './traffic.js';
import { SHAPES, busShape, body, gap } from './collide.js';
import { CullGroup } from './cull.js';

export const peds = [];   // { x, z, walking, ... }（道路平面座標）；walking = 正在馬路上
const ARMS = NODES.filter((n) => n.xwalk).flatMap((n) => n.arms);   // 有斑馬線的路臂（號誌路口、圓環每條路臂都有）
const MAX = 300;
let range = 220;   // 離公車超過這麼遠的行人原地不動（跟車流一樣只算周圍一圈）
const COLORS = [0xe57373, 0x64b5f6, 0xffd54f, 0x81c784, 0xba68c8, 0xff8a65, 0x4dd0e1, 0xf06292, 0xeeeeee, 0x455a64];
const SKINS = [0xf1c9a5, 0xe0b48f, 0xc98f6a, 0x9d6b47], HAIRS = [0x1b1612, 0x2a2018, 0x4a3524, 0x8a8a8a, 0x111111], PANTS = [0x2b3a55, 0x3a3a3f, 0x4a4338, 0x23282f];
// 行人（不用太精致、該有的有）：軀幹、頭、頭髮、兩隻眼睛、兩條腿、兩隻手；走路時手腳前後擺（四肢是以髖、肩為軸的長方塊）。每個零件一個 InstancedMesh，顏色各自隨機
const part = (geo, n, col = 0xffffff) => { const m = new THREE.InstancedMesh(geo, lambert(col), n); m.frustumCulled = false; m.count = 0; m.userData.perfCat = '行人'; scene.add(m); return m; };   // perfCat：效能診斷分類用的標籤（不影響繪製）
const limbGeo = (w, h, d) => boxGeo([[w, h, d, 0, -h / 2, 0, 0xffffff, w * 0.45]], 1);   // 軸在頂端；圓角方塊（使用者：行人要有點圓弧）。2026-12-04 效能：行人一次上百個，圓角只切一刀（每塊 300 降到 108 個三角形）
const torsoM = part(boxGeo([[0.44, 0.6, 0.25, 0, 0, 0, 0xffffff, 0.09]], 1), MAX), headM = part(new THREE.SphereGeometry(0.15, 10, 8), MAX), hairM = part(new THREE.SphereGeometry(0.162, 10, 6, 0, Math.PI * 2, 0, Math.PI * 0.42), MAX),
  eyeM = part(new THREE.SphereGeometry(0.02, 8, 6), MAX * 2, 0x14100c), legM = part(limbGeo(0.17, 0.66, 0.17), MAX * 2), armM = part(limbGeo(0.11, 0.54, 0.11), MAX * 2);
const bodies = torsoM, heads = headM;
// 2026-12-09 效能：行人全城一批，每個鏡頭只畫視野內路口的行人（cull.js）。每個人只在自己那條斑馬線與兩側等候處，格子＝路口
const pedCull = new CullGroup('行人'), PARTS = [[torsoM, 1], [headM, 1], [hairM, 1], [eyeM, 2], [legM, 2], [armM, 2]];
for (const [m] of PARTS) pedCull.add(m);
function pedCells() {
  const nodes = new Map(), cellOfPed = [], pts = [];
  peds.forEach((p, k) => {
    let c = nodes.get(p.node);
    if (c === undefined) { nodes.set(p.node, c = pts.length); pts.push([]); }
    cellOfPed[k] = c;
    // 這個人可能出現的範圍：整條斑馬線（兩側等候處之間）、左右讓位最多 1.4 m
    for (let s = -p.edge; s <= p.edge + 1e-6; s += Math.max(0.5, p.edge / 8)) for (const off of [-1.4, 1.4]) {
      const w = warp(p.cx + p.ux * off + p.px * s, p.cz + p.uz * off + p.pz * s, tmp);
      pts[c].push(w.x, w.z);
    }
  });
  const spheres = pts.map((xs) => {
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (let i = 0; i < xs.length; i += 2) { x0 = Math.min(x0, xs[i]); x1 = Math.max(x1, xs[i]); z0 = Math.min(z0, xs[i + 1]); z1 = Math.max(z1, xs[i + 1]); }
    const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
    let r = 0;
    for (let i = 0; i < xs.length; i += 2) r = Math.max(r, Math.hypot(xs[i] - cx, xs[i + 1] - cz));
    return new THREE.Sphere(new THREE.Vector3(cx, 0.9, cz), r + 1.6);   // 身體離中心最多約 0.7 m（手腳擺動）、高 0～1.9 m（人行道墊高 0.2）：半徑多加 1.6 m 保守涵蓋
  });
  pedCull.setCells(spheres, (j, k) => { const p = cellOfPed[Math.floor(k / PARTS[j][1])]; return p === undefined ? -1 : p; });
}
const dummy = new THREE.Object3D(), tmpColor = new THREE.Color(), tmp = {};
const set = (m, idx, x, y, z, rx, ry) => { dummy.position.set(x, y, z); dummy.rotation.set(rx, ry, 0, 'YXZ'); dummy.updateMatrix(); m.setMatrixAt(idx, dummy.matrix); };

function place(p) {
  p.x = p.cx + p.ux * p.off + p.px * p.s;
  p.z = p.cz + p.uz * p.off + p.pz * p.s;
}
// 行人跟行人也不能撞在一起（2026-12-03 使用者）：只跟同一條斑馬線上的人比（p.grp，通常幾個人）。
// 同方向、前面有人就停下來跟著；迎面來的人或站在路邊等的人擋住時，往旁邊（斑馬線寬度內）讓開再走
const PED_D = 0.5;
function pedBlocked(p, ns) {
  const nx = p.cx + p.ux * p.off + p.px * ns, nz = p.cz + p.uz * p.off + p.pz * ns;
  for (const q of p.grp) {
    if (q === p) continue;
    const d2 = (q.x - nx) ** 2 + (q.z - nz) ** 2;
    if (d2 >= PED_D * PED_D || d2 >= (q.x - p.x) ** 2 + (q.z - p.z) ** 2) continue;
    if (q.walking && q.dir === p.dir) return true;
    let t = q.off + (p.off >= q.off ? PED_D + 0.1 : -PED_D - 0.1);
    if (Math.abs(t) > 1.4) t = q.off + (t > 0 ? -PED_D - 0.1 : PED_D + 0.1);
    p.offT = Math.max(-1.4, Math.min(1.4, t));
    return true;
  }
  return false;
}
// 往前走一步會不會碰到車（公車或路上的車）：會的話站在原地等它開走（使用者：大客車停在斑馬線上時行人直接穿過去，應該停下來等）
function stepBlocked(p, ns, off) {
  const nx = p.cx + p.ux * off + p.px * ns, nz = p.cz + p.uz * off + p.pz * ns;
  const heading = Math.atan2(p.px * p.dir, p.pz * p.dir);
  const A = roadBody(SHAPES.ped, nx, nz, heading, Math.abs(ns) > p.half ? 0.2 : 0);
  const O = roadBody(SHAPES.ped, p.x, p.z, heading, Math.abs(p.s) > p.half ? 0.2 : 0);
  const near = (B) => { const g = gap(A, B, 0.08); return g < 0.08 && g < gap(O, B) - 1e-5; };
  if (!app.school && Math.abs(bg.x - nx) < 12 && Math.abs(bg.z - nz) < 12 &&
      near(body(busShape(dims.zr, dims.zf), bus.x + Math.sin(bus.h) * dims.mid, bus.z + Math.cos(bus.h) * dims.mid, bus.h, bus.y))) return true;
  for (const c of carsNear(nx, nz, 8)) if (near(carBody(c))) return c;
  return false;
}

// 路口裡有車正要穿過這條斑馬線（上一個時相進來還沒開走的）：先等它過了再起步。
// 以前行人一變綠燈就走，車在路口裡讓行人，後面的行人一個接一個起步，車一等就是整個行人綠燈（2026-12-07 互卡測試最久 80 秒）
function clearing(p) {
  for (const c of carsNear(p.cx, p.cz, p.edge + 12)) {
    if (c.parked || c.phase !== 1 || c.node?.id !== p.node) continue;
    const dx = c.x - p.cx, dz = c.z - p.cz, a = dx * p.ux + dz * p.uz, b = dx * p.px + dz * p.pz;
    if (Math.abs(b) < p.edge && a > -12 && a < 3 && Math.abs(c.fx * p.ux + c.fz * p.uz) > 0.5) return true;
  }
  return false;
}
// 無號誌斑馬線（圓環）：這條路上 25 公尺內沒有車往斑馬線開過來、斑馬線上也沒車，才起步（2026-12-08 #11 追蹤項 05 圓環改無號誌）
function gapClear(p) {
  const busy = (x, z, fx, fz, v) => {
    const dx = x - p.cx, dz = z - p.cz, a = dx * p.ux + dz * p.uz, b = dx * p.px + dz * p.pz;
    if (Math.abs(b) > p.edge + 1 || Math.abs(a) > 25) return false;
    return Math.abs(a) < 5 || (v > 1 && a * (fx * p.ux + fz * p.uz) < 0);
  };
  for (const c of carsNear(p.cx, p.cz, 30)) if (!c.parked && c.active && busy(c.x, c.z, c.fx, c.fz, c.v)) return false;
  return !busy(bg.x, bg.z, bg.fx, bg.fz, Math.abs(bus.v));
}
export function resetPeds(count, rng = 220) {
  peds.length = 0;
  range = rng;
  const groups = new Map();   // 同一條斑馬線的人
  const n = Math.min(count, MAX);
  for (let tries = 0; tries < n * 8 && peds.length < n; tries++) {
    const arm = pick(ARMS), h = arm.in;   // 斑馬線橫越這條路臂；h 是開進路口的那個半邊
    // 斑馬線中心在路中線上、離路口邊緣 XWALK + 1.5；u 是往路口外的方向，行人沿 (px, pz) 橫越
    // 斑馬線在畫面上跟道路垂直，平面上是斜的（roadnet.js h.xs）：中心照 h.xs(0) 挪，橫越方向 (px, pz) 每走 1 m 橫向也沿道路挪 h.xk
    const sc = h.sOut - XWALK - 1.5 + h.xs(0), C = h.P(sc, 0), u = { x: -C.tx, z: -C.tz }, grp = groups.get(arm) || groups.set(arm, []).get(arm), side = Math.random() < 0.5 ? -1 : 1;
    const R1 = h.P(sc, 1), cross = { x: R1.x - C.x + C.tx * h.xk, z: R1.z - C.z + C.tz * h.xk };
    let off = rand(-1.1, 1.1);
    for (let t = 0; t < 6 && grp.some((q) => q.s * side > 0 && Math.abs(q.off - off) < PED_D); t++) off = rand(-1.1, 1.1);   // 站在路邊等的人不要疊在一起
    // half：路緣離路中線多遠（轉角是圓的，路緣在這裡比直線的路邊退後一些，兩側取近的）；edge：等候位置（人行道邊）
    // 斑馬線是斜的：橫向走到 r 的地方沿路也挪了 h.xk * r，路緣要在那裡量（街角那邊路緣退得快，用前一次的結果再量幾次）
    let ra = curbLat(h, sc - off), rb = curbLat(h.rev, h.len - sc + off);
    for (let k = 0; k < 3; k++) { ra = curbLat(h, sc + h.xk * ra - off); rb = curbLat(h.rev, h.len - (sc - h.xk * rb) + off); }
    const half = Math.min(ra, rb), edge = Math.max(ra, rb) + 0.6;
    const p = {
      arm, node: arm.node.id, half, edge,
      cx: C.x, cz: C.z, px: cross.x, pz: cross.z, ux: u.x, uz: u.z, off, offT: off, grp,
      s: side * edge, dir: -side, walking: false, wait: rand(0, 15), speed: rand(1.6, 1.9), x: 0, z: 0,
    };
    place(p);
    if (Math.hypot(p.x - bg.x, p.z - bg.z) < 8 ||
        peds.some((q) => Math.hypot(q.x - p.x, q.z - p.z) < PED_D + 0.1) ||
        cars.some((c) => Math.abs(c.x - p.x) < c.len / 2 + 2 && Math.abs(c.z - p.z) < c.len / 2 + 2 &&
          gap(body(SHAPES.ped, p.x, p.z, 0), body(SHAPES[c.kind], c.x, c.z, c.h)) < 1.25)) continue;
    const k = peds.length;
    const shirt = pick(COLORS), skin = pick(SKINS), pants = pick(PANTS);
    torsoM.setColorAt(k, tmpColor.set(shirt)); headM.setColorAt(k, tmpColor.set(skin)); hairM.setColorAt(k, tmpColor.set(pick(HAIRS)));
    for (const q of [0, 1]) { legM.setColorAt(k * 2 + q, tmpColor.set(pants)); armM.setColorAt(k * 2 + q, tmpColor.set(shirt)); }
    p.ph = rand(0, 6.28);
    peds.push(p); grp.push(p);
  }
  torsoM.count = headM.count = hairM.count = peds.length; legM.count = armM.count = eyeM.count = peds.length * 2;
  for (const m of [torsoM, headM, hairM, legM, armM]) if (m.instanceColor) m.instanceColor.needsUpdate = true;
  resetPedIndex();
  updatePeds(0);
  syncPeds();
  pedCells();
}

export function updatePeds(stepDt, farDt = stepDt, first = true) {
  peds.forEach((p, k) => {
    if (first) p.nearBus = Math.abs(p.x - bg.x) < 24 && Math.abs(p.z - bg.z) < 24;
    const dt = p.nearBus ? stepDt : farDt;
    if (!dt && stepDt) return;
    const oldX = p.x, oldZ = p.z;
    // 凍結距離要蓋過車流的啟用範圍（車：直線距離 range，已啟用的到 range + 30 才凍結）。以前用 |dx|+|dz| > 1.3 range，斜角方向車還在動、前面的行人已經凍結，車就一直等它（2026-12-07 互卡）
    // 例外：有車正在等它（traffic.js 設 wake）時照樣走，跟範圍外被擋住的車會被叫醒一樣；每次更新後清掉，車還在等會再設
    if (dt > 0 && !p.wake && (p.x - bg.x) ** 2 + (p.z - bg.z) ** 2 > (range + 40) ** 2) return;
    if (dt > 0) p.wake = false;
    const was = p.walking;
    let halt = false;
    const previousBlocker = p.waitingFor;
    p.waitingFor = null;
    if (p.walking) {
      const ns = p.s + p.dir * p.speed * dt;
      const m = 1.2 * dt, side = p.offT - p.off;
      const off = Math.abs(side) <= m ? p.offT : p.off + Math.sign(side) * m;
      if (off !== p.off && !stepBlocked(p, p.s, off)) { p.off = off; place(p); }   // 側移也先檢查，不能跨進停住的車
      if (dt > 0) p.waitingFor = stepBlocked(p, ns, p.off) || null;
      const car = p.waitingFor;
      if (trafficTrace.enabled && car?.kind && previousBlocker !== car) {
        trafficTrace.add({ time: app.time, reason: '行人下一步受阻', id: car.id, kind: car.kind,
          car: [car.x, car.z, car.h, car.v], pedestrian: [p.x, p.z, p.dir, p.speed], crossing: p.node });
      }
      if (p.waitingFor || (dt > 0 && pedBlocked(p, ns))) halt = true; else p.s = ns;
      // 被同一台車擋住超過 4 秒（車頭停在斑馬線上、車又在讓我）：掉頭走回原來那側，之後再等下一次綠燈。
      // 以前人等車、車等人，後面的車跟著卡在路口裡（2026-12-07 互卡）。被公車擋住照樣等公車開走
      p.haltT = car?.kind && car === previousBlocker ? (p.haltT || 0) + dt : 0;
      if (p.haltT > 4) { p.dir = -p.dir; p.haltT = 0; }
      if (p.s * p.dir >= p.edge) { p.s = p.dir * p.edge; p.dir = -p.dir; p.walking = false; p.wait = rand(4, 25); }
    } else {
      p.wait -= dt;
      if (p.wait <= 0 && (p.arm.node.signal ? walkLeftFor(p.arm) > (2 * p.edge) / p.speed + 0.4 && !clearing(p) : gapClear(p))) p.walking = true;
    }
    if (!was && !p.walking && dt > 0) return;   // 站著等的人不用重算位置
    if (p.walking && !halt) p.ph += dt * p.speed * 4.6;   // 步伐：走得越快擺得越快
    place(p);
    movePedIndex(p, oldX, oldZ);
    p.vis = true;   // 外觀（instanceMatrix）等畫面更新前由 syncPeds 寫一次
  });
}
// #22：外觀移出固定步長。一格最多補 6 步，以前每步都把移動中的人六個部位重寫一次、標記上傳；
// 現在只在繪製前寫最後狀態，結果與每步都寫相同（最後一步的值勝出）。view.js render 開頭呼叫
export function syncPeds() {
  let dirty = false;
  peds.forEach((p, k) => {
    if (!p.vis) return;
    p.vis = false; dirty = true;
    const y = Math.abs(p.s) > p.half ? 0.2 : 0;   // 站在人行道上時高一階
    warp(p.x, p.z, tmp);
    // 面向：往前走的方向（站著等的人面向要走去的那一側）；轉成世界座標的朝向
    const ry = warpH(p.x, p.z, Math.atan2(p.px * p.dir, p.pz * p.dir)), sn = Math.sin(ry), cs = Math.cos(ry);
    const at = (ox, oy, oz) => [tmp.x + ox * cs + oz * sn, y + oy, tmp.z - ox * sn + oz * cs];   // 本地 (ox 右、oz 前) 轉成世界位置
    const sw = p.walking ? 0.65 * Math.sin(p.ph) : 0;
    let q = at(0, 0.98, 0); set(torsoM, k, q[0], q[1], q[2], 0, ry);
    q = at(0, 1.43, 0.01); set(headM, k, q[0], q[1], q[2], 0, ry);
    q = at(0, 1.45, 0); set(hairM, k, q[0], q[1], q[2], 0, ry);
    for (const e of [-1, 1]) { q = at(e * 0.055, 1.44, 0.147); set(eyeM, k * 2 + (e > 0 ? 1 : 0), q[0], q[1], q[2], 0, ry); }
    for (const e of [-1, 1]) {
      const idx = k * 2 + (e > 0 ? 1 : 0);
      q = at(e * 0.11, 0.66, 0); set(legM, idx, q[0], q[1], q[2], e * sw, ry);       // 兩條腿反向擺
      q = at(e * 0.3, 1.27, 0); set(armM, idx, q[0], q[1], q[2], -e * sw * 0.9, ry);   // 手跟對側的腳一起擺
    }
  });
  if (dirty) for (const m of [torsoM, headM, hairM, eyeM, legM, armM]) m.instanceMatrix.needsUpdate = true;
}