# 測試注意事項

## 啟動與關閉
- 先看 8765 埠有沒有被占用。被使用者自己開的 `start.bat` 占用時直接用它測，測完不要關。
- 若首頁尚未可連線且埠未被占用，背景執行 `node server.js`。需要 Playwright 時才列出 Chrome 分頁，再開 `http://localhost:8765/`。伺服器啟動後若首次連線失敗，等就緒再重試。測完關掉自己啟動的伺服器和自己開的分頁。統一用 localhost，避免 IPv4 暫用埠耗盡與網站儲存空間分開。
- Playwright MCP 使用使用者層級設定。Codex 與 Claude Code 的自動命名輸出分別在 `%LOCALAPPDATA%/PlaywrightMCP/codex` 與 `%LOCALAPPDATA%/PlaywrightMCP/claude`。修改 MCP 設定後需重新啟動對應工作階段。
- 瀏覽器分頁被 45 秒逾時卡住後狀態會怪（結果一直是舊的），開新分頁再測。
- 使用者希望優先用獨立無頭 Chrome，不操作遊玩分頁。一般回歸測試用 Node 內建的 WebSocket 走 CDP：自己以 `--headless=new --remote-debugging-port --user-data-dir=<暫存資料夾>` 開一個 Chrome，`Runtime.evaluate` 執行測試、`Page.captureScreenshot` 截圖。腳本放工作階段暫存區，不提交。
- 改前改後比畫面：城市是 Math.random 隨機產生的，要先用 `Page.addScriptToEvaluateOnNewDocument` 換成固定種子的亂數，兩邊的建築才會一樣（車流仍會不同）。原版用 `git worktree add --detach <暫存路徑> HEAD`，在那裡以 `PORT=8775 HTTPS_PORT=8776 node server.js` 開，測完關掉並 `git worktree remove`。
- 瀏覽器回歸共用 `tests/helpers.js` 的 `seeded`、`tick`。`startLevel` 不重設 `app.time`，測號誌要指定起始秒數。手工車輛設好半邊、車道、偏移和車長後呼叫 `stopTargets`，讓斜停止線的 `ts`、`ts0` 和目標座標一致。測試支道車硬闖要直接 `enterRoad`，車流已無 `yieldT` 逾時放行。
- 測試不要寫死 `HALVES` 編號，新增道路會位移（#12 後 132、144 變成 134、146），改用道路代碼加起訖路口尋找。有車流的關卡另有 5 台山路車（`hillS`），不參與 `unjam`，算車數時要排除。
- `tests/routes.js` 的 `leg(3, 6, 7)` 沿道路中心偏移開下山，會跨雙黃線一次，黃燈判斷也可能搖擺而闖紅燈，屬於測試駕駛的限制。驗證山路要沿 `hill.js` 的 `ascent`、`descent` 開。
- 開發模式：使用者的 8765 通常不是開發模式（沒有 `__DEBUG__`）。不要動它，另外用 `NODE_ENV=development PORT=8785 HTTPS_PORT=8786 node server.js` 開一個，測完關掉。`__DEBUG__.fps` 在自動化分頁永遠約 1（rAF 每秒約 1.5 格），不能當流暢度；位置與物件數可信。
- 第一視角畫面是否跟車內同步：把車內頂點用 `camera` 投影到螢幕，比較不同姿態（路上、單側上人行道、前或後輪上去）下的像素位移；鏡頭若真的固定在車內，位移應為 0。
- 模擬手機瀏海／挖孔的安全區：Playwright 開 CDP session，`Emulation.setSafeAreaInsetsOverride({ insets: { left: 32, right: 0, top: 0, bottom: 0 } })`，`env(safe-area-inset-*)` 就會生效；測完送空的 insets 還原。
- 碰撞判定對模型網格的比對（2026-12-05）：用二分法把車推到 `collide.gap` 剛好為 0 的位置，取公車 `rig.mesh`（**車門在 `rig.doorRoot`，不在 `rig.ext` 底下，只取 ext 會漏掉車門、在門口量出假的間隙**）與車 `mesh` 的三角形（忽略 y<0.06 的假影子），只取兩者包圍盒重疊區（各外擴 0.5 公尺）內的三角形做頂點到三角形距離，並用三角形包圍盒距離剪枝。**不要不剪枝整批算**：公車外殼約 21 萬個三角形，曾讓分頁卡死數分鐘，只能從工作管理員砍 renderer。距離 0 時再往外二分找模型剛分開的位置，差值就是穿入深度。要找出是哪裡凸出：從四面與斜角對模型打水平射線（每 0.1 公尺），把命中點當極小的形狀，用 `collide.gap` 算它在碰撞形狀外面多遠，依高度與位置彙整。公車要用 `rig.mesh` 換到車身座標（反矩陣），碰撞形狀中心在 `(zr + zf) / 2`。
- 實體鍵盤的怪行為合成事件測不到：Windows 同時按住左右 Shift 可能只送一次 keyup。右側數字鍵與 Shift 一起按時，可能先送 `keyup ShiftLeft`，再送 `keydown Numpad2`（`key: 'ArrowDown'`、`shiftKey: false`），最後數字鍵放開才補回 Shift down。用 `dispatchEvent(new KeyboardEvent(...))` 重現整段，並在數字鍵按住期間推進 `__sim.step(n)`，確認離合器維持踩到底。
- 碰撞形狀對實際模型：機車等模型用 `traffic.buildMesh` 擺到同位置，用頂點到三角形的距離算實際間隙，跟 `collide.gap` 比。公車外殼含地上的假影子平面，y 約 0.02 的最近點是影子，要忽略。
- 量效能：`await import('/js/world.js')` 拿到同一個 renderer（同網址同一份模組），`renderer.info.autoReset = false` 後連續呼叫 view.js 的 `render` 量每格繪製次數與三角形數；`renderer.info.memory` 連續換幾輪關卡看幾何與貼圖數有沒有一直漲（新車色第一次出現會小幅增加，屬正常）。

## 自動化分頁的更新率很低
- 分頁通常不在前景，`requestAnimationFrame` 每秒約 1 格，遊戲時間幾乎不前進。改用 `window.__sim`（`js/main.js` 最下面）：`__sim.step(n)` 同步推進 n 格（每格 1/60 秒），直接設 `__sim.input.gas / brake / clutch`，呼叫 `shift`、`startEngine`、`toggleDoors`、`toggleHand`、`setSignal`，再讀 `bus`、`bg`、`eng`、`game`、`zone`。
- `step` 不會更新 HUD 文字與聲音；要看畫面就等 1 秒左右再截圖。
- 路是彎的：測行駛時每格先 `__sim.hold(lat)`（沿目前這條路自動轉向，lat 為離中線的距離，右側為正）再 `step(1)`。直行穿過路口要用 `hold(lat, true)`：路口裡 locate 會認成橫向道路，不加 true 會猛打方向盤撞上分隔島（2026-12-08 right-of-way 誤記「壓上分隔島」就是這個）；效能基準腳本維持不加，路線才跟舊版一樣。
- 位置判斷用 `__sim.bg`（格子座標），不要用 `bus.x / z`（世界座標）。擺放公車：`(await import('./js/state.js')).placeBusAt(x, z, h)`，參數是格子座標。**不要先套 warp 再傳**（2026-12-07 踩過：傳了世界座標，位置偏最多 4.5 m，跑到別條車道或撞樓，紅燈驗證全部要重做）；方向也傳格子方向 `Math.atan2(P.tx, P.tz)`。同一頁動態 import 拿到的是同一份模組。
- 開場引擎是熄火的：`input.clutch = 1` → `step(20)` → `startEngine()` → `step(70)`，再 `toggleHand()`。設定 `input.clutch` 後要 `step` 幾格 `eng.clutch` 才跟上。
- 整趟自動駕駛的測試腳本，停車後要記得重新走起步流程，否則會以為遊戲卡住。

## 手機版面與觸控（一定要做命中測試）
- 在已開啟遊戲的分頁裡加 iframe（`src="/"`、固定寬高、z-index 很大），用 `contentWindow.__sim` 與 `contentDocument` 操作，再用 zoom 截那一塊。
- 尺寸至少測 568×320、640×315（使用者的手機）、667×375、725×334、844×390、932×430。電腦全螢幕寬度測過不代表手機沒問題。看第一視角的視野（例如停在某處看不看得到號誌）也用這個 iframe：`startLevel` 後把 `bus.x／z／h` 設成要的位置（連設幾次、隔 0.3 秒），結算選單跳出來就把 `#menu` 藏起來再截。
- **直接對按鈕 `dispatchEvent` 會繞過「這個座標點到誰」的判定，按鈕被蓋住也測不出來**（曾因此把手機上按不到的手煞車與發動鈕推上線）。正確做法：`doc.elementFromPoint(x, y)` 取得該座標實際的目標，確認是按鈕本身或子元素，再把事件送給它。每個控制項檢查中心與四個角；按鈕有圓角，四個角要往內縮 7px 左右，貼著外框 2px 的點其實在圓角外面，會誤判成被蓋住。
- 只負責排版的外框（`#left`、`#right`、`#center`）不要設 pointer-events: auto；只有真正要按的元素才設。
- 踏板與排檔會呼叫 `setPointerCapture`，合成事件沒有真的指標，要把 `Element.prototype.setPointerCapture` 換成空函式、`hasPointerCapture` 換成回傳 true。多指用不同的 pointerId。
- 需要「按住」的按鈕（發動、喇叭）不要把 pointercancel、pointerleave 當成放開：手機長按可能被系統取消。
- 排檔桿的起點用目前檔位換算，不要量畫面上圓鈕的位置（有 0.09 秒動畫，同步推進模擬時位置會落後）。
- 轉向可以用 devicemotion 模擬傾斜：`dispatchEvent(new Event('devicemotion'))` 並掛上 `accelerationIncludingGravity`；先送一次角度 0 讓它校正。電腦的 `screen.orientation.angle` 是 0。

## 駕訓班
- 場地座標、擺放公車、`__sim.school`：見 reference-driving-school-level.md「測試方法」；整條路線用 FSD 重跑：見 reference-autopilot.md。
- **改完場地的檢查清單**：①載入頁面後 `(await import('./js/school.js')).ISSUES` 要是空陣列（`park`／`alley` 等是線碰到安全島；草地已不畫，`LAYOUT.checkGreen()` 用不到）②真 FSD 整條跑完 100 分、`school.log` 沒有扣分 ③重畫俯視圖 ④用駕駛座畫面對照該項資料夾的照片。
- **俯視圖畫法**（2026-12-07 起成品是 `images/design/駕訓班地圖.png`：同樣畫法，上方留 70 px 寫標題，編號畫在 `school.js` 的 `SIGNS`（項目立牌位置，順序同畫面編號），場地上只畫白底深藍圈的編號（①～⑪），圖下方另列「編號＋項目名稱」兩排（使用者要求）；柏油三角形要加同色 1.2 px 描邊，不然三角形接縫會出現紋路。用 browser_evaluate 的 filename 把 dataURL 存成檔案再用 node 解碼）：用 `LAYOUT.lists`（平面三角形陣列 x,y,z）在頁面畫 canvas（z 往右、x 往上，寬 2100、高約 580，`BOUND` 四邊各留 6 公尺灰色；寬 1049 時黑管旁黃線會糊掉），轉 base64 POST 給臨時 node 小伺服器（收完自己結束）寫到 `images/design/駕訓班俯視圖-無標籤.jpg`；不要複製截圖暫存檔（會複製到舊的）。顏色用實際材質色（場外 8a857a、場地草地 6f9d5b、柏油 3b3e44、白線 e2e2e2、黃線 f2c200、黑管 050506）。**三個坑**：①先 `await __sim.startLevel(0)` 讓場地建好再讀 `LAYOUT.lists`（只 import 模組時 `GREEN` 還沒清掉，會多畫遊戲裡不畫的草地帶）；②`GREEN` 不要畫；③三角形要一個一個 `beginPath/fill`，不能全部塞同一條路徑（方向相反的三角形會互相抵消，安全島內部變草地）。要求見 feedback-user-preferences.md。
- **俯視圖重畫（2026-12-13 起）**：城市圖以 roadnet 資料平面繪製、駕訓班圖以 `LAYOUT.lists` 繪製，顏色取自遊戲現行材質；不要拍正交鏡頭畫面（坡道會被裁掉、檔案大）。上面「俯視圖畫法」的顏色表已過時，細節見 worklog 2026-12-13。
- **衛星疊圖的坑**：疊圖工具每次頁面重新載入後對位會歸零，畫之前一定要先套「整張轉 +2.6 度」（以遊戲座標 (20, 0) 為軸，見 reference-driving-school-map.md）；忘了的話北端會偏好幾公尺（2026-12-01 踩過，使用者問「對照圖怎麼突然差這麼多」）。
- **檔案換行**（2026-12-22 根治）：根目錄 `.gitattributes` 固定用 LF（`.bat` 用 CRLF），還原檔案或 stash 不會再變 CRLF，不必手動轉。以前全域 `core.autocrlf=true` 會寫成 CRLF，轉回 LF 後檔案大小與 git 索引不同，SourceGit 就列出一堆「僅有換行字元差異」的檔案。若又出現，用 `git diff --quiet -- 檔案` 確認內容相同，再 `git add` 該檔重新登記，不會暫存任何內容。
- 載入時間：先下載約 20 個 JS（含 1.2 MB 的 three.js）再執行，電腦約 0.7 秒、手機會慢好幾倍；`performance.mark('app-ready')` 方便量。

- 自己包一層 `ap.steps` 跑 FSD 時，`fsdRun()` 開頭會把 `pace` 設回 1，要在呼叫之後才設 `ap.pace = 0`，不然照真實時間跑（約 8 分鐘）；改對後約 15 秒跑完。
- 斷言要實際開過去，不要只測幾何函式：安全島抬升的函式正確，但 `bus.js` 在呼叫前就先返回，只有實際行駛的測試抓得到（#37）。

## 改檔的陷阱（都真的踩過）
- **改 `school.js` 這種大檔，不要用「切字串再拼回去」（slice 加 indexOf）改**：2026-11-28 一次寫錯把檔案截到只剩 453 行。一律用有 includes 檢查的 replace；大改之前先 cp 一份備份。Claude 的 file-history 只備份用 Edit／Write 工具改的檔，用 bash／node 改的不會備份；救援方法是從對話紀錄（`.claude/projects/…/*.jsonl`）抽出每道改檔指令，從 git HEAD 起在暫存目錄照順序重播。
- 用 node 的 `String.replace` 改檔時，替換字串含 `$'`、`$&` 等會被當特殊樣式展開（曾把 `hud.js` 搞壞）；一律用 `replace(a, () => b)`。
- 在程式碼同一行中間插 `//` 註解會把後面的程式碼整段吃掉（`node --check` 不會報錯，曾讓 FSD 的 `pace` 沒設定、`kerb` 一行失效）；插註解一律用 `/* */`，或放在行尾且後面沒有程式。
- 改完程式要在瀏覽器實際載入一次並看主控台：`node --check` 抓不到「常數在宣告前就被使用」這類載入時才出現的錯誤。

## 其他
- 測結算畫面會寫入 localStorage 的最佳紀錄；駕訓班的 `bus-best2` 不用刪（使用者說的），`bus-best`（舊）的假資料要刪。
- 更新 og-image 時固定沿用中央車站原構圖、站旁公園及標題，不隨新增道路改拍攝地點。站旁是不是公園由亂數決定（約 13%），要在載入前固定 `Math.random` 種子，挑 `BUILDINGS` 在 x 112～205、z 108～150 沒有房子的城市。2026-12-26 用種子 111（產生器同 `s = imul(s, 1664525) + 1013904223`）與 `startLevel(2)`（新手練習，路線牌 31），城市生成改過就要重找。用真實影格推進，不要呼叫 `__sim.step()`：背景 Worker 的快照不含車輛路徑，接著同步步進會在 `updateCars` 丟例外。直接呼叫 view.render 拍攝前要先跑 world.updateLights()，否則車用號誌仍是初始全暗狀態。
- 要把畫面存成圖檔：較簡單的做法是 Playwright 把視窗設成 1200×630、隱藏 `#hud` 並觸發 resize（後照鏡跟著關）、`world.js` 的 `beam.scale` 設成極小藏光柱、`app.camMode = 1` 調 `app.orbit`，標題用 DOM 疊上後直接 `page.screenshot`（2026-12-04 重拍 og-image 用這個）；2026-12-07 新路網重拍：新手練習第 1 站、orbit { yaw: -2.88, pitch: 0.34, dist: 16 }、左側深藍漸層＋白色大標＋黃色副標（startLevel 後公車在總站，要用 state.js 的 placeBusAt(warp(149, 111.17)，朝 +x) 放到中央車站站位），直接用 browser_take_screenshot 的 filename 存到 images/og-image.png（2026-12-18 改用無頭 Chrome CDP：`Emulation.setDeviceMetricsOverride` 1200×630，`placeBusAt(149, 111.17, Math.PI / 2)` 不要 warp，其餘同上，`Page.captureScreenshot` png）。另一種：把 `app.running` 暫時設成 false 後呼叫 `view.render(0)`，同一段程式裡立刻把 WebGL 畫布畫到另一張 2D 畫布，再用 fetch 把 data URL 送到暫時開的本機 Node 接收程式存檔。

- 單看某車種外觀（2026-12-18）：在無頭 Chrome 裡 `__sim.app.running = false`，用 `world.js` 的 `THREE` 與 `renderer` 另建場景（半球光加平行光）、加 `traffic.buildMesh(kind)`，`renderer.render(場景, 自己的鏡頭)` 後同一段程式立刻 `drawImage` 到 2D 畫布取 dataURL。把 `buildMesh` 的車加進主場景不會畫出來。

- 測試自己用 `addTrafficCar` 放車、又會讓出主執行緒（`tick()`）時，先設 `sim.app.paused = true`，不然遊戲迴圈會照 Sim Worker 的名單把車清掉。`turn-areas.js` 的 `wrongAll()` 曾因此誤報雙黃線（2026-12-26 已修）。

## 測不到的項目
- 手指實際的手感、旋轉手機、聲音、手機溫度與流暢度。回報時要明講。
- Chrome 的鏡面回歸在獨立分頁的關卡選單執行 `(await import('./tests/rendering.js')).run()`。先驗證索引網格還原後所有頂點屬性與 `drawRange`。換關、改鏡框、重新入 R 檔、改候車人數時，先留舊畫面，再把首格和強制重拍比對，要求新舊像素確實有差異。鏡子比主畫面先畫，若只比重拍就抓不到舊候車名單。讀像素的時間不可用作 GPU 效能資料。

## 衛星圖疊圖
- 2026-12-02 簡單做法：以 `俯視圖/衛星圖-已轉正.jpg`（2700×560，已轉好、格線已畫在圖上）當底，用 `LAYOUT.lists` 的 ASPHALT（洋紅半透明）、WHITE、YELLOW 三角形畫上去，遊戲座標到像素：x = 1379 + z×10、y = 379 − (x−20)×10（10 像素＝1 公尺）。不用再套轉角。使用者在貼圖上畫標記時，用圖裡已知的兩條線（例如換檔起終點 45 公尺）量像素比例，比自己估準；標記在衛星圖（沒疊我們的線）上時誤差大，要在疊圖上對照我們的線再確認。
- 伺服器不給 `.agents/` 底下的檔案（403）。做法：暫時開一個本機 node 小伺服器（另一個埠、加 CORS）讀圖片並收 POST 存檔，在遊戲分頁用 canvas 畫衛星圖，再用 `LAYOUT.lists` 的三角形照「遊戲座標 → 全景像素」的轉換畫上去，`canvas.rotate` 轉成場地方向。對位數字見 reference-driving-school-map.md。

- **常用的暫存測試工具**（放 scratchpad，換電腦要重寫）：本機 node 小伺服器（8790，CORS，`?f=tool:檔名` 給 scratchpad 的腳本、`?f=圖檔` 讀寫 images/driving-school）；`run.js`（`RUN(stages)` 背景跑 FSD、`RES()` 回分數與扣分位置）；`steer.js`（每格記方向盤 `__st`、`SPIKES()` 找急打）；`shot.js`（`SHOT({cam, look, fov, W, H})` 用另一台相機截圖）。用完把小伺服器關掉。
- **FSD 整條跑的時候分頁會整個凍住**：`ap.pace = 0` 時 `steps` 只用 await（微任務），從頭到尾不讓出主執行緒，路線卡住時要跑到 6000 步上限才結束，分頁會無回應、工具逾時，連關分頁都關不掉。測試時先把 `ap.steps` 包一層，每 300 步 `await new Promise(r => setTimeout(r, 0))`，再分次輪詢結果。
- **three.js 的 visible 一定要給 true／false**：`a && b` 可能得到 undefined，three.js 只有 `visible === false` 才不畫，undefined 會照樣畫出來；用 `typeof x.visible !== 'boolean'` 檢查，只看真假值的測試會漏掉（2026-12-03 方向燈全亮）。

## 開發模式診斷

- 在 PowerShell 執行 `$env:NODE_ENV = 'development'; node server.js`，開啟本機首頁，等載入完成再用主控台讀取 `window.__DEBUG__`，或用 Playwright 評估 `() => window.__DEBUG__`。伺服器只在開發模式為首頁加入標記，正式模式與 GitHub Pages 不會掛出這個介面。
- 每次讀取取得當下的快照。`player` 有公車世界座標、車頭角度（弧度）和速度（m/s）。`connection.online` 是瀏覽器的連線提示，`roomPlayers` 在目前的單機遊戲為 `null`。
- `fps` 約每秒取樣一次，第一筆之前為 `null`。自動化分頁的更新率不代表實機。`objectCount` 統計主 Three.js 場景內未被隱藏的節點，包含群組，不含場景根節點，也不是鏡頭內的物件數。
- 用 `__sim.step(n)` 推進模擬後重新讀取 `window.__DEBUG__`，可驗證模擬狀態。FPS 仍取自實際渲染。
- 手機效能實測：網址加 `?performance`（例如 `https://<電腦 IP>:8766/?performance`；`?fps` 已於 2026-12-17 #35 移除，舊紀錄裡的 ?fps 數字只供對照）會在畫面上方顯示每秒格數與每格 JS 工作時間（含提交繪製指令，不含 GPU 執行）；第二行把工作時間拆成模擬、鏡子、主畫面、其他。FPS 掉到約 30 但工作時間沒變，多半是 GPU 或發熱降頻；工作時間越來越大才是程式累積。
- 無頭 Chrome 沒有使用者手勢時 AudioContext 不會啟動，音訊時鐘停在 0；要模擬手機上音訊正常運作，啟動 Chrome 加 `--autoplay-policy=no-user-gesture-required`。

## 電腦模擬手機效能（只能看相對比例）
- 正式腳本：`tests/phone-emulation.cjs`（Node，遊戲伺服器要先開著；CDP 埠連不上就自己開無頭 Chrome，測完用 `Browser.close` 關掉並刪掉暫存設定檔）。
  - `node tests/phone-emulation.cjs perf [--rates=1,2,4] [--runs=2]`：每個放慢倍數的每格時間（中位數、P95、P99）、鏡子與主畫面分段平均、CPU 基準。
  - `node tests/phone-emulation.cjs calibrate <手機基準 ms>`：手機先開 `https://<電腦 IP>:8766/tests/cpu-bench.html` 按「開始」得到基準 ms（`tests/cpu-bench.js`，3 千萬次 `Math.sqrt` 累加、取最快一次）；腳本在電腦跑同一段，二分找出讓電腦基準接近手機（±10%）的放慢倍數，再用該倍數跑一次第 4 關。
  - `node tests/phone-emulation.cjs draws`：主畫面與鏡子每次的繪製次數與來源。`draws`、`perf` 和 `frames` 建立場景時把 Three.js 建物件用的亂數（generateUUID）跟遊戲亂數分開。後兩者在正式計時前切回同一個遊戲亂數產生器，避免取呼叫堆疊干擾計時。
  - `node tests/phone-emulation.cjs frames --frames=1200`：先以 `testFrame(0)` 畫出起點，避免進關到開始計時的差異改變補步格號。每次 rAF 推進固定 16.7 ms，暖機 120 格，每 100 格換位置。加 `--rate=4` 可放慢 CPU 並記錄 `benchMs`。同一支腳本、相同格數先核對 `hash`（建築、車流、行人初態）及 `endHash`（車流、行人、公車位置和得分終態）；若修改了行為，須追查差異首次出現的位置。`interval` 是 rAF 間隔，`cpu` 含提交指令，`gpu` 為 WebGL 2 非同步計時，三者不能相加。檢查 `glError`、`over50`、逐鏡 `mirrorGapFrames`、`gpu.n`；計時擴充不可用或 `disjoint` 時 GPU 資料為空。實際螢幕呈現時間與手機發熱需另外實測。
  - 遇到超過 50 ms 的間隔，先看 `gaps`。`frame` 是間隔後的格號，`callbackDelay` 是上一格 rAF 時戳到回呼開始的時間，`cpu`、`gpu` 也是上一格，`betweenCallbacks` 是上一格量測結束到本格回呼開始的時間。P99 正常仍可能有少數長間隔。
  - 每次驗收分別用 `frames --desktop=1 --rate=1`、`frames --rate=2`、`frames --rate=4` 跑修改前後。另加 `frames --rate=1` 可比較橫向手機版面本身的成本。4× 出現可重現瓶頸、需要壓力重現，或實機校準接近 8× 時才加跑 8×。
  - 桌面對照加 `--desktop=1`（1366×768、像素比 1）；預設是橫向手機。兩者用同一份腳本、相同格數與種子分別對照。
  - 共用選項：`--url=`（預設 http://localhost:8765/）、`--port=`（預設 9440）、`--chrome=`（或環境變數 CHROME）。
- `tests/perf-diagnostics.cjs` 預設 CDP 埠 9441，連線重試後仍有 `EADDRINUSE` 可換 `--port`。`check` 驗證進階診斷，`cpu` 接手原 `frame-benchmark.cjs`（GC 和五輪切關），`traffic-run` 跑多種子長時間車流。這支腳本的 FPS 為合成時鐘；`phone-emulation.cjs frames` 才量實際 rAF，不能同時用 `?performance` 啟動第二個 GPU 計時器。詳見 [診斷說明](../../tests/performance.md)。
- 為什麼倍數要校準、不能寫死：每台電腦 CPU 不同；而且放慢是週期性暫停執行緒，倍數與實際變慢的比例不是線性（2026-12-07 實測：倍數 1.5 時基準慢了 7 倍、倍數 4 時慢 5.6 倍），所以用二分逼近。這台電腦不放慢時基準本身就會在 45～94 ms 間跳（筆電省電、背景工作），校準出的倍數只當大概值。
- 不能用「模擬」分段校準：每格的模擬只有 1～2 ms，比暫停的週期短，放慢後幾乎量不出變化。
- 限制：
  - 繪圖指令在另一個 GPU 程序執行，不受放慢影響，所以「鏡子」「主畫面」分段不會照倍數放大，只能比較改前改後的比例。無頭 Chrome 用的是電腦的實體顯示卡（2026-12-07 用 `WEBGL_debug_renderer_info` 確認，不是軟體繪圖）；換電腦時顯示卡不同，數字不能跨電腦比較。
  - 手機發熱降頻、手機瀏覽器與顯示卡驅動的差異都模擬不出來；實際 FPS 與分段仍要用手機開 `?performance` 實測。
- 腳本的固定條件：畫面 844×390、像素比 2（遊戲上限 1.5）、手機模式橫向；載入前把 `Math.random` 換成種子 1614 的 LCG，攔下名為 `frame` 的 requestAnimationFrame 回呼由腳本推進（每格 16.7 ms）；網址加 `?fps`，第 4 關；開局記下前 12 台行駛中車輛，每 150 格把公車放到其中一台後方 20 m、放開手煞車、10 m/s，每格 `__sim.hold(3)`，每個倍數 900 格；第 120 格後每 60 格讀一次 `#fpsBox` 第二行取平均。
- `perf` 預設每輪重開頁、跑兩輪取平均。美術比較優先使用相同種子、固定公車位置和輸入，確認初態一致；只要比對靜態場景時才隱藏車流與行人。
- 改前改後比較：同一台電腦、同一次開機狀態，用 `git stash` 切換版本（伺服器回應 no-store，重新開頁就是新版本），測完記得 `git stash pop`。
- 2026-12-07 渲染合併（號誌燈、公車零件、違停車、行駛中車輛、總站公車）每一項的驗收流程，之後改模型或繪製方式照這個做：
  1. 繪製次數：改前改後各跑一次 `node tests/phone-emulation.cjs draws`（用 `git stash push <檔案>` 只切換要比的那個檔，量完 `git stash pop`）。要量某一類物件（例如總站公車）時，包裝 `renderer.renderBufferDirect`，往上找父物件是否屬於該類來計數，主畫面（`scene`＋`camera`）與鏡子分開算，再除以 render 次數。
  2. 畫面比對：用 CDP 開 844×390、像素比 2 的手機模式，種子 1614 並隔離 three.js 亂數（同 draws），攔下 `frame` 由腳本推進；第 4 關把公車放到要看的物件旁（違停車後方 14 m、第 3 台行駛中車輛後方 16 m、總站則用開場位置），隱藏行人 InstancedMesh；拍駕駛座 5 張（每張間隔 300 格，含 HUD 後照鏡）、車外視角（`app.camMode = 1`）、倒車（R 擋）共 7 張。只看違停車時把行駛中車輛的網格從場景拿掉。改前、改後各拍一組，再把改後重拍一組（after2）量雜訊；逐像素取 RGB 最大差，大於 8 才算不同，列出個數、最大差與範圍。改前改後的差異要跟 after2 的雜訊同等級（2026-12-07：雜訊為最下排 4 個像素），或只是邊緣零星像素。
  3. 回歸（都用 CDP 在第一頁執行）：`(await import(./tests/traffic.js)).all()`（含 bodyReach 碰撞粗篩範圍、frozenBlockers 等）；駕訓班 FSD 1／2／4 倍速各跑一次（假的 performance.now 與 setTimeout，三次都要 100 分、done、stalls 0）；第 1、0、3、2 關切換時載入中遮罩有出現、有畫出、之後有藏起來。
  4. 手機實測：使用者用手機開 `https://<電腦 IP>:8766/?performance`，第 4 關開場與開一段路後看第二行分段（模擬、鏡子、主畫面、其他）的範圍，跟上一版比。FPS 只看感覺會不準，要看分段。
  - 繪製次數與手機的對應（2026-12-07）：A＋B 少約 50 次時手機主畫面約省 2 ms、鏡子約 3 ms；之後主畫面 142、鏡子 112 次再少 30～45 次，手機分段量不出差異。
- 2026-12-07 量測用的電腦（換電腦時對照用；換算倍數仍以 calibrate 為準）：
  - Acer Swift SFG14-73 筆電，Intel Core Ultra 5 125H（14 核 18 執行緒，效能核加節能核混合，執行緒被排到哪一種核會讓基準忽快忽慢），記憶體 16 GB，內顯 Intel Arc Graphics（驅動 31.0.101.5328），Windows 11，Chrome 159，Node 22.18，插電、Acer 預設電源配置。
  - 這台的 tests/cpu-bench.js 基準（不放慢、取最快一次）約 45 ms，偶爾 70～94 ms。
  - 這台 perf 不放慢（號誌燈與公車合併之後）：每格中位數約 9～13 ms、P95 約 20～24 ms，模擬 1.5～2.3、鏡子 4～5.2、主畫面 4.9～6.5 ms。
  - 換電腦時：先跑一次 perf 不放慢，跟上面比，大概知道新電腦快或慢多少；再用手機的 cpu-bench 數字跑 calibrate 得到倍數。
- 2026-12-07 第二台量測電腦（#11 前後比較用；開工先跑 `Get-CimInstance Win32_ComputerSystem` 看型號，是哪台就對照哪組數字，不用重量規格）：
  - ASUS ExpertBook B1403CVA，Intel Core 7 150U（10 核 12 執行緒），記憶體 32 GB，內顯 Intel Graphics（驅動 32.0.101.6987），Windows 11 專業版，Chrome 158，Node 22.18，插電、Windows「平衡」電源配置。
  - 量測時背景負載重（CPU 約 62%，Edge、工作管理員等常駐），雜訊比 Acer 大很多：perf 內建的 cpu-bench 不放慢 61～414 ms、放慢 4 倍 1925～2371 ms。
  - perf 第 4 關不放慢（#11 改前／改後各兩次平均）：每格中位數 19.6／17.3 ms、P95 30.2／23.6、P99 42.8／28.6，模擬 3.3／2.8、鏡子 7.9／6.9、主畫面 9.1／7.9 ms。
  - 這台放慢 4 倍每格中位數 224～266 ms，遠比手機實測（工作 29～40 ms）慢，倍數 4 太重，不代表手機；要接近手機得用手機 cpu-bench 跑 calibrate。這台只做同一時段改前改後的相對比較。
- 2026-12-07 手機參考（改號誌燈與公車合併之前，第 4 關）：FPS 20～30、工作 29～40 ms、模擬 1～5、鏡子 13～18（倒車 24）、主畫面 15～20、其他 0.4 ms。手機的 CPU 基準還沒量。
- 停用主迴圈時只擋名為 frame 的 rAF：`const raf = requestAnimationFrame.bind(window); window.requestAnimationFrame = (f) => f.name === 'frame' ? 0 : raf(f)`。把 rAF 全部擋掉會讓 `startLevel` 永遠等不到而卡住。tests/traffic.js 的 roundabout() 即使停用主迴圈也不是決定性的，比較要多跑幾輪取平均。
- 車流只更新公車 220 m 內的車（`refreshActive`），範圍外的車停住不動。公車停著不動時，附近的車開出範圍就不回來，約 60 秒後圓環附近幾乎沒車。所以在定點量車流負擔時，暖機不要超過 20～30 秒；`phone-emulation.cjs frames --spot=rb` 用 `--warm=20`。tests/traffic.js 的 roundabout() 每組跑 300 秒，後段車很少，數據主要來自前段。
- 遠景車模零件能不能拿掉：在瀏覽器 fetch `js/vehicle-model.js` 原始碼，把 three 改成絕對網址、尾端加 `export { Surface }`，用 Blob URL 載入；包住 Surface 的繪製方法，依呼叫行號略過某一件，再用 `coloredBody` 上色、MSAA 渲染目標在 LOD 切換距離（`traffic.js` 的 `LOD_D2`）多角度畫、逐像素比對。2026-12-18 結論：可省的面數不到 5%，不值得改。
- 關卡索引（2026-12-18 #31 起）：0 駕訓班、1 自由駕駛、2 新手練習（3-1）、3 市區環線（3-2）、4 下班尖峰（3-3）。測試腳本的「第 4 關」現在是索引 4。
- #32 場景回歸在獨立分頁執行 `(await import('./tests/scene.js')).run()`，會切換五關並檢查駕訓班配置、總站進出口、行人號誌淨空與碰撞索引、跨路緣高度、自由駕駛計時及著色器。關卡選單的 Node 測試替身需要提供 addEventListener。
- 減面不可只憑「取樣從未看到」刪面，三分之一視點組之間的結果就差很多。先用幾何條件判定看不到，再以同種子、同鏡頭的新舊版逐像素比對，加跑舊對舊確認雜訊為零。車外鏡頭最遠 34 m、俯角最大 1.35，取樣要涵蓋。
- `hill-scene.js` 會被 Node 測試（hill.mjs）載入，不可 import 一載入就用 `document` 的模組（如 `scenery.js`），需要的函式由 `world.js` 傳入。
- 車流 `STATS.crashes` 是「卡住太久」的次數，只影響雙黃燈與統計，不代表車身相撞。要查相撞，開 `trafficTrace.enabled` 看「車身重疊」。
- 圓環內的車流多半走內圈，要測外圈衝突需直接把車擺在 `RB.lanes[1]` 弧線上。
- 固定物碰撞：`tests/collisions.js` 的 `city()`、`school()` 把大客車從八個方向慢慢推向每一類固定物，要擋得住且間隙在 3 公分內。自強路山坡由 `hill-browser.js` 的 `check()` 檢查（要計入車身俯仰）。`startLevel` 要 `await`，不然還是上一關的車。新增路邊物件時要一併加碰撞體，市區放 `OBSTACLES`，駕訓班用 `school.js` 的 `solid()`。樹葉與分隔島灌木是軟的，刻意不擋車。
- 闖紅燈與紅燈右轉的扣分：`tests/turn-areas.js` 的 `redAll()`。
- 占用內側車道、壅塞仍駛入路口與速限：`tests/turn-areas.js` 的 `laneLawAll()`。
- 逆向寬限、閃避違停車與迴車圈反向：`tests/turn-areas.js` 的 `wrongAll()`。
- 效能對照 main 前，先確認兩版同一座標畫的是同一個東西。main 沒有自強路，山坡座標是空地，斜坡只能跟同分支的修改前比（2026-12-22 誤拿空地比過一次）。

## 兩版比較工具（2026-12-22）

- `tests/version-compare.cjs`：電腦上比兩版的效能、像素、記憶體、顯示卡重置、開頁與長跑，用法在檔案開頭。像素比對要駕訓班與市區都跑；先拿同一版自比，駕訓班應為 0。
- `tests/perf-compare.mjs`：使用者在手機用 `?performance` 按「下載量測結果」得到修改前後的 `.md`（2026-12-24 起；舊 `.json` 也能讀），用它直接比較。舊 JSON 轉 `.md` 用 `tests/perf-report.mjs`，格式由 `js/perf-report.js` 產生與讀回。條件不同（充電、起始處理器速度、畫布）時會先警告。
- 用射線量靜態網格前，先把 `geometry.setDrawRange(0, Infinity)`，量完還原。分格裁切會把視野外的分格設成不畫，射線打不到，會誤判成破洞（2026-12-24 山坡路面誤報缺口）。
- 山坡路破洞檢查：`tests/hill-browser.js` 的 `holes(from, to)` 沿自強路 158 點，用第一視角與車外四個方向找看得到底面的地方，可分段平行跑，跑完重新整理頁面。改路面、坡面、路肩或減少三角形後都要跑，並另外看第一視角截圖；只看車外俯視圖會漏掉裂縫。
- 無頭 Chrome 影格正常更新時，`turn-areas.js` 的 `wrongAll()` 會被遊戲主迴圈干擾而誤報（main 也會）。先把 `requestAnimationFrame` 包成延後 650 ms 再跑；不可整個停掉，進關要等畫面，會逾時（2026-12-25）。
- 快取命中檢查不能用 `version-compare.cjs` 的 `launch()` 直接開：它會換掉 `Math.random`，`geom-cache.js` 就不讀寫快取，兩次都顯示未命中。要保留原生亂數。兩次畫面在儀表台右下約 6×10 像素有固定差異，舊版也有。
- `showModal()` 開的視窗在瀏覽器最上層，`z-index` 再大也蓋不住。直向提示要蓋過它，靠 `style.css` 在直向時把 `dialog[open]` 藏起來，轉回橫向會自動恢復。
- 車輛方向燈長亮檢查：`tests/traffic.js` 的 `blinking()`。