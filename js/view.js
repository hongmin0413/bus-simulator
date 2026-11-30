// 鏡頭與後照鏡。後照鏡是另外從鏡子位置往後拍一張，再左右翻轉貼到畫面上方。
import { $, dims, DEPOT, warp, warpH, unwarp } from './config.js';
import { THREE, renderer, scene, camera, OBSTACLES, lambert, basic } from './world.js';
import { rig, rigs } from './bus.js';
import { bus, bg, eng, app, busCenter } from './state.js';

// ───────── 主鏡頭：0 = 駕駛座（左駕）, 1 = 車外（可拖曳繞著看、捏合縮放） ─────────
const camPos = new THREE.Vector3(), camLook = new THREE.Vector3(), tmpV = new THREE.Vector3();
let lastCam = -1;
function updateCamera(dt) {
  // 轉頭速度固定（點一下自動轉到定位再轉回；使用者：太快看不到東西）：約每秒 4.0，從正前方轉到定位 0.25 秒
  { const d = app.look - app.lookV, st = 4.0 * dt; app.lookV = Math.abs(d) <= st ? app.look : app.lookV + Math.sign(d) * st; }
  const fx = Math.sin(bus.h), fz = Math.cos(bus.h), c = busCenter();
  const snap = app.camMode !== lastCam;
  lastCam = app.camMode;
  if (app.camMode === 0) {
    // 駕駛座：貼著左側車窗、在前輪前方，眼睛離地約 2.3 公尺
    // 車身側傾時，駕駛的頭跟著車身一起偏
    // 眼睛在車身座標 [0.8, 2.3, 7.3]：離車身中線 0.8 公尺（離左側車壁約 0.45）、離擋風玻璃約 1.7 公尺、離地 2.3 公尺
    const ez = 7.3 + dims.zf - 9, ex = 0.8 + 2.3 * bus.roll;
    // 在坡道上：眼睛跟著車身抬高，視線也跟著車身仰起。半離合把引擎拖得發抖時，畫面跟著微微上下抖
    const shake = eng.lug * 0.012 * Math.sin(app.time * 70);
    camPos.set(bus.x + fx * ez + fz * ex, bus.y + ez * Math.sin(bus.pitch) + rig.eyeY - 0.8 * bus.roll + shake, bus.z + fz * ez - fx * ex);
    // 轉頭：看向左（lookV > 0）或右（lookV < 0）最多約 46 度；駕駛的頭轉過去，車子的操作照常
    const ang = app.lookV * 0.8, ca = Math.cos(ang), sa = Math.sin(ang), dx = fx * ca + fz * sa, dz = fz * ca - fx * sa;
    camLook.set(camPos.x + dx * 30, camPos.y - 1.2 + 30 * Math.tan(bus.pitch) + bus.jolt * 0.3, camPos.z + dz * 30);
  } else {
    // 車外：以公車為中心，可以用手指拖曳繞著看（yaw 0 = 正後方，轉到 180 度就是看車頭）
    const o = app.orbit, a = bus.h + Math.PI + o.yaw, flat = o.dist * Math.cos(o.pitch);
    tmpV.set(c.x + Math.sin(a) * flat, bus.y + 2 + o.dist * Math.sin(o.pitch), c.z + Math.cos(a) * flat);
    camPos.lerp(tmpV, snap ? 1 : 1 - Math.exp(-(o.drag ? 18 : 4) * dt));
    const ahead = 9 * Math.max(0, Math.cos(o.yaw));   // 從後面看時視線落在車頭前方，繞到側面或前面就看車身中心
    camLook.lerp(tmpV.set(c.x + fx * ahead, bus.y + 2, c.z + fz * ahead), snap ? 1 : 1 - Math.exp(-8 * dt));
  }
  camera.position.copy(camPos);
  camera.lookAt(camLook);
  if (app.camMode === 0) camera.rotateZ(bus.roll);
}

// ───────── 後照鏡 ─────────
// pos / look 為車身座標 [左(+)右(-), 高度, 前(+)後(-)]（車身從 z = -3 到 9；實際位置還要加 BODY_Z）
const MIRRORS = [
  // 鏡子架在車頭外側前方，往後、往下、略往外看：內側約四分之一是車身，下緣照得到前輪，後輪在中段
  { id: 'mirL', res: [320, 180], fov: 48, pos: [1.95, 2.08, 9.6], look: [9.97, -7.0, -18.3] },
  { id: 'mirR', res: [320, 180], fov: 48, pos: [-1.95, 2.15, 9.8], look: [-9.97, -3.9, -18.3] },
  // 車頭右前角的廣角圓鏡（大客車的前方下視鏡）：拍攝位置就是模型上圓鏡的位置（前門柱旁、車身外側），往左前下方看；真的鏡子不可能從車頭前面拍到自己，只拍得到車頭的右前角、保險桿一小段和正前方、右前方的死角
  { id: 'mirC', res: [200, 200], fov: 105, pos: [-1.46, 1.8, 9.34], look: [0.2, 0.4, 8.7], round: true },
];
// 行車視野輔助畫面（真車的倒車顯影）：只在倒車時顯示車後，其他時候不顯示、也不拍。
// 以前打方向燈時也會顯示那一側的畫面，但畫面在正中間，左轉時會擋住對向來車，所以拿掉了
const MONITOR = {
  rear: { txt: '後方', fov: 100, pos: [0, 2.9, -3.2], look: [0, 0.2, -9] },
};
const mon = { id: 'monitor', res: [256, 144], fov: 100, monitor: true, mode: null };
MIRRORS.push(mon);
const overlay = new THREE.Scene();
const ortho = new THREE.OrthographicCamera(0, 1, 1, 0, -1, 1);
for (const m of MIRRORS) {
  m.el = $(m.id);
  m.rt = new THREE.WebGLRenderTarget(m.res[0], m.res[1]);
  m.cam = new THREE.PerspectiveCamera(m.fov, m.res[0] / m.res[1], 0.3, 260);
  const geo = m.round ? new THREE.CircleGeometry(0.5, 40) : new THREE.PlaneGeometry(1, 1);
  m.quad = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ map: m.rt.texture, side: THREE.DoubleSide, depthTest: false }));
  overlay.add(m.quad);
}

// 公車模型外面的左右後照鏡：玩家這台貼上跟 HUD 後照鏡一樣的即時畫面（視角在外時看得到，使用者）
for (const r of Object.values(rigs)) for (const [k, id] of [['L', 'mirL'], ['R', 'mirR']]) { const mm = MIRRORS.find((q) => q.id === id); r.mirrors[k].material = new THREE.MeshBasicMaterial({ map: mm.rt.texture }); }

for (const r of Object.values(rigs)) { const mm = MIRRORS.find((q) => q.id === 'mirC'); if (r.mirrors.C) r.mirrors.C.material = new THREE.MeshBasicMaterial({ map: mm.rt.texture, side: THREE.DoubleSide }); }   // 車頭右前的圓鏡也貼 HUD 圓鏡的即時畫面

export function layout() {
  const w = innerWidth, h = innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  ortho.right = w; ortho.top = h;
  ortho.updateProjectionMatrix();
  for (const m of MIRRORS) {
    const r = m.el.getBoundingClientRect();
    m.quad.visible = r.width > 0;
    m.quad.position.set(r.left + r.width / 2, h - (r.top + r.height / 2), 0);
    m.quad.scale.set(-r.width, r.height, 1); // 負值 = 左右翻轉，才是鏡中影像
    if (r.width > 0) {
      m.cam.aspect = r.width / r.height;
      const rh = Math.round(m.res[0] / m.cam.aspect); if (m.rt.height !== rh) m.rt.setSize(m.res[0], rh);   // 拍的畫面比例跟貼的框一樣，才不會被拉扁或拉長
      if (m.id === 'mirL' || m.id === 'mirR') m.cam.fov = 2 * Math.atan(Math.tan(m.fov * Math.PI / 360) * (16 / 9) / m.cam.aspect) * 180 / Math.PI;   // 鏡子比 16:9 高：橫向視野不變，直向多看一點
      m.cam.updateProjectionMatrix();
    }
  }
}
addEventListener('resize', layout);
if (typeof ResizeObserver === 'function') { const ro = new ResizeObserver(() => layout()); for (const m of MIRRORS) ro.observe(m.el); }   // 左右鏡的高度跟著中間那一欄走，欄位大小變了就要重算

function local(p, out, level) {
  const fx = Math.sin(bus.h), fz = Math.cos(bus.h);
  const pz = p[2] + (p[2] >= 0 ? dims.zf - 9 : dims.zr + 3);   // 車頭那一側的位置貼著車頭、車尾那一側貼著車尾
  // level：瞄準點不跟著車身俯仰（上坡時車頭抬起，看向後方的點會被壓到地面底下，鏡子就變黑）
  return out.set(bus.x + p[0] * fz + pz * fx, p[1] + bus.y + (level ? 0 : pz * Math.sin(bus.pitch)), bus.z - p[0] * fx + pz * fz);
}

// ───────── 總站裡的反射鏡 ─────────
// 凸面反射鏡：鏡面是一小片球面（中間凸出來，像後照鏡），橘色外框，裝在總站裡東牆內側的入口旁、跟立牌同一排（使用者）的一根桿子上。
// 鏡子要「轉一個角度」才看得到一邊的來車：用反射定律由「玩家的視線」和「想看的方向（馬路西邊，出庫右轉往東時來車的方向）」算出鏡面朝哪裡；
// 鏡面是即時拍的畫面（左右翻轉才是鏡中影像）；玩家離總站 60 公尺內才畫（每 3 格一次），駕訓班不畫。桿子也是固定障礙物
const dmir = (() => {
  const gx = DEPOT.xc + 9.5, gz = DEPOT.z0 + 0.8, p = DEPOT.w(gx, gz), th = DEPOT.th();   // 在馬路邊那條白線上（總站出口邊緣）、出庫路線右前方約 9 公尺：第一視角往前開就看得到（太靠東牆會在視野邊緣），又不會被右轉擦到
  const norm = (x, z) => { const l = Math.hypot(x, z); return [x / l, z / l]; };
  const dv = norm(gx - DEPOT.cx, gz - DEPOT.cz);      // 玩家（停在中間車位）看向鏡子的方向（格子座標）
  const rv = norm(-1, -0.3);                           // 想看到的方向：往西、稍微往北（馬路在北邊）
  const nv = norm(rv[0] - dv[0], rv[1] - dv[1]);       // 鏡面法線 = 入射與反射方向的角平分線
  const face = th + Math.atan2(nv[0], nv[1]);          // 鏡面朝的方向（世界座標的朝向）
  const group = new THREE.Group(); group.position.set(p[0], 0, p[1]); group.rotation.y = face;
  const rt = new THREE.WebGLRenderTarget(256, 256), cam = new THREE.PerspectiveCamera(80, 1, 0.3, 220);
  rt.texture.wrapS = THREE.RepeatWrapping; rt.texture.repeat.x = -1; rt.texture.offset.x = 1;   // 左右翻轉
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 3.6, 8), lambert(0x4a4f57)); pole.position.y = 1.8; group.add(pole);
  const ring = new THREE.Mesh(new THREE.CircleGeometry(1.02, 32), basic(0x14171c, { side: THREE.DoubleSide })); ring.position.set(0, 3.9, 0.02); group.add(ring);   // 黑色外框（使用者：不用橘色）
  const back = new THREE.Mesh(new THREE.CircleGeometry(1.02, 32), basic(0x14171c)); back.position.set(0, 3.9, -0.03); back.rotation.y = Math.PI; group.add(back);
  {   // 凸面鏡：半徑 1.5 的球面切一小片（直徑約 1.76 公尺、中間凸出約 0.28 公尺），UV 用平面投影，畫面才不會繞著球面轉
    const R = 1.5, ang = 0.62, cap = new THREE.SphereGeometry(R, 40, 14, 0, Math.PI * 2, 0, ang).rotateX(Math.PI / 2).translate(0, 0, -R * Math.cos(ang));
    const pos = cap.attributes.position, uv = cap.attributes.uv, rim = R * Math.sin(ang);
    for (let i = 0; i < pos.count; i++) uv.setXY(i, pos.getX(i) / (2 * rim) + 0.5, pos.getY(i) / (2 * rim) + 0.5);
    const disc = new THREE.Mesh(cap, basic(0xffffff, { map: rt.texture })); disc.position.set(0, 3.9, 0.04); group.add(disc);
  }
  scene.add(group);
  { const u = unwarp(p[0], p[1]); OBSTACLES.push({ x: u.x, z: u.z, r: 0.07 }); }   // 格子座標用世界座標轉回來的（跟玩家的 bg 一致）
  const target = DEPOT.w(gx + rv[0] * 80, gz + rv[1] * 80);
  return { group, rt, cam, pos: new THREE.Vector3(p[0], 3.9, p[1]), target: new THREE.Vector3(target[0], 0.8, target[1]), n: 0 };
})();
let frameNo = 0;
const ORDER = ['mirL', 'mirR', 'mirL', 'mirR', 'mirC'];
// 現在該顯示哪個輔助畫面：只有打 R 檔時顯示車後
function monitorMode() {
  return app.running && eng.gear === 'R' ? 'rear' : null;
}
export function render(dt) {
  updateCamera(dt);
  // 後照鏡很吃效能（每面鏡子都要把場景再畫一次），所以每格畫面只更新其中一面：左、右、左、右、圓鏡輪流
  const mode = monitorMode();
  if (mode !== mon.mode) {
    mon.mode = mode;
    mon.el.hidden = !mode;
    if (mode) { $('monitorTxt').textContent = MONITOR[mode].txt; mon.cam.fov = MONITOR[mode].fov; }
    layout();   // 畫面出現或消失後，貼圖的位置要重算
  }
  if (app.running) {
    rig.ext.visible = true; rig.cabin.visible = false;
    if (mode && mon.quad.visible) {
      local(MONITOR[mode].pos, mon.cam.position);
      mon.cam.lookAt(local(MONITOR[mode].look, tmpV));
      renderer.setRenderTarget(mon.rt);
      renderer.render(scene, mon.cam);
    }
    if (!app.school && Math.hypot(bg.x - DEPOT.xc, bg.z - DEPOT.z0) < 60 && dmir.n++ % 3 === 0) {   // 總站裡的反射鏡
      dmir.cam.position.copy(dmir.pos); dmir.cam.lookAt(dmir.target);
      renderer.setRenderTarget(dmir.rt); renderer.render(scene, dmir.cam);
    }
    const turn = ORDER[frameNo++ % ORDER.length];
    // 車底的假影子是平面，貼著車身一起俯仰；上坡時它會穿出路面，在鏡子裡變成一大塊黑色，所以鏡子畫面不畫它
    const shadows = Object.values(rigs).map((r) => r.ext.getObjectByName('shadow')).filter(Boolean);
    for (const s of shadows) s.visible = false;
    for (const m of MIRRORS) {
      if (!m.quad.visible || m.id !== turn) continue;
      local(m.pos, m.cam.position);
      m.cam.lookAt(local(m.look, tmpV, true));
      renderer.setRenderTarget(m.rt);
      renderer.render(scene, m.cam);
    }
    for (const s of shadows) s.visible = true;
    renderer.setRenderTarget(null);
  }
  dmir.group.visible = !app.school;
  rig.ext.visible = app.camMode !== 0;
  rig.cabin.visible = app.camMode === 0;
  renderer.autoClear = true;
  renderer.render(scene, camera);
  if (app.running) {
    renderer.autoClear = false;
    renderer.clearDepth();
    renderer.render(overlay, ortho);
  }
}