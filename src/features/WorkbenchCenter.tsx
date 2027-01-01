import { useRef, useState } from 'react';
import { useStore } from '../store';
import { ChangesPanel } from './ChangesPanel';
import { DetailPanel } from './DetailPanel';

const SPLITTER_PX = 5;
/** 文件列表宽度按像素记（和左栏一样），主窗口自己一个键，不和历史窗口共用 */
const W_KEY = 'gitdesk.workbench.filesW';
const MIN_W = 240;
const MAX_W = 760;
const DEFAULT_W = 400;

function loadWidth(): number {
  const n = Number(localStorage.getItem(W_KEY));
  return Number.isFinite(n) && n >= MIN_W && n <= MAX_W ? n : DEFAULT_W;
}

/**
 * 主窗口的主区：左边改动文件列表，右边差异，中间分隔条可拖。
 * 没有提交图，也没有提交 / stash 页签——那些在历史窗口里。
 */
export function WorkbenchCenter() {
  const [width, setWidth] = useState(loadWidth);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const target = useStore((s) => s.target);

  const showDiff = !!target && (target.kind === 'file' || target.kind === 'compare');

  const startDrag = (e: React.MouseEvent) => {
    e.preventDefault();
    const host = hostRef.current;
    if (!host) return;
    const rect = host.getBoundingClientRect();
    const startX = e.clientX;
    const startW = width;
    let latest = startW;

    const onMove = (ev: MouseEvent) => {
      const next = Math.max(
        MIN_W,
        Math.min(MAX_W, Math.min(rect.width * 0.7, startW + (ev.clientX - startX))),
      );
      latest = next;
      setWidth(next);
    };
    const stop = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', stop);
      window.removeEventListener('blur', stop);
      document.body.classList.remove('is-resizing-x');
      try {
        localStorage.setItem(W_KEY, String(Math.round(latest)));
      } catch {
        /* 忽略 */
      }
    };

    document.body.classList.add('is-resizing-x');
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', stop);
    window.addEventListener('blur', stop);
  };

  return (
    <div
      className="workbench-center"
      ref={hostRef}
      style={{ gridTemplateColumns: `${width}px ${SPLITTER_PX}px minmax(0, 1fr)` }}
    >
      <section className="pane">
        <ChangesPanel variant="workbench" />
      </section>
      <div
        className="splitter hsplit"
        onMouseDown={startDrag}
        onDoubleClick={() => {
          setWidth(DEFAULT_W);
          try {
            localStorage.setItem(W_KEY, String(DEFAULT_W));
          } catch {
            /* 忽略 */
          }
        }}
        title="拖动调整列表宽度 · 双击恢复默认"
      />
      <section className="pane">
        {showDiff ? <DetailPanel /> : <div className="diff-empty">选择左侧的文件查看差异</div>}
      </section>
    </div>
  );
}
