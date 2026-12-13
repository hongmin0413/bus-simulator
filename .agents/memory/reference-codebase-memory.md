# 程式碼知識圖譜（Codebase Memory MCP）使用方式（現況：2026-12-13 建立）

可選的輔助工具，不是開發前提。沒裝 MCP、工具呼叫失敗或索引過期時，一律改用 Glob、Grep、Read，專案照常開發與驗收。

## 什麼時候用
- 適合：不知道符號定義在哪、查「誰呼叫這個函式」或「這個函式呼叫誰」、改動前估計影響範圍、跨多個 `js/` 模組追呼叫鏈、看模組怎麼分工。
- 不必用：單檔小修、已知檔案與行號、改文字或樣式、查設定值與註解、讀 `.md`。這些直接用 Grep／Read 更快。
- 圖譜只回答結構問題，不能取代驗收。改完仍要照 AGENTS.md 的效能與功能驗收跑測試。

## 索引設定（本專案）
- 專案名 `bus-simulator`，根目錄就是倉庫根目錄。2026-12-13 以 `moderate` 模式建立：86 個檔案、2807 節點、10327 邊。
- 自動排除，不用另設 `.cbmignore`：`lib/three.module.min.js`（`ignored-suffix`）、`icon.svg`、`images/` 圖片、`.git`、`.cert`、`.agents/memory/images/*`、`.agents/skills/game-engine/assets`。
- 索引包含 `tests/`（`tests/` 的符號名可能混進搜尋結果，必要時用 `file_pattern` 過濾）。
- 圖資料庫存在使用者家目錄的快取（`~/.cache/codebase-memory-mcp/`，約 13 MB），不在倉庫內。
- 不要開 `persistence` 選項：它會在倉庫內寫 `.codebase-memory/graph.db.zst`，而 `.gitignore` 沒有這個路徑，會變成未追蹤檔案。真的要開，先把該路徑加進 `.gitignore`，且不得提交。

## 確認索引狀態（用圖譜結果前先做）
1. `list_projects`：有 `bus-simulator`，且 root 與分支符合目前工作目錄。
2. `index_status`（`project: bus-simulator`）：`status: ready`，`watch.watched: true`，`indexed_at` 不比最近的改動舊太多。
3. 要引用某個檔案的結果時，`check_index_coverage` 一次只傳少數 `paths`，並設 `path_limit`。不加限制或傳整批路徑，輸出可能超過十四萬字元。
4. 已知的正常缺口：`unresolved_calls` 約 44 個，多是瀏覽器內建 API（`createElement`、`requestAnimationFrame`、`setTimeout`）。動態 `await import(...)` 與以字串取用的欄位也追不到，這類以 Grep 補查。
5. 圖譜結果與原始碼不符時，以原始碼為準，並重新索引。

## 自動更新
- 監看器（`watch`，策略 `git`，每 5 秒輪詢）會在 MCP 工作階段啟動時登記目前根目錄，檔案改動後自動重建，通常不用手動處理。2026-12-13 已實測：改 `.md` 後約 17 分鐘內索引自動更新（`indexed_at` 變新、節點數增加），未手動重新索引。切換分支後是否跟上尚未實測。
- 命令列（CLI）直接呼叫不會登記監看。
- 以下情況不要假設圖譜是新的，先看 `index_status`：切換分支、`git pull` 或 rebase 一次帶進大量改動、監看器顯示未啟用、搜尋結果缺少剛新增的函式。

## 手動更新
- 重新索引：`index_repository`，`repo_path` 傳倉庫根目錄、`name: bus-simulator`、`mode: moderate`。檔案很少時 `fast` 也夠，`full` 多做語意分析，平常不需要。
- 倉庫小，預設同步等待即可。若逾時，加 `async: true`，再用 `status: true`（同一個 `repo_path`）輪詢到 `succeeded`。
- 重新索引後再看一次 `index_status`，確認 `ready` 與節點數合理。
- 測完後的清理：不必刪除專案。真要移除用 `delete_project`，需使用者同意。

## 常用工具
- 找符號：`search_graph`（已知名稱時用 `name_pattern: ^名稱$`）。
- 呼叫關係：`trace_path`（`inbound` 看誰呼叫，`outbound` 看呼叫誰）。
- 看原始碼：`get_code_snippet`。
- 整體結構：`get_architecture`。
- 改動影響：`detect_changes`（把目前 git diff 對應到符號與影響範圍）。
- 純文字（設定值、註解、字串）仍用 Grep，這是圖譜較弱的地方。