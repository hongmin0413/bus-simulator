// Node：node tests/city-roads.mjs。使用遊戲本身的道路、車道與車輪掃掠判定。
import assert from 'node:assert/strict';
// 關卡模組載入時會建立選單；幾何測試僅需接收選單節點。
const element = () => ({ dataset: {}, append() {} });
globalThis.document = { getElementById: element, createElement: element };
const { LEVELS } = await import('../js/levels.js');
import { EAST, SOUTH, warp, unwarp, warpH, unwarpH, nodeOf, ownRoad, hasStreet, onRoad, rightOf } from '../js/config.js';
import { cityLane, locateCityLane, hillAccess } from '../js/city-lanes.js';
import { restrictedLine, resetWheelTrace, checkWheelTrace } from '../js/road-markings.js';
let error = 0, angle = 0, samples = 0, lanes = 0;
for (let x = -20; x <= 620; x += 2) for (let z = -20; z <= 620; z += 2) {
  const world = warp(x, z), p = unwarp(world.x, world.z), h = (x + z) / 60;
  error = Math.max(error, Math.hypot(x - p.x, z - p.z));
  angle = Math.max(angle, Math.abs(Math.sin(unwarpH(x, z, warpH(x, z, h)) - h)));
  samples++;
}
assert(error < 1e-8 && angle < 1e-8);
for (const nodes of [EAST, SOUTH]) for (let x = -40; x <= 640; x++) {
  const nearest = Math.min(...nodes.map(v => Math.abs(x - v)));
  assert.equal(Math.abs(nodes[nodeOf(x, nodes)] - x), nearest);
}
for (let i = 0; i <= 6; i++) for (let j = 0; j <= 6; j++) {
  for (const d of [{x:1,z:0},{x:-1,z:0},{x:0,z:1},{x:0,z:-1}]) {
    if (!hasStreet(i,j,d)) continue;
    const road = ownRoad(d, i, j);
    for (let k = 0; k < road.n; k++) {
      const lane = cityLane(i, j, d, k), p = lane.sample(lane.stop);
      assert(Number.isFinite(p.curvature) && lane.width > 2.5 && lane.directions().length);
      assert.equal(p.grade, 0);
      lanes++;
    }
  }
}
restrictedLine(125, 100, 175, 100, '跨越雙黃實線');
for (const step of [0.03, 0.3, 2]) {
  let fines = 0;
  resetWheelTrace();
  function move(z) {
    const p = warp(145, z);
    checkWheelTrace({ ...p, h: warpH(145, z, Math.PI / 2) }, points => {assert.equal(points, -30); fines++;});
  }
  for (let z = 95; z <= 104; z += step) move(z);
  for (let n = 0; n < 600; n++) move(105);
  assert.equal(fines, 1);
  for (let z = 105; z >= 94; z -= step) move(z);
  assert.equal(fines, 1);
  move(102);
  assert.equal(fines, 2);
}
console.log({ samples, errorMetres: error, angleRadians: angle, lanes, sweepStepMetres: [0.03, 0.3, 2] });

// 以後軸的切線圓弧掃過車身四角；轉彎前後的車道取自關卡實際方向。
for (const level of LEVELS.slice(1)) {
  const turns = [];
  for (let k = 0; k < level.nodes.length; k++) {
    const [i, j] = level.nodes[k], prev = level.nodes.at(k - 1), next = level.nodes[(k + 1) % level.nodes.length];
    const d = { x: Math.sign(i-prev[0]), z: Math.sign(j-prev[1]) };
    const n = { x: Math.sign(next[0]-i), z: Math.sign(next[1]-j) };
    const ri = rightOf(d), ro = rightOf(n), left = d.x*n.z - d.z*n.x < 0;
    const entry = ownRoad(d,i,j).lanes.at(left ? 0 : -1), exit = ownRoad(n,i,j).lanes.at(left ? 0 : -1);
    const cornerX = EAST[i] + ri.x * entry + ro.x * exit, cornerZ = SOUTH[j] + ri.z * entry + ro.z * exit;
    let found = 0;
    for (let radius = 9; radius <= 24 && !found; radius += 0.5) {
      let safe = true;
      for (let sample = 0; sample <= 90 && safe; sample++) {
        const t = sample * Math.PI / 180, a = radius * (Math.sin(t) - 1), b = radius * (1 - Math.cos(t));
        const gx = cornerX + d.x*a + n.x*b, gz = cornerZ + d.z*a + n.z*b, rear = warp(gx,gz);
        const h = warpH(gx,gz,Math.atan2(d.x*Math.cos(t)+n.x*Math.sin(t), d.z*Math.cos(t)+n.z*Math.sin(t)));
        for (const ax of [-3.3, 0, 6, 8.7]) for (const side of [-1.25,1.25]) {
          const p = unwarp(rear.x + ax*Math.sin(h) + side*Math.cos(h), rear.z + ax*Math.cos(h) - side*Math.sin(h));
          if (!onRoad(p.x,p.z)) safe = false;
        }
      }
      if (safe) found = radius;
    }
    assert(found, level.id + ' 路口掃掠 ' + i + ',' + j);
    turns.push(found);
  }
  console.log(level.id, '依站序轉角可用半徑（m）', turns);
}
const east = hillAccess.outbound(), west = hillAccess.inbound();
assert.notEqual(east.id, west.id);
for (const lane of [east, west]) {
  const p = lane.sample(lane.length * 0.5);
  assert.equal(locateCityLane(p.x, p.z, p.heading).lane.id, lane.id);
  assert(lane.changeAllowed(lane.length * 0.5));
  assert(!lane.changeAllowed(lane.stop - 1));
}