import { useStore } from '../store';
import { windowKind } from '../app/windows';
import { RepoPanel } from './RepoPanel';
import { RefsPanel } from './RefsPanel';

/**
 * 左栏：上面仓库列表，下面分支 / 远程分支 / 标签 / Stash（超出高度时内部滚动）。
 * 不分 Tab —— 分支是高频操作，藏进 Tab 反而多一次点击。
 * 主窗口四个分区默认展开、没有勾选框；历史窗口带勾选框，另有备份和 Reflog。
 */
export function SidePanel() {
  const repo = useStore((s) => s.repo);
  const variant = windowKind() === 'history' ? 'history' : 'workbench';

  return (
    <aside className="side-panel">
      <RepoPanel />
      <div className="side-scroll">
        {repo ? (
          <RefsPanel variant={variant} />
        ) : (
          <div className="empty-hint small">打开一个仓库后显示分支</div>
        )}
      </div>
    </aside>
  );
}
