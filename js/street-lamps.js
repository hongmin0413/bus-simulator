// 路燈的位置（道路平面座標，不含 three.js）：world.js 拿去畫燈桿、登記碰撞與畫光照圖，tests/environment.js 檢查結果。
// 位置不用亂數：城市讀快取或重建都得到同一批燈，也不影響後面的街廓抽樣
import { HALVES, NODES, curbLat, offRoad } from './roadnet.js';
import { DEPOT, unwarp, unwarpH } from './config.js';
import { GATE, CITY_EAST, LOOP, eastRoad, ridge, ridgeEnd, ridgeWidth, hillDistance, hillY } from './hill.js';

// 大道、一般道路兩側都有，巷道只有一側。間距與高度取台灣市區常見值（高約 9 m、巷道約 7 m，間距 30 多公尺）
const BACK = 1.1, GAP = { L: 36, M: 34, S: 32 };
export const LAMP_R = 0.12;
// 回傳 { x, z 燈桿, ax, az 指向道路的方向, tx, tz 道路方向, y 地面高度, h 燈高, arm 橫桿長 }
export function lampSites(obstacles, stops) {
  const out = [];
  const clear = (x, z) => obstacles.every((o) => Math.abs(o.x - x) > 9 || Math.abs(o.z - z) > 9 || Math.hypot(o.x - x, o.z - z) > Math.min(o.r, 3) + 1)
    && out.every((o) => Math.hypot(o.x - x, o.z - z) > 11);
  // 總站出入口與圍牆前不放，公車進出會掃到
  const atDepot = (x, z) => Math.abs(x - DEPOT.xc) < DEPOT.hw + 4 && z > 100 && z < DEPOT.z0 + DEPOT.D + 6;
  for (const h of HALVES) {
    const kind = h.type.name, h0 = kind === 'S' ? 7 : 9;
    if (kind === 'S' && h.dir < 0) continue;
    // 巷道窄，大客車進出巷口時車頭、車尾會掃過路緣，兩端多讓一段
    const lo = h.sIn + (kind === 'S' ? 21 : 11), hi = h.sOut - (kind === 'S' ? 21 : 15), len = hi - lo;
    if (len < 0) continue;
    const n = Math.max(1, Math.round(len / GAP[kind]) + (len > 14 ? 1 : 0));
    for (let i = 0; i < n; i++) {
      const s0 = n === 1 ? (lo + hi) / 2 : lo + len * i / (n - 1);
      for (const d of [0, 2, -2, 4, -4, 6, -6]) {
        const s = s0 + d;
        if (s < lo - 2 || s > hi + 2) continue;
        // 候車亭與停靠區前後讓開
        if (stops.some((p) => p.half === h && Math.abs(p.s - s) < 12)) continue;
        const p = h.P(s, curbLat(h, s) + BACK), c = h.P(s, 0);
        if (p.x > (p.z > 100 ? 705 : GATE - 4) || atDepot(p.x, p.z) || offRoad(p.x, p.z) < 0.7 || !clear(p.x, p.z)) continue;
        const l = Math.hypot(c.x - p.x, c.z - p.z);
        out.push({ x: p.x, z: p.z, ax: (c.x - p.x) / l, az: (c.z - p.z) / l, tx: p.tx, tz: p.tz, y: 0.2, h: h0, arm: kind === 'S' ? 1.6 : 2.4, wide: kind === 'S' ? 9 : 13 });
        break;
      }
    }
  }
  // 總站：貼著圍牆內側八盞朝場內。前牆與兩側照迴轉空地，後牆立在車位線上照停車格。場地不跟著城市彎，用 DEPOT.w 換算
  const lot = (dx, dz, a) => {
    const [wx, wz] = DEPOT.w(DEPOT.xc + dx, DEPOT.z0 + dz), p = unwarp(wx, wz), dir = unwarpH(p.x, p.z, DEPOT.th() + a), ax = Math.sin(dir), az = Math.cos(dir);
    out.push({ x: p.x, z: p.z, ax, az, tx: -az, tz: ax, y: 0, h: 9, arm: 2.4, wide: 13, lot: true });
  };
  for (const side of [-1, 1]) {
    lot(side * 7.6, 2.25, 0);
    for (const dz of [13, 22.5]) lot(side * (DEPOT.hw - 0.3), dz, -side * Math.PI / 2);
    lot(side * DEPOT.bw * 1.5, DEPOT.D - 0.2, Math.PI);
  }
  // 圓環中心島：六盞朝外
  for (const n of NODES) if (n.rb) for (let k = 0; k < 6; k++) {
    for (const d of [0, 0.06, -0.06, 0.12, -0.12]) {
      const a = (k + 0.5) / 6 * Math.PI * 2 + d, ux = Math.cos(a), uz = Math.sin(a), x = n.x + ux * 31.5, z = n.z + uz * 31.5;
      if (!clear(x, z)) continue;
      out.push({ x, z, ax: ux, az: uz, tx: -uz, tz: ux, y: 0.2, h: 9, arm: 2.4, wide: 13 });
      break;
    }
  }
  // 北環大道東段與自強路：立在護欄或人行道外側
  const hill = (x, z, ax, az, h = 8) => {
    if (hillDistance(x, z) < 0.6 || !clearHill(x, z)) return false;
    out.push({ x, z, ax, az, tx: -az, tz: ax, y: Math.max(0, hillY(x, z)), h, arm: 2.2, wide: 11 });
    return true;
  };
  const clearHill = (x, z) => obstacles.every((o) => o.rail || Math.abs(o.x - x) > 4 || Math.abs(o.z - z) > 4 || Math.hypot(o.x - x, o.z - z) > Math.min(o.r, 1.5) + 0.35)
    && out.every((o) => Math.hypot(o.x - x, o.z - z) > 11);
  const near = (f, s0, lo, hi) => { for (const d of [0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5]) if (s0 + d >= lo && s0 + d <= hi && f(s0 + d)) return; };
  for (let x = GATE + 8; x < CITY_EAST - 6; x += 35) near((u) => hill(u, (u < 806 ? 86.85 : 86.85 + Math.min(1, (u - 806) / (eastRoad.start - 806)) * (eastRoad.north - 86.85)) - BACK, 0, 1, 9), x, GATE + 4, CITY_EAST - 5);
  for (let x = eastRoad.start + 14; x < CITY_EAST - 6; x += 35) near((u) => hill(u, eastRoad.south + BACK, 0, -1, 9), x, eastRoad.start + 6, CITY_EAST - 5);
  for (let s = 26; s < ridgeEnd - 14; s += 27) near((u) => {
    // 站區在內側，燈一律立在山谷側（外側）
    const w = ridgeWidth(u) + 1.05;
    for (const lat of [-w, w]) {
      const [x, z] = ridge(u, lat), [cx, cz] = ridge(u, 0), l = Math.hypot(cx - x, cz - z);
      if (hill(x, z, (cx - x) / l, (cz - z) / l)) return true;
    }
    return false;
  }, s, 18, ridgeEnd - 10);
  for (let k = 0; k < 5; k++) near((d) => {
    const a = -2 + k * 1 + d * 0.03, ux = Math.cos(a), uz = Math.sin(a), r = 27.55;   // 外緣 26.5 m，護欄在路肩上
    return hill(LOOP.x + ux * r, LOOP.z + uz * r, -ux, -uz);
  }, 0, -9, 9);
  return out;
}