import { useCallback, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { hasStaged, hasWorktree, useStore } from '../store';
import { sortEntries } from '../git/fileSort';
import { absPath } from '../git/ops/repo';
import type { CommitFile, StatusEntry } from '../types';
import { ContextMenu, type CtxItem } from '../ui/ContextMenu';
import { copyText } from '../ui/clipboard';

type Tone = 'add' | 'mod' | 'del' | 'rename' | 'conflict' | 'untracked' | 'none';

export function toneOf(letter: string, entry: StatusEntry): Tone {
  if (entry.kind === 'untracked') return 'untracked';
  if (entry.kind === 'unmerged' || letter === 'U') return 'conflict';
  if (letter === 'A') return 'add';
  if (letter === 'D') return 'del';
  if (letter === 'R' || letter === 'C') return 'rename';
  if (letter === 'M' || letter === 'T') return 'mod';
  return 'none';
}

export function Chip({ letter, tone }: { letter: string; tone: Tone }) {
  // 空格子也画一个淡点：两列宽度恒定，暂存/取消暂存时文件名不会左右跳
  if (letter === '.' || letter === ' ') return <span className="chip chip-empty">·</span>;
  return <span className={`chip chip-${tone}`}>{letter}</span>;
}

/** 一行中文说明，用于行 tooltip（"怎么区分暂存 / 未暂存"最直接的答案） */
function describeEntry(entry: StatusEntry): string {
  if (entry.kind === 'unmerged') return '冲突：需要先解决';
  if (entry.kind === 'untracked') return '未跟踪：还没有被 git 记录';
  const staged = hasStaged(entry);
  const worktree = hasWorktree(entry);
  if (staged && worktree) return '已暂存，且工作区还有未暂存的改动';
  if (staged) return '已暂存，工作区无改动';
  return '未暂存：改动还在工作区';
}

export function splitPath(path: string): { dir: string; base: string } {
  const idx = path.lastIndexOf('/');
  if (idx < 0) return { dir: '', base: path };
  return { dir: path.slice(0, idx + 1), base: path.slice(idx + 1) };
}

const FILE_TONE: Record<string, Tone> = {
  A: 'add',
  D: 'del',
  M: 'mod',
  T: 'mod',
  R: 'rename',
  C: 'rename',
  U: 'conflict',
};

/** 工作区变更行。单击选中并预览，Ctrl 切换勾选，Shift 连选 */
function ChangeRow({
  entry,
  order,
  onCtx,
}: {
  entry: StatusEntry;
  order: string[];
  onCtx: (x: number, y: number, entry: StatusEntry) => void;
}) {
  const target = useStore((s) => s.target);
  const repo = useStore((s) => s.repo);
  const picked = useStore((s) => s.pickedPaths.includes(entry.path));
  const pickFile = useStore((s) => s.pickFile);
  const showChange = useStore((s) => s.showChange);
  const openDiffModal = useStore((s) => s.openDiffModal);
  const stageEntry = useStore((s) => s.stageEntry);
  const unstageEntry = useStore((s) => s.unstageEntry);
  const discardEntry = useStore((s) => s.discardEntry);
  const ignoreEntry = useStore((s) => s.ignoreEntry);
  const busy = useStore((s) => s.busy);

  const untracked = entry.kind === 'untracked';
  const unmerged = entry.kind === 'unmerged';
  const staged = hasStaged(entry);
  const worktree = hasWorktree(entry);
  const active = target?.kind === 'file' && target.path === entry.path;
  const { dir, base } = splitPath(entry.path);
  const disabled = busy !== null;
  // 文件在磁盘上可能不存在（工作区删除）：这时资源管理器打不开，不显示按钮
  const revealable = repo !== null && entry.worktree !== 'D';

  return (
    <div
      className={`chg-row${active ? ' is-active' : ''}${picked ? ' is-checked' : ''}${
        unmerged ? ' is-conflict' : ''
      }`}
      title={`${entry.path}\n${describeEntry(entry)}\n单击选中并预览 · Ctrl 多选 · Shift 连选 · 双击放大 · 右键更多`}
      onContextMenu={(e) => {
        e.preventDefault();
        onCtx(e.clientX, e.clientY, entry);
      }}
      onDoubleClick={async () => {
        await showChange(entry);
        openDiffModal();
      }}
    >
      <button
        className="chg-main"
        onClick={(e) => {
          const mode = e.shiftKey ? 'range' : e.ctrlKey || e.metaKey ? 'toggle' : 'single';
          pickFile(entry.path, mode, order);
          void showChange(entry);
        }}
      >
        <span className="chg-chips" title="左：暂存区状态　右：工作区状态">
          <Chip letter={untracked ? '.' : entry.index} tone={toneOf(entry.index, entry)} />
          <Chip letter={untracked ? '?' : entry.worktree} tone={toneOf(entry.worktree, entry)} />
        </span>
        <span className="chg-path">
          {dir && <span className="chg-dir">{dir}</span>}
          <span className="chg-base">{base}</span>
        </span>
      </button>

      {!unmerged && (
        <span className="row-actions">
          {revealable && (
            <button
              className="icon-btn"
              title="在资源管理器中显示"
              disabled={disabled}
              onClick={() => {
                if (!repo) return;
                void invoke('reveal_in_explorer', {
                  path: absPath(repo.path, entry.path),
                }).catch((e) => console.error('[reveal] 失败', e));
              }}
            >
              📂
            </button>
          )}
          {worktree && (
            <button
              className="icon-btn"
              title={
                untracked
                  ? '暂存整个文件（git add）'
                  : '暂存整个文件 —— 只暂存部分改动请在右侧选行或点差异块上的按钮'
              }
              disabled={disabled}
              onClick={() => void stageEntry(entry)}
            >
              +
            </button>
          )}
          {staged && (
            <button
              className="icon-btn"
              title="取消暂存整个文件 —— 只取消部分请在右侧切到「已暂存」后选行"
              disabled={disabled}
              onClick={() => void unstageEntry(entry)}
            >
              −
            </button>
          )}
          {untracked && (
            <button
              className="icon-btn"
              title="忽略：写入 .gitignore，以后不再出现在变更列表"
              disabled={disabled}
              onClick={() => void ignoreEntry(entry)}
            >
              ⃠
            </button>
          )}
          {worktree && (
            <button
              className="icon-btn danger"
              title={untracked ? '删除未跟踪文件' : '丢弃该文件的改动'}
              disabled={disabled}
              onClick={() => void discardEntry(entry)}
            >
              ✕
            </button>
          )}
        </span>
      )}
      {unmerged && <span className="chg-hint">待解决</span>}
    </div>
  );
}

/** 某个历史提交里的文件行 */
function CommitFileRow({ file }: { file: CommitFile }) {
  const target = useStore((s) => s.target);
  const showTabFile = useStore((s) => s.showTabFile);
  const openDiffModal = useStore((s) => s.openDiffModal);
  const active = target?.kind === 'commit' && target.path === file.path;
  const { dir, base } = splitPath(file.path);

  return (
    <div
      className={`chg-row${active ? ' is-active' : ''}`}
      title={`${file.path}\n单击预览 · 双击放大`}
      onDoubleClick={async () => {
        await showTabFile(file);
        openDiffModal();
      }}
    >
      <button className="chg-main" onClick={() => void showTabFile(file)}>
        <span className="chg-chips" title="该提交对这个文件做了什么">
          <Chip letter={file.status} tone={FILE_TONE[file.status] ?? 'mod'} />
          <Chip letter="." tone="none" />
        </span>
        <span className="chg-path">
          {dir && <span className="chg-dir">{dir}</span>}
          <span className="chg-base">{base}</span>
        </span>
      </button>
    </div>
  );
}

/**
 * 文件列表。variant='workbench'（主窗口）只有工作区页签和「对比」页签——
 * 提交 / stash 页签是历史窗口的事。
 */
export function ChangesPanel({ variant = 'history' }: { variant?: 'history' | 'workbench' }) {
  const status = useStore((s) => s.status);
  const allTabs = useStore((s) => s.commitTabs);
  const commitTabs =
    variant === 'workbench' ? allTabs.filter((t) => t.kind === 'compare') : allTabs;
  const fileTab = useStore((s) => s.fileTab);
  const commitFiles = useStore((s) => s.commitFiles);
  const busy = useStore((s) => s.busy);
  const setFileTab = useStore((s) => s.setFileTab);
  const closeCommitTab = useStore((s) => s.closeCommitTab);
  const stageAllOp = useStore((s) => s.stageAllOp);
  const unstageAllOp = useStore((s) => s.unstageAllOp);
  const pickedCount = useStore((s) => s.pickedPaths.length);
  const pickedPaths = useStore((s) => s.pickedPaths);
  const pickFile = useStore((s) => s.pickFile);
  const showChange = useStore((s) => s.showChange);
  const openDiffModal = useStore((s) => s.openDiffModal);
  const stagePicked = useStore((s) => s.stagePicked);
  const unstagePicked = useStore((s) => s.unstagePicked);
  const discardPicked = useStore((s) => s.discardPicked);
  const stageEntry = useStore((s) => s.stageEntry);
  const unstageEntry = useStore((s) => s.unstageEntry);
  const discardEntry = useStore((s) => s.discardEntry);
  const ignoreEntry = useStore((s) => s.ignoreEntry);
  const repo = useStore((s) => s.repo);
  const target = useStore((s) => s.target);
  const listRef = useRef<HTMLDivElement | null>(null);

  /** 变更行右键菜单的锚点 */
  const [rowCtx, setRowCtx] = useState<{ x: number; y: number; entry: StatusEntry } | null>(null);
  const rowCtxItems: CtxItem[] = useMemo(() => {
    if (!rowCtx) return [];
    const e = rowCtx.entry;
    const dis = busy !== null;
    const untracked = e.kind === 'untracked';
    const staged = e.kind !== 'untracked' && e.index !== '.';
    const worktree = untracked || e.worktree !== '.';
    const items: CtxItem[] = [
      { label: '预览这个文件', onClick: () => void showChange(e) },
      {
        label: '放大查看（弹窗）',
        onClick: async () => {
          await showChange(e);
          openDiffModal();
        },
      },
    ];
    if (worktree && e.kind !== 'unmerged') {
      items.push({
        label: '暂存整个文件',
        sepBefore: true,
        disabled: dis,
        onClick: () => void stageEntry(e),
      });
    }
    if (staged) {
      items.push({ label: '取消暂存整个文件', disabled: dis, onClick: () => void unstageEntry(e) });
    }
    if (worktree) {
      if (untracked) {
        items.push({
          label: '忽略（写入 .gitignore）',
          disabled: dis,
          onClick: () => void ignoreEntry(e),
        });
      }
      items.push({
        label: untracked ? '删除未跟踪文件…' : '丢弃工作区改动…',
        danger: true,
        disabled: dis,
        onClick: () => void discardEntry(e),
      });
    }
    if (repo) {
      items.push({
        label: '复制路径',
        sepBefore: true,
        onClick: () => void copyText(absPath(repo.path, e.path)),
      });
    }
    return items;
  }, [
    rowCtx,
    busy,
    repo,
    showChange,
    openDiffModal,
    stageEntry,
    unstageEntry,
    ignoreEntry,
    discardEntry,
  ]);

  const [filter, setFilter] = useState('');

  const fileSort = useStore((st) => st.fileSort);
  const setFileSortMode = useStore((st) => st.setFileSortMode);

  const entries = useMemo(() => {
    const sorted = sortEntries(status?.entries ?? [], fileSort);
    if (!filter.trim()) return sorted;
    const q = filter.trim().toLowerCase();
    return sorted.filter((e) => e.path.toLowerCase().includes(q));
  }, [status, filter, fileSort]);

  const total = status?.entries.length ?? 0;
  const activeTab = commitTabs.find((t) => t.key === fileTab) ?? null;
  const isWorktree = fileTab === 'worktree';
  const hasStagedAny = (status?.entries ?? []).some(
    (e) => e.kind !== 'untracked' && e.index !== '.',
  );

  const commitFileList = useMemo(() => {
    if (!filter.trim()) return commitFiles;
    const q = filter.trim().toLowerCase();
    return commitFiles.filter((f) => f.path.toLowerCase().includes(q));
  }, [commitFiles, filter]);

  const order = useMemo(() => entries.map((e) => e.path), [entries]);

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

  /** 键盘：↑↓ / j k 移动，Space 多选，Enter 放大，+/- 暂存或取消暂存选中项 */
  const onKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (!isWorktree) return;
      const curPath = target?.kind === 'file' ? target.path : (pickedPaths[0] ?? null);
      const cur = curPath ? order.indexOf(curPath) : -1;
      const go = (delta: number) => {
        if (order.length === 0) return;
        const base = cur < 0 ? (delta > 0 ? -1 : 0) : cur;
        const next = Math.max(0, Math.min(order.length - 1, base + delta));
        const entry = entries[next];
        if (!entry) return;
        pickFile(entry.path, 'single', order);
        void showChange(entry);
        requestAnimationFrame(() => {
          listRef.current?.querySelectorAll('.chg-row')[next]?.scrollIntoView({ block: 'nearest' });
        });
      };

      switch (e.key) {
        case 'ArrowDown':
        case 'j':
          e.preventDefault();
          go(1);
          break;
        case 'ArrowUp':
        case 'k':
          e.preventDefault();
          go(-1);
          break;
        case ' ':
          e.preventDefault();
          if (curPath) pickFile(curPath, 'toggle', order);
          break;
        case 'Enter':
          e.preventDefault();
          openDiffModal();
          break;
        case '+':
        case '=':
          e.preventDefault();
          void stagePicked();
          break;
        case '-':
          e.preventDefault();
          void unstagePicked();
          break;
        default:
          break;
      }
    },
    [
      isWorktree,
      target,
      pickedPaths,
      order,
      entries,
      pickFile,
      showChange,
      openDiffModal,
      stagePicked,
      unstagePicked,
    ],
  );

  return (
    <div className="files-panel">
      <div className="pane-head files-head">
        <div className="file-tabs">
          <button
            className={`file-tab${isWorktree ? ' is-on' : ''}`}
            onClick={() => void setFileTab('worktree')}
            title="当前工作区的改动"
          >
            工作区
            <span className="tab-count">{total}</span>
          </button>
          {commitTabs.map((t) => (
            <span
              key={t.key}
              className={`file-tab commit-tab${t.kind === 'stash' ? ' stash-tab' : ''}${
                t.kind === 'compare' ? ' compare-tab' : ''
              }${fileTab === t.key ? ' is-on' : ''}`}
            >
              <button
                className="file-tab-label"
                onClick={() => void setFileTab(t.key)}
                title={t.subject}
              >
                {t.label}
              </button>
              <button
                className="file-tab-x"
                title="关闭页签"
                onClick={() => void closeCommitTab(t.key)}
              >
                ✕
              </button>
            </span>
          ))}
        </div>

        <span className="spacer" />

        {isWorktree ? (
          <>
            <span className="sort-group" title="文件排序：再点当前项可切换升/降序">
              {(
                [
                  ['name', '名称'],
                  ['status', '状态'],
                ] as const
              ).map(([mode, label]) => (
                <button
                  key={mode}
                  className={`sort-btn${fileSort.mode === mode ? ' is-on' : ''}`}
                  onClick={() => setFileSortMode(mode)}
                  title={
                    mode === 'name'
                      ? '按文件名排序（再点切换升/降序）'
                      : '按状态排序：冲突 → 已暂存 → 未暂存 → 未跟踪（再点切换）'
                  }
                >
                  {label}
                  {fileSort.mode === mode && (
                    <span className="sort-arrow">{fileSort.dir === 'asc' ? '↑' : '↓'}</span>
                  )}
                </button>
              ))}
            </span>
            <span className="chips-legend" title="每行两个格子：左=暂存区状态，右=工作区状态">
              左 暂存区 · 右 工作区
            </span>
            <button
              className="link"
              disabled={busy !== null || total === 0}
              onClick={() => void stageAllOp()}
              title="git add -A"
            >
              全部暂存
            </button>
            <button
              className="link"
              disabled={busy !== null || !hasStagedAny}
              onClick={() => void unstageAllOp()}
              title="git reset HEAD"
            >
              全部取消
            </button>
          </>
        ) : (
          <span className="hint">{activeTab ? `${commitFiles.length} 个文件` : ''}</span>
        )}
      </div>

      {/* 勾选了文件才出现的一行：对「勾选项」的批量操作（标题行放不下，单独一行） */}
      {isWorktree && pickedCount > 0 && (
        <div className="picked-bar">
          <span className="picked-count" title="已勾选的文件数（下面的操作只作用于勾选项）">
            已选 {pickedCount} 个
          </span>
          <button
            className="link"
            disabled={busy !== null || pickedWorktree.length === 0}
            onClick={() => void stagePicked()}
            title={`暂存勾选的 ${pickedWorktree.length} 个文件（键盘 +）`}
          >
            暂存所选
          </button>
          <button
            className="link"
            disabled={busy !== null || pickedStaged.length === 0}
            onClick={() => void unstagePicked()}
            title={`取消暂存勾选的 ${pickedStaged.length} 个文件（键盘 -）`}
          >
            取消暂存所选
          </button>
          <button
            className="link danger-link"
            disabled={busy !== null}
            onClick={() => void discardPicked()}
            title="丢弃勾选文件的工作区改动（未跟踪的删除；一次确认，批量执行）"
          >
            丢弃勾选
          </button>
        </div>
      )}

      {total + commitFiles.length > 8 && (
        <div className="changes-filter">
          <input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="过滤文件…"
            spellCheck={false}
          />
        </div>
      )}

      <div
        className="files-list"
        ref={listRef}
        tabIndex={isWorktree ? 0 : -1}
        onKeyDown={onKeyDown}
        onMouseDown={() => listRef.current?.focus({ preventScroll: true })}
      >
        {isWorktree ? (
          <>
            {entries.length === 0 && total === 0 && (
              <div className="empty-hint small">工作区干净</div>
            )}
            {entries.length === 0 && total > 0 && (
              <div className="empty-hint small">没有匹配的文件</div>
            )}
            {entries.map((e) => (
              <ChangeRow
                key={`${e.path}-${e.kind}`}
                entry={e}
                order={order}
                onCtx={(x, y, entry) => setRowCtx({ x, y, entry })}
              />
            ))}
          </>
        ) : (
          <>
            {commitFileList.length === 0 && (
              <div className="empty-hint small">这个提交没有文件改动</div>
            )}
            {commitFileList.map((f) => (
              <CommitFileRow key={f.path} file={f} />
            ))}
          </>
        )}
      </div>

      {rowCtx && (
        <ContextMenu
          x={rowCtx.x}
          y={rowCtx.y}
          items={rowCtxItems}
          onClose={() => setRowCtx(null)}
        />
      )}
    </div>
  );
}
