# 在手機上玩

## 為什麼一定要 HTTPS
- 旋轉手機轉向用的是瀏覽器的 `devicemotion`，瀏覽器只在安全來源（HTTPS 或 localhost）提供。用 `http://<電腦IP>:8765` 開，遊戲能跑但偵測不到傾斜，只能在畫面上左右拖曳轉向。
- claude.ai 的 artifact 頁面會擋動作感應器，所以這個遊戲不能用 artifact 發布。

## 目前做法：本機自簽憑證
- `start.bat` → `node server.js` 會同時開 HTTP 8765（電腦）與 HTTPS 8766（手機）。
- 憑證由 `server.js` 用 Git for Windows 內附的 openssl 產生，放在 `.cert/`（已列入 `.gitignore`）；電腦的 IP 變了會自動重新產生。
- 手機與電腦在同一個網路，手機開啟動視窗顯示的 `https://<電腦IP>:8766/`，第一次會有「連線不是私人連線」警告，按「進階」→「繼續前往」。
- Windows 第一次會問防火牆，要按允許。
- **已在使用者手機上驗證（2026-11-11）**：同一個 Wi-Fi 下連得到，接受自簽憑證警告後傾斜感應可用（可以旋轉手機轉向）。所以目前不需要對外發布。
- 全螢幕：手機退出全螢幕後遊戲會自動暫停，要按「全螢幕」鈕才會再進（瀏覽器規定要由使用者點擊觸發）。按「繼續」不會再進（2026-12-24）：Android 每次進全螢幕都跳「從頂端向下拖曳」提示，會吃掉煞車。只有進關與全螢幕鈕會要求全螢幕，從主畫面圖示開啟時略過。

## 手機連不到電腦時
- alms 專案的經驗（2026-10-11）：使用者家裡的 Wi-Fi 下手機與電腦互相連不到，改用「手機開熱點、電腦連熱點」就可以。這裡先用同樣做法，熱點重開後 IP 可能會變，以啟動視窗顯示的網址為準。

## GitHub Pages（2026-11-11 整理完成）
- 版本庫已整理成可直接發布：Three.js 放在 `lib/three.module.min.js`（r160 壓縮版）、所有路徑都是相對路徑、根目錄有 `.nojekyll`（不經 Jekyll 處理）、`manifest.webmanifest` 與 `icon.svg`（讓手機能「加到主畫面」全螢幕開啟）。
- 開啟方式：GitHub 版本庫 Settings → Pages → Source 選 Deploy from a branch → `main`、`/ (root)`。免費帳號的版本庫要是公開的才能用 Pages。
- 線上版有正式 HTTPS，不需要自簽憑證，也不用開電腦。推到 `main` 後約一兩分鐘更新；手機若還是舊版，重新整理或清快取。
- 圖示快取：沒有 service worker，但分頁圖示與主畫面圖示會被瀏覽器快取很久。改 `icon.svg` 時，要把 `index.html`（manifest 與 icon 兩個連結）和 `manifest.webmanifest`（icons 的 src）裡的 `?v=` 數字一起加 1（2026-12-05 起是 v=2）。Android 已加到主畫面的圖示要等 Chrome 重新檢查 manifest 才換；iPhone 主畫面不讀 SVG 與 manifest 圖示，要刪掉重加。
- 尚未驗證：使用者是否已開啟 Pages、線上版實際能否載入。