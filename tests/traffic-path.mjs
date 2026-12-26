// node --test tests/traffic-path.mjs。獨立路口的車身掃掠，不包含前車、行人和避讓。
import test from 'node:test';
import assert from 'node:assert/strict';
import { STOP_LINE } from '../js/config.js';
import { HALVES, laneCenter, laneFor, laneAllows, isSolid, detour } from '../js/roadnet.js';
import { vehiclePath, pathIndex, pathTurn } from '../js/traffic-path.js';

test('從合法出口繞回錯過的站牌，終點與站牌同向', () => {
  for (const h of HALVES) {
    const path = detour(h, h);
    assert.ok(path?.length > 1, '無法繞回 ' + h.id);
    assert.equal(path.at(-1), h);
    for (let k = 1; k < path.length; k++) assert.ok(path[k - 1].exits.some((e) => e.half === path[k]));
  }
});

const vehicles = [
  ['car', 4.3, 1.9], ['taxi', 4.4, 1.9], ['truck', 5.2, 2],
  ['scooter', 1.9, 0.7, 'mid'], ['scooter', 1.9, 0.7, 'edge'], ['scooter', 1.9, 0.7, 'split'],
  ['scooter', 1.9, 0.7, 'inner'],   // 沒有待轉格、先靠內側再左轉
];
for (const [kind, len, w, pref] of vehicles) test([kind, pref].join(' ').trim() + ' 路口掃掠', () => {
  const bike = kind === 'scooter';
  function offset(h, lane) {
    if (!bike) return laneCenter(h, lane);
    if (pref === 'inner' && h.type.name !== 'L') return h.type.lanes[0];
    if (pref === 'split' && h.type.n > 1) return h.type.bounds.at(-2) + 0.6;
    return pref === 'mid' ? h.type.lanes.at(-1) : h.type.half - 1.15;
  }
  for (const h of HALVES) for (const { half: out, turn } of h.exits) {
    if (bike && turn === 'L' && (h.turnBox || h.type.name === 'L') || pref === 'inner' && turn !== 'L') continue;
    const nearest = (r, v) => r.type.lanes.reduce((a, b) => (Math.abs(b - v) < Math.abs(a - v) ? b : a));
    const lane = pref === 'inner' ? 0 : bike ? h.type.n - 1 : laneFor(h, turn) === -2 ? 0 : laneFor(h, turn);
    const off = offset(h, lane), dest = offset(out, turn === 'R' ? out.type.n - 1 : turn === 'L' ? 0 : lane);
    const s = h.stopBase(bike, lane) - 1.6 - len / 2, p = h.P(s, off);
    const car = { kind, len, w, hf: h, lane, s, off, x: p.x, z: p.z, fx: p.tx, fz: p.tz, turn };
    const path = vehiclePath(car, out, dest, Math.min(out.sIn + 3, out.len / 2));
    let angle = Math.atan2(p.tx, p.tz), index = 0, arrived = false;
    const aim = {};
    const where = h.id + ' → ' + out.id;
    for (let k = 0; k < 2000; k++) {
      index = pathIndex(path, index, car.x, car.z, car, aim);
      const dx = path[index][0] - car.x, dz = path[index][1] - car.z;
      if (index === path.length - 1 && Math.hypot(dx, dz) < 2.5) { arrived = true; break; }
      angle += pathTurn(car, aim.x - car.x, aim.z - car.z, 0.15, k * 0.15);
      const fx = car.fx = Math.sin(angle), fz = car.fz = Math.cos(angle);
      car.x += fx * 0.15; car.z += fz * 0.15;
      for (const i of [-1, 0, 1]) for (const j of [-1, 1]) {
        const x = car.x + fx * i * len / 2 - fz * j * w / 2;
        const z = car.z + fz * i * len / 2 + fx * j * w / 2;
        assert.ok(!isSolid(x, z), where + ' 路緣');
        const a = h.project(x, z), b = out.project(x, z);
        if (Math.abs(a.lat) <= h.type.half && a.s < h.stopS(bike, lane) + h.xs(a.lat))
          assert.ok(Math.abs(a.lat - (bike ? nearest(h, off) : off)) <= 1.7, where + ' 進口');
        if (Math.abs(b.lat) <= out.type.half && b.s > out.sIn + (out.from.xwalk ? STOP_LINE : 0.8) + out.xin(b.lat))
          assert.ok(Math.abs(b.lat - (bike ? nearest(out, dest) : dest)) <= 1.7, where + ' 出口');
      }
    }
    assert.ok(arrived, where + ' 未出路口');
  }
});

test('路口快取命中後，待轉車出發仍有軌跡', () => {
  // 先以一般轉彎寫入 bestHandleCache，再讓同一路線的車從待轉區出發。
  for (const [kind, len, w] of [['car', 4.3, 1.9], ['scooter', 1.9, 0.7]]) for (const h of HALVES) for (const { half: out, turn } of h.exits) {
    const bike = kind === 'scooter', lane = bike ? h.type.n - 1 : Math.max(0, laneFor(h, turn));
    const off = laneCenter(h, lane), dest = laneCenter(out, turn === 'R' ? out.type.n - 1 : 0);
    const s = h.stopBase(bike, lane) - 0.6 - len / 2, p = h.P(s, off), q = h.P(h.sOut, off), z = out.P(out.sIn, dest);
    const car = { kind, len, w, hf: h, lane, s, ts0: s, off, x: p.x, z: p.z, fx: p.tx, fz: p.tz, turn, phase: 0 };
    const waiting = { ...car, x: q.x, z: q.z, fx: z.tx, fz: z.tz, phase: 3 };
    for (const [c, preview] of [[car, true], [car, false], [waiting, false], [car, false]]) {
      const path = vehiclePath(c, out, dest, Math.min(out.sIn + 3, out.len / 2), preview);
      assert.ok(path?.length && path.flat().every(Number.isFinite), kind + ' ' + h.id + ' → ' + out.id + ' phase ' + c.phase);
    }
  }
});

test('對向直行的內側車道在路口裡不會靠太近', () => {
  const route = (h, out, len) => {
    const off = laneCenter(h, 0), s = h.stopBase(false, 0) - 0.6 - len / 2, p = h.P(s, off);
    return vehiclePath({ kind: 'car', len, w: 2, hf: h, lane: 0, s, ts0: s, off, x: p.x, z: p.z, fx: p.tx, fz: p.tz, turn: null, phase: 0 },
      out, laneCenter(out, 0), Math.min(out.sIn + 3, out.len / 2));
  };
  let pairs = 0;
  for (const h of HALVES) for (const { half: out, turn } of h.to.rb ? [] : h.exits) {
    const back = out.rev;
    if (turn !== 'S' || back.id < h.id || !back.exits.some((e) => e.half === h.rev && e.turn === 'S')) continue;
    if (!laneAllows(h, 0, 'S') || !laneAllows(back, 0, 'S')) continue;
    const other = route(back, h.rev, 5.2);
    const near = Math.min(...route(h, out, 4.3).map(([x, z]) => Math.min(...other.map((q) => Math.hypot(q[0] - x, q[1] - z)))));
    pairs++;
    assert.ok(near > 3, `路口 ${h.to.id} 的 ${h.id} 與 ${back.id} 只隔 ${near.toFixed(2)} m`);   // 貨車寬 2 m，兩車之間還要 0.45 m
  }
  assert.ok(pairs > 30);
});

test('前視點越過取樣點時連續，抵達終點不外插', () => {
  const path = [[0, 0], [0, 2], [3, 6]], car = { kind: 'scooter', fx: 0, fz: 1 };
  const before = {}, after = {};
  const i = pathIndex(path, 0, 0, 0.9999, car, before);
  assert.equal(pathIndex(path, i, 0, 1.0001, car, after), 2);
  assert.ok(Math.hypot(after.x - before.x, after.z - before.z) < 0.0003);
  assert.ok(Math.abs(Math.hypot(after.x, after.z - 1.0001) - 1) < 1e-8);
  pathIndex(path, 2, 2.9, 5.9, car, after);
  assert.deepEqual(after, { x: 3, z: 6 });
});