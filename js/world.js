// 場景、城市（道路、標線、街廓）、紅綠燈與行人號誌、路線與站牌
import { cityLane } from './city-lanes.js';
import { restrictedLine } from './road-markings.js';
import * as THREE from '../lib/three.module.min.js';   // three 0.160.0 壓縮版（2026-12-04 換掉 1.2 MB 的未壓縮版，約 0.67 MB），直接放在版本庫裡，GitHub Pages 才載得到
import {
  hasStreet, northShoulder, protectedJunction, N, EAST, SOUTH, blockLength, WORLD, ROAD_V, ROAD_H, ownRoad, crossRoad, cornerR, curbBack, XWALK, STOP_LINE, EDGE, BAY_L, stopAlong, hasBox, hasTurnBox, stopDist,
  warp, warpH, rand, pick, rightOf, hasLight, $,
  DEPOT,
} from './config.js';
import { app } from './state.js';

export { THREE };

// 手機很容易發燙，所以解析度不開太高（上限在 main.js 設定）
export const renderer = new THREE.WebGLRenderer({ canvas: $('c'), antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
export const scene = new THREE.Scene();
scene.background = new THREE.Color(0xbcd8ee);
scene.fog = new THREE.Fog(0xbcd8ee, 160, 520);
export const camera = new THREE.PerspectiveCamera(66, 1, 0.3, 520);   // 看到 520 公尺就好：霧在 520 公尺完全蓋住，再遠畫了也看不到（2026-12-04 效能，原本 700）
scene.add(new THREE.HemisphereLight(0xffffff, 0x556070, 1.5));
const sun = new THREE.DirectionalLight(0xfff2dd, 1.6);
sun.position.set(120, 200, 60);
scene.add(sun);

export const UNIT = new THREE.BoxGeometry(1, 1, 1);
const FLAT = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);   // 平貼地面的單位方塊（標線用）
const dummy = new THREE.Object3D(), tmpColor = new THREE.Color();
// items：{ x, y, z, sx, sy, sz, ry, c }，都是世界座標
// 2026-12-04 效能：依位置切成 CHUNK 公尺見方的幾塊，每塊一個 InstancedMesh、各自用包圍球裁切，鏡頭（特別是只看 150 公尺的後照鏡）看不到的區塊就不畫。
// 回傳網格陣列；single = true 時不切塊、回傳單一網格（要用索引改某個 instance 的，例如白色標線）
// 2026-12-07 效能：手機瓶頸在 CPU 提交繪製指令，分塊越小同一種物件拆成越多次繪製。第 4 關每格繪製（主畫面／鏡子）：200 m 282／138、300 m 212／156、400 m 192／141（手機兩項各降 2～3 ms）、600 m 186／110、800 m 153／108。
// 改成 600 m（使用者選）；分塊越大顯示卡要處理越多看不到的實例，手機 FPS 掉或發熱就退回 400 m
const CHUNK = 600;
export function instanced(geo, mat, items, single = false) {
  if (single) return instancedOne(geo, mat, items);
  return groupByChunk(items).map((g) => { const m = instancedOne(geo, mat, g); m.frustumCulled = true; m.computeBoundingSphere(); return m; });
}
// 依位置分塊；回傳的順序與每塊裡的順序跟 instanced() 建出來的網格一致（要改某顆 instance 時用它對照索引）
function groupByChunk(items) {
  const groups = new Map();
  for (const it of items) { const k = Math.floor(it.x / CHUNK) + ',' + Math.floor(it.z / CHUNK); let g = groups.get(k); if (!g) groups.set(k, g = []); g.push(it); }
  return [...groups.values()];
}
function instancedOne(geo, mat, items) {
  const m = new THREE.InstancedMesh(geo, mat, items.length);
  items.forEach((it, k) => {
    dummy.position.set(it.x, it.y, it.z);
    dummy.scale.set(it.sx ?? 1, it.sy ?? 1, it.sz ?? 1);
    dummy.rotation.y = it.ry ?? 0;
    dummy.updateMatrix();
    m.setMatrixAt(k, dummy.matrix);
    if (it.c !== undefined) m.setColorAt(k, tmpColor.set(it.c));
  });
  m.frustumCulled = false;   // 散在整個城市，不能用單一包圍球裁切（切塊的由 instanced 改回裁切）
  scene.add(m);
  return m;
}
export const lambert = (color, extra) => new THREE.MeshLambertMaterial({ color, ...extra });
export const basic = (color, extra) => new THREE.MeshBasicMaterial({ color, ...extra });
export function box(parent, mat, sx, sy, sz, x, y, z) {
  const m = new THREE.Mesh(UNIT, mat);
  m.scale.set(sx, sy, sz);
  m.position.set(x, y, z);
  parent.add(m);
  return m;
}
// 把很多個方塊合併成一個幾何體（顏色寫在頂點上），一台車、一座候車亭只要畫一次，手機負擔小很多
// parts：[sx, sy, sz, x, y, z, 顏色]
export const vcMat = lambert(0xffffff, { vertexColors: true });
/* 2026-12-02 渲染優化：把一組「不會動」的模型（停著的車）裡的網格依材質合併成少數幾個。每個網格每格畫面都要單獨畫一次（draw call），
   一台車原本八、九十個網格。不透明、沒貼圖、單面的 Lambert 材質全部把顏色烘進頂點色、併成一個 vcMat 網格；其他材質（玻璃、路線牌貼圖等）同材質的才合併。
   看不見的網格（例如沒亮的燈）留著不動。回傳合併後的網格數 */
// mergeParts：幾個幾何合併成一個（各自先套 matrix；鏡像的三角形會反過來）。同一種車共用的窗框、玻璃、後照鏡用它併成一份（2026-12-02 渲染優化）
export function mergeParts(items) {
  const list = items.map(([geo, mat]) => { const g = geo.index ? geo.toNonIndexed() : geo.clone(); if (mat) { g.applyMatrix4(mat); if (mat.determinant() < 0) for (const k in g.attributes) { const at = g.attributes[k], n = at.itemSize, ar = at.array; for (let t = 0; t + 2 < at.count; t += 3) for (let c = 0; c < n; c++) { const p1 = (t + 1) * n + c, p2 = (t + 2) * n + c, v = ar[p1]; ar[p1] = ar[p2]; ar[p2] = v; } } } if (!g.attributes.normal) g.computeVertexNormals(); return g; });
  const names = Object.keys(list[0].attributes).filter((k) => list.every((g) => g.attributes[k] && g.attributes[k].itemSize === list[0].attributes[k].itemSize));
  const out = new THREE.BufferGeometry(), total = list.reduce((s2, g) => s2 + g.attributes.position.count, 0);
  for (const k of names) { const n = list[0].attributes[k].itemSize, arr = new Float32Array(total * n); let off = 0; for (const g of list) { const at = g.attributes[k]; for (let v = 0; v < at.count; v++) for (let c = 0; c < n; c++) arr[(off + v) * n + c] = at.getComponent ? at.getComponent(v, c) : at.array[v * n + c]; off += at.count; } out.setAttribute(k, new THREE.BufferAttribute(arr, n)); }
  out.computeBoundingSphere();
  return out;
}
// accept：只合併它回傳 true 的網格（例如玩家的公車只併車身上不會動的零件）
export function mergeStatic(root, accept = null) {
  root.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(root.matrixWorld).invert(), M = new THREE.Matrix4(), groups = new Map(), victims = [];
  root.traverse((o) => {
    if (!o.isMesh || o.isInstancedMesh || o === root || Array.isArray(o.material)) return;
    if (accept && !accept(o)) return;
    for (let p = o; p && p !== root; p = p.parent) if (!p.visible) return;
    const m = o.material, bake = m.isMeshLambertMaterial && !m.map && !m.transparent && m.side === THREE.FrontSide && !m.emissiveMap;
    const key = bake ? 'vc' : m.uuid + '|' + o.renderOrder;
    let g = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone();
    M.multiplyMatrices(inv, o.matrixWorld); g.applyMatrix4(M);
    if (M.determinant() < 0) for (const k in g.attributes) { const at = g.attributes[k], n = at.itemSize, ar = at.array; for (let t = 0; t + 2 < at.count; t += 3) for (let c = 0; c < n; c++) { const p1 = (t + 1) * n + c, p2 = (t + 2) * n + c, v = ar[p1]; ar[p1] = ar[p2]; ar[p2] = v; } }   // 鏡像（scale −1）的三角形要反過來，不然單面材質會看不到
    if (!g.attributes.normal) g.computeVertexNormals();
    if (bake) {
      const n = g.attributes.position.count, col = new Float32Array(n * 3), src = m.vertexColors ? g.attributes.color : null;
      for (let k = 0; k < n; k++) { col[k * 3] = (src ? src.getX(k) : 1) * m.color.r; col[k * 3 + 1] = (src ? src.getY(k) : 1) * m.color.g; col[k * 3 + 2] = (src ? src.getZ(k) : 1) * m.color.b; }
      g = new THREE.BufferGeometry().setAttribute('position', g.attributes.position).setAttribute('normal', g.attributes.normal).setAttribute('color', new THREE.BufferAttribute(col, 3));
    }
    if (!groups.has(key)) groups.set(key, { mat: bake ? vcMat : m, ro: o.renderOrder, list: [] });
    groups.get(key).list.push(g); victims.push(o);
  });
  for (const o of victims) o.parent.remove(o);
  let made = 0;
  for (const { mat, ro, list } of groups.values()) {
    const names = Object.keys(list[0].attributes).filter((k) => list.every((g) => g.attributes[k] && g.attributes[k].itemSize === list[0].attributes[k].itemSize));
    const out = new THREE.BufferGeometry(), total = list.reduce((s2, g) => s2 + g.attributes.position.count, 0);
    for (const k of names) { const n = list[0].attributes[k].itemSize, arr = new Float32Array(total * n); let off = 0; for (const g of list) { const at = g.attributes[k]; for (let v = 0; v < at.count; v++) for (let c = 0; c < n; c++) arr[(off + v) * n + c] = at.array[v * n + c]; off += at.count; } out.setAttribute(k, new THREE.BufferAttribute(arr, n)); }
    out.computeBoundingSphere();
    const mm = new THREE.Mesh(out, mat); mm.renderOrder = ro; root.add(mm); made++;
  }
  return made;
}
// 車窗：貼了隔熱紙的感覺（深藍灰、不會全透明）加上斜斜的反光，從外面還是看得到裡面的人
const winCv = document.createElement('canvas'); winCv.width = winCv.height = 64;
{ const g = winCv.getContext('2d'); g.fillStyle = 'rgba(24,38,52,0.5)'; g.fillRect(0, 0, 64, 64); const gr = g.createLinearGradient(0, 64, 64, 0); gr.addColorStop(0.15, 'rgba(255,255,255,0)'); gr.addColorStop(0.3, 'rgba(210,230,245,0.35)'); gr.addColorStop(0.42, 'rgba(255,255,255,0)'); gr.addColorStop(0.62, 'rgba(210,230,245,0.2)'); gr.addColorStop(0.7, 'rgba(255,255,255,0)'); g.fillStyle = gr; g.fillRect(0, 0, 64, 64); }
// 沒有即時畫面的後照鏡（場地裡停著的車）：天空與路面的簡單反射
const mirCv = document.createElement('canvas'); mirCv.width = 32; mirCv.height = 64;
{ const g = mirCv.getContext('2d'); const gr = g.createLinearGradient(0, 0, 0, 64); gr.addColorStop(0, '#a9cbe6'); gr.addColorStop(0.45, '#cfe0ea'); gr.addColorStop(0.5, '#6c7078'); gr.addColorStop(1, '#3a3d44'); g.fillStyle = gr; g.fillRect(0, 0, 32, 64); g.fillStyle = 'rgba(255,255,255,0.7)'; g.fillRect(14, 36, 2, 28); }
export const mirrorStatic = basic(0xffffff, { map: new THREE.CanvasTexture(mirCv) });
// 第一視角（從駕駛座往外看）的玻璃：很淡的一層色加上斜斜的反光，有玻璃的感覺但不擋視線
const winCv2 = document.createElement('canvas'); winCv2.width = winCv2.height = 64;
{ const g = winCv2.getContext('2d'); g.fillStyle = 'rgba(40,70,90,0.12)'; g.fillRect(0, 0, 64, 64); const gr = g.createLinearGradient(0, 64, 64, 0); gr.addColorStop(0.2, 'rgba(255,255,255,0)'); gr.addColorStop(0.32, 'rgba(220,235,245,0.22)'); gr.addColorStop(0.44, 'rgba(255,255,255,0)'); gr.addColorStop(0.7, 'rgba(220,235,245,0.12)'); gr.addColorStop(0.78, 'rgba(255,255,255,0)'); g.fillStyle = gr; g.fillRect(0, 0, 64, 64); }
export const winMatIn = basic(0xffffff, { map: new THREE.CanvasTexture(winCv2), transparent: true, depthWrite: false, side: THREE.DoubleSide });
export const winMat = basic(0xffffff, { map: new THREE.CanvasTexture(winCv), transparent: true, depthWrite: false });   // 擋風玻璃：透明，看得到裡面的司機與乘客（使用者）
// 司機與乘客（方塊小人，貼在座位上）：座椅、身體、頭。x,z：座位中心；y0：座位面的高度；shirt：衣服顏色
// 沒有人的座椅（駕訓班別台大客車的司機座、乘客座）
export const seatOnly = (x, y0, z, dir = 1) => [[0.5, 0.1, 0.5, x, y0 + 0.05, z, 0x1c2128], [0.5, 0.6, 0.1, x, y0 + 0.4, z - 0.28 * dir, 0x1c2128]];
// 方向盤（簡化成一個方圈加轉向柱，面向前後）：s 是大小倍率
export const wheelBoxes = (x, y, z, s = 1, dir = 1) => [[0.34 * s, 0.03, 0.03, x, y + 0.17 * s, z, 0x3a4049], [0.34 * s, 0.03, 0.03, x, y - 0.17 * s, z, 0x3a4049], [0.03, 0.34 * s, 0.03, x - 0.17 * s, y, z, 0x3a4049], [0.03, 0.34 * s, 0.03, x + 0.17 * s, y, z, 0x3a4049], [0.07, 0.07, 0.45 * s, x, y - 0.12 * s, z + 0.22 * s * dir, 0x14171c]];
// 坐著的人（沒有座椅）：身體、頭、頭髮
const EYE = 0x14100c;
export const eyes = (x, y, z, dir = 1) => [[0.04, 0.04, 0.03, x - 0.06, y, z + 0.12 * dir, EYE, 0.0145], [0.04, 0.04, 0.03, x + 0.06, y, z + 0.12 * dir, EYE, 0.0145]];   // 眼睛：臉前面兩個圓圓的小黑點
// 坐著的人（乘客）：身體、頭、頭髮、眼睛、手臂放腿上、大腿往前、小腿垂下（使用者：人要有手腳眼睛，不用太精緻）
export const person = (x, y0, z, shirt, skin = 0xe0b48f) => [[0.4, 0.55, 0.24, x, y0 + 0.4, z, shirt, 0.04], [0.24, 0.26, 0.24, x, y0 + 0.86, z, skin, 0.12], [0.26, 0.1, 0.26, x, y0 + 1.0, z, 0x2a2018, 0.05], ...eyes(x, y0 + 0.88, z),
  [0.09, 0.4, 0.09, x - 0.25, y0 + 0.4, z + 0.04, shirt, 0.03], [0.09, 0.4, 0.09, x + 0.25, y0 + 0.4, z + 0.04, shirt, 0.03],
  [0.15, 0.13, 0.42, x - 0.1, y0 + 0.14, z + 0.22, 0x2b3a55, 0.05], [0.15, 0.13, 0.42, x + 0.1, y0 + 0.14, z + 0.22, 0x2b3a55, 0.05], [0.14, 0.4, 0.14, x - 0.1, y0 - 0.06, z + 0.42, 0x2b3a55, 0.04], [0.14, 0.4, 0.14, x + 0.1, y0 - 0.06, z + 0.42, 0x2b3a55, 0.04]];
export const sitter = (x, y0, z, shirt, skin = 0xe0b48f, dir = 1) => [[0.5, 0.1, 0.5, x, y0 + 0.05, z, 0x1c2128], [0.5, 0.6, 0.1, x, y0 + 0.4, z - 0.28 * dir, 0x1c2128], [0.44, 0.6, 0.26, x, y0 + 0.4, z, shirt, 0.04], [0.24, 0.26, 0.24, x, y0 + 0.88, z, skin, 0.12], [0.27, 0.1, 0.27, x, y0 + 1.02, z - 0.01 * dir, 0x2a2018, 0.05], ...eyes(x, y0 + 0.9, z, dir),
  [0.09, 0.4, 0.09, x - 0.26, y0 + 0.4, z + 0.04 * dir, shirt, 0.03], [0.09, 0.4, 0.09, x + 0.26, y0 + 0.4, z + 0.04 * dir, shirt, 0.03]];   // dir：面向 +z 是 1、面向 -z 是 -1
const boxTpl = UNIT.toNonIndexed();
// 圓角方塊：零件第 8 個欄位給圓角半徑 r（公尺）。把方塊表面的點夾進「縮小 r 的內盒」再沿外推 r，邊與角就是圓的（半徑 = 半邊長時是球／膠囊）
const rbCache = new Map();
function roundedPart(sx, sy, sz, r, sq = '', detail = 2) {   // sq：要保持方形的那幾面（例如 'z-,y+' = 後端與上面不倒圓角），跟別的零件接在一起的面倒圓角會在接縫留下凹槽，車身看起來斷掉
  const key = sx + ',' + sy + ',' + sz + ',' + r + ',' + sq + ',' + detail;
  let out = rbCache.get(key); if (out) return out;
  const H = [sx / 2, sy / 2, sz / 2], R = Math.min(r, H[0], H[1], H[2]), pos = [], nor = [];
  const ticks = H.map((h) => [...new Set((detail > 1 ? [-h, -h + 0.29 * R, -h + R, h - R, h - 0.29 * R, h] : [-h, -h + R, h - R, h]).map((v) => +v.toFixed(5)))].sort((p, q) => p - q));
  const lo = H.map((h, i) => (sq.includes('xyz'[i] + '-') ? -h : -(h - R))), hi = H.map((h, i) => (sq.includes('xyz'[i] + '+') ? h : h - R));
  const map = (p) => {
    const c = p.map((v, i) => Math.max(lo[i], Math.min(hi[i], v))), d = p.map((v, i) => v - c[i]), l = Math.hypot(...d);
    return l < 1e-9 ? [p, [0, 0, 0]] : [c.map((v, i) => v + d[i] / l * R), d.map((v) => v / l)];
  };
  for (let a = 0; a < 3; a++) for (const sg of [1, -1]) {
    const u = (a + 1) % 3, v = (a + 2) % 3, fn = [0, 0, 0]; fn[a] = sg;
    const P = (i, j) => { const p = [0, 0, 0]; p[a] = sg * H[a]; p[u] = ticks[u][i]; p[v] = ticks[v][j]; const [q, nn] = map(p); return [q, l0(nn) ? fn : nn]; };
    const l0 = (nn) => nn[0] === 0 && nn[1] === 0 && nn[2] === 0;
    for (let i = 0; i + 1 < ticks[u].length; i++) for (let j = 0; j + 1 < ticks[v].length; j++) {
      const q = [P(i, j), P(i + 1, j), P(i + 1, j + 1), P(i, j + 1)], order = sg > 0 ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2];
      for (const k of order) { pos.push(...q[k][0]); nor.push(...q[k][1]); }
    }
  }
  out = { pos: Float32Array.from(pos), nor: Float32Array.from(nor) }; rbCache.set(key, out); return out;
}
// detail：2 = 完整圓角（每個圓角方塊約 300 個三角形）；1 = 圓角只切一刀（約 108 個，小東西、遠處用）；0 = 不倒圓角（12 個，遠處的車用）。2026-12-04 效能：車流與候車人遠處換成低細節
export function boxGeo(parts, detail = 2) {
  const P = boxTpl.attributes.position.array, Nm = boxTpl.attributes.normal.array, n = P.length;
  const rp = parts.map((p) => (p[7] > 0 && detail > 0 ? roundedPart(p[0], p[1], p[2], p[7], p[8] || '', detail) : null));
  const total = parts.reduce((t, p, k) => t + (rp[k] ? rp[k].pos.length : n), 0);
  const pos = new Float32Array(total), nor = new Float32Array(total), col = new Float32Array(total);
  let o = 0;
  parts.forEach(([sx, sy, sz, x, y, z, c], k) => {
    tmpColor.set(c);
    if (rp[k]) {
      const { pos: rpos, nor: rnor } = rp[k];
      for (let i = 0; i < rpos.length; i += 3, o += 3) { pos[o] = rpos[i] + x; pos[o + 1] = rpos[i + 1] + y; pos[o + 2] = rpos[i + 2] + z; nor[o] = rnor[i]; nor[o + 1] = rnor[i + 1]; nor[o + 2] = rnor[i + 2]; col[o] = tmpColor.r; col[o + 1] = tmpColor.g; col[o + 2] = tmpColor.b; }
      return;
    }
    for (let i = 0; i < n; i += 3, o += 3) {
      pos[o] = P[i] * sx + x; pos[o + 1] = P[i + 1] * sy + y; pos[o + 2] = P[i + 2] * sz + z;
      nor[o] = Nm[i]; nor[o + 1] = Nm[i + 1]; nor[o + 2] = Nm[i + 2];
      col[o] = tmpColor.r; col[o + 1] = tmpColor.g; col[o + 2] = tmpColor.b;
    }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}
// 圓形輪子（軸朝左右）：每個 [半徑, 厚度, x, y, z, 顏色]，全部合成一個幾何體
export function wheelGeo(list, seg = 16) {
  const parts = list.map(([r, w, x, y, z, c]) => {
    const g = new THREE.CylinderGeometry(r, r, w, seg).toNonIndexed();
    g.rotateZ(Math.PI / 2); g.translate(x, y, z);
    const n = g.attributes.position.count, col = new Float32Array(n * 3);
    tmpColor.set(c);
    for (let i = 0; i < n; i++) { col[i * 3] = tmpColor.r; col[i * 3 + 1] = tmpColor.g; col[i * 3 + 2] = tmpColor.b; }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    return g;
  });
  const cnt = parts.reduce((a, g) => a + g.attributes.position.count, 0), out = {};
  for (const k of ['position', 'normal', 'color']) {
    const arr = new Float32Array(cnt * 3); let o = 0;
    for (const g of parts) { arr.set(g.attributes[k].array, o); o += g.attributes[k].array.length; }
    out[k] = arr;
  }
  const g = new THREE.BufferGeometry();
  for (const k of ['position', 'normal', 'color']) g.setAttribute(k, new THREE.BufferAttribute(out[k], 3));
  return g;
}
// 側板與輪洞用的多邊形柱：pts 是 [z, y] 的多邊形（側面看過去的樣子），沿 x 從 xa 擠到 xb，單一顏色；tunnel 是輪洞內壁（沿弧線的帶狀面，雙面）
export function prismGeo(items) {
  const pos = [], col = [];
  const tri = (A, B, C, c) => { pos.push(...A, ...B, ...C); for (let i = 0; i < 3; i++) col.push(c.r, c.g, c.b); };
  const oriented = (A, B, C, dir, c) => { const u = [B[0] - A[0], B[1] - A[1], B[2] - A[2]], v = [C[0] - A[0], C[1] - A[1], C[2] - A[2]], n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]; if (n[0] * dir[0] + n[1] * dir[1] + n[2] * dir[2] < 0) tri(A, C, B, c); else tri(A, B, C, c); };
  for (const it of items) {
    const c = new THREE.Color(it.color);
    if (it.type === 'tunnel') {   // pts：弧線上的 [z, y]，從 xa（牆面）到 xb（裡面）
      for (let i = 0; i + 1 < it.pts.length; i++) { const p = it.pts[i], q = it.pts[i + 1]; const A = [it.xa, p[1], p[0]], B = [it.xb, p[1], p[0]], C = [it.xb, q[1], q[0]], D = [it.xa, q[1], q[0]]; tri(A, B, C, c); tri(A, C, D, c); tri(A, C, B, c); tri(A, D, C, c); }
      continue;
    }
    if (it.type === 'plate') {   // 一整片雙面的背板（凸多邊形，從中心扇形切）：xa 是它所在的 x
      const P = it.pts, cz = P.reduce((s, p) => s + p[0], 0) / P.length, cy = P.reduce((s, p) => s + p[1], 0) / P.length;
      for (let i = 0; i < P.length; i++) { const p = P[i], q = P[(i + 1) % P.length], A = [it.xa, cy, cz], B = [it.xa, p[1], p[0]], C = [it.xa, q[1], q[0]]; tri(A, B, C, c); tri(A, C, B, c); }
      continue;
    }
    const P = it.pts, T = THREE.ShapeUtils.triangulateShape(P.map((p) => new THREE.Vector2(p[0], p[1])), []);
    const lo = Math.min(it.xa, it.xb), hi = Math.max(it.xa, it.xb);
    for (const [i, j, k] of T) { const a = P[i], b = P[j], d = P[k]; oriented([hi, a[1], a[0]], [hi, b[1], b[0]], [hi, d[1], d[0]], [1, 0, 0], c); oriented([lo, a[1], a[0]], [lo, b[1], b[0]], [lo, d[1], d[0]], [-1, 0, 0], c); }
    const cz = P.reduce((s, p) => s + p[0], 0) / P.length, cy = P.reduce((s, p) => s + p[1], 0) / P.length;
    for (let i = 0; i < P.length; i++) { const p = P[i], q = P[(i + 1) % P.length], mz = (p[0] + q[0]) / 2 - cz, my = (p[1] + q[1]) / 2 - cy; const A = [lo, p[1], p[0]], B = [hi, p[1], p[0]], C = [hi, q[1], q[0]], D = [lo, q[1], q[0]]; oriented(A, B, C, [0, my, mz], c); oriented(A, C, D, [0, my, mz], c); }
  }
  const g = new THREE.BufferGeometry(), n = pos.length / 3;
  g.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(pos), 3));
  g.setAttribute('color', new THREE.BufferAttribute(Float32Array.from(col), 3));
  g.computeVertexNormals();
  return g;
}
// 後照鏡的鏡面（使用者：鏡子都是微微凸出的弧面，不是平面）：朝 +z 凸出 bulge 公尺；round 是圓鏡（球面的一小塊）。貼圖座標重算成平面對應，鏡中影像不會變形
export function mirrorGeo(w, h, bulge = 0.03, round = false) {
  let g;
  if (round) {
    const r = w / 2, R = (r * r + bulge * bulge) / (2 * bulge);
    g = new THREE.SphereGeometry(R, 28, 8, 0, Math.PI * 2, 0, Math.asin(r / R)); g.rotateX(Math.PI / 2); g.translate(0, 0, -(R - bulge));
  } else {
    g = new THREE.PlaneGeometry(w, h, 8, 8);
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) { const nx = 2 * p.getX(i) / w, ny = 2 * p.getY(i) / h; p.setZ(i, bulge * (1 - 0.5 * (nx * nx + ny * ny))); }
  }
  const p = g.attributes.position, uv = g.attributes.uv;
  for (let i = 0; i < p.count; i++) uv.setXY(i, p.getX(i) / w + 0.5, p.getY(i) / h + 0.5);
  g.computeVertexNormals();
  return g;
}
// 方形遮陽罩（行人號誌用）：上、左、右三片，下面開口，轉角是小圓弧。罩子從 z = 0 往 +z 伸出 d 公尺
export function hoodGeo(w, h, d, t = 0.025, r = 0.05) {
  const s = new THREE.Shape(), x = w / 2, y = h / 2, xi = x - t, yi = y - t, ri = Math.max(0.005, r - t);
  s.moveTo(-x, -y); s.lineTo(-x, y - r); s.absarc(-x + r, y - r, r, Math.PI, Math.PI / 2, true); s.lineTo(x - r, y); s.absarc(x - r, y - r, r, Math.PI / 2, 0, true); s.lineTo(x, -y);
  s.lineTo(xi, -y); s.lineTo(xi, yi - ri); s.absarc(xi - ri, yi - ri, ri, 0, Math.PI / 2, false); s.lineTo(-xi + ri, yi); s.absarc(-xi + ri, yi - ri, ri, Math.PI / 2, Math.PI, false); s.lineTo(-xi, -y); s.closePath();
  return new THREE.ExtrudeGeometry(s, { depth: d, bevelEnabled: false, curveSegments: 4 });
}
export function roundRect(g, x, y, w, h, r) {
  g.beginPath();
  if (g.roundRect) g.roundRect(x, y, w, h, r); else g.rect(x, y, w, h);
}
function canvasTex(w, h, draw, k = 1) {   // k：解析度倍數（畫的時候還是用 w×h 的座標）
  const cv = document.createElement('canvas');
  cv.width = w * k; cv.height = h * k;
  const g = cv.getContext('2d');
  g.setTransform(k, 0, 0, k, 0, 0);
  if (draw) draw(g);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  tex.userData.g = g;
  return tex;
}

// ───────── 城市 ─────────
// 以下的位置都先用格子座標算，再經過 warp 推歪成世界座標
const DIRS = [{ x: 1, z: 0 }, { x: -1, z: 0 }, { x: 0, z: 1 }, { x: 0, z: -1 }];
// 固定的柱子（路口的號誌桿、總站的立牌；格子座標，半徑 r 公尺）：車輛移動時當障礙物避開（traffic.js），玩家開過去會撞到（bus.js）
export const OBSTACLES = [];
// 樓（世界座標的中心與朝向、半寬 hw、半長 hl）：公車開上人行道時，依和畫面相同的輪廓擋住（bus.js）。
export const BUILDINGS = [];
// 格子座標上的一條線段（a → b），切成小段後各自擺到世界座標，彎路上才會跟著彎
function seg(list, ax, az, bx, bz, wid, y = 0.03) {
  const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / 8));
  for (let k = 0; k < n; k++) {
    const p = warp(ax + (bx - ax) * k / n, az + (bz - az) * k / n), q = warp(ax + (bx - ax) * (k + 1) / n, az + (bz - az) * (k + 1) / n);
    list.push({ x: (p.x + q.x) / 2, y, z: (p.z + q.z) / 2, sx: wid, sz: Math.hypot(q.x - p.x, q.z - p.z), ry: Math.atan2(q.x - p.x, q.z - p.z) });
  }
}
// 把幾個擠出來的多邊形合併成一個幾何體
function mergeGeos(list) {
  let n = 0;
  for (const g of list) n += g.attributes.position.count;
  const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3);
  let o = 0;
  for (const g of list) {
    const ng = g.index ? g.toNonIndexed() : g;
    pos.set(ng.attributes.position.array, o); nor.set(ng.attributes.normal.array, o);
    o += ng.attributes.position.array.length;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos.subarray(0, o), 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor.subarray(0, o), 3));
  return out;
}
// 格子座標上的矩形外框，取樣後轉成世界座標的點。r 是四個角的圓角半徑，順序為 (x0,z0)、(x1,z0)、(x1,z1)、(x0,z1)；0 = 直角
function outline(x0, x1, z0, z1, r, notch) {
  const pts = [], add = (x, z) => { const w = warp(x, z); pts.push(new THREE.Vector2(w.x, w.z)); };
  const edge = (ax, az, bx, bz) => {
    const n = Math.max(1, Math.round(Math.hypot(bx - ax, bz - az) / 7));
    for (let k = 0; k < n; k++) add(ax + (bx - ax) * k / n, az + (bz - az) * k / n);
  };
  const arc = (cx, cz, a0, R) => { if (R) for (let k = 0; k <= 6; k++) { const a = a0 + (Math.PI / 2) * k / 6; add(cx + Math.cos(a) * R, cz + Math.sin(a) * R); } };
  if (notch) { edge(x0 + r[0], z0, notch.xa, z0); for (const [px, pz] of notch.pts) pts.push(new THREE.Vector2(px, pz)); edge(notch.xb, z0, x1 - r[1], z0); }   // 缺口：總站的停車場（四個角是固定的長方形，不跟著城市彎）
  else edge(x0 + r[0], z0, x1 - r[1], z0);
  arc(x1 - r[1], z0 + r[1], -Math.PI / 2, r[1]);
  edge(x1, z0 + r[1], x1, z1 - r[2]); arc(x1 - r[2], z1 - r[2], 0, r[2]);
  edge(x1 - r[2], z1, x0 + r[3], z1); arc(x0 + r[3], z1 - r[3], Math.PI / 2, r[3]);
  edge(x0, z1 - r[3], x0, z0 + r[0]); arc(x0 + r[0], z0 + r[0], Math.PI, r[0]);
  return pts;
}
// 把外框擠成 20 公分高的平台（人行道、草地），頂面在 y = 0.2
function slab(shape) {
  const g = new THREE.ExtrudeGeometry(shape, { depth: 0.2, bevelEnabled: false, curveSegments: 1 });
  g.rotateX(Math.PI / 2);
  g.translate(0, 0.2, 0);
  return g;
}
// 路面邊線在公車停靠區那一段的白線（instance 範圍），buildRoute 用 setBayGaps 藏起來
const bayEdge = new Map(), ZERO = new THREE.Matrix4().makeScale(0, 0, 0), bayHidden = [];
let whiteMesh = null;
{
  const asphalt = new THREE.Mesh(new THREE.PlaneGeometry(WORLD + 200, WORLD + 200), lambert(0x3b3e44));
  asphalt.rotation.x = -Math.PI / 2;
  asphalt.position.set(WORLD / 2, 0, WORLD / 2);
  scene.add(asphalt);
  // 城市外圍的草地：一大片挖掉城市範圍
  const outer = new THREE.Shape([new THREE.Vector2(-1200, -1200), new THREE.Vector2(WORLD + 1200, -1200), new THREE.Vector2(WORLD + 1200, WORLD + 1200), new THREE.Vector2(-1200, WORLD + 1200)]);
  outer.holes.push(new THREE.Path(outline(-ROAD_V[0].half, WORLD + ROAD_V[N].half, -ROAD_H[0].half, WORLD + ROAD_H[N].half, [0, 0, 0, 0])));
  scene.add(new THREE.Mesh(slab(outer), lambert(0x8a857a)));

  const tex = canvasTex(128, 256, (g) => {
    g.fillStyle = '#e9e6df'; g.fillRect(0, 0, 128, 256);
    for (let r = 0; r < 12; r++) for (let c = 0; c < 6; c++) {
      g.fillStyle = Math.random() < 0.2 ? '#ffe9a8' : '#42586e';
      g.fillRect(6 + c * 20.5, 8 + r * 20.5, 13, 13);
    }
  });
  const wall = lambert(0xffffff, { map: tex }), roof = lambert(0x8a8f96);
  const palette = [0xf2e3c9, 0xd9e4ec, 0xe8c9b0, 0xcfd8c0, 0xe6e6e6, 0xc9cfe0, 0xf0d6d6, 0xb9c7d1];

  const paved = [], parks = [], buildings = [], trunks = [], crowns = [];
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
    const westMall = j === 0 && i === 4, eastMall = j === 0 && i === 3;
    const x0 = EAST[i] + (westMall ? 0 : ROAD_V[i].half), x1 = EAST[i + 1] - (eastMall ? 0 : ROAD_V[i + 1].half);
    const z0 = SOUTH[j] + ROAD_H[j].half, z1 = SOUTH[j + 1] - ROAD_H[j + 1].half;
    const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2, sx = x1 - x0, sz = z1 - z0;
    const isDepot = i === DEPOT.i && j === DEPOT.j, park = !isDepot && Math.random() < 0.17;
    const notch = isDepot ? { xa: DEPOT.xc - DEPOT.hw, xb: DEPOT.xc + DEPOT.hw, pts: [[DEPOT.xc - DEPOT.hw, DEPOT.z0], [DEPOT.xc - DEPOT.hw, DEPOT.z0 + DEPOT.D], [DEPOT.xc + DEPOT.hw, DEPOT.z0 + DEPOT.D], [DEPOT.xc + DEPOT.hw, DEPOT.z0]].map(([px, pz], k) => { if (k === 0 || k === 3) { const q = warp(px, pz); return [q.x, q.z]; } return DEPOT.w(px, pz); }) } : null;
    (park ? parks : paved).push(slab(new THREE.Shape(outline(x0, x1, z0, z1, [westMall ? 0 : cornerR(i, j), eastMall ? 0 : cornerR(i + 1, j), eastMall ? 0 : cornerR(i + 1, j + 1), westMall ? 0 : cornerR(i, j + 1)], notch))));
    if (park) {
      for (let k = 0; k < 14; k++) {
        const tx = cx + rand(-sx / 2 + 6, sx / 2 - 6), tz = cz + rand(-sz / 2 + 6, sz / 2 - 6), w = warp(tx, tz), s = rand(0.8, 1.4);
        OBSTACLES.push({ x: tx, z: tz, r: 0.25 });   // 樹幹也是障礙物（公車開上公園會撞到）
        trunks.push({ x: w.x, y: 0.2 + s, z: w.z, sx: 0.5, sy: 2 * s, sz: 0.5 });
        crowns.push({ x: w.x, y: 0.2 + 4.4 * s, z: w.z, sx: s, sy: s, sz: s });
      }
      continue;
    }
    // 每個街廓四棟樓；離路邊留一段人行道，樓的方向跟著路的彎度轉
    const lx = (sx - 12) / 2, lz = (sz - 12) / 2;
    for (const ox of [-1, 1]) for (const oz of [-1, 1]) {
      if (isDepot && oz === -1) continue;   // 總站那一側（靠馬路的兩棟）不蓋樓
      const bh = Math.random() < 0.2 ? rand(40, 70) : rand(10, 34);
      const gx = cx + ox * (lx / 2 + 1.5), gz = cz + oz * (lz / 2 + 1.5), w = warp(gx, gz), bsx = rand(lx * 0.55, lx * 0.82), bsz = rand(lz * 0.55, lz * 0.82);
      const heading = (warpH(gx, gz, 0) + warpH(gx, gz, Math.PI / 2) - Math.PI / 2) / 2;
      buildings.push({
        x: w.x, y: 0.2 + bh / 2, z: w.z, ry: heading,
        sx: bsx, sy: bh, sz: bsz, c: pick(palette),
      });
      BUILDINGS.push({ x: gx, z: gz, wx: w.x, wz: w.z, heading, hw: bsx / 2, hl: bsz / 2 });
    }
  }
  scene.add(new THREE.Mesh(mergeGeos(paved), lambert(0xa3a39c)));
  if (parks.length) scene.add(new THREE.Mesh(mergeGeos(parks), lambert(0x5f9e4c)));
  instanced(UNIT, [wall, wall, roof, roof, wall, wall], buildings);
  if (trunks.length) {
    instanced(UNIT, lambert(0x6b4a2f), trunks);
    instanced(new THREE.ConeGeometry(2.4, 5, 7), lambert(0x3f7f3a), crowns);
  }

  // ── 標線 ──
  const yellow = [], white = [], icons = [];
  // 沿著 d 方向的虛線：從 (x, z) 往 d 畫 len 公尺，線段 4 公尺、間隔約 6 公尺（車道線規格）。
  // 間隔微調成剛好填滿整段：起點就是一段線；ends = true 時終點也剛好是線段結尾（兩端接停止線），否則終點留一個間隔再接白實線
  // （2026-12-03 使用者：虛線跟停止線、白實線有時太遠或太短。原本固定從 1 公尺處開始每 10 公尺一段，尾端會空出 0～9 公尺）
  const dashed = (list, x, z, d, len, wid, ends = false) => {
    const span = ends ? len + 6 : len, n = Math.round(span / 10);
    if (n < 1 || len < 4) return;
    const P = span / n;
    for (let k = 0; k < n; k++) { const t = k * P; seg(list, x + d.x * t, z + d.z * t, x + d.x * (t + 4), z + d.z * (t + 4), wid); }
  };
  for (let i = 0; i <= N; i++) for (let j = 0; j <= N; j++) for (const d of DIRS) {
    // 從路口 (i, j) 沿 d 開往路口 (ti, tj) 的這半邊道路
    const ti = i + d.x, tj = j + d.z;
    if (!hasStreet(i, j, d)) continue;
    const road = ownRoad(d, i, j), r = rightOf(d), lit = hasLight(ti, tj);
    const tx = EAST[ti], tz = SOUTH[tj], hc = crossRoad(d, ti, tj).half;
    const uStop = stopDist(d, ti, tj, false);                                             // 汽車停止線離前方路口中心的距離
    const length = blockLength(i, j, d);
    const uFrom = length - crossRoad(d, i, j).half - (hasLight(i, j) ? STOP_LINE : 0.8);    // 這一段從哪裡開始（離前方路口中心）
    // 這條線段上離前方路口 u 公尺、離中線 lat 公尺（右側為正）的點
    const P = (u, lat) => [tx - d.x * u + r.x * lat, tz - d.z * u + r.z * lat];
    const line = (list, u0, lat0, u1, lat1, wid) => seg(list, ...P(u0, lat0), ...P(u1, lat1), wid);

    if (protectedJunction(ti, tj)) {
      /* 左轉指向線（設置規則第 188 條「弧形箭頭」，形狀照縮小型指向線圖例放大約 4.5 倍）：直桿接往左的圓弧，前端實心三角箭頭斜指左前。
         箭頭三角用一片片越來越窄的白色條帶疊出來，跟其他標線共用同一個 InstancedMesh，不增加繪製次數（2026-12-07 使用者：左轉標示線跟真實不像） */
      const lat = road.lanes[0] + 0.4, tail = uStop + 10, shaft = 2.4, R = 1.2, turn = 50 * Math.PI / 180, cu = tail - shaft, cl = lat - R;
      line(white, tail, lat, cu, lat, 0.22);
      let pu = cu, pl = lat;
      for (let k = 1; k <= 6; k++) { const t = turn * k / 6, uu = cu - R * Math.sin(t), ll = cl + R * Math.cos(t); line(white, pu, pl, uu, ll, 0.22 + 0.08 * k / 6); pu = uu; pl = ll; }
      const du = -Math.cos(turn), dl = -Math.sin(turn), HEAD = 1.0, BASE = 0.85, SLICES = 12;
      for (let k = 0; k < SLICES; k++) { const a = HEAD * k / SLICES, b = HEAD * (k + 1) / SLICES; line(white, pu + du * a, pl + dl * a, pu + du * b, pl + dl * b, BASE * (1 - (k + 0.5) / SLICES)); }
    }
    // 中線：大道與一般道路是雙黃線，巷道是黃虛線（每段路只畫一次）
    if (d.x + d.z > 0) {
      const u0 = hc + (lit ? STOP_LINE : 0.8);
      if (road.n > 1) {
        const median = (a, b) => {
          restrictedLine(...P(a, 0), ...P(b, 0), '跨越雙黃實線');
          for (const lat of [-0.2, 0.2]) line(yellow, a, lat, b, lat, 0.14);
        };
        {
          if (i === DEPOT.i && j === DEPOT.j && d.x === 1) {
            median(u0, tx - DEPOT.box.right);
            median(tx - DEPOT.box.left, uFrom);
          } else median(u0, uFrom);
        }
      }
      else { const u0s = stopDist(d, ti, tj, false), uFs = length - stopDist({ x: -d.x, z: -d.z }, i, j, false); dashed(yellow, ...P(uFs, 0), d, uFs - u0s, 0.14, true); }   // 巷道的黃虛線兩端停在各自的停止線（停止線退後那一段沒有中線；使用者）
    }
    // 車道線：白虛線，接近路口的最後 18 公尺改成白實線（禁止變換車道）
    for (let k = 1; k < road.n; k++) {
      if (j === 0 && d.x === 1 && i === 2) continue;
      const lat = road.bounds[k], solid = Math.min(18, (uFrom - uStop) / 3);
      restrictedLine(...P(uStop, lat), ...P(uStop + solid, lat), '跨越雙白實線');
      for (const offset of [-0.1, 0.1]) line(white, uStop, lat + offset, uStop + solid, lat + offset, 0.1);
      if (i === DEPOT.i && j === DEPOT.j && d.x === 1) {
        dashed(white, ...P(uFrom, lat), d, DEPOT.box.left - (tx - uFrom), 0.14, true);
        dashed(white, DEPOT.box.right, tz + lat, d, tx - uStop - solid - DEPOT.box.right, 0.14);
      } else dashed(white, ...P(uFrom, lat), d, uFrom - uStop - solid, 0.14);
    }
    if (j === 0 && d.x === 1 && i >= 1 && i <= 3) {
      const outer = road.half - EDGE;
      for (let u = uStop; u < uFrom; u += 2) {
        const next = Math.min(uFrom, u + 2), a = northShoulder(tx - u), b = northShoulder(tx - next);
        if (a + b < 0.02) continue;
        line(white, u, outer - a, next, outer - b, 0.14);
        if (Math.floor((tx - u) / 2) % 3 === 0 && a > 0.55) line(white, u, outer - a + 0.08, next, outer - 0.08, 0.12);
      }
    }
    // 路面邊線：沒有紅綠燈的路口，停止線離路口只有 0.8 公尺，這一帶的人行道轉角是圓弧、路緣往後退（curbBack），
    // 邊線要順著路緣彎過去，停止線也要拉長到碰到這條彎的邊線（使用者：邊線要跟停止線接在一起，也要順著人行道）。
    // 有紅綠燈的路口停止線在 6.8 公尺外、路緣只退一點點，維持直線。
    const lat0 = road.half - EDGE, litFront = lit, litBack = hasLight(i, j), edgeBlk = (bx, bz) => bx >= 0 && bx < N && bz >= 0 && bz < N, bi = Math.floor((i + ti) / 2 + r.x / 2), bj = Math.floor((j + tj) / 2 + r.z / 2),
      hasCurb = edgeBlk(bi, bj), Rt = hasCurb ? cornerR(ti, tj) : 0, Rf = hasCurb ? cornerR(i, j) : 0, hcF = crossRoad(d, i, j).half;
    const uA = litFront ? (hasBox(d, ti, tj) ? hc + STOP_LINE : uStop) : Math.max(uStop, hc + Rt), uB = litBack ? uFrom : length - hcF - Rf;   // 直的那一段兩端（沒燈的那端停在圓弧結束的地方）
    const bayDistance = length - stopAlong(i, j, d);
    if (i === DEPOT.i && j === DEPOT.j && d.x === 1) {
      line(white, uA, lat0, tx - DEPOT.box.right, lat0, 0.12);
      line(white, tx - DEPOT.box.left, lat0, uB, lat0, 0.12);
    } else if (uA < bayDistance - BAY_L / 2 && uB > bayDistance + BAY_L / 2) {   // 路段正中間（公車站可能在這裡）單獨一段：有站的時候 buildRoute 把它藏起來（停靠區靠人行道那邊不要線，2026-12-03 使用者）
      const ue = BAY_L / 2 - 0.15;   // 藏起來的那段比停靠區短一個線寬：邊線伸進停靠區前後橫線的寬度裡，兩條線直角接起來（使用者）
      line(white, uA, lat0, bayDistance - ue, lat0, 0.12);
      const k0 = white.length; line(white, bayDistance - ue, lat0, bayDistance + ue, lat0, 0.12); bayEdge.set(`${i},${j},${d.x},${d.z}`, [k0, white.length]);
      line(white, bayDistance + ue, lat0, uB, lat0, 0.12);
    } else line(white, uA, lat0, uB, lat0, 0.12);
    // 轉角（沒有紅綠燈的路口）：路緣是 1/4 圓弧，邊線畫成同圓心、半徑多 EDGE 的圓弧（比路緣往路中間 0.4 公尺），一個轉角只由「開進這個路口、轉角在右手邊」的那條路畫一次，
    // 弧線兩端剛好接上兩條路各自的直邊線（以前兩條路各畫一遍、兩條不同心的線疊在一起，使用者說怪怪的）
    const arcLat = (u1) => road.half + Rt - Math.sqrt((Rt + EDGE) ** 2 - (Rt - u1) ** 2);   // 弧線在離轉角起點 u1 處（從橫向道路邊緣算）離中線多遠
    if (!litFront && Rt > 0) {
      let pu = hc + Rt, pl = lat0;
      for (let k = 1; k <= 12; k++) { const ph = k / 12 * Math.PI / 2, uu = hc + Rt - (Rt + EDGE) * Math.sin(ph), ll = road.half + Rt - (Rt + EDGE) * Math.cos(ph); line(white, pu, pl, uu, ll, 0.12); pu = uu; pl = ll; }
    }
    // 停止線；有機車停等區的話，前面再多一個白框
    if (!hasBox(d, ti, tj)) line(white, uStop, 0.3, uStop, litFront || Rt === 0 ? road.half - EDGE : arcLat(Math.min(Rt, uStop - hc + 0.3)) - 0.05, 0.4);   // 有機車停等區時沒有另外一條橫跨的停止線：汽車停在停等區框的後緣（2026-12-03 使用者給的圖）   // 停止線寬 0.4，斜斜碰到弧線時靠近圓弧中心那側的角會凸出去：終點取線寬外側再往內縮一點   // 沒燈的路口停止線拉長到碰到彎的邊線
    if (hasBox(d, ti, tj)) {   // 機車停等區：自己一個獨立的長方形框（四邊都畫），旁邊照樣有雙黃線、路面邊線，不跟它們疊在一起（2026-12-03 使用者給的圖）；框的後緣就是汽車的停止線；框前面另有一條停止線（機車的），中間空 0.35 公尺
      const u0 = hc + STOP_LINE, u1 = u0 + 0.9, wl = 0.62, w = road.half - EDGE - 0.45;   // u0：框前面的停止線（機車停在這裡；2026-12-03 使用者：停等區前面還是要有停止線、但不跟框重疊），框從它後面 0.5 公尺開始
      line(white, u0 + 0.2, 0.3, u0 + 0.2, road.half - EDGE, 0.4);   // 停止線：跟一般路口一樣寬 0.4、橫跨整個車道，前緣在 u0
      line(white, u1, wl - 0.1, u1, w + 0.1, 0.3);
      line(white, uStop, wl - 0.1, uStop, w + 0.1, 0.3);
      line(white, u1, wl, uStop, wl, 0.2);
      line(white, u1, w, uStop, w, 0.2);
      {   // 每個框只畫一個圖案，放在框的正中間（使用者：不需要每條車道一個）
        const [gx, gz] = P((u1 + uStop) / 2, (w + wl) / 2), p = warp(gx, gz);
        icons.push({ x: p.x, y: 0.035, z: p.z, sx: 0.9, sz: 2.5, ry: warpH(gx, gz, Math.atan2(d.x, d.z)) + Math.PI });   // 實際尺寸 90 × 250 公分（框深約 3.3 公尺，上下各留約 0.4 公尺）
      }
    }
    // 斑馬線：橫跨整條路
    if (lit) {
      const reach = road.half + curbBack(cornerR(ti, tj), XWALK + 1.5) - 0.6;   // 轉角是圓的，斑馬線兩端要多畫一段才碰得到路緣
      for (let lat = -Math.floor(reach); lat <= reach; lat += 1) line(white, hc + XWALK, lat, hc + XWALK + 3, lat, 0.5);
    }
    // 機車待轉區：前方路口的右前角，橫向道路停止線的前面
    if (hasTurnBox(d, ti, tj)) {
      const c = turnBox(d, ti, tj), ha = 1.8, hb = 0.8;   // 沿行車方向長 3.6 公尺、寬 1.6 公尺
      const Q = (a, b) => [c.x + d.x * a + r.x * b, c.z + d.z * a + r.z * b];
      seg(white, ...Q(-ha, -hb), ...Q(ha, -hb), 0.14); seg(white, ...Q(-ha, hb), ...Q(ha, hb), 0.14);
      seg(white, ...Q(-ha, -hb), ...Q(-ha, hb), 0.14); seg(white, ...Q(ha, -hb), ...Q(ha, hb), 0.14);
    }
  }
  const markMat = (color, extra) => basic(color, { polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, ...extra });
  {   // 總站車位維持七格，前牆中央留出共用出入口。
    const { xc, z0, A, D, bw, n, hw } = DEPOT, th = DEPOT.th();
    const rseg = (list, ax, az, bx, bz, wid, y) => { const p = DEPOT.w(ax, az), q = DEPOT.w(bx, bz); list.push({ x: (p[0] + q[0]) / 2, y, z: (p[1] + q[1]) / 2, sx: wid, sz: Math.hypot(q[0] - p[0], q[1] - p[1]), ry: Math.atan2(q[0] - p[0], q[1] - p[1]) }); };
    for (let k = 0; k <= n; k++) { const x = xc + (k - n / 2) * bw; rseg(k === (n - 1) / 2 || k === (n + 1) / 2 ? yellow : white, x, z0 + A, x, z0 + D - 0.3, 0.16, 0.04); }
    rseg(white, xc - n * bw / 2, z0 + D - 0.35, xc + n * bw / 2, z0 + D - 0.35, 0.16, 0.04);
    const wallMat = lambert(0xb8b2a6), wk = (x, z, sx, sz, h) => { const p = DEPOT.w(x, z), m = new THREE.Mesh(UNIT, wallMat); m.scale.set(sx, h, sz); m.position.set(p[0], h / 2, p[1]); m.rotation.y = th; scene.add(m); };
    const WH = 2.6;   // 三面圍牆一樣高、四個角接在一起（使用者：高低不一的牆看起來像斷掉）
    wk(xc, z0 + D + 0.2, 2 * hw + 0.8, 0.4, WH);   // 後牆（寬度包到兩側圍牆的外緣）
    const sideStart = DEPOT.wallZ + 0.2, sideEnd = z0 + D + 0.4;
    for (const s of [-1, 1]) wk(xc + s * (hw + 0.2), (sideStart + sideEnd) / 2, 0.4, sideEnd - sideStart, WH);
    const span = hw + 0.4 - DEPOT.gateHalf;
    for (const s of [-1, 1]) wk(xc + s * (DEPOT.gateHalf + span / 2), DEPOT.wallZ, span, 0.4, WH);

    // 黃網線從路緣到路中線，涵蓋往東的三個車道。裁切斜線並沿用標線批次。
    const { left, right, north, south } = DEPOT.box;
    for (const z of [north, south]) seg(yellow, left, z, right, z, 0.14, 0.045);
    for (const x of [left, right]) seg(yellow, x, north, x, south, 0.14, 0.045);
    for (const s of [-1, 1]) for (let k = -Math.floor(south - north); k < right - left; k += 2) {
      const a = Math.max(0, -k), b = Math.min(south - north, right - left - k);
      if (a >= b) continue;
      const z = s === 1 ? north : south;
      seg(yellow, left + k + a, z + s * a, left + k + b, z + s * b, 0.1, 0.045);
    }

    // 字面沿微弧排列，字形邊緣擠出側面，讓招牌在斜角仍有厚度。
    const title = new THREE.Group();
    const sign = DEPOT.w(xc - DEPOT.gateHalf - span / 2, DEPOT.wallZ - 0.2);
    title.position.set(sign[0], 1.62, sign[1]); title.rotation.y = th + Math.PI;
    const size = 96, scale = 1.3 / size, depth = 0.14;
    const glyph = new THREE.PlaneGeometry(1.3, 1.3);
    const sideMat = lambert(0x415d70, { side: THREE.DoubleSide });
    for (const [k, char] of [...'總站'].entries()) {
      const tex = canvasTex(size, size, (g) => {
        g.font = 'bold 80px "Microsoft JhengHei", "PingFang TC", sans-serif';
        g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = '#fff'; g.fillText(char, 48, 50);
      });
      const pixels = tex.image.getContext('2d').getImageData(0, 0, size, size).data;
      const filled = (x, y) => x >= 0 && x < size && y >= 0 && y < size && pixels[(y * size + x) * 4 + 3] >= 128;
      const sides = [];
      const side = (x0, y0, x1, y1) => {
        const ax = (x0 - size / 2) * scale, ay = (size / 2 - y0) * scale;
        const bx = (x1 - size / 2) * scale, by = (size / 2 - y1) * scale;
        sides.push(ax, ay, 0, bx, by, 0, bx, by, depth, ax, ay, 0, bx, by, depth, ax, ay, depth);
      };
      for (let y = 0; y <= size; y++) {
        let start = -1;
        for (let x = 0; x <= size; x++) {
          if (filled(x, y) !== filled(x, y - 1)) { if (start < 0) start = x; }
          else if (start >= 0) { side(start, y, x, y); start = -1; }
        }
      }
      for (let x = 0; x <= size; x++) {
        let start = -1;
        for (let y = 0; y <= size; y++) {
          if (filled(x, y) !== filled(x - 1, y)) { if (start < 0) start = y; }
          else if (start >= 0) { side(x, start, x, y); start = -1; }
        }
      }
      const edgeGeo = new THREE.BufferGeometry();
      edgeGeo.setAttribute('position', new THREE.Float32BufferAttribute(sides, 3));
      edgeGeo.computeVertexNormals();
      const letter = new THREE.Mesh(edgeGeo, sideMat);
      const front = new THREE.Mesh(glyph, basic(0xfff3d6, { map: tex, alphaTest: 0.5 }));
      front.position.z = depth;
      const x = (k - 0.5) * 1.15;
      letter.position.set(x, 0, 0.07); letter.rotation.y = x * 0.16;
      letter.add(front); title.add(letter);
    }
    scene.add(title);
  }
  instanced(FLAT, markMat(0xe0b020), yellow);
  whiteMesh = instanced(FLAT, markMat(0xdddddd), white, true);
  // 機車停等區裡的機車圖案：照交通部標線規定的圖樣（使用者給的圖）：寬 90 公分、長 250 公分，騎士俯視——安全帽（有面罩）、身體、斜的雙臂握龍頭，下面是座墊圓與兩條斜腿、中間一條直的車身；
  // 座標是照規定圖量出來的像素（圖上 1 公分約 1.11 像素），左半邊畫好後左右鏡射
  const moto = canvasTex(100, 277, (g) => {
    g.translate(-559, -115); g.fillStyle = g.strokeStyle = '#e6e6e6'; g.lineCap = g.lineJoin = 'round';
    const mir = (x) => 1218 - x;
    const poly = (pts) => { for (const f of [(x) => x, mir]) { g.beginPath(); pts.forEach(([x, y], i) => (i ? g.lineTo(f(x), y) : g.moveTo(f(x), y))); g.closePath(); g.fill(); } };
    g.beginPath(); g.roundRect(586, 117, 46, 43, 15); g.fill();                              // 安全帽
    g.save(); g.globalCompositeOperation = 'destination-out'; g.beginPath(); g.roundRect(591, 135, 36, 9, 4); g.fill(); g.restore();   // 面罩
    poly([[587, 160], [609, 160], [609, 232], [592, 232]]);                                     // 身體（左半 + 鏡射右半）
    g.lineWidth = 12; for (const f of [(x) => x, mir]) { g.beginPath(); g.moveTo(f(584), 170); g.lineTo(f(570), 190); g.lineTo(f(577), 232); g.stroke(); }   // 雙臂
    g.beginPath(); g.roundRect(565, 232, 88, 14, 7); g.fill();                                  // 龍頭
    g.beginPath(); g.arc(609, 262, 17, 0, 7); g.fill();                                         // 座墊
    poly([[593, 280], [606, 290], [588, 314], [582, 360], [567, 326], [580, 292]]);             // 雙腿
    g.beginPath(); g.roundRect(600, 266, 18, 126, 3); g.fill();                                 // 車身
  });
  instanced(FLAT, markMat(0xffffff, { map: moto, transparent: true, depthWrite: false }), icons);
}
// 到這裡為止加進場景的都是城市的東西（地面、街廓、標線）；駕訓班關卡會把它們全部藏起來
const cityObjs = scene.children.filter((o) => o.isMesh);
export function setCityVisible(on) { for (const o of cityObjs) o.visible = on; beam.visible = on; }
// 機車待轉區的中心（格子座標）：朝 d 開進路口 (i, j) 時的右前角
export function turnBox(d, i, j) {
  const r = rightOf(d), ho = ownRoad(d, i, j).half, hc = crossRoad(d, i, j).half;
  const a = Math.min(hc - 2.3, hc * 0.5 + 0.6), b = ho + 1.5;
  return { x: EAST[i] + d.x * a + r.x * b, z: SOUTH[j] + d.z * a + r.z * b };
}

// ───────── 紅綠燈 ─────────
// axis: 0 = 沿 x 行駛, 1 = 沿 z 行駛。一個週期 36 秒：綠 14、黃 3、紅 19（兩個方向之間各有 1 秒全紅）
const CYCLE = 36, GREEN = 14, YELLOW = 3;
const groupOf = (i, j) => protectedJunction(i, j) ? 2 : (i + j) % 2;
// 總站前大道交會：兩軸各 26 秒，最後 26 秒兩軸全紅，供行人穿越。
const protectedTime = () => app.time % 78;
const phaseT = (group, axis) => group === 2 ? (protectedTime() + (axis ? 52 : 0)) % 78 :
  (app.time + (group + (axis ? 0 : 1)) * (CYCLE / 2)) % CYCLE;
function phaseState(group, axis) {
  const t = phaseT(group, axis);
  if (group === 2) return t >= 8 && t < 21 ? 'g' : t >= 21 && t < 24 ? 'y' : 'r';
  return t < GREEN ? 'g' : t < GREEN + YELLOW ? 'y' : 'r';
}
export function lightState(i, j, axis, left = false) {
  const group = groupOf(i, j);
  if (left && group === 2) return phaseT(group, axis) < 6 ? 'g' : 'r';
  return phaseState(group, axis);
}
// 該方向的紅燈還剩幾秒（不是紅燈時回傳 0）
function redLeftOf(group, axis) {
  const t = phaseT(group, axis);
  if (group === 2) return t < 8 ? 8 - t : t >= 24 ? 86 - t : 0;
  return t >= GREEN + YELLOW ? CYCLE - t : 0;
}
export const redLeft = (i, j, axis) => redLeftOf(groupOf(i, j), axis);
// 行人能不能開始過「axis 方向的那條路」：那條路的車是紅燈，而且至少還有 1 秒
export const walkLeft = (i, j, axis) => protectedJunction(i, j) ? (protectedTime() >= 52 ? Math.max(0, 77 - protectedTime()) : 0) : Math.max(0, redLeft(i, j, axis) - 1);

export const LAMP_ON = [0xff1408, 0xffaa00, 0x00f0a8], LAMP_OFF = [0x1e0705, 0x201705, 0x03201a];   // 紅、琥珀、藍綠（台灣的綠燈偏藍，不是黃綠）。沒亮的燈壓暗、亮的燈更飽和，對比大才不會糊（使用者：顏色有點糊）   // 紅、琥珀、藍綠（台灣的綠燈偏藍，不是黃綠）
export const HOUSING = 0x1e4a3a;   // 號誌外殼是深綠色
const arrowMats = {};
const lampSets = {}, countMats = {}, pedNumMats = {}, pedManMats = {};   // lampSets[群組方向]：[網格, 紅燈索引, 黃燈索引, 綠燈索引]
const KEYS = ['00', '01', '10', '11', '20', '21'];   // 群組 + 方向
const digitTex = () => canvasTex(64, 64, null, 2);   // 2 倍解析度：64 像素放大到 1 公尺的燈面上數字邊緣會糊
// 7 段式 LED 數字（真實的倒數秒數就是這種）：不亮的段用很淡的同色顯示，像真的 LED 面板。g 是 64×64 的畫布，數字置中
const SEG7 = { 0: 'abcdef', 1: 'bc', 2: 'abdeg', 3: 'abcdg', 4: 'bcfg', 5: 'acdfg', 6: 'acdefg', 7: 'abc', 8: 'abcdefg', 9: 'abcdfg' };
export function drawLedRound(g, text, color) { g.save(); g.translate(32, 32); g.scale(0.78, 0.78); g.translate(-32, -32); drawLed(g, text, color); g.restore(); }   // 圓形燈面裡放得下的縮小版
export function drawLed(g, text, color) {
  text = text.padStart(2, ' ');   // 一律兩格（個位數時十位數那格不亮、只露出淡淡的底，不補 0）
  const n = text.length, dw = Math.min(28, (62 - 3 * (n - 1)) / n), dh = 46, t = Math.max(5, dw * 0.3), y0 = 9, x00 = (64 - (n * dw + (n - 1) * 3)) / 2, hh = (dh - t) / 2;
  for (let i = 0; i < n; i++) {
    const x = x00 + i * (dw + 3), R = { a: [x + t * 0.5, y0, dw - t, t], g: [x + t * 0.5, y0 + hh, dw - t, t], d: [x + t * 0.5, y0 + dh - t, dw - t, t], f: [x, y0 + t * 0.6, t, hh - t * 0.2], b: [x + dw - t, y0 + t * 0.6, t, hh - t * 0.2], e: [x, y0 + hh + t * 0.8, t, hh - t * 0.2], c: [x + dw - t, y0 + hh + t * 0.8, t, hh - t * 0.2] };
    const on = SEG7[text[i]] ?? '';
    g.fillStyle = color;
    for (const k in R) { g.globalAlpha = on.includes(k) ? 1 : 0.2; g.fillRect(...R[k]); }
    g.globalAlpha = 1;
  }
}
function drawDigits(tex, text, color, round = false) {
  const g = tex.userData.g;
  g.clearRect(0, 0, 64, 64);
  if (text === '') { tex.needsUpdate = true; return; }   // 空的就透明，露出後面的燈
  if (round) { g.fillStyle = '#' + LAMP_OFF[1].toString(16).padStart(6, '0'); g.beginPath(); g.arc(32, 32, 31, 0, 7); g.fill(); drawLedRound(g, text, color); }   // 秒數寫在黃燈的圓形燈面上，底色就是黃燈沒亮的顏色（使用者：背景色跟其它燈一樣）
  else { g.fillStyle = '#050807'; g.fillRect(0, 0, 64, 64); drawLed(g, text, color); }   // 行人號誌的秒數：黑底比較清楚
  tex.needsUpdate = true;
}
// 行人號誌的小人（真實的：紅燈是正面站著；綠燈是側面走路，腳與手一圈四格輪流擺，最後幾秒閃爍並走得更快）
function manTex(color, phase) {
  return canvasTex(64, 64, (g) => {
    g.fillStyle = '#04080a'; g.fillRect(0, 0, 64, 64);
    g.strokeStyle = g.fillStyle = color; g.lineCap = 'round'; g.lineJoin = 'round';
    if (phase === null) {   // 站著：正面
      g.beginPath(); g.arc(32, 10, 6.5, 0, 7); g.fill();
      g.lineWidth = 8; g.beginPath(); g.moveTo(32, 20); g.lineTo(32, 38); g.stroke();
      g.lineWidth = 6; g.beginPath(); g.moveTo(32, 38); g.lineTo(27, 58); g.moveTo(32, 38); g.lineTo(37, 58); g.moveTo(32, 23); g.lineTo(25, 38); g.moveTo(32, 23); g.lineTo(39, 38); g.stroke();
      return;
    }
    // 走路：側面。畫面上面向左（使用者：方向相反了，所以整張左右翻過來）。髖 (30, 37)、肩 (32, 22)；兩條腿相位差 180 度，手跟對側的腿反向擺
    g.translate(64, 0); g.scale(-1, 1);
    const hip = [30, 37], sh = [32, 22];
    g.beginPath(); g.arc(34, 11, 6.5, 0, 7); g.fill();
    g.lineWidth = 8; g.beginPath(); g.moveTo(...sh); g.lineTo(...hip); g.stroke();
    const limb = (x, y, l1, a1, l2, a2) => { const kx = x + l1 * Math.sin(a1), ky = y + l1 * Math.cos(a1); return [[kx, ky], [kx + l2 * Math.sin(a2), ky + l2 * Math.cos(a2)]]; };
    g.lineWidth = 6;
    for (const k of [0, 1]) {
      const p = phase + k * Math.PI, th = 0.6 * Math.sin(p), sk = th - 0.7 * Math.max(0, Math.cos(p)) - 0.1;   // 大腿前後擺；腿往前跨之後小腿往後收
      const [knee, foot] = limb(hip[0], hip[1], 11, th, 12, sk);
      g.beginPath(); g.moveTo(...hip); g.lineTo(...knee); g.lineTo(...foot); g.lineTo(foot[0] + 3, foot[1]); g.stroke();   // 腳尖往前
      const ar = -0.55 * Math.sin(p), [elb, hand] = limb(sh[0], sh[1] + 2, 8, ar, 8, ar + 0.5);
      g.beginPath(); g.moveTo(sh[0], sh[1] + 2); g.lineTo(...elb); g.lineTo(...hand); g.stroke();
    }
  }, 2);
}
function scaledPart(it, x, y, z, scale) {
  it.x = x + (it.x - x) * scale;
  it.y = y + (it.y - y) * scale;
  it.z = z + (it.z - z) * scale;
  it.sx = (it.sx ?? 1) * scale;
  it.sy = (it.sy ?? 1) * scale;
  it.sz = (it.sz ?? 1) * scale;
  return it;
}
const MAN_RED = manTex('#ff2a2a', null), MAN_GREEN = [0, 1, 2, 3].map((i) => manTex('#00e8a8', i * Math.PI / 2));
{
  const arrowFaces = {20: [], 21: []};
  const poles = [], arms = [], pedPoles = [], heads = [], visors = [], pedBox = [], pedHoods = [], bezels = [], lamps = {}, counts = {}, pedNums = {}, pedMen = {};
  const face = new THREE.PlaneGeometry(1, 1), disc = new THREE.CircleGeometry(0.5, 28);
  for (let i = 1; i < N; i++) for (let j = 1; j < N; j++) for (const d of DIRS) {
    if (!hasStreet(i, j, {x:-d.x, z:-d.z})) continue;
    // 朝 d 開進路口 (i, j) 的車看的燈：在路口對面的右側立一根桿子，橫桿伸到車道上方，掛一組橫式燈頭
    const r = rightOf(d), key = `${groupOf(i, j)}${d.x !== 0 ? 0 : 1}`;
    const four = protectedJunction(i, j);
    const ho = ownRoad(d, i, j).half, hc = crossRoad(d, i, j).half, hd = Math.atan2(d.x, d.z);
    const R = cornerR(i, j), k0 = R * 0.3 + 1;   // 桿子立在圓角內側的人行道上
    // 燈箱兩面都有燈，所以每個方向只做停止線這一側右邊（近端）的一組；它的背面就是對向車看到的遠端燈（在對向車的左邊）。結果每個方向看到：近的在右側、遠的在左側，各一個（使用者）
    const size = Math.max(ho, hc) >= ROAD_H[1].half ? 1.18 : 1;
    for (const near of [true]) {
      const along = near ? -(hc + XWALK + 3.2) : hc + k0, side = near ? ho + curbBack(R, XWALK + 3.2) + 1.1 : ho + k0;   // 路口轉角的路緣是圓弧、往後退，桿子要跟著退到人行道上（使用者截圖：桿子插在路面上）
      const gx = EAST[i] + d.x * along + r.x * side, gz = SOUTH[j] + d.z * along + r.z * side;
      OBSTACLES.push({ x: gx, z: gz, r: 0.17 });
      const p = warp(gx, gz), px = EAST[i] + r.x * ho / 2, pz = SOUTH[j] + r.z * ho / 2;
      const h0 = warpH(px + d.x * along, pz + d.z * along, hd);
      const h1 = warpH(px - d.x * along, pz - d.z * along, hd);
      const h = Math.atan2(Math.sin(h0) + Math.sin(h1), Math.cos(h0) + Math.cos(h1)), fx = Math.sin(h), fz = Math.cos(h), lx = fz, lz = -fx;   // (lx, lz)：駕駛看過去的左邊
      const arm = near ? ho * 0.5 + 0.9 : ho * 0.75 + k0, hx = p.x + lx * arm, hz = p.z + lz * arm;      // 燈頭中心
      poles.push({ x: p.x, y: 3.3, z: p.z });
      arms.push({ x: p.x + lx * (arm + 1.6) / 2, y: 6.5, z: p.z + lz * (arm + 1.6) / 2, sx: arm + 1.6, ry: h });   /* 橫桿尾端在燈箱裡面（燈箱半寬 2.025、圓角 0.16），原本 +2 只差 2.5 公分，留多一點 */
      const headPart = it => scaledPart(it, hx, 6.5, hz, size);
      heads.push(headPart({ sx: four ? 1.32 : 1, x: hx, y: 6.5, z: hz, ry: h }));   // 燈頭放大（使用者：小螢幕看不清楚）
      // 燈箱兩面都有燈：前面給開進來的車看，後面給對向的車看（對向的號誌同一組，顏色一樣）；每顆燈上面都有帽簷（使用者）
      for (let k = 0; k < 3; k++) {   // 平的圓形燈面貼在燈箱兩面（使用者：紅綠燈全部用平面）
        const o = four ? [1.8, 0.6, -1.8][k] : 1.2 - k * 1.2, cx = hx + lx * o, cz = hz + lz * o, bx = hx - lx * o, bz = hz - lz * o;   /* 背面（對向車看的那面）左右對調：兩面都是紅燈在左、綠燈在右（2026-12-01 使用者：雙面燈還是紅左綠右） */
        (lamps[key + k] ||= []).push(headPart({ x: cx - fx * 0.285, y: 6.5, z: cz - fz * 0.285, ry: h + Math.PI }), headPart({ x: bx + fx * 0.285, y: 6.5, z: bz + fz * 0.285, ry: h }));
        bezels.push(headPart({ x: cx - fx * 0.28, y: 6.5, z: cz - fz * 0.28, ry: h + Math.PI }), headPart({ x: bx + fx * 0.28, y: 6.5, z: bz + fz * 0.28, ry: h }));   // 燈面外圈一圈黑邊，燈的輪廓比較清楚
        visors.push(headPart({ x: cx, y: 6.5, z: cz, ry: h }), headPart({ x: bx, y: 6.5, z: bz, ry: h + Math.PI }));
      }
      // 紅燈倒數：秒數蓋在中間黃燈的燈面上（紅燈時黃燈不亮；使用者），前後兩面都有
      if (four) {   // 設置規則第 203 條：橫排由左至右為紅、黃、左轉箭頭、圓形綠燈（2026-12-07 使用者：左轉燈在黃燈跟綠燈中間）
        const off = -0.6;
        arrowFaces[key].push(headPart({ x: hx + lx * off - fx * 0.285, y: 6.5, z: hz + lz * off - fz * 0.285, ry: h + Math.PI }),
          headPart({ x: hx - lx * off + fx * 0.285, y: 6.5, z: hz - lz * off + fz * 0.285, ry: h }));
      }
      const shift = four ? 0.6 : 0;
      (counts[key] ||= []).push(headPart({ x: hx + lx * shift - fx * 0.292, y: 6.5, z: hz + lz * shift - fz * 0.292, sx: 1.0, sy: 1.0, ry: h + Math.PI }), headPart({ x: hx - lx * shift + fx * 0.292, y: 6.5, z: hz - lz * shift + fz * 0.292, sx: 1.0, sy: 1.0, ry: h }));
    }

    // 行人號誌：這一側斑馬線（橫越 d 方向的路）的兩端各一個，面向對面
    const pw = ho + curbBack(R, XWALK + 1.5) + 0.9;   // 行人號誌離路中線多遠：站在退後的路緣內側
    for (const side of [1, -1]) {
      const qx = EAST[i] - d.x * (hc + XWALK + 1.5) + r.x * side * pw, qz = SOUTH[j] - d.z * (hc + XWALK + 1.5) + r.z * side * pw;
      OBSTACLES.push({ x: qx, z: qz, r: 0.08 });
      const q = warp(qx, qz), opposite = warp(qx - 2 * r.x * side * pw, qz - 2 * r.z * side * pw);
      const a = Math.atan2(opposite.x - q.x, opposite.z - q.z), nx = Math.sin(a), nz = Math.cos(a);
      pedPoles.push({ x: q.x, y: 1.4, z: q.z });
      const pedPart = it => scaledPart(it, q.x, 2.95, q.z, size);
      pedBox.push(pedPart({ x: q.x, y: 2.95, z: q.z, ry: a }));
      (pedNums[key] ||= []).push(pedPart({ x: q.x + nx * 0.16, y: 3.26, z: q.z + nz * 0.16, sx: 0.54, sy: 0.54, ry: a }));
      (pedMen[key] ||= []).push(pedPart({ x: q.x + nx * 0.16, y: 2.68, z: q.z + nz * 0.16, sx: 0.54, sy: 0.54, ry: a }));
      for (const hy of [3.26, 2.68]) pedHoods.push(pedPart({ x: q.x + nx * 0.11, y: hy, z: q.z + nz * 0.11, ry: a }));   /* 罩子根部插進外殼 4 公分（2026-12-03 使用者：罩子跟後面的外殼有分離感；外殼圓角讓前面邊緣往後彎，罩子貼在平面上會露縫） */   // 兩格（秒數、小人）各一個方形遮陽罩（使用者）
    }
  }
  // 燈頭、行人號誌外殼、遮陽罩都是圓角的（使用者：紅綠燈要有圓弧）；桿子與橫桿是圓柱
  const poleMat = lambert(0x4a4f57), rb = (w2, h2, d2, r) => boxGeo([[w2, h2, d2, 0, 0, 0, HOUSING, r]]);
  instanced(new THREE.CylinderGeometry(0.14, 0.17, 6.6, 10), poleMat, poles);
  instanced(new THREE.CylinderGeometry(0.1, 0.1, 1, 8).rotateZ(Math.PI / 2), poleMat, arms);
  instanced(new THREE.CylinderGeometry(0.07, 0.08, 2.4, 8), poleMat, pedPoles);
  instanced(rb(4.05, 1.35, 0.55, 0.16), vcMat, heads);
  // 帽簷：圓弧狀（半圓筒，罩住燈面的上半與兩側，約 220 度），往車子來的方向（-z）伸出 0.55 公尺；兩面各一組
  { const hood = new THREE.CylinderGeometry(0.56, 0.56, 0.55, 20, 1, true, Math.PI - 1.92, 3.84).rotateX(Math.PI / 2).translate(0, 0, -0.55);
    instanced(hood, lambert(HOUSING, { side: THREE.DoubleSide }), visors); }
  instanced(rb(0.62, 1.25, 0.3, 0.06), vcMat, pedBox);
  instanced(hoodGeo(0.6, 0.57, 0.19), lambert(HOUSING, { side: THREE.DoubleSide }), pedHoods);   // 深 0.19：4 公分插在外殼裡，露出 15 公分（原本露出 30，使用者：伸太出去，一半就好）
  instanced(new THREE.CircleGeometry(0.54, 28), basic(0x050505), bezels);
  const sphere = new THREE.CircleGeometry(0.48, 28);
  /* 2026-12-07 效能：12 種燈（4 組號誌 × 紅黃綠）原本各一個材質、每個分塊各畫一次；改成同一個材質，顏色寫在每顆燈上（instanceColor），
     每個分塊只畫一次，畫面不變。燈號改變時只改那一組燈的顏色 */
  const lampItems = [];
  for (const key in lamps) for (const it of lamps[key]) lampItems.push({ ...it, c: LAMP_OFF[+key[2]], lamp: key });
  const lampMeshes = instanced(sphere, basic(0xffffff), lampItems), lampGroups = groupByChunk(lampItems);
  lampMeshes.forEach((m, n) => lampGroups[n].forEach((it, k) => { const set = lampSets[it.lamp.slice(0, 2)] ||= []; (set[+it.lamp[2]] ||= []).push([m, k]); }));
  const arrowTex = canvasTex(64, 64, g => {
    g.fillStyle = '#071811'; g.beginPath(); g.arc(32,32,31,0,Math.PI*2); g.fill();
    // 設置規則第 204 條：左轉箭頭水平向左
    g.fillStyle = '#ffffff'; g.beginPath(); g.moveTo(8,32); g.lineTo(28,14); g.lineTo(28,26);
    g.lineTo(56,26); g.lineTo(56,38); g.lineTo(28,38); g.lineTo(28,50); g.fill();
  });
  for (const key of ['20', '21']) {
    arrowMats[key] = basic(0xffffff, { map: arrowTex, transparent: true });
    instanced(face, arrowMats[key], arrowFaces[key]);
  }
  for (const key of KEYS) {
    countMats[key] = basic(0xffffff, { map: digitTex(), transparent: true });
    pedNumMats[key] = basic(0xffffff, { map: digitTex() });
    pedManMats[key] = basic(0xffffff, { map: MAN_RED });
    instanced(face, countMats[key], counts[key]);
    instanced(face, pedNumMats[key], pedNums[key]);
    instanced(face, pedManMats[key], pedMen[key]);
  }
}
cityObjs.push(...scene.children.filter((o) => o.isMesh && !cityObjs.includes(o)));   // 紅綠燈與行人號誌
const shown = {};   // 各號誌目前顯示的內容，有變才重畫貼圖

export function updateLights() {   // 每格呼叫；2026-12-04 效能：燈色、小人顏色有變才設（以前每格都重設 12 個材質）
  for (let g = 0; g < 3; g++) for (let a = 0; a < 2; a++) {
    const key = KEYS[g * 2 + a], st = phaseState(g, a), on = 'ryg'.indexOf(st), left = redLeftOf(g, a);
    if (shown[key + 'l'] !== on) { shown[key + 'l'] = on; for (let k = 0; k < 3; k++) { tmpColor.set(k === on ? LAMP_ON[k] : LAMP_OFF[k]); for (const [m, n] of lampSets[key][k]) { m.setColorAt(n, tmpColor); m.instanceColor.needsUpdate = true; } } }
    // 車用號誌：紅燈倒數
    if (g === 2) arrowMats[key].color.setHex(phaseT(g, a) < 6 ? 0x00f0a8 : 0x16342a);
    const cv = st === 'r' && !(g === 2 && phaseT(g,a) < 6) ? String(Math.ceil(left)) : '';
    if (shown[key + 'v'] !== cv) { shown[key + 'v'] = cv; drawDigits(countMats[key].map, cv, '#ff4030', true); }
    // 行人號誌：橫越這條路的行人，在車子紅燈時是綠燈（最後 5 秒閃爍），其餘時間紅燈並倒數還要等多久
    const walkTime = g === 2 ? walkLeft(1, 1, a) : Math.max(0, left - 1);
    const walk = walkTime > 0, t = phaseT(g, a);
    const num = g === 2 ? Math.ceil(walk ? walkLeft(1, 1, a) : (52 - protectedTime() + 78) % 78) : walk ? Math.ceil(left - 1) : Math.ceil(t < GREEN + YELLOW ? GREEN + YELLOW - t : CYCLE - t + GREEN + YELLOW);
    const pv = (walk ? 'g' : 'r') + num;
    if (shown[key + 'p'] !== pv) { shown[key + 'p'] = pv; drawDigits(pedNumMats[key].map, String(num), walk ? '#ffc400' : '#ff4030'); }   // 行人綠燈時的秒數是黃色（使用者）
    const man = pedManMats[key], blinkOff = walk && walkTime < 5 && (app.time * 2) % 1 < 0.5;
    { const want = walk ? MAN_GREEN[Math.floor(app.time * (walkTime < 5 ? 8 : 4)) % 4] : MAN_RED; if (man.map !== want) { man.map = want; man.needsUpdate = true; } }   // 綠燈的小人會走：四格一圈，每秒 4 格，最後 6 秒每秒 8 格（走得更快）
    if (shown[key + 'b'] !== blinkOff) { shown[key + 'b'] = blinkOff; man.color.setHex(blinkOff ? 0x202020 : 0xffffff); }
  }
}

// ───────── 路線與站牌（依關卡重建）─────────
export const ROUTE_NODES = [];   // 目前關卡的路線轉折點，內容會被 buildRoute 換掉
export const stops = [];
const stopGroups = [];
const FIG_COLORS = [0xe57373, 0x64b5f6, 0xffd54f, 0x81c784, 0xba68c8, 0xff8a65, 0x4dd0e1, 0xf06292];
const SKINS_W = [0xf1c9a5, 0xe0b48f, 0xc98f6a, 0x9d6b47], PANTS_W = [0x2b3a55, 0x3a3a3f, 0x4a4338, 0x23282f], HAIRS_W = [0x1b1612, 0x2a2018, 0x4a3524, 0x8a8a8a, 0x111111];
const figCache = new Map();
function standingFig(shirt, skin, pants, hair, detail = 2) {   // 站著的人（腳在 y = 0）：腿、軀幹、手臂與手、頭、頭髮、眼睛，全部圓角
  const key = [shirt, skin, pants, hair, detail].join();
  if (!figCache.has(key)) figCache.set(key, boxGeo([
    [0.17, 0.66, 0.17, -0.1, 0.33, 0, pants, 0.05], [0.17, 0.66, 0.17, 0.1, 0.33, 0, pants, 0.05],
    [0.44, 0.6, 0.25, 0, 0.97, 0, shirt, 0.07],
    [0.11, 0.55, 0.11, -0.28, 0.93, 0, shirt, 0.05], [0.11, 0.55, 0.11, 0.28, 0.93, 0, shirt, 0.05], [0.1, 0.1, 0.1, -0.28, 0.62, 0, skin, 0.05], [0.1, 0.1, 0.1, 0.28, 0.62, 0, skin, 0.05],
    [0.26, 0.28, 0.26, 0, 1.43, 0.01, skin, 0.13], [0.285, 0.13, 0.285, 0, 1.54, 0, hair, 0.06],
    [0.04, 0.04, 0.03, -0.06, 1.45, 0.135, 0x14100c, 0.0145], [0.04, 0.04, 0.03, 0.06, 1.45, 0.135, 0x14100c, 0.0145]], detail));
  return figCache.get(key);
}
const skin = lambert(0xf1c9a5), figMats = FIG_COLORS.map((c) => lambert(c));
const FIGS = 12;          // 每一站最多畫幾個候車的人
const SHELTER_X = -4.3;   // 候車亭中心在停靠區中心的右邊（區域 -x）多遠
// 候車亭：屋頂、柱子、長椅、站牌桿與站牌，合併成一個幾何體，所有站共用
const shelterGeo = boxGeo([
  [1.7, 0.15, 4.2, 0, 2.8, 0, 0x2a6fb5], [0.12, 2.6, 0.12, 0.7, 1.5, 1.95, 0x59636e], [0.12, 2.6, 0.12, 0.7, 1.5, -1.95, 0x59636e],
  [0.45, 0.1, 3, -0.4, 0.7, 0, 0x7a5a3a], [0.1, 3, 0.1, 0.6, 1.7, 3.2, 0x59636e], [0.12, 0.8, 0.8, 0.6, 3.0, 3.2, 0x1565c0],
].map((p) => { p[3] += SHELTER_X; return p; }));
const glassMat = lambert(0x9fc4dd, { transparent: true, opacity: 0.6 });
// 公車停靠區標線（2026-12-03 使用者）：靠人行道那邊不畫（那一段的路面邊線也藏起來，見 setBayGaps），其餘三邊白實線圍起來，前後兩條橫線接到原本的路面邊線，中間寫「公車停靠區」。
// 整塊畫在一張貼圖上、一個平面（每站只多一次繪製）。區域座標：+z 行駛方向、+x 車道那一側。停靠區中心離路緣 1.98（車道中心再往路緣 0.17，車道側的白線才不會壓到白虛線車道線，使用者），
// 車道側白線外緣離路緣 3.73（車道線在 3.83～3.97），路面邊線在 x = BAY_EDGE
const BAY_SHIFT = 0.17, BAY_X0 = -1.75, BAY_X1 = 1.75, BAY_W = BAY_X1 - BAY_X0, BAY_EDGE = -(1.75 - BAY_SHIFT);
const bayGeo0 = new THREE.PlaneGeometry(BAY_W, BAY_L, 1, 12).rotateX(-Math.PI / 2).rotateY(Math.PI).translate((BAY_X0 + BAY_X1) / 2, 0.04, 0);   // 轉 180 度：貼圖上方朝行駛方向、貼圖左邊是車道那一側
// 每一站複製一份，頂點照格子座標一個一個 warp 過去（跟路面標線一樣跟著城市彎）：整片硬的 15 公尺放上去，兩端會跟路面邊線差到 2 公尺，接不起來（使用者）
function bayGeoAt(s, grp) {
  const g = bayGeo0.clone(), pos = g.attributes.position, v = new THREE.Vector3();
  grp.updateMatrixWorld(true);
  for (let k = 0; k < pos.count; k++) {   // 以路面邊線為基準：沿線位置照格子座標 warp（兩端剛好是邊線斷開的地方），橫向在世界座標垂直往車道那側量（城市 warp 有一點斜切，直接 warp 橫向會讓前後橫線歪掉，不是直角，使用者）
    const lx = pos.getX(k), lz = pos.getZ(k), ex = s.x + s.d.x * lz - s.r.x * BAY_EDGE, ez = s.z + s.d.z * lz - s.r.z * BAY_EDGE;
    const E = warp(ex, ez), A = warp(ex + s.d.x * 0.5, ez + s.d.z * 0.5), B = warp(ex - s.d.x * 0.5, ez - s.d.z * 0.5), Lw = warp(ex - s.r.x, ez - s.r.z);
    let tx = A.x - B.x, tz = A.z - B.z; const tl = Math.hypot(tx, tz); tx /= tl; tz /= tl;
    let nx = tz, nz = -tx; const lwx = Lw.x - E.x, lwz = Lw.z - E.z; if (nx * lwx + nz * lwz < 0) { nx = -nx; nz = -nz; }
    const off = (lx - BAY_EDGE) * (nx * lwx + nz * lwz);   // 格子座標 1 公尺在世界座標的垂直距離（車道線也是這樣 warp 的，車道側的白線才不會壓到車道線）
    grp.worldToLocal(v.set(E.x + nx * off, pos.getY(k), E.z + nz * off)); pos.setXYZ(k, v.x, v.y, v.z);
  }
  return g;
}
const bayMat = basic(0xffffff, { map: canvasTex(128, Math.round(128 * BAY_L / BAY_W), (g) => {
  const W = 128, H = Math.round(128 * BAY_L / BAY_W), k = W / BAY_W, lw = 0.15 * k;
  g.fillStyle = '#e2e2e2';
  const xe = (BAY_X1 - BAY_EDGE + 0.06) * k;   // 路面邊線外緣在貼圖上的位置
  g.fillRect(0, 0, lw, H); g.fillRect(0, 0, xe, lw); g.fillRect(0, H - lw, xe, lw);   // 車道側的長邊、前後兩條橫線（右邊靠人行道不畫，橫線畫到路面邊線為止）
  g.font = 'bold 96px "Microsoft JhengHei", "PingFang TC", "Noto Sans TC", sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  const chars = [...'公車停靠區'], step = (H - 4 * lw) / chars.length;   // 路面文字由遠到近排：第一個字在最遠（貼圖最上面），駕駛由上往下讀（2026-12-03 使用者：原本的字序不對），字本身拉長
  chars.forEach((c, i) => { g.save(); g.translate((lw + xe - 0.12 * k) / 2, 2 * lw + step * (i + 0.5)); g.scale(0.6, step / 104); g.fillText(c, 0, 4); g.restore(); });
}), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });

function textSprite(text) {
  const tex = canvasTex(512, 128, (g) => {
    g.fillStyle = 'rgba(16,40,90,.92)';
    roundRect(g, 4, 4, 504, 120, 28); g.fill();
    g.fillStyle = '#fff'; g.font = 'bold 64px "Microsoft JhengHei", "PingFang TC", "Noto Sans TC", sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(text, 256, 68, 480);
  });
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthWrite: false }));
  s.scale.set(7, 1.75, 1);
  return s;
}

// 依離公車的距離換候車人的細節（traffic.js 每 0.2 秒呼叫）
const FIG_LOD_D = 40;
export function lodStops(x, z) {
  for (const s of stops) {
    if (!s.figLod) continue;
    const d = Math.hypot(s.x - x, s.z - z), near = s.figMesh.geometry === s.figLod[0][0], want = s.figLod[d < (near ? FIG_LOD_D + 5 : FIG_LOD_D) ? 0 : 1];
    if (s.figMesh.geometry !== want[0]) { s.figMesh.geometry = want[0]; s.figCum = want[1]; updateFigs(s); }
  }
}
export const updateFigs = (s) => s.figMesh.geometry.setDrawRange(0, s.figCum[Math.max(0, Math.min(s.waiting, s.figCum.length - 1))]);   // 2026-12-02 渲染優化：一站的候車人併成一個網格，照人數只畫前面幾個人的頂點

// level: js/levels.js 的一筆關卡設定
export function buildRoute(level) {
  for (const g of stopGroups) {
    scene.remove(g);
    g.userData.label.material.map.dispose();
    g.userData.label.material.dispose();
    g.userData.zoneMat.dispose();
    g.userData.bayGeo.dispose();
    for (const fg of g.userData.figGeos ?? []) fg.dispose();   // 候車人的合併網格每站都是新的，換關卡要釋放（以前漏掉，每次換關卡顯示卡記憶體就多一些）
  }
  stopGroups.length = 0; stops.length = 0; ROUTE_NODES.length = 0;
  ROUTE_NODES.push(...level.nodes);
  level.stops.forEach(([leg, block], idx) => {   // [路段, 第幾個街廓]
    const a = ROUTE_NODES[leg], b = ROUTE_NODES[(leg + 1) % ROUTE_NODES.length];
    const d = { x: Math.sign(b[0] - a[0]), z: Math.sign(b[1] - a[1]) }, r = rightOf(d);
    const road = ownRoad(d, a[0], a[1]);   // 停靠位置：外側車道中心再往路緣 0.17，車身右側離路緣約 0.7 公尺
    const lane = cityLane(a[0] + d.x * block, a[1] + d.z * block, d, road.n - 1);
    const position = lane.sample(stopAlong(a[0] + d.x * block, a[1] + d.z * block, d), BAY_SHIFT);
    const s = {
      idx, leg, name: level.names[idx], d, r, heading: Math.atan2(d.x, d.z),
      laneId: lane.id, x: position.gx, z: position.gz,   // 停靠區中心（格子座標）
      crowd: level.crowd, max: Math.round(12 * level.crowd),   // 這一站最多有幾個人在等
      waiting: Math.floor(rand(3, 10) * level.crowd), regen: rand(5, 11) / level.crowd, figs: [],
    };
    const grp = new THREE.Group(), w = warp(s.x, s.z);
    grp.position.set(w.x, 0, w.z);
    grp.rotation.y = warpH(s.x, s.z, s.heading);   // 區域 +z = 行駛方向，區域 +x = 左邊（車道那一側），候車亭在 -x
    grp.add(new THREE.Mesh(shelterGeo, vcMat));
    box(grp, glassMat, 0.08, 2.1, 4, SHELTER_X - 0.75, 1.6, 0);
    const label = textSprite(`${idx + 1}. ${s.name}`);
    label.position.set(SHELTER_X, 4.4, 0);
    grp.add(label);
    const bayGeo = bayGeoAt(s, grp); grp.add(new THREE.Mesh(bayGeo, bayMat));
    s.zoneMat = basic(0xffd54a, { transparent: true, opacity: 0.25, depthWrite: false });   // 黃色的停靠區色塊拿掉了（2026-12-03 使用者：不要黃色），材質留著給 service.js 設透明度用，不畫
    grp.userData = { label, zoneMat: s.zoneMat, bayGeo };
    { const parts = [], cum = [0], partsLo = [], cumLo = [0];   // 候車的人排成兩排；人數超過 FIGS 時只畫出 FIGS 個。2026-12-02 渲染優化：每站所有人併成一個網格（原本一人一個），人數用 drawRange 控制
      for (let k = 0; k < FIGS; k++) {
        const look = [pick(FIG_COLORS), pick(SKINS_W), pick(PANTS_W), pick(HAIRS_W)], g = standingFig(...look), gl = standingFig(...look, 0);   // 站著等車的人：有頭髮、眼睛、手、腳（使用者）
        const mx = new THREE.Matrix4().compose(new THREE.Vector3(SHELTER_X + (k % 2 ? -0.35 : 0.3) + rand(-0.1, 0.1), 0.2, -1.7 + Math.floor(k / 2) * 0.62), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, Math.PI / 2 + rand(-0.25, 0.25), 0)), new THREE.Vector3(1, 1, 1));   /* 臉朝區域 +x（車道那一側）：等車的人看著馬路上來的車（使用者：眼睛要朝向外面道路） */
        parts.push([g, mx]); cum.push(cum[k] + (g.index ? g.index.count : g.attributes.position.count));
        partsLo.push([gl, mx]); cumLo.push(cumLo[k] + gl.attributes.position.count);
      }
      // 2026-12-04 效能：一個人圓角版約 3300 個三角形，離公車 FIG_LOD_D 以外換成直角方塊版（約 130 個）
      s.figLod = [[mergeParts(parts), cum], [mergeParts(partsLo), cumLo]];
      s.figMesh = new THREE.Mesh(s.figLod[0][0], vcMat); s.figCum = cum; grp.add(s.figMesh);
      grp.userData.figGeos = s.figLod.map((l) => l[0]); }
    scene.add(grp);
    stopGroups.push(grp);
    stops.push(s);
    updateFigs(s);
  });
  setBayGaps(level.stops.map(([leg, block]) => { const a = ROUTE_NODES[leg], b = ROUTE_NODES[(leg + 1) % ROUTE_NODES.length], dx = Math.sign(b[0] - a[0]), dz = Math.sign(b[1] - a[1]); return `${a[0] + dx * block},${a[1] + dz * block},${dx},${dz}`; }));
}
// 有公車站的路段：路面邊線在停靠區那 15 公尺藏起來（縮成 0），換關卡時先全部還原
function setBayGaps(keys) {
  if (!whiteMesh) return;
  for (const [k, m] of bayHidden) whiteMesh.setMatrixAt(k, m);
  bayHidden.length = 0;
  for (const key of keys) { const r = bayEdge.get(key); if (!r) continue; for (let k = r[0]; k < r[1]; k++) { const m = new THREE.Matrix4(); whiteMesh.getMatrixAt(k, m); bayHidden.push([k, m]); whiteMesh.setMatrixAt(k, ZERO); } }
  whiteMesh.instanceMatrix.needsUpdate = true;
}

// 下一站的指示光柱
export const beam = new THREE.Mesh(
  new THREE.CylinderGeometry(1.3, 1.3, 50, 16, 1, true),
  basic(0x4dff9a, { transparent: true, opacity: 0.22, depthWrite: false, side: THREE.DoubleSide }),
);
scene.add(beam);