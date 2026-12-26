// 公車模型與行駛物理
import { dims, clamp, angDiff, unwarp, unwarpH, warp, warpH, DEPOT } from './config.js';
import { worldHillY } from './hill.js';
import { isSolid, solidKind, offRoad } from './roadnet.js';
import { THREE, scene, box, boxGeo, vcMat, vcMatInst, lambert, basic, winMat, sitter, person, stops, BUILDINGS, mergeStatic, freezeStatic, fixGlassSides, instanceGeometry } from './world.js';
import { vehicleShade, vehicleShadeInst } from './scenery.js';
import { bus, bg, eng, game, zone, input, tilt, app, refreshGrid, loadFactor, LAMP } from './state.js';
import { updateEngine } from './engine.js';
import { cars, carsNear, polesNear, pedsNear, addTrafficCar } from './traffic.js';
import { notifyWorkerCarStopped } from './sim-bridge.js';
import { addPoints, FINE } from './ui.js';
import { sfx } from './audio.js';
import { updateSignals, lampOn } from './signals.js';
import { peds, curbHeight } from './peds.js';
import { SHAPES, busShape, rect, body, bodyInto, bodyIntoSC, gap, postGap, pedShape } from './collide.js';
import { updateRules, updateComfort, checkDoors } from './rules.js';
import { OX, OZ, groundY, schoolBlocked, schoolCrash, schoolCurb, curbLift, COACHES, SCHOOL_OBSTACLES } from './school.js';
import { env, setEnvBeam, gripFactor } from './environment.js';
import { packMerged } from './geometry-pack.js';
import { buildBus, CITY, SCHOOL_BUS, PEDAL_REST, PEDAL_TRAVEL } from './busmodel.js';
function prepareRig(spec) {
  const r = buildBus(spec);
  // 不透明的車身與車內最先畫，被擋住的街景就不必計算像素
  r.mesh.traverse((o) => { if (o.isMesh && !o.material.transparent && !o.renderOrder) o.renderOrder = -1; });
  fixGlassSides(r.mesh); packMerged(r.mesh);
  return r;
}
// 開頁只建市區公車。駕訓班車與總站停放車在選單出現後才建，縮短「載入中…」；進關前一定會建好（buildOtherBuses）。
// 建造順序固定是市區、駕訓班、停放車，貼圖圖集的排列才會一樣。
export const rigs = { city: prepareRig(CITY) };
// 總站左右兩格停著的別台公車：跟市區公車一樣，但路線牌是空的（沒有號碼、站名），沒有司機。只有一般關卡才放（setupDepot）
const DEPOT_SLOTS = [-2, -1, 1, 2];   // 中間那格（0）是玩家的，其他四格各停一台
const DEPOT_PLATES = ['KKA-6102', 'KKA-7351', 'KKA-8093', 'KKB-1275'];   // 玩家那台是 KKA-8256
/* 2026-12-07 效能：四台一樣的公車原本各自複製一份（每台約 16 個網格，每格畫 4×16 次）。改成每個網格一個 InstancedMesh、四個實例：
   每格只畫約 16 次，形狀與材質共用、不另外複製。四台擺在相鄰車格，啟用範圍幾乎同時進出，共用一個群組切換顯示 */
const depotGroup = new THREE.Group(), depotParts = [], depotSets = [[], []];   // [InstancedMesh, 相對於公車原點的矩陣]
depotGroup.visible = false;
function buildDepot() {
  const depotBase = buildBus({ ...CITY, sign: '', plates: DEPOT_PLATES }, { driver: false, noCabin: true });
  depotBase.cabin.parent.remove(depotBase.cabin); mergeStatic(depotBase.mesh); packMerged(depotBase.mesh);   // 2026-12-02 渲染優化：停著的公車不會動，一台一百多個網格依材質併成幾個（四台共用這一台的形狀）
  scene.remove(depotBase.mesh);
  depotBase.mesh.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(depotBase.mesh.matrixWorld).invert();
  const depotMats = new Map();
  const instMat = (m) => {
    if (m === vcMat) return vcMatInst;
    if (m === vehicleShade) return vehicleShadeInst;
    let c = depotMats.get(m);
    if (!c) {
      c = m.clone();
      c.onBeforeCompile = m.onBeforeCompile;
      c.customProgramCacheKey = m.customProgramCacheKey;
      depotMats.set(m, c);
    }
    return c;
  };
  depotBase.mesh.traverse((o) => {
    if (!o.isMesh) return;
    for (let p = o; p; p = p.parent) if (!p.visible && p !== depotBase.mesh) return;   // 看不到的（例如沒有乘客的乘客網格）不放
    const mat = Array.isArray(o.material) ? o.material.map(instMat) : instMat(o.material);
    const rel = new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld);
    // 同一形狀各建正序、倒序兩個網格，共用頂點。實例只能從頭畫幾個，兩種順序才能跳過任一端看不到的車
    for (const reverse of [0, 1]) {
      const im = new THREE.InstancedMesh(reverse ? instanceGeometry(o.geometry) : o.geometry, mat, DEPOT_SLOTS.length);
      im.renderOrder = o.renderOrder; im.frustumCulled = false; im.visible = !reverse;
      depotParts.push([im, rel, reverse]);
      depotSets[reverse].push(im);
      depotGroup.add(im);
    }
  });
  depotParts.push([depotBase.numbers, new THREE.Matrix4()]);   // 車號各台不同，另外一個網格
  depotGroup.add(depotBase.numbers);
  fixGlassSides(depotGroup);
  freezeStatic(depotGroup);
}
const laterBuses = [() => { rigs.school = prepareRig(SCHOOL_BUS); rigs.school.mesh.visible = false; }, buildDepot];
// 建下一台還沒建的公車；全部建好時回傳 true
export function buildNextBus() { laterBuses.shift()?.(); return !laterBuses.length; }
export function buildOtherBuses() { while (!buildNextBus()); }
// 每台各給一個不畫的定位物件當 mesh：碰撞與粗篩讀它的 position、rotation；車流依距離切換它的 visible 時，四台有任一台啟用就顯示整個群組
const depotProxies = DEPOT_SLOTS.map(() => {
  const o = new THREE.Object3D();
  let shown = true;
  Object.defineProperty(o, 'visible', { get: () => shown, set: (v) => { shown = v; depotGroup.visible = depotProxies.some((p) => p.visible); } });
  return o;
});
const slotM = new THREE.Matrix4(), partM = new THREE.Matrix4(), slotQ = new THREE.Quaternion(), slotS = new THREE.Vector3(1, 1, 1), slotP = new THREE.Vector3(), UP = new THREE.Vector3(0, 1, 0);
const depotSpheres = DEPOT_SLOTS.map(() => new THREE.Sphere(new THREE.Vector3(), 7.2));   // 含後照鏡的整台車
// 每個鏡頭繪製前呼叫：只畫看得到的那幾台。一台 4 萬多個三角形，後照鏡通常只照到一兩台
export function prepareDepot(frustum) {
  if (!depotGroup.visible) return;
  let first = -1, last = -1;
  for (let k = 0; k < depotSpheres.length; k++) if (frustum.intersectsSphere(depotSpheres[k])) { if (first < 0) first = k; last = k; }
  const forward = last + 1, backward = first < 0 ? 0 : depotSpheres.length - first, reverse = backward < forward ? 1 : 0, count = reverse ? backward : forward;
  for (let i = 0; i < 2; i++) for (const im of depotSets[i]) { im.visible = count > 0 && i === reverse; im.count = count; }
}
export function setupDepot(on) {
  if (!on || laterBuses.length) { depotGroup.visible = false; return; }   // 選單背景先不放停放車，建好後 main.js 會再呼叫一次
  depotGroup.userData.perfCat = '總站公車';   // 效能診斷分類用
  scene.add(depotGroup);   // resetTraffic 清車輛時會把它從場景拿掉，要放回去
  const mid = (CITY.zr + CITY.zf) / 2;
  DEPOT_SLOTS.forEach((slot, k) => {
    const x = DEPOT.xc + slot * DEPOT.bw, z = DEPOT.cz, w = DEPOT.w(x, z), hh = DEPOT.th() + DEPOT.h;   // 總站車位不跟著城市彎，用 DEPOT.w 轉成世界座標
    slotM.compose(slotP.set(w[0] - Math.sin(hh) * mid, 0, w[1] - Math.cos(hh) * mid), slotQ.setFromAxisAngle(UP, hh), slotS);   // 模型原點在後軸，車身中心在它前方 mid
    for (const [im, rel, reverse] of depotParts) im.setMatrixAt(reverse ? DEPOT_SLOTS.length - 1 - k : k, partM.multiplyMatrices(slotM, rel));
    depotSpheres[k].center.set(w[0], 1.8, w[1]);
    const proxy = depotProxies[k];
    proxy.position.copy(slotP); proxy.rotation.y = hh; proxy.visible = true;
    const u = unwarp(w[0], w[1]), gh = unwarpH(u.x, u.z, hh);   // 格子座標要跟玩家的 bg 一致（用世界座標轉回來的）
    addTrafficCar({ kind: 'bus', parked: true, w: 2.5, len: 12, x: u.x, z: u.z, h: gh, v: 0, d: { x: 0, z: -1 }, off: 0, fx: Math.sin(gh), fz: Math.cos(gh), mesh: proxy, active: true });
  });
  for (const [im] of depotParts) { im.instanceMatrix.needsUpdate = true; im.computeBoundingSphere(); }
}
export let rig = rigs.city;   // 目前使用中的那一台
// 換關卡時呼叫：切換車身模型與尺寸（尺寸在 config.js 的 dims，物理、鏡頭、判定都讀它）
// 市區公車前後的路線牌：路線號碼加起訖站（使用者：哪到哪要寫對）
export function setBusSign(txt) { rigs.city.setSign(txt); }
export function setStopDisplay(name) { rigs.city.setNextStop(name); }
export function setBusModel(school) {
  rig = school ? rigs.school : rigs.city;
  rig.steeringWheel.rotation.z = rig.extWheel.rotation.z = 0;
  rig.resetDriverGrip();
  rig.setDoorT(0);
  rig.setWiperSweep?.(0);
  rig.setWipersActive?.(false);
  for (const wiper of rig.wipers) {
    wiper.rotation.z = 0;
    if (wiper.parallel) wiper.parallel.rotation.z = 0;
  }
  rigs.city.mesh.visible = !school;
  if (rigs.school) rigs.school.mesh.visible = school;
  Object.assign(dims, school ? { wb: SCHOOL_BUS.wb, zr: SCHOOL_BUS.zr, zf: SCHOOL_BUS.zf } : { wb: CITY.wb, zr: CITY.zr, zf: CITY.zf });
  dims.mid = (dims.zr + dims.zf) / 2;
}

// 車身上用來判斷是否超出市區外牆的取樣點 [左右, 前後]
const WHEELS = [[-0.95, 0], [0.95, 0], [-1.03, 6], [1.03, 6]];   /* 2026-12-01 輪距照真實大客車：後輪雙胎中心 ±0.95、前輪 ±1.03（原本 ±1.15 太寬） */   // 後軸與前軸的四個輪子 [左右, 前後]（軸距 6）
const tmp = {};
const depotWalls = [
  ...DEPOT.walls.map(({x,z,len,angle}) => body({hw:len/2, hl:.15, r:0, y0:0, y1:2.39}, x,z,angle)),
  ...[-1, 1].map((sign) => body({hw:.2, hl:.2, r:0, y0:0, y1:2.5}, DEPOT.xc + sign * (DEPOT.gateHalf + .2), DEPOT.wallZ, 0)),
];
for (const w of depotWalls) {
  w._hx = Math.abs(w.fz) * w.bounds.hw + Math.abs(w.fx) * w.bounds.hl;
  w._hz = Math.abs(w.fx) * w.bounds.hw + Math.abs(w.fz) * w.bounds.hl;
}
const depotNext = {}, depotPrev = {}, depotL0 = { x: 0, z: 0 }, depotL1 = { x: 0, z: 0 };
const sweptDepotWalls = [];
function depotWallHit(x, z, h) {
  if (!sweptDepotWalls.length) return false;
  const L = DEPOT.localInto(x + Math.sin(h) * dims.mid, z + Math.cos(h) * dims.mid, depotL1);
  const next = bodyInto(depotNext, busShape(dims.zr, dims.zf), L.x, L.z, h - DEPOT.th());
  for (let i = 0; i < sweptDepotWalls.length; i++) {
    const wall = sweptDepotWalls[i], g = gap(next, wall);
    if (g < 0 && g < gap(depotPrev, wall) - 1e-5) return true;
  }
  return false;
}
// 輪子壓上路緣：路緣石只有約 20 公分高，大客車的輪子爬得上去，真實不會被擋住，但算違規（2026-12-03 使用者：照真實改）。
// 以前輪子中心要在路緣內 0.15 公尺，超過就跟撞牆一樣擋住，右轉的起轉時機只有幾公尺能過、轉進巷道幾乎轉不過去。
// 現在輪子中心越過路緣線（輪胎有一半在路緣上）就算壓上：頓一下、扣分（每次壓上只扣一次，四輪都回到路面 1 秒後才重新算）。總站裡面不算
const onCurb = [false, false, false, false], wheelY = [0, 0, 0, 0];   // wheelY：各輪底下的高度（壓上路緣時 0.2，爬上去要一點時間）
let curbFined = false, curbClearT = 0, curbX = NaN, curbZ = NaN, curbH = NaN, curbSteer = NaN, curbAny = false, curbKind = null;
let meshX = NaN, meshZ = NaN, meshH = NaN, meshSchool = null, zoneScanT = 0;
export function resetBusContacts() {
  contactY.fill(0); onCurb.fill(false); wheelY.fill(0); curbFined = false; curbClearT = 0;
  curbX = curbZ = curbH = curbSteer = NaN; curbAny = false; curbKind = null;
  meshX = meshZ = meshH = NaN; meshSchool = null; zoneScanT = 0;
  bus.obstructed = false; bus.impact = 0;
  pedCool = hitCooldown = peakP = prevBrk = 0;
}
// 輪胎半徑 0.5 m，碰到 0.2 m 路緣時輪心距邊緣最多 0.4 m。
function raisedAt(x, z) {
  const L = DEPOT.localInto(x, z, curbL);
  if (DEPOT.onWalk(L.x, L.z)) return true;
  if (DEPOT.contains(x, z, 0.5)) return false;
  unwarp(x, z, tmp);
  return isSolid(tmp.x, tmp.z);
}
function tireHeight(x, z, heading, halfWidth) {
  const sx = Math.sin(heading), sz = Math.cos(heading);
  let nearest = 0.4;
  for (let side = -halfWidth; side <= halfWidth; side += 2 * halfWidth) {
    const tx = x + side * sz, tz = z - side * sx;
    if (raisedAt(tx, tz)) return 0.2;
    for (let dir = -1; dir <= 1; dir += 2) {
      const dx = dir * sx, dz = dir * sz;
      if (!raisedAt(tx + nearest * dx, tz + nearest * dz)) continue;
      let lo = 0, hi = 0.4;
      for (let i = 0; i < 9; i++) {
        const mid = (lo + hi) / 2;
        if (raisedAt(tx + mid * dx, tz + mid * dz)) hi = mid;
        else lo = mid;
      }
      nearest = lo;
    }
  }
  return nearest === 0.4 ? 0 : Math.sqrt(0.25 - nearest * nearest) - 0.3;
}
const roadContact = new Float64Array(4);
const contactY = [0, 0, 0, 0];
const curbL = { x: 0, z: 0 };
function curbFine() {   // 2026-12-08 使用者：撞到分隔島要寫對（以前分隔島、人行道都寫壓到路緣石）
  if (app.school) schoolCurb();
  else addPoints(FINE.curb, curbKind === 'island' ? '壓上分隔島' : curbKind === 'rb' ? '壓上圓環中心島' : '壓到路緣石');
}
function checkCurb(dt) {
  const absV = Math.abs(bus.v), stepY = dt * (0.45 + absV * 0.5);
  // 靜止且位姿與轉向皆未變動時，沿用上一步四輪路緣與高度快取，免重跑 unwarp()／isSolid()／tireHeight()
  if (bus.x === curbX && bus.z === curbZ && bus.h === curbH && bus.steer === curbSteer) {
    for (let k = 0; k < 4; k++) {
      if (wheelY[k] !== contactY[k]) wheelY[k] += clamp(contactY[k] - wheelY[k], -stepY, stepY);
    }
    if (curbAny) { curbClearT = 0; if (!curbFined) { curbFined = true; curbFine();  } }
    else if (curbFined && (curbClearT += dt) > 1) curbFined = false;
    return;
  }
  curbX = bus.x; curbZ = bus.z; curbH = bus.h; curbSteer = bus.steer;
  const fx = Math.sin(bus.h), fz = Math.cos(bus.h);
  let any = false, kind = null;
  for (let k = 0; k < 4; k++) {
    const lx = WHEELS[k][0], lz = k < 2 ? 0 : dims.wb;   // 教練車的軸距比公車短
    const wx = bus.x + lx * fz + lz * fx, wz = bus.z - lx * fx + lz * fz;
    const tireH = bus.h - (k < 2 ? 0 : clamp(bus.steer, -0.55, 0.55));
    let on = false, farFromCurb = false, lift = 0;
    const L = app.school ? null : DEPOT.localInto(wx, wz, curbL);
    if (!L) { lift = curbLift(wx, wz, tireH, k < 2 ? 0.24 : 0.16); on = lift > 0.05; }   // 駕訓班的安全島
    else if (DEPOT.onWalk(L.x, L.z)) on = true;   // 總站前牆前面的人行道
    else if (!DEPOT.contains(wx, wz, 0.5)) {
      unwarp(wx, wz, tmp);
      on = isSolid(tmp.x, tmp.z);
      if (on) kind ??= solidKind(tmp.x, tmp.z);
      else if (!(L.z > DEPOT.z0 - 0.6 && L.z < DEPOT.walkZ + 0.6 && Math.abs(L.x - DEPOT.xc) < DEPOT.hw + 1.0) && -offRoad(tmp.x, tmp.z) > 0.6) farFromCurb = true;
    }
    if (on !== onCurb[k] && absV > 0.3) { sfx.thump(on ? 0.22 : 0.15); if (on) bus.v *= 0.93; bus.impact = Math.max(bus.impact, on ? 1.6 : 1.15); }   // 爬上、掉下路緣：咚一聲，爬上去時被擋掉一點車速（車身抬高與傾斜見 syncBusMesh）
    onCurb[k] = on; any = any || on;
    contactY[k] = !L ? lift : on ? 0.2 : farFromCurb ? 0 : tireHeight(wx, wz, tireH, k < 2 ? 0.24 : 0.16);
    wheelY[k] += clamp(contactY[k] - wheelY[k], -stepY, stepY);
  }
  curbAny = any; curbKind = kind;
  if (any) { curbClearT = 0; if (!curbFined) { curbFined = true; curbFine(); } }
  else if ((curbClearT += dt) > 1) curbFined = false;
}

// 車身（圓角長方形，加左右後照鏡）移到 (x, z, h)（世界座標、後軸）會不會碰到車輛、柱子、行人。
// 只有「移過去之後碰到、而且比現在更靠近」才算，所以已經貼著的時候往外開得走（不會卡死），往裡面開就擋住——不會穿過去
const tmpG = {}, hitN = {}, hitO = {}, hitB = {};
const NONE = [];
let coachList = null;   // 駕訓班停著的大客車（格子座標），第一次用到才換算
const coachCars = () => coachList ??= COACHES.map((c) => ({ kind: 'coach', parked: true, ...c }));
const bldShape = (b) => (b.shape ??= [rect(b.hw, b.hl, 0, 0, 99), ...b.awnings ?? []]);   // 店面雨遮也擋車
// 建築靜態分桶（每格 32 m）：公車每次碰撞細步僅查附近幾棟，不必掃全城所有建築
const BLD_CELL = 32, BLD_PAD = 8, BLD_STRIDE = 40;
const bldGrid = new Array(BLD_STRIDE * BLD_STRIDE);
let bldIndexed = 0, bldStamp = 0;
function syncBldGrid() {
  if (bldIndexed === BUILDINGS.length) return;
  for (let i = bldIndexed; i < BUILDINGS.length; i++) {
    const b = BUILDINGS[i], reach = Math.max(b.hw, b.hl) * Math.SQRT2 + 10;
    b.reach = reach;
    const x0 = Math.max(0, Math.floor((b.wx - reach) / BLD_CELL) + BLD_PAD);
    const x1 = Math.min(BLD_STRIDE - 1, Math.floor((b.wx + reach) / BLD_CELL) + BLD_PAD);
    const z0 = Math.max(0, Math.floor((b.wz - reach) / BLD_CELL) + BLD_PAD);
    const z1 = Math.min(BLD_STRIDE - 1, Math.floor((b.wz + reach) / BLD_CELL) + BLD_PAD);
    for (let ix = x0; ix <= x1; ix++) for (let iz = z0; iz <= z1; iz++) {
      const k = ix * BLD_STRIDE + iz;
      (bldGrid[k] ??= []).push(b);
    }
  }
  bldIndexed = BUILDINGS.length;
}
// 坡道上的矮車與護欄按接觸處的車身標高計算，避免下坡時車頭沿用後軸高度。
const slopePose = {};
function slopeGap(actor, rail, limit) {
  const along=(rail.x-actor.x)*actor.fx+(rail.z-actor.z)*actor.fz;
  const y=actor.y+clamp(dims.mid+along,dims.zr,dims.zf)*(bus._tanPitch ?? Math.tan(bus.pitch));
  return gap(bodyIntoSC(slopePose,actor.parts,actor.x,actor.z,actor.fx,actor.fz,y),rail,limit);
}
// 靜態與動態障礙物分層，並在 / 0.15 細步迴圈前先以整步 Swept AABB 粗篩候選清單（零每步配置）
const sweptCars = [], sweptCarBodies = [], sweptPoles = [], sweptBlds = [], sweptSchoolObs = [], sweptPeds = [], sweptPedBodies = [];
let swBusShape = null;
function bodyExtent(B) {
  if (B._hx === undefined) {
    B._hx = Math.abs(B.fz) * B.bounds.hw + Math.abs(B.fx) * B.bounds.hl;
    B._hz = Math.abs(B.fx) * B.bounds.hw + Math.abs(B.fz) * B.bounds.hl;
  }
}
function prepareStepSweep(nx, nz, nh) {
  const school = app.school;
  const S = swBusShape = busShape(dims.zr, dims.zf);
  const sn0 = Math.sin(bus.h), cs0 = Math.cos(bus.h), sn1 = Math.sin(nh), cs1 = Math.cos(nh);
  const ox0 = bus.x + sn0 * dims.mid, oz0 = bus.z + cs0 * dims.mid;
  const ox1 = nx + sn1 * dims.mid, oz1 = nz + cs1 * dims.mid;
  const O = bodyIntoSC(hitO, S, ox0, oz0, sn0, cs0, bus.y);
  const bhw = O.bounds.hw, bhl = O.bounds.hl, dh = Math.abs(nh - bus.h);
  const rotPad = dh * (bhw + bhl) + 0.05;
  const hx = Math.max(Math.abs(cs0) * bhw + Math.abs(sn0) * bhl, Math.abs(cs1) * bhw + Math.abs(sn1) * bhl) + rotPad;
  const hz = Math.max(Math.abs(sn0) * bhw + Math.abs(cs0) * bhl, Math.abs(sn1) * bhw + Math.abs(cs1) * bhl) + rotPad;
  const minX = (ox0 < ox1 ? ox0 : ox1) - hx, maxX = (ox0 > ox1 ? ox0 : ox1) + hx;
  const minZ = (oz0 < oz1 ? oz0 : oz1) - hz, maxZ = (oz0 > oz1 ? oz0 : oz1) + hz;

  // 1. 總站外牆靜態層：先在總站座標做 Swept AABB 粗篩
  sweptDepotWalls.length = 0;
  if (!school) {
    const L0 = DEPOT.localInto(ox0, oz0, depotL0), L1 = DEPOT.localInto(ox1, oz1, depotL1);
    const lhx = Math.hypot(bhw, bhl) + 0.05;
    const lMinX = (L0.x < L1.x ? L0.x : L1.x) - lhx, lMaxX = (L0.x > L1.x ? L0.x : L1.x) + lhx;
    const lMinZ = (L0.z < L1.z ? L0.z : L1.z) - lhx, lMaxZ = (L0.z > L1.z ? L0.z : L1.z) + lhx;
    if (lMaxX >= DEPOT.xc - DEPOT.hw - 2 && lMinX <= DEPOT.xc + DEPOT.hw + 2 && lMaxZ >= DEPOT.wallZ - 2 && lMinZ <= DEPOT.z0 + DEPOT.D + 2) {
      for (let i = 0; i < depotWalls.length; i++) {
        const w = depotWalls[i];
        if (w.x + w._hx < lMinX || w.x - w._hx > lMaxX || w.z + w._hz < lMinZ || w.z - w._hz > lMaxZ) continue;
        sweptDepotWalls.push(w);
      }
      if (sweptDepotWalls.length) bodyInto(depotPrev, S, L0.x, L0.z, bus.h - DEPOT.th());
    }
  }

  // 2. 動態車輛層（含總站停放車與駕訓班教練車）
  sweptCars.length = 0;
  const nearCars = school ? coachCars() : carsNear(bg.x, bg.z, 29);
  for (let i = 0; i < nearCars.length; i++) {
    const car = nearCars[i];
    if (!school && !car.active && !car.parked) continue;
    const cx = school ? car.x : car.mesh.position.x, cz = school ? car.z : car.mesh.position.z;
    if (Math.abs(cx - ox0) > 16 || Math.abs(cz - oz0) > 16) continue;
    const heading = school ? car.h : car.mesh.rotation.y;
    const center = car.kind === 'bus' ? (CITY.zr + CITY.zf) / 2 : 0;
    const idx = sweptCars.length;
    const B = bodyInto(sweptCarBodies[idx] ??= {}, school ? S : SHAPES[car.kind], cx + Math.sin(heading) * center, cz + Math.cos(heading) * center, heading, school ? 0 : car.elevation ?? 0);
    const chx = Math.abs(B.fz) * B.bounds.hw + Math.abs(B.fx) * B.bounds.hl;
    const chz = Math.abs(B.fx) * B.bounds.hw + Math.abs(B.fz) * B.bounds.hl;
    if (B.x + chx < minX || B.x - chx > maxX || B.z + chz < minZ || B.z - chz > maxZ) continue;
    sweptCars.push(car);
  }

  // 3. 靜態障礙物層：駕訓班障礙、市區柱子／護欄／外牆分段、建築與店面雨遮
  sweptSchoolObs.length = 0;
  sweptPoles.length = 0;
  sweptBlds.length = 0;
  if (school) {
    for (let i = 0; i < SCHOOL_OBSTACLES.length; i++) {
      const p = SCHOOL_OBSTACLES[i], B = p.collision;
      bodyExtent(B);
      if (B.x + B._hx < minX || B.x - B._hx > maxX || B.z + B._hz < minZ || B.z - B._hz > maxZ) continue;
      sweptSchoolObs.push(p);
    }
  } else {
    const nearPoles = polesNear(bg.x, bg.z, 14);
    for (let i = 0; i < nearPoles.length; i++) {
      const p = nearPoles[i];
      if (p.collision) {
        const B = p.collision;
        bodyExtent(B);
        if (B.x + B._hx < minX || B.x - B._hx > maxX || B.z + B._hz < minZ || B.z - B._hz > maxZ) continue;
        sweptPoles.push(p);
      } else {
        const wx = p.wx ?? warp(p.x, p.z, tmpG).x, wz = p.wz ?? tmpG.z, pr = p.r;
        if (wx + pr < minX || wx - pr > maxX || wz + pr < minZ || wz - pr > maxZ) continue;
        sweptPoles.push(p);
      }
    }
    syncBldGrid();
    const x0 = Math.max(0, Math.floor(minX / BLD_CELL) + BLD_PAD), x1 = Math.min(BLD_STRIDE - 1, Math.floor(maxX / BLD_CELL) + BLD_PAD);
    const z0 = Math.max(0, Math.floor(minZ / BLD_CELL) + BLD_PAD), z1 = Math.min(BLD_STRIDE - 1, Math.floor(maxZ / BLD_CELL) + BLD_PAD);
    const stamp = ++bldStamp;
    for (let ix = x0; ix <= x1; ix++) for (let iz = z0; iz <= z1; iz++) {
      const cell = bldGrid[ix * BLD_STRIDE + iz];
      if (!cell) continue;
      for (let i = 0; i < cell.length; i++) {
        const b = cell[i];
        if (b._s === stamp) continue;
        b._s = stamp;
        if (b.wx + b.reach < minX || b.wx - b.reach > maxX || b.wz + b.reach < minZ || b.wz - b.reach > maxZ) continue;
        const B = b.collision ??= body(bldShape(b), b.wx, b.wz, b.heading);
        bodyExtent(B);
        if (B.x + B._hx < minX || B.x - B._hx > maxX || B.z + B._hz < minZ || B.z - B._hz > maxZ) continue;
        sweptBlds.push(B);
      }
    }
  }

  // 4. 動態行人層
  sweptPeds.length = 0;
  if (!school) {
    const nearPeds = pedsNear(bg.x, bg.z, 10);
    for (let i = 0; i < nearPeds.length; i++) {
      const p = nearPeds[i], w = warp(p.x, p.z, tmpG);
      if (w.x + 0.9 < minX || w.x - 0.9 > maxX || w.z + 0.9 < minZ || w.z - 0.9 > maxZ) continue;
      const idx = sweptPeds.length;
      bodyInto(sweptPedBodies[idx] ??= {}, pedShape(p), w.x, w.z, warpH(p.x, p.z, Math.atan2(p.px * p.dir, p.pz * p.dir)), p.wy);
      sweptPeds.push(p);
    }
  }
}

function bodyHit(x, z, h) {
  if (!sweptCars.length && !sweptPoles.length && !sweptBlds.length && !sweptSchoolObs.length && !sweptPeds.length) return null;
  const worse = (g, g0) => g < 0 && (g0 >= 0 || g < g0 - 1e-5);
  const N = bodyInto(hitN, swBusShape, x + Math.sin(h) * dims.mid, z + Math.cos(h) * dims.mid, h, bus.y);
  const O = hitO, school = app.school;
  let carHit = null;
  for (let i = 0; i < sweptCars.length; i++) {
    const car = sweptCars[i], B = sweptCarBodies[i];
    const distance = !school && bus.pitch ? slopeGap : gap;
    const g = distance(N, B, 0);
    if (g < 0 && worse(g, distance(O, B)) && (!carHit || cars.indexOf(car) < cars.indexOf(carHit))) carHit = car;
  }
  if (carHit) return { text: carHit.kind === 'scooter' ? '碰撞機車' : '碰撞車輛', car: carHit };
  for (let i = 0; i < sweptSchoolObs.length; i++) {
    const p = sweptSchoolObs[i], g = gap(N, p.collision, 0);
    if (g < 0 && worse(g, gap(O, p.collision))) return { text: p.name };
  }
  for (let i = 0; i < sweptPoles.length; i++) {
    const p = sweptPoles[i];
    if (p.collision) {
      const distance = p.rail && bus.pitch ? slopeGap : gap;
      const g = distance(N, p.collision, 0);
      if (g < 0 && worse(g, distance(O, p.collision))) return { text: p.name ?? '撞到柱子' };
    } else {
      const wx = p.wx ?? warp(p.x, p.z, tmpG).x, wz = p.wz ?? tmpG.z, g = postGap(N, wx, wz, p.r);
      if (g < 0 && worse(g, postGap(O, wx, wz, p.r))) return { text: p.name ?? '撞到柱子' };
    }
  }
  for (let i = 0; i < sweptBlds.length; i++) {
    const B = sweptBlds[i], g = gap(N, B, 0);
    if (g < 0 && worse(g, gap(O, B))) return { text: '撞到建築' };
  }
  let pedHit = null;
  for (let i = 0; i < sweptPeds.length; i++) {
    const p = sweptPeds[i], B = sweptPedBodies[i], g = gap(N, B, 0);
    if (g < 0 && worse(g, gap(O, B)) && (!pedHit || peds.indexOf(p) < peds.indexOf(pedHit))) pedHit = p;
  }
  if (!pedHit) return null;
  // 傘比人先碰到車。人在車身的行進範圍內是撞到行人，只在旁邊擦到傘面另外算
  const q = warp(pedHit.x, pedHit.z, tmpG), side = Math.abs((q.x - N.x) * N.fz - (q.z - N.z) * N.fx);
  return { ped: pedHit, umbrella: pedHit.umbrella && side > 1.6 };
}

// 轉向靈敏度（低、中、高）：手機轉幾弧度打到底，約 32、23、16 度；鍵盤每秒轉多少，打到底約 1.8、1.4、1.2 秒。拖曳的在 input.js
export const SENS = [0.55, 0.4, 0.28], KEY_RATE = [0.55, 0.7, 0.85];
const MAX_STEER = 0.85;
let umbrellaOnly = false;   // 上一次扣的是擦到傘
let pedCool = 0, hitCooldown = 0, peakP = 0, prevBrk = 0;
function crash(text, points = FINE.hitObject) {
  bus.lastHit = text;   // 測試用：最後一次撞到什麼（__sim.bus.lastHit）
  const hard = Math.abs(bus.v) > 1.5;
  bus.obstructed = true;
  if (bus.impact < 0.1 && hard) bus.impact = Math.min(7, Math.abs(bus.v) * 2);
  bus.v = 0;
  if (hard && hitCooldown <= 0) { if (app.school) schoolCrash(); else addPoints(points, text); sfx.thump(0.5); hitCooldown = 1.5; }
}

const MAX_GRIP = 6;   // 乾地輪胎抓地力上限（m/s²）
export function updateBus(dt) {
  hitCooldown -= dt;

  // 方向盤：手機傾斜 > 畫面拖曳 > 鍵盤
  let target, rate = KEY_RATE[app.sens];   // 鍵盤。再快司機的手部動作會跟不上
  // FSD 開著時轉向完全交給 FSD（input.drag，還沒設的時候就是 0），手機的傾斜、畫面拖曳、鍵盤一律不管。
  // 以前手機一收到第一筆傾斜資料，轉向就只看手機的傾斜、忽略 FSD 的指令（使用者：手機版 FSD 有時失敗、點校正也沒用）；
  // 第一次修只擋「FSD 正在設 drag 的時候」，FSD 剛開始、還沒設 drag 的那幾秒仍會被傾斜帶著轉，所以改成整段 FSD 都不看傾斜
  if (tilt.autoCal && (input.clutch > 0 || input.gas > 0 || input.brake > 0 || Math.abs(bus.v) > 0.05 || app.fsdRunning)) tilt.autoCal = false;   // 開始操作了：不再自動校正
  if (app.fsdRunning) { target = input.drag ?? 0; rate = 4; }
  else if (tilt.active && tilt.wait) {   // 暫停回來、還沒收到新的傾斜資料：方向盤慢慢回正；等太久（感應器沒在送）就先改用拖曳或鍵盤，收到資料時再接回
    tilt.wait += dt; target = 0; rate = 1.6;
    if (tilt.wait > 1.5) { tilt.wait = 0; tilt.active = false; tilt.needCal = true; }
  } else if (tilt.active) {
    let t = angDiff(tilt.raw, tilt.zero) / SENS[app.sens];   // 手機轉到這個角度就打到底
    t = Math.abs(t) < 0.04 ? 0 : t;
    tilt.val += (clamp(t, -1, 1) - tilt.val) * Math.min(1, dt * 28);
    tilt.ease = Math.min(1, tilt.ease + dt * 2);   // 暫停回來後 0.5 秒內轉向速度從 1.6 漸增到 14，不會一下子甩方向盤
    target = tilt.val; rate = 1.6 + 12.4 * tilt.ease;
  } else if (input.drag !== null) { target = input.drag; rate = 4; }
  else target = (input.right ? 1 : 0) - (input.left ? 1 : 0);
  // 大客車是液壓動力轉向，油泵靠引擎帶動：熄火後停著轉不動，車子還在滑時只能很吃力地慢慢轉。
  // 以前只有開場轉不動（手機傾斜自動校正還沒結束），發動再熄火後就能照常轉（2026-12-18 使用者）
  if (!eng.on) rate = Math.abs(bus.v) < 0.5 ? 0 : Math.min(rate, 0.25);
  bus.steerFrac += clamp(target - bus.steerFrac, -rate * dt, rate * dt);
  // 輪胎最大轉角約 49 度（最小迴轉半徑約 5 公尺）。中間段比較細膩、越往外打越多；車速越快轉角越小
  bus.steer = Math.sign(bus.steerFrac) * Math.abs(bus.steerFrac) ** 1.15 * MAX_STEER / (1 + Math.abs(bus.v) * 0.045);

  // 縱向：引擎（經離合器）+ 煞車 + 阻力
  // 氣壓朝踏板目標漸進，輕踩與放開時也有建立、洩壓的時間。
  const pressureGap = input.brake - bus.brakeP;
  bus.brakeP += clamp(pressureGap * Math.min(1, dt * 14), -7 * dt, 5 * dt);
  const hand = bus.hand, brk = bus.brakeP;
  const v0 = bus.v;
  const engA = updateEngine(dt);
  // 手煞車只作用在後軸（開門不會自動煞車，開著門起步另外扣分，見 rules.js）：行進間拉起的減速度比腳煞車小，車停住後才鎖得住引擎的推力
  // 煞車的力道是固定的，車越重減速越慢；輪胎抓地力有上限，所以空車踩到八成多就到頂（6 m/s²），載滿時踩到底約 5.3
  const load = loadFactor();
  const pedalBrake = brk * (1 - 0.55 * (1 - brk) ** 2);
  const brakeA = Math.min(MAX_GRIP, pedalBrake * 7.2 * load) + (hand ? (Math.abs(bus.v) > 0.5 ? 3.5 * load : 8) : 0);
  // 坡道：重力沿著車身方向的分量（上坡時往後拉），市區山路及駕訓班共用
  const grav = -9.81 * Math.sin(bus.pitch), drive = engA + grav;
  // 濕地用摩擦圓：驅動、煞車與轉彎的合力超過輪胎抓地力時一起打折，所以煞車變長、轉彎會推頭。坡度重力與空氣阻力不占用抓地力
  let grip = 1;
  if (env.rain) {
    const demand = Math.hypot(engA - Math.sign(v0) * brakeA, v0 * v0 * Math.tan(bus.steer) / dims.wb);
    if (demand > 0) grip = Math.min(1, MAX_GRIP * gripFactor() * Math.cos(bus.pitch) / demand);
  }
  let a = grav + grip * engA;
  // 滾動阻力：大客車輪胎的滾動阻力係數約 0.008，加上軸承與傳動的損耗，約 0.09 m/s²（跟車重成正比，所以減速度不受載重影響）
  // 風阻：風阻係數 0.65、迎風面積 7.5 平方公尺，力道 = 2.93 × v²，除以空車 12 噸；車越重越不容易被風拖慢
  if (v0 !== 0) a -= Math.sign(bus.v) * (grip * brakeA + 0.09) + bus.v * Math.abs(bus.v) * 0.000244 * load;
  bus.v += a * dt;
  const braking = brk > 0.02 || hand;
  if (v0 !== 0 && v0 * bus.v < 0 && (braking || Math.abs(drive) < 0.09)) bus.v = 0;
  // 讓行進中的車自然減到零，只在靜止附近鎖住煞車。
  if (braking && v0 === 0 && Math.abs(drive) < brakeA) bus.v = 0;
  // 停著的車：推力比滾動阻力小就不會動。在坡上沒踩煞車、引擎的力又撐不住，就會往下滑
  if (v0 === 0 && Math.abs(drive) < 0.09) bus.v = 0;
  bus.v = clamp(bus.v, -6, 30);
  // 加減速造成的點頭感（離合器放太快時特別明顯）
  bus.harsh += (clamp((bus.v - v0) / dt + (bus.v === 0 ? 0 : eng.wheelDa), -8, 8) - bus.harsh) * Math.min(1, dt * 9);
  bus.jolt += (clamp((bus.v - v0) / dt, -8, 8) - bus.jolt) * Math.min(1, dt * 9);
  // 車身與駕駛座使用同一份俯仰。輕踩時反應小，重煞仍能感受到點頭。
  const drivePitch = clamp(bus.jolt * (0.0035 + 0.00065 * Math.min(4, Math.abs(bus.jolt))), -0.031, 0.031);
  bus.drivePitch += (drivePitch - bus.drivePitch) * Math.min(1, dt * 6);
  // 轉彎時車身往外側傾斜：側向加速度每 1 m/s² 傾約 0.7 度，最多 2.5 度（右轉時往左倒，roll 為正）
  const latAcc = grip * (bus.v * bus.v / dims.wb) * Math.tan(bus.steer);
  bus.roll += (clamp(latAcc * 0.012, -0.045, 0.045) - bus.roll) * Math.min(1, dt * 4);
  // 放開煞車踏板：煞車氣室的氣從排氣閥噴出來，「嘶」一聲，踩得越重聲音越大
  peakP = Math.max(peakP, brk);
  if (input.brake === 0 && prevBrk > 0) { if (peakP > 0.15) sfx.air(0.2 + 0.35 * peakP, 0.05 + 0.13 * peakP); peakP = 0; }
  prevBrk = input.brake;
  updateComfort(dt, hitCooldown > 1.3);

  const nh = bus.h - grip * (bus.v / dims.wb) * Math.tan(bus.steer) * dt;
  const nx = bus.x + Math.sin(nh) * bus.v * dt, nz = bus.z + Math.cos(nh) * bus.v * dt;
  const moving = Math.abs(bus.v) > 1e-5;
  let hit = null, wall = false, safeX = bus.x, safeZ = bus.z, safeH = bus.h;
  if (moving) {
    prepareStepSweep(nx, nz, nh);
    const steps = Math.max(1, Math.ceil((Math.hypot(nx - bus.x, nz - bus.z) + Math.abs(nh - bus.h) * (dims.zf + 1)) / 0.15));
    const tryPose = (t) => {
      const x = bus.x + (nx - bus.x) * t, z = bus.z + (nz - bus.z) * t, h = bus.h + (nh - bus.h) * t;
      const nextWall = app.school ? schoolBlocked(x, z, h) : depotWallHit(x, z, h);
      const nextHit = nextWall ? null : bodyHit(x, z, h);
      if (nextWall || nextHit) { wall = nextWall; hit = nextHit; return false; }
      safeX = x; safeZ = z; safeH = h;
      return true;
    };
    for (let k = 1; k <= steps; k++) {
      if (tryPose(k / steps)) continue;
      // 在最後安全點與碰撞點之間逼近接觸，低幀率或高速時也保留可見間隙的精度。
      let low = (k - 1) / steps, high = k / steps;
      for (let j = 0; j < 5; j++) {
        const mid = (low + high) / 2;
        if (tryPose(mid)) low = mid; else high = mid;
      }
      break;
    }
  }
  bus.x = safeX; bus.z = safeZ; bus.h = safeH;
  if (wall) crash('撞到圍牆');
  else if (hit && hit.ped) {   // 撞到行人：車停住（不會穿過去），重罰
    bus.v = 0; bus.obstructed = true;
    bus.lastHit = hit.umbrella ? '擦撞行人雨傘' : '撞到行人';
    // 剛擦過傘又往前撞到人，仍要算撞到行人
    if (pedCool <= 0 || umbrellaOnly && !hit.umbrella) { umbrellaOnly = !!hit.umbrella; addPoints(hit.umbrella ? FINE.hitObject : FINE.hitPed, bus.lastHit); sfx.thump(0.5); pedCool = 4; }
  } else if (hit) { if (hit.car && !hit.car.parked) { hit.car.v = 0; notifyWorkerCarStopped(hit.car.id); } crash(hit.text, !hit.car ? FINE.hitObject : hit.car.kind === 'scooter' ? FINE.hitScooter : FINE.hitCar); }
  else if (moving) bus.obstructed = false;
  bus.impact = (bus.impact || 0) * Math.exp(-dt * 10);
  refreshGrid();   // 以下的判定都在格子座標上做（bg：車身中心與朝向）
  checkDoors();
  checkCurb(dt);
  if (app.school) { updateModel(dt, braking); return; }   // 駕訓班：沒有車流、行人與站牌，項目的判定在 school.js

  // 與車輛、柱子、行人的碰撞在移動之前就判斷了（bodyHit）；這裡只剩「未禮讓行人」：車頭前 3.5 公尺內有人在過馬路還不減速
  const fx = bg.fx, fz = bg.fz;
  pedCool -= dt;
  if (pedCool <= 0 && bus.v > 1.5) {
    const nearP = pedsNear(bg.x, bg.z, 14), frontMin = dims.zf - dims.mid, frontMax = frontMin + 3.5;
    for (let i = 0; i < nearP.length; i++) {
      const p = nearP[i];
      if (!p.walking) continue;
      const rx = p.x - bg.x, rz = p.z - bg.z;
      const lz = rx * fx + rz * fz, lx = -rx * fz + rz * fx;
      if (lz > frontMin && lz < frontMax && Math.abs(lx) < 2.4) {
        addPoints(FINE.yieldPed, '未禮讓行人');
        pedCool = 4;
        break;
      }
    }
  }

  updateRules(dt);   // 闖紅燈、超速、逆向、方向燈

  // 停靠區判定
  const s = stops[game.next];
  if (!s) { zone.along = zone.lat = 0; zone.dist = 1e9; zone.taken = zone.inZone = false; updateModel(dt, braking); return; }   // 自由駕駛沒有站
  const sx = bg.x - s.x, sz = bg.z - s.z;
  zone.along = sx * s.d.x + sz * s.d.z;
  zone.lat = sx * s.r.x + sz * s.r.z;
  zone.dist = Math.hypot(sx, sz);
  // 停靠區被別的車佔住（違停、擦撞停在那）時不一定要對準：前後 12、左右 3.6 公尺內、角度 26 度內都可以開門（2026-12-03 使用者）
  if (zone.dist < 40) {
    if (moving || (zoneScanT -= dt) <= 0) {
      zoneScanT = 0.2;
      zone.taken = false;
      const nearS = carsNear(s.x, s.z, 15);
      for (let i = 0; i < nearS.length; i++) {
        const c = nearS[i], ax = c.x - s.x, az = c.z - s.z;
        if (Math.abs(ax) > 14 || Math.abs(az) > 14 || Math.abs(c.v) > 1) continue;
        if (Math.abs(ax * s.d.x + az * s.d.z) < 8 && Math.abs(ax * s.r.x + az * s.r.z) < 2.5) { zone.taken = true; break; }
      }
    }
  } else { zone.taken = false; zoneScanT = 0; }
  zone.inZone = zone.taken ? Math.abs(zone.along) < 12 && Math.abs(zone.lat) < 3.6 && Math.abs(angDiff(bg.h, s.heading)) < 0.45 : Math.abs(zone.along) < 4.5 && Math.abs(zone.lat) < 1.8 && Math.abs(angDiff(bg.h, s.heading)) < 0.3;

  updateModel(dt, braking);
}

// 車身模型上會動的部分：車門、前輪、方向盤、雨刷、煞車燈與方向燈
function updateModel(dt, braking) {
  const { frontWheels, steeringWheel, wipers, brakeMat, reverseMat, sigMat } = rig;
  rig.setPax(game.onboard.length);   // 乘客是一個合併的物件，只畫前 n 位
  const wheelAngle = bus.steerFrac * Math.PI * 6;   // 方向盤左右各三圈
  const wheelSpeed = dt > 0 ? (wheelAngle - rig.extWheel.rotation.z) / dt : 0;
  rig.extWheel.rotation.z = wheelAngle;
  steeringWheel.rotation.z = -wheelAngle;   // 儀表台局部座標朝向駕駛，與手部骨架的 Z 軸相反。
  rig.pedals[0].rotation.x = PEDAL_REST + input.clutch * PEDAL_TRAVEL; rig.pedals[1].rotation.x = PEDAL_REST + input.brake * PEDAL_TRAVEL; rig.pedals[2].rotation.x = PEDAL_REST + input.gas * PEDAL_TRAVEL;   /* 落地式踏板：踩下去往前倒 */
  rig.animDriver(bus, input, eng.gear, dt, app.knob, app.reach, wheelSpeed);
  const doorBefore = bus.doorT;
  bus.doorT = clamp(doorBefore + (bus.doors ? 1 : -1) * dt * 2, 0, 1);
  if (bus.doorT !== doorBefore && (bus.doorT === 0 || bus.doorT === 1)) sfx.doorStop(bus.doors);
  rig.setDoorT(bus.doorT);
  if (rig.wheelUniforms) {
    rig.wheelUniforms.uRoll.value = (rig.wheelUniforms.uRoll.value + bus.v * dt / 0.5) % (2 * Math.PI);
    rig.wheelUniforms.uSteer.value = -Math.max(-0.55, Math.min(0.55, bus.steer));
  } else {
    for (const wheel of rig.wheels) wheel.rotation.x = (wheel.rotation.x + bus.v * dt / 0.5) % (2 * Math.PI);
    frontWheels.forEach((w) => (w.rotation.y = -Math.max(-0.55, Math.min(0.55, bus.steer))));   // 視覺上的轉角最多約 31 度（輪洞夠大，轉到底也不會卡住），輪子才不會鑽進車身
  }
  // 雨刷：開著就一直來回擺；關掉後擺完這一趟回到原位才停
  const wiperActive = bus.wiper || bus.wiperT > 0;
  if (wiperActive) {
    const before = bus.wiperT;
    bus.wiperT += dt / 1.3;
    if (before < 0.5 && bus.wiperT >= 0.5) sfx.wiper();
    if (bus.wiperT >= 1) { bus.wiperT = bus.wiper ? bus.wiperT - 1 : 0; sfx.wiper(); }
    const s = (1 - Math.cos(bus.wiperT * 2 * Math.PI)) / 2;   // 0 = 站著（停放），1 = 擺到最外側
    if (rig.setWiperSweep) {
      rig.setWiperSweep(s);
    } else {
      rig.setWipersActive?.(true);
      for (const wp of wipers) {
        const u = wp.userData;
        wp.rotation.z = u.dir * s * u.sweep;
        if (wp.parallel) wp.parallel.rotation.z = -wp.rotation.z;
      }
    }
  } else {
    rig.setWiperSweep?.(0);
    rig.setWipersActive?.(false);
  }
  const c = rig.controls;
  rig.setControlsActive?.(
    Math.abs(c.headlights.position.z - 0.044) > 1e-4 ||
    Math.abs(c.hazard.position.z - 0.037) > 1e-4 ||
    Math.abs(c.door.rotation.x + 0.19) > 1e-3 ||
    Math.abs(c.ign.rotation.z) > 1e-3
  );
  brakeMat.color.setHex(braking ? 0xff2020 : bus.headlights ? 0xb81a1e : 0x551012);
  reverseMat.color.setHex(eng.gear === 'R' && eng.on ? 0xffffff : 0x565c62);
  updateSignals(dt);
  for (const side of ['L', 'R']) sigMat[side].color.setHex(lampOn(side) ? 0xff6800 : 0x592100);
  syncBusMesh();
}
const SIDES = ['L', 'R'];
export function syncBusMesh() {
  if (rig.lightMode !== bus.headlights) {
    rig.lightMode = bus.headlights;
    rig.headBeam.color.setHex(bus.headlights === LAMP.high ? 0xffffff : bus.headlights === LAMP.low ? 0xfff0c4 : 0x85939d);
    rig.smallMat.color.setHex(bus.headlights ? 0xfff0c4 : 0x85939d);
    rig.dashHeadMat.color.setHex(bus.headlights ? 0x5dd787 : 0x687077);
    rig.topMat.front.color.setHex(bus.headlights ? 0xd87000 : 0x592100);
    rig.topMat.rear.color.setHex(bus.headlights ? 0xc81a1a : 0x551012);
  }
  for (const side of SIDES) rig.sideMat[side].color.setHex(lampOn(side) ? 0xff6800 : bus.headlights ? 0xc65400 : 0x592100);
  if (rig.doorLamp !== bus.doors) {
    rig.doorLamp = bus.doors;
    rig.dashDoorMat.color.setHex(bus.doors ? 0x5dd787 : 0x687077);
  }
  rig.syncBusLamps?.();
  rig.glow.sync();
  const { mesh: busMesh, ext, cabin, doorRoot, axles } = rig;
  // 坡道：前後軸所在的地面高度決定車身的高度與仰角（靜止且位姿未變時沿用快取）
  if (bus.x !== meshX || bus.z !== meshZ || bus.h !== meshH || app.school !== meshSchool) {
    meshX = bus.x; meshZ = bus.z; meshH = bus.h; meshSchool = app.school;
    if (app.school) {
      const yr = groundY(bus.x - OX, bus.z - OZ), yf = groundY(bus.x - OX + Math.sin(bus.h) * dims.wb, bus.z - OZ + Math.cos(bus.h) * dims.wb);
      bus.y = yr; bus.pitch = Math.atan2(yf - yr, dims.wb);
      roadContact.fill(0);
    } else if (bus.x > 639) {
      const sn = Math.sin(bus.h), cs = Math.cos(bus.h);
      for (let i=0; i<4; i++) {
        const [l,d] = WHEELS[i];
        roadContact[i] = worldHillY(bus.x + cs*l + sn*d, bus.z - sn*l + cs*d);
      }
      bus.y = (roadContact[0] + roadContact[1]) / 2;
      bus.pitch = Math.atan2((roadContact[2] + roadContact[3]) / 2 - bus.y, dims.wb);
    } else {
      bus.y = bus.pitch = 0;
      roadContact.fill(0);
    }
    bus._tanPitch = bus.pitch ? Math.tan(bus.pitch) : 0;
  }
  // 輪子壓上路緣（只有畫面）：照四個輪子底下的高度把車身抬高、前後仰、左右傾（不然輪子下緣陷進人行道裡；使用者）。WHEELS 順序：右後、左後、右前、左前
  const cy = (wheelY[0] + wheelY[1]) / 2, cp = Math.atan2((wheelY[2] + wheelY[3]) / 2 - cy, dims.wb), cr = ((wheelY[0] + wheelY[2]) - (wheelY[1] + wheelY[3])) / 2 / 2.0;
  // 懸吊保留緩動，輪胎逐輪補回車身平均高度與接地點的落差。
  {
    const frontY = (wheelY[2] + wheelY[3]) / 2;
    for (let k = 0; k < 4; k++) {
      const axleY = (roadContact[k & 2] + roadContact[(k & 2) + 1]) / 2;
      const lift = contactY[k] - (k < 2 ? cy : frontY) + WHEELS[k][0] * cr + roadContact[k] - axleY;
      if (rig.wheelUniforms) rig.wheelUniforms.uLift.value.setComponent(k, lift);
      else rig.wheels[k].position.y = 0.5 + lift;
    }
  }
  bus.viewY = bus.y + cy; bus.viewPitch = bus.pitch + cp;
  const bank = app.school ? 0 : (roadContact[1] - roadContact[0] + roadContact[3] - roadContact[2]) / 3.96;
  bus.viewRoll = bus.roll + cr + bank;
  busMesh.position.set(bus.x, bus.viewY, bus.z);
  busMesh.rotation.y = bus.h;
  busMesh.rotation.x = -bus.viewPitch - bus.drivePitch + bus.impact * 0.004;
  // 車身的加減速俯仰、轉彎側傾在懸吊上發生，車軸仍依地面坡度與路緣高度定位。
  axles.rotation.x = bus.drivePitch - bus.impact * 0.004;
  axles.rotation.z = bus.roll;
  ext.rotation.z = cabin.rotation.z = doorRoot.rotation.z = -bus.viewRoll;   // 整個車身繞著地面的縱軸傾斜
  setEnvBeam(bus, dims.zf, dims.zf - dims.zr);
}