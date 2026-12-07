// 交通違規與行車平順度判定：闖紅燈、超速、逆向、轉彎或變換車道沒打方向燈、進站出站沒打方向燈。全部用公車的格子座標（bg）判斷
import { checkWheelTrace, resetWheelTrace } from './road-markings.js';
import { protectedJunction, EAST, SOUTH, LIMIT_KMH, ROAD_V, ROAD_H, nodeOf, hasLight, DEPOT, dims, stopDist, hasBox, ownRoad, crossRoad, STOP_LINE, EDGE, unwarp } from './config.js';
import { lightState } from './world.js';
import { bus, bg, app, game } from './state.js';
import { addPoints } from './ui.js';
import { schoolTech } from './school.js';
import { act } from './traffic.js';

const NEAR = 14;   // 離路口邊緣這麼近就算「正在過路口」：大客車轉彎要甩很大，這一段不判逆向與變換車道
let approach = null, junction = null, depotFined = false, depotDeparture = false;
let speedingT = 0, wrongT = 0, laneCool = 0;
let depotEntryFined = false, boxStopped = 0, boxFined = false;
let zone = null;        // 進入路口範圍時記下的行車方向與時間；不在路口範圍時為 null
let lane = null;        // 目前在第幾個車道（由內往外，-1 = 壓到對向）；剛離開路口或重設後為 null
const sigT = { L: -99, R: -99 };   // 左、右方向燈最後一次亮著的時間
let wasInLot = true;    // 上一格是不是在總站裡（開場在總站裡；出去時要檢查方向燈）
let doorFined = false;  // 這次開門已經因為開著門行駛扣過錢（關門後重置）
let departT = null;     // 在站牌乘客上下車完的時間；之後起步時要檢查有沒有打左燈。不在等起步時為 null

// ── 行車平順度：車上有站著的乘客，頓一下就會站不穩 ──
// 數值是參考一般說法估的：公車平常的加減速約 1～1.5 m/s²，超過 2.5～3 站著的人就抓不住
let hardT = 0, comfortCool = 0, prevV = 0, prevA = 0;
// hit：這一格有沒有發生碰撞（碰撞另外扣分，不算在這裡）。判斷用的是 bus.jolt：平滑過（約 0.1 秒）的加減速度
export function updateComfort(dt, hit) {
  comfortCool -= dt;
  const a = bus.jolt, v = bus.v;
  let why = '';
  if (hit) hardT = 0;
  else if (Math.abs(prevV) > 0.02 && v === 0 && prevA < -STOP_JOLT) why = '煞停太頓';   // 車停住前的那一刻還踩得很重，乘客會往前撲
  else if (Math.abs(a) > SPIKE) why = a < 0 ? '急煞' : '起步或換檔太猛';               // 瞬間的一大下：離合器放太快、轉速沒對上、重踩煞車
  else {
    hardT = Math.abs(a) > HARD ? hardT + dt : 0;                                          // 持續的大加減速
    if (hardT > 0.5) why = a < 0 ? '急煞' : '急加速';
  }
  // 駕訓班沒有乘客：同樣的情況算「其他技術操作不當」，每次扣 2 分
  if (why && comfortCool <= 0) { if (app.school) schoolTech(why + '（操作不當）'); else addPoints(-10, why); comfortCool = 4; hardT = 0; }
  prevV = v; prevA = a;
}
const STOP_JOLT = 2.4, SPIKE = 4.2, HARD = 3;

export function resetRules() {
  resetWheelTrace();
  depotEntryFined = boxFined = false; boxStopped = 0;
  hardT = 0; comfortCool = 0; prevV = 0; prevA = 0;
  approach = junction = null; depotFined = depotDeparture = false; speedingT = 0; wrongT = 0; laneCool = 0; zone = null; lane = null; departT = null; wasInLot = true; doorFined = false;
  sigT.L = sigT.R = -99;
}

// 進站：在停靠區開門時呼叫。靠邊停車前要打右燈（開門前 8 秒內打過就算）
export function checkArrive() {
  if (app.time - sigT.R > 8) addPoints(-20, '進站未打方向燈');
}
// 出站：在站牌乘客上下車完時呼叫（不是關門時：門開著也能起步）。之後車子一起步就檢查有沒有打左燈
export function startDepart() { departT = app.time; }
export const waitingDepart = () => departT !== null;
// 這一側的方向燈現在是不是亮著（提示用）
export const signalOn = (side) => bus.signal === side && !bus.hazard;

// 車門沒關就起步（真實的車開著門也開得動，所以不擋，只扣分）：車子動起來（超過 1 km/h）時車門還開著，每次開門只扣一次。駕訓班也要判，所以獨立出來
export function checkDoors() {
  if (!bus.doors) doorFined = false;
  else if (!doorFined && Math.abs(bus.v) > 0.3) { doorFined = true; if (app.school) schoolTech('車門未關起步'); else addPoints(-50, '車門未關起步'); }
}

// 依車頭邊緣判定標線。世界座標先轉回格子，才會跟著彎路。
const nose = [{}, {}, {}];
const clearOf = (p, d, i, j) => (EAST[i] - p.x) * d.x + (SOUTH[j] - p.z) * d.z;
const lateral = (p, d, i, j) => (p.z - SOUTH[j]) * d.x - (p.x - EAST[i]) * d.z;

function checkApproach(i, j, d) {
  const road = ownRoad(d, i, j), box = hasBox(d, i, j), stop = stopDist(d, i, j, false);
  const edge = crossRoad(d, i, j).half;
  const u = Math.min(clearOf(nose[0], d, i, j), clearOf(nose[1], d, i, j), clearOf(nose[2], d, i, j));
  if (u < edge - 4 || u > stop + 5 || Math.abs(lateral(nose[1], d, i, j)) > road.half + 1.5) {
    approach = null;
    return;
  }
  if (!approach || approach.i !== i || approach.j !== j || approach.d.x !== d.x || approach.d.z !== d.z) {
    approach = { i, j, d, past: false, red: false, inMoto: false, motoFined: false, ran: false };
  }
  const red = lightState(i, j, d.x ? 0 : 1, lateral(nose[1], d, i, j) >= 0 && lateral(nose[1], d, i, j) < road.bounds[1]) === 'r';
  const limit = stop + (box ? 0.15 : 0.2);
  const past = nose.some(p => {
    const lat = lateral(p, d, i, j);
    return lat >= (box ? 0.52 : 0.3) && lat <= road.half - EDGE && clearOf(p, d, i, j) < limit;
  });
  if (red && past && !approach.past && !approach.red) {
    addPoints(-40, '紅燈越過停止線');
    approach.red = true;
  }
  approach.past = past;
  const inMoto = box && nose.some(p => {
    const lat = lateral(p, d, i, j), dist = clearOf(p, d, i, j);
    return lat >= 0.52 && lat <= road.half - EDGE - 0.35 && dist < limit && dist > edge + STOP_LINE + 0.75;
  });
  if (red && inMoto && !approach.inMoto && !approach.motoFined) {
    addPoints(-30, '紅燈駛入機車停等區');
    approach.motoFined = true;
  }
  approach.inMoto = inMoto;
  if (u < edge && u >= edge - 4 && bus.v > 0.1 && !approach.ran) {
    if (red) addPoints(-100, '闖紅燈');
    approach.ran = true;
  }
}

// 檢查車頭繼續前進時，是否會在來車通過前切入它的路徑。
function crossesTraffic(car, maxAhead) {
  const p = nose[1], dx = car.x - p.x, dz = car.z - p.z;
  if (Math.abs(dx) > 33 || Math.abs(dz) > 33) return false;
  const cross = bg.fx * car.fz - bg.fz * car.fx;
  if (Math.abs(cross) < 0.25) return false;
  const ahead = (dx * car.fz - dz * car.fx) / cross;
  const carAhead = (dx * bg.fz - dz * bg.fx) / cross;
  if (ahead < -1.4 || ahead > maxAhead || carAhead < -car.len / 2) return false;
  return carAhead <= car.len / 2 + 2 + Math.max(0, car.v) * (1.1 + Math.max(0, ahead) / Math.max(1.5, bus.v));
}

function checkYield(i, j, d, lit) {
  const p = nose[1], edge = crossRoad(d, i, j).half;
  if (Math.abs(p.x - EAST[i]) > ROAD_V[i].half + 7 || Math.abs(p.z - SOUTH[j]) > ROAD_H[j].half + 7) {
    junction = null;
    return;
  }
  if (!junction || junction.i !== i || junction.j !== j) junction = { i, j, d, fined: false };
  if (junction.fined || bus.v <= 0.25 || clearOf(p, junction.d, i, j) > edge + 0.5) return;
  const entry = junction.d;
  const leftward = entry.x * bg.fz - entry.z * bg.fx < -0.25;
  if (lit && !leftward) return;
  for (const o of act) {
    if (o.parked || o.phase === 3) continue;
    const atJunction = o.phase === 0 || o.phase === 2 ? o.ni === i && o.nj === j : o.ni - o.d.x === i && o.nj - o.d.z === j;
    if (!atJunction) continue;
    const along = o.fx * entry.x + o.fz * entry.z;
    const straight = along < -0.7 && (o.phase === 0 ? !o.turn : o.phase === 1 && !o.sig);
    if (!(lit ? straight : Math.abs(along) < 0.72 || (leftward && straight))) continue;
    if (o.v < 0.3 && o.phase !== 1) continue;
    if (!crossesTraffic(o, 2 + Math.min(4, bus.v))) continue;
    addPoints(-50, lit ? '未禮讓對向直行車' : '無號誌路口未禮讓來車');
    junction.fined = true;
    break;
  }
}

export function updateRules(dt) {
  checkWheelTrace(bus, addPoints);
  const t = app.time, kmh = Math.abs(bus.v) * 3.6;
  if (bus.signal && !bus.hazard) sigT[bus.signal] = t;   // 開著雙黃燈時別人看不出方向燈，不算
  laneCool -= dt;
  // 出站起步：車子動起來的時候，從乘客上下車完前 3 秒到現在都沒打過左燈就扣分
  if (departT !== null && bus.v > 1) {
    if (sigT.L < departT - 3) addPoints(-20, '出站未打方向燈');
    departT = null;
  }

  const i = nodeOf(bg.x, EAST), j = nodeOf(bg.z, SOUTH), dx = bg.x - EAST[i], dz = bg.z - SOUTH[j];
  const hv = ROAD_V[i].half, hh = ROAD_H[j].half;
  const along = Math.abs(bg.fx) > Math.abs(bg.fz) ? { x: Math.sign(bg.fx), z: 0 } : { x: 0, z: Math.sign(bg.fz) };
  const lit = hasLight(i, j);
  const near = Math.abs(dx) < hv + 29 && Math.abs(dz) < hh + 29;
  if (near || Math.abs(bg.x - DEPOT.xc) < DEPOT.hw + 10 && Math.abs(bg.z - DEPOT.z0) < 16) {
    const fx = Math.sin(bus.h), fz = Math.cos(bus.h);
    for (let k = 0; k < nose.length; k++) {
      const x = (k - 1) * 1.12, z = dims.zf - Math.abs(k - 1) * 0.08;
      unwarp(bus.x + z * fx + x * fz, bus.z + z * fz - x * fx, nose[k]);
    }
    if (near) {
      if (lit) {
        const d = approach?.d ?? (Math.abs(dx) > hv && Math.abs(dx) - hv > Math.abs(dz) - hh
          ? { x: -Math.sign(dx), z: 0 } : { x: 0, z: -Math.sign(dz) || 1 });
        if (approach || d.x * bg.fx + d.z * bg.fz > 0.65) checkApproach(i, j, d);
      }
      checkYield(i, j, approach?.d ?? along, lit);
    }
  } else { junction = null; approach = null; }

  // 超速
  speedingT = kmh > LIMIT_KMH + 6 ? speedingT + dt : 0;
  if (speedingT > 2) { addPoints(-20, '超速'); speedingT = 0; }

  // 總站圍牆內與穿越黃網線時不用判換車道、逆向或雙黃線。
  const lotNearby = Math.abs(bg.x - DEPOT.xc) < DEPOT.hw + 8 && bg.z > DEPOT.z0 - 8 && bg.z < DEPOT.z0 + DEPOT.D + 8;
  const lot = lotNearby ? DEPOT.local(bus.x, bus.z) : null;
  const lotX = lot?.[0] ?? Infinity, lotZ = lot?.[1] ?? Infinity;
  const inLot = Math.abs(lotX - DEPOT.xc) < DEPOT.hw && lotZ > DEPOT.z0 && lotZ < DEPOT.z0 + DEPOT.D;
  if (wasInLot && !inLot && !game.final && bus.v > 0.3 && Math.max(sigT.L, sigT.R) < t - 8) addPoints(-20, '出總站未打方向燈');
  if (inLot) {
    depotDeparture = true;
    if (lotZ > DEPOT.wallZ + 9) depotFined = false;
  } else if (!lotNearby || Math.abs(bg.x - DEPOT.xc) > DEPOT.gateHalf + 8) depotDeparture = false;
  const gate = DEPOT.box;
  if (depotDeparture && !depotFined && lotZ < DEPOT.wallZ + 9 && !game.final && bus.v > 0.25 && bg.fz < -0.3 && Math.abs(bg.x - DEPOT.xc) < DEPOT.gateHalf + 3 &&
      nose[1].z < DEPOT.z0 && nose[1].z > gate.north - 1) {
    for (const o of act) {
      if (o.parked || o.v < 0.3 || Math.abs(o.fx) < 0.7 || o.z < gate.north || o.z > gate.south) continue;
      if (!crossesTraffic(o, 2 + Math.min(4, bus.v))) continue;
      addPoints(-50, '出總站未禮讓來車');
      depotFined = true;
      break;
    }
  }
  wasInLot = inLot;
  const crossingGate = bg.x > gate.left - 2 && bg.x < gate.right + 2 && bg.z >= gate.north - 4 && bg.z <= DEPOT.z0 + 3 && Math.abs(bg.fz) > 0.24;
  const insideBox = bg.x > gate.left && bg.x < gate.right && bg.z > gate.north && bg.z < gate.south;
  if (!insideBox) { boxStopped = 0; boxFined = false; }
  else if (Math.abs(bus.v) > 0.15) boxStopped = 0;
  else if (!boxFined && (boxStopped += dt) >= 1) { addPoints(-30, '停在黃色網狀線內'); boxFined = true; }
  if (!crossingGate) depotEntryFined = false;
  if (crossingGate && !inLot && bg.fz > 0.24 && bus.v > 0.25 && !depotEntryFined) {
    for (const o of act) {
      if (o.parked || o.v < 0.3 || o.fx < 0.7 || o.z < gate.north || o.z > gate.south) continue;
      if (!crossesTraffic(o, 2 + Math.min(4, bus.v))) continue;
      addPoints(-50, '進總站未禮讓對向車'); depotEntryFined = true; break;
    }
  }
  if (inLot || crossingGate) { lane = null; wrongT = 0; zone = null; return; }
  if (Math.abs(dx) < hv + NEAR && Math.abs(dz) < hh + NEAR) {
    if (!zone) {
      const lat = lateral(bg, along, i, j);
      zone = { d: along, t, protected: protectedJunction(i, j), inner: lat >= 0 && lat < ownRoad(along, i, j).bounds[1] };
    }
    lane = null; wrongT = 0;
    return;
  }
  const vertical = Math.abs(dx) <= hv;   // 在縱向道路上（否則在橫向道路上）
  const aligned = (vertical ? Math.abs(bg.fz) : Math.abs(bg.fx)) > 0.8;
  const d = vertical ? { x: 0, z: Math.sign(bg.fz) || 1 } : { x: Math.sign(bg.fx) || 1, z: 0 };

  // 剛離開路口：跟進路口時的方向比，轉了彎卻沒打方向燈就扣分（進路口前 4 秒內打過就算）
  if (zone) {
    if (aligned) {
      const cross = zone.d.x * d.z - zone.d.z * d.x;   // -1 左轉、+1 右轉、0 直行或迴轉
      const side = cross < 0 ? 'L' : 'R';
      if (zone.protected && (cross < 0) !== zone.inner) addPoints(-40, '未依車道指定方向行駛');
      if (cross !== 0 && bus.v > 0.5 && sigT[side] < zone.t - 4) addPoints(-30, (side === 'L' ? '左轉' : '右轉') + '未打方向燈');
    }
    zone = null;
  }
  if (!aligned || bus.v < 1.5) { wrongT = 0; return; }

  // 離中線多遠（右側為正）與所在車道
  const road = vertical ? ROAD_V[i] : ROAD_H[j];
  const lat = vertical ? dx * -d.z : dz * d.x;
  let now = lane;
  if (now === null) {
    now = lat < 0 ? -1 : road.n - 1;
    for (let k = 0; k < road.n; k++) if (lat >= road.bounds[k] && lat < road.bounds[k + 1]) now = k;
  } else {
    // 車身中心越過車道線 0.6 公尺才算換了車道，貼著線走不會來回跳
    const lo = now < 0 ? -Infinity : road.bounds[now], hi2 = now < 0 ? 0 : now >= road.n - 1 ? Infinity : road.bounds[now + 1];
    if (lat < lo - 0.6) now--; else if (lat > hi2 + 0.6) now++;
  }
  if (lane !== null && now !== lane && now >= 0 && lane >= 0 && laneCool <= 0) {
    const side = now < lane ? 'L' : 'R';
    if (t - sigT[side] > 3) { addPoints(-20, '變換車道未打方向燈'); laneCool = 3; }
  }
  lane = now;

  // 逆向：車身中心越過中線超過 0.3 公尺、持續 1.5 秒（大客車轉彎、閃違停車時短暫壓線不算）
  if (lat < -0.3) {
    wrongT += dt;
    if (wrongT > 1.5) { addPoints(-60, '逆向行駛'); wrongT = -3; }
  } else if (wrongT > 0) wrongT = 0;
  else wrongT = Math.min(0, wrongT + dt);
}