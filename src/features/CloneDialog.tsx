import { useEffect, useRef, useState } from 'react';
import { open as openDirDialog } from '@tauri-apps/plugin-dialog';
import { useStore } from '../store';
import { cloneRepo } from '../git/ops/repo';

/**
 * 克隆远程仓库：输入 URL → 选父目录 → git clone（进度实时显示）→
 * 成功自动打开新仓库并加入最近列表。
 */
export function CloneDialog() {
  const open = useStore((s) => s.cloneOpen);
  const setOpen = useStore((s) => s.setCloneOpen);
  const openPath = useStore((s) => s.openPath);
  const repo = useStore((s) => s.repo);

  const [url, setUrl] = useState('');
  const [parent, setParent] = useState('');
  const [working, setWorking] = useState(false);
  const [progress, setProgress] = useState('');
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    setUrl('');
    setProgress('');
    setError(null);
    setWorking(false);
    abortRef.current = false;
    // 默认父目录 = 当前仓库的父目录，少一次选择
    if (repo) {
      const p = repo.path.replace(/[\\/]+$/, '');
      const i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
      if (i > 0) setParent(p.slice(0, i));
    }
  }, [open, repo]);

  if (!open) return null;
  const close = () => setOpen(false);

  const dirNameFromUrl = (u: string): string => {
    const t = u.trim().replace(/\/+$/, '');
    const last = t.split(/[/:]/).filter(Boolean).pop() ?? '';
    return last.replace(/\.git$/, '');
  };

  const pickParent = async () => {
    try {
      const dir = await openDirDialog({
        directory: true,
        multiple: false,
        title: '选择克隆到的父目录',
      });
      if (typeof dir === 'string' && dir.length > 0) setParent(dir);
    } catch {
      /* 用户取消 */
    }
  };

  const start = async () => {
    if (!url.trim() || !parent.trim() || working) return;
    setWorking(true);
    setProgress('开始克隆…');
    setError(null);
    const target = `${parent.replace(/[\\/]+$/, '')}\\${dirNameFromUrl(url)}`;
    try {
      // 用当前仓库目录作为 git 的 cwd（克隆目标由 git 自己创建）
      const res = await cloneRepo(url.trim(), target, repo?.path ?? parent);
      if (res.code !== 0) {
        setError((res.stderr || res.stdout).trim() || `git clone 退出码 ${res.code}`);
        return;
      }
      close();
      await openPath(target);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setWorking(false);
      setProgress('');
    }
  };

  return (
    <div className="modal-mask" onMouseDown={close}>
      <div className="modal clone-dialog" onMouseDown={(e) => e.stopPropagation()}>
        <div className="cd-head">
          <span className="modal-title">克隆仓库</span>
          <span className="spacer" />
          <button className="icon-btn" title="关闭（Esc）" onClick={close}>
            ✕
          </button>
        </div>

        <div className="modal-label">仓库 URL（HTTPS 或 SSH）</div>
        <input
          className="modal-input"
          value={url}
          autoFocus
          disabled={working}
          placeholder="https://github.com/user/repo.git"
          spellCheck={false}
          onChange={(e) => setUrl(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && url.trim() && parent.trim() && !working) void start();
          }}
        />

        <div className="modal-label">克隆到</div>
        <div className="clone-row">
          <input
            className="modal-input"
            value={parent}
            disabled={working}
            placeholder="选择父目录…"
            spellCheck={false}
            onChange={(e) => setParent(e.target.value)}
          />
          <button className="btn" disabled={working} onClick={() => void pickParent()}>
            选择…
          </button>
        </div>
        {url.trim() && parent.trim() && (
          <div className="clone-target hint mono">
            {parent.replace(/[\\/]+$/, '')}\\{dirNameFromUrl(url)}
          </div>
        )}

        {progress && <div className="clone-progress hint">{progress}</div>}
        {error && <div className="clone-error">{error}</div>}

        <div className="modal-actions">
          <button className="btn" onClick={close} disabled={working}>
            取消
          </button>
          <button
            className="btn primary"
            disabled={!url.trim() || !parent.trim() || working}
            onClick={() => void start()}
          >
            {working ? '克隆中…' : '克隆'}
          </button>
        </div>
      </div>
    </div>
  );
}
