// 行人過斑馬線的走道：從兩側人行道到對面，避開號誌桿、行人號誌與建築，撐傘的人在人行道上多退幾步。peds.js 與 sim-worker.js 共用，不含 three.js。
import { curbLat, offRoad } from './roadnet.js';

const BODY = 0.36, CANOPY = 0.56, CANOPY_SIDE = 0.17, CANOPY_FRONT = 0.25;   // 身體半寬；傘面半徑與中心（右手邊、偏前），同 rain-gear.js
const GAP = 0.05;
export const LANE_GAP = 0.6;   // 同一條斑馬線上，每個人的走道至少隔這麼遠
const OFFS = Array.from({ length: 12 }, (_, i) => -1.1 + i * 0.2);

// 一條斑馬線上可走的走道。c：斑馬線中心 { x, z }，u：往路口外的單位向量，cross：橫越方向（每走 1 m 橫向的位移）。
// poles(x, z, 範圍)：附近的柱子；blocked(x, z, 半徑)：是不是碰到建築。
// 回傳 [{ off, right, left 兩側路緣, edgeR, edgeL 兩側等候位置 }]，沒有淨空的走道不列
export function pedLanes(h, sc, c, u, cross, umbrella, poles, blocked) {
  const out = [], l = Math.hypot(cross.x, cross.z);
  for (const off of OFFS) {
    // 斑馬線是斜的：橫向走到 r 的地方沿路也挪了 h.xk * r，路緣要在那裡量（街角那邊路緣退得快，用前一次的結果再量幾次）
    let right = curbLat(h, sc - off), left = curbLat(h.rev, h.len - sc + off);
    for (let k = 0; k < 3; k++) { right = curbLat(h, sc + h.xk * right - off); left = curbLat(h.rev, h.len - (sc - h.xk * left) + off); }
    const edgeR = waitAt(1, right), edgeL = edgeR && waitAt(-1, left);
    if (edgeL) out.push({ off, right, left, edgeR, edgeL });

    function waitAt(side, curb) {
      const fx = cross.x / l, fz = cross.z / l;
      const at = (s) => [c.x + u.x * off + cross.x * s * side, c.z + u.z * off + cross.z * s * side];
      // 傘面中心，dir 為 1 時朝人行道走、-1 時面向馬路
      const canopy = ([x, z], dir) => { const gx = fx * side * dir, gz = fz * side * dir; return [x - gz * CANOPY_SIDE + gx * CANOPY_FRONT, z + gx * CANOPY_SIDE + gz * CANOPY_FRONT]; };
      let edge = curb + 0.6;
      // 撐傘的人退到整片傘面都在路緣內側
      const inside = () => { const p = at(edge); return umbrella ? offRoad(...canopy(p, -1)) >= CANOPY + 0.15 : offRoad(...p) >= 0.3; };
      while (!inside()) { edge += 0.1; if (edge > curb + 2) return 0; }
      const p = at(edge), q = at(curb - 0.6);
      if (blocked(...p, BODY) || (umbrella && blocked(...canopy(p, -1), CANOPY))) return 0;
      for (const o of poles((p[0] + q[0]) / 2, (p[1] + q[1]) / 2, 4)) {
        if (o.size) {   // 行人號誌掛在頭上，只有傘碰得到：放大的號誌下緣低於站在人行道上的傘頂（2.3 m），要避開整片傘；一般大小的掛得較高，只避開傘尖
          if (umbrella && Math.min(...[1, -1].map((d) => away(o, canopy(q, d), canopy(p, d)))) < (2.95 - 0.625 * o.size < 2.3 ? o.r + CANOPY : 0.4)) return 0;
        } else if (away(o, q, p) < o.r + BODY + GAP || (umbrella && Math.min(...[1, -1].map((d) => away(o, canopy(q, d), canopy(p, d)))) < o.r + CANOPY + GAP)) return 0;
      }
      return edge;
    }
  }
  return out;
}
// 點到線段的距離
function away(o, [ax, az], [bx, bz]) {
  const dx = bx - ax, dz = bz - az, t = Math.max(0, Math.min(1, ((o.x - ax) * dx + (o.z - az) * dz) / (dx * dx + dz * dz)));
  return Math.hypot(ax + dx * t - o.x, az + dz * t - o.z);
}

// 在馬路上可以往旁邊讓，靠近路緣時回到自己的走道，才不會撞進桿子
export const laneTarget = (p) => Math.abs(p.s) > p.half - 1.5 ? p.home : p.offT;
// 還沒回到走道就要踏上人行道：先停下來橫移。最多等 3 秒，免得被車擋住時一直站在車道上
export function offLane(p, ns, dt) {
  const edge = p.half - 0.4, out = Math.abs(p.off - p.home) > 0.05 && ns * p.dir >= edge && p.s * p.dir < edge && (p.shiftT || 0) < 3;
  p.shiftT = out ? (p.shiftT || 0) + dt : Math.abs(p.s) < edge ? p.shiftT : 0;
  return out;
}
export const waitEdge = (p) => p.dir > 0 ? p.edgeR : p.edgeL;
// 被擋在人行道邊時，離路緣多遠就可以先停下來
export const standRoom = (p) => p.umbrella ? 0.9 : 0.2;
// 從等候位置走到對側路緣要多久：離開車道就不必趕綠燈，撐傘多退的幾步不算
export const crossTime = (p) => (p.dir > 0 ? p.edgeL + p.rightCurb : p.edgeR + p.leftCurb) / p.speed;