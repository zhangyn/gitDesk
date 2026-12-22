/**
 * Blame 解析 + Squash 区间语义验证（真实 git）。
 *
 * runner 依赖 Tauri，所以这里直接跑**同样的 argv**（与 src/git/ops/{blame,branch}.ts 保持一致），
 * 再把输出喂给我们的解析器 / 按 op 的顺序走一遍，断言结果。覆盖两处踩过的坑：
 * - blame 的 author-time 本身就是 unix 秒，多除一次 1000 会让所有日期都变成 56 年前；
 * - squash 的个数和落脚点要问 git，不能按提交图上的行距数（有 merge / 多分支时对不上）。
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { parseBlame } from '../src/parse/blame';
import {
  APPEARANCE_DEFAULT,
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  diffLineHeightOf,
  normalizeAppearance,
} from '../src/ui/appearance';

const BASE = [
  '-c',
  'core.quotepath=false',
  '-c',
  'color.ui=false',
  '-c',
  'commit.gpgsign=false',
  '-c',
  'core.autocrlf=false',
];

let pass = 0;
let fail = 0;
const failures: string[] = [];

function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) pass += 1;
  else {
    fail += 1;
    failures.push(`${name}${detail === undefined ? '' : ` → ${JSON.stringify(detail)}`}`);
  }
}

function eq(name: string, actual: unknown, expected: unknown): void {
  check(name, JSON.stringify(actual) === JSON.stringify(expected), { actual, expected });
}

function section(title: string): void {
  console.log(`\n# ${title}`);
}

const DAY = 24 * 3600;

/** 一个临时仓库；每个提交带固定的作者，时间逐个 +1 秒（提交顺序 = 日期顺序） */
function makeRepo(prefix: string) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  let clock = Math.floor(Date.now() / 1000) - DAY;
  const git = (args: string[], env: Record<string, string> = {}): string =>
    execFileSync('git', [...BASE, ...args], {
      cwd: dir,
      encoding: 'utf8',
      maxBuffer: 1 << 26,
      env: { ...process.env, ...env },
    });
  /** 退出码（非零不抛） */
  const code = (args: string[]): number => {
    try {
      git(args);
      return 0;
    } catch (e) {
      return (e as { status?: number }).status ?? -1;
    }
  };
  const stamp = (name: string): Record<string, string> => {
    const date = `${(clock += 1)} +0000`;
    const mail = `${name.toLowerCase()}@example.com`;
    return {
      GIT_AUTHOR_NAME: name,
      GIT_AUTHOR_EMAIL: mail,
      GIT_AUTHOR_DATE: date,
      GIT_COMMITTER_NAME: name,
      GIT_COMMITTER_EMAIL: mail,
      GIT_COMMITTER_DATE: date,
    };
  };
  const write = (rel: string, content: string): void => {
    writeFileSync(join(dir, rel), content);
  };
  /** 把工作区全部改动提交 */
  const commit = (message: string, name: string): void => {
    git(['add', '-A']);
    git(['commit', '-q', '-m', message], stamp(name));
  };
  const rev = (revspec: string): string => git(['rev-parse', revspec]).trim();
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.name', 'T']);
  git(['config', 'user.email', 't@example.com']);
  return { dir, git, code, stamp, write, commit, rev };
}

try {
  section('Blame 解析');
  {
    const r = makeRepo('gitdesk-blame-');
    try {
      // Alice 建文件 → Bob 追加两行 → Alice 顶部插一行、末尾追加两行。
      // 末尾两行故意写成「看起来像 porcelain meta」和「行首有空格」的样子。
      r.write('f.txt', 'one\n');
      r.commit('c1', 'Alice');
      r.write('f.txt', 'one\ntwo\nthree\n');
      r.commit('c2', 'Bob');
      r.write('f.txt', 'zero\none\ntwo\nthree\nauthor-time 5\n   indented\n');
      r.commit('c3', 'Alice');

      // 与 src/git/ops/blame.ts 的 getBlame 同一条 argv
      const blame = (): string => r.git(['blame', '--line-porcelain', '--', 'f.txt']);
      const lines = parseBlame(blame());
      const authorTimeOf = (sha: string): number =>
        Number(r.git(['log', '-1', '--format=%at', sha]).trim());

      eq('空输出 → 空列表', parseBlame(''), []);
      eq('行数', lines.length, 6);
      eq(
        '按工作区行号顺序',
        lines.map((l) => l.lineNo),
        [1, 2, 3, 4, 5, 6],
      );
      eq(
        '行内容原样（含看起来像 meta 的行、行首空格）',
        lines.map((l) => l.text),
        ['zero', 'one', 'two', 'three', 'author-time 5', '   indented'],
      );
      const head = r.rev('HEAD');
      eq(
        '每行属于哪个提交',
        lines.map((l) => l.sha),
        [head, r.rev('HEAD~2'), r.rev('HEAD~1'), r.rev('HEAD~1'), head, head],
      );
      eq(
        '作者',
        lines.map((l) => l.authorName),
        ['Alice', 'Alice', 'Bob', 'Bob', 'Alice', 'Alice'],
      );
      // 回归：author-time 本身就是 unix 秒，曾经被多除 1000 → 所有日期都显示成 56 年前
      eq(
        'author-time = 所属提交的 %at（unix 秒，不再多除 1000）',
        lines.map((l) => l.authorTime),
        lines.map((l) => authorTimeOf(l.sha)),
      );
      check(
        '时间都在最近 2 天内',
        lines.every((l) => Math.abs(Date.now() / 1000 - l.authorTime) < 2 * DAY),
        lines.map((l) => l.authorTime),
      );
      check(
        '三个提交的时间各不相同（上面的等式才有区分度）',
        new Set(lines.map((l) => l.authorTime)).size === 3,
      );
      eq(
        '相邻同提交只在首行标 isFirstOfGroup',
        lines.map((l) => l.isFirstOfGroup),
        [true, true, true, false, true, false],
      );

      // 工作区有未提交改动：新行的 sha 是 40 个 0，作者是 Not Committed Yet，时间是现在
      r.write('f.txt', 'zero\none\ntwo\nthree\nauthor-time 5\n   indented\nlocal edit\n');
      const dirty = parseBlame(blame());
      const last = dirty[dirty.length - 1];
      eq('（未提交）多出一行', dirty.length, 7);
      eq('（未提交）新行内容', last?.text, 'local edit');
      eq('（未提交）sha 是 40 个 0', last?.sha, '0'.repeat(40));
      eq('（未提交）作者', last?.authorName, 'Not Committed Yet');
      check(
        '（未提交）时间是现在',
        !!last && Math.abs(last.authorTime - Date.now() / 1000) < 300,
        last?.authorTime,
      );
    } finally {
      rmSync(r.dir, { recursive: true, force: true });
    }
  }

  section('Squash 区间');
  {
    const r = makeRepo('gitdesk-squash-');
    try {
      // main：    A ← B ← M(合并 feature) ← E(HEAD)
      // feature：      B ← C ← D
      // side：         B ← X（没合并进来）
      r.write('a.txt', 'a\n');
      r.commit('A', 'Alice');
      r.write('b.txt', 'b\n');
      r.commit('B', 'Alice');
      r.git(['switch', '-q', '-c', 'feature']);
      r.write('c.txt', 'c\n');
      r.commit('C', 'Bob');
      r.write('d.txt', 'd\n');
      r.commit('D', 'Bob');
      r.git(['switch', '-q', 'main']);
      r.git(['merge', '-q', '--no-ff', 'feature', '-m', 'M'], r.stamp('Alice'));
      r.write('e.txt', 'e\n');
      r.commit('E', 'Alice');
      r.git(['switch', '-q', '-c', 'side', 'main~2']);
      r.write('x.txt', 'x\n');
      r.commit('X', 'Carol');
      r.git(['switch', '-q', 'main']);

      const A = r.rev('main~3');
      const B = r.rev('main~2');
      const C = r.rev('feature~1');
      const D = r.rev('feature');
      const X = r.rev('side');

      // 与 src/git/ops/branch.ts 同一条 argv
      const isAncestorOfHead = (sha: string): boolean =>
        r.code(['merge-base', '--is-ancestor', sha, 'HEAD']) === 0;
      const countSince = (sha: string, merges = false): number =>
        Number(
          r.git(['rev-list', '--count', ...(merges ? ['--merges'] : []), `${sha}..HEAD`]).trim(),
        );
      const firstParentOf = (sha: string): string | null => {
        try {
          return r.git(['rev-parse', '--verify', '--quiet', `${sha}^1`]).trim();
        } catch {
          return null;
        }
      };

      // 提交图（最新在上）：E M D C B A —— D、C 是 merge 带进来的，不在第一父链上。
      // 选中 D：期望压掉 D M E、落在 D 的父提交 C 上。
      // 按「图上距 HEAD 几行」数是 3 个 → HEAD~3 = A：落点错了，B、C 也被一起吞掉。
      eq('提交图行序', r.git(['log', '--format=%s', 'main']).trim().split('\n'), [
        'E',
        'M',
        'D',
        'C',
        'B',
        'A',
      ]);
      eq('D..HEAD 的提交数（M E）', countSince(D), 2);
      eq('按行距数（旧逻辑）：D 距 HEAD 3 行 → HEAD~3 落到 A', r.rev('HEAD~3'), A);
      check(
        '而 D 的父提交是 C —— 旧逻辑的落点是错的',
        firstParentOf(D) === C && r.rev('HEAD~3') !== C,
      );

      eq('祖先判定：C 在 HEAD 的历史上', isAncestorOfHead(C), true);
      eq('祖先判定：未合并的 X 不在', isAncestorOfHead(X), false);
      eq('C..HEAD 的提交数（D M E）', countSince(C), 3);
      eq('其中的合并提交', countSince(C, true), 1);
      eq('落脚点 = C 的第一父提交', firstParentOf(C), B);
      eq('根提交没有父提交', firstParentOf(A), null);

      // 真跑一遍 squashTo 的 argv：reset --soft <落脚点> + 重新提交
      const treeBefore = r.rev('HEAD^{tree}');
      r.git(['reset', '--soft', B]);
      r.git(['commit', '-q', '-m', 'squashed'], r.stamp('Alice'));
      eq('squash 后：树不变（内容一点没丢）', r.rev('HEAD^{tree}'), treeBefore);
      eq('squash 后：新提交落在 B 上', r.rev('HEAD^'), B);
      eq('squash 后：B..HEAD 只剩 1 个提交', countSince(B), 1);
      eq('squash 后：工作区干净', r.git(['status', '--porcelain']).trim(), '');
    } finally {
      rmSync(r.dir, { recursive: true, force: true });
    }
  }

  section('diff 行高（JS 的 diffLineHeightOf 必须和写进 --diff-lh 的值一致）');
  {
    eq(
      '默认外观 → 20px（和 styles.css :root 的 --diff-lh 默认值一致）',
      diffLineHeightOf(APPEARANCE_DEFAULT),
      20,
    );
    eq('非法输入回落默认', diffLineHeightOf(normalizeAppearance(null)), 20);
    eq(
      '行距设置不影响 diff 行高',
      diffLineHeightOf({ fontSize: 14, rowGap: 2 }),
      diffLineHeightOf({ fontSize: 14, rowGap: 26 }),
    );
    // diff 字号 = --fs-base × 0.9643（styles.css），行高至少要给字留出 1.3 倍
    const all = [];
    let integer = true;
    let monotonic = true;
    let roomy = true;
    let prev = 0;
    for (let fs = FONT_SIZE_MIN; fs <= FONT_SIZE_MAX; fs++) {
      const h = diffLineHeightOf({ fontSize: fs, rowGap: 18 });
      all.push(h);
      if (!Number.isInteger(h)) integer = false;
      if (h < prev) monotonic = false;
      if (h < fs * 0.9643 * 1.3) roomy = false;
      prev = h;
    }
    check('整数 px（小数会在几千行之后累积出错位）', integer, all);
    check('字号越大行高不减', monotonic, all);
    check('行高 ≥ diff 字号 × 1.3（不切字）', roomy, all);
    console.log(`  ${FONT_SIZE_MIN}–${FONT_SIZE_MAX}px 字号对应的行高：${all.join(' ')}`);
  }
} catch (e) {
  fail += 1;
  failures.push(`脚本异常：${e instanceof Error ? e.message : String(e)}`);
}

const total = pass + fail;
console.log(`\nBlame / Squash / diff 行高验证：${pass}/${total} 通过`);
if (fail > 0) {
  console.log('\n失败项：');
  for (const f of failures) console.log('  ✗ ' + f);
  process.exitCode = 1;
} else {
  console.log('全部通过 ✓');
}
