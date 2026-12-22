import type { DiffHunk } from '../types';
import type { Segment } from './wordWorker';

/**
 * wordDiff 的 Worker 管理器：把 O(行数×token 数) 的 LCS 计算移出主线程，
 * 大文件的行内差异不再冻结 UI。
 *
 * 请求粒度 = 一个 patch 的全部 hunk；结果按 patch 引用缓存。
 * 竞态：patch 换了旧结果直接丢弃（调用方按 reqId 匹配）。
 */

type ResultMap = Map<number, Map<number, Segment[]>>;
export type { ResultMap };

let worker: Worker | null = null;
let seq = 0;
const pending = new Map<number, (res: ResultMap) => void>();

function getWorker(): Worker | null {
  if (worker) return worker;
  try {
    worker = new Worker(new URL('./word.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (ev: MessageEvent) => {
      const { id, entries } = ev.data as {
        id: number;
        entries: Array<{ hi: number; li: number; a?: Segment[]; b?: Segment[] }>;
      };
      const resolve = pending.get(id);
      if (!resolve) return;
      pending.delete(id);
      const map = new Map<number, Map<number, Segment[]>>();
      for (const e of entries) {
        let m = map.get(e.hi);
        if (!m) {
          m = new Map();
          map.set(e.hi, m);
        }
        if (e.a) m.set(e.li, e.a);
        if (e.b) m.set(e.li, e.b);
      }
      resolve(map);
    };
    worker.onerror = () => {
      // worker 崩了：把所有挂起请求以空结果放行（视图退回整行标记，不卡死）
      for (const [, resolve] of pending) resolve(new Map());
      pending.clear();
    };
    return worker;
  } catch {
    return null; // 环境不支持 worker（极老 WebView），调用方走主线程兜底
  }
}

/** patch 引用：用 hunk 数组本身做 key（DiffView 的 useMemo 依赖就是它） */
const cache = new WeakMap<DiffHunk[], ResultMap>();

/**
 * 计算一个 patch 的 wordDiff 映射。已有缓存立即返回；否则发 Worker，
 * resolve 后调用方 setState 一次。
 */
export function getWordMaps(hunks: DiffHunk[], onReady: (m: ResultMap) => void): ResultMap | null {
  const cached = cache.get(hunks);
  if (cached) {
    onReady(cached);
    return cached;
  }
  const w = getWorker();
  if (!w) {
    // 兜底：同步算（旧行为）
    import('./word').then(({ buildWordMap }) => {
      const m = new Map<number, Map<number, Segment[]>>();
      hunks.forEach((h, hi) => m.set(hi, buildWordMap(h)));
      cache.set(hunks, m);
      onReady(m);
    });
    return null;
  }
  const id = ++seq;
  pending.set(id, (m) => {
    cache.set(hunks, m);
    onReady(m);
  });
  w.postMessage({
    id,
    hunks: hunks.map((h, hi) => ({
      hi,
      lines: h.lines.map((l, li) => ({ i: li, kind: l.kind, text: l.text })),
    })),
  });
  return null;
}
