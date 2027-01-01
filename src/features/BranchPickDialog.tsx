import { useEffect, useMemo, useState } from 'react';
import { useStore } from '../store';
import type { RefEntry } from '../types';
import { IconBranch } from '../ui/icons';

/**
 * 选一个分支来合并 / 变基（工具栏「更多」菜单里点出来的）。
 * 带搜索框，↑↓ 移动、Enter 确认、Esc 取消——分支多的时候不用拿鼠标一条条找。
 */
export function BranchPickDialog({
  kind,
  onClose,
}: {
  kind: 'merge' | 'rebase';
  onClose: () => void;
}) {
  const refs = useStore((s) => s.refs);
  const branch = useStore((s) => s.status?.branch.head) ?? null;
  const busy = useStore((s) => s.busy);
  const mergeBranchOp = useStore((s) => s.mergeBranchOp);
  const rebaseOntoOp = useStore((s) => s.rebaseOntoOp);

  const branches = useMemo(
    () => refs.filter((r) => r.kind === 'branch' && r.name !== branch),
    [refs, branch],
  );
  const [query, setQuery] = useState('');
  const [squash, setSquash] = useState(false);
  const q = query.trim().toLowerCase();
  const filtered = branches.filter((b) => b.name.toLowerCase().includes(q));
  const [index, setIndex] = useState(0);
  // 过滤后列表变了，高亮别停在越界的位置
  useEffect(() => setIndex(0), [q, branches.length]);
  const current: RefEntry | undefined = filtered[index];

  const execute = (target: RefEntry) => {
    if (busy !== null) return;
    onClose();
    if (kind === 'merge') void mergeBranchOp(target.name, squash);
    else void rebaseOntoOp(target.name);
  };
  const run = () => {
    if (current) execute(current);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setIndex((i) => Math.min(filtered.length - 1, i + 1));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setIndex((i) => Math.max(0, i - 1));
      } else if (e.key === 'Enter') {
        // 输入法正在组词时的 Enter 是「上屏」，不是确认
        if (e.isComposing) return;
        e.preventDefault();
        run();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filtered.length, current, squash, busy, onClose]);

  return (
    <div className="modal-mask" onMouseDown={onClose}>
      <div className="modal branch-pick" onMouseDown={(e) => e.stopPropagation()}>
        <div className="cd-head">
          <span className="modal-title">
            {kind === 'merge'
              ? `合并到 ${branch ?? '当前分支'}`
              : `把 ${branch ?? '当前分支'} 变基到`}
          </span>
          <span className="spacer" />
          <button className="icon-btn" title="关闭（Esc）" onClick={onClose}>
            ✕
          </button>
        </div>

        <input
          className="modal-input pick-search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索分支…（↑↓ 选择，Enter 确认）"
          spellCheck={false}
          autoFocus
        />

        <div className="pick-list">
          {filtered.length === 0 && <div className="menu-empty">没有其它分支</div>}
          {filtered.map((b, i) => (
            <button
              key={b.name}
              className={`pick-row${i === index ? ' is-on' : ''}`}
              onMouseEnter={() => setIndex(i)}
              onClick={() => execute(b)}
              title={`${b.name}${b.upstream ? `\n上游：${b.upstream}` : ''}`}
            >
              <IconBranch size={12} />
              <span className="pick-name">{b.name}</span>
              {b.ahead > 0 && <span className="tr-ahead">&gt;{b.ahead}</span>}
              {b.behind > 0 && <span className="tr-behind">&lt;{b.behind}</span>}
            </button>
          ))}
        </div>

        {kind === 'merge' && (
          <label
            className="chk pick-option"
            title="git merge --squash：改动进暂存区，不产生合并提交"
          >
            <input type="checkbox" checked={squash} onChange={(e) => setSquash(e.target.checked)} />
            Squash 合并（不建合并提交）
          </label>
        )}

        <div className="modal-actions">
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button className="btn primary" disabled={!current || busy !== null} onClick={run}>
            {kind === 'merge' ? '合并' : '变基'}
          </button>
        </div>
      </div>
    </div>
  );
}
