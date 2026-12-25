// 雨天的畫面：空中的雨絲（一次繪製，位置全在頂點著色器算）與駕駛座擋風玻璃上的水珠（被雨刷掃過的地方依時間重新累積）。
import * as THREE from '../lib/three.module.min.js';
import { scene } from './world.js';
import { bus, app } from './state.js';
import { env, envShader, envClock, rainClock } from './environment.js';

const COUNT = [1500, 2700, 4200];   // 依畫質（低、中、高）的雨絲數：三分之一在近處（15 m 內），其餘在遠處（約 11～45 m，再遠只剩雨霧，見 environment.js 的 fog）
const uTime = rainClock, uVel = { value: new THREE.Vector3() };

function makeStreaks() {
  const geo = new THREE.InstancedBufferGeometry(), n = COUNT[2], seeds = new Float32Array(n * 4);
  geo.setAttribute('position', new THREE.Float32BufferAttribute([-1, 0, 0, 1, 0, 0, 1, 1, 0, -1, 1, 0], 3));
  geo.setIndex([0, 1, 2, 0, 2, 3]);
  // 黃金比例數列：均勻散布，又不消耗車流用的亂數
  for (let i = 0; i < n; i++) {
    const far = i % 3 > 0, k = far ? i - Math.floor(i / 3) : i / 3;
    seeds.set([k * 0.8191725134 % 1, k * 0.6710436067 % 1, k * 0.5497004779 % 1, far ? 1 : 0], 4 * i);
  }
  geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 4));
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
    uniforms: { ...envShader.uniforms, uTime, uVel },
    vertexShader: `${envShader.head}
      attribute vec4 aSeed; uniform float uTime; uniform vec3 uVel; varying vec4 vRain;
      void main() {
        bool far = aSeed.w > 0.5;
        // 遠處的方塊放在鏡頭前方偏上，少浪費在背後與地面以下
        vec3 BOX = far ? vec3(76.0, 24.0, 76.0) : vec3(30.0, 16.0, 30.0), mid = cameraPosition;
        if (far) mid += vec3(-30.0 * viewMatrix[0][2], 8.0, -30.0 * viewMatrix[2][2]);
        vec3 fall = vec3(0.6, -9.0 - 2.0 * aSeed.x, 0.3);
        // 以鏡頭為中心的循環方塊：雨絲固定在世界座標，車子開過去才有迎面而來的感覺
        vec3 p = mod(aSeed.xyz * BOX + fall * uTime - mid, BOX) - BOX * 0.5 + mid;
        vec4 vp = viewMatrix * vec4(p, 1.0);
        if (vp.z > -0.8 || (far && vp.z < -46.0)) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
        vec2 d = p.xz - uEnvBeam.xy;
        float ahead = dot(d, uEnvBeam.zw), lat = abs(dot(d, vec2(uEnvBeam.w, -uEnvBeam.z))), h = p.y - uEnvBeam2.y;
        float near = distance(p, cameraPosition);
        // 車廂裡不下雨
        if (ahead < 0.35 && ahead > -uEnvBeam2.w - 0.2 && lat < 1.45 && h < 3.7 || near < 1.2 || far && (near < 11.0 || near > 45.0)) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
        vec3 along = (fall - uVel) * (far ? 0.055 : 0.034), view = normalize(p - cameraPosition);
        vec3 wide = normalize(cross(along, view)) * (0.0035 + (far ? 0.0006 : 0.0007) * near);
        vec3 light = uEnvSky * 1.15 + 0.05 + envLight(p) * 0.55;
        vRain = vec4(light, far ? 0.26 * smoothstep(11.0, 16.0, near) * (1.0 - smoothstep(18.0, 45.0, near)) : 0.34 * (1.0 - smoothstep(9.0, 15.0, near)));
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
    uniforms: { ...envShader.uniforms, uWipe },
    vertexShader: 'varying vec2 vP; void main() { vP = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `uniform vec3 uEnvSky; uniform vec4 uWipe; varying vec2 vP;
      vec3 hash(vec2 p) { vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973)); q += dot(q, q.yxz + 33.33); return fract((q.xxy + q.yzz) * q.zyx); }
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
        float total = uWipe.w + uWipe.y * ${PERIOD.toFixed(1)} + uWipe.z;
        float age = ageAt(vP, total);
        vec4 c = vec4(uEnvSky * 0.9 + 0.015, 0.3 * smoothstep(1.0, 26.0, age));   // 水膜：越久越霧
        vec4 a = drops(vP, 0.034, 9.0, vec2(3.0, 7.0), total), b = drops(vP, 0.017, 6.0, vec2(51.0, 13.0), total);
        c = mix(c, vec4(b.rgb, max(b.a, c.a)), step(0.001, b.a));
        c = mix(c, vec4(a.rgb, max(a.a, c.a)), step(0.001, a.a));
        gl_FragColor = c;
        #include <colorspace_fragment>
      }`,
  });
  mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'rainGlass'; mesh.userData.perfCat = '雨';
  mesh.position.z = rig.zf + 0.026; mesh.renderOrder = 4; mesh.visible = false;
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
// 每個鏡頭畫之前：只有主畫面有雨絲，只有駕駛座看得到玻璃水珠
export function showRain(rig, main) {
  streaks.visible = main && env.rain;
  if (streaks.visible) streaks.geometry.instanceCount = COUNT[app.quality];
  for (const [r, mesh] of glasses) mesh.visible = main && env.rain && r === rig && app.camMode === 0;
}