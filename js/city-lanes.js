// 市區有向車道查詢（給 #12 山路等之後的功能用）：路網在 roadnet.js，這裡把「某個半邊的第幾條車道」包成可取樣的物件。距離以道路平面公尺表示。
import { LIMIT_KMH, warp, warpH, unwarp, unwarpH } from './config.js';
import { HALVES, EXT_LANE, locate, laneCenter, laneAllows, curbLat, findHalf } from './roadnet.js';

export function cityLane(h, lane) {
  if (!h || !Number.isInteger(lane) || lane < (h.ext ? -1 : 0) || lane >= h.type.n) return null;
  const center = laneCenter(h, lane), width = lane < 0 ? EXT_LANE.hi - h.ext.lo : h.type.bounds[lane + 1] - h.type.bounds[lane];
  const q = {}, a = {}, b = {};
  function sample(along, offset = 0) {
    h.P(along, center + offset, q);
    const point = warp(q.x, q.z), heading = warpH(q.x, q.z, Math.atan2(q.tx, q.tz));
    h.P(along - 0.25, center + offset, a); h.P(along + 0.25, center + offset, b);
    const ha = warpH(a.x, a.z, Math.atan2(a.tx, a.tz)), hb = warpH(b.x, b.z, Math.atan2(b.tx, b.tz)), wa = warp(a.x, a.z), wb = warp(b.x, b.z);
    const availableWidth = lane === h.type.n - 1 ? Math.min(width, curbLat(h, along) - (center + offset) + width / 2 - 0.4) : width;
    return { ...point, gx: q.x, gz: q.z, availableWidth, heading, curvature: Math.atan2(Math.sin(hb - ha), Math.cos(hb - ha)) / Math.hypot(wb.x - wa.x, wb.z - wa.z), height: 0, grade: 0 };
  }
  const stop = h.stopS(false), start = h.sIn, solidLength = Math.min(18, (stop - start) / 3);
  return {
    id: h.id + '/' + lane, half: h, lane, length: h.len, width, sample, limitKmh: LIMIT_KMH, stop,
    changeAllowed: (along) => lane >= 0 && along > start && along < stop - solidLength,
    directions: () => h.exits.filter((x) => laneAllows(h, lane, x.turn)).map((x) => x.half),
  };
}

// 世界座標的點朝 heading 行駛時在哪一條車道上。路口內的多條軌跡會重疊：呼叫者持有合法進口時保留其 ID，穿越後再定位
export function locateCityLane(wx, wz, heading) {
  const p = unwarp(wx, wz), h = unwarpH(p.x, p.z, heading), at = locate(p.x, p.z, h);
  if (!at || at.lat < Math.min(0, at.half.ext?.lo ?? 0)) return null;
  const t = at.half.type;
  let k = t.bounds.findIndex((v) => v > at.lat) - 1;
  if (k < 0) { if (!at.half.ext || at.lat < at.half.ext.lo) return null; k = -1; }
  if (k >= t.n) return null;
  const lane = cityLane(at.half, k);
  return lane && { lane, along: at.s, offset: at.lat - laneCenter(at.half, k) };
}

// #12 山路從東北角北環大道東端 (600, 100) 往東接出去：出城走東行外側車道，回城從西行外側車道進來
export const hillAccess = {
  outbound: () => cityLane(findHalf('H1', [509, 100], [600, 100]), 2),
  inbound: () => { const h = findHalf('H1', [600, 100], [509, 100]); return h && cityLane(h, 2); },
};
export const allHalves = () => HALVES;