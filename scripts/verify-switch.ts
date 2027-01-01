/**
 * 切换分支策略验证（真实 git）。
 *
 * runner 依赖 Tauri，所以这里直接跑**同样的 argv**（与 src/store.ts 的 checkoutWithGuard 一致），
 * 把 git 的真实输出喂给 src/git/switchPolicy.ts 的判断函数，断言每一种工作区状态的结果。
 * 覆盖踩过的坑：
 * - 只有新增文件时被当成「有未提交改动」，每次都弹确认框；
 * - 新增文件和目标分支同路径时自动 stash，切过去后放不回来，界面还不刷新。
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  LOCAL_CHANGES_HEADING,
  UNTRACKED_HEADING,
  blockedByUntrackedMessage,
  listedFiles,
  planAfterSwitchAttempt,
  restoreFailedMessage,
  stashConfirmBody,
  stashCreated,
} from '../src/git/switchPolicy';

/** 与 src-tauri/src/git_cmd.rs 注入的配置保持一致（另加 LC_ALL=C） */
const BASE = ['-c', 'core.quotepath=false', '-c', 'color.ui=false', '-c', 'core.pager=cat'];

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

interface Res {
  code: number;
  stdout: string;
  stderr: string;
}

const dir = mkdtempSync(join(tmpdir(), 'gitdesk-switch-'));

/** a.txt 共 10 行；main 和 other 只在第 1 行上不同 */
const tenLines = (first: string): string =>
  Array.from({ length: 10 }, (_, i) => (i === 0 ? first : `l${i + 1}`)).join('\n') + '\n';
const A_MAIN = tenLines('l1');
const A_OTHER = tenLines('L1-other');

function run(args: string[]): Res {
  try {
    const out = execFileSync('git', [...BASE, ...args], {
      cwd: dir,
      encoding: 'utf8',
      maxBuffer: 1 << 26,
      // git 的报错要收进返回值里断言，不往控制台刷（execFileSync 默认会把 stderr 打给父进程）
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0' },
    });
    return { code: 0, stdout: out, stderr: '' };
  } catch (e) {
    const err = e as { status?: number; stdout?: string; stderr?: string };
    return { code: err.status ?? -1, stdout: err.stdout ?? '', stderr: err.stderr ?? '' };
  }
}

function git(args: string[]): string {
  const r = run(args);
  if (r.code !== 0) throw new Error(`git ${args.join(' ')} 失败：${r.stderr || r.stdout}`);
  return r.stdout;
}

function write(rel: string, content: string): void {
  writeFileSync(join(dir, rel), content);
}

/** 读工作区里的文件（不是 index 里的版本） */
function read(rel: string): string {
  return readFileSync(join(dir, rel), 'utf8');
}

const branch = () => git(['rev-parse', '--abbrev-ref', 'HEAD']).trim();
const stashCount = () => git(['stash', 'list']).trim().split('\n').filter(Boolean).length;
/** 只去掉末尾换行：第一列（暂存区状态）前面的空格是有意义的，不能 trim */
const statusShort = () => git(['status', '--porcelain']).replace(/\n+$/, '');

/** 回到干净的 main */
function backToMain(): void {
  run(['reset', '--hard']);
  run(['clean', '-fdq']);
  run(['switch', 'main']);
  while (stashCount() > 0) run(['stash', 'drop', 'stash@{0}']);
}

/**
 * 和 checkoutWithGuard 同样的步骤：先直接切，被拒绝再按策略走。
 * answerConfirm=false 模拟用户在确认框点了取消。
 */
function switchFlow(
  name: string,
  answerConfirm = true,
): { plan: ReturnType<typeof planAfterSwitchAttempt>; cancelled?: boolean; restoreFailed?: Res } {
  const plan = planAfterSwitchAttempt(run(['switch', name]));
  if (plan.kind !== 'stash') return { plan };
  if (!answerConfirm) return { plan, cancelled: true };

  const st = run(['stash', 'push', '--include-untracked', '-m', `切换到 ${name}前自动保存`]);
  if (st.code !== 0) throw new Error(`stash 失败：${st.stderr || st.stdout}`);
  const stashed = stashCreated(st);
  const sw = run(['switch', name]);
  if (sw.code !== 0) {
    if (stashed) run(['stash', 'pop', 'stash@{0}']);
    throw new Error(`stash 后切换仍失败：${sw.stderr}`);
  }
  if (!stashed) return { plan };
  const back = run(['stash', 'pop', 'stash@{0}']);
  return back.code === 0 ? { plan } : { plan, restoreFailed: back };
}

try {
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.name', 'T']);
  git(['config', 'user.email', 't@example.com']);
  git(['config', 'core.autocrlf', 'false']);
  write('a.txt', A_MAIN);
  write('ctx.txt', 'ctx\n');
  write('c.txt', 'c-main\n');
  run(['add', '-A']);
  git(['commit', '-q', '-m', 'base']);
  git(['switch', '-q', '-c', 'other']);
  // a.txt：目标分支只改了第 1 行（和本地改动的位置可以不重叠）
  write('a.txt', A_OTHER);
  write('collide.txt', 'tracked-on-other\n');
  write('c.txt', 'c-other\n');
  run(['add', '-A']);
  git(['commit', '-q', '-m', 'other']);
  git(['switch', '-q', 'main']);

  section('只有未跟踪的新文件：直接切，文件跟着走');
  {
    write('notes.md', 'mine\n');
    const r = switchFlow('other');
    eq('判断：切过去了', r.plan.kind, 'done');
    eq('分支', branch(), 'other');
    eq('新文件内容（工作区）', read('notes.md'), 'mine\n');
    eq('状态', statusShort(), '?? notes.md');
    backToMain();
  }

  section('改了文件，但目标分支上这个文件内容相同：直接切，改动跟着走');
  {
    write('ctx.txt', 'ctx\nlocal edit\n');
    const r = switchFlow('other');
    eq('判断：切过去了', r.plan.kind, 'done');
    eq('分支', branch(), 'other');
    eq('改动跟过来了', git(['diff', '--name-only']).trim(), 'ctx.txt');
    backToMain();
  }

  section('改了文件，且目标分支上内容不同：git 拒绝 → 问一句 → 暂存并切换');
  {
    // 本地改第 10 行，目标分支改第 1 行：放回时两边不冲突
    write('a.txt', A_MAIN.replace('l10\n', 'l10-local\n'));
    const first = run(['switch', 'other']);
    eq('git 拒绝', first.code !== 0, true);
    const plan = planAfterSwitchAttempt(first);
    eq('判断：需要先暂存', plan.kind, 'stash');
    eq('挡住的文件', (plan as { files: string[] }).files, ['a.txt']);
    eq(
      '确认说明里列出文件',
      stashConfirmBody((plan as { files: string[] }).files, '').includes('a.txt'),
      true,
    );

    const cancelled = switchFlow('other', false);
    check('点取消：没有切换', !!cancelled.cancelled && branch() === 'main', branch());
    eq('点取消：改动原样留着', statusShort(), ' M a.txt');
    eq('点取消：没有留下 stash', stashCount(), 0);

    const r = switchFlow('other');
    check('同意：切换并放回改动', r.plan.kind === 'stash' && !r.restoreFailed, r);
    eq('分支', branch(), 'other');
    eq(
      '改动放回来了（和目标分支的改动合并）',
      read('a.txt'),
      A_OTHER.replace('l10\n', 'l10-local\n'),
    );
    eq('pop 成功后 stash 被丢掉，不再每切一次留一条', stashCount(), 0);
    backToMain();
  }

  section('已暂存的新文件和目标分支同路径：git 按「本地改动」拒绝');
  {
    write('collide.txt', 'staged new\n');
    run(['add', 'collide.txt']);
    const plan = planAfterSwitchAttempt(run(['switch', 'other']));
    eq('判断：需要先暂存', plan.kind, 'stash');
    eq('挡住的文件', (plan as { files: string[] }).files, ['collide.txt']);
    backToMain();
  }

  section('未跟踪的新文件和目标分支同路径：挡住并说清楚，不自动 stash');
  {
    write('collide.txt', 'my own\n');
    const first = run(['switch', 'other']);
    check('stderr 里是未跟踪文件那条标题', first.stderr.includes(UNTRACKED_HEADING), first.stderr);
    const plan = planAfterSwitchAttempt(first);
    eq('判断：被挡住', plan.kind, 'blocked');
    eq('挡住的文件', (plan as { files: string[] }).files, ['collide.txt']);
    eq('没有切换', branch(), 'main');
    const msg = blockedByUntrackedMessage((plan as { files: string[] }).files, '');
    check('说明里有文件名', msg.includes('collide.txt'), msg);
    check('说明里不提 stash（这条路走不通）', !msg.includes('stash'), msg);

    // 为什么不能自动 stash：实测切是切过去了，但 pop 必定失败，文件只剩在 stash 里
    const st = run(['stash', 'push', '--include-untracked', '-m', '试探']);
    eq('stash 成功', st.code, 0);
    eq('切过去了', run(['switch', 'other']).code, 0);
    const pop = run(['stash', 'pop', 'stash@{0}']);
    check('但放不回来', pop.code !== 0, pop);
    check(
      '报的是 could not restore untracked files',
      pop.stderr.includes('could not restore untracked files'),
      pop.stderr,
    );
    eq('stash 被保留', stashCount(), 1);
    eq('文件内容只剩在 stash 里', git(['show', 'stash@{0}^3:collide.txt']), 'my own\n');
    eq('工作区里是目标分支的版本', read('collide.txt'), 'tracked-on-other\n');
    backToMain();
  }

  section('暂存后放回时和目标分支冲突：如实告知，stash 保留');
  {
    write('c.txt', 'c-main\nlocal edit\n');
    const r = switchFlow('other');
    check('切过去了', r.plan.kind === 'stash' && branch() === 'other', branch());
    check('放回失败被如实上报', !!r.restoreFailed, r);
    eq('stash 保留着（改动没有丢）', stashCount(), 1);
    eq('文件里留着冲突标记', git(['diff', '--name-only', '--diff-filter=U']).trim(), 'c.txt');
    const msg = restoreFailedMessage('stash@{0}', r.restoreFailed?.stderr ?? '');
    check('说明里指出 stash 位置', msg.includes('stash@{0}'), msg);
    check('说明里写明没有丢', msg.includes('没有丢'), msg);
    backToMain();
  }

  section('没有东西可存时，不去动用户以前的 stash');
  {
    // 先造一条用户自己的 stash
    write('ctx.txt', 'ctx\nuser stash\n');
    run(['stash', 'push', '-m', '用户自己的']);
    eq('用户有一条 stash', stashCount(), 1);
    const st = run(['stash', 'push', '--include-untracked', '-m', '自动']);
    eq('git 仍返回 0', st.code, 0);
    eq('但没有产生新 stash', stashCreated(st), false);
    eq('用户的 stash 还在', stashCount(), 1);
    backToMain();
  }

  section('其它失败：原因原样展示');
  {
    const plan = planAfterSwitchAttempt(run(['switch', 'nope']));
    eq('判断：普通错误', plan.kind, 'error');
    check(
      '带着 git 的原话',
      (plan as { detail: string }).detail.includes('invalid reference'),
      plan,
    );
  }

  section('解析细节');
  {
    eq(
      '标题行下的文件列表',
      listedFiles(
        `error: x\n${LOCAL_CHANGES_HEADING}:\n\ta.txt\n\tsrc/b.ts\n\nAborting\n`,
        LOCAL_CHANGES_HEADING,
      ),
      ['a.txt', 'src/b.ts'],
    );
    eq(
      'CRLF 换行也能解析',
      listedFiles(`${UNTRACKED_HEADING}:\r\n\tnew.txt\r\n`, UNTRACKED_HEADING),
      ['new.txt'],
    );
    eq('没有标题行 → 空', listedFiles('fatal: boom', LOCAL_CHANGES_HEADING), []);
    eq(
      '切换成功 → done',
      planAfterSwitchAttempt({ code: 0, stdout: "Switched to branch 'x'\n", stderr: '' }),
      {
        kind: 'done',
      },
    );
    eq(
      '两种原因同时出现时按未跟踪文件处理（stash 救不了它）',
      planAfterSwitchAttempt({
        code: 1,
        stdout: '',
        stderr: `error: ${LOCAL_CHANGES_HEADING}:\n\ta.txt\n\nerror: ${UNTRACKED_HEADING}:\n\tcollide.txt\nAborting\n`,
      }),
      { kind: 'blocked', files: ['collide.txt'] },
    );
  }
} catch (e) {
  fail += 1;
  failures.push(`脚本异常：${e instanceof Error ? e.message : String(e)}`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

const total = pass + fail;
console.log(`\n切换分支策略验证：${pass}/${total} 通过`);
if (fail > 0) {
  console.log('\n失败项：');
  for (const f of failures) console.log('  ✗ ' + f);
  process.exitCode = 1;
} else {
  console.log('全部通过 ✓');
}
