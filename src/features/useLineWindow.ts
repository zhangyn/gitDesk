import { useEffect, useMemo, useRef, useState } from 'react';

/**
 * diff 行级窗口化：给每行高度，返回「可见行区间 + 上下占位高度」。
 *
 * 滚动容器不是本组件（是外层 .diff），所以向上找最近的 overflow:auto 祖先。
 * rAF 合并 scroll 事件；容器尺寸/scrollTop 变化都触发重算。
 *
 * 高度支持逐行不同（hunk 头 / gap / meta 与普通 diff 行高度不同），
 * 用前缀和 + 二分定位可见区间，避免混合行高下滚动错位。
 * 行高不固定时（换行模式 wordWrap）不能用——调用方负责在 wrap 模式退回全量渲染。
 */
export function useLineWindow(
  heights: number[],
  enabled: boolean,
): {
  ref: React.RefObject<HTMLDivElement>;
  start: number;
  end: number;
  padTop: number;
  padBottom: number;
} {
  const totalLines = heights.length;
  const ref = useRef<HTMLDivElement | null>(null);
  const [win, setWin] = useState({
    start: 0,
    end: enabled ? Math.min(totalLines, 200) : totalLines,
  });

  // offsets[i] = 第 i 行顶部到节点顶部的像素距离；offsets[totalLines] = 总高度
  const offsets = useMemo(() => {
    const arr = new Array<number>(totalLines + 1);
    arr[0] = 0;
    for (let i = 0; i < totalLines; i++) arr[i + 1] = arr[i] + heights[i];
    return arr;
  }, [heights, totalLines]);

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
    // 第一个 bottom > y 的行；y 超出底部时返回 totalLines
    const findIndex = (y: number): number => {
      let lo = 0;
      let hi = totalLines;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (offsets[mid + 1] > y) hi = mid;
        else lo = mid + 1;
      }
      return lo;
    };
    const measure = () => {
      const node = ref.current;
      if (!node) return;
      const nr = node.getBoundingClientRect();
      const sr = scroller.getBoundingClientRect();
      // 节点随滚动一起移动，sr.top - nr.top 已经是视口顶在节点内的偏移；
      // 再加 scrollTop 会把偏移算成两倍，滚过几屏后窗口落在内容之外（显示空白）
      const visibleTop = Math.max(0, sr.top - nr.top);
      const visibleBottom = visibleTop + Math.max(0, sr.bottom - sr.top);
      const start = Math.max(0, findIndex(visibleTop) - OVERSCAN);
      const end = Math.min(totalLines, findIndex(visibleBottom) + OVERSCAN + 1);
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
  }, [enabled, totalLines, offsets]);

  const start = enabled ? Math.min(win.start, totalLines) : 0;
  const end = enabled ? Math.min(win.end, totalLines) : totalLines;
  return {
    ref,
    start,
    end,
    padTop: enabled ? (offsets[start] ?? 0) : 0,
    padBottom: enabled ? Math.max(0, (offsets[totalLines] ?? 0) - (offsets[end] ?? 0)) : 0,
  };
}
