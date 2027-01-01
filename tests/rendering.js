// 在獨立測試分頁的關卡選單，執行 (await import('./tests/rendering.js')).run()
import { Frustum, Group, PerspectiveCamera, PlaneGeometry } from '../lib/three.module.min.js';
import { standingCrowd, boxGeoTint, indexGeometry, renderer, updateFigs } from '../js/world.js';
import { invalidateMirrors, layout, render } from '../js/view.js';
import { placeBusAt } from '../js/state.js';
import { buildOtherBuses } from '../js/bus.js';

const sameValues = (a, b) => a.length === b.length && a.every((value, i) => value === b[i]);
const assert = (condition, message) => { if (!condition) throw new Error(message); };

// 同位置的面可能有不同法線、顏色或染色槽。還原後每一個三角形和乘客分段都要保持原樣。
function verifyIndexing() {
  const parts = [[0xff0000, 0], [0xffffff, 1], [0xffffff, 2]];
  const original = boxGeoTint(parts.map(([color, slot]) => [1, 1, 1, 0, 0, 0, color, 0, '', slot]));
  original.setDrawRange(36, 72);
  const packed = indexGeometry(original.clone());
  assert(packed.index && packed.attributes.position.count < original.attributes.position.count, '未共用重複頂點');
  assert(packed.drawRange.start === 36 && packed.drawRange.count === 72, '索引化後繪製範圍改變');
  const expanded = packed.toNonIndexed();
  for (const key in original.attributes) {
    assert(sameValues(original.attributes[key].array, expanded.attributes[key].array), '索引化後頂點屬性改變：' + key);
  }
  original.dispose(); packed.dispose(); expanded.dispose();
}

// 遠平面角落到鏡頭的直線距離超過 far，仍然在廣角鏡內。
function verifyCrowd() {
  const groups = Array.from({ length: 5 }, () => new Group());
  const base = new PlaneGeometry(), crowd = standingCrowd(base, 3, '測試', groups);
  const cam = new PerspectiveCamera(100, 1, .3, 150), frustum = new Frustum();
  for (const [wx, wz] of [[0, -50], [140, -140], [0, -400]]) {
    crowd.people.push({ wx, wz, wy: -.9, cs: 1, sn: 0, tints: new Float32Array(12) });
  }
  const prepare = (fov, slot, count) => {
    cam.fov = fov;
    cam.updateProjectionMatrix();
    frustum.setFromProjectionMatrix(cam.projectionMatrix);
    crowd.prepare(frustum, slot, cam);
    const mesh = groups[slot].children[0];
    assert(mesh.count === count && mesh.visible, '人群裁切錯誤，鏡頭 ' + slot);
    return mesh;
  };
  const wide = prepare(100, 3, 2);
  prepare(50, 0, 1);
  prepare(100, 3, 2);
  wide.instanceMatrix.clearUpdateRanges();
  prepare(50, 3, 1);
  prepare(100, 3, 2);
  const [range] = wide.instanceMatrix.updateRanges;
  assert(range?.start === 16 && range.count === 16, '人群重新出現未只補傳尾段');
  crowd.clear();
  assert(groups.every(g => !g.children[0].visible), '換關後人群殘留');
  base.dispose();
  for (const g of groups) { g.children[0].geometry.dispose(); g.children[0].dispose(); }
}

// 同一場景重拍全部鏡面後，靜態頂點配置應沿用暖機後的 VAO。
function verifyBindings(snapshot) {
  const gl = renderer.getContext(), pointer = gl.vertexAttribPointer;
  invalidateMirrors();
  snapshot();
  let changes = 0;
  try {
    gl.vertexAttribPointer = function (...args) { changes++; return pointer.apply(this, args); };
    invalidateMirrors();
    snapshot();
  } finally { gl.vertexAttribPointer = pointer; }
  assert(changes === 0, '靜止場景重拍時重新設定了 ' + changes + ' 次頂點屬性');
}

export function run() {
  const sim = window.__sim;
  assert(sim && !sim.app.running, '請從測試分頁的關卡選單執行');
  verifyIndexing();
  verifyCrowd();
  const { app, eng, stops } = sim, initialLevel = app.level;
  const hud = document.getElementById('hud'), oldRender = renderer.render;
  const layoutStyle = document.getElementById('hudIn').style, mirrorWidth = layoutStyle.getPropertyValue('--mw');
  const captures = new Map();
  let readPixels = false;
  renderer.render = function (scene, camera) {
    oldRender.call(this, scene, camera);
    const target = this.getRenderTarget();
    if (!target) return;
    if (!readPixels) { captures.set(target, (captures.get(target) ?? 0) + 1); return; }
    const pixels = new Uint8Array(target.width * target.height * 4);
    this.readRenderTargetPixels(target, 0, 0, target.width, target.height, pixels);
    captures.set(target, pixels);
  };
  const snapshot = () => {
    captures.clear();
    render(0);
    return new Map(captures);
  };
  const verifyRefresh = (old, first, fresh, label) => {
    assert(first.size === fresh.size, label + '：首格拍攝數量錯誤');
    for (const [target, pixels] of fresh) {
      assert(first.has(target) && sameValues(first.get(target), pixels), label + '：首格跟強制重繪不同');
    }
    assert([...first].some(([target, pixels]) => old.has(target) && !sameValues(old.get(target), pixels)),
      label + '：測試的新舊場景像素必須不同');
  };
  buildOtherBuses();   // 直接呼叫 loadLevel 不會等背景建車，先把駕訓班車建完
  try {
    app.running = true; app.paused = true;
    hud.hidden = false;
    sim.loadLevel(2);
    layout();
    readPixels = true;
    const city = snapshot();
    assert(city.size === 3, '開始時應拍齊三面鏡');
    sim.loadLevel(0);
    const school = snapshot();
    invalidateMirrors();
    verifyRefresh(city, school, snapshot(), '換關卡');

    const reducedWidth = document.getElementById('mirL').getBoundingClientRect().width * 0.8;
    layoutStyle.setProperty('--mw', reducedWidth + 'px');
    layout();
    const resized = snapshot();
    invalidateMirrors();
    assert(resized.size >= 2, '改變左右鏡框尺寸後應立即重拍');
    const forcedResize = new Map([...snapshot()].filter(([target]) => resized.has(target)));
    verifyRefresh(school, resized, forcedResize, '變更鏡框尺寸');
    layoutStyle.setProperty('--mw', mirrorWidth);
    layout();

    sim.loadLevel(2);
    eng.gear = 'R';
    const reverse = snapshot();
    assert(reverse.size === 4, 'R 檔應拍倒車畫面');
    const rear = [...reverse.keys()].find((target) => target.width === 192);
    assert(rear, '找不到倒車貼圖');
    eng.gear = 'N';
    snapshot();
    const stop = stops[0];
    placeBusAt(stop.x, stop.z, stop.heading);
    sim.step(1);
    eng.gear = 'R';
    const first = snapshot().get(rear);
    invalidateMirrors();
    const fresh = snapshot().get(rear);
    assert(first && fresh, '恢復 R 檔後應立即拍攝');
    verifyRefresh(new Map([[rear, reverse.get(rear)]]), new Map([[rear, first]]), new Map([[rear, fresh]]), '重新入 R 檔');

    // 鏡子先於主畫面繪製。人數改變時，第一拍就必須用新的候車名單。
    sim.loadLevel(4);
    eng.gear = 'R';
    const busy = stops[2];
    placeBusAt(busy.x, busy.z, busy.heading);
    sim.step(1);
    busy.waiting = 0; updateFigs();
    invalidateMirrors();
    const empty = snapshot();
    busy.waiting = 12; updateFigs();
    invalidateMirrors();
    const full = snapshot();
    invalidateMirrors();
    verifyRefresh(empty, full, snapshot(), '候車人數改變');

    app.paused = false;
    readPixels = false;
    verifyBindings(snapshot);
    captures.clear();
    for (let i = 0; i < 60; i++) render(0);
    const counts = [...captures.values()].sort((a, b) => a - b);
    assert(counts.join() === '12,24,24,30', '60 格捕捉次數有誤：' + counts.join());
    return { levelChange: true, resize: true, reverseRefresh: true, waitingRefresh: true, captures: counts };
  } finally {
    renderer.render = oldRender;
    layoutStyle.setProperty('--mw', mirrorWidth);
    app.running = app.paused = false;
    hud.hidden = true;
    sim.loadLevel(initialLevel);
    layout();
  }
}