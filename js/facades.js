// 市區建築：上層依實際長寬高取整排窗，一樓朝街面分店面；屋頂、雨棚和招牌共用一張圖集、一次繪製。
import * as THREE from '../lib/three.module.min.js';
import { warp, warpH } from './config.js';
import { paint } from './scenery.js';
import { rect } from './collide.js';
import { onEnvironment } from './environment.js';

const W = 1536, UPPER = 640, SHOP_W = 192, SHOP_H = 96, WALL_W = 224, FLAG_X = WALL_W * 6;
const FONT = '"Microsoft JhengHei", "PingFang TC", "Noto Sans TC", sans-serif';
const shops = [
  ['永安藥局', '#147969'], ['朝日早餐', '#be522d'], ['大成五金', '#344b68'], ['沐茶', '#4a6453'],
  ['山城書店', '#375876'], ['小滿食堂', '#af4539'], ['春和麵包', '#a56639'], ['長青車業', '#186e92'],
  ['青禾花坊', '#58704c'], ['建新電器', '#ac3d30'], ['', '#5e686a'], ['', '#847a6a'],
];
// 傍晚（約六點）與晚上（約八、九點）還開著的店，依台灣一般營業時間：早餐店兩個時段都打烊，五金、車業、花坊只開到傍晚
const HOURS = {
  dusk: /藥局|五金|沐茶|書店|食堂|麵包|車業|花坊|電器|車站|捷運|轉運|醫院|百貨|夜市|市場|圖書館|體育館|文化|美術館/,
  night: /藥局|沐茶|書店|食堂|麵包|電器|車站|捷運|轉運|醫院|百貨|夜市|圖書館|體育館/,
};
export const isOpen = (name, time) => !!HOURS[time]?.test(name);
const market = /市場|夜市/;
const terminal = /車站|捷運|轉運/;
const office = /園區|百貨/;
const landmarkColor = name => market.test(name) ? '#ab3529' : terminal.test(name) ? '#14598a'
  : office.test(name) ? '#205869' : /醫院/.test(name) ? '#137974' : '#555155';

// 老公寓、磁磚透天、現代住宅、玻璃辦公樓、石材公共建築、金屬百葉。
function upperFloors(g, kind, variations) {
  const rect = (color, x, y, w, h) => { g.fillStyle = color; g.fillRect(x, y, w, h); };
  const wall = ['#e9dbc8', '#ddbea5', '#e9ece9', '#91afbe', '#e1dcd2', '#bdc8ca'][kind];
  g.save(); g.translate(kind * WALL_W, 0); g.scale(WALL_W / 256, 1);
  rect(wall, 0, 0, 256, UPPER);
  const glass = ['#617c89', '#476375', '#8397a2', '#4f6573', '#aec2cb', '#3c566b'];
  for (let row = 0; row < 20; row++) {
    const y = row * 32;
    rect('#38343239', 0, y, 256, 2); rect('#ffffff96', 0, y + 30, 256, 2);
    if (kind === 1 || kind === 5) for (let k = 4; k < 256; k += 4) rect('#39383820', k, y, 1, 32);
    for (let col = 0; col < 8; col++) {
      const x = col * 32, n = variations[(row * 11 + col * 7 + kind) % variations.length];
      const wide = kind === 3, a = wide ? 1 : kind === 4 ? 7 : 4;
      const h = wide ? 27 : kind === 5 ? 10 : 18, b = y + (wide ? 3 : 5);
      const w = 32 - 2 * a;
      rect('#283b48', x + a, b, w, h);
      rect(glass[n % glass.length], x + a + 1, b + 2, w - 2, h - 3);
      rect('#d3f3ff36', x + a + 1, b + 2, w - 2, Math.round(h * 0.38));
      if (kind !== 5) {
        rect('#d2d8d9', x + 15, b, 1, h);
        if (n % 4 === 0 && !wide) rect('#f2ddba', x + a + 1, b + 2, 9, h - 4);
      }
      if (wide) {
        rect('#27475d', x, y, 1, 32); rect('#adc6d1', x, y + 29, 32, 1);
      } else if (kind === 5) {
        for (let j = 0; j < 4; j++) rect('#74868d', x + 4, y + 18 + j * 3, 24, 1);
      } else if (kind === 4) {
        rect('#b6afa3', x + 2, y, 2, 32); rect('#fbf4e9', x + 4, y, 2, 32);
      } else {
        if (kind === 2 || n % 3 === 0) {
          rect('#50606c', x, y + 19, 32, 1); rect('#495969', x, y + 25, 32, 3);
          for (let j = 1; j < 32; j += 4) rect('#425361', x + j, y + 19, 1, 6);
          rect('#ffffffd9', x, y + 25, 32, 1); rect('#0f23313d', x, y + 28, 32, 3);
        } else {
          rect('#857e76', x + a - 1, b + h, w + 2, 2);
          if (n % 2 === 0) {
            rect('#66696b', x + 20, y + 23, 10, 7); rect('#eeeee6', x + 19, y + 22, 10, 7);
            g.fillStyle = '#79878b'; g.beginPath(); g.arc(x + 23, y + 25.5, 2.4, 0, 2 * Math.PI); g.fill();
          }
        }
      }
    }
  }
  g.restore();
}

// 直式招牌（24×96）與店面橫招牌（192×26）。圖集與清晰版（signAtlas）共用同一種畫法
function flagBoard(g, name, color) {
  const rect = (c, x, y, w, h) => { g.fillStyle = c; g.fillRect(x, y, w, h); };
  rect('#ffefc9', 0, 0, 24, 96); rect(color, 1, 2, 22, 92);
  g.font = 'bold 18px ' + FONT; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = '#fffdf2';
  const pitch = Math.min(21, 86 / name.length);   // 五個字的站名縮小字距，才不會超出招牌
  if (pitch < 19) g.font = 'bold ' + Math.floor(pitch) + 'px ' + FONT;
  [...name].forEach((ch, j) => g.fillText(ch, 12, 49 + (j - (name.length - 1) / 2) * pitch, 19));
}
function signBoard(g, name, color) {
  const rect = (c, x, y, w, h) => { g.fillStyle = c; g.fillRect(x, y, w, h); };
  rect(color, 1, 0, 190, 26); rect('#ffffff50', 1, 1, 190, 2);
  if (name) {
    const accent = market.test(name) || name === '朝日早餐' ? '#ffd175' : '#f4f3df';
    rect(accent, 4, 22, 184, 2);
    g.font = 'bold 19px ' + FONT; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillStyle = '#fffaf0'; g.fillText([...name].join(' '), 96, 13, 158);
    if (terminal.test(name)) for (const x of [16, 165]) {
      rect('#fff', x, 7, 12, 11); rect(color, x + 2, 9, 8, 4); rect(color, x + 3, 16, 6, 2);
    }
  }
}
// 招牌字的清晰版：圖集裡每塊招牌只有 192×26 像素，近看會糊。另外畫一張 2.67 倍的，只給有字的部分用，進關時才畫，不進快取。
const SIGN = { w: 512, h: 72, flagW: 64, flagH: 256, W: 2048 };
function signAtlas(list) {
  const flagY = Math.ceil(list.length / 4) * SIGN.h, H = flagY + Math.ceil(list.length / 32) * SIGN.flagH;
  const map = paint(SIGN.W, H, (g) => list.forEach(([name, color], i) => {
    if (!name) return;
    g.save(); g.translate(i % 4 * SIGN.w, Math.floor(i / 4) * SIGN.h); g.scale(SIGN.w / SHOP_W, SIGN.h / 26);
    g.beginPath(); g.rect(0, 0, SHOP_W, 26); g.clip(); g.fillStyle = color; g.fillRect(0, 0, SHOP_W, 26); signBoard(g, name, color); g.restore();
    g.save(); g.translate(i % 32 * SIGN.flagW, flagY + Math.floor(i / 32) * SIGN.flagH); g.scale(SIGN.flagW / 24, SIGN.flagH / SHOP_H); flagBoard(g, name, color); g.restore();
  }));
  map.anisotropy = 8;
  return { map, flagY, H };
}

function entrance(g, i, name, color) {
  const shop = i < shops.length, stall = market.test(name) || i === 1 || i === 5;
  const x = i % 8, y = Math.floor(i / 8);
  const rect = (c, x, y, w, h) => { g.fillStyle = c; g.fillRect(x, y, w, h); };
  g.save(); g.translate(FLAG_X + x * 24, y * SHOP_H);
  flagBoard(g, name, color);
  g.restore();
  g.save(); g.translate(x * SHOP_W, UPPER + y * SHOP_H);
  rect('#bdbdb7', 0, 0, SHOP_W, SHOP_H);
  rect('#454b50', 7, 25, 178, 71);
  if (i === 10) {
    for (let y = 28; y < 92; y += 4) rect('#899596', 9, y, 174, 3);
    rect('#42464a', 86, 83, 20, 2);
  } else if (stall) {
    rect('#41342e', 8, 28, 176, 64);
    for (const x of [10, 112]) {
      rect('#261e22', x, 40, 70, 36); rect('#a95d38', x, 71, 70, 20);
      rect('#e1b679', x, 72, 70, 4);
      for (let j = 0; j < 15; j++) {
        const shade = ['#ae492f', '#899747', '#e9a842'][Math.floor(j / 5)];
        rect(shade, x + j * 4.5, 65 - j % 3, 4, 5 + j % 3);
      }
      for (let j = 0; j < 6; j++) rect('#ffda97', x + 2 + j * 11, 42, 8, 12 + j % 3);
    }
    for (let j = 0; j < 22; j++) rect(j % 2 ? '#ead7b5' : color, 8 + j * 8, 28, 8, 11);
    if (!shop) for (const x of [24, 68, 124, 168]) {
      rect('#ffd678', x - 1, 32, 2, 24);
      g.fillStyle = '#ea5437'; g.beginPath(); g.ellipse(x, 45, 6, 8, 0, 0, 2 * Math.PI); g.fill();
      rect('#ffbd65', x - 4, 39, 8, 2);
    }
  } else {
    const glass = g.createLinearGradient(0, 28, 0, 92);
    glass.addColorStop(0, '#253642'); glass.addColorStop(0.54, shop ? ['#52867e', '#688899', '#937e65'][i % 3] : '#658da2'); glass.addColorStop(1, '#293b43');
    rect(glass, 8, 27, 176, 67);
    rect('#25313aa8', 72, 30, 48, 62);
    for (const x of [8, 40, 72, 95, 118, 150, 182]) {
      rect('#1c303a', x, 27, 3, 65); rect('#aac0c4', x, 27, 1, 65);
    }
    rect('#253641', 8, 38, 176, 3); rect('#d1dbd8a0', 8, 65, 176, 2);
    for (const x of [90, 101]) rect('#c3c9c7', x, 60, 2, 14);
    if (i === 4 || i === 6 || i === 2) {
      for (const x of [11, 122]) for (let y = 45; y < 86; y += 14) {
        rect('#483a31', x, y, 58, 14);
        for (let k = 0; k < 11; k++) {
          const h = 7 + (y + k * 7) % 5;
          rect(['#c79259', '#a85030', '#dbcbae', '#6e918e'][(y + k * i + k) % 4], x + k * 5, y + 12 - h, 4, h);
        }
        rect('#ddb98a', x, y + 12, 58, 2);
      }
    } else if (i === 3 || i === 8) {
      for (const x of [15, 33, 51, 130, 150, 166]) {
        rect('#a95535', x, 76, 13, 14);
        for (let k = 0; k < 7; k++) {
          g.fillStyle = k % 2 ? '#a7b661' : '#416c43'; g.beginPath();
          g.ellipse(x + 6 + 6 * Math.sin(k), 69 - 7 * Math.cos(x + k), 4, 10, k, 0, 2 * Math.PI); g.fill();
        }
      }
    } else if (shop && name) {
      rect('#f2e1c1', 14, 48, 19, 22); rect(color, 14, 48, 19, 5);
      for (let k = 0; k < 3; k++) rect('#8c7963', 16, 57 + k * 4, 13 - k * 2, 1);
      for (let k = 0; k < 4; k++) rect(k % 2 ? '#d8bc95' : '#a99d82', 126 + k * 13, 75 - k % 2 * 5, 11, 11);
      rect('#f9d998', 13, 33, 43, 2); rect('#f9d998', 136, 33, 43, 2);
    } else if (terminal.test(name)) {
      for (const x of [10, 122]) {
        rect('#192f42', x, 43, 59, 15); rect('#ffb75c', x + 4, 46, 32, 2);
        for (let y = 50; y < 56; y += 3) rect('#91b7c6', x + 4, y, 48, 1);
        rect('#d7d8cf', x + 27, 27, 7, 65);
      }
      rect('#f6c344', 9, 88, 174, 3);
    }
  }
  rect('#17222f66', 3, 23, 186, 12); rect('#393633', 0, 92, 192, 4);
  signBoard(g, name, color);
  g.restore();
}

// 建築材質。天色暗時，依圖集座標把部分窗戶與營業中的店面、招牌點亮，不另存發光貼圖。stops：站名順序同圖集
export function facadeMaterial(map, stops) {
  const material = new THREE.MeshBasicMaterial({ map, vertexColors: true });
  const names = [...shops.map(([name]) => name), ...stops.map((p) => p.name)];
  // 以 4 個 14-bit 整數遮罩（共支援 56 店，上限 16383 安全落於 mediump int 範圍）取代 40 元素 uniform 陣列
  const uOpenMask = { value: new THREE.Vector4() };
  onEnvironment((env) => {
    let m0 = 0, m1 = 0, m2 = 0, m3 = 0;
    for (let i = 0; i < names.length; i++) {
      if (!isOpen(names[i], env.time)) continue;
      const w = (i / 14) | 0, b = 1 << (i - w * 14);
      if (w === 0) m0 |= b; else if (w === 1) m1 |= b; else if (w === 2) m2 |= b; else if (w === 3) m3 |= b;
    }
    uOpenMask.value.set(m0, m1, m2, m3);
  });
  const texW = map.image.width, texH = map.image.height;
  const signs = signAtlas([...shops, ...stops.map(({ name }) => [name.endsWith('路口') ? '' : name, landmarkColor(name)])]);
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uOpenMask = uOpenMask; shader.uniforms.uSigns = { value: signs.map };
    shader.fragmentShader = shader.fragmentShader.replace('void main() {', () => `uniform vec4 uOpenMask; uniform sampler2D uSigns;
float shopOpen(int idx) {
  int i = clamp(idx, 0, ${names.length - 1});
  int w = i / 14, b = i - w * 14;
  int m = w == 0 ? int(uOpenMask.x + 0.5) : (w == 1 ? int(uOpenMask.y + 0.5) : (w == 2 ? int(uOpenMask.z + 0.5) : int(uOpenMask.w + 0.5)));
  return float((m >> b) & 1);
}
void main() {`).replace('#include <map_fragment>', () => `
      vec4 texel;
      vec2 sp = vec2(vMapUv.x, 1.0 - vMapUv.y) * vec2(${texW}.0, ${texH}.0);
      vec2 sdx = dFdx(sp), sdy = dFdy(sp);
      vec2 ss = vec2(${SIGN.w}.0 / ${SHOP_W}.0, ${SIGN.h}.0 / 26.0), so = vec2(-1.0);
      if (sp.y >= ${UPPER}.0) {
        vec2 cell = floor((sp - vec2(0.0, ${UPPER}.0)) / vec2(${SHOP_W}.0, ${SHOP_H}.0));
        vec2 at = sp - vec2(0.0, ${UPPER}.0) - cell * vec2(${SHOP_W}.0, ${SHOP_H}.0);
        float id = cell.x + 8.0 * cell.y;
        if (at.y < 25.8 && id < ${names.length}.0 && id != 10.0 && id != 11.0) so = vec2(mod(id, 4.0) * ${SIGN.w}.0, floor(id / 4.0) * ${SIGN.h}.0) + at * ss;
      } else if (sp.x >= ${FLAG_X}.0 && sp.x < ${FLAG_X + 192}.0) {
        ss = vec2(${SIGN.flagW}.0 / 24.0, ${SIGN.flagH}.0 / ${SHOP_H}.0);
        vec2 cell = floor(vec2(sp.x - ${FLAG_X}.0, sp.y) / vec2(24.0, ${SHOP_H}.0));
        float id = cell.x + 8.0 * cell.y;
        if (id < ${names.length}.0) so = vec2(mod(id, 32.0) * ${SIGN.flagW}.0, ${signs.flagY}.0 + floor(id / 32.0) * ${SIGN.flagH}.0) + (vec2(sp.x - ${FLAG_X}.0, sp.y) - cell * vec2(24.0, ${SHOP_H}.0)) * ss;
      }
      if (so.x >= 0.0) {
        vec2 k = vec2(1.0, -1.0) / vec2(${SIGN.W}.0, ${signs.H}.0);
        texel = textureGrad(uSigns, vec2(0.0, 1.0) + so * k, sdx * ss * k, sdy * ss * k);
      } else {
        texel = texture2D(map, vMapUv);
      }
      diffuseColor *= texel;`).replace('#include <opaque_fragment>', `
      if (uEnv.z > 0.0) {
        vec2 px = sp;
        float dim = uEnv.z;   // 跟路燈一起開，傍晚較淡
        if (px.y >= ${UPPER}.0) {
          // 一樓：營業中的店招是燈箱，店內透出暖光；打烊的店、空店面與側牆不亮
          vec2 tile = vec2(${SHOP_W}.0, ${SHOP_H}.0), at = vec2(px.x, px.y - ${UPPER}.0), id = floor(at / tile);
          at -= id * tile;
          float open = shopOpen(int(id.x + 8.0 * id.y)) * dim;
          float inside = step(8.0, at.x) * step(at.x, 184.0) * step(27.0, at.y) * step(at.y, 92.0);
          outgoingLight = max(outgoingLight, diffuseColor.rgb * open);
          outgoingLight += (diffuseColor.rgb * 0.5 + 0.16) * vec3(1.0, 0.8, 0.52) * inside * open;
        } else if (px.x >= ${FLAG_X}.0) {
          float id = floor((px.x - ${FLAG_X}.0) / 24.0);
          if (id < 8.0) outgoingLight = max(outgoingLight, diffuseColor.rgb * dim * shopOpen(int(id + 8.0 * floor(px.y / ${SHOP_H}.0))));
        } else {
          // 樓上：每扇窗各自決定亮不亮；遠看窗格比像素小時改用平均值，避免閃爍
          vec2 lot = floor(vEnvP.xz / 17.0);
          vec2 cell = vec2(${WALL_W / 8}.0, 32.0), id = floor(px / cell), at = fract(px / cell);
          float lit = step(0.7, fract(sin(dot(id + lot * 7.0, vec2(41.3, 17.7))) * 9631.7));
          float pane = step(0.17, at.x) * step(at.x, 0.83) * step(0.22, at.y) * step(at.y, 0.66);
          float far = smoothstep(7.0, 20.0, max(fwidth(px.x), fwidth(px.y)));
          vec3 warm = mix(vec3(1.0, 0.74, 0.42), vec3(0.82, 0.92, 1.0), step(0.62, fract(id.x * 0.37 + id.y * 0.61)));
          outgoingLight += warm * mix(lit * pane, 0.06, far) * 0.55 * dim;
        }
      }
      #include <opaque_fragment>`);
  };
  material.customProgramCacheKey = () => 'facades';
  return material;
}

// 一個地標只指定給一棟臨街樓；隨機公園可能在站後，找不到合適正面時保留站牌即可。
function landmarks(buildings, stops) {
  const found = new Map();
  stops.forEach(({ half, s, name }, i) => {
    if (name.endsWith('路口')) return;   // 路口站名只標在站牌，避免當成店招。
    const p = half.P(s, half.type.half + 4), w = warp(p.x, p.z), ry = warpH(p.x, p.z, Math.atan2(p.tx, p.tz));
    let best = null, dist = 34;
    for (const b of buildings) {
      if (!b.front || found.has(b) || Math.cos(b.ry - ry) < 0.75) continue;
      const d = Math.hypot(b.x + Math.cos(b.ry) * b.sx / 2 - w.x, b.z - Math.sin(b.ry) * b.sx / 2 - w.z);
      if (d < dist) { dist = d; best = b; }
    }
    if (best) found.set(best, { name, index: shops.length + i });
  });
  return found;
}

export function cityFacades(buildings, stops, variations) {
  const H = UPPER + Math.ceil((shops.length + stops.length) / 8) * SHOP_H;
  const map = paint(W, H, (g) => {
    for (let k = 0; k < 6; k++) upperFloors(g, k, variations);
    shops.forEach(([name, color], i) => entrance(g, i, name, color));
    stops.forEach(({ name }, i) => entrance(g, i + shops.length, name, landmarkColor(name)));
    g.fillStyle = '#fff'; g.fillRect(W - 12, UPPER - 12, 12, 12);   // 純色屋頂和遮雨棚的取樣點
  });
  map.anisotropy = 4;
  const pos = [], uv = [], colors = [], indices = [], sites = landmarks(buildings, stops);
  const quad = (a, b, c, d, color, u = W - 6, v = UPPER - 6, w = 0, h = 0) => {
    const k = pos.length / 3;
    pos.push(...a, ...b, ...c, ...d); indices.push(k, k + 1, k + 2, k, k + 2, k + 3);
    for (let i = 0; i < 4; i++) colors.push(color.r, color.g, color.b);
    uv.push(u / W, 1 - (v + h) / H, (u + w) / W, 1 - (v + h) / H, (u + w) / W, 1 - v / H, u / W, 1 - v / H);
  };
  const white = new THREE.Color(), roof = new THREE.Color(0xadb7bc), trim = new THREE.Color(0x868e94);
  for (let i = 0; i < buildings.length; i++) {
    const b = buildings[i], site = sites.get(b), { x, z, sx, sy, sz, ry } = b;
    const hash = Math.floor(Math.abs(x * 31 + z * 79)), low = sy < 19;
    const kind = site ? market.test(site.name) ? 1 : office.test(site.name) ? 3 : 4
      : sy > 35 ? 2 + hash % 2 : low ? [0, 1, 0, 5, 1][hash % 5] : hash % 4;
    const tint = new THREE.Color(b.c).lerp(white, 0.35), ground = 0.2, lobby = site ? 5.1 : 4.3 + (hash % 4) * 0.15, top = sy + ground;
    const rows = Math.min(20, Math.round((top - lobby) / 3.3));
    const co = Math.cos(ry), sn = Math.sin(ry), hw = sx / 2, hl = sz / 2;
    // +x 為臨街面，沿 -z 往右。依牆寬取整欄窗戶，避免轉角半扇窗。
    const pt = (a, y, d) => [x + a * co + d * sn, y, z - a * sn + d * co];
    quad(pt(-hw, top, hl), pt(hw, top, hl), pt(hw, top, -hl), pt(-hw, top, -hl), roof);
    for (let side = 0; side < 4; side++) {
      const [nx, nz] = [[1, 0], [0, -1], [-1, 0], [0, 1]][side];
      const depth = side % 2 ? hl : hw, span = side % 2 ? hw : hl, cols = Math.min(8, Math.round(2 * span / 3));
      const point = (u, y, out = 0) => pt(nx * (depth + out) + nz * u, y, nz * (depth + out) - nx * u);
      const front = side === 0 && b.front;
      quad(point(-span, lobby), point(span, lobby), point(span, top), point(-span, top), tint,
        kind * WALL_W + 1, 1, cols * (WALL_W / 8) - 2, rows * 32 - 2);
      const count = front && !site && span > 7 ? 2 : 1;
      for (let j = 0; j < count; j++) {
        const store = front ? site?.index ?? (hash + 3 * j) % shops.length : 10 + (hash + side) % 2;
        const a = (2 * j / count - 1) * span, d = a + 2 * span / count;
        const u = store % 8 * SHOP_W, v = UPPER + Math.floor(store / 8) * SHOP_H;
        quad(point(a, ground), point(d, ground), point(d, lobby), point(a, lobby), white, u + 1, v + 1, SHOP_W - 2, SHOP_H - 2);
        if (!front || store === 10 || store === 11) continue;
        const y = lobby - 1.22, reach = site ? 1.15 : 0.78;
        (b.solid.awnings ??= []).push(rect(reach / 2, span / count, 0, y - 0.36, y - 0.1, hw + reach / 2, -(a + d) / 2));
        const awning = new THREE.Color(site ? landmarkColor(site.name) : shops[store][1]);
        quad(point(a, y - 0.18, reach), point(d, y - 0.18, reach), point(d, y), point(a, y), awning);
        quad(point(a, y), point(d, y), point(d, y - 0.18, reach), point(a, y - 0.18, reach), trim);
        quad(point(a, y - 0.36, reach), point(d, y - 0.36, reach), point(d, y - 0.18, reach), point(a, y - 0.18, reach), awning);
        // 直式雙面招牌，掛在雨棚上方；從兩個方向進站都讀得到正字。
        if (site || (j === 0 && hash % 4 === 1)) {
          const u0 = a + 0.8, y0 = lobby + 0.12;
          for (const dir of [-1, 1]) {
            const at = (r, h) => point(u0 + dir * 0.045, y0 + h, 0.49 + dir * r);
            quad(at(-0.43, 0), at(0.43, 0), at(0.43, 3.4), at(-0.43, 3.4), white,
              FLAG_X + store % 8 * 24 + 0.5, v - UPPER + 0.5, 23, 95);
          }
        }
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices); geo.computeVertexNormals();
  return new THREE.Mesh(geo, facadeMaterial(map, stops));
}