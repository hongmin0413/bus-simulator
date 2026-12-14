// 車內乘客的朝向、站姿和握扶手的手臂。公車與外觀預覽共用。
import { THREE, passengerHead } from './world.js';

// 轉向：把一個朝 +z 的人（零件清單）繞自己的中心轉成朝 +x（dir = 1）或 -x（dir = -1）
export const turn = (parts, cx, cz, dir) => parts.map(([sx, sy, sz, x, y, z, ...rest]) => { const dx = x - cx, dz = z - cz; return [sz, sy, sx, cx + (dir > 0 ? dz : -dz), y, cz + (dir > 0 ? -dx : dx), ...rest]; });
// 站著的人：兩腳、身體、頭、頭髮、眼睛；兩隻手臂各自「垂下」或「伸向一個目標點」（吊環、桿子、扶手；目標是車身座標）。
// 手臂要斜著伸，零件清單是不能轉的方塊，所以伸出去的手臂另外用兩段旋轉後的衣袖（limbs），最後跟身體合併成同一個形狀
// face：0 朝車頭（肩膀在 x ± 0.26）、±1 朝 ±x（肩膀在 z ± 0.26）；tg：{ a: 目標 | undefined, b: ... }，a 是 +x（或 +z）那一側的手
export const stander = (x, y0, z, shirt, skin, face, tg) => {
  const base = [[0.14, 0.8, 0.14, x - 0.1, y0 + 0.4, z, 0x2b3a55, 0.04], [0.14, 0.8, 0.14, x + 0.1, y0 + 0.4, z, 0x2b3a55, 0.04], [0.44, 0.62, 0.26, x, y0 + 1.1, z, shirt, 0.1], ...passengerHead(x,y0+1.56,z,skin),
    ...[-1,1].map(side=>[0.142,0.09,0.225,x+side*0.1,y0+0.045,z+0.034,0x22272e,0.041])];
  const parts = face ? turn(base, x, z, face) : base, limbs = [];
  for (const [side, sgn] of [['a', 1], ['b', -1]]) {
    const S = face ? [x, y0 + 1.33, z + sgn * 0.26] : [x + sgn * 0.26, y0 + 1.33, z], T = tg && tg[side];
    if (T) {
      // 上舉時手肘略往前，抓扶手時往下彎。手掌仍對準每席原本的握點。
      const elbow = S.map((v,i) => v + (T[i]-v)*0.49);
      const bend = Math.min(0.087, Math.hypot(T[0]-S[0],T[1]-S[1],T[2]-S[2])*0.19);
      elbow[1] -= bend*0.65;
      if (face) elbow[0] += face*bend;
      else elbow[2] += bend;
      limbs.push([S,elbow,0.099,shirt],[elbow,T,0.083,shirt]);
      parts.push([0.111,0.112,0.111,...S,shirt,0.055], [0.098,0.098,0.098,...elbow,shirt,0.047],
        [0.1,0.1,0.1,...T,skin,0.05]);
    }
    else parts.push([0.1, 0.51, 0.107, S[0], y0 + 1.096, S[2], shirt, 0.045], [0.098,0.119,0.108,S[0],y0+0.813,S[2],skin,0.045]);                                // 垂下的手臂
  }
  return { parts, limbs };
};
// 兩個點之間的一段漸細的衣袖：回傳有 position、normal、color 的非索引幾何體
export const limbGeo = (A, B, w, color) => {
  const d = new THREE.Vector3(B[0] - A[0], B[1] - A[1], B[2] - A[2]), len = d.length();
  const g = new THREE.CylinderGeometry(w*0.44, w*0.6, len, 8).rotateX(Math.PI/2).toNonIndexed();
  g.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3((A[0] + B[0]) / 2, (A[1] + B[1]) / 2, (A[2] + B[2]) / 2), new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), d.normalize()), new THREE.Vector3(1, 1, 1)));
  const col = new Float32Array(g.attributes.position.count * 3), c = new THREE.Color(color); for (let i = 0; i < col.length; i += 3) { col[i] = c.r; col[i + 1] = c.g; col[i + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3)); return g;
};