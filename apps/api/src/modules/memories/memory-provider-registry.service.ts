import { Injectable, Logger } from '@nestjs/common';
import { BuiltinMemoryProvider, type MemoryProvider } from '@efy/pi-runtime';
import { PrismaService } from '../db/prisma.service';

/**
 * MemoryProvider 注册中心 · v0.2 M13 PR6。
 *
 * 按 tenantId 查 TenantMemoryConfig.providerKind · 返回对应 MemoryProvider 实例。
 *
 * v0.2 阶段一只有 builtin 一个 provider · 其他 providerKind('mem0' / 'honcho' /
 * 'supermemory')配置存在但实例未实现 → fallback builtin + logger.warn。
 *
 * v0.3+ 起注册具体 adapter:
 *   if (cfg.providerKind === 'mem0') return new Mem0Provider(decrypt(cfg.apiKeyCipher), cfg.namespaceId);
 */
@Injectable()
export class MemoryProviderRegistryService {
  private readonly logger = new Logger(MemoryProviderRegistryService.name);
  private readonly builtin = new BuiltinMemoryProvider();

  constructor(private readonly prisma: PrismaService) {}

  /**
   * 拿当前 tenant 启用的 MemoryProvider。
   * - 未配置 → builtin(默认行为)
   * - providerKind='builtin' → builtin
   * - 其他 providerKind 且 v0.2 阶段一未实现 → fallback builtin + warn
   * - enabled=false → 也 fallback builtin(用户主动停用外部 provider)
   */
  async getForTenant(tenantId: string): Promise<MemoryProvider> {
    const cfg = await this.prisma.tenantMemoryConfig.findUnique({
      where: { tenantId },
    });
    if (!cfg) return this.builtin;
    if (!cfg.enabled) return this.builtin;
    if (cfg.providerKind === 'builtin') return this.builtin;

    this.logger.warn(
      `tenant ${tenantId} configured providerKind=${cfg.providerKind} but adapter not implemented in v0.2; falling back to builtin`,
    );
    return this.builtin;
  }

  /**
   * 列出当前所有可用的 provider 名称(用于 admin 设置页选项渲染)。
   * v0.2 只返 builtin · v0.3+ 起加 mem0 / honcho / supermemory。
   */
  listAvailable(): Array<{ name: string; implemented: boolean }> {
    return [
      { name: 'builtin', implemented: true },
      { name: 'mem0', implemented: false },
      { name: 'honcho', implemented: false },
      { name: 'supermemory', implemented: false },
    ];
  }
}
