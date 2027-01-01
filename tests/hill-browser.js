// 遊戲分頁執行 (await import('./tests/hill-browser.js')).check()。測完重載分頁。
import { warp, unwarp, rpmPerMs } from '../js/config.js';
import { hillDistance, ridge, ascent, descent, turnAround, hillY } from '../js/hill.js';
import { hillPose } from '../js/hill-traffic.js';
import { input, placeBusAt, refreshGrid } from '../js/state.js';
import { updateBus, syncBusMesh } from '../js/bus.js';
import { setNextStop } from '../js/service.js';
import { body, rect, SHAPES, gap } from '../js/collide.js';
import { addTrafficCar, busBody, resetTraffic, polesNear } from '../js/traffic.js';
import { THREE, scene, OBSTACLES } from '../js/world.js';

function park(x,z,h=Math.PI/2) {
  placeBusAt(x,z,h);
  refreshGrid();
  syncBusMesh();
}

function pavement() {
  const road = scene.children.find(o => o.userData.perfCat === '山坡路' && o.material.vertexColors && o.material.map);
  const ray = new THREE.Raycaster();
  ray.ray.direction.set(0,-1,0);
  // 看不到的分格不畫（drawRange 為 0），射線也打不到。先顯示整片路面，量完還原
  const g=road.geometry, {start,count}=g.drawRange;
  let error = 0;
  g.setDrawRange(0,Infinity);
  try {
    for (let i=40; i<805; i+=1.5) {
      const {x,z,h} = hillPose(i);
      for (const side of [-1,1]) {
        const u=x+side*Math.cos(h), v=z-side*Math.sin(h);
        if (u<740 && v<115.5) continue;
        const p=warp(u,v);
        ray.ray.origin.set(p.x,30,p.z);
        const r=ray.intersectObject(road)[0];
        if (!r) throw Error('路面缺口 '+[u,v]);
        if(Math.abs(r.point.y-hillY(u,v))>.015) throw Error('接地偏差 '+[u,v,r.point.y,hillY(u,v)]);
        error=Math.max(error,Math.abs(r.point.y-hillY(u,v)));
      }
    }
  } finally { g.setDrawRange(start,count); }
  if (error>.015) throw Error('接地誤差 '+error);
  return error;
}

// 固定速率，只接管油門和方向盤目標，轉向速率、碰撞、懸吊與扣分仍由遊戲處理。
function drive(s) {
  s.loadLevel(3);
  setNextStop(5);
  resetTraffic({cars:1,scooters:1});
  const path=[], raw=[[710,111],...ascent,...turnAround.slice(1),...descent.slice(1),[710,91.5]];
  for (let i=1; i<raw.length; i++) {
    const [x,z]=raw[i-1], dx=raw[i][0]-x, dz=raw[i][1]-z, n=Math.ceil(Math.hypot(dx,dz)/.25);
    for (let j=0;j<n;j++) path.push(warp(x+dx*j/n,z+dz*j/n));
  }
  park(714,111);
  s.step(1);
  const b=s.bus;
  b.hand=false;
  let k=0, peak=0;
  for (let i=0; i<19000; i++) {
    while (k+1<path.length && Math.hypot(path[k].x-b.x,path[k].z-b.z)<5) k++;
    if (k===path.length-1) break;
    const a=Math.atan2(path[k].x-b.x,path[k].z-b.z)-b.h;
    const angle=-Math.atan2(12*Math.sin(a),5);
    s.input.drag=Math.sign(angle)*Math.min(1,(Math.abs(angle)*1.135/.85)**(1/1.15));
    b.v=3;
    s.eng.on=true;
    s.step(1);
    peak=Math.max(peak,b.y);
    if (b.impact>1.5 || b.v<1) throw Error('行駛受阻 '+[s.bg.x,s.bg.z]);
  }
  if (k!==path.length-1 || peak<19.99 || s.game.stats.penaltyTotal) throw Error(JSON.stringify(s.game.stats));
  return peak;
}

// 相同起速及油門，驗證恢復緩坡後兩檔都可爬升。迴轉前後的方向盤和油門測試分開。
function uphill(s,gear) {
  s.loadLevel(3);
  resetTraffic({});
  setNextStop(5);
  s.game.onboard=Array(30).fill(6);
  const [x,z]=ridge(8,1.75), [u,v]=ridge(9,1.75);
  park(x,z,Math.atan2(u-x,v-z));
  s.step(1);
  const b=s.bus;
  b.hand=false;
  b.v=2.2;
  Object.assign(s.eng,{on:true,gear,rpm:b.v*rpmPerMs(gear)});
  s.input.gas=1;
  for(let i=0;i<800 && b.v>0 && s.bg.x>746;i++) {
    const target=warp(...ridge(785-s.bg.x,1.75));
    const a=Math.atan2(target.x-b.x,target.z-b.z)-b.h;
    const angle=-Math.atan2(12*Math.sin(a),5);
    s.input.drag=Math.sign(angle)*Math.min(1,(Math.abs(angle)*(1+.045*b.v)/.85)**(1/1.15));
    s.step(1);
  }
  if (s.game.stats.penaltyTotal) throw Error(JSON.stringify(s.game.stats.penalties));
  return s.bg.x;
}

function trees(s) {
  for (const [x,z,h] of [[670,91,Math.PI],[670,109,0],...[25,165,280,420,540].map(z=>[604,z,Math.PI/2])]) {
    s.loadLevel(3);
    resetTraffic({});
    park(x,z,h);
    s.bus.hand=false;
    s.step(1);
    for(let i=0;i<160;i++) {
      s.bus.v=3;
      s.step(1);
      if (s.bus.v<1) break;
    }
    if (!s.game.stats.penalties['撞到樹'] || s.game.stats.penalties['撞到圍牆']) throw Error('林帶碰撞錯誤 '+[x,z,s.bus.lastHit]);
  }
}

// 在空曠的延伸段擺入靜止車輛，另測摩托車與轎車橫置時的碰撞。
function vehicleContacts(s) {
  const b=s.bus;
  for(const kind of ['car','taxi','truck','scooter','bus']) for(const dir of [1,-1]) for(const cross of [false,true]) {
    s.loadLevel(3);
    resetTraffic({});
    park(855,114);
    const h=b.h+(cross ? Math.PI/2 : 0), center=busBody();
    const x=center.x+dir*14*center.fx,z=center.z+dir*14*center.fz;
    const target=body(SHAPES[kind],x,z,h);
    const mid=kind==='bus'?2.7:0;
    const position={x:x-mid*Math.sin(h),z:z-mid*Math.cos(h)};
    addTrafficCar({kind,parked:true,active:true,...unwarp(position.x,position.z),h,mesh:{position,rotation:{y:h}}});
    b.lastHit=null;b.hand=false;
    for(let k=0;k<120 && !b.lastHit;k++) { b.v=dir*15;updateBus(1/60); }
    const distance=gap(busBody(),target);
    if (b.lastHit!==(kind==='scooter'?'碰撞機車':'碰撞車輛') || distance<-.001 || distance>.01)
      throw Error('車輛接觸 '+[kind,dir,cross,b.lastHit,distance]);
  }
}

function railContacts(s) {
  const rails=OBSTACLES.filter(p=>p.name==='撞到護欄').map(p=>p.collision);
  // 碰撞體沿長度兩端各多包 1 cm，還原橫梁端點核對所有接縫。
  const end=(c,k)=>{
    const d=k*(c.parts[0].hl-.01);
    return [c.x+c.fx*d,c.z+c.fz*d];
  };
  for(let i=1;i<rails.length;i++) {
    const [x,z]=end(rails[i-1],1), [u,v]=end(rails[i],-1);
    if(Math.hypot(x-u,z-v)>.001) throw Error('護欄斷點 '+i);
  }
  // 只量低處車身與橫梁的平面間隙，排除高於護欄的鏡架。
  const panels=rails.map(c=>body([rect(.105,c.parts[0].hl-.01,0,-2,25)],c.x,c.z,Math.atan2(c.fx,c.fz)));
  const lower=SHAPES.bus.slice(0,SHAPES.bus.base);
  for(const side of [1,-1]) {
    const {x,z}=warp(...ridge(30,side*4.75));
    const dist=c=>Math.hypot(c.x-x,c.z-z);
    const c=rails.reduce((a,b)=>dist(a)<dist(b)?a:b);
    if(!(dist(c)<1)) throw Error('缺少坡道護欄 '+side);
    const h=Math.atan2(-c.fz,c.fx)+1.19, fx=Math.sin(h), fz=Math.cos(h);
    s.loadLevel(3);
    resetTraffic({});
    const b=s.bus;
    Object.assign(b,{x:c.x-fx*10.3+fz*1.28,z:c.z-fz*10.3-fx*1.28,h,hand:false,lastHit:null,v:0});
    refreshGrid();
    syncBusMesh();
    for(let k=0;k<70 && !b.lastHit;k++) { b.v=2; s.step(1); }
    const actor=body(lower,b.x+fx*2.7,b.z+fz*2.7,h,b.y);
    const clearance=Math.min(...panels.map(p=>gap(actor,p)));
    if(b.lastHit!=='撞到護欄'||Math.abs(clearance)>.015) throw Error('坡道護欄斜撞 '+[side,b.lastHit,clearance]);
  }
}

function collisions(s) {
  const counts={};
  for (const p of OBSTACLES) {
    if (p.x<=610) continue;
    if (!polesNear(p.x,p.z,2).includes(p)) throw Error('碰撞索引缺漏 '+p.name);
    if (p.name==='撞到擋牆' && Math.abs(p.z-113.31)>.01) throw Error('擋牆偏離路緣 '+p.x);
    counts[p.name]=(counts[p.name]??0)+1;
    if (!p.collision) continue;
    const c=p.collision;
    for (const kind of ['bus','car','scooter']) {
      const actor=body(SHAPES[kind],c.x,c.z,0,c.y+c.bounds.minY+.1);
      if (gap(actor,c)>=0) throw Error(kind+' 穿過 '+p.name);
    }
  }
  if (OBSTACLES.some(p=>p.name==='撞到圍牆' && p.x>607 && p.x<890 && p.z>=0 && p.z<=600)) {
    throw Error('東邊路仍有隱形牆');
  }
  for(const [x,z,h,expected] of [
    [728,105,0,'撞到擋牆'],[820,150,52*Math.PI/180,'撞到路障'],
    [822,229,0,'撞到護欄'],[829,101,Math.PI/2,null],[887,101,Math.PI/2,'撞到圍牆'],
    [770,210,0,'撞到候車亭'],[781,107,0,'撞到矮籬'],
    [770,212,Math.PI*.61,'撞到護欄'],
  ]) {
    s.loadLevel(3);
    resetTraffic({});
    park(x,z,h);
    s.bus.lastHit=null;
    s.bus.hand=false;
    for(let i=0;i<100 && !s.bus.lastHit;i++) {
      s.bus.v=3;
      s.step(1);
    }
    if (s.bus.lastHit!==expected) throw Error([x,z,expected,s.bus.lastHit].join(' '));
  }
  s.loadLevel(3);resetTraffic({});
  park(829,114,Math.PI/2);
  s.bus.lastHit=null;s.bus.hand=false;
  for(let k=0;k<300&&!s.bus.lastHit;k++){s.bus.v=17;s.step(1);}
  if(s.bus.lastHit!=='撞到圍牆') throw Error('北環大道東端 '+s.bus.lastHit);
  // 東端開口用市區公車低速一把左迴轉，車身四角均須留在路面上。
  park(875,115,Math.PI/2);
  const b=s.bus;
  b.hand=false;b.lastHit=null;
  input.drag=-.81;b.steerFrac=input.drag;
  const start=b.h;
  try {
    for(let i=0;i<750 && b.h-start<Math.PI;i++) {
      b.v=3;updateBus(1/60);
      if(b.lastHit)throw Error('東端迴轉 '+b.lastHit);
      const c=busBody();
      for(const l of [-1.29,1.29]) for(const d of [-6.15,6.15]) {
        const p=unwarp(c.x+c.fx*d+c.fz*l,c.z+c.fz*d-c.fx*l);
        if(hillDistance(p.x,p.z)>=0) throw Error('迴轉越界 '+[p.x,p.z]);
      }
    }
    if(b.h-start<Math.PI)throw Error('未完成迴轉');
  } finally { input.drag=null; }
  const marker=OBSTACLES.find(p=>p.name==='撞到反光牌' && p.x>740 && p.z<110);
  if(!marker) throw Error('分隔島缺反光牌');
  s.loadLevel(3);resetTraffic({});
  park(marker.x+8,marker.z,-Math.PI/2);
  s.bus.lastHit=null;s.bus.hand=false;
  for(let k=0;k<80&&!s.bus.lastHit;k++){s.bus.v=4;s.step(1);}
  if(s.bus.lastHit!==marker.name) throw Error('反光牌穿模 '+s.bus.lastHit);
  return counts;
}

// 迴車圈整圈護欄要一直等高（#38：有一段低了 48 公分）
export async function loopFence() {
  const {OBSTACLES}=await import('../js/world.js');
  const tops=OBSTACLES.filter(o=>o.name==='撞到護欄' && Math.abs(Math.hypot(o.x-822,o.z-212)-26.95)<.3).map(o=>o.collision.bounds.maxY);
  const low=Math.min(...tops), high=Math.max(...tops);
  if (tops.length<100 || high-low>.01) throw Error(`護欄不等高 ${[tops.length,low,high]}`);
  return {pieces:tops.length,top:low};
}
export function check() {
  const s=window.__sim;
  try {
    trees(s);
    const contacts=collisions(s);
    vehicleContacts(s);
    railContacts(s);
    const first=uphill(s,'1'), second=uphill(s,'2');
    if (first>746 || second>746) throw Error('檔位爬坡結果 '+[first,second]);
    const error=pavement(), peak=drive(s);
    s.loadLevel(3);
    setNextStop(5);
    s.app.running=true;
    s.app.paused=false;
    park(772,111);
    s.step(900);
    const held=s.cars.find(c=>c.hillS!=null && Math.abs(c.x-757)<1 && Math.abs(c.z-ridge(23,-1.75)[1])<1 && c.v<.1);
    if (!held) throw Error('下山車未停讓');
    park(770,213.75);
    s.step(3);
    if (!s.zone.inZone || Math.abs(s.bus.y-20)>.01) throw Error('進站失敗');
    s.toggleDoors();
    s.step(1300);
    s.toggleDoors();
    if (s.game.next!==6) throw Error('未完成上下客');
    s.step(1500);
    if (held.hillS!=null || held.x>=700) throw Error('停讓後未回到北環大道');
    return {contacts,first,second,error,peak,next:s.game.next+1,exitX:held.x};
  } finally {
    s.app.paused=true;
  }
}

// 找破洞：沿自強路上下行、迴車圈與山腳，用第一視角和車外四個方向看山坡路。
// 路面或坡面朝下的面只有從裂縫或懸空處才看得到，看到就塗成洋紅色並計數。跑完要重新整理頁面。
export async function holes(from=0, to=Infinity) {
  const [state,view,world,hill,busModule,{warp}]=await Promise.all(['state','view','world','hill','bus','config'].map(n=>import(`../js/${n}.js`)));
  const sim=window.__sim, {scene,renderer,camera}=world, statue=warp(783.7,119.15);
  await sim.startLevel(3);
  scene.traverse(m=>{
    if (!m.isMesh || m.userData.perfCat!=='山坡路' || m.material.userData.holes) return;
    const material=m.material, compile=material.onBeforeCompile, key=material.customProgramCacheKey();
    material.userData.holes=true;
    // 護欄橫桿的底面本來就會從下方看到，所以護欄那個網格只看傾斜的面；地標雕像也排除
    const down=material.map ? 'n.y<-.35' : 'n.y<-.2 && n.y>-.97';
    material.onBeforeCompile=function(shader,r) {
      compile.call(this,shader,r);
      shader.vertexShader=shader.vertexShader.replace('void main() {','varying vec3 vAt;\nvoid main() {').replace('#include <project_vertex>','#include <project_vertex>\nvAt=(modelMatrix*vec4(transformed,1.)).xyz;');
      shader.fragmentShader=shader.fragmentShader.replace('void main() {','varying vec3 vAt;\nvoid main() {').replace(/}\s*$/,`
        vec3 n=normalize(cross(dFdx(vAt),dFdy(vAt)));
        if (dot(n,cameraPosition-vAt)<0.) n=-n;
        if (${down} && distance(vAt.xz,vec2(${statue.x.toFixed(2)},${statue.z.toFixed(2)}))>3.) gl_FragColor=vec4(1.,0.,1.,1.);}`);
    };
    material.customProgramCacheKey=()=>'holes'+!!material.map+key;
    material.needsUpdate=true;
  });
  const spots=[];
  for (let x=700;x<800;x+=6) spots.push([x,110,1.57],[x,106,1.57],[x,92,-1.57]);
  for (let s=0;s<hill.ridgeEnd-4;s+=5) for (const d of [1,-1]) {
    const a=hill.ridge(s,d*2.2), b=hill.ridge(s+1,d*2.2);
    spots.push([...a,Math.atan2((b[0]-a[0])*d,(b[1]-a[1])*d)]);
  }
  for (let a=0;a<6.28;a+=.5) spots.push([822+22*Math.cos(a),212+22*Math.sin(a),-a]);
  const canvas=document.createElement('canvas'); canvas.width=683; canvas.height=384;
  const g=canvas.getContext('2d',{willReadFrequently:true}), bad=[], last=Math.min(to,spots.length);
  for (let i=from;i<last;i++) {
    state.placeBusAt(...spots[i]);
    const {bus}=sim;
    bus.v=0; bus.hand=true; bus.y=hill.worldHillY(bus.x,bus.z);
    busModule.syncBusMesh();
    for (let k=0;k<5;k++) {
      sim.app.camMode=0;
      if (k) {   // 先切回駕駛座再切車外，鏡頭才會直接到位
        view.render(.016);
        Object.assign(sim.app.orbit,{yaw:k*1.57-.8,pitch:k%2 ? .12 : .45,dist:14}); sim.app.camMode=1;
      }
      view.render(.016); view.render(.016);
      const {x,y,z}=camera.position;
      if (y<hill.worldHillY(x,z)+1) continue;   // 車外鏡頭鑽進坡裡
      g.drawImage(renderer.domElement,0,0,683,384);
      const d=g.getImageData(0,0,683,384).data;
      let count=0;
      for (let j=0;j<d.length;j+=4) if (d[j]>200 && d[j+1]<70 && d[j+2]>200) count++;
      if (count>12) bad.push([...spots[i].slice(0,2).map(Math.round),k ? '車外'+k : '第一視角',count]);
    }
  }
  if (bad.length) throw Error(`看得到底面 ${bad.length} 處：${JSON.stringify(bad)}`);
  return {spots:last-from};
}