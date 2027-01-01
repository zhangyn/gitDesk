/**
 * 窗口：主窗口（工作区）和历史窗口是两个各自独立的 Tauri 窗口。
 *
 * 两个窗口各有一份 store、各自读 git，只靠事件同步两样东西：
 * - 当前仓库（主窗口开哪个，历史窗口就看哪个）
 * - 主题 / 外观这类一眼就能看出不一致的设置
 *
 * 磁盘变更通知（repo://changed）由 Rust 全局广播，两个窗口都会收到，各自刷新。
 */
import { invoke } from '@tauri-apps/api/core';
import { emit, listen, type UnlistenFn } from '@tauri-apps/api/event';
import type { Appearance } from '../ui/appearance';
import type { Theme } from '../ui/theme';

export type WindowKind = 'workbench' | 'history';

/** 与 src-tauri/src/lib.rs 里的窗口标签一致 */
export const HISTORY_LABEL = 'history';

type TauriInternals = {
  metadata?: { currentWindow?: { label?: string } };
};

/** 是不是跑在 Tauri 里（端到端测试用普通浏览器 + 桥接替身，替身也会提供这个全局对象） */
export function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

/** 当前在哪个窗口：Tauri 里按窗口标签；没有 Tauri 时按地址参数 ?window=history */
export function windowKind(): WindowKind {
  if (typeof window === 'undefined') return 'workbench';
  if (isTauri()) {
    const internals = (window as unknown as { __TAURI_INTERNALS__: TauriInternals })
      .__TAURI_INTERNALS__;
    if (internals?.metadata?.currentWindow?.label === HISTORY_LABEL) return 'history';
    return 'workbench';
  }
  return new URLSearchParams(window.location.search).get('window') === HISTORY_LABEL
    ? 'history'
    : 'workbench';
}

/* ------------------------------------------------------------------ 事件 */

/** 主窗口：当前仓库变了（null = 关闭了）。载荷 RepoEvent */
export const EV_REPO = 'gitdesk://repo';
/** 历史窗口启动时向主窗口要当前仓库；主窗口收到后回一条 EV_REPO */
export const EV_NEED_REPO = 'gitdesk://need-repo';
/** 主窗口请历史窗口选中某个提交 / stash（载荷 HistorySelectEvent） */
export const EV_HISTORY_SELECT = 'gitdesk://history-select';
/** 历史窗口加载好仓库后广播；主窗口有排队中的「看这个提交」就趁现在发过去 */
export const EV_HISTORY_READY = 'gitdesk://history-ready';
/** 主题 / 外观设置变了，另一个窗口跟着走（载荷 SettingsEvent） */
export const EV_SETTINGS = 'gitdesk://settings';

export interface RepoEvent {
  path: string | null;
}

/** 二选一：选中某个提交，或者打开某个 stash 的视图 */
export interface HistorySelectEvent {
  sha?: string;
  stash?: string;
}

export interface SettingsEvent {
  theme?: Theme;
  appearance?: Appearance;
}

/** 广播给所有窗口（包括自己）；不在 Tauri 里、或没有权限时静默 */
export async function broadcast(event: string, payload?: unknown): Promise<void> {
  if (!isTauri()) return;
  try {
    await emit(event, payload);
  } catch {
    /* 环境不支持：各窗口各自为政 */
  }
}

/** 订阅广播；返回取消订阅函数。不在 Tauri 里时永远不会触发 */
export function onBroadcast<T>(event: string, handler: (payload: T) => void): () => void {
  if (!isTauri()) return () => {};
  let unlisten: UnlistenFn | null = null;
  listen<T>(event, (ev) => handler(ev.payload))
    .then((fn) => {
      unlisten = fn;
    })
    .catch(() => {});
  return () => {
    unlisten?.();
  };
}

/**
 * 打开（或聚焦）历史窗口；不在 Tauri 里（浏览器里调试）就开一个标签页。
 * 失败时返回错误信息，由调用方显示——窗口打不开不能悄悄算了，用户会以为按钮坏了。
 */
export async function openHistoryWindow(title: string): Promise<string | null> {
  if (!isTauri()) {
    const url = new URL(window.location.href);
    url.searchParams.set('window', HISTORY_LABEL);
    url.hash = '';
    window.open(url.toString(), 'gitdesk-history');
    return null;
  }
  try {
    await invoke('open_history_window', { title });
    return null;
  } catch (e) {
    return `历史窗口打开失败：${String(e)}`;
  }
}

/** 改当前窗口的标题（历史窗口用它显示仓库名） */
export async function setWindowTitle(title: string): Promise<void> {
  if (!isTauri()) return;
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    await getCurrentWindow().setTitle(title);
  } catch {
    /* 浏览器环境或权限缺失时忽略 */
  }
}
