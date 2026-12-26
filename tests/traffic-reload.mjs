// node --test tests/traffic-reload.mjs。重複載入關卡（重新開始、切換環境條件、換關）後，Worker 不可留下上一輪的車。
// 2026-12-26 #37：空間格第二次清除失效、待轉格沒有釋放，看不見的舊車擋路，換幾次環境後全城停住。
import test from 'node:test';
import assert from 'node:assert/strict';
import { HALVES } from '../js/roadnet.js';
import { SNAP_BYTES, BUS_FLOATS } from '../js/sim-layout.js';

let last = null;
globalThis.self = globalThis;
globalThis.postMessage = (m) => { last = m; };
await import('../js/sim-worker.js');

let seed = 37;
Math.random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
const bus = new Float32Array(BUS_FLOATS);
bus[0] = bus[1] = bus[6] = bus[7] = 150; bus[9] = 1; bus[14] = -3; bus[15] = 9;

function fleet() {
  let id = 1;
  return HALVES.filter((h) => h.len > 60 && h.exits.length).map((h) => {
    const bike = id % 2, len = bike ? 1.9 : 4.3, lane = h.type.n - 1, off = bike ? h.type.half - 1.15 : h.type.lanes[lane];
    const s = h.sIn + 20, p = h.P(s, off), ex = h.exits.find((e) => e.turn === 'L') ?? h.exits[0];
    const ts = h.stopS(!!bike, lane) - 0.6 - len / 2, ts0 = Math.max(ts, h.stopBase(!!bike, lane) - 0.6 - len / 2), t = h.P(ts, off);
    return { id: id++, kind: bike ? 'scooter' : 'car', w: bike ? 0.7 : 1.9, len, acc: 2.2, vmax: 11, parked: false, active: true,
      x: p.x, z: p.z, h: Math.atan2(p.tx, p.tz), v: 5, phase: 0, hfId: h.id, nextId: ex.half.id, hinId: -1, nodeId: -1, lwHId: -1,
      lwHold: false, leftGap: 0, turn: ex.turn === 'S' ? null : ex.turn, twoStage: ex.turn === 'L' && !!bike && !!h.turnBox,
      s, lat: off, off, lane, wantLane: lane, tx: t.x, tz: t.z, ts, ts0, changeAt: 40, path: null, pi: 0, go: false, pref: 'edge', roll: 0,
      wx: 0, wz: 0, wry: 0, elevation: 0, pitch: 0, bank: 0 };
  });
}

test('連續載入五次，空間格與待轉格只有這一輪的車', () => {
  const buf = new ArrayBuffer(SNAP_BYTES);
  let time = 0, seated = 0;
  self.onmessage({ data: { type: 'world', obstacles: [] } });
  for (let round = 0; round < 5; round++) {
    self.onmessage({ data: { type: 'level', epoch: round, school: false, range: 1200, cars: fleet(), peds: [], bus, grip: 1 } });
    for (let k = 0; k < 400; k++) {
      time += 0.1; bus[11] = time; bus[12] = 6;
      self.onmessage({ data: { type: 'step', epoch: round, bus, buf } });
    }
    self.onmessage({ data: { type: 'diag' } });
    const live = new Set(last.cars);
    for (const grid of [last.carGrid16, last.carGrid32]) {
      const all = grid.cells.flatMap((c) => c ?? []);
      assert.equal(all.filter((c) => !live.has(c)).length, 0, `第 ${round + 1} 次載入，空間格有舊車`);
      assert.equal(all.length, live.size, `第 ${round + 1} 次載入，空間格漏車`);
    }
    for (const h of HALVES) for (const s of h.turnBox?.slots ?? []) if (s.occ) { seated++; assert.ok(live.has(s.occ), `第 ${round + 1} 次載入，待轉格被舊車占住`); }
  }
  assert.ok(seated > 0, '沒有機車用到待轉格，測不到');
});