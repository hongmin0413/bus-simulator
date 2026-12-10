// 交通違規與行車平順度判定：闖紅燈、超速、逆向、轉彎或變換車道沒打方向燈、進站出站沒打方向燈。全部用公車的道路平面座標（bg）與路網（roadnet.js）判斷
import { checkWheelTrace, resetWheelTrace } from './road-markings.js';
import { LIMIT_KMH, DEPOT, dims, STOP_LINE, EDGE, unwarp } from './config.js';
import { locate, nodeNear, turnOf, laneAllows, leftGuide, guideSide, yieldsTo, dualLeft, ringComing, motoSide, lwaitPos } from './roadnet.js';
const hypot2 = (o, h) => { const E = h.P(h.sOut, 0); return Math.hypot(o.x - E.x, o.z - E.z); };
import { lightFor } from './world.js';
import { bus, bg, app, game } from './state.js';
import { addPoints } from './ui.js';
import { schoolTech } from './school.js';
import { act, lwaitUsed } from './traffic.js';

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
  approach = junction = redPending = lw = null; depotFined = depotDeparture = false; speedingT = 0; wrongT = 0; laneCool = 0; zone = null; lane = null; lastLane = null; departT = null; wasInLot = true; doorFined = false;
  sigT.L = sigT.R = -99;
}

// 該打 need 那一側的燈、從 since 到現在卻沒打時的扣分名稱：這段時間另一側的燈亮過，就是打錯方向（例如進站打右燈、出站時右燈沒關就起步），
// 跟完全沒打分開記，扣分一樣（2026-12-09 使用者）
const missName = (what, need, since) => sigT[need === 'L' ? 'R' : 'L'] >= since
  ? `${what}方向燈打錯（亮${need === 'L' ? '右' : '左'}燈）` : `${what}未打方向燈`;
// 進站：在停靠區開門時呼叫。靠邊停車前要打右燈（開門前 8 秒內打過就算）
export function checkArrive() {
  if (app.time - sigT.R > 8) addPoints(-20, missName('進站', 'R', app.time - 8));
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

// 依車頭邊緣判定標線。世界座標先轉回道路平面，才會跟著彎路。
const nose = [{}, {}, {}];
const q = {};
// 點 p 在半邊 h 上：e = 離路口邊緣還有多遠（進了路口是負的）、lat = 離中線往右多遠。
// 停止線、停等區、斑馬線在畫面上跟道路垂直，平面上是斜的（roadnet.js h.xs）：e 照這個橫向位置的標線量，跟 STOP_LINE 這些常數比就對得上
const edgeOf = (h, p) => { h.project(p.x, p.z, -1, q); return { e: h.sOut + h.xs(q.lat, q.s) - q.s, lat: q.lat }; };
// 這個橫向位置是不是可以左轉的車道（左轉延伸車道、保護左轉路口的最內側車道、雙左轉的中間車道）：看左轉箭頭；中間車道也能直行，出路口看實際轉向再判（redPending）
const leftLane = (h, lat) => h.ext ? lat > h.ext.lo && lat < h.type.bounds[0] : h.leftRule === 'ded' && lat >= 0 && lat < h.type.bounds[dualLeft(h) ? 2 : 1];

const CUT_TOL = 1.5;   // 切西瓜：小客車越過左轉內側邊界就算，大客車車身長、轉彎甩得大，放寬 1.5 m（2026-12-07 使用者：放寬容許再扣分）

function checkApproach(h) {
  const box = h.box, stopE = h.sOut - h.stopS(false), mid = edgeOf(h, nose[1]);
  const e = Math.min(mid.e, edgeOf(h, nose[0]).e, edgeOf(h, nose[2]).e);
  if (e < -4 || e > stopE + 5 || Math.abs(mid.lat) > h.type.half + 1.5) { approach = null; return; }
  if (!approach || approach.h !== h) approach = { h, past: false, red: false, inMoto: false, motoFined: false, ran: false };
  // 左轉專用車道看左轉箭頭、其他看圓形燈。停止線與機車停等區要兩個都紅燈才扣；闖紅燈依出路口的實際轉向判
  // （2026-12-07 使用者：下班尖峰在中山路直走、綠燈卻被判闖紅燈。以前只要在左轉專用車道就看左轉箭頭，直行綠燈時從這條車道直走也算闖紅燈；從左轉專用道直走另判「未依車道指定方向行駛」）
  const circle = lightFor(h) === 'r', arrow = leftLane(h, mid.lat) ? lightFor(h, true) === 'r' : circle, red = circle && arrow;
  const limit = stopE + (box ? 0.15 : 0.2), inner = h.ext ? h.ext.lo : h.type.median;
  // 大道內側車道（沒有停等區）的停止線在前面，跟機車停止線接成一條：越過那條線（寬 0.4）的後緣才算
  const frontIn = box && h.type.name === 'L' ? h.type.bounds[h.type.n - 1] : -1e9;
  const past = nose.some((p) => { const r = edgeOf(h, p); return r.lat >= inner + (box ? 0.52 : 0.3) - 0.3 && r.lat <= h.type.half - EDGE && r.e < (r.lat < frontIn ? STOP_LINE + 0.4 : limit); });
  if (red && past && !approach.past && !approach.red) { addPoints(-40, '紅燈越過停止線'); approach.red = true; }
  approach.past = past;
  const inMoto = box && nose.some((p) => { const r = edgeOf(h, p); return r.lat >= motoSide(h, inner) + 0.2 && r.lat <= h.type.half - 0.35 && r.e < limit && r.e > STOP_LINE + 0.75; });
  if (red && inMoto && !approach.inMoto && !approach.motoFined) { addPoints(-30, '紅燈駛入機車停等區'); approach.motoFined = true; }
  approach.inMoto = inMoto;
  if (e < 0 && e >= -4 && bus.v > 0.1 && !approach.ran) {
    if (h.lwait && leftLane(h, mid.lat) && !circle && arrow) {   // 直行綠燈、左轉箭頭還沒亮：從左轉車道開進左彎待轉區是合法的，改在待轉區前端停止線判闖紅燈
      if (lwaitUsed(h, null, false) + 12.5 > h.lwait.len) addPoints(-40, '待轉區已滿仍駛入');
      lw = { h, ran: false, tail: false };
    } else if (circle === arrow) { if (red) addPoints(-100, '闖紅燈'); }
    else redPending = { h, circle, arrow };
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
  if (lwp.t > front + 0.2 && arrowRed && !lw.ran) { addPoints(-100, '闖紅燈'); lw.ran = true; }
  if (!arrowRed && lwp.t > front) { lw = null; return; }   // 左轉箭頭亮了、已經開出前端：正常左轉
  lw.st = bus.v < 0.3 ? (lw.st || 0) + dt : 0;
  if (lw.st > 1.5 && !lw.tail) {   // 在區裡停下來等了：車尾不能還在斑馬線上（擋行人）
    unwarp(bus.x + Math.sin(bus.h) * dims.zr, bus.z + Math.cos(bus.h) * dims.zr, tailP);
    if (lwaitPos(w, tailP.x, tailP.z, lwp).t < -0.3) { addPoints(-30, '待轉區未完整停妥'); lw.tail = true; }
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
  if (!h) { junction = null; return; }
  if (!junction || junction.n !== n) junction = { n, h, fined: false };
  const entry = { x: -junction.h.armIn.u.x, z: -junction.h.armIn.u.z }, lit = n.signal;
  if (junction.fined || bus.v <= 0.25 || edgeOf(junction.h, nose[1]).e > 0.5) return;
  const side = entry.x * bg.fz - entry.z * bg.fx, leftward = side < -0.25;
  const myTurn = bus.signal === 'L' || bus.signal === 'R' ? bus.signal : leftward ? 'L' : side > 0.25 ? 'R' : 'S';
  if (lit && !leftward) return;
  if (n.rb) {
    if (edgeOf(junction.h, nose[1]).e < -6) return;   // 只判車頭剛進環那一段（已經在環裡，後面來的環內車不算）
    for (const o of act) {
      if (o.parked || o.phase !== 1 || o.node !== n || o.hin === junction.h || o.v < 0.3) continue;
      if (o.hf.armOut === junction.h.armIn && hypot2(o, junction.h) > 6) continue;   // 從這個路臂出環的不會經過入口
      if (!ringComing(junction.h, o.x, o.z, o.fx, o.fz, o.v, true)) continue;   // 只讓外圈的車（內圈車不跟進環的公車搶同一條車道）
      addPoints(-50, '圓環未禮讓環內車輛'); junction.fined = true; break;
    }
    return;
  }
  for (const o of act) {
    if (o.parked || o.phase === 3) continue;
    const atJunction = o.phase === 1 ? o.node === n : o.hf.to === n;
    if (!atJunction) continue;
    const along = o.fx * entry.x + o.fz * entry.z;
    const straight = along < -0.7 && (o.phase === 0 ? !o.turn : o.phase === 1 && !o.sig);
    if (lit ? !straight : !yieldsTo(junction.h, myTurn, o.phase === 1 ? o.hin ?? o.hf : o.hf, o.turn)) continue;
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
    if (sigT.L < departT - 3) addPoints(-20, missName('出站', 'L', departT - 3));
    departT = null;
  }

  const bh = Math.atan2(bg.fx, bg.fz), at = locate(bg.x, bg.z, bh), node = nodeNear(bg.x, bg.z, 29);
  // 開往這個路口的半邊（已經開進路口裡時沿用進來時的）
  // 已經記下的優先；新認的半邊要車頭方向跟道路同向（不能再加「還沒過路口邊」：車頭過了路口邊 4 m 後 approach 會清掉，進路口範圍時要靠這個認出進來的半邊判車道指定方向；2026-12-07 使用者：中山路外線直行綠燈被判闖紅燈。外線車頭進路口時 locate 會認成橫向道路的半邊，拿到那邊的紅燈）
  const fresh = node && at && at.half.to === node && (() => { const P = at.half.P(at.s); return P.tx * bg.fx + P.tz * bg.fz > 0.8; })();
  const inHalf = approach?.h.to === node ? approach.h : junction?.n === node && junction.h ? junction.h : fresh ? at.half : null;
  const near = !!node;
  if (near || Math.abs(bg.x - DEPOT.xc) < DEPOT.hw + 10 && Math.abs(bg.z - DEPOT.z0) < 16) {
    const fx = Math.sin(bus.h), fz = Math.cos(bus.h);
    for (let k = 0; k < nose.length; k++) {
      const x = (k - 1) * 1.12, z = dims.zf - Math.abs(k - 1) * 0.08;
      unwarp(bus.x + z * fx + x * fz, bus.z + z * fz - x * fx, nose[k]);
    }
    checkLwait(dt);
    if (near) {
      if (node.signal && inHalf) checkApproach(inHalf);
      else approach = null;
      checkYield(node, inHalf);
    }
  } else { junction = null; approach = null; lw = null; }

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
  // 在路口範圍內：記下進來的半邊與車道，出路口時判斷轉彎方向燈與車道指定方向。大客車轉彎要甩很大，這一段不判逆向與變換車道
  const inside = nodeNear(bg.x, bg.z, NEAR);
  if (inside) {
    if (!zone || zone.n !== inside) zone = { n: inside, h: inHalf?.to === inside ? inHalf : null, lane: lastLane, t, cut: false };
    const g = zone.h && !zone.cut && bus.v > 0.3 ? leftGuide(zone.h) : null;
    if (g && nose.some((p) => guideSide(g, p) < -CUT_TOL)) { addPoints(-30, '左轉未至路口中心'); zone.cut = true; }
    lane = null; wrongT = 0;
    return;
  }
  if (!at) { wrongT = 0; return; }
  const P = at.half.P(at.s), aligned = Math.abs(P.tx * bg.fx + P.tz * bg.fz) > 0.8;
  // 剛離開路口：跟進路口時的半邊比（車道指定方向只判保護左轉路口，跟以前一樣），轉了彎卻沒打方向燈就扣分（進路口前 4 秒內打過就算）。圓環出入不判方向燈
  if (zone) {
    if (zone.h && at.half.from === zone.n && !zone.n.rb) {
      const turn = turnOf(zone.h, at.half);
      if (redPending?.h === zone.h && (turn === 'L' ? redPending.arrow : redPending.circle)) addPoints(-100, '闖紅燈');
      if (zone.h.leftRule !== 'shr' && zone.lane !== null && zone.lane !== undefined && !laneAllows(zone.h, zone.lane, turn)) addPoints(-40, '未依車道指定方向行駛');
      if (turn !== 'S' && bus.v > 0.5 && sigT[turn] < zone.t - 4) addPoints(-30, missName(turn === 'L' ? '左轉' : '右轉', turn, zone.t - 4));
    }
    zone = null; lastLane = null; redPending = null;
  }
  if (!aligned || bus.v < 1.5) { wrongT = 0; return; }

  // 離中線多遠（右側為正）與所在車道（-1 是左轉延伸車道，-2 是壓到對向）
  const h = at.half, road = h.type, lat = at.lat;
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
    if (t - sigT[side] > 3) { addPoints(-20, missName('變換車道', side, t - 3)); laneCool = 3; }
  }
  lane = now; lastLane = now;

  // 逆向：車身中心越過中線超過 0.5 公尺、持續 2 秒（大客車 12 公尺長，轉彎、閃違停車時車身會短暫壓線，不算；2026-12-07 使用者：大客車的判定要寬鬆一點）
  if (lat < -0.5) {
    wrongT += dt;
    if (wrongT > 2) { addPoints(-60, '逆向行駛'); wrongT = -3; }
  } else if (wrongT > 0) wrongT = 0;
  else wrongT = Math.min(0, wrongT + dt);
}