// 靜態大網格的分格裁切：三角形依水平小格重排，每個鏡頭只送出視野內的格子。頂點與材質不變，畫面相同。
import * as THREE from '../lib/three.module.min.js';
import { indexGeometry, packGeometry } from './geometry-pack.js';
import { parkAfterUpload, contextEpoch } from './geometry-park.js';
import { runGeomBatch, releaseGeomPool } from './geom-cache.js';

const planes = new Float32Array(42);
let multi = null, multiEpoch = -1, hasMulti = true;
let fbBuf = null, fbEpoch = -1, fbU32 = new Uint32Array(0), fbU16 = new Uint16Array(0), fbCapBytes = 0;

// 兩組完全分離的方格與網格列表：0 = 市區、1 = 駕訓班（駕訓班不再掃描全城 48 m 方格）
const SIZE = 48;
const makeGroup = () => ({
  squareOf: new Map(), squares: [], squareBox: null, seen: null,
  superBox: null, superStart: null, superEnd: null, superChildren: null, superCount: 0,
  tracked: [], dirty: false,
});
const GROUPS = [makeGroup(), makeGroup()];

export function initCells(gl) {
  multiEpoch = contextEpoch;
  multi = gl?.getExtension?.('WEBGL_multi_draw') ?? null;
  hasMulti = !!multi;
}

function rebuildGroup(g) {
  g.dirty = false;
  const n = g.squares.length;
  const sq = new Float32Array(n * 6);
  const superMap = new Map();
  for (let i = 0; i < n; i++) {
    const s = g.squares[i], o = i * 6;
    sq[o] = (s[0] + s[3]) * 0.5; sq[o + 1] = (s[1] + s[4]) * 0.5; sq[o + 2] = (s[2] + s[5]) * 0.5;
    sq[o + 3] = (s[3] - s[0]) * 0.5; sq[o + 4] = (s[4] - s[1]) * 0.5; sq[o + 5] = (s[5] - s[2]) * 0.5;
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
  let si = 0, ci = 0;
  for (const sup of superMap.values()) {
    const b = sup.box, o = si * 6;
    sBox[o] = (b[0] + b[3]) * 0.5; sBox[o + 1] = (b[1] + b[4]) * 0.5; sBox[o + 2] = (b[2] + b[5]) * 0.5;
    sBox[o + 3] = (b[3] - b[0]) * 0.5; sBox[o + 4] = (b[4] - b[1]) * 0.5; sBox[o + 5] = (b[5] - b[2]) * 0.5;
    sStart[si] = ci;
    const list = sup.list;
    for (let k = 0; k < list.length; k++) sChild[ci++] = list[k];
    sEnd[si] = ci;
    si++;
  }
  g.superBox = sBox; g.superStart = sStart; g.superEnd = sEnd; g.superChildren = sChild; g.superCount = sc;
}

// 每個鏡頭繪製前呼叫一次。整批都在視野外的網格直接不畫；all：首次全部送出，讓顯示卡先收好資料。
// school：駕訓班與市區不會同時出現，只裁切目前這一邊的網格。
export function prepareCells(frustum, all, school = false) {
  const g = GROUPS[school ? 1 : 0];
  const tracked = g.tracked;
  if (!tracked.length) return;
  const fp = frustum.planes;
  for (let i = 0, o = 0; i < 6; i++, o += 7) {
    const p = fp[i], n = p.normal, nx = n.x, ny = n.y, nz = n.z;
    planes[o] = nx; planes[o + 1] = ny; planes[o + 2] = nz;
    planes[o + 3] = nx < 0 ? -nx : nx; planes[o + 4] = ny < 0 ? -ny : ny; planes[o + 5] = nz < 0 ? -nz : nz;
    planes[o + 6] = p.constant + 0.05;   // 留 5 公分給浮點誤差
  }
  if (g.dirty || !g.squareBox) rebuildGroup(g);
  const seen = g.seen, sqBox = g.squareBox, supBox = g.superBox;
  const sStart = g.superStart, sEnd = g.superEnd, sChild = g.superChildren, sc = g.superCount;
  // 兩級階層剔除：先判 192 m 超級格（4×4 個 48 m 方格），全外或全內直接整塊跳過子格檢測
  for (let s = 0; s < sc; s++) {
    const st = classify(supBox, s * 6), a = sStart[s], b = sEnd[s];
    if (st === 1) {
      for (let k = a; k < b; k++) { const id = sChild[k]; seen[id] = classify(sqBox, id * 6); }
    } else {
      for (let k = a; k < b; k++) seen[sChild[k]] = st;
    }
  }
  for (let i = 0; i < tracked.length; i++) {
    const t = tracked[i];
    t.mesh.visible = t.cull(seen) || all;
  }
}

// 包圍盒從最小、最大值換成中心與半邊長，判斷視野時不必分正負
function centered(box) {
  for (let o = 0; o < box.length; o += 6) for (let d = 0; d < 3; d++) {
    const lo = box[o + d], hi = box[o + d + 3];
    box[o + d] = (lo + hi) * 0.5; box[o + d + 3] = (hi - lo) * 0.5;
  }
  return box;
}
function outside(box, o) {
  const x = box[o], y = box[o + 1], z = box[o + 2], w = box[o + 3], h = box[o + 4], l = box[o + 5], q = planes;
  for (let p = 0; p < 42; p += 7) if (q[p] * x + q[p + 1] * y + q[p + 2] * z + q[p + 3] * w + q[p + 4] * h + q[p + 5] * l + q[p + 6] < 0) return true;
  return false;
}
// 0 整格在視野外、1 跨在邊上、2 整格在視野內（裡面的東西不必再細查）
function classify(box, o) {
  const x = box[o], y = box[o + 1], z = box[o + 2], w = box[o + 3], h = box[o + 4], l = box[o + 5], q = planes;
  let state = 2;
  for (let p = 0; p < 42; p += 7) {
    const d = q[p] * x + q[p + 1] * y + q[p + 2] * z + q[p + 6], r = q[p + 3] * w + q[p + 4] * h + q[p + 5] * l;
    if (d + r < 0) return 0;
    if (d - r < 0) state = 1;
  }
  return state;
}

const spread = (v) => { let r = 0; for (let i = 0; i < 12; i++) r |= (v >> i & 1) << i * 2; return r; };
const unspread = (v) => { let r = 0; for (let i = 0; i < 12; i++) r |= ((v >> (i * 2)) & 1) << i; return r; };
const keyAt = (x, z) => spread(Math.floor(x / SIZE) + 64) | spread(Math.floor(z / SIZE) + 64) << 1;
const superKeyOf = (key) => ((unspread(key) >> 2) << 12) | (unspread(key >> 1) >> 2);
const GAP = 6000;   // 中間隔不到 2000 個三角形就併成一段。段數多會增加送出指令的 CPU 時間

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
  return { n, start, count, box, ids, meshBox, totalCount: index.length };
}

function drawFallbackBatched(gl, rawIndex, starts, counts, runs, bytes, total, type) {
  if (fbEpoch !== contextEpoch || !fbBuf) {
    fbEpoch = contextEpoch;
    fbBuf = gl.createBuffer();
    fbCapBytes = 0;
  }
  const needBytes = total * bytes;
  let view;
  if (bytes === 4) {
    if (fbU32.length < total) fbU32 = new Uint32Array(Math.max(total, fbU32.length * 2, 4096));
    let dst = 0;
    for (let i = 1; i < runs; i++) {
      const s = starts[i], c = counts[i];
      fbU32.set(rawIndex.subarray(s, s + c), dst);
      dst += c;
    }
    view = fbU32.subarray(0, total);
  } else {
    if (fbU16.length < total) fbU16 = new Uint16Array(Math.max(total, fbU16.length * 2, 4096));
    let dst = 0;
    for (let i = 1; i < runs; i++) {
      const s = starts[i], c = counts[i];
      fbU16.set(rawIndex.subarray(s, s + c), dst);
      dst += c;
    }
    view = fbU16.subarray(0, total);
  }
  const prev = gl.getParameter(gl.ELEMENT_ARRAY_BUFFER_BINDING);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, fbBuf);
  if (needBytes > fbCapBytes) {
    fbCapBytes = Math.max(needBytes, fbCapBytes * 2, 16384);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, fbCapBytes, gl.DYNAMIC_DRAW);
  }
  gl.bufferSubData(gl.ELEMENT_ARRAY_BUFFER, 0, view);
  gl.drawElements(gl.TRIANGLES, total, type, 0);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, prev);
}

// 網格必須固定不動（座標就是世界座標）。首次繪製後 array 會清空，之後不能再讀頂點。
// school：駕訓班離開時會釋放顯示卡資料、下次再上傳，所以頂點要留在主記憶體。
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
  const rawIndex = !hasMulti ? g.index.array : null;
  if (!school) {
    if (hasMulti) parkAfterUpload(g);
    else {
      // 裝置不支援 WEBGL_multi_draw 時保留索引供單次合併繪製，僅壓縮頂點屬性
      const savedIndex = g.index;
      g.index = null;
      parkAfterUpload(g);
      g.index = savedIndex;
    }
  }
  const starts = new Int32Array(n), counts = new Int32Array(n), offsets = new Int32Array(n), bytes = g.index.array.BYTES_PER_ELEMENT;
  let runs = 0;
  const cull = (seen) => {
    const ms = classify(meshBox, 0);
    if (ms === 0) { runs = 0; g.setDrawRange(0, 0); return false; }
    if (ms === 2) { runs = 1; starts[0] = 0; counts[0] = totalCount; g.setDrawRange(0, totalCount); return true; }
    runs = 0;
    for (let i = 0; i < n; i++) {
      const s = seen[ids[i]];
      if (s === 0 || (s === 1 && outside(box, i * 6))) continue;
      const end = runs ? starts[runs - 1] + counts[runs - 1] : 0;
      if (runs && start[i] - end <= GAP) counts[runs - 1] = start[i] + count[i] - starts[runs - 1];
      else { starts[runs] = start[i]; counts[runs++] = count[i]; }
    }
    g.setDrawRange(runs ? starts[0] : 0, runs ? counts[0] : 0);
    return runs > 0;
  };
  group.tracked.push({ mesh, cull });
  // 第一段由 Three.js 畫。其餘沿用同一組著色器與頂點設定，一次送出。
  mesh.onAfterRender = (renderer) => {
    if (runs < 2) return;
    const gl = renderer.getContext(), type = bytes === 4 ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT;
    if (multiEpoch !== contextEpoch) { multiEpoch = contextEpoch; multi = gl.getExtension('WEBGL_multi_draw'); hasMulti = !!multi; }
    let total = 0;
    for (let i = 1; i < runs; i++) { total += counts[i]; offsets[i] = starts[i] * bytes; }
    if (multi) multi.multiDrawElementsWEBGL(gl.TRIANGLES, counts, 1, type, offsets, 1, runs - 1);
    else if (rawIndex && rawIndex.length) drawFallbackBatched(gl, rawIndex, starts, counts, runs, bytes, total, type);
    else for (let i = 1; i < runs; i++) gl.drawElements(gl.TRIANGLES, counts[i], type, offsets[i]);
    renderer.info.update(total, gl.TRIANGLES, 1);
  };
  return mesh;
}

export function cellCull(mesh, school = false) {
  const g = mesh.geometry;
  if (g.groups.length) return mesh;
  const group = GROUPS[school ? 1 : 0];
  const { n, start, count, box, ids, meshBox, totalCount } = regroup(g, group);
  packGeometry(g);
  const rawIndex = !hasMulti ? g.index.array : null;
  if (!school) {
    if (hasMulti) parkAfterUpload(g);
    else {
      // 裝置不支援 WEBGL_multi_draw 時保留索引供單次合併繪製，僅壓縮頂點屬性
      const savedIndex = g.index;
      g.index = null;
      parkAfterUpload(g);
      g.index = savedIndex;
    }
  }
  const starts = new Int32Array(n), counts = new Int32Array(n), offsets = new Int32Array(n), bytes = g.index.array.BYTES_PER_ELEMENT;
  let runs = 0;
  const cull = (seen) => {
    const ms = classify(meshBox, 0);
    if (ms === 0) { runs = 0; g.setDrawRange(0, 0); return false; }
    if (ms === 2) { runs = 1; starts[0] = 0; counts[0] = totalCount; g.setDrawRange(0, totalCount); return true; }
    runs = 0;
    for (let i = 0; i < n; i++) {
      const s = seen[ids[i]];
      if (s === 0 || (s === 1 && outside(box, i * 6))) continue;
      const end = runs ? starts[runs - 1] + counts[runs - 1] : 0;
      if (runs && start[i] - end <= GAP) counts[runs - 1] = start[i] + count[i] - starts[runs - 1];
      else { starts[runs] = start[i]; counts[runs++] = count[i]; }
    }
    g.setDrawRange(runs ? starts[0] : 0, runs ? counts[0] : 0);
    return runs > 0;
  };
  group.tracked.push({ mesh, cull });
  // 第一段由 Three.js 畫。其餘沿用同一組著色器與頂點設定，一次送出。
  mesh.onAfterRender = (renderer) => {
    if (runs < 2) return;
    const gl = renderer.getContext(), type = bytes === 4 ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT;
    if (multiEpoch !== contextEpoch) { multiEpoch = contextEpoch; multi = gl.getExtension('WEBGL_multi_draw'); hasMulti = !!multi; }
    let total = 0;
    for (let i = 1; i < runs; i++) { total += counts[i]; offsets[i] = starts[i] * bytes; }
    if (multi) multi.multiDrawElementsWEBGL(gl.TRIANGLES, counts, 1, type, offsets, 1, runs - 1);
    else if (rawIndex && rawIndex.length) drawFallbackBatched(gl, rawIndex, starts, counts, runs, bytes, total, type);
    else for (let i = 1; i < runs; i++) gl.drawElements(gl.TRIANGLES, counts[i], type, offsets[i]);
    renderer.info.update(total, gl.TRIANGLES, 1);
  };
  return mesh;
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
// 散在全城的實例（標線、號誌、站牌）：實例順序不動，只判斷整批是否都看不到。
export function trackInstances(mesh) {
  mesh.geometry.computeBoundingSphere();
  const group = GROUPS[0];
  const cells = new Map(), s = mesh.geometry.boundingSphere, m = new THREE.Matrix4(), c = new THREE.Vector3();
  for (let i = 0; i < mesh.count; i++) {
    mesh.getMatrixAt(i, m);
    c.copy(s.center).applyMatrix4(m);
    const r = s.radius * m.getMaxScaleOnAxis(), key = keyAt(c.x, c.z);
    let b = cells.get(key);
    if (!b) cells.set(key, b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]);
    [c.x, c.y, c.z].forEach((v, d) => { b[d] = Math.min(b[d], v - r); b[d + 3] = Math.max(b[d + 3], v + r); });
  }
  const box = Float32Array.from([...cells.values()].flat()), ids = Int32Array.from([...cells.keys()], (key, i) => addToSquare(group, key, box, i * 6));
  centered(box);
  let last = 0;   // 上次看得到的那一格多半還看得到，先查它
  const cull = (seen) => {
    if (seen[ids[last]] && !outside(box, last * 6)) return true;
    for (let i = 0; i < ids.length; i++) if (seen[ids[i]] && !outside(box, i * 6)) { last = i; return true; }
    return false;
  };
  group.tracked.push({ mesh, cull });
  return mesh;
}