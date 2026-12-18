// 手機暫停／回來的傾斜轉向（#11 追蹤項 06）：在遊戲分頁執行 (await import('./tests/tilt.js?' + Date.now())).all()
// 用假的 devicemotion 事件模擬拿手機的角度。每輪：照角度 A 開一段 → 暫停 → 換個角度 B 拿手機 → 回來 → 看方向盤會不會偏、會不會突然甩
const motion = (deg) => {
  const r = deg * Math.PI / 180, g = 9.8;   // 橫拿手機（screen.orientation.angle 在桌機是 0，直接用 x、y）：轉 deg 度
  dispatchEvent(new DeviceMotionEvent('devicemotion', { accelerationIncludingGravity: { x: -g * Math.sin(r), y: g * Math.cos(r), z: 0 } }));
};

export async function all(cycles = 12) {
  const sim = window.__sim, rows = [];
  await sim.startLevel(3);
  sim.LEVELS;   // 車流不影響轉向，照常
  sim.input.clutch = 1; sim.step(20); sim.startEngine(); sim.step(70); sim.input.clutch = 0;   // 熄火時液壓轉向沒力、方向盤轉不動，先發動
  let angle = 5;
  for (let k = 0; k < 20; k++) { motion(angle); sim.step(1); }   // 進關卡自動校正
  sim.tilt.autoCal = false;
  for (let c = 0; c < cycles; c++) {
    // 開著時轉一點：角度 A + 10 度
    for (let k = 0; k < 30; k++) { motion(angle + 10); sim.step(1); }
    const before = sim.bus.steerFrac, pos = { x: sim.bus.x, z: sim.bus.z, h: sim.bus.h };
    sim.openMenu('pause');
    angle = (c % 2 ? -1 : 1) * (8 + c * 3);   // 暫停時換手、手機角度變了（-30～+40 度）
    sim.closeMenu();
    const moved = Math.hypot(sim.bus.x - pos.x, sim.bus.z - pos.z) > 0.01 || sim.bus.h !== pos.h;
    // 回來後前 3 格還沒收到感應器資料，之後照新的角度（拿著不動）
    let maxJump = 0, prev = sim.bus.steerFrac;
    for (let k = 0; k < 3; k++) { sim.step(1); maxJump = Math.max(maxJump, Math.abs(sim.bus.steerFrac - prev)); prev = sim.bus.steerFrac; }
    for (let k = 0; k < 90; k++) { motion(angle); sim.step(1); maxJump = Math.max(maxJump, Math.abs(sim.bus.steerFrac - prev)); prev = sim.bus.steerFrac; }
    const after = sim.bus.steerFrac;
    rows.push({ cycle: c + 1, before: +before.toFixed(2), after: +after.toFixed(2), maxJumpPerStep: +maxJump.toFixed(3), resetVehicle: moved, ok: Math.abs(after) < 0.05 && maxJump < 0.1 && !moved });
  }
  // 回來後感應器一直沒送資料：1.5 秒後改用拖曳
  sim.openMenu('pause'); sim.closeMenu();
  for (let k = 0; k < 100; k++) sim.step(1);
  rows.push({ cycle: 'no-sample', tiltActive: sim.tilt.active, ok: !sim.tilt.active });
  motion(angle); sim.step(1);
  rows.push({ cycle: 'sample-back', tiltActive: sim.tilt.active, ok: sim.tilt.active && Math.abs(sim.tilt.raw - sim.tilt.zero) < 1e-6 });
  return rows;
}