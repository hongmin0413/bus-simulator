// 幾何資料的壓縮：共用重複頂點、把顏色和法線換成較小的整數格式。座標不動，省主記憶體和顯示記憶體。
import * as THREE from '../lib/three.module.min.js';

// 兩個頂點的某個屬性是否相同；0 與 -0 位元不同但算相同
function equal(v, a, b, size) {
  for (const end = a + size; a < end; a++, b++) { const x = v[a], y = v[b]; if (x !== y && ((x | y) << 1) !== 0) return false; }
  return true;
}
function pick(from, to, first, count, size) {
  for (let i = 0, at = 0; i < count; i++) for (let c = 0, s = first[i] * size; c < size; c++) to[at++] = from[s + c];
}

// 合併、烘焙完成後才壓成索引網格。保留三角形順序與 drawRange；法線、顏色、染色槽、骨架等也完全相同才共用。
// 同一個面相鄰的三角形重複最多。小表格只記最近的頂點，雜湊碰撞只會少共用，不會合錯。
export function indexGeometry(g) {
  const position = g.attributes.position, n = position.count;
  if (g.index || n < 96) return g;
  const attrs = Object.values(g.attributes);
  if (attrs.some(a => a.isInterleavedBufferAttribute || a.isInstancedBufferAttribute || a.count !== n)) return g;
  const bits = new Uint32Array(position.array.buffer, position.array.byteOffset, n * 3);
  const slots = n > 65535 ? 16 : 12, recent = new Int32Array(1 << slots).fill(-1);   // 大網格用大表格，山坡路的共用頂點才找得到
  const indices = n > 65535 ? new Uint32Array(n) : new Uint16Array(n);
  // 一律用同一種陣列（位元內容）比對與複製，引擎才能最佳化；其他型別先轉成浮點數再比
  const views = attrs.map(({ array }) => { const f = array instanceof Float32Array ? array : Float32Array.from(array); return new Uint32Array(f.buffer, f.byteOffset, f.length); });
  const sizes = attrs.map(a => a.itemSize), kinds = attrs.length, first = new Uint32Array(n);   // first：保留下來的頂點原本是第幾個
  let count = 0;
  for (let i = 0; i < n; i++) {
    const p = i * 3;
    // 讓三軸正負號落在不同位元，對稱方塊的八個角才不會全擠在兩個桶裡。
    const key = (Math.imul(bits[p], 73856093) ^ Math.imul(bits[p + 1] >>> 1, 19349663) ^ Math.imul(bits[p + 2] >>> 2, 83492791)) >>> 32 - slots;
    const j = recent[key];
    let same = j >= 0;
    for (let k = 0; same && k < kinds; k++) same = equal(views[k], i * sizes[k], j * sizes[k], sizes[k]);
    if (same) indices[i] = indices[j]; else { first[count] = i; indices[i] = count++; }
    recent[key] = i;
  }
  if (count === n) return g;
  for (const name in g.attributes) {
    const { itemSize, array, normalized } = g.attributes[name], packed = new array.constructor(count * itemSize);
    if (array instanceof Float32Array) pick(new Uint32Array(array.buffer, array.byteOffset, array.length), new Uint32Array(packed.buffer), first, count, itemSize);
    else pick(array, packed, first, count, itemSize);
    g.setAttribute(name, new THREE.BufferAttribute(packed, itemSize, normalized));
  }
  g.setIndex(new THREE.BufferAttribute(n > 65535 && count <= 65535 ? new Uint16Array(indices) : indices, 1));
  return g;
}

// 每個頂點補滿 4 個分量，位址對齊 4 位元組，顯示卡才不必再轉一次格式
function narrow(attribute, Type, scale) {
  const { array, itemSize, count } = attribute, out = new Type(count * 4);
  for (let i = 0; i < count; i++) for (let c = 0; c < itemSize; c++) out[i * 4 + c] = Math.round(array[i * itemSize + c] * scale);
  return new THREE.InterleavedBufferAttribute(new THREE.InterleavedBuffer(out, 4), itemSize, 0, true);
}
const within = (array, lo) => { for (let i = 0; i < array.length; i++) if (!(array[i] >= lo && array[i] <= 1)) return false; return true; };
const binary = (array) => { for (let i = 0; i < array.length; i++) if (array[i] !== 0 && array[i] !== 1) return false; return true; };
// 網格完成後最後才呼叫：之後不可再合併或直接改 array。顏色、法線 16 位元（誤差遠小於螢幕一階），只有 0 與 1 的貼圖座標 8 位元（沒有誤差）。
export function packGeometry(g) {
  const pack = (name, size, test, Type, scale) => {
    const a = g.attributes[name];
    if (a?.array instanceof Float32Array && !a.isInterleavedBufferAttribute && !a.isInstancedBufferAttribute && a.usage === THREE.StaticDrawUsage && a.itemSize === size && test(a.array)) g.setAttribute(name, narrow(a, Type, scale));
  };
  pack('color', 3, a => within(a, 0), Uint16Array, 65535);
  pack('normal', 3, a => within(a, -1), Int16Array, 32767);
  pack('uv', 2, binary, Uint8Array, 255);
  return g;
}
export function packMerged(root) {
  root.traverse((o) => { if (o.geometry?.userData.merged) packGeometry(o.geometry); });
}