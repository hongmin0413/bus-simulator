// 依鏡頭裁切全城的實例批次（2026-12-09 #11 效能，依 ?performance 基準）：號誌、行人原本全城各一個 InstancedMesh，主畫面與每面後照鏡每次都提交全部實例（第 4 關每次約 34 萬個三角形，占主畫面七成）。
// 做法：原本的網格（master）保留所有資料、照舊由遊戲改矩陣與顏色，但自己不畫（layer 31）；每個鏡頭各有一份子網格（同幾何、同材質），只放「格子包圍球在視錐內」的實例，掛在 master 底下（城市藏起來時一起藏）。
// 每個鏡頭繪製前 cullFor(camera)：格子可見性或 master 資料版本沒變就不重寫、不重傳。draw call 數不變；包圍球保守（涵蓋整個實例），畫面與全部提交等效。
// 自己另外用新相機呼叫 renderer.render（測試截圖等）時，要先 cullFor(那台相機)，不然看不到號誌與行人。
import * as THREE from '../lib/three.module.min.js';

// 網址加 ?nocull 時完全不裁切（跟改前一樣全部提交），給效能 A/B 與畫面比對用
const OFF = typeof location !== 'undefined' && new URLSearchParams(location.search).has('nocull');
const groups = [], cams = new Map();
const MASTER_LAYER = 31;
let nextLayer = 1;
const pv = new THREE.Matrix4(), frustum = new THREE.Frustum(), sph = new THREE.Sphere(), box = new THREE.Box3();

export class CullGroup {
  constructor(name) { this.name = name; this.members = []; this.cells = []; this.cellVer = 0; this.views = new Map(); groups.push(this); }
  add(mesh) {
    if (OFF) return mesh;
    mesh.layers.set(MASTER_LAYER);   // master 不畫，只當資料來源
    this.members.push({ mesh, byCell: [] });
    return mesh;
  }
  // spheres：每格一個 THREE.Sphere；cellOf(memberIndex, instanceIndex) → 格子編號（-1 = 不屬於任何格，不畫）
  setCells(spheres, cellOf) {
    if (OFF) return;
    this.cells = spheres;
    for (let j = 0; j < this.members.length; j++) {
      const m = this.members[j], cap = m.mesh.instanceMatrix.count, lists = spheres.map(() => []);
      for (let k = 0; k < cap; k++) { const c = cellOf(j, k); if (c >= 0) lists[c].push(k); }
      m.byCell = lists.map((l) => Int32Array.from(l));
    }
    this.cellVer++;
  }
  // 靜態實例：依位置分 size 公尺的格子，格子包圍球涵蓋格內每個實例的完整包圍球（幾何包圍球經實例矩陣換算）
  gridCells(size) {
    if (OFF) return;
    const keys = new Map(), spheres = [], inst = [];
    for (let j = 0; j < this.members.length; j++) {
      const mesh = this.members[j].mesh, g = mesh.geometry, cap = mesh.instanceMatrix.count, mat = new THREE.Matrix4(), s = new THREE.Sphere();
      if (!g.boundingSphere) g.computeBoundingSphere();
      inst[j] = new Int32Array(cap).fill(-1);
      for (let k = 0; k < mesh.count; k++) {
        mesh.getMatrixAt(k, mat);
        s.copy(g.boundingSphere).applyMatrix4(mat);
        const key = Math.floor(s.center.x / size) + ',' + Math.floor(s.center.z / size);
        let c = keys.get(key);
        if (c === undefined) { keys.set(key, c = spheres.length); spheres.push([]); }
        spheres[c].push(s.clone());
        inst[j][k] = c;
      }
    }
    const out = spheres.map((list) => {
      box.makeEmpty();
      for (const s of list) { box.expandByPoint(sph.center.copy(s.center).addScalar(s.radius)); box.expandByPoint(sph.center.copy(s.center).addScalar(-s.radius)); }
      const c = box.getCenter(new THREE.Vector3());
      let r = 0;
      for (const s of list) r = Math.max(r, c.distanceTo(s.center) + s.radius);
      return new THREE.Sphere(c, r);
    });
    this.setCells(out, (j, k) => inst[j][k]);
  }
  update(cam, frustum) {
    let v = this.views.get(cam);
    if (!v) {
      v = { mask: new Uint8Array(0), cellVer: -1, copies: [], matVer: [], colVer: [], count: [] };
      for (const { mesh } of this.members) {
        const c = new THREE.InstancedMesh(mesh.geometry, mesh.material, mesh.instanceMatrix.count);
        c.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        c.frustumCulled = false; c.count = 0; c.visible = false; c.layers.set(cams.get(cam));
        c.renderOrder = mesh.renderOrder; c.userData.cullCopy = true;
        // 透明物件的繪製先後依 InstancedMesh 包圍球中心的深度排序。子網格自己的包圍球只在第一次算（當時的部分實例），
        // 跟 master（全部實例）不同，倒數字面和其他透明物件的先後就會跟全部提交不一樣（#22 cull 測試抓到後照鏡 6 個像素）。共用 master 的包圍球
        if (!mesh.boundingSphere) mesh.computeBoundingSphere();
        c.boundingSphere = mesh.boundingSphere;
        mesh.add(c);
        c.updateMatrixWorld(true);   // 父網格可能已凍結（world.js freezeStatic），每格的全場景更新不會走到這裡
        v.copies.push(c); v.matVer.push(-1); v.colVer.push(-1); v.count.push(-1);
      }
      this.views.set(cam, v);
    }
    const cells = this.cells;
    if (v.mask.length !== cells.length) v.mask = new Uint8Array(cells.length).fill(2);
    let changed = v.cellVer !== this.cellVer;
    for (let i = 0; i < cells.length; i++) {
      const vis = frustum.intersectsSphere(cells[i]) ? 1 : 0;
      if (vis !== v.mask[i]) { v.mask[i] = vis; changed = true; }
    }
    v.cellVer = this.cellVer;
    for (let j = 0; j < this.members.length; j++) {
      const { mesh, byCell } = this.members[j], copy = v.copies[j], im = mesh.instanceMatrix, ic = mesh.instanceColor;
      const needMat = changed || v.matVer[j] !== im.version || v.count[j] !== mesh.count;
      const needCol = ic && (changed || v.colVer[j] !== ic.version || v.count[j] !== mesh.count || !copy.instanceColor);
      if (!needMat && !needCol) continue;
      if (ic && !copy.instanceColor) { copy.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(ic.array.length), 3); copy.instanceColor.setUsage(THREE.DynamicDrawUsage); }
      const src = im.array, dst = copy.instanceMatrix.array, csrc = ic?.array, cdst = copy.instanceColor?.array, limit = mesh.count;
      let n = 0;
      for (let i = 0; i < byCell.length; i++) {
        if (!v.mask[i]) continue;
        const list = byCell[i];
        for (let t = 0; t < list.length; t++) {
          const k = list[t];
          if (k >= limit) continue;
          if (needMat) dst.set(src.subarray(k * 16, k * 16 + 16), n * 16);
          if (needCol) { cdst[n * 3] = csrc[k * 3]; cdst[n * 3 + 1] = csrc[k * 3 + 1]; cdst[n * 3 + 2] = csrc[k * 3 + 2]; }
          n++;
        }
      }
      copy.count = n; copy.visible = n > 0;
      if (needMat && n) { copy.instanceMatrix.clearUpdateRanges(); copy.instanceMatrix.addUpdateRange(0, n * 16); copy.instanceMatrix.needsUpdate = true; }
      if (needCol && n) { copy.instanceColor.clearUpdateRanges(); copy.instanceColor.addUpdateRange(0, n * 3); copy.instanceColor.needsUpdate = true; }
      v.matVer[j] = im.version; if (ic) v.colVer[j] = ic.version; v.count[j] = mesh.count;
    }
  }
}

// 每次 renderer.render(scene, cam) 前呼叫：第一次見到的相機分配一個圖層（1～30）
export function cullFor(cam) {
  if (OFF) return;
  if (!cams.has(cam)) {
    if (nextLayer >= MASTER_LAYER) throw Error('cull.js：相機太多');
    cams.set(cam, nextLayer); cam.layers.enable(nextLayer++);
  }
  cam.updateMatrixWorld();
  frustum.setFromProjectionMatrix(pv.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
  for (const g of groups) g.update(cam, frustum);
}