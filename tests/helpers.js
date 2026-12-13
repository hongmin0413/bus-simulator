// 瀏覽器回歸測試共用的小工具：固定種子亂數（跟 perf-diagnostics.cjs 同一組 LCG）與讓出事件迴圈。
export function seeded(seed) {
  return () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
}
export const tick = () => new Promise((r) => setTimeout(r, 0));