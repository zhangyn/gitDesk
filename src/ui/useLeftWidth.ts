import { useRef, useState } from 'react';

export const LEFT_MIN = 190;
export const LEFT_MAX = 620;
/** 默认左栏宽度：分支名普遍较长，窄了会被截断 */
export const LEFT_DEFAULT = 300;
/** 分隔条宽度 */
export const SPLIT_W = 5;

function loadWidth(key: string, fallback: number): number {
  const n = Number(localStorage.getItem(key));
  return Number.isFinite(n) && n >= LEFT_MIN && n <= LEFT_MAX ? n : fallback;
}

/**
 * 左栏宽度：可拖、按 key 记在本地。主窗口和历史窗口各记各的（key 不同）。
 * 返回的 startDrag 挂在分隔条的 onMouseDown 上；双击分隔条恢复默认。
 */
export function useLeftWidth(key: string, fallback = LEFT_DEFAULT) {
  const [leftW, setLeftW] = useState(() => loadWidth(key, fallback));
  const hostRef = useRef<HTMLElement | null>(null);

  const persist = (w: number) => {
    try {
      localStorage.setItem(key, String(Math.round(w)));
    } catch {
      /* 忽略 */
    }
  };

  const startDrag = (e: React.MouseEvent) => {
    e.preventDefault();
    const host = hostRef.current;
    if (!host) return;
    const rect = host.getBoundingClientRect();
    const startX = e.clientX;
    const startW = leftW;
    let latest = startW;

    const onMove = (ev: MouseEvent) => {
      const next = Math.max(
        LEFT_MIN,
        Math.min(LEFT_MAX, Math.min(rect.width * 0.6, startW + (ev.clientX - startX))),
      );
      latest = next;
      setLeftW(next);
    };
    const stop = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', stop);
      window.removeEventListener('blur', stop);
      document.body.classList.remove('is-resizing-x');
      setLeftW(latest);
      persist(latest);
    };

    document.body.classList.add('is-resizing-x');
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', stop);
    window.addEventListener('blur', stop);
  };

  const reset = () => {
    setLeftW(fallback);
    persist(fallback);
  };

  return { leftW, hostRef, startDrag, reset };
}
