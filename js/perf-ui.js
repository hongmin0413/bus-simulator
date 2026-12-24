// 效能診斷的畫面：上方中央的精簡數字（約每秒更新，點一下開詳細頁），詳細頁有各鏡頭、資源、分類與記錄／匯出按鈕。只在 ?performance 時載入
import { reportMarkdown } from './perf-report.js';
const SIZE_KEY = 'bus-perf-hud';
const fmt = (v, d = 1) => (v === null || v === undefined ? 'N/A' : v === 'inactive' ? '—' : typeof v === 'number' ? v.toFixed(d) : String(v));
const big = (v) => (v >= 1e6 ? (v / 1e6).toFixed(2) + 'M' : v >= 1e3 ? (v / 1e3).toFixed(0) + 'k' : String(v));
const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

export function installUi(p) {
  const box = document.body.appendChild(Object.assign(document.createElement('div'), { id: 'perfBox' }));
  const panel = document.body.appendChild(Object.assign(document.createElement('div'), { id: 'perfPanel', hidden: true }));
  let small = true;
  try { small = localStorage.getItem(SIZE_KEY) !== 'full'; } catch { /* 存不了就用預設 */ }   // 預設小（三行），按過「HUD：大」才記成 full
  // 診斷介面的觸控不能變成方向盤拖曳或踏板
  for (const el of [box, panel]) for (const type of ['pointerdown', 'pointerup', 'touchstart', 'touchend', 'mousedown']) el.addEventListener(type, (e) => e.stopPropagation());
  box.addEventListener('click', () => { panel.hidden = !panel.hidden; ui.update(); });

  const btn = (label, fn) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = label; b.addEventListener('click', () => { fn(b); ui.update(); }); return b; };
  const bar = document.createElement('div'); bar.className = 'perfBtns';
  const note = document.createElement('div'); note.className = 'perfNote';
  const say = (text) => { note.textContent = text; };
  bar.append(
    btn('60 秒', () => { p.start({ warmupMs: 10000, durationMs: 60000, label: '60s' }); say('暖機 10 秒後記錄 60 秒'); }),
    btn('30 秒', () => { p.start({ warmupMs: 10000, durationMs: 30000, label: '30s' }); say('暖機 10 秒後記錄 30 秒'); }),
    btn('30 分', () => { p.start({ warmupMs: 10000, durationMs: 1800000, label: '30min' }); say('暖機 10 秒後記錄 30 分鐘'); }),
    btn('不限時', () => { p.start({ warmupMs: 0, durationMs: 0, label: 'manual' }); say('記錄中，按停止結束'); }),
    btn('停止', () => { p.stop(); say('已停止，數字凍結'); }),
    btn('重置', () => { p.reset(); say('已清除，重新累積'); }),
    btn('複製摘要', async () => {
      const text = p.summaryText();
      try { await navigator.clipboard.writeText(text); say('已複製'); }
      catch { const t = document.createElement('textarea'); t.value = text; panel.append(t); t.select(); try { document.execCommand('copy'); say('已複製'); } catch { say('無法複製，請手動選取下方文字'); } t.remove(); }
    }),
    btn('下載量測結果', () => {
      const data = p.exportData(), blob = new Blob([reportMarkdown(data)], { type: 'text/markdown;charset=utf-8' }), a = document.createElement('a');
      // 檔名：perf-關卡-本機日期-時分（例 perf-L3-3-20261209-1638.md），關卡取格數最多的那一段；版本由分析時依 meta.url 與 meta.time 對 git 紀錄
      const seg = [...data.summary.segments].sort((x, y) => y.frames - x.frames)[0], lv = seg?.key.match(/\|(L\d+(?:-\d+)?)\|/)?.[1], d = new Date(), z = (n) => String(n).padStart(2, '0');
      a.href = URL.createObjectURL(blob); a.download = `perf-${lv ? lv + '-' : ''}${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}.md`; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    }),
    btn('估算容量', () => { p.estimateMemory(); say('容量估算已顯示在下方細項'); }),   // 細項在詳細文字「JS Heap」下一行；按鈕列下方先給回應，詳細頁很長時才不會以為沒反應
    btn(p.categoriesOn ? '分類：開' : '分類：關', (b) => { p.setCategories(!p.categoriesOn); b.textContent = p.categoriesOn ? '分類：開' : '分類：關'; }),
    btn(small ? 'HUD：小' : 'HUD：大', (b) => { small = !small; b.textContent = small ? 'HUD：小' : 'HUD：大'; try { localStorage.setItem(SIZE_KEY, small ? 'small' : 'full'); } catch { /* 略 */ } }),   // 標籤顯示目前大小，跟「分類：開／關」一樣
    btn('關閉', () => { panel.hidden = true; }),
  );
  const pre = document.createElement('pre');
  panel.append(bar, note, pre);
  if (p.mode === 'detail') panel.hidden = false;

  const ui = {
    update() {
      const L = p.last, r = p.rec;
      const recText = r.state === 'recording' ? (r.firstNow === null ? '暖機中' : `記錄 ${mmss(r.measuredMs / 1000)}`) : r.state === 'stopped' ? '已停止' : '';
      if (!L) { box.textContent = '效能診斷：量測中…'; return; }
      const gpuOk = p.gpu.ok, gp = (id) => (gpuOk ? fmt(L.gpuPass[id], 2) : 'N/A');
      const isFsd = L.key.startsWith('fsd|');
      const lines = [
        `${L.fps} FPS｜影格 P95 ${fmt(L.frameP95)}・P99 ${fmt(L.frameP99)} ms`,
        `CPU 工作 ${fmt(L.work)} ms（最長 ${fmt(L.workMax, 0)}）｜GPU ${gpuOk ? fmt(L.gpu, 2) + ' ms' : 'N/A'}`,
        isFsd
          ? `FSD ${fmt(L.fsdCpuMsPerFrame)} ms/格（${fmt(L.fsdStepsPerSec, 0)}步/s・${fmt(L.simRate, 2)}×）・鏡 ${fmt(L.mirrors)}・主 ${fmt(L.main)}`
          : `模擬 ${fmt(L.sim)}・鏡子 ${fmt(L.mirrors)}・主畫面 ${fmt(L.main)}・其他 ${fmt(L.other)}`,
      ];
      if (!small) lines.push(
        `Draws ${L.draws}/格｜三角形 ${big(L.tris)}/格`,
        `GPU 主 ${gp('main')}・左 ${gp('mirL')}・右 ${gp('mirR')}・圓 ${gp('mirC')}・倒車 ${gp('monitor')}`,
        `鏡面 Hz 左 ${fmt(L.hz.mirL, 0)}・右 ${fmt(L.hz.mirR, 0)}・圓 ${fmt(L.hz.mirC, 0)}・倒車 ${fmt(L.hz.monitor, 0)}`,
        `Geo ${L.geometries}・Tex ${L.textures}・Programs ${L.programs ?? 'N/A'}${recText ? '｜' + recText : ''}［詳細］`,
      );
      else if (recText) lines[2] += '｜' + recText;   // 小：前三行，記錄狀態接在第三行
      box.textContent = lines.join('\n');
      if (!panel.hidden) pre.textContent = detailText(p);
    },
  };
  return ui;
}

// 詳細頁：目前段落的分項（從開始記錄或重置起累計）
function detailText(p) {
  const L = p.last, sum = p.rec.summary(), seg = sum.segments.find((s) => s.key === L.key), g = p.gpu, out = [];
  out.push(`模式 ${p.mode}・段落 ${L.key}・記錄 ${sum.state}${sum.label ? '（' + sum.label + '）' : ''} ${sum.measuredSec} 秒・跳過 暖機 ${sum.skipped.warmup}／停止後 ${sum.skipped.stopped} 格`);
  out.push(`GPU 計時 ${g.status}（${g.reason}）：發出 ${g.stats.issued}・完成 ${g.stats.resolved}・待回收 ${g.pending.length}・disjoint ${g.stats.disjoint}・逾時 ${g.stats.timeouts}・佇列滿跳過 ${g.stats.skippedFull}・lost ${g.stats.lost}・晚到丟棄 ${sum.gpu.lateDropped}`);
  out.push('GPU 是遊戲 WebGL 繪製在顯示卡上的經過時間，不是整機 GPU 使用率、瓦數或溫度；CPU 與 GPU 時間不能相加當影格時間');
  if (seg) {
    out.push('');
    out.push(`影格（${seg.frames} 格）：${seg.fps} FPS・平均 ${fmt(seg.frameMs.mean, 2)}・P50 ${fmt(seg.frameMs.p50, 2)}・P95 ${fmt(seg.frameMs.p95, 2)}・P99 ${fmt(seg.frameMs.p99, 2)}・P99.9 ${fmt(seg.frameMs.p999, 2)}・最大 ${fmt(seg.frameMs.max, 1)} ms・>33/50/100/150/200/250 ms：${seg.frameThresholds.over33}/${seg.frameThresholds.over50}/${seg.frameThresholds.over100}/${seg.frameThresholds.over150}/${seg.frameThresholds.over200}/${seg.frameThresholds.over250}（主影格提交間隔，非螢幕實際顯示）`);
    out.push(`CPU 工作：平均 ${seg.cpuMs.mean}・P95 ${seg.cpuMs.p95}・P99 ${seg.cpuMs.p99}・P99.9 ${seg.cpuMs.p999}・最大 ${seg.cpuMs.max}｜>50/100/150/200/250 ms：${seg.cpuThresholds.over50}/${seg.cpuThresholds.over100}/${seg.cpuThresholds.over150}/${seg.cpuThresholds.over200}/${seg.cpuThresholds.over250}｜模擬 ${seg.cpuMs.sim}・鏡子 ${seg.cpuMs.mirrors}・主畫面 ${seg.cpuMs.main}・其他 ${seg.cpuMs.other} ms`);
    const gt = seg.gpuTotalMs;
    out.push(`GPU 整格：${typeof gt === 'object' ? `平均 ${gt.mean}・P95 ${gt.p95}・最大 ${gt.max} ms（${gt.n} 筆、不完整 ${gt.incompleteFrames}）` : gt}`);
    out.push(`Draws/格 平均 ${seg.draws.mean}・P95 ${seg.draws.p95}・每秒 ${seg.draws.perSecond}｜三角形/格 平均 ${big(seg.triangles.mean)}・P95 ${big(seg.triangles.p95)}・每秒 ${big(seg.triangles.perSecond)}`);
    out.push('');
    out.push('鏡頭      次/格   draws/次  三角形/次  CPU ms/次  GPU ms/次（P95・筆數・覆蓋率）');
    for (const id of ['main', 'mirL', 'mirR', 'mirC', 'monitor', 'overlay']) {
      const a = seg.passes[id], gg = seg.gpuPassMs[id];
      if (a === 'inactive') { out.push(`${id.padEnd(9)} inactive`); continue; }
      const gtxt = typeof gg === 'object' ? `${gg.mean}（${gg.p95}・${gg.n}・${(gg.coverage * 100).toFixed(0)}%）` : gg;
      out.push(`${id.padEnd(9)} ${String(a.perFrame).padEnd(7)} ${String(a.drawsPerRender).padEnd(9)} ${big(a.trisPerRender).padEnd(10)} ${String(a.cpuPerRender).padEnd(10)} ${gtxt}`);
    }
    out.push('');
    out.push('鏡面更新：' + ['mirL', 'mirR', 'mirC', 'monitor'].map((id) => { const m = seg.mirrors[id]; return m === 'inactive' ? `${id} inactive` : `${id} ${m.hz} Hz（間隔 平均 ${m.interval.mean}・P95 ${m.interval.p95}・最大 ${m.interval.max} ms）`; }).join('\n          '));
    out.push(`模擬：實步 ${seg.sim.actualStepsPerSec} 步/秒（換算 ${seg.sim.stepsPerSec}）・實倍率 ${seg.sim.actualSimRate}×（目標 ${seg.sim.targetSimRate}×）・丟棄 ${seg.sim.droppedMs} ms・積壓最大 ${seg.sim.backlogMaxMs} ms`);
    if (seg.fsd) out.push(`FSD：實步 ${seg.fsd.steps}（${seg.fsd.stepsPerSec}/s）・單步 ${fmt(seg.fsd.stepCpuMs.mean, 3)}（P95 ${fmt(seg.fsd.stepCpuMs.p95, 3)}・最大 ${fmt(seg.fsd.stepCpuMs.max, 2)}）ms・決策總計 ${seg.fsd.decisionCpuTotalMs} ms・FSD CPU ${seg.fsd.cpuMsPerSecond} ms/s（約 ${seg.fsd.cpuMsPerFrame} ms/格）・已量測 JS ${seg.trackedJsMsPerSecond} ms/s・yield ${seg.fsd.yields}（均批 ${seg.fsd.avgBatchSteps}・rAF ${seg.fsd.wakeRaf}/timer ${seg.fsd.wakeTimer}・reset ${seg.fsd.clockResets}）・等待 ${seg.fsd.waitWallMs} ms・最大落後 ${seg.fsd.backlogMaxWallMs} ms・捨棄模擬 ${seg.fsd.droppedSimMs} ms`);
    out.push(`rAF：回呼 ${seg.raf.callbacks}・實際渲染 ${seg.raf.rendered}・上限跳過 ${seg.raf.capSkipped}`);
  }
  out.push(`負載：車 ${L.cars ?? 'N/A'}（啟用 ${L.activeCars ?? 'N/A'}）・行人 ${L.peds ?? 'N/A'}（過馬路 ${L.walkingPeds ?? 'N/A'}）・診斷自身約 ${L.selfMs} ms/格`);
  const r = p.res;
  out.push(`資源（renderer.info，不等於 VRAM）：Geo ${r.start?.geometries}→${r.cur?.geometries}（最高 ${r.max.geometries}）・Tex ${r.start?.textures}→${r.cur?.textures}（最高 ${r.max.textures}）・Programs ${r.cur?.programs ?? 'N/A'}`);
  out.push(`JS Heap ${r.cur?.heapMiB ?? 'N/A'} MiB（最高 ${r.max.heapMiB || 'N/A'}；Chrome 量化值）・GC N/A（網頁無可靠 API）`);
  if (p.memoryEstimate) { const m = p.memoryEstimate; out.push(`容量估算：幾何 ${m.geometryMiB}・貼圖 ${m.textureMiB}・鏡面 RT ${m.renderTargetMiB}・畫布 ${m.drawingBuffer.MiB}・合計約 ${m.totalMiB} MiB（${m.geometries} 幾何、${m.textures} 貼圖；估計值）`); }
  if (sum.transitions.length) out.push('切換：' + sum.transitions.slice(-6).map((t) => `${t.from}→${t.to} ${t.ms} ms${t.loadMs ? `（載入 ${t.loadMs}）` : ''}${t.reason !== 'segment' ? '［' + t.reason + '］' : ''}`).join('、'));
  if (p.cat.frames) {
    const t = p.categoryTable();
    out.push('', `分類（抽樣 ${t.sampledFrames} 格，每格平均；鏡面每格只輪拍一面）`);
    for (const pass in t.byPass) out.push(`${pass}：` + t.byPass[pass].map((c) => `${c.cat} ${c.draws}次/${big(c.tris)}`).join('・'));
  }
  return out.join('\n');
}