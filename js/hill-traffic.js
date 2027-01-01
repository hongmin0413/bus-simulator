// 自強路車流：從北環大道外側接上山線，迴車後由下山線回到市區。
import { ascent, descent, turnAround, GATE, ridge, crossing } from './hill.js';
import { Line, hillRoad, findHalf } from './roadnet.js';

export const hillEntry = findHalf('H1',[600,100],[GATE,100]);
const lead = 700, merge = GATE - lead;
const circuit = new Line([[lead,111], ...ascent, ...turnAround.slice(1), ...descent.slice(1), [lead,91.5]]);
const summit = circuit.cum[ascent.length + Math.floor(turnAround.length/2)];
const holdDown = circuit.project(...ridge(23,-1.75)).s;
const holdUp = circuit.project(772,111).s;
const exit = circuit.project(...crossing(3.25,5)).s;

export function hillPose(s, offset = 0, out = {}) {
  const t = Math.max(0, 1 - s/merge);
  circuit.at(s, offset*t*t*(3-2*t), out);
  out.h = Math.atan2(out.tx,out.tz) + Math.atan(offset*6*t*(1-t)/merge);
  return out;
}
export function startHill(c) {
  c.hillS = c.x - lead;
  c.mergeOffset = c.z - 111;
  c.hillPose = {};
}
export const onHill = c => c.hillS != null || (c.hf === hillEntry && c.phase === 0 && c.x >= lead);
export const hillSeeds = [holdUp+23,holdUp+128,summit+36,holdDown-45,holdDown-115];
// 大客車進彎前先留出掃掠區。已駛入衝突區的車繼續淨空，避免在車頭旁停住。
// time：模擬時間（秒），方向燈的閃爍與平地車流同一個節奏
export function hillSpeed(c, bus, nearby, time) {
  const s=c.hillS, dx=bus.x-c.x, dz=bus.z-c.z;
  let space=Infinity;
  if (bus.x>748 && bus.x<816 && bus.z>103 && bus.z<139) {
    if (s<holdDown+1 && s>holdDown-42 && bus.z<132 && (bus.fx>0 || bus.fz>.25 || bus.x>763)) space=holdDown-s;
    if (s<holdUp+1 && s>holdUp-40 && bus.z>116 && bus.fx>0) space=holdUp-s;
  }
  const along=dx*c.fx+dz*c.fz, side=Math.abs(dx*c.fz-dz*c.fx);
  if (along>0 && side<2.4 && c.fx*bus.fx+c.fz*bus.fz>.25) space=Math.min(space,along-8-c.len/2);
  for (const o of nearby) {
    if (o===c) continue;
    if (o.hillS!=null && o.hillS>s) space=Math.min(space,o.hillS-s-(o.len+c.len)/2-2);
    else if (o.hillS==null) {
      const x=o.x-c.x,z=o.z-c.z,d=x*c.fx+z*c.fz;
      if(d>0 && Math.abs(x*c.fz-z*c.fx)<(c.w+o.w)/2+.45) space=Math.min(space,d-(o.len+c.len)/2-2);
    }
  }
  const turn = Math.abs(s-holdUp-18)<25 || s>holdDown-5 && s<exit+50 || Math.abs(s-summit)<76;
  c.waiting=space<2;
  const on = (time + (c.id % 7) * .11) % .8 < .4, rOn = on && s > holdUp - 12 && s < holdUp + 35, lOn = on && s > holdDown && s < exit + 30;
  if (c.mesh) { c.mesh.userData.R.visible = rOn; c.mesh.userData.L.visible = lOn; }
  else { c.sigR = rOn; c.sigL = lOn; }
  return Math.min(turn?4.1:7,c.vmax,Math.sqrt(6*Math.max(0,space)));
}
export function hillTrack(c) {
  if (c.hillS>=circuit.len) {
    c.hillS=null;
    c.hf=hillEntry.rev; c.lane=1; c.off=c.hf.type.lanes[1]; c.pk=-1;
    return false;
  }
  if (c.hillS>=merge) {
    c.hf=hillRoad.halves[c.hillS< summit ? 0 : 1];
    c.lane=0;
  }
  return true;
}