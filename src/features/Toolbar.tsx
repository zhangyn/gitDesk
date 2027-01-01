import { useMemo, useRef, useState, type ComponentType } from 'react';
import { countEntries, useStore } from '../store';
import { MenuItem, MenuSep, Popover } from '../ui/Popover';
import { promptBox } from '../ui/dialog';
import type { RefEntry } from '../types';
import { THEME_LABEL, flipTheme } from '../ui/theme';
import { CompareDialog } from './CompareDialog';
import { openHistoryWindow } from '../app/windows';
import {
  IconAuto,
  IconBranch,
  IconMoon,
  IconSun,
  IconChevron,
  IconCommit,
  IconCompare,
  IconFolder,
  IconHistory,
  IconLog,
  IconMerge,
  IconPull,
  IconPush,
  IconRebase,
  IconRefresh,
  IconStage,
  IconStash,
  IconUnstage,
} from '../ui/icons';

function TB({
  icon: Icon,
  label,
  onClick,
  disabled,
  active,
  caret,
  title,
}: {
  icon?: ComponentType<{ size?: number; className?: string }>;
  label: string;
  onClick?: () => void;
  disabled?: boolean;
  active?: boolean;
  caret?: boolean;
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
      {caret && <IconChevron size={11} className="tb-caret" />}
    </button>
  );
}

function BranchPicker({
  exclude,
  onPick,
}: {
  exclude?: string | null;
  onPick: (name: string) => void;
}) {
  const refs = useStore((s) => s.refs);
  const branches = useMemo(
    () => refs.filter((r) => r.kind === 'branch' && r.name !== exclude),
    [refs, exclude],
  );
  const [q, setQ] = useState('');
  const filtered = branches.filter((b) => b.name.toLowerCase().includes(q.toLowerCase()));
  const inputRef = useRef<HTMLInputElement | null>(null);

  return (
    <>
      <div className="menu-search">
        <input
          ref={inputRef}
          autoFocus
          value={q}
          placeholder="搜索分支…"
          onChange={(e) => setQ(e.target.value)}
          spellCheck={false}
        />
      </div>
      <div className="menu-scroll">
        {filtered.length === 0 && <div className="menu-empty">没有匹配的分支</div>}
        {filtered.map((b: RefEntry) => (
          <MenuItem key={b.name} onClick={() => onPick(b.name)}>
            <IconBranch size={12} /> {b.name}
          </MenuItem>
        ))}
      </div>
    </>
  );
}

export function Toolbar() {
  const repo = useStore((s) => s.repo);
  const status = useStore((s) => s.status);
  const busy = useStore((s) => s.busy);
  const remotes = useStore((s) => s.remotes);
  const remote = useStore((s) => s.remote);
  const stashes = useStore((s) => s.stashes);
  const bottomPanel = useStore((s) => s.bottomPanel);

  const recent = useStore((s) => s.recent);
  const openPath = useStore((s) => s.openPath);
  const pickRepo = useStore((s) => s.pickRepo);
  const setRemote = useStore((s) => s.setRemote);
  const refresh = useStore((s) => s.refresh);
  const fetchOp = useStore((s) => s.fetchOp);
  const pullOp = useStore((s) => s.pullOp);
  const pushOp = useStore((s) => s.pushOp);
  const mergeBranchOp = useStore((s) => s.mergeBranchOp);
  const rebaseOntoOp = useStore((s) => s.rebaseOntoOp);
  const stashSaveOp = useStore((s) => s.stashSaveOp);
  const cleanUntrackedOp = useStore((s) => s.cleanUntrackedOp);
  const stashApplyOp = useStore((s) => s.stashApplyOp);
  const stagePicked = useStore((s) => s.stagePicked);
  const unstagePicked = useStore((s) => s.unstagePicked);
  const pickedPaths = useStore((s) => s.pickedPaths);

  // 勾选的文件里，哪些还能暂存（工作区有改动）、哪些还能取消暂存（暂存区有改动）
  const pickedWorktree = useMemo(
    () =>
      pickedPaths.filter((p) => {
        const e = status?.entries.find((x) => x.path === p);
        return !!e && (e.kind === 'untracked' || e.worktree !== '.');
      }),
    [pickedPaths, status],
  );
  const pickedStaged = useMemo(
    () =>
      pickedPaths.filter((p) => {
        const e = status?.entries.find((x) => x.path === p);
        return !!e && e.kind !== 'untracked' && e.index !== '.';
      }),
    [pickedPaths, status],
  );
  const setBottomPanel = useStore((s) => s.setBottomPanel);
  const createTagOp = useStore((s) => s.createTagOp);
  const logScope = useStore((s) => s.logScope);
  const setLogScope = useStore((s) => s.setLogScope);
  const centerLayout = useStore((s) => s.centerLayout);
  const setCenterLayout = useStore((s) => s.setCenterLayout);
  const setSettingsOpen = useStore((s) => s.setSettingsOpen);
  const setCloneOpen = useStore((s) => s.setCloneOpen);
  const theme = useStore((s) => s.theme);
  const setTheme = useStore((s) => s.setTheme);
  const [compareOpen, setCompareOpen] = useState(false);
  /** 合并弹层里的 squash 开关：勾上后选分支执行 git merge --squash */
  const [squash, setSquash] = useState(false);

  const counts = countEntries(status);
  const branch = status?.branch.head ?? null;
  const ahead = status?.branch.ahead ?? 0;
  const behind = status?.branch.behind ?? 0;
  const disabled = busy !== null;
  const noRepo = !repo;
  const hasRemote = remotes.length > 0;
  const untrackedCount = (status?.entries ?? []).filter((e) => e.kind === 'untracked').length;

  const newTag = async () => {
    const name = await promptBox({
      title: '新建标签',
      label: '标签名（打在当前 HEAD 上）',
      placeholder: 'v1.0.0',
      okText: '下一步',
    });
    if (!name) return;
    const message = await promptBox({
      title: `标签 ${name} 的说明`,
      label: '留空 = 轻量标签；填写 = 附注标签',
      okText: '创建',
    });
    await createTagOp(name.trim(), message ?? '');
  };

  const newStash = async () => {
    const message = await promptBox({
      title: '保存 stash',
      label: '说明（可选，包含未跟踪文件）',
      okText: '保存',
    });
    await stashSaveOp(message ?? '');
  };

  /** 只 stash 左侧勾选的文件（git stash push -- <paths>），其余改动留在工作区 */
  const stashPicked = async () => {
    const message = await promptBox({
      title: `Stash ${pickedWorktree.length} 个文件`,
      label: '说明（可选）。只有勾选的文件进 stash，其余改动保留在工作区',
      okText: '保存',
    });
    await stashSaveOp(message ?? '', pickedWorktree);
  };

  return (
    <header className="toolbar">
      <Popover
        width={300}
        trigger={
          <button className="repo-switch" title={repo?.path ?? '选择仓库'}>
            <IconFolder size={14} />
            <span className="repo-name-sm">{repo?.name ?? '选择仓库'}</span>
            <IconChevron size={11} className="tb-caret" />
          </button>
        }
      >
        <MenuItem onClick={() => void pickRepo()}>+ 打开仓库…</MenuItem>
        <MenuItem onClick={() => setCloneOpen(true)}>克隆远程仓库…</MenuItem>
        <MenuSep />
        <div className="menu-title">最近仓库</div>
        <div className="menu-scroll">
          {recent.length === 0 && <div className="menu-empty">还没有打开过仓库</div>}
          {recent.map((r) => (
            <div key={r.path} className="menu-item row">
              <button className="menu-label col" onClick={() => void openPath(r.path)}>
                <span className="menu-repo-name">{r.name}</span>
                <span className="menu-repo-path">{r.path}</span>
              </button>
            </div>
          ))}
        </div>
      </Popover>

      <span className="tb-sep" />

      <Popover
        width={190}
        trigger={
          <TB icon={IconPull} label="拉取" caret disabled={disabled || noRepo || !hasRemote} />
        }
      >
        <MenuItem onClick={() => void pullOp('ff-only')}>仅快进（--ff-only）</MenuItem>
        <MenuItem onClick={() => void pullOp('rebase')}>变基（--rebase）</MenuItem>
        <MenuItem onClick={() => void pullOp('merge')}>合并</MenuItem>
        <MenuSep />
        <MenuItem onClick={() => void fetchOp()}>只获取，不合并</MenuItem>
      </Popover>

      <Popover
        width={190}
        trigger={
          <TB icon={IconPush} label="推送" caret disabled={disabled || noRepo || !hasRemote} />
        }
      >
        <MenuItem onClick={() => void pushOp(false)}>推送当前分支</MenuItem>
        <MenuItem onClick={() => void pushOp(true)} danger>
          强制推送（with-lease）
        </MenuItem>
      </Popover>

      <span className="tb-sep" />

      <TB
        icon={IconCommit}
        label="提交"
        active={bottomPanel === 'commit'}
        disabled={disabled || noRepo}
        onClick={() => setBottomPanel('commit')}
        title="Ctrl+K"
      />

      <TB
        icon={IconHistory}
        label="查看历史"
        disabled={noRepo}
        onClick={() =>
          void openHistoryWindow(`历史 — ${repo?.name ?? ''}`).then((err) => {
            if (err) useStore.setState({ error: err });
          })
        }
        title="另开一个窗口看提交图（Ctrl+H）"
      />

      <span className="tb-sep" />

      <TB
        icon={IconStage}
        label="暂存"
        disabled={disabled || pickedWorktree.length === 0}
        onClick={() => void stagePicked()}
        title={
          pickedWorktree.length > 0
            ? `暂存选中的 ${pickedWorktree.length} 个文件（Ctrl/Shift 多选）`
            : '先在左侧勾选文件（Ctrl 点选多个 / Shift 连选），再点这里暂存；要暂存全部用列表右上角的「全部暂存」'
        }
      />
      <TB
        icon={IconUnstage}
        label="取消暂存"
        disabled={disabled || pickedStaged.length === 0}
        onClick={() => void unstagePicked()}
        title={
          pickedStaged.length > 0
            ? `取消暂存选中的 ${pickedStaged.length} 个文件`
            : '先在左侧勾选要取消暂存的文件；要全部取消用列表右上角的「全部取消」'
        }
      />

      <span className="tb-sep" />

      <Popover
        width={250}
        trigger={<TB icon={IconMerge} label="合并" caret disabled={disabled || noRepo} />}
      >
        <div className="menu-title">合并到 {branch ?? '当前分支'}</div>
        <label className="menu-check" title="git merge --squash：改动进暂存区，不产生合并提交">
          <input type="checkbox" checked={squash} onChange={(e) => setSquash(e.target.checked)} />
          Squash 合并（不建合并提交）
        </label>
        <BranchPicker exclude={branch} onPick={(n) => void mergeBranchOp(n, squash)} />
      </Popover>

      <Popover
        width={250}
        trigger={<TB icon={IconRebase} label="变基" caret disabled={disabled || noRepo} />}
      >
        <div className="menu-title">把 {branch ?? '当前分支'} 变基到</div>
        <BranchPicker exclude={branch} onPick={(n) => void rebaseOntoOp(n)} />
      </Popover>

      <TB
        icon={IconCompare}
        label="对比"
        onClick={() => setCompareOpen(true)}
        disabled={disabled || noRepo}
        title="对比两个版本（任意两个提交/分支之间）"
      />

      <span className="tb-sep" />

      <Popover
        width={230}
        trigger={<TB icon={IconStash} label="Stash" caret disabled={disabled || noRepo} />}
      >
        <MenuItem onClick={() => void newStash()} disabled={counts.total === 0}>
          保存 Stash
        </MenuItem>
        <MenuItem
          onClick={() => void stashPicked()}
          disabled={pickedWorktree.length === 0}
          hint={pickedWorktree.length > 0 ? `${pickedWorktree.length} 个文件` : undefined}
          title="只 stash 左侧勾选的文件，其余改动留在工作区"
        >
          Stash 勾选的文件
        </MenuItem>
        <MenuItem
          onClick={() => void cleanUntrackedOp()}
          disabled={untrackedCount === 0}
          hint={untrackedCount > 0 ? `${untrackedCount} 个` : undefined}
          title="先列出将删除的未跟踪文件，确认后 git clean -fd"
        >
          清理未跟踪文件…
        </MenuItem>
        <MenuSep />
        <MenuItem
          onClick={() => void stashApplyOp(stashes[0].ref, true)}
          disabled={stashes.length === 0}
          hint={stashes.length > 0 ? stashes[0].ref : undefined}
        >
          Pop 最近一条
        </MenuItem>
      </Popover>

      <Popover width={260} trigger={<TB label="更多" caret disabled={noRepo} />}>
        <MenuItem onClick={() => void newTag()}>新建标签…</MenuItem>
        <MenuSep />
        <div className="menu-title">提交历史范围</div>
        <MenuItem
          onClick={() => setLogScope('local')}
          hint={logScope === 'local' ? '当前' : undefined}
        >
          本地分支 + HEAD
        </MenuItem>
        <MenuItem onClick={() => setLogScope('all')} hint={logScope === 'all' ? '当前' : undefined}>
          全部（含远程分支）
        </MenuItem>
        <MenuSep />
        <div className="menu-title">中区面板布局</div>
        <MenuItem
          onClick={() => setCenterLayout('graph-top')}
          hint={centerLayout === 'graph-top' ? '当前' : undefined}
        >
          提交图在上（图 + 文件｜差异）
        </MenuItem>
        <MenuItem
          onClick={() => setCenterLayout('graph-bottom')}
          hint={centerLayout === 'graph-bottom' ? '当前' : undefined}
        >
          提交图在下（文件｜差异 + 图）
        </MenuItem>
        <MenuItem
          onClick={() => setCenterLayout('stacked')}
          hint={centerLayout === 'stacked' ? '当前' : undefined}
        >
          经典三行（文件 / 差异 / 图）
        </MenuItem>
        <MenuSep />
        <MenuItem onClick={() => setSettingsOpen(true)} hint="Ctrl+,">
          设置…
        </MenuItem>
      </Popover>

      <span className="spacer" />

      {branch && (
        <span className="branch-pill" title={`当前分支 ${branch}`}>
          <IconBranch size={12} />
          <span className="branch-pill-name">{branch}</span>
          {ahead > 0 && <span className="ab-ahead">&gt;{ahead}</span>}
          {behind > 0 && <span className="ab-behind">&lt;{behind}</span>}
        </span>
      )}
      {!branch && repo && <span className="branch-pill detached">detached</span>}

      {remotes.length > 1 ? (
        <select
          className="mini-select"
          value={remote}
          onChange={(e) => setRemote(e.target.value)}
          disabled={disabled}
          title="选择远程"
        >
          {remotes.map((r) => (
            <option key={r.name} value={r.name}>
              {r.name}
            </option>
          ))}
        </select>
      ) : (
        <span className="remote-name">{hasRemote ? remote : '无 remote'}</span>
      )}

      <TB
        icon={IconLog}
        label="日志"
        active={bottomPanel === 'log'}
        disabled={noRepo}
        onClick={() => setBottomPanel('log')}
      />
      <TB
        icon={IconRefresh}
        label="刷新"
        disabled={disabled || noRepo}
        onClick={() => void refresh()}
        title="F5"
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
