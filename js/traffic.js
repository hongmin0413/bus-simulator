// 路上的其他車輛：小客車、計程車、小貨車、機車，以及路邊違停的車。全部在道路平面座標上沿路網（roadnet.js）移動，畫的時候才轉成世界座標
import { hillY, worldHillY } from './hill.js';
import { hillEntry, hillSeeds, hillTrack, hillPose, onHill, startHill, hillSpeed } from './hill-traffic.js';
import { dims, EDGE, warp, warpH, clamp, rand, pick, angDiff, rightOf, DEPOT } from './config.js';
import { cubicPath, pathIndex, pathTurn, vehiclePath, isRude, goesFirst, crossingRoom } from './traffic-path.js';
import { NODES, HALVES, hillRoad, laneAllows, laneFor, EXT_LANE, phaseState, clearanceWindow, yieldsTo, ringComing, lwaitPos, protectedLeft, junctionPath, laneCenter } from './roadnet.js';
import { CAR_FLOATS, CAR_META_STRIDE, ID_TO_KIND, viewSnapshot } from './sim-layout.js';
import { packGeometry } from './geometry-pack.js';
import { cacheGet, cachePut, createBlobPacker, serializeGeometry, deserializeGeometry } from './geom-cache.js';
import { THREE, scene, UNIT, boxGeo, multiTintMat, mergeParts, basic, lightFor, PHYS, OBSTACLES, freezeStatic, indexGeometry, instanceGeometry } from './world.js';
import { app, bg, bus } from './state.js';
import { peds, curbHeight } from './peds.js';
import { SHAPES, busShape, body, bodyInto, bodyIntoSC, gap, postGap, pedShape } from './collide.js';
import { issuePlate, plateShader } from './vehicle-plates.js';
import { vehicleModel, WIPER_GLSL, WIPER_SWING, wheelRadius, coloredBody, scooterLamps, FRONT_RIGHT, REAR_LEFT, REAR_RIGHT } from './vehicle-model.js';
import { setSharedGlowSource } from './lamp-glow.js';
import { vehicleShadeInst } from './scenery.js';
import { RAINCOATS } from './rain-gear.js';
import { env, envClock, envShader, glowing, gripFactor } from './environment.js';
import { wetGlass } from './wet-glass.js';

export const cars = [];   // 每一筆都有 kind、w（車寬）、len（車長），公車碰撞判定會用到；parked = true 是違停車
const parked = [];        // cars 裡違停的那幾台
const parkedByHalf = new Map();
// 分區啟用：只有離公車 range 公尺內的車才會移動與繪製，更遠的車原地凍結並隱藏（離開範圍一小段才會凍結，避免邊界閃爍）。
// 車再多也只有周圍這一圈在耗效能；範圍由關卡的 range 決定（見 levels.js）
export const act = [];    // 這一格有啟用的車（行人也用它，不用掃全部的車）
const pendingCars = [];
let retryTime = 0, retryMisses = 0;   // retryMisses：補車連續失敗次數
let range = 220, carId = 0, unjamT = 0;

// w / len：車寬、車長；vmax：最高速範圍 (m/s)；acc：一般起步的加速度（市區開車不會全油門）
export const KINDS = {
  car: { w: 1.9, len: 4.3, vmax: [9, 13], acc: 2.2 },
  taxi: { w: 1.9, len: 4.4, vmax: [10, 14], acc: 2.6 },
  truck: { w: 2.0, len: 5.2, vmax: [8, 10.5], acc: 1.6 },
  scooter: { w: 0.7, len: 1.9, vmax: [10, 15], acc: 3.6 },
};
// 機車騎的位置：多半貼著路邊，其次是鑽兩個車道中間，少數騎在外側車道正中
// 機車最多能往內騎到哪（車身中心離中線）：大道內側車道禁行機車，只能在最外側車道裡
const scooterMin = (c, road) => road.name === 'L' ? road.bounds[road.n - 1] + c.w / 2 + 0.1 : c.w / 2 + 0.15;
const SCOOTER_PREF = ['edge', 'edge', 'edge', 'split', 'split', 'mid'];
// 這台車在半邊 h 的第 lane 個車道（由內往外，-1 是左轉延伸車道）時，離路中線多遠
function laneOff(c, h, lane) {
  const road = h.type;
  if (c.kind !== 'scooter') return lane === -1 ? (h.ext?.off ?? EXT_LANE.off) : road.lanes[Math.max(0, Math.min(lane, road.n - 1))];
  // 大道內側車道禁行機車（路面有黃字）：鑽車縫也只在最外側車道裡，不壓到旁邊那條車道（2026-12-07 使用者：禁行機車要真的沒有機車）
  if (c.inner > 0 && road.name !== 'L') return road.lanes[0];   // 沒有待轉格、直接左轉的機車先靠內側
  if (c.inner < 0) return road.half - EDGE - 0.75;              // 右轉的先靠路邊
  if (c.pref === 'split' && road.n > 1) return road.bounds[road.n - 1] + 0.6;
  if (c.pref === 'mid') return road.lanes[road.n - 1];
  return road.half - EDGE - 0.75;
}

const CAR_COLORS = [0xf7f7f2, 0x233c57, 0xe3e6e8, 0x464951, 0x832735, 0xbcb6aa, 0xc5c9ce, 0x8795a0, 0x191c21];
const SCOOTER_COLORS = [0x982738, 0x254780, 0xfafafa, 0x212121, 0x686c72, 0x457572, 0xd5aba8];
const JACKET_COLORS = [0x37474f, 0x5d4037, 0x1a237e, 0xfdd835, 0x558b2f, 0xad1457, 0xe0e0e0];
const flasher = basic(0x592100);      // 獨立 buildMesh 用
const brakeLit = basic(0xff2a1a);
const blinkLit = basic(0xff6800);
const mirrorBlink = basic(0xff6800,{side:THREE.DoubleSide});
const geoCache = {};
const cached = (key, make) => (geoCache[key] ||= make());

const glassDS = new THREE.MeshPhongMaterial({ vertexColors: true, side: THREE.DoubleSide,
  transparent: true, opacity: 0.54, depthWrite: false, shininess: 55, specular: 0x65849a });
glassDS.forceSinglePass = true;
const glassDSInst = wetGlass(glassDS.clone(), false, true);   // 雨天車窗有水珠，前擋有雨刷刷過的痕跡
wetGlass(glassDS);
const carMat = new THREE.MeshPhongMaterial({ vertexColors: true, side: THREE.DoubleSide, shininess: 42, specular: 0x292c31 });
const carInst = carMat.clone();
const PARKED_BIT = 64;   // 跟乘客座位共用 aRoll.z：停在路邊的車雨刷不動
// 輪胎與輪圈保留在車身批次，局部 X 軸為輪軸。法線和位置同步旋轉。
carInst.onBeforeCompile = shader => {
  multiTintMat.onBeforeCompile(shader);
  shader.uniforms.uWipe = envClock;
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', '#include <common>\nattribute vec2 aAxle;\nattribute vec3 aRoll;\nuniform float uWipe;' + WIPER_GLSL)
    .replace('#include <color_vertex>', '#include <color_vertex>\nif (aTint < -0.5 && uWipe >= 0.0) vColor.rgb = aC1 * (aTint < -1.5 ? color.r : 0.9);')
    .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>
      mat2 spin = mat2(aRoll.x, aRoll.y, -aRoll.y, aRoll.x);
      if (aAxle.x > 0.0) objectNormal.yz = spin * objectNormal.yz;`)
    .replace('#include <begin_vertex>', `#include <begin_vertex>
      if (aTint < -1.5 && uWipe < 0.0) transformed = vec3(0.0);   // 雨衣只有雨天才有
      if (aAxle.x > 0.0) transformed.yz = aAxle + spin * (transformed.yz - aAxle);
      else if (aAxle.x < 0.0 && mod(floor(aRoll.z / -aAxle.x), 2.0) == 0.0) transformed = vec3(0.0);
      else if (aAxle.x == 0.0 && aAxle.y != 0.0 && uWipe >= 0.0 && aRoll.z < ${PARKED_BIT}.0) {
        // 每台車依車色與乘客座位錯開時間，不會整條路同步
        float phase = fract(uWipe + dot(aC0, vec3(3.1, 7.7, 5.3)) + aRoll.z * 0.37);
        transformed = wiperPose(transformed, aAxle.y, ${WIPER_SWING} * (1.0 - cos(6.2831853 * phase)));
      }`);
};
carInst.customProgramCacheKey = () => 'vehicleTintRoll';
const nearCarInst = carInst.clone();
nearCarInst.onBeforeCompile = shader => {
  carInst.onBeforeCompile(shader);
  plateShader(shader);
};
nearCarInst.customProgramCacheKey = () => 'vehicleTintRollPlate';

// 車頭在局部 +Z，左側在 +X。燈座和亮燈鏡片共用座標。
function lampSpecs(kind) {
  const bike = kind === 'scooter', truck = kind === 'truck', hl = KINDS[kind].len / 2;
  const pair = (w, h, x, y, z) => [x, -x].map((a) => [w, h, 0.026, a, y, z]);
  const rear = -hl - 0.041;
  const back = bike ? scooterLamps.back
    : truck ? pair(0.13, 0.135, 0.852, 0.55, rear) : pair(0.126, 0.036, 0.647, 0.749, rear);
  const front = bike ? scooterLamps.front
    : truck ? pair(0.119, 0.083, 0.74, 0.755, 2.579) : pair(0.105, 0.035, 0.697, 0.665, hl + 0.042);
  const brake = bike ? scooterLamps.brake
    : truck ? pair(0.22, 0.135, 0.66, 0.55, rear) : pair(0.364, 0.046, 0.546, 0.84, rear);
  if (!bike && !truck) brake.push([0.36, 0.035, 0.026, 0, 1.071, -1.274]);
  const reverse = bike ? [] : truck ? pair(0.12, 0.135, 0.475, 0.55, rear) : pair(0.117, 0.036, 0.508, 0.749, rear);
  // 近光燈：貼在車燈模型的燈面前
  const head = bike ? [[0.12, 0.06, 0.02, 0, 0.895, 0.93]]
    : truck ? pair(0.22, 0.15, 0.7, 0.919, 2.575) : pair(0.13, 0.05, 0.563, 0.655, hl + 0.05);
  const L = [back[0], front[0]], R = [back[1], front[1]];
  if (truck) for (const side of [1,-1]) {
    (side>0 ? L : R).push([0.025,0.067,0.144,side*0.958,0.918,2.167]);
  }
  return { head, tail: brake.slice(0, 2), brake, reverse, L, R, flash: [...L, ...R] };
}
const LAMP_SPECS = Object.fromEntries(Object.keys(KINDS).map((kind) => [kind, lampSpecs(kind)]));
// ── GPU Instancing 車流批次池：5 鏡頭獨立輕量 VBO（mirL/mirR/mirC/monitor/main 互不覆寫）+ 世界座標 32 m 活躍格視錐剔除，僅局部上傳可見車輛 ──
const MAX_CARS = 600;
const MIRROR_MAX_CARS = 256;
function makePool(geo, mat, max, renderOrder = 0) {
  const m = new THREE.InstancedMesh(geo, mat, max);
  m.userData.perfCat = '車流';
  m.frustumCulled = false; m.count = 0; m.visible = false; m.renderOrder = renderOrder;
  m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  scene.add(freezeStatic(m));
  return m;
}
const KIND_LIST = ['car', 'taxi', 'truck', 'scooter'];
const BODY_BASE_GEOS = {};
const cachedModels = await cacheGet('traffic-models');
if (cachedModels?.meta && cachedModels?.buf) {
  const meta = JSON.parse(cachedModels.meta), buf = cachedModels.buf;
  for (const kind of KIND_LIST) {
    const rec = meta[kind];
    const lenses = {};
    for (const dir in rec.lenses) lenses[dir] = deserializeGeometry(rec.lenses[dir], buf);
    BODY_BASE_GEOS[kind] = {
      hi: deserializeGeometry(rec.hi, buf),
      lo: deserializeGeometry(rec.lo, buf),
      hiCount: rec.hiCount,
      loCount: rec.loCount,
      lenses,
      glass: kind === 'taxi' ? BODY_BASE_GEOS.car.glass : (rec.glass ? deserializeGeometry(rec.glass, buf) : null),
    };
  }
} else {
  for (const kind of KIND_LIST) {
    const hi = vehicleModel(kind, KINDS[kind].len, LAMP_SPECS[kind], true);
    const lo = vehicleModel(kind, KINDS[kind].len, LAMP_SPECS[kind], false);
    BODY_BASE_GEOS[kind] = { hi: packGeometry(hi.body), lo: packGeometry(lo.body), hiCount: hi.baseCount, loCount: lo.baseCount, lenses: hi.lenses, glass: kind === 'taxi' ? BODY_BASE_GEOS.car.glass : hi.glass };
  }
  cachePut('traffic-models', () => {
    const packer = createBlobPacker(), meta = {};
    for (const kind of KIND_LIST) {
      const entry = BODY_BASE_GEOS[kind], lensRec = {};
      for (const dir in entry.lenses) lensRec[dir] = serializeGeometry(entry.lenses[dir], packer);
      meta[kind] = {
        hi: serializeGeometry(entry.hi, packer),
        lo: serializeGeometry(entry.lo, packer),
        hiCount: entry.hiCount,
        loCount: entry.loCount,
        lenses: lensRec,
        glass: kind === 'taxi' || !entry.glass ? null : serializeGeometry(entry.glass, packer),
      };
    }
    return { meta: JSON.stringify(meta), buf: packer.finish() };
  });
}
const sedanGlassGeo = BODY_BASE_GEOS.car.glass, truckGlassGeo = BODY_BASE_GEOS.truck.glass;
const lampBasicMat = glowing(basic(0xffffff));   // 燈具自己發光，不跟著天色變暗
const shadowGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);

// 近光燈照在路面的光斑：每台車一片，只在天色暗時畫
const beamGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2).translate(0, 0, 0.5);
const beamMat = new THREE.ShaderMaterial({
  transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
  polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -8, uniforms: envShader.uniforms,
  vertexShader: `varying vec2 vB; varying float vFar;
    void main() {
      vB = vec2(position.x * 2.0, position.z);
      vec4 p = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
      vFar = 1.0 - smoothstep(60.0, 150.0, -p.z);
      gl_Position = projectionMatrix * p;
    }`,
  fragmentShader: `uniform vec4 uEnv; varying vec2 vB; varying float vFar;
    void main() {
      float spread = 0.32 + 0.62 * vB.y;
      float a = (1.0 - smoothstep(spread * 0.35, spread, abs(vB.x))) * smoothstep(0.0, 0.1, vB.y) * pow(1.0 - vB.y, 1.4);
      gl_FragColor = vec4(vec3(1.0, 0.93, 0.78), a * vFar * 0.2 * uEnv.z);
      #include <colorspace_fragment>
    }`,
});

// 5 鏡頭（mirL/mirR/mirC/monitor/main）各自獨立輕量 VBO，消除同格覆寫造成的 Mali 管線停頓
function makeTrafficPass(isMain = false) {
  const maxCars = isMain ? MAX_CARS : MIRROR_MAX_CARS;
  const maxLamps = isMain ? 4200 : 2600;   // 夜間每台車多兩顆頭燈、兩顆尾燈
  const lamp = makePool(instanceGeometry(UNIT), lampBasicMat, maxLamps);
  lamp.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(maxLamps * 3), 3).setUsage(THREE.DynamicDrawUsage);
  const bodies = {}, meshes = [lamp];
  for (const kind of KIND_LIST) {
    const mk = (base) => {
      const g = instanceGeometry(base);
      const cBuf = new THREE.InstancedInterleavedBuffer(new Float32Array(maxCars * 9), 9).setUsage(THREE.DynamicDrawUsage);
      g.setAttribute('aC0', new THREE.InterleavedBufferAttribute(cBuf, 3, 0));
      g.setAttribute('aC1', new THREE.InterleavedBufferAttribute(cBuf, 3, 3));
      g.setAttribute('aC2', new THREE.InterleavedBufferAttribute(cBuf, 3, 6));
      // xy 為輪胎旋轉，z 為乘客座位遮罩。空座的人物三角形在頂點著色器收成一點。
      const roll = new THREE.InstancedBufferAttribute(new Float32Array(maxCars * 3), 3).setUsage(THREE.DynamicDrawUsage);
      g.setAttribute('aRoll', roll);
      const codes = base.attributes.aGlyph
        ? new THREE.InstancedBufferAttribute(new Uint16Array(maxCars * 4), 4).setUsage(THREE.DynamicDrawUsage) : null;
      if (codes) g.setAttribute('plateCodes', codes);
      const mesh = makePool(g, codes ? nearCarInst : carInst, maxCars);
      meshes.push(mesh);
      return { mesh, codes, plates: [], roll, cBuf, tints: [], recolor: false, moved: false };
    };
    bodies[kind] = { hi: mk(BODY_BASE_GEOS[kind].hi), lo: mk(BODY_BASE_GEOS[kind].lo), nHi: 0, nLo: 0 };
  }
  const shade = makePool(instanceGeometry(shadowGeo), vehicleShadeInst, maxCars);
  // aSwipe：這台車雨刷錯開的時間（跟 carInst 算法相同），-1 是停在路邊、雨刷不動
  const glassPool = (base) => {
    const g = instanceGeometry(base);
    g.setAttribute('aSwipe', new THREE.InstancedBufferAttribute(new Float32Array(maxCars).fill(-1), 1).setUsage(THREE.DynamicDrawUsage));
    return makePool(g, glassDSInst, maxCars, 2);
  };
  const sedanGlass = glassPool(sedanGlassGeo), truckGlass = glassPool(truckGlassGeo);
  const beam = makePool(instanceGeometry(beamGeo), beamMat, maxCars, 1);
  meshes.push(shade, sedanGlass, truckGlass, beam);
  return { bodies, meshes, shade, sedanGlass, truckGlass, lamp, maxCars, maxLamps, beam };
}
const trafficPasses = [makeTrafficPass(false), makeTrafficPass(false), makeTrafficPass(false), makeTrafficPass(false), makeTrafficPass(true)];
let lastVisiblePass = -1;
function hideTrafficPass(tp) {
  const ms = tp.meshes;
  for (let i = 0; i < ms.length; i++) ms[i].visible = false;
}
const cTmp = new THREE.Color(), trafficTints = new Map();
const BRAKE_RGB = [1, 0x2a / 255, 0x1a / 255], BLINK_RGB = blinkLit.color.toArray(), BLINK_OFF = new THREE.Color(0x592100).toArray();
let flashOn = false;

// ── 世界座標 32 m 活躍車分格（每幀一次建立，供 5 鏡頭視錐 2D AABB 快速剔除）──
const ACT_CELL = 32, ACT_PAD = 6, ACT_STRIDE = 36;
const actGridCells = new Array(ACT_STRIDE * ACT_STRIDE), actGridUsed = [];
const actInst = [];
let frameGridSynced = false;

function syncActiveGrid() {
  actInst.length = 0;
  for (let i = 0; i < actGridUsed.length; i++) actGridCells[actGridUsed[i]].length = 0;
  actGridUsed.length = 0;
  if (app.school || !act.length) return;
  for (let i = 0; i < act.length; i++) {
    const c = act[i];
    if (!c.instanced) continue;
    actInst.push(c);
    let ix = Math.floor(c.wx / ACT_CELL) + ACT_PAD, iz = Math.floor(c.wz / ACT_CELL) + ACT_PAD;
    if (ix < 0) ix = 0; else if (ix >= ACT_STRIDE) ix = ACT_STRIDE - 1;
    if (iz < 0) iz = 0; else if (iz >= ACT_STRIDE) iz = ACT_STRIDE - 1;
    const key = ix * ACT_STRIDE + iz;
    let bucket = actGridCells[key];
    if (!bucket) { actGridCells[key] = bucket = []; actGridUsed.push(key); }
    else if (!bucket.length) actGridUsed.push(key);
    bucket.push(c);
  }
}

export function beginTrafficFrame() {
  syncActiveGrid();
  frameGridSynced = true;
}
export function endTrafficFrame() {
  frameGridSynced = false;
}

// 已寫入水平朝向的車體、玻璃、陰影與車燈，一起繞車身中心傾斜。
function tiltInstance(a, idx, c) {
  const o=idx*16, cs=c.wcs, sn=c.wsn;
  const cp=c.cp??Math.cos(c.pitch), sp=c.sp??Math.sin(c.pitch), cb=c.cb??Math.cos(c.bank), sb=c.sb??Math.sin(c.bank);
  for (let j=0; j<=12; j+=4) {
    const x=a[o+j]-(j===12?c.wx:0), z=a[o+j+2]-(j===12?c.wz:0), y=a[o+j+1];
    const right=x*cs-z*sn, forward=x*sn+z*cs;
    const r=right*cb-y*sb, up=right*sb+y*cb, f=forward*cp-up*sp;
    a[o+j]=r*cs+f*sn+(j===12?c.wx:0);
    a[o+j+1]=forward*sp+up*cp+(j===12?c.elevation:0);
    a[o+j+2]=f*cs-r*sn+(j===12?c.wz:0);
  }
}
function writeYawMat(arr, idx, wx, wz, cs, sn) {
  const o = idx * 16;
  // 用和 GPU 相同的 Float32 精度比較。整批車都沒移動時免重送矩陣。
  if (!arr[o + 13] && !arr[o + 9] && arr[o] === Math.fround(cs) && arr[o + 8] === Math.fround(sn) &&
      arr[o + 12] === Math.fround(wx) && arr[o + 14] === Math.fround(wz)) return false;
  arr[o+1]=arr[o+4]=arr[o+6]=arr[o+9]=arr[o+13]=0; arr[o+5]=1;
  arr[o] = cs; arr[o + 2] = -sn; arr[o + 8] = sn; arr[o + 10] = cs;
  arr[o + 12] = wx; arr[o + 14] = wz;
  return true;
}
function writeShadeMat(arr, idx, wx, wz, cs, sn, sx, sz) {
  const o = idx * 16, m0 = Math.fround(cs * sx), m8 = Math.fround(sn * sz);
  if (arr[o+13] === Math.fround(.055) && !arr[o+9] && arr[o] === m0 && arr[o + 8] === m8 &&
      arr[o + 12] === Math.fround(wx) && arr[o + 14] === Math.fround(wz)) return false;
  arr[o] = m0; arr[o + 1] = 0; arr[o + 2] = -sn * sx; arr[o + 3] = 0;
  arr[o + 4] = 0; arr[o + 5] = 1; arr[o + 6] = 0; arr[o + 7] = 0;
  arr[o + 8] = m8; arr[o + 9] = 0; arr[o + 10] = cs * sz; arr[o + 11] = 0;
  arr[o + 12] = wx; arr[o + 13] = 0.055; arr[o + 14] = wz; arr[o + 15] = 1;
  return true;
}
function writeLocalBoxMat(arr, idx, wx, wz, cs, sn, sx, sy, sz, lx, ly, lz) {
  const o = idx * 16;
  const m0 = Math.fround(cs * sx), m8 = Math.fround(sn * sz);
  const tx = Math.fround(wx + lx * cs + lz * sn), ty = Math.fround(ly), tz = Math.fround(wz - lx * sn + lz * cs);
  if (arr[o] === m0 && arr[o + 8] === m8 && arr[o + 12] === tx && arr[o + 13] === ty && arr[o + 14] === tz && arr[o + 5] === Math.fround(sy) && arr[o + 1] === 0 && arr[o + 9] === 0) return false;
  arr[o] = m0; arr[o + 1] = 0; arr[o + 2] = -sn * sx; arr[o + 3] = 0;
  arr[o + 4] = 0; arr[o + 5] = sy; arr[o + 6] = 0; arr[o + 7] = 0;
  arr[o + 8] = m8; arr[o + 9] = 0; arr[o + 10] = cs * sz; arr[o + 11] = 0;
  arr[o + 12] = tx; arr[o + 13] = ty; arr[o + 14] = tz; arr[o + 15] = 1;
  return true;
}
function flushBody(slot, count) {
  if (slot.replate) {
    slot.codes.clearUpdateRanges();
    slot.codes.addUpdateRange(0, count * 4);
    slot.codes.needsUpdate = true;
    slot.replate = false;
  }
  if (slot.rolled) {
    slot.roll.clearUpdateRanges();
    slot.roll.addUpdateRange(0, count * 3);
    slot.roll.needsUpdate = true;
  }
  flushPool(slot.mesh, count, slot.recolor && slot.cBuf, false, slot.moved);
  slot.recolor = slot.moved = slot.rolled = false;
}

function flushPool(pool, count, cBuf = null, colored = false, moved = true) {
  pool.count = count;
  pool.visible = count > 0;
  if (count > 0) {
    if (moved) { pool.instanceMatrix.clearUpdateRanges(); pool.instanceMatrix.addUpdateRange(0, count * 16); pool.instanceMatrix.needsUpdate = true; }
    if (cBuf) { cBuf.clearUpdateRanges(); cBuf.addUpdateRange(0, count * 9); cBuf.needsUpdate = true; }
    if (colored) { pool.instanceColor.clearUpdateRanges(); pool.instanceColor.addUpdateRange(0, count * 3); pool.instanceColor.needsUpdate = true; }
  }
}

let _lampMatDirty = false, _lampColDirty = false;
function pushLamps(lArr, lCol, nLamp, maxLamps, specs, wx, wz, cs, sn, r, g, b) {
  if (nLamp + specs.length > maxLamps) return nLamp;
  const fr = Math.fround(r), fg = Math.fround(g), fb = Math.fround(b);
  for (let j = 0; j < specs.length; j++) {
    const sp = specs[j];
    if (sp.length === 8) {
      const o = nLamp * 16;
      const m0 = Math.fround(cs * sp[0] + sn * sp[7]), m1 = Math.fround(sp[6]), m2 = Math.fround(-sn * sp[0] + cs * sp[7]);
      const m8 = Math.fround(sn * sp[2]);
      const tx = Math.fround(wx + sp[3] * cs + sp[5] * sn), ty = Math.fround(sp[4]), tz = Math.fround(wz - sp[3] * sn + sp[5] * cs);
      if (lArr[o] !== m0 || lArr[o + 1] !== m1 || lArr[o + 8] !== m8 || lArr[o + 12] !== tx || lArr[o + 13] !== ty || lArr[o + 14] !== tz) {
        lArr[o] = m0; lArr[o + 1] = m1; lArr[o + 2] = m2; lArr[o + 3] = 0;
        lArr[o + 4] = 0; lArr[o + 5] = sp[1]; lArr[o + 6] = 0; lArr[o + 7] = 0;
        lArr[o + 8] = m8; lArr[o + 9] = 0; lArr[o + 10] = cs * sp[2]; lArr[o + 11] = 0;
        lArr[o + 12] = tx; lArr[o + 13] = ty; lArr[o + 14] = tz; lArr[o + 15] = 1;
        _lampMatDirty = true;
      }
    } else if (writeLocalBoxMat(lArr, nLamp, wx, wz, cs, sn, sp[0], sp[1], sp[2], sp[3], sp[4], sp[5])) {
      _lampMatDirty = true;
    }
    const c3 = nLamp * 3;
    if (lCol[c3] !== fr || lCol[c3 + 1] !== fg || lCol[c3 + 2] !== fb) {
      lCol[c3] = fr; lCol[c3 + 1] = fg; lCol[c3 + 2] = fb;
      _lampColDirty = true;
    }
    nLamp++;
  }
  return nLamp;
}
const LOD_D2 = [20 ** 2, 32 ** 2, 45 ** 2];   // 依畫質（低、中、高）：這個距離內用近景模型；高是原本的畫質（#35）
let _vcP0x = 0, _vcP0y = 0, _vcP0z = 0, _vcP0c = 0, _vcP1x = 0, _vcP1y = 0, _vcP1z = 0, _vcP1c = 0;
let _vcP2x = 0, _vcP2y = 0, _vcP2z = 0, _vcP2c = 0, _vcP3x = 0, _vcP3y = 0, _vcP3z = 0, _vcP3c = 0;
let _vcP4x = 0, _vcP4y = 0, _vcP4z = 0, _vcP4c = 0, _vcP5x = 0, _vcP5y = 0, _vcP5z = 0, _vcP5c = 0;
let _vcCx = 0, _vcCz = 0, _vcFarLim2 = 0, _vcBodies = null, _vcLodD2 = 0, _vcMaxCars = 0, _vcMaxLamps = 0;
let _vcLArr = null, _vcLCol = null, _vcSgArr = null, _vcTgArr = null, _vcShArr = null, _vcBmArr = null;
let _vcFR = 0, _vcFG = 0, _vcFB = 0, _vcLit = false, _vcPools = false;
let _vcSedanMoved = false, _vcTruckMoved = false, _vcShadeMoved = false, _vcBeamMoved = false;
let _vcSedanPool = null, _vcTruckPool = null;
let _vcNSedanGl = 0, _vcNTruckGl = 0, _vcNLamp = 0, _vcNShade = 0, _vcNBeam = 0;

let _vcSedanSwipe = false, _vcTruckSwipe = false;
function writeSwipe(pool, i, c, tint, seats, isTruck) {
  if (!env.rain) return;
  const a = pool.geometry.attributes.aSwipe;
  let v = c._swipeV;
  if (v === undefined || c._swipeTint !== tint || c._swipeSeats !== seats) {
    c._swipeTint = tint; c._swipeSeats = seats;
    const p = tint[0] * 3.1 + tint[1] * 7.7 + tint[2] * 5.3 + seats * 0.37;
    v = c._swipeV = Math.fround(c.parked ? -1 : p - Math.floor(p));
  }
  if (a.array[i] !== v) {
    a.array[i] = v;
    if (isTruck) _vcTruckSwipe = true; else _vcSedanSwipe = true;
  }
}
function visitCar(c) {
  const wx = c.wx, wz = c.wz, dx = wx - _vcCx, dz = wz - _vcCz, d2 = dx * dx + dz * dz;
  if (d2 > _vcFarLim2) return;
  const cy = 1.0 + (c.elevation ?? 0);
  if (_vcP0x * wx + _vcP0y * cy + _vcP0z * wz + _vcP0c < 0 || _vcP1x * wx + _vcP1y * cy + _vcP1z * wz + _vcP1c < 0 ||
      _vcP2x * wx + _vcP2y * cy + _vcP2z * wz + _vcP2c < 0 || _vcP3x * wx + _vcP3y * cy + _vcP3z * wz + _vcP3c < 0 ||
      _vcP4x * wx + _vcP4y * cy + _vcP4z * wz + _vcP4c < 0 || _vcP5x * wx + _vcP5y * cy + _vcP5z * wz + _vcP5c < 0) return;
  const bp = _vcBodies[c.kind], near = d2 < _vcLodD2;
  const slot = near ? bp.hi : bp.lo;
  if ((near ? bp.nHi : bp.nLo) >= _vcMaxCars || _vcNShade >= _vcMaxCars) return;
  const idx = near ? bp.nHi++ : bp.nLo++;
  const cs = c.wcs, sn = c.wsn;
  if (writeYawMat(slot.mesh.instanceMatrix.array, idx, wx, wz, cs, sn)) slot.moved = true;
  if (slot.codes && slot.plates[idx] !== c.plate) {
    slot.plates[idx] = c.plate;
    const ca = slot.codes.array, pc = c.plate.codes, o4 = idx * 4;
    ca[o4] = pc[0]; ca[o4 + 1] = pc[1]; ca[o4 + 2] = pc[2]; ca[o4 + 3] = pc[3];
    slot.replate = true;
  }
  const rc = Math.fround(c.rollCos ?? 1), rs = Math.fround(c.rollSin ?? 0), ra = slot.roll.array;
  const r3 = idx * 3, seats = (c.seats ?? 0) + (c.parked ? PARKED_BIT : 0);
  if (ra[r3] !== rc || ra[r3 + 1] !== rs || ra[r3 + 2] !== seats) {
    ra[r3] = rc; ra[r3 + 1] = rs; ra[r3 + 2] = seats;
    slot.rolled = true;
  }
  if (writeShadeMat(_vcShArr, _vcNShade++, wx, wz, cs, sn, c.w * 1.45, c.len * 1.22)) _vcShadeMoved = true;
  let tint = c.tint;
  if (c.mirrorTints) {
    const ud = c.mesh.userData;
    const mask = c.parked ? (flashOn ? 3 : 0) : (ud.L.visible ? 1 : 0) | (ud.R.visible ? 2 : 0);
    tint = c.mirrorTints[mask];
  }
  if (env.rain && c.wetTint) tint = c.wetTint;
  if (slot.tints[idx] !== tint) {
    slot.tints[idx] = tint;
    const ta = slot.cBuf.array, o9 = idx * 9;
    ta[o9] = tint[0]; ta[o9 + 1] = tint[1]; ta[o9 + 2] = tint[2];
    ta[o9 + 3] = tint[3]; ta[o9 + 4] = tint[4]; ta[o9 + 5] = tint[5];
    ta[o9 + 6] = tint[6]; ta[o9 + 7] = tint[7]; ta[o9 + 8] = tint[8];
    slot.recolor = true;
  }
  if (c.kind === 'car' || c.kind === 'taxi') {
    if (_vcNSedanGl < _vcMaxCars) writeSwipe(_vcSedanPool, _vcNSedanGl, c, tint, seats, false), _vcSedanMoved = writeYawMat(_vcSgArr, _vcNSedanGl++, wx, wz, cs, sn) || _vcSedanMoved;
  } else if (c.kind === 'truck') {
    if (_vcNTruckGl < _vcMaxCars) writeSwipe(_vcTruckPool, _vcNTruckGl, c, tint, seats, true), _vcTruckMoved = writeYawMat(_vcTgArr, _vcNTruckGl++, wx, wz, cs, sn) || _vcTruckMoved;
  }
  const startLamp = _vcNLamp, ls = LAMP_SPECS[c.kind];
  if (c.parked) _vcNLamp = pushLamps(_vcLArr, _vcLCol, _vcNLamp, _vcMaxLamps, ls.flash, wx, wz, cs, sn, _vcFR, _vcFG, _vcFB);
  else {
    const ud = c.mesh.userData;
    if (_vcLit) {
      _vcNLamp = pushLamps(_vcLArr, _vcLCol, _vcNLamp, _vcMaxLamps, ls.head, wx, wz, cs, sn, 1.5, 1.42, 1.22);
      if (!ud.brake.visible) _vcNLamp = pushLamps(_vcLArr, _vcLCol, _vcNLamp, _vcMaxLamps, ls.tail, wx, wz, cs, sn, 0.62, 0.015, 0.012);   // 比燈殼亮、比煞車燈暗
      if (_vcPools) {
        const reach = c.kind === 'scooter' ? 9 : 13;
        if (writeLocalBoxMat(_vcBmArr, _vcNBeam, wx, wz, cs, sn, c.kind === 'scooter' ? 3.4 : 5.6, 1, reach, 0, 0.06, c.len / 2)) _vcBeamMoved = true;
        if (c.elevation || c.pitch || c.bank) { tiltInstance(_vcBmArr, _vcNBeam, c); _vcBeamMoved = true; }
        _vcNBeam++;
      }
    }
    if (ud.reverse?.visible) _vcNLamp = pushLamps(_vcLArr, _vcLCol, _vcNLamp, _vcMaxLamps, ls.reverse, wx, wz, cs, sn, 1, 1, 1);
    if (ud.brake.visible) _vcNLamp = pushLamps(_vcLArr, _vcLCol, _vcNLamp, _vcMaxLamps, ls.brake, wx, wz, cs, sn, BRAKE_RGB[0], BRAKE_RGB[1], BRAKE_RGB[2]);
    if (ud.L.visible) _vcNLamp = pushLamps(_vcLArr, _vcLCol, _vcNLamp, _vcMaxLamps, ls.L, wx, wz, cs, sn, BLINK_RGB[0], BLINK_RGB[1], BLINK_RGB[2]);
    if (ud.R.visible) _vcNLamp = pushLamps(_vcLArr, _vcLCol, _vcNLamp, _vcMaxLamps, ls.R, wx, wz, cs, sn, BLINK_RGB[0], BLINK_RGB[1], BLINK_RGB[2]);
  }
  if (c.elevation || c.pitch || c.bank) {
    tiltInstance(slot.mesh.instanceMatrix.array, idx, c); slot.moved = true;
    tiltInstance(_vcShArr, _vcNShade - 1, c); _vcShadeMoved = true;
    if (c.kind === 'car' || c.kind === 'taxi') { tiltInstance(_vcSgArr, _vcNSedanGl - 1, c); _vcSedanMoved = true; }
    if (c.kind === 'truck') { tiltInstance(_vcTgArr, _vcNTruckGl - 1, c); _vcTruckMoved = true; }
    if (_vcNLamp > startLamp) { _lampMatDirty = true; for (let j = startLamp; j < _vcNLamp; j++) tiltInstance(_vcLArr, j, c); }
  }
}
export function prepareTrafficForCamera(cam, pass, frustum) {
  const slotIdx = Math.min(pass, trafficPasses.length - 1);
  const cur = trafficPasses[slotIdx];
  if (lastVisiblePass >= 0 && lastVisiblePass !== slotIdx) hideTrafficPass(trafficPasses[lastVisiblePass]);
  if (app.school || !act.length) {
    hideTrafficPass(cur);
    lastVisiblePass = -1;
    setSharedGlowSource(1, null, null, 0, 1);
    return;
  }
  lastVisiblePass = slotIdx;
  if (!frameGridSynced) syncActiveGrid();
  const pl = frustum.planes;
  const p0x = pl[0].normal.x, p0y = pl[0].normal.y, p0z = pl[0].normal.z, p0c = pl[0].constant + 3.2;
  const p1x = pl[1].normal.x, p1y = pl[1].normal.y, p1z = pl[1].normal.z, p1c = pl[1].constant + 3.2;
  const p2x = pl[2].normal.x, p2y = pl[2].normal.y, p2z = pl[2].normal.z, p2c = pl[2].constant + 3.2;
  const p3x = pl[3].normal.x, p3y = pl[3].normal.y, p3z = pl[3].normal.z, p3c = pl[3].constant + 3.2;
  const p4x = pl[4].normal.x, p4y = pl[4].normal.y, p4z = pl[4].normal.z, p4c = pl[4].constant + 3.2;
  const p5x = pl[5].normal.x, p5y = pl[5].normal.y, p5z = pl[5].normal.z, p5c = pl[5].constant + 3.2;
  const cx = cam.position.x, cz = cam.position.z, farLim = cam.far + 3.2, farLim2 = farLim * farLim;
  const bodies = cur.bodies, lodD2 = LOD_D2[app.quality], maxCars = cur.maxCars, maxLamps = cur.maxLamps;
  for (let i = 0; i < KIND_LIST.length; i++) { const bp = bodies[KIND_LIST[i]]; bp.nHi = 0; bp.nLo = 0; }
  const lArr = cur.lamp.instanceMatrix.array, lCol = cur.lamp.instanceColor.array;
  const sgArr = cur.sedanGlass.instanceMatrix.array, tgArr = cur.truckGlass.instanceMatrix.array, shArr = cur.shade.instanceMatrix.array, bmArr = cur.beam.instanceMatrix.array;
  const [fR, fG, fB] = flashOn ? BLINK_RGB : BLINK_OFF;
  const lit = env.dark, pools = lit && (env.time !== 'day');
  _vcP0x = p0x; _vcP0y = p0y; _vcP0z = p0z; _vcP0c = p0c;
  _vcP1x = p1x; _vcP1y = p1y; _vcP1z = p1z; _vcP1c = p1c;
  _vcP2x = p2x; _vcP2y = p2y; _vcP2z = p2z; _vcP2c = p2c;
  _vcP3x = p3x; _vcP3y = p3y; _vcP3z = p3z; _vcP3c = p3c;
  _vcP4x = p4x; _vcP4y = p4y; _vcP4z = p4z; _vcP4c = p4c;
  _vcP5x = p5x; _vcP5y = p5y; _vcP5z = p5z; _vcP5c = p5c;
  _vcCx = cx; _vcCz = cz; _vcFarLim2 = farLim2; _vcBodies = bodies; _vcLodD2 = lodD2;
  _vcMaxCars = maxCars; _vcMaxLamps = maxLamps; _vcLArr = lArr; _vcLCol = lCol;
  _vcSedanPool = cur.sedanGlass; _vcTruckPool = cur.truckGlass;
  _vcSgArr = sgArr; _vcTgArr = tgArr; _vcShArr = shArr; _vcBmArr = bmArr;
  _vcFR = fR; _vcFG = fG; _vcFB = fB; _vcLit = lit; _vcPools = pools;
  _vcSedanMoved = false; _vcTruckMoved = false; _vcShadeMoved = false; _vcBeamMoved = false;
  _vcSedanSwipe = false; _vcTruckSwipe = false;
  _lampMatDirty = false; _lampColDirty = false;
  _vcNSedanGl = 0; _vcNTruckGl = 0; _vcNLamp = 0; _vcNShade = 0; _vcNBeam = 0;
  // 以攝影機視錐 2D AABB 查世界座標 32 m 活躍格；格數少於活躍車數時直接區域剔除
  const e = cam.matrixWorld.elements, far = cam.far;
  const fh = Math.tan(cam.fov * Math.PI / 360) * far, fw = fh * cam.aspect;
  const ex = Math.abs(e[0] * fw) + Math.abs(e[4] * fh), ez = Math.abs(e[2] * fw) + Math.abs(e[6] * fh);
  const fx = -e[8] * far, fz = -e[10] * far;
  let i0 = Math.floor((Math.min(cx, cx + fx - ex) - 3.5) / ACT_CELL) + ACT_PAD;
  let i1 = Math.floor((Math.max(cx, cx + fx + ex) + 3.5) / ACT_CELL) + ACT_PAD;
  let j0 = Math.floor((Math.min(cz, cz + fz - ez) - 3.5) / ACT_CELL) + ACT_PAD;
  let j1 = Math.floor((Math.max(cz, cz + fz + ez) + 3.5) / ACT_CELL) + ACT_PAD;
  if (i0 < 0) i0 = 0; if (i1 >= ACT_STRIDE) i1 = ACT_STRIDE - 1;
  if (j0 < 0) j0 = 0; if (j1 >= ACT_STRIDE) j1 = ACT_STRIDE - 1;
  const cellSpan = (i1 - i0 + 1) * (j1 - j0 + 1);
  if (cellSpan > 0 && cellSpan <= 64 && cellSpan < actInst.length) {
    for (let ix = i0; ix <= i1; ix++) {
      const row = ix * ACT_STRIDE;
      for (let iz = j0; iz <= j1; iz++) {
        const b = actGridCells[row + iz];
        if (!b || !b.length) continue;
        for (let k = 0; k < b.length; k++) visitCar(b[k]);
      }
    }
  } else {
    for (let i = 0; i < actInst.length; i++) visitCar(actInst[i]);
  }
  for (let i = 0; i < KIND_LIST.length; i++) {
    const bp = bodies[KIND_LIST[i]];
    flushBody(bp.hi, bp.nHi);
    flushBody(bp.lo, bp.nLo);
  }
  flushPool(cur.sedanGlass, _vcNSedanGl, null, false, _vcSedanMoved);
  if (_vcSedanSwipe && _vcNSedanGl > 0) { const a = cur.sedanGlass.geometry.attributes.aSwipe; a.clearUpdateRanges(); a.addUpdateRange(0, _vcNSedanGl); a.needsUpdate = true; }
  flushPool(cur.shade, _vcNShade, null, false, _vcShadeMoved);
  flushPool(cur.truckGlass, _vcNTruckGl, null, false, _vcTruckMoved);
  if (_vcTruckSwipe && _vcNTruckGl > 0) { const a = cur.truckGlass.geometry.attributes.aSwipe; a.clearUpdateRanges(); a.addUpdateRange(0, _vcNTruckGl); a.needsUpdate = true; }
  flushPool(cur.beam, _vcNBeam, null, false, _vcBeamMoved);
  const lampChanged = _lampMatDirty || _lampColDirty || _vcNLamp !== cur.lamp.count;
  flushPool(cur.lamp, _vcNLamp, null, _lampColDirty, _lampMatDirty);
  if (slotIdx === 4) setSharedGlowSource(1, cur.lamp.instanceMatrix.array, cur.lamp.instanceColor.array, _vcNLamp, 1, lampChanged);
}

// 單獨測試用 buildMesh（保留給 tests/ 或主控台單獨建立一台車檢視）
export function buildMesh(kind, flashing, palette) {
  const paint = palette?.[0] ?? (kind === 'scooter' ? pick(SCOOTER_COLORS) : kind === 'taxi' ? 0xf7c600 : kind === 'truck' ? 0x1e5aa8 : pick(CAR_COLORS));
  const extra = kind === 'scooter' ? Math.floor(rand(0, 4)) : 0;
  const jacket = JACKET_COLORS[(extra * 3 + paint) % 7], helmet = SCOOTER_COLORS[(extra + paint) % 7];
  const key = kind + ':' + (palette ? palette.join(',') : paint + ':' + extra);
  const geo = BODY_BASE_GEOS[kind], colors = palette || [paint, jacket, helmet];
  const single = (detail) => {
    const g=coloredBody(detail?geo.hi:geo.lo,colors);
    if(geo.lenses.L) g.setDrawRange(0,detail?geo.hiCount:geo.loCount);
    return g;
  };
  const hi = cached('bmHi'+key,()=>single(true)), lo = cached('bmLo'+key,()=>single(false));
  const plate = issuePlate(kind), material = carMat.clone();
  material.onBeforeCompile = shader => plateShader(shader, plate);
  material.customProgramCacheKey = () => 'vehiclePreviewPlate';
  material.defaultAttributeValues = { aGlyph: [0, 0, 0] };
  const m = new THREE.Mesh(hi, material);
  m.userData.plate = plate.text;
  m.userData.lod = [hi, lo];
  if (geo.glass) {
    const gl = new THREE.Mesh(geo.glass, glassDS);
    gl.renderOrder = 2;
    m.add(gl);
  }
  for(const [dir,g] of Object.entries(geo.lenses)){
    const lens=new THREE.Mesh(g,carMat);
    m.userData[dir+'Lens']=lens;
    m.add(lens);
  }
  if(geo.lenses.L) m.userData.syncLenses=()=>{
    for(const dir of ['L','R']){
      const on=flashing ? flashOn : m.userData[dir].visible;
      m.userData[dir+'Lens'].material=on ? mirrorBlink : carMat;
    }
  };
  const litGeometry = list => {
    if (kind !== 'scooter') return boxGeo(list.map(([sx,sy,sz,x,y,z])=>[sx,sy,sz,x,y,z,0,0.04]));
    return mergeParts(list.map(([w,h,d,x,y,z,rise,sweep])=>[UNIT,new THREE.Matrix4().set(
      w,0,0,x, rise,h,0,y, sweep,0,d,z, 0,0,0,1)]));
  };
  if (flashing) {
    const ls = LAMP_SPECS[kind].flash;
    m.add(new THREE.Mesh(cached('f' + kind, () => litGeometry(ls)), flasher));
    return m;
  }
  const part = (k, list, mat) => {
    const p = new THREE.Mesh(cached(k + kind, () => litGeometry(list)), mat);
    p.visible = false; m.add(p); return p;
  };
  const ls = LAMP_SPECS[kind];
  if (ls.reverse.length) m.userData.reverse = part('reverse', ls.reverse, lampBasicMat);
  m.userData.brake = part('b', ls.brake, brakeLit);
  m.userData.L = part('L', ls.L, blinkLit);
  m.userData.R = part('R', ls.R, blinkLit);
  return m;
}
// 同色車共用四種燈態，切換時只更新原有的實例色彩緩衝。
const mirrorPalette=new Map();
function mirrorColors(paint,base){
  if(!mirrorPalette.has(paint)){
    const colors=[0,1,2,3].map(mask=>{
      const tint=base.slice();
      tint.fill(1,3);
      if(mask&1) tint.set([2.8,0.39,0.003],3);
      if(mask&2) tint.set([2.8,0.39,0.003],6);
      return tint;
    });
    mirrorPalette.set(paint,colors);
  }
  return mirrorPalette.get(paint);
}
// 每個座位獨立抽一次，沿用車牌的獨立亂數來源，不改變車流重播順序。
const seatDraw = new Uint8Array(3);
function pickSeats(kind) {
  if (kind === 'scooter') return 0;
  crypto.getRandomValues(seatDraw);
  let seats = seatDraw[0] < 85 ? FRONT_RIGHT : 0;
  if (kind !== 'truck') {
    if (seatDraw[1] < 85) seats |= REAR_LEFT;
    if (seatDraw[2] < 85) seats |= REAR_RIGHT;
  }
  return seats;
}

function makeInstProxy(kind) {
  // 保持與舊 buildMesh 完全相同的 Math.random() 消耗順序，使基準測試場景雜湊一致
  const paint = kind === 'scooter' ? pick(SCOOTER_COLORS) : kind === 'taxi' ? 0xf7c600 : kind === 'truck' ? 0x1e5aa8 : pick(CAR_COLORS);
  const extra = kind === 'scooter' ? Math.floor(rand(0, 4)) : 0;
  // 車漆與四種騎士搭配決定三個顏色。相同配色共用陣列，各鏡頭依實例槽位判斷是否要重送。
  const key = paint * 4 + extra;
  let tint = trafficTints.get(key);
  if (!tint) {
    tint = new Float32Array(9);
    cTmp.set(paint).toArray(tint, 0);
    cTmp.set(JACKET_COLORS[(extra * 3 + paint) % 7]).toArray(tint, 3);
    cTmp.set(SCOOTER_COLORS[(extra + paint) % 7]).toArray(tint, 6);
    trafficTints.set(key, tint);
    if (kind === 'scooter') {
      tint.wet = tint.slice();
      cTmp.set(RAINCOATS[(extra + paint) % 3 >> 1]).toArray(tint.wet, 3);
    }
  }
  const o = new THREE.Object3D();
  // 代理物件不在場景中，關閉 Euler→Quaternion 回呼避免每次同步朝向白算四元數
  o.rotation._onChange(() => {});
  if (LAMP_SPECS[kind]?.reverse.length) o.userData.reverse = { visible: false };
  o.userData.brake = { visible: false };
  o.userData.L = { visible: false };
  o.userData.R = { visible: false };
  const mirrorTints=kind==='car'||kind==='taxi' ? mirrorColors(paint,tint) : null;
  return { mesh: o, tint, wetTint: tint.wet, mirrorTints, plate: issuePlate(kind), seats: pickSeats(kind), instanced: true };
}

const tmp = {}, tmpP = { x: 0, z: 0, tx: 0, tz: 0 }, tmpP2 = { x: 0, z: 0, tx: 0, tz: 0 };
function syncMesh(c, preWx, preWz, preWry, preWsn, preWcs) {
  if (preWry !== undefined) {
    c.wx = preWx; c.wz = preWz; c.wry = preWry; c.wsn = preWsn; c.wcs = preWcs;
  } else {
    warp(c.x, c.z, tmp);
    const ry = warpH(c.x, c.z, c.h);
    c.wx = tmp.x; c.wz = tmp.z; c.wry = ry; c.wcs = Math.cos(ry); c.wsn = Math.sin(ry);
  }
  if (c.wx > 670) {
    const d=c.len*.32;
    const a=worldHillY(c.wx-c.wsn*d,c.wz-c.wcs*d), b=worldHillY(c.wx+c.wsn*d,c.wz+c.wcs*d);
    c.elevation=(a+b)/2;
    c.pitch=Math.atan2(b-a,2*d);
    c.bank=Math.atan2(worldHillY(c.wx+c.wcs,c.wz-c.wsn)-worldHillY(c.wx-c.wcs,c.wz+c.wsn),2);
    c.cp=Math.cos(c.pitch); c.sp=Math.sin(c.pitch); c.cb=Math.cos(c.bank); c.sb=Math.sin(c.bank);
  } else { c.elevation = hillY(c.x,c.z); c.pitch=c.bank=0; c.cp=c.cb=1; c.sp=c.sb=0; }
  c.mesh.position.x = c.wx; c.mesh.position.y = c.elevation; c.mesh.position.z = c.wz;
  c.mesh.rotation.y = c.wry;
  // 同步快取車身世界碰撞姿態，carBody 下一步直接命中零重算
  if (c.kind !== 'bus') {
    let ct = c.contact;
    if (!ct) ct = c.contact = { x: NaN, z: NaN, h: NaN, body: {} };
    ct.x = c.x; ct.z = c.z; ct.h = c.h;
    bodyIntoSC(ct.body, SHAPES[c.kind], c.wx, c.wz, c.wsn, c.wcs, c.elevation);
  }
}

const projTmp = { s: 0, lat: 0, d2: 0, k: 0 };
function track(c) {   // 更新 c.s、c.lat
  c.hf.project(c.x, c.z, c.pk ?? -1, projTmp);
  c.s = projTmp.s; c.lat = projTmp.lat; c.pk = projTmp.k;
  c._tx = c.x; c._tz = c.z; c._thf = c.hf;
}
// c.ts：停等點（車頭剛好停在停止線前；大道內側車道的停止線比停等區那條車道前面；停止線斜過去的車道比較後面）。
// c.ts0：停止線斜之前的停等點。可以走的時候先直直開到這裡才進路口（路口路線從這裡開始算、算在路口裡），路權判斷跟停止線沒斜時一樣
export function stopTargets(c) {
  const h = c.hf, sc = c.kind === 'scooter', s = Math.min(c.s ?? 0, h.len);
  c.ts = Math.max(s, h.stopS(sc, c.lane) - 0.6 - c.len / 2);
  c.ts0 = Math.max(c.ts, h.stopBase(sc, c.lane) - 0.6 - c.len / 2);
  c.go = false;
  const p = h.P(c.ts, c.off, tmpP); c.tx = p.x; c.tz = p.z;
}
function targetExit(c) {
  stopTargets(c);
  c.phase = 0; c.path = null;
  if (c.preview) c.preview.hout = null;
  c.windowHold = c.sigHold = c.hold = false; c.holdT = c.heldT = c.jamT = c.proceedT = 0;
  planNext(c);
}
function planNext(c) {
  const h = c.hf, ex = h.exits;
  const ok = c.kind === 'scooter' && h.type.name === 'L' && !h.turnBox ? ex.filter((x) => x.turn !== 'L') : ex;
  let pickExit = pick(ok.length ? ok : ex);
  const straight = ok.find((x) => x.turn === 'S');
  if (straight && Math.random() < 0.5) pickExit = straight;
  setTurn(c, pickExit);
  c.changeAt = rand(32, 58);
}
function setTurn(c, ex) {
  const h = c.hf;
  c.next = ex.half;
  c.turn = ex.turn === 'S' ? null : ex.turn;
  c.twoStage = ex.turn === 'L' && c.kind === 'scooter' && !!h.turnBox;
  const t = ex.turn;
  if (c.kind === 'scooter' || c.twoStage) c.wantLane = Math.max(0, c.lane);
  else if (h.to.rb || !laneAllows(h, c.lane, t)) { const l = laneFor(h, t); c.wantLane = l === -2 ? Math.max(0, c.lane) : l; }
  else c.wantLane = c.lane;
}
function reroute(c) {
  const h = c.hf;
  okExits.length = 0;
  for (const e of h.exits) {
    if (e.half === c.next) continue;
    if (h.to.rb || (c.kind === 'scooter' ? e.turn !== 'L' : laneAllows(h, c.lane, e.turn))) okExits.push(e);
  }
  if (!okExits.length) return;
  setTurn(c, pick(okExits));
  c.wantLane = c.lane;
}
export function enterRoad(c, hout, lane, customPath = null) {
  const hin = c.hf;
  c.lwH = null; c.lwHold = c.cut = false; c.leftGap = 0;
  const outLane = Math.max(0, Math.min(lane, hout.type.n - 1)), offOut = laneOff(c, hout, outLane), sTo = Math.min(hout.sIn + 3, hout.len / 2);
  let path = customPath || vehiclePath(c, hout, offOut, sTo);
  if (!path?.length) {
    const q = hout.P(sTo, offOut, tmpP2);
    path = [[q.x, q.z]];
  }
  c.path = path;
  c.turnDistance = 0; c.pi = 0; c.node = hin.to; c.phase = 1; c.hin = hin;
  c.hf = hout; c.lane = outLane; c.off = offOut; c.pk = -1;
  const last = path.at(-1); c.tx = last[0]; c.tz = last[1];
}

// ── 扁平空間分桶（零配置）：16 m 細格供碰撞查詢、48 m 粗格供跟車與路口查詢 ──
function makeGrid(cellSize, pad, stride) {
  const cells = new Array(stride * stride), used = [];
  const keyOf = (x, z) => {
    let ix = Math.floor(x / cellSize) + pad, iz = Math.floor(z / cellSize) + pad;
    if (ix < 0) ix = 0; else if (ix >= stride) ix = stride - 1;
    if (iz < 0) iz = 0; else if (iz >= stride) iz = stride - 1;
    return ix * stride + iz;
  };
  return {
    cellSize, pad, stride, cells, keyOf,
    add(actor, key = keyOf(actor.x, actor.z)) {
      let b = cells[key];
      if (!b) { cells[key] = b = []; used.push(key); }
      b.push(actor);
      return key;
    },
    remove(actor, key) {
      const b = cells[key];
      if (!b) return;
      const i = b.indexOf(actor);
      if (i >= 0) { const last = b.pop(); if (i < b.length) b[i] = last; }
    },
    clear() {
      for (let i = 0; i < used.length; i++) cells[used[i]] = undefined;
      used.length = 0;
    },
    queryInto(out, x, z, reach) {
      out.length = 0;
      let i0 = Math.floor((x - reach) / cellSize) + pad, i1 = Math.floor((x + reach) / cellSize) + pad;
      let j0 = Math.floor((z - reach) / cellSize) + pad, j1 = Math.floor((z + reach) / cellSize) + pad;
      if (i0 < 0) i0 = 0; if (i1 >= stride) i1 = stride - 1;
      if (j0 < 0) j0 = 0; if (j1 >= stride) j1 = stride - 1;
      for (let i = i0; i <= i1; i++) {
        const row = i * stride;
        for (let j = j0; j <= j1; j++) {
          const b = cells[row + j];
          if (!b) continue;
          for (let k = 0; k < b.length; k++) {
            const a = b[k];
            if (Math.abs(a.x - x) <= reach && Math.abs(a.z - z) <= reach) out.push(a);
          }
        }
      }
      return out;
    },
  };
}
const carGrid16 = makeGrid(16, 12, 72), carGrid32 = makeGrid(32, 6, 36);
const pedGrid16 = makeGrid(16, 12, 64), walkPedGrid16 = makeGrid(16, 12, 64), poleGrid16 = makeGrid(16, 12, 72);
let polesIndexed = false;
function ensurePoleGrid() {
  if (polesIndexed) return;
  polesIndexed = true;
  for (let i = 0; i < OBSTACLES.length; i++) {
    const p = OBSTACLES[i], w = warp(p.x, p.z, tmp);
    p.wx = w.x; p.wz = w.z;
    poleGrid16.add(p);
  }
}
const carRing = [[], [], [], []], pedRing = [[], []], poleRing = [[], []];
let carRingI = 0, pedRingI = 0, poleRingI = 0;
export const carsNear = (x, z, reach) => (reach > 20 ? carGrid32 : carGrid16).queryInto(carRing[carRingI = (carRingI + 1) & 3], x, z, reach);
export const pedsNear = (x, z, reach) => pedGrid16.queryInto(pedRing[pedRingI = (pedRingI + 1) & 1], x, z, reach);
export const polesNear = (x, z, reach) => { ensurePoleGrid(); return poleGrid16.queryInto(poleRing[poleRingI = (poleRingI + 1) & 1], x, z, reach); };

const halfById = [], nodeById = [];
for (let i = 0; i < HALVES.length; i++) halfById[HALVES[i].id] = HALVES[i];
for (let i = 0; i < hillRoad.halves.length; i++) halfById[hillRoad.halves[i].id] = hillRoad.halves[i];
for (let i = 0; i < NODES.length; i++) nodeById[NODES[i].id] = NODES[i];
if (hillRoad.b) nodeById[hillRoad.b.id] = hillRoad.b;
const carById = new Map(), carByIdArr = [];
const getCarById = (id) => (id >= 0 && id < 4096 ? carByIdArr[id] : carById.get(id));
const setCarById = (id, c) => { if (id >= 0 && id < 4096) carByIdArr[id] = c; else carById.set(id, c); };
const delCarById = (id) => { if (id >= 0 && id < 4096) carByIdArr[id] = undefined; else carById.delete(id); };
let workerPending = -1, snapStamp = 0;
export function addTrafficCar(c) {
  c.fx = Math.sin(c.h); c.fz = Math.cos(c.h);
  if (c.id == null) c.id = ++carId;
  cars.push(c);
  setCarById(c.id, c);
  c._k16 = carGrid16.add(c);
  c._k32 = carGrid32.add(c);
}
export function resetPedIndex() {
  pedGrid16.clear();
  walkPedGrid16.clear();
  for (let i = 0; i < peds.length; i++) {
    const p = peds[i];
    p._pk = pedGrid16.add(p);
    p._wk = p.walking ? walkPedGrid16.add(p) : -1;
  }
}
export function setPedWalking(p, on) {
  if (on) {
    if (p._wk === undefined || p._wk < 0) p._wk = walkPedGrid16.add(p);
  } else if (p._wk >= 0) {
    walkPedGrid16.remove(p, p._wk);
    p._wk = -1;
  }
}
export function movePedIndex(p, x, z) {
  const old = p._pk ?? pedGrid16.keyOf(x, z), key = pedGrid16.keyOf(p.x, p.z);
  if (old !== key) {
    pedGrid16.remove(p, old); p._pk = pedGrid16.add(p, key);
    if (p._wk >= 0) { walkPedGrid16.remove(p, p._wk); p._wk = walkPedGrid16.add(p, key); }
  }
}

// 左轉前看對向有沒有直行或右轉的車正要通過路口；有就先等
function oncoming(c, h = c.hf, movingOnly = false) {
  const opp = h.armIn.opp, n = h.to, dxU = -h.armIn.u.x, dzU = -h.armIn.u.z;
  const near = carsNear(n.x, n.z, 65), rude = h === c.hf && isRude(c), reach = Math.hypot(n.x - c.x, n.z - c.z), mine = (1 + reach / 5) * 0.85;
  for (let i = 0; i < near.length; i++) {
    const o = near[i];
    if (o.parked || o === c || !o.active) continue;
    if (o.phase === 0 && opp && o.hf === opp.in) {
      if (o.v > 1.5 && o.turn !== 'L' && Math.hypot(o.tx - o.x, o.tz - o.z) < (rude ? mine * o.v - reach : 30)) return true;
    } else if (o.phase === 1 && o.node === n && !(o.leftGap && o.v < 0.2) && (!movingOnly || o.v > 0.5)) {
      if (o.fx * dxU + o.fz * dzU < -0.7) return true;
    }
  }
  if (opp && bus.v > 1.5 && bus.signal !== 'L' && bg.fx * dxU + bg.fz * dzU < -0.7) {   // 玩家公車從對向直行過來
    const dx = n.x - bg.x, dz = n.z - bg.z, d = Math.hypot(dx, dz);
    if (d < 45 && dx * bg.fx + dz * bg.fz > -n.radius && Math.abs(dx * bg.fz - dz * bg.fx) < 14) return true;
  }
  return false;
}
function busyCross(c, dir = null) {
  const n = c.hf.to, dxU = dir ? dir.x : -c.hf.armIn.u.x, dzU = dir ? dir.z : -c.hf.armIn.u.z;
  const near = carsNear(n.x, n.z, 40);
  const checkBikes = !dir && c.kind !== 'scooter' && (c.turn === 'R' || (!c.turn && n.signal));
  for (let i = 0; i < near.length; i++) {
    const o = near[i];
    // 直行與右轉在停止線前就讓側前方機車先走。彎道上用道路橫距，車頭朝向會隨前進改變。
    if (checkBikes && o.hf === c.hf && o.phase === 0 && o.kind === 'scooter' && o.active &&
        o.v < 0.2 && o.s > c.s && Math.abs(o.lat - c.off) < (c.w + o.w) / 2 + 0.5) return true;
    if (o === c || o.parked || !o.active || o.phase !== 1 || o.node !== n || (o.lwHold && o.v < 0.2 && !(o.leftGap && lightFor(o.lwH) !== 'g'))) continue;   // 等在中間的左轉車，換橫向綠燈時要先讓它離開
    if (!dir && c.turn === 'R' && o.hf !== c.next) continue;   // 右轉貼著內側街角走，只會和進同一出口的車交會
    // 同一待轉區的並排機車會匯入同一外側車道，前車還在匯入時留在格內。
    if (dir && o.twoStage && o.hin === c.hf && o.hf === c.next) return true;
    if (Math.abs(o.fx * dxU + o.fz * dzU) < 0.8) return true;
  }
  return false;
}
function priorityComing(c) {
  const n = c.hf.to, near = carsNear(n.x, n.z, 45);
  for (let i = 0; i < near.length; i++) {
    const o = near[i];
    if (o === c || o.parked || !o.active || o.phase !== 0 || o.hf.to !== n || o.v < 1.5) continue;
    if (Math.hypot(o.tx - o.x, o.tz - o.z) > 6 + o.v * 3) continue;
    if (c.turn === 'R' && o.next !== c.next) continue;
    if (yieldsTo(c.hf, c.turn, o.hf, o.turn)) return true;
  }
  const dx = n.x - bg.x, dz = n.z - bg.z, dist = Math.hypot(dx, dz);
  if (bus.v > 1.5 && dist < 12 + bus.v * 3 && dist > 6 && (dx * bg.fx + dz * bg.fz) / dist > 0.7) {
    let best = n.arms[0], bd = best.u.x * -dx + best.u.z * -dz;
    for (let i = 1; i < n.arms.length; i++) { const a = n.arms[i], d = a.u.x * -dx + a.u.z * -dz; if (d > bd) { bd = d; best = a; } }
    if (best.in && best.in !== c.hf && yieldsTo(c.hf, c.turn, best.in, bus.signal === 'L' || bus.signal === 'R' ? bus.signal : 'S')) return true;
  }
  return false;
}
const TAU = Math.PI * 2;
// 圓環出口半邊在環上的角度（出口起點），每條半邊只算一次
function ringExitAngle(h, n) {
  if (h._rbA === undefined) { const P = h.P(h.sIn, 0, tmpP); h._rbA = Math.atan2(P.z - n.z, P.x - n.x); }
  return h._rbA;
}
function ringBusy(c) {
  const h = c.hf, n = h.to;
  // 停等點在環道外約 20 m。以車道和外圈交會處估算匯入空檔，涵蓋從靜止起步的時間。
  const E = h.P(h.sOut + 11, c.off, tmpP2), aE = Math.atan2(E.z - n.z, E.x - n.x), ring = Math.hypot(E.x - n.x, E.z - n.z);
  // 比較兩車抵達匯入點的時間：環內車會在本車前後通過就等。不守規矩的只避開快撞上的
  const run = Math.max(0, h.sOut + 11 - c.s), v0 = Math.max(0, c.v), tE = (Math.sqrt(v0 * v0 + 2 * c.acc * run) - v0) / c.acc;
  const rude = isRude(c), before = rude ? 0.4 : 1.3, after = rude ? 0.8 : 2.2;
  // 直接查空間格，遇到衝突就返回，不必先把所有鄰車複製到暫存陣列。
  const { cells, stride, keyOf } = carGrid32;
  const first = keyOf(E.x - 45, E.z - 45), last = keyOf(E.x + 45, E.z + 45);
  const width = last % stride - first % stride;
  for (let row = first; row <= last; row += stride) {
    for (let j = row; j <= row + width; j++) {
      const bucket = cells[j];
      if (!bucket) continue;
      for (let k = 0; k < bucket.length; k++) {
        const o = bucket[k];
        if (o === c || o.phase !== 1 || o.node !== n || !o.active || o.parked) continue;
        const dx = E.x - o.x, dz = E.z - o.z;
        if (Math.abs(dx) > 45 || Math.abs(dz) > 45) continue;
        // 同入口不同車道也會匯成一線，前車先拉開距離。
        if (o.hin === h) {
          const x = o.x - c.x, z = o.z - c.z;
          // 停在後面的車是在等本車走，再等它就會互等（雨天煞車長，前車停得較前面，後車會先算進路口）。
          if (x * x + z * z < 144 && (o.v > 0.2 || x * c.fx + z * c.fz > 0)) return true;
          continue;
        }
        const d2 = dx * dx + dz * dz;
        if (d2 < 81 && o.v < 3) return true;
        // 已經越過入口、或會在本車抵達前通過的車，不必等它走完整段環道。
        if (o.hf.armOut === h.armIn || dx * o.fx + dz * o.fz <= 0) continue;
        // 環道是逆時針（角度遞減）。對方出口在本入口前至少 0.4 rad（約 15 m），會先出環，不必等。
        // 出口緊鄰入口時，出環車仍會切過入口附近，照常等。
        const aO = Math.atan2(o.z - n.z, o.x - n.x), toE = (aO - aE + TAU) % TAU;
        if (toE < TAU - 0.1 && (aO - ringExitAngle(o.hf, n) + TAU) % TAU < toE - 0.4) continue;
        const tO = (toE > TAU - 0.1 ? 0 : toE) * ring / Math.max(3, o.v);
        if (tO > tE - before && tO < tE + after) return true;
      }
    }
  }
  const rd = Math.hypot(bg.x - n.x, bg.z - n.z);
  return rd < n.radius && rd > 20 && ringComing(h, bg.x, bg.z, bg.fx, bg.fz, Math.abs(bus.v));
}
function exitLane(c) {
  if (c.twoStage || c.turn === 'R') return c.next.type.n - 1;
  return c.turn === 'L' ? 0 : clamp(c.lane, 0, c.next.type.n - 1);
}
// 出口必須容得下整台車及車距。斜停、轉向中的車要投影到出口方向，玩家公車也算。
function exitBlocked(c, hout = c.next, lane = exitLane(c)) {
  const P = hout.P(hout.sIn, laneOff(c, hout, lane), tmpP2), need = c.len + 2;
  if (!app.school && Math.abs(bg.x - P.x) < 26 && Math.abs(bg.z - P.z) < 26) {
    const gap = busAhead(P.x, P.z, P.tx, P.tz, c.w / 2);
    if (gap >= 0 && gap < need) return true;
  }
  const near = carsNear(P.x, P.z, 26);
  for (let i = 0; i < near.length; i++) {
    const other = near[i];
    if (other === c || (!other.active && !other.parked)) continue;
    if (other.hf === hout && other.phase === 1 && !other.lwHold && Math.abs(other.v) < 0.5 && other.still > 0.5) return true;   // 要去同一出口的車已經停在路口裡，跟進去只會一起卡在中間
    const dx = other.x - P.x, dz = other.z - P.z, ahead = dx * P.tx + dz * P.tz;
    const along = Math.abs(other.fx * P.tx + other.fz * P.tz), across = Math.abs(other.fz * P.tx - other.fx * P.tz);
    const halfLength = (other.len * along + other.w * across) / 2, halfWidth = (other.w * along + other.len * across) / 2;
    const creep = c.kind !== 'scooter' && other.hf === hout && other.phase === 0 && other.v < 2 ? 3 : 0;   // 隊尾還在蠕動時多留一點，免得跟進去後車尾留在路口裡。機車照樣鑽
    if (ahead + halfLength > 0 && ahead - halfLength < need + creep && Math.abs(dz * P.tx - dx * P.tz) < c.w / 2 + halfWidth) return true;
  }
  return false;
}
function signalBlocked(c) {
  const n = c.hf.to;
  if (!n.signal || n.rb) return false;
  if (c.twoStage ? !freeSlot(c.hf.turnBox) : exitBlocked(c)) return true;
  return busyCross(c);
}
// 每條進口軌跡只量一次；變道、換出口、待轉格位改變時重新量。待轉第一段的目的地是待轉區。
function approachLength(c, staging) {
  const slot = c.twoStage ? freeSlot(c.hf.turnBox) : null;
  const p = c.preview;
  if (p && p.hout === c.next && p.lane === c.lane && p.slot === slot && p.staging === staging && p.off === c.off) return p.length;
  const a = c.hf.P(c.ts0, c.off, tmpP2), hout = c.next;
  let length;
  if (staging) {
    lwaitPos(c.hf.lwait, a.x, a.z, lwq);
    length = Math.max(0, c.hf.lwait.front(lwq.lat) - lwq.t - c.len / 2);
  } else {
    const path = slot ? boxPath(c, slot, a.x, a.z) : vehiclePath(c, hout,
      laneOff(c, hout, exitLane(c)), Math.min(hout.sIn + 3, hout.len / 2), true);
    let x = a.x, z = a.z;
    length = slot ? 0 : c.len / 2;
    for (const [px, pz] of path) { length += Math.hypot(px - x, pz - z); x = px; z = pz; }
  }
  const q = c.preview ??= {};
  q.hout = hout; q.lane = c.lane; q.slot = slot; q.staging = staging; q.off = c.off; q.length = length;
  return length;
}
function windowTooShort(c, cls, group, arrow, distance) {
  const remaining = clearanceWindow(cls, group, app.time, arrow);
  const cap = Math.min(c.vmax, c.turn ? 5.5 : 6.5), speed = clamp(c.v, 0, cap);
  const ramp = Math.min(distance, (cap * cap - speed * speed) / (2 * c.acc));
  const eta = (Math.sqrt(speed * speed + 2 * c.acc * ramp) - speed) / c.acc + (distance - ramp) / cap + 0.5;
  // 極寬路口也能在完整綠燈開頭起步，但仍須確認出口與路權。只保留開頭兩秒，不靠久等強制闖入。
  return remaining < eta && clearanceWindow(cls, group, app.time - 2, arrow) >= remaining;
}
const lwq = { t: 0, lat: 0 };
export function lwaitUsed(h, except = null, withBus = true) {
  let used = 0;
  const near = carsNear(h.to.x, h.to.z, h.to.radius + 28);
  for (let i = 0; i < near.length; i++) { const o = near[i]; if (o.active && o !== except && o.lwH === h && o.lwHold && o.phase === 1) used += o.len + 1.5; }
  if (!withBus) return used;
  lwaitPos(h.lwait, bg.x, bg.z, lwq);
  if (Math.abs(lwq.lat) < 2.5 && lwq.t > -6 && lwq.t < h.lwait.len + 2) used += 13.5;
  return used;
}
// 圓形綠燈左轉：先開到路口中間等對向空檔。停在車角還不會碰到對向直行、對向左轉的位置，車頭離路口中心至少 3 公尺。
function crossingLines(h) {
  if (h.leftCross) return h.leftCross;
  const opp = h.armIn.opp?.in, raw = [];
  if (opp) for (const e of opp.exits) {
    if (e.turn === 'R') continue;
    const clear = e.turn === 'L' ? 1.3 : 1.7, clearSq = clear * clear;
    for (let l = 0; l < (e.turn === 'L' ? 1 : opp.type.n); l++) {
      const pts = junctionPath(opp, laneCenter(opp, l), opp.sOut, e.half, laneCenter(e.half, Math.min(l, e.half.type.n - 1)), e.half.sIn, 0.5);
      for (let i = 0; i < pts.length; i++) raw.push(pts[i][0], pts[i][1], clear, clearSq);
    }
  }
  return (h.leftCross = new Float32Array(raw));
}
// 沿目前車道直直往前還能開多遠（解析版 Ray-Circle 單層掃描）
function leftGapStop(c, h, q) {
  const n = h.to, tx = c.fx, tz = c.fz, hl = c.len * 0.5, hw = c.w * 0.5;
  const ox = c.x + tx * hl, oz = c.z + tz * hl;
  const kCenter = (n.x - ox) * tx + (n.z - oz) * tz - 3;
  const kPastQ = (q.x - c.x) * tx + (q.z - c.z) * tz + 20;
  const den = tx * q.tz - tz * q.tx;
  if (Math.abs(den) < 1e-7) return 0;
  const kTurn = ((q.x - c.x) * q.tz - (q.z - c.z) * q.tx) / den - 8;
  let best = Math.min(40, kCenter, kPastQ, kTurn);
  if (!(best > 0)) return 0;
  const d = crossingLines(h), len = d.length;
  for (let i = 0; i < len; i += 4) {
    const rx = d[i] - ox, rz = d[i + 1] - oz;
    const along = rx * tx + rz * tz;
    const clear = d[i + 2];
    if (along + clear <= 0 || along - clear >= best) continue;
    const perp = -rx * tz + rz * tx;
    if (Math.abs(perp) >= hw + clear) continue;
    const clearSq = d[i + 3];
    let dp = perp - hw;
    if (dp * dp < clearSq) {
      const span = Math.sqrt(clearSq - dp * dp);
      if (along + span > 0) {
        const hit = along - span;
        if (hit <= 0) return 0;
        if (hit < best) best = hit;
      }
    }
    dp = perp + hw;
    if (dp * dp < clearSq) {
      const span = Math.sqrt(clearSq - dp * dp);
      if (along + span > 0) {
        const hit = along - span;
        if (hit <= 0) return 0;
        if (hit < best) best = hit;
      }
    }
  }
  return best >= 40 ? 0 : best;
}
// 還放得下就開進去：前面已經在等的車，連同車距都算進去；剩不到 3 公尺就留在停止線
function enterLeftGap(c) {
  const h = c.hf, out = c.next, lane = exitLane(c);
  if (c.kind === 'scooter' && c.inner !== 1 || lightFor(h) !== 'g') return false;
  let used = 0;
  const near = carsNear(h.to.x, h.to.z, h.to.radius + 28);
  for (let i = 0; i < near.length; i++) {
    const o = near[i];
    if (o.active && o.lwH === h && o.leftGap && o.phase === 1) used += o.len + 2.6;
  }
  if (used > 37) return false;
  const q = out.P(Math.min(out.sIn + 3, out.len / 2), laneOff(c, out, lane), tmpP2);
  let room;
  const lg = c._lgCache;
  if (lg && lg.h === h && lg.out === out && lg.x === c.x && lg.z === c.z && lg.hd === c.h) {
    room = lg.room;
  } else {
    room = leftGapStop(c, h, q);
    const cache = c._lgCache ??= {};
    cache.h = h; cache.out = out; cache.x = c.x; cache.z = c.z; cache.hd = c.h; cache.room = room;
  }
  if (room - used < 3) return false;
  // 先直直開到等待點，再轉進出口
  const { fx, fz } = c, wx = c.x + fx * room, wz = c.z + fz * room;
  const w = [wx, wz], den = fx * q.tz - fz * q.tx, dx = q.x - wx, dz = q.z - wz;
  const i = (dx * q.tz - dz * q.tx) / den * 0.64, j = (fx * dz - fz * dx) / den * 0.64, path = [];
  for (let k = 1; k < room; k++) path.push([c.x + fx * k, c.z + fz * k]);
  path.push(w, ...cubicPath(w, [wx + fx * i, wz + fz * i], [q.x - q.tx * j, q.z - q.tz * j], [q.x, q.z]));
  enterRoad(c, out, lane, path);
  c.lwH = h; c.lwHold = true; c.leftGap = room - used;
  return true;
}
function proceed(c) {
  const n = c.hf.to, hout = c.next;
  if (signalBlocked(c)) return false;
  // 機車停在汽車停止線前時，先等它駛離，避免被卡在路口內直到下個綠燈。
  if (n.signal && c.kind !== 'scooter') {
    // 綠燈快結束時，還在往前的機車也可能趕不上而停下，不能跟在後面進路口
    const ending = clearanceWindow(n.cls, c.hf.armIn.group, app.time, c.turn === 'L' && protectedLeft(c.hf)) < 5;
    for (const o of carsNear(c.x, c.z, 10)) {
      if (o.kind !== 'scooter' || o.hf !== c.hf || o.phase !== 0 || o.v > 0.5 && !ending) continue;
      const dx = o.x - c.x, dz = o.z - c.z, ahead = dx * c.fx + dz * c.fz;
      if (ahead > 0 && ahead < c.len / 2 + 5 && Math.abs(dx * c.fz - dz * c.fx) < (c.w + o.w) / 2 + 0.25) return false;
    }
  }
  if (c.twoStage) {
    const slot = freeSlot(c.hf.turnBox);
    if (!slot) return false;
    slot.occ = c; c.slot = slot;
    c.path = boxPath(c, slot); c.pi = 0;
    c.tx = slot.x; c.tz = slot.z;
    c.phase = 2; c.node = n;
    return true;
  }
  if (c.turn === 'L' && !protectedLeft(c.hf) && !n.rb && oncoming(c)) return n.signal ? enterLeftGap(c) : false;
  if (!n.signal && !n.rb && (busyCross(c) || priorityComing(c))) return false;
  if (n.rb && (ringBusy(c) || exitBlocked(c))) return false;
  const lw = c.turn === 'L' && c.hf.lwait && c.hf.signal && lightFor(c.hf, true) !== 'g' ? c.hf : null;
  enterRoad(c, hout, exitLane(c));
  c.lwH = lw; c.lwHold = !!lw;
  c.cut = !lw && c.turn === 'L' && !n.rb && isRude(c);
  return true;
}
function boxSlots(b) {
  if (b.slots) return b.slots;
  const margin = KINDS.scooter.len / 2 + 0.08;
  const cols = Math.max(1, 1 + Math.floor((2 * b.hl - 2 * margin) / 1.5));
  const rows = Math.max(1, 1 + Math.floor((2 * b.hw - 2 * margin) / 2.2)), out = [];
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const a = b.hl - margin - i * 1.5, sDepth = -b.hw + margin + j * 2.2;
    out.push({ x: b.x + b.d.x * a + b.r.x * sDepth, z: b.z + b.d.z * a + b.r.z * sDepth, col: i, row: j, occ: null });
  }
  b.u = { x: -b.r.x, z: -b.r.z };
  return (b.slots = out);
}
const slotTaken = (s) => !!s.occ;
function releaseSlot(c) {
  if (c.slot?.occ === c) c.slot.occ = null;
  c.slot = null;
}
function freeSlot(b) { for (const s of boxSlots(b)) if (!slotTaken(s)) return s; return null; }
function boxPath(c, slot, x0 = c.x, z0 = c.z) {
  const dx = -c.hf.armIn.u.x, dz = -c.hf.armIn.u.z, L = Math.hypot(slot.x - x0, slot.z - z0);
  const u = c.hf.turnBox.u;
  // 先靠外再轉進格，最後一段沿第二段出發方向直行。
  const a = [x0, z0], b = [x0 + dx * L * 0.5, z0 + dz * L * 0.5];
  const end = [slot.x - u.x * 0.55, slot.z - u.z * 0.55];
  const out = cubicPath(a, b, [end[0] - u.x * 3, end[1] - u.z * 3], end);
  out.push([slot.x - u.x * 0.28, slot.z - u.z * 0.28], [slot.x, slot.z]);
  return out;
}
function boxGroup(c) {
  const n = c.node, X = c.next.armOut, from = X.opp ?? n.arms.find((a) => a.group !== c.hf.armIn.group) ?? X;
  return from.group;
}

// 每台車一開始就有全部欄位。邊跑邊加會產生十多種欄位順序，瀏覽器查欄位變慢。數字先給數字，之後寫入不必另配記憶體。
class Car {
  constructor(init) {
    this.x = this.z = this.h = this.v = 0; this.fx = this.fz = 0;
    this.active = undefined; this.parked = undefined; this.id = undefined; this.kind = undefined;
    this.w = this.len = this.acc = this.vmax = 0;
    this.phase = undefined; this.node = undefined; this.hf = undefined; this.next = undefined; this.turn = undefined;
    this.s = this.lat = this.off = 0; this.lane = undefined; this.wantLane = undefined; this.pk = undefined;
    this.tx = this.tz = this.ts = this.ts0 = this.changeAt = 0;
    this.path = undefined; this.pi = undefined; this.go = undefined; this.twoStage = undefined;
    this.hold = undefined; this.sigHold = undefined; this.windowHold = undefined; this.lwH = undefined; this.lwHold = undefined; this.leftGap = 0; this.inner = 0; this.cut = false;
    this.waiting = undefined; this.nearBus = undefined; this.going = undefined; this.lead = undefined;
    this.blockBy = undefined; this.giveTo = undefined; this.backAt = undefined; this.crash = undefined; this.ovBy = undefined;
    this.blockT = this.backT = this.giveT = this.stuckT = this.holdT = this.heldT = this.jamT = this.okT = this.ovT = this.proceedT = 0;
    this.noBackAt = -99;
    this.pref = undefined; this.still = this.react = this.lcT = 0; this.lcSig = undefined; this.sig = undefined;
    this.preview = undefined; this.hin = undefined; this.slot = undefined; this.turnDistance = 0;
    this.wx = this.wz = this.wry = this.wcs = this.wsn = this.elevation = this.bank = this.pitch = 0; this.contact = undefined;
    this.cp = 1; this.sp = 0; this.cb = 1; this.sb = 0;
    this.roll = 0; this.rollCos = 1; this.rollSin = 0;
    this.hillS = undefined; this.mergeOffset = undefined; this.hillPose = undefined;
    this.mesh = undefined; this.tint = undefined; this.wetTint = undefined; this.mirrorTints = undefined; this.plate = undefined; this.seats = 0; this.instanced = undefined;
    this._k16 = this._k32 = 0;
    this._tx = this._tz = NaN; this._thf = undefined; this._lgCache = null; this._fut = undefined;
    Object.assign(this, init);
  }
}
let halfCum = null;
function randomHalf(ok) {
  if (!halfCum) { halfCum = []; let t = 0; for (const h of HALVES) { t += h.len; halfCum.push(t); } }
  for (let k = 0; k < 20; k++) {
    const r = Math.random() * halfCum.at(-1), i = halfCum.findIndex((v) => v >= r), h = HALVES[i];
    if (!ok || ok(h)) return h;
  }
  return null;
}
const depotHalf = HALVES.find((h) => h.edge.code === 'H1' && h.dir > 0 && h.from.x < 1);
export function spawnCar(kind = 'car', minDist = 45) {
  const K = KINDS[kind];
  for (let tries = 0; tries < 60; tries++) {
    const h = randomHalf();
    if (!h) continue;
    const c = new Car({ id: ++carId, kind, w: K.w, len: K.len, acc: K.acc * rand(0.85, 1.15), pref: pick(SCOOTER_PREF), lane: Math.floor(rand(0, h.type.n)) });
    const off = laneOff(c, h, c.lane), start = h.sIn + 12, end = h.stopS(false) - 8;
    if (end <= start) continue;
    const s = rand(start, end), P = h.P(s, off, tmpP), x = P.x, z = P.z;
    const gate = DEPOT.box;
    if (h === depotHalf && x + c.len / 2 > gate.left && x - c.len / 2 < gate.right) continue;
    if (Math.hypot(x - bg.x, z - bg.z) < minDist) continue;
    if (carsNear(x, z, 25).some((o) => (o.hf === h || o.parked) && Math.abs(o.lat - off) < (c.w + o.w) / 2 + 1.5 && Math.abs(o.s - s) < (c.len + o.len) / 2 + (o.s > s ? 12 : 8))) continue;
    const hd = Math.atan2(P.tx, P.tz), A = roadBodyInto(spawnBody, SHAPES[kind], x, z, hd);
    if (carsNear(x, z, 13).some((o) => gap(A, carBody(o), 0.8) < 0.8)) continue;
    if (pedsNear(x, z, K.len / 2 + 3).some((p) => Math.hypot(p.x - x, p.z - z) < K.len / 2 + 3)) continue;
    if (polesNear(x, z, 5).some((p) => poleGap(A, p) < 0.4)) continue;
    Object.assign(c, { x, z, h: hd, v: rand(4, 9), vmax: rand(K.vmax[0], K.vmax[1]), hf: h, s, lat: off, off }, makeInstProxy(kind));
    targetExit(c);
    syncMesh(c);
    addTrafficCar(c);
    return c;
  }
}

function spawnParked() {
  const kind = pick(['car', 'car', 'car', 'taxi', 'truck']), K = KINDS[kind];
  for (let tries = 0; tries < 60; tries++) {
    const h = randomHalf((q) => q.edge !== hillEntry.edge && q.type.n >= 2 && q.edge.line.pts.length === 2);
    if (!h) continue;
    const off = h.type.half - EDGE - 0.15 - K.w / 2, start = h.sIn + 26, end = h.stopS(false) - 22;
    if (end <= start) continue;
    const s = rand(start, end), P = h.P(s, off, tmpP), x = P.x, z = P.z;
    if (Math.hypot(x - bg.x, z - bg.z) < 40) continue;
    if (Math.hypot(x - DEPOT.xc, z - DEPOT.z0) < 40) continue;
    if (PHYS.some((st) => st.half === h && Math.abs(st.s - s) < 34)) continue;
    if (parked.some((o) => Math.hypot(o.x - x, o.z - z) < 30)) continue;
    const hd = Math.atan2(P.tx, P.tz), A = roadBodyInto(spawnBody, SHAPES[kind], x, z, hd);
    if (polesNear(x, z, 5).some((p) => poleGap(A, p) < 0.4)) continue;
    const c = new Car({ kind, parked: true, w: K.w, len: K.len, x, z, h: hd, v: 0, hf: h, s, lat: off, off, fx: Math.sin(hd), fz: Math.cos(hd), ...makeInstProxy(kind) });
    syncMesh(c);
    addTrafficCar(c);
    parked.push(c);
    let list = parkedByHalf.get(h);
    if (!list) parkedByHalf.set(h, list = []);
    list.push(c);
    return;
  }
}

function refreshActive() {
  act.length = 0;
  const bx = bg.x, bz = bg.z, rOn = range * range, rOff = (range + 30) * (range + 30);
  for (let i = 0; i < cars.length; i++) {
    const c = cars[i], dx = c.x - bx, dz = c.z - bz, d2 = dx * dx + dz * dz;
    const on = d2 < (c.active ? rOff : rOn);
    if (on !== c.active) { c.active = on; c.mesh.visible = on; }
    if (on) act.push(c);
  }
  for (let k = 0; k < act.length; k++) {
    const b = act[k].blockBy;
    if (!b || b === true || b.active || !cars.includes(b)) continue;
    b.active = b.mesh.visible = true;
    act.push(b);
  }
}

export function resetTraffic(level) {
  for (let i = 0; i < cars.length; i++) {
    const c = cars[i];
    releaseSlot(c);
    if (c.mesh.parent) c.mesh.parent.remove(c.mesh);
  }
  cars.length = 0; carById.clear(); carByIdArr.length = 0; parked.length = 0; parkedByHalf.clear(); act.length = 0;
  pendingCars.length = 0; retryTime = retryMisses = 0; workerPending = -1;
  STATS.retries = STATS.failures = STATS.removed = STATS.windowHolds = STATS.deadHolds = 0;
  trafficTrace.events.length = 0;
  actT = unjamT = 0;
  carGrid16.clear(); carGrid32.clear();
  ensurePoleGrid();
  range = level.range ?? 220;
  for (let k = 0; k < level.parked; k++) spawnParked();
  for (let k = 0; k < level.cars; k++) {
    const r = Math.random();
    const kind = r < 0.16 ? 'taxi' : r < 0.3 ? 'truck' : 'car';
    if (!spawnCar(kind)) pendingCars.push(kind);
  }
  for (let k = 0; k < level.scooters; k++) if (!spawnCar('scooter')) pendingCars.push('scooter');
  if (level.cars > 0) hillSeeds.forEach((s,i) => spawnHillCar(s, i%2 && level.scooters ? 'scooter' : 'car'));
  refreshActive();
}

// 路網用格子座標。實際間隙用跟網格相同的世界座標與朝向。
const warpTmp = { x: 0, z: 0 }, spawnBody = {}, nextBody = {}, prevBody = {}, pedBodyTmp = {}, busBodyCache = {};
let busBX = NaN, busBZ = NaN, busBH = NaN, busBY = NaN, busBZr = NaN, busBZf = NaN;
export function busBody() {
  if (busBX !== bus.x || busBZ !== bus.z || busBH !== bus.h || busBY !== bus.y || busBZr !== dims.zr || busBZf !== dims.zf) {
    busBX = bus.x; busBZ = bus.z; busBH = bus.h; busBY = bus.y; busBZr = dims.zr; busBZf = dims.zf;
    bodyInto(busBodyCache, busShape(dims.zr, dims.zf), bus.x + Math.sin(bus.h) * dims.mid, bus.z + Math.cos(bus.h) * dims.mid, bus.h, bus.y);
  }
  return busBodyCache;
}
export function roadBodyInto(out, shape, x, z, h, y = hillY(x,z)) {
  warp(x, z, warpTmp);
  return bodyInto(out, shape, warpTmp.x, warpTmp.z, warpH(x, z, h), y);
}
export function roadBody(shape, x, z, h, y = hillY(x,z)) {
  warp(x, z, warpTmp);
  return body(shape, warpTmp.x, warpTmp.z, warpH(x, z, h), y);
}
export function carBody(c) {
  let ct = c.contact;
  if (ct && ct.x === c.x && ct.z === c.z && ct.h === c.h) return ct.body;
  if (c.kind !== 'bus') {
    if (!ct) ct = c.contact = { x: NaN, z: NaN, h: NaN, body: {} };
    ct.x = c.x; ct.z = c.z; ct.h = c.h;
    return roadBodyInto(ct.body, SHAPES[c.kind], c.x, c.z, c.h);
  }
  const h = c.mesh.rotation.y, mid = 2.7;
  if (!ct) ct = c.contact = { x: NaN, z: NaN, h: NaN, body: {} };
  ct.x = c.x; ct.z = c.z; ct.h = c.h;
  return bodyInto(ct.body, SHAPES.bus, c.mesh.position.x + Math.sin(h) * mid, c.mesh.position.z + Math.cos(h) * mid, h);
}
function copyBody(dst, src) {
  dst.x = src.x; dst.z = src.z; dst.y = src.y; dst.fx = src.fx; dst.fz = src.fz; dst.parts = src.parts; dst.bounds = src.bounds;
  return dst;
}
const poleGap = (A, p, limit = Infinity) => p.collision ? gap(A, p.collision, limit) : postGap(A, p.wx ?? warp(p.x, p.z, warpTmp).x, p.wz ?? warpTmp.z, p.r);

let blocker = null, blockPed = null, lastGapWry = 0;
function gapAt(c, x, z, h, previous = null, margin = 0) {
  // previous 可能指向 prevBody（獨立暫存）；安全呼叫 roadBodyInto / carBody 不會覆寫 previous
  let A;
  if (x === c.x && z === c.z && h === c.h && !previous) {
    A = carBody(c);
    lastGapWry = c.wry;
  } else {
    warp(x, z, warpTmp);
    lastGapWry = warpH(x, z, h);
    A = bodyInto(nextBody, SHAPES[c.kind], warpTmp.x, warpTmp.z, lastGapWry, hillY(x,z));
  }
  const limit = previous ? margin : 0.2, cHalf = c.len * 0.55;
  let best = Infinity; blocker = null; blockPed = null;
  const { cells: cCells, pad: cPad, stride: cStr } = carGrid16;
  let i0 = Math.floor((x - 11) / 16) + cPad, i1 = Math.floor((x + 11) / 16) + cPad;
  let j0 = Math.floor((z - 11) / 16) + cPad, j1 = Math.floor((z + 11) / 16) + cPad;
  if (i0 < 0) i0 = 0; if (i1 >= cStr) i1 = cStr - 1;
  if (j0 < 0) j0 = 0; if (j1 >= cStr) j1 = cStr - 1;
  for (let i = i0; i <= i1; i++) {
    const row = i * cStr;
    for (let j = j0; j <= j1; j++) {
      const b = cCells[row + j];
      if (!b) continue;
      for (let k = 0; k < b.length; k++) {
        const o = b[k];
        if (o === c) continue;
        const dx = o.x - x, dz = o.z - z;
        if (dx > 11 || dx < -11 || dz > 11 || dz < -11) continue;
        // 外接圓快速拒絕（涵蓋 warp 剪切偏移約 0.6 m）：遠於最大可能接觸距離直接跳過 carBody/gap
        const mr = cHalf + o.len * 0.55 + 1.4;
        if (dx * dx + dz * dz > mr * mr) continue;
        const B = carBody(o), d = gap(A, B, limit);
        if (d < limit && d < best && (!previous || (d < margin && d < gap(previous, B) - 1e-5))) { best = d; blocker = o; blockPed = null; }
      }
    }
  }
  const { cells: pCells, pad: pPad, stride: pStr } = pedGrid16;
  const pedR = cHalf + 1.2, pedR2 = pedR * pedR;
  i0 = Math.floor((x - 4) / 16) + pPad; i1 = Math.floor((x + 4) / 16) + pPad;
  j0 = Math.floor((z - 4) / 16) + pPad; j1 = Math.floor((z + 4) / 16) + pPad;
  if (i0 < 0) i0 = 0; if (i1 >= pStr) i1 = pStr - 1;
  if (j0 < 0) j0 = 0; if (j1 >= pStr) j1 = pStr - 1;
  for (let i = i0; i <= i1; i++) {
    const row = i * pStr;
    for (let j = j0; j <= j1; j++) {
      const b = pCells[row + j];
      if (!b) continue;
      for (let k = 0; k < b.length; k++) {
        const p = b[k], dx = p.x - x, dz = p.z - z;
        if (dx * dx + dz * dz > pedR2) continue;
        const B = roadBodyInto(pedBodyTmp, pedShape(p), p.x, p.z, Math.atan2(p.px * p.dir, p.pz * p.dir), curbHeight(p, p.s));
        const d = gap(A, B, limit);
        if (d < limit && d < best && (!previous || (d < margin && d < gap(previous, B) - 1e-5))) { best = d; blocker = null; blockPed = p; }
      }
    }
  }
  if (!app.school && Math.abs(bg.x - x) < 16 && Math.abs(bg.z - z) < 16) {
    const B = busBody(), d = gap(A, B, limit);
    if (d < limit && d < best && (!previous || (d < margin && d < gap(previous, B) - 1e-5))) { best = d; blocker = null; blockPed = null; }
  }
  const { cells: plCells, pad: plPad, stride: plStr } = poleGrid16;
  i0 = Math.floor((x - 5) / 16) + plPad; i1 = Math.floor((x + 5) / 16) + plPad;
  j0 = Math.floor((z - 5) / 16) + plPad; j1 = Math.floor((z + 5) / 16) + plPad;
  if (i0 < 0) i0 = 0; if (i1 >= plStr) i1 = plStr - 1;
  if (j0 < 0) j0 = 0; if (j1 >= plStr) j1 = plStr - 1;
  for (let i = i0; i <= i1; i++) {
    const row = i * plStr;
    for (let j = j0; j <= j1; j++) {
      const b = plCells[row + j];
      if (!b) continue;
      for (let k = 0; k < b.length; k++) {
        const p = b[k], dx = p.x - x, dz = p.z - z;
        const mr = cHalf + p.r + 1.0;
        if (dx * dx + dz * dz > mr * mr) continue;
        const d = poleGap(A, p, limit);
        if (d < limit && d < best && (!previous || (d < margin && d < poleGap(previous, p) - 1e-5))) { best = d; blocker = null; blockPed = null; }
      }
    }
  }
  return best;
}

function busAhead(x, z, fx, fz, margin) {
  const rx = x - bg.x, rz = z - bg.z;
  const px = -rx * bg.fz + rz * bg.fx, pz = rx * bg.fx + rz * bg.fz;
  const dx = -fx * bg.fz + fz * bg.fx, dz = fx * bg.fx + fz * bg.fz;
  const hx = 1.25 + margin, hz = 6.3;
  let t0 = -Infinity, t1 = Infinity;
  if (Math.abs(dx) < 1e-6) { if (Math.abs(px) > hx) return -1; }
  else { const a = (-hx - px) / dx, b = (hx - px) / dx; t0 = Math.max(t0, Math.min(a, b)); t1 = Math.min(t1, Math.max(a, b)); }
  if (Math.abs(dz) < 1e-6) { if (Math.abs(pz) > hz) return -1; }
  else { const a = (-hz - pz) / dz, b = (hz - pz) / dz; t0 = Math.max(t0, Math.min(a, b)); t1 = Math.min(t1, Math.max(a, b)); }
  if (t1 < 0 || t0 > t1) return -1;
  return Math.max(0, t0);
}

function laneClear(c, off) {
  const { cells, pad, stride } = carGrid32;
  let i0 = Math.floor((c.x - 40) / 32) + pad, i1 = Math.floor((c.x + 40) / 32) + pad;
  let j0 = Math.floor((c.z - 40) / 32) + pad, j1 = Math.floor((c.z + 40) / 32) + pad;
  if (i0 < 0) i0 = 0; if (i1 >= stride) i1 = stride - 1;
  if (j0 < 0) j0 = 0; if (j1 >= stride) j1 = stride - 1;
  for (let i = i0; i <= i1; i++) {
    const row = i * stride;
    for (let j = j0; j <= j1; j++) {
      const b = cells[row + j];
      if (!b) continue;
      for (let k = 0; k < b.length; k++) {
        const o = b[k];
        if (o === c || !o.active || o.hf !== c.hf || (o.phase !== 0 && !o.parked)) continue;
        const f = o.s - c.s, lat = o.lat - off;
        if (o.parked) { if (f > -(o.len + c.len) / 2 - 1 && f < 30 && Math.abs(lat) < (o.w + c.w) / 2 + 0.3) return false; continue; }
        if (Math.abs(f) < (o.len + c.len) / 2 + 3 && Math.abs(lat) < (o.w + c.w) / 2 + 0.3) return false;
      }
    }
  }
  return true;
}

export const trafficTrace = {
  enabled: false, events: [],
  add(event) { if (this.events.length === 64) this.events.shift(); this.events.push(event); },
};
// windowHolds 每次進入末段停等計一次；deadHolds 記連續 45 秒路口禮讓後交由 unjam 處理的次數。
export const STATS = { blocks: 0, crashes: 0, removed: 0, retries: 0, failures: 0, windowHolds: 0, deadHolds: 0,
  get pending() { return workerPending >= 0 ? workerPending : pendingCars.length; } };
let actT = 0;
function moveIndex(c) {
  const k16 = carGrid16.keyOf(c.x, c.z), k32 = carGrid32.keyOf(c.x, c.z);
  if (k16 !== c._k16) { carGrid16.remove(c, c._k16); c._k16 = carGrid16.add(c, k16); }
  if (k32 !== c._k32) { carGrid32.remove(c, c._k32); c._k32 = carGrid32.add(c, k32); }
}
// 山路與市區共用實體、空間索引、碰撞回退與渲染池。
function spawnHillCar(s, kind) {
  const p = hillPose(s), K = KINDS[kind];
  if (Math.hypot(p.x-bg.x,p.z-bg.z)<18) return;
  const c = new Car({ id: ++carId, kind, w: K.w, len: K.len, acc: K.acc, pref: pick(SCOOTER_PREF),
    x: p.x, z: p.z, h: p.h, v: 4, vmax: 7, phase: 0, pk: -1,
    hillS: s, mergeOffset: 0, hillPose: {}, ...makeInstProxy(kind) });
  hillTrack(c); track(c); syncMesh(c); addTrafficCar(c);
}
function updateHillCar(c, dt) {
  if (c.hillS == null) startHill(c);
  const want = hillSpeed(c, bg, carsNear(c.x,c.z,26)) * (gripFactor() < 1 ? 0.9 : 1);
  const v = Math.max(0,c.v + clamp(want-c.v,-6*gripFactor()*dt,c.acc*dt));
  const next = c.hillS + v*dt, p = hillPose(next,c.mergeOffset,c.hillPose);
  c.mesh.userData.brake.visible = want < c.v || v < .2;
  if (v && gapAt(c,p.x,p.z,p.h,carBody(c),.08) < .08) {
    c.v=0; c.waiting=true; c.mesh.userData.brake.visible=true;
    return;
  }
  c.v=v;
  if (!v) return;
  c.x=p.x; c.z=p.z; c.h=p.h; c.fx=Math.sin(p.h); c.fz=Math.cos(p.h);
  c.hillS=next;
  c.roll=((c.roll??0)+v*dt/wheelRadius[c.kind])%(2*Math.PI);
  c.rollCos=Math.cos(c.roll); c.rollSin=Math.sin(c.roll);
  const hill=hillTrack(c);
  track(c);
  if (!hill) targetExit(c);
  moveIndex(c);
  syncMesh(c);
}

// Worker 中途失效、改由主執行緒接手時，快照沒帶路徑與下一個方向，先補齊，否則車會停住不動
function adoptWorkerCars() {
  for (const c of cars) {
    if (c.parked || c.hillS != null || !c.hf) continue;
    c.off = laneOff(c, c.hf, c.lane);
    if (c.phase === 1) {
      const p = c.hf.P(Math.min(c.hf.sIn + 3, c.hf.len / 2), c.off, tmpP);
      c.path = [[p.x, p.z]]; c.pi = 0; c.tx = p.x; c.tz = p.z; c.lwHold = false;
    } else if (c.phase === 0) { if (!c.hf.exits.some((e) => e.half === c.next)) targetExit(c); else stopTargets(c); }
    else {
      const left = c.hf.exits.find((e) => e.turn === 'L'), slot = c.hf.turnBox && boxSlots(c.hf.turnBox).find((q) => !q.occ && Math.hypot(q.x - c.x, q.z - c.z) < 12);
      if (!left || !slot) { targetExit(c); continue; }
      setTurn(c, left); c.node = c.hf.to; slot.occ = c; c.slot = slot; c.path = boxPath(c, slot); c.pi = 0; c.tx = slot.x; c.tz = slot.z;
    }
  }
}
export function updateCars(stepDt, farDt = stepDt, first = true) {
  if (workerPending >= 0) adoptWorkerCars();
  workerPending = -1;
  if (first) {
    if (actT <= 0) { actT = 0.2; refreshActive(); }
    flashOn = app.time % 0.9 < 0.45;
    flasher.color.setHex(flashOn ? 0xff6800 : 0x592100);
  }
  actT -= stepDt;

  const gate = DEPOT.box, depotStopping = lightFor(depotHalf) !== 'g';
  const bx = bg.x, bz = bg.z;
  const { cells: c16, pad: p16, stride: s16 } = carGrid16;
  const { cells: c32, pad: p32, stride: s32 } = carGrid32;
  const { cells: wp16, pad: wpp16, stride: wsp16 } = walkPedGrid16;
  for (let ai = 0; ai < act.length; ai++) {
    const c = act[ai];
    if (c.parked) continue;
    if (first) c.nearBus = Math.abs(c.x - bx) < 24 && Math.abs(c.z - bz) < 24;
    const dt = c.nearBus ? stepDt : farDt;
    if (!dt) continue;
    if (onHill(c)) { updateHillCar(c,dt); continue; }
    const ud = c.mesh.userData;
    if (c.phase === 3) {
      const b = c.hf.turnBox, u = b?.u;
      let ahead = false;
      if (c.slot && c.slot.row > 0) {
        const slots = boxSlots(b);
        for (let si = 0; si < slots.length; si++) {
          const o = slots[si];
          if (o.col === c.slot.col && o.row < c.slot.row && slotTaken(o) && o.occ.phase === 3) { ahead = true; break; }
        }
      }
      const group = boxGroup(c), cls = c.node.cls;
      if (!ahead && phaseState(cls, group, app.time) === 'g') {
        const p = c.next.P(Math.min(c.next.sIn + 3, c.next.len / 2), laneOff(c, c.next, exitLane(c)), tmpP2);
        if (!windowTooShort(c, cls, group, false, Math.hypot(p.x - c.x, p.z - c.z) + c.len / 2) &&
            !exitBlocked(c) && !busyCross(c, u)) {
          releaseSlot(c); enterRoad(c, c.next, exitLane(c));
        }
      }
      c.waiting = c.phase === 3;
      ud.brake.visible = true; ud.L.visible = ud.R.visible = false;
      continue;
    }
    if (c.phase === 0 && (c._tx !== c.x || c._tz !== c.z || c._thf !== c.hf)) track(c);
    const dx = c.tx - c.x, dz = c.tz - c.z, dist = Math.sqrt(dx * dx + dz * dz);
    const fx = c.fx, fz = c.fz;
    let want = c.phase === 1 ? Math.min(c.vmax, 6.5) : c.phase === 2 ? Math.min(5, 0.2 + dist * 1.3) : gripFactor() < 1 ? c.vmax * 0.9 : c.vmax;   // 雨天直行車速慢一成
    // 鑽車縫的機車靠近禁行車道，轉進大道要對準出口才改看遠方，否則會切進內側。待轉格位也要停準，才不會擋到下一格。
    const alignExit = c.phase === 1 && c.kind === 'scooter' && c.pref === 'split' && c.hf.type.name === 'L';
    const arrived = c.go && c.phase === 0 ? c.s >= c.ts0 - 2.5 : (c.phase !== 1 || c.pi >= c.path.length - 1) && (dist < (c.phase === 2 ? 0.08 : alignExit ? 0.5 : 2.5) || (dist < (c.phase === 2 ? 0.8 : 10) && dx * fx + dz * fz < 0));

    if (c.phase === 0 && dist < 20 && c.wantLane !== c.lane && c.kind !== 'scooter') {
      const exits = c.hf.exits;
      let cur = null;
      for (let ei = 0; ei < exits.length; ei++) if (exits[ei].half === c.next) { cur = exits[ei]; break; }
      if (!cur || !laneAllows(c.hf, c.lane, cur.turn)) {
        okExits.length = 0;
        for (let ei = 0; ei < exits.length; ei++) if (laneAllows(c.hf, c.lane, exits[ei].turn)) okExits.push(exits[ei]);
        if (okExits.length) setTurn(c, pick(okExits));
      }
      c.wantLane = c.lane;
    }
    let mustStop = false;
    if (c.phase === 0 && c.hf.signal) {
      const st = lightFor(c.hf, c.turn === 'L' && !c.twoStage);
      const lwOk = c.turn === 'L' && !c.twoStage && c.hf.lwait && st === 'r' && lightFor(c.hf) === 'g' && lwaitUsed(c.hf, c) + c.len + 1 <= c.hf.lwait.len;
      mustStop = !lwOk && (st === 'r' || (st === 'y' && dist > c.v * 1.2));
      // 沒有左轉箭頭的路口，等對向等了整個綠燈的左轉車會趁黃燈轉完；橫向來車由 busyCross 等它離開
      const tail = c.turn === 'L' && !c.twoStage && st !== 'r' && c.heldT > 2 && !protectedLeft(c.hf);
      const committed = c.go && c.s > c.ts || tail;
      if (committed) { mustStop = false; if (tail) c.windowHold = false; }
      if (st === 'r' && !lwOk) c.windowHold = false;
      else if (!committed && !mustStop && c.ts - c.s <= Math.max(16, c.v * c.v / 7 + 5)) {
        const ahead = Math.max(0, c.ts - c.s), arrow = !lwOk && c.turn === 'L' && !c.twoStage && protectedLeft(c.hf);
        const distance = Math.max(0, c.ts0 - c.s) + approachLength(c, !!lwOk);
        if (!windowTooShort(c, c.hf.to.cls, c.hf.armIn.group, arrow, distance)) c.windowHold = false;
        else if (c.v < 1 || ahead >= c.v * c.v / 7) { if (!c.windowHold) STATS.windowHolds++; c.windowHold = true; }
        mustStop = c.windowHold;
      }
      if (mustStop && c.go && c.s < c.ts) { c.go = false; const p = c.hf.P(c.ts, c.off, tmpP); c.tx = p.x; c.tz = p.z; }   // 往原本停等點開的途中轉紅燈、還沒過停止線：退回停止線前停
    }
    if (c.phase !== 0 || mustStop || dist > 16) c.sigHold = false;
    else if ((c.holdT = (c.holdT || 0) - dt) <= 0) { c.holdT = 0.25; c.sigHold = signalBlocked(c); }
    const hold = c.phase === 0 && !mustStop && (c.hold || c.sigHold);
    if (mustStop || hold) want = arrived ? 0 : Math.min(want, Math.sqrt(7 * Math.max(dist - 1.5, 0)));
    if (c.phase === 1 && c.leftGap && c.lwHold) {
      const red = lightFor(c.lwH) === 'r', gap = c.leftGap - c.turnDistance;
      if (!oncoming(c, c.lwH, red) && !exitBlocked(c, c.hf, c.lane)) c.lwHold = false;
      else want = gap < 0.2 ? 0 : Math.min(want, Math.sqrt(7 * gap));
    }
    else if (c.phase === 1 && c.lwHold) {
      if (lightFor(c.lwH, true) === 'g') {
        let x = c.x, z = c.z, remaining = c.len / 2;
        for (let i = c.pi; i < c.path.length; i++) {
          const [px, pz] = c.path[i]; remaining += Math.hypot(px - x, pz - z); x = px; z = pz;
        }
        if (!windowTooShort(c, c.node.cls, c.lwH.armIn.group, true, remaining) && !exitBlocked(c, c.hf, c.lane)) c.lwHold = false;
      }
      if (c.lwHold) { lwaitPos(c.lwH.lwait, c.x, c.z, lwq); const gap = c.lwH.lwait.front(lwq.lat) - 0.3 - (lwq.t + c.len / 2); want = gap < 0.2 ? 0 : Math.min(want, Math.sqrt(7 * gap)); }
    }
    else if (c.phase === 0 && dist < 14) want = Math.min(want, (c.turn ? 5.5 : 8) * (c.hf.signal ? 1 : Math.sqrt(gripFactor())));   // 要轉彎的先慢下來；雨天沒號誌的路口再慢一點，停車距離才跟晴天一樣

    const wantNow = c.wantLane === -1 && c.s < (c.hf.ext?.s1 ?? 1e9) + 2 ? 0 : c.wantLane;
    if (c.phase === 0 && wantNow !== c.lane && dist < c.changeAt) {
      const off = laneOff(c, c.hf, wantNow), step = Math.sign(wantNow - c.lane);
      let clear = true;
      for (let l = c.lane + step; clear; l += step) {
        clear = laneClear(c, laneOff(c, c.hf, l));
        if (l === wantNow) break;
      }
      if (clear && dist > 18) {
        c.lcSig = wantNow < c.lane ? 'L' : 'R'; c.lcT = 2.5;
        c.lane = wantNow; c.off = off;
        stopTargets(c);
      }
    }

    if (c.kind === 'scooter' && c.phase === 0) {
      const side = c.hf.to.rb ? 0 : c.turn === 'R' ? (c.pref === 'edge' ? 0 : -1) : c.turn === 'L' && !c.twoStage && c.hf.type.name !== 'L' ? 1 : 0, was = c.inner;
      if (side !== was && dist > 18 && (!side || dist < c.changeAt + 20)) {
        c.inner = side;
        const lane = side > 0 ? 0 : c.hf.type.n - 1, off = laneOff(c, c.hf, lane), step = off < c.lat ? -1.5 : 1.5;
        let clear = laneClear(c, off);
        for (let l = c.lat + step; clear && (off - l) * step > 0; l += step) clear = laneClear(c, l);
        if (clear) { if (Math.abs(off - c.lat) > 1) { c.lcSig = step < 0 ? 'L' : 'R'; c.lcT = 2.5; } c.lane = c.wantLane = lane; c.off = off; stopTargets(c); }
        else c.inner = was;
      } else if (side && side !== was && dist < 18 && c.hf.exits.length > 1) reroute(c);   // 換不過去就改走別的方向
    }
    const gateGap = gate.left - c.x - c.len / 2 - 0.6;
    let waitGate = false;
    if (depotStopping && c.phase === 0 && c.hf === depotHalf &&
        c.z >= gate.north && c.z <= gate.south && gateGap >= -0.6 && gateGap < 25) {
      const required = gate.right + c.len + 2.6;
      const nearG = carsNear((c.x + required) * 0.5, c.z, Math.max(30, required - c.x));
      for (let gi = 0; gi < nearG.length; gi++) {
        const o = nearG[gi];
        if (o === c || !o.active || o.x <= c.x || o.x - o.len / 2 >= required ||
            o.x + o.len / 2 <= gate.left || Math.abs(o.z - c.z) >= (o.w + c.w) / 2 + 0.15) continue;
        waitGate = true; break;
      }
      if (!waitGate) {
        const clearance = busAhead(c.x, c.z, fx, fz, c.w / 2 + 0.25);
        waitGate = clearance >= 0 && c.x + clearance < required;
      }
      if (waitGate) want = Math.min(want, Math.sqrt(7 * Math.max(0, gateGap)));
    }

    // 依車速自適應空間分桶（慢速/停等查 16 m 格、快速查 32 m 格），檢查鄰車數再降 3～5 倍，判定完全相同
    const look = 8 + c.v * 2, cx0 = c.x, cz0 = c.z;
    const scanR = Math.min(45, look + c.len * 0.5 + 8.6);
    const use16 = scanR <= 20;
    const gCells = use16 ? c16 : c32, gPad = use16 ? p16 : p32, gStr = use16 ? s16 : s32, gStep = use16 ? 16 : 32;
    let ci0 = Math.floor((cx0 - scanR) / gStep) + gPad, ci1 = Math.floor((cx0 + scanR) / gStep) + gPad;
    let cj0 = Math.floor((cz0 - scanR) / gStep) + gPad, cj1 = Math.floor((cz0 + scanR) / gStep) + gPad;
    if (ci0 < 0) ci0 = 0; if (ci1 >= gStr) ci1 = gStr - 1;
    if (cj0 < 0) cj0 = 0; if (cj1 >= gStr) cj1 = gStr - 1;
    // 鄰車只能把目標速度下修到 0。已確定停車時，仍照常做行人、路權與碰撞判定。
    c.lead = null;
    follow: for (let i = ci0; want > 0 && i <= ci1; i++) {
      const row = i * gStr;
      for (let j = cj0; j <= cj1; j++) {
        const b = gCells[row + j];
        if (!b) continue;
        for (let k = 0; k < b.length; k++) {
          const o = b[k];
          const rx = o.x - cx0, rz = o.z - cz0;
          if (rx > scanR || rx < -scanR || rz > scanR || rz < -scanR) continue;
          if (o === c || !o.active) continue;
          if ((c.phase === 1 || c.phase === 2) && !o.parked) {   // 路口裡依兩車的路線判斷，只有幾乎平行的前車才照跟車距離
            const w2 = crossingRoom(c, o) * 1.2;
            if (w2 < want) { want = w2; c.lead = o; if (!want) break follow; }
            if (o.fx * fx + o.fz * fz < 0.94) continue;
          }
          // 在後方或旁邊太遠的車，下面兩種判斷都一定略過，先擋掉
          const ahead = rx * fx + rz * fz, aside = rz * fx - rx * fz, reach = (c.w + o.len + o.w) * 0.5 + 0.5;
          if (ahead <= 0 || aside > reach || aside < -reach || o === c || !o.active) continue;
          if (c.phase === 2 && o.phase === 3 && o.node === c.node) continue;
          if (o.fx * fx + o.fz * fz < 0.3) {
            if (o.parked || goesFirst(c, o) || (o.blockBy === c && o.blockT > 0.3)) continue;
            const f2 = rx * fx + rz * fz;
            if (f2 <= 0) continue;
            const la = -rx * fz + rz * fx, a1 = -fz * o.fx + fx * o.fz, a2 = fz * o.fz + fx * o.fx, b1 = fx * o.fx + fz * o.fz, b2 = -fx * o.fz + fz * o.fx;
            const extL = Math.abs(a1) * o.len * 0.5 + Math.abs(a2) * o.w * 0.5, extF = Math.abs(b1) * o.len * 0.5 + Math.abs(b2) * o.w * 0.5;
            if (Math.abs(la) > c.w * 0.5 + extL + 0.5 || f2 - extF - c.len * 0.5 > 3 + c.v) continue;
            const w2 = Math.max(0, f2 - extF - c.len * 0.5 - 1.2) * 1.2;
            if (w2 < want) { want = w2; c.lead = o; if (!want) break follow; }
            continue;
          }
          if (c.phase === 1 && o.phase === 1 && o.blockBy === c && o.blockT > 0.3 && !(o.backT > 0)) continue;
          if (o.parked && c.phase === 0) continue;
          const fwd = rx * fx + rz * fz, gp = (o.len + c.len) * 0.5 + 2.6;
          // 同路段靠攏繞違停車時，落後的那台先讓。機車仍可貼近鑽行
          const side = c.phase === 0 && o.phase === 0 && o.hf === c.hf ? (c.kind === 'scooter' || o.kind === 'scooter' ? 0.12 : 0.4) : -0.1;
          if (fwd <= 0 || fwd > gp + look || Math.abs(-rx * fz + rz * fx) > (o.w + c.w) * 0.5 + side) continue;
          const w2 = Math.max(0, fwd - gp) * 1.2 * gripFactor();   // 雨天跟車距離拉長
          if (w2 < want) { want = w2; c.lead = o; if (!want) break follow; }
        }
      }
    }

    let busPass = null, cdTx = 0, cdTz = 0;
    const nearBusRough = Math.abs(cx0 - bx) < look + 18 && Math.abs(cz0 - bz) < look + 18;
    if (nearBusRough) {
      if (c.kind === 'scooter' && c.phase === 0) {
        const cd = c.hf.P(c.s, 0, tmpP);
        cdTx = cd.tx; cdTz = cd.tz;
        if (cdTx * bg.fx + cdTz * bg.fz > 0.9) {
          const rx = -cdTz, rz = cdTx, dxb = bx - cx0, dzb = bz - cz0, along = dxb * cdTx + dzb * cdTz;
          const road = c.hf.type, lateral = dxb * rx + dzb * rz, width = 1.78 + c.w / 2 + 0.35;
          if (along > -9 && along < 15 && Math.abs(lateral) < 4) {
            const off = c.lat, a0 = off + lateral - width, a1 = off + lateral + width;
            const firstT = Math.abs(a0 - off) <= Math.abs(a1 - off) ? a0 : a1, secondT = firstT === a0 ? a1 : a0;
            const minL = scooterMin(c, road), maxL = road.half - EDGE - c.w / 2, hd = Math.atan2(cdTx, cdTz);
            if (firstT >= minL && firstT <= maxL && laneClear(c, firstT) && gapAt(c, cx0 + rx * (firstT - off) + cdTx * 2, cz0 + rz * (firstT - off) + cdTz * 2, hd) > 0.15) busPass = firstT;
            else if (secondT >= minL && secondT <= maxL && laneClear(c, secondT) && gapAt(c, cx0 + rx * (secondT - off) + cdTx * 2, cz0 + rz * (secondT - off) + cdTz * 2, hd) > 0.15) busPass = secondT;
            if (busPass !== null) want = Math.min(want, 2.5);
          }
        }
      }
      const hit = busAhead(cx0, cz0, fx, fz, c.w / 2 + 0.25);
      if (hit >= 0) {
        const gp = hit - c.len / 2;
        if (gp < look + 3) want = Math.min(want, Math.max(busPass === null ? 0 : 0.75, (gp - 2.4) * 1.2));
      }
    }

    const speed = Math.max(0, c.v), stopTime = speed / (9 * gripFactor()) + 0.15;
    const lookPed = c.len / 2 + Math.max(5, speed * stopTime / 2 + 2), pedReach = lookPed + 5;
    let yielding = false, retreat = false;
    let pi0 = Math.floor((cx0 - pedReach) / 16) + wpp16, pi1 = Math.floor((cx0 + pedReach) / 16) + wpp16;
    let pj0 = Math.floor((cz0 - pedReach) / 16) + wpp16, pj1 = Math.floor((cz0 + pedReach) / 16) + wpp16;
    if (pi0 < 0) pi0 = 0; if (pi1 >= wsp16) pi1 = wsp16 - 1;
    if (pj0 < 0) pj0 = 0; if (pj1 >= wsp16) pj1 = wsp16 - 1;
    for (let i = pi0; i <= pi1; i++) {
      const row = i * wsp16;
      for (let j = pj0; j <= pj1; j++) {
        const b = wp16[row + j];
        if (!b) continue;
        for (let k = 0; k < b.length; k++) {
          const p = b[k];
          const qx = p.x - cx0, qz = p.z - cz0;
          if (Math.abs(qx) > pedReach || Math.abs(qz) > pedReach) continue;
          const forward = qx * fx + qz * fz;
          if (forward <= 0 || forward > lookPed) continue;
          const side = -qx * fz + qz * fx;
          const nextSide = side + (-p.px * fz + p.pz * fx) * p.dir * p.speed * stopTime;
          const width = c.w / 2 + 2.2;
          if (Math.min(side, nextSide) > width || Math.max(side, nextSide) < -width) continue;
          if (p.waitingFor && Math.abs(side) > c.w / 2 + 0.4) continue;
          yielding = true;
          p.yieldedTo = true;   // 被車隊喚醒的車可能在行人啟用範圍外，讓行的人必須能走完這次穿越
          if (p.waitingFor === c && p.haltT > 3 && forward < c.len / 2 + 1 && speed < 0.2) retreat = true;
        }
      }
    }
    if (yielding) want = 0;

    if (c.v < 0.15) {
      c.still += dt;
      if (want > 0.5) {
        if (c.still > 1.2 && c.react <= 0 && !c.going) c.react = rand(0.25, 0.8);
        c.going = true;
        if (c.react > 0) { c.react -= dt; want = 0; }
      } else c.going = false;
    } else { c.still = 0; c.react = 0; c.going = false; }

    let ax = c.tx, az = c.tz;
    // 靜止且本步不會前進時，轉向量必為零。
    if (c.phase === 0 && (c.v > 0 || want > 0)) {
      let eff = busPass ?? c.off;
      const pkList = parkedByHalf.get(c.hf);
      if (pkList) {
        for (let k = 0; k < pkList.length; k++) {
          const p = pkList[k], f = p.s - c.s;
          if (f < -(p.len + c.len) / 2 - 2 || f > 26) continue;
          eff = Math.min(eff, p.off - p.w / 2 - 0.7 - c.w / 2);   // 兩車後照鏡各凸出約 0.22 m，再留 0.25 m。以前汽車留 0.5 m，鏡子剛好擦到就反覆倒車
          break;
        }
      }
      if (c.kind === 'scooter') eff = Math.max(eff, scooterMin(c, c.hf.type));   // 大道的機車閃車也不進禁行機車的內側車道
      const A = c.hf.P(Math.min(c.s + (busPass === null ? 8 : 3.5), c.go ? c.ts0 + 3 : Math.max(c.ts, c.s + 4)), eff, tmpP);   // 開往原本停等點（c.go）時瞄準點在它前面，不能回頭瞄斜的停止線
      ax = A.x; az = A.z;
    }
    if (c.phase === 1 || (c.phase === 2 && c.path)) {
      c.pi = pathIndex(c.path, c.pi, c.x, c.z, c, tmpP);
      ax = tmpP.x; az = tmpP.z;
    }

    const braking = want < c.v - 0.4 || (c.v < 0.3 && want < 0.3);
    if (c.lcT > 0) c.lcT -= dt;
    const sig = c.phase === 1 ? c.sig : c.turn && c.phase === 0 && dist < 38 && !c.twoStage ? c.turn : c.lcT > 0 ? c.lcSig : null;
    if (c.phase === 0) c.sig = c.turn && !c.twoStage ? c.turn : null;
    ud.brake.visible = braking;
    const bl = (app.time + (c.id % 7) * 0.11) % 0.8 < 0.4;
    ud.L.visible = bl && (sig === 'L' || !!c.crash);
    ud.R.visible = bl && (sig === 'R' || !!c.crash);

    // 紅燈會重設禮讓時間；連續超過 45 秒視為死結，交由 unjam 處理。
    // 等了很久都過不去的車，改走同車道可以走的其他方向。待轉格滿了的機車會等下一輪，後面堵著不待轉的車才讓開
    if (hold && c.phase === 0 && (c.jamT = (c.jamT || 0) + dt) > (c.twoStage ? 6 : 12)) {
      let rerouteNow = !c.twoStage;
      if (!rerouteNow) {
        const near = carsNear(c.x, c.z, 18);
        for (let ni = 0; ni < near.length; ni++) { const o = near[ni]; if (o.active && o.lead === c && !o.twoStage) { rerouteNow = true; break; } }
      }
      if (rerouteNow) { c.jamT = 0; reroute(c); }
      else c.jamT -= 1;
    }
    const heldT = c.heldT = hold ? (c.heldT || 0) + dt : 0;
    if (heldT > 45 && heldT - dt <= 45) STATS.deadHolds++;
    c.waiting = mustStop || (hold && heldT <= 45) || waitGate || yielding || c.react > 0 || !!c.lwHold && !(c.leftGap && lightFor(c.lwH) === 'r');
    if (trafficTrace.enabled) {
      const reason = c.windowHold ? '號誌末段淨空' : c.sigHold ? '出口或橫向未清空' : hold ? '路口禮讓' : null;
      if (reason && reason !== c.traceWait) trafficTrace.add({ reason, time: app.time, id: c.id, node: c.hf.to.id });
      c.traceWait = reason;
    }
    let ringWait = null;
    if (yielding) { c.backT = 0; if (retreat) want = -0.8; }
    else if (c.backT > 0) { c.backT -= dt; want = -1.2; }
    else if (c.lead && c.lead.blockBy === c && c.lead.blockT > 4 && !cannotBack(c)) {   // 停下來讓前車，車頭卻卡住它：退開
      c.backT = 2.2; c.blockT = 0; c.giveTo = c.lead; c.giveT = 6;
    } else if (c.blockT > (c.blockBy?.parked ? 2 : 4) && c.blockBy && (c.blockBy.parked || noseOut(c) || (c.blockBy.blockBy === c ? backsOff(c, c.blockBy) : waitRing(c)))) {
      c.backT = c.blockBy.parked ? 1.2 : 2.2; c.blockT = 0; if (!c.backAt) c.backAt = { x: c.x, z: c.z, n: 0 }; c.backAt.n++;
      if (!c.blockBy.parked) { c.giveTo = c.blockBy; c.giveT = 6; }
    } else if (!(c.giveT > 0) && (ringWait = leadRing(c))) {
      c.backT = 2.2; c.giveTo = ringWait; c.giveT = 6;
    } else if (c.giveT > 0) {
      // 退開後讓對方先走。以前兩台同時再往前，又在原處互卡。
      const o = c.giveTo, gx = o.x - c.x, gz = o.z - c.z;
      c.giveT -= dt;
      if (!o.active || gx * gx + gz * gz > 100 || gx * o.fx + gz * o.fz > o.len + c.len / 2) c.giveT = 0;
      else { want = Math.min(want, 0); c.waiting = true; }
    }
    c.v += clamp(want - c.v, -9 * gripFactor() * dt, c.acc * dt);
    const ox = c.x, oz = c.z, oh = c.h;
    const previous = Math.abs(c.v) > 1e-5 ? copyBody(prevBody, carBody(c)) : null;
    if (c.v > 0) {
      const limit = c.v * dt / (c.phase === 2 ? 0.62 : c.kind === 'scooter' ? 1.6 : 3.5);
      if (c.phase === 1) c.h += pathTurn(c, ax - c.x, az - c.z, c.v * dt, c.turnDistance);
      else {
        // 出彎、切換車道或繞過路邊車時，依行駛距離逐步對正，避免一格打完整個角度。
        const dx = ax - c.x, dz = az - c.z;
        const error = angDiff(Math.atan2(dx, dz), c.h);
        const response = c.phase === 2 ? 1 : Math.min(1, c.v * dt / Math.max(0.1, Math.sqrt(dx * dx + dz * dz) * 0.32));
        const laneGain = c.phase === 0 && c.lcT > 2.25 ? (2.5 - c.lcT) / 0.25 : 1;
        c.h += clamp(error * response * laneGain, -limit, limit);
      }
    }
    const nextFx = c.v ? Math.sin(c.h) : fx, nextFz = c.v ? Math.cos(c.h) : fz;
    c.x += nextFx * c.v * dt;
    c.z += nextFz * c.v * dt;
    let blk = null, reusedWarp = false;
    if (previous) {
      const margin = busPass === null ? 0.05 : 0.015;
      if (gapAt(c, c.x, c.z, c.h, previous, margin) < margin) {
        const who = blocker, wp = blockPed;
        if (trafficTrace.enabled && who && c.traceBlock !== who) {
          const other = carBody(who);
          trafficTrace.add({ reason: '阻止車輛接觸', time: app.time, id: c.id, kind: c.kind,
            from: [ox, oz, oh], proposed: [c.x, c.z, c.h], speed: c.v, phase: c.phase,
            other: { id: who.id, kind: who.kind, pose: [who.x, who.z, who.h], speed: who.v, phase: who.phase },
            previousGap: gap(previous, other), proposedGap: gap(carBody(c), other),
            candidates: carsNear(c.x, c.z, 11).length });
          c.traceBlock = who;
        }
        const reversing = c.v < 0;
        c.x = ox; c.z = oz; c.h = oh; c.v = 0; blk = who || true;
        if (reversing && c.backT > 0) { c.backT = c.giveT = 0; c.noBackAt = app.time; }   // 後面沒空間，改由對方退
        if (busPass !== null && !who && !wp) {
          const off = c.lat, shift = clamp(busPass - off, -0.65 * dt, 0.65 * dt);
          const x = ox + shift * -cdTz, z = oz + shift * cdTx;
          if (Math.abs(shift) > 1e-5 && gapAt(c, x, z, oh, previous, margin) === Infinity) {
            c.x = x; c.z = z; blk = null; reusedWarp = true;
          }
        }
        if (wp && !c.crash) { c.crash = true; c.okT = 0; STATS.crashes++; }
      } else reusedWarp = true;
    }
    if (blk && blk !== true && !(c.backT > 0)) { c.blockT = (c.blockT || 0) + dt; c.blockBy = blk; STATS.blocks++; } else if (c.v > 0.5) { c.blockT = 0; c.blockBy = null; if (c.crash && (c.okT = (c.okT || 0) + dt) > 1) c.crash = c.okT = 0; }
    // 併進同一條出口時排隊很正常，等久一點才算卡死（crash 只影響雙黃燈與統計）
    const jamT = c.phase === 1 && c.blockBy?.hf === c.hf ? 10 : 3;
    if (c.blockT > jamT && !c.crash && !c.blockBy.parked && Math.cos(c.h - c.blockBy.h) < 0.85) { c.crash = true; c.okT = 0; STATS.crashes++; }
    if (ud.reverse) ud.reverse.visible = c.v < -0.01; // 單車檢視與批次繪製共用倒車判斷
    // 碰撞回退與原地側移不滾輪。用道路變形後的世界距離，倒車時反轉。
    if (c.phase === 1 && c.v > 0) c.turnDistance = (c.turnDistance ?? 0) + c.v * dt;
    if (c.v && reusedWarp && wheelRadius[c.kind]) {
      const distance = Math.hypot(nextBody.x - c.wx, nextBody.z - c.wz);
      c.roll = ((c.roll ?? 0) + Math.sign(c.v) * distance / wheelRadius[c.kind]) % (2 * Math.PI);
      c.rollCos = Math.fround(Math.cos(c.roll));
      c.rollSin = Math.fround(Math.sin(c.roll));
    }
    if (arrived) {
      if (c.phase === 1) { c.pk = -1; track(c); targetExit(c); }
      else if (c.phase === 2) { c.phase = 3; c.v = 0; }   // 待轉先停住，綠燈後再按正常轉向進入新車道
      else if (!mustStop && !c.go && c.s < c.ts0 - 2.5) {
        // 先沿車道開到原停等點；出口堵住時仍須停在斜停止線前。
        if (!c.sigHold) { c.go = true; c.hold = false; const p = c.hf.P(c.ts0 + 3, c.off, tmpP); c.tx = p.x; c.tz = p.z; }
      } else if (!mustStop) {
        if (!c.hold || c.v >= 0.2 || (c.proceedT -= dt) <= 0) {
          c.hold = !proceed(c);
          c.proceedT = c.hold ? 0.1 : 0;
        }
      }
    } else { c.hold = false; c.proceedT = 0; }
    if (trafficTrace.enabled && (ox !== c.x || oz !== c.z)) {
      c.traceBlock = null;
      c.traceMove = { from: [ox, oz, oh], to: [c.x, c.z, c.h], speed: c.v, phase: c.phase };
    }
    moveIndex(c);
    if (oh !== c.h) { c.fx = nextFx; c.fz = nextFz; }
    if (ox !== c.x || oz !== c.z || oh !== c.h) {
      if (reusedWarp) syncMesh(c, nextBody.x, nextBody.z, lastGapWry, nextBody.fx, nextBody.fz);
      else syncMesh(c);
    }
  }
  unjamT += stepDt;
  if (farDt && unjamT > 0.5) { unjamT = 0; unjam(); }
  retryTime -= stepDt;
  if (farDt && pendingCars.length && retryTime <= 0) {
    const kind = pendingCars.shift();
    let replacement = spawnCar(kind, range);
    if (replacement) retryMisses = 0;
    else if (++retryMisses >= 5) replacement = spawnCar(kind, 45);
    STATS.retries++;
    if (replacement) {
      const distance = Math.hypot(replacement.x - bg.x, replacement.z - bg.z);
      replacement.active = replacement.mesh.visible = distance < range;
      if (replacement.active) act.push(replacement);
      retryTime = 0.1;
    } else { pendingCars.push(kind); STATS.failures++; retryTime = 0.5; }
  }
}

// 互擋時由編號大的退開；剛試過退不動的，改由對方退。
const cannotBack = (c) => app.time - (c.noBackAt ?? -99) < 5;
function backsOff(c, o) {
  if (cannotBack(c) !== cannotBack(o)) return cannotBack(o);
  const behind = (o.x - c.x) * (c.fx + o.fx) + (o.z - c.z) * (c.fz + o.fz);   // 同向時落後的退，才不會擋到前面的車
  return c.fx * o.fx + c.fz * o.fz > 0.3 && Math.abs(behind) > 0.5 ? behind > 0 : c.id > o.id;
}
// 路口裡被停在停止線、車頭略為凸出的車擋住：對方在等這台走完，不會自己動，由這台退開
const noseOut = (c) => c.phase === 1 && c.blockT > 4 && c.blockBy.phase === 0 && c.blockBy.waiting && !cannotBack(c);
// 幾台車繞成一圈互等：有的被擋住、有的停下來跟車。由被擋住的那台退開
const waitsFor = (c) => c.blockT > 0.5 && c.blockBy && c.blockBy !== true ? c.blockBy : c.lead;
function waitRing(c) {
  let o = c.blockBy;
  for (let k = 0; o && k < 8; k++) {
    if (o === c) return !cannotBack(c);
    if (o.parked || o.waiting || Math.abs(o.v) > 0.2) return false;
    o = waitsFor(o);
  }
  return false;
}
// 路口裡幾台車預留交會空間而繞成一圈互等，車身沒碰到，不會有 blockBy。由圈裡編號最大、退得動的退開，回傳在等它的那台
function leadRing(c) {
  if (c.phase !== 1 || !(c.still > 4) || cannotBack(c)) return null;
  for (let o = c.lead, k = 0; o && k < 8; k++, o = o.lead) {
    if (o === c || o.parked || o.phase !== 1 || Math.abs(o.v) > 0.2 || (o.id > c.id && !cannotBack(o))) return null;
    if (o.lead === c) return o;
  }
  return null;
}
// 沿著前車往前找隊伍的頭。隊頭在等燈、讓行或已經起步時，後面只是排隊；隊頭真的卡住時也只處理隊頭。
// 繞一圈回到自己，或前車是違停車，才算自己卡住。
function queueing(c) {
  let o = c.lead;
  // 前車繞一圈回到自己就是互等，圈裡有車正在反應或退讓也一樣，不能當成排隊
  for (let k = 0; o && k < 8; k++, o = o.lead) if (o === c) return false;
  o = c.lead;
  for (let k = 0; o && k < 24; k++) {
    if (o === c || o.parked) return false;
    if (!o.lead || o.waiting || o.phase === 3 || Math.abs(o.v) > 0.2) return true;
    o = o.lead;
  }
  return !!o;
}
const okExits = [], unjamBad = new Set(), unjamRing = [];
function unjam() {
  unjamBad.clear();
  const bad = unjamBad;
  const busB = app.school ? null : busBody();
  for (let ai = 0; ai < act.length; ai++) {
    const c = act[ai];
    if (c.parked || c.hillS != null) continue;
    // 停在路段上排隊的不算卡住；停在路口中間會擋住橫向，排隊也計時，但只算一半（前車在等行人或等左轉，過一下就會走）
    c.stuckT = c.v < 0.2 && !c.waiting && c.phase !== 3 && (c.phase === 1 || c.phase === 2 || !queueing(c)) ? (c.stuckT || 0) + (c.phase && queueing(c) ? 0.25 : 0.5) : 0;
    if ((c.stuckT > (c.phase === 1 || c.phase === 2 ? 6 : 14) || c.heldT > 50) && Math.hypot(c.x - bg.x, c.z - bg.z) > 30) bad.add(c);
    if (c.backAt && Math.hypot(c.x - c.backAt.x, c.z - c.backAt.z) > 8) c.backAt = null;
    if (c.backAt?.n >= 3) bad.add(c);
    if (c.blockT > 6 && c.blockBy && c.blockBy !== true && !c.blockBy.parked && (c.blockBy.blockBy === c || c.blockBy.lead === c)) bad.add(c.id > c.blockBy.id ? c : c.blockBy);   // 移走一台就解開
    if (c.blockT > 6 && c.blockBy && c.blockBy !== true) {
      unjamRing.length = 0; unjamRing.push(c); let o = c.blockBy;
      while (o && o !== true && !o.parked && o.blockT > 6 && !unjamRing.includes(o) && unjamRing.length < 8) { unjamRing.push(o); o = o.blockBy; }
      if (o === c && unjamRing.length > 2 && unjamRing.every((q) => q.id <= c.id)) bad.add(c);
    }
    let hit = null;
    const A = carBody(c), near = carsNear(c.x, c.z, 11);
    for (let i = 0; i < near.length; i++) {
      const o = near[i];
      if (o === c) continue;
      const dx = o.x - c.x, dz = o.z - c.z, mr = (c.len + o.len) * 0.55 + 1.4;
      if (dx * dx + dz * dz > mr * mr) continue;
      if (gap(A, carBody(o), -0.15) < -0.15) { hit = o; break; }
    }
    if (!hit && busB && Math.abs(bg.x - c.x) < 16 && Math.abs(bg.z - c.z) < 16 && gap(A, busB, -0.15) < -0.15) hit = true;
    if (hit) {
      if (trafficTrace.enabled && hit !== c.ovBy) {
        const describe = o => ({ id: o.id, kind: o.kind, pose: [o.x, o.z, o.h], speed: o.v, phase: o.phase, move: o.traceMove });
        trafficTrace.add({ reason: '車身重疊', time: app.time, car: describe(c),
          other: hit === true ? { kind: '玩家公車', pose: [bus.x, bus.z, bus.h] } : describe(hit),
          gap: gap(A, hit === true ? busB : carBody(hit)), candidates: carsNear(c.x, c.z, 11).length });
      }
      c.ovT = (c.ovBy === hit ? c.ovT || 0 : 0) + 0.5; c.ovBy = hit;
      if (c.ovT >= 1) { bad.add(c); if (hit !== true && !hit.parked) bad.add(hit); }
    } else { c.ovT = 0; c.ovBy = null; }
  }
  for (const c of bad) {
    const k = cars.indexOf(c);
    if (k < 0) continue;
    pendingCars.push(c.kind); STATS.removed++;
    releaseSlot(c);
    carGrid16.remove(c, c._k16);
    carGrid32.remove(c, c._k32);
    delCarById(c.id);
    if (c.mesh.parent) c.mesh.parent.remove(c.mesh);
    cars.splice(k, 1);
    const active = act.indexOf(c);
    if (active >= 0) act.splice(active, 1);
  }
  unjamBad.clear();
  unjamRing.length = 0;
}

// ── Sim Worker 序列化與雙緩衝快照套用（主執行緒零重算）──
export function serializeTrafficForWorker() {
  ensurePoleGrid();
  const out = new Array(cars.length);
  for (let i = 0; i < cars.length; i++) {
    const c = cars[i];
    out[i] = {
      id: c.id, kind: c.kind, w: c.w, len: c.len, acc: c.acc ?? 2, vmax: c.vmax ?? 10,
      parked: !!c.parked, active: !!c.active, x: c.x, z: c.z, h: c.h, v: c.v,
      phase: c.phase ?? 0, hfId: c.hf ? c.hf.id : -1, nextId: c.next ? c.next.id : -1,
      hinId: c.hin ? c.hin.id : -1, nodeId: c.node ? c.node.id : -1, lwHId: c.lwH ? c.lwH.id : -1,
      lwHold: !!c.lwHold, leftGap: c.leftGap ?? 0, turn: c.turn ?? null, twoStage: !!c.twoStage,
      s: c.s ?? 0, lat: c.lat ?? 0, off: c.off ?? 0, lane: c.lane ?? 0, wantLane: c.wantLane ?? 0,
      tx: c.tx ?? 0, tz: c.tz ?? 0, ts: c.ts ?? 0, ts0: c.ts0 ?? 0, changeAt: c.changeAt ?? 40,
      path: c.path ?? null, pi: c.pi ?? 0, go: !!c.go, pref: c.pref ?? 'edge', inner: c.inner ?? 0, turnDistance: c.turnDistance ?? 0,
      roll: c.roll ?? 0, wx: c.wx ?? c.mesh.position.x, wz: c.wz ?? c.mesh.position.z, wry: c.wry ?? c.mesh.rotation.y,
      elevation: c.elevation ?? 0, pitch: c.pitch ?? 0, bank: c.bank ?? 0,
      hillS: c.hillS, mergeOffset: c.mergeOffset,
    };
  }
  return out;
}

let extrapSteps = 0;
// 60 Hz 視覺保底外推：Worker 快照偶發未趕上 11.1 ms 短格時，依上幀速度暫推可見車輛視覺位置（限 2 格），下幀真快照抵達即無縫對齊
export function extrapolateTraffic(dt) {
  if (app.school || extrapSteps >= 2 || !(dt > 0) || !act.length) return;
  extrapSteps++;
  const TAU = Math.PI * 2;
  for (let i = 0; i < act.length; i++) {
    const c = act[i];
    if (!c.active || c.parked || c.v <= 0.05) continue;
    const dist = c.v * dt;
    c.wx += c.wsn * dist;
    c.wz += c.wcs * dist;
    if (c.sp) c.elevation += dist * c.sp;
    const wr = wheelRadius[c.kind];
    if (wr) {
      c.roll = ((c.roll ?? 0) + dist / wr) % TAU;
      c.rollCos = Math.fround(Math.cos(c.roll));
      c.rollSin = Math.fround(Math.sin(c.roll));
    }
    c._extrap = true;
    c.mesh.position.x = c.wx; c.mesh.position.y = c.elevation; c.mesh.position.z = c.wz;
  }
}

export function applyTrafficSnapshot(buf) {
  extrapSteps = 0;
  const v = viewSnapshot(buf), hdr = v.hdr, ca = v.cars, cm = v.carMeta;
  const nCars = hdr[0] | 0, isFull = hdr[12] > 0.5;
  flashOn = hdr[2] > 0.5;
  flasher.color.setHex(flashOn ? 0xff6800 : 0x592100);
  STATS.blocks = hdr[3] | 0; STATS.crashes = hdr[4] | 0; STATS.removed = hdr[5] | 0;
  STATS.retries = hdr[6] | 0; STATS.failures = hdr[7] | 0; workerPending = hdr[8] | 0;
  STATS.windowHolds = hdr[9] | 0; STATS.deadHolds = hdr[10] | 0;
  const stamp = ++snapStamp;
  act.length = 0;
  let seenExisting = 0;
  const prevLen = cars.length;
  for (let i = 0; i < nCars; i++) {
    const o = i * CAR_FLOATS, m = i * CAR_META_STRIDE;
    const id = ca[o] | 0, flags = cm[m];
    const active = (flags & 1) !== 0;
    let c = getCarById(id);
    // 休眠且已存在之車輛僅比對狀態，略過讀取 11 個浮點與 7 個中繼欄位
    if (!active && c) {
      c._snap = stamp; seenExisting++;
      if (c.active) { c.active = false; c.mesh.visible = false; }
      continue;
    }
    if (!active && !c && (flags & 8192)) continue;
    const isParked = (flags & 2) !== 0;
    const nx = ca[o + 1], nz = ca[o + 2], nh = ca[o + 3], nv = ca[o + 4];
    const nwx = ca[o + 5], nwz = ca[o + 6], nwry = ca[o + 7];
    const nel = ca[o + 8], npitch = ca[o + 9], nbank = ca[o + 10], nroll = ca[o + 11];
    if (!c) {
      const rawKind = ID_TO_KIND[(flags >> 10) & 7];
      const kind = KINDS[rawKind] ? rawKind : 'car', K = KINDS[kind];
      const wcs = Math.cos(nwry), wsn = Math.sin(nwry);
      const hasTilt = !!(npitch || nbank);
      c = new Car({
        id, kind, w: K.w, len: K.len, parked: isParked, active,
        x: nx, z: nz, h: nh, v: nv, fx: Math.sin(nh), fz: Math.cos(nh),
        wx: nwx, wz: nwz, wry: nwry, wcs, wsn, elevation: nel, pitch: npitch, bank: nbank,
        cp: hasTilt ? Math.cos(npitch) : 1, sp: hasTilt ? Math.sin(npitch) : 0,
        cb: hasTilt ? Math.cos(nbank) : 1, sb: hasTilt ? Math.sin(nbank) : 0,
        roll: nroll, rollCos: Math.fround(Math.cos(nroll)), rollSin: Math.fround(Math.sin(nroll)),
        ...makeInstProxy(kind),
      });
      c.mesh.position.set(nwx, nel, nwz);
      c.mesh.rotation.y = nwry;
      c.mesh.visible = active;
      cars.push(c); setCarById(id, c);
      c._k16 = carGrid16.add(c); c._k32 = carGrid32.add(c);
    } else {
      seenExisting++;
    }
    c._snap = stamp;
    if (c.active !== active) { c.active = active; c.mesh.visible = active; }
    if (!active) continue;
    act.push(c);
    if (isParked) continue;
    const hChanged = nh !== c.h, wryChanged = nwry !== c.wry;
    const moved = nx !== c.x || nz !== c.z || hChanged;
    const wasExtrap = !!c._extrap;
    c._extrap = false;
    c.x = nx; c.z = nz; c.h = nh; c.v = nv;
    c.wx = nwx; c.wz = nwz; c.wry = nwry;
    c.elevation = nel; c.pitch = npitch; c.bank = nbank;
    if (nroll !== c.roll || wasExtrap) { c.roll = nroll; c.rollCos = Math.fround(Math.cos(nroll)); c.rollSin = Math.fround(Math.sin(nroll)); }
    if (moved || wasExtrap) {
      if (moved) {
        if (hChanged) { c.fx = Math.sin(nh); c.fz = Math.cos(nh); }
        if (wryChanged) { c.wcs = Math.cos(nwry); c.wsn = Math.sin(nwry); }
        if (npitch || nbank) { c.cp = Math.cos(npitch); c.sp = Math.sin(npitch); c.cb = Math.cos(nbank); c.sb = Math.sin(nbank); }
        else { c.cp = c.cb = 1; c.sp = c.sb = 0; }
        moveIndex(c);
      }
      c.mesh.position.x = nwx; c.mesh.position.y = nel; c.mesh.position.z = nwz;
      if (wryChanged) c.mesh.rotation.y = nwry;
    }
    if (c._flags !== flags) {
      c._flags = flags;
      const ud = c.mesh.userData;
      if (ud.brake) ud.brake.visible = (flags & 4) !== 0;
      if (ud.L) ud.L.visible = (flags & 8) !== 0;
      if (ud.R) ud.R.visible = (flags & 16) !== 0;
      if (ud.reverse) ud.reverse.visible = (flags & 32) !== 0;
      c.lwHold = (flags & 64) !== 0;
      c.crash = (flags & 128) !== 0;
      c.phase = (flags >> 8) & 3;
    }
    const hfId = cm[m + 1], hinId = cm[m + 2], nodeId = cm[m + 3], lwHId = cm[m + 4];
    if (c._hfId !== hfId) { c._hfId = hfId; c.hf = hfId >= 0 ? (halfById[hfId] ?? null) : null; }
    if (c._hinId !== hinId) { c._hinId = hinId; c.hin = hinId >= 0 ? (halfById[hinId] ?? null) : null; }
    if (c._nodeId !== nodeId) { c._nodeId = nodeId; c.node = nodeId >= 0 ? (nodeById[nodeId] ?? null) : null; }
    if (c._lwHId !== lwHId) { c._lwHId = lwHId; c.lwH = lwHId >= 0 ? (halfById[lwHId] ?? null) : null; }
    c.lane = cm[m + 5]; c.s = cm[m + 6] * 0.1; c.lat = cm[m + 7] * 0.01;
  }
  if (isFull && seenExisting < prevLen) {
    for (let i = cars.length - 1; i >= 0; i--) {
      const c = cars[i];
      if (c._snap === stamp) continue;
      carGrid16.remove(c, c._k16); carGrid32.remove(c, c._k32);
      delCarById(c.id);
      if (c.mesh.parent) c.mesh.parent.remove(c.mesh);
      cars.splice(i, 1);
    }
  }
}