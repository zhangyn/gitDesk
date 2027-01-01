import { useEffect, useRef } from 'react';
import { useStore } from '../store';
import { SidePanel } from '../features/SidePanel';
import { HistoryCenter } from '../features/HistoryCenter';
import { HistoryToolbar } from '../features/HistoryToolbar';
import { CommitDialog } from '../features/CommitDialog';
import { CommandLog } from '../features/CommandLog';
import { DiffModal } from '../features/DiffModal';
import { CredentialDialog } from '../features/CredentialDialog';
import { Banners } from '../features/Banners';
import { StatusBar } from '../features/StatusBar';
import { ToastHost } from '../features/ToastHost';
import { SettingsDialog } from '../features/SettingsDialog';
import { ModalHost } from '../ui/Modal';
import { ErrorBoundary } from '../ui/ErrorBoundary';
import { useDelayedBusy } from '../ui/useDelayedBusy';
import { flipTheme } from '../ui/theme';
import { SPLIT_W, useLeftWidth } from '../ui/useLeftWidth';
import {
  EV_HISTORY_READY,
  EV_HISTORY_SELECT,
  broadcast,
  onBroadcast,
  type HistorySelectEvent,
} from './windows';

const LEFT_KEY = 'gitdesk.history.leftWidth';

/**
 * 历史窗口：上面提交图，下面「选中提交的文件 | 差异」。
 *
 * 仓库不在这里挑——主窗口开哪个就看哪个（见 store 的 boot）。
 * 左栏带勾选框（控制哪些分支参与提交图），还有备份和 Reflog。
 */
export function HistoryApp() {
  const boot = useStore((s) => s.boot);
  const repo = useStore((s) => s.repo);
  const repoPath = useStore((s) => s.repo?.path ?? null);
  const error = useStore((s) => s.error);
  const clearError = useStore((s) => s.clearError);
  const busy = useStore((s) => s.busy);
  const busyShown = useDelayedBusy(busy, 150);
  const bottomPanel = useStore((s) => s.bottomPanel);
  const openCommit = useStore((s) => s.openCommit);
  const openStash = useStore((s) => s.openStash);
  const selectedSha = useStore((s) => s.selectedSha);
  const { leftW, hostRef, startDrag, reset } = useLeftWidth(LEFT_KEY, 260);

  useEffect(() => {
    void boot();
  }, [boot]);

  // 选中的提交变了（刚打开、刷新后、搜索换了一批结果），而下面还停在「工作区」页签：
  // 自动切到这个提交的文件——历史窗口里「选中哪个提交，下面就显示它的文件」。
  // 只在选中变化的那一刻做，用户手动点回「工作区」页签时不打扰。
  const prevSelected = useRef<string | null>(null);
  useEffect(() => {
    if (selectedSha === prevSelected.current) return;
    prevSelected.current = selectedSha;
    if (selectedSha && useStore.getState().fileTab === 'worktree') void openCommit(selectedSha);
  }, [selectedSha, openCommit]);

  // 主窗口说「看这个提交 / stash」（Blame 点过来、左栏点标签或 Stash）
  useEffect(
    () =>
      onBroadcast<HistorySelectEvent>(EV_HISTORY_SELECT, ({ sha, stash }) => {
        if (sha) void openCommit(sha);
        else if (stash) void openStash(stash);
      }),
    [openCommit, openStash],
  );

  // 仓库就绪（首屏刷新也完成了）：告诉主窗口一声，它有排队着的「看这个提交」就趁现在发
  useEffect(() => {
    if (repoPath) void broadcast(EV_HISTORY_READY);
  }, [repoPath]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (e.key === 'F5' || (mod && e.key.toLowerCase() === 'r')) {
        e.preventDefault();
        void useStore.getState().refresh();
      } else if (mod && e.key.toLowerCase() === 'f') {
        // 搜索提交：把光标放进工具栏的搜索框
        e.preventDefault();
        document.querySelector<HTMLInputElement>('.log-search input')?.focus();
      } else if (mod && e.shiftKey && e.key.toLowerCase() === 'l') {
        e.preventDefault();
        useStore.getState().setTheme(flipTheme(useStore.getState().theme));
      } else if (mod && e.key === ',') {
        e.preventDefault();
        useStore.getState().setSettingsOpen(true);
      } else if (e.key === 'Escape') {
        const s = useStore.getState();
        if (s.settingsOpen) s.setSettingsOpen(false);
        else if (s.bottomPanel !== 'none') s.setBottomPanel('none');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <ErrorBoundary>
      <div className="app">
        <HistoryToolbar />

        {repo ? (
          <>
            <Banners sync={false} />

            <main
              className="workspace"
              ref={hostRef}
              style={{ gridTemplateColumns: `${leftW}px ${SPLIT_W}px minmax(0, 1fr)` }}
            >
              <SidePanel />
              <div
                className="vsplitter"
                onMouseDown={startDrag}
                onDoubleClick={reset}
                title="拖动调整左栏宽度 · 双击恢复默认"
              />
              <HistoryCenter />
            </main>

            {bottomPanel === 'commit' && <CommitDialog />}
            {bottomPanel === 'log' && <CommandLog />}
          </>
        ) : (
          <div className="diff-empty">主窗口没有打开仓库。</div>
        )}

        <StatusBar />

        <DiffModal />
        <CredentialDialog />
        <ModalHost />
        <SettingsDialog />
        <ToastHost />

        {error && (
          <div className="error-bar">
            <span className="error-text">{error}</span>
            <button className="btn small" onClick={clearError}>
              关闭
            </button>
          </div>
        )}

        {busyShown && <div className="busy-pill">{busyShown}</div>}
      </div>
    </ErrorBoundary>
  );
}
