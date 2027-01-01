/**
 * 端到端测试用的「假 Rust 后端」。
 *
 * 界面在普通 Chromium 里跑，@tauri-apps/api 的 invoke/listen/emit 全部转到这里，
 * 由这里真实执行 git。行为对着 src-tauri/src/*.rs 抄：
 * - git_cmd.rs：注入同一组 -c 参数和环境变量，超时杀进程，返回同形状的结果
 * - read_file.rs：读文件按字节上限截断、按 NUL 判二进制；写文件只允许覆盖已有文件
 * - watch.rs：fs.watch 递归监听，350ms 合并，.git 里的变化算 git scope，其余算 worktree
 *
 * 和真实后端的差别只有两处：窗口操作（标题/主题）和对话框不在这里，在页面内的桥接里处理。
 */
import http from 'node:http';
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { watch, type FSWatcher } from 'node:fs';
import { statSync, writeFileSync, openSync, readSync, closeSync } from 'node:fs';

/** 与 git_cmd.rs 的 GIT_BASE_ARGS 一致 */
const GIT_BASE_ARGS = [
  '-c',
  'core.quotepath=false',
  '-c',
  'color.ui=false',
  '-c',
  'core.pager=cat',
  '-c',
  'credential.interactive=never',
  '-c',
  'credential.guiPrompt=false',
];

const GIT_ENV = {
  GIT_TERMINAL_PROMPT: '0',
  GIT_PAGER: 'cat',
  GCM_INTERACTIVE: 'never',
  GIT_EDITOR: 'true',
  GIT_SEQUENCE_EDITOR: 'true',
  LC_ALL: 'C',
};

const WATCH_DEBOUNCE_MS = 350;

type Json = Record<string, unknown>;

interface InvokeRequest {
  cmd: string;
  args: Json;
}

function quoteArg(s: string): string {
  const safe = s.length > 0 && [...s].every((c) => /[A-Za-z0-9_\-.,:+=/@%^~[\]{}]/.test(c));
  return safe ? s : `"${s.replace(/"/g, '\\"')}"`;
}

function formatCommand(gitPath: string, args: string[]): string {
  return [gitPath, ...GIT_BASE_ARGS, ...args].map(quoteArg).join(' ');
}

function killTree(child: ChildProcess): void {
  if (!child.pid) return;
  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      });
    } catch {
      /* 已经退了 */
    }
  } else {
    try {
      child.kill('SIGKILL');
    } catch {
      /* 已经退了 */
    }
  }
}

function runGit(req: Json, ops: Map<string, ChildProcess>): Promise<Json> {
  const started = Date.now();
  const args = (req.args as string[]) ?? [];
  const cwd = (req.cwd as string) ?? process.cwd();
  const gitPath = (req.gitPath as string) || 'git';
  const timeoutMs = Math.max(1000, Number(req.timeoutMs ?? 120_000));
  const input = (req.input as string | null) ?? null;
  const envPairs = (req.env as [string, string][] | null) ?? null;
  const opId = (req.opId as string | null) ?? `op${started}`;

  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      child = spawn(gitPath, [...GIT_BASE_ARGS, ...args], {
        cwd,
        env: { ...process.env, ...GIT_ENV, ...Object.fromEntries(envPairs ?? []) },
        windowsHide: true,
        stdio: [input !== null ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      });
    } catch (e) {
      resolve({
        code: -1,
        stdout: '',
        stderr: `无法启动 git（${String(e)}）`,
        durationMs: Date.now() - started,
        command: formatCommand(gitPath, args),
        timedOut: false,
      });
      return;
    }
    ops.set(opId, child);
    if (input !== null) child.stdin?.end(input);

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, timeoutMs);

    let stdout = '';
    let stderr = '';
    child.stdout?.setEncoding('utf8').on('data', (d: string) => (stdout += d));
    child.stderr?.setEncoding('utf8').on('data', (d: string) => (stderr += d));
    child.on('error', (e) => {
      stderr += String(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      ops.delete(opId);
      const durationMs = Date.now() - started;
      resolve({
        code: code ?? -1,
        stdout,
        stderr,
        durationMs,
        command: formatCommand(gitPath, args),
        timedOut: timedOut || durationMs >= timeoutMs,
      });
    });
  });
}

function probeGit(): Json {
  try {
    const version = execFileSync('git', [...GIT_BASE_ARGS, '--version'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    }).trim();
    let resolved = 'git';
    try {
      resolved =
        execFileSync('where', ['git'], { encoding: 'utf8', windowsHide: true })
          .split(/\r?\n/)
          .map((l) => l.trim())
          .find((l) => l.length > 0) ?? 'git';
    } catch {
      /* 非 Windows 或 where 不可用 */
    }
    return { found: true, path: resolved, version, source: 'PATH' };
  } catch {
    return { found: false, path: '', version: '', source: '' };
  }
}

function readTextFile(req: Json): Json {
  const file = String(req.path ?? '');
  const meta = statSync(file);
  if (!meta.isFile()) throw new Error(`不是普通文件：${file}`);
  const limit = Math.min(Number(req.maxBytes ?? 2 * 1024 * 1024), 16 * 1024 * 1024);
  const fd = openSync(file, 'r');
  const buf = Buffer.alloc(Math.min(limit, meta.size));
  const n = readSync(fd, buf, 0, buf.length, 0);
  closeSync(fd);
  const data = buf.subarray(0, n);
  return {
    text: data.toString('utf8'),
    binary: data.includes(0),
    truncated: meta.size > data.length,
    size: meta.size,
  };
}

function writeTextFile(req: Json): number {
  const file = String(req.path ?? '');
  if (!statSync(file).isFile()) throw new Error(`不是普通文件：${file}`);
  const content = String(req.content ?? '');
  writeFileSync(file, content, 'utf8');
  return Buffer.byteLength(content, 'utf8');
}

/* ------------------------------------------------------------------ 文件监听 */

function normalize(p: string): string {
  return p.replace(/\\/g, '/');
}

/** 与 watch.rs 的 ignored() 一致：按相对监听根目录判断 */
function ignored(rel: string): boolean {
  return (
    rel.includes('/node_modules/') ||
    rel.includes('/target/') ||
    rel.includes('/dist/') ||
    rel.includes('/.git/objects/') ||
    rel.includes('/.git/lfs/')
  );
}

function scopeOf(rel: string): 'git' | 'worktree' {
  return rel.includes('/.git/') || rel.endsWith('/.git') || rel === '.git' ? 'git' : 'worktree';
}

class RepoWatcher {
  private watcher: FSWatcher | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pending: 'git' | 'worktree' | null = null;
  private root = '';

  constructor(private readonly emit: (event: string, payload: unknown) => void) {}

  watch(root: string): void {
    this.stop();
    this.root = normalize(root).replace(/\/+$/, '').toLowerCase();
    try {
      this.watcher = watch(root, { recursive: true }, (_kind, filename) => {
        // recursive 模式下 filename 是相对监听根目录的路径，个别平台会给绝对路径
        const full = normalize(filename ?? '').toLowerCase();
        const rel = full.startsWith(this.root) ? full.slice(this.root.length) : `/${full}`;
        if (ignored(rel)) return;
        this.pending = this.pending === 'git' || scopeOf(rel) === 'git' ? 'git' : 'worktree';
        if (this.timer) clearTimeout(this.timer);
        this.timer = setTimeout(() => {
          const scope = this.pending;
          this.pending = null;
          this.timer = null;
          if (scope) this.emit('repo://changed', { scope });
        }, WATCH_DEBOUNCE_MS);
      });
      this.watcher.on('error', () => {
        /* 目录被删了等：和真实后端一样，监听失败不影响使用 */
      });
    } catch {
      this.watcher = null;
    }
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.pending = null;
    this.watcher?.close();
    this.watcher = null;
  }
}

/* -------------------------------------------------------------------- 服务 */

export interface E2EServer {
  port: number;
  /** 测试期间调用过的命令（cmd + 参数），断言「有没有跑过 stash」这类问题用 */
  readonly calls: { cmd: string; args: Json }[];
  /** 停掉文件监听（删临时仓库前要调，否则 Windows 上目录删不掉） */
  unwatch(): void;
  close(): Promise<void>;
}

export async function startServer(): Promise<E2EServer> {
  const ops = new Map<string, ChildProcess>();
  const clients = new Set<http.ServerResponse>();
  const calls: { cmd: string; args: Json }[] = [];

  const broadcast = (event: string, payload: unknown) => {
    const line = `data: ${JSON.stringify({ event, payload })}\n\n`;
    for (const res of clients) res.write(line);
  };
  const watcher = new RepoWatcher(broadcast);

  async function dispatch(cmd: string, args: Json): Promise<unknown> {
    calls.push({ cmd, args });
    switch (cmd) {
      case 'git_probe':
        return probeGit();
      case 'git_run':
        return runGit(args.req as Json, ops);
      case 'git_cancel': {
        const child = ops.get(String(args.opId));
        if (!child) return false;
        killTree(child);
        return true;
      }
      case 'read_text_file':
        return readTextFile(args.req as Json);
      case 'write_text_file':
        return writeTextFile(args.req as Json);
      case 'reveal_in_explorer':
        return null;
      case 'startup_repo':
        return null;
      case 'watch_repo':
        watcher.watch(String(args.path));
        return null;
      case 'unwatch_repo':
        watcher.stop();
        return null;
      default:
        throw new Error(`e2e 假后端不认识命令：${cmd}`);
    }
  }

  const CORS = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Cache-Control': 'no-cache',
  };

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method === 'OPTIONS') {
      res.writeHead(204, CORS).end();
      return;
    }
    if (url.pathname === '/events') {
      res.writeHead(200, {
        ...CORS,
        'Content-Type': 'text/event-stream',
        Connection: 'keep-alive',
      });
      res.write(': connected\n\n');
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }
    if (req.method === 'POST' && (url.pathname === '/invoke' || url.pathname === '/emit')) {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        void (async () => {
          try {
            const parsed = JSON.parse(body || '{}') as InvokeRequest;
            if (url.pathname === '/emit') {
              // Tauri 的 emit 是广播给所有窗口（包括自己）
              broadcast(String(parsed.cmd), parsed.args);
              res.writeHead(200, { ...CORS, 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ ok: true, data: null }));
              return;
            }
            const data = await dispatch(parsed.cmd, parsed.args);
            res.writeHead(200, { ...CORS, 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, data }));
          } catch (e) {
            res.writeHead(200, { ...CORS, 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: String((e as Error)?.message ?? e) }));
          }
        })();
      });
      return;
    }
    res.writeHead(404, CORS).end();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;

  return {
    port,
    calls,
    unwatch: () => watcher.stop(),
    close: () =>
      new Promise<void>((resolve) => {
        watcher.stop();
        for (const res of clients) res.end();
        for (const child of ops.values()) killTree(child);
        server.close(() => resolve());
      }),
  };
}
