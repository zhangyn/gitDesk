import { useStore } from '../store';

/**
 * 工具栏下方的横幅：进行中的操作（合并 / 变基 / 拣选…）、二分查找、领先/落后上游。
 * 主窗口和历史窗口都能发起这些操作，所以两边都要显示。
 * sync=false 时不显示「领先/落后」那条（历史窗口不放推送 / 拉取的入口）。
 */
export function Banners({ sync = true }: { sync?: boolean }) {
  const ongoing = useStore((s) => s.ongoing);
  const status = useStore((s) => s.status);
  const busy = useStore((s) => s.busy);
  const continueOp = useStore((s) => s.continueOp);
  const skipOp = useStore((s) => s.skipOp);
  const abortOp = useStore((s) => s.abortOp);
  const bisecting = useStore((s) => s.bisecting);
  const bisectInfo = useStore((s) => s.bisectInfo);
  const bisectMarkOp = useStore((s) => s.bisectMarkOp);
  const bisectResetOp = useStore((s) => s.bisectResetOp);
  const pushOp = useStore((s) => s.pushOp);
  const pullOp = useStore((s) => s.pullOp);
  const hasRemote = useStore((s) => s.remotes.length > 0);

  if (!ongoing && !bisecting && !sync) return null;

  const unmerged = (status?.entries ?? []).filter((e) => e.kind === 'unmerged').length;
  const branch = status?.branch;
  // 同步状态横幅：本地领先/落后上游时给出下一步动作（GitHub Desktop 式）
  const showSync =
    sync &&
    !ongoing &&
    !bisecting &&
    !!branch?.head &&
    !!branch.upstream &&
    (branch.ahead > 0 || branch.behind > 0);

  return (
    <>
      {ongoing && (
        <div className="ongoing-banner">
          <span className="ob-title">进行中：{ongoing}</span>
          <span className="ob-sub">
            {unmerged > 0 ? `还有 ${unmerged} 个冲突文件待解决` : '所有冲突已解决，可以继续'}
          </span>
          <span className="spacer" />
          <button className="btn small primary" onClick={() => void continueOp()}>
            继续
          </button>
          {ongoing === 'rebase' && (
            <button className="btn small" onClick={() => void skipOp()}>
              跳过此提交
            </button>
          )}
          <button className="btn small danger" onClick={() => void abortOp()}>
            中止
          </button>
        </div>
      )}

      {bisecting && (
        <div className="ongoing-banner bisect-banner">
          <span className="ob-title">进行中：二分查找（bisect）</span>
          <span className="ob-sub" title={bisectInfo ?? undefined}>
            {bisectInfo
              ? bisectInfo
              : '先在提交详情里点「好标记」确定范围，然后测试当前检出的代码并标记'}
          </span>
          <span className="spacer" />
          <button
            className="btn small primary"
            disabled={busy !== null}
            title="git bisect good：当前检出的提交表现正常"
            onClick={() => void bisectMarkOp('good')}
          >
            当前是好的
          </button>
          <button
            className="btn small danger"
            disabled={busy !== null}
            title="git bisect bad：当前检出的提交有问题"
            onClick={() => void bisectMarkOp('bad')}
          >
            当前是坏的
          </button>
          <button
            className="btn small"
            disabled={busy !== null}
            title="git bisect skip：这个提交测不了，跳过它"
            onClick={() => void bisectMarkOp('skip')}
          >
            跳过
          </button>
          <button
            className="btn small"
            disabled={busy !== null}
            title="git bisect reset：结束二分并回到原分支"
            onClick={() => void bisectResetOp()}
          >
            结束
          </button>
        </div>
      )}

      {showSync && (
        <div className="ongoing-banner sync-banner">
          <span className="ob-title">
            {branch.ahead > 0 && (
              <>
                领先 {branch.upstream} {branch.ahead} 个提交{' '}
              </>
            )}
            {branch.ahead > 0 && branch.behind > 0 && <span className="ob-sep">·</span>}
            {branch.behind > 0 && <>落后 {branch.behind} 个提交</>}
          </span>
          <span className="spacer" />
          <button
            className="btn small primary"
            disabled={busy !== null || !hasRemote}
            onClick={() => void pushOp(false)}
            title={`推送到 ${branch.upstream}`}
          >
            推送
          </button>
          {branch.behind > 0 && (
            <button
              className="btn small"
              disabled={busy !== null || !hasRemote}
              onClick={() => void pullOp('ff-only')}
              title={`从 ${branch.upstream} 拉取（仅快进）`}
            >
              拉取
            </button>
          )}
        </div>
      )}
    </>
  );
}
