-- AlterTable
ALTER TABLE "conversations" ADD COLUMN     "lineageReason" TEXT,
ADD COLUMN     "parentConversationId" TEXT;

-- CreateTable
CREATE TABLE "tenant_memory_configs" (
    "tenantId" TEXT NOT NULL,
    "providerKind" TEXT NOT NULL DEFAULT 'builtin',
    "apiKeyCipher" TEXT,
    "namespaceId" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "extraConfig" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "tenant_memory_configs_pkey" PRIMARY KEY ("tenantId")
);

-- CreateIndex
CREATE INDEX "conversations_parentConversationId_idx" ON "conversations"("parentConversationId");

-- AddForeignKey
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_parentConversationId_fkey" FOREIGN KEY ("parentConversationId") REFERENCES "conversations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_memory_configs" ADD CONSTRAINT "tenant_memory_configs_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ============================================================================
-- v0.2 M13 · 手写 SQL · 规范 docs/v0.2/20-memory.md §3.1
-- Prisma 不支持 GENERATED 列与 PG 扩展,以下三段必须 raw SQL 维护。
-- ============================================================================

-- 1. pg_trgm extension · CJK 子串模糊检索(规范 §1.3 + §3.1 第 3 项)
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- 2. messages.contentTsv · STORED tsvector 列(规范 §3.1 第 2 项)
-- Prisma schema 故意省略此字段:GENERATED 列由 PG 自动维护,Prisma 不应读写。
-- session_search 通过 raw query 走该列(packages/api/.../session-search.service.ts)。
-- 注意:生产环境 messages 表大量数据时此 ALTER 会锁表 backfill,
-- 部署前预跑 CREATE INDEX CONCURRENTLY(对 contentTsv 索引);本迁移面向 dev/初装。
ALTER TABLE "messages" ADD COLUMN "contentTsv" tsvector
  GENERATED ALWAYS AS (to_tsvector('simple', coalesce("content", ''))) STORED;

-- 3. GIN 索引 · tsvector 全文检索主路径(规范 §3.1 第 2 项 + §4.2 SQL)
CREATE INDEX "messages_contentTsv_gin" ON "messages" USING GIN ("contentTsv");

-- 4. pg_trgm GIN 索引 · 模糊匹配(规范 §3.1 第 3 项 + §4.2 SQL 双路径并集分支)
CREATE INDEX "messages_content_trgm" ON "messages" USING GIN ("content" gin_trgm_ops);
