import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { appendFileSync } from 'node:fs';
import { DEFAULT_ALLOWED_TOOLS } from '@efy/shared';
import type { PlatformAgentEvent } from '@efy/shared';
import { PiRpcClient, type PiRpcFrame, type PiExitInfo } from './pi-rpc-client';
import { PiEventNormalizer } from './pi-event-normalizer';
import type { ManagedPiProcessMeta, PiProcessStatus } from './types';
import type { BashPolicyConfig } from './bash-policy';

export type PiSpawnUserRole = 'admin' | 'member';
export type PiSpawnWorkspaceRole = 'owner' | 'member' | 'viewer' | 'admin';

export interface ManagedSpawnOptions {
  conversationId: string;
  userId: string;
  /** 红线 8:Pi 进程身份注入。EFY_USER_NAME。 */
  userName: string;
  /** EFY_USER_ROLE,系统级角色。 */
  userRole: PiSpawnUserRole;
  workspaceId: string;
  /** EFY_WORKSPACE_ROLE,workspace 级角色;admin 走自定义路径时填 'admin'。 */
  workspaceRole: PiSpawnWorkspaceRole;
  /** Pi child process cwd —— M4.5 起允许 workspace 子目录或 admin 白名单路径。 */
  cwd: string;
  /** --session-dir 参数。 */
  sessionDir: string;
  /**
   * 红线 10:Pi 可访问的多 root 列表(EFY_ALLOWED_PATHS)。
   * 通常 = [workspace.rootPath](member) 或 [customCwd, ...user 各 workspace.rootPath](admin)。
   */
  allowedRoots: readonly string[];
  /** --tools 列表;默认 docs/06 §3.1 的安全集合(read/grep/find/ls)。 */
  tools?: readonly string[];
  /** 是否传 --no-extensions(默认 true,docs/06 §3)。 */
  noExtensions?: boolean;
  /**
   * M7 · docs/13 §4.2 启用 skills 路径列表。
   * 每个路径会被序列化为 `--skill <path>`(可重复)。即使 noExtensions=true 也会加载。
   * EFY 启动前通过 SkillsResolverService 按 user / workspace / 默认优先级算出。
   */
  enabledSkillPaths?: readonly string[];
  /**
   * M8 · docs/14 §4 Pi extension 路径列表。
   * 每个路径会被序列化为 `--extension <path>`(可重复)。
   * 注意:Pi 0.73 不能同时 `--no-extensions` + `--extension`,
   * 因此此数组非空时 noExtensions 默认强制 false(本类内部处理)。
   */
  enabledExtensionPaths?: readonly string[];
  /** M8 · 注入到 EFY_EXTENSION_TOKEN 的 HMAC token,extension 调 EFY API 用 */
  conversationToken?: string;
  /** M8 · 注入到 EFY_API_URL,extension 调 EFY API 用(默认 http://localhost:3001) */
  apiUrl?: string;
  /**
   * M10.5 · Tavily Search API key 明文(已由 TenantLlmConfigService.getTavilyKeyForSpawn 解密)。
   * 注入到 EFY_TAVILY_API_KEY env;给系统级 web-search skill 的 bash + curl 用。
   * 未配置时传 undefined / null,env 为空字符串,SKILL.md curl 会失败提示 admin。
   */
  tavilyApiKey?: string | null;
  /** 红线 9:Pi 启动包名(默认 @mariozechner/pi-coding-agent)。 */
  piNpmPackage?: string;
  /** 红线 9:Pi 包版本(默认 0.73.1)。 */
  piVersion?: string;
  /** 显式 piBin 时走调试模式(跳过 npx),但仍加 --tool-runner npx。 */
  piBin?: string;
  /**
   * v0.2 M12 PR3 · bash 沙箱策略(注入到 EFY_BASH_POLICY env · 由 efy-bash-guard extension 读)。
   * undefined / null = 用空 config(Layer 1 仍生效 · L2/3 跳过 · L4 默认 audit)。
   */
  bashPolicyConfig?: BashPolicyConfig | null;
  /**
   * v0.2.2 M14 PR5 · 额外 env 注入(优先级低于上面定义的固定 env · 不能覆盖红线 8 字段)。
   * 用例:子 agent spawn 时注入 EFY_PARENT_CONVERSATION_ID / EFY_AGENT_DEPTH;
   * 主 agent spawn 时注入 EFY_SUBAGENT_ENABLED='true'(子 agent 不传 · 红线 40 双层防御)。
   */
  extraEnv?: Record<string, string>;
}

export interface ManagedPiProcess {
  meta: ManagedPiProcessMeta;
  client: PiRpcClient;
  normalizer: PiEventNormalizer;
}

export interface PiProcessManagerOptions {
  /** 空闲多久后回收(毫秒),默认 15 分钟。 */
  idleTimeoutMs?: number;
  /** 扫描间隔,默认 60s。 */
  reaperIntervalMs?: number;
  /**
   * streaming 状态超过此时长仍无新 frame → 视为挂死 · 强 kill 让 handlePiExit 接管 reset。
   * 默认 5 分钟。Pi 内部 LLM 长时无响应 / tool 卡死 → `agent_end` 永不 emit,reaper 之前
   * 跳过 streaming 进程导致死循环,本字段是兜底。
   */
  streamingStuckMs?: number;
}

interface InternalManagedProcess extends ManagedPiProcess {
  child: ChildProcessWithoutNullStreams;
}

export interface PiProcessEvent {
  conversationId: string;
  event: PlatformAgentEvent;
}

export interface PiProcessExitInfo extends PiExitInfo {
  conversationId: string;
}

/**
 * 进程池(docs/04 §7)。
 * - 一个 conversation 对应一个可按需启动的 Pi 子进程
 * - idle 超时回收(默认 15 min),保留 sessionFile
 * - dispose() 在 NestJS shutdown 钩子里调用,确保子进程不残留
 */
export class PiProcessManager extends EventEmitter {
  private readonly processes = new Map<string, InternalManagedProcess>();
  private readonly idleTimeoutMs: number;
  private readonly streamingStuckMs: number;
  private reaper: NodeJS.Timeout | undefined;

  constructor(opts: PiProcessManagerOptions = {}) {
    super();
    this.idleTimeoutMs = opts.idleTimeoutMs ?? 900_000;
    this.streamingStuckMs = opts.streamingStuckMs ?? 300_000;
    const interval = opts.reaperIntervalMs ?? 60_000;
    this.reaper = setInterval(() => this.reap(), interval);
    this.reaper.unref?.();
  }

  async spawn(opts: ManagedSpawnOptions): Promise<ManagedPiProcess> {
    if (this.processes.has(opts.conversationId)) {
      throw new Error(`Pi process already running for conversation ${opts.conversationId}`);
    }

    // 红线 8:任一身份字段缺失即拒绝 spawn
    const required: Array<[string, string | undefined]> = [
      ['userId', opts.userId],
      ['userName', opts.userName],
      ['userRole', opts.userRole],
      ['workspaceId', opts.workspaceId],
      ['workspaceRole', opts.workspaceRole],
      ['cwd', opts.cwd],
      ['sessionDir', opts.sessionDir],
    ];
    for (const [k, v] of required) {
      if (!v) throw new Error(`Pi spawn refused: missing ${k}`);
    }
    if (!Array.isArray(opts.allowedRoots) || opts.allowedRoots.length === 0) {
      throw new Error('Pi spawn refused: empty allowedRoots');
    }

    const tools = (opts.tools ?? DEFAULT_ALLOWED_TOOLS).join(',');
    const baseArgs = ['--mode', 'rpc', '--session-dir', opts.sessionDir, '--tools', tools];
    // M8 · Pi 0.73 文档:`--no-extensions` 禁自动发现,但 `--extension <path>` 显式仍生效。
    // 因此保持 noExtensions 默认 push,EFY 只信任 explicit extension 路径(防止扫到用户安装的别的 extension)
    if (opts.noExtensions !== false) baseArgs.push('--no-extensions');
    // M7 · 启用清单 → --skill 重复参数;Pi 0.73 支持与 --no-extensions 并存
    for (const skillPath of opts.enabledSkillPaths ?? []) {
      baseArgs.push('--skill', skillPath);
    }
    // M8 · Pi extension(efy-memory)→ --extension 重复参数 · explicit 路径与 --no-extensions 并存
    for (const extPath of opts.enabledExtensionPaths ?? []) {
      baseArgs.push('--extension', extPath);
    }
    // 红线 9:Pi 启动经 npx;`--tool-runner` 留待 Pi 端支持(0.73 暂无此 flag)

    let cmd: string;
    let args: string[];
    if (opts.piBin) {
      // 调试模式:走显式二进制路径,但 --tool-runner npx 仍生效
      cmd = opts.piBin;
      args = baseArgs;
    } else {
      const pkg = opts.piNpmPackage ?? '@mariozechner/pi-coding-agent';
      const ver = opts.piVersion ?? '0.73.1';
      cmd = 'npx';
      args = ['-y', `${pkg}@${ver}`, ...baseArgs];
    }

    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      env: {
        ...process.env,
        // v0.2.2 M14 PR5 · extraEnv 先 spread · 下面固定 env 后置 · 红线 8 字段不可被覆盖
        ...(opts.extraEnv ?? {}),
        PI_CODING_AGENT_SESSION_DIR: opts.sessionDir,
        EFY_USER_ID: opts.userId,
        EFY_USER_NAME: opts.userName,
        EFY_USER_ROLE: opts.userRole,
        EFY_WORKSPACE_ID: opts.workspaceId,
        EFY_WORKSPACE_ROOT: opts.cwd,
        EFY_WORKSPACE_ROLE: opts.workspaceRole,
        EFY_ALLOWED_PATHS: JSON.stringify(opts.allowedRoots),
        // M8 · efy-memory extension 调 EFY API 用
        EFY_CONVERSATION_ID: opts.conversationId,
        EFY_EXTENSION_TOKEN: opts.conversationToken ?? '',
        EFY_API_URL: opts.apiUrl ?? 'http://localhost:3001',
        EFY_TAVILY_API_KEY: opts.tavilyApiKey ?? '',
        // v0.2 M12 PR3 · efy-bash-guard extension 读取此 env 解析策略(红线 43-45)
        EFY_BASH_POLICY: opts.bashPolicyConfig ? JSON.stringify(opts.bashPolicyConfig) : '{}',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    }) as ChildProcessWithoutNullStreams;

    const client = new PiRpcClient(child);
    const normalizer = new PiEventNormalizer(opts.conversationId);

    // EFY_PI_STDERR_LOG · 调试用 · 把 Pi 子进程 stderr 写到指定文件(extension 的 console.warn/debug 也走这里)
    if (process.env.EFY_PI_STDERR_LOG) {
      const stderrLogPath = process.env.EFY_PI_STDERR_LOG;
      child.stderr.on('data', (chunk: Buffer) => {
        try {
          appendFileSync(
            stderrLogPath,
            `[${opts.conversationId}] ${chunk.toString()}`,
          );
        } catch {
          /* ignore */
        }
      });
    }

    const meta: ManagedPiProcessMeta = {
      conversationId: opts.conversationId,
      userId: opts.userId,
      workspaceId: opts.workspaceId,
      cwd: opts.cwd,
      sessionDir: opts.sessionDir,
      allowedRoots: opts.allowedRoots,
      startedAt: new Date(),
      lastActiveAt: new Date(),
      status: 'starting',
    };
    const managed: InternalManagedProcess = { meta, client, normalizer, child };
    this.processes.set(opts.conversationId, managed);

    client.on('frame', (frame: PiRpcFrame) => {
      meta.lastActiveAt = new Date();
      if (process.env.EFY_PI_FRAME_LOG) {
        try {
          appendFileSync(
            process.env.EFY_PI_FRAME_LOG,
            JSON.stringify({ conversationId: opts.conversationId, frame }) + '\n',
          );
        } catch {
          /* ignore */
        }
      }
      const events = normalizer.consume(frame);
      for (const event of events) {
        if (event.type === 'runtime.state') {
          meta.status = event.state as PiProcessStatus;
        }
        if (event.type === 'runtime.ready' && event.sessionFile) {
          meta.sessionFile = event.sessionFile;
        }
        this.emit('event', { conversationId: opts.conversationId, event } satisfies PiProcessEvent);
      }
    });
    client.on('parse-error', (line) => {
      this.emit('parse-error', { conversationId: opts.conversationId, line });
    });
    client.on('exit', (info: PiExitInfo) => {
      meta.status = info.code === 0 ? 'stopped' : 'error';
      this.processes.delete(opts.conversationId);
      this.emit('exit', { conversationId: opts.conversationId, ...info } satisfies PiProcessExitInfo);
    });
    client.on('error', (err: Error) => {
      meta.status = 'error';
      this.emit('error', { conversationId: opts.conversationId, error: err });
    });

    meta.status = 'ready';
    return managed;
  }

  get(conversationId: string): ManagedPiProcess | undefined {
    return this.processes.get(conversationId);
  }

  has(conversationId: string): boolean {
    return this.processes.has(conversationId);
  }

  list(): ManagedPiProcess[] {
    return Array.from(this.processes.values());
  }

  get activeCount(): number {
    return this.processes.size;
  }

  /**
   * 停止指定 conversation 的 Pi 进程。
   * 流程:abort → SIGTERM → (3s) → SIGKILL。保留 sessionFile。
   */
  async stop(conversationId: string, opts: { sendAbort?: boolean } = {}): Promise<void> {
    const managed = this.processes.get(conversationId);
    if (!managed) return;
    try {
      if (opts.sendAbort !== false && managed.client.isAlive) {
        managed.client.abort();
      }
    } catch {
      // 已经死了/管道关了 — 继续走 kill 流程
    }
    await this.killWithTimeout(managed);
    this.processes.delete(conversationId);
  }

  async stopAll(): Promise<void> {
    await Promise.allSettled(
      Array.from(this.processes.keys()).map((id) => this.stop(id, { sendAbort: true })),
    );
  }

  private async killWithTimeout(managed: InternalManagedProcess): Promise<void> {
    if (!managed.client.isAlive) return;
    managed.client.kill('SIGTERM');
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        if (managed.client.isAlive) managed.client.kill('SIGKILL');
        resolve();
      }, 3_000);
      managed.child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  private reap(): void {
    const now = Date.now();
    for (const [id, m] of this.processes) {
      const ageMs = now - m.meta.lastActiveAt.getTime();
      if (m.meta.status === 'streaming') {
        // streaming + 长时间无新 frame · 兜底 kill 让 handlePiExit 接管 reset
        // (Pi 内部挂死时 `agent_end` 永不 emit · 这是死循环兜底)
        if (ageMs > this.streamingStuckMs) {
          // eslint-disable-next-line no-console
          console.warn(
            `[PiProcessManager.reap] stuck streaming conv=${id} idle=${Math.round(ageMs / 1000)}s, force kill`,
          );
          this.stop(id, { sendAbort: false }).catch(() => {
            /* swallow */
          });
        }
        continue;
      }
      if (ageMs > this.idleTimeoutMs) {
        this.stop(id, { sendAbort: false }).catch(() => {
          /* swallow,reaper 不能因为一个失败阻塞其他 */
        });
      }
    }
  }

  /** NestJS OnApplicationShutdown 调用。 */
  async dispose(): Promise<void> {
    if (this.reaper) {
      clearInterval(this.reaper);
      this.reaper = undefined;
    }
    await this.stopAll();
  }
}
