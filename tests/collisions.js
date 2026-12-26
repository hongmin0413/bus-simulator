// 固定物碰撞：把大客車從八個方向慢慢推過去，每一類都要擋得住，停下時留 0～3 公分間隙。
// 在主控台執行 await (await import('./tests/collisions.js')).city()，駕訓班用 school()
import { BUILDINGS, OBSTACLES } from '../js/world.js';
import { syncBusMesh } from '../js/bus.js';
import { SCHOOL_OBSTACLES } from '../js/school.js';
import { body, bodyInto, busShape, gap, postGap, rect } from '../js/collide.js';
import { dims, warp } from '../js/config.js';
import { tick } from './helpers.js';

const distance = (A, o) => o.collision ? gap(A, o.collision) : postGap(A, o.wx, o.wz, o.r);
const near = (o, x, z, r) => Math.hypot((o.wx ?? o.collision.x) - x, (o.wz ?? o.collision.z) - z) < r;
async function push(groups, perKind) {
  const S = window.__sim, { bus } = S, out = {}, failed = [], all = [...groups.values()].flat();
  S.app.paused = true;
  for (const [name, list] of groups) {
    let hits = 0, tried = 0, worst = 0, blocked = 0;
    const every = Math.max(1, Math.floor(list.length / perKind));
    for (let i = 0; i < list.length && tried < perKind; i += every) {
      const o = list[i], x = o.wx ?? o.collision?.x, z = o.wz ?? o.collision?.z;
      tried++;
      let hit = false;
      for (let k = 0; k < 8 && !hit; k++) {
        const h = k * Math.PI / 4 + 0.2, reach = dims.zf + 4 + (o.span ?? 0);
        bus.x = x - Math.sin(h) * reach; bus.z = z - Math.cos(h) * reach; bus.h = h;
        bus.steer = 0; bus.lastHit = null; bus.hand = false;
        const at = () => bodyInto({}, busShape(dims.zr, dims.zf), bus.x + Math.sin(bus.h) * dims.mid, bus.z + Math.cos(bus.h) * dims.mid, bus.h, bus.y);
        bus.v = 0; S.step(1); syncBusMesh(0); S.step(1); bus.h = h; bus.lastHit = null;   // 先套用當地路面高度
        const start = at();
        if (all.some((q) => near(q, x, z, 45) && distance(start, q) < 0.3)) continue;   // 起點要淨空
        for (let n = 0; n < 260 && !bus.lastHit; n++) { bus.v = 2; S.step(1); bus.h = h; }
        // 牆與護欄分段，可能先碰到隔壁那段，取同類最近的
        const g = Math.min(...list.filter((q) => near(q, x, z, 30)).map((q) => distance(at(), q)));
        if (g < -0.03) failed.push(`${name} 穿過 ${g.toFixed(2)} (${x.toFixed(0)},${z.toFixed(0)})`);
        if (!bus.lastHit) continue;
        if (bus.lastHit !== (name === '雨遮' ? '撞到建築' : name)) { blocked++; continue; }   // 先撞到別的東西
        hit = true; hits++; worst = Math.max(worst, g);
        if (g > 0.03) failed.push(`${name} 留空 ${g.toFixed(2)}`);
      }
      await tick();
    }
    out[name] = { hits, tried, worst: +worst.toFixed(3), blocked };
    if (!hits && !blocked) failed.push(name + ' 沒有一處撞得到');
  }
  if (failed.length) throw new Error(failed.slice(0, 8).join('；') + JSON.stringify(out));
  return out;
}
export async function city(perKind = 4) {
  await window.__sim.startLevel(3); window.__sim.step(1);
  const kinds = new Map();
  for (const o of OBSTACLES) {
    if (o.x > 640) continue;   // 自強路山坡要計入車身俯仰，由 hill-browser.js 檢查
    const w = warp(o.x, o.z, {});
    if (!kinds.has(o.name)) kinds.set(o.name, []);
    kinds.get(o.name).push({ ...o, wx: w.x, wz: w.z });
  }
  kinds.set('雨遮', BUILDINGS.filter((b) => b.awnings?.some((a) => a.y0 < 3)).map((b) => ({
    wx: b.wx + Math.cos(b.heading) * b.hw, wz: b.wz - Math.sin(b.heading) * b.hw,
    collision: body([rect(b.hw, b.hl, 0, 0, 99), ...b.awnings], b.wx, b.wz, b.heading) })));
  return push(kinds, perKind);
}
export async function school() {
  await window.__sim.startLevel(0); window.__sim.step(1);
  const kinds = new Map();
  for (const o of SCHOOL_OBSTACLES) kinds.set(o.name, [...kinds.get(o.name) ?? [], o]);
  return push(kinds, 12);
}
// 雨傘：正面撞上算撞到行人，從旁邊只擦到傘面算擦撞行人雨傘，兩種車身都不會穿過傘；沒撐傘的人不受影響
export async function umbrellas() {
  const S = window.__sim, rows = {};
  const { peds, resetPeds } = await import('../js/peds.js'), { resetTraffic, resetPedIndex } = await import('../js/traffic.js');
  const { placeBusAt } = await import('../js/state.js'), { pedShape } = await import('../js/collide.js');
  await S.startLevel(4, { time: 'day', weather: 'rain' }); S.app.paused = true;
  const half = S.net.HALVES.find((h) => h.len > 150 && h.type.n > 1), q = half.P(half.len / 2, half.type.lanes.at(-1)), h = Math.atan2(q.tx, q.tz);
  for (const [name, lateral, umbrella, want] of [['正面', 0, true, '撞到行人'], ['擦過', 1.9, true, '擦撞行人雨傘'], ['傘外', 2.3, true, null], ['沒有傘', 1.9, false, null]]) {
    resetPeds(0); resetTraffic({ cars: 0, range: 1000 }); resetPeds(1, 1000);
    const p = peds[0], fx = Math.sin(h), fz = Math.cos(h);
    // 人站著面向公車，右手（傘）在公車這一側
    Object.assign(p, { cx: q.x - fz * lateral, cz: q.z + fx * lateral, px: -fx, pz: -fz, ux: fz, uz: -fx, s: 0, off: 0, offT: 0, dir: 1, walking: false, wait: 999, umbrella });
    p.x = p.cx; p.z = p.cz; resetPedIndex();
    placeBusAt(q.x - fx * 14, q.z - fz * 14, h); S.eng.on = true; S.bus.hand = false; S.step(260); S.bus.lastHit = null;   // 等上一次的扣分冷卻過去
    const score = S.game.score;
    let least = 9;
    for (let i = 0; i < 500 && !S.bus.lastHit; i++) {
      S.bus.v = 2.5; S.step(1);
      const w = warp(p.x, p.z, {});
      least = Math.min(least, gap(bodyInto({}, busShape(dims.zr, dims.zf), S.bus.x + Math.sin(S.bus.h) * dims.mid, S.bus.z + Math.cos(S.bus.h) * dims.mid, S.bus.h, S.bus.y), bodyInto({}, pedShape(p), w.x, w.z, S.bus.h + Math.PI, p.wy)));
    }
    rows[name] = { hit: S.bus.lastHit ?? null, points: S.game.score - score, gap: +least.toFixed(2) };
    if (rows[name].hit !== want) throw new Error(`${name} 判成 ${rows[name].hit}` + JSON.stringify(rows));
    const due = { 撞到行人: -300, 擦撞行人雨傘: -60 }[want];
    if (due && rows[name].points !== due) throw new Error(`${name} 扣分不對 ` + JSON.stringify(rows));
    if (least < -0.03) throw new Error(`${name} 穿過 ` + JSON.stringify(rows));
  }
  return rows;
}