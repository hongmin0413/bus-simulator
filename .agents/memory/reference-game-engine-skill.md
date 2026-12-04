# game-engine 技能使用方式

- 後續每次工作需要 game-engine 技能時，主代理與參與該工作的子代理都先從專案根目錄讀取 `.agents/skills/game-engine/SKILL.md`。可用 PowerShell 執行 `Get-Content -Raw -Encoding UTF8 -LiteralPath .agents/skills/game-engine/SKILL.md`。技能引用的相對路徑以該技能目錄為基準。直接讀取本機技能無需 `skills-lock.json`。
- 讀完後，依本專案現有的 HTML、CSS、ES module 與 Three.js 架構，以及手機橫向遊玩的需求調整做法。沿用現有模組、目錄與無建置流程。
- 依當次需求選用技能內容，例如主迴圈時序、3D 碰撞與射線檢測、操控、音效與效能檢查。