// 路權（#11 追蹤項 04、05）：在遊戲分頁執行 (await import('./tests/right-of-way.js?' + Date.now())).all()
// yieldAll()：無號誌路口（道路交通安全規則第 102 條）。第 4 關中山路口（n15，三線大道直行穿過、兩側一線巷道）：公車與一台車從不同路臂同時開進路口，
//   看玩家該不該被扣「未禮讓」、車流會不會讓路權大的車
// ringAll()：無號誌圓環。每個入口：環內車放在會經過這個入口的路徑上（入口上游 ahead 公尺，正的是還沒到），公車從入口前開進環。
//   上游近處有車要扣「圓環未禮讓環內車輛」，車已經過去或還很遠不扣；同一處改放內圈的車不扣（只讓外圈）
import { resetTraffic, addTrafficCar, act } from '../js/traffic.js';
import { scene } from '../js/world.js';
import { resetPeds } from '../js/peds.js';
import { placeBusAt } from '../js/state.js';
import { NODES, RB, junctionPath, laneCenter } from '../js/roadnet.js';

function seeded(seed) {
  return () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
}
const exitOf = (hin, turn) => hin.exits.find((x) => x.turn === turn)?.half;

// 公車從 busIn 直行、另一台車從 carIn 往 carTurn 開；carForce：車不讓（模擬支道車硬闖），只測玩家扣分
export async function yieldRun(nodeId, busIn, carIn, carTurn, { carForce = false, lowFps = false, busSignal = null, busLane = 1, busBack = 24, carBack = 18, busEdge = null } = {}) {   // busEdge：公車改從路口邊緣往回量（巷道停止線依大客車轉入範圍退縮，#11 追蹤項 11，從停止線量會跟著退）
  const sim = window.__sim, random = Math.random;
  try {
    await sim.startLevel(3);
    resetPeds(0);
    let car;
    for (let seed = 1; seed < 3000; seed++) {
      Math.random = seeded(seed);
      resetTraffic({ cars: 1, range: 1000 });
      car = sim.cars[0];
      if (car && car.kind !== 'truck') break;
    }
    Math.random = random;
    resetTraffic({ cars: 0, range: 1000 });   // 清掉格子索引，改好位置再放回去
    const out = exitOf(carIn, carTurn);
    // 車放到 carIn 停止線前 18 公尺、外側車道，往路口開
    const lane = carTurn === 'R' ? carIn.type.n - 1 : 0, off = carIn.type.lanes[lane], s0 = carIn.stopS(false) - carBack, P = carIn.P(s0, off);
    Object.assign(car, { hf: carIn, s: s0, lane, wantLane: lane, off, x: P.x, z: P.z, h: Math.atan2(P.tx, P.tz), fx: P.tx, fz: P.tz, v: 8, vmax: 12, phase: 0, next: out, turn: carTurn === 'S' ? null : carTurn, twoStage: false, yieldT: carForce ? 99 : 0, parked: false, react: 0, active: true, pk: -1, path: null });
    car.ts = carIn.stopS(false) - 0.6 - car.len / 2; { const T = carIn.P(car.ts, off); car.tx = T.x; car.tz = T.z; }
    scene.add(car.mesh); addTrafficCar(car); act.push(car);
    // 公車放到 busIn 停止線前 24 公尺，直行車道
    const bl = Math.min(busLane, busIn.type.n - 1), bs = busEdge !== null ? busIn.sOut - busEdge : busIn.stopS(false) - busBack, B = busIn.P(bs, busIn.type.lanes[bl]);
    placeBusAt(B.x, B.z, Math.atan2(B.tx, B.tz));
    sim.bus.hand = false; sim.bus.v = 8; sim.bus.signal = busSignal; sim.eng.on = true; sim.bus.gear = 'D';
    sim.app.time = 100;
    sim.input.drag = 0; sim.input.throttle = 0.25; sim.input.brake = 0;
    let carWaited = 0, minGap = 99;
    const n = NODES.find((x) => x.id === nodeId);
    for (let i = 0; i < (lowFps ? 50 : 300); i++) {
      sim.hold(busIn.type.lanes[bl], true);
      sim.step(lowFps ? 6 : 1);
      if (i === 2) sim.game.stats.penalties = {};   // 換位置那一格的雜項（出總站、壓路緣）不算   // 低 FPS：一次推 6 步（模擬 10 FPS 時每格補 6 個固定步）
      if (car.phase === 0 && car.v < 0.5 && Math.hypot(car.x - n.x, car.z - n.z) < 30) carWaited++;
      minGap = Math.min(minGap, Math.hypot(car.x - sim.bg.x, car.z - sim.bg.z));
      if (Math.hypot(sim.bg.x - n.x, sim.bg.z - n.z) > 40 && i > 60) break;
    }
    sim.input.throttle = 0;
    const p = sim.game.stats.penalties;
    return { fined: !!p['無號誌路口未禮讓來車'], penalties: Object.keys(p).join('、'), carWaited, minGap: +minGap.toFixed(1) };
  } finally { Math.random = random; }
}

export async function yieldAll() {
  const n = NODES.find((x) => x.id === 15);
  const main = n.arms.filter((a) => a.edge.type.n === 3).map((a) => a.in), minor = n.arms.filter((a) => a.edge.type.n === 1).map((a) => a.in);
  const rows = [];
  for (const lowFps of [false, true]) {
    for (const bi of main) for (const ci of minor) {
      // 公車在大道直行、巷道車右轉出來（硬闖）：玩家不該被扣
      for (const busLane of [1, 2]) {
        const r = await yieldRun(15, bi, ci, 'R', { carForce: true, lowFps, busLane });
        rows.push({ case: `大道直行（車道${busLane}）vs 巷道右轉硬闖${lowFps ? '（低FPS）' : ''}`, expect: false, ...r, ok: !r.fined });
      }
      const r2 = await yieldRun(15, bi, ci, 'R', { lowFps });
      rows.push({ case: `大道直行 vs 巷道右轉（車流該讓）${lowFps ? '（低FPS）' : ''}`, expect: false, ...r2, ok: !r2.fined });
    }
    for (const bi of minor) for (const ci of main) {
      // 公車從巷道打右轉燈硬闖出來、大道車直行過來（測試的公車不轉向，直直開進路口）：公車該讓，要扣。中山路分隔島在這裡不開口，直開會一併記「壓上分隔島」，是對的
      const r = await yieldRun(15, bi, ci, 'S', { lowFps, busSignal: 'R', busEdge: 21.8, carBack: 30 });   // 21.8：以前巷道停止線離邊緣 7.8 + 14
      rows.push({ case: `巷道硬闖 vs 大道直行${lowFps ? '（低FPS）' : ''}`, expect: true, ...r, ok: r.fined });
    }
  }
  console.table(rows);
  return rows;
}

function ringCar(sim, n, busIn, ahead) {
  // 入口在環道上的位置：公車這條路的外側車道延伸到環道外側車道（半徑 RB.lanes[1]）
  const P0 = busIn.P(busIn.sOut, laneCenter(busIn, busIn.type.n - 1)), dx = P0.x - n.x, dz = P0.z - n.z, d0 = Math.hypot(dx, dz), E = { x: n.x + dx / d0 * RB.lanes[1], z: n.z + dz / d0 * RB.lanes[1] };
  // 找一條經過這個入口的環內路徑
  for (const a of n.arms) {
    const hin = a.in;
    if (!hin || hin === busIn) continue;
    for (const ex of hin.exits) {
      if (ex.half.armOut === busIn.armIn) continue;   // 從公車這個路臂出環的不經過入口
      const path = junctionPath(hin, laneCenter(hin, 0), hin.stopS(false), ex.half, laneCenter(ex.half, 0), ex.half.sIn + 3);
      let k = -1, bd = 2.5;
      path.forEach(([x, z], i) => { const d = Math.hypot(x - E.x, z - E.z); if (d < bd) { bd = d; k = i; } });
      if (k < 0) continue;
      // 沿路徑往回（或往前）找離入口 ahead 公尺的點
      let i = k, acc = 0;
      const step = ahead > 0 ? -1 : 1;
      while (acc < Math.abs(ahead) && i + step >= 0 && i + step < path.length) { acc += Math.hypot(path[i + step][0] - path[i][0], path[i + step][1] - path[i][1]); i += step; }
      if (acc < Math.abs(ahead) - 1 || i + 1 >= path.length) continue;
      return { hin, out: ex.half, path, i };
    }
  }
  return null;
}

export async function ringRun(n, busIn, ahead, carV = 6, inner = false) {   // inner：環內車改走內圈（同一個角度、沿內圈圓弧逆時針），玩家不該被扣
  const sim = window.__sim, random = Math.random;
  await sim.startLevel(3);
  resetPeds(0);
  let s = 3; Math.random = () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
  resetTraffic({ cars: 1, range: 1000 });
  Math.random = random;
  const car = sim.cars[0];
  resetTraffic({ cars: 0, range: 1000 });
  const rc = ringCar(sim, n, busIn, ahead);
  if (!rc) return null;
  const [x, z] = rc.path[rc.i], [x2, z2] = rc.path[rc.i + 1], h = Math.atan2(x2 - x, z2 - z);
  Object.assign(car, { phase: 1, node: n, hin: rc.hin, hf: rc.out, path: rc.path.slice(rc.i + 1), pi: 0, x, z, h, fx: Math.sin(h), fz: Math.cos(h), v: carV, vmax: carV, turn: null, lane: 0, off: laneCenter(rc.out, 0), parked: false, active: true, react: 0, pk: -1 });
  if (inner) {   // 改放內圈：從同一個角度沿內圈往行進方向的圓弧
    const a0 = Math.atan2(z - n.z, x - n.x), sg = Math.sign(Math.atan2(Math.sin(Math.atan2(z2 - n.z, x2 - n.x) - a0), Math.cos(Math.atan2(z2 - n.z, x2 - n.x) - a0))) || -1, r = RB.lanes[0], arc = [];
    for (let k = 1; k <= 40; k++) { const a = a0 + sg * k * 0.04; arc.push([n.x + Math.cos(a) * r, n.z + Math.sin(a) * r]); }
    const p0 = [n.x + Math.cos(a0) * r, n.z + Math.sin(a0) * r], hh = Math.atan2(arc[0][0] - p0[0], arc[0][1] - p0[1]);
    Object.assign(car, { x: p0[0], z: p0[1], h: hh, fx: Math.sin(hh), fz: Math.cos(hh), path: arc, pi: 0 });
  }
  const last = car.path.at(-1); car.tx = last[0]; car.tz = last[1];
  scene.add(car.mesh); addTrafficCar(car); act.push(car);
  const lat = laneCenter(busIn, busIn.type.n - 1), B = busIn.P(busIn.sOut - 9.5, lat);
  placeBusAt(B.x, B.z, Math.atan2(B.tx, B.tz));
  Object.assign(sim.bus, { v: 5, hand: false, signal: null }); sim.eng.on = true;
  sim.step(1); sim.game.stats.penalties = {};
  for (let i = 0; i < 150; i++) { sim.hold(lat); sim.bus.v = 5; sim.step(1); }
  return !!sim.game.stats.penalties['圓環未禮讓環內車輛'];
}

export async function ringAll() {
  const n = NODES.find((q) => q.rb), rows = [];
  for (const a of n.arms) {
    if (!a.in) continue;
    const near = await ringRun(n, a.in, 10), past = await ringRun(n, a.in, -12), far = await ringRun(n, a.in, 45), inner = await ringRun(n, a.in, 6, 6, true);
    rows.push({ arm: a.k, 上游10m: near, 已經過12m: past, 上游45m: far, 內圈上游6m: inner, ok: near === true && past === false && far === false && inner === false });
  }
  return rows;
}
export async function all() {
  return { yield: await yieldAll(), ring: await ringAll() };
}