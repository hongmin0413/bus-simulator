// 站間路線（#11 追蹤項 13、14）：在遊戲分頁執行 const T = await import('./tests/routes.js?' + Date.now())
// T.audit()：靜態稽核。每關每一站從停靠區開出來到下一個必要左轉（在下一站之前），最少要跨幾條同向車道線、每次換道能用的白虛線有多長。
//   換道模型：從停靠區出來在最外側車道；直行過路口時保持「從內側數第幾條」（車道數變少就併到最外側）；左轉要進允許左轉的車道（延伸車道算多跨一條）
// T.leg(關卡, 起站, 迄站)：實際開一趟。沒有車流與行人，從起站停靠區出發：打左燈出站、在白虛線段一次換一條車道、照車道方向進路口、
//   紅燈停在停止線前、進迄站前打右燈靠進停靠區。轉向用前視點追蹤（跟 __sim.hold 同一套符號），車速直接設定（跟駕訓班 FSD 一樣，加減速限制在 1.2 m/s²）。
//   回傳全程扣分、最大橫向誤差、有沒有到站；站號從 1 起算（跟畫面一樣）
// T.legs(關卡)：該關每一段站間都開一次
import { resetTraffic } from '../js/traffic.js';
import { resetPeds } from '../js/peds.js';
import { placeBusAt } from '../js/state.js';
import { turnOf, laneAllows, laneCenter, junctionPath, solidLen } from '../js/roadnet.js';
import { lightFor } from '../js/world.js';
import { dims, STOP_LINE, BAY_L } from '../js/config.js';
import { tick } from './helpers.js';

const BUS_CHANGE = 25;   // 公車換一次車道大約要的距離（約 30 km/h、3 秒）；markings.js 有空間時照這個擺站
const MIN_CHANGE = 15;   // 出站低速換道每線至少要的白虛線（2026-12-13 使用者：離雙白線夠遠就可以；測試駕駛每線 14 m 無扣分）
// 半邊 h 上可以換道的白虛線範圍（跟 markings.js 一樣：起點停止線後、終點前 solid 公尺是雙白實線）
export function dashRange(h) {
  return [h.sIn + (h.from.signal ? STOP_LINE : 0.8), h.stopS(false) - solidLen(h)];
}

export function auditLevel(sim) {
  const H = sim.route.halves, stops = sim.stops, rows = [];
  for (let k = 0; k < stops.length; k++) {
    const st = stops[k], endLeg = k + 1 < stops.length ? stops[k + 1].leg : H.length - 1;
    let li = -1;
    for (let i = st.leg; i < endLeg && i + 1 < H.length; i++) if (turnOf(H[i], H[i + 1]) === 'L') { li = i; break; }
    if (li < 0) { rows.push({ stop: k + 1, name: st.name, left: '—', ok: true }); continue; }
    const hl = H[li], allowed = [-1, 0, 1, 2].filter((l) => (l >= 0 || hl.ext) && l < hl.type.n && laneAllows(hl, l, 'L'));
    const best = Math.max(...allowed);
    // 從外側車道起算，沿途保持從內側數的車道號
    let lane = H[st.leg].type.n - 1;
    for (let i = st.leg + 1; i <= li; i++) lane = Math.min(lane, H[i].type.n - 1);
    const cross = Math.max(0, lane - best);
    // 每一段可以換道的長度（停靠那一段從停靠區前緣開始）
    const spans = [];
    for (let i = st.leg; i <= li; i++) {
      const [a, b] = dashRange(H[i]), from = i === st.leg ? Math.max(a, st.s + BAY_L / 2) : a;
      spans.push(Math.max(0, b - from));
    }
    const dash = spans.reduce((x, y) => x + y, 0);
    // 三線道出站左轉可能跨兩條線。每跨一線最好有 BUS_CHANGE，路段太短時最少 MIN_CHANGE（tight 標出來）。
    const maxCross = hl.type.n >= 3 ? 2 : 1;
    rows.push({ stop: k + 1, name: st.name, left: `n${hl.to.id}（${li - st.leg} 個路口後）`, lanes: H[st.leg].type.n + '→' + hl.type.n, leftLanes: allowed.join(','), cross, dash: +dash.toFixed(0), spans: spans.map((v) => v.toFixed(0)).join('+'), tight: dash < cross * BUS_CHANGE, ok: cross <= maxCross && dash >= cross * MIN_CHANGE });
  }
  return rows;
}

export async function audit() {
  const sim = window.__sim, out = {};
  for (let lv = 1; lv < sim.LEVELS.length; lv++) {
    await sim.startLevel(lv);
    out[sim.LEVELS[lv].name] = auditLevel(sim);
  }
  return out;
}

// 這一段要往 turn 方向走，從 lane 換到最近的合法車道
function laneFrom(h, lane, turn) {
  const ok = [0, 1, 2].filter((l) => l < h.type.n && laneAllows(h, l, turn));
  return ok.reduce((b, l) => (Math.abs(l - lane) < Math.abs(b - lane) ? l : b), ok[0] ?? lane);
}

// 規劃路線：一串 { x, z, sig, stopAt, half, s }（道路平面座標）
function plan(sim, a, b, opt = {}) {
  const H = sim.route.halves, A = sim.stops[a - 1], B = sim.stops[b - 1], pts = [];
  const push = (P, extra = {}) => pts.push({ x: P.x, z: P.z, ...extra });
  let lane = H[A.leg].type.n - 1;
  for (let i = A.leg; i <= B.leg; i++) {
    const h = H[i], next = H[i + 1], turn = i < B.leg && next ? turnOf(h, next) : 'S';
    const s0 = i === A.leg ? A.s : h.sIn + 3, sEnd = i === B.leg ? B.s : h.stopS(false) - 0.5;
    const want = i < B.leg ? laneFrom(h, lane, turn) : h.type.n - 1;
    const dashEnd = h.stopS(false) - solidLen(h) - 2;
    // 平常每換一線用 22 m；出站後虛線不夠（例如新手練習公園站），每線壓到最少 MIN_CHANGE，出站也提早開始換。
    const steps = Math.abs(want - lane), room = dashEnd - s0 - (i === A.leg ? 8 : 6);
    const need = steps * Math.max(MIN_CHANGE, Math.min(22, steps ? room / steps : 22));
    const leave = i === A.leg ? Math.min(12, Math.max(8, dashEnd - need - s0)) : 6;
    const cStart = Math.max(s0 + leave, Math.min(dashEnd - need, s0 + 25));
    const latAt = (s) => {
      if (i === A.leg && s < A.s + 12) return A.lat + (laneCenter(h, lane) - A.lat) * Math.max(0, (s - A.s) / 12);   // 出站：停靠區接到外側車道
      if (i === B.leg && s > B.s - 22) { const f = Math.min(1, (s - (B.s - 22)) / 18); return laneCenter(h, lane) + (B.lat - laneCenter(h, lane)) * f; }   // 進站
      if (s <= cStart) return laneCenter(h, lane);
      const f = Math.min(1, (s - cStart) / Math.max(1, need)), l = lane + (want - lane) * f, k = Math.floor(l), t = l - k;
      return laneCenter(h, k) * (1 - t) + laneCenter(h, Math.min(k + 1, h.type.n - 1)) * t;
    };
    for (let s = s0; s <= sEnd; s += 2) {
      const sig = i === A.leg && s < A.s + 14 ? 'L' : i === B.leg && s > B.s - 45 ? 'R'
        : steps && s > cStart - 30 && s < cStart + need ? (want < lane ? 'L' : 'R') : turn !== 'S' && s > sEnd - 40 ? turn : null;
      push(h.P(s, latAt(s)), { sig, half: h, s, gate: i < B.leg && s >= sEnd - 2.1 ? { h, left: turn === 'L' } : null });
    }
    lane = want;
    if (i < B.leg) {
      const outLane = turn === 'L' ? (opt.wideLeft ? next.type.n - 1 : 0) : turn === 'R' ? next.type.n - 1 : Math.min(lane, next.type.n - 1);
      // 跟 city-roads.mjs 一樣，右轉先往前帶一個軸距，避免在退縮的停止線就切向街角。
      const stop = h.stopS(false), from = turn === 'R' && !h.to.rb ? Math.min(h.sOut, stop + dims.wb) : stop;
      for (let s = stop; s < from; s += 2) push(h.P(s, laneCenter(h, lane)), { sig: turn, inJ: true });
      for (const [x, z] of junctionPath(h, laneCenter(h, lane), from, next, laneCenter(next, outLane), next.sIn + 3)) pts.push({ x, z, sig: turn === 'S' ? null : turn, inJ: true });
      lane = outLane;
    }
  }
  pts.at(-1).end = true;
  return pts;
}

export async function leg(level, a, b, { maxSteps = 9000, wideLeft = false } = {}) {
  const sim = window.__sim;
  await sim.startLevel(level);
  resetTraffic({ cars: 0, scooters: 0, parked: 0, range: 220 }); resetPeds(0);
  const A = sim.stops[a - 1], pts = plan(sim, a, b, { wideLeft });
  placeBusAt(pts[0].x, pts[0].z, Math.atan2(pts[1].x - pts[0].x, pts[1].z - pts[0].z));
  Object.assign(sim.bus, { v: 0, hand: false, doors: false, signal: 'L', gear: 'D' }); sim.eng.on = true;
  sim.step(2); sim.game.stats.penalties = {};
  const log = [];
  let k = 0, v = 0, maxErr = 0, waited = 0, steps = 0, nPen = 0;
  const events = [];
  const bg = sim.bg;
  for (; steps < maxSteps; steps++) {
    // 最近點與前視點
    let best = k, bd = 1e9;
    for (let j = k; j < Math.min(pts.length, k + 30); j++) { const d = Math.hypot(pts[j].x - bg.x, pts[j].z - bg.z); if (d < bd) { bd = d; best = j; } }
    k = best; maxErr = Math.max(maxErr, bd);
    const P = pts[k], Ld = Math.max(5, v * 1.1);
    let j = k; while (j + 1 < pts.length && Math.hypot(pts[j].x - bg.x, pts[j].z - bg.z) < Ld) j++;
    const Q = pts[j], want = Math.atan2(Q.x - bg.x, Q.z - bg.z), hb = Math.atan2(bg.fx, bg.fz);
    let dh = want - hb; while (dh > Math.PI) dh -= 2 * Math.PI; while (dh < -Math.PI) dh += 2 * Math.PI;
    sim.input.drag = Math.max(-1, Math.min(1, -dh * 2.2));   // 跟 hold() 一樣：drag 正的是往航向角變小的方向轉
    sim.bus.signal = P.sig ?? null;
    // 目標車速：路口 5、一般 8；前方停止點（紅燈停止線、終點）照 1.2 m/s² 減速
    let target = P.inJ ? 5 : 8, stopDist = Infinity, hard = false;
    for (let m = k; m < Math.min(pts.length, k + 40); m++) {
      const G = pts[m];
      if (G.gate) {
        const L = lightFor(G.gate.h, G.gate.left);
        const d = Math.hypot(G.x - bg.x, G.z - bg.z) - dims.zf - 0.3;
        // 黃燈時已經停不住（2.5 m/s² 煞不到停止線）就通過，跟真人一樣；綠燈時記下來，之後變黃也照這個判斷
        if (L === 'g') G.go = false;
        else if (G.go === undefined || G.go === false) G.go = L === 'y' && v * v / 5 > d;
        if (L !== 'g' && !G.go) { stopDist = d; hard = true; break; }
        if (G.go) continue;
      }
      if (G.end) { stopDist = Math.hypot(G.x - bg.x, G.z - bg.z) - 0.2; break; }
    }
    if (stopDist < Infinity) target = Math.min(target, Math.sqrt(Math.max(0, 2 * (hard ? 2 : 1) * stopDist)));
    if (stopDist < 0.3) target = 0;
    v += Math.max(-(hard ? 2.5 : 1.2) / 60, Math.min(1.2 / 60, target - v));
    sim.bus.v = v;
    sim.step(1);
    { const t = Object.values(sim.game.stats.penalties).reduce((a, x) => a + x.count, 0); if (t > nPen) { nPen = t; events.push(`${Object.keys(sim.game.stats.penalties).at(-1)}@(${bg.x.toFixed(0)},${bg.z.toFixed(0)})`); } }
    if (v < 0.05) waited++;
    if (pts[k].end && v < 0.05) break;
    if (steps % 300 === 0) await tick();
  }
  const p = sim.game.stats.penalties;
  return { level: sim.LEVELS[level].name, leg: `${a}→${b}`, arrived: Math.hypot(pts.at(-1).x - bg.x, pts.at(-1).z - bg.z) < 2, maxErr: +maxErr.toFixed(2), seconds: +(steps / 60).toFixed(0), waitedS: +(waited / 60).toFixed(0), penalties: Object.entries(p).map(([k, x]) => `${k}×${x.count}`).join('、') || '無', events: events.join(' ') };
}
export async function legs(level) {
  const sim = window.__sim, n = sim.LEVELS[level].stops.length, rows = [];
  for (let k = 1; k < n; k++) rows.push(await leg(level, k, k + 1));
  console.table(rows);
  return rows;
}