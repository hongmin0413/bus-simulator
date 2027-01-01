// 雨天玻璃上的水珠：車窗、車門與後窗直接加在玻璃材質裡，不增加繪製次數。擋風玻璃有雨刷，另見 rain.js。
import { WIPER_PIVOTS, WIPER_LENGTHS, WIPER_SWING } from './vehicle-model.js';
import { onEnvironment, envClock, rainClock, roadUniforms } from './environment.js';

const uWet = { value: 0 };
onEnvironment((env) => { uWet.value = env.rain ? 1 : 0; });

export const DROP_HASH = 'vec3 hash(vec2 p) { vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973)); q += dot(q, q.yxz + 33.33); return fract((q.xxy + q.yzz) * q.zyx); }';
// 沒有雨刷的玻璃：每顆水珠慢慢變大、流掉、再長出來。遠看水珠比像素小，改成一層水痕，避免閃爍
const PARS = `
  varying vec3 vWet; uniform float uWet, uWetTime; uniform vec3 uWetSky;
  ${DROP_HASH}
  vec4 wetDrops(vec2 p, float size, vec2 seed) {
    vec2 sc = p / size, id = floor(sc);
    vec3 h = hash(id + seed);
    if (h.y > 0.35) return vec4(0.0);   // 側窗沒有迎面的雨，水珠比擋風玻璃少，才不會擋住看左右的視線
    float life = fract(uWetTime * (15.0 + floor(h.y * 57.0)) / 600.0 + h.x), grow = smoothstep(0.0, 0.25, life) * (1.0 - smoothstep(0.93, 1.0, life));
    vec2 n = (fract(sc) - 0.5 - (h.xy - 0.5) * 0.4) / max(0.001, (0.1 + 0.24 * h.z) * grow);
    float d = dot(n, n);
    if (d > 1.0) return vec4(0.0);
    return vec4(uWetSky * (0.75 - 0.6 * n.y) + 0.03, (0.28 + 0.4 * d) * (1.0 - smoothstep(0.75, 1.0, d)));
  }
  void wetOver(inout vec4 c, vec4 d) {
    float a = d.a + c.a * (1.0 - d.a);
    c = vec4((d.rgb * d.a + c.rgb * c.a * (1.0 - d.a)) / max(a, 0.001), a);
  }`;
// 其他車的前擋：雨刷剛掃過的扇形幾乎沒有水。玻璃高度 t 與轉軸位置同 vehicle-model.js 的 wiperGlass（貨車車頭 z 大於 1.6）
const SWIPE = `
    if (vSwipe.w >= 0.0) {
      vec3 g = vSwipe.xyz;
      float d = 0.974 - g.z, t = max(0.0, g.z > 1.6 ? (g.y - 1.21) / 0.9026 : d / (0.93 - 0.074 * d)), since = 9.0;
      float t2 = t * t;
      for (int i = 0; i < 2; i++) {
        float u = (i == 0 ? ${WIPER_PIVOTS[0].toFixed(3)} : ${WIPER_PIVOTS[1].toFixed(3)}) - g.x;
        float lim = (i == 0 ? ${(WIPER_LENGTHS[0] * WIPER_LENGTHS[0]).toFixed(6)} : ${(WIPER_LENGTHS[1] * WIPER_LENGTHS[1]).toFixed(6)});
        if (u * u + t2 > lim) continue;
        float s = atan(t, u) / ${(2 * WIPER_SWING).toFixed(2)};
        if (s > 1.0) continue;
        float at = acos(1.0 - 2.0 * s) / 6.2831853;
        since = min(since, min(fract(vSwipe.w - at + 1.0), fract(vSwipe.w + at)));
      }
      if (since < 2.0) keep = 0.05 + 0.2 * since; else keep = 1.6;   // 掃不到的地方水更多，邊界才看得出來
    }`;
const main = (wipers) => `
  if (uWet > 0.0) {
    float wetPx = max(fwidth(vWet.x), fwidth(vWet.y));
    if (vWet.z > 0.5) {
      float keep = 1.0;${wipers ? SWIPE : ''}
      float close = 1.0 - smoothstep(0.004, 0.012, wetPx);
      float farA = 0.0;
      if (close < 1.0) {
        float run = hash(vec2(floor(vWet.x / 0.05), 5.0)).x, streak = sin(vWet.x * 47.0 + sin(vWet.y * 3.0 + run * 6.0) * 0.8) * sin(vWet.x * 19.0 + 1.3);
        farA = 0.1 * (1.0 - close) * smoothstep(0.1, 0.9, streak);
      }
      wetOver(gl_FragColor, vec4(uWetSky * 0.9 + 0.015, (0.1 + farA) * keep));
      if (close > 0.0) {
        vec4 fine = wetDrops(vWet.xy, 0.011, vec2(51.0, 13.0)), big = wetDrops(vWet.xy, 0.024, vec2(3.0, 7.0));
        float ck = close * min(keep, 1.0);
        if (fine.a > 0.0) { fine.a *= ck; wetOver(gl_FragColor, fine); }
        if (big.a > 0.0) { big.a *= ck; wetOver(gl_FragColor, big); }
      }
    }
  }
  #include <tonemapping_fragment>`;

// marked：同一份材質也用在車內玻璃時，由頂點屬性 aWet 指定哪些是對外的
// wipers：車流的實例玻璃，前擋依各車雨刷的進度（aSwipe）擦掉水珠
export function wetGlass(material, marked = false, wipers = false) {
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, { uWet, uWipe: envClock, uWetTime: rainClock, uWetSky: { value: roadUniforms.uEnvSky } });
    // 斜的前後擋連前後距離一起算，水珠才不會被拉長
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vWet;${marked ? '\nattribute float aWet;' : ''}${wipers ? '\nattribute float aSwipe; uniform float uWipe; varying vec4 vSwipe;' : ''}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\nvWet = vec3(abs(normal.x) > 0.5 ? position.zy : vec2(position.x, position.y - sign(normal.z) * position.z), ${marked ? 'aWet' : '1.0'});${wipers ? '\nvSwipe = vec4(position, aSwipe >= 0.0 && abs(normal.x) < 0.5 && position.z > 0.1 ? fract(uWipe + aSwipe) : -1.0);' : ''}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', () => '#include <common>\n' + (wipers ? 'varying vec4 vSwipe;\n' : '') + PARS)
      .replace('#include <tonemapping_fragment>', () => main(wipers));
  };
  material.customProgramCacheKey = () => 'wetGlass' + marked + wipers;
  return material;
}