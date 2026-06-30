import { BadRequestException, Body, Controller, Get, Patch, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { Prisma } from '@efy/db';
import { AdminGuard } from '../auth/admin.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import type { CurrentUser as CurrentUserType } from '../auth/types';
import { PrismaService } from '../db/prisma.service';
import { MemoryProviderRegistryService } from './memory-provider-registry.service';

/**
 * v0.2 M13 PR6 · admin 设置页 Memory Provider section · 红线 36' 仅 admin 可改。
 *
 * GET   /api/admin/memory-providers — 当前 tenant 配置 + 可用 provider 列表
 * PATCH /api/admin/memory-providers — 改 providerKind / enabled / namespaceId / apiKeyCipher
 *
 * v0.2 阶段一只有 builtin 可用 · 其他 provider 列表里返 implemented=false,前端 grayed。
 */
// v0.2 阶段一仅 builtin · 不接受 apiKey(红线 34 加密通道未 wire · 静默 drop 会误导)
// v0.3 接外部 provider 时再加 apiKey 字段 · 配合 encryptToString 写 apiKeyCipher。
const PatchSchema = z
  .object({
    providerKind: z.enum(['builtin', 'mem0', 'honcho', 'supermemory']).optional(),
    enabled: z.boolean().optional(),
    namespaceId: z.string().min(1).max(200).nullable().optional(),
    extraConfig: z.record(z.unknown()).nullable().optional(),
  })
  .strict();

@Controller('api/admin/memory-providers')
@UseGuards(AdminGuard)
export class MemoryProvidersController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: MemoryProviderRegistryService,
  ) {}

  @Get()
  async get(@CurrentUser() user: CurrentUserType) {
    const cfg = await this.prisma.tenantMemoryConfig.findUnique({
      where: { tenantId: user.tenantId },
    });
    return {
      current: cfg
        ? {
            providerKind: cfg.providerKind,
            enabled: cfg.enabled,
            namespaceId: cfg.namespaceId,
            hasApiKey: !!cfg.apiKeyCipher,
            extraConfig: cfg.extraConfig,
            updatedAt: cfg.updatedAt.toISOString(),
          }
        : {
            providerKind: 'builtin',
            enabled: true,
            namespaceId: null,
            hasApiKey: false,
            extraConfig: null,
            updatedAt: null,
          },
      available: this.registry.listAvailable(),
    };
  }

  @Patch()
  async patch(@CurrentUser() user: CurrentUserType, @Body() body: unknown) {
    const parsed = PatchSchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const input = parsed.data;

    // v0.2 阶段一只允许 builtin · 设置其他 provider 写库 + warn(为 v0.3 留位 · 不实际生效)
    const data: Prisma.TenantMemoryConfigUpdateInput = {};
    if (input.providerKind !== undefined) data.providerKind = input.providerKind;
    if (input.enabled !== undefined) data.enabled = input.enabled;
    if (input.namespaceId !== undefined) data.namespaceId = input.namespaceId;
    if (input.extraConfig !== undefined) {
      data.extraConfig =
        input.extraConfig === null ? Prisma.DbNull : (input.extraConfig as Prisma.InputJsonValue);
    }

    const updated = await this.prisma.tenantMemoryConfig.upsert({
      where: { tenantId: user.tenantId },
      update: data,
      create: {
        tenantId: user.tenantId,
        providerKind: input.providerKind ?? 'builtin',
        enabled: input.enabled ?? true,
        namespaceId: input.namespaceId ?? null,
        extraConfig:
          input.extraConfig == null
            ? Prisma.DbNull
            : (input.extraConfig as Prisma.InputJsonValue),
      },
    });

    await this.prisma.auditLog
      .create({
        data: {
          tenantId: user.tenantId,
          userId: user.id,
          action: 'tenant.memory_provider_changed',
          targetType: 'TenantMemoryConfig',
          targetId: user.tenantId,
          after: {
            providerKind: updated.providerKind,
            enabled: updated.enabled,
            namespaceId: updated.namespaceId,
          } satisfies Prisma.InputJsonValue,
        },
      })
      .catch(() => {
        /* swallow */
      });

    return {
      providerKind: updated.providerKind,
      enabled: updated.enabled,
      namespaceId: updated.namespaceId,
      hasApiKey: !!updated.apiKeyCipher,
      extraConfig: updated.extraConfig,
      updatedAt: updated.updatedAt.toISOString(),
    };
  }
}
