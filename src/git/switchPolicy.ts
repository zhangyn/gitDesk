/**
 * 切换分支的策略：读懂 git 为什么拒绝，决定下一步。
 *
 * 原则：先直接 `git switch`。git 自己会带着「未跟踪的新文件」和「与目标分支不相干的
 * 本地改动」一起走，只有真的会被覆盖时才拒绝——所以不要事先去猜工作区脏不脏
 * （以前把「有新增文件」也当成脏，结果每次都弹确认框，还可能把文件收进 stash 后放不回来）。
 *
 * 纯函数，不依赖 Tauri / React：验证脚本（node 环境）直接 import，
 * 用真实 git 的输出跑一遍（scripts/verify-switch.ts）。
 */

/**
 * git 拒绝切换时，stderr 里两种原因的标题行。
 * 桌面外壳执行 git 时固定了 `LC_ALL=C`（src-tauri/src/git_cmd.rs），所以一定是英文。
 */
export const LOCAL_CHANGES_HEADING =
  'Your local changes to the following files would be overwritten by checkout';
export const UNTRACKED_HEADING =
  'The following untracked working tree files would be overwritten by checkout';

/** 与 Rust 侧 RunResult 对齐（只需要这三个字段） */
export interface GitLikeResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** 一次切换尝试之后该怎么走 */
export type SwitchPlan =
  /** 切过去了 */
  | { kind: 'done' }
  /** 本地改动会被覆盖：问用户要不要 stash → 切换 → pop */
  | { kind: 'stash'; files: string[] }
  /**
   * 未跟踪的新文件会被目标分支的同名文件覆盖。不能自动 stash：
   * 这样确实切得过去，但 pop 必定失败（could not restore untracked files from stash），
   * 文件内容只剩在 stash 里。让用户先处理这些文件。
   */
  | { kind: 'blocked'; files: string[] }
  /** 别的失败（分支不存在、仓库异常……）：原因原样展示 */
  | { kind: 'error'; detail: string };

/** 标题行下面 git 列出的文件（每行一个，tab 开头），保持 git 给的顺序 */
export function listedFiles(message: string, heading: string): string[] {
  const lines = message.split(/\r?\n/);
  const at = lines.findIndex((l) => l.includes(heading));
  const out: string[] = [];
  for (let i = at + 1; at >= 0 && i < lines.length; i++) {
    const line = lines[i];
    if (!line.startsWith('\t')) break;
    const file = line.slice(1).trim();
    if (file) out.push(file);
  }
  return out;
}

function detailOf(res: GitLikeResult): string {
  const t = res.stderr.trim() || res.stdout.trim();
  return t || '切换失败';
}

/** 切换尝试之后该怎么走 */
export function planAfterSwitchAttempt(res: GitLikeResult): SwitchPlan {
  if (res.code === 0) return { kind: 'done' };
  // 两种原因同时出现时，stash 只能解决本地改动，救不了未跟踪文件，所以先判它
  if (res.stderr.includes(UNTRACKED_HEADING)) {
    return { kind: 'blocked', files: listedFiles(res.stderr, UNTRACKED_HEADING) };
  }
  if (res.stderr.includes(LOCAL_CHANGES_HEADING)) {
    return { kind: 'stash', files: listedFiles(res.stderr, LOCAL_CHANGES_HEADING) };
  }
  return { kind: 'error', detail: detailOf(res) };
}

/**
 * `git stash push` 是否真的存下了东西。
 * 没东西可存时 git 也返回 0（"No local changes to save"），这时并没有产生新的 stash，
 * 后面如果去 pop stash@{0}，动到的会是用户以前的某条 stash。
 */
export function stashCreated(res: GitLikeResult): boolean {
  return res.code === 0 && !res.stdout.includes('No local changes to save');
}

function fileList(files: string[], fallback: string): string {
  return files.length > 0 ? files.map((f) => `  ${f}`).join('\n') : fallback;
}

/** 被未跟踪文件挡住时给用户看的说明 */
export function blockedByUntrackedMessage(files: string[], detail: string): string {
  return (
    '没有切换：目标分支里已经有同路径的文件，而它在当前工作区是未跟踪的新文件，git 不会覆盖它。\n\n' +
    `${fileList(files, detail)}\n\n` +
    '先把这几个文件移走、重命名或提交，再切换。'
  );
}

/** 要不要先暂存再切换的确认说明 */
export function stashConfirmBody(files: string[], detail: string): string {
  return (
    '这些未提交的改动会被目标分支覆盖，git 拒绝直接切换：\n\n' +
    `${fileList(files, detail)}\n\n` +
    '选「暂存并切换」会自动：stash 保存 → 切换 → 放回改动。\n' +
    '如果改动和目标分支冲突，文件里会留下冲突标记，stash 也会保留。'
  );
}

/** 切换成功、但改动没能放回时给用户看的说明 */
export function restoreFailedMessage(stashRef: string, detail: string): string {
  const why = detail
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0)
    .slice(-3)
    .join('\n');
  return (
    `已经切换了分支，但改动没能全部放回，还在 ${stashRef} 里（没有丢）。\n\n` +
    `${why}\n\n` +
    '文件里如果有冲突标记，在改动列表里解决后提交；想放弃这次切换，切回原分支后对这条 stash 选「应用」。'
  );
}
