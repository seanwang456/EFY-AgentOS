import {
  BadRequestException,
  Body,
  Controller,
  Get,
  NotFoundException,
  Patch,
} from '@nestjs/common';
import { z } from 'zod';
import { Prisma } from '@efy/db';
import { DEFAULT_ALLOWED_TOOLS } from '@efy/shared';
import { RuntimeRegistry } from '@efy/pi-runtime';
import { PrismaService } from '../db/prisma.service';
import { CurrentUser } from '../auth/current-user.decorator';
import type { CurrentUser as CurrentUserType } from '../auth/types';
import { RuntimeHealthService } from './runtime-health.service';

/**
 * v0.2 M12 PR4 · admin /settings?tab=sandbox 配
 * - customBlockPatterns:string 数组 · 每个必须是合法 regex(server 校验 · 否则 400)
 * - networkAuditEnabled:开关 Layer 4 网络外联 audit
 * - allowedPaths 字段保留(spawn 时由 workspace allowedRoots 覆盖)
 */
const BashSandboxRulesSchema = z
  .object({
    customBlockPatterns: z.array(z.string().min(1).max(500)).max(50).optional(),
    networkAuditEnabled: z.boolean().optional(),
    /**
     * v0.2 M12 PR4 修订 · admin 显式整体关沙箱(红线 44 例外)。
     * spawn 路径会落高显著 AuditLog · 不静默。
     */
    disabled: z.boolean().optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    for (const pat of val.customBlockPatterns ?? []) {
      try {
        new RegExp(pat, 'i');
      } catch {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `invalid regex: ${pat}`,
        });
      }
    }
  });

const PatchRuntimeConfigSchema = z.object({
  allowedTools: z.array(z.string()).optional(),
  disabledTools: z.array(z.string()).optional(),
  idleTimeoutSeconds: z.number().int().positive().max(86_400).optional(),
  piNpmPackage: z.string().min(1).max(200).optional(),
  piVersion: z.string().min(1).max(50).optional(),
  /** v0.2 M12 PR4 · null = 清空回 default;omit = 不动 */
  bashSandboxRules: BashSandboxRulesSchema.nullable().optional(),
  /** v0.2 M16 PR4 · 默认 runtime 名 · 必须 ∈ registry.names() */
  activeRuntime: z.string().min(1).max(50).optional(),
});

// 已知的可勾选工具集合(M10 PR2)。
// - 基础 4 工具强制启用(autoMerge),admin 也不能去掉
// - write/edit 可选
// - bash 可选但触发 dangerous AuditLog
const VALID_TOOLS = new Set(['read', 'grep', 'find', 'ls', 'write', 'edit', 'bash']);

@Controller('api/runtime')
export class RuntimeController {
  constructor(
    private readonly health: RuntimeHealthService,
    private readonly prisma: PrismaService,
    private readonly registry: RuntimeRegistry,
  ) {}

  @Get('runtimes')
  listRuntimes() {
    // v0.2 M16 PR4 · 暴露当前注册的 runtime 列表给前端 RuntimeSection · 用于校验 + 显示
    return this.registry.list().map((r) => ({
      name: r.name,
      capabilities: r.capabilities,
    }));
  }

  @Get('health')
  getHealth() {
    return this.health.check();
  }

  /**
   * 服务端注册的 slash 命令(前端浮层会和客户端命令合并)。
   * 后续 mcp / extension 可以在这里 push 自己的命令。
   */
  @Get('commands')
  getCommands() {
    return [
      {
        name: 'compact',
        desc: '压缩 Pi 会话上下文(减少 token 占用)',
        kind: 'efy-shortcut' as const,
        path: '/api/conversations/:id/compact',
        method: 'POST' as const,
      },
    ];
  }

  @Get('config')
  async getConfig(@CurrentUser() user: CurrentUserType) {
    const cfg = await this.prisma.runtimeConfig.findUnique({
      where: { tenantId_userId: { tenantId: user.tenantId, userId: user.id } },
    });
    if (!cfg) {
      throw new NotFoundException(
        `RuntimeConfig not found for user ${user.email}; run init-local-user`,
      );
    }
    return cfg;
  }

  @Patch('config')
  async updateConfig(@CurrentUser() user: CurrentUserType, @Body() body: unknown) {
    const parsed = PatchRuntimeConfigSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    const patch = parsed.data;

    // 工具校验(M10 PR2):
    // 1. 必须是已知工具
    // 2. 必含 DEFAULT_ALLOWED_TOOLS(基础 4 工具,管理员也不能去掉)
    let allowedTools = patch.allowedTools;
    if (allowedTools) {
      const invalid = allowedTools.filter((t) => !VALID_TOOLS.has(t));
      if (invalid.length > 0) {
        throw new BadRequestException(`unknown tools: ${invalid.join(', ')}`);
      }
      allowedTools = Array.from(new Set([...DEFAULT_ALLOWED_TOOLS, ...allowedTools]));
    }

    // v0.2 M16 PR4 · activeRuntime 必须 ∈ registry.names()(红线 50/51)
    if (patch.activeRuntime !== undefined && !this.registry.has(patch.activeRuntime)) {
      throw new BadRequestException(
        `activeRuntime '${patch.activeRuntime}' is not registered; available: ${this.registry.names().join(', ')}`,
      );
    }

    const before = await this.prisma.runtimeConfig.findUnique({
      where: { tenantId_userId: { tenantId: user.tenantId, userId: user.id } },
    });
    if (!before) {
      throw new NotFoundException(
        `RuntimeConfig not found for user ${user.email}; run init-local-user`,
      );
    }

    const bashSandboxRulesUpdate =
      patch.bashSandboxRules === undefined
        ? undefined
        : patch.bashSandboxRules === null
          ? Prisma.JsonNull
          : (patch.bashSandboxRules as Prisma.InputJsonObject);

    const updated = await this.prisma.runtimeConfig.update({
      where: { tenantId_userId: { tenantId: user.tenantId, userId: user.id } },
      data: {
        ...(allowedTools ? { allowedTools } : {}),
        ...(patch.disabledTools ? { disabledTools: patch.disabledTools } : {}),
        ...(patch.idleTimeoutSeconds ? { idleTimeoutSeconds: patch.idleTimeoutSeconds } : {}),
        ...(patch.piNpmPackage ? { piNpmPackage: patch.piNpmPackage } : {}),
        ...(patch.piVersion ? { piVersion: patch.piVersion } : {}),
        ...(bashSandboxRulesUpdate !== undefined
          ? { bashSandboxRules: bashSandboxRulesUpdate }
          : {}),
        ...(patch.activeRuntime !== undefined ? { activeRuntime: patch.activeRuntime } : {}),
      },
    });

    // AuditLog(M10 PR2):按变更类型分两条
    const sortedEq = (a: string[], b: string[]) =>
      JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
    const toolsChanged =
      (allowedTools !== undefined && !sortedEq(allowedTools, before.allowedTools)) ||
      (patch.disabledTools !== undefined && !sortedEq(patch.disabledTools, before.disabledTools));
    const piChanged =
      (patch.piNpmPackage !== undefined && patch.piNpmPackage !== before.piNpmPackage) ||
      (patch.piVersion !== undefined && patch.piVersion !== before.piVersion);

    if (toolsChanged) {
      await this.prisma.auditLog.create({
        data: {
          tenantId: user.tenantId,
          userId: user.id,
          action: 'runtime_config.tools_changed',
          targetType: 'RuntimeConfig',
          targetId: updated.id,
          before: {
            allowedTools: before.allowedTools,
            disabledTools: before.disabledTools,
          },
          after: {
            allowedTools: updated.allowedTools,
            disabledTools: updated.disabledTools,
          },
          metadata: {
            dangerous: updated.allowedTools.includes('bash'),
          },
        },
      });
    }

    if (piChanged) {
      await this.prisma.auditLog.create({
        data: {
          tenantId: user.tenantId,
          userId: user.id,
          action: 'runtime_config.pi_changed',
          targetType: 'RuntimeConfig',
          targetId: updated.id,
          before: { piNpmPackage: before.piNpmPackage, piVersion: before.piVersion },
          after: { piNpmPackage: updated.piNpmPackage, piVersion: updated.piVersion },
        },
      });
    }

    // v0.2 M16 PR4 · activeRuntime 变化落 AuditLog(红线 50/51 · 切换仅影响新对话)
    if (
      patch.activeRuntime !== undefined &&
      patch.activeRuntime !== before.activeRuntime
    ) {
      await this.prisma.auditLog.create({
        data: {
          tenantId: user.tenantId,
          userId: user.id,
          action: 'runtime_config.active_runtime_changed',
          targetType: 'RuntimeConfig',
          targetId: updated.id,
          before: { activeRuntime: before.activeRuntime },
          after: { activeRuntime: updated.activeRuntime },
          metadata: { note: '仅影响新对话 · 已有对话保持原 runtime' },
        },
      });
    }

    // v0.2 M12 PR4 · 沙箱规则变化落 AuditLog(admin 是 tenant 唯一应配规则的角色 · 但端点本身按 user 自配)
    if (patch.bashSandboxRules !== undefined) {
      const beforeRules = (before.bashSandboxRules ?? null) as unknown;
      const afterRules = (updated.bashSandboxRules ?? null) as unknown;
      if (JSON.stringify(beforeRules) !== JSON.stringify(afterRules)) {
        await this.prisma.auditLog.create({
          data: {
            tenantId: user.tenantId,
            userId: user.id,
            action: 'runtime_config.sandbox_changed',
            targetType: 'RuntimeConfig',
            targetId: updated.id,
            before: { bashSandboxRules: beforeRules } as Prisma.InputJsonObject,
            after: { bashSandboxRules: afterRules } as Prisma.InputJsonObject,
          },
        });
      }
    }

    return {
      ...updated,
      _notice: '改动仅对新启动的 Pi 子进程生效;运行中的会话不受影响',
      _defaultAllowedTools: [...DEFAULT_ALLOWED_TOOLS],
    };
  }
}
