import { useEffect } from 'react';
import { useStore } from '../store';
import { SidePanel } from '../features/SidePanel';
import { CenterStack } from '../features/CenterStack';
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
import { THEME_LABEL, flipTheme } from '../ui/theme';
import { IconAuto, IconMoon, IconRefresh, IconSun } from '../ui/icons';
import {
  EV_HISTORY_READY,
  EV_HISTORY_SELECT,
  broadcast,
  onBroadcast,
  type HistorySelectEvent,
} from './windows';

/**
 * 历史窗口：只放提交图、选中提交的文件和差异。
 *
 * 仓库不在这里挑——主窗口开哪个就看哪个（见 store 的 boot）。
 * 第一版先复用现有的左栏和中间区；工具栏只留和看历史有关的几个按钮，
 * 推送、暂存这类工作区操作都在主窗口。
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
  const setBottomPanel = useStore((s) => s.setBottomPanel);
  const refresh = useStore((s) => s.refresh);
  const openCommit = useStore((s) => s.openCommit);
  const openStash = useStore((s) => s.openStash);
  const theme = useStore((s) => s.theme);
  const setTheme = useStore((s) => s.setTheme);
  const settingsOpen = useStore((s) => s.settingsOpen);
  const setSettingsOpen = useStore((s) => s.setSettingsOpen);

  useEffect(() => {
    void boot();
  }, [boot]);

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
        void refresh();
      } else if (mod && e.shiftKey && e.key.toLowerCase() === 'l') {
        e.preventDefault();
        setTheme(flipTheme(theme));
      } else if (mod && e.key === ',') {
        e.preventDefault();
        setSettingsOpen(true);
      } else if (e.key === 'Escape') {
        if (settingsOpen) setSettingsOpen(false);
        else if (bottomPanel !== 'none') setBottomPanel('none');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [refresh, theme, setTheme, setSettingsOpen, settingsOpen, bottomPanel, setBottomPanel]);

  return (
    <ErrorBoundary>
      <div className="app">
        <header className="toolbar">
          <span className="repo-name-sm" title={repo?.path ?? ''}>
            {repo ? `历史 — ${repo.name}` : '历史'}
          </span>
          <span className="tb-sep" />
          <button
            className="tb-btn"
            disabled={busy !== null || !repo}
            onClick={() => void refresh()}
            title="F5"
          >
            <IconRefresh size={14} />
            <span>刷新</span>
          </button>
          <button
            className="tb-btn"
            disabled={!repo}
            onClick={() => setBottomPanel(bottomPanel === 'log' ? 'none' : 'log')}
            title="每条 git 命令和它的输出"
          >
            <span>日志</span>
          </button>
          <span className="spacer" />
          <button
            className="tb-btn"
            disabled={!repo}
            onClick={() => setSettingsOpen(true)}
            title="设置（Ctrl+,）"
          >
            <span>设置</span>
          </button>
          <button
            className="tb-btn"
            onClick={() => setTheme(flipTheme(theme))}
            title={`主题：${THEME_LABEL[theme]}（点击切换，Ctrl+Shift+L）`}
          >
            {theme === 'light' ? (
              <IconSun size={14} />
            ) : theme === 'dark' ? (
              <IconMoon size={14} />
            ) : (
              <IconAuto size={14} />
            )}
          </button>
        </header>

        {repo ? (
          <>
            <Banners sync={false} />
            <main className="workspace" style={{ gridTemplateColumns: `260px 5px minmax(0, 1fr)` }}>
              <SidePanel />
              <div className="vsplitter" />
              <CenterStack />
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
