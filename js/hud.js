// 儀表、提示文字與小地圖
import { WORLD, LIMIT_KMH, CLUTCH_BITE, warp, clamp, $ } from './config.js';
import { EDGES, RB, detour, locate, turnOf, rbExitNo, junctionPath, hillRoad } from './roadnet.js';
import { hillAxis, turnAround, CITY_EAST, alleyEnd, crossing, downhillStopLine, GATE, northCurb, eastRoad } from './hill.js';
import { cityBoundary, stops, route as busRoute, roundRect } from './world.js';
import { bus, bg, eng, game, zone, input, busCenterInto, LAMP } from './state.js';
import { dims, DEPOT, angDiff } from './config.js';
import { lampOn } from './signals.js';
import { waitingDepart, signalOn, limitKmh } from './rules.js';
import { app } from './state.js';
import { school, schoolInfo, ROUTE, BOUND, OX, OZ } from './school.js';

// 只有內容變了才去動畫面元素，省下每一格重排版面的時間；DOM 節點快取避免每格重複 getElementById
const cache = Object.create(null), domCache = Object.create(null), clsCache = Object.create(null), styleCache = Object.create(null);
const el = (id) => (domCache[id] ??= $(id));
function text(id, v) { if (cache[id] !== v) { cache[id] = v; el(id).textContent = v; } }
function cls(id, name, on) {
  let m = clsCache[id];
  if (!m) m = clsCache[id] = Object.create(null);
  if (m[name] !== on) { m[name] = on; el(id).classList.toggle(name, on); }
}
// 分數框寬度固定（跟下面兩顆按鈕對齊），分數位數多放不下時縮小字級；同位數沿用量測結果
let scoreFitKey = 0;
function setScore(v) {
  text('scoreText', v);
  // 負號和數字不同寬，負分轉正時也要重新量。
  const key = v[0] === '-' ? -v.length : v.length;
  if (key === scoreFitKey) return;
  const b = el('scoreText');
  b.style.fontSize = '';
  const width = b.clientWidth;
  if (!width) return;   // 面板尚未顯示，下次再量。
  scoreFitKey = key;
  if (b.scrollWidth > width) {
    const size = parseFloat(getComputedStyle(b).fontSize) * (width - 1) / b.scrollWidth;
    b.style.fontSize = Math.floor(size * 10) / 10 + 'px';
  }
}
addEventListener('resize', () => { scoreFitKey = 0; });
function style(id, prop, v) {
  let m = styleCache[id];
  if (!m) m = styleCache[id] = Object.create(null);
  if (m[prop] !== v) { m[prop] = v; el(id).style[prop] = v; }
}

// ───────── 指針式儀表（半圓形）─────────
// 時速表 0～100 km/h，超過速限的區段是紅色；轉速表 0～3000 rpm，綠色區是省油的 1000～1700，紅色區是 2400 以上
const TACH_MAX = 3000, SPEED_MAX = 100;
function buildGauge(svgId, needleId, max, minor, major, label, zones) {
  const NS = 'http://www.w3.org/2000/svg', svg = $(svgId), cx = 60, cy = 58, R = 48;
  const pt = (v, r) => { const a = Math.PI * (1 - v / max); return [cx + Math.cos(a) * r, cy - Math.sin(a) * r]; };
  const add = (tag, attrs, txt) => {
    const e = document.createElementNS(NS, tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (txt !== undefined) e.textContent = txt;
    svg.insertBefore(e, $(needleId));
    return e;
  };
  const band = (v0, v1) => { const [x0, y0] = pt(v0, R), [x1, y1] = pt(v1, R); return `M${x0.toFixed(1)} ${y0.toFixed(1)}A${R} ${R} 0 0 1 ${x1.toFixed(1)} ${y1.toFixed(1)}`; };
  let last;
  for (const [v0, v1, color] of [[0, max, '#2b3542'], ...zones]) {
    last = add('path', { d: band(v0, v1), stroke: color, 'stroke-width': 5, fill: 'none' });
  }
  for (let v = 0; v <= max; v += minor) {
    const big = v % major === 0, [x0, y0] = pt(v, R + 2.5), [x1, y1] = pt(v, R - (big ? 8 : 5));
    add('line', { x1: x0.toFixed(1), y1: y0.toFixed(1), x2: x1.toFixed(1), y2: y1.toFixed(1), stroke: '#dfe6ee', 'stroke-width': big ? 1.6 : 0.8 });
    if (big) {
      const [tx, ty] = pt(v, R - 15);
      add('text', { x: tx.toFixed(1), y: (ty + 3).toFixed(1), 'text-anchor': 'middle', 'font-size': 8.5, fill: '#dfe6ee', 'font-weight': 700 }, label(v));
    }
  }
  return (from) => last.setAttribute('d', band(from, max));   // 改紅色區的起點
}
let bandFrom = LIMIT_KMH;
const speedBand = buildGauge('speedo', 'speedNeedle', SPEED_MAX, 10, 20, (v) => v, [[LIMIT_KMH, SPEED_MAX, '#d43c3c']]);
buildGauge('tach', 'tachNeedle', TACH_MAX, 250, 500, (v) => v / 100, [[1000, 1700, '#2f9e63'], [2400, TACH_MAX, '#d43c3c']]);

// ───────── 小地圖 ─────────
// 道路、路線、站牌不會變，先畫在另一張畫布上，每次只要貼上去再畫會動的東西
const mapCtx = $('map').getContext('2d'), S = 200, PAD = 14;
const base = document.createElement('canvas');
base.height = S;
const K = (S - PAD * 2) / (WORLD + 40), tmp = {};
// 保持兩軸同一比例，向東多留迴車圈和車頭箭頭的空間。
const cityWidth = S + Math.ceil((CITY_EAST - WORLD) * K);
const route = [], routeGrid = [];   // 路線的取樣點：小地圖座標、道路平面座標 { x, z, leg, s, tx, tz }（兩個陣列一一對應）
let stopPts = [], depotPt = [0, 0], depotRoadPt = [0, 0], lastStopIdx = 0;
// 公車在路線上的哪個取樣點：方向要跟公車一致（同一條路來回都經過時才不會抓到對向那段）
function nearest(x, z, fx = 0, fz = 0) {
  let k0 = 0, best = Infinity;
  for (let k = 0; k < routeGrid.length; k++) {
    const p = routeGrid[k], dx = p.x - x, dz = p.z - z;
    const d = dx * dx + dz * dz + (p.tx * fx + p.tz * fz < 0 ? 900 : 0);
    if (d < best) { best = d; k0 = k; }
  }
  return k0;
}
function stopIndex(st) {
  for (let k = 0; k < routeGrid.length; k++) { const p = routeGrid[k]; if (p.leg === st.leg && p.s >= st.s - 0.1) return k; }
  return routeGrid.length - 1;
}
// 格子座標 → 小地圖上的位置（跟著道路的彎度）
function P(x, z) { warp(x, z, tmp); return [PAD + (tmp.x + 20) * K, PAD + (tmp.z + 20) * K]; }
function path(g, pts) { pts.forEach(([x, z], n) => g[n ? 'lineTo' : 'moveTo'](...P(x, z))); }
function line(g, ax, az, bx, bz) {
  const n = Math.max(1, Math.round(Math.hypot(bx - ax, bz - az) / 25)), pts = [];
  for (let k = 0; k <= n; k++) pts.push([ax + (bx - ax) * k / n, az + (bz - az) * k / n]);
  path(g, pts);
}
// 駕訓班的小地圖：場地座標 → 畫布位置（場地是長條形，整個放進去）
const SK = (S - 16) / (BOUND.z1 - BOUND.z0), SP = (x, z) => [S / 2 + (x - (BOUND.x0 + BOUND.x1) / 2) * SK, 8 + (z - BOUND.z0) * SK];
function drawBase() {
  const width = app.school ? S : cityWidth;
  base.width = mapCtx.canvas.width = width;
  const g = base.getContext('2d');
  g.fillStyle = 'rgba(14,20,30,.78)';
  roundRect(g, 0, 0, width, S, 14); g.fill();
  if (app.school) {
    g.fillStyle = '#39404c';
    g.fillRect(...SP(BOUND.x0, BOUND.z0), (BOUND.x1 - BOUND.x0) * SK, (BOUND.z1 - BOUND.z0) * SK);
    g.strokeStyle = '#3fa9ff'; g.lineWidth = 2.5; g.lineCap = 'round'; g.lineJoin = 'round';
    g.beginPath();
    let down = false;
    for (const p of ROUTE) { if (!p) { down = false; continue; } g[down ? 'lineTo' : 'moveTo'](...SP(p[0], p[1])); down = true; }
    g.stroke();
    return;
  }
  g.strokeStyle = '#85a79c'; g.lineWidth = 1.6;
  g.beginPath(); path(g, cityBoundary); g.stroke();
  g.strokeStyle = '#5a6272'; g.lineCap = 'round'; g.lineJoin = 'round';
  for (const e of EDGES) {
    g.lineWidth = Math.max(2, e.type.half * 2 * K);
    g.beginPath(); path(g, e.line.pts); g.stroke();
  }
  // 山路與迴車圈是額外路段，未收在 EDGES。
  // 北環大道往東延伸的那一段跟市區同寬，照實際路緣塗滿
  g.fillStyle = g.strokeStyle;
  g.beginPath(); path(g, [...northCurb, [CITY_EAST, eastRoad.south], [eastRoad.start, eastRoad.south], [GATE, 113.15]]); g.fill();
  g.lineWidth = 2.5;
  g.beginPath(); path(g, hillAxis); path(g, turnAround);
  line(g, ...crossing(0, 16), ...alleyEnd[0]); g.stroke();
  // 路線不畫在底圖上（顏色會隨進度變），只先算好路線上每個取樣點在小地圖的位置。圓環那段照實際繞的弧線
  route.length = 0; routeGrid.length = 0;
  const hs = busRoute.halves;
  hs.forEach((h, leg) => {
    const lat = h.type.half / 2;
    for (let s = 0; s < h.len; s += 8) { const p = h.P(s, lat); routeGrid.push({ x: p.x, z: p.z, leg, s, tx: p.tx, tz: p.tz }); }
    const next = hs[leg + 1];
    if (next && (h.to.rb || h.to.kind === 'hill')) for (const [x, z] of junctionPath(h, lat, h.len - 1, next, next.type.half / 2, 1)) routeGrid.push({ x, z, leg, s: h.len, tx: 0, tz: 0 });
  });
  for (const p of routeGrid) route.push(P(p.x, p.z));
  stopPts = stops.map((s) => P(s.x, s.z));
  depotPt = P(DEPOT.cx, DEPOT.cz);
  depotRoadPt = P(DEPOT.xc, DEPOT.roadZ);
  lastStopIdx = stops.length ? stopIndex(stops[stops.length - 1]) : 0;
}
function strokeRouteRange(g, k0, k1, color) {
  if (k1 <= k0) return;
  g.strokeStyle = color; g.beginPath();
  g.moveTo(route[k0][0], route[k0][1]);
  for (let k = k0 + 1; k <= k1; k++) g.lineTo(route[k][0], route[k][1]);
  g.stroke();
}
const ARROW = 1.45;   // 小地圖上公車箭頭的放大倍率（使用者：看不清楚；畫布固定尺寸，各螢幕一起等比放大）
const mapBusC = { x: 0, z: 0 };
let mapSigX = NaN, mapSigZ = NaN, mapSigH = NaN, mapSigNext = -1, mapSigFinal = false, mapSigPlan = null, mapSigSchool = null;
function drawMap(nav) {
  if (!nav && bus.x === mapSigX && bus.z === mapSigZ && bus.h === mapSigH && game.next === mapSigNext && game.final === mapSigFinal && plan === mapSigPlan && app.school === mapSigSchool) return;
  mapSigX = bus.x; mapSigZ = bus.z; mapSigH = bus.h; mapSigNext = game.next; mapSigFinal = game.final; mapSigPlan = plan; mapSigSchool = app.school;
  const g = mapCtx;
  g.clearRect(0, 0, base.width, S);
  g.drawImage(base, 0, 0);
  if (app.school) {
    // 公車（下一個項目的黃點不顯示，使用者說不用）
    const fx = Math.sin(bus.h), fz = Math.cos(bus.h), [x, z] = SP(bus.x - OX + fx * dims.mid, bus.z - OZ + fz * dims.mid);
    g.fillStyle = '#ff4d5e'; g.strokeStyle = '#000'; g.lineWidth = 1.6 * ARROW; g.lineJoin = 'round';   // 公車箭頭：跟一般關卡一樣，縮小、紅色加黑邊
    g.beginPath();
    g.moveTo(x + fx * 6.6 * ARROW, z + fz * 6.6 * ARROW);
    g.lineTo(x - (fx * 4.8 + fz * 4.5) * ARROW, z - (fz * 4.8 - fx * 4.5) * ARROW);
    g.lineTo(x - (fx * 4.8 - fz * 4.5) * ARROW, z - (fz * 4.8 + fx * 4.5) * ARROW);
    g.closePath(); g.fill(); g.stroke();
    return;
  }
  // 路線顏色跟站牌一樣：已走過的是灰色、到下一站的是黃色、之後的是亮綠色
  if (plan) {
    g.lineWidth = 3.5; g.lineJoin = 'round'; g.lineCap = 'round';
    const next = game.final ? lastStopIdx : stopIndex(stops[game.next]);
    const prev = game.final ? lastStopIdx : game.next ? stopIndex(stops[game.next - 1]) : 0;
    strokeRouteRange(g, 0, plan.leg < 0 ? prev : Math.max(prev, stopIndex({ leg: plan.leg, s: plan.s })), '#b4bcc8');
    if (!game.final) strokeRouteRange(g, next, route.length - 1, '#2bff9a');
    g.strokeStyle = '#ffd54a'; g.beginPath(); g.moveTo(...P(bg.x, bg.z));
    // 在路口內只畫剩下的弧線，避免把車頭連回圓環入口。
    let from = 0, nearestD = Infinity;
    for (let k = 0; k < plan.firstEnd; k++) {
      const p = plan.points[k];
      const d = (p.x - bg.x) ** 2 + (p.z - bg.z) ** 2;
      if (d < nearestD) { nearestD = d; from = k + 1; }
    }
    for (let k = from; k < plan.points.length; k++) g.lineTo(...plan.points[k].xy);
    g.lineTo(...(game.final ? depotRoadPt : stopPts[game.next]));
    if (game.final) g.lineTo(...depotPt);
    g.stroke();
  } else if (route.length > 1 && !app.free) {   // 自由駕駛不畫路線與站
    const here = nearest(bg.x, bg.z, bg.fx, bg.fz), stop = stops[game.next], ns = stop ? stopIndex(stop) : here, last = route.length - 1;
    const to = ns >= here ? ns : last;   // 下一站在後面（剛跑完一圈）時，黃色畫到路線尾端
    g.lineWidth = 3.5; g.lineCap = 'round'; g.lineJoin = 'round';
    strokeRouteRange(g, 0, here, '#b4bcc8');
    strokeRouteRange(g, here, to, '#ffd54a');
    strokeRouteRange(g, to, last, '#2bff9a');
  }
  // 導航提示的路口：橘色圓圈
  if (nav) { warp(nav.node.x, nav.node.z, tmp); g.strokeStyle = '#ff9a2e'; g.lineWidth = 3.5; g.beginPath(); g.arc(PAD + (tmp.x + 20) * K, PAD + (tmp.z + 20) * K, 9 + 2 * Math.sin(app.time * 6), 0, 7); g.stroke(); }
  // 站牌：下一站是黃點加白框（大小都一樣）、還沒到的站是亮綠點、已經過的站是暗灰點
  for (let n = 0; n < (app.free ? 0 : stops.length); n++) {
    const on = !game.final && n === game.next, pt = stopPts[n];
    g.fillStyle = on ? '#ffd54a' : n > game.next ? '#2bff9a' : '#b4bcc8';
    g.beginPath(); g.arc(pt[0], pt[1], 6, 0, 7); g.fill();
    g.strokeStyle = on ? '#fff' : '#10141c'; g.lineWidth = 2; g.stroke();
  }
  // 總站：藍色方塊（最後一站下完客後變成黃點加白框，要回去）
  g.fillStyle = game.final ? '#ffd54a' : '#7fd4ff'; g.strokeStyle = game.final ? '#fff' : '#10141c'; g.lineWidth = 2;
  g.beginPath(); g.rect(depotPt[0] - 5.5, depotPt[1] - 5.5, 11, 11); g.fill(); g.stroke();
  const c = busCenterInto(mapBusC), fx = Math.sin(bus.h), fz = Math.cos(bus.h), x = PAD + (c.x + 20) * K, z = PAD + (c.z + 20) * K;
  g.fillStyle = '#ff4d5e'; g.strokeStyle = '#000'; g.lineWidth = 1.6 * ARROW; g.lineJoin = 'round';   // 公車箭頭：紅色加黑邊（下一站是黃點加白框，黑邊才不會跟它混在一起）；縮小到原本的六成（使用者說太大）
  g.beginPath();
  g.moveTo(x + fx * 6.6 * ARROW, z + fz * 6.6 * ARROW);
  g.lineTo(x - (fx * 4.8 + fz * 4.5) * ARROW, z - (fz * 4.8 - fx * 4.5) * ARROW);
  g.lineTo(x - (fx * 4.8 - fz * 4.5) * ARROW, z - (fz * 4.8 + fx * 4.5) * ARROW);
  g.closePath(); g.fill(); g.stroke();
}
// 換關卡後呼叫：重畫小地圖的底圖
let frameNo = 0, cachedNav = null, cachedRing = null;
let plan = null, spoken = '', voice = null, nearSpoken = false;
let departed = -1, straightUntil = 0, depotHold = false;   // departed：已經出發離開的站數，-1 是還沒從總站出發
export function stopVoice() {
  if (voice) { window.speechSynthesis.cancel(); voice = null; }
}
function announce(key, message, near = false) {
  if (app.muted || app.paused || (spoken === key && (!near || nearSpoken)) || !window.speechSynthesis || !window.SpeechSynthesisUtterance) return;
  spoken = key; nearSpoken = near;
  try {
    stopVoice();
    const utterance = new SpeechSynthesisUtterance(message);
    utterance.lang = 'zh-TW';
    utterance.onend = utterance.onerror = () => { if (voice === utterance) voice = null; };
    voice = utterance;
    window.speechSynthesis.speak(utterance);
  } catch { voice = null; }   // 瀏覽器不支援時仍顯示文字
}
export function resetHud() {
  stopVoice(); spoken = ''; nearSpoken = false; plan = null;
  departed = -1; straightUntil = 0; depotHold = false;
  frameNo = 0; cachedNav = cachedRing = null;
  mapSigX = NaN; lastSpeedDeg = lastTachDeg = lastClutchPct = lastGasPct = lastBrakePct = lastRpmVal = lastScoreKey = lastTimerKey = lastStopKey = NaN;
  lastTurnHidden = lastLookOn = null;
  drawBase();
}

// 原線與繞道共用同一組有方向的道路。只在換路、換站或錯過站牌時重新取樣。
const at = {};
// 自強路是單一路段，坡底的轉彎不在路段接點，另外給位置：上坡從 x=782 開始右轉並直接接髮夾彎，下坡在路口停止線左轉。
const [hillUp, hillDown] = hillRoad.halves, [stopA, stopB] = downhillStopLine;
const HILL_RIGHT = { side: 'R', sharp: true, key: 'hill-up', node: { x: 794, z: 119 } }, HILL_RIGHT_S = 782 - GATE;
const HILL_LEFT = { side: 'L', key: 'hill-down', node: { x: 805, z: 114 } };
const HILL_LEFT_S = hillRoad.len - hillRoad.line.project((stopA[0] + stopB[0]) / 2, (stopA[1] + stopB[1]) / 2, -1, {}).s;
function navInfo(target, fromLeg) {
  const hs = busRoute.halves;
  if (!target || !hs.length) { plan = null; return null; }
  if (!locate(bg.x, bg.z, Math.atan2(bg.fx, bg.fz), at)) {
    if (plan && (plan.target !== target.leg || plan.end !== target.s)) plan = null;
    return null;
  }
  const h = at.half, goal = hs[target.leg], missed = h === goal && at.s > target.s + 12;
  // 路口內定位可能跳到橫向道路，等車進入出口再換路。北環大道接自強路上坡處是連續路段，不用等，提示才不會中斷。
  if (plan && plan.target === target.leg && plan.end === target.s &&
      (at.s < h.sIn || at.s > h.sOut) && h !== plan.hs[0] && !(h === hillUp && plan.hs[1] === hillUp)) return null;
  if (!plan || plan.hs[0] !== h || plan.target !== target.leg || plan.end !== target.s || plan.missed !== missed) {
    const leg = hs.findIndex((q, i) => i >= fromLeg && i <= target.leg && q === h && !(i === target.leg && missed));
    const path = leg < 0 ? detour(h, goal) : hs.slice(leg, target.leg + 1);
    if (!path) { plan = null; return null; }
    const points = [];
    let firstEnd = 0;
    path.forEach((road, i) => {
      const next = path[i + 1], lat = road.type.half / 2;
      const end = next ? road.sOut : target.s;
      for (let s = road.sIn; s < end; s += 6) {
        const p = road.P(s, lat);
        points.push({ x: p.x, z: p.z, xy: P(p.x, p.z) });
      }
      if (next) for (const [x, z] of junctionPath(road, lat, end, next, next.type.half / 2, next.sIn)) points.push({ x, z, xy: P(x, z) });
      if (!i) firstEnd = points.length;
    });
    plan = { hs: path, target: target.leg, end: target.s, missed, points, firstEnd, leg };
  }
  plan.s = at.s;
  const next = plan.hs[1];
  if (h === hillUp && at.s < HILL_RIGHT_S) return { ...HILL_RIGHT, dist: HILL_RIGHT_S - at.s };
  if (next === hillUp) return { ...HILL_RIGHT, dist: h.len - at.s + HILL_RIGHT_S };
  if (!next) return null;
  if (h === hillDown) return at.s < HILL_LEFT_S ? { ...HILL_LEFT, dist: HILL_LEFT_S - at.s } : null;   // 左轉後接回北環大道的接點不是路口，不報直行
  if (h === hillUp) return { side: 'U', node: h.to, dist: h.sOut - at.s };
  return { side: turnOf(h, next), node: h.to, dist: h.sOut - at.s, exitNo: h.to.rb ? rbExitNo(h, next) : 0 };
}

// 沿用進環前選定的入口與出口，避免環道中定位到別的路臂。
function ringInfo() {
  const hs = plan?.hs;
  if (!hs) return null;
  for (let j = 0; j < hs.length - 1; j++) {
    const n = hs[j].to;
    if (!n.rb || Math.hypot(bg.x - n.x, bg.z - n.z) > RB.outer + (j === 0 ? 20 : 1)) continue;   // 正要進這個圓環時範圍放寬：「10公尺後」消失到車身進環之間也接著顯示出口編號（2026-12-18 使用者）
    const exitNo = rbExitNo(hs[j], hs[j + 1]);
    if (!exitNo) return null;
    const m = n.arms.length, k0 = hs[j].armIn.k, th0 = hs[j].armIn.th, TAU = Math.PI * 2;
    const prog = (th) => ((th0 - th) % TAU + TAU) % TAU;   // 從進口往行進方向轉了多少
    const nose = dims.zf - dims.mid, p0 = prog(Math.atan2(bg.z + bg.fz * nose - n.z, bg.x + bg.fx * nose - n.x)), p = p0 > TAU - 0.3 ? 0 : p0;   // 用車頭的位置算；車頭還沒過進口中心線時角度會繞到將近一圈，當成 0
    let next = exitNo;
    for (let e = 1; e <= exitNo; e++) if (prog(n.arms[(k0 - e + m) % m].th) > p) { next = e; break; }   // 還沒經過的第一個出口：車頭過了出口中心線才算經過（2026-12-18 使用者；原本離中心線還有約 4.5 公尺就算經過）
    return { exitNo, next };
  }
  return null;
}

// 回總站走西向車道，在黃網線左轉進站。
const nearDepot = () => Math.abs(bg.z - DEPOT.roadZ) < 16 && Math.abs(bg.x - DEPOT.xc) < 24;

let lastSpeedDeg = NaN, lastTachDeg = NaN, lastClutchPct = NaN, lastGasPct = NaN, lastBrakePct = NaN, lastRpmVal = NaN, lastScoreKey = NaN, lastTimerKey = NaN, lastStopKey = NaN;
let lastTurnHidden = null, lastLookOn = null;
function showElapsed(seconds) {
  const t = Math.floor(seconds);
  if (t !== lastTimerKey) {
    lastTimerKey = t;
    text('stopTimer', '用時 ' + Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0'));
  }
  cls('stopTimer', 'late', false);
}

export function updateHud() {
  const sc = app.school ? schoolInfo() : null;
  const onDepotGround = !sc && DEPOT.contains(bus.x, bus.z);
  const inDepot = game.final && onDepotGround;
  const s = sc ? null : stops[game.next], absV = Math.abs(bus.v), kmh = Math.round(absV * 3.6);
  // 要去的地方：下一站，或駕訓班的下一個項目（tx, tz：相對於公車的位置；fx, fz：公車的朝向）
  let tx, tz, fx = bg.fx, fz = bg.fz;
  if (sc) {
    fx = Math.sin(bus.h); fz = Math.cos(bus.h);
    tx = sc.target[0] - (bus.x - OX + fx * dims.mid); tz = sc.target[1] - (bus.z - OZ + fz * dims.mid);
    const scVal = Math.max(0, school.score);
    if (scVal !== lastScoreKey) { lastScoreKey = scVal; setScore(scVal + ' 分'); }
    const sk = 100000 + sc.n * 100 + sc.total;
    if (sk !== lastStopKey) { lastStopKey = sk; text('stopNo', `第 ${sc.n}/${sc.total} 項`); }   // 上面寫第幾項／全部項目，下面只寫項目名稱（使用者：字才不會被切掉）
    text('stopName', sc.name);
    showElapsed(school.time);
  } else if (app.free) {   // 自由駕駛：沒有下一站、時限與終點
    if (lastStopKey !== -1) { lastStopKey = -1; text('stopNo', ''); }
    text('stopName', '自由駕駛');
    showElapsed(game.stats.time);
  } else if (game.final) {   // 最後一站下完客：回總站倒車入庫
    tx = DEPOT.cx - bg.x; tz = DEPOT.cz - bg.z;
    if (game.score !== lastScoreKey) { lastScoreKey = game.score; setScore(game.score + ' 分'); }
    if (lastStopKey !== -2) { lastStopKey = -2; text('stopNo', '終點'); }
    text('stopName', DEPOT.name);
    lastTimerKey = NaN;
    text('stopTimer', inDepot ? '倒車入庫' : '開回總站');   // 還沒開到總站前不提倒車入庫（使用者）
    cls('stopTimer', 'late', false);
  } else {
    tx = s.x - bg.x; tz = s.z - bg.z;
    if (game.score !== lastScoreKey) { lastScoreKey = game.score; setScore(game.score + ' 分'); }
    const sk = game.next * 1000 + stops.length;
    if (sk !== lastStopKey) { lastStopKey = sk; text('stopNo', `第 ${game.next + 1}/${stops.length} 站`); }   // 上面寫第幾站／全部站數，下面只寫站名（跟駕訓班一樣，站名才不會被切掉）
    text('stopName', s.name);
    const t = Math.ceil(Math.abs(game.timeLeft)), late = game.timeLeft < 0, tk = late ? -t - 1 : t;
    if (tk !== lastTimerKey) {
      lastTimerKey = tk;
      text('stopTimer', (late ? '誤點 ' : '剩餘 ') + Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0'));   // 還來得及是「剩餘」，超過了是「誤點」
    }
    cls('stopTimer', 'late', late);
  }
  text('kmh', kmh);
  if (bandFrom !== limitKmh) speedBand(bandFrom = limitKmh);   // 進出速限 30 的山路時，時速表紅色區跟著變
  cls('kmh', 'over', kmh > limitKmh);
  const speedDeg = Math.round(clamp(absV * 3.6 / SPEED_MAX, 0, 1) * 180 - 90);
  if (speedDeg !== lastSpeedDeg) { lastSpeedDeg = speedDeg; style('speedNeedle', 'transform', `rotate(${speedDeg}deg)`); }
  cls('speedNeedle', 'red', kmh > limitKmh);
  text('gearTxt', eng.gear);
  cls('gearBox', 'off', !eng.on);
  const tachDeg = Math.round(clamp(eng.rpm / TACH_MAX, 0, 1) * 180 - 90);
  if (tachDeg !== lastTachDeg) { lastTachDeg = tachDeg; style('tachNeedle', 'transform', `rotate(${tachDeg}deg)`); }
  cls('tachNeedle', 'red', eng.rpm > 2400);
  const rpmVal = Math.round(eng.rpm / 10) * 10;
  if (rpmVal !== lastRpmVal) { lastRpmVal = rpmVal; text('rpmTxt', rpmVal); }
  const clutchPct = Math.round(eng.clutch * 100);
  if (clutchPct !== lastClutchPct) { lastClutchPct = clutchPct; style('clutchFill', 'height', clutchPct + '%'); }
  const gasPct = Math.round(input.gas * 100);
  if (gasPct !== lastGasPct) { lastGasPct = gasPct; style('gasFill', 'height', gasPct + '%'); }
  const brakePct = Math.round(input.brake * 100);
  if (brakePct !== lastBrakePct) { lastBrakePct = brakePct; style('brakeFill', 'height', brakePct + '%'); }
  cls('clutch', 'free', eng.clutch >= CLUTCH_BITE);

  cls('indL', 'on', lampOn('L'));
  cls('indR', 'on', lampOn('R'));
  cls('sigL', 'on', bus.signal === 'L');
  cls('sigR', 'on', bus.signal === 'R');
  cls('hazard', 'on', bus.hazard);
  cls('hazard', 'lit', bus.hazard && bus.blink);
  cls('hand', 'on', bus.hand);
  cls('ign', 'on', eng.on);
  text('ignTxt', eng.on ? '熄火' : eng.crank > 0 ? '發動中' : '發動');
  cls('ign', 'crank', eng.crank > 0);
  cls('wPark', 'on', bus.hand);
  cls('wDoor', 'on', bus.doors);
  cls('doorBtn', 'on', bus.doors);
  text('headBtn', bus.headlights === LAMP.high ? '遠光' : bus.headlights === LAMP.low ? '近光' : '大燈');
  cls('headBtn', 'low', bus.headlights === LAMP.low);
  cls('headBtn', 'high', bus.headlights === LAMP.high);
  cls('wiperBtn', 'on', bus.wiper);
  cls('wStop', 'on', game.bell);

  // 目標名稱旁的三角形固定朝上，不再隨車頭方向轉（使用者：已經有轉彎提示了，不需要）

  const hs = busRoute.halves, endTarget = hs.length ? { leg: hs.length - 1, s: hs.at(-1).len - DEPOT.xc } : null;
  const navFrom = game.final ? (stops.length ? stops.at(-1).leg : 0) : game.next === 0 ? 0 : stops[game.next - 1]?.leg ?? 0, navTo = game.final ? endTarget : s;
  // 導航語音等出發才播：總站要發動、放手煞車、入檔；各站（含末站後回庫）車門一關就播，不等起步。
  const completed = game.final ? stops.length : game.next;
  const leaving = !sc && !app.free && completed > departed;
  const ready = completed === 0 && !game.final ? eng.on && !bus.hand && eng.gear !== 'N' : !bus.doors;
  const setOff = leaving && ready;
  const mapTick = frameNo++ % 4 === 0 || setOff;
  // 末站後一轉進總站門口就不再重算導航，直到開離總站一帶；不然轉彎中定位到對向車道會跳出別的轉彎提示。
  if (sc || !game.final) depotHold = false;
  else if (onDepotGround || (bg.z > DEPOT.roadZ && Math.abs(bg.x - DEPOT.xc) < DEPOT.gateHalf + 4 && bg.fz > 0.3)) depotHold = true;
  else if (depotHold && (Math.abs(bg.x - DEPOT.xc) > DEPOT.hw + 8 || bg.z < DEPOT.roadZ - 12)) depotHold = false;
  // 出庫時車頭朝北穿過門口，也先維持「出庫後右轉」，等轉正再接一般導航。
  const exiting = !sc && completed === 0 && !game.final && game.served === 0 && bg.z > DEPOT.roadZ && Math.abs(bg.x - DEPOT.xc) < DEPOT.hw + 2 && bg.fz < -0.3;
  if (sc || app.free || onDepotGround || depotHold || exiting) plan = cachedNav = cachedRing = null;
  else if (mapTick) { cachedNav = navInfo(navTo, navFrom); cachedRing = ringInfo(); }
  const nav = cachedNav, ring = cachedRing;
  // 出庫和回總站的專用提示
  let depText = '';
  if (!sc && !app.free && !game.final && game.next === 0 && game.served === 0 && hs.length) {
    if (exiting || (bg.z > DEPOT.z0 + 1 && bg.z < DEPOT.z0 + DEPOT.D + 2 && Math.abs(bg.x - DEPOT.xc) < DEPOT.hw + 2)) depText = '出庫後右轉';
  }
  if (!sc && game.final) {
    const r10 = (v) => Math.max(10, Math.round(v / 10) * 10);
    if (!inDepot && !plan?.missed && Math.abs(bg.z - DEPOT.roadZ) < 24 && bg.x > DEPOT.xc - 10 && bg.x < hs.at(-1).from.x + 20 && bg.fx < -0.5) {
      const d = bg.x - DEPOT.xc;
      depText = d > 14 ? r10(d) + '公尺後總站在左邊' : '從黃網線左轉進總站';
    }
  }
  const inRing = ring && (!nav || nav.dist < 5);   // 「10公尺後進圓環」顯示完（四捨五入到 0 公尺）才換成「第 N 個出口出去」；這段不播語音（只播剩兩個、一個出口）
  if (inRing) depText = `第 ${ring.exitNo} 個出口出去` + (ring.next === ring.exitNo ? '（下個出口）' : ring.next === ring.exitNo - 1 ? '（下下個出口）' : '');
  const metres = nav ? Math.round(nav.dist / 10) * 10 : 0;
  const upcoming = nav && nav.dist <= 100 && metres > 0;
  const straight = nav?.side === 'S' && !nav.exitNo;
  if (setOff) {
    departed = completed;
    // 同一路段就能到下一站、下一個路口直行或距轉彎還遠，都先報直行。
    straightUntil = !depText && plan && (!nav || straight || nav.dist > 100) ? app.time + 3 : 0;
  }
  const showStraight = !depText && (upcoming ? straight : app.time < straightUntil);
  const showTurn = !!(depText || upcoming || showStraight);
  const turnHidden = !showTurn;
  if (lastTurnHidden !== turnHidden) { lastTurnHidden = turnHidden; el('turn').hidden = turnHidden; }
  if (showTurn) {
    // 以畫面顯示的十公尺刻度判定，首次就顯示 30 公尺時只播近距離提示。
    let message = depText, direction = '', action = depText.replace(/^\d+公尺後/, ''), near = false;
    if (!depText) {
      action = showStraight && !straight ? '出站直行' : nav.key ?? plan.hs[0].id + '/' + plan.hs[1].id;
      if (showStraight) message = '繼續直行';
      else if (nav.side === 'U') message = '前方迴車圈迴轉';
      else {
        near = metres <= 30;
        direction = nav.exitNo ? `進圓環，第 ${nav.exitNo} 個出口出去` : nav.side === 'L' ? '左轉' : nav.sharp ? '右急彎' : '右轉';
        message = metres + '公尺後' + direction;
      }
    }
    text('turn', message);
    // 進環後保留出口編號，只在剩兩個或一個出口時播報。
    if ((!leaving || setOff) && (!inRing || ring.next >= ring.exitNo - 1)) {
      announce(completed + '/' + action, near ? '前方' + direction : message, near);
    }
  }
  let hint = '';
  const sv = game.service, still = Math.abs(bus.v) < 0.2;
  const parkedFinal = !sc && game.final && (() => { const c = busCenterInto(mapBusC), p = DEPOT.pose(c.x, c.z, bus.h); return Math.abs(bus.v) < 0.15 && Math.abs(p.dx) < 1.0 && Math.abs(p.dz) < 1.5 && Math.abs(p.dh) < 0.18; })();   // 回總站停好了：接著要換 N 檔、拉手煞車、關大燈與雨刷、熄火才算結束
  if (parkedFinal) hint = eng.gear !== 'N' ? '請完成停車程序' : !bus.hand ? '拉手煞車' : bus.headlights ? '關閉大燈' : bus.wiper ? '關閉雨刷' : eng.on ? '按發動鈕熄火' : '完成';   // 順序：空檔、手煞車、熄火（2026-12-03 使用者：跟駕訓班一樣）
  else if (eng.crank > 0) hint = sc ? '按住「發動」，離合器不要放' : '按住「發動」到引擎點著';
  else if (!eng.on) hint = !sc || eng.clutch >= CLUTCH_BITE ? '按住「發動」到引擎點著' : '踩離合器到底，按住「發動」';
  else if (bus.doors) hint = sv && !sv.done ? '乘客上下車中…' : '按「車門」關門';
  else if (sc) hint = bus.hand && (eng.gear !== 'N' || !still) ? '放開手煞車' : sc.hint;
  else if (app.free) hint = bus.hand && (eng.gear !== 'N' || !still) ? '放開手煞車' : '';
  else if (game.final) hint = inDepot ? (bus.hazard ? '轉好車頭後，倒車入庫到中間那格' : '打雙黃燈，準備倒車入庫')
    : nearDepot() ? (signalOn('L') ? '禮讓來車，左轉進總站' : '打左燈，準備進總站') : '';
  else if (waitingDepart() && !signalOn('L')) hint = '出站先打左燈';
  else if (zone.inZone) hint = still ? '按「車門」開門' : '請停在公車停靠區內';
  else if (zone.dist < 45 && zone.along < 0 && !still && !signalOn('R')) hint = '進站先打右燈';
  else if (zone.dist < 12 && still) hint = '對準公車停靠區';
  else if (bus.hand && (eng.gear !== 'N' || !still)) hint = '放開手煞車';
  text('hint', hint);
  {   // 轉頭鈕只有駕駛座視角有用，車外視角直接隱藏（並回正）
    const on = app.camMode === 0;
    if (lastLookOn !== on) { lastLookOn = on; el('lookL').hidden = !on; el('lookR').hidden = !on; if (!on) app.look = 0; }
  }
  if (mapTick) drawMap(showTurn ? nav : null);   // 小地圖與轉彎導航同步每 4 格更新（15 Hz）
}