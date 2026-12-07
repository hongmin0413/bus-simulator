// 市區有向車道查詢；路段地址使用路口索引，距離以道路平面公尺表示。
import { northShoulder, EAST, SOUTH, LIMIT_KMH, ownRoad, blockLength, protectedJunction, hasStreet, inGrid, rightOf, leftOf, nodeOf, unwarp, unwarpH, warp, warpH, stopDist, hasLight, STOP_LINE } from './config.js';

export function cityLane(i, j, d, lane) {
  if (Math.abs(d.x) + Math.abs(d.z) !== 1 || !Number.isInteger(d.x) || !Number.isInteger(d.z)) return null;
  const endI = i + d.x, endJ = j + d.z;
  if (!Number.isInteger(i) || !Number.isInteger(j) || !inGrid(i, j) || !hasStreet(i, j, d)) return null;
  const road = ownRoad(d, i, j);
  if (!Number.isInteger(lane) || lane < 0 || lane >= road.n) return null;
  const right = rightOf(d), heading = Math.atan2(d.x, d.z), length = blockLength(i, j, d);
  const center = road.lanes[lane], width = road.bounds[lane + 1] - road.bounds[lane];
  function sample(along, offset = 0) {
    const gx = EAST[i] + d.x * along + right.x * (center + offset);
    const gz = SOUTH[j] + d.z * along + right.z * (center + offset);
    const point = warp(gx, gz);
    const h = warpH(gx, gz, heading);
    const before = warpH(gx - d.x * 0.25, gz - d.z * 0.25, heading);
    const after = warpH(gx + d.x * 0.25, gz + d.z * 0.25, heading);
    const a = warp(gx - d.x * 0.25, gz - d.z * 0.25), b = warp(gx + d.x * 0.25, gz + d.z * 0.25);
    const availableWidth = j === 0 && d.x === 1 && lane === road.n - 1 ? width - northShoulder(gx) : width;
    return { ...point, gx, gz, availableWidth, heading: h, curvature: Math.atan2(Math.sin(after - before), Math.cos(after - before)) /
      Math.hypot(b.x - a.x, b.z - a.z), height: 0, grade: 0 };
  }
  const stop = length - stopDist(d, endI, endJ, false);
  const start = (d.x ? ownRoad({x:0,z:1}, i,j) : ownRoad({x:1,z:0}, i,j)).half + (hasLight(i,j) ? STOP_LINE : 0.8);
  const solidLength = Math.min(18, (stop - start) / 3);
  return { id: i + ',' + j + '>' + endI + ',' + endJ + '/' + lane, length, width, sample,
    limitKmh: LIMIT_KMH, stop, endI, endJ,
    changeAllowed: along => along > start && along < stop - solidLength,
    directions: () => {
      const left = leftOf(d);
      const choices = protectedJunction(endI, endJ) ? (lane === 0 ? [left] : lane === road.n - 1 ? [d, right] : [d]) : [d, right, left];
      return choices.filter(next => hasStreet(endI, endJ, next));
    } };
}

// 路口內的多條軌跡會重疊。呼叫者持有合法進口時保留其 ID，穿越後再定位。
export function locateCityLane(wx, wz, heading) {
  const p = unwarp(wx, wz), h = unwarpH(p.x, p.z, heading);
  const i = nodeOf(p.x, EAST), j = nodeOf(p.z, SOUTH);
  const horizontal = Math.abs(Math.sin(h)) > Math.abs(Math.cos(h));
  const d = horizontal ? { x: Math.sign(Math.sin(h)), z: 0 } : { x: 0, z: Math.sign(Math.cos(h)) };
  const right = rightOf(d), dx = p.x - EAST[i], dz = p.z - SOUTH[j], distance = dx * d.x + dz * d.z;
  const startI = distance >= 0 ? i : i - d.x, startJ = distance >= 0 ? j : j - d.z;
  const road = ownRoad(d, i, j), lateral = dx * right.x + dz * right.z;
  if (lateral < 0 || lateral >= road.bounds.at(-1)) return null;
  const k = road.bounds.findIndex(value => value > lateral) - 1;
  const lane = cityLane(startI, startJ, d, k);
  if (!lane) return null;
  const along = (p.x - EAST[startI]) * d.x + (p.z - SOUTH[startJ]) * d.z;
  return { lane, along, offset: lateral - road.lanes[k] };
}

// 市區環線東側由 (5,2) 接東行四線道，(6,2) 外側留給後續山路與回程。
export const hillAccess = { outbound: () => cityLane(5,2,{x:1,z:0},1), inbound: () => cityLane(6,2,{x:-1,z:0},1) };