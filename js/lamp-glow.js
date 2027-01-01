// 柔光面片與燈具一起做深度測試，不照亮牆後的物件，也不需要全螢幕後製。
import * as T from '../lib/three.module.min.js';
import { envGlow, envVisor } from './environment.js';

// 預烘焙徑向衰減查表，取代 fragment shader 每像素 exp() 運算。
const glowLutData = new Uint8Array(64 * 4);
for (let i = 0; i < 64; i++) {
  const d = i / 63, a = Math.max(0, 1 - d);
  const v = Math.round(255 * Math.min(1, a * a * (.25 + .64 * Math.exp(-7 * d))));
  glowLutData[i * 4] = glowLutData[i * 4 + 1] = glowLutData[i * 4 + 2] = glowLutData[i * 4 + 3] = v;
}
const glowLut = new T.DataTexture(glowLutData, 64, 1, T.RGBAFormat);
glowLut.minFilter = glowLut.magFilter = T.LinearFilter;
glowLut.needsUpdate = true;

// 號誌：帽簷擋住往旁邊的光。柔光面片放在帽簷開口（VISOR_Z，燈面前方），不可放回燈面：面片比帽簷大，斜看會從罩子根部外側露出來，像縫隙漏光。
// 離正面約 10 度開始變淡，21 度以上不畫
const VISOR_Z = '.53';
const VISOR_FADE = `vec3 axis=normalize(mat3(modelViewMatrix)*instanceMatrix[2].xyz);
          vPower*=smoothstep(.93,.985,dot(axis,normalize(-(modelViewMatrix*instanceMatrix[3]).xyz)));`;
const glowMeshes = [];
let glowGlobalOn = true;
let sharedGlow = null, sharedModeAttr = null, sharedMax = 0, sharedDirty = false;
// 號誌在前、車燈在後。車燈每格移動時可沿用整段號誌。
let signalDirty = true, signalCount = 0;
const sharedSlots = [
  { mat: null, col: null, count: 0, mode: 0 },
  { mat: null, col: null, count: 0, mode: 1 },
];

export function initSharedGlow(scene, max = 3072) {
  if (sharedGlow) return sharedGlow;
  const mat = new T.ShaderMaterial({
    transparent: true, blending: T.AdditiveBlending, depthWrite: false,
    side: T.FrontSide,
    uniforms: { glowLut: { value: glowLut }, envGlow },
    vertexShader: `
      uniform float envGlow;
      attribute float aGlowMode;
      varying vec2 vRadial;
      varying vec3 vLight;
      varying float vPower;
      void main(){
        vRadial=uv*2.-1.;
        vLight=instanceColor;
        float level=max(vLight.r,max(vLight.g,vLight.b));
        vPower=smoothstep(.36,.95,level);
        if(vPower==0.){ gl_Position=vec4(2.,2.,2.,1.); return; }
        vec4 p;
        if(aGlowMode>.5){
          // 天色越暗光暈越大越亮；白天 envGlow 為 0，維持原樣
          vPower*=mix(.32,.8,envGlow);
          p=modelViewMatrix*instanceMatrix[3];
          p.xy+=position.xy*clamp(length(instanceMatrix[0])*.62,.085,.19)*(1.+1.1*envGlow)*(level>1.2 ? 1.+1.2*envGlow : 1.);   // 亮度超過 1.2 的是頭燈
          p.z+=.025;
        }else{
          ${VISOR_FADE}
          if(vPower==0.){ gl_Position=vec4(2.,2.,2.,1.); return; }
          p=modelViewMatrix*instanceMatrix*vec4(position.xy*(2.0+.7*envGlow),${VISOR_Z},1.);
        }
        gl_Position=projectionMatrix*p;
      }`,
    fragmentShader: `
      uniform sampler2D glowLut;
      varying vec2 vRadial;
      varying vec3 vLight;
      varying float vPower;
      void main(){
        float d=dot(vRadial,vRadial);
        if(d>=1.0) discard;
        float falloff=texture2D(glowLut,vec2(d,.5)).a;
        gl_FragColor=vec4(vLight,vPower*falloff);
        #include <colorspace_fragment>
      }`
  });
  mat.forceSinglePass = true;
  const geo = new T.PlaneGeometry(2, 2);
  sharedModeAttr = new T.InstancedBufferAttribute(new Float32Array(max), 1).setUsage(T.DynamicDrawUsage);
  geo.setAttribute('aGlowMode', sharedModeAttr);
  sharedGlow = new T.InstancedMesh(geo, mat, max);
  sharedGlow.name = 'lampGlow';
  sharedGlow.userData.perfCat = '號誌';
  sharedGlow.frustumCulled = false;
  sharedGlow.renderOrder = 3;
  sharedGlow.count = 0;
  sharedGlow.visible = false;
  sharedGlow.instanceMatrix.setUsage(T.DynamicDrawUsage);
  sharedGlow.instanceColor = new T.InstancedBufferAttribute(new Float32Array(max * 3), 3).setUsage(T.DynamicDrawUsage);
  sharedGlow.updateMatrixWorld(true);
  sharedGlow.matrixAutoUpdate = false;
  sharedMax = max;
  scene.add(sharedGlow);
  return sharedGlow;
}

export function setSharedGlowSource(slot, matArr, colArr, count, mode, dirty = true) {
  const s = sharedSlots[slot];
  if (!s) return;
  const c = count | 0;
  if (!dirty && s.mat === matArr && s.col === colArr && s.count === c && s.mode === mode) return;
  if (c === 0 && s.count === 0) return;
  s.mat = matArr; s.col = colArr; s.count = c; s.mode = mode;
  if (slot === 0) signalDirty = true;
  sharedDirty = true;
}

function flushSharedGlow() {
  if (!sharedGlow || !sharedDirty) return;
  sharedDirty = false;
  const dMat = sharedGlow.instanceMatrix.array, dCol = sharedGlow.instanceColor.array, dMod = sharedModeAttr.array;
  const start = signalDirty ? 0 : signalCount;
  let n = start;
  let colorStart = sharedMax, colorEnd = 0, modeStart = sharedMax, modeEnd = 0;
  if (signalDirty) signalCount = 0;
  for (let si = signalDirty ? 0 : 1; si < sharedSlots.length; si++) {
    const s = sharedSlots[si];
    if (!s.count || !s.mat || !s.col) continue;
    const sm = s.mat, sc = s.col, cnt = s.count, mode = s.mode;
    for (let i = 0; i < cnt && n < sharedMax; i++) {
      const c3 = i * 3;
      const r = sc[c3], g = sc[c3 + 1], b = sc[c3 + 2];
      if (r <= 0.36 && g <= 0.36 && b <= 0.36) continue;
      const m16 = i * 16, dm = n * 16, dc = n * 3;
      for (let k = 0; k < 16; k++) dMat[dm + k] = sm[m16 + k];
      // 移動通常只改矩陣。顏色或光源類別真的變動時才更新該段。
      if (dCol[dc] !== r || dCol[dc + 1] !== g || dCol[dc + 2] !== b) {
        dCol[dc] = r; dCol[dc + 1] = g; dCol[dc + 2] = b;
        if (n < colorStart) colorStart = n;
        colorEnd = n + 1;
      }
      if (dMod[n] !== mode) {
        dMod[n] = mode;
        if (n < modeStart) modeStart = n;
        modeEnd = n + 1;
      }
      n++;
    }
    if (si === 0) signalCount = n;
  }
  signalDirty = false;
  sharedGlow.count = n;
  if (n > start) {
    uploadGlow(sharedGlow.instanceMatrix, start, n);
    if (colorEnd) uploadGlow(sharedGlow.instanceColor, colorStart, colorEnd);
    if (modeEnd) uploadGlow(sharedModeAttr, modeStart, modeEnd);
  }
}

function uploadGlow(attr, start, end) {
  // 尚未繪製的批次也要保留，包含暫時縮到 count 之外、之後可能再用的尾段。
  const pending = attr.updateRanges[0];
  const offset = Math.min(start * attr.itemSize, pending?.start ?? Infinity);
  const limit = Math.max(end * attr.itemSize, pending ? pending.start + pending.count : 0);
  attr.clearUpdateRanges();
  attr.addUpdateRange(offset, limit - offset);
  attr.needsUpdate = true;
}

export function setGlowVisible(on) {
  glowGlobalOn = on;
  for (let i = 0; i < glowMeshes.length; i++) {
    const m = glowMeshes[i];
    m.visible = on && !m.userData._driverHidden && m.userData._lit !== false;
  }
  if (sharedGlow) {
    if (on) flushSharedGlow();
    sharedGlow.visible = on && sharedGlow.count > 0;
  }
}

function glowMesh(count, traffic=false) {
  const mat=new T.ShaderMaterial({
    transparent:true, blending:T.AdditiveBlending, depthWrite:false,
    side:T.FrontSide,
    defines:traffic ? {VEHICLE_BOX:1} : {},
    uniforms:{ glowLut:{ value:glowLut }, envGlow },
    vertexShader:`
      uniform float envGlow;
      varying vec2 vRadial;
      varying vec3 vLight;
      varying float vPower;
      void main(){
        vRadial=uv*2.-1.;
        vLight=instanceColor;
        float level=max(vLight.r,max(vLight.g,vLight.b));
        vPower=smoothstep(.36,.95,level);
        if(vPower==0.){ gl_Position=vec4(2.,2.,2.,1.); return; }
        #ifdef VEHICLE_BOX
          // 車流的燈具是扁盒，朝前或朝後，沿鏡頭平面擴散；日間大幅收斂強度與半徑。
          vPower*=.32;
          vec4 p=modelViewMatrix*instanceMatrix[3];
          p.xy+=position.xy*clamp(length(instanceMatrix[0])*.62,.085,.19);
          p.z+=.025;
        #else
          #ifdef VISOR
          ${VISOR_FADE}
          vec4 p=modelViewMatrix*instanceMatrix*vec4(position.xy*(1.+.5*envGlow),${VISOR_Z},1.);
          #else
          vec4 p=modelViewMatrix*instanceMatrix*vec4(position.xy*(1.+.5*envGlow),.006,1.);
          #endif
        #endif
        gl_Position=projectionMatrix*p;
      }`,
    fragmentShader:`
      uniform sampler2D glowLut;
      varying vec2 vRadial;
      varying vec3 vLight;
      varying float vPower;
      void main(){
        float d=dot(vRadial,vRadial);
        if(d>=1.0) discard;
        float falloff=texture2D(glowLut,vec2(d,.5)).a;
        gl_FragColor=vec4(vLight,vPower*falloff);
        #include <colorspace_fragment>
      }`
  });
  mat.forceSinglePass=true;
  const mesh=new T.InstancedMesh(new T.PlaneGeometry(2,2),mat,count);
  mesh.name='lampGlow';
  mesh.frustumCulled=false;
  mesh.renderOrder=3;
  glowMeshes.push(mesh);
  return mesh;
}

// 路燈的發光面：全部燈頭一次繪製。面片永遠朝向鏡頭，越遠相對越大，遠處仍看得到一排燈。
// 近看是燈具底下的透鏡面在亮，光點核心到遠處才出現。燈具外殼擋住往上的光，光暈只在透鏡面以下。points：[x, y, z, 朝馬路的 x、z]，世界座標，y 是透鏡面高度
export const LAMP_TILT = 10 * Math.PI / 180;   // 燈具仰角
export function streetLampGlow(points) {
  // 前四點是面向鏡頭的光暈，後四點（z 為 1）是透鏡面，朝下
  const geo = new T.InstancedBufferGeometry(), data = new T.InstancedInterleavedBuffer(new Float32Array(points.flat()), 5);
  geo.setAttribute('position', new T.Float32BufferAttribute([-1,-1,0, 1,-1,0, 1,1,0, -1,1,0, -1,-1,1, 1,-1,1, 1,1,1, -1,1,1], 3));
  geo.setIndex([0,1,2, 0,2,3, 4,5,6, 4,6,7]);
  geo.setAttribute('aLamp', new T.InterleavedBufferAttribute(data, 3, 0));
  geo.setAttribute('aDir', new T.InterleavedBufferAttribute(data, 2, 3));
  geo.instanceCount = points.length;
  const mat = new T.ShaderMaterial({
    transparent: true, blending: T.AdditiveBlending, depthWrite: false, side: T.DoubleSide, uniforms: { envGlow },
    vertexShader: `
      uniform float envGlow;
      attribute vec3 aLamp;
      attribute vec2 aDir;
      varying vec2 vRadial;
      varying float vPower, vCore, vAbove;
      void main(){
        vRadial=position.xy;
        vec4 p=viewMatrix*vec4(aLamp,1.);
        float far=-p.z;
        vPower=envGlow*(1.-smoothstep(170.,420.,far));
        vCore=smoothstep(14.,45.,far);
        // 鏡頭越接近燈的正下方，越看得到整圈光暈；鏡頭比燈高時看不到發光面
        float under=normalize(aLamp-cameraPosition).y;
        vAbove=smoothstep(.55,.95,under);
        vPower*=smoothstep(-.12,0.,under);
        if(position.z>.5){
          vCore=-1.;
          p=viewMatrix*vec4(aLamp+vec3(aDir.x*${Math.cos(LAMP_TILT).toFixed(4)},${Math.sin(LAMP_TILT).toFixed(4)},aDir.y*${Math.cos(LAMP_TILT).toFixed(4)})*position.y*.21+vec3(aDir.y,0.,-aDir.x)*position.x*.125,1.);
        }else p.xy+=position.xy*(.75+.006*far);
        gl_Position=vPower<=0. ? vec4(2.,2.,2.,1.) : projectionMatrix*p;
      }`,
    fragmentShader: `
      varying vec2 vRadial;
      varying float vPower, vCore, vAbove;
      void main(){
        if(vCore<0.){
          gl_FragColor=vec4(1.,.95,.84,min(1.,vPower*1.3));
          #include <colorspace_fragment>
          return;
        }
        float d=length(vRadial);
        if(d>=1.) discard;
        float below=mix(1.-smoothstep(-.04,.06,vRadial.y),1.,vAbove);
        // 遠處的光點壓扁並切掉上半，貼著燈具底面
        float core=(1.-smoothstep(.12,.23,length(vRadial*vec2(1.,mix(2.,1.,vAbove)))))*vCore*below, halo=(1.-d)*(1.-d)*.34*below;
        gl_FragColor=vec4(mix(vec3(1.,.78,.5),vec3(1.,.95,.86),core),min(1.,core+halo)*vPower);
        #include <colorspace_fragment>
      }`,
  });
  const mesh = new T.Mesh(geo, mat);
  mesh.name = 'streetLampGlow'; mesh.userData.perfCat = '路燈';
  mesh.frustumCulled = false; mesh.renderOrder = 3;
  return mesh;
}

// 道路號誌及車流直接沿用原燈組的實例矩陣和顏色。
export function instanceGlow(source,traffic=false) {
  const m=glowMesh(source.instanceMatrix.count,traffic);
  m.instanceMatrix=source.instanceMatrix;
  m.instanceColor=source.instanceColor;
  if(!traffic)m.geometry.scale(2.0,2.0,1);
  source.add(m);
  m.updateMatrixWorld(true);
  return m;
}

// 在車體合批前記住燈具的局部位置，之後只同步顏色。
export function localGlow(root,lights) {
  const mesh=glowMesh(lights.length), colors=[];
  root.updateWorldMatrix(true,true);
  const inv=root.matrixWorld.clone().invert();
  for(const [i,lamp] of lights.entries()){
    const p=lamp.geometry.parameters;
    const transform=inv.clone().multiply(lamp.matrixWorld);
    if(p.radius) {
      const size=p.radius*(p.radius>.3 ? 2 : 3.6);
      transform.scale(new T.Vector3(size,size,1));
    } else if(p.depth>1) {
      transform.makeRotationX(Math.PI/2).setPosition(lamp.position.x,lamp.position.y-.01,lamp.position.z);
      transform.scale(new T.Vector3(.18,.89,1));
    } else {
      transform.multiply(new T.Matrix4().makeTranslation(0,0,p.depth/2));
      transform.scale(new T.Vector3(p.width*1.45,p.width,1));
    }
    mesh.setMatrixAt(i,transform);
    colors.push(lamp.material.color);
    mesh.setColorAt(i,lamp.material.color);
  }
  mesh.userData._lit = false;
  mesh.visible = false;
  return { mesh, sync(){
    const data=mesh.instanceColor.array;
    let changed=false, anyLit=false;
    for(let i=0;i<colors.length;i++){
      const c=colors[i], j=i*3;
      if(c.r>.36||c.g>.36||c.b>.36)anyLit=true;
      if(data[j]===Math.fround(c.r)&&data[j+1]===Math.fround(c.g)&&data[j+2]===Math.fround(c.b))continue;
      mesh.setColorAt(i,c);
      changed=true;
    }
    if(changed)mesh.instanceColor.needsUpdate=true;
    if(mesh.userData._lit!==anyLit){
      mesh.userData._lit=anyLit;
      mesh.visible=glowGlobalOn&&!mesh.userData._driverHidden&&anyLit;
    }
  }};
}

// 號誌帽簷內側被燈照亮的那一面：比帽簷（半徑 0.56）略小的圓弧筒，只畫朝內的面，越靠近燈面越亮。
// 座標同燈面：原點在燈心，+z 朝駕駛。顏色用各實例的燈色，沒亮的燈不畫
// 不可加 polygonOffset，也不可畫雙面：側看時面片會蓋過帽簷，變成沿著罩子邊緣的細亮線。和帽簷留 5 公釐以上就不會閃爍
// square：行人號誌的方形淺罩（同 world.js 的 hoodGeo(0.6, 0.59, 0.18)），只有上、左、右三面
export function visorGlow(square = false) {
  const depth = 0.51;
  const geo = square ? squareVisor() : new T.CylinderGeometry(0.55, 0.55, depth, 12, 1, true, Math.PI - 1.92, 3.84).rotateX(Math.PI / 2).translate(0, 0, depth / 2);
  const mat = new T.ShaderMaterial({
    transparent: true, blending: T.AdditiveBlending, depthWrite: false, side: square ? T.FrontSide : T.BackSide,
    uniforms: { envVisor },
    vertexShader: `
      varying vec3 vLight; varying float vOut, vArrow;
      void main() {
        vLight = instanceColor; vOut = uv.y;
        float level = max(vLight.r, max(vLight.g, vLight.b));
        bool lit = level > 0.1;
        vArrow = level < 0.5 ? 1.0 : 0.0;   // 箭頭與秒數的燈色在 world.js 調暗過
        gl_Position = lit ? projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0) : vec4(2.0, 2.0, 2.0, 1.0);
      }`,
    fragmentShader: `
      uniform float envVisor; varying vec3 vLight; varying float vOut, vArrow;
      void main() {
        float fall = exp(-2.6 * vOut) * (1.0 - 0.6 * vOut);
        // 箭頭與秒數只有中間發光、離罩子較遠：靠燈面那一圈不是最亮，往外才散開
        fall *= mix(1.0, smoothstep(-0.12, 0.3, vOut), vArrow);
        gl_FragColor = vec4(vLight * fall * 0.85 * envVisor, 1.0);
        #include <colorspace_fragment>
      }`,
  });
  return { geo, mat };
}
function squareVisor() {
  const line = [[-0.27, -0.285], [-0.27, 0.237], [-0.261, 0.256], [-0.242, 0.265], [0.242, 0.265], [0.261, 0.256], [0.27, 0.237], [0.27, -0.285]];
  const pos = [], uv = [], idx = [];
  line.forEach(([x, y], i) => {
    pos.push(x, y, 0.002, x, y, 0.098); uv.push(0, 0, 0, 0.33);
    if (i) { const k = 2 * i; idx.push(k - 2, k, k - 1, k, k + 1, k - 1); }
  });
  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  return geo;
}