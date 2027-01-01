// 無頭長時間模擬壓力測試（Node 直接驅動真實 js/sim-worker.js，支援 30 分鐘 / 108,000 步長測與 5 大即時斷言）
import { NODES, HALVES, hillRoad, EXT_LANE, curbLat, phaseState, protectedLeft } from '../js/roadnet.js';
import { hillSeeds, hillPose, hillTrack } from '../js/hill-traffic.js';
import { pedLanes } from '../js/ped-lanes.js';
import { EDGE, XWALK, DEPOT, warp, warpH, rand, pick } from '../js/config.js';
import { SNAP_BYTES, BUS_FLOATS } from '../js/sim-layout.js';

let lastMsg = null;
globalThis.self = globalThis;
globalThis.postMessage = (m) => { lastMsg = m; };
await import('../js/sim-worker.js');

const KINDS = {
  car: { w: 1.9, len: 4.3, vmax: [9, 13], acc: 2.2 },
  taxi: { w: 1.9, len: 4.4, vmax: [10, 14], acc: 2.6 },
  truck: { w: 2.0, len: 5.2, vmax: [8, 10.5], acc: 1.6 },
  scooter: { w: 0.7, len: 1.9, vmax: [10, 15], acc: 3.6 },
};
const SCOOTER_PREF = ['edge', 'edge', 'edge', 'split', 'split', 'mid'];
const ARMS = NODES.filter((n) => n.xwalk).flatMap((n) => n.arms);
const depotHalf = HALVES.find((h) => h.edge.code === 'H1' && h.dir > 0 && h.from.x < 1);

function laneOff(kind, pref, h, lane) {
  const road = h.type;
  if (kind !== 'scooter') return lane === -1 ? (h.ext?.off ?? EXT_LANE.off) : road.lanes[Math.max(0, Math.min(lane, road.n - 1))];
  if (pref === 'split' && road.n > 1) return road.bounds[road.n - 1] + 0.6;
  if (pref === 'mid') return road.lanes[road.n - 1];
  return road.half - EDGE - 0.75;
}

// 建立與 world.js 一致的路口號誌桿障礙物（含正確 warp 世界座標）
function buildSignalPoles() {
  const obs = [];
  for (const h of HALVES) {
    if (!h.to.signal) continue;
    const sa = h.sOut - (XWALK + 3.2) + h.xs(h.type.half);
    const G = h.P(sa, curbLat(h, sa) + 1.1);
    const w = warp(G.x, G.z);
    obs.push({ x: G.x, z: G.z, wx: w.x, wz: w.z, r: 0.17, collision: null });
  }
  return obs;
}

function buildInitialWorld(cfg) {
  const cars = [];
  let id = 1;
  const straight = HALVES.filter((h) => h.type.n >= 2 && h.edge.line.pts.length === 2 && h.len > 60);
  for (let i = 0; i < cfg.parked; i++) {
    const h = pick(straight), kind = pick(['car', 'car', 'taxi', 'truck']), K = KINDS[kind];
    const s = rand(h.sIn + 18, h.stopS(false) - 18), off = h.type.half - EDGE - K.w / 2 - 0.05;
    const p = h.P(s, off), hd = Math.atan2(p.tx, p.tz);
    if (h === depotHalf && p.x > DEPOT.box.left - 8 && p.x < DEPOT.box.right + 8) continue;
    if (cars.some((o) => Math.hypot(o.x - p.x, o.z - p.z) < 12)) continue;
    cars.push({
      id: id++, kind, w: K.w, len: K.len, acc: K.acc, vmax: 0, parked: true, active: false,
      x: p.x, z: p.z, h: hd, v: 0, phase: 0, hfId: h.id, nextId: -1, hinId: -1, nodeId: -1, lwHId: -1,
      lwHold: false, leftGap: 0, turn: null, twoStage: false, s, lat: off, off, lane: h.type.n - 1, wantLane: h.type.n - 1,
      tx: p.x, tz: p.z, ts: s, ts0: s, changeAt: 40, path: null, pi: 0, go: false, pref: 'edge', roll: 0,
      wx: 0, wz: 0, wry: 0, elevation: 0, pitch: 0, bank: 0,
    });
  }
  for (let hi = 0; hi < hillSeeds.length; hi++) {
    const s = hillSeeds[hi], kind = ['car', 'scooter', 'taxi', 'car', 'scooter'][hi % 5];
    const p = hillPose(s), K = KINDS[kind];
    const c = {
      id: id++, kind, w: K.w, len: K.len, acc: K.acc, vmax: rand(K.vmax[0], K.vmax[1]), parked: false, active: false,
      x: p.x, z: p.z, h: p.h, v: rand(4, 7), phase: 0, hfId: hillRoad.halves[0].id, nextId: -1, hinId: -1, nodeId: -1, lwHId: -1,
      lwHold: false, leftGap: 0, turn: null, twoStage: false, s: 0, lat: 0, off: 0, lane: 0, wantLane: 0,
      tx: 0, tz: 0, ts: 0, ts0: 0, changeAt: 40, path: null, pi: 0, go: false, pref: pick(SCOOTER_PREF), roll: 0,
      wx: 0, wz: 0, wry: 0, elevation: 0, pitch: 0, bank: 0, hillS: s, mergeOffset: 0,
    };
    hillTrack(c);
    c.hfId = c.hf ? c.hf.id : hillRoad.halves[0].id;
    delete c.hf;
    cars.push(c);
  }
  const halfCum = []; let tot = 0; for (const h of HALVES) { tot += h.len; halfCum.push(tot); }
  const randHalf = () => { const r = Math.random() * tot; return HALVES[halfCum.findIndex((v) => v >= r)] ?? HALVES[0]; };
  const spawnOne = (kind) => {
    const K = KINDS[kind];
    for (let tries = 0; tries < 60; tries++) {
      const h = randHalf(), lane = Math.floor(rand(0, h.type.n)), pref = pick(SCOOTER_PREF);
      const off = laneOff(kind, pref, h, lane), start = h.sIn + 12, end = h.stopS(false) - 8;
      if (end <= start) continue;
      const s = rand(start, end), p = h.P(s, off);
      if (h === depotHalf && p.x + K.len / 2 > DEPOT.box.left && p.x - K.len / 2 < DEPOT.box.right) continue;
      if (cars.some((o) => Math.hypot(o.x - p.x, o.z - p.z) < 10)) continue;
      const hd = Math.atan2(p.tx, p.tz);
      const ex = pick(h.exits), ts = Math.max(s, h.stopS(kind === 'scooter', lane) - 0.6 - K.len / 2);
      const ts0 = Math.max(ts, h.stopBase(kind === 'scooter', lane) - 0.6 - K.len / 2);
      const tp = h.P(ts, off);
      cars.push({
        id: id++, kind, w: K.w, len: K.len, acc: K.acc * rand(0.85, 1.15), vmax: rand(K.vmax[0], K.vmax[1]),
        parked: false, active: false, x: p.x, z: p.z, h: hd, v: rand(4, 9), phase: 0,
        hfId: h.id, nextId: ex.half.id, hinId: -1, nodeId: -1, lwHId: -1, lwHold: false, leftGap: 0,
        turn: ex.turn === 'S' ? null : ex.turn, twoStage: ex.turn === 'L' && kind === 'scooter' && !!h.turnBox,
        s, lat: off, off, lane, wantLane: lane, tx: tp.x, tz: tp.z, ts, ts0, changeAt: rand(32, 58),
        path: null, pi: 0, go: false, pref, roll: 0, wx: 0, wz: 0, wry: 0, elevation: 0, pitch: 0, bank: 0,
      });
      return;
    }
  };
  for (let i = 0; i < cfg.cars; i++) spawnOne(pick(['car', 'car', 'car', 'taxi', 'truck']));
  for (let i = 0; i < cfg.scooters; i++) spawnOne('scooter');

  const peds = [];
  for (let i = 0; i < cfg.peds; i++) {
    const arm = pick(ARMS), h = arm.in;
    const sc = h.sOut - XWALK - 1.5 + h.xs(0), C = h.P(sc, 0), u = { x: -C.tx, z: -C.tz }, side = Math.random() < 0.5 ? -1 : 1;
    const R1 = h.P(sc, 1), cross = { x: R1.x - C.x + C.tx * h.xk, z: R1.z - C.z + C.tz * h.xk };
    const umbrella = GRIP < 1 && i % 3 !== 2, lanes = pedLanes(h, sc, C, u, cross, umbrella, () => [], () => false);   // Node 沒有場景，柱子與建築由 tests/peds.js 檢查
    if (!lanes.length) continue;
    const { off, right: ra, left: rb, edgeR, edgeL } = pick(lanes), half = Math.min(ra, rb), edge = Math.max(edgeR, edgeL);
    const s = side * (side > 0 ? edgeR : edgeL), x = C.x + u.x * off + cross.x * s, z = C.z + u.z * off + cross.z * s;
    const w = warp(x, z), ry = warpH(x, z, Math.atan2(cross.x * -side, cross.z * -side));
    peds.push({
      armKey: arm.node.id * 16 + arm.node.arms.indexOf(arm), node: arm.node.id, half, edge, edgeR, edgeL, home: off, umbrella, rightCurb: ra, leftCurb: rb,
      cx: C.x, cz: C.z, px: cross.x, pz: cross.z, ux: u.x, uz: u.z, off, offT: off,
      s, dir: -side, walking: false, yieldedTo: false, wait: rand(0, 15), speed: rand(1.6, 1.9),
      x, z, wx: w.x, wy: 0.2, wz: w.z, cs: Math.cos(ry), sn: Math.sin(ry), sw: 0, ph: 0,
    });
  }
  return { cars, peds };
}

function getDiag() {
  lastMsg = null;
  self.onmessage({ data: { type: 'diag' } });
  return lastMsg;
}

// 判斷車輛是否屬於「合法停等」（紅燈、路口禮讓、待轉格、待轉區、讓行人、公車阻擋、或排隊在合法停等車後方）
function isLegitimatelyWaiting(c, state, depth = 0) {
  if (depth > 24 || !c) return false;
  if (c.parked || c.phase === 3) return true;
  if (Math.hypot(c.x - state.bg.x, c.z - state.bg.z) < 16) return true;
  // 正在總站黃網線淨空等待或禮讓
  if (c.waiting && c.heldT <= 45) {
    // 路口停止線前等待（號誌紅黃燈、保護左轉、無號誌路口禮讓、圓環禮讓、出口壅塞不進路口）
    if (c.phase === 0 && c.hf) {
      const dTarget = Math.hypot(c.tx - c.x, c.tz - c.z);
      if (dTarget < 12) return true;
      if (c.hf.signal) {
        const st = phaseState(c.hf.to.cls, c.hf.armIn.group, state.simTime, c.turn === 'L' && !c.twoStage && protectedLeft(c.hf));
        if (st !== 'g' && c.ts - c.s < 16) return true;
      }
    }
    // 路口內待轉區／左轉空檔等待
    if (c.phase === 1 && c.lwHold && c.lwH) return true;
    // 讓車後短暫禮讓
    if (c.giveT > 0 || c.react > 0) return true;
    // 禮讓過馬路行人
    for (let i = 0; i < state.peds.length; i++) {
      const p = state.peds[i];
      if (p.walking && Math.hypot(p.x - c.x, p.z - c.z) < 14) return true;
    }
    // 總站門口黃網線前淨空等待
    if (c.hf === depotHalf && c.x > DEPOT.box.left - 25 && c.x < DEPOT.box.left + 2) return true;
  }
  // 緊跟在正常行駛或合法停等車後方形成排隊（含變道或微偏時由 blockBy 擋住、且前車正合法停等）
  if (c.lead && c.lead !== c && c.lead.active) {
    const d = Math.hypot(c.lead.x - c.x, c.lead.z - c.z);
    if (d < (c.len + c.lead.len) * 0.5 + 10) {
      if (c.lead.v > 0.3) return true;
      if (isLegitimatelyWaiting(c.lead, state, depth + 1)) return true;
    }
  }
  if (c.blockBy && c.blockBy !== true && c.blockBy !== c && c.blockBy.active && !c.blockBy.parked) {
    const d = Math.hypot(c.blockBy.x - c.x, c.blockBy.z - c.z);
    if (d < (c.len + c.blockBy.len) * 0.5 + 5 && isLegitimatelyWaiting(c.blockBy, state, depth + 1)) return true;
  }
  return false;
}

function checkGridIntegrity(state) {
  let ghosts = 0, missing = 0;
  const carSet = new Set(state.cars);
  for (const g of [state.carGrid16, state.carGrid32]) {
    const seen = new Map();
    for (let k = 0; k < g.cells.length; k++) {
      const b = g.cells[k];
      if (!b || !b.length) continue;
      for (let i = 0; i < b.length; i++) {
        const c = b[i];
        if (!carSet.has(c)) { ghosts++; continue; }
        if (g.keyOf(c.x, c.z) !== k) ghosts++;
        seen.set(c, (seen.get(c) ?? 0) + 1);
      }
    }
    for (let i = 0; i < state.cars.length; i++) {
      if (seen.get(state.cars[i]) !== 1) missing++;
    }
  }
  return { ghosts, missing };
}

function runSoak(label, cfg, minutes) {
  const totalSteps = Math.round(minutes * 60 * 60);
  const { cars, peds } = buildInitialWorld(cfg);
  const obstacles = buildSignalPoles();
  // 將觀察公車置於全城 16 個街廓內側空地（不擋路），每 20 秒輪換涵蓋全城休眠／啟用切換並保持穩定活躍車流
  const spots = [
    [150, 150], [250, 150], [350, 150], [450, 150],
    [450, 250], [350, 250], [250, 250], [150, 250],
    [150, 350], [250, 350], [350, 350], [450, 350],
    [450, 450], [350, 450], [250, 450], [150, 450],
  ];
  const bus16 = new Float32Array(BUS_FLOATS);
  bus16[0] = spots[0][0]; bus16[1] = spots[0][1]; bus16[6] = spots[0][0]; bus16[7] = spots[0][1]; bus16[8] = 0; bus16[9] = 1; bus16[14] = -3; bus16[15] = 9;
  self.onmessage({ data: { type: 'world', obstacles } });
  self.onmessage({ data: { type: 'level', epoch: 1, school: false, range: cfg.range, cars, peds, bus: bus16, grip: GRIP } });

  const buf = new ArrayBuffer(SNAP_BYTES);
  const stillSec = new Map();
  const prevPos = new Map();
  const stuckSamples = [];
  const stuckIds = new Set();
  let nanCount = 0, oobCount = 0, teleportCount = 0;
  let gridGhosts = 0, gridMissing = 0;
  let heapAt5m = null, heapAtEnd = null;
  const minuteLog = [];

  const t0 = performance.now();
  const batchSteps = 6; // 每 0.1 s 檢查一次（單步 1/60 s 固定步長）
  for (let step = 0; step < totalSteps; step += batchSteps) {
    const wp = spots[Math.floor(step / (20 * 60)) % spots.length];
    const simTime = (step + batchSteps) / 60;
    bus16[0] = wp[0]; bus16[1] = wp[1]; bus16[6] = wp[0]; bus16[7] = wp[1];
    bus16[11] = simTime; bus16[12] = batchSteps;
    self.onmessage({ data: { type: 'step', epoch: 1, bus: bus16, stopIds: null, buf } });
    const st = getDiag();

    // 每 0.5 s（30 步）檢查卡死、NaN、越界與瞬移
    if ((step + batchSteps) % 30 === 0) {
      const dtCheck = 0.5;
      const alive = new Set();
      for (let i = 0; i < st.cars.length; i++) {
        const c = st.cars[i];
        alive.add(c.id);
        if (!Number.isFinite(c.x) || !Number.isFinite(c.z) || !Number.isFinite(c.h) || !Number.isFinite(c.v)) nanCount++;
        if (c.x < -200 || c.x > 1100 || c.z < -200 || c.z > 900) oobCount++;
        const prev = prevPos.get(c.id);
        if (prev && c.active) {
          // 0.5 s 內最高車速 15 m/s -> 7.5 m；換算單步 5 m 以上視為異常瞬移（0.5 s 門檻 12 m）
          if (Math.hypot(c.x - prev[0], c.z - prev[1]) > 12) teleportCount++;
        }
        prevPos.set(c.id, [c.x, c.z]);
        if (!c.active || c.parked) { stillSec.delete(c.id); continue; }
        if (Math.abs(c.v) < 0.2 && !isLegitimatelyWaiting(c, st)) {
          const acc = (stillSec.get(c.id) ?? 0) + dtCheck;
          stillSec.set(c.id, acc);
          if (acc > 8 && !stuckIds.has(c.id)) {
            stuckIds.add(c.id);
            const near = [];
            for (let j = 0; j < st.act.length; j++) {
              const o = st.act[j];
              if (o === c) continue;
              const d = Math.hypot(o.x - c.x, o.z - c.z);
              if (d < 15) near.push({ id: o.id, kind: o.kind, parked: o.parked, phase: o.phase, v: +o.v.toFixed(2), d: +d.toFixed(2) });
            }
            stuckSamples.push({
              atSec: +simTime.toFixed(1), id: c.id, kind: c.kind, phase: c.phase, v: +c.v.toFixed(2),
              hold: c.hold, sigHold: c.sigHold, lwHold: c.lwHold, waiting: c.waiting,
              leadId: c.lead?.id ?? null, leadDist: c.lead ? +Math.hypot(c.lead.x - c.x, c.lead.z - c.z).toFixed(2) : null,
              blockBy: c.blockBy === true ? 'BUS/OBS' : (c.blockBy?.id ?? null), blockT: +c.blockT.toFixed(1),
              jamT: +c.jamT.toFixed(1), stuckT: +c.stuckT.toFixed(1), heldT: +c.heldT.toFixed(1),
              crash: c.crash, pos: [+c.x.toFixed(1), +c.z.toFixed(1)], gridCell: [c._k16, c._k32],
              near15m: near.slice(0, 6),
            });
          }
        } else {
          stillSec.set(c.id, 0);
        }
      }
      for (const k of stillSec.keys()) if (!alive.has(k)) { stillSec.delete(k); prevPos.delete(k); }
      for (let i = 0; i < st.peds.length; i++) {
        const p = st.peds[i];
        if (!Number.isFinite(p.x) || !Number.isFinite(p.z) || !Number.isFinite(p.wy)) nanCount++;
      }
    }

    // 每 600 步（10 秒）全量掃描 carGrid16 / carGrid32 一致性
    if ((step + batchSteps) % 600 === 0) {
      const g = checkGridIntegrity(st);
      gridGhosts += g.ghosts;
      gridMissing += g.missing;
    }

    // 每 60 秒記錄一次全城平均車速、jamT 數、unjam 脫困數與記憶體
    if ((step + batchSteps) % 3600 === 0) {
      const min = (step + batchSteps) / 3600;
      let vSum = 0, vCnt = 0, jamCnt = 0;
      for (let i = 0; i < st.act.length; i++) {
        const c = st.act[i];
        if (c.parked) continue;
        vSum += Math.max(0, c.v); vCnt++;
        if (c.jamT > 0) jamCnt++;
      }
      const heapMiB = +(process.memoryUsage().heapUsed / 1048576).toFixed(2);
      if (min === 5) heapAt5m = heapMiB;
      heapAtEnd = heapMiB;
      minuteLog.push({
        min, active: vCnt, avgV: vCnt ? +(vSum / vCnt).toFixed(2) : 0,
        jamCnt, removed: st.STATS.removed, blocks: st.STATS.blocks,
        crashes: st.STATS.crashes, deadHolds: st.STATS.deadHolds, heapMiB,
      });
    }
  }
  const elapsedMs = Math.round(performance.now() - t0);
  return {
    label, minutes, totalSteps, elapsedMs,
    stuckAnomalyCount: stuckSamples.length,
    gridGhosts, gridMissing, nanCount, oobCount, teleportCount,
    heapAt5m, heapAtEnd,
    minuteLog: minuteLog.filter((_, i) => i === 0 || (i + 1) % 5 === 0 || i === minuteLog.length - 1),
    stuckSamples: stuckSamples.slice(0, 10),
  };
}

const minutes = Number(process.argv[2] || 30);
const GRIP = process.argv[3] === 'rain' ? 0.7 : 1;   // 第二個參數寫 rain 就用雨天的抓地力
const l32 = runSoak('L3-2', { cars: 100, scooters: 150, parked: 20, peds: 50, range: 165 }, minutes);
const l33 = runSoak('L3-3', { cars: 200, scooters: 300, parked: 50, peds: 150, range: 120 }, minutes);
console.log(JSON.stringify({ l32, l33 }, null, 2));
if (l32.stuckAnomalyCount || l32.gridGhosts || l32.gridMissing || l32.nanCount || l32.oobCount || l32.teleportCount ||
    l33.stuckAnomalyCount || l33.gridGhosts || l33.gridMissing || l33.nanCount || l33.oobCount || l33.teleportCount) {
  process.exitCode = 1;
}