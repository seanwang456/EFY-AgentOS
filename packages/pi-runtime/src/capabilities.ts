import type { RuntimeCapabilities } from './agent-runtime.interface';

/**
 * Pi runtime 能力声明 · v0.2 M16 PR2。
 *
 * 用于前端 admin 设置页 runtime 选择 + 红线 52(非 Pi runtime 不支持 skills/extensions)
 * gate · 让 ConversationsService / 前端能按 capabilities 决定是否显示相关入口。
 */
export const PI_RUNTIME_CAPABILITIES: RuntimeCapabilities = {
  supportsRpc: true,
  supportsSessionFile: true,
  supportsTools: true,
  supportsSkills: true,
  supportsExtensions: true,
  /** v0.2.1 起 via efy-mcp-bridge extension(M15) · v0.2 阶段一阶段二默认 false */
  supportsMcp: false,
  supportsStreaming: true,
  /** Pi 0.73 默认走 Claude Sonnet 4.6 / Opus 4.7 · 留 200K 上限 */
  maxContextTokens: 200_000,
};
