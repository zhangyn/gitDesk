import { useEffect, useMemo, useRef, useState } from 'react';
import { hasStaged, hasWorktree, useStore, type DiffFlags } from '../store';
import type { Side } from '../types';
import { DiffView, type DiffMode } from './DiffView';
import { DiffActions } from './DiffActions';
import { ConflictEditor } from './ConflictEditor';
import { IconSplit, IconUnified } from '../ui/icons';
import { HunkNav, useHunkNav } from '../ui/HunkNav';
import { MenuItem, MenuSep, Popover } from '../ui/Popover';
import { copyText } from '../ui/clipboard';
import { getBlame, type BlameLine } from '../git/ops/blame';
import { BlameView } from './BlameView';
import { useDiffSearch } from './useDiffSearch';

const MODE_KEY = 'gitdesk.diffMode';
const DATE_FMT = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

function useDiffMode(): [DiffMode, (m: DiffMode) => void] {
  const [mode, setMode] = useState<DiffMode>(() =>
    localStorage.getItem(MODE_KEY) === 'unified' ? 'unified' : 'split',
  );
  const update = (m: DiffMode) => {
    localStorage.setItem(MODE_KEY, m);
    setMode(m);
  };
  return [mode, update];
}

function sidesLabel(kind: 'commit' | 'file', side: Side, hasParent: boolean): string {
  if (kind === 'commit') return hasParent ? '父提交 ↔ 本次提交' : '空 ↔ 本次提交';
  return side === 'staged' ? 'HEAD ↔ 暂存区' : '暂存区 ↔ 工作区';
}

/** 提交正文：默认折叠成 3 行，点一下展开 */
function CommitBody({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const lines = text.split('\n');
  const truncated = lines.length > 3;
  const shown = open || !truncated ? text : lines.slice(0, 3).join('\n');
  return (
    <div
      className={`commit-body${truncated ? ' is-toggle' : ''}`}
      onClick={() => {
        if (truncated) setOpen((v) => !v);
      }}
      title={truncated ? (open ? '收起正文' : '展开完整正文') : undefined}
    >
      <pre>{shown}</pre>
      {truncated && (
        <span className="cb-more">{open ? '收起' : `展开全部 ${lines.length} 行`}</span>
      )}
    </div>
  );
}

function WordToggle() {
  const wordDiff = useStore((s) => s.wordDiff);
  const toggle = useStore((s) => s.toggleWordDiff);
  return (
    <button
      className={`btn small word-toggle${wordDiff ? ' is-on' : ''}`}
      title={wordDiff ? '行内差异高亮：开（点击关闭）' : '行内差异高亮：关（点击开启）'}
      onClick={toggle}
    >
      行内
    </button>
  );
}

/** diff 展示选项小开关：忽略空白 / 忽略 CRLF / 自动换行 */
function FlagToggle({
  flag,
  label,
  title,
}: {
  flag: keyof DiffFlags;
  label: string;
  title: string;
}) {
  const on = useStore((s) => s.diffFlags[flag]);
  const set = useStore((s) => s.setDiffFlag);
  return (
    <button
      className={`btn small word-toggle${on ? ' is-on' : ''}`}
      title={`${title}（点击切换，改动会重新拉取当前 diff）`}
      onClick={() => void set(flag, !on)}
    >
      {label}
    </button>
  );
}

function DiffFlagToggles() {
  return (
    <>
      <FlagToggle
        flag="ignoreWhitespace"
        label="空白"
        title="忽略空白差异（git diff --ignore-all-space）：缩进/空格变化不再显示"
      />
      <FlagToggle
        flag="ignoreEol"
        label="CRLF"
        title="忽略换行符差异（--ignore-cr-at-eol）：CRLF/LF 转换不再显示"
      />
      <FlagToggle flag="wordWrap" label="换行" title="自动换行：超长行折行显示" />
    </>
  );
}

function ModeToggle({ mode, onChange }: { mode: DiffMode; onChange: (m: DiffMode) => void }) {
  return (
    <div className="mode-toggle">
      <button
        className={`icon-btn${mode === 'split' ? ' is-on' : ''}`}
        title="分栏对比"
        onClick={() => onChange('split')}
      >
        <IconSplit size={13} />
      </button>
      <button
        className={`icon-btn${mode === 'unified' ? ' is-on' : ''}`}
        title="统一视图"
        onClick={() => onChange('unified')}
      >
        <IconUnified size={13} />
      </button>
    </div>
  );
}

export function DetailPanel() {
  const commits = useStore((s) => s.commits);
  const selectedSha = useStore((s) => s.selectedSha);
  const target = useStore((s) => s.target);
  const patches = useStore((s) => s.patches);
  const worktreePatches = useStore((s) => s.worktreePatches);
  const stagedPatches = useStore((s) => s.stagedPatches);
  const side = useStore((s) => s.side);
  const setSide = useStore((s) => s.setSide);
  const diffLoading = useStore((s) => s.diffLoading);
  const conflictSides = useStore((s) => s.conflictSides);
  const status = useStore((s) => s.status);
  const [mode, setMode] = useDiffMode();
  const cherryPickOp = useStore((s) => s.cherryPickOp);
  const revertOp = useStore((s) => s.revertOp);
  const undoLastCommitOp = useStore((s) => s.undoLastCommitOp);
  const bisecting = useStore((s) => s.bisecting);
  const bisectStartOp = useStore((s) => s.bisectStartOp);
  const bisectMarkOp = useStore((s) => s.bisectMarkOp);
  const resetToOp = useStore((s) => s.resetToOp);
  const wordWrap = useStore((s) => s.diffFlags.wordWrap);
  const openCommit = useStore((s) => s.openCommit);
  /** 文件视图的 Blame 模式（换文件不重置——用户常连续 blame 多个文件） */
  const [blameOn, setBlameOn] = useState(false);

  const hunkCount = useMemo(() => patches.reduce((n, p) => n + p.hunks.length, 0), [patches]);
  // 中间面板与双击弹窗共用同一套导航；换文件/换提交就回到第 1 块
  const nav = useHunkNav(
    hunkCount,
    `${target?.kind ?? ''}:${target?.path ?? ''}:${target?.sha ?? ''}:${target?.ref ?? ''}`,
  );

  // F6 / Shift+F6：在差异块之间跳转（对齐 SmartGit 的 Next/Previous Change）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'F6') return;
      e.preventDefault();
      nav.go(e.shiftKey ? -1 : 1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [nav]);

  const commit = useMemo(
    () => commits.find((c) => c.sha === selectedSha) ?? null,
    [commits, selectedSha],
  );

  const commitBody = useStore((s) => s.commitBody);
  const commitTabs = useStore((s) => s.commitTabs);
  const fileTab = useStore((s) => s.fileTab);
  const activeTab = commitTabs.find((t) => t.key === fileTab) ?? null;
  // %B 的第一行就是标题，正文从这里切出来
  const bodyRest = useMemo(() => {
    const raw = commitBody.replace(/\r\n/g, '\n').trim();
    const idx = raw.indexOf('\n');
    return idx < 0 ? '' : raw.slice(idx + 1).trim();
  }, [commitBody]);

  const isStashView = target?.kind === 'stash';
  const isCompareView = target?.kind === 'compare';
  const compareInfo = useStore((s) => s.compareInfo);
  const isCommitView = target === null || target.kind === 'commit';
  const isConflict = conflictSides !== null;
  const entry = status?.entries.find((e) => e.path === target?.path);

  // diff 内搜索（Ctrl+F）：匹配高亮 + 导航 + 滚动定位
  const search = useDiffSearch(patches, !isConflict && !isCommitView);
  // 光标变化时滚到当前匹配行
  useEffect(() => {
    const m = search.matches[search.cursor];
    if (!search.open || !m) return;
    const root = detailRef.current;
    if (!root) return;
    // data-dl-key 由 DiffView 渲染行时携带
    const el = root.querySelector<HTMLElement>(
      `[data-dl-key="${m.fi}:${m.hunkIndex}:${m.lineIndex}"]`,
    );
    el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [search.open, search.cursor, search.matches]);
  const detailRef = useRef<HTMLDivElement | null>(null);

  return (
    <div className="detail" ref={detailRef}>
      {isCompareView && target && (
        <div className="pane-head commit-head">
          <span className="commit-subject">
            {activeTab?.label ?? `${target.a?.slice(0, 7)} ↔ ${target.b?.slice(0, 7)}`}
          </span>
          <span className="meta-dot">·</span>
          <span className="meta-item">{activeTab?.subject}</span>
          {compareInfo && (
            <span className="sides-label">
              · 中间 {compareInfo.commitCount} 个提交 · +{compareInfo.insertions} −
              {compareInfo.deletions}
            </span>
          )}
          <span className="spacer" />
          <ModeToggle mode={mode} onChange={setMode} />
        </div>
      )}

      {isStashView && target && (
        <div className="pane-head commit-head">
          <span className="commit-subject" title={activeTab?.subject}>
            {activeTab?.label ?? 'stash'}
          </span>
          <span className="meta-dot">·</span>
          <span className="meta-item">{activeTab?.subject}</span>
          <span className="sides-label">· stash 基线 ↔ stash 内容</span>
          <span className="spacer" />
          <ModeToggle mode={mode} onChange={setMode} />
        </div>
      )}

      {isCommitView && commit && (
        <>
          <div className="pane-head commit-head">
            <span className="commit-subject" title={commit.subject}>
              {commit.subject}
            </span>
            <span className="meta-dot">·</span>
            <span className="mono sha">{commit.sha.slice(0, 8)}</span>
            <span className="meta-item">{commit.authorName}</span>
            <span className="meta-item mono">
              {DATE_FMT.format(new Date(commit.authorDate * 1000))}
            </span>
            <span className="sides-label">
              · {sidesLabel('commit', side, commit.parents.length > 0)}
            </span>
            <span className="spacer" />
            <button
              className="icon-btn"
              title="复制完整 SHA"
              onClick={() => void copyText(commit.sha)}
            >
              ⧉
            </button>
            <button
              className="icon-btn"
              title="复制提交信息（标题 + 正文）"
              onClick={() => void copyText(commitBody.trim() || commit.subject)}
            >
              📋
            </button>
            <button
              className="btn small"
              title={`把 ${commit.sha.slice(0, 7)} 拣选到当前分支（git cherry-pick）`}
              onClick={() => void cherryPickOp(commit.sha)}
            >
              拣选
            </button>
            <button
              className="btn small"
              title={`生成一个反向提交（git revert）`}
              onClick={() => void revertOp(commit.sha)}
            >
              还原
            </button>
            {/* 把当前分支重置到这个提交：SmartGit 的 Reset HEAD to，三档模式 */}
            <Popover
              width={280}
              trigger={
                <button className="btn small" title={`把当前分支重置到 ${commit.sha.slice(0, 7)}`}>
                  重置 ▾
                </button>
              }
            >
              <MenuItem onClick={() => void resetToOp(commit.sha, 'soft')}>
                软重置（--soft）—— 改动保留在暂存区
              </MenuItem>
              <MenuItem onClick={() => void resetToOp(commit.sha, 'mixed')}>
                混合重置（--mixed）—— 改动回到工作区
              </MenuItem>
              <MenuSep />
              <MenuItem danger onClick={() => void resetToOp(commit.sha, 'hard')}>
                硬重置（--hard）—— 丢弃之后的提交和未提交改动
              </MenuItem>
            </Popover>
            {/* 只对当前 HEAD 的提交提供撤销：reset --soft 会改写历史位置 */}
            {commit.sha !== null && commit.sha === status?.branch.oid && (
              <button
                className="btn small danger"
                title="撤销这次提交（git reset --soft HEAD~1）：改动回到暂存区"
                onClick={() => void undoLastCommitOp(commit.sha)}
              >
                撤销提交
              </button>
            )}
            {!bisecting ? (
              <button
                className="btn small"
                title={`以 ${commit.sha.slice(0, 7)} 为坏提交开始二分查找（git bisect start）`}
                onClick={() => void bisectStartOp(commit.sha)}
              >
                二分
              </button>
            ) : (
              <>
                <button
                  className="btn small primary"
                  title={`git bisect good ${commit.sha.slice(0, 7)}：标记这个提交是好的`}
                  onClick={() => void bisectMarkOp('good', commit.sha)}
                >
                  好标记
                </button>
                <button
                  className="btn small danger"
                  title={`git bisect bad ${commit.sha.slice(0, 7)}：标记这个提交是坏的`}
                  onClick={() => void bisectMarkOp('bad', commit.sha)}
                >
                  坏标记
                </button>
              </>
            )}
            <HunkNav count={hunkCount} index={nav.index} onGo={nav.go} />
            <WordToggle />
            <DiffFlagToggles />
            <ModeToggle mode={mode} onChange={setMode} />
          </div>

          {bodyRest && <CommitBody text={bodyRest} />}
        </>
      )}

      {!isCommitView && !isStashView && !isCompareView && target && (
        <div className="pane-head file-head">
          <span className="mono path" title={target.path}>
            {target.path}
          </span>
          {!isConflict && (
            <>
              <span className="sides-label">· {sidesLabel('file', side, true)}</span>
              <div className="seg">
                <button
                  className={`seg-btn${side === 'worktree' ? ' is-on' : ''}`}
                  disabled={worktreePatches.length === 0}
                  onClick={() => setSide('worktree')}
                >
                  未暂存
                  <span className="seg-count">{worktreePatches.length > 0 ? '●' : '0'}</span>
                </button>
                <button
                  className={`seg-btn${side === 'staged' ? ' is-on' : ''}`}
                  disabled={stagedPatches.length === 0}
                  onClick={() => setSide('staged')}
                >
                  已暂存
                  <span className="seg-count">{stagedPatches.length > 0 ? '●' : '0'}</span>
                </button>
              </div>
            </>
          )}
          <span className="spacer" />
          {!isConflict && (
            <button
              className={`btn small word-toggle${blameOn ? ' is-on' : ''}`}
              title="Blame：显示每行最后由哪个提交修改（git blame）"
              onClick={() => setBlameOn(!blameOn)}
            >
              Blame
            </button>
          )}
          {!isConflict && <HunkNav count={hunkCount} index={nav.index} onGo={nav.go} />}
          {!isConflict && <WordToggle />}
          {!isConflict && <DiffFlagToggles />}
          {!isConflict && <ModeToggle mode={mode} onChange={setMode} />}
        </div>
      )}

      {!isConflict && !isCommitView && <DiffActions side={side} />}

      {isConflict ? (
        <ConflictEditor />
      ) : blameOn && !isCommitView && !isStashView && !isCompareView && target ? (
        <BlamePane path={target.path} onOpenCommit={openCommit} />
      ) : (
        <DiffView
          patches={patches}
          loading={diffLoading}
          hasTarget={target !== null}
          interactive={!isCommitView && !isStashView && !isCompareView}
          side={side}
          mode={mode}
          wrap={wordWrap}
          containerRef={nav.containerRef}
          hitLine={(fi, hi, li) =>
            search.isHit(fi, hi, li) ? (search.isCursor(fi, hi, li) ? 'cursor' : 'hit') : null
          }
          emptyText={
            !isCommitView && !isStashView && !isCompareView && side === 'staged'
              ? '这个文件没有已暂存的内容'
              : !isCommitView && entry && !hasWorktree(entry) && !hasStaged(entry)
                ? '这个文件已经没有改动了'
                : undefined
          }
        />
      )}

      {search.open && (
        <div className="diff-search">
          <span className="hint mono">⌕</span>
          <input
            value={search.query}
            placeholder="在 diff 中搜索…"
            spellCheck={false}
            onChange={(e) => search.setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                if (e.shiftKey) search.prev();
                else search.next();
              }
            }}
          />
          <span className="ds-count">
            {search.matches.length === 0
              ? '无匹配'
              : `${search.cursor + 1}/${search.matches.length}`}
          </span>
          <button className="icon-btn" title="上一个（Shift+Enter）" onClick={search.prev}>
            ↑
          </button>
          <button className="icon-btn" title="下一个（Enter）" onClick={search.next}>
            ↓
          </button>
          <button className="icon-btn" title="关闭（Esc）" onClick={search.close}>
            ✕
          </button>
        </div>
      )}
    </div>
  );
}

/** Blame 面板：懒加载 git blame 数据，按 path 失效 */
function BlamePane({ path, onOpenCommit }: { path: string; onOpenCommit: (sha: string) => void }) {
  const repo = useStore((s) => s.repo);
  const [lines, setLines] = useState<BlameLine[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setLines(null);
    setError(null);
    if (!repo) return;
    void getBlame(repo.path, path)
      .then((l) => {
        if (alive) setLines(l);
      })
      .catch((e) => {
        if (alive) setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      alive = false;
    };
  }, [repo, path]);

  if (error) return <div className="diff-empty">{error}</div>;
  if (lines === null) return <div className="diff-empty">加载中…</div>;
  if (lines.length === 0) return <div className="diff-empty">（空文件）</div>;
  return <BlameView lines={lines} onOpenCommit={onOpenCommit} />;
}
