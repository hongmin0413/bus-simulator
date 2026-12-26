// 幾何二進位 IndexedDB 快取與多執行緒平行建置 Worker Pool（免 SharedArrayBuffer，異常或無痕模式自動優雅降級）
import * as THREE from '../lib/three.module.min.js';

export const CACHE_VER = 'p3c-v22';
export const isSeededRandom = !String(Math.random).includes('[native code]');

const DB_NAME = 'bus-sim-geom-cache';
const STORE = 'entries';
let dbPromise = null, dbReady = null, dbFailed = false;

export function openGeomCache() {
  if (dbReady) return Promise.resolve(dbReady);
  if (dbFailed || typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    let settled = false;
    const done = (val, permanent = false) => {
      if (val) dbReady = val;
      if (!settled) {
        settled = true;
        if (!val) {
          if (permanent) dbFailed = true;
          else dbPromise = null;   // 超時不永久停用，後續可再試
        }
        resolve(val);
      }
    };
    const timer = setTimeout(() => done(null, false), 1500);
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
      };
      req.onsuccess = () => { clearTimeout(timer); done(req.result, false); };
      req.onerror = () => { clearTimeout(timer); done(null, true); };
      req.onblocked = () => { clearTimeout(timer); done(null, false); };
    } catch { clearTimeout(timer); done(null, true); }
  });
  return dbPromise;
}
openGeomCache();

export async function cacheGet(key) {
  const db = await openGeomCache();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE, 'readonly');
      const req = tx.objectStore(STORE).get(CACHE_VER + ':' + key);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => resolve(null);
    } catch { resolve(null); }
  });
}

export function cachePut(key, value) {
  const write = () => openGeomCache().then((db) => {
    if (!db) return;
    try {
      const val = typeof value === 'function' ? value() : value;
      if (!val) return;
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(val, CACHE_VER + ':' + key);
    } catch { /* 容量不足或無痕模式直接忽略 */ }
  });
  if (typeof requestIdleCallback === 'function') requestIdleCallback(write, { timeout: 3000 });
  else setTimeout(write, 800);
}

// ── 扁平單一 ArrayBuffer 打包器（消除 IndexedDB 數千個巢狀 JS 物件結構化複製開銷）──
const TYPED_CTORS = [Float32Array, Uint32Array, Int32Array, Uint16Array, Int16Array, Uint8Array, Uint8ClampedArray];
const ctorId = (arr) => TYPED_CTORS.findIndex((C) => arr instanceof C);

export function createBlobPacker() {
  const chunks = [];
  let bytes = 0;
  return {
    add(arr) {
      if (!arr) return null;
      const tid = ctorId(arr);
      if (tid < 0) return null;
      const pad = (4 - (bytes & 3)) & 3;
      bytes += pad;
      const offset = bytes;
      chunks.push({ pad, view: new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength) });
      bytes += arr.byteLength;
      return [tid, offset, arr.length];
    },
    finish() {
      const out = new Uint8Array(bytes);
      let pos = 0;
      for (let i = 0; i < chunks.length; i++) {
        pos += chunks[i].pad;
        out.set(chunks[i].view, pos);
        pos += chunks[i].view.byteLength;
      }
      return out.buffer;
    },
  };
}

export function unpackView(buf, ref) {
  if (!ref) return null;
  const Ctor = TYPED_CTORS[ref[0]];
  return new Ctor(buf, ref[1], ref[2]);
}

// ── BufferGeometry 二進位序列化／還原（保留 InterleavedBufferAttribute、drawRange 與包圍球）──
export function serializeGeometry(g, packer = null) {
  const attrs = {};
  for (const name in g.attributes) {
    const a = g.attributes[name];
    if (a.isInterleavedBufferAttribute) {
      const d = a.data;
      attrs[name] = {
        i: 1,
        a: packer ? packer.add(d.array) : d.array,
        st: d.stride,
        sz: a.itemSize,
        o: a.offset,
        n: a.normalized ? 1 : 0,
      };
    } else {
      attrs[name] = {
        i: 0,
        a: packer ? packer.add(a.array) : a.array,
        sz: a.itemSize,
        n: a.normalized ? 1 : 0,
      };
    }
  }
  const bb = g.boundingBox, bs = g.boundingSphere;
  return {
    attrs,
    idx: g.index ? (packer ? packer.add(g.index.array) : g.index.array) : null,
    ds: g.drawRange.start,
    dc: Number.isFinite(g.drawRange.count) ? g.drawRange.count : -1,
    bb: bb ? [bb.min.x, bb.min.y, bb.min.z, bb.max.x, bb.max.y, bb.max.z] : null,
    bs: bs ? [bs.center.x, bs.center.y, bs.center.z, bs.radius] : null,
  };
}

export function deserializeGeometry(rec, buf = null) {
  const g = new THREE.BufferGeometry();
  for (const name in rec.attrs) {
    const a = rec.attrs[name];
    const arr = buf ? unpackView(buf, a.a) : a.a;
    if (a.i) {
      g.setAttribute(name, new THREE.InterleavedBufferAttribute(new THREE.InterleavedBuffer(arr, a.st), a.sz, a.o, !!a.n));
    } else {
      g.setAttribute(name, new THREE.BufferAttribute(arr, a.sz, !!a.n));
    }
  }
  if (rec.idx) g.setIndex(new THREE.BufferAttribute(buf ? unpackView(buf, rec.idx) : rec.idx, 1));
  if (rec.dc >= 0) g.setDrawRange(rec.ds, rec.dc);
  if (rec.bb) {
    g.boundingBox = new THREE.Box3(
      new THREE.Vector3(rec.bb[0], rec.bb[1], rec.bb[2]),
      new THREE.Vector3(rec.bb[3], rec.bb[4], rec.bb[5]),
    );
  }
  if (rec.bs) {
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(rec.bs[0], rec.bs[1], rec.bs[2]), rec.bs[3]);
  }
  return g;
}

export function packCellData(cell, packer) {
  return {
    n: cell.n, totalCount: cell.totalCount,
    keys: packer.add(cell.keys), start: packer.add(cell.start), count: packer.add(cell.count),
    box: packer.add(cell.box), meshBox: packer.add(cell.meshBox),
  };
}

export function unpackCellData(rec, buf) {
  return {
    n: rec.n, totalCount: rec.totalCount,
    keys: unpackView(buf, rec.keys), start: unpackView(buf, rec.start), count: unpackView(buf, rec.count),
    box: unpackView(buf, rec.box), meshBox: unpackView(buf, rec.meshBox),
  };
}

// ── 平行幾何 Worker Pool（啟動建置完成後自動釋放執行緒）──
let pool = null, poolFailed = false;
function getPool(need = 4) {
  if (poolFailed || typeof Worker !== 'function') return null;
  const max = Math.min(4, Math.max(1, navigator.hardwareConcurrency || 2));
  const want = Math.min(max, Math.max(1, need));
  if (pool && pool.length >= want) return pool;
  try {
    if (!pool) pool = [];
    while (pool.length < want) {
      const w = new Worker(new URL('./geom-worker.js', import.meta.url), { type: 'module' });
      pool.push({ w, busy: false });
    }
    return pool;
  } catch {
    poolFailed = true;
    return null;
  }
}

export function releaseGeomPool() {
  if (!pool) return;
  for (const slot of pool) { try { slot.w.terminate(); } catch {} }
  pool = null;
}

export function runGeomBatch(tasks) {
  if (!tasks.length) return Promise.resolve([]);
  const workers = getPool(tasks.length);
  if (!workers) return Promise.resolve(null);
  return new Promise((resolve) => {
    const results = new Array(tasks.length);
    let next = 0, done = 0, failed = false;
    const abort = () => {
      if (failed) return;
      failed = true; poolFailed = true; releaseGeomPool();
      resolve(null);
    };
    const dispatch = (slot) => {
      if (failed || next >= tasks.length) return;
      const idx = next++, task = tasks[idx];
      slot.busy = true;
      slot.w.onmessage = ({ data }) => {
        slot.busy = false;
        if (failed) return;
        if (data.error) { abort(); return; }
        results[idx] = data;
        if (++done === tasks.length) resolve(results);
        else dispatch(slot);
      };
      slot.w.onerror = abort;
      slot.w.postMessage({ id: idx, ...task.payload }, task.xfer);
    };
    for (let i = 0; i < workers.length && i < tasks.length; i++) dispatch(workers[i]);
  });
}