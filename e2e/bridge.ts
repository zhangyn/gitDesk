/**
 * 页面内的 Tauri 桥接替身。Playwright 会把这个函数注入到每个页面（包括弹出的历史窗口），
 * 在应用代码之前执行，所以 @tauri-apps/api 看到的 window.__TAURI_INTERNALS__ 就是真的了。
 *
 * 分工：
 * - 跟窗口/事件/对话框有关的命令在这里就地处理（Rust 侧的窗口和事件插件）
 * - 其它命令（git、读写文件、文件监听）POST 给 e2e/server.ts 真实执行
 * - 事件通过一条 SSE 从服务端收回来，再按 Tauri 的约定喂给页面注册的回调
 *
 * 这个函数不能引用模块里的任何东西（注入时只剩函数体本身），配置全靠参数传进来。
 * 测试可以通过 window.__e2e 和它交互：
 * - __e2e.calls：调用过的命令和参数（断言「没有跑过 git stash」之类）
 * - __e2e.setDialog(path|null)：下一次「选择目录」对话框返回什么
 */
export function installBridge(cfg: { port: number }): void {
  type Cb = (ev: { event: string; payload: unknown; id: number }) => void;
  type Listener = { event: string; handlerId: number };

  const base = `http://127.0.0.1:${cfg.port}`;

  // 地址参数都「用到时再读」：弹出页里这个脚本可能是在最初的 about:blank 文档里跑的，
  // 那时地址还是空的，提前算好会算错
  const param = (name: string): string | null => new URLSearchParams(location.search).get(name);
  const currentLabel = (): string => (param('window') === 'history' ? 'history' : 'main');

  let nextId = 1;
  const callbacks = new Map<number, Cb>();
  const listeners = new Map<number, Listener>();
  const calls: { cmd: string; args: unknown }[] = [];
  let dialogAnswer: string | null = null;
  let historyWin: Window | null = null;
  let inFlight = 0;
  let lastActivity = performance.now();

  const post = async (route: string, body: unknown): Promise<unknown> => {
    // 用 text/plain 避开预检请求
    const res = await fetch(`${base}${route}`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
    const json = (await res.json()) as { ok: boolean; data?: unknown; error?: string };
    if (!json.ok) throw json.error ?? 'invoke failed';
    return json.data;
  };

  const deliver = (event: string, payload: unknown) => {
    for (const [id, l] of listeners) {
      if (l.event !== event) continue;
      const cb = callbacks.get(l.handlerId);
      if (cb) cb({ event, payload, id });
    }
  };

  // 事件通道在第一次有人监听时才建（Tauri 也是这时候才真正挂上监听）
  let events: EventSource | null = null;
  const connectEvents = () => {
    if (events) return;
    events = new EventSource(`${base}/events`);
    events.onmessage = (m: MessageEvent<string>) => {
      try {
        const { event, payload } = JSON.parse(m.data) as { event: string; payload: unknown };
        deliver(event, payload);
      } catch {
        /* 坏消息直接丢 */
      }
    };
  };

  const dispatch = async (cmd: string, args: Record<string, unknown> = {}): Promise<unknown> => {
    switch (cmd) {
      case 'plugin:event|listen': {
        connectEvents();
        const id = nextId++;
        listeners.set(id, { event: String(args.event), handlerId: Number(args.handler) });
        return id;
      }
      case 'plugin:event|unlisten':
        listeners.delete(Number(args.eventId));
        return null;
      case 'plugin:event|emit':
      case 'plugin:event|emit_to':
        // 和 Tauri 一样是广播：所有窗口（含自己）都会收到
        return post('/emit', { cmd: String(args.event), args: args.payload });
      case 'plugin:window|set_title':
        document.title = String(args.value);
        return null;
      case 'plugin:window|set_theme':
        document.documentElement.dataset.nativeTheme = (args.theme as string | null) ?? 'system';
        return null;
      case 'plugin:window|get_all_windows':
        return [{ label: currentLabel() }];
      case 'plugin:dialog|open':
        return dialogAnswer;
      case 'plugin:dialog|save':
      case 'plugin:dialog|message':
        return null;
      case 'open_history_window': {
        // 真实后端是开一个 Tauri 窗口（再点只聚焦，不重载）；这里是同源的弹出页面。
        // 地址上不带 repo：历史窗口的仓库要靠向主窗口「要」的事件握手拿到，和真实情况一致
        if (historyWin && !historyWin.closed) {
          historyWin.focus();
          return null;
        }
        const url = new URL(location.href);
        url.searchParams.delete('repo');
        url.searchParams.set('window', 'history');
        url.hash = '';
        historyWin = window.open(url.toString(), 'gitdesk-history');
        return null;
      }
      case 'startup_repo':
        // 相当于启动参数里带的仓库路径：用例通过地址 ?repo= 指定
        return param('repo');
      default:
        return post('/invoke', { cmd, args });
    }
  };

  const invoke = async (cmd: string, args: Record<string, unknown> = {}): Promise<unknown> => {
    calls.push({ cmd, args });
    inFlight++;
    lastActivity = performance.now();
    try {
      return await dispatch(cmd, args);
    } finally {
      inFlight--;
      lastActivity = performance.now();
    }
  };

  /** 没有在途请求、且 400ms 内没有新请求，才算稳定（测试用它等首屏加载完成） */
  const settled = () =>
    new Promise<void>((resolve) => {
      const tick = () => {
        if (inFlight === 0 && performance.now() - lastActivity > 400) resolve();
        else setTimeout(tick, 50);
      };
      tick();
    });

  Object.assign(window, {
    __TAURI_EVENT_PLUGIN_INTERNALS__: {
      unregisterListener(_event: string, eventId: number) {
        listeners.delete(eventId);
      },
    },
    __TAURI_INTERNALS__: {
      metadata: {
        get currentWindow() {
          return { label: currentLabel() };
        },
        get currentWebview() {
          const label = currentLabel();
          return { label, windowLabel: label };
        },
      },
      transformCallback(callback: Cb, once = false): number {
        const id = nextId++;
        if (once) {
          callbacks.set(id, (ev) => {
            callbacks.delete(id);
            callback(ev);
          });
        } else {
          callbacks.set(id, callback);
        }
        return id;
      },
      unregisterCallback(id: number) {
        callbacks.delete(id);
      },
      convertFileSrc(filePath: string, protocol = 'asset'): string {
        return `${protocol}://localhost/${encodeURIComponent(filePath)}`;
      },
      invoke,
    },
    __e2e: {
      calls,
      get label() {
        return currentLabel();
      },
      settled,
      setDialog(path: string | null) {
        dialogAnswer = path;
      },
    },
  });
}
