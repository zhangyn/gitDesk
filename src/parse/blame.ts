/**
 * git blame --line-porcelain 的输出解析（纯函数，验证脚本可直接 import）。
 *
 * 每一行一个块：首行 "<sha> <origLine> <finalLine> [<numGroups>]"，随后是该行的 meta
 * （"key value"），最后是以 tab 开头的内容行。--line-porcelain 对每一行都输出完整 meta
 * （不像 --porcelain 那样按提交分组省略），所以不需要按 sha 缓存。
 */
export interface BlameLine {
  /** 该行内容 */
  text: string;
  /** 最后修改这一行的提交（完整 sha） */
  sha: string;
  /** 作者 */
  authorName: string;
  /** 提交时间（unix 秒；git 的 author-time 本身就是秒，不要再换算） */
  authorTime: number;
  /** 行在工作区文件中的行号（从 1 开始） */
  lineNo: number;
  /** 和上一行不是同一个提交 → 这一显示元信息（相邻同提交的行并成一组，看着清爽） */
  isFirstOfGroup: boolean;
}

export function parseBlame(stdout: string): BlameLine[] {
  const lines: BlameLine[] = [];
  let cur: BlameLine | null = null;
  let prevSha = '';

  for (const line of stdout.split('\n')) {
    // 内容行一定以 tab 开头，meta 行一定以 key 开头，两者不会混淆。
    // tab 之后就是原文（保留行内空格）
    if (line.startsWith('\t')) {
      if (cur) {
        cur.text = line.slice(1);
        cur.isFirstOfGroup = cur.sha !== prevSha;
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
    else if (key === 'author-time') cur.authorTime = Number(line.slice(sp + 1));
    // author-tz / filename / summary 等暂不使用
  }
  return lines;
}
