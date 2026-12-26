// 車流過路口的中心軌跡，座標沿用 roadnet 的道路平面。
import { LANE_W, STOP_LINE, clamp } from './config.js';
import { isSolid, junctionPath } from './roadnet.js';

// 純追蹤法依前視點算曲率。轉角隨行駛距離累積，停車時不旋轉。
export function pathTurn(car, dx, dz, distance, entered = 1) {
  const radius = car.kind === 'scooter' ? 1.6 : 3.5;
  const curvature = 2 * (dx * car.fz - dz * car.fx) / Math.max(0.01, dx * dx + dz * dz);
  // 入彎前半公尺漸進打方向，以步長中點估算這一步的轉角。
  const gain = Math.min(1, (entered + distance * 0.5) / 0.5);
  return distance * gain * clamp(curvature, -1 / radius, 1 / radius);
}

export function cubicPath(a, b, c, d) {
  const path = [], steps = Math.max(16, Math.ceil(Math.hypot(d[0] - a[0], d[1] - a[1]) * 2));
  for (let k = 1; k <= steps; k++) {
    const t = k / steps, m = 1 - t;
    const axis = (i) => m ** 3 * a[i] + 3 * m * m * t * b[i] + 3 * m * t * t * c[i] + t ** 3 * d[i];
    path.push([axis(0), axis(1)]);
  }
  return path;
}

// 少數駕駛不守路權（汽車約兩成、機車約三成，比例為估計值）：左轉搶在對向直行車前面、進圓環只等近距離的環內車。
// 由編號決定，同一台車的個性固定，主執行緒與 Worker 結果相同。
export const isRude = (c) => (Math.imul(c.id, 2654435761) >>> 0) % 100 < (c.kind === 'scooter' ? 30 : 20);
// 路口裡兩台車的路線會不會交會、誰先走。沿各自的路徑每公尺取一點（車尾到前方 12 m），找出第一個車身會碰到的位置，
// 離交會處近的先走，另一台停在交會處之前。兩台車算出的答案一定相反，不會互等，也不會擠到貼在一起才停
const AHEAD = 12;
function future(c) {
  const f = c._fut ??= { x: NaN, z: NaN, path: null, tail: 0, n: 0, pts: new Float32Array(40) };
  if (f.x === c.x && f.z === c.z && f.path === c.path) return f;
  f.x = c.x; f.z = c.z; f.path = c.path;
  const p = f.pts, tail = f.tail = Math.max(0, Math.round(c.len / 2 - 0.9));   // 取樣點帶半個車寬，前後端各少取一點
  let n = 0;
  for (let k = tail; k >= 0; k--) { p[n++] = c.x - c.fx * k; p[n++] = c.z - c.fz * k; }
  let x = c.x, z = c.z, ux = c.fx, uz = c.fz, need = 1, i = c.pi;
  for (let k = 0; k < AHEAD;) {
    const q = c.path && i < c.path.length ? c.path[i] : null;
    const dx = q ? q[0] - x : ux, dz = q ? q[1] - z : uz, d = Math.hypot(dx, dz);
    if (q && d < need) { if (d > 1e-6) { ux = dx / d; uz = dz / d; } need -= d; x = q[0]; z = q[1]; i++; continue; }
    ux = dx / d; uz = dz / d; x += ux * need; z += uz * need; need = 1; k++;
    p[n++] = x; p[n++] = z;
  }
  f.n = n / 2;
  return f;
}
// 這台車接下來會走的距離。等在路口中間的左轉車只算到等待點
function reachOf(c) {
  if (c.phase !== 1 && c.phase !== 2) return 0;
  if (c.lwHold) return Math.max(0, Math.min(AHEAD, c.leftGap ? c.leftGap - c.turnDistance : 0));
  // 剛起步時距離不隨車速變。否則先走的車一動，取樣多一格就改判對方先走，兩台輪流起步又停下
  return Math.min(AHEAD, c.len / 2 + 3 + (c.v > 0.5 ? c.v * 1.2 : 0));
}
// a 的車頭往前走多遠會碰到 b 的車身或路線；body 只看 b 現在的車身
function firstHit(a, na, b, nb, w2) {
  const p = a.pts, q = b.pts;
  for (let i = a.tail; i < na; i++) {
    const x = p[2 * i], z = p[2 * i + 1];
    for (let j = 0; j < nb; j++) { const dx = q[2 * j] - x, dz = q[2 * j + 1] - z; if (dx * dx + dz * dz < w2) return i - a.tail; }
  }
  return -1;
}
const crossRank = (c) => c.cut ? 0 : c.node.rb ? (c.turnDistance < 28 ? 2 : 0) : c.turn === 'L' || c.phase === 2 ? 1.5 : 0;
// c 的車頭還能前進幾公尺（不必讓時回傳 Infinity）
export function crossingRoom(c, o) {
  const dx = o.x - c.x, dz = o.z - c.z, moving = (o.phase === 1 || o.phase === 2) && o.node === c.node;
  const rc = reachOf(c), ro = moving ? reachOf(o) : 0, far = rc + ro + (c.len + o.len) / 2 + 2;
  if (dx * dx + dz * dz > far * far) return Infinity;
  const a = future(c), b = future(o), w = (c.w + o.w) / 2 + (moving ? 0.45 : 0.15), w2 = w * w;
  const nose = Math.max(0, Math.floor(o.len / 2 - 0.5));
  const na = a.tail + 1 + Math.ceil(rc), nb = b.tail + 1 + Math.max(Math.ceil(ro), nose);
  const hit = firstHit(a, na, b, nb, w2);
  if (hit < 0) return Infinity;
  const mine = hit - c.len / 2;
  if (moving && c.fx * o.fx + c.fz * o.fz > 0.94) {   // 幾乎並行：落後的讓
    const behind = dx * (c.fx + o.fx) + dz * (c.fz + o.fz);
    if (Math.abs(behind) < 0.4 ? c.id < o.id : behind < 0) return Infinity;
  } else if (moving) {
    const back = firstHit(b, nb, a, na, w2);
    if (back >= 0) {
      const his = back - o.len / 2, sa = mine <= 0 ? mine - 9 : mine + crossRank(c), sb = his <= 0 ? his - 9 : his + crossRank(o);
      if (Math.abs(sa - sb) < 0.6 ? c.id < o.id : sa < sb) return Infinity;
    }
  }
  return Math.max(0, mine - 0.6);
}
// 路段上的車遇到橫在前方的車：對方車頭也被自己擋住時，編號小的先走
export function goesFirst(c, o) {
  const x = c.x - o.x, z = c.z - o.z, ahead = x * o.fx + z * o.fz;
  if (ahead <= 0 || c.id > o.id) return false;
  const cos = Math.abs(c.fx * o.fx + c.fz * o.fz), sin = Math.abs(c.fx * o.fz - c.fz * o.fx);
  return Math.abs(x * o.fz - z * o.fx) < (o.w + c.len * sin + c.w * cos) / 2 + 0.5 && ahead - (c.len * cos + c.w * sin + o.len) / 2 < 3 + Math.max(0, o.v);
}

// 預先配置暫存物件，避免路口轉彎評估時大量短命配置觸發 GC 暫停。
const _q = {}, _aim = {}, _pose = { kind: '', fx: 0, fz: 1 };

// 機車在車道裡的位置不固定，邊界以所在車道的中心計
const nearLane = (h, off) => h.type.lanes.reduce((a, b) => (Math.abs(b - off) < Math.abs(a - off) ? b : a));

// 以車身四角及兩側中點檢查路緣和分隔島；進出口的實線區另檢查車道邊界。
function incursions(car, a, path, h, out, off, limit = Infinity) {
  let count = 0, x = a[0], z = a[1], pi = 0;
  const bike = car.kind === 'scooter';
  const start = h.stopS(bike, car.lane), end = out.sIn + (out.from.xwalk ? STOP_LINE : 0.8);
  const fromLat = bike ? nearLane(h, car.off) : car.off, toLat = bike ? nearLane(out, off) : off;
  _pose.kind = car.kind; _pose.fx = car.fx; _pose.fz = car.fz;
  const laneLimit = LANE_W / 2 - 0.02;
  let angle = Math.atan2(_pose.fx, _pose.fz);
  // 轉向半徑受限，實際車身不會完全貼合曲線。用相同的追蹤器預走到出口。
  for (let step = 0; step < 700; step++) {
    if (count >= limit) return count;
    pi = pathIndex(path, pi, x, z, _pose, _aim);
    if (pi === path.length - 1 && (path[pi][0] - x) ** 2 + (path[pi][1] - z) ** 2 < 6.25) return count;
    angle += pathTurn(_pose, _aim.x - x, _aim.z - z, 0.15, step * 0.15);
    const fx = _pose.fx = Math.sin(angle), fz = _pose.fz = Math.cos(angle);
    x += fx * 0.15; z += fz * 0.15;
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j += 2) {
      const along = i * car.len / 2, side = j * (car.w / 2 + 0.1);
      const u = x + fx * along - fz * side, v = z + fz * along + fx * side;
      if (isSolid(u, v)) { count += 10; continue; }
      h.project(u, v, -1, _q);
      if (Math.abs(_q.lat) <= h.type.half && _q.s < start + h.xs(_q.lat) && Math.abs(_q.lat - fromLat) > laneLimit) count++;
      out.project(u, v, -1, _q);
      if (Math.abs(_q.lat) <= out.type.half && _q.s > end + out.xin(_q.lat) && Math.abs(_q.lat - toLat) > laneLimit) count++;
    }
  }
  return Infinity;
}

export function pathIndex(path, index, x, z, car, aim) {
  const look2 = car.phase === 2 ? 0.025 : car.kind === 'scooter' ? 1 : 3.24;
  while (index < path.length - 1) {
    const dx = path[index][0] - x, dz = path[index][1] - z;
    if (dx * dx + dz * dz >= look2 && dx * car.fx + dz * car.fz >= 0) break;
    index++;
  }
  aim.x = path[index][0]; aim.z = path[index][1];
  // 取線段離開前視圓的交點。跨過取樣點時，目標仍沿著折線連續移動。
  if (index > 0) {
    const prev = path[index - 1], px = prev[0] - x, pz = prev[1] - z;
    const inside = look2 - px * px - pz * pz;
    const dx = aim.x - prev[0], dz = aim.z - prev[1];
    const len2 = dx * dx + dz * dz;
    if (inside > 0 && len2 > 1e-10) {
      const dot = px * dx + pz * dz;
      const t = (Math.sqrt(dot * dot + len2 * inside) - dot) / len2;
      if (t < 1 && (px + t * dx) * car.fx + (pz + t * dz) * car.fz >= 0) {
        aim.x = prev[0] + t * dx; aim.z = prev[1] + t * dz;
      }
    }
  }
  return index;
}

// 依路口進出組合快取預覽軌跡與最佳控制點索引，消除綠燈切換時多車同時重算 14 組貝茲曲線造成的凍結與 GC。
const previewPathCache = new Map();
const bestHandleCache = new Map();

export function vehiclePath(car, out, off, sTo, preview = false) {
  const h = car.hf, s = preview ? car.ts0 : car.s;
  // 北環大道延伸段保留原車道，山路半邊會自行加上分隔島寬度。
  if (out.edge.code === 'ZQ' && out.dir > 0) off = car.off - h.type.median;
  const cacheKey = `${h.id}|${out.id}|${car.kind}|${car.turn}|${Math.round(car.off * 10)}|${Math.round(off * 10)}|${Math.round(sTo * 10)}`;
  if (preview) {
    const cached = previewPathCache.get(cacheKey);
    if (cached) return cached;
  }
  if (h.to.rb) {
    const res = junctionPath(h, car.off, s, out, off, out.sIn + 1, 0.6, 0.18);
    if (preview) previewPathCache.set(cacheKey, res);
    return res;
  }
  if (h.lwait && car.turn === 'L') {
    const res = junctionPath(h, car.off, s, out, off, sTo, 1);
    if (preview) previewPathCache.set(cacheKey, res);
    return res;
  }
  const p = h.P(s, car.off), q = out.P(sTo, off);
  const a = preview ? [p.x, p.z] : [car.x, car.z], d = [q.x, q.z];
  const fx = preview ? p.tx : car.fx, fz = preview ? p.tz : car.fz;
  const dx = d[0] - a[0], dz = d[1] - a[1], length = Math.hypot(dx, dz);
  const den = fx * q.tz - fz * q.tx;
  const i = (dx * q.tz - dz * q.tx) / den, j = (fx * dz - fz * dx) / den;
  const bend = Math.abs(den) > 0.2 && i > 0 && j > 0 && Math.max(i, j) < length * 1.5;
  // 直線通過或由待轉區出發（phase === 3）不需試多組控制點，直接生成並避開 bestHandleCache 的 hint 跳過問題。
  if (!bend || car.phase === 3) {
    const [l, r] = bend ? [0.64 * i, 0.64 * j] : [length / 3, length / 3];
    const path = cubicPath(a, [a[0] + fx * l, a[1] + fz * l], [q.x - q.tx * r, q.z - q.tz * r], d);
    if (preview) previewPathCache.set(cacheKey, path);
    return path;
  }
  // 微彎路口的直行先沿車道開到路口邊緣前 3 m 才轉，和出口那端對稱。從停止線就開始轉，
  // 會和對向直行的彎錯開，內側車道只剩 2.3 m，會車時互相擋住。
  if ((!car.turn || car.turn === 'S') && s < h.sOut - 4) {
    const m = h.P(h.sOut - 3, car.off), b = [m.x, m.z], k = Math.hypot(b[0] - a[0], b[1] - a[1]) / 3;
    const t = 0.64 * (i - (b[0] - a[0]) * fx - (b[1] - a[1]) * fz), u = 0.64 * j;
    if (t > 0) {
      const path = [...cubicPath(a, [a[0] + fx * k, a[1] + fz * k], [b[0] - m.tx * k, b[1] - m.tz * k], b),
        ...cubicPath(b, [b[0] + m.tx * t, b[1] + m.tz * t], [q.x - q.tx * u, q.z - q.tz * u], d)];
      if (preview) previewPathCache.set(cacheKey, path);
      return path;
    }
  }
  let best, score = Infinity, bestIdx = -1;
  const buildRightArc = () => {
    const cut = Math.min(i, j, 4.6);
    const b = [a[0] + fx * (i - cut), a[1] + fz * (i - cut)];
    const c = [q.x - q.tx * (j - cut), q.z - q.tz * (j - cut)];
    const r = cut * 0.55;
    const arc = cubicPath(b, [b[0] + fx * r, b[1] + fz * r], [c[0] - q.tx * r, c[1] - q.tz * r], c);
    return [b, ...arc, d];
  };
  // 窄巷右轉有時要先留出車尾空間，再提前對正出口。控制點距離以公尺計。
  const handles = [
    [0.64 * i, 0.64 * j], [1, 6], [1, 7], [1, 8], [1, 9], [1, 10], [1, 11], [1, 12],
    [i * 0.48, j * 0.78], [i * 0.78, j * 0.48], [i * 0.88, j * 0.88], [i, j], [1.16 * i, 1.16 * j],
  ];
  const hint = bestHandleCache.get(cacheKey);
  const tryRight = car.turn === 'R';
  // 先嘗試上次命中的控制點索引，絕大多數情況一次零違規即回傳。
  if (hint === -2 && tryRight) {
    const path = buildRightArc();
    score = incursions(car, a, path, h, out, off);
    best = path; bestIdx = -2;
    if (!score) { if (preview) previewPathCache.set(cacheKey, path); return path; }
  } else if (hint >= 0 && hint < handles.length) {
    const [l, r] = handles[hint];
    const path = cubicPath(a, [a[0] + fx * l, a[1] + fz * l], [q.x - q.tx * r, q.z - q.tz * r], d);
    score = incursions(car, a, path, h, out, off);
    best = path; bestIdx = hint;
    if (!score) { if (preview) previewPathCache.set(cacheKey, path); return path; }
  }
  if (tryRight && hint !== -2) {
    // 兩側直線接等距圓角，避免斜向路口的長進口把轉向推遲到出口。
    const path = buildRightArc();
    const n = incursions(car, a, path, h, out, off, score);
    if (n < score) { best = path; score = n; bestIdx = -2; }
    if (!score) { bestHandleCache.set(cacheKey, -2); if (preview) previewPathCache.set(cacheKey, path); return path; }
  }
  for (let hi = 0; hi < handles.length; hi++) {
    if (hi === hint) continue;
    const [l, r] = handles[hi];
    const path = cubicPath(a, [a[0] + fx * l, a[1] + fz * l], [q.x - q.tx * r, q.z - q.tz * r], d);
    const n = incursions(car, a, path, h, out, off, score);
    if (!n) { bestHandleCache.set(cacheKey, hi); if (preview) previewPathCache.set(cacheKey, path); return path; }
    if (!best || n < score) { best = path; score = n; bestIdx = hi; }
  }
  if (bestIdx !== -1) bestHandleCache.set(cacheKey, bestIdx);
  if (preview) previewPathCache.set(cacheKey, best);
  return best;
}