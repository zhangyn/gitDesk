import { parseBlame, type BlameLine } from '../../parse/blame';
import { runGit } from '../runner';

export type { BlameLine } from '../../parse/blame';

/**
 * 取一个文件的 blame（git blame --line-porcelain），按工作区行号顺序返回。
 * porcelain 格式里的时间固定是 unix 秒，不需要 --date。
 */
export async function getBlame(repoPath: string, path: string): Promise<BlameLine[]> {
  const res = await runGit(['blame', '--line-porcelain', '--', path], {
    cwd: repoPath,
    quiet: true,
    timeoutMs: 60_000,
  });
  if (res.code !== 0) {
    throw new Error(res.stderr.trim() || 'git blame 失败');
  }
  return parseBlame(res.stdout);
}
