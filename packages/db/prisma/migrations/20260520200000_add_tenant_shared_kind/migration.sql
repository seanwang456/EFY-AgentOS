-- v0.2 M14 PR-A · 共享文件夹标记字段
-- FileObject.tenantSharedKind:'readonly' | 'collab' | null
-- 入库时按路径前缀检测(<runtime>/tenant-shared/<slug>/{readonly,collab}/)
-- 索引用于按 tenant + kind 快速过滤共享文件

ALTER TABLE "file_objects"
  ADD COLUMN "tenantSharedKind" TEXT;

CREATE INDEX "file_objects_tenantId_tenantSharedKind_idx"
  ON "file_objects"("tenantId", "tenantSharedKind")
  WHERE "tenantSharedKind" IS NOT NULL;
