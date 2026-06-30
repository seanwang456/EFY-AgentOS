/**
 * docs/v0.2/23-mcp-bridge.md §5 · v0.2.2 M15 PR1
 *
 * MCP server config admin CRUD service:
 *  - envVars 走 AES-256-GCM(复用 crypto.util · 红线 34/46)
 *  - response 仅露 key 名 + 末 4 位 mask
 *  - 跨租户 query 全显式 `where: { tenantId }`(红线 15/48)
 *  - AuditLog 直接 prisma.auditLog.create(无 helper wrapper · 同 users/skills 模式)
 *
 * PR2 加 McpBridgeService 连接池;PR3 加 /api/mcp/call 转发;本 PR 仅 schema + CRUD。
 */
import {
  BadGatewayException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type McpServerConfig } from '@efy/db';
import { PrismaService } from '../db/prisma.service';
import {
  decryptFromString,
  encryptToString,
  maskApiKey,
} from '../tenant-llm-config/crypto.util';
import type { CurrentUser } from '../auth/types';
import { McpBridgeService } from './mcp-bridge.service';
import type {
  CreateMcpServerDto,
  McpListToolsResponse,
  McpServerConfigSnapshot,
  McpServerResponse,
  McpStatus,
  McpToolSchema,
  McpTransport,
  PatchMcpServerDto,
} from './types';

@Injectable()
export class McpConfigService {
  private readonly logger = new Logger(McpConfigService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly bridge: McpBridgeService,
  ) {}

  async list(admin: CurrentUser): Promise<McpServerResponse[]> {
    this.assertAdmin(admin);
    const rows = await this.prisma.mcpServerConfig.findMany({
      where: { tenantId: admin.tenantId },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((r) => this.toResponse(r));
  }

  async create(
    admin: CurrentUser,
    dto: CreateMcpServerDto,
  ): Promise<McpServerResponse> {
    this.assertAdmin(admin);

    const dup = await this.prisma.mcpServerConfig.findFirst({
      where: { tenantId: admin.tenantId, slug: dto.slug },
      select: { id: true },
    });
    if (dup) {
      throw new ConflictException(
        `slug "${dto.slug}" already exists in this tenant`,
      );
    }

    const envVarsCipher = this.encryptEnvVarsIfPresent(dto.envVars);

    const row = await this.prisma.mcpServerConfig.create({
      data: {
        tenantId: admin.tenantId,
        name: dto.name,
        slug: dto.slug,
        transport: dto.transport,
        command: dto.command ?? null,
        args: dto.args ?? [],
        url: dto.url ?? null,
        envVarsCipher,
        enabledTools: dto.enabledTools ?? [],
      },
    });

    await this.prisma.auditLog
      .create({
        data: {
          tenantId: admin.tenantId,
          userId: admin.id,
          action: 'mcp.server.created',
          targetType: 'McpServerConfig',
          targetId: row.id,
          after: {
            name: row.name,
            slug: row.slug,
            transport: row.transport,
            enabledToolsCount: row.enabledTools.length,
            hasEnvVars: row.envVarsCipher !== null,
          } as Prisma.InputJsonObject,
        },
      })
      .catch((e) =>
        this.logger.warn(`audit mcp.server.created failed: ${(e as Error).message}`),
      );

    return this.toResponse(row);
  }

  async patch(
    admin: CurrentUser,
    id: string,
    dto: PatchMcpServerDto,
  ): Promise<McpServerResponse> {
    this.assertAdmin(admin);

    const target = await this.prisma.mcpServerConfig.findFirst({
      where: { id, tenantId: admin.tenantId },
    });
    if (!target) {
      throw new NotFoundException(`mcp server ${id} not found`);
    }

    // slug 改了 → 检查冲突
    if (dto.slug && dto.slug !== target.slug) {
      const dup = await this.prisma.mcpServerConfig.findFirst({
        where: { tenantId: admin.tenantId, slug: dto.slug, NOT: { id } },
        select: { id: true },
      });
      if (dup) {
        throw new ConflictException(
          `slug "${dto.slug}" already exists in this tenant`,
        );
      }
    }

    const update: Prisma.McpServerConfigUpdateInput = {};
    if (dto.name !== undefined) update.name = dto.name;
    if (dto.slug !== undefined) update.slug = dto.slug;
    if (dto.transport !== undefined) update.transport = dto.transport;
    if (dto.command !== undefined) update.command = dto.command;
    if (dto.args !== undefined) update.args = dto.args;
    if (dto.url !== undefined) update.url = dto.url;
    if (dto.envVars !== undefined) {
      update.envVarsCipher = this.encryptEnvVarsIfPresent(dto.envVars);
    }
    if (dto.enabledTools !== undefined) update.enabledTools = dto.enabledTools;
    if (dto.status !== undefined) update.status = dto.status;

    const before = {
      name: target.name,
      slug: target.slug,
      transport: target.transport,
      enabledToolsCount: target.enabledTools.length,
      status: target.status,
    };
    const updated = await this.prisma.mcpServerConfig.update({
      where: { id },
      data: update,
    });

    // 任一连接相关字段变化 → 断开旧 bridge client(避免轮换 token / 改命令 / disable 后旧 stdio
    // 子进程继续活到进程退出)· 用 OLD slug(target.slug)作为 bridge map key · disable / refresh
    // 都依赖这一步。下次请求会按需懒重连。
    const connectionDirty =
      dto.transport !== undefined ||
      dto.command !== undefined ||
      dto.args !== undefined ||
      dto.url !== undefined ||
      dto.envVars !== undefined ||
      dto.status !== undefined ||
      (dto.slug !== undefined && dto.slug !== target.slug);
    if (connectionDirty) {
      await this.bridge.disconnect(target.tenantId, target.slug);
    }

    await this.prisma.auditLog
      .create({
        data: {
          tenantId: admin.tenantId,
          userId: admin.id,
          action: 'mcp.server.updated',
          targetType: 'McpServerConfig',
          targetId: id,
          before: before as Prisma.InputJsonObject,
          after: {
            name: updated.name,
            slug: updated.slug,
            transport: updated.transport,
            enabledToolsCount: updated.enabledTools.length,
            status: updated.status,
            envVarsRotated: dto.envVars !== undefined,
          } as Prisma.InputJsonObject,
        },
      })
      .catch((e) =>
        this.logger.warn(`audit mcp.server.updated failed: ${(e as Error).message}`),
      );

    return this.toResponse(updated);
  }

  async delete(admin: CurrentUser, id: string): Promise<void> {
    this.assertAdmin(admin);

    const target = await this.prisma.mcpServerConfig.findFirst({
      where: { id, tenantId: admin.tenantId },
    });
    if (!target) {
      throw new NotFoundException(`mcp server ${id} not found`);
    }

    // 先 close client(若有 in-memory 连接)再删 DB row · 避免泄漏 stdio 子进程
    await this.bridge.disconnect(target.tenantId, target.slug);

    await this.prisma.mcpServerConfig.delete({ where: { id } });

    await this.prisma.auditLog
      .create({
        data: {
          tenantId: admin.tenantId,
          userId: admin.id,
          action: 'mcp.server.deleted',
          targetType: 'McpServerConfig',
          targetId: id,
          before: {
            name: target.name,
            slug: target.slug,
            transport: target.transport,
          } as Prisma.InputJsonObject,
        },
      })
      .catch((e) =>
        this.logger.warn(`audit mcp.server.deleted failed: ${(e as Error).message}`),
      );
  }

  private assertAdmin(user: CurrentUser): void {
    if (user.systemRole !== 'admin') {
      throw new ForbiddenException('admin only');
    }
  }

  private encryptEnvVarsIfPresent(
    envVars: Record<string, string> | undefined,
  ): string | null {
    if (!envVars || Object.keys(envVars).length === 0) return null;
    return encryptToString(JSON.stringify(envVars));
  }

  private toResponse(row: McpServerConfig): McpServerResponse {
    let envVarsMasked: Record<string, string> | null = null;
    if (row.envVarsCipher) {
      try {
        const plain = JSON.parse(decryptFromString(row.envVarsCipher)) as Record<
          string,
          string
        >;
        envVarsMasked = Object.fromEntries(
          Object.entries(plain).map(([k, v]) => [k, maskApiKey(v) ?? '']),
        );
      } catch (e) {
        this.logger.warn(
          `decrypt envVars failed for ${row.id}: ${(e as Error).message}`,
        );
        envVarsMasked = {};
      }
    }
    // PR2 起 · 从 bridge 缓存查 toolCount + status · 不触发连接
    const bridge = this.bridge.getCachedSnapshot(row.tenantId, row.slug);
    return {
      id: row.id,
      name: row.name,
      slug: row.slug,
      transport: row.transport as McpTransport,
      command: row.command,
      args: row.args,
      url: row.url,
      envVarsMasked,
      enabledTools: row.enabledTools,
      status: row.status as McpStatus,
      toolCount: bridge.toolCount,
      bridgeStatus: bridge.status,
      bridgeError: bridge.lastError,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  // ---------- PR2 起 · admin /tools + /refresh 端点支撑 ----------

  /** GET /api/admin/mcp-servers/:id/tools · 拉 server 暴露的 tool list(命中 5min 缓存)*/
  async listToolsForServer(
    admin: CurrentUser,
    id: string,
  ): Promise<McpListToolsResponse> {
    this.assertAdmin(admin);
    const snap = await this.snapshotForBridge(admin, id);
    try {
      const tools = await this.bridge.listTools(snap);
      return {
        slug: snap.slug,
        tools,
        fetchedAt: new Date().toISOString(),
      };
    } catch (e) {
      // 红线 49 · 连接失败不抛 500 · 转 502 + 透传错误给 admin UI 用
      throw new BadGatewayException(
        `mcp server "${snap.slug}" unavailable: ${(e as Error).message}`,
      );
    }
  }

  /** POST /api/admin/mcp-servers/:id/refresh · admin 触发重连 · 清缓存 · 返回最新 tool list */
  async refreshServerConnection(
    admin: CurrentUser,
    id: string,
  ): Promise<McpListToolsResponse> {
    this.assertAdmin(admin);
    const snap = await this.snapshotForBridge(admin, id);
    let tools: McpToolSchema[];
    try {
      tools = await this.bridge.forceRefresh(snap);
    } catch (e) {
      throw new BadGatewayException(
        `mcp server "${snap.slug}" unavailable: ${(e as Error).message}`,
      );
    }

    await this.prisma.auditLog
      .create({
        data: {
          tenantId: admin.tenantId,
          userId: admin.id,
          action: 'mcp.server.refreshed',
          targetType: 'McpServerConfig',
          targetId: id,
          after: {
            slug: snap.slug,
            toolCount: tools.length,
          } as Prisma.InputJsonObject,
        },
      })
      .catch((e) =>
        this.logger.warn(
          `audit mcp.server.refreshed failed: ${(e as Error).message}`,
        ),
      );

    return {
      slug: snap.slug,
      tools,
      fetchedAt: new Date().toISOString(),
    };
  }

  /** 解密 envVars + 校验 · 返回 bridge 内部 snapshot · 不暴露 cipher */
  private async snapshotForBridge(
    admin: CurrentUser,
    id: string,
  ): Promise<McpServerConfigSnapshot> {
    const row = await this.prisma.mcpServerConfig.findFirst({
      where: { id, tenantId: admin.tenantId },
    });
    if (!row) {
      throw new NotFoundException(`mcp server ${id} not found`);
    }
    let envVars: Record<string, string> | null = null;
    if (row.envVarsCipher) {
      try {
        envVars = JSON.parse(decryptFromString(row.envVarsCipher)) as Record<
          string,
          string
        >;
      } catch (e) {
        this.logger.warn(
          `decrypt envVars failed during bridge snapshot for ${row.id}: ${(e as Error).message}`,
        );
        envVars = null;
      }
    }
    return {
      id: row.id,
      tenantId: row.tenantId,
      slug: row.slug,
      transport: row.transport as McpTransport,
      command: row.command,
      args: row.args,
      url: row.url,
      envVars,
    };
  }

  /** PR3 内部使用 · 通过 (tenantId, slug) 反查 snapshot · 供 efy-mcp-bridge.ts 转发用 */
  async snapshotBySlugInternal(
    tenantId: string,
    slug: string,
  ): Promise<McpServerConfigSnapshot | null> {
    const row = await this.prisma.mcpServerConfig.findFirst({
      where: { tenantId, slug, status: 'active' },
    });
    if (!row) return null;
    let envVars: Record<string, string> | null = null;
    if (row.envVarsCipher) {
      try {
        envVars = JSON.parse(decryptFromString(row.envVarsCipher)) as Record<
          string,
          string
        >;
      } catch (e) {
        this.logger.warn(
          `decrypt envVars failed in snapshotBySlugInternal for ${row.id}: ${(e as Error).message}`,
        );
        envVars = null;
      }
    }
    return {
      id: row.id,
      tenantId: row.tenantId,
      slug: row.slug,
      transport: row.transport as McpTransport,
      command: row.command,
      args: row.args,
      url: row.url,
      envVars,
    };
  }
}
