import { useEffect, useRef, useState } from 'react';
import { useStore } from './store';
import { Toolbar } from './features/Toolbar';
import { SidePanel } from './features/SidePanel';
import { ProjectList } from './features/ProjectList';
import { WorkbenchCenter } from './features/WorkbenchCenter';
import { Banners } from './features/Banners';
import { CommitDialog } from './features/CommitDialog';
import { CommandLog } from './features/CommandLog';
import { DiffModal } from './features/DiffModal';
import { CredentialDialog } from './features/CredentialDialog';
import { ModalHost } from './ui/Modal';
import { StatusBar } from './features/StatusBar';
import { ToastHost } from './features/ToastHost';
import { QuickSwitch } from './features/QuickSwitch';
import { SettingsDialog } from './features/SettingsDialog';
import { CloneDialog } from './features/CloneDialog';
import { ErrorBoundary } from './ui/ErrorBoundary';
import { useDelayedBusy } from './ui/useDelayedBusy';
import { flipTheme } from './ui/theme';
import { openHistoryWindow } from './app/windows';

const LEFT_KEY = 'gitdesk.leftWidth';
const LEFT_MIN = 190;
const LEFT_MAX = 620;
/** 默认左栏宽度：分支名普遍较长，窄了会被截断 */
const LEFT_DEFAULT = 300;
const SPLIT_W = 5;

function loadLeftWidth(): number {
  const n = Number(localStorage.getItem(LEFT_KEY));
  return Number.isFinite(n) && n >= LEFT_MIN && n <= LEFT_MAX ? n : LEFT_DEFAULT;
}

export default function App() {
  const boot = useStore((s) => s.boot);
  const repo = useStore((s) => s.repo);
  const error = useStore((s) => s.error);
  const clearError = useStore((s) => s.clearError);
  const busy = useStore((s) => s.busy);
  // 防闪：短于 150ms 的 busy（比如操作尾部的「刷新…」）不显示胶囊
  const busyShown = useDelayedBusy(busy, 150);
  const bottomPanel = useStore((s) => s.bottomPanel);
  const setBottomPanel = useStore((s) => s.setBottomPanel);
  const refresh = useStore((s) => s.refresh);
  const pickRepo = useStore((s) => s.pickRepo);
  const selectAllFiles = useStore((s) => s.selectAllFiles);
  const setSettingsOpen = useStore((s) => s.setSettingsOpen);
  const theme = useStore((s) => s.theme);
  const setTheme = useStore((s) => s.setTheme);
  const quickSwitchOpen = useStore((s) => s.quickSwitch);
  const setQuickSwitch = useStore((s) => s.setQuickSwitch);
  const settingsOpen = useStore((s) => s.settingsOpen);
  const cloneOpen = useStore((s) => s.cloneOpen);
  const setCloneOpen = useStore((s) => s.setCloneOpen);

  const [leftW, setLeftW] = useState(loadLeftWidth);
  const hostRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    void boot();
  }, [boot]);

  // 左栏宽度持久化
  useEffect(() => {
    try {
      localStorage.setItem(LEFT_KEY, String(Math.round(leftW)));
    } catch {
      /* 忽略 */
    }
  }, [leftW]);

  /**
   * 最后一次鼠标按下的坐标。
   * 不能存元素引用：差异视图重渲染会换掉 DOM 节点，引用立刻失效（踩过一次）。
   */
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const onDown = (ev: MouseEvent) => {
      lastPointerRef.current = { x: ev.clientX, y: ev.clientY };
    };
    document.addEventListener('mousedown', onDown, true);
    return () => document.removeEventListener('mousedown', onDown, true);
  }, []);

  /** 找「光标所在的差异面板」：先看最后点击位置，再看焦点，最后看选区锚点 */
  const findSelectRegion = (): HTMLElement | null => {
    const bySelector = (el: Element | null): HTMLElement | null =>
      (el?.closest?.('[data-select-region]') as HTMLElement | null) ?? null;

    const pt = lastPointerRef.current;
    if (pt) {
      const hit = bySelector(document.elementFromPoint(pt.x, pt.y));
      if (hit) return hit;
    }
    const active = bySelector(document.activeElement);
    if (active) return active;
    const sel = window.getSelection();
    const anchor = sel?.anchorNode ?? null;
    if (anchor) {
      const el = anchor.nodeType === 1 ? (anchor as Element) : anchor.parentElement;
      const hit = bySelector(el);
      if (hit) return hit;
    }
    return null;
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (e.key === 'F5' || (mod && e.key.toLowerCase() === 'r')) {
        e.preventDefault();
        void refresh();
      } else if (mod && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        void pickRepo();
      } else if (mod && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setBottomPanel('commit');
      } else if (mod && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        setQuickSwitch(!quickSwitchOpen);
      } else if (mod && e.shiftKey && e.key.toLowerCase() === 'l') {
        e.preventDefault();
        setTheme(flipTheme(theme));
      } else if (mod && e.key === ',') {
        e.preventDefault();
        setSettingsOpen(true);
      } else if (mod && e.key.toLowerCase() === 'h') {
        // 查看历史：另开一个窗口看提交图（主窗口只留改动文件）
        e.preventDefault();
        void openHistoryWindow(`历史 — ${useStore.getState().repo?.name ?? ''}`).then((err) => {
          if (err) useStore.setState({ error: err });
        });
      } else if (mod && e.key.toLowerCase() === 'a') {
        // 以前这里会把整个页面选蓝（WebView 默认行为）。
        // 输入框/可编辑区域交还给浏览器（选中输入内容），其它地方只全选文件列表。
        const t = e.target as HTMLElement | null;
        const typing =
          !!t &&
          (t.tagName === 'INPUT' ||
            t.tagName === 'TEXTAREA' ||
            t.tagName === 'SELECT' ||
            t.isContentEditable);
        if (typing) return;
        e.preventDefault();
        // 光标在差异面板里 → 全选这段差异文本（方便 Ctrl+C 拷出去）
        const region = findSelectRegion();
        if (region) {
          const range = document.createRange();
          range.selectNodeContents(region);
          const sel = window.getSelection();
          sel?.removeAllRanges();
          sel?.addRange(range);
          return;
        }
        selectAllFiles();
      } else if (e.key === 'Escape') {
        if (quickSwitchOpen) setQuickSwitch(false);
        else if (settingsOpen) setSettingsOpen(false);
        else if (cloneOpen) setCloneOpen(false);
        else if (bottomPanel !== 'none') setBottomPanel(bottomPanel);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    refresh,
    pickRepo,
    setBottomPanel,
    bottomPanel,
    theme,
    setTheme,
    quickSwitchOpen,
    setQuickSwitch,
    selectAllFiles,
    setSettingsOpen,
    settingsOpen,
    cloneOpen,
    setCloneOpen,
  ]);

  const startDragLeft = (e: React.MouseEvent) => {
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
    };

    document.body.classList.add('is-resizing-x');
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', stop);
    window.addEventListener('blur', stop);
  };

  return (
    <ErrorBoundary>
      <div className="app">
        <Toolbar />

        {repo ? (
          <>
            <Banners />

            <main
              className="workspace"
              ref={hostRef}
              style={{ gridTemplateColumns: `${leftW}px ${SPLIT_W}px minmax(0, 1fr)` }}
            >
              <SidePanel />
              <div
                className="vsplitter"
                onMouseDown={startDragLeft}
                onDoubleClick={() => setLeftW(LEFT_DEFAULT)}
                title="拖动调整左栏宽度 · 双击恢复默认"
              />
              <WorkbenchCenter />
            </main>

            {bottomPanel === 'commit' && <CommitDialog />}
            {bottomPanel === 'log' && <CommandLog />}
          </>
        ) : (
          <ProjectList />
        )}

        <StatusBar />

        <DiffModal />
        <CredentialDialog />
        <ModalHost />
        <SettingsDialog />
        <QuickSwitch />
        <CloneDialog />

        {error && (
          <div className="error-bar">
            <span className="error-text">{error}</span>
            <button className="btn small" onClick={clearError}>
              关闭
            </button>
          </div>
        )}

        {busyShown && <div className="busy-pill">{busyShown}</div>}
        <ToastHost />
      </div>
    </ErrorBoundary>
  );
}
