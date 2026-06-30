-- v0.2.2 M14 PR5 · sub-agent 深度字段
-- 规范:docs/v0.2/21-collaboration.md §4.2
-- 0 = 主 agent · 1 = 子 agent(由 spawn_subagent 创建)· 不允许 ≥ 2(红线 40)
-- lineageReason 已有('branch'|'resume'|'compress')· 本 PR 新增 'subagent' 值(纯应用层 enum · 无 schema 改)
-- 不加 partial index · parentConversationId 现有索引已够选择性(YAGNI · 待 v0.3 实负载评估)

ALTER TABLE "conversations"
  ADD COLUMN "agentDepth" INTEGER NOT NULL DEFAULT 0;
