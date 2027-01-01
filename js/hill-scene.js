// 自強路靜態場景。路面、護欄、標線皆按同一個高程函式逐點取樣。
import * as THREE from '../lib/three.module.min.js';
import { body, rect } from './collide.js';
import { unwarp, warp } from './config.js';
import { terrain, hillY, hillDistance, ridge, ridgeEnd, ridgeWidth, mouth, northCurb, islandArc, islandEdge, hedge, crossing, crossLength, skew, guideDashes, upperStop, lowerStop, alleyEnd, outerStop, turnArrows, frontBox, divider, uphillStopLine, downhillStopLine, arc, LOOP, inLoopLawn, TOP, eastRoad, eastMedian, CITY_EAST, yellowEnd } from './hill.js';
import { markOffset, MARK_LAYER, CURB_COLOR } from './markings.js';
import { registerHillLines } from './road-markings.js';
import { queueCellCull } from './cells.js';

// 離道路這麼遠的林木被外圍樹幹與樹冠擋住，枝條幾乎不佔像素，只留樹幹和葉叢。
const DEEP=72;
const deepInForest=(x,z)=>Math.min(hillDistance(x,z),x-609,z<100?81-z:z-119)>DEEP;

export function plantForest(tree) {
  let seed=12;
  const random=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296);
  // 臨路以真實樹幹擋車。相鄰樹心約 2.5 m，扣除樹幹後小於公車寬度。
  function row(x,z,u,v) {
    const n=Math.ceil(Math.hypot(u-x,v-z)/2.5);
    for(let i=0;i<n;i++) {
      const a=x+(u-x)*i/n, b=z+(v-z)*i/n;
      tree(a,b,1.02+random()*.26,terrain(a,b)-.18);
    }
  }
  row(614,-9,614,81.7);
  row(614,81.7,CITY_EAST,81.7);
  row(614,615,614,118.15);
  row(614,118.15,709,118.15);
  row(709,118.15,710,114);
  row(833,127,CITY_EAST,127);
  row(819,123,833,127);
  row(819.8,125,830,151);
  row(830,151,829,153);
  row(780,135,798,142);
  row(798,142,807,147.5);
  row(807,147.5,823,160);
  row(823,160,824.55,158.58);
  for (let i=619;i<CITY_EAST-4;i+=7) for (let j=-3;j<607;j+=7) {
    const x=i+random()*4, z=j+random()*4;
    if (x>CITY_EAST-3 || (x<744 && z>76 && z<123) || (x>738 && x<793 && z>110 && z<129) ||
        (x>750 && x<787 && z>194 && z<226) || (x>835 && z>76 && z<131) || hillDistance(x,z)<5.8) continue;
    // 迴車圈中央是水平草坪，只有外側林地需要把樹根埋入坡面。
    tree(x,z,1.12+random()*.86,inLoopLawn(x,z) ? LOOP.lawnY : terrain(x,z)-.4,!deepInForest(x,z));
  }
}

export function buildHill(scene, asphalt, riderMap, obstacles, finishRoad) {
  // 白漆與紅線跟市區標線同色，新舊路段接起來才看不出分界。
  const white = 0xdddddd, red = CURB_COLOR.red, yellow = 0xffbd29, grey = 0x8d989a;
  const road = [], solid = [], paint = [], colorLines = [], color = new THREE.Color();
  const point = ([x,z], dy = 0) => {
    const p = warp(x,z);
    return [p.x, hillY(x,z) + dy, p.z];
  };
  const same = (a,b) => a[0]===b[0] && a[1]===b[1] && a[2]===b[2];
  const tri = (list, a,b,c, tint) => {
    if (same(a,b) || same(b,c) || same(c,a)) return;
    color.setHex(tint);
    for (const p of [a,b,c]) list.push(...p,color.r,color.g,color.b);
  };
  function quad(list, a,b,c,d, tint) {
    tri(list,a,b,c,tint); tri(list,a,c,d,tint);
  }
  // 四個頂點各自上色，坡面的綠色才能平順變化
  function blend(a,b,c,d, ta,tb,tc,td) {
    for (const [p,q,r,u,v,w] of [[a,b,c,ta,tb,tc],[a,c,d,ta,tc,td]]) {
      if (same(p,q) || same(q,r) || same(r,p)) continue;
      solid.push(...p,...u,...q,...v,...r,...w);
    }
  }
  const mix = (a,b,t) => a.map((v,i) => v + (b[i]-v)*t);
  // 沿線取樣，實際曲面離直線超過 tolerance 公尺才算彎。平直處用大三角形就夠。
  const bent=(p,q,tolerance)=>{
    const a=point(p), b=point(q), n=Math.min(12,Math.ceil(Math.hypot(q[0]-p[0],q[1]-p[1])/1.4));
    for(let i=1;i<n;i++) {
      const c=point(mix(p,q,i/n)), d=mix(a,b,i/n);
      if (Math.hypot(c[0]-d[0],c[1]-d[1],c[2]-d[2])>tolerance) return true;
    }
    return false;
  };
  // 有起伏的長邊才細分，避免三角形在坡頂架空。每條邊各自決定是否對切，相鄰三角形才會共用切點，不露出細縫。
  function paving(poly) {
    const long=(p,q)=>{
      if (!(Math.abs(p[1]-q[1])>1.4 || Math.abs(p[0]-q[0])>5)) return false;
      const flip=p[0]>q[0] || (p[0]===q[0] && p[1]>q[1]);   // 兩側三角形走訪方向相反，統一方向才會得到相同結果
      return flip ? bent(q,p,.007) : bent(p,q,.007);
    };
    function fill(a,b,c) {
      const ab=long(a,b), bc=long(b,c), ca=long(c,a), n=ab+bc+ca;
      if (!n) {
        // 三邊都直、中間卻有起伏時，從重心切開，不影響鄰居
        const m=[(a[0]+b[0]+c[0])/3,(a[1]+b[1]+c[1])/3], area=Math.abs((b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]));
        if (area>4 && Math.abs(point(m)[1]-(point(a)[1]+point(b)[1]+point(c)[1])/3)>.004) { fill(a,b,m); fill(b,c,m); fill(c,a,m); return; }
        tri(road,point(a),point(b),point(c),0x555960); return; }
      if (n===3) {
        const u=mix(a,b,.5), v=mix(b,c,.5), w=mix(c,a,.5);
        fill(a,u,w); fill(u,b,v); fill(w,v,c); fill(u,v,w);
        return;
      }
      // 轉成 ab 必切的順序，再依第二條長邊分成兩或三片。
      if (!ab || (n===2 && ca)) { fill2(...(n===2 ? (ab ? [c,a,b] : [b,c,a]) : bc ? [b,c,a] : [c,a,b]),n); return; }
      fill2(a,b,c,n);
    }
    function fill2(a,b,c,n) {
      const u=mix(a,b,.5);
      if (n===1) { fill(a,u,c); fill(u,b,c); return; }
      const v=mix(b,c,.5);
      fill(u,b,v); fill(a,u,v); fill(a,v,c);
    }
    for (const [i,j,k] of THREE.ShapeUtils.triangulateShape(poly.map(p=>new THREE.Vector2(...p)),[])) fill(poly[i],poly[j],poly[k]);
  }
  function strip(path, width, tint, y=.025, list=paint) {
    const out = list===paint && tint!==white ? colorLines : list;
    const yy = out===colorLines ? y+.002 : y;
    for (let k=1;k<path.length;k++) {
      const a=path[k-1], b=path[k], dx=b[0]-a[0], dz=b[1]-a[1], l=Math.hypot(dx,dz);
      if (l < .001) continue;
      const n=Math.ceil(l/1);
      const edge=(t,r)=>point([a[0]+dx*t-dz*r/l,a[1]+dz*t+dx*r/l],yy);
      for(let i=0;i<n;i++) quad(out,edge(i/n,width/2),edge(i/n,-width/2),edge((i+1)/n,-width/2),edge((i+1)/n,width/2),tint);
    }
  }
  const line=(x,z,u,v,w=.15,t=white)=>strip([[x,z],[u,v]],w,t);
  function face(a,b,top,bottom,tint) {
    quad(solid,point(a,top),point(b,top),point(b,bottom),point(a,bottom),tint);
  }
  function mesh(list,mat,uv=false) {
    const g=new THREE.BufferGeometry(), xyz=[], rgb=[], tex=[];
    for(let i=0;i<list.length;i+=6) {
      xyz.push(list[i],list[i+1],list[i+2]); rgb.push(list[i+3],list[i+4],list[i+5]);
      if(uv) tex.push(list[i]/8,list[i+2]/8);
    }
    g.setAttribute('position',new THREE.Float32BufferAttribute(xyz,3));
    g.setAttribute('color',new THREE.Float32BufferAttribute(rgb,3));
    const material=new THREE.MeshBasicMaterial({vertexColors:true,side:THREE.DoubleSide,...mat});
    if(uv) {
      // 柏油與市區同一套日照（一律當水平面算，坡道才不會跟平路分色）和大燈光束。
      g.setAttribute('uv',new THREE.Float32BufferAttribute(tex,2));
      g.setAttribute('normal',new THREE.Float32BufferAttribute(xyz.map((_,i)=>i%3===1?1:0),3));
      finishRoad(g,material);
    }
    const m=new THREE.Mesh(g,material);
    m.userData.perfCat='山坡路'; scene.add(queueCellCull(m, { doIndex: true }));
  }

  // 與平面道路重疊少量，補齊 warp 前後不同取樣密度的接縫。
  paving(mouth.filter(([x])=>x<=eastRoad.start).map(([x,z]) => [x === 740 ? 739.75 : x,z]));
  // 平路獨立鋪設，避免加長路段讓整個路口重切成大量細長三角形。
  const {start,north,south,center}=eastRoad;
  for(let x=start;x<CITY_EAST;x+=3) for(let z=north;z<south;z+=2) {
    const u=Math.min(x+3,CITY_EAST),v=Math.min(z+2,south);
    quad(road,point([x,z]),point([u,z]),point([u,v]),point([x,v]),0x555960);
  }
  // 林地延伸至新外牆。避免底色蓋過北環大道與沿海道路。
  for(let x=609;x<CITY_EAST;x+=12) for(let z=-11;z<616;z+=12) {
    const u=Math.min(x+12,CITY_EAST),v=Math.min(z+12,616);
    const vertex=(x,v)=>{const p=warp(x,v);return [p.x,-.048,p.z];};
    quad(solid,vertex(x,z),vertex(u,z),vertex(u,v),vertex(x,v),0x547745);
  }
  // 與畫面共用世界端點和寬度。以分段碰撞體覆蓋斜坡兩端的高差。
  function barrier(a,b,w,h,name,rail=false) {
    const dx=b[0]-a[0],dz=b[2]-a[2],len=Math.hypot(dx,dz);
    if (len<.001) return;
    const x=(a[0]+b[0])/2,z=(a[2]+b[2])/2;
    const shape=rect(w,len/2+.01,0,Math.min(a[1],b[1])-.65,Math.max(a[1],b[1])+h);
    obstacles.push({...unwarp(x,z),name,rail,r:shape.reach,collision:body([shape],x,z,Math.atan2(dx,dz))});
  }
  // 折板的背面、斜面及上緣分色，端部封口。樁腳隨路基，站區繞到候車亭背後。
  // hide 列出看不到、不必畫的面：bottom 埋在地下或貼著下層，top 被上層蓋住。
  // prev、next 是同一條折線的前後點：小轉角兩節共用斜接斷面，中間的端面就不用畫。
  function beam(a,b,lo,hi,w,front,top,{hide='',prev,next}={}) {
    const dx=b[0]-a[0], dz=b[2]-a[2], len=Math.hypot(dx,dz);
    if (len<.001) return;
    const joint=(p,q)=>{   // 接點的斷面方向；轉角超過約 14 度就各自封口
      const u=q[0]-p[0], v=q[2]-p[2], l=Math.hypot(u,v);
      if (l<.001) return null;
      const cos=(u*dx+v*dz)/(l*len);
      if (cos<.97) return null;
      const x=u/l+dx/len, z=v/l+dz/len, k=1/(1+cos);
      return [x*k,z*k];
    };
    const own=[dx/len,dz/len], start=prev && joint(prev,a), end=next && joint(b,next);
    const at=(p,[x,z],r,h)=>[p[0]-r*z,p[1]+h,p[2]+r*x];
    const section=(p,d)=>[at(p,d,-w,lo),at(p,d,w,lo),at(p,d,w,hi),at(p,d,-w,hi)];
    const l=section(a,start||own), r=section(b,end||own);
    for (let i=0;i<4;i++) {
      if ((i===0 && hide.includes('bottom')) || (i===2 && hide.includes('top'))) continue;
      const j=(i+1)%4;
      quad(solid,l[i],r[i],r[j],l[j],i===2?top:front);
    }
    if (!start) quad(solid,...l,front);
    if (!end) quad(solid,...r,front);
  }
  function upright(p) {
    const a=[p[0]-.065,p[1],p[2]], b=[p[0]+.065,p[1],p[2]];
    // 山腰外側坡面較陡，立柱多埋一截才不會懸空。
    beam(a,b,-1.1,.91,.075,0x67757b,0xcbd2cd,{hide:'bottom top'});
    // 反光帽四側都超出立柱，避免兩端面共面閃爍。
    beam([a[0]-.025,a[1],a[2]],[b[0]+.025,b[1],b[2]],.9,1.01,.105,0xf3ae34,0xffde89);
  }
  function simplify(points,tolerance) {
    const a=points[0], b=points.at(-1), dx=b[0]-a[0], dy=b[1]-a[1], dz=b[2]-a[2], l2=dx*dx+dy*dy+dz*dz;
    let far=0, at=0;
    for (let i=1;i<points.length-1;i++) {
      const p=points[i], k=l2 ? Math.max(0,Math.min(1,((p[0]-a[0])*dx+(p[1]-a[1])*dy+(p[2]-a[2])*dz)/l2)) : 0;
      const d=Math.hypot(p[0]-a[0]-dx*k,p[1]-a[1]-dy*k,p[2]-a[2]-dz*k);
      if (d>far) { far=d; at=i; }
    }
    if (far<=tolerance) return [a,b];
    return [...simplify(points.slice(0,at+1),tolerance).slice(0,-1),...simplify(points.slice(at),tolerance)];
  }
  function rail(points) {
    let post=0;
    for (let i=1;i<points.length;i++) {
      const a=points[i-1], b=points[i];
      barrier(a,b,.11,1.01,'撞到護欄',true);
      if (post<=0) {
        upright(a);
        post=3.2;
      }
      post-=Math.hypot(b[0]-a[0],b[2]-a[2]);
    }
    upright(points.at(-1));
    // 橫桿只在彎曲處保留轉折點，離原線不到 1.5 公分。碰撞仍逐段照原線
    const bar=simplify(points,.015);
    for (let i=1;i<bar.length;i++) {
      const a=bar[i-1], b=bar[i], prev=bar[i-2], next=bar[i+1];
      beam(a,b,.54,.71,.105,0x78858a,0xe3e9e8,{prev,next});
      beam(a,b,.71,.88,.076,0xadb9bd,0xf0f3ef,{hide:'bottom',prev,next});
    }
  }
  // 山腳擋牆接上林帶與矮籬，避免前輪直接爬上數公尺高的路基。
  const wallZ=113.31, wallHalf=.14;
  for(let x=710;x<767;x++) {
    const foot=u=>{const p=warp(u,wallZ);return [p.x,0,p.z];};
    const a=foot(x), b=foot(x+1);
    beam(a,b,-.4,1.05,wallHalf,0x868981,0xc2c3b9,{hide:'bottom',prev:x>710&&foot(x-1),next:x<766&&foot(x+2)});
    barrier(a,b,wallHalf,1.05,'撞到擋牆');
  }
  // 路緣外 60 cm 是與路面同高的水泥路肩（再寬會從山下遮住護欄），護欄柱立在上面，坡面從路肩外緣才開始下降。
  const SHOULDER=.6, NECK=231, concrete=0x9c998c, smooth=t=>{t=Math.max(0,Math.min(1,t));return t*t*(3-2*t);};
  // 草坡顏色：地標綠地較亮，往西 28 m 漸變成山坡的深綠，加上緩和的深淺起伏。
  const slopeGreen=new THREE.Color(0x517143), lawnGreen=new THREE.Color(0x628048);
  const grass=(x,z,lawn=0)=>{
    const c=slopeGreen.clone().lerp(lawnGreen,lawn);
    return c.multiplyScalar(1+.05*Math.sin(x*.31+z*.17)+.04*Math.sin(x*.13-z*.41)).toArray();
  };
  // 地標後方逐列貼合彎道路緣，前端沿實際圓弧收口。
  const tile=(i,k)=> (i+k)%2 ? 0x979487 : 0xa19e91;
  const back=x=>ridge(780-x,ridgeWidth(780-x));
  const cityCurb=new THREE.Color(0x575a58), islandCurb=new THREE.Color(0x888378);
  const curbTint=x=>cityCurb.clone().lerp(islandCurb,smooth((x-742)/24)).toArray();
  for(let x=740;x<780;x++) {
    // 西端 6 m 內把 18 cm 的路緣收平，14 m 內把坡面收成跟西側山坡一樣的直線斜面
    const lift=u=>.18*smooth((u-740)/6), flat=u=>smooth((780-u)/6);
    const inner=u=>ridge(780-u,ridgeWidth(780-u)+SHOULDER);
    // 有擋牆的地方坡腳收在牆背後
    const foot=u=>113.15+(wallZ+wallHalf-.02-113.15)*smooth((767-u)/8);
    const at=(u,k)=>mix([u,foot(u)],inner(u),k/16);
    const row=(u,k)=>{
      if(u===740) {   // 與西側山坡共用同一條斷面線，接縫才不會裂開
        const low=point([u,foot(u)]), high=point(inner(u)); high[1]=point(back(u))[1];
        return mix(low,high,k/16);
      }
      const p=point(at(u,k),lift(u)), edge=point(inner(u),lift(u)), level=point(back(u),lift(u))[1];
      const top=edge[1]+(level-edge[1])*flat(u);
      const straight=lift(u)+(top-lift(u))*k/16, own=p[1]+(top-edge[1])*smooth((k-9)/7);
      p[1]=straight+(own-straight)*smooth((u-740)/14);
      return p;
    };
    for(let k=0;k<16;k++) {
      const corners=[row(x,k),row(x+1,k),row(x+1,k+1),row(x,k+1)];
      if(x>=777 || (k<2 && x>=767)) quad(solid,...corners,tile(x,k));
      else blend(...corners,...[[x,k],[x+1,k],[x+1,k+1],[x,k+1]].map(([u,v])=>grass(...at(u,v),smooth((u-740)/28))));
    }
    quad(solid,row(x,16),row(x+1,16),point(back(x+1),lift(x+1)),point(back(x),lift(x)),x>=777 ? tile(x,16) : concrete);
    // 緣石立面接續市區人行道，一路做到地標島
    // 顏色由市區緣石的深灰，沿擋牆漸變成地標島的水泥色
    const near=curbTint(x), next=curbTint(x+1);
    blend(point([x,113.15],.18),point([x+1,113.15],.18),point([x+1,113.15],-.5),point([x,113.15],-.5),near,next,next,near);
    if(x<767) quad(solid,point([x,113.15],.18),point([x+1,113.15],.18),point([x+1,wallZ],.18),point([x,wallZ],.18),0x979487);
    quad(solid,point(back(x),lift(x)),point(back(x+1),lift(x+1)),point(back(x+1),-.5),point(back(x),-.5),0x888378);
  }
  const cap=[[780,113.15],...islandArc];
  for(let i=1;i<cap.length;i++) {
    const row=(p,k)=>point(mix([780,120.825],p,k/12),.18);
    const a=cap[i-1], b=cap[i];
    for(let k=0;k<12;k++) quad(solid,row(a,k),row(b,k),row(b,k+1),row(a,k+1),tile(i,k));
    face(a,b,.18,-.5,0x858477);
  }
  strip([[740,112.95],...islandArc.map(([x,z],i)=>{
    const a=islandEdge[Math.max(0,i-1)], b=islandEdge[i+1];
    const dx=b[0]-a[0], dz=b[1]-a[1], r=.12/Math.hypot(dx,dz);
    return [x+r*dz,z-r*dx];
  })],.1,red);
  for(let i=1;i<hedge.length;i++) {
    const a=point(hedge[i-1]), b=point(hedge[i]);
    barrier(a,b,.48,1.1,'撞到矮籬');
    beam(a,b,.16,.45,.48,i%3?0x716c5e:0x8f8574,0xa8a190,{hide:'bottom'});
    beam(a,b,.44,1.04+.04*Math.sin(i),.41,i%2?0x53692a:0x61772f,0x90a843,{hide:'bottom'});
  }
  // 深色石柱、金色題字、雙層簷帽及鎏金頂飾。
  const base=point([783.7,119.15]);
  barrier([base[0]-1.2,base[1],base[2]],[base[0]+1.2,base[1],base[2]],1.2,8.5,'撞到地標');
  function tier(y,w,h,tint,top=tint) {
    const p=base.slice(),q=base.slice();
    p[0]-=w/2; q[0]+=w/2;
    beam(p,q,y,y+h,w/2,tint,top);
  }
  tier(-.32,2.4,1.32,0x56443e,0x897064);
  tier(1,2.08,.45,0x38292a,0xbe9652);
  tier(1.45,1.85,.14,0xb9914a);
  tier(6.59,1.98,.23,0x392728,0xb9975c);
  tier(6.82,2.28,.68,0x63463b);
  tier(7.5,2.72,.25,0x352829,0x9c7c5a);
  tier(7.75,2.42,.7,0x503936,0x896f58);
  tier(8.45,1.31,.18,0xb18942);
  // 屋頂坐像，以多面體組合金袍、冠帽、鬚髯和持書的手。
  function ornament(x,y,z,w,h,d,tint) {
    const center=[base[0]+x,base[1]+y,base[2]+z];
    const ring=(i,v)=>[center[0]+w*Math.cos(i*Math.PI/4)*Math.cos(v),
      center[1]+h*Math.sin(v),center[2]+d*Math.sin(i*Math.PI/4)*Math.cos(v)];
    for(let i=0;i<8;i++) for(let k=-2;k<2;k++) {
      const a=k*Math.PI/4,b=a+Math.PI/4;
      quad(solid,ring(i,a),ring(i+1,a),ring(i+1,b),ring(i,b),k>0?tint+0x100c08:tint);
    }
  }
  ornament(0,9.09,0,.48,.65,.52,0x266453);
  for(const side of [-1,1]) {
    ornament(.28,8.86,side*.32,.5,.28,.27,0xc28a37);
    ornament(.04,9.34,side*.42,.37,.3,.25,0xe2b458);
    ornament(.46,9.28,side*.44,.29,.16,.15,0xd8a444);
    for(let k=0;k<4;k++) ornament(-.26,8.84+k*.21,side*.47,.36,.105,.14,0xc99435);
  }
  ornament(.08,9.72,0,.235,.27,.22,0xa94232);
  ornament(.34,9.43,0,.13,.33,.17,0x382f27);
  ornament(0,9.96,0,.3,.17,.28,0x275f4a);
  ornament(-.13,10.11,0,.15,.12,.14,0x326957);
  ornament(.67,9.47,-.44,.09,.24,.13,0x546e60);
  function label(str) {
    const cv=document.createElement('canvas'); cv.width=256; cv.height=800;
    const g=cv.getContext('2d');
    g.fillStyle='#553a32'; g.fillRect(0,0,256,800);
    g.strokeStyle='#ba9152'; g.lineWidth=4; g.strokeRect(10,10,236,780);
    g.font='bold 188px DFKai-SB, serif'; g.textAlign='center'; g.textBaseline='middle';
    g.fillStyle='#ffda72'; g.shadowColor='#261408'; g.shadowBlur=6; g.shadowOffsetY=4;
    [...str].forEach((v,i)=>g.fillText(v,128,108+i*193));
    const map=new THREE.CanvasTexture(cv); map.colorSpace=THREE.SRGBColorSpace; return map;
  }
  function sign(geo,map,extra=null) {
    const m=new THREE.Mesh(geo,new THREE.MeshBasicMaterial({map,side:THREE.DoubleSide,transparent:true,alphaTest:.3,...extra}));
    m.userData.perfCat='山坡路'; scene.add(m); return m;
  }
  const tower=sign(new THREE.BoxGeometry(1.45,5,1.45),label('關聖帝君'));
  tower.position.set(base[0],base[1]+4.09,base[2]);
  tower.updateMatrixWorld(true);
  function plaque(x,z,bottom,w,h,rows,bg,ink) {
    const cv=document.createElement('canvas');
    cv.width=Math.round(w*160); cv.height=Math.round(h*160);
    const g=cv.getContext('2d');
    g.fillStyle=bg; g.fillRect(0,0,cv.width,cv.height);
    g.fillStyle=g.strokeStyle=ink; g.lineWidth=5; g.strokeRect(4,4,cv.width-8,cv.height-8);
    const lineH=cv.height/rows.length;
    g.font='bold '+Math.floor(lineH*.81)+'px DFKai-SB, serif';
    g.textAlign='center'; g.textBaseline='middle';
    rows.forEach((row,i)=>g.fillText(row,cv.width/2,(i+.5)*lineH,cv.width*.92));
    const map=new THREE.CanvasTexture(cv); map.colorSpace=THREE.SRGBColorSpace;
    const m=sign(new THREE.BoxGeometry(.058,h,w),map);
    m.position.set(base[0]+x,base[1]+bottom+h/2,base[2]+z);
    m.updateMatrixWorld(true);

  }
  plaque(1.16,0,6.85,2.14,.59,['殿 帝 聖'],'#50352c','#ffdb77');
  function decal(x,z,dx,dz,w,l,map,u=1,v=1) {
    const g=new THREE.PlaneGeometry(w,l,1,6), pos=g.attributes.position, uv=g.attributes.uv;
    for(let i=0;i<pos.count;i++) {
      const a=pos.getX(i),b=pos.getY(i);
      pos.setXYZ(i,...point([x+dx*b-dz*a,z+dz*b+dx*a],.045));
      uv.setXY(i,uv.getX(i)*u,1-(1-uv.getY(i))*v);
    }
    sign(g,map,{depthWrite:false,...markOffset(MARK_LAYER.decal)});
  }
  decal(...crossing(3.25,lowerStop(0)+2.97),Math.sin(skew),-Math.cos(skew),.9,2.5,riderMap,100/336,277/560);
  for(const side of [-1,1]) {
    const at=(s,d=0)=>ridge(s,side*(ridgeWidth(s)+d));
    for(let s=0;s<ridgeEnd;s+=1) {
      const t=Math.min(ridgeEnd,s+1), a=at(s), b=at(t);
      quad(road,point(ridge(s)),point(a),point(b),point(ridge(t)),0x555960);
      const stop=side===1 && s>202 && s<220;
      const top=stop ? .2 : 0;
      const far = r => {
        const platform=side===1 && r>=198 && r<=225;
        const edge=at(r,platform ? 6 : 5);
        // 坡腳收在擋牆背面，保留 2 cm 交疊避免接縫。
        if(side===1 && r<90) edge[1]=Math.max(wallZ+wallHalf-.02,edge[1]);
        const p=point(edge);
        if (platform) p[1]=point(at(r))[1]+top;
        return p;
      };
      if(side===1 && s<40) {
        strip([at(s,-.11),at(t,-.11)],.15,red);
        continue;
      }
      // 進迴車圈前路面往兩側變寬，那段的路肩另外沿喇叭口鋪
      if (stop || s>=NECK) quad(solid,point(a,top),point(b,top),far(t),far(s),stop?0xaea99e:0x517143);
      else {
        // 路肩與路面同高，坡面再從路肩外緣接到坡腳
        const edge=r=>{const p=point(at(r,SHOULDER));p[1]=point(at(r))[1];return p;};
        const c=edge(s), d=edge(t), e=far(t), f=far(s), tint=p=>grass(p[0],p[2]);
        quad(solid,point(a),point(b),d,c,concrete);
        for(let k=0;k<3;k++) {
          const quadrant=[mix(c,f,k/3),mix(d,e,k/3),mix(d,e,(k+1)/3),mix(c,f,(k+1)/3)];
          blend(...quadrant,...quadrant.map(tint));
        }
      }
      face(a,b,top,-22,0x62685c);
      // 站牌平台兩端逐漸收窄的部分，外側也要封到地面，否則從遠處看得到底面
      if (side===1 && !stop && s>=197 && s<=225) {
        const p=far(s), q=far(t), low=(v,r)=>r>=198 && r<=225 ? [v[0],v[1]-3,v[2]] : v;
        quad(solid,p,q,low(q,t),low(p,s),0x89877e);
      }
      if (stop) {
        face(at(s,6),at(t,6),.2,-2,0x89877e);
        if (s===203) face(a,at(s,6),.2,-2,0x89877e);
        if (s===219) face(b,at(t,6),.2,-2,0x89877e);
      }
      if(!stop && s<229) {
        strip([at(s,-.11),at(t,-.11)],.15,red);
      }
    }
    strip(Array.from({length:yellowEnd+1},(_,s)=>ridge(s,side*.14)),.13,yellow);
  }
  registerHillLines(yellowEnd);
  // 北環大道延伸段沿用主路的車道間距，白線止於島尾，留出迴轉空間。
  strip(northCurb.map(([x,z],i)=>[x,z+(i?.16:.2)]),.1,red);
  for(const side of [-1,1]) {
    line(start,center+side*13.15,eastMedian.end,center+side*13.15,.18);
    for(let x=start+1;x+4<=eastMedian.end;x+=10) for(const d of [5.75,9.25])
      line(x,center+side*d,x+4,center+side*d,.14);
  }
  const inner=arc(LOOP.x,LOOP.z,LOOP.inner,0,2*Math.PI,100), outer=arc(LOOP.x,LOOP.z,26.5,0,2*Math.PI,100);
  for(let i=1;i<outer.length;i++) {
    quad(road,point(inner[i-1]),point(inner[i]),point(outer[i]),point(outer[i-1]),0x555960);
    face(inner[i-1],inner[i],.2,-1,grey);
    face(outer[i-1],outer[i],0,-22,0x4c633b);
  }
  // 迴車圈外圈的路肩與短邊坡，開口處（往自強路）不鋪
  const OPEN=.2603;   // 喇叭口柏油邊線與外圈相交處的角度，路肩從這裡接，才不會留縫
  const verge=(r,dy)=>arc(LOOP.x,LOOP.z,r,Math.PI-OPEN,-2*(Math.PI-OPEN),100).map(p=>{const q=point(p);q[1]=TOP+dy;return q;});
  const curbside=verge(26.5,0), outerEdge=verge(26.5+SHOULDER,0), foot=verge(29.5,-1.4);
  for(let i=1;i<foot.length;i++) {
    quad(solid,curbside[i-1],curbside[i],outerEdge[i],outerEdge[i-1],concrete);
    blend(outerEdge[i-1],outerEdge[i],foot[i],foot[i-1],...[outerEdge[i-1],outerEdge[i],foot[i],foot[i-1]].map(p=>grass(p[0],p[2])));
  }
  for(const side of [-1,1]) {
    const high=([x,z],dy=0)=>{const p=point([x,212+side*(212-z)]);p[1]=TOP+dy;return p;};
    const from=ridge(NECK)[0], ring=r=>[LOOP.x-r*Math.cos(OPEN),LOOP.z-r*Math.sin(OPEN)];
    const a=high([from,208.5]), b=high([790,208.5]), c=high(ring(26.5)), d=high(ring(26.5+SHOULDER)), e=high([790,208.5-SHOULDER]), g=high([from,208.5-SHOULDER]);
    const low=[high([from,205.2],-1.4),high([790,205.2],-1.4),high(ring(29.5),-1.4)];
    quad(solid,a,b,e,g,concrete); quad(solid,b,c,d,e,concrete);
    blend(g,e,low[1],low[0],...[g,e,low[1],low[0]].map(p=>grass(p[0],p[2])));
    blend(e,d,low[2],low[1],...[e,d,low[2],low[1]].map(p=>grass(p[0],p[2])));
  }
  paving([[790,208.5],[804,201.22],[804,222.78],[790,215.5]]);
  strip(inner,.18,yellow);
  const delta=lowerStop(0);
  for(const sign of [-1,1]) {
    // 線段 4 m、間隔 6 m，接續市區最後一段虛線（markings.js 的 dashed）。
    for(const [d,first] of [[5.75,sign>0?744:745.2],[9.25,sign>0?744.6:745.2]])
      for(let x=first;x+4<780;x+=10) line(x,100+d*sign,x+4,100+d*sign,.14);
    line(...crossing(sign*.14,delta),...crossing(sign*.14,crossLength),.13,yellow);
    line(...crossing(divider+sign*.17,2.2),...crossing(divider+sign*.17,18),.14);
  }
  const local = ([lat,s])=>crossing(lat,s);
  line(...crossing(-6,delta-2),...crossing(-6,upperStop(-6)),.17);
  line(...uphillStopLine[0],...uphillStopLine[1],.4);
  line(...downhillStopLine[0],...downhillStopLine[1],.4);
  line(...crossing(6.67,outerStop(6.67)),...crossing(14.3,outerStop(14.3)),.4);
  strip([[.52,.59],[.52,6.2],[5.96,5.98],[5.96,.37],[.52,.59]].map(([x,s])=>crossing(x,s+delta)),.18,white);
  strip(frontBox,.15,white);
  for(const dash of guideDashes) strip(dash,.16,white);
  for(const [x,z,dir,side] of turnArrows) {
    const a=x-side*.8, b=z+dir*3.4;
    line(...crossing(a,z),...crossing(a,b),.3);
    // 內外弧共用每一截的頂點，避免短直線拼接時外側出現缺口。
    const edge = r => arc(a+side*.9,b,r,side>0?Math.PI:0,-dir*side*Math.PI/2,16)
      .map(p=>point(local(p),.025));
    const inside=edge(.75), outside=edge(1.05);
    for(let i=1;i<inside.length;i++)
      quad(paint,inside[i-1],outside[i-1],outside[i],inside[i],white);
    const end=b+dir*.9;
    // 箭頭與箭身同高，低視角才不會露出接縫。
    tri(paint,point(crossing(x+side*.1,end-.55),.025),point(crossing(x+side*.1,end+.55),.025),point(crossing(x+side*1.3,end),.025),white);
  }
  // 路口外緣和短支路側面封到地表，避免從低處透視升高的柏油底板。
  for (let i=3;i<mouth.length;i++) {
    const a=mouth[i-1], b=mouth[i];
    if (a[0]===780 && b[0]===780) break;
    const n=Math.ceil(Math.hypot(b[0]-a[0],b[1]-a[1]));
    for(let k=0;k<n;k++) face(mix(a,b,k/n),mix(a,b,(k+1)/n),0,-5,0x5a7043);
  }
  // 只有 92 巷保留路障，北環大道直達東側圍牆。
  {
    const [a,b]=alleyEnd;
    for(let k=0;k<12;k++) {
      const p=point(mix(a,b,k/12)), q=point(mix(a,b,(k+1)/12));
      beam(p,q,-.04,1,.22,k%2?yellow:0x313332,grey);
      barrier(p,q,.22,1,'撞到路障');
    }
  }
  // 連續地形填到路床下方，側坡和站台端面封閉。
  const ground=(u,v)=>{const x=Math.min(u,CITY_EAST+.1),p=warp(x,v);return [p.x,terrain(x,v),p.z];};   // 收在東側圍牆裡，牆外不露草地
  // 平緩處把相鄰的格子併成大格，離原地形不到 4 公分才併。大小格交界的細縫由下方同色的林地底面襯著
  function hillside(x,z,size) {
    if (x>=897 || z>=267) return;
    if (size>3) {
      const n=size/3, at=(i,k)=>ground(x+i*3,z+k*3), p=at(0,0), q=at(n,0), r=at(n,n), s=at(0,n);
      let plain=x+size<=897 && z+size<=267;
      for(let i=0;plain && i<=n;i++) for(let k=0;k<=n;k++) {
        const u=i/n, v=k/n, o=at(i,k);
        const e=c=>v<=u ? p[c]+(q[c]-p[c])*(u-v)+(r[c]-p[c])*v : p[c]+(s[c]-p[c])*(v-u)+(r[c]-p[c])*u;
        if (Math.hypot(o[0]-e(0),o[1]-e(1),o[2]-e(2))> .04) { plain=false; break; }
      }
      if (!plain) {
        const h=size/2;
        hillside(x,z,h); hillside(x+h,z,h); hillside(x,z+h,h); hillside(x+h,z+h,h);
        return;
      }
    }
    // 整格都在路面或環島草坪底下的看不到
    const under=[0,1,2].every(i=>[0,1,2].every(k=>{const u=x+i*size/2, v=z+k*size/2;return v>129 && (hillDistance(u,v)<-.3 || inLoopLawn(u,v));}));
    const cell=[ground(x,z),ground(x+size,z),ground(x+size,z+size),ground(x,z+size)];
    if (under || cell.every(p=>p[1]<-.048)) return;   // 整格低於林地底面看不到，牆外的也不該露出草地
    quad(solid,...cell,0x51733f);
  }
  for(let x=645;x<897;x+=24) for(let z=117;z<267;z+=24) hillside(x,z,24);
  const fence=[];
  for(let s=0;s<=232;s++) {
    const shift=Math.max(0,Math.min(1,(s-199)/4,(224-s)/4));
    const p=point(ridge(s,ridgeWidth(s)+.45+5.1*shift));
    p[1]=point(ridge(s))[1]+.2*shift;
    fence.push(p);
  }
  // 護欄立在迴車圈的路肩上，路肩與路面同高。hillY 在路緣外已經開始往山坡下降，直接取會讓一段護欄矮半截
  const level=p=>{const q=point(p);q[1]=TOP;return q;};
  const angle=Math.PI-.27;
  for(const p of [[796,219.2],...arc(822,212,26.95,angle,-2*angle,128),[796,204.8],[790,208.05]]) fence.push(level(p));
  // 從迴車圈沿山壁側接回路口，兩側護欄都止於 s=0。
  for(let s=231;s>=0;s--) {
    const p=point(ridge(s,-ridgeWidth(s)-.45));
    p[1]=point(ridge(s))[1];
    fence.push(p);
  }
  rail(fence);
  mesh(road,{map:asphalt},true);
  return { solid, paint, colorLines };
}