// 瀏覽器：行人走道。走道要避開號誌桿、行人號誌與建築，撐傘的人等候時整片傘面在路緣內側；實際走一段路也不能穿過任何柱子。
//   const t = await import('./tests/peds.js'); await t.lanes(); await t.walking('rain')
import { OBSTACLES } from '../js/world.js';
import { peds, resetPeds } from '../js/peds.js';
import { crossTime } from '../js/ped-lanes.js';
import { polesNear } from '../js/traffic.js';
import { offRoad, walkLeftOf } from '../js/roadnet.js';
import { bodyInto, gap, postGap, pedShape } from '../js/collide.js';
import { warp, warpH } from '../js/config.js';

// 行人（或只看傘面）跟附近柱子的最小間距
function poleGap(p, x, z, dir) {
  const w = warp(x, z, {}), body = bodyInto({}, pedShape(p), w.x, w.z, warpH(x, z, Math.atan2(p.px * dir, p.pz * dir)), 0.2);
  let best = 9, name = '';
  for (const o of polesNear(x, z, 4)) {
    const q = warp(o.x, o.z, {}), g = o.collision ? gap(body, o.collision, 0.01) : postGap(body, q.x, q.z, o.r);
    if (g < best) { best = g; name = o.name; }
  }
  return [best, name];
}
// 傘面離路緣多遠（面向馬路站著等），負的表示伸到車道上
function canopyInside(p) {
  const l = Math.hypot(p.px, p.pz), fx = p.px * p.dir / l, fz = p.pz * p.dir / l;
  return offRoad(p.x - fz * 0.17 + fx * 0.25, p.z + fx * 0.17 + fz * 0.25) - 0.56;
}
// 每條斑馬線、每條用得到的走道都檢查一次
export async function lanes(weather = 'rain', rounds = 20) {
  const S = window.__sim;
  await S.startLevel(4, { time: 'day', weather }); S.app.paused = true;
  const arms = S.net.NODES.filter((n) => n.xwalk).flatMap((n) => n.arms), seen = new Map(), bad = [];
  let canopy = 9, spread = 0;
  for (let i = 0; i < rounds; i++) {
    resetPeds(300, 1e4);
    for (const p of peds) {
      if (p.umbrella && p.off === p.home) canopy = Math.min(canopy, canopyInside(p));
      const key = +!!p.umbrella, of = seen.get(p.arm) || seen.set(p.arm, [new Map(), new Map()]).get(p.arm);
      if (!of[key].has(p.home)) of[key].set(p.home, { ...p });
      if (p.grp.some((q) => q !== p && Math.abs(q.home - p.home) < 0.55)) bad.push(`走道重疊 ${p.node}`);
    }
  }
  let least = [9, ''], few = 99, slow = 0; const late = [];
  for (const [arm, both] of seen) for (const kind of both) {
    if (kind.size) few = Math.min(few, kind.size);
    for (const p of kind.values()) {
      spread = Math.max(spread, p.edgeR - p.rightCurb, p.edgeL - p.leftCurb);
      for (const [side, edge] of [[1, p.edgeR], [-1, p.edgeL]]) for (const dir of [1, -1]) for (let s = p.half - 0.4; s <= edge + 0.01; s += 0.05) {
        const x = p.cx + p.ux * p.home + p.px * s * side, z = p.cz + p.uz * p.home + p.pz * s * side, g = poleGap(p, x, z, dir);
        if (g[0] < least[0]) least = g;
        if (g[0] < 0) bad.push(`碰到${g[1]} 路口 ${p.node} 走道 ${p.home.toFixed(1)} ${p.umbrella ? '撐傘' : ''} ${g[0].toFixed(2)}`);
      }
      // 退後等候不能讓人變得走不完：改走道以前能在一輪綠燈內走完的，現在也要能（最寬的路臂本來就只有走得快的人過得去）
      if (arm.node.signal) {
        let most = 0;
        for (let t = 0; t < 240; t += 0.5) most = Math.max(most, walkLeftOf(arm.node.cls, arm.group, t));
        for (const speed of [1.6, 1.75, 1.9]) for (const dir of [1, -1]) if (most > 2 * (Math.max(p.rightCurb, p.leftCurb) + 0.6) / speed + 0.4 && most <= crossTime({ ...p, speed, dir }) + 0.4) { slow++; late.push([p.node, arm.node.cls, arm.group, speed, dir, most, +crossTime({ ...p, speed, dir }).toFixed(2), +p.edgeR.toFixed(1), +p.edgeL.toFixed(1), +p.rightCurb.toFixed(1), +p.leftCurb.toFixed(1)]); }
      }
    }
  }
  const out = { arms: arms.length, used: seen.size, least, few, canopy: +canopy.toFixed(2), setback: +spread.toFixed(2), slow, poles: OBSTACLES.length };
  if (seen.size < arms.length) bad.push(`有 ${arms.length - seen.size} 條斑馬線沒有走道`);
  if (canopy < 0.1) bad.push(`傘面伸出路緣 ${canopy.toFixed(2)}`);
  if (slow) bad.push(`${slow} 條走道在綠燈內走不完 ${JSON.stringify(late)}`);
  if (bad.length) throw Error(JSON.stringify({ ...out, count: bad.length, bad: [...new Set(bad)].slice(0, 12) }));
  return out;
}
// 真的走一段：有車流、會繞車頭，任何時候都不能穿過柱子，也要有人走完
export async function walking(weather = 'rain', seconds = 90) {
  const S = window.__sim;
  await S.startLevel(4, { time: 'day', weather }); S.app.paused = true;
  const last = new Map(peds.map((p) => [p, p.dir])), bad = [];
  let crossed = 0, least = [9, ''], stuck = 0;
  const still = new Map();
  for (let t = 0; t < seconds * 6; t++) {
    S.step(10);
    for (const p of peds) {
      if (!p.walking && last.get(p) !== p.dir) { crossed++; last.set(p, p.dir); }
      if (p.walking && Math.abs(p.s) < p.half) { const a = still.get(p); if (a && a.s === p.s) { a.n++; if (a.n === 180) stuck++; } else still.set(p, { s: p.s, n: 0 }); }
      if (Math.abs(p.s) < p.half - 1) continue;
      const g = poleGap(p, p.x, p.z, p.dir);
      if (g[0] < least[0]) least = g;
      if (g[0] < 0) bad.push(`${g[1]} 路口 ${p.node} off ${p.off.toFixed(2)} home ${p.home.toFixed(2)} s ${p.s.toFixed(2)} ${g[0].toFixed(2)}`);
    }
  }
  const out = { weather, peds: peds.length, crossed, stuck, least };
  if (bad.length || !crossed) throw Error(JSON.stringify({ ...out, count: bad.length, bad: [...new Set(bad)].slice(0, 10) }));
  return out;
}