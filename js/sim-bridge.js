// 主執行緒與 Sim Worker 之間的雙緩衝 Transferable ArrayBuffer 橋接器（零 GC、零複製，免 SharedArrayBuffer，支援優雅降級）
import { warp } from './config.js';
import { gripFactor } from './environment.js';
import { SNAP_BYTES, BUS_FLOATS } from './sim-layout.js';

let worker = null, ready = false, failed = false, worldSent = false;
let levelEpoch = 0, syncedEpoch = -1, dirty = true;
const freeBufs = [];
let latestBuf = null, inFlight = false, pendingSteps = 0, hasBusPacket = false;
const stopQueue = [];
const busPacket = new Float32Array(BUS_FLOATS);
let onSnapshot = null;

function dispatchQueued() {
  if (!isSimWorkerActive() || inFlight || !freeBufs.length || pendingSteps <= 0 || !hasBusPacket) return;
  busPacket[12] = pendingSteps;
  pendingSteps = 0;
  const stopIds = stopQueue.length ? stopQueue.splice(0) : null;
  const buf = freeBufs.pop();
  inFlight = true;
  worker.postMessage({ type: 'step', epoch: levelEpoch, bus: busPacket, stopIds, buf }, [buf]);
}

function ensureWorker() {
  if (worker || failed || typeof Worker !== 'function') return;
  try {
    worker = new Worker(new URL('./sim-worker.js', import.meta.url), { type: 'module' });
    freeBufs.length = 0;
    // 3 個緩衝：1 個在 Worker 計算、1 個待主執行緒套用、1 個備用免互卡
    freeBufs.push(new ArrayBuffer(SNAP_BYTES), new ArrayBuffer(SNAP_BYTES), new ArrayBuffer(SNAP_BYTES));
    worker.onmessage = ({ data }) => {
      if (data.type === 'ready') { ready = true; return; }
      if (data.type === 'synced') { syncedEpoch = data.epoch; inFlight = false; dispatchQueued(); return; }
      if (data.type === 'snap') {
        if (data.epoch !== levelEpoch) {
          freeBufs.push(data.buf);
          return;
        }
        inFlight = false;
        if (latestBuf) freeBufs.push(latestBuf);
        latestBuf = data.buf;
        // 若主執行緒在上一格已排入待跑步數，立刻接續送出，不空等下一格 rAF
        dispatchQueued();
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
  const wTmp = { x: 0, z: 0 };
  const obs = obstacles.map((o) => {
    // OBSTACLES 首次建完時多數尚未填 wx/wz，必須以 warp() 換算世界座標，避免障礙物在 Worker 內偏移數公尺凸進車道
    let wx = o.wx, wz = o.wz;
    if (wx == null || wz == null) { warp(o.x, o.z, wTmp); wx = wTmp.x; wz = wTmp.z; }
    return {
      x: o.x, z: o.z, wx, wz, r: o.r,
      collision: o.collision ? {
        x: o.collision.x, z: o.collision.z, y: o.collision.y,
        fx: o.collision.fx, fz: o.collision.fz,
        parts: o.collision.parts, bounds: o.collision.bounds,
      } : null,
    };
  });
  worker.postMessage({ type: 'world', obstacles: obs });
}

export function syncSimWorkerLevel(school, range, carsData, pedsData, bus16) {
  ensureWorker();
  levelEpoch++;
  dirty = false;
  pendingSteps = 0;
  hasBusPacket = false;
  stopQueue.length = 0;
  if (latestBuf) { freeBufs.push(latestBuf); latestBuf = null; }
  if (!worker || failed) return;
  inFlight = true;
  worker.postMessage({ type: 'level', epoch: levelEpoch, school, range, cars: carsData, peds: pedsData, bus: bus16, grip: gripFactor() });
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
  busPacket[0] = bus.x; busPacket[1] = bus.z; busPacket[2] = bus.h; busPacket[3] = bus.v;
  busPacket[4] = bus.y; busPacket[5] = bus.pitch;
  busPacket[6] = bg.x; busPacket[7] = bg.z; busPacket[8] = bg.fx; busPacket[9] = bg.fz;
  busPacket[10] = bus.signal === 'L' ? 1 : bus.signal === 'R' ? 2 : 0;
  busPacket[11] = appTime;
  busPacket[13] = 0;
  busPacket[14] = dims.zr; busPacket[15] = dims.zf;
  hasBusPacket = true;
  dispatchQueued();
  return true;
}