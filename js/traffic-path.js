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

// 預先配置暫存物件，避免路口轉彎評估時大量短命配置觸發 GC 暫停。
const _q = {}, _aim = {}, _pose = { kind: '', fx: 0, fz: 1 };

// 以車身四角及兩側中點檢查路緣和分隔島；進出口的實線區另檢查車道邊界。
function incursions(car, a, path, h, out, off, limit = Infinity) {
  let count = 0, x = a[0], z = a[1], pi = 0;
  const bike = car.kind === 'scooter';
  const start = h.stopS(bike, car.lane), end = out.sIn + (out.from.xwalk ? STOP_LINE : 0.8);
  const fromLat = bike ? h.type.lanes.at(-1) : car.off, toLat = bike ? out.type.lanes.at(-1) : off;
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