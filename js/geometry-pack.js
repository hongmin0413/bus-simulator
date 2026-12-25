// 幾何資料的壓縮：共用重複頂點、把顏色和法線換成較小的整數格式。座標不動，省主記憶體和顯示記憶體。
import * as THREE from '../lib/three.module.min.js';

// 兩個頂點的某個屬性是否相同；0 與 -0 位元不同但算相同
function equal(v, a, b, size) {
  for (const end = a + size; a < end; a++, b++) { const x = v[a], y = v[b]; if (x !== y && ((x | y) << 1) !== 0) return false; }
  return true;
}
function pick(from, to, first, count, size) {
  if (size === 3) {
    for (let i = 0, at = 0; i < count; i++, at += 3) {
      const s = first[i] * 3;
      to[at] = from[s]; to[at + 1] = from[s + 1]; to[at + 2] = from[s + 2];
    }
  } else if (size === 2) {
    for (let i = 0, at = 0; i < count; i++, at += 2) {
      const s = first[i] * 2;
      to[at] = from[s]; to[at + 1] = from[s + 1];
    }
  } else if (size === 1) {
    for (let i = 0; i < count; i++) to[i] = from[first[i]];
  } else {
    for (let i = 0, at = 0; i < count; i++) for (let c = 0, s = first[i] * size; c < size; c++) to[at++] = from[s + c];
  }
}

// 合併、烘焙完成後才壓成索引網格。保留三角形順序與 drawRange；法線、顏色、染色槽、骨架等也完全相同才共用。
// 同一個面相鄰的三角形重複最多。小表格只記最近的頂點，雜湊碰撞只會少共用，不會合錯。
export function indexGeometry(g) {
  const position = g.attributes.position, n = position.count;
  if (g.index || n < 96) return g;
  const attrs = Object.values(g.attributes);
  if (attrs.some(a => a.isInterleavedBufferAttribute || a.isInstancedBufferAttribute || a.count !== n)) return g;
  const bits = new Uint32Array(position.array.buffer, position.array.byteOffset, n * 3);
  const slots = n > 65535 ? 16 : 12, shift = 32 - slots, recent = new Int32Array(1 << slots).fill(-1);   // 大網格用大表格，山坡路的共用頂點才找得到
  const indices = n > 65535 ? new Uint32Array(n) : new Uint16Array(n);
  // 一律用同一種陣列（位元內容）比對與複製，引擎才能最佳化；其他型別先轉成浮點數再比
  const otherViews = [], otherSizes = [];
  for (let k = 0; k < attrs.length; k++) {
    const a = attrs[k];
    if (a === position) continue;
    const f = a.array instanceof Float32Array ? a.array : Float32Array.from(a.array);
    otherViews.push(new Uint32Array(f.buffer, f.byteOffset, f.length));
    otherSizes.push(a.itemSize);
  }
  const oKinds = otherViews.length, first = new Uint32Array(n);   // first：保留下來的頂點原本是第幾個
  let count = 0;
  for (let i = 0, p = 0; i < n; i++, p += 3) {
    const b0 = bits[p], b1 = bits[p + 1], b2 = bits[p + 2];
    // 讓三軸正負號落在不同位元，對稱方塊的八個角才不會全擠在兩個桶裡。
    const key = (Math.imul(b0, 73856093) ^ Math.imul(b1 >>> 1, 19349663) ^ Math.imul(b2 >>> 2, 83492791)) >>> shift;
    const j = recent[key];
    let same = false;
    if (j >= 0) {
      const jp = j * 3;
      const q0 = bits[jp], q1 = bits[jp + 1], q2 = bits[jp + 2];
      if ((b0 === q0 || ((b0 | q0) << 1) === 0) &&
          (b1 === q1 || ((b1 | q1) << 1) === 0) &&
          (b2 === q2 || ((b2 | q2) << 1) === 0)) {
        same = true;
        for (let k = 0; k < oKinds; k++) {
          const v = otherViews[k], sz = otherSizes[k];
          let a = i * sz, b = j * sz;
          if (sz === 3) {
            const x0 = v[a], y0 = v[b], x1 = v[a + 1], y1 = v[b + 1], x2 = v[a + 2], y2 = v[b + 2];
            if ((x0 !== y0 && ((x0 | y0) << 1) !== 0) || (x1 !== y1 && ((x1 | y1) << 1) !== 0) || (x2 !== y2 && ((x2 | y2) << 1) !== 0)) { same = false; break; }
          } else if (sz === 2) {
            const x0 = v[a], y0 = v[b], x1 = v[a + 1], y1 = v[b + 1];
            if ((x0 !== y0 && ((x0 | y0) << 1) !== 0) || (x1 !== y1 && ((x1 | y1) << 1) !== 0)) { same = false; break; }
          } else if (sz === 1) {
            const x0 = v[a], y0 = v[b];
            if (x0 !== y0 && ((x0 | y0) << 1) !== 0) { same = false; break; }
          } else if (!equal(v, a, b, sz)) { same = false; break; }
        }
      }
    }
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