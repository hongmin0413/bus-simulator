// 道路禁止跨越線：與路面繪圖共用端點（道路平面座標的任意線段），按 32 公尺格子分桶檢查四輪軌跡。
import { upperStop, lowerStop } from './hill.js';
import { dims, unwarp } from './config.js';

const bins = new Map();
const CELL = 32;
const key = (i, j) => (i + 64) * 1024 + (j + 64);
const bin = (value) => Math.floor(value / CELL);
export function restrictedLine(x, z, endX, endZ, reason, direction = 0) {
  const dx = endX - x, dz = endZ - z, len = Math.hypot(dx, dz);
  if (len < 1e-6) return;
  const line = { x, z, dx: dx / len, dz: dz / len, len, reason, direction };
  for (let i = bin(Math.min(x, endX) - 1); i <= bin(Math.max(x, endX) + 1); i++)
    for (let j = bin(Math.min(z, endZ) - 1); j <= bin(Math.max(z, endZ) + 1); j++) {
      const id = key(i, j);
      if (!bins.has(id)) bins.set(id, []);
      bins.get(id).push(line);
    }
}
// 大車在髮夾彎出口的 15 m 內可外擺 0.9 m，後續雙黃線照常判定。
export function registerHillLines(yellowEnd) {
  for (const side of [-1,1]) restrictedLine(780,132+side*.9,765,132+side*.9,'跨越雙黃實線',-side);
  restrictedLine(765,132,780-yellowEnd,132,'跨越雙黃實線');
  const tip = upperStop - 3.85;
  restrictedLine(800,lowerStop,800,tip,'跨越雙黃實線');
  for (const side of [-1,1]) restrictedLine(800+side*.9,tip,800+side*.9,upperStop,'跨越雙黃實線',-side);
  restrictedLine(805,lowerStop,805,upperStop,'跨越雙白實線');
}
// 點在線的哪一側（線的左手邊為負、右手邊為正，單位公尺）與沿線位置
const side = (line, p) => (p.x - line.x) * -line.dz + (p.z - line.z) * line.dx;
const along = (line, p) => (p.x - line.x) * line.dx + (p.z - line.z) * line.dz;

const previous = [{ x: 0, z: 0 }, { x: 0, z: 0 }, { x: 0, z: 0 }, { x: 0, z: 0 }], current = [{ x: 0, z: 0 }, { x: 0, z: 0 }, { x: 0, z: 0 }, { x: 0, z: 0 }], active = new Map();
let ready = false, lastBusX = NaN, lastBusZ = NaN, lastBusH = NaN;
export function resetWheelTrace() { ready = false; lastBusX = lastBusZ = lastBusH = NaN; active.clear(); }
export function checkWheelTrace(bus, fine) {
  if (ready && bus.x === lastBusX && bus.z === lastBusZ && bus.h === lastBusH) return;
  lastBusX = bus.x; lastBusZ = bus.z; lastBusH = bus.h;
  const sin = Math.sin(bus.h), cos = Math.cos(bus.h);
  for (let k = 0; k < 4; k++) {
    const front = k >= 2, offset = (k % 2 ? 1 : -1) * (front ? 1.03 : 0.95), axle = front ? dims.wb : 0;
    unwarp(bus.x + sin * axle + cos * offset, bus.z + cos * axle - sin * offset, current[k]);
  }
  if (ready) for (let k = 0; k < 4; k++) {
    const p = previous[k], q = current[k];
    const i0 = bin(p.x < q.x ? p.x : q.x), i1 = bin(p.x > q.x ? p.x : q.x);
    const j0 = bin(p.z < q.z ? p.z : q.z), j1 = bin(p.z > q.z ? p.z : q.z);
    for (let i = i0; i <= i1; i++)
      for (let j = j0; j <= j1; j++) {
        const lines = bins.get(key(i, j));
        if (!lines) continue;
        for (let m = 0; m < lines.length; m++) {
          const line = lines[m];
          if (active.has(line)) continue;
          const a = side(line, p), b = side(line, q);
          if ((a < 0) === (b < 0)) continue;
          // 山坡彎外的平行容許線只管往對向越界，回正或沿另一方向行駛不重扣。
          if (line.direction && (Math.sign(b-a) !== line.direction ||
              line.direction * (sin*line.dx + cos*line.dz) >= 0)) continue;
          const t = a / (a - b);
          const ux = p.x + (q.x - p.x) * t - line.x, uz = p.z + (q.z - p.z) * t - line.z;
          const u = ux * line.dx + uz * line.dz;
          if (u < 0 || u > line.len) continue;
          active.set(line, Math.sign(a));
          fine(line.reason === '跨越雙黃實線' ? -30 : -40, line.reason);
        }
      }
  }
  // 同一次跨線只扣一次：四輪都回到原來那側（或離開線段範圍）才解除；雙白實線整台車越過去也解除
  if (active.size) for (const [line, s] of active) {
    const through = line.reason === '跨越雙白實線' && current.every((p) => side(line, p) * s < -0.08);
    if (through || current.every((p) => { const u = along(line, p); return u < 0 || u > line.len || side(line, p) * s > 0.08; })) active.delete(line);
  }
  for (let k = 0; k < 4; k++) { previous[k].x = current[k].x; previous[k].z = current[k].z; }
  ready = true;
}