// 儀表、提示文字與小地圖
import { N, CELL, WORLD, ROAD_V, ROAD_H, CAP, LIMIT_KMH, fmt, CLUTCH_BITE, SHIFT_UP, SHIFT_DOWN, warp, clamp, $ } from './config.js';
import { stops, ROUTE_NODES, roundRect } from './world.js';
import { bus, bg, eng, game, zone, input, busCenter } from './state.js';
import { dims, DEPOT, angDiff } from './config.js';
import { lampOn } from './signals.js';
import { waitingDepart, signalOn } from './rules.js';
import { app } from './state.js';
import { school, schoolInfo, ROUTE, BOUND, OX, OZ } from './school.js';

// 只有內容變了才去動畫面元素，省下每一格重排版面的時間
const cache = {};
function text(id, v) { if (cache[id] !== v) { cache[id] = v; $(id).textContent = v; } }
function cls(id, name, on) { const k = id + '.' + name; if (cache[k] !== on) { cache[k] = on; $(id).classList.toggle(name, on); } }
function style(id, prop, v) { const k = id + ':' + prop; if (cache[k] !== v) { cache[k] = v; $(id).style[prop] = v; } }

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
const route = [], routeGrid = [];   // 路線的取樣點：小地圖座標、格子座標（兩個陣列一一對應）
const nearest = (x, z) => { let k0 = 0, best = Infinity; routeGrid.forEach(([px, pz], k) => { const d = (px - x) ** 2 + (pz - z) ** 2; if (d < best) { best = d; k0 = k; } }); return k0; };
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
  for (let i = 0; i <= N; i++) {
    g.lineWidth = Math.max(2, ROAD_V[i].half * 2 * K);
    g.beginPath(); line(g, i * CELL, 0, i * CELL, WORLD); g.stroke();
    g.lineWidth = Math.max(2, ROAD_H[i].half * 2 * K);
    g.beginPath(); line(g, 0, i * CELL, WORLD, i * CELL); g.stroke();
  }
  // 路線不畫在底圖上（顏色會隨進度變），只先算好路線上每個取樣點在小地圖的位置
  route.length = 0;
  ROUTE_NODES.forEach(([i, j], n) => {
    const [a, b] = ROUTE_NODES[(n + 1) % ROUTE_NODES.length], m = Math.max(1, Math.round(Math.hypot(a - i, b - j) * 4));
    for (let k = 0; k < m; k++) route.push(P((i + (a - i) * k / m) * CELL, (j + (b - j) * k / m) * CELL));
  });
  route.push(route[0]);
  routeGrid.length = 0;
  ROUTE_NODES.forEach(([i, j], n) => {
    const [a, b] = ROUTE_NODES[(n + 1) % ROUTE_NODES.length], m = Math.max(1, Math.round(Math.hypot(a - i, b - j) * 4));
    for (let k = 0; k < m; k++) routeGrid.push([(i + (a - i) * k / m) * CELL, (j + (b - j) * k / m) * CELL]);
  });
  routeGrid.push(routeGrid[0]);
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
  if (route.length > 1) {
    const here = nearest(bg.x, bg.z), stop = stops[game.next], ns = stop ? nearest(stop.x, stop.z) : here, last = route.length - 1;
    const to = ns >= here ? ns : last;   // 下一站在後面（剛跑完一圈）時，黃色畫到路線尾端
    g.lineWidth = 3.5; g.lineCap = 'round'; g.lineJoin = 'round';
    [[0, here, '#b4bcc8'], [here, to, '#ffd54a'], [to, last, '#2bff9a']].forEach(([k0, k1, color]) => {
      if (k1 <= k0) return;
      g.strokeStyle = color; g.beginPath();
      for (let k = k0; k <= k1; k++) g[k === k0 ? 'moveTo' : 'lineTo'](...route[k]);
      g.stroke();
    });
  }
  // 下一個要轉彎的路口：橘色圓圈
  if (nav) { const [x, z] = P(nav.node[0] * CELL, nav.node[1] * CELL); g.strokeStyle = '#ff9a2e'; g.lineWidth = 3.5; g.beginPath(); g.arc(x, z, 9 + 2 * Math.sin(app.time * 6), 0, 7); g.stroke(); }
  // 站牌：下一站是黃點加白框（大小都一樣）、還沒到的站是亮綠點、已經過的站是暗灰點
  stops.forEach((s, n) => {
    const on = n === game.next, [x, z] = P(s.x, s.z);
    g.fillStyle = on ? '#ffd54a' : n > game.next ? '#2bff9a' : '#b4bcc8';
    g.beginPath(); g.arc(x, z, 6, 0, 7); g.fill();
    g.strokeStyle = on ? '#fff' : '#10141c'; g.lineWidth = on ? 2 : 2; g.stroke();
  });
  {   // 總站：藍色方塊（最後一站下完客後變成黃點加白框，要回去）
    const [x, z] = P(DEPOT.cx, DEPOT.cz);
    g.fillStyle = game.final ? '#ffd54a' : '#7fd4ff'; g.strokeStyle = game.final ? '#fff' : '#10141c'; g.lineWidth = 2;
    g.beginPath(); g.rect(x - 5.5, z - 5.5, 11, 11); g.fill(); g.stroke();
  }
  const c = busCenter(), fx = Math.sin(bus.h), fz = Math.cos(bus.h), x = PAD + (c.x + 20) * K, z = PAD + (c.z + 20) * K;
  g.fillStyle = '#ff4d5e'; g.strokeStyle = '#000'; g.lineWidth = 1.6; g.lineJoin = 'round';   // 公車箭頭：紅色加黑邊（下一站是黃點加白框，黑邊才不會跟它混在一起）；縮小到原本的六成（使用者說太大）
  g.beginPath();
  g.moveTo(x + fx * 6.6, z + fz * 6.6);
  g.lineTo(x - fx * 4.8 - fz * 4.5, z - fz * 4.8 + fx * 4.5);
  g.lineTo(x - fx * 4.8 + fz * 4.5, z - fz * 4.8 - fx * 4.5);
  g.closePath(); g.fill(); g.stroke();
}
// 換關卡後呼叫：重畫小地圖的底圖
export function resetHud() { drawBase(); }

// 轉彎提示：公車在路線的哪一段、這一段盡頭的路口要往哪轉、還有多遠。
// 從上一站所在的路段開始，到下一站所在的路段為止，找出公車現在在哪一段（公車離那一段路線 30 公尺內、還沒開完）；
// 下一站就在這一段前方的話，先到站，不提示轉彎。回傳 { side: 'L' | 'R', dist, node } 或 null
function navInfo(fin) {
  const n = ROUTE_NODES.length, st = fin ? { leg: n - 1 } : stops[game.next];   // fin：最後一站下完客回總站，目標是路線最後一段（開回路口 (1,1)，那一段的提示由下面的 depText 負責）
  if (!n || !st) return null;
  const prev = stops[(game.next + stops.length - 1) % stops.length];
  // 出總站去第一站時，上一站（最後一站）那一路段早就開完了，從第一站所在的路段開始找（不然開過路口後還在最後一路段的範圍內，會提示「右轉 0 公尺」）
  const from = fin ? stops[stops.length - 1].leg : game.next === 0 ? st.leg : prev.leg;
  for (let c = 0, leg = from; c <= (st.leg - from + n) % n; c++, leg = (leg + 1) % n) {
    const a = ROUTE_NODES[leg], b = ROUTE_NODES[(leg + 1) % n], c2 = ROUTE_NODES[(leg + 2) % n];
    const dx = Math.sign(b[0] - a[0]), dz = Math.sign(b[1] - a[1]), len = Math.hypot(b[0] - a[0], b[1] - a[1]) * CELL;
    const rx = bg.x - a[0] * CELL, rz = bg.z - a[1] * CELL, t = rx * dx + rz * dz, off = Math.abs(rx * -dz + rz * dx);
    if (off > 30 || t < -15 || t > len - 6) continue;
    if (fin && leg === st.leg) return null;
    if (!fin && leg === st.leg && (st.x - a[0] * CELL) * dx + (st.z - a[1] * CELL) * dz > t - 5) return null;
    const cross = dx * Math.sign(c2[1] - b[1]) - dz * Math.sign(c2[0] - b[0]);
    return cross ? { side: cross < 0 ? 'L' : 'R', dist: Math.max(0, len - t - 8), node: b } : null;
  }
  return null;
}

// 回總站階段：開到總站前面那條路（往東車道、已經過了 (0,1) 路口）才算到了，這時才提示打雙黃燈與倒車入庫
const nearDepot = () => bg.z > DEPOT.j * CELL - 12 && bg.x > -10 && bg.x < DEPOT.xc + DEPOT.hw + 30;

let frameNo = 0;
export function updateHud() {
  const sc = app.school ? schoolInfo() : null;
  const s = sc ? null : stops[game.next], kmh = Math.round(Math.abs(bus.v) * 3.6);
  cls('stats', 'school', !!sc);
  // 要去的地方：下一站，或駕訓班的下一個項目（tx, tz：相對於公車的位置；fx, fz：公車的朝向）
  let tx, tz, fx = bg.fx, fz = bg.fz;
  if (sc) {
    fx = Math.sin(bus.h); fz = Math.cos(bus.h);
    tx = sc.target[0] - (bus.x - OX + fx * dims.mid); tz = sc.target[1] - (bus.z - OZ + fz * dims.mid);
    text('moneyIco', '📝');
    text('money', Math.max(0, school.score) + ' 分');
    text('stopNo', `第 ${sc.n}/${sc.total} 項`);   // 上面寫第幾項／全部項目，下面只寫項目名稱（使用者：字才不會被切掉）
    text('stopName', sc.name);
    const t = Math.floor(school.time);
    text('stopTimer', '用時 ' + Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0'));
    cls('stopTimer', 'late', false);
  } else if (game.final) {   // 最後一站下完客：回總站倒車入庫
    tx = DEPOT.cx - bg.x; tz = DEPOT.cz - bg.z;
    text('moneyIco', '💰');
    text('money', '$' + fmt(game.money));
    text('pax', `${game.onboard.length}/${CAP}`);
    text('stopNo', '終點');
    text('stopName', '總站');
    text('stopTimer', nearDepot() ? '倒車入庫' : '開回總站');   // 還沒開到總站前不提倒車入庫（使用者）
    cls('stopTimer', 'late', false);
  } else {
    tx = s.x - bg.x; tz = s.z - bg.z;
    text('moneyIco', '💰');
    text('money', '$' + fmt(game.money));
    text('pax', `${game.onboard.length}/${CAP}`);
    text('stopNo', `第 ${game.next + 1}/${stops.length} 站`);   // 上面寫第幾站／全部站數，下面只寫站名（跟駕訓班一樣，站名才不會被切掉）
    text('stopName', s.name);
    const t = Math.ceil(Math.abs(game.timeLeft)), late = game.timeLeft < 0;
    text('stopTimer', (late ? '誤點 ' : '剩餘 ') + Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0'));   // 還來得及是「剩餘」，超過了是「誤點」
    cls('stopTimer', 'late', late);
  }
  text('kmh', kmh);
  cls('kmh', 'over', kmh > LIMIT_KMH);
  style('speedNeedle', 'transform', `rotate(${Math.round(clamp(Math.abs(bus.v) * 3.6 / SPEED_MAX, 0, 1) * 180 - 90)}deg)`);
  cls('speedNeedle', 'red', kmh > LIMIT_KMH);
  text('gearTxt', eng.gear);
  cls('gearBox', 'off', !eng.on);
  const num = +eng.gear, coupled = eng.clutch < 0.25 && num;
  text('shiftTip', !coupled ? '' : eng.rpm > SHIFT_UP && num < 6 ? '▲' : eng.rpm < SHIFT_DOWN && num > 1 ? '▼' : '');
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

  const nav = sc ? null : navInfo(game.final);
  // 從總站出發到第一站之前的提示：還在總站裡要「出庫後右轉」，上了路就「直行過路口」（第一站在路口 (1,1) 之後；之後的轉彎照原本的提示）
  let depText = '';
  if (!sc && !game.final && game.next === 0 && game.served === 0 && ROUTE_NODES.length) {
    const [ni, nj] = ROUTE_NODES[0], toNode = ni * CELL - bg.x;
    if (bg.z > DEPOT.z0 + 1 && bg.z < DEPOT.z0 + DEPOT.D + 2 && Math.abs(bg.x - DEPOT.xc) < DEPOT.hw + 2) depText = '出庫後右轉';
    else if (toNode > 12 && Math.abs(bg.z - nj * CELL) < 30) depText = '直行' + Math.round(toNode / 10) * 10 + '公尺過路口';   // 直行的距離是要開的長度，維持「直行X公尺」（使用者）；轉彎才是「X公尺後左轉」
  }
  // 最後一站之後回總站（總站在街廓 (0,1) 北邊、馬路南側，只有往東那一側的車道開得進去，進去是右轉，不用橫越對向車道與雙黃線）：
  // 最後一站在路口 (1,1) 與 (1,2) 之間往北開 → 直行過 (1,1)、在 (1,0) 左轉往西、(0,0) 左轉往南、(0,1) 左轉往東（開在往東車道）→ 右轉進總站，進去後倒車入庫
  if (!sc && game.final) {
    const nz = DEPOT.j * CELL, left = DEPOT.xc - DEPOT.hw, r10 = (v) => Math.round(v / 10) * 10;
    if (bg.z > DEPOT.z0 + 1 && bg.z < DEPOT.z0 + DEPOT.D + 2 && Math.abs(bg.x - DEPOT.xc) < DEPOT.hw + 2) depText = '倒車入庫車尾對準中間那格';
    else if (Math.abs(bg.x - CELL) < 30 && bg.z > 12 && bg.z < 175) depText = r10(bg.z) + '公尺後左轉';                      // 沿路口 (1,*) 那條路往北，到 (1,0) 左轉
    else if (Math.abs(bg.z) < 30 && bg.x > 12 && bg.x < CELL + 15) depText = r10(bg.x) + '公尺後左轉';                     // 沿第 0 排往西，到 (0,0) 左轉
    else if (Math.abs(bg.x) < 30 && bg.z > -15 && bg.z < nz - 8) depText = r10(nz - bg.z) + '公尺後左轉';                   // 沿第 0 條路往南，到 (0,1) 左轉
    else if (Math.abs(bg.z - nz) < 30 && bg.x < DEPOT.xc + DEPOT.hw + 30) { const d = left - bg.x; depText = d > 10 ? r10(d) + '公尺後總站在右邊' : '右轉進總站'; }   // 往東開，總站在右邊：先右轉切進去、左轉、再倒車入庫，不佔馬路車道（使用者）
  }
  const showTurn = !!depText || (!!nav && nav.dist < 100 && Math.round(nav.dist / 10) > 0);   // 剩 100 公尺才提示轉彎
  if ($('turn').hidden === showTurn) $('turn').hidden = !showTurn;
  if (showTurn) text('turn', depText || Math.round(nav.dist / 10) * 10 + '公尺後' + (nav.side === 'L' ? '左轉' : '右轉'));
  let hint = '';
  const sv = game.service, still = Math.abs(bus.v) < 0.2;
  const parkedFinal = !sc && game.final && (() => { const c = busCenter(), p = DEPOT.pose(c.x, c.z, bus.h); return Math.abs(bus.v) < 0.15 && Math.abs(p.dx) < 1.0 && Math.abs(p.dz) < 1.5 && Math.abs(p.dh) < 0.18; })();   // 回總站停好了：接著要換 N 檔、拉手煞車、熄火才算結束
  if (parkedFinal) hint = eng.gear !== 'N' ? '停好了，換 N 檔' : !bus.hand ? '拉手煞車' : eng.on ? '按發動鈕熄火' : '完成';   // 順序：空檔、手煞車、熄火（2026-12-03 使用者：跟駕訓班一樣）
  else if (eng.crank > 0) hint = '按住「發動」，離合器不要放';
  else if (!eng.on) hint = eng.clutch >= CLUTCH_BITE ? '按住「發動」到引擎點著' : '踩離合器到底，按住「發動」';
  else if (bus.doors) hint = sv && !sv.done ? '乘客上下車中…' : '按「車門」關門';
  else if (sc) hint = bus.hand && (eng.gear !== 'N' || !still) ? '放開手煞車（P）' : sc.hint;
  else if (game.final) hint = !nearDepot() ? '' : !(bg.z > DEPOT.z0 + 1 && bg.z < DEPOT.z0 + DEPOT.D + 2 && Math.abs(bg.x - DEPOT.xc) < DEPOT.hw + 2) ? (bus.signal === 'R' ? '右轉進總站' : '打右燈，右轉進總站') : !bus.hazard ? '打雙黃燈，左轉後倒車入庫' : '左轉後倒車入庫到中間那格';   // 進總站前打右燈右轉；進去之後、要倒車前才打雙黃燈提醒別的車（使用者：打雙黃燈就沒有打右燈的意義了）
  else if (waitingDepart() && !signalOn('L')) hint = '出站先打左燈';
  else if (zone.inZone) hint = still ? '按「車門」開門' : '請停在停靠區內';
  else if (zone.dist < 45 && zone.along < 0 && !still && !signalOn('R')) hint = '進站先打右燈';
  else if (zone.dist < 12 && still) hint = '對準黃色停靠區';
  else if (bus.hand && (eng.gear !== 'N' || !still)) hint = '放開手煞車（P）';
  else if (still && game.served === 0 && game.onboard.length === 0) {
    hint = eng.gear === 'N' ? '踩離合器，拖排檔桿進 1 檔' : eng.clutch > 0.3 ? '慢放離合器，補油門' : '';
  }
  text('hint', hint);
  {   // 轉頭鈕只有駕駛座視角有用，車外視角直接隱藏（並回正）
    const on = app.camMode === 0;
    if ($('lookL').hidden === on) { $('lookL').hidden = !on; $('lookR').hidden = !on; if (!on) app.look = 0; }
  }
  if (frameNo++ % 4 === 0) drawMap(showTurn ? nav : null);   // 小地圖不用每一格都重畫
}