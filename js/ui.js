// 提示訊息與市區計分
import { $ } from './config.js';
import { app, game } from './state.js';

export function toast(text, type = '') {
  const el = document.createElement('div');
  el.className = 'toast ' + type;
  el.textContent = text;
  $('toasts').appendChild(el);
  while ($('toasts').children.length > 3) $('toasts').firstChild.remove();
  setTimeout(() => el.remove(), 2800);
}
// 市區扣分表。輕重依道路交通管理處罰條例的罰鍰排，會傷人的再加重。
export const FINE = {
  hitPed: -300, hitScooter: -150, hitCar: -100, hitObject: -60,
  red: -100, yieldPed: -100,                                    // 第 53 條第 1 項 1800～5400 元；第 44 條第 2 項 1200～6000 元
  wrongWay: -60, yield: -50, doorOpen: -50,                     // 罰鍰不高，但容易出事
  redRight: -40,                                                // 第 53 條第 2 項，紅燈右轉 600～1800 元
  stopLine: -30, lwaitFull: -30, boxStop: -30,                  // 不遵守標線、號誌，第 60 條 900～1800 元
  innerLane: -30, boxJam: -30,                                  // 第 45 條第 1 項第 4 款 600～1800 元；第 58 條第 3 款 600～1200 元
  line: -30, laneUse: -30, cutCorner: -30, speeding: -30,       // 第 48、49、40 條
  signal: -30, lights: -30, earlyLeave: -30,                                 // 第 42 條 1200～3600 元
  stationSignal: -20, uTurnPause: -20, lwaitTail: -20, curb: -20,   // 大客車放寬
  harsh: -10,
};
export function addPoints(n, text, notify = true) {
  // 自由駕駛保留違規事件供規則檢查，但不累計分數。
  if (!app.free) game.score += n;
  const s = game.stats;
  if (n < 0) {
    const key = text.endsWith('，乘客站不穩') ? '行車不平順' : text;
    const item = s.penalties[key] || (s.penalties[key] = { count: 0, amount: 0 });
    item.count++;
    if (!app.free) { item.amount -= n; s.penaltyTotal -= n; }
  } else if (text === '完美停靠') s.perfect++;
  else if (text === '準點到站') s.onTime++;
  else if (text === '完成一圈') s.lapBonus += n;
  if (app.free) { if (notify && n < 0) toast(text, 'bad'); return; }
  if (notify) toast(`${text} ${n >= 0 ? '+' : '−'}${Math.abs(n)} 分`, n >= 0 ? 'good' : 'bad');
}