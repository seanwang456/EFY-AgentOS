-- v0.2.1 M17 PR1 · Resource-as-File 双向同步
-- ScheduledTask + Memory 加 filePath / syncStatus / syncError 3 字段
-- filePath: workspace 相对路径(如 .efy/tasks/<slug>.md)· null = legacy / 未导出
-- syncStatus: ok | error · 默认 ok · file-watcher 失败时改 error
-- syncError: syncStatus='error' 时填具体原因(zod 错误 / 重名冲突 / 等)

ALTER TABLE "scheduled_tasks"
  ADD COLUMN "filePath" TEXT,
  ADD COLUMN "syncStatus" TEXT NOT NULL DEFAULT 'ok',
  ADD COLUMN "syncError" TEXT;

ALTER TABLE "memories"
  ADD COLUMN "filePath" TEXT,
  ADD COLUMN "syncStatus" TEXT NOT NULL DEFAULT 'ok',
  ADD COLUMN "syncError" TEXT;
