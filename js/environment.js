// 環境條件（時段 × 天氣）：光照、霧、天空、路燈與車燈的照明。白天晴天維持原本的畫面。
// 不用 Three.js 的點光源：路燈先畫成一張俯視光照圖，公車車燈用車頭座標算光束，所有材質在同一段著色器裡加上去，燈再多也不增加繪製次數。
import * as THREE from '../lib/three.module.min.js';

export const TIMES = [['day', '白天'], ['dusk', '傍晚'], ['night', '晚上']];
export const WEATHERS = [['clear', '晴天'], ['rain', '雨天']];
export const DEFAULT_ENV = { time: 'day', weather: 'clear' };
// 目前的環境。dark：依規定要開燈（白天晴天以外都要開大燈）；night：夜間；rain：雨天
export const env = { ...DEFAULT_ENV, dark: false, night: false, rain: false };
// 雨天輪胎抓地力是乾地的幾倍。公車乾地上限 6 m/s²，乘上後是 4.2，等於 FHWA 濕地緊急減速度 13.8 ft/s²；一般瀝青濕／乾摩擦係數約 0.5～0.6／0.8～0.9，比例相近
export const WET_GRIP = 0.7;
export const gripFactor = () => env.rain ? WET_GRIP : 1;

// amb：已烘焙日照的靜態場景要乘多少；hemi、sun：車輛與人物的燈光倍率；fog：霧的顏色與起訖距離（天空最下緣同色）
// top：天空上方的顏色；mix：天空換成漸層的比例；sky：有給時天空只乘上這個顏色，不疊漸層；sunColor：平行光顏色；wet：雨絲、玻璃水珠與濕路反光映出的天色，沒給就用霧色；lamp：路燈亮度；cabin：車廂燈；shade：建築與樹影的深度；glow：燈具光暈
const LOOK = {
  'day-clear': { amb: [1, 1, 1], hemi: 1, sun: 1, fog: [0xd4e2e6, 160, 520], top: 0x438fce, mix: 0, lamp: 0, cabin: 0, shade: 0.63, glow: 0 },
  'day-rain': { amb: [0.56, 0.6, 0.64], hemi: 0.78, sun: 0.22, fog: [0xa3adb3, 12, 230], top: 0x737e88, mix: 0.86, lamp: 0, cabin: 0.12, shade: 0.18, glow: 0.35 },
  // 傍晚與晚上的明暗取自 #33 的 astra 版（使用者 2026-12-25 選定）。amb、sky、fog 為 0xRRGGBB
  'dusk-clear': { amb: 0xd79b86, hemi: 0.76, sun: 0.31, sunColor: 0xffb481, fog: [0xbd8c89, 160, 520], sky: 0xffab89, lamp: 0.55, cabin: 0.12, shade: 0.3, glow: 0.7 },
  'dusk-rain': { amb: 0xd79b86, hemi: 0.76, sun: 0.31, sunColor: 0xffb481, fog: [0xbd8c89, 15, 250], sky: 0xffab89, cloud: true, wet: 0x7d777d, lamp: 0.65, cabin: 0.12, shade: 0.1, glow: 0.8 },
  'night-clear': { amb: 0x657da5, hemi: 0.51, sun: 0.07, fog: [0x273552, 160, 520], sky: 0x24345a, lamp: 1, cabin: 0.18, shade: 0.06, glow: 1 },
  'night-rain': { amb: 0x657da5, hemi: 0.51, sun: 0.07, fog: [0x273552, 15, 250], sky: 0x24345a, cloud: true, wet: 0x272d39, lamp: 1, cabin: 0.18, shade: 0.03, glow: 1 },
};
const CLOUD = new THREE.Color(0x8295ac);   // 傍晚與晚上下雨時，天色、霧與環境光往雲的灰色靠

// ───────── 著色器共用值 ─────────
// 用 Float32Array：Three.js 複製材質預設值時不會複製它，所有材質讀到的是同一份
const uEnv = new Float32Array(4);        // x 是否啟用、y 路面濕、z 路燈亮度、w 車廂燈
const uEnvAmb = new Float32Array([1, 1, 1]);
const uEnvSky = new Float32Array(3);     // 雨水映出的天色（雨絲、水珠、濕路面反光）
const uEnvBeam = new Float32Array(4);    // 車頭中央的 x、z 與朝向 x、z
const uEnvBeam2 = new Float32Array(4);   // x 燈（0 關、1 近光、2 遠光）、y 車頭地面高度、z 坡度、w 車長
const uLampBox = new Float32Array([0, 0, 1, 1]);
export const envGlow = { value: 0 };     // 燈具光暈（lamp-glow.js）
export const envVisor = { value: 0 };    // 號誌帽簷內側的反光，晚上為 1；帽簷裡白天也是陰影，所以不會是 0
export const skyUniforms = { envMul: { value: new THREE.Color(1, 1, 1) }, envTop: { value: new THREE.Color() }, envLow: { value: new THREE.Color() }, envMix: { value: 0 } };
export const envClock = { value: 0 };    // 其他車的雨刷：0～1 一個來回，負值為收起
export const rainClock = { value: 0 };    // 雨的時間（秒）：雨絲與水窪漣漪共用
const lampMap = new THREE.DataTexture(new Uint8Array(4), 1, 1, THREE.RGBAFormat);   // R 路燈亮度、G 燈頭高度、B 積水
lampMap.needsUpdate = true;
lampMap.clone = () => lampMap;           // 材質預設值複製時沿用同一張貼圖

const HEAD = `
uniform vec4 uEnv;
uniform vec3 uEnvAmb;
uniform vec4 uEnvBeam;
uniform vec4 uEnvBeam2;
uniform vec4 uLampBox;
uniform sampler2D uLampMap;
vec3 _envLampSample = vec3(0.0);
vec3 envLight(vec3 p) {
  // 路燈：R 是亮度、G 是燈頭高度（40 m 為 1），燈頭以上不受光；同時留存 B 給路面水窪複用免重複取樣
  vec3 light = vec3(0.0);
  if (uEnv.z > 0.0) {   // 白天雨天沒有路燈，不取樣
    _envLampSample = texture2D(uLampMap, (p.xz - uLampBox.xy) * uLampBox.zw).rgb;
    light = vec3(1.0, 0.86, 0.66) * _envLampSample.r * uEnv.z * (1.0 - smoothstep(-2.2, 0.4, p.y - _envLampSample.g * 40.0));
  }
  if (uEnvBeam2.x > 0.5) {
    vec2 d = p.xz - uEnvBeam.xy;
    if (abs(d.x) + abs(d.y) < 150.0) {
      float ahead = dot(d, uEnvBeam.zw);
      if (ahead > 0.0 && ahead < 105.0) {
        float lat = abs(d.x * uEnvBeam.w - d.y * uEnvBeam.z);
        float h = p.y - uEnvBeam2.y - uEnvBeam2.z * ahead;
        // 近光有明暗截止線，照地面約 40 m；遠光照到約 100 m，也照高處
        float low = (1.0 - smoothstep(1.0 + ahead * 0.2, 2.2 + ahead * 0.5, lat)) * smoothstep(0.1, 3.5, ahead)
          * (1.0 - smoothstep(12.0, 42.0, ahead)) * (1.0 - 0.86 * smoothstep(0.75, 1.5, h));
        light += vec3(1.0, 0.94, 0.8) * 1.05 * low;
        if (uEnvBeam2.x > 1.5) {
          float high = (1.0 - smoothstep(1.0 + ahead * 0.1, 2.4 + ahead * 0.26, lat)) * smoothstep(2.0, 12.0, ahead)
            * (1.0 - smoothstep(38.0, 102.0, ahead)) * (1.0 - smoothstep(4.0, 9.0, h));
          light += vec3(0.95, 0.97, 1.0) * 0.95 * high;
        }
      }
    }
  }
  // 車廂燈只照車身範圍內；先以粗框早退，避免全城像素做點積
  if (uEnv.w > 0.0) {
    vec2 dc = p.xz - uEnvBeam.xy;
    if (abs(dc.x) < 14.0 && abs(dc.y) < 14.0) {
      float ahead = dot(dc, uEnvBeam.zw);
      if (ahead < 0.0 && ahead > -uEnvBeam2.w) {
        float lat = abs(dc.x * uEnvBeam.w - dc.y * uEnvBeam.z);
        float h = p.y - uEnvBeam2.y - uEnvBeam2.z * ahead;
        if (lat < 1.21 && h > 0.35 && h < 3.3)
          light += vec3(1.0, 0.95, 0.86) * uEnv.w * mix(0.3, 1.0, smoothstep(1.6, 3.4, -ahead));
      }
    }
  }
  return light;
}
`;
// ENV_GLOW：自己會發光的材質，數字由 uniform uEnvGlowMin 指定（不同最低亮度共用同一著色程式）。ENV_FULL：最低亮度 1，不受環境影響，光照整段略過
const BODY = `
  #ifndef ENV_FULL
  vec3 _envL = vec3(0.0);
  if (uEnv.x > 0.5) {
    _envL = envLight(vEnvP);
    #ifdef ENV_UNLIT
      // 環境光越亮，燈光補得越少：白色標線照到燈也不會比白天亮
      vec3 envTotal = uEnvAmb + _envL * (1.0 - uEnvAmb);
      #ifdef ENV_GLOW
        envTotal = max(envTotal, vec3(uEnvGlowMin));
      #endif
      outgoingLight *= envTotal;
    #else
      // 車身與人物多是立面，受路燈照的量比路面少
      outgoingLight += diffuseColor.rgb * _envL * (1.0 - uEnvAmb) * 0.6;
    #endif
  }
  #endif
  #include <opaque_fragment>`;
const SHARED = { uEnv: { value: uEnv }, uEnvAmb: { value: uEnvAmb }, uEnvBeam: { value: uEnvBeam }, uEnvBeam2: { value: uEnvBeam2 }, uLampBox: { value: uLampBox }, uLampMap: { value: lampMap } };
// 自訂著色器（雨、車燈光斑）要用同一份光照時引用：head 提供 envLight(世界座標)
export const envShader = { uniforms: { ...SHARED, uEnvSky: { value: uEnvSky } }, head: 'uniform vec3 uEnvSky;' + HEAD };
for (const key of ['basic', 'lambert', 'phong']) {
  const lib = THREE.ShaderLib[key];
  Object.assign(lib.uniforms, SHARED);
  lib.vertexShader = lib.vertexShader
    .replace('#include <fog_pars_vertex>', () => '#include <fog_pars_vertex>\nvarying vec3 vEnvP;')
    .replace('#include <project_vertex>', () => `#include <project_vertex>
      {
        vec4 envW = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          envW = instanceMatrix * envW;
        #endif
        vEnvP = (modelMatrix * envW).xyz;
      }`);
  lib.fragmentShader = lib.fragmentShader
    .replace('#include <fog_pars_fragment>', () => '#include <fog_pars_fragment>\nvarying vec3 vEnvP;\n' + (key === 'basic' ? '#define ENV_UNLIT\n#ifdef ENV_GLOW\nuniform float uEnvGlowMin;\n#endif\n' : '') + HEAD)
    .replace('#include <opaque_fragment>', () => BODY)
    // 號誌與車燈的亮光穿透雨霧，不跟著景物一起變淡
    .replace('#include <fog_fragment>', () => `#ifdef ENV_FULL
      vec3 envLit = gl_FragColor.rgb;
      #endif
      #include <fog_fragment>
      #ifdef ENV_FULL
      if (uEnv.y > 0.5) gl_FragColor.rgb = mix(gl_FragColor.rgb, envLit, 0.75 * max(envLit.r, max(envLit.g, envLit.b)));
      #endif`);
}
// 會發光的 Basic 材質：level 是最暗時仍保留的亮度
export function glowing(material, level = 1) {
  if (level >= 1) {
    material.defines = { ...material.defines, ENV_FULL: 1 };
    return material;
  }
  material.defines = { ...material.defines, ENV_GLOW: 1 };
  const prevCompile = material.onBeforeCompile;
  const uMin = { value: level };
  material.onBeforeCompile = (shader, renderer) => {
    prevCompile?.call(material, shader, renderer);
    shader.uniforms.uEnvGlowMin = uMin;
  };
  const prevKey = material.customProgramCacheKey;
  material.customProgramCacheKey = () => (prevKey ? prevKey.call(material) : '') + '|envGlow';
  return material;
}

// ───────── 路燈光照圖 ─────────
// lamps：{ x, z 光斑中心（世界座標）, tx, tz 道路方向, y 燈頭高度, long, wide 光斑半長 }
// puddles：見 puddles.js。B 由中心往外遞減，0.5 是水窪邊緣
const POW16_N = 512, POW16_LUT = new Float32Array(POW16_N + 1);
for (let i = 0; i <= POW16_N; i++) POW16_LUT[i] = (1 - i / POW16_N) ** 1.6 * 0.62;
export function setLampMap(lamps, puddles = []) {
  const PX = 1, PAD = 30;
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (let n = 0; n < lamps.length; n++) {
    const l = lamps[n];
    if (l.x < x0) x0 = l.x; if (l.z < z0) z0 = l.z;
    if (l.x > x1) x1 = l.x; if (l.z > z1) z1 = l.z;
  }
  x0 = Math.floor(x0 - PAD); z0 = Math.floor(z0 - PAD);
  const w = Math.ceil((x1 + PAD - x0) / PX), h = Math.ceil((z1 + PAD - z0) / PX), total = w * h;
  const light = new Float32Array(total), high = new Float32Array(total), near = new Float32Array(total);
  const S16 = Math.sqrt(1.6);
  for (let n = 0; n < lamps.length; n++) {
    const l = lamps[n], lx = l.x, lz = l.z, tx = l.tx, tz = l.tz, invL = 1 / l.long, invW = 1 / l.wide, ly = l.y;
    const rx = Math.hypot(l.long * tx, l.wide * tz) * S16 + 1, rz = Math.hypot(l.long * tz, l.wide * tx) * S16 + 1;
    const j0 = Math.max(1, Math.floor(lz - rz - z0)), j1 = Math.min(h - 1, Math.ceil(lz + rz - z0));
    const i0 = Math.max(1, Math.floor(lx - rx - x0)), i1 = Math.min(w - 1, Math.ceil(lx + rx - x0));
    for (let j = j0; j < j1; j++) {
      const dz = z0 + j + 0.5 - lz, row = j * w;
      for (let i = i0; i < i1; i++) {
        const dx = x0 + i + 0.5 - lx;
        const a = (dx * tx + dz * tz) * invL, b = (dx * tz - dz * tx) * invW, d = a * a + b * b;
        if (d >= 1.6) continue;
        const k = row + i, f = 1 / (1 + d);
        if (f > near[k]) { near[k] = f; high[k] = ly; }
        if (d < 1) light[k] += POW16_LUT[(d * POW16_N + 0.5) | 0];
      }
    }
  }
  const data = new Uint8Array(total * 4);
  for (let k = 0, p = 0; k < total; k++, p += 4) {
    const lv = light[k];
    data[p] = lv >= 1 ? 255 : (lv * 255) | 0;
    const hv = high[k] * (255 / 40);
    data[p + 1] = hv >= 255 ? 255 : hv | 0;
  }
  for (let n = 0; n < puddles.length; n++) {
    const p = puddles[n], px = p.x, pz = p.z, tx = p.tx, tz = p.tz, invL = 1 / p.long, invW = 1 / p.wide;
    const rx = Math.hypot(p.long * tx, p.wide * tz) * 2 + 1, rz = Math.hypot(p.long * tz, p.wide * tx) * 2 + 1;
    const j0 = Math.max(1, Math.floor(pz - rz - z0)), j1 = Math.min(h - 1, Math.ceil(pz + rz - z0));
    const i0 = Math.max(1, Math.floor(px - rx - x0)), i1 = Math.min(w - 1, Math.ceil(px + rx - x0));
    for (let j = j0; j < j1; j++) {
      const dz = z0 + j + 0.5 - pz, row = j * w;
      for (let i = i0; i < i1; i++) {
        const dx = x0 + i + 0.5 - px;
        const a = (dx * tx + dz * tz) * invL, b = (dx * tz - dz * tx) * invW, d2 = a * a + b * b;
        if (d2 >= 4) continue;
        const v = (255 * (1 - 0.5 * Math.sqrt(d2))) | 0, k = ((row + i) << 2) + 2;
        if (v > data[k]) data[k] = v;
      }
    }
  }
  lampMap.dispose();
  lampMap.image = { data, width: w, height: h };
  lampMap.minFilter = lampMap.magFilter = THREE.LinearFilter;
  lampMap.unpackAlignment = 1;
  lampMap.needsUpdate = true;
  uLampBox.set([x0, z0, 1 / (w * PX), 1 / (h * PX)]);
}

// ───────── 切換 ─────────
let scene = null, hemi = null, sun = null, hemi0 = 0, sun0 = 0;
const sunColor0 = new THREE.Color(), ambColor = new THREE.Color();
const shaded = [], listeners = [];
export function bindEnvironment(s, h, d) { scene = s; hemi = h; sun = d; hemi0 = h.intensity; sun0 = d.intensity; sunColor0.copy(d.color); }
export const trackShade = (material) => shaded.push(material);   // 烘有建築影子的地面，陰天與夜間把影子調淡
export const onEnvironment = (fn) => { listeners.push(fn); fn(env); };
export function setEnvironment({ time = 'day', weather = 'clear' } = {}) {
  const key = LOOK[time + '-' + weather] ? time + '-' + weather : 'day-clear', L = LOOK[key];
  [env.time, env.weather] = key.split('-');
  env.night = env.time === 'night'; env.rain = env.weather === 'rain'; env.dark = key !== 'day-clear';
  uEnv.set([env.dark ? 1 : 0, env.rain ? 1 : 0, L.lamp, L.cabin]);
  if (typeof L.amb === 'number') {
    ambColor.setHex(L.amb);
    if (L.cloud) ambColor.lerp(CLOUD, 0.2);
    ambColor.toArray(uEnvAmb);
  } else uEnvAmb.set(L.amb);
  envGlow.value = L.glow;
  envVisor.value = env.night ? 1 : env.time === 'dusk' ? 0.5 : env.rain ? 0.3 : 0.18;
  const [color, near, far] = L.fog;
  scene.fog.color.setHex(color); if (L.cloud) scene.fog.color.lerp(CLOUD, 0.16); scene.fog.near = near; scene.fog.far = far;
  ambColor.copy(scene.fog.color);
  if (L.wet) ambColor.setHex(L.wet);
  ambColor.toArray(uEnvSky);
  // 原本天空的地平線是白天的霧色，換算後剛好等於新的霧色，遠景才接得起來
  const day = new THREE.Color(LOOK['day-clear'].fog[0]), low = scene.fog.color;
  const { envMul, envTop, envLow, envMix } = skyUniforms;
  if (L.sky) { envMul.value.setHex(L.sky); if (L.cloud) envMul.value.lerp(CLOUD, 0.16); }
  else { envMul.value.setRGB(low.r / day.r, low.g / day.g, low.b / day.b); envTop.value.setHex(L.top); }
  envLow.value.copy(low); envMix.value = L.mix ?? 0;
  hemi.intensity = hemi0 * L.hemi; sun.intensity = sun0 * L.sun;
  if (L.sunColor) sun.color.setHex(L.sunColor); else sun.color.copy(sunColor0);
  for (const m of shaded) m.aoMapIntensity = L.shade;
  envClock.value = env.rain ? 0 : -1;
  for (const fn of listeners) fn(env);
}
// 每格更新公車車頭位置（白天看不到光束）
export function setEnvBeam(bus, front, length) {
  if (!env.dark) return;
  const x = Math.sin(bus.h), z = Math.cos(bus.h), slope = Math.tan(bus.pitch);
  uEnvBeam[0] = bus.x + front * x; uEnvBeam[1] = bus.z + front * z; uEnvBeam[2] = x; uEnvBeam[3] = z;
  uEnvBeam2[0] = bus.headlights; uEnvBeam2[1] = bus.y + front * slope; uEnvBeam2[2] = slope; uEnvBeam2[3] = length;
}
export const roadUniforms = { uEnvSky };