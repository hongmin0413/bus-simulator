// 固定的純 JS 計算基準：手機（tests/cpu-bench.html）與電腦（tests/perf-diagnostics.cjs calibrate）跑同一段，用兩邊的時間換算電腦要放慢幾倍
export function cpuBench(rounds = 5) {
  let best = Infinity;
  for (let k = 0; k < rounds; k++) {
    const start = performance.now();
    let x = 0;
    for (let i = 0; i < 3e7; i++) x += Math.sqrt(i);
    if (x < 0) return 0;   // 讓迴圈結果被用到，不會被最佳化掉
    best = Math.min(best, performance.now() - start);   // 取最快的一次：偶爾被其他工作打斷會變慢
  }
  return Math.round(best);
}