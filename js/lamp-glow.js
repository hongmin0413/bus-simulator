// 柔光面片與燈具一起做深度測試，不照亮牆後的物件，也不需要全螢幕後製。
import * as T from '../lib/three.module.min.js';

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
export function setGlowVisible(on) {
  for (let i = 0; i < glowMeshes.length; i++) glowMeshes[i].visible = on;
}

function glowMesh(count, traffic=false) {
  const mat=new T.ShaderMaterial({
    transparent:true, blending:T.AdditiveBlending, depthWrite:false,
    side:T.FrontSide,
    defines:traffic ? {VEHICLE_BOX:1} : {},
    uniforms:{ glowLut:{ value:glowLut } },
    vertexShader:`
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
          vec4 p=modelViewMatrix*instanceMatrix*vec4(position.xy,.006,1.);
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
  return { mesh, sync(){
    const data=mesh.instanceColor.array;
    let changed=false;
    for(let i=0;i<colors.length;i++){
      const c=colors[i], j=i*3;
      if(data[j]===Math.fround(c.r)&&data[j+1]===Math.fround(c.g)&&data[j+2]===Math.fround(c.b))continue;
      mesh.setColorAt(i,c);
      changed=true;
    }
    if(changed)mesh.instanceColor.needsUpdate=true;
  }};
}