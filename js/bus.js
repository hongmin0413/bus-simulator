// 公車模型與行駛物理
import { dims, clamp, angDiff, offRoad, unwarp, unwarpH, warp, warpH, DEPOT, ROAD_V, ROAD_H, WORLD, N } from './config.js';
import { THREE, scene, box, boxGeo, vcMat, lambert, basic, winMat, sitter, person, stops, OBSTACLES, BUILDINGS, mergeStatic } from './world.js';
import { bus, bg, eng, game, zone, input, tilt, app, refreshGrid, loadFactor } from './state.js';
import { updateEngine } from './engine.js';
import { cars } from './traffic.js';
import { addMoney } from './ui.js';
import { sfx } from './audio.js';
import { updateSignals, lampOn } from './signals.js';
import { peds } from './peds.js';
import { SHAPES, busShape, body, gap, postGap } from './collide.js';
import { updateRules, updateComfort, checkDoors } from './rules.js';
import { OX, OZ, groundY, schoolBlocked, schoolCrash, COACHES } from './school.js';
import { buildBus, CITY, SCHOOL_BUS, WIPER_REST, WIPER_SWEEP, PEDAL_REST, PEDAL_TRAVEL } from './busmodel.js';
export const rigs = { city: buildBus(CITY), school: buildBus(SCHOOL_BUS) };
rigs.school.mesh.visible = false;
// 總站左右兩格停著的別台公車：跟市區公車一樣，但路線牌是空的（沒有號碼、站名），沒有司機。只有一般關卡才放（setupDepot）
const DEPOT_SLOTS = [-2, -1, 1, 2];   // 中間那格（0）是玩家的，其他四格各停一台
const depotBase = buildBus({ ...CITY, sign: '' }, { driver: false, noCabin: true });
depotBase.cabin.parent.remove(depotBase.cabin); mergeStatic(depotBase.mesh);   // 2026-12-02 渲染優化：停著的公車不會動，一台一百多個網格依材質併成幾個（下面四台都是複製這一台）
const depotRigs = DEPOT_SLOTS.map((_, k) => (k === 0 ? depotBase : { mesh: depotBase.mesh.clone(true) }));   // 只蓋一次，其他台用複製（共用同一份形狀與材質，啟動快、記憶體少）
for (const r of depotRigs) r.mesh.visible = false;
export function setupDepot(on) {
  const mid = (CITY.zr + CITY.zf) / 2;
  depotRigs.forEach((r, k) => {
    r.mesh.visible = on;
    if (!on) return;
    scene.add(r.mesh);   // resetTraffic 清車輛時會把它們從場景拿掉，要放回去
    const x = DEPOT.xc + DEPOT_SLOTS[k] * DEPOT.bw, z = DEPOT.cz, w = DEPOT.w(x, z), hh = DEPOT.th() + DEPOT.h;   // 總站是固定的長方形（不跟著城市彎），用 DEPOT.w 轉成世界座標
    r.mesh.position.set(w[0] - Math.sin(hh) * mid, 0, w[1] - Math.cos(hh) * mid);   // 模型原點在後軸，車身中心在它前方 mid
    r.mesh.rotation.y = hh;
    const u = unwarp(w[0], w[1]), gh = unwarpH(u.x, u.z, hh);   // 格子座標要跟玩家的 bg 一致（用世界座標轉回來的）
    cars.push({ kind: 'bus', parked: true, w: 2.5, len: 12, x: u.x, z: u.z, h: gh, v: 0, d: { x: 0, z: -1 }, off: 0, fx: Math.sin(gh), fz: Math.cos(gh), mesh: r.mesh, active: true });
  });
}
export let rig = rigs.city;   // 目前使用中的那一台
// 換關卡時呼叫：切換車身模型與尺寸（尺寸在 config.js 的 dims，物理、鏡頭、判定都讀它）
// 市區公車前後的路線牌：路線號碼加起訖站（使用者：哪到哪要寫對）
export function setBusSign(txt) { rigs.city.setSign(txt); }
export function setBusModel(school) {
  rig = school ? rigs.school : rigs.city;
  rigs.city.mesh.visible = !school;
  rigs.school.mesh.visible = school;
  Object.assign(dims, school ? { wb: SCHOOL_BUS.wb, zr: SCHOOL_BUS.zr, zf: SCHOOL_BUS.zf } : { wb: CITY.wb, zr: CITY.zr, zf: CITY.zf });
  dims.mid = (dims.zr + dims.zf) / 2;
}

// 車身上用來判斷是否壓上人行道的取樣點 [左右, 前後]
const SAMPLE = [[-1.05, -2.7], [1.05, -2.7], [-1.05, 8.3], [1.05, 8.3], [-1.05, 2.7], [1.05, 2.7]];
const WHEELS = [[-0.95, 0], [0.95, 0], [-1.03, 6], [1.03, 6]];   /* 2026-12-01 輪距照真實大客車：後輪雙胎中心 ±0.95、前輪 ±1.03（原本 ±1.15 太寬） */   // 後軸與前軸的四個輪子 [左右, 前後]（軸距 6）
const tmp = {};
// 車身取樣點撞進總站圍牆、或開出市區外圍多深，全部加起來；0 = 沒碰到。輪子壓上路緣不擋（另外在 checkCurb 扣錢），樓、樹、柱子在 bodyHit
// 2026-12-03 使用者：不小心卡在人行道時應該還能前進或後退——以前只要有一點壓出去就整個不能動（只能被彈回），
// 現在跟撞車一樣：只有「移過去之後壓得比現在更深」才擋，沿著路緣或往外開都可以
function curbPen(x, z, h) {
  const fx = Math.sin(h), fz = Math.cos(h);
  let pen = 0;
  for (const [lx, lz] of SAMPLE) {
    const wx = x + lx * fz + lz * fx, wz = z - lx * fx + lz * fz;
    {   // 總站：離馬路邊 2 公尺以後是停車場深處，東西兩面與後面的圍牆是物體（使用者）：取樣點（比車身內縮約 0.3～0.6 公尺）碰到牆就撞上
      const L = DEPOT.local(wx, wz), ox = Math.abs(L[0] - DEPOT.xc);
      if (L[1] > DEPOT.z0 + 2 && L[1] < DEPOT.z0 + DEPOT.D + 1.5 && ox < DEPOT.hw + 1.5) {   /* 後面也要有邊界：以前沒有，總站正後方一整條（一路到城市邊）都算在圍牆裡，開過那邊的路就「撞上人行道」（2026-12-03 使用者） */
        pen += Math.max(0, ox - (DEPOT.hw - 0.3)) + Math.max(0, L[1] - (DEPOT.z0 + DEPOT.D - 0.6));
        continue;
      }
    }
    if (DEPOT.contains(wx, wz, 0.5)) continue;   // 總站的停車場靠馬路那 2 公尺（長方形，用世界座標判斷）
    unwarp(wx, wz, tmp);   // 市區外圍：最外側那條路的人行道再出去 3.5 公尺就不能開（城市的邊）。人行道、樓前空地可以壓上去，撞到樓、樹、柱子由 bodyHit 擋（2026-12-03 使用者：開上人行道一點就卡住）
    pen += Math.max(0, -ROAD_V[0].half - 3.5 - tmp.x, tmp.x - WORLD - ROAD_V[N].half - 3.5, -ROAD_H[0].half - 3.5 - tmp.z, tmp.z - WORLD - ROAD_H[N].half - 3.5);
  }
  return pen;
}
const blocked = (x, z, h) => { const p = curbPen(x, z, h); return p > 1e-4 && p > curbPen(bus.x, bus.z, bus.h) + 1e-4; };
// 輪子壓上路緣：路緣石只有約 20 公分高，大客車的輪子爬得上去，真實不會被擋住，但算違規（2026-12-03 使用者：照真實改）。
// 以前輪子中心要在路緣內 0.15 公尺，超過就跟撞牆一樣擋住，右轉的起轉時機只有幾公尺能過、轉進巷道幾乎轉不過去。
// 現在輪子中心越過路緣線（輪胎有一半在路緣上）就算壓上：頓一下、扣錢（每次壓上只扣一次，四輪都回到路面 1 秒後才重新算）。總站裡面不算
const onCurb = [false, false, false, false], wheelY = [0, 0, 0, 0];   // wheelY：各輪底下的高度（壓上路緣時 0.2，爬上去要一點時間）
let curbFined = false, curbClearT = 0;
function checkCurb(dt) {
  const fx = Math.sin(bus.h), fz = Math.cos(bus.h);
  let any = false;
  WHEELS.forEach(([lx, lz], k) => {
    const wx = bus.x + lx * fz + lz * fx, wz = bus.z - lx * fx + lz * fz, L = DEPOT.local(wx, wz);
    let on = false;
    if (!(L[1] > DEPOT.z0 + 2 && L[1] < DEPOT.z0 + DEPOT.D + 1.5 && Math.abs(L[0] - DEPOT.xc) < DEPOT.hw + 1.5) && !DEPOT.contains(wx, wz, 0.5)) { unwarp(wx, wz, tmp); on = offRoad(tmp.x, tmp.z) > 0; }
    if (on !== onCurb[k] && Math.abs(bus.v) > 0.3) { sfx.thump(on ? 0.22 : 0.15); if (on) bus.v *= 0.85; }   // 爬上、掉下路緣：咚一聲，爬上去時被擋掉一點車速（車身抬高與傾斜見 syncBusMesh）
    onCurb[k] = on; any = any || on;
    wheelY[k] += clamp((on ? 0.2 : 0) - wheelY[k], -dt * (1 + Math.abs(bus.v) * 2), dt * (1 + Math.abs(bus.v) * 2));
  });
  if (any) { curbClearT = 0; if (!curbFined) { curbFined = true; addMoney(-20, '壓到路緣石'); } }
  else if ((curbClearT += dt) > 1) curbFined = false;
}

// 車身（圓角長方形，加左右後照鏡）移到 (x, z, h)（世界座標、後軸）會不會碰到車輛、柱子、行人。
// 只有「移過去之後碰到、而且比現在更靠近」才算，所以已經貼著的時候往外開得走（不會卡死），往裡面開就擋住——不會穿過去
const tmpG = {};
let coachList = null;   // 駕訓班停著的大客車（格子座標），第一次用到才換算
const coachCars = () => coachList ??= COACHES.map((c) => { const u = unwarp(c.x, c.z); SHAPES.coach ??= busShape(SCHOOL_BUS.zr, SCHOOL_BUS.zf); return { kind: 'coach', parked: true, x: u.x, z: u.z, h: unwarpH(u.x, u.z, c.h) }; });
const bldShape = (b) => (b.shape ??= { hl: b.hl, hw: b.hw, r: 0.05, y0: 0, y1: 99, parts: [] });
function bodyHit(x, z, h) {
  const tol = 0.03 * Math.hypot(x - bus.x, z - bus.z) + 1e-4;   // 沿著旁邊的東西開（空隙幾乎不變）不算更靠近；格子座標換算與彎路會讓空隙有一點點雜訊，以前會卡住（使用者：行人在左右兩側就動不了）。
  // 只容許很小的雜訊（約 2 度以內的斜角）：原本容許移動距離的 30%，斜斜靠過去（17 度以內）整個穿進去也不算撞（2026-12-03 使用者：後照鏡撞進別台公車沒事）
  const worse = (g, g0) => g < 0 && (g < g0 - tol || (g < -0.03 && g < g0 - 1e-4));   // 已經重疊 3 公分以上：再靠近一點點都擋
  unwarp(x + Math.sin(h) * dims.mid, z + Math.cos(h) * dims.mid, tmpG);
  const S = busShape(dims.zr, dims.zf), N = body(S, tmpG.x, tmpG.z, unwarpH(tmpG.x, tmpG.z, h)), O = body(S, bg.x, bg.z, bg.h);
  for (const car of app.school ? coachCars() : cars) {
    if (Math.abs(car.x - bg.x) > 20 || Math.abs(car.z - bg.z) > 20) continue;
    const B = body(SHAPES[car.kind], car.x, car.z, car.h), g = gap(N, B);
    if (worse(g, gap(O, B))) return { text: car.kind === 'scooter' ? '碰撞機車' : '碰撞車輛', car };
  }
  for (const p of OBSTACLES) {
    if (Math.abs(p.x - bg.x) > 10 || Math.abs(p.z - bg.z) > 10) continue;
    const g = postGap(N, p.x, p.z, p.r);
    if (worse(g, postGap(O, p.x, p.z, p.r))) return { text: '撞到柱子' };
  }
  for (const b of BUILDINGS) {   // 樓：照實際的長方形（以前只要車身伸出路緣 3.5 公尺就當作撞到樓，可是樓的大小不一，有的離路緣很遠）
    if (Math.abs(b.x - bg.x) > b.hw + 16 || Math.abs(b.z - bg.z) > b.hl + 16) continue;
    const B = body(bldShape(b), b.x, b.z, 0), g = gap(N, B);
    if (worse(g, gap(O, B))) return { text: '撞到建築' };
  }
  for (const p of peds) {
    if (Math.abs(p.x - bg.x) > 10 || Math.abs(p.z - bg.z) > 10) continue;
    const B = body(SHAPES.ped, p.x, p.z, 0), g = gap(N, B);
    if (worse(g, gap(O, B))) return { ped: p };
  }
  return null;
}

// 轉向靈敏度（低、中、高）：手機轉幾弧度打到底，約 32、23、16 度
export const SENS = [0.55, 0.4, 0.28];
const MAX_STEER = 0.85;
let pedCool = 0, hitCooldown = 0, peakP = 0, prevBrk = 0;
function crash(text) {
  bus.lastHit = text;   // 測試用：最後一次撞到什麼（__sim.bus.lastHit）
  const hard = Math.abs(bus.v) > 1.5;
  bus.v = -bus.v * 0.25;
  if (hard && hitCooldown <= 0) { if (app.school) schoolCrash(); else addMoney(-50, text); sfx.thump(0.5); hitCooldown = 1.5; }
}

export function updateBus(dt) {
  hitCooldown -= dt;

  // 方向盤：手機傾斜 > 畫面拖曳 > 鍵盤
  let target, rate = 1.6;
  // FSD 開著時轉向完全交給 FSD（input.drag，還沒設的時候就是 0），手機的傾斜、畫面拖曳、鍵盤一律不管。
  // 以前手機一收到第一筆傾斜資料，轉向就只看手機的傾斜、忽略 FSD 的指令（使用者：手機版 FSD 有時失敗、點校正也沒用）；
  // 第一次修只擋「FSD 正在設 drag 的時候」，FSD 剛開始、還沒設 drag 的那幾秒仍會被傾斜帶著轉，所以改成整段 FSD 都不看傾斜
  if (tilt.autoCal && (input.clutch > 0 || input.gas > 0 || input.brake > 0 || Math.abs(bus.v) > 0.05 || app.fsdRunning)) tilt.autoCal = false;   // 開始操作了：不再自動校正
  if (app.fsdRunning) { target = input.drag ?? 0; rate = 4; }
  else if (tilt.active) {
    let t = angDiff(tilt.raw, tilt.zero) / SENS[app.sens];   // 手機轉到這個角度就打到底
    t = Math.abs(t) < 0.04 ? 0 : t;
    tilt.val += (clamp(t, -1, 1) - tilt.val) * Math.min(1, dt * 28);
    target = tilt.val; rate = 14;
  } else if (input.drag !== null) { target = input.drag; rate = 4; }
  else target = (input.right ? 1 : 0) - (input.left ? 1 : 0);
  bus.steerFrac += clamp(target - bus.steerFrac, -rate * dt, rate * dt);
  // 輪胎最大轉角約 49 度（最小迴轉半徑約 5 公尺）。中間段比較細膩、越往外打越多；車速越快轉角越小
  bus.steer = Math.sign(bus.steerFrac) * Math.abs(bus.steerFrac) ** 1.15 * MAX_STEER / (1 + Math.abs(bus.v) * 0.045);

  // 縱向：引擎（經離合器）+ 煞車 + 阻力
  // 氣壓煞車：踩下踏板後氣壓要一點時間才建立起來（約 0.2 秒到全力），放開也不是瞬間洩完
  bus.brakeP += clamp(input.brake - bus.brakeP, -7 * dt, 5 * dt);
  const hand = bus.hand, brk = bus.brakeP;
  const v0 = bus.v;
  const engA = updateEngine(dt);
  // 手煞車只作用在後軸（開門不會自動煞車，開著門起步另外扣錢，見 rules.js）：行進間拉起的減速度比腳煞車小，車停住後才鎖得住引擎的推力
  // 煞車的力道是固定的，車越重減速越慢；輪胎抓地力有上限，所以空車踩到八成多就到頂（6 m/s²），載滿時踩到底約 5.3
  const load = loadFactor();
  const brakeA = Math.min(6, brk * 7.2 * load) + (hand ? (Math.abs(bus.v) > 0.5 ? 3.5 * load : 8) : 0);
  // 坡道：重力沿著車身方向的分量（上坡時往後拉）。城市是平的，只有駕訓班的坡道有
  const grav = -9.81 * Math.sin(bus.pitch), drive = engA + grav;
  let a = drive;
  // 滾動阻力：大客車輪胎的滾動阻力係數約 0.008，加上軸承與傳動的損耗，約 0.09 m/s²（跟車重成正比，所以減速度不受載重影響）
  // 風阻：風阻係數 0.65、迎風面積 7.5 平方公尺，力道 = 2.93 × v²，除以空車 12 噸；車越重越不容易被風拖慢
  if (Math.abs(bus.v) > 0.02) a -= Math.sign(bus.v) * (brakeA + 0.09) + bus.v * Math.abs(bus.v) * 0.000244 * load;
  bus.v += a * dt;
  const braking = brk > 0.02 || hand;
  if (v0 !== 0 && v0 * bus.v < 0 && (braking || Math.abs(drive) < 0.05)) bus.v = 0;
  if (braking && Math.abs(bus.v) < 0.15 && Math.abs(drive) < brakeA) bus.v = 0;
  // 停著的車：推力比滾動阻力小就不會動。在坡上沒踩煞車、引擎的力又撐不住，就會往下滑
  if (Math.abs(bus.v) < 0.03 && Math.abs(drive) < (grav ? 0.09 : 0.01)) bus.v = 0;
  bus.v = clamp(bus.v, -6, 30);
  // 加減速造成的點頭感（離合器放太快時特別明顯）
  bus.jolt += (clamp((bus.v - v0) / dt, -8, 8) - bus.jolt) * Math.min(1, dt * 9);
  // 轉彎時車身往外側傾斜：側向加速度每 1 m/s² 傾約 0.7 度，最多 2.5 度（右轉時往左倒，roll 為正）
  const latAcc = (bus.v * bus.v / dims.wb) * Math.tan(bus.steer);
  bus.roll += (clamp(latAcc * 0.012, -0.045, 0.045) - bus.roll) * Math.min(1, dt * 4);
  // 放開煞車踏板：煞車氣室的氣從排氣閥噴出來，「嘶」一聲，踩得越重聲音越大
  peakP = Math.max(peakP, brk);
  if (input.brake === 0 && prevBrk > 0) { if (peakP > 0.15) sfx.air(0.2 + 0.35 * peakP, 0.05 + 0.13 * peakP); peakP = 0; }
  prevBrk = input.brake;
  updateComfort(dt, hitCooldown > 1.3);

  const nh = bus.h - (bus.v / dims.wb) * Math.tan(bus.steer) * dt;
  const nx = bus.x + Math.sin(nh) * bus.v * dt, nz = bus.z + Math.cos(nh) * bus.v * dt;
  const hit = bodyHit(nx, nz, nh);
  if (app.school ? schoolBlocked(nx, nz, nh) : blocked(nx, nz, nh)) crash('撞到圍牆');
  else if (hit && hit.ped) {   // 撞到行人：車停住（不會穿過去），重罰
    bus.v = 0;
    if (pedCool <= 0) { addMoney(-200, '撞到行人'); sfx.thump(0.5); pedCool = 4; }
  } else if (hit) { if (hit.car && !hit.car.parked) hit.car.v = 0; crash(hit.text); }
  else { bus.x = nx; bus.z = nz; bus.h = nh; }
  refreshGrid();   // 以下的判定都在格子座標上做（bg：車身中心與朝向）
  checkDoors();
  if (app.school) { updateModel(dt, braking); return; }
  checkCurb(dt);   // 駕訓班：沒有車流、行人與站牌，項目的判定在 school.js

  // 與車輛、柱子、行人的碰撞在移動之前就判斷了（bodyHit）；這裡只剩「未禮讓行人」：車頭前 3.5 公尺內有人在過馬路還不減速
  const fx = bg.fx, fz = bg.fz;
  pedCool -= dt;
  for (const p of peds) {
    if (!p.walking) continue;
    const rx = p.x - bg.x, rz = p.z - bg.z;
    const lz = rx * fx + rz * fz, lx = -rx * fz + rz * fx;
    if (pedCool <= 0 && bus.v > 1.5 && lz > dims.zf - dims.mid && lz < dims.zf - dims.mid + 3.5 && Math.abs(lx) < 2.4) {
      addMoney(-60, '未禮讓行人');
      pedCool = 4;
    }
  }

  updateRules(dt);   // 闖紅燈、超速、逆向、方向燈

  // 停靠區判定
  const s = stops[game.next], sx = bg.x - s.x, sz = bg.z - s.z;
  zone.along = sx * s.d.x + sz * s.d.z;
  zone.lat = sx * s.r.x + sz * s.r.z;
  zone.dist = Math.hypot(sx, sz);
  // 停靠區被別的車佔住（違停、擦撞停在那）時不一定要對準：前後 12、左右 3.6 公尺內、角度 26 度內都可以開門（2026-12-03 使用者）
  if (zone.dist < 40) { zone.taken = false; for (const c of cars) { const ax = c.x - s.x, az = c.z - s.z; if (Math.abs(ax) > 14 || Math.abs(az) > 14 || Math.abs(c.v) > 1) continue; if (Math.abs(ax * s.d.x + az * s.d.z) < 8 && Math.abs(ax * s.r.x + az * s.r.z) < 2.5) { zone.taken = true; break; } } } else zone.taken = false;
  zone.inZone = zone.taken ? Math.abs(zone.along) < 12 && Math.abs(zone.lat) < 3.6 && Math.abs(angDiff(bg.h, s.heading)) < 0.45 : Math.abs(zone.along) < 4.5 && Math.abs(zone.lat) < 1.8 && Math.abs(angDiff(bg.h, s.heading)) < 0.3;

  updateModel(dt, braking);
}

// 車身模型上會動的部分：車門、前輪、方向盤、雨刷、煞車燈與方向燈
function updateModel(dt, braking) {
  const { doorMeshes, frontWheels, steeringWheel, wipers, brakeMat, reverseMat, sigMat } = rig;
  rig.setPax(game.onboard.length);   // 乘客是一個合併的物件，只畫前 n 位
  rig.animDriver(bus, input, eng.gear, dt, app.knob, app.reach);
  rig.pedals[0].rotation.x = PEDAL_REST + input.clutch * PEDAL_TRAVEL; rig.pedals[1].rotation.x = PEDAL_REST + input.brake * PEDAL_TRAVEL; rig.pedals[2].rotation.x = PEDAL_REST + input.gas * PEDAL_TRAVEL;   /* 落地式踏板：踩下去往前倒 */
  bus.doorT = clamp(bus.doorT + (bus.doors ? 1 : -1) * dt * 2, 0, 1);
  doorMeshes.forEach((d) => (d.rotation.y = d.userData.sign * bus.doorT * 1.45));   // 往車內摺
  frontWheels.forEach((w) => (w.rotation.y = -Math.max(-0.55, Math.min(0.55, bus.steer))));   // 視覺上的轉角最多約 31 度（輪洞夠大，轉到底也不會卡住），輪子才不會鑽進車身
  steeringWheel.rotation.z = rig.extWheel.rotation.z = bus.steerFrac * Math.PI * 6;   // 方向盤左右各三圈
  // 雨刷：開著就一直來回擺；關掉後擺完這一趟回到原位才停
  if (bus.wiper || bus.wiperT > 0) {
    const before = bus.wiperT;
    bus.wiperT += dt / 1.3;
    if (before < 0.5 && bus.wiperT >= 0.5) sfx.wiper();
    if (bus.wiperT >= 1) { bus.wiperT = bus.wiper ? bus.wiperT - 1 : 0; sfx.wiper(); }
    const s = (1 - Math.cos(bus.wiperT * 2 * Math.PI)) / 2;   // 0 = 站著（停放），1 = 擺到最外側
    for (const wp of wipers) {
      const u = wp.userData;
      if (u.blade) { wp.rotation.z = u.rest * (1 - s); u.blade.rotation.z = u.fold * (1 - Math.min(1, s * 1.6)); }   // 折疊式：臂往上擺的同時折角打開，擺到上面伸直
      else wp.rotation.z = u.rest + u.dir * s * (u.sweep ?? WIPER_SWEEP);
    }
  }
  brakeMat.color.setHex(braking ? 0xff2020 : 0x661111);
  reverseMat.color.setHex(eng.gear === 'R' && eng.on ? 0xffffff : 0x8a8f96);
  updateSignals(dt);
  for (const side of ['L', 'R']) sigMat[side].color.setHex(lampOn(side) ? 0xffb000 : 0x6a4a00);
  syncBusMesh();
}
export function syncBusMesh() {
  const { mesh: busMesh, ext, cabin, doorRoot } = rig;
  // 坡道：前後軸所在的地面高度決定車身的高度與仰角
  if (app.school) {
    const yr = groundY(bus.x - OX, bus.z - OZ), yf = groundY(bus.x - OX + Math.sin(bus.h) * dims.wb, bus.z - OZ + Math.cos(bus.h) * dims.wb);
    bus.y = yr; bus.pitch = Math.atan2(yf - yr, dims.wb);
  } else bus.y = bus.pitch = 0;
  // 輪子壓上路緣（只有畫面）：照四個輪子底下的高度把車身抬高、前後仰、左右傾（不然輪子下緣陷進人行道裡；使用者）。WHEELS 順序：右後、左後、右前、左前
  const cy = app.school ? 0 : (wheelY[0] + wheelY[1]) / 2, cp = app.school ? 0 : Math.atan2((wheelY[2] + wheelY[3]) / 2 - cy, dims.wb), cr = app.school ? 0 : ((wheelY[0] + wheelY[2]) - (wheelY[1] + wheelY[3])) / 2 / 2.0;
  busMesh.position.set(bus.x, bus.y + cy, bus.z);
  busMesh.rotation.y = bus.h;
  busMesh.rotation.x = -bus.pitch - cp;
  ext.rotation.z = cabin.rotation.z = doorRoot.rotation.z = -bus.roll - cr;   // 整個車身繞著地面的縱軸傾斜
}