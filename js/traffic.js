// 路上的其他車輛：小客車、計程車、小貨車、機車，以及路邊違停的車。全部在格子座標上移動，畫的時候才轉成世界座標
import { N, CELL, EDGE, ownRoad, crossRoad, stopDist, warp, warpH, clamp, rand, pick, angDiff, rightOf, leftOf, inGrid, hasLight, DEPOT } from './config.js';
import { THREE, scene, boxGeo, vcMat, winMat, mirrorStatic, mirrorGeo, wheelBoxes, wheelGeo, basic, lightState, stops, turnBox, OBSTACLES } from './world.js';
import { app, bg, wiperAng } from './state.js';
import { peds } from './peds.js';

export const cars = [];   // 每一筆都有 kind、w（車寬）、len（車長），公車碰撞判定會用到；parked = true 是違停車
const parked = [];        // cars 裡違停的那幾台
// 分區啟用：只有離公車 range 公尺內的車才會移動與繪製，更遠的車原地凍結並隱藏（離開範圍一小段才會凍結，避免邊界閃爍）。
// 車再多也只有周圍這一圈在耗效能；範圍由關卡的 range 決定（見 levels.js）
const act = [];           // 這一格有啟用的車
let range = 220, carId = 0, unjamT = 0;

// w / len：車寬、車長；vmax：最高速範圍 (m/s)；acc：一般起步的加速度（市區開車不會全油門）
const KINDS = {
  car: { w: 1.9, len: 4.3, vmax: [9, 13], acc: 2.2 },
  taxi: { w: 1.9, len: 4.4, vmax: [10, 14], acc: 2.6 },
  truck: { w: 2.0, len: 5.2, vmax: [8, 10.5], acc: 1.6 },
  scooter: { w: 0.7, len: 1.9, vmax: [10, 15], acc: 3.6 },
};
// 機車騎的位置：多半貼著路邊，其次是鑽兩個車道中間，少數騎在外側車道正中
const SCOOTER_PREF = ['edge', 'edge', 'edge', 'split', 'split', 'mid'];
// 這台車在這條路上第 lane 個車道（由內往外）時，離路中線多遠
function laneOff(c, road, lane) {
  if (c.kind !== 'scooter') return road.lanes[Math.min(lane, road.n - 1)];
  if (c.pref === 'split' && road.n > 1) return road.bounds[road.n - 1] + 0.1;
  if (c.pref === 'mid') return road.lanes[road.n - 1];
  return road.half - EDGE - 0.75;
}

const CAR_COLORS = [0xc62828, 0x1565c0, 0xeeeeee, 0x424242, 0x2e7d32, 0x6a1b9a, 0xbdbdbd, 0x90a4ae, 0x212121];
const SCOOTER_COLORS = [0xd32f2f, 0x1976d2, 0xfafafa, 0x212121, 0xf57c00, 0x00897b, 0xec407a];
const JACKET_COLORS = [0x37474f, 0x5d4037, 0x1a237e, 0xfdd835, 0x558b2f, 0xad1457, 0xe0e0e0];
const GLASS = 0x22303c, DARK = 0x17181a, TAIL = 0x5a1010;
// 小客車／小貨車裡面坐的人（擋風玻璃是透明的，看得到司機與乘客）：座椅、椅背、身體、頭
const seatAt = (x, y0, z, shirt, arm = 0.38) => [[0.42, 0.1, 0.42, x, y0, z, 0x1c2128, 0.04], [0.42, 0.5, 0.08, x, y0 + 0.26, z - 0.22, 0x1c2128], [0.36, 0.36, 0.2, x, y0 + 0.22, z, shirt, 0.07], [0.2, 0.2, 0.2, x, y0 + 0.5, z, 0xe0b48f, 0.1], [0.22, 0.09, 0.22, x, y0 + 0.59, z - 0.012, 0x2a2018, 0.05], [0.04, 0.04, 0.03, x - 0.05, y0 + 0.52, z + 0.1, 0x14100c, 0.0145], [0.04, 0.04, 0.03, x + 0.05, y0 + 0.52, z + 0.1, 0x14100c, 0.0145],   // 頭是圓的，有頭髮與眼睛
  ...[1, -1].flatMap((sx) => [[0.07, 0.07, arm, x + sx * 0.2, y0 + 0.3, z + arm / 2 + 0.05, shirt, 0.03], [0.09, 0.09, 0.09, x + sx * 0.18, y0 + 0.3, z + arm + 0.08, 0xe0b48f, 0.045]])];   // 手臂與手：伸向方向盤
// 一般座椅（沒人坐也要有）與乘客：乘客的手放在腿上，不是握方向盤（使用者：轎車怎麼有兩個司機）
const seatBase = (x, y0, z) => [[0.42, 0.1, 0.42, x, y0, z, 0x1c2128, 0.04], [0.42, 0.5, 0.08, x, y0 + 0.26, z - 0.22, 0x1c2128, 0.03]];
const rider = (x, y0, z, shirt) => [[0.36, 0.36, 0.2, x, y0 + 0.22, z, shirt, 0.07], [0.2, 0.2, 0.2, x, y0 + 0.5, z, 0xe0b48f, 0.1], [0.22, 0.09, 0.22, x, y0 + 0.59, z - 0.012, 0x2a2018, 0.05], [0.04, 0.04, 0.03, x - 0.05, y0 + 0.52, z + 0.1, 0x14100c, 0.0145], [0.04, 0.04, 0.03, x + 0.05, y0 + 0.52, z + 0.1, 0x14100c, 0.0145],
  ...[1, -1].flatMap((sx) => [[0.07, 0.28, 0.07, x + sx * 0.21, y0 + 0.2, z + 0.02, shirt, 0.03], [0.09, 0.09, 0.09, x + sx * 0.15, y0 + 0.08, z + 0.18, 0xe0b48f, 0.045]])];
// 儀表板與方向盤（簡單的方塊）：儀表板是一塊淺灰色的台子，上面有兩個亮藍色的錶；方向盤是淺灰色的方圈加中心與轉向柱，擋風玻璃外看得到
const dashBoard = (x, y, z, w) => [[w, 0.16, 0.5, x, y, z, 0x5a626c, 0.05], [0.34, 0.1, 0.03, x + w * 0.28, y + 0.12, z - 0.2, 0x9ec9ee, 0.02], [0.2, 0.1, 0.03, x + w * 0.05, y + 0.12, z - 0.2, 0x9ec9ee, 0.02], [0.3, 0.04, 0.05, x - w * 0.3, y + 0.09, z - 0.18, 0x2a2f36, 0.015]];
const carWheel = (x, y, z, s = 1) => [[0.4 * s, 0.045, 0.045, x, y + 0.2 * s, z, 0x8a929c, 0.02], [0.4 * s, 0.045, 0.045, x, y - 0.2 * s, z, 0x8a929c, 0.02], [0.045, 0.4 * s, 0.045, x - 0.2 * s, y, z, 0x8a929c, 0.02], [0.045, 0.4 * s, 0.045, x + 0.2 * s, y, z, 0x8a929c, 0.02], [0.12, 0.12, 0.06, x, y, z, 0x3a4049, 0.03], [0.06, 0.06, 0.45 * s, x, y - 0.16 * s, z + 0.22 * s, 0x2a2f36, 0.02]];
const flasher = basic(0x6a4a00);      // 違停車的雙黃燈，全部共用一個材質一起閃
const brakeLit = basic(0xff2a1a);     // 亮起的煞車燈
const blinkLit = basic(0xffb000);     // 亮起的方向燈
const geoCache = {};                  // 同車種同顏色共用幾何體
const cached = (key, make) => (geoCache[key] ||= make());

// 區域 +z 為車頭、+x 為左側。整台車合併成一個幾何體，只要畫一次；
// 煞車燈與方向燈是另外的小零件，平常不顯示（不用畫），亮的時候才顯示
function buildMesh(kind, flashing) {
  const K = KINDS[kind], hl = K.len / 2, hw = K.w / 2;
  const paint = kind === 'scooter' ? pick(SCOOTER_COLORS) : kind === 'taxi' ? 0xf7c600 : kind === 'truck' ? 0x1e5aa8 : pick(CAR_COLORS);
  const extra = kind === 'scooter' ? Math.floor(rand(0, 4)) : 0;
  const geo = cached(kind + paint + extra, () => {
    if (kind === 'scooter') return boxGeo([
      [0.5, 0.55, 1.5, 0, 0.6, 0, paint, 0.18],                               // 車身
      [0.16, 0.3, 1.4, 0, 0.5, 0, DARK, 0.06], [0.08, 0.52, 0.08, 0, 1.1, 0.66, DARK, 0.035], [0.66, 0.05, 0.05, 0, 1.36, 0.66, DARK, 0.025],   // 前叉與把手（讓兩邊的後照鏡柱子與騎士的手有地方接，不再浮在半空）
                                     // 前後輪之間的踏板與底盤
      [0.5, 0.75, 0.42, 0, 1.25, -0.15, JACKET_COLORS[(extra * 3 + paint) % 7], 0.14, 'y-'],   // 騎士
      [0.34, 0.34, 0.36, 0, 1.82, -0.12, SCOOTER_COLORS[(extra + paint) % 7], 0.17],       // 安全帽（圓的）
      [0.26, 0.1, 0.04, 0, 1.8, 0.07, 0x1b2733, 0.04],                                 // 安全帽的面罩
      ...[1, -1].flatMap((sx) => [[0.09, 0.09, 0.78, sx * 0.24, 1.38, 0.2, JACKET_COLORS[(extra * 3 + paint) % 7], 0.04], [0.1, 0.1, 0.1, sx * 0.26, 1.34, 0.62, 0xe0b48f, 0.05]]),   // 騎士的手臂與握把上的手
      [0.2, 0.1, 0.08, 0, 0.8, -0.74, TAIL, 0.04], [0.2, 0.14, 0.09, 0, 0.98, 0.76, 0xf3f0dc, 0.06],      // 尾燈、單顆頭燈（機車沒有倒車燈）
      ...[1, -1].flatMap((sx) => [[0.03, 0.2, 0.03, sx * 0.2, 1.46, 0.64, DARK, 0.012], [0.16, 0.03, 0.03, sx * 0.27, 1.55, 0.63, DARK, 0.012], [0.17, 0.12, 0.03, sx * 0.36, 1.57, 0.62, DARK, 0.05]]),   // 後照鏡：從把手往上、再往外伸出去（鏡子比把手握把還外面、也更高，正常機車的後照鏡會突出來；使用者）   // 後照鏡的支架與鏡殼
          ]);
    if (kind === 'truck') return boxGeo([
      [1.9, 0.75, 1.5, 0, 0.85, 1.75, paint, 0.2, 'z-,y+'], [1.9, 0.15, 1.5, 0, 1.95, 1.75, paint, 0.07, 'y-'], [1.9, 0.65, 0.1, 0, 1.55, 1.05, paint], [0.08, 0.65, 0.08, 0.9, 1.55, 2.48, paint], [0.08, 0.65, 0.08, -0.9, 1.55, 2.48, paint],   // 車頭（駕駛艙是空的，擋風玻璃另外用透明的）
      ...[1, -1].flatMap((sx) => [[0.02, 0.75, 0.03, sx * 0.955, 0.85, 1.05, 0x0c0d0f], [0.02, 0.75, 0.03, sx * 0.955, 0.85, 2.3, 0x0c0d0f], [0.03, 0.04, 0.2, sx * 0.96, 1.0, 1.7, 0x9aa0a6], [0.14, 0.1, 0.08, sx * 1.08, 1.5, 2.4, 0x14171c, 0.03], [0.14, 0.04, 0.05, sx * 0.99, 1.47, 2.4, 0x14171c]]),   // 車門縫、門把、後照鏡（加一小段撐桿接到車門）
      ...seatAt(0.45, 1.3, 1.75, 0x3b5b8c), ...dashBoard(0, 1.42, 2.28, 1.7), ...carWheel(0.45, 1.62, 2.02, 1.0),
      [2.0, 0.55, 3.5, 0, 0.85, -0.8, 0x2f6fbf, 0.14, 'z+'], [1.9, 0.3, 4.6, 0, 0.45, 0, DARK, 0.1],    // 貨斗、底盤
      [0.3, 0.14, 0.08, 0.8, 0.5, -hl + 0.02, TAIL, 0.04], [0.3, 0.14, 0.08, -0.8, 0.5, -hl + 0.02, TAIL, 0.04],
      [0.28, 0.14, 0.08, 0.55, 0.62, -hl + 0.02, 0xcfd2d6, 0.04], [0.28, 0.14, 0.08, -0.55, 0.62, -hl + 0.02, 0xcfd2d6, 0.04],   // 倒車燈（白色，在尾燈內側）
      [0.32, 0.18, 0.09, 0.75, 0.95, 2.5, 0xf3f0dc, 0.045], [0.32, 0.18, 0.09, -0.75, 0.95, 2.5, 0xf3f0dc, 0.045],   // 頭燈
    ]);
    return boxGeo([
      // 轎車：引擎蓋與行李廂是實心的，中間乘客艙是空的（地板低、窗下是薄門板），玻璃另外用透明的，看得到裡面的人（使用者：都是轎車，地板不用太高）
      [1.9, 0.6, hl - 0.85, 0, 0.72, (hl + 0.85) / 2, paint, 0.2, 'z-'], [1.9, 0.6, hl - 1.35, 0, 0.72, -(hl + 1.35) / 2, paint, 0.2, 'z+'], [1.9, 0.1, 2.2, 0, 0.5, -0.25], [0.05, 0.5, 2.2, 0.925, 0.77, -0.25, paint], [0.05, 0.5, 2.2, -0.925, 0.77, -0.25, paint], [1.7, 0.06, 1.9, 0, 1.6, -0.25, paint, 0.03],
      ...[[0.8, 0.8], [-0.8, 0.8], [0.8, -1.3], [-0.8, -1.3]].map(([px, pz]) => [0.07, 0.58, 0.07, px, 1.3, pz, paint]), [1.5, 0.5, 0.08, 0, 1.3, -1.0, 0x1c2128], ...dashBoard(0, 1.1, 0.68, 1.6),
      // 車門縫、門把、後照鏡（一般汽車的樣子）
      ...[1, -1].flatMap((sx) => [[0.02, 0.52, 0.03, sx * 0.955, 0.78, 0.85, 0x0c0d0f], [0.02, 0.52, 0.03, sx * 0.955, 0.78, -0.25, 0x0c0d0f], [0.02, 0.52, 0.03, sx * 0.955, 0.78, -1.15, 0x0c0d0f], [0.03, 0.04, 0.2, sx * 0.96, 0.92, 0.5, 0x9aa0a6], [0.03, 0.04, 0.2, sx * 0.96, 0.92, -0.6, 0x9aa0a6], [0.14, 0.1, 0.08, sx * 1.08, 1.07, 0.8, paint, 0.03], [0.14, 0.04, 0.05, sx * 0.99, 1.04, 0.8, paint]]),
      ...seatAt(0.45, 0.76, 0.0, 0x3b5b8c), ...carWheel(0.45, 1.2, 0.42, 1.0),
      ...seatBase(-0.45, 0.76, 0.0), ...(paint % 2 ? rider(-0.45, 0.76, 0.0, 0xc45b3a) : []),   // 副駕駛座一定有，有些車上有人
      ...seatBase(0.45, 0.76, -0.85), ...seatBase(-0.45, 0.76, -0.85), ...(paint % 3 === 0 ? rider(0.45, 0.76, -0.85, 0x7a8fa6) : []), ...(paint % 5 === 0 ? rider(-0.45, 0.76, -0.85, 0x6b8f71) : []),   // 後排兩個座位（轎車四個座位），偶爾有人，
      [1.94, 0.2, K.len + 0.06, 0, 0.38, 0, DARK, 0.09],                                                                             // 保險桿與底盤
      [0.4, 0.16, 0.08, 0.62, 0.85, -hl + 0.02, TAIL, 0.04], [0.4, 0.16, 0.08, -0.62, 0.85, -hl + 0.02, TAIL, 0.04],   // 尾燈（沒亮的時候是暗紅色）
      [0.2, 0.12, 0.08, 0.25, 0.82, -hl + 0.02, 0xcfd2d6, 0.04], [0.2, 0.12, 0.08, -0.25, 0.82, -hl + 0.02, 0xcfd2d6, 0.04],   // 倒車燈（白色，在車尾中間）
      [0.4, 0.14, 0.08, 0.62, 0.85, hl - 0.02, 0xf3f0dc, 0.04], [0.4, 0.14, 0.08, -0.62, 0.85, hl - 0.02, 0xf3f0dc, 0.04],   // 頭燈（車頭上緣）
      ...(kind === 'taxi' ? [[0.5, 0.18, 0.25, 0, 1.74, 0, 0xf5f5f5]] : []),   // 車頂燈
    ]);
  });
  const m = new THREE.Mesh(geo, vcMat);
  {   // 圓形輪子（外側加淺色輪圈）
    const wh = cached('wh' + kind, () => kind === 'scooter' ? wheelGeo([[0.26, 0.14, 0, 0.26, 0.9, 0x0c0d0f], [0.26, 0.14, 0, 0.26, -0.9, 0x0c0d0f], [0.15, 0.17, 0, 0.26, 0.9, 0xc9ced6], [0.15, 0.17, 0, 0.26, -0.9, 0xc9ced6]]) : kind === 'truck' ? wheelGeo([[0.8, 0.26, 0.88, 0.34, 1.6], [0.8, 0.26, -0.88, 0.34, 1.6], [0.8, 0.26, 0.88, 0.34, -1.5], [0.8, 0.26, -0.88, 0.34, -1.5]].map(([r, w, x, y, z]) => [0.34, w, x, y, z, 0x0c0d0f]).concat([[0.88, 1.6], [-0.88, 1.6], [0.88, -1.5], [-0.88, -1.5]].map(([x, z]) => [0.21, 0.28, x + Math.sign(x) * 0.01, 0.34, z, 0xc9ced6]))) : wheelGeo([[0.86, 1.35], [-0.86, 1.35], [0.86, -1.35], [-0.86, -1.35]].flatMap(([x, z]) => [[0.31, 0.24, x, 0.31, z, 0x0c0d0f], [0.19, 0.26, x + Math.sign(x) * 0.005, 0.31, z, 0xc9ced6]])));
    m.add(new THREE.Mesh(wh, vcMat));
  }
  if (kind !== 'scooter') {   // 透明的車窗玻璃（全車共用同一個材質）
    const gl = new THREE.Mesh(cached('glass' + kind, () => kind === 'truck' ? new THREE.BoxGeometry(1.8, 0.65, 1.45) : new THREE.BoxGeometry(1.66, 0.58, 2.2)), winMat);
    gl.position.set(0, kind === 'truck' ? 1.55 : 1.3, kind === 'truck' ? 1.78 : -0.25); gl.renderOrder = 2; m.add(gl);
  }
  {   // 後照鏡的鏡面（朝車尾、有天空與路面的反射）：轎車、小貨車、機車都有
    const mgeo = cached('mirg', () => mirrorGeo(0.12, 0.08, 0.012)), pos = kind === 'scooter' ? [[0.36, 1.57, 0.603], [-0.36, 1.57, 0.603]] : kind === 'truck' ? [[1.08, 1.5, 2.355], [-1.08, 1.5, 2.355]] : [[1.08, 1.07, 0.76], [-1.08, 1.07, 0.76]];
    for (const [x, y, z] of pos) { const mg = new THREE.Mesh(mgeo, mirrorStatic); mg.position.set(x, y, z); mg.rotation.y = Math.PI; mg.scale.x = -1; m.add(mg); }
  }
  if (kind !== 'scooter') {   // 雨刷（所有有擋風玻璃的車都有，雨刷開著的時候一起擺）：貼在擋風玻璃前面下緣，平常橫躺
    // 轎車的雨刷跟大客車不一樣：兩支細細的、前後兩支長短不同（駕駛側比較長），支點在擋風玻璃下緣偏中間，平常斜斜躺著、尖端朝副駕駛側（不是大客車那種朝左），不會動（按鈕只控制開的那台）
    const wz = kind === 'truck' ? 2.52 : 0.87, wy = kind === 'truck' ? 1.22 : 1.05, big = kind === 'truck' ? 1.3 : 1.0;
    const wiperOf = (len) => boxGeo([[0.05, 0.05, 0.035, 0, 0, 0, 0x1c2026, 0.02], [0.02, 0.4 * len * big, 0.016, 0, 0.2 * len * big, 0.003, 0x3a4048, 0.008], [0.035, 0.05, 0.026, 0, 0.38 * len * big, -0.008, 0x14171b, 0.012], [0.026, 0.66 * len * big, 0.014, 0, 0.4 * len * big, -0.02, 0x08090b, 0.006]]);   // 臂（灰）＋橡皮刷（黑）兩段
    const g1 = cached('wiperA' + kind, () => wiperOf(1)), g2 = cached('wiperB' + kind, () => wiperOf(0.82));
    m.userData.wipers = [[0.5, g1, 1.5], [-0.12, g2, 1.47]].map(([x, g, rz]) => { const wp = new THREE.Mesh(g, vcMat); wp.position.set(x, wy, wz); wp.rotation.z = rz; m.add(wp); return wp; });
  }
  if (flashing) {
    {   // 雙黃燈：左右兩個燈各自一顆（跟轎車尾燈、頭燈同位置同大小），車頭車尾共四顆，不是一整條
      const fx = kind === 'truck' ? 0.8 : kind === 'scooter' ? 0.22 : 0.62, fw = kind === 'truck' ? 0.3 : kind === 'scooter' ? 0.14 : 0.4, fy = kind === 'truck' ? 0.5 : kind === 'scooter' ? 0.8 : 0.85;
      m.add(new THREE.Mesh(cached('f' + kind, () => boxGeo([fx, -fx].flatMap((x) => [hl, -hl].map((z) => [fw, 0.16, 0.1, x, fy, z + Math.sign(z) * 0.005, 0, 0.05])))), flasher));
    }
    return m;
  }
  const lampY = kind === 'scooter' ? 0.8 : kind === 'truck' ? 0.5 : 0.85, lampX = kind === 'scooter' ? 0 : kind === 'truck' ? 0.8 : 0.7;
  const part = (key, parts, mat) => {
    const p = new THREE.Mesh(cached(key + kind, () => boxGeo(parts)), mat);
    p.visible = false;
    m.add(p);
    return p;
  };
  const back = kind === 'scooter' ? -0.78 : -hl - 0.02;
  m.userData.brake = part('b', kind === 'scooter' ? [[0.22, 0.12, 0.08, 0, lampY, back + 0.02, 0, 0.04]] : [[0.42, 0.18, 0.08, lampX, lampY, back + 0.02, 0, 0.04], [0.42, 0.18, 0.08, -lampX, lampY, back + 0.02, 0, 0.04]], brakeLit);
  // 方向燈：車頭與車尾的同一側各一顆
  for (const [side, s] of [['L', 1], ['R', -1]]) {
    const x = s * (kind === 'scooter' ? 0.22 : hw - 0.1);
    m.userData[side] = part(side, [[0.16, 0.14, 0.1, x, lampY, back + 0.02, 0, 0.05], [0.16, 0.14, 0.1, x, lampY - (kind === 'scooter' ? -0.25 : 0.05), -back - 0.02, 0, 0.05]], blinkLit);
  }
  return m;
}
const tmp = {};
function syncMesh(c) {
  warp(c.x, c.z, tmp);
  c.mesh.position.set(tmp.x, 0, tmp.z);
  c.mesh.rotation.y = warpH(c.x, c.z, c.h);
}

// phase 0：開往路口前的停等點；phase 1：穿過路口開往下一條路的入口
// phase 2：機車兩段式左轉，先直行到待轉區；phase 3：在待轉區等橫向綠燈
function targetExit(c) {
  const r = rightOf(c.d);
  c.back = stopDist(c.d, c.ni, c.nj, c.kind === 'scooter') + 0.6 + c.len / 2;   // 車頭剛好停在停止線前
  c.tx = c.ni * CELL - c.d.x * c.back + r.x * c.off;
  c.tz = c.nj * CELL - c.d.z * c.back + r.z * c.off;
  c.phase = 0;
  planNext(c);
}
// 一開上這段路就先決定下個路口要往哪走（真的駕駛也是早就知道要轉彎）：
// 要左轉的會提前打方向燈、換到內側車道，要右轉的換到外側車道
function planNext(c) {
  const straight = c.d, right = rightOf(c.d), left = leftOf(c.d);
  const opts = [straight, right, left].filter((d) => inGrid(c.ni + d.x, c.nj + d.z));
  let nd = pick(opts);
  if (opts[0] === straight && Math.random() < 0.5) nd = straight;
  c.next = nd;
  c.turn = nd === left ? 'L' : nd === right ? 'R' : null;
  c.twoStage = nd === left && c.kind === 'scooter' && hasLight(c.ni, c.nj);   // 機車在有紅綠燈的路口左轉要兩段式
  const road = ownRoad(c.d, c.ni, c.nj);
  c.wantLane = c.kind === 'scooter' || !c.turn ? c.lane : c.turn === 'L' ? 0 : road.n - 1;
  c.changeAt = rand(32, 58);   // 離停等點多遠時開始變換車道
  c.yieldT = 0;
}
// 從路口 (ni, nj) 開上 nd 方向的那條路，走第 lane 個車道
function enterRoad(c, nd, lane) {
  const dIn = c.d, offIn = c.off, rIn = rightOf(dIn);
  const r = rightOf(nd), road = ownRoad(nd, c.ni, c.nj), out = crossRoad(nd, c.ni, c.nj).half + 3;
  c.lane = Math.min(lane, road.n - 1);
  c.off = laneOff(c, road, c.lane);
  c.tx = c.ni * CELL + nd.x * out + r.x * c.off;
  c.tz = c.nj * CELL + nd.z * out + r.z * c.off;
  c.phase = 1;
  // 轉彎：先開到「進來的車道線」與「出去的車道線」的交點，再往出口開，才不會切到轉角的人行道（也不會撞到號誌桿）
  c.wp = null;
  if (nd.x !== dIn.x || nd.z !== dIn.z) {
    const u = (r.x * dIn.x + r.z * dIn.z) * c.off;
    c.wp = { x: c.ni * CELL + dIn.x * u + rIn.x * offIn, z: c.nj * CELL + dIn.z * u + rIn.z * offIn };
  }
  c.d = nd; c.ni += nd.x; c.nj += nd.z;
}
// 左轉前看對向有沒有直行或右轉的車正要通過路口；有就先等（最多等 6 秒，避免卡死）
function oncoming(c) {
  for (const o of act) {
    if (o.parked || o === c) continue;
    if (o.phase === 0 && o.ni === c.ni && o.nj === c.nj && o.d.x === -c.d.x && o.d.z === -c.d.z) {
      // 對向還沒進路口的車：正在開過來、離停止線 30 公尺內、而且不是也要左轉
      if (o.v > 1.5 && o.turn !== 'L' && Math.hypot(o.tx - o.x, o.tz - o.z) < 30) return true;
    } else if (o.phase === 1 && o.ni - o.d.x === c.ni && o.nj - o.d.z === c.nj && o.h !== undefined) {
      // 已經在路口裡、迎面而來的車
      if (Math.sin(o.h) * c.d.x + Math.cos(o.h) * c.d.z < -0.7) return true;
    }
  }
  return false;
}
// 到了停等點、可以走的時候：照先前決定的方向開進路口。回傳 false 表示還要等
function proceed(c, dt) {
  const nd = c.next, right = rightOf(c.d);
  if (c.twoStage) {
    // 機車兩段式左轉：先直行到路口右前角的待轉區
    const b = turnBox(c.d, c.ni, c.nj), a = rand(-1.2, 1.2), s = rand(-0.4, 0.4);
    c.tx = b.x + c.d.x * a + right.x * s;
    c.tz = b.z + c.d.z * a + right.z * s;
    c.nd = nd; c.phase = 2;
    return true;
  }
  if (c.turn === 'L' && c.yieldT < 6 && oncoming(c)) { c.yieldT += dt; return false; }
  enterRoad(c, nd, c.turn === 'L' ? 0 : c.turn === 'R' ? 9 : c.lane);   // 左轉進內側車道、右轉進外側車道、直行不換
  return true;
}

export function spawnCar(kind = 'car') {
  const K = KINDS[kind];
  for (let tries = 0; tries < 60; tries++) {
    const i = Math.floor(rand(0, N + 1)), j = Math.floor(rand(0, N + 1));
    const d = pick([{ x: 1, z: 0 }, { x: -1, z: 0 }, { x: 0, z: 1 }, { x: 0, z: -1 }]);
    if (!inGrid(i + d.x, j + d.z)) continue;
    const road = ownRoad(d, i, j);
    const c = { id: ++carId, kind, w: K.w, len: K.len, acc: K.acc * rand(0.85, 1.15), pref: pick(SCOOTER_PREF), lane: Math.floor(rand(0, road.n)), still: 0, react: 0, lcT: 0 };
    const off = laneOff(c, road, c.lane);
    const r = rightOf(d), t = rand(crossRoad(d, i, j).half + 12, CELL - stopDist(d, i + d.x, j + d.z, false) - 8);
    const x = i * CELL + d.x * t + r.x * off, z = j * CELL + d.z * t + r.z * off;
    if (Math.hypot(x - bg.x, z - bg.z) < 45) continue;
    if (cars.some((o) => Math.hypot(o.x - x, o.z - z) < (K.len + o.len) / 2 + 4)) continue;
    Object.assign(c, { x, z, h: Math.atan2(d.x, d.z), v: rand(4, 9), vmax: rand(K.vmax[0], K.vmax[1]), d, off, ni: i + d.x, nj: j + d.z, mesh: buildMesh(kind) });
    scene.add(c.mesh);
    targetExit(c);
    syncMesh(c);
    cars.push(c);
    return;
  }
}

// 路邊違停：停在街廓中段的路邊，佔掉外側車道靠右的一部分。巷道與有公車站的路段不放
function spawnParked() {
  const kind = pick(['car', 'car', 'car', 'taxi', 'truck']), K = KINDS[kind];
  for (let tries = 0; tries < 60; tries++) {
    const i = Math.floor(rand(0, N + 1)), j = Math.floor(rand(0, N + 1));
    const d = pick([{ x: 1, z: 0 }, { x: -1, z: 0 }, { x: 0, z: 1 }, { x: 0, z: -1 }]);
    if (!inGrid(i + d.x, j + d.z)) continue;
    const road = ownRoad(d, i, j);
    if (road.n < 2) continue;
    const off = road.half - EDGE - 0.15 - K.w / 2;
    const r = rightOf(d), t = rand(crossRoad(d, i, j).half + 26, CELL - stopDist(d, i + d.x, j + d.z, false) - 22);
    const x = i * CELL + d.x * t + r.x * off, z = j * CELL + d.z * t + r.z * off;
    if (Math.hypot(x - bg.x, z - bg.z) < 40) continue;
    if (Math.hypot(x - DEPOT.xc, z - DEPOT.z0) < 40) continue;   // 總站出口前面不放違停車（不然一開場就被擋住）
    if (stops.some((s) => s.d.x === d.x && s.d.z === d.z && Math.hypot(s.x - x, s.z - z) < 34)) continue;
    if (parked.some((o) => Math.hypot(o.x - x, o.z - z) < 30)) continue;
    const h = Math.atan2(d.x, d.z);
    const c = { kind, parked: true, w: K.w, len: K.len, x, z, h, v: 0, d, off, fx: Math.sin(h), fz: Math.cos(h), mesh: buildMesh(kind, true) };
    scene.add(c.mesh);
    syncMesh(c);
    cars.push(c);
    parked.push(c);
    return;
  }
}

// 依離公車的距離切換各車的啟用狀態，並整理出 act
function refreshActive() {
  act.length = 0;
  for (const c of cars) {
    const on = Math.hypot(c.x - bg.x, c.z - bg.z) < (c.active ? range + 30 : range);
    if (on !== c.active) { c.active = on; c.mesh.visible = on; }
    if (on) act.push(c);
  }
}

// 清掉所有車輛，依關卡設定重新產生
export function resetTraffic(level) {
  for (const c of cars) scene.remove(c.mesh);
  cars.length = 0; parked.length = 0;
  range = level.range ?? 220;
  for (let k = 0; k < level.parked; k++) spawnParked();
  for (let k = 0; k < level.cars; k++) {
    const r = Math.random();
    spawnCar(r < 0.16 ? 'taxi' : r < 0.3 ? 'truck' : 'car');
  }
  for (let k = 0; k < level.scooters; k++) spawnCar('scooter');
  refreshActive();
}

// ── 碰撞：每台車（含後照鏡、輪子）用幾個圓近似，行人、號誌桿、公車也是物體。
// 原則：盡量不要相撞（前面的減速、讓行走判斷已經在 updateCars 裡）；萬一下一步會撞上，就停在原地等有空間再走（使用者：真的過不去就停下來等）。
const SHAPE = { car: { r: 1.0, o: [-1.2, 0, 1.2] }, taxi: { r: 1.0, o: [-1.2, 0, 1.2] }, truck: { r: 1.1, o: [-1.7, 0, 1.7] }, scooter: { r: 0.45, o: [-0.6, 0.6] }, bus: { r: 1.35, o: [-4.5, -1.5, 1.5, 4.5] } };
function blockedAt(c, x, z, h) {
  const S = SHAPE[c.kind], sx = Math.sin(h), cz = Math.cos(h);
  for (const o of act) {
    if (o === c) continue;
    const ddx = o.x - x, ddz = o.z - z;
    if (ddx > 8 || ddx < -8 || ddz > 8 || ddz < -8) continue;
    const T = SHAPE[o.kind], osx = Math.sin(o.h), ocz = Math.cos(o.h), rr = S.r + T.r - 0.05;
    for (const a of S.o) {
      const ax = x + sx * a, az = z + cz * a;
      for (const b of T.o) { const bx = o.x + osx * b - ax, bz = o.z + ocz * b - az; if (bx * bx + bz * bz < rr * rr) return true; }
    }
  }
  for (const p of peds) {   // 行人（站著等的也算）
    const ddx = p.x - x, ddz = p.z - z;
    if (ddx > 4 || ddx < -4 || ddz > 4 || ddz < -4) continue;
    for (const a of S.o) { const bx = p.x - (x + sx * a), bz = p.z - (z + cz * a); if (bx * bx + bz * bz < (S.r + 0.3) * (S.r + 0.3)) return true; }
  }
  for (const a of S.o) {   // 玩家的公車：12.6 × 3.2 公尺的長方形（含後照鏡）
    const rx = x + sx * a - bg.x, rz = z + cz * a - bg.z;
    const px = -rx * bg.fz + rz * bg.fx, pz = rx * bg.fx + rz * bg.fz;
    const ex = Math.max(Math.abs(px) - 1.6, 0), ez = Math.max(Math.abs(pz) - 6.3, 0);
    if (ex * ex + ez * ez < S.r * S.r) return true;
  }
  return false;
}
// 號誌桿是固定的：壓到就把車往外推開（不停車，不然會永遠卡在桿子前）
function pushOutOfPoles(c) {
  const S = SHAPE[c.kind], sx = Math.sin(c.h), cz = Math.cos(c.h);
  for (const p of OBSTACLES) {
    const ddx = p.x - c.x, ddz = p.z - c.z;
    if (ddx > 4 || ddx < -4 || ddz > 4 || ddz < -4) continue;
    for (const a of S.o) {
      const bx = c.x + sx * a - p.x, bz = c.z + cz * a - p.z, d = Math.hypot(bx, bz), need = S.r + p.r;
      if (d < need && d > 1e-4) { c.x += bx / d * (need - d); c.z += bz / d * (need - d); }
    }
  }
}

// 從 (x, z) 沿著 (fx, fz) 直直開下去，還要多遠會碰到公車的車身（已經在車身範圍內回傳 0，碰不到回傳 -1）
// margin：車身左右各多留的寬度（自己的半個車寬加一點間隙）
function busAhead(x, z, fx, fz, margin) {
  const rx = x - bg.x, rz = z - bg.z;
  const px = -rx * bg.fz + rz * bg.fx, pz = rx * bg.fx + rz * bg.fz;       // 自己在公車座標裡的位置（px 左右、pz 前後）
  const dx = -fx * bg.fz + fz * bg.fx, dz = fx * bg.fx + fz * bg.fz;       // 自己的行進方向
  const hx = 1.25 + margin, hz = 6.3;
  let t0 = -Infinity, t1 = Infinity;
  for (const [p, d, h] of [[px, dx, hx], [pz, dz, hz]]) {
    if (Math.abs(d) < 1e-6) { if (Math.abs(p) > h) return -1; continue; }
    const a = (-h - p) / d, b = (h - p) / d;
    t0 = Math.max(t0, Math.min(a, b)); t1 = Math.min(t1, Math.max(a, b));
  }
  if (t1 < 0 || t0 > t1) return -1;
  return Math.max(0, t0);
}

// 目標車道旁邊有沒有空位可以切過去（前後 7 公尺內沒有同向的車）
function laneClear(c, off) {
  const rX = -c.d.z, rZ = c.d.x;
  for (const o of act) {
    if (o === c || o.d.x !== c.d.x || o.d.z !== c.d.z) continue;
    const px = o.x - c.x, pz = o.z - c.z;
    if (Math.abs(px * c.d.x + pz * c.d.z) < (o.len + c.len) / 2 + 3 && Math.abs(px * rX + pz * rZ - (off - c.off)) < (o.w + c.w) / 2 + 0.3) return false;
  }
  return true;
}

export function updateCars(dt) {
  refreshActive();
  const blink = app.time % 0.8 < 0.4;
  flasher.color.setHex(app.time % 0.9 < 0.45 ? 0xffb000 : 0x6a4a00);
  const wa = wiperAng();
  for (const c of act) { c.fx = Math.sin(c.h); c.fz = Math.cos(c.h); const w = c.mesh.userData.wipers;  }   // 先算好朝向，下面兩兩比對時不用重算
  for (const c of act) {
    if (c.parked) continue;
    const ud = c.mesh.userData;
    if (c.phase === 3) {   // 在待轉區等橫向綠燈
      if (lightState(c.ni, c.nj, c.nd.x !== 0 ? 0 : 1) === 'g') enterRoad(c, c.nd, 9);
      ud.brake.visible = true; ud.L.visible = ud.R.visible = false;
      continue;
    }
    const dx = c.tx - c.x, dz = c.tz - c.z, dist = Math.hypot(dx, dz);
    const fx = c.fx, fz = c.fz;
    let want = c.phase === 1 ? Math.min(c.vmax, 6.5) : c.phase === 2 ? Math.min(7, 1 + dist * 1.5) : c.vmax;
    const arrived = dist < (c.phase === 2 ? 0.7 : 2.5) || (dist < 10 && dx * fx + dz * fz < 0);

    let mustStop = false;
    if (c.phase === 0 && hasLight(c.ni, c.nj)) {
      const st = lightState(c.ni, c.nj, c.d.x !== 0 ? 0 : 1);
      mustStop = st === 'r' || (st === 'y' && dist > c.v * 1.2);
    }
    if (mustStop || (c.phase === 0 && c.yieldT > 0)) want = arrived ? 0 : Math.min(want, Math.sqrt(7 * Math.max(dist - 1.5, 0)));
    else if (c.phase === 0 && dist < 14) want = Math.min(want, c.turn ? 5.5 : 8);   // 要轉彎的先慢下來

    // 快到路口時換到該走的車道（左轉靠內、右轉靠外），旁邊有空位才切；離路口太近還沒換成就直接切
    if (c.phase === 0 && c.wantLane !== c.lane && dist < c.changeAt) {
      const road = ownRoad(c.d, c.ni, c.nj), off = laneOff(c, road, c.wantLane);
      if (dist < 16 || laneClear(c, off)) {
        c.lcSig = c.wantLane < c.lane ? 'L' : 'R'; c.lcT = 2.5;   // 變換車道時打 2.5 秒方向燈
        c.lane = c.wantLane; c.off = off;
        const r = rightOf(c.d);
        c.tx = c.ni * CELL - c.d.x * c.back + r.x * off; c.tz = c.nj * CELL - c.d.z * c.back + r.z * off;
      }
    }

    // 前方有同向車輛就減速。只看橫向真的會重疊的車，所以機車能從汽車旁邊鑽到前面（紅燈時一路鑽進機車停等區）
    const look = 8 + c.v * 2;
    for (const o of act) {
      const rx = o.x - c.x, rz = o.z - c.z;
      if (o === c || rx > 45 || rx < -45 || rz > 45 || rz < -45) continue;
      if (o.fx * fx + o.fz * fz < 0.3) {   // 方向不同的車（路口裡橫向穿越、對向轉彎）：只讓編號比自己小的先走（兩台互相等就死了），避免在路口撞在一起、卡成一團（使用者：要避免出車禍，不然會塞車）
        if (o.parked || o.id > c.id) continue;
        const f2 = rx * fx + rz * fz, la = -rx * fz + rz * fx, a1 = -fz * o.fx + fx * o.fz, a2 = fz * o.fz + fx * o.fx, b1 = fx * o.fx + fz * o.fz, b2 = -fx * o.fz + fz * o.fx;
        const extL = Math.abs(a1) * o.len / 2 + Math.abs(a2) * o.w / 2, extF = Math.abs(b1) * o.len / 2 + Math.abs(b2) * o.w / 2;
        if (f2 <= 0 || Math.abs(la) > c.w / 2 + extL + 0.5 || f2 - extF - c.len / 2 > 3 + c.v * 1.0) continue;
        want = Math.min(want, Math.max(0, f2 - extF - c.len / 2 - 1.2) * 1.2);
        continue;
      }
      const fwd = rx * fx + rz * fz, gap = (o.len + c.len) / 2 + 2.6;
      if (fwd <= 0 || fwd > gap + look || Math.abs(-rx * fz + rz * fx) > (o.w + c.w) / 2 - 0.1) continue;
      want = Math.min(want, Math.max(0, fwd - gap) * 1.2);
    }
    // 公車是一個 12 × 2.5 公尺的長方形障礙：不管從哪個方向來（跟在後面、橫向穿越、對向轉彎），
    // 只要照現在的方向開下去會撞上車身就減速停下來。外側車道夠寬，公車靠左一點走，機車還是能從右邊過去
    const hit = busAhead(c.x, c.z, fx, fz, c.w / 2 + 0.25);
    if (hit >= 0) {
      const gap = hit - c.len / 2;
      if (gap < look + 3) want = Math.min(want, Math.max(0, gap - 2.4) * 1.2);
    }
    // 禮讓正在過馬路的行人
    for (const p of peds) {
      if (!p.walking) continue;
      const qx = p.x - c.x, qz = p.z - c.z;
      if (qx > 12 || qx < -12 || qz > 12 || qz < -12) continue;
      const f = qx * fx + qz * fz;
      if (f > 0 && f < c.len / 2 + 5 && Math.abs(-qx * fz + qz * fx) < c.w / 2 + 2.2) want = 0;
    }

    // 停了一陣子之後要再起步，會有一點反應時間（綠燈亮了不會整排車同時衝出去）
    if (c.v < 0.15) {
      c.still += dt;
      if (want > 0.5) {
        if (c.still > 1.2 && c.react <= 0 && !c.going) c.react = rand(0.35, 1.0);
        c.going = true;
        if (c.react > 0) { c.react -= dt; want = 0; }
      } else c.going = false;
    } else { c.still = 0; c.react = 0; c.going = false; }

    // 轉向目標：在路段上時瞄準自己車道線前方 8 公尺的點，前面有違停車就先往左偏過去
    let ax = c.tx, az = c.tz;
    if (c.phase === 0) {
      const rX = -c.d.z, rZ = c.d.x;
      let eff = c.off;
      for (const p of parked) {
        if (p.d.x !== c.d.x || p.d.z !== c.d.z) continue;
        const px = p.x - c.x, pz = p.z - c.z, f = px * c.d.x + pz * c.d.z;
        if (f < -(p.len + c.len) / 2 - 2 || f > 26 || Math.abs(px * rX + pz * rZ) > 12) continue;
        eff = Math.min(eff, p.off - p.w / 2 - (c.kind === 'scooter' ? 0.7 : 0.5) - c.w / 2);
        break;
      }
      const nx = c.ni * CELL + rX * eff, nz = c.nj * CELL + rZ * eff;
      const al = Math.min((c.x - nx) * c.d.x + (c.z - nz) * c.d.z + 8, -c.back);
      ax = nx + c.d.x * al; az = nz + c.d.z * al;
    }

    if (c.phase === 1 && c.wp) { if (Math.hypot(c.wp.x - c.x, c.wp.z - c.z) < 3.2) c.wp = null; else { ax = c.wp.x; az = c.wp.z; } }

    // 煞車燈：明顯在減速，或停著不動時亮。方向燈：快到路口要轉彎、正在轉彎、或正在變換車道時閃
    const braking = want < c.v - 0.4 || (c.v < 0.3 && want < 0.3);
    if (c.lcT > 0) c.lcT -= dt;
    const sig = c.phase === 1 ? c.sig : c.turn && c.phase === 0 && dist < 38 && !c.twoStage ? c.turn : c.lcT > 0 ? c.lcSig : null;
    if (c.phase === 0) c.sig = c.turn && !c.twoStage ? c.turn : null;   // 進路口後沿用進來前的方向燈
    ud.brake.visible = braking;
    ud.L.visible = blink && sig === 'L';
    ud.R.visible = blink && sig === 'R';

    c.waiting = mustStop || c.react > 0;   // 等紅燈或起步反應中不算卡住
    c.v += clamp(want - c.v, -9 * dt, c.acc * dt);
    const turn = (c.v / 3.5) * dt;
    c.h += clamp(angDiff(Math.atan2(ax - c.x, az - c.z), c.h), -turn, turn);
    const ox = c.x, oz = c.z, oh = c.h;
    c.x += Math.sin(c.h) * c.v * dt;
    c.z += Math.cos(c.h) * c.v * dt;
    // 下一步會撞到別的車、行人或公車（原本沒有重疊）：留在原地等；號誌桿則被推開
    if (c.v > 0.05 && blockedAt(c, c.x, c.z, c.h) && !blockedAt(c, ox, oz, oh)) { c.x = ox; c.z = oz; c.h = oh; c.v = 0; }
    pushOutOfPoles(c);
    if (arrived) {
      if (c.phase === 1) targetExit(c);
      else if (c.phase === 2) { c.phase = 3; c.v = 0; c.h = Math.atan2(c.nd.x, c.nd.z); }
      else if (!mustStop) proceed(c, dt);
    }
    syncMesh(c);
  }
  unjamT += dt;
  if (unjamT > 0.5) { unjamT = 0; unjam(); }
}

// 清掉卡住或疊在一起的車（使用者：一般關卡要避免車禍造成塞車）：離公車 30 公尺以外、停著不動超過 14 秒（不是等紅燈）、或跟別台車疊在一起的，原地換成別處新生的一台
function unjam() {
  const bad = new Set();
  for (const c of act) {
    if (c.parked) continue;
    c.stuckT = c.v < 0.2 && !c.waiting && c.phase !== 3 ? (c.stuckT || 0) + 0.5 : 0;
    if (c.stuckT > 14 && Math.hypot(c.x - bg.x, c.z - bg.z) > 30) bad.add(c);
  }
  for (let i = 0; i < act.length; i++) {
    const c = act[i]; if (c.parked) continue;
    for (let j = i + 1; j < act.length; j++) {
      const o = act[j]; if (o.parked) continue;
      if (Math.hypot(o.x - c.x, o.z - c.z) < Math.min(1.3, (c.w + o.w) / 2 * 0.7)) { const w = o.id > c.id ? o : c; if (Math.hypot(w.x - bg.x, w.z - bg.z) > 30) bad.add(w); }
    }
  }
  for (const c of bad) {
    scene.remove(c.mesh); const k = cars.indexOf(c); if (k >= 0) cars.splice(k, 1); const a = act.indexOf(c); if (a >= 0) act.splice(a, 1);
    spawnCar(c.kind);
  }
}