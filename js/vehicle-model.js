// 車流模型。座標以公尺計，+Z 向前、+X 為駕駛左側。每款車只在初始化時產生遠近兩組網格。
import * as THREE from '../lib/three.module.min.js';

const paint = -1, jacket = -2, helmet = -3;
// 機車騎士的長褲：晴天用原色，雨天換成跟外套同色的雨衣褲（aTint 為 -1，見 traffic.js 的 carInst）
const RIDER_PANTS = 0x283248;
const black = 0x10151d, trim = 0x272e38, chrome = 0xb3c1cc, skin = 0xc58b68;
const sides = [-1, 1], tau = Math.PI * 2;
const circle = (count, fn) => Array.from({ length: count }, (_, i) => fn(tau * i / count));
const vector = a => new THREE.Vector3(...a);
// 保留各控制點，讓玻璃、鈑件和窗框在同一截面接合。
function curve(points, steps) {
  const path = new THREE.CatmullRomCurve3(points.map(vector));
  return path.getPoints((points.length - 1) * steps).map(p => p.toArray());
}

// 各曲面共用內部頂點，折線、鈑件接縫與不同顏色保留分離法線。
class Surface {
  constructor(detail) {
    this.hi = detail;
    this.xyz = []; this.colors = []; this.slots = []; this.indices = [];
    this.color = new THREE.Color();
  }
  point(p, color, shade = 1) {
    this.xyz.push(...p);
    const c = this.color.setHex(color < 0 ? 0xffffff : color);
    this.colors.push(c.r * shade, c.g * shade, c.b * shade);
    return this.slots.push(color < 0 ? -color : this.wetSlot ?? 0) - 1;
  }
  panel(points, color, shade = 1) {
    const a = this.slots.length;
    for (const p of points) this.point(p, color, shade);
    for (let j = 2; j < points.length; j++) this.indices.push(a, a + j - 1, a + j);
  }
  grid(rows, color, loop = false, shades = []) {
    const w = rows[0].length;
    for (let i = 0; i < rows.length; i++) {
      const base = this.slots.length;
      for (const p of rows[i]) this.point(p, color, shades[i]);
      if (!i) continue;
      for (let j = 0; j < w - (loop ? 0 : 1); j++) {
        const a = base + j, b = base + (j + 1) % w;
        this.indices.push(a - w, b - w, b, a - w, b, a);
      }
    }
  }
  solid(rows, color, shades, openTop = false) {
    this.grid(rows, color, true, shades);
    this.panel(rows[0].slice().reverse(), color, 0.63);
    if (!openTop) this.panel(rows.at(-1), color);
  }
  // 橫向截面。每層指定高度、半寬、前後端、圓角和橫向偏移。
  // 切角細分保留首尾，避免速克達薄殼彎折處出現硬稜。
  fairing(rows,color,shades) {
    if (!this.hi) return this.hull(rows,color,shades);
    const smooth = [rows[0]], tones = [shades[0]];
    for (let i=1;i<rows.length;i++) {
      for (const t of [0.23,0.77]) {
        smooth.push(rows[i-1].map((a,j)=>a+(rows[i][j]-a)*t));
        tones.push(shades[i-1]+(shades[i]-shades[i-1])*t);
      }
    }
    smooth.push(rows.at(-1)); tones.push(shades.at(-1));
    this.hull(smooth,color,tones);
  }
  hull(rows, color, shades, openTop = false, corners = this.hi ? 3 : 1) {
    this.solid(rows.map(([y, w, rear, front, r, x = 0]) => {
      const ring = [];
      for (let k = 0; k < 4; k++) {
        const cx = x + (k < 2 ? 1 : -1) * (w - r), cz = k === 0 || k === 3 ? front - r : rear + r;
        const n = corners;
        for (let j = 0; j <= n; j++) {
          const a = (k + j / n) * Math.PI / 2;
          ring.push([cx + Math.sin(a) * r, y, cz + Math.cos(a) * r]);
        }
      }
      return ring;
    }), color, shades, openTop);
  }
  box(x, y, z, w, h, d, color) {
    const ring = yy => [[x-w/2,yy,z+d/2],[x+w/2,yy,z+d/2],[x+w/2,yy,z-d/2],[x-w/2,yy,z-d/2]];
    const a = ring(y-h/2), b = ring(y+h/2);
    this.panel(a.slice().reverse(), color, 0.6);
    this.panel(b, color);
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      this.panel([a[i], a[j], b[j], b[i]], color);
    }
  }
  tube(a, b, r, color, end = r, n = 6, buriedStart = false) {
    if (!this.hi) n = Math.min(5,n);
    const axis = vector(b).sub(vector(a)).normalize();
    const u = new THREE.Vector3(0, 1, 0);
    if (Math.abs(axis.y) > 0.94) u.set(1, 0, 0);
    u.cross(axis).normalize();
    const v = axis.clone().cross(u);
    const ring = (p, radius) => circle(n, angle => vector(p).addScaledVector(u, radius * Math.cos(angle)).addScaledVector(v, radius * Math.sin(angle)).toArray());
    const rows=[ring(a,r),ring(b,end)];
    if(buriedStart) {
      this.grid(rows,color,true);
      this.panel(rows[1],color);
    } else this.solid(rows,color);
  }
  oval(x, y, z, w, h, d, color, n = 10, rings = 0) {
    const steps = rings || (this.hi ? (n >= 16 ? 9 : 6) : 3);
    if (!this.hi && !rings) n = 6;
    // 兩極各共用一個頂點，避免每條經線都在極點生成零面積三角形。
    const bottom = this.point([x,y-h,z],color);
    for (let k = 1; k < steps; k++) {
      const a = Math.PI * (k / steps - 0.5), r = Math.cos(a);
      const start = this.slots.length;
      for (let i = 0; i < n; i++) {
        const t = tau * i/n;
        this.point([x+w*r*Math.sin(t), y+h*Math.sin(a), z+d*r*Math.cos(t)],color);
        const p = start+i, q = start+(i+1)%n;
        if (k === 1) this.indices.push(bottom,q,p);
        else this.indices.push(p-n,q-n,q,p-n,q,p);
      }
    }
    const top = this.point([x,y+h,z],color);
    for (let i = 0; i < n; i++) this.indices.push(top-n+i,top-n+(i+1)%n,top);
  }
  // 沿線搬移同一截面，各段共用接點法線。方向盤閉合，其餘只封住首尾。
  line(points, r, color, count = 4, buriedEnds = false) {
    const closed = points[0] === points.at(-1);
    const path = (closed ? points.slice(0,-1) : points).map(vector);
    const last = path.length-1;
    const rings = [];
    let u;
    for (let i = 0; i <= last; i++) {
      const a = path[i-1] || path[closed ? last : 0], b = path[i+1] || path[closed ? 0 : last];
      const axis = b.clone().sub(a).normalize();
      if (!u) u = Math.abs(axis.x) < 0.9 ? new THREE.Vector3(1,0,0) : new THREE.Vector3(0,1,0);
      u.addScaledVector(axis,-u.dot(axis)).normalize();
      const v = axis.clone().cross(u);
      const radius = Array.isArray(r) ? r[i] : r;
      rings.push(circle(count,angle=>path[i].clone().addScaledVector(u,radius*Math.cos(angle)).addScaledVector(v,radius*Math.sin(angle)).toArray()));
    }
    if (closed) {
      const start = this.slots.length;
      this.grid(rings,color,true);
      for (let i=0;i<count;i++) {
        const a=start+i, b=start+(i+1)%count, d=count*last;
        this.indices.push(a+d,b+d,b,a+d,b,a);
      }
    } else if (buriedEnds) this.grid(rings,color,true);
    else this.solid(rings,color);
  }
  markWheel(start, radius, z) {
    (this.axles ??= []).push({ start, end: this.slots.length, radius, z });
  }
  finish() {
    const g = new THREE.BufferGeometry();
    g.setIndex(this.indices);
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.xyz, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.colors, 3));
    g.setAttribute('aTint', new THREE.Float32BufferAttribute(this.slots, 1));
    if (this.axles) {
      const centers = new THREE.BufferAttribute(new Float32Array(this.slots.length * 2), 2);
      for (const { start, end, radius, z } of this.axles)
        for (let i = start; i < end; i++) centers.setXY(i, radius, z);
      // 輪軸半徑為正，乘客用負值標記座位，靜態車身維持零。
      for (const { start, end, bit } of this.seats ?? [])
        for (let i = start; i < end; i++) centers.setX(i, -bit);
      // 雨刷：X 為零，Y 的大小是第幾支（1、2），正負代表車種的擋風玻璃
      for (const { start, end, code } of this.wipers ?? [])
        for (let i = start; i < end; i++) centers.setY(i, code);
      g.setAttribute('aAxle', centers);
    }
    if (this.plates) {
      const glyph = new THREE.BufferAttribute(new Uint8Array(this.slots.length * 3), 3);
      for (const start of this.plates) for (let k = 0; k < 8; k++) {
        const i = start + 4 * k;
        glyph.setXYZ(i, 0, 1, k+1); glyph.setXYZ(i+1, 1, 1, k+1);
        glyph.setXYZ(i+2, 1, 0, k+1); glyph.setXYZ(i+3, 0, 0, k+1);
      }
      g.setAttribute('aGlyph', glyph);
    }
    g.computeVertexNormals();
    if(this.hiddenFaces?.length) {
      const src=g.index.array;
      let write=this.hiddenFaces[0];
      for(let j=0;j<this.hiddenFaces.length;j++) {
        const from=this.hiddenFaces[j]+3, to=this.hiddenFaces[j+1]??src.length;
        src.copyWithin(write,from,to);
        write+=to-from;
      }
      g.setIndex(new THREE.BufferAttribute(src.subarray(0,write),1));
    }
    g.computeBoundingSphere();
    return g;
  }
}

const glyphs = {
  A: '010101111101101', I: '111010010010111', T: '111010010010010', X: '101101010101101',
};
function lettering(faces, text, w, h, y, z, ink, sign = Math.sign(z)) {
  const dx = w / (text.length * 4 - 1), dy = h / 5;
  for (let i = 0; i < text.length; i++) {
    const glyph = glyphs[text[i]];
    for (let row = 0; row < 5; row++) {
      for (let col = 0; col < 3; col++) {
        if (glyph[row * 3 + col] !== '1') continue;
        const start = col;
        while (col < 2 && glyph[row * 3 + col + 1] === '1') col++;
        const x = sign * ((i * 4 + (start + col + 1) / 2) * dx - w / 2);
        const r = sign * (col - start + 1) * dx / 2, top = y + (2.5 - row) * dy;
        faces.push([x - r, x + r, top - dy, top, z, ink]);
      }
    }
  }
}

export const wheelRadius = { scooter: 0.248, truck: 0.34, car: 0.316, taxi: 0.316 };

function wheels(m, bike, truck, radius) {
  const w = bike ? 0.067 : 0.112, x = bike ? 0 : truck ? 0.88 : 0.831;
  const rim = radius * (truck ? 0.56 : 0.672);
  for (const z of bike ? [-0.674, 0.676] : truck ? [-1.53, 1.63] : [-1.343, 1.343]) {
    const start = m.slots.length;
    for (const s of sides) {
      const ring = (offset, r) => circle(bike && r<0.03 ? 10 : m.hi ? 24 : 12, a => [s*(x + offset), radius + r*Math.cos(a), z + r*Math.sin(a)]);
      if (!bike || s === 1) {
        const rows = [[-w, rim],[-w, radius*0.9],[-w*0.75,radius],[w*0.75,radius],[w,radius*0.91],[w,rim]];
        m.grid(rows.map(([o,r]) => ring(o,r)), 0x1b1c20, true, [0.4,0.6,0.85,0.85,1,0.53]);
      }
      m.panel(ring(w-0.018, rim), 0x353a42);
      m.grid([ring(w-0.019,rim*0.88),ring(w+0.004,rim*0.94),ring(w,rim)], chrome,true);
      const px = s*(x+w+0.008);
      const spoke = (a, r, t=0) => [px,radius+r*Math.cos(a)-t*Math.sin(a),z+r*Math.sin(a)+t*Math.cos(a)];
      for (let j = 0; j < (truck ? 6 : 5); j++) {
        const a = j*tau/(truck ? 6 : 5);
        for (const v of (truck || bike || !m.hi) ? [0] : [-1,1]) {
          const b = a+v*0.175, width = truck ? 0.04 : 0.016;
          m.panel([spoke(a,0.032,-0.021),spoke(b,rim*0.965,-width),spoke(b,rim*0.965,width),spoke(a,0.032,0.021)], v < 0 ? 0x8794a2 : 0xd5dce1);
        }
      }
      // 機車輪轂底部埋入輪盤，不建內側端蓋。
      m.tube([px-s*(bike?0.028:0.024),radius,z],[px+s*0.012,radius,z],truck ? 0.091 : 0.052,chrome,truck ? 0.081 : 0.047,10,bike);
      m.panel(ring(w+0.022,0.026),trim);
    }
    m.markWheel(start, radius, z);
  }
}

// 外殼與護目鏡互相穿入。只移除三個頂點都在另一件內接橢球內的面。
// 保留頂點法線計算用的完整曲面，避免交界反光出現折線。
function scooterHelmet(m,center) {
  const [x,y,z]=center;
  const shell=[x,y,z,0.171,0.184,0.2];
  const visor=[x,y-0.009,z+0.077,m.hi?0.166:0.174,0.115,0.156];
  const chin=[x,y-0.097,z+0.088,0.156,0.067,0.125];
  const start=m.indices.length;
  m.oval(...shell,helmet,m.hi?20:8,m.hi?9:4);
  const seam=m.indices.length;
  m.oval(...visor,0x182637,16);
  if(m.hi) m.oval(...chin,helmet);
  const inside=(i,[cx,cy,cz,w,h,d],r)=>{
    const p=m.indices[i]*3;
    return ((m.xyz[p]-cx)/w)**2+((m.xyz[p+1]-cy)/h)**2+((m.xyz[p+2]-cz)/d)**2 < r*r;
  };
  const buried=(i,shape,r)=>inside(i,shape,r)&&inside(i+1,shape,r)&&inside(i+2,shape,r);
  m.hiddenFaces=[];
  for(let i=start;i<m.indices.length;i+=3) {
    if(i<seam ? m.hi && (buried(i,visor,0.96)||buried(i,chin,0.91)) : buried(i,shell,m.hi?0.96:0.84)) m.hiddenFaces.push(i);
  }
}

// 騎士的全身式雨衣，只在雨天畫（aTint 為 -2，見 traffic.js 的 carInst）：帽子塞在安全帽下蓋住脖子，下襬蓋過大腿、膝蓋到小腿，後面垂在坐墊兩側
function riderRaincoat(m, p) {
  const white = 0xffffff, hi = m.hi;
  m.wetSlot = -2;
  const around = (rows, n, from, to, shades) => m.grid(rows.map(([y, w, d, z]) => Array.from({ length: n + 1 }, (_, i) => {
    const a = from + (to - from) * i / n;
    return p(w * Math.sin(a), y, z + d * Math.cos(a));
  })), white, false, shades);
  // 雨衣帽從肩膀收進安全帽下緣，後面與兩側蓋住脖子；正面領口開低，露出一點脖子。每列最後一項是正面往下降多少
  const hood = hi ? [[0.44,0.195,0.145,0.097,0],[0.482,0.132,0.122,0.104,0.012],[0.522,0.106,0.11,0.112,0.03],[0.58,0.104,0.112,0.118,0.075]]
    : [[0.44,0.195,0.145,0.097,0],[0.5,0.114,0.114,0.107,0.02],[0.58,0.104,0.112,0.118,0.075]];
  const n = hi ? 14 : 6;
  m.grid(hood.map(([y, w, d, z, dip]) => Array.from({ length: n + 1 }, (_, i) => {
    const a = tau * i / n;
    return p(w * Math.sin(a), y - dip * Math.max(0, Math.cos(a)), z + d * Math.cos(a));
  })), white, false, hi ? [0.96,0.86,0.97,0.84] : [0.96,0.9,0.86]);
  // 每列：高度、前後、半寬，兩側往下與往後垂多少
  const lap = hi ? [[0.17,0.215,0.175,0.05,0.03],[0.115,0.29,0.24,0.13,0],[0.075,0.41,0.264,0.14,0],[0.01,0.5,0.268,0.1,0.09],[-0.13,0.505,0.264,0.03,0.16],[-0.3,0.465,0.25,0,0.18]]
    : [[0.17,0.215,0.175,0.05,0.03],[0.075,0.41,0.264,0.14,0],[-0.3,0.48,0.255,0,0.18]];
  m.grid(lap.map(([y, z, w, down, back]) => (hi ? [-1,-0.97,-0.72,0,0.72,0.97,1] : [-1,-0.8,0.8,1]).map(x => {
    const side = Math.abs(x) === 1 ? 1 : Math.abs(x) > 0.9 ? 0.35 : 0;
    return p(x*w, y-down*side-(x ? 0 : 0.012), z-back*side);
  })), white, false, hi ? [0.9,0.98,1,0.96,0.86,0.8] : [0.95,1,0.82]);
  if (hi) around([[0.15,0.19,0.16,0.055],[0.02,0.24,0.2,0.05],[-0.13,0.272,0.27,0.05]],9,Math.PI*0.3,Math.PI*1.7,[0.9,0.94,0.82]);
  m.wetSlot = 0;
}

// 三點式織帶沿胸前折向肩後，腰帶繞過兩側。兩種軀幹的前緣深度不同。
function seatBelt(m, p, bus = false) {
  const belt = 0x101218;
  const shoulder = bus
    ? [[-0.175,0.14,0.126],[-0.11,0.2,0.142],[0.12,0.49,0.14],[0.163,0.588,0.093],[0.18,0.592,-0.06],[0.19,0.55,-0.25]]
    : [[-0.15,0.15,0.186],[-0.09,0.21,0.217],[0.10,0.434,0.249],[0.16,0.49,0.2],[0.205,0.46,-0.19]];
  m.grid(shoulder.map(([x,y,z]) => [p(x-0.02,y+0.013,z),p(x+0.02,y-0.013,z)]),belt);
  // 腰帶沿軀幹圓角繞過去（直線會切進身體），前段高過大腿，往後斜下到椅座。每點是 [x, z, 高度]
  const half = bus
    ? [[0.12,0.142,0.155],[0.177,0.125,0.15],[0.215,0.087,0.138],[0.232,0.03,0.125],[0.232,-0.1,0.098],[0.22,-0.24,0.07]]
    : [[0.105,0.212,0.162],[0.192,0.125,0.145],[0.188,-0.1,0.085]];
  const waist = [...half.map(([x,z,y]) => [-x,z,y]).reverse(), ...half];
  m.grid(waist.map(([x,z,y]) => [p(x,y+0.022,z),p(x,y-0.022,z)]),belt);
  // 帶扣只做在近景模型，遠景看不到
  const z = bus ? 0.15 : 0.206, back = bus ? 0.025 : 0.044, y = 0.128;
  if (m.hi) m.panel([p(-0.184,y,z-back),p(-0.125,y,z),p(-0.125,y+0.056,z),p(-0.184,y+0.056,z-back)],0x59616b);
}

export function busSeatBelt() {
  const m = new Surface(true);
  seatBelt(m, (x,y,z) => [x,y-0.3,z], true);
  return m.finish();
}

// 座位位元與車流實例共用，乘客與安全帶一起加入車身網格。
export const FRONT_RIGHT = 1, REAR_LEFT = 2, REAR_RIGHT = 4;
function person(m, bike, truck, seat = 0) {
  const passenger = seat !== 0, rear = seat === REAR_LEFT || seat === REAR_RIGHT;
  const right = seat === FRONT_RIGHT || seat === REAR_RIGHT;
  const x = bike ? 0 : right ? -0.431 : 0.431;
  const y = bike ? 0.824 : truck ? 1.02 : rear ? 0.524 : 0.589;
  const z = bike ? -0.117 : truck ? 1.426 : rear ? -0.921 : -0.103;
  const shirt = bike ? jacket : seat === REAR_LEFT ? 0x578573 : seat === REAR_RIGHT ? 0x92638a : passenger ? 0xb96848 : 0x37526c;
  const along = (a,b,t) => a.map((v,i)=>v+(b[i]-v)*t);
  const p = (a,b,c) => [x+a,y+b,z+c];
  const bend = (a,b,c) => along(along(a,b,0.9),along(b,c,0.1),0.5);
  if (!bike) {
    seatBelt(m, right ? (a,b,c) => p(-a,b,c) : p);
    const n = rear ? 8 : 10, rings = rear && m.hi ? 4 : 0;
    m.oval(...p(0,0.657,0.115),0.116,0.13,0.118,skin,n,rings);
    m.oval(...p(0,0.721,0.091),0.126,0.082,0.128,0x211c1b,n,rings);
  }
  if (rear || (passenger && !m.hi)) {
    // 後排和遠景共用簡化軀幹，底面藏在椅墊內，後排近景補臉和前臂。
    const ring = (h,w,d) => circle(6, a => p(w*Math.sin(a),h,0.08+d*Math.cos(a)));
    m.grid([ring(0,0.18,0.1),ring(0.42,0.24,0.15),ring(0.55,0.09,0.08)],shirt,true);
    if (m.hi) {
      m.oval(...p(0,0.65,0.215),0.023,0.029,0.019,skin,4,3);
      for (const s of sides) {
        m.tube(p(s*0.095,0.051,0.04),p(s*0.095,0.05,0.37),0.078,0x283248,0.069,4);
        m.oval(...p(s*0.05,0.677,0.224),0.019,0.017,0.013,black,4,3);
        m.tube(p(s*0.205,0.14,0.2),p(s*0.09,0.13,0.354),0.05,skin,0.042,4);
      }
    }
    for (const s of sides) m.grid([0.12,0.41].map(h => circle(4, a =>
      p(s*0.205+0.06*Math.sin(a),h,0.25-0.37*h+0.07*Math.cos(a)))),shirt,true);
    return;
  }
  m.hull([[y,0.15,z-0.081,z+0.176,0.076,x],[y+0.22,0.173,z-0.064,z+0.2,0.082,x],
    [y+0.443,0.21,z-0.041,z+0.236,0.106,x],[y+0.51,0.096,z+0.015,z+0.17,0.064,x]], shirt,[0.48,0.86,1,0.72]);
  if (bike) riderRaincoat(m, p);
  m.tube(p(0,0.474,0.096),p(0,0.585,0.129),0.063,skin);
  m.wetSlot = 0;
  if (bike) {
    scooterHelmet(m,p(0,0.702,0.122));
    m.line([p(-0.128,0.745,0.292),p(0,0.765,0.331),p(0.128,0.745,0.292)],0.008,0x667e91);
  } else {
    m.oval(...p(0,0.65,0.215),0.023,0.029,0.019,skin);
  }
  for (const s of sides) {
    const shoulder = p(s*0.181,0.407,0.087), elbow = p(s*0.245,0.226,bike ? 0.31 : passenger ? 0.135 : 0.243);
    if (passenger) m.tube(p(s*0.097,0.083,0.06),p(s*0.097,0.085,0.411),0.086,0x283248,0.073);
    const hand = passenger ? p(s*0.095,0.194,0.34) : p(s*(bike ? 0.284 : 0.154),bike ? 0.351 : 0.399,bike ? 0.586 : 0.452);
    if (bike) {
      // 從肩到袖口一體成形，避免圓球關節穿過衣袖。
      m.line([along(shoulder,elbow,-0.19),along(shoulder,elbow,-0.08),along(shoulder,elbow,0.13),
        along(shoulder,elbow,0.8),bend(shoulder,elbow,hand),along(elbow,hand,0.2),hand],
        [0.035,0.064,0.079,0.058,0.056,0.053,0.037],shirt,m.hi ? 9 : 5);
    } else {
      m.oval(...shoulder,0.075,0.075,0.079,shirt);
      m.tube(shoulder,elbow,0.078,shirt,0.055);
      m.oval(...elbow,0.056,0.056,0.057,shirt);
      m.tube(elbow,hand,0.057,skin,0.037);
    }
    m.oval(...hand,0.054,0.047,0.056,bike ? trim : skin);
    if (bike) {
      m.tube(p(s*0.162,0.697,0.166),p(s*0.176,0.697,0.166),0.03,trim);
      const knee = p(s*0.167,-0.034,0.43), ankle = p(s*0.155,-0.433,0.293);
      const hip = p(s*0.1,0.046,0);
      m.wetSlot = -1;
      m.line([hip,along(hip,knee,0.8),bend(hip,knee,ankle),along(knee,ankle,0.2),ankle],
        [0.098,0.082,0.076,0.074,0.053],RIDER_PANTS,m.hi ? 9 : 5);
      m.wetSlot = 0;
      m.oval(...p(s*0.155,-0.449,0.364),0.069,0.065,0.148,trim);
      m.oval(...p(s*0.155,-0.487,0.364),0.071,0.032,0.151,0xb3b5b2,10,4);
    } else {
      m.oval(...p(s*0.05,0.677,0.224),0.019,0.017,0.013,black);
      m.oval(...p(s*0.095,0.646,0.118),0.018,0.031,0.021,skin);
    }
  }
}

function cabin(m, truck) {
  const y = truck ? 1.02 : 0.589, z = truck ? 1.426 : -0.103;
  const dash = z+0.646, lip = truck ? 0.18 : 0.4;
  m.box(0,y-0.16,truck ? z+0.261 : 0,1.746,0.1,truck ? 1.36 : 1.972,black);
  if (!truck) {
    m.box(0,0.473,-0.816,1.334,0.102,0.452,trim);
    m.box(0,0.77,-1.111,1.334,0.456,0.169,trim);
    m.box(0,0.95,-1.32,1.57,0.067,0.41,black);
  }
  for (const s of sides) {
    const x = s*0.431;
    m.hull([[y-0.092,0.231,z-0.25,z+0.271,0.065,x],[y+0.038,0.219,z-0.25,z+0.282,0.079,x]],trim);
    m.hull([[y,0.218,z-0.23,z-0.058,0.068,x],[y+0.351,0.232,z-0.282,z-0.106,0.077,x],
      [y+0.53,0.186,z-0.298,z-0.148,0.074,x]],0x343d47,[0.57,1,0.75]);
    m.oval(x,y+0.61,z-0.224,0.148,0.126,0.081,trim);
    if (!truck) m.oval(x,1.039,-1.122,0.151,0.123,0.085,trim);
    if (m.hi) {
      for (const v of sides) m.tube([x+v*0.177,y+0.066,z-0.075],[x+v*0.158,y+0.459,z-0.153],0.046,trim);
      m.box(s*0.837,y+0.154,truck ? z : 0,0.062,0.36,truck ? 1.1 : 1.964,trim);
      m.box(s*0.795,y+0.21,z,0.091,0.039,0.55,0x69717a);
    }
  }
  m.hull([[y+0.137,0.815,dash-0.087,dash+lip,0.054],[y+0.348,0.86,dash-0.107,dash+lip,0.083],
    [y+0.39,0.823,dash-0.081,dash+lip-0.044,0.063]],0x303844,[0.43,0.8,1]);
  m.oval(0.431,y+0.396,dash-0.028,0.219,0.089,0.077,black);
  if (m.hi) {
    m.box(0,y+0.127,dash-0.061,1.564,0.354,0.116,0x222832);
    m.box(0,y+0.277,dash-0.148,1.537,0.013,0.016,chrome);
    const screen = dash-0.178;
    m.hull([[y-0.025,0.172,screen-0.052,dash+0.043,0.038],[y+0.313,0.159,screen+0.012,dash+0.031,0.043]],trim);
    m.box(0,y+0.363,screen+0.017,0.314,0.182,0.042,black);
    m.box(0,y+0.363,screen-0.006,0.278,0.151,0.005,0x152c3f);
    // 地圖與中控台面板只保留朝駕駛的一面。
    const tile = (x,h,w,t,c,depth=0) => {
      const z = screen-0.01-depth;
      m.panel([[x,y+h,z],[x+w,y+h,z],[x+w,y+h+t,z],[x,y+h+t,z]],c);
    };
    if (!truck) {
      for (let k=0;k<5;k++) for (let n=0;n<3;n++) {
        tile(-0.132+0.041*k,0.296+0.046*n,0.036,0.041,(n+k)%4 ? 0x325266 : 0x387262);
      }
      tile(-0.056,0.295,0.009,0.097,0x68ceff,0.002);
      tile(-0.056,0.387,0.109,0.009,0x68ceff,0.002);
      tile(0.046,0.382,0.016,0.018,0xff8156,0.004);
      for (let k=0;k<3;k++) tile(0.091,0.319+k*0.039,0.026,0.024,[0x53cfbb,0xe2ba74,0x77abe3][k]);
    } else {
      tile(-0.128,0.311,0.255,0.104,0x25313b);
      for(let k=0;k<16;k++) tile(-0.118+k*0.015,0.331,0.009,0.01+0.043*Math.abs(Math.sin(k*0.7)),0xf0af56,0.002);
    }
    m.box(0,y+0.207,screen-0.021,0.308,0.103,0.046,black);
    m.box(0,y+0.213,screen-0.046,0.124,0.042,0.008,0x388097);
    m.box(0,y+0.074,z+0.248,0.261,0.232,0.493,trim);
    m.box(0,y+0.194,z+0.246,0.196,0.012,0.226,chrome);
    m.box(0,y+0.204,z+0.246,0.17,0.012,0.203,black);
    m.tube([0,y+0.204,z+0.229],[0,y+0.289,z+0.202],0.031,0x424751,0.018);
    m.oval(0,y+0.29,z+0.202,0.039,0.044,0.046,black);
    for (const s of sides) {
      m.box(s*0.689,y+0.324,dash-0.145,0.122,0.067,0.022,black);
      for (let n=0;n<3;n++) m.box(s*0.689,y+0.305+0.017*n,dash-0.158,0.101,0.006,0.014,0x757d87);
      m.tube([s*0.105,y+0.209,screen-0.041],[s*0.105,y+0.209,screen-0.067],0.031,chrome);
      m.tube([s*0.105,y+0.209,screen-0.066],[s*0.105,y+0.209,screen-0.071],0.026,trim);
      m.box(s*0.105,y+0.224,screen-0.073,0.004,0.014,0.004,0xe0f4ff);
      const gx = 0.431+s*0.078, gz = dash-0.124;
      m.tube([gx,y+0.391,dash-0.086],[gx,y+0.391,gz],0.067,trim,0.066,14);
      m.tube([gx,y+0.391,gz],[gx,y+0.391,gz-0.006],0.057,black,0.057,14);
      for (let k=0;k<9;k++) {
        const a = (k-4)*0.56;
        m.box(gx+0.046*Math.sin(a),y+0.391+0.046*Math.cos(a),gz-0.009,0.006,0.007,0.002,k<7 ? 0xe2f1ff : 0xe23d34);
      }
      m.tube([gx,y+0.391,gz-0.011],[gx+0.026,y+0.425,gz-0.011],0.003,0xf24422);
      const thigh = 0.431+s*0.111;
      m.tube([thigh,y+0.055,z],[thigh,y+0.061,z+0.376],0.097,0x232b39,0.078);
      m.tube([thigh,y+0.061,z+0.376],[thigh,y-0.169,z+0.506],0.078,0x232b39,0.064);
    }
    // 後視鏡按前擋上緣定位。轎車前擋較斜，沿用貨車儀表台偏移會穿出玻璃。
    const mirrorZ = truck ? 2.005 : 0.204;
    const mount = truck ? [0,1.876,2.037] : [0,1.426,0.216];
    m.box(0,y+0.739,mirrorZ,0.237,0.067,0.044,black);
    m.tube([0,y+0.739,mirrorZ],mount,0.014,trim);
  }
  const center = [0.431,y+0.368,z+0.45];
  const rim = circle(m.hi ? 18 : 10, a=>[center[0]+0.169*Math.sin(a),center[1]+0.151*Math.cos(a),center[2]+0.075*Math.cos(a)]);
  if (m.hi) m.line([...rim,rim[0]],0.018,black);
  m.tube(center,[0.431,y+0.31,dash],0.062,trim);
  m.box(0.431,y+0.368,z+0.45,0.313,0.038,0.035,trim);
  m.oval(0.431,y+0.371,z+0.424,0.079,0.064,0.038,trim);
  m.oval(0.431,y+0.375,z+0.387,0.025,0.014,0.005,chrome);
  m.tube([0.431,y+0.33,z+0.426],[0.431,y+0.216,z+0.375],0.021,chrome);
  person(m,false,truck);
  m.seats = [];
  if (m.hi) for (const bit of truck ? [FRONT_RIGHT] : [FRONT_RIGHT, REAR_LEFT, REAR_RIGHT]) {
    const start = m.slots.length;
    person(m,false,truck,bit);
    m.seats.push({ start, end: m.slots.length, bit });
  }
}

// 用輪拱採樣點切出裙線，前後端逐漸內收。車頂和側窗共用上緣，避免 A 柱漏光。
function sedan(m, glass, hl, taxi) {
  const profile = [[-hl,0.737,0.889,0.292],[-hl+0.082,0.845,0.956,0.265],[-hl+0.257,0.923,0.988,0.24]];
  for (const axle of [-1.343,1.343]) {
    const n = m.hi ? 20 : 8;
    for (let i=0;i<=n;i++) {
      const a = Math.PI*i/n, z = axle-0.355*Math.cos(a);
      const top = z < 0 ? 1.015-0.023*(z+1.42) : 0.931-0.14*(z-0.999);
      profile.push([z,0.95-0.012*Math.abs(z-axle),top,i===0||i===n ? 0.235 : 0.314+0.353*Math.sin(a)]);
    }
  }
  profile.push([0,0.934,0.968,0.235],[hl-0.274,0.906,0.806,0.238],[hl-0.081,0.807,0.759,0.239],[hl,0.674,0.706,0.257]);
  profile.sort((a,b)=>a[0]-b[0]);
  for (const s of sides) {
    const edge = profile.map(([z,w,y,low])=>[
      [s*0.675,low,z],[s*(w-0.036),low,z],[s*(w-0.01),low+0.047,z],
      [s*(w-0.029),low+(y-low)*0.48,z],[s*w,y-0.119,z],[s*(w-0.008),y-0.069,z],[s*(w-0.066),y,z],
    ]);
    const tones = [0.21,0.52,0.97,0.69,0.84,1.19,1];
    m.grid(tones.map((_,i)=>edge.map(row=>row[i])),paint,false,tones);
    for (const axle of [-1.343,1.343]) {
      const arch = edge.filter(r=>Math.abs(r[0][2]-axle)<0.356);
      m.panel(arch.map(r=>r[0]),black);
    }
    m.box(s*0.901,0.242,0,0.047,0.044,1.967,black);
    if (m.hi) {
      m.line([[s*0.926,0.276,-0.964],[s*0.925,0.471,-0.968],[s*0.949,0.852,-1.13],[s*0.918,0.961,-1.12]],0.005,trim);
      m.line([[s*0.922,0.277,0.902],[s*0.925,0.498,0.851],[s*0.941,0.812,0.796],[s*0.897,0.938,0.735]],0.005,trim);
      for (const z of [-0.839,0.021]) {
        const y = 0.849-z*0.043;
        m.oval(s*0.938,y,z,0.015,0.034,0.113,0x505762);
        m.oval(s*0.953,y+0.012,z,0.02,0.017,0.094,chrome);
      }
      m.line([[s*0.933,0.968,-0.189],[s*0.944,0.871,-0.172],[s*0.919,0.511,-0.139],[s*0.921,0.274,-0.125]],0.006,trim);
    }
    outsideMirror(m,s,'car');
  }
  for (const front of [false,true]) {
    const deck = profile.filter(([z])=>front ? z>0.985 : z< -1.335);
    m.grid(deck.map(([z,w,y])=>[[-w+0.066,y,z],[-w*0.66,y+0.029,z],[0,y+0.043,z],[w*0.66,y+0.029,z],[w-0.066,y,z]]),paint);
    const [z,w,y,low] = front ? deck.at(-1) : deck[0];
    m.panel([[-w,low,z],[w,low,z],[w,y,z],[w*0.66,y+0.029,z],[0,y+0.043,z],[-w*0.66,y+0.029,z],[-w,y,z]],paint);
  }
  const steps = 3;
  const roof = curve([[-1.343,1.046,0.883],[-1.131,1.203,0.811],[-0.784,1.401,0.728],[-0.563,1.446,0.711],
    [-0.235,1.462,0.704],[0.061,1.431,0.722],[0.236,1.376,0.737],[0.621,1.139,0.817],[0.988,0.969,0.881]],steps);
  const arcs = roof.map(([z,h,w])=>[-1,-0.875,-0.58,0,0.58,0.875,1].map(k=>[k*w,h+0.052*(1-k*k),z]));
  const rear = 2*steps, front = 6*steps;
  m.grid(arcs.slice(rear,front+1),paint);
  for (const start of [0,front]) {
    const panes = arcs.slice(start,start+rear+1);
    glass.grid(panes,0x304759,false,panes.map((_,i)=>start ? 0.58+0.66*i/rear : 1-0.47*i/rear));
  }
  for (const s of sides) {
    const upper = arcs.map(r=>r[s===1?6:0]);
    const lower = roof.map(([z])=>[s*0.884,0.983-z*0.041,z]);
    m.grid([lower.slice(0,rear+1),upper.slice(0,rear+1)],paint);
    glass.grid([lower.slice(rear),upper.slice(rear)],0x203443,false,[1.2,0.68]);
    // 一條連續的翻邊由 C 柱延伸到 A 柱，橡膠條跟隨下緣，避免兩種材質交疊。
    const lip = upper.map(([x,y,z],i)=>{
      const a = upper[Math.max(0,i-1)], b = upper[Math.min(upper.length-1,i+1)];
      const dy = b[1]-a[1], dz = b[2]-a[2], len = Math.hypot(dy,dz);
      const width = i >= front ? 0.052 : 0.036;
      return [x+s*0.021, y-width*dz/len, z+width*dy/len];
    });
    m.grid([upper.map(([x,y,z])=>[x-s*0.025,y+0.001,z]),
      upper.map(([x,y,z])=>[x,y+0.009,z]),
      upper.map(([x,y,z])=>[x+s*0.018,y-0.002,z]),lip],paint,false,[1,1.1,0.93,0.76]);
    m.grid([lip.slice(rear),lip.slice(rear).map(([x,y,z])=>[x+s*0.003,y-0.016,z])],black);
    const sill = [lower[0],lower.at(-1)];
    m.line(sill,0.021,black);
    m.line(sill.map(([x,y,z])=>[x+s*0.017,y-0.012,z]),0.009,chrome);
    // 車柱從窗台接到膠條下端，不穿出車頂。
    for (const [i,z,width] of [[rear,-0.784,0.037],[4*steps,-0.188,0.052],[7*steps,0.737,0.016]]) {
      const [x,y,t] = lip[i], h = 0.983-z*0.041;
      m.grid([[s*0.896,h,z],[x+s*0.001,y-0.007,t]].map(([a,b,c])=>[
        [a-s*0.042,b,c-width],[a,b,c-width],[a,b,c+width],[a-s*0.042,b,c+width],
      ]),black,true);
    }
  }
  if (taxi) {
    m.hull([[1.493,0.316,-0.491,-0.218,0.056],[1.542,0.301,-0.478,-0.235,0.064]],black);
    m.hull([[1.536,0.289,-0.462,-0.241,0.044],[1.682,0.247,-0.445,-0.258,0.035],[1.698,0.221,-0.437,-0.267,0.033]],0xfff6dc);
    for (const s of sides) m.box(0.222*s,1.608,-0.351,0.051,0.114,0.217,0xf7a211);
  }
  cabin(m,false);
  sedanTrim(m,hl);
}

function sedanTrim(m, hl) {
  // 在車頭與車尾轉角處切段，避免跨過折角的三角形陷進保桿。
  function applique(points, color, depth, front) {
    const cut = front ? 0.698 : 0.766;
    const sign = points[0][0] < 0 ? -1 : 1;
    const polygon = [];
    for (let i=0;i<points.length;i++) {
      const [x,y] = points[i], [u,v] = points[(i+1)%points.length];
      polygon.push([x,y]);
      if ((sign*x-cut)*(sign*u-cut)<0) polygon.push([sign*cut,y+(v-y)*(sign*cut-x)/(u-x)]);
    }
    for (const side of [-1,1]) {
      const part = polygon.filter(([x])=>side*(sign*x-cut)>=0);
      if (part.length<3) continue;
      m.panel(part.map(([x,y])=>{
        const retreat = Math.max(0,sign*x-cut)*(front ? 0.587 : 0.733);
        return [x,y,(front ? 1 : -1)*(hl+0.016+depth-retreat)];
      }),color);
    }
  }
  const nose = (xy,c,d=0) => applique(xy,c,d,true);
  const tail = (xy,c,d=0) => applique(xy,c,d,false);
  nose([[-0.654,0.299],[0.654,0.299],[0.492,0.564],[-0.492,0.564]],black);
  nose([[-0.498,0.642],[0.498,0.642],[0.308,0.559],[-0.308,0.559]],trim);
  if (m.hi) for(let i=0;i<6;i++) {
    const y=0.321+i*0.043;
    m.box(0,y,hl+0.018,1.199-i*0.051,0.011,0.009,0x444b54);
  }
  for (const s of sides) {
    const flip = pts=>pts.map(([x,y])=>[s*x,y]);
    nose(flip([[0.311,0.618],[0.56,0.562],[0.824,0.6],[0.851,0.706],[0.612,0.704],[0.325,0.65]]),black,0.009);
    nose(flip([[0.387,0.632],[0.57,0.599],[0.806,0.631],[0.829,0.692],[0.614,0.683]]),0x8398a8,0.022);
    nose(flip([[0.308,0.619],[0.599,0.575],[0.815,0.612],[0.824,0.637],[0.58,0.604]]),0xf2feff,0.039);
    nose(flip([[0.596,0.368],[0.71,0.272],[0.841,0.361],[0.823,0.542],[0.716,0.51]]),black,0.006);
    nose(flip([[0.709,0.325],[0.795,0.352],[0.814,0.511],[0.785,0.478]]),chrome,0.025);
    m.tube([s*0.563,0.655,hl+0.022],[s*0.563,0.655,hl+0.044],0.044,trim,0.041,12);
    m.tube([s*0.563,0.655,hl+0.044],[s*0.563,0.655,hl+0.048],0.031,0xe9fbff);
    tail(flip([[0.211,0.866],[0.791,0.896],[0.863,0.831],[0.785,0.703],[0.486,0.699]]),0x5d101a,0.006);
    tail(flip([[0.266,0.849],[0.799,0.874],[0.851,0.828],[0.797,0.803],[0.419,0.799]]),0xd01c29,0.023);
    tail(flip([[0.831,0.815],[0.771,0.718],[0.719,0.719],[0.757,0.835]]),0xe52831,0.027);
    tail(flip([[0.641,0.38],[0.793,0.398],[0.807,0.446],[0.665,0.427]]),0xb11620);
    if (m.hi) {
      m.line([[s*0.293,0.606,hl+0.037],[s*0.084,0.581,hl+0.037],[0,0.589,hl+0.037]],0.014,chrome);
      m.line([[s*0.34,0.812,hl-0.266],[s*0.518,0.941,1.184],[s*0.744,0.972,1.002]],0.007,paint);
    }
  }
  m.oval(0,0.615,hl+0.044,0.074,0.048,0.012,chrome);
  m.oval(0,0.615,hl+0.052,0.055,0.036,0.012,0x243546);
  if (m.hi) {
    m.line([[-0.468,0.764,-hl-0.015],[-0.339,0.488,-hl-0.015],[0.339,0.488,-hl-0.015],[0.468,0.764,-hl-0.015]],0.006,trim);
    m.box(0,0.913,-hl-0.016,1.393,0.013,0.012,0x767d85);
    m.tube([-0.541,0.253,-hl+0.043],[-0.541,0.253,-hl-0.023],0.056,chrome,0.051,10);
    m.tube([-0.541,0.253,-hl-0.022],[-0.541,0.253,-hl-0.025],0.041,black);
  }
  m.box(0,0.804,-hl-0.02,0.633,0.022,0.022,chrome);
  m.oval(0,0.819,-hl-0.046,0.064,0.038,0.014,chrome);
  m.hull([[0.209,0.7,-hl,-hl+0.258,0.101],[0.314,0.804,-hl-0.012,-hl+0.271,0.139]],trim);
  m.hull([[0.206,0.781,hl-0.32,hl+0.023,0.128],[0.265,0.812,hl-0.316,hl+0.034,0.147]],black);
  // 雨刷貼著擋風玻璃最下面那段躺著：玻璃下緣 z 0.988、y 0.969 加橫向拱起 0.052，往後每公尺升約 0.4；刷片中心離下緣約 2 公分、離玻璃一個半徑（2026-12-18 使用者：放在引擎蓋上太前面，最早貼玻璃但往中間翹太高）
  wipers(m, (x) => [0.969+0.052*(1-(x/0.881)**2)+0.018, 0.974], 1);
}

// 雨刷（轎車、計程車、貨車共用）：同向式兩支，關閉時平放；at(x) 回傳該車擋風玻璃下緣在 x 處的雨刷高度與前後位置
// lean：車種代號（1 轎車、-1 貨車）。左駕車的轉軸在駕駛側（+X）那一端，雨天由 WIPER_GLSL 繞轉軸擺動
// 長度由轉軸到刷片末端：副駕側較短、駕駛側較長（真車刷片約 16 吋與 26 吋，另有刷臂），平放時兩支不重疊
export const WIPER_PIVOTS = [-0.02, 0.73], WIPER_LENGTHS = [0.64, 0.74], WIPER_SWING = 0.76;   // WIPER_SWING：擺動角度的一半
function wipers(m, at, lean) {
  const parts = m.hi ? 3 : 2;   // 刷片順著玻璃弧度微彎，分段才不會切進玻璃
  WIPER_PIVOTS.forEach((pivot, k) => {
    const start = m.slots.length;
    m.line(Array.from({ length: parts + 1 }, (_, i) => { const x = pivot - WIPER_LENGTHS[k] * (1 - i / parts); return [x, ...at(x)]; }), 0.012, black, 4);
    (m.wipers ??= []).push({ start, end: m.slots.length, code: (k + 1) * lean });
  });
}
// 雨刷擺動的頂點著色器。wiperGlass(x, t)：刷片中心在橫向 x、沿玻璃往上 t 公尺處的位置，數值照上面兩種擋風玻璃的曲面
// swing 是離平躺位置的角度：刷片平躺時指向乘客側（-X），立起時沿玻璃朝上，整支含厚度一起轉
export const WIPER_GLSL = `
vec3 wiperGlass(float x, float t, bool truck) {
  float a = abs(x);
  if (truck) {
    float u = min(a / 0.615, 1.0), v = max(a - 0.615, 0.0) / 0.271;
    return vec3(x, 1.205 + 0.004 * u + 0.018 * v + 0.9026 * t, 2.4915 - 0.03 * u - 0.074 * v - 0.4305 * t);
  }
  float k = x / (0.881 - 0.158 * t);
  return vec3(x, 0.987 + 0.052 * (1.0 - k * k) + t * (0.376 + 0.132 * t), 0.974 - t * (0.93 - 0.069 * t));
}
vec3 wiperPose(vec3 p, float code, float swing) {
  bool truck = code < 0.0;
  float pivot = abs(code) < 1.5 ? ${WIPER_PIVOTS[0]} : ${WIPER_PIVOTS[1]}, r = pivot - p.x, c = cos(swing), s = sin(swing);
  vec3 up = truck ? vec3(0.0, 0.9026, -0.4305) : vec3(0.0, 0.43, -0.903), n = vec3(0.0, -up.z, up.y);
  vec3 e = p - wiperGlass(p.x, 0.0, truck);
  float eu = dot(e, up);
  return wiperGlass(pivot - r * c, r * s, truck) + vec3(eu * s, 0.0, 0.0) + up * eu * c + n * (dot(e, n) + 0.006 * s);
}`;

function truckBody(m, glass) {
  m.hull([[0.778,0.949,0.99,2.544,0.16],[0.816,0.949,0.99,2.544,0.16],
    [1.111,0.953,0.99,2.507,0.151],[1.193,0.931,1,2.454,0.126]],paint,[0.95,0.95,1,1.1],true);
  m.box(0,1.153,2.356,1.769,0.086,0.211,trim);
  for (const x of [-0.893,0.893]) m.box(x,1.17,1.741,0.093,0.059,1.233,trim);
  m.hull([[1.876,0.902,1,2.13,0.111],[1.99,0.921,0.992,2.107,0.149],[2.046,0.807,1.067,2.013,0.168]],paint,[0.67,1,1]);
  m.box(0,1.514,1.044,1.81,0.736,0.092,paint);
  m.box(0,1.584,0.989,1.32,0.422,0.021,0x354653);
  const wind = [[-0.886,1.16,2.402],[-0.615,1.142,2.476],[0,1.138,2.506],[0.615,1.142,2.476],[0.886,1.16,2.402]];
  glass.grid([wind,wind.map(([x,y,z])=>[x*0.958,1.899,z-0.363])],0x364e64,false,[1.43,0.58]);
  m.hull([[0.365,0.921,2.206,2.545,0.12],[0.414,0.973,2.22,2.591,0.134],[0.638,0.964,2.202,2.583,0.132]],0x323a42);
  m.box(0,0.473,2.591,1.188,0.124,0.014,black);
  m.box(0,0.887,2.539,1.151,0.32,0.037,black);
  for (let k=0;k<4;k++) m.box(0,0.773+0.073*k,2.564,1.099,0.023,0.025,k===3 ? chrome : 0x59616a);
  m.oval(0,0.929,2.584,0.105,0.059,0.016,chrome);
  m.box(0,0.527,-0.114,1.48,0.284,4.53,black);
  m.box(0,0.719,-0.813,1.991,0.111,3.559,0x384555);
  m.box(0,0.775,-0.813,1.922,0.022,3.503,0x566372);
  if (m.hi) for(let i=-7;i<=7;i++) m.box(i*0.119,0.79,-0.813,0.027,0.016,3.205,0x647282);
  m.box(0,0.994,-2.559,1.973,0.456,0.054,paint);
  m.box(0,0.543,-2.489,1.963,0.241,0.194,black);
  m.box(0,0.337,-2.471,1.92,0.076,0.087,chrome);
  m.box(0,1.116,0.902,1.96,0.703,0.061,paint);
  for (const s of sides) {
    const a = s*0.93;
    glass.panel([[a,1.164,1.135],[a,1.164,2.42],[s*0.866,1.918,2.052],[s*0.866,1.918,1.135]],0x2b404c);
    m.tube([s*0.883,1.163,2.411],[s*0.862,1.92,2.051],0.072,paint);
    m.box(s*0.863,1.521,1.126,0.145,0.729,0.202,paint);
    m.box(s*0.955,1.054,1.289,0.032,0.046,0.181,trim);
    outsideMirror(m,s,'truck');
    m.box(s*0.761,0.859,2.465,0.304,0.406,0.114,paint);
    m.box(s*0.714,0.856,2.517,0.329,0.382,0.061,trim);
    m.box(s*0.701,0.919,2.551,0.253,0.186,0.036,0xdbe7ef);
    if (m.hi) {
      m.tube([s*0.699,0.921,2.564],[s*0.699,0.921,2.581],0.071,0x899fae,0.064,12);
      m.tube([s*0.699,0.921,2.578],[s*0.699,0.921,2.584],0.046,0xf8ffff,0.041,10);
    }
    m.box(s*0.698,0.755,2.549,0.24,0.084,0.038,0x394452);
    m.box(s*0.712,0.47,2.58,0.171,0.066,0.029,0xdee6d5);
    m.box(s*0.976,0.994,-0.807,0.048,0.45,3.541,paint);
    for (const y of [0.807,1.009,1.21]) {
      m.box(s*1.002,y,-0.808,0.041,0.043,3.556,paint);
      m.box(0,y,-2.584,1.99,0.038,0.026,paint);
    }
    m.box(s*0.841,0.352,-1.923,0.306,0.51,0.038,black);
    for(const z of [-2.486,-1.431,-0.229,0.829]) {
      m.box(s*1.015,1.008,z,0.04,0.438,0.065,0x174778);
      m.box(s*1.029,0.794,z,0.044,0.073,0.145,chrome);
      m.box(s*1.03,1.142,z,0.04,0.119,0.041,chrome);
    }
    m.box(s*0.712,0.933,-2.597,0.396,0.041,0.015,0x5a5e60);
    m.box(s*0.841,0.933,-2.607,0.145,0.041,0.014,0xc0261b);
    for (const axle of [-1.53,1.63]) truckArch(m,s,axle);
  }
  // 雨刷：跟小車共用同向式，平放在擋風玻璃上、窗框上緣之上（下緣往上約 6.7 公分、玻璃每升 1 公尺往後 0.48；2026-12-18 使用者：原本對向式、中間往上翹；台灣常見的平頭小貨車多是同向式）
  wipers(m, (x) => { const r = Math.max(1, wind.findIndex(([px])=>px>=x)), [ax,ay,az] = wind[r-1], [bx,by,bz] = wind[r], u = (x-ax)/(bx-ax); return [ay+(by-ay)*u+0.067, az+(bz-az)*u-0.0145]; }, -1);
  cabin(m,true);
}

// 速克達燈具的最後兩欄是沿燈條寬度的高低差與深度差。
// 反射碗、外罩、亮燈實例和預覽沿用同一個局部座標系。
export const scooterLamps = {
  front: sides.map(s=>[0.081,0.018,0.004,-s*0.137,0.778,0.884,-s*0.032,s*0.023]),
  back: sides.map(s=>[0.078,0.024,0.004,-s*0.153,0.723,-0.858,-s*0.024,-s*0.038]),
  brake: [[0.177,0.042,0.004,0,0.726,-0.887,0,0]]
};

function scooterLens(m,[w,h,,x,y,z,rise,sweep],brake) {
  const dir = Math.sign(z);
  const shape = [[-0.5,-0.26],[-0.4,-0.5],[0.4,-0.5],[0.5,0.26],[0.4,0.5],[-0.4,0.5]];
  const side = Math.sign(x) || 1;
  const ring = (scale,depth)=>shape.map(([u,v])=>[
    x+w*u*side*scale,y+(rise*u*side+2.1*h*v)*scale,z+sweep*u*side*scale+dir*depth
  ]);
  const lens = ring(1.17,-0.004);
  const color = brake ? 0xb61727 : 0x743003;
  if (m.hi) {
    const rim = ring(1.31,-0.009);
    m.grid([ring(1.25,-0.096),rim,lens],black,true,[0.45,1,1.6]);
    const insert = ring(0.96,-0.002);
    m.grid([lens,insert],brake ? 0x780e1d : 0xbfc6c9,true);
    m.panel(insert,color);
  } else {
    const strip = row=>[row[1],row[2],row[4],row[5]];
    const cover = strip(lens);
    m.grid([strip(ring(1.17,-0.085)),cover],trim,true);
    m.panel(cover,color);
  }
}

// 鏡桿插入把手與鏡殼。鏡框內緣同時是鏡片外緣，整組併入機車車身。
function scooterHeadlight(m,s) {
  // 一體式雙鷹眼。外沿往後包到前盾內，反射面及日行燈固定在同一斜面上。
  const point = (u,v,d)=>[s*u,v,0.918-0.34*(u-0.03)-0.31*(v-0.85)+d];
  const outline = [[0.026,0.859],[0.074,0.821],[0.181,0.867],[0.222,0.962],[0.164,0.946],[0.051,0.897]];
  const ring = (k,d)=>outline.map(([x,y])=>point(0.123+(x-0.123)*k,0.889+(y-0.889)*k,d));
  const glass = ring(0.86,0.004);
  if (m.hi) {
    m.grid([ring(1,-0.091),ring(1,0),glass],black,true);
    const reflector = ring(0.72,0.006);
    m.grid([glass,reflector],0x74899c,true);
    m.panel(reflector,0xdceaf0);
    m.tube(point(0.123,0.889,0.006),point(0.123,0.889,0.015),0.025,0x384654,0.022,6);
    m.tube(point(0.123,0.889,0.014),point(0.123,0.889,0.018),0.017,0xf2feff,0.015,5);
    // 導光條下緣直接接反射面，沿燈眉收尖。
    m.grid([[glass[5],glass[4],glass[3]],[reflector[5],reflector[4],reflector[3]].map(
      ([x,y,z])=>[x,y,z+0.003])],0xf3ffff);
  } else {
    const edge = row=>[row[0],row[2],row[3],row[5]];
    m.grid([edge(ring(1,-0.089)),edge(glass)],black,true);
    m.panel(edge(glass),0xdceaf0);
  }
}

function scooterShield(m) {
  m.fairing([[0.223,0.115,0.276,0.526,0.084],[0.584,0.168,0.381,0.651,0.117],
    [0.806,0.232,0.409,0.879,0.118],[0.963,0.248,0.369,0.809,0.099],[1.087,0.139,0.361,0.601,0.061]],paint,[0.46,0.86,1,0.92,0.69]);
}

function scooterBody(m) {
  m.hull([[0.179,0.171,-0.499,0.451,0.105],[0.259,0.234,-0.545,0.528,0.143],[0.318,0.219,-0.476,0.431,0.097]],black);
  m.fairing([[0.311,0.128,-0.584,-0.013,0.102],[0.469,0.186,-0.796,0.039,0.131],
    [0.699,0.254,-0.856,0.016,0.153],[0.791,0.208,-0.774,-0.039,0.118]],paint,[0.46,0.56,1.14,0.74]);
  m.hull([[0.708,0.221,-0.779,0.058,0.176],[0.786,0.241,-0.766,0.035,0.187],
    [0.823,0.187,-0.701,-0.03,0.143]],0x252831);
  // 後座上墊嵌入坐墊，只建露在上面的半側。
  m.grid([-0.52,0.16,0.73,1.19].map(a=>circle(16,
    t=>[0.206*Math.cos(a)*Math.sin(t),0.819+0.05*Math.sin(a),-0.539+0.22*Math.cos(a)*Math.cos(t)])),0x313540,true);
  const cap = m.point([0,0.869,-0.539],0x313540);
  for (let i=0;i<16;i++) m.indices.push(cap-16+i,cap-16+(i+1)%16,cap);
  scooterShield(m);
  m.hull([[0.931,0.115,0.509,0.825,0.081],[1.108,0.134,0.37,0.641,0.076],[1.193,0.087,0.341,0.514,0.059]],black);
  m.tube([-0.328,1.171,0.457],[0.328,1.171,0.457],0.022,black);
  m.oval(0,1.18,0.493,0.188,0.079,0.136,paint);
  m.box(0,0.544,-0.831,0.202,0.296,0.039,black);
  m.hull([[0.668,0.144,-0.849,-0.717,0.047],[0.745,0.211,-0.878,-0.708,0.073],[0.785,0.167,-0.838,-0.716,0.059]],0x451220,undefined,false,1);
  const mudguard=(z,front)=>{
    const limit=front?2.47:1.7, steps=front?14:8;
    const section=(x,r)=>Array.from({length:steps+1},(_,i)=>{
      const t=(front?0.31:1.17)+i*limit/steps;
      const radius=r-0.025*x*x;
      return [x*0.109,0.248+radius*Math.sin(t),z+radius*Math.cos(t)];
    });
    const skin=[-1,-0.55,0,0.55,1].map(s=>section(s,0.29));
    const inner=[-1,0,1].map(s=>section(s,0.283));
    m.grid(skin,front?paint:trim);
    m.grid(inner,black);
    for(const i of [0,-1]) {
      m.grid([skin.at(i),inner.at(i)],front?paint:trim);
      m.panel([...skin.map(r=>r.at(i)),...inner.slice().reverse().map(r=>r.at(i))],trim);
    }
  };
  mudguard(0.676,true);
  mudguard(-0.674,false);
  for(const s of sides) m.tube([s*0.095,0.399,0.634],[s*0.078,0.501,0.616],0.017,trim);
  for(const s of sides) {
    m.tube([s*0.094,0.248,0.676],[s*0.094,0.776,0.547],0.026,chrome);
    m.tube([s*0.097,0.248,0.676],[s*0.097,0.457,0.625],0.036,trim);
    m.tube([s*0.109,0.256,-0.674],[s*0.122,0.54,-0.541],0.038,trim);
    m.line([[s*0.228,1.17,0.463],[s*0.249,1.196,0.528],[s*0.345,1.175,0.506]],0.009,chrome);

    // 側飾條往內折入車殼，斜看不露出懸空的邊。
    const vent = [[s*0.248,0.698,-0.626],[s*0.249,0.675,-0.227],[s*0.226,0.555,-0.437]];
    m.grid([vent.map(([x,y,z])=>[x-s*0.034,y,z]),vent],trim,true);
    m.panel(vent,trim);
  }
  const grab = [[0.212,0.79,-0.491],[0.223,0.859,-0.749],[0.126,0.866,-0.846]];
  m.line(curve([...grab,[0,0.866,-0.85],...grab.slice().reverse().map(([x,y,z])=>[-x,y,z])],m.hi ? 3 : 1),0.017,chrome);
  m.oval(0.113,0.289,-0.491,0.084,0.109,0.342,trim,8);
  m.tube([-0.151,0.211,-0.255],[-0.179,0.384,-0.884],0.062,black,0.093,10);
  m.tube([-0.207,0.249,-0.369],[-0.226,0.374,-0.811],0.041,chrome,0.06,8);
  person(m,true,false);
}

// 45 公尺外仍沿用近景的車殼截面、輪軸、鏡座、騎姿和燈位。
// 合併輪圈與側壁、前叉與擋泥板等細節，避免把近景的每件飾板再畫一次。
function distantScooter(m) {
  for (const z of [-0.674,0.676]) {
    const start = m.slots.length, radius = wheelRadius.scooter;
    const ring = (x,r,n)=>circle(n,a=>[x,radius+r*Math.cos(a),z+r*Math.sin(a)]);
    m.solid(sides.map(s=>ring(s*0.067,radius,12)),0x1b1c20);
    for (const s of sides) m.panel(ring(s*0.069,0.161,8),0x737e87);
    m.markWheel(start, radius, z);
  }
  m.box(0,0.249,0,0.438,0.139,0.966,black);
  m.hull([[0.311,0.128,-0.584,-0.013,0.102],[0.699,0.254,-0.856,0.016,0.153],
    [0.791,0.208,-0.774,-0.039,0.118]],paint,[0.46,1.14,0.74]);
  m.hull([[0.749,0.241,-0.779,0.058,0.176],[0.851,0.187,-0.746,-0.03,0.143]],trim);
  scooterShield(m);
  m.box(0,1.117,0.486,0.322,0.207,0.247,paint);
  m.grid(sides.map(s=>Array.from({length:7},(_,i)=>{
    const angle=0.28+i*2.39/6;
    return [s*0.105,0.234+0.286*Math.sin(angle),0.676+0.286*Math.cos(angle)];
  })),paint);
  m.tube([-0.328,1.171,0.457],[0.328,1.171,0.457],0.025,black,0.025,3);
  m.box(0,0.715,-0.833,0.399,0.125,0.074,0x911322);
  m.tube([-0.151,0.211,-0.255],[-0.179,0.384,-0.884],0.062,trim,0.093,4);
  m.hull([[0.824,0.15,-0.198,0.059,0.076],[1.267,0.21,-0.158,0.119,0.106],
    [1.334,0.096,-0.102,0.053,0.064]],jacket,[0.48,1,0.72]);
  riderRaincoat(m,(a,b,c)=>[a,0.824+b,-0.117+c]);
  m.wetSlot = -1;
  m.tube([0,1.298,-0.021],[0,1.409,0.012],0.063,skin,0.063,4);
  m.wetSlot = 0;
  scooterHelmet(m,[0,1.526,0.005]);
  for (const s of sides) {
    m.tube([s*0.094,0.248,0.676],[s*0.094,0.776,0.547],0.036,trim,0.026,3);
    m.line([[s*0.181,1.252,-0.03],[s*0.245,1.05,0.193],[s*0.284,1.175,0.469]],[0.079,0.064,0.046],jacket);
    m.wetSlot = -1;
    m.line([[s*0.1,0.87,-0.117],[s*0.167,0.79,0.313],[s*0.155,0.391,0.176]],[0.098,0.082,0.053],RIDER_PANTS);
    m.wetSlot = 0;
    m.box(s*0.155,0.37,0.247,0.135,0.129,0.291,trim);
  }
}

export function vehicleModel(kind, len, lights, detail) {
  const m = new Surface(detail);
  m.lenses = {};
  const glass = detail && kind !== 'taxi' ? new Surface(true) : { panel() {}, grid() {} };
  const bike = kind === 'scooter', truck = kind === 'truck', taxi = kind === 'taxi';
  const hl = len / 2;
  if (bike && !detail) distantScooter(m);
  else {
    wheels(m,bike,truck,wheelRadius[kind]);
    if (bike) scooterBody(m);
    else if (truck) truckBody(m,glass);
    else sedan(m,glass,hl,taxi);
  }
  if (bike) {
    for (const s of sides) {
      outsideMirror(m,s,'scooter');
      scooterHeadlight(m,s);
    }
    for (const spec of lights.flash) scooterLens(m,spec,false);
    for (const spec of lights.brake) scooterLens(m,spec,true);
  } else for (const [list,ink] of [[lights.flash,0x682703],[lights.brake,0xb11520],[lights.reverse,0x4b5156]]) {
    for (const [w,h,d,x,y,z] of list) {
      const side = d > w;
      m.box(x-(side ? Math.sign(x)*0.014 : 0),y,z-(side ? 0 : Math.sign(z)*0.023),side ? 0.034 : w+0.006,h+0.006,side ? d : 0.051,ink);
    }
  }
  const faces = [];
  for (const sign of bike ? [-1] : sides) {
    // 牌架只露出車身約 1 公分（2026-12-24 使用者：車牌太厚），其餘埋在車身裡，才不會懸空。車身表面深度各車種前後不同
    const z = bike ? -0.853 : truck ? (sign > 0 ? 2.601 : -2.593) : sign*(hl+(sign > 0 ? 0.023 : 0.007));
    const y = bike ? 0.565 : truck ? 0.542 : sign > 0 ? 0.455 : 0.635;
    const w = bike ? 0.218 : 0.389, h = bike ? 0.115 : 0.154;
    m.box(0,y,z-sign*0.029,w+0.025,h+0.022,0.063,black);
    if (bike && !detail) {
      // 遠景保留車牌架與白色正面，薄邊收進牌架。
      m.panel([[-w/2,y-h/2,z-0.006],[w/2,y-h/2,z-0.006],[w/2,y+h/2,z-0.006],[-w/2,y+h/2,z-0.006]],0xf0efe9);
    } else m.box(0,y,z,w,h,0.012,0xf0efe9);
    if (detail) {
      // 前後牌使用同一組字碼，從車外看都是由左至右。
      (m.plates ??= []).push(m.slots.length);
      const dx = sign * w * 0.94 / 8, low = y - h * 0.44, high = y + h * 0.44, face = z + sign * 0.009;
      for (let k = 0; k < 8; k++) {
        const a = (k - 4) * dx, b = a + dx;
        m.panel([[a,low,face],[b,low,face],[b,high,face],[a,high,face]],taxi ? 0xb42a28 : black);
      }
      if (taxi) lettering(faces,'TAXI',0.302,0.097,1.611,-0.352+sign*0.113,black,sign);
    }
  }
  for (const [a,b,low,high,z,ink] of faces) m.panel([[a,low,z],[b,low,z],[b,high,z],[a,high,z]],ink);
  // 轎車沒有騎士，第二、三個染色槽可用於左右外鏡方向燈。單車預覽可獨立切換同一片燈罩。
  const baseCount=m.indices.length;
  const lenses={};
  for(const [dir,lens] of Object.entries(m.lenses)){
    const offset=m.slots.length;
    m.xyz.push(...lens.xyz);
    m.colors.push(...lens.colors);
    for(const i of lens.indices) m.indices.push(offset+i);
    for(let i=0;i<lens.slots.length;i++) m.slots.push(dir==='L'?2:3);
    if(detail) lenses[dir]=lens.finish();
  }
  return { body:m.finish(), baseCount, lenses, glass:bike || !detail || taxi ? null : glass.finish() };
}

// 單車預覽共用批次版頂點，只複製配色緩衝。
export function coloredBody(source, colors) {
  const g = new THREE.BufferGeometry();
  g.setIndex(source.index);
  for (const k of ['position','normal','aTint']) g.setAttribute(k,source.attributes[k]);
  if (source.attributes.aGlyph) g.setAttribute('aGlyph', source.attributes.aGlyph);
  const col = source.attributes.color.clone(), tint = source.attributes.aTint.array;
  const palette = colors.map(x=>new THREE.Color(x));
  for (let i=0;i<tint.length;i++) if (tint[i] > 0) {
    const c = palette[tint[i]-1];
    col.setXYZ(i,col.getX(i)*c.r,col.getY(i)*c.g,col.getZ(i)*c.b);
  }
  g.setAttribute('color',col);
  return g;
}
function truckArch(m,s,z) {
  const front=z>0;
  const arc=(r,w)=>Array.from({length:21},(_,i)=>{
    const t=Math.PI*i/20;
    return [s*w,0.34+r*Math.sin(t),z-r*Math.cos(t)];
  });
  const lip=arc(0.382,1.017),outer=arc(0.411,1.006);
  m.grid([arc(0.382,0.738),lip],0x15191e);
  m.grid([lip,arc(0.392,1.021),outer],front?paint:trim,false,[0.46,0.98,0.82]);
  if(!front) {
    m.grid([outer,arc(0.411,0.79)],trim);
    return;
  }
  const shoulder=arc(0.43,0.949);
  m.grid([outer,shoulder],paint,false,[0.86,1]);
  const lower=[[s*0.949,0.34,1.109],...shoulder,[s*0.949,0.34,2.248]];
  const sill=lower.map(([x,y,z])=>[x,0.811,z]);
  m.grid([lower,sill],paint,false,[0.85,1]);
  m.grid([sill,sill.map(([x,y,z])=>[s*0.915,y,z])],paint);
  m.grid([lower,lower.map(([x,y,z])=>[s*0.74,y,z])],trim);
  m.box(s*0.866,0.567,1.089,0.164,0.474,0.062,paint);
  m.box(s*0.875,0.636,2.299,0.144,0.344,0.158,paint);
  m.box(s*0.882,0.298,1.196,0.19,0.245,0.031,black);
  m.line([[s*0.956,1.122,1.161],[s*0.954,0.816,1.161],[s*0.954,0.813,2.214]],0.005,0x152533);
}

function outsideMirror(m,s,kind) {
  const truck=kind==='truck', bike=kind==='scooter';
  const [x,y,z,w,h,d,tilt]=truck?[1.127,1.536,2.289,0.098,0.158,0.095,0.3]:
    bike?[0.353,1.397,0.466,0.091,0.056,0.06,0.23]:[1.046,1.068,0.784,0.127,0.074,0.134,0.32];
  if(truck){
    m.hull([[1.11,0.035,2.107,2.29,0.026,s*0.945],[1.225,0.028,2.134,2.268,0.022,s*0.945]],trim);
    m.line([[s*0.934,1.165,2.198],[s*1.057,1.177,2.221],[s*1.109,1.207,2.255],[s*1.124,1.248,2.27],[s*1.124,1.416,2.286]],0.017,black,7);
    m.tube([s*1.124,1.341,2.28],[s*1.124,1.401,2.286],0.024,trim,0.034);
  } else if(bike){
    const stem=[[s*0.205,1.17,0.46],[s*0.243,1.305,0.468],[s*0.309,1.378,m.hi?0.477:0.464]];
    m.line(m.hi?curve(stem,3):stem,0.01,black,m.hi?4:3,true);
    if(m.hi) m.tube([s*0.205,1.17,0.46],[s*0.219,1.223,0.463],0.02,trim,0.014);
  } else {
    m.hull([[0.944,0.045,0.659,0.875,0.026,s*0.882],[1.018,0.043,0.691,0.851,0.036,s*0.893],[1.059,0.011,0.741,0.793,0.01,s*0.873]],black);
    m.line([[s*0.87,0.976,0.767],[s*0.949,0.991,0.785],[s*1.025,1.043,0.795]],[0.039,0.037,0.047],black,8);
  }
  const profile=truck?[[0.7,1],[0.91,0.94],[1,0.81],[1,-0.8],[0.91,-0.94],[0.72,-1],[-0.72,-1],[-0.91,-0.94],[-1,-0.81],[-1,0.8],[-0.91,0.94],[-0.7,1]]:
    [[-1,-0.14],[-0.97,0.24],[-0.79,0.57],[-0.4,0.82],[0.19,0.97],[0.66,0.91],[0.91,0.71],[1,0.29],[0.96,-0.31],[0.8,-0.66],[0.51,-0.83],[-0.21,-0.89],[-0.72,-0.79],[-0.94,-0.57]];
  const pt=(u,v,k,t)=>[s*(x+w*k*u),y+h*k*(v+(bike?0.29*u:0)),z+d*t+tilt*w*k*u];
  const ring=(k,t)=>profile.map(([u,v])=>pt(u,v,k,t));
  // 機車遠景沿用同一組輪廓極值，鏡面直接封住鏡殼開口。
  if(bike&&!m.hi){
    const rim=[0,2,4,6,7,9,11,13].map(i=>profile[i]);
    const edge=(scale,t)=>rim.map(([u,v])=>pt(u,v,scale,t));
    m.solid([edge(0.92,0.46),edge(1,-0.32)],black,undefined,true);
    m.panel(edge(1,-0.32),0x7d919e);
    return;
  }
  const border=ring(1,-0.29),inner=ring(0.89,-0.36),glass=ring(0.865,-0.29);
  const mid=ring(0.955,0.13), cap=ring(0.63,0.51);
  m.grid(bike?[border,inner,glass]:[border,ring(0.974,-0.4),inner,glass],0x171b20,true,[0.5,1.35,0.9,0.44]);
  const nose=ring(0.28,0.625);
  if(bike){
    m.grid([border,mid,cap,nose],trim,true,[0.44,0.88,1,1.25]);
    m.panel(nose,trim);
  } else if(truck) {
    m.grid([border,mid],black,true);
    m.grid([mid,cap,nose],trim,true,[0.88,1,1.25]);
    m.panel(nose,trim);
  } else {
    // 每一圈的外側留出燈槽，燈罩跟上下殼共用邊界，沿鏡殼轉到車側。
    const back=r=>r.slice(8).concat(r.slice(0,8));
    const blend=(a,b,t)=>a.map((v,j)=>v+(b[j]-v)*t);
    const between=(a,b,t)=>a.map((p,j)=>blend(p,b[j],t));
    const rows=[border,between(border,mid,0.52),mid,between(mid,cap,0.48),cap,nose];
    m.grid(rows.slice(0,3).map(back),black);
    m.grid(rows.slice(2).map(back),paint);
    const cut=(i,t)=>blend(rows[i][7],rows[i][8],t);
    const top=[0.54,0.46,0.36,0.32,0.30,0.23].map((t,i)=>cut(i,t));
    const bottom=[0.60,0.73,0.79,0.80,0.81,0.78].map((t,i)=>cut(i,t));
    for(const [k,edge] of [[7,top],[8,bottom]]) {
      const rail=rows.map(r=>r[k]);
      m.grid([rail.slice(0,3),edge.slice(0,3)],black);
      m.grid([rail.slice(2),edge.slice(2)],paint);
    }
    const end=blend(nose[0],nose[1],0.32);
    m.panel([end,...nose.slice(1,8),top.at(-1)],paint);
    m.panel([end,bottom.at(-1),...nose.slice(8),nose[0]],paint);
    const upper=top.map((a,i)=>blend(a,bottom[i],0.13));
    const lower=top.map((a,i)=>blend(a,bottom[i],0.87));
    m.grid([top,upper],0x46515a);
    m.grid([lower,bottom],0x36404b);
    m.panel([top.at(-1),upper.at(-1),end],0x46515a);
    m.panel([lower.at(-1),bottom.at(-1),end],0x36404b);
    // 透明燈罩下方的銀色反射面。
    const lens=new Surface(true);
    lens.grid([upper,upper.map((p,i)=>blend(p,lower[i],0.37)),lower],0xdde6eb,false,[0.63,1.12,0.47]);
    lens.panel([upper.at(-1),lower.at(-1),end],0xdce3e8);
    m.lenses[s>0?'L':'R']=lens;
  }
  const first=m.slots.length;
  m.panel(glass,0xb9d4e4);
  for (let i=0;i<glass.length;i++) {
    const tone=profile[i][1]<0?0.24:1.17;
    for(let k=0;k<3;k++) m.colors[(first+i)*3+k]*=tone;
  }
}