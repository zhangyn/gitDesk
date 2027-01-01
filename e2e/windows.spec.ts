/**
 * 两个窗口之间的事：历史窗口能打开、看同一个仓库、跟着主窗口走。
 */
import {
  commitViaDialog,
  expect,
  openHistory,
  openWorkbench,
  settled,
  stageAll,
  test,
} from './fixtures';

test('没有仓库时通过「打开仓库」对话框选一个目录', async ({ page, repo }) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: '打开仓库' })).toBeVisible();
  // 对话框替身：下一次「选择目录」返回临时仓库的路径
  await page.evaluate(
    (p) =>
      (window as unknown as { __e2e: { setDialog(v: string | null): void } }).__e2e.setDialog(p),
    repo.path,
  );
  await page.getByRole('button', { name: '打开仓库' }).click();

  await expect(page.locator('.branch-pill')).toContainText('main', { timeout: 20_000 });
  await settled(page);
  await expect(page.getByText('工作区干净')).toBeVisible();
});

test('点「查看历史」另开历史窗口：只看历史，没有工作区操作', async ({ page, repo }) => {
  await openWorkbench(page, repo);
  const history = await openHistory(page, repo);

  // 历史窗口：显示仓库的提交，标题带仓库名
  await expect(history.locator('.commit-row .subject')).toHaveCount(3);
  await expect(history).toHaveTitle(/历史 — repo/);
  await expect(history.locator('.tb-btn', { hasText: '刷新' })).toBeVisible();
  // 工作区的操作不在这里
  await expect(history.locator('.tb-btn', { hasText: '推送' })).toHaveCount(0);
  await expect(history.locator('.tb-btn', { hasText: '提交' })).toHaveCount(0);

  // 主窗口不受影响
  await expect(page.locator('.tb-btn', { hasText: '提交' })).toBeVisible();
  await expect(page.locator('.branch-pill')).toContainText('main');
});

test('主窗口提交后，历史窗口不用刷新就多出这一条', async ({ page, repo }) => {
  await openWorkbench(page, repo);
  const history = await openHistory(page, repo);
  await expect(history.locator('.commit-row .subject')).toHaveCount(3);

  // 在主窗口做一个新提交（磁盘上的变化靠文件监听自己出现在列表里，不用按 F5）
  repo.write(
    'src/util.js',
    'export function add(a, b) {\n  return a + b;\n}\n// 历史窗口要能看到这次提交\n',
  );
  await expect(page.locator('.chg-row').filter({ hasText: 'src/util.js' })).toBeVisible({
    timeout: 15_000,
  });
  await stageAll(page);
  await commitViaDialog(page, 'e2e: 历史窗口同步');

  // 历史窗口同样靠文件监听自己刷新
  await expect(history.locator('.commit-row .subject').first()).toHaveAttribute(
    'title',
    'e2e: 历史窗口同步',
    { timeout: 15_000 },
  );
  await expect(history.locator('.commit-row .subject')).toHaveCount(4);
});

test('主窗口里点 Stash：历史窗口打开并显示这条 stash 的内容', async ({ page, repo }) => {
  repo.write('src/util.js', 'export function add(a, b) {\n  return a + b;\n}\n// 先存起来\n');
  repo.git('stash', 'push', '-q', '-m', 'WIP: 调试到一半');
  await openWorkbench(page, repo);

  const popup = page.waitForEvent('popup');
  await page.locator('.stash-row-item .ref-main').click();
  const history = await popup;
  // 历史窗口刚启动时收不到这条消息，要等它就绪后主窗口补发
  await expect(history.locator('.file-tab.stash-tab.is-on')).toBeVisible({ timeout: 20_000 });
  await expect(history.locator('.chg-row').filter({ hasText: 'src/util.js' })).toBeVisible();
  await settled(history);
});

test('「更多」菜单：点一项后菜单收起，合并用的是选分支的弹窗', async ({ page, repo }) => {
  await openWorkbench(page, repo);

  await page.getByRole('button', { name: '更多' }).click();
  await expect(page.locator('.popover')).toBeVisible();
  await page.locator('.popover').getByRole('button', { name: '设置…' }).click();
  await expect(page.locator('.popover')).toHaveCount(0);
  await expect(page.locator('.modal.settings-dialog')).toBeVisible();
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: '更多' }).click();
  await page.locator('.popover').getByRole('button', { name: '合并…' }).click();
  const pick = page.locator('.modal.branch-pick');
  await expect(pick).toBeVisible();
  await expect(pick).toContainText('合并到 main');
  await expect(pick.locator('.pick-row')).toHaveCount(1);
  await expect(pick.locator('.pick-row.is-on')).toContainText('feature');
  // Enter 确认：feature 合并进 main。两边都改了 src/app.js 的同一处 → 冲突
  await page.keyboard.press('Enter');
  await expect(pick).toHaveCount(0);
  await expect(page.getByText('进行中：Merge')).toBeVisible({ timeout: 15_000 });
  await expect(
    page.locator('.chg-row.is-conflict').filter({ hasText: 'src/app.js' }),
  ).toBeVisible();
  await expect(page.locator('.chg-row').filter({ hasText: 'src/feature.js' })).toBeVisible();
  await expect(page.getByText('冲突解决', { exact: false }).first()).toBeVisible();
  expect(repo.status()).toContain('UU src/app.js');

  // 中止合并（会先确认一次），回到原状
  await page.getByRole('button', { name: '中止', exact: true }).click();
  const confirm = page.locator('.modal');
  await expect(confirm).toContainText('中止这次 merge');
  await confirm.getByRole('button', { name: '中止', exact: true }).click();
  await expect(page.getByText('工作区干净')).toBeVisible({ timeout: 15_000 });
  expect(repo.git('log', '-1', '--format=%s')).toBe('c3: 补充说明');
  expect(repo.status()).toBe('');
});

test('点右上角的当前分支：在菜单里搜索并切换', async ({ page, repo }) => {
  await openWorkbench(page, repo);

  await page.locator('.tb-branch').click();
  const menu = page.locator('.popover');
  await expect(menu).toBeVisible();
  await expect(menu).toContainText('新建分支…');
  await menu.getByPlaceholder('搜索分支…').fill('fea');
  await menu.getByRole('button', { name: /feature/ }).click();

  await expect(page.locator('.branch-pill')).toContainText('feature');
  await expect(menu).toHaveCount(0);
  await expect(page.locator('.ref-row.is-current .ref-name')).toHaveText('feature');
  expect(repo.git('branch', '--show-current')).toBe('feature');
});
