// 時段、雨勢與路燈。靜態城市使用烘焙日照，動態物件使用半球光與平行光。
import * as T from '../lib/three.module.min.js';
import { bus, app } from './state.js';
import { warp, DEPOT } from './config.js';
import { HALVES, curbLat, offRoad } from './roadnet.js';
import { hillY, ridge, ridgeWidth, ridgeEnd } from './hill.js';

export const skyTint = { value: new T.Color() }, lampPower = { value: 0 };
export const lightMap = { value: null };
const presets = {
  day:   [0xffffff, 0xffffff, 0xd4e2e6, 1, 1],
  rainy: [0xb9c9d9, 0xb7c2cb, 0xa6b7c4, 0.93, 0.32],
  dusk:  [0xd79b86, 0xffab89, 0xbd8c89, 0.76, 0.31],
  night: [0x657da5, 0x24345a, 0x273552, 0.51, 0.07],
};
const surfaces = new Map();
export function rememberDaylight(meshes) {
  for (const { material: m } of meshes) {
    if (m?.isMeshBasicMaterial && !surfaces.has(m)) surfaces.set(m, m.color.clone());
  }
}

let bulbs, rain;
export function setWeather(scene, hemi, sun, options, school) {
  const period = school ? 'day' : options?.period ?? 'day', wet = !!options?.rain;
  const dark = period !== 'day';
  app.environment = { period, rain: wet, lights: dark || wet };
  const [base, sky, fog, ambient, direct] = presets[wet && !dark ? 'rainy' : period];
  const tint = new T.Color(base);
  skyTint.value.setHex(sky);
  scene.fog.color.setHex(fog);
  if (wet && dark) {
    const cloud = new T.Color(0x8295ac);
    skyTint.value.lerp(cloud, .16);
    scene.fog.color.lerp(cloud, .16);
    tint.lerp(cloud, .2);
  }
  scene.fog.near = wet ? 65 : 160;
  scene.fog.far = wet ? 340 : 520;
  hemi.intensity = 1.55 * ambient;
  sun.intensity = 1.9 * direct;
  sun.color.setHex(period === 'dusk' ? 0xffb481 : 0xffefd9);
  for (const [m, original] of surfaces) m.color.copy(original).multiply(tint);
  lampPower.value = dark ? 1 : 0;
  bulbs.color.setHex(dark ? 0xffedb4 : 0xadb4bc);
  if (wet && !rain) {
    rain = makeRain();
    scene.add(rain);
  }
  if (rain) rain.visible = wet;
  if (drops) {
    drops.visible = false;
    drops.geometry.attributes.cleared.array.fill(-10);
    drops.geometry.attributes.cleared.needsUpdate = true;
  }
}

// 只建一批燈桿、橫臂與燈殼。路面照度存成單通道貼圖，不為每支路燈跑逐像素光源。
export function buildStreetlights(obstacles, instanced, unit, webgl2) {
  const poles = [], heads = [], size = 1024, pixels = new Uint8Array(size * size);
  function place(x, z, ax, az) {
    if (Math.abs(x - DEPOT.xc) < DEPOT.gateHalf + DEPOT.ramp + 1 && Math.abs(z - DEPOT.z0) < 8) return;
    for (const o of obstacles) {
      const clearance = o.name === '撞到路燈' ? 14 : o.tree ? 2 : o.rail ? .45 : o.r + 1;
      if (Math.abs(x - o.x) < clearance && (x-o.x)**2 + (z-o.z)**2 < clearance**2) return;
    }
    const p = warp(x,z), a = warp(ax,az), y = hillY(x,z);
    const ry = Math.atan2(a.x-p.x,a.z-p.z), length = Math.hypot(a.x-p.x,a.z-p.z);
    obstacles.push({ x, z, r: .14, name: '撞到路燈' });
    poles.push({ ...p, y:y+3.8, sx:.2, sy:7.6, sz:.2 },
      { ...p, y:y+.4, sx:.28, sy:.8, sz:.28 },
      { x:(p.x+a.x)/2, z:(p.z+a.z)/2, y:y+7.52, sx:.13, sy:.15, sz:length, ry },
      { ...a, y:y+7.46, sx:.55, sy:.21, sz:1.32, ry });
    heads.push({ ...a, y:y+7.31, sx:.48, sy:.1, sz:1.2, ry });
    const u = a.x + 64, v = a.z + 64;
    for (let j=Math.max(0,Math.floor(v-13)); j<=v+13 && j<size; j++)
      for (let i=Math.max(0,Math.floor(u-13)); i<=u+13 && i<size; i++) {
        const f = Math.max(0, 1 - ((i-u)**2+(j-v)**2)/169);
        pixels[j*size+i] = Math.max(pixels[j*size+i], 255*f*f);
      }
  }
  for (const h of HALVES) {
    const n = Math.ceil((h.sOut-h.sIn-22)/42);
    for (let i=0; i<n; i++) {
      const s = h.sIn + (i+.5)*(h.sOut-h.sIn)/n, lat = curbLat(h,s);
      const p = h.P(s,lat+.96), a = h.P(s,lat-2.6);
      if (offRoad(p.x,p.z) > .55) place(p.x,p.z,a.x,a.z);
    }
  }
  for (let s=17; s<ridgeEnd; s+=30) place(...ridge(s,-ridgeWidth(s)-1.12), ...ridge(s,-1.45));
  const meshes = instanced(unit, new T.MeshLambertMaterial({color:0x677482}), poles);
  bulbs = new T.MeshBasicMaterial();
  meshes.push(...instanced(unit, bulbs, heads));
  const map = new T.DataTexture(pixels,size,size,webgl2 ? T.RedFormat : T.LuminanceFormat);
  map.minFilter = map.magFilter = T.LinearFilter;
  map.needsUpdate = true;
  lightMap.value = map;
  return meshes;
}

// 雨絲以世界座標循環，移動鏡頭時不跟著轉。車內留空。
// 固定雨絲與水滴的位置，避免換天氣改變車流與行人的亂數序列。
let rainSeed = 33;
function rainRandom() {
  rainSeed = (Math.imul(1664525, rainSeed) + 1013904223) >>> 0;
  return rainSeed / 4294967296;
}
function makeRain() {
  const positions = new Float32Array(1800*6);
  for (let i=0; i<positions.length; i+=6) {
    const x = rainRandom()*48, y = rainRandom()*16, z = rainRandom()*48;
    positions.set([x,y,z,x+48,y,z],i);
  }
  const geo = new T.BufferGeometry();
  geo.setAttribute('position',new T.BufferAttribute(positions,3));
  const mat = new T.ShaderMaterial({
    transparent:true, depthWrite:false,
    uniforms:{ center:{value:new T.Vector3()}, clock:{value:0}, forward:{value:new T.Vector2()} },
    vertexShader:`uniform vec3 center; uniform float clock; uniform vec2 forward;
      varying float fade;
      void main(){
        vec3 p = position;
        float tip = step(48.,p.x);
        p.x -= tip*48.;
        vec3 segment = tip*vec3(.035,.32,0.);
        vec3 span = vec3(48.,16.,48.);
        p = mod(p-center-vec3(1.3,12.,0.)*clock,span)-span*.5;
        float side = abs(dot(p.xz,vec2(forward.y,-forward.x)));
        fade = (1.-smoothstep(14.,24.,length(p.xz)))*step(-1.,p.y);
        if(side<1.32 && abs(dot(p.xz,forward))<6.2) fade = 0.;
        gl_Position = projectionMatrix*viewMatrix*vec4(center+p+segment,1.);
      }`,
    fragmentShader:`varying float fade;
      void main(){gl_FragColor=vec4(.79,.89,1.,.36*fade);}`
  });
  const lines = new T.LineSegments(geo,mat);
  lines.frustumCulled = false;
  lines.renderOrder = 1;
  return lines;
}
// 前擋水滴。依 bus-detail.js 的刷片位置與平行連桿，記錄每顆水滴被掃過的時間。
let drops;
function makeDrops() {
  const geo = new T.BufferGeometry(), xyz = [], clear = [];
  for (let i=0; i<680; i++) {
    xyz.push(rainRandom()*2.22-1.11, 1.51+rainRandom()*1.16, 0);
    clear.push(-10);
  }
  geo.setAttribute('position',new T.Float32BufferAttribute(xyz,3));
  geo.setAttribute('cleared',new T.Float32BufferAttribute(clear,1).setUsage(T.DynamicDrawUsage));
  const mat = new T.ShaderMaterial({
    uniforms:{ clock:{value:0} }, transparent:true, depthWrite:false,
    vertexShader:`attribute float cleared; uniform float clock; varying float alpha;
      void main() {
        float seed = fract(position.x*141.7);
        alpha = smoothstep(.05, .6+seed*3., clock-cleared)*fract(seed+.23*clock);
        gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.);
        gl_PointSize = (2.5+seed*4.)/max(.5,gl_Position.w);
      }`,
    fragmentShader:`varying float alpha;
      void main() {
        vec2 p = gl_PointCoord-.5;
        float d = length(p*vec2(1.18,1.));
        gl_FragColor = vec4(vec3(.6+p.y),alpha*smoothstep(.17,.38,d)*(1.-smoothstep(.38,.5,d)));
      }`,
  });
  const points = new T.Points(geo,mat);
  points.renderOrder = 3;
  return points;
}
function updateDrops(rig, zf) {
  drops ??= makeDrops();
  if (drops.parent !== rig.ext) rig.ext.add(drops);
  drops.position.z = zf+.024;
  drops.visible = app.camMode === 0;
  drops.material.uniforms.clock.value = app.time;
  if (!(bus.wiper || bus.wiperT)) return;
  const {position, cleared} = drops.geometry.attributes;
  const phase = (1-Math.cos(bus.wiperT*2*Math.PI))/2;
  const angle = phase*(app.school ? 1.12 : 1.48), c=Math.cos(angle), s=Math.sin(angle);
  for (let i=0; i<position.count; i++) {
    const x=Math.abs(position.getX(i)), y=position.getY(i);
    if (app.school) {
      const dx=x-(.827-.52*c+.579*s), dy=y-(1.431+.52*s+.579*c);
      if (Math.abs(dx)<.12 && dy>-.41 && dy<.68) cleared.setX(i,app.time);
    } else {
      const dx=1.03-x, dy=y-1.425, along=dx*c+dy*s;
      if (along>.06 && along<1 && Math.abs(dy*c-dx*s-.18)<.12) cleared.setX(i,app.time);
    }
  }
  cleared.needsUpdate = true;
}
export function updateRain({mid, zf}, rig) {
  if (!rain?.visible) return;
  updateDrops(rig, zf);
  const u = rain.material.uniforms, x = Math.sin(bus.h), z = Math.cos(bus.h);
  u.center.value.set(bus.x+mid*x,bus.y+1,bus.z+mid*z);
  u.forward.value.set(x,z);
  u.clock.value = app.time;
}