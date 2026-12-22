import { useEffect, useRef, useState } from 'react';

/**
 * diff 行级窗口化：给一个内容总行数，返回「可见行区间 + 上下占位高度」。
 *
 * 滚动容器不是本组件（是外层 .diff），所以向上找最近的 overflow:auto 祖先。
 * rAF 合并 scroll 事件；容器尺寸/scrollTop 变化都触发重算。
 *
 * 行高必须固定（.diff 的 line-height = --diff-lh，调用方传同一个值），换行模式下（wordWrap）不能用——
 * 调用方负责在 wrap 模式退回全量渲染。
 */
export function useLineWindow(
  totalLines: number,
  lineHeight: number,
  enabled: boolean,
): {
  ref: React.RefObject<HTMLDivElement>;
  start: number;
  end: number;
  padTop: number;
  padBottom: number;
} {
  const ref = useRef<HTMLDivElement | null>(null);
  const [win, setWin] = useState({ start: 0, end: enabled ? 200 : totalLines });

  useEffect(() => {
    if (!enabled) {
      setWin({ start: 0, end: totalLines });
      return;
    }
    const el = ref.current;
    let scroller: HTMLElement | null = null;
    let p: HTMLElement | null = el;
    while (p && p !== document.body) {
      const s = getComputedStyle(p);
      if (/(auto|scroll)/.test(s.overflowY)) {
        scroller = p;
        break;
      }
      p = p.parentElement;
    }
    if (!scroller) {
      setWin({ start: 0, end: totalLines });
      return;
    }

    let raf = 0;
    const OVERSCAN = 60;
    const measure = () => {
      const node = ref.current;
      if (!node) return;
      const nr = node.getBoundingClientRect();
      const sr = scroller.getBoundingClientRect();
      const visibleTop = Math.max(0, sr.top - nr.top + scroller.scrollTop);
      const visibleBottom = visibleTop + (sr.bottom - sr.top);
      const start = Math.max(0, Math.floor(visibleTop / lineHeight) - OVERSCAN);
      const end = Math.min(totalLines, Math.ceil(visibleBottom / lineHeight) + OVERSCAN);
      setWin((w) => (w.start === start && w.end === end ? w : { start, end }));
    };
    const onScroll = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        measure();
      });
    };
    const ro = new ResizeObserver(onScroll);
    ro.observe(scroller);
    scroller.addEventListener('scroll', onScroll, { passive: true });
    measure();
    return () => {
      if (raf) cancelAnimationFrame(raf);
      ro.disconnect();
      scroller.removeEventListener('scroll', onScroll);
    };
  }, [enabled, totalLines, lineHeight]);

  const start = enabled ? Math.min(win.start, totalLines) : 0;
  const end = enabled ? Math.min(win.end, totalLines) : totalLines;
  return {
    ref,
    start,
    end,
    padTop: start * lineHeight,
    padBottom: Math.max(0, (totalLines - end) * lineHeight),
  };
}
