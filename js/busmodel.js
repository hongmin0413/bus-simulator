// 公車車身模型（駕訓班教練車與市區公車共用；也給場地裡停著的別台大客車用）
import { busSeatBelt } from './vehicle-model.js';
import { THREE, scene, boxGeo, vcMat, lambert, basic, prismGeo, person, passengerGeo, seatOnly, mergeStatic, indexGeometry } from './world.js';
import { turn, stander, limbGeo } from './passengers.js';
import { glowing, onEnvironment, env } from './environment.js';
import { passengerGear } from './rain-gear.js';

// 兩台車：城市關卡的 12 公尺市區公車，與駕訓班關卡專用的教練車。各自一個 rig，換關卡時切換（setBusModel）
// 城市公車取甲類大客車（12 公尺級市區公車）常見的數值：長 12、寬 2.5、高約 3.5（含車頂冷氣）、軸距 6、前懸 2.7、後懸 3.3 公尺
// 駕訓班使用 36 座教練車，車長 10.2 公尺，軸距 5 公尺。
// 原點在後軸中心。區域 +z 為車頭，+x 為左側（駕駛座），-x 為右側（車門）。zr / zf 是車尾與車頭的 z 座標
export const CITY = { zr: -3.3, zf: 8.7, wb: 6, sign: '2 市區環線', paint: 0xf5f5f0, stripe: 0xf4f4f0, band: 0xee7a22, skirt: 0xee7a22, citySeat: 0x2f55a0 };
export const SCHOOL_BUS = { zr: -2.9, zf: 7.3, wb: 5.0, sign: '駕訓班', paint: 0xf3b827, band: 0xf3b827, skirt: 0x137e70, roof: 0x218374, stripes: true, oneDoor: true };
import { vehicleShade } from './scenery.js';
export const PEDAL_REST = 0.8, PEDAL_TRAVEL = 0.35;
import { dressBus, drawLedGrid } from './bus-detail.js';
const DARK = 0x14171c;
const cabSkinMat = vcMat.clone();   // 骨架和靜態街景分開快取，避免每面鏡子重選著色器
const tintedCity = new THREE.MeshPhongMaterial({side:THREE.DoubleSide,color:0x163142,specular:0x59788d,transparent:true,opacity:.51,depthWrite:false});
const tintedCoach = new THREE.MeshPhongMaterial({side:THREE.DoubleSide,color:0x163142,specular:0x59788d,transparent:true,opacity:.61,depthWrite:false});
tintedCity.userData.wet = tintedCoach.userData.wet = true;   // 對外的車窗，雨天有水珠（js/wet-glass.js）
const frontWindshieldMat = new THREE.MeshPhongMaterial({color:0x6b90a3,side:THREE.DoubleSide,transparent:true,opacity:.20,depthWrite:false});
frontWindshieldMat.userData.wetParked = true;   // 玩家的前擋水珠由 rain.js 依雨刷計算；總站停放的車沒有，直接用車窗的水珠

// 獨立成函式：寫在 buildBus 裡，setPax 會連帶留住合併用的暫存陣列（約 10 MB）
function joinPassengers(geos) {
  const paxOff = [0];   // 前 k 位乘客共有幾個索引
  let total = 0; for (const g of geos) { total += g.attributes.position.count; paxOff.push(total); }
  const pg = new THREE.BufferGeometry();
  for (const name of ['position', 'normal', 'color']) {
    const all = new Float32Array(total * 3);
    geos.forEach((g, k) => all.set(g.attributes[name].array, paxOff[k] * 3));
    pg.setAttribute(name, new THREE.BufferAttribute(all, 3));
  }
  for (const g of geos) g.dispose();
  pg.userData.merged = true;
  return { pg: indexGeometry(pg), paxOff };
}
export function buildBus(spec, opts = {}) {
  const { zr, zf, wb } = spec, k = (zf - zr) / 12;
  // 將 12 公尺車身基準換算為各車型的軸距座標。
  const L = (z) => zr + (z + 3) * k;
  const mesh = new THREE.Group(), ext = new THREE.Group(), cabin = new THREE.Group();   // ext：車外看得到的部分；cabin：駕駛艙內裝
  mesh.add(ext, cabin);
  const brakeMat = new THREE.MeshBasicMaterial({color:0x741311}), reverseMat = new THREE.MeshBasicMaterial({color:0x565c62});
  const sigMat = { L: new THREE.MeshBasicMaterial({color:0x592100}), R: new THREE.MeshBasicMaterial({color:0x592100}) };
  const headBeam = basic(0x85939d), smallMat = basic(0x85939d), dashHeadMat = basic(0x687077), dashDoorMat = basic(0x687077);
  // smallMat：市區公車保險桿兩側的小燈（示寬燈），開大燈時跟著亮
  // 車側燈：開大燈時微亮，打方向燈時閃得更亮；車頂示廓燈（前橘後紅）跟大燈一起亮
  const sideMat = { L: basic(0x592100), R: basic(0x592100) }, topMat = { front: basic(0x592100), rear: basic(0x551012) };
  const lampMats = [sigMat.L, sigMat.R, brakeMat, reverseMat, headBeam, dashHeadMat, dashDoorMat, sideMat.L, sideMat.R, topMat.front, topMat.rear, smallMat];
  const frontWheels = [], wipers = [];
  const axles = new THREE.Group();
  axles.rotation.order = 'ZXY';
  ext.add(axles);

  // 固定車體共用一份頂點色網格。
  const E = [];
  // 車身、腰線帶、裙邊、側窗
  // 整台車身是空的（使用者：窗戶要透明、從窗戶看進去要有座位與人）：下半車身、車頂、腰牆、四角的柱子，窗戶另外用透明玻璃
  const zm = (zf + zr) / 2, LEN = zf - zr;
  const FL = spec.oneDoor ? 1.5 : 0.55, PLAT = spec.oneDoor ? 0 : 0.2, DY = FL + PLAT - 1.5;   // 教練車地板高 1.5 公尺，市區公車駕駛平台高 0.75 公尺。
  // 車門口（右側）：下半車身在門口那一段斷開，裡面做兩階上車階梯（使用者：車門與車身的接合處很怪）
  const doorZs = spec.oneDoor ? [zf - .8] : [L(2.6), zf - 1], dsegs = [];
  { let a = zr; for (const dz of doorZs) { dsegs.push([a, dz - 0.65]); a = dz + 0.65; } dsegs.push([a, zf]); }
  // 輪拱：側板在輪子那一段挖出半圓形的洞，輪子轉的時候才不會被車身卡住（使用者：方向盤轉動時輪子被車子卡住）。
  // 洞緣是真的圓弧（多邊形柱，不是方塊階梯）；洞裡有一圈深色的內壁加一塊背板，從洞看不到車廂裡面（使用者）
  const WHEELS = [[0, 0.546, 0.69], [wb, 0.563, 0.84]];   /* 2026-12-01 使用者：輪子跟上面的半圓差很多很怪。輪胎半徑 0.5，前輪洞原本 0.68 改 0.58（留轉向空間），後輪 0.55 */   // [輪軸 z, 洞半徑, 背板的 x]：背板要在中間地板板的外面，不然地板的綠色會從背板穿出來（後輪那一段中間地板板改窄）   /* 2026-12-01 輪距照真實大客車改窄：後輪雙胎中心 0.95、前輪 1.03，後輪背板跟著內移到 0.69 */
  const AY = 0.5, YTOP = 1.5, YBOT = 0.45;
  const outerPosts = new THREE.Group(); ext.add(outerPosts);
  const RC = 0.13, FW = 2 * (1.26 - RC), zfR = zf - RC, zrR = zr + RC;
  const SIGN_YF = spec.stripe ? 2.87 : 2.88, SIGN_YR = spec.stripe ? 2.87 : 2.88, SIGN_H = 0.38;   /* 2026-12-09 教練車 2.91 → 2.88：上緣 3.1 → 3.07 對齊車頂下緣（側窗上緣 3.075）（車頂四角是圓的，車角黑色高出車頂下緣那 3 公分從側面看得到，使用者） */   /* 2026-12-01 教練車上緣原本 3.29 伸到車頂板前緣、車角黑色只到 3.1，角上一半黑一半黃（使用者）；改成上緣 3.1 對齊車頂板下緣與車角黑色上緣 */   // 市區公車：下緣 2.68 對齊側面那條黑條、上緣 3.06 對齊上面的橘色帶（使用者：四個角對齊）   // 前後路線牌的中心高度與高度（車角圓柱面在路線牌那一段是黑色）   /* 2026-12-01 使用者：車身四個角都要圓弧。四個直角邊是半徑 RC 的 1/4 圓柱面（跟車頂、上面那條帶子的圓角一樣），側牆只做到圓角開始的地方，前後的板子寬 FW */
  // 市區公車側面最上面的黑條（2.68 起）上緣：跟車角黑色（路線牌下緣到 3.06）同高；黑條原本到 3.08，比車角高 2 公分、兩邊對不齊（2026-12-09 使用者），多出來的 3.06～3.08 改成上面車頂的顏色
  const BTOP = 3.06, topBand = (w, x, y0, y1, len, zc, dy = 0, cap = true) => [[w, BTOP - y0, len, x, (y0 + BTOP) / 2 + dy, zc, 0x14171c], ...(cap ? [[w, y1 - BTOP, len, x, (BTOP + y1) / 2 + dy, zc, spec.paint]] : [])];   /* cap：上面補車身色到 y1（第一視角的牆用）；車外不補，改由車頂往下伸到 3.06 蓋住（補的那條跟車頂差 1 公分、在車角跟橘色帶疊在一起會閃，2026-12-09 使用者） */
  const bandsY = [[YBOT, 0.75, spec.skirt, true], [0.75, 1.0, spec.stripe ?? spec.paint, false], [1.0, YTOP, spec.band, true]];   // 裙邊、車身色、腰線帶
  const xr = () => [1.19, 1.26];   // 側板 x 範圍：教練車側面是實心塊，低地板是薄牆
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
      const arcN = 56, halfN = arcN / 2;
      const yt = AY + R, cl = (z) => Math.max(z0, Math.min(z1, z));
      for (const [b0, b1, col, outer] of bandsY) {
        const lo = Math.max(b0, YBOT), hi = Math.min(b1, yt);
        if (hi - lo > 0.004) {
          const ys = [lo];
          for (let k=0;k<halfN;k++) {
            const y=AY+R*Math.sin(k*Math.PI/arcN);
            if(y>lo+1e-7 && y<hi-1e-7)ys.push(y);
          }
          ys.push(hi);
          const M=ys.length-1;
          const left = ys.map((y) => [cl(wz - hh(R, y)), y]);
          const right = ys.map((y) => [cl(wz + hh(R, y)), y]).reverse();
          // 洞口與輪拱內壁共用弧線，車身色帶的斷面由深色內壁接起來。
          poly(sx, [[z0, lo], ...left, [z0, hi]], outer, col, [1, 1 + M]);
          poly(sx, [[z1, lo], [z1, hi], ...right], outer, col, [2, 2 + M]);
          for (const pts of [left, right]) WG.push({ type: 'tunnel', pts, xa: sx * xr(outer)[1], xb: sx * lx, color: 0x08090b });
        }
        rect(sx, z0, z1, Math.max(b0, yt), b1, outer, col);
      }
      const arc = [[wz - R, YBOT], [wz - R, AY]]; for (let i = 1; i < arcN; i++) { const t = Math.PI - Math.PI * i / arcN; arc.push([wz + R * Math.cos(t), AY + R * Math.sin(t)]); } arc.push([wz + R, AY], [wz + R, YBOT]);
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
      const sb = sy - SIGN_H / 2, bands = [...bandsY.map(([b0, b1, col]) => [b0, b1, col]), [YTOP, sb, spec.paint], [sb, sy + SIGN_H / 2, spec.oneDoor ? spec.paint : 0x0b0a08], [sy + SIGN_H / 2, capTop, spec.paint]];   // 黑色只到路線牌上緣，再上去到車頂是車身色
      for (const [b0, b1, col] of bands) { if (b1 - b0 < 0.004) continue; const g0 = new THREE.CylinderGeometry(RC, RC, b1 - b0, 10, 1, true, 0, Math.PI / 2), m0 = capMat[col] ||= lambert(col, { side: THREE.DoubleSide });   /* 兩面都畫：從車外隔著車窗看到對面車角的內側時，單面的圓柱面是透明的，看起來車角斷掉（2026-12-03 使用者） */
        for (const [sx, th] of sz > 0 ? [[1, 0], [-1, -Math.PI / 2]] : [[1, Math.PI / 2], [-1, Math.PI]]) { const c = new THREE.Mesh(g0, m0); c.rotation.y = th; c.position.set(sx * (1.26 - RC), (b0 + b1) / 2, sz > 0 ? zfR : zrR); (sz > 0 && b0 >= YTOP ? outerPosts : ext).add(c); } } } }
  if (!spec.oneDoor) {   // 低地板：地板是一片薄板（中間整條、兩側各自避開輪洞），兩端是前後板
    { const [rz, rR] = WHEELS[0], a = Math.max(zr, rz - rR - 0.15), b = rz + rR + 0.15; for (const [z0, z1, w] of [[zr, a, 1.6], [a, b, 1.36], [b, zf, 1.6]]) if (z1 - z0 > 0.004) E.push([w, FL - 0.45, z1 - z0, 0, (FL + 0.45) / 2, (z0 + z1) / 2, spec.paint]); }   /* 中間地板板：後輪那一段窄一點（x 到 0.68），不伸進後輪洞 */
    E.push([FW, 1.05, 0.04, 0, 0.975, zf - 0.02, spec.band ?? spec.paint], [FW, 1.05, 0.34, 0, 0.975, zr + 0.17, spec.band ?? spec.paint]);   // 前後下半的面板（角由圓柱面補）。車頭那塊是薄板（2026-12-01 使用者：要有、高度跟兩邊橘色一樣，但只是板子、裡面不佔空間），車尾維持實心
    for (const sx of [1, -1]) for (const [a, b] of [[zr, zf]]) { let cur = a; for (const [wz, R] of WHEELS) { const z0 = Math.max(a, wz - R - 0.15), z1 = Math.min(b, wz + R + 0.15); if (z1 <= z0) continue; if (z0 > cur) E.push([0.45, FL - 0.45, z0 - cur, sx * 1.025, (FL + 0.45) / 2, (cur + z0) / 2, spec.paint]); cur = z1; } if (b > cur) E.push([0.45, FL - 0.45, b - cur, sx * 1.025, (FL + 0.45) / 2, (cur + b) / 2, spec.paint]); }
  }
  E.push(spec.stripe ? [2.51, 0.28, LEN - 0.62, 0, 3.2, zm, spec.paint, 0.12, 'y-,z-,z+'] : [2.52, 0.28, LEN, 0, 3.21, zm, spec.roof ?? spec.paint, 0.12, 'y-']   /* 教練車 2026-12-09：寬 2.5 → 2.52，側面跟車身 1.26 切齊（車門上方的板子跟車頂之間原本差 1 公分一階，使用者） */   /* 2026-12-09 市區公車：車頂下緣 3.07 → 3.06 接側面黑條上緣、寬 2.51（原本中間補一條車身色，看起來像多一條縫）；只做前後橘色帶中間那段、兩端平切接在橘色帶上（伸進橘色帶裡跟它的側面只差 5 公釐，車角會閃白，使用者）、高度跟橘色帶一樣 3.06～3.34 */ /* 2026-12-02 使用者：車頂跟車身之間某些角度看得到縫（四邊）。車頂下緣 3.10 → 3.07，蓋過側牆頂（約 3.08） */, [FW, 0.8, 0.1, 0, 1.9, zr + 0.05, spec.paint]);
  if (spec.stripe) E.push([2.52, 0.28, 0.34, 0, 3.2, zf - 0.14, spec.band, 0.13, 'x-,x+,y-'], [2.52, 0.28, 0.34, 0, 3.2, zr + 0.14, spec.band, 0.13, 'x-,x+,y-'] /* 2026-12-02 使用者：橘色下緣直接接路線牌，不要露出白色車頂（底邊改方角） */, [FW, 0.25, 0.11, 0, 0.875, zf - 0.05, spec.stripe], [FW, 0.25, 0.11, 0, 0.875, zr + 0.05, spec.stripe], [FW, 0.75, 0.1, 0, 2.675, zr + 0.05, spec.paint]);   // 前後面板下半的橘色帶；車尾上半是實心的白板（307 車尾沒有玻璃，使用者）
  for (const dz of doorZs) {
    /* 車門兩側沒有桿子（使用者 2026-12-01：市區公車、教練車都沒有） */
    E.push(...(spec.oneDoor ? [[0.05, 0.39, 1.3, -1.235, 2.875, dz, spec.paint]] : topBand(0.05, -1.235, 2.68, 3.08, 1.3, dz, 0, false)));   // 門楣與門洞同寬，兩端不覆蓋相鄰側板。
    if (spec.oneDoor) E.push([0.15, 0.03, 1.3, -1.185, 2.695, dz, spec.paint]);   /* 2026-12-09 門楣改到 2.68～2.71（門葉上緣 2.68）；市區公車不放（深色的小黑條，使用者要拿掉） */   /* 2026-12-09 教練車：門上板子下緣 2.68 → 2.65 接門葉上框，門楣改車身黃（原本黑色，使用者） */   /* 門楣：門口上緣往車內 15 公分的深色框（門葉上框到 2.65，上面到板子下緣 2.68 之間不再透空） */

    // 市區公車（低地板）：門口沒有階梯，直接走進去（使用者）
  }
  if (spec.oneDoor) for (const [sx, sz] of [[1, 1], [1, -1], [-1, -1]]) { const sb = (sz > 0 ? SIGN_YF : SIGN_YR) - SIGN_H / 2; const post = [0.15, sb - YTOP, 0.23, sx * 1.17, (YTOP + sb) / 2, sz > 0 ? zf - 0.135 : zr + 0.135, spec.paint];
    if (sz > 0) outerPosts.add(new THREE.Mesh(boxGeo([post]), vcMat));
    else E.push(post); }   /* 教練車車角內側補一根車身色的柱子：車角只是一片 1/4 圓弧，斜著看會從擋風玻璃邊緣直接看穿到側窗外面，像斷了一條縫（2026-12-03 使用者）。右前是車門，不補 */
  for (const sx of [1, -1]) {   /* 原本的方角柱與補板拿掉，四個角改成圓柱面（下面 corner caps） */   /* 上緣到頂蓋下面為止（使用者：頂到橘色頂蓋裡多一塊怪怪的） */   /* 四個角：側窗到 ±0.15 為止、角柱只有 0.1 寬，中間空了一條看得到車內（使用者 2026-12-01），補一片車身色的板子 */   /* 車角的柱子頂到車頂裡面，不留縫（使用者圈的：車頂圓角跟柱子之間斷掉） */ if (!spec.oneDoor) continue; if (sx > 0) E.push([0.06, 0.55, LEN - 2 * RC, 1.22, 1.78, zm, spec.paint]); else for (const [a, b2] of dsegs) { const a1 = Math.max(a, zrR), b1 = Math.min(b2, zfR); if (b1 - a1 > 0.004) E.push([0.06, 0.55, b1 - a1, -1.22, 1.78, (a1 + b1) / 2, spec.paint]); } }   // 右側的腰牆在門口那一段斷開（使用者：開門時有東西卡在那）
  const seatLift = 0.09, seatZ = zf - 1.22;
  E.push(...seatOnly(0.8, 1.7 + DY + seatLift, seatZ),
    [0.29, 0.2 + seatLift, 0.32, 0.8, 1.6 + DY + seatLift / 2, seatZ, DARK, 0.025]);
  if (PLAT) E.push([1.15, PLAT, 1.85, 0.68, FL + PLAT / 2, zf - 1.03, 0x5d646e, 0.02]);   // 駕駛平台（低地板公車：駕駛座那一區比乘客地板高）
  // 座位：左右各兩個雙人座，從司機後面一路排到車尾（中門那一側留出門口）

  for (const z of [-2.2, -0.7, 0.8, 3.9, 5.4, 6.9]) { const wy = spec.oneDoor ? 2.55 : 2.09, wh = spec.oneDoor ? 1.05 : 1.18;   /* 市區公車窗柱只到上面黑條下緣 2.68（同一個面會閃） */ E.push([0.03, wh, 0.12, 1.245, wy, L(z), spec.paint]); if (!doorZs.some((dz) => Math.abs(L(z) - dz) < 1.0)) E.push([0.03, wh, 0.12, -1.245, wy, L(z), spec.paint]); }   /* 2026-12-02 窗柱外緣 1.28 → 1.26，跟車身、上面黑條同一個面（不然柱子凸出黑條） */   // 門口那一段（右側）不立窗柱，開門時才不會有一根柱子擋在那（使用者）
  // 車頭：擋風玻璃、頭燈之間的飾板、保險桿、車牌

  // 車尾：後窗、引擎散熱格柵、保險桿、車牌

  // 車頂：冷氣機與逃生口
  if (!spec.oneDoor) E.push([1.8, 0.14, 3.2, 0, 3.42, L(1.4), 0xe8ecef, 0.06, 'y-'], [0.8, 0.06, 0.8, 0, 3.38, L(5.6), 0xdfe5e8]);
  // 後照鏡位置照使用者給的教練車照片（images/driving-school/bus/1）：
  const mirrors = {}, mirrorViews = {};
  const cv = document.createElement('canvas');
  cv.width = 512; cv.height = 96;
  const g = cv.getContext('2d');
  const signTex = new THREE.CanvasTexture(cv);
  signTex.colorSpace = THREE.SRGBColorSpace;
  signTex.anisotropy = 4;
  const drawSign = (txt) => {
    // 直接在貼圖解析度排字，長站名只壓縮寬度，保留筆畫高度。
    const [, num = '', route] = txt.match(/^(?:(\S+)\s+)?(.*)$/);
    g.fillStyle = '#080907';
    g.fillRect(0, 0, cv.width, cv.height);
    g.font = 'bold 100px "Microsoft JhengHei", "Noto Sans TC", sans-serif';
    const gap = num ? 16 : 0;
    // 號碼略高，短站名保留自然比例，長站名才縮排。
    const numberWidth = num ? Math.min(104, g.measureText(num).width * 0.81) : 0;
    const routeWidth = Math.min(cv.width - 32 - gap - numberWidth, g.measureText(route).width * 0.59);
    const x = (cv.width - numberWidth - gap - routeWidth) / 2;
    function line(text, left, width, height, color) {
      if (!text) return;
      const m = g.measureText(text);
      g.save();
      g.translate(left, cv.height / 2);
      g.scale(width / m.width, height / (m.actualBoundingBoxAscent + m.actualBoundingBoxDescent));
      g.fillStyle = color;
      g.fillText(text, 0, (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2);
      g.restore();
    }
    line(num, x, numberWidth, 60, '#ff4925');
    line(route, x + numberWidth + gap, routeWidth, 51, '#ffbc36');
    if (spec.stripe && txt) drawLedGrid(g, cv.width, cv.height);
    signTex.needsUpdate = true;
  };
  drawSign(spec.sign);
  // 路線牌（前後黑色、有號碼與站名的那片）：四個角是圓弧（跟車頂邊一樣半徑 0.12，使用者：直角看起來怪），寬度跟原本一樣貼齊左右兩邊
  const signMat = glowing(basic(0xffffff, { map: signTex, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 }));   /* 路線牌兩端壓在車角圓柱面上 1.5 公分、只差約 4 毫米，遠看深度分不清會閃黑（2026-12-09 使用者）：深度往前偏，固定畫在車角前面 */
  const tinted = spec.oneDoor ? tintedCoach : tintedCity;
  const WY = spec.oneDoor ? 2.55 : 2.29, WH = spec.oneDoor ? 1.05 : 1.58, E2 = [];   // 側窗的高度位置：低地板的窗從 1.5 開始往上
  // 市區公車：側窗最上面一條（2.68～3.08，跟車門上方的黑板子同高）是黑色板子，兩側都是；前門前面到車角那一小段整段是黑板子（2026-12-01 使用者圈的）
  const WT = spec.oneDoor ? WY + WH / 2 : 2.68, GH = WT - (WY - WH / 2), GY = (WT + WY - WH / 2) / 2, WTOP = WY + WH / 2;
  if (!spec.oneDoor) { E2.push(...topBand(0.03, 1.245, WT, WTOP, LEN - 2 * RC, zm, 0, false));   /* 2026-12-02 外緣 1.285 → 1.26，跟車角圓柱面、車門上方黑板子、下面車身同一個面（使用者：黑色區塊跟旁邊沒對齊） */ for (const [sa, sb] of dsegs) { const a0 = Math.max(sa, zrR), b0 = Math.min(sb, zfR); if (b0 - a0 < 0.1) continue; const front = sb >= zf - 1e-6 && sa > zf - 1.2; E2.push(...topBand(0.03, -1.245, WT, WTOP, b0 - a0, (a0 + b0) / 2, 0, false));   /* 右側（車門那側）分段的黑條也不補車身色條（2026-12-09 使用者：右前角還在閃白） */ if (front) E2.push([0.03, WT - (WY - WH / 2), b0 - a0, -1.245, (WT + WY - WH / 2) / 2, (a0 + b0) / 2, spec.paint]);   /* 前門前面那一小段：上緣黑條、下面是白色（使用者） */ } ext.add(new THREE.Mesh(boxGeo(E2), vcMat)); }
  { const sideGl = new THREE.PlaneGeometry(LEN - 2 * RC, GH);
    { const g2 = new THREE.Mesh(sideGl, tinted); g2.position.set(1.265, GY, zm); g2.rotation.y = Math.PI / 2; g2.renderOrder = 2; ext.add(g2); }   // 左側（駕駛側）整片
    for (const [sa, sb] of dsegs) { const a0 = Math.max(sa, zrR), b0 = Math.min(sb, zfR); if (b0 - a0 < 0.1 || (!spec.oneDoor && sb >= zf - 1e-6 && sa > zf - 1.2)) continue; const g2 = new THREE.Mesh(new THREE.PlaneGeometry(b0 - a0, GH), tinted); g2.position.set(-1.265, GY, (a0 + b0) / 2); g2.rotation.y = -Math.PI / 2; g2.renderOrder = 2; ext.add(g2); }   // 右側（車門側）門口那一段不放玻璃（使用者：車門打開後不該有玻璃感）；門本身有自己的小窗
    if (!spec.stripe) { const rt = 3.05, rg = new THREE.Mesh(new THREE.PlaneGeometry(FW, rt - 2.245), tinted); rg.position.set(0, (rt + 2.245) / 2, zr - 0.01);   /* 2026-12-01 寬到車角、上緣到路線牌下緣（原本 2.3 寬、疊在路線牌前面，角上多一條亮邊，使用者） */ rg.rotation.y = Math.PI; rg.renderOrder = 2; ext.add(rg); } }
  const glassTop = spec.oneDoor ? 3.065 : SIGN_YF - SIGN_H / 2;
  { const gb = 1.493, gt = glassTop, gl = new THREE.Mesh(new THREE.PlaneGeometry(FW, gt - gb), frontWindshieldMat); gl.position.set(0, (gt + gb) / 2, zf + 0.02);   /* 2026-12-01 寬 FW（到車角圓弧）、上緣到路線牌下緣：原本 2.3 寬、疊在路線牌前面，角上多出一條亮邊（使用者：沒有完全貼齊） */   /* 擋風玻璃下緣 1.55（車頭面板上緣 1.5） */ gl.renderOrder = 2; outerPosts.add(gl); }   // 透明的擋風玻璃
  // 前門在前輪前方（前懸），中門在兩軸之間
  const doorRoot = new THREE.Group(); mesh.add(doorRoot);

  const wheelGeo = new THREE.CylinderGeometry(0.5, 0.5, 0.32, 40);
  wheelGeo.rotateZ(Math.PI / 2);
  const tyre = lambert(0x17181a);
  // 輪胎略凸出車身，加上淺色輪圈與深色輪拱，後照鏡裡才認得出前後輪。後軸是雙輪，所以比較寬
  const hubGeo = new THREE.CylinderGeometry(0.29, 0.29, 0.36, 10);
  hubGeo.rotateZ(Math.PI / 2);
  const hub = lambert(0xc9ced6);
  const wheels = [];
  for (const z of [0, wb]) for (const s of [-1, 1]) {
    const w = new THREE.Group();
    w.rotation.order = "YXZ";
    w.add(new THREE.Mesh(wheelGeo, tyre), new THREE.Mesh(hubGeo, hub));
    mergeStatic(w);
    if (!z) w.children.forEach(o => o.scale.x = 1.5);
    w.position.set(s * (z ? 1.03 : 0.95), 0.5, z);   /* 2026-12-01 輪距照真實大客車（前輪距約 2.05、後輪雙胎中心距約 1.9）：前 ±1.03、後 ±0.95（雙胎寬約 0.48），教練車與市區公車一樣 */   // 後輪（雙輪）內側面要在輪洞背板（x 0.84）外面，不然輪胎會穿進車廂、從窗戶看到「對面的輪子」（使用者）   // 前輪往外 0.07，轉方向時輪軸蓋（亮色圓盤）才不會一半鑽進車牆裡、看起來被切掉（使用者：方向盤轉的時候有黑區塊）
    axles.add(w);
    if (z) frontWheels.push(w);
    wheels.push(w);
  }
  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(3.6, 14.2 * k), vehicleShade);
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.set(0, 0.04, L(3));
  shadow.name = 'shadow';   // 後照鏡畫面不畫它（view.js 用名字找）
  ext.add(shadow);
  ext.add(new THREE.Mesh(boxGeo(E), vcMat));
  const extPivot = new THREE.Group(), extWheel = new THREE.Group();
  const cabGrp = new THREE.Group(); cabGrp.position.y = DY; ext.add(cabGrp);   // 司機、方向盤、踏板、排檔桿跟著地板高度一起降（低地板）
  extPivot.position.set(0.8, 2.144, zf - 0.75); extPivot.rotation.x = 1.0;   // 提高輪框並往前移，輪框靠駕駛的一側留出空間。
  const extColMesh = new THREE.Mesh(boxGeo([[0.1, 0.1, 0.55, 0, 0, 0.28, DARK]]), vcMat);
  extPivot.add(extColMesh);
  const extRimRadius = 0.28;
  extPivot.add(extWheel); cabGrp.add(extPivot);
  // 踏板（離合器、煞車、油門，由左到右；使用者）：車外看得到，踩下去會動
  const pedals = [[1.07, 0.15, 0.24], [0.8, 0.26, 0.26], [0.52, 0.1, 0.3]].map(([x, pw, ph]) => {
    const p = new THREE.Group(); p.position.set(x, 1.5, zf - 0.74); p.rotation.x = PEDAL_REST; p.userData.h = ph;
    p.add(new THREE.Mesh(boxGeo([[pw, ph, 0.03, 0, ph / 2, 0, 0x2a2e35]]), vcMat));
    cabGrp.add(p); return p;
  });
  // 排檔桿（駕駛右手邊的地板）：桿子依檔位在 H 型的位置傾斜，換檔時跟著動
  const shifter = new THREE.Group(); shifter.position.set(0.42, 1.52, zf - 1.1); cabGrp.add(shifter);
  const cabStatics = [extColMesh];
  { const sb = new THREE.Mesh(boxGeo([[0.18, 0.06, 0.18, 0.42, 1.53, zf - 1.1, 0x14171c, 0.03]]), vcMat); cabGrp.add(sb); cabStatics.push(sb); }   // 排檔座
  // 儀表台旁真的有的控制桿與開關（使用者：手去按按鈕時不能是空點）：左手方向燈撥桿與手煞車桿，右手雨刷撥桿、雙黃燈、車門開關、發動鑰匙。按到的時候會動
  const pv = (x, y, z) => { const g0 = new THREE.Group(); g0.position.set(x, y, z); cabGrp.add(g0); return g0; };
  const cbox = (g0, w, h, d, x, y, z, col, rr = 0) => { const q = new THREE.Mesh(boxGeo([[w, h, d, x, y, z, col, rr]]), vcMat); g0.add(q); return q; };
  // 兩支撥桿跟方向盤同一個斜面，從轉向柱伸到輪框正後方，握著方向盤的手伸指就撥得到（#35）
  const STALK_TILT = 0.4, stalk = (side) => { const g0 = pv(0, 0, 0); g0.position.set(side * 0.05, 0, 0.075).applyEuler(extPivot.rotation).add(extPivot.position); g0.rotation.x = extPivot.rotation.x; return g0; };
  const stalkBox = (g0, side, ...b) => { cbox(g0, ...b).rotation.z = side * STALK_TILT; };
  const stalkSig = stalk(1); stalkBox(stalkSig, 1, 0.23, 0.028, 0.028, 0.115, 0, 0, 0x14171c, 0.012); stalkBox(stalkSig, 1, 0.07, 0.042, 0.042, 0.215, 0, 0, 0x2a2e35, 0.018);   // 方向燈撥桿（從方向盤轉向柱伸向左側）
  const stalkWip = stalk(-1);   // 朝車頭看時，x 較小的一側是駕駛右手邊。
  stalkBox(stalkWip, -1, 0.23, 0.028, 0.028, -0.115, 0, 0, 0x14171c, 0.012);
  stalkBox(stalkWip, -1, 0.075, 0.046, 0.042, -0.215, 0, 0, 0x2a2e35, 0.018);   // 整支雨刷撥桿下扳至作動位置。
  const leverHand = pv(1.15, 1.5, zf - 0.85); cbox(leverHand, 0.04, 0.32, 0.04, 0, 0.16, 0, 0x2a2e35, 0.015); cbox(leverHand, 0.08, 0.07, 0.07, 0, 0.34, 0, 0x8a1c1c, 0.03);   // 手煞車桿（從地板立起來，在方向燈撥桿下面一點、左手邊）
  const lightSwitch = new THREE.Group();
  const hazBtn = new THREE.Group(), doorSw = new THREE.Group(), ignKey = new THREE.Group();
  const grip = (parent, x, y, z) => { const point = new THREE.Object3D(); point.position.set(x, y, z); parent.add(point); return point; };
  const sigAngle = Math.PI / 12, wipAngle = Math.PI / 12;
  const brakeForward = Math.PI / 10, brakeBack = -Math.PI / 4;
  leverHand.rotation.x = brakeBack;   // 車輛停放時先顯示拉起。
  let keyA = 0;
  // 司機（只有開的那台有）：身體、頭、手、腳都會動——手握方向盤跟著轉、換檔時右手去握排檔桿、腳踩哪個踏板就放在哪個踏板上、轉彎與倒車時頭會轉
  let animDriver = () => {}, resetDriverGrip = () => {};
  const skinBones = [extWheel, ...pedals, shifter, stalkSig, stalkWip, leverHand];
  if (opts.driver !== false) {
    const drv = new THREE.Group(); cabGrp.add(drv);
    const part = (w, h, d, col, x, y, z, rr = 0) => { const g0 = new THREE.Group(); g0.position.set(x, y, z); g0.add(new THREE.Mesh(boxGeo([[w, h, d, 0, 0, 0, col, rr]]), vcMat)); drv.add(g0); return g0; };
    const limb = (w, col) => { const g0 = new THREE.Group(); g0.add(new THREE.Mesh(boxGeo([[w, w, 1, 0, 0, 0.5, col, w * 0.45]]), vcMat)); drv.add(g0); return g0; };   // 手腳圓角（跟行人一樣）
    const torso = part(0.44, 0.6, 0.26, 0x3b5b8c, 0.8, 2.1 + seatLift, seatZ, 0.1), head = part(0.24, 0.26, 0.24, 0xe0b48f, 0.8, 2.56 + seatLift, seatZ, 0.12);
    torso.add(new THREE.Mesh(busSeatBelt(), vcMat));
    torso.add(new THREE.Mesh(boxGeo([[0.124,0.127,0.128,0,0.318,0,0xe0b48f,0.039],[0.178,0.049,0.17,0,0.29,0,0x30486d,0.024]]),vcMat));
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
    // 前掌落在煞車右側，腳跟落在油門左側。兩點隨各自的踏板轉動。
    const toe = new THREE.Vector3(), heel = new THREE.Vector3(), sole = new THREE.Vector3();
    const forward = new THREE.Vector3(), lateral = new THREE.Vector3(), footBasis = new THREE.Matrix4();
    const heelToe = () => {
      const brake = pedals[1], gas = pedals[2];
      toe.set(-.092, .181, -.015).applyQuaternion(brake.quaternion).add(brake.position);
      heel.set(.028, .084, -.015).applyQuaternion(gas.quaternion).add(gas.position);
      forward.subVectors(toe, heel).normalize();
      const tilt = (brake.rotation.x + gas.rotation.x) / 2;
      sole.set(0, Math.sin(tilt), -Math.cos(tilt));
      lateral.crossVectors(sole, forward).normalize();
      sole.crossVectors(forward, lateral);
      tq.setFromRotationMatrix(footBasis.makeBasis(lateral, sole, forward));
      tp.lerpVectors(heel, toe, .5).addScaledVector(sole, .04);
    };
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
      down.set(side * (0.42 + 0.3 * over), -1 + 0.6 * over, -0.18 - 0.2 * over);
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
    const toLocal = (obj) => {
      w.set(0, 0, 0);
      let cur = obj;
      while (cur && cur !== cabGrp && cur !== ext) {
        if (cur.matrixAutoUpdate) cur.updateMatrix();
        w.applyMatrix4(cur.matrix);
        cur = cur.parent;
      }
      if (cur === ext) w.y -= cabGrp.position.y;
      return w;
    };
    // 交叉換手（角度以駕駛視角從盤面左側往上算）。往右轉時左手推過頂端，右手跨過左手臂接手往下拉；往左轉鏡像。
    // 方向盤每轉 CYCLE 度兩手各換一次，左右各三圈剛好是五個循環，所以打到底和回正時手都正好在定位，不會停了還多換一次。
    // hold 是握著的是第幾個循環的位置；swing 是換手進度，跟著方向盤走，轉得慢或停住時在 SWING 秒內完成。
    const LOOK_ON = .1, LOOK_OFF = .025;   // 方向盤轉過 108 度開始看後照鏡，回到 27 度內看回前方
    let lookSide = 0;
    const DEG = Math.PI / 180, CYCLE = 216, SWING = .17;
    // 換手區間 [開始, 結束, 慢轉時往外的觸發角, 慢轉時往回的觸發角]。第一次較晚換，70 度以內兩手都不離開方向盤。
    const PULL = [[70, 155, 105, 90], [22, 110, 102, 88]], PUSH = [[150, 232, 126, 111], [110, 194, 128, 114]];
    const makeGrip = (point, home, right) => ({ point, right, home: home / DEG, min: right ? 45 : -25, max: right ? 205 : 135, a: home / DEG, hold: 0, from: 0, swing: -1, lift: 0 });
    const left = makeGrip(handL, .5, false), right = makeGrip(handR, Math.PI - .5, true);
    let overRight = .5, lastWheel = 0, turnDir = 0;
    resetDriverGrip = () => {
      for (const hand of [left, right]) { hand.a = hand.home; hand.hold = hand.lift = 0; hand.swing = -1; }
      overRight = .5; lastWheel = extWheel.rotation.z / DEG; turnDir = lookSide = 0;
      head.rotation.set(0, 0, 0, 'YXZ');
      handPoseReady = false;
      shiftT = shiftReach = rch.L = rch.R = 0;
      lastGear = 'N';
    };
    const gripAngle = (hand, hold, wheel) => Math.max(hand.min, Math.min(hand.max, hand.home + wheel - hold * CYCLE));
    let swingSpan = 88;
    // 照目前角度與轉動方向，這隻手該握在第幾個循環
    const wantedHold = (hand, hold, wheel, dir, speed) => {
      for (let n = 0; n < 6; n++) {
        const edge = dir > 0 ? hold : hold - 1, out = edge >= 0, turn = out ? edge : -edge - 1;   // 往左轉時用另一隻手的區間
        const [start, end, slowOut, slowIn] = (hand.right === out ? PULL : PUSH)[Math.min(turn, 1)];
        const at = Math.abs(wheel) * ((wheel >= 0) === out ? 1 : -1) - turn * CYCLE, lead = speed * SWING;
        const cross = (dir > 0) === out ? at >= Math.max(Math.min(start, slowOut), Math.min(slowOut, end - lead)) : at <= Math.min(Math.max(end, slowIn), Math.max(slowIn, start + lead));
        if (!cross) break;
        swingSpan = end - start;
        hold += dir;
      }
      return hold;
    };
    // 方向盤停住就不再開始換手，已經在換的做完
    const updateGrips = (leftReach, rightReach, dt) => {
      const wheel = extWheel.rotation.z / DEG, turn = wheel - lastWheel, speed = dt > 0 ? Math.abs(turn) / dt : 0;
      lastWheel = wheel;
      if (Math.abs(turn) > 1e-4) turnDir = Math.sign(turn);
      for (const hand of [left, right]) {
        const other = hand === left ? right : left, away = (hand === left ? leftReach : rightReach) > .1;
        if (turnDir && (away || (Math.abs(turn) > 1e-4 && hand.swing < 0 && (other.swing < 0 || other.swing > .8)))) {
          const hold = wantedHold(hand, hand.hold, wheel, turnDir, speed);
          if (hold !== hand.hold) {
            hand.from = hand.hold; hand.hold = hold;
            hand.swing = away ? -1 : 0; hand.span = swingSpan;
          }
        }
        let goal = gripAngle(hand, hand.hold, wheel);
        hand.lift = 0;
        if (away) hand.swing = -1;
        else if (hand.swing >= 0) {
          const t = hand.swing = Math.min(1, hand.swing + Math.max(dt / SWING, Math.abs(turn) / hand.span));
          const ease = t - .35 * Math.sin(2 * Math.PI * t) / (2 * Math.PI), old = gripAngle(hand, hand.from, wheel);
          goal = old + (goal - old) * ease;
          hand.lift = Math.sin(Math.PI * t) ** 2;
          if (t === 1) hand.swing = -1;
        }
        // 手機甩得比手快時，讓輪圈滑過手掌
        hand.a += Math.max(-2000 * dt, Math.min(2000 * dt, goal - hand.a));
        const radius = extRimRadius - .03 * hand.lift, angle = hand.a * DEG;
        hand.point.position.set(radius * Math.cos(angle), radius * Math.sin(angle), -.038 - .11 * hand.lift);
      }
    };
    const hornPad = grip(extPivot, -0.02, 0, -0.09), shiftGrip = grip(shifter, 0, .468, .026);   // 掌心從上面蓋住圓球（球心高 .429、半徑 .048）
    hornPad.name = 'driver-horn-contact'; shiftGrip.name = 'driver-shift-grip';
    const hl = new THREE.Vector3(), hr = new THREE.Vector3(), handOffset = new THREE.Vector3();
    const followHand = (fist, goal, dt) => {
      const distance = fist.position.distanceTo(goal);
      const blend = Math.min(1, dt * 26, dt * 2.8 / Math.max(distance, 1e-6));
      fist.position.lerp(goal, handPoseReady ? blend : 1);
    };
    const REACH = {
      sig: grip(stalkSig, 0, 0, 0), hand: grip(leverHand, 0, 0.34, -0.025),
      horn: hornPad, wiper: grip(stalkWip, 0, 0, 0),
      headlights: grip(lightSwitch, 0, 0, .06),
      hazard: grip(hazBtn, 0, 0, .063),
      door: grip(doorSw, 0, 0, .06), ign: grip(ignKey, 0, 0, .059),
    };
    // 撥桿的手在撥動方向的反側：往下撥時手在桿子上面，往上撥時在下面，開和關剛好相反
    const STALK_COS = Math.cos(STALK_TILT), STALK_SIN = Math.sin(STALK_TILT);
    const placeFlick = (point, side, push) => { point.position.set(side * (.222 * STALK_COS + push * .052 * STALK_SIN), .222 * STALK_SIN - push * .052 * STALK_COS, -.045); };
    const FLICK = { sig: [stalkSig, 1, 1], wiper: [stalkWip, -1, 1] };
    const rch = { L: 0, R: 0 }, tg = { L: null, R: null }, lastSleeve = new Float64Array(18);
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
      for (const key in FLICK) {
        const f = FLICK[key], move = (key === 'sig' ? signalAngle : b.wiper ? wipAngle : 0) - f[0].rotation.z;
        if (Math.abs(move) > .02) f[2] = Math.sign(move) * f[1];   // 1：桿頭往上，−1：往下
        placeFlick(REACH[key], f[1], f[2]);
      }
      stalkSig.rotation.z += (signalAngle - stalkSig.rotation.z) * Math.min(1, dt * 16) * approach('sig');
      stalkWip.rotation.z += ((b.wiper ? wipAngle : 0) - stalkWip.rotation.z) * Math.min(1, dt * 16) * approach('wiper');
      leverHand.rotation.x += ((b.hand ? brakeBack : brakeForward) - leverHand.rotation.x) * Math.min(1, dt * 14) * approach('hand');
      doorSw.rotation.x += ((b.doors ? .19 : -.19) - doorSw.rotation.x) * Math.min(1, dt * 14) * approach('door');
      const pressing = reaching && reach.key === 'headlights' && approach('headlights');
      lightSwitch.position.z += ((pressing ? .036 : .044) - lightSwitch.position.z) * Math.min(1, dt * 18);
      hazBtn.position.z += ((b.hazard ? .029 : .037) - hazBtn.position.z) * Math.min(1, dt * 12) * approach('hazard');
      const turning = reaching && reach.key === 'ign' && approach('ign') ? 1 : 0;
      keyA += (turning - keyA) * Math.min(1, dt * 9);
      ignKey.rotation.z = -0.95 * (reach?.dir ?? 1) * keyA;
      shiftReach += ((shiftT > 0 ? 1 : 0) - shiftReach) * Math.min(1, dt * 15);
      const leftReach = rch.L, rightReach = 1 - (1 - rch.R) * (1 - shiftReach);
      const speed = Math.abs(wheelSpeed);
      updateGrips(leftReach, rightReach, dt);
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
        handOffset.set(0, 0, (target === REACH.sig || target === REACH.wiper ? -0.02 : -0.10) * Math.sin(Math.PI * amount)).applyQuaternion(extPivot.quaternion);
        hand.add(handOffset);
      }
      if (rch.L > 0.005) followHand(fistL, hl, dt); else fistL.position.copy(hl);
      if (rch.R > 0.005 || shiftReach > 0.005) followHand(fistR, hr, dt); else fistR.position.copy(hr);
      torso.rotation.z = b.steerFrac * -0.08;
      torso.rotation.x = -Math.max(-0.1, Math.min(0.1, (inp.brake - inp.gas) * 0.1));
      const reachOut = (shoulder, fist) => { const d = shoulder.distanceTo(fist.position); shoulder.lerp(fist.position, Math.min(.07, Math.max(0, d - .56)) / d); };   // 手伸遠時肩膀跟著往前送，手臂不會打直
      shL.copy(torsoShoulderL).applyQuaternion(torso.quaternion).add(torso.position);
      shR.copy(torsoShoulderR).applyQuaternion(torso.quaternion).add(torso.position);
      reachOut(shL, fistL); reachOut(shR, fistR);
      const leftTwist = tg.L === REACH.hand ? 0.35 : tg.L === REACH.sig ? stalkSig.rotation.z : 0;
      const rightTwist = tg.R === REACH.wiper ? -stalkWip.rotation.z : tg.R === REACH.ign ? ignKey.rotation.z : 0;
      const separation = handR.position.x - handL.position.x;
      // 交叉中途反打時保持兩臂的上下順序，等手臂分開再切換。
      if (separation <= -.12 && speed > .05) overRight = wheelSpeed > 0 ? 1 : 0;
      const crossing = THREE.MathUtils.smoothstep(separation, -0.12, 0.12)
        * (1 - leftReach) * (1 - rightReach);
      const lt = leftTwist * rch.L, rt = rightTwist * rch.R, cl = crossing * (1 - overRight), cr = crossing * overRight;
      const pL = fistL.position, pR = fistR.position;
      const sleeveMoved = !handPoseReady || leftReach > 0.005 || rightReach > 0.005 ||
        Math.abs(shL.x - lastSleeve[0]) + Math.abs(shL.y - lastSleeve[1]) + Math.abs(shL.z - lastSleeve[2]) +
        Math.abs(pL.x - lastSleeve[3]) + Math.abs(pL.y - lastSleeve[4]) + Math.abs(pL.z - lastSleeve[5]) +
        Math.abs(shR.x - lastSleeve[6]) + Math.abs(shR.y - lastSleeve[7]) + Math.abs(shR.z - lastSleeve[8]) +
        Math.abs(pR.x - lastSleeve[9]) + Math.abs(pR.y - lastSleeve[10]) + Math.abs(pR.z - lastSleeve[11]) +
        Math.abs(leftReach - lastSleeve[12]) + Math.abs(rightReach - lastSleeve[13]) +
        Math.abs(lt - lastSleeve[14]) + Math.abs(rt - lastSleeve[15]) +
        Math.abs(cl - lastSleeve[16]) + Math.abs(cr - lastSleeve[17]) > 1e-5;
      if (sleeveMoved) {
        lastSleeve[0] = shL.x; lastSleeve[1] = shL.y; lastSleeve[2] = shL.z;
        lastSleeve[3] = pL.x; lastSleeve[4] = pL.y; lastSleeve[5] = pL.z;
        lastSleeve[6] = shR.x; lastSleeve[7] = shR.y; lastSleeve[8] = shR.z;
        lastSleeve[9] = pR.x; lastSleeve[10] = pR.y; lastSleeve[11] = pR.z;
        lastSleeve[12] = leftReach; lastSleeve[13] = rightReach;
        lastSleeve[14] = lt; lastSleeve[15] = rt; lastSleeve[16] = cl; lastSleeve[17] = cr;
        // 撥桿就在輪框後面，手掌維持握方向盤的角度，只動手腕
        bendArm(0, shL, fistL, 1, leftReach * (tg.L === REACH.sig ? .25 : 1), lt, dt, cl);
        bendArm(1, shR, fistR, -1, shiftReach > .05 ? rightReach : rightReach * (tg.R === REACH.wiper ? .25 : 1), rt, dt, cr);
        sleevePos.needsUpdate = true;
        sleeveNormal.needsUpdate = true;
      }
      handPoseReady = true;
      // 腳：右腳踩油門或煞車、左腳踩離合器；沒踩的時候放在踏板旁邊
      const kf = Math.min(1, dt * 14), lp = inp.clutch > 0 ? pedals[0] : null;
      if (inp.brake > 0 && inp.gas > 0) heelToe();
      else if (inp.brake > 0) onPedal(pedals[1]);
      else if (inp.gas > 0) onPedal(pedals[2]);
      else { tp.copy(P.restR); tq.copy(Q0); }
      footR.position.lerp(tp, kf);
      footR.quaternion.slerp(tq, kf);
      if (lp) onPedal(lp); else { tp.copy(P.restL); tq.copy(Q0); } footL.position.lerp(tp, kf); footL.quaternion.slerp(tq, kf);
      // 腳：大腿水平往前、膝蓋固定在腳踏板上方；沒踩時腳放在踏板後面，小腿是彎的往後斜，踩下去腳往前往下，小腿才慢慢變直
      // 跟趾時膝蓋隨右腳踝略向油門側移動。
      ankle(footR, ankR);
      kneeR.set(hipR.x + (ankR.x - hipR.x) * .35, hipR.y + 0.03, hipR.z + 0.2); kneeL.set(hipL.x, hipL.y + 0.03, hipL.z + 0.2);   /* 2026-12-01 使用者：沒踩踏板時小腿要垂直（大腿太長）。大腿縮短，膝蓋在踏板後面、正好在休息的腳踝上方；踩踏板時小腿往前斜，長度跟垂直時差不多 */
      aim(legR, hipR, kneeR); aim(shinR, kneeR, ankR); aim(legL, hipL, kneeL); aim(shinL, kneeL, ankle(footL, ankL));
      // 前進和倒車共用正前方基準，方向盤回正時頭部也回正。
      // 轉彎時直接轉頭看那一側的後照鏡並看住，方向盤回正才看回前方；不跟著圈數一點一點轉（使用者）
      const steer = b.steerFrac;
      if (Math.abs(steer) > LOOK_ON) lookSide = Math.sign(steer);
      else if (Math.abs(steer) < LOOK_OFF || steer * lookSide < 0) lookSide = 0;
      const mirror = lookSide && mirrorViews[lookSide > 0 ? 'R' : 'L'].pos;
      const seat = cabGrp.position;   // 市區公車的駕駛座比較低
      const dx = mirror ? mirror.x - seat.x - head.position.x : 0, dy = mirror ? mirror.y - seat.y - head.position.y : 0, dz = mirror ? mirror.z - seat.z - head.position.z : 1;
      const nod = handPoseReady ? 1 - Math.exp(-dt * 9) : 1;
      head.rotation.y += (Math.atan2(dx, dz) - head.rotation.y) * nod;
      head.rotation.x += (Math.atan2(-dy, Math.hypot(dx, dz)) / 3 - head.rotation.x) * nod;   // 上下主要靠眼睛，頭只微抬或微低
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
    // 換成空幾何：操控零件的物件還被動畫函式引用，不換的話原始頂點會一直留在記憶體
    const spent = new THREE.BufferGeometry();
    for (const o of rmList) { o.parent.remove(o); o.geometry = spent; }
    const sGeo = new THREE.BufferGeometry();
    sGeo.setAttribute('position', new THREE.Float32BufferAttribute(sPos, 3));
    sGeo.setAttribute('normal', new THREE.Float32BufferAttribute(sNor, 3));
    sGeo.setAttribute('color', new THREE.Float32BufferAttribute(sCol, 3));
    sGeo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(sIdx, 4));
    sGeo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(sWt, 4));
    sGeo.userData.merged = true;
    const cabSkin = new THREE.SkinnedMesh(indexGeometry(sGeo), cabSkinMat);
    cabSkin.frustumCulled = false;
    cabGrp.add(cabSkin);
    cabSkin.bind(new THREE.Skeleton(skinBones));
  }
  {
    const staticSet = new Set(cabStatics);
    mergeStatic(ext, (o) => {
      if (o.name === 'shadow' || o.geometry.drawRange.count !== Infinity) return false;
      if (o.parent === ext && !o.children.length) return true;
      if (staticSet.has(o)) return true;
      return false;
    });
  }
  mesh.rotation.order = 'YXZ';   // 先轉朝向，再依坡度抬頭
  (opts.parent ?? scene).add(mesh);
  cabin.visible = false;
  const rig = { mesh, ext, outerPosts, doorRoot, cabin, brakeMat, reverseMat, sigMat, sideMat, topMat, headBeam, smallMat, dashHeadMat, dashDoorMat, lampMats, frontWheels, wheels, axles, wipers,
    doorZs, glassTop, controls: { headlights: lightSwitch, hazard: hazBtn, door: doorSw, ign: ignKey },
    extWheel, shifter, pedals, mirrors, mirrorViews, zf, animDriver, resetDriverGrip, setSign: drawSign, signMat,
    eyeY: spec.oneDoor ? 2.66 : 1.91, cabGrp, extPivot };
  dressBus(rig, spec, opts);
  const { seats: seatPos, standing: standPos } = rig.capacity;
  const SHIRTS = [0xc45b3a, 0x4f8a5b, 0x3b5b8c, 0xb08a2e, 0x7a4f8a, 0x8a8f96], SKINS = [0xe0b48f, 0xc79a76, 0xa9764f];
  const paxParts = (n, [x, z, y0, face, tg], seated) => {
    const sh = SHIRTS[n % SHIRTS.length], sk = SKINS[n % 3];
    if (seated) {
      const y = y0 ?? FL, base = person(x, y, z, sh, sk);
      const point = (dx,dy,dz) => face ? [x + face*dz, y + dy, z - face*dx] : [x + dx, y + dy, z + dz];
      const limbs = [-1,1].map(s => [point(s*.164,.594,.045), point(s*.181,.305,.087), point(s*.166,.274,.295), sh]);
      return { parts: face ? turn(base, x, z, face) : base, limbs };
    }
    return stander(x, y0 ?? FL, z, sh, sk, face, tg);
  };
  // 雨天拿雨具的手：坐著的在兩膝之間，站著的用沒抓扶手的那隻，兩手都抓著就不拿
  const gearHand = ([x, z, y0 = FL, face, tg], seated) => {
    if (seated) return face ? [x + face * 0.36, y0 + 0.3, z] : [x, y0 + 0.3, z + 0.36];
    const s = !tg?.a ? 1 : !tg?.b ? -1 : 0;
    return s ? face ? [x, y0 + 0.8, z + s * 0.19] : [x + s * 0.19, y0 + 0.8, z] : null;
  };
  const gearHands = [...seatPos.map((p) => [gearHand(p, true), true]), ...standPos.map((p) => [gearHand(p, false), false])];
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
  const paxGeos = spec.oneDoor || opts.noCabin ? [] : [...seatPos.map((p) => [p, true]), ...standPos.map((p) => [p, false])].map(([p, seated], n) => { const { parts, limbs } = paxParts(n, p, seated); const g = passengerGeo(parts); return limbs.length ? joinGeos([g, ...limbs.map(args => limbGeo(...args))]) : g; });
  let setPax = () => {};
  if (paxGeos.length) {
    const { pg, paxOff } = joinPassengers(paxGeos);
    const pm = new THREE.Mesh(pg, vcMat); pm.frustumCulled = false; pm.visible = false; ext.add(pm);
    // 雨天手上的雨具：另一個合併的網格，第一次下雨才建，同樣只畫前 n 位的
    let shown = -1, gear = null, gearOff = null;
    const showGear = () => {
      if (env.rain && !gear) {
        const joined = joinPassengers(gearHands.map(([hand, seated], n) => passengerGear(n, hand, seated)));
        gearOff = joined.paxOff; gear = new THREE.Mesh(joined.pg, vcMat); gear.frustumCulled = false; gear.userData.perfCat = pm.userData.perfCat; ext.add(gear); gear.updateMatrixWorld(true);
      }
      if (gear) { gear.visible = env.rain && shown > 0; gear.geometry.setDrawRange(0, gearOff[Math.max(0, shown)]); }
    };
    onEnvironment(showGear);
    setPax = (n) => { const k = Math.max(0, Math.min(n, paxOff.length - 1)); if (k === shown) return; shown = k; pm.visible = k > 0; pm.geometry.setDrawRange(0, paxOff[k]); showGear(); };
  }
  const pax = { length: paxGeos.length, seats: seatPos.length, stand: standPos.length };   // 上車人數以實際可顯示的乘客數為限
  return Object.assign(rig, { pax, setPax });
}