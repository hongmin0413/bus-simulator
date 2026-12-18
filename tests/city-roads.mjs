// Node：node tests/city-roads.mjs。使用遊戲本身的路網（js/roadnet.js）、車道與車輪掃掠判定。
// 1. 座標變形可逆；2. 每個半邊每條車道沿中心線走一遍，車輪都在路面上、定位回同一條車道；
// 3. 禁止跨越線每次只扣一次；4. 三個關卡路線的每個路口（左轉時車頭兩角不可切入左轉內側邊界超過 1.5 m，切西瓜容許值），用大客車尺寸（軸距 6、前懸 2.7、後懸 3.3、最大轉角 0.85）純追蹤開過去，車輪不可壓上路緣。
import assert from 'node:assert/strict';
// 關卡模組載入時會建立選單；幾何測試僅需接收選單節點。
const element = () => ({ dataset: {}, append() {}, addEventListener() {} });
globalThis.document = { getElementById: element, createElement: element };
const { LEVELS } = await import('../js/levels.js');
import { warp, unwarp, warpH, unwarpH } from '../js/config.js';
import { HALVES, NODES, EDGES, BLOCKS, offRoad, laneCenter, laneFor, turnOf, routeHalves, junctionPath, rbExitNo, leftGuide, guideSide, solidLen } from '../js/roadnet.js';
import { cityLane, locateCityLane, hillAccess } from '../js/city-lanes.js';
import { restrictedLine, resetWheelTrace, checkWheelTrace } from '../js/road-markings.js';

let error = 0, angle = 0, samples = 0;
for (let x = -20; x <= 620; x += 2) for (let z = -20; z <= 620; z += 2) {
  const world = warp(x, z), p = unwarp(world.x, world.z), h = (x + z) / 60;
  error = Math.max(error, Math.hypot(x - p.x, z - p.z));
  angle = Math.max(angle, Math.abs(Math.sin(unwarpH(x, z, warpH(x, z, h)) - h)));
  samples++;
}
assert(error < 1e-8 && angle < 1e-8);

// 每條車道沿中心線：前後輪都在路面上；直線段中點定位回同一條車道
const WHEEL = [[-0.95, 0], [0.95, 0], [-1.03, 6], [1.03, 6]];
let lanes = 0, laneSamples = 0;
for (const h of HALVES) for (let lane = h.ext ? -1 : 0; lane < h.type.n; lane++) {
  const L = cityLane(h, lane);
  assert(L, h.id + '/' + lane);
  const a = lane < 0 ? h.ext.s1 : h.sIn, b = h.stopS(false) - 6;   // 延伸車道從漸縮段結束、完整寬度開始
  for (let s = a; s <= b; s += 1) {
    const P = h.P(s, laneCenter(h, lane));
    for (const [lx, lz] of WHEEL) {
      const x = P.x - P.tz * lx + P.tx * (lz - 3), z = P.z + P.tx * lx + P.tz * (lz - 3);
      assert(offRoad(x, z) <= 0, `車道壓到路緣 ${h.id}/${lane} s=${s.toFixed(1)}`);
    }
    laneSamples++;
  }
  if (lane >= 0 && b - a > 20) {
    const p = L.sample((a + b) / 2), got = locateCityLane(p.x, p.z, p.heading);
    assert(got && got.lane.id === L.id, `車道定位 ${L.id} → ${got?.lane.id}`);
  }
  lanes++;
}

restrictedLine(125, 100, 175, 100, '跨越雙黃實線');
for (const step of [0.03, 0.3, 2]) {
  let fines = 0;
  resetWheelTrace();
  function move(z) {
    const p = warp(145, z);
    checkWheelTrace({ ...p, h: warpH(145, z, Math.PI / 2) }, points => { assert.equal(points, -30); fines++; });
  }
  for (let z = 95; z <= 104; z += step) move(z);
  for (let n = 0; n < 600; n++) move(105);
  assert.equal(fines, 1);
  for (let z = 105; z >= 94; z -= step) move(z);
  assert.equal(fines, 1);
  move(102);
  assert.equal(fines, 2);
}
console.log({ nodes: NODES.length, edges: EDGES.length, halves: HALVES.length, blocks: BLOCKS.length, samples, errorMetres: error, angleRadians: angle, lanes, laneSamples });

// 大客車純追蹤開過路口：沿進口車道到停止線後再往前 delay 公尺開始轉，往外偏 swing 公尺（大車右轉先稍微往左帶），
// 前視距離 ld。出圓環與右轉一樣優先開進外側車道。任一組合四輪都沒壓上路緣就算開得過；回報最大餘裕（輪子離路緣最近的距離）與有沒有借用對向車道
const MAX_STEER = 0.85, WB = 6, DS = 0.2;
function drive(path, x, z, h, ld, guide = null) {
  let k = 0, margin = Infinity, borrow = 0, cut = 0;
  const end = path.at(-1);
  for (let step = 0; step < 4000; step++) {
    while (k < path.length - 1 && Math.hypot(path[k + 1][0] - x, path[k + 1][1] - z) < ld) k++;
    const [tx, tz] = path[k], a = Math.atan2(Math.sin(Math.atan2(tx - x, tz - z) - h), Math.cos(Math.atan2(tx - x, tz - z) - h));
    const d = Math.max(-MAX_STEER, Math.min(MAX_STEER, Math.atan2(2 * WB * Math.sin(a), Math.max(ld, Math.hypot(tx - x, tz - z)))));
    h += DS * Math.tan(d) / WB; x += Math.sin(h) * DS; z += Math.cos(h) * DS;
    const fx = Math.sin(h), fz = Math.cos(h);
    for (const [lx, lz] of WHEEL) margin = Math.min(margin, -offRoad(x + lx * fz + lz * fx, z - lx * fx + lz * fz));
    if (guide) for (const lx of [-1.25, 1.25]) cut = Math.min(cut, guideSide(guide, { x: x + lx * fz + 8.7 * fx, z: z - lx * fx + 8.7 * fz }));   // 車頭兩角（軸距 6＋前懸 2.7）
    if (margin < 0) return { ok: false, margin };
    if (k === path.length - 1 && Math.hypot(end[0] - x, end[1] - z) < 2) return { ok: true, margin, x, z, h, borrow, cut };
  }
  return { ok: false, margin };
}
function tryTurn(hin, hout, outerExit = false) {
  const turn = hin.to.rb ? 'rb' : turnOf(hin, hout);
  let inLane = hin.to.rb ? (rbExitNo(hin, hout) <= 1 ? hin.type.n - 1 : 0) : laneFor(hin, turn);
  if (inLane === -2) inLane = 0;
  const offIn = laneCenter(hin, inLane), stop = hin.stopS(false), s0 = Math.max(hin.sIn, inLane < 0 ? hin.ext.s0 - 15 : stop - 30);
  // 延伸車道：先在內側車道，沿漸縮段切進延伸車道
  const laneAt = (s) => inLane >= 0 ? offIn : s < hin.ext.s0 ? laneCenter(hin, 0) : s < hin.ext.s1 ? laneCenter(hin, 0) + (offIn - laneCenter(hin, 0)) * (s - hin.ext.s0) / (hin.ext.s1 - hin.ext.s0) : offIn;
  const outLanes = outerExit ? [hout.type.n - 1] : turn === 'R' || turn === 'rb' ? [hout.type.n - 1, ...[...Array(hout.type.n - 1).keys()].reverse()] : turn === 'L' ? [...Array(hout.type.n).keys()] : [Math.min(Math.max(inLane, 0), hout.type.n - 1)];
  let best = null;
  for (const outLane of outLanes) for (const delay of [0, 3, 6, 9]) for (const swing of turn === 'R' ? [0, -0.6, -1.2] : turn === 'L' ? [0, 0.5] : [0]) for (const ld of [5, 7, 9, 12]) {
    const path = [];
    for (let s = s0; s <= stop + delay; s += 1) { const t = Math.max(0, Math.min(1, (s - stop + 12) / 12)); const P = hin.P(s, laneAt(s) + swing * t); path.push([P.x, P.z]); }
    const offOut = laneCenter(hout, outLane), sTo = Math.min(hout.sIn + 3, hout.len / 2);
    path.push(...junctionPath(hin, offIn + swing, stop + delay, hout, offOut, sTo));
    for (let s = sTo + 1; s <= Math.min(sTo + 30, hout.stopS(false) - 6); s += 1) { const P = hout.P(s, offOut); path.push([P.x, P.z]); }
    const P0 = hin.P(s0, laneAt(s0)), r = drive(path, P0.x, P0.z, Math.atan2(P0.tx, P0.tz), ld, turn === 'L' ? leftGuide(hin) : null);
    if (r.ok && (!best || r.margin > best.margin)) best = { ...r, outLane, delay, swing, ld };
  }
  return { turn, inLane, best };
}
const failed = [];
for (const level of LEVELS.filter((l) => l.via)) {
  const hs = routeHalves(level.via), rows = [];
  for (let k = 0; k + 1 < hs.length; k++) {
    const { turn, inLane, best } = tryTurn(hs[k], hs[k + 1]);
    const at = `${hs[k].to.x.toFixed(0)},${hs[k].to.z.toFixed(0)}`;
    if (!best) failed.push(`${level.id} ${at} ${turn}`);
    else if (turn !== 'S') rows.push(`${at} ${turn} 車道${inLane}→${best.outLane} 晚轉${best.delay} 偏${best.swing} 餘裕${best.margin.toFixed(2)}${turn === 'L' && leftGuide(hs[k]) ? ' 切入內側' + (-best.cut).toFixed(2) : ''}`);
    if (best && best.cut < -1.5) failed.push(`${level.id} ${at} 左轉車頭切入導引線內側 ${(-best.cut).toFixed(2)} m（容許 1.5）`);
  }
  console.log(level.id, '轉彎（進口車道→出口車道、晚轉公尺、往外偏公尺、輪子離路緣最近公尺）');
  for (const r of rows) console.log('  ' + r);
}
assert.deepEqual(failed, [], '大客車轉不過去的路口');
// 建國路轉進重劃區一路的急右轉，南北向都須能從外側轉入外側車道。
const junction = NODES.find((n) => n.arms.some((a) => a.edge.code === 'V5') && n.arms.some((a) => a.edge.code === 'R1'));
for (const { in: h } of junction.arms.filter((a) => a.edge.code === 'V5')) {
  const exit = h.exits.find((e) => e.turn === 'R' && e.half.edge.code === 'R1');
  assert.ok(exit && tryTurn(h, exit.half, true).best, '建國路銳角右轉進重劃區一路');
}

// 圓環第一出口：每種進出車道組合都要走短弧，包含兩支路只差 34° 的方向。
for (const h of HALVES.filter(h => h.to.rb)) {
  const out = h.exits.find(e => rbExitNo(h, e.half) === 1).half;
  for (const a of h.type.lanes) for (const b of out.type.lanes) {
    const start = h.stopS() - 3, p = h.P(start, a);
    let x = p.x, z = p.z, length = 0;
    for (const [px, pz] of junctionPath(h, a, start, out, b, out.sIn + 3)) {
      length += Math.hypot(px - x, pz - z);
      x = px; z = pz;
    }
    assert.ok(length < 100, '圓環第一出口繞遠 ' + h.from.id + ' → ' + out.to.id);
  }
}

const east = hillAccess.outbound(), west = hillAccess.inbound();
assert.notEqual(east.id, west.id);
for (const lane of [east, west]) {
  const p = lane.sample(lane.length * 0.5);
  assert.equal(locateCityLane(p.x, p.z, p.heading).lane.id, lane.id);
  assert(lane.changeAllowed(lane.length * 0.5));
  assert.equal(lane.changeAllowed(lane.stop - 1), solidLen(lane.half) === 0);   // 只有分方向車道的進口最後一段雙白實線不能換道
}
console.log('ok')