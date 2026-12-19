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