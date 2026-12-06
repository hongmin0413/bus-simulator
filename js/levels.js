// 關卡路線與車流。關卡名稱、順序與三星分數直接讀取首頁選單。
//   nodes：路線轉折的路口 [i, j]，第一段一定要往 +x 方向（公車開場朝東）。
//          第幾條路是大道、一般道路還是巷道見 js/config.js 的 ROAD_V / ROAD_H
//   stops：[第幾段, 該段第幾個街廓]；names 與 stops 一一對應
//   cars / scooters：汽車（含計程車、小貨車）與機車的數量；parked：路邊違停車；peds：行人
//   range：（選填，預設 220）只有離公車這麼多公尺內的車與行人會移動和繪製，更遠的原地凍結。車與行人數量調再多也只有周圍這一圈耗效能；
//          還是卡就把 range 調小（例如 150），不卡就調大。數量是整張地圖的總數，範圍小的話周圍看起來會比較空
//   crowd：候車人潮的倍率（各站一開始等車的人數、上限、新乘客出現的速度）
//   timeMul：到站時限的倍率
//   school：駕訓班關卡（封閉場地，不載客，照大客車場考的方式扣分；場地與規則在 js/school.js）
//   fsdEnabled：關卡是否支援 FSD，控制按鈕及最佳紀錄的顯示。
const routes = {
  school: {
    school: true, fsdEnabled: true, nodes: [], stops: [], names: [],
    cars: 0, scooters: 0, parked: 0, peds: 0, crowd: 1, timeMul: 1,
  },
  practice: {
    nodes: [[1, 1], [3, 1], [3, 3], [1, 3]],
    stops: [[0, 0], [1, 1], [2, 0], [3, 1]],
    names: ['火車站', '中正路口', '國小', '公園'],
    cars: 50, scooters: 30, parked: 4, peds: 20, crowd: 1, timeMul: 1.6,
  },
  city: {
    nodes: [[1, 1], [5, 1], [5, 4], [3, 4], [3, 5], [1, 5]],
    stops: [[0, 1], [0, 3], [1, 1], [2, 0], [3, 0], [4, 1], [5, 1], [5, 3]],
    names: ['中央車站', '市政府', '東門市場', '大學城', '河濱公園', '體育館', '科技園區', '美術館'],
    cars: 100, scooters: 150, parked: 20, peds: 50, range: 165, crowd: 1, timeMul: 1,
  },
  rush: {
    nodes: [[1, 1], [5, 1], [5, 5], [2, 5], [2, 3], [1, 3]],
    stops: [[0, 1], [0, 3], [1, 0], [1, 2], [1, 3], [2, 1], [3, 0], [3, 1], [4, 0], [5, 1]],
    names: ['轉運站', '醫院', '百貨公司', '夜市', '文化中心', '高中', '傳統市場', '區公所', '圖書館', '捷運站'],
    cars: 200, scooters: 250, parked: 50, peds: 150, range: 120, crowd: 1.6, timeMul: 0.85,
  },
};

export const levelButtons = [...document.querySelectorAll('#levels button[data-level]')];
export const LEVELS = levelButtons.map((button) => {
  const route = routes[button.dataset.level];
  if (!route) throw new Error(`找不到關卡路線 ${button.dataset.level}`);
  const goal = route.school ? 0 : Number(button.querySelector('.level-goal')?.textContent);
  if (!route.school && !(goal > 0)) throw new Error(`缺少關卡三星分數 ${button.dataset.level}`);
  return { ...route, name: button.querySelector('.nm').textContent.trim(), goal };
});