/**
 * docs/v0.2/21-collaboration.md §4 · v0.2.2 M14 PR5
 *
 * Sub-agent extension 端点 DTO + 内部 status enum。
 * 三端点 `/api/extensions/subagent/{spawn,status,kill}` 由 efy-subagent.ts Pi extension
 * 调用 · 走 ExtensionTokenGuard(红线 25 · 端点总数 8→11)。
 */

/** spawn 入参 · 由主 agent spawn_subagent tool execute 发出 */
export interface SubagentSpawnDto {
  task: string;
  timeoutSeconds: number;
}

/** spawn 出参 · extension 立即拿到 childConvId · 后续 poll status */
export interface SubagentSpawnResponse {
  childConvId: string;
  startedAt: string;
}

/** poll status 出参 · running 时不带 finalText · 终态带 */
export type SubagentStatus = 'running' | 'completed' | 'failed' | 'killed';

export interface SubagentStatusResponse {
  status: SubagentStatus;
  finalText?: string;
  error?: string;
  durationMs: number;
}

/** kill 入参 · 由 extension 在 timeout / user_abort 时发出 · 也供 archive 级联钩子内部用 */
export type SubagentKillReason = 'timeout' | 'user_abort' | 'parent_archived' | 'parent_errored';

export interface SubagentKillDto {
  childConvId: string;
  reason: SubagentKillReason;
}
