/**
 * docs/v0.2/23-mcp-bridge.md §4 + §5.3 · v0.2.2 M15 PR3
 *
 * Pi extension(`efy-mcp-bridge.ts`)调用入口:
 *   GET  /api/extensions/mcp/tools  · before_agent_start 拉 tool schemas
 *   POST /api/extensions/mcp/call   · before_tool_call 拦截 mcp_* 转发
 *
 * 红线:
 *  - 红线 25 · 走 `ExtensionTokenGuard` HMAC token · 不走 cookie session(本仓现 8 个 extension 端点)
 *  - 红线 47 · enabledTools 白名单校验 · 未启用 tool 调用 → 403 + AuditLog `mcp.tool_call.blocked`
 *  - 红线 48 · 强制 `where: { tenantId: ctx.tenantId }` · ctx 由 guard 反查 conversation 注入
 *  - 红线 49 · server 不可达 → 502 + AuditLog `mcp.tool_call.failed` · 不阻塞主 agent
 */
import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Logger,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { Prisma } from '@efy/db';
import { PrismaService } from '../db/prisma.service';
import { Public } from '../auth/public.decorator';
import { ExtensionTokenGuard } from '../memories/extension-token.guard';
import type { ExtensionContext } from '../memories/extension-token.guard';
import { McpBridgeService } from './mcp-bridge.service';
import { McpConfigService } from './mcp-config.service';
import type {
  McpServerConfigSnapshot,
  McpToolSchema,
} from './types';

const CallBodySchema = z
  .object({
    slug: z.string().min(1).max(30),
    tool: z.string().min(1).max(100),
    args: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

/**
 * before_agent_start 拉 tool list 时,单个 server 的连接 + listTools 上限。
 * bridge 内部最多 3 次重试 × 5s 间隔(~15s),不能让一个挂掉的 server 拖慢整个 Pi 启动。
 */
const EXTENSION_LIST_TOOLS_TIMEOUT_MS = 5000;

interface ExtensionToolDescriptor {
  /** Pi extension 注册时用的工具名 · 形如 `mcp_<slug>_<tool>` */
  toolName: string;
  /** 后端 /api/extensions/mcp/call 转发时回填 · admin 启用名单里的原始 tool 名 */
  serverSlug: string;
  serverName: string;
  remoteName: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

interface ExtensionToolsResponse {
  tools: ExtensionToolDescriptor[];
  fetchedAt: string;
}

interface CallToolResponse {
  content: unknown;
  isError: boolean;
  durationMs: number;
}

@Controller()
@Public()
@UseGuards(ExtensionTokenGuard)
export class McpExtensionController {
  private readonly logger = new Logger(McpExtensionController.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly bridge: McpBridgeService,
    private readonly config: McpConfigService,
  ) {}

  /**
   * GET /api/extensions/mcp/tools
   * before_agent_start 调:返回当前 tenant 所有 active server 的启用 tool list。
   * 失败的 server 静默跳过(红线 49 · 不阻塞主 agent 启动)。
   */
  @Get('api/extensions/mcp/tools')
  async listTools(@Req() req: FastifyRequest): Promise<ExtensionToolsResponse> {
    const ctx = this.getCtx(req);
    const servers = await this.prisma.mcpServerConfig.findMany({
      where: { tenantId: ctx.tenantId, status: 'active' },
    });
    // 红线 47 严格 · 空 enabledTools = admin 未策划 · 一律不暴露 tool · 也不连接 server
    // (避免 server 不可达时 bridge 内部 3×5s=15s 阻塞拖慢 Pi 启动)。
    // admin UI 用 /api/admin/mcp-servers/:id/tools 看全量 tool list 决定勾选 · 见 mcp-admin.controller.ts。
    const curated = servers.filter((s) => s.enabledTools.length > 0);

    // 并发 + 短超时 · 单个 server 不可达不能拖垮整个端点(红线 49)
    const results = await Promise.allSettled(
      curated.map(async (server) => {
        const snap = await this.snapshotFromRow(server);
        const toolSchemas = await this.raceWithTimeout(
          this.bridge.listTools(snap),
          EXTENSION_LIST_TOOLS_TIMEOUT_MS,
          `listTools timed out after ${EXTENSION_LIST_TOOLS_TIMEOUT_MS}ms`,
        );
        return { server, toolSchemas };
      }),
    );

    const tools: ExtensionToolDescriptor[] = [];
    for (let i = 0; i < results.length; i++) {
      const res = results[i];
      const server = curated[i];
      if (res.status === 'rejected') {
        this.logger.warn(
          `[mcp:${ctx.tenantId}:${server.slug}] listTools failed during extension load: ${(res.reason as Error).message}`,
        );
        continue;
      }
      const whitelist = new Set(server.enabledTools);
      for (const t of res.value.toolSchemas) {
        if (!whitelist.has(t.name)) continue;
        tools.push({
          toolName: `mcp_${server.slug}_${t.name}`,
          serverSlug: server.slug,
          serverName: server.name,
          remoteName: t.name,
          description: t.description,
          inputSchema: t.inputSchema,
        });
      }
    }
    return { tools, fetchedAt: new Date().toISOString() };
  }

  private async raceWithTimeout<T>(
    promise: Promise<T>,
    timeoutMs: number,
    message: string,
  ): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    });
    try {
      return await Promise.race([promise, timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * POST /api/extensions/mcp/call
   * before_tool_call 拦截 mcp_<slug>_<tool> 转发到此。
   * 白名单 + 跨租户校验 + AuditLog · 502 表示 server 不可达 · 不抛 500。
   */
  @Post('api/extensions/mcp/call')
  async callTool(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<CallToolResponse> {
    const ctx = this.getCtx(req);
    const parsed = CallBodySchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    const { slug, tool, args } = parsed.data;

    const server = await this.prisma.mcpServerConfig.findFirst({
      where: {
        tenantId: ctx.tenantId,
        slug,
        status: 'active',
      },
    });
    if (!server) {
      // 红线 47 · 不存在或 disabled 视为未白名单 → 403
      await this.logCall(ctx, slug, tool, 'mcp.tool_call.blocked', 0, 'server not found or disabled');
      throw new ForbiddenException(
        `mcp server "${slug}" not found or disabled in this tenant`,
      );
    }

    // 红线 47 严格 · 空 enabledTools = admin 未策划 · 一律拒(避免默认无意识开放)
    if (!server.enabledTools.includes(tool)) {
      await this.logCall(
        ctx,
        slug,
        tool,
        'mcp.tool_call.blocked',
        0,
        server.enabledTools.length === 0
          ? 'enabledTools whitelist is empty (admin has not curated)'
          : 'tool not in enabledTools whitelist',
      );
      throw new ForbiddenException(
        `mcp tool "${tool}" not in enabledTools whitelist for server "${slug}"`,
      );
    }

    const snap = await this.snapshotFromRow(server);
    const startedAt = Date.now();
    try {
      const result = await this.bridge.callTool(snap, tool, args);
      const durationMs = Date.now() - startedAt;
      await this.logCall(
        ctx,
        slug,
        tool,
        result.isError ? 'mcp.tool_call.failed' : 'mcp.tool_call.ok',
        durationMs,
        result.isError ? 'tool returned isError=true' : null,
      );
      return {
        content: result.content,
        isError: result.isError ?? false,
        durationMs,
      };
    } catch (e) {
      const durationMs = Date.now() - startedAt;
      const errMsg = (e as Error).message;
      await this.logCall(
        ctx,
        slug,
        tool,
        'mcp.tool_call.failed',
        durationMs,
        errMsg,
      );
      // 红线 49 · 失败不抛 500 · 返回 isError=true 给 Pi extension 自降级
      return {
        content: [{ type: 'text', text: `MCP 调用失败:${errMsg}` }],
        isError: true,
        durationMs,
      };
    }
  }

  private getCtx(req: FastifyRequest): ExtensionContext {
    const ctx = (req as FastifyRequest & { extensionContext?: ExtensionContext })
      .extensionContext;
    if (!ctx) {
      // ExtensionTokenGuard 应已校 · 防御性
      throw new ForbiddenException('extension context missing');
    }
    return ctx;
  }

  /** 把 Prisma row 解密 envVars 后构造 bridge snapshot · 不重新走 service(简化依赖)*/
  private async snapshotFromRow(
    server: Awaited<ReturnType<PrismaService['mcpServerConfig']['findFirst']>>,
  ): Promise<McpServerConfigSnapshot> {
    if (!server) throw new Error('row required');
    const snap = await this.config.snapshotBySlugInternal(
      server.tenantId,
      server.slug,
    );
    if (!snap) throw new Error(`snapshot not available for ${server.slug}`);
    return snap;
  }

  private async logCall(
    ctx: ExtensionContext,
    slug: string,
    tool: string,
    action: 'mcp.tool_call.ok' | 'mcp.tool_call.blocked' | 'mcp.tool_call.failed',
    durationMs: number,
    error: string | null,
  ): Promise<void> {
    await this.prisma.auditLog
      .create({
        data: {
          tenantId: ctx.tenantId,
          userId: ctx.userId,
          action,
          targetType: 'McpServerConfig',
          targetId: null,
          metadata: {
            slug,
            tool,
            durationMs,
            conversationId: ctx.conversationId,
            error,
          } as Prisma.InputJsonObject,
        },
      })
      .catch((e) =>
        this.logger.warn(
          `audit ${action} failed: ${(e as Error).message}`,
        ),
      );
  }
}
