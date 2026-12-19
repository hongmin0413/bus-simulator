// 在遊戲測試分頁呼叫 (await import('./tests/school-map.js')).draw()，存回 images/driving-school.png。
import { BOUND, SIGNS, ITEMS, LAYOUT } from '../js/school.js';
import { getTurf } from '../js/scenery.js';

export async function draw() {
  await window.__sim.startLevel(0);
  const canvas=document.createElement('canvas');
  canvas.width=2100; canvas.height=693;
  const g=canvas.getContext('2d');
  const {x0,x1,z0,z1}=BOUND, scale=canvas.width/(z1-z0+12);
  const X=z=>(z-z0+6)*scale, Y=x=>70+(x1-x+6)*scale;
  const bottom=Math.round(Y(x0-6));
  g.fillStyle='#f2efe8'; g.fillRect(0,0,2100,693);
  g.fillStyle='#8a857a'; g.fillRect(0,70,2100,bottom-70);
  const turf=getTurf();
  const grass=g.createPattern(turf.image,'repeat');
  grass.setTransform(new DOMMatrix().scale(7*scale/turf.image.width));
  g.fillStyle=grass;
  g.fillRect(X(z0),Y(x1),X(z1)-X(z0),Y(x0)-Y(x1));
  g.strokeStyle='#496363'; g.lineWidth=.27*scale;
  g.strokeRect(X(z0),Y(x1),X(z1)-X(z0),Y(x0)-Y(x1));
  // 順序和 school.js 的地面圖層一致，緣石與壓管由同一份三角形投影。
  const colors={ASPHALT:'#43474e',DECK:'#9a9fa6',GREY:'#26282c',WHITE:'#e2e2e2',YELLOW:'#f2c200',BLACK:'#050506'};
  for(const [name,color] of Object.entries(colors)){
    const data=LAYOUT.lists[name];
    g.fillStyle=g.strokeStyle=color; g.lineWidth=name==='ASPHALT'?1.2:.35;
    for(let i=0;i<data.length;i+=9){
      g.beginPath();
      for(let j=i;j<i+9;j+=3)g.lineTo(X(data[j+2]),Y(data[j]));
      g.closePath(); g.fill(); g.stroke();
    }
  }
  const ink='#223854', blue='#1d4f91';
  function label(text,x,y,font,align='left',color=ink){
    g.textBaseline='middle'; g.textAlign=align; g.font=font+'px sans-serif'; g.fillStyle=color; g.fillText(text,x,y);
  }
  function badge(i,x,y){
    g.beginPath(); g.arc(x,y,19,0,2*Math.PI);
    g.fillStyle='white'; g.fill(); g.lineWidth=3; g.strokeStyle=blue; g.stroke();
    label(i,x,y+1,'bold 21','center',blue);
  }
  label('駕訓班場地俯視圖',34,36,'bold 29');
  label('考照項目（依順序）',36,bottom+53,'bold 23');
  SIGNS.forEach(([x,z,k],i)=>{
    const a=320+(i%6)*290,b=bottom+52+Math.floor(i/6)*64;
    badge(i+1,X(z),Y(x)); badge(i+1,a,b);
    label(ITEMS[k],a+36,b,23);
  });
  return canvas.toDataURL();
}