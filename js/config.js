// 常數與小工具：道路規格、彎曲座標轉換、總站、動力系統數值
export const WORLD = 600;      // 城市平面 600 × 600 公尺（路網在 js/roadnet.js）
export const WHEELBASE = 6, LIMIT_KMH = 50;
// 公車：長 12 公尺、軸距 6、前懸 2.7、後懸 3.3。BODY_MID 是車身中心在後軸前方多遠；
// BODY_Z 是車身模型（照 z = -3 ~ 9 寫的）要往後移多少，後懸才會是 3.3
export const BODY_MID = 2.7, BODY_Z = -0.3;
// 目前這台車的尺寸（城市是 12 公尺公車，駕訓班是教練車；換關卡時 bus.js 的 setBusModel 會改）：軸距、車尾與車頭的 z、車身中心離後軸多遠
export const WET_GRIP = 4.2;   // 濕地輪胎加速度上限（m/s²），見 bus.js
export const dims = { wb: 6, zr: -3.3, zf: 8.7, mid: 2.7 };
// 載重：空車 12 噸，每位乘客 65 公斤（載滿約 16 噸）。乘客越多，同樣的油門加速越慢、同樣的煞車力道減速也越慢
export const BUS_MASS = 12000, PAX_MASS = 65;

// ───────── 道路規格 ─────────
// 三種道路：L 大道（單向三線、中央分隔島）、M 一般道路（單向兩線、雙黃線）、S 巷道（單向一線、黃虛線）。
// 每條車道都是 3.5 公尺（市區車道實際平均寬度約 3.0～3.5，要比大客車含後照鏡的寬度寬）；EDGE 是最外側車道到人行道之間的路面邊線空間。
// median：最內側車道線離道路中心線多遠。大道的分隔島半寬 ISLAND（路緣，全寬 4 m；2026-12-07 使用者覺得 6.5 m 太寬），再留 0.25 公尺到車道線；接近有左轉延伸車道的路口時，分隔島往中線縮，讓出一條左轉車道（js/roadnet.js）
export const EDGE = 0.4, LANE_W = 3.5, ISLAND = 2.0, ISLAND_N = 0.4;
function roadType(name, widths, median = 0, extra = {}) {
  const lanes = [], bounds = [median];   // lanes：各車道中心離中線的距離；bounds：各車道線離中線的距離
  let x = median;
  for (const w of widths) { lanes.push(x + w / 2); x += w; bounds.push(x); }
  return { name, n: widths.length, lanes, bounds, half: x + EDGE, median, ...extra };
}
// N：窄分隔島的大道（2026-12-07 使用者給高雄的照片：寬約 0.8 公尺的水泥分隔島、不種灌木，鼻端漆黃黑斜紋），名字也是 'L'，其他判斷都當大道；
// 島太窄讓不出左轉延伸車道，保護左轉路口改用最內側車道專用左轉。island 是分隔島半寬（路緣離中線）
export const TYPES = { L: roadType('L', [LANE_W, LANE_W, LANE_W], ISLAND + 0.25, { island: ISLAND }), N: roadType('L', [LANE_W, LANE_W, LANE_W], ISLAND_N + 0.25, { island: ISLAND_N, narrow: true }), M: roadType('M', [LANE_W, LANE_W]), S: roadType('S', [LANE_W]) };
// ───────── 道路中心線的形狀（路網在 js/roadnet.js；放這裡是因為關卡設定 levels.js 也要用，選單載入時不用算整個路網）─────────
export const coastZ = (x) => 600 - 38 * Math.sin(Math.PI * (x - 300) / 300);   // 海濱路：沿海往北彎出去，最多 38 m
export const alleyX = (z) => 215 + 9 * Math.sin(z * Math.PI / 160);             // 老街巷：沒有照棋盤拉直，左右彎曲 ±9 m
// 斜向大道：從西南角 (228, 600) 偏北約 34 度斜切，穿過市中心圓環 (300, 492) 與中華路口，接近建國路時以半徑 45 m 往右彎成正東，
// 跟建國路正交（原規劃直接斜交建國路約 34 度，路口會長達百公尺、又跟北環大道路口擠在一起），再以東興路接到東邊路。
// 彎道到建國路前留 22 m 直線：路口的街角圓弧是照直線路緣算的
export const DU = { x: 372 / Math.hypot(372, 558), z: -558 / Math.hypot(372, 558) };
export const DR = { x: -DU.z, z: DU.x }, ARC_R = 45, ARC_END = 509 - 22;
export const ARC0 = { x: ARC_END - ARC_R * DR.x }; ARC0.z = 492 + (ARC0.x - 300) / DU.x * DU.z;
export const ARC_C = { x: ARC0.x + DR.x * ARC_R, z: ARC0.z + DR.z * ARC_R };
export const EAST_Z = ARC_C.z - ARC_R;   // 東興路（斜向大道彎成正東後接到東邊路）
export const D301 = 228 + 299 / 1.5;   // 斜向大道與中華路（z = 301）的交點
export const BAY_SHIFT = 0.17;   // 公車停靠位置：外側車道中心再往路緣這麼多（world.js 擺停靠區、markings.js 算停靠區橫線接紅線的位置）
export const BAY_L = 15;   // 公車停靠區標線長度；world.js 的路面邊線在這一段會斷開
// ───────── 總站（一般關卡的起點與終點）─────────
// 在北環大道南側、中山路西邊的街廓挖一個缺口，裡面是七個並排的倒車入庫車位，中間那格是玩家的，
// 其他車位停著別台公車（沒有路線號碼與站名）。車頭朝北（朝馬路）倒進去停：一開場要開出來，最後一站之後要倒回去。
export const DEPOT = (() => {
  // 參考真實總站（新店客運新店站空拍， .agents/memory/images/city/總站-新店客運空拍.jpg）：一大片空地，車子整排停好，前面有很大的迴轉空間。
  // 規格：標準大客車 12.2 × 2.5 公尺（內政部設計車種）；車位每格 4.2 公尺寬、深 13.5 公尺（車長加 1.5）；前面倒車用的空地 22 公尺深（使用者：先右轉切進來、左轉、再倒車入庫，空地要夠深，不用佔住馬路車道）；7 格並排
  const bw = 4.2, n = 7, A = 22, B = 13.5, D = A + B, ROAD_Z = 100, ROAD = TYPES.L;   // 在北環大道（z = 100）南側、中山路（x = 100）西邊的街廓
  const hw = n * bw / 2 + 1.5;                                              // 缺口半寬
  const xc = 40, z0 = ROAD_Z + ROAD.half;   // 放在街廓 (0,1) 靠西邊（離最近的紅綠燈路口 (1,1) 有 60 公尺以上，開出來不會馬上遇到紅綠燈；使用者）；z0：馬路邊（人行道緣）
  const zBack = z0 + D - 0.8;                                                // 車尾貼著後牆（留 0.8 公尺）
  const d = { name: '青禾總站', roadZ: ROAD_Z, bw, n, A, B, D, hw, xc, z0, gateHalf: 6, wallZ: z0 + 1.7, h: Math.PI, cx: xc, cz: zBack - 6 };   // cx, cz：停好時車身中心（12 公尺長）的位置（格子座標）
  // 總站使用獨立的場地座標（使用者：不要被城市的彎曲推歪）：用一個固定的平移加旋轉把格子座標轉成世界座標，
  // 原點取在玩家停好時的車身中心（那裡跟 warp 完全一致，玩家出庫、入庫的判定才對得上），旋轉角取那一點格子 +z 方向在世界的朝向。
  // 要在 warp 之後才能算，所以第一次用到才算並記下來
  let c0 = null, th = 0, sa = 0, ca = 1;
  const init = () => {
    if (c0) return;
    c0 = warp(d.xc, d.z0);   // 原點取在馬路邊、停車場中央：靠馬路的口跟實際路邊對得上（越往南越靠 warp 的推歪，但那裡是停車場裡面，用長方形就好）
    // 旋轉角取「馬路在這裡的走向」（往東的切線），不是格子 +z 方向的朝向：城市的彎曲對 x、z 兩個方向的推歪不一樣，用 +z 方向會讓停車場的邊跟馬路邊差到 3 公尺
    const a = warp(d.xc - 1, d.z0), b = warp(d.xc + 1, d.z0);
    th = -Math.atan2(b.z - a.z, b.x - a.x);
    sa = Math.sin(th); ca = Math.cos(th);
  };
  d.th = () => { init(); return th; };
  d.local = (wx, wz) => { init(); const ux = wx - c0.x, uz = wz - c0.z; return [d.xc + ux * ca - uz * sa, d.z0 + ux * sa + uz * ca]; };   // 世界座標轉回停車場座標（w 的反運算）
  d.localInto = (wx, wz, out) => { init(); const ux = wx - c0.x, uz = wz - c0.z; out.x = d.xc + ux * ca - uz * sa; out.z = d.z0 + ux * sa + uz * ca; return out; };
  d.pose = (wx, wz, h) => { const [lx, lz] = d.local(wx, wz); return { dx: lx - d.cx, dz: lz - d.cz, dh: angDiff(h - th, d.h) }; };   // 車身中心（世界座標）與朝向相對於中間車位的偏差
  // 從招牌側門柱沿場地繞到另一端。圍欄、地磚和車身碰撞共用中心線。
  const front = d.wallZ, back = z0 + D + .2, side = hw + .2;
  const outline = [[xc - d.gateHalf - .2, front]];
  const arc = (x, z, radius, start) => {
    const steps = Math.max(4, Math.ceil(radius * 0.8));
    for (let i = 0; i <= steps; i++) {
      const a = (start - i / steps) * Math.PI / 2;
      outline.push([xc + x + radius * Math.cos(a), z + radius * Math.sin(a)]);
    }
  };
  arc(-side + 5.6, front + 5.6, 5.6, -1);
  arc(-side + 2, back - 2, 2, 2);
  arc(side - 2, back - 2, 2, 1);
  arc(side - 8.6, front + 8.6, 8.6, 0);
  outline.push([xc + d.gateHalf + .2, front]);
  d.outline = outline;
  d.walls = outline.slice(1).map(([x,z], i) => {
    const [ax,az] = outline[i], dx = x - ax, dz = z - az, len = Math.hypot(dx,dz);
    return { x:(x+ax)/2, z:(z+az)/2, len, angle:Math.atan2(-dz,dx), nx:dz/len, nz:-dx/len };
  });
  const local = {};
  d.contains = (wx, wz, tol = 0) => {
    const {x,z} = d.localInto(wx,wz,local);
    if (Math.abs(x-xc) > hw+tol || z < z0-tol || z > z0+D+tol) return false;
    if (Math.abs(x-xc) <= d.gateHalf+tol) return true;
    return d.walls.every(w => (x-w.x)*w.nx + (z-w.z)*w.nz >= .15-tol);
  };
  d.w = (x, z) => { init(); const dx = x - d.xc, dz = z - d.z0; return [c0.x + dx * ca + dz * sa, c0.z - dx * sa + dz * ca]; };   // 格子 +x → 世界 (cos th, -sin th)，格子 +z → (sin th, cos th)
  d.box = { left: xc - d.gateHalf, right: xc + d.gateHalf, north: ROAD_Z + ROAD.median, south: ROAD_Z + ROAD.bounds[ROAD.n] };   // 黃網線：往東的三個車道（分隔島到外側車道線）
  d.island = [xc - d.gateHalf - 3, xc + d.gateHalf + 3];   // 分隔島在總站出入口斷開（往西的車左轉進站）
  // 前牆前面的人行道（2026-12-08 使用者：以前牆跟馬路之間是一條柏油空隙，要接回人行道、可以兩人並行）：淨寬 1.5 m（牆面在 z0 + 1.5），
  // 出入口那段跟停車場同高（分塊混凝土），兩側各 ramp 公尺斜坡（人行道色）接回人行道高度（使用者選）；斜坡與出入口都算路面，其他段壓上去算壓到路緣石
  d.walkZ = d.wallZ - 0.2; d.ramp = 2.4;
  d.onWalk = (lx, lz) => lz > z0 && lz < d.walkZ && Math.abs(lx - xc) > d.gateHalf + d.ramp && Math.abs(lx - xc) < hw + 0.4;   // 停車場座標（DEPOT.local）
  return d;
})();
// 圓角讓路緣往後退：離圓角起點 u 公尺的地方，路緣比直線的路邊多退了幾公尺（半徑 R）
export const curbBack = (R, u) => (u >= R ? 0 : R - Math.sqrt(R * R - (R - u) * (R - u)));
export const XWALK = 3;           // 斑馬線離路口邊緣的距離，斑馬線寬 3 公尺
export const STOP_LINE = 8.2;     // 停止線離路口邊緣的距離（有機車停等區時，這條是機車的停止線）。斑馬線在路口邊緣外 3～6 m，停止線（寬 0.4）離斑馬線淨距 2 m（設置規則第 170 條：原則 2～3 m；以前 6.8 只有 0.6 m，#11 追蹤項 11）
export const MOTO_BOX = 4.2;      // 機車停等區的深度；汽車的停止線再往後這麼多
export const SINGLE_BACK = 7;   // 單線道（巷道）的停止線再往後這麼多：大車要有空間轉進、轉出路口。大客車右轉進巷道時車尾會甩進對向車道，離路口邊緣最遠約 4.9（從大道）、8.4（從一般道路）、11.9（從巷道）公尺（2026-11-30 運動學量的），停止線在有號誌路口離邊緣 6.8 + 7 = 13.8 公尺才不會擋到

// 道路平面 → 世界座標：兩次依序剪切，讓直路有一點自然的起伏（彎道由路網本身的形狀表現）。反向依相反順序扣回。
const fx = z => 4.5 * Math.sin(z * 0.024 + 0.6);
const dfx = z => 0.108 * Math.cos(z * 0.024 + 0.6);
const fz = x => 3.5 * Math.sin(x * 0.0286 + 1.9);
const dfz = x => 0.1001 * Math.cos(x * 0.0286 + 1.9);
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
export const rpmPerMs = (g) => REDLINE / (GEAR_TOP[g] / 3.6);
export const CLUTCH_BITE = 0.75;   // 踏板深度低於此值開始接合
export const CLUTCH_RANGE = 0.5;   // 從開始接合到完全接合的踏板行程

export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const rand = (a, b) => a + Math.random() * (b - a);
export const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const TAU = Math.PI * 2;
export function angDiff(a, b) {
  let d = a - b;
  if (d > Math.PI || d < -Math.PI) {
    d = (d + Math.PI) % TAU;
    if (d < 0) d += TAU;
    d -= Math.PI;
  }
  return d;
}
export const rightOf = (d) => ({ x: -d.z, z: d.x });
export const leftOf = (d) => ({ x: d.z, z: -d.x });
export const $ = (id) => document.getElementById(id);