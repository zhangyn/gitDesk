import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../store';
import { currentRefOf as currentRef, isInGraph } from '../git/revFilter';
import { promptBox } from '../ui/dialog';
import { ContextMenu, type CtxItem } from '../ui/ContextMenu';

function Section({
  title,
  count,
  action,
  children,
  defaultOpen = true,
  dense,
  onOpen,
  tip,
}: {
  title: string;
  count?: number;
  action?: React.ReactNode;
  children: React.ReactNode;
  defaultOpen?: boolean;
  dense?: boolean;
  /** 区块展开时回调（懒加载数据用，例如 Reflog） */
  onOpen?: () => void;
  /** 悬停区块标题时的说明（不用猜勾选框是干嘛的） */
  tip?: string;
}) {
  const [open, setOpen] = useState(defaultOpen);
  // 数据是异步来的：首次渲染时 count 还是 0，所以 defaultOpen 可能是 false。
  // 一旦它变成 true（有数据了），自动展开一次；用户手动收起后不再打扰。
  const autoOpened = useRef(false);
  useEffect(() => {
    if (defaultOpen && !autoOpened.current) {
      autoOpened.current = true;
      setOpen(true);
    }
  }, [defaultOpen]);

  return (
    <div className={`section${dense ? ' dense' : ''}`}>
      <div className="section-bar">
        <button
          className="section-head"
          title={tip}
          onClick={() => {
            setOpen((v) => {
              if (!v) onOpen?.();
              return !v;
            });
          }}
        >
          <span className={`chev${open ? ' open' : ''}`}>▸</span>
          <span>{title}</span>
          {typeof count === 'number' && <span className="count">{count}</span>}
        </button>
        {action && <span className="section-action">{action}</span>}
      </div>
      {open && <div className="section-body">{children}</div>}
    </div>
  );
}

/** origin/feature-x → feature-x */
function remoteToLocal(name: string): string {
  const i = name.indexOf('/');
  return i >= 0 ? name.slice(i + 1) : name;
}

/** 相对上游的领先/落后标记：>1 表示本地多 1 个提交，<2 表示本地少 2 个 */
function TrackBadge({ ahead, behind, gone }: { ahead: number; behind: number; gone: boolean }) {
  if (gone) return <span className="tr tr-gone">上游已删</span>;
  if (ahead === 0 && behind === 0) return null;
  return (
    <span className="tr">
      {ahead > 0 && <span className="tr-ahead">&gt;{ahead}</span>}
      {behind > 0 && <span className="tr-behind">&lt;{behind}</span>}
    </span>
  );
}

/**
 * 左栏的引用列表。
 * - workbench（主窗口）：分支 / 远程分支 / 标签 / Stash 四个分区默认展开，没有勾选框
 *   （勾选框是给提交图裁剪分支用的，主窗口没有提交图）；备份、Reflog 不在这里。
 * - history（历史窗口）：带勾选框，多出备份和 Reflog 两个分区。
 */
export function RefsPanel({ variant = 'history' }: { variant?: 'history' | 'workbench' }) {
  const workbench = variant === 'workbench';
  const status = useStore((s) => s.status);
  const refs = useStore((s) => s.refs);
  const stashes = useStore((s) => s.stashes);
  const backups = useStore((s) => s.backups);
  const switchBranchOp = useStore((s) => s.switchBranchOp);
  const deleteBranchOp = useStore((s) => s.deleteBranchOp);
  const createBranchOp = useStore((s) => s.createBranchOp);
  const createTrackingBranchOp = useStore((s) => s.createTrackingBranchOp);
  const openStash = useStore((s) => s.openStash);
  const openCompare = useStore((s) => s.openCompare);
  const createTagOp = useStore((s) => s.createTagOp);
  const deleteTagOp = useStore((s) => s.deleteTagOp);
  const stashApplyOp = useStore((s) => s.stashApplyOp);
  const stashDropOp = useStore((s) => s.stashDropOp);
  const stashSaveOp = useStore((s) => s.stashSaveOp);
  const restoreBackupOp = useStore((s) => s.restoreBackupOp);
  const deleteRemoteBranchOp = useStore((s) => s.deleteRemoteBranchOp);
  const graphPicked = useStore((s) => s.graphPicked);
  const toggleGraphRef = useStore((s) => s.toggleGraphRef);
  const showAllGraphRefs = useStore((s) => s.showAllGraphRefs);
  const showOnlyCurrentGraphRef = useStore((s) => s.showOnlyCurrentGraphRef);
  const reflog = useStore((s) => s.reflog);
  const loadReflog = useStore((s) => s.loadReflog);
  const openCommit = useStore((s) => s.openCommit);
  const renameBranchOp = useStore((s) => s.renameBranchOp);
  const setUpstreamOp = useStore((s) => s.setUpstreamOp);
  const unsetUpstreamOp = useStore((s) => s.unsetUpstreamOp);
  const busy = useStore((s) => s.busy);

  // 分支/远程/标签多时一个过滤框比逐组翻找快得多（SmartGit 的 speed search 思路）
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const match = (name: string): boolean => !q || name.toLowerCase().includes(q);

  const branches = refs.filter((r) => r.kind === 'branch' && match(r.name));
  const remotes = refs.filter((r) => r.kind === 'remote' && match(r.name));
  const tags = refs.filter((r) => r.kind === 'tag' && match(r.name));
  const shownStashes = stashes.filter((s) => match(s.ref) || match(s.subject));
  const head = status?.branch.head ?? null;

  const curRef = currentRef(head);
  const inGraph = useCallback(
    (fullName: string) => isInGraph(graphPicked, fullName, curRef),
    [graphPicked, curRef],
  );
  /** 分支行右键菜单（重命名/跟踪上游/对比/删除） */
  const [branchCtx, setBranchCtx] = useState<{
    x: number;
    y: number;
    name: string;
    fullName: string;
    upstream: string;
    current: boolean;
  } | null>(null);

  const branchCtxItems: CtxItem[] = useMemo(() => {
    if (!branchCtx) return [];
    const { name, upstream, current } = branchCtx;
    const dis = busy !== null;
    const items: CtxItem[] = [];
    if (!current) {
      items.push({
        label: '切换到此分支',
        onClick: () => void switchBranchOp(name),
        disabled: dis,
      });
    }
    items.push({
      label: '重命名…',
      sepBefore: true,
      disabled: dis,
      onClick: async () => {
        const nn = await promptBox({
          title: `重命名分支 ${name}`,
          label: '新分支名',
          initial: name,
          okText: '重命名',
        });
        if (nn && nn.trim() !== name) void renameBranchOp(name, nn.trim());
      },
    });
    if (upstream) {
      items.push({
        label: `停止跟踪 ${upstream}`,
        sepBefore: true,
        disabled: dis,
        onClick: () => void unsetUpstreamOp(name),
      });
    } else {
      // 没上游：从远程分支里选一个设为跟踪目标
      for (const r of remotes.slice(0, 6)) {
        const local = remoteToLocal(r.name);
        if (local === name) {
          items.push({
            label: `跟踪上游 ${r.name}`,
            sepBefore: true,
            disabled: dis,
            onClick: () => void setUpstreamOp(name, r.name),
          });
        }
      }
    }
    if (!current) {
      items.push({
        label: `与当前分支对比`,
        onClick: () => void openCompare(head ?? 'HEAD', name),
      });
      items.push({
        label: '删除分支…',
        danger: true,
        disabled: dis,
        onClick: () => void deleteBranchOp(name),
      });
    }
    return items;
  }, [
    branchCtx,
    busy,
    remotes,
    head,
    switchBranchOp,
    renameBranchOp,
    setUpstreamOp,
    unsetUpstreamOp,
    openCompare,
    deleteBranchOp,
  ]);

  /** origin/feature-x → 删远端要拆成 remote=origin + branch=feature-x */
  const deleteRemoteRef = (name: string) => {
    const i = name.indexOf('/');
    if (i <= 0) return;
    void deleteRemoteBranchOp(name.slice(0, i), name.slice(i + 1));
  };

  const newBranch = async () => {
    const name = await promptBox({
      title: '新建分支',
      label: '分支名（会立即切换过去）',
      placeholder: 'feature/xxx',
      okText: '创建',
    });
    if (name) await createBranchOp(name.trim());
  };

  const newTag = async () => {
    const name = await promptBox({
      title: '新建标签',
      label: '标签名（打在当前 HEAD 上）',
      placeholder: 'v1.0.0',
      okText: '下一步',
    });
    if (!name) return;
    const message = await promptBox({
      title: `标签 ${name} 的说明`,
      label: '留空 = 轻量标签；填写 = 附注标签',
      okText: '创建',
    });
    await createTagOp(name.trim(), message ?? '');
  };

  const newStash = async () => {
    const message = await promptBox({
      title: '保存 stash',
      label: '说明（可选，包含未跟踪文件）',
      okText: '保存',
    });
    await stashSaveOp(message ?? '');
  };

  return (
    <div className="refs-inner">
      {refs.length + stashes.length + backups.length > 6 && (
        <div className="changes-filter refs-filter">
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="过滤分支 / 标签 / stash…"
            spellCheck={false}
          />
        </div>
      )}
      <Section
        title="本地分支"
        tip={
          workbench
            ? '双击切换到该分支；右键有重命名、上游、对比、删除'
            : '勾选框控制该分支是否参与上方提交图：取消勾选后，这条分支独有的提交从图里消失、泳道收起；已合并进其他分支的提交仍会显示（通过别的分支仍可达）。用来在多分支仓库里收起不关心的开发线。当前分支始终显示。双击分支切换检出。'
        }
        count={branches.length}
        action={
          <span className="ref-bulk">
            {!workbench && (
              <>
                <button
                  className="mini-text"
                  title="所有分支都参与提交图"
                  onClick={() => void showAllGraphRefs()}
                >
                  全部
                </button>
                <button
                  className="mini-text"
                  title="只让当前分支参与提交图（默认）"
                  onClick={() => void showOnlyCurrentGraphRef()}
                >
                  当前
                </button>
              </>
            )}
            <button className="icon-btn" title="新建分支" onClick={() => void newBranch()}>
              +
            </button>
          </span>
        }
      >
        {branches.map((b) => {
          const current = b.name === head;
          const checked = inGraph(b.fullName);
          return (
            <div
              key={b.name}
              className={`ref-row${current ? ' is-current' : ''}`}
              title={`${b.name}${b.upstream ? `\n上游：${b.upstream}` : '\n没有上游分支'}\n双击切换到该分支`}
            >
              {!workbench && (
                <input
                  type="checkbox"
                  className="ref-check"
                  checked={checked}
                  disabled={current}
                  title={
                    current
                      ? '当前分支始终参与提交图'
                      : checked
                        ? '参与提交图（取消勾选可收起这条开发线）'
                        : '未参与提交图（勾选把它加进图里）'
                  }
                  onChange={() => void toggleGraphRef(b.fullName)}
                />
              )}
              <button
                className="ref-main"
                onDoubleClick={() => void switchBranchOp(b.name)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setBranchCtx({
                    x: e.clientX,
                    y: e.clientY,
                    name: b.name,
                    fullName: b.fullName,
                    upstream: b.upstream,
                    current,
                  });
                }}
              >
                <span className="dot dot-branch" />
                <span className="ref-name">{b.name}</span>
                <TrackBadge ahead={b.ahead} behind={b.behind} gone={b.gone} />
                {current && <span className="ref-cur">HEAD</span>}
              </button>
              {!current && (
                <span className="row-actions">
                  <button
                    className="icon-btn"
                    title="与当前分支对比"
                    onClick={() => void openCompare(head ?? 'HEAD', b.name)}
                  >
                    ⧉
                  </button>
                  <button
                    className="icon-btn danger"
                    title="删除分支"
                    onClick={() => void deleteBranchOp(b.name)}
                  >
                    ✕
                  </button>
                </span>
              )}
            </div>
          );
        })}
      </Section>

      <Section
        title="远程分支"
        tip={
          workbench
            ? '双击检出为本地分支'
            : '勾选框控制该远程分支是否参与提交图。双击检出为本地分支。'
        }
        count={remotes.length}
        defaultOpen={workbench}
      >
        {remotes.length === 0 && <div className="empty-hint small">无</div>}
        {remotes.map((r) => (
          <div
            key={r.name}
            className="ref-row remote-row"
            title={`${r.name}\n双击检出为本地分支`}
            onDoubleClick={async () => {
              const local = await promptBox({
                title: `检出 ${r.name}`,
                label: '本地分支名（不存在就创建并跟踪该远程分支）',
                initial: remoteToLocal(r.name),
                okText: '检出',
              });
              if (local) await createTrackingBranchOp(local.trim(), r.name);
            }}
          >
            {!workbench && (
              <input
                type="checkbox"
                className="ref-check"
                checked={inGraph(r.fullName)}
                title={
                  inGraph(r.fullName)
                    ? '参与提交图（取消勾选可收起这条远程开发线）'
                    : '未参与提交图（勾选把它加进图里）'
                }
                onChange={() => void toggleGraphRef(r.fullName)}
              />
            )}
            <span className="dot dot-remote" />
            <span className="ref-name">{r.name}</span>
            <span className="row-actions">
              <button
                className="icon-btn"
                title="检出为本地分支"
                onClick={async () => {
                  const local = await promptBox({
                    title: `检出 ${r.name}`,
                    label: '本地分支名（不存在就创建并跟踪该远程分支）',
                    initial: remoteToLocal(r.name),
                    okText: '检出',
                  });
                  if (local) await createTrackingBranchOp(local.trim(), r.name);
                }}
              >
                ⤓
              </button>
              <button
                className="icon-btn danger"
                title={`删除远端分支 ${r.name}`}
                onClick={() => deleteRemoteRef(r.name)}
              >
                ✕
              </button>
            </span>
          </div>
        ))}
      </Section>

      <Section
        title="标签"
        count={tags.length}
        defaultOpen={workbench}
        action={
          <button className="icon-btn" title="新建标签" onClick={() => void newTag()}>
            +
          </button>
        }
      >
        {tags.length === 0 && <div className="empty-hint small">无</div>}
        {tags.map((t) => (
          <div key={t.name} className="ref-row" title={`${t.name}\n单击在提交历史里查看这个提交`}>
            <span className="dot dot-tag" />
            <button className="ref-name ref-link" onClick={() => void openCommit(t.sha)}>
              {t.name}
            </button>
            <span className="row-actions">
              <button
                className="icon-btn danger"
                title="删除标签"
                onClick={() => void deleteTagOp(t.name)}
              >
                ✕
              </button>
            </span>
          </div>
        ))}
      </Section>

      <Section
        title="Stash"
        count={shownStashes.length}
        defaultOpen={workbench}
        tip={workbench ? '单击查看内容（在提交历史窗口里）· 双击 Pop' : undefined}
        action={
          <button className="icon-btn" title="保存 stash" onClick={() => void newStash()}>
            +
          </button>
        }
      >
        {shownStashes.length === 0 && <div className="empty-hint small">无</div>}
        {shownStashes.map((s) => (
          <div
            key={s.ref}
            className="ref-row stash-row-item"
            title={`${s.ref}\n${s.subject}\n单击查看内容 · 双击 Pop`}
          >
            <button
              className="ref-main"
              onClick={() => void openStash(s.ref)}
              onDoubleClick={() => void stashApplyOp(s.ref, true)}
            >
              <span className="dot dot-stash" />
              <span className="ref-name">{s.subject || s.ref}</span>
              <span className="stash-ref mono">{s.ref}</span>
            </button>
            <span className="row-actions">
              <button
                className="icon-btn"
                title="Pop（应用并删除）"
                onClick={() => void stashApplyOp(s.ref, true)}
              >
                ⤓
              </button>
              <button
                className="icon-btn"
                title="应用但保留 stash"
                onClick={() => void stashApplyOp(s.ref, false)}
              >
                ↩
              </button>
              <button
                className="icon-btn danger"
                title="删除 stash"
                onClick={() => void stashDropOp(s.ref)}
              >
                ✕
              </button>
            </span>
          </div>
        ))}
      </Section>

      {!workbench && (
        <>
          <Section title="备份" count={backups.length} defaultOpen={false}>
            {backups.length === 0 && (
              <div className="empty-hint small">丢弃/恢复类操作前会自动快照</div>
            )}
            {backups.map((b) => (
              <div key={b.ref} className="ref-row" title={`${b.ref}\n${b.sha}`}>
                <span className="dot dot-backup" />
                <span className="ref-name mono">{b.ref.replace('refs/gitdesk/backups/', '')}</span>
                <span className="row-actions">
                  <button
                    className="icon-btn"
                    title="恢复这份备份"
                    onClick={() => void restoreBackupOp(b.sha)}
                  >
                    ↩
                  </button>
                </span>
              </div>
            ))}
          </Section>

          <Section
            title="Reflog"
            count={reflog.length}
            defaultOpen={false}
            onOpen={() => {
              if (reflog.length === 0) void loadReflog();
            }}
            action={
              <button
                className="icon-btn"
                title="重新读取 HEAD 移动记录"
                onClick={() => void loadReflog()}
              >
                ↻
              </button>
            }
          >
            {reflog.length === 0 && <div className="empty-hint small">还没有记录；点 ↻ 读取</div>}
            {reflog.map((e, i) => (
              <div key={i} className="ref-row" title={`${e.message}\n${e.sha}\n单击查看这个提交`}>
                <button className="ref-main" onClick={() => void openCommit(e.sha)}>
                  <span className="dot dot-backup" />
                  <span className="ref-name">{e.message}</span>
                  <span className="stash-ref mono">{e.sha.slice(0, 7)}</span>
                </button>
              </div>
            ))}
          </Section>
        </>
      )}

      {branchCtx && (
        <ContextMenu
          x={branchCtx.x}
          y={branchCtx.y}
          items={branchCtxItems}
          onClose={() => setBranchCtx(null)}
        />
      )}
    </div>
  );
}
