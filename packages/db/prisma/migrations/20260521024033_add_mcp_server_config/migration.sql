-- v0.2.2 M15 PR1 · MCP bridge per-tenant 配置表
-- 规范:docs/v0.2/23-mcp-bridge.md §3.1 + §8
-- 字段:
--   transport='stdio' → command+args 必填 · transport='sse' → url 必填(service zod 校验)
--   envVarsCipher · AES-256-GCM(crypto.util 复用 · 红线 34/46)· JSON 对象密文
--   enabledTools · 严格白名单(红线 47)· 空数组 = admin 未策划 · 任何 mcp 调用都 403
-- 索引:(tenantId, slug) unique + tenantId 单列(列表查询用)

CREATE TABLE "mcp_server_configs" (
  "id"            TEXT NOT NULL,
  "tenantId"      TEXT NOT NULL,
  "name"          TEXT NOT NULL,
  "slug"          TEXT NOT NULL,
  "transport"     TEXT NOT NULL,
  "command"       TEXT,
  "args"          TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "url"           TEXT,
  "envVarsCipher" TEXT,
  "enabledTools"  TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "status"        TEXT NOT NULL DEFAULT 'active',
  "createdAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"     TIMESTAMP(3) NOT NULL,

  CONSTRAINT "mcp_server_configs_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "mcp_server_configs_tenantId_slug_key"
  ON "mcp_server_configs"("tenantId", "slug");

CREATE INDEX "mcp_server_configs_tenantId_idx"
  ON "mcp_server_configs"("tenantId");

ALTER TABLE "mcp_server_configs"
  ADD CONSTRAINT "mcp_server_configs_tenantId_fkey"
  FOREIGN KEY ("tenantId") REFERENCES "tenants"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
