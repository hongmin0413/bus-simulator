// 雨天積水的位置（世界座標，不含 three.js）：world.js 拿去畫進俯視圖，scenery.js 的路面著色器依圖畫出水窪。
// 位置不用亂數，城市讀快取或重建都一樣。多在路緣排水側，少數在車道輪跡上；山路有坡度，不積水
import { HALVES, curbLat } from './roadnet.js';
import { warp, warpH } from './config.js';
import { GATE, hillY } from './hill.js';

// 回傳 { x, z 中心, tx, tz 長軸方向, long, wide 半長與半寬 }
export function puddleSites() {
  const out = [];
  let n = 0;
  const next = () => (++n * 0.6180339887) % 1;
  const add = (h, s, lat, long, wide) => {
    const p = h.P(s, lat);
    if (p.x > GATE - 4 || Math.abs(hillY(p.x, p.z)) > 0.01) return;
    const w = warp(p.x, p.z, {}), a = warpH(p.x, p.z, Math.atan2(p.tx, p.tz));
    out.push({ x: w.x, z: w.z, tx: Math.sin(a), tz: Math.cos(a), long, wide });
  };
  for (const h of HALVES) {
    for (let s = h.sIn + 4 + 14 * next(); s < h.sOut - 2; s += 17 + 24 * next())
      add(h, s, curbLat(h, s) - 0.25, 2.2 + 3.6 * next(), 0.8 + 0.7 * next());
    // 輪跡凹處
    for (let s = h.sIn + 12 + 40 * next(); s < h.sOut - 8; s += 48 + 50 * next()) {
      const lane = h.type.lanes[Math.floor(next() * h.type.lanes.length)];
      add(h, s, lane + (next() < 0.5 ? -0.85 : 0.85), 1.6 + 2.2 * next(), 0.65 + 0.35 * next());
    }
  }
  return out;
}