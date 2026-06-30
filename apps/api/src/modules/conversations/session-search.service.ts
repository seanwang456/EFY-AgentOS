import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@efy/db';
import { PrismaService } from '../db/prisma.service';
import { AuxLlmService } from '../aux-llm/aux-llm.service';
import type { CurrentUser } from '../auth/types';
import type { ExtensionContext } from '../memories/extension-token.guard';

export interface SessionSearchParams {
  query: string;
  daysBack: number;
  maxSessions: number;
  workspaceId?: string;
}

export interface SessionSearchExtensionParams {
  query: string;
  daysBack: number;
  maxSessions: number;
}

export interface SessionSearchResultItem {
  conversationId: string;
  title: string | null;
  startedAt: string;
  ownerUserId: string;
  workspaceId: string | null;
  summary: string | null;
  matchMessageIds: string[];
  matchSnippets: string[];
}

export interface SessionSearchResponse {
  results: SessionSearchResultItem[];
  query: string;
  daysBack: number;
}

interface RawMatchRow {
  messageId: string;
  content: string;
  messageCreatedAt: Date;
  conversationId: string;
  title: string | null;
  startedAt: Date;
  ownerUserId: string;
  workspaceId: string | null;
  ftsRank: number;
  trgmRank: number;
}

interface SearchInternalOpts {
  tenantId: string;
  userId: string;
  workspaceIds: string[];
  params: { query: string; daysBack: number; maxSessions: number };
  /** 审计来源 · cookie 用户路由 vs Pi extension 路由 */
  via: 'user' | 'extension';
  /** extension 路由额外信息(用于 AuditLog 反查 conv) */
  extensionContext?: ExtensionContext;
}

const SNIPPET_LENGTH = 200;
const TRGM_SIMILARITY_THRESHOLD = 0.1;
const OVERFETCH_MULTIPLIER = 10;
const SUMMARIZE_MESSAGE_LIMIT = 20;

@Injectable()
export class SessionSearchService {
  private readonly logger = new Logger(SessionSearchService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auxLlm: AuxLlmService,
  ) {}

  async search(user: CurrentUser, params: SessionSearchParams): Promise<SessionSearchResponse> {
    const memberWorkspaceIds = user.workspaces.map((w) => w.id);

    let workspaceIds: string[];
    if (params.workspaceId) {
      if (!memberWorkspaceIds.includes(params.workspaceId)) {
        throw new ForbiddenException('no membership in requested workspace');
      }
      workspaceIds = [params.workspaceId];
    } else {
      workspaceIds = memberWorkspaceIds;
    }

    return this.searchInternal({
      tenantId: user.tenantId,
      userId: user.id,
      workspaceIds,
      params: {
        query: params.query,
        daysBack: params.daysBack,
        maxSessions: params.maxSessions,
      },
      via: 'user',
    });
  }

  /**
   * Pi extension 端调用入口 · 走 `POST /api/extensions/session-search` + ExtensionTokenGuard。
   *
   * 红线 35 收窄到 extension 视角:只搜当前 conv 所属 workspace + 自己 personal conv。
   * 不允许 extension 跨 workspace 搜索(token 内只携带当前 conv ctx,无 user 完整 membership)。
   */
  async searchForExtension(
    ctx: ExtensionContext,
    params: SessionSearchExtensionParams,
  ): Promise<SessionSearchResponse> {
    return this.searchInternal({
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      workspaceIds: [ctx.workspaceId],
      params,
      via: 'extension',
      extensionContext: ctx,
    });
  }

  private async searchInternal(opts: SearchInternalOpts): Promise<SessionSearchResponse> {
    // Prisma.join 不接空数组;sentinel 让 SQL 的 `c.workspaceId = ANY(...)` 分支不命中,
    // 仍允许 `c.userId = $userId` 分支匹配用户自己的 personal conv。
    const wsParam = opts.workspaceIds.length > 0 ? opts.workspaceIds : ['__no_workspace__'];
    const overFetchLimit = opts.params.maxSessions * OVERFETCH_MULTIPLIER;

    const rows = await this.prisma.$transaction(async (tx) => {
      // PG `SET` 不接受 prepared statement bind 参数(`$1` 占位符)· 必须字面量拼接 ·
      // Prisma.raw 让 const 进 SQL 不走 bind · 值是编译期常量 · 无注入风险。
      await tx.$executeRaw(
        Prisma.sql`SET LOCAL pg_trgm.similarity_threshold = ${Prisma.raw(String(TRGM_SIMILARITY_THRESHOLD))}`,
      );
      // v0.2 调优 · 中文检索兜底
      // ---
      // PG `simple` tsvector config 只按标点/空格切词 · 中文整段没空格 → 整段被当成
      // 一个 token · `plainto_tsquery('simple', '手机')` 无法匹配 '我想买台新手机'。
      // pg_trgm `%` 操作符依赖 trigram · 中文 trigram 碎片化严重 · '手机' vs 整段
      // similarity ~0.05 远低于阈值 0.1 · 也命中不到。
      //
      // 加 `ILIKE '%query%'` 子串通道(中文用户的真实需求 = 字面包含)。无索引但
      // v0.2 数据量小可接受;v0.3+ 走 zhparser / pgroonga 正解。
      // FTS / trgm 通道保留(英文场景 + 模糊 typo 仍能命中)。
      const likePattern = `%${opts.params.query}%`;
      return tx.$queryRaw<RawMatchRow[]>(Prisma.sql`
        SELECT
          m."id"             AS "messageId",
          m."content"        AS "content",
          m."createdAt"      AS "messageCreatedAt",
          c."id"             AS "conversationId",
          c."title"          AS "title",
          c."createdAt"      AS "startedAt",
          c."userId"         AS "ownerUserId",
          c."workspaceId"    AS "workspaceId",
          ts_rank(m."contentTsv", plainto_tsquery('simple', ${opts.params.query})) AS "ftsRank",
          similarity(m."content", ${opts.params.query})                            AS "trgmRank"
        FROM "messages" m
        JOIN "conversations" c ON m."conversationId" = c."id"
        WHERE c."tenantId" = ${opts.tenantId}
          AND c."status" != 'deleted'
          AND m."createdAt" > now() - (${opts.params.daysBack} || ' days')::INTERVAL
          AND (
            c."userId" = ${opts.userId}
            OR c."workspaceId" = ANY(ARRAY[${Prisma.join(wsParam)}]::text[])
          )
          AND (
            m."contentTsv" @@ plainto_tsquery('simple', ${opts.params.query})
            OR m."content" % ${opts.params.query}
            OR m."content" ILIKE ${likePattern}
          )
        ORDER BY (
          ts_rank(m."contentTsv", plainto_tsquery('simple', ${opts.params.query})) * 0.5
          + similarity(m."content", ${opts.params.query}) * 0.2
          + CASE WHEN m."content" ILIKE ${likePattern} THEN 0.3 ELSE 0 END
        ) DESC
        LIMIT ${overFetchLimit}
      `);
    });

    const sessions = this.groupByConversation(rows, opts.params.maxSessions);

    const summaries = await Promise.allSettled(
      sessions.map((s) =>
        this.auxLlm.summarizeMatches(
          opts.tenantId,
          opts.params.query,
          s.matchRows.slice(0, SUMMARIZE_MESSAGE_LIMIT).map((r) => ({
            content: r.content,
            createdAt: r.messageCreatedAt.toISOString(),
          })),
        ),
      ),
    );

    const results: SessionSearchResultItem[] = sessions.map((s, idx) => {
      const summary =
        summaries[idx].status === 'fulfilled'
          ? (summaries[idx] as PromiseFulfilledResult<string | null>).value
          : null;
      return {
        conversationId: s.conversationId,
        title: s.title,
        startedAt: s.startedAt.toISOString(),
        ownerUserId: s.ownerUserId,
        workspaceId: s.workspaceId,
        summary,
        matchMessageIds: s.matchRows.map((r) => r.messageId),
        matchSnippets: s.matchRows.map((r) => r.content.slice(0, SNIPPET_LENGTH)),
      };
    });

    await this.prisma.auditLog
      .create({
        data: {
          tenantId: opts.tenantId,
          userId: opts.userId,
          action: 'conversation.search',
          targetType: opts.via === 'extension' ? 'Conversation' : 'Conversation',
          targetId: opts.via === 'extension' ? opts.extensionContext?.conversationId ?? null : null,
          after: {
            query: opts.params.query,
            daysBack: opts.params.daysBack,
            maxSessions: opts.params.maxSessions,
            resultCount: results.length,
            via: opts.via,
            workspaceIds: opts.workspaceIds,
          } satisfies Prisma.InputJsonValue,
        },
      })
      .catch((err) =>
        this.logger.warn(`audit log write failed: ${(err as Error).message}`),
      );

    return { results, query: opts.params.query, daysBack: opts.params.daysBack };
  }

  private groupByConversation(rows: RawMatchRow[], maxSessions: number) {
    const grouped = new Map<
      string,
      {
        conversationId: string;
        title: string | null;
        startedAt: Date;
        ownerUserId: string;
        workspaceId: string | null;
        bestScore: number;
        matchRows: RawMatchRow[];
      }
    >();

    for (const row of rows) {
      const score = Number(row.ftsRank) * 0.7 + Number(row.trgmRank) * 0.3;
      const existing = grouped.get(row.conversationId);
      if (existing) {
        existing.matchRows.push(row);
        if (score > existing.bestScore) existing.bestScore = score;
      } else {
        grouped.set(row.conversationId, {
          conversationId: row.conversationId,
          title: row.title,
          startedAt: row.startedAt,
          ownerUserId: row.ownerUserId,
          workspaceId: row.workspaceId,
          bestScore: score,
          matchRows: [row],
        });
      }
    }

    return [...grouped.values()]
      .sort((a, b) => b.bestScore - a.bestScore)
      .slice(0, maxSessions);
  }
}
