// 瀏覽器主控台：(await import('./tests/cull.js')).run()
// cull.js（號誌、行人依鏡頭裁切）的逐像素等效檢查：同一個瞬間、同一台相機，先照遊戲方式（只畫裁切後的子網格）畫一張，
// 再把子網格藏起來、讓相機看得到 master（全部實例）畫一張，兩張逐像素比較。主畫面（駕駛座、車外）、左右圓鏡、倒車各看幾個路口。
import { THREE, renderer, scene, camera } from '../js/world.js';
import { cullFor } from '../js/cull.js';
import { render as viewRender } from '../js/view.js';
import { placeBusAt } from '../js/state.js';
import { setGear } from '../js/engine.js';

function read(cam, rt) {
  renderer.setRenderTarget(rt);
  renderer.render(scene, cam);
  const px = new Uint8Array(rt.width * rt.height * 4);
  renderer.readRenderTargetPixels(rt, 0, 0, rt.width, rt.height, px);
  renderer.setRenderTarget(null);
  return px;
}
function compare(cam, w, h) {
  const rt = new THREE.WebGLRenderTarget(w, h);
  const copies = [];
  scene.traverse((o) => { if (o.userData.cullCopy) copies.push(o); });
  cullFor(cam);
  const a = read(cam, rt);
  const vis = copies.map((c) => c.visible);
  copies.forEach((c) => { c.visible = false; });
  cam.layers.enable(31);
  const b = read(cam, rt);
  cam.layers.disable(31);
  copies.forEach((c, i) => { c.visible = vis[i]; });
  rt.dispose();
  let diff = 0, max = 0;
  for (let i = 0; i < a.length; i += 4) {
    const d = Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]));
    if (d > 0) diff++;
    if (d > max) max = d;
  }
  return { diff, max, instances: copies.filter((c) => c.visible && c.layers.test(cam.layers)).reduce((s, c) => s + c.count, 0) };
}

export async function run() {
  const sim = window.__sim, out = [];
  await sim.startLevel(3);
  const { NODES } = await import('../js/roadnet.js');
  const view = await import('../js/view.js');
  const nodes = NODES.filter((n) => n.xwalk).slice(0, 8);
  sim.step(600);   // 讓行人走起來
  for (const n of nodes) {
    for (const [ang, cam] of [[0, 0], [Math.PI / 2, 0], [Math.PI, 1], [-Math.PI / 2, 0]]) {
      const h = ang, x = n.x - Math.sin(h) * 35, z = n.z - Math.cos(h) * 35;
      placeBusAt(x, z, h);
      sim.app.camMode = cam;
      setGear(n.id % 2 ? 'R' : 'N');   // 一半帶倒車畫面
      sim.step(1);
      view.invalidateMirrors();
      viewRender(1 / 60);   // 依遊戲方式擺好所有相機
      for (const [name, c, w, h2] of [['main', camera, 422, 195], ...view.cameras().map((m) => [m.id, m.cam, m.rt.width, m.rt.height])]) {
        const r = compare(c, w, h2);
        out.push({ node: n.id, ang: +ang.toFixed(2), name, ...r });
      }
    }
  }
  setGear('N'); sim.app.camMode = 0;
  const bad = out.filter((r) => r.diff > 0);
  return { checks: out.length, bad: bad.length, worst: bad.sort((a, b) => b.diff - a.diff).slice(0, 5), sampleInstances: out.slice(0, 5) };
}