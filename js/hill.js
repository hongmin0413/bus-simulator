// 自強路：道路平面座標（m）。路口、山腰與迴車圈共用同一份幾何、標高及車流路徑。
import { TYPES, unwarp } from './config.js';

export const GATE = 740, TOP = 20, CITY_EAST = 895;
export const eastRoad = { start:837, north:89.2, south:122.33, center:105.765 };
export const eastMedian = { start:eastRoad.start, end:CITY_EAST-27, radius:TYPES.L.island };
export const eastMedianOutline = [
  ...arc(eastMedian.start+eastMedian.radius,eastRoad.center,eastMedian.radius,Math.PI/2,Math.PI,12),
  ...arc(eastMedian.end-eastMedian.radius,eastRoad.center,eastMedian.radius,-Math.PI/2,Math.PI,12),
];
export function eastMedianGap(x,z) {
  const {start,end,radius}=eastMedian;
  return radius-Math.hypot(Math.max(start+radius-x,0,x-end+radius),z-eastRoad.center);
}
export const LOOP = { x: 822, z: 212, r: 22, inner:17.5, lawnY:TOP+.2 };
export const inLoopLawn=(x,z)=>(x-LOOP.x)**2+(z-LOOP.z)**2<=LOOP.inner**2;
const PI = Math.PI, bend = 40 * PI;
export function arc(x, z, r, from, sweep, steps) {
  return Array.from({ length: steps + 1 }, (_, i) => {
    const a = from + sweep * i / steps;
    return [x + r * Math.cos(a), z + r * Math.sin(a)];
  });
}
function cubic(a, b, c, d, n = 20) {
  return Array.from({ length: n + 1 }, (_, i) => {
    const t = i / n, u = 1 - t;
    return a.map((v, k) => u ** 3 * v + 3 * t * u * u * b[k] + 3 * t * t * u * c[k] + t ** 3 * d[k]);
  });
}
// 山腰從東向西，再沿圓弧左彎進站。s = 0 在路口出口，平台從站前開始。
export const ridgeWidth = s => 3.5 + .8 * Math.max(0, Math.min(1, (190-s)/15));
export const ridgeEnd = 48 + bend + 62;
export const skew = 17 * PI / 180;
const sn = Math.sin(skew), cs = Math.cos(skew);
// 第十八版以四線段雙黃線軸為基準，s 向 92 巷遞增。
export function crossing(lat, s) {
  return [803.943682+lat*cs-s*sn,113.873348+lat*sn+s*cs];
}
export const crossLength = 16.7 + 12*Math.tan(4*PI/180);
export const lowerStop = lat => crossLength-12-.04*lat;
// 獨立前框兩條長邊跟隨內側停止線，沿行車方向保留 1.1 m 間隔。
const frontCorner = (lat, gap) => crossing(lat,lowerStop(lat)-gap);
export const frontBox = [
  frontCorner(1.4,3.3), frontCorner(5.7,3.3), frontCorner(5.7,1.1),
  frontCorner(1.4,1.1), frontCorner(1.4,3.3),
];
export const outerStop = lat => 2.2-.1*(lat-6.5);
export const divider = 6.5;
// 以四線段縱向里程對齊上坡兩支轉向箭頭。
const uphillArrow = 9.35;
export const turnArrows = [
  [-8.85,uphillArrow,1,-1],[-3,uphillArrow,1,1],[3.25,17.4,-1,-1],[9.8,10.9,-1,1],
];
const tip = crossing(0,crossLength), tangent = Math.tan(21*PI/180);
const extended = x => [x,tip[1]+(x-tip[0])*tangent];
// 地標側前 5 m 延續路口切線。中段保持約 233 m 的轉彎半徑，最後 3 m 漸接山腰圓弧。
// 以距切點的水平距離積分切線，兩段過渡的斜率與曲率均連續。
const entryZ = extended(775)[1], curvature = 0.0043;
const exitSlope = 1.5*(1/50.15-curvature);
const entrySlope = tangent-43*curvature-exitSlope;
function edgeZ(s) {
  if (s<=5) return entryZ+(5-s)*tangent;
  const u=s-5, remaining=43-u;
  const middle=curvature*u*(43-u/2);
  const entry=entrySlope*16/4*(1-Math.max(0,1-u/16)**4);
  const exit=exitSlope*(u-Math.max(0,3-remaining)**3/27);
  return entryZ-middle-entry-exit;
}
function offsetZ(s,gap) {
  if (!gap) return edgeZ(s);
  let q=s,k;
  for(let i=0;i<14;i++) {
    k=(edgeZ(q+.001)-edgeZ(q-.001))/.002;
    const next=s+gap*k/Math.hypot(1,k);
    if(Math.abs(next-q)<1e-7) break;
    q=next;
  }
  return edgeZ(q)+gap/Math.hypot(1,k);
}
// 碰撞查詢只插值，不逐輪迭代求交。
const outside = Array.from({length:193},(_,i)=>offsetZ(i/4,8.6));
const rz=(212-edgeZ(48)-4.3)/2, centerZ=212-rz;
export function ridge(s, lat = 0) {
  if (s <= 48) return [780-s,offsetZ(s,4.3-lat)];
  if (s >= 48 + bend) return [732 + s - 48 - bend, 212 + lat];
  const a = (s - 48) / 40;
  return [732 - (rz + lat) * Math.sin(a), centerZ - (rz + lat) * Math.cos(a)];
}
export const ridgePoints = (lat = 0, lo = 0, hi = ridgeEnd) => {
  const n = Math.ceil((hi - lo) / 1.5);
  return Array.from({ length: n + 1 }, (_, i) => ridge(lo + i * (hi - lo) / n, lat));
};
const curb=ridge(0,4.3);
export const islandArc=[
  ...cubic([784.25,113.15],[788.45,113.15],[791.42,115.65],[791.42,119.19]),
  ...cubic([791.42,119.19],[791.42,122.35],[787.83,126.31],extended(785.1)).slice(1),curb];

export const stopEnd=islandArc[35];
const slope=(tip[1]-stopEnd[1])/(tip[0]-stopEnd[0]);
export const upperStop = lat => crossLength+lat*(slope*cs-sn)/(cs+slope*sn);
export const islandEdge=[...islandArc,
  ...Array.from({length:40},(_,i)=>ridge(i+1,ridgeWidth(i+1)))];
export const hedge=[
  ...Array.from({length:19},(_,i)=>[766.7+17.55*i/18,114.65]),
  ...cubic([784.25,114.65],[787.3,114.65],[789.65,116.5],[789.65,119.19]).slice(1),
  ...cubic([789.65,119.19],[789.65,121.6],[787.45,124.21],[784.65,123.14]).slice(1),
  ...Array.from({length:14},(_,i)=>ridge(i,ridgeWidth(i)+1.87)),[766.3,116.15],[765.94,115.64],[766.06,115.02],[766.7,114.65]];
export const guide=cubic(ridge(0),[790,131.868],crossing(0,upperStop(0)+3.8),tip,80);

// 92 巷沿 38° 延伸 21 m，巷口以切線接自強路外緣。
const end=crossing(14.3,outerStop(14.3)), bendPoint=crossing(12,15), angle=38*PI/180;
const step=([x,z],m,n=0)=>[x+m*Math.cos(angle)-n*Math.sin(angle),z+m*Math.sin(angle)+n*Math.cos(angle)];
const bottom=[808,145.65], top=step(bottom,0,-7);
export const alleyEnd=[step(top,21),step(bottom,21)];
const front=x=>crossing(x,outerStop(x));
const east=x=>[x,end[1]+(x-end[0])*(end[1]-front(6.67)[1])/(end[0]-front(6.67)[0])];
export const northCurb=[[GATE,86.85],[806,86.85],[eastRoad.start,eastRoad.north],[CITY_EAST,eastRoad.north]];
export const walkBack=northCurb.slice(1).reverse().map(([x,z])=>[x,z-3.9]);
export const mouth=[
  ...northCurb,
  [CITY_EAST,eastRoad.south],[eastRoad.start,eastRoad.south],
  ...cubic([837,122.33],[831,122.05],east(827),east(824)).slice(1),east(821),
  ...cubic(east(821),east(818.6),[817.93,118.74],end).slice(1),
  ...cubic(end,[814.4,122.02],[812.8,127],bendPoint).slice(1),
  ...cubic(bendPoint,[810.2,134.3],step(top,-2.6),top).slice(1),
  ...alleyEnd,
  ...cubic(bottom,step(bottom,-6),ridge(-14,-4.3),ridge(-7,-4.3)).slice(1),
  ridge(0,-4.3),...islandArc.slice().reverse(),[740,113.15]];
// 保留停止線的軸線，兩端退到雙黃線外緣及地標紅線之前，含斜切的半線寬。
const yellowClear=.14+.065;
const upperInset=yellowClear+.2*Math.abs(upperStop(1)-upperStop(0))+.01;
const lowerInset=yellowClear+.2*.04+.01;
const stopLength=Math.hypot(tip[0]-stopEnd[0],tip[1]-stopEnd[1]);
export const uphillStopLine=[
  stopEnd.map((v,k)=>v+(tip[k]-v)*.48/stopLength),
  crossing(-upperInset,upperStop(-upperInset)),
];
export const downhillStopLine=[crossing(lowerInset,lowerStop(lowerInset)),crossing(6.33,lowerStop(6.33))];
// 沿弧長取樣，讓每段白虛線等長、首尾都接上雙黃線。
function dashedGuide() {
  const distances = [0];
  for (let i=1;i<guide.length;i++) {
    const [x,z] = guide[i], [u,v] = guide[i-1];
    distances.push(distances[i-1]+Math.hypot(x-u,z-v));
  }
  const total = distances.at(-1), count = Math.round(total/1.48);
  const step = total/(count-.43);
  let i=1;
  function at(s) {
    while (i<guide.length-1 && distances[i]<s) i++;
    const t=(s-distances[i-1])/(distances[i]-distances[i-1]);
    return guide[i-1].map((v,k)=>v+(guide[i][k]-v)*t);
  }
  return Array.from({length:count},(_,j)=>[at(j*step),at((j+.285)*step),at((j+.57)*step)]);
}
export const guideDashes = dashedGuide();
export const inHill = (x, z) => x > 672 && z > 76 && z < 248 && (x >= GATE || z > 115.5);
function axis(x, z) {
  if (x < 732) return 48 + 40 * (Math.atan2(z-centerZ, 732 - x) + PI / 2);
  return z < centerZ ? 780 - x : 48 + bend + x - 732;
}
// 分段坡度之間用拋物線豎曲線銜接，讓跨越坡折的兩軸不會瞬間抬頭。
function ramp(v, length) {
  return v <= 0 ? 0 : v >= length ? v - length / 2 : v * v / (2 * length);
}
const entryGrade = .105;
function grade(s) {
  return .087 * ramp(s, 10) - .037 * ramp(s - 45, 12) + .049 * ramp(s - 85, 12)
    - .014 * ramp(s - 125, 12) - .085 * ramp(s - 192, 12);
}
const climb = grade(204);
function pavementY(x, z) {
  if (!inHill(x, z) || z <= 113.15) return 0;
  // 主路保持水平，離開主路才起坡，兩頭各用 4 m 豎曲線過渡。
  // 彎道往主路靠近後，將緩坡過渡限制在島內，路床橫向維持水平。
  const station=axis(x,z);
  if(x<792 && z<127.7) {
    const s=Math.min(48,780-x);
    const edge=edgeZ(s);
    const blend=Math.min(1,(792-x)/12);
    z+=blend*blend*(3-2*blend)*Math.max(0,127.7-edge)*Math.min(1,(z-113.15)/(edge-113.15));
  }
  const start = entryGrade * (ramp(z - 113.15, 4) - ramp(z - 123.75, 4));
  const t=Math.max(0,Math.min(1,(z-116.9)/10.8));
  const rise=(TOP - entryGrade * 10.6) * grade(station) / climb;
  const flat=Math.max(0,Math.min(1,(x-817)/7))*Math.max(0,Math.min(1,(136-z)/7));
  return (start+rise*t*t*(3-2*t))*(1-flat);
}
// 從山腳到彎道外緣連續填坡。林木基部與地表取相同的坡面標高。
export function terrain(x,z) {
  const foot = -.052;
  if (z<=117 || x<646 || x>897 || z>=267) return foot;
  const fade = Math.min(1,(z-117)/11,(x-646)/38,(897-x)/48,(267-z)/34);
  const u=Math.max(679,Math.min(850,x)), v=Math.max(129,Math.min(237,z));
  let y=pavementY(u,v);
  if (u>732 && v>161 && v<193) {
    const t=(v-161)/32;
    y=pavementY(u,161)*(1-t)+pavementY(u,193)*t;
  }
  const gap=hillDistance(u,v);
  if (v<=161 && u>=780) y=Math.min(y,pavementY(u,z));
  return foot+fade*Math.max(0,y-.55-Math.max(0,gap)*.12);
}

// 路緣外由同一份地形延續車輪接觸高度，避免一過山腰中點就跳到另一側路面。
export function hillY(x,z) {
  if (z<=113.15 || x<646 || x>897 || z>=267) return 0;
  // 擋牆背後的坡腳接到同一條曲線，避免跨越市區判定線時抬車。
  const foot=x>=710 && x<740 && z<=115.5;
  const sample=foot ? 115.501 : z;
  const y=pavementY(x,sample);
  if (foot) return y*Math.max(0,1-hillDistance(x,sample)/5)*(z-113.15)/(sample-113.15);
  if (x>=740 && x<790 && z<129) return y;
  if (x>=756 && x<=784 && z>=215 && z<=222) return y;
  // 中島路床與環道同高，路緣的 20 cm 由 checkCurb 統一疊加。
  if (inLoopLawn(x,z)) return TOP;
  const gap=hillDistance(x,z);
  if (gap<=0 && inHill(x,z)) return y;
  const ground=Math.max(0,terrain(x,z));
  if (!inHill(x,z) || gap>=5) return ground;
  return y+(ground-y)*gap/5;
}
const tmp = {};
export function worldHillY(x, z) {
  if (x < 640) return 0;
  unwarp(x, z, tmp);
  return hillY(tmp.x, tmp.z);
}
// 入口凸出的安全島與 92 巷口以實際邊線判斷；山腰、迴車圈取至路緣的有號距離。
// 每台車每步都會查，邊線先攤平成數字陣列：起點 x、z、向量 x、z、終點 z、長度平方（不計距離的邊為 0）。
let mouthEdges = null;
function flattenMouth() {
  mouthEdges = new Float64Array(mouth.length * 6);
  mouth.forEach(([u, v], i) => {
    const [a, b] = mouth.at(i - 1), dx = u - a, dz = v - b, open = i === 0 || (a === 780 && u === 780);
    mouthEdges.set([a, b, dx, dz, v, open ? 0 : dx * dx + dz * dz], i * 6);
  });
}
function mouthDistance(x, z) {
  if (!mouthEdges) flattenMouth();
  const E = mouthEdges;
  let inside = false, d2 = Infinity;
  for (let i = 0; i < E.length; i += 6) {
    const b = E[i + 1], dz = E[i + 3], px = x - E[i], pz = z - b;
    if ((b > z) !== (E[i + 4] > z) && x < E[i] + pz * E[i + 2] / dz) inside = !inside;
    const len2 = E[i + 5];
    if (!len2) continue;
    const dx = E[i + 2];
    let t = (px * dx + pz * dz) / len2;
    if (t < 0) t = 0; else if (t > 1) t = 1;
    const ex = px - dx * t, ez = pz - dz * t, d = ex * ex + ez * ez;
    if (d < d2) d2 = d;
  }
  return (inside ? -1 : 1) * Math.sqrt(d2);
}
export function hillDistance(x, z) {
  if (x>=eastMedian.start-4 && Math.abs(z-eastRoad.center)<10)
    return Math.max(eastMedianGap(x,z),mouthDistance(x,z));
  if (x >= GATE && x < 785 && Math.abs(z-100) < 10) {
    // 與北環大道實體分隔島相同，島尾以半徑 2 m 的圓弧收口。
    const median = 2-Math.hypot(Math.max(0,x-777),z-100);
    return Math.max(median,mouthDistance(x,z));
  }
  if ((z < centerZ && x >= 780) || (z <= 115.5 && x >= GATE)) return mouthDistance(x, z);
  if (x < 732) return Math.abs(Math.hypot(x-732,z-centerZ)-rz)-ridgeWidth(axis(x,z));
  if (z < centerZ) {
    const s=780-x, i=Math.min(191,Math.floor(s*4));
    const outer=outside[i]+(s*4-i)*(outside[i+1]-outside[i]);
    return Math.max(edgeZ(s)-z,z-outer)*8.6/(outer-edgeZ(s));
  }
  const ring = Math.abs(Math.hypot(x - LOOP.x, z - LOOP.z) - LOOP.r) - 4.5;
  const neck = Math.max(Math.abs(z - 212) - ridgeWidth(48 + bend + x - 732) - Math.max(0, x - 790) * .52, x - 804);
  return Math.min(neck, ring);
}
const join = cubic([790, 213.75], [800, 213.75], [800, 222], [805.5, 226.55]);
export const turnAround = [...join, ...arc(822, 212, 22, 2.419, -4.838, 86).slice(1, -1),
  ...join.slice().reverse().map(([x, z]) => [x, 424 - z])];
export const loopLength = turnAround.reduce((d,[x,z],i,a) =>
  i ? d + Math.hypot(x-a[i-1][0],z-a[i-1][1]) : d, 0);
export const hillAxis = [[GATE,100],[780,100],
  ...cubic([780,100],[797,100],crossing(0,-6),crossing(0,5)).slice(1),
  ...guide.slice().reverse(), ...ridgePoints().slice(1)];
// 往返各有一條行車軌跡。下山左轉讓出兩線寬路段，靠內側停等。
const lane = Array.from({length:45},(_,i)=>{
  const t=i/44;
  return 2.15-.4*t*t*(3-2*t);
});
const mountain = lat => ridgePoints(lat,44,ridgeEnd-4).slice(1);
export const ascent = [[GATE,111],...cubic([782,111],[788,111],[794,114],[794,119]),
  ...cubic([794,119],[794,127],[789,129.18],ridge(0,2.15)).slice(1),
  // 髮夾彎出口稍靠中線，留出公車前懸擺動的空間。
  ...lane.map((d,i)=>ridge(i,d-(i<24 ? .3*Math.sin(PI*i/24)**2 : 0))).slice(1),...mountain(1.75)];
export const descent = [...mountain(-1.75).reverse(),...lane.map((d,i)=>ridge(i,-d)).reverse(),
  ...cubic(ridge(0,-2.15),[793,135.32],crossing(3.25,20),crossing(3.25,9)).slice(1),
  ...cubic(crossing(3.25,9),crossing(3.25,-6),[803,91.5],[776,91.5],32).slice(1),[GATE,91.5]];
export const yellowEnd = 36;
export const nearHairpin = (x, z) => x > 769 && x < 816 && z > 109 && z < 138;