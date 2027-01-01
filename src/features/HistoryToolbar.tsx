import { useState, type ComponentType } from 'react';
import { useStore } from '../store';
import type { LogScope } from '../git/ops/log';
import { THEME_LABEL, flipTheme } from '../ui/theme';
import { CompareDialog } from './CompareDialog';
import { LogSearch } from './LogSearch';
import {
  IconAuto,
  IconBranch,
  IconCompare,
  IconLog,
  IconMoon,
  IconRefresh,
  IconSettings,
  IconSun,
} from '../ui/icons';

function TB({
  icon: Icon,
  label,
  onClick,
  disabled,
  active,
  title,
}: {
  icon?: ComponentType<{ size?: number; className?: string }>;
  label: string;
  onClick?: () => void;
  disabled?: boolean;
  active?: boolean;
  title?: string;
}) {
  return (
    <button
      className={`tb-btn${active ? ' is-on' : ''}`}
      disabled={disabled}
      onClick={onClick}
      title={title}
    >
      {Icon && <Icon size={14} />}
      <span>{label}</span>
    </button>
  );
}

/**
 * 历史窗口的工具栏：仓库名、当前分支、搜索、范围、对比、刷新、主题。
 * 都是「看历史」要用的；推送、暂存、切分支这些工作区操作在主窗口。
 */
export function HistoryToolbar() {
  const repo = useStore((s) => s.repo);
  const status = useStore((s) => s.status);
  const busy = useStore((s) => s.busy);
  const logScope = useStore((s) => s.logScope);
  const setLogScope = useStore((s) => s.setLogScope);
  const refresh = useStore((s) => s.refresh);
  const bottomPanel = useStore((s) => s.bottomPanel);
  const setBottomPanel = useStore((s) => s.setBottomPanel);
  const setSettingsOpen = useStore((s) => s.setSettingsOpen);
  const theme = useStore((s) => s.theme);
  const setTheme = useStore((s) => s.setTheme);
  const [compareOpen, setCompareOpen] = useState(false);

  const branch = status?.branch.head ?? null;
  const noRepo = !repo;
  const disabled = busy !== null;

  return (
    <header className="toolbar">
      <span className="repo-name-sm" title={repo?.path ?? ''}>
        {repo ? `历史 — ${repo.name}` : '历史'}
      </span>

      {branch && (
        <span
          className="branch-pill"
          title={`当前分支 ${branch}（要切分支去主窗口）${status?.branch.upstream ? `\n上游：${status.branch.upstream}` : ''}`}
        >
          <IconBranch size={12} />
          <span className="branch-pill-name">{branch}</span>
          {(status?.branch.ahead ?? 0) > 0 && (
            <span className="ab-ahead">&gt;{status!.branch.ahead}</span>
          )}
          {(status?.branch.behind ?? 0) > 0 && (
            <span className="ab-behind">&lt;{status!.branch.behind}</span>
          )}
        </span>
      )}

      <span className="tb-sep" />

      {repo && <LogSearch />}

      <select
        className="mini-select"
        value={logScope}
        onChange={(e) => setLogScope(e.target.value as LogScope)}
        disabled={noRepo}
        title="提交历史的范围"
      >
        <option value="local">本地分支 + HEAD</option>
        <option value="all">全部（含远程分支）</option>
      </select>

      <TB
        icon={IconCompare}
        label="对比"
        onClick={() => setCompareOpen(true)}
        disabled={disabled || noRepo}
        title="对比两个版本（任意两个提交/分支之间）"
      />

      <TB
        icon={IconRefresh}
        label="刷新"
        disabled={disabled || noRepo}
        onClick={() => void refresh()}
        title="F5"
      />

      <span className="spacer" />

      <TB
        icon={IconLog}
        label="日志"
        active={bottomPanel === 'log'}
        disabled={noRepo}
        onClick={() => setBottomPanel('log')}
        title="每条 git 命令和它的输出"
      />
      <TB
        icon={IconSettings}
        label="设置"
        onClick={() => setSettingsOpen(true)}
        title="设置（Ctrl+,）"
      />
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

      <CompareDialog open={compareOpen} onClose={() => setCompareOpen(false)} />
    </header>
  );
}
