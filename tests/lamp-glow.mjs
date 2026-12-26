import test from 'node:test';
import assert from 'node:assert/strict';
import { Scene } from '../lib/three.module.min.js';
import { initSharedGlow, setSharedGlowSource, setGlowVisible } from '../js/lamp-glow.js';

test('shared glow preserves signal prefix and pending uploads across traffic changes', () => {
  const mesh = initSharedGlow(new Scene(), 4);
  const attrs = [mesh.instanceMatrix, mesh.instanceColor, mesh.geometry.attributes.aGlowMode];
  const gpu = attrs.map(a => new Float32Array(a.array.length));
  function source(slot, ids) {
    const mats = new Float32Array(ids.length * 16), colors = new Float32Array(ids.length * 3);
    ids.forEach((id, i) => {
      mats[16 * i + 12] = id;
      colors[3 * i] = id ? 1 : 0;
    });
    setSharedGlowSource(slot, mats, colors, ids.length, slot);
  }
  function draw(expected, start, color = [], mode = []) {
    setGlowVisible(true);
    assert.equal(mesh.count, expected.length);
    assert.equal(mesh.visible, expected.length > 0);
    attrs.forEach((attr, i) => {
      const size = attr.itemSize;
      const [lo, hi] = [[start, expected.length], color, mode][i];
      assert.deepEqual(attr.updateRanges, lo === hi ? [] :
        [{ start: lo * size, count: (hi - lo) * size }]);
      for (const r of attr.updateRanges) gpu[i].set(attr.array.subarray(r.start, r.start + r.count), r.start);
      attr.clearUpdateRanges();
    });
    expected.forEach((id, i) => {
      assert.equal(gpu[0][16 * i + 12], id);
      assert.equal(gpu[1][3 * i], 1);
      assert.equal(gpu[2][i], id < 10 ? 0 : 1);
    });
  }
  source(0, [1, 0, 2]);
  source(1, [10, 11, 12]);
  draw([1, 2, 10, 11], 0, [0, 4], [2, 4]);
  source(1, [0, 13]);
  draw([1, 2, 13], 2);
  source(1, []);
  draw([1, 2], 2);
  source(0, [3]);
  setGlowVisible(true); // 尚未送出繪製就換了車燈，前段仍需上傳。
  setGlowVisible(false);
  source(1, [14]);
  draw([3, 14], 0, [], [1, 2]);
  source(0, []);
  draw([14], 0, [], [0, 1]);
  source(1, []);
  draw([], 0);
});