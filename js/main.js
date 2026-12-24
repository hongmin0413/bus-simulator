// 進入點：關卡選單、暫停選單、主迴圈
import { $, DEPOT, dims, clamp } from './config.js';
import * as net from './roadnet.js';
import { bus, bg, eng, game, zone, input, tilt, app, placeBusAt, refreshGrid, ORBIT0, emptyStats } from './state.js';
import { renderer, scene, camera, updateLights, updateFigs, beam, stops, route, buildRoute, setCityVisible, setRouteLines, OBSTACLES, applyEnvironment } from './world.js';
import { school, resetSchool, updateSchool, setSchoolVisible, prepareSchoolScene, applySchoolEnv, START, OX, OZ } from './school.js';
import { updateBus, syncBusMesh, setBusModel, setBusSign, setupDepot, resetBusContacts, buildNextBus, buildOtherBuses } from './bus.js';
import { setGear, shift, startEngine } from './engine.js';
import { cars, resetTraffic, updateCars, serializeTrafficForWorker, applyTrafficSnapshot, extrapolateTraffic, trafficTrace } from './traffic.js';
import { setNextStop, updateService, toggleDoors } from './service.js';
import { updateHud, resetHud, stopVoice } from './hud.js';
import { resetRules } from './rules.js';
import { layout, render, invalidateMirrors, renderTime } from './view.js';
import { initAudio, updateAudio, setAudioPaused, setHorn } from './audio.js';
import { enableTilt, updateKeys, resetDrivingInput } from './input.js';
import { toggleHand, setSignal, toggleHazard } from './signals.js';
import { LEVELS, levelButtons, showLevelPage } from './levels.js';
import { peds, resetPeds, updatePeds, serializePedsForWorker, applyPedSnapshot, extrapolatePeds } from './peds.js';
import { initSimWorkerWorld, syncSimWorkerLevel, markSimWorkerDirty, isSimWorkerDirty, isSimWorkerActive, consumeSimWorkerSnapshot, stepSimWorker } from './sim-bridge.js';
import { perf } from './perf.js';

// ───────── 紀錄與設定（存在這支手機的瀏覽器裡）─────────
const store = {
  get(key, def) { try { return JSON.parse(localStorage.getItem(key)) ?? def; } catch { return def; } },
  set(key, v) { try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* 存不了就算了 */ } },
};
const bestKey = 'bus-best3';
const best = store.get(bestKey, {});
// 清除舊版共用紀錄，新版只讀取依駕駛模式分流的紀錄。
try {
  localStorage.removeItem('bus-best');
  localStorage.removeItem('bus-best2');
} catch { /* 瀏覽器可能禁止存取 */ }
const recordModes = [['manual', '個人'], ['fsd', 'FSD']];
app.sens = [0, 1, 2].includes(store.get('bus-sens', 1)) ? store.get('bus-sens', 1) : 1;
app.quality = [0, 1, 2].includes(store.get('bus-quality', 2)) ? store.get('bus-quality', 2) : 2;
// 每秒最多 60 格、解析度上限 1.5 倍：很多手機螢幕是 90／120 Hz，不限制的話顯示晶片會一直全速運轉、發燙
// 2026-12-04 效能：暫停、選單畫面每秒只畫 10 格（解析度曾試降到 1.25，使用者要求維持 1.5）
const FPS = 60, IDLE_FPS = 10;
app.muted = store.get('bus-muted', false) === true;
const stars = (n) => '★'.repeat(n) + '☆'.repeat(3 - n);

// ───────── 關卡 ─────────
// 載入關卡：重建路線與車流，所有狀態歸零
// background：選單背後的場景。被半透明選單蓋住，不產生車流與行人，點關卡時才依關卡產生（以前會先產生一份、點關卡再整份重做）
setRouteLines();   // 站牌上寫會停這一站的各關路線
function setEnvironment(tod = 'day', weather = 'clear') {
  app.tod = app.school ? 'day' : (['day', 'dusk', 'night'].includes(tod) ? tod : 'day');
  app.weather = weather === 'rain' ? 'rain' : 'clear';
  const tint = applyEnvironment(app.tod, app.weather, app.school);
  applySchoolEnv(tint);
  syncBusMesh();
  invalidateMirrors();
}

function loadLevel(n, background = false, env = null) {
  const L = LEVELS[n], crowd = background ? { ...L, cars: 0, scooters: 0, parked: 0, peds: 0 } : L;
  app.level = n;
  app.school = !!L.school;
  app.free = !!L.free;
  app.tod = app.school ? 'day' : (['day', 'dusk', 'night'].includes(env?.tod) ? env.tod : 'day');
  app.weather = env?.weather === 'rain' ? 'rain' : 'clear';
  $('stats').hidden = app.free;
  app.fsdEnabled = !!L.fsdEnabled;
  app.usedFsd = false;
  setBusModel(app.school);
  if (!L.school) setBusSign(L.free ? '不載客' : L.line + ' ' + L.names[0] + '－' + L.names.at(-1));   // 路線牌：路線號碼用 levels.js 的 line（3-1、3-2、3-3 是 31、32、33），起訖站就是這一關第一站與最後一站；自由駕駛不載客
  setCityVisible(!app.school);
  setSchoolVisible(app.school);
  const envTint = applyEnvironment(app.tod, app.weather, app.school);
  applySchoolEnv(envTint);
  buildRoute(L);
  Object.assign(game, { score: 0, serviced: new Set(), served: 0, onboard: [], service: null, timeMul: L.timeMul, lapDone: false, failPop: false, started: false, final: false, finalT: 0, stats: emptyStats(stops.length) });
  Object.assign(bus, { doors: false, doorT: 0, jolt: 0, harsh: 0, drivePitch: 0, roll: 0, brakeP: 0, headlights: 0, wiper: false, wiperT: 0, wetGlass: 0, steerFrac: 0, hand: true, signal: null, hazard: false, blink: false });
  Object.assign(eng, { clutch: 0, rpm: 0, on: false, thr: 0, crank: 0, lug: 0, buck: 0, buckV: 0, buckDv: 0, push: 0, lead: 0, wheelDa: 0, grip: 0, tq: 0, stalls: 0 });   // 開場引擎是熄火的，要踩離合器按「發動」
  resetDrivingInput();
  // 起點：路線第一個路口往東 24 公尺、貼著路緣
  if (app.school) {
    // 駕訓班：停在起點框裡，車頭朝南
    Object.assign(bus, { x: OX + START.x, z: OZ + START.z, h: START.h, v: 0, steer: 0 });
    refreshGrid();
    resetSchool();
  } else {
    placeBusAt(DEPOT.cx, DEPOT.cz, DEPOT.h);   // 一般關卡從總站出發：在中間那格，車頭朝北（朝馬路）
    { const w = DEPOT.w(DEPOT.cx, DEPOT.cz); bus.h = DEPOT.th() + DEPOT.h; bus.x = w[0] - Math.sin(bus.h) * dims.mid; bus.z = w[1] - Math.cos(bus.h) * dims.mid; refreshGrid(); }   // 總站是不跟著城市彎的長方形，車要跟車位線完全對齊
  }
  Object.assign(zone, { inZone: false, along: 0, lat: 0, dist: 0 });   // 上一關停在站牌的停靠區裡結束時，這個旗標會留著；進駕訓班開車門就被扣「進站未打方向燈」（使用者）
  app.fsdPause = false; app.fsdRunning = false; Object.assign(app.reach, { hand: null, key: null, t: 0, hold: false });
  window.__sim?.ap?.resetFsd?.();   // 自動駕駛的暫停存檔與狀態也要清掉，不然上一次留下來的存檔會讓 FSD 從錯的階段開始
  resetRules(); resetBusContacts();
  resetPeds(0);
  resetTraffic(crowd);
  setupDepot(!app.school);   // 總站左右兩格的公車（resetTraffic 會清掉所有車，所以每次載入關卡後才放）
  resetPeds(crowd.peds, L.range);
  if (!app.school) setNextStop(0);
  if (app.free) beam.visible = false;   // 自由駕駛沒有站：光柱不出現（車內顯示在 setNextStop 清掉）
  setGear('N');
  syncBusMesh();
  resetHud();
  invalidateMirrors();
  initSimWorkerWorld(OBSTACLES, (buf) => {
    const detail = perf?.measuring;
    let t = detail ? performance.now() : 0;
    applyTrafficSnapshot(buf);
    if (detail) t = perf.mark('vehiclesIncludingVisuals', t);
    applyPedSnapshot(buf);
    if (detail) perf.mark('pedestriansIncludingVisuals', t);
  });
  resyncSimWorker(background);
}

function renderRecords(box, n) {
  const button = levelButtons[n], level = LEVELS[n], id = button.dataset.level;
  box.replaceChildren();
  for (const [mode, label] of recordModes) {
    if (level.free) break;   // 自由駕駛沒有結束，不記分
    if (mode === 'fsd' && !level.fsdEnabled) continue;
    const rec = best[id]?.[mode];
    const row = document.createElement('span');
    row.className = 'record-line';
    const heading = document.createElement('span');
    heading.textContent = label;
    row.append(heading, `：${rec ? `最佳 ${rec.score} 分` : '尚未完成'}`);
    if (rec && !level.school && !level.free) {   // 星星另外包一層，窄螢幕可縮小，跟分數留在同一行
      const star = document.createElement('span');
      star.className = 'record-stars';
      star.textContent = stars(rec.stars);
      row.append(' ', star);
    }
    box.append(row);
  }
}

function updateLevelRecords() {
  levelButtons.forEach((button, n) => renderRecords(button.querySelector('.level-record'), n));
}

function saveBest(score, count) {
  const id = levelButtons[app.level].dataset.level;
  const mode = app.usedFsd ? 'fsd' : 'manual';
  const records = best[id] ??= {};
  if (records[mode] && score <= records[mode].score) return false;
  records[mode] = { score, stars: count };
  store.set(bestKey, best);
  return true;
}

function resyncSimWorker(background = false) {
  const L = LEVELS[app.level];
  const initBus = new Float32Array([bus.x, bus.z, bus.h, bus.v, bus.y, bus.pitch, bg.x, bg.z, bg.fx, bg.fz, bus.signal === 'L' ? 1 : bus.signal === 'R' ? 2 : 0, app.time, 0, 0, dims.zr, dims.zf]);
  if (!background && !app.school) syncSimWorkerLevel(false, L?.range ?? 220, serializeTrafficForWorker(), serializePedsForWorker(), initBus);
  else syncSimWorkerLevel(true, 220, [], [], initBus);
}
let tiltReady = false, wasFull = false, wantFull = true;
const canFull = !!document.documentElement.requestFullscreen && document.fullscreenEnabled !== false;
document.documentElement.classList.toggle('nofs', !canFull);
// 沒有觸控螢幕的裝置不會有傾斜感應，「校正」按鈕就不顯示
document.documentElement.classList.toggle('notouch', !(navigator.maxTouchPoints > 0));
// 從主畫面圖示開啟（manifest 的 display）時本來就沒有網址列，不用再要求全螢幕
const isPwa = () => matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches;
// 只在進關與按全螢幕鈕時呼叫：Android 每次進全螢幕都會跳「從頂端向下拖曳」提示，行駛中跳出來會吃掉煞車
async function goFull() {
  if (!canFull) return;
  try { if (!document.fullscreenElement && !isPwa()) await document.documentElement.requestFullscreen({ navigationUI: 'hide' }); } catch { /* 非必要 */ }
  await holdScreen();
  layout();
  setTimeout(layout, 400); // 進入全螢幕、轉向後版面會再變一次
}
// 鎖橫向、螢幕不熄滅（切到背景後會失效，回來要重新要求）
async function holdScreen() {
  if (!canFull) return;
  try { await screen.orientation.lock('landscape'); } catch { /* 非必要 */ }
  try { await navigator.wakeLock.request('screen'); } catch { /* 非必要 */ }
}

let startId = 0, levelLoading = false;
async function startLevel(n, env = null) {
  if (levelLoading) return;   // 載入中再點按鈕不重複進關（含等傾斜權限的時候）
  levelLoading = true;
  initAudio();
  const tiltPermission = tiltReady ? null : enableTilt();
  tiltReady = true;
  if (wantFull) goFull();   // 內嵌瀏覽器可能一直不回覆全螢幕請求，不能擋住進關
  await tiltPermission;
  // 進關要建車流、行人（第一次進駕訓班還要建場地），手機上要一兩秒：先蓋上「載入中…」並等畫面畫出來，不然看起來像當掉
  const cover = $('levelLoading');
  cover.textContent = '載入中…';
  cover.hidden = false;
  try {
    await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));
    perf?.loadBegin();
    startLoop();   // 選單一出現就點關卡時，背景可能還沒開始畫
    buildOtherBuses();
    if (LEVELS[n].school) prepareSchoolScene();
    loadLevel(n, false, env);
    // 進關時預編譯場景著色器並觸發 uniform 解析（背景預熱已完成該模式時略過重複同步編譯）。
    if (!compiledModes.has(app.school)) {
      renderer.compile(scene, camera);
      for (const p of renderer.info.programs) p.getUniforms();
      compiledModes.add(app.school);
    }
    perf?.loadEnd(n);
    cover.hidden = true;
  } catch (error) {
    cover.textContent = '關卡載入失敗，請重新整理';   // 留著遮罩，不讓玩家進到建一半的關卡
    console.error(error);
    return;
  } finally { levelLoading = false; }
  // 每次開始（含重新開始）都回到駕駛座視角，車外視角也回到正後方
  app.camMode = 0; app.look = app.lookV = 0;
  Object.assign(app.orbit, ORBIT0);
  $('levelCancel').hidden = true;
  $('start').classList.add('hide');
  $('menu').hidden = true;
  $('hud').hidden = false;
  $('fsdBtn').hidden = !app.fsdEnabled;
  $('fsdBtn').classList.remove('on'); $('fsdSpd').hidden = true;
  layout();   // 後照鏡的位置要在 HUD 顯示之後重算（HUD 隱藏時量到的大小是 0，鏡子會被關掉）
  tilt.needCal = true;   // 以現在拿手機的角度當作方向盤正中（一開始車是停著、方向盤本來就是正的）
  tilt.autoCal = true;   // 之後一直校正到玩家第一次踩踏板或車子動了為止（bus.js 關掉）
  const id = ++startId;
  for (const ms of [250, 700, 1300, 2200]) setTimeout(() => { if (id === startId && tilt.autoCal) tilt.needCal = true; }, ms);   // 進關卡、重新開始都要自動校正：按按鈕的當下手機還在動、全螢幕與轉向鎖定也要時間才穩定，所以車還沒動之前在 0.25～2.2 秒內重複校正幾次（使用者：重新開始好像沒校正）   // 全螢幕與轉向鎖定要一點時間才穩定，穩定後再校正一次
  app.paused = false;
  app.running = true;
  setAudioPaused(false);
  resetFrameClock();
}

// ───────── 暫停與結算選單 ─────────
function openMenu(mode, cont = false) {
  if (!app.running) return;
  app.paused = true;
  stopVoice();
  setHorn(false);
  setAudioPaused(true);
  resetDrivingInput(app.fsdRunning);
  const result = mode === 'result';
  $('menuCard').classList.toggle('result', result && !app.school);
  $('menuTitle').textContent = !result ? '暫停' : !app.school ? `${LEVELS[app.level].name} · 完成一圈！` : school.score >= 70 ? '考驗及格' : '考驗不及格';
  $('mResume').hidden = result && !cont;   // 駕訓班低於 70 分先跳出的結算多一個「繼續」
  const group = LEVELS[app.level].group;
  const hasNext = result && !!group && LEVELS[app.level + 1]?.group === group;
  $('mNext').hidden = !hasNext;
  $('mRestart').classList.toggle('main', result && !hasNext);
  $('mResume').classList.toggle('main', !result);
  $('result').hidden = !result;
  syncFullscreenIcon();
  $('menu').hidden = false;
}
function closeMenu() {
  $('menu').hidden = true;
  app.paused = false;
  // 手機暫停回來：方向盤先回正，等收到新的傾斜資料就以當下拿手機的角度重新校正，再慢慢接回傾斜轉向（2026-12-08 #11 追蹤項 06：暫停回來方向偏掉）。
  // 不重新要求感應器權限（enableTilt 只在第一次進關卡叫）、不重設車子
  if (tilt.active) { tilt.wait = 1e-6; tilt.ease = 0; tilt.val = 0; }
  setAudioPaused(false);
  resetFrameClock();
  if (wantFull) holdScreen();   // 不重進全螢幕，要的話按全螢幕鈕
}
function addResRow(box, label, val, cls = '') {
  const row = document.createElement('div');
  row.className = 'resRow' + (cls ? ' ' + cls : '');
  const l = document.createElement('span');
  l.className = 'lbl';
  l.textContent = label;
  const v = document.createElement('span');
  v.className = 'val' + (cls === 'good' || cls === 'bad' ? ' ' + cls : '');
  v.textContent = val;
  row.append(l, v);
  box.appendChild(row);
}
function fmtTime(sec) {
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
function showResult(cont = false) {
  const L = LEVELS[app.level], earned = game.score, st = game.stats;
  const modeLabel = app.usedFsd ? 'FSD' : '個人';
  $('resList').textContent = '';
  $('resGrid').hidden = $('resTotal').hidden = app.school;
  if (app.school) {
    // 駕訓班：100 分起算，70 分及格。90 分以上三顆星、及格兩顆星
    const sc = Math.max(0, school.score), n = sc >= 90 ? 3 : sc >= 70 ? 2 : 1;
    const record = !cont && saveBest(sc, n);
    renderRecords($('resRecords'), app.level);
    const t = Math.round(school.time);
    $('resStars').textContent = '';   // 駕訓班只看考驗分數，不顯示星星
    $('resText').style.cssText = 'font-size:20px;font-weight:700;white-space:pre-line';
    $('resText').textContent = `${sc} 分（70 分及格）
用時 ${fmtTime(t)}　${modeLabel}${record ? '新紀錄！' : ''}`;
    const rows = school.log.length ? school.log.map((it) => `${it.text}　−${it.n}`) : ['沒有任何扣分'];
    for (const row of rows) { const li = document.createElement('li'); li.textContent = row; $('resList').appendChild(li); }
    openMenu('result', cont);
    return;
  }
  const n = earned >= L.goal ? 3 : earned >= L.goal * 0.6 ? 2 : earned > 0 ? 1 : 0;
  const record = saveBest(earned, n);
  renderRecords($('resRecords'), app.level);
  $('resStars').textContent = stars(n);
  $('resText').style.cssText = '';
  $('resTotal').textContent = `${earned >= 0 ? '' : '−'}${Math.abs(earned)} 分`;
  $('resTotal').classList.toggle('neg', earned < 0);
  $('resText').textContent = `三星目標 ${L.goal} 分　${modeLabel}${record ? '新紀錄！' : ''}`;

  const ops = $('resOps');
  ops.textContent = '';
  addResRow(ops, '行駛時間', fmtTime(st.time));
  addResRow(ops, '載客人數', `${st.boarded} 人`);
  addResRow(ops, '載客服務', `+${st.passengerPoints} 分`, 'good');
  addResRow(ops, `準點到站（${st.onTime}/${st.stopsTotal}）`, `+${st.onTime * 30} 分`, st.onTime ? 'good' : '');
  addResRow(ops, `完美停靠（${st.perfect}/${st.stopsTotal}）`, `+${st.perfect * 20} 分`, st.perfect ? 'good' : '');
  addResRow(ops, '完成一圈', `+${st.lapBonus} 分`, 'good');
  addResRow(ops, '熄火次數', `${eng.stalls} 次`, eng.stalls ? 'bad' : 'good');

  const pen = $('resPenalties');
  pen.textContent = '';
  const items = Object.entries(st.penalties).sort((a, b) => b[1].amount - a[1].amount);
  if (!items.length) {
    const clean = document.createElement('div');
    clean.className = 'resClean';
    clean.textContent = '零違規，安全駕駛！';
    pen.appendChild(clean);
  } else {
    for (const [label, info] of items) {
      addResRow(pen, `${label} ×${info.count}`, `−${info.amount} 分`, 'bad');
    }
    addResRow(pen, '扣分合計', `−${st.penaltyTotal} 分`, 'sub bad');
  }
  openMenu('result');
}

// ───────── 環境條件選單（點關卡卡片或結算「下一關」時跳出，每次預設白天＋晴天；駕訓班僅白天＋晴／雨）─────────
const envDialog = $('envDialog');
let pendingEnvLevel = 0, pendingTod = 'day', pendingWeather = 'clear';
function syncEnvTabs() {
  for (const b of envDialog.querySelectorAll('[data-tod]')) {
    b.setAttribute('aria-checked', b.dataset.tod === pendingTod);
  }
  for (const b of envDialog.querySelectorAll('[data-weather]')) {
    b.setAttribute('aria-checked', b.dataset.weather === pendingWeather);
  }
}
function openEnvDialog(n) {
  if (levelLoading) return;
  pendingEnvLevel = n;
  pendingTod = 'day';
  pendingWeather = 'clear';
  const L = LEVELS[n], isSchool = !!L.school;
  $('envTitle').textContent = `${L.name} · 環境條件`;
  for (const b of envDialog.querySelectorAll('[data-tod]')) {
    if (b.dataset.tod !== 'day') b.hidden = isSchool;
  }
  syncEnvTabs();
  envDialog.showModal();
}
for (const b of envDialog.querySelectorAll('[data-tod]')) {
  b.addEventListener('click', () => { pendingTod = b.dataset.tod; syncEnvTabs(); });
}
for (const b of envDialog.querySelectorAll('[data-weather]')) {
  b.addEventListener('click', () => { pendingWeather = b.dataset.weather; syncEnvTabs(); });
}
$('envCancel').addEventListener('click', () => envDialog.close());
envDialog.addEventListener('click', (e) => { if (e.target === envDialog) envDialog.close(); });
$('envStart').addEventListener('click', () => {
  const n = pendingEnvLevel, env = { tod: pendingTod, weather: pendingWeather };
  envDialog.close();
  startLevel(n, env);
});

$('pauseBtn').addEventListener('click', () => openMenu('pause'));
$('mResume').addEventListener('click', closeMenu);
$('mNext').addEventListener('click', () => openEnvDialog(app.level + 1));
$('mRestart').addEventListener('click', () => startLevel(app.level, { tod: app.tod, weather: app.weather }));
// 從暫停選單去選關卡：遊戲維持暫停，選了才真的換；按取消就回到原本的選單，進度不變
$('mLevels').addEventListener('click', () => {
  $('menu').hidden = true;
  $('hud').hidden = true;
  updateLevelRecords();
  showLevelPage(LEVELS[app.level].group);   // 回到目前這一關所在的那一頁
  // 從結算選單來的，取消回到結算畫面（按錯時成績還看得到）
  $('levelCancel').textContent = $('result').hidden ? '取消，回到暫停選單' : '取消，回到結算畫面';
  $('levelCancel').hidden = false;
  $('start').classList.remove('hide');
});
$('levelCancel').addEventListener('click', () => {
  $('start').classList.add('hide');
  $('levelCancel').hidden = true;
  $('hud').hidden = false;
  $('menu').hidden = false;
  layout();
});
const settings = {
  quality: { get: () => app.quality, set(v) { app.quality = v; store.set('bus-quality', v); updateFigs(); layout(); } },
  sens: { get: () => app.sens, set(v) { app.sens = v; store.set('bus-sens', v); } },
  sound: { get: () => app.muted ? 0 : 1, set(v) { app.muted = !v; store.set('bus-muted', app.muted); } },
};
const settingTabs = (name) => document.querySelectorAll(`[data-set="${name}"] button`);
function showSetting(name) {
  const value = settings[name].get();
  for (const b of settingTabs(name)) b.setAttribute('aria-checked', +b.dataset.v === value);
}
for (const name in settings) for (const b of settingTabs(name)) b.addEventListener('click', () => { settings[name].set(+b.dataset.v); showSetting(name); });
function syncFullscreenIcon() {
  const on = !!document.fullscreenElement, text = on ? '退出全螢幕' : '進入全螢幕';
  for (const b of document.querySelectorAll('.fsToggle')) {
    b.title = text; b.setAttribute('aria-label', text);
    b.querySelector('use').setAttribute('href', on ? '#icon-exit-fullscreen' : '#icon-fullscreen');
  }
}
function toggleFull() {
  if (document.fullscreenElement) { wantFull = false; document.exitFullscreen().catch(() => {}); }
  else { wantFull = true; goFull(); }
}
document.querySelectorAll('.fsToggle').forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); toggleFull(); }));
document.querySelectorAll('.settingsBtn').forEach((button) => button.addEventListener('click', () => {
  for (const name in settings) showSetting(name);
  $('settings').showModal();
}));
addEventListener('keydown', (e) => {
  if ($('settings').open || e.code !== 'KeyP' || e.repeat || !app.running || !$('start').classList.contains('hide') || !$('result').hidden) return;
  if (app.paused) closeMenu(); else openMenu('pause');
});
// 退出全螢幕或切到別的 App 時自動暫停；按「繼續」不會再進全螢幕（提示會吃掉煞車），要按全螢幕鈕
document.addEventListener('fullscreenchange', () => {
  const on = !!document.fullscreenElement;
  syncFullscreenIcon();
  layout();
  if (on) wasFull = true;
  else if (wasFull && wantFull && app.running && !app.paused) openMenu('pause');   // 不是自己按鈕退出的（例如按返回鍵）才暫停
});
document.addEventListener('visibilitychange', () => { if (document.hidden && app.running && !app.paused) openMenu('pause'); });

// ───────── 主迴圈 ─────────
function tick(dt) {
  app.time += dt;
  game.stats.time += dt;
  updateKeys(dt);
  updateBus(dt);
  if (app.school) updateSchool(dt);
  else updateService(dt);
}
// 遠處車流合併最多三步。近車、行人與公車在每次碰撞查詢前都已完成上一步。
function simulateSteps(count, stopAtResult) {
  const detail = perf?.measuring;
  for (let i = 0; i < count;) {
    const batch = Math.min(3, count - i);
    for (let j = 1; j <= batch; j++) {
      let t = detail ? performance.now() : 0;
      tick(SIM_STEP);
      if (detail) t = perf.mark('busRulesService', t);
      const stop = stopAtResult && (game.lapDone || game.failPop);
      if (!app.school) {
        const farDt = j === batch || stop ? j * SIM_STEP : 0;
        updateCars(SIM_STEP, farDt, j === 1);
        if (detail) t = perf.mark('vehiclesIncludingVisuals', t);
        updatePeds(SIM_STEP, farDt, j === 1);
        if (detail) perf.mark('pedestriansIncludingVisuals', t);
      }
      i++;
      if (stop) return i;
    }
  }
  return count;
}

function advanceFrame(elapsed, useWorker = false) {
  if (!app.running || app.paused || app.fsdRunning) { simTime = 0; return; }
  const want = simTime + elapsed;
  simTime = Math.min(want, MAX_STEPS * SIM_STEP);
  if (perf && want > simTime) perf.simDropped((want - simTime) * 1000);   // 一格最多補 6 步，超過的模擬時間丟掉（遊戲變慢）
  // 90 Hz 限成 60 格時，間隔是 11.1／22.2 ms 交替，短格比一步少 5.56 ms。第一步可先借 6 ms，累積時間歸零時短格也走得動；
  // 第二步起要等時間真的滿了才走，留下的不到一步由後面的短格用掉。走一步的範圍 22.7 ms 大於交替所需的 22.2 ms，
  // 掉格後相位改變也不會鎖進 0/2 步；長期步率維持 1.000×
  const steps = Math.max(simTime + PHASE_BORROW >= SIM_STEP ? 1 : 0, Math.floor(simTime / SIM_STEP + 1e-6));
  let advanced;
  if (useWorker && !app.school && !trafficTrace.enabled && isSimWorkerActive()) {
    const detail = perf?.measuring;
    const consumed = consumeSimWorkerSnapshot();
    if (detail && !consumed) {
      const t = performance.now();
      perf.mark('vehiclesIncludingVisuals', t);
      perf.mark('pedestriansIncludingVisuals', t);
    }
    advanced = 0;
    for (let i = 0; i < steps; i++) {
      let tb = detail ? performance.now() : 0;
      tick(SIM_STEP);
      if (detail) perf.mark('busRulesService', tb);
      advanced++;
      if (game.lapDone || game.failPop) break;
    }
    // 立刻觸發 Worker 計算下一步，讓 Worker 與接下來的 HUD／WebGL 渲染完全並行
    if (advanced > 0) stepSimWorker(bus, bg, app.time, advanced, dims);
    // 若本格 Worker 快照尚未回傳，對可見 AI 車與行人做 1 格輕量視覺外推保底（上限 2 格），維持 60 Hz 平滑
    if (!consumed && advanced > 0) {
      const exDt = Math.min(advanced, 2) * SIM_STEP;
      extrapolateTraffic(exDt);
      extrapolatePeds(exDt);
    }
  } else {
    if (!useWorker && !app.school) markSimWorkerDirty();
    advanced = simulateSteps(steps, true);
  }
  if (perf) {
    perf.simSteps(advanced);
    perf.sec.steps += advanced;
    if (!app.school) perf.sec.farBatches += Math.ceil(advanced / 3);
  }
  simTime = Math.max(-PHASE_BORROW, simTime - advanced * SIM_STEP);
  perf?.backlog(Math.max(0, simTime) * 1000);
}

const development = !!document.querySelector('meta[name="bus-simulator-env"][content="development"]');
let fps = null;   // 開發模式 __DEBUG__ 用的每秒格數
let frameCount = 0;
let sampleStart = null;

if (development) {
  // 每次讀取都回傳當下的純資料，方便主控台與 Playwright 驗證。
  Object.defineProperty(window, '__DEBUG__', {
    get() {
      let objectCount = 0;
      scene.traverseVisible((object) => { if (object !== scene) objectCount++; });
      return {
        level: LEVELS[app.level]?.name ?? null,
        running: app.running,
        paused: app.paused,
        player: { x: bus.x, y: bus.y, z: bus.z, heading: bus.h, speed: bus.v },
        connection: { online: navigator.onLine, roomPlayers: null },
        fps,
        objectCount,
      };
    },
  });
}

const SIM_STEP = 1 / 60, MAX_STEPS = 6, PHASE_BORROW = 0.006;
let last = performance.now(), due = 0, simTime = 0, wasFsd = false;
function resetFrameClock() {
  last = performance.now();
  due = simTime = 0;
}
function frame(now) {
  requestAnimationFrame(frame);
  // 限制每秒格數：用「下一格的預定時間」判斷，90 Hz 螢幕也能穩定 60 格（以前算距上一格的間隔，90 Hz 會變成每兩次刷新才畫一格、只剩 45 格）
  const idle = !app.running || app.paused, interval = 1000 / (idle ? IDLE_FPS : FPS);
  if (now < due - 2) { perf?.rafTick(now, true); return; }
  perf?.rafTick(now, false);
  due = Math.max(due + interval, now);
  perf?.frameBegin(now);
  const workStart = perf ? performance.now() : 0;
  let simMs = 0;
  const elapsed = Math.max(0, (now - last) / 1000);
  const dt = Math.min(0.05, elapsed);
  last = now;
  if (app.running && !app.paused) {
    // FSD／測試自行步進，交還控制時清掉累積時間並重新同步 Sim Worker。
    if (app.fsdRunning || now - (window.__apOwnT || -Infinity) < 300) {
      wasFsd = true;
      simTime = 0;
    } else {
      const needResync = wasFsd || isSimWorkerDirty();
      wasFsd = false;
      if (needResync && !app.school && !trafficTrace.enabled) resyncSimWorker(false);
      const t = perf ? performance.now() : 0;
      advanceFrame(elapsed, true);
      if (perf) simMs = performance.now() - t;
    }
    let t = perf?.measuring ? performance.now() : 0;
    updateHud();
    if (perf?.measuring) t = perf.mark('hudMap', t);
    updateAudio(dt);
    if (perf?.measuring) perf.mark('audio', t);
    if (game.lapDone) { game.lapDone = false; showResult(); }
    else if (game.failPop) { game.failPop = false; if (!school.done) showResult(true); }
  }
  if (idle) simTime = 0;
  const lightsStart = perf?.measuring ? performance.now() : 0;
  updateLights();
  if (perf?.measuring) perf.mark('lights', lightsStart);
  if (!app.school && !app.free) {
    // 用世界座標算到光柱的距離，末站回總站時也能淡出（zone.dist 仍指向末站）。
    // 固定亮度、不閃爍，一直看得到；靠近時淡到 0.15，只有公車開進光柱裡（6 m 內，鏡頭會被罩住）才藏起來。
    const dist = Math.hypot(bus.x - beam.position.x, bus.z - beam.position.z);
    beam.visible = dist > 6;
    beam.material.opacity = 0.15 + 0.23 * clamp((dist - 10) / 30, 0, 1);
  }
  render(dt);
  const work = perf ? performance.now() - workStart : 0;
  perf?.frameEnd(work, simMs, renderTime.mirrors, renderTime.main);
  if (development) {
    sampleStart ??= now;
    const elapsed = now - sampleStart;
    if (elapsed >= 1000) {
      fps = Math.round(frameCount * 1000 / elapsed);
      frameCount = 0;
      sampleStart = now;
    }
    frameCount++;
  }
}

loadLevel(LEVELS.findIndex((L) => !L.school && !L.free), true);   // 選單後面先放一個城市的場景當背景（第 1 關是駕訓班，背景還是用城市）
layout();
updateLevelRecords();
levelButtons.forEach((button, n) => button.addEventListener('click', () => openEnvDialog(n)));
performance.mark('app-ready');
dispatchEvent(new Event('app-ready'));   // boot.js：拿掉「載入中…」，關卡可以按了   // 量測用：載入中…消失的時間點（performance.getEntriesByName('app-ready')）
// 先讓選單顯示出來，再畫背後的城市。第一格要編譯著色器，手機上很久；先在背景編譯，選單才不會卡在「載入中…」
let looping = false, prewarmStage = 0;
const compiledModes = new Set();
function scheduleIdle(fn) {
  if (typeof requestIdleCallback === 'function') requestIdleCallback(fn, { timeout: 60 });
  else setTimeout(fn, 16);
}
function startLoop() {
  if (looping) return;
  looping = true;
  resetFrameClock();
  requestAnimationFrame(frame);
  buildLater();
}
requestAnimationFrame(() => setTimeout(() => {
  if (!looping) renderer.compileAsync(scene, camera).then(() => { compiledModes.add(false); startLoop(); }, startLoop);
}, 0));
// 選單背景預熱（維持固定順序：市區公車 → 駕訓班車 → 總站停放車 → 駕訓班場景 → 非同步預編譯）
function buildLater() {
  if (prewarmStage >= 3 || app.running || levelLoading) return;
  scheduleIdle(() => {
    if (app.running || levelLoading) return;
    if (prewarmStage < 2) {
      const done = buildNextBus();
      prewarmStage = done ? 2 : 1;
      if (done) setupDepot(!app.school);
      buildLater();
    } else if (prewarmStage === 2) {
      prewarmStage = 3;
      prepareSchoolScene();
      // 駕訓班物件先隱藏不佔 GPU，待背景 compileAsync 完成後切入 L1 可免同步編譯
      renderer.compileAsync(scene, camera).then(() => { compiledModes.add(true); }, () => {});
    }
  });
}

import('./autopilot.js').then((m) => { m.installAutopilot(window.__sim); $('fsdBtn').addEventListener('pointerdown', (e) => { e.preventDefault(); window.__sim.ap.fsdToggle(); }); $('fsdSpd').addEventListener('pointerdown', (e) => { const b = e.target.closest('button'); if (!b) return; e.preventDefault(); const ap = window.__sim.ap; ap.timeScale = +b.dataset.s; ap.clk = 0; $('fsdSpd').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b)); }); });   // FSD 倍速鈕：三個小圓鈕 1×／2×／4×，只有 FSD 開著才顯示、每次開啟回到 1×   // 測試用的自動駕駛（__sim.ap）

// 除錯用：在主控台以 __sim.step(n) 同步推進 n 格（每格 1/60 秒）
window.__sim = {
  bus, bg, eng, game, zone, input, tilt, app, stops, cars, peds, shift, startEngine, toggleDoors, toggleHand, setSignal, toggleHazard,
  LEVELS, loadLevel, startLevel, setEnvironment, openEnvDialog, openMenu, closeMenu, school, OX, OZ, net, route,
  advanceFrame: (elapsed) => advanceFrame(elapsed, false),
  step(n) { markSimWorkerDirty(); simTime = 0; for (let k = 0; k < n; k++) simulateSteps(1, false); },
  // 測試用的自動駕駛：沿著目前這條路走，保持離中線 lat 公尺（右側為正）。每格呼叫一次再 step(1)；路是彎的，不轉方向盤會撞上人行道
  hold(lat, straight = false) {   // straight：方向跟所在道路差太多（路口裡認成橫向道路）就回正直行；效能基準不開，路線才跟舊版一樣
    const at = net.locate(bg.x, bg.z, Math.atan2(bg.fx, bg.fz));
    if (!at) return;
    const p = at.half.P(at.s), he = Math.atan2(bg.fx * p.tz - bg.fz * p.tx, bg.fx * p.tx + bg.fz * p.tz);
    if (straight && Math.cos(he) < 0.8) { input.drag = 0; return; }   // 路口裡 locate 會認成橫向道路的半邊，照它的方向轉會一頭撞上分隔島
    input.drag = Math.max(-1, Math.min(1, (lat - at.lat) * 0.12 + he * 1.6));
  },
};