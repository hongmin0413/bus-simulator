# AGENTS.md

## 新 session 開場
- 每次開新 session，在第一次回覆前，先用 Skill 工具呼叫 `caveman`（等同下指令 `/caveman 用中文回覆我`），之後都使用中文回覆。

## 專案簡介
- 大客車模擬器：原創的 3D 大客車駕駛遊戲，純前端網頁（HTML + CSS + ES module），目標是在手機瀏覽器橫放遊玩。
- 沒有建置步驟。`server.js` 只是本機靜態檔案伺服器；唯一用到的函式庫是 Three.js，直接放在 `lib/three.module.min.js`（r160 壓縮版）（有提交到版本庫），沒有任何要 `npm install` 的套件。
- 線上版用 GitHub Pages 發布（`main` 分支根目錄），所以所有路徑都要用相對路徑，不能依賴 `server.js` 或 `node_modules`。推到 `main` 就會更新線上版，推之前要先問使用者。
- 檔案分工：`index.html`（畫面結構）、`css/style.css`、`js/`（各模組，進入點 `js/boot.js`（先畫關卡選單，再載入主程式 `js/main.js`））、`server.js`、`start.bat`。各 js 檔的職責寫在檔案第一行註解。

## 效能與功能驗收
- 手機橫向瀏覽器是效能驗收平台。新增功能或改動架構時，同時檢查正確性、CPU、GPU、記憶體及長時間穩定性。
- 渲染、物理、碰撞、道路、車流、行人與 FSD 修改，先讀相關技能與記憶。在相同裝置、關卡、種子、車流、畫質、鏡頭與輸入下比較修改前後，保留基準版本與重跑方式。
- 依影響範圍記錄平均 FPS、影格時間 P95/P99、鏡面間隔、各階段 CPU、GPU、GC 與資源數。區分 CPU 提交與 GPU 執行時間。高風險改動加測長時間運行、切關、發熱及降頻。
- 每次效能驗收固定做桌面原速，以及橫向手機模擬 CPU 放慢 2×、4× 的修改前後對照。場景固定含駕訓班、3-2 市區環線（市區與自強路斜坡）、3-3 下班尖峰。手機模擬可加原速作為參考。8× 僅在 4× 出現可重現瓶頸、需要壓力重現，或實機校準接近 8× 時加跑。
- 功能與效能皆須驗收。門檻依實機基準訂定，自動化結果單獨標示。缺少實機或其他證據時記錄待驗項目，不可只憑功能完成就結案。
- 不得以降低後照鏡更新率、畫質、物理或碰撞精度、車流密度來掩蓋效能問題。確有取捨必要時，只能先提供數據與方案，經維護者同意後才可修改。

## 本機環境
- 本機沒有安裝 Python（`python`、`python3` 只是 Windows 商店的空殼，執行會失敗）。批次改檔、文字處理不要用 Python，改用 Node.js（`node`）、PowerShell 或 Edit 工具。
- 使用者不開 IDE，啟動方式是點兩下根目錄的 `start.bat`（會檢查 Node、執行 `node server.js --open`；伺服器確認連得上 8765 埠才開瀏覽器）。
- 埠：HTTP `8765`（電腦）、HTTPS `8766`（手機，自簽憑證放在 `.cert/`，由 `server.js` 用 Git for Windows 內附的 openssl 自動產生）。

## 記憶
- 記憶放在 `.agents/memory/`，依主題分檔，索引見 `.agents/memory/README.md`。

## 專案技能
- 主代理與子代理處理遊戲引擎相關工作前，先看 [game-engine 使用方式](.agents/memory/reference-game-engine-skill.md)，再讀取專案內的 `.agents/skills/game-engine/SKILL.md`。

## 程式碼知識圖譜（可選）
- 本機若有 Codebase Memory MCP，查符號定義、呼叫鏈、影響範圍、跨模組結構時可用，專案名 `bus-simulator`。簡單任務（單檔小修、已知位置、文字或樣式）直接用 Glob／Grep／Read，不必用。
- 沒安裝 MCP 或索引過期時，改用一般搜尋，開發與驗收流程不變。圖譜結果與原始碼不符時以原始碼為準。
- 使用前先確認索引狀態；索引的排除項目、自動更新與手動重新索引流程見 [codebase-memory 使用方式](.agents/memory/reference-codebase-memory.md)。

## 工作紀錄
- 每次做了什麼工作，都要記錄在【.agents/memory/worklog.md】。
- 標題為「工作日誌」，內容由上到下為舊到新，同一天寫在一起，底下用列點呈現。
- 寫完工作日誌後，檢查本次內容是否重要（使用者偏好、慣例、測試陷阱、踩過的坑、未完成事項等）；重要的就依主題寫進【.agents/memory/】對應檔案並更新 README.md 索引。README.md 最上方的「最後整理時間」只在「更新各檔現況、整理 worklog」時更新（年月日加時分），不用每次改檔都改。寫入前先看既有記憶，內容不可重覆（已有就更新該檔，不要新增）。
- 所有 md 檔（含 AGENTS.md、memory/）不可寫入機密資訊（帳號、密碼、token、API key、憑證內容、電腦的實際 IP 等）。寫入前與修改後都要檢查。

## 測試
- 測試前先確認 `http://localhost:8765/` 是否已可連線。需要啟動時，在背景執行 `node server.js`。大部分回歸測試與截圖比對用 Node 直連無頭 Chrome CDP 即可；需要細看內容（如 console、network、DOM snapshot）時再連 Playwright MCP（先呼叫 `browser_tabs` `action: "list"` 確認 Chrome 可控，再用 `browser_navigate` 開啟該網址）。測試時不用截圖（要確認版面或外觀時才截）。**測完要把自己開的背景伺服器關掉；使用者自己開的（埠已被占用、或網頁已經連得上）不要關，除非改了 `server.js` 或 `start.bat` 一定要重啟，才先說一聲再重啟。**
- 自動化的分頁畫面更新率很低（約每秒 1 格），不能靠真實時間測行駛。改用主控台的 `__sim.step(n)` 同步推進模擬，細節見 `.agents/memory/reference-testing-tips.md`。
- 觸控手感、旋轉手機轉向、聲音只能由使用者在手機上實測，回報時要明講哪些沒測到。

## 發現 bug 時
- 可自行修正。
- 修正後重整頁面即可（`server.js` 回應 `Cache-Control: no-store`，不會有快取）。改了 `server.js` 或 `start.bat` 才需要重新啟動。

## IndexedDB 快取版號（`js/geom-cache.js`）
- 僅在實際改動到會寫入 IndexedDB 的資料內容或序列化格式時才升 `CACHE_VER`（例如 `city-bundle` 內的靜態城市網格／`OBSTACLES`／`BUILDINGS`／`aoMap`／立面貼圖、`cells.js` `packCellData` 分格資料、`traffic-models` 車模幾何、`scenery.js` 快取貼圖）；純物理、規則、HUD、著色器或未入快取的網格改動不必升版，避免無謂清空手機快取。
- 升版後須以原生 `Math.random` 連開兩次驗證：首開重建（`cityCacheHit: false`）、次開命中（`cityCacheHit: true`）且畫面像素與資料一致。

## 檔案格式
- 所有檔案使用 UTF-8（不含 BOM）。`start.bat` 用 CRLF 換行，其餘用 LF。
- 所有檔案（程式、設定檔、md、腳本，包含新建與修改的）的最後一行後面都不要多一個空白行，也不要補結尾換行；寫入或修改後檢查檔案尾端。