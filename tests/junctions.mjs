// Node：node tests/junctions.mjs。全城路口檢查（使用遊戲本身的路網 js/roadnet.js），找出跟真實道路不一樣的地方：
// 1. 路段太短：兩端路口（路口範圍、斑馬線、停止線）加起來佔掉整段，兩個路口擠在一起
// 2. 停止線跑進上一個路口
// 3. 斑馬線、停止線、機車停等區、待轉區、分隔島互相重疊（不同路口之間也查）
// 4. 街廓路緣自我相交（街角凸瘤、細刺）
// 5. 待轉區壓到路緣
// 6. 標線（js/markings.js，跟畫面同一份線段）：孤立的短線段（中線、邊線、分隔島黃線短於 3 m）、標線跑到分隔島或人行道上、
//    沿著路緣的白色邊線斷掉（號誌路口停止線到路口裡面、斑馬線那段本來就不畫，不算）
// 7. 指向線：要用實心三角形（條帶疊出來的箭頭邊緣鋸齒、彎的地方有縫），每個箭頭的三角形要連成一塊、不能有縫，三角形不能是退化的
// 8. 路口導引線（保護左轉路口的左轉虛線）：不能壓到斑馬線、停止線、機車停等區、待轉區、分隔島，雙黃線、窄分隔島路口的星形導引線不能互相交叉
// 9. 禁行機車字樣：在路面上，不能壓到車道線、斑馬線、停止線、停等區、待轉區、分隔島、指向線
// 6c3. 路緣標線（白、紅、黃）換顏色的地方要接起來
// 6d. 停止線（含機車停等區框線、讓路線）含線寬的四個角不能在人行道、分隔島上，也不能伸進對向車道
// 6f. 疊在一起的標線要在不同深度層（不然會閃），world.js、school.js 的標線材質都要用 markOffset
// 6g. 停止線、車道線跟路緣標線、中線、分隔島旁黃線貼著、不重疊
// 6h. 橫跨道路的標線（停止線、斑馬線、停等區、待轉區、停靠區、總站黃網線）在畫面上跟道路垂直
import assert from 'node:assert/strict';
import { XWALK, MOTO_BOX, EDGE, STOP_LINE, BAY_L, DEPOT, warp, unwarp } from '../js/config.js';
import { EDGES, HALVES, BLOCKS, ISLANDS, NODES, curbLat, crosswalkReach, convexOverlap, offRoad, leftGuide, leftWaitEdge, guideSide, mainApproach, signalFace, protectedLeft, phaseState, arrowOn, arrowYellow, clearanceWindow, turnBoxConflicts, turnBoxCorners, laneAllows, solidLen, turnOf } from '../js/roadnet.js';
import { buildMarkings, stopLayout, TURN_BOX_LINE, MARK_LAYER, markOffset, bayLat, bayShift, depotShift } from '../js/markings.js';
import { readFileSync } from 'node:fs';
// 關卡模組載入時會建立選單；這裡只要站的位置（公車站前後的紅線）
const element = () => ({ dataset: {}, append() {}, addEventListener() {} });
globalThis.document = { getElementById: element, createElement: element };
const { LEVELS } = await import('../js/levels.js');

const nm = (n) => `(${n.x.toFixed(0)},${n.z.toFixed(0)})`;
const issues = [];
// #21：各進口的燈訊要能指示真正的出路，海濱末端與斜交路口分別驗證。
{
  const signaled = HALVES.filter((h) => h.to.signal);
  const tees = signaled.filter((h) => h.to.arms.length === 3 && !h.armIn.opp);
  assert.ok(tees.length > 0);
  for (const h of tees) assert.deepEqual(signalFace(h), { slots: ['r', 'y', 'L', 'R'], farVertical: true });
  const angled = signaled.filter((h) => h.to.kind === 'ext' && h.edge.code === 'H3' || h.to.kind === 'ext' && h.edge.code === 'R1');
  assert.equal(angled.length, 2);
  for (const h of angled) {
    assert.equal(turnOf(h, h.armIn.opp.out), 'S');
    assert.deepEqual(signalFace(h), { slots: ['r', 'y', 'g'], farVertical: false });
  }
  for (const h of signaled.filter((h) => h.type.island)) assert.ok([4, 5].includes(signalFace(h).slots.length));
  // 直行與左轉箭頭都用黃燈清尾，黃燈結束就輪到另一組。
  assert.equal(clearanceWindow('p', 0, 20.5), 0.5);
  assert.equal(clearanceWindow('p', 0, 21), 0);
  assert.equal(clearanceWindow('p', 0, 30.5, true), 3.5);
  assert.equal(clearanceWindow('p', 0, 34, true), 0);
  assert.equal(clearanceWindow('p0', 1, 34), 22);
  assert.equal(clearanceWindow('t', 2, 44), 1);
  assert.equal(clearanceWindow('n0', 1, 18), 0);
  for (const h of signaled.filter((h) => signalFace(h).slots.length === 5)) {
    assert.ok(protectedLeft(h));
    const { cls } = h.to, g = h.armIn.group;
    let sawGreen = false, sawArrow = false, yellow = 0;
    for (let t = 0; t < 136; t += 0.25) {
      const light = phaseState(cls, g, t), arrow = arrowOn(cls, g, t);
      sawGreen ||= light === 'g';
      sawArrow ||= arrow;
      assert.equal(phaseState(cls, g, t, true) === 'g', arrow);
      const arrowY = arrowYellow(cls, g, t);
      assert.equal(phaseState(cls, g, t, true) === 'y', arrowY);
      yellow += arrowY ? 0.25 : 0;
      if (arrow || arrowY) {
        assert.equal(light, 'r');
        assert.equal(phaseState(cls, 1 - g, t), 'r');
        assert.equal(arrowOn(cls, 1 - g, t), false);
      }
    }
    assert.ok(sawGreen && sawArrow);
    assert.equal(yellow % 3, 0);   // 每次箭頭後的黃燈 3 秒，跟直行黃燈一樣長
    assert.ok(yellow >= 3);
  }
  const jianguo = signaled.filter((h) => h.edge.code === 'V5' && h.to.arms.some((a) => a.edge.code === 'R1'));
  assert.equal(jianguo.length, 2);
  for (const h of jianguo) {
    assert.ok(h.exits.some(({half, turn}) => half.edge.code === 'R1' && turn === 'R'));
    assert.ok(laneAllows(h, h.type.n - 1, 'R'));
    assert.deepEqual(signalFace(h).slots, ['r', 'y', 'L', 'S', 'R']);
  }
  for (const h of HALVES.filter((h) => h.type.n === 2 && h.to.arms.some((a) => a.edge.code === 'RV'))) {
    assert.equal(h.leftRule, 'shr');
    assert.equal(solidLen(h), 0);
  }
  for (const { in: h } of NODES.find((n) => n.id === 12).arms) {
    assert.equal(laneAllows(h, 1, 'S'), true);
    assert.equal(laneAllows(h, 1, 'L'), false);
  }
  const waiting = signaled.filter((h) => h.lwait);
  assert.deepEqual(waiting.map((h) => [h.from.id, h.to.id]), [[25, 41]]);
  for (const h of waiting) {
    assert.ok(leftGuide(h)?.drawn);
    const g = leftGuide(h), [[x, z], [x1, z1]] = g.inner;
    assert.deepEqual([x, z], leftWaitEdge(h.lwait, true).at(-1));
    const [cx, cz] = h.lwait.pts.at(-1);
    assert.ok(guideSide(g, { x: cx + (x1 - x) / 2, z: cz + (z1 - z) / 2 }) > 0, '待轉區中心開出應在左轉導引線右側');
  }
}
for (const e of EDGES) {
  const h = e.halves[0], need = h.sIn + (h.len - h.stopS(false)) + (h.from.xwalk ? XWALK + 3 : 0);
  if (need > h.len - 5) issues.push(`路段太短 ${e.code} ${nm(e.a)}→${nm(e.b)} 長 ${h.len.toFixed(0)} m，兩端路口佔 ${need.toFixed(0)} m`);
}
const shapes = [];
// 橫跨道路的標線在畫面上跟道路垂直，平面上是斜的（roadnet.js h.xs）：四個角照各自的橫向位置挪
const quad = (h, s0, s1, l0, l1) => { const m = (s0 + s1) / 2; return [h.P(s0 + h.xs(l0, m), l0), h.P(s0 + h.xs(l1, m), l1), h.P(s1 + h.xs(l1, m), l1), h.P(s1 + h.xs(l0, m), l0)].map((p) => [p.x, p.z]); };
for (const h of HALVES) {
  const n = h.to;
  if (n.rb) continue;
  const at = `${h.edge.code}→${nm(n)}`;
  if (n.signal) {
    const sc = h.sOut - XWALK - 1.5, { rR, rL } = crosswalkReach(h, sc, true);
    shapes.push({ k: '斑馬線', h, at, q: quad(h, sc - 1.5, sc + 1.5, -rL, rR) });
    if (h.box) shapes.push({ k: '機車停等區', h, at, q: quad(h, h.stopS(true) - MOTO_BOX, h.stopS(true), h.type.median + 0.3, h.type.half - 0.6) });
  }
  const st = h.stopS(false);
  shapes.push({ k: '停止線', h, at, q: quad(h, st - 0.2, st + 0.2, h.type.median + 0.2, h.type.half - 0.6) });
  if (st < h.sIn + 2) issues.push(`停止線跑進上一個路口 ${at}`);
  if (h.turnBox) {
    const q = turnBoxCorners(h.turnBox);
    if (turnBoxConflicts(h, h.turnBox)) issues.push(`待轉區和同相位車流軌跡重疊 ${at}`);
    shapes.push({ k: '待轉區', h, at, q });
    if (q.some(([x, z]) => offRoad(x, z) > -0.2)) issues.push(`待轉區壓到路緣 ${at}`);
  }
}
// 分隔島切成每 4 m 一塊凸四邊形
for (const isl of ISLANDS) for (let s = isl.s0; s < isl.s1 - 0.01; s += 4) {
  const s1 = Math.min(isl.s1, s + 4), e = isl.edge, P = (t, lat) => { const p = e.line.at(t, lat); return [p.x, p.z]; };
  shapes.push({ k: '分隔島', h: e.halves[0], at: `${e.code} s=${s.toFixed(0)}`, q: [P(s, isl.right(s)), P(s1, isl.right(s1)), P(s1, -isl.left(s1)), P(s, -isl.left(s))] });
}
const box = (q) => q.reduce((b, [x, z]) => [Math.min(b[0], x), Math.min(b[1], z), Math.max(b[2], x), Math.max(b[3], z)], [Infinity, Infinity, -Infinity, -Infinity]);
for (const s of shapes) s.b = box(s.q);
const seen = new Set();
for (let i = 0; i < shapes.length; i++) for (let j = i + 1; j < shapes.length; j++) {
  const a = shapes[i], b = shapes[j];
  if (a.b[2] < b.b[0] || b.b[2] < a.b[0] || a.b[3] < b.b[1] || b.b[3] < a.b[1]) continue;
  if (a.k === '分隔島' && b.k === '分隔島') continue;
  if (a.h === b.h && (a.k === '機車停等區' || b.k === '機車停等區')) continue;   // 同一半邊的停等區本來就貼著停止線
  if (!convexOverlap(a.q, b.q)) continue;
  const key = [a.k, a.at, b.k, b.at].join();
  if (!seen.has(key)) { seen.add(key); issues.push(`重疊 ${a.k}[${a.at}] × ${b.k}[${b.at}]`); }
}
const cross = (a, b, c, d) => { const o = (p, q, r) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])); return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0; };
BLOCKS.forEach((b, k) => {
  const p = b.pts;
  for (let i = 0; i < p.length; i++) for (let j = i + 2; j < p.length; j++) {
    if (i === 0 && j === p.length - 1) continue;
    if (cross(p[i], p[(i + 1) % p.length], p[j], p[(j + 1) % p.length])) { issues.push(`街廓 ${k} 路緣自我相交 (${p[i][0].toFixed(0)},${p[i][1].toFixed(0)})`); return; }
  }
});
// ── 標線 ──
const STOPS = stopLayout(LEVELS).phys, M = buildMarkings(STOPS), segs = [...M.white.map((q) => ({ ...q, c: '白' })), ...M.yellow.map((q) => ({ ...q, c: '黃' })), ...M.red.map((q) => ({ ...q, c: '紅' }))];
const pt = (x, z) => `(${x.toFixed(0)},${z.toFixed(0)})`;
// 6d2、6f、6g 照畫面上的形狀查（world.js 的 seg：每段切成 8 m 以內、兩端 warp 後畫成長方形）：橫跨道路的線在畫面上跟道路垂直，平面上是斜的，平面的長方形不準
const wsegs = segs.flatMap((q) => { const n = Math.max(1, Math.ceil(Math.hypot(q.bx - q.ax, q.bz - q.az) / 8)), o = []; for (let k = 0; k < n; k++) { const a = warp(q.ax + (q.bx - q.ax) * k / n, q.az + (q.bz - q.az) * k / n), b = warp(q.ax + (q.bx - q.ax) * (k + 1) / n, q.az + (q.bz - q.az) * (k + 1) / n); o.push({ ax: a.x, az: a.z, bx: b.x, bz: b.z, wid: q.wid, tag: q.tag, c: q.c, src: q }); } return o; });
// 6a. 孤立短線段：同顏色同種類、端點相接（0.15 m 內）的連成一條，總長不到 3 m 就是殘段
{
  const SOLID = new Set(['center', 'islandEdge', 'edge', 'corner', 'islandLoop', 'ring']), groups = new Map();
  const family = { edge: '邊線', corner: '邊線', ring: '邊線', center: '黃線', islandEdge: '黃線', islandLoop: '黃線' };   // 相接的不同種類（邊線接街角圓弧）算同一條
  for (const q of segs) if (SOLID.has(q.tag)) { const k = q.c + family[q.tag]; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(q); }
  for (const list of groups.values()) {
    const parent = list.map((_, i) => i), find = (i) => parent[i] === i ? i : (parent[i] = find(parent[i]));
    const grid = new Map(), key = (x, z) => `${Math.round(x / 0.5)},${Math.round(z / 0.5)}`;
    list.forEach((q, i) => { for (const [x, z] of [[q.ax, q.az], [q.bx, q.bz]]) { const gx = Math.round(x / 0.5), gz = Math.round(z / 0.5); for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) { const k = `${gx + dx},${gz + dz}`; for (const j of grid.get(k) ?? []) { const o = list[j]; if ([[o.ax, o.az], [o.bx, o.bz]].some(([u, v]) => Math.hypot(u - x, v - z) < 0.15)) parent[find(i)] = find(j); } } } const k = key(q.ax, q.az), k2 = key(q.bx, q.bz); for (const kk of [k, k2]) { if (!grid.has(kk)) grid.set(kk, []); grid.get(kk).push(i); } });
    const len = new Map();
    list.forEach((q, i) => { const r = find(i); len.set(r, (len.get(r) ?? 0) + Math.hypot(q.bx - q.ax, q.bz - q.az)); });
    for (const [r, L] of len) if (L < 3) { const q = list[r]; issues.push(`標線殘段 ${q.c}${q.tag} 長 ${L.toFixed(1)} m 在 ${pt(q.ax, q.az)}`); }
  }
}
// 6b. 標線跑到分隔島或人行道上（線段上每 1 m 取一點）
{
  const seen = new Set();
  for (const q of segs) {
    const L = Math.hypot(q.bx - q.ax, q.bz - q.az), n = Math.max(1, Math.ceil(L));
    for (let k = 0; k <= n; k++) { const x = q.ax + (q.bx - q.ax) * k / n, z = q.az + (q.bz - q.az) * k / n; if (offRoad(x, z) > 0.1) { const key = q.tag + pt(x, z); if (!seen.has(key)) { seen.add(key); issues.push(`標線在路面外 ${q.c}${q.tag} ${pt(x, z)}`); } break; } }
  }
}
// 7. 指向線
{
  if (segs.some((q) => q.tag === 'arrow')) issues.push('指向線用條帶疊成（邊緣鋸齒、彎處有縫），要改用實心三角形');
  const groups = new Map();
  for (const f of M.fills.filter((f) => f.tag === 'arrow')) { const k = f.h.id + ':' + f.lane; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(f); }
  // 有左轉專用道的三線道：中間車道只准直行，實際箭頭不能伸出直行箭頭的寬度。
  for (const h of HALVES) {
    if (h.type.n !== 3 || h.leftRule === 'shr' || !h.exits.some(e => e.turn === 'S')) continue;
    const left = h.ext ? -1 : 0, arrow = groups.get(h.id + ':1'), q = {};
    if (!laneAllows(h, left, 'L') || laneAllows(h, left, 'S') || laneAllows(h, 1, 'L') || !laneAllows(h, 1, 'S') || laneAllows(h, 1, 'R'))
      issues.push(`進口 ${h.id} 左轉專用道旁的中間車道應限直行`);
    if (!arrow || arrow.some(f => f.pts.some(([x, z]) => {
      h.project(x, z, -1, q);
      return Math.abs(q.lat - h.type.lanes[1]) > 0.65;
    }))) issues.push(`進口 ${h.id} 中間車道應畫直行箭頭`);
  }
  for (const list of groups.values()) {
    for (const f of list) { const [a, b, c] = f.pts, area = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2; if (area < 1e-4) issues.push(`指向線有退化三角形 ${pt(...a)}`); }
    const parent = list.map((_, i) => i), find = (i) => parent[i] === i ? i : (parent[i] = find(parent[i]));
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) if (convexOverlap(list[i].pts, list[j].pts, 0.01)) parent[find(i)] = find(j);
    const roots = new Set(list.map((_, i) => find(i)));
    if (roots.size > 1) issues.push(`指向線斷成 ${roots.size} 塊 ${list[0].h.edge.code}→(${list[0].h.to.x.toFixed(0)},${list[0].h.to.z.toFixed(0)}) 車道 ${list[0].lane}`);
  }
}
// 機車待轉框：每區一個封閉環，八個角點、兩圈邊界，白漆面積等於四邊框線。
{
  const boxes = new Map();
  for (const fill of M.fills.filter((f) => f.tag === 'turnBox')) {
    if (!boxes.has(fill.h)) boxes.set(fill.h, []);
    boxes.get(fill.h).push(fill.pts);
  }
  for (const h of HALVES.filter((h) => h.turnBox)) {
    const triangles = boxes.get(h) ?? [], edges = new Map(), vertices = new Set();
    let area = 0;
    for (const tri of triangles) {
      const keys = tri.map((p) => p.join(','));
      keys.forEach((key) => vertices.add(key));
      for (let i = 0; i < 3; i++) {
        const edge = [keys[i], keys[(i + 1) % 3]].sort().join('|');
        edges.set(edge, (edges.get(edge) ?? 0) + 1);
      }
      const [a, b, c] = tri.map(([x, z]) => warp(x, z));
      area += Math.abs((b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x)) / 2;
    }
    const { hl, hw } = h.turnBox, w = TURN_BOX_LINE;
    const expected = 4 * (hl * hw - (hl - w) * (hw - w));
    const counts = [...edges.values()];
    if (triangles.length !== 8 || vertices.size !== 8 || counts.length !== 16 || counts.filter((n) => n === 1).length !== 8 || counts.some((n) => n > 2) || Math.abs(area - expected) > 1e-6) {
      issues.push(`待轉區框線未完整接合 ${h.edge.code} ${nm(h.to)}`);
    }
    if (triangles.some((tri) => tri.some(([x, z]) => offRoad(x, z) > 0.1))) issues.push(`待轉區框線凸出路面 ${h.edge.code} ${nm(h.to)}`);
  }
}
// 8. 路口導引線（左轉虛線）：不能壓到斑馬線、停止線、機車停等區、待轉區、分隔島
{
  const hit = new Set();
  let n = 0;
  for (const q of segs) {
    if (q.tag !== 'guide') continue;
    n++;
    const dx = q.bx - q.ax, dz = q.bz - q.az, L = Math.hypot(dx, dz) || 1, w = q.wid / 2, nx = -dz / L * w, nz = dx / L * w;
    const g = [[q.ax + nx, q.az + nz], [q.bx + nx, q.bz + nz], [q.bx - nx, q.bz - nz], [q.ax - nx, q.az - nz]], b = box(g);
    for (const s of shapes) {
      if (s.b[2] < b[0] || b[2] < s.b[0] || s.b[3] < b[1] || b[3] < s.b[1] || !convexOverlap(g, s.q, 0)) continue;
      const key = s.k + s.at;
      if (!hit.has(key)) { hit.add(key); issues.push(`導引線壓到${s.k}[${s.at}] 在 ${pt(q.ax, q.az)}`); }
    }
  }
  if (!n) issues.push('保護左轉路口沒有畫導引線');
  // 星形導引線（雙黃線、窄分隔島路口）同一路口各條不能互相交叉
  for (const nd of NODES) {
    const gs = HALVES.filter((h) => h.to === nd).map(leftGuide).filter((g) => g?.drawn && g.star);   // 寬分隔島路口的交叉式本來就會交叉
    for (let i = 0; i < gs.length; i++) for (let j = i + 1; j < gs.length; j++) {
      const a = gs[i].inner, b = gs[j].inner;
      if (a.some((_, p) => p + 1 < a.length && b.some((_, q) => q + 1 < b.length && cross(a[p], a[p + 1], b[q], b[q + 1])))) issues.push(`導引線互相交叉 ${nm(nd)}`);
    }
  }
}
// 9. 禁行機車字樣：要在路面上、在自己的車道裡，不能壓到斑馬線、停止線、停等區、待轉區、分隔島、指向線
{
  let n = 0;
  for (const w of M.words) {
    n++;
    const h = w.half, at = `禁行機車 ${h.edge.code} 車道${w.lane} 在 ${pt(w.x, w.z)}`;
    const tx = Math.sin(w.h), tz = Math.cos(w.h), rx = tz, rz = -tx, q = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => [w.x + tx * a * w.len / 2 + rx * b * w.wid / 2, w.z + tz * a * w.len / 2 + rz * b * w.wid / 2]), b = box(q);
    if (q.some(([x, z]) => offRoad(x, z) > -0.3)) issues.push(`${at} 碰到路緣`);
    for (const s of shapes) if (!(s.b[2] < b[0] || b[2] < s.b[0] || s.b[3] < b[1] || b[3] < s.b[1]) && convexOverlap(q, s.q, 0.3)) issues.push(`${at} 壓到${s.k}[${s.at}]`);
    for (const fl of M.fills) if (convexOverlap(q, fl.pts, 0.5)) { issues.push(`${at} 壓到${fl.tag === 'turnBox' ? '待轉區框線' : '指向線'}`); break; }
    for (const sg of segs) {
      if (sg.tag !== 'lane' && sg.tag !== 'center' && sg.tag !== 'islandEdge') continue;
      const dx = sg.bx - sg.ax, dz = sg.bz - sg.az, L = Math.hypot(dx, dz) || 1, hw = sg.wid / 2, nx = -dz / L * hw, nz = dx / L * hw;
      if (convexOverlap(q, [[sg.ax + nx, sg.az + nz], [sg.bx + nx, sg.bz + nz], [sg.bx - nx, sg.bz - nz], [sg.ax - nx, sg.az - nz]], 0.3)) { issues.push(`${at} 壓到車道線`); break; }
    }
  }
  if (!n) issues.push('大道沒有禁行機車字樣');
}
// 6c. 路緣標線斷掉：沿每個街廓的路緣每 1 m 取一點，往路面退 EDGE，附近 0.35 m 內要有白色路面邊線或紅、黃路緣線（路口、斑馬線也不斷，使用者；只有停靠區、總站黃網線不畫）
{
  const grid = new Map(), G = 8;
  for (const q of segs.filter((q) => q.c === '白' || ['edge', 'corner', 'ring'].includes(q.tag))) { const x0 = Math.floor(Math.min(q.ax, q.bx) / G) - 1, x1 = Math.floor(Math.max(q.ax, q.bx) / G) + 1, z0 = Math.floor(Math.min(q.az, q.bz) / G) - 1, z1 = Math.floor(Math.max(q.az, q.bz) / G) + 1; for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) { const k = x + ',' + z; if (!grid.has(k)) grid.set(k, []); grid.get(k).push(q); } }
  const near = (x, z) => { for (const q of grid.get(Math.floor(x / G) + ',' + Math.floor(z / G)) ?? []) { const dx = q.bx - q.ax, dz = q.bz - q.az, l2 = dx * dx + dz * dz || 1, t = Math.max(0, Math.min(1, ((x - q.ax) * dx + (z - q.az) * dz) / l2)); if (Math.hypot(q.ax + dx * t - x, q.az + dz * t - z) < 0.35 + q.wid / 2) return true; } return false; };
  const out = {};
  const exempt = (x, z) => {
    for (const st of STOPS) { st.half.project(x, z, -1, out); if (Math.abs(out.s - st.s) < BAY_L / 2 && out.lat > 0 && out.lat < st.half.type.half + 1) return true; }   // 公車停靠區那一段不畫路緣線
    if (x > DEPOT.box.left && x < DEPOT.box.right && z > DEPOT.box.north - 1 && z < DEPOT.box.south + 1) return true;   // 總站出入口黃網線
    return false;
  };
  BLOCKS.forEach((blk) => {
    const p = blk.pts;
    let run = null;
    const flush = () => { if (run && run.len >= 1.5) issues.push(`邊線斷掉 ${run.len.toFixed(0)} m 從 ${pt(run.x, run.z)}`); run = null; };
    for (let i = 0; i < p.length; i++) {
      const [ax, az] = p[i], [bx, bz] = p[(i + 1) % p.length], L = Math.hypot(bx - ax, bz - az);
      if (L < 1e-6) continue;
      let nx = -(bz - az) / L, nz = (bx - ax) / L;
      const mx = (ax + bx) / 2, mz = (az + bz) / 2;
      if (offRoad(mx + nx, mz + nz) > 0) { nx = -nx; nz = -nz; }   // 往路面那邊
      for (let t = 0; t < L; t += 1) {
        const x = ax + (bx - ax) * t / L + nx * EDGE, z = az + (bz - az) * t / L + nz * EDGE;
        if (offRoad(x, z) > 0 || near(x, z) || exempt(x, z)) { flush(); continue; }
        if (!run) run = { x, z, len: 0 };
        run.len += Math.min(1, L - t);
      }
    }
    flush();
  });
}
// 6c2. 路緣標線一路穿過斑馬線：斑馬線白條（含線寬）跟路緣標線（含線寬）至少要空 0.05 m，不能疊在一起
{
  const curb = segs.filter((q) => ['edge', 'corner', 'ring'].includes(q.tag)), stripes = segs.filter((q) => q.tag === 'xwalk');
  const sd = (p, q) => { const dx = q.bx - q.ax, dz = q.bz - q.az, l2 = dx * dx + dz * dz || 1, t = Math.max(0, Math.min(1, ((p[0] - q.ax) * dx + (p[1] - q.az) * dz) / l2)); return Math.hypot(q.ax + dx * t - p[0], q.az + dz * t - p[1]); };
  const segDist = (a, b) => { const steps = 8; let m = 1e9; for (let k = 0; k <= steps; k++) { m = Math.min(m, sd([a.ax + (a.bx - a.ax) * k / steps, a.az + (a.bz - a.az) * k / steps], b), sd([b.ax + (b.bx - b.ax) * k / steps, b.az + (b.bz - b.az) * k / steps], a)); } return m; };
  const seen = new Set();
  for (const s of stripes) for (const c of curb) {
    if (Math.min(s.ax, s.bx) > Math.max(c.ax, c.bx) + 2 || Math.max(s.ax, s.bx) < Math.min(c.ax, c.bx) - 2 || Math.min(s.az, s.bz) > Math.max(c.az, c.bz) + 2 || Math.max(s.az, s.bz) < Math.min(c.az, c.bz) - 2) continue;
    const g = segDist(s, c) - s.wid / 2 - c.wid / 2;
    if (g < 0.05) { const k = pt(s.ax, s.az); if (!seen.has(k)) { seen.add(k); issues.push(`斑馬線壓到路緣標線 ${c.c} 在 ${k} 空 ${g.toFixed(2)} m`); } }
  }
}
// 6d. 停止線不得超出適用路面（#11 追蹤項 12）：停止線、機車停等區框線、讓路線的四個角（含線寬）都要在路面上，
//     而且不能伸進對向車道（四個角投影到停止線所屬半邊的反向半邊，落在它的車道範圍內就算；左轉延伸車道照它實際範圍）
{
  const out = {}, seen = new Set();
  const inLanes = (r, s, lat) => lat > r.type.bounds[0] + 0.05 && lat < curbLat(r, s) || (r.ext && s > r.ext.s0 && s < r.stopS(false) && lat > r.ext.lo + 0.05 && lat < r.ext.hi);
  for (const h of HALVES) h.stopSegs = [];
  // 路緣標線（白邊線、紅黃線）：停止線路緣那端要接上（2026-12-08 使用者：停止線要跟紅線、黃線、白線接在一起）
  const curbSegs = segs.filter((q) => ['edge', 'corner', 'ring'].includes(q.tag));
  const nearCurb = (x, z) => { let best = null; for (const q of curbSegs) { if (Math.min(q.ax, q.bx) > x + 2 || Math.max(q.ax, q.bx) < x - 2 || Math.min(q.az, q.bz) > z + 2 || Math.max(q.az, q.bz) < z - 2) continue; const dx = q.bx - q.ax, dz = q.bz - q.az, l2 = dx * dx + dz * dz || 1, t = Math.max(0, Math.min(1, ((x - q.ax) * dx + (z - q.az) * dz) / l2)), d = Math.hypot(q.ax + dx * t - x, q.az + dz * t - z); if (!best || d < best.d) best = { d, q }; } return best; };
  for (const q of segs) {
    if (q.tag !== 'stop') continue;
    const mx = (q.ax + q.bx) / 2, mz = (q.az + q.bz) / 2;
    let own = null, best = 1e9;   // 停止線屬於哪個半邊：中點投影、在那個半邊路面內（lat 0..half）而且離路口端最近
    for (const h of HALVES) { h.project(mx, mz, -1, out); if (out.s > h.sIn && out.s < h.sOut + 0.5 && out.lat > -h.type.half - 0.5 && out.lat < h.type.half + 0.5) { const d = h.sOut - out.s; if (out.lat > -1 && d < best) { best = d; own = h; } } }
    // 四個角照畫面上的長方形（兩端 warp、線寬垂直於畫面上的線）再轉回平面：橫跨道路的線平面上是斜的，平面的長方形角落不準
    const A = warp(q.ax, q.az), B = warp(q.bx, q.bz), dx = B.x - A.x, dz = B.z - A.z, L = Math.hypot(dx, dz) || 1, nx = -dz / L * q.wid / 2, nz = dx / L * q.wid / 2;
    for (const [x, z] of [[A.x + nx, A.z + nz], [A.x - nx, A.z - nz], [B.x + nx, B.z + nz], [B.x - nx, B.z - nz]].map(([u, v]) => { const p = unwarp(u, v); return [p.x, p.z]; })) {
      let bad = offRoad(x, z) > 0.05 ? '人行道或分隔島' : null;
      // 不能超出標線：路緣那端（橫向在外半）貼著路緣標線內緣（中心離路緣 0.2：紅黃線內緣 0.25、白線 0.26，扣 1 cm 容許），分隔島那端貼著黃線內緣（0.21）（2026-12-08、12-10 使用者）
      if (!bad && own && q.tag === 'stop' && q.wid >= 0.4) { own.project(x, z, -1, out); const outer = out.lat > own.type.half / 2, nc = outer && nearCurb(x, z), need = outer ? (nc && nc.d < 0.8 && nc.q.c !== '白' ? 0.24 : 0.25) : 0.2; if (-offRoad(x, z) < need) bad = outer ? '路面邊線外' : '分隔島黃線外'; }
      if (!bad && own) { const r = own.rev; r.project(x, z, -1, out); if (out.s > r.sIn - 1 && out.s < r.sOut && inLanes(r, out.s, out.lat)) bad = '對向車道'; }
      if (bad) { const key = pt(x, z); if (!seen.has(key)) { seen.add(key); issues.push(`停止線伸進${bad} ${q.c}${q.tag} ${pt(x, z)}`); } }
    }
  }
}
// 6d2. 停止線路緣那端要碰到路緣標線（2026-12-08 使用者：停止線要跟紅線、黃線、白線接在一起）
{
  const curbSegs = wsegs.filter((q) => ['edge', 'corner', 'ring'].includes(q.tag));   // 畫面上（warp 後）量
  const dist = (x, z, q) => { const dx = q.bx - q.ax, dz = q.bz - q.az, l2 = dx * dx + dz * dz || 1, t = Math.max(0, Math.min(1, ((x - q.ax) * dx + (z - q.az) * dz) / l2)); return Math.hypot(q.ax + dx * t - x, q.az + dz * t - z); };
  const out = {};
  for (const h of HALVES) {
    if (h.to.rb || mainApproach(h) || !h.to.signal && h.to.arms.length < 3) continue;
    const s = h.box ? h.sOut - STOP_LINE - 0.2 : h.stopS(false);
    const end = segs.filter((q) => q.tag === 'stop' && q.wid >= 0.4).map((q) => { let best = null; for (const [x, z] of [[q.ax, q.az], [q.bx, q.bz]]) { h.project(x, z, -1, out); if (Math.abs(out.s - s) < 0.5 && out.lat > h.type.half / 2 && out.lat < h.type.half + 15 && (!best || out.lat > best.lat)) { const W = warp(x, z), O = warp(x === q.ax ? q.bx : q.ax, z === q.az ? q.bz : q.az), dx = W.x - O.x, dz = W.z - O.z, L = Math.hypot(dx, dz) || 1, nx = -dz / L * q.wid / 2, nz = dx / L * q.wid / 2; best = { x: W.x, z: W.z, px: x, pz: z, lat: out.lat, cs: [[W.x + nx, W.z + nz], [W.x - nx, W.z - nz]] }; } } return best; }).filter(Boolean).sort((a, b) => b.lat - a.lat)[0];
    if (!end) continue;
    const near = curbSegs.filter((q) => Math.abs(q.ax - end.x) < 6 && Math.abs(q.az - end.z) < 6 || Math.abs(q.bx - end.x) < 6 && Math.abs(q.bz - end.z) < 6).map((q) => Math.min(...end.cs.map(([x, z]) => dist(x, z, q))) - q.wid / 2);   // 停止線兩個角有一個碰到就算接上（彎曲的路緣另一角會離開一點）
    if (!near.length || Math.min(...near) > 0.1) issues.push(`停止線沒接到路緣標線 ${h.edge.code} 在 ${pt(end.px, end.pz)} 差 ${near.length ? Math.min(...near).toFixed(2) : '?'} m`);
  }
}
// 6e. 線頭超出：要接到別條線就停的線（車道線、中線、待轉區線接停止線；停止線接街角邊線、路面邊線），端點不能穿過那條線再多出一截
//     （使用者截圖：車道虛線伸進機車停等區 0.2～0.5 m；無號誌路口停止線角落壓過街角邊線）
{
  const ENDS = { lane: ['stop'], center: ['stop'], lwait: ['stop'], stop: ['corner', 'edge'] };
  const L = segs.map((q) => ({ ...q, len: Math.hypot(q.bx - q.ax, q.bz - q.az) })).filter((q) => q.len > 0.05), G = 4, grid = new Map(), seen = new Set();
  for (const q of L) for (let x = Math.floor(Math.min(q.ax, q.bx) / G) - 1; x <= Math.floor(Math.max(q.ax, q.bx) / G) + 1; x++) for (let z = Math.floor(Math.min(q.az, q.bz) / G) - 1; z <= Math.floor(Math.max(q.az, q.bz) / G) + 1; z++) { const k = x + ',' + z; if (!grid.has(k)) grid.set(k, []); grid.get(k).push(q); }
  for (const a of L) {
    if (!ENDS[a.tag]) continue;
    const ux = (a.bx - a.ax) / a.len, uz = (a.bz - a.az) / a.len;
    for (const [ex, ez, sg] of [[a.bx, a.bz, 1], [a.ax, a.az, -1]]) for (const b of grid.get(Math.floor(ex / G) + ',' + Math.floor(ez / G)) || []) {
      if (!ENDS[a.tag].includes(b.tag)) continue;
      const vx = (b.bx - b.ax) / b.len, vz = (b.bz - b.az) / b.len, sin = ux * vz - uz * vx;
      if (Math.abs(sin) < 0.5) continue;   // 夾角小於 30 度：並排，不是接上
      const dir = (ux * -vz + uz * vx) * sg, back = ((ex - b.ax) * -vz + (ez - b.az) * vx) / dir;   // 端點穿過 b 中線多遠（沿 a 量）
      const over = back - b.wid / 2 / Math.abs(sin);   // 超出 b 遠緣多少
      if (over < 0.03 || back > 1.2 || a.len < back + 0.05) continue;
      const cx = ex - ux * sg * back, cz = ez - uz * sg * back, t = (cx - b.ax) * vx + (cz - b.az) * vz;
      if (t < -0.05 || t > b.len + 0.05) continue;
      const key = a.tag + pt(ex, ez);
      if (!seen.has(key)) { seen.add(key); issues.push(`線頭超出 ${a.c}${a.tag} 穿過${b.tag} ${over.toFixed(2)} m 在 ${pt(ex, ez)}`); }
    }
  }
}
// 6c3. 路緣標線換顏色的地方要接起來（2026-12-09 使用者：白線跟紅線沒接起來，白線離路緣比紅黃線遠 0.2 m，錯開一截）：
//      白、紅、黃路緣標線（含街角圓弧、圓環）的每個端點，附近 0.6 m 內有別條路緣標線的端點的話，兩點要重合（差 3 cm 內）
{
  const curb = segs.filter((q) => ['edge', 'corner', 'ring'].includes(q.tag)), ends = [], G = 2, grid = new Map();
  curb.forEach((q, i) => { for (const [x, z] of [[q.ax, q.az], [q.bx, q.bz]]) { const e = { x, z, i, q }; ends.push(e); const k = Math.floor(x / G) + ',' + Math.floor(z / G); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(e); } });
  const seen = new Set();
  for (const e of ends) {
    let best = Infinity, other = null;
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) for (const f of grid.get((Math.floor(e.x / G) + dx) + ',' + (Math.floor(e.z / G) + dz)) ?? []) { if (f.i === e.i) continue; const d = Math.hypot(f.x - e.x, f.z - e.z); if (d < best) { best = d; other = f; } }
    if (best > 0.03 && best < 0.6) { const k = pt(e.x, e.z); if (!seen.has(k)) { seen.add(k); issues.push(`路緣標線沒接起來 ${e.q.c}${e.q.tag}→${other.q.c}${other.q.tag} 在 ${k} 差 ${best.toFixed(2)} m`); } }
  }
}
// 6f. 標線深度分層（2026-12-09 使用者：停止線跟紅線接起來的地方在閃）：高度、深度偏移一樣的兩種標線疊在一起，遠近一動就輪流贏、會閃。
//     疊在一起的標線要在不同層（markings.js MARK_LAYER），world.js、school.js 的標線材質都要經過 markOffset，不能自己寫深度偏移；
//     同一層（紅、黃線同一批）裡顏色不同的線不能疊在一起
{
  const layers = Object.entries(MARK_LAYER), units = layers.map(([, l]) => markOffset(l).polygonOffsetUnits);
  if (new Set(units).size !== units.length) issues.push(`標線深度分層重複 ${layers.map(([k, l]) => k + '=' + l).join(' ')}`);
  const layerOf = { 白: MARK_LAYER.white, 黃: MARK_LAYER.curb, 紅: MARK_LAYER.curb };
  const rect = (q) => { const dx = q.bx - q.ax, dz = q.bz - q.az, L = Math.hypot(dx, dz) || 1, nx = -dz / L * q.wid / 2, nz = dx / L * q.wid / 2; return [[q.ax + nx, q.az + nz], [q.bx + nx, q.bz + nz], [q.bx - nx, q.bz - nz], [q.ax - nx, q.az - nz]]; };
  const G = 4, grid = new Map();
  for (const q of wsegs) { q.r = rect(q); q.b = box(q.r); for (let x = Math.floor(q.b[0] / G); x <= Math.floor(q.b[2] / G); x++) for (let z = Math.floor(q.b[1] / G); z <= Math.floor(q.b[3] / G); z++) { const k = x + ',' + z; if (!grid.has(k)) grid.set(k, []); grid.get(k).push(q); } }
  const seen = new Set(), done = new Set();
  for (const list of grid.values()) for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    const a = list[i], b = list[j];
    if (a.c === b.c || a.b[2] < b.b[0] || b.b[2] < a.b[0] || a.b[3] < b.b[1] || b.b[3] < a.b[1]) continue;
    const pk = a.c < b.c ? a.ax + ',' + a.az + b.ax + ',' + b.az : b.ax + ',' + b.az + a.ax + ',' + a.az;
    if (done.has(pk)) continue; done.add(pk);
    if (!convexOverlap(a.r, b.r, -0.01)) continue;
    if (layerOf[a.c] !== layerOf[b.c]) continue;
    const k = pt(a.src.ax, a.src.az); if (!seen.has(k)) { seen.add(k); issues.push(`同一層不同顏色的標線疊在一起（會閃）${a.c}${a.tag} × ${b.c}${b.tag} 在 ${k}`); }
  }
  for (const f of ['js/world.js', 'js/school.js']) { const src = readFileSync(new URL('../' + f, import.meta.url), 'utf8'); if (/polygonOffsetUnits/.test(src)) issues.push(`${f} 自己寫了深度偏移，標線材質要用 markOffset(MARK_LAYER.…)`); }
}
// 6g. 線跟線貼著、不重疊（2026-12-10 使用者：停止線會跟路面邊線貼在一起但不會重疊，旁邊的中線也是）：
//     停止線不能疊到路緣標線、中線、分隔島旁黃線、車道線；車道線不能疊到分隔島旁黃線、中線、路緣標線。重疊超過 3 cm 才算（彎路上 3 m 一段的弦會往內偏一點）
{
  const PAIRS = { stop: ['edge', 'corner', 'ring', 'center', 'islandEdge', 'islandLoop', 'lane'], lane: ['islandEdge', 'islandLoop', 'center', 'edge', 'corner'] };
  const G = 4, grid = new Map(), seen = new Set();
  for (const q of wsegs) { for (let x = Math.floor(q.b[0] / G); x <= Math.floor(q.b[2] / G); x++) for (let z = Math.floor(q.b[1] / G); z <= Math.floor(q.b[3] / G); z++) { const k = x + ',' + z; if (!grid.has(k)) grid.set(k, []); grid.get(k).push(q); } }
  for (const a of wsegs) {
    if (!PAIRS[a.tag]) continue;
    const cands = new Set();
    for (let x = Math.floor(a.b[0] / G); x <= Math.floor(a.b[2] / G); x++) for (let z = Math.floor(a.b[1] / G); z <= Math.floor(a.b[3] / G); z++) for (const b of grid.get(x + ',' + z) ?? []) cands.add(b);
    for (const b of cands) {
      if (!PAIRS[a.tag].includes(b.tag) || a.b[2] < b.b[0] || b.b[2] < a.b[0] || a.b[3] < b.b[1] || b.b[3] < a.b[1] || !convexOverlap(a.r, b.r, -0.03)) continue;
      const k = a.tag + b.tag + pt(a.src.ax, a.src.az); if (!seen.has(k)) { seen.add(k); issues.push(`線疊在一起 ${a.c}${a.tag} × ${b.c}${b.tag} 在 ${pt((a.src.ax + a.src.bx) / 2, (a.src.az + a.src.bz) / 2)}`); }
    }
  }
}
// 6h. 橫跨道路的標線在畫面上（warp 後）跟道路垂直（2026-12-10 使用者：路面邊線是直線時停止線要跟它垂直，其它類似的地方一併調整）：
//     停止線、機車停等區橫線、讓路線底邊、斑馬線（整條的邊）、左彎待轉區前端停止線、公車停靠區前後橫線、總站黃網線左右兩邊，偏離垂直不超過 1 度
{
  const wdir = (ax, az, bx, bz) => { const a = warp(ax, az), b = warp(bx, bz), l = Math.hypot(b.x - a.x, b.z - a.z); return [(b.x - a.x) / l, (b.z - a.z) / l]; };
  const tanAt = (h, x, z) => { const o = {}; h.project(x, z, -1, o); const a = h.P(o.s - 0.5, o.lat), b = h.P(o.s + 0.5, o.lat); return wdir(a.x, a.z, b.x, b.z); };
  const dev = (u, t) => Math.asin(Math.min(1, Math.abs(u[0] * t[0] + u[1] * t[1]))) * 180 / Math.PI;
  const bad = (what, x, z, d) => { if (d > 1) issues.push(`${what}在畫面上沒跟道路垂直 ${pt(x, z)} 偏 ${d.toFixed(1)} 度`); };
  let checked = 0;
  for (const q of segs) {
    if (q.tag === 'stop' && q.wid >= 0.3 && q.h) { checked++; bad('停止線', q.ax, q.az, dev(wdir(q.ax, q.az, q.bx, q.bz), tanAt(q.h, (q.ax + q.bx) / 2, (q.az + q.bz) / 2))); }
    if (q.tag === 'lwait' && q.wid >= 0.3 && q.h) { const P = q.h.lwait.pts, c = P.at(-1), p = P.at(-2); checked++; bad('左彎待轉區停止線', q.ax, q.az, dev(wdir(q.ax, q.az, q.bx, q.bz), wdir(p[0], p[1], c[0], c[1]))); }
  }
  // 斑馬線：每個半邊第一條與最後一條白條的起點連起來是斑馬線的邊
  const zebra = new Map();
  for (const q of segs) if (q.tag === 'xwalk' && q.h) { const L = zebra.get(q.h) ?? zebra.set(q.h, []).get(q.h); L.push(q); }
  for (const [h, all] of zebra) {
    const o = {}, by = new Map();   // 彎路上一條白條切成幾段：每條取最靠路口外那一段（起點）
    for (const q of all) { h.project(q.ax, q.az, -1, o); const k = Math.round(o.lat), c = by.get(k); if (!c || o.s < c.s) by.set(k, { s: o.s, q }); }
    const L = [...by.entries()].sort((u, v) => u[0] - v[0]).map(([, v]) => v.q), a = L[0], b = L.at(-1); checked++; bad('斑馬線', a.ax, a.az, dev(wdir(a.ax, a.az, b.ax, b.az), tanAt(h, (a.ax + b.ax) / 2, (a.az + b.az) / 2))); }
  // 公車停靠區（world.js bayGeoAt 用同一個 bayShift）：前後橫線
  for (const st of STOPS) for (const e of [-1, 1]) {
    const h = st.half, s = st.s + e * BAY_L / 2, l0 = bayLat(st) - 1.75, l1 = bayLat(st) + 1.75, A = h.P(s + bayShift(st, l0, s), l0), B = h.P(s + bayShift(st, l1, s), l1);
    checked++; bad('公車停靠區橫線', A.x, A.z, dev(wdir(A.x, A.z, B.x, B.z), tanAt(h, (A.x + B.x) / 2, (A.z + B.z) / 2)));
  }
  // 總站黃網線（world.js 用 depotShift）：左右兩邊
  { const { left, right, north, south } = DEPOT.box, h = HALVES.find((g) => g.edge.code === 'H1' && g.dir > 0 && g.from.x < 1);
    for (const x of [left, right]) { checked++; bad('總站黃網線', x, north, dev(wdir(x + depotShift(north), north, x + depotShift(south), south), tanAt(h, x, (north + south) / 2))); } }
  if (checked < 100) issues.push(`6h 檢查的線太少（${checked}），檢查失效？`);
}
console.log(issues.length ? issues.join('\n') : `ok：${HALVES.length} 個半邊、${shapes.length} 個標線與分隔島區塊、${BLOCKS.length} 個街廓`);
assert.deepEqual(issues, []);