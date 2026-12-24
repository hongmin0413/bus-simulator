// 在本機遊戲主控台執行 await (await import('./tests/environment.js')).verify()
import { checkLights, resetRules } from '../js/rules.js';
import { placeBusAt } from '../js/state.js';
import { updateBus, resetBusContacts } from '../js/bus.js';
import { act } from '../js/traffic.js';
import { OBSTACLES } from '../js/world.js';
import { dims } from '../js/config.js';

export async function verify() {
  const sim = window.__sim, { bus, game, school, app, input } = sim;
  const assert = (ok, message) => { if (!ok) throw Error(message); };
  const dialog = document.getElementById('weather');
  const buttons = document.querySelectorAll('[data-level]');
  const choose = button => {
    button.click();
    const form = new FormData(dialog.querySelector('form'));
    assert(dialog.open && form.get('sky') === 'clear', '天氣預設值');
    return form.get('period');
  };
  for (const b of buttons) {
    assert(choose(b) === (b === buttons[0] ? null : 'day'), '時段選項');
    dialog.querySelector('[value=rain]').click();
    dialog.close();
  }
  await sim.startLevel(0,{period:'night', rain:true});
  app.paused = true;
  assert(app.environment.period === 'day', '駕訓班限制');
  const drive = n => { for (let i=0; i<n; i++) checkLights(1/60); };
  bus.v = 3;
  const before = school.score;
  drive(120);
  assert(school.score === before-2, '駕訓班燈光扣分');
  sim.loadLevel(1,false,{rain:true});
  bus.v = 3;
  drive(120);
  assert(game.score === 0 && game.stats.penalties['未依規定使用燈光'].count === 1, '自由駕駛提醒');
  for (const period of ['day','dusk','night']) for (const rain of [false,true]) {
    sim.loadLevel(2,false,{period,rain});
    drive(180);
    bus.v = 4;
    drive(119);
    assert(game.score === 0, '未滿兩秒');
    drive(180);
    const expected = rain || period !== 'day' ? -30 : 0;
    assert(game.score === expected, '連續違規只扣一次');
    bus.headlights = 1;
    drive(180);
    assert(game.score === expected, '近光燈與雨刷');
    bus.headlights = 0;
    drive(120);
    assert(game.score === expected*2, '再次違規');
  }
  sim.openMenu('result');
  assert(!document.getElementById('mNext').hidden && choose(document.getElementById('mNext')) === 'day','下一關');
  dialog.close();
  const mock = {active:true, len:4, v:6};
  act.splice(0,act.length,mock);
  bus.headlights = 2;
  for (const [distance, sign, penalty] of [[101,1,0],[99,1,-30],[35,-1,-30],[35,0,0]]) {
    resetRules();
    const x = Math.sin(bus.h), z = Math.cos(bus.h), d = dims.zf+2+distance;
    Object.assign(mock,{wx:bus.x+x*d,wz:bus.z+z*d,wsn:sign*x,wcs:sign*z});
    const score = game.score;
    drive(120);
    assert(game.score-score === penalty, '遠光燈 '+distance+' / '+sign);
  }
  const measure = (rain, turn) => {
    sim.loadLevel(3,true,{rain});
    placeBusAt(714, 108, Math.PI/2);
    resetBusContacts();
    bus.hand = false;
    bus.v = 10;
    bus.headlights = 1;
    bus.steerFrac = input.drag = turn ? 1 : 0;
    input.brake = turn ? 0 : 1;
    const { x,z,h } = bus;
    for (let i=0; i<(turn?12:300) && bus.v>0; i++) updateBus(1/60);
    assert(!bus.obstructed && (turn || bus.v === 0), '量測受阻 '+[rain,turn,bus.lastHit,bus.v]);
    return turn ? Math.abs(bus.h-h) : Math.hypot(bus.x-x,bus.z-z);
  };
  const dry = measure(false,false), wet = measure(true,false);
  const dryTurn = measure(false,true), wetTurn = measure(true,true);
  assert(wet>dry && wetTurn<dryTurn, '濕地煞車與轉彎');
  const lamps = OBSTACLES.filter(o=>o.name==='撞到路燈');
  assert(lamps.length>0 && lamps.every(p=>Number.isFinite(p.x+p.z)), '路燈碰撞座標');
  await sim.startLevel(3);
  return {dry,wet,dryTurn,wetTurn,lamps:lamps.length};
}

// 走正式 FSD 的起步、考試、結算流程。只跳過等待畫面更新的時間。
export async function drivingSchool() {
  const { ISSUES } = await import('../js/school.js');
  const sim = window.__sim, scores = [];
  for (const rain of [false, true]) {
    await sim.startLevel(0,{rain});
    const run = sim.ap.fsdRun();
    sim.ap.pace = 0;
    await run;
    if (!sim.school.done || sim.school.score !== 100 || sim.school.log.length || ISSUES.length ||
        sim.bus.headlights !== Number(rain) || sim.bus.wiper !== rain) {
      throw Error(JSON.stringify({rain, score:sim.school.score, log:sim.school.log, ISSUES}));
    }
    scores.push(sim.school.score);
  }
  return scores;
}