/**
 * 主窗口（工作区）的核心流程。
 * 这些用例验证的是「软件能干活的底线」，界面再怎么改它们都必须一直绿。
 */
import {
  commitViaDialog,
  expect,
  gitCommands,
  openHistory,
  openWorkbench,
  settle,
  stageAll,
  test,
  useUnifiedDiff,
} from './fixtures';

test('打开仓库：只显示工作区（没有提交图），左栏四个分区默认展开', async ({ page, repo }) => {
  await openWorkbench(page, repo);

  await expect(page.locator('.repo-switch')).toContainText('repo');
  await expect(page.locator('.branch-pill')).toContainText('main');

  // 主区只有「改动文件 | 差异」，没有提交图
  await expect(page.locator('.commit-row, .commit-canvas')).toHaveCount(0);
  await expect(page.getByText('工作区干净')).toBeVisible();
  await expect(page.getByText('选择左侧的文件查看差异')).toBeVisible();

  // 本地分支：两个分支都在，main 是当前分支
  await expect(page.locator('.ref-name').filter({ hasText: /^main$/ })).toBeVisible();
  await expect(page.locator('.ref-name').filter({ hasText: /^feature$/ })).toBeVisible();
  await expect(page.locator('.ref-row.is-current .ref-name')).toHaveText('main');
  // 远程分支、标签、Stash 默认展开：不用点就能看到里面的内容（或「无」）
  await expect(page.locator('.ref-name', { hasText: 'origin/feature' })).toBeVisible();
  await expect(page.locator('.ref-name', { hasText: 'origin/main' })).toBeVisible();
  await expect(page.locator('.section', { hasText: '标签' }).locator('.empty-hint')).toBeVisible();
  await expect(page.locator('.section', { hasText: 'Stash' }).locator('.empty-hint')).toBeVisible();
  // 勾选框是提交图裁剪分支用的，主窗口没有提交图，也就没有勾选框；备份/Reflog 在历史窗口
  await expect(page.locator('.ref-check')).toHaveCount(0);
  await expect(page.getByText('备份', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Reflog', { exact: true })).toHaveCount(0);
  // 工具栏：天天用的几个，加上「更多」
  const labels = await page.locator('.toolbar .tb-btn > span').allTextContents();
  expect(labels).toEqual(['拉取', '推送', '提交', '查看历史', '更多', '刷新']);
});

test('改动文件出现在列表里，点开能看到差异', async ({ page, repo }) => {
  repo.write('src/util.js', 'export function add(a, b) {\n  return a + b + 0; // 改了一行\n}\n');
  await openWorkbench(page, repo);

  const row = page.locator('.chg-row').filter({ hasText: 'src/util.js' });
  await expect(row).toBeVisible();
  await row.click();

  const diff = page.locator('.diff');
  await expect(diff).toBeVisible();
  await useUnifiedDiff(page);
  await expect(diff.locator('.dl.add')).toHaveCount(1);
  await expect(diff.locator('.dl.del')).toHaveCount(1);
  await expect(diff.locator('.dl.add')).toContainText('改了一行');
});

test('全部暂存并提交：Ctrl+K 写说明，Ctrl+Enter 提交', async ({ page, repo, e2e }) => {
  repo.write('README.md', `${repo.read('README.md')}\n## 许可证\n\nMIT\n`);
  repo.write('docs/new.md', '# 新文件\n');
  await openWorkbench(page, repo);
  await expect(page.locator('.chg-row')).toHaveCount(2);

  await stageAll(page);
  // 文件行的提示变成「已暂存」，git 那边也确实进了暂存区
  await expect(page.locator('.chg-row').filter({ hasText: 'README.md' })).toHaveAttribute(
    'title',
    /已暂存，工作区无改动/,
  );
  expect(
    repo
      .status()
      .split('\n')
      .every((l) => l.startsWith('A ') || l.startsWith('M ')),
  ).toBe(true);

  await commitViaDialog(page, 'e2e: 添加许可证说明');
  expect(repo.git('log', '-1', '--format=%s')).toBe('e2e: 添加许可证说明');
  expect(repo.git('show', '--stat', '--format=', 'HEAD').includes('docs/new.md')).toBe(true);
  expect(gitCommands(e2e)).toContain('commit');
  // 主窗口自己不显示提交；打开历史窗口能看到新提交在最上面
  const history = await openHistory(page, repo);
  await expect(history.locator('.commit-row .subject').first()).toHaveAttribute(
    'title',
    'e2e: 添加许可证说明',
  );
});

test('带着新增文件切分支：不弹确认框，文件跟着走，不留 stash', async ({ page, repo, e2e }) => {
  repo.write('notes.md', '# 还没加进 git 的笔记\n');
  await openWorkbench(page, repo);
  await expect(page.locator('.chg-row').filter({ hasText: 'notes.md' })).toBeVisible();

  const before = gitCommands(e2e).length;
  await page
    .locator('.ref-name')
    .filter({ hasText: /^feature$/ })
    .locator('..')
    .dblclick();

  await expect(page.locator('.branch-pill')).toContainText('feature');
  await expect(page.locator('.modal')).toHaveCount(0);
  await settle(page);
  expect(repo.exists('notes.md')).toBe(true);
  expect(repo.status()).toBe('?? notes.md');
  expect(repo.stashes()).toEqual([]);
  // 第一条就是直接 switch；之后只有刷新用的 stash list，没有 push/pop
  const after = gitCommands(e2e).slice(before);
  expect(after[0]).toBe('switch feature');
  expect(after.filter((c) => c.startsWith('stash') && c !== 'stash list')).toEqual([]);
});

test('带着会冲突的改动切分支：先确认，再暂存 → 切换 → 放回', async ({ page, repo, e2e }) => {
  // src/app.js 在 main 和 feature 上内容不同，带着它的改动切换会被 git 拒绝
  const app = repo.read('src/app.js');
  repo.write('src/app.js', `${app}\n// 未提交的改动\n`);
  await openWorkbench(page, repo);
  const before = gitCommands(e2e).length;

  await page
    .locator('.ref-name')
    .filter({ hasText: /^feature$/ })
    .locator('..')
    .dblclick();

  const confirm = page.locator('.modal');
  await expect(confirm).toBeVisible();
  await expect(confirm).toContainText('暂存并切换');
  await confirm.getByRole('button', { name: '暂存并切换' }).click();

  await expect(page.locator('.branch-pill')).toContainText('feature');
  await expect(page.locator('.modal')).toHaveCount(0);
  await settle(page);
  // 改动被放回来了，stash 也没有留下来
  expect(repo.status()).toBe(' M src/app.js');
  expect(repo.read('src/app.js')).toContain('// 未提交的改动');
  expect(repo.read('src/app.js')).toContain('// f1：feature 上的改动');
  expect(repo.stashes()).toEqual([]);
  // 顺序：先直接 switch（被拒）→ stash push → switch → 放回
  const after = gitCommands(e2e)
    .slice(before)
    .filter((c) => !c.endsWith('list'));
  const push = after.indexOf('stash push');
  const sw = after.indexOf('switch feature', after.indexOf('switch feature') + 1);
  expect(push).toBeGreaterThan(0);
  expect(sw).toBeGreaterThan(push);
  expect(after.slice(sw).some((c) => /^stash (pop|apply|drop)/.test(c))).toBe(true);
});

test('大 diff 滚动到底，中间没有空白', async ({ page, repo }) => {
  repo.write('big.txt', repo.read('big.txt').replaceAll('原始', '修改后'));
  await openWorkbench(page, repo);
  await page.locator('.chg-row').filter({ hasText: 'big.txt' }).click();
  await expect(page.locator('.diff')).toBeVisible({ timeout: 15_000 });
  await useUnifiedDiff(page);
  // 统一视图里前 4000 行是删除、后 4000 行是新增；行级窗口化只渲染视口附近的行
  await expect(page.locator('.dl.del').first()).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(800);

  // 在页面里量一下滚动容器：找 .diff 的可滚动祖先
  const measure = (ratio: number | null) =>
    page.evaluate((r) => {
      let el: HTMLElement | null = document.querySelector('.diff');
      while (
        el &&
        !(
          el.scrollHeight > el.clientHeight + 2 &&
          /(auto|scroll)/.test(getComputedStyle(el).overflowY)
        )
      ) {
        el = el.parentElement;
      }
      if (!el) return null;
      if (r !== null) el.scrollTop = (el.scrollHeight - el.clientHeight) * r;
      return {
        scrollTop: el.scrollTop,
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
      };
    }, ratio);
  // 设好 scrollTop 后等 React 在下一帧把窗口挪过来，再在三个采样点上取元素
  const sample = (ratio: number, label: string, kind: 'add' | 'del') =>
    page.evaluate(
      ({ r, k }) => {
        let el: HTMLElement | null = document.querySelector('.diff');
        while (
          el &&
          !(
            el.scrollHeight > el.clientHeight + 2 &&
            /(auto|scroll)/.test(getComputedStyle(el).overflowY)
          )
        ) {
          el = el.parentElement;
        }
        if (!el) return null;
        el.scrollTop = (el.scrollHeight - el.clientHeight) * r;
        return new Promise<{
          label: string;
          hits: boolean[];
          rows: number;
          kindRows: number;
          total: number;
        }>((done) =>
          requestAnimationFrame(() =>
            requestAnimationFrame(() => {
              const box = el!.getBoundingClientRect();
              const inView = (selector: string) =>
                [...document.querySelectorAll(selector)].filter((row) => {
                  const rr = row.getBoundingClientRect();
                  return rr.bottom > box.top && rr.top < box.bottom;
                }).length;
              // 页脚（「共 N 行」）算合法落点：它是差异末尾的正常内容，不是空白
              const inside = (x: number, y: number) =>
                !!document.elementFromPoint(x, y)?.closest('.dl, .hunk-head, .diff-truncated');
              done({
                label: k.label,
                // 视口顶部 / 中间 / 底部都必须落在差异行上（不能是空白）
                hits: [
                  inside(box.left + box.width / 2, box.top + 12),
                  inside(box.left + box.width / 2, box.top + box.height / 2),
                  inside(box.left + box.width / 2, box.bottom - 12),
                ],
                rows: inView('.dl'),
                kindRows: inView(k.kind === 'add' ? '.dl.add' : '.dl.del'),
                total: document.querySelectorAll('.dl').length,
              });
            }),
          ),
        );
      },
      { r: ratio, k: { label, kind } },
    );

  const check = async (ratio: number, label: string, kind: 'add' | 'del') => {
    const s = await sample(ratio, label, kind);
    expect(s, label).not.toBeNull();
    expect(s!.hits, `${label}：三个采样点都落在差异行上`).toEqual([true, true, true]);
    expect(s!.rows, `${label}：视口里有差异行`).toBeGreaterThan(5);
    expect(s!.kindRows, `${label}：这一段是 ${kind} 行`).toBeGreaterThan(5);
    // 行级窗口化：8000 行的 diff 不能全部渲染出来
    expect(s!.total, `${label}：只渲染窗口内的行`).toBeLessThan(2500);
  };

  const first = (await measure(null))!;
  expect(first.scrollHeight).toBeGreaterThan(first.clientHeight * 4);
  await check(0, '顶部', 'del');
  await check(0.25, '1/4 处', 'del');
  await check(0.5, '一半（删除和新增的交界）', 'add');
  await check(0.75, '3/4 处', 'add');
  await check(1, '底部', 'add');
  await check(0.5, '再回到一半', 'add');
});

test('设置弹窗：Ctrl+, 打开，有样式，Esc 关闭', async ({ page, repo }) => {
  await openWorkbench(page, repo);
  await page.keyboard.press('Control+,');

  const dialog = page.locator('.modal.settings-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.modal-title')).toHaveText('设置');

  // 「有样式」：居中的卡片，有背景，不是铺满整页的一张白纸
  const box = await dialog.boundingBox();
  const style = await dialog.evaluate((el) => {
    const cs = getComputedStyle(el);
    return { bg: cs.backgroundColor, radius: cs.borderRadius, pos: cs.position };
  });
  const vp = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  expect(vp.width).toBeGreaterThan(1000);
  expect(box).not.toBeNull();
  expect(box!.width).toBeGreaterThan(360);
  expect(box!.width).toBeLessThan(vp.width * 0.9);
  expect(box!.height).toBeLessThan(vp.height * 0.95);
  expect(style.bg).not.toBe('rgba(0, 0, 0, 0)');
  expect(Math.abs(box!.x + box!.width / 2 - vp.width / 2)).toBeLessThan(40);

  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});
