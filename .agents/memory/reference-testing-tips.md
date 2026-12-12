# 測試注意事項（現況：2026-12-02 整理）

## 啟動與關閉
- 先看 8765 埠有沒有被占用。被使用者自己開的 `start.bat` 占用時直接用它測，測完不要關。
- 若首頁尚未可連線且埠未被占用，背景執行 `node server.js`。用已掛載的 Playwright 列出 Chrome 分頁，再開 `http://localhost:8765/`。伺服器啟動後若首次連線失敗，等就緒再重試。測完關掉自己啟動的伺服器和自己開的分頁。2026-12-04 已驗證 Chrome 可連線、關卡選單正常顯示。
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
- **俯視圖畫法**（2026-12-07 起成品是 `images/driving-school.png`：同樣畫法，上方留 70 px 寫標題，編號畫在 `school.js` 的 `SIGNS`（項目立牌位置，順序同畫面編號），場地上只畫白底深藍圈的編號（①～⑪），圖下方另列「編號＋項目名稱」兩排（使用者要求）；只有柏油用同色 1.2 px 描邊填補接縫。黃黑分隔島、黑管與白黃標線只填色，跳過垂直面投影成的零面積三角形；否則黃塊會被黑色邊線蓋住，平交道黃條與行人穿越道會變粗。用 2 倍解析度繪製再縮回成品尺寸。用 browser_evaluate 的 filename 把 dataURL 存成檔案再用 node 解碼）：用 `LAYOUT.lists`（平面三角形陣列 x,y,z）在頁面畫 canvas（z 往右、x 往上，寬 2100、高約 580，`BOUND` 四邊各留 6 公尺灰色；寬 1049 時黑管旁黃線會糊掉），轉 base64 POST 給臨時 node 小伺服器（收完自己結束）寫到 `.agents/memory/images/driving-school/俯視圖/topdown-current.jpg`；不要複製截圖暫存檔（會複製到舊的）。顏色用實際材質色（場外 8a857a、場地草地 6f9d5b、柏油 3b3e44、白線 e2e2e2、黃線 f2c200、黑管 050506）。**三個坑**：①先 `await __sim.startLevel(0)` 讓場地建好再讀 `LAYOUT.lists`（只 import 模組時 `GREEN` 還沒清掉，會多畫遊戲裡不畫的草地帶）；②`GREEN` 不要畫；③合併同色三角形前先統一投影繞向，再以 nonzero 填色；相反繞向會互相抵消。要求見 feedback-user-preferences.md。
- **衛星疊圖的坑**：疊圖工具每次頁面重新載入後對位會歸零，畫之前一定要先套「整張轉 +2.6 度」（以遊戲座標 (20, 0) 為軸，見 reference-driving-school-map.md）；忘了的話北端會偏好幾公尺（2026-12-01 踩過，使用者問「對照圖怎麼突然差這麼多」）。
- **檔案換行**：這台電腦 core.autocrlf=true，checkout、stash／stash pop 會把工作區的檔案寫成 CRLF（版本庫裡還是 LF），用 node 字串比對改檔會對不上，也違反「除了 start.bat 都用 LF」。遇到就把 git 追蹤的文字檔（start.bat 以外）轉回 LF。轉完 git status 會把內容沒變的檔也列成 M（使用者的 Git 介面顯示「僅有換行字元差異」，2026-12-12 一次 88 個），`update-index --refresh` 清不掉；對 `git diff --name-only` 以外的那些檔 `git add`（內容跟 HEAD 一樣，不會出現在待提交清單）就乾淨了。Edit 工具不受影響。要比較改前改後的效能，量「看得見的網格數」比較穩（繪製次數會隨鏡頭、車流、輪到哪面後照鏡變動）。
- 載入時間：先下載約 20 個 JS（含 1.2 MB 的 three.js）再執行，電腦約 0.7 秒、手機會慢好幾倍；`performance.mark('app-ready')` 方便量。

## 改檔的陷阱（都真的踩過）
- **改 `school.js` 這種大檔，不要用「切字串再拼回去」（slice 加 indexOf）改**：2026-11-28 一次寫錯把檔案截到只剩 453 行。一律用有 includes 檢查的 replace；大改之前先 cp 一份備份。Claude 的 file-history 只備份用 Edit／Write 工具改的檔，用 bash／node 改的不會備份；救援方法是從對話紀錄（`.claude/projects/…/*.jsonl`）抽出每道改檔指令，從 git HEAD 起在暫存目錄照順序重播。
- 用 node 的 `String.replace` 改檔時，替換字串含 `$'`、`$&` 等會被當特殊樣式展開（曾把 `hud.js` 搞壞）；一律用 `replace(a, () => b)`。
- 在程式碼同一行中間插 `//` 註解會把後面的程式碼整段吃掉（`node --check` 不會報錯，曾讓 FSD 的 `pace` 沒設定、`kerb` 一行失效）；插註解一律用 `/* */`，或放在行尾且後面沒有程式。
- 改完程式要在瀏覽器實際載入一次並看主控台：`node --check` 抓不到「常數在宣告前就被使用」這類載入時才出現的錯誤。

## 其他
- 測結算畫面會寫入 localStorage 的最佳紀錄；駕訓班的 `bus-best2` 不用刪（使用者說的），`bus-best`（舊）的假資料要刪。
- 要把畫面存成圖檔：較簡單的做法是 Playwright 把視窗設成 1200×630、隱藏 `#hud` 並觸發 resize（後照鏡跟著關）、`world.js` 的 `beam.scale` 設成極小藏光柱、`app.camMode = 1` 調 `app.orbit`，標題用 DOM 疊上後直接 `page.screenshot`（2026-12-04 重拍 og-image 用這個）；2026-12-07 新路網重拍：新手練習第 1 站、orbit { yaw: -2.88, pitch: 0.34, dist: 16 }、左側深藍漸層＋白色大標＋黃色副標（startLevel(1) 後公車在總站，要用 state.js 的 placeBusAt(149, 111.17, Math.PI / 2) 放到中央車站站位；placeBusAt 吃道路平面座標、自己會 warp）；疊字的確切樣式（漸層、字級、位置）見 worklog 2026-12-09 最後一次重拍，直接用 browser_take_screenshot 的 filename 存到 images/og-image.png。Playwright 的 Chrome 中文粗體畫不出來時（字看起來偏細），標題加 -webkit-text-stroke 3px #fff、副標加 0.8px 同色補粗（2026-12-09）。另一種：把 `app.running` 暫時設成 false 後呼叫 `view.render(0)`，同一段程式裡立刻把 WebGL 畫布畫到另一張 2D 畫布，再用 fetch 把 data URL 送到暫時開的本機 Node 接收程式存檔。
- 只看車身模型細節（車角、車門、階梯）：車外鏡頭 `app.orbit` 會慢慢追（每秒約 4 的指數趨近），改完要 `__sim.step(120)` 以上才到位；駕訓班起點右側緊貼停著的教練車，鏡頭繞到車門側會卡進別台車裡。較快的做法是在頁面裡另開一個固定位置的 canvas：`import` `/lib/three.module.min.js` 與 `/js/busmodel.js`，`buildBus(SCHOOL_BUS 或 CITY, { parent, noCabin: true })` 後把 `rig.cabin` 從場景拿掉，自己放燈與鏡頭渲染、截那個 canvas；開門用 `rig.doorMeshes` 的 `rotation.y = userData.sign * 1.45`。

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
- 手機效能實測：見下方「效能診斷 ?performance」。FPS 掉到約 30 但 CPU 工作時間沒變，多半是 GPU 或發熱降頻；工作時間越來越大才是程式累積。

## 效能診斷 ?performance（2026-12-09 起，長期保留，#11 之後每次改動與 #12、#13 都用；給人看的使用說明在 tests/performance.md，改功能時一起更新）
- 網址加 `?performance`（精簡）或 `?performance=detail`（開頭就打開詳細頁、開分類統計）；舊的 `?fps` 已移除（2026-12-09 使用者要求），只認 `?performance`。沒加參數時 `js/perf.js` 的 `perf` 是 null：不載入 `perf-core/stats/gpu/ui.js`、不建 GPU query、不碰 DOM（`tests/perf-diagnostics.cjs check` 會驗）。
- 畫面上方中央約每秒更新（使用者說擋到站名沒關係，只是自己測試用）：①FPS、影格間隔 P95／P99（最近 600 格）②CPU 工作（含提交繪製，最長）、GPU 整格 ③模擬・鏡子・主畫面・其他（同以前 ?fps 第二行）④Draws／三角形（每個主影格，所有 render 加總）⑤GPU 每次繪製：主・左・右・圓・倒車 ⑥鏡面 Hz ⑦Geo・Tex・Programs、記錄狀態。點一下開詳細頁：60 秒／30 秒／30 分（都先暖機 10 秒）／不限時、停止、重置、複製摘要、下載 JSON、估算容量（訊息行寫「容量估算已顯示在下方細項」，細項在詳細文字 JS Heap 下一行；下載 JSON 時自動重算）、分類開關、HUD：小／大（按鈕顯示目前狀態，預設小＝前三行，按過大才記 full，存在 localStorage `bus-perf-hud`）。
- 分段：`狀態|L關卡|倍速`，狀態 drive／fsd／pause（含結算）／menu。換段、切到背景回來、context lost 的那一格間隔不進任何段，記在 transitions（含載入關卡毫秒），不會被悄悄排除。分位數是逐格樣本進直方圖（影格 0.25 ms 一格、CPU 0.1、GPU 0.05），超出上限的另存精確值。
- GPU：WebGL2 `EXT_disjoint_timer_query_webgl2`（WebGL1 用 `EXT_disjoint_timer_query`）。每隔 1～5 格（亂數，避免跟鏡面 5 格輪拍對齊）量一格的每次 render，query 不重疊；之後幾格才輪詢結果，最多 48 個待回收，滿了跳過，3 秒逾時、disjoint 整批丟、context lost 全丟；同一格每段都回來才算一筆「GPU 整格」。不支援就顯示 N/A 與原因。GPU 值是遊戲 WebGL 在顯示卡上的經過時間，不是使用率、瓦數、溫度；不能跟 CPU 相加當影格時間。
- `window.__perf`：`last`（最近一秒的數字）、`start({ warmupMs, durationMs, label })`、`stop()`、`reset()`、`summary()`、`export()`（完整 JSON：meta 含 UA、GPU 名稱、DPR、畫布與各 RT 尺寸、種子 `window.__perfSeed`）、`text()`、`estimateMemory()`、`categories(true/false)`、`gpuTimer`、`core`（內部）。
- 掛勾位置：`main.js` frame 開頭 `perf?.frameBegin(now)`、結尾 `perf?.frameEnd(...)`、advanceFrame 的丟棄與積壓、startLevel 的載入；`view.js` 每次 `renderer.render` 前後 `perf?.passBegin(id)`／`passEnd()`（main、mirL、mirR、mirC、monitor、overlay；overlay 含清深度）。新增 render pass 一定要包上，不然 draws 與 GPU 會漏算。draws／三角形用 renderer.info 逐 pass 取（autoReset 被測試關掉時取差值）。
- 分類（detail）：約每秒抽一整格，包 `renderBufferDirect` 依 `userData.perfCat` 標籤（world.js 的 `tagNew()`、peds、站牌、總站公車、駕訓班）與車流／玩家公車對照計數；車輛的透明材質算「玻璃」。新加的場景物件要記得標類別，不然算「其他」。
- 測試：`node tests/perf-stats.mjs`（單元：已知樣本分位數、分段、晚回傳、假 WebGL 的 GPU 計時器）；`node tests/perf-diagnostics.cjs check`（真實遊戲迴圈：每格 draws 與獨立計數一致、倒車、暫停補拍、換關、GPU query 不重疊不洩漏、匯出、未開診斷不載入）；`bench [--runs=2] [--mode=detail] [--scenes=L4,L4ext,L4rev,L2,L3,L1] [--out=]`（基準）；`overhead`（未開／精簡／詳細交錯比每格 CPU）。這些腳本攔下 rAF、每格讓出一次事件迴圈讓 GPU 結果回來，影格間隔與鏡面 Hz 是合成時鐘（16.7 ms），只有 CPU、GPU、draws、三角形是實測。
- A/B 開關（同一版本交錯比較，手機也能自己比）：`?nocull`（號誌、行人不依鏡頭裁切，cull.js）、`?matrixeach`（每次 render 都更新世界矩陣，view.js）。bench 用 `--ab=nocull+matrixeach` 交錯跑「現在」與「改前」。
- **cull.js 的坑**：號誌與行人的 master 網格在 layer 31、不會畫；每台相機第一次 `cullFor(cam)` 才分配圖層與子網格。測試或截圖自己建相機呼叫 `renderer.render` 時要先 `cullFor(那台相機)`，不然畫面上沒有號誌與行人。要比「全部提交」就 `cam.layers.enable(31)` 並藏起 `userData.cullCopy` 的子網格（tests/cull.js）。
- **改檔陷阱**：bash 雙引號裡的 `node -e "…"` 若內容有反引號，會被當成指令替換執行（2026-12-09 寫記憶時踩到，內容被吃掉還誤跑了一個指令）。含反引號的內容用 Edit 工具或 heredoc（`<<'EOF'`）寫。
- 使用者手機實測的習慣（2026-12-09）：開 `?performance`、選 60 秒／30 秒／長測 30 分，開車時看 HUD 小的三行，結束後下載 JSON；commit／裝置欄與網址參數 commit=、device= 都已拿掉（2026-12-09 使用者要求），資料裡沒有版本與手機，檔名自動是 `perf-關卡-本機日期-時分.json`（關卡取格數最多的段），使用者不改名。分析時自己找版本：使用者切分支後通常會把 GitHub Pages 的來源分支改成該分支去測，所以 github.io 不一定是 main；使用者貼 JSON 時會說目前在哪個分支，**沒說就用 AskUserQuestion 給分支選項，預設（第一個）是最新切的分支**。確定分支後取 meta.time（UTC）當下該分支最新的 commit（Pages 部署約晚 1 分鐘）；meta.url 是本機 8765／8766 則是當時的工作目錄，取目前分支在那時間點的 commit，並提醒可能含未 commit 的修改。手機只有一支時不用分；有多支時看 meta 的 UA 與 GPU 名稱。詳細頁記錄按鈕是「60 秒／30 秒／30 分／不限時」（沒有「記錄」「長測」前綴）；HUD 記錄中照舊顯示「記錄 m:ss」。
- 基準與 A/B 原始 JSON 放 issue11-benchmark-baseline/perf/（不提交）；彙整用 bench 結果的 results[].cpu／gpuTotal／gpuPass／passes／categories。
- 無頭 Chrome 沒有使用者手勢時 AudioContext 不會啟動，音訊時鐘停在 0；要模擬手機上音訊正常運作，啟動 Chrome 加 `--autoplay-policy=no-user-gesture-required`。

## 電腦模擬手機效能（只能看相對比例）
- 正式腳本：`tests/perf-diagnostics.cjs`（2026-12-09 起；原本的 `tests/phone-emulation.cjs` 重複太多已刪，舊版讀 `#fpsBox` 的功能一起拿掉，因為 #11 改前基準 4b56493 不會進 main）。
  - `bench --cpu=1,4 [--scenes=L4] [--runs=2]`：各 CPU 放慢倍數各跑一次，結果帶 cpuRate 與 cpuBenchMs（該倍數下的 CPU 基準）。
  - `calibrate <手機基準 ms>`：手機先開 `https://<電腦 IP>:8766/tests/cpu-bench.html` 按「開始」得到基準 ms（`tests/cpu-bench.js`，3 千萬次 `Math.sqrt` 累加、取最快一次）；腳本在電腦跑同一段，二分找出讓電腦基準接近手機（±10%）的放慢倍數，再用 1 倍與該倍數各跑一次 L4。
  - 以前的 `draws`（繪製來源清單）改用 `bench --mode=detail` 的 categories；改模型比 draws 時加 `--isolate`（three.js generateUUID 另用一組亂數，車流才相同；每次取亂數看呼叫堆疊，CPU 計時會大幅變慢，不能拿來比 CPU）。
  - 共用選項：`--url=`（預設 http://localhost:8765/）、`--port=`（預設 9441）、`--chrome=`（或環境變數 CHROME）。
- 為什麼倍數要校準、不能寫死：每台電腦 CPU 不同；而且放慢是週期性暫停執行緒，倍數與實際變慢的比例不是線性（2026-12-07 實測：倍數 1.5 時基準慢了 7 倍、倍數 4 時慢 5.6 倍），所以用二分逼近。這台電腦不放慢時基準本身就會在 45～94 ms 間跳（筆電省電、背景工作），校準出的倍數只當大概值。
- 不能用「模擬」分段校準：每格的模擬只有 1～2 ms，比暫停的週期短，放慢後幾乎量不出變化。
- 限制：
  - 繪圖指令在另一個 GPU 程序執行，不受放慢影響，所以「鏡子」「主畫面」分段不會照倍數放大，只能比較改前改後的比例。無頭 Chrome 用的是電腦的實體顯示卡（2026-12-07 用 `WEBGL_debug_renderer_info` 確認，不是軟體繪圖）；換電腦時顯示卡不同，數字不能跨電腦比較。
  - 手機發熱降頻、手機瀏覽器與顯示卡驅動的差異都模擬不出來；實際 FPS 與分段仍要用手機開 `?performance` 實測。
- 腳本的固定條件：畫面 844×390、像素比 2（遊戲上限 1.5）、手機模式橫向；載入前把 `Math.random` 換成種子 1614 的 LCG，攔下名為 `frame` 的 requestAnimationFrame 回呼由腳本推進（每格 16.7 ms）；網址加 `?performance`，第 4 關；開局記下前 12 台行駛中車輛，每 150 格把公車放到其中一台後方 20 m、放開手煞車、10 m/s，每格 `__sim.hold(3)`，每個倍數 900 格；第 120 格後每 60 格讀一次 `#fpsBox` 第二行取平均。
- 車流在載入過程受真實時間影響，每次執行車輛位置不同：perf 預設每輪重開頁、跑兩輪取平均。要比對畫面像素時，把車流網格從場景移除、行人的 InstancedMesh 隱藏，公車放在固定座標。
- 改前改後比較：同一台電腦、同一次開機狀態，用 `git stash` 切換版本（伺服器回應 no-store，重新開頁就是新版本），測完記得 `git stash pop`。
- 2026-12-07 渲染合併（號誌燈、公車零件、違停車、行駛中車輛、總站公車）每一項的驗收流程，之後改模型或繪製方式照這個做：
  1. 繪製次數：改前改後各跑一次 `node tests/perf-diagnostics.cjs bench --scenes=L4 --mode=detail --isolate`（看 categories 與 draws）（用 `git stash push <檔案>` 只切換要比的那個檔，量完 `git stash pop`）。要量某一類物件（例如總站公車）時，包裝 `renderer.renderBufferDirect`，往上找父物件是否屬於該類來計數，主畫面（`scene`＋`camera`）與鏡子分開算，再除以 render 次數。
  2. 畫面比對：用 CDP 開 844×390、像素比 2 的手機模式，種子 1614 並隔離 three.js 亂數（同 --isolate），攔下 `frame` 由腳本推進；第 4 關把公車放到要看的物件旁（違停車後方 14 m、第 3 台行駛中車輛後方 16 m、總站則用開場位置），隱藏行人 InstancedMesh；拍駕駛座 5 張（每張間隔 300 格，含 HUD 後照鏡）、車外視角（`app.camMode = 1`）、倒車（R 擋）共 7 張。只看違停車時把行駛中車輛的網格從場景拿掉。改前、改後各拍一組，再把改後重拍一組（after2）量雜訊；逐像素取 RGB 最大差，大於 8 才算不同，列出個數、最大差與範圍。改前改後的差異要跟 after2 的雜訊同等級（2026-12-07：雜訊為最下排 4 個像素），或只是邊緣零星像素。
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
- 瀏覽器回歸共用小工具在 `tests/helpers.js`（seeded 固定種子亂數、tick）。city 建築每次載入都是亂數，`routes.legs` 測試駕駛轉角會切到人行道，碰到路角剛好生成較大的樓就會撞建築（2026-12-12 L3 第 5→6 段），換分頁重載就不同；判斷回歸要在同一份城市下比，或重載幾次。`startLevel` 不重設 `app.time`，號誌相位會跟前面跑過的測試有關。
- `perf-diagnostics.cjs` 在這台電腦偶爾連不上 CDP（connect EADDRINUSE，系統 TIME_WAIT 兩萬多個，多是其他程式的 443／53），openGame 已加重試；仍失敗就換 `--port`。
- **一律用 `http://localhost:8765/`，不用 127.0.0.1**（2026-12-12 使用者）：本機其他程式常把 IPv4 臨時連接埠用光（ERR_ADDRESS_IN_USE、EADDRINUSE），localhost 會先走 IPv6 ::1，連接埠另外計算。IPv6 也被用光時一樣會失敗，等一下再試。IndexedDB、localStorage 依網址分開。
- **逐像素前後比對**：Math.random 要在初始化腳本固定種子，且要攔截 lib/three.module.min.js 把 `4294967295*Math.random()`（uuid）換成另一個亂數來源，否則改動增減 three 物件數就讓城市、行人、車流的亂數序列偏移；主迴圈的 rAF（函式名 frame）攔住，自己呼叫 updateLights／render，光柱透明度固定。