// 鏡頭與後照鏡。後照鏡是另外從鏡子位置往後拍一張，再左右翻轉貼到畫面上方。
import { $, dims } from './config.js';
import { THREE, renderer, scene, camera, prepareCityForCamera } from './world.js';
import { geometryReady, watchContext } from './geometry-park.js';
import { rig, rigs, prepareDepot } from './bus.js';
import { bus, bg, eng, app, busCenterInto } from './state.js';
import { preparePedsForCamera } from './peds.js';
import { prepareTrafficForCamera, beginTrafficFrame, endTrafficFrame } from './traffic.js';
import { setGlowVisible } from './lamp-glow.js';
import { perf } from './perf.js';
import { showRain, updateRain } from './rain.js';

// ───────── 主鏡頭：0 = 駕駛座（左駕）, 1 = 車外（可拖曳繞著看、捏合縮放） ─────────
const camPos = new THREE.Vector3(), camLook = new THREE.Vector3(), tmpV = new THREE.Vector3(), busC = { x: 0, z: 0 };
let lastCam = -1;
function updateCamera(dt) {
  // 轉頭速度固定（點一下自動轉到定位再轉回；使用者：太快看不到東西）：約每秒 4.0，從正前方轉到定位 0.25 秒
  { const d = app.look - app.lookV, st = 4.0 * dt; app.lookV = Math.abs(d) <= st ? app.look : app.lookV + Math.sign(d) * st; }
  const fx = Math.sin(bus.h), fz = Math.cos(bus.h), c = busCenterInto(busC);
  const snap = app.camMode !== lastCam;
  lastCam = app.camMode;
  if (app.camMode === 0) {
    // 以車體為基準，轉頭時視點沿頸部的旋轉半徑移動。
    const cab = rig.ext, ang = app.lookV * 1.13;   // 轉頭鈕轉約 65 度（2026-12-18 使用者：原本 46 度幅度太小）
    const x = .735 + .12 * Math.sin(ang), z = dims.zf - 1.14 + .12 * (Math.cos(ang) - 1);
    camPos.set(x, rig.eyeY, z).applyMatrix4(cab.matrixWorld);
    camLook.set(x + 30 * Math.sin(ang), rig.eyeY - 4.7, z + 30 * Math.cos(ang)).applyMatrix4(cab.matrixWorld);
    camera.up.set(0, 1, 0).transformDirection(cab.matrixWorld);   // 車身側傾時，駕駛的頭跟著車身一起偏
    // 半離合把引擎拖得發抖時畫面微微上下抖；撞到東西時頭往前點一下
    const shake = eng.lug * 0.012 * Math.sin(app.time * 70);
    camPos.y += shake; camLook.y += shake - bus.impact * 0.3;
  } else {
    camera.up.set(0, 1, 0);
    // 車外：以公車為中心，可以用手指拖曳繞著看（yaw 0 = 正後方，轉到 180 度就是看車頭）
    const o = app.orbit, a = bus.h + Math.PI + o.yaw, flat = o.dist * Math.cos(o.pitch);
    tmpV.set(c.x + Math.sin(a) * flat, bus.viewY + 2 + o.dist * Math.sin(o.pitch), c.z + Math.cos(a) * flat);
    camPos.lerp(tmpV, snap ? 1 : 1 - Math.exp(-(o.drag ? 18 : 4) * dt));
    const ahead = 9 * Math.max(0, Math.cos(o.yaw));   // 從後面看時視線落在車頭前方，繞到側面或前面就看車身中心
    camLook.lerp(tmpV.set(c.x + fx * ahead, bus.viewY + 2 + eng.lug * 0.045 * Math.sin(app.time * 47) - bus.impact * 0.035, c.z + fz * ahead), snap ? 1 : 1 - Math.exp(-8 * dt));
  }
  { const fov = app.camMode === 0 ? 56 * Math.exp(-.2) : 66; if (camera.fov !== fov) { camera.fov = fov; camera.updateProjectionMatrix(); } }   // 駕駛座的視角窄一點（接近人眼看前方的範圍），車外維持原本
  camera.position.copy(camPos);
  camera.lookAt(camLook);
}

// ───────── 後照鏡 ─────────
// pos / look 為車身座標 [左(+)右(-), 高度, 前(+)後(-)]（車身從 z = -3 到 9；實際位置還要加 BODY_Z）
const MIRRORS = [
  { id: 'mirL', keyOnBus: 'L', slot: 0, res: [160, 260], fov: rigs.city.mirrorViews.L.fov },
  { id: 'mirR', keyOnBus: 'R', slot: 1, res: [160, 260], fov: rigs.city.mirrorViews.R.fov },
  // 車頭右前角的廣角圓鏡（大客車的前方下視鏡）：拍攝位置就是模型上圓鏡的位置（前門柱旁、車身外側），往左前下方看；真的鏡子不可能從車頭前面拍到自己，只拍得到車頭的右前角、保險桿一小段和正前方、右前方的死角
  { id: 'mirC', keyOnBus: 'C', slot: 2, res: [144, 144], fov: 105, pos: [-1.38, 2.03, 9.32], look: [0.2, 0.4, 8.7], round: true },   // 圓鏡隨右鏡改成牛角鏡：往內 0.08、往上 0.23、往後 0.02（busmodel.js RX／RDY／RDZ，原本 [-1.46, 1.8, 9.34]），瞄準點不變
];
// 行車視野輔助畫面（真車的倒車顯影）：只在倒車時顯示車後，其他時候不顯示、也不拍。
// 以前打方向燈時也會顯示那一側的畫面，但畫面在正中間，左轉時會擋住對向來車，所以拿掉了
const MONITOR = {
  rear: { fov: 100, pos: [0, 2.9, -3.2], look: [0, 0.2, -9] },
};
const mon = { id: 'monitor', res: [192, 108], fov: 100, monitor: true, mode: null };
MIRRORS.push(mon);
const overlay = new THREE.Scene();
const ortho = new THREE.OrthographicCamera(0, 1, 1, 0, -1, 1);
// 攝影機繪製前更新實例池視錐裁切（pass 0 = 鏡子、1 = 主畫面，各用獨立 VBO 消除同格 bufferSubData 管線停頓）
const frustum = new THREE.Frustum(), projectionView = new THREE.Matrix4();
function prepareCamera(cam, pass, trafficSlot = pass === 1 ? 4 : 0) {
  cam.updateMatrixWorld();   // Camera 同步更新 matrixWorldInverse
  frustum.setFromProjectionMatrix(projectionView.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
  let t = perf?.measuring ? performance.now() : 0;
  preparePedsForCamera(cam, trafficSlot, frustum);
  if (perf?.measuring) t = perf.mark('pedestrianVisuals', t);
  prepareTrafficForCamera(cam, trafficSlot, frustum);
  if (perf?.measuring) t = perf.mark('vehicleVisuals', t);
  prepareCityForCamera(frustum, pass, trafficSlot, cam);
  prepareDepot(frustum);
  setGlowVisible(pass === 1 && app.quality > 0);
  showRain(rig, pass === 1);
  if (perf?.measuring) perf.mark('cityVisuals', t);
}
// 直接輸出已含 sRGB 的後照鏡貼圖（不重複做線性→sRGB 轉換）
function mirrorCopyMat(tex, side = THREE.FrontSide, depthTest = true) {
  return new THREE.ShaderMaterial({
    uniforms: { map: { value: tex } },
    vertexShader: 'varying vec2 vUv;void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}',
    fragmentShader: 'uniform sampler2D map;varying vec2 vUv;void main(){gl_FragColor=texture2D(map,vUv);}',
    side,
    depthTest,
    toneMapped: false,
  });
}
for (const m of MIRRORS) {
  m.el = $(m.id);
  // 後照鏡與主畫面共用 SRGB 輸出著色器，消除每格在鏡子／主畫面間反覆觸發 getParameters 重建管線。
  m.rt = new THREE.WebGLRenderTarget(m.res[0], m.res[1]);
  m.rt.texture.internalFormat = 'RGBA8';
  m.rt.texture.colorSpace = THREE.SRGBColorSpace;
  m.rt.isXRRenderTarget = true;
  m.cam = new THREE.PerspectiveCamera(m.fov, m.res[0] / m.res[1], 0.3, 150);   // 2026-12-02 渲染優化：鏡子只看 150 公尺內（原本 260），鏡面很小，遠的東西本來就看不清楚
  const geo = m.round ? new THREE.CircleGeometry(0.5, 40) : new THREE.PlaneGeometry(1, 1);
  m.quad = new THREE.Mesh(geo, mirrorCopyMat(m.rt.texture, THREE.DoubleSide, false));
  overlay.add(m.quad);
}

perf?.attachView({ mirrors: MIRRORS, overlay });   // 效能診斷（?performance）：判斷鏡頭有沒有在用、估算 RT 容量

overlay.matrixWorldAutoUpdate = false;
scene.matrixWorldAutoUpdate = false;

// 圓角長方形（像素大小），UV 照外框 0～1：左右後照鏡的畫面跟鏡框一樣四個角是圓的（以前框是圓角、畫面還是直角，角會露出來）
function rrGeo(w, h, r) {
  const x = w / 2, y = h / 2, sh = new THREE.Shape();
  sh.moveTo(-x + r, -y); sh.lineTo(x - r, -y); sh.absarc(x - r, -y + r, r, -Math.PI / 2, 0); sh.lineTo(x, y - r); sh.absarc(x - r, y - r, r, 0, Math.PI / 2);
  sh.lineTo(-x + r, y); sh.absarc(-x + r, y - r, r, Math.PI / 2, Math.PI); sh.lineTo(-x, -y + r); sh.absarc(-x + r, -y + r, r, Math.PI, 1.5 * Math.PI);
  const g = new THREE.ShapeGeometry(sh, 6), pos = g.attributes.position, uv = g.attributes.uv;
  for (let i = 0; i < pos.count; i++) uv.setXY(i, pos.getX(i) / w + 0.5, pos.getY(i) / h + 0.5);
  return g;
}
let viewWidth = 0, viewHeight = 0;
export function layout() {
  const w = innerWidth, h = innerHeight, extCam = app.camMode !== 0;
  $('hud').classList.toggle('extCam', extCam);
  const fsd = $('viewBtns'), fsdParent = h >= 520 ? $(extCam ? 'info' : 'leftCol') : $('shiftRow');
  if (fsd.parentElement !== fsdParent) fsdParent.append(fsd);
  // 右側下排可用高度扣掉踏板間距，再依排檔與油門的固定比例換算寬度。
  const hud = $('hudIn'), right = $('right');
  const available = right.getBoundingClientRect().height;
  if (available > 0) {
    const style = getComputedStyle(right), gap = parseFloat(style.rowGap);
    const shiftRatio = Number(style.getPropertyValue('--shiftRatio'));
    const gasRatio = Number(style.getPropertyValue('--gasHeightRatio'));
    const fit = Math.max(0, (available - gap) / (1 / shiftRatio + gasRatio)) + 'px';
    if (hud.style.getPropertyValue('--fitShiftWidth') !== fit) hud.style.setProperty('--fitShiftWidth', fit);
  }
  // 車門按鈕的寬度由儀表那排均分，FSD 和轉頭鈕共用它的實際寬度。
  const doorWidth = $('doorBtn').getBoundingClientRect().width;
  const dashWidth = doorWidth + 'px';
  if (doorWidth > 0 && hud.style.getPropertyValue('--dashButtonWidth') !== dashWidth) hud.style.setProperty('--dashButtonWidth', dashWidth);
  const pixelRatio = Math.min(devicePixelRatio, [1, 1.25, 1.5][app.quality]);
  if (renderer.getPixelRatio() !== pixelRatio) renderer.setPixelRatio(pixelRatio);
  if (w !== viewWidth || h !== viewHeight) {
    viewWidth = w; viewHeight = h;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    ortho.right = w; ortho.top = h;
    ortho.updateProjectionMatrix();
    invalidateMirrors();
  }
  for (const m of MIRRORS) {
    const r = m.el.getBoundingClientRect();
    const visible = r.width > 0 && r.height > 0;
    if (visible !== m.quad.visible) m.dirty = true;
    m.quad.visible = visible;
    m.quad.position.set(r.left + r.width / 2, h - (r.top + r.height / 2), 0);
    if (!m.round) {   // 鏡面是圓角長方形：圓角約短邊的 16%（真的大客車後照鏡 28 × 46 公分，圓角約 4～5 公分）
      const rad = m.monitor ? Math.min(parseFloat(getComputedStyle(m.el).getPropertyValue('--monitorRadius')), r.height / 2) : Math.round(Math.min(r.width, r.height) * 0.16), key = r.width + 'x' + r.height + 'r' + rad;
      if (m.key !== key && m.quad.visible) { m.key = key; m.el.style.borderRadius = rad + 'px'; m.quad.geometry.dispose(); m.quad.geometry = rrGeo(r.width, r.height, rad); }
      m.quad.scale.set(-1, 1, 1);
    } else m.quad.scale.set(-r.width, r.height, 1); // 負值 = 左右翻轉，才是鏡中影像
    if (m.quad.visible) {
      const aspect = r.width / r.height;
      if (m.cam.aspect !== aspect) {
        m.cam.aspect = aspect;
        const rh = Math.max(1, Math.round(m.res[0] / aspect));
        if (m.rt.height !== rh) m.rt.setSize(m.res[0], rh);
        m.cam.updateProjectionMatrix();
        m.dirty = true;
      }
    }
  }
  overlay.updateMatrixWorld(true);
}
addEventListener('resize', layout);
if (typeof ResizeObserver === 'function') { const ro = new ResizeObserver(() => layout()); for (const m of MIRRORS) ro.observe(m.el); ro.observe($('doorBtn')); }   // 左右鏡的高度跟著中間那一欄走，欄位大小變了就要重算

const bodyZ = (z) => z + (z >= 0 ? dims.zf - 9 : dims.zr + 3);   // 鏡頭設定的 z：車頭那一側貼著車頭、車尾那一側貼著車尾
// 倒車畫面的鏡頭：位置跟著車身俯仰
function local(p, out) {
  const fx = Math.sin(bus.h), fz = Math.cos(bus.h), pz = bodyZ(p[2]);
  return out.set(bus.x + p[0] * fz + pz * fx, p[1] + bus.y + pz * Math.sin(bus.pitch), bus.z - p[0] * fx + pz * fz);
}

const shadowOf = new Map(), shadowList = [];   // 駕訓班車較晚才建，用到時才找
let shadowRigCount = 0;
function setShadowsVisible(v) {
  if (shadowRigCount !== (rigs.school ? 2 : 1)) {
    shadowRigCount = rigs.school ? 2 : 1;
    for (const r of [rigs.city, rigs.school]) {
      if (r && !shadowOf.has(r)) { const s = r.ext.getObjectByName('shadow'); shadowOf.set(r, s); if (s) shadowList.push(s); }
    }
  }
  for (let i = 0; i < shadowList.length; i++) shadowList[i].visible = v;
}
let frameNo = 0;
export function invalidateMirrors() {
  frameNo = 0;
  for (const m of MIRRORS) m.dirty = true;
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) invalidateMirrors(); });
const ORDER = ['mirL', 'mirR', 'mirL', 'mirR', 'mirC'];
// 現在該顯示哪個輔助畫面：只有駕駛座打 R 檔時顯示車後
function monitorMode() {
  return app.running && app.camMode === 0 && eng.gear === 'R' ? 'rear' : null;
}
// 效能診斷（?performance）與測試用：本格拍鏡子與主畫面各花多少 JS 時間（提交繪製指令，不含 GPU 實際執行）
export const renderTime = { mirrors: 0, main: 0 };
watchContext(renderer.domElement);
// 只更新可見節點的世界矩陣，略過隱藏中的車門、車內外靜止切換與駕駛座骨架（210 -> ~25 次/格）
function updateVisibleWorld(obj, parentWorld) {
  if (!obj.visible) return;
  if (obj.matrixAutoUpdate) obj.updateMatrix();
  if (parentWorld) obj.matrixWorld.multiplyMatrices(parentWorld, obj.matrix);
  else obj.matrixWorld.copy(obj.matrix);
  if (obj.isSkinnedMesh) obj.bindMatrixInverse.copy(obj.matrixWorld).invert();
  const ch = obj.children;
  for (let i = 0; i < ch.length; i++) updateVisibleWorld(ch[i], obj.matrixWorld);
}
export function render(dt) {
  if (!geometryReady()) return;
  if (app.running && !app.paused) updateRain(dt);
  const camChanged = app.camMode !== lastCam;
  if (camChanged) {
    layout();
    if (app.camMode === 0) invalidateMirrors();
  }
  let detailStart = perf?.measuring ? performance.now() : 0;
  const drawMirrors = app.running && app.camMode === 0;
  if (drawMirrors) { rig.ext.visible = true; rig.cabin.visible = false; }
  else if (app.camMode === 0) rig.setDriverView(true);
  else { rig.ext.visible = true; rig.cabin.visible = false; }
  // 駕駛座視角只有在繪製圓鏡（mirC）或車外視角時才需要更新司機骨架
  const framePeek = drawMirrors ? frameNo : -1;
  const needCab = !drawMirrors ? app.camMode !== 0 : (MIRRORS[2].quad.visible && (MIRRORS[2].dirty || (!app.paused && ORDER[framePeek % ORDER.length] === 'mirC')));
  const prevCabVis = rig.cabGrp.visible;
  if (!needCab) rig.cabGrp.visible = false;
  updateVisibleWorld(rig.mesh, null);
  rig.cabGrp.visible = prevCabVis;
  if (perf?.measuring) detailStart = perf.mark('worldMatrix', detailStart);
  updateCamera(dt);
  // 每格輪流拍一面，主畫面 60 Hz 時左右各 24 Hz，圓鏡 12 Hz。車外視角不顯示、也不繪製鏡子。
  const mode = monitorMode();
  if (mode !== mon.mode) {
    mon.mode = mode;
    mon.el.hidden = !mode;
    if (mode) { mon.cam.fov = MONITOR[mode].fov; mon.cam.updateProjectionMatrix(); mon.dirty = true; }
    layout();   // 畫面出現或消失後，貼圖的位置要重算
  }
  if (perf?.measuring) perf.mark('cameraLayout', detailStart);
  let tv = perf?.measuring ? performance.now() : 0;
  beginTrafficFrame();
  if (perf?.measuring) perf.mark('vehicleVisuals', tv);
  let t0 = performance.now();
  try {
    if (drawMirrors) {
      rig.ext.visible = true; rig.cabin.visible = false;
      renderer.autoClear = true;   // 上一格最後疊鏡面時關掉了；畫天空前每個目標都要清除舊深度
      const frame = frameNo++;
      if (mode && mon.quad.visible && (mon.dirty || (!app.paused && frame % 2 === 1))) {
        local(MONITOR[mode].pos, mon.cam.position);
        mon.cam.lookAt(local(MONITOR[mode].look, tmpV));
        rig.cabGrp.visible = false; rig.wheel.visible = false; rig.desk.visible = false;
        renderer.setRenderTarget(mon.rt);
        perf?.passBegin('monitor');
        try { prepareCamera(mon.cam, 0, 3); renderer.render(scene, mon.cam); }
        finally { rig.cabGrp.visible = true; rig.wheel.visible = true; rig.desk.visible = true; perf?.passEnd(); }
        mon.dirty = false;
      }
      const turn = ORDER[frame % ORDER.length];
      // 車底的假影子是平面，貼著車身一起俯仰；上坡時它會穿出路面，在鏡子裡變成一大塊黑色，所以鏡子畫面不畫它
      setShadowsVisible(false);
      for (const m of MIRRORS) {
        if (m.monitor || !m.quad.visible || (!m.dirty && (app.paused || m.id !== turn))) continue;
        const side = rig.mirrorViews[m.keyOnBus];
        if (side) {
          if (m.cam.fov !== side.fov) { m.cam.fov = side.fov; m.cam.updateProjectionMatrix(); }
          // 側鏡隨車身在坡道上轉動，位置與方向使用鏡殼的同一組座標。
          m.cam.position.copy(side.pos).applyMatrix4(rig.ext.matrixWorld);
          m.cam.up.set(0, 1, 0).transformDirection(rig.ext.matrixWorld);
          m.cam.lookAt(tmpV.copy(side.look).applyMatrix4(rig.ext.matrixWorld));
        } else {
          // 圓鏡跟左右鏡一樣固定在車身上：位置、瞄準點、上方向都用車身座標換算，上下坡時車頭在鏡中的位置不變（2026-12-05 使用者；以前瞄準點維持水平，車頭會在鏡裡上下跑）
          m.cam.position.set(m.pos[0], m.pos[1], bodyZ(m.pos[2])).applyMatrix4(rig.ext.matrixWorld);
          m.cam.up.set(0, 1, 0).transformDirection(rig.ext.matrixWorld);
          m.cam.lookAt(tmpV.set(m.look[0], m.look[1], bodyZ(m.look[2])).applyMatrix4(rig.ext.matrixWorld));
        }
        // 左右側鏡向後看，不涵蓋駕駛座骨架、方向盤與儀表台（圓鏡看車頭死角仍保留）。
        const hideCab = m.keyOnBus === 'L' || m.keyOnBus === 'R';
        if (hideCab) { rig.cabGrp.visible = false; rig.wheel.visible = false; rig.desk.visible = false; }
        renderer.setRenderTarget(m.rt);
        perf?.passBegin(m.id);
        try { prepareCamera(m.cam, 0, m.slot); renderer.render(scene, m.cam); }
        finally { if (hideCab) { rig.cabGrp.visible = true; rig.wheel.visible = true; rig.desk.visible = true; } perf?.passEnd(); }
        m.dirty = false;
      }
      renderer.setRenderTarget(null);
    }
    const t1 = performance.now();
    renderTime.mirrors = t1 - t0;
    // 駕駛座視角看不到車底地面假影子，僅在車外視角繪製。
    setShadowsVisible(app.camMode !== 0);
    if (app.camMode === 0) {
      rig.setDriverView(true);
      if (drawMirrors) updateVisibleWorld(rig.ext, rig.mesh.matrixWorld);
    } else { rig.ext.visible = true; rig.cabin.visible = false; }
    renderer.autoClear = true;
    perf?.passBegin('main');
    prepareCamera(camera, 1, 4);
    renderer.render(scene, camera);
    if (app.camMode === 0) rig.setDriverView(false);
    perf?.passEnd();
    if (drawMirrors) {
      renderer.autoClear = false;
      perf?.passBegin('overlay');
      renderer.clearDepth();
      renderer.render(overlay, ortho);
      perf?.passEnd();
    }
    renderTime.main = performance.now() - t1;
  } finally {
    endTrafficFrame();
  }
}