/**
 * M10.5 · admin 集成管理(web-search / 后续 vision / Slack 等)
 *
 * 端点:
 *   GET    /api/admin/integrations/web-search/status   ·  skill 是否已装 + Tavily key 是否已配
 *   POST   /api/admin/integrations/web-search/install  ·  安装 / 重置系统级 web-search skill(写 SKILL.md + upsert DB row)
 *   POST   /api/admin/integrations/web-search/test     ·  用当前 Tavily key 调一次 Tavily search(query="hello world",验证连通)
 *
 * 全部 AdminGuard 保护 · tenant 隔离自然(每个 admin 只动自己 tenant)。
 */
import {
  Body,
  Controller,
  Get,
  HttpException,
  Logger,
  Post,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { existsSync } from 'node:fs';
import { CurrentUser } from '../auth/current-user.decorator';
import { AdminGuard } from '../auth/admin.guard';
import type { CurrentUser as CurrentUserType } from '../auth/types';
import { PrismaService } from '../db/prisma.service';
import { TenantLlmConfigService } from '../tenant-llm-config/tenant-llm-config.service';
import {
  installSystemWebSearchSkill,
  WEB_SEARCH_SKILL_NAME,
} from './web-search-installer';

const TestBodySchema = z
  .object({
    query: z.string().min(1).max(400).default('Tavily connectivity test'),
  })
  .strict();

@Controller('api/admin/integrations')
@UseGuards(AdminGuard)
export class IntegrationsController {
  private readonly logger = new Logger(IntegrationsController.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly llmCfg: TenantLlmConfigService,
  ) {}

  @Get('web-search/status')
  async status(@CurrentUser() user: CurrentUserType) {
    const skill = await this.prisma.skill.findFirst({
      where: {
        tenantId: user.tenantId,
        scope: 'system',
        name: WEB_SEARCH_SKILL_NAME,
        deletedAt: null,
      },
      select: { id: true, path: true, allowedTools: true, updatedAt: true },
    });
    const fileExists = skill ? existsSync(`${skill.path}/SKILL.md`) : false;
    const tavilyKey = await this.llmCfg.getTavilyKeyForSpawn(user.tenantId);
    return {
      skillInstalled: !!skill,
      skillRowId: skill?.id ?? null,
      skillPath: skill?.path ?? null,
      skillMdExists: fileExists,
      skillUpdatedAt: skill?.updatedAt.toISOString() ?? null,
      tavilyConfigured: !!tavilyKey,
    };
  }

  @Post('web-search/install')
  async install(@CurrentUser() user: CurrentUserType) {
    const result = await installSystemWebSearchSkill(this.prisma, user.tenantId);
    await this.prisma.auditLog.create({
      data: {
        tenantId: user.tenantId,
        userId: user.id,
        action: 'integration.web_search.install',
        targetType: 'Skill',
        targetId: result.skillId,
        metadata: {
          created: result.created,
          skillMdPath: result.skillMdPath,
        },
      },
    });
    this.logger.log(
      `web-search skill ${result.created ? 'installed' : 'reinstalled'} · tenant=${user.tenantId} · path=${result.skillMdPath}`,
    );
    return result;
  }

  @Post('web-search/test')
  async test(@CurrentUser() user: CurrentUserType, @Body() body: unknown) {
    const parsed = TestBodySchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new HttpException(parsed.error.flatten(), 400);
    }
    const tavilyKey = await this.llmCfg.getTavilyKeyForSpawn(user.tenantId);
    if (!tavilyKey) {
      throw new HttpException(
        { message: 'Tavily API key 未配置(/admin/settings?tab=integrations)' },
        400,
      );
    }
    const t0 = Date.now();
    let resp: Response;
    try {
      resp = await fetch('https://api.tavily.com/search', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tavilyKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          query: parsed.data.query,
          search_depth: 'basic',
          max_results: 3,
          include_answer: true,
        }),
        signal: AbortSignal.timeout(15_000),
      });
    } catch (err) {
      this.logger.warn(`tavily test fetch failed: ${(err as Error).message}`);
      throw new HttpException(
        { message: `Tavily 调用失败:${(err as Error).message}` },
        502,
      );
    }
    const elapsedMs = Date.now() - t0;
    const rawText = await resp.text();
    let data: unknown;
    try {
      data = JSON.parse(rawText);
    } catch {
      data = { raw: rawText.slice(0, 200) };
    }
    if (!resp.ok) {
      return {
        ok: false,
        status: resp.status,
        elapsedMs,
        error: data,
      };
    }
    // 不回前端完整 results(可能含大量内容),只回简要
    const d = data as {
      query?: string;
      answer?: string;
      results?: Array<{ title: string; url: string; score: number }>;
      usage?: unknown;
    };
    return {
      ok: true,
      status: resp.status,
      elapsedMs,
      query: d.query,
      answer: d.answer?.slice(0, 500) ?? null,
      resultCount: d.results?.length ?? 0,
      results: (d.results ?? []).slice(0, 3).map((r) => ({
        title: r.title,
        url: r.url,
        score: r.score,
      })),
      usage: d.usage,
    };
  }
}
