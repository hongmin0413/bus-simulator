// 主執行緒與 Sim Worker 之間的雙緩衝 Transferable ArrayBuffer 橋接器（零 GC、零複製，免 SharedArrayBuffer，支援優雅降級）
import { SNAP_BYTES, BUS_FLOATS } from './sim-layout.js';

let worker = null, ready = false, failed = false, worldSent = false;
let levelEpoch = 0, syncedEpoch = -1, dirty = true;
const freeBufs = [];
let latestBuf = null, inFlight = false, pendingSteps = 0;
const stopQueue = [];
const busPacket = new Float32Array(BUS_FLOATS);
let onSnapshot = null;

function ensureWorker() {
  if (worker || failed || typeof Worker !== 'function') return;
  try {
    worker = new Worker(new URL('./sim-worker.js', import.meta.url), { type: 'module' });
    freeBufs.length = 0;
    freeBufs.push(new ArrayBuffer(SNAP_BYTES), new ArrayBuffer(SNAP_BYTES));
    worker.onmessage = ({ data }) => {
      if (data.type === 'ready') { ready = true; return; }
      if (data.type === 'synced') { syncedEpoch = data.epoch; inFlight = false; return; }
      if (data.type === 'snap') {
        if (data.epoch !== levelEpoch) {
          freeBufs.push(data.buf);
          return;
        }
        inFlight = false;
        if (latestBuf) freeBufs.push(latestBuf);
        latestBuf = data.buf;
      }
    };
    worker.onerror = (err) => {
      console.warn('Sim Worker 降級至主執行緒同步模擬', err?.message ?? err);
      failed = true; ready = false;
      try { worker?.terminate(); } catch {}
      worker = null;
    };
  } catch (err) {
    console.warn('Sim Worker 無法啟動，改用主執行緒模擬', err);
    failed = true;
  }
}

export function initSimWorkerWorld(obstacles, applyFn) {
  onSnapshot = applyFn;
  ensureWorker();
  if (!worker || worldSent) return;
  worldSent = true;
  const obs = obstacles.map((o) => ({
    x: o.x, z: o.z, wx: o.wx ?? o.x, wz: o.wz ?? o.z, r: o.r,
    collision: o.collision ? {
      x: o.collision.x, z: o.collision.z, y: o.collision.y,
      fx: o.collision.fx, fz: o.collision.fz,
      parts: o.collision.parts, bounds: o.collision.bounds,
    } : null,
  }));
  worker.postMessage({ type: 'world', obstacles: obs });
}

export function syncSimWorkerLevel(school, range, carsData, pedsData, bus16) {
  ensureWorker();
  levelEpoch++;
  dirty = false;
  pendingSteps = 0;
  stopQueue.length = 0;
  if (latestBuf) { freeBufs.push(latestBuf); latestBuf = null; }
  if (!worker || failed) return;
  inFlight = true;
  worker.postMessage({ type: 'level', epoch: levelEpoch, school, range, cars: carsData, peds: pedsData, bus: bus16 });
}

export function markSimWorkerDirty() {
  dirty = true;
}

export function isSimWorkerDirty() {
  return dirty && !failed && ready && !!worker;
}

export function notifyWorkerCarStopped(id) {
  if (id != null && stopQueue.length < 16) stopQueue.push(id);
}

export function isSimWorkerActive() {
  return !failed && ready && syncedEpoch === levelEpoch && !dirty && !!worker;
}

export function consumeSimWorkerSnapshot() {
  if (!latestBuf || !onSnapshot) return false;
  const buf = latestBuf;
  latestBuf = null;
  onSnapshot(buf);
  freeBufs.push(buf);
  return true;
}

export function stepSimWorker(bus, bg, appTime, steps, dims) {
  if (!isSimWorkerActive()) return false;
  pendingSteps += steps;
  if (inFlight || !freeBufs.length || pendingSteps <= 0) return true;
  busPacket[0] = bus.x; busPacket[1] = bus.z; busPacket[2] = bus.h; busPacket[3] = bus.v;
  busPacket[4] = bus.y; busPacket[5] = bus.pitch;
  busPacket[6] = bg.x; busPacket[7] = bg.z; busPacket[8] = bg.fx; busPacket[9] = bg.fz;
  busPacket[10] = bus.signal === 'L' ? 1 : bus.signal === 'R' ? 2 : 0;
  busPacket[11] = appTime;
  busPacket[12] = pendingSteps;
  busPacket[13] = 0;
  busPacket[14] = dims.zr; busPacket[15] = dims.zf;
  pendingSteps = 0;
  const stopIds = stopQueue.length ? stopQueue.splice(0) : null;
  const buf = freeBufs.pop();
  inFlight = true;
  worker.postMessage({ type: 'step', epoch: levelEpoch, bus: busPacket, stopIds, buf }, [buf]);
  return true;
}