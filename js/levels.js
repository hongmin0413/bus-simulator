// 關卡設定與關卡選單的卡片。陣列順序就是選單與「下一關」的順序。
import { alleyX, coastZ, D301, EAST_Z } from './config.js';
//   id：存最佳紀錄用的識別碼，改了舊紀錄會對不上；name：名稱；desc：卡片說明；goal：三星分數（駕訓班不用）
//   via：依序經過的路口（道路平面座標 [x, z]，取最近的路口），兩個路口之間走最短的合法路徑（js/roadnet.js 的 routeHalves）。
//        第一個一定是 [0, 100]（總站在北環大道南側，公車開場朝東），最後也回到 [0, 100]（經過總站出入口時左轉進站）
//   stops：站的位置（道路平面座標，寫在道路中心線上即可，會吸到路線上往後最近的半邊的外側車道）；names 與 stops 一一對應
//   cars / scooters：汽車（含計程車、小貨車）與機車的數量；parked：路邊違停車；peds：行人
//   range：（選填，預設 220）只有離公車這麼多公尺內的車與行人會移動和繪製，更遠的原地凍結。車與行人數量調再多也只有周圍這一圈耗效能；
//          還是卡就把 range 調小（例如 150），不卡就調大。數量是整張地圖的總數，範圍小的話周圍看起來會比較空
//   crowd：候車人潮的倍率（各站一開始等車的人數、上限、新乘客出現的速度）
//   timeMul：到站時限的倍率
//   school：駕訓班關卡（封閉場地，不載客，照大客車場考的方式扣分；場地與規則在 js/school.js）
//   fsdEnabled：關卡是否支援 FSD，控制按鈕及最佳紀錄的顯示。
export const LEVELS = [
  {
    id: 'school', name: '駕訓班', desc: '在封閉場地練習曲線進退、路邊停車、倒車入庫及上坡起步等考驗。', goal: 0,
    school: true, fsdEnabled: true, via: [], stops: [], names: [],
    cars: 0, scooters: 0, parked: 0, peds: 0, crowd: 1, timeMul: 1,
  },
  {
    id: 'practice', name: '新手練習', desc: '小環線，車少、時間寬裕，適合熟悉停靠與載客。', goal: 400,
    via: [[0, 100], [alleyX(100), 100], [alleyX(211), 211], [100, 211], [100, 100], [0, 100]],   // 北環大道東行 → 右轉老街巷 → 右轉成功路 → 右轉中山路 → 保護左轉回北環大道
    stops: [[160, 100], [alleyX(155), 155], [160, 211], [100, 183]],
    names: ['中央車站', '市政府', '青禾國小', '中山公園'],   // 前兩站跟第 3 關停同一個位置，站名用第 3 關的（2026-12-07 使用者）
    cars: 50, scooters: 30, parked: 4, peds: 20, crowd: 1, timeMul: 1.6,
  },
  {
    id: 'city', name: '市區環線', desc: '一般車流，會經過巷道與彎道，機車鑽車縫、路邊有違停。', goal: 720,
    via: [[0, 100], [alleyX(100), 100], [alleyX(301), 301], [D301, 301], [509, EAST_Z], [509, 100], [0, 100]],   // 老街巷南下 → 左轉中華路 → 左轉斜向大道（彎道） → 左轉建國路北上 → 左轉北環大道
    stops: [[150, 100], [alleyX(160), 160], [alleyX(250), 250], [274, 301], [360, 301], [509, 200], [390, 100], [262, 100]],
    names: ['中央車站', '市政府', '東門市場', '大學城', '海濱公園', '市立體育館', '科技園區', '市立美術館'],
    cars: 100, scooters: 150, parked: 20, peds: 50, range: 165, crowd: 1, timeMul: 1,
  },
  {
    id: 'rush', name: '下班尖峰', desc: '大環線，車多人多、時間很趕，要穿過圓環。', goal: 1150,
    via: [[0, 100], [100, 100], [100, 492], [300, 492], [D301, 301], [509, 355.5], [509, coastZ(509)], [300, 600], [300, 492], [300, 100], [0, 100]],   // 中山路南下 → 南興大道 → 圓環出斜向大道 → 重劃區一路 → 建國路南下 → 海濱路 → 民權路北上穿過圓環 → 北環大道
    stops: [[100, 250], [100, 350], [160, 492], [365, 395], [470, 330], [509, 400], [380, coastZ(380)], [300, 420], [300, 250], [200, 100]],
    names: ['中山轉運站', '仁安醫院', '南興百貨', '圓環夜市', '文化中心', '青峰高中', '海濱市場', '民權區公所', '市立圖書館', '捷運北環站'],
    cars: 200, scooters: 300, parked: 50, peds: 150, range: 120, crowd: 1.6, timeMul: 0.85,
  },
];

// 選單卡片：開頁時整個畫面被「載入中…」蓋住，主程式好了（紀錄已填上）才拿掉，所以卡片由這裡產生就好
const box = document.getElementById('levels');
export const levelButtons = LEVELS.map((level) => {
  const button = document.createElement('button');
  button.type = 'button';
  button.dataset.level = level.id;
  button.disabled = true;
  const span = (cls, text) => { const el = document.createElement('span'); el.className = cls; if (text) el.textContent = text; return el; };
  const rc = span('rc'), target = span('level-target', level.school ? '70 分及格' : `三星目標 ${level.goal} 分`);
  rc.append(target, span('level-record'));
  button.append(span('nm', level.name), span('ds', level.desc), rc);
  box.append(button);
  return button;
});