# Memory 索引

最後整理時間：2026-11-28 23:30（只有做「更新各檔現況、整理 worklog」這類整理時才更新，單一檔案的修改時間看檔案本身）

| 名稱 | 內容 | md 指向 |
|---|---|---|
| worklog | 工作日誌（舊到新，同日合併，列點） | [worklog.md](worklog.md) |
| project-status | 目前做到哪：已完成的功能、操作配置、尚未實測的項目、駕訓班現況（2026-11-28）、待辦與想法 | [project-status.md](project-status.md) |
| feedback-user-preferences | 使用者偏好：溝通方式、遊戲設計要求（手排、離合器、後照鏡、聲音）、功能要對應真實情況（使用者提的做法先說明真實情況再讓他選）、程式與檔案慣例 | [feedback-user-preferences.md](feedback-user-preferences.md) |
| reference-driving-model | 動力、煞車與排檔模型的現況：引擎與離合器、怠速、排檔規則、鍵盤離合器、阻力與載重、平順度扣款、實測數據。調手感前先看 | [reference-driving-model.md](reference-driving-model.md) |
| reference-world-model | 道路與座標模型：格子座標與世界座標（彎路的做法）、三種道路的規格、路口尺寸，改道路或新增場景物件前先看 | [reference-world-model.md](reference-world-model.md) |
| reference-driving-school-map | 大新店駕訓班（大客貨車班）場地參考：路線順序（14 項）、位置、衛星圖與照片（images/driving-school/，不提交）、場地形狀與估計尺寸、看不出來的部分。做駕訓班關卡前先看 | [reference-driving-school-map.md](reference-driving-school-map.md) |
| reference-driving-test-spec | 大客車場考的通用尺寸與評分：S 型（曲線進退）官方規格表、官方評分表（70 分及格）、沒查到官方數字的項目、資料來源與抓不到的網站。做駕訓班關卡前先看 | [reference-driving-test-spec.md](reference-driving-test-spec.md) |
| reference-driving-exam-steps | 大客車考照要領（使用者提供）：16 個步驟各自怎麼開、方向燈打在哪、方向盤轉幾圈。做項目判定或自動駕駛時對照 | [reference-driving-exam-steps.md](reference-driving-exam-steps.md) |
| reference-driving-school-rules | 駕訓班畫法規則與使用者硬性要求：安全島／黃線配黑管／白線怎麼分、真實尺寸、不可重疊、接合處、逐項對照片；還沒做到的清單。重做場地前必讀 | [reference-driving-school-rules.md](reference-driving-school-rules.md) |
| reference-driving-school-level | 駕訓班關卡的做法：架構（app.school、場地座標、坡道）、場地配置、判定與扣分、坡道起步的調整與實測、現行車身的難度、測試方法 | [reference-driving-school-level.md](reference-driving-school-level.md) |
| reference-autopilot | 自動駕駛（目前只在主控台測試用，之後要做成遊戲功能）：做法與限制、共用程式、駕訓班整條路線（分四段）、已知問題、之後要決定的事 | [reference-autopilot.md](reference-autopilot.md) |
| reference-testing-tips | 測試注意事項：`__sim`、手機尺寸與命中測試、合成觸控的限制、模擬傾斜、存圖、測不到的項目 | [reference-testing-tips.md](reference-testing-tips.md) |
| reference-phone-access | 在手機上玩：為什麼要 HTTPS、自簽憑證做法、連不到時的排查、對外發布的選項 | [reference-phone-access.md](reference-phone-access.md) |

其他記憶請依主題分檔（例如 project-*.md、feedback-*.md、reference-*.md），並在此表格新增一列；