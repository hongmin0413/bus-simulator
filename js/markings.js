// 路面標線的線段（道路平面座標、不含 three.js）：world.js 拿去擺成世界座標的白線、黃線，tests/junctions.mjs 拿去檢查（短線段、跑上分隔島、邊線斷掉）
// 每段 { ax, az, bx, bz, wid, tag }；tag 是哪一種標線（center 中線、lane 車道線、islandEdge 分隔島頭到停止線、edge 路面邊線、corner 街角邊線、stop 停止線與停等區、lwait 汽車左彎待轉區、
// xwalk 斑馬線、turnBox 待轉區、islandLoop 分隔島外圍、ring 圓環）；指向線是 fills 裡的實心三角形 { pts, tag: 'arrow', h }。禁止跨越線（restrictedLine）也在這裡登記，跟畫出來的線同一組端點
import { restrictedLine } from './road-markings.js';
import { XWALK, STOP_LINE, EDGE, DEPOT } from './config.js';
import { NODES, EDGES, HALVES, ISLANDS, RB, curbLat, crosswalkReach, laneAllows, laneCenter, leftGuide, offRoad, solidLen, mainApproach, motoInner, motoSide } from './roadnet.js';

export const ARROW_TAIL = 10;   // 指向線從停止線往回畫多長（實際約 10.1 m）；world.js 擺停靠區要避開
export const ISLAND_LINE = 0.15;   // 分隔島旁的黃線離緣石多遠
export function buildMarkings() {
  const yellow = [], white = [], icons = [], edgePieces = [], fills = [], words = [];   // words：路面黃色「禁行機車」字樣 { x, z, h, len, wid }   // fills：實心白色三角形（指向線）
  let tag = 'other';
  const seg = (list, ax, az, bx, bz, wid) => { list.push({ ax, az, bx, bz, wid, tag }); };
  // 沿著半邊 h 從 s0 到 s1 的線（橫向位置 lat0 → lat1 線性變化），彎路切成 3 公尺小段
  const along = (list, h, s0, lat0, s1, lat1, wid) => {
    const n = Math.max(1, Math.ceil(Math.abs(s1 - s0) / (h.edge.line.pts.length > 2 ? 3 : 8)));
    for (let k = 0; k < n; k++) {
      const a = h.P(s0 + (s1 - s0) * k / n, lat0 + (lat1 - lat0) * k / n), b = h.P(s0 + (s1 - s0) * (k + 1) / n, lat0 + (lat1 - lat0) * (k + 1) / n);
      seg(list, a.x, a.z, b.x, b.z, wid);
    }
  };
  // 禁止跨越線（雙黃線、雙白線）：跟畫出來的線同一組端點
  const restrict = (h, s0, s1, lat, reason) => {
    const n = Math.max(1, Math.ceil((s1 - s0) / (h.edge.line.pts.length > 2 ? 3 : 1e9)));
    for (let k = 0; k < n; k++) { const a = h.P(s0 + (s1 - s0) * k / n, lat), b = h.P(s0 + (s1 - s0) * (k + 1) / n, lat); restrictedLine(a.x, a.z, b.x, b.z, reason); }
  };
  // 虛線：從 a 往 b，線段 4 公尺、間隔約 6 公尺（車道線規格）。間隔微調成剛好填滿：起點就是一段線；ends = true 時終點也剛好是線段結尾（兩端接停止線），否則終點留一個間隔再接白實線
  const dashed = (list, h, a, b, lat, wid, ends = false) => {
    const len = b - a, span = ends ? len + 6 : len, n = Math.round(span / 10);
    if (n < 1 || len < 4) return;
    // 兩端接停止線：最後一段的結尾剛好在 b（以前用 span / n 當間距，間距不是 10 m 時最後一段會伸過停止線最多 0.5 m，使用者截圖）
    const P = ends ? (n > 1 ? (len - 4) / (n - 1) : 0) : span / n, a0 = ends && n === 1 ? b - 4 : a;
    for (let k = 0; k < n; k++) { const t = a0 + k * P; along(list, h, t, lat, t + 4, lat, wid); }
  };
  // 街角的邊線：街角路緣往路面那邊（行進方向左手邊）退 EDGE
  const cornerLine = (pts) => {
    const o = pts.map((p, i) => {
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
      let tx = b[0] - a[0], tz = b[1] - a[1]; const l = Math.hypot(tx, tz) || 1; tx /= l; tz /= l;
      return [p[0] + tz * EDGE, p[1] - tx * EDGE];
    });
    for (let i = 0; i + 1 < o.length; i++) seg(white, o[i][0], o[i][1], o[i + 1][0], o[i + 1][1], 0.12);
  };
  const depotHalf = HALVES.find((h) => h.edge.code === 'H1' && h.dir > 0 && h.from.x < 1);

  tag = 'center';
  // 中線：一般道路雙黃線、巷道黃虛線（兩端停在各自的停止線）；大道有分隔島，只在分隔島頭到停止線之間畫雙黃線（總站出入口斷開的地方不畫，可以左轉進站）
  for (const e of EDGES) {
    const f = e.halves[0], b = e.halves[1], sA = e.len - b.stopS(true), sB = f.stopS(true);
    const median = (a, z) => { if (z - a < 3) return;   // 不到 3 m 的小段不畫（無號誌路口分隔島鼻端到停止線只剩一點點）
      for (const lat of [-0.2, 0.2]) along(yellow, f, a, lat, z, lat, 0.14); restrict(f, a, z, 0, '跨越雙黃實線'); };
    if (e.type.n === 1) dashed(yellow, f, sA, sB, 0, 0.14, true);
    else if (e.type.name === 'L') {
      const isl = ISLANDS.filter((i) => i.edge === e).sort((p, q) => p.s0 - q.s0);
      if (!isl.length) median(sA, sB);
      else { median(sA, Math.min(sB, isl[0].s0)); median(Math.max(sA, isl.at(-1).s1), sB); }
    } else median(sA, sB);
  }
  for (const h of HALVES) {
    const t = h.type, n = h.to, from = h.from, lat0 = t.half - EDGE;
    const s0 = h.sIn + (from.xwalk ? STOP_LINE : 0.8), stopCar = h.stopS(false), stopMoto = h.stopS(true);
    tag = 'lane';
    // 車道線：白虛線，接近路口最後 18 公尺改成雙白實線（禁止變換車道）
    const solid = solidLen(h);
    // 車道線接到哪：大道有機車停等區時內側車道的停止線在前面（跟機車停止線同一條，線寬 0.4 的後緣），車道線、雙白實線要接到那裡；其他接汽車停止線
    const laneEnd = h.box && t.name === 'L' ? h.sOut - STOP_LINE - 0.4 : stopCar;
    for (let k = 1; k < t.n; k++) {
      if (stopCar - s0 < 8) break;
      const lat = t.bounds[k];
      if (solid > 0) {
        restrict(h, stopCar - solid, laneEnd, lat, '跨越雙白實線');
        for (const o of [-0.1, 0.1]) along(white, h, stopCar - solid, lat + o, laneEnd, lat + o, 0.1);
      }
      // 沒有雙白實線的：虛線一路畫到停止線（最後一段剛好接停止線）
      if (h === depotHalf) { dashed(white, h, s0, DEPOT.box.left - h.from.x, lat, 0.14, true); dashed(white, h, DEPOT.box.right - h.from.x, solid ? stopCar - solid : laneEnd, lat, 0.14, !solid); }
      else dashed(white, h, s0, solid ? stopCar - solid : laneEnd, lat, 0.14, !solid);
    }
    // 左轉延伸車道：跟內側車道之間的車道線（漸縮段開始畫，最後 18 公尺雙白實線）
    if (h.ext) {
      const lat = t.bounds[0];
      restrict(h, stopCar - 18, laneEnd, lat, '跨越雙白實線');
      for (const o of [-0.1, 0.1]) along(white, h, stopCar - 18, lat + o, laneEnd, lat + o, 0.1);
      dashed(white, h, h.ext.s0, stopCar - 18, lat, 0.14);
    }
    tag = 'islandEdge';
    // 大道分隔島頭到停止線之間：沿分隔島邊緣的黃線
    let extInner = 1e9;   // 延伸車道停止線的內端：接到分隔島邊緣的黃線
    if (t.name === 'L') {
      const isl = ISLANDS.filter((i) => i.edge === h.edge), ends = isl.map((i) => h.dir > 0 ? i.s1 : h.len - i.s0);
      const sEnd = ends.length ? Math.max(...ends) : null, sBeg = isl.length ? Math.min(...isl.map((i) => h.dir > 0 ? i.s0 : h.len - i.s1)) : null;
      const iE = isl[ends.indexOf(sEnd)], il = h.ext && iE ? (h.dir > 0 ? iE.right(iE.s1) : iE.left(iE.s0)) : h.ext ? h.ext.lo - 0.05 : t.island;   // 接著分隔島鼻端的邊緣（彎道加寬的地方分隔島讓到中線另一側）
      extInner = il + ISLAND_LINE + 0.05;
      if (sEnd !== null && sEnd < stopMoto - 3) along(yellow, h, sEnd, il + ISLAND_LINE, stopMoto, il + ISLAND_LINE, 0.12);
      if (sBeg !== null && sBeg > s0 + 3) along(yellow, h, s0, t.island + ISLAND_LINE, sBeg, t.island + ISLAND_LINE, 0.12);
    }
    tag = 'edge';
    // 路面邊線：有號誌的那端停在機車停止線（起點那端從停止線距離開始），沒號誌的那端接街角圓弧
    const cS = h.armOut.cornerNext, cE = h.armIn.cornerPrev;
    const eStart = from.xwalk ? h.sIn + STOP_LINE : (cS.kind === 'reflex' ? cS.eA : cS.tTA ?? cS.tA ?? 0), eEnd = n.xwalk ? stopMoto : h.len - (cE.kind === 'reflex' ? cE.eB : cE.tTB ?? cE.tB ?? 0);
    for (let s = eStart; s < eEnd - 0.01; s += 4) {
      const k0 = white.length, z = Math.min(s + 4, eEnd);
      along(white, h, s, lat0, z, lat0, 0.12);
      edgePieces.push({ h, a: s, b: z, k0, k1: white.length });
    }
    if (!n.signal && cE.kind === 'fillet') { tag = 'corner'; cornerLine(cE.pts); }
    // 圓環：斑馬線靠圓環那一緣到環道街角的圓弧切點，邊線也要接上（以前停在停止線、從停止線往外才開始，斑馬線到街角之間斷一截，使用者指出）
    if (n.rb && cE.kind === 'ring' && h.sOut - XWALK < h.len - cE.tB) along(white, h, h.sOut - XWALK, lat0, h.len - cE.tB, lat0, 0.12);
    if (from.rb && cS.kind === 'ring' && cS.tA < h.sIn + XWALK) along(white, h, cS.tA, lat0, h.sIn + XWALK, lat0, 0.12);
    tag = 'stop';
    // 停止線；有機車停等區的話，前面再多一個白框（框的後緣就是汽車的停止線，框前面另有機車的停止線，中間空 0.35 公尺）
    const inner = h.ext ? Math.min(h.ext.lo, extInner) : t.name === 'L' ? t.island : 0.3;
    // 停止線（橫跨車道的線）：兩端含線寬的四個角離路緣至少要多遠才不會超出標線——路緣那端接到白色路面邊線（EDGE，扣邊線半寬），分隔島那端接到黃線中心（ISLAND_LINE）。
    // 彎道、斜交、街角圓弧旁的路緣不跟車道平行，只看橫向位置會壓過邊線（2026-12-08 使用者要求全圖檢查，舊版 49 處碰到分隔島緣石、11 處壓過街角邊線），一端一端往內縮到符合
    const clipLat = (s, from, to, wid, need) => {
      const d = Math.sign(from - to); let lat = to;
      for (let k = 0; k < 60 && (lat - from) * -d > 0.5; k++) {
        if ([s - wid / 2, s + wid / 2].every((ss) => { const P = h.P(ss, lat); return -offRoad(P.x, P.z) >= need; })) break;
        lat += d * 0.02;
      }
      return lat;
    };
    const stopAcross = (s, a, b, wid) => along(white, h, s, clipLat(s, b, a, wid, ISLAND_LINE), s, clipLat(s, a, b, wid, EDGE - 0.06), wid);
    if (n.rb) {
      // 圓環入口：讓路線（設置規則第 172 條：白色倒三角形，依行向設在車道中心；路口有行人穿越道就不加平行虛線）。
      // 條文沒寫三角形大小（在圖例），先用底寬 1.2 m、長 2.4 m；底邊在原停止線位置、尖端朝來車
      for (let k = 0; k < t.n; k++) {
        // 空心三角形（只有白色外框，線寬 20 公分；2026-12-08 使用者給真實照片）
        const c = laneCenter(h, k), A = h.P(stopCar, c - 0.6), B = h.P(stopCar, c + 0.6), C = h.P(stopCar - 2.4, c);
        seg(white, A.x, A.z, B.x, B.z, 0.2); seg(white, B.x, B.z, C.x, C.z, 0.2); seg(white, C.x, C.z, A.x, A.z, 0.2);
      }
    } else if (mainApproach(h)) { /* 無號誌路口的幹道：不畫停止線 */ } else if (!h.box) stopAcross(stopCar, inner, n.signal ? lat0 : Math.min(curbLat(h, stopCar - 0.2), curbLat(h, stopCar + 0.2)) - EDGE, 0.4);   // 街角圓弧旁：線寬兩緣都不能壓過邊線（以前只看中心，角落凸出邊線 0.1～0.4 m）
    else {
      const u0 = h.sOut - STOP_LINE, u1 = u0 - 0.9, wl = motoSide(h, inner), w = lat0 - 0.45, part = motoInner(h, inner) !== inner;   // 大道的停等區只在最外側車道
      // 停等區只在部分車道（大道最外側）：內側車道的汽車停止線跟停等區前的機車停止線接成一條，橫跨全部車道（2026-12-08 使用者選）；停等區照樣是完整的一格
      stopAcross(u0 - 0.2, inner, lat0, 0.4);
      along(white, h, u1, wl - 0.1, u1, w + 0.1, 0.3);
      along(white, h, stopCar, wl - 0.1, stopCar, w + 0.1, 0.3);
      along(white, h, u1, wl, stopCar, wl, 0.2);
      along(white, h, u1, w, stopCar, w, 0.2);
      const c = h.P((u1 + stopCar) / 2, (w + wl) / 2);   // 每個框只畫一個機車圖案，放在框的正中間（實際尺寸 90 × 250 公分）
      icons.push({ x: c.x, z: c.z, h: Math.atan2(c.tx, c.tz) });
    }
    tag = 'xwalk';
    // 斑馬線：橫跨整條路，兩端碰到（因街角圓弧往後退的）路緣
    if (n.xwalk) {
      const sc = h.sOut - XWALK - 1.5, { rR: reachR, rL: reachL } = crosswalkReach(h, sc);
      for (let lat = -Math.floor(reachL); lat <= reachR; lat += 1) along(white, h, sc - 1.5, lat, sc + 1.5, lat, 0.5);
    }
    tag = 'turnBox';
    // 機車待轉區：前方路口的右前角，橫向道路停止線的前面（大小依兩條路的車道數，見 roadnet.js turnBox）
    if (h.turnBox) {
      const { x, z, d, r, hl: ha, hw: hb } = h.turnBox, Q = (a, b) => [x + d.x * a + r.x * b, z + d.z * a + r.z * b];
      seg(white, ...Q(-ha, -hb), ...Q(ha, -hb), 0.14); seg(white, ...Q(-ha, hb), ...Q(ha, hb), 0.14);
      seg(white, ...Q(-ha, -hb), ...Q(-ha, hb), 0.14); seg(white, ...Q(ha, -hb), ...Q(ha, hb), 0.14);
    }
    /* 指向線（設置規則第 188 條）：有號誌路口每條車道依可走的方向畫直行、左轉、右轉或直行加左／右轉箭頭
       （2026-12-07 使用者：原本只有左轉專用道有箭頭；之後再照實拍照片改粗：桿寬 0.3、箭頭大而寬，轉彎專用是長直桿末端彎 90° 的勾、箭頭朝側邊，
       直行加轉彎的支線從桿尾附近以大半徑彎出 60° 且越往前越粗）。整個箭頭長約 5 公尺（離停止線 10 → 5），收在車道 3.5 公尺內。
       箭頭畫成實心三角形（fills），world.js 全城併成一個網格。單線巷道與圓環不畫 */
    /* 禁行機車（2026-12-07 使用者：有些大路會有黃色禁行機車字樣）：大道（寬、窄分隔島都算）最外側以外的車道，每段出了上一個路口後畫一次，
       黃色，駕駛看過去由上到下（由遠而近）「禁行機車」，每字長 2.5 m、間隔 0.5 m，寬 1.2 m（共 11.5 m）。路段太短（會碰到指向線）就不畫。機車本來就只騎外側車道 */
    if (t.name === 'L') {
      const w0 = h.sIn + (from.signal || from.rb ? STOP_LINE : 0) + 6, WORD = 11.5;
      if (w0 + WORD < stopCar - 12) for (let lane = 0; lane < t.n - 1; lane++) {
        const c = h.P(w0 + WORD / 2, t.lanes[lane]);
        words.push({ x: c.x, z: c.z, h: Math.atan2(c.tx, c.tz), len: WORD, wid: 1.2, half: h, lane });
      }
    }
    tag = 'arrow';
    if (n.signal && !n.rb && t.n >= 2 && stopCar - 10 > h.sIn + 1) {   // 路段太短（箭頭會跑進上一個路口）就不畫
      // 實心多邊形（三角形）：以前用一條條白色條帶疊出三角箭頭與彎桿，箭頭邊緣是鋸齒、彎的地方有縫（2026-12-07 使用者）
      // 座標 (b, l)：b 是離停止線多遠（往前開 b 變小）、l 是橫向（左小右大）
      const P = (b, l) => { const q = h.P(stopCar - b, l); return [q.x, q.z]; };
      let arrowLane = 0;
      const tri = (a, b, c) => fills.push({ pts: [a, b, c], tag: 'arrow', h, lane: arrowLane });
      const quad = (a, b, c, d) => { tri(a, b, c); tri(a, c, d); };
      const TAIL = ARROW_TAIL, W = 0.3;
      // 條帶：pts 為 [b, l, db, dl, 寬]，(db, dl) 是前進方向單位向量
      const band = (pts) => {
        const e = pts.map(([b, l, db, dl, w]) => [P(b - dl * w / 2, l + db * w / 2), P(b + dl * w / 2, l - db * w / 2)]);
        for (let k = 0; k + 1 < e.length; k++) quad(e[k][0], e[k][1], e[k + 1][1], e[k + 1][0]);
      };
      const head = ([b, l, db, dl], len, base) => {   // 底邊中心 (b, l)、往 (db, dl) 指；底邊往後 0.05 跟桿子重疊，不留縫
        const nb = -dl, nl = db, bb = b - db * 0.05, ll = l - dl * 0.05;
        tri(P(bb + nb * base / 2, ll + nl * base / 2), P(bb - nb * base / 2, ll - nl * base / 2), P(b + db * len, l + dl * len));
      };
      // 從 (b0, l0) 往前開始、往 side 彎 R 半徑 th 角度的圓弧點列，寬度 w0 → w1
      const arc = (b0, l0, side, R, th, w0, w1, N = 14) => Array.from({ length: N + 1 }, (_, k) => {
        const a = th * k / N;
        return [b0 - R * Math.sin(a), l0 + side * R * (1 - Math.cos(a)), -Math.cos(a), side * Math.sin(a), w0 + (w1 - w0) * k / N];
      });
      const straight = (lat, b1) => band([[TAIL, lat, -1, 0, W], [b1, lat, -1, 0, W]]);
      const has = new Set(h.exits.map((x) => x.turn));
      for (let lane = h.ext ? -1 : 0; lane < t.n; lane++) {
        const go = ['L', 'S', 'R'].filter((d) => has.has(d) && laneAllows(h, lane, d));
        if (!go.length || go.length === 3) continue;
        const L = go.includes('L'), S = go.includes('S'), Rt = go.includes('R'), c = laneCenter(h, lane);
        arrowLane = lane;
        if (S && !L && !Rt) {   // 直行：直桿 + 大箭頭（底寬 1.2、長 1.6）
          straight(c, 6.6); head([6.6, c, -1, 0], 1.6, 1.2);
        } else if (!S && L !== Rt) {   // 轉彎專用：桿子靠另一側，彎 90°，箭頭朝側邊
          const side = L ? -1 : 1, lat = c - side * 0.8, p = arc(6.6, lat, side, 0.9, Math.PI / 2, W, W);
          straight(lat, 6.6); band(p); head(p.at(-1), 1.2, 1.1);
        } else if (S) {   // 直行加轉彎（照片：支線幾乎從桿尾就順著直桿慢慢彎出去，大半徑、約 60°、越往前越粗）：直桿偏向另一側
          const side = L ? -1 : 1, lat = c - side * 0.7, p = arc(9.4, lat, side, 2.0, 60 * Math.PI / 180, W, 0.45);
          straight(lat, 6.6); head([6.6, lat, -1, 0], 1.6, 1.2);
          band(p); head(p.at(-1), 1.2, 1.1);
        } else {   // 左右轉（無直行）：桿子置中，兩邊各彎 50°
          straight(c, 8.4);
          for (const side of [-1, 1]) { const p = arc(8.4, c, side, 1.4, 50 * Math.PI / 180, W, 0.38); band(p); head(p.at(-1), 1.2, 1.0); }
        }
      }
    }
  }
  // 路口導引線（左轉）：保護左轉路口每個進口的左轉路徑內側畫一條白虛線（線段 1 m、間隔 1 m），引導左轉車行至路口中心處再轉、不切西瓜（2026-12-07 使用者）
  // 沿折線畫虛線：線段 dash、間隔 gap，從頭跳過 skip 公尺才開始
  // fit：虛線長度與間隔等比例微調，最後一段剛好畫到線尾（2026-12-08 使用者：左轉導引線要完全畫到底，以前尾端可能停在間隔裡、離斑馬線還差一段）
  const dashPoly = (line, dash, gap, wid, skip = 0, fit = false) => {
    if (fit && skip <= 0) {
      let T = 0; for (let i = 0; i + 1 < line.length; i++) T += Math.hypot(line[i + 1][0] - line[i][0], line[i + 1][1] - line[i][1]);
      const n = Math.max(1, Math.round((T + gap) / (dash + gap))), k = T / (n * (dash + gap) - gap);
      dash *= k; gap *= k;
    }
    let on = skip <= 0, left = skip > 0 ? skip : dash;
    for (let i = 0; i + 1 < line.length; i++) {
      const [ax, az] = line[i], [bx, bz] = line[i + 1], L = Math.hypot(bx - ax, bz - az);
      let d = 0;
      while (d < L - 1e-6) {
        const k = Math.min(left, L - d), t0 = d / L, t1 = (d + k) / L;
        if (on) seg(white, ax + (bx - ax) * t0, az + (bz - az) * t0, ax + (bx - ax) * t1, az + (bz - az) * t1, wid);
        d += k; left -= k;
        if (left <= 1e-6) { on = !on; left = on ? dash : gap; }
      }
    }
  };
  tag = 'guide';
  for (const h of HALVES) {
    const g = leftGuide(h);
    if (!g?.drawn) continue;
    // 只畫內側（左邊）一條，標出左轉要繞過的路口中心；右側不畫（2026-12-07 使用者）。有左彎待轉區的，待轉區那段由待轉區線代替，導引線從前端停止線後面才開始
    dashPoly(g.inner, 1, 1, 0.12, h.lwait ? h.lwait.d + 0.6 : 0, true);
  }
  // 汽車左彎待轉區（#11 追蹤項 15，設置規則第 184 條）：左轉車道兩側邊緣延伸進路口的兩條平行白虛線（線寬 10 cm、線段與間距 50 cm），
  // 前端白實線停止線（第 170 條，寬 0.3 m）
  tag = 'lwait';
  for (const h of HALVES) {
    const w = h.lwait;
    if (!w) continue;
    const P = w.pts, side = (a) => P.map((p, i) => {   // 往右偏 a 公尺（跟道路的 lat 同方向）
      const q = P[Math.max(0, i - 1)], r = P[Math.min(P.length - 1, i + 1)], tx = r[0] - q[0], tz = r[1] - q[1], l = Math.hypot(tx, tz) || 1;
      return [p[0] - tz / l * a, p[1] + tx / l * a];
    });
    const L0 = side(w.inL - w.off), R0 = side(w.inR - w.off);
    dashPoly(L0, 0.5, 0.5, 0.1); dashPoly(R0, 0.5, 0.5, 0.1);
    const a = L0.at(-1), b = R0.at(-1), c = P.at(-1), p = P.at(-2), tx = c[0] - p[0], tz = c[1] - p[1], l = Math.hypot(tx, tz) || 1, back = 0.15;   // 停止線中心退 0.15，線的前緣剛好在前端
    seg(white, a[0] - tx / l * back, a[1] - tz / l * back, b[0] - tx / l * back, b[1] - tz / l * back, 0.3);
  }
  // 圓環：外緣邊線沿著各個街角、內側邊線沿中心島、兩車道之間白虛線
  // 分隔島外圍一圈黃線（照片：沿著分隔島、繞過圓弧鼻端成 U 形），離緣石 ISLAND_LINE；連續通過路口的平端被下一塊島蓋住
  tag = 'islandLoop';
  for (const isl of ISLANDS) {
    const p = isl.poly, m = p.length;
    let area = 0; for (let i = 0; i < m; i++) area += p[i][0] * p[(i + 1) % m][1] - p[(i + 1) % m][0] * p[i][1];
    const sg = area > 0 ? 1 : -1, nrm = (i) => { const a = p[i], b = p[(i + 1) % m], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return [(b[1] - a[1]) / l * sg, -(b[0] - a[0]) / l * sg]; };
    const off = p.map((v, i) => { const n0 = nrm((i - 1 + m) % m), n1 = nrm(i), nx = n0[0] + n1[0], nz = n0[1] + n1[1], d = Math.max(0.5, 1 + n0[0] * n1[0] + n0[1] * n1[1]); return [v[0] + nx / d * ISLAND_LINE, v[1] + nz / d * ISLAND_LINE]; });
    for (let i = 0; i < m; i++) { const a = off[i], b = off[(i + 1) % m]; if (offRoad((a[0] + b[0]) / 2, (a[1] + b[1]) / 2) > 0.05) continue; seg(yellow, a[0], a[1], b[0], b[1], 0.12); }   // 連續穿過路口的平端壓在下一塊島上，不畫
  }
  tag = 'ring';
  for (const n of NODES) if (n.rb) {
    for (const c of n.corners) cornerLine(c.pts);
    const circle = (r, dash) => {
      const L = 2 * Math.PI * r, k = dash ? Math.round(L / 10) : Math.ceil(L / 3);
      for (let i = 0; i < k; i++) {
        const a0 = i / k * Math.PI * 2, a1 = dash ? a0 + 4 / r : (i + 1) / k * Math.PI * 2;
        seg(white, n.x + Math.cos(a0) * r, n.z + Math.sin(a0) * r, n.x + Math.cos(a1) * r, n.z + Math.sin(a1) * r, dash ? 0.14 : 0.12);
      }
    };
    circle(RB.bounds[0] - 0.1, false);
    circle(RB.bounds[1], true);
  }
  return { yellow, white, icons, edgePieces, fills, words };
}