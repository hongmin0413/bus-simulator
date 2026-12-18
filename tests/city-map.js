// 瀏覽器：重畫 images/city.png 右側三張路線小圖與站名。線、站位、箭頭都由遊戲的路網與關卡資料算出，改路線或站位後重跑即可。
// 用法：遊戲頁面執行 (await import('/tests/city-map.js')).draw()，回傳新圖的 data URL，存回 images/city.png。左側大圖只重畫總站。
import { DEPOT, warp } from '../js/config.js';
import { OUTLINE, BLOCKS, RB, routeHalves, junctionPath, inPoly } from '../js/roadnet.js';
import { stopLayout } from '../js/markings.js';
import { LEVELS } from '../js/levels.js';

const SCALE = 0.5, PANEL = { x: 893, w: 314, h: 320 };
const FONT = '"Microsoft JhengHei", sans-serif';
const MAPS = [
  { id: 'practice', y: 133, color: '#2f7de1', label: 238 },
  { id: 'city', y: 503, color: '#d8402f', label: 656 },
  { id: 'rush', y: 873, color: '#1f9d6b', label: 1002 },
];
const at = (p) => { const q = warp(p.x, p.z); return [(q.x + 16) * SCALE, (q.z + 12) * SCALE]; };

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
const depotPoint = (z) => { const [x, y] = DEPOT.w(DEPOT.xc, z); return [(x + 16) * SCALE, (y + 12) * SCALE]; };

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
  g.fillStyle = '#c3d5da'; g.fillRect(8, 560 * SCALE, PANEL.w, PANEL.h);
  shape(OUTLINE.pts, '#b9b8b9');
  for (const b of BLOCKS) shape(b.pts ?? b, inPoly(285, 570, b.pts ?? b) ? '#c8d6bd' : '#dad9d5');
  g.fillStyle = '#c8d6bd'; g.beginPath(); g.arc(...at(RB), RB.island * SCALE, 0, 7); g.fill();
  const corners = DEPOT.outline;
  g.fillStyle = '#b9b8b9'; g.beginPath();
  for (const [cx, cz] of corners) { const [x, z] = DEPOT.w(cx, cz); g.lineTo((x + 16) * SCALE, (z + 12) * SCALE); }
  g.fill();

  if (map.id === 'city') {   // #12 山坡路預留的出城位置
    const [x, y] = at({ x: 509, z: 100 });
    g.strokeStyle = g.fillStyle = '#b5651d'; g.lineWidth = 2.5; g.setLineDash([5, 3]);
    g.beginPath(); g.moveTo(x, y); g.lineTo(PANEL.w, y); g.stroke(); g.setLineDash([]);
    g.font = '11px ' + FONT; g.textAlign = 'center'; g.fillText('#12', 290, y - 8);
  }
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
  g.font = 'bold 10px '+FONT;
  g.fillStyle = '#134d43'; g.fillText(DEPOT.name,start[0],start[1]+11);
  g.restore();
  // 站名
  g.textAlign = 'left'; g.textBaseline = 'middle';
  g.fillStyle = `rgb(${[...g.getImageData(1226, map.y + 4, 1, 1).data].slice(0, 3)})`; g.fillRect(1222, map.label - 8 + 18, 470, 130);
  g.fillStyle = '#263238'; g.font = '14px ' + FONT;
  level.names.forEach((name, k) => {
    const col = k < 5 ? 0 : 1, y = map.label + 27 + (k % 5) * 22;
    g.fillText(k + 1, 1230 + col * 185, y); g.fillText(name, 1251 + col * 185 + (k > 8 ? 4 : 0), y);
  });
}
export async function draw() {
  const image = new Image(); image.src = '/images/city.png?' + Date.now(); await image.decode();
  const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
  const g = canvas.getContext('2d'); g.drawImage(image, 0, 0);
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
  g.fillStyle = '#fff'; g.beginPath(); g.roundRect(77,292,69,24,3); g.fill();
  g.fillStyle = '#144d45'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.font = 'bold 15px '+FONT; g.fillText(DEPOT.name,111.5,304);
  g.restore();
  for (const map of MAPS) panel(g, map);
  return canvas.toDataURL('image/png');
}