// 瀏覽器：重畫 images/design/市區地圖.png 右側三張路線小圖與站名。線、站位、箭頭都由遊戲的路網與關卡資料算出，改路線或站位後重跑即可。
// 用法：遊戲頁面執行 (await import('/tests/city-map.js')).draw()，回傳新圖的 data URL，存回 images/design/市區地圖.png。左圖保留市區底圖，重繪總站、山路及東側路口。
import { DEPOT, warp } from '../js/config.js';
import { OUTLINE, BLOCKS, RB, routeHalves, junctionPath, inPoly } from '../js/roadnet.js';
import { stopLayout } from '../js/markings.js';
import { eastMedianOutline, ridge, ridgeWidth, mouth, arc, LOOP, CITY_EAST } from '../js/hill.js';
import { cityBoundary } from '../js/world.js';
import { LEVELS } from '../js/levels.js';

const OVERVIEW_RIGHT = 1194, COLUMN_GAP = 48;
const SCALE = 0.475, PANEL = { x: OVERVIEW_RIGHT + COLUMN_GAP, w: 446, h: 320 };
const FONT = '"Microsoft JhengHei", sans-serif';
const MAPS = [
  { id: 'practice', notes: ['北環大道右轉進老街巷，經成功路到中山路。','沿途練習右轉、靠站與窄巷會車。','末站後由中山路左轉北環大道回總站。'], y: 133, color: '#2f7de1' },
  { id: 'city', notes: ['從老街巷左轉中華路，經斜向大道到建國路。','右轉北環大道，沿自強路髮夾彎上山。','第 6 站停靠後繞迴車圈，再原路下山。','沿北環大道西行，經第 7、8 站回總站。'], y: 503, color: '#d8402f' },
  { id: 'rush', notes: ['中山路南下，經南興大道進圓環。','從斜向大道轉進重劃區一路，沿建國路南下。','行經海濱路後從民權路北上穿越圓環。','左轉北環大道回總站。'], y: 873, color: '#1f9d6b' },
];
const at = (p) => { const q = warp(p.x, p.z); return [(q.x + 16) * SCALE, (q.z + 32) * SCALE]; };

// 路線的行車軌跡（每段走最外側與中央之間），頭尾接總站門口
function routePoints(level) {
  const halves = routeHalves(level.via), pts = [];
  const mid = (h) => h.type.half * 0.55;
  halves.forEach((h, k) => {
    const next = halves[k + 1], prev = halves[k - 1];
    const s0 = prev ? h.sIn : h.project(DEPOT.xc, DEPOT.roadZ, -1, {}).s, s1 = next ? h.sOut : h.project(DEPOT.xc, DEPOT.roadZ, -1, {}).s;
    for (let s = s0; s < s1; s += 3) pts.push(at(h.P(s, mid(h))));
    pts.push(at(h.P(s1, mid(h))));
    if (next) for (const [x, z] of junctionPath(h, mid(h), h.sOut, next, mid(next), next.sIn)) pts.push(at({ x, z }));
  });
  return { pts, mid };
}
const depotPoint = (z) => { const [x, y] = DEPOT.w(DEPOT.xc, z); return [(x + 16) * SCALE, (y + 32) * SCALE]; };

// 左圖和三條路線圖共用山路外緣。以遊戲座標先補點，再投影到各自的畫布。
function hill(g, project, color, grass) {
  const polygon = pts => {
    g.beginPath();
    for (let i=0;i<pts.length;i++) {
      const [x,z]=pts[i], [u,v]=pts[(i+1)%pts.length];
      const n=Math.ceil(Math.hypot(u-x,v-z)/4);
      for(let j=0;j<n;j++) g.lineTo(...project({x:x+(u-x)*j/n,z:z+(v-z)*j/n}));
    }
    g.closePath(); g.fill();
  };
  g.fillStyle=color;
  polygon(mouth);
  g.fillStyle=grass;
  polygon(eastMedianOutline);
  g.fillStyle=color;
  const edge=side=>Array.from({length:233},(_,s)=>ridge(s,side*ridgeWidth(s)));
  polygon([...edge(1),...edge(-1).reverse()]);
  polygon([[789,208.5],[804,201.22],[804,222.78],[789,215.5]]);
  const circle=r=>arc(LOOP.x,LOOP.z,r,0,Math.PI*2,96);
  polygon(circle(26.5));
  g.fillStyle=grass; polygon(circle(LOOP.inner));
}

// 牆線與碰撞共用同一組分段端點。海色鋪在牆外，林地裁切到牆內。
function boundary(g, project) {
  g.beginPath();
  for(const [x,z] of cityBoundary)g.lineTo(...project({x,z}));
  g.closePath();
}
function sea(g,project,left,right,bottom,color) {
  const shore=cityBoundary.filter(([x,z])=>z>550 && x>-11 && x<CITY_EAST);
  const points=shore.map(([x,z])=>project({x,z}));
  points.push(project({x:CITY_EAST,z:shore.at(-1)[1]}));
  g.fillStyle=color;g.beginPath();
  // 南牆兩端以外仍是海，沿岸線末端高度延伸至圖框。
  g.moveTo(left,points[0][1]);
  for(const p of points)g.lineTo(...p);
  g.lineTo(right,points.at(-1)[1]);g.lineTo(right,bottom);g.lineTo(left,bottom);g.fill();
}
function outline(g, project, width) {
  boundary(g,project);
  g.lineJoin='round';g.lineWidth=width;g.strokeStyle='#496363';g.stroke();
}
function overview(g,image) {
  const point=({x,z})=>{const p=warp(x,z);return [60+p.x*1.25,100+p.z*1.25];};
  const path=(pts,color,width)=>{
    g.beginPath();
    for(const [x,z] of pts)g.lineTo(...point({x,z}));
    g.lineWidth=width;g.strokeStyle=color;g.stroke();
  };
  const label=(text,x,y,size=16)=>{
    g.font='bold '+size+'px '+FONT;
    const w=g.measureText(text).width;
    g.fillStyle='#fff';g.beginPath();g.roundRect(x-w/2-7,y-14,w+14,28,4);g.fill();
    g.fillStyle='#173e30';g.textAlign='center';g.textBaseline='middle';g.fillText(text,x,y);
  };
  g.save();
  const left=32,right=OVERVIEW_RIGHT,top=70,bottom=901;
  // 主圖採城外地面經日照與紋理後的實景色，右側路線圖才淡化。
  g.fillStyle='#857f73';g.fillRect(left,top,right-left,bottom-top);
  sea(g,point,left,right,bottom,'#5d98a4');
  g.save();
  boundary(g,point);g.clip();
  g.fillStyle='#c5d6b7';g.fillRect(36,74,1156,827);
  g.drawImage(image,0,82,828,801,0,82,828,801);
  g.fillStyle='#48494d';g.fillRect(801,214,27,23);
  const approach=z=>Array.from({length:45},(_,i)=>[604+4*i,z]);
  g.beginPath();
  for(const [x,z] of [...approach(86.85),...approach(113.15).reverse()])g.lineTo(...point({x,z}));
  g.fill();
  hill(g,point,'#48494d','#6a904e');
  path(approach(100),'#718f54',5);
  path(Array.from({length:37},(_,i)=>ridge(i)),'#f7d260',1.3);
  g.restore();
  outline(g,point,3);
  // 海岸上的舊路牌跨過牆線，重新排字以免裁掉下緣。
  g.font='18px '+FONT;g.textAlign='center';g.textBaseline='middle';
  for(const [text,x,y,w] of [['海濱路',625,816,66],['台灣洋',646,863,66]]) {
    g.fillStyle='#fff';g.beginPath();g.roundRect(x-w/2,y-14,w,29,3);g.fill();
    g.fillStyle='#111';g.fillText(text,x,y);
  }
  g.fillStyle='#fff';g.beginPath();g.roundRect(546,732,29,104,3);g.fill();
  g.fillStyle='#111';
  [...'重劃區二路'].forEach((ch,i)=>g.fillText(ch,560,744+i*20));
  // 東邊路牌跨過森林邊界，重新排字以免右側被裁掉。
  g.fillStyle='#fff';g.beginPath();g.roundRect(803,443,29,66,3);g.fill();
  g.fillStyle='#111';
  [...'東邊路'].forEach((ch,i)=>g.fillText(ch,817.5,457+i*19));
  // 北環大道東端原為三岔路，延伸後雙向改為五燈。
  g.fillStyle='#48494d';g.fillRect(778,211,46,28);
  g.fillStyle='#818075';g.fillRect(823,191,5,16);
  for(const x of [790,833]) {
    g.beginPath();g.arc(x,225,11,0,Math.PI*2);
    g.fillStyle='#b2f2d6';g.fill();g.strokeStyle='#192a35';g.lineWidth=2;g.stroke();
    g.fillStyle='#142536';g.font='16px '+FONT;g.textAlign='center';g.textBaseline='middle';g.fillText('5',x,226);
  }
  g.fillStyle='#fff';g.beginPath();g.roundRect(343,801,82,29,3);g.fill();
  g.font='18px '+FONT;g.fillStyle='#111';g.fillText('海濱公園',384,816);
  label('北環大道',918,191);
  label('自強路',983,306);
  label('迴車圈',1096,426);
  g.restore();
}

function panel(g, map) {
  const i = LEVELS.findIndex((l) => l.id === map.id), level = LEVELS[i];
  g.save();
  g.translate(PANEL.x, map.y);
  g.beginPath(); g.rect(0, 0, PANEL.w, PANEL.h); g.clip();
  g.fillStyle = '#c9c8c4'; g.fillRect(0, 0, PANEL.w, PANEL.h);
  const shape = (pts, color) => {
    g.fillStyle = color; g.beginPath();
    for (let k = 0; k < pts.length; k++) {
      const [ax, az] = pts[k], [bx, bz] = pts[(k + 1) % pts.length], n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / 4));
      for (let j = 0; j < n; j++) g.lineTo(...at({ x: ax + (bx - ax) * j / n, z: az + (bz - az) * j / n }));
    }
    g.closePath(); g.fill();
  };
  // 海在海濱路外側
  sea(g,at,0,PANEL.w,PANEL.h,'#c3d5da');
  g.save(); boundary(g,at);g.clip();
  g.fillStyle='#dce5d5';g.fillRect(0,0,PANEL.w,PANEL.h);
  shape(OUTLINE.pts, '#b9b8b9');
  for (const b of BLOCKS) shape(b.pts ?? b, inPoly(285, 570, b.pts ?? b) ? '#c8d6bd' : '#dad9d5');
  g.fillStyle = '#c8d6bd'; g.beginPath(); g.arc(...at(RB), RB.island * SCALE, 0, 7); g.fill();
  const corners = DEPOT.outline;
  g.fillStyle = '#b9b8b9'; g.beginPath();
  for (const [cx, cz] of corners) { const [x, z] = DEPOT.w(cx, cz); g.lineTo((x + 16) * SCALE, (z + 32) * SCALE); }
  g.fill();

  hill(g,at,'#b9b8b9','#c8d6bd');
  g.restore();outline(g,at,1.5);
  const { pts, mid } = routePoints(level), start = depotPoint(DEPOT.cz);
  const line = [start, ...pts, start];
  g.strokeStyle = g.fillStyle = map.color; g.lineJoin = g.lineCap = 'round'; g.lineWidth = 2.6;
  g.beginPath(); for (const p of line) g.lineTo(...p); g.stroke();
  // 站位取遊戲實際的停靠區
  const layout = stopLayout(LEVELS).lines.find((l) => l.L === level);
  const stops = layout.spots.map((sp) => at(sp.h.P(sp.phys.s, mid(sp.h))));
  // 箭頭：沿行車方向每 45 像素一個，前後 5 像素方向一致（不在彎裡）、也不壓到站號才畫
  const acc = [0]; for (let k = 1; k < line.length; k++) acc.push(acc[k - 1] + Math.hypot(line[k][0] - line[k - 1][0], line[k][1] - line[k - 1][1]));
  const pos = (d) => { let k = 1; while (k < acc.length - 1 && acc[k] < d) k++; const t = (d - acc[k - 1]) / (acc[k] - acc[k - 1] || 1); return line[k - 1].map((v, j) => v + (line[k][j] - v) * t); };
  const arrows = [];
  for (let d = 30, last = -99; d < acc.at(-1) - 12; d += 2) {
    if (d - last < 45) continue;
    const a = pos(d - 7), b = pos(d), c = pos(d + 7), t0 = Math.atan2(b[1] - a[1], b[0] - a[0]), t1 = Math.atan2(c[1] - b[1], c[0] - b[0]);
    if (Math.abs(Math.atan2(Math.sin(t1 - t0), Math.cos(t1 - t0))) > 0.12) continue;
    if (stops.some((s) => Math.hypot(s[0] - b[0], s[1] - b[1]) < 17) || arrows.some((s) => Math.hypot(s[0] - b[0], s[1] - b[1]) < 14)) continue;
    arrows.push(b); last = d;
    g.save(); g.translate(...b); g.rotate(Math.atan2(c[1] - a[1], c[0] - a[0]));
    g.beginPath(); g.moveTo(6, 0); g.lineTo(-4.5, -4.8); g.lineTo(-4.5, 4.8); g.closePath(); g.fill(); g.restore();
  }
  g.lineWidth = 2; g.font = '11px ' + FONT; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillStyle = '#fff'; g.beginPath(); g.arc(...start, 3.5, 0, 7); g.fill(); g.stroke();
  stops.forEach((s, k) => {
    g.fillStyle = '#fff'; g.beginPath(); g.arc(...s, 8, 0, 7); g.fill(); g.stroke();
    g.fillStyle = '#222'; g.fillText(k + 1, s[0], s[1] + 1);
  });
  g.restore();
  g.textAlign='left';g.textBaseline='middle';g.fillStyle=map.color;g.font='bold 19px '+FONT;
  g.fillText(level.line+' 路　'+level.name+'（'+level.names.length+' 站）',PANEL.x,map.y-25);
  g.fillStyle='#34444e';g.font='15px '+FONT;
  const notesX = PANEL.x + PANEL.w + 28;
  map.notes.forEach((text,k)=>g.fillText(text,notesX,map.y+22+k*26));
  g.fillStyle=map.color;g.font='bold 16px '+FONT;g.fillText('停靠站',notesX,map.y+144);
  level.names.forEach((name,k)=>{
    const x=notesX+(k<5?0:178),y=map.y+176+(k%5)*27;
    g.fillStyle=map.color;g.font='bold 15px '+FONT;g.fillText(k+1,x,y);
    g.fillStyle='#263238';g.font='16px '+FONT;g.fillText(name,x+28,y);
  });
}
function legend(g,image) {
  g.save();
  g.textAlign='left';g.textBaseline='middle';g.font='16px '+FONT;
  const rows=[
    ['大道（寬分隔島）','雙向各 3 線，中央分隔島寬 4 m，設有行道樹。'],
    ['大道（窄分隔島）','雙向各 3 線，中央分隔島寬 0.8 m。'],
    ['一般道路','雙向各 2 線，雙黃線分隔。'],
    ['巷道','雙向各 1 線，路口依標線停讓。'],
    ['圓環','逆時針雙車道，進入前讓環內車先行。'],
    ['銳角斜交','斜向大道、南邊路與海濱公園旁的無號誌路口。'],
    ['三燈','紅燈、黃燈、圓形綠燈。'],
    ['四燈','紅燈、黃燈及兩個方向箭頭。'],
    ['五燈','紅燈、黃燈及左轉、直行、右轉箭頭。']
  ];
  // 沿用原圖與燈號、車道一致的圖符。
  g.drawImage(image,52,907,40,244,52,907,40,244);
  rows.forEach(([title,desc],i)=>{
    const y=920+27*i;
    g.fillStyle='#18383a';g.fillText(title,104,y);g.fillStyle='#35484c';g.fillText(desc,266,y);
  });
  g.fillStyle='#496363';g.fillRect(791,919,32,4);
  g.fillStyle='#c5d6b7';g.fillRect(791,938,32,18);
  g.fillStyle='#5d98a4';g.fillRect(791,965,32,18);
  g.fillStyle='#18383a';g.fillText('城市外牆',838,921);g.fillText('東側森林',838,948);g.fillText('海面',838,975);
  g.restore();
}
export async function draw() {
  const image = new Image(); image.src = new URL('../images/design/市區地圖.png',import.meta.url).href; await image.decode();
  const canvas = document.createElement('canvas'); canvas.width = PANEL.x + 840; canvas.height = 1230;
  const g = canvas.getContext('2d'); g.fillStyle='#faf8f3';g.fillRect(0,0,canvas.width,canvas.height);

  g.font='bold 28px '+FONT;g.fillStyle='#19383a';g.fillText('城市場地俯視圖　　北 ↑',48,51);
  g.fillText('載客路線與停靠站',PANEL.x,51);
  overview(g,image);
  legend(g,image);
  // 左側底圖每公尺 1.25 px。重畫街廓內的場坪，讓人行道跨過車道口。
  const point=(x,z)=>{
    const [u,v]=DEPOT.w(x,z);
    return [60+1.25*u,100+1.25*v];
  };
  g.save();
  g.fillStyle='#9e998e';
  g.fillRect(75,245,73,74);
  g.fillRect(90,244,52,1);
  g.fillRect(105,242,36,2);
  // 站名放在場坪下方，保留車道與圍牆間的鋪面色。
  g.beginPath();
  for(const [x,z] of DEPOT.outline)g.lineTo(...point(x,z));
  g.fillStyle='#46484d'; g.fill();
  g.lineJoin='round'; g.lineWidth=1.3; g.strokeStyle='#335a4a'; g.stroke();
  const { xc, gateHalf, wallZ } = DEPOT;
  g.beginPath();
  g.moveTo(...point(xc-gateHalf,wallZ)); g.lineTo(...point(xc+gateHalf,wallZ));
  g.strokeStyle='#243f3b'; g.lineWidth=.9; g.stroke();
  g.fillStyle = '#fff'; g.beginPath(); g.roundRect(71,290,82,29,3); g.fill();
  g.fillStyle = '#111'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.font = '18px '+FONT; g.fillText(DEPOT.name,112,305);
  g.restore();
  for (const map of MAPS) panel(g, map);
  return canvas.toDataURL('image/png');
}