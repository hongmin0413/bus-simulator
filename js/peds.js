// 行人：在有斑馬線的路口（號誌路口、圓環）走斑馬線過馬路。號誌路口要行人綠燈、而且剩下的時間夠走完才會起步；圓環沒有號誌，看兩邊沒車開過來才走
import { XWALK, warp, warpH, rand, pick } from './config.js';
import { NODES, offRoad } from './roadnet.js';
import { pedLanes, LANE_GAP, laneTarget, offLane, waitEdge, standRoom, crossTime } from './ped-lanes.js';
import { THREE, scene, camera, lambert, walkLeftFor, walkingGeo, pedestrianParts, standingFigure, multiTintMat, freezeStatic, indexGeometry, instanceGeometry, standingCrowd, swapGeometry, setWaitingRain, BUILDINGS } from './world.js';
import { wetPedestrians, wetWaiting, RAINCOATS } from './rain-gear.js';
import { env, onEnvironment } from './environment.js';
import { bg, bus, app } from './state.js';
import { cars, carsNear, trafficTrace, movePedIndex, resetPedIndex, setPedWalking, carBody, roadBodyInto, busBody, polesNear } from './traffic.js';
import { SHAPES, body, gap, pedShape } from './collide.js';
import { PED_FLOATS, PED_FLAG_STRIDE, viewSnapshot } from './sim-layout.js';

export const peds = [];   // { x, z, walking, ... }（道路平面座標）；walking = 正在馬路上
const ARMS = NODES.filter((n) => n.xwalk).flatMap((n) => n.arms);   // 有斑馬線的路臂（號誌路口、圓環每條路臂都有）
const MAX = 300;
let range = 220;   // 離公車超過這麼遠的行人原地不動（跟車流一樣只算周圍一圈）
const COLORS = [0xe57373, 0x64b5f6, 0xffd54f, 0x81c784, 0xba68c8, 0xff8a65, 0x4dd0e1, 0xf06292, 0xeeeeee, 0x455a64];
const SKINS = [0xf1c9a5, 0xe0b48f, 0xc98f6a, 0x9d6b47], HAIRS = [0x1b1612, 0x2a2018, 0x4a3524, 0x8a8a8a, 0x111111], PANTS = [0x2b3a55, 0x3a3a3f, 0x4a4338, 0x23282f];

// 軀幹、頭、頭髮、雙眼相對靜止，合併為單一多色實例網格（6 次繪製降為 3 次），並於每次鏡頭繪製前做視錐裁切
const pieces = pedestrianParts();
const upperBaseGeo = indexGeometry(walkingGeo(pieces.upper));
const armBaseGeo = indexGeometry(walkingGeo(pieces.arm));
const legBaseGeo = indexGeometry(walkingGeo(pieces.leg));
const limbMat = lambert(0xffffff, { vertexColors:true });
const MIRROR_MAX_PEDS = 128;
const pedPasses = [makePedPass(MIRROR_MAX_PEDS), makePedPass(MIRROR_MAX_PEDS), makePedPass(MIRROR_MAX_PEDS), makePedPass(MIRROR_MAX_PEDS), makePedPass(MAX)];
const pedSlotGroups = pedPasses.map((p) => p.grp);
const dryFigures = { upper: upperBaseGeo, near: standingFigure(1), far: standingFigure(0) };
const standingPeds = standingCrowd(dryFigures.near, MAX, '行人', pedSlotGroups);
// 60 公尺外的人在畫面上只剩十幾個像素高，用跟候車人相同的遠景模型。一律依主鏡頭距離切換，後照鏡輪拍才不會跳動
const farPeds = standingCrowd(dryFigures.far, MAX, '行人', pedSlotGroups), FAR2 = 60 ** 2;
let sortedX = -1e9, sortedZ = -1e9;
const walkingPeds = [];
let standingDirty = false;

function rebuildStandingPeds() {
  standingDirty = false;
  standingPeds.clear(); farPeds.clear();
  const { x, z } = camera.position;
  sortedX = x; sortedZ = z;
  for (const p of peds) if (!p.walking) ((p.wx - x) ** 2 + (p.wz - z) ** 2 < FAR2 ? standingPeds : farPeds).people.push(p);
}

const dressPed = (p, rain) => { p.tints = rain ? p.wetTints : p.dryTints; p.umbrella = rain && p.wetTints[0] < 1.5; };   // 記號 +2 是穿雨衣的人
// 雨天行人撐傘或穿連帽雨衣，造型併進身體的網格，不增加繪製次數。候車的人站在候車亭屋簷下，只把雨具拿在手上
let wetFigures = null, waitingFigures = null, wetOn = false;
onEnvironment(({ rain }) => {
  if (rain === wetOn) return;
  wetOn = rain;
  const w = rain ? wetFigures ??= wetPedestrians() : dryFigures;
  for (const p of pedPasses) swapGeometry(p.upper.geometry, w.upper);
  standingPeds.setBase(w.near); farPeds.setBase(w.far);
  for (const p of peds) dressPed(p, rain);
  standingDirty = true;
  setWaitingRain(rain ? waitingFigures ??= wetWaiting() : null);
});

// 5 鏡頭槽（0..3 鏡面、4 主畫面）各自獨立動態緩衝，免鏡子輪拍彼此覆寫，僅處理正在過馬路的行人
function makePedPass(cap) {
  const g = instanceGeometry(upperBaseGeo);
  const cBuf = new THREE.InstancedInterleavedBuffer(new Float32Array(cap * 9), 9).setUsage(THREE.DynamicDrawUsage);
  g.setAttribute('aC0', new THREE.InterleavedBufferAttribute(cBuf, 3, 0));
  g.setAttribute('aC1', new THREE.InterleavedBufferAttribute(cBuf, 3, 3));
  g.setAttribute('aC2', new THREE.InterleavedBufferAttribute(cBuf, 3, 6));
  const grp = new THREE.Group();
  grp.visible = false;
  const upper = new THREE.InstancedMesh(g, multiTintMat, cap);
  upper.userData.perfCat = '行人';
  upper.frustumCulled = false; upper.count = 0; upper.visible = false;
  upper.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  grp.add(upper);
  const makeLimb = (base, material) => {
    const m = new THREE.InstancedMesh(instanceGeometry(base), material, cap * 2);
    m.userData.perfCat = '行人';
    m.frustumCulled = false; m.count = 0; m.visible = false;
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    grp.add(m);
    return m;
  };
  const arm = makeLimb(armBaseGeo,multiTintMat), leg = makeLimb(legBaseGeo,limbMat);
  // 左右手共用一組衣服和膚色，不增加手掌的繪製次數。
  const sleeves = new THREE.InstancedInterleavedBuffer(new Float32Array(cap*6),6,2).setUsage(THREE.DynamicDrawUsage);
  for (const [name,offset] of [['aC0',0],['aC1',3],['aC2',0]]) {
    arm.geometry.setAttribute(name,new THREE.InterleavedBufferAttribute(sleeves,3,offset));
  }
  leg.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap*6),3).setUsage(THREE.DynamicDrawUsage);
  freezeStatic(grp); scene.add(grp);
  return { grp, cap, upper, cBuf, tints: [], leg, arm, sleeves };
}
let lastPedSlot = -1;

const tmpColor = new THREE.Color(), tmp = {};
const pedBodyA = {}, pedBodyO = {};

function writeUpperMat(arr, idx, wx, wy, wz, cs, sn) {
  const o = idx * 16;
  arr[o] = cs; arr[o + 1] = 0; arr[o + 2] = -sn; arr[o + 3] = 0;
  arr[o + 4] = 0; arr[o + 5] = 1; arr[o + 6] = 0; arr[o + 7] = 0;
  arr[o + 8] = sn; arr[o + 9] = 0; arr[o + 10] = cs; arr[o + 11] = 0;
  arr[o + 12] = wx; arr[o + 13] = wy; arr[o + 14] = wz; arr[o + 15] = 1;
}
function writeLimbMat(arr, idx, px, py, pz, cs, sn, rx) {
  const o = idx * 16, cx = Math.cos(rx), sx = Math.sin(rx);
  arr[o] = cs; arr[o + 1] = 0; arr[o + 2] = -sn; arr[o + 3] = 0;
  arr[o + 4] = sn * sx; arr[o + 5] = cx; arr[o + 6] = cs * sx; arr[o + 7] = 0;
  arr[o + 8] = sn * cx; arr[o + 9] = -sx; arr[o + 10] = cs * cx; arr[o + 11] = 0;
  arr[o + 12] = px; arr[o + 13] = py; arr[o + 14] = pz; arr[o + 15] = 1;
}

export function preparePedsForCamera(cam, slot, frustum) {
  const si = slot >= 0 && slot < pedPasses.length ? slot : 4;
  const cur = pedPasses[si];
  if (lastPedSlot >= 0 && lastPedSlot !== si) pedPasses[lastPedSlot].grp.visible = false;
  if (app.school || !peds.length) {
    cur.upper.count = cur.leg.count = cur.arm.count = 0;
    cur.grp.visible = cur.upper.visible = cur.leg.visible = cur.arm.visible = false;
    lastPedSlot = -1;
    standingPeds.hideAll?.();
    farPeds.hideAll?.();
    return;
  }
  cur.grp.visible = true;
  lastPedSlot = si;
  if (standingDirty || (camera.position.x - sortedX) ** 2 + (camera.position.z - sortedZ) ** 2 > 25) rebuildStandingPeds();
  standingPeds.prepare(frustum, si, cam);
  farPeds.prepare(frustum, si, cam);
  const total = walkingPeds.length;
  if (!total) {
    cur.upper.count = cur.leg.count = cur.arm.count = 0;
    cur.upper.visible = cur.leg.visible = cur.arm.visible = false;
    return;
  }
  const pl = frustum.planes;
  const p0x = pl[0].normal.x, p0y = pl[0].normal.y, p0z = pl[0].normal.z, p0c = pl[0].constant + 1.3;
  const p1x = pl[1].normal.x, p1y = pl[1].normal.y, p1z = pl[1].normal.z, p1c = pl[1].constant + 1.3;
  const p2x = pl[2].normal.x, p2y = pl[2].normal.y, p2z = pl[2].normal.z, p2c = pl[2].constant + 1.3;
  const p3x = pl[3].normal.x, p3y = pl[3].normal.y, p3z = pl[3].normal.z, p3c = pl[3].constant + 1.3;
  const p4x = pl[4].normal.x, p4y = pl[4].normal.y, p4z = pl[4].normal.z, p4c = pl[4].constant + 1.3;
  const p5x = pl[5].normal.x, p5y = pl[5].normal.y, p5z = pl[5].normal.z, p5c = pl[5].constant + 1.3;
  const uMat = cur.upper.instanceMatrix.array, lMat = cur.leg.instanceMatrix.array, aMat = cur.arm.instanceMatrix.array;
  const wet = env.rain, uc = cur.cBuf.array, lc = cur.leg.instanceColor.array, ac = cur.sleeves.array, cap = cur.cap;
  const cx = cam.position.x, cz = cam.position.z, farLim = cam.far + 1.5, farLim2 = farLim * farLim;
  let n = 0, recolor = false;
  for (let i = 0; i < total && n < cap; i++) {
    const p = walkingPeds[i], wx = p.wx, wy = p.wy, wz = p.wz, dx = wx - cx, dz = wz - cz;
    if (dx * dx + dz * dz > farLim2) continue;
    const cy = wy + 0.9;
    if (p0x * wx + p0y * cy + p0z * wz + p0c < 0 || p1x * wx + p1y * cy + p1z * wz + p1c < 0 ||
        p2x * wx + p2y * cy + p2z * wz + p2c < 0 || p3x * wx + p3y * cy + p3z * wz + p3c < 0 ||
        p4x * wx + p4y * cy + p4z * wz + p4c < 0 || p5x * wx + p5y * cy + p5z * wz + p5c < 0) continue;
    const cs = p.cs, sn = p.sn, sw = p.sw, tints = p.tints;
    writeUpperMat(uMat, n, wx, wy, wz, cs, sn);
    const i0 = n * 2, i1 = i0 + 1, l0 = i0 * 3, l1 = i1 * 3;
    writeLimbMat(lMat, i0, wx - 0.104 * cs, wy + 0.66, wz + 0.104 * sn, cs, sn, -sw);
    writeLimbMat(lMat, i1, wx + 0.104 * cs, wy + 0.66, wz - 0.104 * sn, cs, sn, sw);
    writeLimbMat(aMat, i0, wx - 0.252 * cs, wy + 1.233, wz + 0.252 * sn, cs, sn, sw * 0.9);
    if (wet && tints[0] < 1.5) aMat.fill(0, i0 * 16, i0 * 16 + 12);   // 撐傘的右手在身體的網格裡，縮掉擺動的這隻
    writeLimbMat(aMat, i1, wx + 0.252 * cs, wy + 1.233, wz - 0.252 * sn, cs, sn, -sw * 0.9);
    // 同一槽位仍是同一組配色時，只更新動作矩陣。配色於建立行人時固定，晴天與雨天各一組。
    if (cur.tints[n] !== tints) {
      cur.tints[n] = tints;
      recolor = true;
      const c9 = n * 9;
      for (let j = 0; j < 9; j++) uc[c9 + j] = tints[j];
      lc[l0] = lc[l1] = p.pr; lc[l0 + 1] = lc[l1 + 1] = p.pg; lc[l0 + 2] = lc[l1 + 2] = p.pb;
      for (let j = 0; j < 6; j++) ac[l0+j] = tints[j];
    }
    n++;
  }
  const show = n > 0;
  cur.upper.count = n; cur.leg.count = cur.arm.count = n * 2;
  cur.upper.visible = cur.leg.visible = cur.arm.visible = show;
  if (show) {
    if (recolor) {
      cur.cBuf.clearUpdateRanges(); cur.cBuf.addUpdateRange(0, n * 9); cur.cBuf.needsUpdate = true;
      cur.leg.instanceColor.clearUpdateRanges(); cur.leg.instanceColor.addUpdateRange(0, n * 6); cur.leg.instanceColor.needsUpdate = true;
      cur.sleeves.clearUpdateRanges(); cur.sleeves.addUpdateRange(0, n * 6); cur.sleeves.needsUpdate = true;
    }
    cur.upper.instanceMatrix.clearUpdateRanges(); cur.upper.instanceMatrix.addUpdateRange(0, n * 16); cur.upper.instanceMatrix.needsUpdate = true;
    cur.leg.instanceMatrix.clearUpdateRanges(); cur.leg.instanceMatrix.addUpdateRange(0, n * 32); cur.leg.instanceMatrix.needsUpdate = true;
    cur.arm.instanceMatrix.clearUpdateRanges(); cur.arm.instanceMatrix.addUpdateRange(0, n * 32); cur.arm.instanceMatrix.needsUpdate = true;
  }
}

function place(p) {
  p.x = p.cx + p.ux * p.off + p.px * p.s;
  p.z = p.cz + p.uz * p.off + p.pz * p.s;
}
// 左右轉角退縮量不同。跨越路緣的半步內平滑移動重心，碰撞用同一高度。
export function curbHeight(p, s) {
  const edge = (s > 0 ? p.rightCurb : p.leftCurb) ?? p.half;
  const t = Math.max(0, Math.min(1, (Math.abs(s) - edge + .28) / .56));
  return .2 * t * t * (3 - 2 * t);
}
function syncPedWorld(p) {
  p.wy = curbHeight(p, p.s);   // 站在人行道上時高一階
  warp(p.x, p.z, tmp);
  p.wx = tmp.x; p.wz = tmp.z;
  const ry = warpH(p.x, p.z, Math.atan2(p.px * p.dir, p.pz * p.dir));
  p.ry = ry; p.cs = Math.cos(ry); p.sn = Math.sin(ry);
  p.sw = p.walking ? 0.65 * Math.sin(p.ph) : 0;
}
// 行人跟行人也不能撞在一起（2026-12-03 使用者）：只跟同一條斑馬線上的人比（p.grp，通常幾個人）。
// 同方向、前面有人就停下來跟著；迎面來的人或站在路邊等的人擋住時，往旁邊（斑馬線寬度內）讓開再走
const PED_D = 0.5;
function pedBlocked(p, ns) {
  const nx = p.cx + p.ux * p.off + p.px * ns, nz = p.cz + p.uz * p.off + p.pz * ns;
  const grp = p.grp;
  for (let i = 0; i < grp.length; i++) {
    const q = grp[i];
    if (q === p) continue;
    const dx = q.x - nx, dz = q.z - nz, d2 = dx * dx + dz * dz;
    if (d2 >= PED_D * PED_D) continue;
    const ox = q.x - p.x, oz = q.z - p.z;
    if (d2 >= ox * ox + oz * oz) continue;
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
  const A = roadBodyInto(pedBodyA, pedShape(p), nx, nz, heading, curbHeight(p, ns));
  const O = roadBodyInto(pedBodyO, pedShape(p), p.x, p.z, heading, curbHeight(p, p.s));
  if (!app.school && Math.abs(bg.x - nx) < 12 && Math.abs(bg.z - nz) < 12) {
    const B = busBody(), g = gap(A, B, 0.08);
    if (g < 0.08 && g < gap(O, B) - 1e-5) return true;
  }
  const near = carsNear(nx, nz, 8);
  for (let i = 0; i < near.length; i++) {
    const c = near[i], B = carBody(c), g = gap(A, B, 0.08);
    if (g < 0.08 && g < gap(O, B) - 1e-5) return c;
  }
  return false;
}

// 路口裡有車正要穿過這條斑馬線（上一個時相進來還沒開走的）：先等它過了再起步。
// 以前行人一變綠燈就走，車在路口裡讓行人，後面的行人一個接一個起步，車一等就是整個行人綠燈（2026-12-07 互卡測試最久 80 秒）
function clearing(p) {
  const near = carsNear(p.cx, p.cz, p.edge + 12);
  for (let i = 0; i < near.length; i++) {
    const c = near[i];
    if (c.parked || c.phase !== 1 || c.node?.id !== p.node) continue;
    const dx = c.x - p.cx, dz = c.z - p.cz, a = dx * p.ux + dz * p.uz, b = dx * p.px + dz * p.pz;
    if (Math.abs(b) < p.edge && a > -12 && a < 3 && Math.abs(c.fx * p.ux + c.fz * p.uz) > 0.5) return true;
  }
  return false;
}
// 無號誌斑馬線（圓環）：這條路上 25 公尺內沒有車往斑馬線開過來、斑馬線上也沒車，才起步（2026-12-08 #11 追蹤項 05 圓環改無號誌）
function gapClear(p) {
  const ux = p.ux, uz = p.uz, px = p.px, pz = p.pz, lim = p.edge + 1;
  const busy = (x, z, fx, fz, v) => {
    const dx = x - p.cx, dz = z - p.cz, a = dx * ux + dz * uz, b = dx * px + dz * pz;
    if (Math.abs(b) > lim || Math.abs(a) > 25) return false;
    return Math.abs(a) < 5 || (v > 1 && a * (fx * ux + fz * uz) < 0);
  };
  const near = carsNear(p.cx, p.cz, 30);
  for (let i = 0; i < near.length; i++) { const c = near[i]; if (!c.parked && c.active && busy(c.x, c.z, c.fx, c.fz, c.v)) return false; }
  return !busy(bg.x, bg.z, bg.fx, bg.fz, Math.abs(bus.v));
}
const inBuilding = (x, z, r) => {
  const w = warp(x, z, tmp);
  return BUILDINGS.some((b) => {
    const dx = w.x - b.wx, dz = w.z - b.wz;
    if (Math.abs(dx) > 30 || Math.abs(dz) > 30) return false;
    const c = Math.cos(b.heading), n = Math.sin(b.heading);
    return Math.abs(dx * c - dz * n) < b.hw + r && Math.abs(dx * n + dz * c) < b.hl + r;
  });
};
const laneCache = [new Map(), new Map()];   // 每條斑馬線的走道，不撐傘、撐傘各一份；路網與柱子固定，用到才算
export function resetPeds(count, rng = 220) {
  peds.length = 0;
  for (const pass of pedPasses) pass.tints.length = 0;
  range = rng;
  const groups = new Map();   // 同一條斑馬線的人
  const n = Math.min(count, MAX);
  for (let tries = 0; tries < n * 8 && peds.length < n; tries++) {
    const arm = pick(ARMS), h = arm.in;   // 斑馬線橫越這條路臂；h 是開進路口的那個半邊
    // 斑馬線中心在路中線上、離路口邊緣 XWALK + 1.5；u 是往路口外的方向，行人沿 (px, pz) 橫越
    // 斑馬線在畫面上跟道路垂直，平面上是斜的（roadnet.js h.xs）：中心照 h.xs(0) 挪，橫越方向 (px, pz) 每走 1 m 橫向也沿道路挪 h.xk
    const sc = h.sOut - XWALK - 1.5 + h.xs(0), C = h.P(sc, 0), u = { x: -C.tx, z: -C.tz }, grp = groups.get(arm) || groups.set(arm, []).get(arm), side = Math.random() < 0.5 ? -1 : 1;
    const R1 = h.P(sc, 1), cross = { x: R1.x - C.x + C.tx * h.xk, z: R1.z - C.z + C.tz * h.xk };
    // half：路緣離路中線多遠（轉角是圓的，路緣在這裡比直線的路邊退後一些，兩側取近的）；edgeR、edgeL：兩側的等候位置，edge 取遠的
    const umbrella = env.rain && peds.length % 3 !== 2, cache = laneCache[+umbrella];
    let lanes = cache.get(arm);
    if (!lanes) cache.set(arm, lanes = pedLanes(h, sc, C, u, cross, umbrella, polesNear, inBuilding));
    const open = lanes.filter((l) => grp.every((q) => Math.abs(q.home - l.off) > LANE_GAP - 0.01));   // 每人走自己的走道，兩側的人都不重疊
    if (!open.length) continue;
    const lane = pick(open), { off, edgeR, edgeL } = lane, half = Math.min(lane.right, lane.left), edge = Math.max(edgeR, edgeL);
    const p = {
      arm, node: arm.node.id, half, edge, edgeR, edgeL, rightCurb: lane.right, leftCurb: lane.left,
      cx: C.x, cz: C.z, px: cross.x, pz: cross.z, ux: u.x, uz: u.z, off, offT: off, home: off, grp,
      s: side * (side > 0 ? edgeR : edgeL), dir: -side, walking: false, yieldedTo: false, wait: rand(0, 15), speed: rand(1.6, 1.9), x: 0, z: 0,
      wx: 0, wy: 0, wz: 0, ry: 0, cs: 1, sn: 0, sw: 0,
    };
    place(p);
    if (Math.hypot(p.x - bg.x, p.z - bg.z) < 8 ||
        peds.some((q) => Math.hypot(q.x - p.x, q.z - p.z) < PED_D + 0.1) ||
        cars.some((c) => Math.abs(c.x - p.x) < c.len / 2 + 2 && Math.abs(c.z - p.z) < c.len / 2 + 2 &&
          gap(body(SHAPES.ped, p.x, p.z, 0), body(SHAPES[c.kind], c.x, c.z, c.h)) < 1.25)) continue;
    const shirt = pick(COLORS), skin = pick(SKINS), pants = pick(PANTS), hair = pick(HAIRS);
    tmpColor.set(shirt); p.sr = tmpColor.r; p.sg = tmpColor.g; p.sb = tmpColor.b;
    tmpColor.set(skin); p.kr = tmpColor.r; p.kg = tmpColor.g; p.kb = tmpColor.b;
    tmpColor.set(pants); p.pr = tmpColor.r; p.pg = tmpColor.g; p.pb = tmpColor.b;
    tmpColor.set(hair); p.hr = tmpColor.r; p.hg = tmpColor.g; p.hb = tmpColor.b;
    p.dryTints = p.wetTints = new Float32Array([p.sr, p.sg, p.sb, p.kr, p.kg, p.kb, p.hr, p.hg, p.hb, p.pr, p.pg, p.pb]);
    // 每三人有一人雨天穿雨衣，其餘撐傘。雨衣蓋掉上衣的顏色，記號加在紅色值上（+2），著色器會扣掉
    if (peds.length % 3 === 2) {
      p.wetTints = p.dryTints.slice();
      tmpColor.setHex(RAINCOATS[peds.length % 9 === 8 ? 1 : 0]).toArray(p.wetTints);
      p.wetTints[0] += 2;
    }
    dressPed(p, env.rain);
    p.ph = rand(0, 6.28);
    syncPedWorld(p);
    peds.push(p); grp.push(p);
  }
  walkingPeds.length = 0;
  standingDirty = true;
  for (const pp of pedPasses) { pp.upper.count = pp.leg.count = pp.arm.count = 0; pp.grp.visible = pp.upper.visible = pp.leg.visible = pp.arm.visible = false; }
  lastPedSlot = -1;
  resetPedIndex();
  updatePeds(0);
  rebuildStandingPeds();
}

export function updatePeds(stepDt, farDt = stepDt, first = true) {
  const maxD2 = (range + 40) * (range + 40), bx = bg.x, bz = bg.z, len = peds.length;
  for (let k = 0; k < len; k++) {
    const p = peds[k];
    if (first) p.nearBus = Math.abs(p.x - bx) < 24 && Math.abs(p.z - bz) < 24;
    const dt = p.nearBus ? stepDt : farDt;
    if (!dt && stepDt) continue;
    const oldX = p.x, oldZ = p.z;
    // 凍結距離要蓋過車流的啟用範圍（車：直線距離 range，已啟用的到 range + 30 才凍結）。以前用 |dx|+|dz| > 1.3 range，斜角方向車還在動、前面的行人已經凍結，車就一直等它（2026-12-07 互卡）
    const dpx = p.x - bx, dpz = p.z - bz;
    if (dt > 0 && !p.yieldedTo && dpx * dpx + dpz * dpz > maxD2) continue;
    const was = p.walking;
    if (was && !p._inWalk) { p._inWalk = true; walkingPeds.push(p); setPedWalking(p, true); standingDirty = true; }
    let halt = false;
    const previousBlocker = p.waitingFor;
    p.waitingFor = null;
    if (p.walking) {
      let ns = p.s + p.dir * p.speed * dt;
      const target = laneTarget(p), shifting = dt > 0 && offLane(p, ns, dt);
      if (shifting) ns = p.s;
      const m = 1.2 * dt, side = target - p.off;
      const off = Math.abs(side) <= m ? target : p.off + Math.sign(side) * m;
      if (off !== p.off && !stepBlocked(p, p.s, off)) { p.off = off; place(p); }   // 側移也先檢查，不能跨進停住的車
      if (dt > 0) p.waitingFor = stepBlocked(p, ns, p.off) || null;
      const car = p.waitingFor;
      if (trafficTrace.enabled && car?.kind && previousBlocker !== car) {
        trafficTrace.add({ time: app.time, reason: '行人下一步受阻', id: car.id, kind: car.kind,
          car: [car.x, car.z, car.h, car.v], pedestrian: [p.x, p.z, p.dir, p.speed], crossing: p.node });
      }
      // 差一步就上人行道，卻被站在路緣等候的人擋住：2 秒後從人縫走過去，一上人行道就停。否則會一直站在車道邊，車也一直讓。
      const crowded = dt > 0 && !p.waitingFor && pedBlocked(p, ns), squeeze = p.crowdT > 2;
      p.crowdT = squeeze || (crowded && p.s * p.dir > p.half - 1.5) ? (p.crowdT || 0) + dt : 0;
      if (p.waitingFor || shifting || (crowded && !squeeze)) halt = true; else p.s = ns;
      // 被同一台車擋住超過 4 秒（車頭停在斑馬線上、車又在讓我）：掉頭走回原來那側，之後再等下一次綠燈。
      // 以前人等車、車等人，後面的車跟著卡在路口裡（2026-12-07 互卡）。被公車擋住照樣等公車開走
      p.haltT = car?.kind && car === previousBlocker ? (p.haltT || 0) + dt : 0;
      if (p.haltT > 0.5 && car.kind) p.offT = car.fx * p.ux + car.fz * p.uz > 0 ? 1.4 : -1.4;   // 被停下來的車頭擋住：從車頭前面繞過去，車子不必倒退
      if (p.haltT > 4) { p.dir = -p.dir; p.haltT = 0; }
      // 已走上對側人行道但等候點擠滿人：原地等下一輪，避免在兩人之間反覆側移，讓路口車流一直等。
      const arrived = p.s * p.dir >= waitEdge(p);
      if (arrived || ((halt || squeeze) && !car && p.s * p.dir > p.half && offRoad(p.x, p.z) > standRoom(p))) {
        p.crowdT = 0;
        if (arrived) p.s = p.dir * waitEdge(p);
        p.offT = p.home;
        p.dir = -p.dir; p.walking = false; p.yieldedTo = false; p._inWalk = false; setPedWalking(p, false); p.wait = rand(4, 25);
        const wi = walkingPeds.indexOf(p); if (wi >= 0) { const last = walkingPeds.pop(); if (wi < walkingPeds.length) walkingPeds[wi] = last; }
        standingDirty = true;
      }
    } else {
      p.wait -= dt;
      if (p.wait <= 0 && (p.arm.node.signal ? walkLeftFor(p.arm) > crossTime(p) + 0.4 && !clearing(p) : gapClear(p))) {
        p.walking = true; p._inWalk = true; setPedWalking(p, true); walkingPeds.push(p); standingDirty = true;
      }
    }
    if (!was && !p.walking && dt > 0) continue;   // 站著等的人不用重算位置
    if (p.walking && !halt) p.ph += dt * p.speed * 4.6;   // 步伐：走得越快擺得越快
    place(p);
    movePedIndex(p, oldX, oldZ);
    syncPedWorld(p);
  }
}

export function serializePedsForWorker() {
  const out = new Array(peds.length);
  for (let i = 0; i < peds.length; i++) {
    const p = peds[i];
    out[i] = {
      armKey: p.arm.node.id * 16 + p.arm.node.arms.indexOf(p.arm),
      node: p.node, half: p.half, edge: p.edge, edgeR: p.edgeR, edgeL: p.edgeL, home: p.home, rightCurb: p.rightCurb, leftCurb: p.leftCurb,
      cx: p.cx, cz: p.cz, px: p.px, pz: p.pz, ux: p.ux, uz: p.uz, off: p.off, offT: p.offT,
      s: p.s, dir: p.dir, walking: p.walking, yieldedTo: p.yieldedTo, wait: p.wait, speed: p.speed,
      x: p.x, z: p.z, wx: p.wx, wy: p.wy, wz: p.wz, cs: p.cs, sn: p.sn, sw: p.sw, ph: p.ph, umbrella: p.umbrella,
    };
  }
  return out;
}

let pedExtrapSteps = 0;
export function extrapolatePeds(dt) {
  if (app.school || pedExtrapSteps >= 2 || !(dt > 0) || !walkingPeds.length) return;
  pedExtrapSteps++;
  for (let i = 0; i < walkingPeds.length; i++) {
    const p = walkingPeds[i];
    if (!p.walking) continue;
    const d = p.speed * dt;
    p.wx += p.sn * d;
    p.wz += p.cs * d;
  }
}

export function applyPedSnapshot(buf) {
  pedExtrapSteps = 0;
  const v = viewSnapshot(buf), nPeds = Math.min(v.hdr[1] | 0, peds.length), pa = v.peds, pf = v.pedFlags;
  for (let i = 0; i < nPeds; i++) {
    const p = peds[i], o = i * PED_FLOATS, flags = pf[i * PED_FLAG_STRIDE];
    const walking = (flags & 1) !== 0, dir = (flags & 2) ? 1 : -1;
    const oldX = p.x, oldZ = p.z, wasWalking = p.walking;
    p.x = pa[o]; p.z = pa[o + 1]; p.wx = pa[o + 2]; p.wy = pa[o + 3];
    p.wz = pa[o + 4]; p.cs = pa[o + 5]; p.sn = pa[o + 6]; p.sw = pa[o + 7];
    p.walking = walking; p.dir = dir; p.yieldedTo = (flags & 4) !== 0;
    if (walking !== wasWalking) {
      setPedWalking(p, walking);
      standingDirty = true;
      if (walking) { if (!p._inWalk) { p._inWalk = true; walkingPeds.push(p); } }
      else if (p._inWalk) {
        p._inWalk = false;
        const wi = walkingPeds.indexOf(p);
        if (wi >= 0) { const last = walkingPeds.pop(); if (wi < walkingPeds.length) walkingPeds[wi] = last; }
      }
    }
    if (p.x !== oldX || p.z !== oldZ) movePedIndex(p, oldX, oldZ);
  }
}