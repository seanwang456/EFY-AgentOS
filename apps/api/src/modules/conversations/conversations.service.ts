import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  type OnModuleInit,
} from '@nestjs/common';
import { mkdir, realpath, rename, rm, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Prisma } from '@efy/db';
import { PrismaService } from '../db/prisma.service';
import { EventBusService } from '../stream/event-bus.service';
import { UserStreamService } from '../stream/user-stream.service';
import { env } from '../../config/env';
import {
  RuntimeRegistry,
  type AgentProcess,
  type AgentRuntime,
  type PiProcessEvent,
  type PiSpawnWorkspaceRole,
  type BashPolicyConfig,
} from '@efy/pi-runtime';
import {
  assertInsideWorkspace,
  assertNotInForbiddenRoot,
  assertSessionFileInsideSessionDir,
} from '@efy/storage';
import {
  DEFAULT_ALLOWED_TOOLS,
  WRITE_TOOLS,
  PiNotConnectedError,
  type PlatformAgentEvent,
} from '@efy/shared';

/**
 * Conversation.allowedToolsOverride 允许的工具白名单。
 * - 红线 3 默认集合不含 bash(`DEFAULT_ALLOWED_TOOLS` + `WRITE_TOOLS`)
 * - `bash` 允许 per-conversation 显式启用(任意用户可选,前端默认不勾),
 *   启用时强制落 AuditLog `conversation.create.bash_enabled`,运行时拦截留 P2
 */
const ALLOWED_OVERRIDE_TOOLS: ReadonlySet<string> = new Set([
  ...DEFAULT_ALLOWED_TOOLS,
  ...WRITE_TOOLS,
  'bash',
]);
import type { CurrentUser } from '../auth/types';
import { SkillsResolverService } from '../skills/skills-resolver.service';
import { TenantLlmConfigService } from '../tenant-llm-config/tenant-llm-config.service';
import { AuxLlmService } from '../aux-llm/aux-llm.service';
import { generateExtensionToken } from '../memories/extension-token.util';
import type { ExtensionContext } from '../memories/extension-token.guard';
import type {
  SubagentKillReason,
  SubagentSpawnResponse,
  SubagentStatusResponse,
} from '../subagent/types';

/**
 * M8 · efy-memory extension 绝对路径(packages/pi-runtime/extensions/efy-memory.ts)
 * 在 dev/prod 都解析到源文件 — Pi 0.73 内置 tsx 支持 .ts 扩展。
 */
const EFY_MEMORY_EXTENSION_PATH = path.resolve(
  __dirname,
  '..',
  '..',
  '..',
  '..',
  '..',
  'packages',
  'pi-runtime',
  'extensions',
  'efy-memory.ts',
);

/**
 * v0.2 M13 PR3 · efy-session-search extension 绝对路径。
 * 暴露 session_search 工具给主 agent,LLM 主动调用查历史对话。
 */
const EFY_SESSION_SEARCH_EXTENSION_PATH = path.resolve(
  __dirname,
  '..',
  '..',
  '..',
  '..',
  '..',
  'packages',
  'pi-runtime',
  'extensions',
  'efy-session-search.ts',
);

/**
 * v0.2 M12 PR3 · efy-bash-guard extension 绝对路径。
 * Pi `tool_call` hook 拦 bash 危险命令 · 复用 src/bash-policy.ts 四层策略。
 */
const EFY_BASH_GUARD_EXTENSION_PATH = path.resolve(
  __dirname,
  '..',
  '..',
  '..',
  '..',
  '..',
  'packages',
  'pi-runtime',
  'extensions',
  'efy-bash-guard.ts',
);

/**
 * v0.2.1 PR6 · efy-resources extension 绝对路径。
 * `before_agent_start` 检测 .efy/ 存在 → systemPrompt 注入资源系统强约束。
 * 条件加载由 extension 自身做(existsSync) · service 端无需特殊判断。
 */
const EFY_RESOURCES_EXTENSION_PATH = path.resolve(
  __dirname,
  '..',
  '..',
  '..',
  '..',
  '..',
  'packages',
  'pi-runtime',
  'extensions',
  'efy-resources.ts',
);

/**
 * v0.2.2 M15 PR3 · efy-mcp-bridge extension 绝对路径。
 * `before_agent_start` 拉 /api/extensions/mcp/tools 注册 mcp_<slug>_<tool> 工具;
 * `before_tool_call` 拦截 mcp_* 转发 /api/extensions/mcp/call。
 * 无 MCP server 时空载入(extension 自身 early-return)· 不阻塞 Pi 启动(红线 49)。
 */
const EFY_MCP_BRIDGE_EXTENSION_PATH = path.resolve(
  __dirname,
  '..',
  '..',
  '..',
  '..',
  '..',
  'packages',
  'pi-runtime',
  'extensions',
  'efy-mcp-bridge.ts',
);

/**
 * v0.2.2 M14 PR5 · efy-subagent extension 绝对路径(红线 42 · gate 在 EFY_SUBAGENT_ENABLED env)。
 * 暴露 spawn_subagent tool 给主 agent · 调 /api/extensions/subagent/{spawn,status,kill}。
 * env gate 内置在 extension 自身(`EFY_SUBAGENT_ENABLED !== 'true'` 时不 registerTool)。
 */
const EFY_SUBAGENT_EXTENSION_PATH = path.resolve(
  __dirname,
  '..',
  '..',
  '..',
  '..',
  '..',
  'packages',
  'pi-runtime',
  'extensions',
  'efy-subagent.ts',
);

interface PersistedBashSandboxRules {
  customBlockPatterns?: string[];
  networkAuditEnabled?: boolean;
  /** v0.2 M12 PR4 修订 · admin 显式整体关沙箱(红线 44 例外) */
  disabled?: boolean;
}

function buildBashPolicyConfig(
  runtimeConfig: { bashSandboxRules: Prisma.JsonValue | null },
  allowedRoots: readonly string[],
  readonlyRoots: readonly string[] = [],
): BashPolicyConfig {
  const rules = (runtimeConfig.bashSandboxRules ?? null) as PersistedBashSandboxRules | null;
  return {
    allowedPaths: [...allowedRoots],
    readonlyPaths: [...readonlyRoots],
    customBlockPatterns: rules?.customBlockPatterns ?? [],
    networkAuditEnabled: rules?.networkAuditEnabled ?? true,
    disabled: rules?.disabled === true,
  };
}

export interface CreateConversationDto {
  workspaceId?: string;
  cwdSubpath?: string;
  customCwd?: string;
  title?: string;
  thinkingLevel?: 'off' | 'low' | 'medium' | 'high';
  /**
   * M7 PR5 · 本会话工具白名单覆盖。空数组 = 不覆盖(沿用 RuntimeConfig.allowedTools);
   * 非空 = 本会话只用这些工具(子集校验 + bash 过滤仍在 computeTools 内)。
   * spawn 时锁定,运行期不可改;改需要新建会话(同 skill lazy 策略)。
   */
  allowedTools?: string[];
}

interface ResolvedCwd {
  workspaceId: string;
  workspaceName: string;
  workspaceRootPath: string;
  cwd: string;
  workspaceRole: PiSpawnWorkspaceRole;
  allowedRoots: string[];
  isCustomCwd: boolean;
}

@Injectable()
export class ConversationsService implements OnModuleInit {
  private readonly logger = new Logger(ConversationsService.name);
  /** conversationId → 最近一次发送时选择的 thinkingLevel(off 时关闭 thinking 显示) */
  private readonly thinkingLevelByConv = new Map<string, 'off' | 'low' | 'medium' | 'high'>();
  /** 每个 conversation 一条串行 promise 链,保证 SSE 事件顺序与 Pi frame 顺序一致 */
  private readonly eventQueues = new Map<string, Promise<void>>();

  /** streaming 期间累积 content buffer,定期 flush 到 DB(防刷新丢失) */
  private readonly contentBuffers = new Map<string, { messageId: string; content: string; timer: ReturnType<typeof setTimeout> | null }>();
  private static readonly FLUSH_INTERVAL_MS = 2_000;

  /** 正在 abort 的 conversation:期间忽略 delta 持久化,防止 interrupted 状态被覆盖 */
  private readonly abortingConvs = new Set<string>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: RuntimeRegistry,
    private readonly bus: EventBusService,
    private readonly skillsResolver: SkillsResolverService,
    private readonly llmCfg: TenantLlmConfigService,
    private readonly auxLlm: AuxLlmService,
    private readonly userStream: UserStreamService,
  ) {}

  /**
   * v0.2 M16 PR3-4 · 默认 runtime 的便捷 accessor。
   *
   * - PR-S2.4 起 hot path 通过 RuntimeRegistry 切;
   * - PR-S2.5 起 spawn(create + ensurePiProcess)严格按 conv.runtime 派发(红线 51);
   * - 池级订阅(onModuleInit)+ stop/get/has 类操作(archive/abort/delete/resetRuntime/
   *   awaitSessionFile)目前仍走 default · 单 runtime('pi')行为等价;v0.3 加新 runtime
   *   时需改成按 conv.runtime 拿(进程 stop 必须用启动时同一 runtime)。
   */
  private get pi(): AgentRuntime {
    return this.registry.getDefault();
  }

  onModuleInit(): void {
    // 启动时清孤儿 streaming · 上次 api 进程(node --watch reload / SIGTERM / crash)
    // 直接杀掉了所有 Pi 子进程,DB 里仍有 conv.runtimeStatus='streaming/starting' +
    // message.status='streaming/pending' 的死状态 · 前端 spinner 永不消失 · 用户无法继续。
    // 重置这些到 idle / interrupted,前端刷新即恢复可用。
    void this.reconcileOrphanedRuntimeStates();

    this.pi.on('event', ({ conversationId, event }: PiProcessEvent) => {
      const prev = this.eventQueues.get(conversationId) ?? Promise.resolve();
      const next = prev
        .then(() => this.persistAndBroadcast(conversationId, event))
        .catch((err) => {
          this.logger.error(`persist event failed (${conversationId}): ${(err as Error).message}`);
        });
      this.eventQueues.set(conversationId, next);
    });
    this.pi.on('exit', ({ conversationId, code, signal }) => {
      this.logger.warn(`Pi process for ${conversationId} exited code=${code} signal=${signal}`);
      void this.handlePiExit(conversationId, code === 0 ? 'stopped' : 'error');
    });
  }

  /** 启动时清孤儿:streaming/starting 的 conv 没真活的 Pi 进程对应,reset 之 */
  private async reconcileOrphanedRuntimeStates(): Promise<void> {
    try {
      const convs = await this.prisma.conversation.updateMany({
        where: { runtimeStatus: { in: ['streaming', 'starting'] } },
        data: { runtimeStatus: 'idle' },
      });
      const msgs = await this.prisma.message.updateMany({
        where: { status: { in: ['streaming', 'pending'] } },
        data: { status: 'interrupted' },
      });
      if (convs.count > 0 || msgs.count > 0) {
        this.logger.log(
          `reconcile orphans on boot: conv ${convs.count} streaming→idle, msg ${msgs.count} streaming→interrupted`,
        );
      }
    } catch (err) {
      this.logger.warn(`reconcileOrphanedRuntimeStates failed: ${(err as Error).message}`);
    }
  }

  /** Pi 进程退出时统一清理:conv.runtimeStatus + 把残留 streaming message 标 interrupted + 通知前端 */
  private async handlePiExit(conversationId: string, runtimeStatus: 'stopped' | 'error'): Promise<void> {
    try {
      await this.prisma.conversation.update({
        where: { id: conversationId },
        data: { runtimeStatus },
      });
      const r = await this.prisma.message.updateMany({
        where: { conversationId, status: { in: ['streaming', 'pending'] } },
        data: { status: 'interrupted' },
      });
      if (r.count > 0) {
        this.logger.warn(
          `Pi exit cleanup: ${conversationId} marked ${r.count} streaming msg(s) as interrupted`,
        );
      }
      // 通知前端:推 runtime.state 让 ChatPage 收到后立刻清 streaming spinner
      this.bus.publish(conversationId, {
        type: 'runtime.state',
        state: runtimeStatus,
      });

      // v0.2.2 M14 PR5 · 主 agent(agentDepth=0)Pi 异常退出 → 级联 kill 子 agent
      //  · 只对 error 级联 · stopped 是用户主动 archive 走 archive() 钩子已处理
      //  · 跳过 status != 'active' 的主 conv(archive() / delete() 等主流程已经 cascade · 避免冗余 AuditLog 双写 race)
      if (runtimeStatus === 'error') {
        const conv = await this.prisma.conversation.findUnique({
          where: { id: conversationId },
          select: { agentDepth: true, userId: true, tenantId: true, status: true },
        });
        if (conv && conv.agentDepth === 0 && conv.status === 'active') {
          const userCtx = await this.loadCurrentUser(conv.userId, conv.tenantId).catch(
            () => null,
          );
          if (userCtx) {
            await this.cascadeKillSubagents(
              userCtx,
              conversationId,
              'parent_errored',
            );
          }
        }
      }
    } catch (err) {
      this.logger.error(`handlePiExit(${conversationId}) failed: ${(err as Error).message}`);
    }
  }

  async list(
    user: CurrentUser,
    opts: {
      status?: 'active' | 'archived' | 'deleted' | 'all';
      q?: string;
      limit?: number;
      cursor?: string;
    } = {},
  ) {
    const take = opts.limit ?? 50;
    const archivedOnly = opts.status === 'archived';

    // 1. status 过滤:'all' 不过滤,具体值精确匹配,默认排除 deleted
    let statusWhere: Prisma.ConversationWhereInput = {};
    if (opts.status && opts.status !== 'all') {
      statusWhere = { status: opts.status };
    } else if (!opts.status) {
      statusWhere = { status: { not: 'deleted' } };
    }

    // 2. q 搜索:title / cwd 子串 (ILIKE)
    let qWhere: Prisma.ConversationWhereInput = {};
    if (opts.q) {
      qWhere = {
        OR: [
          { title: { contains: opts.q, mode: 'insensitive' } },
          { cwd: { contains: opts.q, mode: 'insensitive' } },
        ],
      };
    }

    // 3. cursor:Base64URL(JSON({ sortKey, id }))。sortKey=archivedOnly ? archivedAt : updatedAt
    let cursorWhere: Prisma.ConversationWhereInput = {};
    if (opts.cursor) {
      try {
        const decoded = JSON.parse(
          Buffer.from(opts.cursor, 'base64url').toString('utf8'),
        ) as { sortKey: string; id: string };
        const sortDate = new Date(decoded.sortKey);
        cursorWhere = archivedOnly
          ? {
              OR: [
                { archivedAt: { lt: sortDate } },
                { AND: [{ archivedAt: sortDate }, { id: { lt: decoded.id } }] },
              ],
            }
          : {
              OR: [
                { updatedAt: { lt: sortDate } },
                { AND: [{ updatedAt: sortDate }, { id: { lt: decoded.id } }] },
              ],
            };
      } catch {
        throw new BadRequestException('invalid cursor');
      }
    }

    const orderBy: Prisma.ConversationOrderByWithRelationInput[] = archivedOnly
      ? [{ archivedAt: 'desc' }, { id: 'desc' }]
      : [{ updatedAt: 'desc' }, { id: 'desc' }];

    const rows = await this.prisma.conversation.findMany({
      where: {
        tenantId: user.tenantId, // M6 准备 §1
        userId: user.id,
        // v0.2.2 M14 PR5 · 主对话列表过滤掉 sub-agent 子 conv(只在 /admin/runtime 展示)
        // Prisma 三值逻辑 · { not: 'subagent' } 默认排除 NULL · 必须显式 OR null 否则普通对话全被过滤!
        OR: [
          { lineageReason: null },
          { lineageReason: { not: 'subagent' } },
        ],
        ...statusWhere,
        ...qWhere,
        ...cursorWhere,
      },
      orderBy,
      take: take + 1, // peek next page
      include: { workspace: { select: { id: true, name: true } } },
    });

    const hasMore = rows.length > take;
    const items = hasMore ? rows.slice(0, take) : rows;
    let nextCursor: string | null = null;
    if (hasMore) {
      const last = items[items.length - 1]!;
      const sortKey = archivedOnly
        ? (last.archivedAt ?? last.updatedAt).toISOString()
        : last.updatedAt.toISOString();
      nextCursor = Buffer.from(JSON.stringify({ sortKey, id: last.id })).toString('base64url');
    }

    return { items, nextCursor };
  }

  async get(user: CurrentUser, id: string) {
    // M6 准备 §1:tenantId 显式 where(防 admin 跨租户访问)
    const conv = await this.prisma.conversation.findFirst({
      where: { id, tenantId: user.tenantId, userId: user.id },
      include: {
        workspace: { select: { id: true, name: true } },
        messages: { orderBy: { createdAt: 'asc' } },
      },
    });
    if (!conv) throw new NotFoundException(`conversation ${id} not found`);
    // SSE replay cursor:detail load 后前端订阅 SSE 时带 ?after=lastEventId,
    // 后端会 replay 该 id 之后的 AgentEvent —— 修 task 触发的对话切进去时 SSE 不实时的问题。
    const latestEvent = await this.prisma.agentEvent.findFirst({
      where: { conversationId: id },
      orderBy: { createdAt: 'desc' },
      select: { id: true },
    });
    return { ...conv, lastEventId: latestEvent?.id ?? null };
  }

  async create(user: CurrentUser, opts: CreateConversationDto = {}) {
    const runtimeConfig = await this.prisma.runtimeConfig.findUnique({
      where: { tenantId_userId: { tenantId: user.tenantId, userId: user.id } },
    });
    if (!runtimeConfig) {
      throw new BadRequestException('RuntimeConfig missing; run init-local-user');
    }

    // M7 PR5 · 工具 override 校验:必须 ⊆ EFY 总允许集
    // v0.2 M14 PR-B fix · override 还必须 ⊆ RuntimeConfig.allowedTools(member 不能绕过 admin 设置)
    const override = this.validateToolsOverride(opts.allowedTools, runtimeConfig.allowedTools);

    const resolved = await this.resolveCwd(user, opts);

    // 红线 50 · v0.2 M16 PR4 · 创建时锁定 runtime · 不可中途切换。
    // PR-S2.5 仅 'pi' 注册;PR-S2.5 之后 admin /settings?tab=runtime 改 activeRuntime
    // 仅影响新对话(红线 51 通过 ensurePiProcess 读 conv.runtime 实现)。
    const activeRuntime = runtimeConfig.activeRuntime || 'pi';
    if (!this.registry.has(activeRuntime)) {
      throw new BadRequestException(
        `RuntimeConfig.activeRuntime='${activeRuntime}' is not a registered runtime`,
      );
    }

    const conv = await this.prisma.conversation.create({
      data: {
        tenantId: user.tenantId,
        userId: user.id,
        workspaceId: resolved.workspaceId,
        title: opts.title?.trim() || '新会话',
        cwd: resolved.cwd,
        sessionDir: runtimeConfig.sessionRoot,
        runtimeStatus: 'starting',
        runtime: activeRuntime,
        allowedToolsOverride: override,
      },
      include: { workspace: { select: { id: true, name: true } } },
    });

    // M7 PR5 · bash 启用必须落 AuditLog(运行时拦截 P2,本期只审计)
    if (override.includes('bash')) {
      await this.prisma.auditLog.create({
        data: {
          tenantId: user.tenantId,
          userId: user.id,
          action: 'conversation.create.bash_enabled',
          targetType: 'conversation',
          targetId: conv.id,
          after: {
            allowedTools: override,
            workspaceId: conv.workspaceId,
            warning: 'bash 启用 · 运行时拦截依赖 Pi 自身的 EFY_ALLOWED_PATHS 校验,EFY 不二次拦截',
          } as Prisma.JsonObject,
        },
      });
    }

    // 红线 11:admin 自定义路径必须落 AuditLog
    if (resolved.isCustomCwd) {
      await this.prisma.auditLog.create({
        data: {
          tenantId: user.tenantId,
          userId: user.id,
          action: 'conversation.create.custom_cwd',
          targetType: 'conversation',
          targetId: conv.id,
          after: { path: resolved.cwd } as Prisma.JsonObject,
        },
      });
    }

    // Spawn agent runtime + 绑定 sessionFile
    let managed: AgentProcess;
    const runtime = this.registry.get(activeRuntime)!;   // 上面 has() 已校验
    const enabledSkillPaths = runtime.capabilities.supportsSkills
      ? await this.computeEnabledSkillPaths(user.id, user.tenantId, resolved.workspaceId)
      : [];   // 红线 52 · 非 Pi runtime 不支持 skills
    const enabledExtensionPaths = runtime.capabilities.supportsExtensions
      ? this.computeEnabledExtensionPaths()
      : [];   // 红线 52 · 非 Pi runtime 不支持 extensions
    const { token: extensionToken } = generateExtensionToken(conv.id);
    const tavilyApiKey = await this.llmCfg.getTavilyKeyForSpawn(user.tenantId);
    const bashPolicyConfig = buildBashPolicyConfig(
      runtimeConfig,
      resolved.allowedRoots,
      this.getReadonlySharedRoots(user),
    );
    // v0.2.2 M15 PR3 · 拉 admin 已策划的 MCP 工具名(纯 DB 查 · 不连 MCP server)
    const mcpToolNames = await this.computeMcpToolNames(user.tenantId);
    // v0.2.2 M14 PR5 · 主 agent(agentDepth=0)+ env.subagentEnabled → 加 spawn_subagent · 注入 EFY_SUBAGENT_ENABLED
    //   (新建对话天然 agentDepth=0 · sub-agent 不经此路径 create · 走 spawnSubagent service method)
    const subagentExtraEnv: Record<string, string> = {};
    let subagentExtraTools: string[] = [];
    if (env.subagentEnabled) {
      subagentExtraEnv.EFY_SUBAGENT_ENABLED = 'true';
      subagentExtraTools = ['spawn_subagent'];
    }
    try {
      managed = await runtime.spawn({
        conversationId: conv.id,
        userId: user.id,
        userName: user.name,
        userRole: user.systemRole,
        workspaceId: resolved.workspaceId,
        workspaceRole: resolved.workspaceRole,
        cwd: resolved.cwd,
        allowedRoots: resolved.allowedRoots,
        sessionDir: runtimeConfig.sessionRoot,
        tools: this.computeTools(
          runtimeConfig.allowedTools,
          conv.allowedToolsOverride,
          mcpToolNames,
          subagentExtraTools,
        ),
        extraEnv: Object.keys(subagentExtraEnv).length > 0 ? subagentExtraEnv : undefined,
        // M8 · 有 efy-memory extension 时,pi-process-manager 内部不会传 --no-extensions
        noExtensions: true,
        enabledSkillPaths,
        enabledExtensionPaths,
        conversationToken: extensionToken,
        apiUrl: env.extensionApiUrl,
        piNpmPackage: runtimeConfig.piNpmPackage,
        piVersion: runtimeConfig.piVersion,
        piBin: runtimeConfig.piPath ?? undefined,
        tavilyApiKey,
        bashPolicyConfig,
      });
    } catch (err) {
      await this.prisma.conversation.update({
        where: { id: conv.id },
        data: { runtimeStatus: 'error' },
      });
      throw new PiNotConnectedError(`spawn failed: ${(err as Error).message}`);
    }

    // v0.2 M12 PR4 修订 · admin disabled=true 时落显著 AuditLog(红线 44 例外)
    if (bashPolicyConfig.disabled) {
      await this.prisma.auditLog
        .create({
          data: {
            tenantId: user.tenantId,
            userId: user.id,
            action: 'extension.bash_guard.disabled_session_start',
            targetType: 'Conversation',
            targetId: conv.id,
            metadata: { dangerous: true } as Prisma.InputJsonObject,
            after: {
              workspaceId: resolved.workspaceId,
              allowedRoots: [...resolved.allowedRoots],
            } as Prisma.InputJsonObject,
          },
        })
        .catch((err) => {
          this.logger.warn(`audit disabled_session_start failed: ${(err as Error).message}`);
        });
    }

    // 异步绑 sessionFile:发送 get_state,等 runtime.ready
    const sessionFile = await this.awaitSessionFile(conv.id, 5_000).catch(() => null);
    if (sessionFile) {
      try {
        const valid = assertSessionFileInsideSessionDir(runtimeConfig.sessionRoot, sessionFile);
        await this.prisma.conversation.update({
          where: { id: conv.id },
          data: { piSessionFile: valid, runtimeStatus: 'idle' },
        });
      } catch (err) {
        this.logger.error(
          `sessionFile validation failed for ${conv.id}: ${(err as Error).message}`,
        );
        await runtime.stop(conv.id);
        await this.prisma.conversation.update({
          where: { id: conv.id },
          data: { runtimeStatus: 'error' },
        });
        throw err;
      }
    } else {
      this.logger.warn(`no sessionFile received in 5s for ${conv.id}`);
    }

    // AuditLog
    await this.prisma.auditLog.create({
      data: {
        tenantId: user.tenantId,
        userId: user.id,
        action: 'conversation.create',
        targetType: 'Conversation',
        targetId: conv.id,
        after: { id: conv.id, sessionFile },
      },
    });

    return this.get(user, conv.id);
    void managed;
  }

  async sendMessage(
    user: CurrentUser,
    conversationId: string,
    content: string,
    options: { thinkingLevel?: 'off' | 'low' | 'medium' | 'high' } = {},
  ) {
    const trimmed = content.trim();
    if (!trimmed) throw new BadRequestException('content must be non-empty');

    // abort 进行中拒绝新消息 —— 避免与 Pi 内部 cleanup 形成 race
    if (this.abortingConvs.has(conversationId)) {
      throw new BadRequestException('conversation is aborting, please retry shortly');
    }

    const conv = await this.prisma.conversation.findFirst({
      where: { id: conversationId, tenantId: user.tenantId, userId: user.id, status: { not: 'deleted' } },
    });
    if (!conv) throw new NotFoundException(`conversation ${conversationId} not found`);
    if (conv.status === 'archived') {
      throw new BadRequestException('请先恢复会话(POST /api/conversations/:id/restore)');
    }
    this.assertNotViewer(user, conv.workspaceId, 'send message');

    // 进程不在(API 重启 / idle 回收过)就按 docs/04 §6.3 自动复活
    const managed = await this.ensurePiProcess(user, conv);

    // 立刻落库 user message
    const msg = await this.prisma.message.create({
      data: {
        conversationId,
        role: 'user',
        content: trimmed,
        status: 'completed',
      },
    });
    await this.prisma.conversation.update({
      where: { id: conversationId },
      data: { messageCount: { increment: 1 }, lastOpenedAt: new Date(), runtimeStatus: 'streaming' },
    });

    // 推一条 user.created 到 SSE,前端立刻看到
    this.bus.publish(conversationId, {
      type: 'message.user.created',
      messageId: msg.id,
      content: trimmed,
    });

    try {
      if (options.thinkingLevel) {
        this.thinkingLevelByConv.set(conversationId, options.thinkingLevel);
        managed.setThinkingLevel(options.thinkingLevel);
      }
      managed.send(trimmed, { streamingBehavior: 'followUp' });
    } catch (err) {
      throw new PiNotConnectedError(`prompt failed: ${(err as Error).message}`);
    }

    return msg;
  }

  async compact(user: CurrentUser, conversationId: string) {
    const conv = await this.prisma.conversation.findFirst({
      where: { id: conversationId, tenantId: user.tenantId, userId: user.id, status: { not: 'deleted' } },
    });
    if (!conv) throw new NotFoundException(`conversation ${conversationId} not found`);
    this.assertNotViewer(user, conv.workspaceId, 'compact');

    const managed = await this.ensurePiProcess(user, conv);
    const reqId = `compact-${Date.now()}`;
    const startedAt = Date.now();
    managed.compact(reqId);

    let frame;
    let errorMessage: string | null = null;
    try {
      frame = await managed.awaitResponse(reqId, 60_000);
    } catch (err) {
      errorMessage = (err as Error).message;
    }
    const durationMs = Date.now() - startedAt;

    if (errorMessage || !frame) {
      // 失败:持久化失败记录 + 推 SSE,前端把临时 _compacting 替换为失败卡
      const persistedError = await this.persistCompactMessage(conversationId, {
        success: false,
        error: errorMessage ?? 'unknown',
        durationMs,
      });
      this.bus.publish(conversationId, {
        type: 'message.system.created',
        messageId: persistedError.id,
        content: persistedError.content,
        raw: persistedError.raw,
      });
      throw new PiNotConnectedError(`compact failed: ${errorMessage}`);
    }

    const data = (frame.data as Record<string, unknown> | undefined) ?? {};
    const tokensBefore =
      typeof data.tokensBefore === 'number' ? (data.tokensBefore as number) : null;
    const summary = typeof data.summary === 'string' ? (data.summary as string) : null;
    const summaryLength = summary ? summary.length : 0;

    // 成功:持久化 + 推 SSE
    const persisted = await this.persistCompactMessage(conversationId, {
      success: true,
      tokensBefore,
      summary,
      summaryLength,
      durationMs,
    });
    this.bus.publish(conversationId, {
      type: 'message.system.created',
      messageId: persisted.id,
      content: persisted.content,
      raw: persisted.raw,
    });

    return {
      compacted: true,
      messageId: persisted.id,
      tokensBefore,
      summary,
      summaryLength,
      durationMs,
    };
  }

  /**
   * 把 compact 结果落 DB 为 role='system' message,raw.kind='compact'。
   * 切换/刷新会话时通过 hydrateMessage 解出展示,保证不丢历史。
   */
  private async persistCompactMessage(
    conversationId: string,
    info:
      | {
          success: true;
          tokensBefore: number | null;
          summary: string | null;
          summaryLength: number;
          durationMs: number;
        }
      | { success: false; error: string; durationMs: number },
  ): Promise<{ id: string; content: string; raw: Record<string, unknown> }> {
    const content = info.success
      ? this.formatCompactSuccessContent(info)
      : this.formatCompactFailureContent(info);
    const raw: Record<string, unknown> = info.success
      ? {
          kind: 'compact',
          success: true,
          tokensBefore: info.tokensBefore,
          summary: info.summary,
          summaryLength: info.summaryLength,
          durationMs: info.durationMs,
        }
      : {
          kind: 'compact',
          success: false,
          error: info.error,
          durationMs: info.durationMs,
        };
    const msg = await this.prisma.message.create({
      data: {
        conversationId,
        role: 'system',
        content,
        status: 'completed',
        raw: raw as Prisma.InputJsonValue,
      },
    });
    return { id: msg.id, content, raw };
  }

  private formatCompactSuccessContent(info: {
    tokensBefore: number | null;
    summaryLength: number;
    durationMs: number;
  }): string {
    const parts: string[] = ['上下文已压缩'];
    if (info.tokensBefore != null) {
      parts.push(`压缩前 ${info.tokensBefore.toLocaleString()} tokens`);
    }
    if (info.summaryLength > 0) {
      parts.push(`摘要 ${info.summaryLength.toLocaleString()} 字符`);
    }
    parts.push(`耗时 ${(info.durationMs / 1000).toFixed(1)}s`);
    return parts.join(' · ');
  }

  private formatCompactFailureContent(info: { error: string; durationMs: number }): string {
    // 截一行短描述放 content;完整 error 在 raw.error,UI 展开可见
    const short = info.error.split('\n')[0]?.slice(0, 80) ?? info.error.slice(0, 80);
    return `压缩失败:${short}`;
  }

  async update(user: CurrentUser, conversationId: string, patch: { title?: string }) {
    const conv = await this.prisma.conversation.findFirst({
      where: { id: conversationId, tenantId: user.tenantId, userId: user.id, status: { not: 'deleted' } },
    });
    if (!conv) throw new NotFoundException(`conversation ${conversationId} not found`);
    this.assertNotViewer(user, conv.workspaceId, 'update');
    const updated = await this.prisma.conversation.update({
      where: { id: conversationId },
      data: { ...(patch.title ? { title: patch.title.trim() } : {}) },
      include: { workspace: { select: { id: true, name: true } } },
    });
    await this.prisma.auditLog.create({
      data: {
        tenantId: user.tenantId,
        userId: user.id,
        action: 'conversation.update',
        targetType: 'Conversation',
        targetId: conversationId,
        before: { title: conv.title },
        after: { title: updated.title },
      },
    });
    return updated;
  }

  async archive(user: CurrentUser, conversationId: string) {
    const conv = await this.prisma.conversation.findFirst({
      where: { id: conversationId, tenantId: user.tenantId, userId: user.id },
    });
    if (!conv) throw new NotFoundException(`conversation ${conversationId} not found`);
    if (conv.status === 'archived') {
      return { archived: true, archivedAt: conv.archivedAt?.toISOString() ?? null };
    }
    if (conv.status === 'deleted') {
      throw new BadRequestException('已删除会话不能归档');
    }
    this.assertNotViewer(user, conv.workspaceId, 'archive');

    // 释放 Pi 进程但保留 sessionFile —— archive 语义是"暂存,可恢复"
    if (this.pi.has(conversationId)) {
      try {
        await this.pi.stop(conversationId, { sendAbort: true });
      } catch (err) {
        this.logger.warn(`stop before archive failed: ${(err as Error).message}`);
      }
    }

    const updated = await this.prisma.conversation.update({
      where: { id: conversationId },
      data: { status: 'archived', archivedAt: new Date(), runtimeStatus: 'stopped' },
    });

    await this.prisma.auditLog.create({
      data: {
        tenantId: user.tenantId,
        userId: user.id,
        action: 'conversation.archive',
        targetType: 'Conversation',
        targetId: conversationId,
        before: { status: 'active' },
        after: { status: 'archived', archivedAt: updated.archivedAt },
      },
    });

    this.bus.publish(conversationId, { type: 'runtime.state', state: 'stopped' });

    // v0.2.2 M14 PR5 · 级联 kill 所有 active 子 agent(红线 4 · 软删 · 不物理删 trash 可恢复)
    await this.cascadeKillSubagents(user, conversationId, 'parent_archived');

    return { archived: true, archivedAt: updated.archivedAt?.toISOString() ?? null };
  }

  async restore(user: CurrentUser, conversationId: string) {
    // M6 准备 §1:tenantId 显式 where
    const conv = await this.prisma.conversation.findFirst({
      where: { id: conversationId, tenantId: user.tenantId, userId: user.id },
    });
    if (!conv) throw new NotFoundException(`conversation ${conversationId} not found`);
    if (conv.status === 'active') {
      return { restored: true };
    }
    this.assertNotViewer(user, conv.workspaceId, 'restore');

    // 兼容两种 restore:archived → active(归档恢复);deleted → active(回收站恢复)
    // 不复活 JSONL 文件(可能已在 trash 中)。ensurePiProcess 下次启动会检查 existsSync,
    // 若 trash 文件还在则继承,否则起新 session(DB Message 历史不丢)。
    const fromStatus = conv.status;
    await this.prisma.conversation.update({
      where: { id: conversationId },
      data: {
        status: 'active',
        archivedAt: null,
        deletedAt: null,
        runtimeStatus: 'idle',
      },
    });

    await this.prisma.auditLog.create({
      data: {
        tenantId: user.tenantId,
        userId: user.id,
        action: 'conversation.restore',
        targetType: 'Conversation',
        targetId: conversationId,
        before: { status: fromStatus, archivedAt: conv.archivedAt, deletedAt: conv.deletedAt },
        after: { status: 'active' },
      },
    });

    return { restored: true };
  }

  /**
   * 永久删除(回收站清理),仅 status='deleted' 才允许。
   * - 物理删 JSONL trash 文件(若存在)
   * - 级联删 Message / AgentEvent(schema 已配 onDelete: Cascade)
   * - 删 Conversation row
   * - AuditLog 留底
   */
  async purge(user: CurrentUser, conversationId: string) {
    // M6 准备 §1:tenantId 显式 where
    const conv = await this.prisma.conversation.findFirst({
      where: { id: conversationId, tenantId: user.tenantId, userId: user.id },
    });
    if (!conv) throw new NotFoundException(`conversation ${conversationId} not found`);
    if (conv.status !== 'deleted') {
      throw new BadRequestException('purge 仅适用于已删除会话(请先 DELETE)');
    }
    this.assertNotViewer(user, conv.workspaceId, 'purge');

    // 物理删 JSONL(trash 中的)。文件可能已不存在(用户手动清/被 M10 cron 清),force 忽略
    let sessionFileRemoved = false;
    if (conv.piSessionFile) {
      try {
        await rm(conv.piSessionFile, { force: true });
        sessionFileRemoved = true;
      } catch (err) {
        this.logger.warn(
          `purge: rm sessionFile failed for ${conversationId}: ${(err as Error).message}`,
        );
      }
    }

    await this.prisma.conversation.delete({ where: { id: conversationId } });

    await this.prisma.auditLog.create({
      data: {
        tenantId: user.tenantId,
        userId: user.id,
        action: 'conversation.purge',
        targetType: 'Conversation',
        targetId: conversationId,
        before: {
          title: conv.title,
          piSessionFile: conv.piSessionFile,
          messageCount: conv.messageCount,
        },
        after: { sessionFileRemoved },
      },
    });

    return { purged: true, sessionFileRemoved };
  }

  async abort(user: CurrentUser, conversationId: string) {
    const conv = await this.prisma.conversation.findFirst({
      where: { id: conversationId, tenantId: user.tenantId, userId: user.id },
    });
    if (!conv) throw new NotFoundException(`conversation ${conversationId} not found`);
    this.assertNotViewer(user, conv.workspaceId, 'abort');

    // 1. 锁住 delta 持久化 + 停 content buffer flush(避免 abort 之后到达的 delta 把
    //    interrupted 状态覆盖回 streaming)
    this.abortingConvs.add(conversationId);
    this.cancelFlush(conversationId);

    // 2. 把当前 streaming 的 content buffer 一次性 flush 到 DB —— 用户已经看到的
    //    已收到内容必须保留(docs/04 §10.4)
    const bufBeforeAbort = this.contentBuffers.get(conversationId);
    if (bufBeforeAbort?.content) {
      try {
        await this.prisma.message.update({
          where: { id: bufBeforeAbort.messageId },
          data: { content: bufBeforeAbort.content },
        });
      } catch (err) {
        this.logger.warn(`pre-abort flush failed: ${(err as Error).message}`);
      }
    }
    this.contentBuffers.delete(conversationId);

    // 3. 发 abort 给 Pi 并 await response —— Pi 0.73 的 abort 会回 {type:'response',
    //    command:'abort', success:true} 表示已停。超时 / 失败则走 SIGTERM 兜底
    const managed = this.pi.get(conversationId);
    let piConfirmed = false;
    if (managed?.isAlive) {
      const reqId = `abort-${Date.now()}`;
      try {
        managed.abort(reqId);
        await managed.awaitResponse(reqId, 3_000);
        piConfirmed = true;
      } catch (err) {
        this.logger.warn(
          `Pi abort response timeout for ${conversationId}: ${(err as Error).message} — falling back to SIGTERM`,
        );
        // 硬停:SIGTERM → 3s → SIGKILL。下次发消息会自动复活并 switch_session 恢复
        // 上下文。保留 sessionFile,session 连续性不丢
        try {
          await this.pi.stop(conversationId, { sendAbort: false });
        } catch (stopErr) {
          this.logger.warn(`stop after abort timeout failed: ${(stopErr as Error).message}`);
        }
      }
    }

    // 4. 把最近一条 streaming/pending 标 interrupted。此时 abortingConvs 仍 set,
    //    persistAndBroadcast 不会再用 delta 覆盖
    const latest = await this.prisma.message.findFirst({
      where: { conversationId, role: 'assistant', status: { in: ['pending', 'streaming'] } },
      orderBy: { createdAt: 'desc' },
    });
    if (latest) {
      await this.prisma.message.update({
        where: { id: latest.id },
        data: { status: 'interrupted' },
      });
    }
    await this.prisma.conversation.update({
      where: { id: conversationId },
      data: { runtimeStatus: 'idle' },
    });

    // 5. 显式推 SSE,前端立刻知道
    this.bus.publish(conversationId, { type: 'runtime.state', state: 'idle' });

    // 6. 释放锁 —— 后续新 prompt 可以正常走持久化
    this.abortingConvs.delete(conversationId);

    return { aborted: true, piConfirmed };
  }

  /**
   * Force reset runtime · 当 conv 卡在 streaming 状态但 Pi 已挂死 / abort 也卡时的最后手段。
   *
   * 与 abort() 不同:不等 Pi response · 不维持 abortingConvs 锁 · 直接强 kill + DB reset + SSE。
   * 适合"AI 已停止输出但 runtimeStatus 卡 streaming" 场景。
   */
  async resetRuntime(user: CurrentUser, conversationId: string) {
    const conv = await this.prisma.conversation.findFirst({
      where: { id: conversationId, tenantId: user.tenantId, userId: user.id },
    });
    if (!conv) throw new NotFoundException(`conversation ${conversationId} not found`);
    this.assertNotViewer(user, conv.workspaceId, 'reset-runtime');

    // 1. 强 kill Pi(若进程仍在池里)· 不等 abort response · 不发 abort 指令(怕反而卡)
    let piKilled = false;
    if (this.pi.has(conversationId)) {
      try {
        await this.pi.stop(conversationId, { sendAbort: false });
        piKilled = true;
      } catch (err) {
        this.logger.warn(
          `resetRuntime pi.stop(${conversationId}) failed: ${(err as Error).message}`,
        );
      }
    }

    // 2. content buffer flush 后清掉(防之前残留的 delta 重启时被误写)
    this.cancelFlush(conversationId);
    this.contentBuffers.delete(conversationId);

    // 3. 把所有 streaming/pending message 标 interrupted
    const updated = await this.prisma.message.updateMany({
      where: { conversationId, status: { in: ['pending', 'streaming'] } },
      data: { status: 'interrupted' },
    });

    // 4. conv.runtimeStatus → 'idle'
    await this.prisma.conversation.update({
      where: { id: conversationId },
      data: { runtimeStatus: 'idle' },
    });

    // 5. 推 SSE 让前端立即响应(piKilled 时 handlePiExit 已经推过 · 重推幂等无害)
    this.bus.publish(conversationId, { type: 'runtime.state', state: 'idle' });

    // 6. AuditLog
    await this.prisma.auditLog
      .create({
        data: {
          tenantId: user.tenantId,
          userId: user.id,
          action: 'conversation.reset_runtime',
          targetType: 'Conversation',
          targetId: conversationId,
          after: {
            piKilled,
            interruptedMessages: updated.count,
            reason: 'stuck-streaming-manual-reset',
          } as Prisma.InputJsonValue,
        },
      })
      .catch((err) =>
        this.logger.warn(`resetRuntime audit failed: ${(err as Error).message}`),
      );

    return { ok: true, piKilled, interruptedMessages: updated.count };
  }

  async delete(user: CurrentUser, conversationId: string) {
    const conv = await this.prisma.conversation.findFirst({
      where: { id: conversationId, tenantId: user.tenantId, userId: user.id },
    });
    if (!conv) throw new NotFoundException(`conversation ${conversationId} not found`);
    this.assertNotViewer(user, conv.workspaceId, 'delete');

    // 1. abort + stop
    if (this.pi.has(conversationId)) {
      await this.pi.stop(conversationId, { sendAbort: true });
    }

    // 2. 移 sessionFile 到 trash
    let trashedTo: string | null = null;
    if (conv.piSessionFile) {
      try {
        const day = new Date().toISOString().slice(0, 10);
        const trashDir = path.join(env.trashRoot, 'sessions', day);
        await mkdir(trashDir, { recursive: true });
        const dest = path.join(trashDir, path.basename(conv.piSessionFile));
        await rename(conv.piSessionFile, dest);
        trashedTo = dest;
      } catch (err) {
        this.logger.warn(
          `move sessionFile to trash failed for ${conversationId}: ${(err as Error).message}`,
        );
      }
    }

    // 3. 状态 deleted
    await this.prisma.conversation.update({
      where: { id: conversationId },
      data: { status: 'deleted', deletedAt: new Date(), runtimeStatus: 'stopped' },
    });

    // 4. AuditLog
    await this.prisma.auditLog.create({
      data: {
        tenantId: user.tenantId,
        userId: user.id,
        action: 'conversation.delete',
        targetType: 'Conversation',
        targetId: conversationId,
        before: { sessionFile: conv.piSessionFile },
        after: { trashedTo },
      },
    });

    return { deleted: true, trashedTo };
  }

  /* ----------- 内部 ----------- */

  /**
   * 确保该 conversation 有活的 Pi 子进程;若没有则 spawn 并尝试 switch_session
   * 恢复到原 sessionFile(docs/04 §6.3)。
   */
  private async ensurePiProcess(
    user: CurrentUser,
    conv: {
      id: string;
      workspaceId: string;
      piSessionFile: string | null;
      cwd?: string;
      allowedToolsOverride?: string[];
      runtime?: string;
      agentDepth?: number;
      parentConversationId?: string | null;
    },
  ): Promise<AgentProcess> {
    // 红线 51 · 用 conv.runtime 拿对应 runtime(创建时锁定 · 不可中途切换)
    const convRuntimeName = conv.runtime ?? 'pi';
    const runtime = this.registry.get(convRuntimeName);
    if (!runtime) {
      throw new BadRequestException(
        `Conversation runtime '${convRuntimeName}' is not registered`,
      );
    }

    const existing = runtime.get(conv.id);
    if (existing && existing.isAlive) return existing;

    // M6 准备 §1
    const workspace = await this.prisma.workspace.findFirst({
      where: { id: conv.workspaceId, tenantId: user.tenantId },
    });
    if (!workspace) throw new BadRequestException(`workspace ${conv.workspaceId} not found`);
    const runtimeConfig = await this.prisma.runtimeConfig.findUnique({
      where: { tenantId_userId: { tenantId: user.tenantId, userId: user.id } },
    });
    if (!runtimeConfig) throw new BadRequestException('RuntimeConfig missing');

    // M6 准备 §1:tenantId 显式 where(防 admin 跨租户)
    const fullConv = conv.cwd
      ? conv
      : await this.prisma.conversation.findFirstOrThrow({
          where: { id: conv.id, tenantId: user.tenantId },
          select: {
            id: true,
            workspaceId: true,
            piSessionFile: true,
            cwd: true,
            allowedToolsOverride: true,
            runtime: true,
            agentDepth: true,
            parentConversationId: true,
          },
        });
    const cwd = fullConv.cwd ?? workspace.rootPath;
    const overrideTools = (fullConv as { allowedToolsOverride?: string[] }).allowedToolsOverride ?? [];

    const isInsideWorkspace =
      cwd === workspace.rootPath || cwd.startsWith(workspace.rootPath + path.sep);
    const membership = user.workspaces.find((w) => w.id === workspace.id);
    let workspaceRole: PiSpawnWorkspaceRole;
    let allowedRoots: string[];
    if (isInsideWorkspace) {
      workspaceRole = user.systemRole === 'admin' && !membership ? 'admin' : membership?.role ?? 'admin';
      allowedRoots = [workspace.rootPath];
    } else {
      // admin 自定义路径(已通过 create 时 forbidden-root 校验)
      workspaceRole = 'admin';
      allowedRoots = [cwd, ...user.workspaces.map((w) => w.rootPath)];
    }
    // v0.2 M14 PR-A · 共享文件夹挂载到 Pi 的 EFY_ALLOWED_PATHS 并集(docs/v0.2/21 §2.3)
    allowedRoots = [...allowedRoots, ...this.getTenantSharedRoots(user.tenantSlug)];

    let managed: AgentProcess;
    // 红线 52 · capabilities 检查 · 非 Pi runtime 不支持 skills/extensions
    const enabledSkillPaths = runtime.capabilities.supportsSkills
      ? await this.computeEnabledSkillPaths(user.id, user.tenantId, workspace.id)
      : [];
    const enabledExtensionPaths = runtime.capabilities.supportsExtensions
      ? this.computeEnabledExtensionPaths()
      : [];
    const { token: extensionToken } = generateExtensionToken(conv.id);
    const tavilyApiKey = await this.llmCfg.getTavilyKeyForSpawn(user.tenantId);
    // v0.2.2 M15 PR3 · 拉 admin 已策划的 MCP 工具名(纯 DB 查 · 不连 MCP server)
    const mcpToolNames = await this.computeMcpToolNames(user.tenantId);
    // v0.2.2 M14 PR5 · sub-agent env 注入(红线 40/42 双层防御)
    //  · 主 agent(agentDepth=0)且 admin 开了 subagentEnabled → 注入 EFY_SUBAGENT_ENABLED='true'(extension registerTool 才会跑)
    //  · 子 agent(agentDepth=1)→ 不注入 EFY_SUBAGENT_ENABLED(extension 自动 skip · 无法再派)
    //  · 子 agent 额外注入 EFY_PARENT_CONVERSATION_ID / EFY_AGENT_DEPTH 供 extension / 日志使用
    const fullConvDepth = (fullConv as { agentDepth?: number }).agentDepth ?? 0;
    const fullConvParentId = (fullConv as { parentConversationId?: string | null })
      .parentConversationId ?? null;
    const subagentExtraEnv: Record<string, string> = {};
    if (fullConvDepth === 0 && env.subagentEnabled) {
      subagentExtraEnv.EFY_SUBAGENT_ENABLED = 'true';
    }
    if (fullConvDepth > 0) {
      subagentExtraEnv.EFY_AGENT_DEPTH = String(fullConvDepth);
      if (fullConvParentId) {
        subagentExtraEnv.EFY_PARENT_CONVERSATION_ID = fullConvParentId;
      }
    }
    try {
      managed = await runtime.spawn({
        conversationId: conv.id,
        userId: user.id,
        userName: user.name,
        userRole: user.systemRole,
        workspaceId: workspace.id,
        workspaceRole,
        cwd,
        allowedRoots,
        sessionDir: runtimeConfig.sessionRoot,
        tools: this.computeTools(
          runtimeConfig.allowedTools,
          overrideTools,
          mcpToolNames,
          // v0.2.2 M14 PR5 · 主 agent + subagent enabled 时把 spawn_subagent 加进白名单(子 agent 不加 · 红线 40 双层防御)
          fullConvDepth === 0 && env.subagentEnabled ? ['spawn_subagent'] : [],
        ),
        noExtensions: true,
        enabledSkillPaths,
        enabledExtensionPaths,
        conversationToken: extensionToken,
        apiUrl: env.extensionApiUrl,
        piNpmPackage: runtimeConfig.piNpmPackage,
        piVersion: runtimeConfig.piVersion,
        piBin: runtimeConfig.piPath ?? undefined,
        tavilyApiKey,
        bashPolicyConfig: buildBashPolicyConfig(
          runtimeConfig,
          allowedRoots,
          this.getReadonlySharedRoots(user),
        ),
        extraEnv: Object.keys(subagentExtraEnv).length > 0 ? subagentExtraEnv : undefined,
      });
    } catch (err) {
      throw new PiNotConnectedError(`spawn failed: ${(err as Error).message}`);
    }

    // 若历史 sessionFile 真实存在,switch_session 继承上下文。
    // 必须 await response,否则与紧接的 prompt 形成 race(Pi 会默默丢掉 prompt)。
    if (conv.piSessionFile && existsSync(conv.piSessionFile)) {
      try {
        const valid = assertSessionFileInsideSessionDir(runtimeConfig.sessionRoot, conv.piSessionFile);
        const reqId = `switch-${Date.now()}`;
        managed.switchSession(valid, reqId);
        await managed.awaitResponse(reqId, 10_000);
        await this.prisma.conversation.update({
          where: { id: conv.id },
          data: { runtimeStatus: 'idle' },
        });
      } catch (err) {
        this.logger.warn(`switch_session failed for ${conv.id}: ${(err as Error).message}`);
      }
    } else {
      // 没有原 session 文件 —— 用新 spawn 的 sessionFile 绑定
      const sessionFile = await this.awaitSessionFile(conv.id, 5_000).catch(() => null);
      if (sessionFile) {
        try {
          const valid = assertSessionFileInsideSessionDir(runtimeConfig.sessionRoot, sessionFile);
          await this.prisma.conversation.update({
            where: { id: conv.id },
            data: { piSessionFile: valid, runtimeStatus: 'idle' },
          });
        } catch (err) {
          this.logger.error(`sessionFile validation failed for ${conv.id}: ${(err as Error).message}`);
        }
      }
    }

    return managed;
  }

  /**
   * v0.2 M13 PR3 + v0.2.1 M17 PR3 · EFY 自有 extension 工具 · 仅 session_search 保留
   *(跨 conv 检索 · fs 做不到)。
   *
   * v0.2.1 起删 get_event_context + create_calendar_event(由 .efy/*.md 文件 + 通用
   * fs 工具替代 · 详见 docs/v0.2/25-resource-as-file.md)。
   */
  private static readonly EFY_EXTENSION_TOOLS = ['session_search'] as const;

  private computeTools(
    runtimeAllowed: string[],
    conversationOverride: readonly string[] = [],
    mcpToolNames: readonly string[] = [],
    extraToolNames: readonly string[] = [],
  ): readonly string[] {
    // override 非空 → 优先用 override(已通过 validateToolsOverride 过滤,可能含 bash);
    // override 空 → 用 RuntimeConfig(同样可能含 bash,但需 admin 在 RuntimeConfig.allowedTools 里显式加)
    // 不再无差别过滤 bash:bash 仅当显式存在于源集合(override 或 RuntimeConfig)时才会带上
    const base =
      conversationOverride.length > 0
        ? conversationOverride
        : runtimeAllowed.length > 0
          ? runtimeAllowed
          : [...DEFAULT_ALLOWED_TOOLS];
    // 追加 EFY 自有 extension 工具 · dedup
    const merged = new Set(base);
    for (const t of ConversationsService.EFY_EXTENSION_TOOLS) merged.add(t);
    // v0.2.2 M15 PR3 · 追加 admin 已策划的 MCP 工具名(`mcp_<slug>_<tool>` 形式 · 红线 47 严格)
    for (const t of mcpToolNames) merged.add(t);
    // v0.2.2 M14 PR5 · 追加 sub-agent gated extra tools(e.g. 'spawn_subagent')· 由调用方按 env / depth 决定是否传
    for (const t of extraToolNames) merged.add(t);
    return Array.from(merged);
  }

  /**
   * 校验 Conversation.allowedToolsOverride · 仅允许 ALLOWED_OVERRIDE_TOOLS 内的工具。
   * bash 允许显式启用(由调用方在 create 时记录 AuditLog),其他未知 tool 一律 400。
   * 返回 dedup 后的数组 · 空数组保留(表示"不覆盖")。
   */
  private validateToolsOverride(input?: string[], runtimeAllowed?: string[]): string[] {
    if (!input || input.length === 0) return [];
    const seen = new Set<string>();
    const runtimeSet = runtimeAllowed ? new Set(runtimeAllowed) : null;
    for (const t of input) {
      if (typeof t !== 'string' || t.length === 0) {
        throw new BadRequestException('allowedTools must be array of non-empty strings');
      }
      if (!ALLOWED_OVERRIDE_TOOLS.has(t)) {
        throw new BadRequestException(`tool '${t}' is not in EFY allowlist`);
      }
      // override 必须 ⊆ RuntimeConfig.allowedTools(防 member 绕过 admin 设置)
      if (runtimeSet && !runtimeSet.has(t)) {
        throw new BadRequestException({
          code: 'OVERRIDE_NOT_SUBSET',
          message: `工具 '${t}' 不在你的工具白名单中。请联系 admin 在 /settings?tab=tools 为你启用,或不勾该工具。`,
          missingTool: t,
          currentAllowed: runtimeAllowed,
        });
      }
      seen.add(t);
    }
    return Array.from(seen);
  }

  /**
   * M7 · docs/13 §4.1 启动前 resolve 启用清单。
   * 按 user / workspace / 默认优先级算出当前对话该加载的 skills,返回绝对路径数组,
   * 给 runtime.spawn({ enabledSkillPaths }) 用。
   */
  private async computeEnabledSkillPaths(
    userId: string,
    tenantId: string,
    workspaceId: string,
  ): Promise<string[]> {
    const skills = await this.prisma.skill.findMany({
      where: {
        tenantId,
        deletedAt: null,
        OR: [{ scope: 'system' }, { scope: 'workspace', workspaceId }],
      },
      select: { id: true, scope: true, workspaceId: true, path: true },
    });
    if (skills.length === 0) return [];

    const toggles = await this.prisma.skillToggle.findMany({
      where: {
        skillId: { in: skills.map((s) => s.id) },
        OR: [
          { userId, workspaceId },
          { userId: null, workspaceId },
          { userId: null, workspaceId: null },
        ],
      },
      select: { skillId: true, userId: true, workspaceId: true, enabled: true },
    });

    return skills
      .filter((s) =>
        this.skillsResolver.isEnabled(
          { id: s.id, scope: s.scope, workspaceId: s.workspaceId },
          toggles,
          userId,
          workspaceId,
        ),
      )
      .map((s) => s.path);
  }

  /**
   * M8 · docs/14 §4.2 启动前 resolve Pi extension 列表。
   * v0.2 M13 PR3 起追加 efy-session-search.ts(暴露 session_search 工具)。
   * v0.2.1 PR6 起追加 efy-resources.ts(.efy/ 存在时 systemPrompt 注入资源系统强约束)。
   * v0.2.2 M15 PR3 起追加 efy-mcp-bridge.ts(拉 MCP server tool 列表 + 转发调用)。
   *
   * 注:efy-resources 是 EFY 第一个 export EfyPluginMetadata 的 plugin 示范;
   * 现有 4 extension 元数据集中在 src/plugin.ts BUILTIN_PLUGINS_V021 · v0.2.2 起统一补 export。
   */
  private computeEnabledExtensionPaths(): string[] {
    return [
      EFY_MEMORY_EXTENSION_PATH,
      EFY_SESSION_SEARCH_EXTENSION_PATH,
      EFY_BASH_GUARD_EXTENSION_PATH,
      EFY_RESOURCES_EXTENSION_PATH,
      EFY_MCP_BRIDGE_EXTENSION_PATH,
      EFY_SUBAGENT_EXTENSION_PATH,
    ];
  }

  /**
   * v0.2.2 M15 PR3 · 在 spawn 前查 DB 算出 `mcp_<slug>_<tool>` 工具名列表。
   * 严格白名单 · 空 enabledTools 的 server 跳过(红线 47)。
   * 不连接 MCP server · 纯 DB 查询 · spawn hot path 不阻塞。
   */
  private async computeMcpToolNames(tenantId: string): Promise<string[]> {
    const servers = await this.prisma.mcpServerConfig.findMany({
      where: { tenantId, status: 'active' },
      select: { slug: true, enabledTools: true },
    });
    return servers.flatMap((s) =>
      s.enabledTools.map((t) => `mcp_${s.slug}_${t}`),
    );
  }

  /**
   * v0.2 M14 PR-A · 共享文件夹物理路径(EFY_ALLOWED_PATHS 并集中包含)。
   * docs/v0.2/21 §2.3 · Pi 内部无法区分 read vs write · 后端 controller 层补读写隔离。
   * 路径与 init-local-user.ts ensureSharedSymlinks + file-watcher.ts tenantSharedRoot 对齐。
   */
  private getTenantSharedRoots(tenantSlug: string): string[] {
    const runtimeRoot = (process.env.EFY_RUNTIME_ROOT ?? path.join(
      process.env.HOME ?? '',
      'EFY-AgentOS',
      'runtime',
    )).replace(/\$\{HOME\}|\$HOME/g, process.env.HOME ?? '');
    const root = path.join(runtimeRoot, 'tenant-shared', tenantSlug);
    return [path.join(root, 'readonly'), path.join(root, 'collab')];
  }

  /**
   * v0.2 M14 PR-A · 只读路径(member/viewer 视角下 _shared/readonly)。
   * admin 时返回空数组(admin 可写所有共享区)。
   * bash-policy Layer 2.5 用此字段:落在 readonlyPaths + 命令非只读白名单 → block。
   */
  private getReadonlySharedRoots(user: CurrentUser): string[] {
    if (user.systemRole === 'admin') return [];
    const runtimeRoot = (process.env.EFY_RUNTIME_ROOT ?? path.join(
      process.env.HOME ?? '',
      'EFY-AgentOS',
      'runtime',
    )).replace(/\$\{HOME\}|\$HOME/g, process.env.HOME ?? '');
    return [path.join(runtimeRoot, 'tenant-shared', user.tenantSlug, 'readonly')];
  }

  /**
   * 红线 12:viewer 不可写。所有 conversation write 路径入口必须调用。
   * - admin 直接放行
   * - viewer 抛 403
   * - 无 membership 也抛 403(冗余防御,正常路径走不到)
   */
  private assertNotViewer(user: CurrentUser, workspaceId: string, op = 'write'): void {
    if (user.systemRole === 'admin') return;
    const m = user.workspaces.find((w) => w.id === workspaceId);
    if (!m) throw new ForbiddenException(`no access to workspace ${workspaceId}`);
    if (m.role === 'viewer') {
      throw new ForbiddenException(`viewer cannot ${op} in workspace ${workspaceId}`);
    }
  }

  /**
   * docs/11 §3.3 解析创建对话的 cwd 来源(三种互斥优先级)。
   * - customCwd:admin only,落 AuditLog
   * - workspaceId + cwdSubpath:校验 membership + PathGuard
   * - 默认:user 的第一个 owner workspace
   */
  private async resolveCwd(
    user: CurrentUser,
    opts: CreateConversationDto,
  ): Promise<ResolvedCwd> {
    if (opts.customCwd) {
      if (user.systemRole !== 'admin') {
        throw new ForbiddenException('customCwd: admin only');
      }
      let safeCwd: string;
      try {
        safeCwd = assertNotInForbiddenRoot(opts.customCwd);
      } catch (err) {
        throw new BadRequestException(`forbidden cwd: ${(err as Error).message}`);
      }
      let realCwd: string;
      try {
        realCwd = await realpath(safeCwd);
        const s = await stat(realCwd);
        if (!s.isDirectory()) throw new BadRequestException('customCwd is not a directory');
      } catch (err) {
        if (err instanceof BadRequestException) throw err;
        throw new BadRequestException(`customCwd unavailable: ${(err as Error).message}`);
      }
      const anchor = user.workspaces[0];
      if (!anchor) {
        throw new BadRequestException('admin has no workspace membership for anchor');
      }
      // M6 准备 §1
      const ws = await this.prisma.workspace.findFirst({
        where: { id: anchor.id, tenantId: user.tenantId },
      });
      if (!ws) throw new NotFoundException(`workspace ${anchor.id} not found`);
      return {
        workspaceId: ws.id,
        workspaceName: ws.name,
        workspaceRootPath: ws.rootPath,
        cwd: realCwd,
        workspaceRole: 'admin',
        // v0.2 M14 PR-A · 加 tenant-shared 物理路径(docs/v0.2/21 §2.3)
        allowedRoots: [
          realCwd,
          ...user.workspaces.map((w) => w.rootPath),
          ...this.getTenantSharedRoots(user.tenantSlug),
        ],
        isCustomCwd: true,
      };
    }

    if (opts.workspaceId) {
      const membership = user.workspaces.find((w) => w.id === opts.workspaceId);
      if (!membership && user.systemRole !== 'admin') {
        throw new ForbiddenException(`no access to workspace ${opts.workspaceId}`);
      }
      // 红线 12:viewer 不能创建对话
      if (membership?.role === 'viewer' && user.systemRole !== 'admin') {
        throw new ForbiddenException(`viewer cannot create conversation in workspace ${opts.workspaceId}`);
      }
      // M6 准备 §1
      const ws = await this.prisma.workspace.findFirst({
        where: { id: opts.workspaceId, tenantId: user.tenantId },
      });
      if (!ws) throw new NotFoundException(`workspace ${opts.workspaceId} not found`);
      let cwd = ws.rootPath;
      if (opts.cwdSubpath) {
        const sub = opts.cwdSubpath.replace(/^\/+/, '');
        cwd = assertInsideWorkspace(ws.rootPath, path.join(ws.rootPath, sub));
        const s = await stat(cwd).catch(() => null);
        if (!s || !s.isDirectory()) {
          throw new BadRequestException(`cwdSubpath "${opts.cwdSubpath}" is not a directory`);
        }
      }
      const role: PiSpawnWorkspaceRole = membership?.role ?? 'admin';
      return {
        workspaceId: ws.id,
        workspaceName: ws.name,
        workspaceRootPath: ws.rootPath,
        cwd,
        workspaceRole: role,
        // v0.2 M14 PR-A · 加 tenant-shared 物理路径
        allowedRoots: [ws.rootPath, ...this.getTenantSharedRoots(user.tenantSlug)],
        isCustomCwd: false,
      };
    }

    const firstOwner = user.workspaces.find((w) => w.role === 'owner');
    if (!firstOwner) {
      throw new BadRequestException(
        'no owner workspace; specify workspaceId or run init-local-user',
      );
    }
    // M6 准备 §1
    const ws = await this.prisma.workspace.findFirst({
      where: { id: firstOwner.id, tenantId: user.tenantId },
    });
    if (!ws) throw new NotFoundException(`workspace ${firstOwner.id} not found`);
    return {
      workspaceId: ws.id,
      workspaceName: ws.name,
      workspaceRootPath: ws.rootPath,
      cwd: ws.rootPath,
      workspaceRole: 'owner',
      // v0.2 M14 PR-A · 加 tenant-shared 物理路径
      allowedRoots: [ws.rootPath, ...this.getTenantSharedRoots(user.tenantSlug)],
      isCustomCwd: false,
    };
  }

  private awaitSessionFile(conversationId: string, timeoutMs: number): Promise<string> {
    const managed = this.pi.get(conversationId);
    if (!managed) return Promise.reject(new Error('no managed process'));

    // 主动发 get_state
    managed.getState();

    return new Promise<string>((resolve, reject) => {
      const handler = ({ conversationId: cid, event }: PiProcessEvent) => {
        if (cid !== conversationId) return;
        if (event.type !== 'runtime.ready') return;
        cleanup();
        if (event.sessionFile) resolve(event.sessionFile);
        else reject(new Error('runtime.ready without sessionFile'));
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(`timeout waiting for sessionFile (${timeoutMs}ms)`));
      }, timeoutMs);
      const cleanup = () => {
        clearTimeout(timer);
        this.pi.off('event', handler);
      };
      this.pi.on('event', handler);
    });
  }

  private async persistAndBroadcast(conversationId: string, event: PlatformAgentEvent) {
    const eventId = randomUUID();

    // ── SSE 广播优先(不等 DB) ──
    this.bus.publish(conversationId, event, eventId);

    // ── AgentEvent 持久化:高频 delta 跳过,其余 fire-and-forget ──
    const skipEventPersist =
      event.type === 'message.assistant.delta' ||
      event.type === 'thinking.delta' ||
      event.type === 'tool.updated';
    if (!skipEventPersist) {
      this.prisma.agentEvent
        .create({
          data: {
            id: eventId,
            conversationId,
            type: event.type,
            ...(event.type.startsWith('message.') && 'messageId' in event
              ? { messageId: event.messageId }
              : {}),
            raw: event as unknown as object,
          },
        })
        .catch((err) => {
          this.logger.warn(`agentEvent.create failed: ${(err as Error).message}`);
        });
    }

    // ── Message / Conversation 状态(全部 fire-and-forget) ──
    // abort 期间,delta / completed 不再覆盖 message status & content —— 但 SSE 仍推送
    // 给前端,让用户看到 Pi 真实停止前的尾巴(docs/04 §10.4 "前端保留已收到内容")
    const aborting = this.abortingConvs.has(conversationId);

    if (event.type === 'message.assistant.started') {
      this.contentBuffers.set(conversationId, { messageId: event.messageId, content: '', timer: null });
      this.prisma.message
        .upsert({
          where: { id: event.messageId },
          update: { status: 'streaming' },
          create: { id: event.messageId, conversationId, role: 'assistant', content: '', status: 'streaming' },
        })
        .catch((err) => this.logger.warn(`message.started persist: ${(err as Error).message}`));
    }

    if (event.type === 'message.assistant.delta' && !aborting) {
      const buf = this.contentBuffers.get(conversationId);
      if (buf) {
        buf.content += event.delta;
        this.scheduleFlush(conversationId, buf);
      }
    }

    if (event.type === 'message.assistant.completed' && !aborting) {
      this.cancelFlush(conversationId);
      const thinkingLevel = this.thinkingLevelByConv.get(conversationId);
      const userMsg = await this.prisma.message.findFirst({
        where: { conversationId, role: 'user' },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true },
      });
      const durationMs = userMsg ? Math.max(0, Date.now() - userMsg.createdAt.getTime()) : undefined;
      // content/status 直写,raw 走 merge —— 防止擦掉 tool.started 刚写入的 raw.tools
      this.prisma.message
        .upsert({
          where: { id: event.messageId },
          update: { content: event.content, status: 'completed' },
          create: { id: event.messageId, conversationId, role: 'assistant', content: event.content, status: 'completed' },
        })
        .catch((err) => this.logger.warn(`message.completed persist: ${(err as Error).message}`));
      this.mergeMessageRawAsync(event.messageId, (raw) => ({
        ...raw,
        ...(durationMs !== undefined ? { durationMs } : {}),
        ...(thinkingLevel ? { thinkingLevel } : {}),
      }));
      // 注意:不在这里写 runtimeStatus='idle' —— Pi multi-turn(agent_start → turn1 → turn2 → … → agent_end)
      // 中间的 message.assistant.completed 不代表 Pi 真正结束;真正的 idle 由 normalizer 在 agent_end
      // emit 的 runtime.state{state:'idle'} 事件统一设置(下面的 runtime.state 分支)。
      // 之前在这里强设 idle 导致 scheduler-worker waitForAssistant 9s 就误判 Pi 完成。
      this.prisma.conversation
        .update({ where: { id: conversationId }, data: { messageCount: { increment: 1 } } })
        .catch(() => {});
      // tool.completed 兜底:assistant 消息已完,1.5s 后任何仍 'running' 的工具强制视为
      // 'completed' + isError(覆盖 fire-and-forget race / Pi 静默丢失的 result)
      setTimeout(() => {
        void this.finalizeStuckTools(event.messageId);
      }, 1500).unref?.();
    }

    if (event.type === 'runtime.error') {
      this.prisma.conversation
        .update({ where: { id: conversationId }, data: { runtimeStatus: 'error' } })
        .catch(() => {});
    }

    // runtime.state 由 pi-event-normalizer 在 agent_start(state=streaming)和 agent_end(state=idle)
    // emit;真实反映 Pi multi-turn 的整体状态。conv.runtimeStatus 跟它走。
    if (event.type === 'runtime.state') {
      this.prisma.conversation
        .update({ where: { id: conversationId }, data: { runtimeStatus: event.state } })
        .catch((err) => this.logger.warn(`runtime.state persist: ${(err as Error).message}`));
    }

    if (event.type === 'thinking.completed') {
      this.mergeMessageRawAsync(event.messageId, (raw) => ({ ...raw, thinking: event.content }));
    }

    if (event.type === 'tool.started') {
      // 去掉 status='streaming' 限制 —— message.completed 可能先落库,届时 findFirst 会
      // 返回 null,tool.started 会静默丢失。改成"最近的 assistant message"更稳。
      this.prisma.message
        .findFirst({
          where: { conversationId, role: 'assistant' },
          orderBy: { createdAt: 'desc' },
          select: { id: true, raw: true },
        })
        .then((target) => {
          if (!target) return;
          const raw = (target.raw ?? {}) as Record<string, unknown>;
          const tools = Array.isArray(raw.tools) ? (raw.tools as Array<Record<string, unknown>>) : [];
          if (tools.find((t) => t.toolCallId === event.toolCallId)) return;
          tools.push({ toolCallId: event.toolCallId, name: event.name, args: event.args, status: 'running' });
          return this.prisma.message.update({
            where: { id: target.id },
            data: { raw: { ...raw, tools } as Prisma.InputJsonValue },
          });
        })
        .catch((err) => this.logger.warn(`tool.started persist: ${(err as Error).message}`));
    }

    if (event.type === 'tool.completed') {
      // 加 retry:tool.started 的 update 可能晚到 —— findMany 看不到 tools 字段就 continue
      // 跳过,之后 tool.started 落库写入 running 残留。重试 3 次(200/400/600ms)兜底。
      this.persistToolCompletion(conversationId, event, 0);
    }

    if (event.type === 'turn.usage') {
      this.mergeMessageRawAsync(event.messageId, (raw) => ({
        ...raw,
        usage: { totalTokens: event.totalTokens, inputTokens: event.inputTokens, outputTokens: event.outputTokens, costUsd: event.costUsd },
      }));
    }
  }

  /** 定时 flush content buffer 到 DB(防刷新丢失) */
  private scheduleFlush(conversationId: string, buf: { messageId: string; content: string; timer: ReturnType<typeof setTimeout> | null }) {
    if (buf.timer) return;
    buf.timer = setTimeout(() => {
      buf.timer = null;
      const snapshot = buf.content;
      this.prisma.message
        .update({ where: { id: buf.messageId }, data: { content: snapshot } })
        .catch((err) => this.logger.warn(`flush content: ${(err as Error).message}`));
    }, ConversationsService.FLUSH_INTERVAL_MS);
  }

  private cancelFlush(conversationId: string) {
    const buf = this.contentBuffers.get(conversationId);
    if (buf?.timer) clearTimeout(buf.timer);
    this.contentBuffers.delete(conversationId);
  }

  private mergeMessageRawAsync(
    messageId: string,
    fn: (raw: Record<string, unknown>) => Record<string, unknown>,
  ): void {
    this.prisma.message
      .findUnique({ where: { id: messageId }, select: { raw: true } })
      .then((m) => {
        if (!m) return;
        const raw = (m.raw ?? {}) as Record<string, unknown>;
        return this.prisma.message.update({ where: { id: messageId }, data: { raw: fn(raw) as Prisma.InputJsonValue } });
      })
      .catch((err) => this.logger.warn(`mergeMessageRawAsync: ${(err as Error).message}`));
  }

  /**
   * tool.completed 持久化(带 retry)。
   *
   * tool.started 的 update 与 tool.completed 的 findMany 在 Prisma connection pool 上并发,
   * 极端间隔(< 10ms)时 findMany 可能看不到 tools 字段。重试 3 次(200/400/600ms),
   * 仍找不到则 warn(后续 finalizeStuckTools 兜底)。
   */
  private persistToolCompletion(
    conversationId: string,
    event: Extract<PlatformAgentEvent, { type: 'tool.completed' }>,
    attempt: number,
  ): void {
    this.prisma.message
      .findMany({
        where: { conversationId, role: 'assistant' },
        orderBy: { createdAt: 'desc' },
        take: 5,
        select: { id: true, raw: true },
      })
      .then(async (recent) => {
        for (const m of recent) {
          const raw = (m.raw ?? {}) as Record<string, unknown>;
          const tools = Array.isArray(raw.tools) ? (raw.tools as Array<Record<string, unknown>>) : null;
          if (!tools) continue;
          const idx = tools.findIndex((t) => t.toolCallId === event.toolCallId);
          if (idx < 0) continue;
          tools[idx] = {
            ...tools[idx]!,
            status: 'completed',
            isError: event.isError ?? false,
            result: event.result,
          };
          await this.prisma.message.update({
            where: { id: m.id },
            data: { raw: { ...raw, tools } as Prisma.InputJsonValue },
          });
          return;
        }
        // 没找到任何含此 toolCallId 的 message —— tool.started 的 update 还未落库
        if (attempt < 3) {
          setTimeout(
            () => this.persistToolCompletion(conversationId, event, attempt + 1),
            200 * (attempt + 1),
          ).unref?.();
        } else {
          this.logger.warn(
            `tool.completed: toolCallId=${event.toolCallId} not matched after ${attempt} retries (will be rescued by finalizeStuckTools)`,
          );
        }
      })
      .catch((err) => this.logger.warn(`tool.completed persist: ${(err as Error).message}`));
  }

  /**
   * message.assistant.completed 兜底 finalize:1.5s 后扫这条 message 的 raw.tools,
   * 把仍 'running' 的工具强制改成 'completed' + isError —— assistant 消息已经完结,
   * 工具不可能还在跑。覆盖 fire-and-forget race 和 Pi normalizer 静默丢失两种漏网情况。
   */
  private async finalizeStuckTools(messageId: string): Promise<void> {
    try {
      const m = await this.prisma.message.findUnique({
        where: { id: messageId },
        select: { raw: true, status: true },
      });
      if (!m || m.status !== 'completed') return;
      const raw = (m.raw ?? {}) as Record<string, unknown>;
      const tools = Array.isArray(raw.tools) ? (raw.tools as Array<Record<string, unknown>>) : null;
      if (!tools || tools.length === 0) return;
      let rescued = 0;
      const fixed = tools.map((t) => {
        if (t.status === 'running') {
          rescued += 1;
          return {
            ...t,
            status: 'completed',
            isError: true,
            result: typeof t.result === 'string' && t.result.length > 0 ? t.result : '(tool result not received)',
          };
        }
        return t;
      });
      if (rescued === 0) return;
      await this.prisma.message.update({
        where: { id: messageId },
        data: { raw: { ...raw, tools: fixed } as Prisma.InputJsonValue },
      });
      this.logger.warn(`finalizeStuckTools: rescued ${rescued} running tool(s) on message ${messageId}`);
    } catch (err) {
      this.logger.warn(`finalizeStuckTools: ${(err as Error).message}`);
    }
  }

  // ────────────────────────── v0.2 M13 PR5 · 会话血缘 ──────────────────────────

  /**
   * docs/v0.2/20-memory.md §3.2 · /branch 在某 message 处分叉。
   *
   * 复制父 conv 截到 fromMessageId(含)的所有 messages 到新 conv;
   * lineageReason='branch';用户继续在新 conv 写消息走自己的分支。
   *
   * Pi 进程懒启动 · sendMessage 时通过 ensurePiProcess 创建新 session 文件。
   * v0.2 简化:Pi LLM 视角是 fresh session(看不到复制过来的 EFY messages 历史) ·
   * 未来 v0.3 改为通过 system prompt 注入压缩摘要 / Pi prefill messages API。
   */
  async branch(
    user: CurrentUser,
    parentId: string,
    opts: { fromMessageId: string; title?: string },
  ): Promise<Awaited<ReturnType<ConversationsService['get']>>> {
    if (!opts.fromMessageId) throw new BadRequestException('fromMessageId required');
    return this.forkConversation(user, parentId, 'branch', {
      fromMessageId: opts.fromMessageId,
      title: opts.title,
    });
  }

  /**
   * docs/v0.2/20-memory.md §3.2 · /resume 续接旧会话。
   *
   * 复制父 conv 全部 messages 到新 conv;lineageReason='resume'。
   * 行为等同 fromMessageId=最后一条 message 的 branch。
   */
  async resume(
    user: CurrentUser,
    parentId: string,
    opts: { title?: string },
  ): Promise<Awaited<ReturnType<ConversationsService['get']>>> {
    return this.forkConversation(user, parentId, 'resume', { title: opts.title });
  }

  /**
   * docs/v0.2/20-memory.md §3.2 · /compress context 满了压缩成新会话。
   *
   * 调 AuxLlmService 摸要父 conv 全 messages → 写 1 条 system message 到新 conv;
   * lineageReason='compress'。LLM 失败降级:写"压缩失败"占位 message(红线 27)。
   */
  async compress(
    user: CurrentUser,
    parentId: string,
    opts: { title?: string },
  ): Promise<Awaited<ReturnType<ConversationsService['get']>>> {
    return this.forkConversation(user, parentId, 'compress', { title: opts.title });
  }

  /** 公共血缘 fork 主体 · branch/resume/compress 各自构造 messages 复制策略 */
  private async forkConversation(
    user: CurrentUser,
    parentId: string,
    reason: 'branch' | 'resume' | 'compress',
    opts: { fromMessageId?: string; title?: string },
  ): Promise<Awaited<ReturnType<ConversationsService['get']>>> {
    // 1 · 校验父 conv:本 tenant + 本 user + 未删除
    const parent = await this.prisma.conversation.findFirst({
      where: {
        id: parentId,
        tenantId: user.tenantId,
        userId: user.id,
        status: { not: 'deleted' },
      },
      include: { messages: { orderBy: { createdAt: 'asc' } } },
    });
    if (!parent) throw new NotFoundException('parent conversation not found');

    // 2 · 红线 12 · viewer 不可写
    this.assertNotViewer(user, parent.workspaceId, 'fork');

    // 3 · 决定要复制的 messages
    let messagesToCopy: typeof parent.messages = [];
    if (reason === 'branch') {
      const idx = parent.messages.findIndex((m) => m.id === opts.fromMessageId);
      if (idx === -1)
        throw new BadRequestException('fromMessageId not found in parent conversation');
      messagesToCopy = parent.messages.slice(0, idx + 1);
    } else if (reason === 'resume') {
      messagesToCopy = parent.messages;
    }
    // compress · 不复制 messages,改为生成单条 system message(见下方步骤 5)

    // 4 · 创建新 conv DB 行(不 spawn Pi · ensurePiProcess 懒启动)
    const titleSuffix = reason === 'branch' ? '(分支)' : reason === 'resume' ? '(续接)' : '(压缩)';
    const child = await this.prisma.conversation.create({
      data: {
        tenantId: user.tenantId,
        userId: user.id,
        workspaceId: parent.workspaceId,
        title: opts.title?.trim() || `${parent.title} ${titleSuffix}`,
        cwd: parent.cwd,
        sessionDir: parent.sessionDir,
        runtimeStatus: 'idle', // 不 spawn · 等首条 sendMessage 触发
        runtime: parent.runtime, // 红线 50/51 · 派生 conv 继承 parent runtime · 不重新读 activeRuntime
        allowedToolsOverride: parent.allowedToolsOverride,
        parentConversationId: parent.id,
        lineageReason: reason,
      },
      include: { workspace: { select: { id: true, name: true } } },
    });

    // 5 · 写 messages
    if (reason === 'compress') {
      const summary = await this.auxLlm
        .summarizeMatches(
          user.tenantId,
          `压缩父对话「${parent.title}」全部 ${parent.messages.length} 条消息`,
          parent.messages.map((m) => ({
            content: `[${m.role}] ${m.content}`,
            createdAt: m.createdAt.toISOString(),
          })),
          {
            charBudget: 30_000,
            systemPrompt:
              '你是会话压缩助手。把以下用户/助手对话压缩成 ≤500 字的纯文本摘要,保留关键决策、用户偏好、未完成事项。返回纯文本,不要 markdown。',
          },
        )
        .catch(() => null);
      const compressedText = summary
        ? `# 上下文压缩摘要(由 LLM 自动生成 · 来自父对话「${parent.title}」)\n\n${summary}`
        : `# 上下文压缩(LLM 摘要失败 · 父对话「${parent.title}」共 ${parent.messages.length} 条消息)\n\n请用户简要复述需求。`;
      await this.prisma.message.create({
        data: {
          conversationId: child.id,
          role: 'system',
          content: compressedText,
          status: 'completed',
        },
      });
    } else if (messagesToCopy.length > 0) {
      await this.prisma.message.createMany({
        data: messagesToCopy.map((m) => ({
          conversationId: child.id,
          role: m.role,
          content: m.content,
          status: 'completed',
          piEntryId: null,
          raw: m.raw === null ? Prisma.DbNull : (m.raw as Prisma.InputJsonValue),
        })),
      });
    }

    // 6 · AuditLog
    await this.prisma.auditLog
      .create({
        data: {
          tenantId: user.tenantId,
          userId: user.id,
          action: `conversation.${reason}`,
          targetType: 'Conversation',
          targetId: child.id,
          after: {
            parentConversationId: parent.id,
            lineageReason: reason,
            messagesCopied: messagesToCopy.length,
            fromMessageId: opts.fromMessageId ?? null,
          } satisfies Prisma.InputJsonValue,
        },
      })
      .catch((err) => this.logger.warn(`audit log failed: ${(err as Error).message}`));

    return this.get(user, child.id);
  }

  // -------------------- v0.2.2 M14 PR5 · sub-agent --------------------

  /**
   * docs/v0.2/21-collaboration.md §4 · v0.2.2 M14 PR5
   * 主 agent(LLM)调 spawn_subagent tool · efy-subagent extension POST 到 /api/extensions/subagent/spawn 调本方法。
   * 红线 40 · agentDepth=1 上限 · 红线 41 · 严格继承父工具白名单 · 红线 42 · subagentEnabled 服务端 gate。
   *
   * 流程:
   *  1. server-side env gate(双层防御 · extension 也 gate)
   *  2. 反查 parent conv · 校验 tenant 隔离 + agentDepth=0
   *  3. 构造 CurrentUser(给 ensurePiProcess + sendMessage 用 · 子身份 = 主身份 红线 28)
   *  4. 创建 child conv(继承 cwd / runtime / allowedToolsOverride / parentConversationId / lineageReason='subagent' / agentDepth=1)
   *  5. sendMessage 给 child(让 child Pi 跑 first turn · 立即 return user msg 不等 LLM 完成)
   *  6. AuditLog + SSE
   */
  async spawnSubagent(
    ctx: ExtensionContext,
    dto: { task: string; timeoutSeconds: number },
  ): Promise<SubagentSpawnResponse> {
    if (!env.subagentEnabled) {
      throw new ServiceUnavailableException(
        'sub-agent disabled (EFY_SUBAGENT_ENABLED=false)',
      );
    }

    // 1. parent + 红线 40
    const parent = await this.prisma.conversation.findFirst({
      where: { id: ctx.conversationId, tenantId: ctx.tenantId },
    });
    if (!parent) throw new NotFoundException('parent conversation not found');
    if (parent.agentDepth >= 1) {
      throw new ForbiddenException(
        'sub-agent cannot spawn sub-agent (red line 40 · agentDepth=1 max)',
      );
    }

    // 2. 反查 user 构造 CurrentUser
    const userCtx = await this.loadCurrentUser(parent.userId, parent.tenantId);

    // 3. 创建 child conv · 红线 41 严格继承(allowedToolsOverride / runtime / cwd)
    const titlePreview = dto.task.length > 30 ? dto.task.slice(0, 30) + '…' : dto.task;
    const child = await this.prisma.conversation.create({
      data: {
        tenantId: parent.tenantId,
        userId: parent.userId, // 红线 28 · 子身份 = 主身份
        workspaceId: parent.workspaceId,
        title: `[子任务] ${titlePreview}`,
        cwd: parent.cwd,
        sessionDir: parent.sessionDir,
        runtime: parent.runtime, // 红线 51
        allowedToolsOverride: parent.allowedToolsOverride, // 红线 41 严格继承
        parentConversationId: parent.id,
        lineageReason: 'subagent',
        agentDepth: 1,
        runtimeStatus: 'idle',
        status: 'active',
      },
    });

    // 4. AuditLog(在 sendMessage 之前 · 避免 spawn 失败时漏审计)
    await this.prisma.auditLog
      .create({
        data: {
          tenantId: parent.tenantId,
          userId: parent.userId,
          action: 'conversation.subagent.spawned',
          targetType: 'Conversation',
          targetId: child.id,
          metadata: {
            parentConvId: parent.id,
            task: dto.task.slice(0, 200),
            timeoutSeconds: dto.timeoutSeconds,
          } as Prisma.InputJsonObject,
        },
      })
      .catch((err) =>
        this.logger.warn(
          `audit conversation.subagent.spawned failed: ${(err as Error).message}`,
        ),
      );

    // 5. sendMessage · 把 task 喂给 child Pi · 复用 ensurePiProcess + Pi RPC 通道
    //    sendMessage 立即 return(不 await Pi 完成)· spawn 端点 < 1s 返回
    try {
      await this.sendMessage(userCtx, child.id, dto.task);
    } catch (err) {
      this.logger.error(
        `subagent spawn sendMessage failed for ${child.id}: ${(err as Error).message}`,
      );
      // 不抛 · child conv 仍创建成功 · status poll 会报错 · 让主 agent 自降级
    }

    // 6. SSE 通知主 conv owner(前端 ToolCard 自动刷新)
    this.userStream.publishToUser(parent.userId, {
      type: 'subagent.spawned',
      parentConvId: parent.id,
      childConvId: child.id,
      task: dto.task,
      startedAt: child.createdAt.toISOString(),
    });

    return {
      childConvId: child.id,
      startedAt: child.createdAt.toISOString(),
    };
  }

  /**
   * Pi extension 5s 轮询 · 立即 return current status。
   * - running:Pi 还在跑(runtimeStatus=streaming|idle 且 status=active)
   * - completed:Pi 自然 exit / idle 且 messageCount > 1(child 输出过 assistant msg)
   * - failed:runtimeStatus=error
   * - killed:status=archived(由 parent_archived / timeout / user_abort 触发)
   */
  async pollSubagentStatus(
    ctx: ExtensionContext,
    childId: string,
  ): Promise<SubagentStatusResponse> {
    const child = await this.prisma.conversation.findFirst({
      where: {
        id: childId,
        tenantId: ctx.tenantId,
        parentConversationId: ctx.conversationId,
        lineageReason: 'subagent',
      },
    });
    if (!child) {
      throw new NotFoundException('child sub-agent conversation not found');
    }

    const durationMs = Date.now() - child.createdAt.getTime();

    // killed · archived(由 parent_archived / timeout / user_abort 触发)
    if (child.status === 'archived') {
      const finalText = await this.lastAssistantText(childId);
      return {
        status: 'killed',
        finalText,
        durationMs,
      };
    }

    // failed · runtimeStatus=error
    if (child.runtimeStatus === 'error') {
      const finalText = await this.lastAssistantText(childId);
      return {
        status: 'failed',
        error: 'Pi runtime errored',
        finalText,
        durationMs,
      };
    }

    // completed · runtimeStatus=stopped 或 idle 且最后有 assistant msg
    if (child.runtimeStatus === 'stopped') {
      const finalText = await this.lastAssistantText(childId);
      return {
        status: 'completed',
        finalText,
        durationMs,
      };
    }
    // idle 且已经有 assistant msg = child 跑完一轮(子 agent 模式预期单 turn)
    if (child.runtimeStatus === 'idle') {
      const lastAssistant = await this.prisma.message.findFirst({
        where: { conversationId: childId, role: 'assistant', status: 'completed' },
        orderBy: { createdAt: 'desc' },
      });
      if (lastAssistant) {
        return {
          status: 'completed',
          finalText: lastAssistant.content,
          durationMs,
        };
      }
    }

    // 默认:running
    return { status: 'running', durationMs };
  }

  /**
   * kill child Pi · archive child conv · AuditLog · SSE。
   * 三个调用方:
   *  - efy-subagent extension timeout / user_abort
   *  - archive() 钩子 parent_archived
   *  - markConversationInterrupted/Errored 钩子 parent_errored
   * 幂等:child 已 archived 时直接 return。
   */
  async killSubagent(
    ctx: ExtensionContext,
    childId: string,
    reason: SubagentKillReason,
  ): Promise<void> {
    const child = await this.prisma.conversation.findFirst({
      where: {
        id: childId,
        tenantId: ctx.tenantId,
        parentConversationId: ctx.conversationId,
        lineageReason: 'subagent',
      },
    });
    if (!child) {
      throw new NotFoundException('child sub-agent conversation not found');
    }
    if (child.status === 'archived') return; // 幂等(snapshot 时已 archived)

    // 1. kill Pi 进程(按 conv.runtime 拿 runtime · 复用 archive 同样模式)
    const runtime = this.registry.get(child.runtime ?? 'pi');
    if (runtime?.has(childId)) {
      try {
        await runtime.stop(childId, { sendAbort: true });
      } catch (err) {
        this.logger.warn(
          `kill subagent pi.stop ${childId}: ${(err as Error).message}`,
        );
      }
    }

    // 2. archive child conv · updateMany + WHERE status != 'archived' 保证并发幂等
    //   (避免 archive() + handlePiExit('error') race 时双写 AuditLog)
    const r = await this.prisma.conversation.updateMany({
      where: { id: childId, status: { not: 'archived' } },
      data: {
        status: 'archived',
        archivedAt: new Date(),
        runtimeStatus: 'stopped',
      },
    });
    if (r.count === 0) return; // race · 另一调用方已 archive · 跳过 AuditLog + SSE

    // 3. AuditLog
    await this.prisma.auditLog
      .create({
        data: {
          tenantId: ctx.tenantId,
          userId: ctx.userId,
          action: 'conversation.subagent.killed',
          targetType: 'Conversation',
          targetId: childId,
          metadata: {
            parentConvId: ctx.conversationId,
            reason,
          } as Prisma.InputJsonObject,
        },
      })
      .catch((err) =>
        this.logger.warn(
          `audit conversation.subagent.killed failed: ${(err as Error).message}`,
        ),
      );

    // 4. SSE · 主 conv owner UI ToolCard 自动刷新
    this.userStream.publishToUser(child.userId, {
      type: 'subagent.failed',
      parentConvId: ctx.conversationId,
      childConvId: childId,
      error: `killed: ${reason}`,
    });
  }

  /** archive / markInterrupted / markErrored 钩子 · 级联 kill 所有 active 子 agent */
  private async cascadeKillSubagents(
    user: CurrentUser,
    parentConvId: string,
    reason: SubagentKillReason,
  ): Promise<void> {
    const children = await this.prisma.conversation.findMany({
      where: {
        tenantId: user.tenantId,
        parentConversationId: parentConvId,
        lineageReason: 'subagent',
        archivedAt: null,
      },
      select: { id: true, userId: true },
    });
    if (children.length === 0) return;
    this.logger.log(
      `[subagent] cascade kill ${children.length} child(ren) of ${parentConvId} reason=${reason}`,
    );
    const ctxStub: ExtensionContext = {
      tenantId: user.tenantId,
      userId: user.id,
      conversationId: parentConvId,
      workspaceId: '', // not used in killSubagent
      expired: false,
      expiresAt: 0,
    };
    for (const c of children) {
      await this.killSubagent(ctxStub, c.id, reason).catch((err) =>
        this.logger.warn(
          `cascade kill subagent ${c.id} failed: ${(err as Error).message}`,
        ),
      );
    }
  }

  /** 取 child 最后一条 assistant message · 没找到时 fallback 提示语 */
  private async lastAssistantText(childId: string): Promise<string> {
    const msg = await this.prisma.message.findFirst({
      where: { conversationId: childId, role: 'assistant' },
      orderBy: { createdAt: 'desc' },
    });
    return msg?.content ?? '(子 agent 无输出)';
  }

  /**
   * 反查 user + memberships 构造 CurrentUser · 给 spawnSubagent 内复用 sendMessage / ensurePiProcess。
   * 注意:仅在 sub-agent 通路用 · 不要在 admin 流程复用(admin 通常有 ctx.user.session)。
   */
  private async loadCurrentUser(
    userId: string,
    tenantId: string,
  ): Promise<CurrentUser> {
    const row = await this.prisma.user.findFirst({
      where: { id: userId, tenantId },
      include: {
        tenant: { select: { slug: true } },
        memberships: {
          include: {
            workspace: {
              select: { id: true, name: true, rootPath: true, scope: true },
            },
          },
        },
      },
    });
    if (!row) {
      throw new NotFoundException(`user ${userId} not found in tenant ${tenantId}`);
    }
    return {
      id: row.id,
      tenantId: row.tenantId,
      tenantSlug: row.tenant.slug,
      email: row.email,
      name: row.name,
      role: row.role,
      systemRole: row.systemRole as 'admin' | 'member',
      workspaces: row.memberships.map((m) => ({
        id: m.workspaceId,
        name: m.workspace.name,
        rootPath: m.workspace.rootPath,
        scope: m.workspace.scope,
        role: m.role as 'owner' | 'member' | 'viewer',
      })),
      session: null,
    };
  }
}
