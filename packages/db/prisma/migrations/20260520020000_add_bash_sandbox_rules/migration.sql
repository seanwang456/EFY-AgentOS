-- v0.2 M12 PR3 · RuntimeConfig 加 bashSandboxRules(JSONB · admin 通过 /settings?tab=sandbox 配)
-- 结构 { allowedPaths?: string[]; customBlockPatterns?: string[]; networkAuditEnabled?: boolean }
ALTER TABLE "runtime_configs" ADD COLUMN "bashSandboxRules" JSONB;
