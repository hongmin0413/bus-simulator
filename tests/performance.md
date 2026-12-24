# 效能診斷 ?performance 使用說明

在遊戲網址後面加 `?performance`，畫面上方中央就會出現效能數字。這是給自己測試、比較改版前後用的，平常玩不用開。沒加參數時診斷程式完全不載入，不影響遊戲效能。

## 怎麼開

| 網址 | 用途 |
| --- | --- |
| `https://hongmin0413.github.io/bus-simulator/?performance` | 線上版，精簡顯示 |
| `…/?performance=detail` | 一開始就打開詳細頁，並開啟「分類」統計（較耗效能，只在找問題時用） |

本機測試時把網址換成 `http://localhost:8765/`（電腦）或伺服器列出的 HTTPS 網址（手機，埠 8766）。

## 精簡畫面怎麼看

約每秒更新一次。預設只顯示前 3 行，在詳細頁按「HUD：小」切成「HUD：大」才會顯示全部 7 行：

1. **FPS｜影格 P95・P99**：每秒幾格，以及最近 600 格裡最慢的 5%、1% 那一格花了幾毫秒。FPS 看平均，P95／P99 看卡頓；60 FPS 時一格約 16.7 ms。
2. **CPU 工作（最長）｜GPU**：一格裡 JavaScript 跟送出繪製指令花的時間；GPU 是顯示卡實際畫這一格的時間。兩者**不能相加**，它們是同時在跑的。
3. **模擬・鏡子・主畫面・其他**：「其他」是整格 CPU 工作減去前三塊，包含 HUD、小地圖、音效、號誌、車身矩陣與鏡頭配置。
4. **Draws／三角形**：每格總共送出幾次繪製、畫了多少三角形（含所有後照鏡）。數字越大，手機越吃力。
5. **GPU 主・左・右・圓・倒車**：每個鏡頭各自在顯示卡上花的時間。顯示 `N/A` 表示這台裝置不支援 GPU 計時，`—` 表示那個鏡頭目前沒在畫。
6. **鏡面 Hz**：各後照鏡、倒車螢幕每秒更新幾次（鏡子輪流更新，不會每格都畫）。
7. **Geo・Tex・Programs**：記憶體裡的幾何、貼圖、著色器數量。長時間開著，這些數字應該穩定；一直往上漲表示有東西沒釋放。

## 詳細頁

點一下上方數字就會打開詳細頁，再點「關閉」收起來。

- **60 秒／30 秒／30 分／不限時**：開始正式記錄，都會先暖機 10 秒（剛載入時的數字不準，不算進去）。「停止」結束記錄、數字凍結；「重置」清掉重新累積。
- **複製摘要**：幾行文字，只有每一段的總結（FPS、影格 P50／P95／P99、超過 33／50 ms 的格數、CPU 分項、GPU 各鏡頭、Draws、鏡面 Hz）與資源起訖、載入時間。適合直接貼進對話比較前後版本。
- **下載量測結果**：下載 `.md` 檔，可直接上傳到筆記本當來源。上面是摘要表（測試時間、裝置、電量、FPS、CPU、各鏡頭、長格與錯誤明細），最下面的 `json` 區塊是完整原始資料。除了摘要的內容，還有**每秒一筆**的數字（就是上方 7 行，最多記 2 小時）、切換紀錄、裝置／瀏覽器／顯示卡／解析度、資源最高值、分類表與容量估算。長測一定要下載，才看得出第幾分鐘開始變慢。
- **估算容量**：估算幾何、貼圖、鏡面畫面大概佔多少顯示記憶體。按下後詳細頁裡「JS Heap」下面會多一行「容量估算」細項。下載量測結果時會自動估算一次，不用先按。
- **分類：開／關**：把繪製次數與三角形依「建築、車流、行人、號誌…」分類。植栽、分隔島、牆面、燈桿與燈殼已合併繪製，合計在「城市分塊」；「號誌」只計動態燈面。開著本身會吃一點效能。
- **HUD：小／大**：按鈕顯示目前大小，按一下切換。預設「小」只有前三行（FPS、CPU／GPU、CPU 分項），避免擋畫面；「大」顯示完整 7 行（會記住設定）。

詳細頁也會列出：各段的平均、P50／P95／P99、各鏡頭的 draws 與 CPU／GPU 時間、模擬是否掉步、車與行人數量、JS 記憶體（Heap）、資源數量的起訖與最高值。

記錄時會依「狀態｜關卡｜倍速」自動分段，例如 `drive|L3|1x`（自己開）、`fsd|L4|2x`（自動駕駛）、`pause`、`menu`。換關、切到背景再回來的那一格不會混進任何一段，會另外列在「切換」。

## 建議的實測流程（手機）

1. 手機橫放，關掉省電模式，充電狀態盡量一致（發熱、降頻會影響結果）。
2. 開 `?performance`，進要測的關卡（下載的檔名會自動帶關卡與台灣時間，例如 `perf-L4-20261209-1638.md`，不用改名；版本由分析時依網址與時間對照 git 紀錄；GitHub Pages 若改成別的分支測，貼結果時說一聲是哪個分支）。
3. 開車到要測的地方，打開詳細頁按「60 秒」，照平常方式開車（或開 FSD，比較好重現）。
4. 記錄結束後按「複製摘要」，必要時「下載量測結果」。
5. 改版後，用**同一支手機、同一關、同一段路、同樣的鏡頭與倍速**再測一次，兩份摘要對照。
6. 要看發熱或長時間穩定性，用「30 分」，注意 FPS 是否越跑越低、Geo／Tex／Heap 是否一直增加。

**比下載的檔案就夠**：改版前後各下載一份，在電腦執行 `node tests/perf-compare.mjs 修改前.md 修改後.md`（以前下載的 `.json` 也能讀，可以混用）。它會先檢查兩次的手機、畫布、模式、充電狀態與起始溫度是否可比，再列出各段差異、記憶體、載入時間，以及開頭和結尾的變化。

## 怎麼判斷是哪裡慢

- **FPS 低、CPU 工作很大**：JavaScript 太重（模擬、車流、碰撞或送出太多繪製）。看第 3 行哪一塊最大。
- **FPS 低、CPU 工作不大、GPU 很大**：顯示卡畫不完，通常是三角形太多、解析度高或透明物件多。看第 5 行哪個鏡頭最重。
- **FPS 掉到約 30，但 CPU、GPU 都沒變**：多半是手機發熱降頻，或瀏覽器限制更新率。
- **長時間後數字越來越大**：可能有東西沒釋放，看 Geo、Tex、Heap 是否持續上升。
- **P99 很高但平均正常**：偶發卡頓，可能是垃圾回收（GC）或第一次載入某個著色器。

## 注意事項

- GPU 時間是遊戲在顯示卡上畫圖的經過時間，**不是**顯示卡使用率、耗電或溫度。
- 有些手機或瀏覽器不支援 GPU 計時，會顯示 `N/A` 並寫出原因，這是正常的。
- 診斷本身也會吃一點效能（精簡模式很小，分類開啟時較多），比較前後版本時要用同一種模式。
- 電腦上的結果只能看相對比例，正式效能以手機實測為準。

## 自動化測試（電腦）

先開本機伺服器（`node server.js`）。`perf-diagnostics.cjs` 模擬手機橫放 844×390、像素比 2，亂數固定，由腳本一格一格推進。各模式可指定 `--url=http://localhost:8765/`、`--port=9441`（Chrome 除錯埠）與 `--chrome=<執行檔>`。

開啟分類（`?performance=detail`）時，匯出 JSON 的每秒紀錄有 `cpuPartsMsPerFrame`，單位為每格平均毫秒：

- 模擬：公車、規則與載客服務 `busRulesService`，車流 `vehiclesIncludingVisuals`，行人 `pedestriansIncludingVisuals`。
- 鏡子和主畫面：逐鏡準備行人 `pedestrianVisuals`、車流 `vehicleVisuals`、城市 `cityVisuals`。這些時間已包含在繪製提交裡。
- 其他：`hudMap`、`audio`、`lights`、`worldMatrix`（公車模型）、`cameraLayout`。

每秒也記錄物理步數 `steps`、遠距批次數 `farBatches`、每秒模擬時間 `simMsPerSecond` 和每步耗時 `simMsPerStep`。低 FPS 時一格可能補跑多步，比較模擬成本要看每步或每秒。

- `node tests/perf-stats.mjs`：統計計算的單元測試。
- `node tests/perf-compare.mjs 修改前.md 修改後.md`：比較兩份下載的量測結果，`.json` 也能讀。
- `node tests/perf-report.mjs 舊檔.json`：把以前下載的 JSON 轉成同檔名的 `.md`，原檔不動。
- `node tests/version-compare.cjs <模式> --base=舊版網址 --url=新版網址`：兩版在同一個瀏覽器裡交錯比較。`perf` 比 CPU 與 GPU，`pixels` 逐像素比主畫面與鏡子，`memory` 量主記憶體（`--owners` 列出是哪段程式占用），`context` 測顯示卡重置後畫面能否還原，`load` 比載入時間，`long` 長時間行駛。用法寫在檔案開頭。
- `node tests/perf-diagnostics.cjs check`：在真實遊戲迴圈裡檢查診斷數字是否正確、沒開時是否完全不載入。
- `node tests/perf-diagnostics.cjs bench`：跑固定場景的基準測試，可加：
  - `--runs=2`、`--scenes=L4,L2`、`--frames=360`、`--out=檔名`
  - `--mode=detail`：多一份分類表（哪一類物件畫了幾次、幾個三角形）
  - `--ab=參數`：同一版本交錯比較原網址與加上其他網址參數的成本
  - `--cpu=1,2,4`：在 CPU 放慢 1、2、4 倍下各跑一次，模擬手機算得比較慢。驗收固定三種都跑
  - 預設場景含 L4（3-2 市區）、L4hill（3-2 自強路斜坡）、L5（3-3 尖峰）、L1（駕訓班）
  - `--isolate`：three.js 建物件用另一組亂數，改模型前後車流照樣相同，比較繪製次數用（會拖慢 CPU 計時，不要拿來比 CPU）
- `node tests/perf-diagnostics.cjs calibrate <手機的基準 ms>`：手機先開 `tests/cpu-bench.html` 按「開始」得到一個數字，電腦用它找出要放慢幾倍才接近這支手機，之後 `bench --cpu=1,<倍數>` 比較改前改後。
- `node tests/perf-diagnostics.cjs overhead`：比較未開／精簡／詳細三種模式的診斷本身成本。
- `node tests/perf-diagnostics.cjs cpu`：整合原 `frame-benchmark.cjs`。正式迴圈跳過 WebGL 繪製，第 4 關靜止與移動各 1000 格，輸出 CPU 平均、P50／P95／P99、初態雜湊、GC 次數與耗時，以及 5 輪切關後的堆積與繪製資源。舊版用另一個 worktree 和伺服器埠，透過 `--url=` 交錯跑。
- `node tests/perf-diagnostics.cjs traffic-run --seeds=1614,7,41,77,2026 --seconds=1800`：不繪製，每 60 模擬秒把公車移到下一處號誌路口旁，讓各區車流輪流啟用。每 300 秒記錄各車種台數、啟用數、受阻步數 `blocks`、互卡擦撞 `crashes`、清除 `removed`、補車 `retries`／`failures`／`pending`、號誌末段預判停等 `windowHolds`、連續禮讓超過 45 秒 `deadHolds`。

比較不同版本要核對種子與初態雜湊。站位會影響違停生成，即使同種子也可能出現不同車流。

自動化測試的影格間隔與鏡面 Hz 是模擬時鐘算的，只有 CPU、GPU、draws、三角形是真實量到的。CPU 放慢只影響 JavaScript，繪製在另一個 GPU 程序不受影響；發熱降頻也模擬不出來，所以電腦上只能比改前改後的比例。

要看瀏覽器實際影格間隔，另跑 `node tests/phone-emulation.cjs frames --frames=1200`。這支工具會自行計時 CPU 與 GPU，請使用沒有 `performance` 參數的網址，避免重複計時。

### FSD 統計與長影格事件（`schemaVersion: 2`）
- 匯出 JSON 維持 `format: "bus-simulator-perf/1"` 相容並附 `schemaVersion: 2`。
- 保留原 `cpuMs`（主 `frame()` 回呼工作時間）語意，另新增 `trackedJsMsPerSecond`（主回呼＋FSD 同步步進＋FSD 決策 CPU 不重疊總和）、`raf`（`callbacks`／`rendered`／`capSkipped`）、`sim.actualSteps`／`actualStepsPerSec`／`targetSimRate`／`actualSimRate`，以及 FSD 段落專用的 `fsd`（`steps`、`stepCpuMs`、`decisionCpuTotalMs`、`cpuMsPerSecond`、`cpuMsPerFrame`、`yields`、`avgBatchSteps`、`wakeRaf`、`wakeTimer`、`clockResets`、`waitWallMs`、`backlogMaxWallMs`、`droppedWallMs`、`droppedSimMs`）。
- 每個段落補齊 `frameMs.p999`、`cpuMs.p999`、`overBudgetMs`、`frameThresholds` 與 `cpuThresholds`（`>33/50/100/150/200/250 ms` 與每分鐘率）；當單格間隔或工作時間 `>= 50 ms` 時寫入有上限（200 筆、`longFramesLost` 計超量）的 `summary.longFrames` 事件列表，含 `frameId`、`atMs`、`intervalMs`、`workMs`、`simMs`、`mirrorsMs`、`mainMs`、`steps`、`droppedMs`、`passCpu`、`busPose`、`activeCars`、`walkingPeds` 與資源數。

### 手機比較用的欄位（`schemaVersion: 3`）
- 每秒紀錄新增 `cpuProbeMs`（每 10 秒算一次固定工作量，數字變大代表處理器降速）、`pose`（公車 x、z、速度，用來找出在哪裡變慢）、`battery`、`contextResets`。
- `startup`：程式下載完（`modulesMs`）與可以選關（`readyMs`）的時間，兩者相減就是手機建模的時間。`battery`：記錄開始與結束的電量（iPhone 不提供）。`geometry`：頂點資料壓縮了幾份、顯示卡重置幾次、最近一次還原花多久。
- `memoryEstimate.mainMemoryArraysMiB`：主記憶體裡的頂點資料。iPhone 沒有 JS Heap，比記憶體時看這個。
- `meta.code`：各程式檔的大小，用來確認兩份是不是不同版本。`meta.hardware`：核心數與記憶體等級。
- 舊的 JSON 沒有這些欄位，仍可比較，缺的項目不列出。