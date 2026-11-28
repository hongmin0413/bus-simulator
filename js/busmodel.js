// 公車車身模型（駕訓班教練車與市區公車共用；也給場地裡停著的別台大客車用）
import { THREE, scene, box, boxGeo, vcMat, lambert, basic, winMat, winMatIn, mirrorStatic, sitter, person, seatOnly } from './world.js';


// 兩台車：城市關卡的 12 公尺市區公車，與駕訓班關卡專用的教練車。各自一個 rig，換關卡時切換（setBusModel）
// 城市公車取甲類大客車（12 公尺級市區公車）常見的數值：長 12、寬 2.5、高約 3.5（含車頂冷氣）、軸距 6、前懸 2.7、後懸 3.3 公尺
// 教練車是 2008 年出廠、36 座的甲類大客車（黃底綠裙、黑黃斜紋），長度與軸距沒有資料，從照片與場地的格子大小估：長 9.2、軸距 4.4、前懸 2.2、後懸 2.6 公尺（使用者記得教練車比一般公車短）
// 原點在後軸中心。區域 +z 為車頭，+x 為左側（駕駛座），-x 為右側（車門）。zr / zf 是車尾與車頭的 z 座標
export const CITY = { zr: -3.3, zf: 8.7, wb: 6, sign: '1 市區環線', paint: 0x0e9f86, band: 0xf4f6f7, skirt: 0x22272e };
export const SCHOOL_BUS = { zr: -2.6, zf: 6.6, wb: 4.4, sign: '駕訓班', paint: 0xe3a41a, band: 0xe3a41a, skirt: 0x0f7f6a, stripes: true, oneDoor: true };
export const WIPER_REST = -1.45, WIPER_SWEEP = 1.75;   // 雨刷橫躺的角度、一次擺多少（弧度）
const TRIM = 0x2b3038, DARK = 0x14171c, RIM = 0x3a4049, GREY = 0x6b727c, YELLOW = 0xf2c200, ARCH = 0x101317, WINDOW = 0x1a2733, PLATE = 0xf5f5f5;

export function buildBus(spec, opts = {}) {
  const { zr, zf, wb } = spec, k = (zf - zr) / 12;
  // 座標換算：原本的模型照城市公車「車身從 z = -3 到 9」寫。L：隨車長伸縮的車身部分；F：貼著車頭的駕駛艙與車頭零件
  const L = (z) => zr + (z + 3) * k, F = (z) => zf - 9 + z;
  const mesh = new THREE.Group(), ext = new THREE.Group(), cabin = new THREE.Group();   // ext：車外看得到的部分；cabin：駕駛艙內裝
  mesh.add(ext, cabin);
  const brakeMat = basic(0x661111), reverseMat = basic(0x8a8f96);   // 倒車燈：入 R 檔（引擎發動中）時亮白燈
  const sigMat = { L: basic(0x6a4a00), R: basic(0x6a4a00) };
  const doorMeshes = [], frontWheels = [], wipers = [];
  let steeringWheel;
  // 不會動的方塊先收集起來，最後各合併成一個幾何體（車外一個、駕駛艙一個），減少手機的繪圖負擔
  const E = [], C = [];
  // 車身、腰線帶、裙邊、側窗
  // 整台車身是空的（使用者：窗戶要透明、從窗戶看進去要有座位與人）：下半車身、車頂、腰牆、四角的柱子，窗戶另外用透明玻璃
  const zm = (zf + zr) / 2, LEN = zf - zr;
  const FL = spec.oneDoor ? 1.5 : 0.75, DY = FL - 1.5;   // 地板高度：教練車 1.5；市區公車是低地板（0.75），門口只有一小步、沒有階梯（使用者）
  // 車門口（右側）：下半車身在門口那一段斷開，裡面做兩階上車階梯（使用者：車門與車身的接合處很怪）
  const doorZs = (spec.oneDoor ? [F(8.2)] : [F(7.7), L(2.6)]).sort((p, q) => p - q), dsegs = [];
  { let a = zr; for (const dz of doorZs) { dsegs.push([a, dz - 0.65]); a = dz + 0.65; } dsegs.push([a, zf]); }
  if (spec.oneDoor) {
    E.push([1.25, 1.05, LEN, 0.625, 0.975, zm, spec.paint], [1.26, 0.5, 12.02 * k, 0.63, 1.25, L(3), spec.band], [1.26, 0.3, 12.02 * k, 0.63, 0.6, L(3), spec.skirt]);
    for (const [a, b] of dsegs) E.push([1.25, 1.05, b - a, -0.625, 0.975, (a + b) / 2, spec.paint], [1.26, 0.5, b - a, -0.63, 1.25, (a + b) / 2, spec.band], [1.26, 0.3, b - a, -0.63, 0.6, (a + b) / 2, spec.skirt]);
  } else {   // 低地板：地板是一片薄板，兩側是薄牆（右側門口那一段沒有牆），裡面是空的
    E.push([2.5, FL - 0.45, LEN, 0, (FL + 0.45) / 2, zm, spec.paint], [0.06, 1.05, LEN, 1.22, 0.975, zm, spec.paint], [0.07, 0.5, LEN, 1.225, 1.25, zm, spec.band], [0.07, 0.3, LEN, 1.225, 0.6, zm, spec.skirt], [2.5, 1.05, 0.1, 0, 0.975, zf - 0.05, spec.paint], [2.5, 1.05, 0.1, 0, 0.975, zr + 0.05, spec.paint]);
    for (const [a, b] of dsegs) E.push([0.06, 1.05, b - a, -1.22, 0.975, (a + b) / 2, spec.paint], [0.07, 0.5, b - a, -1.225, 1.25, (a + b) / 2, spec.band], [0.07, 0.3, b - a, -1.225, 0.6, (a + b) / 2, spec.skirt]);
  }
  E.push([2.5, 0.25, LEN, 0, 3.225, zm, spec.paint], [2.5, 0.8, 0.1, 0, 1.9, zr + 0.05, spec.paint]);
  for (const dz of doorZs) {
    E.push([0.1, 1.9, 0.08, -1.24, 1.65, dz - 0.67, spec.paint], [0.1, 1.9, 0.08, -1.24, 1.65, dz + 0.67, spec.paint]);
    if (spec.oneDoor) E.push([0.6, 0.3, 1.3, -0.95, 0.6, dz, GREY], [0.6, 0.67, 1.3, -0.35, 0.785, dz, GREY]);   // 教練車：兩階階梯
    // 市區公車（低地板）：門口沒有階梯，直接走進去（使用者）
  }
  for (const sx of [1, -1]) { E.push([0.1, 1.5, 0.1, sx * 1.2, 2.3, zf - 0.04, spec.paint], [0.1, 1.5, 0.1, sx * 1.2, 2.3, zr + 0.04, spec.paint]); if (!spec.oneDoor) continue; if (sx > 0) E.push([0.06, 0.55, LEN, 1.22, 1.78, zm, spec.paint]); else for (const [a, b2] of dsegs) E.push([0.06, 0.55, b2 - a, -1.22, 1.78, (a + b2) / 2, spec.paint]); }   // 右側的腰牆在門口那一段斷開（使用者：開門時有東西卡在那）
  E.push([2.3, 0.45, 0.5, 0, 1.75 + DY, zf - 0.35, DARK], ...seatOnly(0.8, FL, zf - 1.5));   // opts.driver === false：場地裡停著的別台，沒有司機
  // 座位：左右各兩個雙人座，從司機後面一路排到車尾（中門那一側留出門口）
  const seatCol = spec.oneDoor ? 0x4a3a2a : 0x2d5c7a, seatPos = [];
  for (let z = zf - 3.2; z > zr + 0.9; z -= 0.95) for (const x of [0.94, 0.42, -0.42, -0.94]) {
    if (!spec.oneDoor && x < 0 && Math.abs(z - L(2.6)) < 1.3) continue;
    E.push([0.5, 0.1, 0.5, x, FL + 0.05, z, seatCol], [0.5, 0.6, 0.1, x, FL + 0.4, z - 0.28, seatCol]); seatPos.push([x, z]);
  }
  if (spec.stripes) {
    // 教練車的黑黃斜紋（用直條代替）：腰線上一排黑條，車頭兩側各一個黑色的 V 形標誌
    for (let z = L(-2.2); z < L(8); z += 0.42) for (const sx of [1, -1]) { if (sx < 0 && doorZs.some((dz) => Math.abs(z - dz) < 0.85)) continue; E.push([0.03, 0.46, 0.2, sx * 1.27, 1.22, z, 0x17181a]); }   // 門口那一段（右側）不畫黑條
    for (const sx of [1]) for (const d of [-0.5, -0.25, 0, 0.25, 0.5]) E.push([0.03, 0.55 - Math.abs(d) * 0.5, 0.16, sx * 1.27, 1.75 - Math.abs(d) * 0.5, L(7.1) + d * 1.4, 0x17181a]);
  }
  // 側窗的窗柱
  for (const z of [-2.2, -0.7, 0.8, 3.9, 5.4, 6.9]) { const wy = spec.oneDoor ? 2.55 : 2.29, wh = spec.oneDoor ? 1.05 : 1.58; E.push([0.03, wh, 0.12, 1.265, wy, L(z), spec.paint]); if (!doorZs.some((dz) => Math.abs(L(z) - dz) < 0.8)) E.push([0.03, wh, 0.12, -1.265, wy, L(z), spec.paint]); }   // 門口那一段（右側）不立窗柱，開門時才不會有一根柱子擋在那（使用者）
  // 車頭：擋風玻璃、頭燈之間的飾板、保險桿、車牌
  E.push([1.3, 0.22, 0.05, 0, 0.9, zf + 0.01, DARK], [2.54, 0.28, 0.14, 0, 0.6, zf, 0x2b3038], [0.55, 0.17, 0.03, 0, 0.62, zf + 0.08, PLATE]);
  // 車尾：後窗、引擎散熱格柵、保險桿、車牌
  E.push([1.3, 0.4, 0.06, 0, 1.75, zr, DARK], [2.54, 0.28, 0.14, 0, 0.6, zr, 0x2b3038], [0.55, 0.17, 0.03, 0, 0.62, zr - 0.08, PLATE]);
  // 車頂：冷氣機與逃生口
  E.push([1.8, 0.14, 3.2, 0, 3.42, L(1.4), 0xe8ecef], [0.8, 0.06, 0.8, 0, 3.38, L(5.6), 0xdfe5e8]);
  // 左右後照鏡：從車頭上緣往外伸的支架與鏡殼
  const mirrors = {};   // 鏡面（面向車尾）：玩家那台由 view.js 換成即時畫面，別台用靜態反射
  for (const s of [1, -1]) {
    E.push([0.42, 0.05, 0.05, s * 1.45, 3.05, zf, DARK], [0.3, 0.46, 0.08, s * 1.66, 2.75, zf + 0.1, DARK]);
    const mg = new THREE.Mesh(new THREE.PlaneGeometry(0.26, 0.42), mirrorStatic); mg.position.set(s * 1.66, 2.75, zf + 0.055); mg.rotation.y = Math.PI; mg.scale.x = -1; ext.add(mg); mirrors[s > 0 ? 'L' : 'R'] = mg;
  }
  const cv = document.createElement('canvas');
  cv.width = 256; cv.height = 48;
  const g = cv.getContext('2d');
  g.fillStyle = '#111'; g.fillRect(0, 0, 256, 48);
  g.fillStyle = '#ffb300'; g.font = 'bold 34px "Microsoft JhengHei", "Noto Sans TC", sans-serif';
  const signTex = new THREE.CanvasTexture(cv);
  const drawSign = (txt) => { g.fillStyle = '#111'; g.fillRect(0, 0, 256, 48); g.fillStyle = '#ffb300'; g.font = 'bold 34px "Microsoft JhengHei", "Noto Sans TC", sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(txt, 128, 26, 244); signTex.needsUpdate = true; };
  drawSign(spec.sign);
  const sign = new THREE.Mesh(new THREE.PlaneGeometry(2, 0.38), basic(0xffffff, { map: signTex }));
  sign.position.set(0, 3.13, zf + 0.04);
  ext.add(sign);
  const rsign = new THREE.Mesh(new THREE.PlaneGeometry(1.4, 0.3), basic(0xffffff, { map: signTex })); rsign.position.set(0, 3.1, zr - 0.04); rsign.rotation.y = Math.PI; ext.add(rsign);   // 車尾也有路線牌
  // 側窗與後窗也是透明的
  const WY = spec.oneDoor ? 2.55 : 2.29, WH = spec.oneDoor ? 1.05 : 1.58;   // 側窗的高度位置：低地板的窗從 1.5 開始往上
  { const sideGl = new THREE.PlaneGeometry(LEN - 0.3, WH);
    for (const sx of [1, -1]) { const g2 = new THREE.Mesh(sideGl, winMat); g2.position.set(sx * 1.28, WY, zm); g2.rotation.y = sx * Math.PI / 2; g2.renderOrder = 2; ext.add(g2); }
    const rg = new THREE.Mesh(new THREE.PlaneGeometry(1.9, 0.75), winMat); rg.position.set(0, 2.65, zr - 0.01); rg.rotation.y = Math.PI; rg.renderOrder = 2; ext.add(rg); }
  { const gl = new THREE.Mesh(new THREE.PlaneGeometry(2.3, 1.5), winMat); gl.position.set(0, 2.3, zf + 0.02); gl.renderOrder = 2; ext.add(gl); }   // 透明的擋風玻璃
  const headlight = basic(0xfff6c8);
  // 燈具位置各不相同：頭燈在車頭下半部、靠中間；車尾由上到下是方向燈、煞車燈、倒車燈，疊成一組在兩側邊緣
  for (const x of [-1, 1]) {
    box(ext, headlight, 0.4, 0.2, 0.06, x * 0.75, 1.0, zf + 0.03);
    box(ext, brakeMat, 0.22, 0.5, 0.06, x * 1.05, 1.3, zr - 0.01);
    box(ext, reverseMat, 0.22, 0.2, 0.06, x * 1.05, 0.9, zr - 0.01);
  }
  // 方向燈：前、後、車側各一顆（+x 是左側）
  for (const [side, x] of [['L', 1], ['R', -1]]) {
    ext.add(new THREE.Mesh(boxGeo([[0.22, 0.16, 0.06, x * 1.1, 0.62, zf + 0.09, 0], [0.22, 0.2, 0.06, x * 1.05, 1.75, zr - 0.02, 0], [0.06, 0.14, 0.3, x * 1.275, 1.3, L(6.2), 0]]), sigMat[side]));
  }
  // 前門在前輪前方（前懸），中門在兩軸之間
  const doorMat = lambert(0x37546b);
  // 車門：兩片，各自在門口兩側的邊上轉軸，往車內摺進去（使用者：正常開門是往內收）。教練車只有前面那一扇門，市區公車有前門與中門
  for (const z of doorZs) for (const sgn of [1, -1]) {
    const pv = new THREE.Group(); pv.position.set(-1.24, 0, z - sgn * 0.65); pv.userData.sign = sgn;
    pv.add(new THREE.Mesh(boxGeo([[0.05, 1.0, 0.64, 0, 1.2, sgn * 0.32, 0x37546b], [0.05, 0.1, 0.64, 0, 2.65, sgn * 0.32, 0x37546b], [0.06, 1.9, 0.05, 0, 1.65, sgn * 0.62, 0x2b3038]]), vcMat));
    const dg = new THREE.Mesh(new THREE.PlaneGeometry(0.6, 0.9), winMat); dg.position.set(-0.01, 2.15, sgn * 0.32); dg.rotation.y = -Math.PI / 2; dg.renderOrder = 2; pv.add(dg);
    ext.add(pv); doorMeshes.push(pv);
  }
  const archGeo = new THREE.CircleGeometry(0.7, 24, 0, Math.PI), archMat = basic(0x0c0e11);   // 只畫朝外的那一面：從窗戶看進去不會看到對面那顆輪拱浮在半空
  const wheelGeo = new THREE.CylinderGeometry(0.5, 0.5, 0.32, 18);
  wheelGeo.rotateZ(Math.PI / 2);
  const tyre = lambert(0x17181a);
  // 輪胎略凸出車身，加上淺色輪圈與深色輪拱，後照鏡裡才認得出前後輪。後軸是雙輪，所以比較寬
  const hubGeo = new THREE.CylinderGeometry(0.29, 0.29, 0.36, 14);
  hubGeo.rotateZ(Math.PI / 2);
  const hub = lambert(0xc9ced6);
  for (const z of [0, wb]) for (const s of [-1, 1]) {
    const w = new THREE.Mesh(wheelGeo, tyre);
    w.add(new THREE.Mesh(hubGeo, hub));
    if (!z) w.scale.x = 1.7;
    { const am = new THREE.Mesh(archGeo, archMat); am.position.set(s * 1.29, 0.5, z); am.rotation.y = s * Math.PI / 2; ext.add(am); }   // 輪拱：上半是半圓（照片 bus/1、3），不是方形
    w.position.set(s * (z ? 1.13 : 1.02), 0.5, z);
    ext.add(w);
    if (z) frontWheels.push(w);
  }
  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(3.2, 12.8 * k), basic(0x000000, { transparent: true, opacity: 0.28, depthWrite: false }));
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.set(0, 0.04, L(3));
  ext.add(shadow);
  ext.add(new THREE.Mesh(boxGeo(E), vcMat));
  // 乘客：只有市區公車、而且車上真的有乘客才看得到（駕訓班的教練車沒有）；第一位有人上車就出現，第二位要 4 人以上
  const SHIRTS = [0xc45b3a, 0x4f8a5b, 0x3b5b8c, 0xb08a2e, 0x7a4f8a, 0x8a8f96], SKINS = [0xe0b48f, 0xc79a76, 0xa9764f];
  const pax = spec.oneDoor ? [] : seatPos.map(([x, z], n) => { const m = new THREE.Mesh(boxGeo(person(x, FL, z, SHIRTS[n % SHIRTS.length], SKINS[n % 3])), vcMat); m.visible = false; ext.add(m); return m; });

  // 駕駛艙（左駕）。駕駛的眼睛在車身座標 [0.8, 2.3, 車頭後 1.7 公尺]（見 view.js），座位貼著左側車窗、在前輪前方
  // 儀表台：低而平，上緣在視線下方，才看得到車頭前的路面
  C.push([2.45, 0.5, 0.7, 0, 1.25, F(8.62), TRIM], [2.45, 0.06, 0.75, 0, 1.52, F(8.62), DARK]);
  // 駕駛正前方的儀表罩與兩顆錶
  C.push([0.86, 0.26, 0.3, 0.8, 1.66, F(8.42), DARK]);
  const gaugeGeo = new THREE.CircleGeometry(0.075, 20), faceMat = basic(0x24323f), needleMat = basic(0xff5a4a);
  for (const gx of [0.62, 0.98]) {
    const face = new THREE.Mesh(gaugeGeo, faceMat);
    face.position.set(gx, 1.67, F(8.265));
    face.rotation.y = Math.PI;   // 面向駕駛
    cabin.add(face);
    box(cabin, needleMat, 0.012, 0.065, 0.005, gx - 0.015, 1.69, F(8.26));
  }
  // 前擋風玻璃的框：左右 A 柱、上方的路線牌箱、駕駛側遮陽板、車內後照鏡
  C.push([0.09, 1.85, 0.09, 1.215, 2.45, F(8.98), DARK], [0.09, 1.85, 0.09, -1.215, 2.45, F(8.98), DARK], [2.55, 0.34, 0.3, 0, 3.26, F(8.88), DARK]);
  C.push([0.9, 0.22, 0.03, 0.8, 3.0, F(8.72), TRIM], [0.46, 0.15, 0.04, 0.05, 2.98, F(8.74), DARK]);
  box(cabin, basic(0x9fb4c6), 0.42, 0.11, 0.01, 0.05, 2.98, F(8.715));
  // 左側：駕駛旁的車身與窗框（窗台以下是車身，以上是玻璃）
  C.push([0.08, 1.0, 2.9, 1.24, 1.05, F(7.55), TRIM], [0.08, 0.1, 2.9, 1.24, 3.33, F(7.55), DARK], [0.08, 1.85, 0.1, 1.24, 2.45, F(6.2), DARK]);
  // 地板與天花板；右前方是車門，地板在那裡下降成上車階梯
  C.push([1.8, 0.06, 3.2, 0.37, 0.97, F(7.4), GREY], [0.76, 0.06, 1.9, -0.9, 0.6, F(8.0), GREY], [0.05, 0.37, 1.9, -0.52, 0.8, F(8.0), YELLOW], [2.5, 0.05, 3.2, 0, 3.4, F(7.4), TRIM]);
  // 右側前門：門框後柱、門的下半部、扶手、投幣箱
  C.push([0.08, 2.6, 0.1, -1.24, 2.05, F(7.02), DARK], [0.06, 0.55, 1.85, -1.245, 0.72, F(8.0), TRIM], [0.06, 0.08, 1.85, -1.245, 2.0, F(8.0), DARK]);
  C.push([0.3, 0.75, 0.3, -0.3, 1.4, F(8.05), GREY], [0.32, 0.06, 0.32, -0.3, 1.8, F(8.05), YELLOW]);
  cabin.add(new THREE.Mesh(boxGeo(C), vcMat));
  { const fg = new THREE.Mesh(new THREE.PlaneGeometry(2.3, 1.5), winMatIn); fg.position.set(0, 2.3, zf - 0.1); fg.renderOrder = 3; cabin.add(fg);   // 第一視角的前擋玻璃與左側車窗（使用者：前面跟左邊要有玻璃感）
    const lg = new THREE.Mesh(new THREE.PlaneGeometry(4.6, 1.5), winMatIn); lg.position.set(1.22, 2.3, zf - 2.5); lg.rotation.y = -Math.PI / 2; lg.renderOrder = 3; cabin.add(lg);
    // 左邊車窗下面的牆與窗框（不然往左下看是空的）：窗框每 1.5 公尺一根立柱，上下各一條橫框
    const CL = [[0.06, 0.08, 4.6, 1.22, 1.55, zf - 2.5, 0x14171c], [0.06, 0.08, 4.6, 1.22, 3.05, zf - 2.5, 0x14171c], [0.08, 1.5, 0.1, 1.22, 2.3, zf - 0.2, 0x14171c]];   // 左邊的牆本來就有（跟儀表台一樣高，上緣 1.55），窗從那裡開始往上
    for (let z = zf - 1.4; z > zf - 4.8; z -= 1.5) CL.push([0.06, 1.5, 0.08, 1.22, 2.3, z, 0x14171c]);
    cabin.add(new THREE.Mesh(boxGeo(CL), vcMat)); }
  // 雨刷：兩支，軸在擋風玻璃下緣，平常橫躺著
  const wiperGeo = boxGeo([[0.035, 0.9, 0.02, 0, 0.45, 0, 0x08090b], [0.05, 0.5, 0.03, 0, 0.55, 0, 0x08090b]]);
  for (const x of [0.2, -0.75]) {
    const wp = new THREE.Mesh(wiperGeo, vcMat);
    wp.position.set(x, 1.6, F(8.93));
    wp.rotation.z = WIPER_REST;
    cabin.add(wp);
    wipers.push(wp);
    const wo = new THREE.Mesh(wiperGeo, vcMat);   // 車外看得到的那一組（貼在擋風玻璃外面）
    wo.position.set(x, 1.6, F(9.05));
    wo.rotation.z = WIPER_REST;
    ext.add(wo);
    wipers.push(wo);
  }
  // 方向盤：大客車的方向盤又大又平，像端著一個盤子
  const pivot = new THREE.Group();
  // 位置比真車離駕駛遠一點、高一點，這樣直視前方時畫面下緣還看得到方向盤的上半圈
  pivot.position.set(0.8, 1.56, F(7.98));
  pivot.rotation.x = 1.0;   // 盤面朝上偏向駕駛，遠端比近端高
  pivot.add(new THREE.Mesh(boxGeo([[0.1, 0.1, 0.55, 0, 0, 0.28, DARK]]), vcMat));   // 轉向柱往前下方伸進儀表台
  steeringWheel = new THREE.Group();
  steeringWheel.add(new THREE.Mesh(new THREE.TorusGeometry(0.25, 0.027, 8, 32), lambert(RIM)));
  steeringWheel.add(new THREE.Mesh(boxGeo([[0.48, 0.055, 0.03, 0, 0, 0, RIM], [0.055, 0.25, 0.03, 0, -0.125, 0, RIM], [0.16, 0.16, 0.05, 0, 0, 0, DARK]]), vcMat));
  pivot.add(steeringWheel);
  cabin.add(pivot);
  // 車外看得到的方向盤（透過透明的擋風玻璃，使用者）：跟駕駛艙裡的方向盤一起轉
  const extPivot = new THREE.Group(), extWheel = new THREE.Group();
  const cabGrp = new THREE.Group(); cabGrp.position.y = DY; ext.add(cabGrp);   // 司機、方向盤、踏板、排檔桿跟著地板高度一起降（低地板）
  extPivot.position.set(0.8, 1.95, zf - 0.9); extPivot.rotation.x = 1.0;
  extPivot.add(new THREE.Mesh(boxGeo([[0.1, 0.1, 0.55, 0, 0, 0.28, DARK]]), vcMat));
  extWheel.add(new THREE.Mesh(new THREE.TorusGeometry(0.25, 0.027, 8, 32), lambert(RIM)));
  extWheel.add(new THREE.Mesh(boxGeo([[0.48, 0.055, 0.03, 0, 0, 0, RIM], [0.055, 0.25, 0.03, 0, -0.125, 0, RIM], [0.16, 0.16, 0.05, 0, 0, 0, DARK]]), vcMat));
  extPivot.add(extWheel); cabGrp.add(extPivot);
  // 踏板（離合器、煞車、油門，由左到右；使用者）：車外看得到，踩下去會動
  // 三個踏板大小不一樣：離合器中等、煞車最大（寬）、油門窄長
  const pedals = [[1.07, 0.15, 0.22], [0.8, 0.26, 0.2], [0.52, 0.1, 0.3]].map(([x, pw, ph]) => { const p = new THREE.Mesh(boxGeo([[pw, ph, 0.03, 0, ph / 2, 0, 0x2a2e35]]), vcMat); p.position.set(x, 1.5, zf - 0.6); p.rotation.x = -0.7; cabGrp.add(p); return p; });
  // 排檔桿（駕駛右手邊的地板）：桿子依檔位在 H 型的位置傾斜，換檔時跟著動
  const shifter = new THREE.Group(); shifter.position.set(0.42, 1.52, zf - 1.1); cabGrp.add(shifter);
  shifter.add(new THREE.Mesh(boxGeo([[0.05, 0.4, 0.05, 0, 0.2, 0, 0x2a2e35], [0.1, 0.1, 0.1, 0, 0.42, 0, 0x111418]]), vcMat));
  cabGrp.add(new THREE.Mesh(boxGeo([[0.18, 0.06, 0.18, 0.42, 1.53, zf - 1.1, 0x14171c]]), vcMat));   // 排檔座
  // 司機（只有開的那台有）：身體、頭、手、腳都會動——手握方向盤跟著轉、換檔時右手去握排檔桿、腳踩哪個踏板就放在哪個踏板上、轉彎與倒車時頭會轉
  let animDriver = () => {};
  if (opts.driver !== false) {
    const drv = new THREE.Group(); cabGrp.add(drv);
    const part = (w, h, d, col, x, y, z) => { const p = new THREE.Mesh(boxGeo([[w, h, d, 0, 0, 0, col]]), vcMat); p.position.set(x, y, z); drv.add(p); return p; };
    const limb = (w, col) => { const l = new THREE.Mesh(boxGeo([[w, w, 1, 0, 0, 0.5, col]]), vcMat); drv.add(l); return l; };
    const sz = zf - 1.5;   // 司機座在前門旁邊（一開門就是駕駛座那一側），靠近儀表台、手碰得到（使用者）
    const torso = part(0.44, 0.6, 0.26, 0x3b5b8c, 0.8, 1.9, sz), head = part(0.22, 0.24, 0.22, 0xe0b48f, 0.8, 2.36, sz);
    head.add(new THREE.Mesh(boxGeo([[0.25, 0.09, 0.25, 0, 0.14, 0, 0x2a2018]]), vcMat));
    const armL = limb(0.1, 0x3b5b8c), armR = limb(0.1, 0x3b5b8c), legL = limb(0.16, 0x2d3440), legR = limb(0.16, 0x2d3440);
    const handL = new THREE.Object3D(), handR = new THREE.Object3D();   // 方向盤上的兩個握點（跟著方向盤轉，不畫）
    handL.position.set(0.22, 0.1, 0); handR.position.set(-0.22, 0.1, 0); extWheel.add(handL, handR);
    const skinM = boxGeo([[0.11, 0.11, 0.11, 0, 0, 0, 0xe0b48f]]), fistL = new THREE.Mesh(skinM, vcMat), fistR = new THREE.Mesh(skinM, vcMat); drv.add(fistL, fistR);   // 真正看得到的手：每格移到手臂的末端（握方向盤時在握點、換檔時在排檔桿頭，使用者：手要跟著手臂過去）   // 方向盤的十點與兩點鐘位置（跟著方向盤轉）
    const footL = part(0.14, 0.08, 0.22, 0x111418, 1.1, 1.52, zf - 0.95), footR = part(0.14, 0.08, 0.22, 0x111418, 0.7, 1.52, zf - 0.95);
    const shL = new THREE.Vector3(1.02, 2.1, sz + 0.05), shR = new THREE.Vector3(0.58, 2.1, sz + 0.05), hipL = new THREE.Vector3(0.92, 1.6, sz + 0.2), hipR = new THREE.Vector3(0.68, 1.6, sz + 0.2);
    const P = { clutch: new THREE.Vector3(1.07, 1.6, zf - 0.6), brake: new THREE.Vector3(0.8, 1.6, zf - 0.6), gas: new THREE.Vector3(0.52, 1.6, zf - 0.6), restL: new THREE.Vector3(1.1, 1.54, zf - 0.9), restR: new THREE.Vector3(0.7, 1.54, zf - 0.9) };
    const COL = { R: 0, 1: 1, 2: 1, 3: 2, 4: 2, 5: 3, 6: 3 }, ROW = { R: 1, 1: -1, 2: 1, 3: -1, 4: 1, 5: -1, 6: 1 };
    let lastGear = 'N', shiftT = 0, tx = 0, tz = 0;
    const w = new THREE.Vector3(), tmp = new THREE.Vector3();
    const aim = (l, from, to) => { l.position.copy(from); l.lookAt(drv.localToWorld(tmp.copy(to))); l.scale.z = from.distanceTo(to); };
    const toLocal = (obj) => drv.worldToLocal(obj.getWorldPosition(w.set(0, 0, 0)));
    animDriver = (b, inp, gear, dt, kn) => {
      if (gear !== lastGear) { lastGear = gear; shiftT = 0.8; }
      shiftT = Math.max(0, shiftT - dt);
      // 排檔桿：在 H 型裡的位置（空檔在中間）
      const c = COL[gear], r = ROW[gear];
      let goalZ = c === undefined ? 0 : (c - 1.5) * -0.1, goalX = c === undefined ? 0 : -r * 0.22;
      if (kn && kn.drag) { goalZ = (kn.x - 1.5) * -0.1; goalX = -kn.y * 0.22; shiftT = 0.35; }   // 手指在拖的時候，桿子跟著手指、右手就握在桿頭上，不是等檔位換了才動
      tx += (goalX - tx) * Math.min(1, dt * 9); tz += (goalZ - tz) * Math.min(1, dt * 9);
      shifter.rotation.x = tx; shifter.rotation.z = tz;
      // 手：左手一直握方向盤，右手換檔時去握排檔桿、其他時候握方向盤
      const hl = toLocal(handL).clone(), hr = (shiftT > 0 ? drv.worldToLocal(shifter.localToWorld(new THREE.Vector3(0, 0.42, 0))) : toLocal(handR)).clone();
      aim(armL, shL, hl); aim(armR, shR, hr); fistL.position.copy(hl); fistR.position.copy(hr);
      if (shiftT > 0) { /* 右手握在桿頭 */ }
      // 腳：右腳踩油門或煞車、左腳踩離合器；沒踩的時候放在踏板旁邊
      const rt = inp.brake > 0.08 ? P.brake : inp.gas > 0.05 ? P.gas : P.restR, lt = inp.clutch > 0.3 ? P.clutch : P.restL;
      footR.position.lerp(rt, Math.min(1, dt * 14)); footL.position.lerp(lt, Math.min(1, dt * 14));
      aim(legR, hipR, footR.position); aim(legL, hipL, footL.position);
      // 身體與頭：轉彎時往轉的方向、倒車時往後看
      head.rotation.y = -b.steerFrac * 0.5 + (gear === 'R' ? 0.9 : 0);
      torso.rotation.z = b.steerFrac * -0.08; torso.rotation.x = -Math.max(-0.1, Math.min(0.1, (inp.brake - inp.gas) * 0.1));
    };
  }
  mesh.rotation.order = 'YXZ';   // 先轉朝向，再依坡度抬頭
  (opts.parent ?? scene).add(mesh);
  if (opts.noCabin) cabin.visible = false;
  const eyeY = spec.oneDoor ? 2.3 : 1.8;   // 第一視角的眼睛高度：低地板的市區公車比教練車低 0.5（使用者），駕駛艙內裝（儀表台、玻璃）一起降
  if (!spec.oneDoor) cabin.position.y = eyeY - 2.3;
  const zfOut = zf;
  return { mesh, ext, cabin, brakeMat, reverseMat, sigMat, doorMeshes, frontWheels, wipers, steeringWheel, extWheel, pedals, pax, mirrors, zf: zfOut, animDriver, setSign: drawSign, eyeY, cabGrp };
}