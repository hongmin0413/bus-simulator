# 大客車模擬器

[開啟遊戲](https://hongmin0413.github.io/bus-simulator/) · [回報問題](https://github.com/hongmin0413/bus-simulator/issues/)

原創的 3D 手排大客車駕駛遊戲。手機橫放可用傾斜轉向，電腦可用鍵盤。可以在駕訓班練大客車場考，也能在有紅綠燈、汽機車和行人的市區跑公車路線。

## 開車

1. 踩到底離合器，按住「發動」約一秒。
2. 踩住離合器，掛 1 或 2 檔，放開手煞車。慢放離合器並補油門。
3. 換檔時踩到底離合器。觸控排檔拖到中間是空檔，從空檔往左推過擋塊再進 R 檔。

手機扶正後可點方向盤圖示校正。傾斜感應未啟用時，可拖曳畫面轉向。選關時會嘗試進入全螢幕，遊戲中和暫停選單可切換。關卡選單與暫停選單都有「操作說明」。

| 按鍵 | 功能 |
|---|---|
| W / S、A / D | 油門／煞車、向左／向右轉 |
| Shift、Enter | 離合器、發動／熄火 |
| 1–6 / R / N、空白鍵 | 換檔、手煞車 |
| Q / E / H | 左方向燈／右方向燈／雙黃燈 |
| F、G、X | 車門、喇叭（按住）、雨刷 |
| Z / C、V | 向左／向右看、切換視角 |
| P、M | 暫停、靜音 |

用觸控或滑鼠拖曳可轉動車外視角，縮放用雙指捏合或滑鼠滾輪。掛 R 檔時會顯示倒車畫面。

## 關卡與計分

| 關卡 | 內容 | 目標 |
|---|---|---|
| 駕訓班 | 從 100 分起算，依序完成 11 項場考，可用 FSD 示範 | 70 分及格 |
| 新手練習 | 4 站，車少，時間寬裕 | 三星 400 分 |
| 市區環線 | 8 站，會經過巷道與違停車 | 三星 720 分 |
| 下班尖峰 | 10 站，汽機車與行人較多，到站時間較緊 | 三星 1150 分 |

市區關卡從總站出發，依序靠站。進站打右燈，停妥開門，乘客上下車後關門，起步前打左燈。每站每趟只計一次載客服務。末站下客後，在前方路口左轉，再從黃網線左轉進總站。倒入中間車位，換空檔、拉手煞車並熄火後結算。

下一站的琥珀色光柱會在接近時淡出，請對準地面白線內的公車停靠區。乘客上下車完畢後，站名下方會顯示這一站的加分，關門後換成下一站的倒數。

載客每人 +15 分、完美停靠 +20 分、準點 +30 分、完成一圈 +100 分。結算會顯示各項加扣分。

<details>
<summary>市區扣分表</summary>

| 分數 | 項目 |
|---|---|
| −10 | 行車不平順 |
| −20 | 超過 56 km/h 持續 2 秒、壓路緣石、進站／出站／出總站／變換車道未打方向燈 |
| −30 | 轉彎未打方向燈、壓雙黃線、紅燈駛入機車停等區 |
| −40 | 紅燈越過停止線 |
| −50 | 碰撞車輛、建築、圍牆、樹幹或柱子、車門未關起步、乘客還沒上下完就開走、左轉未禮讓對向直行車、出總站或無號誌路口未禮讓來車 |
| −60 | 未禮讓行人、車身中心越過中線逆向持續 1.5 秒 |
| −100 | 闖紅燈進入路口 |
| −200 | 撞到行人 |

</details>

## 本機啟動

安裝 [Node.js](https://nodejs.org/) 後，Windows 點兩下 `start.bat`，服務就緒後會自動開啟瀏覽器。其他系統在專案目錄執行 `node server.js`，再開 `http://localhost:8765/`。

用手機測本機版時，讓手機和電腦連同一個網路，再開啟伺服器列出的 HTTPS 網址（預設埠為 `8766`）。本機 HTTPS 需要 OpenSSL，Windows 可使用 Git for Windows 內附版本。首次連線時，瀏覽器可能要求接受自簽憑證。使用本機 HTTP 時，改用拖曳轉向。

## 開發與測試

遊戲使用 HTML、CSS、ES modules 和內附的 Three.js r160（[MIT 授權](lib/three.LICENSE.txt)），無需安裝 npm 套件或建置。GitHub Pages 直接提供靜態檔案，本機伺服器在 [`server.js`](server.js)。

- [`index.html`](index.html) 和 [`css/style.css`](css/style.css) 負責畫面結構與樣式。
- [`js/boot.js`](js/boot.js) 產生關卡選單後載入主程式 [`js/main.js`](js/main.js)。開頁時畫面先顯示「載入中…」，主程式準備好才顯示選單。
- [`js/levels.js`](js/levels.js) 的 `LEVELS` 定義各關的名稱、說明、三星分數、路線、站名、車流與行人數量、候車人潮及到站時限倍率，並依此產生選單卡片。
- 新增或調整關卡：只要改 [`js/levels.js`](js/levels.js) 的 `LEVELS`。陣列順序就是選單與「下一關」的順序；`id` 用來存最佳紀錄，改了舊紀錄會對不上。
- [`tests/rendering.js`](tests/rendering.js) 驗證網格索引化前後的頂點屬性、繪製範圍及鏡面更新次數，並比對換關、調整鏡框尺寸、重掛 R 檔和候車人數改變後的鏡面首格。啟動本機版後，在獨立測試分頁停留於關卡選單，於開發者工具主控台執行 `(await import('./tests/rendering.js')).run()`。
- 本機伺服器啟動後，用 Node.js 和 Chrome 執行 `node tests/phone-emulation.cjs frames --frames=1200`，比較「下班尖峰」固定場景的影格間隔、CPU 工作、GPU 計時與後照鏡更新。可加 `--rate=4` 放慢 CPU。手機實測時在遊戲網址後加 `?performance` 查看每秒格數和各階段耗時。
- 進階量測：網址加 `?performance` 查看 FPS、CPU／GPU 時間與繪製次數，或加 `?performance=detail` 開啟分類統計及記錄匯出。用法見 [`tests/performance.md`](tests/performance.md)。

### 測試入口

Node 測試直接在專案目錄執行。瀏覽器回歸與效能診斷先啟動 `node server.js`；效能腳本用 Node.js 內建的 WebSocket 控制本機 Chrome。

| 類別 | 指令／入口 | 內容 |
| --- | --- | --- |
| 路口 | `node tests/junctions.mjs` | 標線、待轉區、車道用途、號誌與通行時窗 |
| 路網 | `node tests/city-roads.mjs` | 座標變形、車輪掃掠、禁止跨越線、三關大客車軌跡 |
| 統計 | `node tests/perf-stats.mjs` | 分位數、分段、GPU 計時器 |
| 瀏覽器 | 在獨立分頁開 `http://localhost:8765/`，停在選單，主控台執行 `(await import('./tests/檔名.js')).all()` | `traffic.js`（碰撞、補車、路口互卡）、`right-of-way.js`（路權）、`turn-areas.js`（汽機車待轉）、`smallroad.js`（巷道）、`tilt.js`（傾斜轉向）；`routes.js` 改呼叫 `audit()` 或 `legs(關卡)`，`rendering.js` 用 `run()` |
| 效能與長跑 | `node tests/perf-diagnostics.cjs <模式>` | `check`、`bench`、`overhead`、`calibrate`、`cpu`（CPU、GC、切關資源）、`traffic-run`（車流長跑） |

各檔開頭有測試說明。自動化的 FPS 與鏡面 Hz 不能代表手機表現；觸控、傾斜轉向、聲音和長時間發熱需實機確認。