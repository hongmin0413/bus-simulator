// 車內乘客的朝向、站姿和握扶手的手臂。公車與外觀預覽共用。
import { THREE, passengerHead } from './world.js';

// 轉向：把一個朝 +z 的人（零件清單）繞自己的中心轉成朝 +x（dir = 1）或 -x（dir = -1）
export const turn = (parts, cx, cz, dir) => parts.map(([sx, sy, sz, x, y, z, ...rest]) => { const dx = x - cx, dz = z - cz; return [sz, sy, sx, cx + (dir > 0 ? dz : -dz), y, cz + (dir > 0 ? -dx : dx), ...rest]; });
// 站著的人：兩腳、身體、頭、頭髮、眼睛；兩隻手臂各自「垂下」或「伸向一個目標點」（吊環、桿子、扶手；目標是車身座標）。
// 手臂要斜著伸，零件清單是不能轉的方塊，所以伸出去的手臂另外用沿手肘彎曲的連續衣袖（limbs），最後跟身體合併成同一個形狀
// face：0 朝車頭（肩膀在 x ± 0.19）、±1 朝 ±x（肩膀在 z ± 0.19）；tg：{ a: 目標 | undefined, b: ... }，a 是 +x（或 +z）那一側的手
export const stander = (x, y0, z, shirt, skin, face, tg) => {
  const base = [[0.14, 0.8, 0.14, x - 0.1, y0 + 0.4, z, 0x2b3a55, 0.04], [0.14, 0.8, 0.14, x + 0.1, y0 + 0.4, z, 0x2b3a55, 0.04], [0.44, 0.62, 0.26, x, y0 + 1.1, z, shirt, 0.1], ...passengerHead(x,y0+1.56,z,skin),
    ...[-1,1].map(side=>[0.142,0.09,0.225,x+side*0.1,y0+0.045,z+0.034,0x22272e,0.041])];
  const parts = face ? turn(base, x, z, face) : base, limbs = [];
  for (const [side, sgn] of [['a', 1], ['b', -1]]) {
    const S = face ? [x, y0 + 1.33, z + sgn * 0.19] : [x + sgn * 0.19, y0 + 1.33, z], T = tg && tg[side];
    if (T) {
      // 上舉時手肘略往前，抓扶手時往下彎。手掌仍對準每席原本的握點。
      const elbow = S.map((v,i) => v + (T[i]-v)*0.49);
      const bend = Math.min(0.087, Math.hypot(T[0]-S[0],T[1]-S[1],T[2]-S[2])*0.19);
      elbow[1] -= bend*0.65;
      if (face) elbow[0] += face*bend;
      else elbow[2] += bend;
      limbs.push([S,elbow,T,shirt]);
      parts.push([0.1,0.106,0.1,...S,shirt,0.049], [0.1,0.1,0.1,...T,skin,0.05]);
    }
    else parts.push([0.1, 0.51, 0.107, S[0], y0 + 1.096, S[2], shirt, 0.045], [0.098,0.119,0.108,S[0],y0+0.813,S[2],skin,0.045]);                                // 垂下的手臂
  }
  return { parts, limbs };
};
// 沿肩、肘、腕共用截面，袖口收窄，避免手肘像串珠。
export const limbGeo = (A, elbow, B, color) => {
  const path = new THREE.CatmullRomCurve3([A,elbow,B].map(p=>new THREE.Vector3(...p)));
  const tube = new THREE.TubeGeometry(path,6,1,8,false);
  const {position,normal}=tube.attributes, v=new THREE.Vector3(), n=new THREE.Vector3();
  for(let i=0;i<position.count;i++){
    const radius=.057-.018*Math.floor(i/9)/6;
    v.fromBufferAttribute(position,i);
    v.addScaledVector(n.fromBufferAttribute(normal,i),radius-1);
    position.setXYZ(i,v.x,v.y,v.z);
  }
  const g=tube.toNonIndexed();
  tube.dispose();
  const col = new Float32Array(g.attributes.position.count * 3), c = new THREE.Color(color); for (let i = 0; i < col.length; i += 3) { col[i] = c.r; col[i + 1] = c.g; col[i + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3)); return g;
};