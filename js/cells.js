// 靜態大網格的分格裁切：三角形依水平小格重排，每個鏡頭只送出視野內的格子。頂點與材質不變，畫面相同。
import * as THREE from '../lib/three.module.min.js';
import { indexGeometry, packGeometry } from './geometry-pack.js';
import { parkAfterUpload, contextEpoch } from './geometry-park.js';
import { runGeomBatch, releaseGeomPool } from './geom-cache.js';

const planes = new Float32Array(42);
const curRawPlanes = new Float32Array(24);
let multi = null, multiEpoch = -1;

// 兩組完全分離的方格與網格列表：0 = 市區、1 = 駕訓班（駕訓班不再掃描全城 48 m 方格）
const SIZE = 48, SLOTS = 5;
const makeGroup = () => ({
  squareOf: new Map(), squares: [], squareBox: null, seen: null,
  superOf: new Map(), superBox: null, superStart: null, superEnd: null, superChildren: null, superSeen: null, superCount: 0,
  tracked: [], dirty: false,
  slotPlanes: Array.from({ length: SLOTS }, () => new Float32Array(24)),
  slotValid: new Uint8Array(SLOTS),
});
const GROUPS = [makeGroup(), makeGroup()];

export function initCells(gl) {
  multiEpoch = contextEpoch;
  multi = gl?.getExtension?.('WEBGL_multi_draw') ?? null;
}

function rebuildGroup(g) {
  g.dirty = false;
  g.slotValid.fill(0);
  const n = g.squares.length;
  const sq = new Float32Array(n * 6);
  const superMap = new Map();
  for (let i = 0; i < n; i++) {
    const s = g.squares[i], o = i * 6;
    sq[o] = (s[0] + s[3]) * 0.5; sq[o + 1] = (s[1] + s[4]) * 0.5; sq[o + 2] = (s[2] + s[5]) * 0.5;
    sq[o + 3] = (s[3] - s[0]) * 0.5;
    const hy = (s[4] - s[1]) * 0.5;
    sq[o + 4] = hy < 0.08 ? 0.08 : hy;
    sq[o + 5] = (s[5] - s[2]) * 0.5;
    const sk = s[6];
    let sup = superMap.get(sk);
    if (!sup) superMap.set(sk, sup = { box: [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity], list: [] });
    const b = sup.box;
    if (s[0] < b[0]) b[0] = s[0]; if (s[1] < b[1]) b[1] = s[1]; if (s[2] < b[2]) b[2] = s[2];
    if (s[3] > b[3]) b[3] = s[3]; if (s[4] > b[4]) b[4] = s[4]; if (s[5] > b[5]) b[5] = s[5];
    sup.list.push(i);
  }
  g.squareBox = sq;
  g.seen = new Uint8Array(n);
  const sc = superMap.size;
  const sBox = new Float32Array(sc * 6), sStart = new Int32Array(sc), sEnd = new Int32Array(sc), sChild = new Int32Array(n);
  g.superOf.clear();
  let si = 0, ci = 0;
  for (const [sk, sup] of superMap) {
    g.superOf.set(sk, si);
    const b = sup.box, o = si * 6;
    sBox[o] = (b[0] + b[3]) * 0.5; sBox[o + 1] = (b[1] + b[4]) * 0.5; sBox[o + 2] = (b[2] + b[5]) * 0.5;
    sBox[o + 3] = (b[3] - b[0]) * 0.5;
    const shy = (b[4] - b[1]) * 0.5;
    sBox[o + 4] = shy < 0.08 ? 0.08 : shy;
    sBox[o + 5] = (b[5] - b[2]) * 0.5;
    sStart[si] = ci;
    const list = sup.list;
    for (let k = 0; k < list.length; k++) sChild[ci++] = list[k];
    sEnd[si] = ci;
    si++;
  }
  g.superBox = sBox; g.superStart = sStart; g.superEnd = sEnd; g.superChildren = sChild; g.superSeen = new Uint8Array(sc); g.superCount = sc;
  // 同步更新各網格的超級格索引表
  for (let i = 0; i < g.tracked.length; i++) g.tracked[i].syncSuper?.(g);
}

// 每個鏡頭繪製前呼叫一次。整批都在視野外的網格直接不畫；all：首次全部送出，讓顯示卡先收好資料。
// school：駕訓班與市區不會同時出現，只裁切目前這一邊的網格；slot：鏡頭槽位（0..3 鏡面、4 主畫面）供視錐快取使用。
export function prepareCells(frustum, all, school = false, slot = 4) {
  const g = GROUPS[school ? 1 : 0];
  const tracked = g.tracked;
  if (!tracked.length) return;
  const si = slot >= 0 && slot < SLOTS ? slot : 4;
  if (g.dirty || !g.squareBox) rebuildGroup(g);
  const fp = frustum.planes;
  for (let i = 0, r = 0; i < 6; i++, r += 4) {
    const p = fp[i], n = p.normal;
    curRawPlanes[r] = n.x; curRawPlanes[r + 1] = n.y; curRawPlanes[r + 2] = n.z; curRawPlanes[r + 3] = p.constant;
  }
  // 視錐未變動時直接還原該鏡頭槽位快取（等紅燈靜止免重算全城 AABB）
  const prev = g.slotPlanes[si];
  if (!all && g.slotValid[si]) {
    let same = true;
    for (let i = 0; i < 24; i++) if (Math.abs(curRawPlanes[i] - prev[i]) > 1e-5) { same = false; break; }
    if (same) {
      for (let i = 0; i < tracked.length; i++) tracked[i].restore(si);
      return;
    }
  }
  if (!all) { prev.set(curRawPlanes); g.slotValid[si] = 1; }
  for (let i = 0, o = 0, r = 0; i < 6; i++, o += 7, r += 4) {
    const nx = curRawPlanes[r], ny = curRawPlanes[r + 1], nz = curRawPlanes[r + 2];
    planes[o] = nx; planes[o + 1] = ny; planes[o + 2] = nz;
    planes[o + 3] = nx < 0 ? -nx : nx; planes[o + 4] = ny < 0 ? -ny : ny; planes[o + 5] = nz < 0 ? -nz : nz;
    planes[o + 6] = curRawPlanes[r + 3] + 0.05;   // 留 5 公分給浮點誤差
  }
  const seen = g.seen, supSeen = g.superSeen, sqBox = g.squareBox, supBox = g.superBox;
  const sStart = g.superStart, sEnd = g.superEnd, sChild = g.superChildren, sc = g.superCount;
  // 兩級階層剔除：先判 192 m 超級格（4×4 個 48 m 方格），全外或全內直接整塊跳過子格檢測
  for (let s = 0; s < sc; s++) {
    const st = classify(supBox, s * 6), a = sStart[s], b = sEnd[s];
    supSeen[s] = st;
    if (st === 1) {
      for (let k = a; k < b; k++) { const id = sChild[k]; seen[id] = classify(sqBox, id * 6); }
    } else {
      for (let k = a; k < b; k++) seen[sChild[k]] = st;
    }
  }
  for (let i = 0; i < tracked.length; i++) {
    const t = tracked[i];
    t.mesh.visible = t.cull(seen, supSeen, si, all) || all;
  }
}

// 包圍盒從最小、最大值換成中心與半邊長，判斷視野時不必分正負；薄標線高度下限 0.08 m 防極低視角邊緣剔除閃現
function centered(box) {
  for (let o = 0; o < box.length; o += 6) for (let d = 0; d < 3; d++) {
    const lo = box[o + d], hi = box[o + d + 3];
    box[o + d] = (lo + hi) * 0.5;
    const half = (hi - lo) * 0.5;
    box[o + d + 3] = d === 1 && half < 0.08 ? 0.08 : half;
  }
  return box;
}
function outside(box, o) {
  const x = box[o], y = box[o + 1], z = box[o + 2], w = box[o + 3], h = box[o + 4], l = box[o + 5], q = planes;
  if (q[0] * x + q[1] * y + q[2] * z + q[3] * w + q[4] * h + q[5] * l + q[6] < 0) return true;
  if (q[7] * x + q[8] * y + q[9] * z + q[10] * w + q[11] * h + q[12] * l + q[13] < 0) return true;
  if (q[14] * x + q[15] * y + q[16] * z + q[17] * w + q[18] * h + q[19] * l + q[20] < 0) return true;
  if (q[21] * x + q[22] * y + q[23] * z + q[24] * w + q[25] * h + q[26] * l + q[27] < 0) return true;
  if (q[28] * x + q[29] * y + q[30] * z + q[31] * w + q[32] * h + q[33] * l + q[34] < 0) return true;
  if (q[35] * x + q[36] * y + q[37] * z + q[38] * w + q[39] * h + q[40] * l + q[41] < 0) return true;
  return false;
}
// 0 整格在視野外、1 跨在邊上、2 整格在視野內（裡面的東西不必再細查）
function classify(box, o) {
  const x = box[o], y = box[o + 1], z = box[o + 2], w = box[o + 3], h = box[o + 4], l = box[o + 5], q = planes;
  let state = 2, d, r;
  d = q[0] * x + q[1] * y + q[2] * z + q[6]; r = q[3] * w + q[4] * h + q[5] * l;
  if (d + r < 0) return 0; if (d - r < 0) state = 1;
  d = q[7] * x + q[8] * y + q[9] * z + q[13]; r = q[10] * w + q[11] * h + q[12] * l;
  if (d + r < 0) return 0; if (d - r < 0) state = 1;
  d = q[14] * x + q[15] * y + q[16] * z + q[20]; r = q[17] * w + q[18] * h + q[19] * l;
  if (d + r < 0) return 0; if (d - r < 0) state = 1;
  d = q[21] * x + q[22] * y + q[23] * z + q[27]; r = q[24] * w + q[25] * h + q[26] * l;
  if (d + r < 0) return 0; if (d - r < 0) state = 1;
  d = q[28] * x + q[29] * y + q[30] * z + q[34]; r = q[31] * w + q[32] * h + q[33] * l;
  if (d + r < 0) return 0; if (d - r < 0) state = 1;
  d = q[35] * x + q[36] * y + q[37] * z + q[41]; r = q[38] * w + q[39] * h + q[40] * l;
  if (d + r < 0) return 0; if (d - r < 0) state = 1;
  return state;
}

const spread = (v) => { let r = 0; for (let i = 0; i < 12; i++) r |= (v >> i & 1) << i * 2; return r; };
const unspread = (v) => { let r = 0; for (let i = 0; i < 12; i++) r |= ((v >> (i * 2)) & 1) << i; return r; };
const keyAt = (x, z) => spread(Math.floor(x / SIZE) + 64) | spread(Math.floor(z / SIZE) + 64) << 1;
const superKeyOf = (key) => ((unspread(key) >> 2) << 12) | (unspread(key >> 1) >> 2);
const GAP_FALLBACK = 18000, GAP_MULTI = 1200;   // 支援 WEBGL_multi_draw 時用較緊的合併門檻，同為單次繪製卻可少送數萬個畫面外三角形；不支援時維持 18000 避免多段 drawElements 開銷

function addToSquare(group, key, box, o) {
  let id = group.squareOf.get(key);
  if (id === undefined) {
    group.squareOf.set(key, id = group.squares.length);
    group.squares.push([Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity, superKeyOf(key)]);
  }
  const s = group.squares[id];
  for (let d = 0; d < 3; d++) { s[d] = Math.min(s[d], box[o + d]); s[d + 3] = Math.max(s[d + 3], box[o + d + 3]); }
  group.dirty = true;
  return id;
}

// 三角形依方格重排。獨立成函式，重排前的索引和分格清單用完就釋放，不會被 cull 一直留著（全城約 10 MB）
function regroup(g, group) {
  const pos = g.attributes.position.array;
  if (!g.index) g.setIndex(new THREE.BufferAttribute(Uint32Array.from({ length: g.attributes.position.count }, (_, i) => i), 1));
  const src = g.index.array;
  const cells = new Map();
  for (let t = 0; t < src.length; t += 3) {
    const a = src[t] * 3, b = src[t + 1] * 3, c = src[t + 2] * 3;
    const key = keyAt((pos[a] + pos[b] + pos[c]) / 3, (pos[a + 2] + pos[b + 2] + pos[c + 2]) / 3);
    const list = cells.get(key);
    if (list) list.push(t); else cells.set(key, [t]);
  }
  const keys = [...cells.keys()].sort((a, b) => a - b), n = keys.length;   // Z 字形順序：鄰近的格子多半連在一起，可併成一段
  const index = new src.constructor(src.length), start = new Int32Array(n), count = new Int32Array(n), box = new Float32Array(n * 6);
  const meshBox = new Float32Array([Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]);
  let at = 0;
  keys.forEach((key, i) => {
    const o = i * 6, list = cells.get(key);
    box.fill(Infinity, o, o + 3); box.fill(-Infinity, o + 3, o + 6);
    start[i] = at; count[i] = list.length * 3;
    for (const t of list) for (let k = 0; k < 3; k++) {   // 同一格內維持原本的先後
      const v = src[t + k]; index[at++] = v;
      for (let d = 0; d < 3; d++) {
        const q = pos[v * 3 + d];
        if (q < box[o + d]) box[o + d] = q;
        if (q > box[o + 3 + d]) box[o + 3 + d] = q;
      }
    }
    for (let d = 0; d < 3; d++) {
      if (box[o + d] < meshBox[d]) meshBox[d] = box[o + d];
      if (box[o + 3 + d] > meshBox[3 + d]) meshBox[3 + d] = box[o + 3 + d];
    }
  });
  g.setIndex(new THREE.BufferAttribute(index, 1));
  const ids = Int32Array.from(keys, (key, i) => addToSquare(group, key, box, i * 6));
  centered(box);
  centered(meshBox);
  return { n, keys, start, count, box, ids, meshBox, totalCount: index.length };
}

// 網格必須固定不動（座標就是世界座標）。首次繪製後 array 會清空，之後不能再讀頂點。
// school：駕訓班離開時會釋放顯示卡資料、下次再上傳，所以頂點要留在主記憶體。
function bindCellCull(mesh, school, group, n, keys, start, count, box, ids, meshBox, totalCount) {
  const g = mesh.geometry;
  if (!school) parkAfterUpload(g);
  const bytes = g.index.array.BYTES_PER_ELEMENT;
  const offsets = new Int32Array(n);
  // 依 Morton Z-order 預建 192 m 超級格連續區間，行駛時整塊視野外超級格 1 次跳過最多 16 格
  const srKeys = [], srOff = [], srEnd = [];
  for (let i = 0; i < n;) {
    const sk = superKeyOf(keys[i]);
    const a = i;
    while (++i < n && superKeyOf(keys[i]) === sk);
    srKeys.push(sk); srOff.push(a); srEnd.push(i);
  }
  const srCount = srKeys.length;
  const srSup = new Int32Array(srCount);
  const srOffA = Int32Array.from(srOff), srEndA = Int32Array.from(srEnd);
  const srStartIdx = new Int32Array(srCount), srEndIdx = new Int32Array(srCount);
  for (let r = 0; r < srCount; r++) {
    const a = srOffA[r], b = srEndA[r];
    srStartIdx[r] = start[a];
    srEndIdx[r] = start[b - 1] + count[b - 1];
  }
  const syncSuper = (grp) => { for (let r = 0; r < srCount; r++) srSup[r] = grp.superOf.get(srKeys[r]) ?? -1; };
  if (!group.dirty && group.superOf.size) syncSuper(group);

  // 每鏡頭槽位（0..4）獨立快取 runs / starts / counts / offsets / totalExtra，靜止時零配置零複製還原
  const slotCache = Array.from({ length: SLOTS }, () => ({ visible: false, runs: 0, totalExtra: 0, starts: new Int32Array(n), counts: new Int32Array(n), offsets: new Int32Array(n) }));
  let activeRuns = 0, activeTotalExtra = 0, activeCounts = slotCache[4].counts, activeOffsets = slotCache[4].offsets;

  const restore = (si) => {
    const sc = slotCache[si];
    activeRuns = sc.runs; activeTotalExtra = sc.totalExtra; activeCounts = sc.counts; activeOffsets = sc.offsets;
    mesh.visible = sc.visible;
    g.setDrawRange(activeRuns ? sc.starts[0] : 0, activeRuns ? activeCounts[0] : 0);
  };
  const cull = (seen, supSeen, si, all) => {
    const sc = slotCache[si];
    const starts = sc.starts, counts = sc.counts, offs = sc.offsets;
    const gap = multi ? GAP_MULTI : GAP_FALLBACK;
    let runs = 0, lastEnd = 0;
    const ms = classify(meshBox, 0);
    if (ms === 0) {
      runs = 0;
    } else if (ms === 2) {
      runs = 1; starts[0] = 0; counts[0] = totalCount;
    } else {
      for (let r = 0; r < srCount; r++) {
        const sup = srSup[r], ss = sup >= 0 ? supSeen[sup] : 1;
        if (ss === 0) continue;
        if (ss === 2) {
          // 整塊 192 m 超級格完全在視野內，Morton 區間連續，直接 O(1) 合併整段
          const s0 = srStartIdx[r], e0 = srEndIdx[r];
          if (runs && s0 - lastEnd <= gap) counts[runs - 1] = e0 - starts[runs - 1];
          else { starts[runs] = s0; counts[runs++] = e0 - s0; }
          lastEnd = e0;
          continue;
        }
        const a = srOffA[r], b = srEndA[r];
        for (let i = a; i < b; i++) {
          const s = seen[ids[i]];
          if (s === 0 || (s === 1 && outside(box, i * 6))) continue;
          const si0 = start[i], ei0 = si0 + count[i];
          if (runs && si0 - lastEnd <= gap) counts[runs - 1] = ei0 - starts[runs - 1];
          else { starts[runs] = si0; counts[runs++] = count[i]; }
          lastEnd = ei0;
        }
      }
    }
    let totalExtra = 0;
    for (let i = 1; i < runs; i++) { totalExtra += counts[i]; offs[i] = starts[i] * bytes; }
    const vis = runs > 0;
    if (!all) { sc.runs = runs; sc.totalExtra = totalExtra; sc.visible = vis; }
    activeRuns = runs; activeTotalExtra = totalExtra; activeCounts = counts; activeOffsets = offs;
    g.setDrawRange(runs ? starts[0] : 0, runs ? counts[0] : 0);
    return vis;
  };
  group.tracked.push({ mesh, cull, restore, syncSuper });
  // 第一段由 Three.js 畫。其餘沿用同一組著色器與頂點設定，一次送出。
  mesh.onAfterRender = (renderer) => {
    if (activeRuns < 2) return;
    const gl = renderer.getContext(), type = bytes === 4 ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT;
    if (multiEpoch !== contextEpoch) { multiEpoch = contextEpoch; multi = gl.getExtension('WEBGL_multi_draw'); }
    if (multi) multi.multiDrawElementsWEBGL(gl.TRIANGLES, activeCounts, 1, type, activeOffsets, 1, activeRuns - 1);
    else for (let i = 1; i < activeRuns; i++) gl.drawElements(gl.TRIANGLES, activeCounts[i], type, activeOffsets[i]);
    renderer.info.update(activeTotalExtra, gl.TRIANGLES, 1);
  };
  return mesh;
}

export function attachCellCull(mesh, school, rawCell, alreadyPacked = true) {
  const g = mesh.geometry;
  if (g.groups.length) return mesh;
  const group = GROUPS[school ? 1 : 0];
  if (!alreadyPacked) packGeometry(g);
  const { n, keys, start, count, totalCount } = rawCell;
  // rawCell.box / meshBox 保留為 min/max（便於快取序列化），內部複製後轉為中心＋半邊長
  const box = rawCell.box.slice(), meshBox = rawCell.meshBox.slice();
  const ids = Int32Array.from(keys, (key, i) => addToSquare(group, key, box, i * 6));
  centered(box);
  centered(meshBox);
  return bindCellCull(mesh, school, group, n, keys, start, count, box, ids, meshBox, totalCount);
}

export function cellCull(mesh, school = false) {
  const g = mesh.geometry;
  if (g.groups.length) return mesh;
  const group = GROUPS[school ? 1 : 0];
  const { n, keys, start, count, box, ids, meshBox, totalCount } = regroup(g, group);
  packGeometry(g);
  return bindCellCull(mesh, school, group, n, keys, start, count, box, ids, meshBox, totalCount);
}

const pendingBatch = [];
export function queueCellCull(mesh, { school = false, doIndex = false, onDone = null } = {}) {
  const g = mesh.geometry;
  if (g.groups.length) return mesh;
  pendingBatch.push({ mesh, school, doIndex, onDone });
  return mesh;
}

export async function flushCellCullBatch(release = false) {
  if (!pendingBatch.length) { if (release) releaseGeomPool(); return; }
  const items = pendingBatch.splice(0);
  const tasks = [];
  for (let i = 0; i < items.length; i++) {
    const g = items[i].mesh.geometry;
    const attrs = {}, xfer = [], seen = new Set();
    const pushBuf = (arr) => {
      if (arr?.buffer && arr.byteOffset === 0 && arr.byteLength === arr.buffer.byteLength && !seen.has(arr.buffer)) {
        seen.add(arr.buffer); xfer.push(arr.buffer);
      }
    };
    for (const name in g.attributes) {
      const a = g.attributes[name];
      if (a.isInterleavedBufferAttribute) {
        const arr = a.data.array;
        attrs[name] = { interleaved: true, array: arr, stride: a.data.stride, itemSize: a.itemSize, offset: a.offset, normalized: a.normalized };
        pushBuf(arr);
      } else {
        const arr = a.array;
        attrs[name] = { interleaved: false, array: arr, itemSize: a.itemSize, normalized: a.normalized };
        pushBuf(arr);
      }
    }
    const index = g.index ? g.index.array : null;
    pushBuf(index);
    tasks.push({ payload: { attrs, index, doIndex: items[i].doIndex, doPack: true, doRegroup: true }, xfer });
  }
  const results = await runGeomBatch(tasks);
  if (results) {
    for (let i = 0; i < items.length; i++) {
      const { mesh, school, onDone } = items[i], res = results[i], g = mesh.geometry;
      for (const name in res.attrs) {
        const a = res.attrs[name];
        if (a.interleaved) {
          g.setAttribute(name, new THREE.InterleavedBufferAttribute(new THREE.InterleavedBuffer(a.array, a.stride), a.itemSize, a.offset, a.normalized));
        } else {
          g.setAttribute(name, new THREE.BufferAttribute(a.array, a.itemSize, a.normalized));
        }
      }
      if (res.index) g.setIndex(new THREE.BufferAttribute(res.index, 1));
      if (onDone) onDone(mesh, res.cell);
      attachCellCull(mesh, school, res.cell, true);
    }
  } else {
    // Worker 不可用時退回主執行緒同步處理
    for (let i = 0; i < items.length; i++) {
      const { mesh, school, doIndex, onDone } = items[i];
      if (doIndex) indexGeometry(mesh.geometry);
      cellCull(mesh, school);
      if (onDone) onDone(mesh, null);
    }
  }
  if (release) releaseGeomPool();
}
// 散在全城的實例（標線、站牌等）：實例順序不動，只判斷整批是否都看不到。
export function trackInstances(mesh) {
  mesh.geometry.computeBoundingSphere();
  const group = GROUPS[0];
  const cells = new Map(), s = mesh.geometry.boundingSphere, m = new THREE.Matrix4(), c = new THREE.Vector3();
  const meshBox = new Float32Array([Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]);
  for (let i = 0; i < mesh.count; i++) {
    mesh.getMatrixAt(i, m);
    c.copy(s.center).applyMatrix4(m);
    const r = s.radius * m.getMaxScaleOnAxis(), key = keyAt(c.x, c.z);
    let b = cells.get(key);
    if (!b) cells.set(key, b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]);
    const coords = [c.x, c.y, c.z];
    for (let d = 0; d < 3; d++) {
      const lo = coords[d] - r, hi = coords[d] + r;
      if (lo < b[d]) b[d] = lo; if (hi > b[d + 3]) b[d + 3] = hi;
      if (lo < meshBox[d]) meshBox[d] = lo; if (hi > meshBox[d + 3]) meshBox[d + 3] = hi;
    }
  }
  const box = Float32Array.from([...cells.values()].flat()), ids = Int32Array.from([...cells.keys()], (key, i) => addToSquare(group, key, box, i * 6));
  centered(box);
  centered(meshBox);
  const slotVis = new Uint8Array(SLOTS);
  let last = 0;   // 上次看得到的那一格多半還看得到，先查它
  const restore = (si) => { mesh.visible = !!slotVis[si]; };
  const cull = (seen, _supSeen, si, all) => {
    const ms = classify(meshBox, 0);
    let vis = false;
    if (ms === 2) vis = true;
    else if (ms === 1) {
      if (seen[ids[last]] && !outside(box, last * 6)) vis = true;
      else {
        for (let i = 0; i < ids.length; i++) if (seen[ids[i]] && !outside(box, i * 6)) { last = i; vis = true; break; }
      }
    }
    if (!all) slotVis[si] = vis ? 1 : 0;
    return vis;
  };
  group.tracked.push({ mesh, cull, restore });
  return mesh;
}