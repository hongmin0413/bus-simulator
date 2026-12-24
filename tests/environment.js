// 環境條件（#33）：在獨立遊戲分頁執行 await (await import('./tests/environment.js')).all()，或單獨呼叫各項。失敗會丟出錯誤。
import { OBSTACLES, BUILDINGS } from '../js/world.js';
import { env, gripFactor, TIMES, WEATHERS } from '../js/environment.js';
import { act, polesNear } from '../js/traffic.js';
import { offRoad } from '../js/roadnet.js';
import { hillDistance } from '../js/hill.js';
import { postGap, bodyInto, busShape } from '../js/collide.js';
import { dims, warp, warpH } from '../js/config.js';
import { placeBusAt } from '../js/state.js';
import { FINE } from '../js/ui.js';
import { LEVELS, levelButtons } from '../js/levels.js';

const S = window.__sim;
const assert = (ok, text) => { if (!ok) throw new Error(text); };
const lampsOf = () => OBSTACLES.filter((o) => o.name === '撞到路燈');

// 路燈：不在路面上、不在建築裡、不貼著其他障礙物；車流的避讓格也查得到
export function lamps() {
  const list = lampsOf(), bad = [];
  for (const o of list) {
    const w = warp(o.x, o.z, {}), at = `(${o.x.toFixed(1)},${o.z.toFixed(1)})`;
    const road = o.x > 736 ? hillDistance(o.x, o.z) : offRoad(o.x, o.z);
    if (road < 0.5) bad.push('在路面上' + at + road.toFixed(2));
    if (BUILDINGS.some((b) => { const dx = w.x - b.wx, dz = w.z - b.wz, c = Math.cos(b.heading), n = Math.sin(b.heading); return Math.abs(dx * c - dz * n) < b.hw + o.r && Math.abs(dx * n + dz * c) < b.hl + o.r; })) bad.push('在建築裡' + at);
    if (OBSTACLES.some((q) => q !== o && !q.collision && Math.hypot(q.x - o.x, q.z - o.z) < q.r + o.r + 0.3)) bad.push('貼著障礙物' + at);
    if (![...polesNear(o.x, o.z, 4)].includes(o)) bad.push('車流查不到' + at);
  }
  assert(list.length > 200, '路燈太少 ' + list.length);
  assert(!bad.length, `${bad.length} 處：` + bad.slice(0, 6).join('；'));
  return { count: list.length };
}

// 每種環境都能進關，再回到白天晴天時所有參數還原
export async function switching() {
  const seen = [];
  for (const [time] of TIMES) for (const [weather] of WEATHERS) {
    await S.startLevel(1, { time, weather }); S.step(2);
    assert(env.time === time && env.weather === weather, `${time}-${weather} 沒有套用`);
    assert(env.dark === (time !== 'day' || weather === 'rain'), '要不要開燈判斷錯誤');
    seen.push(time + '-' + weather);
  }
  await S.startLevel(0, { time: 'night', weather: 'rain' });
  assert(env.time === 'day' && env.rain, '駕訓班只能是白天');
  await S.startLevel(3);
  assert(!env.dark && gripFactor() === 1, '預設要是白天晴天');
  return seen;
}

// 選單：點關卡先跳視窗，預選白天晴天；駕訓班只有白天
export async function menu() {
  const box = document.getElementById('envPick'), shown = (key) => [...document.querySelectorAll(`[data-env="${key}"] button`)].filter((b) => !b.hidden);
  const chosen = () => ['time', 'weather'].map((k) => shown(k).filter((b) => b.getAttribute('aria-checked') === 'true').map((b) => b.dataset.v).join()).join('-');
  for (const [n, L] of LEVELS.entries()) {
    levelButtons[n].click();
    assert(box.open && chosen() === 'day-clear', L.name + ' 沒有預選白天晴天：' + chosen());
    assert(shown('time').length * shown('weather').length === (L.school ? 2 : 6), L.name + ' 的組合數不對');
    shown('weather')[1].click(); if (!L.school) shown('time')[2].click();   // 改選之後取消，下次仍要預選回來
    document.getElementById('envCancel').click();
    assert(!box.open, '返回沒有關閉');
  }
  levelButtons[2].click(); shown('time')[1].click(); shown('weather')[1].click();
  document.getElementById('envGo').click();
  for (let i = 0; i < 100 && !(S.app.running && S.app.level === 2 && env.time === 'dusk'); i++) await new Promise((r) => setTimeout(r, 50));
  assert(env.time === 'dusk' && env.rain && S.app.level === 2, '按開始沒有套用選擇');
  return true;
}

// 直線煞停距離：雨天比晴天長，倍數等於抓地力比
export async function braking() {
  const run = async (weather) => {
    await S.startLevel(1, { time: 'day', weather });
    const h = S.net.HALVES.filter((q) => q.type.name === 'L').sort((a, b) => b.len - a.len)[0], P = h.P(h.sIn + 15, 7);
    placeBusAt(P.x, P.z, Math.atan2(P.tx, P.tz));
    S.app.paused = true; S.eng.on = true; S.bus.hand = false; S.input.clutch = 1; S.input.brake = 1; S.bus.brakeP = 1; S.bus.v = 11;
    const x = S.bus.x, z = S.bus.z; let n = 0;
    while (S.bus.v > 0 && n++ < 600) S.step(1);
    S.input.brake = S.input.clutch = 0;
    return Math.hypot(S.bus.x - x, S.bus.z - z);
  };
  const dry = await run('clear'), wet = await run('rain');
  assert(wet / dry > 1.1 && wet / dry < 1.2, `濕路煞停 ${wet.toFixed(1)}，乾路 ${dry.toFixed(1)}`);
  return { dry: +dry.toFixed(2), wet: +wet.toFixed(2) };
}

// 燈光扣分。直接固定車速，不管路線
export async function lights() {
  const key = { off: '未依規定使用燈光（未開頭燈）', high: '未依規定使用燈光（未改用近光燈）' };
  const drive = async (when, headlights, seconds, { car = false, wiper = true, level = 3 } = {}) => {
    await S.startLevel(level, when);
    S.app.paused = true; S.eng.on = true; S.bus.headlights = headlights; S.bus.wiper = wiper;
    act.length = 0;
    const { checkLights } = await import('../js/rules.js');
    if (car) act.push({ parked: false, x: S.bg.x + S.bg.fx * 50, z: S.bg.z + S.bg.fz * 50, h: Math.atan2(S.bg.fx, S.bg.fz) + Math.PI });
    S.bus.v = 5;
    for (let i = 0; i < seconds * 60; i++) checkLights(1 / 60);
    S.bus.v = 0; act.length = 0;
    const p = S.game.stats.penalties;
    return [p[key.off]?.count ?? 0, p[key.high]?.count ?? 0, S.game.stats.penaltyTotal].join();
  };
  const night = { time: 'night', weather: 'clear' }, rain = { time: 'day', weather: 'rain' }, clear = { time: 'day', weather: 'clear' };
  const cases = [
    ['白天晴天不開燈', await drive(clear, 0, 60), '0,0,0'],
    ['白天晴天開遠光', await drive(clear, 2, 60, { car: true }), '0,0,0'],
    ['晚上不開燈 5 秒', await drive(night, 0, 5), '0,0,0'],
    ['晚上不開燈 10 秒', await drive(night, 0, 10), `1,0,${-FINE.lights}`],
    ['晚上不開燈 40 秒', await drive(night, 0, 40), `2,0,${-2 * FINE.lights}`],
    ['晚上開近光', await drive(night, 1, 60, { car: true }), '0,0,0'],
    ['晚上開遠光、前方沒車', await drive(night, 2, 60), '0,0,0'],
    ['晚上開遠光會車', await drive(night, 2, 10, { car: true }), `0,1,${-FINE.lights}`],
    ['雨天不開燈', await drive(rain, 0, 10), `1,0,${-FINE.lights}`],
    ['雨天不開雨刷只提示', await drive(rain, 1, 60, { wiper: false }), '0,0,0'],
  ];
  const failed = cases.filter(([, got, want]) => got !== want);
  assert(!failed.length, JSON.stringify(failed));
  await drive(rain, 0, 60, { level: 0, wiper: false });
  assert(S.school.score === 100, '駕訓班沒有燈光項目，不可扣分');
  return cases.length + 1;
}

// 公車沿自己的車道開過每一段路，車身（含車頭車尾）不會碰到路燈
export function laneClear() {
  const bad = [], B = {}, shape = busShape(dims.zr, dims.zf), all = lampsOf().map((o) => ({ ...o, ...((w) => ({ wx: w.x, wz: w.z }))(warp(o.x, o.z, {})) }));
  for (const h of S.net.HALVES) for (let i = 0; i < h.type.n; i++) for (let s = h.sIn; s < h.sOut; s += 3) {
    const P = h.P(s, S.net.laneCenter(h, i)), w = warp(P.x, P.z, {});
    bodyInto(B, shape, w.x, w.z, warpH(P.x, P.z, Math.atan2(P.tx, P.tz)), 0);
    for (const o of all) if (Math.abs(o.wx - w.x) < 9 && Math.abs(o.wz - w.z) < 9 && postGap(B, o.wx, o.wz, o.r) < 0.15) bad.push(`${o.x.toFixed(0)},${o.z.toFixed(0)}`);
  }
  assert(!bad.length, bad.length + ' 處太近：' + [...new Set(bad)].slice(0, 6).join(' '));
  return true;
}

export async function all() {
  const out = {};
  for (const f of [lamps, laneClear, switching, menu, braking, lights]) out[f.name] = await f();
  return out;
}