// 輸入：手機傾斜（方向盤）、觸控踏板與排檔、鍵盤
import { clamp, $ } from './config.js';
import { input, tilt, app, bus, LAMP_ORDER } from './state.js';
import { shift, canShift, onGear, ignition } from './engine.js';
import { eng } from './state.js';
import { toggleDoors } from './service.js';
import { toast } from './ui.js';
import { toggleHand, setSignal, toggleHazard } from './signals.js';
import { setHorn } from './audio.js';

// ───────── 旋轉手機 = 方向盤 ─────────
// 用重力在螢幕平面上的方向算出手機被轉了幾度，不受手機前後仰角影響
const manual = () => app.running && !app.paused && !app.fsdRunning;
const tiltAngle = () => -Math.atan2(tilt.ux * tilt.sign, tilt.uy * tilt.sign);
export function calibrate(silent) {
  if (!tilt.active) { if (!silent) toast('沒有傾斜感應器'); return; }
  tilt.sign = tilt.uy < 0 ? -1 : 1;   // iOS 與 Android 的重力正負號相反
  tilt.zero = tiltAngle();
  if (!silent) toast('方向盤已校正');
}
function onMotion(e) {
  const g = e.accelerationIncludingGravity;
  if (!g || !Number.isFinite(g.x) || !Number.isFinite(g.y)) return;
  const th = ((screen.orientation && screen.orientation.angle) ?? window.orientation ?? 0) * Math.PI / 180;
  const ux = g.x * Math.cos(th) - g.y * Math.sin(th), uy = g.x * Math.sin(th) + g.y * Math.cos(th);
  if (Math.hypot(ux, uy) < 2.5) return; // 手機幾乎平放時不更新
  tilt.ux = ux; tilt.uy = uy; tilt.active = true;
  if (tilt.wait) { tilt.wait = 0; tilt.needCal = true; }   // 暫停回來後的第一筆：用它重新校正，不沿用暫停前的角度
  if (tilt.needCal || tilt.autoCal) { tilt.needCal = false; calibrate(true); }   // autoCal：進關卡或重新開始後，玩家還沒踩任何踏板、車也還沒動之前，一直以目前拿手機的角度當正中（不能只在按按鈕後幾秒內校正：那時手機常常還沒拿好；使用者：選擇關卡、重新開始時沒有自動校正）
  tilt.raw = tiltAngle();
}
export async function enableTilt() {
  try {
    if (typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function') {
      if ((await DeviceMotionEvent.requestPermission()) !== 'granted') return;
    }
    addEventListener('devicemotion', onMotion);
  } catch { /* 沒有感應器時改用鍵盤或拖曳 */ }
}
addEventListener('orientationchange', () => { tilt.needCal = true; });

// ───────── 鍵盤 ─────────
const PEDAL = { KeyW: 'gas', ArrowUp: 'gas', KeyS: 'brake', ArrowDown: 'brake', ShiftLeft: 'clutch', ShiftRight: 'clutch' };
const DRAG_FULL = [150, 110, 77];   // 拖曳幾 px 打到底，依轉向靈敏度低、中、高
const HOLD = { KeyA: 'left', ArrowLeft: 'left', KeyD: 'right', ArrowRight: 'right' };
const drivingKeys = new Set(), touchPedals = new Set();
const IGNITION_KEYS = new Set(['Enter', 'NumpadEnter']);
const heldIgnitionKeys = new Set();
let keyboardHorn = false, pointerHorn = false;
// 按住式控制共用觸控／鍵盤的手部姿勢，放開其中一種輸入時仍保留另一種。
export const reach = (hand, key, t = 0.7, hold = false) => { Object.assign(app.reach, { hand, key, t, hold }); };
const releaseReach = (key, time) => {
  if (app.reach.key === key) { app.reach.hold = false; app.reach.t = Math.min(app.reach.t, time); }
};
const syncHorn = () => {
  const on = keyboardHorn || pointerHorn;
  setHorn(on);
  $('horn').classList.toggle('on', on);
  if (!on) releaseReach('horn', 0.2);
};
const beginIgnition = () => {
  reach('R', 'ign', 1, true);
  app.reach.dir = eng.on ? -1 : 1;
  ignition(true);
};
const endIgnition = () => { releaseReach('ign', 0.3); ignition(false); };
const cycleCam = () => { app.camMode = (app.camMode + 1) % 2; };   // 0 駕駛座、1 車外（車外視角的角度與遠近會記住，切回來還在原位）
// Windows 同時按住左右 Shift 時常只送一次放開事件，另一個 Shift 會一直留在按住清單（2026-12-05 使用者：放開後離合器還踩著）。
// 用 shiftKey 補掉漏送的放開事件。Windows 的數字鍵轉為導覽鍵時，會先暫時放開 Shift，再於數字鍵放開後還原。
const keyOf = (e) => e.code || (e.key === 'Shift' ? (e.location === 2 ? 'ShiftRight' : 'ShiftLeft') : '');
const shiftHeld = () => drivingKeys.has('ShiftLeft') || drivingKeys.has('ShiftRight');
const numpadDigits = new Set();
let numpadMasksShift = false, shiftReleaseTimer = 0;

function clearShift() {
  clearTimeout(shiftReleaseTimer);
  numpadMasksShift = false;
  drivingKeys.delete('ShiftLeft');
  drivingKeys.delete('ShiftRight');
}
function deferShiftRelease() {
  clearTimeout(shiftReleaseTimer);
  shiftReleaseTimer = setTimeout(clearShift, 40);
}
function syncShift(e, code) {
  const shiftKey = code === 'ShiftLeft' || code === 'ShiftRight';
  const digit = /^Numpad[0-9]$/.test(code), down = e.type === 'keydown';
  if (digit) {
    if (down) numpadDigits.add(code);
    else numpadDigits.delete(code);
  }
  if (e.shiftKey || (shiftKey && down)) {
    clearTimeout(shiftReleaseTimer);
    numpadMasksShift = false;
    if (shiftKey && !down) drivingKeys.delete(code);
  } else if (digit) {
    if (down && shiftHeld() && e.key !== code.at(-1)) {
      // 剛收到暫時的 Shift 放開事件，數字鍵仍按住時先維持離合器。
      clearTimeout(shiftReleaseTimer);
      numpadMasksShift = true;
    } else if (!down && numpadMasksShift && !numpadDigits.size) {
      deferShiftRelease();
    } else if (down) clearShift();
  } else if (shiftKey && !down && shiftHeld()) {
    deferShiftRelease();
  } else if (!numpadMasksShift) clearShift();
}
addEventListener('keydown', (e) => {
  const code = keyOf(e);
  syncShift(e, code);
  const gearKey = /^(?:Digit|Numpad)([1-6])$/.exec(code);
  const ignitionKey = IGNITION_KEYS.has(code);
  if (!manual() && (PEDAL[code] || HOLD[code] || ignitionKey || gearKey || /^(Space|Key[RFN])$/.test(code))) {
    e.preventDefault();
    return;
  }
  if (ignitionKey) {
    e.preventDefault();
    if (!e.repeat && !heldIgnitionKeys.has(code)) {
      if (!heldIgnitionKeys.size) beginIgnition();
      heldIgnitionKeys.add(code);
    }
    return;
  }
  if (PEDAL[code] || HOLD[code]) {
    if (!e.repeat) {
      drivingKeys.add(code);
      if (PEDAL[code]) byKey[PEDAL[code]] = true;
    }
    e.preventDefault();
    return;
  }
  if (e.code === 'KeyG') { if (!e.repeat && app.running && !app.paused) { keyboardHorn = true; reach('R', 'horn', 0.6, true); syncHorn(); } return; }   // 喇叭：按住才響
  if (code === 'Space' || gearKey) e.preventDefault();
  if (e.repeat || !app.running || app.paused) return;
  if (e.code === 'Space') { reach('L', 'hand'); toggleHand(); }
  else if (e.code === 'KeyQ') { reach('L', 'sig'); setSignal('L'); }
  else if (e.code === 'KeyE') { reach('L', 'sig'); setSignal('R'); }
  else if (e.code === 'KeyH') { reach('R', 'hazard'); toggleHazard(); }
  else if (gearKey) shift(gearKey[1]);
  else if (e.code === 'KeyR') { if (eng.gear !== 'N' && eng.gear !== 'R') { if (!canShift('N')) { shift('N'); return; } shift('N'); } shift('R'); }   // 鍵盤：在別的檔位按 R 自動先回空檔再進 R（2026-12-03 使用者：鍵盤一個一個按很麻煩）；拖曳排檔桿照舊要先回空檔
  else if (e.code === 'KeyN') shift('N');
  else if (e.code === 'KeyF') { reach('R', 'door'); toggleDoors(); }
  else if (e.code === 'KeyV') cycleCam();
  else if (e.code === 'KeyL') cycleHeadlights();
  else if (e.code === 'KeyX') { reach('R', 'wiper'); toggleWiper(); }
  else if (e.code === 'KeyM') { app.muted = !app.muted; toast(app.muted ? '靜音' : '開聲音'); }
});
addEventListener('keyup', (e) => {
  const code = keyOf(e);
  if (code !== 'ShiftLeft' && code !== 'ShiftRight') drivingKeys.delete(code);
  syncShift(e, code);
  if (e.code === 'KeyG') { keyboardHorn = false; syncHorn(); }
  if (heldIgnitionKeys.delete(code) && !heldIgnitionKeys.size) endIgnition();
});
const resetListeners = [], pointerDrops = [];
export function resetDrivingInput(preserve = false) {
  drivingKeys.clear();
  numpadDigits.clear();
  clearShift();
  if (heldIgnitionKeys.size) {
    heldIgnitionKeys.clear();
    endIgnition();
  }
  touchPedals.clear();
  keyboardHorn = false;
  for (const name of Object.keys(byKey)) byKey[name] = false;
  input.left = input.right = input.clutchSlow = false;
  if (!preserve) { input.drag = null; input.gas = input.brake = input.clutch = 0; }
  resetListeners.forEach((fn) => fn());
  syncHorn();
}
// 全螢幕切換、系統提示可能讓手指的放開事件送不到：丟掉踏板、排檔與畫面拖曳記住的手指。手指其實還按著的話，下一次移動就會接回來
const dropPointers = () => pointerDrops.forEach((fn) => fn());
document.addEventListener('fullscreenchange', dropPointers);
for (const type of ['touchend', 'touchcancel']) addEventListener(type, (e) => { if (!e.touches.length) dropPointers(); });
addEventListener('blur', () => { resetDrivingInput(app.fsdRunning); ignition(false); setHorn(false); });

// 鍵盤踩踏板：按住越久踩越深，放開後慢慢回彈（每秒變化量：[踩下, 放開]）
// 離合器只在這裡設定目標，實際的快踩與慢放由 engine.js 依轉速處理
const byKey = { gas: false, brake: false, clutch: false };
const KEY_RATE = { gas: [2, 2.5], brake: [1.3, 3] };   // 油門約 0.5 秒踩到底、煞車約 0.8 秒
export function updateKeys(dt) {
  if (app.fsdRunning) return;
  const gas = drivingKeys.has('KeyW') || drivingKeys.has('ArrowUp');
  const brake = drivingKeys.has('KeyS') || drivingKeys.has('ArrowDown');
  input.left = drivingKeys.has('KeyA') || drivingKeys.has('ArrowLeft');
  input.right = drivingKeys.has('KeyD') || drivingKeys.has('ArrowRight');
  for (const [name, held] of [['gas', gas], ['brake', brake]]) {
    if (!byKey[name] || touchPedals.has(name)) continue;
    const [down, up] = KEY_RATE[name];
    input[name] = clamp(input[name] + (held ? down : -up) * dt, 0, 1);
    if (!held && input[name] === 0) byKey[name] = false;
  }
  if (byKey.clutch && !touchPedals.has('clutch')) {
    input.clutch = Number(shiftHeld());
    input.clutchSlow = true;
    if (input.clutch === 0) byKey.clutch = false;
  }
}
document.addEventListener('contextmenu', (e) => e.preventDefault());
// 手機長按時瀏覽器會震動、反藍、跳選單：在 touchstart 就取消。只擋 3D 畫面、HUD 背景與用 pointerdown 的駕駛控制；
// 用 click 的按鈕（暫停、全螢幕）與選單、設定、效能面板不擋，否則會按不動或捲不動
{
  const CLICK = '#pauseBtn, .fsToggle';
  const block = (e) => { if (e.cancelable && !e.target.closest(CLICK)) e.preventDefault(); };
  for (const id of ['c', 'hud']) $(id).addEventListener('touchstart', block, { passive: false });
}

// ───────── 不讓頁面被放大 ─────────
// 有些手機瀏覽器（尤其 iPhone）不理會「禁止縮放」的設定，連點兩下或兩指張開還是會把整個網頁放大，而且全螢幕時縮不回去
for (const ev of ['gesturestart', 'gesturechange', 'gestureend']) document.addEventListener(ev, (e) => e.preventDefault(), { passive: false });   // iPhone 的兩指縮放
document.addEventListener('touchmove', (e) => { if (e.touches.length > 1) e.preventDefault(); }, { passive: false });
document.addEventListener('dblclick', (e) => e.preventDefault());
{
  // 連點兩下：第二下如果不是點在按鈕上（按鈕另外用 css 的 touch-action 擋），就取消它的預設動作
  let last = 0;
  document.addEventListener('touchend', (e) => {
    const now = performance.now();
    if (now - last < 350 && !e.target.closest('button, summary')) e.preventDefault();
    last = now;
  }, { passive: false });
  // 萬一還是被放大了：把禁止縮放的設定重新套用一次，瀏覽器會縮回原本的大小
  const vv = window.visualViewport, meta = document.querySelector('meta[name="viewport"]');
  if (vv && meta) vv.addEventListener('resize', () => {
    if (vv.scale < 1.02) return;
    const c = meta.content;
    meta.content = 'width=device-width, initial-scale=1, minimum-scale=1, maximum-scale=1';
    requestAnimationFrame(() => { meta.content = c; });
  });
}

// ───────── 觸控踏板：按得越靠上踩得越深 ─────────
function bindPedal(elementId, name, min) {
  const el = $(elementId);
  const set = (e) => {
    const r = el.getBoundingClientRect();
    const depth = clamp((1 - (e.clientY - r.top) / r.height) * 1.12, 0, 1); // 最上面一小段就算踩到底
    input[name] = min + (1 - min) * depth;
    if (name === 'clutch') input.clutchSlow = false;
  };
  let id = null;
  const press = (e) => { id = e.pointerId; touchPedals.add(name); set(e); };
  const release = () => { id = null; touchPedals.delete(name); if (manual()) input[name] = 0; };
  resetListeners.push(() => { id = null; });
  pointerDrops.push(() => { if (id !== null) release(); });
  // 新按下的手指一律接手，舊的那根就算沒收到放開事件，也不會擋住下一次踩踏板
  el.addEventListener('pointerdown', (e) => { e.preventDefault(); if (!manual()) return; press(e); try { el.setPointerCapture(id); } catch { /* 手指已離開 */ } });
  el.addEventListener('pointermove', (e) => { if (!manual()) return; if (e.pointerId === id) set(e); else if (id === null && e.pointerType === 'touch' && e.buttons) press(e); });
  for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) el.addEventListener(ev, (e) => { if (e.pointerId === id) release(); });
}
// 三個踏板都從 0 開始：第一下按在哪裡就是多深，按在最下面幾乎沒踩
bindPedal('gas', 'gas', 0);
bindPedal('brake', 'brake', 0);
bindPedal('clutch', 'clutch', 0);

// ───────── 拖曳排檔 ─────────
// knob.x：0~3 第幾排（0 = R 那一排）；knob.y：-1 上排檔位、0 空檔、1 下排檔位
// 排檔桿一直跟在手指底下，不會自己跳：
//   在檔位上時只能沿著那一排上下動（跟真車的 H 型槽一樣），不會橫向滑進別的檔；
//   拉回中間變成空檔後才能左右移動，離哪一排近就進哪一排，所以斜著拖（例如 2 檔往右上拖進 3 檔）也可以。
//   每次入檔後，會以手指當時的位置重新對準那一排，連續換檔時手指的左右偏移不會越積越多。
// 離合器沒踩到底會被擋住推不進去。
// R 檔有防誤入的擋塊（跟真車一樣，手不用離開排檔桿）：要先回到空檔，在空檔的橫槽裡往左多推一段、頂過擋塊才進得了 R 那一排；
// 還在檔位上、或斜著一路拖過去，都會被擋在外面。
{
  const gate = $('shifter'), knobEl = $('knob');
  const TOP = [null, '1', '3', '5'], BOT = ['R', '2', '4', '6'];
  const POS = { 1: [1, -1], 2: [1, 1], 3: [2, -1], 4: [2, 1], 5: [3, -1], 6: [3, 1], R: [0, 1] };
  const IN = 0.6, OUT = 0.35, STOP = 0.3;   // 推過 IN 入檔；退回 OUT 以內變空檔；被擋住時最多推到 STOP
  const R_STOP = 0.52, R_PUSH = 0.45;        // R 檔擋塊的位置（第幾排）；要多推多少排的距離才頂得開
  // x / y：畫面上排檔桿的位置；tx / ty：手指想帶它去的位置；col：目前對準哪一排
  const knob = { x: 2, y: 0, tx: 2, ty: 0, col: 2, id: null, px: 0, py: 0, warned: false, push: 0, rOpen: false, warnedR: false };
  const draw = () => {
    app.knob.x = knob.x; app.knob.y = knob.y; app.knob.drag = knob.id !== null;   // 給 3D 的排檔桿與司機的右手用：手指在拖的時候桿子就跟著動、手就在桿子上（使用者）
    knobEl.style.left = (knob.x + 0.5) * 25 + '%';
    knobEl.style.setProperty('--knobY', knob.y);
  };
  // 放手後排檔桿不會停在半路：在檔位上就卡進定位；空檔則像真車一樣被彈簧拉回正中（3、4 檔那一排）
  const settle = () => {
    const p = POS[eng.gear];
    if (p) { knob.x = p[0]; knob.y = p[1]; } else { knob.x = 2; knob.y = 0; }
    knob.tx = knob.x; knob.ty = knob.y; knob.col = knob.x;
    draw();
  };
  onGear(() => { if (knob.id === null) settle(); });
  const drop = () => { knob.id = null; knob.warned = false; knobEl.classList.remove('drag'); settle(); };
  resetListeners.push(drop);
  pointerDrops.push(() => { if (knob.id !== null) drop(); });
  // 一定要按到圓球才能拖（2026-12-24 使用者）；手指的觸點是接觸面中心，球緣外多留 6 px
  const onKnob = (e) => { const r = knobEl.getBoundingClientRect(); return Math.hypot(e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2) <= r.width / 2 + 6; };
  gate.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    if (!manual() || !onKnob(e)) return;
    if (knob.id !== null) drop();
    try { gate.setPointerCapture(e.pointerId); } catch { /* 手指已離開 */ }
    knob.id = e.pointerId; knob.px = e.clientX; knob.py = e.clientY;
    knob.tx = knob.x; knob.ty = knob.y; knob.col = Math.round(knob.x);
    knob.push = 0; knob.rOpen = knob.x < 0.5; knob.warnedR = false;   // 已經在 R 那一排的話，擋塊算是開著的
    knobEl.classList.add('drag');
  });
  gate.addEventListener('pointermove', (e) => {
    if (!manual() || e.pointerId !== knob.id) return;
    const r = gate.getBoundingClientRect();
    let nx = knob.tx + (e.clientX - knob.px) / (r.width / 4);
    if (!knob.rOpen && nx < R_STOP) {
      // 撞到 R 檔的擋塊：在空檔的橫槽裡繼續往左推，累積推過 R_PUSH 才頂得開
      if (eng.gear === 'N' && Math.abs(knob.ty) < OUT) {
        knob.push += R_STOP - nx;
        if (knob.push > R_PUSH) knob.rOpen = true;
      } else if (app.school && !knob.warnedR && nx < R_STOP - 0.2) { toast('先回空檔，再往左多推', 'bad'); knob.warnedR = true; }
      if (!knob.rOpen) nx = R_STOP;
    }
    if (nx > R_STOP + 0.1) { knob.push = 0; knob.rOpen = false; }   // 離開擋塊就復位
    knob.tx = clamp(nx, 0, 3);
    knob.ty = clamp(knob.ty + (e.clientY - knob.py) / (r.height * 0.33), -1, 1);
    knob.px = e.clientX; knob.py = e.clientY;
    // 空檔時可以左右移動，離哪一排近就對準哪一排；在檔位上時鎖在那一排
    if (eng.gear === 'N') knob.col = Math.round(knob.tx);
    if (knob.col === 0 && knob.ty < 0) knob.ty = 0;   // R 那一排只有下半段
    let y = knob.ty;
    const want = y < -IN ? TOP[knob.col] : y > IN ? BOT[knob.col] : Math.abs(y) < OUT ? 'N' : null;
    if (want && want !== eng.gear) {
      if (want === 'N') {
        if (canShift('N')) shift('N');
        else { if (!knob.warned) { shift('N'); knob.warned = true; } y = Math.sign(y) * (OUT + 0.04); }   // 還在出力：拉不出來
      }
      else if (canShift(want)) { shift(want); knob.tx = knob.col; }   // 入檔：以手指現在的位置重新對準這一排
      else {
        if (!knob.warned) { shift(want); knob.warned = true; }   // 只提示一次擋檔原因
        y = Math.sign(y) * STOP;                                  // 被擋住：只能離開中間一點點
      }
    }
    if (Math.abs(y) < 0.25 || Math.abs(y) > IN + 0.2) knob.warned = false;
    knob.x = eng.gear === 'N' ? knob.tx : knob.col;
    knob.y = y;
    draw();
  });
  for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) gate.addEventListener(ev, (e) => {
    if (e.pointerId === knob.id) drop();
  });
  draw();
}
// 大燈：關、近光、遠光輪流；雨刷開關
function cycleHeadlights() {
  if (!app.running || app.paused) return;
  reach('R', 'headlights');
  bus.headlights = LAMP_ORDER[(LAMP_ORDER.indexOf(bus.headlights) + 1) % LAMP_ORDER.length];
}
function toggleWiper() { if (app.running) bus.wiper = !bus.wiper; }

// 方向燈（左手）、雙黃燈（儀表上方）、手煞車與發動鈕（儀表兩側）
const tap = (el, fn, hand, key) => el.addEventListener('pointerdown', (e) => { e.preventDefault(); if (hand) reach(hand, key); fn(); });
// 按底下的按鈕時，司機要伸手去按（使用者）：方向燈與手煞車用左手，其他（喇叭、雙黃燈、車門、雨刷、發動）用右手
document.querySelectorAll('#signals [data-sig]').forEach((b) => tap(b, () => setSignal(b.dataset.sig), 'L', 'sig'));
// 喇叭：按住才響，手指放開就停（跟發動鈕一樣，不把滑出按鈕當成放開）
{
  const b = $('horn');
  let id = null, touchId = null, cancelled = false;
  const release = () => {
    if (id === null) return;
    id = touchId = null; cancelled = pointerHorn = false;
    syncHorn();
  };
  resetListeners.push(release);
  b.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    if (!app.running || app.paused || (id !== null && !cancelled)) return;
    id = e.pointerId; touchId = null; cancelled = false;
    reach('R', 'horn', 0.6, true);
    pointerHorn = true;
    syncHorn();
    try { b.setPointerCapture(id); } catch { /* 全頁 pointerup 仍可放開 */ }
  });
  addEventListener('pointerup', (e) => { if (e.pointerId === id) release(); });
  b.addEventListener('touchstart', (e) => {
    if (id !== null && touchId === null) touchId = e.changedTouches[0]?.identifier ?? null;
  });
  const ended = (e) => touchId === null ? cancelled && e.touches.length === 0
    : Array.from(e.changedTouches).some((touch) => touch.identifier === touchId);
  addEventListener('touchend', (e) => { if (ended(e)) release(); });
  addEventListener('pointercancel', (e) => {
    if (e.pointerId !== id) return;
    if (e.pointerType === 'touch') cancelled = true; else release();
  });
  addEventListener('touchcancel', (e) => { if (ended(e)) release(); });
}
tap($('hazard'), toggleHazard, 'R', 'hazard');
tap($('hand'), () => { if (manual()) toggleHand(); }, 'L', 'hand');
tap($('doorBtn'), () => { if (manual()) toggleDoors(); }, 'R', 'door');
tap($('headBtn'), cycleHeadlights);
tap($('wiperBtn'), toggleWiper, 'R', 'wiper');
tap($('camBtn'), cycleCam);
// 轉頭（看人行道的行人）：點一下就自動轉到一定角度、停一下再轉回來（不用按住）；再點一次同一邊就提早轉回來。鍵盤 Z 看左、V 看右。車子照常開
{
  let timer = 0;
  const look = (dir) => {
    clearTimeout(timer);
    if (app.look === dir) { app.look = 0; return; }   // 轉到一半又點同一邊：轉回來
    app.look = dir;
    timer = setTimeout(() => { app.look = 0; }, 600);   // 轉到定位（約 0.25 秒）後只停約 0.35 秒就轉回（使用者：停頓再短一點）
  };
  for (const [id, dir] of [['lookL', 1], ['lookR', -1]]) $(id).addEventListener('pointerdown', (e) => { e.preventDefault(); if (app.running && !app.paused) look(dir); });
  addEventListener('keydown', (e) => { if (e.repeat || !app.running || app.paused) return; if (e.code === 'KeyZ') look(1); else if (e.code === 'KeyC') look(-1); });
  addEventListener('blur', () => { clearTimeout(timer); app.look = 0; });
}
tap($('calBtn'), () => calibrate(false));
// 發動鈕：按住到引擎點著才放；手指放開或滑出去就算放開
{
  // 只有「同一根手指真的放開」才算放開。手機上長按時，系統可能會送出 pointercancel（長按選單、螢幕底部的系統手勢），
  // 手指稍微滑出按鈕也會有 pointerleave；這些都不該讓發動中斷，否則在手機上永遠發不動
  const b = $('ign');
  let id = null;
  b.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    if (!manual()) return;
    id = e.pointerId;
    try { b.setPointerCapture(id); } catch { /* 非必要 */ }
    beginIgnition();
  });
  b.addEventListener('pointerup', (e) => { if (e.pointerId === id) { id = null; endIgnition(); } });
  resetListeners.push(() => { if (id !== null) { id = null; endIgnition(); } });
}

// 在畫面上拖曳：車外視角時是繞著公車轉動鏡頭（兩指捏合或滑鼠滾輪可拉近拉遠）；駕駛座視角且沒有傾斜感應器時是轉方向盤
{
  const cv = $('c'), pts = new Map();   // 車外視角時按在畫面上的手指
  const zoom = (k) => { app.orbit.dist = clamp(app.orbit.dist * k, 9, 34); };   // 最遠到看得見整個路口左右，再遠車子太小沒有意義
  const spread = () => { const [a, b] = [...pts.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
  let sx = 0, id = null, pinch = 0;
  resetListeners.push(() => { id = null; pts.clear(); app.orbit.drag = false; });
  pointerDrops.push(() => { pts.clear(); app.orbit.drag = false; if (id !== null) { id = null; input.drag = null; } });
  cv.addEventListener('pointerdown', (e) => {
    if (!app.running || app.paused) return;
    if (e.isPrimary) { pts.clear(); id = null; }   // 畫面上的第一根手指：之前記住的都已失效
    try { cv.setPointerCapture(e.pointerId); } catch { /* 手指已離開 */ }
    if (app.camMode === 1) {
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      app.orbit.drag = true;
      if (pts.size === 2) pinch = spread();
    } else if (manual() && !tilt.active && id === null) { id = e.pointerId; sx = e.clientX; input.drag = 0; }
  });
  cv.addEventListener('pointermove', (e) => {
    const p = pts.get(e.pointerId);
    if (p) {
      if (pts.size === 1) {
        app.orbit.yaw -= (e.clientX - p.x) * 0.009;
        app.orbit.pitch = clamp(app.orbit.pitch + (e.clientY - p.y) * 0.006, 0.06, 1.35);
      }
      p.x = e.clientX; p.y = e.clientY;
      if (pts.size === 2) { const s = spread(); if (pinch > 0 && s > 0) zoom(pinch / s); pinch = s; }
    } else if (manual() && e.pointerId === id) input.drag = clamp((e.clientX - sx) / DRAG_FULL[app.sens], -1, 1);
  });
  for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) cv.addEventListener(ev, (e) => {
    pts.delete(e.pointerId);
    if (!pts.size) app.orbit.drag = false;
    if (e.pointerId === id) { id = null; input.drag = null; }
  });
  cv.addEventListener('wheel', (e) => { if (app.running && app.camMode === 1) { e.preventDefault(); zoom(Math.exp(e.deltaY * 0.0012)); } }, { passive: false });
}