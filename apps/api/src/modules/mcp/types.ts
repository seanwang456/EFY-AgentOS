/**
 * docs/v0.2/23-mcp-bridge.md §3.1 + §5 · v0.2.2 M15 PR1
 * MCP server admin CRUD DTO + response 类型。
 *
 * PR2 加 client 连接池后,toolCount 才会从 0 变实际数字;
 * PR3 加 Pi extension 转发;PR4 加前端 UI。
 */

export type McpTransport = 'stdio' | 'sse';
export type McpStatus = 'active' | 'disabled';

export interface CreateMcpServerDto {
  name: string;
  slug: string;
  transport: McpTransport;
  command?: string;
  args?: string[];
  url?: string;
  /** 明文 env KV · service 内 AES-GCM 加密后落 envVarsCipher */
  envVars?: Record<string, string>;
  enabledTools?: string[];
}

export interface PatchMcpServerDto {
  name?: string;
  slug?: string;
  transport?: McpTransport;
  command?: string;
  args?: string[];
  url?: string;
  envVars?: Record<string, string>;
  enabledTools?: string[];
  status?: McpStatus;
}

export interface McpServerResponse {
  id: string;
  name: string;
  slug: string;
  transport: McpTransport;
  command: string | null;
  args: string[];
  url: string | null;
  /** key 名保留 · value 仅末 4 位 mask · null = 无 envVars · {} = 解密失败兜底 */
  envVarsMasked: Record<string, string> | null;
  enabledTools: string[];
  status: McpStatus;
  /** PR2 起从 McpBridgeService 缓存填 · null = 未连接 · number = 已连接 server 暴露的 tool 数 */
  toolCount: number | null;
  /** PR2 起 · 当前连接状态(idle = 从未连接 · connected = 在线 · failed = 上次连接失败 · 见 bridgeStatus 详情)*/
  bridgeStatus: 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'failed';
  /** PR2 起 · 连接失败时的错误信息 · 仅 admin 看见(本接口只 admin 调) */
  bridgeError: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * v0.2.2 M15 PR2 · McpBridgeService 内部 snapshot · 解密后传 transport · 不携带 Prisma row。
 * 由 McpConfigService 解密 envVarsCipher → JSON.parse 后构造。
 */
export interface McpServerConfigSnapshot {
  id: string;
  tenantId: string;
  slug: string;
  transport: McpTransport;
  command: string | null;
  args: string[];
  url: string | null;
  /** 已解密 KV(null = 无 envVars 或解密失败 · service 内 fail-fast catch) */
  envVars: Record<string, string> | null;
}

/**
 * v0.2.2 M15 PR2 · 从 MCP server 拉到的 tool schema 简化版。
 * PR3 起 Pi extension 把这层映射成 mcp_<slug>_<tool> 注入主 agent;
 * PR4 admin UI 用 inputSchema 渲染 tool 描述。
 */
export interface McpToolSchema {
  name: string;
  description: string;
  /** JSON Schema · MCP server 原样回传 */
  inputSchema: Record<string, unknown>;
}

export interface McpListToolsResponse {
  /** server slug · 便于前端拼 mcp_<slug>_<tool> 预览 */
  slug: string;
  tools: McpToolSchema[];
  /** ISO 时间戳 · 缓存命中或新拉的时间 */
  fetchedAt: string;
}
