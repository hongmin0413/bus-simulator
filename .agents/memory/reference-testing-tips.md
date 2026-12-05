# 測試注意事項（現況：2026-12-02 整理）

## 啟動與關閉
- 先看 8765 埠有沒有被占用。被使用者自己開的 `start.bat` 占用時直接用它測，測完不要關。
- 若首頁尚未可連線且埠未被占用，背景執行 `node server.js`。用已掛載的 Playwright 列出 Chrome 分頁，再開 `http://127.0.0.1:8765/`。伺服器啟動後若首次連線失敗，等就緒再重試。測完關掉自己啟動的伺服器和自己開的分頁。2026-12-04 已驗證 Chrome 可連線、關卡選單正常顯示。
- Playwright MCP 使用使用者層級設定。Codex 與 Claude Code 的自動命名輸出分別在 `%LOCALAPPDATA%/PlaywrightMCP/codex` 與 `%LOCALAPPDATA%/PlaywrightMCP/claude`。修改 MCP 設定後需重新啟動對應工作階段。
- 瀏覽器分頁被 45 秒逾時卡住後狀態會怪（結果一直是舊的），開新分頁再測。
- Playwright 回報「Browser is already in use」（Chrome 被別的工作階段占用）時，可改用 Node 22 內建的 WebSocket 走 CDP：自己以 `--headless=new --remote-debugging-port --user-data-dir=<暫存資料夾>` 開一個 Chrome，`Runtime.evaluate` 執行測試、`Page.captureScreenshot` 截圖。腳本放工作階段暫存區，不提交。
- 改前改後比畫面：城市是 Math.random 隨機產生的，要先用 `Page.addScriptToEvaluateOnNewDocument` 換成固定種子的亂數，兩邊的建築才會一樣（車流仍會不同）。原版用 `git worktree add --detach <暫存路徑> HEAD`，在那裡以 `PORT=8775 HTTPS_PORT=8776 node server.js` 開，測完關掉並 `git worktree remove`。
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
- 路是彎的：測行駛時每格先 `__sim.hold(lat)`（沿目前這條路自動轉向，lat 為離中線的距離，右側為正）再 `step(1)`。
- 位置判斷用 `__sim.bg`（格子座標），不要用 `bus.x / z`（世界座標）。擺放公車：`(await import('./js/state.js')).placeBusAt(x, z, h)`，參數是格子座標。同一頁動態 import 拿到的是同一份模組。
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
- **俯視圖畫法**：用 `LAYOUT.lists`（平面三角形陣列 x,y,z）在頁面畫 canvas（z 往右、x 往上，寬 2100、高約 580，`BOUND` 四邊各留 6 公尺灰色；寬 1049 時黑管旁黃線會糊掉），轉 base64 POST 給臨時 node 小伺服器（收完自己結束）寫到 `.agents/memory/images/driving-school/俯視圖/topdown-current.jpg`；不要複製截圖暫存檔（會複製到舊的）。顏色用實際材質色（場外 8a857a、場地草地 6f9d5b、柏油 3b3e44、白線 e2e2e2、黃線 f2c200、黑管 050506）。**三個坑**：①先 `await __sim.startLevel(0)` 讓場地建好再讀 `LAYOUT.lists`（只 import 模組時 `GREEN` 還沒清掉，會多畫遊戲裡不畫的草地帶）；②`GREEN` 不要畫；③三角形要一個一個 `beginPath/fill`，不能全部塞同一條路徑（方向相反的三角形會互相抵消，安全島內部變草地）。要求見 feedback-user-preferences.md。
- **衛星疊圖的坑**：疊圖工具每次頁面重新載入後對位會歸零，畫之前一定要先套「整張轉 +2.6 度」（以遊戲座標 (20, 0) 為軸，見 reference-driving-school-map.md）；忘了的話北端會偏好幾公尺（2026-12-01 踩過，使用者問「對照圖怎麼突然差這麼多」）。
- **檔案換行**：這台電腦 core.autocrlf=true，checkout、stash／stash pop 會把工作區的檔案寫成 CRLF（版本庫裡還是 LF），用 node 字串比對改檔會對不上，也違反「除了 start.bat 都用 LF」。遇到就把 git 追蹤的文字檔（start.bat 以外）轉回 LF。Edit 工具不受影響。要比較改前改後的效能，量「看得見的網格數」比較穩（繪製次數會隨鏡頭、車流、輪到哪面後照鏡變動）。
- 載入時間：先下載約 20 個 JS（含 1.2 MB 的 three.js）再執行，電腦約 0.7 秒、手機會慢好幾倍；`performance.mark('app-ready')` 方便量。

## 改檔的陷阱（都真的踩過）
- **改 `school.js` 這種大檔，不要用「切字串再拼回去」（slice 加 indexOf）改**：2026-11-28 一次寫錯把檔案截到只剩 453 行。一律用有 includes 檢查的 replace；大改之前先 cp 一份備份。Claude 的 file-history 只備份用 Edit／Write 工具改的檔，用 bash／node 改的不會備份；救援方法是從對話紀錄（`.claude/projects/…/*.jsonl`）抽出每道改檔指令，從 git HEAD 起在暫存目錄照順序重播。
- 用 node 的 `String.replace` 改檔時，替換字串含 `$'`、`$&` 等會被當特殊樣式展開（曾把 `hud.js` 搞壞）；一律用 `replace(a, () => b)`。
- 在程式碼同一行中間插 `//` 註解會把後面的程式碼整段吃掉（`node --check` 不會報錯，曾讓 FSD 的 `pace` 沒設定、`kerb` 一行失效）；插註解一律用 `/* */`，或放在行尾且後面沒有程式。
- 改完程式要在瀏覽器實際載入一次並看主控台：`node --check` 抓不到「常數在宣告前就被使用」這類載入時才出現的錯誤。

## 其他
- 測結算畫面會寫入 localStorage 的最佳紀錄；駕訓班的 `bus-best2` 不用刪（使用者說的），`bus-best`（舊）的假資料要刪。
- 要把畫面存成圖檔：較簡單的做法是 Playwright 把視窗設成 1200×630、隱藏 `#hud` 並觸發 resize（後照鏡跟著關）、`world.js` 的 `beam.scale` 設成極小藏光柱、`app.camMode = 1` 調 `app.orbit`，標題用 DOM 疊上後直接 `page.screenshot`（2026-12-04 重拍 og-image 用這個）。另一種：把 `app.running` 暫時設成 false 後呼叫 `view.render(0)`，同一段程式裡立刻把 WebGL 畫布畫到另一張 2D 畫布，再用 fetch 把 data URL 送到暫時開的本機 Node 接收程式存檔。

## 測不到的項目
- 手指實際的手感、旋轉手機、聲音、手機溫度與流暢度。回報時要明講。
- Chrome 的鏡面回歸在獨立分頁的關卡選單執行 `(await import('./tests/rendering.js')).run()`。每次先留舊畫面，再把首格和強制重拍比對，要求新舊像素確實有差異。讀像素的時間不可用作 GPU 效能資料。

## 衛星圖疊圖
- 2026-12-02 簡單做法：以 `俯視圖/satellite-rotated.jpg`（2700×560，已轉好、格線已畫在圖上）當底，用 `LAYOUT.lists` 的 ASPHALT（洋紅半透明）、WHITE、YELLOW 三角形畫上去，遊戲座標到像素：x = 1379 + z×10、y = 379 − (x−20)×10（10 像素＝1 公尺）。不用再套轉角。使用者在貼圖上畫標記時，用圖裡已知的兩條線（例如換檔起終點 45 公尺）量像素比例，比自己估準；標記在衛星圖（沒疊我們的線）上時誤差大，要在疊圖上對照我們的線再確認。
- 伺服器不給 `.agents/` 底下的檔案（403）。做法：暫時開一個本機 node 小伺服器（另一個埠、加 CORS）讀圖片並收 POST 存檔，在遊戲分頁用 canvas 畫衛星圖，再用 `LAYOUT.lists` 的三角形照「遊戲座標 → 全景像素」的轉換畫上去，`canvas.rotate` 轉成場地方向。對位數字見 reference-driving-school-map.md。

- **常用的暫存測試工具**（放 scratchpad，換電腦要重寫）：本機 node 小伺服器（8790，CORS，`?f=tool:檔名` 給 scratchpad 的腳本、`?f=圖檔` 讀寫 images/driving-school）；`run.js`（`RUN(stages)` 背景跑 FSD、`RES()` 回分數與扣分位置）；`steer.js`（每格記方向盤 `__st`、`SPIKES()` 找急打）；`shot.js`（`SHOT({cam, look, fov, W, H})` 用另一台相機截圖）。用完把小伺服器關掉。
- **FSD 整條跑的時候分頁會整個凍住**：`ap.pace = 0` 時 `steps` 只用 await（微任務），從頭到尾不讓出主執行緒，路線卡住時要跑到 6000 步上限才結束，分頁會無回應、工具逾時，連關分頁都關不掉。測試時先把 `ap.steps` 包一層，每 300 步 `await new Promise(r => setTimeout(r, 0))`，再分次輪詢結果。
- **three.js 的 visible 一定要給 true／false**：`a && b` 可能得到 undefined，three.js 只有 `visible === false` 才不畫，undefined 會照樣畫出來；用 `typeof x.visible !== 'boolean'` 檢查，只看真假值的測試會漏掉（2026-12-03 方向燈全亮）。

## 開發模式診斷

- 在 PowerShell 執行 `$env:NODE_ENV = 'development'; node server.js`，開啟本機首頁，等載入完成再用主控台讀取 `window.__DEBUG__`，或用 Playwright 評估 `() => window.__DEBUG__`。伺服器只在開發模式為首頁加入標記，正式模式與 GitHub Pages 不會掛出這個介面。
- 每次讀取取得當下的快照。`player` 有公車世界座標、車頭角度（弧度）和速度（m/s）。`connection.online` 是瀏覽器的連線提示，`roomPlayers` 在目前的單機遊戲為 `null`。
- `fps` 約每秒取樣一次，第一筆之前為 `null`。自動化分頁的更新率不代表實機。`objectCount` 統計主 Three.js 場景內未被隱藏的節點，包含群組，不含場景根節點，也不是鏡頭內的物件數。
- 用 `__sim.step(n)` 推進模擬後重新讀取 `window.__DEBUG__`，可驗證模擬狀態。FPS 仍取自實際渲染。