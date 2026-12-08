// 小路停止線退縮（#11 追蹤項 11）：在遊戲分頁執行 (await import('./tests/smallroad.js?' + Date.now())).all()
// 每條有車會轉進來的單線道：一台小客車停在它的停止線前（車頭貼停止線），公車從會右轉、左轉進這條路的每個進口開過來轉進去（實際物理、前視點追蹤）。
// 看會不會碰撞，並記公車車身離停等車最近多少。對照組 old：停等車放在以前的位置（離路口邊緣 0.8 或 6.8 再加 7 m），看以前會不會撞
import { resetTraffic, addTrafficCar, act, buildMesh } from '../js/traffic.js';
import { resetPeds } from '../js/peds.js';
import { placeBusAt } from '../js/state.js';
import { HALVES, turnOf, laneCenter, junctionPath } from '../js/roadnet.js';
import { scene } from '../js/world.js';
import { dims } from '../js/config.js';

const tick = () => new Promise((r) => setTimeout(r, 0));
// 兩個有向矩形（中心、航向、半長、半寬）的最近距離：取各自邊上取樣點對另一個矩形的距離（重疊回傳負值）
function boxGap(a, b) {
  const local = (r, x, z) => { const dx = x - r.x, dz = z - r.z, fx = Math.sin(r.h), fz = Math.cos(r.h); return [dx * fx + dz * fz, dx * fz - dz * fx]; };
  const dist = (r, x, z) => { const [u, w] = local(r, x, z), du = Math.abs(u) - r.hl, dw = Math.abs(w) - r.hw; return du < 0 && dw < 0 ? Math.max(du, dw) : Math.hypot(Math.max(du, 0), Math.max(dw, 0)); };
  const edge = (r) => { const out = [], fx = Math.sin(r.h), fz = Math.cos(r.h); for (let i = 0; i <= 20; i++) { const u = -r.hl + 2 * r.hl * i / 20; for (const w of [-r.hw, r.hw]) out.push([r.x + u * fx + w * fz, r.z + u * fz - w * fx]); } for (let i = 0; i <= 6; i++) { const w = -r.hw + 2 * r.hw * i / 6; for (const u of [-r.hl, r.hl]) out.push([r.x + u * fx + w * fz, r.z + u * fz - w * fx]); } return out; };
  let g = Infinity;
  for (const [x, z] of edge(a)) g = Math.min(g, dist(b, x, z));
  for (const [x, z] of edge(b)) g = Math.min(g, dist(a, x, z));
  return g;
}
export async function run(h, hin, carFromEdge = null) {
  const sim = window.__sim;
  resetTraffic({ cars: 0, scooters: 0, parked: 0, range: 1000 }); resetPeds(0);
  const lane = 0, off = laneCenter(h, lane), len = 4.3, front = carFromEdge === null ? h.stopS(false) - 0.6 : h.sOut - carFromEdge, s0 = front - len / 2, P = h.P(s0, off);
  const car = { id: 91000, kind: 'car', w: 1.9, len, acc: 2.5, pref: 'mid', lane, still: 0, react: 0, lcT: 0, x: P.x, z: P.z, h: Math.atan2(P.tx, P.tz), v: 0, vmax: 12, hf: h, s: s0, lat: off, off, mesh: buildMesh('car') };
  Object.assign(car, { ts: s0, tx: P.x, tz: P.z, phase: 0, path: null, next: null, turn: null, wantLane: lane, changeAt: 40, yieldT: 0, active: true, pk: -1, hold: true, parked: true });
  scene.add(car.mesh); addTrafficCar(car); act.push(car);
  // 公車路線：進口車道（右轉用最外側、左轉用最內側）直線 → 路口轉向線 → 小路對向車道（h.rev）
  const out = h.rev, turn = turnOf(hin, out), il = turn === 'R' ? hin.type.n - 1 : 0, pts = [];
  for (let s = Math.max(hin.sIn + 2, hin.stopS(false) - 40); s <= hin.stopS(false); s += 2) { const Q = hin.P(s, laneCenter(hin, il)); pts.push([Q.x, Q.z]); }
  pts.push(...junctionPath(hin, laneCenter(hin, il), hin.stopS(false), out, laneCenter(out, turn === 'L' ? 0 : out.type.n - 1), out.sIn + 3));
  for (let s = out.sIn + 4; s <= Math.min(out.sOut - 2, out.sIn + 34); s += 2) { const Q = out.P(s, laneCenter(out, out.type.n - 1)); pts.push([Q.x, Q.z]); }
  placeBusAt(pts[0][0], pts[0][1], Math.atan2(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]));
  Object.assign(sim.bus, { v: 0, hand: false, signal: turn, gear: 'D' }); sim.eng.on = true;
  sim.step(2); sim.game.stats.penalties = {};
  const bg = sim.bg, carBox = { x: car.x, z: car.z, h: car.h, hl: len / 2, hw: 0.95 };
  let k = 0, v = 0, minGap = Infinity, at = '';
  const q = {};
  for (let step = 0; step < 4000; step++) {
    let best = k, bd = 1e9;
    for (let j = k; j < Math.min(pts.length, k + 30); j++) { const d = Math.hypot(pts[j][0] - bg.x, pts[j][1] - bg.z); if (d < bd) { bd = d; best = j; } }
    k = best;
    let j = k; while (j + 1 < pts.length && Math.hypot(pts[j][0] - bg.x, pts[j][1] - bg.z) < 5) j++;
    const want = Math.atan2(pts[j][0] - bg.x, pts[j][1] - bg.z), hb = Math.atan2(bg.fx, bg.fz);
    let dh = want - hb; while (dh > Math.PI) dh -= 2 * Math.PI; while (dh < -Math.PI) dh += 2 * Math.PI;
    sim.input.drag = Math.max(-1, Math.min(1, -dh * 2.2));
    v += Math.max(-1.2 / 60, Math.min(1.2 / 60, 4 - v)); sim.bus.v = v;   // 轉彎 4 m/s（約 15 km/h）
    sim.step(1);
    const zc = (dims.zf + dims.zr) / 2;   // 車身中心離後軸（bg）往前多少
    const G = boxGap({ x: bg.x + bg.fx * zc, z: bg.z + bg.fz * zc, h: Math.atan2(bg.fx, bg.fz), hl: (dims.zf - dims.zr) / 2, hw: 1.25 }, carBox);
    if (G < minGap) { minGap = G; h.project(bg.x + bg.fx * zc, bg.z + bg.fz * zc, -1, q); at = `depth${(h.sOut - q.s).toFixed(1)} lat${q.lat.toFixed(2)} yaw${(Math.atan2(Math.sin(Math.atan2(bg.fx, bg.fz) - Math.atan2(-car.fx ?? 0, 0)), 1) * 0).toFixed(0)}`; }
    if (k >= pts.length - 2) break;
    if (step % 600 === 0) await tick();
  }
  const p = sim.game.stats.penalties;
  return { turn, at, hit: !!(p['碰撞車輛']), minGap: +minGap.toFixed(2), penalties: Object.keys(p).join('、') };
}
export async function all() {
  const sim = window.__sim;
  await sim.startLevel(3);
  const rows = [];
  for (const h of HALVES) {
    if (h.type.n !== 1 || h.to.rb) continue;
    for (const a of h.to.arms) {
      const hin = a.in;
      if (!hin || hin === h || !hin.exits.some((x) => x.half === h.rev)) continue;
      const now = await run(h, hin), old = await run(h, hin, (h.to.xwalk ? 6.8 : 0.8) + 7);
      rows.push({ half: h.id, node: h.to.id, from: hin.id, turn: now.turn, back: +(h.sOut - h.stopS(false)).toFixed(1), hit: now.hit, gap: now.minGap, oldHit: old.hit, oldGap: old.minGap, penalties: now.penalties });
    }
  }
  console.table(rows);
  return rows;
}
// 熟練司機右轉：沿進口最外側車道直行，後軸過路口邊緣後 trig 公尺打滿方向盤，車頭對正小路後再沿小路車道追蹤。
// 回傳車身離停等車最近距離、有沒有壓路緣石、有沒有開進小路正確車道（對正後車身中心離車道中心 < 0.6）
export async function skilled(h, hin, trig, carFromEdge = null) {
  const sim = window.__sim;
  resetTraffic({ cars: 0, scooters: 0, parked: 0, range: 1000 }); resetPeds(0);
  const lane = 0, off = laneCenter(h, lane), len = 4.3, front = carFromEdge === null ? h.stopS(false) - 0.6 : h.sOut - carFromEdge, s0 = front - len / 2, P = h.P(s0, off);
  const carBox = { x: P.x, z: P.z, h: Math.atan2(P.tx, P.tz), hl: len / 2, hw: 0.95 };
  const out = h.rev, turn = turnOf(hin, out), il = turn === 'R' ? hin.type.n - 1 : 0, lat = laneCenter(hin, il), olat = laneCenter(out, out.type.n - 1);
  const B = hin.P(hin.stopS(false) - 30, lat);
  placeBusAt(B.x, B.z, Math.atan2(B.tx, B.tz));
  Object.assign(sim.bus, { v: 0, hand: false, signal: turn, gear: 'D' }); sim.eng.on = true;
  sim.step(2); sim.game.stats.penalties = {};
  const bg = sim.bg, q = {}, zc = (dims.zf + dims.zr) / 2;
  let v = 0, mode = 0, minGap = Infinity, laneErr = 0, curbAt = null;
  const pursue = (half, lt) => {
    half.project(bg.x, bg.z, -1, q);
    const T = half.P(Math.min(q.s + 6, half.sOut), lt), want = Math.atan2(T.x - bg.x, T.z - bg.z), hb = Math.atan2(bg.fx, bg.fz);
    let dh = want - hb; while (dh > Math.PI) dh -= 2 * Math.PI; while (dh < -Math.PI) dh += 2 * Math.PI;
    sim.input.drag = Math.max(-1, Math.min(1, -dh * 2.2));
  };
  for (let step = 0; step < 3000; step++) {
    if (mode === 0) { pursue(hin, lat); hin.project(bg.x, bg.z, -1, q); if (q.s > hin.sOut + trig) mode = 1; }
    if (mode === 1) {
      const T = out.P(out.sIn + 5, olat), want = Math.atan2(T.tx, T.tz), hb = Math.atan2(bg.fx, bg.fz);
      let dh = want - hb; while (dh > Math.PI) dh -= 2 * Math.PI; while (dh < -Math.PI) dh += 2 * Math.PI;
      sim.input.drag = -Math.sign(dh);   // 打滿（符號跟 pursue 一樣：drag 正的是往航向角變小的方向）
      if (Math.abs(dh) < 0.12) mode = 2;
    }
    if (mode === 2) pursue(out, olat);
    v += Math.max(-1.2 / 60, Math.min(1.2 / 60, 4 - v)); sim.bus.v = v;
    sim.step(1);
    minGap = Math.min(minGap, boxGap({ x: bg.x + bg.fx * zc, z: bg.z + bg.fz * zc, h: Math.atan2(bg.fx, bg.fz), hl: (dims.zf - dims.zr) / 2, hw: 1.25 }, carBox));
    if (!curbAt && sim.game.stats.penalties['壓到路緣石']) { hin.project(bg.x, bg.z, -1, q); curbAt = `mode${mode} s${(q.s - hin.sOut).toFixed(1)} lat${q.lat.toFixed(1)}`; }
    if (mode === 2) { out.project(bg.x, bg.z, -1, q); if (q.s > out.sIn + 30) { laneErr = Math.abs(q.lat - olat); break; } }
    if (step % 600 === 0) await tick();
  }
  const p = sim.game.stats.penalties;
  return { trig, curbAt, gap: +minGap.toFixed(2), curb: !!p['壓到路緣石'], ok: mode === 2 && laneErr < 0.6, penalties: Object.keys(p).join('、') };
}
// 每條小路、每個右轉進來的進口：觸發點從 -8 到 +3 公尺每 0.5 公尺掃一遍，取不壓路緣、有開進車道、離停等車最遠的一次；現在與以前停止線各跑一次
export async function skilledAll(ids = null) {   // ids：只跑這幾條小路（半邊 id），整批跑太久會超過自動化逾時
  const sim = window.__sim;
  await sim.startLevel(3);
  const rows = [];
  for (const h of HALVES) {
    if (h.type.n !== 1 || h.to.rb || ids && !ids.includes(h.id)) continue;
    for (const a of h.to.arms) {
      const hin = a.in;
      if (!hin || hin === h || !hin.exits.some((x) => x.half === h.rev) || turnOf(hin, h.rev) !== 'R') continue;
      const best = async (edge) => { let b = null; for (let t = -8; t <= 3; t += 0.5) { const r = await skilled(h, hin, t, edge); if (!r.curb && r.ok && (!b || r.gap > b.gap)) b = r; } return b; };
      const now = await best(null), old = await best((h.to.xwalk ? 6.8 : 0.8) + 7);
      rows.push({ half: h.id, node: h.to.id, from: hin.id, back: +(h.sOut - h.stopS(false)).toFixed(1), gap: now?.gap ?? '無解', trig: now?.trig, oldGap: old?.gap ?? '無解' });
    }
  }
  console.table(rows);
  return rows;
}