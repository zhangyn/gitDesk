import { useSyncExternalStore } from 'react';
import type { DiffMode } from './DiffView';

const MODE_KEY = 'gitdesk.diffMode';
const listeners = new Set<() => void>();
let current: DiffMode | null = null;

function readMode(): DiffMode {
  if (current) return current;
  try {
    current = localStorage.getItem(MODE_KEY) === 'unified' ? 'unified' : 'split';
  } catch {
    current = 'split';
  }
  return current;
}

function writeMode(mode: DiffMode): void {
  current = mode;
  try {
    localStorage.setItem(MODE_KEY, mode);
  } catch {
    /* 忽略配额错误 */
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * diff 视图模式（分栏 / 统一）的共享状态。
 * 中间面板和放大弹窗各有一组切换按钮，必须读写同一份状态；只读 localStorage
 * 不会触发另一处重渲染，所以这里用外部 store 订阅同步。
 */
export function useDiffMode(): [DiffMode, (mode: DiffMode) => void] {
  const mode = useSyncExternalStore(subscribe, readMode, (): DiffMode => 'split');
  return [mode, writeMode];
}
