// 在獨立測試分頁的關卡選單，執行 (await import('./tests/rendering.js')).run()
import { renderer } from '../js/world.js';
import { invalidateMirrors, layout, render } from '../js/view.js';
import { placeBusAt } from '../js/state.js';

const samePixels = (a, b) => a.length === b.length && a.every((value, i) => value === b[i]);
const assert = (condition, message) => { if (!condition) throw new Error(message); };

export function run() {
  const sim = window.__sim;
  assert(sim && !sim.app.running, '請從測試分頁的關卡選單執行');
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
      assert(first.has(target) && samePixels(first.get(target), pixels), label + '：首格跟強制重繪不同');
    }
    assert([...first].some(([target, pixels]) => old.has(target) && !samePixels(old.get(target), pixels)),
      label + '：測試的新舊場景像素必須不同');
  };
  try {
    app.running = true; app.paused = true;
    hud.hidden = false;
    sim.loadLevel(1);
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

    sim.loadLevel(1);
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

    app.paused = false;
    readPixels = false;
    captures.clear();
    for (let i = 0; i < 60; i++) render(0);
    const counts = [...captures.values()].sort((a, b) => a - b);
    assert(counts.join() === '12,24,24,30', '60 格捕捉次數有誤：' + counts.join());
    return { levelChange: true, resize: true, reverseRefresh: true, captures: counts };
  } finally {
    renderer.render = oldRender;
    layoutStyle.setProperty('--mw', mirrorWidth);
    app.running = app.paused = false;
    hud.hidden = true;
    sim.loadLevel(initialLevel);
    layout();
  }
}