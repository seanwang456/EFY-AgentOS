/**
 * docs/15-scheduler.md · M9 PR4 · tenant 级 LLM 配置 service
 *
 * - admin GET/PATCH:回显时 key 总是 mask 末 4 位,从不暴露明文
 * - extension GET(internal):返回明文(extension 进程是 EFY spawn 的 Pi,信任链内部)
 * - 红线 34:APIKey AES-256-GCM 加密落库
 */
import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@efy/db';
import { PrismaService } from '../db/prisma.service';
import type { CurrentUser } from '../auth/types';
import { decryptFromString, encryptToString, maskApiKey } from './crypto.util';

export interface AdminConfigDto {
  llmProvider: string;
  llmBaseUrl: string | null;
  llmModel: string | null;
  /** 末 4 位回显;null 表示未设置 */
  llmApiKeyMask: string | null;
  /** M10.5 · Tavily Search API key 末 4 位回显;null = 未设置 */
  tavilyApiKeyMask: string | null;
  updatedAt: string | null;
}

export interface ExtensionConfigDto {
  llmProvider: string;
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface PatchConfigInput {
  llmBaseUrl?: string | null;
  llmModel?: string | null;
  /**
   * undefined · 保留原 key
   * null  · 清空 key
   * string · 用新明文 key 加密替换
   */
  llmApiKey?: string | null;
  /** M10.5 · Tavily Search API key,同 llmApiKey 语义(undefined 保留 / null 清空 / string 替换)*/
  tavilyApiKey?: string | null;
}

@Injectable()
export class TenantLlmConfigService {
  private readonly logger = new Logger(TenantLlmConfigService.name);

  constructor(private readonly prisma: PrismaService) {}

  private requireAdmin(user: CurrentUser) {
    if (user.systemRole !== 'admin') {
      throw new ForbiddenException('admin only');
    }
  }

  async getForAdmin(user: CurrentUser): Promise<AdminConfigDto> {
    this.requireAdmin(user);
    const row = await this.prisma.tenantLlmConfig.findUnique({
      where: { tenantId: user.tenantId },
    });
    if (!row) {
      return {
        llmProvider: 'openai-compatible',
        llmBaseUrl: null,
        llmModel: null,
        llmApiKeyMask: null,
        tavilyApiKeyMask: null,
        updatedAt: null,
      };
    }
    const llmMask = this.computeMask(row.llmApiKey);
    const tavilyMask = this.computeMask(row.tavilyApiKey);
    return {
      llmProvider: row.llmProvider,
      llmBaseUrl: row.llmBaseUrl,
      llmModel: row.llmModel,
      llmApiKeyMask: llmMask,
      tavilyApiKeyMask: tavilyMask,
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private computeMask(ciphertext: string | null): string | null {
    if (!ciphertext) return null;
    try {
      return maskApiKey(decryptFromString(ciphertext));
    } catch (err) {
      this.logger.warn(`decrypt mask failed: ${(err as Error).message}`);
      return '(unreadable)';
    }
  }

  /**
   * M10.5 · spawn Pi 时取 tavily key 明文(用于注入 EFY_TAVILY_API_KEY env)。
   * 调用方:ConversationsService.ensurePiProcess / create。无权限校验,只按 tenantId 取数。
   * 返回 null = 未配置 / 解密失败(env 注入空值,SKILL.md curl 会失败提示 admin)。
   */
  async getTavilyKeyForSpawn(tenantId: string): Promise<string | null> {
    const row = await this.prisma.tenantLlmConfig.findUnique({
      where: { tenantId },
      select: { tavilyApiKey: true },
    });
    if (!row?.tavilyApiKey) return null;
    try {
      return decryptFromString(row.tavilyApiKey);
    } catch (err) {
      this.logger.warn(`tavily decrypt failed: ${(err as Error).message}`);
      return null;
    }
  }

  /**
   * Extension 调用 · 返回明文 apiKey(用于 efy-memory.ts agent_end 摸要)。
   * 调用方必须经 ExtensionTokenGuard 校验;此方法不做用户权限校验,
   * 仅按 tenantId 取数。
   */
  async getForExtension(tenantId: string): Promise<ExtensionConfigDto | null> {
    const row = await this.prisma.tenantLlmConfig.findUnique({
      where: { tenantId },
    });
    if (!row || !row.llmApiKey || !row.llmBaseUrl || !row.llmModel) return null;
    let apiKey: string;
    try {
      apiKey = decryptFromString(row.llmApiKey);
    } catch (err) {
      this.logger.warn(`extension decrypt failed: ${(err as Error).message}`);
      return null;
    }
    return {
      llmProvider: row.llmProvider,
      baseUrl: row.llmBaseUrl,
      apiKey,
      model: row.llmModel,
    };
  }

  async update(user: CurrentUser, input: PatchConfigInput): Promise<AdminConfigDto> {
    this.requireAdmin(user);

    const existing = await this.prisma.tenantLlmConfig.findUnique({
      where: { tenantId: user.tenantId },
    });

    const data: Prisma.TenantLlmConfigUpdateInput = {};
    if (input.llmBaseUrl !== undefined) data.llmBaseUrl = input.llmBaseUrl;
    if (input.llmModel !== undefined) data.llmModel = input.llmModel;
    if (input.llmApiKey !== undefined) {
      data.llmApiKey =
        input.llmApiKey === null || input.llmApiKey === ''
          ? null
          : encryptToString(input.llmApiKey);
    }
    if (input.tavilyApiKey !== undefined) {
      data.tavilyApiKey =
        input.tavilyApiKey === null || input.tavilyApiKey === ''
          ? null
          : encryptToString(input.tavilyApiKey);
    }

    const row = existing
      ? await this.prisma.tenantLlmConfig.update({
          where: { tenantId: user.tenantId },
          data,
        })
      : await this.prisma.tenantLlmConfig.create({
          data: {
            tenantId: user.tenantId,
            llmProvider: 'openai-compatible',
            llmBaseUrl: input.llmBaseUrl ?? null,
            llmModel: input.llmModel ?? null,
            llmApiKey:
              input.llmApiKey != null && input.llmApiKey !== ''
                ? encryptToString(input.llmApiKey)
                : null,
            tavilyApiKey:
              input.tavilyApiKey != null && input.tavilyApiKey !== ''
                ? encryptToString(input.tavilyApiKey)
                : null,
          },
        });

    const llmMask = this.computeMask(row.llmApiKey);
    const tavilyMask = this.computeMask(row.tavilyApiKey);

    await this.prisma.auditLog.create({
      data: {
        tenantId: user.tenantId,
        userId: user.id,
        action: 'runtime_config.update',
        targetType: 'TenantLlmConfig',
        targetId: row.tenantId,
        after: {
          llmProvider: row.llmProvider,
          llmBaseUrl: row.llmBaseUrl,
          llmModel: row.llmModel,
          llmApiKeyMask: llmMask,
          tavilyApiKeyMask: tavilyMask,
        } as Prisma.InputJsonValue,
        metadata: {
          tavilyChanged: input.tavilyApiKey !== undefined,
          llmChanged:
            input.llmApiKey !== undefined ||
            input.llmBaseUrl !== undefined ||
            input.llmModel !== undefined,
        },
      },
    });

    return {
      llmProvider: row.llmProvider,
      llmBaseUrl: row.llmBaseUrl,
      llmModel: row.llmModel,
      llmApiKeyMask: llmMask,
      tavilyApiKeyMask: tavilyMask,
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}
