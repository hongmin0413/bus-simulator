// 待轉區（#11 追蹤項 09、15）：在遊戲分頁執行 (await import('./tests/turn-areas.js?' + Date.now())).all()
// lwaitAll()：汽車左彎待轉區。公車：直行綠燈剛亮時從左轉車道開過來，開進待轉區停在前端停止線前等左轉箭頭再轉（合法，不扣）；
//   反例：不等箭頭直接越過前端（扣闖紅燈）、停在區裡但車尾還在斑馬線上（扣未完整停妥）、區裡已經有兩台車還硬開進去（扣待轉區已滿仍駛入）。
//   NPC：左轉車道排 6 台車，看進區台數不超過容量、箭頭亮之前沒有越過前端、箭頭亮後全部轉走、沒有擦撞
// boxRun(秒數, 種子, 每步幾格)：機車待轉區。尖峰關卡固定種子跑一段時間，每 0.5 秒看所有在待轉區的機車：停好後要面向第二段方向、在格位上、同一格不能兩台；
//   騎進去的路上不可重疊別台機車；記錄每個待轉區同時最多幾台、滿區時有沒有在停止線前等、擦撞次數
// boxForced(台數, 半邊 id, 每步幾格)：同一個待轉區硬塞好幾台機車
// uTurnAll()：大客車路口迴轉的扣分判定
// redAll()：紅燈右轉與闖紅燈分開扣分
// laneLawAll()：大型車占用內側車道、壅塞仍駛入路口、無標線道路速限 30
// wrongAll()：逆向寬限（無分向線、閃避違停車）與迴車圈反向
// leftGap(進口數)：圓形綠燈的左轉車開到路口中間等對向空檔
import { resetTraffic, addTrafficCar, act, buildMesh, stopTargets, carBody, STATS } from '../js/traffic.js';
import { resetPeds } from '../js/peds.js';
import { placeBusAt } from '../js/state.js';
import { HALVES, laneCenter, junctionPath, lwaitPos, protectedLeft, hillRoad } from '../js/roadnet.js';
import { scene, lightFor } from '../js/world.js';
import { dims, angDiff } from '../js/config.js';
import { LOOP } from '../js/hill.js';
import { gap } from '../js/collide.js';
import { resetRules, updateRules } from '../js/rules.js';
import { resetBusContacts } from '../js/bus.js';
import { tick, seeded } from './helpers.js';

const H = () => HALVES.find((h) => h.lwait);
// 把時間調到這個進口直行綠燈剛亮
function toGreen(sim, h, lead = 0) {
  let t = 0;
  for (; t < 200; t += 0.1) { sim.app.time = t; if (lightFor(h) === 'g') { sim.app.time = t - 0.2; if (lightFor(h) !== 'g') break; } }
  sim.app.time = t + lead;
}
// 公車路線：左轉車道（延伸車道）中心線 → 待轉區中心線 → 左轉路徑剩下的部分 → 出口
function route(h) {
  const w = h.lwait, lane = h.ext ? -1 : 0, off = laneCenter(h, lane), pts = [];
  for (let s = Math.max(h.ext ? h.ext.s1 + 2 : h.sIn + 5, h.sOut - 70); s < h.sOut - w.start; s += 2) { const P = h.P(s, off); pts.push([P.x, P.z]); }
  pts.push(...w.pts);
  const full = junctionPath(h, off, h.sOut, w.exit, laneCenter(w.exit, 0), w.exit.sIn + 3);
  const q = {}; for (const p of full) if (lwaitPos(w, p[0], p[1], q).t > w.len + 0.5) pts.push(p);
  for (let s = w.exit.sIn + 4; s < Math.min(w.exit.sOut - 5, w.exit.sIn + 40); s += 2) { const P = w.exit.P(s, laneCenter(w.exit, 0)); pts.push([P.x, P.z]); }
  return pts;
}
// mode：'legal' 停在前端等箭頭；'run' 不停直接轉；'short' 車頭停在區域起點後 8 m（車尾在斑馬線上）
export async function lwaitDrive(mode, { fill = 0 } = {}) {
  const sim = window.__sim, h = H(), w = h.lwait;
  resetTraffic({ cars: 0, scooters: 0, parked: 0, range: 1000 }); resetPeds(0);
  const q = {};
  for (let k = 0; k < fill; k++) {   // 區裡先停 fill 台車（等箭頭）
    const P = w.pts, tFront = w.len - 0.3 - 2.15 - k * 5.8; let acc = 0, at = P[0], dir = [0, 1];
    for (let i = 0; i + 1 < P.length; i++) { const L = Math.hypot(P[i + 1][0] - P[i][0], P[i + 1][1] - P[i][1]); if (acc + L >= tFront) { const f = (tFront - acc) / L; at = [P[i][0] + (P[i + 1][0] - P[i][0]) * f, P[i][1] + (P[i + 1][1] - P[i][1]) * f]; dir = [(P[i + 1][0] - P[i][0]) / L, (P[i + 1][1] - P[i][1]) / L]; break; } acc += L; }
    const path = junctionPath(h, laneCenter(h, h.ext ? -1 : 0), h.sOut, w.exit, laneCenter(w.exit, 0), w.exit.sIn + 3).filter((p) => lwaitPos(w, p[0], p[1], q).t > tFront);
    const c = { id: 92000 + k, kind: 'car', w: 1.9, len: 4.3, acc: 2.2, pref: 'mid', still: 0, react: 0, lcT: 0, x: at[0], z: at[1], h: Math.atan2(dir[0], dir[1]), v: 0, vmax: 12, mesh: buildMesh('car') };
    Object.assign(c, { phase: 1, node: h.to, hin: h, hf: w.exit, path, pi: 0, tx: path.at(-1)[0], tz: path.at(-1)[1], lane: 0, off: laneCenter(w.exit, 0), turn: null, sig: 'L', lwH: h, lwHold: true, active: true, pk: -1, parked: false });
    scene.add(c.mesh); addTrafficCar(c); act.push(c);
  }
  const pts = route(h);
  placeBusAt(pts[0][0], pts[0][1], Math.atan2(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1])); resetBusContacts();
  Object.assign(sim.bus, { v: 0, hand: false, signal: 'L', gear: 'D', doors: false }); sim.eng.on = true;
  toGreen(sim, h, -4);   // 開到停止線時剛好綠燈
  sim.step(1); sim.game.stats.penalties = {};
  const bg = sim.bg, st0 = { ...STATS };
  let k = 0, v = 0, maxNose = -99, waited = 0, steps = 0, seen = false;
  const stopT = mode === 'short' ? w.start + 8 : w.len - 0.4;   // 車頭要停在待轉區哪裡（從區域起點量）
  for (; steps < 60 * 90; steps++) {
    let best = k, bd = 1e9;
    for (let j = k; j < Math.min(pts.length, k + 25); j++) { const d = Math.hypot(pts[j][0] - bg.x, pts[j][1] - bg.z); if (d < bd) { bd = d; best = j; } }
    k = best;
    let j = k; while (j + 1 < pts.length && Math.hypot(pts[j][0] - bg.x, pts[j][1] - bg.z) < Math.max(5, v * 1.1)) j++;
    const want = Math.atan2(pts[j][0] - bg.x, pts[j][1] - bg.z), hb = Math.atan2(bg.fx, bg.fz);
    let dh = want - hb; while (dh > Math.PI) dh -= 2 * Math.PI; while (dh < -Math.PI) dh += 2 * Math.PI;
    sim.input.drag = Math.max(-1, Math.min(1, -dh * 2.2));
    const nx = bg.x + bg.fx * (dims.zf - dims.mid), nz = bg.z + bg.fz * (dims.zf - dims.mid);
    const t = lwaitPos(w, nx, nz, q).t, arrow = lightFor(h, true) === 'g';
    if (arrow) seen = true;
    if (!seen && Math.abs(q.lat) < 3) maxNose = Math.max(maxNose, t);   // 箭頭亮之前車頭最遠到哪
    let target = 6;
    if (mode !== 'run' && !arrow && Math.abs(q.lat) < 3 && t > -60) target = Math.min(target, Math.sqrt(Math.max(0, 2 * 1.2 * (stopT - t))));
    if (fill && !arrow && t > -60 && t < 0) target = Math.min(target, Math.sqrt(Math.max(0, 2 * 1.2 * (-0.5 - t))));   // 區滿：硬開進去（測扣分）時照樣開到區域起點附近
    if (fill) target = Math.max(target, t < w.start + 3 ? 3 : target);
    if (k >= pts.length - 3) break;
    v += Math.max(-2.5 / 60, Math.min(1.2 / 60, target - v)); sim.bus.v = v;
    if (v < 0.05) waited++;
    sim.step(1);
    if (steps % 300 === 0) await tick();
  }
  const p = sim.game.stats.penalties;
  return { mode, fill, arrived: k >= pts.length - 3, waitedS: +(waited / 60).toFixed(1), maxNoseBeforeArrow: +(maxNose - w.len).toFixed(2), crashes: STATS.crashes - (st0.crashes || 0), penalties: Object.keys(p).join('、') || '無' };
}
// NPC：左轉車道排 n 台，直行綠燈開始前 3 秒放行
export async function lwaitNpc(n = 6, frames = 1, hook = null) {   // hook(list)：每步呼叫，回傳 promise 就等它（截圖用）
  const sim = window.__sim, h = H(), w = h.lwait;
  resetTraffic({ cars: 0, scooters: 0, parked: 0, range: 1000 }); resetPeds(0);
  const far = h.P(h.sOut - 120, 0); placeBusAt(far.x - 40, far.z - 40, 0); resetBusContacts();
  const lane = h.ext ? -1 : 0, off = laneCenter(h, lane), ex = w.exit, list = [];
  for (let k = 0; k < n; k++) {
    const s0 = h.stopS(false, lane) - 3 - k * 7, P = h.P(s0, off);
    const c = { id: 93000 + k, kind: 'car', w: 1.9, len: 4.3, acc: 2.2, pref: 'mid', lane, still: 0, react: 0, lcT: 0, x: P.x, z: P.z, h: Math.atan2(P.tx, P.tz), v: 0, vmax: 12, hf: h, s: s0, lat: off, off, mesh: buildMesh('car') };
    stopTargets(c);
    Object.assign(c, { phase: 0, path: null, next: ex, turn: 'L', twoStage: false, wantLane: lane, changeAt: 40, active: true, pk: -1 });
    scene.add(c.mesh); addTrafficCar(c); act.push(c); list.push(c);
  }
  toGreen(sim, h, -3);
  const st0 = { ...STATS }, q = {};
  let maxIn = 0, early = 0, done = 0, t = 0;
  const out = new Set();
  for (; t < 60 * 120 / frames; t++) {
    if (frames > 1) sim.advanceFrame(frames / 60); else sim.step(1);
    const arrow = lightFor(h, true) === 'g';
    let inArea = 0;
    for (const c of list) {
      if (c.phase !== 1 || !c.lwH) continue;
      const tf = lwaitPos(w, c.x, c.z, q).t + c.len / 2;
      if (c.lwHold) inArea++;
      if (!arrow && c.lwHold && tf > w.len + 0.1) early++;
    }
    maxIn = Math.max(maxIn, inArea);
    if (hook) { const p = hook(list, inArea); if (p) await p; }
    for (const c of list) if (c.hf === ex || !act.includes(c)) out.add(c);   // 轉進出口了（之後會繼續開到別條路）
    done = out.size;
    if (done === n) break;
    if (t % 600 === 0) await tick();
  }
  return { cars: n, frames, capacity: Math.floor((w.len + 1.5) / 5.8), maxInArea: maxIn, frontCrossedBeforeArrow: early, turnedOut: done, seconds: +(t * frames / 60).toFixed(1), crashes: STATS.crashes - (st0.crashes || 0), removed: STATS.removed - (st0.removed || 0) };
}
export async function lwaitAll() {
  const sim = window.__sim;
  await sim.startLevel(4);
  const rows = [];
  rows.push(await lwaitDrive('legal'));
  rows.push(await lwaitDrive('run'));
  rows.push(await lwaitDrive('short'));
  rows.push(await lwaitDrive('legal', { fill: 2 }));
  rows.push(await lwaitNpc(6));
  rows.push(await lwaitNpc(6, 6));
  console.table(rows);
  return rows;
}

export async function boxRun(seconds = 240, seed = 11, frames = 1) {
  const sim = window.__sim, orig = Math.random;
  Math.random = seeded(seed);
  try {
    await sim.startLevel(4);
    Object.assign(sim.bus, { v: 0, hand: true });
    const st0 = { ...STATS }, res = { arrivals: 0, maxHeadErr: 0, offSlot: 0, dupSlot: 0, overlap2: 0, maxInBox: 0, fullWaits: 0, released: 0, stuck: 0 };
    const seen = new Map(), waitAt = new Map();
    for (let i = 0; i < seconds * 60 / frames; i++) {
      if (frames > 1) sim.advanceFrame(frames / 60); else sim.step(1);   // 低 FPS 也要走正式的遠距批次
      if (i % Math.max(1, Math.round(30 / frames))) continue;
      const boxes = new Map();
      for (const c of act) {
        if (c.kind !== 'scooter') continue;
        if (c.phase === 3) {
          const b = c.hf.turnBox;
          if (!b || !c.slot) { res.offSlot++; continue; }
          if (!seen.has(c)) { seen.set(c, sim.app.time); res.arrivals++; }
          const err = Math.abs(angDiff(Math.atan2(b.u.x, b.u.z), c.h));
          if (sim.app.time - seen.get(c) > 3) res.maxHeadErr = Math.max(res.maxHeadErr, err);   // 停下 3 秒後要對正
          if (Math.hypot(c.x - c.slot.x, c.z - c.slot.z) > 0.9) res.offSlot++;
          const list = boxes.get(b) || []; list.push(c); boxes.set(b, list);
          if (sim.app.time - seen.get(c) > 90) res.stuck++;
        } else if (seen.has(c)) { seen.delete(c); res.released++; }
        if (c.phase === 0 && c.twoStage && c.hold && c.hf.turnBox?.slots?.every((q) => q.occ && q.occ.slot === q && (q.occ.phase === 2 || q.occ.phase === 3))) { if (!waitAt.has(c)) { waitAt.set(c, 1); res.fullWaits++; } }
      }
      for (const [, list] of boxes) {
        res.maxInBox = Math.max(res.maxInBox, list.length);
        const slots = new Set(list.map((c) => c.slot)); if (slots.size !== list.length) res.dupSlot++;
      }
      // 騎進格位（phase 2）的機車與停好的機車車身中心距離
      for (const c of act) if (c.kind === 'scooter' && c.phase === 2) for (const o of act) if (o !== c && o.kind === 'scooter' && o.phase === 3 && o.node === c.node && Math.hypot(o.x - c.x, o.z - c.z) < 0.6) res.overlap2++;
      if (i % 1200 === 0) await tick();
    }
    const d = (k) => STATS[k] - (st0[k] || 0);
    return { ...res, maxHeadErrDeg: +(res.maxHeadErr * 180 / Math.PI).toFixed(1), crashes: d('crashes'), removed: d('removed') };
  } finally { Math.random = orig; }
}
// 指定路口：n 台機車排在同一進口外側車道、都要兩段式左轉，跑到全部放行完。回報每台停好時的格位（行、列）、方向誤差、有沒有在停止線前等空位、擦撞與最後狀態
export async function boxForced(n = 6, halfId = null, frames = 1, hook = null) {   // hook(list, box)：每步呼叫，回傳 promise 就等它（截圖用）
  const sim = window.__sim;
  await sim.startLevel(4);
  resetPeds(0);
  resetTraffic({ cars: 0, range: 1000 });
  const h = halfId === null ? HALVES.find((q) => q.turnBox && q.type.n >= 2 && q.exits.some((x) => x.turn === 'L') && q.to.cls === 'n0') : HALVES.find((q) => q.id === halfId);
  const ex = h.exits.find((x) => x.turn === 'L'), lane = h.type.n - 1;
  const B = h.rev.P(h.rev.stopS(false) - 40, laneCenter(h.rev, h.rev.type.n - 1));
  placeBusAt(B.x, B.z, Math.atan2(B.tx, B.tz)); Object.assign(sim.bus, { v: 0, hand: true });
  const list = [];
  for (let k = 0; k < n; k++) {
    const off = laneCenter(h, lane) + 0.9, s0 = h.stopS(true, lane) - 2 - k * 3.2, P = h.P(s0, off);
    const c = { id: 90000 + k, kind: 'scooter', w: 0.7, len: 1.9, acc: 3.6, pref: 'edge', lane, still: 0, react: 0, lcT: 0, x: P.x, z: P.z, h: Math.atan2(P.tx, P.tz), v: 0, vmax: 10, hf: h, s: s0, lat: off, off, mesh: buildMesh('scooter') };
    stopTargets(c);
    Object.assign(c, { phase: 0, path: null, next: ex.half, turn: 'L', twoStage: true, wantLane: lane, changeAt: 40, active: true, pk: -1 });
    scene.add(c.mesh); addTrafficCar(c); act.push(c); list.push(c);
  }
  const st0 = { ...STATS }, log = new Map(), waited = new Set();
  let t = 0;
  for (; t < 200 * 60 / frames; t++) {
    if (frames > 1) sim.advanceFrame(frames / 60); else sim.step(1);   // frames > 1：低 FPS，一格推進好幾步（離公車遠的車一次走一大步，跟實際遊戲迴圈一樣）
    for (const c of list) {
      if (c.phase === 3 && !log.has(c)) log.set(c, { col: c.slot?.col, row: c.slot?.row, t: sim.app.time });
      if (c.phase === 0 && c.hold && c.s > h.stopS(true, lane) - 4) waited.add(c);
      const L = log.get(c); if (L && !L.out && c.phase === 3 && sim.app.time - L.t > 3) L.err = Math.max(L.err || 0, Math.abs(angDiff(Math.atan2(c.hf.turnBox.u.x, c.hf.turnBox.u.z), c.h)) * 180 / Math.PI);
      if (L && c.phase !== 3 && !L.out) L.out = sim.app.time;
      if (L?.out && c.phase === 0 && c.hf === ex.half) L.cleared = true;
      if (!L?.cleared && !sim.cars.includes(c)) throw Error(`機車 ${c.id} 待轉或匯入時互卡被清除`);
    }
    if (hook) { const w = hook(list, h.turnBox); if (w) await w; }
    if (list.every((c) => log.get(c)?.cleared)) break;
    if (t % 600 === 0) await tick();
  }
  if (list.some((c) => !log.get(c)?.cleared) || h.turnBox.slots.some((s) => s.occ)) throw Error('機車未完成待轉或未釋放格位');
  const d = (k) => STATS[k] - (st0[k] || 0);
  return { half: h.id, node: h.to.id, slots: h.turnBox.slots.length, seconds: +(t * frames / 60).toFixed(1), order: list.map((c) => log.get(c) ? `${log.get(c).row}-${log.get(c).col} 誤差${(log.get(c).err ?? 0).toFixed(1)}° 停${log.get(c).out ? (log.get(c).out - log.get(c).t).toFixed(1) : '-'}s` : '沒進格位'), waitedFull: waited.size, crashes: d('crashes'), removed: d('removed') };
}
// 圓形綠燈左轉：對向一直有直行車時，NPC 先開到路口中間等，不越過對向車道；對向走完或轉紅燈後離開，全程不重疊、不被清除
export async function leftGap(count = 8) {
  const sim = window.__sim, random = Math.random, out = [];
  try {
    await sim.startLevel(4);
    const halves = HALVES.filter((h) => h.signal && !h.to.rb && !protectedLeft(h) && h.type.n >= 2 && h.armIn.opp?.in && h.exits.some((e) => e.turn === 'L') && h.armIn.opp.in.len > 60 && h.len > 60);
    for (const h of halves.slice(0, count)) {
      Math.random = seeded(5);
      resetPeds(0); resetTraffic({ cars: 0, range: 1000 });
      const opp = h.armIn.opp.in, B = h.rev.P(h.rev.stopS(false) - 40, h.type.half + 12);
      placeBusAt(B.x, B.z, Math.atan2(B.tx, B.tz)); Object.assign(sim.bus, { v: 0, hand: true });
      const add = (half, lane, s, next, turn, id) => {
        const off = laneCenter(half, lane), P = half.P(s, off);
        const c = { id, kind: 'car', w: 1.9, len: 4.3, acc: 2.6, pref: 'mid', lane, still: 0, react: 0, lcT: 0, x: P.x, z: P.z, h: Math.atan2(P.tx, P.tz), v: 0, vmax: 9, hf: half, s, lat: off, off, mesh: buildMesh('car') };
        stopTargets(c);
        Object.assign(c, { phase: 0, path: null, next, turn, twoStage: false, wantLane: lane, changeAt: 40, active: true, pk: -1 });
        scene.add(c.mesh); addTrafficCar(c); act.push(c); return c;
      };
      const left = add(h, 0, h.stopS(false) - 8, h.exits.find((e) => e.turn === 'L').half, 'L', 91000);
      const through = opp.exits.find((e) => !e.turn || e.turn === 'S');
      if (!through) continue;
      for (let k = 0; k < 4; k++) add(opp, opp.type.n - 1, opp.stopS(false) - 8 - k * 11, through.half, null, 91001 + k).v = 7;   // 對向已經在開，左轉車搶不到先
      sim.app.time = 0;
      for (let i = 0; i < 12000 && lightFor(h) !== 'r'; i++) sim.app.time += 0.1;
      for (let i = 0; i < 12000 && lightFor(h) !== 'g'; i++) sim.app.time += 0.1;   // 從剛轉綠燈開始
      const u = h.armIn.u, res = { half: h.id, waited: 0, nearest: Infinity, done: false };
      for (let t = 0; t < 90 * 60 && !res.done; t++) {
        sim.step(1);
        if (!sim.cars.includes(left)) throw Error(`進口 ${h.id}：左轉車被清除`);
        if (left.lwHold && left.v < 0.2 && left.phase === 1) {
          res.waited += 1 / 60;
          const x = left.x + left.fx * left.len / 2 - h.to.x, z = left.z + left.fz * left.len / 2 - h.to.z;
          res.nearest = Math.min(res.nearest, x * u.x + z * u.z);   // 車頭離路口中心多遠（還沒越過為正）
        }
        for (const o of act) if (o !== left && !o.parked && Math.abs(o.x - left.x) < 8 && Math.abs(o.z - left.z) < 8 && gap(carBody(o), carBody(left), -0.05) < -0.05) throw Error(`進口 ${h.id}：等待中的左轉車與其他車重疊`);
        res.done = left.phase === 0 && left.hf !== h;
        if (t % 600 === 0) await tick();
      }
      if (!res.done) throw Error(`進口 ${h.id}：左轉車沒有轉完 ` + JSON.stringify(res));
      if (res.waited && res.nearest < 0) throw Error(`進口 ${h.id}：等待時車頭越過路口中心`);
      out.push(res);
    }
  } finally { Math.random = random; }
  if (!out.some((r) => r.waited > 1)) throw Error('沒有任何左轉車開到路口中間等');
  return out;
}
// 大客車在路口迴轉。mode：'legal' 先停再打左燈迴轉（不扣分）；'noSignal' 沒打方向燈；'noStop' 沒有暫停；'cut' 一般左轉切西瓜（仍要扣「左轉未至路口中心」）
export async function uTurnDrive(mode, halfId = null) {
  const sim = window.__sim;
  await sim.startLevel(4);
  resetTraffic({ cars: 0, scooters: 0, parked: 0, range: 1000 }); resetPeds(0);
  const h = halfId === null ? HALVES.find((q) => q.signal && !q.to.rb && (mode === 'cut' ? q.type.n === 2 : q.type.n >= 3) && q.len > 70 && !protectedLeft(q) && q.exits.some((e) => e.turn === 'L')) : HALVES.find((q) => q.id === halfId);
  const off = laneCenter(h, 0), out = laneCenter(h.rev, h.rev.type.n - 1), u = h.armIn.u, pts = [], n = h.to;
  for (let s = h.sOut - 60; s < h.sOut - 2; s += 2) { const P = h.P(s, off); pts.push([P.x, P.z]); }
  const right = { x: u.z, z: -u.x }, sign = right.x * -h.P(h.sOut, 0).tz + right.z * h.P(h.sOut, 0).tx > 0 ? 1 : -1;
  // a：離路口中心多遠（進口方向為正），r：開進路口時的右手邊
  const place = (a, r) => pts.push([n.x + u.x * a + right.x * r * sign, n.z + u.z * a + right.z * r * sign]);
  if (mode === 'cut') {
    const e = h.exits.find((x) => x.turn === 'L').half, A = h.P(h.sOut - 10, off), B = e.P(e.sIn + 8, laneCenter(e, 0));
    pts.length -= 5;
    for (let k = 1; k <= 20; k++) pts.push([A.x + (B.x - A.x) * k / 20, A.z + (B.z - A.z) * k / 20]);
    for (let s = e.sIn + 10; s < e.sIn + 40; s += 2) { const P = e.P(s, laneCenter(e, 0)); pts.push([P.x, P.z]); }
  } else {
    const R = (off + out) / 2, mid = (off - out) / 2, a0 = 2;
    place(a0 + 6, off); place(a0 + 3, off);
    for (let k = 0; k <= 16; k++) { const q = Math.PI * k / 16; place(a0 - Math.sin(q) * R, mid + Math.cos(q) * R); }
    for (let s = h.rev.sIn + 2; s < h.rev.sIn + 45; s += 2) { const P = h.rev.P(s, out); pts.push([P.x, P.z]); }
  }
  placeBusAt(pts[0][0], pts[0][1], Math.atan2(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1])); resetBusContacts(); resetRules();
  Object.assign(sim.bus, { v: 0, hand: false, signal: mode === 'noSignal' ? null : 'L', gear: 'D', doors: false }); sim.eng.on = true;
  toGreen(sim, h, -6);
  sim.game.stats.penalties = {};
  const bg = sim.bg;
  let k = 0, v = mode === 'noStop' ? 4 : 0, steps = 0, held = 0;
  if (mode === 'noStop') { sim.bus.v = v; sim.step(1); sim.app.time += 0.01; }
  for (; steps < 60 * 80 && k < pts.length - 3; steps++) {
    let best = k, bd = 1e9;
    for (let j = k; j < Math.min(pts.length, k + 12); j++) { const d = Math.hypot(pts[j][0] - bg.x, pts[j][1] - bg.z); if (d < bd) { bd = d; best = j; } }
    k = best;
    let j = k; while (j + 1 < pts.length && Math.hypot(pts[j][0] - bg.x, pts[j][1] - bg.z) < 4.5) j++;
    sim.input.drag = Math.max(-1, Math.min(1, -angDiff(Math.atan2(pts[j][0] - bg.x, pts[j][1] - bg.z), Math.atan2(bg.fx, bg.fz)) * 3));
    const nose = h.sOut - h.stopS(false), P = h.P(h.sOut, off), ahead = (P.x - bg.x) * bg.fx + (P.z - bg.z) * bg.fz - (dims.zf - dims.mid) - nose;
    let target = 2.6;
    if (mode !== 'noStop' && mode !== 'cut' && !held && ahead > -1 && ahead < 12) target = Math.sqrt(Math.max(0, 2 * (ahead - 0.6)));   // 停止線前停一下
    if (!held && sim.bus.v < 0.1 && ahead < 2 && ahead > -1) held = steps;
    if (held && lightFor(h) !== 'g' && ahead > -1) target = 0;
    v += Math.max(-2.5 / 60, Math.min(1.2 / 60, target - v)); sim.bus.v = v;
    sim.step(1);
    if (steps % 300 === 0) await tick();
  }
  return { mode, half: h.id, arrived: k >= pts.length - 3, penalties: Object.keys(sim.game.stats.penalties).join('、') || '無' };
}
export async function uTurnAll() {
  const want = { legal: '無', noSignal: '迴轉未打方向燈', noStop: '迴轉前未暫停', cut: '左轉未至路口中心' }, out = [];
  for (const mode in want) {
    const r = await uTurnDrive(mode); out.push(r);
    if (!r.arrived || (mode === 'legal' ? r.penalties !== '無' : !r.penalties.includes(want[mode])) || mode !== 'cut' && r.penalties.includes('左轉未至')) throw Error('迴轉判定不符 ' + JSON.stringify(out));
  }
  return out;
}
// 紅燈剛亮時不停車進路口：右轉扣「紅燈右轉」，直行扣「闖紅燈」，打著右燈直行也照闖紅燈扣
export async function redRun(turn, signal) {
  const sim = window.__sim;
  await sim.startLevel(4);
  resetTraffic({ cars: 0, scooters: 0, parked: 0, range: 1000 }); resetPeds(0);
  const h = HALVES.find((q) => q.signal && !q.to.rb && q.type.n === 2 && q.len > 70 && !protectedLeft(q) && ['R', 'S'].every((k) => q.exits.some((e) => e.turn === k)));
  const e = h.exits.find((x) => x.turn === turn).half, off = laneCenter(h, h.type.n - 1), out = laneCenter(e, e.type.n - 1), pts = [];
  for (let s = h.sOut - 45; s < h.sOut; s += 2) { const P = h.P(s, off); pts.push([P.x, P.z]); }
  pts.push(...junctionPath(h, off, h.sOut, e, out, e.sIn + 3).slice(1));
  for (let s = e.sIn + 5; s < e.sIn + 45; s += 2) { const P = e.P(s, out); pts.push([P.x, P.z]); }
  placeBusAt(pts[0][0], pts[0][1], Math.atan2(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1])); resetBusContacts(); resetRules();
  Object.assign(sim.bus, { hand: false, signal, doors: false }); sim.eng.on = true;
  let time = 0; while (lightFor(h) === 'r') sim.app.time = time += 0.1;
  while (lightFor(h) !== 'r') sim.app.time = time += 0.1;
  sim.game.stats.penalties = {};
  const bg = sim.bg;
  let k = 0, steps = 0;
  for (; steps < 2400 && k < pts.length - 3; steps++) {
    while (k < pts.length - 1 && Math.hypot(pts[k][0] - bg.x, pts[k][1] - bg.z) < 5) k++;
    sim.input.drag = Math.max(-1, Math.min(1, -angDiff(Math.atan2(pts[k][0] - bg.x, pts[k][1] - bg.z), Math.atan2(bg.fx, bg.fz)) * 3));
    sim.bus.v = 4; sim.bus.signal = signal; sim.step(1);
    if (steps % 300 === 0) await tick();
  }
  return { turn, signal, arrived: k >= pts.length - 3, penalties: Object.entries(sim.game.stats.penalties).map(([n, p]) => n + p.amount).join('、') };
}
export async function redAll() {
  const out = [await redRun('R', 'R'), await redRun('S', null), await redRun('S', 'R')];
  if (out.some((r, i) => !r.arrived || r.penalties.includes('紅燈右轉40') !== (i === 0) || r.penalties.includes('闖紅燈100') === (i === 0) || /越過停止線|停等區/.test(r.penalties))) throw Error(JSON.stringify(out));
  return out;
}
// 沿 h 的第 lane 條車道從離路口 back 公尺開始，朝 turn 方向開過路口；each 每格呼叫。回傳扣分
async function lawDrive(h, turn, lane, back, speed, signal, each = null, outLane = lane, light = 'g', run = 45) {
  const sim = window.__sim, bg = sim.bg, e = h.exits.find((x) => x.turn === turn).half, off = laneCenter(h, lane), out = laneCenter(e, Math.min(outLane, e.type.n - 1)), pts = [];
  for (let s = h.sOut - back; s < h.sOut; s += 2) { const P = h.P(s, off); pts.push([P.x, P.z]); }
  pts.push(...junctionPath(h, off, h.sOut, e, out, e.sIn + 3).slice(1));
  for (let s = e.sIn + 5; s < e.sIn + run; s += 2) { const P = e.P(s, out); pts.push([P.x, P.z]); }
  placeBusAt(pts[0][0], pts[0][1], Math.atan2(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1])); resetBusContacts(); resetRules();
  Object.assign(sim.bus, { hand: false, signal, doors: false }); sim.eng.on = true;
  if (h.signal) {   // 照開到路口要多久，把號誌調到車到的時候剛轉綠
    const left = turn === 'L' && protectedLeft(h);
    let time = 0; while (lightFor(h, left) === light) time = sim.app.time = time + 0.1;
    while (lightFor(h, left) !== light) time = sim.app.time = time + 0.1;
    sim.app.time = time + 1 - Math.max(0, back - 5) / speed;
  }
  sim.game.stats.penalties = {};
  let k = 0, steps = 0;
  for (; steps < 4200 && k < pts.length - 3; steps++) {
    while (k < pts.length - 1 && Math.hypot(pts[k][0] - bg.x, pts[k][1] - bg.z) < 5) k++;
    sim.input.drag = Math.max(-1, Math.min(1, -angDiff(Math.atan2(pts[k][0] - bg.x, pts[k][1] - bg.z), Math.atan2(bg.fx, bg.fz)) * 3));
    sim.bus.v = speed; sim.bus.signal = signal;
    if (each?.(steps, pts, k) === false) break;
    sim.step(1);
    if (steps % 300 === 0) await tick();
  }
  return { arrived: k >= pts.length - 3, penalties: Object.keys(sim.game.stats.penalties).join('、') || '無' };
}
export async function innerLane() {
  const sim = window.__sim, out = [];
  await sim.startLevel(4);
  resetTraffic({ cars: 0, scooters: 0, parked: 0, range: 1000 }); resetPeds(0);
  const h = HALVES.find((q) => q.type.n === 3 && q.signal && q.leftRule === 'ext' && q.len > 180 && q.exits.some((e) => e.turn === 'S' && e.half.type.n === 3) && q.exits.some((e) => e.turn === 'L'));
  for (const [turn, lane, want] of [['S', 0, true], ['S', 1, false], ['S', 2, false]]) {
    const r = { turn, lane, ...await lawDrive(h, turn, lane, Math.min(h.sOut - h.sIn - 12, 165), 11, null) }; out.push(r);
    if (!r.arrived || r.penalties.includes('占用內側') !== want) throw Error('內側車道判定不符 ' + JSON.stringify(out));
  }
  const d = HALVES.find((q) => q.type.n === 3 && q.signal && q.leftRule === 'ded' && q.len > 90 && q.exits.some((e) => e.turn === 'L'));
  const r = { turn: 'L', lane: 0, ...await lawDrive(d, 'L', 0, Math.min(d.sOut - d.sIn - 12, 110), 5, 'L') }; out.push(r);
  if (!r.arrived || r.penalties.includes('占用內側')) throw Error('準備左轉不該扣內側車道 ' + JSON.stringify(out));
  return out;
}
// jammed：進路口時出口已經排滿；late：進路口時出口是空的，進去後才被堵住（不扣）
export async function boxJam() {
  const sim = window.__sim, out = [];
  for (const mode of ['jammed', 'late']) {
    await sim.startLevel(4);
    resetTraffic({ cars: 0, scooters: 0, parked: 0, range: 1000 }); resetPeds(0);
    const h = HALVES.find((q) => q.signal && !q.to.rb && q.type.n === 2 && q.len > 70 && !protectedLeft(q) && q.exits.some((e) => e.turn === 'S'));
    const e = h.exits.find((x) => x.turn === 'S').half, off = laneCenter(e, 1), queue = [];
    const fill = () => { for (let k = 0; k < 3; k++) {
      const s = e.sIn + 4 + k * 6, P = e.P(s, off);
      const c = { id: 92000 + k, kind: 'car', w: 1.9, len: 4.3, acc: 2.6, pref: 'mid', lane: 1, still: 0, react: 0, lcT: 0, x: P.x, z: P.z, h: Math.atan2(P.tx, P.tz), v: 0, vmax: 0, hf: e, s, lat: off, off, mesh: buildMesh('car') };
      stopTargets(c); Object.assign(c, { phase: 0, path: null, next: e.exits[0].half, turn: null, twoStage: false, wantLane: 1, changeAt: 40, active: true, pk: -1 });
      scene.add(c.mesh); addTrafficCar(c); act.push(c); queue.push(c);
    } };
    if (mode === 'jammed') fill();
    let stopped = 0;
    const r = await lawDrive(h, 'S', 1, 40, 5, null, () => {
      const fwd = (sim.bg.x - h.P(h.sOut, off).x) * h.P(h.sOut).tx + (sim.bg.z - h.P(h.sOut, off).z) * h.P(h.sOut).tz;
      if (!queue.length && fwd > 1) fill();
      if (!queue.length) return;
      const nose = e.project(sim.bg.x + sim.bg.fx * (dims.zf - dims.mid), sim.bg.z + sim.bg.fz * (dims.zf - dims.mid), -1, {}).s, room = queue[0].s - 2.15 - nose;
      if (room < 2.5) { sim.bus.v = 0; stopped++; }
      if (stopped > 60 * 40) return false;
    });
    out.push({ mode, half: h.id, stopped: +(stopped / 60).toFixed(1), cars: queue.filter((c) => sim.cars.includes(c)).length, penalties: r.penalties });
    if (r.penalties.includes('路口壅塞') !== (mode === 'jammed')) throw Error('壅塞駛入判定不符 ' + JSON.stringify(out));
  }
  return out;
}
export async function speedLimit() {
  const sim = window.__sim, out = [];
  await sim.startLevel(3);
  resetTraffic({ cars: 0, scooters: 0, parked: 0, range: 1000 }); resetPeds(0);
  const alley = HALVES.find((q) => q.type.n === 1 && q.edge.code === 'H4' && q.len > 60), up = hillRoad.halves[0], L = hillRoad.len;
  for (const [name, h, s, kmh, want] of [['巷道 50', alley, 25, 50, false], ['巷道 60', alley, 25, 60, true], ['山腰 34', up, L - 60, 34, false], ['山腰 45', up, L - 60, 45, true], ['山腰下山 45', hillRoad.halves[1], 30, 45, true], ['雙黃線段 45', up, 20, 45, false]]) {
    const P = h.P(s, h.type.lanes[0]);
    placeBusAt(P.x, P.z, Math.atan2(P.tx, P.tz)); resetBusContacts(); resetRules(); sim.game.stats.penalties = {};
    Object.assign(sim.bus, { hand: false, doors: false }); sim.eng.on = true;
    const { x, y, z, h: head } = sim.bus;
    for (let i = 0; i < 180; i++) { Object.assign(sim.bus, { x, y, z, h: head, v: kmh / 3.6 }); sim.step(1); }   // 每格放回原位，只看速限
    const got = Object.keys(sim.game.stats.penalties).includes('超速');
    out.push({ name, got });
    if (got !== want) throw Error('速限判定不符 ' + JSON.stringify(out));
    await tick();
  }
  return out;
}
// 車身照指定的橫向位置（公尺，右側為正）沿路平移，不經過轉向模型。at(秒) 回傳道路平面座標與方向
async function glide(at, sec, speed) {
  const sim = window.__sim, first = at(0);
  placeBusAt(first.x, first.z, first.h); resetBusContacts(); resetRules();
  updateRules(1 / 60); sim.game.stats.penalties = {};   // 規則重設後以為車在總站，先停著判定一格，不然會多一條出總站未打方向燈
  Object.assign(sim.bus, { hand: false, doors: false }); sim.eng.on = true;
  for (let i = 0; i < sec * 60; i++) {
    const p = at(i / 60); placeBusAt(p.x, p.z, p.h); sim.bus.v = speed; updateRules(1 / 60);
    if (i % 300 === 0) await tick();
  }
  return Object.keys(sim.game.stats.penalties);
}
export async function wrongAll() {
  const sim = window.__sim, out = [];
  await sim.startLevel(4);
  sim.app.paused = true;   // glide 讓出主執行緒時，遊戲迴圈會照 Worker 的名單清掉測試放的違停車
  const smooth = (u) => { u = Math.max(0, Math.min(1, u)); return u * u * (3 - 2 * u); };
  const along = (h, s0, v, latAt) => (t) => { const s = s0 + v * t, lat = latAt(s, t), P = h.P(s, lat), slope = (latAt(s + .5, t + .5 / v) - latAt(s - .5, t - .5 / v)); return { x: P.x, z: P.z, h: Math.atan2(P.tx, P.tz) - Math.atan(slope) }; };
  const check = (name, got, item, want) => { out.push({ name, got: got.join('、') || '無' }); if (got.some((p) => p.includes(item)) !== want) throw Error('判定不符 ' + JSON.stringify(out)); };
  const clear = () => { resetTraffic({ cars: 0, scooters: 0, parked: 0, range: 1000 }); resetPeds(0); };
  const up = hillRoad.halves[0], L = hillRoad.len;
  clear();
  for (const [sec, want] of [[4, false], [7, true]]) check('山腰借對向 ' + sec + ' 秒', await glide(along(up, L - 120, 5, (s, t) => t < sec ? -1.5 : 1.75), sec + 1, 5), '逆向', want);
  for (const [name, dir, want] of [['迴車圈靠右繞', -1, false], ['迴車圈反向繞', 1, true]]) {
    check(name, await glide((t) => { const a = .9 - dir * -1 * 4 * t / LOOP.r, x = LOOP.x + Math.cos(a) * LOOP.r, z = LOOP.z + Math.sin(a) * LOOP.r; return { x, z, h: Math.atan2(-Math.sin(a) * dir, Math.cos(a) * dir) }; }, 5, 4), '逆向', want);
  }
  // 一般道路每向兩線：違停車停在路邊，另外一台再往內擺，讓自己這側過不去
  const h = HALVES.find((q) => q.type.name === 'M' && q.edge.line.pts.length === 2 && q.len > 140), mid = h.len / 2;
  const park = (lat) => { const P = h.P(mid, lat), c = { id: 93000, kind: 'car', parked: true, active: true, w: 1.9, len: 4.3, x: P.x, z: P.z, h: Math.atan2(P.tx, P.tz), v: 0, hf: h, s: mid, lat, off: lat, mesh: buildMesh('car') }; addTrafficCar(c); };
  const pass = (lat, stay = 1) => along(h, mid - 32, 4, (s) => 1.75 + (lat - 1.75) * (smooth((s - mid + 28) / 18) - smooth((s - mid - 10 * stay) / 14)));
  for (const [name, car, lat, item, want] of [
    ['沒有違停車，左輪壓過 0.6 公尺', null, 0.43, '雙黃', true], ['閃違停車，左輪壓過 0.6 公尺', 6, 0.43, '雙黃', false],
    ['閃違停車，左輪壓過 1.4 公尺', 6, -0.4, '雙黃', true], ['自己這側過不去，借對向', 2.6, -0.5, '雙黃', false],
    ['自己這側過不去，不算逆向', 2.6, -0.8, '逆向', false], ['自己這側過得去，整台開到對向', 6, -1.8, '逆向', true]]) {
    clear(); if (car !== null) park(car);
    check(name, await glide(pass(lat), 16, 4), item, want);
  }
  clear();
  return out;
}
export const laneLawAll = async () => ({ inner: await innerLane(), jam: await boxJam(), speed: await speedLimit() });
export async function all() {
  return { uTurn: await uTurnAll(), red: await redAll(), law: await laneLawAll(), wrong: await wrongAll(), leftGap: await leftGap(), lwait: await lwaitAll(), box: await boxRun(240, 11), boxLowFps: await boxRun(240, 11, 6), forced: await boxForced(8), forcedLowFps: await boxForced(8, null, 6) };
}