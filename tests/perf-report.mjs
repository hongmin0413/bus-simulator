// Node：node tests/perf-report.mjs 舊檔.json [更多.json]
// 把以前下載的效能 JSON 轉成現在的 .md 報告，放在同一個資料夾、同檔名；原本的 JSON 不動。寫完會讀回來核對內容完全相同。
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { reportMarkdown, parseReport } from '../js/perf-report.js';

const files = process.argv.slice(2);
if (!files.length || files.some((f) => !f.endsWith('.json'))) { console.error('用法：node tests/perf-report.mjs 舊檔.json [更多.json]'); process.exit(1); }
for (const file of files) {
  const data = parseReport(fs.readFileSync(file, 'utf8')), out = file.replace(/\.json$/, '.md');
  fs.writeFileSync(out, reportMarkdown(data));
  assert.deepEqual(parseReport(fs.readFileSync(out, 'utf8')), data);
  console.log(`${out}：${(fs.statSync(file).size / 1024).toFixed(0)} KB → ${(fs.statSync(out).size / 1024).toFixed(0)} KB`);
}