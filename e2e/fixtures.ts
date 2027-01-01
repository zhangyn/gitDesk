/**
 * 端到端测试的夹具和常用操作。
 *
 * - e2e：一个 worker 一个假后端（e2e/server.ts），端口在启动前注入到页面桥接里
 * - repo：每个用例一个全新的临时仓库，结构固定：
 *     main:    c1 项目骨架 → c2 添加登录页 → c3 补充说明
 *     feature: 从 c2 分出，f1 分支上的功能（和 c3 都改了 src/app.js，带着脏改动切换会冲突）
 *     origin:  bare 仓库，main / feature 都推上去了，main 跟踪 origin/main
 *   big.txt 有几千行，专门用来测大 diff 的滚动。
 */
import { test as base, expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installBridge } from './bridge';
import { startServer, type E2EServer } from './server';

export { expect };

/* ------------------------------------------------------------- 临时仓库 */

export interface Repo {
  /** 仓库目录 */
  path: string;
  name: string;
  /** 工作区里的文件路径 */
  file(...parts: string[]): string;
  write(rel: string, content: string): void;
  read(rel: string): string;
  exists(rel: string): boolean;
  git(...args: string[]): string;
  /** 工作区状态（git status --porcelain） */
  status(): string;
  /** git stash list，一行一条 */
  stashes(): string[];
}

const BIG_LINES = 4000;

export function bigText(prefix: string): string {
  const lines: string[] = [];
  for (let i = 1; i <= BIG_LINES; i++)
    lines.push(`${prefix} 第 ${i} 行：用来撑出一个大 diff 的内容 lorem ipsum dolor sit amet`);
  return `${lines.join('\n')}\n`;
}

function gitIn(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GIT_EDITOR: 'true', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
  }).trimEnd();
}

export function createRepo(): Repo {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'gitdesk-e2e-'));
  const repoPath = path.join(dir, 'repo');
  const originPath = path.join(dir, 'origin.git');
  mkdirSync(repoPath);
  execFileSync('git', ['init', '--bare', '-b', 'main', originPath], { stdio: 'ignore' });
  gitIn(repoPath, 'init', '-b', 'main');
  for (const [key, value] of [
    ['user.name', 'e2e'],
    ['user.email', 'e2e@example.com'],
    ['core.autocrlf', 'false'],
    ['commit.gpgsign', 'false'],
  ]) {
    gitIn(repoPath, 'config', key, value);
  }

  const file = (...parts: string[]) => path.join(repoPath, ...parts);
  const write = (rel: string, content: string) => {
    mkdirSync(path.dirname(file(rel)), { recursive: true });
    writeFileSync(file(rel), content, 'utf8');
  };
  const git = (...args: string[]) => gitIn(repoPath, ...args);
  const commit = (msg: string) => git('commit', '-q', '-m', msg);

  // c1 项目骨架
  write('README.md', '# 示例项目\n\n这是一个给端到端测试用的仓库。\n');
  write('src/app.js', "export function app() {\n  return 'app';\n}\n");
  write('src/util.js', 'export function add(a, b) {\n  return a + b;\n}\n');
  write('big.txt', bigText('原始'));
  git('add', '.');
  commit('c1: 项目骨架');

  // c2 添加登录页
  write('src/login.js', 'export function login(user) {\n  return `hello ${user}`;\n}\n');
  write(
    'src/app.js',
    "import { login } from './login';\n\nexport function app() {\n  return login('app');\n}\n",
  );
  git('add', '.');
  commit('c2: 添加登录页');
  const c2 = git('rev-parse', 'HEAD');

  // c3 补充说明（main 的头）
  write('README.md', '# 示例项目\n\n这是一个给端到端测试用的仓库。\n\n## 运行\n\nnpm start\n');
  write(
    'src/app.js',
    "import { login } from './login';\n\n// c3：main 上的改动\nexport function app() {\n  return login('app');\n}\n",
  );
  git('add', '.');
  commit('c3: 补充说明');

  // feature 分支：从 c2 分出，改同一个文件的不同位置
  git('switch', '-q', '-c', 'feature', c2);
  write('src/feature.js', 'export const feature = true;\n');
  write(
    'src/app.js',
    "import { login } from './login';\n\n// f1：feature 上的改动\nexport function app() {\n  return login('feature');\n}\n",
  );
  git('add', '.');
  commit('f1: 分支上的功能');
  git('switch', '-q', 'main');

  // 远程
  git('remote', 'add', 'origin', originPath.replaceAll('\\', '/'));
  git('push', '-q', '-u', 'origin', 'main');
  git('push', '-q', 'origin', 'feature');

  return {
    path: repoPath,
    name: 'repo',
    file,
    write,
    read: (rel) => readFileSync(file(rel), 'utf8'),
    exists: (rel) => existsSync(file(rel)),
    git,
    status: () => git('status', '--porcelain=v1', '--untracked-files=all'),
    stashes: () => {
      const out = git('stash', 'list');
      return out ? out.split('\n') : [];
    },
  };
}

export function removeRepo(repo: Repo, server?: E2EServer): void {
  // 文件监听句柄不放开的话，Windows 上删目录会报 EBUSY
  server?.unwatch();
  const top = path.dirname(repo.path);
  for (let i = 0; i < 10; i++) {
    try {
      rmSync(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      return;
    } catch {
      /* 再试一次 */
    }
  }
}

/* ----------------------------------------------------------------- 夹具 */

/** e2e 是 worker 级（一个 worker 一个假后端），repo 是用例级（每个用例一个新仓库） */
export const test = base.extend<{ repo: Repo }, { e2e: E2EServer }>({
  e2e: [
    // eslint-disable-next-line no-empty-pattern -- worker 级夹具不依赖别的夹具
    async ({}, use) => {
      const server = await startServer();
      await use(server);
      await server.close();
    },
    { scope: 'worker' },
  ],
  context: async ({ e2e, context }, use) => {
    // addInitScript 对弹出的页面（历史窗口）同样生效
    await context.addInitScript(installBridge, { port: e2e.port });
    await use(context);
  },
  repo: async ({ e2e }, use) => {
    const repo = createRepo();
    await use(repo);
    removeRepo(repo, e2e);
  },
});

/* ------------------------------------------------------------- 常用操作 */

/** 等界面连着的几次后端调用都结束（桥接里按「在途请求数 + 400ms 无新请求」判断） */
export async function settled(page: Page): Promise<void> {
  await page
    .evaluate(() => (window as unknown as { __e2e: { settled(): Promise<void> } }).__e2e.settled())
    .catch(() => {});
}

/** 打开主窗口并进入指定仓库（?repo= 相当于启动参数里带的仓库路径） */
export async function openWorkbench(page: Page, repo: Repo): Promise<void> {
  await page.goto(`/?repo=${encodeURIComponent(repo.path)}`);
  await expect(page.locator('.repo-switch'), '仓库已打开').toContainText(repo.name, {
    timeout: 20_000,
  });
  await expect(page.locator('.branch-pill'), '读到了当前分支').toContainText('main', {
    timeout: 20_000,
  });
  await settled(page);
}

/** 打开提交历史窗口（主窗口点「查看历史」弹出的那个页面）并等它跟上主窗口的仓库 */
export async function openHistory(page: Page, repo: Repo): Promise<Page> {
  const popup = page.waitForEvent('popup');
  await page.getByRole('button', { name: '查看历史' }).click();
  const history = await popup;
  await expect(history.locator('.workspace'), '历史窗口打开了仓库').toBeVisible({
    timeout: 20_000,
  });
  await expect(history.locator('.repo-name-sm')).toContainText(`历史 — ${repo.name}`);
  await settled(history);
  return history;
}

/** 等文件监听把磁盘变化反映到界面上（350ms 合并 + 刷新） */
export async function settle(page: Page, ms = 900): Promise<void> {
  await page.waitForTimeout(ms);
  await settled(page);
}

/**
 * 调用过的 git 命令（跳过 -c 注入的配置项和选项，只留前两个词），例如
 * 'stash list'、'stash push'、'switch feature'。用来断言「有没有真的跑过 stash push/pop」。
 */
export function gitCommands(server: E2EServer): string[] {
  const out: string[] = [];
  for (const c of server.calls) {
    if (c.cmd !== 'git_run') continue;
    const args = (c.args.req as { args?: string[] }).args ?? [];
    const words: string[] = [];
    for (let i = 0; i < args.length && words.length < 2; i++) {
      if (args[i] === '-c') {
        i++;
        continue;
      }
      if (args[i].startsWith('-')) continue;
      words.push(args[i]);
    }
    if (words.length) out.push(words.join(' '));
  }
  return out;
}

/** 切到「统一视图」（上下排的差异，行 class 是 .dl.add/.dl.del）；新浏览器默认是分栏 */
export async function useUnifiedDiff(page: Page): Promise<void> {
  await page.getByTitle('统一视图').click();
}

/** 点「全部暂存」，等界面反映出暂存区的状态（提交按钮依赖它） */
export async function stageAll(page: Page): Promise<void> {
  await page.getByRole('button', { name: '全部暂存' }).click();
  await expect(page.locator('.chg-row').first()).toHaveAttribute('title', /已暂存/, {
    timeout: 15_000,
  });
}

/** Ctrl+K 打开提交框，写说明，等提交按钮可用后 Ctrl+Enter；等到工作区干净 */
export async function commitViaDialog(page: Page, message: string): Promise<void> {
  await page.keyboard.press('Control+k');
  const input = page.getByPlaceholder(/提交信息/);
  await input.fill(message);
  await expect(page.locator('.btn.primary', { hasText: /^提交$/ })).toBeEnabled({
    timeout: 15_000,
  });
  await input.press('Control+Enter');
  await expect(page.getByText('工作区干净')).toBeVisible({ timeout: 15_000 });
}
