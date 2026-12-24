// 關卡設定與關卡選單的卡片。陣列順序對應選單。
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
//   levels：（選單項目才有）這一項是分組，點進去才是第二頁，裡面放該組的關卡；分組本身只有 id、name、desc、levels。卡片前的編號（1. 2. 3.、3-1. 3-2.）由 css/style.css 的 counter 自動加，名稱不用寫編號
//   code：效能檔名與分段用的關卡代號；line：路線牌與站牌上的路線號碼（駕訓班與自由駕駛不載客，沒有）
//   free：自由駕駛（地圖同市區環線，沒有路線、站、時限、計分與結束；via、stops、names 留空，車流數量先照市區環線填）
// 選單項目（第一頁的卡片順序）：一般關卡，或分組（有 levels，點進去才是第二頁）
const MENU = [
  {
    id: 'school', code: 'L1', name: '駕訓班', desc: '在封閉場地練習曲線進退、路邊停車、倒車入庫及上坡起步等考驗。', goal: 0,
    school: true, fsdEnabled: true, via: [], stops: [], names: [],
    cars: 0, scooters: 0, parked: 0, peds: 0, crowd: 1, timeMul: 1,
  },
  {
    id: 'free', code: 'L2', name: '自由駕駛', goal: 0,
    free: true, desc: '一般車流，會經過巷道與彎道，機車鑽車縫、路邊有違停。沒有終點。', via: [], stops: [], names: [],
    cars: 100, scooters: 150, parked: 20, peds: 50, range: 165, crowd: 1, timeMul: 1,   // 車流先跟市區環線一樣（各自獨立，之後可分開調）
  },
  {
    id: 'ride', name: '路線客運', desc: '依路線載客停靠各站，共三關：新手練習、市區環線、下班尖峰。',
    levels: [
      {
        id: 'practice', code: 'L3-1', line: '31', name: '新手練習', desc: '小環線，車少、時間寬裕，適合熟悉停靠與載客。', goal: 400,
        via: [[0, 100], [alleyX(100), 100], [alleyX(211), 211], [100, 211], [100, 100], [0, 100]],   // 北環大道東行 → 右轉老街巷 → 右轉成功路 → 右轉中山路 → 保護左轉回北環大道
        stops: [[160, 100], [alleyX(155), 155], [160, 211], [100, 183]],
        names: ['中央車站', '市政府', '青禾國小', '中山成功路口'],   // 前兩站跟第 3 關停同一個位置，站名用第 3 關的（2026-12-07 使用者）
        cars: 50, scooters: 30, parked: 4, peds: 20, crowd: 1, timeMul: 1.6,
      },
      {
        id: 'city', code: 'L3-2', line: '32', name: '市區環線', desc: '穿過老街巷，沿自強路髮夾彎爬坡，繞過迴車圈再下山。', goal: 720,
        via: [[0, 100], [alleyX(100), 100], [alleyX(301), 301], [D301, 301], [509, EAST_Z], [509, 100], [794, 212], [0, 100]],   // 老街巷南下 → 左轉中華路 → 左轉斜向大道（彎道） → 左轉建國路北上 → 北環大道東行 → 自強路迴車 → 北環大道西行
        stops: [[150, 100], [alleyX(160), 160], [alleyX(250), 250], [360, 301], [509, 200], [770, 212], [390, 100], [262, 100]],
        names: ['中央車站', '市政府', '東門市場', '中華民權路口', '市立體育館', '自強國小', '科技園區', '市立美術館'],
        cars: 100, scooters: 150, parked: 20, peds: 50, range: 165, crowd: 1, timeMul: 1,
      },
      {
        id: 'rush', code: 'L3-3', line: '33', name: '下班尖峰', desc: '大環線，車多人多、時間很趕，要穿過圓環。', goal: 1150,
        via: [[0, 100], [100, 100], [100, 492], [300, 492], [D301, 301], [509, 355.5], [509, coastZ(509)], [300, 600], [300, 492], [300, 100], [0, 100]],   // 中山路南下 → 南興大道 → 圓環出斜向大道 → 重劃區一路 → 建國路南下 → 海濱路 → 民權路北上穿過圓環 → 北環大道
        stops: [[100, 250], [100, 350], [160, 492], [365, 395], [470, 330], [509, 400], [380, coastZ(380)], [300, 420], [300, 250], [200, 100]],
        names: ['中山轉運站', '仁安醫院', '南興百貨', '圓環夜市', '文化中心', '青峰高中', '海濱市場', '民權區公所', '市立圖書館', '捷運北環站'],
        cars: 200, scooters: 300, parked: 50, peds: 150, range: 120, crowd: 1.6, timeMul: 0.85,
      },
    ],
  },
];
// 依選單順序攤平的關卡清單：app.level、存檔、測試的關卡索引都是這個清單的位置（分組的關卡 group 欄位是分組 id）
export const LEVELS = MENU.flatMap((m) => m.levels?.map((l) => ({ ...l, group: m.id })) ?? [m]);

// 選單卡片：開頁時整個畫面被「載入中…」蓋住，主程式好了（紀錄已填上）才拿掉，所以卡片由這裡產生就好
// 兩頁：第一頁（#levels）是 MENU 的各項（關卡或分組卡片），第二頁（#levelsSub）是點進組之後的該組關卡
const box = document.getElementById('levels'), sub = document.getElementById('levelsSub'), back = document.getElementById('levelsBack');
const span = (cls, text) => { const el = document.createElement('span'); el.className = cls; if (text) el.textContent = text; return el; };
const TIME_OPTS = [['day', '白天'], ['dusk', '傍晚'], ['night', '晚上']];
const WEATHER_OPTS = [['clear', '晴天'], ['rain', '雨天']];
function envGroup(kind, opts, state) {
  const wrap = document.createElement('span');
  wrap.className = 'env-group';
  wrap.dataset.env = kind;
  for (const [v, label] of opts) {
    const b = document.createElement('button');
    b.type = 'button';
    b.disabled = true;
    b.dataset.v = v;
    b.textContent = label;
    b.setAttribute('aria-pressed', v === state[kind] ? 'true' : 'false');
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      state[kind] = v;
      for (const x of wrap.children) x.setAttribute('aria-pressed', x.dataset.v === v ? 'true' : 'false');
    });
    wrap.append(b);
  }
  return wrap;
}
const card = (name, desc, extra) => {
  const button = document.createElement('button');
  button.type = 'button';
  button.disabled = true;
  button.append(span('nm', name), span('ds', desc), extra);
  return button;
};
const cardEnvs = [];
const levelCard = (level) => {
  const env = { time: 'day', weather: 'clear' };
  cardEnvs.push(env);
  const rc = span('rc'), target = span('level-target', level.school ? '70 分及格' : level.free ? '' : `三星目標 ${level.goal} 分`);
  rc.append(target, span('level-record'));
  const envBar = document.createElement('div');
  envBar.className = 'env-bar';
  envBar.addEventListener('click', (e) => e.stopPropagation());
  if (!level.school) envBar.append(envGroup('time', TIME_OPTS, env));
  envBar.append(envGroup('weather', WEATHER_OPTS, env));
  const el = document.createElement('div');
  el.className = 'level-card';
  el.setAttribute('role', 'button');
  el.tabIndex = 0;
  el.dataset.level = level.id;
  el.append(span('nm', level.name), span('ds', level.desc), rc, envBar);
  el.addEventListener('keydown', (e) => {
    if (e.target === el && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); el.click(); }
  });
  return el;
};
export const levelButtons = LEVELS.map(levelCard);   // 跟 LEVELS 同順序、同索引
export function getCardEnv(n) {
  const env = cardEnvs[n] || { time: 'day', weather: 'clear' };
  return { timeOfDay: LEVELS[n]?.school ? 'day' : env.time, weather: env.weather };
}
for (const item of MENU) {
  if (!item.levels) { box.append(levelButtons[LEVELS.findIndex((l) => l.id === item.id)]); continue; }
  const button = card(item.name, item.desc, span('rc'));
  button.dataset.group = item.id;
  button.addEventListener('click', () => showLevelPage(item.id));
  box.append(button);
  for (const l of item.levels) sub.append(levelButtons[LEVELS.findIndex((x) => x.id === l.id)]);
}
// 顯示第一頁（不傳）或某組的第二頁
export function showLevelPage(group) {
  box.hidden = !!group;
  sub.hidden = back.hidden = !group;
}
back.addEventListener('click', () => showLevelPage());