// 場景、城市（道路、標線、街廓，路網在 roadnet.js）、紅綠燈與行人號誌、路線與站牌
import * as THREE from '../lib/three.module.min.js';   // three 0.160.0 壓縮版（2026-12-04 換掉 1.2 MB 的未壓縮版，約 0.67 MB），直接放在版本庫裡，GitHub Pages 才載得到
import { buildHill, plantForest } from './hill-scene.js';
import { GATE, hillY, CITY_EAST, northCurb, walkBack, LOOP, arc } from './hill.js';
import { WORLD, curbBack, XWALK, STOP_LINE, EDGE, BAY_L, TYPES, warp, unwarp, warpH, rand, pick, rightOf, $, DEPOT } from './config.js';
import { NODES, EDGES, HALVES, BLOCKS, OUTLINE, ISLANDS, RB, ringPoints, EXT_LANE, blockAt, inPoly, offRoad, curbLat, signalKey, routeHalves, signalFace, protectedLeft, phaseState, arrowOn, arrowYellow, redLeftOf, walkLeftOf } from './roadnet.js';
import { app } from './state.js';
import { buildMarkings, stopLayout, CURB_COLOR, MARK_LAYER, markOffset, faceOffset, bayLat, bayShift, depotShift } from './markings.js';
import { body as collideBody, rect as collideRect, capsule as collideCapsule } from './collide.js';
import { LEVELS } from './levels.js';
import { paint, skyDome, asphalt, roadMaterial, pavementMaterial, sidewalk, seaSurface, groundUV, groundShade, bakeDaylight, canopy, foliage, branches } from './scenery.js';
import { LAMP_TILT, initSharedGlow, setSharedGlowSource, streetLampGlow, visorGlow } from './lamp-glow.js';
import { puddleSites } from './puddles.js';
import { bindEnvironment, setLampMap, glowing, trackShade, onEnvironment } from './environment.js';
import { lampSites, LAMP_R } from './street-lamps.js';
import { cityFacades, facadeMaterial } from './facades.js';
import { cellCull, attachCellCull, queueCellCull, flushCellCullBatch, trackInstances, prepareCells, initCells } from './cells.js';
import { indexGeometry } from './geometry-pack.js';
import { cacheGet, cachePut, createBlobPacker, unpackView, serializeGeometry, deserializeGeometry, packCellData, unpackCellData, isSeededRandom } from './geom-cache.js';
export { indexGeometry };

export { THREE };

// 手機很容易發燙，所以解析度不開太高（上限在 main.js 設定）
export const renderer = new THREE.WebGLRenderer({ canvas: $('c'), antialias: true, powerPreference: 'high-performance' });
initCells(renderer.getContext());
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
export const scene = new THREE.Scene();
scene.fog = new THREE.Fog(0xd4e2e6, 160, 520);
export const camera = new THREE.PerspectiveCamera(66, 1, 0.3, 520);   // 看到 520 公尺就好：霧在 520 公尺完全蓋住，再遠畫了也看不到（2026-12-04 效能，原本 700）
const hemi = new THREE.HemisphereLight(0xe5f1ff, 0x827b77, 1.55);
hemi.updateMatrixWorld(true); hemi.matrixAutoUpdate = false;
scene.add(hemi);
const sun = new THREE.DirectionalLight(0xffefd9, 1.9);
sun.position.set(120, 200, 60);
sun.updateMatrixWorld(true); sun.matrixAutoUpdate = false;
scene.add(sun);
bindEnvironment(scene, hemi, sun);

export function freezeStatic(obj) {
  obj.updateMatrixWorld(true);
  obj.traverse((o) => { o.matrixAutoUpdate = false; });
  return obj;
}
// 效能診斷（?performance=detail）分類用：把上次標記之後加進場景的物件標上類別，只是 userData 標籤，不影響繪製
let tagFrom = scene.children.length;
function tagNew(cat) { for (let i = tagFrom; i < scene.children.length; i++) scene.children[i].userData.perfCat ??= cat; tagFrom = scene.children.length; }

export const UNIT = new THREE.BoxGeometry(1, 1, 1);
// 樹幹：直徑 1、高 1 的八角圓柱（跟 UNIT 一樣用 sx、sy、sz 縮放；2026-12-08 使用者：樹根是長方體，要圓柱）。8 邊、不封底，每棵 16 個三角形（方塊 12 個）
const TRUNK = new THREE.CylinderGeometry(0.5, 0.5, 1, 8, 1, true);
const TRUNK_FAR = new THREE.CylinderGeometry(0.52, 0.52, 1, 5, 1, true);   // 林地深處的樹幹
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
  if (single) return trackInstances(instancedOne(geo, mat, items));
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
  freezeStatic(m);
  scene.add(m);
  return m;
}
// 全城的線段（含山坡路標線）併成一個網格，每個鏡頭只送視野內的格子（實例只能整批畫）
function markMesh(items, material, extraLists = null) {
  const P = FLAT.attributes.position, X = FLAT.index.array;
  let extraVerts = 0;
  if (extraLists) for (const list of extraLists) extraVerts += list.length / 6;
  const baseVerts = items.length * 4;
  const pos = new Float32Array((baseVerts + extraVerts) * 3);
  const col = material.vertexColors ? new Float32Array((baseVerts + extraVerts) * 3) : null;
  const idx = [], v = new THREE.Vector3();
  items.forEach((it, k) => {
    dummy.position.set(it.x, it.y, it.z); dummy.scale.set(it.sx, 1, it.sz); dummy.rotation.y = it.ry; dummy.updateMatrix();
    if (col) tmpColor.set(it.c);
    for (let i = 0; i < 4; i++) { v.fromBufferAttribute(P, i).applyMatrix4(dummy.matrix).toArray(pos, k * 12 + i * 3); if (col) tmpColor.toArray(col, k * 12 + i * 3); }
    for (const i of X) idx.push(k * 4 + i);
  });
  if (extraLists) {
    let vi = baseVerts;
    for (const list of extraLists) {
      for (let i = 0; i < list.length; i += 6) {
        const o = vi * 3;
        pos[o] = list[i]; pos[o + 1] = list[i + 1]; pos[o + 2] = list[i + 2];
        if (col) { col[o] = list[i + 3]; col[o + 1] = list[i + 4]; col[o + 2] = list[i + 5]; }
        idx.push(vi++);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  if (col) g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setIndex(idx);
  const m = new THREE.Mesh(g, material);
  m.frustumCulled = false;
  return freezeStatic(queueCellCull(m));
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
export const vcMatInst = lambert(0xffffff, { vertexColors: true });
// 3 槽多色染色材質（車流車身／騎士外套／安全帽；行人上衣／膚色／頭髮）：單一著色器批量繪製所有配色，零額外繪製呼叫
function makeMultiTintMat(slots) {
  const m = lambert(0xffffff, { vertexColors: true });
  m.customProgramCacheKey = () => 'multiTint_' + slots;
  const attrs = slots === 4
    ? 'attribute float aTint;\nattribute vec3 aC0;\nattribute vec3 aC1;\nattribute vec3 aC2;\nattribute vec3 aC3;\n'
    : 'attribute float aTint;\nattribute vec3 aC0;\nattribute vec3 aC1;\nattribute vec3 aC2;\n';
  // aTint 加 10 只給拿傘的人、加 20 只給雨衣的人（rain-gear.js）；aC0 的紅色值加 2 代表雨衣
  const decode = 'bool coat = aC0.x > 1.5, hidden = false; vec3 c0 = coat ? vec3(aC0.x - 2.0, aC0.yz) : aC0; float tint = aTint;\nif (tint > 15.0) { tint -= 20.0; hidden = !coat; } else if (tint > 5.0) { tint -= 10.0; hidden = coat; }\n';
  const pickTint = decode + (slots === 4
    ? 'if (tint > 3.5) vColor.rgb *= aC3; else if (tint > 2.5) vColor.rgb *= aC2; else if (tint > 1.5) vColor.rgb *= aC1; else if (tint > 0.5) vColor.rgb *= c0;'
    : 'if (tint > 2.5) vColor.rgb *= aC2; else if (tint > 1.5) vColor.rgb *= aC1; else if (tint > 0.5) vColor.rgb *= c0;');
  m.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\n' + attrs)
      .replace('#include <color_vertex>', '#include <color_vertex>\n' + pickTint)
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nif (hidden) transformed = vec3(0.0);');
  };
  return m;
}
export const multiTintMat = makeMultiTintMat(3);
export const multiTintMat4 = makeMultiTintMat(4);

// 來源都是已經展開的連續頂點陣列，整段複製，避免逐個分量呼叫 getter。
function joinParts(list) {
  const out = new THREE.BufferGeometry(), total = list.reduce((s, g) => s + g.attributes.position.count, 0);
  for (const k in list[0].attributes) {
    const n = list[0].attributes[k].itemSize;
    if (!list.every(g => g.attributes[k]?.itemSize === n)) continue;
    const arr = new Float32Array(total * n);
    let offset = 0;
    for (const g of list) {
      const src = g.attributes[k].array;
      arr.set(src, offset); offset += src.length;
    }
    out.setAttribute(k, new THREE.BufferAttribute(arr, n));
  }
  for (const g of list) g.dispose();
  return out;
}
/* 2026-12-02 渲染優化：把一組「不會動」的模型（停著的車）裡的網格依材質合併成少數幾個。每個網格每格畫面都要單獨畫一次（draw call），
   一台車原本八、九十個網格。不透明、沒貼圖、單面或雙面的 Lambert 材質全部把顏色烘進頂點色、併成一個 vcMat 網格；其他材質（玻璃、路線牌貼圖等）同材質的才合併。
   看不見的網格（例如沒亮的燈）留著不動。回傳合併後的網格數 */
// mergeParts：幾個幾何合併成一個（各自先套 matrix；鏡像的三角形會反過來）。同一種車共用的窗框、玻璃、後照鏡用它併成一份（2026-12-02 渲染優化）
export function mergeParts(items) {
  const list = items.map(([geo, mat]) => { const g = geo.index ? geo.toNonIndexed() : geo.clone(); if (mat) { g.applyMatrix4(mat); if (mat.determinant() < 0) for (const k in g.attributes) { const at = g.attributes[k], n = at.itemSize, ar = at.array; for (let t = 0; t + 2 < at.count; t += 3) for (let c = 0; c < n; c++) { const p1 = (t + 1) * n + c, p2 = (t + 2) * n + c, v = ar[p1]; ar[p1] = ar[p2]; ar[p2] = v; } } } if (!g.attributes.normal) g.computeVertexNormals(); return g; });
  const out = joinParts(list);
  out.computeBoundingSphere();
  return out;
}
// 台灣常見的路燈：鍍鋅錐形燈桿，頂端彎成一路往上的弧形燈臂，末端仰約 10 度（使用者給的實景照片），接扁平的 LED 燈具；桿底有底座與維修門。原點在桿底，+z 朝馬路
const LAMP_DROP = 0.12;   // 燈臂末端比標稱燈高低多少
function streetLampGeo(h, arm) {
  const pos = [], col = [], round = [], c = new THREE.Color(), STEEL = 0x9aa1a5, DARK = 0x565d62;
  const quad = (p, q, r, s, hex) => { pos.push(...p, ...q, ...r, ...p, ...r, ...s); c.setHex(hex); for (let i = 0; i < 6; i++) col.push(c.r, c.g, c.b); };
  // 沿 yz 平面的中心線拉出圓管，法線朝半徑方向，看不出分節。path：[y, z, 半徑]
  const tube = (path, sides, hex) => {
    const rings = path.map(([y, z, r], i) => {
      const a = path[Math.max(0, i - 1)], b = path[Math.min(path.length - 1, i + 1)], l = Math.hypot(b[0] - a[0], b[1] - a[1]), ty = (b[0] - a[0]) / l, tz = (b[1] - a[1]) / l;
      return Array.from({ length: sides + 1 }, (_, k) => { const t = k / sides * 2 * Math.PI, n = [Math.cos(t), -Math.sin(t) * tz, Math.sin(t) * ty]; return { p: [r * n[0], y + r * n[1], z + r * n[2]], n }; });
    });
    for (let i = 1; i < rings.length; i++) for (let k = 0; k < sides; k++) {
      const v = [rings[i - 1][k + 1], rings[i - 1][k], rings[i][k], rings[i][k + 1]];
      round.push([pos.length, [v[0], v[1], v[2], v[0], v[2], v[3]].flatMap((o) => o.n)]);
      quad(...v.map((o) => o.p), hex);
    }
  };
  const cs = Math.cos(LAMP_TILT), sn = Math.sin(LAMP_TILT), top = h - LAMP_DROP, bend = arm * 0.75, knee = top - arm * sn / cs;
  const path = [[-1.2, 0, 0.1], [top - bend, 0, 0.068]];
  for (let i = 1; i <= 12; i++) { const t = i / 12, u = 1 - t; path.push([u * u * (top - bend) + 2 * u * t * knee + t * t * top, t * t * arm, 0.068 - 0.026 * t]); }
  tube(path, 8, STEEL);
  tube([[-0.3, 0, 0.125], [0.26, 0, 0.125], [0.32, 0, 0.09]], 8, DARK);
  // 六面體：f(x, y, z) 可把單位方塊拉成斜的
  const box = (f, hex) => {
    const faces = [[1, -1, -1, 1, 1, -1, 1, 1, 1, 1, -1, 1], [-1, -1, 1, -1, 1, 1, -1, 1, -1, -1, -1, -1], [-1, 1, -1, -1, 1, 1, 1, 1, 1, 1, 1, -1],
      [-1, -1, 1, -1, -1, -1, 1, -1, -1, 1, -1, 1], [-1, -1, 1, 1, -1, 1, 1, 1, 1, -1, 1, 1], [1, -1, -1, -1, -1, -1, -1, 1, -1, 1, 1, -1]];
    for (const p of faces) quad(f(p[0], p[1], p[2]), f(p[3], p[4], p[5]), f(p[6], p[7], p[8]), f(p[9], p[10], p[11]), hex);
  };
  // 燈具：靠桿側窄而厚（電源盒），往前變寬變薄；底面是淺色透鏡
  const head = (x, y, z) => [x, top + y * cs + z * sn, arm + z * cs - y * sn];
  box((x, y, z) => head(x * 0.075, y * 0.055, 0.02 + z * 0.13), DARK);
  box((x, y, z) => head(x * (z < 0 ? 0.12 : 0.175), y > 0 ? (z < 0 ? 0.06 : 0.025) : -0.035, 0.42 + z * 0.29), 0x7d858a);
  box((x, y, z) => head(x * 0.135, -0.043 + y * 0.008, 0.44 + z * 0.22), 0xffffff);
  box((x, y, z) => [x * 0.05, 0.85 + y * 0.15, -0.092 + z * 0.012], DARK);   // 維修門，朝人行道
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.computeVertexNormals();
  for (const [at, n] of round) g.attributes.normal.array.set(n, at);
  return g;
}
export function bakeDoubleSide(g) {
  const p = g.attributes.position.array, nr = g.attributes.normal.array, cl = g.attributes.color?.array;
  const len = p.length, np = new Float32Array(len * 2), nn = new Float32Array(len * 2), nc = cl ? new Float32Array(len * 2) : null;
  np.set(p, 0); nn.set(nr, 0); if (nc) nc.set(cl, 0);
  for (let i = 0; i < len; i += 9) {
    const o = len + i;
    np[o] = p[i]; np[o + 1] = p[i + 1]; np[o + 2] = p[i + 2];
    np[o + 3] = p[i + 6]; np[o + 4] = p[i + 7]; np[o + 5] = p[i + 8];
    np[o + 6] = p[i + 3]; np[o + 7] = p[i + 4]; np[o + 8] = p[i + 5];
    nn[o] = -nr[i]; nn[o + 1] = -nr[i + 1]; nn[o + 2] = -nr[i + 2];
    nn[o + 3] = -nr[i + 6]; nn[o + 4] = -nr[i + 7]; nn[o + 5] = -nr[i + 8];
    nn[o + 6] = -nr[i + 3]; nn[o + 7] = -nr[i + 4]; nn[o + 8] = -nr[i + 5];
    if (nc) {
      nc[o] = cl[i]; nc[o + 1] = cl[i + 1]; nc[o + 2] = cl[i + 2];
      nc[o + 3] = cl[i + 6]; nc[o + 4] = cl[i + 7]; nc[o + 5] = cl[i + 8];
      nc[o + 6] = cl[i + 3]; nc[o + 7] = cl[i + 4]; nc[o + 8] = cl[i + 5];
    }
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(np, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nn, 3));
  if (nc) out.setAttribute('color', new THREE.BufferAttribute(nc, 3));
  g.dispose();
  return out;
}
// accept：只合併它回傳 true 的網格（例如玩家的公車只併車身上不會動的零件）
export function mergeStatic(root, accept = null) {
  root.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(root.matrixWorld).invert(), M = new THREE.Matrix4(), groups = new Map(), victims = [];
  root.traverse((o) => {
    if (!o.isMesh || o.isInstancedMesh || o.isSkinnedMesh || o === root || Array.isArray(o.material)) return;
    if (accept && !accept(o)) return;
    for (let p = o; p && p !== root; p = p.parent) if (!p.visible) return;
    const m = o.material, bake = m.isMeshLambertMaterial && !m.map && !m.transparent && (m.side === THREE.FrontSide || m.side === THREE.DoubleSide) && !m.emissiveMap;
    const key = bake ? 'vc' : m.uuid + '|' + o.renderOrder;
    let g = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone();
    M.multiplyMatrices(inv, o.matrixWorld); g.applyMatrix4(M);
    if (M.determinant() < 0) for (const k in g.attributes) { const at = g.attributes[k], n = at.itemSize, ar = at.array; for (let t = 0; t + 2 < at.count; t += 3) for (let c = 0; c < n; c++) { const p1 = (t + 1) * n + c, p2 = (t + 2) * n + c, v = ar[p1]; ar[p1] = ar[p2]; ar[p2] = v; } }   // 鏡像（scale −1）的三角形要反過來，不然單面材質會看不到
    if (!g.attributes.normal || m.flatShading) g.computeVertexNormals();
    if (bake) {
      const n = g.attributes.position.count, col = new Float32Array(n * 3), src = m.vertexColors ? g.attributes.color : null;
      const cr = m.color.r, cg = m.color.g, cb = m.color.b;
      if (src) {
        const sa = src.array;
        if (!src.isInterleavedBufferAttribute && sa.length >= n * 3) {
          for (let k = 0, j = 0; k < n; k++, j += 3) { col[j] = sa[j] * cr; col[j + 1] = sa[j + 1] * cg; col[j + 2] = sa[j + 2] * cb; }
        } else {
          for (let k = 0, j = 0; k < n; k++, j += 3) { col[j] = src.getX(k) * cr; col[j + 1] = src.getY(k) * cg; col[j + 2] = src.getZ(k) * cb; }
        }
      } else {
        for (let k = 0, j = 0; k < n; k++, j += 3) { col[j] = cr; col[j + 1] = cg; col[j + 2] = cb; }
      }
      const ng = new THREE.BufferGeometry().setAttribute('position', g.attributes.position).setAttribute('normal', g.attributes.normal).setAttribute('color', new THREE.BufferAttribute(col, 3));
      g.dispose();
      g = m.side === THREE.DoubleSide ? bakeDoubleSide(ng) : ng;
    }
    if (!groups.has(key)) groups.set(key, { mat: bake ? vcMat : m, ro: o.renderOrder, list: [] });
    groups.get(key).list.push(g); victims.push(o);
  });
  for (const o of victims) o.parent.remove(o);
  let made = 0;
  for (const { mat, ro, list } of groups.values()) {
    const out = indexGeometry(joinParts(list));
    out.computeBoundingSphere();
    out.userData.merged = true;   // 模型全部組好後，packMerged 只壓縮這種不再被拆改的網格
    const mm = new THREE.Mesh(out, mat); mm.renderOrder = ro; root.add(mm); made++;
  }
  return made;
}
// 透明的雙面材質，Three.js 每次繪製都會把 side 改成背面再改成正面，每格重查兩次著色器設定。
// 模型合併完成後改掛固定的背面、正面兩個材質，同樣先畫背面再畫正面，畫面不變。
const sidePairs = new Map();
export function fixGlassSides(root) {
  root.traverse((o) => {
    const m = o.material;
    if (!o.isMesh || !m?.transparent || m.side !== THREE.DoubleSide || m.forceSinglePass) return;
    const g = o.geometry;
    if (g.groups.length && !g.userData.bothSides) return;
    const key = m.uuid + (o.isInstancedMesh ? 'i' : '');   // 實例與一般網格的著色器不同，不共用材質
    let pair = sidePairs.get(key);
    if (!pair) {
      pair = [THREE.BackSide, THREE.FrontSide].map((side) => { const c = m.clone(); c.onBeforeCompile = m.onBeforeCompile; c.customProgramCacheKey = m.customProgramCacheKey; c.side = side; return c; });
      sidePairs.set(key, pair);
    }
    if (!g.groups.length) { g.addGroup(0, Infinity, 0); g.addGroup(0, Infinity, 1); g.userData.bothSides = true; }
    o.material = pair;
  });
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
export const winMatIn = basic(0xffffff, { map: new THREE.CanvasTexture(winCv2), transparent: true, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true });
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
export const passengerHead = (x,y,z,skin,hair=0x2a2018) => [
  [0.24,0.26,0.24,x,y,z,skin,0.117],
  [0.27,0.12,0.27,x,y+0.1,z-0.012,hair,0.06],
  ...eyes(x,y+0.02,z),
  [0.115,0.116,0.11,x,y-0.135,z,skin,0.034],
];
export const person = (x, y0, z, shirt, skin = 0xe0b48f) => [[0.419, 0.6, 0.26, x, y0 + 0.4, z, shirt, 0.099], ...passengerHead(x,y0+0.86,z,skin),
  ...[-1,1].flatMap(s => [
    [0.097,0.093,0.114,x+s*0.166,y0+0.274,z+0.295,skin,0.044],
    [0.147,0.092,0.227,x+s*0.1,y0-0.319,z+0.457,0x20252b,0.039],
  ]),
  [0.15, 0.13, 0.42, x - 0.1, y0 + 0.14, z + 0.22, 0x2b3a55, 0.05], [0.15, 0.13, 0.42, x + 0.1, y0 + 0.14, z + 0.22, 0x2b3a55, 0.05], [0.14, 0.466, 0.14, x - 0.1, y0 - 0.093, z + 0.42, 0x2b3a55, 0.04], [0.14, 0.466, 0.14, x + 0.1, y0 - 0.093, z + 0.42, 0x2b3a55, 0.04]];
export const sitter = (x, y0, z, shirt, skin = 0xe0b48f, dir = 1) => [[0.5, 0.1, 0.5, x, y0 + 0.05, z, 0x1c2128], [0.5, 0.6, 0.1, x, y0 + 0.4, z - 0.28 * dir, 0x1c2128], [0.44, 0.6, 0.26, x, y0 + 0.4, z, shirt, 0.04], [0.24, 0.26, 0.24, x, y0 + 0.88, z, skin, 0.12], [0.27, 0.1, 0.27, x, y0 + 1.02, z - 0.01 * dir, 0x2a2018, 0.05], ...eyes(x, y0 + 0.9, z, dir),
  [0.09, 0.4, 0.09, x - 0.26, y0 + 0.4, z + 0.04 * dir, shirt, 0.03], [0.09, 0.4, 0.09, x + 0.26, y0 + 0.4, z + 0.04 * dir, shirt, 0.03]];   // dir：面向 +z 是 1、面向 -z 是 -1
const boxTpl = UNIT.toNonIndexed();
// 圓角方塊：零件第 8 個欄位給圓角半徑 r（公尺）。把方塊表面的點夾進「縮小 r 的內盒」再沿外推 r，邊與角就是圓的（半徑 = 半邊長時是球／膠囊）
const rbCache = new Map();
// 人物圓角直接分成平面、圓柱邊與球面八分體。相鄰區塊共用法線，
// 半徑接近半寬時把極窄的平面收進圓弧，保留零件外徑，避免重疊面。
function figurePart([w,h,d,,,,,radius], walking) {
  if (!radius) return null;
  const small = radius < 0.04 || (radius < 0.05 && h > 0.12);
  const steps = radius > 0.11 ? (walking ? 3 : 5) : walking ? (small ? 1 : 2) : 3;
  const key = 'fig:'+ [w,h,d,radius,steps];
  if (rbCache.has(key)) return rbCache.get(key);
  const half = [w/2,h/2,d/2], r = Math.min(radius,...half);
  const core = half.map(v => r < 0.02 || v-r <= Math.min(0.012,r*0.26) ? 0 : v-r);
  const pos = [], nor = [];
  function vertex(sign, weights) {
    const len = Math.hypot(...weights);
    const normal = weights.map((v,i)=>v*sign[i]/len);
    return [normal.map((v,i)=>sign[i]*core[i]+v*(half[i]-core[i])),normal];
  }
  function tri(a,b,c) {
    const ab = b[0].map((v,i)=>v-a[0][i]), ac = c[0].map((v,i)=>v-a[0][i]);
    const dot = a[1].reduce((sum,v,i)=>sum+v*(ab[(i+1)%3]*ac[(i+2)%3]-ab[(i+2)%3]*ac[(i+1)%3]),0);
    for (const [p,n] of dot>0 ? [a,b,c] : [a,c,b]) { pos.push(...p); nor.push(...n); }
  }
  const quad = (a,b,c,d) => { tri(a,b,c); tri(a,c,d); };
  for (const x of [-1,1]) for (const y of [-1,1]) for (const z of [-1,1]) {
    const sign = [x,y,z];
    const point = (i,j)=>vertex(sign,[i,j,steps-i-j]);
    for (let i=0;i<steps;i++) for (let j=0;j<steps-i;j++) {
      const a=point(i,j), b=point(i+1,j), c=point(i,j+1);
      if (steps===1) {
        const mid = vertex(sign,[1,1,1]);
        tri(a,b,mid); tri(b,c,mid); tri(c,a,mid);
      } else tri(a,b,c);
      if (i+j+1<steps) tri(b,c,point(i+1,j+1));
    }
    for (let axis=0;axis<3;axis++) {
      const u=(axis+1)%3, v=(axis+2)%3;
      if (sign[axis]>0 && core[axis]) {
        const edge = (s,t)=>{
          const side=sign.slice(), n=[0,0,0];
          side[axis]=s; n[u]=t; n[v]=steps-t;
          return vertex(side,n);
        };
        for (let k=0;k<steps;k++) quad(edge(-1,k),edge(1,k),edge(1,k+1),edge(-1,k+1));
      }
      if (sign[u]>0 && sign[v]>0 && core[u] && core[v]) {
        const face = (i,j)=>{
          const side=sign.slice(), n=[0,0,0];
          side[u]=i; side[v]=j; n[axis]=1;
          return vertex(side,n);
        };
        quad(face(-1,-1),face(1,-1),face(1,1),face(-1,1));
      }
    }
  }
  const out = {pos:Float32Array.from(pos),nor:Float32Array.from(nor)};
  rbCache.set(key,out);
  return out;
}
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
    const grid = ticks[u].map((_, i) => ticks[v].map((_, j) => P(i, j)));
    const order = sg > 0 ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2];
    for (let i = 0; i + 1 < ticks[u].length; i++) for (let j = 0; j + 1 < ticks[v].length; j++) {
      const q = [grid[i][j], grid[i + 1][j], grid[i + 1][j + 1], grid[i][j + 1]];
      for (const k of order) { pos.push(...q[k][0]); nor.push(...q[k][1]); }
    }
  }
  out = { pos: Float32Array.from(pos), nor: Float32Array.from(nor) }; rbCache.set(key, out); return out;
}
// detail：2 = 完整圓角（每個圓角方塊約 300 個三角形）；1 = 圓角只切一刀（約 108 個，小東西、遠處用）；0 = 不倒圓角（12 個，遠處的車用）。2026-12-04 效能：車流與候車人遠處換成低細節
export function boxGeo(parts, detail = 2) {
  const P = boxTpl.attributes.position.array, Nm = boxTpl.attributes.normal.array, n = P.length;
  const rp = typeof detail === 'function' ? parts.map(p=>detail(p)) : parts.map((p) => (p[7] > 0 && detail > 0 ? roundedPart(p[0], p[1], p[2], p[7], p[8] || '', detail) : null));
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
// 支援每個零件指定第 10 欄（索引 9）的染色槽位 aTint（0=原色，1=aC0，2=aC1，3=aC2）
export function boxGeoTint(parts, detail = 2) {
  const P = boxTpl.attributes.position.array, Nm = boxTpl.attributes.normal.array, n = P.length;
  const rp = typeof detail === 'function' ? parts.map(p=>detail(p)) : parts.map((p) => (p[7] > 0 && detail > 0 ? roundedPart(p[0], p[1], p[2], p[7], p[8] || '', detail) : null));
  const total = parts.reduce((t, p, k) => t + (rp[k] ? rp[k].pos.length : n), 0);
  const pos = new Float32Array(total), nor = new Float32Array(total), col = new Float32Array(total), tint = new Float32Array(total / 3);
  let o = 0;
  parts.forEach((part, k) => {
    const [sx, sy, sz, x, y, z, c] = part, slot = part[9] || 0;
    tmpColor.set(slot ? 0xffffff : c);
    if (rp[k]) {
      const { pos: rpos, nor: rnor } = rp[k];
      for (let i = 0; i < rpos.length; i += 3, o += 3) {
        pos[o] = rpos[i] + x; pos[o + 1] = rpos[i + 1] + y; pos[o + 2] = rpos[i + 2] + z;
        nor[o] = rnor[i]; nor[o + 1] = rnor[i + 1]; nor[o + 2] = rnor[i + 2];
        col[o] = tmpColor.r; col[o + 1] = tmpColor.g; col[o + 2] = tmpColor.b;
        tint[o / 3] = slot;
      }
      return;
    }
    for (let i = 0; i < n; i += 3, o += 3) {
      pos[o] = P[i] * sx + x; pos[o + 1] = P[i + 1] * sy + y; pos[o + 2] = P[i + 2] * sz + z;
      nor[o] = Nm[i]; nor[o + 1] = Nm[i + 1]; nor[o + 2] = Nm[i + 2];
      col[o] = tmpColor.r; col[o + 1] = tmpColor.g; col[o + 2] = tmpColor.b;
      tint[o / 3] = slot;
    }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setAttribute('aTint', new THREE.BufferAttribute(tint, 1));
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
export function hoodGeo(w, h, d, t = 0.025, r = 0.05, curveSegments = 4) {
  const s = new THREE.Shape(), x = w / 2, y = h / 2, xi = x - t, yi = y - t, ri = Math.max(0.005, r - t);
  s.moveTo(-x, -y); s.lineTo(-x, y - r); s.absarc(-x + r, y - r, r, Math.PI, Math.PI / 2, true); s.lineTo(x - r, y); s.absarc(x - r, y - r, r, Math.PI / 2, 0, true); s.lineTo(x, -y);
  s.lineTo(xi, -y); s.lineTo(xi, yi - ri); s.absarc(xi - ri, yi - ri, ri, 0, Math.PI / 2, false); s.lineTo(-xi + ri, yi); s.absarc(-xi + ri, yi - ri, ri, Math.PI / 2, Math.PI, false); s.lineTo(-xi, -y); s.closePath();
  return new THREE.ExtrudeGeometry(s, { depth: d, bevelEnabled: false, curveSegments });
}
export function roundRect(g, x, y, w, h, r) {
  g.beginPath();
  if (g.roundRect) g.roundRect(x, y, w, h, r); else g.rect(x, y, w, h);
}
function canvasTex(w, h, draw, k = 1) {   // k：解析度倍數（畫的時候還是用 w×h 的座標）
  const tex = paint(w, h, draw, k);
  tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return tex;
}

// ───────── 城市 ─────────
// 路網在 js/roadnet.js（道路平面座標）；這裡把它畫出來，每個點經過 warp 轉成世界座標
// 固定的柱子（路口的號誌桿、公園的樹；道路平面座標，半徑 r 公尺）：車輛移動時當障礙物避開（traffic.js），玩家開過去會撞到（bus.js）
export const OBSTACLES = [];
// 樓（世界座標的中心與朝向、半寬 hw、半長 hl）：公車開上人行道時，依和畫面相同的輪廓擋住（bus.js）。
export const BUILDINGS = [];
// 道路平面上的一條線段（a → b），切成小段後各自擺到世界座標
function seg(list, ax, az, bx, bz, wid, y = 0.012) {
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
const NOSE = { R: 0.04, TOP: 2.1, S: 0.33 };
const noseDots = (visit) => { for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) visit((i - j) * NOSE.S * 0.33, (i + j) * NOSE.S * 0.33); };   // 九個黃點排成菱形（方格轉 45 度）
// 反光標誌立在鼻端往內 1 公尺、島的中線上，牌面朝 fx、fz
function eachNose(isl, visit) {
  for (const [on, sN, dir] of [[isl.nose0, isl.s0, -1], [isl.nose1, isl.s1, 1]]) if (on) {
    const sm = sN - dir * 1, p = isl.edge.line.at(sm, (isl.right(sm) - isl.left(sm)) / 2);
    visit(p.x, p.z, p.tx * dir, p.tz * dir);
  }
}
// 天色暗時疊在黃點上的反光面：平常六成亮，被路燈或公車車燈照到時更亮。不進城市快取，白天不畫
function noseReflectors() {
  const pos = [], { R, TOP, S } = NOSE, cy = TOP + S * 0.9, d = 0.06;
  for (const isl of ISLANDS) eachNose(isl, (x, z, fx, fz) => {
    const W = warp(x, z, {}), F = warp(x + fx, z + fz, {}), l = Math.hypot(F.x - W.x, F.z - W.z), f = [(F.x - W.x) / l, (F.z - W.z) / l], r = [f[1], -f[0]];
    noseDots((a, b) => {
      const at = (da, db) => [W.x + r[0] * (a + da) + f[0] * (R + 0.026), cy + b + db, W.z + r[1] * (a + da) + f[1] * (R + 0.026)];
      const A = at(0, -d), B = at(d, 0), C = at(0, d), D = at(-d, 0);
      pos.push(...A, ...B, ...C, ...A, ...C, ...D);
    });
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  const mesh = freezeStatic(new THREE.Mesh(g, glowing(basic(0xffd21f), 0.6)));
  mesh.name = 'noseReflectors';
  return mesh;
}
function noseMarker(x, z, fx, fz) {
  const pos = [], col = [], { R, TOP, S } = NOSE;
  const tri = (a, b, c, k) => { for (const v of [a, b, c]) { pos.push(v[0], v[1], v[2]); col.push(k.r, k.g, k.b); } };
  const q = (a, b, c, d, k) => { tri(a, b, c, k); tri(a, c, d, k); };
  const W = warp(x, z), F = warp(x + fx, z + fz), ux = F.x - W.x, uz = F.z - W.z, ul = Math.hypot(ux, uz), f = [ux / ul, uz / ul], r = [f[1], -f[0]];   // r 取這個方向，四邊形照下面的順序正面才朝外、牌面朝 f
  // 桿子：圓柱（10 面）、每 0.3 公尺換色，一直伸到牌子中心後面、頂端加蓋，牌子像鎖在桿子上（2026-12-09 使用者：原本四面方柱、頂端沒蓋又停在牌子下緣，從上面看是空的）
  const cy = TOP + S * 0.9, N = 10, P = (k, yy) => { const t = k / N * Math.PI * 2, c = Math.cos(t) * R, sn = Math.sin(t) * R; return [W.x + f[0] * c + r[0] * sn, yy, W.z + f[1] * c + r[1] * sn]; };
  OBSTACLES.push({x,z,r:S+.06,name:'撞到反光牌',collision:collideBody([
    collideRect(R,R,R,.2,cy),
    // 菱形牌分層，四角不多擋
    ...Array.from({length:6},(_,i)=>{const a=(i-3)*S/3,b=a+S/3;return collideRect(S-Math.min(Math.abs(a),Math.abs(b))-S/6,.01,0,cy+a,cy+b,0,R+.012);}),
  ],W.x,W.z,Math.atan2(f[0],f[1]))});
  for (let y = 0.2, k = 0; y < cy - 1e-6; y += 0.3, k++) {
    const y1 = Math.min(cy, y + 0.3), c = k % 2 ? CURB_BLACK : CURB_YELLOW;
    for (let i = 0; i < N; i++) q(P(i, y), P(i + 1, y), P(i + 1, y1), P(i, y1), c);
  }
  { const k = Math.floor((cy - 0.2 - 1e-6) / 0.3), c = k % 2 ? CURB_BLACK : CURB_YELLOW;   // 頂蓋跟最上面那段同色
    for (let i = 0; i < N; i++) tri([W.x, cy, W.z], P(i, cy), P(i + 1, cy), c); }
  const at = (a, b, off) => [W.x + r[0] * a + f[0] * off, cy + b, W.z + r[1] * a + f[1] * off];
  q(at(0, -S, R + 0.01), at(S, 0, R + 0.01), at(0, S, R + 0.01), at(-S, 0, R + 0.01), CURB_BLACK);   // 正面
  q(at(0, -S, R + 0.005), at(-S, 0, R + 0.005), at(0, S, R + 0.005), at(S, 0, R + 0.005), new THREE.Color(0x8a8a86));   // 背面（金屬灰）
  const d = 0.055;
  noseDots((a, b) => q(at(a, b - d, R + 0.02), at(a + d, b, R + 0.02), at(a, b + d, R + 0.02), at(a - d, b, R + 0.02), CURB_YELLOW));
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
// 內外兩圈共用接縫。牆腳、分隔柱、壓頂各只畫一次，避免低角度深度衝突。
export function wallGeometry(inner,outer,project,kind='school') {
  const city=kind==='city', depot=kind==='depot';
  const pos=[], colors=[], rgb=new THREE.Color();
  function quad(a,b,c,d,color) {
    rgb.setHex(color);
    for(const pt of [a,b,c,a,c,d]) {
      pos.push(...pt);
      colors.push(rgb.r,rgb.g,rgb.b);
    }
  }
  const mix=([x,z],[u,v],t)=>[x+(u-x)*t,z+(v-z)*t];
  const at=([x,z],y)=>[x,y,z];
  const face=(v,w,lo,hi,col)=>quad(at(v,lo),at(v,hi),at(w,hi),at(w,lo),col);
  for(let i=0;i<inner.length-(depot||city?1:0);i++) {
    const j=(i+1)%inner.length;
    const len=Math.hypot(inner[j][0]-inner[i][0],inner[j][1]-inner[i][1]);
    if(len<.001)continue;
    const solid=depot && DEPOT.walls[i].x>DEPOT.xc+5 && DEPOT.walls[i].z<DEPOT.z0+15;
    const metal=depot&&!solid, height=depot?2.39:1.60;
    const foot=depot ? .52 : .32, cap=height-.10;
    const trim=metal?0x426953:solid?0x83867c:0x496363;
    const panel=metal?0x79a58a:solid?0xaaa797:0xc6c1b1;
    const line=metal?0x629175:solid?0x949183:0x938e82;
    const count=Math.max(1,Math.round(len/(depot ? 2.4 : 4)));
    const gap=Math.min(.28,(metal ? .14 : solid ? .16 : .22)*count/len);
    const a0=project(...inner[i]), b0=project(...inner[j]), c0=project(...outer[j]), d0=project(...outer[i]);
    if (city) {
      // 碰撞體內面貼齊投影後的牆段，保留轉角並沿東側閉合。
      const dx=b0[0]-a0[0], dz=b0[1]-a0[1], length=Math.hypot(dx,dz);
      const across=(dz*(d0[0]-a0[0])-dx*(d0[1]-a0[1]))/length, half=Math.abs(across)/2, offset=across/2/length;
      const x=(a0[0]+b0[0])/2+dz*offset, z=(a0[1]+b0[1])/2-dx*offset;
      const shape=collideRect(half,length/2,0,0,height);
      OBSTACLES.push({...unwarp(x,z),r:shape.reach,name:'撞到圍牆',
        collision:collideBody([shape],x,z,Math.atan2(dx,dz))});
    }
    const flip=(b0[1]-a0[1])*(d0[0]-a0[0])-(b0[0]-a0[0])*(d0[1]-a0[1])>0;
    const sides=flip?[[b0,a0],[d0,c0]]:[[a0,b0],[c0,d0]];
    for(const [p0,q0] of sides) {
      face(p0,q0,city?-.08:0,foot,depot?0x918e80:trim);
      face(p0,q0,cap,height,trim);
      for(let n=0;n<count;n++) {
        const p=mix(p0,q0,n/count), q=mix(p0,q0,(n+1)/count), bar=mix(p,q,gap);
        face(p,bar,foot,cap,line);
        face(bar,q,foot,cap,panel);
      }
    }
    if(flip) quad(at(a0,height),at(b0,height),at(c0,height),at(d0,height),trim);
    else quad(at(a0,height),at(d0,height),at(c0,height),at(b0,height),trim);
  }
  const g=new THREE.BufferGeometry();
  g.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));
  g.setAttribute('color',new THREE.Float32BufferAttribute(colors,3));
  g.computeVertexNormals();
  return g;
}

// 城市外牆內面距路緣 3.6 m，厚 0.3 m、高 1.6 m。
function cityWallPaths() {
  const R0 = 3.6, R1 = 3.9, pts = OUTLINE.pts, n = pts.length;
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
  const A=ring(R0), B=ring(R1);
  // 長牆與人行道沿同一條彎曲邊界取樣，避免跨街廓的直線切進車道。
  const subdivide = (ring,ref) => ring.flatMap((p,i) => {
    if(i===ring.length-1) return [p];
    const q=ring[i+1], a=ref[i], b=ref[i+1];
    const n=Math.max(1,Math.ceil(Math.hypot(b[0]-a[0],b[1]-a[1])/6));
    return Array.from({length:n},(_,k)=>[p[0]+(q[0]-p[0])*k/n,p[1]+(q[1]-p[1])*k/n]);
  });
  // 保留原人行道外框，只有圍牆沿北、南兩端向東延伸，包住整片林地。
  const north=pts.findIndex(([x,z])=>x>600 && z<0);
  const closeWall = (ring,x) => {
    const start=ring.findIndex(p=>p[2]===north);
    const end=ring.findIndex(p=>p[0]>610.9 && p[1]>600);
    const path=[...ring.slice(start),...ring.slice(0,end+1)];
    const corner=[x,path[0][1]];
    return [corner,...path,[x,path.at(-1)[1]],corner];
  };
  const inner=closeWall(A,CITY_EAST), outer=closeWall(B,CITY_EAST+R1-R0);
  const south = ([, nz], i) => nz > .5 && pts[i][1] > WORLD * .8;
  const west = N.findIndex(south), east = N.findLastIndex(south) + 1;
  const shore = B.slice(B.findIndex((p) => p[2] === west), B.findLastIndex((p) => p[2] === east) + 1);
  return { inner:subdivide(inner,outer), outside:subdivide(outer,outer), outer:B, shore };
}
const wallPaths=cityWallPaths();
export const cityBoundary=wallPaths.inner;
function cityWallGeo() {
  const paths=wallPaths;
  const geometry=wallGeometry(paths.inner,paths.outside,(x,z)=>{
    const p=warp(x,z);return [p.x,p.z];
  },'city');
  return {geometry,outer:paths.outer,shore:paths.shore};
}
// 埋在地面下、貼地朝下的底面永遠看不到，不畫
function dropUnderside(g) {
  const p = g.attributes.position.array, keep = [];
  for (let i = 0; i < p.length; i += 9) if (!(p[i + 1] === p[i + 4] && p[i + 4] === p[i + 7] && (p[i + 5] - p[i + 2]) * (p[i + 6] - p[i]) < (p[i + 3] - p[i]) * (p[i + 8] - p[i + 2]))) keep.push(i / 3);
  for (const name in g.attributes) {
    const { array, itemSize } = g.attributes[name], n = itemSize * 3, out = new Float32Array(keep.length * n);
    keep.forEach((v, k) => out.set(array.subarray(v * itemSize, v * itemSize + n), k * n));
    g.setAttribute(name, new THREE.BufferAttribute(out, itemSize));
  }
  g.clearGroups();
  return g;
}
function slab(shape) {
  const g = new THREE.ExtrudeGeometry(shape, { depth: 0.2, bevelEnabled: false, curveSegments: 1 });
  g.rotateX(Math.PI / 2);
  g.translate(0, 0.2, 0);
  return dropUnderside(g);
}
// 總站所在街廓：沿北環大道的路緣挖一個缺口。前牆前面留人行道（到牆面 walkZ），只在出入口（含兩側斜坡）挖到馬路邊，那裡由 depotDriveway 補上；
// 馬路邊的兩點照 warp（前面那段路緣要跟著路彎），其他照總站自己的局部座標（跟牆、斜坡同一套；兩套在馬路邊只差 4 cm）
function depotNotch(pts) {
  const { xc, hw, z0, walkZ } = DEPOT, xa = xc - hw, xb = xc + hw, g = DEPOT.gateHalf + DEPOT.ramp;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length];
    if (Math.abs(p[1] - z0) < 0.05 && Math.abs(q[1] - z0) < 0.05 && p[0] < xa && q[0] > xb) {
      // 讓地磚側面埋在牆體內，避免跟圍牆內側共面。
      const inner = [[xc-g,walkZ], ...DEPOT.outline.slice(1,-1), [xc+g,walkZ]];
      const notch = [[xc-g,z0], ...inner.map(([x,z]) => {
        const point = DEPOT.w(x,z);
        point.world = true;
        return point;
      }), [xc+g,z0]];
      return [...pts.slice(0, i + 1), ...notch, ...pts.slice(i + 1)];
    }
  }
  throw Error('總站缺口找不到北環大道的路緣');
}
// 車道口連續鋪面。兩側緩坡的起訖處平順銜接，前緣延續坡面顏色。
function depotDriveway() {
  const { xc, z0, walkZ, gateHalf: gate, ramp } = DEPOT;
  const parts = new Map();
  const point = (x,t,dy) => {
    const u = Math.min(1,Math.max(0,(Math.abs(x)-gate)/ramp));
    // 排水溝跨過門柱中心線，內緣與站內地坪採用同一座標。
    if(t>=1){
      const [wx,wz]=DEPOT.w(xc+x,walkZ+(t-1)*(walkZ-z0));
      return [wx,.003+.197*u*u*(3-2*u)+dy,wz];
    }
    const a = warp(xc+x,z0), b = DEPOT.w(xc+x,walkZ);
    return [a.x+(b[0]-a.x)*t, .003+.197*u*u*(3-2*u)+dy, a.z+(b[1]-a.z)*t];
  };
  function tile(color,x0,x1,t0,t1,dy=0) {
    if (!parts.has(color)) parts.set(color,[]);
    const p=parts.get(color);
    const a=point(x0,t0,dy), b=point(x0,t1,dy), c=point(x1,t1,dy), d=point(x1,t0,dy);
    p.push(...a,...b,...c,...a,...c,...d);
    if (t0===0 || t1===1) {
      // 路緣立面法線朝馬路，後緣朝站內。反向繞序會讓斜坡看似退縮。
      const [v,w]=t0===0?[a,d]:[c,b];
      const foot=q=>[q[0],0,q[2]];
      p.push(...v,...w,...foot(w),...v,...foot(w),...foot(v));
    }
  }
  for (const side of [-1,1]) {
    for (let i=0;i<12;i++) {
      const x=side*(gate+i*ramp/12), y=x+side*ramp/12;
      const a=Math.min(x,y), b=Math.max(x,y);
      tile(0xd4cebf,a,b,0,1);
      if (i%3===0) tile(0x938c80,a,a+.013,.02,.98,.003);
    }
    // 坡頂止滑警示磚，兩列錯開車道。
    const start=side*(gate+ramp-.33);
    for(let j=0;j<4;j++){
      const t=.13+j*.212;
      tile(0xe3b44e,start-.151,start+.151,t,t+.204,.004);
    }
  }
  const drain=(DEPOT.wallZ-z0)/(walkZ-z0), half=.09/(walkZ-z0);
  for(let i=-4;i<4;i++){
    const x=gate*i/4;
    tile(i%2?0xc3c0b7:0xc8c5bc,x,x+gate/4,0,drain-half);
    tile(0x827e74,x,x+.014,0,drain-half,.003);
    tile(0x555959,x,x+gate/4,drain-half,drain+half);
    tile(0x303636,x+.04,x+gate/4-.04,drain-half*.72,drain+half*.72,.003);
  }
  return Array.from(parts,([color,vertices])=>{
    const g=new THREE.BufferGeometry();
    g.setAttribute('position',new THREE.Float32BufferAttribute(vertices,3));
    g.computeVertexNormals();
    return [g,new THREE.Color(color)];
  });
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

// 靜態合併器：把城市內無貼圖的靜態不透明物件（分隔島灌木、圍牆、樹木、號誌桿與燈箱）合併成少數網格，
// 看不到的部分由 cells.js 依鏡頭略過
// 會自己變大的頂點陣列。全城有上百萬個數字，用一般陣列要多花時間搬移與轉型
class Floats {
  constructor() { this.data = new Float32Array(4096); this.length = 0; }
  // 預留 n 個位置，回傳起點
  extend(n) {
    const at = this.length, need = at + n;
    if (need > this.data.length) { const bigger = new Float32Array(Math.max(need, this.data.length * 2)); bigger.set(this.data.subarray(0, at)); this.data = bigger; }
    this.length = need;
    return at;
  }
  append(array) { const at = this.extend(array.length); this.data.set(array, at); }   // 先擴充再取 data，擴充會換掉整個陣列
  done() { return this.data.slice(0, this.length); }
}
const CITY_CHUNK = 2000;   // 全城一塊，分塊只會多畫幾次（以前 200 m 切九塊以上）
function makeChunkBuilder(chunkSize) {
  const chunks = new Map(), cTmp = new THREE.Color();
  const clampCell = (v,max) => Math.max(0,Math.min(max,Math.floor(v/chunkSize)));
  const bucket = (cx, cz) => {
    const k = clampCell(cx,4) + ',' + clampCell(cz,2);
    let b = chunks.get(k);
    if (!b) chunks.set(k, b = { pos: new Floats(), nor: new Floats(), col: new Floats() });
    return b;
  };
  const prep = (geo, colorOrNull, doubleSide, flat, mat) => {
    let g = geo.index ? geo.toNonIndexed() : geo.clone();
    if (mat) {
      g.applyMatrix4(mat);
      if (mat.determinant() < 0) {
        const pa = g.attributes.position.array, na = g.attributes.normal?.array, ca = g.attributes.color?.array;
        for (let i = 0; i < pa.length; i += 9) {
          for (let c = 0; c < 3; c++) { let t = pa[i + 3 + c]; pa[i + 3 + c] = pa[i + 6 + c]; pa[i + 6 + c] = t; }
          if (na) for (let c = 0; c < 3; c++) { let t = na[i + 3 + c]; na[i + 3 + c] = na[i + 6 + c]; na[i + 6 + c] = t; }
          if (ca) for (let c = 0; c < 3; c++) { let t = ca[i + 3 + c]; ca[i + 3 + c] = ca[i + 6 + c]; ca[i + 6 + c] = t; }
        }
      }
    }
    if (!g.attributes.normal || flat) g.computeVertexNormals();
    if (colorOrNull !== null) {
      cTmp.set(colorOrNull);
      const n = g.attributes.position.count, ca = new Float32Array(n * 3);
      const r = cTmp.r, gg = cTmp.g, b = cTmp.b;
      for (let i = 0; i < n * 3; i += 3) { ca[i] = r; ca[i + 1] = gg; ca[i + 2] = b; }
      g.setAttribute('color', new THREE.BufferAttribute(ca, 3));
    }
    if (doubleSide) g = bakeDoubleSide(g);
    return g;
  };
  const pushBuf = (b, pa, na, ca) => {
    b.pos.append(pa); b.nor.append(na); b.col.append(ca);
  };
  return {
    addGeo(geo, colorOrNull, { doubleSide = false, flat = false, splitTris = false, mat = null, dispose = true } = {}) {
      const g = prep(geo, colorOrNull, doubleSide, flat, mat);
      if (dispose) geo.dispose();
      const pa = g.attributes.position.array, na = g.attributes.normal.array, ca = g.attributes.color.array;
      if (splitTris) {
        for (let i = 0; i < pa.length; i += 9) {
          const b = bucket((pa[i] + pa[i + 3] + pa[i + 6]) / 3, (pa[i + 2] + pa[i + 5] + pa[i + 8]) / 3);
          pushBuf(b, pa.subarray(i, i + 9), na.subarray(i, i + 9), ca.subarray(i, i + 9));
        }
      } else if (pa.length) {
        let sx = 0, sz = 0, cnt = pa.length / 3;
        for (let i = 0; i < pa.length; i += 3) { sx += pa[i]; sz += pa[i + 2]; }
        pushBuf(bucket(sx / cnt, sz / cnt), pa, na, ca);
      }
      g.dispose();
    },
    addInstances(templateGeo, colorOrNull, items, { doubleSide = false, flat = false, dispose = true } = {}) {
      if (!items.length) { if (dispose) templateGeo.dispose(); return; }
      const g = prep(templateGeo, colorOrNull, doubleSide, flat, null);
      if (dispose) templateGeo.dispose();
      const pa = g.attributes.position.array, na = g.attributes.normal.array, ca = g.attributes.color.array, len = pa.length;
      for (let m = 0; m < items.length; m++) {
        const it = items[m], tx = it.x, ty = it.y, tz = it.z;
        const sx = it.sx ?? 1, sy = it.sy ?? 1, sz = it.sz ?? 1, ry = it.ry ?? 0;
        const cs = Math.cos(ry), sn = Math.sin(ry);
        const isx = 1 / (sx || 1), isy = 1 / (sy || 1), isz = 1 / (sz || 1);
        const b = bucket(tx, tz), at = b.pos.extend(len); b.nor.extend(len); b.col.append(ca);
        const bp = b.pos.data, bn = b.nor.data;
        for (let i = 0; i < len; i += 3) {
          const lx = pa[i] * sx, ly = pa[i + 1] * sy, lz = pa[i + 2] * sz;
          const o = at + i;
          bp[o] = lx * cs + lz * sn + tx; bp[o + 1] = ly + ty; bp[o + 2] = -lx * sn + lz * cs + tz;
          let nx = na[i] * isx, ny = na[i + 1] * isy, nz = na[i + 2] * isz;
          const rnx = nx * cs + nz * sn, rnz = -nx * sn + nz * cs;
          const nl = Math.hypot(rnx, ny, rnz) || 1;
          bn[o] = rnx / nl; bn[o + 1] = ny / nl; bn[o + 2] = rnz / nl;
        }
      }
      g.dispose();
    },
    flush(skipIndex = false) {
      const out = [], material = basic(0xffffff, { vertexColors: true });
      for (const b of chunks.values()) {
        if (!b.pos.length) continue;
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(b.pos.done(), 3));
        g.setAttribute('normal', new THREE.BufferAttribute(b.nor.done(), 3));
        g.setAttribute('color', new THREE.BufferAttribute(b.col.done(), 3));
        const baked = bakeDaylight(g, hemi, sun);
        const m = new THREE.Mesh(skipIndex ? baked : indexGeometry(baked), material);
        baked.computeBoundingBox();   // 取完整網格，涵蓋跨格的樹冠、牆與號誌臂
        baked.boundingSphere = baked.boundingBox.getBoundingSphere(new THREE.Sphere());   // Three.js 排序只取球心，避免首次繪製逐頂點掃描
        m.frustumCulled = false;   // prepareCityForCamera 用世界座標包圍盒裁切
        freezeStatic(m);
        scene.add(m);
        out.push(m);
      }
      chunks.clear();
      return out;
    },
  };
}
let hillSolidPending = null, decalAtlasPending = null;
const cityBundle = !isSeededRandom ? await cacheGet('city-bundle') : null;
const cityMeta = cityBundle ? JSON.parse(cityBundle.meta) : null;
export const cityCacheHit = !!cityMeta;
const cityBuf = cityBundle ? cityBundle.buf : null;
const citySave = !isSeededRandom && !cityBundle ? { buildings: null, treeObs: null, aoTex: null, housesTex: null, grounds: [], houses: null, canopies: [], chunks: [] } : null;
const rawCityChunker = makeChunkBuilder(CITY_CHUNK);
const cityChunker = cityMeta ? {
  addGeo(geo, _c, opts = {}) { if (opts.dispose !== false) geo.dispose(); },
  addInstances(geo, _c, _items, opts = {}) { if (opts.dispose !== false) geo.dispose(); },
  flush() {
    const out = [], material = basic(0xffffff, { vertexColors: true });
    for (const rec of cityMeta.chunks) {
      const m = new THREE.Mesh(deserializeGeometry(rec.geo, cityBuf), material);
      m.frustumCulled = false;
      freezeStatic(m);
      attachCellCull(m, false, unpackCellData(rec.cell, cityBuf), true);
      scene.add(m);
      out.push(m);
    }
    return out;
  },
} : rawCityChunker;
let cityUploaded = false;
const canopyChunks = [];
const groundSurfaces = [];

{
  // 柏油底板、城外與公園草地合併為單一靜態頂點色網格
  const flat = (pts, y) => new THREE.ShapeGeometry(new THREE.Shape(pts.map(p => new THREE.Vector2(p.x, -p.y)))).rotateX(-Math.PI / 2).translate(0, y, 0);
  const limit = WORLD + 700;
  // 水面與南側圍牆共用岸線，向東、西、南延展到鏡頭遠裁切面以外。
  const shore = wallPaths.shore.map(([x, z]) => [x, z]);
  shore.push([CITY_EAST+.3,shore.at(-1)[1]]);
  const sea = flat(warpPoly([[-700, shore[0][1]], ...shore, [limit, shore.at(-1)[1]], [limit, limit], [-700, limit]], 6), -0.03);
  scene.add(freezeStatic(queueCellCull(seaSurface(sea), { doIndex: true })));

  if (cityMeta) {
    for (const b of cityMeta.buildings) BUILDINGS.push(b);
    for (const o of cityMeta.treeObs) OBSTACLES.push(o);
    const ao = cityMeta.ao, aoR = unpackView(cityBuf, ao.r);
    const aoMap = paint(ao.w, ao.h, (g) => {
      const img = g.createImageData(ao.w, ao.h), d = img.data;
      for (let i = 0, p = 0; i < aoR.length; i++, p += 4) { const v = aoR[i]; d[p] = v; d[p + 1] = v; d[p + 2] = v; d[p + 3] = 255; }
      g.putImageData(img, 0, 0);
    });
    aoMap.colorSpace = THREE.NoColorSpace; aoMap.channel = 1;
    if (renderer.capabilities.isWebGL2) aoMap.format = THREE.RedFormat;
    for (let gi = 0; gi < cityMeta.grounds.length; gi++) {
      const rec = cityMeta.grounds[gi], map = gi === 0 ? asphalt : sidewalk;
      const material = basic(0xffffff, { map, aoMap, aoMapIntensity: 0.63, vertexColors: true });
      (gi === 0 ? roadMaterial : pavementMaterial)(material);
      trackShade(material);
      const m = new THREE.Mesh(deserializeGeometry(rec.geo, cityBuf), material);
      m.renderOrder = 2;
      scene.add(freezeStatic(attachCellCull(m, false, unpackCellData(rec.cell, cityBuf), true)));
      groundSurfaces.push(m);
    }
    tagNew('地面');
    const hm = cityMeta.housesMap, hmData = unpackView(cityBuf, hm.rgba);
    const housesTex = paint(hm.w, hm.h, (g) => { g.putImageData(new ImageData(new Uint8ClampedArray(hmData.buffer, hmData.byteOffset, hmData.byteLength), hm.w, hm.h), 0, 0); });
    housesTex.anisotropy = 4;
    const housesMat = facadeMaterial(housesTex, STOP_LAYOUT.phys);
    const houses = new THREE.Mesh(deserializeGeometry(cityMeta.houses.geo, cityBuf), housesMat);
    houses.frustumCulled = false;
    scene.add(freezeStatic(attachCellCull(houses, false, unpackCellData(cityMeta.houses.cell, cityBuf), true)));
    tagNew('建築');
    const leaves = basic(0xffffff, { map: foliage, alphaTest: .38, vertexColors: true, side: THREE.DoubleSide });
    for (const rec of cityMeta.canopies) {
      const m = new THREE.Mesh(deserializeGeometry(rec.geo, cityBuf), leaves);
      m.frustumCulled = false; m.renderOrder = 1; m.userData.perfCat = '樹葉';
      freezeStatic(attachCellCull(m, false, unpackCellData(rec.cell, cityBuf), true));
      scene.add(m);
      canopyChunks.push(m);
    }
  } else {
  const treeObsStart = OBSTACLES.length;
  const perimeter = cityWallGeo(), road = warpPoly(OUTLINE.pts);
  const bgParts = [[flat(road, 0), new THREE.Color(0x555960)],
    [new THREE.PlaneGeometry(WORLD + 1400, WORLD + 1400).rotateX(-Math.PI / 2).translate(WORLD / 2, -0.08, WORLD / 2), new THREE.Color(0xa09a8e)]];
  // 北環大道東端銜接山路，外圈人行道在此開口，避免橫跨車道。
  const openAtHill = pts => {
    const i = pts.findIndex((p,k) => p[0] >= GATE && pts[(k+1)%pts.length][0] >= GATE);
    return [...pts.slice(i+1), ...pts.slice(0,i+1)];
  };
  const outer = new THREE.Shape(warpPoly([...openAtHill(perimeter.outer), ...openAtHill(OUTLINE.pts).reverse()], 6));
  cityChunker.addGeo(perimeter.geometry, null, { splitTris: true });

  // 沿用原本 6×12 窗戶的亂數量；增加立面樣式不會改變後面的街廓抽樣。
  const variations = Array.from({ length: 72 }, () => Math.floor(Math.random() * 256));
  const palette = [0xf2e3c9, 0xd9e4ec, 0xe8c9b0, 0xcfd8c0, 0xe6e6e6, 0xc9cfe0, 0xf0d6d6, 0xb9c7d1];

  const paved = [slab(outer)], parks = [], buildings = [], trunks = [], crowns = [];
  // 延續北側人行道，與舊外框的斜接端共用頂點。
  const join=perimeter.outer.find(([x,z])=>x>=GATE && z<100);
  paved.push(slab(new THREE.Shape(warpPoly([...northCurb,...walkBack,join],3))));
  // full：false 是林地深處的樹，樹幹用較少的邊、不畫枝條
  const tree = (x, z, s = rand(0.8, 1.4), ground = .2, full = true) => {
    const w = warp(x, z);
    OBSTACLES.push({ x, z, r: 0.25, tree: true, name: '撞到樹' });   // 樹幹也是障礙物（公車開上公園會撞到）；name：撞到時的訊息（2026-12-08 使用者：撞到樹、紅綠燈不該都寫撞到柱子）
    trunks.push({ x: w.x, y: ground + 1.5 * s, z: w.z, sx: 0.5, sy: 3 * s, sz: 0.5, full });
    const kind = crowns.length % 3;
    crowns.push({ x: w.x, y: ground + 4.4 * s, z: w.z, sx: [2.5, 2, 2.8][kind] * s, sy: [2.2, 2.6, 1.9][kind] * s, sz: 2.3 * s, ry: x + z, kind, full });
  };
  // 分隔島的闊葉行道樹：細樹幹、分層樹冠。樹冠底修剪到離地 4.6 m（道路淨高；2026-12-08 使用者：樹葉跟大客車融在一起——以前冠底只有 2.6 m，
  // 樹冠伸出島外的部分會插進高約 3.5 m（含車頂冷氣）的公車，左轉車頭掃過島頭時也會）
  const streetTree = (x, z, s = 1 + 0.13 * Math.sin(x + z)) => {
    const w = warp(x, z);
    OBSTACLES.push({ x, z, r: 0.2, tree: true, name: '撞到樹' });
    const cy = 4.6 + 1.9 * s;   // 樹冠中心（冠底 4.6 m）
    trunks.push({ x: w.x, y: (0.25 + cy) / 2, z: w.z, sx: 0.4, sy: cy - 0.25, sz: 0.4 });
    crowns.push({ x: w.x, y: cy, z: w.z, sx: 2.3 * s, sy: 1.9 * s, sz: 2.1 * s, ry: x + z, kind: crowns.length % 3 });
  };
  const depotBlock = blockAt(DEPOT.xc, DEPOT.z0 + 5), parkBlock = blockAt(285, 570);   // 海濱公園：斜向大道、民權路、南邊路圍起來的那塊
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
    const add = (r, front = false) => {
      placed.push(r);
      const bh = Math.random() < 0.2 ? rand(40, 70) : rand(10, 34), w = warp(r.cx, r.cz), heading = warpH(r.cx, r.cz, Math.atan2(r.ux, r.uz));
      const solid = { x: r.cx, z: r.cz, wx: w.x, wz: w.z, heading, hw: r.hw, hl: r.hl };
      buildings.push({ x: w.x, z: w.z, ry: heading, sx: r.hw * 2, sy: bh, sz: r.hl * 2, c: pick(palette), front, solid });
      BUILDINGS.push(solid);
    };
    for (let t = rand(0, 8); t < total - 6;) {
      const width = rand(12, 24), depth = rand(10, 20), m = t + width / 2, a = at(m - 3), c = at(m + 3), p = at(m);
      let ux = c[0] - a[0], uz = c[1] - a[1]; const ul = Math.hypot(ux, uz) || 1; ux /= ul; uz /= ul;
      const nx = -uz, nz = ux, back = 4 + depth / 2;   // 街廓在外框行進方向的右手邊
      const r = { cx: p[0] + nx * back, cz: p[1] + nz * back, ux, uz, hl: width / 2, hw: depth / 2 };
      if (ok(r)) { add(r, true); t += width + rand(2, 6); } else t += 4;
    }
    let lx = 1, lz = 0, best = 0;   // 裡面補的樓順著最長的那條邊
    for (let i = 0; i < pts.length; i++) { const p = pts[i], q = pts[(i + 1) % pts.length], l = Math.hypot(q[0] - p[0], q[1] - p[1]); if (l > best) { best = l; lx = (q[0] - p[0]) / l; lz = (q[1] - p[1]) / l; } }
    for (let k = 0; k < 40; k++) {
      const r = { cx: rand(b.box[0], b.box[2]), cz: rand(b.box[1], b.box[3]), ux: lx, uz: lz, hl: rand(7, 13), hw: rand(6, 11) };
      if (ok(r)) add(r);
    }
  }
  // 大道的中央分隔島（照台灣市區大道）：水泥緣石框，裡面是低 5 公分的草土植栽帶，種一團團圓形的低矮灌木（杜鵑、月橘那種，高約 0.6～0.9 公尺），
  // 每隔 18 公尺一棵分層樹冠的闊葉行道樹；延伸車道旁縮窄的細島只有水泥。緣石、植栽帶、灌木用頂點顏色併成一個網格（一次繪製）
  // 2026-12-07 使用者：整條鋪草皮像草地；改成一整條平頂綠色方塊的樹籬也不像，要真實一點
  // 2026-12-07 使用者：草叢太多，部分地方要換成照片那種窄分隔島（高雄，寬約 0.8 公尺、沒有草叢）；選中山路、建國路改窄（TYPES.N），
  // 北環大道、南興大道、斜向大道維持寬島種植栽；每個鼻端都漆黃底黑斜紋、立黃黑桿加菱形反光牌
  const medianParts = [], BUSH_GREENS = [0x3c6630, 0x467536, 0x335a29, 0x55803d, 0x3f6e3a].map((c) => new THREE.Color(c));
  const NOSE_PAINT = 8;
  for (const isl of ISLANDS) {
    medianParts.push([slab(new THREE.Shape(warpPoly(isl.poly))), MEDIAN_CONCRETE]);
    const planted = !isl.edge.type.narrow;
    if (isl.nose0 || isl.nose1) medianParts.push([curbPaint(isl.poly, (x, z) => { const t = isl.edge.line.project(x, z).s; return isl.nose0 && t < isl.s0 + NOSE_PAINT || isl.nose1 && t > isl.s1 - NOSE_PAINT; }), null]);
    eachNose(isl, (...at) => medianParts.push([noseMarker(...at), null]));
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
        g.rotateX(Math.PI / 2); g.translate(0, 0.25, 0); medianParts.push([dropUnderside(g), MEDIAN_BED]);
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
    // 完整的寬島現在是 4 m；漸縮段、左轉道和鼻端留空。
    for (let s = a + 6; s < b - 6; s += 18) if (isl.right(s) >= e.type.island && isl.left(s) >= e.type.island) {
      const p = e.line.at(s, 0); streetTree(p.x, p.z);
    }
  }
  for (const n of NODES) if (n.rb) {
    parks.push(slab(new THREE.Shape(warpPoly(ringPoints(RB.island - RB.apron)))));
    // 中心島外圈的護坡：高 7 公分的水泥環（大車輪子可以壓上去），跟分隔島同一個材質、同一次繪製
    const apron = new THREE.Shape(warpPoly(ringPoints(RB.island))); apron.holes.push(new THREE.Path(warpPoly(ringPoints(RB.island - RB.apron)).reverse()));
    const ag = new THREE.ExtrudeGeometry(apron, { depth: 0.07, bevelEnabled: false, curveSegments: 1 }); ag.rotateX(Math.PI / 2); ag.translate(0, 0.07, 0); medianParts.push([dropUnderside(ag), MEDIAN_CONCRETE]);
    for (let k = 0; k < 14; k++) { const a = k / 14 * Math.PI * 2 + rand(-0.15, 0.15), r = rand(8, RB.island - 6); tree(n.x + Math.cos(a) * r, n.z + Math.sin(a) * r); }
  }
  // 入口的弧形退縮處種樹，樹幹在欄杆外，納入既有碰撞與投影。
  for (const [dx,dz] of [[-15.2,3.05],[14.1,3.1],[15.6,5.5]]) {
    const p = unwarp(...DEPOT.w(DEPOT.xc+dx,DEPOT.z0+dz));
    tree(p.x,p.z,dx<0 ? 1.34 : 1.23);
  }
  // 後界外的綠帶遮擋鄰棟一樓，保留車尾與後牆的原有間距。
  for (let i=-3;i<=3;i++) {
    const p = unwarp(...DEPOT.w(DEPOT.xc+4.36*i,DEPOT.z0+DEPOT.D+1.2));
    streetTree(p.x,p.z,1.29+.21*Math.sin(i*4));
  }
  // 迴車圈與市區圓環共用草地材質、日照和底色。
  parks.push(flat(warpPoly(arc(LOOP.x,LOOP.z,LOOP.inner,0,Math.PI*2,100)),LOOP.lawnY));
  plantForest(tree);
  const aoMap = groundShade(buildings, crowns, STOP_LAYOUT.phys, sun.position, renderer.capabilities.isWebGL2);
  if (citySave) {
    citySave.treeObs = OBSTACLES.slice(treeObsStart);
    citySave.aoTex = aoMap;
  }
  for (const g of parks) bgParts.push([g, new THREE.Color(0x80af62)]);
  const ground = (parts, map, size, gi) => {
    const material = basic(0xffffff, { map, aoMap, aoMapIntensity: 0.63, vertexColors: true });
    (map === asphalt ? roadMaterial : pavementMaterial)(material);
    trackShade(material);
    const geo = bakeDaylight(mergeColored(parts), hemi, sun);
    const m = new THREE.Mesh(groundUV(geo, size, true), material);
    m.renderOrder = 2;   // 先畫建物，省去被遮住的地表取樣
    scene.add(freezeStatic(queueCellCull(m, { doIndex: true, onDone: citySave ? (mesh, cell) => { if (cell) citySave.grounds[gi] = { mesh, cell }; } : null })));
    groundSurfaces.push(m);
  };
  ground(bgParts, asphalt, 8, 0);
  const stone = new THREE.Color(0xbebbb1);
  ground(paved.map(g => [g, stone]), sidewalk, 4, 1);
  tagNew('地面');
  medianParts.push(...depotDriveway());
  for (const [g, c] of medianParts) cityChunker.addGeo(g, c);
  const houses = cityFacades(buildings, STOP_LAYOUT.phys, variations);
  bakeDaylight(houses.geometry, hemi, sun);
  if (citySave) {
    citySave.buildings = BUILDINGS.slice();
    citySave.housesTex = houses.material.map;
  }
  scene.add(freezeStatic(queueCellCull(houses, { onDone: citySave ? (mesh, cell) => { if (cell) citySave.houses = { mesh, cell }; } : null })));
  tagNew('建築');
  if (trunks.length) {
    const fine = (it) => it.full !== false;
    cityChunker.addInstances(TRUNK, 0x70533f, trunks.filter(fine), { dispose: false });
    cityChunker.addInstances(TRUNK_FAR, 0x70533f, trunks.filter(it => !fine(it)));
    cityChunker.addInstances(branches(),0x634733,crowns.filter(fine));
    const leaves = basic(0xffffff,{map:foliage,alphaTest:.38,vertexColors:true,side:THREE.DoubleSide});
    const templates = [0, 1, 2].map((k) => canopy(k));
    const clampCell = (v,max) => Math.max(0,Math.min(max,Math.floor(v/CITY_CHUNK)));
    const buckets = new Map();
    for (const it of crowns) {
      const key = clampCell(it.x,4) + ',' + clampCell(it.z,2);
      let b = buckets.get(key);
      if (!b) buckets.set(key, b = { pos: [], uv: [], col: [] });
      const tpl = templates[it.kind];
      const pa = tpl.attributes.position.array, ua = tpl.attributes.uv.array, ca = tpl.attributes.color.array;
      const sx = it.sx ?? 1, sy = it.sy ?? 1, sz = it.sz ?? 1, ry = it.ry ?? 0;
      const cs = Math.cos(ry), sn = Math.sin(ry), tx = it.x, ty = it.y, tz = it.z;
      for (let i = 0; i < pa.length; i += 3) {
        const lx = pa[i] * sx, ly = pa[i + 1] * sy, lz = pa[i + 2] * sz;
        b.pos.push(lx * cs + lz * sn + tx, ly + ty, -lx * sn + lz * cs + tz);
        b.col.push(ca[i], ca[i + 1], ca[i + 2]);
      }
      for (let i = 0; i < ua.length; i++) b.uv.push(ua[i]);
    }
    for (const tpl of templates) tpl.dispose();
    for (const b of buckets.values()) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(b.pos, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(b.uv, 2));
      g.setAttribute('color', new THREE.Float32BufferAttribute(b.col, 3));
      const m = new THREE.Mesh(g, leaves);
      m.geometry.computeBoundingBox();
      m.geometry.boundingSphere = m.geometry.boundingBox.getBoundingSphere(new THREE.Sphere());
      m.frustumCulled = false;
      m.renderOrder = 1;   // 樹葉要逐點判斷透空，排在街景之後，省去被遮住的部分
      m.userData.perfCat = '樹葉';
      freezeStatic(m);
      scene.add(m);
      queueCellCull(m, { doIndex: true, onDone: citySave ? (mesh, cell) => { if (cell) citySave.canopies.push({ mesh, cell }); } : null });
      canopyChunks.push(m);
    }
  }
  }

  // ── 標線（線段在 markings.js，道路平面座標；這裡擺到世界座標）──
  const yellow = [], white = [], icons = [], fillPos = [], words = [];
  {
    const M = buildMarkings(STOP_LAYOUT.phys);
    for (const w of M.words) { const p = warp(w.x, w.z); words.push({ x: p.x, y: 0.018, z: p.z, sx: w.wid, sz: w.len, ry: warpH(w.x, w.z, w.h) + Math.PI }); }   // 禁行機車字樣
    for (const f of M.fills) for (const [x, z] of f.pts) { const p = warp(x, z); fillPos.push(p.x, 0.015, p.z); }   // 指向線與待轉區的白色實心三角形
    for (const q of M.white) seg(white, q.ax, q.az, q.bx, q.bz, q.wid, q.tag === 'xwalk' ? 0.016 : 0.012);
    for (const q of M.yellow) seg(yellow, q.ax, q.az, q.bx, q.bz, q.wid);
    // 紅色路緣線跟黃線放在同一批（實例顏色分開），不多一次繪製
    for (const q of M.red) { const k = yellow.length; seg(yellow, q.ax, q.az, q.bx, q.bz, q.wid); for (let i = k; i < yellow.length; i++) yellow[i].c = CURB_COLOR.red; }
    for (const c of M.icons) { const p = warp(c.x, c.z); icons.push({ x: p.x, y: 0.018, z: p.z, sx: 0.9, sz: 2.5, ry: warpH(c.x, c.z, c.h) + Math.PI }); }
  }
  const markMat = (color, layer, extra) => basic(color, { ...markOffset(layer), ...extra });   // 深度分層見 markings.js MARK_LAYER
  {   // 總站車位維持七格，前牆中央留出共用出入口。
    const { xc, z0, A, D, bw, n } = DEPOT, th = DEPOT.th();
    const rseg = (list, ax, az, bx, bz, wid, y) => { const p = DEPOT.w(ax, az), q = DEPOT.w(bx, bz); list.push({ x: (p[0] + q[0]) / 2, y, z: (p[1] + q[1]) / 2, sx: wid, sz: Math.hypot(q[0] - p[0], q[1] - p[1]), ry: Math.atan2(q[0] - p[0], q[1] - p[1]) }); };
    for (let k = 0; k <= n; k++) { const x = xc + (k - n / 2) * bw; rseg(k === (n - 1) / 2 || k === (n + 1) / 2 ? yellow : white, x, z0 + A, x, z0 + D - 0.3, 0.16, 0.012); }
    rseg(white, xc - n * bw / 2, z0 + D - 0.35, xc + n * bw / 2, z0 + D - 0.35, 0.16, 0.012);
    // 參考光華巴士、大都會客運士林站：露天車坪、綠色浪板、混凝土牆與收合的伸縮門。
    const pieces = new Map();
    const piece = (color,x,y,z,sx,sy,sz,angle=0) => {
      const [wx,wz] = DEPOT.w(x,z);
      if (!pieces.has(color)) pieces.set(color,[]);
      pieces.get(color).push({x:wx,y,z:wz,sx,sy,sz,ry:th+angle});
    };
    // 轉彎處沿角平分線斜接，不再讓相鄰牆段的頂面互相覆蓋。
    const edge=width=>DEPOT.outline.map(([x,z],i)=>{
      const a=DEPOT.walls[Math.max(0,i-1)], b=DEPOT.walls[Math.min(i,DEPOT.walls.length-1)];
      const f=width/(1+a.nx*b.nx+a.nz*b.nz);
      return [x+(a.nx+b.nx)*f,z+(a.nz+b.nz)*f];
    });
    cityChunker.addGeo(wallGeometry(edge(.15),edge(-.15),DEPOT.w,'depot'),null);
    for (const sign of [-1,1]) {
      const x = xc + sign*(DEPOT.gateHalf+.2);
      piece(0x7e776d,x,1.24,DEPOT.wallZ,.4,2.48,.4);
      piece(0xe0dfd6,x,2.5,DEPOT.wallZ,.44,.08,.44);
      for (let i=0;i<9;i++) {
        const px = x+sign*(.05+i*.12);
        piece(0xa34324,px,.93,DEPOT.wallZ+.19,.065,1.49,.09);
        piece(0x353330,px,.1,DEPOT.wallZ+.19,.08,.2,.08);
        if (i%2===0) piece(0xf1ddbd,px,1.22,DEPOT.wallZ+.19,.069,.23,.094);
      }
    }
    for (const [color,items] of pieces) cityChunker.addInstances(UNIT,color,items,{dispose:false});

    // 黃網線從路緣到路中線，涵蓋往東的三個車道。裁切斜線並沿用標線批次。
    const { left, right, north, south } = DEPOT.box;
    // 畫面上左右兩邊跟道路垂直：平面上的 x 照 z 挪（markings.js depotShift，紅線也在這裡斷開）
    const dseg = (ax, az, bx, bz, wid, y) => seg(yellow, ax + depotShift(az), az, bx + depotShift(bz), bz, wid, y);
    for (const z of [north, south]) dseg(left, z, right, z, 0.14, 0.012);
    for (const x of [left, right]) dseg(x, north, x, south, 0.14, 0.012);
    for (const s of [-1, 1]) for (let k = -Math.floor(south - north); k < right - left; k += 2) {
      const a = Math.max(0, -k), b = Math.min(south - north, right - left - k);
      if (a >= b) continue;
      const z = s === 1 ? north : south;
      dseg(left + k + a, z + s * a, left + k + b, z + s * b, 0.1, 0.012);
    }

    // 兩側站名靠門柱，速限牌靠外。四面招牌共用單張圖集與單一靜態網格，文字皆朝向道路。
    const signAtlas = canvasTex(320, 600, (g) => {
      g.fillStyle = '#17352e'; g.fillRect(0, 0, 160, 600);
      g.strokeStyle = '#fffbea'; g.lineWidth = 4; g.strokeRect(7, 7, 146, 586);
      g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = '#fffbea';
      g.font = 'bold 112px "Noto Sans TC",sans-serif';
      [...DEPOT.name].forEach((ch, i) => g.fillText(ch, 80, 300 + 128 * (i - (DEPOT.name.length - 1) / 2)));
      g.save(); g.translate(160, 0);
      g.fillStyle = '#faf9ed'; g.fillRect(0, 0, 160, 160);
      g.strokeStyle = '#be2919'; g.lineWidth = 14; g.beginPath(); g.arc(80, 80, 70, 0, Math.PI * 2); g.stroke();
      g.fillStyle = '#222'; g.font = 'bold 108px Arial'; g.textAlign = 'center'; g.textBaseline = 'alphabetic'; g.fillText('5', 80, 118);
      g.restore();
    }, 2);
    {
      const pos = [], uv = [], idx = [];
      const cs = Math.cos(th + Math.PI), sn = Math.sin(th + Math.PI);
      const addPanel = (offset, width, height, u0, v0, u1, v1) => {
        for (const side of [-1, 1]) {
          const [cx, cz] = DEPOT.w(xc + side * (DEPOT.gateHalf + offset), DEPOT.wallZ - .215);
          const hw = width / 2, hh = height / 2, base = pos.length / 3;
          for (const [lx, ly] of [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]]) {
            pos.push(cx + lx * cs, 1.32 + ly, cz - lx * sn);
          }
          uv.push(u0, v0, u1, v0, u1, v1, u0, v1);
          idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
        }
      };
      addPanel(.62, .51, 1.91, 0, 0, .5, 1);
      addPanel(1.45, .76, .76, .5, 1 - 160 / 600, 1, 1);
      const sg = new THREE.BufferGeometry();
      sg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      sg.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      sg.setIndex(idx);
      scene.add(freezeStatic(new THREE.Mesh(sg, glowing(basic(0xffffff, { map: signAtlas }), 0.35))));
    }
  }
  tagNew('總站');
  for (const it of yellow) { it.c ??= CURB_COLOR.yellow; it.y = 0.014; }
  for (const it of white) it.c = 0xdddddd;
  // 機車停等區裡的機車圖案、禁行機車字、指向線實心白與公車停靠區文字併在同一張圖集與單一網格，減少主畫面繪製呼叫
  const BAY_TEX_W = 128, BAY_TEX_H = Math.round(128 * BAY_L / 3.5);
  const ATLAS = { w: 336, h: 560, moto: [0, 0, 100, 277], word: [108, 0, 64, 368], solid: [180, 0, 8, 8], bay: [204, 0, BAY_TEX_W, BAY_TEX_H] };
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
    // 公車停靠區：靠人行道那邊不畫（接紅線），其餘三邊白實線與直排文字「公車停靠區」
    g.save(); g.translate(ATLAS.bay[0], ATLAS.bay[1]);
    const W = BAY_TEX_W, H = BAY_TEX_H, k = W / 3.5, lw = 0.15 * k;
    g.fillStyle = '#e2e2e2';
    g.fillRect(0, 0, lw, H); g.fillRect(0, 0, W, lw); g.fillRect(0, H - lw, W, lw);
    g.font = 'bold 96px "Microsoft JhengHei", "PingFang TC", "Noto Sans TC", sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    const chars = [...'公車停靠區'], step = (H - 4 * lw) / chars.length;
    chars.forEach((c, i) => { g.save(); g.translate((lw + W - 0.12 * k) / 2, 2 * lw + step * (i + 0.5)); g.scale(0.6, step / 104); g.fillText(c, 0, 4); g.restore(); });
    g.restore();
  }, 2);
  {
    const hillParts = buildHill(scene, asphalt, atlas, OBSTACLES, (g, m) => { bakeDaylight(g, hemi, sun); roadMaterial(m); });
    hillSolidPending = hillParts.solid;
    scene.add(markMesh([...white, ...yellow], markMat(0xffffff, MARK_LAYER.curb, { vertexColors: true, side: THREE.DoubleSide }), [hillParts.paint, hillParts.colorLines]));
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
    decalAtlasPending = { pos, uv, bayRect: rect(ATLAS.bay), mat: markMat(0xffffff, MARK_LAYER.decal, { map: atlas, transparent: true, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true }) };
  }
  await flushCellCullBatch(false);
  tagNew('標線');
}
// 到這裡為止加進場景的都是城市的東西（地面、街廓、標線）；駕訓班關卡會把它們全部藏起來
const cityObjs = scene.children.filter((o) => o.isMesh);
export function setCityVisible(on) {
  for (const o of cityObjs) {
    if (on && o.userData._managed) { o.visible = false; continue; }
    o.visible = on && o.userData.lit !== false;
  }
  beam.visible = on;
  if (!on) {
    setSharedGlowSource(0, null, null, 0, 0);
    if (lastCitySlot >= 0) { citySlotGroups[lastCitySlot].visible = false; lastCitySlot = -1; }
    for (let i = 0; i < signalPools.length; i++) signalPools[i].hideAll();
    if (stopFigHi) { stopFigHi.hideAll(); stopFigLo.hideAll(); }
  }
}
export const LAMP_ON = [0xff1408, 0xffaa00, 0x00f0a8], LAMP_OFF = [0x1e0705, 0x201705, 0x03201a];   // 紅、琥珀、藍綠（台灣的綠燈偏藍，不是黃綠）。沒亮的燈壓暗、亮的燈更飽和，對比大才不會糊（使用者：顏色有點糊）   // 紅、琥珀、藍綠（台灣的綠燈偏藍，不是黃綠）
export const HOUSING = 0x1e4a3a;   // 號誌外殼是深綠色
const arrowSlots = {}, arrowVisors = {}, countVisors = {}, pedVisors = {}, lampSets = {}, countSlots = {}, pedNumSlots = {}, pedManSlots = {};
const SIG_CELL = 128;   // 每格 64×64 的 2 倍解析度（128×128），與原 digitTex / manTex 解析度完全一致
// 7 段式 LED 數字（真實的倒數秒數就是這種）：不亮的段用很淡的同色顯示，像真的 LED 面板。g 是 64×64 的畫布，數字置中
const SEG7 = { 0: 'abcdef', 1: 'bc', 2: 'abdeg', 3: 'abcdg', 4: 'bcfg', 5: 'acdfg', 6: 'acdefg', 7: 'abc', 8: 'abcdefg', 9: 'abcdfg' };
// 64×64 燈面共用同一顆燈珠。圓面只縮排距、減少每段顆數，避免縮小燈珠。
const LED_RADIUS = 1.47, LED_BLUR = 6;
export function drawLedRound(g, text, color) { drawLed(g, text, color, true); }
// 64×64 燈面。人物和倒數都直接畫燈珠，不再疊第二層網點。
function dot(g,x,y,r) {
  g.moveTo(x+r,y);
  g.arc(x,y,r,0,2*Math.PI);
}
const ledGlyphCache = new Map();
function getLedSheet(color, round) {
  const key = color + '|' + (round ? 1 : 0);
  let cv = ledGlyphCache.get(key);
  if (cv) return cv;
  const cols = round ? 7 : 8, half = round ? 5 : 6, pitch = round ? 3.25 : 3.54, edge = cols / 2 - 1;
  cv = document.createElement('canvas');
  cv.width = 11 * 128; cv.height = 128;
  const g = cv.getContext('2d');
  g.setTransform(2, 0, 0, 2, 0, 0);
  g.fillStyle = g.shadowColor = color;
  const chars = ' 0123456789';
  for (let idx = 0; idx < chars.length; idx++) {
    const on = SEG7[chars[idx]] ?? '', cx = idx * 64 + 32;
    g.save();
    g.beginPath();
    g.rect(idx * 64, 0, 64, 64);
    g.clip();
    for (const [k, x, y] of [['a',0,-half],['g',0,0],['d',0,half],
                             ['f',-edge,-half/2],['b',edge,-half/2],['e',-edge,half/2],['c',edge,half/2]]) {
      const lit = on.includes(k), n = x ? half : cols - 4;
      g.globalAlpha = lit ? 1 : .035;
      g.shadowBlur = lit ? LED_BLUR : 0;
      g.beginPath();
      for (let j = 0; j < n; j++) for (const side of [-.5, .5]) {
        const along = j - (n - 1) / 2;
        dot(g, cx + (x + (x ? side : along)) * pitch, 32 + (y + (x ? along : side)) * pitch, LED_RADIUS);
      }
      g.fill();
    }
    g.restore();
  }
  ledGlyphCache.set(key, cv);
  return cv;
}
export function drawLed(g, text, color, round = false) {
  text = text.padStart(2,' ');
  const cols = round ? 7 : 8, pitch = round ? 3.25 : 3.54;
  const sheet = getLedSheet(color, round);
  g.save();
  g.beginPath();
  g.rect(0,0,64,64);
  g.clip();
  for (let i=0; i<text.length; i++) {
    const ch = text[i], idx = ch >= '0' && ch <= '9' ? ch.charCodeAt(0) - 47 : 0;
    const cx = 32 + (i-(text.length-1)/2)*(cols+1)*pitch;
    g.drawImage(sheet, idx * 128, 0, 128, 128, cx - 32, 0, 64, 64);
  }
  g.restore();
}
function drawDigitsInAtlas(tex, cols, cellIdx, text, color, round = false) {
  const g = tex.userData.g, cx = (cellIdx % cols) * 64, cy = Math.floor(cellIdx / cols) * 64;
  g.save();
  g.translate(cx, cy);
  g.clearRect(0, 0, 64, 64);
  if (text !== '') {
    if (round) { g.fillStyle = '#' + LAMP_OFF[1].toString(16).padStart(6, '0'); g.beginPath(); g.arc(32, 32, 31, 0, 7); g.fill(); drawLedRound(g, text, color); }   // 秒數寫在黃燈的圓形燈面上，底色就是黃燈沒亮的顏色（使用者：背景色跟其它燈一樣）
    else { g.fillStyle = '#050807'; g.fillRect(0, 0, 64, 64); drawLed(g, text, color); }   // 行人號誌的秒數：黑底比較清楚
  }
  g.restore();
  tex.needsUpdate = true;
}
// 臺北小綠人側視步態。固定燈點，依序跨步、收腳、抬膝、換腳。
// 每格 14 欄、16 排。第一格對照實拍，頭部亮點隨重心上下移動。
const walkPoses = [
  [
    '..............',
    '....##........',
    '...####.......',
    '....##........',
    '.....##.......',
    '.....####.....',
    '.....#####....',
    '......##.#....',
    '......####....',
    '.....#.##.....',
    '......###.....',
    '.....##.##....',
    '....##...##...',
    '.....##...##..',
    '......#....#..',
    '....###.......'
  ], [
    '..............',
    '....##........',
    '...####.......',
    '....##........',
    '.....##.......',
    '.....####.....',
    '.....#####....',
    '.....###.##...',
    '....##.##.#...',
    '....#..###....',
    '......###.....',
    '......##.#....',
    '......#..##...',
    '......##..##..',
    '.......#...#..',
    '.....###......'
  ], [
    '.....##.......',
    '....####......',
    '.....##.......',
    '......##......',
    '......###.....',
    '......####....',
    '......##.#....',
    '.....###.#....',
    '.....#.##.....',
    '......###.....',
    '......###.....',
    '......##......',
    '......####....',
    '.......#.##...',
    '.......#......',
    '.....###......'
  ], [
    '.....##.......',
    '....####......',
    '.....##.......',
    '......##......',
    '......###.....',
    '......###.....',
    '......###.....',
    '......###.....',
    '......###.....',
    '......###.....',
    '.....####.....',
    '.....####.....',
    '......#.#.....',
    '......###.....',
    '........#.....',
    '......###.....'
  ], [
    '.....##.......',
    '....####......',
    '.....##.......',
    '......##......',
    '......###.....',
    '......####....',
    '.....###.#....',
    '.....#.###....',
    '.....#.##.....',
    '......###.....',
    '.....####.....',
    '....##.##.....',
    '.....##.##....',
    '.....##..#....',
    '.........#....',
    '.......###....'
  ], [
    '..............',
    '....##........',
    '...####.......',
    '....##........',
    '.....##.......',
    '.....####.....',
    '.....#####....',
    '....####.#....',
    '...##.##.##...',
    '...#...##.....',
    '.....####.....',
    '....##..##....',
    '....#....#....',
    '....#....##...',
    '..###.....#...',
    '........###...'
  ], [
    '..............',
    '....##........',
    '...####.......',
    '....##........',
    '.....##.......',
    '.....####.....',
    '....######....',
    '...##.##.##...',
    '..##..##..#...',
    '.......##.....',
    '......###.....',
    '.....##.##....',
    '....##...##...',
    '....#.....##..',
    '....#......#..',
    '..###.....##..'
  ]
];
// 臺北行人紅燈：9 欄、17 排，頸部兩顆燈在欄間，鞋底各四顆、兩排。
const stopRows = [
  '...###...',
  '...###...',
  '...###...',
  '...##....', // 本排向右半格
  '..#####..',
  '.#######.',
  '#########',
  '#########',
  '##.###.##',
  '##.###.##',
  '##.###.##',
  '#.##.##.#',
  '..##.##..',
  '..##.##..',
  '..##.##..',
  '####.####',
  '####.####'
];
function drawManAt(g, ox, oy, color, pose) {
  g.save();
  g.translate(ox,oy);
  g.beginPath(); g.rect(0,0,64,64); g.clip();
  g.fillStyle = '#04080a';
  g.fillRect(0,0,64,64);
  g.fillStyle = color;
  g.shadowColor=color; g.shadowBlur=LED_BLUR;
  const rows = pose ?? stopRows;
  const dx = pose ? 3.9 : 3.5, dy = pose ? 3.72 : 3.15;
  g.beginPath();
  for (const [row,dots] of rows.entries()) {
    const offset = !pose && row === 3 ? .5 : 0;
    const y = 32 + (row - (rows.length-1)/2)*dy;
    for (let col=0;col<dots.length;col++) {
      if (dots[col] === '#') dot(g,32 + (col - (dots.length-1)/2 + offset)*dx,y,LED_RADIUS);
    }
  }
  g.fill();
  g.restore();
}
function cellUv(cols, rows, cellIdx, texW, texH) {
  const c = cellIdx % cols, r = Math.floor(cellIdx / cols);
  const px = 0.5 / texW, py = 0.5 / texH;
  return new THREE.Vector4(c / cols + px, 1 - (r + 1) / rows + py, 1 / cols - 2 * px, 1 / rows - 2 * py);
}
// 以燈面本身的 UV 排列 LED，圖集切換時網點不移位。投影不足兩像素時淡出，避免遠景閃爍。
export function ledFace(mat, firstSlot = 0) {
  const compile = mat.onBeforeCompile, key = mat.customProgramCacheKey();
  mat.customProgramCacheKey = () => 'led32_' + firstSlot + '_' + key;
  mat.onBeforeCompile = function(shader, renderer) {
    compile.call(this, shader, renderer);
    const grid = firstSlot ? 'aSlot < ' + firstSlot + '.0 ? vec2(-1.0) : uv * 24.0' : 'uv * 24.0';
    shader.vertexShader = 'varying vec2 ledUV;\n' + shader.vertexShader.replace('#include <uv_vertex>', '#include <uv_vertex>\nledUV = ' + grid + ';');
    shader.fragmentShader = 'varying vec2 ledUV;\n' + shader.fragmentShader.replace('#include <opaque_fragment>', `
      float pixel = max(length(dFdx(ledUV)), length(dFdy(ledUV)));
      float dotMask = 1.0 - smoothstep(.31, .46, length(fract(ledUV) - .5));
      if (ledUV.x >= 0.0) outgoingLight *= mix(1.0, .045 + 1.35 * dotMask, 1.0 - smoothstep(.23, .55, pixel));
      #include <opaque_fragment>`);
  };
  return mat;
}
// 號誌實例視錐、距離與背面分群剔除池（64 m 路口×朝向分群 + 5 鏡頭槽 0..3 鏡面／4 主畫面 + Float64 視錐快取，全槽打包進 5 個場景群組減少節點走訪）
const signalPools = [];
const SIG_SLOTS = 5;
const citySlotGroups = Array.from({ length: SIG_SLOTS }, () => {
  const g = new THREE.Group();
  g.visible = false;
  freezeStatic(g);
  scene.add(g);
  return g;
});
let lastCitySlot = -1;
function createSignalPool(baseGeo, mat, items, { hasColor = false, hasSlot = false, glow = false } = {}) {
  const N = items.length;
  const groups = new Map();
  for (let i = 0; i < N; i++) {
    const it = items[i];
    // 依 64 m 路口與燈面法線象限分群（FrontSide 燈面背對鏡頭完全不可見，可整組安全剔除）
    const ry = it.ry ?? 0;
    const dirBin = ((Math.round(ry / (Math.PI * 0.5)) % 4) + 4) & 3;
    const k = ((Math.floor(it.x / 64) + 64) * 256 + (Math.floor(it.z / 64) + 64)) * 4 + dirBin;
    let g = groups.get(k);
    if (!g) groups.set(k, g = []);
    g.push(i);
  }
  const srcMat = new Float32Array(N * 16);
  const srcCol = hasColor ? new Float32Array(N * 3) : null;
  const srcSlot = hasSlot ? new Float32Array(N) : null;
  const indexMap = new Int32Array(N);
  const cCount = groups.size;
  const cBox = new Float32Array(cCount * 7);   // cx, cy, cz, r, nx, nz, sinCone
  const cStart = new Int32Array(cCount), cLen = new Int32Array(cCount);
  let cursor = 0, ci = 0;
  for (const list of groups.values()) {
    const start = cursor;
    let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    let sumNx = 0, sumNz = 0;
    for (let j = 0; j < list.length; j++) {
      const orig = list[j], it = items[orig], dst = cursor++;
      indexMap[orig] = dst;
      const ry = it.ry ?? 0;
      dummy.position.set(it.x, it.y, it.z);
      dummy.scale.set(it.sx ?? 1, it.sy ?? 1, it.sz ?? 1);
      dummy.rotation.y = ry;
      dummy.updateMatrix();
      srcMat.set(dummy.matrix.elements, dst * 16);
      sumNx += Math.sin(ry); sumNz += Math.cos(ry);
      if (hasColor) {
        tmpColor.set(it.c ?? 0xffffff);
        srcCol[dst * 3] = tmpColor.r; srcCol[dst * 3 + 1] = tmpColor.g; srcCol[dst * 3 + 2] = tmpColor.b;
      }
      if (hasSlot) srcSlot[dst] = it.slot;
      const rPad = Math.max(it.sx ?? 1, it.sy ?? 1, it.sz ?? 1) * 1.1;
      if (it.x - rPad < minX) minX = it.x - rPad; if (it.x + rPad > maxX) maxX = it.x + rPad;
      if (it.y - rPad < minY) minY = it.y - rPad; if (it.y + rPad > maxY) maxY = it.y + rPad;
      if (it.z - rPad < minZ) minZ = it.z - rPad; if (it.z + rPad > maxZ) maxZ = it.z + rPad;
    }
    const cx = (minX + maxX) * 0.5, cy = (minY + maxY) * 0.5, cz = (minZ + maxZ) * 0.5;
    const r = Math.hypot(maxX - cx, maxY - cy, maxZ - cz) + 1.5;
    const nl = Math.hypot(sumNx, sumNz) || 1;
    const nx = sumNx / nl, nz = sumNz / nl;
    // 計算群內最大法線偏角之餘弦，確保任一斜交燈面皆不被誤剔除
    let minCos = 1;
    for (let j = 0; j < list.length; j++) {
      const ry = items[list[j]].ry ?? 0;
      const d = Math.sin(ry) * nx + Math.cos(ry) * nz;
      if (d < minCos) minCos = d;
    }
    const o7 = ci * 7;
    cBox[o7] = cx; cBox[o7 + 1] = cy; cBox[o7 + 2] = cz; cBox[o7 + 3] = r;
    cBox[o7 + 4] = nx; cBox[o7 + 5] = nz; cBox[o7 + 6] = Math.sqrt(Math.max(0, 1 - minCos * minCos));
    cStart[ci] = start; cLen[ci] = cursor - start;
    ci++;
  }
  if (glow) initSharedGlow(scene, 3072);
  const passes = Array.from({ length: SIG_SLOTS }, (_, pi) => {
    const g = instanceGeometry(baseGeo);
    const slotAttr = hasSlot ? new THREE.InstancedBufferAttribute(new Float32Array(N), 1).setUsage(THREE.DynamicDrawUsage) : null;
    if (slotAttr) g.setAttribute('aSlot', slotAttr);
    const mesh = new THREE.InstancedMesh(g, mat, N);
    mesh.userData.perfCat = '號誌';
    mesh.userData._managed = true;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    if (hasColor) mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(N * 3), 3).setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false; mesh.count = 0; mesh.visible = false;
    // 柔光只在主畫面繪製（slot 4），寫入共用 lampGlow 緩衝與車流柔光合併 1 次繪製
    const glowMat = glow && pi === 4 ? new Float32Array(N * 16) : null;
    const glowCol = glow && pi === 4 ? new Float32Array(N * 3) : null;
    freezeStatic(mesh);
    citySlotGroups[pi].add(mesh);
    return { mesh, glowMat, glowCol, slotAttr,
      nearby: new Uint32Array(cCount), nearbyCount: 0, anchorX: NaN, anchorZ: NaN,
      visible: new Uint32Array(cCount), visibleCount: 0, planes: new Float64Array(24), camX: NaN, camZ: NaN, far: NaN, valid: false, colorDirty: true, count: 0, glowCount: 0 };
  });
  let lastSlot = -1;
  const pool = {
    srcMat, srcCol, srcSlot, indexMap, passes,
    hideAll() {
      if (lastSlot >= 0) { passes[lastSlot].mesh.visible = false; lastSlot = -1; }
    },
    setColor(origIdx, color) {
      const dst = indexMap[origIdx] * 3;
      if (srcCol[dst] === color.r && srcCol[dst + 1] === color.g && srcCol[dst + 2] === color.b) return;
      srcCol[dst] = color.r; srcCol[dst + 1] = color.g; srcCol[dst + 2] = color.b;
      for (let i = 0; i < SIG_SLOTS; i++) passes[i].colorDirty = true;
    },
    prepare(cam, frustum, slot, warmup) {
      const si = slot >= 0 && slot < SIG_SLOTS ? slot : 4;
      const cur = passes[si];
      if (lastSlot >= 0 && lastSlot !== si) passes[lastSlot].mesh.visible = false;
      const pl = frustum.planes;
      const p0x = pl[0].normal.x, p0y = pl[0].normal.y, p0z = pl[0].normal.z, p0c = pl[0].constant;
      const p1x = pl[1].normal.x, p1y = pl[1].normal.y, p1z = pl[1].normal.z, p1c = pl[1].constant;
      const p2x = pl[2].normal.x, p2y = pl[2].normal.y, p2z = pl[2].normal.z, p2c = pl[2].constant;
      const p3x = pl[3].normal.x, p3y = pl[3].normal.y, p3z = pl[3].normal.z, p3c = pl[3].constant;
      const p4x = pl[4].normal.x, p4y = pl[4].normal.y, p4z = pl[4].normal.z, p4c = pl[4].constant;
      const p5x = pl[5].normal.x, p5y = pl[5].normal.y, p5z = pl[5].normal.z, p5c = pl[5].constant;
      const camX = cam.position.x, camZ = cam.position.z, farLim = cam.far;
      // 視錐與鏡頭位置未變動時略過全部叢集剔除
      let sameView = false;
      if (!warmup && cur.valid && Math.abs(camX - cur.camX) <= 1e-4 && Math.abs(camZ - cur.camZ) <= 1e-4 && farLim === cur.far) {
        const sp = cur.planes;
        if (Math.abs(p0x - sp[0]) <= 1e-5 && Math.abs(p0y - sp[1]) <= 1e-5 && Math.abs(p0z - sp[2]) <= 1e-5 && Math.abs(p0c - sp[3]) <= 1e-5 &&
            Math.abs(p1x - sp[4]) <= 1e-5 && Math.abs(p1y - sp[5]) <= 1e-5 && Math.abs(p1z - sp[6]) <= 1e-5 && Math.abs(p1c - sp[7]) <= 1e-5 &&
            Math.abs(p2x - sp[8]) <= 1e-5 && Math.abs(p2y - sp[9]) <= 1e-5 && Math.abs(p2z - sp[10]) <= 1e-5 && Math.abs(p2c - sp[11]) <= 1e-5 &&
            Math.abs(p3x - sp[12]) <= 1e-5 && Math.abs(p3y - sp[13]) <= 1e-5 && Math.abs(p3z - sp[14]) <= 1e-5 && Math.abs(p3c - sp[15]) <= 1e-5 &&
            Math.abs(p4x - sp[16]) <= 1e-5 && Math.abs(p4y - sp[17]) <= 1e-5 && Math.abs(p4z - sp[18]) <= 1e-5 && Math.abs(p4c - sp[19]) <= 1e-5 &&
            Math.abs(p5x - sp[20]) <= 1e-5 && Math.abs(p5y - sp[21]) <= 1e-5 && Math.abs(p5z - sp[22]) <= 1e-5 && Math.abs(p5c - sp[23]) <= 1e-5) {
          sameView = true;
        }
      }
      if (sameView && !(hasColor && cur.colorDirty)) {
        cur.mesh.visible = cur.count > 0;
        lastSlot = cur.mesh.visible ? si : -1;
        if (cur.glowMat) setSharedGlowSource(0, cur.glowMat, cur.glowCol, cur.glowCount, 0, false);
        return;
      }
      const { nearby, visible } = cur;
      let listChanged = !cur.valid || warmup;
      if (!sameView) {
        const sp = cur.planes;
        sp[0] = p0x; sp[1] = p0y; sp[2] = p0z; sp[3] = p0c;
        sp[4] = p1x; sp[5] = p1y; sp[6] = p1z; sp[7] = p1c;
        sp[8] = p2x; sp[9] = p2y; sp[10] = p2z; sp[11] = p2c;
        sp[12] = p3x; sp[13] = p3y; sp[14] = p3z; sp[15] = p3c;
        sp[16] = p4x; sp[17] = p4y; sp[18] = p4z; sp[19] = p4c;
        sp[20] = p5x; sp[21] = p5y; sp[22] = p5z; sp[23] = p5c;
        // 鏡頭離中心 32 m 內，依三角不等式，圈外的群不可能通過原距離測試。
        // 只快取候選群，依原順序逐格重算距離、朝向與六個視錐平面。
        const ax = camX - cur.anchorX, az = camZ - cur.anchorZ;
        if (warmup || !cur.valid || farLim !== cur.far || ax * ax + az * az > 32 * 32) {
          cur.anchorX = camX; cur.anchorZ = camZ;
          let count = 0;
          for (let i = 0, o = 0; i < cCount; i++, o += 7) {
            const dx = cBox[o] - camX, dz = cBox[o + 2] - camZ, lim = farLim + cBox[o + 3] + 32 + 1e-6;
            if (warmup || dx * dx + dz * dz <= lim * lim) nearby[count++] = i;
          }
          cur.nearbyCount = count;
        }
        cur.camX = camX; cur.camZ = camZ; cur.far = farLim;
        let count = 0;
        for (let j = 0; j < cur.nearbyCount; j++) {
          const i = nearby[j], o7 = i * 7;
          let v = 1;
          if (!warmup) {
            const cx = cBox[o7], cy = cBox[o7 + 1], cz = cBox[o7 + 2], r = cBox[o7 + 3];
            const dx = cx - camX, dz = cz - camZ, lim = farLim + r, d2 = dx * dx + dz * dz;
            if (d2 > lim * lim) v = 0;
            else {
              // 背面群剔除：向量(群→鏡頭) = (-dx, -dz)；若完全背對鏡頭則 FrontSide 不可見
              const dot = -dx * cBox[o7 + 4] - dz * cBox[o7 + 5];
              if (dot < -(r + Math.sqrt(d2) * cBox[o7 + 6])) v = 0;
              else if (
                p0x * cx + p0y * cy + p0z * cz + p0c + r < 0 ||
                p1x * cx + p1y * cy + p1z * cz + p1c + r < 0 ||
                p2x * cx + p2y * cy + p2z * cz + p2c + r < 0 ||
                p3x * cx + p3y * cy + p3z * cz + p3c + r < 0 ||
                p4x * cx + p4y * cy + p4z * cz + p4c + r < 0 ||
                p5x * cx + p5y * cy + p5z * cz + p5c + r < 0) v = 0;
            }
          }
          if (!v) continue;
          if (visible[count] !== i) { visible[count] = i; listChanged = true; }
          count++;
        }
        if (count !== cur.visibleCount) listChanged = true;
        cur.visibleCount = count;
      }
      if (!listChanged && !(hasColor && cur.colorDirty)) {
        cur.mesh.visible = cur.count > 0;
        lastSlot = cur.mesh.visible ? si : -1;
        if (cur.glowMat) setSharedGlowSource(0, cur.glowMat, cur.glowCol, cur.glowCount, 0, false);
        return;
      }
      cur.valid = !warmup;
      const mArr = cur.mesh.instanceMatrix.array;
      const cArr = hasColor ? cur.mesh.instanceColor.array : null;
      const sArr = hasSlot ? cur.slotAttr.array : null;
      const gMat = cur.glowMat;
      const gCol = cur.glowCol;
      let n = 0, gn = 0;
      for (let j = 0; j < cur.visibleCount; j++) {
        const i = visible[j];
        const s0 = cStart[i], cnt = cLen[i];
        if (listChanged) {
          mArr.set(srcMat.subarray(s0 * 16, (s0 + cnt) * 16), n * 16);
          if (hasSlot) sArr.set(srcSlot.subarray(s0, s0 + cnt), n);
        }
        if (hasColor) {
          cArr.set(srcCol.subarray(s0 * 3, (s0 + cnt) * 3), n * 3);
          if (gMat) {
            for (let k = 0; k < cnt; k++) {
              const sc3 = (s0 + k) * 3, cr = srcCol[sc3], cg = srcCol[sc3 + 1], cb = srcCol[sc3 + 2];
              if (cr > 0.36 || cg > 0.36 || cb > 0.36) {
                const gm16 = gn * 16, sm16 = (s0 + k) * 16, gc3 = gn * 3;
                for (let j = 0; j < 16; j++) gMat[gm16 + j] = srcMat[sm16 + j];
                gCol[gc3] = cr; gCol[gc3 + 1] = cg; gCol[gc3 + 2] = cb;
                gn++;
              }
            }
          }
        }
        n += cnt;
      }
      cur.count = n;
      cur.mesh.count = n;
      cur.mesh.visible = n > 0;
      lastSlot = n > 0 ? si : -1;
      if (cur.glowMat) {
        cur.glowCount = gn;
        setSharedGlowSource(0, cur.glowMat, cur.glowCol, gn, 0, true);
      }
      if (n > 0) {
        if (listChanged) {
          cur.mesh.instanceMatrix.clearUpdateRanges();
          cur.mesh.instanceMatrix.addUpdateRange(0, n * 16);
          cur.mesh.instanceMatrix.needsUpdate = true;
          if (hasSlot) {
            cur.slotAttr.clearUpdateRanges();
            cur.slotAttr.addUpdateRange(0, n);
            cur.slotAttr.needsUpdate = true;
          }
        }
        if (hasColor && (listChanged || cur.colorDirty)) {
          cur.mesh.instanceColor.clearUpdateRanges();
          cur.mesh.instanceColor.addUpdateRange(0, n * 3);
          cur.mesh.instanceColor.needsUpdate = true;
        }
      }
      if (hasColor) cur.colorDirty = false;
    },
  };
  signalPools.push(pool);
  return pool;
}

function makeSignalAtlasMesh(items, tex, transparent, uUv, uTint, count) {
  const N = count;
  const g = new THREE.PlaneGeometry(1, 1);
  const mat = glowing(basic(0xffffff, { map: tex, transparent, depthWrite: !transparent,
    ...faceOffset(transparent ? 5 : 2) }));
  mat.customProgramCacheKey = () => 'sigAtlas_' + N + '_' + (transparent ? 1 : 0);
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uUv = { value: uUv };
    shader.uniforms.uTint = { value: uTint };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nattribute float aSlot;\nuniform vec4 uUv[${N}];\nuniform vec3 uTint[${N}];\nvarying vec3 vSlotTint;\n`)
      .replace('#include <uv_vertex>', '#include <uv_vertex>\nint _sIdx = int(aSlot + 0.5);\nvMapUv = uv * uUv[_sIdx].zw + uUv[_sIdx].xy;\nvSlotTint = uTint[_sIdx];\n');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vSlotTint;\n')
      .replace('#include <map_fragment>', '#include <map_fragment>\ndiffuseColor.rgb *= vSlotTint;\n');
  };
  // 透明圖集前段是逐點倒數，只有後段的箭頭需要網點。
  if (transparent) ledFace(mat, KEYS.length);
  return createSignalPool(g, mat, items, { hasSlot: true });
}
let sigTransTex, sigTransCols, sigTransUv, sigTransTint;
let sigOpqTex, sigOpqCols, sigOpqUv, sigOpqTint, manRedUv, manGreenUv;
function scaledPart(it, x, y, z, scale) {
  it.x = x + (it.x - x) * scale;
  it.y = y + (it.y - y) * scale;
  it.z = z + (it.z - z) * scale;
  it.sx = (it.sx ?? 1) * scale;
  it.sy = (it.sy ?? 1) * scale;
  it.sz = (it.sz ?? 1) * scale;
  return it;
}
// 找鋪面高度（-0.4 到 0.6 之間最高的朝上三角形，沒有就 0）。幾百支桿子逐一對全城三角形做射線很慢，先依 16 公尺方格分好
function groundFinder(meshes) {
  const SIZE = 16, cells = new Map(), wide = [];
  for (const { geometry } of meshes) {
    const pos = geometry.attributes.position.array, index = geometry.index.array;
    for (let t = 0; t < index.length; t += 3) {
      const a = index[t] * 3, b = index[t + 1] * 3, c = index[t + 2] * 3;
      const ax = pos[a], az = pos[a + 2], bx = pos[b], bz = pos[b + 2], cx = pos[c], cz = pos[c + 2];
      const area = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
      if (!(area > 0)) continue;   // 背面或直立的面
      const tri = [pos, a, b, c, area];
      const x0 = Math.floor(Math.min(ax, bx, cx) / SIZE), x1 = Math.floor(Math.max(ax, bx, cx) / SIZE), z0 = Math.floor(Math.min(az, bz, cz) / SIZE), z1 = Math.floor(Math.max(az, bz, cz) / SIZE);
      if ((x1 - x0 + 1) * (z1 - z0 + 1) > 64) { wide.push(tri); continue; }
      for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) { const key = x * 4096 + z, list = cells.get(key); if (list) list.push(tri); else cells.set(key, [tri]); }
    }
  }
  return (x, z) => {
    let best = -Infinity;
    for (const list of [wide, cells.get(Math.floor(x / SIZE) * 4096 + Math.floor(z / SIZE)) ?? []]) for (const [pos, a, b, c, area] of list) {
      const ax = pos[a] - x, az = pos[a + 2] - z, bx = pos[b] - x, bz = pos[b + 2] - z, cx = pos[c] - x, cz = pos[c + 2] - z;
      const u = bz * cx - bx * cz, v = cz * ax - cx * az, w = az * bx - ax * bz;
      if (u < 0 || v < 0 || w < 0) continue;
      const y = (u * pos[a + 1] + v * pos[b + 1] + w * pos[c + 1]) / area;
      if (y <= 0.6 && y >= -0.4 && y > best) best = y;
    }
    return best === -Infinity ? 0 : best;
  };
}
// ───────── 紅綠燈 ─────────
// 時相在 js/roadnet.js：同一類路口（一般兩相位分奇偶、保護左轉、圓環三相位）的同一組燈一起變，材質才能共用
export const lightFor = (h, left = false) => phaseState(h.to.cls, h.armIn.group, app.time, left && protectedLeft(h));   // 從半邊 h 開進路口看到的燈
export const redLeftFor = (h) => redLeftOf(h.to.cls, h.armIn.group, app.time);
export const arrowFor = (h) => protectedLeft(h) && arrowOn(h.to.cls, h.armIn.group, app.time);
export const walkLeftFor = (arm) => walkLeftOf(arm.node.cls, arm.group, app.time);   // 行人能不能開始過這條路臂（那條路的車紅燈，而且至少還有 1 秒）
export const farLights = [];   // 每個進口停等時看的遠燈 { h, x, z, a }，測試用
export const farTilts = [], FAR_TILT = 15 * Math.PI / 180;   // 帽簷伸出 0.55 m、比燈面大 0.08 m：偏 15 度只遮到燈面邊緣，秒數完整
const KEYS = [];   // { key, cls, g }
const keyOf = (h) => { const key = signalKey(h); if (!KEYS.some((k) => k.key === key)) KEYS.push({ key, cls: h.to.cls, g: h.armIn.group }); return key; };
{
  const arrowFaces = { L: [], S: [], R: [] };
  const hangers = [], poles = [], arms = [], brackets = [], corners = new Map(), heads = [], visors = [], pedBox = [], pedHoods = [], bezels = [], lamps = {}, counts = {}, pedNums = {}, pedMen = {};
  const groundAt = groundFinder(groundSurfaces);
  // 從實際鋪面往下埋 2 公分。若一律從 y = 0 起算，人行道下多出的桿腳會從路緣露出。
  const poleAt = (p, top, originalHeight) => {
    const base = groundAt(p.x, p.z) - 0.02;
    return { x: p.x, y: (base + top) / 2, z: p.z, sy: (top - base) / originalHeight };
  };
  for (const h of HALVES) {
    const n = h.to;
    if (!n.signal) continue;
    // 開進路口的車看的燈：停止線前（斑馬線外側）右邊人行道立一根桿子，橫桿伸到車道上方，掛一組橫式燈頭
    const key = keyOf(h), { slots: front, farVertical } = signalFace(h);
    // 桿上另有一面朝後的遠燈，給對向（同一組號誌）的車看。對面沒有同一組的路臂（丁字路口的直線那邊、圓環）背面不放燈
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
          arrowFaces[t].push({ ...at(0.311), key, phase });
        } else (lamps[key + ':' + LAMP_K[t]] ||= []).push(at(0.308));
        if (t === 'y') (counts[key] ||= []).push(at(0.323));   // 紅燈倒數：秒數蓋在黃燈的燈面上（紅燈時黃燈不亮）
        bezels.push(at(0.288));   // 燈面外圈一圈黑邊
        visors.push(part({ x: ox, y: ly, z: oz, ry: a + Math.PI }));   // 每顆燈上面都有帽簷
      });
    };
    // 不規則路口（#11 追蹤項 17）：進口在停止線前是彎的（正面偏）、或對向進口跟這條路斜交（背面偏），偏超過 10 度時，
    // 近燈也要轉向，對準停止線前 15 m 的駕駛
    const wrap = (x) => Math.abs(Math.atan2(Math.sin(x), Math.cos(x))), hp = Math.atan2(G.tx, G.tz), LIM = 10 * Math.PI / 180;
    const tanAt = (hh, s) => { const P = hh.P(s, 0); return Math.atan2(P.tx, P.tz); };
    const odd = wrap(tanAt(h, h.stopS(false) - 20) - hp) > LIM || (both && wrap(tanAt(opp, opp.stopS(false) - 5) - hp - Math.PI) > LIM);
    const STOPPED = 3;   // 停在停止線前時，駕駛約在線後 3 m
    const aimFrom = (hh, x0, z0, behind = 15) => { const P = hh.P(hh.stopS(false) - behind, hh.type.half / 2), w = warp(P.x, P.z); return Math.atan2(w.x - x0, w.z - z0); };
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
    // 兩邊方向差不多時共用一個雙面燈箱，轉到兩邊的中間；停在停止線後的駕駛看遠燈偏超過 FAR_TILT 才拆成兩個（使用者 2026-12-26：兩個燈箱太多）
    let shared = null;
    if (both) {
      const near = odd ? aimFrom(h, hx, hz) : hd + Math.PI, far = aimFrom(opp, hx, hz, STOPPED);
      const a = far - Math.atan2(Math.sin(far - near - Math.PI), Math.cos(far - near - Math.PI)) / 2;
      const tilt = Math.max(...[0.25, 0.5, 0.75].map((k) => { const P = opp.P(opp.stopS(false) - STOPPED, opp.type.half * k), w = warp(P.x, P.z); return wrap(Math.atan2(w.x - hx, w.z - hz) - a); }));
      farTilts.push(tilt);
      if (tilt < FAR_TILT) shared = a;
    }
    if (!odd && !both) {
      const part = partAt(hx, hz);
      heads.push(part({ sx: front.length * 1.35 / 4.05, x: hx, y: 6.5, z: hz, ry: hd }));   // 燈頭放大（使用者：小螢幕看不清楚）；燈箱基本寬 4.05 放三顆
      emitFace(front, hx, hz, hd + Math.PI, part, 6.5, h);
    } else if (shared !== null) {
      const part = partAt(hx, hz, HY), wide = Math.max(front.length, back.length);
      heads.push(part({ sx: wide * 1.35 / 4.05, x: hx, y: HY, z: hz, ry: shared }));
      emitFace(front, hx, hz, shared + Math.PI, part, HY, h);
      emitFace(back, hx, hz, shared, part, HY, opp);
      hangers.push({ x: hx, y: (HY + 0.675 * size + 6.5) / 2, z: hz, sy: 6.5 - HY - 0.675 * size });
      farLights.push({ h: opp, x: hx, z: hz, a: shared, shared: true });
    } else {
      // 近燈、遠燈各一個單面燈箱，並排吊在同一支橫桿下（使用者 2026-12-23）。遠燈往道路中央那側掛，正對停在停止線前的駕駛，留出轉向後不互相碰到的空隙。
      // 直路的近燈跟橫桿平行，彎的進口才轉向停止線前 15 m 的駕駛
      hangHead(front, hx, hz, odd ? aimFrom(h, hx, hz) : hd + Math.PI, h);
      if (both) {
        const t = (front.length + back.length) * 1.35 * size / 2 + 0.9, bx = hx + lx * t, bz = hz + lz * t;
        const a = aimFrom(opp, bx, bz, STOPPED);
        hangHead(back, bx, bz, a, opp);
        farLights.push({ h: opp, x: bx, z: bz, a, turn: wrap(a - hd) });
        reach = arm + t;
      }
    }
    const barLen = reach + (both && shared === null ? 0.3 : both ? 0.5 : 1.6);   // 並排時收在外側吊桿旁；只有一個燈箱時尾端在燈箱裡面（燈箱半寬 2.025、圓角 0.16）
    arms.push({ x: p.x + lx * barLen / 2, y: 6.5, z: p.z + lz * barLen / 2, sx: barLen, ry: hd });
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
        const angle = aimFrom(h, hx2, hz2, STOPPED);
        const part = (it) => scaledPart(it, hx2, height, hz2, scale);
        const armLen = back - 0.2 * scale;
        const mounts = farVertical ? [height - 1.62 * scale, height + 1.62 * scale] : [height];
        const top = mounts.at(-1) + 0.12;
        poles.push(poleAt(q, top, 6.6));
        for (const y of mounts) arms.push({ x: q.x - fx * armLen / 2, y, z: q.z - fz * armLen / 2, sx: armLen, ry: hd - Math.PI / 2 });
        heads.push(part({ x: hx2, y: height, z: hz2, ry: angle, sx: farVertical ? 1 / 3 : front.length / 3, sy: farVertical ? front.length : 1 }));
        emitFace(front, hx2, hz2, angle, part, height, h, farVertical);
        farLights.push({ h, x: hx2, z: hz2, a: angle, turn: 0 });
      }
    }

    // 只替有斑馬線的進口登記行人燈，車用號誌仍獨立運作。
    if (h.xwalk == null) continue;
    const cross = h.sOut - XWALK - 1.5;
    const end = side => {
      const s = cross + h.xs(side * (side > 0 ? h.type.half : h.rev.type.half));
      const lat = side > 0 ? curbLat(h,s) : -curbLat(h.rev,h.len-s);
      const v = h.P(s,lat);
      return warp(v.x,v.z);
    };
    corners.set(h.armIn,{id:h.id,key,size,p,right:end(1),left:end(-1)});
  }
  // 從各條斑馬線的兩端分配燈箱。丁字路口平直側的兩根桿相隔一整個路口，
  // 不可把對向進口的行人燈掛到這端，否則會朝著沒有斑馬線的方向。
  const mountsByPost = new Map();
  function assign(post,size,face) {
    if (!mountsByPost.has(post)) mountsByPost.set(post,{size,targets:[]});
    mountsByPost.get(post).targets.push(face);
  }
  for (const [arm,{id,key,size,p,left,right}] of corners) {
    assign(p,size,[key,left,id]);
    const next=arm.cornerNext.B;
    let other=corners.get(next)?.p;
    // 斜交或寬路口兩端退縮不同。離端點太遠就改用短桿，避免燈面斜穿路口。
    if (!other || next===arm.opp || next.opp===arm || Math.hypot(other.x-left.x,other.z-left.z)>6) {
      const h=arm.in;
      const s=h.sOut-(XWALK+3.2)+h.xs(-h.rev.type.half);
      const g=h.P(s,-curbLat(h.rev,h.len-s)-1.1);
      other=warp(g.x,g.z);
      poles.push(poleAt(other,3.85,6.6));
      OBSTACLES.push({x:g.x,z:g.z,r:.17,name:'撞到行人號誌桿'});
    }
    assign(other,size,[key,right,id]);
  }
  for (const [post,{size,targets}] of mountsByPost) {
    const faces = targets.map(([key,target,crossing]) => {
      const a = Math.atan2(target.x-post.x,target.z-post.z);
      return {key,crossing,a,nx:Math.sin(a),nz:Math.cos(a)};
    });
    const r = .4*size;
    let best;
    for (let i=0;i<32;i++) {
      const t = i*Math.PI/16;
      let score = 0;
      const mounts = faces.map(({key,crossing,a,nx,nz},k) => {
        const d = (k ? -1 : 1)*.68*size;
        const x = Math.cos(t)*d, z = Math.sin(t)*d;
        const q = {x:post.x+x,z:post.z+z};
        const center = unwarp(q.x+nx*.08*size,q.z+nz*.08*size);
        const clearance = offRoad(center.x,center.z)-r;
        // 面向外側，避免桿身遮燈；最小淨空優先。
        score += (x*nx+z*nz) + 100*Math.min(0,clearance-.06);
        return {key,crossing,a,nx,nz,x,z,q,center};
      });
      if (!best || score>best.score) best = {score,mounts};
    }
    for (const {key,crossing,a,nx,nz,x,z,q,center} of best.mounts) {
      for (const y of [2.95 - .48 * size, 2.95 + .48 * size]) brackets.push({
        x: post.x + x / 2, y, z: post.z + z / 2, sx: Math.hypot(x,z), ry: Math.atan2(-z,x)
      });
      // 行人號誌改用對齊外殼、遮陽罩與安裝支架的 3D 碰撞體；四周加 2 cm 視覺包絡防貼邊穿模。
      const blx = z * nx - x * nz, blz = -(x * nx + z * nz);
      const collision = collideBody([
        collideRect(.31 * size + .02, .15 * size + .02, .06 * size, 2.95 - .625 * size - .02, 2.95 + .625 * size),
        collideRect(.30 * size + .02, .075 * size + .02, .02 * size, 2.95 - .555 * size - .02, 2.95 + .595 * size, 0, .185 * size),
        collideCapsule(0, 0, blx, blz, .045, 2.95 - .48 * size - .045, 2.95 - .48 * size + .045),
        collideCapsule(0, 0, blx, blz, .045, 2.95 + .48 * size - .045, 2.95 + .48 * size + .045),
      ], q.x, q.z, a);
      OBSTACLES.push({...center, r, size, qx: q.x, qz: q.z, collision, name: '撞到行人號誌', post, facing:a, crossing});
      const pedPart = (it) => scaledPart(it, q.x, 2.95, q.z, size);
      pedBox.push(pedPart({ x: q.x, y: 2.95, z: q.z, ry: a }));
      (pedNums[key] ||= []).push(pedPart({ x: q.x + nx * 0.16, y: 3.26, z: q.z + nz * 0.16, sx: 0.54, sy: 0.54, ry: a }));
      (pedMen[key] ||= []).push(pedPart({ x: q.x + nx * 0.16, y: 2.68, z: q.z + nz * 0.16, sx: 0.54, sy: 0.54, ry: a }));
      for (const hy of [3.26, 2.68]) pedHoods.push(pedPart({ x: q.x + nx * 0.08, y: hy, z: q.z + nz * 0.08, ry: a }));   /* 罩子根部插進外殼 7 公分：外殼邊緣是圓角，太淺會留縫 */
    }
  }
  // 路燈：最後才放，避開號誌桿、行道樹、圍牆與候車亭。桿件併入城市靜態網格，發光的部分另用一次繪製畫完全部
  {
    const sites = lampSites(OBSTACLES, STOP_LAYOUT.phys), models = new Map(), pools = [], bulbs = [];
    for (const l of sites) {
      OBSTACLES.push({ x: l.x, z: l.z, r: LAMP_R, name: '撞到路燈' });
      const w = warp(l.x, l.z), a = warpH(l.x, l.z, Math.atan2(l.ax, l.az)), along = warpH(l.x, l.z, Math.atan2(l.tx, l.tz));
      const ux = Math.sin(a), uz = Math.cos(a), top = l.y + l.h, bulb = l.arm + 0.44, key = l.h + ',' + l.arm;
      if (!models.has(key)) models.set(key, []);
      models.get(key).push({ x: w.x, y: l.y, z: w.z, ry: a });
      bulbs.push([w.x + ux * bulb, top - LAMP_DROP + 0.021, w.z + uz * bulb, ux, uz]);
      const reach = bulb + 1.8;
      pools.push({ x: w.x + ux * reach, z: w.z + uz * reach, tx: Math.sin(along), tz: Math.cos(along), y: top, long: l.h * 2.35, wide: l.wide });
    }
    for (const [key, items] of models) cityChunker.addInstances(streetLampGeo(...key.split(',').map(Number)), null, items);
    setLampMap(pools, puddleSites());
    const glow = freezeStatic(streetLampGlow(bulbs));
    const dots = noseReflectors();
    scene.add(glow, dots);
    onEnvironment((e) => { for (const m of [glow, dots]) { m.userData.lit = e.time !== 'day'; m.visible = m.userData.lit && !app.school; } });
  }
  // 燈頭、行人號誌外殼、遮陽罩與桿件全併入城市靜態網格（省 8+ 次繪製，並使後照鏡可裁切視野外號誌）
  const openBelow = (g) => { const [side, top] = g.groups; g.setIndex([...g.index.array.slice(0, side.count + top.count)]); return g; };   // 桿底埋在地下，不畫
  const rb = (w2, h2, d2, r, detail) => boxGeo([[w2, h2, d2, 0, 0, 0, HOUSING, r]], detail);
  cityChunker.addInstances(openBelow(new THREE.CylinderGeometry(0.14, 0.17, 6.6, 10)), 0x4a4f57, poles);
  cityChunker.addInstances(new THREE.CylinderGeometry(0.1, 0.1, 1, 8).rotateZ(Math.PI / 2), 0x4a4f57, arms);
  cityChunker.addInstances(new THREE.CylinderGeometry(.045,.045,1,6,1,true).rotateZ(Math.PI/2), HOUSING, brackets);
  if (hangers.length) cityChunker.addInstances(new THREE.CylinderGeometry(0.05, 0.05, 1, 6), 0x4a4f57, hangers);
  cityChunker.addInstances(rb(4.05, 1.35, 0.55, 0.16, 1), null, heads);
  // 帽簷：圓弧狀（半圓筒，罩住燈面的上半與兩側，約 220 度），往車子來的方向（-z）伸出 0.55 公尺。根部插進燈箱 8 公分，燈箱上緣是圓角，只貼齊正面會留縫、看得到裡面的燈
  cityChunker.addInstances(new THREE.CylinderGeometry(0.56, 0.56, 0.63, 12, 1, true, Math.PI - 1.92, 3.84).rotateX(Math.PI / 2).translate(0, 0, -0.51), HOUSING, visors, { doubleSide: true });
  cityChunker.addInstances(rb(0.62, 1.25, 0.3, 0.06, 1), null, pedBox);   // 圓角只有 6 公分，切一段就夠
  {
    // 罩子根部插在外殼裡，那一端的端面看不到，不畫
    // 兩格中心相距 0.58，罩高 0.59 讓上格側片接到下格頂片，中間不留縫
    const hood = hoodGeo(0.6, 0.59, 0.18, 0.025, 0.05, 2), P = hood.attributes.position, idx = [];
    for (let i = 0; i < P.count; i += 3) if (Math.max(P.getZ(i), P.getZ(i + 1), P.getZ(i + 2)) > 1e-6) idx.push(i, i + 1, i + 2);
    hood.clearGroups(); hood.setIndex(idx);
    cityChunker.addInstances(hood, HOUSING, pedHoods);
  }
  if (cityMeta) {
    cityChunker.flush();
  } else {
    for (const m of cityChunker.flush(true)) {
      queueCellCull(m, { doIndex: true, onDone: citySave ? (mesh, cell) => { if (cell) citySave.chunks.push({ mesh, cell }); } : null });
    }
  }
  await flushCellCullBatch(true);
  if (citySave && citySave.grounds.length === 2 && citySave.houses && citySave.housesTex && citySave.chunks.length && citySave.aoTex) {
    // 先把所有幾何與分格表打包進單一扁平 ArrayBuffer，背景一次寫入 IndexedDB（避免 5000+ 巢狀物件結構化複製）
    const snapEntry = (item) => ({ g: serializeGeometry(item.mesh.geometry), c: item.cell });
    const rawGrounds = citySave.grounds.map(snapEntry);
    const rawHouses = snapEntry(citySave.houses);
    const rawCanopies = citySave.canopies.map(snapEntry);
    const rawChunks = citySave.chunks.map(snapEntry);
    cachePut('city-bundle', () => {
      const packer = createBlobPacker();
      const repack = ({ g, c }) => {
        const attrs = {};
        for (const k in g.attrs) attrs[k] = { ...g.attrs[k], a: packer.add(g.attrs[k].a) };
        return {
          geo: { ...g, attrs, idx: packer.add(g.idx) },
          cell: packCellData(c, packer),
        };
      };
      const aCv = citySave.aoTex.image, aRgba = citySave.aoTex.userData.g.getImageData(0, 0, aCv.width, aCv.height).data;
      const aoR = new Uint8Array(aCv.width * aCv.height);
      for (let i = 0, p = 0; i < aoR.length; i++, p += 4) aoR[i] = aRgba[p];
      const hCv = citySave.housesTex.image, hRgba = citySave.housesTex.userData.g.getImageData(0, 0, hCv.width, hCv.height).data;
      const meta = {
        buildings: citySave.buildings,
        treeObs: citySave.treeObs,
        ao: { w: aCv.width, h: aCv.height, r: packer.add(aoR) },
        housesMap: { w: hCv.width, h: hCv.height, rgba: packer.add(hRgba) },
        grounds: rawGrounds.map(repack),
        houses: repack(rawHouses),
        canopies: rawCanopies.map(repack),
        chunks: rawChunks.map(repack),
      };
      return { meta: JSON.stringify(meta), buf: packer.finish() };
    });
  }
  tagNew('城市分塊');   // 同一網格含植栽、分隔島、牆面、燈桿及燈殼。

  // 燈框與燈面同為圓形 Basic 實例，合併為單一視錐分群剔除池（並同步剔除柔光實例）
  const circleItems = [];
  for (const it of bezels) circleItems.push({ ...it, sx: (it.sx ?? 1) * 0.54, sy: (it.sy ?? 1) * 0.54, c: 0x050505 });
  const lampStart = circleItems.length;
  for (const id in lamps) { const [key, k] = id.split(':'); for (const it of lamps[id]) circleItems.push({ ...it, sx: (it.sx ?? 1) * 0.48, sy: (it.sy ?? 1) * 0.48, c: LAMP_OFF[+k], key, k: +k }); }
  const disc = new THREE.CircleGeometry(1, 22);
  disc.setIndex(Array.from({ length: 20 }, (_, i) => [i + 2, i + 3, 1]).flat());   // 從圓周上一點展開，不需要圓心，少兩個三角形
  const lampPool = createSignalPool(disc, ledFace(glowing(basic(0xffffff, faceOffset(2)))), circleItems, { hasColor: true, glow: true });
  for (let i = lampStart; i < circleItems.length; i++) { const it = circleItems[i], set = lampSets[it.key] ||= []; (set[it.k] ||= []).push([lampPool, i]); }

  // 帽簷內側的反光：圓燈與箭頭共用一個剔除池，燈色跟著號誌換
  const visorItems = [];
  for (const id in lamps) { const [key, k] = id.split(':'); for (const it of lamps[id]) visorItems.push({ ...it, c: 0, key, k: +k }); }
  for (const kind in arrowFaces) for (const it of arrowFaces[kind]) visorItems.push({ ...it, c: 0, arrow: kind });
  const visor = visorGlow(), visorPool = createSignalPool(visor.geo, visor.mat, visorItems, { hasColor: true });
  visorItems.forEach((it, i) => {
    if (it.arrow) (((arrowVisors[it.key] ??= [{}, {}])[it.phase][it.arrow]) ??= []).push([visorPool, i]);
    else if (it.k === 1) (countVisors[it.key] ??= []).push([visorPool, i]);   // 黃燈的帽簷也會被紅燈秒數照亮，另外換色
    else lampSets[it.key][it.k].push([visorPool, i]);
  });

  // 行人號誌的方形淺罩：上格與下格
  const pedVisorItems = [];
  [pedNums, pedMen].forEach((faces, cell) => { for (const key in faces) for (const it of faces[key]) pedVisorItems.push({ ...it, sx: it.sx / 0.54, sy: it.sy / 0.54, c: 0, key, cell }); });
  const pedVisor = visorGlow(true), pedVisorPool = createSignalPool(pedVisor.geo, pedVisor.mat, pedVisorItems, { hasColor: true });
  pedVisorItems.forEach((it, i) => ((pedVisors[it.key] ??= [[], []])[it.cell]).push([pedVisorPool, i]));

  // 各組紅燈倒數和三種箭頭共用圖集，箭頭依方向與時相分配著色槽。
  const K = KEYS.length, directions = Object.keys(arrowFaces);
  sigTransCols = 4;
  const sigTransRows = Math.ceil((K + directions.length) / sigTransCols);
  sigTransTex = canvasTex(sigTransCols * 64, sigTransRows * 64, (g) => {
    directions.forEach((kind, i) => {
      const cell = K + i;
      g.save(); g.translate((cell % sigTransCols) * 64 + 32, Math.floor(cell / sigTransCols) * 64 + 32);
      g.rotate({ S: 0, L: -Math.PI / 2, R: Math.PI / 2 }[kind]);
      g.shadowColor='#fff'; g.shadowBlur=10;
      g.strokeStyle = '#fff'; g.lineWidth = 7; g.lineJoin = g.lineCap = 'round';
      g.beginPath(); g.moveTo(-19, 0); g.lineTo(0, -22); g.lineTo(19, 0);
      g.moveTo(0, -4); g.lineTo(0, 24); g.stroke();
      g.restore();
    });
  }, 2);
  const tW = sigTransCols * SIG_CELL, tH = sigTransRows * SIG_CELL;
  const tUvList = [], tTintList = [];
  const transItems = [];
  for (let i = 0; i < K; i++) {
    const key = KEYS[i].key;
    countSlots[key] = i;
    tUvList.push(cellUv(sigTransCols, sigTransRows, i, tW, tH));
    tTintList.push(new THREE.Color(0xffffff));
    for (const it of (counts[key] || [])) transItems.push({ ...it, slot: i });
  }
  directions.forEach((kind, i) => {
    for (const it of arrowFaces[kind]) {
      const slots = (arrowSlots[it.key] ??= [{}, {}])[it.phase];
      if (slots[kind] === undefined) {
        slots[kind] = tUvList.length;
        tUvList.push(cellUv(sigTransCols, sigTransRows, K + i, tW, tH));
        tTintList.push(new THREE.Color(LAMP_OFF[2]));
      }
      transItems.push({ ...it, slot: slots[kind] });
    }
  });
  sigTransUv = new Float32Array(tUvList.length * 4);
  sigTransTint = new Float32Array(tTintList.length * 3);
  tUvList.forEach((v, i) => v.toArray(sigTransUv, i * 4));
  tTintList.forEach((c, i) => c.toArray(sigTransTint, i * 3));
  if (transItems.length) makeSignalAtlasMesh(transItems, sigTransTex, true, sigTransUv, sigTransTint, tUvList.length);

  // 不透明行人號誌（各組行人倒數 + 紅人及綠人步態圖格）合為單一圖集與單次繪製（~14 → 1 次繪製；小人走路與閃爍僅改 uniform，零貼圖上傳）
  sigOpqCols = 4;
  const sigOpqRows = Math.ceil((K + 1 + walkPoses.length) / sigOpqCols);
  sigOpqTex = canvasTex(sigOpqCols * 64, sigOpqRows * 64, (g) => {
    const putMan = (cellIdx, color, pose) => drawManAt(g, (cellIdx % sigOpqCols) * 64, Math.floor(cellIdx / sigOpqCols) * 64, color, pose);
    putMan(K, '#ff2a2a', null);
    walkPoses.forEach((pose,i) => putMan(K + 1 + i, '#00efbe', pose));
  }, 2);
  const oW = sigOpqCols * SIG_CELL, oH = sigOpqRows * SIG_CELL;
  manRedUv = cellUv(sigOpqCols, sigOpqRows, K, oW, oH);
  manGreenUv = walkPoses.map((_,i) => cellUv(sigOpqCols, sigOpqRows, K + 1 + i, oW, oH));
  const oUvList = [], oTintList = [];
  const opqItems = [];
  for (let i = 0; i < K; i++) {
    const key = KEYS[i].key;
    pedNumSlots[key] = i;
    KEYS[i].digitUv = cellUv(sigOpqCols, sigOpqRows, i, oW, oH);
    oUvList.push(manRedUv);
    oTintList.push(new THREE.Color(0xffffff));
    for (const it of (pedNums[key] || [])) opqItems.push({ ...it, slot: i });
  }
  for (let i = 0; i < K; i++) {
    const key = KEYS[i].key, slot = oUvList.length;
    pedManSlots[key] = slot;
    oUvList.push(KEYS[i].digitUv);
    oTintList.push(new THREE.Color(0xffffff));
    for (const it of (pedMen[key] || [])) opqItems.push({ ...it, slot });
  }
  sigOpqUv = new Float32Array(oUvList.length * 4);
  sigOpqTint = new Float32Array(oTintList.length * 3);
  oUvList.forEach((v, i) => v.toArray(sigOpqUv, i * 4));
  oTintList.forEach((c, i) => c.toArray(sigOpqTint, i * 3));
  if (opqItems.length) makeSignalAtlasMesh(opqItems, sigOpqTex, false, sigOpqUv, sigOpqTint, oUvList.length);
}
tagNew('號誌');
cityObjs.push(...scene.children.filter((o) => o.isMesh && !cityObjs.includes(o)));   // 紅綠燈與行人號誌
scene.add(freezeStatic(skyDome()));   // 市區與駕訓班共用，不隨 cityObjs 隱藏
export function updateLights() {   // 每格呼叫；燈色、小人顏色有變才設
  if (app.school) return;
  const time = app.time;
  for (let i = 0; i < KEYS.length; i++) {
    const shown = KEYS[i], { key, cls, g } = shown;
    const st = phaseState(cls, g, time), left = redLeftOf(cls, g, time), arrow = arrowOn(cls, g, time);
    const arrowY = arrowYellow(cls, g, time), on = arrowY ? 1 : 'ryg'.indexOf(st);   // 左轉箭頭熄滅後只亮黃燈，紅燈等黃燈結束才亮
    if (shown.lamp !== on) { shown.lamp = on; for (let k = 0; k < 3; k++) { tmpColor.set(k === on ? LAMP_ON[k] : LAMP_OFF[k]); for (const [pool, n] of (lampSets[key][k] ?? [])) pool.setColor(n, tmpColor); } }
    const slots = arrowSlots[key], arrowState = (arrow ? 2 : 0) | (st === 'g' ? 1 : 0);
    if (slots && shown.arrow !== arrowState) {
      shown.arrow = arrowState;
      for (let phase = 0; phase < 2; phase++) for (const kind in slots[phase]) {
        const lit = arrowState & (1 << phase);
        tmpColor.setHex(lit ? LAMP_ON[2] : LAMP_OFF[2]).toArray(sigTransTint, slots[phase][kind] * 3);
        tmpColor.setHex(lit ? LAMP_ON[2] : 0).multiplyScalar(0.36);   // 箭頭發光面積小，照到帽簷的光約為圓燈三分之一
        for (const [pool, n] of arrowVisors[key][phase][kind]) pool.setColor(n, tmpColor);
      }
    }
    // 車用號誌：紅燈倒數（左轉箭頭亮的時候不顯示）
    const cv = st === 'r' && !arrowY && !(arrow && slots?.[1].L !== undefined) ? Math.ceil(left) : '';
    if (shown.seconds !== cv) { shown.seconds = cv; drawDigitsInAtlas(sigTransTex, sigTransCols, countSlots[key], String(cv), '#ff4030', true); }
    const visorState = on === 1 ? 3 : String(cv).length;   // 0 不亮、1 個位數、2 兩位數、3 黃燈
    if (shown.visor !== visorState) {
      shown.visor = visorState;
      if (visorState === 3) tmpColor.setHex(LAMP_ON[1]);
      else tmpColor.setHex(LAMP_ON[0]).multiplyScalar([0, 0.17, 0.25][visorState]);   // 秒數筆畫細，比箭頭再弱
      for (const [pool, n] of countVisors[key] ?? []) pool.setColor(n, tmpColor);
    }
    // 上格為紅色站立小人或黃字倒數，下格只在通行時顯示綠色行走小人。
    const walkTime = walkLeftOf(cls, g, time), walk = walkTime > 0;
    const num = walk ? Math.ceil(walkTime) : 0;
    const top = pedNumSlots[key], bottom = pedManSlots[key];
    if (shown.num !== num) {
      shown.num = num;
      // 紅燈時清空該組數字圖格，作下方熄滅的燈面。
      drawDigitsInAtlas(sigOpqTex, sigOpqCols, top, walk ? String(num) : '', '#ffc400');
      (walk ? shown.digitUv : manRedUv).toArray(sigOpqUv, top * 4);
    }
    // 以剩餘時間銜接快慢步。最後五秒加倍，亮燈段夠長可看見連續五格步態。
    const hurry = walk && walkTime <= 5;
    const blinkOff = hurry && ((5-walkTime)*2)%1 >= .66;
    const frame = Math.floor((5-walkTime)*(hurry?16:8));
    const count = walkPoses.length;
    const wantIdx = walk ? (frame%count+count)%count : -1;
    if (shown.man !== wantIdx) {
      shown.man = wantIdx;
      (walk ? manGreenUv[wantIdx] : shown.digitUv).toArray(sigOpqUv, bottom * 4);
    }
    if (shown.blink !== blinkOff) { shown.blink = blinkOff; tmpColor.setHex(blinkOff ? 0x202020 : 0xffffff).toArray(sigOpqTint, bottom * 3); }
    // 罩子內側：上格是紅色小人或黃色秒數，下格是綠色小人（閃爍時一起滅）
    const pedState = walk ? (num > 9 ? 2 : 1) + (blinkOff ? 2 : 0) : 0, pv = pedVisors[key];
    if (pv && shown.pedVisor !== pedState) {
      shown.pedVisor = pedState;
      if (walk) tmpColor.setHex(0xffc400).multiplyScalar(num > 9 ? 0.25 : 0.17); else tmpColor.setHex(0xff2a2a).multiplyScalar(0.3);
      for (const [pool, n] of pv[0]) pool.setColor(n, tmpColor);
      tmpColor.setHex(walk && !blinkOff ? 0x00efbe : 0).multiplyScalar(0.3);
      for (const [pool, n] of pv[1]) pool.setColor(n, tmpColor);
    }
  }
}
// ───────── 路線與站牌（依關卡重建）─────────
export const stops = [];   // 這一關的服務站（依站序），元素就是 PHYS 裡的實體站（buildRoute 填上站序、站名與候車人數）
export const PHYS = [];    // 所有一般關卡共用的實體站牌與停靠區（2026-12-08 #11 追蹤項 03）：setRouteLines 建一次，換關卡不重建；非本趟的站一樣看得到，但不在 stops 裡，不會觸發停靠、扣分或站序
const FIG_COLORS = [0xe57373, 0x64b5f6, 0xffd54f, 0x81c784, 0xba68c8, 0xff8a65, 0x4dd0e1, 0xf06292];
const SKINS_W = [0xf1c9a5, 0xe0b48f, 0xc98f6a, 0x9d6b47], PANTS_W = [0x2b3a55, 0x3a3a3f, 0x4a4338, 0x23282f], HAIRS_W = [0x1b1612, 0x2a2018, 0x4a3524, 0x8a8a8a, 0x111111];
// 站牌和過街行人沿用司機的臉與衣服比例。步行時四肢以髖部及肩膀為軸。
export function pedestrianParts(hair = 3, pants = 4) {
  const white = 0xffffff;
  const upper = [[0.44,0.6,0.26,0,0.992,0,white,0.1,'',1]];
  upper.push([0.35,0.122,0.211,0,0.704,0,white,0.049,'',1]);
  passengerHead(0,1.452,0,white,white).forEach((part,i) => {
    part[9] = [2,hair,0,0,2][i];
    upper.push(part);
  });
  const leg = [[0.151,0.702,0.159,0,-0.269,0,white,0.064,'',pants],
    [0.15,0.1,0.239,0,-0.61,0.035,0x20242c,0.045]];
  const arm = [[0.108,0.512,0.118,0,-0.212,0.016,white,0.054,'',1],
    [0.095,0.119,0.108,0,-0.485,0.044,white,0.045,'',2]];
  return { upper, leg, arm };
}
export const passengerGeo = parts => boxGeo(parts,figurePart);
export const walkingGeo = parts => boxGeoTint(parts,p=>figurePart(p,true));
// 遠處候車人不擺動四肢，腰身與衣袖可各合成一件。只留眼睛正面，省掉埋在關節裡的端面。
function distantFigure(upper,leg,arm) {
  upper[0][1] = 0.649;
  upper[0][4] = 0.9675;
  upper.splice(1,1);
  arm[0] = [0.108,0.499,0.128,0,-0.216,0.012,0xffffff,0,'',1];
  const [,head,,left,right,neck] = upper;
  const hide = (p,faces)=>{ p[8] = faces; };
  hide(head,'y+');
  hide(neck,'y+y-');
  hide(leg[0],'y+y-');
  hide(arm[1],'y+');
  for (const eye of [left,right]) hide(eye,'x+x-y+y-z-');
}
function distantPart(part) {
  const omit = part[8];
  if (!omit) return null;
  const {position,normal} = boxTpl.attributes, pos=[],nor=[];
  for (let i=0;i<position.count;i++) {
    const n = [normal.getX(i),normal.getY(i),normal.getZ(i)];
    const axis = n.findIndex(v=>v!==0);
    if (omit.includes('xyz'[axis]+(n[axis]>0 ? '+' : '-'))) continue;
    pos.push(position.getX(i)*part[0],position.getY(i)*part[1],position.getZ(i)*part[2]);
    nor.push(...n);
  }
  return {pos,nor};
}
// rightArm：垂下的右手只給哪一種雨具的人（rain-gear.js 的代號），撐傘的人右手另外畫
export function standingFigure(detail, atStop = false, rightArm = 0) {
  // 站牌的 3 是褲子、4 是頭髮；過街行人的順序相反。
  const { upper, leg, arm } = atStop ? pedestrianParts(4,3) : pedestrianParts();
  if (!detail) distantFigure(upper,leg,arm);
  for (const s of [-1,1]) for (const [list,x,y] of [[leg,0.104,0.66],[arm,0.252,1.233]]) {
    for (const part of list) {
      const p = part.slice();
      p[3] += s*x; p[4] += y;
      if (rightArm && s < 0 && list === arm) p[9] += rightArm;
      upper.push(p);
    }
  }
  return indexGeometry(detail===1 ? walkingGeo(upper) : boxGeoTint(upper,detail ? figurePart : distantPart));
}
const buildStandingFigGeo = detail => standingFigure(detail,true);
const FIGS = 12;          // 每一站最多畫幾個候車的人
const SHELTER_X = -4.3;   // 候車亭中心在停靠區中心的右邊（區域 -x）多遠
// 站牌桿只到站牌下緣（2026-12-07 使用者：桿子從牌子上面凸出來）
// 候車亭：屋頂、柱子、長椅、站牌桿，合併成一個幾何體，所有站共用（站牌牌面與屋頂站名板每站不同，見 stopBoard）
const shelterGeo = boxGeo([
  [1.9, 0.16, 4.4, 0, 2.8, 0, 0x164576], [1.94, 0.065, 4.44, 0, 2.91, 0, 0xffc247],
  [0.1, 0.05, 3.7, 0.55, 2.71, 0, 0xfff1c9],
  ...[-1.95, 1.95].flatMap(z => [
    [0.13, 2.6, 0.13, -0.75, 1.5, z, 0x314a5a], [0.11, 2.6, 0.11, 0.71, 1.5, z, 0x314a5a],
    [0.13, 0.42, 0.13, 0.71, 0.41, z, 0xe5a537],
  ]),
  [0.1, 0.08, 4, -0.75, 1.28, 0, 0x2b7d9a], [0.1, 0.12, 4, -0.75, 0.56, 0, 0x314a5a],
  [0.42, 0.1, 3.5, -0.5, 0.66, 0, 0xb47945], [0.12, 0.48, 3.45, -0.61, 0.43, 0, 0x42535b],
  [0.1, 1.87, 0.1, 0.6, 1.135, 3.2, 0x314a5a], [0.14, 0.28, 0.14, 0.6, 0.34, 3.2, 0xf1b13d],
].map((p) => { p[3] += SHELTER_X; return p; }));
const glassMat = lambert(0x8dc4d3, { transparent: true, opacity: 0.42 });
// 公車停靠區標線（2026-12-03 使用者）：靠人行道那邊不畫（停靠區前後都是紅色路緣線，見 markings.js curbRuns），其餘三邊白實線圍起來，前後兩條橫線畫到紅線，中間寫「公車停靠區」。
// 整塊畫在一張貼圖上、一個平面（全城所有站合併為單一網格）。區域座標：+z 行駛方向、+x 車道那一側。停靠區中心離路緣 1.98（車道中心再往路緣 0.17，車道側的白線才不會壓到白虛線車道線，使用者），
// 車道側白線外緣離路緣 3.73（車道線在 3.83～3.97），靠路緣那邊到 x = BAY_X0（離路緣 0.23，蓋到紅線內緣 0.25）
const BAY_X0 = -1.75, BAY_X1 = 1.75, BAY_W = BAY_X1 - BAY_X0;
const bayGeo0 = new THREE.PlaneGeometry(BAY_W, BAY_L, 1, 12).rotateX(-Math.PI / 2).rotateY(Math.PI).translate((BAY_X0 + BAY_X1) / 2, 0.016, 0);   // 轉 180 度：貼圖上方朝行駛方向、貼圖左邊是車道那一側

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
// 公車站：全部站的站名板與站牌併進單一張圖集貼圖與單一網格（每站維持 384×192 解析度，由 ~18 次繪製降為 1 次）
const SIGN_W = 384, SIGN_H = 192, ROOF_PX = [0, 0, 384, 48], POLE_PX = [0, 48, 120, 192];
const ROUTES = ['12', '36', '207', '235', '306', '518', '605', '紅9'];
function drawStopBoardAt(g, ox, oy, name, idx, lines) {
  g.save(); g.translate(ox, oy);
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillStyle = '#125488'; g.fillRect(...ROOF_PX);   // 屋頂站名板：藍底白字
  g.fillStyle = '#ffc247'; g.fillRect(0, 0, SIGN_W, 4);
  g.fillStyle = '#fff'; g.font = 'bold 35px ' + BOARD_FONT; g.fillText([...name].join(' '), 192, 28, 270);
  for (const x of [18, 336]) {
    g.fillRect(x, 11, 30, 27); g.fillRect(x + 3, 37, 5, 4); g.fillRect(x + 22, 37, 5, 4);
    g.fillStyle = '#125488'; g.fillRect(x + 3, 16, 24, 12); g.fillRect(x + 4, 31, 4, 3); g.fillRect(x + 22, 31, 4, 3);
    g.fillStyle = '#fff';
  }
  const [x0, y0, x1, y1] = POLE_PX;   // 站牌：上面藍底站名，下面白底停靠路線
  g.fillStyle = '#f4f4f2'; g.fillRect(x0, y0, x1 - x0, y1 - y0);
  g.fillStyle = '#125488'; g.fillRect(x0, y0, x1 - x0, 46);
  g.fillStyle = '#ffc247'; g.fillRect(x0, y0 + 44, x1 - x0, 4);
  g.fillStyle = '#fff'; g.font = 'bold 28px ' + BOARD_FONT; g.fillText(name, 60, y0 + 24, 110);
  for (let k = 0; k < 4; k++) {
    const r = lines[k] ?? ROUTES[(idx * 3 + k * 5) % ROUTES.length], y = y0 + 60 + k * 21;   // 先寫真的會停這站的路線（這一關的公車與其他關停同一站的），其餘是裝飾
    g.fillStyle = lines[k] != null ? '#ad3527' : '#405d70'; g.fillRect(x0 + 7, y - 9, 41, 19);
    g.fillStyle = '#fff'; g.font = 'bold 16px ' + BOARD_FONT; g.fillText(r, x0 + 28, y + 1, 39);
    g.fillStyle = '#78929e'; g.fillRect(x0 + 55, y - 4, 56, 2); g.fillRect(x0 + 55, y + 2, 41, 2);
  }
  g.strokeStyle = '#59636e'; g.lineWidth = 3; g.strokeRect(x0 + 1.5, y0 + 1.5, x1 - x0 - 3, y1 - y0 - 3);
  g.restore();
}

const FIG_LOD_D = [18, 28, 40];   // 依畫質（低、中、高）：候車的人在這個距離內用細緻模型；高是原本的畫質
let stopsDirty = true, lastStopLodX = -1e9, lastStopLodZ = -1e9;
export function lodStops(x, z) {
  if (!stopsDirty && (x - lastStopLodX) * (x - lastStopLodX) + (z - lastStopLodZ) * (z - lastStopLodZ) < 36) return;
  lastStopLodX = x; lastStopLodZ = z;
  rebuildStopFigs(x, z);
}
export function updateFigs() { stopsDirty = true; }

// Three.js r160 用幾何 ID 快取 VAO。主畫面與鏡面各用自己的幾何 ID，
// 避免切換實例矩陣時重綁所有屬性。索引、靜態頂點和 GPU 緩衝共用，生命週期與實例池相同。
export function instanceGeometry(base) {
  const geo = new THREE.BufferGeometry().setIndex(base.index);
  for (const k in base.attributes) geo.setAttribute(k, base.attributes[k]);
  for (const g of base.groups) geo.addGroup(g.start, g.count, g.materialIndex);
  if (base.userData.bothSides) geo.userData.bothSides = true;
  return geo;
}

// 換成另一組頂點，實例資料不動（晴雨切換時，行人換成撐傘的造型）
export function swapGeometry(geo, base) {
  geo.setIndex(base.index);
  for (const k in base.attributes) geo.setAttribute(k, base.attributes[k]);
}

// 等過街和候車的人共用裁切邏輯。5 鏡頭槽各自保留上次的可見名單與 Float64 視錐快取，免鏡子輪拍彼此覆寫。
export function standingCrowd(base, capacity, category = '候車人', parentGroups = citySlotGroups) {
  const people = [];
  const passes = Array.from({ length: SIG_SLOTS }, (_, pi) => {
    const geo = instanceGeometry(base);
    const colors = new THREE.InstancedInterleavedBuffer(new Float32Array(capacity * 12), 12).setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 4; i++) geo.setAttribute('aC' + i, new THREE.InterleavedBufferAttribute(colors, 3, i * 3));
    const mesh = new THREE.InstancedMesh(geo, multiTintMat4, capacity);
    mesh.userData.perfCat = category;
    mesh.userData._managed = true;
    mesh.frustumCulled = false; mesh.visible = false; mesh.count = 0;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    (parentGroups ? parentGroups[pi] : scene).add(freezeStatic(mesh));
    return { mesh, colors, ids: new Uint16Array(capacity), planes: new Float64Array(24), valid: false };
  });
  let lastSlot = -1;
  function hideAll() {
    if (lastSlot >= 0) { passes[lastSlot].mesh.visible = false; lastSlot = -1; }
  }
  function clear() {
    people.length = 0;
    lastSlot = -1;
    for (let i = 0; i < passes.length; i++) {
      const p = passes[i];
      p.mesh.count = 0; p.mesh.visible = false; p.valid = false;
    }
  }
  function prepare(frustum, slot, cam = camera) {
    const si = slot >= 0 && slot < SIG_SLOTS ? slot : 4;
    const cur = passes[si], { mesh, colors, ids } = cur, matrix = mesh.instanceMatrix;
    if (lastSlot >= 0 && lastSlot !== si) passes[lastSlot].mesh.visible = false;
    const total = people.length;
    if (!total) { mesh.count = 0; mesh.visible = false; lastSlot = -1; return; }
    const pl = frustum.planes;
    const p0x = pl[0].normal.x, p0y = pl[0].normal.y, p0z = pl[0].normal.z, p0c = pl[0].constant + 1.3;
    const p1x = pl[1].normal.x, p1y = pl[1].normal.y, p1z = pl[1].normal.z, p1c = pl[1].constant + 1.3;
    const p2x = pl[2].normal.x, p2y = pl[2].normal.y, p2z = pl[2].normal.z, p2c = pl[2].constant + 1.3;
    const p3x = pl[3].normal.x, p3y = pl[3].normal.y, p3z = pl[3].normal.z, p3c = pl[3].constant + 1.3;
    const p4x = pl[4].normal.x, p4y = pl[4].normal.y, p4z = pl[4].normal.z, p4c = pl[4].constant + 1.3;
    const p5x = pl[5].normal.x, p5y = pl[5].normal.y, p5z = pl[5].normal.z, p5c = pl[5].constant + 1.3;
    const sp = cur.planes;
    if (cur.valid &&
        Math.abs(p0x - sp[0]) <= 1e-5 && Math.abs(p0y - sp[1]) <= 1e-5 && Math.abs(p0z - sp[2]) <= 1e-5 && Math.abs(p0c - sp[3]) <= 1e-5 &&
        Math.abs(p1x - sp[4]) <= 1e-5 && Math.abs(p1y - sp[5]) <= 1e-5 && Math.abs(p1z - sp[6]) <= 1e-5 && Math.abs(p1c - sp[7]) <= 1e-5 &&
        Math.abs(p2x - sp[8]) <= 1e-5 && Math.abs(p2y - sp[9]) <= 1e-5 && Math.abs(p2z - sp[10]) <= 1e-5 && Math.abs(p2c - sp[11]) <= 1e-5 &&
        Math.abs(p3x - sp[12]) <= 1e-5 && Math.abs(p3y - sp[13]) <= 1e-5 && Math.abs(p3z - sp[14]) <= 1e-5 && Math.abs(p3c - sp[15]) <= 1e-5 &&
        Math.abs(p4x - sp[16]) <= 1e-5 && Math.abs(p4y - sp[17]) <= 1e-5 && Math.abs(p4z - sp[18]) <= 1e-5 && Math.abs(p4c - sp[19]) <= 1e-5 &&
        Math.abs(p5x - sp[20]) <= 1e-5 && Math.abs(p5y - sp[21]) <= 1e-5 && Math.abs(p5z - sp[22]) <= 1e-5 && Math.abs(p5c - sp[23]) <= 1e-5) {
      mesh.visible = mesh.count > 0;
      lastSlot = mesh.visible ? si : -1;
      return;
    }
    sp[0] = p0x; sp[1] = p0y; sp[2] = p0z; sp[3] = p0c;
    sp[4] = p1x; sp[5] = p1y; sp[6] = p1z; sp[7] = p1c;
    sp[8] = p2x; sp[9] = p2y; sp[10] = p2z; sp[11] = p2c;
    sp[12] = p3x; sp[13] = p3y; sp[14] = p3z; sp[15] = p3c;
    sp[16] = p4x; sp[17] = p4y; sp[18] = p4z; sp[19] = p4c;
    sp[20] = p5x; sp[21] = p5y; sp[22] = p5z; sp[23] = p5c;
    cur.valid = true;
    // far 是前向深度。用投影矩陣涵蓋廣角鏡的遠平面四角，連同下方六面的 1.3 m 容差。
    const cx = cam.position.x, cz = cam.position.z, e = cam.projectionMatrix.elements;
    const depth = cam.far + 1.3;
    const halfX = (depth * (1 + Math.abs(e[8])) + 1.3) / Math.abs(e[0]) + 1.3;
    const halfY = (depth * (1 + Math.abs(e[9])) + 1.3) / Math.abs(e[5]) + 1.3;
    const farLim2 = depth * depth + halfX * halfX + halfY * halfY;
    const a = matrix.array, cArr = colors.array, prevCount = mesh.count;
    let n = 0, minDirty = 1e9, maxDirty = -1;
    for (let i = 0; i < total; i++) {
      const f = people[i], wx = f.wx, wz = f.wz, dx = wx - cx, dz = wz - cz;
      if (dx * dx + dz * dz > farLim2) continue;
      const cy = f.wy + 0.9;
      if (p0x * wx + p0y * cy + p0z * wz + p0c < 0 || p1x * wx + p1y * cy + p1z * wz + p1c < 0 ||
          p2x * wx + p2y * cy + p2z * wz + p2c < 0 || p3x * wx + p3y * cy + p3z * wz + p3c < 0 ||
          p4x * wx + p4y * cy + p4z * wz + p4c < 0 || p5x * wx + p5y * cy + p5z * wz + p5c < 0) continue;
      if (n >= prevCount || ids[n] !== i) {
        ids[n] = i;
        const o = n * 16;   // InstancedMesh 預填單位矩陣，只改水平旋轉和位移
        a[o] = f.cs; a[o + 2] = -f.sn; a[o + 8] = f.sn; a[o + 10] = f.cs;
        a[o + 12] = wx; a[o + 13] = f.wy; a[o + 14] = wz;
        cArr.set(f.tints, n * 12);
        if (n < minDirty) minDirty = n;
        maxDirty = n;
      }
      n++;
    }
    mesh.count = n; mesh.visible = n > 0;
    lastSlot = n > 0 ? si : -1;
    if (maxDirty < 0) return;
    // 若上一批尚未送到 GPU，仍要涵蓋那段可見實例。
    const pending = matrix.updateRanges[0];
    if (pending) {
      minDirty = Math.min(minDirty, pending.start / 16);
      maxDirty = Math.max(maxDirty, (pending.start + pending.count) / 16 - 1);
    }
    matrix.clearUpdateRanges(); matrix.addUpdateRange(minDirty * 16, (maxDirty - minDirty + 1) * 16); matrix.needsUpdate = true;
    colors.clearUpdateRanges(); colors.addUpdateRange(minDirty * 12, (maxDirty - minDirty + 1) * 12); colors.needsUpdate = true;
  }
  const setBase = (next) => { for (const p of passes) swapGeometry(p.mesh.geometry, next); };
  return { people, clear, prepare, hideAll, setBase };
}

let stopFigHi = null, stopFigLo = null, stopFigDry = null;
// 雨天換成手上有雨具的候車人（[近, 遠]），null 換回來
export function setWaitingRain(figures) {
  if (!stopFigHi) return;
  const [hi, lo] = figures ?? stopFigDry;
  stopFigHi.setBase(hi); stopFigLo.setBase(lo);
}
function rebuildStopFigs(cx, cz) {
  if (!stopFigHi) return;
  stopsDirty = false;
  stopFigHi.clear(); stopFigLo.clear();
  if (app.school || !PHYS.length) return;
  const lodD2 = (FIG_LOD_D[app.quality] + 5) ** 2;
  for (let i = 0; i < PHYS.length; i++) {
    const s = PHYS[i], cnt = s.waiting < FIGS ? s.waiting : FIGS;
    if (cnt <= 0) continue;
    const dx = s.swx - cx, dz = s.swz - cz, near = dx * dx + dz * dz < lodD2;
    const list = near ? stopFigHi.people : stopFigLo.people;
    for (let j = 0; j < cnt; j++) list.push(s.figSlots[j]);
  }
}
export function prepareCityForCamera(frustum, pass, slot = pass === 1 ? 4 : 0, cam = camera) {
  if (app.school) {
    if (lastCitySlot >= 0) { citySlotGroups[lastCitySlot].visible = false; lastCitySlot = -1; }
    prepareCells(frustum, false, true, slot);
    return;
  }
  const si = slot >= 0 && slot < SIG_SLOTS ? slot : 4;
  if (lastCitySlot !== si) {
    if (lastCitySlot >= 0) citySlotGroups[lastCitySlot].visible = false;
    citySlotGroups[si].visible = true;
    lastCitySlot = si;
  }
  // 首次畫城市主畫面時一併上傳全部靜態網格，避免行駛中轉彎才一次上傳數 MB。
  const warmup = pass === 1 && !cityUploaded;
  prepareCells(frustum, warmup, false, si);
  for (let i = 0; i < signalPools.length; i++) signalPools[i].prepare(cam, frustum, si, warmup);
  if (warmup) cityUploaded = true;
  if (!stopFigHi) return;
  // 細節仍依主鏡頭距離切換，不能因後照鏡輪拍而變動。
  const { x, z } = camera.position, dx = x - lastStopLodX, dz = z - lastStopLodZ;
  if (stopsDirty || dx * dx + dz * dz > 64) lodStops(x, z);
  stopFigHi.prepare(frustum, si, cam);
  stopFigLo.prepare(frustum, si, cam);
}

// level: js/levels.js 的一筆關卡設定。route.halves：依序經過的半邊（js/roadnet.js 的 routeHalves），換關卡時換掉
export const route = { halves: [], via: [] };
// 各關的路線號碼（第幾關，同公車路線牌）與各站位置：站牌上寫會停這一站的路線（2026-12-07 使用者：至少要寫正在開的這一路，其他關停同一個位置的也要寫）
const lineSpots = [];
const CROWD_TEMPLATES = [], CROWD_KINDS = 6;
function crowdTemplate(k) {
  if (!CROWD_TEMPLATES[k]) {
    const list = [];
    for (let i = 0; i < FIGS; i++) {
      const c0 = new THREE.Color(pick(FIG_COLORS)), c1 = new THREE.Color(pick(SKINS_W)), c2 = new THREE.Color(pick(PANTS_W)), c3 = new THREE.Color(pick(HAIRS_W));
      list.push({
        lx: SHELTER_X + (i % 2 ? -0.35 : 0.3) + rand(-0.1, 0.1),
        lz: -1.7 + Math.floor(i / 2) * 0.62,
        ry: Math.PI / 2 + rand(-0.25, 0.25),
        tints: new Float32Array([c0.r + (i % 3 === 2 ? 2 : 0), c0.g, c0.b, c1.r, c1.g, c1.b, c2.r, c2.g, c2.b, c3.r, c3.g, c3.b]),
      });
    }
    CROWD_TEMPLATES[k] = list;
  }
  return CROWD_TEMPLATES[k];
}
// 實體站（位置在 markings.js stopLayout 算好）：同一個半邊、停靠區中心相距 30 m 內的各關站合成一站
export function setRouteLines() {
  PHYS.push(...STOP_LAYOUT.phys);
  lineSpots.push(...STOP_LAYOUT.lines);
  const N = PHYS.length;
  if (!N) return;
  const cols = 4, rows = Math.ceil(N / cols), atlasW = cols * SIGN_W, atlasH = rows * SIGN_H;
  const boardTex = canvasTex(atlasW, atlasH, (g) => {
    PHYS.forEach((st, k) => {
      drawStopBoardAt(g, (k % cols) * SIGN_W, Math.floor(k / cols) * SIGN_H, st.name, k, st.lines.sort((a, b) => a - b));
    });
  });
  const shelterItems = [], glassItems = [], bayGeos = [], boardGeos = [];
  const matM = new THREE.Matrix4(), qTmp = new THREE.Quaternion(), sOne = new THREE.Vector3(1, 1, 1), eTmp = new THREE.Euler();
  PHYS.forEach((st, k) => {
    const h = st.half, lat = bayLat(st);   // 停靠位置：外側車道中心再往路緣 0.17，車身右側離路緣約 0.7 公尺
    const P = h.P(st.s, lat), d = { x: P.tx, z: P.tz };
    Object.assign(st, { idx: -1, lat, d, r: rightOf(d), heading: Math.atan2(d.x, d.z), x: P.x, z: P.z, crowd: 1, max: 0, waiting: 0, regen: 0, figs: [] });   // x, z：停靠區中心（道路平面座標）
    const w = warp(st.x, st.z), ry = warpH(st.x, st.z, st.heading), cs = Math.cos(ry), sn = Math.sin(ry);
    const elevation = hillY(st.x, st.z);
    st.wy = elevation; st.wx = w.x; st.wz = w.z; st.wry = ry;
    st.swx = w.x + SHELTER_X * cs; st.swz = w.z - SHELTER_X * sn;
    shelterItems.push({ x: w.x, y: elevation, z: w.z, ry });
    {
      const parts=[
        collideRect(.97,2.22,.02,2.72,2.95),
        collideRect(.04,2,0,.55,2.65,-.75),
        collideRect(.21,1.75,.02,.2,.71,-.5),
        collideRect(.07,.07,.01,.2,2.1,.6,3.2),
        collideRect(.45,.035,.01,2.07,3.15,.6,3.2),
        collideRect(.035,2.2,.01,2.93,3.49,.9),
      ];
      for (const dz of [-1.95,1.95]) for (const dx of [-.75,.71])
        parts.push(collideRect(.065,.065,.01,.2,2.8,dx,dz));
      OBSTACLES.push({...unwarp(st.swx,st.swz),r:3.6,name:'撞到候車亭',
        collision:collideBody(parts,st.swx,st.swz,ry,elevation)});
    }
    // 玻璃背板在區域 (SHELTER_X - 0.75, 1.6, 0)
    const gx = SHELTER_X - 0.75;
    glassItems.push({ x: w.x + gx * cs, y: elevation + 1.6, z: w.z - gx * sn, sx: 0.08, sy: 2.1, sz: 4, ry });
    // 看板合併至全城單一世界座標幾何
    const ox = (k % cols) * SIGN_W, oy = Math.floor(k / cols) * SIGN_H;
    const bg = boardGeo([
      { c: [SHELTER_X + 0.6, 2.61, 3.2], n: [0, -1], w: 0.9, h: 1.08, uv: pxUV(ox + POLE_PX[0], oy + POLE_PX[1], ox + POLE_PX[2], oy + POLE_PX[3], atlasW, atlasH), g: 0.01 },
      { c: [SHELTER_X + 0.9, 3.21, 0], n: [1, 0], w: 4.4, h: 0.55, uv: pxUV(ox + ROOF_PX[0], oy + ROOF_PX[1], ox + ROOF_PX[2], oy + ROOF_PX[3], atlasW, atlasH), g: 0.02 },
    ], 0.06);
    matM.compose(new THREE.Vector3(w.x, elevation, w.z), qTmp.setFromEuler(eTmp.set(0, ry, 0)), sOne);
    boardGeos.push([bg, matM.clone()]);
    // 停靠區路面標線直接算到世界座標
    const bay = bayGeo0.clone(), bpos = bay.attributes.position;
    for (let j = 0; j < bpos.count; j++) {
      const l = st.lat - bpos.getX(j), s = st.s + bpos.getZ(j);
      const Q = h.P(s + bayShift(st, l, s), l), bw = warp(Q.x, Q.z);
      bpos.setXYZ(j, bw.x, elevation + bpos.getY(j), bw.z);
    }
    bayGeos.push([bay]);
    // 候車人世界座標預先算好，供 prepareCityForCamera 直接寫入實例池
    const tpl = crowdTemplate(k % CROWD_KINDS);
    st.figSlots = tpl.map((f) => {
      const fry = ry + f.ry;
      return {
        ...f,
        wx: w.x + f.lx * cs + f.lz * sn,
        wy: elevation + 0.2,
        wz: w.z - f.lx * sn + f.lz * cs,
        cs: Math.cos(fry), sn: Math.sin(fry),
      };
    });
  });
  const shGeos = [], glGeos = [], sGlass = new THREE.Vector3(0.08, 2.1, 4);
  const shBase = indexGeometry(shelterGeo);
  for (let i = 0; i < shelterItems.length; i++) {
    const it = shelterItems[i];
    matM.compose(new THREE.Vector3(it.x, it.y, it.z), qTmp.setFromEuler(eTmp.set(0, it.ry, 0)), sOne);
    shGeos.push([shBase, matM.clone()]);
  }
  for (let i = 0; i < glassItems.length; i++) {
    const it = glassItems[i];
    matM.compose(new THREE.Vector3(it.x, it.y, it.z), qTmp.setFromEuler(eTmp.set(0, it.ry, 0)), sGlass);
    glGeos.push([UNIT, matM.clone()]);
  }
  // 候車亭烘焙日照後與山坡路實心幾何併入同一網格，免除重複繪製呼叫
  const shGeo = bakeDaylight(mergeParts(shGeos), hemi, sun);
  const shPosA = shGeo.attributes.position.array, shColA = shGeo.attributes.color.array;
  const shIdxA = shGeo.index ? shGeo.index.array : null;
  const shVertCnt = shIdxA ? shIdxA.length : shPosA.length / 3;
  const hs = hillSolidPending || [];
  const hsVertCnt = hs.length / 6;
  const combPos = new Float32Array((shVertCnt + hsVertCnt) * 3);
  const combCol = new Float32Array((shVertCnt + hsVertCnt) * 3);
  if (shIdxA) {
    for (let i = 0; i < shVertCnt; i++) {
      const s = shIdxA[i] * 3, d = i * 3;
      combPos[d] = shPosA[s]; combPos[d + 1] = shPosA[s + 1]; combPos[d + 2] = shPosA[s + 2];
      combCol[d] = shColA[s]; combCol[d + 1] = shColA[s + 1]; combCol[d + 2] = shColA[s + 2];
    }
  } else { combPos.set(shPosA); combCol.set(shColA); }
  shGeo.dispose();
  for (let i = 0, vi = shVertCnt; i < hs.length; i += 6, vi++) {
    const d = vi * 3;
    combPos[d] = hs[i]; combPos[d + 1] = hs[i + 1]; combPos[d + 2] = hs[i + 2];
    combCol[d] = hs[i + 3]; combCol[d + 1] = hs[i + 4]; combCol[d + 2] = hs[i + 5];
  }
  hillSolidPending = null;
  const combGeo = new THREE.BufferGeometry();
  combGeo.setAttribute('position', new THREE.BufferAttribute(combPos, 3));
  combGeo.setAttribute('color', new THREE.BufferAttribute(combCol, 3));
  const shMesh = new THREE.Mesh(indexGeometry(combGeo), basic(0xffffff, { vertexColors: true, side: THREE.DoubleSide }));
  shMesh.frustumCulled = false; freezeStatic(cellCull(shMesh)); scene.add(shMesh);
  const glMesh = new THREE.Mesh(mergeParts(glGeos), glassMat);
  glMesh.frustumCulled = false; freezeStatic(cellCull(glMesh)); scene.add(glMesh);
  const bdGeo = mergeParts(boardGeos);
  for (const [g] of boardGeos) g.dispose();
  const bdMesh = new THREE.Mesh(bdGeo, glowing(basic(0xffffff, { map: boardTex }), 0.6));
  bdMesh.frustumCulled = false; freezeStatic(cellCull(bdMesh)); scene.add(bdMesh);
  // 公車停靠區標線併入統一透明標線圖集網格（moto / 禁行機車 / 指向線 / 公車停靠區 1 次繪製）
  const { pos: dPos, uv: dUv, bayRect: [bu0, bu1, bv0, bv1], mat: dMat } = decalAtlasPending;
  const byGeo = mergeParts(bayGeos);
  for (const [g] of bayGeos) g.dispose();
  const bpA = byGeo.attributes.position.array, buA = byGeo.attributes.uv.array, biA = byGeo.index ? byGeo.index.array : null;
  const buSpan = bu1 - bu0, bvSpan = bv1 - bv0, bn = biA ? biA.length : bpA.length / 3;
  for (let i = 0; i < bn; i++) {
    const v = biA ? biA[i] : i, p3 = v * 3, u2 = v * 2;
    dPos.push(bpA[p3], bpA[p3 + 1], bpA[p3 + 2]);
    dUv.push(bu0 + buA[u2] * buSpan, bv0 + buA[u2 + 1] * bvSpan);
  }
  byGeo.dispose();
  decalAtlasPending = null;
  const decalGeo = new THREE.BufferGeometry();
  decalGeo.setAttribute('position', new THREE.Float32BufferAttribute(dPos, 3));
  decalGeo.setAttribute('uv', new THREE.Float32BufferAttribute(dUv, 2));
  const decalMesh = new THREE.Mesh(indexGeometry(decalGeo), dMat);
  decalMesh.frustumCulled = false; freezeStatic(cellCull(decalMesh)); scene.add(decalMesh);
  decalMesh.userData.perfCat = '標線';
  cityObjs.push(decalMesh);

  const maxFigs = N * FIGS;
  stopFigDry = [buildStandingFigGeo(2), buildStandingFigGeo(0)];
  stopFigHi = standingCrowd(stopFigDry[0], maxFigs);
  stopFigLo = standingCrowd(stopFigDry[1], maxFigs);
  for (const m of [shMesh, glMesh, bdMesh]) { m.userData.perfCat = '站牌'; cityObjs.push(m); }
}
export function buildRoute(level) {
  stopFigHi?.clear(); stopFigLo?.clear();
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
// 下一站的指示光柱：青色跟號誌、黃線、街景暖色都分得開（2026-12-14 使用者嫌原本的琥珀色不明顯）
export const beam = new THREE.Mesh(
  new THREE.CylinderGeometry(0.72, 1.1, 50, 16, 1, true),
  glowing(basic(0x2ee8ff, { transparent: true, opacity: 0.38, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true })),
);
freezeStatic(beam);
beam.userData.perfCat = '站牌';   // 效能診斷分類用
scene.add(beam);