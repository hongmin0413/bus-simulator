// 道路禁止跨越線：與路面繪圖共用端點，按街廓分桶檢查四輪軌跡。
import { dims, unwarp } from './config.js';

const bins = new Map();
const key = (x, z) => (x + 8) * 64 + z;
const bin = value => Math.floor(value / 32);
export function restrictedLine(x, z, endX, endZ, reason) {
  const horizontal = z === endZ;
  const line = { horizontal, limit: horizontal ? z : x, min: Math.min(horizontal ? x : z, horizontal ? endX : endZ),
    max: Math.max(horizontal ? x : z, horizontal ? endX : endZ), reason };
  for (let i = bin(Math.min(x, endX) - 1); i <= bin(Math.max(x, endX) + 1); i++)
    for (let j = bin(Math.min(z, endZ) - 1); j <= bin(Math.max(z, endZ) + 1); j++) {
      const id = key(i, j);
      if (!bins.has(id)) bins.set(id, []);
      bins.get(id).push(line);
    }
}

const previous = [{}, {}, {}, {}], current = [{}, {}, {}, {}], active = new Map();
let ready = false;
export function resetWheelTrace() { ready = false; active.clear(); }
export function checkWheelTrace(bus, fine) {
  const sin = Math.sin(bus.h), cos = Math.cos(bus.h);
  for (let k = 0; k < 4; k++) {
    const front = k >= 2, offset = (k % 2 ? 1 : -1) * (front ? 1.03 : 0.95), axle = front ? dims.wb : 0;
    unwarp(bus.x + sin * axle + cos * offset, bus.z + cos * axle - sin * offset, current[k]);
  }
  if (ready) for (let k = 0; k < 4; k++) {
    const p = previous[k], q = current[k];
    for (let i = bin(Math.min(p.x, q.x)); i <= bin(Math.max(p.x, q.x)); i++)
      for (let j = bin(Math.min(p.z, q.z)); j <= bin(Math.max(p.z, q.z)); j++) {
        const lines = bins.get(key(i, j));
        if (!lines) continue;
        for (const line of lines) {
          if (active.has(line)) continue;
          const h = line.horizontal, a = (h ? p.z : p.x) - line.limit, b = (h ? q.z : q.x) - line.limit;
          if ((a < 0) === (b < 0)) continue;
          const along = h ? p.x + (q.x - p.x) * a / (a - b) : p.z + (q.z - p.z) * a / (a - b);
          if (along < line.min || along > line.max) continue;
          active.set(line, Math.sign(a));
          fine(line.reason === '跨越雙黃實線' ? -30 : -40, line.reason);
        }
      }
  }
  for (const [line, side] of active) {
    const through = line.reason === '跨越雙白實線' && current.every(p => ((line.horizontal ? p.z : p.x) - line.limit) * side < -0.08);
    if (through || current.every(p => {
      const along = line.horizontal ? p.x : p.z;
      return along < line.min || along > line.max || ((line.horizontal ? p.z : p.x) - line.limit) * side > 0.08;
    })) active.delete(line);
  }
  for (let k = 0; k < 4; k++) { previous[k].x = current[k].x; previous[k].z = current[k].z; }
  ready = true;
}