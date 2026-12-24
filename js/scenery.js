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

const skyEnv = {
  skyTint: { value: new THREE.Color(1, 1, 1) },
  horizonTint: { value: new THREE.Color(1, 1, 1) },
  night: { value: 0 },
  stars: { value: 0 },
};
export function setSkyEnv(skyTint, horizonTint, night, stars) {
  skyEnv.skyTint.value.setRGB(skyTint[0], skyTint[1], skyTint[2]);
  skyEnv.horizonTint.value.setRGB(horizonTint[0], horizonTint[1], horizonTint[2]);
  skyEnv.night.value = night;
  skyEnv.stars.value = stars;
}

export function skyDome() {
  const W = 2048, H = 256, horizon = 236, random = noise(81);
  const map = paint(W, H, (g) => {
    const sky = g.createLinearGradient(0, 0, 0, horizon);
    sky.addColorStop(0, '#438fce'); sky.addColorStop(0.6, '#84c5ee'); sky.addColorStop(1, '#f3f2e6');
    g.fillStyle = sky; g.fillRect(0, 0, W, H);
    // 一排高低錯落的積雲。左右留出同色天空，接縫隨鏡頭轉動也看不到。
    for (let x = 106; x < W - 110; x += 135 + random() * 165) {
      const y = 94 + random() * 90, r = 16 + random() * 22;
      const cloud = g.createLinearGradient(0, y - r, 0, y + r * 0.4);
      cloud.addColorStop(0, '#fffffff2'); cloud.addColorStop(0.65, '#f3f8fcdd'); cloud.addColorStop(1, '#d8e9f500');
      g.fillStyle = cloud;
      g.beginPath();
      for (let j = -4; j <= 4; j++) {
        const a = r * (1 - 0.15 * Math.abs(j)) * (0.55 + 0.5 * random());
        const cx = x + j * r * 0.55, cy = y + r * 0.15 * Math.sin(j * 1.8 + x);
        g.moveTo(cx + a, cy); g.ellipse(cx, cy, a, a * 0.86, 0, 0, Math.PI * 2);
      }
      g.fill();
    }
    // 週期性的三層山稜，南面河谷較開闊。山腳接薄霧和遠方市區。
    ['#b3cbd9', '#97b7ca', '#80a6b6'].forEach((top, i) => {
      const fill = g.createLinearGradient(0, 177 + i * 14, 0, horizon);
      fill.addColorStop(0, top); fill.addColorStop(1, '#d4e2e6');
      g.fillStyle = fill; g.beginPath(); g.moveTo(0, H);
      for (let x = 0; x <= W; x += 4) {
        const t = 2 * Math.PI * x / W;
        const slope = 14 * Math.sin(3 * t + i) + 7 * Math.cos(11 * t - i) + 4 * Math.sin(27 * t + i) + 2 * Math.cos(55 * t);
        g.lineTo(x, horizon - (45 - 14 * i + slope) * (0.8 + 0.24 * Math.cos(2 * t)) + (random() - 0.5) * 2);
      }
      g.lineTo(W, H); g.fill();
    });
    for (let x = 8; x < W - 16; x += 4 + random() * 6) {
      const a = Math.cos(x / 52) + 0.5 * Math.sin(x / 18);
      if (a < -0.45) continue;
      const h = 4 + (a + 0.45) * (2 + random() * 9), w = 3 + random() * 9;
      g.fillStyle = random() > 0.5 ? '#9eb8c6' : '#b0c7d0';
      g.fillRect(x, horizon - h, w, h + 2); g.fillRect(x + 1, horizon - h - 2, w * 0.42, 3);
    }
    const haze = g.createLinearGradient(0, horizon - 14, 0, horizon + 4);
    haze.addColorStop(0, '#d4e2e600'); haze.addColorStop(1, '#d4e2e6');
    g.fillStyle = haze; g.fillRect(0, horizon - 14, W, H);
  });
  map.wrapS = THREE.RepeatWrapping;
  const geo = new THREE.SphereGeometry(1, 64, 16);
  const { position, uv } = geo.attributes;
  for (let i = 0; i < uv.count; i++) uv.setY(i, (H - horizon + position.getY(i) * W / (2 * Math.PI)) / H);
  // 只套旋轉，深度固定在裁切面最遠端。最後才填沒有被建物擋住的天空，鏡頭 far 不影響山景。
  const sky = new THREE.Mesh(geo, new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false,
    uniforms: {
      panorama: { value: map },
      uSkyTint: skyEnv.skyTint,
      uHorizonTint: skyEnv.horizonTint,
      uNight: skyEnv.night,
      uStars: skyEnv.stars,
    },
    vertexShader: `varying vec2 vUv; varying vec3 vDir;
      void main() {
        vUv = uv;
        vDir = normalize(position);
        gl_Position = (projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0)).xyww;
      }`,
    fragmentShader: `uniform sampler2D panorama; uniform vec3 uSkyTint; uniform vec3 uHorizonTint; uniform float uNight; uniform float uStars;
      varying vec2 vUv; varying vec3 vDir;
      void main() {
        vec4 c = texture2D(panorama, vUv);
        float h = clamp(vDir.y * 3.2, 0.0, 1.0);
        vec3 tint = mix(uHorizonTint, uSkyTint, smoothstep(0.0, 0.85, h));
        c.rgb *= tint;
        if (uNight > 0.01) {
          c.rgb = mix(c.rgb, mix(vec3(0.055, 0.08, 0.14), vec3(0.02, 0.035, 0.08), h), uNight * 0.55);
        }
        if (uStars > 0.01 && vDir.y > 0.12) {
          vec2 cell = floor(vec2(atan(vDir.x, vDir.z) * 48.0, vDir.y * 96.0));
          float rnd = fract(sin(dot(cell, vec2(127.1, 311.7))) * 43758.5453);
          if (rnd > 0.992) {
            float twinkle = (rnd - 0.992) * 125.0 * smoothstep(0.12, 0.35, vDir.y);
            c.rgb += vec3(0.75, 0.82, 0.95) * twinkle * uStars;
          }
        }
        gl_FragColor = c;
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

// 地面用預烘焙的基本材質。直接在原有地表計算兩道光斑，坡道與鏡面共用車頭座標。
const beamPose = new THREE.Vector4(), beamMode = { value: 0 }, beamBoost = { value: 1.0 }, roadWet = { value: 0.0 };
export function setRoadEnv(boost, wet) {
  beamBoost.value = boost;
  roadWet.value = wet;
}
export function setRoadBeams(bus, front) {
  beamMode.value = bus.headlights;
  if (!bus.headlights) return;
  const x = Math.sin(bus.h), z = Math.cos(bus.h);
  beamPose.set(bus.x + front*x, bus.z + front*z, x, z);
}

export function roadMaterial(material) {
  material.onBeforeCompile = shader => {
    shader.uniforms.beamPose = { value: beamPose };
    shader.uniforms.beamMode = beamMode;
    shader.uniforms.beamBoost = beamBoost;
    shader.uniforms.roadWet = roadWet;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        uniform vec4 beamPose;
        varying vec2 vBeam;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vec2 delta = (modelMatrix * vec4(position,1.0)).xz - beamPose.xy;
        vBeam = vec2(dot(delta,vec2(beamPose.w,-beamPose.z)), dot(delta,beamPose.zw));`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform float beamMode;
        uniform float beamBoost;
        uniform float roadWet;
        varying vec2 vBeam;`)
      .replace('#include <opaque_fragment>', `
        if (roadWet > 0.01) {
          outgoingLight *= (1.0 - 0.14 * roadWet);
        }
        float ahead = vBeam.y;
        if (beamMode > 0.5 && ahead > 0.0 && ahead < 68.0) {
          float lat = abs(vBeam.x);
          float wetMul = 1.0 + 0.35 * roadWet;
          float low = (1.0 - smoothstep(1.15 + ahead*0.14, 2.3 + ahead*0.38, lat))
                    * smoothstep(0.1, 2.8, ahead) * (1.0 - smoothstep(12.0, 34.0, ahead));
          outgoingLight += vec3(0.036,0.032,0.022) * low * beamBoost * wetMul;
          if (beamMode > 1.5) {
            float high = (1.0 - smoothstep(1.0 + ahead*0.10, 2.2 + ahead*0.26, lat))
                       * smoothstep(2.5, 11.0, ahead) * (1.0 - smoothstep(24.0, 68.0, ahead));
            outgoingLight += vec3(0.044,0.048,0.054) * high * beamBoost * wetMul;
          }
        }
        #include <opaque_fragment>`);
  };
  material.customProgramCacheKey = () => 'roadBeams';
  return material;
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