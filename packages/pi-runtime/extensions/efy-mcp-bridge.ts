/**
 * EFY MCP Bridge Extension for Pi 0.73+
 * docs/v0.2/23-mcp-bridge.md §4 + §5.3 · v0.2.2 M15 PR3
 *
 * 入口时序:
 *  1. Pi 加载本 extension → constructor 阶段拿 EFY_API_URL + EFY_EXTENSION_TOKEN
 *  2. `before_agent_start` 阶段 → GET /api/extensions/mcp/tools → 拿 admin 策划过的
 *     `mcp_<slug>_<tool>` 工具列表(仅 enabledTools 白名单内的)→ pi.registerTool 注册
 *  3. agent 主循环 → LLM 看到 `mcp_<slug>_<tool>` 选择调用 → Pi 进入 tool execute
 *  4. tool.execute → POST /api/extensions/mcp/call → 后端 McpExtensionController 转发 →
 *     McpBridgeService 走 client.callTool → 把 result.content 透传回主 agent
 *
 * 红线:
 *  - 红线 25 · 走 HMAC token · 401 自动 refresh 1 次后静默
 *  - 红线 27 · 任何 fetch 失败 try/catch + console.warn · 绝不抛 → 不阻塞 Pi 主流程
 *  - 红线 47 · 白名单校验在后端;前端 registerTool 时不暴露未启用 tool
 *  - 红线 49 · 后端 502 / 网络断开 → tool 返回 isError=true 让主 agent 自降级
 *
 * 环境变量(EFY 后端注入):
 *  - EFY_API_URL          · EFY API 根 URL(默认 http://localhost:3001)
 *  - EFY_EXTENSION_TOKEN  · HMAC-SHA256 token · 30min · 自动 401 refresh 1 次
 *  - EFY_CONVERSATION_ID  · 上下文 conversation
 */
import { Type } from 'typebox';

const API_URL = process.env.EFY_API_URL ?? 'http://localhost:3001';
let token = process.env.EFY_EXTENSION_TOKEN ?? '';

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
  promptGuidelines?: string[];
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

interface ExtensionToolDescriptor {
  toolName: string;
  serverSlug: string;
  serverName: string;
  remoteName: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

interface ExtensionToolsResponse {
  tools: ExtensionToolDescriptor[];
  fetchedAt: string;
}

interface CallToolResponse {
  content: unknown;
  isError: boolean;
  durationMs: number;
}

/**
 * MCP tool input schema 是 JSON Schema · Pi 0.73 需要 typebox(Kind symbol)。
 * 转换链路成本太高 · 用 `Type.Object({})` 占位(空对象 · 默认 additionalProperties:true)
 * 让 LLM 自由传 args · MCP server 自己 zod 校验。description 里塞 inputSchema 摘要给 LLM 参考。
 */
const ANY_OBJECT_PARAMS = Type.Object({});

function describeInputSchema(schema: Record<string, unknown>): string {
  // 简化版 · 只列 properties 的 name + type + description 帮 LLM 理解
  const props = schema.properties as Record<string, Record<string, unknown>> | undefined;
  if (!props || Object.keys(props).length === 0) return '(无参数)';
  const required = new Set((schema.required as string[]) ?? []);
  const lines: string[] = [];
  for (const [key, def] of Object.entries(props)) {
    const type = (def.type as string) ?? 'any';
    const desc = (def.description as string) ?? '';
    const req = required.has(key) ? '(必填)' : '(可选)';
    lines.push(`  - ${key}${req}: ${type}${desc ? ' · ' + desc : ''}`);
  }
  return '参数:\n' + lines.join('\n');
}

function makeMcpTool(t: ExtensionToolDescriptor): ToolDefinitionShim {
  const argsHint = describeInputSchema(t.inputSchema);
  return {
    name: t.toolName,
    label: `${t.serverName} · ${t.remoteName}`,
    description: `[MCP · ${t.serverName}] ${t.description}\n\n${argsHint}`,
    promptSnippet: `mcp_${t.serverSlug}_${t.remoteName} 来自 MCP server "${t.serverName}";按上方 参数 说明传 args 对象。`,
    parameters: ANY_OBJECT_PARAMS,
    async execute(_id, params): Promise<ToolExecuteResult> {
      const args =
        params && typeof params === 'object'
          ? (params as Record<string, unknown>)
          : undefined;
      try {
        const res = await fetchWithRefresh('/api/extensions/mcp/call', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            slug: t.serverSlug,
            tool: t.remoteName,
            args,
          }),
        });
        if (!res.ok) {
          // 403 = 白名单拒(admin 取消了启用)· 502 = MCP server 不可达
          const text = await res.text().catch(() => '(no body)');
          console.warn(
            `[efy-mcp-bridge] ${t.toolName} call failed: ${res.status} ${text}`,
          );
          return {
            content: [
              {
                type: 'text',
                text: `MCP 调用失败(${res.status}):${text.slice(0, 200)}`,
              },
            ],
            isError: true,
          };
        }
        const data = (await res.json()) as CallToolResponse;
        // MCP server 返回 content 是 Array<{type, text}|...> · 直接转文本回给主 agent
        let text: string;
        if (Array.isArray(data.content)) {
          text = data.content
            .filter(
              (c): c is { type: 'text'; text: string } =>
                !!c && typeof c === 'object' && (c as { type?: string }).type === 'text',
            )
            .map((c) => c.text)
            .join('\n');
        } else if (typeof data.content === 'string') {
          text = data.content;
        } else {
          text = JSON.stringify(data.content);
        }
        return {
          content: [{ type: 'text', text: text || '(MCP server 返回空内容)' }],
          details: {
            mcpSlug: t.serverSlug,
            mcpTool: t.remoteName,
            durationMs: data.durationMs,
          },
          isError: data.isError === true,
        };
      } catch (err) {
        console.warn(
          `[efy-mcp-bridge] ${t.toolName} network error: ${(err as Error).message}`,
        );
        return {
          content: [
            {
              type: 'text',
              text: `MCP 调用异常:${(err as Error).message}`,
            },
          ],
          isError: true,
        };
      }
    },
  };
}

export default function efyMcpBridgeExtension(pi: ExtensionAPI): void {
  console.warn(
    `[efy-mcp-bridge] loading · registerTool typeof=${typeof pi.registerTool}`,
  );
  if (typeof pi.registerTool !== 'function') {
    console.warn(
      '[efy-mcp-bridge] pi.registerTool unavailable; MCP tools not registered',
    );
    return;
  }
  if (typeof pi.on !== 'function') {
    console.warn(
      '[efy-mcp-bridge] pi.on unavailable; cannot hook before_agent_start',
    );
    return;
  }

  // before_agent_start · 拉 tool list + registerTool
  // (red line 27)失败静默 · 主 agent 仍能正常启动
  pi.on('before_agent_start', async () => {
    try {
      const res = await fetchWithRefresh('/api/extensions/mcp/tools', {
        method: 'GET',
      });
      if (!res.ok) {
        console.warn(
          `[efy-mcp-bridge] tool list fetch failed: ${res.status}`,
        );
        return;
      }
      const data = (await res.json()) as ExtensionToolsResponse;
      if (!data.tools || data.tools.length === 0) {
        console.warn('[efy-mcp-bridge] no MCP tools to register');
        return;
      }
      for (const t of data.tools) {
        try {
          pi.registerTool(makeMcpTool(t));
          console.warn(
            `[efy-mcp-bridge] registered tool: ${t.toolName} (${t.serverName}/${t.remoteName})`,
          );
        } catch (e) {
          // 单 tool 注册失败不影响其他(红线 27 延伸)
          console.warn(
            `[efy-mcp-bridge] registerTool ${t.toolName} failed: ${(e as Error).message}`,
          );
        }
      }
    } catch (e) {
      console.warn(
        `[efy-mcp-bridge] before_agent_start fetch error: ${(e as Error).message}`,
      );
    }
  });
}
