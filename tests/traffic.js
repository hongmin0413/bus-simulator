// 在獨立遊戲分頁執行 (await import('./tests/traffic.js')).all() 跑全部回歸，或單獨呼叫 contacts()、benchmark() 等。
import { resetTraffic, resetPedIndex, updateCars, addTrafficCar, stopTargets, buildMesh, STATS } from '../js/traffic.js';
import { resetPeds } from '../js/peds.js';
import { app, placeBusAt } from '../js/state.js';
import { seeded } from './helpers.js';

const patterns = [[4], [3], [2], [1], [1, 3, 2]];

export async function wheelMotion() {
  const sim = window.__sim, random = Math.random;
  const { wheelRadius } = await import('../js/vehicle-model.js');
  try {
    await sim.startLevel(4);
    Math.random = seeded(77);
    resetPeds(0);
    resetTraffic({ cars: 50, scooters: 10, range: 2000 });
    const checked = [];
    for (const kind of Object.keys(wheelRadius)) {
      const c = sim.cars.find(o => o.kind === kind && o.ts - o.s > 35);
      if (!c) throw Error('缺少測試車 ' + kind);
      for (const v of [4, 0, -1]) {
        const { wx, wz, roll = 0 } = c;
        c.v = v;
        c.parked = !v;
        c.backT = v < 0 ? 1 : 0;
        sim.step(1);
        const distance = Math.hypot(c.wx - wx, c.wz - wz);
        const angle = roll + Math.sign(v) * distance / wheelRadius[kind];
        if (!!distance !== !!v || Math.abs(c.rollCos - Math.cos(angle)) > 1e-6 ||
            Math.abs(c.rollSin - Math.sin(angle)) > 1e-6 || !Number.isFinite(c.rollCos + c.rollSin))
          throw Error('車輪轉動錯誤 ' + kind + ' ' + v);
      }
      checked.push(kind);
    }
    return checked;
  } finally { Math.random = random; }
}

export async function contacts() {
  const sim = window.__sim, random = Math.random, rows = [];
  try {
    for (const scenario of ['離去', '靜止', '倒車', '斜向']) {
      const moving = scenario === '離去';
      let reference;
      for (const pattern of patterns) {
        await sim.startLevel(4);
        resetPeds(0);
        // 車要離路口夠遠（不會開沒幾公尺就停下等紅燈被公車追撞）：從種子 41 往後找第一個合適的
        for (let seed = 41; ; seed++) {
          Math.random = seeded(seed);
          resetTraffic({ cars: 1, range: 1000 });
          const c = sim.cars[0];
          if (c && c.hf.stopS(false) - c.s > 45) break;
        }
        const car = sim.cars[0];
        const heading = car.h + (scenario === '倒車' ? Math.PI : scenario === '斜向' ? 0.2 : 0);
        placeBusAt(car.x - Math.sin(car.h) * 9.2, car.z - Math.cos(car.h) * 9.2, heading);
        car.parked = !moving;
        car.v = moving ? 11 : 0;
        car.vmax = 13;
        sim.bus.hand = false;
        sim.bus.v = scenario === '倒車' ? -5 : 10;
        sim.bus.lastHit = null;
        sim.app.time = 0;
        updateCars(0);
        const { x, z } = sim.bus;
        for (let i = 0, steps = 0; steps < 60; i++) {
          const count = Math.min(pattern[i % pattern.length], 60 - steps);
          sim.advanceFrame(count / 60);
          steps += count;
        }
        const distance = Math.hypot(sim.bus.x - x, sim.bus.z - z);
        if (Boolean(sim.bus.lastHit) === moving || Math.abs(distance - (reference ?? distance)) > 0.001) {
          throw Error(JSON.stringify({ scenario, pattern, distance, hit: sim.bus.lastHit }));
        }
        reference = distance;
        rows.push({ scenario, pattern, distance });
      }
    }
    return rows;
  } finally { Math.random = random; }
}

export async function benchmark(frames = 600) {
  const sim = window.__sim, random = Math.random, samples = [];
  try {
    Math.random = seeded(1614);
    await sim.startLevel(4);
    sim.app.time = 0;
    for (let i = -100; i < frames; i++) {
      const start = performance.now();
      sim.advanceFrame(0.05);
      if (i >= 0) samples.push(performance.now() - start);
    }
    samples.sort((a, b) => a - b);
    return { frames, cars: sim.cars.length, peds: sim.peds.length,
      mean: samples.reduce((a, b) => a + b) / frames,
      percentiles: [0.5, 0.95, 0.99].map(p => samples[Math.ceil(frames * p) - 1]) };
  } finally { Math.random = random; }
}

export async function crossings() {
  const sim = window.__sim, random = Math.random, rows = [];
  const { carBody, roadBody } = await import('../js/traffic.js');
  const { SHAPES, gap } = await import('../js/collide.js');
  try {
    // 最後一組模擬被後車喚醒的遠方貨車。行人在更新範圍外，仍須走完正在被讓行的斑馬線。
    for (const [lead, speed, far] of [[0.9, 0], [10, 13], [18, 13], [6, 0, true]]) {
      for (const [count] of patterns.slice(0, 4)) {
        await sim.startLevel(4);
        Math.random = seeded(41);
        resetPeds(0);
        resetTraffic({ cars: 1, range: 1000 });
        resetPeds(1, far ? 1 : 1000);
        const car = sim.cars[0], ped = sim.peds[0], fx = Math.sin(car.h), fz = Math.cos(car.h);
        const back = far ? 60 : 20;
        placeBusAt(car.x - back * fx, car.z - back * fz, car.h);
        Object.assign(ped, { cx: car.x + fx * lead, cz: car.z + fz * lead,
          px: -fz, pz: fx, ux: fx, uz: fz, s: -2, off: 0, offT: 0, home: 0,
          half: 6, edge: 7, edgeR: 7, edgeL: 7, dir: 1, walking: true, speed: 1.7 });
        ped.x = ped.cx + ped.px * ped.s;
        ped.z = ped.cz + ped.pz * ped.s;
        resetPedIndex();
        car.v = speed;
        sim.app.time = 0;
        updateCars(0);
        let minGap = Infinity;
        for (let steps = 0; steps < 720 && ped.walking; steps += count) {
          sim.advanceFrame(count / 60);
          minGap = Math.min(minGap, gap(carBody(car), roadBody(SHAPES.ped, ped.x, ped.z, Math.atan2(ped.px, ped.pz))));
        }
        if (ped.walking || minGap < 0 || !sim.cars.includes(car)) throw Error(JSON.stringify({ lead, count, minGap, progress: ped.s }));
        rows.push({ lead, fps: 60 / count, minGap });
      }
    }
    return rows;
  } finally { Math.random = random; }
}

export async function respawns() {
  const sim = window.__sim, random = Math.random;
  const { carsNear } = await import('../js/traffic.js');
  await sim.startLevel(4);
  // 山路固定車流另外生成，也不參與 unjam，只驗市區車。
  const city = () => sim.cars.filter(c => c.hillS == null);
  try {
    resetPeds(0);
    Math.random = () => 0;
    resetTraffic({ cars: 3, scooters: 3, range: 1000 });
    const car = sim.cars[0];
    if (!car || STATS.pending !== 4) throw Error('未重現生成位置不足');
    placeBusAt(car.x - 20, car.z, car.h);
    for (const c of city()) c.backAt = { x: c.x, z: c.z, n: 3 };
    for (let i = 0; i < 20; i++) sim.advanceFrame(0.05);
    if (city().length || STATS.pending !== 6 || !STATS.failures || [...carsNear(car.x, car.z, 5)].includes(car)) {
      throw Error('舊車或待補數量錯誤');
    }
    Math.random = seeded(1614);
    // 啟用範圍涵蓋整張地圖，範圍外找不到位置，連續失敗 5 次後退回 45 m
    for (let i = 0; i < 120; i++) {
      const count = sim.cars.length;
      sim.advanceFrame(0.05);
      if (sim.cars.length - count > 1) throw Error('集中補車');
    }
    if (STATS.pending || ['taxi', 'scooter'].some(kind => city().filter(c => c.kind === kind).length !== 3)) {
      throw Error('車種或數量未恢復');
    }
    Math.random = () => 0;
    resetTraffic({ cars: 4, range: 1000 });
    if (!STATS.pending) throw Error('未建立跨關測例');
    sim.loadLevel(0);
    if (STATS.pending || sim.cars.length || [...carsNear(car.x, car.z, 1000)].length) throw Error('切關後仍有舊車');
    return true;
  } finally { Math.random = random; }
}

export async function indexes() {
  const sim = window.__sim, sample = seeded(16);
  const { carsNear, pedsNear, polesNear } = await import('../js/traffic.js');
  const { OBSTACLES } = await import('../js/world.js');
  const lists = [[sim.cars, carsNear, 26], [sim.peds, pedsNear, 10], [OBSTACLES, polesNear, 10]];
  let checks = 0;
  for (const level of [3, 0, 2, 3]) {
    await sim.startLevel(level);
    for (let i = 0; i < 80; i++) {
      sim.advanceFrame(0.05);
      for (const [all, query, reach] of lists) {
        const actor = all[Math.floor(sample() * all.length)] || sim.bg;
        const x = actor.x + (sample() - 0.5) * 32, z = actor.z + (sample() - 0.5) * 32;
        const linear = all.filter(o => Math.abs(x - o.x) <= reach && Math.abs(z - o.z) <= reach);
        const found = new Set(query(x, z, reach));
        if (found.size !== linear.length || linear.some(o => !found.has(o))) throw Error('分桶與完整掃描不符');
        checks++;
      }
    }
  }
  return checks;
}

// 第 4 關（啟用範圍 120 m）清掉公車附近的車，補回的車要生在範圍外、不可見
export async function hiddenRespawns() {
  const sim = window.__sim, random = Math.random;
  const { act } = await import('../js/traffic.js');
  try {
    Math.random = seeded(1614);
    await sim.startLevel(4);
    const before = new Set(sim.cars), near = act.filter(c => !c.parked)
      .sort((a, b) => Math.hypot(a.x - sim.bg.x, a.z - sim.bg.z) - Math.hypot(b.x - sim.bg.x, b.z - sim.bg.z)).slice(0, 3);
    if (near.length < 3) throw Error('附近車輛不足');
    let removed = 0, added = 0, closest = Infinity;
    for (let i = 0; i < 200 && (removed < 3 || STATS.pending); i++) {
      for (const c of near) if (sim.cars.includes(c)) c.backAt = { x: c.x, z: c.z, n: 3 };
      sim.advanceFrame(0.05);
      removed = near.filter(c => !sim.cars.includes(c)).length;
      for (const c of sim.cars) {
        if (before.has(c)) continue;
        before.add(c); added++;
        const distance = Math.hypot(c.x - sim.bg.x, c.z - sim.bg.z);
        closest = Math.min(closest, distance);
        if (distance < 120 || c.mesh.visible) throw Error('補車出現在玩家可見範圍：' + distance.toFixed(1));
      }
    }
    if (removed < 3 || added < 3 || STATS.pending) throw Error('未完成清除或補車');
    return { removed, added, closest };
  } finally { Math.random = random; }
}

// bodyHit 用公車格子座標 29 m 查車輛，再以世界座標 16 m 粗篩。確認通過粗篩的車都在 29 m 內（含總站公車與道路彎曲偏移）
export async function bodyReach() {
  const sim = window.__sim, sample = seeded(29);
  const { dims } = await import('../js/config.js');
  let worst = 0, checks = 0;
  for (const level of [3, 2]) {
    await sim.startLevel(level);
    const targets = [...sim.cars, { x: sim.bg.x, z: sim.bg.z }];
    for (let k = 0; k < 600; k++) {
      const t = targets[Math.floor(sample() * targets.length)];
      placeBusAt(t.x + (sample() - 0.5) * 40, t.z + (sample() - 0.5) * 40, sample() * Math.PI * 2);
      const ox = sim.bus.x + Math.sin(sim.bus.h) * dims.mid, oz = sim.bus.z + Math.cos(sim.bus.h) * dims.mid;
      for (const c of sim.cars) {
        if (Math.abs(c.mesh.position.x - ox) > 16 || Math.abs(c.mesh.position.z - oz) > 16) continue;
        worst = Math.max(worst, Math.abs(c.x - sim.bg.x), Math.abs(c.z - sim.bg.z));
        checks++;
      }
    }
  }
  if (worst > 29) throw Error('查詢範圍不足：' + worst.toFixed(2));
  return { checks, worst };
}

// 第 4 關公車停在總站 120 秒：範圍內的車不可被範圍外凍結的車擋住超過 3 秒；統計各原因的清除數
export async function frozenBlockers() {
  const sim = window.__sim, random = Math.random;
  const { act } = await import('../js/traffic.js');
  try {
    await sim.startLevel(4);
    Math.random = seeded(1614);
    sim.loadLevel(4);
    const waited = new Map(), removed = { stuck: 0, mutual: 0, other: 0 };
    let previous = new Map(), worst = 0;
    for (let i = 0; i < 2400; i++) {
      sim.advanceFrame(0.05);
      const now = new Set(sim.cars);
      for (const [c, state] of previous) if (!now.has(c)) removed[state]++;
      previous = new Map();
      for (const c of act) {
        if (c.parked) continue;
        const b = c.blockBy, frozen = b && b !== true && !b.active;
        const time = frozen && c.v < 0.2 ? (waited.get(c) || 0) + 0.05 : 0;
        waited.set(c, time);
        worst = Math.max(worst, time);
        previous.set(c, c.stuckT >= 14 ? 'stuck' : c.blockT > 6 ? 'mutual' : 'other');
      }
    }
    if (worst > 3) throw Error('被凍結車輛擋住 ' + worst.toFixed(1) + ' 秒');
    return { worst, removed };
  } finally { Math.random = random; }
}

// 禁行機車：大道（TYPES.L／N）在路段上的機車車身不能進到最外側以外的車道（路面畫了黃色禁行機車）。回報取樣數與最深越界
export async function noScooterLanes(frames = 1200) {
  const sim = window.__sim, random = Math.random;
  try {
    Math.random = seeded(2718);
    await sim.startLevel(4);
    sim.app.time = 0;
    let samples = 0, worst = 0;
    for (let i = 0; i < frames; i++) {
      sim.advanceFrame(0.05);
      for (const c of sim.cars) {
        if (c.kind !== 'scooter' || c.phase !== 0 || c.hf.type.name !== 'L' || c.s < c.hf.sIn + 3 || c.s > c.hf.sOut) continue;
        samples++;
        worst = Math.max(worst, c.hf.type.bounds[c.hf.type.n - 1] - (c.lat - c.w / 2));
      }
    }
    if (!samples || worst > 0) throw Error(JSON.stringify({ samples, worst }));
    return { samples, worst };
  } finally { Math.random = random; }
}

// 獨立分頁停用主迴圈，依序跑種子 41～50。把玩家放在中心島，避免干擾車流。
export async function roundabout(seed, seconds = 300) {
  const sim = window.__sim, random = Math.random, blocked = new Set();
  let previous = new Set(), passed = 0, stopped = 0, approach = 0;
  try {
    Math.random = seeded(seed);
    await sim.startLevel(4);
    const { x, z } = sim.net.RB;
    placeBusAt(x, z, 0);
    for (let i = 0; i < seconds; i++) {
      sim.step(60);
      const current = new Set();
      for (const c of sim.cars) {
        if (!c.active || c.parked) continue;
        const radius = Math.hypot(c.x - x, c.z - z);
        if (radius > 65) continue;
        if (c.phase === 1 && c.node.rb) current.add(c);
        else if (previous.has(c) && c.hf.from.rb) passed++;
        if (c.v >= 0.2) continue;
        if (radius < 44) stopped++;
        else if (c.hf.to.rb) approach++;
        if (c.blockT > 2) blocked.add(c);
      }
      previous = current;
    }
    return { seed, passed, stopped, approach, blocked: blocked.size };
  } finally { Math.random = random; }
}

// 每個有號誌的路口各看 80 秒（公車停在附近路外，不擋車）：路口裡停住多久、有沒有繞成一圈互相擋住、有沒有車在路段上掉頭繞圈
// （2026-12-07 使用者截圖互卡：綠燈但路口不能進時，車衝過停等點又回頭瞄準它，在路口裡繞圈橫著頂住號誌桿與別台車）
// 前車一路往前找，看排隊的頭是誰、在等什麼
function leadsOf(c) {
  const out = [];
  for (let o = c.lead; o && out.length < 12; o = o.lead) {
    out.push({ id: o.id, kind: o.kind, phase: o.phase, active: o.active, speed: o.v, pos: [o.x, o.z], waiting: o.waiting, turn: o.turn, leftGap: o.leftGap, blockedBy: o.blockBy?.id ?? o.blockBy, stuckT: o.stuckT });
    if (o === c || out.some((v, i) => i < out.length - 1 && v.id === o.id)) break;
  }
  return out;
}
// weather 用 rain 時煞車、跟車距離與晴天不同，卡住的地方也不同，兩種都要跑
export async function junctionJams(frames = 1600, seed = 77, weather = 'clear') {
  const sim = window.__sim, random = Math.random;
  const { act } = await import('../js/traffic.js'), R = await import('../js/roadnet.js'), P = await import('../js/peds.js');
  try {
    const when = { time: 'day', weather };
    await sim.startLevel(4, when);
    Math.random = seeded(seed);
    sim.loadLevel(4, false, when);
    let worst = 0, worstAt = '', long = 0, cycles = 0, uturns = 0;
    const samples = [], timeouts = [], startTime = app.time;
    for (const n of R.NODES.filter((x) => x.signal && !x.rb)) {
      // 公車停在路外：沿各路臂往外找，整台車（前後 7 公尺、左右 2 公尺）離路面都至少 2 公尺的位置
      let spot = null;
      for (const h of R.HALVES.filter((x) => x.to === n)) for (let back = 45; !spot && back >= 15; back -= 10) for (const lat of [8, 12, 16]) {
        const P = h.P(Math.max(h.sIn + 2, h.sOut - back), h.type.half + lat), r = { x: -P.tz, z: P.tx };
        if ([-7, 0, 7].every((f) => [-2, 2].every((w) => R.offRoad(P.x + P.tx * f + r.x * w, P.z + P.tz * f + r.z * w) > 2))) { spot = P; break; }
      }
      if (!spot) throw Error('找不到路外停公車的位置：' + n.id);
      placeBusAt(spot.x, spot.z, Math.atan2(spot.tx, spot.tz));   // placeBusAt 吃道路平面座標（裡面自己 warp）
      sim.bus.v = 0; sim.bus.hand = true;
      const still = new Map(), seen = new Set(), turned = new Set();
      for (let i = 0; i < frames; i++) {
        sim.advanceFrame(0.05);
        if (i % 10) continue;
        for (const c of act) {
          if (c.parked || !c.active) { still.delete(c); continue; }   // 公車 range 外的車凍結不動，不算
          if (c.phase === 0 && c.kind !== 'scooter' && c.turn === 'L' && c.hf.leftRule === 'ded' && c.wantLane !== 0)
            throw Error(`進口 ${c.hf.id} 的左轉車 ${c.id} 計畫在車道 ${c.wantLane} 等燈，應進內側專用道`);
          const t = c.phase === 1 && c.v < 0.1 ? (still.get(c) || 0) + 0.5 : 0;
          still.set(c, t);
          // 20 秒樣本可能被其他車用完。超過門檻時獨立留下當下狀態，座標不一定是路口中心。
          if (t === 40.5) {
            const chain = [];
            let o = c;
            while (o && o !== true && chain.length < 8) {
              chain.push({ id: o.id, kind: o.kind, phase: o.phase, active: o.active, waiting: o.waiting,
                pos: [o.x, o.z], speed: o.v, blockedBy: o.blockBy?.id ?? o.blockBy, blockT: o.blockT,
                turn: o.turn, twoStage: !!o.twoStage, leftWait: !!o.lwHold,
                signal: o.phase === 0 && o.hf?.signal ? R.phaseState(o.hf.to.cls, o.hf.armIn.group, app.time,
                  o.turn === 'L' && !o.twoStage && R.protectedLeft(o.hf)) : null,
                hold: o.hold, exitHold: o.sigHold, windowHold: o.windowHold, react: o.react,
                leads: leadsOf(o) });
              o = o.blockBy;
              if (chain.some(v => v.id === o?.id)) break;
            }
            const nearby = P.peds.filter(p => Math.hypot(p.x - c.x, p.z - c.z) < 10)
              .map(p => ({ pos: [p.x, p.z], walking: p.walking, waitingFor: p.waitingFor?.id, yieldedTo: p.yieldedTo }));
            timeouts.push({ startTime, time: app.time, observed: n.id, node: c.node?.id, from: c.hin?.id,
              to: c.hf.id, turn: c.turn, pathIndex: c.pi, target: c.path?.[c.pi], chain, nearby });
          }
          if (t > worst) { worst = t; worstAt = `(${c.x.toFixed(0)},${c.z.toFixed(0)}) ${c.kind}`; }
          if (t === 20) { long++; if (samples.length < 8) samples.push(`${c.id} ${c.kind} (${c.x.toFixed(0)},${c.z.toFixed(0)}) turn=${c.turn} wait=${c.waiting} by=${c.blockBy?.id ?? c.blockBy} peds=${P.peds.filter((p) => Math.hypot(p.x - c.x, p.z - c.z) < 8).map((p) => `${p.walking ? '走' : '站'}${p.waitingFor ? '等' + (p.waitingFor.id ?? '公車') : ''}`).join('/')}`); }
          if (c.phase === 0 && !turned.has(c)) {   // 路段上車頭跟路的方向差超過 100 度：在掉頭繞圈
            const P = c.hf.P(Math.min(Math.max(c.s, 0), c.hf.len), 0);
            if (c.fx * P.tx + c.fz * P.tz < -0.17) { turned.add(c); uturns++; }
          }
          const chain = [c]; let o = c.blockBy;
          while (o && o !== true && !chain.includes(o) && chain.length < 8) { chain.push(o); o = o.blockBy; }
          if (o === c && chain.length > 2) { const k = chain.map((x) => x.id).sort().join(); if (!seen.has(k)) { seen.add(k); cycles++; } }
        }
      }
    }
    // 門檻：路口裡停住最久 40 秒內（等行人、等前車；以前卡死 80 秒以上）、沒有掉頭繞圈。繞圈互擋會被 unjam 在 6 秒後清掉，只記數
    if (worst > 40 || uturns > 0) throw Error(JSON.stringify({ worst, worstAt, long, cycles, uturns, samples, timeouts }));
    return { worst, worstAt, long, cycles, uturns, samples };
  } finally { Math.random = random; }
}

// 兩個直行進口：側前方機車仍在停等時不可先進路口，機車駛離後須自行起步。
export async function scooterClearance() {
  const sim = window.__sim;
  await sim.startLevel(4);
  resetPeds(0);
  const passed = [];
  // 用道路代碼和起訖路口找路段，新增道路時編號會位移。
  const road = (code, x0, x1) => sim.net.HALVES.find(h => h.edge.code === code && Math.abs(h.from.x - x0) < 1 && Math.abs(h.to.x - x1) < 1);
  for (const [hf, kind, w, len, green, side] of [[road('D', 427.3, 509), 'car', 1.9, 4.3, 34, 1], [road('H6', 228, 300), 'truck', 2, 5.2, 18, -1]]) {
    const id = hf.id, lane = hf.type.n - 1, off = hf.type.lanes[lane];
    for (const close of [true, false]) {
      resetTraffic({ range: 1000 });
      app.time = green;
      const make = (type, width, length, lat, turn, delay) => {
        const bike = type === 'scooter', s = hf.stopS(bike, lane) - 0.6 - length / 2 - (bike ? 3 : 0.5);
        const p = hf.P(s, lat), next = hf.exits.find(e => e.turn === turn).half;
        const c = { id: bike ? 95002 : 95001, kind: type, w: width, len: length, acc: bike ? 3 : 2,
          v: 0, vmax: 10, still: 0, react: delay, x: p.x, z: p.z, h: Math.atan2(p.tx, p.tz),
          hf, s, lat, off: lat, lane, wantLane: lane, phase: 0, next, turn: bike ? turn : null,
          twoStage: bike && !!hf.turnBox, pref: 'split', mesh: buildMesh(type) };
        stopTargets(c);
        addTrafficCar(c);
        return c;
      };
      const c = make(kind, w, len, off, 'S', 0);
      const bike = make('scooter', 0.7, 1.9, close ? off + side * 1.65 : off - 3.5, 'L', 2);
      placeBusAt(c.x - c.fx * 35, c.z - c.fz * 35, c.h);
      sim.step(30);
      if (close && (c.phase !== 0 || !c.sigHold || c.blockBy || bike.v !== 0)) throw Error('未在停止線前讓機車 ' + id);
      if (!close && c.phase !== 1) throw Error('誤擋相鄰車道 ' + id);
      if (close) {
        sim.step(330);
        if (c.phase !== 1 || c.v <= 0 || c.blockBy || STATS.removed) throw Error('機車駛離後未順利通過 ' + id);
      }
      passed.push([id, close]);
    }
  }
  return passed;
}

// 北環大道西行直行：綠燈尾段來不及清空、下一輪公車堵在出口，兩者都不能進路口。
export async function clearance() {
  const sim = window.__sim;
  await sim.startLevel(4);
  resetPeds(0);
  resetTraffic({ range: 1000 });
  const hf = sim.net.HALVES[85], next = hf.exits.find((e) => e.turn === 'S').half;
  const lane = 1, off = hf.type.lanes[lane], s = hf.stopS(false, lane) - 3, p = hf.P(s, off);
  const c = { id: 95000, kind: 'car', w: 1.9, len: 4.3, acc: 2.2, v: 0, vmax: 12, still: 0, react: 0,
    x: p.x, z: p.z, h: Math.atan2(p.tx, p.tz), hf, s, off, lane, wantLane: lane, phase: 0, next, turn: null, mesh: buildMesh('car') };
  stopTargets(c);
  addTrafficCar(c);
  sim.app.time = 17;
  sim.step(12);
  if (c.phase !== 0 || !c.windowHold || STATS.windowHolds !== 1) throw Error('綠燈末段未停等或重複計數');
  const exit = next.P(next.sIn + 5, next.type.lanes[lane]);
  placeBusAt(exit.x, exit.z, Math.atan2(exit.tx, exit.tz));
  sim.app.time = 68;   // 保護左轉路口一輪 68 秒
  sim.step(30);
  if (c.phase !== 0 || c.windowHold || !c.sigHold) throw Error('出口被公車擋住仍進路口');
  placeBusAt(p.x - 30 * p.tx, p.z - 30 * p.tz, c.h);
  sim.step(60);
  if (c.phase !== 1 || c.hf !== next || c.lane !== lane) throw Error('出口清空後未依原車道通過');
  return { windowHolds: STATS.windowHolds, released: true };
}

// 自強路上的車打方向燈要會閃（#38：以前一直亮著）；平地上看得見的車也一併檢查
export async function blinking(seconds = 60) {
  const S = window.__sim, { placeBusAt } = await import('../js/state.js'), seen = new Map(), steady = [];
  await S.startLevel(3, { time: 'day', weather: 'clear' }); S.app.paused = true;
  placeBusAt(800, 205, 0);
  for (let i = 0; i < seconds * 60; i++) {
    S.step(1);
    for (const c of S.cars) {
      const u = c.mesh.userData, on = c.active && !!(u.L?.visible || u.R?.visible), e = seen.get(c) ?? seen.set(c, { run: 0, flips: 0, last: false }).get(c);
      if (c.hillS != null && on !== e.last) e.flips++;
      e.last = on; e.run = on ? e.run + 1 : 0;
      if (e.run === 60) steady.push(`${c.hillS != null ? '自強路' : '平地'} ${c.kind}`);
    }
  }
  const hill = [...seen].filter(([, e]) => e.flips > 4).map(([c, e]) => [c.kind, e.flips]);
  if (steady.length || !hill.length) throw Error(JSON.stringify({ steady, hill }));
  return { hill };
}
export async function all() {
  return { wheels: await wheelMotion(), contacts: (await contacts()).length, crossings: (await crossings()).length,
    respawns: await respawns(), hiddenRespawns: await hiddenRespawns(), indexes: await indexes(), bodyReach: await bodyReach(), frozenBlockers: await frozenBlockers(), noScooterLanes: await noScooterLanes(), junctionJams: await junctionJams(), clearance: await clearance(), scooterClearance: await scooterClearance(), blinking: await blinking() };
}