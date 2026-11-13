import type { Commit } from '../../types';
import { runGit } from '../runner';

export interface BlameLine {
  /** 该行内容 */
  text: string;
  /** 最后修改这一行的提交（完整 sha） */
  sha: string;
  /** 作者 */
  authorName: string;
  /** 提交时间（unix 秒） */
  authorTime: number;
  /** 行在工作区文件中的行号（从 1 开始） */
  lineNo: number;
  /** 该提交在 blame 序列中首次出现 → 换行才显示元信息（渲染更清爽） */
  isFirstOfGroup: boolean;
}

/**
 * git blame --line-porcelain 解析。
 * 输出每行一个块：首行是内容（tab 后），后续 meta 行以 key 开头，blank 结束一条。
 * 用 date 格式 + 排序保证工作区行号顺序输出。
 */
export async function getBlame(repoPath: string, path: string): Promise<BlameLine[]> {
  const res = await runGit(['blame', '--line-porcelain', '--date=raw', '--', path], {
    cwd: repoPath,
    quiet: true,
    timeoutMs: 60_000,
  });
  if (res.code !== 0) {
    throw new Error(res.stderr.trim() || 'git blame 失败');
  }

  const lines: BlameLine[] = [];
  let cur: BlameLine | null = null;
  let prevSha = '';
  const seen = new Set<string>();

  for (const line of res.stdout.split('\n')) {
    if (line.startsWith('\t')) {
      // 内容行：开头的 \t 之后就是原文（保留行内空格）
      if (cur) {
        cur.text = line.slice(1);
        cur.isFirstOfGroup = cur.sha !== prevSha;
        seen.add(cur.sha);
        prevSha = cur.sha;
        lines.push(cur);
        cur = null;
      }
      continue;
    }
    if (cur === null) {
      // 块首："<sha> <origLine> <finalLine> [<numGroups>]"
      const m = /^([0-9a-f]{40})\s+\d+\s+(\d+)/.exec(line);
      if (!m) continue;
      cur = {
        text: '',
        sha: m[1],
        authorName: '',
        authorTime: 0,
        lineNo: Number(m[2]),
        isFirstOfGroup: false,
      };
      continue;
    }
    if (line === '') {
      cur = null; // porcelain 行间不出现空行，防御
      continue;
    }
    const sp = line.indexOf(' ');
    const key = sp > 0 ? line.slice(0, sp) : line;
    if (key === 'author') cur.authorName = line.slice(sp + 1);
    else if (key === 'author-time')
      cur.authorTime = Number(line.slice('author-time '.length)) / 1000;
    // author-tz / filename / summary 等暂不使用
  }
  return lines;
}

/** 供着色用的摘要信息 */
export interface BlameAuthor {
  name: string;
  /** 相对首次出现排序给一个色号 */
  colorIndex: number;
}

/** 把 blame 行聚合成作者列表（按首次出现顺序），用于配色 */
export function blameAuthors(lines: BlameLine[]): BlameAuthor[] {
  const out: BlameAuthor[] = [];
  const byName = new Map<string, BlameAuthor>();
  for (const l of lines) {
    let a = byName.get(l.sha);
    if (!a) {
      a = { name: l.authorName, colorIndex: out.length };
      byName.set(l.sha, a);
      out.push(a);
    }
  }
  return out;
}

/** blame 用到的提交信息按 sha 查表（点击行打开提交详情时用） */
export function blameCommitsIndex(commits: Commit[]): Map<string, Commit> {
  const m = new Map<string, Commit>();
  for (const c of commits) m.set(c.sha, c);
  return m;
}
