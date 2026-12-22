// 靜態大網格的分格裁切：三角形依水平小格重排，每個鏡頭只送出視野內的格子。頂點與材質不變，畫面相同。
import * as THREE from '../lib/three.module.min.js';
import { packGeometry } from './geometry-pack.js';
import { parkAfterUpload, contextEpoch } from './geometry-park.js';

const planes = new Float64Array(42), tracked = [];
let multi, multiEpoch = -1;
// 全城共用的方格：先判斷整格看不看得到，各網格只需再細查看得到的格子
const SIZE = 48, squareOf = new Map(), squares = [];
let squareBox = null, seen = null;
// 每個鏡頭繪製前呼叫一次。整批都在視野外的網格直接不畫；all：首次全部送出，讓顯示卡先收好資料。
// school：駕訓班與市區不會同時出現，只裁切目前這一邊的網格。
export function prepareCells(frustum, all, school = false) {
  for (let i = 0; i < 6; i++) {
    const p = frustum.planes[i], n = p.normal;
    planes.set([n.x, n.y, n.z, Math.abs(n.x), Math.abs(n.y), Math.abs(n.z), p.constant + 0.05], i * 7);   // 留 5 公分給浮點誤差
  }
  if (!squareBox) { squareBox = centered(Float64Array.from(squares.flat())); seen = new Uint8Array(squares.length); }
  for (let i = 0; i < seen.length; i++) seen[i] = classify(squareBox, i * 6);
  for (let i = 0; i < tracked.length; i++) if (tracked[i].school === school) tracked[i].mesh.visible = tracked[i].cull() || all;
}
// 包圍盒從最小、最大值換成中心與半邊長，判斷視野時不必分正負
function centered(box) {
  for (let o = 0; o < box.length; o += 6) for (let d = 0; d < 3; d++) {
    const lo = box[o + d], hi = box[o + d + 3];
    box[o + d] = (lo + hi) / 2; box[o + d + 3] = (hi - lo) / 2;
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
function addToSquare(key, box, o) {
  let id = squareOf.get(key);
  if (id === undefined) { squareOf.set(key, id = squares.length); squares.push([Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]); }
  const s = squares[id];
  for (let d = 0; d < 3; d++) { s[d] = Math.min(s[d], box[o + d]); s[d + 3] = Math.max(s[d + 3], box[o + d + 3]); }
  squareBox = null;
  return id;
}
const keyAt = (x, z) => spread(Math.floor(x / SIZE) + 64) | spread(Math.floor(z / SIZE) + 64) << 1;
const GAP = 6000;   // 中間隔不到 2000 個三角形就併成一段。段數多會增加送出指令的 CPU 時間
const spread = (v) => { let r = 0; for (let i = 0; i < 12; i++) r |= (v >> i & 1) << i * 2; return r; };

// 三角形依方格重排。獨立成函式，重排前的索引和分格清單用完就釋放，不會被 cull 一直留著（全城約 10 MB）
function regroup(g) {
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
  const index = new src.constructor(src.length), start = new Int32Array(n), count = new Int32Array(n), box = new Float64Array(n * 6);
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
  });
  g.setIndex(new THREE.BufferAttribute(index, 1));
  const ids = Int32Array.from(keys, (key, i) => addToSquare(key, box, i * 6));
  centered(box);
  return { n, start, count, box, ids };
}
// 網格必須固定不動（座標就是世界座標）。首次繪製後 array 會清空，之後不能再讀頂點。
// school：駕訓班離開時會釋放顯示卡資料、下次再上傳，所以頂點要留在主記憶體。
export function cellCull(mesh, school = false) {
  const g = mesh.geometry;
  if (g.groups.length) return mesh;
  const { n, start, count, box, ids } = regroup(g);
  packGeometry(g);
  if (!school) parkAfterUpload(g);
  const starts = new Int32Array(n), counts = new Int32Array(n), offsets = new Int32Array(n), bytes = g.index.array.BYTES_PER_ELEMENT;
  let runs = 0;
  const cull = () => {
    runs = 0;
    for (let i = 0; i < n; i++) {
      const s = seen[ids[i]];
      if (s === 0 || s === 1 && outside(box, i * 6)) continue;
      const end = runs ? starts[runs - 1] + counts[runs - 1] : 0;
      if (runs && start[i] - end <= GAP) counts[runs - 1] = start[i] + count[i] - starts[runs - 1];
      else { starts[runs] = start[i]; counts[runs++] = count[i]; }
    }
    g.setDrawRange(runs ? starts[0] : 0, runs ? counts[0] : 0);
    return runs > 0;
  };
  tracked.push({ mesh, cull, school });
  // 第一段由 Three.js 畫。其餘沿用同一組著色器與頂點設定，一次送出。
  mesh.onAfterRender = (renderer) => {
    if (runs < 2) return;
    const gl = renderer.getContext(), type = bytes === 4 ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT;
    if (multiEpoch !== contextEpoch) { multiEpoch = contextEpoch; multi = gl.getExtension('WEBGL_multi_draw'); }
    let total = 0;
    for (let i = 1; i < runs; i++) { total += counts[i]; offsets[i] = starts[i] * bytes; }
    if (multi) multi.multiDrawElementsWEBGL(gl.TRIANGLES, counts, 1, type, offsets, 1, runs - 1);
    else for (let i = 1; i < runs; i++) gl.drawElements(gl.TRIANGLES, counts[i], type, offsets[i]);
    renderer.info.update(total, gl.TRIANGLES, 1);
  };
  return mesh;
}
// 散在全城的實例（標線、號誌、站牌）：實例順序不動，只判斷整批是否都看不到。
export function trackInstances(mesh) {
  mesh.geometry.computeBoundingSphere();
  const cells = new Map(), s = mesh.geometry.boundingSphere, m = new THREE.Matrix4(), c = new THREE.Vector3();
  for (let i = 0; i < mesh.count; i++) {
    mesh.getMatrixAt(i, m);
    c.copy(s.center).applyMatrix4(m);
    const r = s.radius * m.getMaxScaleOnAxis(), key = keyAt(c.x, c.z);
    let b = cells.get(key);
    if (!b) cells.set(key, b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]);
    [c.x, c.y, c.z].forEach((v, d) => { b[d] = Math.min(b[d], v - r); b[d + 3] = Math.max(b[d + 3], v + r); });
  }
  const box = Float64Array.from([...cells.values()].flat()), ids = [...cells.keys()].map((key, i) => addToSquare(key, box, i * 6));
  centered(box);
  let last = 0;   // 上次看得到的那一格多半還看得到，先查它
  const cull = () => {
    if (!outside(box, last)) return true;
    for (let i = 0; i < ids.length; i++) if (seen[ids[i]] && !outside(box, i * 6)) { last = i * 6; return true; }
    return false;
  };
  tracked.push({ mesh, cull, school: false });
  return mesh;
}