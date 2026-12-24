// 大客車鈑件、座艙、車門、燈具與鏡組。車頭朝 +Z，駕駛在 +X。
import { THREE as T, mergeStatic } from './world.js';
import { busShape, capsule, rect as collisionRect } from './collide.js';
import { localGlow } from './lamp-glow.js';
import { cabin, floorAt, slopeEnd, firstStep, secondStep } from './city-interior.js';
const pi=Math.PI;
const materials=new Map(),texCache=new Map(),sharedGeos=new Set();
const dark=0x151c21,metal=0xaab4b8,black=0x101314;
const lampWhite=new T.MeshBasicMaterial({color:0xfffae7});
const fareboxGlass=new T.MeshPhongMaterial({color:0xb3e1e9,transparent:true,opacity:.24,shininess:86,depthWrite:false,side:T.DoubleSide});
const doorGlass=new T.MeshPhongMaterial({color:0x224052,opacity:1-.48**2,transparent:true,depthWrite:false,side:T.DoubleSide});
doorGlass.forceSinglePass=true;
const dividerGlass=new T.MeshPhongMaterial({color:0x34556b,transparent:true,opacity:.48});
export const windshieldRainUniforms = {
 uRain: { value: 0 },
 uWet: { value: 0 },
 uTime: { value: 0 },
 uWiperS: { value: 0 },
 uWiperOn: { value: 0 },
};
function makeWindshieldMat(coach, centerY){
 const m=new T.MeshPhongMaterial({color:0x6b90a3,side:T.DoubleSide,transparent:true,opacity:.20,depthWrite:false});
 m.onBeforeCompile=shader=>{
  shader.uniforms.uRain=windshieldRainUniforms.uRain;
  shader.uniforms.uWet=windshieldRainUniforms.uWet;
  shader.uniforms.uTime=windshieldRainUniforms.uTime;
  shader.uniforms.uWiperS=windshieldRainUniforms.uWiperS;
  shader.uniforms.uWiperOn=windshieldRainUniforms.uWiperOn;
  shader.vertexShader=shader.vertexShader
   .replace('#include <common>','#include <common>\nvarying vec2 vGlassPos;')
   .replace('#include <begin_vertex>',`#include <begin_vertex>\nvGlassPos=vec2(position.x,position.y+${centerY.toFixed(4)});`);
  const sweepLogic = coach ? `
   float ax = abs(vGlassPos.x);
   float inX = smoothstep(0.08, 0.14, ax) * (1.0 - smoothstep(1.03, 1.11, ax));
   float inY = smoothstep(1.56, 1.63, vGlassPos.y) * (1.0 - smoothstep(2.63, 2.71, vGlassPos.y));
   float swept = inX * inY;
   float normPos = clamp((1.06 - ax) / 0.94, 0.0, 1.0);
   float bladeDist = abs(normPos - (1.0 - uWiperS));` : `
   float sideSign = vGlassPos.x >= 0.0 ? 1.0 : -1.0;
   float dx = -sideSign * (vGlassPos.x - sideSign * 1.03);
   float dy = vGlassPos.y - 1.425;
   float r = length(vec2(dx, dy));
   float ang = atan(dy, max(0.001, dx));
   float swept = smoothstep(0.15, 0.21, r) * (1.0 - smoothstep(0.98, 1.04, r))
               * smoothstep(0.17, 0.23, ang) * (1.0 - smoothstep(1.64, 1.71, ang));
   float normPos = clamp((ang - 0.20) / 1.48, 0.0, 1.0);
   float bladeDist = abs(normPos - uWiperS);`;
  shader.fragmentShader=shader.fragmentShader
   .replace('#include <common>',`#include <common>
    uniform float uRain;
    uniform float uWet;
    uniform float uTime;
    uniform float uWiperS;
    uniform float uWiperOn;
    varying vec2 vGlassPos;
    float wsHash(vec2 p){ return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453); }
    float wsDrops(vec2 p, float scale, float speed, float density){
     vec2 g = p * scale;
     g.y += uTime * speed;
     vec2 id = floor(g);
     vec2 f = fract(g) - 0.5;
     float h = wsHash(id);
     if(h > density) return 0.0;
     vec2 ofs = vec2(fract(h*17.3)-0.5, fract(h*31.7)-0.5)*0.44;
     vec2 d = (f - ofs) * vec2(1.0, 0.68);
     return 1.0 - smoothstep(0.06, 0.22, length(d));
    }`)
   .replace('#include <opaque_fragment>',`
    if(uRain > 0.001){
     ${sweepLogic}
     float wipedWet = mix(uWet, 0.05 + 0.14 * clamp(bladeDist * 0.85, 0.0, 1.0), uWiperOn);
     float localWet = mix(0.86, wipedWet, swept) * uRain;
     float d1 = wsDrops(vGlassPos, 24.0, 0.42, 0.72 * localWet);
     float d2 = wsDrops(vGlassPos + vec2(3.7, 1.9), 46.0, 0.18, 0.82 * localWet);
     float d3 = wsDrops(vGlassPos * vec2(1.5, 0.35), 18.0, 0.95, 0.46 * localWet);
     float drop = clamp(d1 * 0.9 + d2 * 0.65 + d3 * 0.55, 0.0, 1.0);
     float mist = localWet * 0.22;
     outgoingLight = mix(outgoingLight, outgoingLight * 1.18 + vec3(0.32, 0.38, 0.44), clamp(drop * 0.62 + mist, 0.0, 0.72));
     diffuseColor.a = clamp(diffuseColor.a + localWet * 0.21 + drop * 0.25, 0.0, 0.72);
    }
    #include <opaque_fragment>`);
 };
 m.customProgramCacheKey=()=>'windshieldRain_'+(coach?1:0);
 return m;
}
const unifiedGlass=new T.MeshPhongMaterial({color:0xffffff,vertexColors:true,side:T.DoubleSide,transparent:true,depthWrite:false,specular:0x59788d,shininess:40});
unifiedGlass.forceSinglePass=true;
function makeBusLampMat(rig){
 const m=new T.MeshBasicMaterial({color:0xffffff});
 const cols=rig.lampMats.map(mat=>mat.color);
 m.onBeforeCompile=shader=>{
  shader.uniforms.uBusLamps={value:cols};
  shader.vertexShader=shader.vertexShader
   .replace('#include <common>','#include <common>\nattribute float aLamp;\nuniform vec3 uBusLamps[7];\nvarying vec3 vBusLamp;')
   .replace('#include <begin_vertex>','#include <begin_vertex>\nint li=int(aLamp+0.5);\nvBusLamp=uBusLamps[li];');
  shader.fragmentShader=shader.fragmentShader
   .replace('#include <common>','#include <common>\nvarying vec3 vBusLamp;')
   .replace('#include <color_fragment>','#include <color_fragment>\ndiffuseColor.rgb*=vBusLamp;');
 };
 m.customProgramCacheKey=()=>'busLamps7';
 return m;
}
const specBaseColor=new T.Color(0x24282a);
const unifiedFinish=new T.MeshPhongMaterial({color:0xffffff,vertexColors:true,side:T.DoubleSide,shininess:52,specular:0xffffff});
unifiedFinish.onBeforeCompile=shader=>{
 shader.uniforms.uSpecBase={value:specBaseColor};
 shader.vertexShader=shader.vertexShader
  .replace('#include <common>','#include <common>\nattribute float aSpec;\nvarying float vSpec;')
  .replace('#include <begin_vertex>','#include <begin_vertex>\nvSpec=aSpec;');
 shader.fragmentShader=shader.fragmentShader
  .replace('#include <common>','#include <common>\nuniform vec3 uSpecBase;\nvarying float vSpec;')
  .replace('#include <lights_phong_fragment>','#include <lights_phong_fragment>\nif(vSpec<-1.5){totalEmissiveRadiance=diffuseColor.rgb;material.diffuseColor=vec3(0.0);material.specularColor=vec3(0.0);}else if(vSpec<-0.5){material.specularColor=vec3(0.0);}else{material.specularColor=mix(uSpecBase,vec3(1.0),vSpec);}');
};
unifiedFinish.customProgramCacheKey=()=>'busFinishSpec';
function finishMat(){return unifiedFinish;}
function makeBusWheelMat(baseMat,uniforms,cacheKey){
 const m=baseMat.clone();
 const prev=baseMat.onBeforeCompile;
 m.onBeforeCompile=shader=>{
  if(prev)prev(shader);
  shader.uniforms.uWRoll=uniforms.uRoll;
  shader.uniforms.uWLift=uniforms.uLift;
  shader.uniforms.uWSteer=uniforms.uSteer;
  shader.vertexShader=shader.vertexShader
   .replace('#include <common>','#include <common>\nattribute vec3 aWheel;\nuniform float uWRoll;\nuniform float uWSteer;\nuniform vec4 uWLift;')
   .replace('#include <beginnormal_vertex>',`#include <beginnormal_vertex>
    {float cr=cos(uWRoll),sr=sin(uWRoll);
     float ny=objectNormal.y*cr-objectNormal.z*sr,nz=objectNormal.y*sr+objectNormal.z*cr;
     objectNormal.y=ny;objectNormal.z=nz;
     if(aWheel.x>0.5){float cs=cos(uWSteer),ss=sin(uWSteer);
      float nx=objectNormal.x*cs+objectNormal.z*ss;objectNormal.z=-objectNormal.x*ss+objectNormal.z*cs;objectNormal.x=nx;}}`)
   .replace('#include <begin_vertex>',`#include <begin_vertex>
    {vec3 wc=vec3(aWheel.y,0.5,aWheel.z),wp=transformed-wc;
     float cr=cos(uWRoll),sr=sin(uWRoll);
     float py=wp.y*cr-wp.z*sr,pz=wp.y*sr+wp.z*cr;
     float px=wp.x;
     if(aWheel.x>0.5){float cs=cos(uWSteer),ss=sin(uWSteer);
      float tx=px*cs+pz*ss;pz=-px*ss+pz*cs;px=tx;}
     vec2 lift=aWheel.x>0.5?uWLift.zw:uWLift.xy;
     transformed=vec3(px,py+(aWheel.y<0.0?lift.x:lift.y),pz)+wc;}`);
 };
 m.customProgramCacheKey=()=>cacheKey;
 return m;
}
function mat(col){
 if(col.isMaterial)return col;
 if(!materials.has(col))materials.set(col,new T.MeshPhongMaterial({color:col,side:T.DoubleSide,shininess:52,specular:col===metal?0xffffff:0x24282a}));
 return materials.get(col);
}
function add(parent,geo,col,x,y,z){
 const obj=new T.Mesh(geo,mat(col));obj.position.set(x,y,z);parent.add(obj);return obj;
}
function group(p,x,y,z,ry=0){
 const g=new T.Group();g.position.set(x,y,z);g.rotation.y=ry;p.add(g);return g;
}
const box=(p,x,y,z,w,h,d,c)=>add(p,new T.BoxGeometry(w,h,d),c,x,y,z);
function rounded(w,h,r){
 const s=new T.Shape(),a=w/2,b=h/2;
 s.moveTo(-a+r,-b);s.lineTo(a-r,-b);s.quadraticCurveTo(a,-b,a,-b+r);
 s.lineTo(a,b-r);s.quadraticCurveTo(a,b,a-r,b);s.lineTo(-a+r,b);s.quadraticCurveTo(-a,b,-a,b-r);
 s.lineTo(-a,-b+r);s.quadraticCurveTo(-a,-b,-a+r,-b);return s;
}
// 每圈定義高度、半寬、前後偏移、半厚度。腰靠向前鼓，肩部收窄，再向頭枕展開。
const backProfile=[
 [.016,.176,.005,.015],[.045,.206,.007,.044],[.15,.212,.017,.051],
 [.235,.206,.021,.052],[.33,.188,.010,.047],[.445,.161,-.009,.043],
 [.54,.175,-.003,.046],[.635,.194,.013,.054],[.685,.176,.014,.036],
 [.704,.085,.014,.006]
];
const padProfile=[
 [-.204,.18,0,.009],[-.188,.206,0,.032],[-.15,.212,0,.04],
 [-.105,.212,0,.04],[-.09,.212,0,.04],[-.075,.212,0,.04],
 [.155,.212,0,.04],[.204,.18,0,.012]
];
// 合批會把顏色寫入幾何，紅藍座椅各自共用一套。坐墊轉向後 +Z 朝上。
const cushions=new Map();
// 停放車的內裝已壓暗又隔著車窗，坐墊弧面少切幾段。椅背與面板從車外看得到輪廓，維持原樣。
let parkedCabin=false;
// 停放車熄燈後的內裝亮度，儀表錶面也用同一個值。
const parkedLight=coach=>coach?.085:.19;
function cushion(back,color){
 const key=back+':'+color+':'+(parkedCabin&&!back);
 if(cushions.has(key))return cushions.get(key);
 const full=back?backProfile:padProfile, simple=parkedCabin&&!back, steps=simple?8:12;
 const profile=simple?[0,1,2,6,7].map(i=>full[i]):full;
 const xyz=[],colors=[],indices=[],fabric=new T.Color(color);
 const curve=v=>Math.sign(v)*Math.abs(v)**.43;
 for(const [i,[y,width,offset,depth]] of profile.entries()){
  for(let k=0;k<steps;k++){
   const angle=2*pi*k/steps,u=curve(Math.cos(angle)),v=curve(Math.sin(angle));
   const seam=Math.abs(v)<.01;
   const crease=!simple&&!back&&i===4&&v>0;
   const center=back?.011*u*u:0;
   const z=offset+v*depth+center-(crease?.004:0);
   xyz.push(width*u*(seam?.985:1),y,z);
   const light=seam?.58:crease?.81:1;
   colors.push(fabric.r*light,fabric.g*light,fabric.b*light);
   const a=i*steps+k,b=i*steps+(k+1)%steps;
   if(i)indices.push(a-steps,a,b,b,b-steps,a-steps);
  }
 }
 const end=(profile.length-1)*steps;
 for(let i=1;i<steps-1;i++)indices.push(0,i,i+1,end,end+i+1,end+i);
 const geo=new T.BufferGeometry();
 geo.setAttribute('position',new T.Float32BufferAttribute(xyz,3));
 geo.setAttribute('color',new T.Float32BufferAttribute(colors,3));
 geo.setIndex(indices);
 geo.computeVertexNormals();
 geo.computeBoundingBox();
 sharedGeos.add(geo);
 cushions.set(key,geo);
 return geo;
}
function panel(p,x,y,z,w,h,d,r,c){
 const b=Math.min(.009,d*.32,r*.35);
 return add(p,new T.ExtrudeGeometry(rounded(w+2*b,h+2*b,r+b),{depth:d+2*b,bevelEnabled:false,curveSegments:r>.075?4:r>.042?2:1}),c,x,y,z-d-b);
}
function ring(p,x,y,z,w,h,r,edge,col,depth=0){
 const shape=rounded(w,h,r);shape.holes.push(rounded(w-2*edge,h-2*edge,Math.max(.003,r-edge)));
 const segments=r>.06?5:2;
 const geo=depth?new T.ExtrudeGeometry(shape,{depth,bevelEnabled:false,curveSegments:segments}):new T.ShapeGeometry(shape,segments);
 return add(p,geo,col,x,y,z-depth);
}
function disk(p,x,y,z,r,d,c){
 const o=add(p,new T.CylinderGeometry(r,r,d,r>.25?40:r>.075?22:r>.025?14:8),c,x,y,z);o.rotation.x=pi/2;return o;
}
function hoop(p,x,y,z,r,t,c){return add(p,t<=.009?new T.RingGeometry(r-t,r+t,r>.17?44:24):new T.TorusGeometry(r,t,6,r>.2?40:22),c,x,y,z)}
// 共用圖集：非自發光貼圖與銘文共批、自發光儀表與刷卡機螢幕共批。留邊避免 mipmap 串色。
const atlasCache=new Map(),atlasGeoCache=new Map();
let lambertSheet=null,litSheet=null;
// 第一張固定大小。後面的從矮的開始、按需要加高，省下底部空白的記憶體。
// 排列順序不可改、也不可把兩張併成一張：斜看時會取樣到鄰近圖案的平均色，車身字樣邊緣會變色。
const SHEET_STEP=256;
function growSheet(s,height){
 const {map}=s.material,old=map.image,canvas=document.createElement('canvas');canvas.width=s.size;canvas.height=height;
 s.ctx=canvas.getContext('2d');
 if(old)s.ctx.drawImage(old,0,0);
 map.dispose();   // 顯示卡上的貼圖尺寸不能改，要重新配置
 // 貼圖座標一律以 size 為單位，實際高度由 repeat／offset 換算，已經做好的網格不必改
 map.image=canvas;map.repeat.y=s.size/height;map.offset.y=1-s.size/height;map.needsUpdate=true;
}
function newSheet(lit,size,pad,height){
 const map=new T.CanvasTexture();map.colorSpace=T.SRGBColorSpace;map.anisotropy=8;
 const material=new (lit?T.MeshBasicMaterial:T.MeshLambertMaterial)({map,transparent:true,depthWrite:false,vertexColors:!lit});
 const s={ctx:null,material,size,x:pad,y:pad,row:0};
 growSheet(s,height);
 if(lit)litSheet=s;else lambertSheet=s;
 return s;
}
function allocSheet(lit,width,height){
 const size=lit?1024:2048,pad=12;
 let s=(lit?litSheet:lambertSheet)??newSheet(lit,size,pad,size);
 if(s.x+width+pad>size){s.x=pad;s.y+=s.row+2*pad;s.row=0;}
 if(s.y+height+pad>size)s=newSheet(lit,size,pad,SHEET_STEP);
 const need=Math.min(size,Math.ceil((s.y+height+pad)/SHEET_STEP)*SHEET_STEP);
 if(need>s.material.map.image.height)growSheet(s,need);
 const rect={s,left:s.x,top:s.y,width,height};
 s.x+=width+2*pad;s.row=Math.max(s.row,height);
 return rect;
}
function atlasQuad(p,x,y,z,w,h,key,lit,width,height,drawFn,tint=null){
 const slotKey=(lit?'1|':'0|')+key;
 if(!atlasCache.has(slotKey)){
  const {s,left,top}=allocSheet(lit,width,height);
  const {ctx,material,size}=s;
  ctx.save();
  ctx.beginPath();ctx.rect(left,top,width,height);ctx.clip();
  ctx.translate(left,top);
  drawFn(ctx,width,height);
  ctx.restore();
  material.map.needsUpdate=true;
  atlasCache.set(slotKey,{material,left,top,width,height,size});
 }
 const slot=atlasCache.get(slotKey);
 const geoKey=slotKey+'|'+(tint||'');
 if(!atlasGeoCache.has(geoKey)){
  const geo=new T.PlaneGeometry(w,h),uv=geo.attributes.uv;
  for(let i=0;i<uv.count;i++)uv.setXY(i,(slot.left+uv.getX(i)*slot.width)/slot.size,1-(slot.top+(1-uv.getY(i))*slot.height)/slot.size);
  if(!lit){
   const col=new T.Color(tint||0xffffff),arr=new Float32Array(uv.count*3);
   for(let i=0;i<uv.count;i++)col.toArray(arr,i*3);
   geo.setAttribute('color',new T.BufferAttribute(arr,3));
  }
  sharedGeos.add(geo);
  atlasGeoCache.set(geoKey,geo);
 }
 const m=add(p,atlasGeoCache.get(geoKey),slot.material,x,y,z);m.renderOrder=5;return m;
}
function paint(p,x,y,z,w,h,key,draw,lit=false,minWidth=256,tint=null){
 const size=lit?1024:2048,pad=12;
 const width=Math.min(size-pad*2,Math.max(minWidth,Math.round(w*530)));
 const height=Math.min(size-pad*2,Math.max(96,Math.round(width*h/w)));
 return atlasQuad(p,x,y,z,w,h,'p|'+w+'|'+h+'|'+key,lit,width,height,(c,cw,ch)=>{
  c.scale(cw/w,ch/h);draw(c,w,h);
 },tint);
}
function text(c,t,x,y,w,h,ink,font='Microsoft JhengHei'){
 c.save();c.translate(x,y);c.font='bold 100px "'+font+'",sans-serif';c.textAlign='center';c.textBaseline='middle';
 c.scale(w/c.measureText(t).width,h/86);c.fillStyle=ink;c.fillText(t,0,3);c.restore();
}
function poly(c,ink,...pts){
 c.fillStyle=ink;c.beginPath();for(let i=0;i<pts.length;i+=2)c.lineTo(pts[i],pts[i+1]);c.closePath();c.fill();
}
function label(p,x,y,z,w,h,t,ink,font){
 const size=2048,pad=12;
 const width=Math.min(size-pad*2,Math.max(192,Math.round(w*530)));
 const height=Math.max(80,Math.round(width*h/w));
 return atlasQuad(p,x,y,z,w,h,'l|'+[w,h,t,font].join('|'),false,width,height,(c,cw,ch)=>{
  text(c,t,cw/2,ch/2,cw*.94,ch*.77,'#ffffff',font);
 },ink);
}
function numberLabel(p,x,y,z,w,h,n,ink,font){
 if(Array.isArray(n))n.push({p,x,y,z,w,h,ink,font});else label(p,x,y,z,w,h,n,ink,font);
}
// 多台共用一台模型時的車牌與車身車號：所有位置併成一份網格，每台一列圖格，各台用實例屬性選自己那列，一次畫完。
function fleetNumbers(spots,texts){
 const styles=[],W=256,H=64,pos=[],uv=[],nor=[],flat=[],idx=[],v=new T.Vector3();
 for(const o of spots){
  const key=[o.plate,o.w,o.h,o.ink,o.font].join('|');
  let k=styles.findIndex(s=>s.key===key);
  if(k<0){k=styles.length;styles.push({...o,key});}
  const i=pos.length/3,normal=new T.Vector3(0,0,1).transformDirection(o.m);
  for(const [a,b] of [[0,1],[1,1],[0,0],[1,0]]){
   v.set((a-.5)*o.w,(b-.5)*o.h,0).applyMatrix4(o.m);
   pos.push(v.x,v.y,v.z);nor.push(normal.x,normal.y,normal.z);uv.push(k+a,b);flat.push(o.plate?1:0);
  }
  idx.push(i,i+2,i+1,i+2,i+3,i+1);
 }
 const canvas=document.createElement('canvas');canvas.width=W*styles.length;canvas.height=H*texts.length;
 const c=canvas.getContext('2d');
 texts.forEach((t,row)=>styles.forEach((s,k)=>{
  c.save();c.translate(k*W,row*H);
  if(s.plate){c.scale(W/s.w,H/s.h);plateFace(c,t,true);}
  else text(c,t,W/2,H/2,W*.92,H*.72,s.ink,s.font);
  c.restore();
 }));
 const map=new T.CanvasTexture(canvas);map.colorSpace=T.SRGBColorSpace;map.anisotropy=8;
 for(let i=0;i<uv.length;i+=2){uv[i]/=styles.length;uv[i+1]=1-(1-uv[i+1])/texts.length;}
 const geo=new T.BufferGeometry();
 geo.setAttribute('position',new T.Float32BufferAttribute(pos,3));geo.setAttribute('normal',new T.Float32BufferAttribute(nor,3));
 geo.setAttribute('uv',new T.Float32BufferAttribute(uv,2));geo.setIndex(idx);
 geo.setAttribute('aFlat',new T.Float32BufferAttribute(flat,1));
 geo.setAttribute('aRow',new T.InstancedBufferAttribute(new Float32Array(texts.map((_,i)=>i/texts.length)),1));
 const mat=new T.MeshLambertMaterial({map,transparent:true,depthWrite:false});
 mat.onBeforeCompile=shader=>{
  shader.vertexShader=shader.vertexShader.replace('#include <common>','#include <common>\nattribute float aRow;\nattribute float aFlat;\nvarying float vFlat;').replace('#include <uv_vertex>','#include <uv_vertex>\nvMapUv.y -= aRow;\nvFlat = aFlat;');
  // 車牌跟其他車一樣是固定亮度，噴在車身上的車號才受光
  shader.fragmentShader=shader.fragmentShader.replace('#include <common>','#include <common>\nvarying float vFlat;').replace('#include <opaque_fragment>','outgoingLight = mix(outgoingLight, diffuseColor.rgb, vFlat);\n#include <opaque_fragment>');
 };
 mat.customProgramCacheKey=()=>'fleetNumbers';
 const mesh=new T.InstancedMesh(geo,mat,texts.length);mesh.renderOrder=5;mesh.name='fleet-numbers';
 return mesh;
}
function gradient(c,h,...colors){
 const g=c.createLinearGradient(0,0,0,h);colors.forEach((col,i)=>g.addColorStop(i/(colors.length-1),col));c.fillStyle=g;
}
// 車牌維持獨立貼圖，不寫死複製進共用圖集，保留未來每車不同車牌的彈性。
function plateFace(c,n,city){
 const ink=city?'#fafafa':'#006832';c.fillStyle=city?'#086740':'#ffffff';c.fillRect(0,0,.39,.17);
 if(!city){c.strokeStyle=ink;c.lineWidth=.003;c.strokeRect(.005,.005,.38,.16);}
 text(c,n,.39/2,.092,.344,.115,ink,'Arial');
 for(const x of [.092,.298]){c.fillStyle='#4e5458';c.beginPath();c.arc(x,.017,.006,0,7);c.fill()}
}
// 牌架整片落在保險桿面上，只露出約 1 公分，其餘埋進保險桿（2026-12-24 使用者：車牌太厚）
function plate(p,y,z,n,city){
 panel(p,0,y,z,.402,.18,.04,.017,dark);
 if(Array.isArray(n)){n.push({p,x:0,y,z:z+.009,w:.39,h:.17,plate:true});return;}
 const key='plate|'+city+'|'+n;
 if(!texCache.has(key)){
  const a=document.createElement('canvas');a.width=1024;a.height=Math.round(1024*.17/.39);
  const c=a.getContext('2d');c.scale(a.width/.39,a.height/.17);
  plateFace(c,n,city);
  const t=new T.CanvasTexture(a);t.colorSpace=T.SRGBColorSpace;t.anisotropy=8;
  texCache.set(key,new T.MeshBasicMaterial({map:t,transparent:true,depthWrite:false}));
 }
 const m=add(p,new T.PlaneGeometry(.39,.17),texCache.get(key),0,y,z+.009);m.renderOrder=5;return m;
}
// 圓面細節：燈罩共圖集、輪面共圖集，減少材質與繪製次數。
const reliefSlots=new Map();
let signalAtlas=null,wheelAtlas=null;
function reliefAtlas(isWheel){
 if(isWheel){
  if(!wheelAtlas){
   const cv=document.createElement('canvas');cv.width=1024;cv.height=512;
   const map=new T.CanvasTexture(cv);map.colorSpace=T.SRGBColorSpace;map.anisotropy=8;
   wheelAtlas={ctx:cv.getContext('2d'),mat:new T.MeshPhongMaterial({map,side:T.DoubleSide,shininess:50}),w:1024,h:512,cell:512,cols:2,count:0};
  }
  return wheelAtlas;
 }
 if(!signalAtlas){
  const cv=document.createElement('canvas');cv.width=1024;cv.height=1024;
  const map=new T.CanvasTexture(cv);map.colorSpace=T.SRGBColorSpace;map.anisotropy=8;
  signalAtlas={ctx:cv.getContext('2d'),mat:new T.MeshPhongMaterial({map,side:T.DoubleSide,shininess:50}),w:1024,h:1024,cell:192,cols:5,count:0};
 }
 return signalAtlas;
}
function relief(p,x,y,z,r,profile,steps,key,draw){
 if(!reliefSlots.has(key)){
  const a=reliefAtlas(r>.3),idx=a.count++,col=idx%a.cols,row=Math.floor(idx/a.cols);
  const pad=a.cell===512?0:6,cell=a.cell,step=cell+pad*2;
  const ox=col*step+pad,oy=row*step+pad;
  const c=a.ctx;
  c.save();c.beginPath();c.rect(ox,oy,cell,cell);c.clip();
  c.translate(ox+cell/2,oy+cell/2);c.scale(cell/2,cell/2);
  draw(c);
  c.restore();
  a.mat.map.needsUpdate=true;
  reliefSlots.set(key,{mat:a.mat,u0:ox/a.w,du:cell/a.w,v0:1-(oy+cell)/a.h,dv:cell/a.h});
 }
 const slot=reliefSlots.get(key);
 const v=[0,0,profile[0][1]],uv=[slot.u0+.5*slot.du,slot.v0+.5*slot.dv],indices=[];
 for(let j=1;j<profile.length;j++){
  const [radius,depth]=profile[j];
  for(let i=0;i<steps;i++){
   const a=i*2*pi/steps,dx=Math.cos(a)*radius,dy=Math.sin(a)*radius;
   v.push(dx,dy,depth);uv.push(slot.u0+(.5+dx/(2*r))*slot.du,slot.v0+(.5+dy/(2*r))*slot.dv);
   const u=1+(j-1)*steps+i,b=1+(j-1)*steps+(i+1)%steps;
   if(j===1)indices.push(0,u,b);else indices.push(u-steps,u,b,b,b-steps,u-steps);
  }
 }
 const g=new T.BufferGeometry();
 g.setAttribute('position',new T.Float32BufferAttribute(v,3));g.setAttribute('uv',new T.Float32BufferAttribute(uv,2));g.setIndex(indices);g.computeVertexNormals();
 add(p,g,slot.mat,x,y,z);
}
function spot(c,r,color,x=0,y=0){c.fillStyle=color;c.beginPath();c.arc(x,y,r,0,2*pi);c.fill()}
function lens(p,x,y,z,r,color,lamp){
 if(lamp)add(p,new T.CircleGeometry(r*.83,16),lamp,x,y,z+.017+r*.33);
 const R=r+.012;
 relief(p,x,y,z,R,[[0,.016+r*.33],[r*.66,.016+r*.25],[r,.026],[R,.016],[R,-.015]],20,'signal'+color+'-'+r,c=>{
  c.fillStyle='#252a2c';c.fillRect(-1,-1,2,2);
  const a=r/R;
  spot(c,a+.009/R,'#b6c2c9');spot(c,a-.006/R,'#'+color.toString(16).padStart(6,'0'));
  c.strokeStyle='#ffffff78';c.lineWidth=.049;c.beginPath();c.arc(0,0,a*.67,0,2*pi);c.stroke();
  spot(c,a*.15,'#f5fbfe',-a*.24,-a*.34);
 });
}
// 所有車共用前、後兩格輪面，另開停放版圖格會超出貼圖範圍。
function wheelFace(p,front,city){
 const steps=40;
 relief(p,0,0,0,.497,[[0,.041],[.174,.041],[.2,.021],[.266,.021],[.293,.037],[.32,.005],[.45,.005],[.485,-.009],[.497,-.041],[.45,-.085]],steps,'wheel'+front,c=>{
  c.fillStyle='#1d2023';c.fillRect(-1,-1,2,2);
  for(const r of [.345,.397,.449]){
   c.strokeStyle='#303336';c.lineWidth=.018;c.beginPath();c.arc(0,0,r/.497,0,pi*2);c.stroke();
  }
  spot(c,.636,'#aab4b8');spot(c,.624,'#dfe4e2');spot(c,.56,'#aab4b8');spot(c,.536,front?'#bec5c6':'#52595e');spot(c,.366,'#959fa4');
  for(let i=0;i<10;i++){
   c.rotate(pi/5);spot(c,.065,'#2c353c',.459,0);spot(c,.035,'#757e86',.29,0);
  }
 });
 {
  for(let i=0;i<10;i++){
   const a=i*pi/5;
   disk(p,.145*Math.cos(a),.145*Math.sin(a),.047,.015,.024,0x454c52);
  }
  hoop(p,0,0,.07,.089,.006,0xd2d5cf);
 }
 disk(p,0,0,.049,.105,.04,front?0xaab4b9:0x6d787d);
 disk(p,0,0,.071,.056,.006,city?0x44505a:0x1c6357);
}
function sign(p,y,z,w,h,material){
 // 顯示面貼在實心背板上，斜看側緣不會透出背景。
 const depth=z+.025;
 box(p,0,y,z-.001-depth/2,w,h,depth,0x0b0a08);
 return add(p,new T.PlaneGeometry(w,h),material,0,y,z);
}
function chrome(p,x,y,z,w,h){
 panel(p,x,y,z,w,h,.085,.024,metal);
 paint(p,x,y,z+.012,w-.01,h-.005,'steel'+w,(c,w,h)=>{
  gradient(c,h,'#687984','#ecf1eb','#b1bec5','#596465','#4d514c','#a19584','#d4d7d5');c.fillRect(0,0,w,h);
 });
}
function fascia(parent,s,n,rig){
 const city=!s.oneDoor,f=group(parent,0,0,s.zf),r=group(parent,0,0,s.zr,pi);
 const surround=group(rig.outerPosts,0,0,s.zf);
 // 前擋框沿玻璃上緣收口，框的側壁接入車角，避免側看時露出空隙。
 const top=rig.glassTop,bottom=city?1.49:1.46;
 ring(surround,0,(top+bottom)/2,.028,2.31,top-bottom,.104,.042,black,.04);
 if(city){
  for(const end of [f,r])sign(end,2.87,.001,2.26,.38,s.signMat);
  panel(f,0,1.014,.026,2.29,.963,.061,.058,s.paint);
  paint(f,0,1.04,.043,2.3,.914,'swoosh',(c,w,h)=>{
   for(const d of [0,1]){
    c.fillStyle=d?'#ff781b':'#bf3916';c.beginPath();c.moveTo(0,.235+d*.025);c.quadraticCurveTo(1.15,1.067,2.30,.235+d*.025);
    c.lineTo(w,h);c.lineTo(0,h);c.fill();
   }
  });
  label(f,0,1.157,.047,.927,.18,'青 禾 客 運','#c84b15');
  label(f,0,.999,.047,.71,.081,'QINGHE BUS','#37434b','Arial');
  panel(f,0,.591,.086,2.37,.267,.143,.08,0xf6f6ef);
  panel(f,0,.613,.103,1.6,.095,.033,.036,black);
  for(const a of [-1,1]){
   const g=group(f,a*.862,.987,.057);g.rotation.z=a*.27;
   panel(g,0,0,.005,.538,.202,.044,.09,0xb14714);
   // 單顆遠近一體魚眼大燈（內側）＋方向燈（外側）。
   lens(g,-a*.065,0,.029,.084,0x27313a,rig.headBeam);
   lens(g,a*.155,0,.029,.057,0x622402,rig.sigMat[a>0?'L':'R']);
   lens(f,a*.988,.615,.096,.052,0xe0e4df);
  }
  plate(f,.613,.116,n,true);
  panel(r,0,2.087,.025,2.24,1.17,.078,.04,dark);
  label(r,0,2.612,.04,.819,.124,'青 禾 客 運','#f0f5f6');
  label(r,0,2.38,.04,1.14,.235,'行車請保持安全距離','#ffe8aa');
  numberLabel(r,0,1.94,.043,1.24,.31,n,'#ffffff','Arial');
  panel(r,0,1.06,.048,1.54,.74,.065,.024,0xed7622);
  for(let i=0;i<11;i++)box(r,0,.879+i*.046,.059,1.42,.022,.023,0x542f23);
  panel(r,0,.564,.072,2.36,.229,.105,.05,s.paint);
 }else{
  box(f,0,2.287,.032,.026,1.48,.032,dark);
  for(const a of [-1,1]){
   chrome(f,a*.888,.958,.053,.611,.312);
   lens(f,a*.785,.953,.078,.094,0x27313a,rig.headBeam);
   lens(f,a*1.055,.953,.078,.063,0x622402,rig.sigMat[a>0?'L':'R']);
  }
  label(f,0,.957,.043,1.17,.285,'青 峰 高 中',s.ink ?? '#14534d','DFKai-SB');
  paint(f,0,1.312,.035,1.11,.389,'frontV',(c,w,h)=>{
   for(const j of [0,.155])poly(c,'#c72319',0,j,.196,j,.555,j+.214,.914,j,w,j,.555,j+.34);
  });
  panel(f,.846,1.758,-.096,.415,.16,.025,.012,0xede9de);
  label(f,.846,1.758,-.073,.397,.158,'教 練 車','#ba2422');
  chrome(f,0,.565,.124,2.48,.191);
  plate(f,.565,.14,n,false);
  panel(r,0,1.83,.022,2.275,.837,.095,.043,s.paint);
  ring(r,0,2.649,.022,2.293,.841,.093,.039,black);
  label(r,0,1.963,.04,1.43,.311,'青 峰 高 中',s.ink ?? '#114e47','DFKai-SB');
  label(r,0,1.668,.04,.98,.185,'教　練　車',s.ink ?? '#222b31');
  paint(r,0,1.34,.045,2.22,.276,'rearV',(c,w,h)=>{
   for(let i=-1;i<13;i++)poly(c,'#202326',i*.20,0,i*.20+.11,0,i*.2+.28,h,i*.2+.17,h);
  });
  for(let i=0;i<7;i++)box(r,0,.805+i*.049,.031,1.48,.02,.032,0x353634);
  chrome(r,0,.536,.097,2.44,.177);
 }
 for(const a of [-1,1]){
  box(surround,a*1.121,2.114,.029,.041,1.064,.025,black);
  panel(r,a*.989,1.13,.047,.207,.72,.094,.086,dark);
  [0x622402,0x8f1215,0xe8e6d9].forEach((col,i)=>lens(r,a*.989,1.34-.21*i,.061,.072,col,i===0?rig.sigMat[a>0?'R':'L']:i===1?rig.brakeMat:rig.reverseMat));
  for(const g of [r,f])lens(g,a*1.033,3.155,.024,.034,g===r?0xc0231d:0xff9d21);
 }
 plate(r,city?.564:.536,city?.085:.113,n,city);
}
function sides(parent,s,n,rig){
 const city=!s.oneDoor;
 for(const a of [-1,1]){
  // 駕駛側車頭在左，車門側車頭在右。
  const b=group(parent,a*1.26,0,0,a*pi/2);
  const u=z=>-a*z;
  const doors=a===1?[]:rig.doorZs;
  if(a===1){
   paint(b,u(s.zf-.4),.609,.027,.495,.261,'weight'+city,(c,w,h)=>{
    const rows=city?['甲類大客車','低地板公車',Array.isArray(n)?null:n]:['甲類大客車','核定座位  36 人','總重  13.5 公噸'];
    rows.forEach((t,i)=>t&&text(c,t,w/2,.054+.074*i,w*.86,.054,'#faf8ec'));
   });
   if(Array.isArray(n))numberLabel(b,u(s.zf-.4),.609-.0715,.028,.447,.07,n,'#faf8ec');
  }
  const min=s.zr+.13,max=s.zf-.13;
  const pieces=[];let prev=min;
  for(const dz of doors){pieces.push([prev,dz-.65]);prev=dz+.65}
  if(prev<max)pieces.push([prev,max]);
  for(const [from,to] of pieces){
   const w=to-from,x=u((from+to)/2);
   if(w<.3)continue;
   for(const [y,h,c] of city?[[1.487,.055,dark],[2.679,.065,0x111618],[3.048,.033,black]]:[[2.012,.039,s.paint],[3.055,.032,s.paint],[1.203,.02,0xb98423]]){
    box(b,x,y,-.002,w,h,.027,c);
   }
   const posts=[from,...[-2.2,-.7,.8,3.9,5.4,6.9].map(z=>s.zr+(z+3)*(s.zf-s.zr)/12).filter(z=>z>from+.3&&z<to-.3),to];
   for(let i=1;i<posts.length;i++){
    const lo=posts[i-1],hi=posts[i],cx=u((lo+hi)/2),ww=hi-lo,cy=city?2.086:2.536,hh=city?1.179:1.021;
    if(ww<.15)continue;
    const frame=hi===max?group(rig.outerPosts,a*1.26,0,0,a*pi/2):b;
    ring(frame,cx,cy,.01,ww,hh,city?.035:.109,.025,city?dark:s.paint);
    ring(frame,cx,cy,.011,ww-.043,hh-.043,city?.021:.092,.029,black);
    if(hi===max){
     const side=group(rig.driverPosts,a*1.26,0,-s.zf,a*pi/2);
     ring(side,cx,cy,.01,ww,hh,.033,.016,black);
    }
    if(!city&&ww>1.32)box(b,cx,cy,.01,.024,hh-.08,.031,black);
    if(city)box(b,u(lo),cy,.007,.131,hh,.037,0x14191c);
    if(city&&ww>1&&hi<s.zf-.55)box(b,cx,2.328,.009,ww-.05,.026,.028,black);
    if(!city&&i===2)label(b,cx,2.78,.022,.486,.119,'緊急出口','#f4f6ec');
   }
   if(city){
    box(b,x,2.862,.002,w,.367,.029,0x171e24);
    for(let j=from+.45;j<to-.25;j+=2.55)panel(b,u(j),1.291,.024,.109,.048,.029,.017,0xffa22c);
   }else{
    box(b,x,1.745,.005,w,.533,.037,s.paint);
    const start=from+.042,end=Math.min(to-.035,5.96);
    if(end>start){
     paint(b,u((start+end)/2),1.473,.024,end-start,.361,'school'+a+w,(c,w,h)=>{
      if(a<0){c.translate(w,0);c.scale(-1,1)}
      const v=.234;
      for(let i=0;i<2;i++){
       const dx=v-.19+i*.229;
       poly(c,'#d13128',dx,0,dx+.194,0,dx+.576,h,dx+.38,h);
       poly(c,'#d13128',dx+1.214-i*.458,0,dx+1.02-i*.458,0,dx+.64-i*.458,h,dx+.834-i*.458,h);
      }
      for(let p=1.43;p<w+.21;p+=.306)poly(c,'#ce3228',p,.025,p+.16,.025,p-.088,h-.025,p-.248,h-.025);
     });
    }
   }
   for(let j=from+.35;j<to-.15;j+=1.13){
    if(Math.abs(j)<.71||Math.abs(j-s.wb)<.73)continue;
    box(b,u(j),.799,.003,.012,.64,.012,0x495553);
    panel(b,u(j-.143),1.045,.014,.105,.034,.019,.008,dark);
   }
  }
  if(city){
   label(b,u(a===1?2.865:4.273),1.259,.02,2.066,.251,'青 禾 客 運','#fffff6');
   numberLabel(b,u(-1.72),2.864,.028,1.04,.208,n,'#f1f5ef');
   if(a<0){
    sign(group(b,u(3.83),0,0),2.086,.047,1.54,.30,s.signMat);
    panel(b,u(4.55),.878,.024,.236,.231,.027,.036,0x005892);
    label(b,u(4.55),.878,.035,.215,.21,'♿','#ffffff','Segoe UI Symbol');
   }
   numberLabel(b,u(-1.83),1.289,.025,1.074,.176,n,'#ffffff','Arial');
  }else{
   label(b,u(2.355),1.826,.026,3.77,.268,'青　峰　高　中',s.ink ?? '#124d49','DFKai-SB');
   label(b,u(-1.73),1.823,.026,1.035,.193,n,s.ink ?? '#103f39','Arial');
   if(a>0){
    const decal=label(b,u(6.595),1.702,.026,.745,.217,'教練車',s.ink ?? '#143e3b');
    Object.assign(decal.material,{polygonOffset:true,polygonOffsetFactor:-1,polygonOffsetUnits:-1});
   }
  }
  const vx=u(s.zr+.775);
  for(let i=0;i<10;i++)box(b,vx,.61+.045*i,.026,.831,.021,.021,0x202d32);
  for(const z of [s.zr+.2,-.8,.86,s.wb-.79,s.wb+.694]){
   if(doors.some(d=>Math.abs(z-d)<.697))continue;
   panel(b,u(z),.782,.033,.127,.055,.036,.012,dark);
   box(b,u(z),.784,.046,.102,.029,.009,rig.sigMat[a>0?'L':'R']);
  }
  for(const z of [0,s.wb]){
   const wh=group(b,u(z),.5,0);
   const rad=z?.563:.546;
   // 從輪井內緣延伸到鈑金上的圓唇，兩端沿開口垂直到裙板下緣。
   const rim=new T.Shape();
   rim.moveTo(rad-.003,-.05);rim.lineTo(rad-.003,0);
   rim.absarc(0,0,rad-.003,0,pi,false);rim.lineTo(-rad+.003,-.05);
   rim.lineTo(-rad-.027,-.05);rim.lineTo(-rad-.027,0);
   rim.absarc(0,0,rad+.027,pi,0,true);rim.lineTo(rad+.027,-.05);rim.closePath();
   add(wh,new T.ExtrudeGeometry(rim,{depth:.06,bevelEnabled:false,curveSegments:16}),0x22262a,0,0,-.051);
   const flare=new T.TubeGeometry(new T.CatmullRomCurve3(Array.from({length:49},(_,i)=>new T.Vector3((rad+.024)*Math.cos(pi*i/48),(rad+.024)*Math.sin(pi*i/48),.005))),32,.009,5);
   add(wh,flare,city?s.stripe:s.paint,0,0,0);
   // 圓弧內襯在輪圈之後，延伸至車體內側。
   const shield=new T.RingGeometry(.489,rad+.005,32,1,0,pi);
   add(wh,shield,0x111316,0,0,-.093);
   const hub=rig.wheels[(z?2:0)+(a>0?1:0)];
   const wheel=group(hub,a*(1.26-(z?.058:.036))-hub.position.x,0,0,a*pi/2);
   wheelFace(wheel,!!z,city);batchParts(wheel);
  }
 }
 if(city){
  for(const z of [.105,1.1,2.095]){
   const fan=group(parent,0,3.5,z);fan.rotation.x=-pi/2;
   disk(fan,0,0,0,.402,.025,black);
   {
    for(let k=1;k<8;k++)hoop(fan,0,0,.019,.05*k,.006,0x667078);
    for(let k=0;k<6;k++)box(fan,0,0,.022,.011,.797,.015,0x6c7881).rotation.z=k*pi/6;
   }
  }
 }
}
// 座艙以實車的門井、座高、走道基準重排。車體局部 +Z 是車頭。
function rod(p,a,b,r,col){
 const v=new T.Vector3(...a),d=new T.Vector3(...b).sub(v);
 const shaft=add(p,new T.CylinderGeometry(r,r,d.length()+.006,r>.02?8:6,1,true),col,...v.addScaledVector(d,.5).toArray());
 shaft.quaternion.setFromUnitVectors(new T.Vector3(0,1,0),d.normalize());
 return shaft;
}
function details(p,s,rig){
 const f=group(p,0,0,s.zf),coach=s.oneDoor;
 for(const a of [-1,1]){
  const px=a*(coach?.827:1.03),py=coach?1.431:1.425;
  const pivot=group(f,px,py,0),arms=group(pivot,-px,-py,0);
  pivot.userData={dir:-a,sweep:coach?1.12:1.48};
  rig.wipers.push(pivot);
  if(coach){
   // 平行連桿，直立停在兩片玻璃各自的內側。
   const x=a*.307;
   for(const dx of [0,.079]){
    disk(f,a*(.827+dx),1.431,.071,.046,.08,dark);
    rod(arms,[a*(.827+dx),1.435,.081],[x+a*dx,2.01,.078],.014,black);
   }
   const tip=group(arms,x,2.01,0);
   pivot.parallel=tip;
   const blade=group(tip,-x,-2.01,0);
   rod(blade,[x,2.01,.077],[x+a*.079,2.01,.077],.017,dark);
   rod(blade,[x,2.01,.077],[x,2.01,.035],.023,dark);
   rod(blade,[x+a*.022,1.617,.036],[x-a*.034,2.68,.036],.013,black);
   for(const t of [-1,1])rod(blade,[x,2.01,.066],[x-a*t*.013,2.01+t*.232,.034],.009,black);
  }else{
   disk(f,a*1.03,1.425,.063,.039,.047,dark);
   rod(arms,[a*1.03,1.425,.076],[a*.84,1.58,.069],.018,dark);
   rod(arms,[a*.84,1.58,.069],[a*.49,1.605,.055],.014,dark);
   rod(arms,[a*.957,1.573,.035],[a*.048,1.63,.035],.012,black);
   for(const d of [-1,1])rod(arms,[a*.49,1.605,.055],[a*(.49+d*.246),1.603-d*.015,.035],.008,black);
  }
  if(pivot.parallel)batchParts(pivot.parallel);
  batchParts(pivot,new Set([pivot.parallel]));
 }
 if(coach){
  // 車內後視鏡、吊架和前擋遮陽簾。
  box(f,-.667,2.944,-.171,.853,.041,.076,dark);
  for(let i=0;i<27;i++)box(f,-1.062+i*.031,2.843,-.176,.021,.163,.009,0x252941);
  // 教練席靠背與教練用的右側儀表箱在踏階後緣。
  panel(f,-.781,2.167,-1.499,.596,.701,.148,.079,0x242a32);
  panel(f,-.781,2.565,-1.512,.444,.235,.141,.076,0x242a32);
  box(f,-.782,1.824,-1.62,.612,.128,.346,0x282e35);
  box(f,-.78,1.962,-1.615,.36,.251,.246,0x242a32);
  box(f,-.78,1.677,-1.621,.385,.357,.251,0x3a4143);
 }
}
function entry(p,s,rig){
 const coach=s.oneDoor,ds=rig.doorZs;
 const seal=0x1b2026,edge=0xffbe22,slate=0x454f5a;
 // 一片雙面玻璃取代透明薄盒，沿用原本兩層疊加的透光率。
 const glass=doorGlass;
 const parts=[];
 for(const dz of ds){
  // 階梯和地板都停在門洞邊緣。教練車門向內對摺，最深進入門井約 32 公分。
  if(coach){
   const xs=[-1.25,-.819,-.548,-.28,.008];
   for(let i=0;i<4;i++){
    const h=.545+i*.239;
    box(p,(xs[i]+xs[i+1])/2,(h+.432)/2,dz,xs[i+1]-xs[i],h-.432,1.3,slate);
    box(p,xs[i]+.028,h+.004,dz,.054,.009,1.28,edge);
    for(let j=0;j<3;j++)box(p,xs[i]+.086+j*.042,h+.004,dz,.009,.007,1.24,black);
   }
   box(p,.015,.966,dz,.043,1.065,1.304,slate);
   box(p,-1.244,.483,dz,.037,.127,1.3,s.skirt);
   for(const sign of [-1,1]){
    box(p,-.612,.967,dz+sign*.674,1.237,1.066,.05,slate);
    rod(p,[-.835,1.25,dz+sign*.581],[-.142,1.961,dz+sign*.581],.022,metal);
    rod(p,[-.142,1.961,dz+sign*.581],[-.142,1.49,dz+sign*.581],.022,metal);
    rod(p,[-.835,1.25,dz+sign*.581],[-.835,.5,dz+sign*.581],.022,metal);
   }
  }else{
   // 防滑踏面和鋁收邊皆低於門底。
   box(p,-.932,.565,dz,.634,.021,1.294,slate);
   box(p,-1.238,.576,dz,.027,.008,1.29,metal);
   box(p,-1.193,.576,dz,.063,.008,1.28,edge);
   for(let j=0;j<13;j++)box(p,-1.143+j*.041,.576,dz,.011,.004,1.25,0x303842);
   box(p,-.629,.576,dz,.032,.005,1.284,metal);
   for(const a of [-1,1])box(p,-.893,.576,dz+a*.624,.526,.006,.019,edge);
  }
  const y0=coach?.571:.591,y1=2.664;
  for(const sign of [1,-1]){
   // 門洞邊緣在 ±.65，膠條包覆內外牆端面，朝門洞內伸 12 mm，避開折門轉軸。
   box(p,-1.214,1.612,dz-sign*.665,.146,2.141,.054,seal);
   const w=coach?.298:.612;
   if(coach){
    // 固定軸靠門柱。門扇中央的折軸往外錯開 33 mm，替兩片門框留厚度。
    rod(p,[-1.236,.579,dz-sign*.615],[-1.236,2.666,dz-sign*.615],.014,seal);
   }
   for(let i=0;i<(coach?2:1);i++){
    const g=group(rig.doorRoot,0,0,0);
    const part={g,dz,sign,w,i};parts.push(part);
    for(const [y,h] of [[y0+.049,.098],[1.65,.055],[y1-.047,.094]])
     box(g,0,y,0,.055,h,w-.064,seal);
    for(const t of [-1,1])box(g,0,(y1+y0)/2,t*(w/2-.017),.059,y1-y0,.034,seal);
    add(g,new T.PlaneGeometry(w-.064,y1-y0-.18),glass,0,(y1+y0)/2,0).rotation.y=pi/2;
    if(!coach)box(g,-.032,1.65,0,.01,.022,w-.075,edge);
    else if(!i){
     rod(g,[-.033,.575,sign*.151],[-.033,2.657,sign*.151],.011,seal);
     for(const h of [.729,1.651,2.527])box(g,-.031,h,sign*.128,.022,.067,.046,metal);
    }else part.lip=box(g,0,1.616,sign*.1555,.009,2.088,.013,0x34383a);
   }
  }
 }
 let previous;
 rig.setDoorT=t=>{
  if(t===previous)return;
  previous=t;
  const closed=t===0&&!!rig.closedDoors;
  if(rig.closedDoors)rig.closedDoors.visible=closed;
  for(const {g,dz,sign,w,i,lip} of parts){
   g.visible=!closed;
   if(closed)continue;
   const d=(coach?1.448:1.466)*t,c=Math.cos(d),b=Math.sin(d);
   if(lip){
    const length=.013-.007*Math.min(1,b*8);
    lip.scale.z=length/.013;lip.position.z=sign*(.149+length/2);
   }
   g.rotation.y=sign*(i?-d:d);
   // 每片的中心由相同鉸鏈推算；末端沿門楣的直軌滑行。
   const x=coach?.151*b:b*w/2;
   const u=coach?(i+.5)*.302*c+i*.066*b-.615:c*w/2-.617;
   g.position.set(-1.236+x,0,dz+sign*u);
  }
 };
 rig.leaves=parts;
}
function drivingDesk(p,s,rig){
 const coach=s.oneDoor,base=coach?1.5:.75;
 const desk=group(p,.8,base,s.zf,pi);rig.desk=desk;
 const grain=coach?0xa67f53:0x414954,top=coach?0x64543f:0x242c32;
 const dash=group(desk,0,.714,.305);dash.rotation.x=-.473;rig.cluster=dash;
 const width=coach?1.207:1.434;
 // 下櫃收在上蓋下方，上蓋往前擋伸出 17 mm，兩層不共用前表面。
 panel(desk,width/2-.39,.269,.516,width,.484,.459,.057,grain);
 panel(desk,width/2-.39,.547,.542,width+.009,.085,.502,.037,top);
 for(let k=0;k<2;k++){
  const x=.094+.461*k;
  box(desk,x,.594,.151,.337,.017,.058,black);
  for(let i=0;i<14;i++)box(desk,x-.155+.024*i,.603,.151,.006,.004,.057,0x59616a);
 }
 // 刻度盤與儀表罩分開建模，近看可以辨認數值、警示燈及指針。
 const face=coach?0x292b29:0x121c25;
 panel(dash,0,.005,.008,.687,.244,.205,.065,top);
 panel(dash,0,0,.027,.648,.211,.024,.047,face);
 const arc=new T.Shape();
 arc.moveTo(-.348,-.07);arc.lineTo(-.348,.023);arc.quadraticCurveTo(-.34,.159,-.214,.159);
 arc.lineTo(.214,.159);arc.quadraticCurveTo(.34,.159,.348,.023);arc.lineTo(.348,-.07);
 arc.lineTo(.328,-.07);arc.lineTo(.328,.022);arc.quadraticCurveTo(.32,.137,.214,.137);
 arc.lineTo(-.214,.137);arc.quadraticCurveTo(-.32,.137,-.328,.022);arc.lineTo(-.328,-.07);
 add(dash,new T.ExtrudeGeometry(arc,{depth:.153,bevelThickness:.005,bevelSize:.005,bevelSegments:1,curveSegments:4}),0x222629,0,0,-.074);
 // 停放車電源已關：錶面沒有背光（用受光圖集），電子式指針歸零。氣壓錶是機械式，保留讀數。
 const dim=s.parked?new T.Color().setScalar(parkedLight(coach)):null;
 function meter(x,y,r,max,unit,step,percent){
  if(s.parked&&!unit.startsWith('AIR'))percent=0;
  disk(dash,x,y,.033,r+.005,.012,black);
  hoop(dash,x,y,.04,r,.0037,coach?0x98968b:0xa5bdc4);
  const d=r*1.96;
  paint(dash,x,y,.042,d,d,'meter'+unit+coach+(s.parked?'-off':''),(c,w,h)=>{
   const ink=coach?'#f9f4d9':'#d5edf6';
   c.save();c.scale(w/200,h/200);c.translate(100,100);
   c.fillStyle='#0c141a';c.beginPath();c.arc(0,0,99,0,Math.PI*2);c.fill();
   const count=max/step;
   for(let j=0;j<=count*5;j++){
    const angle=(.764+1.47*j/(count*5))*pi;
    const xx=Math.cos(angle),yy=Math.sin(angle),major=j%5===0;
    c.strokeStyle=j>count*4.25?'#f05a41':ink;c.lineWidth=major?2.9:1.32;
    c.beginPath();c.moveTo(xx*91,yy*91);c.lineTo(xx*(major?76:84),yy*(major?76:84));c.stroke();
    if(major){c.fillStyle=ink;c.font='bold 16px Arial';c.textAlign='center';c.textBaseline='middle';c.fillText(String(j/5*step),xx*61,yy*61)}
   }
   c.font='bold 14px Arial';c.fillStyle=ink;c.textAlign='center';c.fillText(unit,0,31);
   c.fillStyle='#ff6a39';c.rotate((.764+1.47*percent)*pi);
   poly(c,'#ff6938',-12,-4,86,-1,86,1,-12,4);c.fillStyle='#9fa7ac';c.beginPath();c.arc(0,0,8,0,7);c.fill();
   c.restore();
  },!s.parked,s.parked?128:256,dim&&'#'+dim.getHexString());
 }
 const offset=coach?.109:.138;
 meter(-offset,.009,.086,120,'km/h',20,0);
 meter(offset,.009,.086,35,'×100 rpm',5,.202);
 for(const x of [-.26,.26]){
  meter(x,.053,.041,10,x<0?'AIR 1':'AIR 2',2,.68);
  meter(x,-.044,.041,4,x<0?'FUEL':'TEMP',1,x<0?.73:.39);
 }
 if(coach){
  for(let j=0;j<5;j++)panel(dash,0,.063-.031*j,.044,.029,.013,.009,.003,!s.parked&&j===2?0xb43e22:0x303937);
 }else{
  panel(dash,0,.011,.044,.085,.118,.013,.009,s.parked?0x11181c:0x173b46);
  if(!s.parked)paint(dash,0,.011,.052,.081,.108,'bus LCD',(c,w,h)=>{
   text(c,'N',w*.5,h*.284,w*.273,h*.382,'#94fbb5','Arial');
   text(c,'0 km/h',w/2,h*.585,w*.73,h*.163,'#d9faff','Arial');
   text(c,'028641 km',w/2,h*.851,w*.87,h*.108,'#f4fcff','Arial');
  },true);
 }
 const consoleBox=group(desk,coach?.656:.713,.704,.423);consoleBox.rotation.x=-.804;
 panel(consoleBox,0,0,.031,coach?.247:.411,.294,.172,.023,grain);
 const columns=coach?2:4;
 for(let i=0;i<columns;i++){
  const x=(i-(columns-1)/2)*.087;
  for(let j=0;j<4;j++){
   const isDoor=i===0&&j===3;
   const y=.1-j*.063;
   panel(consoleBox,x,y,.04,.079,.057,.012,.006,black);
   const k=i===0&&j===1?rig.controls.headlights:isDoor?rig.controls.door:new T.Group();
   consoleBox.add(k);
   k.position.set(x,y,.044);
   k.rotation.x=(i+j)%2?.125:-.125;
   panel(k,0,0,.011,.067,.048,.014,.006,0x303639);
   const barCol=i===0&&(j===0||j===1)?rig.dashHeadMat:isDoor?rig.dashDoorMat:s.parked?0x687077:(i+j)%3?0x687077:0x5dd787;
   box(k,0,.016,.013,.023,.003,.003,barCol);
   // 停放車內全暗，看不到開關上的印刷字
   if(!s.parked)label(k,0,-.005,.014,.048,.022,['小燈','大燈','霧燈','車門','閱讀','走道','室燈','除霧','報站','音量','廣播','蜂鳴','電源','空調','排氣','駐車'][4*i+j],'#ecefe4');
   if(isDoor)batchParts(k);
  }
 }
 // 常用控制件放在方向盤右側的延伸台，手部目標跟著開關本體移動。
 const pad=group(desk,.449,.598,.748);
 box(desk,.449,.525,.646,.188,.115,.304,grain);
 pad.rotation.x=-1.04;
 panel(pad,0,0,.018,.186,.139,.068,.018,top);
 for(const [i,key] of ['hazard','ign'].entries()){
  const x=(i-.5)*.082;
  const button=rig.controls[key];
  pad.add(button);
  button.position.set(x,0,.037);
  if(key==='ign'){
   disk(pad,x,0,.029,.034,.021,0xaab4b9);
   disk(button,0,0,.005,.025,.017,black);
   box(button,0,0,.022,.013,.043,.026,0xaab4b9);
  }else{
   panel(pad,x,0,.026,.077,.088,.017,.008,black);
   panel(button,0,0,.012,.067,.076,.019,.007,0xbe271f);
   if(!s.parked)label(button,0,0,.021,.049,.029,'△','#fff');
  }
  batchParts(button);
 }
 const screen=group(desk,coach?.443:.543,.843,.21);rig.displayScreen=screen;screen.rotation.y=-.346;screen.rotation.x=-.176;
 rig.displayStand=box(desk,coach?.443:.543,.719,.215,.05,.244,.048,dark);
 panel(screen,0,0,.043,coach?.189:.259,coach?.132:.162,.049,.014,dark);
 if(coach){
  const display=add(screen,new T.PlaneGeometry(.163,.103),0x283844,0,0,.05);
  display.name='monitor';rig.monitor=display;
 }else{
  stopPanel(rig,screen,.051,.231,.132,true);
 }
 const wheel=group(desk,0,.644,.75);wheel.rotation.x=-1;rig.wheel=wheel;
 hoop(wheel,0,0,0,.279,coach?.018:.022,0x272827);
 hoop(wheel,0,0,.002,.259,.004,0x171c1f);
 for(const a of [-1,1]){
  const arm=group(wheel,0,0,0);arm.rotation.z=a*.206;
  panel(arm,a*.153,0,.012,.233,.061,.036,.022,0x272b2b);
  if(!coach){
   panel(arm,a*.127,0,.02,.062,.058,.017,.011,0x454c51);
   for(const j of [-1,1])box(arm,a*.126,j*.012,.026,.032,.006,.008,0x879092);
  }
  if(!coach)rod(wheel,[a*.032,-.061,0],[a*.149,-.228,0],.024,0x34393c);
 }
 if(coach)panel(wheel,0,-.14,.012,.064,.263,.032,.027,0x252828);
 disk(wheel,0,0,.006,.103,.07,0x1a1d20);
 panel(wheel,0,.002,.044,.186,.145,.046,.048,0x363837);
 hoop(wheel,0,.01,.054,.034,.003,0xaab4b9);
 label(wheel,0,.011,.055,.047,.033,coach?'峰':'禾',s.parked?'#'+new T.Color('#c1c3bf').multiplyScalar(parkedLight(coach)).getHexString():'#c1c3bf');
 rod(rig.shifter,[.023,.06,.06],[0,.403,.044],.015,0xaab4b9);
 const knob=add(rig.shifter,new T.SphereGeometry(.048,14,9),0x161d23,0,.429,.044);knob.scale.y=1.12;
 batchParts(rig.shifter);
 for(let j=0;j<6;j++)disk(desk,.36,.04+j*.022,1.04,.083-j*.009,.017,0x212629).rotation.x=pi/2;
}
function farebox(p,z,parked){
 // 由乘客上車方向看，驗幣窗在投入口下，司機側可撥動落幣桿。
 const g=group(p,-.093,.566,z,-pi/2),yellow=0xf1b818, steel=0x9aa6ad;
 const glass=fareboxGlass;
 box(g,0,.024,0,.392,.049,.344,0x252d33);
 box(g,0,.066,0,.326,.061,.285,steel);
 panel(g,0,.354,.131,.306,.532,.261,.027,0x75818a);
 panel(g,0,.347,.145,.276,.466,.016,.018,0x3b454c);
 panel(g,0,.346,.154,.262,.448,.012,.014,0x9ca7ae);
 for(const a of [-1,1]){
  box(g,a*.134,.057,.126,.027,.022,.028,metal);
  for(const h of [.193,.493])box(g,-.132,h,.161,.021,.056,.017,0x525960);
  for(const h of [.219,.282,.345,.408,.471])box(g,a*.158,h,0,.01,.012,.163,0x616a71);
 }
 disk(g,.094,.46,.167,.022,.021,dark);
 disk(g,.094,.46,.18,.014,.007,metal);
 box(g,.094,.46,.184,.003,.018,.004,black);
 box(g,0,.618,0,.339,.046,.294,dark);
 box(g,0,.648,0,.334,.028,.289,steel);
 // 接幣斜板與透明罩。
 for(const x of [-.146,.146])for(const z of [-.122,.122])
   rod(g,[x,.655,z],[x,.895,z],.012,steel);
 for(const a of [-1,1]){
  box(g,0,.773,a*.123,.291,.217,.005,glass);
  box(g,a*.146,.773,0,.005,.217,.239,glass);
 }
 box(g,0,.704,0,.279,.009,.235,0x334149).rotation.x=-.28;
 for(const [x,z,r,c] of [[-.071,.026,.02,0xcab584],[.005,.052,.023,metal],[.068,.025,.02,metal]]){
  const coin=disk(g,x,.713+z*.287,z,r,.005,c);coin.rotation.x=pi/2-.28;
 }
 rod(g,[.13,.684,-.073],[.222,.684,-.073],.011,metal);
 rod(g,[.222,.684,-.073],[.222,.782,-.101],.013,dark);
 box(g,0,.888,0,.349,.029,.302,dark);
 panel(g,0,.955,.16,.348,.121,.32,.031,yellow);
 const lid=group(g,0,1.019,0);
 box(lid,0,.006,0,.286,.01,.209,0xce8b0c);
 box(lid,0,.012,0,.265,.011,.191,0x545751);
 for(const a of [-1,1]){
  box(lid,0,.029,a*.069,.241,.018,.057,metal).rotation.x=-a*.32;
  box(lid,a*.123,.03,0,.014,.021,.167,steel);
 }
 box(lid,0,.021,0,.225,.006,.062,black);
 panel(g,0,.955,.173,.255,.078,.01,.009,0x26333a);
 if(parked)return;   // 印刷字不發光，停放車內全暗，隔著玻璃看不到
 label(g,0,.957,.18,.232,.062,'▲  投 幣 口','#fff4cc');
 label(g,0,.549,.16,.198,.047,'恕 不 找 零','#1b303d');
}
function finishInterior(p,s,rig){
 const city=!s.oneDoor,{zr,zf}=s,mid=(zf+zr)/2,len=zf-zr;
 const cream=0xe5e2d8,light=lampWhite,slate=0x515962,gold=0xffc427;
 const seats=[],standing=[];
 // 底板封住行李艙，車軸與擋泥皮保持在輪井後方。
 for(const z of [0,s.wb]){
  rod(p,[-1.037,.487,z],[1.037,.487,z],.104,0x24292e);
  for(const a of [-1,1])box(p,a*1.023,.376,z-.602,.397,.343,.031,0x22272c);
 }
 for(const [l,r] of [[zr+.13,-.551],[.551,s.wb-.57],[s.wb+.57,zf-.13]])
  box(p,0,.475,(l+r)/2,2.402,.056,r-l,0x272e34);
 box(p,0,.464,mid,1.335,.137,len-.312,0x22282d);
 const slab=(x0,x1,z0,z1,y,t,c)=>box(p,(x0+x1)/2,y-t/2,(z0+z1)/2,x1-x0,t,z1-z0,c);
 // 內外壁連到窗台、門楣和車頂，玻璃嵌進膠條。
 slab(-1.23,1.23,zr+.077,zf-.074,3.128,.079,city?cream:0xd5c9ad);
 // 外車身的圓角、內襯與玻璃一起切換，避免殘留舊窗框。
 const driverPosts=rig.driverPosts=group(p,0,0,zf);
 driverPosts.visible=false;
 const glassTop=rig.glassTop;
 const glass=add(driverPosts,new T.PlaneGeometry(2.466,glassTop-1.493),makeWindshieldMat(!city,(glassTop+1.493)/2),0,(glassTop+1.493)/2,.02);
 glass.renderOrder=2;
 for(const a of [-1,1]){
  box(driverPosts,a*1.244,2.272,-.057,.043,1.58,.162,city?dark:s.paint);
  box(driverPosts,a*1.221,2.272,.012,.012,1.58,.025,black);
  box(driverPosts,a*1.239,2.272,-.134,.057,1.58,.017,black);
  const spans=a===1?[[zr+.105,zf-.105]]:city?[[zr+.105,1.65],[2.95,7.05],[8.35,zf-.105]]:[[zr+.105,5.85],[7.15,zf-.105]];
  for(const [l,r] of spans){
   const h=city?1.502:2.043;
   box(p,a*1.212,(h+1.45)/2,(l+r)/2,.091,h-1.435,r-l,city?0xc6cace:s.paint);
   box(p,a*1.181,h-.027,(l+r)/2,.043,.068,r-l,0x33393b);
   if(city){
    box(p,a*1.171,1.286,(l+r)/2,.05,.362,r-l,0xced3d3);
    for(const [start,end] of [[zr,-.553],[.553,5.423],[6.577,zf]]){
     const z0=Math.max(l,start),z1=Math.min(r,end);
     if(z1>z0)box(p,a*1.171,.822,(z0+z1)/2,.05,.57,z1-z0,0xced3d3);
    }
    box(p,a*1.215,2.86,(l+r)/2,.094,.378,r-l,0x343c44);
   }else box(p,a*1.169,1.762,(l+r)/2,.047,.47,r-l,0xb89b70);
  }
  for(const z of [zr+.136,zf-.136]){
   // 教練車右前柱只到踏階前緣，不伸進折門。
   const jamb=!city&&a<0&&z>0;
   box(z>0?rig.outerPosts:p,a*1.167,2.26,jamb?zf-.107:z,.125,1.603,jamb?.078:.136,city?dark:s.paint);
  }
  box(p,a*.964,2.956,mid-.73,.45,.194,len-1.69,city?0xc9ced1:0xbfa376);
  {
   for(let i=0;i<5;i++)box(p,a*(.777+.025*i),2.856,mid-.73,.011,.013,len-1.74,dark);
   for(let z=zr+.895;z<zf-.69;z+=1.41){
    box(p,a*.484,3.037,z,.169,.038,1.265,metal);
    box(p,a*.484,3.015,z,.124,.016,1.208,light);
    box(p,0,3.043,z-.66,1.53,.016,.024,metal);
    if(z>zf-1.71)continue;
    box(p,a*.97,2.842,z,.19,.04,.24,0x766e62);
    for(let k=0;k<3;k++)box(p,a*.97,2.82,z-.059+k*.057,.124,.009,.019,dark);
   }
  }
 }
 for(const a of [-1,1]){
  const z=a>0?zf:zr;
  box(p,0,1.505,z-a*.035,2.275,.062,.116,dark);
  box(p,0,3.067,z-a*.037,2.31,.046,.111,dark);
 }
 box(p,0,city?2.225:1.865,zr+.065,2.286,city?1.464:.78,.092,city?0x404650:0xb49972);
 if(city)box(p,0,2.872,zf-.073,2.297,.399,.13,black);
 function seat(x,z,floor,yaw,priority=false){
  const g=group(p,x,floor,z,yaw),fabric=priority?0xe22e40:city?0x2558a4:0x295276;
  // 市區車的坐墊及靠背共用包邊軟墊，原點保留在腳踏面。
  if(city){
   const base=cabin.seatTop-cabin.pad;

   box(g,0,base/2,-.044,.16,base,.18,0x46515b);
   box(g,0,.018,-.044,.23,.036,.23,0x343f47);
   box(g,0,base-.019,.017,.393,.038,.365,0x434d55);
   const pad=add(g,cushion(false,fabric),fabric,0,base+cabin.pad/2,.041);
   pad.rotation.x=-pi/2;
   // 轉向後局部 +Z 就是墊面法線；坐姿大腿下緣距人物原點 7.5 cm。
   seats.push([x,z,floor+pad.position.y+pad.geometry.boundingBox.max.z-.075,Math.sign(yaw)]);
   const back=add(g,cushion(true,fabric),fabric,0,.368,-.178);
   back.rotation.x=-.085;
   return;
  }
  seats.push([x,z,floor+.39,Math.sign(yaw)]);
  const shell=0xb9a882;
  box(g,0,.201,-.044,.19,.402,.204,0x464e55);
  box(g,0,.025,-.044,.267,.05,.265,0x333a40);
  panel(g,0,.401,.183,.405,.113,.387,.047,shell);
  panel(g,0,.457,.209,.388,.079,.393,.037,fabric);
  const back=group(g,0,.409,-.198);back.rotation.x=-.097;
  panel(back,0,.318,.05,.423,.659,.093,.064,shell);
  panel(back,0,.321,.082,.377,.573,.054,.054,fabric);
  {
   panel(back,0,.565,.108,.331,.151,.048,.043,0x43647e);
   const trim=paint(back,0,.357,-.057,.398,.606,'backTrim',(c,w,h)=>{
    c.strokeStyle='#93876d';c.lineWidth=.009;c.beginPath();c.roundRect(.026,.202,.346,.387,.046);c.stroke();
    for(const dx of [.042,.356]){
     c.fillStyle='#17232b';c.beginPath();c.roundRect(dx-.041,.035,.082,.15,.036);c.fill();
    }
   });
   trim.rotation.y=pi;
   for(const sign of [-1,1])rod(back,[sign*.167,.515,-.068],[sign*.167,.588,-.068],.012,metal);
   if(Math.abs(x)<.6)box(g,-Math.sign(x)*.211,.636,-.017,.041,.056,.322,0x1d262e);
  }
 }

 if(!city){
  slab(-1.219,1.219,zr+.125,5.85,1.5,.148,0x725441);
  slab(.005,1.219,5.85,zf-.1,1.5,.148,0x725441);
  slab(-1.22,.005,7.15,zf-.1,1.5,.148,0x725441);
  slab(-.68,.68,zr+.08,5.87,.515,.054,0x22272a);
  slab(-.243,.243,zr+.22,5.85,1.509,.01,0x875b40);
  for(const a of [-1,1]){
   box(p,a*.243,1.514,1.56,.015,.022,8.56,metal);
   box(p,a*.963,2.782,mid-.81,.488,.048,len-2.16,0xa3977b);
   rod(p,[a*.724,2.821,zr+.24],[a*.724,2.821,zf-1.89],.019,metal);
   for(let j=0;j<5;j++)rod(p,[a*.724,2.787,zr+.69+j*1.87],[a*.724,3.088,zr+.69+j*1.87],.012,metal);
  }
  // 最後一排另有兩階，中間踏步留在走道內。
  for(const [z,h] of [[-1.637,1.633],[-1.89,1.766]]){
   slab(-.241,.241,z-.255,z,h,h-1.5,0x8d4534);
   box(p,0,h+.005,z-.017,.48,.012,.036,metal);
  }
  slab(-1.19,1.19,zr+.126,-2.145,1.766,.266,0x873e2b);
  for(const a of [-1,1]){
   box(p,a*.707,1.633,-1.985,.954,.266,.32,0x873e2b);
   rod(p,[a*.244,1.622,-2.054],[a*.244,2.397,-2.054],.016,metal);
   rod(p,[a*.244,2.397,-2.054],[a*1.17,2.397,-2.054],.019,0x875236);
  }
  for(let j=0;j<9;j++)for(const x of [-.937,-.49,.49,.937])seat(x,5.024-j*.911,j===8?1.766:1.5,0);
 }else{
  const {base,half,start,rows,arch}=cabin;
  const rear=zr+.13, deck=0x676f76;
  // 末排椅背後的機件罩，頂蓋留一圈收邊與兩個檢修拉手。
  const {front,height}=cabin.shelf, depth=front-rear, center=(front+rear)/2;
  const top=base+rows[3].height;
  box(p,0,top+(height-.035)/2,center,2.32,height-.035,depth,slate);
  box(p,0,top+height-.0175,center,2.33,.035,depth+.012,0x555b60);
  box(p,0,top+height+.004,center,2.18,.008,depth-.09,deck);
  for(const x of [-.75,.75])box(p,x,top+height+.011,center+.12,.13,.006,.025,0x343a40);
  // 把縱剖面沿車寬擠出，斜坡、階梯立面及底面為同一個封閉體。
  function profile(l,r,points,color){
   const shape=new T.Shape(points.map(([z,y])=>new T.Vector2(-z,y)));
   const geo=new T.ExtrudeGeometry(shape,{depth:r-l,bevelEnabled:false});
   add(p,geo.rotateY(pi/2),color,l,0,0);
  }
  const low=floorAt(0,slopeEnd),midStep=floorAt(0,firstStep),high=floorAt(0,secondStep);
  profile(-half,half,[[rear,.537],[start,.537],[start,base],[slopeEnd,low],
    [firstStep,low],[firstStep,midStep],[secondStep,midStep],[secondStep,high],[rear,high]],deck);
  for(const z of [firstStep,secondStep]){
   const y=floorAt(0,z);
   box(p,0,y+.002,z-.019,2*half,.006,.04,gold);
   box(p,0,y-.017,z+.002,2*half,.036,.005,gold);
  }
  for(const a of [-1,1]){
   const strip=box(p,a*(half-.024),(low+base)/2+.002,(start+slopeEnd)/2,.022,.003,Math.hypot(cabin.slope,cabin.rise),gold);
   strip.rotation.x=Math.atan2(cabin.rise,cabin.slope);
   const [l,r]=a<0?[-1.164,-half]:[half,1.164];
   slab(l,r,rows[0].front,start,base,.021,deck);
   // 輪拱上方接窗台，封板不伸進輪井。
   box(p,a*1.157,1.098,0,.032,.03,1.105,0xced3d3);
   const [y1,y2,y3]=rows.map(row=>base+row.height);
   const surface=[[rows[0].front,y1],[rows[1].front,y1],[rows[1].front,y2],
     [rows[2].front,y2],[rows[2].front,y3],[rear,y3]];
   // 內、外兩側共用同一個水平面，輪胎上方只挖掉平台底部的半圓。
   profile(a<0?-arch.inner:l,a<0?r:arch.inner,[[rear,.537],[rows[0].front,.537],...surface],slate);
   const curve=[];
   for(let i=0;i<=12;i++)curve.push([-arch.radius*Math.cos(pi*i/12),arch.axleY+arch.radius*Math.sin(pi*i/12)]);
   profile(a<0?l:arch.inner,a<0?-arch.inner:r,[[rear,.537],...curve,[rows[0].front,.537],...surface],slate);
   // 窗側輪井上緣的內襯，與兩側不同高度的地板銜接。
   box(p,a*1.157,(y1+y2)/2,.528,.032,y2-y1,.056,0xced3d3);
  }
  for(const row of rows.slice().reverse()){
   const positions=row===rows.at(-1)?[-.92,-.46,0,.46,.92]:[-.946,-.516,.516,.946];
   for(const x of positions)seat(x,row.z,floorAt(x,row.z),0,row.priority);
  }
  slab(-1.172,1.172,start,5.255,base,.021,deck);
  slab(-.672,.672,5.255,6.746,base,.021,deck);
  slab(-1.172,1.172,6.746,zf-.117,base,.021,deck);
  for(const a of [-1,1]){
   const x=a*.912,railY=1.35;
   box(p,a*.744,.846,6,.192,.585,1.496,slate);
   for(const zz of [5.346,6.654])box(p,x,.846,zz,.546,.585,.18,slate);
   box(p,x,1.16,6,.555,.081,1.532,0x9b9e98);
   for(let i=0;i<4;i++)seat(x,3.476+i*.491,base,-a*pi/2,true);

   // 行李台面上方留 15 公分，後端接隔板立柱。
   rod(p,[a*.666,1.171,6.69],[a*.666,railY,6.69],.018,metal);
   rod(p,[a*.666,railY,6.69],[a*1.171,railY,6.69],.018,metal);
   rod(p,[a*.666,railY,5.254],[a*.666,railY,6.69],.018,metal);
   for(const z of [rows[0].front,3.16,5.254]){
    // 行李區後方改為中空護欄，只留立柱、上方橫桿與下車鈴。
    if(z<5)box(p,x,1.008,z,.516,.884,.047,cream);
    rod(p,[a*.63,.556,z],[a*.63,3.055,z],.019,metal);
    const height=z<5?1.471:railY;
    rod(p,[a*.63,height,z],[a*1.185,height,z],.018,metal);
    box(p,a*.584,1.403,z,.077,.183,.089,gold);
    disk(p,a*.584,1.411,z+.052,.025,.016,0xc32226);
   }
   rod(p,[a*.63,2.502,.43],[a*.63,2.502,6.725],.021,metal);
   for(const z of [1.172,2.36,4.32,6.716])rod(p,[a*.63,2.49,z],[a*.63,3.084,z],.015,metal);
   for(let j=0;j<11;j++){
    // 每環一人。側向座椅旁往走道收，避開坐客的腳；後門內側讓出門扇和刷卡機。
    const z=1.67+j*.484;
    const aisle=j>=4&&j<=7?.175:a<0&&j<=3?.207:.284;
    standing.push([a*aisle,z,base,a,{a:[a*.63,2.164,z]}]);
    const x=a*.63;
    rod(p,[x,2.5,z],[x,2.286,z],.014,0x5d4446);
    for(const d of [-1,1])rod(p,[x,2.301,z],[x+d*.084,2.164,z],.014,0xa91f36);
    rod(p,[x-.084,2.164,z],[x+.084,2.164,z],.015,0xa91f36);
   }
  }
  {
   // 斜坡、後排及門側留空，只在中門對面平地保留三個沿窗站位。
   rod(p,[1.077,1.75,1.66],[1.077,1.75,3.16],.019,metal);
   for(const z of [1.66,3.16])rod(p,[1.077,1.471,z],[1.077,1.75,z],.018,metal);
   rod(p,[1.077,1.471,1.66],[1.175,1.471,1.66],.018,metal);
   for(const z of [1.93,2.40,2.87])standing.push([.804,z,.572,1,{b:[1.077,1.75,z-.19]}]);
   slab(.53,1.13,1.411,2.939,.572,.009,0xdcaa24);
   box(p,.795,1.334,6.827,.756,1.197,.076,0x414853);
   box(p,.795,2.144,6.827,.756,.468,.048,dividerGlass);
   box(p,.795,2.395,6.827,.78,.065,.08,dark);
   // 前圍內襯延伸到門檻，儀表台與投幣箱後方不露出外殼或地面。
   box(p,0,1.013,zf-.086,2.336,.973,.093,0x39434b);
   box(p,-.625,.555,zf-.189,1.171,.042,.279,slate);
   box(p,-1.185,1.038,zf-.222,.096,.948,.242,0x39434b);
   panel(p,-.669,.899,zf-.136,.738,.486,.077,.044,0x283138).rotation.y=pi;
   box(p,.36,.947,zf-.341,1.49,.43,.467,0x303941);
   farebox(p,zf-1.063,s.parked);
   // 從前門上車朝車內看，+Z 在投幣口右側。後門機固定在靠車頭的隔板立桿。
   function readerAt(x,y,z,angle){
    const reader=group(p,x,y,z,angle);
    panel(reader,0,0,.066,.202,.302,.106,.034,0xe9a715);
    panel(reader,0,.062,.078,.162,.107,.017,.012,0x1d2b33);
    // 停放車電源已關，刷卡機只留黑螢幕
    if(!s.parked)paint(reader,0,.062,.089,.145,.089,'readerScreen',(c,w,h)=>{
     c.fillStyle='#104061';c.fillRect(0,0,w,h);
     text(c,'請刷卡',w/2,.041,.112,.033,'#f4fbff');
     c.fillStyle='#65e8af';c.fillRect(.019,.072,.107,.005);
    },true);
    disk(reader,0,-.069,.082,.057,.018,0x174e72);
    ring(reader,0,-.07,.093,.062,.041,.007,.003,0xe8f6ff).rotation.z=.19;
    for(const r of [.013,.022,.031])add(reader,new T.TorusGeometry(r,.0016,6,14,1.48),0xf7fafc,0,-.047,.093).rotation.z=.83;
   }
   rod(p,[-.109,.558,7.977],[-.109,1.619,7.977],.023,metal);
   readerAt(-.147,1.616,7.977,-1.733);
   rod(p,[-.63,1.664,3.16],[-.552,1.664,3.052],.029,metal);
   readerAt(-.552,1.664,3.052,pi-.17);
   // 乘客看板面向走道，與駕駛螢幕同步切站。
   const led=group(p,0,2.693,6.696,pi);
   for(const a of [-1,1])box(led,a*.464,.208,0,.032,.308,.049,metal);
   panel(led,0,0,.055,1.308,.284,.116,.032,0x272e35);
   stopPanel(rig,led,.067,1.235,.216,false);
  }
 }
 entry(p,s,rig);details(p,s,rig);drivingDesk(p,s,rig);
 rig.capacity={seats,standing};
}

function buildMirrors(rig,s){
 const coach=s.oneDoor,root=group(rig.ext,0,0,0),front=s.zf,eye=new T.Vector3(.8,coach?2.65:1.9,front-1.22);
 const carbon=0x25282b,steel=0x505357;
 rig.mirrorGroup=root;
 const profile=busShape(s.zr,s.zf),mid=(s.zr+s.zf)/2,buildCollision=profile.length===profile.base;
 if(buildCollision){
  // 牌框比保險桿突出，只補牌框本身，避免整個車頭過早觸碰。
  const hl=(s.zf-s.zr)/2,y=coach?.527:.643;
  profile.push(collisionRect(.213,.05,.01,y-.1,y+.1,0,hl+(coach?.125:.115)),
   collisionRect(.213,.05,.01,.547,.747,0,-hl-.102));
  if(!coach)profile.push(collisionRect(.9,1.6,.06,3.4,3.53,0,1.1-mid));
 }
 function span(a,b,r){
  if(buildCollision)profile.push(capsule(a[0],a[2]-mid,b[0],b[2]-mid,r,Math.min(a[1],b[1])-r,Math.max(a[1],b[1])+r));
 }
 function brace(p,a,b,r,c){span(a,b,r);rod(p,a,b,r,c)}
  const addMirrorCollision = (mesh, group) => {
    if (!buildCollision) return;
    mesh.updateMatrix(); group.updateMatrix();
    const matrix = new T.Matrix4().multiplyMatrices(group.matrix, mesh.matrix);
    const axis = new T.Vector3(1, 0, 0).applyQuaternion(group.quaternion);
    const angle = Math.atan2(-axis.z, axis.x), s = Math.sin(angle), c = Math.cos(angle);
    const geo = mesh.geometry, pos = geo.attributes.position;
    const points = Array.from({ length: pos.count }, (_, i) => new T.Vector3().fromBufferAttribute(pos, i).applyMatrix4(matrix));
    const bottom = Math.min(...points.map((p) => p.y)), top = Math.max(...points.map((p) => p.y));
    const count = geo.index?.count ?? points.length;
    const point = (i) => points[geo.index ? geo.index.getX(i) : i];
    const slices = Math.ceil((top - bottom) / 0.07);
    for (let i = 0; i < slices; i++) {
      const y0 = bottom + i * (top - bottom) / slices, y1 = bottom + (i + 1) * (top - bottom) / slices;
      let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
      const add = (x, z) => {
        const u = x * c - (z - mid) * s, v = x * s + (z - mid) * c;
        x0 = Math.min(x0, u); x1 = Math.max(x1, u);
        z0 = Math.min(z0, v); z1 = Math.max(z1, v);
      };
      for (let j = 0; j < count; j += 3) for (let k = 0; k < 3; k++) {
        const a = point(j + k), b = point(j + (k + 1) % 3);
        if (a.y >= y0 && a.y <= y1) add(a.x, a.z);
        for (const y of [y0, y1]) if ((a.y < y && b.y > y) || (b.y < y && a.y > y)) {
          const f = (y - a.y) / (b.y - a.y);
          add(a.x + (b.x - a.x) * f, a.z + (b.z - a.z) * f);
        }
      }
      const u = (x0 + x1) / 2, v = (z0 + z1) / 2;
      if (Number.isFinite(u)) profile.push(collisionRect((x1 - x0) / 2, Math.max(0.002, (z1 - z0) / 2), 0, y0, y1,
        u * c + v * s, -u * s + v * c, angle));
    }
  };
 function bend(points,r,col){
  const curve=new T.CatmullRomCurve3(points.map(v=>new T.Vector3(...v)));
  if(buildCollision)for(let j=0;j<10;j++)span(curve.getPointAt(j/10).toArray(),curve.getPointAt((j+1)/10).toArray(),r);
  add(root,new T.TubeGeometry(curve,10,r,7,false),col,0,0,0);
 }
 function mount(key,x,y,z,dir,fov,w,h,round=false){
  const g=group(root,x,y,front+z),look=new T.Vector3(...dir).normalize();
  const normal=eye.clone().sub(g.position).normalize().add(look).normalize();
  g.rotation.order='YXZ';g.rotation.set(Math.asin(normal.y),Math.atan2(-normal.x,-normal.z),0);
  const r=round?w/2:Math.min(w,h)*.18;
  const geo=round?new T.CircleGeometry(r,32):new T.ShapeGeometry(rounded(w,h,r),5);
  const {position}=geo.attributes,baseCol=new T.Color(0xb9d4e4),colArr=new Float32Array(position.count*3);
  for(let j=0;j<position.count;j++){
   const tone=position.getY(j)<0?.24:1.17;
   colArr[j*3]=baseCol.r*tone;colArr[j*3+1]=baseCol.g*tone;colArr[j*3+2]=baseCol.b*tone;
  }
  geo.setAttribute('color',new T.BufferAttribute(colArr,3));
  const m=add(g,geo,finishMat(0x24282a),0,0,0);
  rig.mirrors[key]=m;
  rig.mirrorViews[key]={pos:g.position.clone(),look:g.position.clone().addScaledVector(look,14),fov};
  if(round){
   const shell=add(g,new T.SphereGeometry(r+.014,16,7,0,pi),key==='A'?s.paint:carbon,0,0,.009);
   shell.scale.z=.36;addMirrorCollision(shell,g);
   {
    hoop(g,0,0,.002,r+.005,.011,black);
    hoop(g,0,0,.012,r+.011,.006,key==='A'?s.paint:steel);
    disk(g,0,0,.061,.026,.027,steel);
   }
  }else{
   const inside=key==='I',d=inside?.045:coach?.091:.127;
   // 橡膠唇、最寬腰線及逐漸收窄的背殼共用同一圈取樣點。
   const verts=[],idx=[],N=16;
   for(const [i,[scale,depth]] of [[1,0],[1.112,.08],[1.13,.26],[1.08,.58],[.94,.81],[.64,.96],[.05,1]].entries()){
    for(let j=0;j<N;j++){
     const q=Math.floor(j/(N/4)),a=(q+(j%(N/4))/(N/4-1||1))*pi/2;
     const px=(q===0||q===3?1:-1)*(w/2-r)+r*Math.cos(a);
     const py=(q<2?1:-1)*(h/2-r)+r*Math.sin(a);
     verts.push(px*scale,py*(1+(scale-1)*(scale>1?w/h:1)),depth*d);
     const u=i*N+j,v=i*N+(j+1)%N;
     if(i)idx.push(u-N,v-N,u,u,v-N,v);
    }
   }
   for(let j=1;j<N-1;j++)idx.push(6*N,6*N+j,6*N+j+1);
   const shell=new T.BufferGeometry();shell.setAttribute('position',new T.Float32BufferAttribute(verts,3));shell.setIndex(idx);shell.computeVertexNormals();
   const housing=add(g,shell,coach?0x303238:0x1c2023,0,0,0);
   if(!inside)addMirrorCollision(housing,g);
   {
    ring(g,0,0,-.003,w+.026,h+.026,r+.013,.015,black);
    ring(g,0,0,-.004,w+.006,h+.006,r+.003,.004,steel);
   }
  }
  return (x,y,z)=>new T.Vector3(x,y,z).applyQuaternion(g.quaternion).add(g.position).toArray();
 }
 for(const a of [1,-1]){
  const left=a===1;
  const at=mount(left?'L':'R',a*(left?1.52:1.56),coach?2.339:2.407,left?(coach?-.316:-.201):.51,
   [left?.055:-.056,coach?-.304:-.35,-1],coach?41:47,coach?.214:.223,coach?.408:.441);
  const top=at(0,coach?.206:.22,.035);
  if(coach){
   const z=front-(left?.245:.106);
   box(root,a*1.248,2.527,z,.08,.171,.112,steel);
   for(const y of [2.464,2.586])brace(root,[a*1.278,y,z],[a*1.304,y,z],.02,metal);
   const joint=[a*1.405,2.636,left?z-.018:front+.257];
   bend([[a*1.295,2.586,z],joint,[top[0],2.627,top[2]],top],.017,steel);
   brace(root,[a*1.295,2.464,z],joint,.012,steel);
   brace(root,top,at(0,left?-.123:-.175,.085),.013,steel);
   for(const y of [-.123,.126])brace(root,at(0,y,.055),at(0,y,.106),.024,black);
  }else{
   const z=front-.112;
   box(root,a*1.212,2.826,z,.145,.138,.152,black);
   bend([[a*1.231,2.827,z],[a*1.345,2.837,left?z-.045:front+.15],[top[0]-a*.044,2.776,top[2]-.03],[top[0],2.702,top[2]],top],.045,carbon);
   brace(root,at(0,.17,.05),at(0,.252,.042),.049,black);
  }
  if(left)continue;
  const sub=mount('C',-1.438,coach?1.968:2.009,.494,[1,-1.46,-.155],104,.254,.254,true);
  const base=at(0,-.169,.047),pin=sub(0,0,.06);
  bend([base,at(0,-.254,.088),pin],.012,steel);
  brace(root,pin,sub(0,0,.08),.018,black);
 }
 if(coach){
  const back=mount('I',0,2.765,-.326,[.02,-.127,-1],54,.286,.181);
  rod(root,[0,3.036,front-.26],back(0,0,.031),.014,black);
 }
}
// 鏡頭都在 1.5 m 以上，車內低處朝下的面看不到，不畫。停放車另外略過極小零件。
function dropHiddenTrim(trim,parked,skip=new Set()){
 trim.updateMatrixWorld(true);
 const box=new T.Box3(),size=new T.Vector3(),a=new T.Vector3(),b=new T.Vector3(),c=new T.Vector3(),tiny=[];
 const toBus=new T.Matrix4().copy(trim.matrixWorld).invert(),m4=new T.Matrix4();
 trim.traverseVisible(m=>{
  if(!m.isMesh||m.isSkinnedMesh||m.material.map||m.material.transparent||!m.material.isMeshPhongMaterial)return;
  for(let p=m;p!==trim;p=p.parent)if(skip.has(p))return;
  box.setFromObject(m).getSize(size);
  if(parked&&Math.max(size.x,size.y,size.z)<.07){tiny.push(m);return;}
  const g=m.geometry.index?m.geometry.toNonIndexed():m.geometry.clone(),p=g.attributes.position,keep=[];
  m4.multiplyMatrices(toBus,m.matrixWorld);
  for(let i=0;i<p.count;i+=3){
   a.fromBufferAttribute(p,i).applyMatrix4(m4);b.fromBufferAttribute(p,i+1).applyMatrix4(m4);c.fromBufferAttribute(p,i+2).applyMatrix4(m4);
   const top=Math.max(a.y,b.y,c.y);
   const n=b.sub(a).cross(c.sub(a)),len=n.length();
   if(len<1e-9||(top<1.5&&n.y<-.995*len))continue;
   keep.push(i,i+1,i+2);
  }
  if(keep.length===p.count){g.dispose();return;}
  for(const k in g.attributes){
   const {array,itemSize}=g.attributes[k],out=new array.constructor(keep.length*itemSize);
   keep.forEach((v,i)=>{for(let j=0;j<itemSize;j++)out[i*itemSize+j]=array[v*itemSize+j];});
   g.setAttribute(k,new T.BufferAttribute(out,itemSize));
  }
  g.clearGroups();
  if(!sharedGeos.has(m.geometry))m.geometry.dispose();
  m.geometry=g;
 });
 for(const m of tiny)m.removeFromParent();
}
function mergeAndDispose(root,accept){
 const gone=[];
 root.traverse(o=>{
  if(!o.isMesh||o.isInstancedMesh||o.isSkinnedMesh||o===root||Array.isArray(o.material))return;
  if(accept&&!accept(o))return;
  for(let p=o;p&&p!==root;p=p.parent)if(!p.visible)return;
  if(!sharedGeos.has(o.geometry))gone.push(o.geometry);
 });
 mergeStatic(root,accept);
 for(const g of gone)g.dispose();
}
function batchParts(root,skip=new Set()){
 const meshes=[];
 root.updateWorldMatrix(true,true);
 root.traverseVisible(m=>{
  if(!m.isMesh||m.material.transparent||m.material.map||!m.material.isMeshPhongMaterial)return;
  for(let p=m;p!==root;p=p.parent)if(skip.has(p))return;
  meshes.push(m);
 });
 if(!meshes.length)return;
 const batch=group(root,0,0,0);
 for(const m of meshes){
  const count=m.geometry.attributes.position.count;
  if(!m.geometry.attributes.color){
   const color=new Float32Array(count*3);
   for(let i=0;i<count;i++)m.material.color.toArray(color,i*3);
   m.geometry.setAttribute('color',new T.BufferAttribute(color,3));
  }
  if(!m.geometry.attributes.aSpec){
   const spec=new Float32Array(count);
   if(m.material!==unifiedFinish&&m.material.specular.getHex()===0xffffff)spec.fill(1);
   m.geometry.setAttribute('aSpec',new T.BufferAttribute(spec,1));
  }
  m.material=unifiedFinish;
  batch.attach(m);
 }
 mergeAndDispose(batch);
}
function buildClosedDoors(rig){
 const closed=group(rig.doorRoot,0,0,0);
 rig.doorRoot.updateMatrixWorld(true);
 for(const {g} of rig.leaves){
  g.traverseVisible(m=>{
   if(!m.isMesh)return;
   const copy=new T.Mesh(m.geometry.clone(),m.material);
   copy.renderOrder=m.renderOrder;
   m.updateWorldMatrix(true,false);
   copy.applyMatrix4(m.matrixWorld);
   closed.add(copy);
  });
 }
 mergeAndDispose(closed);
 rig.closedDoors=closed;
 closed.visible=true;
 for(const {g} of rig.leaves)g.visible=false;
}
function pruneEmpty(node,keep,skip){
 for(let i=node.children.length-1;i>=0;i--){
  const c=node.children[i];
  if(c.isMesh||c.isBone||c.isSkinnedMesh||(skip&&skip.has(c)))continue;
  pruneEmpty(c,keep,skip);
  if(!c.children.length&&!keep.has(c))node.remove(c);
 }
}
function finishBatches(rig,trim,body,noCabin,coach){
 rig.mesh.updateMatrixWorld(true);
 // 停放公車（總站與駕訓班教練車）不會切換視角、開門、轉輪或動雨刷，整車含車門一次合批。
 if(noCabin){
  rig.driverPosts.visible=false;
  dropHiddenTrim(trim,true);
  batchParts(trim,new Set([rig.driverPosts]));
  batchParts(rig.mesh,new Set([rig.driverPosts,trim]));
  bakeGlassAndLamps(rig.mesh,rig,true);
  // 停放公車車內熄燈，壓暗內裝頂點色與車外日照拉出明暗層次，合批數不變。
  const interiorLight=parkedLight(coach);
  trim.traverseVisible(m=>{
   const c=m.isMesh&&!m.material.transparent&&m.geometry.attributes.color;
   if(!c)return;
   for(let i=0;i<c.array.length;i++)c.array[i]*=interiorLight;
   c.needsUpdate=true;
  });
  mergeAndDispose(rig.mesh,m=>{
   for(let p=m;p&&p!==rig.mesh;p=p.parent)if(!p.visible)return false;
   return !m.isSkinnedMesh&&m.name!=='shadow'&&m.geometry.drawRange.count===Infinity;
  });
  pruneEmpty(rig.mesh,new Set([rig.ext,rig.cabin,rig.doorRoot]));
  return;
 }
 // 與 body 同步在駕駛座視角隱藏的外觀群組併入 body 一起合批，鏡子與車外大幅減繪製次數。
 for(const sub of [rig.mirrorGroup,rig.outerPosts,rig.cluster,rig.displayStand,rig.displayScreen])body.attach(sub);
 const independent=new Set([rig.desk,rig.driverPosts,rig.wheel,...rig.leaves.map(l=>l.lip),...rig.wipers,...Object.values(rig.controls)]);
 dropHiddenTrim(trim,false,independent);
 for(const base of [body,trim,rig.desk,rig.wheel,...rig.leaves.map(l=>l.g)])batchParts(base,independent);
 // 貼圖圖集、車內頂燈、投幣箱透明玻璃與車燈各自合批。
 for(const base of [body,trim,rig.desk]){
  const eligible=m=>{
   for(let p=m;p!==base;p=p.parent)if(independent.has(p))return false;
   return !!m.material.map||m.material===lampWhite||m.material===fareboxGlass;
  };
  const matCount=new Map();
  base.traverseVisible(m=>{if(m.isMesh&&eligible(m))matCount.set(m.material,(matCount.get(m.material)||0)+1)});
  mergeAndDispose(base,m=>eligible(m)&&matCount.get(m.material)>1);
 }
 // 同一側方向燈共用材質，煞車與倒車燈各自合併；外殼非透明非貼圖（含車角圓柱）一併合併。
 const lamps=new Set(rig.lampMats);
 mergeAndDispose(body,m=>lamps.has(m.material)||(!m.material.transparent&&!m.material.map&&!m.material.isMeshPhongMaterial));
 rig.driverPosts.visible=true;
 batchParts(rig.driverPosts);
 rig.driverPosts.visible=false;
 buildClosedDoors(rig);
 // 四輪以 GPU 頂點著色器旋轉與轉向，6 次繪製合併為 2 次（輪胎螺帽 1 次 + 輪面 1 次）。
 if(rig.wheels.length===4){
  const u={uRoll:{value:0},uSteer:{value:0},uLift:{value:new T.Vector4(0,0,0,0)}};
  rig.wheelUniforms=u;
  const wheelBodyMat=makeBusWheelMat(unifiedFinish,u,'busWheelBody');
  const wheelFaceMat=makeBusWheelMat(wheelAtlas.mat,u,'busWheelFace');
  const frontSet=new Set(rig.frontWheels);
  rig.axles.updateMatrixWorld(true);
  for(const w of rig.wheels){
   const isFront=frontSet.has(w)?1:0,cx=w.position.x,cz=w.position.z;
   w.traverseVisible(m=>{
    if(!m.isMesh)return;
    const count=m.geometry.attributes.position.count;
    const aw=new Float32Array(count*3);
    for(let i=0;i<count;i++){aw[i*3]=isFront;aw[i*3+1]=cx;aw[i*3+2]=cz;}
    m.geometry.setAttribute('aWheel',new T.BufferAttribute(aw,3));
    if(m.material.map){m.material=wheelFaceMat;return;}
    if(!m.geometry.attributes.aSpec)m.geometry.setAttribute('aSpec',new T.BufferAttribute(new Float32Array(count),1));
    m.material=wheelBodyMat;
   });
  }
  mergeAndDispose(rig.axles);
  rig.wheels=[];
  rig.frontWheels=[];
 }
 const keep=new Set([rig.ext,rig.cabin,rig.doorRoot,rig.cabGrp,body,trim,rig.axles,rig.desk,rig.wheel,rig.driverPosts,rig.closedDoors,...rig.wipers,...rig.wipers.map(w=>w.parallel).filter(Boolean),...Object.values(rig.controls),...rig.leaves.map(l=>l.g),...rig.leaves.map(l=>l.lip).filter(Boolean)]);
 const skipPrune=new Set([rig.cabGrp,...Object.values(rig.controls)]);
 pruneEmpty(rig.mesh,keep,skipPrune);
}
// 車內外看板共用 18 排 LED 格線。先畫完整字形，再疊格線以保留細筆畫。
export function drawLedGrid(ctx,w,h){
 const pitch=h/18, gap=pitch/4;
 ctx.fillStyle='#11171d80';
 for(let x=0;x<w;x+=pitch)ctx.fillRect(x,0,gap,h);
 for(let y=0;y<h;y+=pitch)ctx.fillRect(0,y,w,gap);
}

// 乘客看板與駕駛螢幕共用一張貼圖，只在站名或營運狀態變動時重畫。
function stopPanel(rig,p,z,w,h,mini){
 if(!rig.stopAtlas){
  const canvas=document.createElement('canvas');canvas.width=1024;canvas.height=512;
  const tex=new T.CanvasTexture(canvas);tex.colorSpace=T.SRGBColorSpace;tex.anisotropy=8;
  rig.stopAtlas={ctx:canvas.getContext('2d'),tex,mat:new T.MeshBasicMaterial({map:tex})};
 }
 const {ctx,tex,mat}=rig.stopAtlas;
 const cw=mini?384:1024,ch=Math.round(cw*h/w),oy=mini?220:0;
 const geo=new T.PlaneGeometry(w,h),uv=geo.attributes.uv;
 for(let i=0;i<uv.count;i++)uv.setXY(i,uv.getX(i)*cw/1024,1-(oy+(1-uv.getY(i))*ch)/512);
 add(p,geo,mat,0,0,z);
 rig.panels.push(name=>{
  ctx.save();
  ctx.beginPath();ctx.rect(0,oy,cw,ch);ctx.clip();
  ctx.translate(0,oy);ctx.scale(cw/w,ch/h);
  if(name===null){
   ctx.fillStyle='#0c1317';ctx.fillRect(0,0,w,h);
  }else{
   ctx.fillStyle=mini?'#153445':'#0c1317';ctx.fillRect(0,0,w,h);
   if(mini){
    text(ctx,'行車資訊',w*.5,h*.216,w*.56,h*.237,'#97d8ec');
    text(ctx,name?'下一站　'+name:'不載客',w*.5,h*.61,w*.88,h*.29,'#ffe092');
    ctx.fillStyle='#50b7a1';ctx.fillRect(.016,.112,.199,.004);
   }else{
    if(name)text(ctx,'下一站',.238,.109,.318,.098,'#77e495');
    text(ctx,name||'不載客',name?.83:w/2,.109,name?.68:.41,.111,'#ffae2d');
    drawLedGrid(ctx,w,h);
   }
  }
  ctx.restore();
  tex.needsUpdate=true;
 });
}

// 切出車頭幾何供第一人稱合批使用，左右轉頭仍保留前門與側窗。
function clipFrontGeometry(m,invExt,zCut){
 const src=m.geometry,pos=src.attributes.position;
 const matrix=new T.Matrix4().multiplyMatrices(invExt,m.matrixWorld),point=new T.Vector3();
 const keep=new Uint8Array(pos.count);
 let any=false;
 for(let i=0;i<pos.count;i++){
  if(point.fromBufferAttribute(pos,i).applyMatrix4(matrix).z>zCut){keep[i]=1;any=true;}
 }
 if(!any)return null;
 if(!src.index||m.material.transparent||pos.count<75)return src.clone();
 const idx=src.index.array,front=[];
 for(let i=0;i<idx.length;i+=3){
  if(keep[idx[i]]||keep[idx[i+1]]||keep[idx[i+2]])front.push(idx[i],idx[i+1],idx[i+2]);
 }
 if(!front.length)return null;
 if(front.length===idx.length)return src.clone();
 const geo=src.clone();
 geo.setIndex(front);
 return geo;
}

function bakeGlassAndLamps(root,rig,staticLamps=false){
 const lampMats=rig.lampMats;
 let busLampMat=null;
 const toFinish=(m,specVal,col)=>{
  const g=m.geometry,n=g.attributes.position.count;
  if(!g.attributes.normal)g.computeVertexNormals();
  if(col){
   const c=new Float32Array(n*3);
   for(let i=0;i<n;i++){c[i*3]=col.r;c[i*3+1]=col.g;c[i*3+2]=col.b;}
   g.setAttribute('color',new T.BufferAttribute(c,3));
  }
  const a=new Float32Array(n);a.fill(specVal);
  g.setAttribute('aSpec',new T.BufferAttribute(a,1));
  m.material=unifiedFinish;
 };
 root.traverseVisible(m=>{
  if(!m.isMesh||m.isSkinnedMesh)return;
  const mat=m.material;
  const li=lampMats.indexOf(mat);
  if(li>=0){
   if(staticLamps){toFinish(m,-2,mat.color);return;}
   if(!busLampMat)busLampMat=makeBusLampMat(rig);
   const n=m.geometry.attributes.position.count,a=new Float32Array(n);
   a.fill(li);
   m.geometry.setAttribute('aLamp',new T.BufferAttribute(a,1));
   m.material=busLampMat;
   return;
  }
  if(mat===lampWhite){toFinish(m,staticLamps?-1:-2,staticLamps?new T.Color(0x889096):mat.color);return;}
  if(mat.isMeshLambertMaterial&&mat.vertexColors&&!mat.transparent&&!mat.map){toFinish(m,-1,null);return;}
  if(mat.isMeshPhongMaterial&&mat.transparent&&!mat.map){
   const n=m.geometry.attributes.position.count,c=new Float32Array(n*4),col=mat.color,op=mat.opacity;
   for(let i=0;i<n;i++){const o=i*4;c[o]=col.r;c[o+1]=col.g;c[o+2]=col.b;c[o+3]=op;}
   m.geometry.setAttribute('color',new T.BufferAttribute(c,4));
   m.material=unifiedGlass;
   m.renderOrder=2;
  }
 });
}

function buildViewStatics(rig,trim,body){
 rig.ext.updateMatrixWorld(true);
 // 活動雨刷先移到 rig.ext 底下，避免隨 trim 移除。
 for(const w of rig.wipers)rig.ext.attach(w);
 // 活動控制件與方向盤留在 rig.desk 下，其餘靜態件併入雙視角靜態快取。
 const ctrlList=Object.values(rig.controls);
 const keepOnDesk=new Set([rig.wheel,...ctrlList]);
 const inSet=(m,root,set)=>{for(let p=m;p&&p!==root;p=p.parent)if(set.has(p))return true;return false;};
 const deskStatics=[];
 rig.desk.traverseVisible(m=>{if(m.isMesh&&!inSet(m,rig.desk,keepOnDesk))deskStatics.push(m);});
 const extStatics=rig.ext.children.filter(m=>m.isMesh&&!m.isSkinnedMesh&&m.name!=='shadow'&&m.geometry.drawRange.count===Infinity);
 const invExt=rig.ext.matrixWorld.clone().invert(),rel=new T.Matrix4();
 const cloneInto=(dst,srcMesh,geo,invBase=invExt)=>{
  const copy=new T.Mesh(geo,srcMesh.material);
  copy.renderOrder=srcMesh.renderOrder;
  rel.multiplyMatrices(invBase,srcMesh.matrixWorld);
  copy.applyMatrix4(rel);
  dst.add(copy);
 };
 // 控制鈕先定位於靜止態（door=-0.19、hazard=0.037、ign=0），供靜止合批使用。
 rig.controls.door.rotation.x=-.19;
 rig.mesh.updateMatrixWorld(true);
 const cloneSubtree=(dst,src,invBase=invExt)=>{
  src.traverseVisible(m=>{if(m.isMesh)cloneInto(dst,m,m.geometry.clone(),invBase);});
 };

 // 1. 車外／鏡子用：exteriorStatic（活動件分開）與 exteriorIdle（含關門、靜止雨刷、靜止按鈕，0 額外繪製）。
 const exteriorStatic=group(rig.ext,0,0,0);
 rig.driverPosts.visible=false;
 const collectExt=(dst,root,skipSet)=>{
  root.traverseVisible(m=>{
   if(!m.isMesh||m.isSkinnedMesh||(skipSet&&inSet(m,root,skipSet)))return;
   cloneInto(dst,m,m.geometry.clone());
  });
 };
 const populateExt=(dst)=>{
  collectExt(dst,body);
  collectExt(dst,trim,new Set([rig.desk,rig.driverPosts]));
  for(const m of deskStatics)cloneInto(dst,m,m.geometry.clone());
  for(const m of extStatics)cloneInto(dst,m,m.geometry.clone());
 };
 populateExt(exteriorStatic);
 bakeGlassAndLamps(exteriorStatic,rig);
 mergeAndDispose(exteriorStatic);

 const exteriorIdle=group(rig.ext,0,0,0);
 populateExt(exteriorIdle);
 cloneSubtree(exteriorIdle,rig.closedDoors);
 for(const w of rig.wipers)cloneSubtree(exteriorIdle,w);
 for(const c of ctrlList)cloneSubtree(exteriorIdle,c);
 bakeGlassAndLamps(exteriorIdle,rig);
 mergeAndDispose(exteriorIdle);

 // 2. 駕駛座視角用：driverStatic（活動件分開）與 driverIdle（含關門、靜止雨刷、靜止按鈕）。
 const y=rig.desk.position.y,zCut=rig.zf-3.7;
 rig.desk.position.y=y-.078;
 rig.driverPosts.visible=true;
 rig.mesh.updateMatrixWorld(true);
 const populateDriver=(dst)=>{
  const addFront=(m)=>{
   const g=clipFrontGeometry(m,invExt,zCut);
   if(g)cloneInto(dst,m,g);
  };
  trim.traverseVisible(m=>{
   if(!m.isMesh||m.isSkinnedMesh||inSet(m,trim,new Set([rig.desk,rig.driverPosts])))return;
   addFront(m);
  });
  for(const m of extStatics)addFront(m);
  for(const m of deskStatics)cloneInto(dst,m,m.geometry.clone());
  rig.driverPosts.traverseVisible(m=>{if(m.isMesh)cloneInto(dst,m,m.geometry.clone());});
 };
 const driverStatic=group(rig.ext,0,0,0);
 populateDriver(driverStatic);
 bakeGlassAndLamps(driverStatic,rig);
 mergeAndDispose(driverStatic);

 const driverIdle=group(rig.ext,0,0,0);
 populateDriver(driverIdle);
 cloneSubtree(driverIdle,rig.closedDoors);
 for(const w of rig.wipers)cloneSubtree(driverIdle,w);
 for(const c of ctrlList)cloneSubtree(driverIdle,c);
 bakeGlassAndLamps(driverIdle,rig);
 mergeAndDispose(driverIdle);

 rig.desk.position.y=y;
 rig.driverPosts.visible=false;
 rig.mesh.updateMatrixWorld(true);

 // 3. 個別靜止快取（當三者中僅部分活動時使用）。
 const idleWipers=group(rig.ext,0,0,0);
 for(const w of rig.wipers)cloneSubtree(idleWipers,w);
 mergeAndDispose(idleWipers);

 const invDesk=rig.desk.matrixWorld.clone().invert();
 const idleControls=group(rig.desk,0,0,0);
 for(const c of ctrlList)cloneSubtree(idleControls,c,invDesk);
 mergeAndDispose(idleControls);
 keepOnDesk.add(idleControls);

 // 釋放已被合批取代的原始靜態網格，降低幾何數與節點數。
 rig.ext.attach(rig.desk);
 const disposeTree=(node)=>{
  node.traverse(o=>{if(o.isMesh&&!sharedGeos.has(o.geometry))o.geometry.dispose();});
  if(node.parent)node.parent.remove(node);
 };
 disposeTree(body);
 disposeTree(trim);
 for(const m of deskStatics){if(!sharedGeos.has(m.geometry))m.geometry.dispose();if(m.parent)m.parent.remove(m);}
 for(const m of extStatics){if(!sharedGeos.has(m.geometry))m.geometry.dispose();if(m.parent)m.parent.remove(m);}
 pruneEmpty(rig.desk,keepOnDesk,new Set(ctrlList));

 let driverMode=false,doorsOpen=false,wipersActive=false,controlsActive=false;
 const syncVis=()=>{
  const allIdle=!doorsOpen&&!wipersActive&&!controlsActive;
  exteriorIdle.visible=!driverMode&&allIdle;
  exteriorStatic.visible=!driverMode&&!allIdle;
  driverIdle.visible=driverMode&&allIdle;
  driverStatic.visible=driverMode&&!allIdle;
  rig.closedDoors.visible=!doorsOpen&&!allIdle;
  for(const {g} of rig.leaves)g.visible=doorsOpen;
  idleWipers.visible=!wipersActive&&!allIdle;
  for(const w of rig.wipers)w.visible=wipersActive;
  idleControls.visible=!controlsActive&&!allIdle;
  for(const c of ctrlList)c.visible=controlsActive;
 };
 const origSetDoorT=rig.setDoorT;
 rig.setDoorT=t=>{
  origSetDoorT(t);
  const open=t>0;
  if(open!==doorsOpen){doorsOpen=open;syncVis();}
  else if(!open&&!wipersActive&&!controlsActive)rig.closedDoors.visible=false;
 };
 rig.setWipersActive=on=>{if(on!==wipersActive){wipersActive=on;syncVis();}};
 rig.setControlsActive=on=>{if(on!==controlsActive){controlsActive=on;syncVis();}};
 syncVis();
 return {setMode(active){driverMode=active;syncVis();}};
}

export function dressBus(rig,spec,opts){
 const s={...spec,signMat:rig.signMat,parked:!!opts.noCabin};
 const n=s.oneDoor?(opts.noCabin?(s.paint===0xe9e9e4?'529-FS':s.paint===0x2a62c9?'526-FS':'523-FS'):'518-FS'):s.plates?[]:'KKA-8256';   // plates：同一台模型要畫成多台時，車號的位置先記下來，由 fleetNumbers 各台分開畫
 rig.panels=[];
 buildMirrors(rig,s);
 const trim=group(rig.ext,0,0,0),body=group(rig.ext,0,0,0);
 fascia(body,s,n,rig);
 parkedCabin=!!opts.noCabin;
 finishInterior(trim,s,rig);
 parkedCabin=false;
 sides(body,s,n,rig);
 rig.steeringWheel=rig.wheel;
 rig.setDoorT(0);
 if(!s.oneDoor){
  let last;
  rig.setNextStop=(name)=>{
   const value=name===null?null:(name||'');
   if(value===last)return;
   last=value;
   for(const draw of rig.panels)draw(value);
  };
  rig.setNextStop(opts.noCabin?null:'');
 }
 if(s.plates){
  rig.mesh.updateMatrixWorld(true);
  const inv=new T.Matrix4().copy(rig.mesh.matrixWorld).invert();
  rig.numbers=fleetNumbers(n.map(o=>({...o,m:new T.Matrix4().multiplyMatrices(inv,o.p.matrixWorld).multiply(new T.Matrix4().makeTranslation(o.x,o.y,o.z))})),s.plates);
 }
 if(!opts.noCabin){
  const lights=[];
  body.traverse(o=>{if(o.isMesh&&rig.lampMats.includes(o.material))lights.push(o);});
  trim.traverse(o=>{if(o.material===lampWhite)lights.push(o);});
  rig.glow=localGlow(rig.ext,lights);
 }
 finishBatches(rig,trim,body,!!opts.noCabin,s.oneDoor);
 if(opts.noCabin)return;
 const views=buildViewStatics(rig,trim,body);
 rig.ext.add(rig.glow.mesh);
 const y=rig.desk.position.y,wy=rig.wheel.position.y;
 rig.setDriverView=active=>{
  views.setMode(active);
  if(rig.glow){
   rig.glow.mesh.userData._driverHidden=active;
   if(active)rig.glow.mesh.visible=false;
  }
  rig.cabGrp.visible=!active;
  rig.axles.visible=!active;
  rig.desk.position.y=y-(active?.078:0);
  rig.wheel.position.y=wy+(active?.032:0);
  // 遊戲關閉場景矩陣自動更新，只有座艙局部位移需要補更新。
  rig.desk.updateMatrixWorld(true);
 };
}