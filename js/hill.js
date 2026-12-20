// 自強路：道路平面座標（m）。路口、山腰與迴車圈共用同一份幾何、標高及車流路徑。
import { unwarp } from './config.js';

export const GATE = 740, TOP = 20;
export const LOOP = { x: 822, z: 212, r: 22 };
const PI = Math.PI, bend = 40 * PI;
export function arc(x, z, r, from, sweep, steps) {
  return Array.from({ length: steps + 1 }, (_, i) => {
    const a = from + sweep * i / steps;
    return [x + r * Math.cos(a), z + r * Math.sin(a)];
  });
}
function cubic(a, b, c, d, n = 18) {
  return Array.from({ length: n + 1 }, (_, i) => {
    const t = i / n, u = 1 - t;
    return a.map((v, k) => u ** 3 * v + 3 * t * u * u * b[k] + 3 * t * t * u * c[k] + t ** 3 * d[k]);
  });
}
// 山腰從東向西，再沿半徑 40 m 左彎進站。s = 0 在路口出口，平台從站前開始。
export const ridgeWidth = s => 3.5 + .65 * Math.max(0, Math.min(1, (s - 25) / 18, (190 - s) / 15));
export const ridgeEnd = 48 + bend + 62;
export function ridge(s, lat = 0) {
  if (s <= 48) return [780 - s, 132 - lat];
  if (s >= 48 + bend) return [732 + s - 48 - bend, 212 + lat];
  const a = (s - 48) / 40;
  return [732 - (40 + lat) * Math.sin(a), 172 - (40 + lat) * Math.cos(a)];
}
export const ridgePoints = (lat = 0, lo = 0, hi = ridgeEnd) => {
  const n = Math.ceil((hi - lo) / 1.5);
  return Array.from({ length: n + 1 }, (_, i) => ridge(lo + i * (hi - lo) / n, lat));
};
export const islandArc = arc(781.5, 120.825, 7.675, -PI / 2, PI, 40);
// 自強路直線段沿 x 軸。兩端停止線平行，保留 4.2 m 機車區與後方 12.5 m。
export const stopEnd = islandArc[37];
export const upperStop = stopEnd[1], lowerStop = upperStop - 16.7;
export const mouth = [
  [GATE, 86.85], [837, 86.85], [837, 113.15], [819, 113.15],
  ...arc(819, 122.15, 9, -PI / 2, -PI / 2, 15).slice(1),
  [810, 149], [803, 149], [803, 142],
  ...arc(796.5, 142, 6.5, 0, -PI / 2, 12).slice(1),
  [780, 135.5], [780, 128.5], ...islandArc.slice().reverse(), [GATE, 113.15],
];
export const inHill = (x, z) => x > 672 && z > 76 && z < 248 && (x >= GATE || z > 119);
function axis(x, z) {
  if (x < 732) return 48 + 40 * (Math.atan2(z - 172, 732 - x) + PI / 2);
  return z < 172 ? 780 - x : 48 + bend + x - 732;
}
// 分段坡度之間用拋物線豎曲線銜接，讓跨越坡折的兩軸不會瞬間抬頭。
function ramp(v, length) {
  return v <= 0 ? 0 : v >= length ? v - length / 2 : v * v / (2 * length);
}
function grade(s) {
  return .10 * ramp(s, 10) - .05 * ramp(s - 45, 12) + .05 * ramp(s - 85, 12)
    - .02 * ramp(s - 125, 12) - .08 * ramp(s - 188, 16);
}
const climb = grade(204);
function pavementY(x, z) {
  if (!inHill(x, z) || z <= 113.15) return 0;
  // 主路保持水平，離開主路才起坡，兩頭各用 4 m 豎曲線過渡。
  const start = .12 * (ramp(z - 113.15, 4) - ramp(z - 123.75, 4));
  const t=Math.max(0,Math.min(1,(z-116.9)/10.8));
  const rise=(TOP - .12 * 10.6) * grade(axis(x,z)) / climb;
  return start+rise*t*t*(3-2*t);
}
// 從山腳到彎道外緣連續填坡。林木基部與地表取相同的坡面標高。
export function terrain(x,z) {
  const foot = -.052;
  if (z<=117 || x<646 || x>897 || z>=267) return foot;
  const fade = Math.min(1,(z-117)/11,(x-646)/38,(897-x)/48,(267-z)/34);
  const u=Math.max(679,Math.min(850,x)), v=Math.max(129,Math.min(237,z));
  let y=pavementY(u,v);
  if (u>732 && v>145 && v<193) {
    const t=(v-145)/48;
    y=pavementY(u,145)*(1-t)+pavementY(u,193)*t;
  }
  const gap=hillDistance(u,v);
  if (v<150 && u>=780) y=Math.min(y,pavementY(u,z));
  return foot+fade*Math.max(0,y-.55-Math.max(0,gap)*.12);
}

// 路緣外由同一份地形延續車輪接觸高度，避免一過山腰中點就跳到另一側路面。
export function hillY(x,z) {
  if (z<=113.15 || x<646 || x>897 || z>=267) return 0;
  const y=pavementY(x,z);
  if (x>=740 && x<790 && z<129) return y;
  if (x>=761 && x<=779 && z>=215 && z<221.5) return y;
  const gap=hillDistance(x,z);
  if (gap<=0 && inHill(x,z)) return y;
  const ground=Math.max(0,terrain(x,z));
  if (!inHill(x,z) || gap>=5) return ground;
  return y+(ground-y)*gap/5;
}
const tmp = {};
export function worldHillY(x, z) {
  if (x < 640) return 0;
  unwarp(x, z, tmp);
  return hillY(tmp.x, tmp.z);
}
// 入口凸出的安全島與 92 巷口以實際邊線判斷；山腰、迴車圈取至路緣的有號距離。
function mouthDistance(x, z) {
  let inside = false, d2 = Infinity;
  for (let i = 0, j = mouth.length - 1; i < mouth.length; j = i++) {
    const [a, b] = mouth[j], [u, v] = mouth[i], dx = u - a, dz = v - b;
    if ((b > z) !== (v > z) && x < a + (z - b) * dx / dz) inside = !inside;
    if (i === 0 || (a === 780 && u === 780)) continue;
    const t = Math.max(0, Math.min(1, ((x - a) * dx + (z - b) * dz) / (dx * dx + dz * dz)));
    d2 = Math.min(d2, (x - a - dx * t) ** 2 + (z - b - dz * t) ** 2);
  }
  return (inside ? -1 : 1) * Math.sqrt(d2);
}
export function hillDistance(x, z) {
  if (x >= GATE && x < 785 && Math.abs(z-100) < 10) {
    // 與北環大道實體分隔島相同，島尾以半徑 2 m 的圓弧收口。
    const median = 2-Math.hypot(Math.max(0,x-777),z-100);
    return Math.max(median,mouthDistance(x,z));
  }
  if ((z < 153 && x >= 780) || (z <= 119 && x >= GATE)) return mouthDistance(x, z);
  if (x < 732) return Math.abs(Math.hypot(x - 732, z - 172) - 40) - ridgeWidth(axis(x,z));
  if (z < 172) return Math.abs(z - 132) - ridgeWidth(780 - x);
  const ring = Math.abs(Math.hypot(x - LOOP.x, z - LOOP.z) - LOOP.r) - 4.5;
  const neck = Math.max(Math.abs(z - 212) - ridgeWidth(48 + bend + x - 732) - Math.max(0, x - 790) * .52, x - 804);
  return Math.min(neck, ring);
}
const join = cubic([790, 213.75], [800, 213.75], [800, 222], [805.5, 226.55]);
export const turnAround = [...join, ...arc(822, 212, 22, 2.419, -4.838, 86).slice(1, -1),
  ...join.slice().reverse().map(([x, z]) => [x, 424 - z])];
export const loopLength = turnAround.reduce((d,[x,z],i,a) =>
  i ? d + Math.hypot(x-a[i-1][0],z-a[i-1][1]) : d, 0);
export const hillAxis = [[GATE, 100], [780, 100], ...arc(780, 120, 20, -PI / 2, PI / 2, 28).slice(1),
  ...cubic([800, 120], [800, 129], [792, 132], [780, 132]).slice(1), ...ridgePoints().slice(1)];
// 往返各有一條行車軌跡。下山左轉讓出兩線寬路段，靠內側停等。
export const ascent = [[GATE, 111], ...arc(781.5, 120.625, 9.625, -PI / 2, PI, 42), ...ridgePoints(1.75, 0, ridgeEnd - 4)];
export const descent = [...ridgePoints(-1.75, 0, ridgeEnd - 4).reverse(),
  ...cubic([780, 133.75], [799, 133.75], [802.5, 133], [802.5, 118]).slice(1),
  ...arc(776, 118, 26.5, 0, -PI / 2, 32).slice(1), [GATE, 91.5]];
export const yellowEnd = 36;
export const nearHairpin = (x, z) => x > 769 && x < 811 && z > 112 && z < 138;