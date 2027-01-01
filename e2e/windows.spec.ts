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
  await expect(page.locator('.commit-row .subject')).toHaveCount(3);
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
