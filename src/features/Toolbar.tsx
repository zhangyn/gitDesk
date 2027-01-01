import { useEffect, useMemo, useRef, useState, type ComponentType } from 'react';
import { countEntries, useStore } from '../store';
import { MenuItem, MenuSep, Popover } from '../ui/Popover';
import { promptBox } from '../ui/dialog';
import type { RefEntry } from '../types';
import { THEME_LABEL, flipTheme } from '../ui/theme';
import { CompareDialog } from './CompareDialog';
import { BranchPickDialog } from './BranchPickDialog';
import { openHistoryWindow } from '../app/windows';
import {
  IconAuto,
  IconBranch,
  IconChevron,
  IconCommit,
  IconFolder,
  IconHistory,
  IconMoon,
  IconPull,
  IconPush,
  IconRefresh,
  IconSun,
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

/** 带搜索的分支列表（菜单里用）：点一条就 onPick */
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

  // 面板刚打开时把焦点放进搜索框，直接打字就能过滤
  useEffect(() => {
    const t = setTimeout(() => inputRef.current?.focus(), 0);
    return () => clearTimeout(t);
  }, []);

  return (
    <>
      <div className="menu-search">
        <input
          ref={inputRef}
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

/** origin/feature-x → feature-x */
function remoteToLocal(name: string): string {
  const i = name.indexOf('/');
  return i >= 0 ? name.slice(i + 1) : name;
}

/**
 * 主窗口工具栏。只放工作区天天要用的：仓库、拉取、推送、提交、查看历史、更多；
 * 右边是当前分支（点开切换/新建/重命名）、远程、刷新、主题。
 * 提交历史、备份、Reflog 这些都在历史窗口里。
 */
export function Toolbar() {
  const repo = useStore((s) => s.repo);
  const status = useStore((s) => s.status);
  const busy = useStore((s) => s.busy);
  const remotes = useStore((s) => s.remotes);
  const refs = useStore((s) => s.refs);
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
  const stashSaveOp = useStore((s) => s.stashSaveOp);
  const cleanUntrackedOp = useStore((s) => s.cleanUntrackedOp);
  const stashApplyOp = useStore((s) => s.stashApplyOp);
  const pickedPaths = useStore((s) => s.pickedPaths);
  const switchBranchOp = useStore((s) => s.switchBranchOp);
  const createBranchOp = useStore((s) => s.createBranchOp);
  const renameBranchOp = useStore((s) => s.renameBranchOp);
  const setUpstreamOp = useStore((s) => s.setUpstreamOp);
  const unsetUpstreamOp = useStore((s) => s.unsetUpstreamOp);
  const createTagOp = useStore((s) => s.createTagOp);

  const setBottomPanel = useStore((s) => s.setBottomPanel);
  const setSettingsOpen = useStore((s) => s.setSettingsOpen);
  const setCloneOpen = useStore((s) => s.setCloneOpen);
  const theme = useStore((s) => s.theme);
  const setTheme = useStore((s) => s.setTheme);

  const [compareOpen, setCompareOpen] = useState(false);
  const [branchPick, setBranchPick] = useState<'merge' | 'rebase' | null>(null);

  const counts = countEntries(status);
  const branch = status?.branch.head ?? null;
  const upstream = status?.branch.upstream ?? null;
  const ahead = status?.branch.ahead ?? 0;
  const behind = status?.branch.behind ?? 0;
  const disabled = busy !== null;
  const noRepo = !repo;
  const hasRemote = remotes.length > 0;
  const untrackedCount = (status?.entries ?? []).filter((e) => e.kind === 'untracked').length;

  // 勾选的文件里哪些还能 stash（工作区有改动的）
  const pickedWorktree = useMemo(
    () =>
      pickedPaths.filter((p) => {
        const e = status?.entries.find((x) => x.path === p);
        return !!e && (e.kind === 'untracked' || e.worktree !== '.');
      }),
    [pickedPaths, status],
  );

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

  /** 只 stash 勾选的文件（git stash push -- <paths>），其余改动留在工作区 */
  const stashPickedFiles = async () => {
    const message = await promptBox({
      title: `Stash ${pickedWorktree.length} 个文件`,
      label: '说明（可选）。只有勾选的文件进 stash，其余改动保留在工作区',
      okText: '保存',
    });
    await stashSaveOp(message ?? '', pickedWorktree);
  };

  const newBranch = async () => {
    const name = await promptBox({
      title: '新建分支',
      label: '分支名（从当前 HEAD 分出，会立即切换过去）',
      placeholder: 'feature/xxx',
      okText: '创建',
    });
    if (name) await createBranchOp(name.trim());
  };

  const renameBranch = async () => {
    if (!branch) return;
    const nn = await promptBox({
      title: `重命名分支 ${branch}`,
      label: '新分支名',
      initial: branch,
      okText: '重命名',
    });
    if (nn && nn.trim() !== branch) await renameBranchOp(branch, nn.trim());
  };

  // 当前分支没有上游时，找同名的远程分支作为跟踪目标
  const trackingTarget = useMemo(() => {
    if (!branch || upstream) return null;
    return refs.find((r) => r.kind === 'remote' && remoteToLocal(r.name) === branch)?.name ?? null;
  }, [refs, branch, upstream]);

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

      <Popover width={250} trigger={<TB label="更多" caret disabled={noRepo} />}>
        <MenuItem onClick={() => setBranchPick('merge')} disabled={disabled}>
          合并…
        </MenuItem>
        <MenuItem onClick={() => setBranchPick('rebase')} disabled={disabled}>
          变基…
        </MenuItem>
        <MenuItem onClick={() => setCompareOpen(true)} disabled={disabled}>
          对比两个版本…
        </MenuItem>
        <MenuSep />
        <MenuItem onClick={() => void newStash()} disabled={disabled || counts.total === 0}>
          保存 Stash…
        </MenuItem>
        <MenuItem
          onClick={() => void stashPickedFiles()}
          disabled={disabled || pickedWorktree.length === 0}
          hint={pickedWorktree.length > 0 ? `${pickedWorktree.length} 个文件` : undefined}
          title="只 stash 文件列表里勾选的文件，其余改动留在工作区"
        >
          Stash 勾选的文件
        </MenuItem>
        <MenuItem
          onClick={() => void stashApplyOp(stashes[0].ref, true)}
          disabled={disabled || stashes.length === 0}
          hint={stashes.length > 0 ? stashes[0].ref : undefined}
        >
          Pop 最近一条 Stash
        </MenuItem>
        <MenuItem
          onClick={() => void cleanUntrackedOp()}
          disabled={disabled || untrackedCount === 0}
          danger
          hint={untrackedCount > 0 ? `${untrackedCount} 个` : undefined}
          title="先列出将删除的未跟踪文件，确认后 git clean -fd"
        >
          清理未跟踪文件…
        </MenuItem>
        <MenuSep />
        <MenuItem onClick={() => void newTag()}>新建标签…</MenuItem>
        <MenuItem onClick={() => setBottomPanel('log')}>命令日志</MenuItem>
        <MenuItem onClick={() => setSettingsOpen(true)} hint="Ctrl+,">
          设置…
        </MenuItem>
      </Popover>

      <span className="spacer" />

      {branch ? (
        <Popover
          width={280}
          align="right"
          trigger={
            <button
              className="branch-pill tb-branch"
              disabled={disabled}
              title={`当前分支 ${branch}${upstream ? `\n上游：${upstream}` : '\n没有上游分支'}\n点击：切换 / 新建 / 重命名`}
            >
              <IconBranch size={12} />
              <span className="branch-pill-name">{branch}</span>
              {ahead > 0 && <span className="ab-ahead">&gt;{ahead}</span>}
              {behind > 0 && <span className="ab-behind">&lt;{behind}</span>}
              <IconChevron size={11} className="tb-caret" />
            </button>
          }
        >
          <MenuItem onClick={() => void newBranch()}>
            <span className="pick-icon">+</span> 新建分支…
          </MenuItem>
          <MenuItem onClick={() => void renameBranch()}>重命名当前分支…</MenuItem>
          {upstream ? (
            <MenuItem onClick={() => void unsetUpstreamOp(branch)}>停止跟踪 {upstream}</MenuItem>
          ) : (
            trackingTarget && (
              <MenuItem onClick={() => void setUpstreamOp(branch, trackingTarget)}>
                跟踪上游 {trackingTarget}
              </MenuItem>
            )
          )}
          <MenuSep />
          <div className="menu-title">切换到</div>
          <BranchPicker exclude={branch} onPick={(n) => void switchBranchOp(n)} />
        </Popover>
      ) : (
        repo && <span className="branch-pill detached">detached</span>
      )}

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
      {branchPick && <BranchPickDialog kind={branchPick} onClose={() => setBranchPick(null)} />}
    </header>
  );
}
