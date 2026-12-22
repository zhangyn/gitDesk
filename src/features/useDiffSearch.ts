import { useCallback, useEffect, useRef, useState } from 'react';

interface Match {
  /** 文件索引 */
  fi: number;
  hunkIndex: number;
  lineIndex: number;
}

/**
 * diff 内搜索（Ctrl+F）：匹配行高亮 + 上下导航 + 计数。
 * 匹配在 patches 引用变化时重算（数据量=行数，线性扫描毫秒级）。
 * 高亮用 CSS 类（dl.is-hit），滚动定位交给调用方传入的 scrollToLine。
 */
export function useDiffSearch(
  patches: Array<{ hunks: Array<{ lines: Array<{ text: string; kind: string }> }> }>,
  enabled: boolean,
): {
  /** 是否打开（Ctrl+F 开，Esc 关） */
  open: boolean;
  query: string;
  setQuery: (q: string) => void;
  openBar: () => void;
  close: () => void;
  matches: Match[];
  /** 当前第几个匹配（0 基） */
  cursor: number;
  next: () => void;
  prev: () => void;
  /** 判断某行是否命中（渲染时用） */
  isHit: (fi: number, hi: number, li: number) => boolean;
  /** 判断某行是否是当前光标命中 */
  isCursor: (fi: number, hi: number, li: number) => boolean;
  containerRef: React.RefObject<HTMLDivElement | null>;
} {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  // Ctrl+F 打开（只在 diff 面板挂载时生效）
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [enabled]);

  // 打开时聚焦
  useEffect(() => {
    if (open) requestAnimationFrame(() => inputRef.current?.focus());
  }, [open]);

  const close = useCallback(() => {
    setOpen(false);
    setQuery('');
  }, []);

  // Esc 关闭（bar 内输入时同样生效）
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        close();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, close]);

  // 数据/关键词变化时重算匹配
  const q = open && query.trim() ? query.trim().toLowerCase() : '';
  const matches: Match[] = open
    ? (() => {
        const out: Match[] = [];
        patches.forEach((p, fi) => {
          p.hunks.forEach((h, hi) => {
            h.lines.forEach((l, li) => {
              if (q && l.text.toLowerCase().includes(q))
                out.push({ fi, hunkIndex: hi, lineIndex: li });
            });
          });
        });
        return out;
      })()
    : [];
  const clampedCursor = matches.length > 0 ? Math.min(cursor, matches.length - 1) : 0;

  const next = useCallback(() => {
    if (matches.length === 0) return;
    setCursor((c) => (c + 1) % matches.length);
  }, [matches.length]);
  const prev = useCallback(() => {
    if (matches.length === 0) return;
    setCursor((c) => (c - 1 + matches.length) % matches.length);
  }, [matches.length]);

  const hitSet = new Set(matches.map((m) => `${m.fi}:${m.hunkIndex}:${m.lineIndex}`));
  const cursorKey = matches[clampedCursor]
    ? `${matches[clampedCursor].fi}:${matches[clampedCursor].hunkIndex}:${matches[clampedCursor].lineIndex}`
    : '';

  const isHit = useCallback(
    (fi: number, hi: number, li: number) => hitSet.has(`${fi}:${hi}:${li}`),
    // hitSet/cursorKey 每渲染重建，直接引用即可
    [q, open, patches],
  );
  const isCursor = useCallback(
    (fi: number, hi: number, li: number) => cursorKey === `${fi}:${hi}:${li}`,
    [cursorKey],
  );

  return {
    open,
    query,
    setQuery,
    openBar: () => setOpen(true),
    close,
    matches,
    cursor: clampedCursor,
    next,
    prev,
    isHit,
    isCursor,
    containerRef: inputRef as unknown as React.RefObject<HTMLDivElement | null>,
  };
}
