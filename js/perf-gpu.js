// 效能診斷的 GPU 計時：EXT_disjoint_timer_query_webgl2（WebGL1 用 EXT_disjoint_timer_query）非同步量每次繪製在顯示卡上的經過時間。
// 不巢狀、不重疊；結果之後幾格才輪詢（QUERY_RESULT_AVAILABLE），不呼叫 gl.finish、不同步讀回。待回收數有上限，滿了就跳過抽樣；逾時與 disjoint 的整批丟棄。
// 只在網址加 ?performance 時由 perf-core.js 建立。Node 單元測試用假的 gl（tests/perf-stats.mjs）
export class GpuTimer {
  constructor(gl, { maxPending = 48, timeoutMs = 3000 } = {}) {
    this.maxPending = maxPending; this.timeoutMs = timeoutMs;
    this.stats = { issued: 0, resolved: 0, disjoint: 0, timeouts: 0, skippedFull: 0, lost: 0 };
    this.pending = []; this.active = null;
    this.init(gl);
  }
  init(gl) {
    this.gl = gl; this.pending = []; this.active = null; this.api = null;
    const v2 = typeof WebGL2RenderingContext !== 'undefined' ? gl instanceof WebGL2RenderingContext : !!gl?.isWebGL2;
    if (!gl) { this.status = 'unsupported'; this.reason = '沒有 WebGL context'; return; }
    if (gl.isContextLost?.()) { this.status = 'lost'; this.reason = 'WebGL context lost'; return; }
    const ext2 = v2 ? gl.getExtension('EXT_disjoint_timer_query_webgl2') : null;
    const ext1 = !v2 ? gl.getExtension('EXT_disjoint_timer_query') : null;
    if (ext2) {
      this.api = {
        create: () => gl.createQuery(), del: (q) => gl.deleteQuery(q),
        begin: (q) => gl.beginQuery(ext2.TIME_ELAPSED_EXT, q), end: () => gl.endQuery(ext2.TIME_ELAPSED_EXT),
        available: (q) => gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE), result: (q) => gl.getQueryParameter(q, gl.QUERY_RESULT),
        disjoint: () => gl.getParameter(ext2.GPU_DISJOINT_EXT),
      };
      this.status = 'ok'; this.reason = 'EXT_disjoint_timer_query_webgl2';
    } else if (ext1) {
      this.api = {
        create: () => ext1.createQueryEXT(), del: (q) => ext1.deleteQueryEXT(q),
        begin: (q) => ext1.beginQueryEXT(ext1.TIME_ELAPSED_EXT, q), end: () => ext1.endQueryEXT(ext1.TIME_ELAPSED_EXT),
        available: (q) => ext1.getQueryObjectEXT(q, ext1.QUERY_RESULT_AVAILABLE_EXT), result: (q) => ext1.getQueryObjectEXT(q, ext1.QUERY_RESULT_EXT),
        disjoint: () => gl.getParameter(ext1.GPU_DISJOINT_EXT),
      };
      this.status = 'ok'; this.reason = 'EXT_disjoint_timer_query';
    } else { this.status = 'unsupported'; this.reason = (v2 ? 'WebGL2' : 'WebGL1') + ' 不支援 disjoint timer query（瀏覽器或驅動未提供）'; }
  }
  get ok() { return this.status === 'ok'; }
  // 開始量一段；不能開（不支援、已有一段在量、待回收滿了）就回傳 false，呼叫端照常繪製
  begin(tag, now) {
    if (!this.ok || this.active) return false;
    if (this.pending.length >= this.maxPending) { this.stats.skippedFull++; return false; }
    const q = this.api.create();
    if (!q) return false;
    this.api.begin(q);
    this.active = { q, tag, t: now };
    this.stats.issued++;
    return true;
  }
  end() {
    if (!this.active) return;
    if (this.ok) { this.api.end(); this.pending.push(this.active); }
    this.active = null;
  }
  // 每格開頭（沒有在量的時候）呼叫：收已完成的結果。onResult(tag, ms)、onDrop(tag, reason)
  poll(now, onResult, onDrop) {
    if (!this.ok || this.active) return;
    if (this.pending.length && this.api.disjoint()) {   // 期間 GPU 計時不連續（降頻、切換等）：待回收的全部不可信
      for (const p of this.pending) { this.api.del(p.q); this.stats.disjoint++; onDrop?.(p.tag, 'disjoint'); }
      this.pending.length = 0;
      return;
    }
    while (this.pending.length) {
      const p = this.pending[0];
      if (this.api.available(p.q)) {
        const ns = this.api.result(p.q);
        this.api.del(p.q); this.pending.shift(); this.stats.resolved++;
        onResult(p.tag, Number(ns) / 1e6);
      } else if (now - p.t > this.timeoutMs) {
        this.api.del(p.q); this.pending.shift(); this.stats.timeouts++;
        onDrop?.(p.tag, 'timeout');
      } else break;   // 結果依序完成，最舊的還沒好就下一格再看
    }
  }
  // context lost：舊的 query 物件已失效，不能再 delete；全部當作丟棄
  lost(onDrop) {
    for (const p of this.pending) { this.stats.lost++; onDrop?.(p.tag, 'context-lost'); }
    if (this.active) { this.stats.lost++; onDrop?.(this.active.tag, 'context-lost'); }
    this.pending = []; this.active = null;
    this.status = 'lost'; this.reason = 'WebGL context lost';
  }
  restored(gl) { this.init(gl); }
  dispose() {
    if (this.ok) { if (this.active) { this.api.end(); this.api.del(this.active.q); } for (const p of this.pending) this.api.del(p.q); }
    this.pending = []; this.active = null;
  }
}