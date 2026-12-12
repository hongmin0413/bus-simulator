// 場景、城市（道路、標線、街廓，路網在 roadnet.js）、紅綠燈與行人號誌、路線與站牌
import * as THREE from '../lib/three.module.min.js';   // three 0.160.0 壓縮版（2026-12-04 換掉 1.2 MB 的未壓縮版，約 0.67 MB），直接放在版本庫裡，GitHub Pages 才載得到
import { WORLD, curbBack, XWALK, STOP_LINE, EDGE, BAY_L, TYPES, warp, warpH, rand, pick, rightOf, $, DEPOT } from './config.js';
import { NODES, EDGES, HALVES, BLOCKS, OUTLINE, ISLANDS, RB, EXT_LANE, blockAt, inPoly, offRoad, curbLat, signalKey, routeHalves, signalFace, protectedLeft, phaseState, arrowOn, redLeftOf, walkLeftOf, walkWaitOf } from './roadnet.js';
import { app } from './state.js';
import { buildMarkings, stopLayout, CURB_COLOR, MARK_LAYER, markOffset, bayLat, bayShift, depotShift } from './markings.js';
import { LEVELS } from './levels.js';
import { CullGroup } from './cull.js';

export { THREE };

// 手機很容易發燙，所以解析度不開太高（上限在 main.js 設定）
export const renderer = new THREE.WebGLRenderer({ canvas: $('c'), antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
export const scene = new THREE.Scene();
// #22：不動的物件只算一次世界矩陣（見 freezeStatic）。網址加 ?nofreeze 恢復每格都算（A/B 用）
export const FREEZE = !(typeof location !== 'undefined' && new URLSearchParams(location.search).has('nofreeze'));
// 場景根節點不會動。保持自動更新的話，每次 updateMatrixWorld 都會把自己標成要更新，強制走訪所有子樹，freezeStatic 的跳過就沒效
if (FREEZE) scene.matrixAutoUpdate = false;
scene.background = new THREE.Color(0xbcd8ee);
scene.fog = new THREE.Fog(0xbcd8ee, 160, 520);
export const camera = new THREE.PerspectiveCamera(66, 1, 0.3, 520);   // 看到 520 公尺就好：霧在 520 公尺完全蓋住，再遠畫了也看不到（2026-12-04 效能，原本 700）
scene.add(new THREE.HemisphereLight(0xffffff, 0x556070, 1.5));
const sun = new THREE.DirectionalLight(0xfff2dd, 1.6);
sun.position.set(120, 200, 60);
scene.add(sun);

// 效能診斷（?performance=detail）分類用：把上次標記之後加進場景的物件標上類別，只是 userData 標籤，不影響繪製
let tagFrom = scene.children.length;
function tagNew(cat) { for (let i = tagFrom; i < scene.children.length; i++) scene.children[i].userData.perfCat ??= cat; tagFrom = scene.children.length; }

export const UNIT = new THREE.BoxGeometry(1, 1, 1);
// 樹幹：直徑 1、高 1 的八角圓柱（跟 UNIT 一樣用 sx、sy、sz 縮放；2026-12-08 使用者：樹根是長方體，要圓柱）。8 邊、不封底，每棵 16 個三角形（方塊 12 個）
const TRUNK = new THREE.CylinderGeometry(0.5, 0.5, 1, 8, 1, true);
const FLAT = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);   // 平貼地面的單位方塊（標線用）
const dummy = new THREE.Object3D(), tmpColor = new THREE.Color();
// items：{ x, y, z, sx, sy, sz, ry, c }，都是世界座標
// 2026-12-04 效能：依位置切成 CHUNK 公尺見方的幾塊，每塊一個 InstancedMesh、各自用包圍球裁切，鏡頭（特別是只看 150 公尺的後照鏡）看不到的區塊就不畫。
// 回傳網格陣列；single = true 時不切塊、回傳單一網格（要用索引改某個 instance 的，例如白色標線）
// 2026-12-07 效能：手機瓶頸在 CPU 提交繪製指令，分塊越小同一種物件拆成越多次繪製。第 4 關每格繪製（主畫面／鏡子）：200 m 282／138、300 m 212／156、400 m 192／141（手機兩項各降 2～3 ms）、600 m 186／110、800 m 153／108。
// 改成 600 m（使用者選）；分塊越大顯示卡要處理越多看不到的實例，手機 FPS 掉或發熱就退回 400 m
const CHUNK = 600;
// 城市 600 m 見方，邊界道路、海邊的東西會超出 0～600 一點點（世界座標變形約 3 m、外側路面與人行道）：以前照格線切，邊緣一條帶狀物件自成一塊，
// 同一種物件主畫面多畫一次（#11 新路網主畫面每格多約 17 次）。離城市 60 m 內都歸到城市那一塊
const CITY_PAD = 60, chunkCell = (v) => v >= -CITY_PAD && v < CHUNK + CITY_PAD ? 0 : Math.floor(v / CHUNK);
export function instanced(geo, mat, items, single = false) {
  if (single) return instancedOne(geo, mat, items);
  return groupByChunk(items).map((g) => { const m = instancedOne(geo, mat, g); m.frustumCulled = true; m.computeBoundingSphere(); return m; });
}
// 依位置分塊；回傳的順序與每塊裡的順序跟 instanced() 建出來的網格一致（要改某顆 instance 時用它對照索引）
function groupByChunk(items) {
  const groups = new Map();
  for (const it of items) { const k = chunkCell(it.x) + ',' + chunkCell(it.z); let g = groups.get(k); if (!g) groups.set(k, g = []); g.push(it); }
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
    for (let i = 0; i < P.length; i++) {
      if (it.openEdges && i >= it.openEdges[0] && i < it.openEdges[1]) continue;
      const p = P[i], q = P[(i + 1) % P.length], mz = (p[0] + q[0]) / 2 - cz, my = (p[1] + q[1]) / 2 - cy; const A = [lo, p[1], p[0]], B = [hi, p[1], p[0]], C = [hi, q[1], q[0]], D = [lo, q[1], q[0]]; oriented(A, B, C, [0, my, mz], c); oriented(A, C, D, [0, my, mz], c); }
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
// 路網在 js/roadnet.js（道路平面座標）；這裡把它畫出來，每個點經過 warp 轉成世界座標
// 固定的柱子（路口的號誌桿、公園的樹；道路平面座標，半徑 r 公尺）：車輛移動時當障礙物避開（traffic.js），玩家開過去會撞到（bus.js）
export const OBSTACLES = [];
// 樓（世界座標的中心與朝向、半寬 hw、半長 hl）：公車開上人行道時，依和畫面相同的輪廓擋住（bus.js）。
export const BUILDINGS = [];
// 道路平面上的一條線段（a → b），切成小段後各自擺到世界座標
function seg(list, ax, az, bx, bz, wid, y = 0.001) {
  const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / 8));
  for (let k = 0; k < n; k++) {
    const p = warp(ax + (bx - ax) * k / n, az + (bz - az) * k / n), q = warp(ax + (bx - ax) * (k + 1) / n, az + (bz - az) * (k + 1) / n);
    list.push({ x: (p.x + q.x) / 2, y, z: (p.z + q.z) / 2, sx: wid, sz: Math.hypot(q.x - p.x, q.z - p.z), ry: Math.atan2(q.x - p.x, q.z - p.z) });
  }
}
// 把幾個擠出來的多邊形合併成一個幾何體
// 分隔島用：每塊幾何配一個顏色（null 表示幾何自己有頂點顏色），併成一個有頂點顏色的網格
const MEDIAN_CHUNK = 180, MEDIAN_CONCRETE = new THREE.Color(0xbdbab2), MEDIAN_BED = new THREE.Color(0x5d6b45);
// 分隔島鼻端（照片：高雄的分隔島，2026-12-07 使用者給的）：鼻端約 8 公尺的緣石漆黃底、黑色斜紋，立面（高 0～0.2）加頂面靠邊 0.25 公尺一圈；
// 島身其他地方是水泥色。only(x, z) 回傳 true 的地方才漆
const NOSE_STRIPE = { P: 0.5, W: 0.2, SLANT: 0.2 }, CURB_YELLOW = new THREE.Color(0xdcb02a), CURB_BLACK = new THREE.Color(0x26262a);
function curbPaint(poly, only) {
  const pos = [], col = [], H = 0.2, TOP = 0.25, OUT = 0.012, UP = 0.006;
  let area = 0; for (let i = 0; i < poly.length; i++) { const p = poly[i], q = poly[(i + 1) % poly.length]; area += p[0] * q[1] - q[0] * p[1]; }
  const sg = area > 0 ? 1 : -1;
  const quad = (p, q, r, s, c) => { for (const v of sg > 0 ? [p, s, r, p, r, q] : [p, q, r, p, r, s]) { pos.push(v.x, v.y, v.z); col.push(c.r, c.g, c.b); } };   // 逆時針的多邊形要反過來，正面才朝外、朝上
  let u = 0;   // 沿外圈的累計長度：斜紋跨過折點也連得起來
  for (let i = 0; i < poly.length; i++) {
    const [px, pz] = poly[i], [qx, qz] = poly[(i + 1) % poly.length], L = Math.hypot(qx - px, qz - pz);
    if (L < 1e-6) continue;
    const dx = (qx - px) / L, dz = (qz - pz) / L, nx = dz * sg, nz = -dx * sg;   // 往島外的法向
    const at = (t, out, y) => { const w = warp(px + dx * t + nx * out, pz + dz * t + nz * out); return { x: w.x, y, z: w.z }; };
    for (let t0 = 0; t0 < L - 1e-6; t0 += 1) {   // 每 1 公尺一段判斷要不要漆
      const t1 = Math.min(L, t0 + 1);
      if (!only(px + dx * (t0 + t1) / 2, pz + dz * (t0 + t1) / 2)) continue;
      quad(at(t0, OUT, 0), at(t1, OUT, 0), at(t1, OUT, H + UP), at(t0, OUT, H + UP), CURB_YELLOW);   // 立面黃底
      quad(at(t0, OUT, H + UP), at(t1, OUT, H + UP), at(t1, -TOP, H + UP), at(t0, -TOP, H + UP), CURB_YELLOW);   // 頂面靠邊
      // 黑色斜紋：底邊在 [kP, kP+W]，頂邊往前 SLANT，裁到這一段裡面；黑紋貼在黃底外面一點點
      const { P, W, SLANT } = NOSE_STRIPE, g0 = u + t0, g1 = u + t1;
      for (let k = Math.floor((g0 - SLANT - W) / P); k * P <= g1; k++) {
        const b0 = Math.max(g0, k * P), b1 = Math.min(g1, k * P + W), c0 = Math.max(g0, k * P + SLANT), c1 = Math.min(g1, k * P + W + SLANT);
        if (b1 - b0 < 0.01 && c1 - c0 < 0.01) continue;
        const B0 = Math.min(b0, b1), C0 = Math.min(c0, c1);
        quad(at(B0 - u, OUT + 0.004, 0), at(Math.max(b0, b1) - u, OUT + 0.004, 0), at(Math.max(c0, c1) - u, OUT + 0.004, H + UP), at(C0 - u, OUT + 0.004, H + UP), CURB_BLACK);
      }
    }
    u += L;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.computeVertexNormals();
  return g;
}
// 鼻端的反光標誌（照片）：黃黑相間的細桿，上面一面黑底、九個黃色反光點的菱形牌，面向路口。用頂點顏色併進分隔島網格，不多一次繪製
function noseMarker(x, z, fx, fz) {
  const pos = [], col = [], R = 0.04, TOP = 2.1, S = 0.33;
  const tri = (a, b, c, k) => { for (const v of [a, b, c]) { pos.push(v[0], v[1], v[2]); col.push(k.r, k.g, k.b); } };
  const q = (a, b, c, d, k) => { tri(a, b, c, k); tri(a, c, d, k); };
  const W = warp(x, z), F = warp(x + fx, z + fz), ux = F.x - W.x, uz = F.z - W.z, ul = Math.hypot(ux, uz), f = [ux / ul, uz / ul], r = [f[1], -f[0]];   // r 取這個方向，四邊形照下面的順序正面才朝外、牌面朝 f
  // 桿子：圓柱（10 面）、每 0.3 公尺換色，一直伸到牌子中心後面、頂端加蓋，牌子像鎖在桿子上（2026-12-09 使用者：原本四面方柱、頂端沒蓋又停在牌子下緣，從上面看是空的）
  const cy = TOP + S * 0.9, N = 10, P = (k, yy) => { const t = k / N * Math.PI * 2, c = Math.cos(t) * R, sn = Math.sin(t) * R; return [W.x + f[0] * c + r[0] * sn, yy, W.z + f[1] * c + r[1] * sn]; };
  for (let y = 0.2, k = 0; y < cy - 1e-6; y += 0.3, k++) {
    const y1 = Math.min(cy, y + 0.3), c = k % 2 ? CURB_BLACK : CURB_YELLOW;
    for (let i = 0; i < N; i++) q(P(i, y), P(i + 1, y), P(i + 1, y1), P(i, y1), c);
  }
  { const k = Math.floor((cy - 0.2 - 1e-6) / 0.3), c = k % 2 ? CURB_BLACK : CURB_YELLOW;   // 頂蓋跟最上面那段同色
    for (let i = 0; i < N; i++) tri([W.x, cy, W.z], P(i, cy), P(i + 1, cy), c); }
  const at = (a, b, off) => [W.x + r[0] * a + f[0] * off, cy + b, W.z + r[1] * a + f[1] * off];
  q(at(0, -S, R + 0.01), at(S, 0, R + 0.01), at(0, S, R + 0.01), at(-S, 0, R + 0.01), CURB_BLACK);   // 正面
  q(at(0, -S, R + 0.005), at(-S, 0, R + 0.005), at(0, S, R + 0.005), at(S, 0, R + 0.005), new THREE.Color(0x8a8a86));   // 背面（金屬灰）
  for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {   // 九個黃點排成菱形（方格轉 45 度）
    const a = (i - j) * S * 0.33, b = (i + j) * S * 0.33, d = 0.055;
    q(at(a, b - d, R + 0.02), at(a + d, b, R + 0.02), at(a, b + d, R + 0.02), at(a - d, b, R + 0.02), CURB_YELLOW);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.computeVertexNormals();
  return g;
}
function mergeColored(parts) {
  const geos = parts.map(([g]) => (g.index ? g.toNonIndexed() : g));
  let n = 0; for (const g of geos) n += g.attributes.position.count;
  const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), col = new Float32Array(n * 3);
  let o = 0;
  geos.forEach((g, k) => {
    const c = parts[k][1], m = g.attributes.position.count;   // c = null：幾何自己帶頂點顏色
    pos.set(g.attributes.position.array, o * 3); nor.set(g.attributes.normal.array, o * 3);
    if (!c) col.set(g.attributes.color.array, o * 3);
    else for (let i = 0; i < m; i++) { col[(o + i) * 3] = c.r; col[(o + i) * 3 + 1] = c.g; col[(o + i) * 3 + 2] = c.b; }
    o += m; g.dispose();
  });
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  out.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return out;
}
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
// 道路平面的多邊形 → 世界座標點列：長邊先切成 7 公尺小段再 warp（城市的起伏才跟著彎）。標了 world 的點已經是世界座標（總站缺口）
function warpPoly(pts, step = 7) {
  const out = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length];
    if (p.world) { out.push(new THREE.Vector2(p[0], p[1])); continue; }
    const n = q.world ? 1 : Math.max(1, Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1]) / step));
    for (let k = 0; k < n; k++) { const w = warp(p[0] + (q[0] - p[0]) * k / n, p[1] + (q[1] - p[1]) * k / n); out.push(new THREE.Vector2(w.x, w.z)); }
  }
  return out;
}
// 把外框擠成 20 公分高的平台（人行道、草地、分隔島），頂面在 y = 0.2
// 城市外圍的圍牆（2026-12-08 使用者：畫圍牆才知道開到哪裡會停）：公車車身超出外圈路緣 3.5 m 就擋住（bus.js curbPen），
// 牆的內面就放在離路緣 3.6 m（城市外框四角斜接成尖角、海岸上的緩彎沿路緣），厚 0.3、高 1.8，整圈一個網格（一次繪製）
function cityWallGeo() {
  const R0 = 3.6, R1 = 3.9, H = 2.0, pts = OUTLINE.pts, n = pts.length, pos = [];
  const nrm = (i) => {   // 第 i 段（pts[i] → pts[i+1]）往城市外的法向量
    const p = pts[i], q = pts[(i + 1) % n], dx = q[0] - p[0], dz = q[1] - p[1], L = Math.hypot(dx, dz) || 1;
    let nx = dz / L, nz = -dx / L;
    if (inPoly((p[0] + q[0]) / 2 + nx * 0.5, (p[1] + q[1]) / 2 + nz * 0.5, pts)) { nx = -nx; nz = -nz; }
    return [nx, nz];
  };
  const N = pts.map((_, i) => nrm(i));
  const ring = (R) => {   // 離路緣 R 的一圈（每個頂點：上一段法向量 → 下一段法向量）
    const out = [];
    for (let i = 0; i < n; i++) {
      const p = pts[i], a = N[(i - 1 + n) % n], b = N[i], prev = pts[(i - 1 + n) % n];
      const outward = b[0] * (p[0] - prev[0]) + b[1] * (p[1] - prev[1]) > 0;   // 下一段的法向量往前倒：兩條偏移線分開（往外凸的角），中間畫圓弧
      const ang = Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1]);
      const corner = Math.abs(ang) >= Math.PI / 3;   // 四個外框角，沿兩邊的牆線延長到交點
      if (corner || Math.abs(ang) < 0.02 || !outward) {   // 斜接，太尖時限制長度
        const mx = a[0] + b[0], mz = a[1] + b[1], d = Math.max(0.5, 1 + a[0] * b[0] + a[1] * b[1]);
        out.push([p[0] + mx / d * R, p[1] + mz / d * R, i]);
      } else {
        const k = Math.max(1, Math.ceil(Math.abs(ang) / 0.25)), a0 = Math.atan2(a[1], a[0]);
        for (let j = 0; j <= k; j++) { const t = a0 + ang * j / k; out.push([p[0] + Math.cos(t) * R, p[1] + Math.sin(t) * R, i]); }
      }
    }
    return out;
  };
  const A = ring(R0), B = ring(R1), w = {}, v = (P, y) => { warp(P[0], P[1], w); return [w.x, y, w.z]; };
  const quad = (p, q, r, s) => pos.push(...p, ...q, ...r, ...p, ...r, ...s);
  for (let i = 0; i < A.length; i++) {
    const j = (i + 1) % A.length, m = Math.max(1, Math.ceil(Math.hypot(A[j][0] - A[i][0], A[j][1] - A[i][1]) / 6));   // 長的段切成 6 m 小段才跟著扭曲彎
    for (let k = 0; k < m; k++) {
      const f0 = k / m, f1 = (k + 1) / m, L = (P, Q, f) => [P[0] + (Q[0] - P[0]) * f, P[1] + (Q[1] - P[1]) * f];
      const a0 = L(A[i], A[j], f0), a1 = L(A[i], A[j], f1), b0 = L(B[i], B[j], f0), b1 = L(B[i], B[j], f1);
      quad(v(a0, 0), v(a0, H), v(a1, H), v(a1, 0));   // 內面（朝城市）
      quad(v(b1, 0), v(b1, H), v(b0, H), v(b0, 0));   // 外面（牆腳到地面：海邊牆外就是水面，不能露縫）
      quad(v(a0, H), v(b0, H), v(b1, H), v(a1, H));   // 牆頂
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  const west = N.findIndex(([, nz]) => nz > 0.5), east = N.findLastIndex(([, nz]) => nz > 0.5) + 1;
  const shore = B.slice(B.findIndex((p) => p[2] === west), B.findLastIndex((p) => p[2] === east) + 1);
  return { geometry: g, outer: B, shore };
}
function slab(shape) {
  const g = new THREE.ExtrudeGeometry(shape, { depth: 0.2, bevelEnabled: false, curveSegments: 1 });
  g.rotateX(Math.PI / 2);
  g.translate(0, 0.2, 0);
  return g;
}
// 總站所在街廓：沿北環大道的路緣挖一個缺口。前牆前面留人行道（到牆面 walkZ），只在出入口（含兩側斜坡）挖到馬路邊，那裡由 depotDriveway 補上；
// 馬路邊的兩點照 warp（前面那段路緣要跟著路彎），其他照總站自己的長方形座標（跟牆、斜坡同一套；兩套在馬路邊只差 4 cm）
function depotNotch(pts) {
  const { xc, hw, z0, D, walkZ } = DEPOT, xa = xc - hw, xb = xc + hw, g = DEPOT.gateHalf + DEPOT.ramp;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length];
    if (Math.abs(p[1] - z0) < 0.05 && Math.abs(q[1] - z0) < 0.05 && p[0] < xa && q[0] > xb) {
      const notch = [[xc - g, z0], [xc - g, walkZ], [xa, walkZ], [xa, z0 + D], [xb, z0 + D], [xb, walkZ], [xc + g, walkZ], [xc + g, z0]].map(([x, z], k) => { if (k === 0 || k === 7) return [x, z]; const w = DEPOT.w(x, z), a = [w[0], w[1]]; a.world = true; return a; });
      return [...pts.slice(0, i + 1), ...notch, ...pts.slice(i + 1)];
    }
  }
  throw Error('總站缺口找不到北環大道的路緣');
}
// 總站出入口：中間跟停車場同高（就是底下的柏油面，不另外做），兩側斜坡 ramp 公尺內從 0 升到人行道的 20 cm，淺水泥色（比人行道地磚淺，2026-12-09），併進分隔島那批頂點色網格（不多一次繪製）。
// 馬路邊的點照 warp、靠停車場的點照 DEPOT.w，跟 depotNotch 的缺口頂點同一套，接縫才不會露出縫
function depotDriveway() {
  const { xc, z0, walkZ, gateHalf: gx, ramp } = DEPOT;
  const P = (x, y, z) => { if (z === z0) { const w = warp(xc + x, z0); return [w.x, y, w.z]; } const w = DEPOT.w(xc + x, z); return [w[0], y, w[1]]; }, pos = [];
  const quad = (a, b, c, d) => pos.push(...a, ...b, ...c, ...a, ...c, ...d);
  for (const [x0, x1, h0, h1] of [[-gx - ramp, -gx, 0.2, 0], [gx, gx + ramp, 0, 0.2]]) {
    quad(P(x0, h0, z0), P(x0, h0, walkZ), P(x1, h1, walkZ), P(x1, h1, z0));   // 頂面
    quad(P(x0, 0, z0), P(x0, h0, z0), P(x1, h1, z0), P(x1, 0, z0));            // 靠馬路的緣石面
    quad(P(x1, 0, walkZ), P(x1, h1, walkZ), P(x0, h0, walkZ), P(x0, 0, walkZ));   // 靠停車場那面
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return g;
}
// 斜坡面上的點：在馬路邊（warp）與停車場側（DEPOT.w）兩點之間沿 z 內插，跟斜坡那個四邊形的面一致，貼上去的溝紋、接縫才不會歪
function rampP(x, y, z) {
  const { xc, z0, walkZ } = DEPOT, t = (z - z0) / (walkZ - z0), A = warp(xc + x, z0), B = DEPOT.w(xc + x, walkZ);
  return [A.x + (B[0] - A.x) * t, y, A.z + (B[1] - A.z) * t];
}
// 總站出入口兩側斜坡的防滑溝紋（2026-12-09 使用者）：橫過行人走的方向（沿 z、從馬路邊到停車場），每 0.2 m 一條，寬 3 cm。
// 真實的是水泥面刻溝、只比水泥暗一點：顏色比斜坡暗一階、只高 4 mm（幾乎貼平，避免遠處深度閃爍）；
// 跟斜坡同一套座標，併進分隔島那批頂點色網格（不多一次繪製）
function depotRampStrips() {
  const { xc, z0, walkZ, gateHalf: gx, ramp } = DEPOT, za = z0 + 0.12, zb = walkZ - 0.12, a = 0.015, up = 0.004;
  const P = rampP, pos = [];
  const quad = (p, q, r, t) => pos.push(...p, ...q, ...r, ...p, ...r, ...t);
  for (const [x0, h0, h1] of [[-gx - ramp, 0.2, 0], [gx, 0, 0.2]]) {
    const hAt = (x) => h0 + (h1 - h0) * (x - x0) / ramp;
    for (let d = 0.15; d < ramp - 0.1; d += 0.2) {
      const xa = x0 + d - a, xb = x0 + d + a, ta = hAt(xa) + up, tb = hAt(xb) + up, sa = hAt(xa) - 0.002, sb = hAt(xb) - 0.002;
      quad(P(xa, ta, za), P(xa, ta, zb), P(xb, tb, zb), P(xb, tb, za));   // 頂面
      quad(P(xa, sa, zb), P(xa, ta, zb), P(xa, ta, za), P(xa, sa, za));   // 朝 -x 的側面
      quad(P(xb, sb, za), P(xb, tb, za), P(xb, tb, zb), P(xb, sb, zb));   // 朝 +x 的側面
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return g;
}
// 斜坡頂端跟人行道地磚交接的施工縫（2026-12-09 使用者）：寬 7 cm 的深色條，貼在 20 cm 高的交界上（高 4 mm；2 → 4 → 7 cm，使用者要粗一點），從馬路邊到停車場。
// 頂點用 rampP（跟斜坡同一個面）；以前馬路邊也用 DEPOT.w，跟斜坡差 4 cm，看起來歪一點（使用者）
function depotRampSeams() {
  const { z0, walkZ, gateHalf: gx, ramp } = DEPOT, y = 0.204, a = 0.035, za = z0, zb = walkZ;
  const P = (x, z) => rampP(x, y, z), pos = [];
  for (const x of [-gx - ramp, gx + ramp]) { const p = P(x - a, za), q = P(x - a, zb), r = P(x + a, zb), t = P(x + a, za); pos.push(...p, ...q, ...r, ...p, ...r, ...t); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return g;
}
// 兩個有朝向的長方形（中心 cx, cz、長軸方向 ux, uz、半長 hl、半寬 hw）有沒有重疊（分離軸），margin 是至少要留的間隔
function rectsOverlap(a, b, margin) {
  const axes = [[a.ux, a.uz], [-a.uz, a.ux], [b.ux, b.uz], [-b.uz, b.ux]], dx = b.cx - a.cx, dz = b.cz - a.cz;
  for (const [x, z] of axes) {
    const ra = a.hl * Math.abs(a.ux * x + a.uz * z) + a.hw * Math.abs(-a.uz * x + a.ux * z);
    const rb = b.hl * Math.abs(b.ux * x + b.uz * z) + b.hw * Math.abs(-b.uz * x + b.ux * z);
    if (Math.abs(dx * x + dz * z) > ra + rb + margin) return false;
  }
  return true;
}
const rectCorners = (r) => [[1, 1], [1, -1], [-1, 1], [-1, -1]].map(([a, b]) => [r.cx + r.ux * r.hl * a - r.uz * r.hw * b, r.cz + r.uz * r.hl * a + r.ux * r.hw * b]);
// 各關公車站的位置（markings.js）：標線要在站前後畫紅線，所以在畫標線前先算好；setRouteLines 照這個擺站牌與停靠區
const STOP_LAYOUT = stopLayout(LEVELS);
const groundSurfaces = [];
function addGround(mesh) {
  scene.add(mesh);
  mesh.updateMatrixWorld(true);
  groundSurfaces.push(mesh);
}
{
  const perimeter = cityWallGeo();
  const road = warpPoly(OUTLINE.pts);
  const flat = (pts, color, y) => {
    const surface = new THREE.Mesh(new THREE.ShapeGeometry(new THREE.Shape(pts)).rotateX(Math.PI / 2), lambert(color, { side: THREE.DoubleSide }));
    surface.position.y = y;
    addGround(surface);
  };
  flat(road, 0x3b3e44, 0);
  // 外側人行道由柏油外緣鋪到圍牆底下，與城內的人行道等高。
  const sidewalk = new THREE.Shape(warpPoly(perimeter.outer, 6));
  sidewalk.holes.push(new THREE.Path(road));
  addGround(new THREE.Mesh(slab(sidewalk), lambert(0xa3a39c)));
  const limit = WORLD + 700;
  flat([[-700, -700], [limit, -700], [limit, limit], [-700, limit]].map(([x, z]) => new THREE.Vector2(x, z)), 0x8a857a, -0.08);
  // 水面與南側圍牆共用岸線，向東、西、南延展到鏡頭遠裁切面以外。
  const shore = perimeter.shore.map(([x, z]) => [x, z]);
  flat(warpPoly([[-700, shore[0][1]], ...shore, [limit, shore.at(-1)[1]], [limit, limit], [-700, limit]], 6), 0x4f86a8, -0.03);
  scene.add(new THREE.Mesh(perimeter.geometry, lambert(0x9c988f, { side: THREE.DoubleSide })));   // 雙面：牆面朝向不用管繞行方向
  tagNew('地面');

  const tex = canvasTex(128, 256, (g) => {
    g.fillStyle = '#e9e6df'; g.fillRect(0, 0, 128, 256);
    for (let r = 0; r < 12; r++) for (let c = 0; c < 6; c++) {
      g.fillStyle = Math.random() < 0.2 ? '#ffe9a8' : '#42586e';
      g.fillRect(6 + c * 20.5, 8 + r * 20.5, 13, 13);
    }
  });
  const wall = lambert(0xffffff, { map: tex }), roof = lambert(0x8a8f96);
  const palette = [0xf2e3c9, 0xd9e4ec, 0xe8c9b0, 0xcfd8c0, 0xe6e6e6, 0xc9cfe0, 0xf0d6d6, 0xb9c7d1];

  const paved = [], parks = [], buildings = [], trunks = [], crowns = [], roundCrowns = [];
  const tree = (x, z, s = rand(0.8, 1.4)) => {
    const w = warp(x, z);
    OBSTACLES.push({ x, z, r: 0.25, tree: true, name: '撞到樹' });   // 樹幹也是障礙物（公車開上公園會撞到）；name：撞到時的訊息（2026-12-08 使用者：撞到樹、紅綠燈不該都寫撞到柱子）
    trunks.push({ x: w.x, y: 0.2 + s, z: w.z, sx: 0.5, sy: 2 * s, sz: 0.5 });
    crowns.push({ x: w.x, y: 0.2 + 4.4 * s, z: w.z, sx: s, sy: s, sz: s });
  };
  // 分隔島的闊葉行道樹：細樹幹、圓樹冠。樹冠底修剪到離地 4.6 m（道路淨高；2026-12-08 使用者：樹葉跟大客車融在一起——以前冠底只有 2.6 m，
  // 樹冠伸出島外的部分會插進高約 3.5 m（含車頂冷氣）的公車，左轉車頭掃過島頭時也會）
  const streetTree = (x, z, s = rand(0.85, 1.15)) => {
    const w = warp(x, z);
    OBSTACLES.push({ x, z, r: 0.2, tree: true, name: '撞到樹' });
    const cy = 4.6 + 1.9 * s;   // 樹冠中心（冠底 4.6 m）
    trunks.push({ x: w.x, y: (0.25 + cy) / 2, z: w.z, sx: 0.3, sy: cy - 0.25, sz: 0.3 });
    roundCrowns.push({ x: w.x, y: cy, z: w.z, sx: 2.4 * s, sy: 1.9 * s, sz: 2.4 * s });
  };
  const depotBlock = blockAt(DEPOT.xc, DEPOT.z0 + 5), parkBlock = blockAt(285, 570);   // 三角公園：斜向大道、民權路、南邊路圍起來的那塊
  const depotRect = { x0: DEPOT.xc - DEPOT.hw - 3, x1: DEPOT.xc + DEPOT.hw + 3, z0: DEPOT.z0 - 1, z1: DEPOT.z0 + DEPOT.D + 3 };
  for (const b of BLOCKS) {
    const isDepot = b === depotBlock, park = b === parkBlock || (!isDepot && b.area > 2500 && Math.random() < 0.13);
    (park ? parks : paved).push(slab(new THREE.Shape(warpPoly(isDepot ? depotNotch(b.pts) : b.pts))));
    if (b.area < 400) continue;   // 很小的三角形：只鋪人行道
    if (park) {
      for (let k = 0, n = 0; k < 200 && n < Math.min(24, b.area / 450); k++) {
        const x = rand(b.box[0], b.box[2]), z = rand(b.box[1], b.box[3]);
        if (offRoad(x, z) > 4 && inPoly(x, z, b.pts)) { tree(x, z); n++; }
      }
      continue;
    }
    // 樓：沿著街廓的路緣一棟接一棟排（退 4 公尺人行道，朝向跟著路），裡面空的地方再隨機補幾棟；每棟的四個角都要離路緣 2.5 公尺以上、彼此不重疊
    const placed = [], pts = b.pts, cum = [0];
    for (let i = 0; i < pts.length; i++) { const p = pts[i], q = pts[(i + 1) % pts.length]; cum.push(cum[i] + Math.hypot(q[0] - p[0], q[1] - p[1])); }
    const total = cum.at(-1);
    const at = (t) => {   // 外框上離起點 t 公尺的點與切線
      t = ((t % total) + total) % total;
      let i = 0; while (cum[i + 1] < t) i++;
      const p = pts[i], q = pts[(i + 1) % pts.length], f = (t - cum[i]) / (cum[i + 1] - cum[i] || 1);
      return [p[0] + (q[0] - p[0]) * f, p[1] + (q[1] - p[1]) * f];
    };
    const ok = (r) => {
      if (isDepot && r.cx + r.hl + r.hw > depotRect.x0 && r.cx - r.hl - r.hw < depotRect.x1 && r.cz + r.hl + r.hw > depotRect.z0 && r.cz - r.hl - r.hw < depotRect.z1) return false;
      if (offRoad(r.cx, r.cz) < 3 || !inPoly(r.cx, r.cz, pts)) return false;
      for (const [x, z] of rectCorners(r)) if (offRoad(x, z) < 2.5 || !inPoly(x, z, pts)) return false;   // 也要在這個街廓裡（離路緣遠但落在隔壁公園的不算）
      return !placed.some((o) => rectsOverlap(o, r, 1.5));
    };
    const add = (r) => {
      placed.push(r);
      const bh = Math.random() < 0.2 ? rand(40, 70) : rand(10, 34), w = warp(r.cx, r.cz), heading = warpH(r.cx, r.cz, Math.atan2(r.ux, r.uz));
      buildings.push({ x: w.x, y: 0.2 + bh / 2, z: w.z, ry: heading, sx: r.hw * 2, sy: bh, sz: r.hl * 2, c: pick(palette) });
      BUILDINGS.push({ x: r.cx, z: r.cz, wx: w.x, wz: w.z, heading, hw: r.hw, hl: r.hl });
    };
    for (let t = rand(0, 8); t < total - 6;) {
      const width = rand(12, 24), depth = rand(10, 20), m = t + width / 2, a = at(m - 3), c = at(m + 3), p = at(m);
      let ux = c[0] - a[0], uz = c[1] - a[1]; const ul = Math.hypot(ux, uz) || 1; ux /= ul; uz /= ul;
      const nx = -uz, nz = ux, back = 4 + depth / 2;   // 街廓在外框行進方向的右手邊
      const r = { cx: p[0] + nx * back, cz: p[1] + nz * back, ux, uz, hl: width / 2, hw: depth / 2 };
      if (ok(r)) { add(r); t += width + rand(2, 6); } else t += 4;
    }
    let lx = 1, lz = 0, best = 0;   // 裡面補的樓順著最長的那條邊
    for (let i = 0; i < pts.length; i++) { const p = pts[i], q = pts[(i + 1) % pts.length], l = Math.hypot(q[0] - p[0], q[1] - p[1]); if (l > best) { best = l; lx = (q[0] - p[0]) / l; lz = (q[1] - p[1]) / l; } }
    for (let k = 0; k < 40; k++) {
      const r = { cx: rand(b.box[0], b.box[2]), cz: rand(b.box[1], b.box[3]), ux: lx, uz: lz, hl: rand(7, 13), hw: rand(6, 11) };
      if (ok(r)) add(r);
    }
  }
  // 大道的中央分隔島（照台灣市區大道）：水泥緣石框，裡面是低 5 公分的草土植栽帶，種一團團圓形的低矮灌木（杜鵑、月橘那種，高約 0.6～0.9 公尺），
  // 每隔 18 公尺一棵圓樹冠的闊葉行道樹；延伸車道旁縮窄的細島只有水泥。緣石、植栽帶、灌木用頂點顏色併成一個網格（一次繪製）
  // 2026-12-07 使用者：整條鋪草皮像草地；改成一整條平頂綠色方塊的樹籬也不像，要真實一點
  // 2026-12-07 使用者：草叢太多，部分地方要換成照片那種窄分隔島（高雄，寬約 0.8 公尺、沒有草叢）；選中山路、建國路改窄（TYPES.N），
  // 北環大道、南興大道、斜向大道維持寬島種植栽；每個鼻端都漆黃底黑斜紋、立黃黑桿加菱形反光牌
  const medianParts = [[depotDriveway(), new THREE.Color(0xc4c3bb)], [depotRampStrips(), new THREE.Color(0x9e9d96)], [depotRampSeams(), new THREE.Color(0x5f5e59)]]   /* 斜坡是現場澆的水泥，比人行道地磚（a3a39c）淺（2026-12-09 使用者選） */, BUSH_GREENS = [0x3c6630, 0x467536, 0x335a29, 0x55803d, 0x3f6e3a].map((c) => new THREE.Color(c));
  const NOSE_PAINT = 8;
  for (const isl of ISLANDS) {
    medianParts.push([slab(new THREE.Shape(warpPoly(isl.poly))), MEDIAN_CONCRETE]);
    const planted = !isl.edge.type.narrow;
    if (isl.nose0 || isl.nose1) medianParts.push([curbPaint(isl.poly, (x, z) => { const t = isl.edge.line.project(x, z).s; return isl.nose0 && t < isl.s0 + NOSE_PAINT || isl.nose1 && t > isl.s1 - NOSE_PAINT; }), null]);
    for (const [on, sN, dir] of [[isl.nose0, isl.s0, -1], [isl.nose1, isl.s1, 1]]) if (on) {   // 反光標誌立在鼻端往內 1 公尺、島的中線上
      const sm = sN - dir * 1, p = isl.edge.line.at(sm, (isl.right(sm) - isl.left(sm)) / 2);
      medianParts.push([noseMarker(p.x, p.z, p.tx * dir, p.tz * dir), null]);
    }
    if (!planted) continue;
    const e = isl.edge, IN = 0.3, run = [];
    const cross = (s, lat) => {
      const p = e.line.at(s, 0), c = warp(p.x, p.z), a = warpH(p.x, p.z, Math.atan2(p.tx, p.tz));
      const x = -Math.cos(a), z = Math.sin(a);
      const edge = e.line.at(s, lat), w = warp(edge.x, edge.z);
      const off = (w.x - c.x) * x + (w.z - c.z) * z;
      return new THREE.Vector2(c.x + x * off, c.z + z * off);
    };
    const flush = () => {
      if (run.length >= 2) {
        const L = run.map((s) => cross(s, isl.right(s) - IN)), R = run.map((s) => cross(s, IN - isl.left(s)));
        const g = new THREE.ExtrudeGeometry(new THREE.Shape([...L, ...R.reverse()]), { depth: 0.05, bevelEnabled: false, curveSegments: 1 });
        g.rotateX(Math.PI / 2); g.translate(0, 0.25, 0); medianParts.push([g, MEDIAN_BED]);
        // 灌木叢：沿植栽帶一整條連續的網格，斷面是半橢圓（7 點），每 0.6 公尺一圈；高度、寬度、顏色沿線隨機起伏，像修剪過但長得不平整的一排灌木。
        // 2026-12-07 使用者：一顆顆球狀的很怪；改成一團團重疊的圓丘全城 31 萬個三角形太重，這樣約 5 萬（主畫面、後照鏡都只畫視野內的塊）
        const K = 6, STEP = 0.6, sa = run[0] + 0.4, sb = run.at(-1) - 0.4, n = Math.max(2, Math.ceil((sb - sa) / STEP) + 1);
        const ph = [rand(0, 6.28), rand(0, 6.28), rand(0, 6.28)], pos = [], col = [], idx = [], c = new THREE.Color();
        for (let j = 0; j < n; j++) {
          const t = Math.min(sb, sa + j * STEP), r0 = isl.right(t) - IN - 0.1, l0 = isl.left(t) - IN - 0.1, mid = (r0 - l0) / 2, hw = (r0 + l0) / 2;
          const end = Math.min(1, (t - sa) / 0.8, (sb - t) / 0.8);   // 兩端收成圓頭
          const H = (0.5 + 0.12 * Math.sin(t * 1.7 + ph[0]) + 0.08 * Math.sin(t * 4.3 + ph[1]) + rand(-0.05, 0.05)) * (0.35 + 0.65 * Math.sqrt(Math.max(0, end)));
          c.copy(BUSH_GREENS[2]).lerp(BUSH_GREENS[3], 0.5 + 0.35 * Math.sin(t * 0.9 + ph[1]) + rand(-0.12, 0.12));   // 顏色沿線慢慢變，不要一圈一圈跳
          for (let k = 0; k <= K; k++) {
            const th = Math.PI * k / K, lat = mid + Math.cos(th) * hw * (0.92 + 0.08 * Math.sin(t * 2.9 + ph[2])) * Math.max(0.35, Math.sqrt(Math.max(0, end)));
            const q = cross(t, lat), y = 0.25 + H * Math.pow(Math.sin(th), 0.6) * (k % K ? 1 + rand(-0.06, 0.06) : 0);
            pos.push(q.x, y, q.y);
            const shade = 0.88 + 0.12 * Math.sin(th);   // 側面暗一點
            col.push(c.r * shade, c.g * shade, c.b * shade);
          }
          if (j) for (let k = 0; k < K; k++) { const a = (j - 1) * (K + 1) + k, b2 = a + K + 1; idx.push(a, b2, a + 1, a + 1, b2, b2 + 1); }
        }
        const bush = new THREE.BufferGeometry();
        bush.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); bush.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); bush.setIndex(idx);
        bush.computeVertexNormals();
        medianParts.push([bush, null]);
      }
      run.length = 0;
    };
    const a = isl.s0 + (isl.nose0 ? 2 : 0), b = isl.s1 - (isl.nose1 ? 2 : 0);
    for (let s = a; s <= b + 1e-6; s = s + 2 > b && s < b ? b : s + 2) {
      if (isl.right(s) + isl.left(s) - 2 * IN > 1.0) run.push(s); else flush();
    }
    flush();
    for (let s = a + 6; s < b - 6; s += 18) if (isl.right(s) > 2.5 && isl.left(s) > 2.5) { const p = e.line.at(s, (isl.right(s) - isl.left(s)) / 2); streetTree(p.x, p.z); }
  }
  for (const n of NODES) if (n.rb) {
    const circ = (r) => { const o = []; for (let k = 0; k < 72; k++) { const a = k / 72 * Math.PI * 2; o.push([n.x + Math.cos(a) * r, n.z + Math.sin(a) * r]); } return o; };
    parks.push(slab(new THREE.Shape(warpPoly(circ(RB.island - RB.apron)))));
    // 中心島外圈的護坡：高 7 公分的水泥環（大車輪子可以壓上去），跟分隔島同一個材質、同一次繪製
    const apron = new THREE.Shape(warpPoly(circ(RB.island))); apron.holes.push(new THREE.Path(warpPoly(circ(RB.island - RB.apron)).reverse()));
    const ag = new THREE.ExtrudeGeometry(apron, { depth: 0.07, bevelEnabled: false, curveSegments: 1 }); ag.rotateX(Math.PI / 2); ag.translate(0, 0.07, 0); medianParts.push([ag, MEDIAN_CONCRETE]);
    for (let k = 0; k < 14; k++) { const a = k / 14 * Math.PI * 2 + rand(-0.15, 0.15), r = rand(8, RB.island - 6); tree(n.x + Math.cos(a) * r, n.z + Math.sin(a) * r); }
  }
  addGround(new THREE.Mesh(mergeGeos(paved), lambert(0xa3a39c)));
  addGround(new THREE.Mesh(mergeGeos(parks), lambert(0x5f9e4c)));
  tagNew('地面');
  // 分隔島網格依位置切成 MEDIAN_CHUNK 公尺見方的塊：主畫面與後照鏡只畫視野裡的塊（整個城市一塊的話每個視角都要畫全部灌木）
  { const groups = new Map(), v = new THREE.Vector3();
    for (const part of medianParts) { part[0].computeBoundingBox(); part[0].boundingBox.getCenter(v); const k = Math.floor(v.x / MEDIAN_CHUNK) + ',' + Math.floor(v.z / MEDIAN_CHUNK); let g = groups.get(k); if (!g) groups.set(k, g = []); g.push(part); }
    for (const g of groups.values()) { const m = new THREE.Mesh(mergeColored(g), vcMat); m.name = 'median'; scene.add(m); } }
  tagNew('分隔島');
  instanced(UNIT, [wall, wall, roof, roof, wall, wall], buildings);
  tagNew('建築');
  if (trunks.length) {
    instanced(TRUNK, lambert(0x6b4a2f), trunks);
    instanced(new THREE.ConeGeometry(2.4, 5, 7), lambert(0x3f7f3a, { side: THREE.DoubleSide }), crowns);   // 樹冠兩面都畫：車外鏡頭跑進樹冠裡時看到一片樹葉，不是整棵消失（2026-12-08 使用者選）
  }
  if (roundCrowns.length) instanced(new THREE.IcosahedronGeometry(1, 1), lambert(0x4a7a3a, { flatShading: true, side: THREE.DoubleSide }), roundCrowns);
  tagNew('植栽');

  // ── 標線（線段在 markings.js，道路平面座標；這裡擺到世界座標）──
  const yellow = [], white = [], icons = [], fillPos = [], words = [];
  {
    const M = buildMarkings(STOP_LAYOUT.phys);
    for (const w of M.words) { const p = warp(w.x, w.z); words.push({ x: p.x, y: 0.003, z: p.z, sx: w.wid, sz: w.len, ry: warpH(w.x, w.z, w.h) + Math.PI }); }   // 禁行機車字樣
    for (const f of M.fills) for (const [x, z] of f.pts) { const p = warp(x, z); fillPos.push(p.x, 0.002, p.z); }   // 指向線與待轉區的白色實心三角形
    for (const q of M.white) seg(white, q.ax, q.az, q.bx, q.bz, q.wid);
    for (const q of M.yellow) seg(yellow, q.ax, q.az, q.bx, q.bz, q.wid);
    // 紅色路緣線跟黃線放在同一批（實例顏色分開），不多一次繪製
    for (const q of M.red) { const k = yellow.length; seg(yellow, q.ax, q.az, q.bx, q.bz, q.wid); for (let i = k; i < yellow.length; i++) yellow[i].c = CURB_COLOR.red; }
    for (const c of M.icons) { const p = warp(c.x, c.z); icons.push({ x: p.x, y: 0.003, z: p.z, sx: 0.9, sz: 2.5, ry: warpH(c.x, c.z, c.h) + Math.PI }); }
  }
  const markMat = (color, layer, extra) => basic(color, { ...markOffset(layer), ...extra });   // 深度分層見 markings.js MARK_LAYER
  {   // 總站車位維持七格，前牆中央留出共用出入口。
    const { xc, z0, A, D, bw, n, hw } = DEPOT, th = DEPOT.th();
    const rseg = (list, ax, az, bx, bz, wid, y) => { const p = DEPOT.w(ax, az), q = DEPOT.w(bx, bz); list.push({ x: (p[0] + q[0]) / 2, y, z: (p[1] + q[1]) / 2, sx: wid, sz: Math.hypot(q[0] - p[0], q[1] - p[1]), ry: Math.atan2(q[0] - p[0], q[1] - p[1]) }); };
    for (let k = 0; k <= n; k++) { const x = xc + (k - n / 2) * bw; rseg(k === (n - 1) / 2 || k === (n + 1) / 2 ? yellow : white, x, z0 + A, x, z0 + D - 0.3, 0.16, 0.001); }
    rseg(white, xc - n * bw / 2, z0 + D - 0.35, xc + n * bw / 2, z0 + D - 0.35, 0.16, 0.001);
    const wallMat = lambert(0xb8b2a6), wk = (x, z, sx, sz, h) => { const p = DEPOT.w(x, z), m = new THREE.Mesh(UNIT, wallMat); m.scale.set(sx, h, sz); m.position.set(p[0], h / 2, p[1]); m.rotation.y = th; scene.add(m); };
    const WH = 2.6;   // 三面圍牆一樣高、四個角接在一起（使用者：高低不一的牆看起來像斷掉）
    wk(xc, z0 + D + 0.2, 2 * hw + 0.8, 0.4, WH);   // 後牆（寬度包到兩側圍牆的外緣）
    const sideStart = DEPOT.wallZ + 0.2, sideEnd = z0 + D + 0.4;
    for (const s of [-1, 1]) wk(xc + s * (hw + 0.2), (sideStart + sideEnd) / 2, 0.4, sideEnd - sideStart, WH);
    const span = hw + 0.4 - DEPOT.gateHalf;
    for (const s of [-1, 1]) wk(xc + s * (DEPOT.gateHalf + span / 2), DEPOT.wallZ, span, 0.4, WH);

    // 黃網線從路緣到路中線，涵蓋往東的三個車道。裁切斜線並沿用標線批次。
    const { left, right, north, south } = DEPOT.box;
    // 畫面上左右兩邊跟道路垂直：平面上的 x 照 z 挪（markings.js depotShift，紅線也在這裡斷開）
    const dseg = (ax, az, bx, bz, wid, y) => seg(yellow, ax + depotShift(az), az, bx + depotShift(bz), bz, wid, y);
    for (const z of [north, south]) dseg(left, z, right, z, 0.14, 0.001);
    for (const x of [left, right]) dseg(x, north, x, south, 0.14, 0.001);
    for (const s of [-1, 1]) for (let k = -Math.floor(south - north); k < right - left; k += 2) {
      const a = Math.max(0, -k), b = Math.min(south - north, right - left - k);
      if (a >= b) continue;
      const z = s === 1 ? north : south;
      dseg(left + k + a, z + s * a, left + k + b, z + s * b, 0.1, 0.001);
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
  tagNew('總站');
  for (const it of yellow) it.c ??= CURB_COLOR.yellow;   // 黃線、紅線同一個材質（白色乘上實例顏色）
  instanced(FLAT, markMat(0xffffff, MARK_LAYER.curb), yellow);
  instanced(FLAT, markMat(0xdddddd, MARK_LAYER.white), white, true);
  // 機車停等區裡的機車圖案：照交通部標線規定的圖樣（使用者給的圖）：寬 90 公分、長 250 公分，騎士俯視——安全帽（有面罩）、身體、斜的雙臂握龍頭，下面是座墊圓與兩條斜腿、中間一條直的車身；
  // 座標是照規定圖量出來的像素（圖上 1 公分約 1.11 像素），左半邊畫好後左右鏡射
  // 路面貼圖標記（指向線、機車停等區圖案、禁行機車字）畫在同一張貼圖、併成一個網格，全城一次繪製（2026-12-07 效能：原本三個網格各畫一次）
  // 貼圖排法（座標乘 2 倍解析度）：機車 (0,0) 100×277、禁行機車 (108,0) 64×368、指向線用的實心白色 (180,0) 8×8，中間留 8 的間隔避免縮圖時互相滲色
  const ATLAS = { w: 196, h: 368, moto: [0, 0, 100, 277], word: [108, 0, 64, 368], solid: [180, 0, 8, 8] };
  const atlas = canvasTex(ATLAS.w, ATLAS.h, (g) => {
    g.save();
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
    g.restore();
    // 禁行機車：四個字直排、拉長（貼圖上方是前方；駕駛看過去由上到下讀「禁行機車」，2026-12-07 使用者更正，以前由近而遠寫反了）
    g.save(); g.translate(ATLAS.word[0], 0);
    g.fillStyle = '#f2c200'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.font = 'bold 58px sans-serif';
    ['禁', '行', '機', '車'].forEach((ch, i) => { g.save(); g.translate(32, i * 96 + 40); g.scale(1, 80 / 58); g.fillText(ch, 0, 0); g.restore(); });
    g.restore();
    g.fillStyle = '#dddddd'; g.fillRect(...ATLAS.solid);   // 指向線和待轉區共用白色標線色
  }, 2);
  {
    const pos = [], uv = [], rect = ([px, py, w, h]) => [px / ATLAS.w, (px + w) / ATLAS.w, 1 - (py + h) / ATLAS.h, 1 - py / ATLAS.h];
    const [s0, s1, t0, t1] = rect(ATLAS.solid), su = (s0 + s1) / 2, sv = (t0 + t1) / 2;
    for (let k = 0; k < fillPos.length; k += 3) { pos.push(fillPos[k], fillPos[k + 1], fillPos[k + 2]); uv.push(su, sv); }
    // 平貼地面的長方形（跟 FLAT 的方向相同：貼圖上方朝本地 −z，再轉 ry）
    const quad = (it, r) => {
      const [u0, u1, v0, v1] = rect(r), c = Math.cos(it.ry), sn = Math.sin(it.ry);
      const P = (lx, lz) => [it.x + lx * c + lz * sn, it.y, it.z - lx * sn + lz * c];
      const A = P(-it.sx / 2, -it.sz / 2), B = P(it.sx / 2, -it.sz / 2), C = P(it.sx / 2, it.sz / 2), D = P(-it.sx / 2, it.sz / 2);
      pos.push(...A, ...D, ...C, ...A, ...C, ...B); uv.push(u0, v1, u0, v0, u1, v0, u0, v1, u1, v0, u1, v1);
    };
    for (const it of icons) quad(it, ATLAS.moto);
    for (const it of words) quad(it, ATLAS.word);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    scene.add(new THREE.Mesh(g, markMat(0xffffff, MARK_LAYER.decal, { map: atlas, transparent: true, depthWrite: false, side: THREE.DoubleSide })));
  }
  tagNew('標線');
}
// 到這裡為止加進場景的都是城市的東西（地面、街廓、標線）；駕訓班關卡會把它們全部藏起來
const cityObjs = scene.children.filter((o) => o.isMesh);
// #22 效能：view.js 每格算一次全場景世界矩陣，要走訪約 3700 個節點（量到主要成本是走訪本身，不是矩陣運算）。
// 這些分類建好後位置不再改變（號誌換燈只改 instanceColor、候車人只改 drawRange、行人改 instanceMatrix）：算好一次世界矩陣後
// 設 matrixWorldAutoUpdate = false，每格走訪直接跳過整棵子樹。之後要搬動這些物件，得自己呼叫 updateMatrixWorld(true)。
// 指示光柱（beam）會移動，不凍結；駕訓班不在清單內，照舊每格算。
const STATIC_CATS = new Set(['地面', '分隔島', '建築', '植栽', '總站', '標線', '號誌', '站牌', '行人', '總站公車']);
export function freezeStatic() {
  if (!FREEZE) return;
  for (const o of scene.children) {
    if (o.userData.frozen || o === beam || !STATIC_CATS.has(o.userData.perfCat)) continue;
    o.traverse((x) => { x.updateMatrix(); x.matrixAutoUpdate = false; });
    o.updateMatrixWorld(true);
    o.matrixWorldAutoUpdate = false;
    o.userData.frozen = true;
  }
}
export function setCityVisible(on) { for (const o of cityObjs) o.visible = on; beam.visible = on; }
export const LAMP_ON = [0xff1408, 0xffaa00, 0x00f0a8], LAMP_OFF = [0x1e0705, 0x201705, 0x03201a];   // 紅、琥珀、藍綠（台灣的綠燈偏藍，不是黃綠）。沒亮的燈壓暗、亮的燈更飽和，對比大才不會糊（使用者：顏色有點糊）   // 紅、琥珀、藍綠（台灣的綠燈偏藍，不是黃綠）
export const HOUSING = 0x1e4a3a;   // 號誌外殼是深綠色
const arrowSets = {};
const lampSets = {};   // lampSets[群組方向]：[網格, 紅燈索引, 黃燈索引, 綠燈索引]
// ── 號誌字面（#22 效能）：紅燈倒數、行人秒數、行人小人原本每組時相各一個材質（8 組 × 3 = 24 個網格、各一次 draw），
// 改成三個網格，貼圖改成 WebGL2 貼圖陣列：每個實例用 cellLayer 指定自己那一層。每一層有自己的 mipmap、邊緣夾取，取樣跟原本一張張的貼圖完全一樣
// （試過拼成一張大圖集，遠處的字面因 mipmap 與邊緣取樣不同差了幾十個像素）。秒數改變時只重傳那一層（64 KB，跟原本一樣）。
const CELL = 128;   // 64 單位、2 倍解析度（64 像素放大到 1 公尺的燈面上數字邊緣會糊）
function cellCanvas() { const cv = document.createElement('canvas'); cv.width = cv.height = CELL; return { cv, g: cv.getContext('2d', { willReadFrequently: true }) }; }
function fillCell({ g }, draw) { g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, CELL, CELL); g.setTransform(CELL / 64, 0, 0, CELL / 64, 0, 0); draw(g); }
class LayerTex {
  constructor(layers, w = CELL, h = CELL) {
    this.w = w; this.h = h;
    this.data = new Uint8Array(w * h * 4 * layers);   // CPU 這份一直同步（context 遺失重建時整份重傳）
    const t = this.tex = new THREE.DataArrayTexture(this.data, w, h, layers);
    t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = renderer.capabilities.getMaxAnisotropy();
    t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true;   // 跟 CanvasTexture 的預設相同
    t.needsUpdate = true;
    t.onUpdate = () => { this.uploaded = true; };
  }
  // 第 i 層換成畫布內容。畫布第一列放在 t = 0（著色器取 1 − v，等於原本 flipY 的貼圖）
  put(i, cell) {
    const { w, h } = this, n = w * h * 4, px = this.data.subarray(i * n, i * n + n);
    px.set(cell.g.getImageData(0, 0, w, h).data);
    if (!this.uploaded) { this.tex.needsUpdate = true; return; }
    const gl = renderer.getContext();
    renderer.state.bindTexture(gl.TEXTURE_2D_ARRAY, renderer.properties.get(this.tex).__webglTexture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, w, h, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
    renderer.state.unbindTexture();
  }
}
function layerMat(layers, extra) {
  const m = basic(0xffffff, { map: layers.tex, ...extra });
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader.replace('void main() {', 'attribute float cellLayer;\nflat varying float vLayer;\nvoid main() {\n\tvLayer = cellLayer;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <map_pars_fragment>', 'uniform highp sampler2DArray map;\nflat varying float vLayer;')
      .replace('#include <map_fragment>', 'diffuseColor *= texture( map, vec3( vMapUv.x, 1.0 - vMapUv.y, vLayer ) );');
  };
  m.customProgramCacheKey = () => 'cellLayer';
  return m;
}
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
function drawDigits(cell, text, color, round = false) {
  fillCell(cell, (g) => {
  if (text === '') return;   // 空的就透明，露出後面的燈
  if (round) { g.fillStyle = '#' + LAMP_OFF[1].toString(16).padStart(6, '0'); g.beginPath(); g.arc(32, 32, 31, 0, 7); g.fill(); drawLedRound(g, text, color); }   // 秒數寫在黃燈的圓形燈面上，底色就是黃燈沒亮的顏色（使用者：背景色跟其它燈一樣）
  else { g.fillStyle = '#050807'; g.fillRect(0, 0, 64, 64); drawLed(g, text, color); }   // 行人號誌的秒數：黑底比較清楚
  });
}
// 行人號誌的小人（真實的：紅燈是正面站著；綠燈是側面走路，腳與手一圈四格輪流擺，最後幾秒閃爍並走得更快）
function manDraw(color, phase) {
  return (g) => {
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
  };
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
// 小人：第 0 層紅燈站著，1～4 層綠燈走路四格
const MAN_LAYERS = new LayerTex(5);
[manDraw('#ff2a2a', null), ...[0, 1, 2, 3].map((i) => manDraw('#00e8a8', i * Math.PI / 2))].forEach((d, i) => { const c = cellCanvas(); fillCell(c, d); MAN_LAYERS.put(i, c); });
// ───────── 紅綠燈 ─────────
// 時相在 js/roadnet.js：同一類路口（一般兩相位分奇偶、保護左轉、圓環三相位）的同一組燈一起變，材質才能共用
export const lightFor = (h, left = false) => phaseState(h.to.cls, h.armIn.group, app.time, left && protectedLeft(h));   // 從半邊 h 開進路口看到的燈
export const redLeftFor = (h) => redLeftOf(h.to.cls, h.armIn.group, app.time);
export const arrowFor = (h) => protectedLeft(h) && arrowOn(h.to.cls, h.armIn.group, app.time);
export const walkLeftFor = (arm) => walkLeftOf(arm.node.cls, arm.group, app.time);   // 行人能不能開始過這條路臂（那條路的車紅燈，而且至少還有 1 秒）
const KEYS = [];   // { key, cls, g }
let DIGIT_LAYERS = null;
const FACES = {}, SLOTS = {};   // FACES：count／ped／man 三個字面網格與各組實例範圍；SLOTS[key]：這組倒數與行人秒數的畫布
const keyOf = (h) => { const key = signalKey(h); if (!KEYS.some((k) => k.key === key)) KEYS.push({ key, cls: h.to.cls, g: h.armIn.group }); return key; };
{
  const arrowFaces = { L: [], S: [], R: [] };
  const hangers = [], poles = [], arms = [], pedPoles = [], heads = [], visors = [], pedBox = [], pedHoods = [], bezels = [], lamps = {}, counts = {}, pedNums = {}, pedMen = {};
  const face = new THREE.PlaneGeometry(1, 1);
  const down = new THREE.Raycaster(new THREE.Vector3(), new THREE.Vector3(0, -1, 0), 0, 1);
  const hits = [];
  // 從實際鋪面往下埋 2 公分。若一律從 y = 0 起算，人行道下多出的桿腳會從路緣露出。
  const poleAt = (p, top, originalHeight) => {
    down.ray.origin.set(p.x, 0.6, p.z);
    hits.length = 0;
    down.intersectObjects(groundSurfaces, false, hits);
    const base = (hits[0]?.point.y ?? 0) - 0.02;
    return { x: p.x, y: (base + top) / 2, z: p.z, sy: (top - base) / originalHeight };
  };
  for (const h of HALVES) {
    const n = h.to;
    if (!n.signal) continue;
    // 開進路口的車看的燈：停止線前（斑馬線外側）右邊人行道立一根桿子，橫桿伸到車道上方，掛一組橫式燈頭
    const key = keyOf(h), { slots: front, farVertical } = signalFace(h);
    // 燈箱兩面都有燈：背面給對向（同一組號誌）的車看。對面沒有同一組的路臂（丁字路口的直線那邊、圓環）背面不放燈
    const both = !!(h.armIn.opp && h.armIn.opp.group === h.armIn.group);
    const ho = h.type.half, size = n.arms.some((a) => a.edge.type.name === 'L') ? 1.18 : 1;
    const sa = h.sOut - (XWALK + 3.2) + h.xs(h.type.half), G = h.P(sa, curbLat(h, sa) + 1.1);   // 斑馬線斜過去（h.xs）時桿子跟著退   // 路口轉角的路緣是圓弧、往後退，桿子要跟著退到人行道上
    OBSTACLES.push({ x: G.x, z: G.z, r: 0.17, name: '撞到紅綠燈' });
    const p = warp(G.x, G.z), hd = warpH(G.x, G.z, Math.atan2(G.tx, G.tz));
    const fx = Math.sin(hd), fz = Math.cos(hd), lx = fz, lz = -fx;   // (lx, lz)：駕駛看過去的左邊
    const arm = ho * 0.5 + 0.9 + (curbLat(h, sa) - ho), hx = p.x + lx * arm, hz = p.z + lz * arm;   // 燈頭中心
    poles.push(poleAt(p, 6.6, 6.6));
    // 每一面由左到右的燈：一般路口紅、黃、圓形綠；保護左轉路口（四燈頭以上）紅、黃、左轉箭頭、直行箭頭、右轉箭頭（設置規則第 203 條），
    // 箭頭燈一顆一個方向（2026-12-08 使用者：直行跟右轉不會合在同一顆），沒有直行或右轉出口的那一面就少那一顆
    const opp = both ? h.armIn.opp.in : null, back = both ? signalFace(opp).slots : [];
    const LAMP_K = { r: 0, y: 1, g: 2 };
    // 一面燈：中心 (cx, cz)、燈面法線朝 a（朝看這面的駕駛）；燈由看的人的左邊排到右邊
    const emitFace = (slots, cx, cz, a, part, y, approach, vertical = false) => {
      const nx = Math.sin(a), nz = Math.cos(a), qx = -Math.cos(a), qz = Math.sin(a);   // (qx, qz)：看這面的人的左邊
      slots.forEach((t, i) => {
        const o = ((slots.length - 1) / 2 - i) * 1.2, ox = cx + qx * (vertical ? 0 : o), oz = cz + qz * (vertical ? 0 : o);
        const ly = y + (vertical ? o : 0);
        const at = (d) => part({ x: ox + nx * d, y: ly, z: oz + nz * d, ry: a });
        if (t in arrowFaces) {
          const phase = t === 'L' && protectedLeft(approach) ? 1 : 0;
          arrowFaces[t].push({ ...at(0.287), key, phase, c: LAMP_OFF[2] });
        } else (lamps[key + ':' + LAMP_K[t]] ||= []).push(at(0.285));
        if (t === 'y') (counts[key] ||= []).push(at(0.292));   // 紅燈倒數：秒數蓋在黃燈的燈面上（紅燈時黃燈不亮）
        bezels.push(at(0.28));   // 燈面外圈一圈黑邊
        visors.push(part({ x: ox, y: ly, z: oz, ry: a + Math.PI }));   // 每顆燈上面都有帽簷
      });
    };
    // 不規則路口（#11 追蹤項 17）：進口在停止線前是彎的（正面偏）、或對向進口跟這條路斜交（背面偏），偏超過 10 度就不用兩面共用的燈箱，
    // 改成兩個單面燈頭掛在同一支橫桿上，各自對準自己進口停止線前 15 m 的駕駛；對稱路口照舊兩面共用（兩面法線相反）
    const wrap = (x) => Math.abs(Math.atan2(Math.sin(x), Math.cos(x))), hp = Math.atan2(G.tx, G.tz), LIM = 10 * Math.PI / 180;
    const tanAt = (hh, s) => { const P = hh.P(s, 0); return Math.atan2(P.tx, P.tz); };
    const odd = wrap(tanAt(h, h.stopS(false) - 20) - hp) > LIM || (both && wrap(tanAt(opp, opp.stopS(false) - 5) - hp - Math.PI) > LIM);
    const aimFrom = (hh, x0, z0) => { const P = hh.P(hh.stopS(false) - 15, hh.type.half / 2), w = warp(P.x, P.z); return Math.atan2(w.x - x0, w.z - z0); };
    const partAt = (cx, cz, y = 6.5) => (it) => scaledPart(it, cx, y, cz, size);
    // 單面燈頭吊在橫桿下面（燈箱上緣離橫桿 0.25 m，用吊桿接上）：燈頭各自轉向時橫桿不會從燈面穿出來（2026-12-08 使用者：不規則路口有黑條岔到燈那邊）。
    // 燈箱下緣約 4.6 m，比公車高
    const HY = 6.5 - 0.675 * size - 0.25;
    const hangHead = (slots, cx, cz, a, approach) => {
      const part = partAt(cx, cz, HY);
      heads.push(part({ sx: slots.length * 1.35 / 4.05, x: cx, y: HY, z: cz, ry: a }));
      emitFace(slots, cx, cz, a, part, HY, approach);
      hangers.push({ x: cx, y: (HY + 0.675 * size + 6.5) / 2, z: cz, sy: 6.5 - HY - 0.675 * size });
    };
    let reach = arm;   // 橫桿從桿子伸到哪
    if (!odd) {
      const nMax = Math.max(front.length, back.length), part = partAt(hx, hz);
      heads.push(part({ sx: nMax * 1.35 / 4.05, x: hx, y: 6.5, z: hz, ry: hd }));   // 燈頭放大（使用者：小螢幕看不清楚）；燈箱基本寬 4.05 放三顆
      emitFace(front, hx, hz, hd + Math.PI, part, 6.5, h);
      if (both) emitFace(back, hx, hz, hd, part, 6.5, opp);   // 背面給對向（同一組號誌）的車看
    } else {
      // 單面燈頭：燈箱深度不變、燈只在一面；背面那個往橫桿外側掛，留出轉向後不互相碰到的空隙
      hangHead(front, hx, hz, aimFrom(h, hx, hz), h);
      if (both) {
        const t = (front.length + back.length) * 1.35 * size / 2 + 0.9, bx = hx + lx * t, bz = hz + lz * t;
        hangHead(back, bx, bz, aimFrom(opp, bx, bz), opp);
        reach = arm + t;
      }
    }
    arms.push({ x: p.x + lx * (reach + 1.6) / 2, y: 6.5, z: p.z + lz * (reach + 1.6) / 2, sx: reach + 1.6, ry: hd });   /* 橫桿尾端在燈箱裡面（燈箱半寬 2.025、圓角 0.16） */
    // 遠端號誌：對面沒有同一組路臂（丁字路口的支路，例如海濱路）時，沒有別人的燈箱背面給它看，停在停止線前時近端燈頭在頭頂上、從駕駛座看不到。
    // 在正前方路口對面的路緣外立一根桿子，短橫桿伸回路面，吊一個單面燈頭對準這個進口的駕駛（2026-12-08 使用者：海堤那邊沒有遠紅綠燈）
    if (!both) {
      const lat = h.type.half / 2, S0 = h.P(h.sOut, lat), tx0 = S0.tx, tz0 = S0.tz;
      let F = null;
      for (let d = 4; d < 70; d += 0.5) { const x = S0.x + tx0 * d, z = S0.z + tz0 * d; if (offRoad(x, z) > 0.3) { F = { x: x + tx0 * 0.8, z: z + tz0 * 0.8 }; break; } }
      if (F) {
        OBSTACLES.push({ x: F.x, z: F.z, r: 0.17, name: '撞到紅綠燈' });
        const q = warp(F.x, F.z), back = 2.2 * size;   // 燈頭中心離桿子（往路口那邊）
        const hx2 = q.x - fx * back, hz2 = q.z - fz * back;
        // 不用吊桿：桿子降到燈頭中心高度（頂端多 0.12），短橫桿在燈頭中心高度從桿子伸到燈箱背面，像固定在紅綠燈後方（2026-12-09 使用者；
        // 以前橫桿在 6.5 m、比燈頭中心多伸 0.8，從燈頭上方往路口凸出一截黑條，改到吊桿為止後使用者要拿掉吊桿）。燈頭高度不變
        const height = farVertical ? 5.05 : HY, scale = farVertical ? 0.72 : size;
        const angle = aimFrom(h, hx2, hz2);
        const part = (it) => scaledPart(it, hx2, height, hz2, scale);
        const armLen = back - 0.2 * scale;
        const mounts = farVertical ? [height - 1.62 * scale, height + 1.62 * scale] : [height];
        const top = mounts.at(-1) + 0.12;
        poles.push(poleAt(q, top, 6.6));
        for (const y of mounts) arms.push({ x: q.x - fx * armLen / 2, y, z: q.z - fz * armLen / 2, sx: armLen, ry: hd - Math.PI / 2 });
        heads.push(part({ x: hx2, y: height, z: hz2, ry: angle, sx: farVertical ? 1 / 3 : front.length / 3, sy: farVertical ? front.length : 1 }));
        emitFace(front, hx2, hz2, angle, part, height, h, farVertical);
      }
    }

    // 行人號誌：這條路臂的斑馬線兩端各一個，面向對面（站在退後的路緣內側）
    const sq = h.sOut - (XWALK + 1.5), sR = sq + h.xs(h.type.half), sL = sq + h.xs(-h.rev.type.half), ends = [h.P(sR, curbLat(h, sR) + 0.9), h.P(sL, -(curbLat(h.rev, h.len - sL) + 0.9))];   // 斑馬線斜過去（h.xs），兩端照各自的位置
    for (let e = 0; e < 2; e++) {
      const Q = ends[e], O = ends[1 - e];
      // 擋車的範圍要包到燈箱（寬 0.62、高 2.3～3.6 m，比公車車頂低）與遮陽罩，不是只有 0.08 的桿子（2026-12-08 使用者：撞到行人號誌時車外看是融在一起的）：
      // 圓心往燈面那邊挪 0.08、半徑 0.38
      { const dx = O.x - Q.x, dz = O.z - Q.z, d = Math.hypot(dx, dz) || 1; OBSTACLES.push({ x: Q.x + dx / d * 0.08, z: Q.z + dz / d * 0.08, r: 0.38, name: '撞到行人號誌' }); }
      const q = warp(Q.x, Q.z), opposite = warp(O.x, O.z);
      const a = Math.atan2(opposite.x - q.x, opposite.z - q.z), nx = Math.sin(a), nz = Math.cos(a);
      pedPoles.push(poleAt(q, 2.6, 2.4));
      const pedPart = (it) => scaledPart(it, q.x, 2.95, q.z, size);
      pedBox.push(pedPart({ x: q.x, y: 2.95, z: q.z, ry: a }));
      (pedNums[key] ||= []).push(pedPart({ x: q.x + nx * 0.16, y: 3.26, z: q.z + nz * 0.16, sx: 0.54, sy: 0.54, ry: a }));
      (pedMen[key] ||= []).push(pedPart({ x: q.x + nx * 0.16, y: 2.68, z: q.z + nz * 0.16, sx: 0.54, sy: 0.54, ry: a }));
      for (const hy of [3.26, 2.68]) pedHoods.push(pedPart({ x: q.x + nx * 0.11, y: hy, z: q.z + nz * 0.11, ry: a }));   /* 罩子根部插進外殼 4 公分 */
    }
  }
  // 燈頭、行人號誌外殼、遮陽罩都是圓角的；桿子與橫桿是圓柱
  const poleMat = lambert(0x4a4f57), rb = (w2, h2, d2, r) => boxGeo([[w2, h2, d2, 0, 0, 0, HOUSING, r]]);
  for (const m of instanced(new THREE.CylinderGeometry(0.14, 0.17, 6.6, 10), poleMat, poles)) m.name = 'vehicle-signal-poles';
  instanced(new THREE.CylinderGeometry(0.1, 0.1, 1, 8).rotateZ(Math.PI / 2), poleMat, arms);
  for (const m of instanced(new THREE.CylinderGeometry(0.07, 0.08, 2.4, 8), poleMat, pedPoles)) m.name = 'pedestrian-signal-poles';
  if (hangers.length) instanced(new THREE.CylinderGeometry(0.05, 0.05, 1, 6), poleMat, hangers);
  instanced(rb(4.05, 1.35, 0.55, 0.16), vcMat, heads);
  // 帽簷：圓弧狀（半圓筒，罩住燈面的上半與兩側，約 220 度），往車子來的方向（-z）伸出 0.55 公尺
  { const hood = new THREE.CylinderGeometry(0.56, 0.56, 0.55, 20, 1, true, Math.PI - 1.92, 3.84).rotateX(Math.PI / 2).translate(0, 0, -0.55);
    instanced(hood, lambert(HOUSING, { side: THREE.DoubleSide }), visors); }
  instanced(rb(0.62, 1.25, 0.3, 0.06), vcMat, pedBox);
  instanced(hoodGeo(0.6, 0.57, 0.19), lambert(HOUSING, { side: THREE.DoubleSide }), pedHoods);
  instanced(new THREE.CircleGeometry(0.54, 28), basic(0x050505), bezels);
  const sphere = new THREE.CircleGeometry(0.48, 28);
  /* 2026-12-07 效能：所有燈用同一個材質，顏色寫在每顆燈上（instanceColor），每個分塊只畫一次。燈號改變時只改那一組燈的顏色 */
  const lampItems = [];
  for (const id in lamps) { const [key, k] = id.split(':'); for (const it of lamps[id]) lampItems.push({ ...it, c: LAMP_OFF[+k], key, k: +k }); }
  const lampMeshes = instanced(sphere, basic(0xffffff), lampItems), lampGroups = groupByChunk(lampItems);
  lampMeshes.forEach((m, n) => lampGroups[n].forEach((it, k) => { const set = lampSets[it.key] ||= []; (set[it.k] ||= []).push([m, k]); }));
  // 實車箭頭是細桿加開口箭頭，三個方向共用同一個圖形。用遮罩保留遠景燈色。
  for (const [kind, items] of Object.entries(arrowFaces)) {
    if (!items.length) continue;
    const tex = canvasTex(64, 64, (g) => {
      g.fillStyle = '#000';
      g.fillRect(0, 0, 64, 64);
      g.translate(32, 32);
      g.rotate({ S: 0, L: -Math.PI / 2, R: Math.PI / 2 }[kind]);
      g.strokeStyle = '#fff';
      g.lineWidth = 7;
      g.lineJoin = g.lineCap = 'round';
      g.beginPath();
      g.moveTo(-19, 0); g.lineTo(0, -22); g.lineTo(19, 0);
      g.moveTo(0, -4); g.lineTo(0, 24);
      g.stroke();
    }, 2);
    const meshes = instanced(face, basic(0xffffff, { alphaMap: tex, alphaTest: 0.12 }), items);
    groupByChunk(items).forEach((group, i) => group.forEach(({ key, phase }, index) => {
      const set = arrowSets[key] ||= [[], []];
      set[phase].push([meshes[i], index]);
    }));
  }
  // 字面：三個網格，實例照 KEYS 順序排（跟原本每組一個網格的繪製先後相同）；每組記下自己的實例範圍
  DIGIT_LAYERS = new LayerTex(KEYS.length * 2);
  const faces = (list, layers, mat, layerOf) => {
    const items = [], ranges = {};
    KEYS.forEach(({ key }) => { const a = list[key] ?? []; ranges[key] = [items.length, items.length + a.length]; items.push(...a); });
    const geo = face.clone(), cells = new Float32Array(Math.max(1, items.length));
    KEYS.forEach(({ key }, ki) => { const [a, b] = ranges[key]; cells.fill(layerOf(ki), a, b); });
    geo.setAttribute('cellLayer', new THREE.InstancedBufferAttribute(cells, 1));
    const m = instanced(geo, layerMat(layers, mat), items, true);
    m.userData.noCull = true;   // 全城約 170 個實例、各一個方塊，整批畫比依鏡頭裁切（每組各一次 draw）便宜
    return { mesh: m, ranges, cells: geo.attributes.cellLayer };
  };
  FACES.count = faces(counts, DIGIT_LAYERS, { transparent: true }, (ki) => ki * 2);
  FACES.ped = faces(pedNums, DIGIT_LAYERS, {}, (ki) => ki * 2 + 1);
  FACES.man = faces(pedMen, MAN_LAYERS, {}, () => 0);
  { const m = FACES.man.mesh; for (let n = 0; n < m.count; n++) m.setColorAt(n, tmpColor.set(0xffffff)); }
  KEYS.forEach(({ key }) => { SLOTS[key] = { count: cellCanvas(), ped: cellCanvas() }; });
}
tagNew('號誌');
// 2026-12-09 效能：號誌全城一批，每個鏡頭只畫視野內 40 m 格子的號誌（cull.js；draws 不變、畫面等效）
{ const sig = new CullGroup('號誌'); for (const o of scene.children) if (o.isInstancedMesh && o.userData.perfCat === '號誌' && !o.userData.noCull) sig.add(o); sig.gridCells(40); }
cityObjs.push(...scene.children.filter((o) => o.isMesh && !cityObjs.includes(o)));   // 紅綠燈與行人號誌
const shown = {};   // 各號誌目前顯示的內容，有變才重畫貼圖

export function updateLights() {   // 每格呼叫；燈色、小人顏色有變才設
  const time = app.time;
  for (let ki = 0; ki < KEYS.length; ki++) {
    const { key, cls, g } = KEYS[ki], st = phaseState(cls, g, time), on = 'ryg'.indexOf(st), left = redLeftOf(cls, g, time), arrow = arrowOn(cls, g, time);
    if (shown[key + 'l'] !== on) { shown[key + 'l'] = on; for (let k = 0; k < 3; k++) { tmpColor.set(k === on ? LAMP_ON[k] : LAMP_OFF[k]); for (const [m, n] of (lampSets[key][k] ?? [])) { m.setColorAt(n, tmpColor); m.instanceColor.needsUpdate = true; } } }
    const arrowState = (arrow ? 2 : 0) | (st === 'g' ? 1 : 0);
    if (arrowSets[key] && shown[key + 'a'] !== arrowState) {
      shown[key + 'a'] = arrowState;
      for (let phase = 0; phase < 2; phase++) {
        tmpColor.set(arrowState & (1 << phase) ? LAMP_ON[2] : LAMP_OFF[2]);
        for (const [mesh, index] of arrowSets[key][phase]) { mesh.setColorAt(index, tmpColor); mesh.instanceColor.needsUpdate = true; }
      }
    }
    // 車用號誌：紅燈倒數（左轉箭頭亮的時候不顯示）
    const cv = st === 'r' && !(arrow && arrowSets[key]?.[1].length) ? String(Math.ceil(left)) : '';
    if (shown[key + 'v'] !== cv) { shown[key + 'v'] = cv; const c = SLOTS[key].count; drawDigits(c, cv, '#ff4030', true); DIGIT_LAYERS.put(ki * 2, c); }
    // 行人號誌：橫越這條路的行人，在車子紅燈時是綠燈（最後 5 秒閃爍），其餘時間紅燈並倒數還要等多久
    const walkTime = walkLeftOf(cls, g, time), walk = walkTime > 0;
    const num = Math.ceil(walk ? walkTime : walkWaitOf(cls, g, time));
    const pv = (walk ? 'g' : 'r') + num;
    if (shown[key + 'p'] !== pv) { shown[key + 'p'] = pv; const c = SLOTS[key].ped; drawDigits(c, String(num), walk ? '#ffc400' : '#ff4030'); DIGIT_LAYERS.put(ki * 2 + 1, c); }   // 行人綠燈時的秒數是黃色（使用者）
    const blinkOff = walk && walkTime < 5 && (time * 2) % 1 < 0.5, [m0, m1] = FACES.man.ranges[key];
    { const want = walk ? 1 + Math.floor(time * (walkTime < 5 ? 8 : 4)) % 4 : 0; if (shown[key + 'm'] !== want) { shown[key + 'm'] = want; const c = FACES.man.cells; c.array.fill(want, m0, m1); c.needsUpdate = true; } }   // 綠燈的小人會走：四格一圈，每秒 4 格，最後幾秒每秒 8 格
    if (shown[key + 'b'] !== blinkOff) { shown[key + 'b'] = blinkOff; const m = FACES.man.mesh; tmpColor.setHex(blinkOff ? 0x202020 : 0xffffff); for (let n = m0; n < m1; n++) m.setColorAt(n, tmpColor); m.instanceColor.needsUpdate = true; }
  }
}
// ───────── 路線與站牌（依關卡重建）─────────
export const stops = [];   // 這一關的服務站（依站序），元素就是 PHYS 裡的實體站（buildRoute 填上站序、站名與候車人數）
export const PHYS = [];    // 所有一般關卡共用的實體站牌與停靠區（2026-12-08 #11 追蹤項 03）：setRouteLines 建一次，換關卡不重建；非本趟的站一樣看得到，但不在 stops 裡，不會觸發停靠、扣分或站序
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
// 站牌桿只到站牌下緣（2026-12-07 使用者：桿子從牌子上面凸出來）
// 候車亭：屋頂、柱子、長椅、站牌桿，合併成一個幾何體，所有站共用（站牌牌面與屋頂站名板每站不同，見 stopBoard）
const shelterGeo = boxGeo([
  [1.7, 0.15, 4.2, 0, 2.8, 0, 0x2a6fb5], [0.12, 2.6, 0.12, 0.7, 1.5, 1.95, 0x59636e], [0.12, 2.6, 0.12, 0.7, 1.5, -1.95, 0x59636e],
  [0.45, 0.1, 3, -0.4, 0.7, 0, 0x7a5a3a], [0.1, 2.15, 0.1, 0.6, 1.075, 3.2, 0x59636e],
].map((p) => { p[3] += SHELTER_X; return p; }));
const glassMat = lambert(0x9fc4dd, { transparent: true, opacity: 0.6 });
// 公車停靠區標線（2026-12-03 使用者）：靠人行道那邊不畫（停靠區前後都是紅色路緣線，見 markings.js curbRuns），其餘三邊白實線圍起來，前後兩條橫線畫到紅線，中間寫「公車停靠區」。
// 整塊畫在一張貼圖上、一個平面（每站只多一次繪製）。區域座標：+z 行駛方向、+x 車道那一側。停靠區中心離路緣 1.98（車道中心再往路緣 0.17，車道側的白線才不會壓到白虛線車道線，使用者），
// 車道側白線外緣離路緣 3.73（車道線在 3.83～3.97），靠路緣那邊到 x = BAY_X0（離路緣 0.23，蓋到紅線內緣 0.25）
const BAY_X0 = -1.75, BAY_X1 = 1.75, BAY_W = BAY_X1 - BAY_X0;
const bayGeo0 = new THREE.PlaneGeometry(BAY_W, BAY_L, 1, 12).rotateX(-Math.PI / 2).rotateY(Math.PI).translate((BAY_X0 + BAY_X1) / 2, 0.0025, 0);   // 轉 180 度：貼圖上方朝行駛方向、貼圖左邊是車道那一側
// 每一站複製一份，頂點照道路平面座標沿著停靠的半邊一個一個 warp 過去（跟路面標線一樣跟著路彎）
function bayGeoAt(st, grp) {
  const g = bayGeo0.clone(), pos = g.attributes.position, v = new THREE.Vector3();
  grp.updateMatrixWorld(true);
  for (let k = 0; k < pos.count; k++) {   // 區域 +x 是左邊（車道那一側），半邊的橫向是右邊為正
    const lat = st.lat - pos.getX(k), s = st.s + pos.getZ(k), P = st.half.P(s + bayShift(st, lat, s), lat), w = warp(P.x, P.z);   // 畫面上是長方形（前後橫線跟道路垂直，平面上是斜的）
    grp.worldToLocal(v.set(w.x, pos.getY(k), w.z)); pos.setXYZ(k, v.x, v.y, v.z);
  }
  return g;
}
const bayMat = basic(0xffffff, { map: canvasTex(128, Math.round(128 * BAY_L / BAY_W), (g) => {
  const W = 128, H = Math.round(128 * BAY_L / BAY_W), k = W / BAY_W, lw = 0.15 * k;
  g.fillStyle = '#e2e2e2';
  const xe = W;   // 橫線畫到貼圖邊（接上紅色路緣線）
  g.fillRect(0, 0, lw, H); g.fillRect(0, 0, xe, lw); g.fillRect(0, H - lw, xe, lw);   // 車道側的長邊、前後兩條橫線（右邊靠人行道不畫，是紅線）
  g.font = 'bold 96px "Microsoft JhengHei", "PingFang TC", "Noto Sans TC", sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  const chars = [...'公車停靠區'], step = (H - 4 * lw) / chars.length;   // 路面文字由遠到近排：第一個字在最遠（貼圖最上面），駕駛由上往下讀（2026-12-03 使用者：原本的字序不對），字本身拉長
  chars.forEach((c, i) => { g.save(); g.translate((lw + xe - 0.12 * k) / 2, 2 * lw + step * (i + 0.5)); g.scale(0.6, step / 104); g.fillText(c, 0, 4); g.restore(); });
}), transparent: true, depthWrite: false, ...markOffset(MARK_LAYER.bay) });

// 雙面看板（站牌、候車亭站名板、駕訓班項目牌）：一張貼圖切成幾塊，每塊貼在一個雙面矩形上，兩面都看得到正的字。
// faces：{ c: [x, y, z] 中心, n: [nx, nz] 水平法線, w, h, uv: [u0, v0, u1, v1], g 這一塊的半厚（不給用 gap） }；兩面離中心 g，桿子穿進牌子中間時 g 要比桿子半粗大至少 2 公分，方桿斜放還要算對角線。字的右方 U 滿足 U × 上 = 法線，所以 U = (nz, −nx)，背面反過來
export function boardGeo(faces, gap = 0.006) {
  const pos = [], uv = [], idx = [];
  for (const { c: [cx, cy, cz], n: [nx, nz], w, h, uv: [u0, v0, u1, v1], g = gap } of faces) {
    for (const s of [1, -1]) {
      const ux = nz * s, uz = -nx * s, ox = cx + nx * g * s, oz = cz + nz * g * s, b = pos.length / 3;
      for (const [a, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) pos.push(ox + ux * a * w / 2, cy + y * h / 2, oz + uz * a * w / 2);
      uv.push(u0, v0, u1, v0, u1, v1, u0, v1);
      idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}
export const pxUV = (x0, y0, x1, y1, W, H) => [x0 / W, 1 - y1 / H, x1 / W, 1 - y0 / H];   // 畫布上的像素範圍（y 向下）轉成 uv
const BOARD_FONT = '"Microsoft JhengHei", "PingFang TC", "Noto Sans TC", sans-serif';
// 公車站：照真實的樣子，路邊立站牌（牌面寫站名、下面是停靠路線），候車亭屋頂靠車道那一邊立一塊站名板（2026-12-07 使用者：以前站名是浮在空中的看板、會被大樓吃掉；畫面上已經有寫下一站，照真實做）。
// 一站一張 384×192 貼圖（上面 384×48 是屋頂站名板、下面 120×144 是站牌牌面），一個網格
const SIGN_W = 384, SIGN_H = 192, ROOF_PX = [0, 0, 384, 48], POLE_PX = [0, 48, 120, 192];
const ROUTES = ['12', '36', '207', '235', '306', '518', '605', '紅9'];
function stopBoard(name, idx, lines) {
  const cv = document.createElement('canvas'); cv.width = SIGN_W; cv.height = SIGN_H;
  const g = cv.getContext('2d', { willReadFrequently: true });
  {
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillStyle = '#1d5fa8'; g.fillRect(...ROOF_PX);   // 屋頂站名板：藍底白字
    g.fillStyle = '#fff'; g.font = 'bold 32px ' + BOARD_FONT; g.fillText(name, 192, 26, 360);
    const [x0, y0, x1, y1] = POLE_PX;   // 站牌：上面藍底站名，下面白底停靠路線
    g.fillStyle = '#f4f4f2'; g.fillRect(x0, y0, x1 - x0, y1 - y0);
    g.fillStyle = '#1d5fa8'; g.fillRect(x0, y0, x1 - x0, 46);
    g.fillStyle = '#fff'; g.font = 'bold 28px ' + BOARD_FONT; g.fillText(name, 60, y0 + 24, 110);
    for (let k = 0; k < 4; k++) {
      const r = lines[k] ?? ROUTES[(idx * 3 + k * 5) % ROUTES.length], y = y0 + 60 + k * 21;   // 先寫真的會停這站的路線（這一關的公車與其他關停同一站的），其餘是裝飾
      g.fillStyle = '#d23b2a'; g.fillRect(x0 + 8, y - 8, 36, 17);
      g.fillStyle = '#fff'; g.font = 'bold 13px ' + BOARD_FONT; g.fillText(r, x0 + 26, y + 1);
      g.fillStyle = '#9aa0a6'; g.fillRect(x0 + 52, y - 2, 58, 4);
    }
    g.strokeStyle = '#59636e'; g.lineWidth = 3; g.strokeRect(x0 + 1.5, y0 + 1.5, x1 - x0 - 3, y1 - y0 - 3);
  }
  // 站牌掛在站牌桿上（桿子在區域 x 0.6 + SHELTER_X、z 3.2，牌面朝行駛方向，坐在桿頂）；站名板立在屋頂靠車道那一邊、面向車道
  const geo = boardGeo([
    { c: [SHELTER_X + 0.6, 2.6, 3.2], n: [0, -1], w: 0.75, h: 0.9, uv: pxUV(...POLE_PX, SIGN_W, SIGN_H), g: 0.01 },   // 桿子只到牌子下緣，不會穿進牌面（2026-12-07 使用者：立牌不能有桿子穿出來的細黑條）
    { c: [SHELTER_X + 0.86, 3.15, 0], n: [1, 0], w: 4.0, h: 0.5, uv: pxUV(...ROOF_PX, SIGN_W, SIGN_H), g: 0.02 },   // 下緣 2.9 在屋頂頂面 2.875 上面，屋頂邊不會從牌面穿出來
  ], 0.06);
  geo.setAttribute('cellLayer', new THREE.Float32BufferAttribute(new Float32Array(geo.attributes.position.count).fill(idx), 1));
  return { geo, cell: { cv, g } };
}

// 依離公車的距離換候車人的細節（traffic.js 每 0.2 秒呼叫）
const FIG_LOD_D = 40;
export function lodStops(x, z) {
  for (const s of PHYS) {
    if (!s.figLod) continue;
    const d = Math.hypot(s.x - x, s.z - z), near = s.figMesh.geometry === s.figLod[0][0], want = s.figLod[d < (near ? FIG_LOD_D + 5 : FIG_LOD_D) ? 0 : 1];
    if (s.figMesh.geometry !== want[0]) { s.figMesh.geometry = want[0]; s.figCum = want[1]; updateFigs(s); }
  }
}
export const updateFigs = (s) => s.figMesh.geometry.setDrawRange(0, s.figCum[Math.max(0, Math.min(s.waiting, s.figCum.length - 1))]);   // 2026-12-02 渲染優化：一站的候車人併成一個網格，照人數只畫前面幾個人的頂點

// level: js/levels.js 的一筆關卡設定。route.halves：依序經過的半邊（js/roadnet.js 的 routeHalves），換關卡時換掉
export const route = { halves: [], via: [] };
// 各關的路線號碼（第幾關，同公車路線牌）與各站位置：站牌上寫會停這一站的路線（2026-12-07 使用者：至少要寫正在開的這一路，其他關停同一個位置的也要寫）
const lineSpots = [];
// 候車的人：幾種人群共用頂點資料，每站一個 BufferGeometry 包同一組 attribute（GPU 上只有一份），人數各自用 drawRange 控制。這些包裝不可 dispose（會把共用的 GPU 資料一起刪掉），實體站本來就常駐
const CROWDS = [], CROWD_KINDS = 6;
function crowdGeo(k) {
  if (!CROWDS[k]) {
    const parts = [], cum = [0], partsLo = [], cumLo = [0];   // 排成兩排；人數超過 FIGS 時只畫出 FIGS 個
    for (let i = 0; i < FIGS; i++) {
      const look = [pick(FIG_COLORS), pick(SKINS_W), pick(PANTS_W), pick(HAIRS_W)], g = standingFig(...look), gl = standingFig(...look, 0);
      const mx = new THREE.Matrix4().compose(new THREE.Vector3(SHELTER_X + (i % 2 ? -0.35 : 0.3) + rand(-0.1, 0.1), 0.2, -1.7 + Math.floor(i / 2) * 0.62), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, Math.PI / 2 + rand(-0.25, 0.25), 0)), new THREE.Vector3(1, 1, 1));   /* 臉朝區域 +x（車道那一側） */
      parts.push([g, mx]); cum.push(cum[i] + (g.index ? g.index.count : g.attributes.position.count));
      partsLo.push([gl, mx]); cumLo.push(cumLo[i] + gl.attributes.position.count);
    }
    // 一個人圓角版約 3300 個三角形，離公車 FIG_LOD_D 以外換成直角方塊版（約 130 個）
    CROWDS[k] = [[mergeParts(parts), cum], [mergeParts(partsLo), cumLo]];
  }
  const view = (g) => { const v = new THREE.BufferGeometry(); for (const n in g.attributes) v.setAttribute(n, g.attributes[n]); v.boundingSphere = g.boundingSphere; return v; };
  return CROWDS[k].map(([g, c]) => [view(g), c]);
}
// 實體站（位置在 markings.js stopLayout 算好）：同一個半邊、停靠區中心相距 30 m 內的各關站合成一站
const STOP_PARTS = { shelter: [], board: [], bay: [], cells: [] };
export function setRouteLines() {
  PHYS.push(...STOP_LAYOUT.phys);
  lineSpots.push(...STOP_LAYOUT.lines);
  PHYS.forEach(buildStop);
  // 站牌板：每站一張 384×192 的貼圖放進貼圖陣列的一層（取樣跟原本一張張的貼圖相同），頂點的 cellLayer 是站的編號
  const boards = new LayerTex(PHYS.length, SIGN_W, SIGN_H);
  STOP_PARTS.cells.forEach((c, k) => boards.put(k, c));
  for (const m of [new THREE.Mesh(mergeParts(STOP_PARTS.shelter), vcMat), new THREE.Mesh(mergeParts(STOP_PARTS.board), layerMat(boards)), new THREE.Mesh(mergeParts(STOP_PARTS.bay), bayMat)]) {
    m.userData.perfCat = '站牌';
    scene.add(m); cityObjs.push(m);
  }
  STOP_PARTS.cells.length = 0;
}
function buildStop(st, k) {
  const h = st.half, lat = bayLat(st);   // 停靠位置：外側車道中心再往路緣 0.17，車身右側離路緣約 0.7 公尺
  const P = h.P(st.s, lat), d = { x: P.tx, z: P.tz };
  Object.assign(st, { idx: -1, lat, d, r: rightOf(d), heading: Math.atan2(d.x, d.z), x: P.x, z: P.z, crowd: 1, max: 0, waiting: 0, regen: 0, figs: [] });   // x, z：停靠區中心（道路平面座標）
  const grp = new THREE.Group(), w = warp(st.x, st.z);
  grp.position.set(w.x, 0, w.z);
  grp.rotation.y = warpH(st.x, st.z, st.heading);   // 區域 +z = 行駛方向，區域 +x = 左邊（車道那一側），候車亭在 -x
  // #22：候車亭、站牌板、停靠區標線全城各併成一個網格（setRouteLines 最後建），每站只剩玻璃（透明，要逐站排序）與候車的人（人數各自變）
  grp.updateMatrixWorld(true);
  const M = grp.matrixWorld.clone(), board = stopBoard(st.name, k, st.lines.sort((a, b) => a - b));
  STOP_PARTS.shelter.push([shelterGeo, M]); STOP_PARTS.board.push([board.geo, M]); STOP_PARTS.bay.push([bayGeoAt(st, grp), M]); STOP_PARTS.cells.push(board.cell);
  box(grp, glassMat, 0.08, 2.1, 4, SHELTER_X - 0.75, 1.6, 0);
  st.zoneMat = basic(0xffd54a, { transparent: true, opacity: 0.25, depthWrite: false });   // 材質留著給 service.js 設透明度用，不畫
  st.figLod = crowdGeo(k % CROWD_KINDS);
  st.figMesh = new THREE.Mesh(st.figLod[0][0], vcMat); st.figCum = st.figLod[0][1]; grp.add(st.figMesh);
  grp.userData.perfCat = '站牌';   // 效能診斷分類用
  scene.add(grp); cityObjs.push(grp);
}
export function buildRoute(level) {
  stops.length = 0;
  route.via = level.via ?? [];
  route.halves = route.via.length ? routeHalves(route.via) : [];
  for (const p of PHYS) { p.idx = -1; p.waiting = Math.floor(rand(0, 4)); updateFigs(p); }   // 非本趟的站：幾個等別路車的人（不會增加、不上車）
  const ls = lineSpots.find((l) => l.L === level);
  ls?.spots.forEach(({ leg, phys: st }, idx) => {
    if (st.idx >= 0) throw Error(`同一關停同一個實體站兩次：${st.name}`);
    Object.assign(st, {
      idx, leg, name: level.names[idx],
      crowd: level.crowd, max: Math.round(12 * level.crowd),   // 這一站最多有幾個人在等
      waiting: Math.floor(rand(3, 10) * level.crowd), regen: rand(5, 11) / level.crowd,
    });
    stops.push(st);
    updateFigs(st);
  });
}
// 下一站的指示光柱
export const beam = new THREE.Mesh(
  new THREE.CylinderGeometry(1.3, 1.3, 50, 16, 1, true),
  basic(0x4dff9a, { transparent: true, opacity: 0.22, depthWrite: false, side: THREE.DoubleSide }),
);
beam.userData.perfCat = '站牌';   // 效能診斷分類用
scene.add(beam);