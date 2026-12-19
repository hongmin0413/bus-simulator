// 市區車內部局部座標，+Z 朝車頭，單位為公尺。座椅腳踏面與中央走道分開取樣。
export const cabin = {
  base: .565, half: .275, start: 1.48, slope: 1.5, run: .16, tread: .54,
  rise: .15, step: .17, seatTop: .44, pad: .08,
  // 後輪軸在 z=0，第二排兩腳跨過軸心，雙人座共用水平輪拱蓋。
  rows: [
    { z:.81, front:1.425, height:.20, priority:true },
    { z:-.457, front:.50, height:.52 },
    { z:-1.31, front:-.71, height:.49 },
    { z:-2.17, front:-1.56, height:.49 }
  ],
  arch: { inner:.68, radius:.56, axleY:.50 },
  shelf: { front:-2.54, height:1.01 }
};
const c=cabin;
export const slopeEnd=c.start-c.slope, firstStep=slopeEnd-c.run, secondStep=firstStep-c.tread;
export function floorAt(x,z) {
  if (Math.abs(x)>c.half) {
    const row=c.rows.findLast(r=>z<=r.front);
    return c.base+(row?.height??0);
  }
  if(z>slopeEnd)return c.base+c.rise*Math.max(0,(c.start-z)/c.slope);
  return c.base+c.rise+c.step*(z>firstStep?0:z>secondStep?1:2);
}