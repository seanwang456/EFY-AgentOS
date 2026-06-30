/**
 * EFY Sub-agent Extension for Pi 0.73+
 * docs/v0.2/21-collaboration.md §4 · v0.2.2 M14 PR5
 *
 * 入口时序:
 *  1. Pi 加载本 extension → 检查 EFY_SUBAGENT_ENABLED env(默认 false · 红线 42)
 *  2. 未启用 → 静默 return · 主 agent LLM 看不到 spawn_subagent tool
 *  3. 启用 → registerTool('spawn_subagent') · 主 agent LLM 可调
 *  4. execute → POST /api/extensions/subagent/spawn 立即拿 childConvId
 *  5. setInterval(5s) 轮询 GET /api/extensions/subagent/status 直到 completed/failed/killed/timeout
 *  6. AbortSignal 触发 → POST /api/extensions/subagent/kill reason=user_abort
 *
 * 红线:
 *  - 红线 27 · fetch 失败 try/catch · 不阻塞 Pi 主流程
 *  - 红线 40 · server 端校验 agentDepth=1 上限 · 双层防御
 *  - 红线 41 · 工具继承在 server 端 spawnSubagent · extension 不参与
 *  - 红线 42 · EFY_SUBAGENT_ENABLED env gate(子 agent 进程不传 · 自动不能再派)
 *
 * Env(EFY 后端注入):
 *  - EFY_API_URL / EFY_EXTENSION_TOKEN(HMAC 30min · 同 efy-mcp-bridge)
 *  - EFY_CONVERSATION_ID(主 conv id · token 嵌入也带)
 *  - EFY_SUBAGENT_ENABLED('true' 时才 registerTool)
 */
import { Type } from 'typebox';

const API_URL = process.env.EFY_API_URL ?? 'http://localhost:3001';
let token = process.env.EFY_EXTENSION_TOKEN ?? '';
const SUBAGENT_ENABLED = process.env.EFY_SUBAGENT_ENABLED === 'true';

interface FetchInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}

async function fetchWithRefresh(
  pathname: string,
  init: FetchInit = {},
  retried = false,
): Promise<Response> {
  const headers: Record<string, string> = {
    ...(init.headers ?? {}),
    'x-efy-extension-token': token,
  };
  const res = await fetch(`${API_URL}${pathname}`, {
    method: init.method ?? 'GET',
    headers,
    body: init.body,
  });
  if (res.status === 401 && !retried && token) {
    try {
      const r = await fetch(`${API_URL}/api/extensions/refresh-token`, {
        method: 'POST',
        headers: {
          'x-efy-extension-token': token,
          'content-type': 'application/json',
        },
        body: '{}',
      });
      if (r.ok) {
        const data = (await r.json()) as { token: string };
        if (data.token) {
          token = data.token;
          return fetchWithRefresh(pathname, init, true);
        }
      }
    } catch {
      // swallow · 红线 27
    }
  }
  return res;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface ToolExecuteResult {
  content: Array<{ type: 'text'; text: string }>;
  details?: Record<string, unknown>;
  isError?: boolean;
}

interface ToolDefinitionShim {
  name: string;
  label: string;
  description: string;
  promptSnippet?: string;
  parameters: unknown;
  execute(
    toolCallId: string,
    params: unknown,
    signal?: AbortSignal,
    onUpdate?: unknown,
    ctx?: unknown,
  ): Promise<ToolExecuteResult>;
}

interface ExtensionAPI {
  on(
    eventName: string,
    handler: (event: unknown, ctx?: unknown) => Promise<void> | void,
  ): void;
  registerTool(def: ToolDefinitionShim): void;
}

const SPAWN_PARAMS = Type.Object({
  task: Type.String({
    minLength: 1,
    maxLength: 5000,
    description: '子 agent 要处理的任务描述(中文/英文皆可 · 5000 字内)',
  }),
  timeout_seconds: Type.Optional(
    Type.Integer({
      minimum: 30,
      maximum: 1800,
      default: 600,
      description: '子 agent 最长运行时间(秒)· 默认 600 · 上限 1800',
    }),
  ),
});

const POLL_INTERVAL_MS = 5_000;

interface SpawnResponse {
  childConvId: string;
  startedAt: string;
}

interface StatusResponse {
  status: 'running' | 'completed' | 'failed' | 'killed';
  finalText?: string;
  error?: string;
  durationMs: number;
}

function makeSpawnSubagentTool(): ToolDefinitionShim {
  return {
    name: 'spawn_subagent',
    label: 'Sub-agent · 派遣子任务',
    description:
      '派一个独立的子 agent 处理子任务。子 agent 跟你共享同一个 workspace 和工具白名单,但不能再派出更深的子 agent。返回子 agent 的最终回答。',
    promptSnippet:
      'spawn_subagent 让你把可以独立完成的子任务交给一个 sub-agent 处理 · 共享 cwd · 共享工具集 · 适合并发可分解的子任务(查资料 / 处理文件 / 生成报告)。',
    parameters: SPAWN_PARAMS,
    async execute(
      _toolCallId,
      params: unknown,
      signal?: AbortSignal,
    ): Promise<ToolExecuteResult> {
      const p = (params ?? {}) as { task?: string; timeout_seconds?: number };
      const task = (p.task ?? '').trim();
      if (!task) {
        return {
          content: [{ type: 'text', text: '派遣失败:task 参数为空' }],
          isError: true,
        };
      }
      const timeoutSeconds = p.timeout_seconds ?? 600;

      // 1. spawn · 立即拿 childConvId(< 1s)
      let childConvId: string;
      let startedAt: string;
      try {
        const r = await fetchWithRefresh('/api/extensions/subagent/spawn', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ task, timeoutSeconds }),
        });
        if (!r.ok) {
          const text = await r.text().catch(() => '(no body)');
          console.warn(
            `[efy-subagent] spawn failed: ${r.status} ${text.slice(0, 200)}`,
          );
          return {
            content: [
              {
                type: 'text',
                text: `派遣子 agent 失败(HTTP ${r.status}):${text.slice(0, 200)}`,
              },
            ],
            isError: true,
          };
        }
        const data = (await r.json()) as SpawnResponse;
        childConvId = data.childConvId;
        startedAt = data.startedAt;
        console.warn(
          `[efy-subagent] spawned child ${childConvId} task="${task.slice(0, 50)}..."`,
        );
      } catch (err) {
        console.warn(
          `[efy-subagent] spawn network error: ${(err as Error).message}`,
        );
        return {
          content: [
            {
              type: 'text',
              text: `派遣子 agent 异常:${(err as Error).message}`,
            },
          ],
          isError: true,
        };
      }

      // 2. poll status · 5s 间隔 · 直到终态或 timeout
      const startWallMs = Date.now();
      const deadlineMs = startWallMs + timeoutSeconds * 1000;
      while (Date.now() < deadlineMs) {
        if (signal?.aborted) {
          console.warn(`[efy-subagent] aborted by signal · killing ${childConvId}`);
          void fetchWithRefresh('/api/extensions/subagent/kill', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ childConvId, reason: 'user_abort' }),
          });
          return {
            content: [{ type: 'text', text: '子 agent 被中止(用户取消)' }],
            isError: true,
            details: { childConvId, startedAt },
          };
        }
        await sleep(POLL_INTERVAL_MS);

        let status: StatusResponse | null = null;
        try {
          const r = await fetchWithRefresh(
            `/api/extensions/subagent/status?id=${encodeURIComponent(childConvId)}`,
          );
          if (!r.ok) {
            // 网络/服务抖动 · 下次再试 · 不报错
            continue;
          }
          status = (await r.json()) as StatusResponse;
        } catch {
          // 红线 27 · 静默
          continue;
        }

        if (status.status === 'completed') {
          return {
            content: [
              {
                type: 'text',
                text: status.finalText ?? '(子 agent 无输出)',
              },
            ],
            details: {
              childConvId,
              startedAt,
              durationMs: status.durationMs,
            },
          };
        }
        if (status.status === 'failed' || status.status === 'killed') {
          const reason = status.error ?? status.status;
          return {
            content: [
              {
                type: 'text',
                text:
                  `子 agent ${status.status}:${reason}` +
                  (status.finalText
                    ? `\n\n已生成的部分输出:\n${status.finalText}`
                    : ''),
              },
            ],
            isError: true,
            details: {
              childConvId,
              startedAt,
              durationMs: status.durationMs,
            },
          };
        }
        // status === 'running' · 继续 poll
      }

      // 3. timeout · 主动 kill
      console.warn(
        `[efy-subagent] timeout (${timeoutSeconds}s) · killing ${childConvId}`,
      );
      void fetchWithRefresh('/api/extensions/subagent/kill', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ childConvId, reason: 'timeout' }),
      });
      return {
        content: [
          {
            type: 'text',
            text: `子 agent 超时(${timeoutSeconds}s)· 已主动中止 · 建议拆分任务后重试`,
          },
        ],
        isError: true,
        details: { childConvId, startedAt },
      };
    },
  };
}

export default function efySubagentExtension(pi: ExtensionAPI): void {
  if (!SUBAGENT_ENABLED) {
    console.warn(
      '[efy-subagent] EFY_SUBAGENT_ENABLED != "true" · skip registerTool · sub-agent disabled',
    );
    return;
  }
  if (typeof pi.registerTool !== 'function') {
    console.warn(
      '[efy-subagent] pi.registerTool unavailable; spawn_subagent not registered',
    );
    return;
  }
  try {
    pi.registerTool(makeSpawnSubagentTool());
    console.warn('[efy-subagent] registered tool: spawn_subagent');
  } catch (err) {
    // 红线 27 · 不阻塞 Pi
    console.warn(
      `[efy-subagent] registerTool failed: ${(err as Error).message}`,
    );
  }
}
