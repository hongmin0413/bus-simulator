// 幾何建置背景執行緒：平行執行頂點去重索引（indexGeometry）、屬性壓縮（packGeometry）與 48 m 分格重排（regroup），零 Three.js 相依
const SIZE = 48;

function equal(v, a, b, size) {
  for (const end = a + size; a < end; a++, b++) {
    const x = v[a], y = v[b];
    if (x !== y && ((x | y) << 1) !== 0) return false;
  }
  return true;
}

function pick(from, to, first, count, size) {
  for (let i = 0, at = 0; i < count; i++) {
    for (let c = 0, s = first[i] * size; c < size; c++) to[at++] = from[s + c];
  }
}

function indexAttrs(attrs, index) {
  const posAttr = attrs.position;
  const n = posAttr.array.length / posAttr.itemSize;
  if (index || n < 96) return { attrs, index };
  const list = Object.values(attrs);
  if (list.some((a) => a.interleaved || (a.array.length / a.itemSize) !== n)) return { attrs, index };
  const bits = new Uint32Array(posAttr.array.buffer, posAttr.array.byteOffset, n * 3);
  const slots = n > 65535 ? 16 : 12;
  const recent = new Int32Array(1 << slots).fill(-1);
  const indices = n > 65535 ? new Uint32Array(n) : new Uint16Array(n);
  const views = list.map(({ array }) => {
    const f = array instanceof Float32Array ? array : Float32Array.from(array);
    return new Uint32Array(f.buffer, f.byteOffset, f.length);
  });
  const sizes = list.map((a) => a.itemSize), kinds = list.length;
  const first = new Uint32Array(n);
  let count = 0;
  for (let i = 0; i < n; i++) {
    const p = i * 3;
    const key = (Math.imul(bits[p], 73856093) ^ Math.imul(bits[p + 1] >>> 1, 19349663) ^ Math.imul(bits[p + 2] >>> 2, 83492791)) >>> (32 - slots);
    const j = recent[key];
    let same = j >= 0;
    for (let k = 0; same && k < kinds; k++) same = equal(views[k], i * sizes[k], j * sizes[k], sizes[k]);
    if (same) indices[i] = indices[j];
    else { first[count] = i; indices[i] = count++; }
    recent[key] = i;
  }
  if (count === n) return { attrs, index: null };
  const outAttrs = {};
  for (const name in attrs) {
    const a = attrs[name], { itemSize, array, normalized } = a;
    const packed = new array.constructor(count * itemSize);
    if (array instanceof Float32Array) {
      pick(new Uint32Array(array.buffer, array.byteOffset, array.length), new Uint32Array(packed.buffer), first, count, itemSize);
    } else {
      pick(array, packed, first, count, itemSize);
    }
    outAttrs[name] = { array: packed, itemSize, normalized: !!normalized, interleaved: false };
  }
  const outIdx = n > 65535 && count <= 65535 ? new Uint16Array(indices) : indices;
  return { attrs: outAttrs, index: outIdx };
}

const within = (array, lo) => { for (let i = 0; i < array.length; i++) if (!(array[i] >= lo && array[i] <= 1)) return false; return true; };
const binary = (array) => { for (let i = 0; i < array.length; i++) if (array[i] !== 0 && array[i] !== 1) return false; return true; };

function narrowAttr(a, Type, scale) {
  const { array, itemSize } = a, count = array.length / itemSize;
  const out = new Type(count * 4);
  for (let i = 0; i < count; i++) {
    for (let c = 0; c < itemSize; c++) out[i * 4 + c] = Math.round(array[i * itemSize + c] * scale);
  }
  return { array: out, itemSize, stride: 4, offset: 0, normalized: true, interleaved: true };
}

function packAttrs(attrs) {
  const tryPack = (name, size, test, Type, scale) => {
    const a = attrs[name];
    if (a && !a.interleaved && a.array instanceof Float32Array && a.itemSize === size && test(a.array)) {
      attrs[name] = narrowAttr(a, Type, scale);
    }
  };
  tryPack('color', 3, (a) => within(a, 0), Uint16Array, 65535);
  tryPack('normal', 3, (a) => within(a, -1), Int16Array, 32767);
  tryPack('uv', 2, binary, Uint8Array, 255);
  return attrs;
}

const spread = (v) => { let r = 0; for (let i = 0; i < 12; i++) r |= ((v >> i) & 1) << (i * 2); return r; };
const keyAt = (x, z) => spread(Math.floor(x / SIZE) + 64) | (spread(Math.floor(z / SIZE) + 64) << 1);

function regroupMesh(pos, srcIdx) {
  const vCount = pos.length / 3;
  const src = srcIdx || Uint32Array.from({ length: vCount }, (_, i) => i);
  const cells = new Map();
  for (let t = 0; t < src.length; t += 3) {
    const a = src[t] * 3, b = src[t + 1] * 3, c = src[t + 2] * 3;
    const key = keyAt((pos[a] + pos[b] + pos[c]) / 3, (pos[a + 2] + pos[b + 2] + pos[c + 2]) / 3);
    const list = cells.get(key);
    if (list) list.push(t);
    else cells.set(key, [t]);
  }
  const keys = [...cells.keys()].sort((a, b) => a - b), n = keys.length;
  const index = new src.constructor(src.length);
  const start = new Int32Array(n), count = new Int32Array(n);
  const box = new Float32Array(n * 6);
  const meshBox = new Float32Array([Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]);
  let at = 0;
  for (let i = 0; i < n; i++) {
    const key = keys[i], o = i * 6, list = cells.get(key);
    box[o] = box[o + 1] = box[o + 2] = Infinity;
    box[o + 3] = box[o + 4] = box[o + 5] = -Infinity;
    start[i] = at; count[i] = list.length * 3;
    for (let li = 0; li < list.length; li++) {
      const t = list[li];
      for (let k = 0; k < 3; k++) {
        const v = src[t + k];
        index[at++] = v;
        const p = v * 3;
        const vx = pos[p], vy = pos[p + 1], vz = pos[p + 2];
        if (vx < box[o]) box[o] = vx; if (vx > box[o + 3]) box[o + 3] = vx;
        if (vy < box[o + 1]) box[o + 1] = vy; if (vy > box[o + 4]) box[o + 4] = vy;
        if (vz < box[o + 2]) box[o + 2] = vz; if (vz > box[o + 5]) box[o + 5] = vz;
      }
    }
    for (let d = 0; d < 3; d++) {
      if (box[o + d] < meshBox[d]) meshBox[d] = box[o + d];
      if (box[o + 3 + d] > meshBox[3 + d]) meshBox[3 + d] = box[o + 3 + d];
    }
  }
  const keyArr = Int32Array.from(keys);
  return { index, n, keys: keyArr, start, count, box, meshBox, totalCount: index.length };
}

self.onmessage = ({ data }) => {
  const { id, attrs: inAttrs, index: inIdx, doIndex, doPack, doRegroup } = data;
  try {
    let attrs = inAttrs, index = inIdx;
    if (doIndex) {
      const res = indexAttrs(attrs, index);
      attrs = res.attrs; index = res.index;
    }
    let cell = null;
    if (doRegroup) {
      cell = regroupMesh(attrs.position.array, index);
      index = cell.index;
      delete cell.index;
    }
    if (doPack) attrs = packAttrs(attrs);
    const xfer = [];
    const seen = new Set();
    const pushBuf = (arr) => {
      if (arr?.buffer && !seen.has(arr.buffer)) { seen.add(arr.buffer); xfer.push(arr.buffer); }
    };
    for (const k in attrs) pushBuf(attrs[k].array);
    pushBuf(index);
    if (cell) {
      pushBuf(cell.keys); pushBuf(cell.start); pushBuf(cell.count);
      pushBuf(cell.box); pushBuf(cell.meshBox);
    }
    postMessage({ id, attrs, index, cell }, xfer);
  } catch (err) {
    postMessage({ id, error: String(err?.message ?? err) });
  }
};