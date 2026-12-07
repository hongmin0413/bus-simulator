// 常數與小工具：道路規格、彎曲座標轉換、動力系統數值
export const N = 6;            // 每邊街廓數
export const CELL = 100;       // 舊版街廓尺度；供最近路口索引初估
export const WORLD = N * CELL;
export const EAST = [0, 100, 215, 299, 417, 509, WORLD];
export const SOUTH = [0, 100, 211, 301, 385, 492, WORLD];
export const blockLength = (i, j, d) => d.x ? Math.abs(EAST[i + d.x] - EAST[i]) : Math.abs(SOUTH[j + d.z] - SOUTH[j]);
export function streetPosition(nodes, address) {
  const i = Math.min(N - 1, Math.floor(address));
  return nodes[i] + (nodes[i + 1] - nodes[i]) * (address - i);
}
// CAP：載客上限 = 車上畫得出來的位置：25 個座位（後方 16、車尾長椅 4、前面博愛座 5）加 20 個站位（走道、行李區、輪椅區、車門旁）；真實 12 公尺低地板公車約 60 人，但車廂模型放不下那麼多人
export const WHEELBASE = 6, CAP = 45, LIMIT_KMH = 50;
// 公車：長 12 公尺、軸距 6、前懸 2.7、後懸 3.3。BODY_MID 是車身中心在後軸前方多遠；
// BODY_Z 是車身模型（照 z = -3 ~ 9 寫的）要往後移多少，後懸才會是 3.3
export const BODY_MID = 2.7, BODY_Z = -0.3;
// 目前這台車的尺寸（城市是 12 公尺公車，駕訓班是教練車；換關卡時 bus.js 的 setBusModel 會改）：軸距、車尾與車頭的 z、車身中心離後軸多遠
export const dims = { wb: 6, zr: -3.3, zf: 8.7, mid: 2.7 };
// 載重：空車 12 噸，每位乘客 65 公斤（載滿約 16 噸）。乘客越多，同樣的油門加速越慢、同樣的煞車力道減速也越慢
export const BUS_MASS = 12000, PAX_MASS = 65;

// ───────── 道路規格 ─────────
// 三種道路：L 大道（單向三線）、M 一般道路（單向兩線）、S 巷道（單向一線）。
// widths 是由中線往外各車道的寬度；每條車道都是 3.5 公尺（市區車道實際平均寬度約 3.0～3.5，要比大客車含後照鏡的寬度寬）。
// EDGE 是最外側車道到人行道之間的路面邊線空間。
// 北側東行集散道：兩個 32 m 漸變段，中段只保留內側車道。
export function northShoulder(x) {
  const t = Math.max(0, Math.min(1, (x - 156) / 32, (356 - x) / 32));
  return 3.5 * t * t * (3 - 2 * t);
}
export const EDGE = 0.4;
export const stopAlong = (i, j, d) => i === 1 && j === 2 && d.z === -1 ? 32 : blockLength(i, j, d) / 2;
export const BAY_L = 15;   // 公車停靠區標線長度（在路段正中間）；world.js 的路面邊線在這一段會斷開
function roadType(name, widths) {
  const lanes = [], bounds = [0];   // lanes：各車道中心離中線的距離；bounds：各車道線離中線的距離
  let x = 0;
  for (const w of widths) { lanes.push(x + w / 2); x += w; bounds.push(x); }
  return { name, n: widths.length, lanes, bounds, half: x + EDGE };
}
export const LANE_W = 3.5;
const TYPES = { L: roadType('L', [LANE_W, LANE_W, LANE_W]), M: roadType('M', [LANE_W, LANE_W]), S: roadType('S', [LANE_W]) };
// 第 0～6 條路各是哪一種（縱向、橫向各一組）。關卡路線主要走第 1、3、5 條，進階關卡會經過巷道
export const ROAD_V = ['M', 'L', 'S', 'M', 'S', 'L', 'M'].map((k) => TYPES[k]);   // 縱向道路（沿 z），x = EAST[i]
export const ROAD_H = ['M', 'L', 'M', 'M', 'S', 'L', 'M'].map((k) => TYPES[k]);   // 橫向道路（沿 x），z = SOUTH[j]
// ───────── 總站（一般關卡的起點與終點）─────────
// 在街廓 (0, 1) 靠第一條路（往東開的那條）右側（南邊）挖一個缺口，裡面是三個並排的倒車入庫車位（每格 4.5 公尺），中間那格是玩家的，
// 左右兩格停著別台公車（沒有路線號碼與站名）。車頭朝北（朝馬路）倒進去停：一開場要開出來，最後一站之後要倒回去。
export const DEPOT = (() => {
  // 參考真實總站（新店客運新店站空拍，images/city-bus/總站-新店客運空拍.jpg）：一大片空地，車子整排停好，前面有很大的迴轉空間。
  // 規格：標準大客車 12.2 × 2.5 公尺（內政部設計車種）；車位每格 4.2 公尺寬、深 13.5 公尺（車長加 1.5）；前面倒車用的空地 22 公尺深（使用者：先右轉切進來、左轉、再倒車入庫，空地要夠深，不用佔住馬路車道）；7 格並排
  const bw = 4.2, n = 7, A = 22, B = 13.5, D = A + B, i = 0, j = 1;
  const hw = n * bw / 2 + 1.5;                                              // 缺口半寬
  const xc = 40, z0 = SOUTH[j] + ROAD_H[j].half;   // 放在街廓 (0,1) 靠西邊（離最近的紅綠燈路口 (1,1) 有 60 公尺以上，開出來不會馬上遇到紅綠燈；使用者）；z0：馬路邊（人行道緣）
  const zBack = z0 + D - 0.8;                                                // 車尾貼著後牆（留 0.8 公尺）
  const d = { i, j, bw, n, A, B, D, hw, xc, z0, gateHalf: 6, wallZ: z0 + 1.2, h: Math.PI, cx: xc, cz: zBack - 6 };   // cx, cz：停好時車身中心（12 公尺長）的位置（格子座標）
  // 總站是一個正正方方的長方形（使用者：不要被城市的彎曲推歪）：用一個固定的平移加旋轉把格子座標轉成世界座標，
  // 原點取在玩家停好時的車身中心（那裡跟 warp 完全一致，玩家出庫、入庫的判定才對得上），旋轉角取那一點格子 +z 方向在世界的朝向。
  // 要在 warp 之後才能算，所以第一次用到才算並記下來
  let c0 = null, th = 0;
  const init = () => {
    if (c0) return;
    c0 = warp(d.xc, d.z0);   // 原點取在馬路邊、停車場中央：靠馬路的口跟實際路邊對得上（越往南越靠 warp 的推歪，但那裡是停車場裡面，用長方形就好）
    // 旋轉角取「馬路在這裡的走向」（往東的切線），不是格子 +z 方向的朝向：城市的彎曲對 x、z 兩個方向的推歪不一樣，用 +z 方向會讓停車場的邊跟馬路邊差到 3 公尺
    const a = warp(d.xc - 1, d.z0), b = warp(d.xc + 1, d.z0);
    th = -Math.atan2(b.z - a.z, b.x - a.x);
  };
  d.th = () => { init(); return th; };
  d.local = (wx, wz) => { init(); const sa = Math.sin(th), ca = Math.cos(th), ux = wx - c0.x, uz = wz - c0.z; return [d.xc + ux * ca - uz * sa, d.z0 + ux * sa + uz * ca]; };   // 世界座標轉回停車場座標（w 的反運算）
  d.pose = (wx, wz, h) => { const [lx, lz] = d.local(wx, wz); return { dx: lx - d.cx, dz: lz - d.cz, dh: Math.atan2(Math.sin(h - th - d.h), Math.cos(h - th - d.h)) }; };   // 車身中心（世界座標）與朝向相對於中間車位的偏差
  d.contains = (wx, wz, tol = 0) => { const [lx, lz] = d.local(wx, wz); return lx > d.xc - d.hw - tol && lx < d.xc + d.hw + tol && lz > d.z0 - tol && lz < d.z0 + d.D + tol; };   // 世界座標是不是在長方形停車場裡
  d.w = (x, z) => { init(); const dx = x - d.xc, dz = z - d.z0, sa = Math.sin(th), ca = Math.cos(th); return [c0.x + dx * ca + dz * sa, c0.z - dx * sa + dz * ca]; };   // 格子 +x → 世界 (cos th, -sin th)，格子 +z → (sin th, cos th)
  d.box = { left: xc - d.gateHalf, right: xc + d.gateHalf, north: SOUTH[j], south: SOUTH[j] + ROAD_H[j].n * LANE_W };
  return d;
})();
// 朝 d 方向行駛、前後的路口是 (i, j) 時：自己這條路、與之交叉的那條路
export const ownRoad = (d, i, j) => (d.x ? ROAD_H[j] : ROAD_V[i]);
export const crossRoad = (d, i, j) => (d.x ? ROAD_V[i] : ROAD_H[j]);
// 路口轉角人行道的圓角半徑：有大道的路口 10 公尺、兩條巷道交會 6 公尺、其餘 8 公尺
// （實務上市區路口的轉角半徑多在 6～12 公尺，大型車多的幹道用大的）
export const cornerR = (i, j) => (ROAD_V[i].n === 3 || ROAD_H[j].n === 3 ? 10 : ROAD_V[i].n === 1 && ROAD_H[j].n === 1 ? 6 : 8);
// 圓角讓路緣往後退：離路口邊緣 u 公尺的地方，路緣比直線的路邊多退了幾公尺
export const curbBack = (R, u) => (u >= R ? 0 : R - Math.sqrt(R * R - (R - u) * (R - u)));
export const XWALK = 3;           // 斑馬線離路口邊緣的距離，斑馬線寬 3 公尺
export const STOP_LINE = 6.8;     // 停止線離路口邊緣的距離（有機車停等區時，這條是機車的停止線）
export const MOTO_BOX = 4.2;      // 機車停等區的深度；汽車的停止線再往後這麼多
export const SINGLE_BACK = 7;   // 單線道（巷道）的停止線再往後這麼多：大車要有空間轉進、轉出路口。大客車右轉進巷道時車尾會甩進對向車道，離路口邊緣最遠約 4.9（從大道）、8.4（從一般道路）、11.9（從巷道）公尺（2026-11-30 運動學量的），停止線在有號誌路口離邊緣 6.8 + 7 = 13.8 公尺才不會擋到（原本 3.5：10.3，巷道轉巷道會擋；使用者：要再退多一點）
// 該方向有沒有機車停等區：有紅綠燈、而且至少兩線
export const hasBox = (d, i, j) => hasLight(i, j) && ownRoad(d, i, j).n >= 2;
// 機車待轉區：有紅綠燈、而且開進去的路與交叉的路都至少兩線（路比較小的路口沒有待轉格，使用者）
export const hasTurnBox = (d, i, j) => hasLight(i, j) && ownRoad(d, i, j).n >= 2 && crossRoad(d, i, j).n >= 2;
// 汽車（與公車）的停止線離路口中心多遠；單線道再往後 SINGLE_BACK（機車也一樣）
export const stopDist = (d, i, j, scooter) =>
  crossRoad(d, i, j).half + (hasLight(i, j) ? STOP_LINE + (!scooter && hasBox(d, i, j) ? MOTO_BOX : 0) : 0.8) + (ownRoad(d, i, j).n === 1 ? SINGLE_BACK : 0);

// 兩次依序剪切。反向依相反順序扣回，強彎仍有唯一反解。
const fx = z => 4.5 * Math.sin(z * 0.024 + 0.6);
const dfx = z => 0.108 * Math.cos(z * 0.024 + 0.6);
function bend(x, derivative) {
  const t = (x - 332) / 90;
  if (Math.abs(t) >= 1) return 0;
  const u = 1 - t * t;
  return derivative ? -96 / 90 * t * u : 24 * u * u;
}
const fz = x => 3.5 * Math.sin(x * 0.0286 + 1.9) + bend(x, false);
const dfz = x => 0.1001 * Math.cos(x * 0.0286 + 1.9) + bend(x, true);
export function warp(x, z, out = {}) {
  out.x = x + fx(z);
  out.z = z + fz(out.x);
  return out;
}
export function unwarp(wx, wz, out = {}) {
  const v = wz - fz(wx);
  out.x = wx - fx(v);
  out.z = v;
  return out;
}
export function warpH(x, z, h) {
  const wx = x + fx(z);
  const dz = Math.cos(h);
  const dx = Math.sin(h) + dfx(z) * dz;
  return Math.atan2(dx, dz + dfz(wx) * dx);
}
export function unwarpH(x, z, h) {
  const wx = x + fx(z);
  const dx = Math.sin(h), dz = Math.cos(h) - dfz(wx) * dx;
  return Math.atan2((dx - dfx(z) * dz), dz);
}

// ───────── 動力系統 ─────────
export const SIGNAL_PERIOD = 0.60, ALERT_BEEP_DURATION = 0.20; // 方向燈與倒車警報共用的週期及聲長（秒）
export const IDLE = 600, REDLINE = 2400;
// 齒比參考一般 6 速手排大客車（最高檔直接傳動、後軸比約 4.9、22.5 吋輪胎）
export const GEAR_TOP = { 1: 14, 2: 24, 3: 36, 4: 52, 5: 74, 6: 98, R: 12 };          // 2400 rpm 時的時速
export const GEAR_ACC = { 1: 3.2, 2: 2.6, 3: 2.0, 4: 1.6, 5: 1.2, 6: 0.85, R: 2.6 }; // 引擎滿扭力時的加速度
export const SHIFT_UP = 1750, SHIFT_DOWN = 800;   // 儀表提示升檔、降檔的轉速
export const rpmPerMs = (g) => REDLINE / (GEAR_TOP[g] / 3.6);
export const CLUTCH_BITE = 0.75;   // 踏板深度低於此值開始接合
export const CLUTCH_RANGE = 0.5;   // 從開始接合到完全接合的踏板行程

export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const rand = (a, b) => a + Math.random() * (b - a);
export const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
export const angDiff = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b));
export const rightOf = (d) => ({ x: -d.z, z: d.x });
export const leftOf = (d) => ({ x: d.z, z: -d.x });
export const inGrid = (i, j) => i >= 0 && i <= N && j >= 0 && j <= N;
export const protectedJunction = (i, j) => i === 1 && j === 1;
export function hasStreet(i, j, d) {
  if (!inGrid(i, j) || !inGrid(i + d.x, j + d.z)) return false;
  return !(i === 4 && d.z && Math.min(j, j + d.z) === 0);
}
export const hasLight = (i, j) => i >= 1 && i < N && j >= 1 && j < N;
export function nodeOf(v, nodes) {
  const i = clamp(Math.round(v / CELL), 0, N);
  if (i && v < (nodes[i - 1] + nodes[i]) / 2) return i - 1;
  if (i < N && v > (nodes[i] + nodes[i + 1]) / 2) return i + 1;
  return i;
}

// 格子座標 (x, z) 是不是在路面上；tol > 0 表示允許超出路緣一點
export function onRoad(x, z, tol = 0) {
  const i = nodeOf(x, EAST), j = nodeOf(z, SOUTH), hv = ROAD_V[i].half, hh = ROAD_H[j].half;
  if (x < -ROAD_V[0].half - tol || x > WORLD + ROAD_V[N].half + tol || z < -ROAD_H[0].half - tol || z > WORLD + ROAD_H[N].half + tol) return false;
  const u = Math.abs(x - EAST[i]) - hv, w = Math.abs(z - SOUTH[j]) - hh;   // 超出縱向、橫向道路邊緣多少
  if (i === 4 && z > SOUTH[0] && z < SOUTH[1]) return w <= tol;
  if (u <= tol || w <= tol) return true;
  // 路口的四個轉角是圓角：切掉的那一塊也是路面
  const R = cornerR(i, j);
  return u < R && w < R && (R - u) ** 2 + (R - w) ** 2 > (R - tol) ** 2;
}
// 點離路面多遠（公尺）：0 以下表示在路面上。onRoad(x, z, tol) 等於 offRoad(x, z) <= tol 的近似；撞人行道時拿來比較「有沒有更深入」
export function offRoad(x, z) {
  const i = nodeOf(x, EAST), j = nodeOf(z, SOUTH), hv = ROAD_V[i].half, hh = ROAD_H[j].half;
  const out = Math.max(-ROAD_V[0].half - x, x - WORLD - ROAD_V[N].half, -ROAD_H[0].half - z, z - WORLD - ROAD_H[N].half);
  if (out > 0) return out;
  const u = Math.abs(x - EAST[i]) - hv, w = Math.abs(z - SOUTH[j]) - hh;
  if (i === 4 && z > SOUTH[0] && z < SOUTH[1]) return w;
  if (u <= 0 || w <= 0) return Math.min(u, w);
  const R = cornerR(i, j);
  if (u < R && w < R) return R - Math.hypot(R - u, R - w);   // 圓角轉角：離圓弧多遠
  return Math.min(u, w);
}
export const $ = (id) => document.getElementById(id);