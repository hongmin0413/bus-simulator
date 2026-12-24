// 柔光面片與燈具一起做深度測試，不照亮牆後的物件，也不需要全螢幕後製。
import * as T from '../lib/three.module.min.js';
import { envGlow } from './environment.js';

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

const glowMeshes = [];
let glowGlobalOn = true;
let sharedGlow = null, sharedModeAttr = null, sharedMax = 0, sharedDirty = false;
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
          p=modelViewMatrix*instanceMatrix*vec4(position.xy*(2.0+.7*envGlow),.006,1.);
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

export function setSharedGlowSource(slot, matArr, colArr, count, mode) {
  const s = sharedSlots[slot];
  if (!s) return;
  s.mat = matArr; s.col = colArr; s.count = count | 0; s.mode = mode;
  sharedDirty = true;
}

function flushSharedGlow() {
  if (!sharedGlow || !sharedDirty) return;
  sharedDirty = false;
  const dMat = sharedGlow.instanceMatrix.array, dCol = sharedGlow.instanceColor.array, dMod = sharedModeAttr.array;
  let n = 0;
  for (let si = 0; si < sharedSlots.length; si++) {
    const s = sharedSlots[si];
    if (!s.count || !s.mat || !s.col) continue;
    const sm = s.mat, sc = s.col, cnt = s.count, mode = s.mode;
    for (let i = 0; i < cnt && n < sharedMax; i++) {
      const c3 = i * 3;
      const r = sc[c3], g = sc[c3 + 1], b = sc[c3 + 2];
      if (r <= 0.36 && g <= 0.36 && b <= 0.36) continue;
      const m16 = i * 16, dm = n * 16, dc = n * 3;
      for (let k = 0; k < 16; k++) dMat[dm + k] = sm[m16 + k];
      dCol[dc] = r; dCol[dc + 1] = g; dCol[dc + 2] = b;
      dMod[n] = mode;
      n++;
    }
  }
  sharedGlow.count = n;
  if (n > 0) {
    sharedGlow.instanceMatrix.clearUpdateRanges();
    sharedGlow.instanceMatrix.addUpdateRange(0, n * 16);
    sharedGlow.instanceMatrix.needsUpdate = true;
    sharedGlow.instanceColor.clearUpdateRanges();
    sharedGlow.instanceColor.addUpdateRange(0, n * 3);
    sharedGlow.instanceColor.needsUpdate = true;
    sharedModeAttr.clearUpdateRanges();
    sharedModeAttr.addUpdateRange(0, n);
    sharedModeAttr.needsUpdate = true;
  }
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
          vec4 p=modelViewMatrix*instanceMatrix*vec4(position.xy*(1.+.5*envGlow),.006,1.);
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
// points：[x, y, z]，世界座標
export function streetLampGlow(points) {
  const geo = new T.InstancedBufferGeometry(), plane = new T.PlaneGeometry(2, 2);
  geo.index = plane.index; geo.setAttribute('position', plane.attributes.position);
  geo.setAttribute('aLamp', new T.InstancedBufferAttribute(new Float32Array(points.flat()), 3));
  geo.instanceCount = points.length;
  const mat = new T.ShaderMaterial({
    transparent: true, blending: T.AdditiveBlending, depthWrite: false, uniforms: { envGlow },
    vertexShader: `
      uniform float envGlow;
      attribute vec3 aLamp;
      varying vec2 vRadial;
      varying float vPower;
      void main(){
        vRadial=position.xy;
        vec4 p=viewMatrix*vec4(aLamp,1.);
        float far=-p.z;
        vPower=envGlow*(1.-smoothstep(170.,420.,far));
        p.xy+=position.xy*(.75+.006*far);
        gl_Position=vPower<=0. ? vec4(2.,2.,2.,1.) : projectionMatrix*p;
      }`,
    fragmentShader: `
      varying vec2 vRadial;
      varying float vPower;
      void main(){
        float d=length(vRadial);
        if(d>=1.) discard;
        float core=1.-smoothstep(.14,.27,d), halo=(1.-d)*(1.-d)*.34;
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