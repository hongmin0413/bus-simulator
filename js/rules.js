// 交通違規與行車平順度判定：闖紅燈、超速、逆向、轉彎或變換車道沒打方向燈、進站出站沒打方向燈。全部用公車的道路平面座標（bg）與路網（roadnet.js）判斷
import { nearHairpin, ridge, yellowEnd, LOOP } from './hill.js';
import { checkWheelTrace, resetWheelTrace } from './road-markings.js';
import { LIMIT_KMH, DEPOT, dims, STOP_LINE, EDGE, unwarp } from './config.js';
import { locate, nodeNear, turnOf, laneAllows, leftGuide, guideSide, yieldsTo, ringComing, motoSide, lwaitPos, hillRoad } from './roadnet.js';
const hypot2 = (o, h) => { const E = h.P(h.sOut, 0); return Math.hypot(o.x - E.x, o.z - E.z); };
import { lightFor } from './world.js';
import { bus, bg, eng, app, game, LAMP } from './state.js';
import { addPoints, toast, FINE } from './ui.js';
import { schoolTech, schoolLights } from './school.js';
import { act, carsNear, lwaitUsed } from './traffic.js';
import { env } from './environment.js';

const NEAR = 14;   // 離路口邊緣這麼近就算「正在過路口」：大客車轉彎要甩很大，這一段不判逆向與變換車道
let approach = null, junction = null, depotFined = false, depotDeparture = false;
let speedingT = 0, wrongT = 0, laneCool = 0;
let depotEntryFined = false, boxStopped = 0, boxFined = false;
let lw = null;          // 直行綠燈時開進汽車左彎待轉區（#11 追蹤項 15）：{ h, ran, tail }，出了待轉區範圍才清掉
let redPending = null;  // 在左轉專用車道進路口、圓形燈與左轉箭頭不同時，先記下兩個燈，出路口看實際轉向再判闖紅燈
let zone = null;        // 進入路口範圍時記下的行車方向與時間；不在路口範圍時為 null
let lane = null;        // 目前在第幾個車道（由內往外，-1 = 左轉延伸車道，-2 = 壓到對向）；剛離開路口或重設後為 null
let lastLane = null;    // 進路口前最後在的車道（判斷車道指定方向）
const sigT = { L: -99, R: -99 };   // 左、右方向燈最後一次亮著的時間
let wasInLot = true;    // 上一格是不是在總站裡（開場在總站裡；出去時要檢查方向燈）
let dodge = null;       // 正在閃避自己這側的違停車（或開雙黃燈卡住的車）：slack = 車輪可以壓過雙黃線多深，lat = 車身中心到哪裡才算逆向
let innerT = 0;         // 在三車道以上道路的最內側車道連續開了多久
let jam = null;         // 綠燈進號誌路口時記下的壅塞出口車道：{ h, arrow, full, redT }
let pausedT = -99, laneHalf = null;   // 上次幾乎停下的時間；上一格所在的半邊道路，用來認出在路段中間迴轉
let doorFined = false;  // 這次開門已經因為開著門行駛扣過錢（關門後重置）
let departT = null;     // 在站牌乘客上下車完的時間；之後起步時要檢查有沒有打左燈。不在等起步時為 null

// ── 行車平順度：車上有站著的乘客，頓一下就會站不穩 ──
// 數值是參考一般說法估的：公車平常的加減速約 1～1.5 m/s²，超過 2.5～3 站著的人就抓不住
let hardT = 0, comfortCool = 0, prevV = 0, prevA = 0;
// hit：這一格有沒有發生碰撞（碰撞另外扣分，不算在這裡）。判斷用的是 bus.harsh：輪子端、平滑過（約 0.1 秒）的加減速度
export function updateComfort(dt, hit) {
  comfortCool -= dt;
  const a = bus.harsh, v = bus.v;
  let why = '';
  if (hit) hardT = 0;
  else if (Math.abs(prevV) > 0.02 && v === 0 && prevA < -STOP_JOLT) why = '煞停太頓';   // 車停住前的那一刻還踩得很重，乘客會往前撲
  else if (Math.abs(a) > SPIKE) why = a < 0 ? '急煞' : '起步或換檔太猛';               // 瞬間的一大下：離合器放太快、轉速沒對上、重踩煞車
  else {
    hardT = Math.abs(a) > HARD ? hardT + dt : 0;                                          // 持續的大加減速
    if (hardT > 0.5) why = a < 0 ? '急煞' : '急加速';
  }
  // 駕訓班沒有乘客：同樣的情況算「其他技術操作不當」，每次扣 2 分
  if (why && comfortCool <= 0) { if (app.school) schoolTech(why + '（操作不當）'); else addPoints(FINE.harsh, why); comfortCool = 4; hardT = 0; }
  prevV = v; prevA = a;
}
const STOP_JOLT = 2.4, SPIKE = 4.2, HARD = 3;

let rPoseX = NaN, rPoseZ = NaN, rPoseH = NaN;
let cAt = null, cNode = null, cFresh = false, cLotNearby = false, cInLot = false, cLotZ = Infinity, cInside = null, cNearNose = false;
let appEdgeH = null, appEdgeX = NaN, appEdgeZ = NaN, appEdgeHd = NaN;

// ── 燈光與雨刷 ──
// 道路交通安全規則第 109 條：夜間、雨天、天色昏暗要開頭燈（遊戲裡稱大燈）。傍晚也算天色昏暗；夜間會車，或同向前方 100 公尺內有車行駛時要用近光燈。處罰條例第 42 條與未打方向燈同一條，扣分也相同
// 雨刷沒有對應的行駛中罰則（第 89 條只要求行車前檢查），所以只提示
// 一直沒改正時，比照處罰條例第 85 條之 1 的連續舉發：相隔六分鐘、六公里或過一個路口才再扣一次。駕訓班同一次違規只扣一次
const DARK_GRACE = 6, HIGH_GRACE = 3, HIGH_RANGE = 100;
const lightFaults = { dark: { t: 0, fined: null }, high: { t: 0, fined: null } };
let wiperNag = 0, lightHint = false, lightRun = 0, lightNodes = 0, lightNode = null;
// bad：這一格是否違規；fine：扣分。車停著時不累計
function lightFault(f, bad, grace, moving, dt, fine) {
  if (!bad) { f.t = 0; f.fined = null; return; }
  if (!moving) return;
  if (f.fined) {
    if (app.school || app.time - f.fined.time < 360 && lightRun - f.fined.run < 6000 && lightNodes === f.fined.nodes) return;
  } else if ((f.t += dt) <= grace) return;
  f.fined = { time: app.time, run: lightRun, nodes: lightNodes };
  fine();
}
function highBeamDazzles() {
  const fx = bg.fx, fz = bg.fz;
  return act.some((c) => {
    if (c.parked) return false;
    const dx = c.x - bg.x, dz = c.z - bg.z, ahead = dx * fx + dz * fz;
    // 只看前方同一條路上的車：同向或對向，橫越路口的車不算
    return ahead > 6 && ahead < HIGH_RANGE && Math.abs(dx * fz - dz * fx) < 4 + ahead * 0.12 && Math.abs(Math.sin(c.h) * fx + Math.cos(c.h) * fz) > 0.8;
  });
}
export function checkLights(dt) {
  if (!env.dark || !eng.on) return;
  if (app.fsdRunning) { if (app.fsdPark) return; if (bus.headlights < LAMP.low) bus.headlights = LAMP.low; if (env.rain) bus.wiper = true; return; }   // FSD 自己開近光燈與雨刷
  const moving = Math.abs(bus.v) > 0.5, unlit = bus.headlights < LAMP.low;
  if (!lightHint) { lightHint = true; if (unlit || env.rain && !bus.wiper) toast(env.rain ? '雨天行車，請開大燈與雨刷' : env.time === 'dusk' ? '天色漸暗，請開大燈' : '天色昏暗，請開大燈'); }
  lightRun += Math.abs(bus.v) * dt;
  if (!app.school) {
    if (lightNode && cInside !== lightNode) lightNodes++;   // 開出路口才算過一個
    lightNode = cInside;
  }
  lightFault(lightFaults.dark, unlit, DARK_GRACE, moving, dt, () => {
    if (app.school) schoolLights(); else addPoints(FINE.lights, '未開大燈');
  });
  if (!app.school && env.time !== 'day') {
    // 沒開遠光就不必找前方的車。已扣過的要等改近光才算改正
    const high = bus.headlights === LAMP.high, dazzles = high && moving && highBeamDazzles();
    lightFault(lightFaults.high, dazzles || high && !!lightFaults.high.fined, HIGH_GRACE, dazzles, dt,
      () => addPoints(FINE.lights, '未改用近光燈'));
  }
  if (env.rain && !bus.wiper && moving) { if ((wiperNag += dt) > 5) { toast('雨天視線不良，請開雨刷'); wiperNag = -20; } }
  else wiperNag = Math.min(wiperNag, 0);
}

export function resetRules() {
  for (const k in lightFaults) lightFaults[k] = { t: 0, fined: null };
  wiperNag = lightRun = lightNodes = 0; lightHint = false; lightNode = null;
  resetWheelTrace();
  rPoseX = rPoseZ = rPoseH = NaN;
  cAt = cNode = cInside = null; cFresh = cLotNearby = cInLot = cNearNose = false; cLotZ = Infinity;
  appEdgeH = null; appEdgeX = appEdgeZ = appEdgeHd = NaN;
  depotEntryFined = boxFined = false; boxStopped = 0;
  hardT = 0; comfortCool = 0; prevV = 0; prevA = 0;
  approach = junction = redPending = lw = null; depotFined = depotDeparture = false; speedingT = 0; wrongT = 0; laneCool = 0; zone = null; lane = null; lastLane = null; departT = null; wasInLot = true; doorFined = false; pausedT = -99; laneHalf = null; innerT = 0; dodge = null; jam = null; limitKmh = LIMIT_KMH;
  sigT.L = sigT.R = -99;
}

// 該打 need 那一側的燈、從 since 到現在卻沒打時的扣分名稱：這段時間另一側的燈亮過，就是打錯方向（例如進站打右燈、出站時右燈沒關就起步），
// 跟完全沒打分開記，扣分一樣（2026-12-09 使用者）
const missName = (what, need, since) => sigT[need === 'L' ? 'R' : 'L'] >= since
  ? `${what}方向燈打錯（亮${need === 'L' ? '右' : '左'}燈）` : `${what}未打方向燈`;
// 進站：在停靠區開門時呼叫。靠邊停車前要打右燈（開門前 8 秒內打過就算）
export function checkArrive() {
  if (app.time - sigT.R > 8) addPoints(FINE.stationSignal, missName('進站', 'R', app.time - 8));
}
// 出站：在站牌乘客上下車完時呼叫（不是關門時：門開著也能起步）。之後車子一起步就檢查有沒有打左燈
export function startDepart() { departT = app.time; }
export const waitingDepart = () => departT !== null;
// 這一側的方向燈現在是不是亮著（提示用）
export const signalOn = (side) => bus.signal === side && !bus.hazard;

// 車門沒關就起步（真實的車開著門也開得動，所以不擋，只扣分）：車子動起來（超過 1 km/h）時車門還開著，每次開門只扣一次。駕訓班也要判，所以獨立出來
export function checkDoors() {
  if (!bus.doors) doorFined = false;
  else if (!doorFined && Math.abs(bus.v) > 0.3) { doorFined = true; if (app.school) schoolTech('車門未關起步'); else addPoints(FINE.doorOpen, '車門未關起步'); }
}

// 依車頭邊緣判定標線。世界座標先轉回道路平面，才會跟著彎路。
const nose = [{ x: 0, z: 0 }, { x: 0, z: 0 }, { x: 0, z: 0 }];
const q = { s: 0, lat: 0, d2: 0, k: 0 }, atTmp = { half: null, s: 0, lat: 0 }, pTmp = { x: 0, z: 0, tx: 0, tz: 0 }, lotTmp = { x: 0, z: 0 };
// 點 p 在半邊 h 上：e = 離路口邊緣還有多遠（進了路口是負的）、lat = 離中線往右多遠
// 標線在道路平面上是斜的，照車頭各點的橫向位置量距離。
const edgeOf = (h, p, out) => { h.project(p.x, p.z, -1, q); out.e = h.sOut + h.xs(q.lat, q.s) - q.s; out.lat = q.lat; return out; };
const eTmp0 = { e: 0, lat: 0 }, eTmp1 = { e: 0, lat: 0 }, eTmp2 = { e: 0, lat: 0 };
// 只有左轉延伸車道或保護左轉路口的最內側專用道看左轉箭頭。
const leftLane = (h, lat) => h.ext ? lat > h.ext.lo && lat < h.type.bounds[0] : h.leftRule === 'ded' && lat >= 0 && lat < h.type.bounds[1];

const CUT_TOL = 1.5;   // 切西瓜：小客車越過左轉內側邊界就算，大客車車身長、轉彎甩得大，放寬 1.5 m（2026-12-07 使用者：放寬容許再扣分）

function checkApproach(h) {
  const box = h.box, stopE = h.sOut - h.stopS(false);
  if (h !== appEdgeH || bg.x !== appEdgeX || bg.z !== appEdgeZ || bus.h !== appEdgeHd) {
    appEdgeH = h; appEdgeX = bg.x; appEdgeZ = bg.z; appEdgeHd = bus.h;
    edgeOf(h, nose[1], eTmp1); edgeOf(h, nose[0], eTmp0); edgeOf(h, nose[2], eTmp2);
  }
  const mid = eTmp1, n0 = eTmp0, n2 = eTmp2;
  const e = Math.min(mid.e, n0.e, n2.e);
  if (e < -4 || e > stopE + 5 || Math.abs(mid.lat) > h.type.half + 1.5) { approach = null; return; }
  if (!approach || approach.h !== h) approach = { h, past: false, red: false, inMoto: false, motoFined: false, ran: false };
  const circle = lightFor(h) === 'r', arrow = leftLane(h, mid.lat) ? lightFor(h, true) === 'r' : circle, red = circle && arrow;
  const limit = stopE + (box ? 0.15 : 0.2), inner = h.ext ? h.ext.lo : h.type.median;
  const frontIn = box && h.type.name === 'L' ? h.type.bounds[h.type.n - 1] : -1e9;
  const pastOne = (r) => r.lat >= inner + (box ? 0.52 : 0.3) - 0.3 && r.lat <= h.type.half - EDGE && r.e < (r.lat < frontIn ? STOP_LINE + 0.4 : limit);
  const past = pastOne(n0) || pastOne(mid) || pastOne(n2);
  // 越線先記著：停下來（或等到變燈）才扣，一路開過去的只扣闖紅燈，同一件事不重複扣
  if (red && past && !approach.past && !approach.red) approach.over ??= '紅燈越過停止線';
  approach.past = past;
  const motoIn = box ? motoSide(h, inner) + 0.2 : 0, motoOut = h.type.half - 0.35;
  const inMotoOne = (r) => r.lat >= motoIn && r.lat <= motoOut && r.e < limit && r.e > STOP_LINE + 0.75;
  const inMoto = box && (inMotoOne(n0) || inMotoOne(mid) || inMotoOne(n2));
  if (red && inMoto && !approach.inMoto && !approach.red) approach.over = '紅燈駛入機車停等區';
  approach.inMoto = inMoto;
  if (approach.over && !approach.ran && (!red || Math.abs(bus.v) < 0.3)) {
    addPoints(FINE.stopLine, approach.over); approach.red = true; approach.over = null;
  }
  if (e < 0 && e >= -4 && bus.v > 0.1 && !approach.ran) {
    if (h.lwait && leftLane(h, mid.lat) && !circle && arrow) {
      if (lwaitUsed(h, null, false) + 12.5 > h.lwait.len) addPoints(FINE.lwaitFull, '待轉區已滿仍駛入');
      lw = { h, ran: false, tail: false };
    } else if (circle === arrow && !(red && bus.signal === 'R')) { if (red) addPoints(FINE.red, '闖紅燈'); }   // 打右燈的等出路口，確定是紅燈右轉才從輕
    else redPending = { h, circle, arrow };
    if (!red) enterJam(h, leftLane(h, mid.lat));
    approach.ran = true;
  }
}

// 在左彎待轉區裡：左轉箭頭亮之前車頭越過前端停止線算闖紅燈；在區裡停下來等超過 1.5 秒時公車要整台在區裡，車尾還在斑馬線上算未完整停妥
const lwp = {}, tailP = {};
function checkLwait(dt) {
  if (!lw) return;
  const w = lw.h.lwait;
  lwaitPos(w, nose[1].x, nose[1].z, lwp);
  if (Math.abs(lwp.lat) > 6 || lwp.t > w.len + 15 || lwp.t < -20) { lw = null; return; }
  const arrowRed = lightFor(lw.h, true) === 'r';
  const front = w.front(lwp.lat);   // 前端停止線在畫面上跟待轉區方向垂直，平面上是斜的
  if (lwp.t > front + 0.2 && arrowRed && !lw.ran) { addPoints(FINE.red, '闖紅燈'); lw.ran = true; }
  if (!arrowRed && lwp.t > front) { lw = null; return; }   // 左轉箭頭亮了、已經開出前端：正常左轉
  lw.st = bus.v < 0.3 ? (lw.st || 0) + dt : 0;
  if (lw.st > 1.5 && !lw.tail) {   // 在區裡停下來等了：車尾不能還在斑馬線上（擋行人）
    unwarp(bus.x + Math.sin(bus.h) * dims.zr, bus.z + Math.cos(bus.h) * dims.zr, tailP);
    if (lwaitPos(w, tailP.x, tailP.z, lwp).t < -0.3) { addPoints(FINE.lwaitTail, '待轉區未完整停妥'); lw.tail = true; }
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

// 路口禮讓：有號誌時左轉要讓對向直行；沒號誌時照 yieldsTo（第 102 條：少線道讓多線道、轉彎讓直行、左方讓右方），路權比較大的才要讓
// 自己的轉向：開著方向燈照方向燈，否則看車頭已經偏多少（沒打方向燈就轉的，當直行判，比較寬鬆）
// 圓環（無號誌）：環內車優先，進環時切到環內車的路徑就扣分
function checkYield(n, h) {
  if (!h || !n || n.arms.length < 3) { junction = null; return; }
  if (!junction || junction.n !== n) junction = { n, h, fined: false };
  const ex = -junction.h.armIn.u.x, ez = -junction.h.armIn.u.z, lit = n.signal;
  if (junction.fined || bus.v <= 0.25 || edgeOf(junction.h, nose[1], eTmp1).e > 0.5) return;
  const side = ex * bg.fz - ez * bg.fx, leftward = side < -0.25;
  const myTurn = bus.signal === 'L' || bus.signal === 'R' ? bus.signal : leftward ? 'L' : side > 0.25 ? 'R' : 'S';
  if (lit && !leftward) return;
  if (n.rb) {
    if (edgeOf(junction.h, nose[1], eTmp1).e < -6) return;   // 只判車頭剛進環那一段（已經在環裡，後面來的環內車不算）
    const near = carsNear(n.x, n.z, n.radius + 15);
    for (let i = 0; i < near.length; i++) {
      const o = near[i];
      if (o.parked || !o.active || o.phase !== 1 || o.node !== n || o.hin === junction.h || o.v < 0.3) continue;
      if (o.hf?.armOut === junction.h.armIn && hypot2(o, junction.h) > 6) continue;
      if (!ringComing(junction.h, o.x, o.z, o.fx, o.fz, o.v, true)) continue;
      addPoints(FINE.yield, '圓環未禮讓環內車輛'); junction.fined = true; break;
    }
    return;
  }
  const near = carsNear(n.x, n.z, 45);
  for (let i = 0; i < near.length; i++) {
    const o = near[i];
    if (o.parked || !o.active || o.phase === 3) continue;
    const atJunction = o.phase === 1 ? o.node === n : o.hf?.to === n;
    if (!atJunction) continue;
    const otherHalf = o.phase === 1 ? (o.hin ?? o.hf) : o.hf;
    if (!otherHalf || !otherHalf.armIn || !junction.h?.armIn) continue;
    const along = o.fx * ex + o.fz * ez;
    const straight = along < -0.7 && (o.phase === 0 ? !o.turn : o.phase === 1 && !o.sig);
    if (lit ? !straight : !yieldsTo(junction.h, myTurn, otherHalf, o.turn)) continue;
    if (o.v < 0.3 && o.phase !== 1) continue;
    if (!crossesTraffic(o, 2 + Math.min(4, bus.v))) continue;
    addPoints(FINE.yield, lit ? '未禮讓對向直行車' : '無號誌路口未禮讓來車');
    junction.fined = true;
    break;
  }
}

// 速限（道路交通安全規則第 93 條）：市區 50。沒畫車道線、行車分向線、分向限制線的路 30，全圖只有自強路雙黃線以上的山腰與迴車圈。
// 巷道畫了黃虛線（行車分向線），照規定仍是 50
const UNMARKED = hillRoad.line.project(...ridge(yellowEnd)).s, UNMARKED_KMH = 30;
export let limitKmh = LIMIT_KMH;
const limitAt = (at) => at?.half.edge === hillRoad && (at.half === hillRoad.halves[0] ? at.s : hillRoad.len - at.s) > UNMARKED ? UNMARKED_KMH : LIMIT_KMH;

// 大型車在同向三車道以上的路，除了準備左轉不能開內側車道（第 98 條）。放寬：10 秒內不算，左轉、迴轉、圓環前與準備左轉進總站也不算
function checkInner() { if (innerT > 10) addPoints(FINE.innerLane, '大型車占用內側車道'); innerT = 0; }

// 沒畫分向線的路照樣要靠右，但可以短暫借左側通過。閃避違停車也需要時間，兩種情況都給 5 秒，其他 2 秒
const WRONG_T = 2, WRONG_EASY = 5, DODGE_SLACK = 0.9;
// 自己這側有沒有違停車要閃：車身中心前 30 公尺到後 14 公尺（大客車整台通過再擺正）。
// 雙黃線旁只放寬車輪外擺 0.9 公尺。自己這側剩下的寬度不夠大客車過（車寬 2.5 加左右餘裕）才再放寬，過得去就不能借對向
const PASS = 2.15;   // 車身中心離違停車邊緣至少要這麼遠才過得去：半個車寬加後照鏡與間隙
function findDodge({ half, s }) {
  const near = carsNear(bg.x, bg.z, 36);
  let room = Infinity;
  for (let i = 0; i < near.length; i++) {
    const o = near[i];
    if (!(o.parked || o.crash && o.phase === 0 && o.v < 0.3) || o.kind === 'scooter' || o.hf !== half || o.s - s > 30 || o.s - s < -14) continue;
    room = Math.min(room, o.lat - o.w / 2);
  }
  // 左輪在車身中心左邊 1.03 公尺，另加 0.8 公尺擺動
  return room === Infinity ? null : { slack: Math.max(DODGE_SLACK, PASS + 1.83 - room), lat: Math.min(-0.5, room - PASS - 0.8) };
}
// 迴車圈靠右繞，中心島在左手邊。車身中心在圈上反方向開超過 3 秒算逆向
function checkLoop(dt) {
  const dx = bg.x - LOOP.x, dz = bg.z - LOOP.z, d = Math.hypot(dx, dz);
  if (d < LOOP.inner || d > LOOP.r + 6 || bus.v < 1.5 || dx * bg.fz - dz * bg.fx < 0.7 * d) { wrongT = wrongT > 0 ? 0 : Math.min(0, wrongT + dt); return; }
  if ((wrongT += dt) > 3) { addPoints(FINE.wrongWay, '逆向行駛'); wrongT = -3; }
}

// 前方壅塞仍駛入路口（第 102 條第 1 項第 13 款）：進路口時出口車道已經排滿、停在裡面，變紅燈 3 秒後車尾還沒離開路口才扣。
// 放寬：進去時出口還有空位、之後才被別人插進來堵住的不算；等對向空檔的左轉車前面沒有停著的車，也不算
function enterJam(h, arrow) {
  jam = { h, arrow, full: [], redT: 0 };
  const near = carsNear(h.to.x, h.to.z, h.to.radius + 25), need = dims.zf - dims.zr + 1;
  for (let i = 0; i < near.length; i++) {
    const o = near[i];
    if (o.parked || !o.active || o.kind === 'scooter' || o.v > 2 || o.hf?.from !== h.to) continue;
    if (o.phase === 1 || o.phase === 0 && o.s - o.len / 2 < o.hf.sIn + need) jam.full.push([o.hf, o.lane]);
  }
  if (!jam.full.length) jam = null;
}
function checkJam(dt) {
  const { h, arrow, full } = jam;
  jam.redT = lightFor(h, arrow) === 'r' ? jam.redT + dt : 0;
  if (jam.redT < 3 || bus.v > 0.5) return;
  const p = nose[1], near = carsNear(p.x, p.z, 10);
  for (let i = 0; i < near.length; i++) {
    const o = near[i], dx = o.x - p.x, dz = o.z - p.z, ahead = dx * bg.fx + dz * bg.fz;
    if (o.parked || o.v > 0.5 || ahead < 0 || ahead - o.len / 2 > 5 || Math.abs(dx * bg.fz - dz * bg.fx) > 2) continue;
    if (!full.some(([half, k]) => half === o.hf && k === o.lane)) continue;
    unwarp(bus.x + Math.sin(bus.h) * dims.zr, bus.z + Math.cos(bus.h) * dims.zr, tailP);
    if (o.hf.project(tailP.x, tailP.z, -1, q).s < o.hf.sIn - 0.5) addPoints(FINE.boxJam, '路口壅塞仍駛入');
    jam = null; return;
  }
}

// 迴車前應暫停並看清來往車輛（道路交通安全規則第 106 條）。大客車可以迴轉，只有聯結車禁止。
// 放寬：進路口前 10 秒到迴轉完成之間，曾經慢到時速 3 公里以下就算有暫停，等紅燈、等對向空檔都算
function checkPause(since) { if (pausedT < since) addPoints(FINE.uTurnPause, '迴轉前未暫停'); }

export function updateRules(dt) {
  checkWheelTrace(bus, addPoints, dodge?.slack);
  dodge = null;
  const t = app.time, kmh = Math.abs(bus.v) * 3.6;
  if (bus.signal && !bus.hazard) sigT[bus.signal] = t;   // 開著雙黃燈時別人看不出方向燈，不算
  laneCool -= dt;
  if (Math.abs(bus.v) < 0.85) pausedT = t;
  // 出站起步：車子動起來的時候，從乘客上下車完前 3 秒到現在都沒打過左燈就扣分
  if (departT !== null && bus.v > 1) {
    if (sigT.L < departT - 3) addPoints(FINE.stationSignal, missName('出站', 'L', departT - 3));
    departT = null;
  }

  const poseChanged = bg.x !== rPoseX || bg.z !== rPoseZ || bus.h !== rPoseH;
  if (poseChanged) {
    rPoseX = bg.x; rPoseZ = bg.z; rPoseH = bus.h;
    const bh = Math.atan2(bg.fx, bg.fz);
    cAt = locate(bg.x, bg.z, bh, atTmp);
    cNode = nodeNear(bg.x, bg.z, 29);
    cFresh = !!(cNode && cAt && cAt.half.to === cNode && (() => { const P = cAt.half.P(cAt.s, 0, pTmp); return P.tx * bg.fx + P.tz * bg.fz > 0.8; })());
    cNearNose = !!cNode || (Math.abs(bg.x - DEPOT.xc) < DEPOT.hw + 10 && Math.abs(bg.z - DEPOT.z0) < 16);
    if (cNearNose) {
      const fx = Math.sin(bus.h), fz = Math.cos(bus.h);
      for (let k = 0; k < nose.length; k++) {
        const x = (k - 1) * 1.12, z = dims.zf - Math.abs(k - 1) * 0.08;
        unwarp(bus.x + z * fx + x * fz, bus.z + z * fz - x * fx, nose[k]);
      }
    }
    limitKmh = limitAt(cAt);
    cLotNearby = Math.abs(bg.x - DEPOT.xc) < DEPOT.hw + 8 && bg.z > DEPOT.z0 - 8 && bg.z < DEPOT.z0 + DEPOT.D + 8;
    const lot = cLotNearby ? DEPOT.localInto(bus.x, bus.z, lotTmp) : null;
    const lotX = lot ? lot.x : Infinity;
    cLotZ = lot ? lot.z : Infinity;
    cInLot = Math.abs(lotX - DEPOT.xc) < DEPOT.hw && cLotZ > DEPOT.z0 && cLotZ < DEPOT.z0 + DEPOT.D;
    cInside = nodeNear(bg.x, bg.z, NEAR);
  }
  const at = cAt, node = cNode;
  const inHalf = approach?.h.to === node ? approach.h : junction?.n === node && junction.h ? junction.h : cFresh ? at.half : null;
  const near = !!node;
  if (cNearNose) {
    checkLwait(dt);
    if (near) {
      if (node.signal && inHalf) checkApproach(inHalf);
      else approach = null;
      checkYield(node, inHalf);
    }
    if (jam && jam.h.to !== node) jam = null;
    if (jam) checkJam(dt);
  } else { junction = null; approach = null; lw = null; jam = null; }

  // 超速
  speedingT = kmh > limitKmh + 6 ? speedingT + dt : 0;
  if (speedingT > 2) { addPoints(FINE.speeding, '超速'); speedingT = -8; }   // 一直超速，每 10 秒再扣一次

  // 總站圍牆內與穿越黃網線時不用判換車道、逆向或雙黃線。
  const lotNearby = cLotNearby, lotZ = cLotZ, inLot = cInLot;
  if (wasInLot && !inLot && !game.final && bus.v > 0.3 && Math.max(sigT.L, sigT.R) < t - 8) addPoints(FINE.stationSignal, '出總站未打方向燈');
  if (inLot) {
    depotDeparture = true;
    if (lotZ > DEPOT.wallZ + 9) depotFined = false;
  } else if (!lotNearby || Math.abs(bg.x - DEPOT.xc) > DEPOT.gateHalf + 8) depotDeparture = false;
  const gate = DEPOT.box;
  if (depotDeparture && !depotFined && lotZ < DEPOT.wallZ + 9 && !game.final && bus.v > 0.25 && bg.fz < -0.3 && Math.abs(bg.x - DEPOT.xc) < DEPOT.gateHalf + 3 &&
      nose[1].z < DEPOT.z0 && nose[1].z > gate.north - 1) {
    const nearG = carsNear(DEPOT.xc, DEPOT.roadZ, 40);
    for (let i = 0; i < nearG.length; i++) {
      const o = nearG[i];
      if (o.parked || !o.active || o.v < 0.3 || Math.abs(o.fx) < 0.7 || o.z < gate.north || o.z > gate.south) continue;
      if (!crossesTraffic(o, 2 + Math.min(4, bus.v))) continue;
      addPoints(FINE.yield, '出總站未禮讓來車');
      depotFined = true;
      break;
    }
  }
  wasInLot = inLot;
  const crossingGate = bg.x > gate.left - 2 && bg.x < gate.right + 2 && bg.z >= gate.north - 4 && bg.z <= DEPOT.z0 + 3 && Math.abs(bg.fz) > 0.24;
  const insideBox = bg.x > gate.left && bg.x < gate.right && bg.z > gate.north && bg.z < gate.south;
  if (!insideBox) { boxStopped = 0; boxFined = false; }
  else if (Math.abs(bus.v) > 0.15) boxStopped = 0;
  else if (!boxFined && (boxStopped += dt) >= 1) { addPoints(FINE.boxStop, '停在黃色網狀線內'); boxFined = true; }
  if (!crossingGate) depotEntryFined = false;
  if (crossingGate && !inLot && bg.fz > 0.24 && bus.v > 0.25 && !depotEntryFined) {
    const nearG = carsNear(DEPOT.xc, DEPOT.roadZ, 40);
    for (let i = 0; i < nearG.length; i++) {
      const o = nearG[i];
      if (o.parked || !o.active || o.v < 0.3 || o.fx < 0.7 || o.z < gate.north || o.z > gate.south) continue;
      if (!crossesTraffic(o, 2 + Math.min(4, bus.v))) continue;
      addPoints(FINE.yield, '進總站未禮讓對向車'); depotEntryFined = true; break;
    }
  }
  if (bg.x > 788 && bg.z > 180) { lane = laneHalf = zone = null; innerT = 0; checkLoop(dt); return; }   // 繞迴車圈回來不是迴轉
  if (inLot || crossingGate || nearHairpin(bg.x,bg.z)) { lane = laneHalf = null; wrongT = innerT = 0; zone = null; return; }
  // 在路口範圍內：記下進來的半邊與車道，出路口時判斷轉彎方向燈與車道指定方向。大客車轉彎要甩很大，這一段不判逆向與變換車道
  const inside = cInside;
  if (inside) {
    if (!zone || zone.n !== inside) zone = { n: inside, h: inHalf?.to === inside ? inHalf : null, lane: lastLane, t, cut: false };
    const g = zone.h && !zone.cut && bus.v > 0.3 ? leftGuide(zone.h) : null;
    if (g && (guideSide(g, nose[0]) < -CUT_TOL || guideSide(g, nose[1]) < -CUT_TOL || guideSide(g, nose[2]) < -CUT_TOL)) zone.cut = true;   // 出路口才扣：迴轉不必繞過路口中心
    lane = null; wrongT = 0;
    return;
  }
  if (!at) { wrongT = 0; return; }
  const P = at.half.P(at.s, 0, pTmp), aligned = Math.abs(P.tx * bg.fx + P.tz * bg.fz) > 0.8;
  // 剛離開路口：跟進路口時的半邊比（車道指定方向只判保護左轉路口，跟以前一樣），轉了彎卻沒打方向燈就扣分（進路口前 4 秒內打過就算）。圓環出入不判方向燈
  if (zone) {
    if (zone.h && at.half.from === zone.n && !zone.n.rb) {
      const back = at.half === zone.h.rev, turn = back ? 'L' : turnOf(zone.h, at.half);   // 迴轉看左轉的燈號與車道
      if (zone.cut && turn === 'L' && !back) addPoints(FINE.cutCorner, '左轉未至路口中心');
      if (redPending?.h === zone.h && (turn === 'L' ? redPending.arrow : redPending.circle)) addPoints(turn === 'R' ? FINE.redRight : FINE.red, turn === 'R' ? '紅燈右轉' : '闖紅燈');
      if (zone.h.leftRule !== 'shr' && zone.lane !== null && zone.lane !== undefined && !laneAllows(zone.h, zone.lane, turn)) { addPoints(FINE.laneUse, '未依車道指定方向行駛'); innerT = 0; }
      if (turn !== 'S') innerT = 0;
      else if (innerT > 10) checkInner();
      if (turn !== 'S' && bus.v > 0.5 && sigT[turn] < zone.t - 4) addPoints(FINE.signal, missName(back ? '迴轉' : turn === 'L' ? '左轉' : '右轉', turn, zone.t - 4));
      if (back) checkPause(zone.t - 10);
    }
    else innerT = 0;
    zone = null; lastLane = null; redPending = null; laneHalf = null;
  }
  if (!aligned || bus.v < 1.5) { wrongT = 0; return; }

  if (at.lat < at.half.type.bounds[1]) dodge = findDodge(at);
  // 離中線多遠（右側為正）與所在車道（-1 是左轉延伸車道，-2 是壓到對向）
  const h = at.half, road = h.type, lat = at.lat;
  if (laneHalf && h === laneHalf.rev && lat > 0) {   // 路段中間迴轉完成。跨雙黃實線由輪胎軌跡另外扣
    if (sigT.L < t - 15) addPoints(FINE.signal, missName('迴轉', 'L', t - 15));
    checkPause(t - 30); lane = null; innerT = 0;
  }
  laneHalf = h;
  const laneAt = (v) => {
    if (v < (h.ext && at.s > h.ext.s1 ? h.ext.lo : 0)) return -2;
    if (v < road.bounds[0]) return h.ext && at.s > h.ext.s0 && v > h.ext.lo ? -1 : 0;
    for (let k = 0; k < road.n; k++) if (v < road.bounds[k + 1]) return k;
    return road.n - 1;
  };
  let now = lane;
  if (now === null) now = laneAt(lat);
  else {
    // 車身中心越過車道線 0.6 公尺才算換了車道，貼著線走不會來回跳
    const cand = laneAt(lat);
    if (cand !== now && laneAt(lat - 0.6) === cand && laneAt(lat + 0.6) === cand) now = cand;
  }
  if (lane !== null && now !== lane && now > -2 && lane > -2 && laneCool <= 0) {
    const side = now < lane ? 'L' : 'R';
    if (t - sigT[side] > 3) { addPoints(FINE.signal, missName('變換車道', side, t - 3)); laneCool = 3; }
  }
  lane = now; lastLane = now;
  if (now > 0) checkInner();
  else if (!dodge && now === 0 && road.n >= 3 && !h.to.rb && !(game.final && Math.abs(bg.x - DEPOT.xc) < 250 && Math.abs(bg.z - DEPOT.roadZ) < 20)) innerT += dt;

  // 逆向：車身中心越過中線超過 0.5 公尺、持續 2 秒（大客車 12 公尺長，轉彎、閃違停車時車身會短暫壓線，不算；2026-12-07 使用者：大客車的判定要寬鬆一點）。沒畫線的路與閃避違停車 5 秒
  if (lat < (dodge?.lat ?? -0.5)) {
    wrongT += dt;
    if (wrongT > (dodge || limitKmh === UNMARKED_KMH ? WRONG_EASY : WRONG_T)) { addPoints(FINE.wrongWay, '逆向行駛'); wrongT = -3; }
  } else if (wrongT > 0) wrongT = 0;
  else wrongT = Math.min(0, wrongT + dt);
}