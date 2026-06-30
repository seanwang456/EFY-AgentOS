/**
 * EFY Bash Sandbox Guard Extension for Pi 0.73+
 * v0.2 M12 PR2 · 正式版(四层完整策略 · 复用 src/bash-policy.ts)
 *
 * 规范:docs/v0.2/22-sandbox.md
 * 调研:docs/v0.2/research/m12-pi-hook-feasibility.md(2026-05-19)
 *
 * 红线 43 · 本 extension 加载失败不阻塞 Pi 主流程
 * 红线 44 · Layer 1 硬编码黑名单(rm -rf / mkfs / dd / pipe-to-shell / 等)不可配置关闭
 * 红线 45 · 策略判定同步 < 5ms · 审计上报异步
 */

import { checkCommand, type BashPolicyConfig } from '../src/bash-policy';

let config: BashPolicyConfig = {};
try {
  config = JSON.parse(process.env.EFY_BASH_POLICY ?? '{}') as BashPolicyConfig;
} catch {
  /* 红线 43 · 配置解析失败 = 降级(用空 config · L1 永远生效) */
}

const API_URL = process.env.EFY_API_URL ?? 'http://localhost:3001';
const TOKEN = process.env.EFY_EXTENSION_TOKEN ?? '';
const CONVERSATION_ID = process.env.EFY_CONVERSATION_ID ?? '';

// ─────────────────────────────────────────────────────────────────────
// 异步 audit 上报(红线 45 · 不阻塞 tool_call handler)
// 端点 /api/extensions/bash-audit 在 M12 PR3 实施
// ─────────────────────────────────────────────────────────────────────

function reportAudit(action: 'blocked' | 'audited', command: string, reason: string): void {
  if (!TOKEN || !CONVERSATION_ID) return;
  void fetch(`${API_URL}/api/extensions/bash-audit`, {
    method: 'POST',
    headers: { 'x-efy-extension-token': TOKEN, 'content-type': 'application/json' },
    body: JSON.stringify({
      action,
      command: command.slice(0, 2_000),
      reason,
      conversationId: CONVERSATION_ID,
    }),
    signal: AbortSignal.timeout(3_000),
  }).catch(() => {
    /* 红线 43 · 审计失败不阻塞 · 等 PR3 端点上线再生效 */
  });
}

// ─────────────────────────────────────────────────────────────────────
// Pi 0.73 extension API · inline 类型(packages/pi-runtime 不引入 Pi 包)
// ─────────────────────────────────────────────────────────────────────

interface ToolCallEvent {
  type: 'tool_call';
  toolCallId: string;
  toolName: string;
  input: { command?: string; [key: string]: unknown };
}

interface ToolCallResult {
  block?: boolean;
  reason?: string;
}

interface ExtensionAPI {
  on(
    event: 'tool_call',
    handler: (event: ToolCallEvent, ctx?: unknown) => Promise<ToolCallResult | undefined> | ToolCallResult | undefined,
  ): void;
}

// ─────────────────────────────────────────────────────────────────────
// 入口
// ─────────────────────────────────────────────────────────────────────

export default function efyBashGuard(pi: ExtensionAPI): void {
  console.log(
    `[efy-bash-guard] loaded (v0.2 M14 PR-A) · allowedPaths=${(config.allowedPaths ?? []).length} readonlyPaths=${(config.readonlyPaths ?? []).length} customRules=${(config.customBlockPatterns ?? []).length} networkAudit=${config.networkAuditEnabled !== false}`,
  );

  pi.on('tool_call', async (event) => {
    if (event.toolName !== 'bash') return undefined;
    const command = event.input.command;
    if (!command || typeof command !== 'string') return undefined;

    const verdict = checkCommand(command, config);

    if (verdict.action === 'block') {
      reportAudit('blocked', command, verdict.reason);
      console.warn(`[efy-bash-guard] BLOCK L${verdict.layer}: ${command.slice(0, 200)} · ${verdict.reason}`);
      return { block: true, reason: `[EFY Sandbox L${verdict.layer}] ${verdict.reason}` };
    }
    if (verdict.action === 'audit') {
      reportAudit('audited', command, verdict.reason);
      console.warn(`[efy-bash-guard] AUDIT L${verdict.layer}: ${command.slice(0, 200)} · ${verdict.reason}`);
    }
    return undefined;
  });
}
