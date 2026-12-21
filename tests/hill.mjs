// 市區環線：在實際 warp 後的路面，以後軸自行車模型試跑雙向及迴車圈。
import assert from 'node:assert/strict';
import { warp, unwarp, dims } from '../js/config.js';
import { solidKind, offRoad, locate } from '../js/roadnet.js';
import { registerHillLines, resetWheelTrace, checkWheelTrace } from '../js/road-markings.js';
import { plantForest } from '../js/hill-scene.js';
import { inLoopLawn, LOOP, eastMedianGap, uphillStopLine, downhillStopLine, ridge, ridgeEnd, ridgeWidth, stopEnd, islandArc, crossing, crossLength, upperStop, lowerStop, turnArrows, frontBox, outerStop, hillDistance, alleyEnd, mouth, guideDashes, yellowEnd, ascent, descent, turnAround, hillY, worldHillY } from '../js/hill.js';

// 以民權路向西為基準量銳角，車道寬度沿路段法線量。
const [x0,z0] = crossing(0,0), [x1,z1] = crossing(0,crossLength);
assert.ok(Math.abs(Math.atan2(z1-z0,x0-x1)*180/Math.PI-73) < .01);
for (const s of [0,crossLength]) {
  for (const [l,w] of [[-12,6],[-6,6],[0,6.5],[6.5,6.5]]) {
    const [x,z] = crossing(l,s), [u,v] = crossing(l+w,s);
    assert.ok(Math.abs(Math.hypot(u-x,v-z)-w) < .001);
  }
}

const distance = ([x,z],[u,v]) => Math.hypot(x-u,z-v);
assert.ok(mouth.some(p=>distance(p,crossing(14.3,outerStop(14.3)))<.001));
assert.ok(Math.abs(crossLength-lowerStop(0)-12)<.001);
assert.ok(Math.abs(distance(...alleyEnd)-7)<.001);
// 獨立前框的兩側都要與內側停止線等距，且不碰雙白線。
assert.deepEqual(frontBox[0],frontBox.at(-1));
for (const [i,lat] of [[0,1.4],[1,5.7]]) {
  assert.ok(distance(frontBox[i],crossing(lat,lowerStop(lat)-3.3))<.001);
  assert.ok(distance(frontBox[3-i],crossing(lat,lowerStop(lat)-1.1))<.001);
}
assert.ok(distance(stopEnd,[787.239,125.25])<.001);
assert.ok(distance(crossing(0,crossLength),[798.816,130.646])<.001);
assert.ok(distance(guideDashes[0][0],ridge(0)) < .001);
assert.ok(distance(guideDashes.at(-1).at(-1),crossing(0,upperStop(0))) < .001);
for (const [a,b,c] of guideDashes)
  assert.ok(Math.abs(distance(a,b)+distance(b,c)-.85)<.05);

// 在雙黃線每公尺取法線，確認兩側路緣各距 4.3 m。
for (let s=1;s<=yellowEnd;s++) {
  const [x,z]=ridge(s), k=(ridge(s-.01)[1]-ridge(s+.01)[1])/.02;
  for (const d of [-4.3,4.3]) {
    const dz=d/Math.hypot(1,k);
    assert.ok(Math.abs(hillDistance(x-k*dz,z+dz))<.005);
  }
}
// 上坡停止線的雙黃線端落在地標側路緣延長線上。

const [ax,az]=islandArc.at(-1), [bx,bz]=ridge(5,4.3);
const [ux,uz]=crossing(0,upperStop(0));
assert.deepEqual([ax,az],ridge(0,4.3));
assert.ok(Math.abs((az-bz)*(ux-ax)-(ax-bx)*(uz-az))<.001);
assert.ok(ridge(17,ridgeWidth(17))[1]<az-4);
// 地標往山腰一路收窄，接圓弧及站前直路時方向連續。
for(let s=1;s<=48;s++) {
  assert.equal(ridgeWidth(s),4.3);
  for(const d of [-4.3,4.3]) assert.ok(Math.abs(hillDistance(...ridge(s,d)))<.002);
  assert.ok(ridge(s,ridgeWidth(s))[1]>115.5);
}
// 同向箭頭沿斜交路段的橫斷面對齊。
assert.equal(turnArrows[0][1],turnArrows[1][1]);
// 中段以三點外接圓驗證長弧，不可再退化成近直線。
for(let s=23;s<=44;s++) {
  const a=ridge(s-1), b=ridge(s), c=ridge(s+1);
  const twiceArea=(a[0]-b[0])*(c[1]-b[1])-(a[1]-b[1])*(c[0]-b[0]);
  const radius=distance(a,b)*distance(b,c)*distance(c,a)/(2*twiceArea);
  assert.ok(radius>220 && radius<245);
}
// 地標後方每 25 cm 檢查兩側路緣及中線，至圓弧切點前不可回折或掉高。
for (const d of [-4.3,0,4.3]) {
  for(let s=.25;s<=48;s+=.25) {
    const a=ridge(s-.25,d), b=ridge(s,d);
    assert.ok(b[1]<a[1]);
    assert.ok(hillY(...b)>hillY(...a));
  }
}
for(const s of [48,ridgeEnd-62]) {
  const [x,z]=ridge(s), [a,b]=ridge(s-.1), [c,d]=ridge(s+.1);
  assert.ok(a>x && c<x || a<x && c>x);
  assert.ok(Math.abs(b-z)+Math.abs(d-z)<.001);
}

for(let x=740;x<=769;x++) {
  assert.equal(locate(x,111,Math.PI/2).lat,11);
  assert.equal(locate(x,111,-Math.PI/2).lat,-11);
  assert.ok(locate(...ridge(780-x,2),-Math.PI/2).lat>0);
}
registerHillLines(yellowEnd);
const path = [];
const raw = [[715, 111], ...ascent, ...turnAround.slice(1), ...descent.slice(1), [715, 91.5]];
for (let i = 1; i < raw.length; i++) {
  const [x,z] = raw[i-1], dx = raw[i][0]-x, dz = raw[i][1]-z;
  const n = Math.ceil(Math.hypot(dx,dz)/.3);
  for (let k = 0; k < n; k++) path.push(warp(x+dx*k/n,z+dz*k/n));
}
function drive(look) {
  resetWheelTrace();
  let {x,z} = path[0], h = Math.atan2(path[1].x-x,path[1].z-z), k=0;
  let clearance=Infinity, worst, tire=Infinity, yellow=0, slope=0, tight;
  for (let i=0;i<12000;i++) {
    while (k+1<path.length && Math.hypot(path[k].x-x,path[k].z-z)<look) k++;
    const a = Math.atan2(path[k].x-x,path[k].z-z)-h;
    const steer = Math.atan2(2*dims.wb*Math.sin(a), look);
    h += .08*Math.tan(Math.max(-.72,Math.min(.72,steer)))/dims.wb;
    const sn=Math.sin(h),cs=Math.cos(h);
    x+=sn*.08; z+=cs*.08;
    checkWheelTrace({x,z,h}, (_,why)=>assert.fail(why + JSON.stringify(unwarp(x,z))));
    slope=Math.max(slope,Math.abs(worldHillY(x+6*sn,z+6*cs)-worldHillY(x,z))/6);
    for (const side of [-1,1]) {
      for (const [w,d] of [[.95,0],[1.03,6],[1.25,-3.3],[1.25,2.7],[1.25,8.7]]) {
        const p=unwarp(x+w*side*cs+d*sn,z-w*side*sn+d*cs);
        const gap=-offRoad(p.x,p.z);
        if (w<1.25) {
          if(gap<tire){tire=gap;tight=p;}
          if (p.x>765 && p.x<780 && p.z>119 && p.z<139 && sn<0) yellow=Math.max(yellow,p.z-ridge(780-p.x)[1]);
        }
        if (gap<clearance) { clearance=gap;worst=p; }
      }
    }
    if (k===path.length-1 && Math.hypot(x-path[k].x,z-path[k].z)<1) return {look,clearance,worst,tire,tight,yellow,slope};
  }
  throw Error('未回到北環大道');
}
// 繞過地標後的雙線段調緩，進站前收坡，站區仍維持水平。
const exitGrade=(hillY(...ridge(45,2))-hillY(...ridge(10,2)))/35;
assert.ok(exitGrade>.10 && exitGrade<.108);
assert.equal(hillY(770,212),20);
assert.ok(Math.abs(hillY(763,212)-20)<1e-9);
for(let x=740;x<=895;x++) for(let z=87;z<=113;z++) assert.equal(hillY(x,z),0);
for (const look of [4,5,6]) {
  const result = drive(look);
  console.log(result);
  assert.ok(result.tire > .4 && result.clearance > .08);
  assert.ok(result.yellow < .9);
  assert.ok(result.slope > .09 && result.slope < .112);
}
for (const [x,z] of [ridge(8,-1.5),ridge(26,-.4)]) {
  resetWheelTrace();
  const fines = [];
  for (let t=z-4;t<z;t+=.05) checkWheelTrace({...warp(x,t),h:-Math.PI/2},n=>fines.push(n));
  assert.deepEqual(fines,[-30]);
  if (x===772) {
    for (let t=z;t>z-5;t-=.05) checkWheelTrace({...warp(x,t),h:-Math.PI/2},n=>fines.push(n));
    for (let t=z-5;t<z;t+=.05) checkWheelTrace({...warp(x,t),h:-Math.PI/2},n=>fines.push(n));
    assert.deepEqual(fines,[-30,-30]);
  }
}
for(let x=837;x<=895;x++) for(let z=90;z<=122;z++) {
  assert.equal(hillY(x,z),0);
  if(x<895) assert.equal(hillDistance(x,z)>0,eastMedianGap(x,z)>0);
}
for(let x=805;x<=839;x++) assert.equal(hillY(x,212),20);
for(let x=757;x<=782;x++) for(let z=216;z<=221;z++)
  assert.ok(Math.abs(hillY(x,z)-hillY(x,212))<1e-6);
assert.equal(solidKind(850,106),'island');
assert.ok(offRoad(850,106)>1 && offRoad(880,106)<-10);
assert.ok(distance(uphillStopLine[0],stopEnd)>.45);
assert.ok(distance(uphillStopLine[1],crossing(0,crossLength))>.23);
assert.ok(distance(downhillStopLine[0],crossing(0,lowerStop(0)))>.22);
let lawnTrees=0;
plantForest((x,z,scale,y)=>{
  if(!inLoopLawn(x,z)) return;
  assert.equal(y,LOOP.lawnY);
  lawnTrees++;
});
assert.ok(lawnTrees>0);