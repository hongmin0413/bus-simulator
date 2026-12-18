// 市區車內部局部座標，+Z 朝車頭，單位為公尺。座椅腳踏面與中央走道分開取樣。
export const cabin = {
  base: .565, half: .275, start: 1.48, slope: 1.5, run: 1.2, tread: .30,
  rise: .15, step: .17, seatTop: .44, pad: .08,
  // 平台前緣超過坐客鞋尖。第一排和第二排之間留給輪拱。
  rows: [
    { z:.22, front:.84, height:.20, priority:true },
    { z:-1.04, front:-.32, height:.35 },
    { z:-1.865, front:-1.22, height:.49 },
    { z:-2.69, front:-2.05, height:.49 }
  ],
  arch: { inner:.68, front:.51, rear:-.41, top:1.085 }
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