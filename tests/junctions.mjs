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
// 6d. 停止線（含機車停等區框線、讓路線）含線寬的四個角不能在人行道、分隔島上，也不能伸進對向車道
import assert from 'node:assert/strict';
import { XWALK, MOTO_BOX, EDGE, STOP_LINE } from '../js/config.js';
import { EDGES, HALVES, BLOCKS, ISLANDS, NODES, curbLat, crosswalkReach, convexOverlap, offRoad, leftGuide } from '../js/roadnet.js';
import { buildMarkings } from '../js/markings.js';

const nm = (n) => `(${n.x.toFixed(0)},${n.z.toFixed(0)})`;
const issues = [];
for (const e of EDGES) {
  const h = e.halves[0], need = h.sIn + (h.len - h.stopS(false)) + (h.from.xwalk ? XWALK + 3 : 0);
  if (need > h.len - 5) issues.push(`路段太短 ${e.code} ${nm(e.a)}→${nm(e.b)} 長 ${h.len.toFixed(0)} m，兩端路口佔 ${need.toFixed(0)} m`);
}
const shapes = [];
const quad = (h, s0, s1, l0, l1) => [h.P(s0, l0), h.P(s0, l1), h.P(s1, l1), h.P(s1, l0)].map((p) => [p.x, p.z]);
for (const h of HALVES) {
  const n = h.to;
  if (n.rb) continue;
  const at = `${h.edge.code}→${nm(n)}`;
  if (n.signal) {
    const sc = h.sOut - XWALK - 1.5, { rR, rL } = crosswalkReach(h, sc);
    shapes.push({ k: '斑馬線', h, at, q: quad(h, sc - 1.5, sc + 1.5, -rL, rR) });
    if (h.box) shapes.push({ k: '機車停等區', h, at, q: quad(h, h.stopS(true) - MOTO_BOX, h.stopS(true), h.type.median + 0.3, h.type.half - 0.6) });
  }
  const st = h.stopS(false);
  shapes.push({ k: '停止線', h, at, q: quad(h, st - 0.2, st + 0.2, h.type.median + 0.2, h.type.half - 0.6) });
  if (st < h.sIn + 2) issues.push(`停止線跑進上一個路口 ${at}`);
  if (h.turnBox) {
    const b = h.turnBox, P = (a, c) => [b.x + b.d.x * a + b.r.x * c, b.z + b.d.z * a + b.r.z * c];
    const q = [P(-b.hl, -b.hw), P(b.hl, -b.hw), P(b.hl, b.hw), P(-b.hl, b.hw)];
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
const M = buildMarkings(), segs = [...M.white.map((q) => ({ ...q, c: '白' })), ...M.yellow.map((q) => ({ ...q, c: '黃' }))];
const pt = (x, z) => `(${x.toFixed(0)},${z.toFixed(0)})`;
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
  for (const f of M.fills) { const k = f.h.id + ':' + f.lane; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(f); }
  for (const list of groups.values()) {
    for (const f of list) { const [a, b, c] = f.pts, area = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2; if (area < 1e-4) issues.push(`指向線有退化三角形 ${pt(...a)}`); }
    const parent = list.map((_, i) => i), find = (i) => parent[i] === i ? i : (parent[i] = find(parent[i]));
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) if (convexOverlap(list[i].pts, list[j].pts, 0.01)) parent[find(i)] = find(j);
    const roots = new Set(list.map((_, i) => find(i)));
    if (roots.size > 1) issues.push(`指向線斷成 ${roots.size} 塊 ${list[0].h.edge.code}→(${list[0].h.to.x.toFixed(0)},${list[0].h.to.z.toFixed(0)}) 車道 ${list[0].lane}`);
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
    for (const fl of M.fills) if (convexOverlap(q, fl.pts, 0.5)) { issues.push(`${at} 壓到指向線`); break; }
    for (const sg of segs) {
      if (sg.tag !== 'lane' && sg.tag !== 'center' && sg.tag !== 'islandEdge') continue;
      const dx = sg.bx - sg.ax, dz = sg.bz - sg.az, L = Math.hypot(dx, dz) || 1, hw = sg.wid / 2, nx = -dz / L * hw, nz = dx / L * hw;
      if (convexOverlap(q, [[sg.ax + nx, sg.az + nz], [sg.bx + nx, sg.bz + nz], [sg.bx - nx, sg.bz - nz], [sg.ax - nx, sg.az - nz]], 0.3)) { issues.push(`${at} 壓到車道線`); break; }
    }
  }
  if (!n) issues.push('大道沒有禁行機車字樣');
}
// 6c. 白色邊線斷掉：沿每個街廓的路緣每 1 m 取一點，往路面退 EDGE，附近 0.35 m 內要有白線
{
  const grid = new Map(), G = 8;
  for (const q of M.white) { const x0 = Math.floor(Math.min(q.ax, q.bx) / G) - 1, x1 = Math.floor(Math.max(q.ax, q.bx) / G) + 1, z0 = Math.floor(Math.min(q.az, q.bz) / G) - 1, z1 = Math.floor(Math.max(q.az, q.bz) / G) + 1; for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) { const k = x + ',' + z; if (!grid.has(k)) grid.set(k, []); grid.get(k).push(q); } }
  const near = (x, z) => { for (const q of grid.get(Math.floor(x / G) + ',' + Math.floor(z / G)) ?? []) { const dx = q.bx - q.ax, dz = q.bz - q.az, l2 = dx * dx + dz * dz || 1, t = Math.max(0, Math.min(1, ((x - q.ax) * dx + (z - q.az) * dz) / l2)); if (Math.hypot(q.ax + dx * t - x, q.az + dz * t - z) < 0.35 + q.wid / 2) return true; } return false; };
  const out = {};
  const cornerReach = (n) => n.cornerReach ??= Math.max(n.radius, ...n.corners.map((c) => Math.max(c.tTA ?? 0, c.tTB ?? 0, c.tA ?? 0, c.tB ?? 0)));
  const exempt = (x, z) => {
    for (const n of NODES) if (n.signal && !n.rb && Math.hypot(x - n.x, z - n.z) < cornerReach(n) + 1) return true;   // 號誌路口裡面的街角（到圓弧切點）不畫邊線
    for (const h of HALVES) {
      const a = h.to.xwalk ? h.stopS(true) - 0.3 : null, b = h.from.xwalk ? h.sIn + STOP_LINE + 0.3 : null;   // 有斑馬線的（號誌路口、圓環）
      if (a === null && b === null) continue;
      h.project(x, z, -1, out);
      if (out.lat < -(curbLat(h.rev, h.len - out.s) + 1) || out.lat > curbLat(h, out.s) + 1) continue;
      if (a !== null && out.s > a && out.s < h.sOut - XWALK + 0.3) return true;   // 停止線到斑馬線靠路口那一緣（停等區、斑馬線）；再往裡面（圓環）要接到街角邊線
      if (b !== null && out.s > h.sIn + XWALK - 0.3 && out.s < b) return true;   // 出路口那邊的斑馬線
    }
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
// 6d. 停止線不得超出適用路面（#11 追蹤項 12）：停止線、機車停等區框線、讓路線的四個角（含線寬）都要在路面上，
//     而且不能伸進對向車道（四個角投影到停止線所屬半邊的反向半邊，落在它的車道範圍內就算；左轉延伸車道照它實際範圍）
{
  const out = {}, seen = new Set();
  const inLanes = (r, s, lat) => lat > r.type.bounds[0] + 0.05 && lat < curbLat(r, s) || (r.ext && s > r.ext.s0 && s < r.stopS(false) && lat > r.ext.lo + 0.05 && lat < r.ext.hi);
  for (const h of HALVES) h.stopSegs = [];
  for (const q of segs) {
    if (q.tag !== 'stop') continue;
    const mx = (q.ax + q.bx) / 2, mz = (q.az + q.bz) / 2;
    let own = null, best = 1e9;   // 停止線屬於哪個半邊：中點投影、在那個半邊路面內（lat 0..half）而且離路口端最近
    for (const h of HALVES) { h.project(mx, mz, -1, out); if (out.s > h.sIn && out.s < h.sOut + 0.5 && out.lat > -h.type.half - 0.5 && out.lat < h.type.half + 0.5) { const d = h.sOut - out.s; if (out.lat > -1 && d < best) { best = d; own = h; } } }
    const dx = q.bx - q.ax, dz = q.bz - q.az, L = Math.hypot(dx, dz) || 1, nx = -dz / L * q.wid / 2, nz = dx / L * q.wid / 2;
    for (const [x, z] of [[q.ax + nx, q.az + nz], [q.ax - nx, q.az - nz], [q.bx + nx, q.bz + nz], [q.bx - nx, q.bz - nz]]) {
      let bad = offRoad(x, z) > 0.05 ? '人行道或分隔島' : null;
      // 不能超出標線：路緣那端（橫向在外半）離路緣至少 0.33（接到白色路面邊線），分隔島那端至少 0.14（接到黃線中心）（2026-12-08 使用者要求全圖檢查不規則路段與巷道）
      if (!bad && own && q.tag === 'stop' && q.wid >= 0.4) { own.project(x, z, -1, out); const need = out.lat > own.type.half / 2 ? 0.33 : 0.14; if (-offRoad(x, z) < need) bad = out.lat > own.type.half / 2 ? '路面邊線外' : '分隔島黃線外'; }
      if (!bad && own) { const r = own.rev; r.project(x, z, -1, out); if (out.s > r.sIn - 1 && out.s < r.sOut && inLanes(r, out.s, out.lat)) bad = '對向車道'; }
      if (bad) { const key = pt(x, z); if (!seen.has(key)) { seen.add(key); issues.push(`停止線伸進${bad} ${q.c}${q.tag} ${pt(x, z)}`); } }
    }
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
console.log(issues.length ? issues.join('\n') : `ok：${HALVES.length} 個半邊、${shapes.length} 個標線與分隔島區塊、${BLOCKS.length} 個街廓`);
assert.deepEqual(issues, []);