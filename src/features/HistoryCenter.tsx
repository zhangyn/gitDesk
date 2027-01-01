import { useRef, useState } from 'react';
import { ChangesPanel } from './ChangesPanel';
import { DetailPanel } from './DetailPanel';
import { CommitList } from './CommitList';

const SPLITTER_PX = 5;

/** 上下比例：提交图 /（文件 | 差异） */
const V_KEY = 'gitdesk.history.v';
const DEFAULT_V = [56, 44];
const MIN_V = [12, 20];
/** 左右比例：文件列表 / 差异 */
const H_KEY = 'gitdesk.history.h';
const DEFAULT_H = [30, 70];
const MIN_H = [14, 30];

function loadArr(key: string, len: number, fallback: number[], min: number[]): number[] {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const arr = JSON.parse(raw) as unknown;
    if (
      Array.isArray(arr) &&
      arr.length === len &&
      arr.every((n) => typeof n === 'number' && Number.isFinite(n)) &&
      arr.every((n, i) => n >= min[i])
    ) {
      return arr;
    }
  } catch {
    /* 忽略坏数据 */
  }
  return fallback;
}

function persistArr(key: string, value: number[]): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* 忽略配额错误 */
  }
}

/** 拖拽一条分隔条：只改相邻两段的比例，其它段不动 */
function useSplitDrag(
  sizes: number[],
  setSizes: (next: number[]) => void,
  min: number[],
  axis: 'y' | 'x',
  hostRef: React.RefObject<HTMLDivElement | null>,
) {
  return (e: React.MouseEvent) => {
    e.preventDefault();
    const host = hostRef.current;
    if (!host) return;

    const rect = host.getBoundingClientRect();
    const usable = (axis === 'y' ? rect.height : rect.width) - SPLITTER_PX;
    const start = [...sizes];
    const pair = start[0] + start[1];
    const startXY = axis === 'y' ? e.clientY : e.clientX;
    let latest = start;

    const onMove = (ev: MouseEvent) => {
      const delta = (((axis === 'y' ? ev.clientY : ev.clientX) - startXY) / usable) * pair;
      let a = start[0] + delta;
      a = Math.max(min[0], Math.min(pair - min[1], a));
      latest = [a, pair - a];
      setSizes(latest);
    };
    // 兜底：mouseup 丢在窗口外时 blur 也要收尾，避免拖拽状态卡死
    const stop = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', stop);
      window.removeEventListener('blur', stop);
      document.body.classList.remove(axis === 'y' ? 'is-resizing' : 'is-resizing-x');
      persistArr(axis === 'y' ? V_KEY : H_KEY, latest);
    };

    document.body.classList.add(axis === 'y' ? 'is-resizing' : 'is-resizing-x');
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', stop);
    window.addEventListener('blur', stop);
  };
}

/**
 * 历史窗口的中间区域：上方提交图（整宽），下方一行「选中提交的文件 | 差异」。
 * 两条分隔条都可拖动、双击恢复默认，比例各自记住。
 */
export function HistoryCenter() {
  const [vSizes, setVSizes] = useState(() => loadArr(V_KEY, 2, DEFAULT_V, MIN_V));
  const [hSizes, setHSizes] = useState(() => loadArr(H_KEY, 2, DEFAULT_H, MIN_H));
  const hostRef = useRef<HTMLDivElement | null>(null);

  const dragV = useSplitDrag(vSizes, setVSizes, MIN_V, 'y', hostRef);
  const dragH = useSplitDrag(hSizes, setHSizes, MIN_H, 'x', hostRef);

  return (
    <div
      className="stack"
      ref={hostRef}
      style={{
        gridTemplateRows: `minmax(120px, ${vSizes[0]}fr) ${SPLITTER_PX}px minmax(160px, ${vSizes[1]}fr)`,
      }}
    >
      <section className="pane pane-history">
        <CommitList />
      </section>
      <div
        className="splitter"
        onMouseDown={dragV}
        onDoubleClick={() => {
          setVSizes(DEFAULT_V);
          persistArr(V_KEY, DEFAULT_V);
        }}
        title="拖动调整高度 · 双击恢复默认"
      />
      <div
        className="bottom-split"
        style={{ gridTemplateColumns: `${hSizes[0]}fr ${SPLITTER_PX}px ${hSizes[1]}fr` }}
      >
        <section className="pane">
          <ChangesPanel />
        </section>
        <div
          className="splitter hsplit"
          onMouseDown={dragH}
          onDoubleClick={() => {
            setHSizes(DEFAULT_H);
            persistArr(H_KEY, DEFAULT_H);
          }}
          title="拖动调整列表宽度 · 双击恢复默认"
        />
        <section className="pane">
          <DetailPanel />
        </section>
      </div>
    </div>
  );
}
