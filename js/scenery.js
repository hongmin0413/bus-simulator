// 天空、地表、植栽與接地陰影。畫布只在建立場景時繪製，主畫面與後照鏡共用。
import * as THREE from '../lib/three.module.min.js';
import { WORLD, warp, warpH } from './config.js';
import { cacheGet, cachePut } from './geom-cache.js';

const texCache = (await cacheGet('scenery-tex')) || {};
let texCacheDirty = false;
function flushTexCache() {
  if (!texCacheDirty) return;
  texCacheDirty = false;
  cachePut('scenery-tex', texCache);
}
function cachedPaint(key, w, h, draw) {
  const cached = texCache[key];
  if (cached && cached.byteLength === w * h * 4) {
    return paint(w, h, (g) => { g.putImageData(new ImageData(new Uint8ClampedArray(cached), w, h), 0, 0); });
  }
  const tex = paint(w, h, draw);
  try {
    texCache[key] = tex.userData.g.getImageData(0, 0, w, h).data.slice().buffer;
    texCacheDirty = true;
    setTimeout(flushTexCache, 0);
  } catch {}
  return tex;
}

export function paint(w, h, draw, k = 1) {   // k：解析度倍數（畫的時候還是用 w×h 的座標）
  const cv = document.createElement('canvas');
  cv.width = w * k; cv.height = h * k;
  const g = cv.getContext('2d');
  g.setTransform(k, 0, 0, k, 0, 0);
  if (draw) draw(g);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.userData.g = g;
  return tex;
}

// 紋理細節不取用車流與地圖的亂數。
function noise(seed) {
  return () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
}

const SKY_THEMES = {
  'day:clear': {
    sky: [[0, '#438fce'], [0.6, '#84c5ee'], [1, '#f3f2e6']],
    cloud: ['#fffffff2', '#f3f8fcdd', '#d8e9f500'],
    ridges: ['#b3cbd9', '#97b7ca', '#80a6b6'],
    city: ['#9eb8c6', '#b0c7d0'],
    haze: '#d4e2e6',
    stars: 0,
  },
  'day:rain': {
    sky: [[0, '#5a6b78'], [0.55, '#7c8d99'], [1, '#9aaab4']],
    cloud: ['#8d9ca7ee', '#778793dd', '#77879300'],
    ridges: ['#7f909b', '#6d7f8b', '#5e717d'],
    city: ['#748590', '#82939e'],
    haze: '#9aaab4',
    stars: 0,
  },
  'dusk:clear': {
    sky: [[0, '#273a66'], [0.42, '#6f5978'], [0.76, '#cc7c58'], [1, '#f0b06e']],
    cloud: ['#ffd1a8dd', '#d4876ecc', '#9e686800'],
    ridges: ['#7f6678', '#634f67', '#4c3e57'],
    city: ['#6d586b', '#826874'],
    haze: '#b9856d',
    stars: 24,
  },
  'dusk:rain': {
    sky: [[0, '#252e46'], [0.5, '#4e526b'], [0.82, '#7d6b72'], [1, '#947c78']],
    cloud: ['#6e697be6', '#555469d8', '#55546900'],
    ridges: ['#585568', '#474659', '#39394b'],
    city: ['#514e60', '#5e5969'],
    haze: '#746b74',
    stars: 0,
  },
  'night:clear': {
    sky: [[0, '#070d18'], [0.55, '#0f1b2e'], [1, '#1c2b42']],
    cloud: ['#23324888', '#19263866', '#16203000'],
    ridges: ['#152235', '#101b2b', '#0c1523'],
    city: ['#1b2a3e', '#24354c'],
    haze: '#162234',
    stars: 160,
  },
  'night:rain': {
    sky: [[0, '#080d15'], [0.55, '#101824'], [1, '#172231']],
    cloud: ['#212d3ecc', '#172130bb', '#151e2c00'],
    ridges: ['#141e2c', '#101824', '#0c131d'],
    city: ['#182332', '#1e2b3c'],
    haze: '#151f2d',
    stars: 0,
  },
};

function drawSkyPanorama(g, W, H, horizon, tod = 'day', weather = 'clear') {
  const theme = SKY_THEMES[`${tod}:${weather}`] || SKY_THEMES['day:clear'];
  const random = noise(81);
  const sky = g.createLinearGradient(0, 0, 0, horizon);
  for (const [stop, col] of theme.sky) sky.addColorStop(stop, col);
  g.fillStyle = sky; g.fillRect(0, 0, W, H);
  if (theme.stars > 0) {
    const sRand = noise(409);
    for (let i = 0; i < theme.stars; i++) {
      const sx = 24 + sRand() * (W - 48), sy = 6 + sRand() * (horizon * 0.62);
      const a = (0.35 + 0.65 * sRand()) * (1 - sy / (horizon * 0.72));
      g.fillStyle = `rgba(240,246,255,${a.toFixed(2)})`;
      const r = sRand() > 0.82 ? 1.6 : 1.0;
      g.fillRect(sx, sy, r, r);
    }
  }
  for (let x = 106; x < W - 110; x += 135 + random() * 165) {
    const y = 94 + random() * 90, r = (16 + random() * 22) * (weather === 'rain' ? 1.35 : 1);
    const cloud = g.createLinearGradient(0, y - r, 0, y + r * 0.4);
    cloud.addColorStop(0, theme.cloud[0]); cloud.addColorStop(0.65, theme.cloud[1]); cloud.addColorStop(1, theme.cloud[2]);
    g.fillStyle = cloud;
    g.beginPath();
    for (let j = -4; j <= 4; j++) {
      const a = r * (1 - 0.15 * Math.abs(j)) * (0.55 + 0.5 * random());
      const cx = x + j * r * 0.55, cy = y + r * 0.15 * Math.sin(j * 1.8 + x);
      g.moveTo(cx + a, cy); g.ellipse(cx, cy, a, a * 0.86, 0, 0, Math.PI * 2);
    }
    g.fill();
  }
  theme.ridges.forEach((top, i) => {
    const fill = g.createLinearGradient(0, 177 + i * 14, 0, horizon);
    fill.addColorStop(0, top); fill.addColorStop(1, theme.haze);
    g.fillStyle = fill; g.beginPath(); g.moveTo(0, H);
    for (let x = 0; x <= W; x += 4) {
      const t = 2 * Math.PI * x / W;
      const slope = 14 * Math.sin(3 * t + i) + 7 * Math.cos(11 * t - i) + 4 * Math.sin(27 * t + i) + 2 * Math.cos(55 * t);
      g.lineTo(x, horizon - (45 - 14 * i + slope) * (0.8 + 0.24 * Math.cos(2 * t)) + (random() - 0.5) * 2);
    }
    g.lineTo(W, H); g.fill();
  });
  const litCity = tod !== 'day';
  for (let x = 8; x < W - 16; x += 4 + random() * 6) {
    const a = Math.cos(x / 52) + 0.5 * Math.sin(x / 18);
    if (a < -0.45) continue;
    const h = 4 + (a + 0.45) * (2 + random() * 9), w = 3 + random() * 9;
    g.fillStyle = random() > 0.5 ? theme.city[0] : theme.city[1];
    g.fillRect(x, horizon - h, w, h + 2); g.fillRect(x + 1, horizon - h - 2, w * 0.42, 3);
    if (litCity && h > 6 && random() > 0.42) {
      g.fillStyle = tod === 'night' ? '#ffd99699' : '#ffe2ae77';
      g.fillRect(x + 1, horizon - h + 2, Math.max(1, w * 0.35), 1.4);
    }
  }
  const haze = g.createLinearGradient(0, horizon - 14, 0, horizon + 4);
  haze.addColorStop(0, theme.haze + '00'); haze.addColorStop(1, theme.haze);
  g.fillStyle = haze; g.fillRect(0, horizon - 14, W, H);
}

let skyMapRef = null, skyKey = 'day:clear';
const skyImageCache = new Map();
export function updateSkyDome(tod = 'day', weather = 'clear') {
  const key = `${tod}:${weather}`;
  if (!skyMapRef || key === skyKey) return;
  skyKey = key;
  const g = skyMapRef.userData.g, W = skyMapRef.image.width, H = skyMapRef.image.height;
  let img = skyImageCache.get(key);
  if (!img) {
    drawSkyPanorama(g, W, H, 236, tod, weather);
    try { img = g.getImageData(0, 0, W, H); skyImageCache.set(key, img); } catch {}
  } else g.putImageData(img, 0, 0);
  skyMapRef.needsUpdate = true;
}

export function skyDome() {
  const W = 2048, H = 256, horizon = 236;
  const map = paint(W, H, (g) => drawSkyPanorama(g, W, H, horizon, 'day', 'clear'));
  skyMapRef = map;
  try { skyImageCache.set('day:clear', map.userData.g.getImageData(0, 0, W, H)); } catch {}
  map.wrapS = THREE.RepeatWrapping;
  const geo = new THREE.SphereGeometry(1, 64, 16);
  const { position, uv } = geo.attributes;
  for (let i = 0; i < uv.count; i++) uv.setY(i, (H - horizon + position.getY(i) * W / (2 * Math.PI)) / H);
  // 只套旋轉，深度固定在裁切面最遠端。最後才填沒有被建物擋住的天空，鏡頭 far 不影響山景。
  const sky = new THREE.Mesh(geo, new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, uniforms: { panorama: { value: map } },
    vertexShader: `varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = (projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0)).xyww;
      }`,
    fragmentShader: `uniform sampler2D panorama; varying vec2 vUv;
      void main() {
        gl_FragColor = texture2D(panorama, vUv);
        #include <colorspace_fragment>
      }`,
  }));
  sky.frustumCulled = false; sky.renderOrder = 10;
  return sky;
}

// 小幅、可平鋪的砂石色差。細顆粒交給 mipmap 濾掉，遠處保留大片深淺。
function paving(tiles) {
  const n = 256, random = noise(92);
  const map = cachedPaint(tiles ? 'sidewalk' : 'asphalt', n, n, (g) => {
    const pixels = g.createImageData(n, n), d = pixels.data;
    for (let y = 0, i = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const u = x * Math.PI * 2 / n, v = y * Math.PI * 2 / n;
      const fleck = random() + random() - 1;
      const value = tiles ? 236 + 9 * fleck : 224 + 42 * fleck + 6 * Math.sin(2 * u + v) * Math.cos(3 * v - u) + 4 * Math.sin(7 * u + 4 * v);
      d[i++] = value; d[i++] = value; d[i++] = value; d[i++] = 255;
    }
    g.putImageData(pixels, 0, 0);
    if (tiles) for (let y = 0; y < n; y += 32) for (let x = -((y / 32) % 2) * 32; x < n; x += 64) {
      g.fillStyle = `rgba(79,65,49,${random() * 0.09})`; g.fillRect(x, y, 64, 32);
      g.fillStyle = '#ffffff86'; g.fillRect(x, y + 2, 64, 1); g.fillRect(x + 2, y, 1, 32);
      g.fillStyle = '#514b4759'; g.fillRect(x, y, 64, 2); g.fillRect(x, y, 2, 32);
    }
  });
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.anisotropy = 2;
  return map;
}
export const asphalt = paving(false);

// 平面草地保留原有路面高度。延後到進入駕訓班或畫場地圖時才建立，減少非駕訓班關卡啟動時間。
let _turf = null;
export function getTurf() {
  if (_turf) return _turf;
  _turf = paint(256, 256, g => {
    const random = noise(32), pixels = g.createImageData(256,256);
    for (let y=0,i=0;y<256;y++) for (let x=0;x<256;x++) {
      const u=x*Math.PI/128, v=y*Math.PI/128;
      const f=5*Math.sin(u+2*v)+5*Math.cos(4*u-v)+4*Math.sin(9*v-5*u)+48*(random()-.5);
      pixels.data.set([111+f,144+f,73+f*.64,255],i);
      i+=4;
    }
    g.putImageData(pixels,0,0);
    for(let i=0;i<3000;i++){
      const x=random()*256,y=random()*256;
      g.strokeStyle=i%2?'#e5db8859':'#294b3455';
      g.beginPath();g.moveTo(x,y);g.lineTo(x+random()*2-1,y-2);g.stroke();
    }
  });
  _turf.wrapS = _turf.wrapT = THREE.RepeatWrapping;
  return _turf;
}

// 地面與靜態街景用預烘焙基本材質。疊加公車大燈光束、傍晚／夜間路燈光區與雨天濕滑路面反光；白天晴天維持原像素。
const emptyLightTex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1, THREE.RGBAFormat);
emptyLightTex.needsUpdate = true;
const beamPose = new THREE.Vector4(), beamMode = { value: 0 }, beamHeadGain = { value: 0 };
const streetLightTexU = { value: emptyLightTex }, streetLightGainU = { value: 0 }, roadWetU = { value: 0 };
export function setRoadBeams(bus, front) {
  beamMode.value = bus.headlights;
  if (!bus.headlights) return;
  const x = Math.sin(bus.h), z = Math.cos(bus.h);
  beamPose.set(bus.x + front*x, bus.z + front*z, x, z);
}
export function setEnvShaderState({ headGain = 0, streetLightMap = null, streetLightGain = 0, wetness = 0 } = {}) {
  beamHeadGain.value = headGain;
  if (streetLightMap) streetLightTexU.value = streetLightMap;
  streetLightGainU.value = streetLightGain;
  roadWetU.value = wetness;
}

// 路燈世界光區涵蓋市區與東側山坡路：x ∈ [-40, 920]（寬 960），z ∈ [-40, 640]（深 680）
export const SL_MIN_X = -40, SL_MIN_Z = -40, SL_SPAN_X = 960, SL_SPAN_Z = 680;

export function envLitMaterial(material, { isAsphalt = false, cacheKey = 'envLit', emitMap = null, emitGain = null } = {}) {
  material.onBeforeCompile = shader => {
    shader.uniforms.beamPose = { value: beamPose };
    shader.uniforms.beamMode = beamMode;
    shader.uniforms.uHeadGain = beamHeadGain;
    shader.uniforms.uStreetMap = streetLightTexU;
    shader.uniforms.uStreetGain = streetLightGainU;
    shader.uniforms.uWet = roadWetU;
    if (emitMap && emitGain) {
      shader.uniforms.uEmitMap = { value: emitMap };
      shader.uniforms.uEmitGain = emitGain;
    }
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        uniform vec4 beamPose;
        varying vec2 vBeam;
        varying vec3 vEnvWorld;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vec4 envWp = modelMatrix * vec4(position, 1.0);
        vEnvWorld = envWp.xyz;
        vec2 delta = envWp.xz - beamPose.xy;
        vBeam = vec2(dot(delta, vec2(beamPose.w, -beamPose.z)), dot(delta, beamPose.zw));`);
    const emitDecl = emitMap && emitGain ? 'uniform sampler2D uEmitMap;\nuniform float uEmitGain;\n' : '';
    const emitApply = emitMap && emitGain ? `
        if (uEmitGain > 0.001) {
          vec3 eMask = texture2D(uEmitMap, vMapUv).rgb;
          vec3 rawMap = texture2D(map, vMapUv).rgb;
          outgoingLight += mix(vec3(1.0), rawMap, 0.72) * eMask * uEmitGain;
        }` : '';
    const asphaltWet = isAsphalt ? `
        if (uWet > 0.001) {
          outgoingLight *= (1.0 - 0.17 * uWet);
        }` : '';
    const asphaltDayBeam = isAsphalt ? `
        if (uHeadGain <= 0.001 && beamMode > 0.5 && ahead > 0.0 && ahead < 50.0) {
          float lat = abs(vBeam.x);
          float low = (1.0 - smoothstep(0.95 + ahead*0.12, 1.85 + ahead*0.35, lat))
                    * smoothstep(0.2, 3.0, ahead) * (1.0 - smoothstep(7.0, 22.0, ahead));
          outgoingLight += vec3(0.032,0.028,0.018) * low;
          if (beamMode > 1.5) {
            float high = (1.0 - smoothstep(0.85 + ahead*0.09, 1.85 + ahead*0.24, lat))
                       * smoothstep(3.0, 11.0, ahead) * (1.0 - smoothstep(18.0, 50.0, ahead));
            outgoingLight += vec3(0.038,0.042,0.048) * high;
          }
        }` : '';
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform float beamMode;
        uniform float uHeadGain;
        uniform sampler2D uStreetMap;
        uniform float uStreetGain;
        uniform float uWet;
        ${emitDecl}
        varying vec2 vBeam;
        varying vec3 vEnvWorld;`)
      .replace('#include <opaque_fragment>', `
        float ahead = vBeam.y;
        ${asphaltWet}
        ${asphaltDayBeam}
        if (uStreetGain > 0.001 || (uHeadGain > 0.001 && beamMode > 0.5)) {
          vec3 baseAlb = clamp(diffuseColor.rgb / max(diffuse, vec3(0.06)), 0.0, 1.25);
          vec3 extraLight = vec3(0.0);
          float slPool = 0.0;
          if (uStreetGain > 0.001) {
            vec2 slUv = vec2((vEnvWorld.x - (${SL_MIN_X.toFixed(1)})) / ${SL_SPAN_X.toFixed(1)}, 1.0 - (vEnvWorld.z - (${SL_MIN_Z.toFixed(1)})) / ${SL_SPAN_Z.toFixed(1)});
            if (slUv.x > 0.0 && slUv.x < 1.0 && slUv.y > 0.0 && slUv.y < 1.0) {
              float hFade = clamp(1.16 - max(0.0, vEnvWorld.y) * 0.13, 0.0, 1.0);
              slPool = texture2D(uStreetMap, slUv).r * hFade;
              extraLight += vec3(1.0, 0.90, 0.74) * (slPool * uStreetGain);
            }
          }
          float conePool = 0.0;
          if (uHeadGain > 0.001 && beamMode > 0.5 && ahead > 0.15 && ahead < 82.0) {
            float lat = abs(vBeam.x);
            float lowCut = 1.0 - smoothstep(1.35, 2.5, vEnvWorld.y);
            float low = (1.0 - smoothstep(1.15 + ahead * 0.16, 2.25 + ahead * 0.42, lat))
                      * smoothstep(0.15, 2.4, ahead) * (1.0 - smoothstep(13.0, 38.0, ahead)) * lowCut;
            conePool = low * 0.92;
            if (beamMode > 1.5) {
              float highCut = 1.0 - smoothstep(3.8, 6.5, vEnvWorld.y);
              float high = (1.0 - smoothstep(1.0 + ahead * 0.11, 2.3 + ahead * 0.28, lat))
                         * smoothstep(2.0, 9.0, ahead) * (1.0 - smoothstep(26.0, 80.0, ahead)) * highCut;
              conePool += high * 1.15;
            }
            extraLight += vec3(1.0, 0.95, 0.85) * (conePool * uHeadGain);
          }
          outgoingLight += baseAlb * extraLight;
          ${isAsphalt ? 'if (uWet > 0.001) outgoingLight += (vec3(0.075, 0.072, 0.062) * slPool * uStreetGain + vec3(0.085, 0.088, 0.092) * conePool * uHeadGain) * uWet;' : ''}
          outgoingLight = outgoingLight / (1.0 + max(vec3(0.0), outgoingLight - 0.82) * 0.38);
        }
        ${emitApply}
        #include <opaque_fragment>`);
  };
  material.customProgramCacheKey = () => cacheKey;
  return material;
}

export function roadMaterial(material) {
  return envLitMaterial(material, { isAsphalt: true, cacheKey: 'roadBeams' });
}
export const sidewalk = paving(true);

// ShapeGeometry 保留水平面旋轉前的 x、z 公尺座標。細碎反光只在近處可見，遠處由 mipmap 自然混色。
export function seaSurface(geo) {
  const random = noise(183);
  const map = cachedPaint('sea', 256, 256, g => {
    g.fillStyle = '#55929f'; g.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 1900; i++) {
      const x = random() * 256, y = random() * 256, w = 2 + 14 * random(), h = 0.6 + random() * 1.4;
      g.fillStyle = i % 7 === 0 ? '#d9f1efad' : i % 2 ? '#92c3ce65' : '#265c7640';
      g.fillRect(x, y, w, h); g.fillRect(x - 256, y, w, h);
    }
  });
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(1 / 38, 1 / 18);
  return new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ map, side: THREE.DoubleSide }));
}

const PAD = 32, WIDTH = WORLD + PAD * 2;
export function groundUV(geo, size = 8, city = false) {
  const p = geo.attributes.position, uv = new Float32Array(p.count * 2);
  const ao = city && new Float32Array(uv.length);
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), z = p.getZ(i);
    uv[2 * i] = x / size; uv[2 * i + 1] = z / size;
    if (ao) { ao[2 * i] = (x + PAD) / WIDTH; ao[2 * i + 1] = 1 - (z + PAD) / WIDTH; }
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  if (ao) geo.setAttribute('uv1', new THREE.BufferAttribute(ao, 2));
  return geo;
}

// 固定日照只算一次。把半球光與太陽的 Lambert 漫反射寫進靜態網格的線性頂點色，鏡面也不用重算。
export function bakeDaylight(geo, hemi, sun) {
  const n = geo.attributes.normal.array, c = geo.attributes.color.array, dir = sun.position.clone().normalize();
  const base = hemi.groundColor.clone().multiplyScalar(hemi.intensity / Math.PI);
  const sky = hemi.color.clone().multiplyScalar(hemi.intensity / Math.PI).sub(base);
  const direct = sun.color.clone().multiplyScalar(sun.intensity / Math.PI);
  for (let i = 0; i < n.length; i += 3) {
    const up = (n[i + 1] + 1) * 0.5;
    const k = Math.max(0, n[i] * dir.x + n[i + 1] * dir.y + n[i + 2] * dir.z);
    c[i] *= base.r + sky.r * up + direct.r * k;
    c[i + 1] *= base.g + sky.g * up + direct.g * k;
    c[i + 2] *= base.b + sky.b * up + direct.b * k;
  }
  geo.deleteAttribute('normal');
  return geo;
}

// 固定投影跨越柏油和人行道，不另畫陰影平面。標線和燈面維持清楚。
export function groundShade(buildings, crowns, stops, sun, redOnly) {
  const n = 896, dx = -sun.x / sun.y, dz = -sun.z / sun.y;
  const tex = paint(n, n, (g) => {
    g.fillStyle = '#fff'; g.fillRect(0, 0, n, n);
    g.scale(n / WIDTH, n / WIDTH); g.translate(PAD, PAD);
    g.fillStyle = '#595959';
    for (const { x, z, ry, sx, sy, sz } of buildings) {
      const c = Math.cos(ry), s = Math.sin(ry);
      g.save(); g.translate(x, z); g.rotate(-ry);
      // 取背光的兩個面，從牆腳連到屋頂投影。重疊區只著色一次。
      const u = (dx * c - dz * s) * sy, v = (dx * s + dz * c) * sy;
      const a = Math.sign(u) * sx / 2, b = Math.sign(v) * sz / 2;
      g.beginPath(); g.moveTo(-a, b); g.lineTo(a, b); g.lineTo(a, -b);
      g.lineTo(a + u, -b + v); g.lineTo(a + u, b + v); g.lineTo(-a + u, b + v);
      g.fill(); g.restore();
    }
    g.globalCompositeOperation = 'darken';
    g.fillStyle = '#797979';
    for (const t of crowns) {
      g.beginPath(); g.ellipse(t.x + t.y * dx, t.z + t.y * dz, t.sx * 1.1, t.sz, t.ry, 0, 2 * Math.PI); g.fill();
    }
    for (const { half, s } of stops) {
      const p = half.P(s, half.type.half + 2.3), w = warp(p.x, p.z);
      g.save(); g.translate(w.x + 2.8 * dx, w.z + 2.8 * dz); g.rotate(-warpH(p.x, p.z, Math.atan2(p.tx, p.tz)));
      g.fillRect(-0.95, -2.2, 1.9, 4.4); g.restore();
    }
    g.strokeStyle = '#363636'; g.lineWidth = 1.6;
    for (const { x, z, ry, sx, sz } of buildings) {
      g.save(); g.translate(x, z); g.rotate(-ry); g.strokeRect(-sx / 2, -sz / 2, sx, sz); g.restore();
    }
    // 圖外的地面會一直取邊緣像素。四邊留白，樹影才不會拉成長條蓋到東側道路。
    g.globalCompositeOperation = 'source-over';
    g.strokeStyle = '#fff'; g.lineWidth = 12; g.strokeRect(-PAD, -PAD, WIDTH, WIDTH);
  });
  tex.colorSpace = THREE.NoColorSpace; tex.channel = 1;
  if (redOnly) tex.format = THREE.RedFormat;   // WebGL 2：陰影只讀 R，896² 含 mipmap 約 1 MiB
  return tex;
}

// 同一個平面沿用各種車長；短邊的漸層較窄，輪胎旁才看得到接地暗部。
export const vehicleShade = new THREE.MeshBasicMaterial({
  map: paint(64, 128, (g) => {
    const image = g.createImageData(64, 128);
    for (let y = 0; y < 128; y++) for (let x = 0; x < 64; x++) {
      const r = Math.hypot(Math.max(0, Math.abs(x - 31.5) - 15) / 16, Math.max(0, Math.abs(y - 63.5) - 46) / 17);
      image.data[(y * 64 + x) * 4 + 3] = 255 * Math.max(0, 1 - r * r);
    }
    g.putImageData(image, 0, 0);
  }),
  transparent: true, depthWrite: false, opacity: 0.46,
});
export const vehicleShadeInst = vehicleShade.clone();   // 只分開實例與一般網格的著色器快取，貼圖共用

// 共用枝葉貼圖。小葉群沿枝梢散開，外緣留空隙，避免整片不透明輪廓。
export const foliage = cachedPaint('foliage', 256, 256, g => {
  const random = noise(317);
  for (let j=0;j<48;j++) {
    const a = j*2.4, d = Math.sqrt(random())*102;
    const x = 128+d*Math.cos(a), y = 128+d*Math.sin(a);
    for (let i=0;i<68;i++) {
      const t = random()*Math.PI*2, l = Math.sqrt(random())*25;
      const v = Math.floor(142+random()*112);
      g.fillStyle = 'rgb('+v+','+v+','+v+')';
      g.beginPath();
      g.ellipse(x+l*Math.cos(t),y+l*Math.sin(t),4.5+random()*6.5,2.3+random()*2.2,t+.4,0,Math.PI*2);
      g.fill();
    }
  }
});
foliage.anisotropy = 1;

export function canopy(kind) {
  // 葉叢在三維空間分層，方向固定，從車外與後照鏡看都不隨鏡頭轉向。
  const random = noise(730+kind), geo = new THREE.BufferGeometry();
  const pos = [], uv = [], colors = [], color = new THREE.Color();
  const low = new THREE.Color([0x173d27,0x1e4220,0x11392e][kind]);
  const high = new THREE.Color([0x8bb452,0xa5be58,0x63a66a][kind]);
  for (let i=0;i<22;i++) {
    const a = i*2.4, d = Math.sqrt(random()), t = a+random()*2;
    const x = Math.cos(a)*d, z = Math.sin(a)*d*.88;
    const y = .47-.73*d*d+.48*(random()-.5)+.13*Math.sin(3*a);
    const w = (.45+.28*random())*1.28, h = (.28+.2*random())*1.28, tilt = random()*2.8-1.4;
    const u = new THREE.Vector3(Math.cos(t),0,Math.sin(t)).multiplyScalar(w);
    const v = new THREE.Vector3(-Math.sin(t)*Math.sin(tilt),Math.cos(tilt),Math.cos(t)*Math.sin(tilt)).multiplyScalar(h);
    const shade = random()*.22;
    for (const [s,b] of [[-1,-1],[1,-1],[1,1],[-1,-1],[1,1],[-1,1]]) {
      const py = Math.max(-1,y+b*v.y);
      pos.push(x+s*u.x+b*v.x,py,z+s*u.z+b*v.z);
      uv.push((1+s)/2,(1+b)/2);
      color.copy(low).lerp(high,Math.max(0,Math.min(1,.31+.65*py+shade)));
      colors.push(color.r,color.g,color.b);
    }
  }
  geo.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));
  geo.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));
  geo.setAttribute('color',new THREE.Float32BufferAttribute(colors,3));
  return geo;
}

// 從主幹上緣往外分岔，分枝只伸入樹冠範圍。
export function branches() {
  const points = [];
  for (let i=0;i<6;i++) {
    const a = i*2.4, end = new THREE.Vector3(.74*Math.cos(a),.16+.15*Math.sin(3*a),.64*Math.sin(a));
    const start = new THREE.Vector3(0,-.89+.08*i,0), dir = end.clone().sub(start);
    const g = new THREE.CylinderGeometry(.02,.062,dir.length(),4,1,true);
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0,1,0),dir.normalize()));
    const mid = start.lerp(end,.5);
    g.translate(mid.x,mid.y,mid.z);
    points.push(...g.toNonIndexed().attributes.position.array);
    g.dispose();
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position',new THREE.Float32BufferAttribute(points,3));
  geo.computeVertexNormals();
  return geo;
}

// 單次繪製的鏡頭環繞雨絲系統：頂點著色器自動循環下落並剔除公車車廂內部的雨滴，零每幀 CPU 與 VBO 開銷
export function createRainSystem(count = 720) {
  const BOX_XZ = 34, BOX_Y = 16;
  const rnd = noise(941);
  const pos = new Float32Array(count * 4 * 3);
  const side = new Float32Array(count * 4 * 2);
  const idx = new Uint16Array(count * 6);
  for (let i = 0; i < count; i++) {
    const x = (rnd() - 0.5) * BOX_XZ;
    const y = (rnd() - 0.5) * BOX_Y;
    const z = (rnd() - 0.5) * BOX_XZ;
    const speedScale = 0.82 + rnd() * 0.36;
    const corners = [[-1, 0], [1, 0], [1, 1], [-1, 1]];
    for (let k = 0; k < 4; k++) {
      const v = i * 4 + k;
      pos[v * 3] = x; pos[v * 3 + 1] = y; pos[v * 3 + 2] = z;
      side[v * 2] = corners[k][0] * speedScale;
      side[v * 2 + 1] = corners[k][1];
    }
    const b = i * 4, t = i * 6;
    idx[t] = b; idx[t + 1] = b + 1; idx[t + 2] = b + 2;
    idx[t + 3] = b; idx[t + 4] = b + 2; idx[t + 5] = b + 3;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aDrop', new THREE.BufferAttribute(side, 2));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  const uniforms = {
    uTime: { value: 0 },
    uCamPos: { value: new THREE.Vector3() },
    uBusPose: { value: new THREE.Vector4(0, 0, 0, 1) },
    uBusBox: { value: new THREE.Vector4(1.27, 3.45, -3.35, 8.75) },
    uBusY: { value: 0 },
    uRainColor: { value: new THREE.Color(0xcad9e6) },
    uRainAlpha: { value: 0.32 },
    uWind: { value: new THREE.Vector2(1.4, 0.8) },
  };
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
    uniforms,
    vertexShader: `
      attribute vec2 aDrop;
      uniform float uTime;
      uniform vec3 uCamPos;
      uniform vec4 uBusPose;
      uniform vec4 uBusBox;
      uniform float uBusY;
      uniform vec2 uWind;
      varying float vFade;
      varying float vTip;
      void main() {
        float spd = 15.5 * abs(aDrop.x);
        vec3 box = vec3(${BOX_XZ.toFixed(1)}, ${BOX_Y.toFixed(1)}, ${BOX_XZ.toFixed(1)});
        vec3 p = position + vec3(uWind.x * uTime, -spd * uTime, uWind.y * uTime) - uCamPos;
        p = mod(p + box * 0.5, box) - box * 0.5 + uCamPos;
        vec2 rel = p.xz - uBusPose.xy;
        float lx = rel.x * uBusPose.w - rel.y * uBusPose.z;
        float lz = rel.x * uBusPose.z + rel.y * uBusPose.w;
        if (abs(lx) < uBusBox.x && lz > uBusBox.z && lz < uBusBox.w && p.y > uBusY - 0.1 && p.y < uBusY + uBusBox.y) {
          gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
          vFade = 0.0; vTip = 0.0;
          return;
        }
        float dist = length(p.xz - uCamPos.xz);
        vFade = smoothstep(0.6, 2.2, dist) * (1.0 - smoothstep(12.0, ${(BOX_XZ * 0.49).toFixed(1)}, dist));
        vTip = aDrop.y;
        float len = 0.52 + 0.14 * abs(aDrop.x);
        vec3 topOffset = vec3(-uWind.x * 0.032, len, -uWind.y * 0.032) * aDrop.y;
        vec3 wp = p + topOffset;
        vec3 toCam = normalize(uCamPos - wp);
        vec3 right = normalize(cross(vec3(0.0, 1.0, 0.0), toCam));
        wp += right * (sign(aDrop.x) * 0.0085);
        gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
      }`,
    fragmentShader: `
      uniform vec3 uRainColor;
      uniform float uRainAlpha;
      varying float vFade;
      varying float vTip;
      void main() {
        float a = vFade * uRainAlpha * sin(vTip * 3.14159);
        if (a < 0.01) discard;
        gl_FragColor = vec4(uRainColor, a);
      }`,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'rainStreaks';
  mesh.userData.perfCat = '天氣';
  mesh.frustumCulled = false;
  mesh.renderOrder = 6;
  mesh.visible = false;
  return {
    mesh,
    setStyle(tod) {
      if (tod === 'night') { uniforms.uRainColor.value.setHex(0x8fa8c4); uniforms.uRainAlpha.value = 0.28; }
      else if (tod === 'dusk') { uniforms.uRainColor.value.setHex(0xcab6aa); uniforms.uRainAlpha.value = 0.30; }
      else { uniforms.uRainColor.value.setHex(0xcfdde8); uniforms.uRainAlpha.value = 0.34; }
    },
    update(cam, bus, dims, time, active) {
      mesh.visible = active;
      if (!active) return;
      const sn = Math.sin(bus.h), cs = Math.cos(bus.h);
      uniforms.uTime.value = time;
      uniforms.uCamPos.value.copy(cam.position);
      uniforms.uBusPose.value.set(bus.x, bus.z, sn, cs);
      uniforms.uBusBox.value.set(1.27, 3.48, dims.zr - 0.05, dims.zf + 0.08);
      uniforms.uBusY.value = bus.viewY ?? bus.y ?? 0;
      uniforms.uWind.value.set(1.3 - sn * bus.v * 0.35, 0.7 - cs * bus.v * 0.35);
    },
  };
}