// 在遊戲頁面的主控台執行 await (await import('./tests/model-budget.js')).modelBudget()
// 每鏡頭與 beac2e8 比較，各車含整合式外鏡、玻璃與陰影平面，不含動態亮燈。
import { buildMesh } from '../js/traffic.js';
import { buildBus, CITY } from '../js/busmodel.js';
import { pedestrianParts, walkingGeo, standingFigure } from '../js/world.js';
import { wetPedestrians, wetWaiting } from '../js/rain-gear.js';

export function modelBudget() {
  const result = {};
  function check(label, count, max) {
    if (!Number.isInteger(count) || count <= 0 || count > max) throw Error(label+' '+count+' / '+max);
    result[label] = count;
  }
  const triangles = g => (g.index || g.attributes.position).count / 3;
  const limits = { car:[13330,5086], taxi:[13630,5098], truck:[12978,4734], scooter:[5860,790] };
  for (const [kind,budget] of Object.entries(limits)) {
    const model=buildMesh(kind);
    const extra=2+model.children
      .filter(child=>child.visible&&child!==model.userData.LLens&&child!==model.userData.RLens)
      .reduce((sum,child)=>sum+triangles(child.geometry),0);
    for (const [i,g] of model.userData.lod.entries()) {
      // 索引尾端已含方向燈罩。單車檢視才拆成獨立物件切換顏色。
      check(kind+(i ? 'Far' : 'Near'),triangles(g)+extra,budget[i]);
      if(kind==='truck') continue;
      const slots=new Set(g.attributes.aTint.array);
      for(const slot of [1,2,3]) if(!slots.has(slot)) throw Error(kind+' 缺少配色槽 '+slot);
      if(kind!=='scooter'){
        const lensCount=triangles(model.userData.LLens.geometry)+triangles(model.userData.RLens.geometry);
        if(g.drawRange.count/3+lensCount!==triangles(g)) throw Error(kind+' 外鏡燈罩重疊或缺漏');
      }
    }
  }
  const { upper,arm,leg } = pedestrianParts();
  check('walking',triangles(walkingGeo(upper))+2*(triangles(walkingGeo(arm))+triangles(walkingGeo(leg))),950);
  check('standing',triangles(standingFigure(1)),950);
  check('stopNear',triangles(standingFigure(2,true)),3008);
  check('stopFar',triangles(standingFigure(0,true)),132);
  // 雨天：傘與雨衣在同一個網格，著色器只畫其中一種。網格要同時有兩種代號，穿雨衣與撐傘的人才會不同
  const wet=wetPedestrians(), [waitNear,waitFar]=wetWaiting();
  for(const [label,g,max] of [['wetWalking',wet.upper,900],['wetStanding',wet.near,1350],['wetFar',wet.far,420],['wetStopNear',waitNear,1950],['wetStopFar',waitFar,240]]){
    check(label,triangles(g),max);
    const codes=new Set(g.attributes.aTint.array);
    if(![...codes].some(v=>v>=10&&v<20)||![...codes].some(v=>v>=20)) throw Error(label+' 缺少傘或雨衣');
  }

  const bus = buildBus(CITY);
  bus.setPax(1);
  const people = bus.ext.children.find(m=>m.visible && Number.isFinite(m.geometry?.drawRange.count));
  if (!people || bus.pax.seats !== 25 || bus.pax.stand !== 25 || bus.pax.length !== 50) throw Error('市區公車應合併 25 個座位和 25 個站位');
  let previous = 0;
  for (let i=1;i<=bus.pax.length;i++) {
    bus.setPax(i);
    const total = people.geometry.drawRange.count / 3;
    const seated = i<=bus.pax.seats, label = seated ? 'seatedMax' : 'standingMax';
    if (total<=previous) throw Error('乘客顯示範圍未增加 '+i);
    check(label,Math.max(result[label] || 0,total-previous),seated ? 3184 : 2488);
    previous = total;
  }
  check('full',previous,129360);
  bus.setPax(0);
  if (people.visible) throw Error('空車仍顯示乘客');
  return result;
}

// 限遊戲測試分頁使用。以各車種的實例資料隔離檢查兩個渲染批次，不推進模擬。
export async function trafficModels(){
  const {act,prepareTrafficForCamera}=await import('../js/traffic.js');
  const {THREE,scene}=await import('../js/world.js');
  const sim=window.__sim;
  await sim.startLevel(4);
  sim.step(2);
  const original=act.slice();
  const camera=new THREE.PerspectiveCamera(60,1,0.1,150);
  camera.updateMatrixWorld();
  const frustum=new THREE.Frustum().setFromProjectionMatrix(camera.projectionMatrix);
  const budget=modelBudget();
  let checks=0;
  try {
    for(const kind of ['car','taxi','truck','scooter']){
      const sample=sim.cars.find(c=>c.kind===kind&&c.instanced&&!c.parked);
      if(!sample) throw Error('缺少 '+kind);
      const lamp={L:{},R:{},brake:{},reverse:{}};
      const c={...sample,mesh:{userData:lamp},rollCos:0,rollSin:1,wx:0,wcs:1,wsn:0};
      act.length=0;
      act.push(c);
      for(const pass of [0,1]) for(const near of [true,false]) {
        c.wz=near?-44:-46;
        for(const state of ['L','R','brake','reverse','off']){
          for(const name in lamp) lamp[name].visible=state===name;
          prepareTrafficForCamera(camera,pass,frustum);
          const meshes=scene.children.filter(o=>o.visible&&o.isInstancedMesh&&o.userData.perfCat==='車流');
          const total=meshes.reduce((v,o)=>v+o.count*(o.geometry.index||o.geometry.attributes.position).count/3,0);
          const sedan=kind==='car'||kind==='taxi';
          const lights=state==='off'?0:state==='reverse'?(kind==='scooter'?0:2):
            state==='brake'?(sedan?3:kind==='truck'?2:1):kind==='truck'?3:2;
          const expected=budget[kind+(near?'Near':'Far')]+lights*12;
          if(total!==expected) throw Error([kind,pass,near,state,total,expected].join(' '));
          const color=meshes.find(o=>o.geometry.attributes.aC1).geometry.attributes;
          const {aAxle,aRoll}=color;
          // 車身與前後輪各一組。X 為 0、Y 不為 0 的是雨刷，汽車、計程車、貨車各兩支
          const axles=new Set(), blades=new Set();
          for(let i=0;i<aAxle.count;i++){
            const x=aAxle.getX(i), y=aAxle.getY(i);
            if(x===0&&y!==0) blades.add(y); else if(x>=0) axles.add(y);
          }
          if(aRoll.getX(0)!==0||aRoll.getY(0)!==1||axles.size!==3||blades.size!==(kind==='scooter'?0:2))
            throw Error('前後輪與車身分組或旋轉錯誤 '+kind);
          if(sedan){
            if((color.aC1.getX(0)>1)!==(state==='L')||(color.aC2.getX(0)>1)!==(state==='R'))
              throw Error('外鏡燈色錯誤 '+kind+' '+state);
          }
          checks++;
        }
      }
    }
  } finally {
    act.length=0;
    act.push(...original);
  }
  return {checks,budget};
}