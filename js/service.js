// 到站服務：開關門、乘客上下車、車資與下一站
import { CAP, rand, warp, fmt, DEPOT, angDiff } from './config.js';
import { stops, updateFigs, beam } from './world.js';
import { resetRules, checkArrive, startDepart } from './rules.js';
import { bus, bg, eng, game, zone, app, placeBusAt, busCenter } from './state.js';
import { setGear } from './engine.js';
import { toast, addMoney } from './ui.js';
import { sfx } from './audio.js';
import { schoolResetPose } from './school.js';
import { setBusSign } from './bus.js';

export function setNextStop(i) {
  game.next = i;
  game.bell = false;
  const s = stops[i], w = warp(s.x, s.z);
  game.timeLeft = ((Math.abs(s.x - bg.x) + Math.abs(s.z - bg.z)) / 6 + 25) * game.timeMul;
  stops.forEach((o) => (o.zoneMat.opacity = o === s ? 0.5 : 0.15));
  beam.position.set(w.x, 25, w.z);
}

export function resetBus() {
  if (bus.doors) return;
  if (app.school) {   // 駕訓班：回到目前這一項的起點
    const p = schoolResetPose();
    Object.assign(bus, { x: p.x, z: p.z, h: p.h, v: 0, steer: 0, hand: true });
    setGear('N');
    toast('回到這一項的起點');
    return;
  }
  const s = stops[(game.next + stops.length - 1) % stops.length];
  placeBusAt(s.x, s.z, s.heading);
  setGear('N');
  bus.hand = true;
  resetRules();
  toast('回到 ' + s.name);
}

export function toggleDoors() {
  if (!app.running || app.paused) return;
  if (!bus.doors) {
    if (Math.abs(bus.v) > 0.2) { toast('請先完全停車'); return; }
    bus.doors = true;
    sfx.doorOpen();
    if (zone.inZone && !app.school) {
      checkArrive();
      const s = stops[game.next];
      const last = game.next === stops.length - 1;   // 最後一站：車上所有人都要下車，也不再上人（接著回總站）
      const alight = last ? game.onboard.length : game.onboard.filter((d) => d === game.next).length;
      game.service = {
        stop: game.next, alight, fare: 0, t: 0.7, done: false, last,
        board: last ? 0 : Math.min(s.waiting, CAP - (game.onboard.length - alight)),
        perfect: Math.abs(zone.along) < 1.5 && Math.abs(zone.lat) < 0.8,
        onTime: game.timeLeft > 0,
      };
    }
  } else {
    if (game.service && !game.service.done) { return; }
    bus.doors = false;
    sfx.doorClose();
    if (game.service) {
      game.service = null;
      startDepart();
      if (game.next === stops.length - 1) {   // 最後一站：回總站倒車入庫（停好才算完成一圈）
        game.final = true; game.finalT = 0; game.timeLeft = 120 * game.timeMul;
        const w = DEPOT.w(DEPOT.cx, DEPOT.cz);   // 總站是不跟著城市彎的長方形，要用 DEPOT.w 轉世界座標（用 warp 光柱會偏掉）
        stops.forEach((o) => (o.zoneMat.opacity = 0.15));
        beam.position.set(w[0], 25, w[1]);
        setBusSign('不載客');   // 最後一站之後路線牌改成「不載客」（回總站；真實客運的寫法查不到，先用意思最明確的字）；下次開始關卡時 main.js 會換回路線牌
        toast('回總站：倒車入庫到中間那格', 'good');
      } else setNextStop(game.next + 1);
    }
  }
}

export function updateService(dt) {
  if (app.school) return;
  if (!game.started && eng.on && !bus.hand) game.started = true;   // 第一次發動並放開手煞車才開始計時
  if (game.started && !game.service) game.timeLeft -= dt;
  // 回總站倒車入庫：車身中心在中間那格（左右偏差 1 公尺內、前後 1.5 公尺內）、車頭朝北（偏差 10 度內）、停住，還要換 N 檔、熄火、拉手煞車，撐 1 秒才算完成一圈（使用者）
  if (game.final) {
    const c = busCenter(), p = DEPOT.pose(c.x, c.z, bus.h);   // 用世界座標跟長方形車位比（車位不跟著城市彎）
    const ok = Math.abs(p.dx) < 1.0 && Math.abs(p.dz) < 1.5 && Math.abs(p.dh) < 0.18 && Math.abs(bus.v) < 0.15 && eng.gear === 'N' && !eng.on && bus.hand;
    game.finalT = ok ? game.finalT + dt : 0;
    if (game.finalT > 1) { game.final = false; addMoney(100, '完成一圈'); game.lapDone = true; }
  }
  // 下車鈴：快到站時（150 公尺內），車上有人要在這一站下車就會按鈴
  if (!game.bell && !bus.doors && zone.dist > 20 && zone.dist < 150 && game.onboard.includes(game.next)) { game.bell = true; sfx.bell(); }
  // 各站陸續有新乘客來候車
  for (const s of stops) {
    if (s.waiting >= s.max || (game.service && game.service.stop === s.idx)) continue;
    s.regen -= dt;
    if (s.regen <= 0) { s.waiting++; s.regen = rand(5, 11) / s.crowd; updateFigs(s); }
  }

  const sv = game.service;
  if (!sv || sv.done || bus.doorT < 1) return;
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
    sv.board--; sv.fare += 15; game.money += 15;
  } else {
    sv.done = true;
    if (sv.fare) toast(`車資 +$${fmt(sv.fare)}`, 'good');
    if (sv.perfect) addMoney(20, '完美停靠');
    if (sv.onTime) addMoney(30, '準點到站');
  }
}