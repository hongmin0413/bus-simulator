// 到站服務：開關門、乘客上下車、載客服務分與下一站
import { loopLength } from './hill.js';
import { rand, DEPOT } from './config.js';
import { stops, updateFigs, beam, route } from './world.js';
import { checkArrive, startDepart } from './rules.js';
import { bus, bg, eng, game, zone, app, busCenter } from './state.js';
import { toast, addPoints, FINE } from './ui.js';
import { sfx } from './audio.js';
import { rig, setBusSign, setStopDisplay } from './bus.js';
import { signalAllowance } from './roadnet.js';

export function setNextStop(i) {
  game.next = i;
  if (!stops[i]) { setStopDisplay(''); return; }   // 自由駕駛沒有站
  setStopDisplay(stops[i]?.name);
  game.bell = false;
  zone.inZone = false;
  const s = stops[i];
  game.timeLeft = legTime(i) * game.timeMul;
  beam.position.set(s.wx, 25 + s.wy, s.wz);
  beam.updateMatrix();
  beam.updateMatrixWorld(true);
}

// 第 i 站的時限（秒，未乘倍率）：沿路線要開的距離（上一站或總站門口到這一站）每 6 公尺 1 秒，加 25 秒，
// 再加途中每個號誌路口紅燈長度的一半（js/roadnet.js 的 signalAllowance）
export function legTime(i) {
  const s = stops[i], prev = i > 0 ? stops[i - 1] : { leg: 0, s: DEPOT.xc - (route.halves[0]?.from.x ?? 0) };
  let dist = 0, wait = 0;
  for (let k = prev.leg; k <= s.leg; k++) {
    if (k < s.leg && route.halves[k].to.kind === 'hill') dist += loopLength - 8;
    dist += (k === s.leg ? s.s : route.halves[k].len) - (k === prev.leg ? prev.s : 0);
    if (k < s.leg) wait += signalAllowance(route.halves[k], route.halves[k + 1]);
  }
  return Math.max(0, dist) / 6 + 25 + wait;
}

export function toggleDoors() {
  if (!app.running || app.paused) return;
  if (!bus.doors) {
    if (Math.abs(bus.v) > 0.2) { toast('請先完全停車'); return; }
    bus.doors = true;
    sfx.doorStart(true);
    if (!app.school && !app.free && !game.final && !game.lapDone && zone.inZone && !game.serviced.has(game.next)) {
      game.serviced.add(game.next);
      checkArrive();
      const s = stops[game.next];
      const last = game.next === stops.length - 1;   // 最後一站：車上所有人都要下車，也不再上人（接著回總站）
      const alight = last ? game.onboard.length : game.onboard.filter((d) => d === game.next).length;
      game.service = {
        stop: game.next, alight, passengerPoints: 0, t: 0.7, done: false, last,
        board: last ? 0 : Math.min(s.waiting, rig.pax.length - (game.onboard.length - alight)),
        perfect: Math.abs(zone.along) < 1.5 && Math.abs(zone.lat) < 0.8,
        onTime: game.timeLeft > 0,
      };
    }
  } else {
    if (game.service && !game.service.done) { return; }
    bus.doors = false;
    sfx.doorStart(false);
    if (game.service) finishStop();
  }
}

// 這一站結束：關門時，或乘客上下車完（或沒上下完）門開著就開走時。換下一站（最後一站之後回總站）
function finishStop() {
  game.service = null;
  zone.inZone = false;
  if (game.next === stops.length - 1) {   // 最後一站：回總站倒車入庫（停好才算完成一圈）
    game.final = true; game.finalT = 0; game.timeLeft = 120 * game.timeMul;
    const w = DEPOT.w(DEPOT.cx, DEPOT.cz);   // 總站是不跟著城市彎的長方形，要用 DEPOT.w 轉世界座標（用 warp 光柱會偏掉）
    beam.position.set(w[0], 25, w[1]);
    beam.updateMatrix();
    beam.updateMatrixWorld(true);
    setStopDisplay('');
    setBusSign('不載客');   // 最後一站之後路線牌改成「不載客」（回總站；真實客運的寫法查不到，先用意思最明確的字）；下次開始關卡時 main.js 會換回路線牌
    toast('回總站', 'good');   // 怎麼走交給轉彎提示（2026-12-09 使用者：第 4 關最後一站後寫「前方路口左轉」，其實還要直行過一個路口；第 3 關也一樣）
  } else setNextStop(game.next + 1);
}

export function updateService(dt) {
  if (app.school || app.free) return;   // 自由駕駛：不載客、沒有時限與終點
  if (!game.started && eng.on && !bus.hand) game.started = true;   // 第一次發動並放開手煞車才開始計時
  if (game.started && !game.service) game.timeLeft -= dt;
  // 回總站倒車入庫：車身中心在中間那格（左右偏差 1 公尺內、前後 1.5 公尺內）、車頭朝北（偏差 10 度內）、停住，還要換 N 檔、拉手煞車、關大燈與雨刷、熄火，撐 1 秒才算完成一圈（使用者）
  if (game.final) {
    const c = busCenter(), p = DEPOT.pose(c.x, c.z, bus.h);   // 用世界座標跟長方形車位比（車位不跟著城市彎）
    const ok = Math.abs(p.dx) < 1.0 && Math.abs(p.dz) < 1.5 && Math.abs(p.dh) < 0.18 && Math.abs(bus.v) < 0.15 && eng.gear === 'N' && !eng.on && bus.hand && !bus.headlights && !bus.wiper;
    game.finalT = ok ? game.finalT + dt : 0;
    if (game.finalT > 1) { game.final = false; addPoints(100, '完成一圈'); game.lapDone = true; }
  }
  // 下車鈴：快到站時（150 公尺內），車上有人要在這一站下車就會按鈴
  if (!game.final && !game.bell && !bus.doors && zone.dist > 20 && zone.dist < 150 && game.onboard.includes(game.next)) { game.bell = true; sfx.bell(); }
  // 各站陸續有新乘客來候車
  for (const s of stops) {
    if (s.waiting >= s.max || (game.service && game.service.stop === s.idx)) continue;
    s.regen -= dt;
    if (s.regen <= 0) { s.waiting++; s.regen = rand(5, 11) / s.crowd; updateFigs(s); }
  }

  const sv = game.service;
  // 門開著就開走（2026-12-03 使用者：車門沒關也能起步）：還沒上下完的乘客就不上下了——要下車的留在車上、下一站再下（最後一站就直接下車），要上車的留在站牌；扣分。
  // 這一站就此結束（換下一站），不然門要等乘客上下完才能關、車子在動乘客又不會上下，會關不了門
  if (sv && Math.abs(bus.v) > 1) {
    if (!sv.done) {
      sv.done = true;
      if (sv.alight > 0) {
        if (sv.last) game.onboard.length = 0;
        else game.onboard.forEach((d, k) => { if (d === sv.stop) game.onboard[k] = (sv.stop + 1) % stops.length; });
      }
      addPoints(FINE.earlyLeave, '乘客還沒上下完就開走');
      startDepart();
    }
    finishStop();
    return;
  }
  if (!sv || sv.done || bus.doorT < 1 || Math.abs(bus.v) > 0.2) return;   // 車子在動時乘客不上下車
  sv.t -= dt;
  if (sv.t > 0) return;
  sv.t = 0.3;
  const s = stops[sv.stop];
  if (sv.alight > 0) {
    game.onboard.splice(sv.last ? 0 : game.onboard.indexOf(sv.stop), 1);
    sv.alight--; game.served++;
  } else if (sv.board > 0) {
    s.waiting--; updateFigs(s);
    game.onboard.push((sv.stop + 1 + Math.floor(Math.random() * (stops.length - 1))) % stops.length);
    sv.board--; sv.passengerPoints += 15; game.score += 15;
    game.stats.boarded++; game.stats.passengerPoints += 15;
  } else {
    sv.done = true;
    startDepart();   // 乘客上下車完就開始等起步，之後車子一動就檢查有沒有打左燈（2026-12-03 使用者：現在可以不關門就起步，原本關門才開始算，開著門走就不會判）
    if (sv.passengerPoints) toast(`載客服務 +${sv.passengerPoints} 分`, 'good');
    if (sv.perfect) addPoints(20, '完美停靠');
    if (sv.onTime) addPoints(30, '準點到站');
  }
}