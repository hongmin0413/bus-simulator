// 環境條件（#33）：在獨立遊戲分頁執行 await (await import('./tests/environment.js')).all()，或單獨呼叫各項。失敗會丟出錯誤。
import { OBSTACLES, BUILDINGS } from '../js/world.js';
import { env, gripFactor, TIMES, WEATHERS } from '../js/environment.js';
import { act, polesNear } from '../js/traffic.js';
import { offRoad } from '../js/roadnet.js';
import { hillDistance } from '../js/hill.js';
import { postGap, bodyInto, busShape } from '../js/collide.js';
import { DEPOT, dims, warp, warpH } from '../js/config.js';
import { rig, syncBusMesh } from '../js/bus.js';
import { isOpen } from '../js/facades.js';
import { placeBusAt } from '../js/state.js';
import { FINE } from '../js/ui.js';
import { LEVELS, levelButtons } from '../js/levels.js';

const S = window.__sim;
const assert = (ok, text) => { if (!ok) throw new Error(text); };
const lampsOf = () => OBSTACLES.filter((o) => o.name === '撞到路燈');

// 路燈：不在路面上、不在建築裡、不貼著其他障礙物；車流的避讓格也查得到
export async function lamps() {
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
  // 總站內要有燈，停在每一格的公車都碰不到
  const B = {}, shape = busShape(dims.zr, dims.zf), inLot = [];
  for (const o of list) {
    const w = warp(o.x, o.z, {}), l = DEPOT.localInto(w.x, w.z, {});
    if (Math.abs(l.x - DEPOT.xc) < DEPOT.hw && l.z > DEPOT.wallZ && l.z < DEPOT.z0 + DEPOT.D) inLot.push({ ...o, wx: w.x, wz: w.z });
  }
  assert(inLot.length === 8, '總站路燈 ' + inLot.length);
  await S.startLevel(3);
  bodyInto(B, shape, S.bus.x, S.bus.z, S.bus.h, 0);
  const near = Math.min(...inLot.map((o) => postGap(B, o.wx, o.wz, o.r)));
  assert(near > 0.4, '起步位置離路燈太近 ' + near);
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

// 選單：點關卡先跳視窗，預選這一關上次的選擇，沒有紀錄才是白天晴天；駕訓班只有白天
export async function menu() {
  const $ = (id) => document.getElementById(id), box = $('envDialog'), shown = (key) => [...box.querySelectorAll(`[data-${key}]`)].filter((b) => !b.hidden);
  const chosen = () => ['time', 'weather'].map((k) => shown(k).filter((b) => b.getAttribute('aria-checked') === 'true').map((b) => b.dataset[k]).join()).join('-');
  const open = (n) => { levelButtons[n].click(); assert(box.open, '沒有跳出視窗'); return chosen(); };
  const start = async (n) => {
    $('envStart').click();
    for (let i = 0; i < 200 && !(S.app.running && S.app.level === n && !document.querySelector('.busy')); i++) await new Promise((r) => setTimeout(r, 50));
    assert(S.app.level === n && !box.open, '沒有進關');
  };
  for (const [n, L] of LEVELS.entries()) {
    assert(open(n) === 'day-clear', L.name + ' 沒有預選白天晴天：' + chosen());
    assert(shown('time').length * shown('weather').length === (L.school ? 2 : 6), L.name + ' 的組合數不對');
    shown('weather')[1].click(); if (!L.school) shown('time')[2].click();   // 取消不記錄
    $('envCancel').click();
    assert(!box.open && open(n) === 'day-clear', '取消後不應記錄');
    $('envCancel').click();
  }
  open(2); shown('time')[1].click(); shown('weather')[1].click(); await start(2);
  assert(env.time === 'dusk' && env.rain, '按開始沒有套用選擇');
  open(0); shown('weather')[1].click(); await start(0);
  assert(env.time === 'day' && env.rain, '駕訓班沒有套用雨天');
  assert(open(2) === 'dusk-rain', '沒有記住這一關：' + chosen()); $('envCancel').click();
  assert(open(3) === 'day-clear', '別關的選擇影響到這一關：' + chosen()); $('envCancel').click();
  assert(open(0) === 'day-rain', '駕訓班沒有記住：' + chosen()); $('envCancel').click();
  return JSON.parse(localStorage.getItem('bus-env'));
}

// 車側燈與車頂示廓燈：關燈是暗的，開大燈微亮，方向燈亮起時最亮，滅的瞬間回到微亮；另一側不受影響
export async function sideLamps() {
  const sum = (m) => m.color.r + m.color.g + m.color.b, out = {};
  for (const level of [0, 3]) {
    await S.startLevel(level); S.app.paused = true;
    const read = () => { syncBusMesh(); return [rig.sideMat.L, rig.sideMat.R, rig.topMat.front, rig.topMat.rear].map(sum); };
    S.bus.headlights = 0; const off = read();
    S.bus.headlights = 1; const low = read();
    assert(low.every((v, i) => v > off[i] * 2), '開大燈時側燈與示廓燈沒有亮');
    S.setSignal('L');
    let hi = 0, lo = Infinity;
    for (let i = 0; i < 120; i++) { S.step(1); const v = read(); hi = Math.max(hi, v[0]); lo = Math.min(lo, v[0]); assert(v[1] === low[1], '另一側被影響'); }
    assert(hi > low[0] * 1.2 && Math.abs(lo - low[0]) < 1e-6, `方向燈沒有比大燈亮：${hi} ${low[0]} ${lo}`);
    out[level] = { off: off[0], low: low[0], signal: hi };
  }
  return out;
}

// 店家營業時間：早餐店傍晚與晚上都不亮
export function shops() {
  for (const time of ['dusk', 'night']) {
    assert(!isOpen('朝日早餐', time) && !isOpen('', time) && !isOpen('自強國小', time), time + ' 不該亮的亮了');
    assert(isOpen('小滿食堂', time) && isOpen('永安藥局', time) && isOpen('圓環夜市', time), time + ' 該亮的沒亮');
  }
  assert(isOpen('大成五金', 'dusk') && !isOpen('大成五金', 'night') && !isOpen('小滿食堂', 'day'), '營業時間錯誤');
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
  assert(wet / dry > 1.3 && wet / dry < 1.5, `濕路煞停 ${wet.toFixed(1)}，乾路 ${dry.toFixed(1)}`);
  return { dry: +dry.toFixed(2), wet: +wet.toFixed(2) };
}

// 燈光扣分。直接固定車速，不管路線
export async function lights() {
  const key = { off: '未依規定使用燈光（未開頭燈）', high: '未依規定使用燈光（未改用近光燈）' };
  const drive = async (when, headlights, seconds, { car = false, wiper = true, level = 3, speed = 5 } = {}) => {
    await S.startLevel(level, when);
    S.app.paused = true; S.eng.on = true; S.bus.headlights = headlights; S.bus.wiper = wiper;
    act.length = 0;
    const { checkLights } = await import('../js/rules.js');
    if (car) act.push({ parked: false, x: S.bg.x + S.bg.fx * 50, z: S.bg.z + S.bg.fz * 50, h: Math.atan2(S.bg.fx, S.bg.fz) + Math.PI });
    S.bus.v = speed;
    for (let i = 0; i < seconds * 60; i++) { S.app.time += 1 / 60; checkLights(1 / 60); }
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
    ['晚上不開燈 5 分鐘', await drive(night, 0, 300), `1,0,${-FINE.lights}`],
    ['晚上不開燈超過 6 分鐘', await drive(night, 0, 380), `2,0,${-2 * FINE.lights}`],
    ['晚上不開燈超過 6 公里', await drive(night, 0, 310, { speed: 20 }), `2,0,${-2 * FINE.lights}`],
    ['晚上開近光', await drive(night, 1, 60, { car: true }), '0,0,0'],
    ['晚上開遠光、前方沒車', await drive(night, 2, 60), '0,0,0'],
    ['晚上開遠光會車', await drive(night, 2, 10, { car: true }), `0,1,${-FINE.lights}`],
    ['雨天不開燈', await drive(rain, 0, 10), `1,0,${-FINE.lights}`],
    ['雨天不開雨刷只提示', await drive(rain, 1, 60, { wiper: false }), '0,0,0'],
  ];
  const failed = cases.filter(([, got, want]) => got !== want);
  assert(!failed.length, JSON.stringify(failed));
  await drive(rain, 1, 60, { level: 0, wiper: false });
  assert(S.school.score === 100, '駕訓班雨刷只提示');
  await drive(rain, 0, 400, { level: 0 });
  assert(S.school.score === 84, '駕訓班未開頭燈只扣一次 16 分：' + S.school.score);
  return cases.length + 2;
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
  for (const f of [lamps, laneClear, switching, menu, sideLamps, shops, braking, lights]) out[f.name] = await f();
  return out;
}