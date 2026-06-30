-- v0.2 M14 PR-B · Skill 市场 · 发布/安装/计数字段
-- publishedToTenantAt:发布到租户库时间戳 · null = 未发布
-- sourceCatalogSkillId:安装来源 · 自创建为 null · 从 catalog 安装时填写
-- installCount:被其他 user 安装次数(catalog 源 +1)
-- 索引:catalog 列表按 (tenantId, publishedToTenantAt IS NOT NULL) 快查

ALTER TABLE "skills"
  ADD COLUMN "publishedToTenantAt" TIMESTAMP(3),
  ADD COLUMN "sourceCatalogSkillId" TEXT,
  ADD COLUMN "installCount" INTEGER NOT NULL DEFAULT 0;

CREATE INDEX "skills_tenantId_publishedToTenantAt_idx"
  ON "skills"("tenantId", "publishedToTenantAt");
