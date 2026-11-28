# 測試注意事項（現況：2026-11-12 整理）

## 啟動與關閉
- 先看 8765 埠有沒有被占用。被使用者自己開的 `start.bat` 占用時直接用它測，測完不要關。
- 沒被占用就背景執行 `node server.js`，用 claude in chrome 開 `http://127.0.0.1:8765/`；測完用 TaskStop 關掉，並關掉自己開的分頁。
- 剛啟動時伺服器可能還沒好，第一次開頁面失敗就再開一次。

## 自動化分頁的更新率很低
- 分頁通常不在前景，`requestAnimationFrame` 每秒約 1 格，遊戲時間幾乎不前進。改用 `window.__sim`（`js/main.js` 最下面）：`__sim.step(n)` 同步推進 n 格（每格 1/60 秒），直接設 `__sim.input.gas / brake / clutch`，呼叫 `shift`、`startEngine`、`toggleDoors`、`toggleHand`、`setSignal`，再讀 `bus`、`bg`、`eng`、`game`、`zone`。
- `step` 不會更新 HUD 文字與聲音；要看畫面就等 1 秒左右再截圖。
- 路是彎的：測行駛時每格先 `__sim.hold(lat)`（沿目前這條路自動轉向，lat 為離中線的距離，右側為正）再 `step(1)`。
- 位置判斷用 `__sim.bg`（格子座標），不要用 `bus.x / z`（世界座標）。擺放公車：`(await import('./js/state.js')).placeBusAt(x, z, h)`，參數是格子座標。同一頁動態 import 拿到的是同一份模組。
- 開場引擎是熄火的：`input.clutch = 1` → `step(20)` → `startEngine()` → `step(70)`，再 `toggleHand()`。
- 設定 `input.clutch` 後要 `step` 幾格 `eng.clutch` 才跟上。

## 手機版面與觸控（一定要做命中測試）
- 在已開啟遊戲的分頁裡加 iframe（`src="/"`、固定寬高、z-index 很大），用 `contentWindow.__sim` 與 `contentDocument` 操作，再用 zoom 截那一塊。
- 尺寸至少測 568×320、640×330（使用者的手機）、667×375、725×334、844×390、932×430。電腦全螢幕寬度測過不代表手機沒問題。
- **直接對按鈕 `dispatchEvent` 會繞過「這個座標點到誰」的判定，按鈕被蓋住也測不出來**（曾因此把手機上按不到的手煞車與發動鈕推上線）。正確做法：`doc.elementFromPoint(x, y)` 取得該座標實際的目標，確認是按鈕本身或子元素，再把事件送給它。每個控制項檢查中心與四個角。
- 按鈕有圓角：檢查四個角時要往內縮 7px 左右，貼著外框 2px 的點其實在圓角外面，會誤判成被蓋住。
- 只負責排版的外框（`#left`、`#right`、`#center`）不要設 pointer-events: auto；只有真正要按的元素才設。
- 踏板與排檔會呼叫 `setPointerCapture`，合成事件沒有真的指標，要把 `Element.prototype.setPointerCapture` 換成空函式、`hasPointerCapture` 換成回傳 true。多指用不同的 pointerId。
- 需要「按住」的按鈕（發動、喇叭）不要把 pointercancel、pointerleave 當成放開：手機長按可能被系統取消。
- 排檔桿的起點用目前檔位換算，不要量畫面上圓鈕的位置（有 0.09 秒動畫，同步推進模擬時位置會落後）。
- 轉向可以用 devicemotion 模擬傾斜：`dispatchEvent(new Event('devicemotion'))` 並掛上 `accelerationIncludingGravity`；先送一次角度 0 讓它校正。電腦的 `screen.orientation.angle` 是 0。
- 整趟自動駕駛的測試腳本，停車後要記得重新走起步流程，否則會以為遊戲卡住。

## 駕訓班
- 場地座標、擺放公車、不經過引擎的路線自動駕駛，見 reference-driving-school-level.md 的「測試方法」。

## 其他
- 測結算畫面會寫入 localStorage 的最佳紀錄（`bus-best`），測完要把假資料刪掉。
- 要把畫面存成圖檔（例如重做 `images/og-image.png`）：把 `app.running` 暫時設成 false 後呼叫 `view.render(0)`，同一段程式裡立刻把 WebGL 畫布畫到另一張 2D 畫布，再用 fetch 把 data URL 送到暫時開的本機 Node 接收程式存檔。
- 改完程式先在瀏覽器實際載入一次：`node --check` 抓不到「常數在宣告前就被使用」這類載入時才出現的錯誤。

## 測不到的項目
- 手指實際的手感、旋轉手機、聲音、手機溫度與流暢度。回報時要明講。

## 更新（2026-11-27）
- 測完不用再刪 localStorage 的 bus-best2（使用者說不用）。
- 駕訓班自動駕駛已搬到 js/autopilot.js，用 `__sim.ap`（見 reference-autopilot.md）。

## 更新（2026-11-28）
- 駕訓班調完路線／島／緣石後，載入頁面要檢查 `(await import('./js/school.js')).ISSUES` 是不是空陣列（`park`／`alley` 等是線碰到安全島）。草地已經不畫，`LAYOUT.checkGreen()` 目前用不到。要看形狀：用 `LAYOUT.lists` 在主控台畫俯視圖 canvas。
- **改 school.js 這種大檔，不要用「切字串再拼回去」（slice 加 indexOf）改**：2026-11-28 一次寫錯，把檔案截到只剩 453 行。一律用有 includes 檢查的 replace；大改之前先 cp 一份備份。Claude 的 file-history 只備份用 Edit／Write 工具改的檔，用 bash／node 改的不會備份；救援方法是從對話紀錄（.claude/projects/…/*.jsonl）抽出每道改檔指令，從 git HEAD 起在暫存目錄照順序重播。
- 用 node 的 String.replace 改檔時，替換字串含 `$'`、`$&` 等會被當特殊樣式展開（曾把 hud.js 搞壞）；一律用 `replace(a, () => b)`，改完要重載頁面確認沒有主控台錯誤。
- 在程式碼同一行中間插 `//` 註解會把後面的程式碼整段吃掉（`node --check` 不會報錯，曾因此讓 FSD 的 `pace` 沒設定）；插註解一律用 `/* */`，或把註解放行尾。瀏覽器分頁被 45 秒逾時卡住後狀態會怪（結果一直是舊的），開新分頁再測。