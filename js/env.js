// 環境條件系統：白天／傍晚／晚上 × 晴天／雨天（天空、霧、光照、靜態染色、路燈與碰撞、公車頭燈聚光、3D 雨絲與前擋雨滴）
import * as THREE from '../lib/three.module.min.js';
import { $, DEPOT, warp, unwarp, warpH } from './config.js';
import { EDGES, NODES, curbLat, hillRoad } from './roadnet.js';
import { hillY, LOOP } from './hill.js';
import { app, isRain } from './state.js';
import { setSkyEnv, setRoadEnv } from './scenery.js';
import { setGlowEnv } from './lamp-glow.js';

export const ENV_PRESETS = {
  'day:clear': {
    hemiSky: 0xe5f1ff, hemiGround: 0x827b77, hemiInt: 1.55,
    sunColor: 0xffefd9, sunInt: 1.9, sunPos: [120, 200, 60],
    fogColor: 0xd4e2e6, fogNear: 160, fogFar: 520,
    staticTint: [1.0, 1.0, 1.0],
    skyTint: [1.0, 1.0, 1.0], horizonTint: [1.0, 1.0, 1.0], night: 0.0, stars: 0.0,
    beamBoost: 1.0, wetness: 0.0, glowScale: 1.0, streetLamp: false,
    spotLow: 0.0, spotHigh: 0.0, winGlow: 0.0,
  },
  'day:rain': {
    hemiSky: 0xb6c6d6, hemiGround: 0x62666c, hemiInt: 1.15,
    sunColor: 0xcbd6e2, sunInt: 0.72, sunPos: [90, 190, 70],
    fogColor: 0x9aa9b6, fogNear: 85, fogFar: 360,
    staticTint: [0.80, 0.83, 0.88],
    skyTint: [0.68, 0.72, 0.78], horizonTint: [0.76, 0.80, 0.85], night: 0.0, stars: 0.0,
    beamBoost: 2.3, wetness: 1.0, glowScale: 1.32, streetLamp: false,
    spotLow: 1.8, spotHigh: 3.2, winGlow: 0.12,
  },
  'dusk:clear': {
    hemiSky: 0xd48c74, hemiGround: 0x4b3f52, hemiInt: 0.92,
    sunColor: 0xff9352, sunInt: 1.15, sunPos: [-220, 52, 110],
    fogColor: 0xb67b67, fogNear: 115, fogFar: 430,
    staticTint: [0.72, 0.56, 0.54],
    skyTint: [0.46, 0.42, 0.62], horizonTint: [1.05, 0.60, 0.42], night: 0.25, stars: 0.15,
    beamBoost: 3.4, wetness: 0.0, glowScale: 1.55, streetLamp: true,
    spotLow: 3.8, spotHigh: 6.4, winGlow: 0.62,
  },
  'dusk:rain': {
    hemiSky: 0x85788a, hemiGround: 0x393846, hemiInt: 0.76,
    sunColor: 0xc28a70, sunInt: 0.48, sunPos: [-200, 56, 110],
    fogColor: 0x6a6776, fogNear: 75, fogFar: 320,
    staticTint: [0.56, 0.52, 0.58],
    skyTint: [0.42, 0.42, 0.52], horizonTint: [0.62, 0.50, 0.52], night: 0.35, stars: 0.0,
    beamBoost: 4.1, wetness: 1.0, glowScale: 1.72, streetLamp: true,
    spotLow: 4.6, spotHigh: 7.5, winGlow: 0.72,
  },
  'night:clear': {
    hemiSky: 0x425680, hemiGround: 0x202636, hemiInt: 0.62,
    sunColor: 0x637ca8, sunInt: 0.38, sunPos: [-110, 170, -90],
    fogColor: 0x172136, fogNear: 95, fogFar: 360,
    staticTint: [0.36, 0.40, 0.52],
    skyTint: [0.16, 0.20, 0.34], horizonTint: [0.22, 0.27, 0.40], night: 0.88, stars: 0.9,
    beamBoost: 6.0, wetness: 0.0, glowScale: 2.1, streetLamp: true,
    spotLow: 7.2, spotHigh: 11.8, winGlow: 1.0,
  },
  'night:rain': {
    hemiSky: 0x364766, hemiGround: 0x1a1f2c, hemiInt: 0.54,
    sunColor: 0x52678a, sunInt: 0.26, sunPos: [-110, 170, -90],
    fogColor: 0x141c2c, fogNear: 68, fogFar: 295,
    staticTint: [0.30, 0.34, 0.44],
    skyTint: [0.14, 0.17, 0.26], horizonTint: [0.18, 0.22, 0.30], night: 0.92, stars: 0.0,
    beamBoost: 6.8, wetness: 1.0, glowScale: 2.25, streetLamp: true,
    spotLow: 8.2, spotHigh: 13.0, winGlow: 1.0,
  },
};

export const facadeNightUniform = { value: 0 };
let curPreset = ENV_PRESETS['day:clear'];

// ── 建築窗戶夜間發光（掛在 cityFacades 單一材質上，零額外繪製呼叫）──
export function attachFacadeNightGlow(material) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uWinGlow = facadeNightUniform;
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform float uWinGlow;`)
      .replace('#include <opaque_fragment>', `
        if (uWinGlow > 0.01) {
          vec3 base = diffuseColor.rgb;
          float maxC = max(base.r, max(base.g, base.b));
          float isGlass = step(base.r * 1.12 + 0.02, base.b) * step(maxC, 0.58) * step(0.05, maxC);
          if (isGlass > 0.5) {
            vec2 cell = floor(vMapUv * vec2(48.0, 96.0));
            float h = fract(sin(dot(cell, vec2(12.9898, 78.233))) * 43758.5453);
            if (h > 0.48) {
              vec3 warm = mix(vec3(0.98, 0.80, 0.46), vec3(0.95, 0.92, 0.78), fract(h * 13.7));
              outgoingLight += warm * (0.28 + 0.30 * fract(h * 7.3)) * uWinGlow;
            }
          }
        }
        #include <opaque_fragment>`);
  };
  material.customProgramCacheKey = () => 'facadeNightGlow';
  return material;
}

// ── 路燈（燈柱＋懸臂＋燈頭＋夜間光暈＋地面暖光斑＋OBSTACLES 碰撞）──
let lampBulbMat = null, lampHaloMesh = null, lampPoolMesh = null;
const lampObjs = [];

function mergeGeos(list) {
  let vCount = 0, iCount = 0;
  for (const g of list) {
    vCount += g.attributes.position.count;
    iCount += g.index ? g.index.count : g.attributes.position.count;
  }
  const pos = new Float32Array(vCount * 3);
  const norm = new Float32Array(vCount * 3);
  const idx = new Uint32Array(iCount);
  let vo = 0, io = 0;
  for (const g of list) {
    const p = g.attributes.position.array, n = g.attributes.normal.array;
    pos.set(p, vo * 3);
    norm.set(n, vo * 3);
    if (g.index) {
      const a = g.index.array;
      for (let i = 0; i < a.length; i++) idx[io++] = a[i] + vo;
    } else {
      for (let i = 0; i < g.attributes.position.count; i++) idx[io++] = i + vo;
    }
    vo += g.attributes.position.count;
    g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  return out;
}

function makeRadialTex(innerHex, outerRgba, size = 64) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const g = cv.getContext('2d');
  const r = size / 2;
  const gr = g.createRadialGradient(r, r, 0, r, r, r);
  gr.addColorStop(0, innerHex);
  gr.addColorStop(0.35, outerRgba);
  gr.addColorStop(1, 'rgba(255,210,130,0)');
  g.fillStyle = gr;
  g.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function buildStreetLamps(scene, obstacles, cityObjs) {
  if (lampObjs.length) return;
  const placed = [];
  const nearExisting = (gx, gz, minD) => {
    const d2 = minD * minD;
    for (let i = 0; i < obstacles.length; i++) {
      const o = obstacles[i];
      if (o.collision) continue;
      const dx = o.x - gx, dz = o.z - gz;
      if (dx * dx + dz * dz < d2) return true;
    }
    for (let i = 0; i < placed.length; i++) {
      const dx = placed[i].gx - gx, dz = placed[i].gz - gz;
      if (dx * dx + dz * dz < 18 * 18) return true;
    }
    return false;
  };
  const nearNode = (gx, gz) => {
    for (let i = 0; i < NODES.length; i++) {
      const n = NODES[i], r = (n.radius || 12) + 11;
      const dx = n.x - gx, dz = n.z - gz;
      if (dx * dx + dz * dz < r * r) return true;
    }
    return false;
  };

  // 市區道路人行道內側緣（雙側交錯擺放，避開路口、總站出入口與既有設施）
  for (const edge of EDGES) {
    if (edge === hillRoad) continue;
    const isAlley = edge.type.name === 'S';
    const step = isAlley ? 42 : 34;
    for (let hi = 0; hi < edge.halves.length; hi++) {
      if (isAlley && hi === 1) continue;   // 巷道單側設路燈
      const half = edge.halves[hi];
      const lat = curbLat(half) + 0.55;
      const s0 = half.sIn + 14 + (hi ? step * 0.5 : 0);
      const s1 = half.sOut - 14;
      for (let s = s0; s <= s1; s += step) {
        const p = half.P(s, lat);
        if (nearNode(p.x, p.z)) continue;
        // 避開總站出入口與總站圍牆前方
        if (Math.abs(p.x - DEPOT.xc) < DEPOT.hw + 4 && Math.abs(p.z - DEPOT.roadZ) < 16) continue;
        if (nearExisting(p.x, p.z, 4.2)) continue;
        const w = warp(p.x, p.z);
        const roadH = warpH(p.x, p.z, Math.atan2(p.tx, p.tz));
        // 懸臂朝道路內側（左方 = roadH + PI/2）
        const armAng = roadH + Math.PI / 2;
        placed.push({ gx: p.x, gz: p.z, wx: w.x, wy: 0.18, wz: w.z, ry: armAng, roadY: 0.04 });
      }
    }
  }

  // 自強路山坡與迴車圈外側路燈
  const hillHalf = hillRoad.halves[0];
  for (let s = 26; s < hillRoad.len - 18; s += 38) {
    const p = hillHalf.P(s, hillHalf.type.half + 0.85);
    if (nearNode(p.x, p.z) || nearExisting(p.x, p.z, 4.5)) continue;
    const w = warp(p.x, p.z);
    const y = hillY(p.x, p.z);
    const roadH = warpH(p.x, p.z, Math.atan2(p.tx, p.tz));
    placed.push({ gx: p.x, gz: p.z, wx: w.x, wy: y, wz: w.z, ry: roadH + Math.PI / 2, roadY: y + 0.04 });
  }
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + 0.25;
    const r = LOOP.r + 3.4;
    const gx = LOOP.x + Math.cos(a) * r, gz = LOOP.z + Math.sin(a) * r;
    if (nearExisting(gx, gz, 4.5)) continue;
    const w = warp(gx, gz), y = hillY(gx, gz);
    const armAng = Math.atan2(LOOP.x - gx, LOOP.z - gz);
    placed.push({ gx, gz, wx: w.x, wy: y, wz: w.z, ry: armAng, roadY: y + 0.04 });
  }

  if (!placed.length) return;

  // 路燈柱＋懸臂＋燈殼幾何（朝 +Z 伸出 1.75 m 懸臂）
  const base = new THREE.CylinderGeometry(0.11, 0.14, 0.5, 6);
  base.translate(0, 0.25, 0);
  const pole = new THREE.CylinderGeometry(0.065, 0.095, 6.8, 6);
  pole.translate(0, 3.65, 0);
  const arm = new THREE.CylinderGeometry(0.045, 0.055, 1.85, 6);
  arm.rotateX(Math.PI / 2 - 0.14);
  arm.translate(0, 7.05, 0.88);
  const head = new THREE.BoxGeometry(0.32, 0.12, 0.62);
  head.translate(0, 7.16, 1.76);
  const poleGeo = mergeGeos([base, pole, arm, head]);

  const poleMat = new THREE.MeshLambertMaterial({ color: 0x86909a });
  const poleMesh = new THREE.InstancedMesh(poleGeo, poleMat, placed.length);
  poleMesh.userData.perfCat = '路燈';

  const bulbGeo = new THREE.BoxGeometry(0.24, 0.05, 0.46);
  bulbGeo.translate(0, 7.09, 1.76);
  lampBulbMat = new THREE.MeshBasicMaterial({ color: 0x9aa4ad });
  lampBulbMat.userData.unlit = true;
  const bulbMesh = new THREE.InstancedMesh(bulbGeo, lampBulbMat, placed.length);
  bulbMesh.userData.perfCat = '路燈';

  // 夜間燈頭光暈（單一 InstancedMesh，白天關閉零成本）
  const haloTex = makeRadialTex('rgba(255,244,205,0.92)', 'rgba(255,205,120,0.34)', 64);
  const haloMat = new THREE.MeshBasicMaterial({
    map: haloTex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
  });
  haloMat.userData.unlit = true;
  const haloGeo = new THREE.PlaneGeometry(3.2, 3.2);
  lampHaloMesh = new THREE.InstancedMesh(haloGeo, haloMat, placed.length);
  lampHaloMesh.renderOrder = 3;
  lampHaloMesh.visible = false;
  lampHaloMesh.userData.perfCat = '路燈';

  // 夜間地面暖光斑（投在燈頭下方路面，單一 InstancedMesh，白天關閉零成本）
  const poolTex = makeRadialTex('rgba(255,222,155,0.34)', 'rgba(255,198,118,0.14)', 64);
  const poolMat = new THREE.MeshBasicMaterial({
    map: poolTex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
  });
  poolMat.userData.unlit = true;
  const poolGeo = new THREE.PlaneGeometry(17, 17).rotateX(-Math.PI / 2);
  lampPoolMesh = new THREE.InstancedMesh(poolGeo, poolMat, placed.length);
  lampPoolMesh.renderOrder = 2;
  lampPoolMesh.visible = false;
  lampPoolMesh.userData.perfCat = '路燈';

  const d = new THREE.Object3D();
  for (let i = 0; i < placed.length; i++) {
    const it = placed[i];
    d.position.set(it.wx, it.wy, it.wz);
    d.rotation.set(0, it.ry, 0);
    d.scale.set(1, 1, 1);
    d.updateMatrix();
    poleMesh.setMatrixAt(i, d.matrix);
    bulbMesh.setMatrixAt(i, d.matrix);

    const sn = Math.sin(it.ry), cs = Math.cos(it.ry);
    const hx = it.wx + sn * 1.76, hz = it.wz + cs * 1.76;
    d.position.set(hx, it.wy + 7.05, hz);
    d.rotation.set(Math.PI / 2, 0, 0);
    d.updateMatrix();
    lampHaloMesh.setMatrixAt(i, d.matrix);

    d.position.set(it.wx + sn * 2.5, it.roadY, it.wz + cs * 2.5);
    d.rotation.set(0, 0, 0);
    d.updateMatrix();
    lampPoolMesh.setMatrixAt(i, d.matrix);

    // 路燈柱碰撞登錄進 OBSTACLES
    obstacles.push({ x: it.gx, z: it.gz, r: 0.17, name: '撞到路燈' });
  }
  for (const m of [poleMesh, bulbMesh, lampHaloMesh, lampPoolMesh]) {
    m.frustumCulled = false;
    m.instanceMatrix.needsUpdate = true;
    m.updateMatrixWorld(true);
    m.matrixAutoUpdate = false;
    scene.add(m);
    cityObjs.push(m);
    lampObjs.push(m);
  }
}

export function setStreetLampsVisible(on) {
  if (!lampHaloMesh) return;
  const lit = on && curPreset.streetLamp;
  lampHaloMesh.visible = lit;
  lampPoolMesh.visible = lit;
}

// ── 公車頭燈 SpotLight（無陰影貼圖，低開銷照亮前方動態車輛、行人與障礙物）──
let headSpot = null, headTarget = null;
function ensureHeadSpot(scene) {
  if (headSpot) return;
  headSpot = new THREE.SpotLight(0xfff0cc, 0, 62, Math.PI / 3.8, 0.55, 1.35);
  headTarget = new THREE.Object3D();
  scene.add(headSpot, headTarget);
  headSpot.target = headTarget;
}

// ── 3D 雨絲（單一 LineSegments，頂點著色器捲動，零 CPU 更新）──
let rainMesh = null, rainUniforms = null;
function ensureRain3D(scene) {
  if (rainMesh) return;
  const N = 560;
  const pos = new Float32Array(N * 6);
  const seed = new Float32Array(N * 2);
  let s = 1337;
  const rnd = () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
  for (let i = 0; i < N; i++) {
    const x = (rnd() - 0.5) * 32, y = rnd() * 18, z = (rnd() - 0.5) * 32;
    const len = 0.55 + rnd() * 0.45;
    const slant = 0.14;
    const o = i * 6;
    pos[o] = x; pos[o + 1] = y; pos[o + 2] = z;
    pos[o + 3] = x + slant; pos[o + 4] = y - len; pos[o + 5] = z + slant * 0.5;
    const sp = 0.85 + rnd() * 0.4;
    seed[i * 2] = sp;
    seed[i * 2 + 1] = sp;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aSpeed', new THREE.BufferAttribute(seed, 1));
  rainUniforms = {
    uTime: { value: 0 },
    uCam: { value: new THREE.Vector3() },
    uColor: { value: new THREE.Color(0xc8d8e8) },
    uAlpha: { value: 0.34 },
  };
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false,
    uniforms: rainUniforms,
    vertexShader: `
      attribute float aSpeed;
      uniform float uTime;
      uniform vec3 uCam;
      void main() {
        vec3 p = position;
        p.y = mod(p.y - uTime * 19.0 * aSpeed, 18.0) - 4.0;
        vec3 rel = mod(p - uCam + vec3(16.0, 4.0, 16.0), vec3(32.0, 18.0, 32.0)) - vec3(16.0, 4.0, 16.0);
        vec3 world = uCam + rel;
        gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
      }`,
    fragmentShader: `
      uniform vec3 uColor;
      uniform float uAlpha;
      void main() {
        gl_FragColor = vec4(uColor, uAlpha);
      }`,
  });
  rainMesh = new THREE.LineSegments(geo, mat);
  rainMesh.frustumCulled = false;
  rainMesh.renderOrder = 6;
  rainMesh.visible = false;
  rainMesh.userData.perfCat = '雨絲';
  scene.add(rainMesh);
}

export function setRain3DVisible(on) {
  if (rainMesh) rainMesh.visible = on && isRain();
}

// ── 前擋風玻璃雨滴與雨刷刮除（2D Canvas 疊層，只在駕駛座雨天顯示）──
const GW = 480, GH = 270;
let glassEl = null, glassCtx = null;
const drops = [];
let dropSpawnAcc = 0, filmAlpha = 0, prevWiperT = 0;

function initDrops() {
  drops.length = 0;
  filmAlpha = 0.08;
  for (let i = 0; i < 45; i++) {
    drops.push({
      x: Math.random() * GW,
      y: Math.random() * GH * 0.85,
      r: 1.8 + Math.random() * 2.8,
      vy: 6 + Math.random() * 14,
      a: 0.35 + Math.random() * 0.35,
    });
  }
}

export function resetRainGlass() {
  initDrops();
  prevWiperT = 0;
  if (glassCtx) glassCtx.clearRect(0, 0, GW, GH);
}

function inWiperArc(x, y, s) {
  // 公車雙雨刷由下方兩支樞軸左右擺動，s 在 0..1 之間
  const pivots = [GW * 0.30, GW * 0.70];
  const py = GH * 0.96, rad = GH * 0.88;
  for (let i = 0; i < 2; i++) {
    const dx = x - pivots[i], dy = py - y;
    const d = Math.hypot(dx, dy);
    if (d < GH * 0.14 || d > rad) continue;
    const ang = Math.atan2(dx, dy);   // -PI/2(左) .. 0(上) .. +PI/2(右)
    const blade = -0.82 + s * 1.52;   // 掃過前擋主要視野區
    if (Math.abs(ang - blade) < 0.24) return true;
  }
  return false;
}

function updateRainGlass(dt, bus) {
  if (!glassEl) {
    glassEl = $('rainGlass');
    if (!glassEl) return;
    glassEl.width = GW;
    glassEl.height = GH;
    glassCtx = glassEl.getContext('2d');
    initDrops();
  }
  const show = app.running && app.camMode === 0 && isRain();
  if (glassEl.hidden === show) glassEl.hidden = !show;
  if (!show) return;

  const wiperActive = bus.wiper || bus.wiperT > 0;
  const spd = Math.abs(bus.v);
  // 累積新雨滴（上限 140 顆）
  dropSpawnAcc += dt * (28 + spd * 1.6);
  while (dropSpawnAcc >= 1) {
    dropSpawnAcc -= 1;
    if (drops.length < 140) {
      drops.push({
        x: Math.random() * GW,
        y: Math.random() * GH * 0.88,
        r: 1.6 + Math.random() * 3.0,
        vy: 5 + Math.random() * 14,
        a: 0.32 + Math.random() * 0.38,
      });
    }
  }

  // 水膜薄霧：沒開雨刷時緩慢累積到上限 0.24（保持視線不完全模糊），開雨刷迅速清澈
  if (wiperActive) filmAlpha = Math.max(0.02, filmAlpha - dt * 0.45);
  else filmAlpha = Math.min(0.24, filmAlpha + dt * 0.032);

  // 雨刷掃過的位置刮除雨滴
  const sweepS = wiperActive ? (1 - Math.cos(bus.wiperT * 2 * Math.PI)) / 2 : -1;
  const prevS = wiperActive ? (1 - Math.cos(prevWiperT * 2 * Math.PI)) / 2 : -1;
  const midS = wiperActive ? (sweepS + prevS) * 0.5 : -1;
  prevWiperT = bus.wiperT;

  const g = glassCtx;
  g.clearRect(0, 0, GW, GH);

  if (filmAlpha > 0.025) {
    g.fillStyle = app.timeOfDay === 'night'
      ? `rgba(18, 28, 44, ${filmAlpha * 0.72})`
      : `rgba(175, 192, 208, ${filmAlpha})`;
    g.fillRect(0, 0, GW, GH * 0.84);
  }

  const night = app.timeOfDay === 'night';
  const dropFill = night ? 'rgba(175, 200, 230, ' : 'rgba(225, 238, 250, ';
  const hiFill = night ? 'rgba(235, 245, 255, ' : 'rgba(255, 255, 255, ';

  for (let i = drops.length - 1; i >= 0; i--) {
    const d = drops[i];
    d.y += (d.vy + spd * 1.8) * dt;
    if (d.y > GH * 0.90) { drops.splice(i, 1); continue; }
    if (wiperActive && (inWiperArc(d.x, d.y, sweepS) || inWiperArc(d.x, d.y, midS))) {
      drops.splice(i, 1);
      continue;
    }
    // 水珠與拖尾
    g.fillStyle = dropFill + (d.a * 0.55).toFixed(2) + ')';
    g.beginPath();
    g.ellipse(d.x, d.y, d.r * 0.85, d.r * 1.35, 0, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = hiFill + (d.a * 0.75).toFixed(2) + ')';
    g.beginPath();
    g.arc(d.x - d.r * 0.25, d.y - d.r * 0.35, Math.max(0.6, d.r * 0.32), 0, Math.PI * 2);
    g.fill();
  }
}

// ── 套用環境條件（切換關卡或環境時呼叫一次）──
const tintColor = new THREE.Color();
export function applyStaticTint(roots, rgb) {
  tintColor.setRGB(rgb[0], rgb[1], rgb[2]);
  const visited = new Set();
  for (const root of roots) {
    if (!root) continue;
    root.traverse((o) => {
      if (!o.isMesh || o.userData.perfCat === '號誌') return;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) {
        if (!m || !m.isMeshBasicMaterial || m.userData.unlit || visited.has(m)) continue;
        visited.add(m);
        if (!m.userData._baseColor) m.userData._baseColor = m.color.clone();
        m.color.copy(m.userData._baseColor).multiply(tintColor);
      }
    });
  }
}

export function applyEnvironment(scene, hemi, sun, staticRoots, timeOfDay, weather, schoolMode) {
  const tod = schoolMode ? 'day' : (timeOfDay || 'day');
  const wth = weather === 'rain' ? 'rain' : 'clear';
  app.timeOfDay = tod;
  app.weather = wth;
  const preset = ENV_PRESETS[`${tod}:${wth}`] || ENV_PRESETS['day:clear'];
  curPreset = preset;

  hemi.color.setHex(preset.hemiSky);
  hemi.groundColor.setHex(preset.hemiGround);
  hemi.intensity = preset.hemiInt;
  sun.color.setHex(preset.sunColor);
  sun.intensity = preset.sunInt;
  sun.position.set(preset.sunPos[0], preset.sunPos[1], preset.sunPos[2]);
  sun.updateMatrixWorld(true);

  if (scene.fog) {
    scene.fog.color.setHex(preset.fogColor);
    scene.fog.near = preset.fogNear;
    scene.fog.far = preset.fogFar;
  }

  setSkyEnv(preset.skyTint, preset.horizonTint, preset.night, preset.stars);
  setRoadEnv(preset.beamBoost, preset.wetness);
  setGlowEnv(preset.glowScale);
  facadeNightUniform.value = preset.winGlow;

  if (lampBulbMat) lampBulbMat.color.setHex(preset.streetLamp ? 0xffe8b0 : 0x9aa4ad);
  setStreetLampsVisible(!schoolMode);

  applyStaticTint(staticRoots, preset.staticTint);
  ensureHeadSpot(scene);
  ensureRain3D(scene);
  if (rainUniforms) {
    rainUniforms.uColor.value.setHex(tod === 'night' ? 0x8ea6c8 : tod === 'dusk' ? 0xd2b8b4 : 0xd4e2f0);
    rainUniforms.uAlpha.value = tod === 'night' ? 0.30 : 0.36;
  }
  resetRainGlass();
}

export function updateEnvFrame(dt, camera, bus, zf) {
  if (headSpot) {
    const mode = bus.headlights;
    const intensity = mode === 2 ? curPreset.spotHigh : mode === 1 ? curPreset.spotLow : 0;
    headSpot.intensity = intensity;
    if (intensity > 0) {
      const sn = Math.sin(bus.h), cs = Math.cos(bus.h);
      const bx = bus.x + sn * (zf + 0.1), bz = bus.z + cs * (zf + 0.1), by = bus.y + 1.15;
      headSpot.position.set(bx, by, bz);
      const reach = mode === 2 ? 54 : 26;
      headTarget.position.set(bx + sn * reach, bus.y + (mode === 2 ? 1.0 : 0.35), bz + cs * reach);
      headSpot.distance = mode === 2 ? 78 : 44;
      headSpot.angle = mode === 2 ? Math.PI / 4.2 : Math.PI / 3.4;
      headSpot.color.setHex(mode === 2 ? 0xf2f7ff : 0xfff0cc);
      headTarget.updateMatrixWorld();
    }
  }
  if (rainUniforms && isRain()) {
    rainUniforms.uTime.value += dt;
    rainUniforms.uCam.value.copy(camera.position);
  }
  updateRainGlass(dt, bus);
}