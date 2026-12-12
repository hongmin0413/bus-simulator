// 行人：在有斑馬線的路口（號誌路口、圓環）走斑馬線過馬路。號誌路口要行人綠燈、而且剩下的時間夠走完才會起步；圓環沒有號誌，看兩邊沒車開過來才走
import { XWALK, warp, warpH, rand, pick } from './config.js';
import { NODES, curbLat } from './roadnet.js';
import { THREE, scene, lambert, walkLeftFor, boxGeo, multiTintMat, multiTintMat4, freezeStatic } from './world.js';
import { bg, bus, app } from './state.js';
import { cars, carsNear, trafficTrace, movePedIndex, resetPedIndex, setPedWalking, carBody, roadBodyInto, busBody } from './traffic.js';
import { SHAPES, body, gap } from './collide.js';

export const peds = [];   // { x, z, walking, ... }（道路平面座標）；walking = 正在馬路上
const ARMS = NODES.filter((n) => n.xwalk).flatMap((n) => n.arms);   // 有斑馬線的路臂（號誌路口、圓環每條路臂都有）
const MAX = 300;
let range = 220;   // 離公車超過這麼遠的行人原地不動（跟車流一樣只算周圍一圈）
const COLORS = [0xe57373, 0x64b5f6, 0xffd54f, 0x81c784, 0xba68c8, 0xff8a65, 0x4dd0e1, 0xf06292, 0xeeeeee, 0x455a64];
const SKINS = [0xf1c9a5, 0xe0b48f, 0xc98f6a, 0x9d6b47], HAIRS = [0x1b1612, 0x2a2018, 0x4a3524, 0x8a8a8a, 0x111111], PANTS = [0x2b3a55, 0x3a3a3f, 0x4a4338, 0x23282f];

// 軀幹、頭、頭髮、雙眼相對靜止，合併為單一多色實例網格（6 次繪製降為 3 次），並於每次鏡頭繪製前做視錐裁切
function buildUpperBaseGeo() {
  const specs = [
    { geo: boxGeo([[0.44, 0.6, 0.25, 0, 0.98, 0, 0xffffff, 0.09]], 1), slot: 1, col: 0xffffff },
    { geo: new THREE.SphereGeometry(0.15, 10, 8).translate(0, 1.43, 0.01), slot: 2, col: 0xffffff },
    { geo: new THREE.SphereGeometry(0.162, 10, 6, 0, Math.PI * 2, 0, Math.PI * 0.42).translate(0, 1.45, 0), slot: 3, col: 0xffffff },
    { geo: new THREE.SphereGeometry(0.02, 8, 6).translate(-0.055, 1.44, 0.147), slot: 0, col: 0x14100c },
    { geo: new THREE.SphereGeometry(0.02, 8, 6).translate(0.055, 1.44, 0.147), slot: 0, col: 0x14100c },
  ];
  const prepared = specs.map((sp) => {
    const owned = !!sp.geo.index;
    const g = owned ? sp.geo.toNonIndexed() : sp.geo;
    return { g, owned, orig: sp.geo, slot: sp.slot, col: new THREE.Color(sp.col), n: g.attributes.position.count };
  });
  const total = prepared.reduce((s, p) => s + p.n, 0);
  const pos = new Float32Array(total * 3), nor = new Float32Array(total * 3), col = new Float32Array(total * 3), tint = new Float32Array(total);
  let vo = 0;
  for (const p of prepared) {
    const o3 = vo * 3;
    pos.set(p.g.attributes.position.array, o3);
    nor.set(p.g.attributes.normal.array, o3);
    const r = p.col.r, g = p.col.g, b = p.col.b;
    for (let i = 0; i < p.n; i++) {
      const k = o3 + i * 3;
      col[k] = r; col[k + 1] = g; col[k + 2] = b;
      tint[vo + i] = p.slot;
    }
    vo += p.n;
    if (p.owned) p.g.dispose();
    p.orig.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  out.setAttribute('color', new THREE.BufferAttribute(col, 3));
  out.setAttribute('aTint', new THREE.BufferAttribute(tint, 1));
  return out;
}
const upperBaseGeo = buildUpperBaseGeo();
const limbMat = lambert(0xffffff);
const limbGeo = (w, h, d) => boxGeo([[w, h, d, 0, -h / 2, 0, 0xffffff, w * 0.45]], 1);   // 軸在頂端；圓角方塊（使用者：行人要有點圓弧）。2026-12-04 效能：行人一次上百個，圓角只切一刀（每塊 300 降到 108 個三角形）
const legBaseGeo = limbGeo(0.17, 0.66, 0.17), armBaseGeo = limbGeo(0.11, 0.54, 0.11);

// 站立等候的行人（佔 85%+）四肢不擺動，合併為單一靜態全身 InstancedMesh，僅在起步／停下時更新，每格零 bufferSubData
function buildStandingPedGeo() {
  const specs = [
    { geo: upperBaseGeo, slot: null, owned: false },
    { geo: legBaseGeo.clone().translate(-0.11, 0.66, 0), slot: 4, owned: true },
    { geo: legBaseGeo.clone().translate(0.11, 0.66, 0), slot: 4, owned: true },
    { geo: armBaseGeo.clone().translate(-0.3, 1.27, 0), slot: 1, owned: true },
    { geo: armBaseGeo.clone().translate(0.3, 1.27, 0), slot: 1, owned: true },
  ];
  const total = specs.reduce((s, p) => s + p.geo.attributes.position.count, 0);
  const pos = new Float32Array(total * 3), nor = new Float32Array(total * 3), col = new Float32Array(total * 3), tint = new Float32Array(total);
  let vo = 0;
  for (const sp of specs) {
    const g = sp.geo, n = g.attributes.position.count, o3 = vo * 3;
    pos.set(g.attributes.position.array, o3);
    nor.set(g.attributes.normal.array, o3);
    col.set(g.attributes.color.array, o3);
    if (sp.slot === null) tint.set(g.attributes.aTint.array, vo);
    else tint.fill(sp.slot, vo, vo + n);
    vo += n;
    if (sp.owned) g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  out.setAttribute('color', new THREE.BufferAttribute(col, 3));
  out.setAttribute('aTint', new THREE.BufferAttribute(tint, 1));
  const cBuf = new THREE.InstancedInterleavedBuffer(new Float32Array(MAX * 12), 12).setUsage(THREE.DynamicDrawUsage);
  out.setAttribute('aC0', new THREE.InterleavedBufferAttribute(cBuf, 3, 0));
  out.setAttribute('aC1', new THREE.InterleavedBufferAttribute(cBuf, 3, 3));
  out.setAttribute('aC2', new THREE.InterleavedBufferAttribute(cBuf, 3, 6));
  out.setAttribute('aC3', new THREE.InterleavedBufferAttribute(cBuf, 3, 9));
  return { geo: out, cBuf };
}
const { geo: standPedGeo, cBuf: standPedCBuf } = buildStandingPedGeo();
const standingPedM = new THREE.InstancedMesh(standPedGeo, multiTintMat4, MAX);
standingPedM.frustumCulled = false; standingPedM.count = 0; standingPedM.visible = false;
standingPedM.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
freezeStatic(standingPedM); scene.add(standingPedM);
const walkingPeds = [];
let standingDirty = false;

function rebuildStandingPeds() {
  standingDirty = false;
  if (app.school || !peds.length) { standingPedM.count = 0; standingPedM.visible = false; return; }
  const matArr = standingPedM.instanceMatrix.array, ca = standPedCBuf.array;
  let n = 0;
  for (let i = 0; i < peds.length; i++) {
    const p = peds[i];
    if (p.walking) continue;
    writeUpperMat(matArr, n, p.wx, p.wy, p.wz, p.cs, p.sn);
    const c12 = n * 12;
    ca[c12] = p.sr; ca[c12 + 1] = p.sg; ca[c12 + 2] = p.sb;
    ca[c12 + 3] = p.kr; ca[c12 + 4] = p.kg; ca[c12 + 5] = p.kb;
    ca[c12 + 6] = p.hr; ca[c12 + 7] = p.hg; ca[c12 + 8] = p.hb;
    ca[c12 + 9] = p.pr; ca[c12 + 10] = p.pg; ca[c12 + 11] = p.pb;
    n++;
  }
  standingPedM.count = n;
  standingPedM.visible = n > 0;
  if (n > 0) {
    standingPedM.instanceMatrix.clearUpdateRanges(); standingPedM.instanceMatrix.addUpdateRange(0, n * 16); standingPedM.instanceMatrix.needsUpdate = true;
    standPedCBuf.clearUpdateRanges(); standPedCBuf.addUpdateRange(0, n * 12); standPedCBuf.needsUpdate = true;
  }
}

// 鏡子（pass 0）與主畫面（pass 1）各自獨立動態緩衝，僅處理正在過馬路的行人
function makePedPass() {
  const g = new THREE.BufferGeometry();
  for (const k in upperBaseGeo.attributes) g.setAttribute(k, upperBaseGeo.attributes[k]);
  const cBuf = new THREE.InstancedInterleavedBuffer(new Float32Array(MAX * 9), 9).setUsage(THREE.DynamicDrawUsage);
  g.setAttribute('aC0', new THREE.InterleavedBufferAttribute(cBuf, 3, 0));
  g.setAttribute('aC1', new THREE.InterleavedBufferAttribute(cBuf, 3, 3));
  g.setAttribute('aC2', new THREE.InterleavedBufferAttribute(cBuf, 3, 6));
  const upper = new THREE.InstancedMesh(g, multiTintMat, MAX);
  upper.frustumCulled = false; upper.count = 0; upper.visible = false;
  upper.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  freezeStatic(upper); scene.add(upper);
  const makeLimb = (base) => {
    const m = new THREE.InstancedMesh(base, limbMat, MAX * 2);
    m.frustumCulled = false; m.count = 0; m.visible = false;
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 2 * 3), 3).setUsage(THREE.DynamicDrawUsage);
    freezeStatic(m); scene.add(m);
    return m;
  };
  return { upper, cBuf, leg: makeLimb(legBaseGeo), arm: makeLimb(armBaseGeo) };
}
const pedPasses = [makePedPass(), makePedPass()];

const tmpColor = new THREE.Color(), tmp = {};
const pedBodyA = {}, pedBodyO = {};
const frustum = new THREE.Frustum(), projMat = new THREE.Matrix4();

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

export function preparePedsForCamera(cam, pass = 1) {
  const cur = pedPasses[pass], oth = pedPasses[1 - pass];
  oth.upper.visible = oth.leg.visible = oth.arm.visible = false;
  if (app.school || !peds.length) {
    standingPedM.visible = false;
    cur.upper.count = cur.leg.count = cur.arm.count = 0;
    cur.upper.visible = cur.leg.visible = cur.arm.visible = false;
    return;
  }
  if (standingDirty) rebuildStandingPeds();
  else standingPedM.visible = standingPedM.count > 0;
  const total = walkingPeds.length;
  if (!total) {
    cur.upper.count = cur.leg.count = cur.arm.count = 0;
    cur.upper.visible = cur.leg.visible = cur.arm.visible = false;
    return;
  }
  projMat.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
  frustum.setFromProjectionMatrix(projMat);
  const pl = frustum.planes;
  const p0x = pl[0].normal.x, p0y = pl[0].normal.y, p0z = pl[0].normal.z, p0c = pl[0].constant + 1.3;
  const p1x = pl[1].normal.x, p1y = pl[1].normal.y, p1z = pl[1].normal.z, p1c = pl[1].constant + 1.3;
  const p2x = pl[2].normal.x, p2y = pl[2].normal.y, p2z = pl[2].normal.z, p2c = pl[2].constant + 1.3;
  const p3x = pl[3].normal.x, p3y = pl[3].normal.y, p3z = pl[3].normal.z, p3c = pl[3].constant + 1.3;
  const p4x = pl[4].normal.x, p4y = pl[4].normal.y, p4z = pl[4].normal.z, p4c = pl[4].constant + 1.3;
  const p5x = pl[5].normal.x, p5y = pl[5].normal.y, p5z = pl[5].normal.z, p5c = pl[5].constant + 1.3;
  const uMat = cur.upper.instanceMatrix.array, lMat = cur.leg.instanceMatrix.array, aMat = cur.arm.instanceMatrix.array;
  const uc = cur.cBuf.array, lc = cur.leg.instanceColor.array, ac = cur.arm.instanceColor.array;
  const cx = cam.position.x, cz = cam.position.z, farLim = cam.far + 1.5, farLim2 = farLim * farLim;
  let n = 0;
  for (let i = 0; i < total; i++) {
    const p = walkingPeds[i], wx = p.wx, wy = p.wy, wz = p.wz, dx = wx - cx, dz = wz - cz;
    if (dx * dx + dz * dz > farLim2) continue;
    const cy = wy + 0.9;
    if (p0x * wx + p0y * cy + p0z * wz + p0c < 0 || p1x * wx + p1y * cy + p1z * wz + p1c < 0 ||
        p2x * wx + p2y * cy + p2z * wz + p2c < 0 || p3x * wx + p3y * cy + p3z * wz + p3c < 0 ||
        p4x * wx + p4y * cy + p4z * wz + p4c < 0 || p5x * wx + p5y * cy + p5z * wz + p5c < 0) continue;
    const cs = p.cs, sn = p.sn, sw = p.sw;
    writeUpperMat(uMat, n, wx, wy, wz, cs, sn);
    const c9 = n * 9;
    uc[c9] = p.sr; uc[c9 + 1] = p.sg; uc[c9 + 2] = p.sb;
    uc[c9 + 3] = p.kr; uc[c9 + 4] = p.kg; uc[c9 + 5] = p.kb;
    uc[c9 + 6] = p.hr; uc[c9 + 7] = p.hg; uc[c9 + 8] = p.hb;
    const i0 = n * 2, i1 = i0 + 1, l0 = i0 * 3, l1 = i1 * 3;
    writeLimbMat(lMat, i0, wx - 0.11 * cs, wy + 0.66, wz + 0.11 * sn, cs, sn, -sw);
    writeLimbMat(lMat, i1, wx + 0.11 * cs, wy + 0.66, wz - 0.11 * sn, cs, sn, sw);
    writeLimbMat(aMat, i0, wx - 0.3 * cs, wy + 1.27, wz + 0.3 * sn, cs, sn, sw * 0.9);
    writeLimbMat(aMat, i1, wx + 0.3 * cs, wy + 1.27, wz - 0.3 * sn, cs, sn, -sw * 0.9);
    lc[l0] = lc[l1] = p.pr; lc[l0 + 1] = lc[l1 + 1] = p.pg; lc[l0 + 2] = lc[l1 + 2] = p.pb;
    ac[l0] = ac[l1] = p.sr; ac[l0 + 1] = ac[l1 + 1] = p.sg; ac[l0 + 2] = ac[l1 + 2] = p.sb;
    n++;
  }
  const show = n > 0;
  cur.upper.count = n; cur.leg.count = cur.arm.count = n * 2;
  cur.upper.visible = cur.leg.visible = cur.arm.visible = show;
  if (show) {
    cur.upper.instanceMatrix.clearUpdateRanges(); cur.upper.instanceMatrix.addUpdateRange(0, n * 16); cur.upper.instanceMatrix.needsUpdate = true;
    cur.cBuf.clearUpdateRanges(); cur.cBuf.addUpdateRange(0, n * 9); cur.cBuf.needsUpdate = true;
    cur.leg.instanceMatrix.clearUpdateRanges(); cur.leg.instanceMatrix.addUpdateRange(0, n * 32); cur.leg.instanceMatrix.needsUpdate = true;
    cur.leg.instanceColor.clearUpdateRanges(); cur.leg.instanceColor.addUpdateRange(0, n * 6); cur.leg.instanceColor.needsUpdate = true;
    cur.arm.instanceMatrix.clearUpdateRanges(); cur.arm.instanceMatrix.addUpdateRange(0, n * 32); cur.arm.instanceMatrix.needsUpdate = true;
    cur.arm.instanceColor.clearUpdateRanges(); cur.arm.instanceColor.addUpdateRange(0, n * 6); cur.arm.instanceColor.needsUpdate = true;
  }
}

function place(p) {
  p.x = p.cx + p.ux * p.off + p.px * p.s;
  p.z = p.cz + p.uz * p.off + p.pz * p.s;
}
function syncPedWorld(p) {
  p.wy = Math.abs(p.s) > p.half ? 0.2 : 0;   // 站在人行道上時高一階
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
  const A = roadBodyInto(pedBodyA, SHAPES.ped, nx, nz, heading, Math.abs(ns) > p.half ? 0.2 : 0);
  const O = roadBodyInto(pedBodyO, SHAPES.ped, p.x, p.z, heading, Math.abs(p.s) > p.half ? 0.2 : 0);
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
export function resetPeds(count, rng = 220) {
  peds.length = 0;
  range = rng;
  const groups = new Map();   // 同一條斑馬線的人
  const n = Math.min(count, MAX);
  for (let tries = 0; tries < n * 8 && peds.length < n; tries++) {
    const arm = pick(ARMS), h = arm.in;   // 斑馬線橫越這條路臂；h 是開進路口的那個半邊
    // 斑馬線中心在路中線上、離路口邊緣 XWALK + 1.5；u 是往路口外的方向，行人沿 (px, pz) 橫越
    const sc = h.sOut - XWALK - 1.5, C = h.P(sc, 0), u = { x: -C.tx, z: -C.tz }, grp = groups.get(arm) || groups.set(arm, []).get(arm), side = Math.random() < 0.5 ? -1 : 1;
    let off = rand(-1.1, 1.1);
    for (let t = 0; t < 6 && grp.some((q) => q.s * side > 0 && Math.abs(q.off - off) < PED_D); t++) off = rand(-1.1, 1.1);   // 站在路邊等的人不要疊在一起
    // half：路緣離路中線多遠（轉角是圓的，路緣在這裡比直線的路邊退後一些，兩側取近的）；edge：等候位置（人行道邊）
    const ra = curbLat(h, sc - off), rb = curbLat(h.rev, h.len - sc + off), half = Math.min(ra, rb), edge = Math.max(ra, rb) + 0.6;
    const p = {
      arm, node: arm.node.id, half, edge,
      cx: C.x, cz: C.z, px: -u.z, pz: u.x, ux: u.x, uz: u.z, off, offT: off, grp,
      s: side * edge, dir: -side, walking: false, yieldedTo: false, wait: rand(0, 15), speed: rand(1.6, 1.9), x: 0, z: 0,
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
    p.ph = rand(0, 6.28);
    syncPedWorld(p);
    peds.push(p); grp.push(p);
  }
  walkingPeds.length = 0;
  standingDirty = true;
  for (const pp of pedPasses) { pp.upper.count = pp.leg.count = pp.arm.count = 0; pp.upper.visible = pp.leg.visible = pp.arm.visible = false; }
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
      if (p.s * p.dir >= p.edge) {
        p.s = p.dir * p.edge; p.dir = -p.dir; p.walking = false; p.yieldedTo = false; p._inWalk = false; setPedWalking(p, false); p.wait = rand(4, 25);
        const wi = walkingPeds.indexOf(p); if (wi >= 0) { const last = walkingPeds.pop(); if (wi < walkingPeds.length) walkingPeds[wi] = last; }
        standingDirty = true;
      }
    } else {
      p.wait -= dt;
      if (p.wait <= 0 && (p.arm.node.signal ? walkLeftFor(p.arm) > (2 * p.edge) / p.speed + 0.4 && !clearing(p) : gapClear(p))) {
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