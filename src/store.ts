import { create } from 'zustand';
import { invoke } from '@tauri-apps/api/core';
import { open as openDirDialog } from '@tauri-apps/plugin-dialog';
import type {
  Commit,
  CommitFile,
  FilePatch,
  ProbeResult,
  RefEntry,
  RepoEntry,
  RepoInfo,
  RepoStatus,
  Side,
  StatusEntry,
} from './types';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import {
  beginWriteWindow,
  endWriteWindow,
  isWriteInFlight,
  probeGit,
  runGit,
  setOneShotAuth,
  watcherSuppressed,
} from './git/runner';
import { currentRefOf, togglePicked, type GraphPicked } from './git/revFilter';
import { openRepo } from './git/ops/repo';
import { getStatus } from './git/ops/status';
import {
  getCommitBody,
  getCommitFiles,
  getLog,
  getReflog,
  searchLog,
  type LogScope,
  type LogSearch,
  type ReflogEntry,
} from './git/ops/log';
import { compareFileDiff, compareFiles, compareStat, resolveRev } from './git/ops/compare';
import { getRefs } from './git/ops/refs';
import { getCommitDiff, getUntrackedDiff, getWorktreeDiff, setDiffFlags } from './git/ops/diff';
import {
  applyPatchToIndex,
  applyPatchToWorktree,
  cleanPreview,
  cleanUntracked,
  discardFileChanges,
  ignorePath,
  stageAll,
  stageFile,
  stagePaths,
  unstageAll,
  unstageFile,
  unstagePaths,
} from './git/ops/indexOps';
import {
  bisectMark,
  bisectReset,
  bisectStart,
  isBisecting,
  type BisectTerm,
} from './git/ops/bisect';
import {
  createCommit,
  getLastCommitMessage,
  getRecentCommitMessages,
  undoLastCommit,
  type CommitOptions,
} from './git/ops/commit';
import {
  cherryPick,
  cherryPickAbort,
  cherryPickContinue,
  createBranch,
  createBranchAt,
  amendMessage,
  renameBranch,
  isAncestorOfHead,
  countSince,
  firstParentOf,
  squashTo,
  setUpstream,
  unsetUpstream,
  createTrackingBranch,
  deleteBranch,
  getOngoingOperation,
  mergeBranch,
  rebaseAbort,
  rebaseContinue,
  rebaseOnto,
  rebaseSkip,
  resetTo,
  revertAbort,
  revertCommit,
  revertContinue,
  switchBranch,
  type ResetMode,
} from './git/ops/branch';
import {
  applyStash,
  createBackup,
  dropStash,
  listBackups,
  listStashes,
  restoreBackup,
  saveStash,
  saveStashPaths,
  type BackupEntry,
  type StashEntry,
} from './git/ops/stash';
import { createTag, deleteTag } from './git/ops/tag';
import { stashFileDiff, stashFiles } from './git/ops/stash';
import {
  approveCredentials,
  deleteRemoteBranch,
  fetchRemote,
  humanizeRemoteError,
  isAuthError,
  listRemotes,
  parseRemoteUrl,
  pullRemote,
  pushRemote,
  type RemoteInfo,
} from './git/ops/remote';
import {
  abortMerge,
  checkoutSide,
  loadConflictSides,
  markResolved,
  writeResolvedFile,
  type ConflictSides,
} from './git/ops/conflict';
import {
  parseConflictFile,
  resolveConflict,
  undecidedCount,
  type Decision,
} from './conflict/parse';
import {
  FILE_SORT_DEFAULT,
  loadFileSort,
  nextSort,
  normalizeSort,
  saveFileSort,
  type FileSort,
  type FileSortMode,
} from './git/fileSort';
import {
  blockedByUntrackedMessage,
  planAfterSwitchAttempt,
  restoreFailedMessage,
  stashConfirmBody,
  stashCreated,
  type GitLikeResult,
} from './git/switchPolicy';
import { layoutGraph, type GraphRow } from './features/graph/layout';
import { buildSelectedPatch } from './patch/build';
import { confirmBox, promptBox } from './ui/dialog';
import {
  applyAppearance,
  loadAppearance,
  saveAppearance,
  normalizeAppearance,
  type Appearance,
} from './ui/appearance';
import { applyTheme, loadTheme, syncWindowTheme, watchSystemTheme } from './ui/theme';
import { toast } from './stores/toast';
import {
  EV_HISTORY_READY,
  EV_HISTORY_SELECT,
  EV_NEED_REPO,
  EV_REPO,
  EV_SETTINGS,
  broadcast,
  onBroadcast,
  openHistoryWindow,
  setWindowTitle,
  windowKind,
  type HistorySelectEvent,
  type RepoEvent,
  type SettingsEvent,
} from './app/windows';

const RECENT_KEY = 'gitdesk.recent';
/** 每页加载多少条提交；点「加载更多」就再加一页 */
const LOG_PAGE = 400;
const MAX_RECENT = 24;

export interface DiffTarget {
  kind: 'commit' | 'file' | 'stash' | 'compare';
  path: string;
  sha?: string;
  /** stash 视图：stash@{n} */
  ref?: string;
  /** compare 视图：解析后的两个 sha */
  a?: string;
  b?: string;
}

export type TabKind = 'commit' | 'stash' | 'compare';

export interface CommitTab {
  kind: TabKind;
  /** commit: sha；stash: `stash:stash@{0}`；compare: `compare:a...b` */
  key: string;
  label: string;
  subject: string;
  /** compare 专用的两个原始 rev（可能是分支名） */
  a?: string;
  b?: string;
}

export interface CompareInfo {
  aSha: string;
  bSha: string;
  /** A..B 之间的提交数 */
  commitCount: number;
  insertions: number;
  deletions: number;
}

/** 页签 key → stash ref */
export function stashRefOfKey(key: string): string {
  return key.startsWith('stash:') ? key.slice('stash:'.length) : key;
}

/** 上方文件区的页签：worktree = 当前工作区，其它值是提交 sha */
export type FileTabKey = 'worktree' | string;

export type Theme = 'dark' | 'light' | 'system';

export type BottomPanel = 'none' | 'commit' | 'log';

/** diff 展示选项；ignoreWhitespace/ignoreEol 会作为参数传给 git diff，wordWrap 纯 CSS */
export interface DiffFlags {
  ignoreWhitespace: boolean;
  ignoreEol: boolean;
  wordWrap: boolean;
}

const DIFF_FLAGS_KEY = 'gitdesk.diffFlags';

function loadDiffFlags(): DiffFlags {
  try {
    const raw = localStorage.getItem(DIFF_FLAGS_KEY);
    if (raw) {
      const o = JSON.parse(raw) as Partial<DiffFlags>;
      return {
        ignoreWhitespace: o.ignoreWhitespace === true,
        ignoreEol: o.ignoreEol === true,
        wordWrap: o.wordWrap === true,
      };
    }
  } catch {
    /* 忽略坏数据 */
  }
  return { ignoreWhitespace: false, ignoreEol: false, wordWrap: false };
}

/* ------------------------------------------------------- 中区面板布局 */

function errMsg(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (typeof e === 'string') return e;
  return String(e);
}

/** 用户在操作中途的确认框里点了取消：不算错误，不弹红条 */
class OpCancelled extends Error {}

/** bisect 的命令输出往往很长（含完整提交信息），横幅上只放一小段 */
function capBisectInfo(s: string, max = 400): string {
  const t = s.trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

function loadRecent(): RepoEntry[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    if (!raw) return [];
    const list = JSON.parse(raw) as RepoEntry[];
    if (!Array.isArray(list)) return [];
    return list.filter((r) => r && typeof r.path === 'string' && typeof r.name === 'string');
  } catch {
    return [];
  }
}

function saveRecent(list: RepoEntry[]): void {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, MAX_RECENT)));
  } catch {
    /* 配额/隐私模式下静默失败 */
  }
}

/* ------------------------------------------- 提交图排除的 ref（按仓库持久化） */

function graphPickedKey(repoPath: string): string {
  return `gitdesk.graphExcludes:${repoPath}`;
}

/** 返回 null = 从没设置过（默认只看当前分支）；'all' 或 refname 数组 */
function loadGraphPicked(repoPath: string): GraphPicked {
  try {
    const raw = localStorage.getItem(graphPickedKey(repoPath));
    if (!raw) return null;
    const arr = JSON.parse(raw) as unknown;
    if (!Array.isArray(arr)) return [];
    return arr.filter((x): x is string => typeof x === 'string');
  } catch {
    return null;
  }
}

function saveGraphPicked(repoPath: string, value: GraphPicked): void {
  try {
    localStorage.setItem(graphPickedKey(repoPath), JSON.stringify(value));
  } catch {
    /* 忽略配额错误 */
  }
}

function pickSide(worktree: FilePatch[], staged: FilePatch[]): Side {
  if (worktree.length > 0) return 'worktree';
  return staged.length > 0 ? 'staged' : 'worktree';
}

function hasWorktree(entry: StatusEntry): boolean {
  return entry.kind === 'untracked' || entry.worktree !== '.';
}

function hasStaged(entry: StatusEntry): boolean {
  return entry.kind !== 'untracked' && entry.index !== '.';
}

interface AppStore {
  booted: boolean;
  git: ProbeResult | null;
  busy: string | null;
  error: string | null;

  repo: RepoInfo | null;
  recent: RepoEntry[];
  /** 每个最近仓库的当前分支（用于左栏显示 name (branch)） */
  repoBranches: Record<string, string>;

  status: RepoStatus | null;
  refs: RefEntry[];
  commits: Commit[];
  graph: GraphRow[];
  stashes: StashEntry[];
  backups: BackupEntry[];
  /** 不参与提交图的完整 refname（refs/heads/x、refs/remotes/o/x）；治多分支泳道爆炸 */
  /** 提交图显示哪些分支：null = 只看当前（默认）；'all' = 全部；数组 = 当前 + 勾选的 */
  graphPicked: GraphPicked;
  /** 一键：全部参与提交图 */
  showAllGraphRefs: () => Promise<void>;
  /** 一键：只含当前分支（回到默认） */
  showOnlyCurrentGraphRef: () => Promise<void>;
  /** HEAD 移动记录（Reflog 面板，展开区块时懒加载） */
  reflog: ReflogEntry[];
  /** 正在进行 git bisect（决定横幅和提交头的标记按钮） */
  bisecting: boolean;
  /** bisect 最近一次输出的状态信息（"Bisecting: N revisions left…" / 首个坏提交） */
  bisectInfo: string | null;
  ongoing: string | null;
  remotes: RemoteInfo[];
  remote: string;

  selectedSha: string | null;
  commitFiles: CommitFile[];
  /** 选中提交的完整信息（含正文，%B） */
  commitBody: string;

  /** 提交历史的范围：local = 本地分支+HEAD，all = 含远程 */
  logScope: LogScope;
  setLogScope: (scope: LogScope) => void;
  /** 提交历史搜索（null = 不过滤） */
  logQuery: LogSearch | null;
  /** 变更列表里被勾选的文件（多选，供工具栏「暂存 / 取消暂存」使用） */
  pickedPaths: string[];
  /** Shift 连选的锚点 */
  fileAnchor: string | null;
  pickFile: (path: string, mode: 'single' | 'toggle' | 'range', order?: string[]) => void;
  /** 全选当前文件列表（Ctrl+A；输入框内不抢） */
  selectAllFiles: () => void;
  /** 工作区文件列表排序：名称 / 状态 */
  fileSort: FileSort;
  setFileSortMode: (mode: FileSortMode) => void;
  clearPicked: () => void;
  /** 外观设置：字号 / 行距 */
  appearance: Appearance;
  setAppearance: (patch: Partial<Appearance>) => void;
  resetAppearance: () => void;
  stagePicked: () => Promise<void>;
  unstagePicked: () => Promise<void>;
  /** 丢弃勾选文件的工作区改动（未跟踪的删除，已跟踪的 restore；逐个执行） */
  discardPicked: () => Promise<void>;
  /** 行内差异高亮开关 */
  wordDiff: boolean;
  toggleWordDiff: () => void;
  /** diff 展示选项：忽略空白 / 忽略换行符差异 / 自动换行（影响重新拉取 diff 的命令行参数） */
  diffFlags: DiffFlags;
  setDiffFlag: (key: keyof DiffFlags, value: boolean) => Promise<void>;
  /** 当前加载深度（每次「加载更多」+LOG_PAGE） */
  logLimit: number;
  loadMoreLog: () => Promise<void>;
  setLogQuery: (mode: 'message' | 'path', text: string) => void;
  clearLogQuery: () => void;
  /** 对比视图的元信息 */
  compareInfo: CompareInfo | null;
  /** 远端认证失败时弹出的凭据请求（null = 不显示） */
  credRequest: { label: string } | null;
  askCredentials: (label: string, retry: () => Promise<void>) => void;
  submitCredentials: (user: string, pass: string, remember: boolean) => Promise<void>;
  cancelCredentials: () => void;
  /** 暂存区统计（提交面板用） */
  stagedStat: { files: number; insertions: number; deletions: number } | null;
  /** 上方文件区的页签集合与当前页签 */
  commitTabs: CommitTab[];
  fileTab: FileTabKey;
  /** 双击文件打开的大窗 diff */
  diffModal: boolean;
  theme: Theme;
  /** Ctrl+P 快速切换面板（分支/提交混合搜索） */
  quickSwitch: boolean;
  setQuickSwitch: (v: boolean) => void;
  /** 设置弹窗 */
  settingsOpen: boolean;
  setSettingsOpen: (v: boolean) => void;
  /** 克隆仓库弹窗 */
  cloneOpen: boolean;
  setCloneOpen: (v: boolean) => void;

  target: DiffTarget | null;
  worktreePatches: FilePatch[];
  stagedPatches: FilePatch[];
  side: Side;
  patches: FilePatch[];
  selection: Set<string>;
  conflictSides: ConflictSides | null;
  decisions: Record<number, Decision>;
  diffLoading: boolean;

  bottomPanel: BottomPanel;

  boot: () => Promise<void>;
  pickRepo: () => Promise<void>;
  openPath: (path: string) => Promise<void>;
  closeRepo: () => void;
  removeRecent: (path: string) => void;
  refreshRepoBranches: () => Promise<void>;
  /** 勾/取消一个 ref 参与提交图（SmartGit Branches View 的勾选框） */
  toggleGraphRef: (fullName: string) => Promise<void>;
  refresh: (opts?: { force?: boolean }) => Promise<void>;
  /** 只刷新提交历史（翻页/搜索/切范围用，不重跑 status/refs/stash 等八条命令） */
  refreshLog: () => Promise<void>;
  /** 只刷新变更与引用（文件监听触发，轻量） */
  refreshLight: () => Promise<void>;
  clearError: () => void;

  openCommit: (sha: string) => Promise<void>;
  openStash: (ref: string) => Promise<void>;
  openCompare: (a: string, b: string) => Promise<void>;
  closeCommitTab: (key: string) => Promise<void>;
  setFileTab: (key: FileTabKey) => Promise<void>;
  showTabFile: (file: CommitFile) => Promise<void>;
  createTrackingBranchOp: (localName: string, remoteRef: string) => Promise<void>;
  openDiffModal: () => void;
  closeDiffModal: () => void;
  setTheme: (theme: Theme) => void;
  showChange: (entry: StatusEntry) => Promise<void>;
  setSide: (side: Side) => void;

  toggleKeys: (keys: string[]) => void;
  clearSelection: () => void;

  stageSelection: () => Promise<void>;
  unstageSelection: () => Promise<void>;
  /** 按指定的行 key 集合暂存/取消暂存（差异块上的「暂存此块」用它） */
  stageKeys: (keys: string[], undo: boolean) => Promise<void>;
  discardSelection: () => Promise<void>;
  stageEntry: (entry: StatusEntry) => Promise<void>;
  unstageEntry: (entry: StatusEntry) => Promise<void>;
  discardEntry: (entry: StatusEntry) => Promise<void>;
  /** 忽略未跟踪文件/目录：写入 .gitignore 并取消误暂存 */
  ignoreEntry: (entry: StatusEntry) => Promise<void>;
  stageAllOp: () => Promise<void>;
  unstageAllOp: () => Promise<void>;

  setDecision: (blockId: number, decision: Decision) => void;
  decideAll: (decision: Decision) => void;
  applyResolved: () => Promise<void>;
  checkoutSideOp: (path: string, side: 'ours' | 'theirs') => Promise<void>;
  abortMergeOp: () => Promise<void>;
  /** 中断后的后续动作：rebase / cherry-pick / revert */
  /** 把某个提交拣选到当前分支（-x 不记录来源，保持简单） */
  cherryPickOp: (sha: string) => Promise<void>;
  /** 生成反向提交 */
  revertOp: (sha: string) => Promise<void>;
  /** 撤销最后一次提交（reset --soft：改动回到暂存区） */
  undoLastCommitOp: (sha: string) => Promise<void>;
  /** Squash 选中提交..HEAD（含选中提交）：soft reset 到它的第一父提交 + 重写一条提交信息 */
  squashToHeadOp: (sha: string) => Promise<void>;
  /** 改写 HEAD 提交信息 */
  amendMessageOp: (sha: string) => Promise<void>;
  /** 以指定提交为「坏」开始二分查找 */
  bisectStartOp: (badSha: string) => Promise<void>;
  /** 把当前分支重置到指定提交（soft/mixed/hard） */
  resetToOp: (sha: string, mode: ResetMode) => Promise<void>;
  /** bisect 标记：不带 rev = 当前检出；带 rev = 标记历史提交 */
  bisectMarkOp: (term: BisectTerm, rev?: string) => Promise<void>;
  /** 结束二分并回到原分支 */
  bisectResetOp: () => Promise<void>;
  continueOp: () => Promise<void>;
  skipOp: () => Promise<void>;
  abortOp: () => Promise<void>;

  lastCommitMessage: () => Promise<string>;
  /** 最近若干条提交信息（提交面板的「最近消息」下拉用） */
  lastCommitMessages: () => Promise<string[]>;
  doCommit: (opts: CommitOptions) => Promise<boolean>;
  setBottomPanel: (p: BottomPanel) => void;

  createBranchOp: (name: string) => Promise<void>;
  /** 在指定提交上创建分支（不切换工作区） */
  createBranchAtOp: (name: string, sha: string) => Promise<void>;
  switchBranchOp: (name: string) => Promise<void>;
  /** 重命名本地分支（git branch -m） */
  renameBranchOp: (oldName: string, newName: string) => Promise<void>;
  /** 设置/停止跟踪上游 */
  setUpstreamOp: (branch: string, upstream: string) => Promise<void>;
  unsetUpstreamOp: (branch: string) => Promise<void>;
  deleteBranchOp: (name: string) => Promise<void>;
  mergeBranchOp: (name: string, squash?: boolean) => Promise<void>;
  rebaseOntoOp: (name: string) => Promise<void>;

  stashSaveOp: (message: string, paths?: string[]) => Promise<void>;
  stashApplyOp: (ref: string, drop: boolean) => Promise<void>;
  stashDropOp: (ref: string) => Promise<void>;

  /** 预览并清理未跟踪文件（先 dry-run 列清单，确认后 git clean -fd） */
  cleanUntrackedOp: () => Promise<void>;
  /** 读取 HEAD reflog（RefsPanel 的 Reflog 区块） */
  loadReflog: () => Promise<void>;

  createTagOp: (name: string, message: string, at?: string) => Promise<void>;
  deleteTagOp: (name: string) => Promise<void>;

  restoreBackupOp: (sha: string) => Promise<void>;

  setRemote: (name: string) => void;
  fetchOp: () => Promise<void>;
  pullOp: (strategy: 'ff-only' | 'rebase' | 'merge') => Promise<void>;
  pushOp: (force: boolean) => Promise<void>;
  /** 删除远端分支（push :refs/heads/<name>），本地分支不受影响 */
  deleteRemoteBranchOp: (remote: string, branch: string) => Promise<void>;
}

const EMPTY_REPO_STATE = {
  status: null,
  refs: [] as RefEntry[],
  commits: [] as Commit[],
  graph: [] as GraphRow[],
  stashes: [] as StashEntry[],
  backups: [] as BackupEntry[],
  graphPicked: null as GraphPicked,
  reflog: [] as ReflogEntry[],
  bisecting: false,
  bisectInfo: null as string | null,
  ongoing: null,
  remotes: [] as RemoteInfo[],
  remote: 'origin',
  selectedSha: null,
  commitFiles: [] as CommitFile[],
  commitBody: '',
  logScope: 'local' as LogScope,
  logQuery: null,
  logLimit: LOG_PAGE,
  pickedPaths: [] as string[],
  appearance: loadAppearance(),
  fileSort: loadFileSort(),
  settingsOpen: false,
  fileAnchor: null,
  wordDiff: localStorage.getItem('gitdesk.wordDiff') !== '0',
  diffFlags: loadDiffFlags(),
  compareInfo: null,
  credRequest: null,
  stagedStat: null,
  commitTabs: [] as CommitTab[],
  fileTab: 'worktree' as FileTabKey,
  diffModal: false,
  target: null,
  worktreePatches: [] as FilePatch[],
  stagedPatches: [] as FilePatch[],
  side: 'worktree' as Side,
  patches: [] as FilePatch[],
  selection: new Set<string>(),
  conflictSides: null,
  decisions: {} as Record<number, Decision>,
  diffLoading: false,
};

/* --------------------------------------------------------------- 凭据请求 */

/** 认证失败后要重试的那个动作（存在闭包里，不进 state 免得被序列化/比对） */
let pendingRetry: (() => Promise<void>) | null = null;

/* --------------------------------------------------------------- 文件监听 */

let unlistenChanged: UnlistenFn | null = null;
let watchTimer: ReturnType<typeof setTimeout> | null = null;
/** refreshRepoBranches 的节流时间戳：左栏分支名不必每次 refresh 都重读 */
let lastBranchesAt = 0;
/** 当前是主窗口还是历史窗口（见 app/windows.ts） */
const KIND = windowKind();
/**
 * 主窗口里排队着要给历史窗口看的提交 / stash。
 * 历史窗口刚开出来时还没挂上监听，直接发会丢；先存着，等它加载完仓库广播 EV_HISTORY_READY 再补发。
 */
let pendingHistorySelect: HistorySelectEvent | null = null;

/**
 * 主窗口没有提交图：想看某个提交 / stash 时转给历史窗口。
 * 历史窗口没开就先开。事件先发一次（窗口已经开着时直接生效），同时排一下队：
 * 窗口是新开的话，等它说「好了」再补发。几秒钟后清掉，免得下次开窗口时翻出旧账。
 */
async function sendToHistory(payload: HistorySelectEvent): Promise<void> {
  const name = useStore.getState().repo?.name ?? '';
  pendingHistorySelect = payload;
  setTimeout(() => {
    if (pendingHistorySelect === payload) pendingHistorySelect = null;
  }, 4000);
  await openHistoryWindow(`历史 — ${name}`);
  await broadcast(EV_HISTORY_SELECT, payload);
}

/** 开始监听仓库：磁盘一变就让 UI 自己跟上，不用手动 F5 */
async function startWatch(path: string): Promise<void> {
  // Rust 里只有一份文件监听，由主窗口负责启动/停止；
  // 历史窗口只接收它广播出来的变更通知，不去碰那份监听
  if (KIND === 'workbench') {
    try {
      await invoke('watch_repo', { path });
    } catch {
      return; // 监听失败不影响正常使用
    }
  }
  if (unlistenChanged) return;
  unlistenChanged = await listen<{ scope?: string }>('repo://changed', (ev) => {
    // 我们自己刚跑过写命令，那边的 reload 会负责刷新
    if (watcherSuppressed()) return;
    const scope = ev.payload?.scope ?? 'worktree';
    if (watchTimer) clearTimeout(watchTimer);
    watchTimer = setTimeout(() => {
      const st = useStore.getState();
      if (!st.repo) return;
      // .git 内部变了（切分支/提交/合并）→ 全量刷；只是工作区文件改了 → 轻量刷
      if (scope === 'git') void st.refresh();
      else void st.refreshLight();
    }, 250);
  });
}

function stopWatch(): void {
  if (watchTimer) {
    clearTimeout(watchTimer);
    watchTimer = null;
  }
  if (KIND === 'workbench') void invoke('unwatch_repo').catch(() => {});
}

export const useStore = create<AppStore>()((set, get) => {
  // 启动时把持久化的 diff 选项同步给 ops 层的模块级变量
  setDiffFlags(EMPTY_REPO_STATE.diffFlags);

  function getRepoPath(): string {
    const repo = get().repo;
    if (!repo) throw new Error('没有打开仓库');
    return repo.path;
  }

  /** 带排除项取日志；排除项引用失效时清空重试一次（自愈） */
  /** 取日志；失败就把过滤条件退回默认（只看当前分支）再试一次 */
  async function fetchLogSafe(
    repoPath: string,
    limit: number,
    scope: LogScope,
    picked: GraphPicked,
  ): Promise<Commit[]> {
    try {
      return await getLog(repoPath, limit, scope, picked);
    } catch (e) {
      if (picked === 'all') throw e;
      saveGraphPicked(repoPath, null);
      set({ graphPicked: null });
      return getLog(repoPath, limit, scope, null);
    }
  }

  /** 统一的写操作包装：backup → 执行 → 刷新 → 重载当前 diff */
  async function mutate(label: string, backup: boolean, fn: () => Promise<void>): Promise<boolean> {
    const repo = get().repo;
    if (!repo) return false;
    set({ busy: label, error: null });
    // 整个写操作期间（含 backup 与后续刷新）文件监听保持安静，
    // 避免长命令（rebase/钩子）执行中的 .git 写入触发并发 refresh
    beginWriteWindow();
    try {
      if (backup) await createBackup(repo.path, label);
      await fn();
      await reload();
      // 成功反馈：写操作完成发一句 toast（错误仍走红色错误条，不在这里混）
      toast(`${label} — 完成`);
      return true;
    } catch (e) {
      if (!(e instanceof OpCancelled)) {
        set({ error: errMsg(e) });
        // 失败的写操作可能已经改了一半（比如分支切过去了、但后面的步骤失败）。
        // 监听在整个操作期间是静默的，不主动重读的话界面会停在旧状态，
        // 看起来就像「没切成、文件不见了」。拣选/合并遇到冲突时早就是这么做的，这里对所有写操作兜底。
        await get().refresh({ force: true });
      }
      return false;
    } finally {
      endWriteWindow();
      set({ busy: null });
    }
  }

  /**
   * 切换分支的统一流程（切本地分支、检出远程分支共用）。
   *
   * 先直接切：git 会带着未跟踪的新文件和不相干的本地改动一起走，不用打扰用户。
   * 只有 git 明确拒绝时才处理，原因和对策都在 git/switchPolicy.ts 里：
   * - 本地改动会被覆盖 → 问一句，同意才 stash（含未跟踪）→ 切换 → pop
   * - 未跟踪的新文件会被目标分支的同名文件覆盖 → 不自动处理，说清楚是哪个文件挡住了
   */
  async function checkoutWithGuard(
    label: string,
    attempt: () => Promise<GitLikeResult>,
  ): Promise<void> {
    await mutate(label, false, async () => {
      const path = getRepoPath();
      const plan = planAfterSwitchAttempt(await attempt());
      if (plan.kind === 'done') return;
      if (plan.kind === 'error') throw new Error(plan.detail);
      if (plan.kind === 'blocked') throw new Error(blockedByUntrackedMessage(plan.files, ''));

      const ok = await confirmBox({
        title: `${label}？`,
        body: stashConfirmBody(plan.files, ''),
        okText: '暂存并切换',
      });
      if (!ok) throw new OpCancelled();

      const st = await saveStash(path, `${label}前自动保存`);
      if (st.code !== 0) {
        throw new Error(st.stderr.trim() || st.stdout.trim() || '自动 stash 失败，没有切换');
      }
      // git 刚拒绝过，理论上一定有东西可存；万一没有，后面就不能去 pop 别的 stash
      const stashed = stashCreated(st);

      const sw = await attempt();
      if (sw.code !== 0) {
        // 切换失败要把 stash 还回来，不然用户的改动"消失"了
        if (stashed) {
          const back = await applyStash(path, 'stash@{0}', true);
          if (back.code !== 0) {
            throw new Error(
              `${sw.stderr.trim() || '切换失败'}\n\n你的改动没有丢，还在 stash@{0} 里（自动恢复失败：${back.stderr.trim() || back.stdout.trim()}）`,
            );
          }
        }
        throw new Error(`${sw.stderr.trim() || '切换失败'}（改动已恢复到工作区）`);
      }
      if (!stashed) return;

      // pop：放得回就顺便把这条 stash 丢掉，不再像以前那样每切一次留一条；
      // 有冲突时 git 自己会保留 stash，这里只负责把情况说清楚
      const back = await applyStash(path, 'stash@{0}', true);
      if (back.code !== 0) {
        throw new Error(
          restoreFailedMessage('stash@{0}', back.stderr.trim() || back.stdout.trim()),
        );
      }
    });
  }

  /** 刷新数据并尽量保持当前 diff 视角 */
  async function reload(): Promise<void> {
    await get().refresh({ force: true });
    const target = get().target;
    if (!target || target.kind === 'commit') return;

    if (get().conflictSides) {
      // 冲突文件：重新读冲突段
      try {
        const sides = await loadConflictSides(getRepoPath(), target.path);
        set({ conflictSides: sides });
        if (!sides.hasMarkers) set({ decisions: {} });
      } catch {
        set({ conflictSides: null });
      }
      return;
    }

    const entry = get().status?.entries.find((e) => e.path === target.path);
    if (!entry) {
      set({ target: null, patches: [], worktreePatches: [], stagedPatches: [] });
      return;
    }
    await loadFileDiff(entry, false);
  }

  /** 打开/激活一个页签（commit 或 stash），并加载它的文件列表与首个文件 diff */
  async function activateTab(tab: CommitTab): Promise<void> {
    const repo = get().repo;
    if (!repo) return;
    const tabs = get().commitTabs.some((t) => t.key === tab.key)
      ? get().commitTabs
      : [...get().commitTabs, tab].slice(-8);

    set({
      commitTabs: tabs,
      fileTab: tab.key,
      selectedSha: tab.kind === 'commit' ? tab.key : get().selectedSha,
      commitFiles: [],
      target: null,
      conflictSides: null,
      worktreePatches: [],
      stagedPatches: [],
      patches: [],
      selection: new Set<string>(),
      diffLoading: true,
    });

    try {
      if (tab.kind === 'compare') {
        const a = tab.a ?? '';
        const b = tab.b ?? '';
        const res = await compareFiles(repo.path, a, b);
        const stat = await compareStat(repo.path, res.aSha, res.bSha);
        set({
          commitFiles: res.files,
          commitBody: '',
          compareInfo: {
            aSha: res.aSha,
            bSha: res.bSha,
            commitCount: res.commitCount,
            insertions: stat.insertions,
            deletions: stat.deletions,
          },
        });
        if (res.files.length > 0) {
          const first = res.files[0];
          const patches = await compareFileDiff(repo.path, res.aSha, res.bSha, first.path);
          set({
            patches,
            worktreePatches: patches,
            stagedPatches: [],
            side: 'worktree',
            target: { kind: 'compare', a: res.aSha, b: res.bSha, path: first.path },
          });
        }
        return;
      }

      // 提交页签顺便取一次正文（%B），放在这里是为了和文件列表并发
      const [files, body] = await Promise.all([
        tab.kind === 'stash'
          ? stashFiles(repo.path, stashRefOfKey(tab.key))
          : getCommitFiles(repo.path, tab.key),
        tab.kind === 'commit' ? getCommitBody(repo.path, tab.key) : Promise.resolve(''),
      ]);
      set({ commitFiles: files, commitBody: body, compareInfo: null });
      if (files.length > 0) {
        const first = files[0];
        const patches =
          tab.kind === 'stash'
            ? await stashFileDiff(repo.path, stashRefOfKey(tab.key), first.path)
            : await getCommitDiff(repo.path, tab.key, first.path);
        set({
          patches,
          worktreePatches: patches,
          stagedPatches: [],
          side: 'worktree',
          target:
            tab.kind === 'stash'
              ? { kind: 'stash', ref: stashRefOfKey(tab.key), path: first.path }
              : { kind: 'commit', sha: tab.key, path: first.path },
        });
      }
    } catch (e) {
      set({ error: errMsg(e) });
    } finally {
      set({ diffLoading: false });
    }
  }

  async function loadFileDiff(entry: StatusEntry, resetSide: boolean): Promise<void> {
    const repoPath = getRepoPath();
    const prevSide = get().side;
    set({ diffLoading: true, selection: new Set<string>() });
    try {
      const [worktree, staged] = await Promise.all([
        entry.kind === 'untracked'
          ? getUntrackedDiff(repoPath, entry.path)
          : hasWorktree(entry)
            ? getWorktreeDiff(repoPath, entry.path, false)
            : Promise.resolve([] as FilePatch[]),
        hasStaged(entry) ? getWorktreeDiff(repoPath, entry.path, true) : Promise.resolve([]),
      ]);

      const side = resetSide
        ? pickSide(worktree, staged)
        : prevSide === 'staged' && staged.length > 0
          ? 'staged'
          : prevSide === 'worktree' && worktree.length > 0
            ? 'worktree'
            : pickSide(worktree, staged);

      set({
        worktreePatches: worktree,
        stagedPatches: staged,
        side,
        patches: side === 'staged' ? staged : worktree,
        target: { kind: 'file', path: entry.path },
        conflictSides: null,
      });
    } catch (e) {
      set({ error: errMsg(e) });
    } finally {
      set({ diffLoading: false });
    }
  }

  return {
    booted: false,
    git: null,
    busy: null,
    error: null,
    repo: null,
    recent: loadRecent(),
    repoBranches: {},
    ...EMPTY_REPO_STATE,
    bottomPanel: 'none',
    theme: loadTheme(),
    quickSwitch: false,
    settingsOpen: false,
    cloneOpen: false,

    setQuickSwitch(v) {
      set({ quickSwitch: v });
    },

    setSettingsOpen(v) {
      set({ settingsOpen: v });
    },

    setCloneOpen(v) {
      set({ cloneOpen: v });
    },

    async boot() {
      if (get().booted) return;
      set({ booted: true });
      applyTheme(get().theme);
      void syncWindowTheme(get().theme);
      watchSystemTheme(() => {
        if (get().theme === 'system') {
          applyTheme('system');
          void syncWindowTheme('system');
        }
      });
      // 主题 / 外观在另一个窗口里改了，这边跟着走（广播也会发给自己，重复应用是幂等的）
      onBroadcast<SettingsEvent>(EV_SETTINGS, (s) => {
        if (s.theme) {
          applyTheme(s.theme);
          set({ theme: s.theme });
          void syncWindowTheme(s.theme);
        }
        if (s.appearance) {
          applyAppearance(s.appearance);
          set({ appearance: s.appearance });
        }
      });
      // 主窗口有没有回话。回过话（哪怕是「没开仓库」）就不再走兜底
      let mainAnswered = false;
      if (KIND === 'workbench') {
        // 历史窗口启动时会来要当前仓库
        onBroadcast(
          EV_NEED_REPO,
          () => void broadcast(EV_REPO, { path: get().repo?.path ?? null }),
        );
        // 历史窗口加载好了：有排队着的「看这个提交 / stash」现在补发
        onBroadcast(EV_HISTORY_READY, () => {
          if (!pendingHistorySelect) return;
          const payload = pendingHistorySelect;
          pendingHistorySelect = null;
          void broadcast(EV_HISTORY_SELECT, payload);
        });
      } else {
        // 历史窗口不自己挑仓库：主窗口开哪个就看哪个
        onBroadcast<RepoEvent>(EV_REPO, ({ path }) => {
          mainAnswered = true;
          if (path === (get().repo?.path ?? null)) return;
          if (path) void get().openPath(path);
          else get().closeRepo();
        });
      }
      try {
        const info = await probeGit();
        set({ git: info });
        if (!info.found) {
          set({ error: '未找到 git。请安装 Git for Windows，并确认 git 在 PATH 中。' });
          return;
        }
        if (KIND === 'history') {
          // 先向主窗口要。主窗口不在这台页面上（比如单独打开这个页面调试）才看最近打开的
          void broadcast(EV_NEED_REPO);
          await new Promise((resolve) => setTimeout(resolve, 600));
          if (!mainAnswered && !get().repo) {
            const first = get().recent[0]?.path;
            if (first) await get().openPath(first);
          }
          return;
        }
        const cliRepo = await invoke<string | null>('startup_repo').catch(() => null);
        const first = get().recent[0]?.path;
        const initial = cliRepo ?? first ?? null;
        if (initial) await get().openPath(initial);
      } catch (e) {
        set({ error: `初始化失败：${errMsg(e)}` });
      }
    },

    async pickRepo() {
      try {
        const dir = await openDirDialog({
          directory: true,
          multiple: false,
          title: '选择 Git 仓库目录',
        });
        if (typeof dir === 'string' && dir.length > 0) await get().openPath(dir);
      } catch (e) {
        set({ error: errMsg(e) });
      }
    },

    async openPath(path) {
      set({ busy: '打开仓库…', error: null, ...EMPTY_REPO_STATE });
      try {
        const repo = await openRepo(path);
        const recent = [
          { path: repo.path, name: repo.name, openedAt: Date.now() },
          ...get().recent.filter((r) => r.path !== repo.path),
        ].slice(0, MAX_RECENT);
        saveRecent(recent);
        set({ repo, recent, bottomPanel: 'none', graphPicked: loadGraphPicked(repo.path) });
        if (KIND === 'workbench') {
          void broadcast(EV_REPO, { path: repo.path });
        } else {
          void setWindowTitle(`历史 — ${repo.name}`);
        }
        await startWatch(repo.path);
        await get().refresh();
        // 刚打开的仓库立刻读一次当前分支（左栏显示 name (branch)）
        lastBranchesAt = Date.now();
        void get().refreshRepoBranches();
      } catch (e) {
        set({ error: errMsg(e), repo: null });
      } finally {
        set({ busy: null });
      }
    },

    closeRepo() {
      stopWatch();
      set({ repo: null, ...EMPTY_REPO_STATE, bottomPanel: 'none' });
      if (KIND === 'workbench') void broadcast(EV_REPO, { path: null });
    },

    removeRecent(path) {
      const recent = get().recent.filter((r) => r.path !== path);
      saveRecent(recent);
      set({ recent });
    },

    /** 逐个仓库读当前分支：`name (branch)` 这样显示才像 SmartGit */
    async refreshRepoBranches() {
      const list = get().recent.slice(0, 12);
      const entries = await Promise.all(
        list.map(async (r) => {
          const res = await runGit(['rev-parse', '--abbrev-ref', 'HEAD'], {
            cwd: r.path,
            quiet: true,
            timeoutMs: 8000,
          });
          if (res.code !== 0) return null;
          const head = res.stdout.trim();
          return [r.path, head && head !== 'HEAD' ? head : 'detached'] as const;
        }),
      );
      const map: Record<string, string> = {};
      for (const e of entries) if (e) map[e[0]] = e[1];
      set({ repoBranches: map });
    },

    /** 勾/取消一个 ref 参与提交图；排除列表按仓库持久化，立即重拉日志 */
    async showAllGraphRefs() {
      const repo = get().repo;
      if (!repo) return;
      saveGraphPicked(repo.path, 'all');
      set({ graphPicked: 'all' });
      await get().refreshLog();
    },

    async showOnlyCurrentGraphRef() {
      const repo = get().repo;
      if (!repo) return;
      saveGraphPicked(repo.path, null);
      set({ graphPicked: null });
      await get().refreshLog();
    },

    async toggleGraphRef(fullName) {
      const repo = get().repo;
      if (!repo) return;
      // 当前分支不允许被排除
      if (fullName === currentRefOf(get().status?.branch.head ?? null)) return;
      const allNames = get().refs.map((r) => r.fullName);
      const next = togglePicked(get().graphPicked, fullName, allNames);
      saveGraphPicked(repo.path, next);
      set({ graphPicked: next });
      await get().refreshLog();
    },

    /** 读取 HEAD reflog（Reflog 区块展开或手动刷新时调用） */
    async loadReflog() {
      const repo = get().repo;
      if (!repo) return;
      try {
        const entries = await getReflog(repo.path);
        set({ reflog: entries });
      } catch {
        /* reflog 读取失败不打扰主流程 */
      }
    },

    async refresh(opts?: { force?: boolean }) {
      const repo = get().repo;
      if (!repo) return;
      // 写操作进行期间，文件监听/手动触发的刷新直接让路。
      // 注意判断依据是写窗口计数而不是 busy 字符串——初次加载（busy=打开仓库…）
      // 和操作内部的刷新必须照常执行，只有 mutate 内部的 reload 用 force 穿透。
      if (!opts?.force && isWriteInFlight()) return;
      set({ busy: '刷新…', error: null });
      try {
        const search = get().logQuery;
        const searchActive = !!(search && search.text.trim());

        // 先拿 status：排除列表要用「最新的当前分支」来裁剪，
        // 否则切分支后会读到旧的 head，把新分支自己继续排除（历史空白）。
        const [status, refs, stashes, backups, ongoing, remotes, stat, bisecting] =
          await Promise.all([
            getStatus(repo.path),
            getRefs(repo.path),
            listStashes(repo.path),
            listBackups(repo.path),
            getOngoingOperation(repo.path),
            listRemotes(repo.path),
            runGit(['diff', '--cached', '--shortstat'], {
              cwd: repo.path,
              quiet: true,
              timeoutMs: 30_000,
            }),
            isBisecting(repo.path),
          ]);
        set({ status });
        // 主窗口没有提交图，不拉日志（每次保存文件触发的刷新都少跑一次 git log）；
        // 搜索不受图过滤影响（找提交是全库找的）；只有常规日志按勾选裁剪
        const commits =
          KIND === 'workbench'
            ? get().commits
            : searchActive
              ? await searchLog(
                  repo.path,
                  get().logLimit,
                  search,
                  get().logScope,
                  get().graphPicked,
                )
              : await fetchLogSafe(repo.path, get().logLimit, get().logScope, get().graphPicked);
        const statText = stat.stdout.trim();
        const statFiles = /(\d+) file/.exec(statText);
        const statIns = /(\d+) insertion/.exec(statText);
        const statDel = /(\d+) deletion/.exec(statText);
        set({
          stagedStat: {
            files: statFiles ? Number(statFiles[1]) : 0,
            insertions: statIns ? Number(statIns[1]) : 0,
            deletions: statDel ? Number(statDel[1]) : 0,
          },
        });
        const remote =
          remotes.find((r) => r.name === get().remote)?.name ??
          remotes.find((r) => r.name === 'origin')?.name ??
          remotes[0]?.name ??
          'origin';
        set({
          status,
          commits,
          refs,
          stashes,
          backups,
          ongoing,
          remotes,
          remote,
          graph: KIND === 'workbench' ? get().graph : layoutGraph(commits),
          // 二分结束后清掉横幅上的状态信息
          ...(bisecting ? {} : { bisectInfo: null }),
        });
        set({ bisecting });

        const current = get().selectedSha;
        if (!current || !commits.some((c) => c.sha === current)) {
          set({ selectedSha: commits[0]?.sha ?? null });
        }

        // 勾选的文件可能已经被暂存/删除，裁掉不存在的
        const picked = get().pickedPaths.filter((p) => status.entries.some((e) => e.path === p));
        if (picked.length !== get().pickedPaths.length) set({ pickedPaths: picked });

        // 页签合法性：已消失的提交要清理掉
        const tabs = get().commitTabs.filter((t) =>
          t.kind === 'stash'
            ? stashes.some((s) => `stash:${s.ref}` === t.key)
            : t.kind === 'compare'
              ? true
              : commits.some((c) => c.sha === t.key),
        );
        let tab = get().fileTab;
        if (tab !== 'worktree' && !tabs.some((t) => t.key === tab)) tab = 'worktree';
        if (tabs.length !== get().commitTabs.length || tab !== get().fileTab) {
          set({ commitTabs: tabs, fileTab: tab });
        }

        // 工作区页签：默认选中第一个改动，打开就能看到在改什么
        if (tab === 'worktree' && get().target === null) {
          if (status.entries.length > 0) await get().showChange(status.entries[0]);
          else set({ selectedSha: get().selectedSha ?? commits[0]?.sha ?? null });
        }
      } catch (e) {
        set({ error: errMsg(e) });
      } finally {
        set({ busy: null });
      }
      // 左栏「name (branch)」显示：仓库列表的分支名会随切分支变化，节流重读
      if (Date.now() - lastBranchesAt > 15_000) {
        lastBranchesAt = Date.now();
        void get().refreshRepoBranches();
      }
    },

    /**
     * 只刷新提交历史。翻页、搜索、切范围只需要 log + graph，
     * 不必重跑 status/refs/stash/backup/remotes 那一套（大仓库上 status 本身就不便宜）。
     */
    async refreshLog() {
      const repo = get().repo;
      if (!repo) return;
      if (isWriteInFlight()) return;
      set({ busy: '刷新…', error: null });
      try {
        // 勾选框变化后走这里：先取最新 status，才能知道「当前分支」是谁
        try {
          const fresh = await getStatus(repo.path);
          set({ status: fresh });
        } catch {
          /* 取不到就沿用旧值，总比不刷新好 */
        }
        const search = get().logQuery;
        const picked = get().graphPicked;
        const commits =
          search && search.text.trim()
            ? await searchLog(repo.path, get().logLimit, search, get().logScope, picked)
            : await fetchLogSafe(repo.path, get().logLimit, get().logScope, picked);

        const current = get().selectedSha;
        set({ commits, graph: layoutGraph(commits) });
        if (!current || !commits.some((c) => c.sha === current)) {
          set({ selectedSha: commits[0]?.sha ?? null });
        }

        // 页签合法性：已消失的提交要清理掉（stash 页签沿用当前 stashes 状态判断）
        const stashes = get().stashes;
        const tabs = get().commitTabs.filter((t) =>
          t.kind === 'stash'
            ? stashes.some((s) => `stash:${s.ref}` === t.key)
            : t.kind === 'compare'
              ? true
              : commits.some((c) => c.sha === t.key),
        );
        let tab = get().fileTab;
        if (tab !== 'worktree' && !tabs.some((t) => t.key === tab)) tab = 'worktree';
        if (tabs.length !== get().commitTabs.length || tab !== get().fileTab) {
          set({ commitTabs: tabs, fileTab: tab });
        }
      } catch (e) {
        set({ error: errMsg(e) });
      } finally {
        set({ busy: null });
      }
    },

    /** 只刷变更与引用：文件监听触发时用，不重拉日志、不动当前 diff */
    async refreshLight() {
      const repo = get().repo;
      if (!repo) return;
      if (get().busy) return; // 别打断正在进行的操作
      try {
        const [status, refs] = await Promise.all([getStatus(repo.path), getRefs(repo.path)]);
        set({ status, refs });
        const t = get().target;
        if (t && t.kind === 'file' && !status.entries.some((e) => e.path === t.path)) {
          set({ target: null, patches: [], worktreePatches: [], stagedPatches: [] });
        }
      } catch {
        /* 文件正在被写时 status 可能瞬时失败，忽略 */
      }
    },

    clearError() {
      set({ error: null });
    },

    setLogQuery(mode, text) {
      // 换搜索条件就回到第一页
      set({ logQuery: text.trim() ? { mode, text } : null, logLimit: LOG_PAGE });
      void get().refreshLog();
    },

    clearLogQuery() {
      set({ logQuery: null, logLimit: LOG_PAGE });
      void get().refreshLog();
    },

    pickFile(path, mode, order) {
      const cur = new Set(get().pickedPaths);
      const anchor = get().fileAnchor ?? path;
      if (mode === 'single') {
        cur.clear();
        cur.add(path);
      } else if (mode === 'toggle') {
        if (cur.has(path)) cur.delete(path);
        else cur.add(path);
      } else {
        const list = order ?? [];
        const i = list.indexOf(anchor);
        const j = list.indexOf(path);
        if (i >= 0 && j >= 0) {
          const [lo, hi] = i <= j ? [i, j] : [j, i];
          for (let k = lo; k <= hi; k++) cur.add(list[k]);
        } else {
          cur.add(path);
        }
      }
      // 顺序按列表顺序保存，操作日志/命令里的路径顺序更稳定
      const next = order ? order.filter((p) => cur.has(p)) : [...cur];
      set({
        pickedPaths: next,
        fileAnchor: mode === 'range' ? (get().fileAnchor ?? path) : path,
      });
    },

    selectAllFiles() {
      const entries = get().status?.entries ?? [];
      if (entries.length === 0) return;
      const paths = entries.map((e) => e.path);
      set({ pickedPaths: paths, fileAnchor: paths[0] ?? null });
    },

    clearPicked() {
      set({ pickedPaths: [], fileAnchor: null });
    },

    setFileSortMode(mode) {
      const next = nextSort(get().fileSort ?? FILE_SORT_DEFAULT, mode);
      saveFileSort(next);
      set({ fileSort: normalizeSort(next) });
    },

    setAppearance(patch) {
      const next = normalizeAppearance({ ...get().appearance, ...patch });
      saveAppearance(next);
      applyAppearance(next);
      set({ appearance: next });
      void broadcast(EV_SETTINGS, { appearance: next });
    },

    resetAppearance() {
      get().setAppearance({ ...normalizeAppearance(null) });
    },

    async stagePicked() {
      const status = get().status;
      const paths = get().pickedPaths.filter((p) => {
        const e = status?.entries.find((x) => x.path === p);
        if (!e) return false;
        return e.kind === 'untracked' || e.worktree !== '.';
      });
      if (paths.length === 0) return;
      await mutate(`暂存 ${paths.length} 个文件`, false, () => stagePaths(getRepoPath(), paths));
    },

    async unstagePicked() {
      const status = get().status;
      const paths = get().pickedPaths.filter((p) => {
        const e = status?.entries.find((x) => x.path === p);
        return !!e && e.kind !== 'untracked' && e.index !== '.';
      });
      if (paths.length === 0) return;
      await mutate(`取消暂存 ${paths.length} 个文件`, false, () =>
        unstagePaths(getRepoPath(), paths),
      );
    },

    /** 丢弃勾选文件的工作区改动：未跟踪的删除、已跟踪的 restore（一次确认，批量执行） */
    async discardPicked() {
      const status = get().status;
      const paths = get().pickedPaths.filter((p) => {
        const e = status?.entries.find((x) => x.path === p);
        return !!e && (e.kind === 'untracked' || e.worktree !== '.');
      });
      if (paths.length === 0) return;
      const ok = await confirmBox({
        title: `丢弃 ${paths.length} 个文件的改动？`,
        body: `${paths.slice(0, 10).join('\n')}${paths.length > 10 ? `\n… 共 ${paths.length} 个` : ''}\n\n未跟踪的文件会被直接删除，已跟踪的改动从工作区移除（暂存区内容保留）。操作前会自动创建备份。`,
        okText: '丢弃',
        danger: true,
      });
      if (!ok) return;
      await mutate(`丢弃 ${paths.length} 个文件`, true, async () => {
        for (const p of paths) {
          const e = get().status?.entries.find((x) => x.path === p);
          await discardFileChanges(getRepoPath(), p, e?.kind === 'untracked');
        }
      });
    },

    toggleWordDiff() {
      const next = !get().wordDiff;
      localStorage.setItem('gitdesk.wordDiff', next ? '1' : '0');
      set({ wordDiff: next });
    },

    /** 改 diff 选项后要重拉当前文件的 diff（命令行参数变了，结果不同） */
    async setDiffFlag(key: keyof DiffFlags, value: boolean): Promise<void> {
      const next = { ...get().diffFlags, [key]: value };
      try {
        localStorage.setItem(DIFF_FLAGS_KEY, JSON.stringify(next));
      } catch {
        /* 忽略配额错误 */
      }
      set({ diffFlags: next });
      setDiffFlags(next);
      // wordWrap 纯 CSS，不用重新跑 git
      if (key === 'wordWrap') return;
      const repo = get().repo;
      const target = get().target;
      if (!repo || !target || get().conflictSides) return;
      if (target.kind === 'file') {
        const entry = get().status?.entries.find((e) => e.path === target.path);
        if (entry) await loadFileDiff(entry, false);
        return;
      }
      // commit / stash / compare 页签：重取当前文件的 diff
      await get().showTabFile({ path: target.path, status: 'M' });
    },

    /** 加载下一页：加大深度后整段重取（几千行的解析是毫秒级，比增量拼接更不容易错） */
    async loadMoreLog() {
      set({ logLimit: get().logLimit + LOG_PAGE });
      await get().refreshLog();
    },

    async openCommit(sha) {
      // 主窗口没有提交图：转到历史窗口去看
      if (KIND === 'workbench') return sendToHistory({ sha });
      const commit = get().commits.find((c) => c.sha === sha);
      await activateTab({
        kind: 'commit',
        key: sha,
        label: `提交 ${sha.slice(0, 7)}`,
        subject: commit?.subject ?? sha.slice(0, 8),
      });
    },

    async openCompare(a, b) {
      const repo = get().repo;
      if (!repo) return;
      // 先校验，避免用户看到空标签页却不知道错在哪
      const [aSha, bSha] = await Promise.all([resolveRev(repo.path, a), resolveRev(repo.path, b)]);
      if (!aSha || !bSha) {
        set({ error: !aSha ? `无法解析左侧版本：${a}` : `无法解析右侧版本：${b}` });
        return;
      }
      const short = (s: string) => s.slice(0, 7);
      await activateTab({
        kind: 'compare',
        key: `compare:${aSha}...${bSha}`,
        label: `${short(aSha)} ↔ ${short(bSha)}`,
        subject: `${a} ↔ ${b}`,
        a,
        b,
      });
    },

    async openStash(ref) {
      if (KIND === 'workbench') return sendToHistory({ stash: ref });
      const entry = get().stashes.find((s) => s.ref === ref);
      await activateTab({
        kind: 'stash',
        key: `stash:${ref}`,
        label: ref,
        subject: entry?.subject ?? ref,
      });
    },

    async closeCommitTab(key) {
      const tabs = get().commitTabs.filter((t) => t.key !== key);
      const wasActive = get().fileTab === key;
      set({ commitTabs: tabs });
      if (!wasActive) return;
      const next = tabs[tabs.length - 1];
      if (next) await get().setFileTab(next.key);
      else await get().setFileTab('worktree');
    },

    async setFileTab(key) {
      if (key === 'worktree') {
        set({ fileTab: 'worktree' });
        const entry = get().status?.entries[0];
        if (entry) await get().showChange(entry);
        else
          set({
            target: null,
            patches: [],
            worktreePatches: [],
            stagedPatches: [],
            conflictSides: null,
            selection: new Set<string>(),
          });
        return;
      }
      const tab = get().commitTabs.find((t) => t.key === key);
      if (!tab) return;
      if (tab.kind === 'stash') await get().openStash(stashRefOfKey(key));
      else if (tab.kind === 'compare') await get().openCompare(tab.a ?? '', tab.b ?? '');
      else await get().openCommit(key);
    },

    setLogScope(scope) {
      set({ logScope: scope });
      void get().refreshLog();
    },

    openDiffModal() {
      if (get().target) set({ diffModal: true });
    },

    closeDiffModal() {
      set({ diffModal: false });
    },

    setTheme(theme) {
      set({ theme });
      applyTheme(theme);
      void syncWindowTheme(theme);
      void broadcast(EV_SETTINGS, { theme });
    },

    async showTabFile(file) {
      const repo = get().repo;
      if (!repo) return;
      const tab = get().commitTabs.find((t) => t.key === get().fileTab);
      if (!tab) return;
      const isStash = tab.kind === 'stash';
      const isCompare = tab.kind === 'compare';
      const ref = stashRefOfKey(tab.key);
      const cmp = get().compareInfo;
      if (isCompare && !cmp) return;
      set({
        target: isStash
          ? { kind: 'stash', ref, path: file.path }
          : isCompare
            ? { kind: 'compare', a: cmp!.aSha, b: cmp!.bSha, path: file.path }
            : { kind: 'commit', sha: tab.key, path: file.path },
        patches: [],
        worktreePatches: [],
        stagedPatches: [],
        selection: new Set<string>(),
        diffLoading: true,
      });
      try {
        const patches = isStash
          ? await stashFileDiff(repo.path, ref, file.path)
          : isCompare
            ? await compareFileDiff(repo.path, cmp!.aSha, cmp!.bSha, file.path)
            : await getCommitDiff(repo.path, tab.key, file.path);
        set({ patches, worktreePatches: patches });
      } catch (e) {
        set({ error: errMsg(e) });
      } finally {
        set({ diffLoading: false });
      }
    },

    async showChange(entry) {
      const repo = get().repo;
      if (!repo) return;
      if (get().fileTab !== 'worktree') set({ fileTab: 'worktree' });
      if (entry.kind === 'unmerged') {
        set({
          target: { kind: 'file', path: entry.path },
          conflictSides: null,
          decisions: {},
          worktreePatches: [],
          stagedPatches: [],
          patches: [],
          selection: new Set<string>(),
          diffLoading: true,
        });
        try {
          const sides = await loadConflictSides(repo.path, entry.path);
          set({ conflictSides: sides });
        } catch (e) {
          set({ error: errMsg(e) });
        } finally {
          set({ diffLoading: false });
        }
        return;
      }
      await loadFileDiff(entry, true);
    },

    setSide(side) {
      const { worktreePatches, stagedPatches } = get();
      set({
        side,
        patches: side === 'staged' ? stagedPatches : worktreePatches,
        selection: new Set<string>(),
      });
    },

    toggleKeys(keys) {
      if (keys.length === 0) return;
      const next = new Set(get().selection);
      const allIn = keys.every((k) => next.has(k));
      for (const k of keys) {
        if (allIn) next.delete(k);
        else next.add(k);
      }
      set({ selection: next });
    },

    clearSelection() {
      set({ selection: new Set<string>() });
    },

    async stageSelection() {
      const { patches, selection, side } = get();
      const { patch, count } = buildSelectedPatch(patches, selection, side);
      if (count === 0) return;
      await mutate(`暂存 ${count} 行`, false, () => applyPatchToIndex(getRepoPath(), patch, false));
    },

    async stageKeys(keys, undo) {
      const { patches, side } = get();
      if (keys.length === 0) return;
      const subset = new Set(keys);
      const { patch, count } = buildSelectedPatch(patches, subset, side);
      if (count === 0) return;
      await mutate(undo ? `取消暂存 ${count} 行` : `暂存 ${count} 行`, false, () =>
        applyPatchToIndex(getRepoPath(), patch, undo),
      );
    },

    async unstageSelection() {
      const { patches, selection, side } = get();
      const { patch, count } = buildSelectedPatch(patches, selection, side);
      if (count === 0) return;
      await mutate(`取消暂存 ${count} 行`, false, () =>
        applyPatchToIndex(getRepoPath(), patch, true),
      );
    },

    async discardSelection() {
      const { patches, selection, side } = get();
      const { patch, count } = buildSelectedPatch(patches, selection, side);
      if (count === 0) return;
      const ok = await confirmBox({
        title: `丢弃 ${count} 行改动？`,
        body: '这些改动会从工作区移除。操作前会自动创建备份（侧栏「备份」可恢复）。',
        okText: '丢弃',
        danger: true,
      });
      if (!ok) return;
      await mutate('丢弃改动', true, () => applyPatchToWorktree(getRepoPath(), patch, true));
    },

    async stageEntry(entry) {
      await mutate(`暂存 ${entry.path}`, false, () => stageFile(getRepoPath(), entry.path));
    },

    async unstageEntry(entry) {
      await mutate(`取消暂存 ${entry.path}`, false, () => unstageFile(getRepoPath(), entry.path));
    },

    async discardEntry(entry) {
      const isUntracked = entry.kind === 'untracked';
      const ok = await confirmBox({
        title: isUntracked ? `删除未跟踪文件「${entry.path}」？` : `丢弃「${entry.path}」的改动？`,
        body: isUntracked
          ? '文件会被直接删除，不进回收站。'
          : '工作区改动会丢失（暂存区内容保留）。操作前会自动创建备份。',
        okText: '丢弃',
        danger: true,
      });
      if (!ok) return;
      await mutate('丢弃文件改动', !isUntracked, () =>
        discardFileChanges(getRepoPath(), entry.path, isUntracked),
      );
    },

    /** 忽略未跟踪文件/目录（写入同目录 .gitignore），从变更列表消失且不再骚扰 */
    async ignoreEntry(entry) {
      if (entry.kind !== 'untracked') return;
      await mutate(`忽略 ${entry.path}`, false, () => ignorePath(getRepoPath(), entry.path));
    },

    async stageAllOp() {
      await mutate('暂存全部', false, () => stageAll(getRepoPath()));
    },

    async unstageAllOp() {
      await mutate('取消暂存全部', false, () => unstageAll(getRepoPath()));
    },

    setDecision(blockId, decision) {
      set({ decisions: { ...get().decisions, [blockId]: decision } });
    },

    decideAll(decision) {
      const sides = get().conflictSides;
      if (!sides) return;
      const parsed = parseConflictFile(sides.merged);
      const next: Record<number, Decision> = {};
      for (const c of parsed.conflicts) next[c.id] = decision;
      set({ decisions: next });
    },

    async applyResolved() {
      const repo = get().repo;
      const target = get().target;
      const sides = get().conflictSides;
      if (!repo || !target || !sides) return;

      const parsed = parseConflictFile(sides.merged);
      const open = undecidedCount(parsed, get().decisions);
      if (open > 0) {
        set({ error: `还有 ${open} 个冲突块没有处理。` });
        return;
      }
      const content =
        parsed.conflicts.length > 0 ? resolveConflict(parsed, get().decisions) : sides.merged;
      await mutate('写入解决结果', true, async () => {
        await writeResolvedFile(repo.path, target.path, content);
        await markResolved(repo.path, target.path);
      });
      set({ conflictSides: null, decisions: {} });
    },

    async checkoutSideOp(path, side) {
      const ok = await confirmBox({
        title: `整文件采用${side === 'ours' ? '我方' : '对方'}？`,
        body: '会丢弃该文件另一侧的修改，并直接标记为已解决。',
        okText: '采用',
        danger: true,
      });
      if (!ok) return;
      await mutate('采用一侧', true, () => checkoutSide(getRepoPath(), path, side));
      set({ conflictSides: null, decisions: {} });
    },

    async abortMergeOp() {
      const ok = await confirmBox({
        title: '中止这次合并？',
        body: '会回到合并前的状态，本次冲突处理全部丢弃。',
        okText: '中止合并',
        danger: true,
      });
      if (!ok) return;
      await mutate('中止合并', false, async () => {
        const res = await abortMerge(getRepoPath());
        if (res.code !== 0) throw new Error(res.stderr.trim() || 'merge --abort 失败');
      });
      set({ conflictSides: null, decisions: {} });
    },

    async cherryPickOp(sha) {
      await mutate('拣选提交', true, async () => {
        const res = await cherryPick(getRepoPath(), sha);
        if (res.code !== 0) {
          const msg = res.stderr.trim() || res.stdout.trim();
          if (/conflict/i.test(msg)) {
            await get().refresh({ force: true });
            throw new Error(`${msg}\n\n有冲突，请在「变更」里解决后点顶部的「继续」。`);
          }
          throw new Error(msg || '拣选失败');
        }
      });
    },

    async revertOp(sha) {
      const ok = await confirmBox({
        title: `还原提交 ${sha.slice(0, 7)}？`,
        body: '会生成一个新的「反向提交」来抵消它的改动，不改写已有历史。',
        okText: '还原',
        danger: true,
      });
      if (!ok) return;
      await mutate('还原提交', true, async () => {
        const res = await revertCommit(getRepoPath(), sha);
        if (res.code !== 0) {
          const msg = res.stderr.trim() || res.stdout.trim();
          if (/conflict/i.test(msg)) {
            await get().refresh({ force: true });
            throw new Error(`${msg}\n\n有冲突，请在「变更」里解决后点顶部的「继续」。`);
          }
          throw new Error(msg || '还原失败');
        }
      });
    },

    /** 撤销最后一次提交：改动完整回到暂存区（根提交也能撤，退回"未出生"分支） */
    async undoLastCommitOp(sha) {
      const ok = await confirmBox({
        title: `撤销提交 ${sha.slice(0, 7)}？`,
        body: '相当于 git reset --soft：提交消失，改动全部回到暂存区。只对本地未推送的提交使用。',
        okText: '撤销',
        danger: true,
      });
      if (!ok) return;
      const onBranch = get().status?.branch.head !== null;
      await mutate('撤销提交', true, async () => {
        const res = await undoLastCommit(getRepoPath(), onBranch);
        if (res.code !== 0) {
          throw new Error(res.stderr.trim() || '撤销失败');
        }
      });
    },

    /**
     * Squash：把选中提交..HEAD（含选中提交）压成一条。
     * 是不是 HEAD 的祖先、区间里有几个提交、落在哪个提交上，都先问 git——
     * 提交图上的行距在含 merge / 多分支混排时不等于第一父链上的距离，不能拿来数。
     * git reset --soft 失败时错误原样展示（不丢内容）。
     */
    async squashToHeadOp(sha) {
      const head = get().status?.branch.oid;
      if (!head) return;
      if (sha === head) {
        set({ error: 'HEAD 自己就是一个提交，没有可以压缩的区间。' });
        return;
      }
      const path = getRepoPath();
      if (!(await isAncestorOfHead(path, sha))) {
        set({ error: '这个提交不在 HEAD 的历史上，不能 squash 到 HEAD。' });
        return;
      }
      let plan: { count: number; merges: number; base: string | null } | null = null;
      try {
        const [since, merges, base] = await Promise.all([
          countSince(path, sha),
          countSince(path, sha, true),
          firstParentOf(path, sha),
        ]);
        // rev-list <sha>..HEAD 不含选中提交本身
        plan = { count: since + 1, merges, base };
      } catch (e) {
        set({ error: errMsg(e) });
        return;
      }
      if (!plan) return;
      const { count, merges, base } = plan;
      if (!base) {
        set({ error: '区间一直到了根提交，没有更早的提交可以落脚，暂不支持 squash。' });
        return;
      }
      const mergeNote =
        merges > 0
          ? `\n\n注意：区间里有 ${merges} 个合并提交，压成一条后合并结构会消失（改动内容都保留在 HEAD 的树里）。`
          : '';
      const ok = await confirmBox({
        title: `把 ${count} 个提交压成一条？`,
        body: `从 ${sha.slice(0, 7)} 到 HEAD 之间的 ${count} 个提交（含两端）会合成一条，需要输入新的提交信息。${mergeNote}\n\n已推送的提交会被改写，之后需要 force push。`,
        okText: '开始',
        danger: true,
      });
      if (!ok) return;
      const message = await promptBox({
        title: 'Squash 后的提交信息',
        label: '第一行摘要，空一行写正文',
        okText: '提交',
      });
      if (!message) return;
      await mutate(`Squash ${count} 个提交`, true, async () => {
        const res = await squashTo(getRepoPath(), base, message);
        if (res.code !== 0) {
          throw new Error((res.stderr || res.stdout).trim() || `squash 失败（退出码 ${res.code}）`);
        }
      });
    },

    /** 改写 HEAD 提交信息（SmartGit 的 Edit Commit Message，仅限 HEAD） */
    async amendMessageOp(sha) {
      const head = get().status?.branch.oid;
      if (sha !== head) {
        set({ error: '只能改写 HEAD 提交的信息（中间提交需要交互式 rebase，暂未提供）。' });
        return;
      }
      const current = await get().lastCommitMessage();
      const message = await promptBox({
        title: '改写提交信息',
        label: '新信息（留空取消）',
        initial: current,
        okText: '改写',
      });
      if (!message) return;
      await mutate('改写提交信息', true, async () => {
        const res = await amendMessage(getRepoPath(), message);
        if (res.code !== 0) {
          throw new Error((res.stderr || res.stdout).trim() || '改写失败');
        }
      });
    },

    /** 以选中提交为「坏」开始二分查找 */
    async bisectStartOp(badSha) {
      const ok = await confirmBox({
        title: `开始二分查找（坏提交 = ${badSha.slice(0, 7)}）？`,
        body:
          '接下来：① 在一个已知「好」的提交上点「好标记」确定范围；' +
          '② git 自动检出中间提交，你测试后用横幅上的「当前是好的/坏的」逐步缩小；' +
          '③ 找到第一个坏提交后点「结束」回到原分支。',
        okText: '开始',
      });
      if (!ok) return;
      await mutate('开始二分查找', false, async () => {
        const res = await bisectStart(getRepoPath(), badSha);
        if (res.code !== 0) {
          throw new Error(res.stderr.trim() || 'git bisect start 失败（工作区不干净时会被拒绝）');
        }
        set({ bisectInfo: capBisectInfo(res.stdout) });
      });
    },

    /** bisect 标记：不带 rev 标记当前检出，带 rev 标记历史提交 */
    async bisectMarkOp(term, rev) {
      await mutate(`bisect ${term}`, false, async () => {
        const res = await bisectMark(getRepoPath(), term, rev);
        if (res.code !== 0) {
          throw new Error(res.stderr.trim() || `git bisect ${term} 失败`);
        }
        set({ bisectInfo: capBisectInfo(res.stdout) });
      });
    },

    /** 结束二分并回到原分支 */
    async bisectResetOp() {
      await mutate('结束二分', false, async () => {
        const res = await bisectReset(getRepoPath());
        if (res.code !== 0) {
          throw new Error(res.stderr.trim() || 'git bisect reset 失败');
        }
        set({ bisectInfo: null });
      });
    },

    /** 把当前分支重置到提交图里选中的任意提交（SmartGit 的 Reset HEAD to） */
    async resetToOp(sha, mode) {
      const branch = get().status?.branch.head ?? null;
      const short = sha.slice(0, 7);
      const bodies: Record<ResetMode, string> = {
        soft: `分支指向移动到 ${short}，其后的提交内容保留在暂存区。`,
        mixed: `分支指向移动到 ${short}，其后的提交改动回到工作区（未暂存）。不丢失文件内容。`,
        hard: `分支指向移动到 ${short}，之后的提交将被丢弃，工作区未提交的改动也会全部丢失！\n操作前会自动创建备份（左栏「备份」可恢复）。`,
      };
      const ok = await confirmBox({
        title: `重置${branch ? ` ${branch}` : ''} 到 ${short}（--${mode}）？`,
        body: bodies[mode],
        okText: mode === 'hard' ? '硬重置' : '重置',
        danger: mode === 'hard',
      });
      if (!ok) return;
      await mutate(`重置到 ${short}（${mode}）`, mode === 'hard', async () => {
        const res = await resetTo(getRepoPath(), sha, mode);
        if (res.code !== 0) {
          throw new Error(res.stderr.trim() || 'git reset 失败');
        }
      });
    },

    async continueOp() {
      const op = get().ongoing;
      if (!op) return;
      await mutate(`继续 ${op}`, false, async () => {
        const repo = getRepoPath();
        const res =
          op === 'rebase'
            ? await rebaseContinue(repo)
            : op === 'cherry-pick'
              ? await cherryPickContinue(repo)
              : await revertContinue(repo);
        if (res.code !== 0) throw new Error(res.stderr.trim() || `${op} --continue 失败`);
      });
    },

    async skipOp() {
      const op = get().ongoing;
      if (!op) return;
      await mutate(`跳过当前提交`, false, async () => {
        const repo = getRepoPath();
        const res = op === 'rebase' ? await rebaseSkip(repo) : await cherryPickAbort(repo);
        if (res.code !== 0) throw new Error(res.stderr.trim() || `${op} --skip 失败`);
      });
    },

    async abortOp() {
      const op = get().ongoing;
      if (!op) return;
      const ok = await confirmBox({
        title: `中止这次 ${op}？`,
        body: '会回到操作前的状态，期间已处理的冲突全部丢弃。',
        okText: '中止',
        danger: true,
      });
      if (!ok) return;
      await mutate(`中止 ${op}`, false, async () => {
        const repo = getRepoPath();
        const res =
          op === 'rebase'
            ? await rebaseAbort(repo)
            : op === 'cherry-pick'
              ? await cherryPickAbort(repo)
              : op === 'revert'
                ? await revertAbort(repo)
                : await abortMerge(repo);
        if (res.code !== 0) throw new Error(res.stderr.trim() || `中止 ${op} 失败`);
      });
      set({ conflictSides: null, decisions: {} });
    },

    async lastCommitMessage() {
      const repo = get().repo;
      if (!repo) return '';
      return getLastCommitMessage(repo.path);
    },

    async lastCommitMessages() {
      const repo = get().repo;
      if (!repo) return [];
      return getRecentCommitMessages(repo.path);
    },

    async doCommit(opts) {
      const repo = get().repo;
      if (!repo) return false;
      set({ busy: opts.amend ? '修正提交…' : '提交…', error: null });
      beginWriteWindow();
      try {
        const res = await createCommit(repo.path, opts);
        if (res.code !== 0) {
          set({ error: (res.stderr || res.stdout).trim() || `git commit 退出码 ${res.code}` });
          return false;
        }
        set({ bottomPanel: 'none' });
        await get().refresh({ force: true });
        return true;
      } catch (e) {
        set({ error: errMsg(e) });
        return false;
      } finally {
        endWriteWindow();
        set({ busy: null });
      }
    },

    setBottomPanel(p) {
      set({ bottomPanel: get().bottomPanel === p ? 'none' : p });
    },

    async createBranchOp(name) {
      await mutate(`创建分支 ${name}`, false, async () => {
        const res = await createBranch(getRepoPath(), name);
        if (res.code !== 0) throw new Error(res.stderr.trim() || '创建分支失败');
      });
    },

    /** 在指定提交上创建分支（不切换工作区，提交图右键菜单用） */
    async createBranchAtOp(name, sha) {
      await mutate(`在 ${sha.slice(0, 7)} 上创建分支 ${name}`, false, async () => {
        const res = await createBranchAt(getRepoPath(), name, sha);
        if (res.code !== 0) throw new Error(res.stderr.trim() || '创建分支失败');
      });
    },

    async renameBranchOp(oldName, newName) {
      await mutate(`重命名分支 ${oldName} → ${newName}`, false, async () => {
        const res = await renameBranch(getRepoPath(), oldName, newName);
        if (res.code !== 0) {
          throw new Error(res.stderr.trim() || '重命名失败（跟踪分支与上游指向不同时 git 会拒绝）');
        }
      });
    },

    async setUpstreamOp(branch, upstream) {
      await mutate(`${branch} → 跟踪 ${upstream}`, false, async () => {
        const res = await setUpstream(getRepoPath(), branch, upstream);
        if (res.code !== 0) throw new Error(res.stderr.trim() || '设置上游失败');
      });
    },

    async unsetUpstreamOp(branch) {
      await mutate(`${branch} 停止跟踪上游`, false, async () => {
        const res = await unsetUpstream(getRepoPath(), branch);
        if (res.code !== 0) throw new Error(res.stderr.trim() || '停止跟踪失败');
      });
    },

    async switchBranchOp(name) {
      // 双击当前分支不该走这套流程
      if (get().status?.branch.head === name) return;
      await checkoutWithGuard(`切换到 ${name}`, () => switchBranch(getRepoPath(), name));
    },

    async createTrackingBranchOp(localName, remoteRef) {
      await checkoutWithGuard(`检出 ${localName}`, () =>
        createTrackingBranch(getRepoPath(), localName, remoteRef),
      );
    },

    async deleteBranchOp(name) {
      const ok = await confirmBox({
        title: `删除分支「${name}」？`,
        body: '未合并的分支会被 git 拒绝删除。',
        okText: '删除',
        danger: true,
      });
      if (!ok) return;
      await mutate(`删除分支 ${name}`, false, async () => {
        const res = await deleteBranch(getRepoPath(), name);
        if (res.code !== 0) throw new Error(res.stderr.trim() || '删除分支失败');
      });
    },

    async mergeBranchOp(name, squash = false) {
      await mutate(squash ? `Squash 合并 ${name}` : `合并 ${name}`, true, async () => {
        const res = await mergeBranch(getRepoPath(), name, squash);
        if (res.code !== 0) {
          const msg = res.stderr.trim() || res.stdout.trim();
          // 冲突不算失败，提示去解决
          if (/conflict/i.test(msg)) {
            await get().refresh({ force: true });
            throw new Error(`${msg}\n\n有冲突，请在「变更」里逐个解决。`);
          }
          throw new Error(msg || '合并失败');
        }
        if (squash) {
          // --squash 只把改动放进暂存区，不产生提交——打开提交面板提示用户收尾
          set({ bottomPanel: 'commit' });
        }
      });
    },

    async rebaseOntoOp(name) {
      const ok = await confirmBox({
        title: `把当前分支变基到「${name}」？`,
        body: '会重写当前分支的提交哈希。冲突时需要逐个解决后执行 git rebase --continue。',
        okText: '变基',
        danger: true,
      });
      if (!ok) return;
      await mutate(`变基到 ${name}`, true, async () => {
        const res = await rebaseOnto(getRepoPath(), name);
        if (res.code !== 0) {
          const msg = res.stderr.trim() || res.stdout.trim();
          if (/conflict/i.test(msg)) {
            await get().refresh({ force: true });
            throw new Error(`${msg}\n\n有冲突，解决后需要手动执行 git rebase --continue。`);
          }
          throw new Error(msg || '变基失败');
        }
      });
    },

    async stashSaveOp(message, paths) {
      const label = paths && paths.length > 0 ? `Stash ${paths.length} 个文件` : '保存 stash';
      await mutate(label, false, async () => {
        const res =
          paths && paths.length > 0
            ? await saveStashPaths(getRepoPath(), message, paths)
            : await saveStash(getRepoPath(), message);
        if (res.code !== 0) throw new Error(res.stderr.trim() || 'stash 失败');
      });
    },

    /** 清理未跟踪文件：先 dry-run 拿清单，确认后执行（SmartGit 式的安全检查） */
    async cleanUntrackedOp() {
      const repo = get().repo;
      if (!repo) return;
      let paths: string[] = [];
      try {
        paths = await cleanPreview(repo.path);
      } catch (e) {
        set({ error: errMsg(e) });
        return;
      }
      if (paths.length === 0) {
        await confirmBox({
          title: '清理未跟踪文件',
          body: '工作区里没有未跟踪的文件。',
          okText: '好',
        });
        return;
      }
      const shown =
        paths.slice(0, 20).join('\n') + (paths.length > 20 ? `\n… 共 ${paths.length} 项` : '');
      const ok = await confirmBox({
        title: `删除 ${paths.length} 个未跟踪文件/目录？`,
        body: `${shown}\n\n这些内容会被永久删除（不进回收站），被 .gitignore 忽略的内容不受影响。`,
        okText: '删除',
        danger: true,
      });
      if (!ok) return;
      await mutate('清理未跟踪文件', false, () => cleanUntracked(repo.path));
    },

    async stashApplyOp(ref, drop) {
      await mutate(drop ? `pop ${ref}` : `应用 ${ref}`, true, async () => {
        const res = await applyStash(getRepoPath(), ref, drop);
        if (res.code !== 0) throw new Error(res.stderr.trim() || 'stash 应用失败');
      });
    },

    async stashDropOp(ref) {
      const ok = await confirmBox({
        title: `删除 ${ref}？`,
        body: 'stash 删除后只能靠 reflog 找回。',
        okText: '删除',
        danger: true,
      });
      if (!ok) return;
      await mutate(`删除 ${ref}`, false, async () => {
        const res = await dropStash(getRepoPath(), ref);
        if (res.code !== 0) throw new Error(res.stderr.trim() || '删除 stash 失败');
      });
    },

    async createTagOp(name, message, at) {
      await mutate(`创建标签 ${name}`, false, async () => {
        const res = await createTag(getRepoPath(), name, message, at);
        if (res.code !== 0) throw new Error(res.stderr.trim() || '创建标签失败');
      });
    },

    async deleteTagOp(name) {
      const ok = await confirmBox({ title: `删除标签「${name}」？`, okText: '删除', danger: true });
      if (!ok) return;
      await mutate(`删除标签 ${name}`, false, async () => {
        const res = await deleteTag(getRepoPath(), name);
        if (res.code !== 0) throw new Error(res.stderr.trim() || '删除标签失败');
      });
    },

    async restoreBackupOp(sha) {
      const ok = await confirmBox({
        title: '恢复这份备份？',
        body: '会把备份里的工作区与暂存区内容重新应用回来。',
        okText: '恢复',
        danger: true,
      });
      if (!ok) return;
      await mutate('恢复备份', false, async () => {
        const res = await restoreBackup(getRepoPath(), sha);
        if (res.code !== 0) throw new Error(res.stderr.trim() || '恢复备份失败');
      });
    },

    askCredentials(label, retry) {
      pendingRetry = retry;
      set({ credRequest: { label }, error: null });
    },

    async submitCredentials(user, pass, remember) {
      const retry = pendingRetry;
      if (!retry) {
        set({ credRequest: null });
        return;
      }
      set({ credRequest: null, error: null });
      setOneShotAuth({ user, pass });
      try {
        await retry();
        if (remember) {
          const repo = get().repo;
          const remote = get().remotes.find((r) => r.name === get().remote);
          const parsed = remote ? parseRemoteUrl(remote.fetchUrl) : null;
          if (repo && parsed) {
            await approveCredentials(repo.path, {
              protocol: parsed.protocol,
              host: parsed.host,
              path: parsed.path,
              username: user,
              password: pass,
            });
          }
        }
      } finally {
        // 一次性凭据用完立即清掉
        setOneShotAuth(null);
        pendingRetry = null;
      }
    },

    cancelCredentials() {
      pendingRetry = null;
      set({ credRequest: null });
    },

    setRemote(name) {
      set({ remote: name });
    },

    async fetchOp() {
      const remote = get().remote;
      const attempt = async (): Promise<void> => {
        set({ busy: `获取 ${remote}…`, error: null });
        beginWriteWindow(); // fetch 会写 FETCH_HEAD / 远程引用，同样会让监听自激
        try {
          const res = await fetchRemote(getRepoPath(), remote);
          if (res.code !== 0) {
            const raw = res.stderr || res.stdout;
            if (isAuthError(raw)) {
              get().askCredentials(`获取 ${remote}`, attempt);
              return;
            }
            set({ error: humanizeRemoteError(raw) });
            return;
          }
          await reload();
        } catch (e) {
          set({ error: errMsg(e) });
        } finally {
          endWriteWindow();
          set({ busy: null });
        }
      };
      await attempt();
    },

    async pullOp(strategy) {
      const repo = get().repo;
      if (!repo) return;
      const attempt = async (): Promise<void> => {
        set({ busy: `拉取（${strategy}）…`, error: null });
        beginWriteWindow();
        try {
          await createBackup(repo.path, 'pull');
          const res = await pullRemote(repo.path, strategy);
          if (res.code !== 0) {
            const raw = res.stderr || res.stdout;
            if (isAuthError(raw)) {
              get().askCredentials(`拉取（${strategy}）`, attempt);
              return;
            }
            set({ error: humanizeRemoteError(raw) });
            return;
          }
          await reload();
        } catch (e) {
          set({ error: errMsg(e) });
        } finally {
          endWriteWindow();
          set({ busy: null });
        }
      };
      await attempt();
    },

    async pushOp(force) {
      const status = get().status;
      const branch = status?.branch.head ?? null;
      if (!branch) {
        set({ error: '当前是 detached HEAD，无法推送。请先切到一个分支。' });
        return;
      }
      if (force) {
        const ok = await confirmBox({
          title: `强制推送 ${branch}？`,
          body: '使用 --force-with-lease：远端在你上次拉取后若被别人更新过会被拒绝。',
          okText: '强制推送',
          danger: true,
        });
        if (!ok) return;
      }
      const remote = get().remote;
      const setUpstream = !status?.branch.upstream;
      const attempt = async (): Promise<void> => {
        set({ busy: `推送 ${branch} → ${remote}…`, error: null });
        beginWriteWindow();
        try {
          const res = await pushRemote(getRepoPath(), { remote, branch, force, setUpstream });
          if (res.code !== 0) {
            const raw = res.stderr || res.stdout;
            if (isAuthError(raw)) {
              get().askCredentials(`推送 ${branch} → ${remote}`, attempt);
              return;
            }
            set({ error: humanizeRemoteError(raw) });
            return;
          }
          await reload();
        } catch (e) {
          set({ error: errMsg(e) });
        } finally {
          endWriteWindow();
          set({ busy: null });
        }
      };
      await attempt();
    },

    async deleteRemoteBranchOp(remote, branch) {
      const ok = await confirmBox({
        title: `删除远程分支 ${remote}/${branch}？`,
        body: '会直接从远端删除该分支（本地分支不受影响）。别人可能还在基于它工作，确认没有协作者依赖后再删。',
        okText: '删除',
        danger: true,
      });
      if (!ok) return;
      await mutate(`删除远程分支 ${remote}/${branch}`, false, async () => {
        const res = await deleteRemoteBranch(getRepoPath(), remote, branch);
        if (res.code !== 0) {
          throw new Error(humanizeRemoteError(res.stderr.trim() || res.stdout.trim()));
        }
      });
    },
  };
});

/** 暂存/未暂存条目数（给工具栏和面板显示） */
export function countEntries(s: RepoStatus | null): {
  total: number;
  staged: number;
  worktree: number;
} {
  if (!s) return { total: 0, staged: 0, worktree: 0 };
  let staged = 0;
  let worktree = 0;
  for (const e of s.entries) {
    if (hasStaged(e)) staged += 1;
    if (hasWorktree(e)) worktree += 1;
  }
  return { total: s.entries.length, staged, worktree };
}

export { hasWorktree, hasStaged };
