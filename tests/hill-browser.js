// 遊戲分頁執行 (await import('./tests/hill-browser.js')).check()。測完重載分頁。
import { warp, rpmPerMs } from '../js/config.js';
import { ridge, ascent, descent, turnAround, hillY } from '../js/hill.js';
import { hillPose } from '../js/hill-traffic.js';
import { placeBusAt, refreshGrid } from '../js/state.js';
import { syncBusMesh } from '../js/bus.js';
import { setNextStop } from '../js/service.js';
import { body, SHAPES, gap } from '../js/collide.js';
import { outsideCity } from '../js/roadnet.js';
import { resetTraffic, polesNear } from '../js/traffic.js';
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
  let error = 0;
  for (let i=40; i<805; i+=1.5) {
    const {x,z,h} = hillPose(i);
    for (const side of [-1,1]) {
      const u=x+side*Math.cos(h), v=z-side*Math.sin(h);
      if (u<740 && v<115.5) continue;
      const p=warp(u,v);
      ray.ray.origin.set(p.x,30,p.z);
      const r=ray.intersectObject(road)[0];
      if (!r) throw Error('路面缺口 '+[u,v]);
      error=Math.max(error,Math.abs(r.point.y-hillY(u,v)));
    }
  }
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
  for (const side of [-1,1]) {
    s.loadLevel(3);
    resetTraffic({});
    park(670,100+side*9,side===1 ? 0 : Math.PI);
    s.bus.hand=false;
    s.step(1);
    for(let i=0;i<160;i++) {
      s.bus.v=3;
      s.step(1);
      if (s.bus.v<1) break;
    }
    if (!s.game.stats.penalties['撞到樹'] || s.game.stats.penalties['撞到圍牆']) throw Error('林帶碰撞錯誤');
  }
}

function collisions(s) {
  const counts={};
  for (const p of OBSTACLES) {
    if (p.x<=610) continue;
    if (!polesNear(p.x,p.z,2).includes(p)) throw Error('碰撞索引缺漏 '+p.name);
    counts[p.name]=(counts[p.name]??0)+1;
    if (!p.collision) continue;
    const c=p.collision;
    for (const kind of ['bus','car','scooter']) {
      const actor=body(SHAPES[kind],c.x,c.z,0,c.y+c.bounds.minY+.1);
      if (gap(actor,c)>=0) throw Error(kind+' 穿過 '+p.name);
    }
  }
  for(let z=0;z<=600;z+=.5) for (let x=600;x<=615;x++) {
    if (outsideCity(x,z)>3.6) throw Error('東邊路仍有隱形牆 '+[x,z]);
  }
  for(const [x,z,h,expected] of [
    [820,150,52*Math.PI/180,'撞到路障'],
    [822,229,0,'撞到護欄'],[829,101,Math.PI/2,'撞到路障'],
    [770,210,0,'撞到候車亭'],[781,107,0,'撞到矮籬'],
    [770,210,Math.PI,null],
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
  return counts;
}

export function check() {
  const s=window.__sim;
  try {
    trees(s);
    const contacts=collisions(s);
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