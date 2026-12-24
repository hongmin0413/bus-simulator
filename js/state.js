// 各模組共用的狀態
import { IDLE, dims, BUS_MASS, PAX_MASS, warp, unwarp, warpH, unwarpH } from './config.js';

// 公車位置以後軸中心為準（世界座標）；h 為朝向，前進方向 = (sin h, cos h)
// brakeP: 煞車氣壓（跟著踏板走，但有一點延遲）；wiper / wiperT: 雨刷開關與擺動的進度；
// y / pitch: 後軸所在的地面高度與車身仰角（上坡為正），只有駕訓班的坡道會用到；
// roll: 轉彎時車身往外側傾斜的角度（正值 = 往左倒）；hand: 手煞車；signal: 'L'／'R'／null 方向燈；hazard: 雙黃燈；blink: 閃爍中此刻是否亮
export const wiperAng = () => -1.45 + (1 - Math.cos(bus.wiperT * 2 * Math.PI)) / 2 * 1.75;   // 雨刷目前的角度（所有車共用玩家這台的擺動進度：橫躺 -1.45、一次擺 1.75 弧度）
export const bus = { x: 0, z: 0, h: 0, y: 0, pitch: 0, viewY: 0, viewPitch: 0, viewRoll: 0, impact: 0, obstructed: false, v: 0, steer: 0, steerFrac: 0, doors: false, doorT: 0, jolt: 0, harsh: 0, drivePitch: 0, roll: 0, brakeP: 0, headlights: 0, wiper: false, wiperT: 0, hand: true, signal: null, hazard: false, blink: false };
// 公車在格子座標上的位置（車身中心）與朝向；車流、行人、停靠、違規判定都用這個。每格由 refreshGrid 更新
export const bg = { x: 0, z: 0, h: 0, fx: 0, fz: 1 };
// clutch: 踏板深度 0(放開)~1(踩到底)；crank: 啟動馬達還要轉幾秒（> 0 表示正在發動）
// tq: 離合器正在傳遞的扭力大小（變速箱有沒有在出力）
export function emptyStats(stopsTotal = 0) {
  return { time: 0, boarded: 0, passengerPoints: 0, perfect: 0, onTime: 0, lapBonus: 0, stopsTotal, penalties: {}, penaltyTotal: 0 };
}
// buck: 傳動軸前後扭轉造成的車身頓挫 (m/s²)；buckV: 它的變化率；buckDv: 頓挫目前讓車速多了多少；push: 已傳到車身的加速度；lead: 傳動軸扭轉時輪子比車身快多少；grip: 上一格離合器能傳的扭力
// lug: 半離合把引擎轉速拖到怠速以下的程度 0～1（車身會抖）；stalls: 熄火了幾次
export const eng = { gear: 'N', clutch: 0, rpm: IDLE, on: true, thr: 0, crank: 0, tq: 0, lug: 0, buck: 0, buckV: 0, buckDv: 0, push: 0, lead: 0, wheelDa: 0, grip: 0, stalls: 0 };
// started: 引擎發動過、手煞車也放開過之後才開始算到站時限；timeMul: 關卡的到站時限倍率；lapDone: 剛跑完一圈（main.js 看到後顯示結算）
export const game = { score: 0, serviced: new Set(), served: 0, next: 0, timeLeft: 0, onboard: [], service: null, timeMul: 1, lapDone: false, bell: false, started: false, final: false, finalT: 0, stats: emptyStats() };   // bell: 這一站有人按了下車鈴
export const zone = { inZone: false, along: 0, lat: 0, dist: 0 };
export const input = { gas: 0, brake: 0, clutch: 0, clutchSlow: false, left: false, right: false, drag: null };
export const tilt = { active: false, sign: 1, zero: 0, raw: 0, val: 0, ux: 0, uy: 0, needCal: true, autoCal: false, wait: 0, ease: 1 };   // wait：暫停回來後還在等新的傾斜資料（秒數，0 表示沒在等）；ease：回來後轉向速度由慢漸快（0→1）
// level: 目前關卡編號；school: 這一關是不是駕訓班（封閉場地，不載客）；free: 是不是自由駕駛（市區地圖、不載客、沒有站與終點）；sens: 轉向靈敏度 0 低／1 中／2 高
// orbit: 車外視角繞著公車轉的角度與距離（yaw 0 = 正後方；pitch 越大越俯視）。切換視角時會記住，重新開始或換關卡時回到 ORBIT0
export const ORBIT0 = { yaw: 0, pitch: 0.85, dist: 20 };
// fsdPause：FSD 暫停後到玩家自己踩踏板或再按 FSD 之前，車子停下來／熄火不扣分（使用者：FSD 一定要滿分）
// timeOfDay: 'day' | 'dusk' | 'night'；weather: 'clear' | 'rain'（駕訓班固定為 'day'）
export const app = { look: 0, lookV: 0, knob: { x: 2, y: 0, drag: false }, reach: { hand: null, key: null, t: 0, hold: false, dir: 1 }, fsdPause: false, orbit: { ...ORBIT0, drag: false }, running: false, paused: false, level: 0, school: false, free: false, sens: 1, quality: 2, camMode: 0, muted: false, time: 0, timeOfDay: 'day', weather: 'clear' };
export const isDusk = () => app.timeOfDay === 'dusk';
export const isNight = () => app.timeOfDay === 'night';
export const isDark = () => app.timeOfDay !== 'day';
export const isRain = () => app.weather === 'rain';
export const needHeadlights = () => app.timeOfDay !== 'day' || app.weather === 'rain';

// 載重係數：空車重 ÷ 目前總重（空車 = 1，載滿約 0.74）。同樣的力，加速度要乘上這個數
export const loadFactor = () => BUS_MASS / (BUS_MASS + game.onboard.length * PAX_MASS);
// 車身中心（世界座標）
export const busCenter = () => ({ x: bus.x + Math.sin(bus.h) * dims.mid, z: bus.z + Math.cos(bus.h) * dims.mid });
let gridX = NaN, gridZ = NaN, gridH = NaN, gridMid = NaN;
export function refreshGrid() {
  if (bus.x === gridX && bus.z === gridZ && bus.h === gridH && dims.mid === gridMid) return;
  gridX = bus.x; gridZ = bus.z; gridH = bus.h; gridMid = dims.mid;
  unwarp(bus.x + Math.sin(bus.h) * dims.mid, bus.z + Math.cos(bus.h) * dims.mid, bg);
  bg.h = unwarpH(bg.x, bg.z, bus.h);
  bg.fx = Math.sin(bg.h); bg.fz = Math.cos(bg.h);
}
// 把公車放到格子座標 (x, z)（車身中心）、朝向 h
export function placeBusAt(x, z, h) {
  const w = warp(x, z);
  bus.h = warpH(x, z, h);
  bus.x = w.x - Math.sin(bus.h) * dims.mid;
  bus.z = w.z - Math.cos(bus.h) * dims.mid;
  bus.v = 0; bus.steer = 0;
  refreshGrid();
}