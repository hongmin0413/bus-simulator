// 專屬 Sim Worker（獨立執行緒 60 Hz 模擬車流、行人、山路車、解卡與空間分桶），以雙緩衝 Transferable ArrayBuffer 與主執行緒乒乓交換
import { dims, EDGE, warp, warpH, clamp, rand, pick, angDiff, DEPOT } from './config.js';
import { hillY, worldHillY } from './hill.js';
import { hillEntry, hillTrack, hillPose, onHill, startHill, hillSpeed } from './hill-traffic.js';
import { cubicPath, pathIndex, pathTurn, vehiclePath, isRude, goesFirst, crossingRoom } from './traffic-path.js';
import { NODES, HALVES, hillRoad, laneAllows, laneFor, EXT_LANE, phaseState, clearanceWindow, yieldsTo, ringComing, lwaitPos, protectedLeft, junctionPath, laneCenter, offRoad, walkLeftOf } from './roadnet.js';
import { SHAPES, busShape, body, bodyInto, bodyIntoSC, gap, postGap, pedShape } from './collide.js';
import { MAX_CARS, MAX_PEDS, CAR_FLOATS, CAR_META_STRIDE, PED_FLOATS, PED_FLAG_STRIDE, KIND_TO_ID, viewSnapshot } from './sim-layout.js';

const KINDS = {
  car: { w: 1.9, len: 4.3, vmax: [9, 13], acc: 2.2 },
  taxi: { w: 1.9, len: 4.4, vmax: [10, 14], acc: 2.6 },
  truck: { w: 2.0, len: 5.2, vmax: [8, 10.5], acc: 1.6 },
  scooter: { w: 0.7, len: 1.9, vmax: [10, 15], acc: 3.6 },
};
const WHEEL_RADIUS = { scooter: 0.248, truck: 0.34, car: 0.316, taxi: 0.316 };
const SCOOTER_PREF = ['edge', 'edge', 'edge', 'split', 'split', 'mid'];
const TAU = Math.PI * 2;
const SIM_STEP = 1 / 60;

const halfById = new Map();
for (let i = 0; i < HALVES.length; i++) halfById.set(HALVES[i].id, HALVES[i]);
for (let i = 0; i < hillRoad.halves.length; i++) halfById.set(hillRoad.halves[i].id, hillRoad.halves[i]);
const nodeById = new Map();
for (let i = 0; i < NODES.length; i++) nodeById.set(NODES[i].id, NODES[i]);
if (hillRoad.b) nodeById.set(hillRoad.b.id, hillRoad.b);
const armByKey = new Map();
for (let i = 0; i < NODES.length; i++) {
  const n = NODES[i];
  for (let j = 0; j < n.arms.length; j++) armByKey.set(n.id * 16 + j, n.arms[j]);
}
const depotHalf = HALVES.find((h) => h.edge.code === 'H1' && h.dir > 0 && h.from.x < 1);

const bus = { x: 0, z: 0, h: 0, v: 0, y: 0, pitch: 0, signal: null };
const bg = { x: 0, z: 0, fx: 0, fz: 1 };
let simTime = 0, range = 220, carId = 100000, actT = 0, unjamT = 0, retryTime = 0, retryMisses = 0, stepSeq = 0;
let schoolMode = false;
let grip = 1;   // 雨天的抓地力比例（environment.js 的 gripFactor），緊急煞車的上限跟著降低

const cars = [], parkedByHalf = new Map(), act = [], pendingCars = [], peds = [], obstacles = [];
const STATS = { blocks: 0, crashes: 0, removed: 0, retries: 0, failures: 0, windowHolds: 0, deadHolds: 0 };

const lightFor = (h, left = false) => phaseState(h.to.cls, h.armIn.group, simTime, left && protectedLeft(h));
const walkLeftFor = (arm) => walkLeftOf(arm.node.cls, arm.group, simTime);
const scooterMin = (c, road) => road.name === 'L' ? road.bounds[road.n - 1] + c.w / 2 + 0.1 : c.w / 2 + 0.15;
function laneOff(c, h, lane) {
  const road = h.type;
  if (c.kind !== 'scooter') return lane === -1 ? (h.ext?.off ?? EXT_LANE.off) : road.lanes[Math.max(0, Math.min(lane, road.n - 1))];
  if (c.inner > 0 && road.name !== 'L') return road.lanes[0];   // 沒有待轉格、直接左轉的機車先靠內側
  if (c.inner < 0) return road.half - EDGE - 0.75;              // 右轉的先靠路邊
  if (c.pref === 'split' && road.n > 1) return road.bounds[road.n - 1] + 0.6;
  if (c.pref === 'mid') return road.lanes[road.n - 1];
  return road.half - EDGE - 0.75;
}

// ── 扁平空間分桶（零配置）──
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
      const idx = b.indexOf(actor);
      if (idx < 0) return;
      const last = b.pop();
      if (idx < b.length) b[idx] = last;
    },
    clear() { for (let i = 0; i < used.length; i++) cells[used[i]].length = 0; },   // 格子陣列留著重用，used 不可清空，否則下次清除會漏掉、舊車留在格內擋路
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
const carGrid16 = makeGrid(16, 12, 72), carGrid32 = makeGrid(32, 6, 36);
const pedGrid16 = makeGrid(16, 12, 64), walkPedGrid16 = makeGrid(16, 12, 64), poleGrid16 = makeGrid(16, 12, 72);
const carRing = [[], [], [], []], pedRing = [[], []], poleRing = [[], []];
let carRingI = 0, pedRingI = 0, poleRingI = 0;
const carsNear = (x, z, reach) => (reach > 20 ? carGrid32 : carGrid16).queryInto(carRing[carRingI = (carRingI + 1) & 3], x, z, reach);
const pedsNear = (x, z, reach) => pedGrid16.queryInto(pedRing[pedRingI = (pedRingI + 1) & 1], x, z, reach);
const polesNear = (x, z, reach) => poleGrid16.queryInto(poleRing[poleRingI = (poleRingI + 1) & 1], x, z, reach);

const tmp = {}, tmpP = { x: 0, z: 0, tx: 0, tz: 0 }, tmpP2 = { x: 0, z: 0, tx: 0, tz: 0 }, projTmp = { s: 0, lat: 0, d2: 0, k: 0 };
const warpTmp = { x: 0, z: 0 }, spawnBody = {}, nextBody = {}, prevBody = {}, pedBodyTmp = {}, pedBodyA = {}, pedBodyO = {}, busBodyCache = {};
let busBX = NaN, busBZ = NaN, busBH = NaN, busBY = NaN, busBZr = NaN, busBZf = NaN;

function busBody() {
  if (busBX !== bus.x || busBZ !== bus.z || busBH !== bus.h || busBY !== bus.y || busBZr !== dims.zr || busBZf !== dims.zf) {
    busBX = bus.x; busBZ = bus.z; busBH = bus.h; busBY = bus.y; busBZr = dims.zr; busBZf = dims.zf;
    bodyInto(busBodyCache, busShape(dims.zr, dims.zf), bus.x + Math.sin(bus.h) * dims.mid, bus.z + Math.cos(bus.h) * dims.mid, bus.h, bus.y);
  }
  return busBodyCache;
}
function roadBodyInto(out, shape, x, z, h, y = hillY(x, z)) {
  warp(x, z, warpTmp);
  return bodyInto(out, shape, warpTmp.x, warpTmp.z, warpH(x, z, h), y);
}
function carBody(c) {
  let ct = c.contact;
  if (ct && ct.x === c.x && ct.z === c.z && ct.h === c.h) return ct.body;
  if (c.kind !== 'bus') {
    if (!ct) ct = c.contact = { x: NaN, z: NaN, h: NaN, body: {} };
    ct.x = c.x; ct.z = c.z; ct.h = c.h;
    return roadBodyInto(ct.body, SHAPES[c.kind], c.x, c.z, c.h);
  }
  if (!ct) ct = c.contact = { x: NaN, z: NaN, h: NaN, body: {} };
  ct.x = c.x; ct.z = c.z; ct.h = c.h;
  return bodyInto(ct.body, SHAPES.bus, c.wx + Math.sin(c.wry) * 2.7, c.wz + Math.cos(c.wry) * 2.7, c.wry);
}
function copyBody(dst, src) {
  dst.x = src.x; dst.z = src.z; dst.y = src.y; dst.fx = src.fx; dst.fz = src.fz; dst.parts = src.parts; dst.bounds = src.bounds;
  return dst;
}
const poleGap = (A, p, limit = Infinity) => p.collision ? gap(A, p.collision, limit) : postGap(A, p.wx, p.wz, p.r);

function syncWorld(c, preWx, preWz, preWry, preWsn, preWcs) {
  if (preWry !== undefined) {
    c.wx = preWx; c.wz = preWz; c.wry = preWry; c.wsn = preWsn; c.wcs = preWcs;
  } else {
    warp(c.x, c.z, tmp);
    const ry = warpH(c.x, c.z, c.h);
    c.wx = tmp.x; c.wz = tmp.z; c.wry = ry; c.wcs = Math.cos(ry); c.wsn = Math.sin(ry);
  }
  if (c.wx > 670) {
    const d = c.len * 0.32;
    const a = worldHillY(c.wx - c.wsn * d, c.wz - c.wcs * d), b = worldHillY(c.wx + c.wsn * d, c.wz + c.wcs * d);
    c.elevation = (a + b) * 0.5;
    c.pitch = Math.atan2(b - a, 2 * d);
    c.bank = Math.atan2(worldHillY(c.wx + c.wcs, c.wz - c.wsn) - worldHillY(c.wx - c.wcs, c.wz + c.wsn), 2);
  } else { c.elevation = hillY(c.x, c.z); c.pitch = c.bank = 0; }
  if (c.kind !== 'bus') {
    let ct = c.contact;
    if (!ct) ct = c.contact = { x: NaN, z: NaN, h: NaN, body: {} };
    ct.x = c.x; ct.z = c.z; ct.h = c.h;
    bodyIntoSC(ct.body, SHAPES[c.kind], c.wx, c.wz, c.wsn, c.wcs, c.elevation);
  }
}

function track(c) {
  c.hf.project(c.x, c.z, c.pk ?? -1, projTmp);
  c.s = projTmp.s; c.lat = projTmp.lat; c.pk = projTmp.k;
  c._tx = c.x; c._tz = c.z; c._thf = c.hf;
}
function stopTargets(c) {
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
  c.windowHold = c.sigHold = c.hold = false; c.holdT = c.heldT = c.jamT = c.proceedT = 0;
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
const okExits = [], unjamBad = new Set(), unjamRing = [];
function reroute(c) {
  const h = c.hf;
  okExits.length = 0;
  for (const e of h.exits) {
    if (e.half === c.next) continue;
    if (h.to.rb || (c.kind === 'scooter' ? e.turn !== 'L' : laneAllows(h, c.lane, e.turn))) okExits.push(e);
  }
  if (!okExits.length) return;
  setTurn(c, pick(okExits));
  c.wantLane = c.lane;
}
function enterRoad(c, hout, lane, customPath = null) {
  const hin = c.hf;
  c.lwH = null; c.lwHold = c.cut = false; c.leftGap = 0;
  const outLane = Math.max(0, Math.min(lane, hout.type.n - 1)), offOut = laneOff(c, hout, outLane), sTo = Math.min(hout.sIn + 3, hout.len / 2);
  let path = customPath || vehiclePath(c, hout, offOut, sTo);
  if (!path?.length) { const q = hout.P(sTo, offOut, tmpP2); path = [[q.x, q.z]]; }
  c.path = path; c.turnDistance = 0; c.pi = 0; c.node = hin.to; c.phase = 1; c.hin = hin;
  c.hf = hout; c.lane = outLane; c.off = offOut; c.pk = -1;
  const last = path.at(-1); c.tx = last[0]; c.tz = last[1];
}

function oncoming(c, h = c.hf, movingOnly = false) {
  const opp = h.armIn.opp, n = h.to, dxU = -h.armIn.u.x, dzU = -h.armIn.u.z;
  const near = carsNear(n.x, n.z, 65), rude = h === c.hf && isRude(c), reach = Math.hypot(n.x - c.x, n.z - c.z), mine = (1 + reach / 5) * 0.85;
  for (let i = 0; i < near.length; i++) {
    const o = near[i];
    if (o.parked || o === c || !o.active) continue;
    if (o.phase === 0 && opp && o.hf === opp.in) {
      if (o.v > 1.5 && o.turn !== 'L' && Math.hypot(o.tx - o.x, o.tz - o.z) < (rude ? mine * o.v - reach : 30)) return true;
    } else if (o.phase === 1 && o.node === n && !(o.leftGap && o.v < 0.2) && (!movingOnly || o.v > 0.5)) {
      if (o.fx * dxU + o.fz * dzU < -0.7) return true;
    }
  }
  if (opp && bus.v > 1.5 && bus.signal !== 'L' && bg.fx * dxU + bg.fz * dzU < -0.7) {
    const dx = n.x - bg.x, dz = n.z - bg.z, d = Math.hypot(dx, dz);
    if (d < 45 && dx * bg.fx + dz * bg.fz > -n.radius && Math.abs(dx * bg.fz - dz * bg.fx) < 14) return true;
  }
  return false;
}
function busyCross(c, dir = null) {
  const n = c.hf.to, dxU = dir ? dir.x : -c.hf.armIn.u.x, dzU = dir ? dir.z : -c.hf.armIn.u.z;
  const near = carsNear(n.x, n.z, 40);
  const checkBikes = !dir && c.kind !== 'scooter' && (c.turn === 'R' || (!c.turn && n.signal));
  for (let i = 0; i < near.length; i++) {
    const o = near[i];
    if (checkBikes && o.hf === c.hf && o.phase === 0 && o.kind === 'scooter' && o.active &&
        o.v < 0.2 && o.s > c.s && Math.abs(o.lat - c.off) < (c.w + o.w) / 2 + 0.5) return true;
    if (o === c || o.parked || !o.active || o.phase !== 1 || o.node !== n || (o.lwHold && o.v < 0.2 && !(o.leftGap && lightFor(o.lwH) !== 'g'))) continue;
    if (!dir && c.turn === 'R' && o.hf !== c.next) continue;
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
    if (c.turn === 'R' && o.next !== c.next) continue;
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
function ringExitAngle(h, n) {
  if (h._rbA === undefined) { const P = h.P(h.sIn, 0, tmpP); h._rbA = Math.atan2(P.z - n.z, P.x - n.x); }
  return h._rbA;
}
function ringBusy(c) {
  const h = c.hf, n = h.to;
  const E = h.P(h.sOut + 11, c.off, tmpP2), aE = Math.atan2(E.z - n.z, E.x - n.x), ring = Math.hypot(E.x - n.x, E.z - n.z);
  // 比較兩車抵達匯入點的時間：環內車會在本車前後通過就等。不守規矩的只避開快撞上的
  const run = Math.max(0, h.sOut + 11 - c.s), v0 = Math.max(0, c.v), tE = (Math.sqrt(v0 * v0 + 2 * c.acc * run) - v0) / c.acc;
  const rude = isRude(c), before = rude ? 0.4 : 1.3, after = rude ? 0.8 : 2.2;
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
        if (o.hin === h) { const x = o.x - c.x, z = o.z - c.z; if (x * x + z * z < 144 && (o.v > 0.2 || x * c.fx + z * c.fz > 0)) return true; continue; }
        const d2 = dx * dx + dz * dz;
        if (d2 < 81 && o.v < 3) return true;
        if (o.hf.armOut === h.armIn || dx * o.fx + dz * o.fz <= 0) continue;
        const aO = Math.atan2(o.z - n.z, o.x - n.x), toE = (aO - aE + TAU) % TAU;
        if (toE < TAU - 0.1 && (aO - ringExitAngle(o.hf, n) + TAU) % TAU < toE - 0.4) continue;
        const tO = (toE > TAU - 0.1 ? 0 : toE) * ring / Math.max(3, o.v);
        if (tO > tE - before && tO < tE + after) return true;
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
function exitBlocked(c, hout = c.next, lane = exitLane(c)) {
  const P = hout.P(hout.sIn, laneOff(c, hout, lane), tmpP2), need = c.len + 2;
  if (!schoolMode && Math.abs(bg.x - P.x) < 26 && Math.abs(bg.z - P.z) < 26) {
    const g = busAhead(P.x, P.z, P.tx, P.tz, c.w / 2);
    if (g >= 0 && g < need) return true;
  }
  const near = carsNear(P.x, P.z, 26);
  for (let i = 0; i < near.length; i++) {
    const other = near[i];
    if (other === c || (!other.active && !other.parked)) continue;
    if (other.hf === hout && other.phase === 1 && !other.lwHold && Math.abs(other.v) < 0.5 && other.still > 0.5) return true;
    const dx = other.x - P.x, dz = other.z - P.z, ahead = dx * P.tx + dz * P.tz;
    const along = Math.abs(other.fx * P.tx + other.fz * P.tz), across = Math.abs(other.fz * P.tx - other.fx * P.tz);
    const halfLength = (other.len * along + other.w * across) / 2, halfWidth = (other.w * along + other.len * across) / 2;
    const creep = c.kind !== 'scooter' && other.hf === hout && other.phase === 0 && other.v < 2 ? 3 : 0;
    if (ahead + halfLength > 0 && ahead - halfLength < need + creep && Math.abs(dz * P.tx - dx * P.tz) < c.w / 2 + halfWidth) return true;
  }
  return false;
}
function signalBlocked(c) {
  const n = c.hf.to;
  if (!n.signal || n.rb) return false;
  if (c.twoStage ? !freeSlot(c.hf.turnBox) : exitBlocked(c)) return true;
  return busyCross(c);
}
const lwq = { t: 0, lat: 0 };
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
    const path = slot ? boxPath(c, slot, a.x, a.z) : vehiclePath(c, hout, laneOff(c, hout, exitLane(c)), Math.min(hout.sIn + 3, hout.len / 2), true);
    let x = a.x, z = a.z;
    length = slot ? 0 : c.len / 2;
    for (const [px, pz] of path) { length += Math.hypot(px - x, pz - z); x = px; z = pz; }
  }
  const q = c.preview ??= {};
  q.hout = hout; q.lane = c.lane; q.slot = slot; q.staging = staging; q.off = c.off; q.length = length;
  return length;
}
function windowTooShort(c, cls, group, arrow, distance) {
  const remaining = clearanceWindow(cls, group, simTime, arrow);
  const cap = Math.min(c.vmax, c.turn ? 5.5 : 6.5), speed = clamp(c.v, 0, cap);
  const ramp = Math.min(distance, (cap * cap - speed * speed) / (2 * c.acc));
  const eta = (Math.sqrt(speed * speed + 2 * c.acc * ramp) - speed) / c.acc + (distance - ramp) / cap + 0.5;
  return remaining < eta && clearanceWindow(cls, group, simTime - 2, arrow) >= remaining;
}
function lwaitUsed(h, except = null, withBus = true) {
  let used = 0;
  const near = carsNear(h.to.x, h.to.z, h.to.radius + 28);
  for (let i = 0; i < near.length; i++) { const o = near[i]; if (o.active && o !== except && o.lwH === h && o.lwHold && o.phase === 1) used += o.len + 1.5; }
  if (!withBus) return used;
  lwaitPos(h.lwait, bg.x, bg.z, lwq);
  if (Math.abs(lwq.lat) < 2.5 && lwq.t > -6 && lwq.t < h.lwait.len + 2) used += 13.5;
  return used;
}
function crossingLines(h) {
  if (h.leftCross) return h.leftCross;
  const opp = h.armIn.opp?.in, raw = [];
  if (opp) for (const e of opp.exits) {
    if (e.turn === 'R') continue;
    const clear = e.turn === 'L' ? 1.3 : 1.7, clearSq = clear * clear;
    for (let l = 0; l < (e.turn === 'L' ? 1 : opp.type.n); l++) {
      const pts = junctionPath(opp, laneCenter(opp, l), opp.sOut, e.half, laneCenter(e.half, Math.min(l, e.half.type.n - 1)), e.half.sIn, 0.5);
      for (let i = 0; i < pts.length; i++) raw.push(pts[i][0], pts[i][1], clear, clearSq);
    }
  }
  return (h.leftCross = new Float32Array(raw));
}
function leftGapStop(c, h, q) {
  const n = h.to, tx = c.fx, tz = c.fz, hl = c.len * 0.5, hw = c.w * 0.5;
  const ox = c.x + tx * hl, oz = c.z + tz * hl;
  const kCenter = (n.x - ox) * tx + (n.z - oz) * tz - 3;
  const kPastQ = (q.x - c.x) * tx + (q.z - c.z) * tz + 20;
  const den = tx * q.tz - tz * q.tx;
  if (Math.abs(den) < 1e-7) return 0;
  const kTurn = ((q.x - c.x) * q.tz - (q.z - c.z) * q.tx) / den - 8;
  let best = Math.min(40, kCenter, kPastQ, kTurn);
  if (!(best > 0)) return 0;
  const d = crossingLines(h), len = d.length;
  for (let i = 0; i < len; i += 4) {
    const rx = d[i] - ox, rz = d[i + 1] - oz;
    const along = rx * tx + rz * tz;
    const clear = d[i + 2];
    if (along + clear <= 0 || along - clear >= best) continue;
    const perp = -rx * tz + rz * tx;
    if (Math.abs(perp) >= hw + clear) continue;
    const clearSq = d[i + 3];
    let dp = perp - hw;
    if (dp * dp < clearSq) {
      const span = Math.sqrt(clearSq - dp * dp);
      if (along + span > 0) { const hit = along - span; if (hit <= 0) return 0; if (hit < best) best = hit; }
    }
    dp = perp + hw;
    if (dp * dp < clearSq) {
      const span = Math.sqrt(clearSq - dp * dp);
      if (along + span > 0) { const hit = along - span; if (hit <= 0) return 0; if (hit < best) best = hit; }
    }
  }
  return best >= 40 ? 0 : best;
}
function enterLeftGap(c) {
  const h = c.hf, out = c.next, lane = exitLane(c);
  if (c.kind === 'scooter' && c.inner !== 1 || lightFor(h) !== 'g') return false;
  let used = 0;
  const near = carsNear(h.to.x, h.to.z, h.to.radius + 28);
  for (let i = 0; i < near.length; i++) { const o = near[i]; if (o.active && o.lwH === h && o.leftGap && o.phase === 1) used += o.len + 2.6; }
  if (used > 37) return false;
  const q = out.P(Math.min(out.sIn + 3, out.len / 2), laneOff(c, out, lane), tmpP2);
  let room;
  const lg = c._lgCache;
  if (lg && lg.h === h && lg.out === out && lg.x === c.x && lg.z === c.z && lg.hd === c.h) room = lg.room;
  else {
    room = leftGapStop(c, h, q);
    const cache = c._lgCache ??= {};
    cache.h = h; cache.out = out; cache.x = c.x; cache.z = c.z; cache.hd = c.h; cache.room = room;
  }
  if (room - used < 3) return false;
  const { fx, fz } = c, wx = c.x + fx * room, wz = c.z + fz * room;
  const w = [wx, wz], den = fx * q.tz - fz * q.tx, dx = q.x - wx, dz = q.z - wz;
  const i = (dx * q.tz - dz * q.tx) / den * 0.64, j = (fx * dz - fz * dx) / den * 0.64, path = [];
  for (let k = 1; k < room; k++) path.push([c.x + fx * k, c.z + fz * k]);
  path.push(w, ...cubicPath(w, [wx + fx * i, wz + fz * i], [q.x - q.tx * j, q.z - q.tz * j], [q.x, q.z]));
  enterRoad(c, out, lane, path);
  c.lwH = h; c.lwHold = true; c.leftGap = room - used;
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
function releaseSlot(c) { if (c.slot?.occ === c) c.slot.occ = null; c.slot = null; }
function freeSlot(b) { for (const s of boxSlots(b)) if (!slotTaken(s)) return s; return null; }
function boxPath(c, slot, x0 = c.x, z0 = c.z) {
  const dx = -c.hf.armIn.u.x, dz = -c.hf.armIn.u.z, L = Math.hypot(slot.x - x0, slot.z - z0), u = c.hf.turnBox.u;
  const a = [x0, z0], b = [x0 + dx * L * 0.5, z0 + dz * L * 0.5], end = [slot.x - u.x * 0.55, slot.z - u.z * 0.55];
  const out = cubicPath(a, b, [end[0] - u.x * 3, end[1] - u.z * 3], end);
  out.push([slot.x - u.x * 0.28, slot.z - u.z * 0.28], [slot.x, slot.z]);
  return out;
}
function boxGroup(c) {
  const n = c.node, X = c.next.armOut, from = X.opp ?? n.arms.find((a) => a.group !== c.hf.armIn.group) ?? X;
  return from.group;
}
function proceed(c) {
  const n = c.hf.to, hout = c.next;
  if (signalBlocked(c)) return false;
  if (n.signal && c.kind !== 'scooter') {
    // 綠燈快結束時，還在往前的機車也可能趕不上而停下，不能跟在後面進路口
    const ending = clearanceWindow(n.cls, c.hf.armIn.group, simTime, c.turn === 'L' && protectedLeft(c.hf)) < 5;
    for (const o of carsNear(c.x, c.z, 10)) {
      if (o.kind !== 'scooter' || o.hf !== c.hf || o.phase !== 0 || o.v > 0.5 && !ending) continue;
      const dx = o.x - c.x, dz = o.z - c.z, ahead = dx * c.fx + dz * c.fz;
      if (ahead > 0 && ahead < c.len / 2 + 5 && Math.abs(dx * c.fz - dz * c.fx) < (c.w + o.w) / 2 + 0.25) return false;
    }
  }
  if (c.twoStage) {
    const slot = freeSlot(c.hf.turnBox);
    if (!slot) return false;
    slot.occ = c; c.slot = slot;
    c.path = boxPath(c, slot); c.pi = 0; c.tx = slot.x; c.tz = slot.z; c.phase = 2; c.node = n;
    return true;
  }
  if (c.turn === 'L' && !protectedLeft(c.hf) && !n.rb && oncoming(c)) return n.signal ? enterLeftGap(c) : false;
  if (!n.signal && !n.rb && (busyCross(c) || priorityComing(c))) return false;
  if (n.rb && (ringBusy(c) || exitBlocked(c))) return false;
  const lw = c.turn === 'L' && c.hf.lwait && c.hf.signal && lightFor(c.hf, true) !== 'g' ? c.hf : null;
  enterRoad(c, hout, exitLane(c));
  c.lwH = lw; c.lwHold = !!lw;
  c.cut = !lw && c.turn === 'L' && !n.rb && isRude(c);
  return true;
}

function curbHeight(p, s) {
  const edge = (s > 0 ? p.rightCurb : p.leftCurb) ?? p.half;
  const t = Math.max(0, Math.min(1, (Math.abs(s) - edge + 0.28) / 0.56));
  return 0.2 * t * t * (3 - 2 * t);
}
let blocker = null, blockPed = null, lastGapWry = 0;
function gapAt(c, x, z, h, previous = null, margin = 0) {
  let A;
  if (x === c.x && z === c.z && h === c.h && !previous) { A = carBody(c); lastGapWry = c.wry; }
  else { warp(x, z, warpTmp); lastGapWry = warpH(x, z, h); A = bodyInto(nextBody, SHAPES[c.kind], warpTmp.x, warpTmp.z, lastGapWry, hillY(x, z)); }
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
        const B = roadBodyInto(pedBodyTmp, pedShape(p), p.x, p.z, Math.atan2(p.px * p.dir, p.pz * p.dir), curbHeight(p, p.s));
        const d = gap(A, B, limit);
        if (d < limit && d < best && (!previous || (d < margin && d < gap(previous, B) - 1e-5))) { best = d; blocker = null; blockPed = p; }
      }
    }
  }
  if (!schoolMode && Math.abs(bg.x - x) < 16 && Math.abs(bg.z - z) < 16) {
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
        const d = poleGap(A, p, limit);
        if (d < limit && d < best && (!previous || (d < margin && d < poleGap(previous, p) - 1e-5))) { best = d; blocker = null; blockPed = null; }
      }
    }
  }
  return best;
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

function moveIndex(c) {
  const k16 = carGrid16.keyOf(c.x, c.z), k32 = carGrid32.keyOf(c.x, c.z);
  if (k16 !== c._k16) { carGrid16.remove(c, c._k16); c._k16 = carGrid16.add(c, k16); }
  if (k32 !== c._k32) { carGrid32.remove(c, c._k32); c._k32 = carGrid32.add(c, k32); }
}
function refreshActive() {
  act.length = 0;
  const bx = bg.x, bz = bg.z, rOn = range * range, rOff = (range + 30) * (range + 30);
  for (let i = 0; i < cars.length; i++) {
    const c = cars[i], dx = c.x - bx, dz = c.z - bz, d2 = dx * dx + dz * dz;
    const on = d2 < (c.active ? rOff : rOn);
    c.active = on;
    if (on) act.push(c);
  }
  for (let k = 0; k < act.length; k++) {
    const b = act[k].blockBy;
    if (!b || b === true || b.active || !cars.includes(b)) continue;
    b.active = true;
    act.push(b);
  }
}

let halfCum = null;
function randomHalf() {
  if (!halfCum) { halfCum = []; let t = 0; for (const h of HALVES) { t += h.len; halfCum.push(t); } }
  for (let k = 0; k < 20; k++) {
    const r = Math.random() * halfCum.at(-1), i = halfCum.findIndex((v) => v >= r), h = HALVES[i];
    if (h) return h;
  }
  return null;
}
function spawnCar(kind = 'car', minDist = 45) {
  const K = KINDS[kind];
  for (let tries = 0; tries < 60; tries++) {
    const h = randomHalf();
    if (!h) continue;
    const lane = Math.floor(rand(0, h.type.n)), pref = pick(SCOOTER_PREF);
    const c = makeCar({ id: ++carId, kind, w: K.w, len: K.len, acc: K.acc * rand(0.85, 1.15), pref, lane });
    const off = laneOff(c, h, lane), start = h.sIn + 12, end = h.stopS(false) - 8;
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
    c.x = x; c.z = z; c.h = hd; c.fx = Math.sin(hd); c.fz = Math.cos(hd);
    c.v = rand(4, 9); c.vmax = rand(K.vmax[0], K.vmax[1]); c.hf = h; c.s = s; c.lat = off; c.off = off;
    c._syncLeft = 2;
    targetExit(c);
    syncWorld(c);
    cars.push(c);
    carsRosterDirty = true;
    c._k16 = carGrid16.add(c); c._k32 = carGrid32.add(c);
    return c;
  }
  return null;
}

function makeCar(init) {
  return Object.assign({
    id: 0, kind: 'car', w: 1.9, len: 4.3, acc: 2.2, vmax: 11, parked: false, active: false,
    x: 0, z: 0, h: 0, v: 0, fx: 0, fz: 1,
    phase: 0, node: null, hf: null, next: null, turn: null, hin: null,
    s: 0, lat: 0, off: 0, lane: 0, wantLane: 0, pk: -1,
    tx: 0, tz: 0, ts: 0, ts0: 0, changeAt: 40,
    path: null, pi: 0, go: false, twoStage: false,
    hold: false, sigHold: false, windowHold: false, lwH: null, lwHold: false, leftGap: 0, inner: 0, cut: false,
    waiting: false, nearBus: false, going: false, lead: null,
    blockBy: null, giveTo: null, backAt: null, crash: false, ovBy: null,
    blockT: 0, obsBlockT: 0, backT: 0, giveT: 0, stuckT: 0, holdT: 0, heldT: 0, jamT: 0, okT: 0, ovT: 0, proceedT: 0,
    noBackAt: -99, pref: 'edge', still: 0, react: 0, lcT: 0, lcSig: null, sig: null,
    preview: null, slot: null, turnDistance: 0,
    wx: 0, wz: 0, wry: 0, wcs: 1, wsn: 0, elevation: 0, pitch: 0, bank: 0, contact: null,
    roll: 0, brake: false, sigL: false, sigR: false, rev: false,
    hillS: undefined, mergeOffset: undefined, hillPose: undefined, _syncLeft: 0,
    _k16: 0, _k32: 0, _tx: NaN, _tz: NaN, _thf: undefined, _lgCache: null, _fut: undefined,
  }, init);
}

function updateHillCar(c, dt) {
  if (c.hillS == null) startHill(c);
  const want = hillSpeed(c, bg, carsNear(c.x, c.z, 26)) * (grip < 1 ? 0.9 : 1);
  const v = Math.max(0, c.v + clamp(want - c.v, -6 * grip * dt, c.acc * dt));
  const next = c.hillS + v * dt, p = hillPose(next, c.mergeOffset, c.hillPose ??= {});
  c.brake = want < c.v || v < 0.2; c.rev = false;
  if (v && gapAt(c, p.x, p.z, p.h, carBody(c), 0.08) < 0.08) { c.v = 0; c.waiting = true; c.brake = true; return; }
  c.v = v;
  if (!v) return;
  c.x = p.x; c.z = p.z; c.h = p.h; c.fx = Math.sin(p.h); c.fz = Math.cos(p.h);
  c.hillS = next;
  c.roll = ((c.roll ?? 0) + v * dt / WHEEL_RADIUS[c.kind]) % TAU;
  const hill = hillTrack(c);
  track(c);
  if (!hill) targetExit(c);
  moveIndex(c);
  syncWorld(c);
}

const cannotBack = (c) => simTime - (c.noBackAt ?? -99) < 5;
function backsOff(c, o) {
  if (cannotBack(c) !== cannotBack(o)) return cannotBack(o);
  const behind = (o.x - c.x) * (c.fx + o.fx) + (o.z - c.z) * (c.fz + o.fz);
  return c.fx * o.fx + c.fz * o.fz > 0.3 && Math.abs(behind) > 0.5 ? behind > 0 : c.id > o.id;
}
const noseOut = (c) => c.phase === 1 && c.blockT > 4 && c.blockBy.phase === 0 && c.blockBy.waiting && !cannotBack(c);
const waitsFor = (c) => c.blockT > 0.5 && c.blockBy && c.blockBy !== true ? c.blockBy : c.lead;
function waitRing(c) {
  let o = c.blockBy;
  for (let k = 0; o && k < 8; k++) {
    if (o === c) return !cannotBack(c);
    if (o.parked || o.waiting || Math.abs(o.v) > 0.2) return false;
    o = waitsFor(o);
  }
  return false;
}
// 路口裡幾台車預留交會空間而繞成一圈互等，車身沒碰到，不會有 blockBy。由圈裡編號最大、退得動的退開，回傳在等它的那台
function leadRing(c) {
  if (c.phase !== 1 || !(c.still > 4) || cannotBack(c)) return null;
  for (let o = c.lead, k = 0; o && k < 8; k++, o = o.lead) {
    if (o === c || o.parked || o.phase !== 1 || Math.abs(o.v) > 0.2 || (o.id > c.id && !cannotBack(o))) return null;
    if (o.lead === c) return o;
  }
  return null;
}
function queueing(c) {
  let o = c.lead;
  // 前車繞一圈回到自己就是互等，圈裡有車正在反應或退讓也一樣，不能當成排隊
  for (let k = 0; o && k < 8; k++, o = o.lead) if (o === c) return false;
  o = c.lead;
  for (let k = 0; o && k < 24; k++) {
    if (o === c || o.parked) return false;
    if (!o.lead || o.waiting || o.phase === 3 || Math.abs(o.v) > 0.2) return true;
    o = o.lead;
  }
  return !!o;
}
function unjam() {
  unjamBad.clear();
  const busB = schoolMode ? null : busBody();
  for (let ai = 0; ai < act.length; ai++) {
    const c = act[ai];
    if (c.parked || c.hillS != null) continue;
    c.stuckT = c.v < 0.2 && !c.waiting && c.phase !== 3 && (c.phase === 1 || c.phase === 2 || !queueing(c)) ? (c.stuckT || 0) + (c.phase && queueing(c) ? 0.25 : 0.5) : 0;
    if ((c.stuckT > (c.phase === 1 || c.phase === 2 ? 6 : 14) || c.heldT > 50) && Math.hypot(c.x - bg.x, c.z - bg.z) > 30) unjamBad.add(c);
    if (c.backAt && Math.hypot(c.x - c.backAt.x, c.z - c.backAt.z) > 8) c.backAt = null;
    if (c.backAt?.n >= 3) unjamBad.add(c);
    if (c.blockT > 6 && c.blockBy && c.blockBy !== true && !c.blockBy.parked && (c.blockBy.blockBy === c || c.blockBy.lead === c)) unjamBad.add(c.id > c.blockBy.id ? c : c.blockBy);
    if (c.blockT > 6 && c.blockBy && c.blockBy !== true) {
      unjamRing.length = 0; unjamRing.push(c); let o = c.blockBy;
      while (o && o !== true && !o.parked && o.blockT > 6 && !unjamRing.includes(o) && unjamRing.length < 8) { unjamRing.push(o); o = o.blockBy; }
      if (o === c && unjamRing.length > 2 && unjamRing.every((q) => q.id <= c.id)) unjamBad.add(c);
    }
    let hit = null;
    const A = carBody(c), near = carsNear(c.x, c.z, 11);
    for (let i = 0; i < near.length; i++) {
      const o = near[i];
      if (o === c) continue;
      const dx = o.x - c.x, dz = o.z - c.z, mr = (c.len + o.len) * 0.55 + 1.4;
      if (dx * dx + dz * dz > mr * mr) continue;
      if (gap(A, carBody(o), -0.15) < -0.15) { hit = o; break; }
    }
    if (!hit && busB && Math.abs(bg.x - c.x) < 16 && Math.abs(bg.z - c.z) < 16 && gap(A, busB, -0.15) < -0.15) hit = true;
    if (hit) {
      c.ovT = (c.ovBy === hit ? c.ovT || 0 : 0) + 0.5; c.ovBy = hit;
      if (c.ovT >= 1) { unjamBad.add(c); if (hit !== true && !hit.parked) unjamBad.add(hit); }
    } else { c.ovT = 0; c.ovBy = null; }
  }
  for (const c of unjamBad) {
    const k = cars.indexOf(c);
    if (k < 0) continue;
    pendingCars.push(c.kind); STATS.removed++;
    releaseSlot(c);
    carGrid16.remove(c, c._k16); carGrid32.remove(c, c._k32);
    cars.splice(k, 1);
    carsRosterDirty = true;
    const active = act.indexOf(c);
    if (active >= 0) act.splice(active, 1);
  }
  unjamBad.clear(); unjamRing.length = 0;
}

function updateCars(stepDt, farDt, first) {
  if (first && actT <= 0) { actT = 0.2; refreshActive(); }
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
    if (onHill(c)) { updateHillCar(c, dt); continue; }
    if (c.phase === 3) {
      const b = c.hf.turnBox, u = b?.u;
      let ahead = false;
      if (c.slot && c.slot.row > 0) {
        const slots = boxSlots(b);
        for (let si = 0; si < slots.length; si++) {
          const o = slots[si];
          if (o.col === c.slot.col && o.row < c.slot.row && slotTaken(o) && o.occ.phase === 3) { ahead = true; break; }
        }
      }
      const group = boxGroup(c), cls = c.node.cls;
      if (!ahead && phaseState(cls, group, simTime) === 'g') {
        const p = c.next.P(Math.min(c.next.sIn + 3, c.next.len / 2), laneOff(c, c.next, exitLane(c)), tmpP2);
        if (!windowTooShort(c, cls, group, false, Math.hypot(p.x - c.x, p.z - c.z) + c.len / 2) && !exitBlocked(c) && !busyCross(c, u)) {
          releaseSlot(c); enterRoad(c, c.next, exitLane(c));
        }
      }
      c.waiting = c.phase === 3;
      c.brake = true; c.sigL = c.sigR = c.rev = false;
      continue;
    }
    if (c.phase === 0 && (c._tx !== c.x || c._tz !== c.z || c._thf !== c.hf)) track(c);
    const dx = c.tx - c.x, dz = c.tz - c.z, dist = Math.sqrt(dx * dx + dz * dz);
    const fx = c.fx, fz = c.fz;
    let want = c.phase === 1 ? Math.min(c.vmax, 6.5) : c.phase === 2 ? Math.min(5, 0.2 + dist * 1.3) : grip < 1 ? c.vmax * 0.9 : c.vmax;   // 雨天直行車速慢一成
    const alignExit = c.phase === 1 && c.kind === 'scooter' && c.pref === 'split' && c.hf.type.name === 'L';
    const arrived = c.go && c.phase === 0 ? c.s >= c.ts0 - 2.5 : (c.phase !== 1 || c.pi >= c.path.length - 1) && (dist < (c.phase === 2 ? 0.08 : alignExit ? 0.5 : 2.5) || (dist < (c.phase === 2 ? 0.8 : 10) && dx * fx + dz * fz < 0));
    if (c.phase === 0 && dist < 20 && c.wantLane !== c.lane && c.kind !== 'scooter') {
      const exits = c.hf.exits;
      let cur = null;
      for (let ei = 0; ei < exits.length; ei++) if (exits[ei].half === c.next) { cur = exits[ei]; break; }
      if (!cur || !laneAllows(c.hf, c.lane, cur.turn)) {
        okExits.length = 0;
        for (let ei = 0; ei < exits.length; ei++) if (laneAllows(c.hf, c.lane, exits[ei].turn)) okExits.push(exits[ei]);
        if (okExits.length) setTurn(c, pick(okExits));
      }
      c.wantLane = c.lane;
    }
    let mustStop = false;
    if (c.phase === 0 && c.hf.signal) {
      const st = lightFor(c.hf, c.turn === 'L' && !c.twoStage);
      const lwOk = c.turn === 'L' && !c.twoStage && c.hf.lwait && st === 'r' && lightFor(c.hf) === 'g' && lwaitUsed(c.hf, c) + c.len + 1 <= c.hf.lwait.len;
      mustStop = !lwOk && (st === 'r' || (st === 'y' && dist > c.v * 1.2));
      const tail = c.turn === 'L' && !c.twoStage && st !== 'r' && c.heldT > 2 && !protectedLeft(c.hf);
      const committed = c.go && c.s > c.ts || tail;
      if (committed) { mustStop = false; if (tail) c.windowHold = false; }
      if (st === 'r' && !lwOk) c.windowHold = false;
      else if (!committed && !mustStop && c.ts - c.s <= Math.max(16, c.v * c.v / 7 + 5)) {
        const ahead = Math.max(0, c.ts - c.s), arrow = !lwOk && c.turn === 'L' && !c.twoStage && protectedLeft(c.hf);
        const distance = Math.max(0, c.ts0 - c.s) + approachLength(c, !!lwOk);
        if (!windowTooShort(c, c.hf.to.cls, c.hf.armIn.group, arrow, distance)) c.windowHold = false;
        else if (c.v < 1 || ahead >= c.v * c.v / 7) { if (!c.windowHold) STATS.windowHolds++; c.windowHold = true; }
        mustStop = c.windowHold;
      }
      if (mustStop && c.go && c.s < c.ts) { c.go = false; const p = c.hf.P(c.ts, c.off, tmpP); c.tx = p.x; c.tz = p.z; }
    }
    if (c.phase !== 0 || mustStop || dist > 16) c.sigHold = false;
    else if ((c.holdT = (c.holdT || 0) - dt) <= 0) { c.holdT = 0.25; c.sigHold = signalBlocked(c); }
    const hold = c.phase === 0 && !mustStop && (c.hold || c.sigHold);
    if (mustStop || hold) want = arrived ? 0 : Math.min(want, Math.sqrt(7 * Math.max(dist - 1.5, 0)));
    if (c.phase === 1 && c.leftGap && c.lwHold) {
      const red = lightFor(c.lwH) === 'r', g = c.leftGap - c.turnDistance;
      if (!oncoming(c, c.lwH, red) && !exitBlocked(c, c.hf, c.lane)) c.lwHold = false;
      else want = g < 0.2 ? 0 : Math.min(want, Math.sqrt(7 * g));
    } else if (c.phase === 1 && c.lwHold) {
      if (lightFor(c.lwH, true) === 'g') {
        let x = c.x, z = c.z, remaining = c.len / 2;
        for (let i = c.pi; i < c.path.length; i++) { const [px, pz] = c.path[i]; remaining += Math.hypot(px - x, pz - z); x = px; z = pz; }
        if (!windowTooShort(c, c.node.cls, c.lwH.armIn.group, true, remaining) && !exitBlocked(c, c.hf, c.lane)) c.lwHold = false;
      }
      if (c.lwHold) { lwaitPos(c.lwH.lwait, c.x, c.z, lwq); const g = c.lwH.lwait.front(lwq.lat) - 0.3 - (lwq.t + c.len / 2); want = g < 0.2 ? 0 : Math.min(want, Math.sqrt(7 * g)); }
    } else if (c.phase === 0 && dist < 14) want = Math.min(want, (c.turn ? 5.5 : 8) * (c.hf.signal ? 1 : Math.sqrt(grip)));

    const wantNow = c.wantLane === -1 && c.s < (c.hf.ext?.s1 ?? 1e9) + 2 ? 0 : c.wantLane;
    if (c.phase === 0 && wantNow !== c.lane && dist < c.changeAt) {
      const off = laneOff(c, c.hf, wantNow), step = Math.sign(wantNow - c.lane);
      let clear = true;
      for (let l = c.lane + step; clear; l += step) { clear = laneClear(c, laneOff(c, c.hf, l)); if (l === wantNow) break; }
      if (clear && dist > 18) { c.lcSig = wantNow < c.lane ? 'L' : 'R'; c.lcT = 2.5; c.lane = wantNow; c.off = off; stopTargets(c); }
    }
    if (c.kind === 'scooter' && c.phase === 0) {
      const side = c.hf.to.rb ? 0 : c.turn === 'R' ? (c.pref === 'edge' ? 0 : -1) : c.turn === 'L' && !c.twoStage && c.hf.type.name !== 'L' ? 1 : 0, was = c.inner;
      if (side !== was && dist > 18 && (!side || dist < c.changeAt + 20)) {
        c.inner = side;
        const lane = side > 0 ? 0 : c.hf.type.n - 1, off = laneOff(c, c.hf, lane), step = off < c.lat ? -1.5 : 1.5;
        let clear = laneClear(c, off);
        for (let l = c.lat + step; clear && (off - l) * step > 0; l += step) clear = laneClear(c, l);
        if (clear) { if (Math.abs(off - c.lat) > 1) { c.lcSig = step < 0 ? 'L' : 'R'; c.lcT = 2.5; } c.lane = c.wantLane = lane; c.off = off; stopTargets(c); }
        else c.inner = was;
      } else if (side && side !== was && dist < 18 && c.hf.exits.length > 1) reroute(c);   // 換不過去就改走別的方向
    }
    const gateGap = gate.left - c.x - c.len / 2 - 0.6;
    let waitGate = false;
    if (depotStopping && c.phase === 0 && c.hf === depotHalf && c.z >= gate.north && c.z <= gate.south && gateGap >= -0.6 && gateGap < 25) {
      const required = gate.right + c.len + 2.6;
      const nearG = carsNear((c.x + required) * 0.5, c.z, Math.max(30, required - c.x));
      for (let gi = 0; gi < nearG.length; gi++) {
        const o = nearG[gi];
        if (o === c || !o.active || o.x <= c.x || o.x - o.len / 2 >= required || o.x + o.len / 2 <= gate.left || Math.abs(o.z - c.z) >= (o.w + c.w) / 2 + 0.15) continue;
        waitGate = true; break;
      }
      if (!waitGate) { const clearance = busAhead(c.x, c.z, fx, fz, c.w / 2 + 0.25); waitGate = clearance >= 0 && c.x + clearance < required; }
      if (waitGate) want = Math.min(want, Math.sqrt(7 * Math.max(0, gateGap)));
    }

    const look = 8 + c.v * 2, cx0 = c.x, cz0 = c.z;
    const scanR = Math.min(45, look + c.len * 0.5 + 8.6), use16 = scanR <= 20;
    const gCells = use16 ? c16 : c32, gPad = use16 ? p16 : p32, gStr = use16 ? s16 : s32, gStep = use16 ? 16 : 32;
    let ci0 = Math.floor((cx0 - scanR) / gStep) + gPad, ci1 = Math.floor((cx0 + scanR) / gStep) + gPad;
    let cj0 = Math.floor((cz0 - scanR) / gStep) + gPad, cj1 = Math.floor((cz0 + scanR) / gStep) + gPad;
    if (ci0 < 0) ci0 = 0; if (ci1 >= gStr) ci1 = gStr - 1;
    if (cj0 < 0) cj0 = 0; if (cj1 >= gStr) cj1 = gStr - 1;
    c.lead = null;
    follow: for (let i = ci0; want > 0 && i <= ci1; i++) {
      const row = i * gStr;
      for (let j = cj0; j <= cj1; j++) {
        const b = gCells[row + j];
        if (!b) continue;
        for (let k = 0; k < b.length; k++) {
          const o = b[k], rx = o.x - cx0, rz = o.z - cz0;
          if (rx > scanR || rx < -scanR || rz > scanR || rz < -scanR) continue;
          if (o === c || !o.active) continue;
          if ((c.phase === 1 || c.phase === 2) && !o.parked) {   // 路口裡依兩車的路線判斷，只有幾乎平行的前車才照跟車距離
            const w2 = crossingRoom(c, o) * 1.2;
            if (w2 < want) { want = w2; c.lead = o; if (!want) break follow; }
            if (o.fx * fx + o.fz * fz < 0.94) continue;
          }
          const ahead = rx * fx + rz * fz, aside = rz * fx - rx * fz, reach = (c.w + o.len + o.w) * 0.5 + 0.5;
          if (ahead <= 0 || aside > reach || aside < -reach || o === c || !o.active) continue;
          if (c.phase === 2 && o.phase === 3 && o.node === c.node) continue;
          if (o.fx * fx + o.fz * fz < 0.3) {
            if (o.parked || goesFirst(c, o) || (o.blockBy === c && o.blockT > 0.3)) continue;
            const f2 = rx * fx + rz * fz;
            if (f2 <= 0) continue;
            const la = -rx * fz + rz * fx, a1 = -fz * o.fx + fx * o.fz, a2 = fz * o.fz + fx * o.fx, b1 = fx * o.fx + fz * o.fz, b2 = -fx * o.fz + fz * o.fx;
            const extL = Math.abs(a1) * o.len * 0.5 + Math.abs(a2) * o.w * 0.5, extF = Math.abs(b1) * o.len * 0.5 + Math.abs(b2) * o.w * 0.5;
            if (Math.abs(la) > c.w * 0.5 + extL + 0.5 || f2 - extF - c.len * 0.5 > 3 + c.v) continue;
            const w2 = Math.max(0, f2 - extF - c.len * 0.5 - 1.2) * 1.2;
            if (w2 < want) { want = w2; c.lead = o; if (!want) break follow; }
            continue;
          }
          if (c.phase === 1 && o.phase === 1 && o.blockBy === c && o.blockT > 0.3 && !(o.backT > 0)) continue;
          if (o.parked && c.phase === 0) continue;
          const fwd = rx * fx + rz * fz, gp = (o.len + c.len) * 0.5 + 2.6;
          const side = c.phase === 0 && o.phase === 0 && o.hf === c.hf ? (c.kind === 'scooter' || o.kind === 'scooter' ? 0.12 : 0.4) : -0.1;
          if (fwd <= 0 || fwd > gp + look || Math.abs(-rx * fz + rz * fx) > (o.w + c.w) * 0.5 + side) continue;
          const w2 = Math.max(0, fwd - gp) * 1.2 * grip;   // 雨天跟車距離拉長
          if (w2 < want) { want = w2; c.lead = o; if (!want) break follow; }
        }
      }
    }

    let busPass = null, cdTx = 0, cdTz = 0;
    if (Math.abs(cx0 - bx) < look + 18 && Math.abs(cz0 - bz) < look + 18) {
      if (c.kind === 'scooter' && c.phase === 0) {
        const cd = c.hf.P(c.s, 0, tmpP); cdTx = cd.tx; cdTz = cd.tz;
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
      if (hit >= 0) { const gp = hit - c.len / 2; if (gp < look + 3) want = Math.min(want, Math.max(busPass === null ? 0 : 0.75, (gp - 2.4) * 1.2)); }
    }

    const speed = Math.max(0, c.v), stopTime = speed / (9 * grip) + 0.15;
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
          const p = b[k], qx = p.x - cx0, qz = p.z - cz0;
          if (Math.abs(qx) > pedReach || Math.abs(qz) > pedReach) continue;
          const forward = qx * fx + qz * fz;
          if (forward <= 0 || forward > lookPed) continue;
          const side = -qx * fz + qz * fx;
          const nextSide = side + (-p.px * fz + p.pz * fx) * p.dir * p.speed * stopTime;
          const width = c.w / 2 + 2.2;
          if (Math.min(side, nextSide) > width || Math.max(side, nextSide) < -width) continue;
          if (p.waitingFor && Math.abs(side) > c.w / 2 + 0.4) continue;
          yielding = true; p.yieldedTo = true;
          if (p.waitingFor === c && p.haltT > 3 && forward < c.len / 2 + 1 && speed < 0.2) retreat = true;
        }
      }
    }
    if (yielding) want = 0;

    if (c.v < 0.15) {
      c.still += dt;
      if (want > 0.5) {
        if (c.still > 1.2 && c.react <= 0 && !c.going) c.react = rand(0.25, 0.8);
        c.going = true;
        if (c.react > 0) { c.react -= dt; want = 0; }
      } else c.going = false;
    } else { c.still = 0; c.react = 0; c.going = false; }

    let ax = c.tx, az = c.tz;
    if (c.phase === 0 && (c.v > 0 || want > 0)) {
      let eff = busPass ?? c.off;
      const pkList = parkedByHalf.get(c.hf);
      if (pkList) {
        for (let k = 0; k < pkList.length; k++) {
          const p = pkList[k], f = p.s - c.s;
          if (f < -(p.len + c.len) / 2 - 2 || f > 26) continue;
          eff = Math.min(eff, p.off - p.w / 2 - 0.7 - c.w / 2); break;
        }
      }
      if (c.kind === 'scooter') eff = Math.max(eff, scooterMin(c, c.hf.type));
      const A = c.hf.P(Math.min(c.s + (busPass === null ? 8 : 3.5), c.go ? c.ts0 + 3 : Math.max(c.ts, c.s + 4)), eff, tmpP);
      ax = A.x; az = A.z;
    }
    if (c.phase === 1 || (c.phase === 2 && c.path)) {
      c.pi = pathIndex(c.path, c.pi, c.x, c.z, c, tmpP);
      ax = tmpP.x; az = tmpP.z;
    }

    const braking = want < c.v - 0.4 || (c.v < 0.3 && want < 0.3);
    if (c.lcT > 0) c.lcT -= dt;
    const sig = c.phase === 1 ? c.sig : c.turn && c.phase === 0 && dist < 38 && !c.twoStage ? c.turn : c.lcT > 0 ? c.lcSig : null;
    if (c.phase === 0) c.sig = c.turn && !c.twoStage ? c.turn : null;
    c.brake = braking;
    const bl = (simTime + (c.id % 7) * 0.11) % 0.8 < 0.4;
    c.sigL = bl && (sig === 'L' || !!c.crash);
    c.sigR = bl && (sig === 'R' || !!c.crash);

    if (hold && c.phase === 0 && (c.jamT = (c.jamT || 0) + dt) > (c.twoStage ? 6 : 12)) {
      let rerouteNow = !c.twoStage || c.heldT > 20;
      if (!rerouteNow) {
        const near = carsNear(c.x, c.z, 18);
        for (let ni = 0; ni < near.length; ni++) { const o = near[ni]; if (o.active && o.lead === c && !o.twoStage) { rerouteNow = true; break; } }
      }
      if (rerouteNow) { c.jamT = 0; reroute(c); } else c.jamT -= 1;
    }
    const heldT = c.heldT = hold ? (c.heldT || 0) + dt : 0;
    if (heldT > 45 && heldT - dt <= 45) STATS.deadHolds++;
    c.waiting = mustStop || (hold && heldT <= 45) || waitGate || yielding || c.react > 0 || !!c.lwHold && !(c.leftGap && lightFor(c.lwH) === 'r');

    let ringWait = null;
    if (yielding) { c.backT = 0; if (retreat) want = -0.8; }
    else if (c.backT > 0) { c.backT -= dt; want = -1.2; }
    else if (c.lead && c.lead.blockBy === c && c.lead.blockT > 4 && !cannotBack(c)) { c.backT = 2.2; c.blockT = 0; c.giveTo = c.lead; c.giveT = 6; }
    else if (c.blockT > (c.blockBy?.parked ? 2 : 4) && c.blockBy && (c.blockBy.parked || noseOut(c) || (c.phase === 1 && c.blockT > 5 && !cannotBack(c)) || (c.blockBy.blockBy === c ? backsOff(c, c.blockBy) : waitRing(c)))) {
      c.backT = c.blockBy.parked ? 1.2 : 2.2; c.blockT = 0; if (!c.backAt) c.backAt = { x: c.x, z: c.z, n: 0 }; c.backAt.n++;
      if (!c.blockBy.parked) { c.giveTo = c.blockBy; c.giveT = 6; }
    } else if (!(c.giveT > 0) && (ringWait = leadRing(c))) {
      c.backT = 2.2; c.giveTo = ringWait; c.giveT = 6;
    } else if (c.giveT > 0) {
      const o = c.giveTo, gx = o.x - c.x, gz = o.z - c.z;
      c.giveT -= dt;
      if (!o.active || gx * gx + gz * gz > 100 || gx * o.fx + gz * o.fz > o.len + c.len / 2) c.giveT = 0;
      else { want = Math.min(want, 0); c.waiting = true; }
    }
    c.v += clamp(want - c.v, -9 * grip * dt, c.acc * dt);
    const ox = c.x, oz = c.z, oh = c.h;
    const previous = Math.abs(c.v) > 1e-5 ? copyBody(prevBody, carBody(c)) : null;
    if (c.v > 0) {
      const limit = c.v * dt / (c.phase === 2 ? 0.62 : c.kind === 'scooter' ? 1.6 : 3.5);
      if (c.phase === 1) c.h += pathTurn(c, ax - c.x, az - c.z, c.v * dt, c.turnDistance);
      else {
        const ddx = ax - c.x, ddz = az - c.z;
        const error = angDiff(Math.atan2(ddx, ddz), c.h);
        const response = c.phase === 2 ? 1 : Math.min(1, c.v * dt / Math.max(0.1, Math.sqrt(ddx * ddx + ddz * ddz) * 0.32));
        const laneGain = c.phase === 0 && c.lcT > 2.25 ? (2.5 - c.lcT) / 0.25 : 1;
        c.h += clamp(error * response * laneGain, -limit, limit);
      }
    }
    const nextFx = c.v ? Math.sin(c.h) : fx, nextFz = c.v ? Math.cos(c.h) : fz;
    c.x += nextFx * c.v * dt; c.z += nextFz * c.v * dt;
    let blk = null, reusedWarp = false;
    if (previous) {
      const margin = busPass === null ? 0.05 : 0.015;
      if (gapAt(c, c.x, c.z, c.h, previous, margin) < margin) {
        const who = blocker, wp = blockPed, reversing = c.v < 0;
        c.x = ox; c.z = oz; c.h = oh; c.v = 0; blk = who || true;
        if (reversing && c.backT > 0) { c.backT = c.giveT = 0; c.noBackAt = simTime; }
        if (busPass !== null && !who && !wp) {
          const off = c.lat, shift = clamp(busPass - off, -0.65 * dt, 0.65 * dt);
          const x = ox + shift * -cdTz, z = oz + shift * cdTx;
          if (Math.abs(shift) > 1e-5 && gapAt(c, x, z, oh, previous, margin) === Infinity) { c.x = x; c.z = z; blk = null; reusedWarp = true; }
        }
        if (wp && !c.crash) { c.crash = true; c.okT = 0; STATS.crashes++; }
        if (!who && !wp && !reversing && Math.hypot(c.x - bg.x, c.z - bg.z) > 16) {
          c.obsBlockT = (c.obsBlockT || 0) + dt;
          if (c.obsBlockT > 2 && !cannotBack(c)) { c.backT = 1.2; c.obsBlockT = 0; if (!c.backAt) c.backAt = { x: c.x, z: c.z, n: 0 }; c.backAt.n++; }
        }
      } else reusedWarp = true;
    }
    if (blk && blk !== true && !(c.backT > 0)) { c.blockT = (c.blockT || 0) + dt; c.blockBy = blk; STATS.blocks++; }
    else if (c.v > 0.5) { c.blockT = 0; c.obsBlockT = 0; c.blockBy = null; if (c.crash && (c.okT = (c.okT || 0) + dt) > 1) c.crash = c.okT = 0; }
    const jamT = c.phase === 1 && c.blockBy?.hf === c.hf ? 10 : 3;
    if (c.blockT > jamT && !c.crash && !c.blockBy.parked && Math.cos(c.h - c.blockBy.h) < 0.85) { c.crash = true; c.okT = 0; STATS.crashes++; }
    c.rev = c.v < -0.01;
    if (c.phase === 1 && c.v > 0) c.turnDistance = (c.turnDistance ?? 0) + c.v * dt;
    if (c.v && reusedWarp && WHEEL_RADIUS[c.kind]) {
      const distance = Math.hypot(nextBody.x - c.wx, nextBody.z - c.wz);
      c.roll = ((c.roll ?? 0) + Math.sign(c.v) * distance / WHEEL_RADIUS[c.kind]) % TAU;
    }
    if (arrived) {
      if (c.phase === 1) { c.pk = -1; track(c); targetExit(c); }
      else if (c.phase === 2) { c.phase = 3; c.v = 0; }
      else if (!mustStop && !c.go && c.s < c.ts0 - 2.5) {
        if (!c.sigHold) { c.go = true; c.hold = false; const p = c.hf.P(c.ts0 + 3, c.off, tmpP); c.tx = p.x; c.tz = p.z; }
      } else if (!mustStop) {
        if (!c.hold || c.v >= 0.2 || (c.proceedT -= dt) <= 0) { c.hold = !proceed(c); c.proceedT = c.hold ? 0.1 : 0; }
      }
    } else { c.hold = false; c.proceedT = 0; }
    moveIndex(c);
    if (oh !== c.h) { c.fx = nextFx; c.fz = nextFz; }
    if (ox !== c.x || oz !== c.z || oh !== c.h) {
      if (reusedWarp) syncWorld(c, nextBody.x, nextBody.z, lastGapWry, nextBody.fx, nextBody.fz);
      else syncWorld(c);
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
      replacement.active = Math.hypot(replacement.x - bg.x, replacement.z - bg.z) < range;
      if (replacement.active) act.push(replacement);
      retryTime = 0.1;
    } else { pendingCars.push(kind); STATS.failures++; retryTime = 0.5; }
  }
}

// ── 行人模擬 ──
const PED_D = 0.5;
function placePed(p) { p.x = p.cx + p.ux * p.off + p.px * p.s; p.z = p.cz + p.uz * p.off + p.pz * p.s; }
function syncPedWorld(p) {
  p.wy = curbHeight(p, p.s);
  warp(p.x, p.z, tmp);
  p.wx = tmp.x; p.wz = tmp.z;
  const ry = warpH(p.x, p.z, Math.atan2(p.px * p.dir, p.pz * p.dir));
  p.cs = Math.cos(ry); p.sn = Math.sin(ry);
  p.sw = p.walking ? 0.65 * Math.sin(p.ph) : 0;
}
function setPedWalking(p, on) {
  if (on) { if (p._wk === undefined || p._wk < 0) p._wk = walkPedGrid16.add(p); }
  else if (p._wk >= 0) { walkPedGrid16.remove(p, p._wk); p._wk = -1; }
}
function movePedIndex(p, x, z) {
  const old = p._pk ?? pedGrid16.keyOf(x, z), key = pedGrid16.keyOf(p.x, p.z);
  if (old !== key) {
    pedGrid16.remove(p, old); p._pk = pedGrid16.add(p, key);
    if (p._wk >= 0) { walkPedGrid16.remove(p, p._wk); p._wk = walkPedGrid16.add(p, key); }
  }
}
function pedBlocked(p, ns) {
  const nx = p.cx + p.ux * p.off + p.px * ns, nz = p.cz + p.uz * p.off + p.pz * ns, grp = p.grp;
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
function stepBlocked(p, ns, off) {
  const nx = p.cx + p.ux * off + p.px * ns, nz = p.cz + p.uz * off + p.pz * ns;
  const heading = Math.atan2(p.px * p.dir, p.pz * p.dir);
  const A = roadBodyInto(pedBodyA, pedShape(p), nx, nz, heading, curbHeight(p, ns));
  const O = roadBodyInto(pedBodyO, pedShape(p), p.x, p.z, heading, curbHeight(p, p.s));
  if (!schoolMode && Math.abs(bg.x - nx) < 12 && Math.abs(bg.z - nz) < 12) {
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
function updatePeds(stepDt, farDt, first) {
  const maxD2 = (range + 40) * (range + 40), bx = bg.x, bz = bg.z, len = peds.length;
  for (let k = 0; k < len; k++) {
    const p = peds[k];
    if (first) p.nearBus = Math.abs(p.x - bx) < 24 && Math.abs(p.z - bz) < 24;
    const dt = p.nearBus ? stepDt : farDt;
    if (!dt && stepDt) continue;
    const oldX = p.x, oldZ = p.z;
    const dpx = p.x - bx, dpz = p.z - bz;
    if (dt > 0 && !p.yieldedTo && dpx * dpx + dpz * dpz > maxD2) continue;
    const was = p.walking;
    let halt = false;
    const previousBlocker = p.waitingFor;
    p.waitingFor = null;
    if (p.walking) {
      const ns = p.s + p.dir * p.speed * dt;
      const m = 1.2 * dt, side = p.offT - p.off;
      const off = Math.abs(side) <= m ? p.offT : p.off + Math.sign(side) * m;
      if (off !== p.off && !stepBlocked(p, p.s, off)) { p.off = off; placePed(p); }
      if (dt > 0) p.waitingFor = stepBlocked(p, ns, p.off) || null;
      const car = p.waitingFor;
      // 差一步就上人行道，卻被站在路緣等候的人擋住：2 秒後從人縫走過去，一上人行道就停。否則會一直站在車道邊，車也一直讓。
      const crowded = dt > 0 && !p.waitingFor && pedBlocked(p, ns), squeeze = p.crowdT > 2;
      p.crowdT = squeeze || (crowded && p.s * p.dir > p.half - 1.5) ? (p.crowdT || 0) + dt : 0;
      if (p.waitingFor || (crowded && !squeeze)) halt = true; else p.s = ns;
      p.haltT = car?.kind && car === previousBlocker ? (p.haltT || 0) + dt : 0;
      if (p.haltT > 0.5 && car.kind) p.offT = car.fx * p.ux + car.fz * p.uz > 0 ? 1.4 : -1.4;   // 被停下來的車頭擋住：從車頭前面繞過去，車子不必倒退
      if (p.haltT > 4) { p.dir = -p.dir; p.haltT = 0; }
      const arrived = p.s * p.dir >= p.edge;
      if (arrived || ((halt || squeeze) && !car && p.s * p.dir > p.half && offRoad(p.x, p.z) > 0.2)) {
        p.crowdT = 0;
        if (arrived) p.s = p.dir * p.edge;
        p.dir = -p.dir; p.walking = false; p.yieldedTo = false; setPedWalking(p, false); p.wait = rand(4, 25);
      }
    } else {
      p.wait -= dt;
      if (p.wait <= 0 && (p.arm.node.signal ? walkLeftFor(p.arm) > (2 * p.edge) / p.speed + 0.4 && !clearing(p) : gapClear(p))) {
        p.walking = true; setPedWalking(p, true);
      }
    }
    if (!was && !p.walking && dt > 0) continue;
    if (p.walking && !halt) p.ph += dt * p.speed * 4.6;
    placePed(p);
    movePedIndex(p, oldX, oldZ);
    syncPedWorld(p);
  }
}

let carsRosterDirty = true;
function packSnapshot(buf) {
  const v = viewSnapshot(buf);
  const nTotal = Math.min(cars.length, MAX_CARS), nPeds = Math.min(peds.length, MAX_PEDS);
  const isFull = carsRosterDirty;
  carsRosterDirty = false;
  const h = v.hdr;
  h[1] = nPeds; h[2] = (simTime % 0.9 < 0.45) ? 1 : 0;
  h[3] = STATS.blocks; h[4] = STATS.crashes; h[5] = STATS.removed; h[6] = STATS.retries;
  h[7] = STATS.failures; h[8] = pendingCars.length; h[9] = STATS.windowHolds; h[10] = STATS.deadHolds;
  h[11] = ++stepSeq;
  h[12] = isFull ? 1 : 0;
  const ca = v.cars, cm = v.carMeta;
  let out = 0;
  for (let i = 0; i < nTotal; i++) {
    const c = cars[i];
    const full = c.active || c._syncLeft > 0;
    if (!isFull && !full && !c._wasActive) continue;
    c._wasActive = c.active;
    const o = out * CAR_FLOATS, m = out * CAR_META_STRIDE;
    out++;
    const kId = KIND_TO_ID[c.kind] ?? 0;
    ca[o] = c.id;
    if (!full) {
      // 未啟用且主執行緒已有初始座標的休眠車：僅寫入 id 與精簡 flags（bit 13 = sparse），大幅縮減雙核心記憶體搬運
      cm[m] = (c.parked ? 2 : 0) | ((kId & 7) << 10) | 8192;
      continue;
    }
    if (c._syncLeft > 0) c._syncLeft--;
    ca[o + 1] = c.x; ca[o + 2] = c.z; ca[o + 3] = c.h; ca[o + 4] = c.v;
    ca[o + 5] = c.wx; ca[o + 6] = c.wz; ca[o + 7] = c.wry;
    ca[o + 8] = c.elevation; ca[o + 9] = c.pitch; ca[o + 10] = c.bank; ca[o + 11] = c.roll;
    const flags = (c.active ? 1 : 0) | (c.parked ? 2 : 0) | (c.brake ? 4 : 0) | (c.sigL ? 8 : 0) |
      (c.sigR ? 16 : 0) | (c.rev ? 32 : 0) | (c.lwHold ? 64 : 0) | (c.crash ? 128 : 0) |
      (((c.phase ?? 0) & 3) << 8) | ((kId & 7) << 10);
    cm[m] = flags;
    cm[m + 1] = c.hf ? c.hf.id : -1;
    cm[m + 2] = c.hin ? c.hin.id : -1;
    cm[m + 3] = c.node ? c.node.id : -1;
    cm[m + 4] = c.lwH ? c.lwH.id : -1;
    cm[m + 5] = c.lane ?? 0;
    cm[m + 6] = Math.max(-32767, Math.min(32767, Math.round((c.s ?? 0) * 10)));
    cm[m + 7] = Math.max(-32767, Math.min(32767, Math.round((c.lat ?? 0) * 100)));
  }
  h[0] = out;
  const pa = v.peds, pf = v.pedFlags;
  for (let i = 0; i < nPeds; i++) {
    const p = peds[i], o = i * PED_FLOATS, f = i * PED_FLAG_STRIDE;
    pa[o] = p.x; pa[o + 1] = p.z; pa[o + 2] = p.wx; pa[o + 3] = p.wy;
    pa[o + 4] = p.wz; pa[o + 5] = p.cs; pa[o + 6] = p.sn; pa[o + 7] = p.sw;
    pf[f] = (p.walking ? 1 : 0) | (p.dir > 0 ? 2 : 0) | (p.yieldedTo ? 4 : 0);
  }
}

function applyBusPacket(b) {
  bus.x = b[0]; bus.z = b[1]; bus.h = b[2]; bus.v = b[3]; bus.y = b[4]; bus.pitch = b[5];
  bg.x = b[6]; bg.z = b[7]; bg.fx = b[8]; bg.fz = b[9];
  bus.signal = b[10] === 1 ? 'L' : b[10] === 2 ? 'R' : null;
  simTime = b[11];
  dims.zr = b[14]; dims.zf = b[15]; dims.mid = (dims.zr + dims.zf) * 0.5;
}

self.onmessage = ({ data }) => {
  if (data.type === 'world') {
    obstacles.length = 0; poleGrid16.clear();
    const wTmp = { x: 0, z: 0 };
    for (const o of data.obstacles) {
      let wx = o.wx, wz = o.wz;
      if (wx == null || wz == null) { warp(o.x, o.z, wTmp); wx = wTmp.x; wz = wTmp.z; }
      const obs = { x: o.x, z: o.z, wx, wz, r: o.r, collision: o.collision ?? null };
      obstacles.push(obs); poleGrid16.add(obs);
    }
    postMessage({ type: 'ready' });
    return;
  }
  if (data.type === 'level') {
    schoolMode = !!data.school;
    range = data.range ?? 220;
    grip = data.grip ?? 1;
    // 待轉格掛在路網上，不隨車輛清空。沒放掉的格子會一直算有車，換幾次關卡後待轉機車全被擋在停止線，後面的車跟著停住
    for (const h of HALVES) for (const s of h.turnBox?.slots ?? []) s.occ = null;
    cars.length = 0; parkedByHalf.clear(); act.length = 0; pendingCars.length = 0; peds.length = 0;
    carsRosterDirty = true;
    carGrid16.clear(); carGrid32.clear(); pedGrid16.clear(); walkPedGrid16.clear();
    actT = unjamT = retryTime = retryMisses = 0;
    STATS.blocks = STATS.crashes = STATS.removed = STATS.retries = STATS.failures = STATS.windowHolds = STATS.deadHolds = 0;
    if (data.bus) applyBusPacket(data.bus);
    let maxId = 10000;
    for (const s of data.cars) {
      if (s.id > maxId) maxId = s.id;
      const hf = s.hfId >= 0 ? halfById.get(s.hfId) : null;
      const next = s.nextId >= 0 ? halfById.get(s.nextId) : null;
      const hin = s.hinId >= 0 ? halfById.get(s.hinId) : null;
      const node = s.nodeId >= 0 ? nodeById.get(s.nodeId) : null;
      const lwH = s.lwHId >= 0 ? halfById.get(s.lwHId) : null;
      const c = makeCar({
        id: s.id, kind: s.kind, w: s.w, len: s.len, acc: s.acc, vmax: s.vmax,
        parked: s.parked, active: s.active, x: s.x, z: s.z, h: s.h, v: s.v,
        fx: Math.sin(s.h), fz: Math.cos(s.h),
        phase: s.phase, hf, next, hin, node, lwH, lwHold: s.lwHold, leftGap: s.leftGap,
        turn: s.turn, twoStage: s.twoStage, s: s.s, lat: s.lat, off: s.off, lane: s.lane, wantLane: s.wantLane,
        tx: s.tx, tz: s.tz, ts: s.ts, ts0: s.ts0, changeAt: s.changeAt, path: s.path, pi: s.pi,
        go: s.go, pref: s.pref, inner: s.inner ?? 0, turnDistance: s.turnDistance ?? 0, roll: s.roll, wx: s.wx, wz: s.wz, wry: s.wry,
        wcs: Math.cos(s.wry), wsn: Math.sin(s.wry), elevation: s.elevation, pitch: s.pitch, bank: s.bank,
        hillS: s.hillS, mergeOffset: s.mergeOffset,
      });
      if ((c.phase === 2 || c.phase === 3) && hf?.turnBox) {   // 正在待轉的機車照位置（還在開進格子的照終點）認回自己的格子
        let best = null, bd = 1;
        for (const q of boxSlots(hf.turnBox)) { const d = Math.hypot(q.x - c.tx, q.z - c.tz); if (!q.occ && d < bd) { bd = d; best = q; } }
        if (best) { best.occ = c; c.slot = best; }
      }
      if (c.kind !== 'bus') syncWorld(c);
      cars.push(c);
      c._k16 = carGrid16.add(c); c._k32 = carGrid32.add(c);
      if (c.parked && hf) {
        let list = parkedByHalf.get(hf);
        if (!list) parkedByHalf.set(hf, list = []);
        list.push(c);
      }
    }
    carId = maxId + 1;
    const groups = new Map();
    for (const s of data.peds) {
      const arm = armByKey.get(s.armKey);
      if (!arm) continue;
      let grp = groups.get(arm);
      if (!grp) groups.set(arm, grp = []);
      const p = {
        arm, node: s.node, half: s.half, edge: s.edge, rightCurb: s.rightCurb, leftCurb: s.leftCurb,
        cx: s.cx, cz: s.cz, px: s.px, pz: s.pz, ux: s.ux, uz: s.uz, off: s.off, offT: s.offT, grp,
        s: s.s, dir: s.dir, walking: s.walking, yieldedTo: s.yieldedTo, wait: s.wait, speed: s.speed,
        x: s.x, z: s.z, wx: s.wx, wy: s.wy, wz: s.wz, cs: s.cs, sn: s.sn, sw: s.sw, ph: s.ph, umbrella: s.umbrella,
        waitingFor: null, haltT: 0, nearBus: false, _pk: 0, _wk: -1,
      };
      peds.push(p); grp.push(p);
      p._pk = pedGrid16.add(p);
      if (p.walking) p._wk = walkPedGrid16.add(p);
    }
    refreshActive();
    postMessage({ type: 'synced', epoch: data.epoch });
    return;
  }
  if (data.type === 'diag') {
    postMessage({ type: 'diag', cars, act, carGrid16, carGrid32, pedGrid16, walkPedGrid16, peds, STATS, simTime, bus, bg, pendingCars, lightFor });
    return;
  }
  if (data.type === 'step') {
    const b = data.bus, steps = Math.max(0, b[12] | 0);
    if (data.stopIds?.length) {
      for (const sid of data.stopIds) for (let i = 0; i < cars.length; i++) if (cars[i].id === sid && !cars[i].parked) { cars[i].v = 0; break; }
    }
    applyBusPacket(b);
    if (!schoolMode && steps > 0) {
      // 固定 60 Hz 步進：與主執行緒批次規則一致（近車每步、遠車每批最多 3 步）
      const startTime = simTime - steps * SIM_STEP;
      for (let i = 0; i < steps;) {
        const batch = Math.min(3, steps - i);
        for (let j = 1; j <= batch; j++) {
          simTime = startTime + (i + 1) * SIM_STEP;
          const farDt = j === batch ? j * SIM_STEP : 0;
          updateCars(SIM_STEP, farDt, j === 1);
          updatePeds(SIM_STEP, farDt, j === 1);
          i++;
        }
      }
    }
    const buf = data.buf;
    packSnapshot(buf);
    postMessage({ type: 'snap', epoch: data.epoch, buf }, [buf]);
  }
};