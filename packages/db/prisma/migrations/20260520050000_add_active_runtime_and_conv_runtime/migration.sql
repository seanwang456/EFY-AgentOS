-- v0.2 M16 PR4 · multi-runtime hot path
-- Conversation.runtime: 创建时锁定的 runtime 名(红线 50)· default 'pi' · 现有行 fill 'pi'
-- RuntimeConfig.activeRuntime: 默认 runtime 名(admin /settings?tab=runtime 配)· 仅影响新对话(红线 51)
ALTER TABLE "conversations" ADD COLUMN "runtime" TEXT NOT NULL DEFAULT 'pi';
ALTER TABLE "runtime_configs" ADD COLUMN "activeRuntime" TEXT NOT NULL DEFAULT 'pi';
