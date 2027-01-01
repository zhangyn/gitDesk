/**
 * 历史窗口：提交图在上，选中提交的文件 | 差异在下；工具栏是搜索 / 范围 / 对比。
 */
import { expect, openHistory, openWorkbench, settled, test } from './fixtures';

test('历史窗口：选中最新提交，下面就是它的文件和差异；左栏有勾选框、备份、Reflog', async ({
  page,
  repo,
}) => {
  await openWorkbench(page, repo);
  const history = await openHistory(page, repo);

  // 工具栏：仓库名、当前分支、搜索、范围、对比、刷新
  await expect(history.locator('.toolbar')).toContainText('历史 — repo');
  await expect(history.locator('.toolbar .branch-pill')).toContainText('main');
  await expect(history.locator('.log-search input')).toBeVisible();
  await expect(history.getByTitle('提交历史的范围')).toHaveValue('local');
  await expect(history.locator('.tb-btn', { hasText: '对比' })).toBeVisible();
  await expect(history.locator('.tb-btn', { hasText: '刷新' })).toBeVisible();
  await expect(history.locator('.tb-btn', { hasText: '推送' })).toHaveCount(0);

  // 默认只有当前分支参与提交图：main 的三条，最新一条选中
  const subjects = history.locator('.commit-row .subject');
  await expect(subjects).toHaveCount(3);
  await expect(history.locator('.commit-row.is-selected .subject')).toHaveAttribute(
    'title',
    'c3: 补充说明',
  );
  // 下面直接是它的文件和差异，不用再点一次
  await expect(history.locator('.pane-head', { hasText: 'c3: 补充说明' }).first()).toBeVisible();
  await expect(history.locator('.chg-row')).toHaveCount(2);
  await expect(history.locator('.chg-row').filter({ hasText: 'README.md' })).toBeVisible();
  await expect(history.locator('.diff .dl, .diff .dsp-row').first()).toBeVisible({
    timeout: 15_000,
  });

  // 左栏：带勾选框，还有备份和 Reflog
  // 两个本地分支各一个（当前分支的那个是禁用的：当前分支始终参与提交图）
  await expect(history.locator('.ref-check')).toHaveCount(2);
  await expect(history.getByText('备份', { exact: true })).toBeVisible();
  await expect(history.getByText('Reflog', { exact: true })).toBeVisible();
});

test('点另一条提交，下面的文件和差异跟着换', async ({ page, repo }) => {
  await openWorkbench(page, repo);
  const history = await openHistory(page, repo);

  await history.locator('.commit-row .subject[title="c1: 项目骨架"]').click();
  await expect(history.locator('.pane-head', { hasText: 'c1: 项目骨架' }).first()).toBeVisible();
  // c1 一共 4 个文件，差异也跟着换了
  await expect(history.locator('.chg-row')).toHaveCount(4);
  await expect(history.locator('.chg-row').filter({ hasText: 'big.txt' })).toBeVisible();
  await expect(history.locator('.diff .dl, .diff .dsp-row').first()).toBeVisible({
    timeout: 15_000,
  });
  await settled(history);
});

test('Ctrl+F 搜索提交：按说明、按改动过的文件', async ({ page, repo }) => {
  await openWorkbench(page, repo);
  const history = await openHistory(page, repo);

  await history.keyboard.press('Control+f');
  await history.keyboard.type('登录');
  await expect(history.locator('.commit-row .subject')).toHaveCount(1, { timeout: 15_000 });
  await expect(history.locator('.commit-row .subject')).toHaveAttribute('title', 'c2: 添加登录页');
  await expect(history.getByText('搜索结果')).toBeVisible();
  await expect(history.locator('.pane-head', { hasText: 'c2: 添加登录页' }).first()).toBeVisible();

  // 清除后又是三条
  await history.locator('.log-search .icon-btn').click();
  await expect(history.locator('.commit-row .subject')).toHaveCount(3, { timeout: 15_000 });

  // 按文件路径：只有 c2 和 f1 动过 login.js；f1 在 feature 上，默认不在图里
  await history.locator('.log-search select').selectOption('path');
  await history.locator('.log-search input').fill('login.js');
  await expect(history.locator('.commit-row .subject')).toHaveCount(1, { timeout: 15_000 });
  await expect(history.locator('.commit-row .subject')).toHaveAttribute('title', 'c2: 添加登录页');
});

test('勾选左栏的 feature：它独有的提交进入提交图', async ({ page, repo }) => {
  await openWorkbench(page, repo);
  const history = await openHistory(page, repo);
  await expect(history.locator('.commit-row .subject')).toHaveCount(3);

  await history.locator('.ref-row', { hasText: 'feature' }).first().locator('.ref-check').click();
  await expect(history.locator('.commit-row .subject')).toHaveCount(4, { timeout: 15_000 });
  await expect(history.locator('.commit-row .subject[title="f1: 分支上的功能"]')).toBeVisible();
});

test('提交的右键菜单：重置 / 拣选 / 还原 / 新建分支 / 标签 / 改写信息 / 二分都在', async ({
  page,
  repo,
}) => {
  await openWorkbench(page, repo);
  const history = await openHistory(page, repo);

  await history.locator('.commit-row').first().click({ button: 'right' });
  const menu = history.locator('.ctx-menu, .context-menu, .menu').first();
  await expect(menu).toBeVisible();
  for (const label of [
    '查看这个提交',
    '拣选到此分支',
    '还原此提交',
    '软重置到此',
    '在此提交新建分支',
    '在此提交打标签',
    '改写提交信息',
    '开始二分',
  ]) {
    await expect(history.getByText(label, { exact: false })).toBeVisible();
  }
  await history.keyboard.press('Escape');
});
