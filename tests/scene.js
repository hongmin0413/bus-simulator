// 獨立遊戲分頁執行 (await import('./tests/scene.js')).run()
import { DEPOT, dims, warp } from '../js/config.js';
import { OBSTACLES, farLights, renderer, updateLights } from '../js/world.js';
import { offRoad, HALVES, curbLat } from '../js/roadnet.js';
import { SHAPES, body, busShape, gap } from '../js/collide.js';
import { curbHeight } from '../js/peds.js';
import { polesNear } from '../js/traffic.js';
import { refreshGrid } from '../js/state.js';
import { addPoints } from '../js/ui.js';
import { updateHud } from '../js/hud.js';
import { LAYOUT, BOUND, ISSUES, schoolBlocked, garagePathBlocked, curbLift, OX, OZ } from '../js/school.js';
import { rigs, resetBusContacts, updateBus } from '../js/bus.js';
import { cabin, floorAt, slopeEnd, firstStep, secondStep } from '../js/city-interior.js';
import { canopy } from '../js/scenery.js';

function check(ok, msg) {
  if (!ok) throw Error(msg);
}

// 每個有號誌的進口都要有一面遠燈，停在停止線後 3 公尺時，單獨的燈箱每條車道看過去偏不到 8 度，跟近燈共用的偏不到 15 度，秒數才不會被帽簷擋住
function checkFarLights() {
  const off = (x) => Math.abs(Math.atan2(Math.sin(x), Math.cos(x))) * 180 / Math.PI;
  const entries = HALVES.filter((h) => h.to.signal);
  for (const h of entries) {
    const list = farLights.filter((l) => l.h === h);
    check(list.length === 1, '進口要剛好一面遠燈 ' + h.id);
    for (const k of [.25, .5, .75]) {
      const p = h.P(h.stopS(false) - 3, h.type.half * k), q = warp(p.x, p.z);
      check(off(Math.atan2(q.x - list[0].x, q.z - list[0].z) - list[0].a) < (list[0].shared ? 15.1 : 8), '遠燈沒有對準停等的駕駛 ' + h.id);
    }
  }
  return entries.length;
}

function checkInterior() {
  const { seats, standing } = rigs.city.capacity;
  const near = (a,b) => Math.abs(a-b)<.001;
  check(seats.length===25 && standing.length===25, '市區車容量改變');
  const {base,start,arch} = cabin;
  for (const [s,h] of [[0,0],[.75,.075],[1.5,.15],[1.65,.15],[1.67,.32],[2.19,.32],[2.21,.49],[3.5,.49]])
    check(near(floorAt(0,start-s),base+h), '中央走道高度錯誤 '+s);
  check(near(start-slopeEnd,1.5) && near(firstStep-secondStep,.54), '斜坡或踏面長度錯誤');
  const counts=[0,0,0,0,0];
  for(const [x,z,origin,face] of seats){
    const level=face?0:1+cabin.rows.findIndex(r=>r.z===z);
    counts[level]++;
    const platform=base+[0,.20,.52,.49,.49][level];
    check(near(floorAt(x,z),platform) && near(origin+.075,platform+.44),'坐墊或平台高度錯誤 '+z);
    for(const dz of [.3435,.5705]){
      const footZ=face?z:z+dz, footX=x+face*dz;
      check(near(floorAt(footX,footZ),origin-.365),'鞋底懸空 '+z);
      if(level===2)check(Math.abs(footZ)<.12,'第二排腳踏位置偏離後軸');
    }
  }
  check(counts.join() === '8,4,4,4,5', '各排座位數不符');
  for(const [,z] of standing)check(z-.171>=start,'站客鞋底侵入斜坡或後排');
  const cover=base+cabin.rows[1].height;
  check(cover>=arch.axleY+arch.radius+.02,'後輪罩厚度不足');
  check(cabin.rows.at(-1).z-cabin.shelf.front>.34,'末排椅背穿過機件罩');
  for(let i=-56;i<=56;i++){
    const z=i/100;
    check(floorAt(.94,z)>arch.axleY+Math.sqrt(Math.max(0,arch.radius**2-z*z)),'輪井穿過平台');
  }
  check(secondStep-cabin.rows.at(-1).z-.245>.30,'末排前方踏面太短');
}

export async function run() {
  const sim = window.__sim, { bus, app, game } = sim;
  await sim.startLevel(0);
  check(!schoolBlocked(bus.x, bus.z, bus.h), '起步位置被擋');
  check(!LAYOUT.checkGreen().length && !ISSUES.length, '駕訓班配置異常');
  const [x,z] = LAYOUT.CURBSEGS[0];
  check(!schoolBlocked(OX + x + .98, OZ + z, 0) && curbLift(OX + x, OZ + z, 0, .2) > .19, '後輪壓不上安全島');
  check(garagePathBlocked(OX + x + .98, OZ + z, 0), 'FSD 沒有避開安全島');
  const wall = LAYOUT.CURBSEGS.find((s) => s[5]);
  check(schoolBlocked(OX + (wall[0] + wall[2]) / 2 + .98, OZ + (wall[1] + wall[3]) / 2, 0), '坡道側牆擋不住輪胎');
  // 垂直開過安全島：車身抬高 20 公分、過得去，並扣「擦撞安全島」
  {
    const sg = LAYOUT.CURBSEGS.find((s) => {
      if (s[5] || Math.hypot(s[2] - s[0], s[3] - s[1]) < .4) return false;
      const h = Math.atan2(s[3] - s[1], s[0] - s[2]);
      return !garagePathBlocked(OX + (s[0] + s[2]) / 2 - Math.sin(h) * 7, OZ + (s[1] + s[3]) / 2 - Math.cos(h) * 7, h);
    });
    const h = Math.atan2(sg[3] - sg[1], sg[0] - sg[2]), x0 = OX + (sg[0] + sg[2]) / 2 - Math.sin(h) * 7, z0 = OZ + (sg[1] + sg[3]) / 2 - Math.cos(h) * 7;
    app.paused = true;
    Object.assign(bus, { x: x0, z: z0, h, hand: false }); sim.eng.on = true;
    let top = 0;
    for (let i = 0; i < 300; i++) { bus.v = 1.5; sim.step(1); top = Math.max(top, bus.viewY); }
    check((bus.x - x0) * Math.sin(h) + (bus.z - z0) * Math.cos(h) > 7 && top > .19 && top < .21, '駕訓班開不過安全島 ' + top);
    check(sim.school.log.some((l) => l.text === '擦撞安全島' && l.n === 16), '壓上安全島沒有扣分');
    await sim.startLevel(0);
  }
  check(schoolBlocked(OX - 500, OZ, 0), '場地外牆未擋車');
  // 駕訓班四面外牆（內牆面在 BOUND ± 0.125）貼近與撞牆檢查：距牆 0.15 m 不擋、越過 0.05 m 必擋。
  {
    const { x0, x1, z0, z1 } = BOUND, mx = (x0 + x1) / 2, mz = (z0 + z1) / 2;
    check(!schoolBlocked(OX + x0 + 0.125 + 1.25 + 0.15, OZ + mz, 0), '駕訓班西牆提前擋車');
    check(schoolBlocked(OX + x0 + 0.125 + 1.25 - 0.05, OZ + mz, 0), '駕訓班西牆穿牆');
    check(!schoolBlocked(OX + x1 - 0.125 - 1.25 - 0.15, OZ + mz, 0), '駕訓班東牆提前擋車');
    check(schoolBlocked(OX + x1 - 0.125 - 1.25 + 0.05, OZ + mz, 0), '駕訓班東牆穿牆');
    check(!schoolBlocked(OX + mx, OZ + z0 + 0.125 - dims.zr + 0.15, 0), '駕訓班南牆提前擋車');
    check(schoolBlocked(OX + mx, OZ + z0 + 0.125 - dims.zr - 0.05, 0), '駕訓班南牆穿牆');
    check(!schoolBlocked(OX + mx, OZ + z1 - 0.125 - dims.zf - 0.15, 0), '駕訓班北牆提前擋車');
    check(schoolBlocked(OX + mx, OZ + z1 - 0.125 - dims.zf + 0.05, 0), '駕訓班北牆穿牆');
  }
  for (let i = 0; i < 3; i++) {
    const tree = canopy(i);
    tree.computeBoundingBox();
    check(tree.boundingBox.min.y >= -1, '樹冠侵入車道淨空');
    tree.dispose();
  }
  for (const edge of [-6, 7]) {
    const p = { leftCurb: 6, rightCurb: 7 };
    let prev = 0;
    for (let j = -30; j <= 30; j++) {
      const y = curbHeight(p, edge + Math.sign(edge) * j / 100);
      check(y >= prev && y - prev < .006, '路緣高度跳動');
      prev = y;
    }
    check(prev === .2, '未登上人行道');
  }
  await sim.startLevel(1);
  checkInterior();
  const stats = document.getElementById('stats');
  check(stats.hidden, '自由駕駛仍有分數表');
  const mirrors = () => ['mirL', 'mirC', 'mirR'].flatMap(id => {
    const { x, y, width, height } = document.getElementById(id).getBoundingClientRect();
    return [x, y, width, height];
  });
  const freeRects = mirrors(), freeTop = document.getElementById('sysBtns').getBoundingClientRect().top;
  // 讓前輪正向接近總站人行道，檢查剛接觸那一格，車身懸吊尚未跟上。
  for (const dist of [.45, .39, .3, .2, .1, -.01]) {
    [bus.x, bus.z] = DEPOT.w(DEPOT.xc + DEPOT.gateHalf + DEPOT.ramp + 2, DEPOT.z0 - dims.wb - dist);
    Object.assign(bus, { h: DEPOT.th(), v: 0 });
    resetBusContacts();
    updateBus(1 / 60);
    const lift = rigs.city.wheelUniforms.uLift.value;
    const front = bus.viewY + dims.wb * Math.tan(bus.viewPitch);
    const expected = Math.max(0, Math.sqrt(.25 - Math.max(0, dist) ** 2) - .3);
    for (const y of [lift.z, lift.w]) check(Math.abs(front + y - expected) < .005, '前輪穿入路緣或浮空');
    for (const y of [lift.x, lift.y]) check(Math.abs(bus.viewY + y) < .005, '後輪提前離地');
  }
  addPoints(-30, '紅燈越過停止線');
  check(!game.score && !game.stats.penaltyTotal && document.getElementById('toasts').lastElementChild.textContent === '紅燈越過停止線', '自由駕駛違規提示或分數錯誤');
  sim.loadLevel(1, true);
  const timer = () => { updateHud(); return document.getElementById('stopTimer').textContent; };
  check(timer() === '用時 0:00', '計時未重置');
  game.stats.time = 59.9;
  sim.step(12);
  check(timer() === '用時 1:00', '跨分鐘計時錯誤');
  app.paused = true;
  const before = game.stats.time;
  sim.advanceFrame(.1);
  app.paused = false;
  check(before === game.stats.time, '暫停仍計時');
  const markers = OBSTACLES.filter(o => o.name === '撞到行人號誌');
  const crossings=HALVES.filter(h=>h.to.signal && h.xwalk!=null);
  check(markers.length === crossings.length*2, '行人燈與有號誌的斑馬線數量不符');
  for (const h of crossings) {
    const pair=markers.filter(o=>o.crossing===h.id);
    for (const side of [-1,1]) {
      const s=h.xwalk-1.5+h.xs(side*h.type.half);
      const p=h.P(s,side>0 ? curbLat(h,s) : -curbLat(h.rev,h.len-s));
      const end=warp(p.x,p.z);
      const lamps=pair.filter(o=>side*h.project(o.x,o.z).lat>0);
      check(lamps.length===1,'斑馬線每端各需一面燈 '+h.id);
      const o=lamps[0];
      check(Math.hypot(o.qx-end.x,o.qz-end.z)<7,'行人燈離斑馬線端點過遠 '+h.id);
    }
    check(Math.cos(pair[0].facing-pair[1].facing)<-.8,'行人燈未朝向對側 '+h.id);
  }
  for (const post of new Set(markers.map(o => o.post))) {
    const pair = markers.filter(o => o.post === post);
    check(post && pair.length<=2, '行人燈數量異常');
    if (pair.length===1) continue;
    const [a,b] = pair;
    check(a.crossing !== b.crossing && Math.cos(a.facing-b.facing) < .99, '同桿燈面應對應不同方向的行穿線');
    check(Math.hypot(a.x-b.x,a.z-b.z) > a.r+b.r, '同桿燈箱重疊');
  }
  const shape = busShape(dims.zr, dims.zf);
  // 僅取與行人號誌高度有重疊的車身主體（排除低處保險桿與偏在車側的後照鏡）算中線前伸量
  const pedReach = Math.max(...shape.filter((p) => p.y1 > 2.21 && Math.abs(p.lx) < 0.5).map((p) => p.lz + p.hl));
  for (const o of markers) {
    check(offRoad(o.x, o.z) > o.r, '燈罩侵入車道 ' + JSON.stringify(o));
    check(polesNear(o.x, o.z, 2).includes(o), '號誌未納入碰撞索引');
    check(o.collision && gap(body(shape, o.qx, o.qz, 0), o.collision) < 0, '車身穿過燈箱');
    // 矮車（轎車、計程車、機車）高度皆低於懸空燈箱下緣（y0 >= 1.91 m），在燈箱正下方不應觸發碰撞
    for (const kind of ['car', 'taxi', 'scooter']) {
      check(gap(body(SHAPES[kind], o.qx, o.qz, o.facing), o.collision) === Infinity, `矮車 ${kind} 被懸空行人號誌擋住`);
    }
  }
  // 抽樣檢查行人號誌外殼與遮陽罩四面（正面遮陽罩前緣 +0.26*size、背面 -0.15*size、左右側面 ±0.31*size）精確對位：
  // 距可視表面留 0.10 m 不撞，推入 0.05 m 必撞。
  {
    const o = markers[0], s = o.size, fx = Math.sin(o.facing), fz = Math.cos(o.facing), rx = fz, rz = -fx;
    const housingOnly = body(o.collision.parts.slice(0, 2), o.qx, o.qz, o.facing);
    for (const [label, dx, dz, surface] of [
      ['正面遮陽罩', fx, fz, .26 * s],
      ['背面外殼', -fx, -fz, .15 * s],
      ['左側面', rx, rz, .31 * s],
      ['右側面', -rx, -rz, .31 * s],
    ]) {
      const h = Math.atan2(-dx, -dz);
      const safe = body(shape, o.qx + dx * (surface + pedReach + .10), o.qz + dz * (surface + pedReach + .10), h);
      const hit = body(shape, o.qx + dx * (surface + pedReach - .05), o.qz + dz * (surface + pedReach - .05), h);
      check(gap(safe, housingOnly) > 0, `行人號誌${label}留有安全間隙卻提前碰撞`);
      check(gap(hit, housingOnly) < 0, `行人號誌${label}接觸可視表面未碰撞`);
    }
    // 實際行駛碰撞測試：從正面留安全間隙啟動前進，確認先不撞、接觸遮陽罩後觸發「撞到行人號誌」
    sim.loadLevel(1, true);
    const h = Math.atan2(-fx, -fz), d0 = .26 * s + pedReach + dims.mid + .15;
    Object.assign(bus, { x: o.qx + fx * d0, z: o.qz + fz * d0, h, hand: false, v: 0.6, lastHit: null });
    refreshGrid();
    sim.step(5);
    check(!bus.lastHit, '行人號誌正面實駕留安全間隙卻提前判定撞擊');
    bus.v = 4;
    sim.step(30);
    check(bus.lastHit === '撞到行人號誌', '行人號誌正面接觸未觸發撞到行人號誌');
  }
  for (const offset of [0, DEPOT.gateHalf + 2]) {
    sim.loadLevel(1, true);
    [bus.x,bus.z] = DEPOT.w(DEPOT.xc + offset, DEPOT.wallZ + dims.zf + .7);
    Object.assign(bus, {hand:false, v:5, lastHit:null});
    refreshGrid();
    sim.step(25);
    check(offset ? bus.lastHit === '撞到圍牆' : !bus.lastHit, '總站出入口碰撞異常');
  }
  // 總站四邊圍牆（前牆左／右、後牆、左牆、右牆）與弧角雙向貼近檢查：
  // 計算公車前端（含保險桿與後照鏡）離後軸最遠的碰撞前伸量 frontReach，確認留 0.15 m 安全間隙時不撞牆，繼續前進則確實撞牆且不穿牆。
  {
    const frontReach = Math.max(...shape.map((p) => p.lz + p.hl)) + dims.mid;
    const probeWall = (label, lx, lz, nx, nz, halfThick = 0.15) => {
      const th = DEPOT.th() + Math.atan2(-nx, -nz);
      // 距離可視表面（牆面 0.15 或緊鄰門柱 0.20）尚有 0.15 m 安全間隙 → 不應觸發撞牆
      sim.loadLevel(1, true);
      const safeD = halfThick + frontReach + 0.15;
      [bus.x, bus.z] = DEPOT.w(lx + nx * safeD, lz + nz * safeD);
      Object.assign(bus, { h: th, hand: false, v: 0.6, lastHit: null });
      refreshGrid();
      sim.step(6);   // 前進約 0.06 m，仍留 ~0.09 m 間隙
      check(!bus.lastHit, `${label} 留有安全間隙卻提前判定撞牆`);
      // 繼續前進撞上可視牆面 → 必須觸發撞牆
      bus.v = 4;
      sim.step(30);
      check(bus.lastHit === '撞到圍牆', `${label} 接觸可視牆面未觸發撞牆`);
    };
    // 前牆左段（由內往外 & 由外往內）、前牆右段（長 1.6 m 緊鄰半厚 0.2 m 門柱，由內往外 & 由外往內）
    const frontL = DEPOT.walls.find((w) => Math.abs(w.nz - 1) < 0.05 && w.x < DEPOT.xc);
    const frontR = DEPOT.walls.find((w) => Math.abs(w.nz - 1) < 0.05 && w.x > DEPOT.xc);
    if (frontL) {
      probeWall('總站前牆左段(內→外)', frontL.x, frontL.z, frontL.nx, frontL.nz);
      probeWall('總站前牆左段(外→內)', frontL.x, frontL.z, -frontL.nx, -frontL.nz);
    }
    if (frontR) {
      probeWall('總站前牆右段(內→外)', frontR.x, frontR.z, frontR.nx, frontR.nz, 0.28);
      probeWall('總站前牆右段(外→內)', frontR.x, frontR.z, -frontR.nx, -frontR.nz, 0.2);
    }
    // 後牆、左牆、右牆
    const backW = DEPOT.walls.find((w) => w.nz < -0.9 && w.len > 5);
    const leftW = DEPOT.walls.find((w) => w.nx > 0.9 && w.len > 5);
    const rightW = DEPOT.walls.find((w) => w.nx < -0.9 && w.len > 5);
    if (backW) probeWall('總站後牆', backW.x, backW.z, backW.nx, backW.nz);
    if (leftW) probeWall('總站左牆', leftW.x, leftW.z, leftW.nx, leftW.nz);
    if (rightW) probeWall('總站右牆', rightW.x, rightW.z, rightW.nx, rightW.nz);
    // 兩側入口弧牆（凹弧車身兩角比中心早接觸弧面，左弧 R=5.6 矢高約 0.22 m、右弧 R=8.6 矢高約 0.14 m）
    for (const side of [-1, 1]) {
      const w = DEPOT.walls.find((w) => side * w.nx > .6 && w.nz > .6);
      if (w) probeWall(`總站入口弧牆(${side > 0 ? '左' : '右'})`, w.x, w.z, w.nx, w.nz, side > 0 ? 0.4 : 0.3);
    }
    // 每面外牆選一段，沿牆面法向試車。東北角另用車尾倒車重現舊版斜距誤判。
    const walls=OBSTACLES.filter(p=>p.name==='撞到圍牆');
    for (const [label,x,z,reverse] of [
      ['北',300,-11],['西',-11,260],['南',150,611],['海岸彎道',450,573],
      ['東北角',608,-11,true],['林帶延伸段',650,-11,true],['東南端',604,613],['東牆',895,101],['新南牆',810,616],
    ]) {
      const dist=p=>Math.hypot(p.x-x,p.z-z);
      const wall=walls.reduce((a,b)=>dist(a)<dist(b)?a:b);
      check(dist(wall)<10,label+'找不到外牆');
      const c=wall.collision, nx=c.fz, nz=-c.fx;
      const sign=reverse?-1:1;
      const reach=reverse?Math.max(...shape.map(p=>p.hl-p.lz))-dims.mid:frontReach;
      sim.loadLevel(1,true);
      const d=.15+reach+.25;
      Object.assign(bus,{x:c.x-nx*d,z:c.z-nz*d,h:Math.atan2(nx*sign,nz*sign),hand:false,v:.5*sign,lastHit:null});
      refreshGrid();
      sim.step(6);
      check(!bus.lastHit,label+'外牆提早判撞');
      for(let k=0;k<40 && !bus.lastHit;k++) { bus.v=sign*2; sim.step(1); }
      check(bus.lastHit==='撞到圍牆',label+'外牆未擋車 '+bus.lastHit);
      const actor=body(shape,bus.x+Math.sin(bus.h)*dims.mid,bus.z+Math.cos(bus.h)*dims.mid,bus.h);
      const clearance=Math.min(...walls.map(p=>gap(actor,p.collision)));
      check(Math.abs(clearance)<.01,label+'外牆停車間隙 '+clearance);
    }
  }
  // 由迴轉區倒車進入中央車格，確認不撞雨棚支柱、鄰車，並能完成回站。
  sim.loadLevel(2, true);
  [bus.x,bus.z] = DEPOT.w(DEPOT.xc, DEPOT.cz + dims.mid - 9);
  Object.assign(bus, {hand:false, v:-3, lastHit:null});
  refreshGrid();
  const target = DEPOT.cz + dims.mid;
  for (let i=0;i<300 && DEPOT.local(bus.x,bus.z)[1]<target;i++) {
    bus.v = -3;
    sim.step(1);
    check(!bus.lastHit, '總站中央車格倒車受阻');
  }
  check(Math.abs(DEPOT.local(bus.x,bus.z)[1]-target)<.1, '未倒到定位');
  Object.assign(bus,{v:0,hand:true});
  Object.assign(sim.eng,{on:false,gear:'N'});
  game.final = true;
  sim.step(65);
  check(game.lapDone, '回站未完成');
  for (const t of [0, 4, 17, 39, 67]) { app.time = t; updateLights(); }
  for (let i = 2; i < sim.LEVELS.length; i++) {
    await sim.startLevel(i);
    check(mirrors().every((v, k) => Math.abs(v - freeRects[k]) < .05), '自由駕駛鏡面尺寸或位置改變');
    check(document.getElementById('sysBtns').getBoundingClientRect().top > freeTop, '自由駕駛按鈕未上移');
    check(!stats.hidden, '客運關卡未恢復分數表');
    check(app.level === i && sim.stops.length > 0, '客運關卡載入失敗');
  }
  check(!renderer.info.programs.some(p => p.diagnostics?.runnable === false), '著色器編譯失敗');
  return { farLights: checkFarLights(), signals: markers.length, levels: sim.LEVELS.length };
}