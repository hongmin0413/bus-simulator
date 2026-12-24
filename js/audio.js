// 合成音效：柴油引擎、路噪、風切、氣煞洩氣、換檔、倒車警示
import { clamp, SIGNAL_PERIOD, ALERT_BEEP_DURATION } from './config.js';
import { bus, eng, app } from './state.js';

const WARNING_HZ = 1280;
const TURN_ALERT_HZ = 1300;

let ctx = null, master, mix, cabinLP, cabinGain, dashGain, turnAlertGain, reverseAlertGain, noiseBuf, hornWave, impacts, n = null, beepT = null, purgeT = 40;

function noiseSource() {
  const s = ctx.createBufferSource();
  s.buffer = noiseBuf; s.loop = true; s.start();
  return s;
}
function gainNode(v, dest) {
  const g = ctx.createGain();
  g.gain.value = v;
  if (dest) g.connect(dest);
  return g;
}
function filter(type, freq, q, dest) {
  const f = ctx.createBiquadFilter();
  f.type = type; f.frequency.value = freq; f.Q.value = q;
  if (dest) f.connect(dest);
  return f;
}

// 將瞬間撞擊、外殼共鳴與接點彈跳合成短音。初始化一次，播放時共用。
function impactBuffer(modes, strikes, roughness) {
  const sr = ctx.sampleRate, count = Math.ceil(sr * 0.095);
  const sample = ctx.createBuffer(1, count, sr), data = sample.getChannelData(0);
  const noise = noiseBuf.getChannelData(0);
  let peak = 0;
  for (let i = 0; i < count; i++) {
    const time = i / sr;
    let value = 0;
    for (const [delay, strength] of strikes) {
      const t = time - delay;
      if (t < 0) continue;
      let hit = (noise[i] - noise[Math.max(0, i - 1)]) * roughness * Math.exp(-t / 0.0014);
      for (const [hz, damping, amplitude] of modes) hit += amplitude * Math.sin(2 * Math.PI * hz * t) * Math.exp(-t / damping);
      value += hit * Math.min(1, t * 4500) * strength;
    }
    data[i] = value;
    peak = Math.max(peak, Math.abs(value));
  }
  for (let i = 0; i < count; i++) data[i] *= 0.92 / peak;
  return sample;
}
function playImpact(kind, volume, rate = 1, delay = 0, dest = mix) {
  if (!ctx || app.muted) return;
  const source = ctx.createBufferSource();
  source.buffer = impacts[kind];
  source.playbackRate.value = rate;
  source.connect(gainNode(volume, dest));
  source.start(ctx.currentTime + delay);
}

// ───────── 柴油引擎 ─────────
// 做法是「聲源 + 共鳴」：聲源是一顆一顆的燃燒脈衝，播放速度跟著轉速走；
// 共鳴（排氣管的低頻、引擎本體的中頻、柴油特有的喀啦聲）是固定頻率的濾波器，不隨轉速移動。
// 這樣轉速升高時是「點火變密」而不是整個聲音被拉尖，聽起來才像同一顆引擎。

// 聲源：怠速 600 rpm 下的 4 個引擎循環（六缸，共 24 次點火）。
// 左聲道是燃燒壓力脈衝，右聲道是每次點火帶出的一小段噪音（喀啦聲的來源）。
// 每一缸的力道與時間都有一點差異，怠速時才會有柴油引擎那種不均勻的抖動感。
function engineBuffer(c) {
  const sr = c.sampleRate, CYCLES = 4, per = Math.round(sr / 30), len = per * 6 * CYCLES;
  const buf = c.createBuffer(2, len, sr), a = buf.getChannelData(0), b = buf.getChannelData(1);
  const CYL = [1, 0.8, 0.94, 0.74, 0.98, 0.86];
  let seed = 20261;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const tauA = sr * 0.0063, tauB = sr * 0.0028, rise = sr * 0.00045;
  for (let k = 0; k < 6 * CYCLES; k++) {
    const amp = CYL[k % 6] * (0.9 + rnd() * 0.2), start = k * per + Math.round((rnd() - 0.5) * per * 0.06) + len;
    for (let i = 0; i < per * 0.9; i++) {
      const j = (start + i) % len, up = Math.min(1, i / rise);
      a[j] += amp * up * (Math.exp(-i / tauA) - 0.19 * Math.exp(-i / (tauA * 3)));
      b[j] += amp * up * Math.exp(-i / tauB) * (rnd() * 2 - 1) * (0.75 + 0.25 * Math.cos(i / sr * Math.PI * 3400));
    }
  }
  let mean = 0;
  for (let i = 0; i < len; i++) mean += a[i];
  mean /= len;
  for (let i = 0; i < len; i++) a[i] -= mean;
  return buf;
}

// 保留手機喇叭也能播放的中頻，並讓柴油低頻在車外更清楚。
const K_LOW = 0.78, K_MID = 0.98, K_CLAT = 1.06;

export function buildEngine(c, dest, noise) {
  const G = (v, d) => { const g = c.createGain(); g.gain.value = v; if (d) g.connect(d); return g; };
  const F = (type, freq, q, d) => { const f = c.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q; if (d) f.connect(d); return f; };
  // 出口加一個柔性限幅：喀啦聲的尖峰會被壓圓，總音量最大約 0.7，不會破音
  const lim = c.createWaveShaper(), limCurve = new Float32Array(513);
  for (let i = 0; i < 513; i++) limCurve[i] = 0.7 * Math.tanh((i / 256 - 1) * 2.6);
  lim.curve = limCurve;
  lim.connect(dest);
  const out = G(0, G(0.5, lim));
  const hp = F('highpass', 30, 0.7, out);
  const shaper = c.createWaveShaper();
  const curve = new Float32Array(257);
  for (let i = 0; i < 257; i++) curve[i] = Math.tanh((i / 128 - 1) * 1.6);
  shaper.curve = curve;
  shaper.connect(hp);

  const src = c.createBufferSource();
  src.buffer = engineBuffer(c); src.loop = true;
  const sp = c.createChannelSplitter(2);
  src.connect(sp);

  // 低頻：排氣的悶響，加上排氣管在 85 Hz 附近的共鳴
  const low = G(0, shaper), lowLP = F('lowpass', 150, 0.9, low);
  sp.connect(lowLP, 0);
  sp.connect(F('bandpass', 82, 1.6, G(0.8, low)), 0);
  sp.connect(F('bandpass', 128, 1.8, G(0.28, low)), 0);
  // 中頻：引擎本體與變速箱殼的共鳴，油門越深越明顯
  const mid = G(0, shaper);
  for (const [f, q, g] of [[208, 1.4, 1], [385, 1.8, 0.65], [655, 1.8, 0.49], [1020, 1.6, 0.18]]) sp.connect(F('bandpass', f, q, G(g, mid)), 0);
  // 高頻：柴油引擎的喀啦聲（每次點火一小段噪音打在固定的共鳴上）
  const clat = G(0, out);
  for (const [f, q, g] of [[1220, 1.4, 0.8], [2240, 1.35, 1], [3450, 1.3, 0.48]]) sp.connect(F('bandpass', f, q, G(g, clat)), 1);
  // 進氣聲與渦輪
  const air = G(0, out), ns = c.createBufferSource();
  ns.buffer = noise; ns.loop = true;
  ns.connect(F('lowpass', 420, 0.5, air));
  const turboGain = G(0, out), turbo = c.createOscillator();
  turbo.type = 'sine'; turbo.connect(turboGain);
  const turboAir = F('bandpass', 1500, 1.9, turboGain);
  ns.connect(turboAir);
  src.start(); ns.start(); turbo.start();
  return { out, src, low, lowLP, mid, clat, air, turbo, turboAir, turboGain };
}

// set(param, value, 時間常數)：即時播放時用漸變，離線算圖時直接設值
export function setEngine(e, rpm, load, on, set) {
  const alive = rpm > 40 ? 1 : 0, r = clamp(rpm / 2400, 0, 1.2), fire = on ? 1 : 0.3;
  set(e.src.playbackRate, Math.max(0.05, rpm / 600));
  set(e.lowLP.frequency, 100 + rpm * 0.062 + load * 115);
  const comp = 1 / Math.sqrt(Math.max(0.5, rpm / 600));   // 點火越密，每一下要相對小聲一點，音量才不會隨轉速暴增
  set(e.low.gain, K_LOW * comp * fire * (0.7 + 0.8 * load));
  set(e.mid.gain, K_MID * comp * fire * (0.9 + 0.9 * load + 0.4 * r));
  set(e.clat.gain, K_CLAT * comp * fire * (0.8 + 0.9 * load));
  set(e.air.gain, on ? 0.004 + load * r * 0.03 : 0, 0.15);
  const turboHz = 980 + rpm * 0.68 + load * 650;
  set(e.turbo.frequency, turboHz, 0.23);
  set(e.turboAir.frequency, turboHz * 1.25, 0.23);
  set(e.turboGain.gain, on ? load ** 1.5 * clamp((rpm - 850) / 1350, 0, 1) * 0.018 : 0, 0.23);
  set(e.out.gain, alive * (0.6 + 0.4 * load));
}

export function initAudio() {
  if (ctx) return;
  try {
    ctx = new (window.AudioContext || window.webkitAudioContext)();
    master = gainNode(app.muted ? 0 : 0.9, ctx.destination);
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -9;
    limiter.knee.value = 8;
    limiter.ratio.value = 10;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.14;
    limiter.connect(master);
    mix = gainNode(0.88, limiter);
    hornWave = ctx.createPeriodicWave(
      new Float32Array(7), new Float32Array([0, 1, 0.63, 0.31, 0.19, 0.08, 0.04])
    );
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    impacts = {
      latch: impactBuffer([[327, 0.011, 0.86], [790, 0.006, 0.61], [1920, 0.005, 0.34]], [[0, 1], [0.009, 0.42]], 0.47),
      chassis: impactBuffer([[96, 0.019, 1], [185, 0.014, 0.58], [440, 0.009, 0.27]], [[0, 1], [0.013, 0.48]], 0.24),
    };

    // 引擎、路噪、風切都先經過「車廂」這一層：坐在駕駛座時隔著車體，聲音比較悶也比較小；切到車外才聽到完整的引擎聲。
    // 儀表與轉彎蜂鳴有各自的音量控制，倒車蜂鳴經車廂濾波。
    dashGain = gainNode(1, mix);
    cabinGain = gainNode(0.4, mix);
    cabinLP = filter('lowpass', 1500, 0.5, cabinGain);
    turnAlertGain = gainNode(1, mix);
    reverseAlertGain = gainNode(0, cabinLP);
    const engine = buildEngine(ctx, cabinLP, noiseBuf);
    const gearing = gainNode(0, cabinLP), gearTone = ctx.createOscillator();
    gearTone.type = 'sawtooth';
    gearTone.connect(filter('lowpass', 840, 0.65, gearing)); gearTone.start();

    // 路噪、風切
    const roadGain = gainNode(0, cabinLP);
    const roadLP = filter('lowpass', 300, 0.5, roadGain);
    const rolling = noiseSource();
    rolling.connect(roadLP);
    rolling.connect(filter('bandpass', 160, 1.3, gainNode(0.45, roadGain)));
    const windGain = gainNode(0, cabinLP);
    noiseSource().connect(filter('bandpass', 780, 0.45, windGain));
    const wiperGain = gainNode(0, mix);
    rolling.connect(filter('bandpass', 630, 0.7, wiperGain));

    const doorGain = gainNode(0, mix), doorAir = filter('bandpass', 2300, 0.78, doorGain);
    const doorNoise = noiseSource();
    doorNoise.connect(doorAir);
    doorNoise.connect(filter('bandpass', 550, 1.25, gainNode(0.26, doorGain)));

    // 啟動馬達：一直開著的聲源，只有正在發動時才有音量，所以放開發動鈕聲音會馬上停。
    // 低沉的馬達聲加上每秒約 13 下的抖動（馬達帶著引擎一缸一缸壓過去）
    const starterGain = gainNode(0, cabinLP), starterLP = filter('lowpass', 1300, 0.8, starterGain);
    const chop = gainNode(0.6, starterLP), lfo = ctx.createOscillator(), lfoDepth = gainNode(0.4, chop.gain);
    lfo.type = 'sine'; lfo.frequency.value = 13; lfo.connect(lfoDepth); lfo.start();
    const starterMotors = [['triangle', 74, 0.56], ['sawtooth', 172, 0.22]].map(([type, f, v]) => {
      const osc = ctx.createOscillator();
      osc.type = type; osc.frequency.value = f; osc.connect(gainNode(v, chop)); osc.start();
      return osc;
    });

    noiseSource().connect(filter('bandpass', 680, 1.9, gainNode(0.24, chop)));

    // 煞車尖叫聲：低速踩煞車時來令片摩擦的高音。在車外，所以經過「車廂」那一層
    const squealGain = gainNode(0, cabinLP), sq = ctx.createOscillator();
    sq.type = 'sine'; sq.frequency.value = 2150; sq.connect(gainNode(0.55, squealGain)); sq.start();
    noiseSource().connect(filter('bandpass', 2600, 6, gainNode(0.5, squealGain)));

    // 雨聲與濕地輪胎水花聲：經過車廂低通濾波，車內聽見車頂與前擋悶雨聲，開門或切車外時更清亮
    const rainGain = gainNode(0, cabinLP), wetGain = gainNode(0, cabinLP);
    const rainSrc = noiseSource();
    rainSrc.connect(filter('bandpass', 1550, 0.55, gainNode(0.72, rainGain)));
    rainSrc.connect(filter('bandpass', 470, 0.9, gainNode(0.42, rainGain)));
    rainSrc.connect(filter('bandpass', 2450, 0.7, wetGain));

    n = { engine, roadGain, roadLP, windGain, wiperGain, doorGain, doorAir, starterGain, starterMotors, starterChop: lfo, squealGain, squeal: sq, gearing, gearTone, rainGain, wetGain };
  } catch { ctx = null; n = null; }
}

// 暫停或回到選單時把聲音整個停住
export function setAudioPaused(p) {
  if (!ctx) return;
  try { if (p) ctx.suspend(); else ctx.resume(); } catch { /* 非必要 */ }
}

// 每格都會呼叫。目標沒變就不重排；要重排時先清掉現在之後的舊排程。
// 以前每格都直接加一筆 setTargetAtTime，音訊時鐘停住（AudioContext 暫停或尚未啟動）時排程只增不減，
// 瀏覽器處理參數的時間跟著線性增加：第 4 關模擬 5 分鐘後每格從 2 ms 變成 10 ms（手機玩久變卡）
const lastTarget = new WeakMap();
const set = (param, v, tc = 0.04) => {
  const last = lastTarget.get(param);
  if (last && last.v === v && last.tc === tc) return;
  const now = ctx.currentTime;
  param.cancelScheduledValues(now);
  param.setTargetAtTime(v, now, tc);
  if (last) { last.v = v; last.tc = tc; } else lastTarget.set(param, { v, tc });
};
const reverseAlarmOn = () => eng.gear === 'R' && eng.on;

export function updateAudio(dt) {
  if (!n) return;
  set(master.gain, app.muted ? 0 : 0.9, 0.05);
  if (app.muted && horn) setHorn(false);
  const inside = app.camMode === 0;
  set(cabinLP.frequency, inside ? (app.school ? 1900 : 1450) : 9000, 0.15);
  set(cabinGain.gain, inside ? 0.4 : 0.7, 0.15);
  set(dashGain.gain, inside ? 1 : 0.48, 0.15);
  const load = eng.on ? clamp(eng.thr * 0.72 + Math.max(0, eng.tq) * 0.32, 0, 1) : 0;
  setEngine(n.engine, eng.rpm, load, eng.on, set);
  const cranking = eng.crank > 0;
  const starterSpeed = clamp(eng.rpm / 260, 0.3, 1.1);
  set(n.starterGain.gain, cranking ? 0.21 : 0, 0.015);
  if (cranking) {
    set(n.starterMotors[0].frequency, 62 + starterSpeed * 45);
    set(n.starterMotors[1].frequency, 145 + starterSpeed * 86);
    set(n.starterChop.frequency, 5 + starterSpeed * 11);
  }
  const v = Math.abs(bus.v);
  const squeal = clamp((bus.brakeP - 0.27) / 0.55, 0, 1)
    * clamp((v - 0.25) / 0.85, 0, 1) * clamp((4.5 - v) / 2.5, 0, 1);
  if (squeal > 0) set(n.squeal.frequency, 1910 + v * 110 + Math.sin(ctx.currentTime * 19) * 34, 0.06);
  set(n.squealGain.gain, squeal * 0.024, 0.08);
  const inGear = eng.gear !== 'N' && eng.clutch < 0.72;
  if (inGear) set(n.gearTone.frequency, 148 + v * 18 + eng.rpm * (eng.gear === 'R' ? 0.15 : 0.07), 0.09);
  set(n.gearing.gain, inGear ? clamp(v / 5, 0, 1) * (eng.gear === 'R' ? 0.021 : 0.007) : 0, 0.09);
  set(n.roadGain.gain, clamp(v / 18, 0, 1) ** 0.85 * 0.085, 0.1);
  set(n.roadLP.frequency, 120 + v * 28, 0.1);
  set(n.windGain.gain, clamp(v / 25, 0, 1) ** 2 * 0.061, 0.1);
  const sweep = bus.wiper || bus.wiperT > 0 ? Math.abs(Math.sin(bus.wiperT * 2 * Math.PI)) : 0;
  set(n.wiperGain.gain, sweep * (inside ? 0.032 : 0.016), 0.055);
  const raining = app.weather === 'rain';
  set(n.rainGain.gain, raining ? 0.072 * (inside ? 0.85 + 0.3 * bus.doorT : 1.15) : 0, 0.18);
  set(n.wetGain.gain, raining ? clamp(v / 16, 0, 1) ** 0.9 * 0.068 : 0, 0.12);

  const doorTravel = bus.doors ? bus.doorT : 1 - bus.doorT;
  const airFlow = doorTravel < 1 ? 0.54 + 0.46 * Math.sin(Math.PI * doorTravel) : 0;
  set(n.doorAir.frequency, (bus.doors ? 3200 : 2800) - doorTravel * 1450, 0.035);
  set(n.doorGain.gain, airFlow * (bus.doors ? 0.23 : 0.26) * (inside ? 0.82 : 1), 0.027);

  // 氣壓系統打滿氣後，空氣乾燥器每隔一陣子會「噗嘶」排一次氣
  if (eng.on) { purgeT -= dt; if (purgeT <= 0) { purgeT = 35 + Math.random() * 50; sfx.purge(); } }

  // 掛入或退出倒車時淡出另一組蜂鳴，連已經開始的那聲也一起切換。
  const reversing = reverseAlarmOn();
  // 倒車警報裝在車外、朝外響，駕駛座聽到的再減半（2026-12-05 使用者：車內太大聲）
  const toggled = reversing !== (beepT !== null);
  if (toggled) set(turnAlertGain.gain, reversing ? 0 : 1, 0.004);
  set(reverseAlertGain.gain, reversing ? (inside ? 0.5 : 1) : 0, toggled ? 0.004 : 0.1);
  if (reversing) {
    beepT = beepT === null ? 0 : beepT - dt;
    if (beepT <= 1e-8) {
      beepT += SIGNAL_PERIOD;
      tone('triangle', WARNING_HZ, WARNING_HZ, ALERT_BEEP_DURATION, 0.25, { dest: reverseAlertGain, attack: 0.014, hold: 0.14 });
      tone('sine', WARNING_HZ * 2, WARNING_HZ * 2, ALERT_BEEP_DURATION - 0.02, 0.0325, { dest: reverseAlertGain, attack: 0.016, hold: 0.12 });
    }
  } else beepT = null;
}

function tone(type, f0, f1, len, vol, { delay = 0, attack = 0.012, hold = 0, dest = mix } = {}) {
  if (!ctx || app.muted) return;
  const o = ctx.createOscillator(), g = ctx.createGain(), t = ctx.currentTime + delay;
  o.type = type;
  o.frequency.setValueAtTime(f0, t);
  o.frequency.exponentialRampToValueAtTime(f1, t + len);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + attack);
  if (hold > 0) g.gain.setValueAtTime(vol, t + attack + hold);
  g.gain.exponentialRampToValueAtTime(0.0001, t + len);
  o.connect(g).connect(dest);
  o.start(t); o.stop(t + len + 0.05);
}
function burst(filterType, freq, len, vol, { delay = 0, attack = 0.016, endFreq = freq, q = 0.6, dest = mix } = {}) {
  if (!ctx || app.muted) return;
  const s = ctx.createBufferSource(), g = ctx.createGain(), t = ctx.currentTime + delay;
  s.buffer = noiseBuf;
  const f = filter(filterType, freq, q, g);
  f.frequency.setValueAtTime(freq, t);
  if (endFreq !== freq) f.frequency.exponentialRampToValueAtTime(endFreq, t + len);
  s.connect(f);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + len);
  g.connect(dest);
  s.start(t, Math.random()); s.stop(t + len + 0.05);
}

// 雙音氣喇叭先升壓再穩定，放開後留一小段氣音尾巴。
let horn = null;
export function setHorn(on) {
  if (!ctx || app.muted) on = false;
  if (on && !horn) {
    const g = gainNode(0, cabinLP), lp = filter('lowpass', 2200, 0.7, g), now = ctx.currentTime;
    const oscs = [247, 311].map((f, k) => {
      const o = ctx.createOscillator();
      o.setPeriodicWave(hornWave);
      o.frequency.setValueAtTime(f * 0.96, now);
      o.frequency.exponentialRampToValueAtTime(f, now + 0.08);
      o.connect(gainNode(k ? 0.63 : 1, lp));
      o.start();
      return o;
    });
    g.gain.setTargetAtTime(0.44, now, 0.021);
    burst('bandpass', 890, 0.12, 0.055, { dest: cabinLP, endFreq: 1380 });
    horn = { g, oscs };
  } else if (!on && horn) {
    const h = horn, now = ctx.currentTime;
    horn = null;
    h.g.gain.setTargetAtTime(0, now, 0.04);
    h.oscs.forEach((o) => o.stop(now + 0.3));
  }
}

export const sfx = {
  air(len = 0.45, vol = 0.14) {
    burst('bandpass', 1240, len, vol * 2.4, { attack: 0.009, endFreq: 620, dest: cabinLP });
    burst('highpass', 2250, len * 0.82, vol * 1.3, { attack: 0.006, endFreq: 1000, dest: cabinLP });
  },
  parkingBrake(on) {
    playImpact('latch', on ? 0.105 : 0.075, on ? 1.12 : 1.3, 0, dashGain);
    if (on) {
      // 拉起時，排氣閥先快速洩壓，再留下較低頻的短氣流。
      burst('highpass', 2100, 0.14, 0.22, { delay: 0.008, attack: 0.004, endFreq: 1400, dest: cabinLP });
      burst('bandpass', 1320, 0.36, 0.43, { delay: 0.012, attack: 0.011, endFreq: 690, q: 0.55, dest: cabinLP });
    } else {
      // 放開時空氣充進氣室，車內只聽到閥門動作和一小段較悶的氣流。
      const fill = app.camMode === 0 ? 0.11 : 0.05;
      burst('bandpass', 820, 0.13, fill, { delay: 0.016, attack: 0.023, endFreq: 510, q: 0.8, dest: cabinLP });
    }
  },
  shift() {
    playImpact('latch', 0.045, 0.85, 0, dashGain);
  },
  bell() {
    tone('sine', 1046, 1046, 0.40, 0.21, { attack: 0.005, dest: dashGain });
    tone('sine', 2170, 2170, 0.17, 0.073, { attack: 0.004, dest: dashGain });
    tone('sine', 784, 784, 0.49, 0.19, { delay: 0.23, attack: 0.006, dest: dashGain });
  },
  wiper() {
    burst('bandpass', 550, 0.093, 0.11, { endFreq: 310, attack: 0.023 });
    playImpact('latch', 0.085, 0.72, 0.048, dashGain);
  },
  purge() {
    burst('highpass', 3150, 0.17, 0.42, { attack: 0.003, endFreq: 1600, dest: cabinLP });
    burst('bandpass', 1770, 0.62, 0.36, { attack: 0.012, endFreq: 794, dest: cabinLP });
    burst('bandpass', 650, 0.14, 0.17, { delay: 0.055, endFreq: 390, dest: cabinLP });
  },
  // 車外轉彎警報跟方向燈同步。車內聽到經車廂衰減的蜂鳴。
  tick(on) {
    if (!on || reverseAlarmOn()) return;
    const gain = app.camMode === 0 ? 0.12 : 0.5;   // 駕駛座：儀表旁的蜂鳴器，聽得到但不刺耳（#15：車內外都再減半）
    tone('triangle', TURN_ALERT_HZ, TURN_ALERT_HZ, ALERT_BEEP_DURATION, 0.44 * gain, {
      attack: 0.008, hold: 0.16, dest: turnAlertGain,
    });
    tone('sine', TURN_ALERT_HZ * 2, TURN_ALERT_HZ * 2, ALERT_BEEP_DURATION - 0.02, 0.052 * gain, {
      attack: 0.009, hold: 0.14, dest: turnAlertGain,
    });
  },
  thump(vol = 0.3) {
    playImpact('chassis', vol * 1.18);
    burst('lowpass', 350, 0.21, vol * 1.06, { attack: 0.005, endFreq: 95 });
    burst('bandpass', 590, 0.091, vol * 0.41, { attack: 0.005, endFreq: 310 });
  },
  doorStart(opening) {
    playImpact('latch', opening ? 0.14 : 0.17, opening ? 1.32 : 1.19);
    burst('highpass', 2550, 0.12, opening ? 0.23 : 0.16, { attack: 0.004, endFreq: 1600 });
  },
  doorStop(opening) {
    playImpact('chassis', opening ? 0.14 : 0.33, opening ? 1.55 : 1.24);
    if (!opening) playImpact('latch', 0.13, 0.85, 0.018);
  },
};