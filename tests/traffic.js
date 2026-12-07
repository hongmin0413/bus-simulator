// 在獨立遊戲分頁執行 (await import('./tests/traffic.js')).all() 跑全部回歸，或單獨呼叫 contacts()、benchmark() 等。
import { resetTraffic, resetPedIndex, updateCars } from '../js/traffic.js';
import { resetPeds } from '../js/peds.js';
import { placeBusAt } from '../js/state.js';

function seeded(seed) {
  return () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
}

const patterns = [[4], [3], [2], [1], [1, 3, 2]];

export async function contacts() {
  const sim = window.__sim, random = Math.random, rows = [];
  try {
    for (const scenario of ['離去', '靜止', '倒車', '斜向']) {
      const moving = scenario === '離去';
      let reference;
      for (const pattern of patterns) {
        await sim.startLevel(3);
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
    await sim.startLevel(3);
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
    for (const lead of [0.9, 10, 18]) {
      for (const [count] of patterns.slice(0, 4)) {
        await sim.startLevel(3);
        Math.random = seeded(41);
        resetPeds(0);
        resetTraffic({ cars: 1, range: 1000 });
        resetPeds(1, 1000);
        const car = sim.cars[0], ped = sim.peds[0], fx = Math.sin(car.h), fz = Math.cos(car.h);
        placeBusAt(car.x - 20 * fx, car.z - 20 * fz, car.h);
        Object.assign(ped, { cx: car.x + fx * lead, cz: car.z + fz * lead,
          px: -fz, pz: fx, ux: fx, uz: fz, s: -2, off: 0, offT: 0,
          half: 6, edge: 7, dir: 1, walking: true, speed: 1.7 });
        ped.x = ped.cx + ped.px * ped.s;
        ped.z = ped.cz + ped.pz * ped.s;
        resetPedIndex();
        car.v = lead < 1 ? 0 : 13;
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
  const { STATS, carsNear } = await import('../js/traffic.js');
  await sim.startLevel(3);
  try {
    resetPeds(0);
    Math.random = () => 0;
    resetTraffic({ cars: 3, scooters: 3, range: 1000 });
    const car = sim.cars[0];
    if (!car || STATS.pending !== 4) throw Error('未重現生成位置不足');
    placeBusAt(car.x - 20, car.z, car.h);
    for (const c of sim.cars) c.backAt = { x: c.x, z: c.z, n: 3 };
    for (let i = 0; i < 20; i++) sim.advanceFrame(0.05);
    if (sim.cars.length || STATS.pending !== 6 || !STATS.failures || [...carsNear(car.x, car.z, 5)].includes(car)) {
      throw Error('舊車或待補數量錯誤');
    }
    Math.random = seeded(1614);
    // 啟用範圍涵蓋整張地圖，範圍外找不到位置，連續失敗 5 次後退回 45 m
    for (let i = 0; i < 120; i++) {
      const count = sim.cars.length;
      sim.advanceFrame(0.05);
      if (sim.cars.length - count > 1) throw Error('集中補車');
    }
    if (STATS.pending || ['taxi', 'scooter'].some(kind => sim.cars.filter(c => c.kind === kind).length !== 3)) {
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
  const { STATS, act } = await import('../js/traffic.js');
  try {
    Math.random = seeded(1614);
    await sim.startLevel(3);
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
    await sim.startLevel(3);
    Math.random = seeded(1614);
    sim.loadLevel(3);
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
    await sim.startLevel(3);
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

export async function all() {
  return { contacts: (await contacts()).length, crossings: (await crossings()).length,
    respawns: await respawns(), hiddenRespawns: await hiddenRespawns(), indexes: await indexes(), bodyReach: await bodyReach(), frozenBlockers: await frozenBlockers(), noScooterLanes: await noScooterLanes() };
}