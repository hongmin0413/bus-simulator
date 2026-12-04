// 手煞車、方向燈、雙黃燈
import { bus, app } from './state.js';
import { angDiff, SIGNAL_PERIOD } from './config.js';
import { sfx } from './audio.js';

const BLINK_INTERVAL = SIGNAL_PERIOD / 2;

let prevH = 0, blinkT = 0, turned = false, swing = 0, peak = 0, swingMax = 0, straightT = 0;   // peak：轉彎中方向盤往打燈那一側最大轉到多少   // swing：打燈之後，車頭往打燈那一側累積轉了多少（弧度）

// side: 'L' 或 'R'。該側的燈此刻是否亮著
// 打燈之後車子已經轉過彎、燈還沒跳掉（給駕訓班判「轉完沒關方向燈」）
export const signalTurned = () => !!bus.signal && turned;
export const lampOn = (side) => bus.blink && (bus.hazard || bus.signal === side);

function restart() {
  blinkT = 0;
  const wasOn = bus.blink;
  bus.blink = bus.hazard || !!bus.signal;
  if (bus.blink !== wasOn) sfx.tick(bus.blink);
}
export function toggleHand() {
  if (!app.running) return;
  bus.hand = !bus.hand;
  sfx.parkingBrake(bus.hand);   // 拉起手煞車是彈簧煞車氣室排氣，放開時只有較短的閥門聲。
}
export function setSignal(side) {
  if (!app.running) return;
  bus.signal = bus.signal === side ? null : side;
  turned = false; swing = 0; peak = 0; swingMax = 0; straightT = 0;
  restart();
}
export function toggleHazard() {
  if (!app.running) return;
  bus.hazard = !bus.hazard;
  restart();
}

export function updateSignals(dt) {
  // 轉彎後方向盤往反方向轉回去一些，方向燈自動跳掉。
  // 只看「車子真的往那一側轉過去」：車停著時轉方向盤不算（出站前方向盤動來動去，燈會被誤熄掉）；
  // 車頭要往那一側累積轉過約 12 度才算，換車道、小幅繞過違停車不會跳掉
  if (bus.signal) {
    const dh = angDiff(bus.h, prevH) * (bus.signal === 'R' ? -1 : 1) * (bus.v < 0 ? -1 : 1);   // 右轉時車頭角度變小；倒車時方向盤同一邊、車頭轉的方向相反，所以倒車也算（使用者：倒車出來後燈也要自己跳）
    if (Math.abs(bus.v) > 0.5) swing += dh;
    const s = bus.steerFrac * (bus.signal === 'R' ? 1 : -1);
    if (swing > 0.21 && s > 0.2) turned = true;
    if (turned) {
      peak = Math.max(peak, s);
      // 看方向盤往反方向轉回去多少（使用者：不是回正之後才跳，是反方向轉多少就會跳）：從最大轉角轉回 ≥ 一半（至少 0.15）就跳；轉過正中間再多一點也跳
      if (peak - s >= Math.max(0.15, peak * 0.5) || s < -0.12) { bus.signal = null; turned = false; swing = 0; peak = 0; swingMax = 0; straightT = 0; }
    }
    // 方向盤打得很小的轉彎（左偏、小角度換向）上面那條抓不到，所以另外兩條：
    // ①車頭已經往打燈那一側轉過約 20 度、之後方向盤回正直行超過 0.8 秒，燈自己跳掉（使用者：正常回正就會熄）；
    // ②車頭轉過去之後又轉回來（像左偏：先往左再轉回直行），回轉超過一半（至少 9 度）也跳掉
    if (bus.signal) {
      swingMax = Math.max(swingMax, swing);
      straightT = swing > 0.35 && Math.abs(bus.v) > 0.5 && Math.abs(bus.steerFrac) < 0.1 ? straightT + dt : 0;
      if (straightT > 0.8 || (swingMax > 0.3 && swing < swingMax - Math.max(0.15, swingMax * 0.5))) { bus.signal = null; turned = false; swing = 0; peak = 0; swingMax = 0; straightT = 0; }
    }
  }
  prevH = bus.h;
  if (!bus.hazard && !bus.signal) {
    if (bus.blink) sfx.tick(false);
    bus.blink = false;
    return;
  }
  blinkT += dt;
  if (blinkT >= BLINK_INTERVAL) { blinkT -= BLINK_INTERVAL; bus.blink = !bus.blink; sfx.tick(bus.blink); }
}