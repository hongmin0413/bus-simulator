// 公車車身模型（駕訓班教練車與市區公車共用；也給場地裡停著的別台大客車用）
import { THREE, scene, box, boxGeo, vcMat, lambert, basic, winMat, winMatIn, mirrorStatic, mirrorGeo, prismGeo, sitter, person, seatOnly, eyes, mergeParts, mergeStatic, indexGeometry } from './world.js';
import { busShape, capsule, rect as collisionRect } from './collide.js';
import { vehicleShade } from './scenery.js';

// 兩台車：城市關卡的 12 公尺市區公車，與駕訓班關卡專用的教練車。各自一個 rig，換關卡時切換（setBusModel）
// 城市公車取甲類大客車（12 公尺級市區公車）常見的數值：長 12、寬 2.5、高約 3.5（含車頂冷氣）、軸距 6、前懸 2.7、後懸 3.3 公尺
// 教練車是 2008 年出廠、36 座的甲類大客車（黃底綠裙、黑黃斜紋），長度與軸距沒有資料，從照片與場地的格子大小估：長 9.2、軸距 4.4、前懸 2.2、後懸 2.6 公尺（使用者記得教練車比一般公車短）
// 原點在後軸中心。區域 +z 為車頭，+x 為左側（駕駛座），-x 為右側（車門）。zr / zf 是車尾與車頭的 z 座標
export const CITY = { zr: -3.3, zf: 8.7, wb: 6, sign: '2 市區環線', paint: 0xf4f4f0, stripe: 0xf4f4f0, band: 0xee7a22, skirt: 0xee7a22, citySeat: 0x2f55a0 };   // 座椅藍色（使用者給的低地板公車車內照片：一般座椅藍、優先座紅）   // 橘色柴油款（使用者：有些 307 比較橘）：白車頂與白色細帶，窗下與裙邊是大片橘色   // 市區公車照台北客運 307 的外觀：白底、下半橘色飄帶（stripe）、淺灰裙邊（使用者；照片在 .agents/memory/images/city/307）
export const SCHOOL_BUS = { zr: -2.9, zf: 7.3, wb: 5.0,   /* 2026-12-01 加長：照片上的教練車是 36 人座、總重 13.5 噸的甲類大客車，約 10～10.5 公尺；原本 9.2（−2.6～6.6、軸距 4.4） */ sign: '駕訓班', paint: 0xe3a41a, band: 0xe3a41a, skirt: 0x0f7f6a, roof: 0x0f7f6a, stripes: true, oneDoor: true };   // roof：車頂顏色（照片上教練車車頂是綠的，跟下面的裙邊同色，2026-12-09 使用者）
// 對照教練車的鏡面：路面占大半、天空在上緣，車身沿內側收進去。
const SIDE_MIRROR_VIEW = {
  L: { direction: [0.071, -0.345, -1], fov: 46 },
  R: { direction: [-0.043, -0.385, -1], fov: 48 },
};
export const WIPER_REST = -1.45, WIPER_SWEEP = 1.75;
export const PEDAL_REST = 0.8, PEDAL_TRAVEL = 0.35;   // 踏板沒踩時往前斜的角度、踩到底再往前倒多少（弧度）   // 雨刷橫躺的角度、一次擺多少（弧度）
const TRIM = 0x2b3038, DARK = 0x14171c, RIM = 0x3a4049, GREY = 0x6b727c, YELLOW = 0xf2c200, ARCH = 0x101317, WINDOW = 0x1a2733, PLATE = 0xf5f5f5;
const cabSkinMat = vcMat.clone();   // 骨架和靜態街景分開快取，避免每面鏡子重選著色器

export function buildBus(spec, opts = {}) {
  const { zr, zf, wb } = spec, k = (zf - zr) / 12;
  // 座標換算：原本的模型照城市公車「車身從 z = -3 到 9」寫。L：隨車長伸縮的車身部分；F：貼著車頭的駕駛艙與車頭零件
  const L = (z) => zr + (z + 3) * k, F = (z) => zf - 9 + z;
  const mesh = new THREE.Group(), ext = new THREE.Group(), cabin = new THREE.Group();   // ext：車外看得到的部分；cabin：駕駛艙內裝
  mesh.add(ext, cabin);
  const uLamp = [new THREE.Color(0xfff6c8), new THREE.Color(0x661111), new THREE.Color(0x8a8f96), new THREE.Color(0x6a4a00), new THREE.Color(0x6a4a00)];
  const brakeMat = { color: uLamp[1] }, reverseMat = { color: uLamp[2] };   // 倒車燈：入 R 檔（引擎發動中）時亮白燈
  const sigMat = { L: { color: uLamp[3] }, R: { color: uLamp[4] } };
  const doorMeshes = [], frontWheels = [], wipers = [];
  const axles = new THREE.Group();
  axles.rotation.order = 'ZXY';
  ext.add(axles);
  let steeringWheel;
  // 不會動的方塊先收集起來，最後各合併成一個幾何體（車外一個、駕駛艙一個），減少手機的繪圖負擔
  const E = [], C = [], TREAD_W = 0.1;
  // 車身、腰線帶、裙邊、側窗
  // 整台車身是空的（使用者：窗戶要透明、從窗戶看進去要有座位與人）：下半車身、車頂、腰牆、四角的柱子，窗戶另外用透明玻璃
  const zm = (zf + zr) / 2, LEN = zf - zr;
  const FL = spec.oneDoor ? 1.5 : 0.55, PLAT = spec.oneDoor ? 0 : 0.2, DY = FL + PLAT - 1.5, CDROP = spec.oneDoor ? 0 : 0.5;   /* 2026-12-01 使用者：市區公車地板再低一點，門下面只剩一點點（0.75 → 0.55）。PLAT：駕駛平台比乘客地板高多少（真的低地板公車駕駛座是墊高的；地板降低時駕駛艙一起降，眼睛太低、儀表台擋住方向盤，使用者）。DY：車外的司機、方向盤、踏板往下移多少；CDROP：第一視角駕駛艙往下移多少（維持原本的 −0.75／0.5） */   // 地板高度：教練車 1.5；市區公車是低地板（0.75），門口只有一小步、沒有階梯（使用者）
  // 車門口（右側）：下半車身在門口那一段斷開，裡面做兩階上車階梯（使用者：車門與車身的接合處很怪）
  const doorZs = (spec.oneDoor ? [F(8.2)] : [F(8.0), L(2.6)]).sort((p, q) => p - q), dsegs = [];
  { let a = zr; for (const dz of doorZs) { dsegs.push([a, dz - 0.65]); a = dz + 0.65; } dsegs.push([a, zf]); }
  // 輪拱：側板在輪子那一段挖出半圓形的洞，輪子轉的時候才不會被車身卡住（使用者：方向盤轉動時輪子被車子卡住）。
  // 洞緣是真的圓弧（多邊形柱，不是方塊階梯）；洞裡有一圈深色的內壁加一塊背板，從洞看不到車廂裡面（使用者）
  const WHEELS = [[0, 0.55, 0.69], [wb, 0.58, 0.84]];   /* 2026-12-01 使用者：輪子跟上面的半圓差很多很怪。輪胎半徑 0.5，前輪洞原本 0.68 改 0.58（留轉向空間），後輪 0.55 */   // [輪軸 z, 洞半徑, 背板的 x]：背板要在中間地板板的外面，不然地板的綠色會從背板穿出來（後輪那一段中間地板板改窄）   /* 2026-12-01 輪距照真實大客車改窄：後輪雙胎中心 0.95、前輪 1.03，後輪背板跟著內移到 0.69 */
  const AY = 0.5, YTOP = 1.5, YBOT = 0.45;
  const RC = 0.13, FW = 2 * (1.26 - RC), zfR = zf - RC, zrR = zr + RC;
  const SIGN_YF = spec.stripe ? 2.87 : 2.88, SIGN_YR = spec.stripe ? 2.87 : 2.88, SIGN_H = 0.38;   /* 2026-12-09 教練車 2.91 → 2.88：上緣 3.1 → 3.07 對齊車頂下緣（側窗上緣 3.075）（車頂四角是圓的，車角黑色高出車頂下緣那 3 公分從側面看得到，使用者） */   /* 2026-12-01 教練車上緣原本 3.29 伸到車頂板前緣、車角黑色只到 3.1，角上一半黑一半黃（使用者）；改成上緣 3.1 對齊車頂板下緣與車角黑色上緣 */   // 市區公車：下緣 2.68 對齊側面那條黑條、上緣 3.06 對齊上面的橘色帶（使用者：四個角對齊）   // 前後路線牌的中心高度與高度（車角圓柱面在路線牌那一段是黑色）   /* 2026-12-01 使用者：車身四個角都要圓弧。四個直角邊是半徑 RC 的 1/4 圓柱面（跟車頂、上面那條帶子的圓角一樣），側牆只做到圓角開始的地方，前後的板子寬 FW */
  // 市區公車側面最上面的黑條（2.68 起）上緣：跟車角黑色（路線牌下緣到 3.06）同高；黑條原本到 3.08，比車角高 2 公分、兩邊對不齊（2026-12-09 使用者），多出來的 3.06～3.08 改成上面車頂的顏色
  const BTOP = 3.06, topBand = (w, x, y0, y1, len, zc, dy = 0, cap = true) => [[w, BTOP - y0, len, x, (y0 + BTOP) / 2 + dy, zc, 0x14171c], ...(cap ? [[w, y1 - BTOP, len, x, (BTOP + y1) / 2 + dy, zc, spec.paint]] : [])];   /* cap：上面補車身色到 y1（第一視角的牆用）；車外不補，改由車頂往下伸到 3.06 蓋住（補的那條跟車頂差 1 公分、在車角跟橘色帶疊在一起會閃，2026-12-09 使用者） */
  const bandsY = [[YBOT, 0.75, spec.skirt, true], [0.75, 1.0, spec.stripe ?? spec.paint, false], [1.0, YTOP, spec.band, true]];   // 裙邊、車身色、腰線帶
  const xr = (outer) => (spec.oneDoor ? [0, outer ? 1.26 : 1.25] : [1.19, outer ? 1.26 : 1.25]);   // 側板 x 範圍：教練車側面是實心塊，低地板是薄牆
  const WG = [];
  const poly = (sx, pts, outer, col, openEdges) => {
    if (pts.length < 3) return;
    const [x0, x1] = xr(outer);
    WG.push({ pts, xa: sx * x0, xb: sx * x1, color: col, openEdges });
  };
  const rect = (sx, z0, z1, y0, y1, outer, col) => { if (z1 - z0 > 0.004 && y1 - y0 > 0.004) poly(sx, [[z0, y0], [z1, y0], [z1, y1], [z0, y1]], outer, col); };
  const solid = (sx, z0, z1, y0, y1) => { for (const [b0, b1, col, outer] of bandsY) rect(sx, z0, z1, Math.max(y0, b0), Math.min(y1, b1), outer, col); };
  const hh = (R, y) => (y <= AY ? R : Math.sqrt(Math.max(0, R * R - (y - AY) * (y - AY))));
  const wallSeg = (sx, a, b) => {
    let cur = a;
    for (const [wz, R, lx] of WHEELS) {
      const z0 = Math.max(a, wz - R), z1 = Math.min(b, wz + R); if (z1 <= z0) continue;
      solid(sx, cur, z0, YBOT, YTOP);
      const yt = AY + R, cl = (z) => Math.max(z0, Math.min(z1, z));
      for (const [b0, b1, col, outer] of bandsY) {
        const lo = Math.max(b0, YBOT), hi = Math.min(b1, yt);
        if (hi - lo > 0.004) {
          const M = Math.max(2, Math.ceil((hi - lo) / 0.05)), ys = Array.from({ length: M + 1 }, (_, i) => lo + (hi - lo) * i / M);
          const left = ys.map((y) => [cl(wz - hh(R, y)), y]);
          const right = ys.map((y) => [cl(wz + hh(R, y)), y]).reverse();
          // 洞口與輪拱內壁共用弧線，車身色帶的斷面由深色內壁接起來。
          poly(sx, [[z0, lo], ...left, [z0, hi]], outer, col, [1, 1 + M]);
          poly(sx, [[z1, lo], [z1, hi], ...right], outer, col, [2, 2 + M]);
          for (const pts of [left, right]) WG.push({ type: 'tunnel', pts, xa: sx * xr(outer)[1], xb: sx * lx, color: 0x08090b });
        }
        rect(sx, z0, z1, Math.max(b0, yt), b1, outer, col);
      }
      const arc = [[wz - R, YBOT], [wz - R, AY]]; for (let i = 1; i < 24; i++) { const t = Math.PI - Math.PI * i / 24; arc.push([wz + R * Math.cos(t), AY + R * Math.sin(t)]); } arc.push([wz + R, AY], [wz + R, YBOT]);
      WG.push({ type: 'plate', pts: arc, xa: sx * lx, color: 0x08090b });
      cur = z1;
    }
    solid(sx, cur, b, YBOT, YTOP);
  };
  wallSeg(1, zrR, zfR);
  for (const [a, b] of dsegs) { const a1 = Math.max(a, zrR), b1 = Math.min(b, zfR); if (b1 - a1 > 0.004) wallSeg(-1, a1, b1); }
  if (spec.oneDoor) for (const [b0, b1, col] of bandsY) for (const zc of [zf - RC / 2, zr + RC / 2]) E.push([FW, b1 - b0, RC, 0, (b0 + b1) / 2, zc, col]);   /* 教練車下半車身是實心的：側牆縮到圓角後，前後兩端補一塊（寬到圓角為止） */
  ext.add(new THREE.Mesh(prismGeo(WG), vcMat));
  { /* 四個角：1/4 圓柱面，每一段高度的顏色跟側牆一樣（裙邊、腰線、車身色帶、窗那一段是車身色），上緣到車頂（市區公車到上面那條橘色帶）為止 */
    const capTop = spec.stripe ? 3.06 : 3.07, capMat = {};   // 2026-12-09 教練車 3.1 → 3.07 到車頂下緣為止（車頂改綠色，伸進車頂的那 3 公分黃色會從圓角透出來閃）
    for (const [sz, sy] of [[1, SIGN_YF], [-1, SIGN_YR]]) {   // 路線牌下緣以上是黑色（跟路線牌兩端的黑色側板接在一起；使用者：黃色板子太長蓋住黑色）
      const sb = sy - SIGN_H / 2, bands = [...bandsY.map(([b0, b1, col]) => [b0, b1, col]), [YTOP, sb, spec.paint], [sb, sy + SIGN_H / 2, 0x0b0a08], [sy + SIGN_H / 2, capTop, spec.paint]];   // 黑色只到路線牌上緣，再上去到車頂是車身色
      for (const [b0, b1, col] of bands) { if (b1 - b0 < 0.004) continue; const g0 = new THREE.CylinderGeometry(RC, RC, b1 - b0, 10, 1, true, 0, Math.PI / 2), m0 = capMat[col] ||= lambert(col, { side: THREE.DoubleSide });   /* 兩面都畫：從車外隔著車窗看到對面車角的內側時，單面的圓柱面是透明的，看起來車角斷掉（2026-12-03 使用者） */
        for (const [sx, th] of sz > 0 ? [[1, 0], [-1, -Math.PI / 2]] : [[1, Math.PI / 2], [-1, Math.PI]]) { const c = new THREE.Mesh(g0, m0); c.rotation.y = th; c.position.set(sx * (1.26 - RC), (b0 + b1) / 2, sz > 0 ? zfR : zrR); ext.add(c); } } } }
  if (!spec.oneDoor) {   // 低地板：地板是一片薄板（中間整條、兩側各自避開輪洞），兩端是前後板
    { const [rz, rR] = WHEELS[0], a = Math.max(zr, rz - rR - 0.15), b = rz + rR + 0.15; for (const [z0, z1, w] of [[zr, a, 1.6], [a, b, 1.36], [b, zf, 1.6]]) if (z1 - z0 > 0.004) E.push([w, FL - 0.45, z1 - z0, 0, (FL + 0.45) / 2, (z0 + z1) / 2, spec.paint]); }   /* 中間地板板：後輪那一段窄一點（x 到 0.68），不伸進後輪洞 */
    E.push([FW, 1.05, 0.04, 0, 0.975, zf - 0.02, spec.band ?? spec.paint], [FW, 1.05, 0.34, 0, 0.975, zr + 0.17, spec.band ?? spec.paint]);   // 前後下半的面板（角由圓柱面補）。車頭那塊是薄板（2026-12-01 使用者：要有、高度跟兩邊橘色一樣，但只是板子、裡面不佔空間），車尾維持實心
    for (const sx of [1, -1]) for (const [a, b] of [[zr, zf]]) { let cur = a; for (const [wz, R] of WHEELS) { const z0 = Math.max(a, wz - R - 0.15), z1 = Math.min(b, wz + R + 0.15); if (z1 <= z0) continue; if (z0 > cur) E.push([0.45, FL - 0.45, z0 - cur, sx * 1.025, (FL + 0.45) / 2, (cur + z0) / 2, spec.paint]); cur = z1; } if (b > cur) E.push([0.45, FL - 0.45, b - cur, sx * 1.025, (FL + 0.45) / 2, (cur + b) / 2, spec.paint]); }
  }
  E.push(spec.stripe ? [2.51, 0.28, LEN - 0.62, 0, 3.2, zm, spec.paint, 0.12, 'y-,z-,z+'] : [2.52, 0.28, LEN, 0, 3.21, zm, spec.roof ?? spec.paint, 0.12, 'y-']   /* 教練車 2026-12-09：寬 2.5 → 2.52，側面跟車身 1.26 切齊（車門上方的板子跟車頂之間原本差 1 公分一階，使用者） */   /* 2026-12-09 市區公車：車頂下緣 3.07 → 3.06 接側面黑條上緣、寬 2.51（原本中間補一條車身色，看起來像多一條縫）；只做前後橘色帶中間那段、兩端平切接在橘色帶上（伸進橘色帶裡跟它的側面只差 5 公釐，車角會閃白，使用者）、高度跟橘色帶一樣 3.06～3.34 */ /* 2026-12-02 使用者：車頂跟車身之間某些角度看得到縫（四邊）。車頂下緣 3.10 → 3.07，蓋過側牆頂（約 3.08） */, [FW, 0.8, 0.1, 0, 1.9, zr + 0.05, spec.paint]);
  if (spec.stripe) E.push([2.52, 0.28, 0.34, 0, 3.2, zf - 0.14, spec.band, 0.13, 'x-,x+,y-'], [2.52, 0.28, 0.34, 0, 3.2, zr + 0.14, spec.band, 0.13, 'x-,x+,y-'] /* 2026-12-02 使用者：橘色下緣直接接路線牌，不要露出白色車頂（底邊改方角） */, [FW, 0.25, 0.11, 0, 0.875, zf - 0.05, spec.stripe], [FW, 0.25, 0.11, 0, 0.875, zr + 0.05, spec.stripe], [FW, 0.75, 0.1, 0, 2.675, zr + 0.05, spec.paint]);   // 前後面板下半的橘色帶；車尾上半是實心的白板（307 車尾沒有玻璃，使用者）
  for (const dz of doorZs) {
    /* 車門兩側沒有桿子（使用者 2026-12-01：市區公車、教練車都沒有） */
    E.push(...(spec.oneDoor ? [[0.05, 0.39, 1.3, -1.235, 2.875, dz, spec.paint]] : topBand(0.05, -1.235, 2.68, 3.08, 1.42, dz, 0, false)));   /* 2026-12-09 使用者：教練車板子下緣改回 2.68（門葉上緣到這裡，對齊車頭路線牌黑色下緣）；市區公車門上的黑色板子保留（使用者：要拿掉的是門楣那條小黑條），門葉上緣一樣拉到板子下緣 2.68 */   /* 2026-12-09 教練車：長 1.42 → 1.3 跟門口同寬（原本兩邊各多 6 公分蓋到側窗）、上緣 3.1 → 3.07 接車頂下緣；中心 x −1.25 → −1.235，外緣 1.26 跟側面同一個面（原本凸出 1.5 公分，使用者） */   /* 2026-12-02 市區公車：外緣 1.26、高度 2.68～3.08，跟側面黑條同一個面同高（原本凸出 1.5 公分、上緣高 2 公分，看得到接縫） */   // 車門上方到車頂的那一段原本是空的：市區公車是黑色板子（前門、中門都有），教練車是車身的黃色板子（使用者）
    if (spec.oneDoor) E.push([0.15, 0.03, 1.3, -1.185, 2.695, dz, spec.paint]);   /* 2026-12-09 門楣改到 2.68～2.71（門葉上緣 2.68）；市區公車不放（深色的小黑條，使用者要拿掉） */   /* 2026-12-09 教練車：門上板子下緣 2.68 → 2.65 接門葉上框，門楣改車身黃（原本黑色，使用者） */   /* 門楣：門口上緣往車內 15 公分的深色框（門葉上框到 2.65，上面到板子下緣 2.68 之間不再透空） */
    if (spec.oneDoor) E.push([1.18, 0.09, 1.3, -0.64, 0.495, dz, GREY], [0.03, 0.11, 1.3, -1.245, 0.505, dz, spec.skirt], [0.5, 0.57, 1.3, -0.3, 0.735, dz, GREY]);   // 教練車：兩階階梯   /* 2026-12-09 階梯長 1.3 → 1.04（兩邊各讓 13 公分）：門葉往內摺開時下緣（0.7）會插進階梯（使用者：開門被階梯吃掉）；讓出來的地方墊到 0.68，剛好在門葉下面（門葉下緣改 0.56 後降到 0.54；外面綠色板只到 0.56，門葉關著時接在它上面） */   /* 同日使用者：不要下面那階（0.45～0.7），門口地面跟兩側一樣只到 0.54，只留上面那階 */   /* 同日使用者：門葉摺開後末端到 x ≈ −0.6，原本階梯前緣 −0.65 會擋住一截：階梯前緣退到 −0.55；長度回到門口全寬 1.3；門口地面一整片從外緣鋪到車內 −0.05（原本只到 −0.65，跟階梯前緣 −0.55 中間空一條看得到車底，使用者）；高度取車廂地板（黃色，1.5）到門口地面（0.54）的中間 1.02 */   /* 同日：第一階與外面的綠色板頂 0.75 → 0.7 對齊門葉下緣（原本高出 5 公分，開門時擋住門葉下框，使用者） */   /* 2026-12-09 第一階朝外那一面改成裙邊的綠色（跟兩旁一樣，使用者）：灰色階梯往內縮 3 公分，外面貼一片綠色 */
    if (spec.oneDoor && dz + 0.65 < zfR) { const sb = SIGN_YF - SIGN_H / 2; E.push([0.025, sb - 2.05, zfR - dz - 0.65, -1.2475, (2.05 + sb) / 2, (dz + 0.65 + zfR) / 2, spec.paint], [0.025, 3.07 - sb, zfR - dz - 0.65, -1.2475, (sb + 3.07) / 2, (dz + 0.65 + zfR) / 2, 0x0b0a08]); }   /* 2026-12-09 門口前緣（zf − 0.15）到右前車角圓弧（zf − 0.13）之間 2 公分，腰牆以上原本是空的，看得到縫（使用者）：補一條，顏色跟車角一樣（路線牌那段黑色） */
    if (spec.oneDoor) E.push([TREAD_W, 0.004, 1.3, -0.5, 1.022, dz, YELLOW]);
    // 市區公車（低地板）：門口沒有階梯，直接走進去（使用者）
  }
  if (spec.oneDoor) for (const [sx, sz] of [[1, 1], [1, -1], [-1, -1]]) { const sb = (sz > 0 ? SIGN_YF : SIGN_YR) - SIGN_H / 2; E.push([0.15, sb - YTOP, 0.23, sx * 1.17, (YTOP + sb) / 2, sz > 0 ? zf - 0.135 : zr + 0.135, spec.paint]); }   /* 教練車車角內側補一根車身色的柱子：車角只是一片 1/4 圓弧，斜著看會從擋風玻璃邊緣直接看穿到側窗外面，像斷了一條縫（2026-12-03 使用者）。右前是車門，不補 */
  for (const sx of [1, -1]) {   /* 原本的方角柱與補板拿掉，四個角改成圓柱面（下面 corner caps） */   /* 上緣到頂蓋下面為止（使用者：頂到橘色頂蓋裡多一塊怪怪的） */   /* 四個角：側窗到 ±0.15 為止、角柱只有 0.1 寬，中間空了一條看得到車內（使用者 2026-12-01），補一片車身色的板子 */   /* 車角的柱子頂到車頂裡面，不留縫（使用者圈的：車頂圓角跟柱子之間斷掉） */ if (!spec.oneDoor) continue; if (sx > 0) E.push([0.06, 0.55, LEN - 2 * RC, 1.22, 1.78, zm, spec.paint]); else for (const [a, b2] of dsegs) { const a1 = Math.max(a, zrR), b1 = Math.min(b2, zfR); if (b1 - a1 > 0.004) E.push([0.06, 0.55, b1 - a1, -1.22, 1.78, (a1 + b1) / 2, spec.paint]); } }   // 右側的腰牆在門口那一段斷開（使用者：開門時有東西卡在那）
  const dashLift = 0.15, wheelLift = 0.11, seatLift = 0.09, seatZ = zf - 1.22;
  const DW = spec.oneDoor ? 1.1 : 1.6, DX = spec.oneDoor ? 0.6 : 0.35;   // 儀表台寬度與中心：教練車只到駕駛這一側（x 0.05～1.15），不要伸到右邊階梯上面（使用者：懸空在階梯上）
  E.push([DW, 0.45 + dashLift, 0.5, DX, 1.75 + DY + dashLift / 2, zf - 0.35, DARK, 0.1], ...seatOnly(0.8, 1.7 + DY + seatLift, seatZ),
    [0.29, 0.2 + seatLift, 0.32, 0.8, 1.6 + DY + seatLift / 2, seatZ, DARK, 0.025]);
  if (PLAT) E.push([1.15, PLAT, 1.85, 0.68, FL + PLAT / 2, zf - 1.03, 0x5d646e, 0.02]);   // 駕駛平台（低地板公車：駕駛座那一區比乘客地板高）
  if (!spec.oneDoor) E.push([0.3, 0.75, 0.3, 0.0, FL + 0.15, F(8.05), 0x9aa1a8, 0.03], [0.32, 0.06, 0.32, 0.0, FL + 0.55, F(8.05), 0xe8c11b, 0.02]);   // 前門旁的投幣箱：車外也要看得到（跟第一視角駕駛艙裡的同一個位置；駕駛艙整個下降 0.5，所以高度比駕駛艙裡的低 0.5）   // opts.driver === false：場地裡停著的別台，沒有司機
  // 座位：左右各兩個雙人座，從司機後面一路排到車尾（中門那一側留出門口）
  const seatCol = spec.oneDoor ? 0x4a3a2a : (spec.citySeat ?? 0x2d5c7a), seatPos = [], standPos = [];   // seatPos：坐著的位置 [x, z, 地板高度, 面向]；standPos：站著的位置 [x, z, 地板高度, 面向, 手要不要舉起來抓吊環]（面向 0 = 車頭，±1 = 朝 ±x）
  for (let z = zf - 2.25; spec.oneDoor && z > zr + 0.6; z -= 0.9) for (const x of [0.94, 0.42, -0.42, -0.94]) {   // 教練車 9 排 × 4 = 36 座（2026-12-03 使用者：真實是 36 人座，原本間距 0.95 只排得下 8 排）
    if (!spec.oneDoor && x < 0 && Math.abs(z - L(2.6)) < 1.3) continue;
    if (!spec.oneDoor && Math.abs(x) > 0.9 && WHEELS.some(([wz, R]) => Math.abs(z - 0.14 - wz) < R + 0.5)) continue;   // 輪洞上方不放靠窗的座位（不然椅子會從輪洞的背板穿出來，從洞裡看得到）
    const sw = spec.oneDoor ? 0.5 : 0.46;   // 市區公車座椅窄一點，走道才有約 0.55 公尺
    E.push([sw, 0.1, 0.5, x, FL + 0.05, z, seatCol, 0.03], [sw, spec.oneDoor ? 0.6 : 0.48, 0.1, x, spec.oneDoor ? FL + 0.4 : FL + 0.34, z - 0.28, seatCol, 0.04]);   // 低地板公車的椅背矮一點（使用者：低地板的椅子太高）
    seatPos.push([x, z]);   // 乘客站位（以前這句被接在上一行的註解後面，乘客一個都沒有）
  }
  if (!spec.oneDoor) {   // 駕駛座後面的隔板（307 這類公車的駕駛座後面有一道隔板；外面看得到的，駕駛艙內裝（第一視角）也要有，位置相同，使用者）
    const zp = zf - 1.82, rim = 0x30363d, lo = 0x9aa1a8, PB = FL + PLAT, CB = PB + CDROP;   // 隔板立在駕駛平台上（2026-12-01 使用者：地板降低後隔板沒跟著，變矮）；CB：第一視角駕駛艙座標裡的同一個高度
    E.push([0.76, 0.72, 0.05, 0.82, PB + 0.37, zp, lo, 0.012], [0.76, 0.05, 0.06, 0.82, PB + 1.4, zp, rim, 0.02], [0.05, 1.45, 0.06, 0.45, PB + 0.72, zp, rim, 0.02], [0.05, 1.45, 0.06, 1.2, PB + 0.72, zp, rim, 0.02]);
    { const pg = new THREE.Mesh(new THREE.PlaneGeometry(0.72, 0.66), winMat); pg.position.set(0.82, PB + 1.06, zp); pg.renderOrder = 2; ext.add(pg); }
    C.push([0.76, 0.72, 0.05, 0.82, CB + 0.37, zp, lo, 0.012], [0.76, 0.05, 0.06, 0.82, CB + 1.4, zp, rim, 0.02], [0.05, 1.45, 0.06, 0.45, CB + 0.72, zp, rim, 0.02], [0.05, 1.45, 0.06, 1.2, CB + 0.72, zp, rim, 0.02]);
  }
  // ── 市區公車（低地板）座位配置——照使用者給的車內照片與說明（2025-11-30）：由前往後是：①前面左側輪拱上是放行李區（一塊平台，沒有座位，輪子在裡面）；②面對左右的博愛座（紅色、橫向靠牆）；③中門與輪椅區（黃色）；④後方要走階梯上去（後輪拱在階梯與地板裡面，看不到輪子）：後方座位前排是博愛座（紅），再來才是一般座椅（藍），最後一排橫跨車寬的長椅。每個座位登記占地（FP），畫完用 checkLayout() 比對有沒有重疊
  const FP = [];
  const fp = (k, x0, x1, z0, z1, extra = {}) => FP.push({ k, x0, x1, z0, z1, ...extra });
  if (!spec.oneDoor) {
    const SC = spec.citySeat ?? 0x2f55a0, RED = 0xcf3b2f, SW = 0.46, GREY = 0xd9dde0, YEL = 0xe8c11b, PAN = 0xeef0f2, STEEL = 0x9aa1a8, STEP = 0x3f4a5c;
    const rear = WHEELS[0], front = WHEELS[1];
    // 後方座位區：每一行各上一層（使用者：後方博愛座跟前面同一層，後面那排上一層階梯，再後面那排再上一層）。行與階層：A 紅色博愛座 0、B +0.4、C +0.65、D +0.9、車尾長椅 +1.1（後輪拱頂約 +0.37，B 行在輪拱上面）
    const TIERS = [{ z: 1.3, L: 0, c: RED }, { z: 0.35, L: 0.5, c: SC }, { z: -0.6, L: 0.7, c: SC }, { z: -1.55, L: 0.9, c: SC }];   /* 2026-12-01 地板降 0.2，後段各層加 0.2（離地高度不變，B 行仍蓋過後輪拱） */   // 階梯總共 4 階：A→B 兩階（要蓋過後輪拱）、B→C 一階、C→D 一階（使用者：階梯沒那麼多）；車尾長椅跟 D 行同一層
    const BENCH = { z: zr + 0.5, L: 0.9 };
    // 障礙物與禁區
    for (const [wz, R, backX] of WHEELS) for (const sx of [1, -1]) {
      const ax0 = wz > 1 ? 0.73 : 0.58; fp('arch', sx > 0 ? ax0 : -1.25, sx > 0 ? 1.25 : -ax0, wz - R, wz + R);
      // 車內灰板退進輪拱背板 12 mm，避免同一平面重疊，從輪洞露出亮灰色。
      const hh2 = AY + R - FL, wall = wz > 1 ? 0.3 : 0.11;
      E.push([wall, hh2, 2 * (R + 0.15), sx * (backX - 0.012 - wall / 2), FL + hh2 / 2, wz, wz > 1 ? GREY : 0x5d646e, 0.03]);
      // 前輪行李區靠走道是實心牆，前後輪的灰板都蓋到地板開口外 0.15 m。
    }
    fp('driver', 0.5, 1.1, zf - 1.8, zf - 1.15); fp('part', 0.45, 1.2, zf - 1.845, zf - 1.795); fp('dash', -0.45, 1.15, zf - 0.6, zf - 0.1);
    for (const dz of doorZs) fp('door', -1.25, -0.5, dz - 0.65, dz + 0.65);
    fp('wheelchair', 0.1, 1.15, L(2.6) - 0.7, L(2.6) + 0.7);   // 中門對面的輪椅區（黃色地板），不放座位
    fp('stairs', -0.27, 0.27, BENCH.z + 0.7, 0.85);
    fp('aisle', -0.27, 0.27, zr + 0.8, zf - 2.0, { walk: true });
    // ① 前輪拱：左右兩邊都是放行李區（灰色平台、黃色邊條，沒有座位，輪子在裡面）
    { const yt = AY + front[1];
      for (const sx of [1, -1]) {
        E.push([0.66, 0.04, 2 * (front[1] + 0.15), sx * 0.87, yt + 0.02, front[0], GREY, 0.02], [0.03, 0.03, 2 * front[1], sx * 0.55, yt + 0.045, front[0], YEL, 0.012]);
        for (const e of [-1, 1]) E.push([0.66, yt - FL, 0.03, sx * 0.87, FL + (yt - FL) / 2, front[0] + e * (front[1] + 0.15), 0xb8bdc2, 0.012]);   // 行李平台前後兩端封起來（輪洞在裡面，從車廂裡看不到輪子；使用者）
        fp('luggage', sx > 0 ? 0.54 : -1.2, sx > 0 ? 1.2 : -0.54, front[0] - front[1] - 0.15, front[0] + front[1] + 0.15, { raised: true });
        // 行李區四周有不鏽鋼桿圍著（使用者給的車內照片）：走道那一側一根橫桿、前後兩端各一根橫桿，四個角落立柱
        const zl = front[0] - front[1] - 0.15, zh = front[0] + front[1] + 0.15, rx = sx * 0.57, RH = 0.2;   // 桿子高度 0.2 公尺（使用者指定）
        E.push([0.035, 0.035, zh - zl, rx, yt + RH, front[0], STEEL, 0.017]);
        for (const zz of [zl + 0.02, zh - 0.02]) E.push([0.62, 0.035, 0.035, sx * 0.87, yt + RH, zz, STEEL, 0.017], [0.035, RH, 0.035, rx, yt + RH / 2, zz, STEEL, 0.017]);
        // 行李區是放行李的平台，人不站上去（頭會頂到車頂；使用者）：那 4 個站位改站在行李區旁邊的走道地板上（前段走道多排幾排，見下面）
      }
    }
    // ② 橫向博愛座朝走道，右側中門前有三座。後方博愛座的前緣左右各設一塊隔板。
    for (const sx of [1, -1]) {
      for (const z of sx < 0 ? [4.95, 4.40, 3.85] : [4.55, 3.95]) {
        E.push([SW, 0.1, 0.5, sx * 0.97, FL + 0.05, z, RED, 0.04], [0.08, 0.42, 0.5, sx * 1.12, FL + 0.3, z, RED, 0.04]);
        fp('side', sx > 0 ? 0.74 : -1.2, sx > 0 ? 1.2 : -0.74, z - 0.25, z + 0.25);
        seatPos.push([sx * 0.93, z, FL, -sx]);   // 前面的博愛座也可以坐，朝走道
      }
      const panelWidth = 0.46 + SW, panelZ = TIERS[0].z + 0.29;
      const panelX = sx * 0.73;
      E.push([panelWidth, 0.48, 0.035, panelX, FL + 0.265, panelZ, PAN, 0.014],
        [panelWidth, 0.035, 0.045, panelX, FL + 0.52, panelZ, STEEL, 0.016]);
      fp('part', panelX - panelWidth / 2, panelX + panelWidth / 2, panelZ - 0.0225, panelZ + 0.0225);
    }
    E.push([0.9, 0.012, 1.3, 0.62, FL + 0.007, L(2.6), YEL, 0.004]);   // 輪椅區黃色地板
    // ③ 後方階層：每一行一層（薄地板蓋在後輪拱上面，底下是空的不擋輪洞）；每一層交界就是一階：兩側白色前面板、走道中間深藍灰色立面（寬 0.54），前緣黃色
    const levels = [...TIERS.map((t) => ({ z: t.z, L: t.L })), BENCH];
    for (let i = 0; i < levels.length; i++) {
      const cur = levels[i], zHi = i === 0 ? cur.z + 0.5 : (levels[i - 1].z + cur.z) / 2, zLo = i === levels.length - 1 ? zr + 0.1 : (cur.z + levels[i + 1].z) / 2;
      if (i > 0) {   // 薄地板：這一層的範圍
        E.push([2.4, 0.04, zHi - zLo, 0, FL + cur.L - 0.02, (zHi + zLo) / 2, 0xd9d6cc, 0.01]);
      }
      if (i > 0 && cur.L - levels[i - 1].L > 0.05) {   // 與前一層的交界（同一層就沒有）：兩側白色前面板＋走道中間的立面
        // 每一層的抬高本身就是一階（2026-12-03 使用者：每層只有一階，原本 0.5 的高差拆成兩階；不用另外做階梯），走道那段立面用階梯色、層的前緣一條黃色防滑條
        for (const sx of [1, -1]) {
          const top = FL + cur.L - 0.006;
          const overWheel = Math.abs(zHi - rear[0]) < rear[1] + 0.02;
          const base = overWheel ? Math.min(top, AY + rear[1] + 0.01) : FL;
          if (top > base) E.push([0.92, top - base, 0.03, sx * 0.733, (top + base) / 2, zHi, PAN, 0.012]);
          if (overWheel && base > FL) {
            const inner = 0.273, limit = rear[2] - 0.005;
            E.push([limit - inner, base - FL, 0.03, sx * (inner + limit) / 2, (FL + base) / 2, zHi, PAN, 0.012]);
          }
        }   /* 上緣比這一層地板低一點、內緣離階梯 3 毫米，避免面板重疊閃爍。輪拱內側延伸到地板，車內才看不到輪子。 */
        E.push([0.54, cur.L - 0.006, 0.03, 0, FL + (cur.L - 0.006) / 2, zHi, STEP, 0.01], [0.54, 0.015, TREAD_W, 0, FL + cur.L + 0.009, zHi - TREAD_W / 2, YEL]);
      }
    }
    for (const t of TIERS) for (const x of [0.96, 0.5, -0.5, -0.96]) {
      const y0 = FL + t.L;
      E.push([SW, 0.1, 0.5, x, y0 + 0.05, t.z, t.c, 0.03], [SW, 0.48, 0.1, x, y0 + 0.34, t.z - 0.28, t.c, 0.04]);
      fp('seat', x - SW / 2, x + SW / 2, t.z - 0.33, t.z + 0.25, { raised: t.L > 0, c: t.c });
      seatPos.push([x, t.z, y0]);
    }
    E.push([2.2, 0.1, 0.5, 0, FL + BENCH.L + 0.05, BENCH.z, SC, 0.04], [2.2, 0.5, 0.1, 0, FL + BENCH.L + 0.32, zr + 0.2, SC, 0.05]);
    fp('bench', -1.15, 1.15, zr + 0.15, zr + 0.75, { raised: true });
    for (const x of [-0.825, -0.275, 0.275, 0.825]) seatPos.push([x, BENCH.z, FL + BENCH.L]);   // 車尾長椅坐 4 人
    // 站立乘客的扶手：留一些就好（使用者：太多了）——天花板兩條扶手桿、只在中段掛幾個吊環、門口立柱、博愛座擋板與階梯口各一根立柱
    const rail = 0x9aa1a8, ry2 = 3.08, H = 3.1, RT = FL + 1.93 /* 2026-12-02 使用者：手沒勾到吊環。舉起的手在 FL + 1.86，吊環約高 0.12，掛點 FL + 2.03 時環的下緣還在手上面；改成環的中間大約在手的位置 */;   /* 扶手桿貼著天花板（車頂下緣 3.1）、立柱頂到天花板；2026-12-01 地板降低後原本照地板算的高度離開天花板（使用者）。RT：吊環掛點，照地板算（手搆得到） */
    E.push([0.04, 0.04, 4.0, 0.52, ry2, 4.6, rail, 0.02], [0.04, 0.04, 4.0, -0.52, ry2, 4.6, rail, 0.02]);   // 天花板扶手桿只在前段走道（z 2.6～6.6）、在站著的人外側那隻手的正上方（x ±0.52），不要放在座位上方（使用者）
    for (const dz of doorZs) E.push([0.045, H - FL, 0.045, -0.55, (FL + H) / 2, dz - 0.7, rail, 0.02], [0.045, H - FL, 0.045, -0.55, (FL + H) / 2, dz + 0.7, rail, 0.02]);
    for (const dz of doorZs) E.push([0.7, 0.012, 1.3, -0.82, FL + 0.007, dz, YEL, 0.004]);
    // 門口黃色區塊上的防滑條（2026-12-09 使用者）：橫過上下車的方向（沿車身長向），5 條深灰色、寬 3 公分、凸起 4 公釐
    for (const dz of doorZs) for (let k = 0; k < 5; k++) E.push([0.03, 0.004, 1.2, -1.1 + k * 0.14, FL + 0.015, dz, 0x3a3b3d]);
    for (const sx of [1, -1]) E.push([0.04, H - FL, 0.04, sx * 0.3, FL + (H - FL) / 2, 3.62, STEEL, 0.02], [0.04, H - FL, 0.04, sx * 0.3, FL + (H - FL) / 2, 0.85, STEEL, 0.02]);
    // 站位：座位（24 個）坐滿了才有人站——前段走道兩排、行李區（上面）、輪椅區、車門旁、後段走道。站在走道的人舉手抓吊環
    // 前段走道兩排（每排 7 人，x ±0.26，排得比較密：行李區旁邊的 4 個站位也在這裡，離車頭近的先）：外側的手舉起來抓吊環（吊環在外側肩膀正上方 x ±0.52）
    for (const z of [6.5, 6.0, 5.5, 5.0, 4.5, 4.0, 3.1]) for (const x of [0.26, -0.26]) standPos.push([x, z, FL, 0, x > 0 ? { a: [0.52, FL + 1.86, z] } : { b: [-0.52, FL + 1.86, z] }]);
    // 輪椅區（黃色地板）：中門正對面不放立柱（2026-12-03 使用者：那邊不會有柱子，原本 x 0.28、0.76 兩根），改成靠牆一條橫扶手（真實低地板公車輪椅區是牆上的扶手），
    // 站在輪椅區的三個人用左手扶牆上的扶手；走道上兩個人用右手扶中門前後的門口立柱（x -0.55、z 中門 ±0.7）
    { const zc = L(2.6), wr = 1.1, wy = FL + 0.95;
      E.push([0.035, 0.035, 1.3, wr, wy, zc, STEEL, 0.017]);
      for (const e of [-0.6, 0.6]) E.push([0.12, 0.03, 0.03, wr + 0.06, wy, zc + e, STEEL, 0.012]);   // 扶手兩端固定到牆上
      for (const e of [-0.5, 0, 0.5]) standPos.push([0.72, zc + e, FL, 0, { a: [wr, wy, zc + e] }]);
      for (const e of [-0.7, 0.7]) standPos.push([-0.1, zc + e * 0.8, FL, 0, { b: [-0.55, FL + 1.2, zc + e] }]); }
    // 後段走道一個：扶博愛座擋板旁的立柱（x 0.3、z 0.85）
    standPos.push([0, 0.95, FL, 0, { a: [0.3, FL + 1.25, 0.88] }]);
    // 吊環：三角形環，三個角只倒小圓角（半徑約 1 公分，真的吊環不是圓滾滾的），尖端朝上、左右對稱。
    // 每個角用「切點加圓弧」倒圓角，邊用密一點的點接起來，再沿著它拉一根管子。topY 是環最高點，用來把環的尖端剛好接在吊桿下端
    const strapMat = lambert(0xc4405a);
    const strapGeo = (() => {
      const V = [[0, 0.07], [-0.06, -0.045], [0.06, -0.045]], rc = 0.011, pts = [];
      V.forEach((v, i) => {
        const p = V[(i + 2) % 3], n = V[(i + 1) % 3], u1 = [p[0] - v[0], p[1] - v[1]], u2 = [n[0] - v[0], n[1] - v[1]], l1 = Math.hypot(...u1), l2 = Math.hypot(...u2);
        u1[0] /= l1; u1[1] /= l1; u2[0] /= l2; u2[1] /= l2;
        const half = Math.acos(u1[0] * u2[0] + u1[1] * u2[1]) / 2, d = rc / Math.tan(half), bis = [u1[0] + u2[0], u1[1] + u2[1]], bl = Math.hypot(...bis), c = [v[0] + bis[0] / bl * rc / Math.sin(half), v[1] + bis[1] / bl * rc / Math.sin(half)];
        const t1 = [v[0] + u1[0] * d, v[1] + u1[1] * d], t2 = [v[0] + u2[0] * d, v[1] + u2[1] * d], a1 = Math.atan2(t1[1] - c[1], t1[0] - c[0]);
        let da = Math.atan2(t2[1] - c[1], t2[0] - c[0]) - a1; while (da > Math.PI) da -= 2 * Math.PI; while (da < -Math.PI) da += 2 * Math.PI;
        for (let k = 0; k <= 6; k++) pts.push([c[0] + Math.cos(a1 + da * k / 6) * rc, c[1] + Math.sin(a1 + da * k / 6) * rc]);   // 圓弧
        const nx = V[(i + 1) % 3], an = [nx[0] - v[0], nx[1] - v[1]], ln = Math.hypot(...an);
        for (let k = 1; k < 8; k++) pts.push([t2[0] + (an[0] / ln) * 0.0 + (nx[0] - t2[0]) * k / 16, t2[1] + (nx[1] - t2[1]) * k / 16]);   // 邊上補點，讓曲線不會在直邊上晃
      });
      const g = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts.map(([x, y]) => new THREE.Vector3(x, y, 0)), true, 'centripetal'), 40, 0.011, 8, true);
      g.userData.topY = Math.max(...pts.map((p) => p[1]));
      return g;
    })();
    for (const z of [6.5, 6.0, 5.5, 5.0, 4.5, 4.0, 3.1]) for (const sx of [1, -1]) {   // 吊環掛在站著的人外側那隻手的正上方（前段走道兩排），不在座位、博愛座上方
      const st = new THREE.Mesh(strapGeo, strapMat); st.position.set(sx * 0.52, RT - strapGeo.userData.topY + 0.014, z); st.rotation.set(0, Math.PI / 2, 0); ext.add(st);   // 環的最高點（再加管子半徑）頂進吊桿下端（吊帶下端在 RT），不留縫   // 環的尖端剛好接在吊桿下端（桿下端在 ry2 - 0.12，環的尖端比中心高約 0.07）
      E.push([0.012, ry2 - RT, 0.012, sx * 0.52, (ry2 + RT) / 2, z, 0xb0b4ba]);   // 吊帶從扶手桿垂到吊環
    }
  }
  const checkLayout = () => {   // 比對：座位彼此、座位與隔板／司機／儀表台／門口／階梯／輪椅區／走道／輪拱有沒有重疊
    const bad = [], SEATK = ['seat', 'side', 'bench'], seats = FP.filter((f) => SEATK.includes(f.k)), ov = (p, q) => p.x0 < q.x1 - 1e-6 && p.x1 > q.x0 + 1e-6 && p.z0 < q.z1 - 1e-6 && p.z1 > q.z0 + 1e-6;
    for (const s of seats) for (const o of FP) {
      if (o === s) continue;
      if (SEATK.includes(o.k) && FP.indexOf(o) < FP.indexOf(s)) continue;   // 座位對座位只比一次
      if (!ov(s, o)) continue;
      if ((o.k === 'arch' || o.k === 'luggage') && s.raised) continue;
      bad.push(s.k + '@' + s.x0.toFixed(2) + ',' + s.z0.toFixed(2) + ' × ' + o.k + '@' + o.x0.toFixed(2) + ',' + o.z0.toFixed(2));
    }
    return bad;
  };
  if (spec.stripes) {
    // 教練車的黑黃斜紋（用直條代替）：腰線上一排黑條，車頭兩側各一個黑色的 V 形標誌
    for (let z = L(-2.2); z < L(8); z += 0.42) for (const sx of [1, -1]) { if (sx < 0 && doorZs.some((dz) => Math.abs(z - dz) < 0.85)) continue; if (WHEELS.some(([wz, R]) => Math.abs(z - wz) < R * 0.92)) continue;   /* 輪洞那一段不貼黑條（不然黑條浮在洞上面） */ E.push([0.03, 0.46, 0.2, sx * 1.27, 1.22, z, 0x17181a]); }   // 門口那一段（右側）不畫黑條
    for (const sx of [1]) for (const d of [-0.5, -0.25, 0, 0.25, 0.5]) E.push([0.03, 0.55 - Math.abs(d) * 0.5, 0.16, sx * 1.27, 1.75 - Math.abs(d) * 0.5, L(7.1) + d * 1.4, 0x17181a]);
  }
  // 側窗的窗柱
  for (const z of [-2.2, -0.7, 0.8, 3.9, 5.4, 6.9]) { const wy = spec.oneDoor ? 2.55 : 2.09, wh = spec.oneDoor ? 1.05 : 1.18;   /* 市區公車窗柱只到上面黑條下緣 2.68（同一個面會閃） */ E.push([0.03, wh, 0.12, 1.245, wy, L(z), spec.paint]); if (!doorZs.some((dz) => Math.abs(L(z) - dz) < 1.0)) E.push([0.03, wh, 0.12, -1.245, wy, L(z), spec.paint]); }   /* 2026-12-02 窗柱外緣 1.28 → 1.26，跟車身、上面黑條同一個面（不然柱子凸出黑條） */   // 門口那一段（右側）不立窗柱，開門時才不會有一根柱子擋在那（使用者）
  // 車頭：擋風玻璃、頭燈之間的飾板、保險桿、車牌
  E.push([1.3, 0.22, 0.05, 0, 0.9, zf + 0.01, DARK], [2.3, 0.28, 0.14, 0, 0.6, zf, 0x2b3038, 0.07], [0.55, 0.17, 0.03, 0, 0.62, zf + 0.08, PLATE]);
  // 車尾：後窗、引擎散熱格柵、保險桿、車牌
  E.push([1.3, 0.4, 0.06, 0, 1.75, zr, DARK], [2.3, 0.28, 0.14, 0, 0.6, zr, 0x2b3038, 0.07], [0.55, 0.17, 0.03, 0, 0.62, zr - 0.08, PLATE]);
  // 車頂：冷氣機與逃生口
  E.push([1.8, 0.14, 3.2, 0, 3.42, L(1.4), 0xe8ecef, 0.06, 'y-'], [0.8, 0.06, 0.8, 0, 3.38, L(5.6), 0xdfe5e8]);
  // 後照鏡位置照使用者給的教練車照片（images/driving-school/bus/1）：
  const mirrors = {}, mirrorViews = {};   // 鏡面（面向車尾）：玩家那台由 view.js 換成即時畫面，別台用靜態反射
  // 鏡組往前突出（使用者）：撐桿是一條圓滑的曲線（不是直角），從車頭前角往外再往前彎過去，鏡子吊在末端；
  // 左右不對稱（左邊駕駛側的撐桿比較高、伸得比較遠），HUD 後照鏡直接使用車外鏡面的位置與觀看方向
  const mirGrp = new THREE.Group(), MIR = []; ext.add(mirGrp);   // 後照鏡整組（支架、鏡殼、鏡面）：第一視角不畫（HUD 已經有後照鏡），車外視角與別人看才畫
  const armMat = lambert(0x14171c), profile = busShape(zr, zf);
  const mid = (zr + zf) / 2, buildCollision = profile.length === profile.base;
  // 用鏡殼實際網格切水平帶，保留鏡面角度及高度差。
  const addMirrorCollision = (mesh, group) => {
    if (!buildCollision) return;
    mesh.updateMatrix(); group.updateMatrix();
    const matrix = new THREE.Matrix4().multiplyMatrices(group.matrix, mesh.matrix);
    const axis = new THREE.Vector3(1, 0, 0).applyQuaternion(group.quaternion);
    const angle = Math.atan2(-axis.z, axis.x), s = Math.sin(angle), c = Math.cos(angle);
    const geo = mesh.geometry, pos = geo.attributes.position;
    const points = Array.from({ length: pos.count }, (_, i) => new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(matrix));
    const bottom = Math.min(...points.map((p) => p.y)), top = Math.max(...points.map((p) => p.y));
    const count = geo.index?.count ?? points.length;
    const point = (i) => points[geo.index ? geo.index.getX(i) : i];
    const slices = Math.ceil((top - bottom) / 0.07);
    for (let i = 0; i < slices; i++) {
      const y0 = bottom + i * (top - bottom) / slices, y1 = bottom + (i + 1) * (top - bottom) / slices;
      let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
      const add = (x, z) => {
        const u = x * c - (z - mid) * s, v = x * s + (z - mid) * c;
        x0 = Math.min(x0, u); x1 = Math.max(x1, u);
        z0 = Math.min(z0, v); z1 = Math.max(z1, v);
      };
      for (let j = 0; j < count; j += 3) for (let k = 0; k < 3; k++) {
        const a = point(j + k), b = point(j + (k + 1) % 3);
        if (a.y >= y0 && a.y <= y1) add(a.x, a.z);
        for (const y of [y0, y1]) if ((a.y < y && b.y > y) || (b.y < y && a.y > y)) {
          const f = (y - a.y) / (b.y - a.y);
          add(a.x + (b.x - a.x) * f, a.z + (b.z - a.z) * f);
        }
      }
      const u = (x0 + x1) / 2, v = (z0 + z1) / 2;
      if (Number.isFinite(u)) profile.push(collisionRect((x1 - x0) / 2, Math.max(0.002, (z1 - z0) / 2), 0, y0, y1,
        u * c + v * s, -u * s + v * c, angle));
    }
  };
  // 扁的支架：斷面是跟鏡殼頂面一樣的跑道形（寬 w、厚 d、兩端半圓），寬的方向盡量對齊 wide（鏡殼左右方向），沿曲線掃出來
  // wOf(t)：沿曲線（0～1）的寬度，寬度等於厚度時就是圓管
  const flatTube = (curve, wOf, d, wide, n = 48) => {
    const R = d / 2, M = 6, P = 2 * (M + 1), pos = [], idx = [];
    for (let i = 0; i <= n; i++) {
      const H = Math.max(0, wOf(i / n) / 2 - R), prof = [];
      for (let k = 0; k <= M; k++) { const a = -Math.PI / 2 + Math.PI * k / M; prof.push([H + R * Math.cos(a), R * Math.sin(a)]); }
      for (let k = 0; k <= M; k++) { const a = Math.PI / 2 + Math.PI * k / M; prof.push([-H + R * Math.cos(a), R * Math.sin(a)]); }
      const p = curve.getPointAt(i / n), tg = curve.getTangentAt(i / n).normalize();
      const u = wide.clone().addScaledVector(tg, -wide.dot(tg)).normalize(), v = new THREE.Vector3().crossVectors(tg, u);
      for (const [a, b] of prof) pos.push(p.x + u.x * a + v.x * b, p.y + u.y * a + v.y * b, p.z + u.z * a + v.z * b);
    }
    for (let i = 0; i < n; i++) for (let k = 0; k < P; k++) { const a = i * P + k, b = i * P + (k + 1) % P; idx.push(a, b, a + P, b, b + P, a + P); }
    const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); geo.setIndex(idx); geo.computeVertexNormals();
    return geo;
  };
  const arm = (pts, rad = 0.045, flat = null) => {
    const curve = pts instanceof THREE.Curve ? pts : new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(...p)), false, 'centripetal');
    mirGrp.add(new THREE.Mesh(flat ? flatTube(curve, flat.wOf, flat.d, flat.wide) : new THREE.TubeGeometry(curve, 18, rad, 8, false), armMat));
    if (!buildCollision) return;
    const samples = curve.getPoints(6);
    for (let i = 1; i < samples.length; i++) {
      const a = samples[i - 1], b = samples[i];
      profile.push(capsule(a.x, a.z - mid, b.x, b.z - mid, rad, Math.min(a.y, b.y) - rad, Math.max(a.y, b.y) + rad));
    }
  };
  // 支架根部固定在 A 柱（車角 1/4 圓柱面，軸 x ±(1.26 − RC)、z zf − RC）45 度那一點：底座是貼著柱面的圓盤（只做朝外那面，從車內看不到），
  // 支架從底座沿柱面法線伸出再照原本的彎法走（2026-12-09 使用者：原本起點在柱面裡 3 cm、管口沒封，從擋風玻璃看進去有一截黑的；車外沒貼齊 A 柱）
  // ang：在 A 柱圓弧上的角度（0 是側面、90 度是正面），預設 45 度
  const ROOT = (sx, y, out, ang = Math.PI / 4) => { const c = Math.cos(ang), sn = Math.sin(ang), bx = sx * (1.26 - RC + RC * c), bz = zf - RC + RC * sn; return [bx + sx * c * out, y, bz + sn * out]; };
  const LX = 1.46, LZ = zf + 0.02, LY = 2.38, L_ANG = 1.22;   /* 2026-12-09 使用者：左支架在 A 柱上再前面一點（根部 45 → 70 度，鏡子跟著往前 0.1），鏡面角度由 mirrorUnit 重新對準原本的視野 */   /* 2026-12-09 使用者：左鏡幾乎沒有伸出去（跟右邊不一樣），貼在駕駛側窗前緣外面 */   // 左邊（駕駛側）鏡子：在車頭左前角、駕駛旁邊那扇窗的前緣外面（使用者圈在照片上的位置），駕駛可以把手伸出窗戶直接調整，往外突出約 0.4 公尺（鏡子外緣離車身約 0.45 公尺；原本 0.75，使用者說橫向太多）
   // 支架末端斜斜插進鏡殼上半部（原本只貼在鏡殼頂面，某些角度看起來浮著）   // 支架從左前 A 柱（x 1.2、z 車頭 -0.04）伸出去，不穿過側窗（使用者：不能從窗戶出去）
  // 鏡子（鏡殼＋鏡面）轉到真的會照出 HUD 後照鏡那個畫面的角度：鏡面法線 = 「往駕駛眼睛」與「往鏡中看到的方向」的角平分線（2026-12-03 使用者：外面的後照鏡要轉成跟視野一樣的角度）
  const EYE = new THREE.Vector3(0.8, 2.3 - CDROP, zf - 1.35);   // 駕駛眼睛（view.js 第一視角）
  // was：鏡子搬家前的中心。鏡中畫面瞄準搬家前同一個點（24 公尺外），視野維持跟原本差不多（2026-12-09 使用者：鏡子改掛到車頭上角，角度調成跟現在視野差不多）
  const mirrorUnit = (k, x, y, z, was) => {
    const { direction, fov } = SIDE_MIRROR_VIEW[k], center = new THREE.Vector3(x, y, z);
    const see0 = new THREE.Vector3(...direction).normalize(), old = new THREE.Vector3(...was);
    const oldPos = old.clone().addScaledVector(EYE.clone().sub(old).normalize().add(see0).normalize(), 0.042);
    const see = oldPos.addScaledVector(see0, 24).sub(center).normalize();
    const n = EYE.clone().sub(center).normalize().add(see).normalize();
    const g = new THREE.Group(); g.position.copy(center); g.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, -1), n); mirGrp.add(g);
    const pos = center.clone().addScaledVector(n, 0.042);
    mirrorViews[k] = { pos, look: pos.clone().addScaledVector(see, 24), fov };
    const shell = new THREE.Mesh(boxGeo([[0.28, 0.46, 0.08, 0, 0, 0, DARK, 0.04, 'y+']]), vcMat);
    g.add(shell);
    addMirrorCollision(shell, g);
    const mg = new THREE.Mesh(mirrorGeo(0.26, 0.42, 0.035), mirrorStatic); mg.position.set(0, 0, -0.042); mg.rotation.y = Math.PI; mg.scale.x = -1; g.add(mg); mirrors[k] = mg;
    return g;
  };
  // 牛角鏡：支架根部在車頭上角（路線牌旁邊、A 柱頂端，ARM_Y），往外往前伸出再往下彎，鏡子吊在車頭角前方；末端從鏡殼頂面插進去（2026-12-09 使用者圈的位置，兩種公車都是）
  const ARM_Y = SIGN_YF;
  // 支架只有兩段：從 A 柱水平伸出去到鏡殼正上方，用圓弧（半徑 RAD）轉下來，垂直插進鏡殼頂面中央（2026-12-09 使用者：不要 S 形彎，只有伸出去跟往下；形狀照 307 照片）
  // 根部從車角裡面 6 公分開始，直接穿出 A 柱圓弧面（原本貼一片平的圓形底座，斜看時跟圓弧面之間有縫；這一段在路線牌後面，車內看不到）
  const hornArm = (sx, g, RAD, ang) => {
    const top = new THREE.Vector3(0, 0.23, 0).applyQuaternion(g.quaternion).add(g.position), a = new THREE.Vector3(...ROOT(sx, ARM_Y, -0.06, ang)), c = new THREE.Vector3(top.x, ARM_Y, top.z);
    const p1 = c.clone().addScaledVector(c.clone().sub(a).normalize(), -RAD), p2 = c.clone().add(new THREE.Vector3(0, -RAD, 0)), end = top.clone().add(new THREE.Vector3(0, -0.07, 0));
    const path = new THREE.CurvePath();
    if (RAD) { path.add(new THREE.LineCurve3(a, p1)); path.add(new THREE.QuadraticBezierCurve3(p1, c, p2)); path.add(new THREE.LineCurve3(p2, end)); }
    else { p2.copy(top); path.add(new THREE.CubicBezierCurve3(a, a.clone().lerp(c, 0.6), new THREE.Vector3(top.x, top.y + (ARM_Y - top.y) * 0.6, top.z), top)); path.add(new THREE.LineCurve3(top, end)); }   // RAD 給 0：從根部一路圓順彎到鏡殼頂（像四分之一橢圓，沒有直線段）
    // 寬度：從底座出來是 8 公分圓管，經過轉角漸漸放寬，轉下來之後是 0.24（2026-12-09 使用者：整支 24 寬時根部比 A 柱圓角還寬，從車頭前面凸出去、沒貼齊）
    const len = path.getLength(), t0 = 0.12 / len, t1 = (len - p2.distanceTo(end)) / len, sm = (x) => x * x * (3 - 2 * x);
    arm(path, 0.12, { wOf: (t) => 0.08 + 0.16 * sm(Math.max(0, Math.min(1, (t - t0) / (t1 - t0)))), d: 0.08, wide: new THREE.Vector3(1, 0, 0).applyQuaternion(g.quaternion) });
    // 底座：照實車（307 照片）是另一個零件，包在 A 柱圓角上的一段弧形厚片（高 0.16、厚約 5 公分，弧長為根部角度 ±20 度，不超出圓角），支架從它中間伸出
    const a0 = Math.max(0, (ang ?? Math.PI / 4) - 0.35), a1 = Math.min(Math.PI / 2, (ang ?? Math.PI / 4) + 0.35), cx = sx * (1.26 - RC), cz = zf - RC, BH = 0.16, sh = new THREE.Shape();
    const arc = (r, from, to) => { for (let k = 0; k <= 8; k++) { const t = from + (to - from) * k / 8; sh[k || r === RC + 0.035 ? 'lineTo' : 'moveTo'](cx + sx * r * Math.cos(t), cz + r * Math.sin(t)); } };
    arc(RC - 0.02, a0, a1); arc(RC + 0.035, a1, a0);
    const bg = new THREE.ExtrudeGeometry(sh, { depth: BH, bevelEnabled: false, curveSegments: 1 }); bg.rotateX(Math.PI / 2); bg.translate(0, ARM_Y + BH / 2, 0);
    mirGrp.add(new THREE.Mesh(bg, armMat)); };   // 扁的支架：寬 0.24（略窄於鏡殼頂邊 0.28）、厚 0.08（跟鏡殼一樣），末端在鏡殼頂面正中央（2026-12-09 使用者：約 24 寬、置中、不要完全圓柱，前後才不會多出來）；碰撞仍用半徑 0.12 的膠囊（偏大）
  const gL = mirrorUnit('L', LX, LY, LZ, [1.58, 2.08, zf + 0.03]);
  hornArm(1, gL, 0.2, L_ANG);
  const RX = -1.5, RZ = zf + 0.38, RY = 2.38, RDY = RY - 2.15, RDZ = RZ - (zf + 0.4);   // RDY／RDZ：右鏡相對搬家前（2.15、zf + 0.4）移了多少，下面的圓鏡跟著移（RX 用相對位置，本來就跟著）   // 右邊（車門側）：長方形主鏡加下面的圓鏡

  // 圓鏡在右後照鏡的內側下方（車身這一側）：支架從右鏡鏡殼的下緣內側延伸出去（使用者圈的位置），接在圓鏡框上緣；框與鏡面一起轉向車身
  const CX = RX + 0.12, CY = 1.8 + RDY, CZ = RZ - 0.06, CROT = new THREE.Euler(-0.45, -1.14, 0, 'YXZ');   // 圓鏡裝在右鏡鏡殼下緣內側旁邊（使用者框的位置，比之前高）
  const CEDGE = (() => { let best = null; for (let i = 0; i < 24; i++) { const a2 = i / 24 * Math.PI * 2, p = new THREE.Vector3(Math.cos(a2) * 0.17, Math.sin(a2) * 0.17, 0).applyEuler(CROT).add(new THREE.Vector3(CX, CY, CZ)); if (!best || p.x < best.x) best = p; } return best; })();   // 圓鏡框上離鏡殼最近的點（轉過之後），支架末端插在這裡
  const gR = mirrorUnit('R', RX, RY, RZ, [-1.58, 2.15, zf + 0.4]);
  { /* 圓鏡短支架從右鏡鏡殼底面靠車身那一側（鏡殼座標 x ±0.08、y −0.2）伸到圓鏡框；起點用鏡殼實際轉過的座標（2026-12-09 使用者：鏡子搬位置後這段沒接起來，原本起點寫死在搬家前的位置） */
    const at = (x) => new THREE.Vector3(x, -0.2, 0).applyQuaternion(gR.quaternion).add(gR.position), s0 = [at(0.08), at(-0.08)].sort((p, q) => Math.abs(p.x) - Math.abs(q.x))[0];
    arm([s0.toArray(), [(s0.x + CEDGE.x) / 2, (s0.y + CEDGE.y) / 2, (s0.z + CEDGE.z) / 2], [CEDGE.x, CEDGE.y + 0.01, CEDGE.z]], 0.024);
    MIR.push([0.05, 0.05, 0.05, s0.x, s0.y + 0.01, s0.z, DARK, 0.02]); }
  hornArm(-1, gR, 0);   // 一整段圓順的弧（2026-12-09 使用者畫的線：從 A 柱往外一路彎下來，不是先直再急轉）
  { const rg = new THREE.Group(); rg.position.set(CX, CY, CZ); rg.rotation.copy(CROT); mirGrp.add(rg);   // 整組（框＋鏡面）一起轉，鏡面法線朝向 HUD 圓鏡拍攝的方向（往車身、往下、略朝車尾）
    const rim = new THREE.Mesh(new THREE.CircleGeometry(0.17, 28), basic(0x14171c, { side: THREE.DoubleSide })); rim.position.set(0, 0, 0.002); rg.add(rim);
    addMirrorCollision(rim, rg);
    const rm = new THREE.Mesh(mirrorGeo(0.28, 0.28, 0.03, true), basic(0xffffff, { map: mirrorStatic.map, side: THREE.DoubleSide })); rm.position.set(0, 0, -0.01); rm.rotation.y = Math.PI; rm.scale.x = -1; rg.add(rm); mirrors.C = rm; }   // 圓鏡鏡面；玩家那台由 view.js 換成即時畫面
  mirGrp.add(new THREE.Mesh(boxGeo(MIR), vcMat));
  const cv = document.createElement('canvas');
  cv.width = 256; cv.height = 48;
  const g = cv.getContext('2d');
  g.fillStyle = '#111'; g.fillRect(0, 0, 256, 48);
  g.fillStyle = '#ffb300'; g.font = 'bold 34px "Microsoft JhengHei", "Noto Sans TC", sans-serif';
  const signTex = new THREE.CanvasTexture(cv); signTex.colorSpace = THREE.SRGBColorSpace;   // 沒設的話顏色會被當成線性、整片發白發灰（數字與文字的顏色看起來一樣就是這個）
  const drawSign = (txt) => {   // 點矩陣 LED 字（真的路線牌是 LED 點陣）：先用小畫布寫字，再一格一格畫成圓點，沒亮的點是很暗的底色；路線號碼（琥珀黃）和目的地（橘紅）顏色不同（使用者）
    const sm = drawSign.sm ||= document.createElement('canvas'); sm.width = 128; sm.height = 24;
    const q = sm.getContext('2d'); q.clearRect(0, 0, 128, 24); q.textAlign = 'left'; q.textBaseline = 'middle';
    const mt = txt.match(/^(\S+)\s+(.*)$/), num = mt ? mt[1] : '', rest = mt ? mt[2] : txt, fnt = (n) => 'bold ' + n + 'px "Microsoft JhengHei", "Noto Sans TC", sans-serif';
    q.font = fnt(22); const wN = num ? q.measureText(num).width : 0, gap = num ? 7 : 0;
    let f2 = 18; do { q.font = fnt(f2); f2--; } while (q.measureText(rest).width > 122 - wN - gap && f2 > 9);
    const wR = q.measureText(rest).width, x0 = Math.max(2, (128 - wN - gap - wR) / 2);
    q.fillStyle = '#f00'; if (num) { q.font = fnt(22); q.fillText(num, x0, 13); }   // 號碼畫紅色通道
    q.fillStyle = '#0f0'; q.font = fnt(f2 + 1); q.fillText(rest, x0 + wN + gap, 13);   // 目的地畫綠色通道
    const px = q.getImageData(0, 0, 128, 24).data;
    g.fillStyle = '#0b0a08'; g.fillRect(0, 0, 256, 48);
    for (let y = 0; y < 24; y++) for (let x = 0; x < 128; x++) { const i = (y * 128 + x) * 4, on = px[i + 3] > 90, isNum = px[i] > px[i + 1]; g.fillStyle = on ? (spec.stripe ? (isNum ? '#ff2a18' : '#ffa800') : '#ffb300') : '#1c0c06';   // 市區公車（307，照參考照片）：路線號碼是紅橘色、目的地是琥珀黃橘；教練車維持琥珀色
      g.beginPath(); g.arc(x * 2 + 1, y * 2 + 1, on ? 0.95 : 0.6, 0, 7); g.fill(); }
    signTex.needsUpdate = true;
  };
  drawSign(spec.sign);
  // 路線牌（前後黑色、有號碼與站名的那片）：四個角是圓弧（跟車頂邊一樣半徑 0.12，使用者：直角看起來怪），寬度跟原本一樣貼齊左右兩邊
  const signGeo = (() => { const w = FW + 0.03, h = 0.38, r = 0.004,   /* 兩端各多 1.5 公分壓在車角圓柱面上，不留縫 */   /* 兩端幾乎直角，跟車角圓柱面接平（圓角 2 公分在角上會留缺口） */   /* 寬 FW：到車角圓弧開始的地方，兩邊由車角那一段黑色的圓柱面接著繞過去（2026-12-01 使用者：原本 2.52 寬加黑色側板，車角改圓後側板凸出來、從正後方看是方的） */ x = w / 2, y = h / 2, sh = new THREE.Shape(); sh.moveTo(-x + r, -y); sh.lineTo(x - r, -y); sh.absarc(x - r, -y + r, r, -Math.PI / 2, 0); sh.lineTo(x, y - r); sh.absarc(x - r, y - r, r, 0, Math.PI / 2); sh.lineTo(-x + r, y); sh.absarc(-x + r, y - r, r, Math.PI / 2, Math.PI); sh.lineTo(-x, -y + r); sh.absarc(-x + r, -y + r, r, Math.PI, 1.5 * Math.PI);
    const g = new THREE.ShapeGeometry(sh, 8), p = g.attributes.position, uv = g.attributes.uv; for (let i = 0; i < p.count; i++) uv.setXY(i, (p.getX(i) + x) / w, (p.getY(i) + y) / h); return g; })();   // 貼圖座標照位置重算（ShapeGeometry 的預設座標是公尺數）
  const signMat = basic(0xffffff, { map: signTex, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 });   /* 路線牌兩端壓在車角圓柱面上 1.5 公分、只差約 4 毫米，遠看深度分不清會閃黑（2026-12-09 使用者）：深度往前偏，固定畫在車角前面 */
  const sign = new THREE.Mesh(signGeo, signMat);
  sign.position.set(0, SIGN_YF, zf + 0.004);   /* 貼在車頭面上（車角圓柱面的切點在 z = zf），擋風玻璃改到路線牌下緣為止，不再疊在路線牌前面 */   /* 2026-12-01 市區公車也貼平（原本凸出 4.5 公分，斜看時路線牌和圓弧車角中間露出白縫，使用者） */   /* 教練車：貼著車頭（原本凸出 4.5 公分、上緣伸到車頂圓角上，看起來分離） */   // 市區公車的路線牌在擋風玻璃上緣裡面（使用者：面板要再下面一點）
  ext.add(sign);
  const rsign = new THREE.Mesh(signGeo, signMat); rsign.position.set(0, SIGN_YR, zr - 0.004);   /* 2026-12-01 市區公車車尾原本凸出 7 公分，斜看時露出白縫（使用者：四個角的面板沒貼齊左右），改貼平 */   /* 市區公車：車尾路線牌也左右拉滿、頂到車頂（使用者：上面不要有白色區塊） */ rsign.rotation.y = Math.PI; ext.add(rsign);
  /* 路線牌兩端原本的黑色側板拿掉：車角圓柱面在路線牌那一段已經是黑色 */   // 車尾也有路線牌
  // 側窗與後窗也是透明的
  const WY = spec.oneDoor ? 2.55 : 2.29, WH = spec.oneDoor ? 1.05 : 1.58, E2 = [];   // 側窗的高度位置：低地板的窗從 1.5 開始往上
  // 市區公車：側窗最上面一條（2.68～3.08，跟車門上方的黑板子同高）是黑色板子，兩側都是；前門前面到車角那一小段整段是黑板子（2026-12-01 使用者圈的）
  const WT = spec.oneDoor ? WY + WH / 2 : 2.68, GH = WT - (WY - WH / 2), GY = (WT + WY - WH / 2) / 2, WTOP = WY + WH / 2;
  if (!spec.oneDoor) { E2.push(...topBand(0.03, 1.245, WT, WTOP, LEN - 2 * RC, zm, 0, false));   /* 2026-12-02 外緣 1.285 → 1.26，跟車角圓柱面、車門上方黑板子、下面車身同一個面（使用者：黑色區塊跟旁邊沒對齊） */ for (const [sa, sb] of dsegs) { const a0 = Math.max(sa, zrR), b0 = Math.min(sb, zfR); if (b0 - a0 < 0.1) continue; const front = sb >= zf - 1e-6 && sa > zf - 1.2; E2.push(...topBand(0.03, -1.245, WT, WTOP, b0 - a0, (a0 + b0) / 2, 0, false));   /* 右側（車門那側）分段的黑條也不補車身色條（2026-12-09 使用者：右前角還在閃白） */ if (front) E2.push([0.03, WT - (WY - WH / 2), b0 - a0, -1.245, (WT + WY - WH / 2) / 2, (a0 + b0) / 2, spec.paint]);   /* 前門前面那一小段：上緣黑條、下面是白色（使用者） */ } ext.add(new THREE.Mesh(boxGeo(E2), vcMat)); }
  { const sideGl = new THREE.PlaneGeometry(LEN - 2 * RC, GH);
    { const g2 = new THREE.Mesh(sideGl, winMat); g2.position.set(1.265, GY, zm); g2.rotation.y = Math.PI / 2; g2.renderOrder = 2; ext.add(g2); }   // 左側（駕駛側）整片
    for (const [sa, sb] of dsegs) { const a0 = Math.max(sa, zrR), b0 = Math.min(sb, zfR); if (b0 - a0 < 0.1 || (!spec.oneDoor && sb >= zf - 1e-6 && sa > zf - 1.2)) continue; const g2 = new THREE.Mesh(new THREE.PlaneGeometry(b0 - a0, GH), winMat); g2.position.set(-1.265, GY, (a0 + b0) / 2); g2.rotation.y = -Math.PI / 2; g2.renderOrder = 2; ext.add(g2); }   // 右側（車門側）門口那一段不放玻璃（使用者：車門打開後不該有玻璃感）；門本身有自己的小窗
    if (!spec.stripe) { const rt = SIGN_YR - SIGN_H / 2, rg = new THREE.Mesh(new THREE.PlaneGeometry(FW, rt - 2.245), winMat); rg.position.set(0, (rt + 2.245) / 2, zr - 0.01);   /* 2026-12-01 寬到車角、上緣到路線牌下緣（原本 2.3 寬、疊在路線牌前面，角上多一條亮邊，使用者） */ rg.rotation.y = Math.PI; rg.renderOrder = 2; ext.add(rg); } }
  { const gb = 1.55, gt = Math.min(3.05, SIGN_YF - SIGN_H / 2), gl = new THREE.Mesh(new THREE.PlaneGeometry(FW, gt - gb), winMat); gl.position.set(0, (gt + gb) / 2, zf + 0.02);   /* 2026-12-01 寬 FW（到車角圓弧）、上緣到路線牌下緣：原本 2.3 寬、疊在路線牌前面，角上多出一條亮邊（使用者：沒有完全貼齊） */   /* 擋風玻璃下緣 1.55（車頭面板上緣 1.5） */ gl.renderOrder = 2; ext.add(gl); }   // 透明的擋風玻璃
  // 全車頭燈、煞車燈、倒車燈、左右方向燈合併為單一網格與單一著色器（5 → 1 次繪製）
  const busLampMesh = (() => {
    const groups = [
      [0, [-1, 1].map((x) => [0.4, 0.2, 0.1, x * 0.75, 1.0, zf + 0.01, 0xffffff, 0.05])],
      [1, [-1, 1].map((x) => [0.22, 0.5, 0.1, x * 0.93, 1.3, zr + 0.01, 0xffffff, 0.05])],
      [2, [-1, 1].map((x) => [0.22, 0.2, 0.1, x * 0.93, 0.9, zr + 0.01, 0xffffff, 0.05])],
      [3, [[0.22, 0.16, 0.1, 0.93, 0.62, zf + 0.07, 0xffffff, 0.05], [0.22, 0.2, 0.1, 0.93, 1.75, zr, 0xffffff, 0.05], [0.06, 0.14, 0.3, 1.275, 1.3, L(6.2), 0xffffff, 0.03]]],
      [4, [[0.22, 0.16, 0.1, -0.93, 0.62, zf + 0.07, 0xffffff, 0.05], [0.22, 0.2, 0.1, -0.93, 1.75, zr, 0xffffff, 0.05], [0.06, 0.14, 0.3, -1.275, 1.3, L(6.2), 0xffffff, 0.03]]],
    ];
    const geos = groups.map(([slot, parts]) => ({ slot, g: boxGeo(parts) }));
    const total = geos.reduce((s, o) => s + o.g.attributes.position.count, 0);
    const pos = new Float32Array(total * 3), slotArr = new Float32Array(total);
    let vo = 0;
    for (const { slot, g } of geos) {
      const n = g.attributes.position.count;
      pos.set(g.attributes.position.array, vo * 3);
      slotArr.fill(slot, vo, vo + n);
      vo += n; g.dispose();
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('aLamp', new THREE.BufferAttribute(slotArr, 1));
    indexGeometry(geo).computeBoundingSphere();
    const mat = basic(0xffffff);
    mat.customProgramCacheKey = () => 'busLamps5';
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uLamp = { value: uLamp };
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute float aLamp;\nuniform vec3 uLamp[5];\nvarying vec3 vLampCol;\n')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvLampCol = uLamp[int(aLamp + 0.5)];\n');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vLampCol;\n')
        .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb *= vLampCol;\n');
    };
    const m = new THREE.Mesh(geo, mat);
    ext.add(m);
    return m;
  })();
  // 前門在前輪前方（前懸），中門在兩軸之間
  const doorMat = lambert(0x37546b);
  const doorRoot = new THREE.Group(); mesh.add(doorRoot);   // 車門放在這（不在 ext 裡）：第一視角往右轉頭也看得到車門，跟車外看到的一樣；跟 ext、cabin 一起側傾（bus.js）
  // 車門：兩片，各自在門口兩側的邊上轉軸，往車內摺進去（使用者：正常開門是往內收）。教練車只有前面那一扇門，市區公車有前門與中門
  for (const z of doorZs) for (const sgn of [1, -1]) {
    const pv = new THREE.Group(); pv.position.set(-1.24, 0, z - sgn * 0.65); pv.userData.sign = sgn;
    // 門葉：上下都是玻璃，只有中間一條橫桿（使用者：不是下面整片隔板），兩片門看起來是四格；外框是下緣、上緣、兩邊的直框（2026-12-09 上框 2.6～2.7 → 2.55～2.65：原本伸到門上板子（下緣 2.68）後面，開門時看起來門葉上面被吃掉，使用者）
    const yb = 0.56, yt = 2.68, ph = yt - yb;   /* 直框從下緣到上緣（原本只到上框中線，門縫上面 5 公分少一截直條，使用者） */   /* 2026-12-09 使用者：門葉上緣教練車 2.65 → 2.68（對齊車頭路線牌黑色下緣）、市區公車 2.65 → 2.68（拿掉門楣小黑條，門葉補上那段高度）；下緣教練車 0.7 → 0.56，跟市區公車（FL + 0.01）一樣離地 */   /* 門葉下緣：教練車到階梯（0.7）；市區公車（低地板）在地板上面一點，原本 0.7 比地板（0.75）低，開門往內摺會插進地板（使用者） */
    pv.add(new THREE.Mesh(boxGeo([[0.05, 0.14, 0.64, 0, yb + 0.07, sgn * 0.32, 0x37546b], [0.05, 0.08, 0.64, 0, 1.68, sgn * 0.32, 0x37546b], [0.05, 0.1, 0.64, 0, yt - 0.05, sgn * 0.32, 0x37546b], [0.05, ph, 0.04, 0, yb + ph / 2, sgn * 0.02, 0x37546b], [0.06, ph, 0.05, 0, yb + ph / 2, sgn * 0.62, 0x2b3038]]), vcMat));
    for (const [g0, g1] of [[yb + 0.14, 1.64], [1.72, yt - 0.1]]) { const gy = (g0 + g1) / 2, gh = g1 - g0; const dg = new THREE.Mesh(new THREE.PlaneGeometry(0.58, gh), winMat); dg.position.set(-0.01, gy, sgn * 0.32); dg.rotation.y = -Math.PI / 2; dg.renderOrder = 2; pv.add(dg); }
    mergeStatic(pv);
    doorRoot.add(pv); doorMeshes.push(pv);
  }
  // 關門狀態合併成單一靜態組（1 vcMat + 1 winMat），開門動畫時再切回各自轉動的門葉（省 6 次繪製）
  const doorClosed = new THREE.Group();
  for (const pv of doorMeshes) doorClosed.add(pv.clone(true));
  mergeStatic(doorClosed);
  doorRoot.add(doorClosed);
  for (const pv of doorMeshes) pv.visible = false;
  let doorsMerged = true;
  const setDoorT = (t) => {
    const closed = t === 0;
    if (closed !== doorsMerged) {
      doorsMerged = closed;
      doorClosed.visible = closed;
      for (let i = 0; i < doorMeshes.length; i++) doorMeshes[i].visible = !closed;
    }
    if (!closed) {
      for (let i = 0; i < doorMeshes.length; i++) { const d = doorMeshes[i]; d.rotation.y = d.userData.sign * t * 1.45; }
    }
  };
  const wheelGeo = new THREE.CylinderGeometry(0.5, 0.5, 0.32, 18);
  wheelGeo.rotateZ(Math.PI / 2);
  const tyre = lambert(0x17181a);
  // 輪胎略凸出車身，加上淺色輪圈與深色輪拱，後照鏡裡才認得出前後輪。後軸是雙輪，所以比較寬
  const hubGeo = new THREE.CylinderGeometry(0.29, 0.29, 0.36, 14);
  hubGeo.rotateZ(Math.PI / 2);
  const hub = lambert(0xc9ced6);
  const rearWheels = [];
  for (const z of [0, wb]) for (const s of [-1, 1]) {
    const w = new THREE.Group();
    w.add(new THREE.Mesh(wheelGeo, tyre), new THREE.Mesh(hubGeo, hub));
    mergeStatic(w);
    if (!z) w.scale.x = 1.5;
    w.position.set(s * (z ? 1.03 : 0.95), 0.5, z);   /* 2026-12-01 輪距照真實大客車（前輪距約 2.05、後輪雙胎中心距約 1.9）：前 ±1.03、後 ±0.95（雙胎寬約 0.48），教練車與市區公車一樣 */   // 後輪（雙輪）內側面要在輪洞背板（x 0.84）外面，不然輪胎會穿進車廂、從窗戶看到「對面的輪子」（使用者）   // 前輪往外 0.07，轉方向時輪軸蓋（亮色圓盤）才不會一半鑽進車牆裡、看起來被切掉（使用者：方向盤轉的時候有黑區塊）
    axles.add(w);
    if (z) frontWheels.push(w);
    else rearWheels.push(w);
  }
  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(3.6, 14.2 * k), vehicleShade);
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.set(0, 0.04, L(3));
  shadow.name = 'shadow';   // 後照鏡畫面不畫它（view.js 用名字找）
  ext.add(shadow);
  ext.add(new THREE.Mesh(boxGeo(E), vcMat));
  // 乘客：只有市區公車、而且車上真的有乘客才看得到（駕訓班的教練車沒有）；第一位有人上車就出現，第二位要 4 人以上
  const SHIRTS = [0xc45b3a, 0x4f8a5b, 0x3b5b8c, 0xb08a2e, 0x7a4f8a, 0x8a8f96], SKINS = [0xe0b48f, 0xc79a76, 0xa9764f];
  // 轉向：把一個朝 +z 的人（零件清單）繞自己的中心轉成朝 +x（dir = 1）或 -x（dir = -1）
  const turn = (parts, cx, cz, dir) => parts.map(([sx, sy, sz, x, y, z, ...rest]) => { const dx = x - cx, dz = z - cz; return [sz, sy, sx, cx + (dir > 0 ? dz : -dz), y, cz + (dir > 0 ? -dx : dx), ...rest]; });
  // 站著的人：兩腳、身體、頭、頭髮、眼睛；兩隻手臂各自「垂下」或「伸向一個目標點」（吊環、桿子、扶手；目標是車身座標）。
  // 手臂要斜著伸，零件清單是不能轉的方塊，所以伸出去的手臂另外用一個轉過的方塊（limbs），最後跟身體合併成同一個形狀
  // face：0 朝車頭（肩膀在 x ± 0.26）、±1 朝 ±x（肩膀在 z ± 0.26）；tg：{ a: 目標 | undefined, b: ... }，a 是 +x（或 +z）那一側的手
  const stander = (x, y0, z, shirt, skin, face, tg) => {
    const base = [[0.14, 0.8, 0.14, x - 0.1, y0 + 0.4, z, 0x2b3a55, 0.04], [0.14, 0.8, 0.14, x + 0.1, y0 + 0.4, z, 0x2b3a55, 0.04], [0.4, 0.62, 0.24, x, y0 + 1.1, z, shirt, 0.04], [0.24, 0.26, 0.24, x, y0 + 1.56, z, skin, 0.12], [0.26, 0.1, 0.26, x, y0 + 1.7, z, 0x2a2018, 0.05], ...eyes(x, y0 + 1.58, z)];
    const parts = face ? turn(base, x, z, face) : base, limbs = [];
    for (const [side, sgn] of [['a', 1], ['b', -1]]) {
      const S = face ? [x, y0 + 1.33, z + sgn * 0.26] : [x + sgn * 0.26, y0 + 1.33, z], T = tg && tg[side];
      if (T) { limbs.push([S, T, 0.09, shirt]); parts.push([0.1, 0.1, 0.1, T[0], T[1], T[2], skin, 0.05]); }   // 伸出去的手臂與握在目標上的拳頭
      else parts.push([0.09, 0.55, 0.09, S[0], y0 + 1.05, S[2], shirt, 0.03]);                                // 垂下的手臂
    }
    return { parts, limbs };
  };
  const paxParts = (n, [x, z, y0, face, tg], seated) => {
    const sh = SHIRTS[n % SHIRTS.length], sk = SKINS[n % 3];
    if (seated) { const base = person(x, y0 ?? FL, z, sh, sk); return { parts: face ? turn(base, x, z, face) : base, limbs: [] }; }
    return stander(x, y0 ?? FL, z, sh, sk, face, tg);
  };
  // 兩個點之間的一根方塊手臂（轉過的方塊）：回傳有 position、normal、color 的非索引幾何體
  const limbGeo = (A, B, w, color) => {
    const d = new THREE.Vector3(B[0] - A[0], B[1] - A[1], B[2] - A[2]), len = d.length();
    const g = new THREE.BoxGeometry(w, w, len).toNonIndexed();
    g.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3((A[0] + B[0]) / 2, (A[1] + B[1]) / 2, (A[2] + B[2]) / 2), new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), d.normalize()), new THREE.Vector3(1, 1, 1)));
    const col = new Float32Array(g.attributes.position.count * 3), c = new THREE.Color(color); for (let i = 0; i < col.length; i += 3) { col[i] = c.r; col[i + 1] = c.g; col[i + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3)); return g;
  };
  // 把幾個幾何體（position、normal、color 三個屬性）接成一個
  const joinGeos = (list) => {
    let n = 0; for (const g of list) n += g.attributes.position.count;
    const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), col = new Float32Array(n * 3); let o = 0;
    for (const g of list) { pos.set(g.attributes.position.array, o); nor.set(g.attributes.normal.array, o); col.set(g.attributes.color.array, o); o += g.attributes.position.count * 3; }
    const out = new THREE.BufferGeometry(); out.setAttribute('position', new THREE.BufferAttribute(pos, 3)); out.setAttribute('normal', new THREE.BufferAttribute(nor, 3)); out.setAttribute('color', new THREE.BufferAttribute(col, 3)); return out;
  };
  // 乘客依序出現：先坐滿所有座位（含前面博愛座、車尾長椅），再來才是站著的
  // 乘客合併成一個物件、一次畫完（手機上繪圖指令的次數比三角形多寡更吃力，44 個人原本是 44 個物件）：
  // 每位乘客的形狀依出現順序接在一起，目前車上有 n 人就只畫前 n 位（setDrawRange），所以出現的順序跟以前一樣
  // 停在總站的空車不載客。玩家公車只保留合併後的網格，setPax 不抓住每位乘客的暫存陣列。
  const paxGeos = spec.oneDoor || opts.noCabin ? [] : [...seatPos.map((p) => [p, true]), ...standPos.map((p) => [p, false])].map(([p, seated], n) => { const { parts, limbs } = paxParts(n, p, seated); const g = boxGeo(parts); return limbs.length ? joinGeos([g, ...limbs.map(([A, B, w, c]) => limbGeo(A, B, w, c))]) : g; });
  const paxOff = [0];   // 前 k 位乘客共有幾個索引
  let setPax = () => {};
  if (paxGeos.length) {
    let total = 0; for (const g of paxGeos) { total += g.attributes.position.count; paxOff.push(total); }
    const pos = new Float32Array(total * 3), nor = new Float32Array(total * 3), col = new Float32Array(total * 3);
    paxGeos.forEach((g, k) => { pos.set(g.attributes.position.array, paxOff[k] * 3); nor.set(g.attributes.normal.array, paxOff[k] * 3); col.set(g.attributes.color.array, paxOff[k] * 3); g.dispose(); });
    const pg = new THREE.BufferGeometry();
    pg.setAttribute('position', new THREE.BufferAttribute(pos, 3)); pg.setAttribute('normal', new THREE.BufferAttribute(nor, 3)); pg.setAttribute('color', new THREE.BufferAttribute(col, 3));
    const pm = new THREE.Mesh(indexGeometry(pg), vcMat); pm.frustumCulled = false; pm.visible = false; ext.add(pm);
    let shown = -1;
    setPax = (n) => { const k = Math.max(0, Math.min(n, paxOff.length - 1)); if (k === shown) return; shown = k; pm.visible = k > 0; pg.setDrawRange(0, paxOff[k]); };
  }
  const pax = { length: paxGeos.length, seats: seatPos.length, stand: standPos.length };   // 給 CAP 對照用

  // 駕駛艙（左駕）。駕駛的眼睛在車身座標 [0.8, 2.3, 車頭後 1.7 公尺]（見 view.js），座位貼著左側車窗、在前輪前方
  // 往上延伸儀表台，保留原本的下緣和駕駛的前方視線。
  { const w = spec.oneDoor ? 1.2 : 1.67, x = spec.oneDoor ? 0.62 : 0.385; C.push([w, 0.5 + dashLift, 0.7, x, 1.25 + dashLift / 2, F(8.62), TRIM, 0.12, 'z+'], [w, 0.06, 0.75, x, 1.52 + dashLift, F(8.62), DARK, 0.03]); }   // 儀表台只到駕駛這一側，右邊留給車門與階梯（使用者：儀表板太長、跟車門卡住）   // 儀表台邊角圓弧（使用者：不要都直角）
  // 儀表罩靠前擋，抬高後仍留出車頭前的視野。
  const gaugeZ = F(8.465);
  C.push([0.86, 0.22, 0.16, 0.8, 1.64 + dashLift, gaugeZ + 0.085, DARK, 0.075]);
  {
    const gaugeGeo = new THREE.CircleGeometry(0.065, 20), bParts = [];
    const addBasic = (geo, col, m) => {
      const g = geo.index ? geo.toNonIndexed() : geo.clone();
      g.applyMatrix4(m);
      const n = g.attributes.position.count, c = new THREE.Color(col), ca = new Float32Array(n * 3);
      for (let i = 0; i < n * 3; i += 3) { ca[i] = c.r; ca[i + 1] = c.g; ca[i + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(ca, 3));
      bParts.push([g]);
    };
    const m4 = new THREE.Matrix4(), q4 = new THREE.Quaternion(), s4 = new THREE.Vector3(), p4 = new THREE.Vector3();
    const qFlip = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, Math.PI, 0)), qId = new THREE.Quaternion();
    for (const gx of [0.62, 0.98]) {
      addBasic(gaugeGeo, 0x24323f, m4.compose(p4.set(gx, 1.67 + dashLift, gaugeZ), qFlip, s4.set(1, 1, 1)));
      addBasic(new THREE.BoxGeometry(0.012, 0.065, 0.005), 0xff5a4a, m4.compose(p4.set(gx - 0.015, 1.69 + dashLift, gaugeZ - 0.005), qId, s4.set(1, 1, 1)));
    }
    addBasic(new THREE.BoxGeometry(0.42, 0.11, 0.01), 0x9fb4c6, m4.compose(p4.set(0.05, 2.98, F(8.715)), qId, s4.set(1, 1, 1)));
    gaugeGeo.dispose();
    const bg = mergeParts(bParts);
    for (const [g] of bParts) g.dispose();
    cabin.add(new THREE.Mesh(bg, basic(0xffffff, { vertexColors: true })));
  }
  // 前擋風玻璃的框：左右 A 柱、上方的路線牌箱、駕駛側遮陽板、車內後照鏡
  C.push([0.06, 1.85, 0.06, 1.215, 2.45, F(8.98), DARK, 0.025], [0.06, 1.85, 0.06, -1.215, 2.45, F(8.98), DARK, 0.025],   // A 柱細一點（使用者：第一視角太粗）
     [2.55, 0.34, 0.3, 0, 3.26, F(8.88), DARK]);
  C.push([0.9, 0.22, 0.03, 0.8, 3.0, F(8.72), TRIM], [0.46, 0.15, 0.04, 0.05, 2.98, F(8.74), DARK]);
  // 左側：駕駛旁的車身與窗框（窗台以下是車身，以上是玻璃）
  C.push([0.08, 1.0, 2.9, 1.24, 1.05, F(7.55), TRIM], [0.08, 0.1, 2.9, 1.24, 3.33, F(7.55), DARK], [0.08, 1.85, 0.1, 1.24, 2.45, F(6.2), DARK]);
  // 地板與天花板；右前方是車門，地板在那裡下降成上車階梯
  C.push([2.5, 0.05, 3.2, 0, 3.4, F(7.4), TRIM]);
  if (spec.oneDoor) C.push([1.8, 0.06, 3.2, 0.37, 0.97, F(7.4), GREY], [0.76, 0.06, 1.9, -0.9, 0.6, F(8.0), GREY], [TREAD_W, 0.004, 1.9, -1.23, 0.632, F(8.0), YELLOW], [0.05, 0.37, 1.9, -0.52, 0.8, F(8.0), YELLOW]);
  else C.push([2.46, 0.06, 7.4, 0, FL + CDROP - 0.03, zf - 3.8, GREY], [1.15, PLAT, 1.85, 0.68, FL + PLAT / 2 + CDROP, zf - 1.03, GREY, 0.02]);   /* 2026-12-01 市區公車（低地板）：第一視角的地板就是車廂地板（FL，駕駛艙整個降 0.5 所以加回去），整片到右邊車門、往後 7.5 公尺；原本是教練車的上車階梯（凹下去加黃色踢板），車門口往下看會看到坑與天空 */
  // 右側前門：門框後柱、門的下半部、扶手、投幣箱
  // 門框後柱；教練車（有階梯）才有門的下半部固定面板。原本還有一條橫過門口的黑色橫桿，車門打開時看起來像擋在門口（使用者），拿掉；市區公車的門葉自己會動，不需要固定的下半部
  C.push([0.08, 2.6, 0.1, -1.24, 2.05, F(7.02), DARK]);
  if (spec.oneDoor) C.push([0.06, 0.55, 1.85, -1.245, 0.72, F(8.0), TRIM]);
  if (!spec.oneDoor) C.push([0.3, 0.75, 0.3, 0.0, FL + 0.15 + CDROP, F(8.05), GREY], [0.32, 0.06, 0.32, 0.0, FL + 0.55 + CDROP, F(8.05), YELLOW]);   // 投幣箱站在乘客地板上（跟車外那個同一個位置）   // 教練車沒有投幣箱（使用者）
  if (spec.oneDoor) C.push([1.2, 1.0, 0.1, -0.62, 1.05, zf - 0.12, spec.paint, 0.03]);
  else C.push([1.24, 0.56, 0.06, -0.6, FL + CDROP + 0.26, zf - 0.09, 0x2a2e35, 0.02]);   // 市區公車也一樣：車門前面、擋風玻璃下緣以下補一片面板（2026-12-03 使用者：往右看有透明的地方直接看到雨刷下面）   // 教練車：儀表台縮短後，車門前面（階梯上方）到擋風玻璃下緣補一片車頭面板，不然往右看會直接透出去看到地面（使用者）   // 投幣箱：在儀表台前緣旁邊、離車門約 1.1 公尺（使用者：原本太靠近車門）
  {   // 右側（車門側）的牆與車窗（市區公車與教練車都有，高度各自照車型）：往右轉頭才看得到，要跟車外看到的一樣（車門口那段是門，其他是下半車身加透明車窗）
    const CR = [], lowH = spec.oneDoor ? 0.55 : 1.05, lowY = spec.oneDoor ? 1.775 : 1.0, wy = spec.oneDoor ? 2.55 : 2.29, wh = spec.oneDoor ? 1.05 : 1.58;
    for (const [sa, sb] of dsegs) {
      const a0 = Math.max(sa, zf - 7.5), b0 = Math.min(sb, spec.oneDoor ? zf - 0.15 : zfR); if (b0 - a0 < 0.1) continue;
      const zc = (a0 + b0) / 2, len = b0 - a0;
      if (!spec.oneDoor) {   /* 市區公車：跟車外一樣（2026-12-01 使用者：第一視角往右看跟實際不一樣、車門左邊不是透明的）。駕駛艙整個降了 CDROP，這裡的高度要加回去；
                                下半車身到 1.5、窗 1.5～WT、最上面 WT～WTOP 黑條；前門前面那一小段（車外是白色實心）不放玻璃 */
        const front = sb >= zf - 1e-6 && sa > zf - 1.2, y = (v) => v + CDROP;
        CR.push([0.05, 1.05, len, -1.235, y(0.975), zc, spec.paint], ...topBand(0.05, -1.235, WT, WTOP, len, zc, CDROP));
        if (front) { CR.push([0.05, WT - 1.5, len, -1.235, y((WT + 1.5) / 2), zc, spec.paint]); continue; }
        CR.push([0.05, 0.08, len, -1.235, y(1.5), zc, 0x14171c]);
        for (let z = a0 + 0.9; z < b0 - 0.3; z += 1.5) CR.push([0.05, WT - 1.5, 0.05, -1.235, y((WT + 1.5) / 2), z, 0x14171c]);
        const g = new THREE.Mesh(new THREE.PlaneGeometry(len, WT - 1.5), winMatIn); g.position.set(-1.22, y((WT + 1.5) / 2), zc); g.rotation.y = Math.PI / 2; g.renderOrder = 3; cabin.add(g);
        continue;
      }
      CR.push([0.05, lowH, len, -1.235, lowY, zc, spec.paint], [0.05, 0.1, len, -1.235, wy + wh / 2 - 0.02, zc, spec.paint], [0.05, 0.08, len, -1.235, wy - wh / 2, zc, 0x14171c]);   // 下半車身、窗上緣、窗下緣的框
      for (let z = a0 + 0.9; z < b0 - 0.3; z += 1.5) CR.push([0.05, wh, 0.05, -1.235, wy, z, 0x14171c]);   // 窗柱
      const g = new THREE.Mesh(new THREE.PlaneGeometry(len, wh), winMatIn); g.position.set(-1.22, wy, zc); g.rotation.y = Math.PI / 2; g.renderOrder = 3; cabin.add(g);
    }
    for (const dz of doorZs) if (dz > zf - 7.5) CR.push([0.05, 0.42, 1.42, -1.235, 2.89 + CDROP, dz, spec.oneDoor ? spec.paint : 0x14171c]);   // 車門上方的板子（第一視角往右看也要有；市區公車的駕駛艙整個降 0.5，所以這裡加回去）
    cabin.add(new THREE.Mesh(boxGeo(CR), vcMat));
  }
  cabin.add(new THREE.Mesh(boxGeo(C), vcMat));
  { const fg = new THREE.Mesh(new THREE.PlaneGeometry(2.3, 1.5), winMatIn); fg.position.set(0, 2.3, zf - 0.1); fg.renderOrder = 3; cabin.add(fg);   // 第一視角的前擋玻璃與左側車窗（使用者：前面跟左邊要有玻璃感）
    const lg = new THREE.Mesh(new THREE.PlaneGeometry(4.6, 1.5), winMatIn); lg.position.set(1.22, 2.3, zf - 2.5); lg.rotation.y = -Math.PI / 2; lg.renderOrder = 3; cabin.add(lg);
    // 左邊車窗下面的牆與窗框（不然往左下看是空的）：窗框每 1.5 公尺一根立柱，上下各一條橫框
    const CL = [[0.06, 0.08, 4.6, 1.22, 1.55, zf - 2.5, 0x14171c], [0.06, 0.08, 4.6, 1.22, 3.05, zf - 2.5, 0x14171c]];   /* 左窗前緣原本還有一根直框，跟 A 柱並排看起來像一根很粗的柱子（使用者：A 柱的位置），拿掉 */   // 左邊的牆本來就有（跟儀表台一樣高，上緣 1.55），窗從那裡開始往上
    for (let z = zf - 2.0; z > zf - 4.8; z -= 1.5) CL.push([0.05, 1.5, 0.04, 1.22, 2.3, z, 0x14171c]);   // 駕駛左邊車窗的窗柱：細一點、第一根往後挪（離眼睛太近會看起來很粗；使用者：A 柱太粗）
    cabin.add(new THREE.Mesh(boxGeo(CL), vcMat)); }
  // 雨刷：兩支，軸在擋風玻璃下緣，平常橫躺著
  // 真的雨刷是「雨刷臂＋橡皮刷」兩段：臂是細細的灰色金屬、從轉軸（有圓蓋）伸出去約六成，尾端的卡座再接一條比較長的黑色橡皮刷，刷子貼著玻璃（比臂更靠近玻璃）；兩支平行、同步擺動（使用者：雨刷要照真實）
  const wiperGeo = boxGeo([[0.08, 0.08, 0.045, 0, 0, 0, 0x1c2026, 0.035], [0.022, 0.58, 0.02, 0, 0.29, 0.004, 0x2a2e35, 0.01], [0.05, 0.08, 0.03, 0, 0.56, -0.01, 0x14171b, 0.02], [0.026, 0.9, 0.016, 0, 0.57, -0.028, 0x08090b, 0.008]]);   // 細長的雨刷（照片裡是很細的長條）
  // 雨刷（市區公車與教練車同一套，使用者畫圖＋307 實車照片）：轉軸圓蓋在擋風玻璃下緣下面的左右外角（x ±1.05、y 1.41）；短短的雨刷臂從轉軸往中間往上斜約 40 度（長 0.2 公尺），到玻璃下緣折一下，刷子（0.85 公尺）貼著玻璃下緣近乎水平往中間伸，兩支中間留一點縫；開啟後整組以轉軸為軸往上擺 1.52 弧度（約 87 度），刷子站在玻璃左右外緣（垂直），折角不變
  const foldA = boxGeo([[0.09, 0.09, 0.06, 0, 0, 0, 0x1c2026, 0.04], [0.04, 0.24, 0.03, 0, 0.12, 0, 0x2a2e35, 0.015]]);
  const foldB = boxGeo([[0.05, 0.05, 0.04, 0, 0, -0.012, 0x14171b, 0.02], [0.026, 0.85, 0.016, 0, 0.425, -0.028, 0x08090b, 0.008]]);
  const makeWiper = (dir) => {
    const gr = new THREE.Group(); gr.add(new THREE.Mesh(foldA, vcMat));
    const bl = new THREE.Mesh(foldB, vcMat); bl.position.y = 0.24; bl.rotation.z = -dir * 1.071; gr.add(bl);   // 折角（停放時）：刷子比臂再往水平偏 1.02 弧度（左右鏡像）；擺起來時折角會慢慢打開，擺到上面刷子與臂伸直成一直線（使用者）
    gr.userData.blade = bl; gr.userData.fold = -dir * 1.071;   // 停放時刷子完全水平（0.5 + 1.071 = π/2，使用者畫的紅線）
    return gr;
  };
  const WSET = { px: 1.05, py: 1.41, rest: 0.5, sweep: 0.5 };   // 折點（手肘）在 y 1.67、比玻璃下緣再高一點，刷子才會整條貼在玻璃上平放
  const cabWipers = [], extWipers = [];
  for (const [side, dir] of [[1, -1], [-1, 1]]) {
    for (const [grp, zz, bucket] of [[cabin, F(8.98), cabWipers], [ext, F(9.09), extWipers]]) {   // 駕駛艙裡一組、車外看得到的一組；離玻璃多留 5～7 公分
      const wp = makeWiper(dir);
      wp.position.set(side * WSET.px, WSET.py, zz);
      wp.userData.rest = dir * -WSET.rest; wp.userData.dir = dir; wp.userData.sweep = WSET.sweep;
      wp.rotation.z = wp.userData.rest;
      grp.add(wp);
      wipers.push(wp);
      bucket.push(wp);
    }
  }
  // 雨刷靜止（未開啟）時用單一合併網格取代 4 個零件（主畫面與鏡子各省 3 次繪製）
  const makeWiperRest = (parent, list) => {
    const g = new THREE.Group();
    for (const wp of list) g.add(wp.clone(true));
    mergeStatic(g);
    parent.add(g);
    for (const wp of list) wp.visible = false;
    return g;
  };
  const wiperRestCab = makeWiperRest(cabin, cabWipers), wiperRestExt = makeWiperRest(ext, extWipers);
  let wipersMerged = true;
  const setWiperActive = (active) => {
    const merged = !active;
    if (merged === wipersMerged) return;
    wipersMerged = merged;
    wiperRestCab.visible = wiperRestExt.visible = merged;
    for (let i = 0; i < wipers.length; i++) wipers[i].visible = active;
  };
  // 方向盤：大客車的方向盤又大又平，像端著一個盤子
  const pivot = new THREE.Group();
  // 位置比真車離駕駛遠一點、高一點，這樣直視前方時畫面下緣還看得到方向盤的上半圈
  pivot.position.set(0.8, 1.56 + wheelLift, F(8.01));
  pivot.rotation.x = 1.0;   // 盤面朝上偏向駕駛，遠端比近端高
  pivot.add(new THREE.Mesh(boxGeo([[0.1, 0.1, 0.55, 0, 0, 0.28, DARK]]), vcMat));   // 轉向柱往前下方伸進儀表台
  steeringWheel = new THREE.Group();
  steeringWheel.add(new THREE.Mesh(new THREE.TorusGeometry(0.25, 0.027, 8, 32), lambert(RIM)));
  steeringWheel.add(new THREE.Mesh(boxGeo([[0.48, 0.055, 0.03, 0, 0, 0, RIM], [0.055, 0.25, 0.03, 0, -0.125, 0, RIM], [0.16, 0.16, 0.05, 0, 0, 0, DARK]]), vcMat));
  mergeStatic(steeringWheel);
  pivot.add(steeringWheel);
  cabin.add(pivot);
  // 合併駕駛艙內不會動的零件（車體與窗框併成 1 個 vcMat、各面玻璃併成 1 個 winMatIn），方向盤與雨刷不動
  {
    const skipCab = new Set([steeringWheel, wiperRestCab, ...cabWipers]);
    const isUnder = (o, set) => { for (let p = o; p && p !== cabin; p = p.parent) if (set.has(p)) return true; return false; };
    mergeStatic(cabin, (o) => !isUnder(o, skipCab) && (o.material === vcMat || o.material === winMatIn));
  }
  // 車外看得到的方向盤、踏板、排檔桿、撥桿與司機：所有會動的 vcMat 零件全部綁定到單一 SkinnedMesh（22+ 網格降為 1 次繪製）
  const extPivot = new THREE.Group(), extWheel = new THREE.Group();
  const cabGrp = new THREE.Group(); cabGrp.position.y = DY; ext.add(cabGrp);   // 司機、方向盤、踏板、排檔桿跟著地板高度一起降（低地板）
  extPivot.position.set(0.8, 2.08 + wheelLift, zf - 0.75); extPivot.rotation.x = 1.0;   // 提高輪框並往前移，輪框靠駕駛的一側留出空間。
  const extColMesh = new THREE.Mesh(boxGeo([[0.1, 0.1, 0.55, 0, 0, 0.28, DARK]]), vcMat);
  extPivot.add(extColMesh);
  const extRimRadius = 0.28;
  extWheel.add(new THREE.Mesh(new THREE.TorusGeometry(extRimRadius, 0.03, 8, 32), lambert(RIM)));
  extWheel.add(new THREE.Mesh(boxGeo([[0.54, 0.06, 0.03, 0, 0, 0, RIM], [0.06, 0.28, 0.03, 0, -0.14, 0, RIM], [0.17, 0.17, 0.05, 0, 0, 0, DARK]]), vcMat));
  extPivot.add(extWheel); cabGrp.add(extPivot);
  // 踏板（離合器、煞車、油門，由左到右；使用者）：車外看得到，踩下去會動
  const pedals = [[1.07, 0.15, 0.24], [0.8, 0.26, 0.26], [0.52, 0.1, 0.3]].map(([x, pw, ph]) => {
    const p = new THREE.Group(); p.position.set(x, 1.5, zf - 0.74); p.rotation.x = PEDAL_REST; p.userData.h = ph;
    p.add(new THREE.Mesh(boxGeo([[pw, ph, 0.03, 0, ph / 2, 0, 0x2a2e35]]), vcMat));
    cabGrp.add(p); return p;
  });
  // 排檔桿（駕駛右手邊的地板）：桿子依檔位在 H 型的位置傾斜，換檔時跟著動
  const shifter = new THREE.Group(); shifter.position.set(0.42, 1.52, zf - 1.1); cabGrp.add(shifter);
  shifter.add(new THREE.Mesh(boxGeo([[0.05, 0.4, 0.05, 0, 0.2, 0, 0x2a2e35, 0.024], [0.11, 0.11, 0.11, 0, 0.42, 0, 0x111418, 0.055]]), vcMat));
  const cabStatics = [extColMesh];
  { const sb = new THREE.Mesh(boxGeo([[0.18, 0.06, 0.18, 0.42, 1.53, zf - 1.1, 0x14171c, 0.03]]), vcMat); cabGrp.add(sb); cabStatics.push(sb); }   // 排檔座
  // 儀表台旁真的有的控制桿與開關（使用者：手去按按鈕時不能是空點）：左手方向燈撥桿與手煞車桿，右手雨刷撥桿、雙黃燈、車門開關、發動鑰匙。按到的時候會動
  const pv = (x, y, z) => { const g0 = new THREE.Group(); g0.position.set(x, y, z); cabGrp.add(g0); return g0; };
  const cbox = (g0, w, h, d, x, y, z, col, rr = 0) => { const q = new THREE.Mesh(boxGeo([[w, h, d, x, y, z, col, rr]]), vcMat); g0.add(q); return q; };
  const DZ = zf - 0.6;   // 儀表台面向駕駛的那一面（使用者：按鈕不能跟儀表板分離）：面板與按鈕都貼在這個面上
  const stalkY = extPivot.position.y - 0.18, stalkZ = extPivot.position.z + 0.115;
  const stalkSig = pv(0.85, stalkY, stalkZ); cbox(stalkSig, 0.3, 0.035, 0.035, 0.15, 0, 0, 0x14171c, 0.015); cbox(stalkSig, 0.06, 0.06, 0.06, 0.3, 0, 0, 0x2a2e35, 0.025);   // 方向燈撥桿（從方向盤轉向柱伸向左側）
  const stalkWip = pv(0.75, stalkY, stalkZ);   // 朝車頭看時，x 較小的一側是駕駛右手邊。
  cbox(stalkWip, 0.28, 0.035, 0.035, -0.14, 0, 0, 0x14171c, 0.015);
  cbox(stalkWip, 0.081, 0.056, 0.049, -0.29, 0, 0, 0x2a2e35, 0.02);   // 整支雨刷撥桿下扳至作動位置。
  const leverHand = pv(1.15, 1.5, zf - 0.85); cbox(leverHand, 0.04, 0.32, 0.04, 0, 0.16, 0, 0x2a2e35, 0.015); cbox(leverHand, 0.08, 0.07, 0.07, 0, 0.34, 0, 0x8a1c1c, 0.03);   // 手煞車桿（從地板立起來，在方向燈撥桿下面一點、左手邊）
  cabStatics.push(cbox(cabGrp, 0.16, 0.12, 0.03, 0.5, 1.88 + dashLift, DZ - 0.012, 0x14171c, 0.02));
  const hazBtn = new THREE.Group(); cabGrp.add(hazBtn); cbox(hazBtn, 0.1, 0.07, 0.03, 0.5, 1.88 + dashLift, DZ - 0.03, 0xb02a2a, 0.02);   // 雙黃燈按鈕（貼在儀表台面上、紅色）
  cabStatics.push(cbox(cabGrp, 0.18, 0.2, 0.03, 0.3, 1.78 + dashLift, DZ - 0.012, 0x14171c, 0.02)); const doorSw = pv(0.3, 1.78 + dashLift, DZ - 0.04); cbox(doorSw, 0.05, 0.16, 0.05, 0, 0.06, 0, 0x6a7078, 0.02);   // 車門開關（儀表台面上的小撥桿）
  cabStatics.push(cbox(cabGrp, 0.14, 0.14, 0.03, 0.56, 1.78 + dashLift, DZ - 0.012, 0x14171c, 0.02)); const ignKey = pv(0.56, 1.78 + dashLift, DZ - 0.04); cbox(ignKey, 0.025, 0.11, 0.02, 0, 0.04, 0, 0xc9ced6, 0.01); cbox(ignKey, 0.07, 0.05, 0.02, 0, -0.03, 0, 0xc9ced6, 0.02);   // 發動鑰匙孔與鑰匙
  const grip = (parent, x, y, z) => { const point = new THREE.Object3D(); point.position.set(x, y, z); parent.add(point); return point; };
  const sigAngle = Math.PI / 12, wipAngle = Math.PI / 12;
  const brakeForward = Math.PI / 10, brakeBack = -Math.PI / 4;
  leverHand.rotation.x = brakeBack;   // 車輛停放時先顯示拉起。
  let keyA = 0;
  // 司機（只有開的那台有）：身體、頭、手、腳都會動——手握方向盤跟著轉、換檔時右手去握排檔桿、腳踩哪個踏板就放在哪個踏板上、轉彎與倒車時頭會轉
  let animDriver = () => {}, resetDriverGrip = () => {};
  const skinBones = [extWheel, ...pedals, shifter, stalkSig, stalkWip, leverHand, hazBtn, doorSw, ignKey];
  if (opts.driver !== false) {
    const drv = new THREE.Group(); cabGrp.add(drv);
    const part = (w, h, d, col, x, y, z, rr = 0) => { const g0 = new THREE.Group(); g0.position.set(x, y, z); g0.add(new THREE.Mesh(boxGeo([[w, h, d, 0, 0, 0, col, rr]]), vcMat)); drv.add(g0); return g0; };
    const limb = (w, col) => { const g0 = new THREE.Group(); g0.add(new THREE.Mesh(boxGeo([[w, w, 1, 0, 0, 0.5, col, w * 0.45]]), vcMat)); drv.add(g0); return g0; };   // 手腳圓角（跟行人一樣）
    const torso = part(0.44, 0.6, 0.26, 0x3b5b8c, 0.8, 2.1 + seatLift, seatZ, 0.1), head = part(0.24, 0.26, 0.24, 0xe0b48f, 0.8, 2.56 + seatLift, seatZ, 0.12);
    head.add(new THREE.Mesh(boxGeo([[0.27, 0.12, 0.27, 0, 0.1, -0.012, 0x2a2018, 0.06], [0.04, 0.04, 0.03, -0.06, 0.02, 0.12, 0x14100c, 0.0145], [0.04, 0.04, 0.03, 0.06, 0.02, 0.12, 0x14100c, 0.0145]]), vcMat));   // 頭髮與兩隻眼睛（跟行人一樣，使用者）；動作維持原本的
    const sleeveRadii = [0.053, 0.057, 0.049, 0.047, 0.044, 0.037, 0.032];
    const sleeveSides = 10, sleeveSize = sleeveSides * sleeveRadii.length;
    const sleevePos = new THREE.BufferAttribute(new Float32Array(2 * sleeveSize * 3), 3).setUsage(THREE.DynamicDrawUsage);
    const sleeveNormal = new THREE.BufferAttribute(new Float32Array(2 * sleeveSize * 3), 3).setUsage(THREE.DynamicDrawUsage);
    const sleeveGeo = new THREE.BufferGeometry(), sleeveIndex = [];
    for (let arm = 0; arm < 2; arm++) for (let i = 0; i < sleeveRadii.length - 1; i++) for (let j = 0; j < sleeveSides; j++) {
      const a = arm * sleeveSize + i * sleeveSides + j;
      const b = arm * sleeveSize + i * sleeveSides + (j + 1) % sleeveSides;
      sleeveIndex.push(a, b, a + sleeveSides, b, b + sleeveSides, a + sleeveSides);
    }
    sleeveGeo.setIndex(sleeveIndex);
    sleeveGeo.setAttribute('position', sleevePos);
    sleeveGeo.setAttribute('normal', sleeveNormal);
    const sleeves = new THREE.Mesh(sleeveGeo, lambert(0x3b5b8c));
    sleeves.name = 'driver-sleeves';
    sleeves.frustumCulled = false;
    drv.add(sleeves);
    const legL = limb(0.16, 0x2d3440), legR = limb(0.16, 0x2d3440), shinL = limb(0.14, 0x2d3440), shinR = limb(0.14, 0x2d3440);   // 大腿（髖到膝）與小腿（膝到腳）
    const handL = grip(extPivot, 0, 0, 0), handR = grip(extPivot, 0, 0, 0);
    handL.name = 'driver-grip-left'; handR.name = 'driver-grip-right';
    const makeHand = (side) => {
      const skin = 0xe0b48f;
      const handGeo = boxGeo([[0.089, 0.071, 0.107, 0, 0, 0.003, skin, 0.033],
        [0.073, 0.055, 0.050, 0, -0.013, 0.048, skin, 0.021],
        [0.035, 0.046, 0.059, side * 0.037, -0.013, 0.012, skin, 0.017]], 1);
      const hand = new THREE.Group(); hand.add(new THREE.Mesh(handGeo, vcMat)); return hand;
    };
    const fistL = makeHand(-1), fistR = makeHand(1);
    fistL.name = 'driver-hand-left'; fistR.name = 'driver-hand-right';
    drv.add(fistL, fistR);
    const footL = part(0.14, 0.08, 0.22, 0x111418, 1.1, 1.54, zf - 0.86), footR = part(0.14, 0.08, 0.22, 0x111418, 0.7, 1.54, zf - 0.86);
    skinBones.push(torso, head, legL, legR, shinL, shinR, fistL, fistR, footL, footR);
    const shL = new THREE.Vector3(), shR = new THREE.Vector3();
    const torsoShoulderL = new THREE.Vector3(0.18, 0.20, 0.035), torsoShoulderR = new THREE.Vector3(-0.18, 0.20, 0.035);
    const hipL = new THREE.Vector3(0.92, 1.8 + seatLift, seatZ + 0.1), hipR = new THREE.Vector3(0.68, 1.8 + seatLift, seatZ + 0.1), kneeL = new THREE.Vector3(), kneeR = new THREE.Vector3();
    const P = { restL: new THREE.Vector3(1.1, 1.54, zf - 0.86), restR: new THREE.Vector3(0.7, 1.54, zf - 0.86) };
    // 腳踩在踏板上：腳底貼著踏板面（腳的長邊順著踏板、腳跟在鉸鏈那一端），跟著踏板踩下去的角度一起轉；沒踩時平放在踏板後面的地板上
    const QF = new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0)), Q0 = new THREE.Quaternion(), tq = new THREE.Quaternion(), tp = new THREE.Vector3();
    const onPedal = (p) => { tp.set(0, Math.min(0.13, p.userData.h * 0.55), -0.055).applyQuaternion(p.quaternion).add(p.position); tq.copy(p.quaternion).multiply(QF); };
    const ankle = (f, out) => out.set(0, 0.03, -0.06).applyQuaternion(f.quaternion).add(f.position);   // 小腿接在腳踝（腳跟上方），不是腳的中心
    const ankL = new THREE.Vector3(), ankR = new THREE.Vector3();
    const COL = { R: 0, 1: 1, 2: 1, 3: 2, 4: 2, 5: 3, 6: 3 }, ROW = { R: 1, 1: -1, 2: 1, 3: -1, 4: 1, 5: -1, 6: 1 };
    let lastGear = 'N', shiftT = 0, shiftReach = 0, tx = 0, tz = 0, handPoseReady = false;
    const w = new THREE.Vector3(), tmp = new THREE.Vector3();
    const lookM = new THREE.Matrix4(), upV = new THREE.Vector3(0, 1, 0);
    const aim = (l, from, to) => {
      l.position.copy(from);
      const len = from.distanceTo(to);
      l.scale.z = len;
      if (len > 1e-6) { lookM.lookAt(to, from, upV); l.quaternion.setFromRotationMatrix(lookM); }
    };
    // 每隻袖子是一片連續的網格，截面沿上臂、手肘與手腕轉向。
    const rings = sleeveRadii.map(() => new THREE.Vector3());
    const azimuth = Array.from({ length: sleeveSides }, (_, i) => [Math.cos(i * Math.PI * 2 / sleeveSides), Math.sin(i * Math.PI * 2 / sleeveSides)]);
    const along = new THREE.Vector3(), elbow = new THREE.Vector3(), down = new THREE.Vector3();
    const tangent = new THREE.Vector3(), cross = new THREE.Vector3(), upright = new THREE.Vector3(), radial = new THREE.Vector3();
    const zAxis = new THREE.Vector3(0, 0, 1), wristRotation = new THREE.Quaternion(), twistRotation = new THREE.Quaternion();
    const wrist = new THREE.Vector3(), rimPose = new THREE.Quaternion(), palmBasis = new THREE.Matrix4();
    const palmUp = new THREE.Vector3(0, 0, -1).applyQuaternion(extPivot.quaternion);
    const bendArm = (arm, shoulder, fist, side, reachAmount, twist, dt, over) => {
      along.subVectors(fist.position, shoulder);
      const half = along.length() / 2;
      along.normalize();
      down.set(side * (0.42 + 0.95 * over), -1 + 1.28 * over, -0.18 - 0.35 * over);
      down.addScaledVector(along, -down.dot(along)).normalize();
      elbow.copy(shoulder).lerp(fist.position, 0.5).addScaledVector(down, Math.sqrt(Math.max(0, 0.33 ** 2 - half ** 2)));
      // 掌心朝盤面，指尖沿前臂在盤面上的方向伸出，袖口接到手掌根部。
      along.subVectors(fist.position, elbow).normalize();
      tangent.copy(along).addScaledVector(palmUp, -palmUp.dot(along)).normalize();
      cross.crossVectors(palmUp, tangent);
      rimPose.setFromRotationMatrix(palmBasis.makeBasis(cross, palmUp, tangent));
      const hand = wrist.copy(fist.position).addScaledVector(tangent, -0.045 * (1 - reachAmount));
      rings[0].copy(shoulder).lerp(elbow, -0.09);
      rings[1].copy(shoulder).lerp(elbow, 0.18);
      rings[2].copy(shoulder).lerp(elbow, 0.82);
      rings[3].copy(elbow);
      rings[4].copy(elbow).lerp(hand, 0.18);
      rings[5].copy(elbow).lerp(hand, 0.72);
      rings[6].copy(elbow).lerp(hand, 0.96);
      cross.set(1, 0, 0);
      for (let i = 0; i < rings.length; i++) {
        const center = rings[i], radius = sleeveRadii[i];
        tangent.subVectors(rings[Math.min(i + 1, rings.length - 1)], rings[Math.max(i - 1, 0)]).normalize();
        cross.addScaledVector(tangent, -cross.dot(tangent)).normalize();
        upright.crossVectors(tangent, cross);
        for (let j = 0; j < sleeveSides; j++) {
          const [c, sn] = azimuth[j], vi = arm * sleeveSize + i * sleeveSides + j;
          radial.copy(cross).multiplyScalar(c).addScaledVector(upright, sn);
          sleeveNormal.setXYZ(vi, radial.x, radial.y, radial.z);
          sleevePos.setXYZ(vi, center.x + radius * radial.x, center.y + radius * radial.y, center.z + radius * radial.z);
        }
      }
      wristRotation.setFromUnitVectors(zAxis, along.subVectors(hand, elbow).normalize());
      wristRotation.multiply(twistRotation.setFromAxisAngle(zAxis, twist));
      wristRotation.slerp(rimPose, 1 - reachAmount);
      fist.quaternion.slerp(wristRotation, handPoseReady && reachAmount > 0.005 ? Math.min(1, dt * 24) : 1);
    };
    const toLocal = (obj) => drv.worldToLocal(obj.getWorldPosition(w.set(0, 0, 0)));
    const gripStroke = 2.62, regripStroke = 1.15, gripCycle = gripStroke + regripStroke;
    const startLeft = 0.70, startRight = gripStroke - startLeft;
    let gripTravel = 0, overRight = 0.5;
    resetDriverGrip = () => {
      gripTravel = 0;
      overRight = 0.5;
      handPoseReady = false;
    };
    const phaseAt = (start) => THREE.MathUtils.euclideanModulo(gripTravel + start, gripCycle);
    const settleGrip = (start) => {
      const phase = phaseAt(start);
      if (phase < gripStroke) return 0;
      return phase < gripStroke + regripStroke / 2 ? gripStroke - phase : gripCycle - phase;
    };
    const updateGrip = (point, side, otherHandReach) => {
      const restAngle = side === 1 ? 0.50 : Math.PI - 0.50;
      const start = side === 1 ? startLeft : startRight;
      const phase = phaseAt(start);
      const t = Math.max(0, (phase - gripStroke) / regripStroke);
      const reset = t * t * (3 - 2 * t);
      const sweep = restAngle + phase - start - gripCycle * reset;
      const oneHand = restAngle + 0.45 * Math.sin(gripTravel * 2 * Math.PI / gripCycle);
      const angle = THREE.MathUtils.lerp(sweep, oneHand, otherHandReach);
      // 放開的手抬高，從另一手上方跨過。握住時手掌和輪緣走同樣角度。
      const lift = 16 * t * t * (1 - t) * (1 - t) * (1 - otherHandReach);
      const radius = extRimRadius - 0.04 * lift;
      point.position.set(radius * Math.cos(angle), radius * Math.sin(angle), -0.038 - 0.15 * lift);
    };
    const hornPad = grip(extPivot, -0.02, 0, -0.09), shiftGrip = grip(shifter, 0, 0.42, -0.005);
    hornPad.name = 'driver-horn-contact'; shiftGrip.name = 'driver-shift-grip';
    const hl = new THREE.Vector3(), hr = new THREE.Vector3(), handOffset = new THREE.Vector3();
    const followHand = (fist, goal, dt) => {
      const distance = fist.position.distanceTo(goal);
      const blend = Math.min(1, dt * 26, dt * 2.8 / Math.max(distance, 1e-6));
      fist.position.lerp(goal, handPoseReady ? blend : 1);
    };
    const REACH = {
      sig: grip(stalkSig, 0.30, 0, -0.055), hand: grip(leverHand, 0, 0.34, -0.025),
      horn: hornPad, wiper: grip(stalkWip, -0.29, 0, -0.05),
      hazard: grip(hazBtn, 0.5, 1.88 + dashLift, DZ - 0.06),
      door: grip(doorSw, 0, 0.08, -0.035), ign: grip(ignKey, 0, 0.02, -0.035),
    };
    const rch = { L: 0, R: 0 }, tg = { L: null, R: null };
    const handGoals = [['L', hl], ['R', hr]];
    animDriver = (b, inp, gear, dt, kn, reach, wheelSpeed = 0) => {
      if (gear !== lastGear) { lastGear = gear; shiftT = 0.8; }
      shiftT = Math.max(0, shiftT - dt);
      // 排檔桿：在 H 型裡的位置（空檔在中間）
      const c = COL[gear], r = ROW[gear];
      let goalZ = c === undefined ? 0 : (c - 1.5) * -0.1, goalX = c === undefined ? 0 : -r * 0.22;
      if (kn && kn.drag) { goalZ = (kn.x - 1.5) * -0.1; goalX = -kn.y * 0.22; shiftT = 0.35; }   // 手指在拖的時候，桿子跟著手指、右手就握在桿頭上，不是等檔位換了才動
      tx += (goalX - tx) * Math.min(1, dt * 9); tz += (goalZ - tz) * Math.min(1, dt * 9);
      shifter.rotation.x = tx; shifter.rotation.z = tz;
      if (reach?.t > 0) reach.t -= dt;
      const reaching = reach && (reach.t > 0 || reach.hold);
      for (const hd of ['L', 'R']) {
        const on = reaching && reach.hand === hd;
        if (on) tg[hd] = REACH[reach.key];
        rch[hd] += ((on ? 1 : 0) - rch[hd]) * Math.min(1, dt * 12);
      }
      // 只有司機主動操作時才等手靠近，方向燈自動回位跟著遊戲狀態。
      const approach = (key) => reaching && reach.key === key && rch[reach.hand] < 0.84 ? 0 : 1;
      const signalAngle = b.signal === 'L' ? -sigAngle : b.signal === 'R' ? sigAngle : 0;
      stalkSig.rotation.z += (signalAngle - stalkSig.rotation.z) * Math.min(1, dt * 16) * approach('sig');
      stalkWip.rotation.z += ((b.wiper ? wipAngle : 0) - stalkWip.rotation.z) * Math.min(1, dt * 16) * approach('wiper');
      leverHand.rotation.x += ((b.hand ? brakeBack : brakeForward) - leverHand.rotation.x) * Math.min(1, dt * 14) * approach('hand');
      doorSw.rotation.z += ((b.doors ? 0.38 : -0.38) - doorSw.rotation.z) * Math.min(1, dt * 14) * approach('door');
      hazBtn.position.z += ((b.hazard ? 0.012 : 0) - hazBtn.position.z) * Math.min(1, dt * 12) * approach('hazard');
      const turning = reaching && reach.key === 'ign' && approach('ign') ? 1 : 0;
      keyA += (turning - keyA) * Math.min(1, dt * 9);
      ignKey.rotation.z = -0.95 * (reach?.dir ?? 1) * keyA;
      shiftReach += ((shiftT > 0 ? 1 : 0) - shiftReach) * Math.min(1, dt * 15);
      const leftReach = rch.L, rightReach = 1 - (1 - rch.R) * (1 - shiftReach);
      const speed = Math.abs(wheelSpeed);
      // 盤面快速轉動時，輪緣從輕握的手掌下滑過，手仍以有限速度交叉換握。
      gripTravel += THREE.MathUtils.clamp(wheelSpeed, -7, 7) * dt;
      gripTravel = THREE.MathUtils.euclideanModulo(gripTravel + gripCycle / 2, gripCycle) - gripCycle / 2;
      if (speed < 0.01) {
        // 盤面停住時讓懸空的手回到輪緣，回正時接著回到平常握姿。
        const settle = Math.abs(extWheel.rotation.z) < 0.01 ? -gripTravel : settleGrip(startLeft) + settleGrip(startRight);
        gripTravel += settle * Math.min(1, dt * 8);
      }
      updateGrip(handL, 1, rightReach);
      updateGrip(handR, -1, leftReach);
      hl.copy(handL.position).applyQuaternion(extPivot.quaternion).add(extPivot.position);
      hr.copy(handR.position).applyQuaternion(extPivot.quaternion).add(extPivot.position);
      if (shiftReach > 0.005) {
        hr.lerp(toLocal(shiftGrip), shiftReach);
        hr.z -= 0.045 * Math.sin(Math.PI * shiftReach);
      }
      for (const [side, hand] of handGoals) {
        const amount = rch[side], target = tg[side];
        if (amount <= 0.005 || !target) continue;
        hand.lerp(toLocal(target), amount);
        // 先讓開輪框再伸手到控制件，放手時沿同一條路徑回來。
        handOffset.set(0, 0, -0.10 * Math.sin(Math.PI * amount)).applyQuaternion(extPivot.quaternion);
        hand.add(handOffset);
      }
      if (rch.L > 0.005) followHand(fistL, hl, dt); else fistL.position.copy(hl);
      if (rch.R > 0.005 || shiftReach > 0.005) followHand(fistR, hr, dt); else fistR.position.copy(hr);
      torso.rotation.z = b.steerFrac * -0.08;
      torso.rotation.x = -Math.max(-0.1, Math.min(0.1, (inp.brake - inp.gas) * 0.1));
      shL.copy(torsoShoulderL).applyQuaternion(torso.quaternion).add(torso.position);
      shR.copy(torsoShoulderR).applyQuaternion(torso.quaternion).add(torso.position);
      const leftTwist = tg.L === REACH.hand ? 0.35 : tg.L === REACH.sig ? stalkSig.rotation.z : 0;
      const rightTwist = tg.R === REACH.wiper ? -stalkWip.rotation.z : tg.R === REACH.ign ? ignKey.rotation.z : 0;
      const separation = handR.position.x - handL.position.x;
      // 交叉中途反打時保持兩臂的上下順序，等手臂分開再切換。
      if (separation <= -0.12 && speed > 0.05) overRight = wheelSpeed > 0 ? 1 : 0;
      const crossing = THREE.MathUtils.smoothstep(separation, -0.12, 0.12)
        * (1 - leftReach) * (1 - rightReach);
      bendArm(0, shL, fistL, 1, leftReach, leftTwist * rch.L, dt, crossing * (1 - overRight));
      bendArm(1, shR, fistR, -1, rightReach, rightTwist * rch.R, dt, crossing * overRight);
      sleevePos.needsUpdate = true;
      sleeveNormal.needsUpdate = true;
      handPoseReady = true;
      // 腳：右腳踩油門或煞車、左腳踩離合器；沒踩的時候放在踏板旁邊
      const kf = Math.min(1, dt * 14), rp = inp.brake > 0.08 ? pedals[1] : inp.gas > 0.05 ? pedals[2] : null, lp = inp.clutch > 0.3 ? pedals[0] : null;
      if (rp) onPedal(rp); else { tp.copy(P.restR); tq.copy(Q0); } footR.position.lerp(tp, kf); footR.quaternion.slerp(tq, kf);
      if (lp) onPedal(lp); else { tp.copy(P.restL); tq.copy(Q0); } footL.position.lerp(tp, kf); footL.quaternion.slerp(tq, kf);
      // 腳：大腿水平往前、膝蓋固定在腳踏板上方；沒踩時腳放在踏板後面，小腿是彎的往後斜，踩下去腳往前往下，小腿才慢慢變直
      kneeR.set(hipR.x, hipR.y + 0.03, hipR.z + 0.2); kneeL.set(hipL.x, hipL.y + 0.03, hipL.z + 0.2);   /* 2026-12-01 使用者：沒踩踏板時小腿要垂直（大腿太長）。大腿縮短，膝蓋在踏板後面、正好在休息的腳踝上方；踩踏板時小腿往前斜，長度跟垂直時差不多 */
      aim(legR, hipR, kneeR); aim(shinR, kneeR, ankle(footR, ankR)); aim(legL, hipL, kneeL); aim(shinL, kneeL, ankle(footL, ankL));
      // 身體與頭：轉彎時往轉的方向、倒車時往後看
      head.rotation.y = -b.steerFrac * 0.5 + (gear === 'R' ? 0.9 : 0);
    };
    // 將駕駛座 動態零件打包成單一 SkinnedMesh；袖子的頂點逐格變形，另畫。
    cabGrp.updateMatrixWorld(true);
    const invCab = new THREE.Matrix4().copy(cabGrp.matrixWorld).invert(), relM = new THREE.Matrix4();
    const sPos = [], sNor = [], sCol = [], sIdx = [], sWt = [], rmList = [];
    for (let bi = 0; bi < skinBones.length; bi++) {
      const bone = skinBones[bi];
      bone.traverse((o) => {
        if (!o.isMesh) return;
        const g = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone();
        relM.multiplyMatrices(invCab, o.matrixWorld);
        g.applyMatrix4(relM);
        if (!g.attributes.normal) g.computeVertexNormals();
        const pa = g.attributes.position.array, na = g.attributes.normal.array, src = o.material.vertexColors ? g.attributes.color : null;
        const mc = o.material.color, n = g.attributes.position.count;
        for (let i = 0; i < n; i++) {
          const i3 = i * 3;
          sPos.push(pa[i3], pa[i3 + 1], pa[i3 + 2]);
          sNor.push(na[i3], na[i3 + 1], na[i3 + 2]);
          sCol.push((src ? src.getX(i) : 1) * mc.r, (src ? src.getY(i) : 1) * mc.g, (src ? src.getZ(i) : 1) * mc.b);
          sIdx.push(bi, 0, 0, 0);
          sWt.push(1, 0, 0, 0);
        }
        g.dispose();
        rmList.push(o);
      });
    }
    for (const o of rmList) o.parent.remove(o);
    const sGeo = new THREE.BufferGeometry();
    sGeo.setAttribute('position', new THREE.Float32BufferAttribute(sPos, 3));
    sGeo.setAttribute('normal', new THREE.Float32BufferAttribute(sNor, 3));
    sGeo.setAttribute('color', new THREE.Float32BufferAttribute(sCol, 3));
    sGeo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(sIdx, 4));
    sGeo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(sWt, 4));
    const cabSkin = new THREE.SkinnedMesh(indexGeometry(sGeo), cabSkinMat);
    cabSkin.frustumCulled = false;
    cabGrp.add(cabSkin);
    cabSkin.bind(new THREE.Skeleton(skinBones));
  }
  /* 車身外面不會動的零件依材質合併（包含車殼、後照鏡支架與鏡殼、靜態玻璃、前後路線牌、燈具、駕駛座靜態座台），
     前輪（轉向）、雨刷、後照鏡即時鏡面、車門、影子、乘客（drawRange）、司機 SkinnedMesh 都不併。
     燈的材質（煞車、倒車、方向燈）會變色，同材質的併在一起照樣會變 */
  {
    const rearSet = new Set(rearWheels), staticSet = new Set(cabStatics);
    mergeStatic(axles, (o) => rearSet.has(o.parent));   // 後輪跟著車軸，抵銷車身側傾。
    const liveMir = new Set([mirrors.L, mirrors.R, mirrors.C].filter(Boolean));
    const isUnderMir = (o) => { for (let p = o; p && p !== ext; p = p.parent) if (p === mirGrp) return true; return false; };
    mergeStatic(ext, (o) => {
      if (o === busLampMesh || o.name === 'shadow' || liveMir.has(o) || o.geometry.drawRange.count !== Infinity) return false;
      if (o.parent === ext && !o.children.length) return true;
      if (staticSet.has(o)) return true;
      if (isUnderMir(o) && o.material.isMeshLambertMaterial) return true;
      return false;
    });
  }
  mesh.rotation.order = 'YXZ';   // 先轉朝向，再依坡度抬頭
  (opts.parent ?? scene).add(mesh);
  if (opts.noCabin) cabin.visible = false;
  const eyeY = 2.3 + seatLift - CDROP;
  cabin.position.y = -CDROP;   // 調高眼睛時，駕駛艙仍留在原來的車身位置。
  const zfOut = zf;
  return { layout: FP, checkLayout, mesh, ext, doorRoot, cabin, brakeMat, reverseMat, sigMat, doorMeshes, setDoorT, setWiperActive, frontWheels, axles, wipers, steeringWheel, extWheel, pedals, pax, setPax, mirrors, mirrorViews, zf: zfOut, animDriver, resetDriverGrip, setSign: drawSign, eyeY, cabGrp, extPivot };
}