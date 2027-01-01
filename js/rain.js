// 雨天的畫面：空中的雨絲（一次繪製，位置全在頂點著色器算）與駕駛座擋風玻璃上的水珠（被雨刷掃過的地方依時間重新累積）。
import * as THREE from '../lib/three.module.min.js';
import { scene } from './world.js';
import { bus, app } from './state.js';
import { DROP_HASH } from './wet-glass.js';
import { env, envShader, envClock, rainClock } from './environment.js';

const COUNT = [3200, 6000, 9000];   // 依畫質（低、中、高）的雨絲數：三分之一在近處（11 m 內），其餘在遠處（約 8～45 m，再遠只剩雨霧，見 environment.js 的 fog）
const MIRROR_COUNT = 2700;   // 後照鏡畫面小，雨絲數固定，每條略寬，約鏡面一個像素
const uTime = rainClock, uVel = { value: new THREE.Vector3() }, uWide = { value: 1 };

function makeStreaks() {
  const geo = new THREE.InstancedBufferGeometry(), n = COUNT[2], seeds = new Float32Array(n * 4);
  geo.setAttribute('position', new THREE.Float32BufferAttribute([-1, 0, 0, 1, 0, 0, 1, 1, 0, -1, 1, 0], 3));
  geo.setIndex([0, 1, 2, 0, 2, 3]);
  // 自己的亂數（不消耗車流用的）。不可用等差數列：雨滴速度不同，開久了會排成一條條線
  let state = 20261226;
  const random = () => { state = (state + 0x6d2b79f5) | 0; let t = Math.imul(state ^ state >>> 15, 1 | state); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  for (let i = 0; i < n; i++) {
    seeds.set([random(), random(), random(), i % 3 > 0 ? 1 : 0], 4 * i);
  }
  geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 4));
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
    uniforms: { ...envShader.uniforms, uTime, uVel, uWide },
    vertexShader: `${envShader.head}
      attribute vec4 aSeed; uniform float uTime, uWide; uniform vec3 uVel; varying vec4 vRain;
      void main() {
        bool far = aSeed.w > 0.5;
        // 遠處的方塊放在鏡頭前方偏上，少浪費在背後與地面以下
        vec3 BOX = far ? vec3(76.0, 24.0, 76.0) : (uWide > 1.0 ? vec3(15.0, 8.0, 15.0) : vec3(22.0, 14.0, 22.0)), mid = cameraPosition;   // 後照鏡視角窄，近處的雨集中在小一點的範圍
        if (far) mid += vec3(-30.0 * viewMatrix[0][2], 8.0, -30.0 * viewMatrix[2][2]);
        // 每滴的速度、斜度、長短與濃淡都略有不同。落速每秒 7～9 m，同真實大雨
        vec3 vary = fract(aSeed.yzx * vec3(17.3, 23.7, 31.1));
        vec3 fall = vec3(0.6, -7.0 - 2.0 * vary.x, 0.3) * vec3(0.5 + vary.y, 1.0, 0.5 + vary.y);
        // 以鏡頭為中心的循環方塊：雨絲固定在世界座標，車子開過去才有迎面而來的感覺
        // 每次從頂端重新落下就換一個水平位置，不會一直走同一條線
        float turn = floor(aSeed.y + (fall.y * uTime - mid.y) / BOX.y);
        vec3 start = vec3(fract(aSeed.x + turn * (0.37 + 0.21 * vary.z)), aSeed.y, fract(aSeed.z + turn * (0.61 + 0.17 * vary.x)));
        vec3 p = mod(start * BOX + fall * uTime - mid, BOX) - BOX * 0.5 + mid;
        vec4 vp = viewMatrix * vec4(p, 1.0);
        if (vp.z > -0.8 || (far && vp.z < -46.0)) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
        vec3 dp = p - cameraPosition;
        float near2 = dot(dp, dp);
        if (near2 < 1.44 || (far && (near2 < 64.0 || near2 > 2025.0))) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
        vec2 d = p.xz - uEnvBeam.xy;
        float ahead = dot(d, uEnvBeam.zw), lat = abs(d.x * uEnvBeam.w - d.y * uEnvBeam.z), h = p.y - uEnvBeam2.y;
        // 車廂裡不下雨
        if (ahead < 0.35 && ahead > -uEnvBeam2.w - 0.2 && lat < 1.45 && h < 3.7) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
        float near = sqrt(near2);
        vec3 along = (fall - uVel) * (far ? 0.055 : 0.034) * (0.65 + 0.7 * vary.z), view = dp / near;
        // 主畫面的雨絲約一個像素寬：大雨是雨滴變多，不是變粗
        vec3 wide = normalize(cross(along, view)) * ((uWide > 1.0 ? 0.0028 : 0.0006) + (far ? 0.0006 : 0.0007) * near) * uWide;
        vec3 light = uEnvSky * 1.15 + 0.05 + envLight(p) * 0.55;
        vRain = vec4(light, far ? 0.3 * smoothstep(8.0, 12.0, near) * (1.0 - smoothstep(18.0, 45.0, near)) : 0.34 * (1.0 - smoothstep(7.0, 11.0, near)));
        vRain.a *= (0.5 + 0.5 * min(uWide, 1.6)) * (0.6 + 0.8 * vary.y);
        gl_Position = projectionMatrix * viewMatrix * vec4(p + wide * position.x - along * position.y, 1.0);
      }`,
    fragmentShader: `varying vec4 vRain;
      void main() { gl_FragColor = vRain;
        #include <colorspace_fragment>
      }`,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'rain'; mesh.userData.perfCat = '雨';
  mesh.frustumCulled = false; mesh.renderOrder = 5; mesh.visible = false;
  scene.add(mesh);
  return mesh;
}
const streaks = makeStreaks();

// ───────── 擋風玻璃水珠 ─────────
// uWipe：x 雨刷進度（0～1 一個來回）、y 這次開啟後走了幾趟、z 停下後過了幾秒、w 開啟前已累積幾秒
const uWipe = { value: new THREE.Vector4(0, 0, 0, 0) }, PERIOD = 1.3, MAX_AGE = 60;
const glasses = new Map();
function glassFor(rig) {
  let mesh = glasses.get(rig);
  if (mesh) return mesh;
  const top = rig.glassTop, low = 1.493;
  const geo = new THREE.PlaneGeometry(2.46, top - low);
  geo.translate(0, (top + low) / 2, 0);
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
    defines: rig.wipers[0]?.parallel ? { PARALLEL: 1 } : {},
    uniforms: { ...envShader.uniforms, uWipe, uOpen: { value: new THREE.Vector4() } },
    vertexShader: 'varying vec2 vP; void main() { vP = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `uniform vec3 uEnvSky; uniform vec4 uWipe, uOpen; varying vec2 vP;
      ${DROP_HASH}
      // 雨刷掃到這一點時的進度（0 停放、1 最外側）；掃不到為 -1。尺寸同 bus-detail.js 的雨刷
      float swept(vec2 p) {
        float u = abs(p.x);
        #ifdef PARALLEL
          float c = (0.827 - u) / 0.778;
          if (abs(c) > 1.0) return -1.0;
          float a = acos(c), y = p.y - 1.431 - 0.778 * sin(a), s = (a - 0.839) / 1.12;
          return y > -0.39 && y < 0.67 && s >= 0.0 && s <= 1.0 ? s : -1.0;
        #else
          vec2 d = vec2(1.03 - u, p.y - 1.425);
          float r = length(d);
          if (r < 0.25 || r > 1.0) return -1.0;
          float s = (atan(d.y, d.x) - asin(0.19 / r)) / 1.48;
          return s >= 0.0 && s <= 1.0 ? s : -1.0;
        #endif
      }
      float ageAt(vec2 p, float total) {
        if (uWipe.y <= 0.0) return total;
        float s = swept(p);
        if (s < 0.0) return total;
        float t = acos(1.0 - 2.0 * s) / 6.2831853;
        // 去程在 t、回程在 1 - t 經過這一點，取最近的一次
        float since = min(fract(uWipe.x - t + 1.0), fract(uWipe.x + t));
        return since > uWipe.y ? total : since * ${PERIOD.toFixed(1)} + uWipe.z;
      }
      vec4 drops(vec2 p, float size, float wait, vec2 seed, float total) {
        vec2 sc = p / size, id = floor(sc), at = fract(sc) - 0.5;
        vec3 h = hash(id + seed);
        vec2 off = at - (h.xy - 0.5) * 0.4;
        float rMax = 0.1 + 0.24 * h.z;
        if (dot(off, off) >= rMax * rMax) return vec4(0.0);
        float age = ageAt((id + 0.5) * size, total) - h.x * wait;
        if (age < 0.0) return vec4(0.0);
        float r = rMax * smoothstep(-0.4, 1.4, age);
        vec2 n = off / r;
        float d = dot(n, n);
        if (d > 1.0) return vec4(0.0);
        // 水珠裡的影像上下顛倒：下半亮、上半暗
        vec3 color = uEnvSky * (0.75 - 0.6 * n.y) + 0.03;
        return vec4(color, (0.28 + 0.4 * d) * (1.0 - smoothstep(0.75, 1.0, d)));
      }
      void main() {
        // 只畫在玻璃露出來的範圍（半寬、中心高、半高、圓角），窗框與車角上不能有水珠
        vec2 edge = abs(vec2(vP.x, vP.y - uOpen.y)) - uOpen.xz + uOpen.w;
        if (uOpen.w > 0.0 ? (length(max(edge, 0.0)) + min(max(edge.x, edge.y), 0.0) > uOpen.w) : (edge.x > 0.0 || edge.y > 0.0)) discard;
        float total = uWipe.w + uWipe.y * ${PERIOD.toFixed(1)} + uWipe.z;
        float age = uWipe.y > 0.0 ? ageAt(vP, total) : total;
        vec4 c = vec4(uEnvSky * 0.9 + 0.015, 0.3 * smoothstep(1.0, 26.0, age));   // 水膜：越久越霧
        float close = 1.0 - smoothstep(0.004, 0.012, max(fwidth(vP.x), fwidth(vP.y)));   // 車外看，水珠比像素小就只剩水膜
        if (close > 0.0) {
          vec4 a = drops(vP, 0.034, 9.0, vec2(3.0, 7.0), total), b = drops(vP, 0.017, 6.0, vec2(51.0, 13.0), total);
          if (b.a > 0.001) c = mix(c, vec4(b.rgb, max(b.a, c.a)), close);
          if (a.a > 0.001) c = mix(c, vec4(a.rgb, max(a.a, c.a)), close);
        }
        gl_FragColor = c;
        #include <colorspace_fragment>
      }`,
  });
  mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'rainGlass'; mesh.userData.perfCat = '雨';
  mesh.position.z = rig.zf + 0.022; mesh.renderOrder = 4; mesh.visible = false;
  rig.ext.add(mesh);
  mesh.updateMatrixWorld(true);
  glasses.set(rig, mesh);
  return mesh;
}
// 進關前先建好，才能跟其他材質一起預先編譯
export function setupRain(rig) {
  glassFor(rig);
  uWipe.value.set(0, 0, 0, 6);   // 開場玻璃上已經有一些水珠
  uTime.value = 0;
}

// 每格一次：雨絲時間、玻璃累積時間、其他車的雨刷
export function updateRain(dt) {
  if (!env.rain) return;
  uTime.value = (uTime.value + dt) % 600;
  envClock.value = (envClock.value + dt / PERIOD) % 1;
  uVel.value.set(Math.sin(bus.h) * bus.v, 0, Math.cos(bus.h) * bus.v);
  const w = uWipe.value;
  if (bus.wiper || bus.wiperT > 0) {
    if (w.z > 0) { w.w = Math.min(MAX_AGE, w.y > 0 ? w.z + PERIOD / 2 : w.w + w.z); w.y = w.z = 0; }
    w.x = bus.wiperT;
    w.y = Math.min(1e4, w.y + dt / PERIOD);
  } else { w.x = 0; w.z = Math.min(MAX_AGE, w.z + dt); }
}
// 每個鏡頭畫之前：主畫面與後照鏡都有雨絲，擋風玻璃水珠只在主畫面畫（後照鏡看不到車頭）
export function showRain(rig, main) {
  streaks.visible = env.rain;
  if (env.rain) { streaks.geometry.instanceCount = main ? COUNT[app.quality] : MIRROR_COUNT; uWide.value = main ? 1 : 1.3; }
  for (const [r, mesh] of glasses) {
    if (!(mesh.visible = main && env.rain && r === rig)) continue;
    // 車外看以黑框內緣為準；駕駛座視角不畫黑框，玻璃到兩側膠條為止
    const o = r.frontOpening, top = r.glassTop, outside = !r.driverView;
    if (outside) mesh.material.uniforms.uOpen.value.set(o.w / 2, o.y, o.h / 2, o.r);
    else mesh.material.uniforms.uOpen.value.set(1.213, (top + 1.493) / 2, (top - 1.493) / 2, 0);
  }
}