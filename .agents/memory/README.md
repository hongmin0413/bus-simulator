# Memory 索引

最後整理時間：2026-12-26 19:21（只有做「更新各檔現況、整理 worklog」這類整理時才更新，單一檔案的修改時間看檔案本身）

**讀 GitHub Issue 前**：先讀 [feedback-user-preferences.md](feedback-user-preferences.md) 的「GitHub Issues」段，照裡面的公開 API 讀取，不需要 `gh` 或登入。

| 名稱 | 內容 | md 指向 |
|---|---|---|
| worklog | 工作日誌（舊到新，同日合併，列點） | [worklog.md](worklog.md) |
| project-status | 目前做到哪：#33 環境條件與 #37 調整交接（分支 feat/issue-33，已推送、未併入 main）、#12 第二十二版交接與待實測清單、分支與進度、#17 車流轉彎與燈具、大客車正式整合、車門與乘客對位、前擋接縫、門框與儀表台閃爍、倒檔頭部回正、交替換握、舵角微調與跟趾動畫、碰撞輪廓、站名連動及本機同步比較、第一人稱操作介面、自由駕駛三鏡與輪胎接地、窄 A 柱與轉頭視角、折門、後排階梯與市區車前後門刷卡機、投幣箱及站名板、教練車配色偏好、車內外 LED 看板、安全帶與前後座亂數乘客、四車種外觀、內裝與亂數車牌、窗框接縫、行人乘客整合與實機待驗、#19 設定、#20 偏航重算、離站直行、轉彎與圓環語音去重、#11 和 #22 同步與 PR 順序、台灣街景四階段、上游畫面對照、待辦的診斷開關、市區交通、總站、關卡選單啟動、結算主按鈕與 HUD、駕訓班現況、尚未實測、待辦與想法 | [project-status.md](project-status.md) |
| feedback-user-preferences | 使用者偏好與工作方式：什麼時候可以 commit、圖檔命名、效能與扣分原則、溝通、GitHub Issues 網址與範圍指令、git／分支規矩、遊戲設計與操作圖示要求、功能要對應真實情況、駕訓班場地工作方式、示範停點 | [feedback-user-preferences.md](feedback-user-preferences.md) |
| reference-driving-model | 動力、煞車、排檔、離合器、方向燈自動熄滅、平順度扣款、鍵盤轉向速度、司機換手方式與實測數據；調手感前先看 | [reference-driving-model.md](reference-driving-model.md) |
| reference-city-roads | 城市俯視圖與路線圖配色、北環大道東端折返與擋牆、迴車圈草坪、東側森林及海岸、小地圖及站名、全市行人號誌端點、#12 自強路 73° 斜交路口、第二十二版自強路分段坡度、雙側護欄斜撞與 PNG 設計圖、箭頭對齊與平行道路定位、第二十版平行前框及互動與靜態衛星疊圖、停止線與山腰長弧、設計圖同步和本機隱藏、林帶碰撞與坡度、車流停讓與試轉驗證、山坡路圓弧、衛星圖量測與坡底街景複核、斜視圖與機車停等區、估坡與確認流程、#11 海濱路網、圓環匯入與出口、路線對照、斜停止線、方向號誌、#22 路口淨空與待轉匯入、單左轉與出站換道、車道介面、驗收、路網重規劃決定 | [reference-city-roads.md](reference-city-roads.md) |
| reference-world-model | 道路與座標模型：格子座標與世界座標、三種道路規格、路口尺寸、後輪與乘客腳踏面、機件平台、停放車輪面、遠景路面深度、城市外牆與反光牌碰撞、圍牆接縫與燈光、青禾總站與入口標誌、兩張場地圖、行人燈步態、號誌點陣倒數與車輛碰撞；改道路或新增場景物件前先看 | [reference-world-model.md](reference-world-model.md) |
| reference-driving-school-map | 大新店駕訓班場地參考：路線順序、使用者描述的走法、衛星圖、兩端迴轉比對、俯視圖與照片位置（images/driving-school/，不提交）、場地形狀 | [reference-driving-school-map.md](reference-driving-school-map.md) |
| reference-driving-test-spec | 大客車場考官方規格：S 型規格表、評分表（70 分及格）、沒查到的項目、資料來源 | [reference-driving-test-spec.md](reference-driving-test-spec.md) |
| reference-driving-exam-steps | 大客車考照要領（使用者提供）：各步驟怎麼開、方向燈打在哪、方向盤轉幾圈 | [reference-driving-exam-steps.md](reference-driving-exam-steps.md) |
| reference-driving-school-rules | 駕訓班畫法規則與硬性要求：安全島／黃線配黑管／白線分工、各項目現行尺寸、還不確定的；重做場地前必讀 | [reference-driving-school-rules.md](reference-driving-school-rules.md) |
| reference-driving-school-level | 駕訓班關卡做法：教練車、架構與座標、判定與扣分、坡道起步、測試方法 | [reference-driving-school-level.md](reference-driving-school-level.md) |
| reference-autopilot | FSD 自動駕駛：按鈕行為、輸入接管、停穩關門與起步檢查、暫停與手動移動後續接、各段路線、整條重跑驗證、示範方式、追蹤演算法、最佳紀錄分類 | [reference-autopilot.md](reference-autopilot.md) |
| reference-game-engine-skill | 每次需要時讀取本機 game-engine 技能，並依本專案架構與手機需求調整做法 | [reference-game-engine-skill.md](reference-game-engine-skill.md) |
| reference-codebase-memory | 程式碼知識圖譜（可選）：何時用與不用、索引設定與排除項、確認索引狀態、自動更新、手動重新索引、不開 persistence 的原因 | [reference-codebase-memory.md](reference-codebase-memory.md) |
| reference-environment | 時段與天氣（#33）：使用者決定、亮度來源、共用著色器與發光材質、路燈與總站燈、店家營業時間、車側燈、效能改善方向、雨與雨刷、大燈鈕三段、雨天行人與騎士、車窗明暗、燈光扣分依據、濕路抓地力來源、測試 | [reference-environment.md](reference-environment.md) |
| reference-traffic-performance | #33 第 4 組整合與掉包測試、四環境像素與雨夜逐輪對照、號誌候選群與車燈分段上傳、四場景 rAF 對照、車輪滾動與轉彎碰撞回歸、四車種與人物正式整合、滿載效能、GC 和切關、方格裁切與記憶體、頂點壓縮與圖集限制、開頁時間、對照 main 的結果、人物減面、三角形上限、junctionJams 超時追查與直行讓機車回歸、雨天路口卡住的五個原因、#16 與 #14 基準、圓環與計分板效能、鏡面與主畫面 VAO 共用緩衝、遠距行人與碰撞回歸、台灣街景 CPU／GPU 與緩衝對照、單左轉及 #11、#22 同步前後量測、同車流重播與五種子長跑、逐鏡像素、切關與實機待驗項目 | [reference-traffic-performance.md](reference-traffic-performance.md) |
| reference-testing-tips | 換行字元設定、碰撞與扣分測試、OG 圖中央車站構圖與號誌更新、兩版比較工具與手機 JSON 比較、測試注意事項：無頭 Chrome CDP、#32 場景回歸、`__sim`、手工車輛與號誌初態、開發模式 `__DEBUG__`、手機尺寸與命中測試、鏡面像素回歸、模擬手機安全區、碰撞形狀對模型外形比對、實體鍵盤怪行為、改場地檢查清單、俯視圖畫法、暫存測試工具、換行與改檔陷阱、手機 ?fps 實測、`perf-diagnostics`、`frames` 起訖雜湊、影格計時與長間隔、電腦模擬手機效能的環境與校準、兩台量測電腦（Acer、ASUS）的規格與基準數字、渲染改動的驗收流程、單獨畫一台車的做法與遠景零件逐件比對、og-image 重拍 | [reference-testing-tips.md](reference-testing-tips.md) |
| reference-phone-access | 在手機上玩：為什麼要 HTTPS、自簽憑證、連不到時的排查、GitHub Pages、改圖示要加版本參數 | [reference-phone-access.md](reference-phone-access.md) |

其他記憶請依主題分檔（例如 project-*.md、feedback-*.md、reference-*.md），並在此表格新增一列。