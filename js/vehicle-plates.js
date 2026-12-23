// 台灣新式號牌。自用小客、貨車共用號段，分開選字首避免兩種車撞號。
// https://mobile.moenv.gov.tw/polcar/public/pub5.aspx
import * as THREE from '../lib/three.module.min.js';

const prefixes = {
  car: ['BRC','BMA','BNS','BPA','BKT','BHF','BJD','BQE'],
  truck: ['BTR','BCN','BGE','BKE','BLP','BMD','BFA','BVD'],
  taxi: ['TDA','TDB','TDC','TDE','TDF','TDG','TDH','TDJ'],
  scooter: ['MRT','MKA','MJP','MNS','MPG','MCD','MFE','MHA'],
};
const digits = '012356789', symbols = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-';
const serials = digits.length ** 4 - 1;
const decks = {};

// 每車種各自不放回抽號。獨立亂數不影響關卡、車流和行人重播。
export function issuePlate(kind) {
  const list = prefixes[kind];
  const deck = decks[kind] ??= { left: 0, swaps: new Map() };
  if (!deck.left) deck.left = list.length * serials;
  const random = crypto.getRandomValues(new Uint32Array(1))[0] / 4294967296;
  const i = Math.floor(random * deck.left), last = --deck.left;
  const id = deck.swaps.get(i) ?? i;
  if (i !== last) deck.swaps.set(i, deck.swaps.get(last) ?? last);
  deck.swaps.delete(last);
  let n = id % serials + 1, suffix = '';
  for (let j = 0; j < 4; j++) {
    suffix = digits[n % digits.length] + suffix;
    n = Math.floor(n / digits.length);
  }
  const text = list[Math.floor(id / serials)] + '-' + suffix;
  // 每兩個字元合成一個值，八個字只占一個實例屬性。
  const codes = new Float32Array(4);
  for (let j = 0; j < 4; j++) codes[j] = symbols.indexOf(text[2*j]) * 64 + symbols.indexOf(text[2*j+1]);
  return { text, codes };
}

// 共用一張字型圖集。每格 40×64，留邊避免縮小後相鄰字元滲色。
let atlas;
function glyphAtlas() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 960;
  const ctx = canvas.getContext('2d');
  ctx.scale(3, 3);
  ctx.textAlign = 'center';
  ctx.font = 'bold 80px Arial, sans-serif';
  ctx.lineWidth = 4; ctx.lineJoin = 'round'; ctx.fillStyle = ctx.strokeStyle = '#000';
  // 填色加描邊讓筆畫更粗，字高接近整格，與真實車牌字相近。
  for (let i = 0; i < symbols.length; i++) {
    const x = (i % 8) * 40 + 20, y = Math.floor(i / 8) * 64 + 60;
    ctx.strokeText(symbols[i], x, y, 34);
    ctx.fillText(symbols[i], x, y, 34);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.flipY = false;
  texture.anisotropy = 8;
  return texture;
}

// 近景使用原本的車身批次。單車預覽用 uniform 讀取同一組字碼；DataTexture 管線從 uCarTex 第 3、4 列 .a 拆解。
export function plateShader(shader, plate, fromCarTex = false) {
  shader.uniforms.plateAtlas = { value: atlas ??= glyphAtlas() };
  if (plate) shader.uniforms.plateCodes = { value: plate.codes };
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `#include <common>
      ${fromCarTex ? '' : (plate ? 'uniform' : 'attribute') + ' vec4 plateCodes;'}
      attribute vec3 aGlyph;
      varying vec2 plateUV;`)
    .replace('#include <begin_vertex>', `#include <begin_vertex>
      plateUV = vec2(-1.0);
      if (aGlyph.z > 0.0) {
        int k = int(aGlyph.z + 0.5) - 1;
        ${fromCarTex ? `float pairPack = k < 4
          ? texelFetch(uCarTex, ivec2(carIdx, 3), 0).a
          : texelFetch(uCarTex, ivec2(carIdx, 4), 0).a;
        int pairInt = int(pairPack + 0.5);
        int pairCode = ((k >> 1) & 1) == 0 ? (pairInt & 4095) : (pairInt >> 12);
        float code = float((k & 1) == 0 ? (pairCode >> 6) : (pairCode & 63));` : `float pairCode = plateCodes[k / 2];
        float code = (k % 2 == 0) ? floor(pairCode / 64.0) : mod(pairCode, 64.0);`}
        plateUV = (vec2(mod(code, 8.0), floor(code / 8.0)) + aGlyph.xy) / vec2(8.0, 5.0);
      }`);
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', `#include <common>
      uniform sampler2D plateAtlas;
      varying vec2 plateUV;`)
    .replace('#include <color_fragment>', `#include <color_fragment>
      if (plateUV.x >= 0.0) {
        float ink = smoothstep(.22, .66, texture2D(plateAtlas, plateUV, -.45).a);
        diffuseColor.rgb = mix(vec3(0.8714, 0.8632, 0.8148), diffuseColor.rgb, ink);
      }`);
}