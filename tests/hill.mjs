// 市區環線：在實際 warp 後的路面，以後軸自行車模型試跑雙向及迴車圈。
import assert from 'node:assert/strict';
import { warp, unwarp, dims } from '../js/config.js';
import { offRoad } from '../js/roadnet.js';
import { registerHillLines, resetWheelTrace, checkWheelTrace } from '../js/road-markings.js';
import { yellowEnd, ascent, descent, turnAround, hillY, worldHillY } from '../js/hill.js';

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
          if (p.x>765 && p.x<780 && p.z>125 && p.z<139 && sn<0) yellow=Math.max(yellow,p.z-132);
        }
        if (gap<clearance) { clearance=gap;worst=p; }
      }
    }
    if (k===path.length-1 && Math.hypot(x-path[k].x,z-path[k].z)<1) return {look,clearance,worst,tire,tight,yellow,slope};
  }
  throw Error('未回到北環大道');
}
assert.equal(hillY(770,212),20);
for(let x=740;x<=837;x++) for(let z=87;z<=113;z++) assert.equal(hillY(x,z),0);
for (const look of [4,5,6]) {
  const result = drive(look);
  assert.ok(result.tire > .4 && result.clearance > .08);
  assert.ok(result.yellow > 0 && result.yellow < .9);
  assert.ok(result.slope > .09 && result.slope < .15);
  console.log(result);
}
for (const [x,z] of [[772,133.5],[754,132.4]]) {
  resetWheelTrace();
  const fines = [];
  for (let t=129.8;t<z;t+=.05) checkWheelTrace({...warp(x,t),h:-Math.PI/2},n=>fines.push(n));
  assert.deepEqual(fines,[-30]);
}