// 獨立遊戲分頁執行 (await import('./tests/scene.js')).run()
import { DEPOT, dims } from '../js/config.js';
import { OBSTACLES, renderer, updateLights } from '../js/world.js';
import { offRoad, HALVES } from '../js/roadnet.js';
import { body, busShape, postGap } from '../js/collide.js';
import { curbHeight } from '../js/peds.js';
import { polesNear } from '../js/traffic.js';
import { refreshGrid } from '../js/state.js';
import { addPoints } from '../js/ui.js';
import { updateHud } from '../js/hud.js';
import { LAYOUT, ISSUES, schoolBlocked, OX, OZ } from '../js/school.js';
import { rigs } from '../js/bus.js';
import { cabin, floorAt, slopeEnd, firstStep, secondStep } from '../js/city-interior.js';
import { canopy } from '../js/scenery.js';

function check(ok, msg) {
  if (!ok) throw Error(msg);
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
  check(schoolBlocked(OX + x + .98, OZ + z, 0), '後輪可穿過緣石');
  check(schoolBlocked(OX - 500, OZ, 0), '場地外牆未擋車');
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
  addPoints(-40, '紅燈越過停止線');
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
  check(markers.length === HALVES.filter(h => h.to.signal).length * 2, '斑馬線兩端缺燈');
  for (const h of HALVES.filter(h => h.to.signal)) {
    check(markers.filter(o => o.crossing === h.id).length === 2, '同一條行穿線須有兩面燈');
  }
  for (const post of new Set(markers.map(o => o.post))) {
    const pair = markers.filter(o => o.post === post);
    check(post && pair.length === 2, '路口每根桿應掛兩面行人燈');
    const [a,b] = pair;
    check(a.crossing !== b.crossing && Math.cos(a.facing-b.facing) < .99, '同桿燈面應對應不同方向的行穿線');
    check(Math.hypot(a.x-b.x,a.z-b.z) > a.r+b.r, '同桿燈箱重疊');
  }
  const shape = busShape(dims.zr, dims.zf);
  for (const o of markers) {
    check(offRoad(o.x, o.z) > o.r, '燈罩侵入車道 ' + JSON.stringify(o));
    check(polesNear(o.x, o.z, 2).includes(o), '號誌未納入碰撞索引');
    check(postGap(body(shape, o.wx, o.wz, 0), o.wx, o.wz, o.r) < 0, '車身穿過燈箱');
  }
  for (const offset of [0, DEPOT.gateHalf + 2]) {
    sim.loadLevel(1, true);
    [bus.x,bus.z] = DEPOT.w(DEPOT.xc + offset, DEPOT.wallZ + dims.zf + .7);
    Object.assign(bus, {hand:false, v:5, lastHit:null});
    refreshGrid();
    sim.step(25);
    check(offset ? bus.lastHit === '撞到圍牆' : !bus.lastHit, '總站出入口碰撞異常');
  }
  // 由兩側弧牆的內法線接近，預留 0.7 m 後直行，應在牆面停住。
  for (const side of [-1,1]) {
    const w = DEPOT.walls.find(w => side*w.nx > .6 && w.nz > .6);
    sim.loadLevel(1, true);
    const d = dims.zf + .9;
    [bus.x,bus.z] = DEPOT.w(w.x + w.nx*d, w.z + w.nz*d);
    Object.assign(bus,{h:DEPOT.th()+Math.atan2(-w.nx,-w.nz), hand:false,v:5,lastHit:null});
    refreshGrid();
    sim.step(25);
    check(bus.lastHit === '撞到圍牆', '車身穿過入口弧牆');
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
    check(!stats.hidden, '客運關卡未恢復分數表');
    check(app.level === i && sim.stops.length > 0, '客運關卡載入失敗');
  }
  check(!renderer.info.programs.some(p => p.diagnostics?.runnable === false), '著色器編譯失敗');
  return { signals: markers.length, levels: sim.LEVELS.length };
}