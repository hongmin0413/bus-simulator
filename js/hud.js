// 儀表、提示文字與小地圖
import { WORLD, LIMIT_KMH, CLUTCH_BITE, SHIFT_UP, SHIFT_DOWN, warp, clamp, $ } from './config.js';
import { EDGES, RB, locate, turnOf, rbExitNo, junctionPath } from './roadnet.js';
import { stops, route as busRoute, roundRect } from './world.js';
import { bus, bg, eng, game, zone, input, busCenter } from './state.js';
import { dims, DEPOT, angDiff } from './config.js';
import { lampOn } from './signals.js';
import { waitingDepart, signalOn } from './rules.js';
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
// 分數框寬度固定（跟下面兩顆按鈕對齊），分數位數多放不下時縮小字級；短字數跳過強制回流
let scoreFitLen = 0, scoreShrunk = false;
function fitScore(v) {
  if (v.length <= 5 && !scoreShrunk) { scoreFitLen = v.length; return; }
  if (v.length === scoreFitLen) return;
  scoreFitLen = v.length;
  const b = el('scoreText');
  if (scoreShrunk) { b.style.fontSize = ''; scoreShrunk = false; }
  if (b.clientWidth && b.scrollWidth > b.clientWidth) {
    b.style.fontSize = `${Math.floor(parseFloat(getComputedStyle(b).fontSize) * b.clientWidth / b.scrollWidth * 10) / 10}px`;
    scoreShrunk = true;
  }
}
function setScore(v) { if (cache.scoreText !== v) { text('scoreText', v); fitScore(v); } }
addEventListener('resize', () => { cache.scoreText = null; scoreFitLen = 0; scoreShrunk = true; });   // 畫面大小變了，下一格重新量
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
  };
  for (const [v0, v1, color] of [[0, max, '#2b3542'], ...zones]) {
    const [x0, y0] = pt(v0, R), [x1, y1] = pt(v1, R);
    add('path', { d: `M${x0.toFixed(1)} ${y0.toFixed(1)}A${R} ${R} 0 0 1 ${x1.toFixed(1)} ${y1.toFixed(1)}`, stroke: color, 'stroke-width': 5, fill: 'none' });
  }
  for (let v = 0; v <= max; v += minor) {
    const big = v % major === 0, [x0, y0] = pt(v, R + 2.5), [x1, y1] = pt(v, R - (big ? 8 : 5));
    add('line', { x1: x0.toFixed(1), y1: y0.toFixed(1), x2: x1.toFixed(1), y2: y1.toFixed(1), stroke: '#dfe6ee', 'stroke-width': big ? 1.6 : 0.8 });
    if (big) {
      const [tx, ty] = pt(v, R - 15);
      add('text', { x: tx.toFixed(1), y: (ty + 3).toFixed(1), 'text-anchor': 'middle', 'font-size': 8.5, fill: '#dfe6ee', 'font-weight': 700 }, label(v));
    }
  }
}
buildGauge('speedo', 'speedNeedle', SPEED_MAX, 10, 20, (v) => v, [[LIMIT_KMH, SPEED_MAX, '#d43c3c']]);
buildGauge('tach', 'tachNeedle', TACH_MAX, 250, 500, (v) => v / 100, [[1000, 1700, '#2f9e63'], [2400, TACH_MAX, '#d43c3c']]);

// ───────── 小地圖 ─────────
// 道路、路線、站牌不會變，先畫在另一張畫布上，每次只要貼上去再畫會動的東西
const mapCtx = $('map').getContext('2d'), S = 200, PAD = 14;
const base = document.createElement('canvas');
base.width = base.height = S;
const K = (S - PAD * 2) / (WORLD + 40), tmp = {};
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
  const g = base.getContext('2d');
  g.clearRect(0, 0, S, S);
  g.fillStyle = 'rgba(14,20,30,.78)';
  roundRect(g, 0, 0, S, S, 14); g.fill();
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
  g.strokeStyle = '#5a6272'; g.lineCap = 'round'; g.lineJoin = 'round';
  for (const e of EDGES) {
    g.lineWidth = Math.max(2, e.type.half * 2 * K);
    g.beginPath(); path(g, e.line.pts); g.stroke();
  }
  // 路線不畫在底圖上（顏色會隨進度變），只先算好路線上每個取樣點在小地圖的位置。圓環那段照實際繞的弧線
  route.length = 0; routeGrid.length = 0;
  const hs = busRoute.halves;
  hs.forEach((h, leg) => {
    const lat = h.type.half / 2;
    for (let s = 0; s < h.len; s += 8) { const p = h.P(s, lat); routeGrid.push({ x: p.x, z: p.z, leg, s, tx: p.tx, tz: p.tz }); }
    const next = hs[leg + 1];
    if (next && h.to.rb) for (const [x, z] of junctionPath(h, lat, h.len - 1, next, next.type.half / 2, 1)) routeGrid.push({ x, z, leg, s: h.len, tx: 0, tz: 0 });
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
function drawMap(nav) {
  const g = mapCtx;
  g.clearRect(0, 0, S, S);
  g.drawImage(base, 0, 0);
  if (app.school) {
    // 公車（下一個項目的黃點不顯示，使用者說不用）
    const fx = Math.sin(bus.h), fz = Math.cos(bus.h), [x, z] = SP(bus.x - OX + fx * dims.mid, bus.z - OZ + fz * dims.mid);
    g.fillStyle = '#ff4d5e'; g.strokeStyle = '#000'; g.lineWidth = 1.6; g.lineJoin = 'round';   // 公車箭頭：跟一般關卡一樣，縮小、紅色加黑邊
    g.beginPath();
    g.moveTo(x + fx * 6.6, z + fz * 6.6);
    g.lineTo(x - fx * 4.8 - fz * 4.5, z - fz * 4.8 + fx * 4.5);
    g.lineTo(x - fx * 4.8 + fz * 4.5, z - fz * 4.8 - fx * 4.5);
    g.closePath(); g.fill(); g.stroke();
    return;
  }
  // 路線顏色跟站牌一樣：已走過的是灰色、到下一站的是黃色、之後的是亮綠色
  if (game.final && stops.length) {
    const lastStop = stopPts[stops.length - 1];
    g.strokeStyle = '#ffd54a'; g.lineWidth = 3.5; g.lineJoin = 'round'; g.lineCap = 'round';
    g.beginPath();
    const endLeg = busRoute.halves.length - 1, endS = busRoute.halves[endLeg].len - DEPOT.xc;
    g.moveTo(lastStop[0], lastStop[1]);
    for (let k = lastStopIdx; k < routeGrid.length; k++) { const p = routeGrid[k]; if (p.leg === endLeg && p.s > endS) break; g.lineTo(route[k][0], route[k][1]); }
    g.lineTo(depotRoadPt[0], depotRoadPt[1]);
    g.lineTo(depotPt[0], depotPt[1]);
    g.stroke();
  } else if (route.length > 1) {
    const here = nearest(bg.x, bg.z, bg.fx, bg.fz), stop = stops[game.next], ns = stop ? stopIndex(stop) : here, last = route.length - 1;
    const to = ns >= here ? ns : last;   // 下一站在後面（剛跑完一圈）時，黃色畫到路線尾端
    g.lineWidth = 3.5; g.lineCap = 'round'; g.lineJoin = 'round';
    strokeRouteRange(g, 0, here, '#b4bcc8');
    strokeRouteRange(g, here, to, '#ffd54a');
    strokeRouteRange(g, to, last, '#2bff9a');
  }
  // 下一個要轉彎的路口：橘色圓圈
  if (nav) { warp(nav.node.x, nav.node.z, tmp); g.strokeStyle = '#ff9a2e'; g.lineWidth = 3.5; g.beginPath(); g.arc(PAD + (tmp.x + 20) * K, PAD + (tmp.z + 20) * K, 9 + 2 * Math.sin(app.time * 6), 0, 7); g.stroke(); }
  // 站牌：下一站是黃點加白框（大小都一樣）、還沒到的站是亮綠點、已經過的站是暗灰點
  for (let n = 0; n < stops.length; n++) {
    const on = !game.final && n === game.next, pt = stopPts[n];
    g.fillStyle = on ? '#ffd54a' : n > game.next ? '#2bff9a' : '#b4bcc8';
    g.beginPath(); g.arc(pt[0], pt[1], 6, 0, 7); g.fill();
    g.strokeStyle = on ? '#fff' : '#10141c'; g.lineWidth = 2; g.stroke();
  }
  // 總站：藍色方塊（最後一站下完客後變成黃點加白框，要回去）
  g.fillStyle = game.final ? '#ffd54a' : '#7fd4ff'; g.strokeStyle = game.final ? '#fff' : '#10141c'; g.lineWidth = 2;
  g.beginPath(); g.rect(depotPt[0] - 5.5, depotPt[1] - 5.5, 11, 11); g.fill(); g.stroke();
  const c = busCenter(), fx = Math.sin(bus.h), fz = Math.cos(bus.h), x = PAD + (c.x + 20) * K, z = PAD + (c.z + 20) * K;
  g.fillStyle = '#ff4d5e'; g.strokeStyle = '#000'; g.lineWidth = 1.6; g.lineJoin = 'round';   // 公車箭頭：紅色加黑邊（下一站是黃點加白框，黑邊才不會跟它混在一起）；縮小到原本的六成（使用者說太大）
  g.beginPath();
  g.moveTo(x + fx * 6.6, z + fz * 6.6);
  g.lineTo(x - fx * 4.8 - fz * 4.5, z - fz * 4.8 + fx * 4.5);
  g.lineTo(x - fx * 4.8 + fz * 4.5, z - fz * 4.8 - fx * 4.5);
  g.closePath(); g.fill(); g.stroke();
}
// 換關卡後呼叫：重畫小地圖的底圖
let frameNo = 0, cachedNav = null, cachedRing = null;
export function resetHud() { frameNo = 0; cachedNav = cachedRing = null; drawBase(); }

// 轉彎提示：公車在路線的哪個半邊（從上一站所在的半邊找到下一站或目標所在的半邊），往前找第一個要轉彎的路口（最多 300 公尺）。
// 下一站就在轉彎前的話，先到站，不提示轉彎。回傳 { side: 'L' | 'R', dist, node, exitNo（圓環第幾出口） } 或 null
const at = {};
function navInfo(target, fromLeg) {
  const hs = busRoute.halves;
  if (!hs.length || !target) return null;
  if (!locate(bg.x, bg.z, Math.atan2(bg.fx, bg.fz), at)) return null;
  let k = -1;
  for (let j = Math.max(0, fromLeg); j <= target.leg; j++) if (hs[j] === at.half) { k = j; break; }
  if (k < 0) return null;
  let dist = hs[k].sOut - at.s;
  for (let j = k; j < target.leg && dist < 300; j++) {
    const turn = turnOf(hs[j], hs[j + 1]), n = hs[j].to;
    if (n.rb) return { side: 'R', dist: Math.max(0, dist), node: n, exitNo: rbExitNo(hs[j], hs[j + 1]) };
    if (turn !== 'S') return { side: turn, dist: Math.max(0, dist), node: n };
    dist += hs[j + 1].len;
  }
  return null;
}

// 在圓環裡：路線在這個圓環要走第幾個出口、下一個經過的是第幾個（2026-12-08 使用者：圓環裡也要寫第幾個出口，前一個出口與要出去的出口用括號提醒，
// 因為要從內圈切到外圈）。出口依逆時針（路臂 th 由大到小）從進口數起；公車繞到哪用它對圓心的角度算。回傳 { exitNo, next } 或 null
function ringInfo(target, fromLeg) {
  const hs = busRoute.halves;
  if (!hs.length || !target) return null;
  for (let j = Math.max(0, fromLeg); j < target.leg; j++) {
    const n = hs[j].to;
    if (!n.rb || Math.hypot(bg.x - n.x, bg.z - n.z) > RB.outer + 1) continue;
    const exitNo = rbExitNo(hs[j], hs[j + 1]);
    if (!exitNo) return null;
    const m = n.arms.length, k0 = hs[j].armIn.k, th0 = hs[j].armIn.th, TAU = Math.PI * 2;
    const prog = (th) => ((th0 - th) % TAU + TAU) % TAU;   // 從進口往行進方向轉了多少
    const p = prog(Math.atan2(bg.z - n.z, bg.x - n.x));
    let next = exitNo;
    for (let e = 1; e <= exitNo; e++) if (prog(n.arms[(k0 - e + m) % m].th) > p + 0.12) { next = e; break; }   // 還沒經過的第一個出口（過了出口中心線約 0.12 rad 才算經過）
    return { exitNo, next };
  }
  return null;
}

// 回總站走西向車道，在黃網線左轉進站。
const nearDepot = () => Math.abs(bg.z - DEPOT.roadZ) < 16 && Math.abs(bg.x - DEPOT.xc) < 24;

export function updateHud() {
  const sc = app.school ? schoolInfo() : null;
  const onDepotGround = !sc && DEPOT.contains(bus.x, bus.z);
  const inDepot = game.final && onDepotGround;
  const s = sc ? null : stops[game.next], kmh = Math.round(Math.abs(bus.v) * 3.6);
  // 要去的地方：下一站，或駕訓班的下一個項目（tx, tz：相對於公車的位置；fx, fz：公車的朝向）
  let tx, tz, fx = bg.fx, fz = bg.fz;
  if (sc) {
    fx = Math.sin(bus.h); fz = Math.cos(bus.h);
    tx = sc.target[0] - (bus.x - OX + fx * dims.mid); tz = sc.target[1] - (bus.z - OZ + fz * dims.mid);
    setScore(Math.max(0, school.score) + ' 分');
    text('stopNo', `第 ${sc.n}/${sc.total} 項`);   // 上面寫第幾項／全部項目，下面只寫項目名稱（使用者：字才不會被切掉）
    text('stopName', sc.name);
    const t = Math.floor(school.time);
    text('stopTimer', '用時 ' + Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0'));
    cls('stopTimer', 'late', false);
  } else if (game.final) {   // 最後一站下完客：回總站倒車入庫
    tx = DEPOT.cx - bg.x; tz = DEPOT.cz - bg.z;
    setScore(game.score + ' 分');
    text('stopNo', '終點');
    text('stopName', '總站');
    text('stopTimer', inDepot ? '倒車入庫' : '開回總站');   // 還沒開到總站前不提倒車入庫（使用者）
    cls('stopTimer', 'late', false);
  } else {
    tx = s.x - bg.x; tz = s.z - bg.z;
    setScore(game.score + ' 分');
    text('stopNo', `第 ${game.next + 1}/${stops.length} 站`);   // 上面寫第幾站／全部站數，下面只寫站名（跟駕訓班一樣，站名才不會被切掉）
    text('stopName', s.name);
    const t = Math.ceil(Math.abs(game.timeLeft)), late = game.timeLeft < 0;
    const summary = game.service?.summary;
    text('stopTimer', summary || (late ? '誤點 ' : '剩餘 ') + Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0'));   // 還來得及是「剩餘」，超過了是「誤點」
    cls('stopTimer', 'late', late && !summary);
  }
  cls('stopTimer', 'earned', !!game.service?.summary);
  text('kmh', kmh);
  cls('kmh', 'over', kmh > LIMIT_KMH);
  style('speedNeedle', 'transform', `rotate(${Math.round(clamp(Math.abs(bus.v) * 3.6 / SPEED_MAX, 0, 1) * 180 - 90)}deg)`);
  cls('speedNeedle', 'red', kmh > LIMIT_KMH);
  text('gearTxt', eng.gear);
  cls('gearBox', 'off', !eng.on);
  const num = +eng.gear, coupled = eng.clutch < 0.25 && num;
  text('shiftTip', !app.school || !coupled ? '' : eng.rpm > SHIFT_UP && num < 6 ? '▲' : eng.rpm < SHIFT_DOWN && num > 1 ? '▼' : '');
  style('tachNeedle', 'transform', `rotate(${Math.round(clamp(eng.rpm / TACH_MAX, 0, 1) * 180 - 90)}deg)`);
  cls('tachNeedle', 'red', eng.rpm > 2400);
  text('rpmTxt', Math.round(eng.rpm / 10) * 10);
  style('clutchFill', 'height', Math.round(eng.clutch * 100) + '%');
  style('gasFill', 'height', Math.round(input.gas * 100) + '%');
  style('brakeFill', 'height', Math.round(input.brake * 100) + '%');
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
  cls('wiperBtn', 'on', bus.wiper);
  cls('wStop', 'on', game.bell);

  // 目標名稱旁的三角形固定朝上，不再隨車頭方向轉（使用者：已經有轉彎提示了，不需要）

  const hs = busRoute.halves, endTarget = hs.length ? { leg: hs.length - 1, s: hs.at(-1).len - DEPOT.xc } : null;
  const navFrom = game.final ? (stops.length ? stops.at(-1).leg : 0) : game.next === 0 ? 0 : stops[game.next - 1]?.leg ?? 0, navTo = game.final ? endTarget : s;
  const mapTick = frameNo++ % 4 === 0;
  if (sc || onDepotGround) cachedNav = cachedRing = null;
  else if (mapTick) { cachedNav = navInfo(navTo, navFrom); cachedRing = ringInfo(navTo, navFrom); }
  const nav = cachedNav, ring = cachedRing;
  // 從總站出發到第一站之前的提示：還在總站裡要「出庫後右轉」，上了路就「直行過路口」（第一站在路口 (1,1) 之後；之後的轉彎照原本的提示）
  let depText = '';
  if (!sc && !game.final && game.next === 0 && game.served === 0 && hs.length) {
    const toNode = hs[0].to.x - bg.x;
    if (bg.z > DEPOT.z0 + 1 && bg.z < DEPOT.z0 + DEPOT.D + 2 && Math.abs(bg.x - DEPOT.xc) < DEPOT.hw + 2) depText = '出庫後右轉';
    else if (!nav && toNode > 12 && Math.abs(bg.z - DEPOT.roadZ) < 30) depText = '直行' + Math.round(toNode / 10) * 10 + '公尺過路口';   // 直行的距離是要開的長度，維持「直行X公尺」（使用者）；轉彎才是「X公尺後左轉」
  }
  if (!sc && game.final) {
    const r10 = (v) => Math.max(10, Math.round(v / 10) * 10);
    if (!inDepot && Math.abs(bg.z - DEPOT.roadZ) < 24 && bg.x > DEPOT.xc - 10 && bg.x < hs.at(-1).from.x + 20 && bg.fx < -0.5) {
      const d = bg.x - DEPOT.xc;
      depText = d > 14 ? r10(d) + '公尺後總站在左邊' : '從黃網線左轉進總站';
    }
  }
  if (ring && (!nav || nav.dist < 10)) depText = `第 ${ring.exitNo} 個出口出去` + (ring.next === ring.exitNo ? '（下個出口）' : ring.next === ring.exitNo - 1 ? '（下下個出口）' : '');
  const showTurn = !!depText || (!!nav && nav.dist < 100 && Math.round(nav.dist / 10) > 0);   // 剩 100 公尺才提示轉彎
  if (el('turn').hidden === showTurn) el('turn').hidden = !showTurn;
  if (showTurn) text('turn', depText || Math.round(nav.dist / 10) * 10 + '公尺後' + (nav.exitNo ? `進圓環，第 ${nav.exitNo} 個出口出去` : nav.side === 'L' ? '左轉' : '右轉'));
  let hint = '';
  const sv = game.service, still = Math.abs(bus.v) < 0.2;
  const parkedFinal = !sc && game.final && (() => { const c = busCenter(), p = DEPOT.pose(c.x, c.z, bus.h); return Math.abs(bus.v) < 0.15 && Math.abs(p.dx) < 1.0 && Math.abs(p.dz) < 1.5 && Math.abs(p.dh) < 0.18; })();   // 回總站停好了：接著要換 N 檔、拉手煞車、熄火才算結束
  if (parkedFinal) hint = eng.gear !== 'N' ? '請完成停車程序' : !bus.hand ? '拉手煞車' : eng.on ? '按發動鈕熄火' : '完成';   // 順序：空檔、手煞車、熄火（2026-12-03 使用者：跟駕訓班一樣）
  else if (eng.crank > 0) hint = sc ? '按住「發動」，離合器不要放' : '按住「發動」到引擎點著';
  else if (!eng.on) hint = !sc || eng.clutch >= CLUTCH_BITE ? '按住「發動」到引擎點著' : '踩離合器到底，按住「發動」';
  else if (bus.doors) hint = sv && !sv.done ? '乘客上下車中…' : '按「車門」關門';
  else if (sc) hint = bus.hand && (eng.gear !== 'N' || !still) ? '放開手煞車' : sc.hint;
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
    if (el('lookL').hidden === on) { el('lookL').hidden = !on; el('lookR').hidden = !on; if (!on) app.look = 0; }
  }
  if (mapTick) drawMap(showTurn ? nav : null);   // 小地圖與轉彎導航同步每 4 格更新（15 Hz）
}